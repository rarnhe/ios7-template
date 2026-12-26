import { parse } from 'acorn';
import { build, type Plugin } from 'esbuild';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = fileURLToPath(new URL('.', import.meta.url));

export interface AppManifest {
  name: string;
  displayName: string;
  version: string;
  description: string;
  bundleId: string;
  daemonName: string;
  daemonLabel: string;
  tweakName: string;
  notifyPrefix: string;
  runtimeDir: string;
  defaultPort: number;
  defaultTitle: string;
  minIosVersion: string;
  sdkVersion: string;
  archs: string;
  jsBundleName: string;
  tccServices: string[];
}

export async function readManifest(projectRoot: string = ROOT): Promise<AppManifest> {
  return JSON.parse(await readFile(path.join(projectRoot, 'app.manifest.json'), 'utf8')) as AppManifest;
}

export function embedBase64(varName: string, value: string | Uint8Array): string {
  const encoded = (typeof value === 'string' ? Buffer.from(value, 'utf8') : Buffer.from(value)).toString('base64');
  const chunks: string[] = [];
  for (let i = 0; i < encoded.length; i += 4096) {
    chunks.push(JSON.stringify(encoded.slice(i, i + 4096)));
  }
  return 'var ' + varName + '=[\n' + chunks.join(',\n') + '\n].join("");\n';
}

const FORBIDDEN_IOS7_GLOBALS = new Set([
  'Promise',
  'Symbol',
  'Proxy',
  'Reflect',
  'WeakSet',
  'WeakMap',
  'Map',
  'Set',
  'BigInt',
  'globalThis',
  'fetch',
  'URLSearchParams',
  'AbortController',
  'TextEncoder',
  'TextDecoder'
]);

const FORBIDDEN_IOS7_METHODS = new Set([
  'includes',
  'startsWith',
  'endsWith',
  'padStart',
  'padEnd',
  'repeat',
  'codePointAt',
  'fromCodePoint',
  'find',
  'findIndex',
  'flat',
  'flatMap',
  'at'
]);

const FORBIDDEN_STATIC_CALLS: Record<string, Set<string>> = {
  Object: new Set(['assign', 'entries', 'values', 'fromEntries', 'is']),
  Array: new Set(['from', 'of']),
  Number: new Set(['isInteger', 'isFinite', 'isNaN', 'parseInt', 'parseFloat'])
};

interface AstNode {
  type: string;
  [key: string]: unknown;
}

/**
 * Validates that JS code strictly parses as ES5.1 and does not reference
 * ES6+/Web APIs that are missing on iOS 7 JavaScriptCore / Safari 7.
 */
export function validateIos7Es5(code: string, label: string): void {
  let ast: unknown;
  try {
    ast = parse(code, { ecmaVersion: 5, sourceType: 'script', locations: true });
  } catch (err) {
    throw new Error(`[ES5 syntax error] ${label}: ${String(err)}`);
  }

  const violations: string[] = [];

  const visit = (node: unknown, parent: AstNode | null, parentKey: string): void => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item, parent, parentKey);
      return;
    }
    const n = node as AstNode;

    if (n.type === 'Identifier' && typeof n.name === 'string' && FORBIDDEN_IOS7_GLOBALS.has(n.name)) {
      const isPropertyKey = parent?.type === 'Property' && parentKey === 'key' && !parent.computed;
      const isMemberProp = parent?.type === 'MemberExpression' && parentKey === 'property' && !parent.computed;
      const isFunctionOrParam =
        (parent?.type === 'FunctionDeclaration' || parent?.type === 'FunctionExpression') &&
        (parentKey === 'id' || parentKey === 'params');
      const isVarDeclId = parent?.type === 'VariableDeclarator' && parentKey === 'id';
      if (!isPropertyKey && !isMemberProp && !isFunctionOrParam && !isVarDeclId) {
        const loc = n.loc as { start?: { line: number } } | undefined;
        violations.push(`Forbidden iOS 7 global "${n.name}" at line ${loc?.start?.line ?? '?'}`);
      }
    }

    if (n.type === 'CallExpression') {
      const callee = n.callee as AstNode | undefined;
      if (callee && callee.type === 'MemberExpression' && !callee.computed) {
        const prop = callee.property as AstNode | undefined;
        const obj = callee.object as AstNode | undefined;
        const propName = prop?.type === 'Identifier' ? String(prop.name) : '';
        const objName = obj?.type === 'Identifier' ? String(obj.name) : '';
        const loc = n.loc as { start?: { line: number } } | undefined;

        if (objName && FORBIDDEN_STATIC_CALLS[objName]?.has(propName)) {
          violations.push(`Forbidden iOS 7 static API "${objName}.${propName}()" at line ${loc?.start?.line ?? '?'}`);
        } else if (propName && FORBIDDEN_IOS7_METHODS.has(propName)) {
          violations.push(`Forbidden iOS 7 prototype method ".${propName}()" at line ${loc?.start?.line ?? '?'}`);
        }
      }
    }

    for (const key of Object.keys(n)) {
      if (key === 'loc' || key === 'start' || key === 'end') continue;
      visit(n[key], n, key);
    }
  };

  visit(ast, null, '');

  if (violations.length > 0) {
    throw new Error(`[iOS 7 JSC API violation] ${label}:\n  - ${violations.join('\n  - ')}`);
  }
}

export function validateHtmlInlineScriptsEs5(html: string, label = 'assets/index.html'): void {
  const scriptRegex = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;
  let count = 0;
  while ((match = scriptRegex.exec(html)) !== null) {
    count++;
    validateIos7Es5(match[1], `${label} <script #${count}>`);
  }
  if (count === 0) {
    throw new Error(`Expected at least one inline ES5 <script> in ${label}`);
  }
}

export async function buildRelease(options: { projectRoot?: string; outputDir?: string } = {}): Promise<string> {
  const projectRoot = options.projectRoot ?? ROOT;
  const distDir = options.outputDir ?? path.join(projectRoot, 'dist');
  const manifest = await readManifest(projectRoot);
  await mkdir(distDir, { recursive: true });

  const indexHtmlPath = path.join(projectRoot, 'assets/index.html');
  const htmlBytes = await readFile(indexHtmlPath);
  if (!htmlBytes.length || htmlBytes.length > 4 * 1024 * 1024) {
    throw new Error('Invalid embedded assets/index.html size');
  }
  validateHtmlInlineScriptsEs5(htmlBytes.toString('utf8'));

  const payload = embedBase64('appHtmlBase64', htmlBytes);
  const tsEs5Plugin: Plugin = {
    name: 'ts-es5-transpile',
    setup(api) {
      api.onLoad({ filter: /\.ts$/ }, async (args: { path: string }) => ({
        contents: ts.transpileModule(await readFile(args.path, 'utf8'), {
          compilerOptions: {
            target: ts.ScriptTarget.ES5,
            module: ts.ModuleKind.ESNext
          }
        }).outputText,
        loader: 'js'
      }));
    }
  };

  const result = await build({
    absWorkingDir: projectRoot,
    entryPoints: ['src/host/ios7.ts'],
    bundle: true,
    write: false,
    platform: 'neutral',
    format: 'iife',
    target: 'es5',
    charset: 'ascii',
    mainFields: ['module', 'main'],
    legalComments: 'none',
    define: {
      __APP_HTML_BASE64__: 'appHtmlBase64',
      __APP_NAME__: JSON.stringify(manifest.displayName),
      __APP_VERSION__: JSON.stringify(manifest.version),
      __APP_DEFAULT_PORT__: String(manifest.defaultPort)
    },
    plugins: [tsEs5Plugin]
  });

  const ios7Code = payload + result.outputFiles[0].text + '\n';
  validateIos7Es5(ios7Code, `dist/${manifest.jsBundleName}`);

  const outPath = path.join(distDir, manifest.jsBundleName);
  await writeFile(outPath, ios7Code, 'utf8');
  return outPath;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildRelease()
    .then(outPath => {
      console.log(`Built iOS 7 ES5 bundle: ${path.relative(ROOT, outPath)}`);
    })
    .catch(err => {
      console.error(err);
      process.exitCode = 1;
    });
}

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { readManifest } from '../build.ts';
import { syncManifest } from '../scripts/sync-manifest.ts';
import { IOS7_BRIDGE_SYMBOLS } from '../src/adapter/cocoa-bridge.ts';
import { IOS7_VM_MOCK_SYMBOLS } from './hosts.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

const KEBAB_TS = /^[a-z0-9]+(-[a-z0-9]+)*\.ts$/;
const PORT_TS = /^[a-z0-9]+(-[a-z0-9]+)*-port\.ts$/;
const ADAPTER_TS = /^(cocoa|node)-[a-z0-9]+(-[a-z0-9]+)*\.ts$/;
const OBJC_SOURCE = /^(main\.m|Tweak\.m|[A-Z][A-Za-z0-9]*\.(m|h))$/;

const FORBIDDEN_GENERIC_OR_TECH_NAMES = new Set([
  'utils.ts',
  'util.ts',
  'helpers.ts',
  'helper.ts',
  'common.ts',
  'index.ts',
  'misc.ts',
  'http.ts',
  'fs.ts',
  'tcp.ts',
  'ssh.ts',
  'crypto.ts',
  'ios7.ts',
  'node.ts',
  'wsh.ts'
]);

const FORBIDDEN_PORT_TOKENS = ['node', 'cocoa', 'wsh', 'activex', 'sqlite'];

type TsLayer = 'shared' | 'port' | 'core' | 'adapter' | 'host';

const ALLOWED_LAYER_DEPS: Record<TsLayer, Set<TsLayer>> = {
  shared: new Set(['shared']),
  port: new Set(['port', 'shared']),
  core: new Set(['core', 'port', 'shared']),
  adapter: new Set(['adapter', 'port', 'shared']),
  host: new Set(['host', 'core', 'port', 'shared', 'adapter'])
};

function collectModuleSpecifiers(filePath: string): string[] {
  const sourceText = fs.readFileSync(filePath, 'utf8');
  const sf = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true);
  const specifiers: string[] = [];

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      specifiers.push(node.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      specifiers.push(node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length === 1 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      specifiers.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return specifiers;
}

function testDirectoryAndNamingAssertions(jsBundleName: string): void {
  const srcRoot = path.join(ROOT, 'src');
  const allowedTopDirs = new Set(['shared', 'port', 'core', 'adapter', 'host', 'native']);
  const topEntries = fs.readdirSync(srcRoot, { withFileTypes: true });

  for (const ent of topEntries) {
    assert(ent.isDirectory(), `Unexpected top-level file in src/: ${ent.name}`);
    assert(allowedTopDirs.has(ent.name), `Unexpected top-level directory in src/: ${ent.name}`);
  }
  for (const required of allowedTopDirs) {
    assert(fs.existsSync(path.join(srcRoot, required)), `Missing required directory src/${required}/`);
  }

  for (const layer of ['shared', 'port', 'core', 'adapter', 'host'] as TsLayer[]) {
    const dir = path.join(srcRoot, layer);
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    assert(entries.length > 0, `src/${layer}/ must not be empty`);

    for (const ent of entries) {
      assert(!ent.isDirectory(), `Nested subdirectory forbidden in src/${layer}/: ${ent.name}`);
      assert(ent.name.endsWith('.ts'), `Only .ts files allowed in src/${layer}/: ${ent.name}`);

      if (layer === 'shared' || layer === 'core') {
        assert(KEBAB_TS.test(ent.name), `src/${layer}/${ent.name} must use kebab-case.ts`);
        assert(
          !FORBIDDEN_GENERIC_OR_TECH_NAMES.has(ent.name),
          `Generic or technical filename forbidden in src/${layer}/: ${ent.name}`
        );
      } else if (layer === 'port') {
        assert(PORT_TS.test(ent.name), `src/port/${ent.name} must match *-port.ts`);
        for (const token of FORBIDDEN_PORT_TOKENS) {
          assert(!ent.name.includes(token), `Platform token "${token}" forbidden in src/port/${ent.name}`);
        }
      } else if (layer === 'adapter') {
        assert(ADAPTER_TS.test(ent.name), `src/adapter/${ent.name} must match (cocoa|node)-<capability>.ts`);
      }
    }
  }

  // Exact host whitelist and thinness guard
  const hostFiles = fs.readdirSync(path.join(srcRoot, 'host')).sort();
  assert.deepEqual(hostFiles, ['ios7.ts', 'node.ts'], 'src/host/ must contain only ios7.ts and node.ts');
  for (const hf of hostFiles) {
    const lines = fs.readFileSync(path.join(srcRoot, 'host', hf), 'utf8').split(/\r?\n/).length;
    assert(lines <= 120, `src/host/${hf} exceeds thin host limit (${lines} > 120 lines)`);
  }

  // Native directory hygiene
  const nativeRoot = path.join(srcRoot, 'native');
  const allowedNativeDirs = new Set(['app', 'daemon', 'includes', 'tweak']);
  for (const ent of fs.readdirSync(nativeRoot, { withFileTypes: true })) {
    if (ent.isDirectory()) {
      assert(allowedNativeDirs.has(ent.name), `Unexpected subdirectory in src/native/: ${ent.name}`);
    } else {
      assert.equal(ent.name, 'Makefile', `Unexpected top-level file in src/native/: ${ent.name}`);
    }
  }
  const walkNative = (dir: string): void => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walkNative(full);
      } else {
        assert(!ent.name.endsWith('.ts'), `TypeScript file forbidden inside src/native/: ${full}`);
        if (ent.name.endsWith('.m') || ent.name.endsWith('.h')) {
          assert(OBJC_SOURCE.test(ent.name), `Native ObjC file must use UpperCamelCase (or main.m/Tweak.m): ${full}`);
        }
      }
    }
  };
  walkNative(nativeRoot);

  // Assets: single HTML entry
  const assetEntries = fs.readdirSync(path.join(ROOT, 'assets'), { withFileTypes: true });
  const htmlFiles = assetEntries.filter(e => e.isFile() && e.name.endsWith('.html')).map(e => e.name);
  assert.deepEqual(htmlFiles, ['index.html'], 'assets/ must contain only index.html as HTML file');

  // Dist: strictly flat if present
  const distDir = path.join(ROOT, 'dist');
  if (fs.existsSync(distDir)) {
    const distEntries = fs.readdirSync(distDir, { withFileTypes: true });
    for (const ent of distEntries) {
      assert(!ent.isDirectory(), `Subdirectory forbidden in dist/: ${ent.name}`);
    }
    const jsOutputs = distEntries.filter(e => e.isFile() && e.name.endsWith('.js')).map(e => e.name);
    assert.deepEqual(jsOutputs, [jsBundleName], `dist/ must only contain ${jsBundleName} as JS artifact`);
  }
}

function testAstDependencyMatrix(): void {
  const srcRoot = path.join(ROOT, 'src');
  const layers: TsLayer[] = ['shared', 'port', 'core', 'adapter', 'host'];

  for (const layer of layers) {
    const dir = path.join(srcRoot, layer);
    for (const fileName of fs.readdirSync(dir)) {
      if (!fileName.endsWith('.ts')) continue;
      const absFile = path.join(dir, fileName);
      const specifiers = collectModuleSpecifiers(absFile);

      for (const spec of specifiers) {
        const isRelative = spec.startsWith('.');
        if (!isRelative) {
          const isNodeOnlyFile =
            (layer === 'adapter' && fileName.startsWith('node-')) ||
            (layer === 'host' && fileName === 'node.ts');
          assert(
            isNodeOnlyFile,
            `External/Node import "${spec}" forbidden in src/${layer}/${fileName} (must be pure ES5/platform-agnostic)`
          );
          continue;
        }

        const resolved = path.resolve(path.dirname(absFile), spec);
        const relToSrc = path.relative(srcRoot, resolved);
        assert(!relToSrc.startsWith('..'), `src/${layer}/${fileName} must not import outside src/: ${spec}`);

        const targetLayer = relToSrc.split(path.sep)[0] as TsLayer;
        assert(
          ALLOWED_LAYER_DEPS[layer].has(targetLayer),
          `Dependency violation: src/${layer}/${fileName} cannot import from src/${targetLayer}/ (${spec})`
        );

        // Prevent cross-platform adapter leakage
        if (layer === 'adapter' && targetLayer === 'adapter') {
          const srcPlatform = fileName.split('-')[0];
          const targetPlatform = path.basename(resolved).split('-')[0];
          assert.equal(
            srcPlatform,
            targetPlatform,
            `Cross-platform adapter import forbidden: src/adapter/${fileName} -> ${spec}`
          );
        }
        if (layer === 'host' && fileName === 'ios7.ts' && targetLayer === 'adapter') {
          assert(
            path.basename(resolved).startsWith('cocoa-'),
            `src/host/ios7.ts can only import cocoa-* adapters, got: ${spec}`
          );
        }
      }
    }
  }
}

function testThreeWayBridgeSymbolAlignment(): void {
  const daemonMain = fs.readFileSync(path.join(ROOT, 'src/native/daemon/main.m'), 'utf8');
  const objcSymbols = new Set<string>();
  const re = /ctx\[@"(__ios7[A-Za-z0-9_]+)"\]\s*=/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(daemonMain)) !== null) {
    objcSymbols.add(m[1]);
  }

  const objcList = [...objcSymbols].sort();
  const tsList = [...IOS7_BRIDGE_SYMBOLS].sort();
  const vmList = [...IOS7_VM_MOCK_SYMBOLS].sort();

  assert(objcList.length > 0, 'Expected __ios7* bridge registrations in src/native/daemon/main.m');
  assert.deepEqual(
    objcList,
    tsList,
    'Mismatch between ObjC JSContext bridge (src/native/daemon/main.m) and TS contract (src/adapter/cocoa-bridge.ts)'
  );
  assert.deepEqual(
    vmList,
    tsList,
    'Mismatch between Node vm mocks (tests/hosts.ts) and TS contract (src/adapter/cocoa-bridge.ts)'
  );
}

function testNativeSafetyAndManifestConsistency(): void {
  const daemonMakefile = fs.readFileSync(path.join(ROOT, 'src/native/daemon/Makefile'), 'utf8');
  const daemonMakefileNoComments = daemonMakefile
    .split(/\r?\n/)
    .map(line => line.replace(/#.*$/, ''))
    .join('\n');
  assert(!/\bUIKit\b/.test(daemonMakefileNoComments), 'src/native/daemon/Makefile MUST NOT link UIKit');
  assert(daemonMakefileNoComments.includes('-fobjc-arc'), 'src/native/daemon/Makefile must enable -fobjc-arc');
  assert(
    daemonMakefileNoComments.includes('-sectcreate,__TEXT,__info_plist,Info.plist'),
    'src/native/daemon/Makefile must embed Info.plist via -sectcreate for TCC identity'
  );

  const launchdPlist = fs.readFileSync(path.join(ROOT, 'src/native/daemon/LaunchDaemon.plist'), 'utf8');
  assert(
    /<key>UserName<\/key>\s*<string>mobile<\/string>/.test(launchdPlist),
    'src/native/daemon/LaunchDaemon.plist must run under least-privilege UserName=mobile'
  );

  const drifted = syncManifest(ROOT, true);
  assert.deepEqual(
    drifted,
    [],
    `Manifest drift detected (${drifted.join(', ')}). Run \`npm run sync:manifest\`.`
  );
}

export async function runArchitectureTests(): Promise<void> {
  const manifest = await readManifest(ROOT);
  testDirectoryAndNamingAssertions(manifest.jsBundleName);
  testAstDependencyMatrix();
  testThreeWayBridgeSymbolAlignment();
  testNativeSafetyAndManifestConsistency();
  console.log('[PASS] Architecture, naming, AST dependency matrix, 3-way bridge & manifest gates');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runArchitectureTests().catch(err => {
    console.error(err);
    process.exitCode = 1;
  });
}

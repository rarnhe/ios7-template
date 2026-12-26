import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readManifest, validateHtmlInlineScriptsEs5, validateIos7Es5 } from '../build.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

export async function runCompatTests(): Promise<void> {
  const manifest = await readManifest(ROOT);

  // 1. Built iOS 7 JS bundle must pass strict ES5 syntax + JSC missing API scanner.
  const bundlePath = path.join(ROOT, 'dist', manifest.jsBundleName);
  assert(fs.existsSync(bundlePath), `Missing built bundle: dist/${manifest.jsBundleName}`);
  const bundleCode = fs.readFileSync(bundlePath, 'utf8');
  validateIos7Es5(bundleCode, `dist/${manifest.jsBundleName}`);

  // 2. Inline <script> in assets/index.html must pass strict ES5 + Safari 7 API scanner.
  const indexHtml = fs.readFileSync(path.join(ROOT, 'assets/index.html'), 'utf8');
  validateHtmlInlineScriptsEs5(indexHtml);

  // 3. Negative checks ensuring the validator catches ES6 syntax & missing iOS 7 APIs.
  assert.throws(() => validateIos7Es5('const x = () => 1;', 'arrow-fn'), /ES5 syntax error/);
  assert.throws(() => validateIos7Es5('var p = new Promise(function(){});', 'promise'), /Forbidden iOS 7 global "Promise"/);
  assert.throws(() => validateIos7Es5('var a = Object.assign({}, { x: 1 });', 'assign'), /Object\.assign/);
  assert.throws(() => validateIos7Es5('var ok = "abc".includes("a");', 'includes'), /\.includes\(\)/);
  assert.throws(() => validateIos7Es5('var ok = "abc".startsWith("a");', 'startsWith'), /\.startsWith\(\)/);
  assert.throws(() => validateIos7Es5('var r = fetch("/api/health");', 'fetch'), /Forbidden iOS 7 global "fetch"/);

  // 4. Allowed ES5.1 APIs must pass cleanly (no false positives inside string literals or property keys).
  validateIos7Es5(
    'var obj = { includes: true, Promise: "ok" }; var arr = [1, 2]; if (Array.isArray(arr)) { obj.includes = arr.indexOf(1) >= 0; }',
    'es5-safe-sample'
  );

  console.log('[PASS] iOS 7 ES5 syntax & JSC stdlib compatibility gates');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCompatTests().catch(err => {
    console.error(err);
    process.exitCode = 1;
  });
}

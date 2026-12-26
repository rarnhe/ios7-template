import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { HttpRequest } from '../src/port/http-port.ts';
import type { StoragePort } from '../src/port/storage-port.ts';
import {
  decodeBase64Utf8,
  encodeUtf8Base64,
  joinPosixPath,
  parseQueryParam,
  sanitizeFileName
} from '../src/shared/codec.ts';
import { createAppRouter } from '../src/core/router.ts';
import { startAppSession } from '../src/core/session.ts';

function createMemoryStorage(root = '/mem'): StoragePort & { files: Map<string, Buffer> } {
  const files = new Map<string, Buffer>();
  return {
    files,
    baseDir: () => root,
    stat: p => {
      const data = files.get(p);
      if (!data) return { exists: false, isDirectory: false, isFile: false, size: 0, mtimeMs: 0 };
      return { exists: true, isDirectory: false, isFile: true, size: data.length, mtimeMs: 1700000000000 };
    },
    listDir: dir => {
      const prefix = dir.replace(/\/+$/, '') + '/';
      const out = [];
      for (const [k, v] of files.entries()) {
        if (k.startsWith(prefix)) {
          out.push({ name: k.slice(prefix.length), size: v.length, mtimeMs: 1700000000000, isDirectory: false });
        }
      }
      return out.sort((a, b) => a.name.localeCompare(b.name));
    },
    readBase64: p => files.get(p)?.toString('base64') ?? null,
    writeBase64: (p, b64, append) => {
      const chunk = Buffer.from(b64, 'base64');
      const prev = append ? files.get(p) : undefined;
      files.set(p, prev ? Buffer.concat([prev, chunk]) : chunk);
      return true;
    },
    mkdirp: () => true,
    remove: p => files.delete(p),
    moveFile: (src, dst, append) => {
      const chunk = files.get(src);
      if (!chunk) return false;
      files.delete(src);
      const prev = append ? files.get(dst) : undefined;
      files.set(dst, prev ? Buffer.concat([prev, chunk]) : chunk);
      return true;
    }
  };
}

function makeReq(partial: Partial<HttpRequest>): HttpRequest {
  return {
    method: 'GET',
    url: '/',
    path: '/',
    query: '',
    headers: {},
    bodyText: '',
    remoteAddress: '127.0.0.1',
    ...partial
  };
}

export async function runCoreTests(): Promise<void> {
  // 1. Codec & sanitizer unit tests
  const sample = '你好 iOS 7 JSC 🚀 <script>';
  assert.equal(decodeBase64Utf8(encodeUtf8Base64(sample)), sample);
  assert.equal(decodeBase64Utf8(Buffer.from(sample, 'utf8').toString('base64')), sample);
  assert.equal(parseQueryParam('?name=%E6%B5%8B%E8%AF%95+1.txt&append=1', 'name'), '测试 1.txt');
  assert.equal(parseQueryParam('name=a&append=1', 'append'), '1');
  assert.equal(sanitizeFileName('../../evil:name?.txt '), 'evil_name_.txt');
  assert.equal(sanitizeFileName('CON.txt'), '_CON.txt');
  assert.equal(joinPosixPath('/var/mobile/data/', '/a.txt'), '/var/mobile/data/a.txt');

  // 2. Core router tests (including bodyFilePath native data-plane bypass)
  const storage = createMemoryStorage('/mem/data');
  const logs: string[] = [];
  const handler = createAppRouter({
    hostKind: 'ios7',
    appName: 'UnitApp',
    version: '1.0.0',
    storage,
    log: { info: m => logs.push(m), error: m => logs.push(m) },
    indexHtmlBase64: encodeUtf8Base64('<html><body>ok</body></html>')
  });

  const htmlRes = handler(makeReq({ method: 'GET', path: '/' }));
  assert.equal(htmlRes.status, 200);
  assert.equal(htmlRes.bodyText, '<html><body>ok</body></html>');

  // Simulate C/ObjC streamed temp file passed via bodyFilePath
  storage.files.set('/tmp/req-1.tmp', Buffer.from('streamed-payload', 'utf8'));
  const postRes = handler(
    makeReq({ method: 'POST', path: '/api/items', query: 'name=note.txt', bodyFilePath: '/tmp/req-1.tmp' })
  );
  assert.equal(postRes.status, 200);
  assert.deepEqual(JSON.parse(postRes.bodyText || '{}'), { ok: true, name: 'note.txt', viaFilePath: true });
  assert.equal(storage.files.get('/mem/data/note.txt')?.toString('utf8'), 'streamed-payload');

  const dlRes = handler(makeReq({ method: 'GET', path: '/api/items/download', query: 'name=note.txt' }));
  assert.equal(dlRes.status, 200);
  assert.equal(dlRes.filePath, '/mem/data/note.txt');

  const healthRes = handler(makeReq({ method: 'GET', path: '/api/health' }));
  assert.equal(JSON.parse(healthRes.bodyText || '{}').itemCount, 1);

  const delRes = handler(makeReq({ method: 'DELETE', path: '/api/items', query: 'name=note.txt' }));
  assert.equal(delRes.status, 200);
  assert.equal(storage.files.has('/mem/data/note.txt'), false);

  // 3. Session lifecycle coordinator
  let openedUrl = '';
  let stopped = false;
  const session = startAppSession(
    {
      hostKind: 'ios7',
      server: { start: p => p, stop: () => { stopped = true; }, lanIp: () => '192.168.1.20' },
      storage,
      browser: { open: u => { openedUrl = u; return true; } },
      log: { info: m => logs.push(m), error: m => logs.push(m) },
      handler
    },
    { port: 8787, openBrowser: true }
  );
  assert.equal(session.status().running, true);
  assert.equal(session.status().url, 'http://192.168.1.20:8787/');
  assert.equal(openedUrl, 'http://127.0.0.1:8787/');
  session.stop();
  assert.equal(stopped, true);
  assert.equal(session.status().running, false);

  console.log('[PASS] Shared codec, core router & session unit tests');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCoreTests().catch(err => {
    console.error(err);
    process.exitCode = 1;
  });
}

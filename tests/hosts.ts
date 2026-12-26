import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { readManifest } from '../build.ts';
import { startNodeHost } from '../src/host/node.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/**
 * Canonical list of bridge mocks wired into the Node `vm` iOS 7 JSC simulator.
 * Checked by tests/architecture.ts against both src/native/daemon/main.m and src/adapter/cocoa-bridge.ts.
 */
export const IOS7_VM_MOCK_SYMBOLS = [
  '__ios7Log',
  '__ios7GetLanIp',
  '__ios7IsUserToggle',
  '__ios7OpenUrl',
  '__ios7SetTimeout',
  '__ios7ClearTimeout',
  '__ios7GetBaseDir',
  '__ios7StatFile',
  '__ios7ListFiles',
  '__ios7ReadFileBase64',
  '__ios7WriteFileBase64',
  '__ios7Mkdirp',
  '__ios7DeleteFile',
  '__ios7MoveFile',
  '__ios7HttpStart',
  '__ios7HttpStop'
] as const;

function extractEmbeddedPayload(code: string, varName: string): Buffer {
  const re = new RegExp('var ' + varName + '=\\[([\\s\\S]*?)\\]\\.join\\(""\\);');
  const match = re.exec(code);
  assert(match, `Missing embedded Base64 payload ${varName}`);
  const joined = (JSON.parse('[' + match[1] + ']') as string[]).join('');
  return Buffer.from(joined, 'base64');
}

async function testIos7VmSimulation(): Promise<void> {
  const manifest = await readManifest(ROOT);
  const bundlePath = path.join(ROOT, 'dist', manifest.jsBundleName);
  const code = fs.readFileSync(bundlePath, 'utf8');

  // Verify exact byte-for-byte HTML embedding.
  assert.deepEqual(
    extractEmbeddedPayload(code, 'appHtmlBase64'),
    fs.readFileSync(path.join(ROOT, 'assets/index.html'))
  );

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ios7-vm-sim-'));
  const dataDir = path.join(tmpDir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });

  let openedUrl = '';
  let httpStopped = false;
  let boundPort = 0;
  const serverState: {
    handler: ((req: Record<string, unknown>) => Record<string, unknown>) | null;
  } = { handler: null };
  const logs: string[] = [];
  let timerSeq = 0;

  try {
    const sandbox: Record<string, unknown> = {
      __ios7Log: (msg: string) => logs.push(msg),
      __ios7GetLanIp: () => '192.168.1.42',
      __ios7IsUserToggle: () => true,
      __ios7OpenUrl: (url: string) => {
        openedUrl = url;
        return true;
      },
      __ios7SetTimeout: (_fn: () => void, _ms: number) => ++timerSeq,
      __ios7ClearTimeout: (_id: number) => {},
      __ios7GetBaseDir: () => dataDir,
      __ios7StatFile: (p: string) => {
        if (!fs.existsSync(p)) {
          return { exists: false, isDirectory: false, isFile: false, size: 0, mtimeMs: 0 };
        }
        const st = fs.statSync(p);
        return {
          exists: true,
          isDirectory: st.isDirectory(),
          isFile: st.isFile(),
          size: st.size,
          mtimeMs: st.mtimeMs
        };
      },
      __ios7ListFiles: (dir: string) => {
        if (!fs.existsSync(dir)) return [];
        return fs.readdirSync(dir, { withFileTypes: true }).map(ent => {
          const st = fs.statSync(path.join(dir, ent.name));
          return {
            name: ent.name,
            size: st.size,
            mtimeMs: st.mtimeMs,
            isDirectory: ent.isDirectory()
          };
        });
      },
      __ios7ReadFileBase64: (p: string, offset: number, len: number) => {
        if (!fs.existsSync(p)) return null;
        const buf = fs.readFileSync(p);
        const end = len > 0 ? offset + len : buf.length;
        return buf.subarray(offset, end).toString('base64');
      },
      __ios7WriteFileBase64: (p: string, b64: string, append: boolean) => {
        fs.mkdirSync(path.dirname(p), { recursive: true });
        const buf = Buffer.from(b64, 'base64');
        if (append) fs.appendFileSync(p, buf);
        else fs.writeFileSync(p, buf);
        return true;
      },
      __ios7Mkdirp: (p: string) => {
        fs.mkdirSync(p, { recursive: true });
        return true;
      },
      __ios7DeleteFile: (p: string) => {
        if (!fs.existsSync(p)) return false;
        fs.rmSync(p, { force: true });
        return true;
      },
      __ios7MoveFile: (src: string, dst: string, append: boolean) => {
        if (!fs.existsSync(src)) return false;
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        if (append && fs.existsSync(dst)) {
          fs.appendFileSync(dst, fs.readFileSync(src));
          fs.rmSync(src, { force: true });
        } else {
          fs.renameSync(src, dst);
        }
        return true;
      },
      __ios7HttpStart: (port: number, handler: (req: Record<string, unknown>) => Record<string, unknown>) => {
        boundPort = port;
        serverState.handler = handler;
        return port;
      },
      __ios7HttpStop: () => {
        httpStopped = true;
      }
    };

    assert.deepEqual(
      Object.keys(sandbox).sort(),
      [...IOS7_VM_MOCK_SYMBOLS].sort(),
      'VM sandbox bridge keys must match IOS7_VM_MOCK_SYMBOLS'
    );

    const ctx = vm.createContext(sandbox);
    vm.runInContext(code, ctx, { filename: manifest.jsBundleName });

    const startFn = ctx.start as (opts?: Record<string, unknown>) => Record<string, unknown>;
    const statusFn = ctx.status as () => Record<string, unknown>;
    const stopFn = ctx.stop as () => void;

    const st = startFn({ isUserToggle: true });
    assert.equal(st.running, true);
    assert.equal(st.host, 'ios7');
    assert.equal(boundPort, manifest.defaultPort);
    assert.equal(openedUrl, `http://127.0.0.1:${manifest.defaultPort}/`);
    assert(serverState.handler !== null, 'Expected __ios7HttpStart to receive route handler');

    // Verify native bodyFilePath data-plane bypass end-to-end inside VM.
    const stagedUpload = path.join(tmpDir, 'req-1.tmp');
    fs.writeFileSync(stagedUpload, 'hello-from-c-socket', 'utf8');
    const postRes = serverState.handler({
      method: 'POST',
      url: '/api/items?name=vm-test.txt',
      path: '/api/items',
      query: 'name=vm-test.txt',
      headers: {},
      bodyText: '',
      bodyFilePath: stagedUpload,
      remoteAddress: '127.0.0.1'
    });
    assert.equal(postRes.status, 200);
    assert.equal(fs.readFileSync(path.join(dataDir, 'vm-test.txt'), 'utf8'), 'hello-from-c-socket');

    const healthRes = serverState.handler({
      method: 'GET',
      url: '/api/health',
      path: '/api/health',
      query: '',
      headers: {},
      bodyText: '',
      remoteAddress: '127.0.0.1'
    });
    assert.equal(healthRes.status, 200);
    const health = JSON.parse(String(healthRes.bodyText));
    assert.equal(health.host, 'ios7');
    assert.equal(health.itemCount, 1);

    stopFn();
    assert.equal(httpStopped, true);
    assert.equal(statusFn().running, false);
    assert(logs.length > 0, 'Expected iOS 7 VM host to emit lifecycle logs');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testNodeHostIntegration(): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'node-host-sim-'));
  const handle = startNodeHost({ port: 0, rootDir: tmpDir, openBrowser: false });

  try {
    const port = await handle.server.waitListening();
    const base = `http://127.0.0.1:${port}`;

    const healthRes = await fetch(`${base}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as { ok: boolean; host: string; itemCount: number };
    assert.equal(health.ok, true);
    assert.equal(health.host, 'node');
    assert.equal(health.itemCount, 0);

    const saveRes = await fetch(`${base}/api/items?name=hello.txt`, {
      method: 'POST',
      body: 'node-streamed-content'
    });
    assert.equal(saveRes.status, 200);
    const saved = (await saveRes.json()) as { ok: boolean; viaFilePath: boolean };
    assert.equal(saved.ok, true);
    assert.equal(saved.viaFilePath, true);

    const dlRes = await fetch(`${base}/api/items/download?name=hello.txt`);
    assert.equal(dlRes.status, 200);
    assert.equal(await dlRes.text(), 'node-streamed-content');

    const delRes = await fetch(`${base}/api/items?name=hello.txt`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);
  } finally {
    handle.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export async function runHostTests(): Promise<void> {
  await testIos7VmSimulation();
  await testNodeHostIntegration();
  console.log('[PASS] iOS 7 JSC VM sandbox & Node.js host integration tests');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runHostTests().catch(err => {
    console.error(err);
    process.exitCode = 1;
  });
}

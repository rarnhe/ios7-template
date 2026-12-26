import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { HostStartOptions } from '../port/http-port.ts';
import type { AppManifestMeta } from '../shared/types.ts';
import { createAppRouter } from '../core/router.ts';
import { startAppSession, type ActiveSession } from '../core/session.ts';
import {
  createNodeBrowser,
  createNodeHttpServer,
  createNodeLog,
  type NodeHttpServer
} from '../adapter/node-http.ts';
import { createNodeStorage } from '../adapter/node-storage.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

function loadManifest(): AppManifestMeta {
  return JSON.parse(fs.readFileSync(path.join(ROOT, 'app.manifest.json'), 'utf8')) as AppManifestMeta;
}

export interface NodeHostHandle {
  session: ActiveSession;
  server: NodeHttpServer;
  stop(): void;
}

export function startNodeHost(options: HostStartOptions = {}): NodeHostHandle {
  const manifest = loadManifest();
  const rootDir = options.rootDir ?? process.env.ROOT_DIR ?? path.join(os.tmpdir(), `${manifest.name}-data`);
  const port = options.port ?? (process.env.PORT ? Number(process.env.PORT) : manifest.defaultPort);
  const indexHtmlBase64 = fs.readFileSync(path.join(ROOT, 'assets/index.html')).toString('base64');

  const log = createNodeLog();
  const storage = createNodeStorage(rootDir);
  const server = createNodeHttpServer(log);
  const browser = createNodeBrowser(log);
  const handler = createAppRouter({
    hostKind: 'node',
    appName: options.title ?? manifest.displayName,
    version: manifest.version,
    storage,
    log,
    indexHtmlBase64
  });

  const session = startAppSession(
    { hostKind: 'node', server, storage, browser, log, handler },
    { port, openBrowser: options.openBrowser ?? false }
  );

  return {
    session,
    server,
    stop: () => session.stop()
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const handle = startNodeHost();
  const shutdown = () => {
    handle.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

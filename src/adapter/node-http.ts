import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type {
  BrowserPort,
  HttpRequest,
  HttpServerPort,
  LogPort,
  RouteHandler,
  TimerPort
} from '../port/http-port.ts';

export function selectLanIpv4(): string {
  const ifaces = os.networkInterfaces();
  for (const [name, entries] of Object.entries(ifaces)) {
    if (!entries || /vEthernet|WSL|docker|virbr|lo\b/i.test(name)) continue;
    for (const entry of entries) {
      if (entry.family === 'IPv4' && !entry.internal && !entry.address.startsWith('169.254.')) {
        return entry.address;
      }
    }
  }
  return '127.0.0.1';
}

export function createNodeLog(): LogPort {
  return {
    info: msg => console.log(`[INFO] ${msg}`),
    error: msg => console.error(`[ERROR] ${msg}`)
  };
}

export function createNodeBrowser(log: LogPort): BrowserPort {
  return {
    open: url => {
      log.info(`Open in browser: ${url}`);
      return true;
    }
  };
}

export function createNodeTimers(): TimerPort {
  let seq = 0;
  const handles = new Map<number, ReturnType<typeof setTimeout>>();
  return {
    setTimeout: (fn, ms) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        handles.delete(id);
        fn();
      }, ms);
      handles.set(id, timer);
      return id;
    },
    clearTimeout: id => {
      const timer = handles.get(id);
      if (timer) {
        clearTimeout(timer);
        handles.delete(id);
      }
    },
    clearAll: () => {
      for (const timer of handles.values()) {
        clearTimeout(timer);
      }
      handles.clear();
    }
  };
}

export interface NodeHttpServer extends HttpServerPort {
  waitListening(): Promise<number>;
}

export function createNodeHttpServer(log: LogPort): NodeHttpServer {
  let server: http.Server | null = null;
  let boundPort = 0;
  let listeningPromise: Promise<number> = Promise.resolve(0);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ios7-template-http-'));
  let tmpSeq = 0;

  return {
    start(port: number, handler: RouteHandler): number {
      if (server) {
        server.close();
        server = null;
      }

      server = http.createServer((req, res) => {
        const rawUrl = req.url || '/';
        const qIdx = rawUrl.indexOf('?');
        const reqPath = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;
        const query = qIdx >= 0 ? rawUrl.slice(qIdx + 1) : '';
        const headers: { [key: string]: string } = {};
        for (const [k, v] of Object.entries(req.headers)) {
          if (typeof v === 'string') headers[k.toLowerCase()] = v;
          else if (Array.isArray(v)) headers[k.toLowerCase()] = v.join(', ');
        }

        const method = (req.method || 'GET').toUpperCase();
        const hasBody = method === 'POST' || method === 'PUT' || method === 'PATCH';

        const dispatch = (bodyText: string, bodyFilePath?: string) => {
          const httpReq: HttpRequest = {
            method,
            url: rawUrl,
            path: reqPath,
            query,
            headers,
            bodyText,
            bodyFilePath,
            remoteAddress: req.socket.remoteAddress || '127.0.0.1'
          };

          try {
            const response = handler(httpReq);
            if (response.filePath && fs.existsSync(response.filePath)) {
              const st = fs.statSync(response.filePath);
              res.writeHead(response.status, {
                ...response.headers,
                'Content-Length': String(st.size)
              });
              fs.createReadStream(response.filePath).pipe(res);
              return;
            }
            const bodyBuf =
              typeof response.bodyBase64 === 'string'
                ? Buffer.from(response.bodyBase64, 'base64')
                : Buffer.from(response.bodyText || '', 'utf8');
            res.writeHead(response.status, {
              ...response.headers,
              'Content-Length': String(bodyBuf.length)
            });
            res.end(bodyBuf);
          } catch (err) {
            log.error(`HTTP route error: ${String(err)}`);
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ error: 'Internal server error' }));
          } finally {
            if (bodyFilePath && fs.existsSync(bodyFilePath)) {
              fs.rmSync(bodyFilePath, { force: true });
            }
          }
        };

        if (!hasBody) {
          req.resume();
          dispatch('');
          return;
        }

        // Mirror iOS 7 native data-plane bypass: stream request payload straight to temp file.
        const tempFile = path.join(tmpDir, `req-${++tmpSeq}.tmp`);
        const out = fs.createWriteStream(tempFile);
        req.pipe(out);
        out.on('finish', () => dispatch('', tempFile));
        out.on('error', err => {
          log.error(`Failed writing request temp file: ${String(err)}`);
          res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: 'Upload stream failed' }));
        });
      });

      listeningPromise = new Promise<number>((resolve, reject) => {
        server!.once('error', reject);
        server!.listen(port, '0.0.0.0', () => {
          const addr = server!.address();
          boundPort = typeof addr === 'object' && addr ? addr.port : port;
          resolve(boundPort);
        });
      });

      boundPort = port;
      return boundPort;
    },
    stop(): void {
      if (server) {
        server.close();
        server = null;
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
    lanIp(): string {
      return selectLanIpv4();
    },
    waitListening(): Promise<number> {
      return listeningPromise;
    }
  };
}

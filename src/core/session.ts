import type {
  BrowserPort,
  HostStatus,
  HttpServerPort,
  LogPort,
  RouteHandler
} from '../port/http-port.ts';
import type { StoragePort } from '../port/storage-port.ts';
import type { HostKind } from '../shared/types.ts';

export interface SessionDependencies {
  hostKind: HostKind;
  server: HttpServerPort;
  storage: StoragePort;
  browser: BrowserPort;
  log: LogPort;
  handler: RouteHandler;
}

export interface SessionStartOptions {
  port: number;
  openBrowser: boolean;
}

export interface ActiveSession {
  status(): HostStatus;
  stop(): void;
}

export function startAppSession(
  deps: SessionDependencies,
  options: SessionStartOptions
): ActiveSession {
  var boundPort = deps.server.start(options.port, deps.handler);
  var ip = deps.server.lanIp() || '127.0.0.1';
  var shareUrl = 'http://' + ip + ':' + boundPort + '/';
  var running = true;

  deps.log.info('[' + deps.hostKind + '] Listening on ' + shareUrl);

  if (options.openBrowser) {
    var opened = deps.browser.open('http://127.0.0.1:' + boundPort + '/');
    if (!opened) {
      deps.log.info('Browser open skipped or unavailable for ' + shareUrl);
    }
  }

  return {
    status: function (): HostStatus {
      return {
        running: running,
        host: deps.hostKind,
        port: boundPort,
        url: shareUrl,
        rootDir: deps.storage.baseDir()
      };
    },
    stop: function (): void {
      if (!running) return;
      running = false;
      deps.server.stop();
      deps.log.info('[' + deps.hostKind + '] Stopped');
    }
  };
}

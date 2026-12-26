import type { HostStartOptions, HostStatus, TimerPort } from '../port/http-port.ts';
import { createAppRouter } from '../core/router.ts';
import { startAppSession, type ActiveSession } from '../core/session.ts';
import { getIos7Bridge } from '../adapter/cocoa-bridge.ts';
import {
  createCocoaBrowser,
  createCocoaHttpServer,
  createCocoaLog,
  createCocoaTimers,
  isCocoaUserToggle
} from '../adapter/cocoa-http.ts';
import { createCocoaStorage } from '../adapter/cocoa-storage.ts';

declare const __APP_HTML_BASE64__: string;
declare const __APP_NAME__: string;
declare const __APP_VERSION__: string;
declare const __APP_DEFAULT_PORT__: number;

var activeSession: ActiveSession | null = null;
var activeTimers: TimerPort | null = null;

export function stop(): void {
  if (activeSession) {
    try {
      activeSession.stop();
    } finally {
      activeSession = null;
    }
  }
  if (activeTimers) {
    activeTimers.clearAll();
    activeTimers = null;
  }
}

export function start(opts?: HostStartOptions): HostStatus {
  stop();
  var options = opts || {};
  var port = typeof options.port === 'number' ? options.port : __APP_DEFAULT_PORT__;
  var openBrowser =
    typeof options.openBrowser === 'boolean'
      ? options.openBrowser
      : typeof options.isUserToggle === 'boolean'
        ? options.isUserToggle
        : isCocoaUserToggle();

  var log = createCocoaLog();
  activeTimers = createCocoaTimers();
  var storage = createCocoaStorage(options.rootDir);
  var server = createCocoaHttpServer(log);
  var browser = createCocoaBrowser(log);
  var handler = createAppRouter({
    hostKind: 'ios7',
    appName: options.title || __APP_NAME__,
    version: __APP_VERSION__,
    storage: storage,
    log: log,
    indexHtmlBase64: __APP_HTML_BASE64__
  });

  activeSession = startAppSession(
    {
      hostKind: 'ios7',
      server: server,
      storage: storage,
      browser: browser,
      log: log,
      handler: handler
    },
    { port: port, openBrowser: openBrowser }
  );

  return status();
}

export function status(): HostStatus {
  if (!activeSession) {
    return {
      running: false,
      host: 'ios7',
      port: 0,
      url: '',
      rootDir: ''
    };
  }
  return activeSession.status();
}

// Expose lifecycle hooks on the JSC global object for daemon/main.m and VM tests.
var hostGlobal = getIos7Bridge() as unknown as {
  start?: typeof start;
  stop?: typeof stop;
  status?: typeof status;
};
hostGlobal.start = start;
hostGlobal.stop = stop;
hostGlobal.status = status;

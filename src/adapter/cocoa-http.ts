import type {
  BrowserPort,
  HttpServerPort,
  LogPort,
  RouteHandler,
  TimerPort
} from '../port/http-port.ts';
import { getIos7Bridge } from './cocoa-bridge.ts';

export function createCocoaLog(): LogPort {
  var g = getIos7Bridge();
  return {
    info: function (msg: string): void {
      if (typeof g.__ios7Log === 'function') {
        g.__ios7Log('[INFO] ' + msg);
      }
    },
    error: function (msg: string): void {
      if (typeof g.__ios7Log === 'function') {
        g.__ios7Log('[ERROR] ' + msg);
      }
    }
  };
}

export function isCocoaUserToggle(): boolean {
  var g = getIos7Bridge();
  return typeof g.__ios7IsUserToggle === 'function' ? !!g.__ios7IsUserToggle() : false;
}

export function createCocoaBrowser(log: LogPort): BrowserPort {
  var g = getIos7Bridge();
  return {
    open: function (url: string): boolean {
      if (typeof g.__ios7OpenUrl !== 'function') {
        return false;
      }
      var ok = !!g.__ios7OpenUrl(url);
      if (!ok) {
        log.error('Native __ios7OpenUrl failed for ' + url);
      }
      return ok;
    }
  };
}

export function createCocoaTimers(): TimerPort {
  var g = getIos7Bridge();
  var activeIds: { [key: string]: number } = {};
  return {
    setTimeout: function (fn: () => void, ms: number): number {
      if (typeof g.__ios7SetTimeout !== 'function') return 0;
      var id = g.__ios7SetTimeout(function () {
        delete activeIds[String(id)];
        fn();
      }, ms);
      activeIds[String(id)] = id;
      return id;
    },
    clearTimeout: function (id: number): void {
      delete activeIds[String(id)];
      if (typeof g.__ios7ClearTimeout === 'function') {
        g.__ios7ClearTimeout(id);
      }
    },
    clearAll: function (): void {
      var keys = Object.keys(activeIds);
      for (var i = 0; i < keys.length; i++) {
        var id = activeIds[keys[i]];
        delete activeIds[keys[i]];
        if (typeof g.__ios7ClearTimeout === 'function') {
          g.__ios7ClearTimeout(id);
        }
      }
    }
  };
}

export function createCocoaHttpServer(log: LogPort): HttpServerPort {
  var g = getIos7Bridge();
  return {
    start: function (port: number, handler: RouteHandler): number {
      if (typeof g.__ios7HttpStart !== 'function') {
        throw new Error('Missing native bridge __ios7HttpStart');
      }
      var bound = g.__ios7HttpStart(port, function (req) {
        try {
          return handler(req);
        } catch (err) {
          log.error('Unhandled route error: ' + String(err));
          return {
            status: 500,
            headers: { 'Content-Type': 'application/json; charset=utf-8' },
            bodyText: JSON.stringify({ error: 'Internal server error' })
          };
        }
      });
      if (bound <= 0) {
        throw new Error('Native HTTP server failed to bind port ' + port);
      }
      return bound;
    },
    stop: function (): void {
      if (typeof g.__ios7HttpStop === 'function') {
        g.__ios7HttpStop();
      }
    },
    lanIp: function (): string {
      return typeof g.__ios7GetLanIp === 'function' ? g.__ios7GetLanIp() || '127.0.0.1' : '127.0.0.1';
    }
  };
}

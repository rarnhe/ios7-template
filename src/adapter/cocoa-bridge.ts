import type { HttpRequest, HttpResponse } from '../port/http-port.ts';
import type { FileStat } from '../port/storage-port.ts';

export interface NativeDirEntry {
  name: string;
  size: number;
  mtimeMs: number;
  isDirectory: boolean;
}

/**
 * Canonical list of Objective-C JavaScriptCore bridge functions registered in
 * src/native/daemon/main.m and mocked in tests/hosts.ts.
 * tests/architecture.ts asserts 3-way set equality across ObjC, TS, and VM tests.
 */
export var IOS7_BRIDGE_SYMBOLS = [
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

export interface Ios7BridgeGlobals {
  __ios7Log?: (msg: string) => void;
  __ios7GetLanIp?: () => string;
  __ios7IsUserToggle?: () => boolean;
  __ios7OpenUrl?: (url: string) => boolean;
  __ios7SetTimeout?: (fn: () => void, ms: number) => number;
  __ios7ClearTimeout?: (id: number) => void;
  __ios7GetBaseDir?: () => string;
  __ios7StatFile?: (filePath: string) => FileStat;
  __ios7ListFiles?: (dirPath: string) => NativeDirEntry[];
  __ios7ReadFileBase64?: (filePath: string, offset: number, length: number) => string | null;
  __ios7WriteFileBase64?: (filePath: string, base64: string, append: boolean) => boolean;
  __ios7Mkdirp?: (dirPath: string) => boolean;
  __ios7DeleteFile?: (filePath: string) => boolean;
  __ios7MoveFile?: (srcPath: string, destPath: string, append: boolean) => boolean;
  __ios7HttpStart?: (port: number, handler: (req: HttpRequest) => HttpResponse) => number;
  __ios7HttpStop?: () => void;
}

export function getIos7Bridge(): Ios7BridgeGlobals {
  var selfObj = (function (this: unknown) {
    return this;
  })();
  return (selfObj || Function('return this')()) as Ios7BridgeGlobals;
}

import type { FileStat, StoragePort } from '../port/storage-port.ts';
import type { ItemEntry } from '../shared/types.ts';
import { getIos7Bridge } from './cocoa-bridge.ts';

export function createCocoaStorage(rootOverride?: string): StoragePort {
  var g = getIos7Bridge();
  return {
    baseDir: function (): string {
      if (rootOverride) return rootOverride;
      if (typeof g.__ios7GetBaseDir === 'function') {
        var dir = g.__ios7GetBaseDir();
        if (dir) return dir;
      }
      return '/var/mobile/Library/AppShell/data';
    },
    stat: function (filePath: string): FileStat {
      if (typeof g.__ios7StatFile === 'function') {
        return g.__ios7StatFile(filePath);
      }
      return { exists: false, isDirectory: false, isFile: false, size: 0, mtimeMs: 0 };
    },
    listDir: function (dirPath: string): ItemEntry[] {
      if (typeof g.__ios7ListFiles !== 'function') return [];
      var raw = g.__ios7ListFiles(dirPath) || [];
      var out: ItemEntry[] = [];
      for (var i = 0; i < raw.length; i++) {
        var e = raw[i];
        out.push({
          name: String(e.name || ''),
          size: Number(e.size || 0),
          mtimeMs: Number(e.mtimeMs || 0),
          isDirectory: !!e.isDirectory
        });
      }
      return out;
    },
    readBase64: function (filePath: string, offset: number, length: number): string | null {
      if (typeof g.__ios7ReadFileBase64 !== 'function') return null;
      return g.__ios7ReadFileBase64(filePath, offset, length);
    },
    writeBase64: function (filePath: string, base64: string, append: boolean): boolean {
      if (typeof g.__ios7WriteFileBase64 !== 'function') return false;
      return !!g.__ios7WriteFileBase64(filePath, base64, append);
    },
    mkdirp: function (dirPath: string): boolean {
      if (typeof g.__ios7Mkdirp !== 'function') return false;
      return !!g.__ios7Mkdirp(dirPath);
    },
    remove: function (filePath: string): boolean {
      if (typeof g.__ios7DeleteFile !== 'function') return false;
      return !!g.__ios7DeleteFile(filePath);
    },
    moveFile: function (srcPath: string, destPath: string, append: boolean): boolean {
      if (typeof g.__ios7MoveFile !== 'function') return false;
      return !!g.__ios7MoveFile(srcPath, destPath, append);
    }
  };
}

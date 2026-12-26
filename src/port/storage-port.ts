import type { ItemEntry } from '../shared/types.ts';

export interface FileStat {
  exists: boolean;
  isDirectory: boolean;
  isFile: boolean;
  size: number;
  mtimeMs: number;
}

export interface StoragePort {
  baseDir(): string;
  stat(filePath: string): FileStat;
  listDir(dirPath: string): ItemEntry[];
  readBase64(filePath: string, offset: number, length: number): string | null;
  writeBase64(filePath: string, base64: string, append: boolean): boolean;
  mkdirp(dirPath: string): boolean;
  remove(filePath: string): boolean;
  moveFile(srcPath: string, destPath: string, append: boolean): boolean;
}

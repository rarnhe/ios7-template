import fs from 'node:fs';
import path from 'node:path';
import type { FileStat, StoragePort } from '../port/storage-port.ts';
import type { ItemEntry } from '../shared/types.ts';

export function createNodeStorage(rootDir: string): StoragePort {
  const resolvedRoot = path.resolve(rootDir);

  return {
    baseDir(): string {
      return resolvedRoot;
    },
    stat(filePath: string): FileStat {
      if (!fs.existsSync(filePath)) {
        return { exists: false, isDirectory: false, isFile: false, size: 0, mtimeMs: 0 };
      }
      const st = fs.statSync(filePath);
      return {
        exists: true,
        isDirectory: st.isDirectory(),
        isFile: st.isFile(),
        size: st.size,
        mtimeMs: st.mtimeMs
      };
    },
    listDir(dirPath: string): ItemEntry[] {
      if (!fs.existsSync(dirPath)) return [];
      const entries = fs.readdirSync(dirPath, { withFileTypes: true });
      return entries
        .map(ent => {
          const full = path.join(dirPath, ent.name);
          const st = fs.statSync(full);
          return {
            name: ent.name,
            size: st.size,
            mtimeMs: st.mtimeMs,
            isDirectory: ent.isDirectory()
          };
        })
        .sort((a, b) => a.name.localeCompare(b.name));
    },
    readBase64(filePath: string, offset: number, length: number): string | null {
      if (!fs.existsSync(filePath)) return null;
      const fd = fs.openSync(filePath, 'r');
      try {
        const st = fs.fstatSync(fd);
        const start = Math.max(0, offset);
        const toRead = length > 0 ? Math.min(length, Math.max(0, st.size - start)) : Math.max(0, st.size - start);
        const buf = Buffer.alloc(toRead);
        const bytesRead = fs.readSync(fd, buf, 0, toRead, start);
        return buf.subarray(0, bytesRead).toString('base64');
      } finally {
        fs.closeSync(fd);
      }
    },
    writeBase64(filePath: string, base64: string, append: boolean): boolean {
      try {
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        const buf = Buffer.from(base64, 'base64');
        if (append) fs.appendFileSync(filePath, buf);
        else fs.writeFileSync(filePath, buf);
        return true;
      } catch {
        return false;
      }
    },
    mkdirp(dirPath: string): boolean {
      try {
        fs.mkdirSync(dirPath, { recursive: true });
        return true;
      } catch {
        return false;
      }
    },
    remove(filePath: string): boolean {
      try {
        if (!fs.existsSync(filePath)) return false;
        fs.rmSync(filePath, { force: true });
        return true;
      } catch {
        return false;
      }
    },
    moveFile(srcPath: string, destPath: string, append: boolean): boolean {
      try {
        if (!fs.existsSync(srcPath)) return false;
        fs.mkdirSync(path.dirname(destPath), { recursive: true });
        if (append && fs.existsSync(destPath)) {
          fs.appendFileSync(destPath, fs.readFileSync(srcPath));
          fs.rmSync(srcPath, { force: true });
          return true;
        }
        try {
          fs.renameSync(srcPath, destPath);
        } catch {
          fs.copyFileSync(srcPath, destPath);
          fs.rmSync(srcPath, { force: true });
        }
        return true;
      } catch {
        return false;
      }
    }
  };
}

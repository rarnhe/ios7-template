export type HostKind = 'ios7' | 'node';

export interface AppManifestMeta {
  name: string;
  displayName: string;
  version: string;
  defaultPort: number;
  defaultTitle: string;
  runtimeDir: string;
}

export interface ItemEntry {
  name: string;
  size: number;
  mtimeMs: number;
  isDirectory: boolean;
}

export interface HealthPayload {
  ok: boolean;
  host: HostKind;
  appName: string;
  version: string;
  baseDir: string;
  itemCount: number;
}

export interface ItemsListPayload {
  host: HostKind;
  baseDir: string;
  items: ItemEntry[];
}

export interface ItemWritePayload {
  ok: boolean;
  name: string;
  viaFilePath: boolean;
}

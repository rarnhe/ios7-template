import type { HostKind } from '../shared/types.ts';

export interface HttpRequest {
  method: string;
  url: string;
  path: string;
  query: string;
  headers: { [key: string]: string };
  bodyText: string;
  bodyBase64?: string;
  /**
   * Native data-plane bypass: large request payloads are streamed directly to a
   * temporary file by C/ObjC or Node and handed to JS as a file path (zero Base64 bloat).
   */
  bodyFilePath?: string;
  remoteAddress: string;
}

export interface HttpResponse {
  status: number;
  headers: { [key: string]: string };
  bodyText?: string;
  bodyBase64?: string;
  /**
   * Native data-plane bypass: stream a file directly from disk to the socket.
   */
  filePath?: string;
}

export type RouteHandler = (req: HttpRequest) => HttpResponse;

export interface HttpServerPort {
  start(port: number, handler: RouteHandler): number;
  stop(): void;
  lanIp(): string;
}

export interface BrowserPort {
  open(url: string): boolean;
}

export interface LogPort {
  info(message: string): void;
  error(message: string): void;
}

export interface TimerPort {
  setTimeout(fn: () => void, ms: number): number;
  clearTimeout(id: number): void;
  clearAll(): void;
}

export interface HostStartOptions {
  port?: number;
  rootDir?: string;
  title?: string;
  openBrowser?: boolean;
  isUserToggle?: boolean;
}

export interface HostStatus {
  running: boolean;
  host: HostKind;
  port: number;
  url: string;
  rootDir: string;
}

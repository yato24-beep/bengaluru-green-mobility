/**
 * Minimal ambient declarations for Node built-ins used by offline GTFS scripts
 * and test benchmarks, avoiding an extra @types/node dependency.
 */
declare module 'node:fs' {
  export function existsSync(path: string): boolean;
  export function mkdirSync(path: string, options?: { recursive?: boolean }): void;
  export function rmSync(path: string, options?: { recursive?: boolean; force?: boolean }): void;
  export function readFileSync(path: string, encoding: 'utf8'): string;
  export function readFileSync(path: string): Uint8Array;
  export function writeFileSync(path: string, data: string | Uint8Array): void;
  export function statSync(path: string): { mtime: Date; size: number };
  export function openSync(path: string, flags: string): number;
  export function readSync(
    fd: number,
    buffer: Uint8Array,
    offset: number,
    length: number,
    position: number | null
  ): number;
  export function closeSync(fd: number): void;
  export function createReadStream(
    path: string,
    options?: { encoding?: 'utf8'; highWaterMark?: number }
  ): NodeJS.ReadableStream & {
    on(event: 'data', cb: (chunk: Uint8Array | string) => void): unknown;
    on(event: 'end', cb: () => void): unknown;
    on(event: 'error', cb: (err: Error) => void): unknown;
    pause(): void;
    resume(): void;
  };
  export function createWriteStream(
    path: string,
    options?: { encoding?: 'utf8' }
  ): {
    write(chunk: Uint8Array | string): boolean;
    end(cb?: () => void): void;
    once(event: 'drain', cb: () => void): unknown;
    on(event: 'error', cb: (err: Error) => void): unknown;
  };
}

declare module 'node:path' {
  export function resolve(...paths: string[]): string;
  export function join(...paths: string[]): string;
  export function dirname(p: string): string;
  export function basename(p: string): string;
}

declare module 'node:readline' {
  export function createInterface(opts: {
    input: unknown;
    crlfDelay?: number;
  }): AsyncIterable<string>;
}

declare module 'node:crypto' {
  export function createHash(alg: string): {
    update(data: Uint8Array | string): void;
    digest(encoding: 'hex'): string;
  };
}

declare module 'node:zlib' {
  export function inflateRawSync(buf: Uint8Array): Uint8Array;
}

declare module 'node:child_process' {
  export function execFileSync(
    file: string,
    args: string[],
    options?: { stdio?: 'inherit'; encoding?: undefined }
  ): Buffer;
  export function execFileSync(
    file: string,
    args: string[],
    options: { encoding: 'utf8' }
  ): string;
}

declare namespace NodeJS {
  interface ReadableStream {}
}

declare const process: {
  argv: string[];
  execPath: string;
  cwd(): string;
  exit(code?: number): never;
  memoryUsage(): { rss: number; heapTotal: number; heapUsed: number };
};

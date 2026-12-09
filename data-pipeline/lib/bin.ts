import { createHash } from 'node:crypto';

/** Little-endian section writer with 8-byte alignment, matching the runtime readers. */
export class BinWriter {
  private readonly chunks: Buffer[] = [];
  offset: number;

  constructor(startOffset: number) {
    this.offset = startOffset;
  }

  align(bytes = 8): void {
    const pad = (bytes - (this.offset % bytes)) % bytes;
    if (pad > 0) this.push(Buffer.alloc(pad));
  }

  private push(buffer: Buffer): void {
    this.chunks.push(buffer);
    this.offset += buffer.byteLength;
  }

  u8(values: Uint8Array): void {
    this.push(Buffer.from(values.buffer, values.byteOffset, values.byteLength));
  }

  u32(values: Uint32Array): void {
    this.push(Buffer.from(values.buffer, values.byteOffset, values.byteLength));
  }

  i32(values: Int32Array): void {
    this.push(Buffer.from(values.buffer, values.byteOffset, values.byteLength));
  }

  f32(values: Float32Array): void {
    this.push(Buffer.from(values.buffer, values.byteOffset, values.byteLength));
  }

  raw(buffer: Buffer): void {
    this.push(buffer);
  }

  finish(header: Buffer): Buffer {
    return Buffer.concat([header, ...this.chunks]);
  }
}

export function sha256(buffer: Buffer): Buffer {
  return createHash('sha256').update(buffer).digest();
}

export function writeHeader(size: number, fields: Array<[number, number | string]>): Buffer {
  const header = Buffer.alloc(size);
  for (const [offset, value] of fields) {
    if (typeof value === 'string') {
      header.write(value, offset, 'ascii');
    } else {
      header.writeUInt32LE(value >>> 0, offset);
    }
  }
  return header;
}

export function nameTable(names: string[]): { offsets: Uint32Array; bytes: Buffer } {
  const parts: Buffer[] = [];
  const offsets = new Uint32Array(names.length + 1);
  let total = 0;
  names.forEach((name, index) => {
    offsets[index] = total;
    const buffer = Buffer.from(name, 'utf8');
    parts.push(buffer);
    total += buffer.byteLength;
  });
  offsets[names.length] = total;
  return { offsets, bytes: Buffer.concat(parts) };
}

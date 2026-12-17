// Little-endian reader/writer matching .NET BinaryReader/BinaryWriter.

const utf8 = new TextEncoder();
const fromUtf8 = new TextDecoder("utf-8", { fatal: true });

export class FormatError extends Error {
  constructor(message: string, readonly offset: number) {
    super(`${message} (at byte ${offset})`);
    this.name = "FormatError";
  }
}

export class Reader {
  private readonly dv: DataView;
  pos = 0;

  constructor(readonly bytes: Uint8Array) {
    this.dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  get remaining(): number {
    return this.bytes.length - this.pos;
  }

  private need(n: number, what: string): void {
    if (n < 0 || this.pos + n > this.bytes.length) {
      throw new FormatError(`File ended while reading ${what} (needed ${n} bytes, ${this.remaining} left)`, this.pos);
    }
  }

  u8(what = "byte"): number {
    this.need(1, what);
    return this.bytes[this.pos++]!;
  }

  i32(what = "int"): number {
    this.need(4, what);
    const v = this.dv.getInt32(this.pos, true);
    this.pos += 4;
    return v;
  }

  f32(what = "float"): number {
    this.need(4, what);
    const v = this.dv.getFloat32(this.pos, true);
    this.pos += 4;
    return v;
  }

  /** Copies n float32s bit-for-bit (NaN payloads included). */
  f32array(n: number, what: string): Float32Array {
    this.need(n * 4, what);
    const out = new Float32Array(n);
    new Uint8Array(out.buffer).set(this.bytes.subarray(this.pos, this.pos + n * 4));
    if (!LITTLE_ENDIAN) swap32(new Uint8Array(out.buffer));
    this.pos += n * 4;
    return out;
  }

  raw(n: number, what: string): Uint8Array {
    this.need(n, what);
    const out = this.bytes.slice(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }

  /** .NET string: 7-bit-encoded length, then UTF-8. */
  string(what = "string"): string {
    const start = this.pos;
    let len = 0;
    let shift = 0;
    for (;;) {
      if (shift > 28) throw new FormatError(`Bad string length in ${what}`, start);
      const b = this.u8(what);
      len |= (b & 0x7f) << shift;
      shift += 7;
      if (!(b & 0x80)) break;
    }
    this.need(len, what);
    try {
      const s = fromUtf8.decode(this.bytes.subarray(this.pos, this.pos + len));
      this.pos += len;
      return s;
    } catch {
      throw new FormatError(`Invalid UTF-8 in ${what}`, this.pos);
    }
  }
}

export class Writer {
  private buf: Uint8Array;
  private dv: DataView;
  pos = 0;

  constructor(initial = 1 << 20) {
    this.buf = new Uint8Array(initial);
    this.dv = new DataView(this.buf.buffer);
  }

  private ensure(n: number): void {
    if (this.pos + n <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.pos + n) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.buf.subarray(0, this.pos));
    this.buf = next;
    this.dv = new DataView(next.buffer);
  }

  u8(v: number): void {
    this.ensure(1);
    this.buf[this.pos++] = v & 0xff;
  }

  i32(v: number): void {
    this.ensure(4);
    this.dv.setInt32(this.pos, v, true);
    this.pos += 4;
  }

  f32(v: number): void {
    this.ensure(4);
    this.dv.setFloat32(this.pos, v, true);
    this.pos += 4;
  }

  f32array(a: Float32Array): void {
    const bytes = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
    this.ensure(bytes.length);
    this.buf.set(bytes, this.pos);
    if (!LITTLE_ENDIAN) swap32(this.buf.subarray(this.pos, this.pos + bytes.length));
    this.pos += bytes.length;
  }

  raw(b: Uint8Array): void {
    this.ensure(b.length);
    this.buf.set(b, this.pos);
    this.pos += b.length;
  }

  string(s: string): void {
    const bytes = utf8.encode(s);
    let n = bytes.length;
    do {
      let b = n & 0x7f;
      n >>>= 7;
      if (n) b |= 0x80;
      this.u8(b);
    } while (n);
    this.raw(bytes);
  }

  finish(): Uint8Array {
    return this.buf.slice(0, this.pos);
  }
}

const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

function swap32(b: Uint8Array): void {
  for (let i = 0; i + 3 < b.length; i += 4) {
    const a = b[i]!, c = b[i + 1]!;
    b[i] = b[i + 3]!; b[i + 1] = b[i + 2]!; b[i + 2] = c; b[i + 3] = a;
  }
}

/**
 * Minimal strict CBOR decoder (RFC 8949 subset) for WebAuthn
 * attestation objects and COSE keys (design 2.6). Zero dependencies.
 *
 * Deliberately narrow — anything outside the subset is rejected, never
 * guessed at:
 * - definite lengths only (indefinite-length items rejected);
 * - major types 0-5 (unsigned/negative int, byte string, text string,
 *   array, map); tags (6) and floats/simple values (7) rejected —
 *   attestation objects and COSE keys need neither;
 * - integers must fit a safe JS integer; lengths are checked against
 *   the remaining bytes before any allocation;
 * - map keys must be integers or text strings, duplicates rejected;
 * - nesting depth and total input size are hard-capped;
 * - trailing bytes after the top-level item are rejected by
 *   decodeCborExact (the only entry point verification uses).
 */

export type CborValue =
  | number
  | string
  | Uint8Array
  | CborValue[]
  | Map<number | string, CborValue>;

export class CborError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CborError";
  }
}

const MAX_DEPTH = 16;
const MAX_ITEMS = 4096;

class Reader {
  private offset = 0;
  private items = 0;
  private readonly bytes: Uint8Array;
  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
  }

  get remaining(): number {
    return this.bytes.length - this.offset;
  }

  private byte(): number {
    if (this.offset >= this.bytes.length) throw new CborError("unexpected end");
    return this.bytes[this.offset++]!;
  }

  private take(length: number): Uint8Array {
    if (length > this.remaining) throw new CborError("length beyond input");
    const out = this.bytes.subarray(this.offset, this.offset + length);
    this.offset += length;
    return out;
  }

  /** Argument of an initial byte: the value/length that follows the major type. */
  private argument(additional: number): number {
    if (additional < 24) return additional;
    if (additional === 24) return this.byte();
    if (additional === 25 || additional === 26 || additional === 27) {
      const width = additional === 25 ? 2 : additional === 26 ? 4 : 8;
      const raw = this.take(width);
      let value = 0n;
      for (const b of raw) value = (value << 8n) | BigInt(b);
      if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
        throw new CborError("integer beyond safe range");
      }
      return Number(value);
    }
    // 28-30 reserved, 31 indefinite length: both rejected.
    throw new CborError("reserved or indefinite-length item");
  }

  decode(depth: number): CborValue {
    if (depth > MAX_DEPTH) throw new CborError("nesting too deep");
    if (++this.items > MAX_ITEMS) throw new CborError("too many items");
    const initial = this.byte();
    const major = initial >> 5;
    const additional = initial & 0x1f;
    switch (major) {
      case 0:
        return this.argument(additional);
      case 1: {
        const value = -1 - this.argument(additional);
        if (!Number.isSafeInteger(value)) throw new CborError("integer beyond safe range");
        return value;
      }
      case 2: {
        const length = this.argument(additional);
        // Copy: callers keep credential keys beyond the input buffer's life.
        return new Uint8Array(this.take(length));
      }
      case 3: {
        const length = this.argument(additional);
        const raw = this.take(length);
        try {
          return new TextDecoder("utf-8", { fatal: true }).decode(raw);
        } catch {
          throw new CborError("text string is not valid UTF-8");
        }
      }
      case 4: {
        const length = this.argument(additional);
        if (length > this.remaining) throw new CborError("array length beyond input");
        const out: CborValue[] = [];
        for (let i = 0; i < length; i++) out.push(this.decode(depth + 1));
        return out;
      }
      case 5: {
        const length = this.argument(additional);
        if (length > this.remaining) throw new CborError("map length beyond input");
        const out = new Map<number | string, CborValue>();
        for (let i = 0; i < length; i++) {
          const key = this.decode(depth + 1);
          if (typeof key !== "number" && typeof key !== "string") {
            throw new CborError("map key must be integer or text");
          }
          if (out.has(key)) throw new CborError("duplicate map key");
          out.set(key, this.decode(depth + 1));
        }
        return out;
      }
      default:
        throw new CborError("tag/float/simple values are not accepted");
    }
  }
}

/**
 * Decode exactly one CBOR item consuming the whole input.
 * `maxBytes` bounds the input before any parsing work.
 */
export function decodeCborExact(bytes: Uint8Array, maxBytes: number): CborValue {
  if (bytes.length === 0) throw new CborError("empty input");
  if (bytes.length > maxBytes) throw new CborError("input too large");
  const reader = new Reader(bytes);
  const value = reader.decode(0);
  if (reader.remaining !== 0) throw new CborError("trailing bytes");
  return value;
}

/**
 * Decode one CBOR item from the front of `bytes` (authenticatorData
 * extensions), returning how many bytes it consumed. The caller checks
 * the consumed length against the buffer; nothing may trail.
 */
export function decodeCborPrefix(
  bytes: Uint8Array, maxBytes: number,
): { value: CborValue; consumed: number } {
  if (bytes.length === 0) throw new CborError("empty input");
  if (bytes.length > maxBytes) throw new CborError("input too large");
  const reader = new Reader(bytes);
  const value = reader.decode(0);
  return { value, consumed: bytes.length - reader.remaining };
}

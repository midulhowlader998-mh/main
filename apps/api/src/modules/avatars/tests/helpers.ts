/** Synthetic image builders for tests. These are structurally valid
 *  containers (the module validates structure, not pixel decoding — real
 *  decoding is the host processor's job), with real EXIF/metadata segments
 *  so stripping is genuinely exercised. */

export function jpeg(width = 200, height = 160, opts: {
  orientation?: number; exif?: boolean; comment?: string;
  trailing?: number[]; truncate?: boolean;
} = {}): Uint8Array {
  const seg = (marker: number, payload: number[]) => [
    0xff, marker, ((payload.length + 2) >> 8) & 0xff,
    (payload.length + 2) & 0xff, ...payload,
  ];
  const parts: number[] = [0xff, 0xd8];
  parts.push(...seg(0xe0, [..."JFIF\0"].map((c) => c.charCodeAt(0))
    .concat([1, 1, 0, 0, 1, 0, 1, 0, 0])));
  if (opts.exif !== false) {
    // APP1 Exif: TIFF LE, IFD0 with orientation + a GPS-ish extra tag.
    const tiff = [
      0x49, 0x49, 42, 0, 8, 0, 0, 0, // header, IFD at offset 8
      2, 0, // 2 entries
      0x12, 0x01, 3, 0, 1, 0, 0, 0, opts.orientation ?? 1, 0, 0, 0,
      0x25, 0x88, 4, 0, 1, 0, 0, 0, 0xaa, 0xbb, 0xcc, 0xdd, // GPS pointer
      0, 0, 0, 0,
    ];
    parts.push(...seg(0xe1, [..."Exif\0\0"].map((c) => c.charCodeAt(0))
      .concat(tiff)));
  }
  if (opts.comment)
    parts.push(...seg(0xfe, [...opts.comment].map((c) => c.charCodeAt(0))));
  parts.push(...seg(0xdb, [0, ...new Array(64).fill(16)])); // DQT
  parts.push(...seg(0xc0, [8, (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff, 1, 1, 0x11, 0])); // SOF0
  parts.push(...seg(0xda, [1, 1, 0, 0, 63, 0])); // SOS
  parts.push(0x12, 0x34, 0xff, 0x00, 0x56, 0xff, 0xd0, 0x78); // entropy
  if (!opts.truncate) parts.push(0xff, 0xd9);
  if (opts.trailing) parts.push(...opts.trailing);
  return new Uint8Array(parts);
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(bytes: number[]): number {
  let c = 0xffffffff;
  for (const v of bytes) c = CRC_TABLE[(c ^ v) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
const u32be = (n: number) =>
  [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];

export function png(width = 200, height = 160, opts: {
  text?: string; animated?: boolean; trailing?: number[];
  badCrc?: boolean; noIdat?: boolean;
} = {}): Uint8Array {
  const chunk = (type: string, data: number[]) => {
    const body = [...type].map((c) => c.charCodeAt(0)).concat(data);
    const crc = crc32(body) ^ (opts.badCrc && type === "IDAT" ? 1 : 0);
    return [...u32be(data.length), ...body, ...u32be(crc)];
  };
  const parts = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  parts.push(...chunk("IHDR",
    [...u32be(width), ...u32be(height), 8, 2, 0, 0, 0]));
  if (opts.animated) parts.push(...chunk("acTL", [...u32be(2), ...u32be(0)]));
  if (opts.text)
    parts.push(...chunk("tEXt",
      [...`Comment\0${opts.text}`].map((c) => c.charCodeAt(0))));
  parts.push(...chunk("eXIf", [0x49, 0x49, 42, 0, 8, 0, 0, 0]));
  if (!opts.noIdat) parts.push(...chunk("IDAT", [0x78, 0x9c, 1, 2, 3]));
  parts.push(...chunk("IEND", []));
  if (opts.trailing) parts.push(...opts.trailing);
  return new Uint8Array(parts);
}

export function webp(width = 200, height = 160, opts: {
  exif?: boolean; animated?: boolean; trailing?: number[];
} = {}): Uint8Array {
  const chunk = (type: string, data: number[]) => {
    const body = [...type].map((c) => c.charCodeAt(0))
      .concat([data.length & 0xff, (data.length >> 8) & 0xff, 0, 0], data);
    if (data.length % 2) body.push(0);
    return body;
  };
  const w = width - 1, h = height - 1;
  const vp8x = [
    (opts.animated ? 0x02 : 0) | 0x0c, 0, 0, 0, // EXIF+XMP flags set
    w & 0xff, (w >> 8) & 0xff, (w >> 16) & 0xff,
    h & 0xff, (h >> 8) & 0xff, (h >> 16) & 0xff,
  ];
  const bits = (width - 1) | ((height - 1) << 14);
  const vp8l = [0x2f, bits & 0xff, (bits >> 8) & 0xff,
                (bits >> 16) & 0xff, (bits >> 24) & 0xff, 0];
  const body: number[] = [];
  body.push(...chunk("VP8X", vp8x));
  if (opts.animated) body.push(...chunk("ANIM", [0, 0, 0, 0, 0, 0]));
  body.push(...chunk("VP8L", vp8l));
  if (opts.exif !== false)
    body.push(...chunk("EXIF", [..."GPSDATA"].map((c) => c.charCodeAt(0))));
  body.push(...chunk("XMP ", [..."<x:xmpmeta/>"].map((c) => c.charCodeAt(0))));
  const riffSize = 4 + body.length;
  const parts = [..."RIFF"].map((c) => c.charCodeAt(0))
    .concat([riffSize & 0xff, (riffSize >> 8) & 0xff,
             (riffSize >> 16) & 0xff, (riffSize >> 24) & 0xff],
            [..."WEBP"].map((c) => c.charCodeAt(0)), body);
  if (opts.trailing) parts.push(...opts.trailing);
  return new Uint8Array(parts);
}

/** Test-double processor: returns structurally valid square PNG variants.
 *  It is NOT a real image processor and is never used outside tests. */
export const fakeProcessor = {
  calls: [] as { orientation: number; sizes: number[] }[],
  async process(input: { orientation: number; sizes: number[] }) {
    fakeProcessor.calls.push(
      { orientation: input.orientation, sizes: [...input.sizes] });
    return input.sizes.map((size) => ({
      size, bytes: png(size, size, { text: undefined }),
    })).map((v) => ({ size: v.size, bytes: stripPngMeta(v.bytes) }));
  },
};
function stripPngMeta(bytes: Uint8Array): Uint8Array {
  // png() always adds eXIf; rebuild without it via a minimal variant:
  return pngVariant(bytes);
}
function pngVariant(bytes: Uint8Array): Uint8Array {
  // Reuse png() dimensions, then remove the eXIf chunk (8+12 bytes layout
  // is fixed by the builder: sig8 + IHDR25 + tEXt? + eXIf20 + IDAT17+IEND12)
  const width = (bytes[16] << 24) | (bytes[17] << 16) |
                (bytes[18] << 8) | bytes[19];
  const height = (bytes[20] << 24) | (bytes[21] << 16) |
                 (bytes[22] << 8) | bytes[23];
  const full = png(width, height);
  const exifStart = 8 + 25;
  const exifLen = 12 + 8;
  const out = new Uint8Array(full.length - exifLen);
  out.set(full.subarray(0, exifStart), 0);
  out.set(full.subarray(exifStart + exifLen), exifStart);
  return out;
}

export class FakeStorage {
  map = new Map<string, Uint8Array>();
  failPutAt = -1;
  failDelete = false;
  #puts = 0;
  async put(key: string, bytes: Uint8Array): Promise<void> {
    if (this.#puts++ === this.failPutAt) throw new Error("storage down");
    this.map.set(key, new Uint8Array(bytes));
  }
  async delete(key: string): Promise<void> {
    if (this.failDelete) throw new Error("delete down");
    this.map.delete(key);
  }
}

export const cleanScanner = {
  async scan() {
    return { verdict: "clean" as const, scannerName: "test-scanner",
             signatureVerified: true };
  },
};

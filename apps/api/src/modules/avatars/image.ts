import { fail } from "./errors.ts";
import type { AvatarFormat, ImageInfo } from "./types.ts";

/**
 * Byte-level image inspection for the avatar path (steps 56-60).
 *
 * Only JPEG/PNG/WebP, verified by structure — never by filename or declared
 * type alone. Header magic is not enough: the container must walk to its
 * terminator (JPEG EOI, PNG IEND with valid chunk CRCs, WebP RIFF size
 * exactly matching the file), trailing bytes after the terminator are a
 * polyglot and are rejected, animated variants (APNG, animated WebP) are
 * rejected, and dimensions are capped before any decoder sees the bytes
 * (decompression-bomb guard). Metadata (EXIF incl. GPS, XMP, ICC, text,
 * thumbnails) is stripped by rebuilding the container without those
 * segments/chunks; the original is never kept. EXIF orientation is read
 * before stripping so the processor can upright the image.
 */
export const MAX_AVATAR_BYTES = 5 * 1024 * 1024;
export const MIN_SIDE_PX = 32;
export const MAX_SIDE_PX = 8000;
export const MAX_PIXELS = 25_000_000;
export const ACCEPTED_CONTENT_TYPES: Record<AvatarFormat, string> = {
  jpeg: "image/jpeg", png: "image/png", webp: "image/webp",
};
export const ACCEPT_ATTRIBUTE = "image/jpeg,image/png,image/webp";

const bad = (code: string, msg: string, status = 422): never =>
  fail(code, msg, status);

export function assertSizeWithinLimits(byteLength: number): void {
  if (!Number.isInteger(byteLength) || byteLength < 1)
    bad("IMAGE_EMPTY", "image bytes are empty");
  if (byteLength > MAX_AVATAR_BYTES)
    bad("IMAGE_TOO_LARGE",
        `image is ${byteLength} bytes; limit is ${MAX_AVATAR_BYTES}`, 413);
}

function assertDimensions(width: number, height: number): void {
  if (!Number.isInteger(width) || !Number.isInteger(height) ||
      width < MIN_SIDE_PX || height < MIN_SIDE_PX)
    bad("IMAGE_TOO_SMALL",
        `image must be at least ${MIN_SIDE_PX}x${MIN_SIDE_PX} px`);
  if (width > MAX_SIDE_PX || height > MAX_SIDE_PX ||
      width * height > MAX_PIXELS)
    bad("IMAGE_DIMENSIONS_EXCEEDED",
        `image dimensions ${width}x${height} exceed avatar limits ` +
        `(${MAX_SIDE_PX}px per side, ${MAX_PIXELS} pixels)`, 413);
}

/* ---------------- JPEG ---------------- */

function exifOrientation(b: Uint8Array, start: number, end: number): number {
  // APP1 payload: "Exif\0\0" + TIFF header. Parse IFD0 tag 0x0112 only.
  if (end - start < 14) return 1;
  const t = start + 6;
  const le = b[t] === 0x49 && b[t + 1] === 0x49;
  const be = b[t] === 0x4d && b[t + 1] === 0x4d;
  if (!le && !be) return 1;
  const u16 = (o: number) => le ? b[o] | (b[o + 1] << 8)
                                : (b[o] << 8) | b[o + 1];
  const u32 = (o: number) => le
    ? (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0
    : ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
  if (t + 8 > end || u16(t + 2) !== 42) return 1;
  const ifd = t + u32(t + 4);
  if (ifd + 2 > end) return 1;
  const count = u16(ifd);
  for (let i = 0; i < count; i++) {
    const e = ifd + 2 + i * 12;
    if (e + 12 > end) break;
    if (u16(e) === 0x0112 && u16(e + 2) === 3 && u32(e + 4) >= 1) {
      const v = u16(e + 8);
      return v >= 1 && v <= 8 ? v : 1;
    }
  }
  return 1;
}

function inspectJpeg(b: Uint8Array): { info: ImageInfo; stripped: Uint8Array } {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8)
    bad("IMAGE_FORMAT_UNSUPPORTED", "not a JPEG image");
  let width = 0, height = 0, orientation = 1, metadata = false, sawSos = false;
  const keep: [number, number][] = [[0, 2]]; // SOI
  let i = 2;
  while (i < b.length) {
    if (b[i] !== 0xff) bad("IMAGE_MALFORMED", "JPEG segment does not start with a marker");
    let marker = b[i + 1];
    // Skip padding 0xFF bytes before the real marker.
    while (marker === 0xff && i + 2 < b.length) { i++; marker = b[i + 1]; }
    if (marker === undefined || marker === 0x00)
      bad("IMAGE_MALFORMED", "JPEG marker is invalid");
    if (marker === 0xd9) { // EOI before SOS: no image data
      bad("IMAGE_MALFORMED", "JPEG has no scan data");
    }
    if (marker >= 0xd0 && marker <= 0xd7 || marker === 0x01) {
      bad("IMAGE_MALFORMED", "standalone JPEG marker outside scan data");
    }
    if (i + 4 > b.length) bad("IMAGE_TRUNCATED", "JPEG segment header is truncated");
    const segLen = (b[i + 2] << 8) | b[i + 3];
    if (segLen < 2 || i + 2 + segLen > b.length)
      bad("IMAGE_TRUNCATED", "JPEG segment overruns the file");
    const segEnd = i + 2 + segLen;
    if (marker === 0xda) { // SOS: entropy data follows until EOI
      sawSos = true;
      keep.push([i, segEnd]);
      let j = segEnd;
      for (;;) {
        if (j + 1 >= b.length) bad("IMAGE_TRUNCATED", "JPEG scan data has no end marker");
        if (b[j] === 0xff) {
          const m = b[j + 1];
          if (m === 0xd9) {
            if (j + 2 !== b.length)
              bad("IMAGE_POLYGLOT", "extra data after the JPEG end marker");
            keep.push([segEnd, b.length]);
            i = b.length;
            break;
          }
          if (m === 0x00 || (m >= 0xd0 && m <= 0xd7)) { j += 2; continue; }
          bad("IMAGE_MALFORMED", "unexpected marker inside JPEG scan data");
        }
        j++;
      }
      break;
    }
    const isApp = marker >= 0xe0 && marker <= 0xef;
    if (isApp || marker === 0xfe) { // APPn / COM: metadata, strip
      metadata = true;
      if (marker === 0xe1 && segEnd - (i + 4) >= 6 &&
          b[i + 4] === 0x45 && b[i + 5] === 0x78 && b[i + 6] === 0x69 &&
          b[i + 7] === 0x66 && b[i + 8] === 0 && b[i + 9] === 0)
        orientation = exifOrientation(b, i + 4, segEnd);
    } else {
      if (marker >= 0xc0 && marker <= 0xc3) { // SOF0-3 (not DHT/JPG/DAC)
        if (segLen < 7) bad("IMAGE_MALFORMED", "JPEG frame header is too short");
        height = (b[i + 5] << 8) | b[i + 6];
        width = (b[i + 7] << 8) | b[i + 8];
      }
      keep.push([i, segEnd]);
    }
    i = segEnd;
  }
  if (!sawSos || width === 0)
    bad("IMAGE_MALFORMED", "JPEG frame or scan data is missing");
  assertDimensions(width, height);
  const total = keep.reduce((n, [s, e]) => n + (e - s), 0);
  const stripped = new Uint8Array(total);
  let o = 0;
  for (const [s, e] of keep) { stripped.set(b.subarray(s, e), o); o += e - s; }
  return { info: { format: "jpeg", width, height, orientation,
                   metadataPresent: metadata }, stripped };
}

/* ---------------- PNG ---------------- */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(b: Uint8Array, start: number, end: number): number {
  let c = 0xffffffff;
  for (let i = start; i < end; i++)
    c = CRC_TABLE[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_KEEP = new Set(["IHDR", "PLTE", "tRNS", "IDAT", "IEND"]);

function inspectPng(b: Uint8Array): { info: ImageInfo; stripped: Uint8Array } {
  if (b.length < 8 || PNG_SIG.some((v, i) => b[i] !== v))
    bad("IMAGE_FORMAT_UNSUPPORTED", "not a PNG image");
  let width = 0, height = 0, metadata = false, sawIdat = false, sawIend = false;
  const keep: [number, number][] = [[0, 8]];
  let i = 8, first = true;
  const u32 = (o: number) =>
    ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
  while (i < b.length) {
    if (i + 12 > b.length) bad("IMAGE_TRUNCATED", "PNG chunk header is truncated");
    const len = u32(i);
    const type = String.fromCharCode(b[i + 4], b[i + 5], b[i + 6], b[i + 7]);
    if (!/^[A-Za-z]{4}$/.test(type)) bad("IMAGE_MALFORMED", "PNG chunk type is invalid");
    const end = i + 12 + len;
    if (end > b.length) bad("IMAGE_TRUNCATED", "PNG chunk overruns the file");
    if (crc32(b, i + 4, i + 8 + len) !== u32(i + 8 + len))
      bad("IMAGE_MALFORMED", `PNG chunk ${type} fails its CRC check`);
    if (first && type !== "IHDR") bad("IMAGE_MALFORMED", "PNG must start with IHDR");
    first = false;
    if (type === "acTL") bad("IMAGE_ANIMATED", "animated PNG is not accepted as a profile photo");
    if (type === "IHDR") {
      if (len !== 13) bad("IMAGE_MALFORMED", "PNG IHDR has the wrong length");
      width = u32(i + 8); height = u32(i + 12);
    }
    if (type === "IDAT") sawIdat = true;
    if (PNG_KEEP.has(type)) keep.push([i, end]);
    else metadata = true; // eXIf/tEXt/iTXt/zTXt/tIME/iCCP/... all stripped
    i = end;
    if (type === "IEND") {
      sawIend = true;
      if (i !== b.length)
        bad("IMAGE_POLYGLOT", "extra data after the PNG end chunk");
      break;
    }
  }
  if (!sawIend || !sawIdat || width === 0)
    bad("IMAGE_MALFORMED", "PNG image data or end chunk is missing");
  assertDimensions(width, height);
  const total = keep.reduce((n, [s, e]) => n + (e - s), 0);
  const stripped = new Uint8Array(total);
  let o = 0;
  for (const [s, e] of keep) { stripped.set(b.subarray(s, e), o); o += e - s; }
  return { info: { format: "png", width, height, orientation: 1,
                   metadataPresent: metadata }, stripped };
}

/* ---------------- WebP ---------------- */

function inspectWebp(b: Uint8Array): { info: ImageInfo; stripped: Uint8Array } {
  const ascii = (s: number, n: number) =>
    String.fromCharCode(...b.subarray(s, s + n));
  if (b.length < 20 || ascii(0, 4) !== "RIFF" || ascii(8, 4) !== "WEBP")
    bad("IMAGE_FORMAT_UNSUPPORTED", "not a WebP image");
  const riffSize = (b[4] | (b[5] << 8) | (b[6] << 16) | (b[7] << 24)) >>> 0;
  if (riffSize + 8 !== b.length)
    bad(riffSize + 8 < b.length ? "IMAGE_POLYGLOT" : "IMAGE_TRUNCATED",
        "WebP RIFF size does not match the file size");
  let width = 0, height = 0, metadata = false, sawFrame = false;
  const chunks: { type: string; start: number; end: number }[] = [];
  let i = 12;
  while (i < b.length) {
    if (i + 8 > b.length) bad("IMAGE_TRUNCATED", "WebP chunk header is truncated");
    const type = ascii(i, 4);
    const len = (b[i + 4] | (b[i + 5] << 8) | (b[i + 6] << 16) |
                 (b[i + 7] << 24)) >>> 0;
    const end = i + 8 + len + (len % 2);
    if (end > b.length) bad("IMAGE_TRUNCATED", "WebP chunk overruns the file");
    const p = i + 8;
    if (type === "ANIM" || type === "ANMF")
      bad("IMAGE_ANIMATED", "animated WebP is not accepted as a profile photo");
    if (type === "VP8X") {
      if (len < 10) bad("IMAGE_MALFORMED", "WebP VP8X chunk is too short");
      if (b[p] & 0x02)
        bad("IMAGE_ANIMATED", "animated WebP is not accepted as a profile photo");
      width = 1 + (b[p + 4] | (b[p + 5] << 8) | (b[p + 6] << 16));
      height = 1 + (b[p + 7] | (b[p + 8] << 8) | (b[p + 9] << 16));
    } else if (type === "VP8 ") {
      sawFrame = true;
      if (len < 10 || b[p + 3] !== 0x9d || b[p + 4] !== 0x01 || b[p + 5] !== 0x2a)
        bad("IMAGE_MALFORMED", "WebP lossy frame header is invalid");
      if (!width) {
        width = (b[p + 6] | (b[p + 7] << 8)) & 0x3fff;
        height = (b[p + 8] | (b[p + 9] << 8)) & 0x3fff;
      }
    } else if (type === "VP8L") {
      sawFrame = true;
      if (len < 5 || b[p] !== 0x2f)
        bad("IMAGE_MALFORMED", "WebP lossless frame header is invalid");
      if (!width) {
        const bits = (b[p + 1] | (b[p + 2] << 8) | (b[p + 3] << 16) |
                      (b[p + 4] << 24)) >>> 0;
        width = 1 + (bits & 0x3fff);
        height = 1 + ((bits >> 14) & 0x3fff);
      }
    }
    if (type === "EXIF" || type === "XMP ") metadata = true;
    else chunks.push({ type, start: i, end });
    i = end;
  }
  if (!sawFrame || width === 0)
    bad("IMAGE_MALFORMED", "WebP frame data is missing");
  assertDimensions(width, height);
  const body = chunks.reduce((n, c) => n + (c.end - c.start), 0);
  const stripped = new Uint8Array(12 + body);
  stripped.set(b.subarray(0, 12), 0);
  let o = 12;
  for (const c of chunks) {
    stripped.set(b.subarray(c.start, c.end), o);
    if (c.type === "VP8X") stripped[o + 8] &= ~0x0c; // clear EXIF/XMP flags
    o += c.end - c.start;
  }
  const size = stripped.length - 8;
  stripped[4] = size & 0xff; stripped[5] = (size >> 8) & 0xff;
  stripped[6] = (size >> 16) & 0xff; stripped[7] = (size >> 24) & 0xff;
  return { info: { format: "webp", width, height, orientation: 1,
                   metadataPresent: metadata }, stripped };
}

/* ---------------- entry points ---------------- */

export function sniffFormat(b: Uint8Array): AvatarFormat | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff)
    return "jpeg";
  if (b.length >= 8 && PNG_SIG.every((v, i) => b[i] === v)) return "png";
  if (b.length >= 12 &&
      String.fromCharCode(...b.subarray(0, 4)) === "RIFF" &&
      String.fromCharCode(...b.subarray(8, 12)) === "WEBP") return "webp";
  return null;
}

/** Inspect + strip metadata. Throws AvatarError on anything unacceptable. */
export function inspectAndStrip(bytes: Uint8Array):
    { info: ImageInfo; stripped: Uint8Array } {
  assertSizeWithinLimits(bytes.length);
  const format = sniffFormat(bytes);
  if (!format)
    bad("IMAGE_FORMAT_UNSUPPORTED",
        "only JPEG, PNG or WebP profile photos are accepted " +
        "(GIF, SVG, HEIC and other types are not)");
  const result = format === "jpeg" ? inspectJpeg(bytes)
               : format === "png" ? inspectPng(bytes)
               : inspectWebp(bytes);
  // The stripped bytes must inspect clean: no metadata may survive.
  const again = format === "jpeg" ? inspectJpeg(result.stripped)
              : format === "png" ? inspectPng(result.stripped)
              : inspectWebp(result.stripped);
  if (again.info.metadataPresent)
    bad("IMAGE_METADATA_REMAINS", "image metadata could not be removed");
  return result;
}

/** Validate a processor-produced variant: square, right size, metadata-free. */
export function inspectVariant(bytes: Uint8Array, expectedSize: number):
    ImageInfo {
  if (bytes.length < 1 || bytes.length > 1024 * 1024)
    bad("VARIANT_INVALID", "processed variant has an unacceptable size");
  const format = sniffFormat(bytes);
  if (!format) bad("VARIANT_INVALID", "processed variant is not JPEG/PNG/WebP");
  const { info } = format === "jpeg" ? inspectJpeg(bytes)
                 : format === "png" ? inspectPng(bytes)
                 : inspectWebp(bytes);
  if (info.metadataPresent)
    bad("VARIANT_INVALID", "processed variant still carries metadata");
  if (info.width !== expectedSize || info.height !== expectedSize)
    bad("VARIANT_INVALID",
        `processed variant must be ${expectedSize}x${expectedSize}px`);
  if (info.orientation !== 1)
    bad("VARIANT_INVALID", "processed variant is not upright");
  return info;
}

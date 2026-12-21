import assert from "node:assert/strict";
import test from "node:test";
import { AvatarError } from "../errors.ts";
import { inspectAndStrip, inspectVariant, sniffFormat } from "../image.ts";
import { jpeg, png, webp } from "./helpers.ts";

const code = (fn: () => unknown): string => {
  try { fn(); } catch (e) {
    assert.ok(e instanceof AvatarError, String(e));
    return (e as AvatarError).code;
  }
  throw new Error("expected a throw");
};
const has = (b: Uint8Array, s: string) =>
  Buffer.from(b).includes(Buffer.from(s));

test("jpeg: EXIF/GPS/comment stripped, orientation read first", () => {
  const src = jpeg(200, 160, { orientation: 6, comment: "secret-place" });
  const { info, stripped } = inspectAndStrip(src);
  assert.equal(info.format, "jpeg");
  assert.equal(info.width, 200); assert.equal(info.height, 160);
  assert.equal(info.orientation, 6);
  assert.equal(info.metadataPresent, true);
  assert.ok(!has(stripped, "Exif"));
  assert.ok(!has(stripped, "secret-place"));
  assert.ok(!has(stripped, "JFIF"));
  assert.equal(inspectAndStrip(stripped).info.metadataPresent, false);
});

test("png: eXIf/tEXt stripped, structure kept", () => {
  const { info, stripped } = inspectAndStrip(png(300, 300, { text: "gps" }));
  assert.equal(info.format, "png");
  assert.ok(!has(stripped, "eXIf")); assert.ok(!has(stripped, "gps"));
  assert.ok(has(stripped, "IDAT")); assert.ok(has(stripped, "IEND"));
});

test("webp: EXIF/XMP chunks and VP8X flags stripped, RIFF size fixed", () => {
  const { info, stripped } = inspectAndStrip(webp(240, 180));
  assert.equal(info.format, "webp");
  assert.equal(info.width, 240); assert.equal(info.height, 180);
  assert.ok(!has(stripped, "GPSDATA")); assert.ok(!has(stripped, "xmpmeta"));
  assert.equal(inspectAndStrip(stripped).info.metadataPresent, false);
});

test("non-images and other types rejected (gif/svg/heic/exe/text)", () => {
  for (const bytes of [
    new TextEncoder().encode("GIF89a........"),
    new TextEncoder().encode("<svg onload=alert(1)></svg>"),
    new TextEncoder().encode("\x00\x00\x00\x18ftypheic........"),
    new Uint8Array([0x4d, 0x5a, 0x90, 0x00]), // MZ executable
    new TextEncoder().encode("just text, renamed to .jpg"),
    new Uint8Array(0),
  ]) assert.match(code(() => inspectAndStrip(bytes)),
                  /IMAGE_FORMAT_UNSUPPORTED|IMAGE_EMPTY/);
});

test("polyglot trailing data rejected for all three formats", () => {
  const payload = [..."<?php evil(); ?>"].map((c) => c.charCodeAt(0));
  assert.equal(code(() => inspectAndStrip(jpeg(200, 160, { trailing: payload }))),
               "IMAGE_POLYGLOT");
  assert.equal(code(() => inspectAndStrip(png(200, 160, { trailing: payload }))),
               "IMAGE_POLYGLOT");
  assert.equal(code(() => inspectAndStrip(webp(200, 160, { trailing: payload }))),
               "IMAGE_POLYGLOT");
});

test("animated png/webp rejected", () => {
  assert.equal(code(() => inspectAndStrip(png(200, 160, { animated: true }))),
               "IMAGE_ANIMATED");
  assert.equal(code(() => inspectAndStrip(webp(200, 160, { animated: true }))),
               "IMAGE_ANIMATED");
});

test("truncated / malformed containers rejected", () => {
  assert.equal(code(() => inspectAndStrip(jpeg(200, 160, { truncate: true }))),
               "IMAGE_TRUNCATED");
  assert.equal(code(() => inspectAndStrip(png(200, 160, { badCrc: true }))),
               "IMAGE_MALFORMED");
  assert.equal(code(() => inspectAndStrip(png(200, 160, { noIdat: true }))),
               "IMAGE_MALFORMED");
  assert.equal(code(() => inspectAndStrip(jpeg(200, 160).subarray(0, 30))),
               "IMAGE_TRUNCATED");
});

test("dimension limits: too small, too wide, decompression bomb", () => {
  assert.equal(code(() => inspectAndStrip(png(16, 16))), "IMAGE_TOO_SMALL");
  assert.equal(code(() => inspectAndStrip(jpeg(8001, 100))),
               "IMAGE_DIMENSIONS_EXCEEDED");
  // 6000x6000 = 36MP in a tiny file: bomb guard fires on dimensions.
  assert.equal(code(() => inspectAndStrip(png(6000, 6000))),
               "IMAGE_DIMENSIONS_EXCEEDED");
  assert.equal(inspectAndStrip(png(5000, 5000)).info.width, 5000); // 25MP ok
});

test("oversize file rejected before parsing", () => {
  const big = new Uint8Array(5 * 1024 * 1024 + 1);
  big.set(jpeg(200, 160).subarray(0, 100));
  assert.equal(code(() => inspectAndStrip(big)), "IMAGE_TOO_LARGE");
});

test("variant validation: square, exact size, metadata-free", () => {
  const good = inspectAndStrip(png(96, 96)).stripped;
  assert.equal(inspectVariant(good, 96).width, 96);
  assert.equal(code(() => inspectVariant(good, 256)), "VARIANT_INVALID");
  assert.equal(code(() => inspectVariant(png(96, 96), 96)),
               "VARIANT_INVALID"); // still carries eXIf
  assert.equal(code(() => inspectVariant(
    inspectAndStrip(png(96, 128)).stripped, 96)), "VARIANT_INVALID");
});

test("sniffFormat trusts bytes only", () => {
  assert.equal(sniffFormat(jpeg()), "jpeg");
  assert.equal(sniffFormat(png()), "png");
  assert.equal(sniffFormat(webp()), "webp");
  assert.equal(sniffFormat(new Uint8Array([1, 2, 3])), null);
});

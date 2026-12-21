import { fail } from "./errors.ts";
import { ACCEPTED_CONTENT_TYPES, MAX_AVATAR_BYTES } from "./image.ts";
import type { AvatarFormat, CropRect } from "./types.ts";

const bad = (msg: string): never => fail("VALIDATION_ERROR", msg, 422);

export function requireAccountId(actorAccountId: unknown): string {
  if (typeof actorAccountId !== "string" || !actorAccountId.trim() ||
      actorAccountId.length > 128 || /[\0-\x1f\x7f]/.test(actorAccountId))
    return fail("AVATAR_ACCESS_DENIED",
                "an authenticated account is required", 401);
  return actorAccountId;
}

export interface UploadInput {
  bytes: Uint8Array;
  declaredContentType?: string | null;
  crop?: CropRect | null;
  idempotencyKey: string;
}

/** Mass-assignment guard: the actor comes from the session, never the body.
 *  Any field naming an owner/status/key/url is rejected, not ignored. */
export function parseUploadInput(raw: unknown): UploadInput {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    bad("upload input must be an object");
  const allowed = new Set(["bytes", "declaredContentType", "crop",
                           "idempotencyKey"]);
  for (const key of Object.keys(raw as object))
    if (!allowed.has(key)) bad(`unexpected field: ${key}`);
  const r = raw as Record<string, unknown>;
  if (!(r.bytes instanceof Uint8Array)) bad("bytes must be a Uint8Array");
  const bytes = r.bytes as Uint8Array;
  if (bytes.length > MAX_AVATAR_BYTES)
    fail("IMAGE_TOO_LARGE",
         `image is ${bytes.length} bytes; limit is ${MAX_AVATAR_BYTES}`, 413);
  let declared: string | null = null;
  if (r.declaredContentType != null) {
    if (typeof r.declaredContentType !== "string")
      bad("declaredContentType must be a string");
    declared = (r.declaredContentType as string)
      .split(";")[0].trim().toLowerCase();
    if (!Object.values(ACCEPTED_CONTENT_TYPES).includes(declared))
      bad("declaredContentType must be image/jpeg, image/png or image/webp");
  }
  if (typeof r.idempotencyKey !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$/.test(r.idempotencyKey))
    bad("idempotencyKey must be 8-128 chars of [A-Za-z0-9._-]");
  return { bytes, declaredContentType: declared,
           crop: parseCrop(r.crop),
           idempotencyKey: r.idempotencyKey as string };
}

export function parseCrop(raw: unknown): CropRect | null {
  if (raw == null) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) bad("crop must be an object");
  const allowed = new Set(["x", "y", "width", "height"]);
  for (const key of Object.keys(raw as object))
    if (!allowed.has(key)) bad(`unexpected crop field: ${key}`);
  const c = raw as Record<string, unknown>;
  const num = (k: string): number => {
    const v = c[k];
    if (typeof v !== "number" || !Number.isFinite(v)) bad(`crop.${k} must be a number`);
    return v as number;
  };
  const crop = { x: num("x"), y: num("y"),
                 width: num("width"), height: num("height") };
  if (crop.x < 0 || crop.y < 0 || crop.width <= 0 || crop.height <= 0 ||
      crop.x + crop.width > 1 || crop.y + crop.height > 1)
    bad("crop must lie inside the image (normalized 0-1 coordinates)");
  if (crop.width < 0.05 || crop.height < 0.05)
    bad("crop is too small (at least 5% of each side)");
  return crop;
}

export function assertDeclaredMatches(declared: string | null,
                                      format: AvatarFormat): void {
  if (declared && declared !== ACCEPTED_CONTENT_TYPES[format])
    fail("IMAGE_TYPE_MISMATCH",
         `declared ${declared} but the bytes are ${ACCEPTED_CONTENT_TYPES[format]}`);
}

/** Strict base64 for the route layer: alphabet + padding checked, decoded
 *  size capped before allocation beyond the avatar limit. */
export function decodeBase64Image(raw: unknown): Uint8Array {
  if (typeof raw !== "string" || raw.length === 0)
    bad("imageBase64 is required");
  const value = raw as string;
  const maxChars = Math.ceil(MAX_AVATAR_BYTES / 3) * 4;
  if (value.length > maxChars)
    fail("IMAGE_TOO_LARGE", "encoded image exceeds the size limit", 413);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length % 4 !== 0)
    bad("imageBase64 is not valid base64");
  const bytes = new Uint8Array(Buffer.from(value, "base64"));
  if (bytes.length > MAX_AVATAR_BYTES)
    fail("IMAGE_TOO_LARGE", "decoded image exceeds the size limit", 413);
  // Round-trip check rejects non-canonical encodings Buffer would tolerate.
  if (Buffer.from(bytes).toString("base64") !== value)
    bad("imageBase64 is not canonical base64");
  return bytes;
}

/** Initials fallback: first two graphemes (Bangla conjuncts stay intact). */
export function initialsFor(displayName: unknown): string | null {
  if (typeof displayName !== "string") return null;
  const name = displayName.normalize("NFC").trim();
  if (!name) return null;
  const words = name.split(/\s+/).filter(Boolean);
  const firstGrapheme = (s: string): string => {
    const seg = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    for (const part of seg.segment(s)) return part.segment;
    return "";
  };
  const letters = words.slice(0, 2).map(firstGrapheme).filter(Boolean);
  return letters.length ? letters.join("").toUpperCase() : null;
}

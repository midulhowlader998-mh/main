import { ProfileError } from "./errors.ts";
import type { ProfileLocale, Visibility } from "./types.ts";

/**
 * Profile input validation (steps 51-55). Lengths count code points,
 * not UTF-16 units, so Bangla conjuncts measure honestly. BiDi
 * override/isolate and zero-width classes are refused (ZWJ/ZWNJ stay
 * legal — Bangla needs them); stored text is plain text and the
 * screen escapes it, so bio markup can never break another screen.
 */

export const DISPLAY_NAME_MAX = 80;
export const BIO_MAX = 500;

const FORBIDDEN_CHARS =
  /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/;
const FORBIDDEN_BIO_CHARS =
  /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/;

function codePoints(value: string): number {
  return [...value].length;
}

function invalid(field: string): ProfileError {
  return new ProfileError("VALIDATION_ERROR", { field });
}

export function validateActorAccountId(raw: unknown): string {
  if (
    typeof raw !== "string" || raw.length === 0 || raw.length > 128 ||
    /[\s\u0000-\u001f\u007f]/.test(raw)
  ) {
    throw new ProfileError("PERMISSION_DENIED");
  }
  return raw;
}

/** Normalized handle or null; read paths answer not-found either way. */
export function normalizeProfileHandle(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const handle = raw.trim().toLowerCase();
  return /^[a-z][a-z0-9_]{2,29}$/.test(handle) ? handle : null;
}

export function validateDisplayName(raw: unknown): string {
  if (typeof raw !== "string") throw invalid("displayName");
  // Check before whitespace collapsing, so newline/tab cannot hide.
  if (FORBIDDEN_CHARS.test(raw.normalize("NFC"))) throw invalid("displayName");
  const value = raw.normalize("NFC").trim().replace(/\s+/g, " ");
  if (
    value.length === 0 || codePoints(value) > DISPLAY_NAME_MAX ||
    FORBIDDEN_CHARS.test(value) ||
    !/[\p{L}\p{N}]/u.test(value) ||
    value.includes("://") || value.includes("@")
  ) {
    throw invalid("displayName");
  }
  return value;
}

export function validateBio(raw: unknown): string {
  if (typeof raw !== "string") throw invalid("bio");
  const value = raw
    .normalize("NFC")
    .replace(/\t/g, " ")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (codePoints(value) > BIO_MAX || FORBIDDEN_BIO_CHARS.test(value)) {
    throw invalid("bio");
  }
  return value;
}

export function validateLocale(raw: unknown): ProfileLocale {
  if (raw !== "bn" && raw !== "en") throw invalid("locale");
  return raw;
}

export function validateVisibility(raw: unknown, field: string): Visibility {
  if (raw !== "public" && raw !== "members" && raw !== "private") {
    throw invalid(field);
  }
  return raw;
}

export interface ValidatedProfilePatch {
  displayName?: string;
  bio?: string;
  locale?: ProfileLocale;
  bioVisibility?: Visibility;
  localeVisibility?: Visibility;
  avatarVisibility?: Visibility;
  expectedVersion: number;
}

const MUTABLE_FIELDS = new Set([
  "displayName", "bio", "locale",
  "bioVisibility", "localeVisibility", "avatarVisibility",
]);

/**
 * Allowlist patch validation. Anything outside the allowlist —
 * avatarUrl (photo topic), email/handle/role/accountId, or a field
 * nobody has heard of — is PROFILE_FIELD_FORBIDDEN, never silently
 * dropped. Unknown field names are not reflected back.
 */
export function validateProfilePatch(raw: unknown): ValidatedProfilePatch {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw invalid("patch");
  }
  const patch = raw as Record<string, unknown>;
  for (const key of Object.keys(patch)) {
    if (key !== "expectedVersion" && !MUTABLE_FIELDS.has(key)) {
      throw new ProfileError("PROFILE_FIELD_FORBIDDEN", {
        field: MUTABLE_FIELDS.has(key) || key === "expectedVersion"
          ? key
          : "unknown",
      });
    }
  }
  const expected = patch.expectedVersion;
  if (
    typeof expected !== "number" || !Number.isInteger(expected) ||
    expected < 0 || expected > 2_147_483_647
  ) {
    throw invalid("expectedVersion");
  }
  const out: ValidatedProfilePatch = { expectedVersion: expected };
  let mutable = 0;
  if (patch.displayName !== undefined) {
    out.displayName = validateDisplayName(patch.displayName);
    mutable++;
  }
  if (patch.bio !== undefined) {
    out.bio = validateBio(patch.bio);
    mutable++;
  }
  if (patch.locale !== undefined) {
    out.locale = validateLocale(patch.locale);
    mutable++;
  }
  if (patch.bioVisibility !== undefined) {
    out.bioVisibility = validateVisibility(patch.bioVisibility, "bioVisibility");
    mutable++;
  }
  if (patch.localeVisibility !== undefined) {
    out.localeVisibility = validateVisibility(
      patch.localeVisibility, "localeVisibility");
    mutable++;
  }
  if (patch.avatarVisibility !== undefined) {
    out.avatarVisibility = validateVisibility(
      patch.avatarVisibility, "avatarVisibility");
    mutable++;
  }
  if (mutable === 0) throw invalid("patch");
  return out;
}

/**
 * Initials for the no-photo fallback: first grapheme of the first two
 * words, so Bangla conjuncts are never split. Falls back to the
 * handle's first letter; never a fake photo.
 */
export function initialsFor(displayName: string, handle: string): string {
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  const firstGrapheme = (word: string): string => {
    for (const part of segmenter.segment(word)) return part.segment;
    return "";
  };
  const words = displayName.trim().split(/\s+/).filter(Boolean);
  const letters = words.slice(0, 2).map(firstGrapheme).filter(Boolean);
  if (letters.length) return letters.join("").toUpperCase();
  return firstGrapheme(handle).toUpperCase() || "?";
}

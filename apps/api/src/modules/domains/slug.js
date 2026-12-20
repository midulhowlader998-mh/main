import { fail } from "./errors.js";
import { checkReserved } from "./reserved.js";

/**
 * One slug rule everywhere: 3-40 chars, lowercase letters/digits/hyphens,
 * never starting/ending with a hyphen, no consecutive hyphens.
 * Input is trimmed + lowercased (so "My-School" is the same slug as
 * "my-school" and can never become a second, look-alike claim); anything
 * else — spaces, underscores, dots, unicode, emoji — is rejected, never
 * silently rewritten into a different name than the tenant asked for.
 */
export const SLUG_MIN = 3;
export const SLUG_MAX = 40;
export const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])?$/;

export function slugShapeError(raw) {
  if (typeof raw !== "string") return "slug must be a string";
  const slug = raw.trim().toLowerCase();
  if (slug.length < SLUG_MIN) return `slug must be at least ${SLUG_MIN} characters`;
  if (slug.length > SLUG_MAX) return `slug must be at most ${SLUG_MAX} characters`;
  if (!SLUG_PATTERN.test(slug)) {
    return "slug may contain only lowercase letters, digits and single hyphens, and may not start or end with a hyphen";
  }
  if (slug.includes("--")) return "slug may not contain consecutive hyphens";
  return null;
}

/** Normalize + shape-check only (no reserved check). Throws VALIDATION_ERROR. */
export function normalizeSlugShape(raw) {
  const err = slugShapeError(raw);
  if (err) fail("VALIDATION_ERROR", err, { field: "slug" });
  return raw.trim().toLowerCase();
}

/** Normalize + shape + reserved check. Throws VALIDATION_ERROR / NAME_RESERVED. */
export function normalizeSlug(raw, extraReserved = []) {
  const slug = normalizeSlugShape(raw);
  const r = checkReserved(slug, extraReserved);
  if (r.reserved) {
    fail("NAME_RESERVED", `slug "${slug}" is reserved (${r.reason})`, {
      slug, reason: r.reason, matched: r.matched,
    });
  }
  return slug;
}

/**
 * Parse a Host header against the platform root domain.
 * Returns the single subdomain label, or null for the root itself, a
 * foreign domain, a nested label, an IP, or a malformed host. Unknown
 * hosts must never be served tenant data (host-header / cache-poisoning
 * defence): callers resolve only an exact active slug.
 */
export function parseHostLabel(hostRaw, rootDomain) {
  if (typeof hostRaw !== "string" || typeof rootDomain !== "string") return null;
  let host = hostRaw.trim().toLowerCase();
  if (!host || /[\s/@_\\]/.test(host)) return null;
  if (host.startsWith("[")) return null; // IPv6 literal
  host = host.split(":")[0];
  if (host.endsWith(".")) host = host.slice(0, -1);
  const root = rootDomain.trim().toLowerCase().replace(/\.$/, "");
  if (!host || !root || host === root) return null;
  const suffix = `.${root}`;
  if (!host.endsWith(suffix)) return null;
  const label = host.slice(0, -suffix.length);
  if (!label || label.includes(".") || slugShapeError(label)) return null;
  return label;
}

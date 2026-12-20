import { TenantError } from "./errors.js";

/**
 * Subdomain slug rules (architecture doc 01, developer-docs vol 1 ch. 8).
 * One slug rule everywhere: 3-40 chars, lowercase letters/digits/hyphens,
 * never starting or ending with a hyphen. Reserved system panels and
 * look-alike spellings can never be claimed by a tenant.
 */
export const SYSTEM_SUBDOMAINS: ReadonlySet<string> = new Set([
  "student", "teacher", "parent", "developer", "creator", "books", "ops",
  "theme", "plugin", "mail", "auth", "api", "ebook", "institute",
  "institution",
]);

export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  ...SYSTEM_SUBDOMAINS,
  "admin", "administrator", "app", "billing", "dashboard", "gov",
  "government", "help", "login", "main", "moderator", "official",
  "register", "root", "security", "staff", "superadmin", "support",
  "system", "ukeea", "www",
]);

const SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])?$/;

function foldConfusables(value: string): string {
  return value
    .toLowerCase()
    .replace(/0/g, "o")
    .replace(/1/g, "l")
    .replace(/3/g, "e")
    .replace(/4/g, "a")
    .replace(/5/g, "s")
    .replace(/7/g, "t")
    .replace(/rn/g, "m")
    .replace(/[-_]+/g, "");
}

function editDistance(a: string, b: string): number {
  const rows: number[][] = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
  );
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      rows[i]![j] = Math.min(
        rows[i - 1]![j]! + 1,
        rows[i]![j - 1]! + 1,
        rows[i - 1]![j - 1]! + cost,
      );
    }
  }
  return rows[a.length]![b.length]!;
}

/**
 * Reserved check covers: exact, confusable fold ("adm1n"), one-edit
 * neighbours ("admln"), and reserved words embedded as a hyphen token
 * ("official-school", "school-admin") which impersonate the platform.
 */
export function isReservedSlug(slug: string): boolean {
  const folded = foldConfusables(slug);
  const tokens = slug.split("-").map(foldConfusables);
  for (const candidate of RESERVED_SLUGS) {
    const foldedCandidate = foldConfusables(candidate);
    if (folded === foldedCandidate) return true;
    if (tokens.includes(foldedCandidate)) return true;
    if (foldedCandidate.length >= 4 && editDistance(folded, foldedCandidate) <= 1) {
      return true;
    }
  }
  return false;
}

export function normalizeSlug(raw: unknown): string {
  if (typeof raw !== "string") throw new TenantError("VALIDATION_ERROR", { field: "slug" });
  const slug = raw.trim().toLowerCase();
  if (slug.length < 3 || slug.length > 40 || !SLUG_PATTERN.test(slug) || slug.includes("--")) {
    throw new TenantError("VALIDATION_ERROR", { field: "slug" });
  }
  if (isReservedSlug(slug)) throw new TenantError("NAME_RESERVED", { slug });
  return slug;
}

/**
 * Parse a Host header against the platform root domain.
 * Returns the single subdomain label, or undefined for the root itself,
 * a foreign domain, a nested label, or a malformed host. Unknown hosts
 * must never be served tenant data (cache-poisoning defence).
 */
export function parseHostLabel(hostRaw: unknown, rootDomain: string): string | undefined {
  if (typeof hostRaw !== "string") return undefined;
  const host = hostRaw.trim().toLowerCase().split(":")[0] ?? "";
  const root = rootDomain.trim().toLowerCase();
  if (!host || !root || host === root) return undefined;
  const suffix = `.${root}`;
  if (!host.endsWith(suffix)) return undefined;
  const label = host.slice(0, -suffix.length);
  if (!label || label.includes(".") || !SLUG_PATTERN.test(label)) return undefined;
  return label;
}

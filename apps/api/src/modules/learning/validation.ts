/**
 * Input validation + small pure helpers. No framework, no dependencies:
 * the parent app may later swap these for its shared schema library, but the
 * rules (slug shape, reserved names, pagination caps, integer money) are the
 * contract and are pinned by tests.
 */

import { validation } from "./errors.ts";

/** Names that can never be a course/path slug (system + impersonation guard). */
export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  "admin", "api", "app", "auth", "billing", "certificate", "certificates",
  "course", "courses", "dashboard", "developer", "ebook", "help", "home",
  "institute", "institution", "learning", "login", "logout", "ops",
  "payment", "payments", "plugin", "plugins", "profile", "quiz", "register",
  "root", "settings", "student", "students", "support", "system", "teacher",
  "teachers", "theme", "themes", "ukeea", "user", "users", "verify", "www",
]);

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function requireSlug(value: unknown, field = "slug"): string {
  if (typeof value !== "string") throw validation("Slug is required.", field);
  const slug = value.trim().toLowerCase();
  if (slug.length < 3 || slug.length > 80) {
    throw validation("Slug must be 3–80 characters.", field);
  }
  if (!SLUG_RE.test(slug)) {
    throw validation("Slug may contain only lowercase letters, digits and single hyphens.", field);
  }
  if (RESERVED_SLUGS.has(slug)) throw validation("This slug is reserved.", field);
  return slug;
}

export function requireText(value: unknown, field: string, maxLen: number): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw validation(`${field} is required.`, field);
  }
  const text = value.trim();
  if (text.length > maxLen) throw validation(`${field} must be at most ${maxLen} characters.`, field);
  return text;
}

export function optionalText(value: unknown, field: string, maxLen: number): string {
  if (value === undefined || value === null) return "";
  return requireText(value, field, maxLen);
}

export function requireIntInRange(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw validation(`${field} must be an integer between ${min} and ${max}.`, field);
  }
  return value;
}

/** Money: integer smallest unit, never negative, never a float. */
export function requirePriceMinor(value: unknown, field = "priceMinor"): number {
  return requireIntInRange(value, field, 0, 1_000_000_000);
}

export function requireCurrency(value: unknown, field = "currency"): string {
  if (typeof value !== "string" || !/^[A-Z]{3}$/.test(value)) {
    throw validation("Currency must be a 3-letter ISO code such as BDT or USD.", field);
  }
  return value;
}

export function requirePercent(value: unknown, field: string): number {
  return requireIntInRange(value, field, 0, 100);
}

export function requireBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") throw validation(`${field} must be true or false.`, field);
  return value;
}

export function requireEnum<T extends string>(value: unknown, field: string, allowed: readonly T[]): T {
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) {
    throw validation(`${field} must be one of: ${allowed.join(", ")}.`, field);
  }
  return value as T;
}

export function requireIdList(value: unknown, field: string, maxItems = 100): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > maxItems) {
    throw validation(`${field} must be a list of at most ${maxItems} ids.`, field);
  }
  const ids: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || item.trim().length === 0) {
      throw validation(`${field} must contain only non-empty ids.`, field);
    }
    if (ids.includes(item)) throw validation(`${field} contains a duplicate id.`, field);
    ids.push(item);
  }
  return ids;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function requireDate(value: unknown, field: string): string {
  if (typeof value !== "string" || !DATE_RE.test(value)) {
    throw validation(`${field} must be a date in YYYY-MM-DD form.`, field);
  }
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    throw validation(`${field} is not a real calendar date.`, field);
  }
  return value;
}

export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

/** Whole days from a to b (b - a); both YYYY-MM-DD. */
export function diffDays(a: string, b: string): number {
  const pa = a.split("-").map(Number);
  const pb = b.split("-").map(Number);
  const ms = Date.UTC(pb[0], pb[1] - 1, pb[2]) - Date.UTC(pa[0], pa[1] - 1, pa[2]);
  return Math.round(ms / 86_400_000);
}

export interface Pagination {
  limit: number;
  offset: number;
}

/** Lists are always paginated; unbounded lists are forbidden by contract. */
export function parsePagination(query: Record<string, unknown> = {}): Pagination {
  const rawLimit = query.limit === undefined ? 20 : Number(query.limit);
  const rawOffset = query.offset === undefined ? 0 : Number(query.offset);
  if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 100) {
    throw validation("limit must be an integer between 1 and 100.", "limit");
  }
  if (!Number.isInteger(rawOffset) || rawOffset < 0) {
    throw validation("offset must be a non-negative integer.", "offset");
  }
  return { limit: rawLimit, offset: rawOffset };
}

export function paginate<T>(items: T[], page: Pagination): { items: T[]; total: number; limit: number; offset: number } {
  return {
    items: items.slice(page.offset, page.offset + page.limit),
    total: items.length,
    limit: page.limit,
    offset: page.offset,
  };
}

/** Percentage that is safe at zero denominator and never exceeds 100. */
export function percentOf(part: number, whole: number): number {
  if (whole <= 0) return 0;
  const pct = Math.floor((part / whole) * 100);
  return Math.max(0, Math.min(100, pct));
}

export function requireIdempotencyKey(value: unknown): string {
  if (typeof value !== "string" || value.trim().length < 8 || value.trim().length > 200) {
    throw validation("An idempotency key of 8–200 characters is required for this action.", "idempotencyKey");
  }
  return value.trim();
}

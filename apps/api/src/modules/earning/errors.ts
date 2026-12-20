// Earning module — domain errors and small validation helpers.
// Self-contained: this module imports nothing outside its own folder.

export type ErrorCode =
  | "VALIDATION"
  | "MODULE_DISABLED"
  | "NOT_FOUND"
  | "FORBIDDEN"
  | "CONFLICT"
  | "INVALID_STATE"
  | "SELF_PURCHASE"
  | "SELF_REVIEW"
  | "SELF_REFERRAL"
  | "AFFILIATE_NOT_ENABLED"
  | "COUPON_INVALID"
  | "COUPON_EXHAUSTED"
  | "AMOUNT_MISMATCH"
  | "INSUFFICIENT_BALANCE"
  | "BELOW_MINIMUM"
  | "ALREADY_REVIEWED"
  | "ORDER_EXPIRED";

const HTTP: Record<ErrorCode, number> = {
  VALIDATION: 400,
  MODULE_DISABLED: 503,
  NOT_FOUND: 404,
  FORBIDDEN: 403,
  CONFLICT: 409,
  INVALID_STATE: 409,
  SELF_PURCHASE: 422,
  SELF_REVIEW: 422,
  SELF_REFERRAL: 422,
  AFFILIATE_NOT_ENABLED: 422,
  COUPON_INVALID: 422,
  COUPON_EXHAUSTED: 422,
  AMOUNT_MISMATCH: 422,
  INSUFFICIENT_BALANCE: 422,
  BELOW_MINIMUM: 422,
  ALREADY_REVIEWED: 409,
  ORDER_EXPIRED: 410,
};

export class DomainError extends Error {
  readonly code: ErrorCode;
  readonly httpStatus: number;
  readonly messageBn: string;

  constructor(code: ErrorCode, messageEn: string, messageBn: string) {
    super(messageEn);
    this.name = "DomainError";
    this.code = code;
    this.httpStatus = HTTP[code];
    this.messageBn = messageBn;
  }
}

export function fail(code: ErrorCode, en: string, bn: string): never {
  throw new DomainError(code, en, bn);
}

export function requireNonEmpty(value: unknown, field: string, maxLen = 500): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    fail("VALIDATION", `${field} is required`, `${field} আবশ্যক`);
  }
  const v = (value as string).trim();
  if (v.length > maxLen) {
    fail("VALIDATION", `${field} must be at most ${maxLen} characters`, `${field} সর্বোচ্চ ${maxLen} অক্ষর হতে পারে`);
  }
  return v;
}

export function optionalText(value: unknown, field: string, maxLen = 5000): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") fail("VALIDATION", `${field} must be text`, `${field} লেখা হতে হবে`);
  const v = (value as string).trim();
  if (v.length > maxLen) {
    fail("VALIDATION", `${field} must be at most ${maxLen} characters`, `${field} সর্বোচ্চ ${maxLen} অক্ষর হতে পারে`);
  }
  return v;
}

/** Money is always integer minor units (poisha/cents). Floats are rejected. */
export function requireMinorUnits(value: unknown, field: string, opts: { min?: number; max?: number } = {}): number {
  if (typeof value !== "number" || !Number.isInteger(value)) {
    fail("VALIDATION", `${field} must be an integer amount in minor units`, `${field} পূর্ণসংখ্যা (ছোট এককে) হতে হবে`);
  }
  const v = value as number;
  const min = opts.min ?? 0;
  if (v < min) fail("VALIDATION", `${field} must be at least ${min}`, `${field} কমপক্ষে ${min} হতে হবে`);
  if (opts.max !== undefined && v > opts.max) {
    fail("VALIDATION", `${field} must be at most ${opts.max}`, `${field} সর্বোচ্চ ${opts.max} হতে পারে`);
  }
  return v;
}

export function requireBps(value: unknown, field: string): number {
  return requireMinorUnits(value, field, { min: 0, max: 10_000 });
}

const CURRENCY_RE = /^[A-Z]{3}$/;

export function requireCurrency(value: unknown): string {
  if (typeof value !== "string" || !CURRENCY_RE.test(value)) {
    fail("VALIDATION", "currency must be a 3-letter ISO code, e.g. BDT or USD", "মুদ্রা ৩ অক্ষরের ISO কোড হতে হবে, যেমন BDT বা USD");
  }
  return value as string;
}

export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export function paginate<T>(all: T[], page = 1, pageSize = 20): Page<T> {
  const p = Number.isInteger(page) && page >= 1 ? page : 1;
  const size = Number.isInteger(pageSize) ? Math.min(100, Math.max(1, pageSize)) : 20;
  const start = (p - 1) * size;
  return { items: all.slice(start, start + size), total: all.length, page: p, pageSize: size };
}

export function slugify(title: string): string {
  const ascii = title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  return ascii;
}

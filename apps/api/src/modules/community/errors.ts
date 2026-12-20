// Community module — domain errors and small validation helpers.
// Self-contained: this module imports nothing outside its own folder.

export type ErrorCode =
  | "VALIDATION"
  | "MODULE_DISABLED"
  | "NOT_FOUND"
  | "FORBIDDEN"
  | "CONFLICT"
  | "INVALID_STATE"
  | "NOT_MEMBER"
  | "BANNED"
  | "SUSPENDED"
  | "BLOCKED"
  | "RATE_LIMITED"
  | "SELF_ACTION"
  | "INVITE_INVALID"
  | "ALREADY_MEMBER"
  | "PIN_LIMIT";

const HTTP: Record<ErrorCode, number> = {
  VALIDATION: 400,
  MODULE_DISABLED: 503,
  NOT_FOUND: 404,
  FORBIDDEN: 403,
  CONFLICT: 409,
  INVALID_STATE: 409,
  NOT_MEMBER: 403,
  BANNED: 403,
  SUSPENDED: 403,
  BLOCKED: 403,
  RATE_LIMITED: 429,
  SELF_ACTION: 422,
  INVITE_INVALID: 422,
  ALREADY_MEMBER: 409,
  PIN_LIMIT: 422,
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
  return title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
}

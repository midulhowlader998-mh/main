import { IdentityError } from "./errors.js";

/** Reserved handles: system panels (architecture doc 01) plus impersonation bait. */
export const RESERVED_HANDLES: ReadonlySet<string> = new Set([
  "admin", "administrator", "api", "app", "auth", "billing", "books",
  "creator", "dashboard", "developer", "ebook", "gov", "government",
  "help", "institute", "institution", "login", "mail", "main", "moderator",
  "official", "ops", "parent", "plugin", "register", "root", "security",
  "staff", "student", "superadmin", "support", "system", "teacher",
  "theme", "ukeea", "www",
]);

const HANDLE_PATTERN = /^[a-z][a-z0-9_]{2,29}$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_PATTERN = /^\+[1-9]\d{7,14}$/;

export function normalizeEmail(raw: unknown): string {
  if (typeof raw !== "string") throw new IdentityError("VALIDATION_ERROR", { field: "email" });
  const email = raw.trim().toLowerCase();
  if (email.length > 254 || !EMAIL_PATTERN.test(email)) {
    throw new IdentityError("VALIDATION_ERROR", { field: "email" });
  }
  return email;
}

export function normalizePhone(raw: unknown): string {
  if (typeof raw !== "string") throw new IdentityError("VALIDATION_ERROR", { field: "phone" });
  const phone = raw.replace(/[\s()-]/g, "");
  if (!PHONE_PATTERN.test(phone)) {
    throw new IdentityError("VALIDATION_ERROR", { field: "phone" });
  }
  return phone;
}

/**
 * Fold look-alike characters so "adm1n" or "0ps" cannot impersonate a
 * reserved name. Also collapses repeated separators.
 */
export function foldConfusables(value: string): string {
  return value
    .toLowerCase()
    .replace(/0/g, "o")
    .replace(/1/g, "l")
    .replace(/3/g, "e")
    .replace(/4/g, "a")
    .replace(/5/g, "s")
    .replace(/7/g, "t")
    .replace(/rn/g, "m")
    .replace(/[_-]+/g, "");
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

/** True when the name is reserved, a confusable fold of one, or one edit away. */
export function isReservedName(name: string, reserved: ReadonlySet<string>): boolean {
  const folded = foldConfusables(name);
  for (const candidate of reserved) {
    const foldedCandidate = foldConfusables(candidate);
    if (folded === foldedCandidate) return true;
    if (foldedCandidate.length >= 4 && editDistance(folded, foldedCandidate) <= 1) {
      return true;
    }
  }
  return false;
}

export function normalizeHandle(raw: unknown): string {
  if (typeof raw !== "string") throw new IdentityError("VALIDATION_ERROR", { field: "handle" });
  const handle = raw.trim().toLowerCase();
  // Reserved check first so look-alikes like "0ps" report HANDLE_RESERVED
  // even though they also fail the character pattern.
  if (isReservedName(handle, RESERVED_HANDLES)) {
    throw new IdentityError("HANDLE_RESERVED", { handle });
  }
  if (!HANDLE_PATTERN.test(handle)) {
    throw new IdentityError("VALIDATION_ERROR", { field: "handle" });
  }
  return handle;
}

const WEAK_PASSWORDS = new Set([
  "password123", "1234567890", "qwerty1234", "iloveyou12", "bangladesh1",
]);

export function validatePassword(raw: unknown): string {
  if (typeof raw !== "string" || raw.length < 10 || raw.length > 128) {
    throw new IdentityError("VALIDATION_ERROR", { field: "password", rule: "10-128 chars" });
  }
  if (WEAK_PASSWORDS.has(raw.toLowerCase()) || /^(.)\1+$/.test(raw)) {
    throw new IdentityError("VALIDATION_ERROR", { field: "password", rule: "too weak" });
  }
  return raw;
}

/** Age in whole years at `now`; throws AGE_NOT_ELIGIBLE outside [minAge, maxAge]. */
export function assertAgeEligible(
  dateOfBirth: unknown,
  now: Date,
  minAge: number,
  maxAge: number,
): string {
  if (typeof dateOfBirth !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(dateOfBirth)) {
    throw new IdentityError("VALIDATION_ERROR", { field: "dateOfBirth" });
  }
  const dob = new Date(`${dateOfBirth}T00:00:00.000Z`);
  if (Number.isNaN(dob.getTime()) || dob.toISOString().slice(0, 10) !== dateOfBirth) {
    throw new IdentityError("VALIDATION_ERROR", { field: "dateOfBirth" });
  }
  let age = now.getUTCFullYear() - dob.getUTCFullYear();
  const monthDelta = now.getUTCMonth() - dob.getUTCMonth();
  if (monthDelta < 0 || (monthDelta === 0 && now.getUTCDate() < dob.getUTCDate())) age--;
  if (age < minAge || age > maxAge) {
    throw new IdentityError("AGE_NOT_ELIGIBLE", { age });
  }
  return dateOfBirth;
}

export function requireString(raw: unknown, field: string, maxLength: number): string {
  if (typeof raw !== "string" || raw.trim().length === 0 || raw.length > maxLength) {
    throw new IdentityError("VALIDATION_ERROR", { field });
  }
  return raw.trim();
}

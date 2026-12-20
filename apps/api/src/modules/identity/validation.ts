import { IdentityError } from "./errors.ts";

/**
 * Identity input validation (registration design, steps 0001-0005, section 2).
 * Signatures here are the D1<->D2 contract: the service (Developer 1) calls
 * these exactly as declared; changing a signature means going back to the
 * Architect, not editing it unilaterally.
 *
 * Every failure is an IdentityError carrying a machine code plus Bangla and
 * English messages (errors.ts) and a `field` detail naming the bad input.
 */

/** Reserved handles: system panels (architecture doc 01) plus impersonation bait. */
export const RESERVED_HANDLES: ReadonlySet<string> = new Set([
  "admin", "administrator", "api", "app", "auth", "billing", "books",
  "creator", "dashboard", "developer", "ebook", "gov", "government",
  "help", "institute", "institution", "login", "mail", "main", "moderator",
  "official", "ops", "parent", "plugin", "register", "root", "security",
  "staff", "student", "superadmin", "support", "system", "teacher",
  "theme", "ukeea", "www",
]);

export const EMAIL_MAX_LENGTH = 254;
export const EMAIL_LOCAL_MAX_LENGTH = 64;
export const DISPLAY_NAME_MAX_LENGTH = 80;
export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_MAX_LENGTH = 128;
export const AVATAR_URL_MAX_LENGTH = 2048;
export const TERMS_VERSION_MAX_LENGTH = 64;

const HANDLE_PATTERN = /^[a-z][a-z0-9_]{2,29}$/;
const PHONE_PATTERN = /^\+[1-9]\d{7,14}$/;
/** Local part: dot-separated atoms, no leading/trailing/consecutive dots. */
const EMAIL_LOCAL_PATTERN =
  /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
/** One domain label: alphanumerics, inner hyphens only, 1-63 chars. */
const DOMAIN_LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const CONTROL_OR_SPACE = /[\u0000-\u0020\u007f]/;

function validationError(field: string, rule?: string): IdentityError {
  return new IdentityError(
    "VALIDATION_ERROR",
    rule === undefined ? { field } : { field, rule },
  );
}

/**
 * Normalize an email: trim surrounding whitespace, lowercase the whole
 * address. Plus-addressing and dots are NOT stripped — providers differ on
 * whether they mean the same mailbox, and merging them would open an
 * account-takeover path (design 2.1). Uniqueness is judged on this form.
 *
 * Strict shape: total <= 254, local part <= 64, exactly one "@", domain has
 * at least one dot, no empty part, no whitespace or control characters.
 */
export function normalizeEmail(raw: unknown): string {
  if (typeof raw !== "string") throw validationError("email");
  const email = raw.trim().toLowerCase();
  const at = email.indexOf("@");
  if (
    email.length === 0 ||
    email.length > EMAIL_MAX_LENGTH ||
    at <= 0 ||
    at !== email.lastIndexOf("@") ||
    CONTROL_OR_SPACE.test(email)
  ) {
    throw validationError("email");
  }
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  if (local.length > EMAIL_LOCAL_MAX_LENGTH || !EMAIL_LOCAL_PATTERN.test(local)) {
    throw validationError("email");
  }
  const labels = domain.split(".");
  if (
    labels.length < 2 ||
    labels.some((label) => !DOMAIN_LABEL_PATTERN.test(label)) ||
    labels[labels.length - 1]!.length < 2
  ) {
    throw validationError("email");
  }
  return email;
}

export function normalizePhone(raw: unknown): string {
  if (typeof raw !== "string") throw validationError("phone");
  const phone = raw.replace(/[\s()-]/g, "");
  if (!PHONE_PATTERN.test(phone)) {
    throw validationError("phone");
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
  if (typeof raw !== "string") throw validationError("handle");
  const handle = raw.trim().toLowerCase();
  // Reserved check first so look-alikes like "0ps" report HANDLE_RESERVED
  // even though they also fail the character pattern.
  if (isReservedName(handle, RESERVED_HANDLES)) {
    throw new IdentityError("HANDLE_RESERVED", { handle });
  }
  if (!HANDLE_PATTERN.test(handle)) {
    throw validationError("handle");
  }
  return handle;
}

const WEAK_PASSWORDS = new Set([
  "password123", "password1234", "1234567890", "12345678901", "qwerty1234",
  "qwertyuiop", "iloveyou12", "bangladesh1", "bangladesh123", "letmein123",
  "welcome123", "admin12345", "abc1234567", "1111111111", "0000000000",
]);

export interface PasswordContext {
  /** Local part of the normalized email (before "@"), when known. */
  emailLocal?: string;
  /** Normalized handle, when known. */
  handle?: string;
}

/**
 * Password policy (design 2.2): 10-128 chars, length is the strength — no
 * forced character-class mix. Rejected: known-weak list, one repeated
 * character, and passwords equal to or containing the email local part or
 * the handle (case-insensitive). Containment is only judged for needles of
 * 3+ chars, so a 1-2 char local part does not ban half the alphabet; exact
 * equality is always rejected. The context argument is optional so existing
 * callers (e.g. recovery reset before the account is loaded) keep working,
 * but registration must pass it.
 */
export function validatePassword(raw: unknown, context: PasswordContext = {}): string {
  if (
    typeof raw !== "string" ||
    raw.length < PASSWORD_MIN_LENGTH ||
    raw.length > PASSWORD_MAX_LENGTH
  ) {
    throw validationError("password", "10-128 chars");
  }
  const lowered = raw.toLowerCase();
  if (WEAK_PASSWORDS.has(lowered) || /^(.)\1+$/.test(raw)) {
    throw validationError("password", "too weak");
  }
  for (const needle of [context.emailLocal, context.handle]) {
    if (typeof needle !== "string" || needle.length === 0) continue;
    const folded = needle.toLowerCase();
    if (lowered === folded || (folded.length >= 3 && lowered.includes(folded))) {
      throw validationError("password", "must not contain email name or handle");
    }
  }
  return raw;
}

/** Host suffixes that name local/private networks, never a public avatar. */
const LOCAL_HOST_SUFFIXES: ReadonlySet<string> = new Set([
  "localhost", "local", "internal", "intranet", "lan", "home", "corp",
  "invalid", "test", "example", "onion",
]);

/**
 * True only for a public unicast IPv4 address. Loopback, private,
 * link-local (incl. cloud-metadata 169.254.169.254), CGNAT, documentation,
 * benchmarking, multicast, reserved and unspecified ranges are all refused
 * (design section 7.6, P2-1). The URL parser has already normalized odd
 * spellings (0x7f000001, 2130706433, 0177.0.0.1, percent-encoded digits)
 * to dotted-quad form before this runs, so those cannot slip past.
 */
function isPublicIpv4(hostname: string): boolean {
  const parts = hostname.split(".");
  if (parts.length !== 4) return false;
  const octets = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : -1));
  if (octets.some((octet) => octet < 0 || octet > 255)) return false;
  const [a, b, c] = octets as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return false; // unspecified/sw, private, loopback
  if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT shared space
  if (a === 169 && b === 254) return false; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return false; // private
  if (a === 192 && b === 0 && c === 0) return false; // IETF special registry
  if (a === 192 && b === 0 && c === 2) return false; // TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return false; // 6to4 relay (deprecated)
  if (a === 192 && b === 168) return false; // private
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
  if (a === 198 && b === 51 && c === 100) return false; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return false; // TEST-NET-3
  if (a >= 224) return false; // multicast + reserved + broadcast
  return true;
}

/**
 * True only for a global-unicast IPv6 address (2000::/3) outside the
 * special/documentation blocks inside it. This refuses :: (unspecified),
 * ::1 (loopback), ::ffff:a.b.c.d (v4-mapped, incl. mapped private),
 * fc00::/7 (unique-local), fe80::/10 (link-local), ff00::/8 (multicast)
 * and every other non-global form in one rule.
 */
function isPublicIpv6(hostname: string): boolean {
  const inner = hostname.startsWith("[") && hostname.endsWith("]")
    ? hostname.slice(1, -1)
    : hostname;
  const halves = inner.split("::");
  if (halves.length > 2) return false;
  const parseSide = (side: string): number[] | null => {
    if (side === "") return [];
    const groups: number[] = [];
    for (const group of side.split(":")) {
      if (!/^[0-9a-f]{1,4}$/i.test(group)) return null;
      groups.push(parseInt(group, 16));
    }
    return groups;
  };
  const head = parseSide(halves[0]!);
  const tail = halves.length === 2 ? parseSide(halves[1]!) : [];
  if (head === null || tail === null) return false;
  let groups: number[];
  if (halves.length === 2) {
    if (head.length + tail.length >= 8) return false;
    groups = [...head, ...Array(8 - head.length - tail.length).fill(0), ...tail];
  } else {
    if (head.length !== 8) return false;
    groups = head;
  }
  const first = groups[0]!;
  if ((first & 0xe000) !== 0x2000) return false; // not global unicast 2000::/3
  if (first === 0x2001 && groups[1] === 0x0db8) return false; // documentation
  if (first === 0x2001 && (groups[1]! & 0xfe00) === 0) return false; // 2001::/23 special
  if (first === 0x3fff && (groups[1]! & 0xf000) === 0) return false; // 3fff::/20 documentation
  return true;
}

/**
 * Avatar URL (design 2.8, hardened in section 7.6 / P2-1): null means "no
 * photo" (the UI shows name initials, never a fake photo). Otherwise only a
 * well-formed public https URL:
 * - must literally start with "https://" (so "https:example.com" and
 *   "https:///x.png", which the URL parser would silently repair, fail);
 * - no backslash anywhere, no whitespace/control characters, no empty
 *   string, <= 2048 chars before and after normalization;
 * - no embedded username/password (not even an empty "@" userinfo), no
 *   percent-encoding in the authority;
 * - host is a public name (at least one dot, valid labels, no localhost /
 *   local-network suffix) or a public unicast IP — loopback, private,
 *   link-local, reserved, multicast and unspecified IPs are refused.
 * There is no approved-host allowlist yet — that waits for the file
 * service to be wired, and the residual external-tracking risk is recorded
 * in the README / Security report, not hidden here.
 * Returns the NORMALIZED URL (lowercase scheme/host, default port dropped,
 * punycode host), so the stored form always matches the migration's
 * "https://" rule, or null.
 */
export function validateAvatarUrl(raw: unknown): string | null {
  if (raw === null) return null;
  if (typeof raw !== "string") throw validationError("avatarUrl");
  const value = raw.trim();
  if (
    value.length === 0 ||
    value.length > AVATAR_URL_MAX_LENGTH ||
    CONTROL_OR_SPACE.test(value) ||
    value.includes("\\") ||
    !/^https:\/\//i.test(value)
  ) {
    throw validationError("avatarUrl");
  }
  const authority = value.slice("https://".length).split(/[/?#]/, 1)[0]!;
  if (authority.length === 0 || authority.includes("@") || authority.includes("%")) {
    throw validationError("avatarUrl");
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw validationError("avatarUrl");
  }
  if (
    url.protocol !== "https:" ||
    url.hostname.length === 0 ||
    url.username.length > 0 ||
    url.password.length > 0 ||
    url.port === "0"
  ) {
    throw validationError("avatarUrl");
  }
  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  if (hostname.startsWith("[")) {
    if (!isPublicIpv6(hostname)) throw validationError("avatarUrl");
  } else if (/^[\d.]+$/.test(hostname)) {
    if (!isPublicIpv4(hostname)) throw validationError("avatarUrl");
  } else {
    const labels = hostname.split(".");
    if (
      labels.length < 2 ||
      labels.some((label) => !DOMAIN_LABEL_PATTERN.test(label)) ||
      labels[labels.length - 1]!.length < 2 ||
      LOCAL_HOST_SUFFIXES.has(labels[labels.length - 1]!) ||
      hostname === "localhost"
    ) {
      throw validationError("avatarUrl");
    }
  }
  // Store the normalized form; a trailing-dot host is stored without it.
  if (url.hostname.endsWith(".")) url.hostname = hostname;
  const normalized = url.href;
  if (normalized.length > AVATAR_URL_MAX_LENGTH || !normalized.startsWith("https://")) {
    throw validationError("avatarUrl");
  }
  return normalized;
}

/**
 * Terms consent (design 2.4): registration requires explicit acceptance and
 * the version of the terms that was accepted, so the account record can
 * store exactly what was agreed to. Both are mandatory — a missing/false
 * acceptance fails on field `termsAccepted`, a missing/blank/over-long
 * version fails on field `termsVersion`. Returns the trimmed version.
 * Accepts either (termsAccepted, termsVersion) or a single input object.
 */
export function requireTermsAccepted(
  termsAccepted: unknown,
  termsVersion?: unknown,
): string;
export function requireTermsAccepted(input: {
  termsAccepted?: unknown;
  termsVersion?: unknown;
}): string;
export function requireTermsAccepted(
  first: unknown,
  second?: unknown,
): string {
  let accepted: unknown;
  let version: unknown;
  if (first !== null && typeof first === "object") {
    const input = first as { termsAccepted?: unknown; termsVersion?: unknown };
    accepted = input.termsAccepted;
    version = input.termsVersion;
  } else {
    accepted = first;
    version = second;
  }
  if (accepted !== true) throw validationError("termsAccepted", "must accept terms");
  if (typeof version !== "string") {
    throw validationError("termsVersion", "terms version is required");
  }
  const trimmed = version.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > TERMS_VERSION_MAX_LENGTH ||
    CONTROL_OR_SPACE.test(trimmed)
  ) {
    throw validationError("termsVersion", "terms version is required");
  }
  return trimmed;
}

/** Age in whole years at `now`; throws AGE_NOT_ELIGIBLE outside [minAge, maxAge]. */
export function assertAgeEligible(
  dateOfBirth: unknown,
  now: Date,
  minAge: number,
  maxAge: number,
): string {
  if (typeof dateOfBirth !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(dateOfBirth)) {
    throw validationError("dateOfBirth");
  }
  const dob = new Date(`${dateOfBirth}T00:00:00.000Z`);
  if (Number.isNaN(dob.getTime()) || dob.toISOString().slice(0, 10) !== dateOfBirth) {
    throw validationError("dateOfBirth");
  }
  let age = now.getUTCFullYear() - dob.getUTCFullYear();
  const monthDelta = now.getUTCMonth() - dob.getUTCMonth();
  if (monthDelta < 0 || (monthDelta === 0 && now.getUTCDate() < dob.getUTCDate())) age--;
  if (age < minAge || age > maxAge) {
    throw new IdentityError("AGE_NOT_ELIGIBLE", { age });
  }
  return dateOfBirth;
}

/**
 * Required bounded string: must be a string, non-blank after trimming, and
 * the trimmed value must fit `maxLength`. Control characters are rejected
 * so stored/displayed values cannot smuggle terminal or log escapes.
 * Returns the trimmed value.
 */
export function requireString(raw: unknown, field: string, maxLength: number): string {
  if (typeof raw !== "string") throw validationError(field);
  const trimmed = raw.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > maxLength ||
    /[\u0000-\u001f\u007f]/.test(trimmed)
  ) {
    throw validationError(field);
  }
  return trimmed;
}

/** Display name: required, trimmed, 1-80 chars (design: bounded name). */
export function validateDisplayName(raw: unknown): string {
  return requireString(raw, "displayName", DISPLAY_NAME_MAX_LENGTH);
}

/**
 * Remember-me choice on login (login design, steps 0006-0010, section
 * 2.3): only the literal boolean `true` means "remember me". Every other
 * value — absent, false, the string "true", a number, an object — means
 * "do not remember"; it is never a validation error, so a malformed
 * choice cannot change the login failure shape or extend a session the
 * user did not ask to extend.
 */
export function parseRememberMe(raw: unknown): boolean {
  return raw === true;
}

/**
 * Device label on login: a string passes through unchanged (the core
 * trims, strips control characters and bounds its length before
 * storing); anything else becomes "unknown" rather than an error, so a
 * malformed label cannot change the login outcome shape.
 */
export function parseDeviceLabel(raw: unknown): string {
  return typeof raw === "string" ? raw : "unknown";
}

/**
 * Keep-current choice on revoke-all (session design, steps 0011-0015,
 * section 2.6): only the literal boolean `true` keeps the current
 * session alive. Every other value — absent, false, the string "true",
 * a number, an object — means revoke every session, current included;
 * it is never a validation error, so a malformed choice cannot leave
 * sessions alive that the caller asked to kill.
 */
export function parseKeepCurrent(raw: unknown): boolean {
  return raw === true;
}

/** Presented session tokens longer than this are refused unread (2.1). */
export const SESSION_TOKEN_MAX_LENGTH = 512;

/**
 * Shape gate for a presented session token (session design section
 * 2.1): a non-string, empty or over-long value is not a token at all
 * and must be refused as SESSION_REVOKED before any store lookup, so
 * a huge cookie cannot make the server hash and search garbage. The
 * token itself is returned unchanged — no trimming, no case folding:
 * the cookie value either is the issued token or it is not. This is
 * only the shape gate; whether the token names a live session is the
 * core's authenticate/refresh decision.
 */
export function parsePresentedSessionToken(raw: unknown): string | null {
  if (
    typeof raw !== "string" ||
    raw.length === 0 ||
    raw.length > SESSION_TOKEN_MAX_LENGTH
  ) {
    return null;
  }
  return raw;
}

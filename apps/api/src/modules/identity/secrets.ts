import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";

/**
 * Secret handling with Node builtins only.
 * Passwords: scrypt with per-password salt, parameters encoded in the hash
 * string so they can be raised later without invalidating old hashes.
 * Tokens (session, recovery, verification, trusted device) and backup
 * codes: high-entropy random, stored only as sha256.
 */

// Raised work factor for new hashes (design 2.2): N=2^15, r=8, p=3 is one
// of the OWASP-recommended scrypt configurations. Old hashes keep verifying
// at the parameters encoded in their own string. maxmem is set explicitly
// because Node's 32 MiB default is below what these parameters need.
export const PRODUCTION_SCRYPT_PARAMS = Object.freeze({ n: 32768, r: 8, p: 3 });

// Test-only fast parameters (96x less work). Hundreds of tests register and
// log in users; at production cost the suite's wall-clock is mostly scrypt.
// These engage ONLY when NODE_ENV=test AND MAIN_TEST_FAST_HASH=1 are both
// set (tools/test-setup.mjs, loaded by the root "test" script). Either one
// alone does nothing, and production never sees both, so a stray env var in
// production cannot weaken real hashes. `npm run test:full` and the CI
// hashing-full-cost job run without the setup file, at production cost.
// verifyPassword's parameter bounds (n >= 1024) already accept these, and
// the parameters are encoded in every hash string, so a fast test hash can
// never be mistaken for a production one.
const TEST_SCRYPT_PARAMS = Object.freeze({ n: 1024, r: 8, p: 1 });
const fastHashForTests =
  process.env.NODE_ENV === "test" && process.env.MAIN_TEST_FAST_HASH === "1";
export const SCRYPT_PARAMS = fastHashForTests
  ? TEST_SCRYPT_PARAMS
  : PRODUCTION_SCRYPT_PARAMS;
const KEY_LENGTH = 64;

function scryptAsync(password: string, salt: Buffer, n: number, r: number, p: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const maxmem = Math.min(512 * 1024 * 1024, 128 * n * r * p + 32 * 1024 * 1024);
    scrypt(password, salt, KEY_LENGTH, { N: n, r, p, maxmem }, (err, derived) => {
      if (err) reject(err);
      else resolve(derived);
    });
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const { n, r, p } = SCRYPT_PARAMS;
  const derived = await scryptAsync(password, salt, n, r, p);
  return [
    "scrypt",
    String(n),
    String(r),
    String(p),
    salt.toString("base64"),
    derived.toString("base64"),
  ].join("$");
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const n = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  if (!Number.isInteger(n) || !Number.isInteger(r) || !Number.isInteger(p)) return false;
  // Bound parameters from storage so a tampered row cannot force huge work.
  if (n < 1024 || n > 1048576 || r < 1 || r > 32 || p < 1 || p > 16) return false;
  const salt = Buffer.from(parts[4]!, "base64");
  const expected = Buffer.from(parts[5]!, "base64");
  if (expected.length !== KEY_LENGTH) return false;
  const derived = await scryptAsync(password, salt, n, r, p);
  return timingSafeEqual(derived, expected);
}

/**
 * A valid-format hash used to equalize login timing for unknown emails.
 * Built from the effective parameters so the dummy verify costs the same
 * as a real one in both production and fast-test mode.
 */
export const DUMMY_PASSWORD_HASH =
  `scrypt$${SCRYPT_PARAMS.n}$${SCRYPT_PARAMS.r}$${SCRYPT_PARAMS.p}$` +
  "AAAAAAAAAAAAAAAAAAAAAA==$" +
  "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==";

export function newOpaqueToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Constant-time comparison of two hex token hashes (design 2.3). */
export function tokenHashEquals(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

const BACKUP_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no look-alikes

export function newBackupCode(): string {
  const bytes = randomBytes(8);
  let raw = "";
  for (const byte of bytes) raw += BACKUP_ALPHABET[byte % BACKUP_ALPHABET.length];
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

export function normalizeBackupCode(code: string): string {
  return code.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
}

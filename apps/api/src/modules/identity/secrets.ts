import {
  createCipheriv, createDecipheriv, createHash, createHmac, randomBytes,
  scrypt, timingSafeEqual,
} from "node:crypto";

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

const BACKUP_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no look-alikes (31)

// SEC-30: 16 chars over a 31-symbol alphabet (~79 bits, was 8 chars /
// ~40 bits) drawn by rejection sampling — bytes >= 248 (= 8*31) are
// discarded, so every symbol is equiprobable (the old byte % 31 was
// modulo-biased). Grouped 4-4-4-4 for transcription. Codes issued
// before this change (8 chars) still consume: lookup is by hash of the
// normalized code, length-agnostic.
export function newBackupCode(): string {
  let raw = "";
  while (raw.length < 16) {
    for (const byte of randomBytes(32)) {
      if (byte >= 248) continue;
      raw += BACKUP_ALPHABET[byte % BACKUP_ALPHABET.length];
      if (raw.length === 16) break;
    }
  }
  return [0, 4, 8, 12].map((i) => raw.slice(i, i + 4)).join("-");
}

export function normalizeBackupCode(code: string): string {
  return code.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
}

// ---- TOTP MFA (SEC-30, RFC 4226/6238) -----------------------------------
// SHA-1 HMAC, 30-second step, 6 digits — the interoperable profile
// authenticator apps implement. Verification accepts ±1 step of clock
// skew and returns the matched step so the caller can persist it and
// refuse replays of the same (or an older) code.

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export function base32Encode(bytes: Buffer): string {
  let bits = 0, value = 0, out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += BASE32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}
export function base32Decode(text: string): Buffer | null {
  const clean = text.toUpperCase().replace(/[^A-Z2-7]/g, "");
  if (clean.length === 0) return null;
  let bits = 0, value = 0; const out: number[] = [];
  for (const ch of clean) {
    value = (value << 5) | BASE32.indexOf(ch); bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 0xff); bits -= 8; }
  }
  return Buffer.from(out);
}

/** Fresh 160-bit TOTP secret, base32 for authenticator enrollment. */
export function newTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

export function totpCode(secretBase32: string, atMs: number): string | null {
  const secret = base32Decode(secretBase32);
  if (!secret || secret.length < 10) return null;
  const step = Math.floor(atMs / 30_000);
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac("sha1", secret).update(counter).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary = ((digest[offset]! & 0x7f) << 24) | (digest[offset + 1]! << 16) |
    (digest[offset + 2]! << 8) | digest[offset + 3]!;
  return String(binary % 1_000_000).padStart(6, "0");
}

/**
 * Matched step for a presented code, or null. Codes at or before
 * lastUsedStep never match again (replay), even inside the skew window.
 */
export function verifyTotp(
  secretBase32: string, presented: unknown, atMs: number,
  lastUsedStep: number | null,
): number | null {
  if (typeof presented !== "string") return null;
  const code = presented.replace(/\s/g, "");
  if (!/^[0-9]{6}$/.test(code)) return null;
  const step = Math.floor(atMs / 30_000);
  for (const candidate of [step, step - 1, step + 1]) {
    if (lastUsedStep !== null && candidate <= lastUsedStep) continue;
    const expected = totpCode(secretBase32, candidate * 30_000);
    if (expected && timingSafeEqual(Buffer.from(expected), Buffer.from(code))) {
      return candidate;
    }
  }
  return null;
}

// MFA secrets at rest: AES-256-GCM under a host-injected key, AAD bound
// to the account so a ciphertext cannot be transplanted between rows.
// Format v1.<iv>.<tag>.<ciphertext> (base64url parts). The plaintext
// secret leaves the service exactly once, at enrollment.
export function encryptMfaSecret(
  secretBase32: string, keyMaterial: string, accountId: string,
): string {
  const key = createHash("sha256").update(keyMaterial, "utf8").digest();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(accountId, "utf8"));
  const ct = Buffer.concat([cipher.update(secretBase32, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"), ct.toString("base64url")].join(".");
}
export function decryptMfaSecret(
  stored: string, keyMaterial: string, accountId: string,
): string | null {
  try {
    const [version, iv, tag, ct] = stored.split(".");
    if (version !== "v1" || !iv || !tag || !ct) return null;
    const key = createHash("sha256").update(keyMaterial, "utf8").digest();
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
    decipher.setAAD(Buffer.from(accountId, "utf8"));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([
      decipher.update(Buffer.from(ct, "base64url")), decipher.final(),
    ]).toString("utf8");
  } catch {
    return null; // wrong key / tampered / transplanted: fail closed
  }
}

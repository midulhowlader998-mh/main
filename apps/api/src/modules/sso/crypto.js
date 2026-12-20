import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * All bearer material (authorization codes, access/refresh tokens, client
 * secrets) is 256-bit random and stored ONLY as its SHA-256 hex digest.
 * These values are high-entropy machine secrets, not user passwords, so a
 * fast hash is the right at-rest protection (a database leak yields nothing
 * replayable); user passwords never enter this module at all.
 */
export const randomToken = (bytes = 32) => randomBytes(bytes).toString("base64url");

export const generateId = (prefix) => `${prefix}_${randomBytes(18).toString("base64url")}`;

export const hashSecret = (value) =>
  createHash("sha256").update(String(value), "utf8").digest("hex");

/** Constant-time compare of two hex digests (lengths checked first). */
export function safeEqualHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

export const secretMatches = (presented, storedHash) =>
  typeof presented === "string" && presented.length > 0 &&
  safeEqualHex(hashSecret(presented), storedHash);

/** RFC 7636 S256: BASE64URL(SHA256(verifier)). `plain` is never accepted. */
export const pkceChallenge = (verifier) =>
  createHash("sha256").update(String(verifier), "utf8").digest("base64url");

export function verifyPkce(verifier, challenge) {
  if (typeof verifier !== "string" || typeof challenge !== "string") return false;
  const computed = Buffer.from(pkceChallenge(verifier), "utf8");
  const expected = Buffer.from(challenge, "utf8");
  return computed.length === expected.length && timingSafeEqual(computed, expected);
}

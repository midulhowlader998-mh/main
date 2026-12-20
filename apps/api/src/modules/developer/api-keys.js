import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { DeveloperError } from "./errors.js";
const hash = (s) => createHash("sha256").update(s).digest("hex");

// SEC-26: scopes are validated here, not only in wiring. Wildcards
// ("*", "listings.*") are never grantable — previously scopes:["*"]
// verified for any scope. Callers with a scope catalog pass
// `allowedScopes` to also reject unknown-but-well-formed scopes.
const SCOPE = /^[a-z][a-z0-9_-]*(\.[a-z][a-z0-9_-]*)+$/;
export function assertApiKeyScopes(scopes, allowedScopes = null) {
  if (!Array.isArray(scopes) || new Set(scopes).size !== scopes.length)
    throw new DeveloperError("INVALID_SCOPE", "scopes must be a unique array");
  for (const s of scopes) {
    if (typeof s !== "string" || s.includes("*") || !SCOPE.test(s))
      throw new DeveloperError("INVALID_SCOPE",
        `invalid api-key scope: ${s} (dotted lowercase name; wildcards are never granted)`);
    if (allowedScopes && !allowedScopes.includes(s))
      throw new DeveloperError("INVALID_SCOPE", `unknown api-key scope: ${s}`);
  }
  return Object.freeze([...scopes]);
}

/** Returns the raw key ONCE; only its SHA-256 hash is stored in the record. */
export function createApiKey({ scopes = [], allowedScopes = null, expiresAt = null, now = new Date() } = {}) {
  const granted = assertApiKeyScopes(scopes, allowedScopes);
  if (expiresAt !== null && !Number.isFinite(Date.parse(expiresAt)))
    throw new DeveloperError("INVALID_EXPIRY", "expiresAt must be a valid date or null");
  const key = "main_dev_" + randomBytes(32).toString("base64url");
  const keyHash = hash(key);
  // Prefix is a display fragment only: derived from the HASH, never from
  // the secret material (SEC-26 — it used to expose 8 chars of the key).
  const record = { prefix: "main_dev_" + keyHash.slice(0, 8), keyHash, scopes: granted,
    createdAt: now.toISOString(), expiresAt, revokedAt: null };
  return { key, record };
}
export function verifyApiKey(key, record, { scope = null, now = new Date() } = {}) {
  if (typeof key !== "string" || !record) return { ok: false, reason: "missing" };
  const a = Buffer.from(hash(key)), b = Buffer.from(record.keyHash ?? "");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, reason: "mismatch" };
  if (record.revokedAt) return { ok: false, reason: "revoked" };
  if (record.expiresAt) {
    const exp = Date.parse(record.expiresAt);
    // An unparseable expiry must fail closed, not mean "never expires".
    if (!Number.isFinite(exp) || now.getTime() > exp) return { ok: false, reason: "expired" };
  }
  if (scope) {
    // Exact match only. A legacy/imported "*" in a stored record grants
    // nothing — wildcards are not honored at verify time either.
    const granted = Array.isArray(record.scopes) ? record.scopes : [];
    if (!granted.includes(scope)) return { ok: false, reason: "scope" };
  }
  return { ok: true };
}
export function revokeApiKey(record, now = new Date()) { record.revokedAt = now.toISOString(); return record; }

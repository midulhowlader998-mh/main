import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
const hash = (s) => createHash("sha256").update(s).digest("hex");
/** Returns the raw key ONCE; only its SHA-256 hash is stored in the record. */
export function createApiKey({ scopes = [], expiresAt = null, now = new Date() } = {}) {
  const key = "main_dev_" + randomBytes(32).toString("base64url");
  const record = { prefix: key.slice(0, 17), keyHash: hash(key), scopes: [...scopes],
    createdAt: now.toISOString(), expiresAt, revokedAt: null };
  return { key, record };
}
export function verifyApiKey(key, record, { scope = null, now = new Date() } = {}) {
  if (typeof key !== "string" || !record) return { ok: false, reason: "missing" };
  const a = Buffer.from(hash(key)), b = Buffer.from(record.keyHash ?? "");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, reason: "mismatch" };
  if (record.revokedAt) return { ok: false, reason: "revoked" };
  if (record.expiresAt && now > new Date(record.expiresAt)) return { ok: false, reason: "expired" };
  if (scope && !record.scopes.includes(scope) && !record.scopes.includes("*")) return { ok: false, reason: "scope" };
  return { ok: true };
}
export function revokeApiKey(record, now = new Date()) { record.revokedAt = now.toISOString(); return record; }

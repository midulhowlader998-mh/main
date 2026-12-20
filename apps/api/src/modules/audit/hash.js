import { createHash, createHmac } from "node:crypto";

/**
 * Hash chain primitives. Each entry hashes a canonical (key-sorted) JSON
 * encoding of every stored field except `hash` itself, including `prevHash`
 * and the per-tenant sequence number. Changing, deleting, inserting, or
 * reordering any entry therefore breaks every later link, which
 * `verifyChain` (service.js) detects by recomputation.
 *
 * Canonicalisation must be stable forever for a given `version`: never
 * change the encoding for v1 entries, add a v2 instead.
 */
export const CHAIN_VERSION = 1;
// SEC-23: version 2 entries are HMAC-SHA256 keyed with a host-held
// chain key. An unkeyed SHA-256 chain can be recomputed wholesale by
// anyone who can write the DB; a keyed chain cannot be forged
// without the key, which never lives in the DB.
export const KEYED_CHAIN_VERSION = 2;
export const GENESIS_PREFIX = "audit-genesis:v1:";

export function canonical(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`;
}

export const sha256Hex = (text) => createHash("sha256").update(text, "utf8").digest("hex");

/** Chain origin for a tenant; binds the chain to the tenant from entry 1. */
export const genesisHash = (tenantId) => sha256Hex(GENESIS_PREFIX + tenantId);

/**
 * Hash of an entry body (the entry without its `hash` field).
 * With a chainKey this is HMAC-SHA256 (v2); without, plain SHA-256
 * (v1, legacy/dev only — see AuditService chainKey).
 */
export function entryHash(body, chainKey = null) {
  const { hash, ...rest } = body;
  const text = canonical(rest);
  return chainKey
    ? createHmac("sha256", chainKey).update(text, "utf8").digest("hex")
    : sha256Hex(text);
}

/**
 * Pseudonymous IP fingerprint: HMAC when a key is configured, otherwise a
 * tenant-salted SHA-256. Either way the raw IP is never stored. Note an
 * unsalted/low-entropy hash is pseudonymous, not anonymous — configure
 * `ipHashKey` in production.
 */
export function ipFingerprint(ip, { tenantId, ipHashKey = null }) {
  return ipHashKey
    ? createHmac("sha256", ipHashKey).update(`${tenantId}:${ip}`, "utf8").digest("hex")
    : sha256Hex(`audit-ip:v1:${tenantId}:${ip}`);
}

export const HASH_RE = /^[0-9a-f]{64}$/;

import { createHmac, timingSafeEqual } from "node:crypto";
import { fail } from "./errors.js";
import {
  assertSafeHttpsUrl as assertSafeHttpsUrlShared,
  assertSafeOutboundUrl as assertSafeOutboundUrlShared,
  isSafeHttpsUrl,
} from "../../shared/url-safety.js";
import { isStrongSecret } from "../../shared/secret-policy.js";

// Signed webhooks both directions: header `t=<unix>,v1=<hmac-sha256 hex>`
// over `${t}.${rawBody}`. Verification is constant-time with a freshness
// window; replay is stopped by the caller's event-id idempotency key.
// SEC-26: secrets must be >= 32 chars (same floor as payments/files) —
// a 1-char secret previously signed and verified. The timestamp is
// mandatory; there is no bare-signature form.
export const MIN_WEBHOOK_SECRET_LENGTH = 32;
export const MAX_WEBHOOK_TOLERANCE_SEC = 900;
// SEC-34: length is not strength — placeholders, repeated patterns and
// (in production) test fixtures are refused too.
const secretOk = (secret) => isStrongSecret(secret, { minLength: MIN_WEBHOOK_SECRET_LENGTH });

export function signWebhook(secret, rawBody, timestampSec = Math.floor(Date.now() / 1000)) {
  if (!secretOk(secret))
    fail("WEAK_WEBHOOK_SECRET",
      `webhook secret must be a string of at least ${MIN_WEBHOOK_SECRET_LENGTH} chars`);
  if (!Number.isSafeInteger(timestampSec) || timestampSec <= 0)
    fail("INVALID_TIMESTAMP", "timestampSec must be a positive unix-seconds integer");
  const body = typeof rawBody === "string" ? rawBody : JSON.stringify(rawBody);
  const sig = createHmac("sha256", secret).update(`${timestampSec}.${body}`).digest("hex");
  return { header: `t=${timestampSec},v1=${sig}`, body, timestampSec };
}
export function verifyWebhook(secret, rawBody, header, { toleranceSec = 300, nowSec = Math.floor(Date.now() / 1000) } = {}) {
  if (!secretOk(secret)) return { ok: false, reason: "weak_secret" };
  if (!Number.isFinite(toleranceSec) || toleranceSec < 0 || toleranceSec > MAX_WEBHOOK_TOLERANCE_SEC)
    return { ok: false, reason: "bad_tolerance" };
  const body = typeof rawBody === "string" ? rawBody : JSON.stringify(rawBody);
  const parts = {};
  for (const p of String(header ?? "").split(",")) {
    const i = p.indexOf("=");
    if (i > 0) {
      const k = p.slice(0, i).trim();
      if (k in parts) return { ok: false, reason: "malformed" };
      parts[k] = p.slice(i + 1).trim();
    }
  }
  if (!/^\d+$/.test(parts.t ?? "") || !/^[0-9a-f]{64}$/i.test(parts.v1 ?? ""))
    return { ok: false, reason: "malformed" };
  const t = Number(parts.t);
  if (!Number.isSafeInteger(t) || t <= 0 || !Number.isFinite(nowSec))
    return { ok: false, reason: "malformed" };
  if (Math.abs(nowSec - t) > toleranceSec) return { ok: false, reason: "stale" };
  const expected = createHmac("sha256", secret).update(`${t}.${body}`).digest();
  const given = Buffer.from(parts.v1, "hex");
  if (given.length !== expected.length || !timingSafeEqual(given, expected))
    return { ok: false, reason: "mismatch" };
  return { ok: true, timestampSec: t };
}

/**
 * Outbound URL guard (SEC-21): shared implementation in
 * shared/url-safety.js — https only, no credentials, full
 * private/loopback/link-local/CGNAT/IPv6 range list, trailing-dot
 * and single-label internal names rejected, error never echoes the
 * URL. The connecting transport must additionally call
 * assertSafeOutboundUrl (DNS-rebinding layer) right before
 * connecting and on every redirect hop.
 */
export function assertSafeHttpsUrl(value) {
  try {
    return assertSafeHttpsUrlShared(value);
  } catch (err) {
    fail("URL_INVALID", err.message);
  }
}
export async function assertSafeOutboundUrl(value, lookupFn = null) {
  try {
    return await assertSafeOutboundUrlShared(value, lookupFn);
  } catch (err) {
    fail("URL_INVALID", err.message);
  }
}
export { isSafeHttpsUrl };

import { createHmac, timingSafeEqual } from "node:crypto";
import { fail } from "./errors.js";

// Signed webhooks both directions: header `t=<unix>,v1=<hmac-sha256 hex>`
// over `${t}.${rawBody}`. Verification is constant-time with a freshness
// window; replay is stopped by the caller's event-id idempotency key.
export function signWebhook(secret, rawBody, timestampSec = Math.floor(Date.now() / 1000)) {
  if (!secret || typeof secret !== "string") fail("SECRET_REQUIRED", "webhook secret is required");
  const body = typeof rawBody === "string" ? rawBody : JSON.stringify(rawBody);
  const sig = createHmac("sha256", secret).update(`${timestampSec}.${body}`).digest("hex");
  return { header: `t=${timestampSec},v1=${sig}`, body, timestampSec };
}
export function verifyWebhook(secret, rawBody, header, { toleranceSec = 300, nowSec = Math.floor(Date.now() / 1000) } = {}) {
  if (!secret) return { ok: false, reason: "no_secret" };
  const body = typeof rawBody === "string" ? rawBody : JSON.stringify(rawBody);
  const parts = {};
  for (const p of String(header ?? "").split(",")) { const i = p.indexOf("="); if (i > 0) parts[p.slice(0, i).trim()] = p.slice(i + 1).trim(); }
  const t = Number(parts.t);
  if (!Number.isFinite(t) || !parts.v1) return { ok: false, reason: "malformed" };
  if (Math.abs(nowSec - t) > toleranceSec) return { ok: false, reason: "stale" };
  const expected = createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
  const a = Buffer.from(expected), b = Buffer.from(parts.v1);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, reason: "mismatch" };
  return { ok: true, timestampSec: t };
}

const PRIVATE_HOST = /^(localhost|.*\.local|.*\.internal|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|0\.0\.0\.0|\[?::1\]?)$/i;
/** Outbound URL guard: https only, no credentials, no private/loopback hosts.
 *  DNS-rebinding defence is a deploy-time resolver check in the host transport. */
export function assertSafeHttpsUrl(value) {
  let u;
  try { u = new URL(value); } catch { fail("URL_INVALID", `invalid URL: ${value}`); }
  if (u.protocol !== "https:") fail("URL_INVALID", "only https URLs are allowed");
  if (u.username || u.password) fail("URL_INVALID", "URL must not embed credentials");
  if (PRIVATE_HOST.test(u.hostname)) fail("URL_INVALID", "URL host must not be private/loopback");
  return u;
}
export const isSafeHttpsUrl = (v) => { try { assertSafeHttpsUrl(v); return true; } catch { return false; } };

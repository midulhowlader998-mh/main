import { createHmac, timingSafeEqual } from "node:crypto";
import { DeveloperError } from "./errors.js";
import { isStrongSecret } from "../../shared/secret-policy.js";

// SEC-26: webhook secrets must be >= 32 chars everywhere (same floor as
// payments/files). An empty/short secret must never sign or verify —
// previously "" signed and verified, so anyone could forge events.
// Header is `t=<unix>,v1=<hmac-sha256 hex>` over `${t}.${body}`; the
// timestamp is mandatory and bounds replay to the tolerance window.
export const MIN_WEBHOOK_SECRET_LENGTH = 32;
export const MAX_WEBHOOK_TOLERANCE_SEC = 900;
// SEC-34: length is not strength — placeholders, repeated patterns and
// (in production) test fixtures are refused too.
const secretOk = (secret) => isStrongSecret(secret, { minLength: MIN_WEBHOOK_SECRET_LENGTH });

export function signWebhook(secret, payload, timestampSec = Math.floor(Date.now() / 1000)) {
  if (!secretOk(secret))
    throw new DeveloperError("WEAK_WEBHOOK_SECRET",
      `webhook secret must be a string of at least ${MIN_WEBHOOK_SECRET_LENGTH} chars`);
  if (!Number.isSafeInteger(timestampSec) || timestampSec <= 0)
    throw new DeveloperError("INVALID_TIMESTAMP", "timestampSec must be a positive unix-seconds integer");
  const body = typeof payload === "string" ? payload : JSON.stringify(payload);
  const sig = createHmac("sha256", secret).update(`${timestampSec}.${body}`).digest("hex");
  return { header: `t=${timestampSec},v1=${sig}`, body };
}
export function verifyWebhook(secret, payload, header, { toleranceSec = 300, nowSec = Math.floor(Date.now() / 1000) } = {}) {
  if (!secretOk(secret)) return { ok: false, reason: "weak_secret" };
  if (!Number.isFinite(toleranceSec) || toleranceSec < 0 || toleranceSec > MAX_WEBHOOK_TOLERANCE_SEC)
    return { ok: false, reason: "bad_tolerance" };
  const body = typeof payload === "string" ? payload : JSON.stringify(payload);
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
  return { ok: true };
}

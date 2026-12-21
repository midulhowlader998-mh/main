// Webhook signature scheme (steps 116-120): HMAC-SHA256 over the RAW
// bytes received, header "t=<unixSeconds>,v1=<hex hmac of `${t}.${body}`>".
// The timestamp is mandatory and bounded — a bare-hex signature of the
// body alone replays forever, so it is rejected outright. Verification
// runs on the exact bytes before any JSON parsing, so re-encoding the
// body (whitespace, unicode escapes, BOM) breaks the signature.
import { createHmac, timingSafeEqual } from "node:crypto";

export const MIN_WEBHOOK_SECRET_LENGTH = 32;
export const MAX_TOLERANCE_SECONDS = 900;

const PLACEHOLDERS = ["secret", "changeme", "change-me", "password",
  "test", "example", "placeholder", "your-secret", "webhook-secret"];

/* Length alone is not strength: placeholders and single-char repeats are
 * refused at registration, before they can ever verify an event. */
export function secretWeakness(secret) {
  if (typeof secret !== "string" || secret.length < MIN_WEBHOOK_SECRET_LENGTH)
    return "too_short";
  const lower = secret.toLowerCase();
  if (PLACEHOLDERS.some((p) => lower.includes(p))) return "placeholder";
  if (new Set(secret).size < 8) return "low_variety";
  return null;
}

export function signWebhook({ secret, rawBody, timestampSeconds } = {}) {
  const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody ?? ""), "utf8");
  const t = timestampSeconds ?? Math.floor(Date.now() / 1000);
  const v1 = createHmac("sha256", secret)
    .update(`${t}.`, "utf8").update(body).digest("hex");
  return `t=${t},v1=${v1}`;
}

/* Returns {valid:true, timestamp} or {valid:false, reason} where reason
 * is missing | malformed | stale | mismatch. Never throws on attacker
 * input; every v1 candidate is compared in constant time against every
 * configured secret (current + previous during rotation). */
export function verifySignature({ secrets, rawBody, signatureHeader,
                                  toleranceSeconds = 300, nowMs = Date.now() } = {}) {
  if (typeof signatureHeader !== "string" || signatureHeader.trim() === "")
    return { valid: false, reason: "missing" };
  const body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody ?? ""), "utf8");
  let timestamp = null;
  const signatures = [];
  for (const part of signatureHeader.split(",")) {
    const eq = part.indexOf("=");
    if (eq <= 0) return { valid: false, reason: "malformed" };
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k === "t") {
      if (timestamp !== null || !/^\d{1,12}$/.test(v))
        return { valid: false, reason: "malformed" };
      timestamp = Number(v);
    } else if (k === "v1") {
      signatures.push(v);
    }
    // Unknown keys (e.g. a future v0) are ignored, never trusted.
  }
  if (timestamp === null || !Number.isSafeInteger(timestamp) || timestamp <= 0)
    return { valid: false, reason: "malformed" };
  if (!signatures.length) return { valid: false, reason: "malformed" };
  const tolerance = Math.min(Math.max(toleranceSeconds, 0), MAX_TOLERANCE_SECONDS);
  if (Math.abs(nowMs / 1000 - timestamp) > tolerance)
    return { valid: false, reason: "stale" };
  let matched = false;
  for (const secret of secrets ?? []) {
    const expected = createHmac("sha256", secret)
      .update(`${timestamp}.`, "utf8").update(body).digest();
    for (const sig of signatures) {
      if (!/^[0-9a-f]{64}$/i.test(sig)) continue;
      const given = Buffer.from(sig, "hex");
      if (given.length === expected.length && timingSafeEqual(given, expected))
        matched = true;
    }
  }
  return matched ? { valid: true, timestamp } : { valid: false, reason: "mismatch" };
}

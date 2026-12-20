import { createHmac, timingSafeEqual } from "node:crypto";
import { fail } from "./errors.js";
import { assertAmountMinor, assertCurrency, assertId } from "./money.js";
import { secretWeakness } from "../../shared/secret-policy.js";

/**
 * Gateway adapter interface (the contract a real provider must implement;
 * this module ships NO provider and invents none):
 *
 *   adapter.createCharge({ paymentId, amountMinor, currency, idempotencyKey,
 *                          reference, payerId, metadata })
 *     -> { providerChargeId, status, redirectUrl?, amountMinor?, currency? }
 *        status: "pending" | "requires_action" | "succeeded" | "failed"
 *   adapter.createRefund({ refundId, paymentId, providerChargeId,
 *                          amountMinor, currency, idempotencyKey, reason })
 *     -> { providerRefundId, status, amountMinor?, currency? }
 *        status: "pending" | "succeeded" | "failed"      (optional)
 *   adapter.getCharge({ providerChargeId, paymentId })   (optional, reconcile)
 *     -> { providerChargeId, status, amountMinor?, currency? }
 *   adapter.verifyWebhook({ rawBody, headers, secret }) -> boolean  (optional)
 *   adapter.parseWebhook({ rawBody, headers }) -> normalized event (optional)
 *
 * Normalized webhook event:
 *   { eventId, type, paymentId?, providerChargeId?, providerRefundId?,
 *     refundId?, amountMinor, currency }
 *   type: "payment.succeeded" | "payment.failed"
 *       | "refund.succeeded"  | "refund.failed"
 *
 * Honesty rules enforced by the service, not left to adapters:
 *  - No registered/configured provider => PROVIDER_NOT_CONFIGURED. Nothing
 *    is created and nothing reports success.
 *  - A "succeeded" claim (sync response, reconcile, or webhook) settles ONLY
 *    with an exact amountMinor+currency echo. A success claim without the
 *    echo parks the payment in `pending_verification`; a wrong echo is
 *    quarantined as a mismatch. Neither is ever reported as paid.
 *  - Refunds without adapter.createRefund => REFUND_NOT_SUPPORTED.
 */

export const CHARGE_STATUSES = Object.freeze(["pending", "requires_action", "succeeded", "failed"]);
export const REFUND_STATUSES = Object.freeze(["pending", "succeeded", "failed"]);
export const WEBHOOK_TYPES = Object.freeze([
  "payment.succeeded", "payment.failed", "refund.succeeded", "refund.failed",
]);

export function validateAdapter(providerId, adapter) {
  if (!adapter || typeof adapter !== "object") {
    fail("INVALID_PROVIDER", `provider ${providerId}: adapter object required`);
  }
  if (typeof adapter.createCharge !== "function") {
    fail("INVALID_PROVIDER", `provider ${providerId}: adapter.createCharge() is required`);
  }
  for (const opt of ["createRefund", "getCharge", "verifyWebhook", "parseWebhook"]) {
    if (adapter[opt] !== undefined && typeof adapter[opt] !== "function") {
      fail("INVALID_PROVIDER", `provider ${providerId}: adapter.${opt} must be a function if present`);
    }
  }
  return adapter;
}

/** Validate/normalise an adapter charge/refund response. Never trusts status alone. */
export function normalizeChargeResult(providerId, result) {
  if (!result || typeof result !== "object") {
    fail("PROVIDER_BAD_RESPONSE", `provider ${providerId} returned no charge result`);
  }
  assertId(result.providerChargeId, "providerChargeId");
  if (!CHARGE_STATUSES.includes(result.status)) {
    fail("PROVIDER_BAD_RESPONSE", `provider ${providerId} returned unknown charge status: ${result.status}`);
  }
  const out = { providerChargeId: result.providerChargeId, status: result.status };
  if (result.redirectUrl !== undefined && result.redirectUrl !== null) {
    if (typeof result.redirectUrl !== "string" || !result.redirectUrl.startsWith("https://")) {
      fail("PROVIDER_BAD_RESPONSE", "redirectUrl must be https");
    }
    out.redirectUrl = result.redirectUrl;
  }
  if (result.amountMinor !== undefined) out.amountMinor = assertAmountMinor(result.amountMinor, "provider amountMinor");
  if (result.currency !== undefined) out.currency = assertCurrency(result.currency);
  return out;
}

export function normalizeRefundResult(providerId, result) {
  if (!result || typeof result !== "object") {
    fail("PROVIDER_BAD_RESPONSE", `provider ${providerId} returned no refund result`);
  }
  assertId(result.providerRefundId, "providerRefundId");
  if (!REFUND_STATUSES.includes(result.status)) {
    fail("PROVIDER_BAD_RESPONSE", `provider ${providerId} returned unknown refund status: ${result.status}`);
  }
  const out = { providerRefundId: result.providerRefundId, status: result.status };
  if (result.amountMinor !== undefined) out.amountMinor = assertAmountMinor(result.amountMinor, "provider amountMinor");
  if (result.currency !== undefined) out.currency = assertCurrency(result.currency);
  return out;
}

export function normalizeWebhookEvent(providerId, event) {
  if (!event || typeof event !== "object") {
    fail("WEBHOOK_BAD_PAYLOAD", `provider ${providerId}: webhook event must be an object`);
  }
  assertId(event.eventId, "eventId");
  if (!WEBHOOK_TYPES.includes(event.type)) {
    fail("WEBHOOK_BAD_PAYLOAD", `unknown webhook type: ${event.type}`);
  }
  // Amount is mandatory on every money-moving event: without it there is
  // nothing exact to settle against, so the event is rejected, not guessed.
  const out = {
    eventId: event.eventId,
    type: event.type,
    amountMinor: assertAmountMinor(event.amountMinor, "webhook amountMinor"),
    currency: assertCurrency(event.currency),
  };
  for (const k of ["paymentId", "providerChargeId", "refundId", "providerRefundId"]) {
    if (event[k] !== undefined && event[k] !== null) out[k] = assertId(event[k], k);
  }
  if (out.type.startsWith("payment.") && !out.paymentId && !out.providerChargeId) {
    fail("WEBHOOK_BAD_PAYLOAD", "payment webhook needs paymentId or providerChargeId");
  }
  if (out.type.startsWith("refund.") && !out.refundId && !out.providerRefundId) {
    fail("WEBHOOK_BAD_PAYLOAD", "refund webhook needs refundId or providerRefundId");
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Default webhook signature scheme (SEC-26): HMAC-SHA256 over the    */
/* RAW body, header "t=<unixSeconds>,v1=<hex hmac of `${t}.${body}`>" */
/* (Stripe-style). The timestamp is MANDATORY and must be inside the  */
/* tolerance window — a bare-hex signature of the body alone is       */
/* rejected, because captured once it would replay forever. Secrets  */
/* must be at least 32 chars (same floor as files signed-links).      */
/* Providers with a different scheme implement adapter.verifyWebhook  */
/* — the secret still comes from registration, never from the wire.   */
/* ------------------------------------------------------------------ */

export const MIN_WEBHOOK_SECRET_LENGTH = 32;
export const MAX_WEBHOOK_TOLERANCE_SECONDS = 900;

export function assertWebhookSecret(secret) {
  // SEC-34: >=32 chars AND not a placeholder/repeated pattern/test
  // fixture (in production) — length alone is not strength.
  const weakness = secretWeakness(secret, { minLength: MIN_WEBHOOK_SECRET_LENGTH });
  if (weakness) {
    fail("WEBHOOK_NOT_CONFIGURED",
      `webhook secret is weak (${weakness}); use at least ${MIN_WEBHOOK_SECRET_LENGTH} random chars`);
  }
  return secret;
}

export function signWebhook({ secret, rawBody, timestampSeconds }) {
  assertWebhookSecret(secret);
  if (rawBody === undefined || rawBody === null || rawBody === "") {
    fail("WEBHOOK_BAD_PAYLOAD", "rawBody is required to sign a webhook");
  }
  const body = Buffer.isBuffer(rawBody) ? rawBody.toString("utf8") : String(rawBody);
  const t = timestampSeconds ?? Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(t) || t <= 0) {
    fail("WEBHOOK_BAD_PAYLOAD", "timestampSeconds must be a positive unix-seconds integer");
  }
  const v1 = createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
  return `t=${t},v1=${v1}`;
}

export function verifyWebhookSignature({ secret, rawBody, signatureHeader, toleranceSeconds = 300, nowMs = Date.now() }) {
  assertWebhookSecret(secret);
  if (rawBody === undefined || rawBody === null || rawBody === "") {
    fail("WEBHOOK_BAD_PAYLOAD", "rawBody (exact bytes received) is required for signature verification");
  }
  if (typeof signatureHeader !== "string" || signatureHeader.trim() === "") {
    fail("WEBHOOK_SIGNATURE_INVALID", "missing webhook signature header");
  }
  if (!Number.isFinite(toleranceSeconds) || toleranceSeconds < 0 ||
      toleranceSeconds > MAX_WEBHOOK_TOLERANCE_SECONDS) {
    fail("WEBHOOK_NOT_CONFIGURED",
      `toleranceSeconds must be 0..${MAX_WEBHOOK_TOLERANCE_SECONDS} (replay window cap)`);
  }
  if (!Number.isFinite(nowMs)) fail("WEBHOOK_SIGNATURE_INVALID", "bad verification clock");
  const body = Buffer.isBuffer(rawBody) ? rawBody.toString("utf8") : String(rawBody);
  let timestamp = null;
  const signatures = [];
  for (const part of signatureHeader.split(",")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k === "t") {
      if (timestamp !== null) fail("WEBHOOK_SIGNATURE_INVALID", "duplicate signature timestamp");
      if (!/^\d+$/.test(v)) fail("WEBHOOK_SIGNATURE_INVALID", "bad signature timestamp");
      timestamp = Number(v);
    } else if (k === "v1") {
      signatures.push(v);
    }
  }
  // No timestamp => no replay bound => reject outright (SEC-26). This
  // covers the old bare-hex form, which has no t= part at all.
  if (timestamp === null || !Number.isSafeInteger(timestamp) || timestamp <= 0) {
    fail("WEBHOOK_SIGNATURE_INVALID",
      "webhook signature must carry a t=<unixSeconds> timestamp (bare signatures are replayable)");
  }
  if (signatures.length === 0) fail("WEBHOOK_SIGNATURE_INVALID", "no v1 signature in header");
  const skew = Math.abs(nowMs / 1000 - timestamp);
  if (skew > toleranceSeconds) {
    fail("WEBHOOK_TIMESTAMP_STALE", `webhook timestamp outside ${toleranceSeconds}s tolerance`, { skewSeconds: Math.round(skew) });
  }
  const expected = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest();
  for (const sig of signatures) {
    if (!/^[0-9a-f]{64}$/i.test(sig)) continue;
    const given = Buffer.from(sig, "hex");
    if (given.length === expected.length && timingSafeEqual(given, expected)) return true;
  }
  fail("WEBHOOK_SIGNATURE_INVALID", "webhook signature does not match");
}

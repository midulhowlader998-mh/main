import { createHmac, timingSafeEqual } from "node:crypto";
import { fail } from "./errors.js";
import { assertAmountMinor, assertCurrency, assertId } from "./money.js";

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
/* Default webhook signature scheme: HMAC-SHA256 over the RAW body.   */
/* Header: "t=<unixSeconds>,v1=<hex hmac of `${t}.${rawBody}`>"      */
/* (Stripe-style) or a bare hex HMAC of the raw body. A timestamped   */
/* header outside the tolerance window is rejected (replay guard).   */
/* Providers with a different scheme implement adapter.verifyWebhook */
/* — the secret still comes from registration, never from the wire.  */
/* ------------------------------------------------------------------ */

export function signWebhook({ secret, rawBody, timestampSeconds }) {
  const body = Buffer.isBuffer(rawBody) ? rawBody.toString("utf8") : String(rawBody);
  const t = timestampSeconds ?? Math.floor(Date.now() / 1000);
  const v1 = createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
  return `t=${t},v1=${v1}`;
}

export function verifyWebhookSignature({ secret, rawBody, signatureHeader, toleranceSeconds = 300, nowMs = Date.now() }) {
  if (!secret) fail("WEBHOOK_NOT_CONFIGURED", "no webhook secret configured for this provider");
  if (rawBody === undefined || rawBody === null || rawBody === "") {
    fail("WEBHOOK_BAD_PAYLOAD", "rawBody (exact bytes received) is required for signature verification");
  }
  if (typeof signatureHeader !== "string" || signatureHeader.trim() === "") {
    fail("WEBHOOK_SIGNATURE_INVALID", "missing webhook signature header");
  }
  const body = Buffer.isBuffer(rawBody) ? rawBody.toString("utf8") : String(rawBody);
  let timestamp = null;
  let signatures = [];
  if (signatureHeader.includes("=")) {
    for (const part of signatureHeader.split(",")) {
      const [k, ...rest] = part.trim().split("=");
      const v = rest.join("=");
      if (k === "t") timestamp = Number(v);
      else if (k === "v1") signatures.push(v);
    }
  } else {
    signatures = [signatureHeader.trim()];
  }
  if (signatures.length === 0) fail("WEBHOOK_SIGNATURE_INVALID", "no v1 signature in header");
  if (timestamp !== null) {
    if (!Number.isFinite(timestamp)) fail("WEBHOOK_SIGNATURE_INVALID", "bad signature timestamp");
    const skew = Math.abs(nowMs / 1000 - timestamp);
    if (skew > toleranceSeconds) {
      fail("WEBHOOK_TIMESTAMP_STALE", `webhook timestamp outside ${toleranceSeconds}s tolerance`, { skewSeconds: Math.round(skew) });
    }
  }
  const payload = timestamp !== null ? `${timestamp}.${body}` : body;
  const expected = createHmac("sha256", secret).update(payload).digest();
  for (const sig of signatures) {
    let given;
    try { given = Buffer.from(sig, "hex"); } catch { continue; }
    if (given.length === expected.length && timingSafeEqual(given, expected)) return true;
  }
  fail("WEBHOOK_SIGNATURE_INVALID", "webhook signature does not match");
}

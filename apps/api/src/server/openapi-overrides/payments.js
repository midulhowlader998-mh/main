/**
 * payments core-route OpenAPI schema overrides (4 operations).
 * Split out of the former single openapi-overrides.js in Wave 28
 * (auto-push per-file limit); provenance/honesty rules are in the
 * aggregator header, ../openapi-overrides.js. Merged there with
 * duplicate-key detection — a key naming a route that no longer
 * exists still fails generation loudly (SPEC_DRIFT).
 */
import {
  amountMinorField,
  currencyField,
  dateTime,
  err,
  idemHeaderParam,
  idemKeyField,
  int,
  jsonBody,
  nullableDateTime,
  nullableStr,
  obj,
  ok,
  str,
} from "./helpers.js";


// ---- payments charge / refund / webhook ----------------------------------

const paymentMismatch = {
  type: "object",
  additionalProperties: true,
  description:
    "Quarantine detail when a provider claim contradicted the record " +
    "(expected vs reported amount/currency, or a success-after-failure " +
    "reason); null when there is no mismatch. A quarantined payment " +
    "is never reported as paid.",
};

const payment = obj(
  ["id", "tenantId", "providerId", "providerChargeId", "amountMinor",
   "currency", "reference", "payerId", "metadata", "status", "redirectUrl",
   "mismatch", "lastError", "createdAt", "updatedAt", "settledAt",
   "refundedMinor", "refundableMinor", "settled"],
  {
    id: str(),
    tenantId: nullableStr(),
    providerId: str(),
    providerChargeId: nullableStr(),
    amountMinor: amountMinorField(),
    currency: currencyField,
    reference: str({ maxLength: 200 }),
    payerId: nullableStr({ description: "Forced from the session; a body payerId is ignored." }),
    metadata: { type: "object", additionalProperties: true },
    status: {
      type: "string",
      enum: ["pending", "requires_action", "pending_verification", "succeeded",
        "partially_refunded", "refunded", "failed", "provider_error", "quarantined"],
      description:
        "\"succeeded\" only after settlement on an exact amount+currency " +
        "echo; a bare success claim parks in \"pending_verification\".",
    },
    redirectUrl: nullableStr(),
    mismatch: { anyOf: [paymentMismatch, { type: "null" }] },
    lastError: nullableStr(),
    createdAt: dateTime(),
    updatedAt: dateTime(),
    settledAt: nullableDateTime(),
    refundedMinor: int({ minimum: 0 }),
    refundableMinor: int({ minimum: 0, description: "0 until settled." }),
    settled: { type: "boolean" },
    duplicateDelivery: {
      const: true,
      description: "Present only on an idempotent replay of the original charge.",
    },
  },
);

const paymentRefund = obj(
  ["id", "tenantId", "paymentId", "providerId", "providerRefundId",
   "amountMinor", "currency", "status", "reason", "actorId", "mismatch",
   "lastError", "createdAt", "updatedAt", "settledAt"],
  {
    id: str(),
    tenantId: nullableStr(),
    paymentId: str(),
    providerId: str(),
    providerRefundId: nullableStr(),
    amountMinor: amountMinorField(),
    currency: currencyField,
    status: {
      type: "string",
      enum: ["pending", "pending_verification", "succeeded", "failed",
        "provider_error", "quarantined"],
    },
    reason: nullableStr(),
    actorId: str({ description: "Forced from the session; a body actorId is ignored." }),
    mismatch: { anyOf: [paymentMismatch, { type: "null" }] },
    lastError: nullableStr(),
    createdAt: dateTime(),
    updatedAt: dateTime(),
    settledAt: nullableDateTime(),
    duplicateDelivery: {
      const: true,
      description: "Present only on an idempotent replay of the original refund.",
    },
  },
);

const id200Field = (description) => str({
  maxLength: 200,
  description: description ?? "Non-blank id string, <= 200 chars.",
});

export const PAYMENTS_OVERRIDES = Object.freeze({
  // ---- payments (Wave 23) -------------------------------------------------
  "POST /api/v1/payments": {
    summary: "Create a charge at a registered provider (payer forced from session)",
    parameters: [idemHeaderParam],
    requestBody: jsonBody({
      type: "object",
      required: ["providerId", "amountMinor", "currency", "reference"],
      properties: {
        providerId: id200Field("Registered provider id (non-blank, <= 200 chars)."),
        amountMinor: amountMinorField(),
        currency: currencyField,
        reference: id200Field("Caller reference for the charge (non-blank, <= 200 chars)."),
        metadata: {
          type: ["object", "null"],
          additionalProperties: true,
          description:
            "Optional; absent or null becomes {}. A non-object/array " +
            "is a validation error, keys matching card/cvv/cvc/pan/" +
            "password/secret/token/pin are refused (card data never " +
            "touches this module), and the JSON form must be <= 2048 chars.",
        },
        idempotencyKey: idemKeyField,
      },
    }, "payerId and tenantId in the body are ignored: the payer is the " +
       "session account and the tenant is the session-bound tenant."),
    responses: {
      "201": ok(
        "Payment record after the provider attempt. \"succeeded\" only " +
        "when settled on an exact amount+currency echo; otherwise " +
        "pending/requires_action/pending_verification/failed/" +
        "quarantined as the proof stands. An idempotent replay " +
        "returns the original with duplicateDelivery: true.",
        payment),
      "400": err("400 VALIDATION_FAILED (providerId/reference/metadata), INVALID_AMOUNT, INVALID_CURRENCY or IDEMPOTENCY_KEY_REQUIRED."),
      "403": err("403 TENANT_CONTEXT_REQUIRED — no session-bound tenant context."),
      "409": err("409 IDEMPOTENCY_CONFLICT — key already used with a different charge payload."),
      "422": err("422 CURRENCY_NOT_SUPPORTED — the provider does not support this currency."),
      "502": err("502 PROVIDER_ERROR or PROVIDER_BAD_RESPONSE — the provider attempt failed or answered unacceptably; the payment is recorded \"provider_error\" for reconciliation, never blindly re-charged."),
      "503": err("503 PROVIDER_NOT_CONFIGURED (no such provider registered; nothing was charged), PROVIDER_DISABLED, or MODULE_DISABLED."),
    },
  },

  "POST /api/v1/payments/:id/refunds": {
    summary: "Platform: refund a settled payment (original method only)",
    parameters: [idemHeaderParam],
    requestBody: jsonBody({
      type: "object",
      required: ["amountMinor"],
      properties: {
        amountMinor: amountMinorField(
          "Positive safe integer in minor units; pending refunds " +
          "reserve against the settled amount, so concurrent partial " +
          "refunds cannot exceed what was collected."),
        reason: nullableStr({
          description: "Optional; a non-string value is stored as null. No length bound is enforced.",
        }),
        idempotencyKey: idemKeyField,
      },
    }, "actorId in the body is ignored (forced from the session). " +
       "There is no destination input: refunds go to the original payment method."),
    responses: {
      "201": ok(
        "Refund record after the provider attempt (\"succeeded\" only " +
        "on an exact amount+currency echo). An idempotent replay " +
        "returns the original with duplicateDelivery: true.",
        paymentRefund),
      "400": err("400 INVALID_AMOUNT or IDEMPOTENCY_KEY_REQUIRED."),
      "404": err("404 PAYMENT_NOT_FOUND — unknown payment."),
      "409": err("409 PAYMENT_NOT_SETTLED (only settled payments refund), REFUND_EXCEEDS_SETTLED, or IDEMPOTENCY_CONFLICT."),
      "422": err("422 REFUND_NOT_SUPPORTED — the provider has no refund capability; none is faked."),
      "502": err("502 PROVIDER_ERROR or PROVIDER_BAD_RESPONSE — outcome unknown; the refund is recorded \"provider_error\" and the reserved amount stays held."),
      "503": err("503 PROVIDER_NOT_CONFIGURED, PROVIDER_DISABLED, or MODULE_DISABLED."),
    },
  },

  "GET /api/v1/payments/:id/refunds": {
    summary: "List a payment's refunds (payer or platform reader)",
    responses: {
      "200": ok("All refunds for the payment, unpaginated.", obj(["refunds"], {
        refunds: { type: "array", items: paymentRefund },
      })),
      "404": err("404 PAYMENT_NOT_FOUND — unknown payment, or another payer's / another tenant's payment (indistinguishable)."),
    },
  },

  "POST /api/v1/payments/webhooks/:provider": {
    summary: "Provider webhook (signature-verified over the raw body; no session)",
    parameters: [{
      name: "x-signature", in: "header", required: false,
      description:
        "Default scheme: \"t=<unixSeconds>,v1=<hex HMAC-SHA256 of " +
        "\\\"<t>.<rawBody>\\\">\" (the \"signature\" header is also read). " +
        "The timestamp is mandatory and must be inside the tolerance " +
        "window (300s by default); a bare signature is rejected as " +
        "replayable. A provider adapter may verify its own scheme instead.",
      schema: { type: "string" },
    }],
    requestBody: jsonBody({
      type: "object",
      additionalProperties: true,
      properties: {
        eventId: id200Field("Provider event id; redelivery of the same event dedupes."),
        type: {
          type: "string",
          enum: ["payment.succeeded", "payment.failed", "refund.succeeded", "refund.failed"],
        },
        amountMinor: amountMinorField(
          "Mandatory on every money-moving event: settlement needs an " +
          "exact amount to match, so an amount-less event is rejected."),
        currency: currencyField,
        paymentId: id200Field(),
        providerChargeId: id200Field(),
        refundId: id200Field(),
        providerRefundId: id200Field(),
      },
    }, "The body is the provider's raw payload, verified by signature " +
       "over the exact bytes before anything in it is trusted. The " +
       "fields shown are the default parser's normalised event: a " +
       "payment event needs paymentId or providerChargeId, a refund " +
       "event refundId or providerRefundId. A provider adapter with " +
       "its own parser may accept its native payload shape instead, " +
       "so no field is marked required here."),
    responses: {
      "200": ok(
        "Event processed (or deduplicated). accepted is false when " +
        "the outcome quarantined the claim (amount mismatch or " +
        "contradiction) — the event is recorded, nothing settled.",
        obj(["accepted", "duplicate", "outcome", "eventId", "paymentId", "refundId"], {
          accepted: { type: "boolean" },
          duplicate: { type: "boolean", description: "True on redelivery of the same event id + body; the original outcome is returned." },
          outcome: {
            type: "string",
            enum: ["settled", "pending_verification", "quarantined_amount_mismatch",
              "quarantined_contradiction", "duplicate_settlement", "failed_recorded",
              "ignored_out_of_order", "refund_settled", "duplicate_refund_settlement",
              "refund_failed_recorded", "pending"],
          },
          eventId: str(),
          paymentId: str(),
          refundId: nullableStr(),
          paymentStatus: nullableStr({
            description: "Present on a fresh event; absent on a duplicate redelivery.",
          }),
          refundStatus: nullableStr({
            description: "Present on a fresh event (null for payment events); absent on a duplicate redelivery.",
          }),
        })),
      "400": err("400 WEBHOOK_BAD_PAYLOAD (empty/unparseable body, unknown type, missing amount or target), WEBHOOK_SIGNATURE_INVALID, WEBHOOK_TIMESTAMP_STALE, VALIDATION_FAILED, INVALID_AMOUNT or INVALID_CURRENCY."),
      "404": err("404 WEBHOOK_UNKNOWN_PAYMENT or WEBHOOK_UNKNOWN_REFUND — not acked, so the provider retries; the event is not recorded."),
      "409": err("409 WEBHOOK_EVENT_CONFLICT — same event id redelivered with a different body."),
      "503": err("503 PROVIDER_NOT_CONFIGURED (unknown provider), WEBHOOK_NOT_CONFIGURED (no secret/verifier — unverifiable events are rejected), or MODULE_DISABLED."),
    },
  },

});

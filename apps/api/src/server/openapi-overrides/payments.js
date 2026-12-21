/**
 * payments OpenAPI schema overrides (12 operations — every payments route;
 * Wave 30 completed the remaining 5).
 * Split out of the former single openapi-overrides.js in Wave 28
 * (auto-push per-file limit); provenance/honesty rules are in the
 * aggregator header, ../openapi-overrides.js. Merged there with
 * duplicate-key detection — a key naming a route that no longer
 * exists still fails generation loudly (SPEC_DRIFT).
 */
import {
  amountMinorField,
  arr,
  bool,
  countMap,
  currencyField,
  dateTime,
  enumOf,
  err,
  idemHeaderParam,
  idemKeyField,
  int,
  jsonBody,
  noBody,
  nullableDateTime,
  nullableStr,
  obj,
  ok,
  queryParam,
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


// ---- Wave 30: providers / summary / list / get / reconcile --------------
// Read from modules/payments routes.js (visiblePayment, list filter)
// + service.js (getProvider/listProviders, summary, listPayments,
// reconcilePayment) + errors status map, and money-wiring.js (no
// provider registered by default — providers list is honestly empty
// and charges answer 503 PROVIDER_NOT_CONFIGURED).

const paymentProvider = obj(
  ["id", "enabled", "currencies", "webhookConfigured", "capabilities"],
  {
    id: str(),
    enabled: bool({ description: "Disabled providers refuse new charges/refunds; in-flight webhooks still settle." }),
    currencies: arr(currencyField, { description: "Empty means no currency restriction declared." }),
    webhookConfigured: bool({ description: "A webhook secret or custom verifier exists; the secret itself is never returned." }),
    capabilities: obj(
      ["refund", "reconcile", "customWebhookVerify", "customWebhookParse"],
      { refund: bool(), reconcile: bool(), customWebhookVerify: bool(), customWebhookParse: bool() },
    ),
  },
);


// ---- steps 111-115 payment attempt shape ----
const paymentAttempt = obj(
  ["id", "invoiceId", "providerId", "amountMinor", "currency",
   "status", "redirectUrl", "providerSessionId", "mismatchCategory",
   "lastErrorCategory", "createdAt", "expiresAt", "verifiedAt",
   "attemptExpired"],
  {
    id: str(), invoiceId: str(), providerId: str(),
    amountMinor: amountMinorField(
      "From the server invoice record, never the checkout body."),
    currency: currencyField,
    status: enumOf(["awaiting_provider", "awaiting_verification",
      "pending_verification", "settlement_pending", "verified_paid",
      "failed", "cancelled", "expired", "provider_error",
      "quarantined"]),
    redirectUrl: nullableStr(),
    providerSessionId: nullableStr(),
    mismatchCategory: nullableStr(),
    lastErrorCategory: nullableStr(),
    createdAt: dateTime(), expiresAt: dateTime(),
    verifiedAt: nullableDateTime(),
    attemptExpired: bool(),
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

  // ---- Wave 30 payments completion (5) ----
  "GET /api/v1/payments/providers": {
    summary: "List configured payment providers (secrets never returned)",
    responses: {
      "200": ok("Registered providers with capabilities. Empty by default: no provider adapter/merchant account is wired, so charges honestly answer 503 PROVIDER_NOT_CONFIGURED.",
        obj(["providers"], { providers: arr(paymentProvider) })),
    },
  },

  "GET /api/v1/payments/summary": {
    summary: "Platform: recorded-settlements summary (per currency, never summed across)",
    responses: {
      "200": ok("Totals from recorded settlements and succeeded refunds only — no provider-reported or estimated figures.",
        obj(["source", "providers", "paymentsByStatus", "byCurrency", "webhookEvents"], {
          source: { const: "recorded_settlements_only" },
          providers: arr(paymentProvider),
          paymentsByStatus: countMap("Payment count per status; statuses with no payments are absent."),
          byCurrency: {
            type: "object",
            additionalProperties: obj(["settledMinor", "refundedMinor", "settlements"], {
              settledMinor: int({ minimum: 0 }),
              refundedMinor: int({ minimum: 0 }),
              settlements: int({ minimum: 0 }),
            }),
            description: "Keyed by currency code; only currencies with a settlement or succeeded refund appear.",
          },
          webhookEvents: int({ minimum: 0, description: "Recorded webhook events (deduplicated deliveries included as records)." }),
        })),
    },
  },

  "GET /api/v1/payments": {
    summary: "List payments (own; platform readers see all), unpaginated",
    parameters: [
      queryParam("status", { type: "string" },
        "Exact status filter. An empty value means no filter; an unknown status yields an empty list, not an error."),
      queryParam("providerId", { type: "string" },
        "Exact provider filter; empty means no filter."),
    ],
    responses: {
      "200": ok("Payments visible to the caller: own payments in the bound tenant, or all payments for platform.payment.read/operate holders.",
        obj(["payments"], { payments: arr(payment) })),
    },
  },

  "GET /api/v1/payments/:id": {
    summary: "Get one payment (payer or platform reader)",
    responses: {
      "200": ok("The payment with refunded/refundable totals and settled flag.", payment),
      "404": err("404 PAYMENT_NOT_FOUND — unknown payment, or another payer's / another tenant's payment (indistinguishable)."),
    },
  },

  "POST /api/v1/payments/:id/reconcile": {
    summary: "Platform: reconcile a payment against the provider (getCharge)",
    requestBody: noBody("No body fields and no idempotency key are read."),
    responses: {
      "200": ok("Payment after applying the provider's answer, with outcome; an already-settled payment returns as-is with duplicateDelivery: true instead. Settlement still needs an exact amount+currency echo — a bare success parks in pending_verification.",
        obj([...payment.required], {
          ...payment.properties,
          outcome: enumOf([
            "settled", "pending_verification", "quarantined_amount_mismatch",
            "quarantined_contradiction", "duplicate_settlement",
            "failed_recorded", "ignored_out_of_order", "pending",
            "requires_action",
          ], { description: "Present on a fresh reconcile; absent on the already-settled replay." }),
        })),
      "400": err("400 VALIDATION_FAILED — payment has no providerChargeId to reconcile."),
      "404": err("404 PAYMENT_NOT_FOUND — unknown payment."),
      "422": err("422 RECONCILE_NOT_SUPPORTED — the provider has no getCharge; settlement can only arrive by webhook."),
      "502": err("502 PROVIDER_BAD_RESPONSE — provider answered unacceptably or for a different charge id."),
      "503": err("503 PROVIDER_NOT_CONFIGURED (provider no longer registered) or MODULE_DISABLED."),
    },
  },


  // ---- steps 111-115 payment adapter ----
  "POST /api/v1/payments/checkout": {
    summary: "Payer: start a provider checkout for a server invoice",
    parameters: [idemHeaderParam],
    requestBody: jsonBody({
      type: "object",
      required: ["invoiceId", "providerId", "idempotencyKey"],
      properties: {
        invoiceId: str({ description: "Existing billing invoice; amount/currency/payer come from that server record, never the body." }),
        providerId: str(),
        idempotencyKey: idemKeyField,
        returnUrl: str({ description: "https URL on an allowlisted app origin only." }),
      },
    }, "Card/secret fields are rejected 400, never dropped. No licensed merchant is registered, so this currently answers 503 PROVIDER_NOT_CONFIGURED and creates no attempt."),
    responses: {
      "201": ok("Attempt awaiting provider verification; a checkout success claim is not paid proof.",
        obj(["attempt", "deduplicated"], {
          attempt: paymentAttempt, deduplicated: bool(),
        })),
      "400": err("400 CARD_DATA_FORBIDDEN, SECRET_DATA_FORBIDDEN, VALIDATION_FAILED or RETURN_URL_NOT_ALLOWED."),
      "403": err("403 FORBIDDEN — payer roles only (tenant owner/buyer)."),
      "404": err("404 INVOICE_NOT_FOUND — unknown, other-tenant or another payer's invoice."),
      "409": err("409 INVOICE_ALREADY_PAID, INVOICE_NOT_PAYABLE, ACTIVE_ATTEMPT_EXISTS or IDEMPOTENCY_CONFLICT."),
      "503": err("503 PROVIDER_NOT_CONFIGURED — no licensed merchant registered; no attempt created."),
    },
  },

  "POST /api/v1/payments/verify": {
    summary: "Payer: server-to-server verify a checkout attempt",
    requestBody: jsonBody({
      type: "object",
      required: ["attemptId"],
      properties: { attemptId: str() },
    }, "Settles only on an exact provider echo (amount/currency/reference/session); settlement ports unbound park at settlement_pending, never verified_paid."),
    responses: {
      "200": ok("Attempt after verification.", obj(["attempt", "deduplicated"], {
        attempt: paymentAttempt, deduplicated: bool(),
      })),
      "403": err("403 FORBIDDEN — payer roles only."),
      "404": err("404 ATTEMPT_NOT_FOUND — unknown or another payer's attempt."),
      "502": err("502 PROVIDER_UNAVAILABLE/PROVIDER_BAD_RESPONSE — state stays honest and retryable."),
      "503": err("503 SETTLEMENT_PENDING — verified but ledger/invoice settlement ports are unbound."),
    },
  },

  "GET /api/v1/payments/attempts/:id": {
    summary: "Get one checkout attempt (payer or platform reader)",
    responses: {
      "200": ok("The attempt.", paymentAttempt),
      "403": err("403 FORBIDDEN — payer or platform_admin only."),
      "404": err("404 ATTEMPT_NOT_FOUND — unknown or another payer's attempt."),
    },
  },

  // ---- steps 116-120 webhook verification + 126-130 payouts ----
  "POST /api/v1/webhooks/payments/:provider": {
    summary: "Provider webhook receiver (raw body, HMAC signature)",
    requestBody: {
      required: true,
      description: "Exact raw bytes; signature header x-webhook-signature: t=<unixSeconds>,v1=<hex hmac-sha256 of t.rawBody>. Parsed only after verification. No merchant provider is registered, so unknown providers answer 404 PROVIDER_NOT_CONFIGURED and nothing is applied.",
      content: { "application/json": { schema: { type: "string" } } },
    },
    responses: {
      "200": ok("Applied, duplicate or ignored event.", { type: "object", additionalProperties: true }),
      "202": ok("Held (incomplete/unmatched) or quarantined event stored for admin reprocess; nothing settled.", { type: "object", additionalProperties: true }),
      "400": err("400 SIGNATURE_INVALID, TIMESTAMP_STALE or MALFORMED_BODY — rejection recorded, never applied."),
      "404": err("404 PROVIDER_NOT_CONFIGURED — no such registered provider."),
      "409": err("409 EVENT_CONFLICT — same event id, different verified body."),
      "413": err("413 PAYLOAD_TOO_LARGE — raw body over 256KiB."),
      "429": err("429 RATE_LIMITED."),
      "502": err("502 SETTLEMENT_PENDING — verified but ledger/invoice settlement ports unbound."),
      "503": err("503 PROVIDER_DISABLED."),
    },
  },
  "GET /api/v1/admin/webhooks/events": {
    summary: "Platform: list webhook events (no raw body or secret)",
    responses: {
      "200": ok("Events, total, cursor and admin screen model.", { type: "object", additionalProperties: true }),
      "403": err("403 PERMISSION_DENIED — platform.payment.read required."),
    },
  },
  "GET /api/v1/admin/webhooks/events/:id": {
    summary: "Platform: one webhook event detail",
    responses: {
      "200": ok("Event and screen model.", { type: "object", additionalProperties: true }),
      "404": err("404 EVENT_NOT_FOUND."),
    },
  },
  "POST /api/v1/admin/webhooks/events/:id/reprocess": {
    summary: "Platform: reprocess a held/quarantined/rejected event",
    requestBody: jsonBody({ type: "object", properties: {} }),
    responses: {
      "200": ok("Reprocessed outcome.", { type: "object", additionalProperties: true }),
      "202": ok("Still held/quarantined; nothing settled.", { type: "object", additionalProperties: true }),
      "404": err("404 EVENT_NOT_FOUND."),
      "502": err("502 SETTLEMENT_PENDING — settlement ports unbound."),
    },
  },

  "GET /api/v1/payouts/balance": {
    summary: "Creator: payout balance (ledger-derived)",
    responses: {
      "200": ok("Payout state (success only when paid; blocked/pending states are honest).", { type: "object", additionalProperties: true }),
      "201": ok("Created payout request/batch.", { type: "object", additionalProperties: true }),
      "400": err("400 VALIDATION_FAILED, IDEMPOTENCY_KEY_REQUIRED or SENSITIVE_DATA_FORBIDDEN."),
      "403": err("403 FORBIDDEN, STEP_UP_REQUIRED or APPROVER_CANNOT_DISPATCH."),
      "404": err("404 PAYOUT_NOT_FOUND/BATCH_NOT_FOUND — unknown, another tenant's, or no earnings account bound."),
      "409": err("409 INVALID_STATE, SAME_APPROVER, INSUFFICIENT_AFTER_REFUND or LEDGER_MISMATCH."),
      "422": err("422 INSUFFICIENT_BALANCE or DESTINATION_NOT_VERIFIED."),
      "503": err("503 PROVIDER_NOT_CONFIGURED — no licensed payout provider; request stays blocked, never paid."),
    },
  },

  "POST /api/v1/payouts/requests": {
    summary: "Creator: request a payout (reservation hold)",
    requestBody: jsonBody({ type: "object", properties: {} }, "Raw bank/card/secret fields are rejected. Ledger/destination ports are unbound and no licensed provider is registered: balance/request answer 404 PAYOUT_NOT_FOUND and dispatch can never mark paid."),
    responses: {
      "200": ok("Payout state (success only when paid; blocked/pending states are honest).", { type: "object", additionalProperties: true }),
      "201": ok("Created payout request/batch.", { type: "object", additionalProperties: true }),
      "400": err("400 VALIDATION_FAILED, IDEMPOTENCY_KEY_REQUIRED or SENSITIVE_DATA_FORBIDDEN."),
      "403": err("403 FORBIDDEN, STEP_UP_REQUIRED or APPROVER_CANNOT_DISPATCH."),
      "404": err("404 PAYOUT_NOT_FOUND/BATCH_NOT_FOUND — unknown, another tenant's, or no earnings account bound."),
      "409": err("409 INVALID_STATE, SAME_APPROVER, INSUFFICIENT_AFTER_REFUND or LEDGER_MISMATCH."),
      "422": err("422 INSUFFICIENT_BALANCE or DESTINATION_NOT_VERIFIED."),
      "503": err("503 PROVIDER_NOT_CONFIGURED — no licensed payout provider; request stays blocked, never paid."),
    },
  },

  "GET /api/v1/payouts/requests": {
    summary: "Creator: own payout requests",
    responses: {
      "200": ok("Payout state (success only when paid; blocked/pending states are honest).", { type: "object", additionalProperties: true }),
      "201": ok("Created payout request/batch.", { type: "object", additionalProperties: true }),
      "400": err("400 VALIDATION_FAILED, IDEMPOTENCY_KEY_REQUIRED or SENSITIVE_DATA_FORBIDDEN."),
      "403": err("403 FORBIDDEN, STEP_UP_REQUIRED or APPROVER_CANNOT_DISPATCH."),
      "404": err("404 PAYOUT_NOT_FOUND/BATCH_NOT_FOUND — unknown, another tenant's, or no earnings account bound."),
      "409": err("409 INVALID_STATE, SAME_APPROVER, INSUFFICIENT_AFTER_REFUND or LEDGER_MISMATCH."),
      "422": err("422 INSUFFICIENT_BALANCE or DESTINATION_NOT_VERIFIED."),
      "503": err("503 PROVIDER_NOT_CONFIGURED — no licensed payout provider; request stays blocked, never paid."),
    },
  },

  "GET /api/v1/payouts/requests/:id": {
    summary: "Get one payout request (owner or platform operator)",
    responses: {
      "200": ok("Payout state (success only when paid; blocked/pending states are honest).", { type: "object", additionalProperties: true }),
      "201": ok("Created payout request/batch.", { type: "object", additionalProperties: true }),
      "400": err("400 VALIDATION_FAILED, IDEMPOTENCY_KEY_REQUIRED or SENSITIVE_DATA_FORBIDDEN."),
      "403": err("403 FORBIDDEN, STEP_UP_REQUIRED or APPROVER_CANNOT_DISPATCH."),
      "404": err("404 PAYOUT_NOT_FOUND/BATCH_NOT_FOUND — unknown, another tenant's, or no earnings account bound."),
      "409": err("409 INVALID_STATE, SAME_APPROVER, INSUFFICIENT_AFTER_REFUND or LEDGER_MISMATCH."),
      "422": err("422 INSUFFICIENT_BALANCE or DESTINATION_NOT_VERIFIED."),
      "503": err("503 PROVIDER_NOT_CONFIGURED — no licensed payout provider; request stays blocked, never paid."),
    },
  },

  "POST /api/v1/payouts/requests/:id/cancel": {
    summary: "Creator: cancel own payout request (hold released)",
    requestBody: jsonBody({ type: "object", properties: {} }, "Raw bank/card/secret fields are rejected. Ledger/destination ports are unbound and no licensed provider is registered: balance/request answer 404 PAYOUT_NOT_FOUND and dispatch can never mark paid."),
    responses: {
      "200": ok("Payout state (success only when paid; blocked/pending states are honest).", { type: "object", additionalProperties: true }),
      "201": ok("Created payout request/batch.", { type: "object", additionalProperties: true }),
      "400": err("400 VALIDATION_FAILED, IDEMPOTENCY_KEY_REQUIRED or SENSITIVE_DATA_FORBIDDEN."),
      "403": err("403 FORBIDDEN, STEP_UP_REQUIRED or APPROVER_CANNOT_DISPATCH."),
      "404": err("404 PAYOUT_NOT_FOUND/BATCH_NOT_FOUND — unknown, another tenant's, or no earnings account bound."),
      "409": err("409 INVALID_STATE, SAME_APPROVER, INSUFFICIENT_AFTER_REFUND or LEDGER_MISMATCH."),
      "422": err("422 INSUFFICIENT_BALANCE or DESTINATION_NOT_VERIFIED."),
      "503": err("503 PROVIDER_NOT_CONFIGURED — no licensed payout provider; request stays blocked, never paid."),
    },
  },

  "GET /api/v1/admin/payouts/requests": {
    summary: "Platform: payout approval queue",
    responses: {
      "200": ok("Payout state (success only when paid; blocked/pending states are honest).", { type: "object", additionalProperties: true }),
      "201": ok("Created payout request/batch.", { type: "object", additionalProperties: true }),
      "400": err("400 VALIDATION_FAILED, IDEMPOTENCY_KEY_REQUIRED or SENSITIVE_DATA_FORBIDDEN."),
      "403": err("403 FORBIDDEN, STEP_UP_REQUIRED or APPROVER_CANNOT_DISPATCH."),
      "404": err("404 PAYOUT_NOT_FOUND/BATCH_NOT_FOUND — unknown, another tenant's, or no earnings account bound."),
      "409": err("409 INVALID_STATE, SAME_APPROVER, INSUFFICIENT_AFTER_REFUND or LEDGER_MISMATCH."),
      "422": err("422 INSUFFICIENT_BALANCE or DESTINATION_NOT_VERIFIED."),
      "503": err("503 PROVIDER_NOT_CONFIGURED — no licensed payout provider; request stays blocked, never paid."),
    },
  },

  "POST /api/v1/admin/payouts/:id/approve": {
    summary: "Platform: approve a payout (not the creator; step-up)",
    requestBody: jsonBody({ type: "object", properties: {} }, "Raw bank/card/secret fields are rejected. Ledger/destination ports are unbound and no licensed provider is registered: balance/request answer 404 PAYOUT_NOT_FOUND and dispatch can never mark paid."),
    responses: {
      "200": ok("Payout state (success only when paid; blocked/pending states are honest).", { type: "object", additionalProperties: true }),
      "201": ok("Created payout request/batch.", { type: "object", additionalProperties: true }),
      "400": err("400 VALIDATION_FAILED, IDEMPOTENCY_KEY_REQUIRED or SENSITIVE_DATA_FORBIDDEN."),
      "403": err("403 FORBIDDEN, STEP_UP_REQUIRED or APPROVER_CANNOT_DISPATCH."),
      "404": err("404 PAYOUT_NOT_FOUND/BATCH_NOT_FOUND — unknown, another tenant's, or no earnings account bound."),
      "409": err("409 INVALID_STATE, SAME_APPROVER, INSUFFICIENT_AFTER_REFUND or LEDGER_MISMATCH."),
      "422": err("422 INSUFFICIENT_BALANCE or DESTINATION_NOT_VERIFIED."),
      "503": err("503 PROVIDER_NOT_CONFIGURED — no licensed payout provider; request stays blocked, never paid."),
    },
  },

  "POST /api/v1/admin/payouts/:id/reject": {
    summary: "Platform: reject a payout (hold released)",
    requestBody: jsonBody({ type: "object", properties: {} }, "Raw bank/card/secret fields are rejected. Ledger/destination ports are unbound and no licensed provider is registered: balance/request answer 404 PAYOUT_NOT_FOUND and dispatch can never mark paid."),
    responses: {
      "200": ok("Payout state (success only when paid; blocked/pending states are honest).", { type: "object", additionalProperties: true }),
      "201": ok("Created payout request/batch.", { type: "object", additionalProperties: true }),
      "400": err("400 VALIDATION_FAILED, IDEMPOTENCY_KEY_REQUIRED or SENSITIVE_DATA_FORBIDDEN."),
      "403": err("403 FORBIDDEN, STEP_UP_REQUIRED or APPROVER_CANNOT_DISPATCH."),
      "404": err("404 PAYOUT_NOT_FOUND/BATCH_NOT_FOUND — unknown, another tenant's, or no earnings account bound."),
      "409": err("409 INVALID_STATE, SAME_APPROVER, INSUFFICIENT_AFTER_REFUND or LEDGER_MISMATCH."),
      "422": err("422 INSUFFICIENT_BALANCE or DESTINATION_NOT_VERIFIED."),
      "503": err("503 PROVIDER_NOT_CONFIGURED — no licensed payout provider; request stays blocked, never paid."),
    },
  },

  "POST /api/v1/admin/payouts/:id/dispatch": {
    summary: "Platform: dispatch an approved payout (not the approver)",
    requestBody: jsonBody({ type: "object", properties: {} }, "Raw bank/card/secret fields are rejected. Ledger/destination ports are unbound and no licensed provider is registered: balance/request answer 404 PAYOUT_NOT_FOUND and dispatch can never mark paid."),
    responses: {
      "200": ok("Payout state (success only when paid; blocked/pending states are honest).", { type: "object", additionalProperties: true }),
      "201": ok("Created payout request/batch.", { type: "object", additionalProperties: true }),
      "400": err("400 VALIDATION_FAILED, IDEMPOTENCY_KEY_REQUIRED or SENSITIVE_DATA_FORBIDDEN."),
      "403": err("403 FORBIDDEN, STEP_UP_REQUIRED or APPROVER_CANNOT_DISPATCH."),
      "404": err("404 PAYOUT_NOT_FOUND/BATCH_NOT_FOUND — unknown, another tenant's, or no earnings account bound."),
      "409": err("409 INVALID_STATE, SAME_APPROVER, INSUFFICIENT_AFTER_REFUND or LEDGER_MISMATCH."),
      "422": err("422 INSUFFICIENT_BALANCE or DESTINATION_NOT_VERIFIED."),
      "503": err("503 PROVIDER_NOT_CONFIGURED — no licensed payout provider; request stays blocked, never paid."),
    },
  },

  "POST /api/v1/admin/payouts/:id/reconcile": {
    summary: "Platform: reconcile a payout with the provider",
    requestBody: jsonBody({ type: "object", properties: {} }, "Raw bank/card/secret fields are rejected. Ledger/destination ports are unbound and no licensed provider is registered: balance/request answer 404 PAYOUT_NOT_FOUND and dispatch can never mark paid."),
    responses: {
      "200": ok("Payout state (success only when paid; blocked/pending states are honest).", { type: "object", additionalProperties: true }),
      "201": ok("Created payout request/batch.", { type: "object", additionalProperties: true }),
      "400": err("400 VALIDATION_FAILED, IDEMPOTENCY_KEY_REQUIRED or SENSITIVE_DATA_FORBIDDEN."),
      "403": err("403 FORBIDDEN, STEP_UP_REQUIRED or APPROVER_CANNOT_DISPATCH."),
      "404": err("404 PAYOUT_NOT_FOUND/BATCH_NOT_FOUND — unknown, another tenant's, or no earnings account bound."),
      "409": err("409 INVALID_STATE, SAME_APPROVER, INSUFFICIENT_AFTER_REFUND or LEDGER_MISMATCH."),
      "422": err("422 INSUFFICIENT_BALANCE or DESTINATION_NOT_VERIFIED."),
      "503": err("503 PROVIDER_NOT_CONFIGURED — no licensed payout provider; request stays blocked, never paid."),
    },
  },

  "POST /api/v1/admin/payout-batches": {
    summary: "Platform: batch approved payouts",
    requestBody: jsonBody({ type: "object", properties: {} }, "Raw bank/card/secret fields are rejected. Ledger/destination ports are unbound and no licensed provider is registered: balance/request answer 404 PAYOUT_NOT_FOUND and dispatch can never mark paid."),
    responses: {
      "200": ok("Payout state (success only when paid; blocked/pending states are honest).", { type: "object", additionalProperties: true }),
      "201": ok("Created payout request/batch.", { type: "object", additionalProperties: true }),
      "400": err("400 VALIDATION_FAILED, IDEMPOTENCY_KEY_REQUIRED or SENSITIVE_DATA_FORBIDDEN."),
      "403": err("403 FORBIDDEN, STEP_UP_REQUIRED or APPROVER_CANNOT_DISPATCH."),
      "404": err("404 PAYOUT_NOT_FOUND/BATCH_NOT_FOUND — unknown, another tenant's, or no earnings account bound."),
      "409": err("409 INVALID_STATE, SAME_APPROVER, INSUFFICIENT_AFTER_REFUND or LEDGER_MISMATCH."),
      "422": err("422 INSUFFICIENT_BALANCE or DESTINATION_NOT_VERIFIED."),
      "503": err("503 PROVIDER_NOT_CONFIGURED — no licensed payout provider; request stays blocked, never paid."),
    },
  },

  "GET /api/v1/admin/payout-batches/:id": {
    summary: "Platform: one payout batch",
    responses: {
      "200": ok("Payout state (success only when paid; blocked/pending states are honest).", { type: "object", additionalProperties: true }),
      "201": ok("Created payout request/batch.", { type: "object", additionalProperties: true }),
      "400": err("400 VALIDATION_FAILED, IDEMPOTENCY_KEY_REQUIRED or SENSITIVE_DATA_FORBIDDEN."),
      "403": err("403 FORBIDDEN, STEP_UP_REQUIRED or APPROVER_CANNOT_DISPATCH."),
      "404": err("404 PAYOUT_NOT_FOUND/BATCH_NOT_FOUND — unknown, another tenant's, or no earnings account bound."),
      "409": err("409 INVALID_STATE, SAME_APPROVER, INSUFFICIENT_AFTER_REFUND or LEDGER_MISMATCH."),
      "422": err("422 INSUFFICIENT_BALANCE or DESTINATION_NOT_VERIFIED."),
      "503": err("503 PROVIDER_NOT_CONFIGURED — no licensed payout provider; request stays blocked, never paid."),
    },
  },

  "POST /api/v1/admin/payout-batches/:id/dispatch": {
    summary: "Platform: dispatch a payout batch",
    requestBody: jsonBody({ type: "object", properties: {} }, "Raw bank/card/secret fields are rejected. Ledger/destination ports are unbound and no licensed provider is registered: balance/request answer 404 PAYOUT_NOT_FOUND and dispatch can never mark paid."),
    responses: {
      "200": ok("Payout state (success only when paid; blocked/pending states are honest).", { type: "object", additionalProperties: true }),
      "201": ok("Created payout request/batch.", { type: "object", additionalProperties: true }),
      "400": err("400 VALIDATION_FAILED, IDEMPOTENCY_KEY_REQUIRED or SENSITIVE_DATA_FORBIDDEN."),
      "403": err("403 FORBIDDEN, STEP_UP_REQUIRED or APPROVER_CANNOT_DISPATCH."),
      "404": err("404 PAYOUT_NOT_FOUND/BATCH_NOT_FOUND — unknown, another tenant's, or no earnings account bound."),
      "409": err("409 INVALID_STATE, SAME_APPROVER, INSUFFICIENT_AFTER_REFUND or LEDGER_MISMATCH."),
      "422": err("422 INSUFFICIENT_BALANCE or DESTINATION_NOT_VERIFIED."),
      "503": err("503 PROVIDER_NOT_CONFIGURED — no licensed payout provider; request stays blocked, never paid."),
    },
  },
});

/**
 * billing core-route OpenAPI schema overrides (6 operations).
 * Split out of the former single openapi-overrides.js in Wave 28
 * (auto-push per-file limit); provenance/honesty rules are in the
 * aggregator header, ../openapi-overrides.js. Merged there with
 * duplicate-key detection — a key naming a route that no longer
 * exists still fails generation loudly (SPEC_DRIFT).
 */
import {
  currencyField,
  dateTime,
  err,
  id128Field,
  idemHeaderParam,
  idemKeyField,
  int,
  jsonBody,
  nullableDateTime,
  nullableStr,
  obj,
  ok,
  queryParam,
  str,
} from "./helpers.js";


// ---- billing checkout / payment intent / subscription / invoice ----------

const billingCheckout = obj(
  ["id", "tenantId", "buyerAccountId", "priceId", "subscriptionId", "currency",
   "subtotalMinor", "taxMinor", "totalMinor", "status", "expiresAt",
   "createdAt", "updatedAt"],
  {
    id: str(),
    tenantId: str(),
    buyerAccountId: str(),
    priceId: str(),
    subscriptionId: nullableStr(),
    currency: currencyField,
    subtotalMinor: int({ minimum: 0 }),
    taxMinor: int({ minimum: 0 }),
    totalMinor: int({
      minimum: 0,
      description: "Server-computed from the price snapshot; a client-sent amount is never read.",
    }),
    status: { type: "string", enum: ["open", "completed", "expired", "cancelled"] },
    expiresAt: dateTime({ description: "Server TTL (30 minutes by default)." }),
    createdAt: dateTime(),
    updatedAt: dateTime(),
  },
);

const billingPaymentIntent = obj(
  ["id", "tenantId", "checkoutSessionId", "gatewayId", "gatewayRef",
   "amountMinor", "currency", "status", "createdAt", "updatedAt"],
  {
    id: str(),
    tenantId: str(),
    checkoutSessionId: str(),
    gatewayId: str(),
    gatewayRef: nullableStr({ description: "Gateway-side reference; null until the gateway accepts the intent." }),
    amountMinor: int({ minimum: 0, description: "The checkout's server-computed total; the client never supplies it." }),
    currency: currencyField,
    status: {
      type: "string",
      enum: ["requires_payment", "processing", "succeeded", "failed", "cancelled"],
    },
    createdAt: dateTime(),
    updatedAt: dateTime(),
    redirectUrl: str({
      description:
        "Only on the fresh gateway response when the gateway returns " +
        "one; absent on an idempotent replay.",
    }),
    clientSecret: str({
      description:
        "Only on the fresh gateway response when the gateway returns " +
        "one; absent on an idempotent replay.",
    }),
  },
);

const billingSubscription = obj(
  ["id", "tenantId", "accountId", "priceId", "status", "currentPeriodStart",
   "currentPeriodEnd", "trialEndsAt", "cancelAtPeriodEnd", "failedRenewals",
   "createdAt", "updatedAt"],
  {
    id: str(),
    tenantId: str(),
    accountId: str(),
    priceId: str(),
    status: {
      type: "string",
      enum: ["incomplete", "trialing", "active", "past_due", "cancelled", "expired"],
      description:
        "A fresh subscription is \"trialing\" only when the seller-set " +
        "price trial applies (once per account+product), else " +
        "\"incomplete\" until payment proof activates it.",
    },
    currentPeriodStart: dateTime(),
    currentPeriodEnd: dateTime(),
    trialEndsAt: nullableDateTime(),
    cancelAtPeriodEnd: { type: "boolean" },
    failedRenewals: int({ minimum: 0 }),
    createdAt: dateTime(),
    updatedAt: dateTime(),
  },
);

const billingInvoice = obj(
  ["id", "tenantId", "accountId", "number", "subscriptionId",
   "checkoutSessionId", "paymentIntentId", "currency", "lines",
   "subtotalMinor", "taxMinor", "totalMinor", "amountPaidMinor",
   "amountRefundedMinor", "status", "issuedAt", "voidReason",
   "replacesInvoiceId", "createdAt", "updatedAt"],
  {
    id: str(),
    tenantId: str(),
    accountId: str(),
    number: str({ pattern: "^INV-[0-9]{6}$", description: "Sequential per tenant, e.g. INV-000001." }),
    subscriptionId: nullableStr(),
    checkoutSessionId: nullableStr(),
    paymentIntentId: nullableStr(),
    currency: currencyField,
    lines: {
      type: "array",
      items: obj(["description", "amountMinor"], {
        description: str(),
        amountMinor: int({ minimum: 0 }),
      }),
    },
    subtotalMinor: int({ minimum: 0 }),
    taxMinor: int({ minimum: 0 }),
    totalMinor: int({ minimum: 0 }),
    amountPaidMinor: int({ minimum: 0 }),
    amountRefundedMinor: int({ minimum: 0 }),
    status: { type: "string", enum: ["draft", "open", "paid", "void", "uncollectible"] },
    issuedAt: dateTime(),
    voidReason: nullableStr(),
    replacesInvoiceId: nullableStr(),
    createdAt: dateTime(),
    updatedAt: dateTime(),
  },
);

export const BILLING_OVERRIDES = Object.freeze({
  // ---- billing (Wave 23) --------------------------------------------------
  "POST /api/v1/billing/checkout-sessions": {
    summary: "Create a checkout session at the server-computed price total",
    parameters: [idemHeaderParam],
    requestBody: jsonBody({
      type: "object",
      required: ["priceId"],
      properties: {
        priceId: str({
          description:
            "Active price in this tenant. A missing/non-string value " +
            "is treated as \"\" and answers 404 PRICE_NOT_FOUND.",
        }),
        subscriptionId: str({
          description:
            "Optional subscription this checkout pays for; an empty or " +
            "non-string value means none. It must be the buyer's own " +
            "subscription on the same price.",
        }),
        idempotencyKey: idemKeyField,
      },
    }, "The total is computed server-side from the price (tax included " +
       "per the price); any client-sent amount is ignored."),
    responses: {
      "201": ok("Open checkout session (an idempotent replay returns it in its current state).", billingCheckout),
      "400": err("400 IDEMPOTENCY_KEY_REQUIRED."),
      "404": err("404 PRICE_NOT_FOUND — unknown, other-tenant or inactive price."),
      "409": err("409 CHECKOUT_INVALID (subscription unknown/not the buyer's, or subscription price mismatch) or IDEMPOTENCY_CONFLICT."),
      "503": err("503 BILLING_DISABLED — billing kill-switch is off."),
    },
  },

  "POST /api/v1/billing/payment-intents": {
    summary: "Create a gateway payment intent for a checkout's total",
    parameters: [idemHeaderParam],
    requestBody: jsonBody({
      type: "object",
      required: ["checkoutSessionId", "gatewayId"],
      properties: {
        checkoutSessionId: str({
          description:
            "The buyer's own open checkout. A missing/non-string value " +
            "is treated as \"\" and answers 409 CHECKOUT_INVALID.",
        }),
        gatewayId: id128Field("Registered gateway id (non-blank, <= 128 chars)."),
        idempotencyKey: idemKeyField,
      },
    }, "The amount is the checkout total; nothing unlocks until a " +
       "signature-verified webhook proves payment of exactly that amount."),
    responses: {
      "201": ok(
        "Payment intent in \"processing\" once the gateway accepted it, " +
        "with redirectUrl/clientSecret only when the gateway returned " +
        "them on this fresh call (absent on an idempotent replay).",
        billingPaymentIntent),
      "400": err("400 VALIDATION_FAILED (gatewayId) or IDEMPOTENCY_KEY_REQUIRED."),
      "409": err("409 CHECKOUT_INVALID (checkout unknown, another buyer's, expired or not open) or IDEMPOTENCY_CONFLICT."),
      "503": err("503 GATEWAY_UNAVAILABLE — gateway not configured (no merchant account; nothing was charged), or the gateway refused creation (the intent is recorded \"failed\"), or BILLING_DISABLED."),
    },
  },

  "POST /api/v1/billing/subscriptions": {
    summary: "Subscribe to a recurring price (trial only from the seller-set price)",
    parameters: [idemHeaderParam],
    requestBody: jsonBody({
      type: "object",
      required: ["priceId"],
      properties: {
        priceId: str({
          description:
            "Active recurring (month/year) price in this tenant. A " +
            "missing/non-string value answers 404 PRICE_NOT_FOUND.",
        }),
        idempotencyKey: idemKeyField,
      },
    }, "Any trialDays in the body is ignored: trial length is the " +
       "seller-set price trial, granted at most once per account+product."),
    responses: {
      "201": ok(
        "Subscription: \"trialing\" when a trial applies, otherwise " +
        "\"incomplete\" until payment proof. An idempotent replay " +
        "returns it in its current state.",
        billingSubscription),
      "400": err("400 IDEMPOTENCY_KEY_REQUIRED."),
      "404": err("404 PRICE_NOT_FOUND — unknown, other-tenant or inactive price."),
      "409": err("409 SUBSCRIPTION_STATE_INVALID (one-time price, or an already entitled subscription for the same product) or IDEMPOTENCY_CONFLICT."),
      "503": err("503 BILLING_DISABLED — billing kill-switch is off."),
    },
  },

  "POST /api/v1/billing/subscriptions/:id/cancel": {
    summary: "Cancel a subscription (immediately or at period end)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        atPeriodEnd: {
          type: "boolean",
          description:
            "Only literal true asks for period-end cancellation, and " +
            "it is honoured only while \"active\"/\"trialing\" (benefit " +
            "continues to currentPeriodEnd); every other value, and " +
            "cancelling an \"incomplete\"/\"past_due\" subscription, " +
            "cancels immediately. Never an error.",
        },
      },
    }, "No idempotency key is read; cancelling twice is a 409, not a replay."),
    responses: {
      "200": ok("Subscription after cancellation (status \"cancelled\", or cancelAtPeriodEnd true).", billingSubscription),
      "409": err("409 SUBSCRIPTION_STATE_INVALID — unknown, other-tenant or another account's subscription (indistinguishable; not a 404), or already cancelled/expired."),
      "503": err("503 BILLING_DISABLED — billing kill-switch is off."),
    },
  },

  "GET /api/v1/billing/invoices": {
    summary: "List invoices (own; ops see the tenant's)",
    parameters: [
      queryParam("limit", { type: "string" },
        "Page size as an integer string (parseInt; trailing junk is " +
        "ignored), clamped to 1-100, default 50. A non-numeric value " +
        "yields an empty page, not an error."),
      queryParam("cursor", { type: "string" },
        "Offset cursor from a previous nextCursor (integer string). " +
        "A negative or non-numeric cursor is 400 VALIDATION_FAILED."),
    ],
    responses: {
      "200": ok("One page of invoices.", obj(["items", "nextCursor"], {
        items: { type: "array", items: billingInvoice },
        nextCursor: nullableStr({ description: "Offset for the next page; null when exhausted." }),
      })),
      "400": err("400 VALIDATION_FAILED — cursor is negative or non-numeric."),
    },
  },

  "GET /api/v1/billing/invoices/:id": {
    summary: "Get one invoice (own; ops see the tenant's)",
    responses: {
      "200": ok("The invoice.", billingInvoice),
      "400": err("400 VALIDATION_FAILED — id blank or over 128 chars."),
      "404": err("404 INVOICE_NOT_FOUND — unknown, other-tenant or another account's invoice (indistinguishable)."),
    },
  },

});

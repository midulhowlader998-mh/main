/**
 * billing OpenAPI schema overrides (19 operations — every billing route;
 * Wave 30 completed the remaining 6).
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
  currencyField,
  dateTime,
  enumOf,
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


// ---- Wave 30: prices / webhook / refunds / splits -----------------------
// Read from modules/billing routes.ts + service.ts (createPrice,
// listPrices, handleWebhook, createRefund, recordSplit/getSplit) +
// types.ts + errors.ts + money.ts, and money-wiring.js (gateways: {}
// by default — no merchant account, so webhook/refund/payment-intent
// answer honest 503 GATEWAY_UNAVAILABLE, never fake success).

const billingPrice = obj(
  ["id", "tenantId", "productRef", "currency", "amountMinor", "interval",
   "taxRateBps", "taxInclusive", "trialDays", "active", "version", "createdAt"],
  {
    id: str(), tenantId: str(), productRef: str(),
    currency: currencyField,
    amountMinor: amountMinorField(),
    interval: enumOf(["one_time", "month", "year"]),
    taxRateBps: int({ minimum: 0, maximum: 10000, description: "Basis points (10000 = 100%)." }),
    taxInclusive: bool(),
    trialDays: int({ minimum: 0, maximum: 90, description: "Seller-set trial (0 = none); buyers can never choose it." }),
    active: bool(),
    version: int({ minimum: 1, description: "Prices are immutable; a change is a new version for the same product+interval+currency." }),
    createdAt: dateTime(),
  },
);
const billingRefund = obj(
  ["id", "tenantId", "paymentIntentId", "invoiceId", "amountMinor",
   "currency", "status", "reason", "gatewayRefundRef", "failureReason",
   "createdAt", "updatedAt"],
  {
    id: str(), tenantId: str(), paymentIntentId: str(),
    invoiceId: nullableStr(),
    amountMinor: amountMinorField(),
    currency: currencyField,
    status: enumOf(["pending", "succeeded", "failed"]),
    reason: str({ maxLength: 128 }),
    gatewayRefundRef: nullableStr(),
    failureReason: nullableStr({ description: "Gateway failure message when status is failed." }),
    createdAt: dateTime(), updatedAt: dateTime(),
  },
);
const billingSplit = obj(
  ["id", "tenantId", "orderRef", "totalMinor", "currency", "parts", "createdAt"],
  {
    id: str(), tenantId: str(), orderRef: str(),
    totalMinor: amountMinorField(),
    currency: currencyField,
    parts: arr(obj(["partyId", "bps", "amountMinor"], {
      partyId: str(),
      bps: int({ minimum: 0, maximum: 10000 }),
      amountMinor: int({ minimum: 0, description: "Largest-remainder share; parts sum exactly to totalMinor." }),
    })),
    createdAt: dateTime(),
  },
);
const billingPageParams = [
  queryParam("limit", { type: "string" },
    "Page size as an integer string (parseInt; trailing junk is " +
    "ignored), clamped to 1-100, default 50. A non-numeric value " +
    "yields an empty page, not an error."),
  queryParam("cursor", { type: "string" },
    "Offset cursor from a previous nextCursor (integer string). " +
    "A negative or non-numeric cursor is 400 VALIDATION_FAILED."),
];


// ---- steps 101-105 billing plan shapes ----
const billingPlanPrice = obj(["currency", "interval", "amountMinor"], {
  currency: currencyField,
  interval: enumOf(["month", "year"]),
  amountMinor: amountMinorField(),
});
const billingPlanLimits = obj(
  ["seats", "storageBytes", "apiCallsPerMonth"], {
    seats: { type: ["integer", "null"], minimum: 0 },
    storageBytes: { type: ["integer", "null"], minimum: 0 },
    apiCallsPerMonth: { type: ["integer", "null"], minimum: 0 },
  });
const billingPlanEntitlement = obj(["key", "roles"], {
  key: str(), roles: arr(str()),
});
const billingPlan = obj(
  ["id", "nameBn", "nameEn", "status", "tenantTypes", "prices",
   "limits", "entitlements", "revision", "version", "createdAt",
   "updatedAt"],
  {
    id: str(), nameBn: str(), nameEn: str(),
    status: enumOf(["draft", "published", "inactive"]),
    tenantTypes: arr(str()),
    prices: arr(billingPlanPrice),
    limits: billingPlanLimits,
    entitlements: arr(billingPlanEntitlement),
    revision: int({ minimum: 1 }),
    version: int({ minimum: 1 }),
    createdAt: dateTime(), updatedAt: dateTime(),
  });
const billingPlanInput = {
  type: "object",
  required: ["nameBn", "nameEn", "tenantTypes", "prices", "limits",
             "entitlements"],
  properties: {
    nameBn: str(), nameEn: str(),
    tenantTypes: arr(str({ pattern: "^[a-z][a-z0-9_-]{0,39}$" })),
    prices: arr(billingPlanPrice),
    limits: billingPlanLimits,
    entitlements: arr(billingPlanEntitlement),
  },
};
const billingPlanSnapshot = {
  type: "object",
  additionalProperties: true,
  description:
    "Server snapshot of plan/price/limits/entitlements at request " +
    "time (planId, price, limits, entitlements) plus status and " +
    "timestamps; later plan edits never rewrite it.",
};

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
    summary: "List invoices, unified legacy + new module (own; owner sees tenant new-module rows)",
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
      "200": ok("One page of invoices merged from the legacy billing store and (for the tenant owner) the new invoice module; truncated:true replaces an invented cursor when both sides contribute.", obj(["items", "nextCursor"], {
        items: { type: "array", items: billingInvoice },
        nextCursor: nullableStr({ description: "Offset for the next page; null when exhausted." }),
      })),
      "400": err("400 VALIDATION_FAILED — cursor is negative or non-numeric."),
    },
  },

  "GET /api/v1/billing/invoices/:id": {
    summary: "Get one invoice, unified legacy + new module (own; ops see the tenant's)",
    responses: {
      "200": ok("The invoice.", billingInvoice),
      "400": err("400 VALIDATION_FAILED — id blank or over 128 chars."),
      "404": err("404 INVOICE_NOT_FOUND — unknown, other-tenant or another account's invoice (indistinguishable)."),
    },
  },

  // ---- Wave 30 billing completion (6) ----
  "GET /api/v1/billing/prices": {
    summary: "List active prices in this tenant",
    parameters: billingPageParams,
    responses: {
      "200": ok("One page of active prices (inactive versions are never listed over HTTP).",
        obj(["items", "nextCursor"], {
          items: arr(billingPrice),
          nextCursor: nullableStr({ description: "Offset for the next page; null when exhausted." }),
        })),
      "400": err("400 VALIDATION_FAILED — cursor is negative or non-numeric."),
    },
  },

  "POST /api/v1/billing/prices": {
    summary: "Seller: create a price (immutable; a change is a new version)",
    requestBody: jsonBody({
      type: "object",
      required: ["productRef", "currency", "amountMinor", "interval"],
      properties: {
        productRef: id128Field("What is being sold (non-blank, <= 128 chars)."),
        currency: currencyField,
        amountMinor: amountMinorField(),
        interval: enumOf(["one_time", "month", "year"]),
        taxRateBps: int({ minimum: 0, maximum: 10000, description: "Optional; a non-number value is ignored and means 0." }),
        taxInclusive: bool({ description: "Only literal true means the amount already includes tax; anything else is exclusive." }),
        trialDays: int({ minimum: 0, maximum: 90, description: "Optional seller-set trial; a non-number value means 0. A trial on a one_time price is 400 VALIDATION_FAILED." }),
      },
    }, "No idempotency key is read: each call creates a new price version."),
    responses: {
      "201": ok("Active price at its new version; open checkouts keep their snapshot.", billingPrice),
      "400": err("400 VALIDATION_FAILED (productRef/interval/taxRateBps/trialDays), INVALID_AMOUNT or INVALID_CURRENCY."),
      "403": err("403 FORBIDDEN — seller or ops grant required; buyers cannot set prices or trials."),
      "503": err("503 BILLING_DISABLED — billing kill-switch is off."),
    },
  },

  "POST /api/v1/billing/webhooks/:gateway": {
    summary: "Gateway webhook (signature-verified over the raw body; no session)",
    parameters: [{
      name: "x-webhook-signature", in: "header", required: false,
      description: "Gateway signature over the exact raw body bytes; the adapter verifies it before anything in the body is trusted. Missing/invalid is 400 WEBHOOK_SIGNATURE_INVALID (when a gateway is configured at all).",
      schema: { type: "string" },
    }],
    requestBody: jsonBody({
      type: "object",
      additionalProperties: true,
      properties: {},
    }, "The body is the gateway's raw JSON payload; its shape is the adapter's, so no field is claimed here. The verified event must carry an amount+currency exactly matching the payment intent — nothing unlocks on a bare success claim. No gateway is registered by default (no merchant account), so this answers 503 GATEWAY_UNAVAILABLE."),
    responses: {
      "200": ok("Event processed or deduplicated. payment.succeeded settles, completes the checkout, issues the paid invoice and activates the subscription; payment.failed marks the intent failed and leaves the checkout open for retry. (As implemented, a refund.succeeded event also takes the success-settle path — there is no separate refund branch.)",
        obj(["status", "paymentIntentId", "invoiceId"], {
          status: enumOf(["processed", "duplicate"]),
          paymentIntentId: nullableStr(),
          invoiceId: nullableStr({ description: "Issued invoice on a fresh success; null otherwise (incl. duplicates)." }),
        })),
      "400": err("400 WEBHOOK_SIGNATURE_INVALID — signature verification failed; event not accepted."),
      "404": err("404 PAYMENT_NOT_FOUND — verified event names no known payment intent."),
      "409": err("409 PAYMENT_AMOUNT_MISMATCH (amount/currency differs; the expected amount is never disclosed) or CHECKOUT_INVALID."),
      "503": err("503 GATEWAY_UNAVAILABLE (gateway not configured — the default; nothing was charged or unlocked) or BILLING_DISABLED."),
    },
  },

  "POST /api/v1/billing/refunds": {
    summary: "Platform: refund a succeeded payment via its gateway (original method only)",
    parameters: [idemHeaderParam],
    requestBody: jsonBody({
      type: "object",
      required: ["paymentIntentId", "amountMinor", "reason"],
      properties: {
        paymentIntentId: str({ description: "A missing/non-string value is treated as \"\" and answers 404 PAYMENT_NOT_FOUND." }),
        amountMinor: amountMinorField("Cumulative pending+succeeded refunds can never exceed the captured amount."),
        reason: id128Field("Refund reason (non-blank, <= 128 chars)."),
        idempotencyKey: idemKeyField,
      },
    }, "There is no destination input: refunds go back to the original payment method. With no gateway configured this is 503 GATEWAY_UNAVAILABLE before any refund record is created."),
    responses: {
      "201": ok("Refund record after the gateway attempt: succeeded with gatewayRefundRef, or failed with failureReason — a gateway failure is this 201, not an HTTP error. An idempotent replay returns the same refund in its current state.", billingRefund),
      "400": err("400 INVALID_AMOUNT, VALIDATION_FAILED (reason) or IDEMPOTENCY_KEY_REQUIRED."),
      "403": err("403 FORBIDDEN — platform refund grant required; a tenant admin cannot refund themselves."),
      "404": err("404 PAYMENT_NOT_FOUND — unknown or other-tenant payment intent."),
      "409": err("409 REFUND_NOT_ALLOWED (intent not succeeded, no gateway reference, or refund would exceed the captured amount) or IDEMPOTENCY_CONFLICT."),
      "503": err("503 GATEWAY_UNAVAILABLE (gateway no longer configured) or BILLING_DISABLED."),
    },
  },

  "POST /api/v1/billing/splits": {
    summary: "Seller: record a revenue split for an order (parts sum to the total)",
    parameters: [idemHeaderParam],
    requestBody: jsonBody({
      type: "object",
      required: ["orderRef", "totalMinor", "currency", "shares"],
      properties: {
        orderRef: id128Field("Order reference (non-blank, <= 128 chars). Recording the same orderRef again creates a second record; reads return the first."),
        totalMinor: amountMinorField(),
        currency: currencyField,
        shares: {
          type: "array",
          minItems: 1,
          items: obj(["partyId", "bps"], {
            partyId: id128Field("Party id (non-blank, <= 128 chars, unique in the list)."),
            bps: int({ minimum: 0, maximum: 10000, description: "Basis points; all shares must sum to exactly 10000." }),
          }),
          description: "A non-array value is treated as [] and answers 409 SPLIT_MISMATCH (no_shares).",
        },
        idempotencyKey: idemKeyField,
      },
    }, "This records the split arithmetic only; it moves no money."),
    responses: {
      "201": ok("Split record; parts are largest-remainder shares summing exactly to totalMinor. An idempotent replay returns the original record.", billingSplit),
      "400": err("400 VALIDATION_FAILED (orderRef/partyId/bps), INVALID_AMOUNT (totalMinor), INVALID_CURRENCY or IDEMPOTENCY_KEY_REQUIRED."),
      "403": err("403 FORBIDDEN — seller or ops grant required."),
      "409": err("409 SPLIT_MISMATCH (no shares, duplicate party, or bps not summing to 10000) or IDEMPOTENCY_CONFLICT."),
      "503": err("503 BILLING_DISABLED — billing kill-switch is off."),
    },
  },

  "GET /api/v1/billing/splits/:orderRef": {
    summary: "Seller: read the recorded split for an order",
    responses: {
      "200": ok("The first split recorded for this orderRef in this tenant.", billingSplit),
      "409": err("409 SPLIT_MISMATCH (split_not_found) — no split recorded for this orderRef; this lookup has no 404."),
    },
  },


  // ---- steps 101-105 billing plans + 106-110 invoice pay/pdf ----
  "GET /api/v1/billing/plans": {
    summary: "Published plans for this tenant type (admin sees all)",
    responses: {
      "200": ok("Visible plans; drafts/inactive and other tenant types are hidden from tenants.",
        obj(["plans"], { plans: arr(billingPlan) })),
      "403": err("403 PERMISSION_DENIED — membership of the bound tenant required (platform admins excepted)."),
    },
  },

  "GET /api/v1/billing/subscription": {
    summary: "Current plan subscription + pending change (tenant)",
    responses: {
      "200": ok("Subscription snapshot or null; a pending_payment change is never an active subscription.",
        obj(["subscription", "pendingChange"], {
          subscription: { anyOf: [billingPlanSnapshot, { type: "null" }] },
          pendingChange: { anyOf: [billingPlanSnapshot, { type: "null" }] },
        })),
      "403": err("403 PERMISSION_DENIED — tenant.billing.read in the bound tenant required."),
    },
  },

  "POST /api/v1/admin/billing/plans": {
    summary: "Platform admin: create a draft billing plan",
    requestBody: jsonBody(billingPlanInput,
      "Only platform.billing.plan.manage (platform_super_admin) may manage the plan catalog."),
    responses: {
      "201": ok("Draft plan (invisible to tenants until published).",
        obj(["plan"], { plan: billingPlan })),
      "403": err("403 PERMISSION_DENIED/FORBIDDEN — platform.billing.plan.manage required."),
      "409": err("409 PLAN_NAME_TAKEN — nameBn/nameEn already used."),
      "422": err("422 VALIDATION_FAILED — plan fields out of bounds."),
    },
  },

  "PATCH /api/v1/admin/billing/plans/:id": {
    summary: "Platform admin: update/publish/deactivate a plan (no delete)",
    requestBody: jsonBody({
      type: "object",
      required: ["expectedVersion"],
      properties: {
        expectedVersion: int({ minimum: 1,
          description: "Optimistic concurrency: must equal the plan version read." }),
        status: enumOf(["draft", "published", "inactive"]),
        nameBn: str(), nameEn: str(),
        tenantTypes: arr(str()),
        prices: arr(billingPlanPrice),
        limits: billingPlanLimits,
        entitlements: arr(billingPlanEntitlement),
      },
    }),
    responses: {
      "200": ok("Updated plan at its new version.", obj(["plan"], { plan: billingPlan })),
      "403": err("403 PERMISSION_DENIED/FORBIDDEN — platform.billing.plan.manage required."),
      "404": err("404 PLAN_NOT_FOUND."),
      "409": err("409 PLAN_VERSION_CONFLICT, PLAN_STATUS_INVALID or PLAN_NAME_TAKEN."),
      "422": err("422 PLAN_VERSION_REQUIRED or VALIDATION_FAILED."),
    },
  },

  "POST /api/v1/billing/subscription/change": {
    summary: "Tenant owner: request a plan change (payment-gated)",
    parameters: [idemHeaderParam],
    requestBody: jsonBody({
      type: "object",
      required: ["planId", "currency", "interval", "idempotencyKey"],
      properties: {
        planId: str(),
        currency: currencyField,
        interval: enumOf(["month", "year"]),
        idempotencyKey: str({ minLength: 8, maxLength: 128 }),
      },
    }, "Amount/limits/usage/tenantId in the body are ignored: price and limits are the server snapshot. No merchant adapter is wired, so this currently answers 503 PAYMENT_UNAVAILABLE with no state change."),
    responses: {
      "201": ok("Pending-payment change request (never active until a verified payment proof completes it host-side).",
        obj(["changeRequest", "deduplicated"], {
          changeRequest: billingPlanSnapshot, deduplicated: bool(),
        })),
      "403": err("403 FORBIDDEN — tenant owner only."),
      "404": err("404 PLAN_NOT_FOUND — unknown or draft plan."),
      "409": err("409 PLAN_INACTIVE, PLAN_UNCHANGED or IDEMPOTENCY_CONFLICT."),
      "422": err("422 PLAN_NOT_APPLICABLE, PLAN_PRICE_NOT_OFFERED, USAGE_EXCEEDS_PLAN or IDEMPOTENCY_KEY_REQUIRED."),
      "503": err("503 PAYMENT_UNAVAILABLE (no merchant adapter) or USAGE_UNVERIFIED (limit-reducing change with no real usage port)."),
    },
  },

  "POST /api/v1/billing/invoices/:id/pay": {
    summary: "Tenant owner: open checkout for an issued invoice",
    parameters: [idemHeaderParam],
    requestBody: jsonBody({
      type: "object",
      properties: {
        amountMinor: amountMinorField(
          "Optional echo; when present it must equal the server total exactly."),
        idempotencyKey: idemKeyField,
      },
    }, "Checkout only: status stays issued; paid comes only from the host-verified payment event. No gateway port is bound, so an issued invoice answers honest 503."),
    responses: {
      "200": ok("Checkout opened; invoice still issued, not paid.",
        { type: "object", additionalProperties: true }),
      "403": err("403 PERMISSION_DENIED/FORBIDDEN — tenant.billing.write and tenant owner required."),
      "404": err("404 INVOICE_NOT_FOUND — unknown, other-tenant or not yours."),
      "409": err("409 INVOICE_STATE_INVALID — invoice is not in issued state."),
      "503": err("503 DEPENDENCY_UNAVAILABLE/GATEWAY_UNAVAILABLE — no payment gateway port bound; nothing changed."),
    },
  },

  "GET /api/v1/billing/invoices/:id/pdf": {
    summary: "Invoice PDF bytes (owner/accountant/platform oversight)",
    responses: {
      "200": {
        description: "Real PDF bytes (application/pdf, attachment), never base64-wrapped JSON.",
        content: { "application/pdf": { schema: { type: "string", format: "binary" } } },
      },
      "403": err("403 FORBIDDEN — plain members have no invoice PDF power."),
      "404": err("404 INVOICE_NOT_FOUND — unknown, other-tenant or not yours."),
      "409": err("409 INVOICE_STATE_INVALID — a draft has no PDF."),
      "502": err("502 PDF_FAILED — rendering failed; invoice unchanged, retry."),
    },
  },

  // ---- steps 121-125 refunds + 131-135 tax ----
  "POST /api/v1/billing/invoices/:id/refunds": {
    summary: "Payer/owner: request a refund of a paid invoice",
    parameters: [idemHeaderParam],
    requestBody: jsonBody({
      type: "object",
      required: ["amountMinor", "reason", "idempotencyKey"],
      properties: {
        amountMinor: amountMinorField("Cumulative counting refunds can never exceed the server-recorded paid amount."),
        reason: str(), providerId: str(), idempotencyKey: idemKeyField,
        lines: { type: "array", items: { type: "object", additionalProperties: true } },
      },
    }, "Paid amount/currency/payer come from the server invoice; card/secret fields are rejected 400."),
    responses: {
      "201": ok("Refund request pending approval (never completed at request time).", { type: "object", additionalProperties: true }),
      "200": ok("Idempotent replay of the same request.", { type: "object", additionalProperties: true }),
      "400": err("400 CARD_DATA_FORBIDDEN, SECRET_DATA_FORBIDDEN, VALIDATION_FAILED or REASON_REQUIRED."),
      "403": err("403 FORBIDDEN — payer/tenant-owner roles only."),
      "404": err("404 INVOICE_NOT_FOUND — unknown, other-tenant or another payer's invoice."),
      "409": err("409 INVOICE_NOT_REFUNDABLE or IDEMPOTENCY_CONFLICT."),
      "422": err("422 REFUND_EXCEEDS_PAID."),
    },
  },
  "GET /api/v1/billing/refunds": {
    summary: "List own refund requests",
    responses: {
      "200": ok("Refunds and screen model (success only for completed).", { type: "object", additionalProperties: true }),
      "403": err("403 FORBIDDEN."),
    },
  },
  "POST /api/v1/admin/refunds/:id/approve": {
    summary: "Platform: approve a refund (self-approval needs a second admin)",
    requestBody: jsonBody({ type: "object", properties: {} },
      "No merchant adapter is registered: an approved refund parks at approved_awaiting_provider, never completed."),
    responses: {
      "200": ok("Refund after approval/dispatch attempt.", { type: "object", additionalProperties: true }),
      "403": err("403 PERMISSION_DENIED — platform.billing.refund required."),
      "404": err("404 REFUND_NOT_FOUND."),
      "409": err("409 REFUND_STATE_INVALID."),
    },
  },
  "POST /api/v1/admin/refunds/:id/reject": {
    summary: "Platform: reject a refund request (reason required)",
    requestBody: jsonBody({ type: "object", required: ["reason"],
      properties: { reason: str() } }),
    responses: {
      "200": ok("Rejected refund; ceiling released.", { type: "object", additionalProperties: true }),
      "400": err("400 REASON_REQUIRED."),
      "404": err("404 REFUND_NOT_FOUND."),
      "409": err("409 REFUND_STATE_INVALID."),
    },
  },
  "GET /api/v1/admin/tax/rules": {
    summary: "Platform: list versioned tax rules",
    responses: {
      "200": ok("Rules and cursor (honest empty until an admin writes a sourced rule).", { type: "object", additionalProperties: true }),
      "403": err("403 PERMISSION_DENIED — platform.billing.plan.manage required."),
    },
  },
  "POST /api/v1/admin/tax/rules": {
    summary: "Platform: create an immutable tax rule version (source required)",
    parameters: [idemHeaderParam],
    requestBody: jsonBody({ type: "object", additionalProperties: true },
      "sourceRef is mandatory; rules are never edited, a change is a new version. No real rate is seeded."),
    responses: {
      "201": ok("Created rule version.", { type: "object", additionalProperties: true }),
      "400": err("400 VALIDATION_FAILED or TAX_SOURCE_REQUIRED."),
      "409": err("409 TAX_RULE_VERSION_CONFLICT or IDEMPOTENCY_CONFLICT."),
    },
  },
  "POST /api/v1/billing/tax/preview": {
    summary: "Tenant owner: preview tax breakdown (nothing stored)",
    requestBody: jsonBody({ type: "object", additionalProperties: true },
      "Client tax amount/rate fields are rejected; region comes from the server tenant profile. That port is unbound, so this currently answers 503 DEPENDENCY_UNAVAILABLE — never an invented rate."),
    responses: {
      "200": ok("Preview breakdown marked previewOnly.", { type: "object", additionalProperties: true }),
      "403": err("403 FORBIDDEN — tenant owner only."),
      "422": err("422 CLIENT_TAX_REJECTED, TAX_RULE_NOT_FOUND or TAX_RULE_AMBIGUOUS."),
      "503": err("503 DEPENDENCY_UNAVAILABLE — tenant-profile port unbound."),
    },
  },
});

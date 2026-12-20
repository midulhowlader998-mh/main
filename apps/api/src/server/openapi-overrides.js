/**
 * Real request/response body schemas for the core routes (Wave 22 Dev5).
 *
 * Every field, type, bound and required flag below was read out of the
 * handler + service + validation code that actually runs — nothing is
 * guessed from the route name:
 *   auth     modules/identity/routes.ts (body picks + status + body
 *            shape), service.ts (register/login/MFA/step-up returns),
 *            validation.ts (email/handle/password/terms bounds),
 *            types.ts DEFAULT_IDENTITY_CONFIG (age 18-60, terms "v1").
 *   tenant   modules/tenant/routes.ts, service.ts createTenant /
 *            switchContext, types.ts TENANT_KINDS / TenantView /
 *            TenantContext, slug.ts normalizeSlug (3-40, reserved).
 *   wallet   modules/wallet/routes.ts payout-destination handlers,
 *            service.ts add/list/verify/reject/disablePayoutDestination,
 *            types.ts PayoutDestination, money.ts assertId (<=128).
 *
 * Wave 23 Dev3 batch (33 more operations, same rule — read, not
 * guessed):
 *   wallet   routes.ts body picks (str/num coercion to ""/NaN),
 *            service.ts openWallet/getBalance/createTopup/
 *            confirmTopup/requestPayout/executePayout/rejectPayout/
 *            getPoints/earnPoints/spendPoints, types.ts
 *            WalletAccount/WalletBalance/Topup/Payout, errors.ts
 *            status map, money.ts + packages/money predicates.
 *   billing  routes.ts, service.ts createCheckout/
 *            createPaymentIntent/createSubscription/
 *            cancelSubscription/listInvoices/getInvoice, types.ts
 *            CheckoutSession/PaymentIntent/Subscription/Invoice,
 *            errors.ts, money.ts.
 *   payments routes.js (payer/actor forced from session, error
 *            status map), service.js createPayment/requestRefund/
 *            listRefunds/handleWebhook + validateMetadata,
 *            provider.js normalizeWebhookEvent/signature scheme,
 *            money.js (ids <=200).
 *   institution routes.js ONBOARD_FIELDS allowlist + publicResult
 *            stripping, service.js #plan/previewOnboarding/onboard,
 *            validation.js bounds, templates.js INSTITUTION_TYPES.
 *   exam     routes.js ownAttempt, service.js startAttempt/
 *            submitAttempt, validation.js validateAnswers,
 *            results.js computeResult, marking.js breakdown shapes.
 *   fees     routes.js allowlists + role derivation, service.js
 *            createInvoice/generateInvoices/listInvoices/getInvoice/
 *            issueInvoice/recordCollection/getCollection/
 *            verifyCollection/verifyGatewayCollection + #view,
 *            money.js, kill-switch.js.
 *   wiring   server/money-wiring.js + education-wiring.js (dotted
 *            gates, tenant context, step-up stamp, no response
 *            field stripping beyond the institution route's own).
 *
 * Honesty rules, same as openapi.js: where the server coerces instead
 * of rejecting (locale, rememberMe, deviceLabel) or answers a
 * malformed credential with the generic AUTH_INVALID (login), the
 * schema says so in the description instead of claiming a validation
 * error that never happens. Unknown body fields are ignored by these
 * handlers (they pick named fields), so request schemas do not claim
 * additionalProperties: false; response `data` shapes are exact and do.
 *
 * A key naming a route that no longer exists fails generation loudly
 * (buildOpenApiDocument stale-override check), so renaming a core
 * route cannot leave stale schema behind silently.
 */

const jsonBody = (schema, description) => ({
  required: true,
  ...(description ? { description } : {}),
  content: { "application/json": { schema } },
});

/** Exact success response: the proven envelope with a typed `data`. */
const ok = (description, dataSchema, extra = {}) => ({
  description,
  ...extra,
  content: {
    "application/json": {
      schema: {
        type: "object",
        required: ["data", "requestId"],
        properties: {
          data: dataSchema,
          requestId: { type: "string", format: "uuid" },
        },
        additionalProperties: false,
      },
    },
  },
});

/** Error response in the proven envelope, naming the real codes. */
const err = (description) => ({
  description,
  content: {
    "application/json": { schema: { $ref: "#/components/schemas/ErrorEnvelope" } },
  },
});

const str = (extra = {}) => ({ type: "string", ...extra });
const obj = (required, properties) => ({
  type: "object",
  required,
  properties,
  additionalProperties: false,
});

// ---- auth ---------------------------------------------------------------

const registerRequest = {
  type: "object",
  required: [
    "email", "handle", "displayName", "password",
    "dateOfBirth", "termsAccepted", "termsVersion",
  ],
  properties: {
    email: str({
      format: "email", maxLength: 254,
      description:
        "Trimmed and lowercased server-side; local part <= 64 chars, " +
        "domain must contain a dot. A duplicate email/phone answers " +
        "the same 202 acceptance as a fresh registration.",
    }),
    phone: str({
      pattern: "^\\+[1-9]\\d{7,14}$",
      description:
        "Optional. Spaces, parentheses and hyphens are stripped " +
        "before the E.164-shape check.",
    }),
    handle: str({
      pattern: "^[a-z][a-z0-9_]{2,29}$",
      description:
        "Trimmed and lowercased first; reserved names and look-alikes " +
        "are refused (HANDLE_RESERVED), a taken handle is HANDLE_TAKEN.",
    }),
    displayName: str({ minLength: 1, maxLength: 80, description: "Trimmed; 1-80 chars." }),
    password: str({
      format: "password", minLength: 10, maxLength: 128,
      description:
        "10-128 chars; known-weak, single-repeated-char, and " +
        "passwords containing the email local part or handle are refused.",
    }),
    dateOfBirth: str({
      format: "date", pattern: "^\\d{4}-\\d{2}-\\d{2}$",
      description: "Age must be 18-60 at registration (default config), else AGE_NOT_ELIGIBLE.",
    }),
    locale: str({
      description:
        "Optional. Only the literal \"en\" selects English; every " +
        "other value (including absent) is coerced to \"bn\", never an error.",
    }),
    termsAccepted: {
      const: true,
      description: "Must be literal true; anything else is a validation error on this field.",
    },
    termsVersion: str({
      minLength: 1, maxLength: 64,
      description:
        "Version of the terms accepted; must be a version the server " +
        "currently accepts (terms registry; today the placeholder " +
        "\"v1\"), else refused. Stored on the account as the consent record.",
    }),
  },
};

const acceptanceData = obj(
  ["accepted", "emailVerified", "verificationDelivery"],
  {
    accepted: { const: true },
    emailVerified: { const: false },
    verificationDelivery: {
      type: "string",
      enum: ["queued", "not_configured", "failed", "accepted"],
      description:
        "Honest mail state: \"queued\" only when a real mailer accepted " +
        "the verification mail; never a fabricated success.",
    },
  },
);

const registerOverride = {
  summary: "Register an account (202 acceptance; email verification follows)",
  requestBody: jsonBody(registerRequest,
    "Unknown fields are ignored. The response is identical for a fresh " +
    "and a duplicate email/phone, so it cannot reveal existing accounts."),
  responses: {
    "202": ok("Registration accepted; account is pending email verification.", acceptanceData),
    "409": err("409 HANDLE_TAKEN — the handle is already taken (a duplicate email/phone is never a 409; it gets the same 202)."),
    "422": err("422 AGE_NOT_ELIGIBLE (outside 18-60) or HANDLE_RESERVED (reserved/look-alike handle)."),
  },
};

const passwordField = str({
  format: "password",
  description: "Current account password. A wrong or malformed value is the generic AUTH_INVALID.",
});
const totpField = str({
  pattern: "^[0-9]{6}$",
  description: "6-digit TOTP code (whitespace stripped; ±1 step skew, replay refused).",
});
const backupCodeField = str({
  description: "Single-use backup code (case/separator-insensitive; consumed on use).",
});

// ---- tenant -------------------------------------------------------------

const tenantView = obj(
  ["id", "slug", "kind", "status", "settings", "memberCount", "maxMembers", "createdAt"],
  {
    id: str(),
    slug: str({ pattern: "^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])?$" }),
    kind: {
      type: "string",
      enum: [
        "kindergarten", "primary_school", "school", "college",
        "school_and_college", "madrasa", "university", "polytechnic",
        "coaching", "shop", "creator_space", "custom",
      ],
    },
    status: {
      type: "string",
      enum: ["draft", "pending_review", "active", "suspended", "closed"],
      description: "A new tenant is \"draft\" until platform review activates it.",
    },
    settings: obj(["displayName", "brandColor", "locale", "timezone"], {
      displayName: str(),
      brandColor: str({ pattern: "^#[0-9a-fA-F]{6}$" }),
      locale: { type: "string", enum: ["bn", "en"] },
      timezone: str({ description: "IANA timezone name." }),
    }),
    memberCount: { type: "integer", minimum: 0 },
    maxMembers: { type: "integer", minimum: 1, description: "Plan property; a client-sent maxMembers is refused, not honoured." },
    createdAt: str({ format: "date-time" }),
  },
);

// ---- wallet payout destinations -----------------------------------------

const payoutDestination = obj(
  ["id", "tenantId", "ownerAccountId", "destinationRef", "label", "last4",
   "status", "verificationRef", "rejectionReason", "verifiedBy",
   "createdAt", "updatedAt"],
  {
    id: str(),
    tenantId: str(),
    ownerAccountId: str(),
    destinationRef: str({
      maxLength: 128,
      description: "Masked/tokenised descriptor only — never a raw account number.",
    }),
    label: { type: ["string", "null"], maxLength: 80 },
    last4: { type: ["string", "null"], pattern: "^[0-9]{2,4}$" },
    status: {
      type: "string",
      enum: ["pending_verification", "verified", "rejected", "disabled"],
      description:
        "Server state only: a body flag claiming verification is " +
        "ignored; only platform ops can move pending_verification to verified.",
    },
    verificationRef: { type: ["string", "null"] },
    rejectionReason: { type: ["string", "null"], maxLength: 500 },
    verifiedBy: { type: ["string", "null"] },
    createdAt: str({ format: "date-time" }),
    updatedAt: str({ format: "date-time" }),
  },
);

const destinationIdField = str({
  maxLength: 128,
  description: "Masked/tokenised payout descriptor (assertId: non-empty, <= 128 chars).",
});

// ---- shared money fields (Wave 23) ---------------------------------------
// Bounds from packages/money predicates via each module's money.*
// adapter: currency ^[A-Z]{3}$, amounts positive safe integers,
// idempotency keys 8-200 chars with >= 8 non-whitespace (wallet/
// billing/payments; fees/institution/exam keys differ — see their
// own fields), ids non-blank <= 128 (payments <= 200).

const MAX_SAFE = 9007199254740991;
const int = (extra = {}) => ({ type: "integer", ...extra });
const nullableStr = (extra = {}) => ({ type: ["string", "null"], ...extra });
const dateTime = (extra = {}) => str({ format: "date-time", ...extra });
const nullableDateTime = () => ({ type: ["string", "null"], format: "date-time" });

const currencyField = str({
  pattern: "^[A-Z]{3}$",
  description: "Uppercase ISO-4217 alphabetic code (shape only; e.g. \"BDT\"). Lowercase is refused, never uppercased.",
});
const amountMinorField = (description) => int({
  minimum: 1, maximum: MAX_SAFE,
  description: description ??
    "Positive safe integer in minor units (poisha/cents). Zero, negatives, fractions and non-numbers are refused, never rounded.",
});
const id128Field = (description) => str({
  maxLength: 128,
  description: description ?? "Non-blank id string, <= 128 chars.",
});
const idemKeyField = str({
  minLength: 8, maxLength: 200,
  description:
    "Idempotency key: 8-200 chars, at least 8 non-whitespace. Send it " +
    "in the Idempotency-Key header or this body field (header wins); " +
    "one of the two is required. Same key + same payload replays the " +
    "original record; same key + different payload is 409 IDEMPOTENCY_CONFLICT.",
});
const idemHeaderParam = {
  name: "Idempotency-Key", in: "header", required: false,
  description:
    "Alternative to the body's idempotencyKey (header wins when both " +
    "are strings). One of the two is required on this money write.",
  schema: { type: "string", minLength: 8, maxLength: 200 },
};
const queryParam = (name, schema, description, required = false) =>
  ({ name, in: "query", required, description, schema });

// ---- wallet account / balance / topup / payout / points ------------------

const walletAccount = obj(
  ["id", "tenantId", "ownerAccountId", "currency", "status", "kycTier",
   "providerRef", "limits", "freezeReason", "appealPath", "createdAt", "updatedAt"],
  {
    id: str(),
    tenantId: str(),
    ownerAccountId: str(),
    currency: currencyField,
    status: {
      type: "string",
      enum: ["pending_provider", "active", "frozen", "closed"],
      description:
        "Honest provider state: with no licensed provider connected a " +
        "wallet stays \"pending_provider\" and no money moves.",
    },
    kycTier: { type: "integer", enum: [0, 1, 2, 3] },
    providerRef: nullableStr({
      description: "Provider-side account reference; null until a licensed provider opens the wallet.",
    }),
    limits: obj(["perTransactionMinor", "dailyOutgoingMinor", "minKycTierToSend"], {
      perTransactionMinor: int({ minimum: 0 }),
      dailyOutgoingMinor: int({ minimum: 0 }),
      minKycTierToSend: { type: "integer", enum: [0, 1, 2, 3] },
    }),
    freezeReason: nullableStr(),
    appealPath: nullableStr(),
    createdAt: dateTime(),
    updatedAt: dateTime(),
  },
);

const walletBalance = obj(
  ["walletId", "currency", "availableMinor", "heldMinor", "points"],
  {
    walletId: str(),
    currency: currencyField,
    availableMinor: int({ minimum: 0, description: "Spendable now, derived from ledger entries." }),
    heldMinor: int({ minimum: 0, description: "Held for escrow/payout; not spendable." }),
    points: int({ minimum: 0, description: "Points are not money and never merge into the amounts above." }),
  },
);

const topup = obj(
  ["id", "tenantId", "walletId", "amountMinor", "currency", "status",
   "providerConfirmationRef", "ledgerTransactionId", "createdAt", "updatedAt"],
  {
    id: str(),
    tenantId: str(),
    walletId: str(),
    amountMinor: amountMinorField(),
    currency: currencyField,
    status: {
      type: "string",
      enum: ["pending_confirmation", "confirmed", "failed", "expired"],
      description: "Balance moves only on \"confirmed\" (exact provider amount+currency match).",
    },
    providerConfirmationRef: nullableStr(),
    ledgerTransactionId: nullableStr(),
    createdAt: dateTime(),
    updatedAt: dateTime(),
  },
);

const payout = obj(
  ["id", "tenantId", "walletId", "amountMinor", "currency", "status",
   "destinationRef", "providerRef", "failureReason", "createdAt", "updatedAt"],
  {
    id: str(),
    tenantId: str(),
    walletId: str(),
    amountMinor: amountMinorField(),
    currency: currencyField,
    status: { type: "string", enum: ["requested", "settled", "failed", "rejected"] },
    destinationRef: str({ maxLength: 128, description: "Masked/tokenised descriptor only — never a raw account number." }),
    providerRef: nullableStr(),
    failureReason: nullableStr(),
    createdAt: dateTime(),
    updatedAt: dateTime(),
  },
);

const walletIdBodyField = str({
  description:
    "Wallet id. A missing/non-string value is treated as \"\" and " +
    "answers 404 WALLET_NOT_FOUND (unknown, other-tenant and " +
    "another owner's wallets are indistinguishable), not a field error.",
});
const walletIdQueryParam = queryParam(
  "walletId",
  { type: "string", maxLength: 128 },
  "Wallet id (non-blank, <= 128 chars). Missing/blank/over-long is " +
  "400 VALIDATION_FAILED; unknown, other-tenant or another owner's " +
  "wallet (non-ops) is 404 WALLET_NOT_FOUND.",
  true,
);
const pointsField = int({
  minimum: 1, maximum: MAX_SAFE,
  description: "Positive safe integer of whole points (not money).",
});
const reasonIdField = id128Field("Non-blank reason string, <= 128 chars, stored on the ledger entry.");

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


// ---- institution onboarding ----------------------------------------------

const institutionTypes = [
  "kindergarten", "primary_school", "school", "college",
  "school_and_college", "madrasa", "university", "polytechnic",
  "coaching", "custom",
];
const codeField = (description) => str({
  pattern: "^[A-Za-z0-9][A-Za-z0-9-]{0,63}$",
  description: description ??
    "Code, lowercased server-side; must match ^[a-z0-9][a-z0-9-]{0,63}$ after that.",
});
const codeListField = (maxItems, description) => ({
  type: ["array", "null"],
  items: codeField(),
  minItems: 1, maxItems, uniqueItems: true,
  description,
});
const nameListField = (maxItems, description) => ({
  type: "array",
  items: str({ minLength: 1, maxLength: 60, description: "Trimmed; 1-60 chars." }),
  minItems: 1, maxItems, uniqueItems: true,
  description,
});
const subjectKind = { type: "string", enum: ["compulsory", "optional"] };

const onboardingProperties = {
  type: {
    type: "string", enum: institutionTypes,
    description:
      "Education institution type. Non-education tenant kinds (shop, " +
      "creator_space) are refused here (400 INVALID_TYPE).",
  },
  name: str({ minLength: 2, maxLength: 160, description: "Trimmed; 2-160 chars." }),
  nameBn: nullableStr({
    maxLength: 160,
    description: "Optional; absent, null or \"\" is stored as null. Trimmed, <= 160 chars.",
  }),
  eiin: nullableStr({
    pattern: "^[0-9]{4,10}$",
    description: "Optional; absent, null or \"\" is stored as null. When given, 4-10 digits.",
  }),
  locale: {
    type: ["string", "null"], enum: ["bn", "en", null],
    description: "Absent or null defaults to \"bn\"; any other value besides \"bn\"/\"en\" is a validation error (not coerced).",
  },
  academicYear: {
    type: ["integer", "null"], minimum: 2000, maximum: 2100,
    description: "Absent or null defaults to the current UTC year.",
  },
  selectedClassCodes: codeListField(500,
    "Optional subset of the type template's class codes; absent or " +
    "null selects every template class. Unknown codes and duplicates " +
    "(after lowercasing) are validation errors, never silently dropped."),
  selectedUnitCodes: codeListField(100,
    "University departments / polytechnic technologies to generate " +
    "classes for; absent or null selects all of them. Ignored " +
    "entirely for types without units."),
  sectionNames: nameListField(20,
    "Section names applied to every class. A falsy value is ignored " +
    "(template defaults apply); duplicates are case-insensitive " +
    "errors. Mutually exclusive with sectionsPerClass."),
  sectionsPerClass: int({
    minimum: 1, maximum: 10,
    description:
      "Generate letter sections A, B, C… for every class. Unlike most " +
      "optional fields, an explicit null is a validation error, not a default.",
  }),
  subjectsMode: {
    type: ["string", "null"], enum: ["default", "none", null],
    description: "Absent or null means \"default\" (template subjects); \"none\" creates classes with no subjects.",
  },
  customClasses: {
    type: "array", minItems: 1, maxItems: 500,
    description:
      "Required when type is \"custom\" (no structure is invented); " +
      "ignored for every other type.",
    items: {
      type: "object",
      required: ["code", "nameEn"],
      properties: {
        code: codeField(),
        nameEn: str({ minLength: 1, maxLength: 120, description: "Trimmed; 1-120 chars." }),
        nameBn: nullableStr({
          maxLength: 120,
          description: "Absent, null or \"\" falls back to nameEn.",
        }),
        ordinal: int({
          description: "Any integer; a missing or non-integer value is coerced to the class's 1-based position, not an error.",
        }),
        stage: nullableStr({
          maxLength: 40,
          description: "Absent, null or \"\" defaults to \"custom\".",
        }),
        sections: nameListField(20, "Section names for this class; absent uses the request/template default."),
        subjects: {
          type: "array",
          description: "Absent or null means no subjects for this class.",
          items: {
            type: "object",
            required: ["code", "nameEn"],
            properties: {
              code: codeField(),
              nameEn: str({ minLength: 1, maxLength: 120 }),
              nameBn: nullableStr({ maxLength: 120, description: "Absent, null or \"\" falls back to nameEn." }),
              kind: { ...subjectKind, description: "Absent or null defaults to \"compulsory\"." },
            },
          },
        },
      },
    },
  },
  terms: {
    type: ["object", "null"],
    description: "Term pattern overrides; absent or null uses the type template's terms.",
    properties: {
      count: int({ minimum: 1, maximum: 12, description: "Absent or null uses the template count." }),
      names: nameListField(12,
        "Term names; a falsy value is ignored. When given, the length " +
        "must equal count; the same name is used for nameEn and nameBn."),
      dates: {
        type: "array", minItems: 1, maxItems: 12,
        description:
          "Explicit term dates; a falsy value is ignored (dates are " +
          "derived from the academic year). Length must equal count; " +
          "terms must be ordered and non-overlapping.",
        items: {
          type: "object",
          required: ["startsOn", "endsOn"],
          properties: {
            startsOn: str({ format: "date", pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}$" }),
            endsOn: str({ format: "date", pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}$" }),
          },
        },
      },
    },
  },
};

const institutionRecord = obj(
  ["id", "tenantId", "type", "name", "nameBn", "eiin", "locale",
   "academicYear", "status", "createdBy", "createdAt", "updatedAt"],
  {
    id: str(),
    tenantId: str(),
    type: { type: "string", enum: institutionTypes },
    name: str(),
    nameBn: nullableStr(),
    eiin: nullableStr(),
    locale: { type: "string", enum: ["bn", "en"] },
    academicYear: int({ minimum: 2000, maximum: 2100 }),
    status: { const: "active" },
    createdBy: str(),
    createdAt: dateTime(),
    updatedAt: dateTime(),
  },
);

const institutionCounts = obj(
  ["classes", "sections", "subjects", "classSubjects", "terms"],
  {
    classes: int({ minimum: 0 }),
    sections: int({ minimum: 0 }),
    subjects: int({ minimum: 0 }),
    classSubjects: int({ minimum: 0 }),
    terms: int({ minimum: 0 }),
  },
);

const institutionSection = obj(
  ["id", "tenantId", "classId", "classCode", "name", "ordinal", "status",
   "createdAt", "updatedAt"],
  {
    id: str(), tenantId: str(), classId: str(), classCode: str(),
    name: str(), ordinal: int({ minimum: 1 }),
    status: { type: "string", enum: ["active", "archived"] },
    createdAt: dateTime(), updatedAt: dateTime(),
  },
);

const institutionSubjectLink = obj(
  ["id", "tenantId", "classId", "sectionId", "subjectId", "subjectCode",
   "kind", "createdAt"],
  {
    id: str(), tenantId: str(), classId: str(),
    sectionId: nullableStr({ description: "Null = linked to the whole class; set = a group/stream subject for that section." }),
    subjectId: str(), subjectCode: str(), kind: subjectKind,
    createdAt: dateTime(),
  },
);

const institutionClass = obj(
  ["id", "tenantId", "institutionId", "code", "nameEn", "nameBn", "ordinal",
   "stage", "unitCode", "status", "createdAt", "updatedAt",
   "sections", "subjects", "sectionSubjects"],
  {
    id: str(), tenantId: str(), institutionId: str(), code: str(),
    nameEn: str(), nameBn: str(), ordinal: int(), stage: str(),
    unitCode: nullableStr(),
    status: { type: "string", enum: ["active", "archived"] },
    createdAt: dateTime(), updatedAt: dateTime(),
    sections: { type: "array", items: institutionSection },
    subjects: { type: "array", items: institutionSubjectLink },
    sectionSubjects: { type: "array", items: institutionSubjectLink },
  },
);

const institutionTerm = obj(
  ["id", "tenantId", "institutionId", "code", "nameEn", "nameBn", "ordinal",
   "academicYear", "startsOn", "endsOn", "status", "createdAt", "updatedAt"],
  {
    id: str(), tenantId: str(), institutionId: str(), code: str(),
    nameEn: str(), nameBn: str(), ordinal: int({ minimum: 1 }),
    academicYear: int({ minimum: 2000, maximum: 2100 }),
    startsOn: str({ format: "date" }), endsOn: str({ format: "date" }),
    status: { const: "active" },
    createdAt: dateTime(), updatedAt: dateTime(),
  },
);

// ---- exam attempt / submit ------------------------------------------------

const examIdField = str({
  pattern: "^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$",
  description: "Id matching ^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$.",
});

const mcqAnswer = obj(["questionId", "selectedOptionIds"], {
  questionId: examIdField,
  selectedOptionIds: {
    type: "array", items: examIdField, uniqueItems: true,
    description: "Exact set match earns full marks; a wrong non-empty selection earns the negative mark; empty is blank (0).",
  },
});
const cqAnswer = obj(["questionId", "partResponses"], {
  questionId: examIdField,
  partResponses: {
    type: "object",
    additionalProperties: { type: "string", maxLength: 50000 },
    description: "Map of CQ part id to response text (<= 50000 chars each). Blank parts score 0; answered parts stay pending until a human marker scores them.",
  },
});

const examAttempt = obj(
  ["id", "tenantId", "examId", "studentId", "attemptNo", "status",
   "startedAt", "submittedAt", "answers", "cqMarks", "markingHistory",
   "idempotencyKey", "submitFingerprint", "version"],
  {
    id: str(), tenantId: str(), examId: str(),
    studentId: str({ description: "Forced from the session; a body studentId is never read." }),
    attemptNo: int({ minimum: 1 }),
    status: { type: "string", enum: ["in_progress", "submitted"] },
    startedAt: dateTime(),
    submittedAt: nullableDateTime(),
    answers: {
      type: "object",
      additionalProperties: { oneOf: [mcqAnswer, cqAnswer] },
      description: "Normalised answers keyed by questionId; {} before submission.",
    },
    cqMarks: {
      type: "object",
      additionalProperties: {
        type: "object",
        additionalProperties: obj(["score", "markerId", "comment", "at"], {
          score: { type: "number", minimum: 0 },
          markerId: str(),
          comment: nullableStr(),
          at: dateTime(),
        }),
      },
      description: "Human CQ marks keyed by questionId then partId; {} until marked.",
    },
    markingHistory: {
      type: "array",
      items: obj(
        ["questionId", "partId", "score", "previousScore", "markerId",
         "comment", "reason", "at"],
        {
          questionId: str(), partId: str(),
          score: { type: "number", minimum: 0 },
          previousScore: { type: ["number", "null"] },
          markerId: str(), comment: nullableStr(), reason: nullableStr(),
          at: dateTime(),
        },
      ),
    },
    idempotencyKey: nullableStr({ description: "The submit idempotency key as sent; null when none was sent." }),
    submitFingerprint: nullableStr(),
    version: int({ minimum: 1 }),
  },
);

const examResult = obj(
  ["tenantId", "examId", "attemptId", "studentId", "attemptNo", "totalMarks",
   "passMark", "resultsPublished", "status", "breakdown", "mcqScore",
   "cqScore", "total", "percentage", "grade", "passed", "pendingCqParts"],
  {
    tenantId: str(), examId: str(), attemptId: str(), studentId: str(),
    attemptNo: int({ minimum: 1 }),
    totalMarks: { type: "number", exclusiveMinimum: 0 },
    passMark: { type: "number", minimum: 0 },
    resultsPublished: { type: "boolean" },
    status: {
      type: "string",
      enum: ["in_progress", "pending_marking", "complete"],
      description:
        "While any answered CQ part is unmarked the result is " +
        "\"pending_marking\" with total/percentage/grade/passed null — " +
        "never a partial sum dressed up as final.",
    },
    breakdown: {
      type: ["array", "null"],
      items: {
        oneOf: [
          obj(["questionId", "type", "status", "score", "maxMarks", "selectedOptionIds"], {
            questionId: str(), type: { const: "mcq" },
            status: { type: "string", enum: ["blank", "correct", "wrong"] },
            score: { type: "number" },
            maxMarks: { type: "number", exclusiveMinimum: 0 },
            selectedOptionIds: { type: "array", items: str() },
          }),
          obj(["questionId", "type", "status", "score", "maxMarks", "parts"], {
            questionId: str(), type: { const: "cq" },
            status: { type: "string", enum: ["pending", "marked"] },
            score: { type: ["number", "null"] },
            maxMarks: { type: "number", exclusiveMinimum: 0 },
            parts: {
              type: "array",
              items: obj(["partId", "label", "maxMarks", "status", "score", "markerId"], {
                partId: str(), label: str(),
                maxMarks: { type: "number", exclusiveMinimum: 0 },
                status: { type: "string", enum: ["blank", "pending", "marked"] },
                score: { type: ["number", "null"] },
                markerId: nullableStr(),
              }),
            },
          }),
        ],
      },
    },
    mcqScore: { type: ["number", "null"] },
    cqScore: { type: ["number", "null"], description: "Null while any CQ part is pending." },
    total: { type: ["number", "null"], minimum: 0 },
    rawTotalBeforeFloor: {
      type: "number",
      description: "Present only when negative marking pushed the raw total below 0 (total is floored at 0).",
    },
    percentage: { type: ["number", "null"] },
    grade: nullableStr({ description: "From the configured grade bands; null until complete." }),
    passed: { type: ["boolean", "null"] },
    pendingCqParts: { type: ["integer", "null"], minimum: 0 },
  },
);

// ---- fees invoice / collection --------------------------------------------

const feeItem = obj(["code", "label", "amountMinor", "kind"], {
  code: str({ maxLength: 64 }),
  label: str({ maxLength: 200 }),
  amountMinor: amountMinorField(),
  kind: { type: "string", enum: ["fee", "late_fee"] },
});
const feeItemInput = {
  type: "object",
  required: ["code", "label", "amountMinor"],
  properties: {
    code: str({ minLength: 1, maxLength: 64, description: "Trimmed, <= 64 chars; unique within the invoice/plan." }),
    label: str({ minLength: 1, maxLength: 200, description: "Trimmed, <= 200 chars." }),
    amountMinor: amountMinorField(),
  },
  description: "A client-sent kind is ignored; created items are always kind \"fee\".",
};

const feesInvoice = obj(
  ["id", "tenantId", "payerAccountId", "feePlanId", "periodLabel", "currency",
   "items", "totalMinor", "waiverMinor", "status", "invoiceNumber",
   "dueDate", "issuedAt", "voidReason", "createdBy", "createdAt",
   "updatedAt", "settledMinor", "pendingMinor", "payableMinor",
   "outstandingMinor", "effectiveStatus", "isOverdue", "settlementBasis"],
  {
    id: str(), tenantId: str(), payerAccountId: str(),
    feePlanId: nullableStr(),
    periodLabel: str({ maxLength: 64 }),
    currency: currencyField,
    items: { type: "array", items: feeItem },
    totalMinor: int({ minimum: 0 }),
    waiverMinor: int({ minimum: 0 }),
    status: {
      type: "string",
      enum: ["draft", "issued", "partially_paid", "paid", "void", "waived"],
      description:
        "Derived from settled collections only: pending money never " +
        "pays an invoice, and a fully waived invoice is \"waived\", " +
        "never \"paid\". (\"overdue\" appears only in effectiveStatus.)",
    },
    invoiceNumber: nullableStr({
      pattern: "^FEE-[0-9]{6}$",
      description: "Assigned at issue; null while draft.",
    }),
    dueDate: str({ format: "date" }),
    issuedAt: nullableDateTime(),
    voidReason: nullableStr(),
    createdBy: str(),
    createdAt: dateTime(), updatedAt: dateTime(),
    settledMinor: int({ minimum: 0 }),
    pendingMinor: int({ minimum: 0, description: "Pending-verification + quarantined collections; not collected money." }),
    payableMinor: int({ minimum: 0 }),
    outstandingMinor: int({ minimum: 0 }),
    effectiveStatus: {
      type: "string",
      enum: ["draft", "issued", "partially_paid", "paid", "overdue", "void", "waived"],
    },
    isOverdue: { type: "boolean" },
    settlementBasis: {
      type: ["string", "null"],
      enum: ["payment", "payment_and_waiver", "waiver", null],
    },
    duplicate: {
      const: true,
      description: "Present only on an idempotent replay (the current invoice view).",
    },
  },
);

const feesCollection = obj(
  ["id", "tenantId", "invoiceId", "amountMinor", "currency", "method",
   "reference", "status", "recordedBy", "verifiedBy", "verifiedAt",
   "receiptNumber", "gatewayRef", "mismatch", "lastError", "rejectReason",
   "reversal", "createdAt", "updatedAt"],
  {
    id: str(), tenantId: str(), invoiceId: str(),
    amountMinor: amountMinorField(),
    currency: currencyField,
    method: {
      type: "string",
      enum: ["cash", "bank_transfer", "mobile_banking_manual", "gateway"],
    },
    reference: str({ maxLength: 128 }),
    status: {
      type: "string",
      enum: ["pending_verification", "settled", "rejected", "failed",
        "quarantined", "reversed"],
      description:
        "Manual collections settle only when a different staff member " +
        "verifies them (four-eyes); gateway collections only on an " +
        "exact amount+currency proof echo.",
    },
    recordedBy: str(),
    verifiedBy: nullableStr(),
    verifiedAt: nullableDateTime(),
    receiptNumber: nullableStr({
      pattern: "^RCPT-[0-9]{6}$",
      description: "Assigned on settlement; null until settled.",
    }),
    gatewayRef: nullableStr(),
    mismatch: {
      anyOf: [
        obj(["expectedAmountMinor", "expectedCurrency", "gotAmountMinor", "gotCurrency"], {
          expectedAmountMinor: int({ minimum: 0 }),
          expectedCurrency: str(),
          gotAmountMinor: { type: ["integer", "null"] },
          gotCurrency: nullableStr(),
        }),
        { type: "null" },
      ],
    },
    lastError: nullableStr(),
    rejectReason: nullableStr(),
    reversal: {
      anyOf: [
        obj(["reason", "proofRef", "by", "at"], {
          reason: str(), proofRef: str(), by: str(), at: dateTime(),
        }),
        { type: "null" },
      ],
    },
    createdAt: dateTime(), updatedAt: dateTime(),
  },
);

const feesCollectionWithInvoice = {
  ...feesCollection,
  required: [...feesCollection.required, "invoice"],
  properties: {
    ...feesCollection.properties,
    invoice: feesInvoice,
    duplicate: {
      const: true,
      description: "Present only on an idempotent replay of the original collection.",
    },
  },
};

const feesIdemKeyField = str({
  maxLength: 128,
  description:
    "Idempotency key: non-blank after trimming, <= 128 chars (no " +
    "minimum length in this module). Send it in the Idempotency-Key " +
    "header or this body field (header wins); one of the two is " +
    "required. Same key + same payload replays with duplicate: true; " +
    "same key + different payload is 409 IDEMPOTENCY_CONFLICT.",
});
const feesIdemHeaderParam = {
  name: "Idempotency-Key", in: "header", required: false,
  description:
    "Alternative to the body's idempotencyKey (header wins). One of " +
    "the two is required; non-blank, <= 128 chars.",
  schema: { type: "string", maxLength: 128 },
};

export const CORE_SCHEMA_OVERRIDES = Object.freeze({
  "POST /api/v1/auth/register": registerOverride,
  "POST /api/v1/identity/accounts": registerOverride,

  "POST /api/v1/auth/login": {
    summary: "Log in (session cookie issued; token never in the body)",
    requestBody: jsonBody({
      type: "object",
      required: ["email", "password"],
      properties: {
        email: str({
          format: "email", maxLength: 254,
          description:
            "A malformed email takes the same dummy-verify path as an " +
            "unknown one: the answer is the generic AUTH_INVALID, " +
            "never a field validation error.",
        }),
        password: str({
          format: "password",
          description:
            "Empty or over-128-char passwords count as a wrong " +
            "password (AUTH_INVALID), not a validation error.",
        }),
        deviceLabel: str({
          description:
            "Optional; non-string values become \"unknown\". Trimmed, " +
            "control-stripped and bounded server-side before storing.",
        }),
        rememberMe: {
          type: "boolean",
          description:
            "Only literal true extends the session; every other " +
            "value means do not remember, never an error.",
        },
      },
    }),
    responses: {
      "200": ok(
        "Logged in. The session token travels only in the HttpOnly " +
        "session cookie (Set-Cookie), never in this body.",
        obj(["accountId", "emailVerified", "expiresAt"], {
          accountId: str(),
          emailVerified: {
            type: "boolean",
            description: "Explicit: a pending-verification login is never shown as verified.",
          },
          expiresAt: str({ format: "date-time", description: "Stored session expiry; cookie Max-Age states the same lifetime." }),
        }),
        {
          headers: {
            "Set-Cookie": {
              description: "HttpOnly session cookie (and trusted-device cookie when issued).",
              schema: { type: "string" },
            },
          },
        },
      ),
      "401": err("401 AUTH_INVALID — email or password incorrect (malformed email and empty/over-long password answer identically, with no field detail)."),
      "403": err("403 ACCOUNT_CLOSED — only after the password matched; never an existence oracle."),
      "429": err("429 LOGIN_LOCKED (too many failed attempts; no lockedUntil detail) or RATE_LIMITED."),
    },
  },

  "POST /api/v1/auth/step-up": {
    summary: "Step-up re-proof for sensitive operations (stamps this session)",
    requestBody: jsonBody({
      type: "object",
      description: "Exactly one proof field; zero or more than one is a validation error on `proof`.",
      properties: {
        password: passwordField,
        totpCode: totpField,
        backupCode: backupCodeField,
      },
      oneOf: [
        { required: ["password"], not: { anyOf: [{ required: ["totpCode"] }, { required: ["backupCode"] }] } },
        { required: ["totpCode"], not: { anyOf: [{ required: ["password"] }, { required: ["backupCode"] }] } },
        { required: ["backupCode"], not: { anyOf: [{ required: ["password"] }, { required: ["totpCode"] }] } },
      ],
    }),
    responses: {
      "200": ok("Session stamped step-up-verified; money routes read the stamp server-side.",
        obj(["stepUpVerifiedAt", "method"], {
          stepUpVerifiedAt: str({ format: "date-time" }),
          method: { type: "string", enum: ["password", "totp", "backup_code"] },
        })),
      "401": err("401 AUTH_INVALID (wrong password/TOTP), MFA_REQUIRED (TOTP proof but MFA not active), BACKUP_CODE_USED (invalid/spent backup code), or SESSION_REVOKED."),
    },
  },

  "GET /api/v1/auth/mfa": {
    summary: "MFA status for the signed-in account",
    responses: {
      "200": ok("MFA enrollment state.", obj(["enabled", "pending", "confirmedAt"], {
        enabled: { type: "boolean", description: "An active TOTP credential exists." },
        pending: { type: "boolean", description: "Enrollment started but not yet confirmed." },
        confirmedAt: { type: ["string", "null"], format: "date-time" },
      })),
    },
  },

  "POST /api/v1/auth/mfa/enroll": {
    summary: "Begin TOTP MFA enrollment (password re-proof; secret shown once)",
    requestBody: jsonBody({
      type: "object",
      required: ["password"],
      properties: { password: passwordField },
    }),
    responses: {
      "201": ok("Pending enrollment created; confirm with a TOTP code to activate.",
        obj(["secret", "otpauthUri", "status"], {
          secret: str({ description: "Base32 TOTP secret, returned exactly once; stored encrypted." }),
          otpauthUri: str({ description: "otpauth://totp URI (SHA1, 6 digits, 30s period) for authenticator apps." }),
          status: { const: "pending" },
        })),
      "400": err("400 VALIDATION_ERROR — MFA already enabled (field mfa, reason already_enabled)."),
      "401": err("401 AUTH_INVALID — password re-proof failed; or SESSION_REVOKED."),
    },
  },

  "POST /api/v1/auth/mfa/confirm": {
    summary: "Confirm TOTP enrollment (activates MFA, stamps step-up)",
    requestBody: jsonBody({
      type: "object",
      required: ["code"],
      properties: { code: totpField },
    }),
    responses: {
      "200": ok("MFA active.", obj(["enabled"], { enabled: { const: true } })),
      "401": err("401 AUTH_INVALID (wrong TOTP code), MFA_REQUIRED (no pending enrollment), or SESSION_REVOKED."),
    },
  },

  "POST /api/v1/auth/mfa/disable": {
    summary: "Disable MFA (password plus second factor when active)",
    requestBody: jsonBody({
      type: "object",
      required: ["password"],
      properties: {
        password: passwordField,
        code: str({
          description:
            "Required when MFA is active: a TOTP code or a single-use " +
            "backup code. A stolen password alone cannot strip MFA.",
        }),
      },
    }),
    responses: {
      "200": ok("MFA disabled (also the answer when none was enrolled).",
        obj(["enabled"], { enabled: { const: false } })),
      "401": err("401 AUTH_INVALID (password re-proof failed) or MFA_REQUIRED (active MFA but no valid second factor)."),
    },
  },

  "POST /api/v1/auth/backup-codes": {
    summary: "Issue 10 single-use MFA backup codes (shown once, hashes stored)",
    requestBody: jsonBody({
      type: "object",
      required: ["password"],
      properties: { password: passwordField },
    }, "Replaces any previously issued backup codes."),
    responses: {
      "201": ok("Fresh backup codes; plaintext is shown exactly once.",
        obj(["codes"], {
          codes: { type: "array", items: str(), minItems: 10, maxItems: 10 },
        })),
      "401": err("401 AUTH_INVALID — password re-proof failed; or SESSION_REVOKED."),
    },
  },

  "POST /api/v1/tenants": {
    summary: "Create a tenant (draft; creator becomes owner, session binds to it)",
    requestBody: jsonBody({
      type: "object",
      required: ["slug", "kind", "displayName"],
      properties: {
        slug: str({
          minLength: 3, maxLength: 40,
          pattern: "^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])?$",
          description:
            "Subdomain label: trimmed/lowercased, 3-40 chars, no " +
            "double hyphen; reserved system names and look-alikes are " +
            "refused (NAME_RESERVED), a taken slug is SUBDOMAIN_TAKEN.",
        }),
        kind: tenantView.properties.kind,
        displayName: str({ minLength: 1, maxLength: 120, description: "Trimmed; non-blank, <= 120 chars." }),
        locale: str({
          description: "Optional. Only literal \"en\" selects English; anything else coerces to \"bn\".",
        }),
        timezone: str({
          description:
            "Optional IANA timezone; absent/empty defaults to " +
            "\"Asia/Dhaka\", an unknown name is SETTINGS_INVALID.",
        }),
      },
    }, "A client-sent maxMembers is refused loudly: the member cap is a plan property."),
    responses: {
      "201": ok("Draft tenant created; public site stays draft until review.", tenantView),
      "409": err("409 SUBDOMAIN_TAKEN — the slug is already claimed."),
      "422": err("422 NAME_RESERVED (reserved/look-alike slug), SETTINGS_INVALID (unknown timezone), or QUOTA_EXCEEDED (tenant creation cap)."),
    },
  },

  "POST /api/v1/tenants/context": {
    summary: "Switch the session's bound tenant context (membership revalidated)",
    requestBody: jsonBody({
      type: "object",
      required: ["tenantId"],
      properties: {
        tenantId: str({
          description:
            "Tenant to enter. Non-members and unknown ids answer the " +
            "same CONTEXT_MISMATCH; a suspended tenant is TENANT_SUSPENDED.",
        }),
      },
    }),
    responses: {
      "200": ok("Context bound server-side to this session; permissions re-derived.",
        obj(["tenantId", "slug", "accountId", "role", "permissions"], {
          tenantId: str(),
          slug: str(),
          accountId: str(),
          role: { type: "string", enum: ["owner", "admin", "manager", "member", "viewer"] },
          permissions: {
            type: "array",
            items: {
              type: "string",
              enum: [
                "tenant:read", "tenant:settings", "tenant:members:read",
                "tenant:members:manage", "tenant:roles:manage",
                "tenant:export", "tenant:close",
              ],
            },
          },
        })),
      "403": err("403 CONTEXT_MISMATCH (not a member, unknown or closed tenant — indistinguishable) or TENANT_SUSPENDED."),
    },
  },

  "POST /api/v1/wallet/payout-destinations": {
    summary: "Register a payout destination for ops verification (fresh step-up required)",
    requestBody: jsonBody({
      type: "object",
      required: ["destinationRef"],
      properties: {
        destinationRef: destinationIdField,
        label: { type: ["string", "null"], maxLength: 128, description: "Optional owner label (input <= 128 chars); stored truncated to 80." },
        last4: { type: ["string", "null"], pattern: "^[0-9]{2,4}$", description: "Optional 2-4 digit tail for display." },
      },
    }, "Status is server state: any verified flag in the body is ignored."),
    responses: {
      "201": ok("Destination registered as pending_verification; unusable for payouts until ops verify it.",
        payoutDestination),
      "403": err("403 STEP_UP_REQUIRED (no fresh step-up stamp on the session) or FORBIDDEN (missing wallet write grant)."),
    },
  },

  "GET /api/v1/wallet/payout-destinations": {
    summary: "List payout destinations (own; ops see the tenant's)",
    responses: {
      "200": ok("Destinations in creation order.",
        obj(["destinations"], {
          destinations: { type: "array", items: payoutDestination },
        })),
    },
  },

  "POST /api/v1/wallet/payout-destinations/:id/verify": {
    summary: "Ops: verify a payout destination's ownership (never one's own)",
    requestBody: jsonBody({
      type: "object",
      required: ["verificationRef"],
      properties: {
        verificationRef: str({
          maxLength: 128,
          description: "Evidence reference for the out-of-band ownership check (provider name-match / micro-deposit).",
        }),
      },
    }),
    responses: {
      "200": ok("Destination verified and usable for payouts.", payoutDestination),
      "400": err("400 VALIDATION_FAILED — unknown id, wrong tenant, or a status that no longer allows this transition (details carry the field/status)."),
      "403": err("403 FORBIDDEN — missing ops/write grant, or ops acting on their own destination."),
    },
  },

  "POST /api/v1/wallet/payout-destinations/:id/reject": {
    summary: "Ops: reject a pending payout destination",
    requestBody: jsonBody({
      type: "object",
      required: ["reason"],
      properties: {
        reason: str({ maxLength: 128, description: "Rejection reason (stored truncated to 500; input bound is 128)." }),
      },
    }),
    responses: {
      "200": ok("Destination rejected.", payoutDestination),
      "400": err("400 VALIDATION_FAILED — unknown id, wrong tenant, or a status that no longer allows this transition (details carry the field/status)."),
      "403": err("403 FORBIDDEN — missing ops/write grant, or ops acting on their own destination."),
    },
  },

  "POST /api/v1/wallet/payout-destinations/:id/disable": {
    summary: "Disable a payout destination (owner or ops; no body fields read)",
    requestBody: jsonBody({ type: "object", properties: {} },
      "No body fields are read; an empty JSON object (or empty body) is the whole request."),
    responses: {
      "200": ok("Destination disabled; it can no longer satisfy a payout.", payoutDestination),
      "400": err("400 VALIDATION_FAILED — unknown id, another owner's destination (indistinguishable), or already disabled."),
    },
  },
  // ---- wallet (Wave 23) ---------------------------------------------------
  "POST /api/v1/wallet/account": {
    summary: "Open (or return the existing) wallet in one currency",
    requestBody: jsonBody({
      type: "object",
      required: ["currency"],
      properties: { currency: currencyField },
    }, "No idempotency key is read: opening is naturally idempotent — " +
       "an existing non-closed wallet for this tenant+owner+currency " +
       "is returned as-is, still with 201. Unknown fields are ignored; " +
       "the owner is always the session account."),
    responses: {
      "201": ok(
        "Wallet record. Without a licensed provider it is honestly " +
        "\"pending_provider\" with providerRef null, not shown as active.",
        walletAccount),
      "400": err("400 INVALID_CURRENCY — currency is not an uppercase 3-letter code (a missing/non-string currency answers this too)."),
      "409": err("409 WALLET_NOT_ACTIVE — a provider is configured but opening the provider account failed; the pending wallet record is kept and opening can be retried."),
      "503": err("503 WALLET_DISABLED — wallet kill-switch is off."),
    },
  },

  "GET /api/v1/wallet/balance": {
    summary: "Wallet balance (available / held / points, ledger-derived)",
    parameters: [walletIdQueryParam],
    responses: {
      "200": ok("Balance of the named wallet (own, or any tenant wallet for ops).", walletBalance),
      "400": err("400 VALIDATION_FAILED — walletId missing, blank or over 128 chars."),
      "404": err("404 WALLET_NOT_FOUND — unknown, other-tenant or another owner's wallet (indistinguishable)."),
    },
  },

  "POST /api/v1/wallet/topups": {
    summary: "Create a top-up intent (credits only after provider confirmation)",
    parameters: [idemHeaderParam],
    requestBody: jsonBody({
      type: "object",
      required: ["walletId", "amountMinor"],
      properties: {
        walletId: walletIdBodyField,
        amountMinor: amountMinorField(),
        idempotencyKey: idemKeyField,
      },
    }, "Currency comes from the wallet; a body currency is ignored."),
    responses: {
      "201": ok(
        "Top-up recorded as pending_confirmation; the balance has not " +
        "moved. An idempotent replay returns the same top-up in its " +
        "current state.",
        topup),
      "400": err("400 INVALID_AMOUNT or IDEMPOTENCY_KEY_REQUIRED."),
      "404": err("404 WALLET_NOT_FOUND — unknown, other-tenant or another owner's wallet."),
      "409": err("409 WALLET_NOT_ACTIVE (closed/pending-provider wallet, or no licensed provider — no top-up is created), or IDEMPOTENCY_CONFLICT."),
      "503": err("503 WALLET_DISABLED — wallet kill-switch is off."),
    },
  },

  "POST /api/v1/wallet/topups/:id/confirm": {
    summary: "Ops: confirm a top-up from the provider (exact amount match credits once)",
    parameters: [idemHeaderParam],
    requestBody: jsonBody({
      type: "object",
      required: ["confirmationRef"],
      properties: {
        confirmationRef: id128Field("Provider confirmation reference (non-blank, <= 128 chars)."),
        idempotencyKey: idemKeyField,
      },
    }, "The idempotency key is required, but a confirmed top-up " +
       "replays on the same confirmationRef; a different confirmationRef " +
       "for an already-confirmed top-up is BALANCE_MISMATCH."),
    responses: {
      "200": ok("Top-up confirmed and credited exactly once (or the confirmed replay).", topup),
      "400": err("400 VALIDATION_FAILED (confirmationRef) or IDEMPOTENCY_KEY_REQUIRED."),
      "403": err("403 FORBIDDEN — missing platform ops grant."),
      "409": err("409 TOPUP_FAILED (unknown/other-tenant top-up, not pending, no licensed provider, confirmation already in progress, or the provider did not confirm — the top-up is then \"failed\") or BALANCE_MISMATCH (provider amount/currency differs; nothing is credited and the top-up stays pending for reconciliation)."),
      "503": err("503 WALLET_DISABLED — wallet kill-switch is off."),
    },
  },

  "POST /api/v1/wallet/payouts": {
    summary: "Request a payout to a verified destination (fresh step-up; funds held)",
    parameters: [idemHeaderParam],
    requestBody: jsonBody({
      type: "object",
      required: ["walletId", "amountMinor", "destinationRef"],
      properties: {
        walletId: walletIdBodyField,
        amountMinor: amountMinorField(),
        destinationRef: destinationIdField,
        idempotencyKey: idemKeyField,
      },
    }, "Step-up freshness and destination verification are read from " +
       "the session/server state only: body fields claiming either " +
       "(stepUpVerified, destinationOwnershipVerified, verified) are ignored."),
    responses: {
      "201": ok(
        "Payout requested; the amount moved from available to held. " +
        "An idempotent replay returns the same payout in its current state.",
        payout),
      "400": err("400 INVALID_AMOUNT, VALIDATION_FAILED (destinationRef) or IDEMPOTENCY_KEY_REQUIRED."),
      "403": err("403 STEP_UP_REQUIRED (no step-up stamp within the last 5 minutes by default), DESTINATION_NOT_VERIFIED (destination not ops-verified for this account), or KYC_TIER_INSUFFICIENT."),
      "404": err("404 WALLET_NOT_FOUND — unknown, other-tenant or another owner's wallet."),
      "409": err("409 PAYOUT_REJECTED (no licensed provider), WALLET_FROZEN, WALLET_NOT_ACTIVE, LIMIT_EXCEEDED (per-transaction/daily), INSUFFICIENT_FUNDS, or IDEMPOTENCY_CONFLICT."),
      "503": err("503 WALLET_DISABLED — wallet kill-switch is off."),
    },
  },

  "POST /api/v1/wallet/payouts/:id/execute": {
    summary: "Ops: execute a requested payout through the provider",
    parameters: [idemHeaderParam],
    requestBody: jsonBody({
      type: "object",
      properties: { idempotencyKey: idemKeyField },
    }, "No other body fields are read."),
    responses: {
      "200": ok(
        "Payout after the provider attempt: \"settled\" on success, or " +
        "\"failed\" with failureReason when the provider refused — the " +
        "hold is released back to available either way it is not " +
        "settled, and a provider failure is this 200, not an HTTP " +
        "error. Replaying a settled payout, or calling while execution " +
        "is in flight, returns the payout as-is.",
        payout),
      "400": err("400 IDEMPOTENCY_KEY_REQUIRED."),
      "403": err("403 FORBIDDEN — missing platform ops grant."),
      "409": err("409 PAYOUT_REJECTED — unknown/other-tenant payout, not in \"requested\" state, or no licensed provider."),
      "503": err("503 WALLET_DISABLED — wallet kill-switch is off."),
    },
  },

  "POST /api/v1/wallet/payouts/:id/reject": {
    summary: "Ops: reject a requested payout (hold released to available)",
    parameters: [idemHeaderParam],
    requestBody: jsonBody({
      type: "object",
      properties: { idempotencyKey: idemKeyField },
    }, "No other body fields are read; no rejection reason is accepted."),
    responses: {
      "200": ok("Payout rejected (replaying an already-rejected payout returns it as-is).", payout),
      "400": err("400 IDEMPOTENCY_KEY_REQUIRED."),
      "403": err("403 FORBIDDEN — missing platform ops grant."),
      "409": err("409 PAYOUT_REJECTED — unknown/other-tenant payout, not in \"requested\" state, or execution in flight."),
      "503": err("503 WALLET_DISABLED — wallet kill-switch is off."),
    },
  },

  "GET /api/v1/wallet/points": {
    summary: "Points balance of a wallet (points are not money)",
    parameters: [walletIdQueryParam],
    responses: {
      "200": ok("Points balance.", obj(["walletId", "points"], {
        walletId: str(),
        points: int({ minimum: 0 }),
      })),
      "400": err("400 VALIDATION_FAILED — walletId missing, blank or over 128 chars."),
      "404": err("404 WALLET_NOT_FOUND — unknown, other-tenant or another owner's wallet (indistinguishable)."),
    },
  },

  "POST /api/v1/wallet/points/earn": {
    summary: "Platform: issue points to a wallet (rewards engine action)",
    parameters: [idemHeaderParam],
    requestBody: jsonBody({
      type: "object",
      required: ["walletId", "points", "reason"],
      properties: {
        walletId: walletIdBodyField,
        points: pointsField,
        reason: reasonIdField,
        idempotencyKey: idemKeyField,
      },
    }),
    responses: {
      "200": ok("The wallet's full balance after issuing (money amounts unchanged).", walletBalance),
      "400": err("400 VALIDATION_FAILED (points or reason) or IDEMPOTENCY_KEY_REQUIRED."),
      "403": err("403 FORBIDDEN — missing platform points/ops grant; the owner cannot mint their own points."),
      "404": err("404 WALLET_NOT_FOUND — unknown or other-tenant wallet (ownership is not required; this is a system action)."),
      "409": err("409 WALLET_NOT_ACTIVE (closed wallet) or IDEMPOTENCY_CONFLICT. Frozen and pending-provider wallets can still earn points."),
      "503": err("503 WALLET_DISABLED — wallet kill-switch is off."),
    },
  },

  "POST /api/v1/wallet/points/spend": {
    summary: "Spend points from the owner's wallet",
    parameters: [idemHeaderParam],
    requestBody: jsonBody({
      type: "object",
      required: ["walletId", "points", "reason"],
      properties: {
        walletId: walletIdBodyField,
        points: pointsField,
        reason: reasonIdField,
        idempotencyKey: idemKeyField,
      },
    }),
    responses: {
      "200": ok("The wallet's full balance after spending.", walletBalance),
      "400": err("400 VALIDATION_FAILED (points or reason) or IDEMPOTENCY_KEY_REQUIRED."),
      "404": err("404 WALLET_NOT_FOUND — unknown, other-tenant or another owner's wallet."),
      "409": err("409 POINTS_INSUFFICIENT, WALLET_FROZEN, WALLET_NOT_ACTIVE (closed wallet), or IDEMPOTENCY_CONFLICT. A pending-provider wallet can still spend points."),
      "503": err("503 WALLET_DISABLED — wallet kill-switch is off."),
    },
  },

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

  // ---- institution onboarding (Wave 23) -----------------------------------
  "POST /api/v1/institution/onboarding/preview": {
    summary: "Preview onboarding structure (dry run; commits nothing)",
    requestBody: jsonBody({
      type: "object",
      required: ["type", "name"],
      properties: onboardingProperties,
    }, "Unknown fields are ignored (the handler allowlists the " +
       "onboarding fields); tenant/actor/role fields in the body are " +
       "never read."),
    responses: {
      "200": ok(
        "Exact counts and codes onboarding would create.",
        obj(["type", "academicYear", "counts", "classes", "terms"], {
          type: { type: "string", enum: institutionTypes },
          academicYear: int({ minimum: 2000, maximum: 2100 }),
          counts: institutionCounts,
          classes: {
            type: "array",
            items: obj(["code", "nameEn", "nameBn", "stage", "sections"], {
              code: str(), nameEn: str(), nameBn: str(), stage: str(),
              sections: { type: "array", items: str() },
            }),
          },
          terms: {
            type: "array",
            items: obj(["code", "nameEn", "nameBn", "ordinal", "academicYear", "startsOn", "endsOn"], {
              code: str(), nameEn: str(), nameBn: str(),
              ordinal: int({ minimum: 1 }),
              academicYear: int({ minimum: 2000, maximum: 2100 }),
              startsOn: str({ format: "date" }), endsOn: str({ format: "date" }),
            }),
          },
        })),
      "400": err("400 VALIDATION (field bounds, unknown class/unit codes, section/term rules, structure caps: 500 classes / 2000 sections / 10000 class-subject links) or INVALID_TYPE (non-education type)."),
    },
  },

  "POST /api/v1/institution/onboarding": {
    summary: "Onboard the tenant's institution (auto-creates classes/sections/subjects/terms)",
    parameters: [{
      name: "Idempotency-Key", in: "header", required: false,
      description:
        "Alternative to the body's idempotencyKey (header wins). One " +
        "of the two is required; 8-128 chars after trimming.",
      schema: { type: "string", minLength: 8, maxLength: 128 },
    }],
    requestBody: jsonBody({
      type: "object",
      required: ["type", "name", "idempotencyKey"],
      properties: {
        ...onboardingProperties,
        idempotencyKey: str({
          minLength: 8, maxLength: 128,
          description:
            "8-128 chars after trimming, in the Idempotency-Key header " +
            "or this field. Same key + same payload replays the " +
            "existing result with 200 and duplicate: true; the stored " +
            "key/fingerprint never leave the server.",
        }),
      },
    }, "One institution per tenant, created atomically (whole " +
       "structure or nothing). Unknown fields are ignored; " +
       "tenant/actor/role fields in the body are never read."),
    responses: {
      "201": ok(
        "Institution onboarded with its full structure.",
        obj(["institution", "counts", "classes", "terms", "duplicate"], {
          institution: institutionRecord,
          counts: institutionCounts,
          classes: { type: "array", items: institutionClass },
          terms: { type: "array", items: institutionTerm },
          duplicate: { const: false },
        })),
      "200": ok(
        "Idempotent replay of the original onboarding (same key + " +
        "same payload); duplicate: true, current structure returned.",
        obj(["institution", "counts", "classes", "terms", "duplicate"], {
          institution: institutionRecord,
          counts: institutionCounts,
          classes: { type: "array", items: institutionClass },
          terms: { type: "array", items: institutionTerm },
          duplicate: { const: true },
        })),
      "400": err("400 VALIDATION (field bounds, unknown class/unit codes, section/term rules, structure caps, or a missing/short idempotency key) or INVALID_TYPE."),
      "403": err("403 FORBIDDEN — only the tenant owner/admin can onboard."),
      "409": err("409 ALREADY_ONBOARDED (tenant already has an institution under a different key; edit structure instead) or IDEMPOTENCY_CONFLICT (same key, different payload)."),
      "503": err("503 MODULE_DISABLED — institution onboarding kill-switch is off."),
    },
  },

  // ---- exam attempt (Wave 23) ---------------------------------------------
  "POST /api/v1/exams/:id/attempts": {
    summary: "Start (or resume) the student's attempt at a published exam",
    requestBody: jsonBody({ type: "object", properties: {} },
      "No body fields are read: the student is the session account and " +
      "the tenant is the session-bound tenant. An empty JSON object " +
      "(or empty body) is the whole request."),
    responses: {
      "201": ok(
        "Attempt in progress. If the student already has an open " +
        "attempt it is returned (resumed), never duplicated — still 201.",
        examAttempt),
      "400": err("400 VALIDATION — exam id does not match the id shape."),
      "404": err("404 NOT_FOUND — exam not found in this tenant."),
      "409": err("409 ATTEMPT_LIMIT — the student already used all maxAttempts."),
      "422": err("422 EXAM_NOT_OPEN (exam not published, or not started yet) or EXAM_CLOSED (exam window has ended)."),
      "503": err("503 MODULE_DISABLED — exam attempts kill-switch is off."),
    },
  },

  "POST /api/v1/exams/attempts/:attemptId/submit": {
    summary: "Submit the student's answers (MCQ auto-marked; CQ honestly pending)",
    parameters: [{
      name: "Idempotency-Key", in: "header", required: false,
      description:
        "Alternative to the body's idempotencyKey (header wins). " +
        "Optional, but without the same key a resubmission is " +
        "409 ALREADY_SUBMITTED instead of a duplicate replay.",
      schema: { type: "string" },
    }],
    requestBody: jsonBody({
      type: "object",
      properties: {
        answers: {
          type: ["array", "null"], maxItems: 500,
          description:
            "At most one entry per question; questions may be omitted " +
            "(blank). Absent or null submits a blank attempt. Unknown " +
            "fields inside an answer, unknown question/option/part " +
            "ids, duplicates, partResponses on an MCQ and " +
            "selectedOptionIds on a CQ are all validation errors. " +
            "selectedOptionIds absent/null means blank; partResponses " +
            "absent/null means no responses.",
          items: {
            type: "object",
            required: ["questionId"],
            additionalProperties: false,
            properties: {
              questionId: examIdField,
              selectedOptionIds: {
                type: ["array", "null"], items: examIdField, uniqueItems: true,
                description: "MCQ only.",
              },
              partResponses: {
                type: ["object", "null"],
                additionalProperties: { type: "string", maxLength: 50000 },
                description: "CQ only: part id to response text (<= 50000 chars each).",
              },
            },
          },
        },
        idempotencyKey: str({
          description:
            "Optional replay key (header or this field). Resubmitting " +
            "with the same key and the same answers returns " +
            "status \"duplicate\" — even after the exam closes; the " +
            "same key with different answers is IDEMPOTENCY_CONFLICT.",
        }),
      },
    }, "The attempt must be the student's own; body student/tenant " +
       "fields are never read."),
    responses: {
      "200": ok(
        "Submitted attempt with its computed result. While answered " +
        "CQ parts await a human marker the result is pending_marking " +
        "with null totals — no mark is invented.",
        obj(["status", "attempt", "result"], {
          status: { type: "string", enum: ["submitted", "duplicate"] },
          attempt: examAttempt,
          result: examResult,
        })),
      "400": err("400 VALIDATION — answers malformed (see the answers field), or attempt id shape."),
      "404": err("404 NOT_FOUND — attempt unknown or another student's (indistinguishable)."),
      "409": err("409 ALREADY_SUBMITTED (resubmission without the original idempotency key; answers cannot be changed) or IDEMPOTENCY_CONFLICT (same key, different answers)."),
      "422": err("422 EXAM_CLOSED or LATE_SUBMISSION (past endsAt + graceMinutes; the attempt is left in progress, not accepted)."),
      "503": err("503 MODULE_DISABLED — exam attempts kill-switch is off."),
    },
  },

  // ---- fees invoice / collection (Wave 23) --------------------------------
  "POST /api/v1/fees/invoices": {
    summary: "Create a draft fee invoice (from a plan, or explicit items)",
    parameters: [feesIdemHeaderParam],
    requestBody: jsonBody({
      type: "object",
      required: ["payerAccountId", "periodLabel", "dueDate"],
      properties: {
        payerAccountId: str({
          minLength: 1, maxLength: 128,
          description: "The payer the invoice is for (a target, never the caller). Trimmed, <= 128 chars.",
        }),
        feePlanId: nullableStr({
          description:
            "When a non-empty string, items and currency come from " +
            "this active fee plan and body items/currency are ignored. " +
            "Absent, null or \"\" means explicit items + currency are required.",
        }),
        items: {
          type: "array", minItems: 1, maxItems: 50, items: feeItemInput,
          description: "Fee heads, required without a feePlanId; codes unique within the invoice.",
        },
        currency: currencyField,
        periodLabel: str({ minLength: 1, maxLength: 64, description: "Trimmed, <= 64 chars, e.g. a month/term label." }),
        dueDate: str({
          format: "date", pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}$",
          description: "A real YYYY-MM-DD date.",
        }),
        idempotencyKey: feesIdemKeyField,
      },
    }, "Status-like body fields (status, paid, settledMinor, …) are " +
       "not forwarded by the handler and have no effect: status is " +
       "always server-derived."),
    responses: {
      "201": ok(
        "Draft invoice (no invoice number until issued). An " +
        "idempotent replay returns the current view with duplicate: true.",
        feesInvoice),
      "400": err("400 INVALID_INPUT (payer/period/dueDate/items/idempotency key), INVALID_AMOUNT, INVALID_CURRENCY or AMOUNT_OVERFLOW (item total beyond the safe-integer range)."),
      "403": err("403 FORBIDDEN — staff role required (owner/admin/accountant)."),
      "404": err("404 NOT_FOUND — fee plan not found in this tenant."),
      "409": err("409 IDEMPOTENCY_CONFLICT — key already used with a different invoice payload."),
      "422": err("422 PLAN_INACTIVE — the fee plan is deactivated."),
      "503": err("503 MODULE_DISABLED — fees invoicing kill-switch is off."),
    },
  },

  "POST /api/v1/fees/invoices/generate": {
    summary: "Bulk-generate issued invoices for a plan + period (skips existing)",
    requestBody: jsonBody({
      type: "object",
      required: ["feePlanId", "periodLabel", "dueDate", "payerAccountIds"],
      properties: {
        feePlanId: str({ description: "Active fee plan in this tenant." }),
        periodLabel: str({ minLength: 1, maxLength: 64, description: "Trimmed, <= 64 chars." }),
        dueDate: str({
          format: "date", pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}$",
          description: "A real YYYY-MM-DD date.",
        }),
        payerAccountIds: {
          type: "array", minItems: 1, maxItems: 1000,
          items: str({ minLength: 1, maxLength: 128, description: "Trimmed, <= 128 chars." }),
          description: "1-1000 payers; duplicates are deduplicated after trimming.",
        },
      },
    }, "No idempotency key is read: re-running skips payers who " +
       "already have a live invoice for this plan+period."),
    responses: {
      "201": ok(
        "Created invoices are issued immediately (invoice numbers " +
        "assigned); skipped payers already had one.",
        obj(["created", "skipped"], {
          created: { type: "array", items: feesInvoice },
          skipped: {
            type: "array",
            items: obj(["payerAccountId", "invoiceId", "reason"], {
              payerAccountId: str(),
              invoiceId: str(),
              reason: { const: "already_exists" },
            }),
          },
        })),
      "400": err("400 INVALID_INPUT — period/dueDate/payer list bounds."),
      "403": err("403 FORBIDDEN — staff role required (owner/admin/accountant)."),
      "404": err("404 NOT_FOUND — fee plan not found in this tenant."),
      "422": err("422 PLAN_INACTIVE — the fee plan is deactivated."),
      "503": err("503 MODULE_DISABLED — fees invoicing kill-switch is off."),
    },
  },

  "GET /api/v1/fees/invoices": {
    summary: "List fee invoices (staff see the tenant's; a payer only their own)",
    parameters: [
      queryParam("payerAccountId", { type: "string" },
        "Optional payer filter (exact match)."),
      queryParam("effectiveStatus", {
        type: "string",
        enum: ["draft", "issued", "partially_paid", "paid", "overdue", "void", "waived"],
      }, "Optional effective-status filter; any other value is 400 INVALID_INPUT."),
    ],
    responses: {
      "200": ok("Invoices in creation order, unpaginated.", obj(["invoices"], {
        invoices: { type: "array", items: feesInvoice },
      })),
      "400": err("400 INVALID_INPUT — unknown effectiveStatus."),
    },
  },

  "GET /api/v1/fees/invoices/:id": {
    summary: "Get one fee invoice (staff, or the payer themselves)",
    responses: {
      "200": ok("The invoice view with derived amounts/status.", feesInvoice),
      "404": err("404 NOT_FOUND — unknown, other-tenant, or another payer's invoice (indistinguishable)."),
    },
  },

  "POST /api/v1/fees/invoices/:id/issue": {
    summary: "Issue a draft invoice (assigns its FEE- number)",
    requestBody: jsonBody({ type: "object", properties: {} },
      "No body fields are read."),
    responses: {
      "200": ok("Issued invoice with invoiceNumber and issuedAt set.", feesInvoice),
      "403": err("403 FORBIDDEN — staff role required (owner/admin/accountant)."),
      "404": err("404 NOT_FOUND — unknown or other-tenant invoice."),
      "422": err("422 INVALID_STATE — only a draft invoice can be issued."),
      "503": err("503 MODULE_DISABLED — fees invoicing kill-switch is off."),
    },
  },

  "POST /api/v1/fees/invoices/:id/collections": {
    summary: "Record a collection against an invoice (settles only on proof)",
    parameters: [feesIdemHeaderParam],
    requestBody: jsonBody({
      type: "object",
      required: ["method", "amountMinor", "reference"],
      properties: {
        method: {
          type: "string",
          enum: ["cash", "bank_transfer", "mobile_banking_manual", "gateway"],
          description:
            "Manual methods record as pending_verification until a " +
            "different staff member verifies them; \"gateway\" settles " +
            "only through the configured payment verifier's exact " +
            "amount+currency echo.",
        },
        amountMinor: amountMinorField(
          "Positive safe integer in minor units; must not exceed " +
          "outstanding minus pending collections (no overpayment/credit)."),
        reference: str({
          minLength: 1, maxLength: 128,
          description: "Receipt/transaction reference. Trimmed, <= 128 chars.",
        }),
        idempotencyKey: feesIdemKeyField,
      },
    }, "Currency comes from the invoice. Status-like body fields are " +
       "not forwarded and have no effect. Retrying an unsettled " +
       "gateway collection with the same key re-checks proof on the " +
       "same record instead of creating a second one."),
    responses: {
      "201": ok(
        "Collection with the invoice view. A manual collection is " +
        "pending_verification and the invoice is not paid by it; a " +
        "gateway collection is settled/quarantined/failed/pending " +
        "exactly as the proof stands.",
        feesCollectionWithInvoice),
      "400": err("400 INVALID_INPUT (method/reference/idempotency key) or INVALID_AMOUNT."),
      "403": err("403 FORBIDDEN — staff role required (owner/admin/accountant)."),
      "404": err("404 NOT_FOUND — unknown or other-tenant invoice."),
      "409": err("409 OVERPAYMENT (exceeds outstanding minus pending) or IDEMPOTENCY_CONFLICT."),
      "422": err("422 INVALID_STATE — collections need an issued/partially_paid invoice."),
      "502": err("502 PROVIDER_ERROR — gateway verification threw; the collection stays pending_verification."),
      "503": err("503 PROVIDER_NOT_CONFIGURED (gateway method with no verifier configured; nothing was collected) or MODULE_DISABLED."),
    },
  },

  "GET /api/v1/fees/collections/:id": {
    summary: "Get one collection (staff, or the invoice's payer)",
    responses: {
      "200": ok("The collection record.", feesCollection),
      "404": err("404 NOT_FOUND — unknown, other-tenant, or another payer's collection (indistinguishable)."),
    },
  },

  "POST /api/v1/fees/collections/:id/verify": {
    summary: "Verify a manual collection (four-eyes: not the recorder)",
    requestBody: jsonBody({ type: "object", properties: {} },
      "No body fields are read."),
    responses: {
      "200": ok(
        "Settled collection with receipt number, plus the invoice " +
        "view (paid only when settled collections cover the payable amount).",
        feesCollectionWithInvoice),
      "403": err("403 FORBIDDEN (staff role required) or FOUR_EYES_REQUIRED (the recorder cannot verify their own collection)."),
      "404": err("404 NOT_FOUND — unknown or other-tenant collection."),
      "422": err("422 INVALID_STATE — gateway collections settle only on gateway proof, or the collection is not pending_verification."),
      "503": err("503 MODULE_DISABLED — fees module kill-switch is off."),
    },
  },

  "POST /api/v1/fees/collections/:id/verify-gateway": {
    summary: "Re-check gateway proof for a pending/quarantined gateway collection",
    requestBody: jsonBody({ type: "object", properties: {} },
      "No body fields are read; proof comes from the configured payment verifier."),
    responses: {
      "200": ok(
        "Collection after the proof check: settled on an exact " +
        "amount+currency echo, quarantined on a mismatch, failed on " +
        "a gateway failure report, otherwise still pending. Plus the invoice view.",
        feesCollectionWithInvoice),
      "403": err("403 FORBIDDEN — staff role required (owner/admin/accountant)."),
      "404": err("404 NOT_FOUND — unknown or other-tenant collection."),
      "422": err("422 INVALID_STATE — only gateway collections, and only while pending_verification/quarantined."),
      "502": err("502 PROVIDER_ERROR — gateway verification threw; the collection stays pending_verification."),
      "503": err("503 PROVIDER_NOT_CONFIGURED (no payment verifier configured) or MODULE_DISABLED."),
    },
  },

});

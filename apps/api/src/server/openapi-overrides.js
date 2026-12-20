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
 * Wave 24 Dev2 batch (41 more operations, same rule):
 *   community routes.ts body picks/String() coercions, groups.ts /
 *            posts.ts / qa.ts bounds + returns, types.ts shapes
 *            (epoch-ms integer timestamps, not date-time),
 *            errors.ts status map, store.ts rate limits,
 *            service.ts kill-switch gates.
 *   chat     comms-wiring.js route picks + error status mapping,
 *            service.js views/bounds/defaults (body 4000, group
 *            name 120, 500 members, 6 default reactions),
 *            directory.js requireId (<=200), kill-switch/rate-limit.
 *   support  routes.js picks, service.js ticketView/stats + state
 *            machine, validation.js bounds, states.js vocabularies,
 *            sla.js leg states, errors.js status defaults.
 *   notifications comms-wiring.js picks/clamps/in_app-only enqueue,
 *            service.js enqueue/inbox/delivery shapes, preferences.js
 *            merge validation, templates.js locales/categories,
 *            store.js stats.
 *   wiring   server/comms-wiring.js (tenant-member gate, actor/role
 *            derivation, body allowlists, spoof-key stripping).
 *
 * Wave 25 Dev2 batch (45 more operations, same rule):
 *   learning routes.ts picks + service.ts course/lesson/enrollment/
 *            progress, validation.ts bounds, errors.ts status map,
 *            state-machines.ts transitions; content-wiring.js tenant
 *            gates + membership-derived roles.
 *   courses  routes.js allowlists + error status map, service.js
 *            course/lesson/enrolment shapes + Boolean() coercions,
 *            validation.js bounds, kill-switch.js flags.
 *   books    routes.js query coercions (Number()/trunc/clamp, exact
 *            "true"), service.js publicBook/toc/access + paid gate,
 *            access.js entitlement decision.
 *   shop     routes.js allowlists + public/own redaction + order
 *            views, service.js shop/product/checkout/order shapes,
 *            validation.js (currency uppercased, physical fields
 *            rejected), escrow.js status vocabularies.
 *
 * Wave 26 Dev2 batch (62 more operations, same rule):
 *   freelance routes.js picks + physical-field forwarding, service.js
 *            gig/proposal/contract/milestone shapes, catalog.js
 *            categories/digital-only, validation.js bounds.
 *   creator  routes.js picks + secret forwarding, service.js profile/
 *            tier/content/payout shapes + locked-body view, catalog.js
 *            kinds/categories/misleading-claim guard.
 *   portfolio routes.js picks + provenance forwarding, service.js
 *            snapshot/CV-export shapes, catalog.js slug/provenance.
 *   jobs     routes.js picks + forbidden-field forwarding, service.js
 *            employer/job/application views + pipeline, catalog.js
 *            remote-only categories.
 *   booking  routes.js picks, service.js offering/slot/booking views
 *            + hold/refund state machines, validation.js bounds.
 *   wiring   server/marketplace-wiring.js (no escrow verifier, no
 *            entitlement lookup, no institution resolver, no booking
 *            paymentVerifier/refundProcessor injected by default).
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

const registerAcceptanceData = obj(
  ["accepted", "emailVerified", "verificationDelivery", "terms"],
  {
    accepted: { const: true },
    emailVerified: { const: false },
    verificationDelivery: acceptanceData.properties.verificationDelivery,
    terms: obj(["version", "placeholder", "consentKind", "contentHash"], {
      version: str({ minLength: 1, maxLength: 64 }),
      placeholder: { type: "boolean" },
      consentKind: {
        type: "string",
        enum: ["placeholder-consent", "terms-consent"],
        description:
          "\"placeholder-consent\" while no approved legal text is " +
          "published for the version; \"terms-consent\" only for a " +
          "hash-pinned published version.",
      },
      contentHash: {
        type: ["string", "null"],
        pattern: "^sha256:[0-9a-f]{64}$",
        description: "SHA-256 pin of the consented text; null while placeholder.",
      },
    }),
  },
);

const registerOverride = {
  summary: "Register an account (202 acceptance; email verification follows)",
  requestBody: jsonBody(registerRequest,
    "Unknown fields are ignored. The response is identical for a fresh " +
    "and a duplicate email/phone, so it cannot reveal existing accounts."),
  responses: {
    "202": ok(
      "Registration accepted; account is pending email verification. " +
      "terms names the consent presented: while the effective version " +
      "is a placeholder it is placeholder-consent with contentHash " +
      "null, never consent to published legal text (SEC-36).",
      registerAcceptanceData),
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

// ---- community (Wave 24) --------------------------------------------------
// Timestamps in this module are epoch-millisecond integers (types.ts),
// never ISO strings — the schemas say integer, not date-time.

const bool = (extra = {}) => ({ type: "boolean", ...extra });
const epochMs = (extra = {}) => int({ minimum: 0, description: "Epoch milliseconds.", ...extra });
const nullableEpochMs = () => ({ type: ["integer", "null"], minimum: 0, description: "Epoch milliseconds or null." });
const countMap = (description) => ({
  type: "object", additionalProperties: { type: "integer", minimum: 0 },
  ...(description ? { description } : {}),
});
const pageOf = (item) => obj(["items", "total", "page", "pageSize"], {
  items: { type: "array", items: item },
  total: int({ minimum: 0 }),
  page: int({ minimum: 1 }),
  pageSize: int({ minimum: 1, maximum: 100 }),
});
const pageParams = [
  queryParam("page", { type: "string" },
    "Page number, read with Number(); a non-integer or <1 value is coerced to page 1, never an error."),
  queryParam("pageSize", { type: "string" },
    "Page size, read with Number(); default 20, integers are clamped to 1-100, non-integers fall back to 20."),
];

const communityGroup = obj(
  ["id", "slug", "name", "description", "kind", "visibility", "joinPolicy",
   "commentsEnabled", "ownerId", "memberCount", "createdAt", "updatedAt", "archivedAt"],
  {
    id: str(), slug: str(), name: str(), description: str(),
    kind: { type: "string", enum: ["group", "channel"] },
    visibility: { type: "string", enum: ["public", "private"] },
    joinPolicy: { type: "string", enum: ["open", "approval", "invite_only"] },
    commentsEnabled: {
      description:
        "Boolean in normal use. Create stores the sent value " +
        "uncoerced, so a non-boolean sent at creation is echoed " +
        "here until a PATCH coerces it to boolean.",
    },
    ownerId: str(),
    memberCount: int({ minimum: 0, description: "Active members only." }),
    createdAt: epochMs(), updatedAt: epochMs(), archivedAt: nullableEpochMs(),
  },
);

const communityMembership = obj(
  ["groupId", "userId", "role", "status", "joinedAt", "decidedBy", "banReason"],
  {
    groupId: str(), userId: str(),
    role: { type: "string", enum: ["owner", "admin", "member"] },
    status: { type: "string", enum: ["active", "pending", "banned"] },
    joinedAt: epochMs(), decidedBy: nullableStr(), banReason: str(),
  },
);

const communityPost = obj(
  ["id", "groupId", "authorId", "body", "pinned", "editCount", "commentCount",
   "reactionCounts", "createdAt", "updatedAt", "removedAt", "removedBy", "removalReason"],
  {
    id: str(), groupId: str(), authorId: str(),
    body: str({ description: "Blanked to \"\" on removal; the tombstone row remains." }),
    pinned: bool(), editCount: int({ minimum: 0 }), commentCount: int({ minimum: 0 }),
    reactionCounts: countMap("Reaction type to count; only types present appear."),
    createdAt: epochMs(), updatedAt: epochMs(),
    removedAt: nullableEpochMs(), removedBy: nullableStr(), removalReason: str(),
  },
);

const communityComment = obj(
  ["id", "postId", "groupId", "authorId", "parentCommentId", "body", "editCount",
   "reactionCounts", "createdAt", "updatedAt", "removedAt", "removedBy", "removalReason"],
  {
    id: str(), postId: str(), groupId: str(), authorId: str(),
    parentCommentId: nullableStr({ description: "One reply level only." }),
    body: str({ description: "Blanked to \"\" on removal." }),
    editCount: int({ minimum: 0 }),
    reactionCounts: countMap("Reaction type to count; only types present appear."),
    createdAt: epochMs(), updatedAt: epochMs(),
    removedAt: nullableEpochMs(), removedBy: nullableStr(), removalReason: str(),
  },
);

const communityReaction = obj(
  ["targetType", "targetId", "userId", "type", "createdAt"],
  {
    targetType: { type: "string", enum: ["post", "comment"] },
    targetId: str(), userId: str(),
    type: { type: "string", enum: ["like", "love", "insightful", "celebrate", "support"] },
    createdAt: epochMs(),
  },
);

const communityQuestion = obj(
  ["id", "groupId", "authorId", "title", "body", "tags", "acceptedAnswerId",
   "answerCount", "score", "createdAt", "updatedAt", "removedAt", "removedBy"],
  {
    id: str(), groupId: str(), authorId: str(), title: str(), body: str(),
    tags: { type: "array", items: str(), maxItems: 5 },
    acceptedAnswerId: nullableStr(),
    answerCount: int({ minimum: 0 }),
    score: int({ description: "Upvotes minus downvotes; may be negative." }),
    createdAt: epochMs(), updatedAt: epochMs(),
    removedAt: nullableEpochMs(), removedBy: nullableStr(),
  },
);

const communityAnswer = obj(
  ["id", "questionId", "groupId", "authorId", "body", "score",
   "createdAt", "updatedAt", "removedAt", "removedBy"],
  {
    id: str(), questionId: str(), groupId: str(), authorId: str(), body: str(),
    score: int({ description: "Upvotes minus downvotes; may be negative." }),
    createdAt: epochMs(), updatedAt: epochMs(),
    removedAt: nullableEpochMs(), removedBy: nullableStr(),
  },
);

// Body text the handler coerces with String(body ?? "") before the
// service trims and bounds it: a JSON number/object is stringified,
// only missing/null/blank/over-long is a validation error.
const coercedBodyField = (maxLength) => str({
  minLength: 1, maxLength,
  description:
    `Trimmed, 1-${maxLength} chars after trimming. The handler ` +
    "coerces with String(value ?? \"\"), so a non-string JSON value " +
    "is stringified rather than rejected for its type.",
});

// ---- chat (Wave 24) -------------------------------------------------------

const chatIdField = (description) => str({
  minLength: 1, maxLength: 200,
  description: description ?? "Non-blank id string, <= 200 chars (requireId).",
});

const chatParticipant = obj(["userId", "role", "joinedAt", "muted"], {
  userId: str(),
  role: { type: "string", enum: ["owner", "admin", "member"] },
  joinedAt: dateTime(), muted: bool(),
});

const chatConversationProps = {
  id: str(), tenantId: str(),
  kind: { type: "string", enum: ["direct", "group"] },
  name: nullableStr({ description: "Group name; null for direct conversations." }),
  sharedGroupId: nullableStr({
    description: "Community group that authorised a direct chat; null for group chats.",
  }),
  createdBy: str(), createdAt: dateTime(), archivedAt: nullableDateTime(),
  lastSeq: int({ minimum: 0 }),
  lastMessageAt: nullableDateTime(),
  participantIds: { type: "array", items: str(), description: "Active participants, sorted." },
  participants: { type: "array", items: chatParticipant },
  unreadCount: int({ minimum: 0, description: "For the caller; blocked authors' messages excluded." }),
  muted: bool({ description: "For the caller." }),
};
const chatConversationRequired = Object.keys(chatConversationProps);
const chatConversation = obj(chatConversationRequired, chatConversationProps);
const chatConversationListItem = obj(
  [...chatConversationRequired, "lastMessage"],
  {
    ...chatConversationProps,
    lastMessage: {
      type: ["object", "null"],
      required: ["id", "authorId", "body", "at"],
      properties: {
        id: str(), authorId: str(), body: str(), at: dateTime(),
      },
      additionalProperties: false,
      description:
        "Latest visible message the caller may see (never held, " +
        "deleted or blocked-author content); null when none.",
    },
  },
);

const chatMessage = obj(
  ["id", "conversationId", "tenantId", "seq", "authorId", "status", "body",
   "replyToId", "clientMessageId", "createdAt", "visibleAt", "editedAt",
   "editCount", "deletedAt", "deletedBy", "reactions", "myReactions", "readBy"],
  {
    id: str(), conversationId: str(), tenantId: str(),
    seq: int({ minimum: 1, description: "Per-conversation sequence, from 1." }),
    authorId: str(),
    status: { type: "string", enum: ["visible", "held", "rejected", "deleted"] },
    body: nullableStr({
      description:
        "Null tombstone for deleted/rejected messages (moderators " +
        "still see the retained body in moderation views).",
    }),
    replyToId: nullableStr(), clientMessageId: nullableStr(),
    createdAt: dateTime(), visibleAt: nullableDateTime(),
    editedAt: nullableDateTime(), editCount: int({ minimum: 0 }),
    deletedAt: nullableDateTime(), deletedBy: nullableStr(),
    reactions: countMap("Emoji to count; only emoji present appear."),
    myReactions: { type: "array", items: str(), description: "Emoji the caller reacted with." },
    readBy: {
      type: "array",
      items: obj(["userId", "readAt"], { userId: str(), readAt: dateTime() }),
      description: "Only participants who actually marked read past this message.",
    },
    holdReason: str({
      description:
        "Present only while status is \"held\": \"under_review\" for " +
        "the author, the real trigger for moderators.",
    }),
    editHistory: {
      type: "array",
      items: obj(["body", "at"], { body: str(), at: dateTime() }),
      description: "Present only in moderator views, never for participants.",
    },
  },
);

const chatBodyField = str({
  minLength: 1, maxLength: 4000,
  description:
    "Trimmed, 1-4000 chars after trimming (default maxBodyLength). " +
    "A non-string value is 400 INVALID_BODY, never coerced.",
});

// ---- support (Wave 24) ----------------------------------------------------

const supportIdField = (description) => str({
  minLength: 1, maxLength: 128, pattern: "^\\S+$",
  description: description ??
    "Id string, 1-128 chars, no whitespace/control characters.",
});
const supportPriorities = ["low", "normal", "high", "urgent"];
const supportStates = ["new", "open", "pending_customer", "on_hold", "resolved", "closed"];
const supportTagsField = {
  type: "array", maxItems: 20,
  items: str({ pattern: "^[a-z0-9][a-z0-9_-]{0,39}$" }),
  description:
    "At most 20 lowercase slug tags (<= 40 chars each); duplicates " +
    "are deduplicated. Absent or null means no tags.",
};
const supportAttachment = {
  type: "object",
  required: ["name", "sizeBytes", "contentType"],
  properties: {
    name: str({ minLength: 1, maxLength: 255, description: "Trimmed, 1-255 chars." }),
    sizeBytes: int({ minimum: 0, maximum: 26214400, description: "0 to 25 MiB." }),
    contentType: str({
      minLength: 3, maxLength: 127, pattern: "^[\\w.+-]+/[\\w.+-]+$",
      description: "MIME shape type/subtype.",
    }),
    storageKey: supportIdField("Optional host storage reference."),
  },
  description:
    "Attachment reference only: this module does not upload, store, " +
    "scan or serve files. Unknown fields inside an attachment are ignored.",
};
const supportAttachmentsField = {
  type: ["array", "null"], maxItems: 10, items: supportAttachment,
  description: "At most 10 references; absent or null means none.",
};
const supportExpectedVersion = {
  type: ["integer", "null"],
  description:
    "Optimistic-concurrency guard: absent or null skips the check; " +
    "a value different from the ticket's current version is " +
    "409 VERSION_CONFLICT.",
};
const supportReasonField = (description) => ({
  type: ["string", "null"], minLength: 3, maxLength: 500,
  description: description ?? "Trimmed, 3-500 chars when given; null/absent means none.",
});

const supportMessage = obj(
  ["id", "authorId", "authorRole", "visibility", "body", "attachments",
   "viaMacroId", "createdAt"],
  {
    id: str(), authorId: str(),
    authorRole: { type: "string", enum: ["requester", "agent", "admin"] },
    visibility: { type: "string", enum: ["public", "internal"] },
    body: str(),
    attachments: { type: "array", items: supportAttachment },
    viaMacroId: nullableStr(),
    createdAt: dateTime(),
  },
);

const supportCsat = {
  type: ["object", "null"],
  required: ["rating", "comment", "submittedBy", "resolutionCycle", "submittedAt"],
  properties: {
    rating: int({ minimum: 1, maximum: 5 }),
    comment: nullableStr({ maxLength: 1000 }),
    submittedBy: str(),
    resolutionCycle: int({ minimum: 1 }),
    submittedAt: dateTime(),
  },
  additionalProperties: false,
};

const supportSlaLeg = obj(
  ["targetMinutes", "state", "dueAt", "remainingMs", "elapsedMs"],
  {
    targetMinutes: int({ minimum: 1 }),
    state: {
      type: "string",
      enum: ["met", "breached", "pending", "paused", "not_applicable"],
    },
    dueAt: nullableDateTime(),
    remainingMs: {
      type: ["integer", "null"],
      description: "Negative once breached; null when not_applicable.",
    },
    elapsedMs: { type: ["integer", "null"], description: "Excludes paused time." },
  },
);

const supportSlaPolicyEntry = obj(["firstResponseMinutes", "resolutionMinutes"], {
  firstResponseMinutes: int({ minimum: 1 }),
  resolutionMinutes: int({ minimum: 1 }),
});

// Requester view hides internal notes, events, csatHistory and the SLA
// policy snapshot; staff view adds the last three (optional below).
const supportTicket = obj(
  ["id", "tenantId", "requesterId", "subject", "category", "channel",
   "priority", "status", "assigneeId", "team", "tags", "createdAt",
   "updatedAt", "firstResponseAt", "resolvedAt", "closedAt", "reopenCount",
   "resolutionCycle", "escalationLevel", "version", "csat", "sla", "messages"],
  {
    id: str(), tenantId: str(), requesterId: str(), subject: str(),
    category: {
      type: "string",
      enum: ["general", "technical", "billing", "account", "abuse_report", "other"],
    },
    channel: { type: "string", enum: ["web", "email", "chat", "api", "phone"] },
    priority: { type: "string", enum: supportPriorities },
    status: { type: "string", enum: supportStates },
    assigneeId: nullableStr(), team: nullableStr(),
    tags: { type: "array", items: str() },
    createdAt: dateTime(), updatedAt: dateTime(),
    firstResponseAt: nullableDateTime(),
    resolvedAt: nullableDateTime(), closedAt: nullableDateTime(),
    reopenCount: int({ minimum: 0 }),
    resolutionCycle: int({ minimum: 1 }),
    escalationLevel: int({ minimum: 0 }),
    version: int({ minimum: 1 }),
    csat: supportCsat,
    sla: obj(["priority", "clockPaused", "pausedMs", "breached", "firstResponse", "resolution"], {
      priority: { type: "string", enum: supportPriorities },
      clockPaused: bool({ description: "True in pending_customer / on_hold." }),
      pausedMs: int({ minimum: 0 }),
      breached: bool(),
      firstResponse: supportSlaLeg,
      resolution: supportSlaLeg,
    }),
    messages: {
      type: "array", items: supportMessage,
      description: "Internal notes are present only in the staff view.",
    },
    csatHistory: {
      type: "array", items: supportCsat,
      description: "Staff view only: ratings archived by reopens.",
    },
    events: {
      type: "array",
      items: obj(["type", "at", "actorId", "details"], {
        type: str(), at: dateTime(), actorId: str(),
        details: { type: "object", additionalProperties: true },
      }),
      description: "Staff view only.",
    },
    slaPolicySnapshot: obj(supportPriorities, {
      low: supportSlaPolicyEntry, normal: supportSlaPolicyEntry,
      high: supportSlaPolicyEntry, urgent: supportSlaPolicyEntry,
    }),
  },
);

const supportCsatStats = obj(
  ["tenantId", "ratedCount", "eligibleCount", "average", "responseRate", "distribution"],
  {
    tenantId: str(),
    ratedCount: int({ minimum: 0 }),
    eligibleCount: int({ minimum: 0, description: "Tickets currently resolved/closed." }),
    average: {
      type: ["number", "null"],
      description: "Null (not 0) when nothing is rated yet.",
    },
    responseRate: {
      type: ["number", "null"],
      description: "rated/eligible, 0-1; null when none are eligible.",
    },
    distribution: obj(["1", "2", "3", "4", "5"], {
      "1": int({ minimum: 0 }), "2": int({ minimum: 0 }),
      "3": int({ minimum: 0 }), "4": int({ minimum: 0 }),
      "5": int({ minimum: 0 }),
    }),
  },
);

// ---- notifications (Wave 24) ----------------------------------------------

const notificationCategories = ["security", "transactional", "learning", "social", "marketing"];
const notificationChannels = ["in_app", "email", "sms", "push"];

const notificationPreferences = obj(
  ["locale", "channels", "categories", "quietHours"],
  {
    locale: { type: "string", enum: ["bn", "en"] },
    channels: obj(notificationChannels, {
      in_app: bool(), email: bool(), sms: bool(), push: bool(),
    }),
    categories: obj(notificationCategories, {
      security: bool(), transactional: bool(), learning: bool(),
      social: bool(), marketing: bool(),
    }),
    quietHours: obj(["enabled", "start", "end", "utcOffsetMinutes"], {
      enabled: bool(),
      start: str({ pattern: "^([01]\\d|2[0-3]):[0-5]\\d$", description: "HH:MM 24h local." }),
      end: str({ pattern: "^([01]\\d|2[0-3]):[0-5]\\d$", description: "HH:MM 24h local; must differ from start." }),
      utcOffsetMinutes: int({ minimum: -720, maximum: 840 }),
    }),
  },
);

const notificationInboxItem = obj(
  ["deliveryId", "notificationId", "templateId", "category", "subject",
   "body", "createdAt", "deliveredAt", "readAt"],
  {
    deliveryId: str(), notificationId: str(), templateId: str(),
    category: { type: "string", enum: notificationCategories },
    subject: str(), body: str(),
    createdAt: dateTime(), deliveredAt: dateTime(),
    readAt: nullableDateTime(),
  },
);

const notificationDelivery = obj(
  ["id", "notificationId", "tenantId", "userId", "channel", "status",
   "reason", "destination", "attempts", "nextAttemptAt", "provider",
   "providerMessageId", "sentAt", "deliveredAt", "readAt", "lastError",
   "createdAt", "updatedAt"],
  {
    id: str(), notificationId: str(), tenantId: str(), userId: str(),
    channel: { type: "string", enum: notificationChannels },
    status: {
      type: "string",
      enum: ["queued", "sending", "sent", "delivered", "bounced",
        "suppressed", "no_provider", "failed", "cancelled"],
      description:
        "External \"delivered\" is set only by a matching provider " +
        "receipt; provider acceptance is \"sent\", nothing more. " +
        "in_app \"delivered\" means the inbox write happened.",
    },
    reason: nullableStr({
      description:
        "e.g. channel_opt_out, category_opt_out, quiet_hours, " +
        "missing_destination, no_provider_configured, " +
        "retry_scheduled, cancelled_by_caller.",
    }),
    destination: nullableStr({
      description: "Recipient userId for in_app; the external address for host enqueues.",
    }),
    attempts: int({ minimum: 0 }),
    nextAttemptAt: dateTime(),
    provider: nullableStr(), providerMessageId: nullableStr(),
    sentAt: nullableDateTime(), deliveredAt: nullableDateTime(),
    readAt: nullableDateTime(), lastError: nullableStr(),
    createdAt: dateTime(), updatedAt: dateTime(),
  },
);

const notificationRecord = obj(
  ["id", "tenantId", "userId", "senderId", "templateId", "category",
   "locale", "vars", "rendered", "idempotencyKey", "dedupeKey",
   "priority", "createdAt"],
  {
    id: str(), tenantId: str(), userId: str(),
    senderId: nullableStr({ description: "Session account, forced server-side on HTTP enqueue." }),
    templateId: str(),
    category: { type: "string", enum: notificationCategories },
    locale: { type: "string", enum: ["bn", "en"] },
    vars: {
      type: "object",
      additionalProperties: { type: ["string", "number", "boolean"] },
    },
    rendered: obj(
      ["templateId", "category", "locale", "subject", "body", "bodyHtml",
       "sms", "pushTitle", "pushBody"],
      {
        templateId: str(),
        category: { type: "string", enum: notificationCategories },
        locale: { type: "string", enum: ["bn", "en"] },
        subject: str(), body: str(), bodyHtml: str(),
        sms: str(), pushTitle: str(), pushBody: str(),
      },
    ),
    idempotencyKey: nullableStr(),
    dedupeKey: nullableStr(),
    priority: int({ description: "Higher is processed first." }),
    createdAt: dateTime(),
  },
);

const notificationView = obj(["notification", "deliveries"], {
  notification: notificationRecord,
  deliveries: { type: "array", items: notificationDelivery },
});


// ---- learning / courses / books / shop core (Wave 25) ---------------------
// Read from modules/{learning,courses,books,shop} routes + service +
// validation + errors and server/content-wiring.js +
// marketplace-wiring.js. Coercions/ignores are stated per field:
// handlers allowlist body fields (unknown fields, incl. actor-naming
// ones, are ignored) unless a module forwards physical-goods fields
// precisely so the service can reject them (shop).

const learnBase = {
  id: str(), tenantId: str(), versionNo: int({ minimum: 1 }),
  createdAt: dateTime(), updatedAt: dateTime(), createdBy: str(),
};
const learnCourse = obj(
  [...Object.keys(learnBase), "status", "slug", "titleBn", "titleEn",
   "descriptionBn", "descriptionEn", "level", "priceMinor", "currency",
   "sequential", "passPercent", "prerequisiteCourseIds", "ownerId"],
  {
    ...learnBase,
    status: { type: "string", enum: ["draft", "in_review", "published", "archived"] },
    slug: str(), titleBn: str(), titleEn: str(),
    descriptionBn: str(), descriptionEn: str(),
    level: { type: "string", enum: ["beginner", "intermediate", "advanced", "all"] },
    priceMinor: int({ minimum: 0, maximum: 1000000000 }),
    currency: str({ pattern: "^[A-Z]{3}$" }),
    sequential: bool(),
    passPercent: int({ minimum: 0, maximum: 100 }),
    prerequisiteCourseIds: { type: "array", items: str() },
    ownerId: str(),
  },
);
const learnLesson = obj(
  [...Object.keys(learnBase), "status", "courseId", "slug", "titleBn",
   "titleEn", "kind", "position", "durationSec", "freePreview", "contentRef"],
  {
    ...learnBase,
    status: { type: "string", enum: ["active", "archived"] },
    courseId: str(), slug: str(), titleBn: str(), titleEn: str(),
    kind: { type: "string", enum: ["video", "text", "audio", "exercise", "live_recording"] },
    position: int({ minimum: 1, maximum: 10000 }),
    durationSec: int({ minimum: 0, maximum: 86400 }),
    freePreview: bool(),
    contentRef: nullableStr(),
  },
);
const learnLessonView = obj(
  [...learnLesson.required, "locked", "completed"],
  {
    ...learnLesson.properties,
    contentRef: nullableStr({
      description: "Null while locked (not enrolled and not a free preview), even if a reference exists.",
    }),
    locked: bool(), completed: bool(),
  },
);
const learnEnrollment = obj(
  [...Object.keys(learnBase), "status", "courseId", "learnerId",
   "completedLessonIds", "xp", "streakDays", "lastActivityDate",
   "bestQuizPercent", "quizPassed", "completedAt"],
  {
    ...learnBase,
    status: { type: "string", enum: ["active", "completed", "dropped"] },
    courseId: str(), learnerId: str(),
    completedLessonIds: { type: "array", items: str() },
    xp: int({ minimum: 0 }), streakDays: int({ minimum: 0 }),
    lastActivityDate: { type: ["string", "null"], format: "date" },
    bestQuizPercent: { type: ["integer", "null"], minimum: 0, maximum: 100 },
    quizPassed: bool(), completedAt: nullableDateTime(),
  },
);
const learnProgress = obj(
  ["enrollmentId", "courseId", "status", "totalLessons", "completedLessons",
   "percent", "xp", "streakDays", "bestQuizPercent", "quizPassed", "nextLessonId"],
  {
    enrollmentId: str(), courseId: str(),
    status: { type: "string", enum: ["active", "completed", "dropped"] },
    totalLessons: int({ minimum: 0 }), completedLessons: int({ minimum: 0 }),
    percent: int({ minimum: 0, maximum: 100 }),
    xp: int({ minimum: 0 }), streakDays: int({ minimum: 0 }),
    bestQuizPercent: { type: ["integer", "null"], minimum: 0, maximum: 100 },
    quizPassed: bool(), nextLessonId: nullableStr(),
  },
);
const learnPage = (item) => obj(["items", "total", "limit", "offset"], {
  items: { type: "array", items: item },
  total: int({ minimum: 0 }),
  limit: int({ minimum: 1, maximum: 100 }),
  offset: int({ minimum: 0 }),
});
const learnPageParams = [
  queryParam("limit", { type: "string" },
    "Page size, read with Number() (default 20); a non-integer or a value outside 1-100 is 400 VALIDATION, never clamped."),
  queryParam("offset", { type: "string" },
    "Page offset, read with Number() (default 0); a non-integer or negative value is 400 VALIDATION."),
];
const learnSlugField = str({
  minLength: 3, maxLength: 80, pattern: "^[a-z0-9]+(?:-[a-z0-9]+)*$",
  description:
    "Trimmed and lowercased server-side before the 3-80 kebab-case " +
    "check; reserved names (admin, api, courses, student, ...) are 400 VALIDATION.",
});
const learnCourseFields = {
  titleBn: str({ minLength: 1, maxLength: 200, description: "Trimmed, non-empty, <= 200 chars." }),
  titleEn: str({ minLength: 1, maxLength: 200, description: "Trimmed, non-empty, <= 200 chars." }),
  descriptionBn: {
    type: ["string", "null"], maxLength: 5000,
    description: "Absent or null becomes \"\"; otherwise trimmed, non-empty, <= 5000 chars.",
  },
  descriptionEn: {
    type: ["string", "null"], maxLength: 5000,
    description: "Absent or null becomes \"\"; otherwise trimmed, non-empty, <= 5000 chars.",
  },
  level: {
    type: "string", enum: ["beginner", "intermediate", "advanced", "all"],
    description: "Absent defaults to \"all\" on create; null is 400 VALIDATION, not a default.",
  },
  priceMinor: int({
    minimum: 0, maximum: 1000000000,
    description: "Integer minor units, 0 = free; absent defaults to 0 on create, null is refused.",
  }),
  currency: str({
    pattern: "^[A-Z]{3}$",
    description: "Uppercase 3-letter code; absent defaults to \"BDT\" on create, lowercase/null is refused.",
  }),
  sequential: bool({ description: "Absent defaults to true on create; a non-boolean is refused, never coerced." }),
  passPercent: int({
    minimum: 0, maximum: 100,
    description: "Absent defaults to 60 on create; null is refused.",
  }),
  prerequisiteCourseIds: {
    type: ["array", "null"], items: str({ minLength: 1 }), maxItems: 20,
    description:
      "Absent or null means []; at most 20 non-blank ids, duplicates " +
      "are 400 VALIDATION and an unknown/other-tenant id is 404 NOT_FOUND.",
  },
};

const coursesCourse = obj(
  ["id", "slug", "title", "description", "instructorId", "status",
   "priceMinor", "currency", "level", "language", "maxEnrolments",
   "enrolmentOpensAt", "enrolmentClosesAt", "accessDurationDays",
   "certificateEnabled", "sequential", "prerequisiteCourseIds",
   "createdAt", "updatedAt", "publishedAt"],
  {
    id: str(), slug: str(), title: str(), description: nullableStr(),
    instructorId: str(),
    status: { type: "string", enum: ["draft", "published", "archived"] },
    priceMinor: int({ minimum: 0, maximum: MAX_SAFE }),
    currency: nullableStr({ pattern: "^[A-Z]{3}$", description: "Null exactly when the course is free." }),
    level: nullableStr(), language: nullableStr(),
    maxEnrolments: { type: ["integer", "null"], minimum: 1 },
    enrolmentOpensAt: nullableDateTime(), enrolmentClosesAt: nullableDateTime(),
    accessDurationDays: { type: ["integer", "null"], minimum: 1, maximum: 36500 },
    certificateEnabled: bool(), sequential: bool(),
    prerequisiteCourseIds: { type: "array", items: str() },
    createdAt: dateTime(), updatedAt: dateTime(), publishedAt: nullableDateTime(),
    duplicateDelivery: {
      type: "boolean", const: true,
      description: "Present only when publish/enrol replayed an already-done state instead of changing anything.",
    },
  },
);
const coursesLesson = obj(
  ["id", "courseId", "title", "position", "type", "required", "preview",
   "status", "durationSeconds", "contentRef", "passScorePercent",
   "createdAt", "updatedAt"],
  {
    id: str(), courseId: str(), title: str(),
    position: int({ minimum: 1, maximum: MAX_SAFE }),
    type: { type: "string", enum: ["video", "text", "quiz", "file", "live"] },
    required: bool(), preview: bool(),
    status: { type: "string", enum: ["draft", "published"] },
    durationSeconds: { type: ["integer", "null"], minimum: 1, maximum: 604800 },
    contentRef: nullableStr(),
    passScorePercent: { type: ["number", "null"], minimum: 0, maximum: 100 },
    createdAt: dateTime(), updatedAt: dateTime(),
  },
);
const coursesLessonView = obj(
  [...coursesLesson.required, "locked"],
  {
    ...coursesLesson.properties,
    contentRef: nullableStr({
      description: "Null while locked (no active/completed enrolment and not a preview lesson).",
    }),
    locked: bool(),
  },
);
const coursesEnrolment = obj(
  ["id", "courseId", "learnerId", "status", "priceMinorSnapshot",
   "currencySnapshot", "paymentId", "enrolledAt", "expiresAt",
   "completedAt", "suspendedReason", "createdAt", "updatedAt"],
  {
    id: str(), courseId: str(), learnerId: str(),
    status: {
      type: "string",
      enum: ["pending_payment", "active", "suspended", "completed", "expired", "cancelled"],
    },
    priceMinorSnapshot: int({ minimum: 0, maximum: MAX_SAFE }),
    currencySnapshot: nullableStr({ pattern: "^[A-Z]{3}$" }),
    paymentId: nullableStr(),
    enrolledAt: nullableDateTime(), expiresAt: nullableDateTime(),
    completedAt: nullableDateTime(), suspendedReason: nullableStr(),
    createdAt: dateTime(), updatedAt: dateTime(),
    duplicateDelivery: {
      type: "boolean", const: true,
      description: "Present only when an existing active/completed/pending enrolment was returned unchanged.",
    },
  },
);
const coursesOptText = (maxLength, description) => ({
  type: ["string", "null"], maxLength,
  description: description ??
    `Absent or null becomes null; a string is stored as sent (not trimmed, empty allowed), <= ${maxLength} chars.`,
});
const coursesCourseFields = {
  title: str({ minLength: 1, maxLength: 200, description: "Trimmed, non-empty, <= 200 chars." }),
  description: coursesOptText(5000),
  priceMinor: int({
    minimum: 0, maximum: MAX_SAFE,
    description:
      "Safe integer minor units, 0 = free; absent defaults to 0 on " +
      "create. A float/negative/non-number is 400 INVALID_PRICE " +
      "(unmapped code, so the route's default 400), never rounded.",
  }),
  currency: {
    type: ["string", "null"], pattern: "^[A-Z]{3}$",
    description:
      "Required uppercase ISO code when priceMinor > 0; a free course " +
      "must send null or omit it — carrying a currency at price 0 is " +
      "400 INVALID_CURRENCY. Lowercase is refused, never uppercased.",
  },
  level: coursesOptText(50, "Free text (no enum in this module); absent/null becomes null, <= 50 chars, stored untrimmed."),
  language: coursesOptText(20, "Free text; absent/null becomes null, <= 20 chars, stored untrimmed."),
  maxEnrolments: {
    type: ["integer", "null"], minimum: 1, maximum: MAX_SAFE,
    description: "Absent or null means unlimited; otherwise a positive safe integer.",
  },
  enrolmentOpensAt: {
    type: ["string", "null"], format: "date-time",
    description: "Absent/null means no opening bound; a parseable date-time is normalised to ISO, unparseable is 400.",
  },
  enrolmentClosesAt: {
    type: ["string", "null"], format: "date-time",
    description: "Absent/null means no closing bound; must be after enrolmentOpensAt when both are set.",
  },
  accessDurationDays: {
    type: ["integer", "null"], minimum: 1, maximum: 36500,
    description: "Absent or null means access does not expire.",
  },
  certificateEnabled: {
    description:
      "Coerced with Boolean(value): any truthy JSON value enables, " +
      "absent defaults to true on create. Not type-checked.",
  },
  sequential: {
    description:
      "Coerced with Boolean(value): any truthy JSON value enables, " +
      "absent defaults to false on create. Not type-checked.",
  },
};

const bookTocEntry = obj(["id", "title", "order", "chars", "preview", "locked"], {
  id: str(), title: str(), order: int({ minimum: 0 }),
  chars: int({ minimum: 0 }), preview: bool(), locked: bool(),
});
const bookMetaProps = {
  id: str(), title: str(), subtitle: nullableStr(), author: str(),
  description: str(), category: nullableStr(), language: nullableStr(),
  tags: { type: "array", items: str() },
  isbn13: nullableStr({ pattern: "^97[89][0-9]{10}$" }),
  priceMinor: int({ minimum: 0 }),
  currency: nullableStr({ pattern: "^[A-Z]{3}$" }),
  status: { type: "string", enum: ["draft", "published", "archived"] },
  visibility: { type: "string", enum: ["public", "tenant"] },
  tenantId: nullableStr(),
  previewChapters: int({ minimum: 0, maximum: 2000 }),
  chapterCount: int({ minimum: 0 }), totalChars: int({ minimum: 0 }),
  createdAt: dateTime(), updatedAt: dateTime(),
  access: obj(["canReadFull", "reason", "entitlementExpiresAt"], {
    canReadFull: bool(),
    reason: { type: "string", enum: ["owner", "free", "entitlement", "preview", "locked", "not_published", "tenant_mismatch"] },
    entitlementExpiresAt: nullableDateTime(),
  }),
};
const bookMeta = obj(Object.keys(bookMetaProps), bookMetaProps);
const bookDetail = obj(
  [...Object.keys(bookMetaProps), "toc"],
  {
    ...bookMetaProps,
    toc: {
      type: "array", items: bookTocEntry,
      description: "Table of contents only — chapter bodies are never in metadata, locked or not.",
    },
  },
);
const bookProgress = obj(
  ["userId", "bookId", "chapterId", "positionChars", "currentPercent",
   "furthestPercent", "completed", "completedAt", "readingSeconds",
   "startedAt", "lastReadAt"],
  {
    userId: str(), bookId: str(), chapterId: str(),
    positionChars: int({ minimum: 0 }),
    currentPercent: { type: "number", minimum: 0, maximum: 100 },
    furthestPercent: { type: "number", minimum: 0, maximum: 100 },
    completed: bool({ description: "True once furthestPercent reaches 98." }),
    completedAt: nullableDateTime(),
    readingSeconds: int({ minimum: 0 }),
    startedAt: dateTime(), lastReadAt: dateTime(),
  },
);
const bookBookmark = obj(
  ["id", "userId", "bookId", "chapterId", "positionChars", "note", "label", "createdAt"],
  {
    id: str(), userId: str(), bookId: str(), chapterId: str(),
    positionChars: int({ minimum: 0 }),
    note: nullableStr(), label: nullableStr(), createdAt: dateTime(),
    duplicate: {
      type: "boolean",
      description: "On create only: true when the same chapter+position bookmark already existed and was returned unchanged (still 201).",
    },
  },
);
const bookEntitlement = obj(
  ["id", "userId", "bookId", "source", "sourceRef", "expiresAt",
   "grantedAt", "grantedBy", "revokedAt", "revokeReason", "active"],
  {
    id: str(), userId: str(), bookId: str(),
    source: { type: "string", enum: ["purchase", "subscription", "admin_grant", "promo"] },
    sourceRef: nullableStr(), expiresAt: nullableDateTime(),
    grantedAt: dateTime(), grantedBy: str(),
    revokedAt: nullableDateTime(), revokeReason: nullableStr(),
    active: bool({ description: "Computed at read time: not revoked and not expired." }),
  },
);
const bookFields = {
  title: str({ minLength: 1, maxLength: 300, description: "Trimmed, non-empty, <= 300 chars." }),
  author: str({ minLength: 1, maxLength: 200, description: "Trimmed, non-empty, <= 200 chars." }),
  subtitle: {
    type: ["string", "null"],
    description: "Null clears it; otherwise a non-empty string, trimmed. No length cap in the service.",
  },
  description: str({
    maxLength: 10000,
    description: "Stored as sent (empty allowed, not trimmed), <= 10000 chars; absent defaults to \"\" on create, null is refused.",
  }),
  category: {
    type: ["string", "null"],
    description: "Null clears it; otherwise a non-empty string, trimmed. No length cap in the service.",
  },
  language: {
    type: ["string", "null"],
    description: "Null clears it; otherwise a non-empty string, trimmed. No length cap in the service.",
  },
  tags: {
    type: "array", items: str({ minLength: 1 }), maxItems: 30,
    description: "At most 30 non-empty strings; stored trimmed, lowercased and de-duplicated.",
  },
  isbn13: {
    type: ["string", "null"],
    description:
      "Null clears it; otherwise a checksum-valid ISBN-13 (hyphens/" +
      "spaces are stripped before storing), invalid checksum is 400 INVALID_BOOK.",
  },
  priceMinor: int({
    minimum: 0,
    description: "Integer minor units, 0 = free; absent defaults to 0 on create. A paid book requires currency.",
  }),
  currency: {
    type: ["string", "null"], pattern: "^[A-Z]{3}$",
    description: "Uppercase ISO code or null; required when priceMinor > 0 (a free book may still carry one).",
  },
  status: {
    type: "string", enum: ["draft", "published", "archived"],
    description: "Absent defaults to \"draft\" on create; a book may be created directly as published.",
  },
  visibility: {
    type: "string", enum: ["public", "tenant"],
    description:
      "Absent defaults to \"public\"; \"tenant\" binds the book to the " +
      "session-bound tenant and is 400 when there is none. The tenant " +
      "is forced from the session — a body tenantId is ignored.",
  },
  previewChapters: int({
    minimum: 0, maximum: 2000,
    description: "Leading chapters readable without entitlement; absent defaults to 1 on create.",
  }),
};
const bookChapterInput = {
  id: str({
    minLength: 1,
    description:
      "Optional client-chosen chapter id; a non-empty string is used " +
      "as sent (duplicate in the book is 409 CONFLICT), absent/empty/" +
      "non-string is ignored and an id is generated.",
  }),
  title: str({ minLength: 1, maxLength: 300, description: "Trimmed, non-empty, <= 300 chars." }),
  body: str({
    maxLength: 500000,
    description: "Chapter text stored as sent (empty string allowed), <= 500000 chars.",
  }),
  order: int({
    minimum: 0,
    description: "Reading-order key; absent appends after existing chapters, null is refused.",
  }),
};

const shopPhysicalProps = Object.fromEntries(
  ["shippingAddress", "shippingMethod", "shippingMinor", "weightGrams",
   "dimensions", "inventoryLocation", "deliveryAddress", "courier",
   "trackingNumber"].map((name) => [name, {
    description:
      "Digital-only shop: a non-null value is forwarded precisely so " +
      "the service rejects it with 400 PHYSICAL_GOODS_FORBIDDEN; " +
      "absent or null is ignored.",
  }]),
);
const shopShopProps = {
  id: str(), name: str(), slug: str(), description: nullableStr(),
  status: { type: "string", enum: ["active", "suspended", "closed"] },
  createdAt: dateTime(), updatedAt: dateTime(),
};
const shopPublicShop = obj(Object.keys(shopShopProps), shopShopProps);
const shopOwnShop = obj(
  [...Object.keys(shopShopProps), "ownerId", "suspendedReason"],
  { ...shopShopProps, ownerId: str(), suspendedReason: nullableStr() },
);
const shopProductProps = {
  id: str(), shopId: str(), title: str(), description: nullableStr(),
  kind: {
    type: "string",
    enum: ["ebook", "course", "software", "template", "audio", "video",
           "document", "dataset", "license", "other_digital"],
  },
  deliveryType: { type: "string", enum: ["download", "access_grant", "license_key"] },
  priceMinor: int({ minimum: 0, maximum: MAX_SAFE }),
  currency: str({ pattern: "^[A-Z]{3}$" }),
  status: { type: "string", enum: ["draft", "published", "paused", "archived", "suspended"] },
  saleStartsAt: nullableDateTime(), saleEndsAt: nullableDateTime(),
  createdAt: dateTime(), updatedAt: dateTime(),
};
const shopPublicProduct = obj(Object.keys(shopProductProps), {
  ...shopProductProps,
  description: nullableStr({
    description: "Public view: assetRef, licenseStock, reservedStock and sellerId are stripped, never sent.",
  }),
});
const shopOwnProduct = obj(
  [...Object.keys(shopProductProps), "sellerId", "assetRef", "licenseStock", "reservedStock"],
  {
    ...shopProductProps,
    sellerId: str(), assetRef: nullableStr(),
    licenseStock: {
      type: ["integer", "null"], minimum: 0,
      description: "Null means unlimited; otherwise units remaining.",
    },
    reservedStock: int({ minimum: 0, description: "Units held by unpaid checkouts." }),
  },
);
const shopOrderItem = obj(
  ["productId", "title", "kind", "deliveryType", "qty", "unitPriceMinor", "lineMinor"],
  {
    productId: str(), title: str(),
    kind: shopProductProps.kind, deliveryType: shopProductProps.deliveryType,
    qty: int({ minimum: 1 }), unitPriceMinor: int({ minimum: 0 }),
    lineMinor: int({ minimum: 0 }),
    assetRef: nullableStr({
      description:
        "Present only once the buyer may see the goods (delivered/" +
        "completed/partially_refunded/disputed, or the seller/ops " +
        "view); stripped from a buyer's pre-delivery order.",
    }),
  },
);
const shopOrder = obj(
  ["id", "shopId", "sellerId", "buyerId", "items", "currency", "totalMinor",
   "refundedMinor", "status", "escrow", "paidAt", "deliveredAt",
   "buyerConfirmedAt", "dispute", "expiresAt", "createdAt", "updatedAt"],
  {
    id: str(), shopId: str(), sellerId: str(), buyerId: str(),
    items: { type: "array", items: shopOrderItem, minItems: 1 },
    currency: str({ pattern: "^[A-Z]{3}$" }),
    totalMinor: int({ minimum: 0 }), refundedMinor: int({ minimum: 0 }),
    status: {
      type: "string",
      enum: ["pending_payment", "paid_escrow", "delivered", "completed",
             "disputed", "cancelled", "refunded", "partially_refunded"],
    },
    escrow: obj(
      ["status", "grossMinor", "feeMinor", "sellerNetMinor", "heldMinor",
       "releasedMinor", "refundedMinor", "releaseDueAt", "releasedAt"],
      {
        status: {
          type: "string",
          enum: ["none", "held", "frozen_dispute", "released", "refunded", "partially_refunded"],
        },
        grossMinor: int({ minimum: 0 }), feeMinor: int({ minimum: 0 }),
        sellerNetMinor: int({ minimum: 0 }), heldMinor: int({ minimum: 0 }),
        releasedMinor: int({ minimum: 0 }), refundedMinor: int({ minimum: 0 }),
        releaseDueAt: nullableDateTime(), releasedAt: nullableDateTime(),
      },
    ),
    paymentRef: nullableStr({
      description: "Deleted from the seller's view; the buyer/ops view carries it (null until paid).",
    }),
    paidAt: nullableDateTime(), deliveredAt: nullableDateTime(),
    buyerConfirmedAt: nullableDateTime(),
    dispute: {
      type: ["object", "null"],
      required: ["reason", "openedAt", "openedBy", "resolution", "resolvedAt", "resolvedBy"],
      properties: {
        reason: str(), openedAt: dateTime(), openedBy: str(),
        resolution: nullableStr(), resolvedAt: nullableDateTime(),
        resolvedBy: nullableStr(),
      },
      additionalProperties: false,
    },
    expiresAt: dateTime(), createdAt: dateTime(), updatedAt: dateTime(),
    duplicateDelivery: {
      type: "boolean", const: true,
      description: "On checkout only: present when the idempotency key replayed the original order (still 201).",
    },
  },
);
const shopSaleDate = (name) => ({
  type: ["string", "number", "null"],
  description:
    `Absent or null means no bound; otherwise parsed with new Date() ` +
    `(so any value Date accepts, incl. a JSON number, is coerced) and ` +
    `normalised to ISO. Unparseable is 400 VALIDATION; ${name} must ` +
    "keep saleStartsAt before saleEndsAt.",
});



// ---- freelance / creator / portfolio / jobs / booking core (Wave 26) ------
// Read from modules/{freelance,creator,portfolio,jobs,booking} routes +
// service + validation + catalog + kill-switch and
// server/marketplace-wiring.js. The wiring injects NO escrow verifier,
// NO creator entitlement lookup, NO portfolio institution resolver and
// NO booking paymentVerifier/refundProcessor, so paid/escrow states
// below say exactly that: milestone funding 503s, paid/members bodies
// stay locked, institution_confirmed fails, paid bookings stay
// pending_payment. Handlers allowlist body fields (actor-naming fields
// are ignored) except physical/secret/provenance fields, which are
// forwarded precisely so the service rejects them.

const noBody = (description) => jsonBody({ type: "object", properties: {} },
  description ??
  "No body fields are read; an empty JSON object (or empty body) is " +
  "the whole request and unknown fields are ignored.");
const rejectedProps = (names, description) => Object.fromEntries(
  names.map((name) => [name, { description }]));
const digitalOnlyProps = (names) => rejectedProps(names,
  "Digital-only: a value that is neither null nor false is forwarded " +
  "precisely so the service rejects it with 400 DIGITAL_ONLY; absent, " +
  "null or false is ignored.");
const deliveryModeField = {
  description:
    "Absent or null is ignored; \"digital\"/\"remote-digital\" " +
    "(String()-coerced, case-insensitive) is accepted and stored as " +
    "\"digital\"; anything else is 400 DIGITAL_ONLY.",
};
const slugListField = (max, description) => ({
  type: ["array", "null"], maxItems: max,
  items: str({ pattern: "^[a-z0-9][a-z0-9+#.-]{0,39}$" }),
  description,
});
const languageListField = {
  type: ["array", "null"], maxItems: 10,
  items: str({ pattern: "^[a-z]{2,3}(-[a-z]{2})?$" }),
  description:
    "Absent or null means []; entries are trimmed, lowercased, " +
    "de-duplicated language codes (en, bn, pt-br); an invalid entry " +
    "is 400 VALIDATION.",
};
const upperCurrencyField = (description) => str({
  minLength: 3, maxLength: 3, pattern: "^[A-Za-z]{3}$", description,
});
const isoCoercedField = (description) => ({
  description,
});
const minorField = (description) => int({
  minimum: 1, maximum: MAX_SAFE, description,
});

// ---- freelance ------------------------------------------------------------

const gigCategories = [
  "software-development", "web-design", "mobile-app-development",
  "graphic-design", "logo-and-branding", "ui-ux-design",
  "writing-and-translation", "copywriting", "digital-marketing",
  "seo-and-content-strategy", "social-media-management",
  "video-and-animation", "audio-and-music", "voice-over-remote",
  "data-and-ai", "data-entry-and-research", "cybersecurity-remote",
  "ecommerce-setup", "online-tutoring", "course-creation",
  "business-consulting-remote", "virtual-assistance",
  "accounting-and-finance-remote", "legal-documents-remote",
];
const freelancePhysical = {
  ...digitalOnlyProps([
    "shippingAddress", "deliveryAddress", "postalAddress", "address",
    "location", "onSite", "inPerson", "physicalDelivery", "shipping",
    "meetInPerson", "siteVisit", "travelRequired",
  ]),
  deliveryMode: deliveryModeField,
};
const gigProps = {
  id: str(), kind: { type: "string", enum: ["service", "request"] },
  title: str(), description: str(),
  category: { type: "string", enum: gigCategories },
  skills: { type: "array", items: str(), minItems: 1, maxItems: 15 },
  languages: { type: "array", items: str(), maxItems: 10 },
  deliveryMode: { type: "string", const: "digital" },
  amountMinor: int({ minimum: 1, maximum: MAX_SAFE }),
  currency: str({ pattern: "^[A-Z]{3}$" }),
  deliveryDays: int({ minimum: 1, maximum: 365 }),
  revisionsIncluded: {
    type: ["integer", "null"], minimum: 0, maximum: 20,
    description: "Null only after a PATCH that sent revisionsIncluded: null (stored as sent).",
  },
  expiresAt: nullableDateTime(),
  status: {
    type: "string",
    enum: ["draft", "published", "paused", "filled", "closed", "expired", "archived"],
  },
  publishedAt: nullableDateTime(),
  createdAt: dateTime(), updatedAt: dateTime(),
  proposalCount: int({ minimum: 0 }),
  submittedProposalCount: int({ minimum: 0 }),
};
const gigOwn = obj(
  [...Object.keys(gigProps), "ownerId", "closedReason"],
  { ...gigProps, ownerId: str(), closedReason: nullableStr() },
);
const gigPublic = obj(Object.keys(gigProps), {
  ...gigProps,
  status: { type: "string", const: "published" },
});
const gigFields = {
  kind: {
    type: "string", enum: ["service", "request"],
    description:
      "Trimmed and lowercased server-side (\" SERVICE \" is accepted); " +
      "service = freelancer's starting price, request = client's budget cap.",
  },
  title: str({ minLength: 5, maxLength: 120, description: "Trimmed, 5-120 chars." }),
  description: str({ minLength: 20, maxLength: 5000, description: "Trimmed, 20-5000 chars." }),
  category: {
    type: "string", enum: gigCategories,
    description: "Trimmed and lowercased; only digital-service categories exist, anything else is 400 INVALID_CATEGORY.",
  },
  skills: slugListField(15,
    "At least one skill after normalisation (trimmed, lowercased, " +
    "spaces become hyphens, de-duplicated, at most 15); absent, null " +
    "or [] is 400 VALIDATION."),
  languages: languageListField,
  amountMinor: minorField(
    "Safe integer minor units >= 1 (starting price for a service, " +
    "budget cap for a request); floats are refused, never rounded."),
  currency: upperCurrencyField(
    "3-letter code, trimmed and UPPERCASED server-side (\"bdt\" is " +
    "accepted and stored as \"BDT\"); non-letters are 400 VALIDATION."),
  deliveryDays: int({ minimum: 1, maximum: 365, description: "Integer 1-365; null is refused." }),
  revisionsIncluded: {
    type: ["integer", "null"], minimum: 0, maximum: 20,
    description: "Absent or null defaults to 2 on create; on PATCH, null is stored as null.",
  },
  expiresAt: isoCoercedField(
    "Absent or null means no expiry; otherwise parsed with new Date() " +
    "(any value Date accepts, incl. a JSON number, is coerced) and " +
    "normalised to ISO. Must be in the future; unparseable is 400 VALIDATION."),
  ...freelancePhysical,
};
const milestonePlanItem = obj(["seq", "title", "amountMinor", "dueInDays"], {
  seq: int({ minimum: 1, maximum: 20 }),
  title: str(), amountMinor: int({ minimum: 1, maximum: MAX_SAFE }),
  dueInDays: { type: ["integer", "null"], minimum: 1, maximum: 365 },
});
const proposalView = obj(
  ["id", "gigId", "proposerId", "coverLetter", "amountMinor", "currency",
   "deliveryDays", "revisionsIncluded", "milestonePlan", "status",
   "rejectionReason", "contractId", "expiresAt", "createdAt", "updatedAt"],
  {
    id: str(), gigId: str(), proposerId: str(), coverLetter: str(),
    amountMinor: int({ minimum: 1, maximum: MAX_SAFE }),
    currency: str({ pattern: "^[A-Z]{3}$" }),
    deliveryDays: int({ minimum: 1, maximum: 365 }),
    revisionsIncluded: { type: ["integer", "null"], minimum: 0, maximum: 20 },
    milestonePlan: { type: "array", items: milestonePlanItem, minItems: 1, maxItems: 20 },
    status: {
      type: "string",
      enum: ["submitted", "accepted", "rejected", "withdrawn", "expired"],
    },
    rejectionReason: nullableStr(), contractId: nullableStr(),
    expiresAt: dateTime(), createdAt: dateTime(), updatedAt: dateTime(),
  },
);
const contractView = obj(
  ["id", "gigId", "proposalId", "clientId", "freelancerId", "title",
   "category", "totalMinor", "currency", "deliveryDays",
   "revisionsIncluded", "platformFeeBps", "status", "outcome",
   "cancelRequestedBy", "cancelReason", "startedAt", "completedAt",
   "cancelledAt", "createdAt", "updatedAt", "milestoneCount",
   "fundedMinor", "releasedGrossMinor", "refundedMinor"],
  {
    id: str(), gigId: str(), proposalId: str(), clientId: str(),
    freelancerId: str(), title: str(),
    category: { type: "string", enum: gigCategories },
    totalMinor: int({ minimum: 1, maximum: MAX_SAFE }),
    currency: str({ pattern: "^[A-Z]{3}$" }),
    deliveryDays: int({ minimum: 1, maximum: 365 }),
    revisionsIncluded: { type: ["integer", "null"], minimum: 0, maximum: 20 },
    platformFeeBps: int({ minimum: 0, maximum: 5000 }),
    status: { type: "string", enum: ["active", "disputed", "completed", "cancelled"] },
    outcome: {
      type: ["string", "null"],
      enum: ["completed", "completed_with_refund", "completed_all_refunded",
             "cancelled_by_mutual_agreement", null],
    },
    cancelRequestedBy: nullableStr(), cancelReason: nullableStr(),
    startedAt: dateTime(), completedAt: nullableDateTime(),
    cancelledAt: nullableDateTime(),
    createdAt: dateTime(), updatedAt: dateTime(),
    milestoneCount: int({ minimum: 1 }),
    fundedMinor: int({
      minimum: 0,
      description: "Sum of milestones carrying an escrowRef — recorded references, not money this module holds.",
    }),
    releasedGrossMinor: int({ minimum: 0 }),
    refundedMinor: int({ minimum: 0 }),
  },
);
const milestoneView = obj(
  ["id", "contractId", "seq", "title", "amountMinor", "currency",
   "dueInDays", "status", "escrowRef", "fundedAt", "startedAt",
   "deliverableNote", "deliverableUrl", "deliverableFileRef",
   "submittedAt", "submissionCount", "revisionCount", "revisionReason",
   "approvedAt", "autoApproved", "releasedGrossMinor", "refundedMinor",
   "createdAt", "updatedAt"],
  {
    id: str(), contractId: str(), seq: int({ minimum: 1 }),
    title: str(), amountMinor: int({ minimum: 1, maximum: MAX_SAFE }),
    currency: str({ pattern: "^[A-Z]{3}$" }),
    dueInDays: { type: ["integer", "null"], minimum: 1, maximum: 365 },
    status: {
      type: "string",
      enum: ["pending_funding", "funded", "in_progress", "submitted",
             "revision_requested", "approved", "disputed",
             "resolved_released", "resolved_refunded", "resolved_split",
             "cancelled"],
    },
    escrowRef: nullableStr({
      description: "External escrow reference recorded after host verification; null until funded. This module never collects or holds the money.",
    }),
    fundedAt: nullableDateTime(), startedAt: nullableDateTime(),
    deliverableNote: nullableStr(), deliverableUrl: nullableStr(),
    deliverableFileRef: nullableStr(),
    submittedAt: nullableDateTime(),
    submissionCount: int({ minimum: 0 }), revisionCount: int({ minimum: 0 }),
    revisionReason: nullableStr(), approvedAt: nullableDateTime(),
    autoApproved: bool(),
    releasedGrossMinor: int({ minimum: 0 }), refundedMinor: int({ minimum: 0 }),
    createdAt: dateTime(), updatedAt: dateTime(),
  },
);

// ---- creator --------------------------------------------------------------

const creatorCategories = [
  "education", "language-learning", "programming", "design", "writing",
  "music", "video", "photography-digital", "business", "finance-education",
  "health-education", "science", "history", "religion-and-culture",
  "comedy", "news-and-commentary", "technology", "art-digital",
  "cooking-education", "career", "exam-preparation", "children-education",
];
const contentKinds = [
  "article", "video", "audio", "podcast-episode", "ebook", "course-lesson",
  "digital-download", "template", "software", "image-set",
  "live-session-recording",
];
const creatorPhysical = {
  ...digitalOnlyProps([
    "shippingAddress", "deliveryAddress", "postalAddress", "address",
    "location", "onSite", "inPerson", "physicalDelivery", "shipping",
    "meetInPerson", "siteVisit", "travelRequired", "inventory", "stockCount",
  ]),
  deliveryMode: deliveryModeField,
};
const creatorSecretProps = rejectedProps(
  ["accountNumber", "cardNumber", "iban", "routingNumber", "pin",
   "password", "otp", "secret", "privateKey"],
  "Raw payout secret: any non-null value is forwarded precisely so " +
  "the service rejects it with 400 RAW_SECRET_REJECTED; absent or " +
  "null is ignored. Only tokenised destinationRef values are accepted.");
const profileProps = {
  id: str(), handle: str({ pattern: "^[a-z0-9][a-z0-9_-]{2,29}$" }),
  displayName: str(), bio: nullableStr(),
  categories: { type: "array", items: { type: "string", enum: creatorCategories }, maxItems: 5 },
  languages: { type: "array", items: str(), maxItems: 10 },
  status: { type: "string", enum: ["draft", "active", "suspended", "closed"] },
  version: int({ minimum: 1 }),
  createdAt: dateTime(), updatedAt: dateTime(),
};
const profileOwn = obj(
  [...Object.keys(profileProps), "ownerId", "payoutEligibility",
   "payoutEligibilityRef", "payoutEligibilityReason", "suspendedReason",
   "closedReason"],
  {
    ...profileProps, ownerId: str(),
    payoutEligibility: {
      type: "string", enum: ["not_verified", "verified", "rejected"],
      description: "KYC state set only by ops; a creator can never mark themselves verified.",
    },
    payoutEligibilityRef: nullableStr(),
    payoutEligibilityReason: nullableStr(),
    suspendedReason: nullableStr(), closedReason: nullableStr(),
  },
);
const profilePublic = obj(
  [...Object.keys(profileProps), "followerCount", "publishedCount", "activeTierCount"],
  {
    ...profileProps,
    followerCount: int({ minimum: 0 }),
    publishedCount: int({ minimum: 0 }),
    activeTierCount: int({ minimum: 0 }),
  },
);
const tierView = obj(
  ["id", "profileId", "name", "description", "priceMinor", "currency",
   "interval", "benefits", "status", "version", "createdAt", "updatedAt"],
  {
    id: str(), profileId: str(), name: str(), description: nullableStr(),
    priceMinor: int({ minimum: 1, maximum: MAX_SAFE }),
    currency: str({ pattern: "^[A-Z]{3}$" }),
    interval: { type: "string", enum: ["monthly", "yearly"] },
    benefits: { type: "array", items: str(), maxItems: 20 },
    status: { type: "string", enum: ["draft", "active", "paused", "archived"] },
    version: int({ minimum: 1 }),
    createdAt: dateTime(), updatedAt: dateTime(),
  },
);
const contentProps = {
  id: str(), profileId: str(),
  kind: { type: "string", enum: contentKinds },
  title: str(), summary: nullableStr(),
  category: { type: "string", enum: creatorCategories },
  languages: { type: "array", items: str(), maxItems: 10 },
  tags: { type: "array", items: str(), maxItems: 15 },
  access: { type: "string", enum: ["free", "paid", "members"] },
  priceMinor: { type: ["integer", "null"], minimum: 1, maximum: MAX_SAFE },
  currency: nullableStr({ pattern: "^[A-Z]{3}$" }),
  tierId: nullableStr(),
  deliveryMode: { type: "string", const: "digital" },
  status: {
    type: "string",
    enum: ["draft", "pending_review", "published", "scheduled",
           "unpublished", "rejected", "archived", "taken_down"],
  },
  reviewStatus: {
    type: "string",
    enum: ["not_submitted", "pending", "approved", "rejected"],
  },
  publishAt: nullableDateTime(), publishedAt: nullableDateTime(),
  version: int({ minimum: 1 }),
  createdAt: dateTime(), updatedAt: dateTime(),
};
const contentOwn = obj(
  [...Object.keys(contentProps), "bodyRef", "bodyText", "reviewReason",
   "reviewedBy", "rejectedAtVersion", "takedownReason", "takedownAppeal"],
  {
    ...contentProps,
    bodyRef: nullableStr(), bodyText: nullableStr(),
    reviewReason: nullableStr(), reviewedBy: nullableStr(),
    rejectedAtVersion: { type: ["integer", "null"], minimum: 1 },
    takedownReason: nullableStr(),
    takedownAppeal: {
      type: ["object", "null"],
      required: ["note", "at", "status"],
      properties: {
        note: str(), at: dateTime(),
        status: { type: "string", enum: ["pending", "restored", "upheld"] },
      },
      additionalProperties: false,
    },
  },
);
const contentView = obj(
  [...Object.keys(contentProps), "locked"],
  {
    ...contentProps,
    locked: bool({
      description:
        "True for paid/members content without a host-verified " +
        "entitlement: bodyRef/bodyText are then ABSENT (not null). " +
        "The wired app injects no entitlement lookup, so non-owners " +
        "always see paid/members bodies locked today.",
    }),
    bodyRef: nullableStr({
      description: "Present only when unlocked (owner/ops, free content, or verified entitlement).",
    }),
    bodyText: nullableStr({
      description: "Present only when unlocked (owner/ops, free content, or verified entitlement).",
    }),
    reviewReason: nullableStr({
      description: "Owner/ops view only; deleted for everyone else.",
    }),
    reviewedBy: nullableStr({
      description: "Owner/ops view only; deleted for everyone else.",
    }),
    rejectedAtVersion: { type: ["integer", "null"], minimum: 1 },
    takedownReason: nullableStr({
      description: "Owner/ops view only; deleted for everyone else.",
    }),
    takedownAppeal: {
      description: "Owner/ops view only; deleted for everyone else.",
    },
  },
);
const payoutView = obj(
  ["id", "profileId", "methodId", "amountMinor", "currency",
   "idempotencyKey", "status", "allocations", "debitCoverMinor",
   "approvedBy", "rejectedReason", "cancelledBy", "providerRef",
   "processingStartedAt", "confirmationRef", "paidAt", "failureReason",
   "providerFailureRef", "version", "createdAt", "updatedAt"],
  {
    id: str(), profileId: str(), methodId: str(),
    amountMinor: int({ minimum: 1, maximum: MAX_SAFE }),
    currency: str({ pattern: "^[A-Z]{3}$" }),
    idempotencyKey: str(),
    status: {
      type: "string",
      enum: ["requested", "approved", "processing", "paid", "failed",
             "rejected", "cancelled"],
      description:
        "A fresh request is \"requested\" — no money has moved. \"paid\" " +
        "is reachable only after ops approval, provider processing and " +
        "an exact-amount provider confirmation recorded by ops.",
    },
    allocations: {
      type: "array", minItems: 1,
      items: obj(["earningId", "amountMinor", "status"], {
        earningId: str(),
        amountMinor: int({ minimum: 1, maximum: MAX_SAFE }),
        status: { type: "string", enum: ["reserved", "released", "settled"] },
        paidOutMinor: int({ minimum: 0 }),
      }),
    },
    debitCoverMinor: int({ minimum: 0 }),
    approvedBy: nullableStr(), rejectedReason: nullableStr(),
    cancelledBy: nullableStr(), providerRef: nullableStr(),
    processingStartedAt: nullableDateTime(),
    confirmationRef: nullableStr(), paidAt: nullableDateTime(),
    failureReason: nullableStr(), providerFailureRef: nullableStr(),
    version: int({ minimum: 1 }),
    createdAt: dateTime(), updatedAt: dateTime(),
    replayed: {
      type: "boolean", const: true,
      description: "Present only when the idempotency key replayed the original payout (still 201).",
    },
  },
);

// ---- portfolio ------------------------------------------------------------

const provenanceEnum = {
  type: "string",
  enum: ["self_reported", "platform_verified", "institution_confirmed"],
};
const provenanceProps = rejectedProps(
  ["provenance", "verifiedBy", "verifiedAt", "evidenceRef", "verificationStatus"],
  "Forwarded precisely so the service rejects self-verification: " +
  "provenance other than \"self_reported\", or any non-null " +
  "verifiedBy/verifiedAt/evidenceRef/verificationStatus, is 403 " +
  "PROVENANCE_FORBIDDEN. Absent, null, or provenance " +
  "\"self_reported\" is ignored — owner claims are always self_reported.");
const portfolioOptText = (maxLength, description) => ({
  type: ["string", "null"], maxLength,
  description: description ??
    `Absent, null or "" becomes null; otherwise trimmed, non-empty, <= ${maxLength} chars.`,
});
const linkItem = obj(["kind", "url", "label"], {
  kind: {
    type: "string",
    enum: ["website", "github", "gitlab", "linkedin", "behance",
           "dribbble", "youtube", "blog", "other"],
  },
  url: str({ format: "uri" }), label: nullableStr(),
});
const sectionItem = obj(["key", "visible"], {
  key: { type: "string", enum: ["about", "projects", "cv", "skills", "contact"] },
  visible: bool(),
});
const snapshotProject = obj(
  ["slug", "title", "summary", "description", "role", "skills",
   "liveUrl", "repoUrl", "media", "startDate", "endDate", "current",
   "featured", "provenance"],
  {
    slug: str(), title: str(), summary: nullableStr(),
    description: nullableStr(), role: nullableStr(),
    skills: { type: "array", items: str() },
    liveUrl: nullableStr(), repoUrl: nullableStr(),
    media: {
      type: "array", maxItems: 10,
      items: obj(["url", "fileRef", "alt"], {
        url: nullableStr(), fileRef: nullableStr(), alt: str(),
      }),
    },
    startDate: { type: ["string", "null"], format: "date" },
    endDate: { type: ["string", "null"], format: "date" },
    current: bool(), featured: bool(), provenance: provenanceEnum,
  },
);
const snapshotCv = obj(
  ["type", "title", "organization", "locationText", "description",
   "highlights", "level", "credentialUrl", "startDate", "endDate",
   "current", "expiresDate", "provenance"],
  {
    type: {
      type: "string",
      enum: ["experience", "education", "certification", "award",
             "publication", "language", "volunteering", "course"],
    },
    title: str(), organization: nullableStr(), locationText: nullableStr(),
    description: nullableStr(),
    highlights: { type: "array", items: str() },
    level: nullableStr(), credentialUrl: nullableStr(),
    startDate: { type: ["string", "null"], format: "date" },
    endDate: { type: ["string", "null"], format: "date" },
    current: bool(),
    expiresDate: { type: ["string", "null"], format: "date" },
    provenance: provenanceEnum,
  },
);
const snapshotSkill = obj(["name", "level", "yearsExperience", "provenance"], {
  name: str(),
  level: { type: "string", enum: ["beginner", "intermediate", "advanced", "expert"] },
  yearsExperience: { type: ["integer", "null"], minimum: 0, maximum: 60 },
  provenance: provenanceEnum,
});
const snapshotContent = obj(
  ["slug", "displayName", "headline", "bio", "locationText",
   "avatarFileRef", "links", "theme", "sections", "contact",
   "projects", "cv", "skills"],
  {
    slug: str(), displayName: str(), headline: nullableStr(),
    bio: nullableStr({
      description: "Null when the about section is hidden, even if a bio exists.",
    }),
    locationText: nullableStr(), avatarFileRef: nullableStr(),
    links: { type: "array", items: linkItem, maxItems: 10 },
    theme: {
      type: "string",
      enum: ["minimal", "classic", "modern", "academic", "creative"],
    },
    sections: {
      type: "array", minItems: 1, maxItems: 5,
      items: { type: "string", enum: ["about", "projects", "cv", "skills", "contact"] },
      description: "Visible section keys only, in owner-chosen order.",
    },
    contact: {
      type: "object",
      properties: { email: str(), phone: str() },
      additionalProperties: false,
      description:
        "Only fields the owner explicitly opted to show (and only " +
        "while the contact section is visible); otherwise empty.",
    },
    projects: { type: "array", items: snapshotProject },
    cv: { type: "array", items: snapshotCv },
    skills: { type: "array", items: snapshotSkill },
  },
);
const portfolioOwn = obj(
  ["id", "ownerId", "slug", "displayName", "headline", "bio",
   "locationText", "avatarFileRef", "contactEmail", "contactPhone",
   "showEmail", "showPhone", "links", "theme", "sections", "status",
   "version", "publishVersion", "publishedSnapshot", "publishHistory",
   "firstPublishedAt", "publishedAt", "suspensionReason",
   "createdAt", "updatedAt"],
  {
    id: str(), ownerId: str(), slug: str(), displayName: str(),
    headline: nullableStr(), bio: nullableStr(),
    locationText: nullableStr(), avatarFileRef: nullableStr(),
    contactEmail: nullableStr(), contactPhone: nullableStr(),
    showEmail: bool(), showPhone: bool(),
    links: { type: "array", items: linkItem, maxItems: 10 },
    theme: snapshotContent.properties.theme,
    sections: { type: "array", items: sectionItem, minItems: 5, maxItems: 5 },
    status: {
      type: "string",
      enum: ["draft", "published", "unpublished", "suspended", "archived"],
    },
    version: int({ minimum: 1 }),
    publishVersion: int({ minimum: 0 }),
    publishedSnapshot: {
      type: ["object", "null"],
      required: ["publishVersion", "contentHash", "publishedAt", "content"],
      properties: {
        publishVersion: int({ minimum: 1 }),
        contentHash: str({ pattern: "^[0-9a-f]{64}$" }),
        publishedAt: dateTime(), content: snapshotContent,
      },
      additionalProperties: false,
      description: "Immutable snapshot frozen at publish; later edits do not leak into it until republish.",
    },
    publishHistory: {
      type: "array",
      items: obj(["publishVersion", "contentHash", "publishedAt", "by"], {
        publishVersion: int({ minimum: 1 }),
        contentHash: str({ pattern: "^[0-9a-f]{64}$" }),
        publishedAt: dateTime(), by: str(),
      }),
    },
    firstPublishedAt: nullableDateTime(), publishedAt: nullableDateTime(),
    suspensionReason: nullableStr(),
    createdAt: dateTime(), updatedAt: dateTime(),
  },
);
const portfolioFields = {
  slug: str({
    minLength: 3, maxLength: 50,
    description:
      "Trimmed and lowercased; 3-50 chars of a-z 0-9 and single " +
      "hyphens, not starting/ending with one. Reserved names (admin, " +
      "cv, portfolio, ...) are 400 RESERVED_SLUG; a taken slug (never " +
      "reused, even after archiving) is 409 SLUG_TAKEN.",
  }),
  displayName: str({ minLength: 2, maxLength: 80, description: "Trimmed, 2-80 chars." }),
  headline: portfolioOptText(160),
  bio: portfolioOptText(3000),
  locationText: portfolioOptText(120),
  avatarFileRef: portfolioOptText(512),
  contactEmail: {
    type: ["string", "null"], maxLength: 254,
    description: "Absent, null or \"\" means none; otherwise trimmed, lowercased and shape-checked. Private unless showEmail is set and the site is (re)published.",
  },
  contactPhone: {
    type: ["string", "null"], minLength: 6, maxLength: 24,
    description: "Absent, null or \"\" means none; otherwise digits with optional leading + and spaces/parentheses/hyphens. Private unless showPhone is set and the site is (re)published.",
  },
  showEmail: {
    type: ["boolean", "null"],
    description: "Absent or null defaults to false; a non-boolean is 400 VALIDATION, never coerced. True requires contactEmail.",
  },
  showPhone: {
    type: ["boolean", "null"],
    description: "Absent or null defaults to false; a non-boolean is 400 VALIDATION, never coerced. True requires contactPhone.",
  },
  links: {
    type: ["array", "null"], maxItems: 10,
    items: {
      type: "object", required: ["url"],
      properties: {
        kind: {
          type: ["string", "null"],
          enum: ["website", "github", "gitlab", "linkedin", "behance",
                 "dribbble", "youtube", "blog", "other", null],
          description: "Absent or null defaults to \"other\"; trimmed and lowercased otherwise.",
        },
        url: str({
          maxLength: 2048,
          description: "Required https URL without embedded credentials; duplicate urls are 400 VALIDATION.",
        }),
        label: portfolioOptText(60),
      },
    },
    description: "Absent or null means []; more than 10 (default limit) is 422 LIMIT_EXCEEDED.",
  },
  theme: {
    type: ["string", "null"],
    enum: ["minimal", "classic", "modern", "academic", "creative", null],
    description: "Absent or null defaults to \"minimal\" on create (on PATCH, null is refused); trimmed and lowercased.",
  },
  sections: {
    type: ["array", "null"], minItems: 1, maxItems: 5,
    items: {
      description:
        "A section key string (\"about\") or { key, visible }; keys " +
        "are trimmed/lowercased, visible absent or null defaults to " +
        "true, a non-boolean visible is 400 VALIDATION.",
    },
    description:
      "Absent or null means all five visible; omitted sections are " +
      "appended hidden, duplicates and an all-hidden set are 400 " +
      "VALIDATION, and an empty array is refused (not a default).",
  },
  idempotencyKey: {
    description:
      "Optional; a falsy value (absent, null, \"\", false) means no " +
      "idempotency. A truthy key must be a string, trimmed, <= 128 " +
      "chars: same key + same payload replays the original result " +
      "(still 201), same key + different payload is 409 IDEMPOTENCY_CONFLICT.",
  },
  ...provenanceProps,
};
const itemProvenanceProps = {
  status: { type: "string", enum: ["draft", "published", "archived"] },
  provenance: provenanceEnum,
  verifiedBy: nullableStr(), verifiedAt: nullableDateTime(),
  evidenceRef: nullableStr(),
  version: int({ minimum: 1 }),
  createdAt: dateTime(), updatedAt: dateTime(),
};
const projectView = obj(
  ["id", "portfolioId", "ownerId", "slug", "title", "summary",
   "description", "role", "skills", "liveUrl", "repoUrl", "media",
   "startDate", "endDate", "current", "featured", "visibility",
   "sortOrder", ...Object.keys(itemProvenanceProps)],
  {
    id: str(), portfolioId: str(), ownerId: str(), slug: str(),
    title: str(), summary: nullableStr(), description: nullableStr(),
    role: nullableStr(),
    skills: { type: "array", items: str(), maxItems: 20 },
    liveUrl: nullableStr(), repoUrl: nullableStr(),
    media: snapshotProject.properties.media,
    startDate: { type: ["string", "null"], format: "date" },
    endDate: { type: ["string", "null"], format: "date" },
    current: bool(), featured: bool(),
    visibility: { type: "string", enum: ["public", "private"] },
    sortOrder: {
      type: ["integer", "null"], minimum: 0, maximum: 100000,
      description: "Null only after a PATCH that sent sortOrder: null (stored as sent).",
    },
    ...itemProvenanceProps,
  },
);
const cvEntryView = obj(
  ["id", "portfolioId", "ownerId", "type", "title", "organization",
   "locationText", "description", "highlights", "level",
   "credentialId", "credentialUrl", "startDate", "endDate", "current",
   "expiresDate", "visibility", "sortOrder",
   ...Object.keys(itemProvenanceProps)],
  {
    id: str(), portfolioId: str(), ownerId: str(),
    type: snapshotCv.properties.type, title: str(),
    organization: nullableStr(), locationText: nullableStr(),
    description: nullableStr(),
    highlights: { type: "array", items: str(), maxItems: 20 },
    level: nullableStr(), credentialId: nullableStr(),
    credentialUrl: nullableStr(),
    startDate: { type: ["string", "null"], format: "date" },
    endDate: { type: ["string", "null"], format: "date" },
    current: bool(),
    expiresDate: { type: ["string", "null"], format: "date" },
    visibility: { type: "string", enum: ["public", "private"] },
    sortOrder: projectView.properties.sortOrder,
    ...itemProvenanceProps,
  },
);
const skillView = obj(
  ["id", "portfolioId", "ownerId", "name", "level", "yearsExperience",
   "visibility", "provenance", "verifiedBy", "verifiedAt",
   "evidenceRef", "version", "createdAt", "updatedAt"],
  {
    id: str(), portfolioId: str(), ownerId: str(), name: str(),
    level: snapshotSkill.properties.level,
    yearsExperience: { type: ["integer", "null"], minimum: 0, maximum: 60 },
    visibility: { type: "string", enum: ["public", "private"] },
    provenance: provenanceEnum,
    verifiedBy: nullableStr(), verifiedAt: nullableDateTime(),
    evidenceRef: nullableStr(),
    version: int({ minimum: 1 }),
    createdAt: dateTime(), updatedAt: dateTime(),
  },
);
const cvDocEntry = obj(
  ["title", "organization", "locationText", "description", "level",
   "credentialUrl", "credentialId", "startDate", "endDate", "current",
   "expiresDate", "provenance"],
  {
    title: str(), organization: nullableStr(), locationText: nullableStr(),
    description: nullableStr(), level: nullableStr(),
    credentialUrl: nullableStr(), credentialId: nullableStr(),
    startDate: { type: ["string", "null"], format: "date" },
    endDate: {
      type: ["string", "null"], format: "date",
      description: "Null while current is true.",
    },
    current: bool(),
    expiresDate: { type: ["string", "null"], format: "date" },
    provenance: provenanceEnum,
  },
);
const cvDocument = obj(
  ["basics", "work", "education", "certificates", "awards",
   "publications", "languages", "volunteer", "courses", "skills",
   "projects", "meta"],
  {
    basics: obj(
      ["name", "headline", "summary", "locationText", "email", "phone", "slug", "links"],
      {
        name: str(), headline: nullableStr(), summary: nullableStr(),
        locationText: nullableStr(),
        email: nullableStr({
          description: "Only when the owner opted to show it in the published snapshot; otherwise null.",
        }),
        phone: nullableStr({
          description: "Only when the owner opted to show it in the published snapshot; otherwise null.",
        }),
        slug: str(),
        links: { type: "array", items: linkItem, maxItems: 10 },
      },
    ),
    work: { type: "array", items: cvDocEntry },
    education: { type: "array", items: cvDocEntry },
    certificates: { type: "array", items: cvDocEntry },
    awards: { type: "array", items: cvDocEntry },
    publications: { type: "array", items: cvDocEntry },
    languages: { type: "array", items: cvDocEntry },
    volunteer: { type: "array", items: cvDocEntry },
    courses: { type: "array", items: cvDocEntry },
    skills: { type: "array", items: snapshotSkill },
    projects: {
      type: "array",
      items: obj(
        ["slug", "title", "summary", "role", "skills", "liveUrl",
         "repoUrl", "startDate", "endDate", "current", "provenance"],
        {
          slug: str(), title: str(), summary: nullableStr(),
          role: nullableStr(),
          skills: { type: "array", items: str() },
          liveUrl: nullableStr(), repoUrl: nullableStr(),
          startDate: { type: ["string", "null"], format: "date" },
          endDate: { type: ["string", "null"], format: "date" },
          current: bool(), provenance: provenanceEnum,
        },
      ),
    },
    meta: obj(["source", "generatedAt", "format", "provenanceNote"], {
      source: str({
        description: "published_snapshot_v<N> for the public export — generated from the frozen snapshot, never live drafts.",
      }),
      generatedAt: dateTime(),
      format: { type: "string", const: "json" },
      provenanceNote: str(),
    }),
  },
);

// ---- jobs -----------------------------------------------------------------

const jobCategories = [
  "software-development", "web-development", "mobile-app-development",
  "devops-and-cloud", "qa-and-testing", "data-and-ai",
  "cybersecurity-remote", "product-management", "ui-ux-design",
  "graphic-design", "video-and-animation", "writing-and-translation",
  "copywriting", "digital-marketing", "seo-and-content-strategy",
  "social-media-management", "customer-support-remote", "sales-remote",
  "operations-remote", "virtual-assistance",
  "accounting-and-finance-remote", "human-resources-remote",
  "online-tutoring", "course-creation", "ecommerce-remote",
  "legal-documents-remote",
];
const jobsForbidden = {
  ...rejectedProps(
    ["officeAddress", "workAddress", "postalAddress", "address",
     "location", "onSite", "inPerson", "hybrid", "relocationRequired",
     "travelRequired", "siteVisit", "meetInPerson", "physicalPresence"],
    "Remote-only: a value that is neither null nor false is forwarded " +
    "precisely so the service rejects it with 400 REMOTE_ONLY; absent, " +
    "null or false is ignored."),
  workMode: {
    description:
      "Absent or null is ignored; \"remote\"/\"fully-remote\"/" +
      "\"work-from-home\" (String()-coerced, case-insensitive) is " +
      "accepted and stored as \"remote\"; anything else is 400 REMOTE_ONLY.",
  },
  ...rejectedProps(
    ["nid", "nationalId", "passportNumber", "tradeLicenseNumber",
     "taxId", "bankAccount", "password", "otp"],
    "Sensitive document number: any non-null value (false included) " +
    "is forwarded precisely so the service rejects it with 400 " +
    "SENSITIVE_DATA; absent or null is ignored."),
};
// Employer registration forwards the same forbidden fields but the
// service only checks the sensitive ones there — on-site fields are
// silently ignored on this route (the remote-only check runs on job
// postings/applications), and the schema must not claim otherwise.
const jobsEmployerForbidden = {
  ...rejectedProps(
    ["officeAddress", "workAddress", "postalAddress", "address",
     "location", "onSite", "inPerson", "hybrid", "relocationRequired",
     "travelRequired", "siteVisit", "meetInPerson", "physicalPresence",
     "workMode"],
    "Forwarded but NOT checked on employer registration: silently " +
    "ignored here. The remote-only rejection runs on job postings " +
    "and applications."),
  ...rejectedProps(
    ["nid", "nationalId", "passportNumber", "tradeLicenseNumber",
     "taxId", "bankAccount", "password", "otp"],
    "Sensitive document number: any non-null value (false included) " +
    "is rejected with 400 SENSITIVE_DATA; absent or null is ignored."),
};
const employerPublic = obj(
  ["id", "name", "slug", "websiteUrl", "description", "industry",
   "country", "verified", "verificationStatus", "verifiedAt",
   "publishedJobCount", "createdAt"],
  {
    id: str(), name: str(), slug: str(), websiteUrl: str(),
    description: str(), industry: nullableStr(),
    country: nullableStr({ pattern: "^[A-Z]{2}$" }),
    verified: bool({
      description: "True only while ops verification is current (not expired/suspended) — computed at read time.",
    }),
    verificationStatus: {
      type: "string",
      enum: ["unverified", "pending", "verified", "rejected", "suspended"],
    },
    verifiedAt: nullableDateTime(),
    publishedJobCount: int({ minimum: 0 }),
    createdAt: dateTime(),
  },
);
const employerOwn = obj(
  ["id", "ownerId", "name", "slug", "websiteUrl", "description",
   "industry", "country", "contactEmail", "members",
   "verificationStatus", "verificationEvidenceRefs",
   "verificationSubmittedAt", "verifiedAt", "verificationExpiresAt",
   "verificationDecisionReason", "suspendedAt", "suspensionReason",
   "createdAt", "updatedAt", "verified", "yourRole"],
  {
    id: str(), ownerId: str(), name: str(), slug: str(),
    websiteUrl: str(), description: str(), industry: nullableStr(),
    country: nullableStr({ pattern: "^[A-Z]{2}$" }),
    contactEmail: str(),
    members: {
      type: "array", minItems: 1,
      items: obj(["userId", "role", "addedAt"], {
        userId: str(),
        role: { type: "string", enum: ["owner", "admin", "recruiter", "viewer"] },
        addedAt: dateTime(),
      }),
    },
    verificationStatus: employerPublic.properties.verificationStatus,
    verificationEvidenceRefs: { type: "array", items: str(), maxItems: 5 },
    verificationSubmittedAt: nullableDateTime(),
    verifiedAt: nullableDateTime(),
    verificationExpiresAt: nullableDateTime(),
    verificationDecisionReason: nullableStr(),
    suspendedAt: nullableDateTime(), suspensionReason: nullableStr(),
    createdAt: dateTime(), updatedAt: dateTime(),
    verified: employerPublic.properties.verified,
    yourRole: {
      type: ["string", "null"],
      enum: ["owner", "admin", "recruiter", "viewer", null],
      description: "The caller's member role; null for ops who are not members.",
    },
  },
);
const jobView = obj(
  ["id", "employerId", "createdBy", "title", "description", "category",
   "employmentType", "experienceLevel", "workMode", "skills",
   "languages", "eligibleCountries", "timezoneOverlapHours",
   "salaryMinMinor", "salaryMaxMinor", "salaryCurrency", "salaryPeriod",
   "openings", "screeningQuestions", "applicationDeadline", "status",
   "publishedAt", "closedReason", "createdAt", "updatedAt", "employer"],
  {
    id: str(), employerId: str(), createdBy: str(), title: str(),
    description: str(),
    category: { type: "string", enum: jobCategories },
    employmentType: {
      type: "string",
      enum: ["full-time", "part-time", "contract", "internship", "temporary"],
    },
    experienceLevel: {
      type: "string",
      enum: ["entry", "junior", "mid", "senior", "lead", "executive"],
    },
    workMode: { type: "string", const: "remote" },
    skills: { type: "array", items: str(), minItems: 1, maxItems: 15 },
    languages: { type: "array", items: str(), maxItems: 10 },
    eligibleCountries: {
      type: "array", items: str({ pattern: "^[A-Z]{2}$" }), maxItems: 50,
      description: "Empty means worldwide.",
    },
    timezoneOverlapHours: { type: ["integer", "null"], minimum: 0, maximum: 24 },
    salaryMinMinor: { type: ["integer", "null"], minimum: 1, maximum: MAX_SAFE },
    salaryMaxMinor: { type: ["integer", "null"], minimum: 1, maximum: MAX_SAFE },
    salaryCurrency: nullableStr({ pattern: "^[A-Z]{3}$" }),
    salaryPeriod: {
      type: ["string", "null"],
      enum: ["hourly", "monthly", "yearly", null],
    },
    openings: int({ minimum: 1, maximum: 1000 }),
    screeningQuestions: { type: "array", items: str(), maxItems: 5 },
    applicationDeadline: dateTime(),
    status: {
      type: "string",
      enum: ["draft", "published", "paused", "filled", "closed", "expired", "archived"],
    },
    publishedAt: nullableDateTime(), closedReason: nullableStr(),
    createdAt: dateTime(), updatedAt: dateTime(),
    employer: {
      type: ["object", "null"],
      required: ["id", "name", "slug", "verified"],
      properties: {
        id: str(), name: str(), slug: str(), verified: bool(),
      },
      additionalProperties: false,
    },
    applicationCount: int({
      minimum: 0,
      description: "Present only for employer members/ops (and on create/patch/publish); never on the public board.",
    }),
  },
);
const jobFields = {
  title: str({ minLength: 5, maxLength: 120, description: "Trimmed, 5-120 chars." }),
  description: str({ minLength: 50, maxLength: 10000, description: "Trimmed, 50-10000 chars." }),
  category: {
    type: "string", enum: jobCategories,
    description: "Trimmed and lowercased; only remote-job categories exist, anything else is 400 INVALID_CATEGORY.",
  },
  employmentType: {
    type: "string",
    enum: ["full-time", "part-time", "contract", "internship", "temporary"],
    description: "Trimmed and lowercased server-side.",
  },
  experienceLevel: {
    type: ["string", "null"],
    enum: ["entry", "junior", "mid", "senior", "lead", "executive", null],
    description: "Absent or null defaults to \"mid\"; trimmed and lowercased otherwise.",
  },
  skills: slugListField(15,
    "At least one skill after normalisation (trimmed, lowercased, " +
    "spaces become hyphens, de-duplicated, at most 15); absent, null " +
    "or [] is 400 VALIDATION."),
  languages: languageListField,
  eligibleCountries: {
    type: ["array", "null"], maxItems: 50,
    items: str({ pattern: "^[A-Za-z]{2}$" }),
    description: "Absent or null means worldwide ([]); entries are trimmed, UPPERCASED and de-duplicated ISO alpha-2 codes.",
  },
  timezoneOverlapHours: {
    type: ["integer", "null"], minimum: 0, maximum: 24,
    description: "Absent or null means no overlap requirement.",
  },
  salaryMinMinor: {
    type: ["integer", "null"], minimum: 1, maximum: MAX_SAFE,
    description: "Salary range in minor units: min and max together or neither; a lone bound is 400 VALIDATION. Floats refused, never rounded.",
  },
  salaryMaxMinor: {
    type: ["integer", "null"], minimum: 1, maximum: MAX_SAFE,
    description: "Must be >= salaryMinMinor; given together with it or neither.",
  },
  salaryCurrency: {
    type: ["string", "null"], minLength: 3, maxLength: 3,
    pattern: "^[A-Za-z]{3}$",
    description: "Required with a salary range (trimmed, UPPERCASED); a truthy currency/period without a range is 400 VALIDATION, null/absent without a range is ignored.",
  },
  salaryPeriod: {
    type: ["string", "null"],
    enum: ["hourly", "monthly", "yearly", null],
    description: "Required with a salary range; trimmed and lowercased.",
  },
  openings: {
    type: ["integer", "null"], minimum: 1, maximum: 1000,
    description: "Absent or null defaults to 1.",
  },
  screeningQuestions: {
    type: ["array", "null"], maxItems: 5,
    items: str({ minLength: 5, maxLength: 300 }),
    description: "Absent or null means []; at most 5 (default limit), each trimmed 5-300 chars.",
  },
  applicationDeadline: isoCoercedField(
    "Required; parsed with new Date() (any value Date accepts, incl. " +
    "a JSON number, is coerced) and normalised to ISO. A past " +
    "deadline may be drafted but publishing then is 400 VALIDATION."),
  ...jobsForbidden,
};
const applicationProps = {
  id: str(), jobId: str(), employerId: str(), applicantId: str(),
  coverLetter: str(), resumeRef: nullableStr(), resumeUrl: nullableStr(),
  portfolioUrl: nullableStr(),
  answers: { type: "array", items: str() },
  expectedSalaryMinor: { type: ["integer", "null"], minimum: 1, maximum: MAX_SAFE },
  expectedSalaryCurrency: nullableStr({ pattern: "^[A-Z]{3}$" }),
  status: {
    type: "string",
    enum: ["submitted", "screening", "shortlisted", "interview", "offer",
           "hired", "rejected", "withdrawn"],
  },
  rejectionReason: {
    type: ["string", "null"],
    enum: ["not_qualified", "experience_mismatch", "skills_mismatch",
           "salary_expectation", "position_filled", "no_response",
           "other", null],
  },
  rejectionNote: nullableStr(),
  createdAt: dateTime(), updatedAt: dateTime(),
};
const applicationApplicant = obj(
  [...Object.keys(applicationProps), "history"],
  {
    ...applicationProps,
    history: {
      type: "array", minItems: 1,
      items: obj(["status", "at"], {
        status: applicationProps.status, at: dateTime(),
      }),
      description: "Applicant view: who moved it (by) and internalNotes are stripped, never sent.",
    },
  },
);
const applicationEmployer = obj(
  [...Object.keys(applicationProps), "internalNotes", "history"],
  {
    ...applicationProps,
    internalNotes: {
      type: "array",
      items: obj(["id", "authorId", "note", "at"], {
        id: str(), authorId: str(), note: str(), at: dateTime(),
      }),
    },
    history: {
      type: "array", minItems: 1,
      items: obj(["status", "at", "by"], {
        status: applicationProps.status, at: dateTime(), by: str(),
      }),
    },
  },
);

// ---- booking --------------------------------------------------------------

const offeringView = obj(
  ["id", "slug", "hostId", "title", "description", "durationMinutes",
   "priceMinor", "currency", "capacity", "bufferMinutes",
   "minNoticeMinutes", "maxAdvanceDays", "fullRefundBeforeHours",
   "partialRefundBeforeHours", "partialRefundPercent", "meetingRef",
   "status", "publishedAt", "createdAt", "updatedAt"],
  {
    id: str(), slug: str(), hostId: str(), title: str(),
    description: nullableStr(),
    durationMinutes: int({ minimum: 5, maximum: 1440 }),
    priceMinor: int({ minimum: 0, maximum: MAX_SAFE }),
    currency: nullableStr({ pattern: "^[A-Z]{3}$" }),
    capacity: int({ minimum: 1, maximum: 10000 }),
    bufferMinutes: int({ minimum: 0, maximum: 1440 }),
    minNoticeMinutes: int({ minimum: 0, maximum: 525600 }),
    maxAdvanceDays: { type: ["integer", "null"], minimum: 1, maximum: 3650 },
    fullRefundBeforeHours: int({ minimum: 0, maximum: 8760 }),
    partialRefundBeforeHours: { type: ["integer", "null"], minimum: 0, maximum: 8760 },
    partialRefundPercent: { type: ["integer", "null"], minimum: 1, maximum: 99 },
    meetingRef: nullableStr({
      description: "Null in every public view; only the host/admin view carries the host-supplied meeting reference.",
    }),
    status: { type: "string", enum: ["draft", "published", "archived"] },
    publishedAt: nullableDateTime(),
    createdAt: dateTime(), updatedAt: dateTime(),
  },
);
const offeringFields = {
  slug: str({
    maxLength: 120, pattern: "^[a-z0-9]+(?:-[a-z0-9]+)*$",
    description: "Exact lowercase kebab-case, <= 120 chars — NOT lowercased server-side, uppercase is 400 VALIDATION_FAILED. A taken slug is 409 SLUG_TAKEN.",
  }),
  title: str({ minLength: 1, maxLength: 200, description: "Trimmed, non-empty, <= 200 chars." }),
  description: {
    type: ["string", "null"], maxLength: 5000,
    description: "Absent or null means none; a string is stored as sent (not trimmed, empty allowed), <= 5000 chars.",
  },
  durationMinutes: int({
    minimum: 5, maximum: 1440,
    description: "Required integer 5-1440; null is refused (defaults do not apply to null).",
  }),
  priceMinor: int({
    minimum: 0, maximum: MAX_SAFE,
    description: "Absent defaults to 0 (free); null is 400 INVALID_PRICE. Safe integer minor units, floats refused.",
  }),
  currency: {
    type: ["string", "null"], pattern: "^[A-Z]{3}$",
    description: "Uppercase ISO code exactly as sent (lowercase is 400 INVALID_CURRENCY, never uppercased); required when priceMinor > 0, may be null/absent when free.",
  },
  capacity: int({
    minimum: 1, maximum: 10000,
    description: "Absent defaults to 1; null is refused.",
  }),
  bufferMinutes: int({
    minimum: 0, maximum: 1440,
    description: "Absent defaults to 0; null is refused.",
  }),
  minNoticeMinutes: int({
    minimum: 0, maximum: 525600,
    description: "Absent defaults to 0; null is refused.",
  }),
  maxAdvanceDays: {
    type: ["integer", "null"], minimum: 1, maximum: 3650,
    description: "Absent or null means bookings may be made any time ahead.",
  },
  fullRefundBeforeHours: int({
    minimum: 0, maximum: 8760,
    description: "Absent defaults to 24; null is refused.",
  }),
  partialRefundBeforeHours: {
    type: ["integer", "null"], minimum: 0, maximum: 8760,
    description: "Absent or null means no partial tier; must be set together with partialRefundPercent and be < fullRefundBeforeHours.",
  },
  partialRefundPercent: {
    type: ["integer", "null"], minimum: 1, maximum: 99,
    description: "Absent or null means no partial tier; must be set together with partialRefundBeforeHours.",
  },
  meetingRef: {
    type: ["string", "null"], maxLength: 2000,
    description: "Host-supplied meeting reference, stored as sent (empty allowed); never shown publicly or before a confirmed booking.",
  },
};
const availabilityView = obj(
  ["id", "offeringId", "weekday", "startTime", "endTime", "timezone",
   "effectiveFrom", "effectiveTo", "createdAt"],
  {
    id: str(), offeringId: str(),
    weekday: int({ minimum: 0, maximum: 6 }),
    startTime: str({ pattern: "^([01][0-9]|2[0-3]):[0-5][0-9]$" }),
    endTime: str({ pattern: "^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$" }),
    timezone: str(), effectiveFrom: { type: ["string", "null"], format: "date" },
    effectiveTo: { type: ["string", "null"], format: "date" },
    createdAt: dateTime(),
  },
);
const blackoutView = obj(["id", "offeringId", "date", "reason", "createdAt"], {
  id: str(), offeringId: str(),
  date: { type: "string", format: "date" },
  reason: nullableStr(), createdAt: dateTime(),
});
const slotView = obj(
  ["id", "offeringId", "startAt", "endAt", "status", "cancelReason",
   "createdAt", "updatedAt", "hostId", "capacity", "bookedCount",
   "remainingCapacity", "isFull", "isPast"],
  {
    id: str(), offeringId: str(),
    startAt: dateTime(), endAt: dateTime(),
    status: { type: "string", enum: ["open", "closed", "cancelled"] },
    cancelReason: nullableStr(),
    createdAt: dateTime(), updatedAt: dateTime(),
    hostId: str(), capacity: int({ minimum: 1 }),
    bookedCount: int({
      minimum: 0,
      description: "Live bookings only (confirmed + unexpired payment holds), counted at read time.",
    }),
    remainingCapacity: int({ minimum: 0 }),
    isFull: bool(), isPast: bool(),
  },
);
const bookingView = obj(
  ["id", "slotId", "offeringId", "clientId", "status", "priceMinor",
   "currency", "policy", "paymentId", "paidAt", "holdExpiresAt",
   "refundStatus", "refundAmountMinor", "refundId", "refundedAt",
   "refundReason", "cancelledAt", "cancelReason", "notes",
   "createdAt", "updatedAt", "startAt", "endAt", "hostId", "meetingRef"],
  {
    id: str(), slotId: str(), offeringId: str(), clientId: str(),
    status: {
      type: "string",
      enum: ["pending_payment", "confirmed", "cancelled_by_client",
             "cancelled_by_host", "completed", "no_show_client",
             "no_show_host", "expired"],
      description:
        "A paid booking starts pending_payment (a time-boxed hold, " +
        "default 15 minutes) and is confirmed only by host-verified " +
        "payment; a free booking is confirmed at once. An unpaid hold " +
        "past holdExpiresAt reads as expired.",
    },
    priceMinor: int({ minimum: 0, maximum: MAX_SAFE }),
    currency: nullableStr({ pattern: "^[A-Z]{3}$" }),
    policy: obj(
      ["fullRefundBeforeHours", "partialRefundBeforeHours", "partialRefundPercent"],
      {
        fullRefundBeforeHours: int({ minimum: 0, maximum: 8760 }),
        partialRefundBeforeHours: { type: ["integer", "null"], minimum: 0, maximum: 8760 },
        partialRefundPercent: { type: ["integer", "null"], minimum: 1, maximum: 99 },
      },
    ),
    paymentId: nullableStr(), paidAt: nullableDateTime(),
    holdExpiresAt: nullableDateTime(),
    refundStatus: {
      type: "string",
      enum: ["none", "not_eligible", "pending", "failed", "refunded"],
      description:
        "pending means a refund is owed but NOT yet paid — only an " +
        "exact-echo refund processor confirmation may set refunded; " +
        "the wired app injects none, so refunds stay pending today.",
    },
    refundAmountMinor: int({ minimum: 0, maximum: MAX_SAFE }),
    refundId: nullableStr(), refundedAt: nullableDateTime(),
    refundReason: nullableStr(),
    cancelledAt: nullableDateTime(), cancelReason: nullableStr(),
    notes: nullableStr(),
    createdAt: dateTime(), updatedAt: dateTime(),
    startAt: dateTime(), endAt: dateTime(), hostId: str(),
    meetingRef: nullableStr({
      description: "Revealed only to the client/host/admin of a confirmed or completed booking; null otherwise.",
    }),
  },
);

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

  // ---- community core (Wave 24) -------------------------------------------
  "GET /api/v1/community/groups": {
    summary: "List public, non-archived groups/channels (anonymous discovery)",
    parameters: [
      queryParam("kind", { type: "string" },
        "Exact-match filter. Any value other than \"group\"/\"channel\" simply matches nothing; it is not validated."),
      queryParam("search", { type: "string" },
        "Case-insensitive substring match on name or description."),
      ...pageParams,
    ],
    responses: {
      "200": ok("Page of groups, most members first.", pageOf(communityGroup)),
    },
  },

  "GET /api/v1/community/groups/by-slug/:slug": {
    summary: "Get one group by slug (private groups hide from non-members)",
    responses: {
      "200": ok("The group. A signed-in active member may read their private group; anonymous callers only public ones.", communityGroup),
      "404": err("404 NOT_FOUND — unknown slug, or a private group the caller is not an active member of (indistinguishable)."),
    },
  },

  "POST /api/v1/community/groups": {
    summary: "Create a group or channel (caller becomes owner)",
    requestBody: jsonBody({
      type: "object",
      required: ["name"],
      properties: {
        name: str({ minLength: 1, maxLength: 100, description: "Trimmed, 1-100 chars; the slug is derived from it (deduplicated with -2, -3, ...)." }),
        description: {
          type: ["string", "null"], maxLength: 2000,
          description: "Optional, trimmed, <= 2000 chars; absent/null becomes \"\". A non-string value is 400 VALIDATION.",
        },
        kind: {
          type: ["string", "null"], enum: ["group", "channel", null],
          description: "Default \"group\" when absent or null; any other value is 400 VALIDATION. Channels: only owner/admins post, no Q&A.",
        },
        visibility: {
          type: ["string", "null"], enum: ["public", "private", null],
          description: "Default \"public\" when absent or null; any other value is 400 VALIDATION.",
        },
        joinPolicy: {
          type: ["string", "null"], enum: ["open", "approval", "invite_only", null],
          description: "Default \"open\" for public, \"approval\" for private (absent or null); any other value is 400 VALIDATION.",
        },
        commentsEnabled: {
          description:
            "Default true when absent or null. The value is stored " +
            "as sent (not coerced to boolean); only a falsy value " +
            "turns comments off. Send a boolean.",
        },
      },
    }, "Only name/description/kind/visibility/joinPolicy/commentsEnabled " +
       "are read (handler allowlist); actor/role/tenant claims in the " +
       "body are stripped and ignored."),
    responses: {
      "201": ok("Created group with memberCount 1 (the owner).", communityGroup),
      "400": err("400 VALIDATION — name/description bounds or kind/visibility/joinPolicy outside their enums."),
      "403": err("403 SUSPENDED — the caller's community access is suspended."),
      "503": err("503 MODULE_DISABLED — community groupCreation/module kill-switch is off."),
    },
  },

  "PATCH /api/v1/community/groups/:id": {
    summary: "Update group settings (owner/admin only)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        name: str({ minLength: 1, maxLength: 100, description: "Trimmed, 1-100 chars when present; the slug does not change." }),
        description: {
          type: ["string", "null"], maxLength: 2000,
          description: "Trimmed, <= 2000 chars when present; null becomes \"\".",
        },
        joinPolicy: { type: "string", enum: ["open", "approval", "invite_only"] },
        commentsEnabled: bool({
          description: "Coerced: only literal true enables; any other present value disables.",
        }),
      },
    }, "Partial update: only name/description/joinPolicy/commentsEnabled " +
       "are read; kind and visibility cannot be changed here and are " +
       "ignored if sent. An empty object changes nothing but updatedAt."),
    responses: {
      "200": ok("Updated group.", communityGroup),
      "400": err("400 VALIDATION — name/description bounds or joinPolicy outside its enum."),
      "403": err("403 NOT_MEMBER (caller is not an active member), BANNED, or FORBIDDEN (member but not owner/admin)."),
      "404": err("404 NOT_FOUND — unknown group id."),
      "503": err("503 MODULE_DISABLED — community module kill-switch is off."),
    },
  },

  "POST /api/v1/community/groups/:id/join": {
    summary: "Join a group (open, approval-pending, or by invite code)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        inviteCode: str({
          description:
            "Optional. Absent or \"\" joins by the group's policy " +
            "(open: active, approval: pending, invite_only: refused). " +
            "A non-empty code is hash-checked against live invites " +
            "and consumed on success. Send a string; the value is " +
            "not type-validated before hashing.",
        }),
      },
    }, "No other body fields are read."),
    responses: {
      "201": ok(
        "The caller's membership: status \"active\" (open/invite) or " +
        "\"pending\" (approval). Re-joining while pending returns the " +
        "same pending membership, still 201.",
        communityMembership),
      "403": err("403 BANNED (banned from this group) or SUSPENDED (community access suspended)."),
      "404": err("404 NOT_FOUND — unknown group id."),
      "409": err("409 ALREADY_MEMBER — already an active member; INVALID_STATE — group is archived (read-only)."),
      "422": err("422 INVITE_INVALID — invite-only group without a code, or the code is invalid/expired/fully used/revoked."),
      "429": err("429 RATE_LIMITED — global limit, or the per-account invite-guessing bucket (default 20/hour) when a code is sent."),
      "503": err("503 MODULE_DISABLED — community module kill-switch is off."),
    },
  },

  "POST /api/v1/community/groups/:id/leave": {
    summary: "Leave a group (owner must transfer ownership first)",
    requestBody: jsonBody({ type: "object", properties: {} },
      "No body fields are read."),
    responses: {
      "200": ok("Left; the membership row is deleted.", obj(["left"], { left: { const: true } })),
      "403": err("403 NOT_MEMBER — not a member, or banned (a ban is not a membership to leave)."),
      "404": err("404 NOT_FOUND — unknown group id."),
      "409": err("409 INVALID_STATE — the owner must transfer ownership before leaving."),
      "503": err("503 MODULE_DISABLED — community module kill-switch is off."),
    },
  },

  "GET /api/v1/community/groups/:id/posts": {
    summary: "List a group's posts (pinned first, then newest)",
    parameters: pageParams,
    responses: {
      "200": ok(
        "Page of posts, including removed tombstones (body \"\"). " +
        "Private groups are readable only by signed-in active members.",
        pageOf(communityPost)),
      "404": err("404 NOT_FOUND — unknown group, or a private group the caller is not an active member of."),
    },
  },

  "POST /api/v1/community/groups/:id/posts": {
    summary: "Create a post in a group (channel: owner/admins only)",
    requestBody: jsonBody({
      type: "object",
      required: ["body"],
      properties: { body: coercedBodyField(10000) },
    }, "Only body is read; author/group come from the session and path."),
    responses: {
      "201": ok("Created post.", communityPost),
      "400": err("400 VALIDATION — body missing, blank or over 10000 chars after trimming."),
      "403": err("403 NOT_MEMBER, BANNED, SUSPENDED, or FORBIDDEN (plain member posting in a channel)."),
      "404": err("404 NOT_FOUND — unknown group id."),
      "409": err("409 INVALID_STATE — group is archived (read-only)."),
      "429": err("429 RATE_LIMITED — global limit or the per-account post bucket (default 10/minute)."),
      "503": err("503 MODULE_DISABLED — community posting/module kill-switch is off."),
    },
  },

  "POST /api/v1/community/posts/:id/comments": {
    summary: "Comment on a post (one reply level)",
    requestBody: jsonBody({
      type: "object",
      required: ["body"],
      properties: {
        body: coercedBodyField(5000),
        parentCommentId: {
          type: ["string", "null"],
          description:
            "Optional parent comment on the same post; absent, null " +
            "or \"\" means a top-level comment. A reply to a reply " +
            "is 400 VALIDATION.",
        },
      },
    }, "Only body/parentCommentId are read."),
    responses: {
      "201": ok("Created comment; the post's commentCount rises.", communityComment),
      "400": err("400 VALIDATION — body bounds, or parentCommentId names a reply (nesting is one level)."),
      "403": err("403 NOT_MEMBER, BANNED, SUSPENDED, or BLOCKED (the post/parent author blocked the caller)."),
      "404": err("404 NOT_FOUND — unknown post, or parent comment not on this post."),
      "409": err("409 INVALID_STATE — archived group, comments turned off, or the post/parent comment is removed."),
      "429": err("429 RATE_LIMITED — global limit or the per-account comment bucket (default 30/minute)."),
      "503": err("503 MODULE_DISABLED — community posting/module kill-switch is off."),
    },
  },

  "POST /api/v1/community/reactions": {
    summary: "Toggle/replace the caller's reaction on a post or comment",
    requestBody: jsonBody({
      type: "object",
      required: ["targetType", "targetId", "type"],
      properties: {
        targetType: {
          type: "string", enum: ["post", "comment"],
          description:
            "Any value other than \"post\" is treated as \"comment\" " +
            "by the service (not validated) — send exactly one of the two.",
        },
        targetId: str({
          description: "Coerced with String(value ?? \"\"); an unknown id is 404 NOT_FOUND.",
        }),
        type: {
          type: "string",
          enum: ["like", "love", "insightful", "celebrate", "support"],
          description: "Coerced with String(value ?? \"\") before the enum check.",
        },
      },
    }, "One reaction per user per target: the same type again toggles " +
       "it off, a different type replaces it."),
    responses: {
      "200": ok(
        "The caller's current reaction (null after toggling off) and " +
        "the target's full reaction counts.",
        obj(["reaction", "counts"], {
          reaction: {
            ...communityReaction, type: ["object", "null"],
            description: "Null when the reaction was toggled off.",
          },
          counts: countMap(),
        })),
      "400": err("400 VALIDATION — type outside the five reaction types."),
      "403": err("403 NOT_MEMBER, BANNED, SUSPENDED, or BLOCKED (the author blocked the caller)."),
      "404": err("404 NOT_FOUND — unknown post/comment id (or its group is gone)."),
      "409": err("409 INVALID_STATE — the target is removed."),
      "503": err("503 MODULE_DISABLED — community posting/module kill-switch is off."),
    },
  },

  "POST /api/v1/community/groups/:id/questions": {
    summary: "Ask a Q&A question in a group (not in channels)",
    requestBody: jsonBody({
      type: "object",
      required: ["title"],
      properties: {
        title: str({ minLength: 1, maxLength: 200, description: "Trimmed, 1-200 chars. A non-string value is 400 VALIDATION (not coerced)." }),
        body: {
          type: ["string", "null"], maxLength: 10000,
          description: "Optional detail, trimmed, <= 10000 chars; absent/null becomes \"\". A non-string value is 400 VALIDATION.",
        },
        tags: {
          type: ["array", "null"], maxItems: 5, uniqueItems: true,
          items: str({ minLength: 1, maxLength: 40 }),
          description:
            "At most 5 tags, each trimmed, <= 40 chars, lowercased " +
            "server-side; duplicates after lowercasing are 400. " +
            "Absent or null means no tags; send an array.",
        },
      },
    }, "Only title/body/tags are read (handler allowlist)."),
    responses: {
      "201": ok("Created question with score 0 and no accepted answer.", communityQuestion),
      "400": err("400 VALIDATION — title/body/tag bounds, over 5 tags, or duplicate tags."),
      "403": err("403 NOT_MEMBER, BANNED, or SUSPENDED."),
      "404": err("404 NOT_FOUND — unknown group id."),
      "409": err("409 INVALID_STATE — archived group, or Q&A attempted in a channel."),
      "429": err("429 RATE_LIMITED — global limit or the per-account question bucket (default 5/minute)."),
      "503": err("503 MODULE_DISABLED — community qa/module kill-switch is off."),
    },
  },

  "POST /api/v1/community/questions/:id/answers": {
    summary: "Answer a question",
    requestBody: jsonBody({
      type: "object",
      required: ["body"],
      properties: { body: coercedBodyField(10000) },
    }, "Only body is read."),
    responses: {
      "201": ok("Created answer; the question's answerCount rises.", communityAnswer),
      "400": err("400 VALIDATION — body missing, blank or over 10000 chars after trimming."),
      "403": err("403 NOT_MEMBER, BANNED, SUSPENDED, or BLOCKED (the asker blocked the caller)."),
      "404": err("404 NOT_FOUND — unknown question id (or its group is gone)."),
      "409": err("409 INVALID_STATE — archived group, or the question is removed."),
      "429": err("429 RATE_LIMITED — global limit or the per-account answer bucket (default 20/minute)."),
      "503": err("503 MODULE_DISABLED — community qa/module kill-switch is off."),
    },
  },

  // ---- chat core (Wave 24) ------------------------------------------------
  // Every chat route needs a session-bound tenant the caller currently
  // belongs to: no tenant context is 403 TENANT_CONTEXT_REQUIRED, a
  // non-member is 403 PERMISSION_DENIED, before the domain runs.
  "GET /api/v1/chat/conversations": {
    summary: "List the caller's conversations in the bound tenant",
    responses: {
      "200": ok(
        "Conversations the caller actively participates in, most " +
        "recent activity first, each with a lastMessage preview. " +
        "No realtime transport exists; clients poll.",
        obj(["conversations"], {
          conversations: { type: "array", items: chatConversationListItem },
        })),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED (tenant gate), or NOT_TENANT_MEMBER."),
    },
  },

  "POST /api/v1/chat/conversations/direct": {
    summary: "Open (or return) the 1:1 conversation with a tenant member",
    requestBody: jsonBody({
      type: "object",
      required: ["otherUserId"],
      properties: {
        otherUserId: chatIdField(
          "The other participant. Both users must belong to the bound " +
          "tenant and share a community group (no stranger contact)."),
      },
    }, "Only otherUserId is read; tenant/actor come from the session."),
    responses: {
      "201": ok("New direct conversation.", obj(["conversation", "created"], {
        conversation: chatConversation, created: { const: true },
      })),
      "200": ok("The existing direct conversation with this user (created: false); never duplicated.", obj(["conversation", "created"], {
        conversation: chatConversation, created: { const: false },
      })),
      "400": err("400 INVALID_ID (otherUserId missing/blank/over 200 chars) or INVALID_PEER (direct chat with yourself)."),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED (tenant gate), NOT_TENANT_MEMBER (either user), BLOCKED (a block exists either way), or NO_SHARED_GROUP (no shared community group)."),
      "429": err("429 RATE_LIMITED — global limit or the create-conversation bucket (default 20/hour); returning an existing conversation is not charged."),
      "503": err("503 MODULE_DISABLED — chat directMessages/module kill-switch is off."),
    },
  },

  "POST /api/v1/chat/conversations/group": {
    summary: "Create a group conversation from tenant members",
    requestBody: jsonBody({
      type: "object",
      required: ["name"],
      properties: {
        name: str({ minLength: 1, maxLength: 120, description: "Trimmed, 1-120 chars; a non-string value is 400 INVALID_NAME." }),
        memberIds: {
          type: "array", items: chatIdField(),
          description:
            "Optional initial members (default none). Duplicates are " +
            "deduplicated and the caller is filtered out; every other " +
            "id must be a current tenant member. Caller plus members " +
            "must fit the group cap (default 500). Null is 400 " +
            "INVALID_MEMBERS, not a default.",
        },
      },
    }, "Only name/memberIds are read."),
    responses: {
      "201": ok("Created group conversation; the caller is its owner.", obj(["conversation", "created"], {
        conversation: chatConversation, created: { const: true },
      })),
      "400": err("400 INVALID_NAME, INVALID_MEMBERS (memberIds not an array), INVALID_ID (a member id), or GROUP_TOO_LARGE (over the member cap)."),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED (tenant gate) or NOT_TENANT_MEMBER (caller or a named member)."),
      "429": err("429 RATE_LIMITED — global limit or the create-conversation bucket (default 20/hour)."),
      "503": err("503 MODULE_DISABLED — chat groups/module kill-switch is off."),
    },
  },

  "GET /api/v1/chat/conversations/:id": {
    summary: "Get one conversation (participant, or tenant moderator)",
    responses: {
      "200": ok("The conversation view with active participants and the caller's unreadCount/muted.", chatConversation),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate."),
      "404": err("404 CONVERSATION_NOT_FOUND — unknown id, another tenant's, or the caller is not a participant/moderator (indistinguishable)."),
    },
  },

  "GET /api/v1/chat/conversations/:id/messages": {
    summary: "List messages (newest page, ascending seq; poll for updates)",
    parameters: [
      queryParam("beforeSeq", { type: "string" },
        "Cursor: only messages with seq below this, read with Number(). Absent means the latest page; a non-numeric value becomes NaN and matches nothing (empty page), never an error."),
      queryParam("limit", { type: "string" },
        "Page size, read with Number(): default 50, floored and clamped to 1-100; a non-numeric value falls back to 50."),
    ],
    responses: {
      "200": ok(
        "The latest page visible to the caller: held/rejected " +
        "messages appear only to their author and moderators, " +
        "blocked authors' group messages are hidden, and history " +
        "from before the caller joined is excluded.",
        obj(["messages", "hasMore", "nextBeforeSeq"], {
          messages: { type: "array", items: chatMessage },
          hasMore: bool(),
          nextBeforeSeq: {
            type: ["integer", "null"], minimum: 1,
            description: "Pass as beforeSeq for the previous page; null on an empty page.",
          },
        })),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate."),
      "404": err("404 CONVERSATION_NOT_FOUND — unknown, other-tenant, or not a participant/moderator."),
    },
  },

  "POST /api/v1/chat/conversations/:id/messages": {
    summary: "Send a message (idempotent on clientMessageId)",
    requestBody: jsonBody({
      type: "object",
      required: ["body"],
      properties: {
        body: chatBodyField,
        clientMessageId: {
          type: ["string", "null"], minLength: 1, maxLength: 200,
          description:
            "Optional retry key, scoped to caller + conversation. " +
            "Absent/null means no idempotency. Same key + same body " +
            "replays the original message with 200; same key + " +
            "different body is 409 IDEMPOTENCY_CONFLICT.",
        },
        replyToId: {
          type: ["string", "null"],
          description:
            "Optional visible message in this conversation to reply " +
            "to; absent/null means no reply. Anything else is " +
            "400 INVALID_REPLY_TARGET.",
        },
      },
    }, "Only body/clientMessageId/replyToId are read. A screened " +
       "message is stored as status \"held\" (author + moderators " +
       "only) and the response says so; nothing claims delivery."),
    responses: {
      "201": ok("Stored message (visible, or held for review).", obj(["message", "created"], {
        message: chatMessage, created: { const: true },
      })),
      "200": ok("Idempotent replay of the original message (created: false).", obj(["message", "created"], {
        message: chatMessage, created: { const: false },
      })),
      "400": err("400 INVALID_BODY (non-string/blank), BODY_TOO_LONG (over 4000 chars), INVALID_ID (clientMessageId shape), or INVALID_REPLY_TARGET."),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED (tenant gate) or BLOCKED (direct chat blocked either way)."),
      "404": err("404 CONVERSATION_NOT_FOUND — unknown, other-tenant, or the caller is not an active participant."),
      "409": err("409 CONVERSATION_ARCHIVED (read-only) or IDEMPOTENCY_CONFLICT (clientMessageId reused with a different body)."),
      "429": err("429 RATE_LIMITED — global limit or the send bucket (default 30/minute); an idempotent replay is not charged."),
      "503": err("503 MODULE_DISABLED — chat sending/module kill-switch is off."),
    },
  },

  "POST /api/v1/chat/conversations/:id/read": {
    summary: "Mark messages read up to a seq (monotonic)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        upToSeq: {
          type: "number",
          description:
            "Optional; absent marks everything read. Read with " +
            "Number(): floored, clamped to 0..lastSeq, and a " +
            "non-numeric value becomes 0 (marks nothing). Marking " +
            "an older seq never un-reads.",
        },
      },
    }, "Only upToSeq is read. Receipts are recorded per message " +
       "actually crossed; nothing is inferred."),
    responses: {
      "200": ok("The caller's read position after the mark.", obj(
        ["conversationId", "lastReadSeq", "unreadCount"], {
          conversationId: str(),
          lastReadSeq: int({ minimum: 0 }),
          unreadCount: int({ minimum: 0 }),
        })),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate."),
      "404": err("404 CONVERSATION_NOT_FOUND — unknown, other-tenant, or not an active participant."),
      "503": err("503 MODULE_DISABLED — chat module kill-switch is off."),
    },
  },

  "PATCH /api/v1/chat/messages/:id": {
    summary: "Edit the caller's message (default 15-minute window)",
    requestBody: jsonBody({
      type: "object",
      required: ["body"],
      properties: { body: chatBodyField },
    }, "Only body is read. An edit that trips screening moves a " +
       "visible message to \"held\"; the response status says so."),
    responses: {
      "200": ok("Updated message view.", chatMessage),
      "400": err("400 INVALID_BODY or BODY_TOO_LONG."),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED (tenant gate) or NOT_AUTHOR (only the author edits)."),
      "404": err("404 MESSAGE_NOT_FOUND (unknown id) or CONVERSATION_NOT_FOUND (caller no longer participates)."),
      "409": err("409 MESSAGE_NOT_EDITABLE (deleted/rejected), CONVERSATION_ARCHIVED, or EDIT_WINDOW_CLOSED (past the edit window)."),
      "429": err("429 RATE_LIMITED — global limit or the edit bucket (default 30/minute)."),
      "503": err("503 MODULE_DISABLED — chat sending/module kill-switch is off."),
    },
  },

  "DELETE /api/v1/chat/messages/:id": {
    summary: "Delete a message (author, or tenant moderator; tombstone stays)",
    requestBody: jsonBody({ type: "object", properties: {} },
      "No body fields are read."),
    responses: {
      "200": ok(
        "The tombstoned message (body null for participants). " +
        "Deleting an already-deleted message returns it again.",
        chatMessage),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate."),
      "404": err("404 MESSAGE_NOT_FOUND — unknown id, or the caller is neither author nor moderator (indistinguishable)."),
      "503": err("503 MODULE_DISABLED — chat sending/module kill-switch is off."),
    },
  },

  "POST /api/v1/chat/messages/:id/reactions": {
    summary: "Toggle the caller's emoji reaction on a visible message",
    requestBody: jsonBody({
      type: "object",
      required: ["emoji"],
      properties: {
        emoji: {
          type: "string",
          enum: ["👍", "❤️", "😂", "😮", "😢", "🙏"],
          description: "Default allowed set; a host may configure a different list.",
        },
      },
    }, "Only emoji is read. The same emoji again removes it; " +
       "different emoji stack."),
    responses: {
      "200": ok("Updated message view with reaction counts and myReactions.", chatMessage),
      "400": err("400 REACTION_NOT_ALLOWED — emoji outside the allowed set."),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate."),
      "404": err("404 MESSAGE_NOT_FOUND (unknown id) or CONVERSATION_NOT_FOUND (caller does not participate)."),
      "409": err("409 MESSAGE_NOT_VISIBLE (held/rejected/deleted) or CONVERSATION_ARCHIVED."),
      "429": err("429 RATE_LIMITED — global limit or the reaction bucket (default 60/minute)."),
      "503": err("503 MODULE_DISABLED — chat reactions/module kill-switch is off."),
    },
  },

  // ---- support core (Wave 24) ---------------------------------------------
  // Tenant-bound: no tenant context is 403 TENANT_CONTEXT_REQUIRED, a
  // non-member 403 PERMISSION_DENIED. Tenant owner/admin derive
  // support "admin", manager (or platform.support.reply) "agent",
  // everyone else "requester"; staff-only rules below use that role.
  "POST /api/v1/support/tickets": {
    summary: "Open a support ticket (idempotent on idempotencyKey)",
    requestBody: jsonBody({
      type: "object",
      required: ["subject", "body"],
      properties: {
        subject: str({ minLength: 3, maxLength: 200, description: "Trimmed, 3-200 chars." }),
        body: str({ minLength: 1, maxLength: 10000, description: "Trimmed, 1-10000 chars; stored as the first public message." }),
        category: {
          type: ["string", "null"],
          enum: ["general", "technical", "billing", "account", "abuse_report", "other", null],
          description: "Default \"general\" when absent or null; any other value is 400 INVALID_CATEGORY.",
        },
        channel: {
          type: ["string", "null"], enum: ["web", "email", "chat", "api", "phone", null],
          description: "Default \"web\" when absent or null; any other value is 400 INVALID_CHANNEL.",
        },
        priority: {
          type: ["string", "null"], enum: [...supportPriorities, null],
          description: "Default \"normal\" when absent or null; any other value is 400 INVALID_PRIORITY.",
        },
        tags: supportTagsField,
        attachments: supportAttachmentsField,
        idempotencyKey: {
          type: ["string", "null"], minLength: 8, maxLength: 128,
          pattern: "^\\S+$",
          description:
            "Optional, 8-128 chars, no whitespace/control. Scoped to " +
            "requester: a replay returns the original ticket with " +
            "200 and deduplicated: true (even while creation is " +
            "kill-switched off).",
        },
        requesterId: {
          ...supportIdField(
          "Optional; defaults to the caller. Staff may open a ticket " +
          "for someone else; a requester naming anyone else is 403. " +
          "Null means the caller."),
          type: ["string", "null"],
        },
        assigneeId: {
          ...supportIdField(
          "Optional initial assignee; staff only (a requester sending " +
          "it is 403). Null/absent means unassigned."),
          type: ["string", "null"],
        },
        team: {
          ...supportIdField("Optional team id; null/absent means none."),
          type: ["string", "null"],
        },
      },
    }, "Only the fields shown are read; tenant/actor/role in the body " +
       "are ignored — they come from the session."),
    responses: {
      "201": ok("Created ticket in status \"new\" with its SLA snapshot.", obj(
        ["ticket", "deduplicated"], {
          ticket: supportTicket, deduplicated: { const: false },
        })),
      "200": ok("Idempotent replay of the original ticket (deduplicated: true).", obj(
        ["ticket", "deduplicated"], {
          ticket: supportTicket, deduplicated: { const: true },
        })),
      "400": err("400 VALIDATION (subject/body/tags/attachments/idempotencyKey bounds), INVALID_CATEGORY, INVALID_CHANNEL, INVALID_PRIORITY, or INVALID_ID (requesterId/assigneeId/team shape)."),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED (tenant gate or requester creating/assigning for someone else)."),
      "503": err("503 MODULE_DISABLED — support ticketCreate/module kill-switch is off (an idempotent replay still answers 200)."),
    },
  },

  "GET /api/v1/support/tickets": {
    summary: "List tickets (staff: the tenant's; requester: only their own)",
    parameters: [
      queryParam("status", { type: "string", enum: supportStates },
        "Exact-match filter; any other value is 400 INVALID_STATUS."),
      queryParam("priority", { type: "string", enum: supportPriorities },
        "Exact-match filter; any other value is 400 INVALID_PRIORITY."),
      queryParam("assigneeId", { type: "string" },
        "Exact-match filter; the literal \"unassigned\" matches tickets with no assignee. Other values must be id-shaped (400 INVALID_ID)."),
      queryParam("requesterId", { type: "string" },
        "Staff-only filter; ignored for requesters, who always see only their own. Id-shaped or 400 INVALID_ID."),
      queryParam("team", { type: "string" }, "Exact-match filter, not validated."),
      queryParam("tag", { type: "string" }, "Exact-match tag filter, not validated."),
      queryParam("q", { type: "string", maxLength: 200 },
        "Case-insensitive substring match on subject; over 200 chars is 400 VALIDATION."),
      queryParam("breachedOnly", { type: "string", enum: ["true", "false"] },
        "Only the literal \"true\" filters to active tickets breaching SLA; every other value is off."),
      queryParam("limit", { type: "string" },
        "Read with Number(): integer 1-200, default 50. A non-numeric or out-of-range value is 400 VALIDATION, never clamped."),
      queryParam("offset", { type: "string" },
        "Read with Number(): non-negative integer, default 0; otherwise 400 VALIDATION."),
    ],
    responses: {
      "200": ok("Newest first, with the unpaginated total.", obj(
        ["total", "limit", "offset", "tickets"], {
          total: int({ minimum: 0 }),
          limit: int({ minimum: 1, maximum: 200 }),
          offset: int({ minimum: 0 }),
          tickets: { type: "array", items: supportTicket },
        })),
      "400": err("400 INVALID_STATUS, INVALID_PRIORITY, INVALID_ID, or VALIDATION (q/limit/offset bounds)."),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate."),
    },
  },

  "GET /api/v1/support/tickets/:id": {
    summary: "Get one ticket (requester view hides internal notes)",
    responses: {
      "200": ok("The ticket; staff also get csatHistory, events and slaPolicySnapshot.", supportTicket),
      "400": err("400 INVALID_ID — ticket id is not id-shaped (1-128 chars, no whitespace)."),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate."),
      "404": err("404 NOT_FOUND — unknown, other-tenant, or another requester's ticket (indistinguishable)."),
    },
  },

  "POST /api/v1/support/tickets/:id/replies": {
    summary: "Public reply (may reopen / start the ticket; see description)",
    requestBody: jsonBody({
      type: "object",
      required: ["body"],
      properties: {
        body: str({ minLength: 1, maxLength: 10000, description: "Trimmed, 1-10000 chars." }),
        attachments: supportAttachmentsField,
        expectedVersion: supportExpectedVersion,
      },
    }, "Side effects are explicit: the first public staff reply " +
       "stamps firstResponseAt and moves new to open; a requester " +
       "reply in pending_customer moves back to open; replying to a " +
       "resolved ticket reopens it; a requester reply to a closed " +
       "ticket reopens within 14 days (staff must reopen first)."),
    responses: {
      "200": ok("Updated ticket view.", supportTicket),
      "400": err("400 VALIDATION (body/attachments bounds) or INVALID_ID."),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate."),
      "404": err("404 NOT_FOUND — unknown, other-tenant, or another requester's ticket."),
      "409": err("409 VERSION_CONFLICT, TICKET_CLOSED (staff replying to a closed ticket), or REOPEN_WINDOW_EXPIRED (closed over 14 days ago)."),
      "503": err("503 MODULE_DISABLED — support module kill-switch is off."),
    },
  },

  "POST /api/v1/support/tickets/:id/notes": {
    summary: "Internal note (staff only; never shown to the requester)",
    requestBody: jsonBody({
      type: "object",
      required: ["body"],
      properties: {
        body: str({ minLength: 1, maxLength: 10000, description: "Trimmed, 1-10000 chars." }),
        attachments: supportAttachmentsField,
      },
    }, "A note is not an SLA first response and changes no status."),
    responses: {
      "200": ok("Updated ticket view (staff view, note included).", supportTicket),
      "400": err("400 VALIDATION (body/attachments bounds) or INVALID_ID."),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate, or the caller is not staff."),
      "404": err("404 NOT_FOUND — unknown or other-tenant ticket."),
      "503": err("503 MODULE_DISABLED — support module kill-switch is off."),
    },
  },

  "POST /api/v1/support/tickets/:id/status": {
    summary: "Move a ticket through its state machine",
    requestBody: jsonBody({
      type: "object",
      required: ["status"],
      properties: {
        status: {
          type: "string", enum: supportStates,
          description:
            "Target state. No self-transitions and no skipping the " +
            "machine (new/open/pending_customer/on_hold/resolved/" +
            "closed transitions are enforced). Requesters may only " +
            "close (confirm/withdraw) or reopen to open.",
        },
        reason: supportReasonField(
          "Trimmed, 3-500 chars when given. Required when closing a " +
          "ticket that was never resolved (400 REASON_REQUIRED)."),
        expectedVersion: supportExpectedVersion,
      },
    }, "Reopening archives any CSAT rating and starts a new " +
       "resolution cycle; the SLA clock resumes, it does not reset."),
    responses: {
      "200": ok("Updated ticket view.", supportTicket),
      "400": err("400 INVALID_STATUS (status outside the enum), VALIDATION (reason bounds), REASON_REQUIRED, or INVALID_ID."),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate, or a requester attempting a staff-only transition."),
      "404": err("404 NOT_FOUND — unknown, other-tenant, or another requester's ticket."),
      "409": err("409 INVALID_TRANSITION (same state or not allowed from here), REOPEN_WINDOW_EXPIRED (closed over 14 days), or VERSION_CONFLICT."),
      "503": err("503 MODULE_DISABLED — support module kill-switch is off."),
    },
  },

  "POST /api/v1/support/tickets/:id/assign": {
    summary: "Assign/unassign a ticket (staff only)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        assigneeId: {
          type: ["string", "null"], minLength: 1, maxLength: 128,
          pattern: "^\\S+$",
          description: "Absent leaves the assignee unchanged; null unassigns; a string assigns (id-shaped).",
        },
        team: {
          type: ["string", "null"], minLength: 1, maxLength: 128,
          pattern: "^\\S+$",
          description: "Absent leaves the team unchanged; null clears it; a string sets it (id-shaped).",
        },
        expectedVersion: supportExpectedVersion,
      },
    }, "At least one of assigneeId/team must be present (null counts); " +
       "sending neither is 400 VALIDATION. Assigning a \"new\" ticket " +
       "moves it to \"open\"."),
    responses: {
      "200": ok("Updated ticket view.", supportTicket),
      "400": err("400 VALIDATION (neither assigneeId nor team sent) or INVALID_ID."),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate, or the caller is not staff."),
      "404": err("404 NOT_FOUND — unknown or other-tenant ticket."),
      "409": err("409 TICKET_CLOSED (cannot assign a closed ticket) or VERSION_CONFLICT."),
      "503": err("503 MODULE_DISABLED — support module kill-switch is off."),
    },
  },

  "POST /api/v1/support/tickets/:id/priority": {
    summary: "Change ticket priority (staff only; lowering needs a reason)",
    requestBody: jsonBody({
      type: "object",
      required: ["priority"],
      properties: {
        priority: { type: "string", enum: supportPriorities },
        reason: supportReasonField(
          "Trimmed, 3-500 chars when given. Required when lowering " +
          "priority, because that loosens the SLA " +
          "(400 REASON_REQUIRED)."),
        expectedVersion: supportExpectedVersion,
      },
    }, "The SLA re-targets from the creation snapshot at the new " +
       "priority, so raising priority can breach immediately — the " +
       "response sla says so."),
    responses: {
      "200": ok("Updated ticket view.", supportTicket),
      "400": err("400 INVALID_PRIORITY, VALIDATION (reason bounds), REASON_REQUIRED, or INVALID_ID."),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate, or the caller is not staff."),
      "404": err("404 NOT_FOUND — unknown or other-tenant ticket."),
      "409": err("409 VALIDATION (already at this priority), TICKET_CLOSED, or VERSION_CONFLICT."),
      "503": err("503 MODULE_DISABLED — support module kill-switch is off."),
    },
  },

  "POST /api/v1/support/tickets/:id/csat": {
    summary: "Rate the resolution 1-5 (the ticket's requester, once per cycle)",
    requestBody: jsonBody({
      type: "object",
      required: ["rating"],
      properties: {
        rating: int({ minimum: 1, maximum: 5, description: "Integer 1-5; anything else is 400 INVALID_RATING." }),
        comment: {
          type: ["string", "null"], maxLength: 1000,
          description:
            "Optional, trimmed, <= 1000 chars; absent, null or blank " +
            "becomes null. A non-string value is 400 VALIDATION.",
        },
      },
    }, "Only while resolved/closed, only by the requester, and " +
       "immutable within the resolution cycle."),
    responses: {
      "200": ok("Updated ticket view with csat set.", supportTicket),
      "400": err("400 INVALID_RATING, VALIDATION (comment), or INVALID_ID."),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate, or staff/someone other than the requester rating."),
      "404": err("404 NOT_FOUND — unknown, other-tenant, or another requester's ticket."),
      "409": err("409 CSAT_NOT_AVAILABLE (ticket not resolved/closed yet) or CSAT_ALREADY_SUBMITTED (this cycle already rated)."),
      "503": err("503 MODULE_DISABLED — support csat/module kill-switch is off."),
    },
  },

  "GET /api/v1/support/stats": {
    summary: "Support statistics for the bound tenant (staff only)",
    responses: {
      "200": ok(
        "Counts by status/priority, breach and unassigned totals, " +
        "average first-response/resolution minutes (null when no " +
        "data, never a fabricated 0), and the CSAT aggregate.",
        obj(["tenantId", "total", "byStatus", "byPriorityActive",
          "unassignedActive", "breachedActive", "avgFirstResponseMinutes",
          "avgResolutionMinutes", "csat"], {
          tenantId: str(),
          total: int({ minimum: 0 }),
          byStatus: obj(supportStates, {
            new: int({ minimum: 0 }), open: int({ minimum: 0 }),
            pending_customer: int({ minimum: 0 }), on_hold: int({ minimum: 0 }),
            resolved: int({ minimum: 0 }), closed: int({ minimum: 0 }),
          }),
          byPriorityActive: obj(supportPriorities, {
            low: int({ minimum: 0 }), normal: int({ minimum: 0 }),
            high: int({ minimum: 0 }), urgent: int({ minimum: 0 }),
          }),
          unassignedActive: int({ minimum: 0 }),
          breachedActive: int({ minimum: 0 }),
          avgFirstResponseMinutes: { type: ["number", "null"] },
          avgResolutionMinutes: { type: ["number", "null"] },
          csat: supportCsatStats,
        })),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate, or the caller is not staff."),
    },
  },

  // ---- notifications core (Wave 24) ---------------------------------------
  // Self-service routes are tenant-bound to the session user; enqueue
  // is in_app only over HTTP (external destinations never come from a
  // request body) and category is never body-supplied.
  "GET /api/v1/notifications/inbox": {
    summary: "The caller's delivered in-app inbox in the bound tenant",
    parameters: [
      queryParam("unreadOnly", { type: "string", enum: ["true", "false"] },
        "Only the literal \"true\" filters to unread; every other value is off."),
      queryParam("limit", { type: "string" },
        "Read with Number(), floored, default 50, clamped to 1-100; a non-numeric value falls back to 50. Never an error."),
    ],
    responses: {
      "200": ok("Newest first, with the caller's total unread count.", obj(
        ["items", "unreadCount"], {
          items: { type: "array", items: notificationInboxItem },
          unreadCount: int({ minimum: 0 }),
        })),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate."),
    },
  },

  "POST /api/v1/notifications/inbox/:notificationId/read": {
    summary: "Mark one of the caller's inbox notifications read",
    requestBody: jsonBody({ type: "object", properties: {} },
      "No body fields are read; tenant and user come from the session."),
    responses: {
      "200": ok("The delivery with readAt set (re-marking keeps the first readAt), plus the new unread count.", obj(
        ["delivery", "unreadCount"], {
          delivery: notificationDelivery,
          unreadCount: int({ minimum: 0 }),
        })),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate."),
      "404": err("404 NOT_FOUND — no delivered in-app notification with this id for the caller (unknown, other tenant/user, or not delivered)."),
    },
  },

  "GET /api/v1/notifications/preferences": {
    summary: "The caller's notification preferences (defaults if never set)",
    responses: {
      "200": ok("Effective preferences in the bound tenant.", obj(["preferences"], {
        preferences: notificationPreferences,
      })),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate."),
    },
  },

  "PUT /api/v1/notifications/preferences": {
    summary: "Merge-update the caller's notification preferences",
    requestBody: jsonBody({
      type: "object",
      properties: {
        locale: { type: "string", enum: ["bn", "en"] },
        channels: {
          type: "object",
          properties: {
            in_app: bool(), email: bool(), sms: bool(), push: bool(),
          },
          additionalProperties: false,
          description: "Partial: only the named channels change. Unknown keys or non-boolean values are 400 INVALID_PREFERENCES.",
        },
        categories: {
          type: "object",
          properties: {
            security: bool(), transactional: bool(), learning: bool(),
            social: bool(), marketing: bool(),
          },
          additionalProperties: false,
          description:
            "Partial: only the named categories change. Unknown keys " +
            "or non-boolean values are 400. Note: \"security\" is " +
            "critical and bypasses opt-out/quiet hours at send time " +
            "regardless of this flag.",
        },
        quietHours: {
          type: "object",
          properties: {
            enabled: bool(),
            start: str({ pattern: "^([01]\\d|2[0-3]):[0-5]\\d$" }),
            end: str({ pattern: "^([01]\\d|2[0-3]):[0-5]\\d$" }),
            utcOffsetMinutes: int({ minimum: -720, maximum: 840 }),
          },
          description:
            "Partial merge over the current quiet hours; the merged " +
            "start/end must differ (use enabled: false for none). " +
            "Send an object with only the fields shown: unknown " +
            "keys are merged and stored as sent, not rejected.",
        },
      },
    }, "Only locale/channels/categories/quietHours are read; absent " +
       "fields keep their current values, so an empty object is a no-op."),
    responses: {
      "200": ok("The full effective preferences after the merge.", obj(["preferences"], {
        preferences: notificationPreferences,
      })),
      "400": err("400 INVALID_PREFERENCES — locale outside bn/en, unknown channel/category key, non-boolean flag, quiet-hours time not HH:MM, start equal to end, or utcOffsetMinutes outside [-720, 840]."),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate."),
    },
  },

  "POST /api/v1/notifications": {
    summary: "Enqueue an in-app notification to a tenant member (moderator+)",
    requestBody: jsonBody({
      type: "object",
      required: ["userId", "templateId"],
      properties: {
        userId: str({
          description:
            "Recipient; must be a current member of the bound tenant " +
            "or 422 TARGET_NOT_TENANT_MEMBER. A non-string value " +
            "answers the same 422.",
        }),
        templateId: str({
          description:
            "Registered template id (defaults include welcome, " +
            "otp_code, password_reset, payment_receipt, " +
            "learning_reminder). Unknown is 404 TEMPLATE_NOT_FOUND; " +
            "missing/empty is 400 INVALID_REQUEST.",
        }),
        vars: {
          type: "object",
          additionalProperties: { type: ["string", "number", "boolean"] },
          description:
            "Template variables; every placeholder the template " +
            "needs must be present or 400 MISSING_TEMPLATE_VAR. " +
            "Absent means {}. A non-object, array, or non-scalar " +
            "value is 400 INVALID_REQUEST.",
        },
        locale: {
          type: ["string", "null"], enum: ["bn", "en", null],
          description:
            "Absent or null uses the recipient's preference locale; " +
            "any other value outside bn/en is 400 INVALID_LOCALE.",
        },
        idempotencyKey: {
          type: ["string", "null"],
          description:
            "Optional; absent, null or \"\" means none. Scoped to " +
            "tenant + sender: same key + same payload replays the " +
            "original with 200, same key + different payload is " +
            "409 IDEMPOTENCY_CONFLICT.",
        },
        dedupeKey: {
          type: ["string", "null"],
          description:
            "Optional; absent, null or \"\" means none. Same key " +
            "from the same sender inside the dedupe window " +
            "(default 10 minutes) returns the original with 200 " +
            "instead of sending again.",
        },
        priority: int({
          description:
            "Optional queue priority, higher first; default 0 when " +
            "absent. A non-integer (including null) is 400 INVALID_REQUEST.",
        }),
        scheduledFor: {
          type: ["string", "null"], format: "date-time",
          description:
            "Optional earliest delivery time; absent/null means now. " +
            "Parsed with Date(): an unparseable value is 400 " +
            "INVALID_REQUEST. Quiet hours may defer further.",
        },
      },
    }, "Only the fields shown are read. Channel is forced to in_app " +
       "and category comes from the template — body channels/" +
       "destinations/category/tenant/sender claims are ignored. One " +
       "queue-processing step runs before answering, so the delivery " +
       "state returned is real: delivered only after the inbox " +
       "write, otherwise queued/suppressed with its reason."),
    responses: {
      "201": ok("Enqueued (and processed once) notification with its delivery.", obj(
        ["notification", "deliveries", "duplicate", "deduped"], {
          notification: notificationRecord,
          deliveries: { type: "array", items: notificationDelivery },
          duplicate: { const: false }, deduped: { const: false },
        })),
      "200": ok(
        "Replay: duplicate: true (idempotency) or deduped: true " +
        "(dedupe window) — only the flag that fired is present. " +
        "The original notification/deliveries are returned; nothing " +
        "new was sent.",
        obj(["notification", "deliveries"], {
          notification: notificationRecord,
          deliveries: { type: "array", items: notificationDelivery },
          duplicate: bool(), deduped: bool(),
        })),
      "400": err("400 INVALID_REQUEST (missing templateId, vars shape, non-integer priority, unparseable scheduledFor), INVALID_LOCALE, or MISSING_TEMPLATE_VAR."),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate (the tenant.content.moderate grant is checked by the router)."),
      "404": err("404 TEMPLATE_NOT_FOUND — unknown templateId."),
      "409": err("409 IDEMPOTENCY_CONFLICT — idempotencyKey already used with a different payload."),
      "422": err("422 TARGET_NOT_TENANT_MEMBER — userId is not a current member of the bound tenant."),
    },
  },

  "GET /api/v1/notifications/stats": {
    summary: "Platform-wide notification/delivery counts (ops)",
    responses: {
      "200": ok("Store totals; byStatus counts deliveries per status (only statuses present appear).", obj(["stats"], {
        stats: obj(["notifications", "deliveries", "attempts", "byStatus"], {
          notifications: int({ minimum: 0 }),
          deliveries: int({ minimum: 0 }),
          attempts: int({ minimum: 0 }),
          byStatus: countMap(),
        }),
      })),
    },
  },

  "POST /api/v1/notifications/process-queue": {
    summary: "Process due queued deliveries once (ops)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        limit: {
          type: "number",
          description:
            "Optional batch cap, read with Number(), floored, " +
            "default 100, clamped to 1-1000; a non-numeric value " +
            "falls back to 100. Never an error.",
        },
      },
    }, "Only limit is read. Kill-switched channels are skipped and " +
       "counted, quiet-hours deliveries deferred and counted; " +
       "nothing is fake-sent."),
    responses: {
      "200": ok("What this run actually did.", obj(["summary"], {
        summary: obj(
          ["considered", "sent", "delivered", "failed", "retried",
           "noProvider", "skippedKillSwitch", "deferredQuietHours"],
          {
            considered: int({ minimum: 0 }),
            sent: int({ minimum: 0, description: "Accepted by an external provider; not delivered." }),
            delivered: int({ minimum: 0, description: "In-app inbox writes completed." }),
            failed: int({ minimum: 0 }),
            retried: int({ minimum: 0 }),
            noProvider: int({ minimum: 0, description: "External channel with no provider configured; NOT sent." }),
            skippedKillSwitch: int({ minimum: 0 }),
            deferredQuietHours: int({ minimum: 0 }),
          }),
      })),
    },
  },

  "GET /api/v1/notifications/:id": {
    summary: "Get one notification with its deliveries (moderator+, own tenant)",
    responses: {
      "200": ok("The notification record and every delivery row.", notificationView),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate."),
      "404": err("404 NOT_FOUND — unknown id, or a notification from another tenant (indistinguishable)."),
    },
  },

  "POST /api/v1/notifications/:id/cancel": {
    summary: "Cancel queued deliveries of a notification (moderator+, own tenant)",
    requestBody: jsonBody({ type: "object", properties: {} },
      "No body fields are read."),
    responses: {
      "200": ok("The view after cancelling, with how many deliveries were cancelled.", obj(
        ["notification", "deliveries", "cancelled"], {
          notification: notificationRecord,
          deliveries: { type: "array", items: notificationDelivery },
          cancelled: int({ minimum: 1 }),
        })),
      "403": err("403 TENANT_CONTEXT_REQUIRED / PERMISSION_DENIED — tenant gate."),
      "404": err("404 NOT_FOUND — unknown id, or another tenant's notification."),
      "409": err("409 NOT_CANCELLABLE — no queued/no_provider delivery remains (already delivered/suppressed/failed/cancelled)."),
    },
  },

  // ---- learning core (Wave 25) -------------------------------------------
  "POST /api/v1/learning/courses": {
    summary: "Create a draft course in the bound tenant (teacher/admin)",
    requestBody: jsonBody({
      type: "object",
      required: ["slug", "titleBn", "titleEn"],
      properties: { slug: learnSlugField, ...learnCourseFields },
    }, "Only the named fields are read; unknown fields are ignored. " +
       "The course is always created as draft, owned by the caller."),
    responses: {
      "201": ok("The created draft course.", learnCourse),
      "400": err("400 VALIDATION — slug/title/description/level/price/currency/sequential/passPercent/prerequisite bound violated."),
      "403": err("403 PERMISSION_DENIED (tenant gate / not a tenant member) or FORBIDDEN (learner/guardian role cannot create)."),
      "404": err("404 NOT_FOUND — a prerequisiteCourseIds entry is unknown or in another tenant."),
      "409": err("409 CONFLICT — a non-archived course with this slug already exists in the tenant."),
      "503": err("503 MODULE_DISABLED — learning kill switch is off."),
    },
  },
  "GET /api/v1/learning/courses": {
    summary: "List courses visible to the caller in the bound tenant",
    parameters: [
      ...learnPageParams,
      queryParam("status", { type: "string", enum: ["draft", "in_review", "published", "archived"] },
        "Exact status filter; an unknown value is 400 VALIDATION. Archived courses are never listed, so status=archived returns an empty page."),
      queryParam("level", { type: "string", enum: ["beginner", "intermediate", "advanced", "all"] },
        "Level filter; courses at level \"all\" match every level. An unknown value is 400 VALIDATION."),
      queryParam("q", { type: "string" },
        "Case-insensitive substring over titleEn/titleBn/slug (trimmed); blank means no search."),
    ],
    responses: {
      "200": ok("A page of courses; learners/guardians see published only, teachers also their own drafts, admins all non-archived.", learnPage(learnCourse)),
      "400": err("400 VALIDATION — limit/offset/status/level invalid (see parameters)."),
      "403": err("403 PERMISSION_DENIED — tenant gate / not a tenant member."),
      "503": err("503 MODULE_DISABLED — learning kill switch is off."),
    },
  },
  "GET /api/v1/learning/courses/:id": {
    summary: "Get one course by id or slug",
    responses: {
      "200": ok("The course. The path value is tried as an id first, then as a non-archived slug.", learnCourse),
      "403": err("403 PERMISSION_DENIED — tenant gate / not a tenant member."),
      "404": err("404 NOT_FOUND — unknown id/slug, another tenant's course, or an unpublished course the caller does not own (indistinguishable)."),
      "503": err("503 MODULE_DISABLED — learning kill switch is off."),
    },
  },
  "PATCH /api/v1/learning/courses/:id": {
    summary: "Update a course (owner teacher or admin, optimistic version)",
    requestBody: jsonBody({
      type: "object",
      required: ["expectedVersionNo"],
      properties: {
        expectedVersionNo: int({
          minimum: 1, maximum: MAX_SAFE,
          description: "The versionNo the caller read; a stale value is 409 CONFLICT, never a silent overwrite.",
        }),
        ...learnCourseFields,
      },
    }, "Partial: only named fields change. slug is not editable and " +
       "is ignored if sent, as are unknown fields. An archived course " +
       "cannot be edited (409 INVALID_TRANSITION)."),
    responses: {
      "200": ok("The updated course with versionNo incremented.", learnCourse),
      "400": err("400 VALIDATION — a sent field violates its bound, or the course is its own prerequisite."),
      "403": err("403 PERMISSION_DENIED (tenant gate) or FORBIDDEN (not the owner/admin)."),
      "404": err("404 NOT_FOUND — unknown/other-tenant course or prerequisite id."),
      "409": err("409 CONFLICT (stale expectedVersionNo) or INVALID_TRANSITION (archived course)."),
      "503": err("503 MODULE_DISABLED — learning kill switch is off."),
    },
  },
  "POST /api/v1/learning/courses/:id/transition": {
    summary: "Move a course through draft/in_review/published/archived",
    requestBody: jsonBody({
      type: "object",
      required: ["to"],
      properties: {
        to: {
          type: "string", enum: ["draft", "in_review", "published", "archived"],
          description:
            "draft -> in_review|archived, in_review -> published|draft|" +
            "archived, published -> archived, archived is terminal. " +
            "Sending the current status is an idempotent no-op (200). " +
            "Publishing needs at least one active lesson and every " +
            "prerequisite published (else 400 VALIDATION).",
        },
      },
    }, "Only `to` is read; unknown fields are ignored. A missing or " +
       "unknown `to` is not a 400 — it fails the state machine as " +
       "409 INVALID_TRANSITION."),
    responses: {
      "200": ok("The course in its new (or unchanged, on a same-status no-op) status.", learnCourse),
      "400": err("400 VALIDATION — publish gate: no active lesson, or a prerequisite is not published."),
      "403": err("403 PERMISSION_DENIED (tenant.resource.publish gate) or FORBIDDEN (not the owner/admin)."),
      "404": err("404 NOT_FOUND — unknown/other-tenant course or prerequisite."),
      "409": err("409 INVALID_TRANSITION — the move is not allowed from the current status (including a missing/unknown `to`)."),
      "503": err("503 MODULE_DISABLED — learning kill switch is off."),
    },
  },
  "POST /api/v1/learning/courses/:id/lessons": {
    summary: "Add a lesson to a course (owner teacher or admin)",
    requestBody: jsonBody({
      type: "object",
      required: ["slug", "titleBn", "titleEn"],
      properties: {
        slug: learnSlugField,
        titleBn: learnCourseFields.titleBn,
        titleEn: learnCourseFields.titleEn,
        kind: {
          type: "string",
          enum: ["video", "text", "audio", "exercise", "live_recording"],
          description: "Absent defaults to \"text\"; null is refused.",
        },
        position: int({
          minimum: 1, maximum: 10000,
          description: "Absent appends after the active lessons; a position already used is 409 CONFLICT.",
        }),
        durationSec: int({
          minimum: 0, maximum: 86400,
          description: "Absent defaults to 0; null is refused.",
        }),
        freePreview: bool({ description: "Absent defaults to false; a non-boolean is refused, never coerced." }),
        contentRef: {
          type: ["string", "null"], maxLength: 500,
          description: "Files-module reference; absent or null means none, otherwise trimmed non-empty <= 500 chars.",
        },
      },
    }, "Only the named fields are read; unknown fields are ignored."),
    responses: {
      "201": ok("The created active lesson.", learnLesson),
      "400": err("400 VALIDATION — slug/title/kind/position/durationSec/freePreview/contentRef bound violated."),
      "403": err("403 PERMISSION_DENIED (tenant gate) or FORBIDDEN (not the owner/admin)."),
      "404": err("404 NOT_FOUND — unknown/other-tenant course."),
      "409": err("409 CONFLICT (slug or position already used in the course) or INVALID_TRANSITION (archived course)."),
      "503": err("503 MODULE_DISABLED — learning kill switch is off."),
    },
  },
  "GET /api/v1/learning/courses/:id/lessons": {
    summary: "List a course's active lessons with lock/completion flags",
    responses: {
      "200": ok("Active lessons in position order (a bare array, not a page). contentRef is null while locked.", {
        type: "array", items: learnLessonView,
      }),
      "403": err("403 PERMISSION_DENIED — tenant gate / not a tenant member."),
      "404": err("404 NOT_FOUND — unknown/other-tenant course, or an unpublished course the caller does not own."),
      "503": err("503 MODULE_DISABLED — learning kill switch is off."),
    },
  },
  "POST /api/v1/learning/courses/:id/enroll": {
    summary: "Enrol the caller in a published course",
    parameters: [{
      name: "Idempotency-Key", in: "header", required: false,
      description:
        "Optional here (unlike money writes): when sent, 8-200 chars " +
        "after trimming, and the body idempotencyKey wins over the " +
        "header. Same key + same course replays the original result; " +
        "same key + different course is 409 CONFLICT.",
      schema: { type: "string", minLength: 8, maxLength: 200 },
    }],
    requestBody: jsonBody({
      type: "object",
      properties: {
        idempotencyKey: str({
          minLength: 8, maxLength: 200,
          description: "Optional; trimmed length 8-200. A null/non-string value is 400 VALIDATION, not ignored.",
        }),
      },
    }, "Only idempotencyKey is read. Re-enrolling while active/" +
       "completed returns the existing enrollment unchanged (still " +
       "201); a dropped enrollment is reactivated in place."),
    responses: {
      "201": ok("The caller's enrollment (new, reactivated, or the existing one unchanged).", learnEnrollment),
      "400": err("400 VALIDATION — idempotency key outside 8-200 chars."),
      "402": err("402 PAYMENT_REQUIRED — priced course and no verified entitlement from the payments side; this module never marks anything paid itself."),
      "403": err("403 PERMISSION_DENIED (tenant gate) or FORBIDDEN (guardian role cannot enrol)."),
      "404": err("404 NOT_FOUND — unknown/other-tenant course, or the course is not published."),
      "409": err("409 CONFLICT — idempotency key reused for a different course."),
      "422": err("422 PREREQUISITE_NOT_MET — a prerequisite course is not completed by the caller."),
      "503": err("503 MODULE_DISABLED — learning kill switch is off."),
    },
  },
  "GET /api/v1/learning/my-enrollments": {
    summary: "List the caller's enrollments in the bound tenant",
    parameters: learnPageParams,
    responses: {
      "200": ok("A page of the caller's own enrollments, oldest first.", learnPage(learnEnrollment)),
      "400": err("400 VALIDATION — limit/offset invalid (see parameters)."),
      "403": err("403 PERMISSION_DENIED — tenant gate / not a tenant member."),
      "503": err("503 MODULE_DISABLED — learning kill switch is off."),
    },
  },
  "GET /api/v1/learning/enrollments/:id/progress": {
    summary: "Progress view for one enrollment",
    responses: {
      "200": ok("Counts/percent derived from active lessons and completed ids; nextLessonId is the first incomplete active lesson or null.", learnProgress),
      "403": err("403 PERMISSION_DENIED — tenant gate / not a tenant member."),
      "404": err("404 NOT_FOUND — unknown/other-tenant enrollment, or another learner's (indistinguishable; admins may read any in the tenant)."),
      "503": err("503 MODULE_DISABLED — learning kill switch is off."),
    },
  },
  "POST /api/v1/learning/enrollments/:id/lessons/:lessonId/complete": {
    summary: "Mark a lesson complete for the caller's enrollment",
    requestBody: jsonBody({
      type: "object",
      properties: {
        activityDate: str({
          format: "date", pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}$",
          description:
            "Learner-local YYYY-MM-DD (real calendar date, at most one " +
            "day ahead of UTC); absent defaults to today UTC, null is " +
            "400 VALIDATION. Drives the streak calculation.",
        }),
      },
    }, "Only activityDate is read. Completing an already-completed " +
       "lesson is an idempotent no-op (no double XP)."),
    responses: {
      "200": ok("The progress view after completion (+10 XP on first completion; may auto-complete the enrollment).", learnProgress),
      "400": err("400 VALIDATION — activityDate malformed, not a real date, or too far in the future."),
      "403": err("403 PERMISSION_DENIED (tenant gate) or FORBIDDEN (not the enrollment's learner, incl. admins recording for others)."),
      "404": err("404 NOT_FOUND — unknown/other-tenant enrollment or lesson, or the lesson is archived/not in this course."),
      "409": err("409 INVALID_TRANSITION — a dropped enrollment cannot record progress."),
      "422": err("422 PREREQUISITE_NOT_MET — sequential course and an earlier lesson is incomplete."),
      "503": err("503 MODULE_DISABLED — learning kill switch is off."),
    },
  },

  // ---- courses core (Wave 25) --------------------------------------------
  "GET /api/v1/courses": {
    summary: "Public catalog: published courses only",
    responses: {
      "200": ok("Every published course (no paging, no query parameters are read).", obj(["courses"], {
        courses: { type: "array", items: coursesCourse },
      })),
    },
  },
  "GET /api/v1/courses/by-slug/:slug": {
    summary: "Public course detail by slug (published only)",
    responses: {
      "200": ok("The published course.", coursesCourse),
      "404": err("404 COURSE_NOT_FOUND — unknown slug, or the course is draft/archived (indistinguishable)."),
    },
  },
  "GET /api/v1/courses/mine": {
    summary: "Courses the caller instructs (all statuses)",
    responses: {
      "200": ok("The caller's own courses; no query parameters are read.", obj(["courses"], {
        courses: { type: "array", items: coursesCourse },
      })),
    },
  },
  "GET /api/v1/courses/my-enrolments": {
    summary: "The caller's enrolments",
    responses: {
      "200": ok("The caller's enrolments in every status (expiry refreshed lazily); no query parameters are read.", obj(["enrolments"], {
        enrolments: { type: "array", items: coursesEnrolment },
      })),
    },
  },
  "POST /api/v1/courses": {
    summary: "Create a draft course as the caller (instructor)",
    requestBody: jsonBody({
      type: "object",
      required: ["slug", "title"],
      properties: {
        slug: str({
          maxLength: 120, pattern: "^[a-z0-9]+(?:-[a-z0-9]+)*$",
          description:
            "Lowercase kebab-case, <= 120 chars, checked exactly as " +
            "sent — no trimming or lowercasing in this module.",
        }),
        ...coursesCourseFields,
        prerequisiteCourseIds: {
          type: "array", items: str({ minLength: 1, maxLength: 200 }),
          description:
            "Absent defaults to []; duplicates are de-duplicated, an " +
            "unknown id is 404 COURSE_NOT_FOUND, a non-array is 400. " +
            "Create-only: PATCH ignores this field.",
        },
      },
    }, "Only the named fields are read; actor-naming fields " +
       "(instructorId, actorId, isAdmin) and unknowns are ignored."),
    responses: {
      "201": ok("The created draft course.", coursesCourse),
      "400": err("400 VALIDATION_FAILED / INVALID_PRICE / INVALID_CURRENCY — slug/title/price/currency/date bound violated, closes not after opens, or a free course carrying a currency."),
      "404": err("404 COURSE_NOT_FOUND — a prerequisiteCourseIds entry does not exist."),
      "409": err("409 SLUG_TAKEN — the slug is already in use (any status)."),
      "503": err("503 MODULE_DISABLED — courses kill switch is off."),
    },
  },
  "GET /api/v1/courses/:id": {
    summary: "Get one course (unpublished: instructor/admin only)",
    responses: {
      "200": ok("The course.", coursesCourse),
      "404": err("404 COURSE_NOT_FOUND — unknown id, or a draft/archived course the caller does not instruct (indistinguishable)."),
    },
  },
  "PATCH /api/v1/courses/:id": {
    summary: "Update a course (instructor or platform moderator)",
    requestBody: jsonBody({
      type: "object",
      properties: { ...coursesCourseFields },
    }, "Partial: only named fields change, an empty object is a " +
       "no-op that still bumps updatedAt. slug and " +
       "prerequisiteCourseIds are not picked by the handler and are " +
       "silently ignored, as are unknown fields. Existing enrolments " +
       "keep their price snapshot."),
    responses: {
      "200": ok("The updated course.", coursesCourse),
      "400": err("400 VALIDATION_FAILED / INVALID_PRICE / INVALID_CURRENCY — a sent field violates its bound (incl. price set to 0 without currency: null)."),
      "403": err("403 FORBIDDEN — not the instructor and not a platform moderator."),
      "404": err("404 COURSE_NOT_FOUND — unknown id."),
      "409": err("409 COURSE_ARCHIVED — an archived course cannot be edited."),
      "503": err("503 MODULE_DISABLED — courses kill switch is off."),
    },
  },
  "POST /api/v1/courses/:id/publish": {
    summary: "Publish a draft course (instructor or moderator)",
    requestBody: jsonBody({ type: "object", properties: {} },
      "No body fields are read. Publishing an already-published " +
      "course returns it with duplicateDelivery: true."),
    responses: {
      "200": ok("The published course (duplicateDelivery only on a replay).", coursesCourse),
      "403": err("403 FORBIDDEN — not the instructor and not a platform moderator."),
      "404": err("404 COURSE_NOT_FOUND — unknown id."),
      "409": err("409 COURSE_ARCHIVED — an archived course cannot be re-published."),
      "422": err("422 COURSE_NOT_READY — no published lessons, or none of them required."),
      "503": err("503 MODULE_DISABLED — publishing kill switch is off."),
    },
  },
  "POST /api/v1/courses/:id/lessons": {
    summary: "Add a draft lesson to a course (instructor or moderator)",
    requestBody: jsonBody({
      type: "object",
      required: ["title", "position"],
      properties: {
        title: str({ minLength: 1, maxLength: 200, description: "Trimmed, non-empty, <= 200 chars." }),
        position: int({
          minimum: 1, maximum: MAX_SAFE,
          description: "Positive safe integer; a position already used in the course is 409 POSITION_TAKEN.",
        }),
        type: {
          type: "string", enum: ["video", "text", "quiz", "file", "live"],
          description: "Absent defaults to \"video\"; null is refused.",
        },
        required: {
          description: "Coerced with Boolean(value); absent defaults to true. Not type-checked.",
        },
        preview: {
          description: "Coerced with Boolean(value); absent defaults to false. Not type-checked.",
        },
        durationSeconds: {
          type: ["integer", "null"], minimum: 1, maximum: 604800,
          description: "Absent or null means unknown; otherwise a positive integer <= 7 days.",
        },
        contentRef: coursesOptText(2000),
        passScorePercent: {
          type: ["number", "null"], minimum: 0, maximum: 100,
          description: "Absent or null means none; a quiz lesson needs one before it can publish.",
        },
      },
    }, "Only the named fields are read; unknown fields are ignored."),
    responses: {
      "201": ok("The created draft lesson.", coursesLesson),
      "400": err("400 VALIDATION_FAILED — title/position/type/duration/contentRef/passScore bound violated."),
      "403": err("403 FORBIDDEN — not the instructor and not a platform moderator."),
      "404": err("404 COURSE_NOT_FOUND — unknown course id."),
      "409": err("409 POSITION_TAKEN (position in use) or COURSE_ARCHIVED (cannot add lessons)."),
      "503": err("503 MODULE_DISABLED — courses kill switch is off."),
    },
  },
  "GET /api/v1/courses/:id/lessons": {
    summary: "List a course's lessons with the paid gate applied",
    parameters: [
      queryParam("includeDrafts", { type: "string", enum: ["true", "false"] },
        "Only the exact string \"true\" includes draft lessons (instructor/moderator only, else 403); every other value is treated as false, never an error."),
    ],
    responses: {
      "200": ok("Lessons in position order; contentRef is null and locked true without access or preview.", obj(["lessons"], {
        lessons: { type: "array", items: coursesLessonView },
      })),
      "403": err("403 FORBIDDEN — includeDrafts=true from a non-instructor."),
      "404": err("404 COURSE_NOT_FOUND — unknown id, or an unpublished course the caller does not instruct."),
    },
  },
  "POST /api/v1/courses/:id/enrol": {
    summary: "Enrol the caller (free: active, paid: pending_payment)",
    requestBody: jsonBody({ type: "object", properties: {} },
      "No body fields are read — the learner is the session account. " +
      "A paid course enrols as pending_payment and grants nothing " +
      "until payment is verified elsewhere; this route never marks " +
      "anything paid. Re-enrolling while active/completed/" +
      "pending_payment returns the existing enrolment with " +
      "duplicateDelivery: true (still 201)."),
    responses: {
      "201": ok("The enrolment with its price snapshot.", coursesEnrolment),
      "400": err("400 VALIDATION_FAILED — the instructor cannot enrol in their own course."),
      "404": err("404 COURSE_NOT_FOUND — unknown course id."),
      "409": err("409 ENROLMENT_BLOCKED — an existing enrolment is suspended/expired and must be resolved first."),
      "422": err("422 COURSE_NOT_PUBLISHED / ENROLMENT_NOT_OPEN / ENROLMENT_CLOSED / COURSE_FULL / PREREQUISITE_NOT_MET."),
      "503": err("503 MODULE_DISABLED — enrolment kill switch is off."),
    },
  },

  // ---- books core (Wave 25) ----------------------------------------------
  "GET /api/v1/books": {
    summary: "Public catalog: published public books, metadata only",
    parameters: [
      queryParam("q", { type: "string" },
        "Case-insensitive substring over title/author/description/tags (trimmed)."),
      queryParam("category", { type: "string" }, "Exact category match; absent means no filter."),
      queryParam("language", { type: "string" }, "Exact language match; absent means no filter."),
      queryParam("author", { type: "string" }, "Exact author match; absent means no filter."),
      queryParam("freeOnly", { type: "string", enum: ["true", "false"] },
        "Only the exact string \"true\" filters to free books; every other value means no filter."),
      queryParam("limit", { type: "string" },
        "Read with Number() and truncated; non-numeric falls back to 20, the result is clamped to 1-100 (limit=0 also means 20). Never an error."),
      queryParam("offset", { type: "string" },
        "Read with Number() and truncated; non-numeric falls back to 0, negatives clamp to 0. Never an error."),
      queryParam("sort", { type: "string", enum: ["newest", "title", "priceAsc", "priceDesc"] },
        "Absent defaults to newest; any other value is 400 INVALID_QUERY."),
    ],
    responses: {
      "200": ok("A page of book metadata (no toc, never chapter bodies) with the clamped limit/offset echoed.", obj(
        ["total", "limit", "offset", "books"], {
          total: int({ minimum: 0 }), limit: int({ minimum: 1, maximum: 100 }),
          offset: int({ minimum: 0 }),
          books: { type: "array", items: bookMeta },
        })),
      "400": err("400 INVALID_QUERY — sort outside newest|title|priceAsc|priceDesc."),
      "503": err("503 BOOKS_DISABLED — books kill switch is off."),
    },
  },
  "GET /api/v1/books/library": {
    summary: "The caller's shelf: entitled, saved and in-progress books",
    responses: {
      "200": ok("Union of entitled/saved/in-progress books with honest flags; book is null when it is no longer visible.", obj(["library"], {
        library: {
          type: "array",
          items: obj(["bookId", "book", "entitled", "saved", "progress", "bookmarkCount"], {
            bookId: str(),
            book: { anyOf: [bookMeta, { type: "null" }] },
            entitled: bool(), saved: bool(),
            progress: { anyOf: [bookProgress, { type: "null" }] },
            bookmarkCount: int({ minimum: 0 }),
          }),
        },
      })),
      "503": err("503 BOOKS_DISABLED — books kill switch is off."),
    },
  },
  "GET /api/v1/books/continue-reading": {
    summary: "The caller's in-progress books, most recently read first",
    parameters: [
      queryParam("includeCompleted", { type: "string", enum: ["true", "false"] },
        "Only the exact string \"true\" includes finished books; every other value excludes them."),
      queryParam("limit", { type: "string" },
        "Read with Number() and truncated; non-numeric falls back to 20, clamped to 1-100. Never an error."),
    ],
    responses: {
      "200": ok("Progress rows with book title/author and an availability flag.", obj(["items"], {
        items: {
          type: "array",
          items: obj(
            [...bookProgress.required, "bookTitle", "author", "available"],
            {
              ...bookProgress.properties,
              bookTitle: nullableStr(), author: nullableStr(),
              available: bool({ description: "False when the book is no longer visible to the caller." }),
            },
          ),
        },
      })),
      "503": err("503 BOOKS_DISABLED — books kill switch is off."),
    },
  },
  "GET /api/v1/books/bookmarks": {
    summary: "The caller's bookmarks, optionally for one book",
    parameters: [
      queryParam("bookId", { type: "string" },
        "Exact book filter; absent means bookmarks across all books."),
    ],
    responses: {
      "200": ok("The caller's bookmarks, oldest first (no duplicate flag on reads).", obj(["bookmarks"], {
        bookmarks: { type: "array", items: bookBookmark },
      })),
      "503": err("503 BOOKS_DISABLED — books kill switch is off."),
    },
  },
  "POST /api/v1/books/bookmarks": {
    summary: "Bookmark a position in a readable chapter",
    requestBody: jsonBody({
      type: "object",
      required: ["bookId", "chapterId"],
      properties: {
        bookId: str({ minLength: 1 }),
        chapterId: str({ minLength: 1 }),
        positionChars: int({
          minimum: 0,
          description: "Character offset within the chapter body; absent defaults to 0, null or beyond the body is 400 INVALID_BOOKMARK.",
        }),
        note: {
          type: ["string", "null"], maxLength: 1000,
          description: "Absent or null means none; a string (empty allowed) <= 1000 chars.",
        },
        label: {
          type: ["string", "null"], maxLength: 1000,
          description: "Absent or null means none; a string (empty allowed) <= 1000 chars.",
        },
      },
    }, "Only the named fields are read. Re-bookmarking the same " +
       "chapter+position returns the existing bookmark with " +
       "duplicate: true (still 201)."),
    responses: {
      "201": ok("The bookmark (duplicate flag says whether it already existed).", bookBookmark),
      "400": err("400 INVALID_BOOKMARK — positionChars outside the chapter, or note/label over 1000 chars."),
      "402": err("402 PAYMENT_REQUIRED — the chapter is locked for the caller."),
      "404": err("404 NOT_FOUND — unknown/invisible book or unknown chapter."),
      "422": err("422 LIMIT_EXCEEDED — 500 bookmarks already on this book."),
      "503": err("503 BOOKS_DISABLED — books kill switch is off."),
    },
  },
  "GET /api/v1/books/my-entitlements": {
    summary: "The caller's book entitlements",
    responses: {
      "200": ok("Every entitlement row for the caller, incl. revoked/expired, with the computed active flag.", obj(["entitlements"], {
        entitlements: { type: "array", items: bookEntitlement },
      })),
    },
  },
  "POST /api/v1/books": {
    summary: "Create a book owned by the caller, optionally with chapters",
    requestBody: jsonBody({
      type: "object",
      required: ["title", "author"],
      properties: {
        id: str({
          minLength: 1,
          description:
            "Optional client-chosen book id; a non-empty string is used " +
            "as sent (duplicate is 409 CONFLICT), absent/empty/non-string " +
            "is ignored and an id is generated.",
        }),
        ...bookFields,
        chapters: {
          type: "array", maxItems: 2000,
          items: {
            type: "object", required: ["title", "body"],
            properties: { ...bookChapterInput },
          },
          description:
            "Optional initial chapters (same rules as adding one); a " +
            "non-array chapters value is ignored, not an error.",
        },
      },
    }, "Only the named fields are read; owner/tenant/paid fields are " +
       "forced from the session or ignored, never taken from the body."),
    responses: {
      "201": ok("The created book with access flags and toc (no chapter bodies).", bookDetail),
      "400": err("400 INVALID_BOOK — a field/chapter bound violated, paid book without currency, or tenant visibility without a bound tenant."),
      "409": err("409 CONFLICT — the client-chosen book id or a chapter id already exists."),
      "503": err("503 BOOKS_DISABLED — books kill switch is off."),
    },
  },
  "GET /api/v1/books/:id": {
    summary: "Book detail with toc and the caller's access flags",
    responses: {
      "200": ok("Metadata + toc; chapter bodies are never included.", bookDetail),
      "404": err("404 NOT_FOUND — unknown book, a draft/archived book the caller does not own, or another tenant's tenant-visible book (indistinguishable)."),
      "503": err("503 BOOKS_DISABLED — books kill switch is off."),
    },
  },
  "PATCH /api/v1/books/:id": {
    summary: "Update a book (owner only)",
    requestBody: jsonBody({
      type: "object",
      properties: { ...bookFields },
    }, "Partial: only named fields change; id/ownerId/tenantId/" +
       "chapters are not picked by the handler and are silently " +
       "ignored. Price/status changes never revoke entitlements."),
    responses: {
      "200": ok("The updated book with access flags and toc.", bookDetail),
      "400": err("400 INVALID_BOOK — a sent field violates its bound, or the result is a paid book without currency / tenant visibility without a tenant."),
      "403": err("403 FORBIDDEN — only the book owner may do this."),
      "404": err("404 NOT_FOUND — unknown book id."),
      "503": err("503 BOOKS_DISABLED — books kill switch is off."),
    },
  },
  "POST /api/v1/books/:id/chapters": {
    summary: "Add a chapter to a book (owner only)",
    requestBody: jsonBody({
      type: "object",
      required: ["title", "body"],
      properties: { ...bookChapterInput },
    }, "Only the named fields are read; unknown fields are ignored."),
    responses: {
      "201": ok("The chapter summary (the body is not echoed back).", obj(
        ["id", "title", "order", "chars"], {
          id: str(), title: str(), order: int({ minimum: 0 }),
          chars: int({ minimum: 0 }),
        })),
      "400": err("400 INVALID_BOOK — title/body/order bound violated, or the book already has 2000 chapters."),
      "403": err("403 FORBIDDEN — only the book owner may do this."),
      "404": err("404 NOT_FOUND — unknown book id."),
      "409": err("409 CONFLICT — the client-chosen chapter id already exists in the book."),
      "503": err("503 BOOKS_DISABLED — books kill switch is off."),
    },
  },
  "GET /api/v1/books/:id/chapters/:chapterId": {
    summary: "Read one chapter (paid gate enforced)",
    responses: {
      "200": ok("The chapter body with reading-order neighbours; returned only for the owner, a free book, a preview chapter or a live entitlement.", obj(
        ["bookId", "chapterId", "title", "body", "index", "chapterCount",
         "accessReason", "previousChapterId", "nextChapterId"], {
          bookId: str(), chapterId: str(), title: str(), body: str(),
          index: int({ minimum: 0 }), chapterCount: int({ minimum: 1 }),
          accessReason: { type: "string", enum: ["owner", "free", "entitlement", "preview"] },
          previousChapterId: nullableStr(), nextChapterId: nullableStr(),
        })),
      "402": err("402 PAYMENT_REQUIRED — locked chapter; details carry bookId/priceMinor/currency/previewChapters."),
      "404": err("404 NOT_FOUND — unknown/invisible book or unknown chapter."),
      "503": err("503 BOOKS_DISABLED — books kill switch is off."),
    },
  },

  // ---- shop core (Wave 25) -----------------------------------------------
  "GET /api/v1/shop/shops": {
    summary: "Public catalog: active shops, redacted",
    responses: {
      "200": ok("Active shops without ownerId/suspendedReason; no paging, no query parameters are read.", obj(["shops"], {
        shops: { type: "array", items: shopPublicShop },
      })),
    },
  },
  "GET /api/v1/shop/shops/:id": {
    summary: "Public shop detail (active only, redacted)",
    responses: {
      "200": ok("The active shop without ownerId/suspendedReason.", shopPublicShop),
      "404": err("404 NOT_FOUND — unknown id, or the shop is suspended/closed (indistinguishable)."),
    },
  },
  "GET /api/v1/shop/products": {
    summary: "Public catalog: published products of active shops, redacted",
    parameters: [
      queryParam("shopId", { type: "string" }, "Exact shop filter; absent means all active shops."),
      queryParam("kind", { type: "string" },
        "Exact kind filter; an unknown kind simply matches nothing (empty list), never an error."),
    ],
    responses: {
      "200": ok("Published products without assetRef/licenseStock/reservedStock/sellerId; no paging.", obj(["products"], {
        products: { type: "array", items: shopPublicProduct },
      })),
    },
  },
  "GET /api/v1/shop/products/:id": {
    summary: "Public product detail (published, active shop, redacted)",
    responses: {
      "200": ok("The published product without assetRef/stock/seller internals.", shopPublicProduct),
      "404": err("404 NOT_FOUND — unknown id, unpublished product, or its shop is not active (indistinguishable)."),
    },
  },
  "POST /api/v1/shop/shops": {
    summary: "Create a shop owned by the caller",
    requestBody: jsonBody({
      type: "object",
      required: ["name", "slug"],
      properties: {
        name: str({ minLength: 2, maxLength: 100, description: "Trimmed, 2-100 chars." }),
        slug: str({
          minLength: 3, maxLength: 60, pattern: "^[a-z0-9]+(?:-[a-z0-9]+)*$",
          description: "Trimmed and lowercased server-side before the 3-60 kebab-case check.",
        }),
        description: {
          type: ["string", "null"], minLength: 1, maxLength: 1000,
          description: "Absent or null means none; otherwise trimmed non-empty <= 1000 chars.",
        },
        ...shopPhysicalProps,
      },
    }, "Only the named fields are read; owner-naming fields and " +
       "unknowns are ignored, physical-goods fields are rejected (below)."),
    responses: {
      "201": ok("The created active shop, including ownerId (own view).", shopOwnShop),
      "400": err("400 VALIDATION (name/slug/description bound) or PHYSICAL_GOODS_FORBIDDEN (a non-null physical-goods field)."),
      "409": err("409 SLUG_TAKEN — a non-closed shop already uses this slug."),
      "503": err("503 MODULE_DISABLED — shop-creation kill switch is off."),
    },
  },
  "GET /api/v1/shop/my-shops": {
    summary: "Shops the caller owns (all statuses, own view)",
    responses: {
      "200": ok("The caller's shops including ownerId/suspendedReason; no query parameters are read.", obj(["shops"], {
        shops: { type: "array", items: shopOwnShop },
      })),
    },
  },
  "POST /api/v1/shop/shops/:id/products": {
    summary: "Add a draft digital product to the caller's shop",
    requestBody: jsonBody({
      type: "object",
      required: ["title", "kind", "priceMinor", "currency"],
      properties: {
        title: str({ minLength: 2, maxLength: 160, description: "Trimmed, 2-160 chars." }),
        description: {
          type: ["string", "null"], minLength: 1, maxLength: 5000,
          description: "Absent or null means none; otherwise trimmed non-empty <= 5000 chars.",
        },
        kind: shopProductProps.kind,
        deliveryType: {
          type: ["string", "null"],
          enum: ["download", "access_grant", "license_key", null],
          description:
            "Absent or null defaults to license_key for kind=license, " +
            "otherwise download.",
        },
        assetRef: {
          type: ["string", "null"], minLength: 1, maxLength: 512,
          description:
            "Opaque asset reference (the paid goods). Required for " +
            "download/access_grant; optional for license_key (keys are " +
            "generated). Trimmed, <= 512 chars.",
        },
        priceMinor: int({
          minimum: 0, maximum: MAX_SAFE,
          description: "Safe integer minor units, 0 = free; floats are refused, never rounded.",
        }),
        currency: str({
          minLength: 3, maxLength: 3,
          description:
            "Trimmed and uppercased server-side, then must be a " +
            "3-letter ISO code — lowercase is coerced here, unlike " +
            "the courses/books modules.",
        }),
        licenseStock: {
          type: ["integer", "null"], minimum: 0, maximum: MAX_SAFE,
          description: "Absent or null means unlimited; otherwise units available.",
        },
        saleStartsAt: shopSaleDate("saleStartsAt"),
        saleEndsAt: shopSaleDate("saleEndsAt"),
        ...shopPhysicalProps,
      },
    }, "Only the named fields are read; seller-naming fields and " +
       "unknowns are ignored, physical-goods fields are rejected."),
    responses: {
      "201": ok("The created draft product, including assetRef/stock (own view).", shopOwnProduct),
      "400": err("400 VALIDATION (title/kind/deliveryType/assetRef/price/currency/stock/sale-window bound) or PHYSICAL_GOODS_FORBIDDEN."),
      "403": err("403 FORBIDDEN — the caller does not own this shop."),
      "404": err("404 NOT_FOUND — unknown shop id."),
      "409": err("409 INVALID_STATE — the shop is not active and cannot take products."),
      "422": err("422 LIMIT_EXCEEDED — the shop already has the maximum non-archived products (default 1000)."),
      "503": err("503 MODULE_DISABLED — publishing kill switch is off."),
    },
  },
  "PATCH /api/v1/shop/products/:id": {
    summary: "Update a product (shop owner only)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        title: str({ minLength: 2, maxLength: 160, description: "Trimmed, 2-160 chars." }),
        description: {
          type: ["string", "null"], minLength: 1, maxLength: 5000,
          description: "Null clears it; otherwise trimmed non-empty <= 5000 chars.",
        },
        priceMinor: int({ minimum: 0, maximum: MAX_SAFE }),
        assetRef: str({
          minLength: 1, maxLength: 512,
          description: "Trimmed non-empty; cannot be nulled through PATCH (null is 400 VALIDATION).",
        }),
        licenseStock: {
          type: ["integer", "null"], minimum: 0, maximum: MAX_SAFE,
          description: "Null means unlimited.",
        },
        saleStartsAt: shopSaleDate("saleStartsAt"),
        saleEndsAt: shopSaleDate("saleEndsAt"),
        ...shopPhysicalProps,
      },
    }, "Partial: only named fields change. kind/currency/deliveryType " +
       "are immutable and not picked by the handler, so sending them " +
       "is silently ignored; physical-goods fields are rejected."),
    responses: {
      "200": ok("The updated product (own view).", shopOwnProduct),
      "400": err("400 VALIDATION (a sent field violates its bound, incl. sale window) or PHYSICAL_GOODS_FORBIDDEN."),
      "403": err("403 FORBIDDEN — the caller does not own the product's shop."),
      "404": err("404 NOT_FOUND — unknown product id."),
      "409": err("409 INVALID_STATE — an archived/suspended product cannot be edited."),
      "503": err("503 MODULE_DISABLED — publishing kill switch is off."),
    },
  },
  "POST /api/v1/shop/products/:id/publish": {
    summary: "Publish a draft/paused product (shop owner only)",
    requestBody: jsonBody({ type: "object", properties: {} },
      "No body fields are read. Unlike courses, re-publishing an " +
      "already-published product is 409 INVALID_STATE, not a replay."),
    responses: {
      "200": ok("The published product (own view).", shopOwnProduct),
      "403": err("403 FORBIDDEN — the caller does not own the product's shop."),
      "404": err("404 NOT_FOUND — unknown product id."),
      "409": err("409 INVALID_STATE — product not draft/paused, or its shop is not active."),
      "503": err("503 MODULE_DISABLED — publishing kill switch is off."),
    },
  },
  "POST /api/v1/shop/checkouts": {
    summary: "Create an unpaid checkout order (one shop, one currency)",
    parameters: [{
      name: "Idempotency-Key", in: "header", required: false,
      description:
        "Alternative to the body's idempotencyKey (a string body " +
        "value wins); one of the two is required, 8-128 chars after trimming.",
      schema: { type: "string", minLength: 8, maxLength: 128 },
    }],
    requestBody: jsonBody({
      type: "object",
      required: ["items"],
      properties: {
        idempotencyKey: str({
          minLength: 8, maxLength: 128,
          description:
            "Required here or via the Idempotency-Key header. Same " +
            "key + same items replays the original order with " +
            "duplicateDelivery: true; same key + different items is " +
            "409 IDEMPOTENCY_CONFLICT.",
        }),
        items: {
          type: "array", minItems: 1, maxItems: 50,
          items: {
            type: "object", required: ["productId"],
            properties: {
              productId: str({ minLength: 1, maxLength: 128, description: "Trimmed, <= 128 chars." }),
              qty: {
                type: ["integer", "null"], minimum: 1, maximum: 100,
                description:
                  "Absent or null defaults to 1; duplicate productIds " +
                  "are merged (merged qty over the per-item cap is " +
                  "422 LIMIT_EXCEEDED). Caps are the default limits " +
                  "(50 items, qty 100) and are host-configurable.",
              },
              ...shopPhysicalProps,
            },
          },
          description: "All items must belong to one shop and share one currency; multi-shop carts must be split by the client.",
        },
        ...shopPhysicalProps,
      },
    }, "Only idempotencyKey/items (and forwarded physical-goods " +
       "fields, rejected below) are read; buyer-naming fields are " +
       "ignored. The order is pending_payment with price snapshots " +
       "and reserved stock — nothing is paid or delivered by this call."),
    responses: {
      "201": ok("The pending_payment order; item assetRefs are stripped from the buyer's pre-delivery view.", shopOrder),
      "400": err("400 VALIDATION (key/items/qty bound, mixed shop/currency, total overflow) or PHYSICAL_GOODS_FORBIDDEN."),
      "403": err("403 SELF_PURCHASE_FORBIDDEN — the seller cannot buy their own product."),
      "404": err("404 NOT_FOUND — an items[].productId does not exist."),
      "409": err("409 IDEMPOTENCY_CONFLICT (key reused with different items), INVALID_STATE (product/shop not purchasable or sale window closed) or OUT_OF_STOCK (license stock)."),
      "422": err("422 LIMIT_EXCEEDED — too many items or merged qty over the cap (default limits)."),
      "503": err("503 MODULE_DISABLED — checkout kill switch is off."),
    },
  },
  "GET /api/v1/shop/my-orders": {
    summary: "The caller's orders as buyer (or seller with ?as=seller)",
    parameters: [
      queryParam("as", { type: "string", enum: ["seller"] },
        "Only the exact value \"seller\" lists orders sold by the caller; absent or any other value lists orders bought by the caller, never an error."),
    ],
    responses: {
      "200": ok("Orders in the caller's view: buyer pre-delivery items carry no assetRef, the seller view carries no paymentRef. Unpaid checkouts past expiry read as cancelled.", obj(["orders"], {
        orders: { type: "array", items: shopOrder },
      })),
    },
  },
  "GET /api/v1/shop/orders/:id": {
    summary: "Get one order (buyer, seller or ops)",
    responses: {
      "200": ok("The order in the caller's view (assetRef/paymentRef redaction as on my-orders).", shopOrder),
      "403": err("403 FORBIDDEN — only the buyer, seller or ops can view this order."),
      "404": err("404 NOT_FOUND — unknown order id."),
    },
  },
  // ---- freelance (Wave 26) -------------------------------------------------
  "GET /api/v1/freelance/gigs": {
    summary: "Public gig discovery (published, unexpired, owner redacted)",
    parameters: [
      queryParam("kind", { type: "string", enum: ["service", "request"] },
        "Exact value only (not lowercased here); anything else is 400 VALIDATION."),
      queryParam("category", { type: "string" },
        "Trimmed and lowercased, then checked against the digital-category allowlist; unknown is 400 INVALID_CATEGORY."),
      queryParam("skill", { type: "string" },
        "Lowercased exact skill match (spaces are not hyphenated here)."),
      queryParam("language", { type: "string" }, "Lowercased exact language-code match."),
      queryParam("currency", { type: "string" },
        "Trimmed and uppercased 3-letter code; malformed is 400 VALIDATION."),
      queryParam("maxAmountMinor", { type: "string" },
        "Read with Number() and truncated; a non-numeric value is ignored (no cap). A cap <= 0 is 400 VALIDATION once a published gig is actually compared."),
      queryParam("q", { type: "string" },
        "Trimmed, lowercased title/description substring, <= 120 chars; an empty q is 400 VALIDATION, not ignored."),
      queryParam("limit", { type: "string" },
        "Read with Number() and truncated (default 50); a non-numeric value falls back to 50, but 0 or > 200 is 400 VALIDATION, never clamped."),
    ],
    responses: {
      "200": ok("Published, unexpired gigs newest-published first; ownerId and closedReason are stripped.", obj(["gigs"], {
        gigs: { type: "array", items: gigPublic },
      })),
      "400": err("400 VALIDATION (kind/limit/q/maxAmountMinor) or INVALID_CATEGORY."),
    },
  },
  "POST /api/v1/freelance/gigs": {
    summary: "Create a gig (draft; owner forced from session)",
    requestBody: jsonBody({
      type: "object",
      required: ["kind", "title", "description", "category", "skills",
                 "amountMinor", "currency", "deliveryDays"],
      properties: gigFields,
    }, "Only the named fields are read; owner-naming fields are " +
       "ignored. The gig starts as a draft — nothing is listed or " +
       "charged by this call."),
    responses: {
      "201": ok("The draft gig in the owner's view.", gigOwn),
      "400": err("400 VALIDATION (field bound, empty skills, past expiresAt), INVALID_CATEGORY or DIGITAL_ONLY (physical/on-site field)."),
      "422": err("422 LIMIT_EXCEEDED — owner already has the maximum active gigs (default 50)."),
      "503": err("503 MODULE_DISABLED — gig creation kill switch is off."),
    },
  },
  "GET /api/v1/freelance/gigs/:id": {
    summary: "Get one published gig (public view)",
    responses: {
      "200": ok("The published, unexpired gig; ownerId and closedReason are stripped.", gigPublic),
      "404": err("404 NOT_FOUND — unknown id, or the gig is not published / has expired (indistinguishable)."),
    },
  },
  "PATCH /api/v1/freelance/gigs/:id": {
    summary: "Edit own gig (draft or paused only)",
    requestBody: jsonBody({
      type: "object",
      properties: Object.fromEntries(
        Object.entries(gigFields).filter(([k]) => k !== "kind")),
    }, "Partial update: absent fields keep their values, kind is not " +
       "read at all. Null is not a default here — title/description/" +
       "amountMinor/currency/deliveryDays null is refused, skills " +
       "null becomes [] and is then refused, languages null clears " +
       "to [], expiresAt null clears the expiry, and " +
       "revisionsIncluded null is stored as null."),
    responses: {
      "200": ok("The updated gig in the owner's view.", gigOwn),
      "400": err("400 VALIDATION, INVALID_CATEGORY or DIGITAL_ONLY."),
      "403": err("403 FORBIDDEN — only the gig owner can edit it."),
      "404": err("404 NOT_FOUND — unknown gig id."),
      "409": err("409 INVALID_STATE — gig is not draft/paused (pause it first), or currency change while submitted proposals exist."),
      "503": err("503 MODULE_DISABLED — gig creation kill switch is off."),
    },
  },
  "POST /api/v1/freelance/gigs/:id/publish": {
    summary: "Publish own gig (draft/paused -> published)",
    requestBody: noBody(),
    responses: {
      "200": ok("The published gig in the owner's view.", gigOwn),
      "403": err("403 FORBIDDEN — only the gig owner can publish it."),
      "404": err("404 NOT_FOUND — unknown gig id."),
      "409": err("409 INVALID_STATE — gig is not draft/paused, or it has expired (extend expiresAt first)."),
      "503": err("503 MODULE_DISABLED — gig creation kill switch is off."),
    },
  },
  "GET /api/v1/freelance/gigs/:id/proposals": {
    summary: "Proposals on a gig (owner sees all, others only their own)",
    responses: {
      "200": ok("Proposals oldest first; a non-owner silently sees only their own, never other proposers'.", obj(["proposals"], {
        proposals: { type: "array", items: proposalView },
      })),
      "404": err("404 NOT_FOUND — unknown gig id."),
    },
  },
  "POST /api/v1/freelance/gigs/:id/proposals": {
    summary: "Submit a proposal with a milestone plan",
    requestBody: jsonBody({
      type: "object",
      required: ["coverLetter", "amountMinor", "deliveryDays", "milestonePlan"],
      properties: {
        coverLetter: str({ minLength: 20, maxLength: 5000, description: "Trimmed, 20-5000 chars." }),
        amountMinor: minorField(
          "Safe integer minor units >= 1; for a request gig it must " +
          "not exceed the budget, for a service gig not undercut the " +
          "starting price (400 VALIDATION)."),
        currency: {
          type: ["string", "null"], minLength: 3, maxLength: 3,
          pattern: "^[A-Za-z]{3}$",
          description: "Absent or null defaults to the gig currency; otherwise trimmed/uppercased and must equal it.",
        },
        deliveryDays: int({ minimum: 1, maximum: 365, description: "Integer 1-365; null is refused." }),
        revisionsIncluded: {
          type: ["integer", "null"], minimum: 0, maximum: 20,
          description: "Absent or null defaults to the gig's revisionsIncluded.",
        },
        milestonePlan: {
          type: "array", minItems: 1, maxItems: 20,
          items: {
            type: "object", required: ["title", "amountMinor"],
            properties: {
              title: str({ minLength: 3, maxLength: 120, description: "Trimmed, 3-120 chars." }),
              amountMinor: minorField("Safe integer minor units >= 1."),
              dueInDays: {
                type: ["integer", "null"], minimum: 1, maximum: 365,
                description: "Absent or null means no due offset.",
              },
            },
          },
          description:
            "1-20 milestones (default cap) whose amounts must sum " +
            "EXACTLY to amountMinor, else 400 VALIDATION.",
        },
        expiresAt: isoCoercedField(
          "Absent or null defaults to 30 days out (host-configurable " +
          "TTL); otherwise new Date()-coerced, must be future, and is " +
          "clamped down to the gig's own expiry when that is sooner."),
        ...freelancePhysical,
      },
    }, "Only the named fields are read; proposer-naming fields are ignored."),
    responses: {
      "201": ok("The submitted proposal; no contract or escrow exists yet.", proposalView),
      "400": err("400 VALIDATION (bound, amount vs gig price/budget, plan sum) or DIGITAL_ONLY."),
      "403": err("403 FORBIDDEN — proposing on your own gig."),
      "404": err("404 NOT_FOUND — unknown gig id."),
      "409": err("409 DUPLICATE (already a submitted proposal on this gig) or INVALID_STATE (gig not published/expired)."),
      "422": err("422 LIMIT_EXCEEDED — gig already has the maximum submitted proposals (default 200)."),
      "503": err("503 MODULE_DISABLED — proposals kill switch is off."),
    },
  },
  "POST /api/v1/freelance/proposals/:id/accept": {
    summary: "Accept a proposal: creates the contract and its milestones",
    requestBody: noBody(),
    responses: {
      "201": ok("The accepted proposal, the active contract, and its pending_funding milestones. Accepting a request gig fills it and rejects other submitted proposals; a service gig stays published. No money is collected — milestones are unfunded until escrow is host-verified.", obj(
        ["proposal", "contract", "milestones"],
        {
          proposal: proposalView, contract: contractView,
          milestones: { type: "array", items: milestoneView, minItems: 1 },
        },
      )),
      "403": err("403 FORBIDDEN — only the gig owner can accept."),
      "404": err("404 NOT_FOUND — unknown proposal id."),
      "409": err("409 INVALID_STATE — proposal not submitted/expired, or gig not published."),
      "503": err("503 MODULE_DISABLED — contracts kill switch is off."),
    },
  },
  "GET /api/v1/freelance/contracts/:id": {
    summary: "Get a contract (parties or moderation ops)",
    responses: {
      "200": ok("The contract with counted milestone/funded/released/refunded totals.", contractView),
      "403": err("403 FORBIDDEN — only the two contract parties (or platform.content.moderate ops) can view it."),
      "404": err("404 NOT_FOUND — unknown contract id."),
    },
  },
  "POST /api/v1/freelance/milestones/:id/fund": {
    summary: "Fund a milestone's escrow (host-verified reference only)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        escrowRef: str({
          minLength: 3, maxLength: 200,
          description: "The parent payment system's escrow reference, trimmed 3-200 chars; validated only after host verification succeeds. Reusing a reference recorded on another milestone is 409 DUPLICATE.",
        }),
        amountMinor: {
          type: ["integer", "null"], minimum: 1, maximum: MAX_SAFE,
          description: "Absent or null defaults to the milestone amount; otherwise must equal it exactly (400 VALIDATION).",
        },
      },
    }, "Funding never trusts a client claim: the host-injected " +
       "verifyEscrow must return true for this reference/amount. The " +
       "wired app injects no verifier, so today every fund call that " +
       "passes the party gate answers 503 and the milestone stays " +
       "pending_funding — no escrow is held on this module's word."),
    responses: {
      "200": ok("The funded milestone with its recorded escrowRef (the money itself is held by the parent payment system, not here).", milestoneView),
      "400": err("400 VALIDATION — amountMinor not equal to the milestone amount, or a malformed escrowRef (after verification)."),
      "403": err("403 FORBIDDEN — a stranger to the contract (checked first), or the freelancer: only the client funds."),
      "404": err("404 NOT_FOUND — unknown milestone id."),
      "409": err("409 DUPLICATE (escrowRef already recorded) or INVALID_STATE (contract not active, milestone not pending_funding, or an earlier milestone is unfinished)."),
      "422": err("422 ESCROW_NOT_VERIFIED — the host verifier did not confirm this escrow reference."),
      "503": err("503 ESCROW_VERIFIER_NOT_CONFIGURED (no verifier wired — the current wired default; milestone stays pending_funding) or MODULE_DISABLED."),
    },
  },
  "POST /api/v1/freelance/milestones/:id/submit": {
    summary: "Submit a milestone deliverable (freelancer)",
    requestBody: jsonBody({
      type: "object",
      required: ["deliverableNote"],
      properties: {
        deliverableNote: str({ minLength: 10, maxLength: 5000, description: "Trimmed, 10-5000 chars." }),
        deliverableUrl: {
          description:
            "Https URL without embedded credentials, normalised. A " +
            "falsy value (absent, null, \"\", false, 0) is ignored as " +
            "absent; a truthy non-string is 400 VALIDATION.",
        },
        deliverableFileRef: {
          type: ["string", "null"], maxLength: 500,
          description: "Absent or null means none; otherwise trimmed non-empty <= 500 chars (an empty string is refused). At least one of deliverableUrl/deliverableFileRef is required.",
        },
        ...freelancePhysical,
      },
    }),
    responses: {
      "200": ok("The submitted milestone awaiting client review.", milestoneView),
      "400": err("400 VALIDATION (note bound, missing deliverable, non-https url) or DIGITAL_ONLY."),
      "403": err("403 FORBIDDEN — only the contract's freelancer can submit."),
      "404": err("404 NOT_FOUND — unknown milestone id."),
      "409": err("409 INVALID_STATE — contract not active, or milestone not in_progress/revision_requested."),
      "503": err("503 MODULE_DISABLED — milestones kill switch is off."),
    },
  },
  "POST /api/v1/freelance/milestones/:id/approve": {
    summary: "Approve a submitted milestone (client; release is a ledger instruction)",
    requestBody: noBody(),
    responses: {
      "200": ok("The approved milestone, the contract, and the release split. The release is recorded as ledger instructions (freelancer net + platform fee, status \"recorded\") for the parent app to execute — this call does not itself pay anyone.", obj(
        ["milestone", "contract", "release"],
        {
          milestone: milestoneView, contract: contractView,
          release: obj(["grossMinor", "feeMinor", "netMinor"], {
            grossMinor: int({ minimum: 1, maximum: MAX_SAFE }),
            feeMinor: int({ minimum: 0, maximum: MAX_SAFE }),
            netMinor: int({ minimum: 0, maximum: MAX_SAFE }),
          }),
        },
      )),
      "403": err("403 FORBIDDEN — only the contract's client can approve."),
      "404": err("404 NOT_FOUND — unknown milestone id."),
      "409": err("409 INVALID_STATE — milestone is not submitted."),
      "503": err("503 MODULE_DISABLED — milestones kill switch is off."),
    },
  },
  // ---- creator (Wave 26) ---------------------------------------------------
  "GET /api/v1/creator/creators": {
    summary: "Public creator discovery (active profiles only)",
    parameters: [
      queryParam("category", { type: "string" },
        "Trimmed and lowercased against the category allowlist; unknown is 400 INVALID_CATEGORY. An empty value is ignored."),
      queryParam("language", { type: "string" }, "Lowercased exact language-code match; empty is ignored."),
      queryParam("q", { type: "string" },
        "Lowercased substring over displayName/handle/bio; empty is ignored (no length cap)."),
      queryParam("limit", { type: "string" },
        "Read with Number() and truncated (default 50); a non-numeric value falls back to the default, but 0 or > 200 is 400 VALIDATION, never clamped."),
      queryParam("offset", { type: "string" },
        "Read with Number() and truncated (default 0); non-numeric falls back to 0, negative is 400 VALIDATION."),
    ],
    responses: {
      "200": ok("A page of active creators by handle; payout/KYC internals and ownerId are stripped.", obj(["total", "items"], {
        total: int({ minimum: 0 }),
        items: { type: "array", items: profilePublic },
      })),
      "400": err("400 VALIDATION (paging) or INVALID_CATEGORY."),
    },
  },
  "GET /api/v1/creator/creators/:id": {
    summary: "Get a creator profile by id or handle (public view)",
    responses: {
      "200": ok("The public profile with follower/published/active-tier counts; ownerId and payout/KYC/suspension fields are stripped. Suspended/closed profiles remain visible here; drafts do not.", profilePublic),
      "404": err("404 NOT_FOUND — unknown id/handle, or the profile is still a draft."),
    },
  },
  "GET /api/v1/creator/creators/:id/tiers": {
    summary: "A creator's active membership tiers (public)",
    responses: {
      "200": ok("Active tiers only, oldest first; draft/paused/archived tiers are not listed. Prices are the tier's asking price — no membership is sold by this read.", obj(["tiers"], {
        tiers: { type: "array", items: tierView },
      })),
      "404": err("404 NOT_FOUND — unknown profile id/handle."),
    },
  },
  "POST /api/v1/creator/profiles": {
    summary: "Create the caller's creator profile (draft)",
    requestBody: jsonBody({
      type: "object",
      required: ["handle", "displayName"],
      properties: {
        handle: str({
          maxLength: 30,
          description: "Trimmed and lowercased; then 3-30 chars of a-z 0-9 _ - starting alphanumeric, not reserved (admin, ops, creator, ...).",
        }),
        displayName: str({ minLength: 2, maxLength: 80, description: "Trimmed, 2-80 chars; guaranteed-income copy is 400 MISLEADING_CLAIM." }),
        bio: {
          type: ["string", "null"], maxLength: 1000,
          description: "Absent or null means none; otherwise trimmed non-empty <= 1000 chars. Guaranteed-income copy is 400 MISLEADING_CLAIM.",
        },
        categories: {
          type: ["array", "null"], maxItems: 5,
          items: { type: "string", enum: creatorCategories },
          description: "Absent or null means []; entries trimmed/lowercased against the allowlist and de-duplicated.",
        },
        languages: languageListField,
        ...creatorPhysical,
      },
    }, "Only the named fields are read; owner-naming fields are " +
       "ignored. One non-closed profile per account."),
    responses: {
      "201": ok("The draft profile in the owner's full view (payoutEligibility starts not_verified).", profileOwn),
      "400": err("400 VALIDATION (handle/name bound), INVALID_CATEGORY, MISLEADING_CLAIM or DIGITAL_ONLY."),
      "409": err("409 PROFILE_EXISTS (caller already has a non-closed profile) or HANDLE_TAKEN."),
      "503": err("503 MODULE_DISABLED — publishing kill switch is off."),
    },
  },
  "PATCH /api/v1/creator/profiles/:id": {
    summary: "Edit own creator profile (handle is permanent)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        displayName: str({ minLength: 2, maxLength: 80, description: "Trimmed, 2-80 chars; null is refused." }),
        bio: {
          type: ["string", "null"], maxLength: 1000,
          description: "Null clears the bio; otherwise trimmed non-empty <= 1000 chars.",
        },
        categories: {
          type: ["array", "null"], maxItems: 5,
          items: { type: "string", enum: creatorCategories },
          description: "Null clears to []; otherwise trimmed/lowercased and de-duplicated.",
        },
        languages: languageListField,
        handle: {
          description: "Forwarded precisely to be refused: sending handle at all (even null or the same value) is 400 VALIDATION — handles never change or recycle.",
        },
        ...creatorPhysical,
      },
    }, "Partial update: absent fields keep their values."),
    responses: {
      "200": ok("The updated profile in the owner's full view.", profileOwn),
      "400": err("400 VALIDATION (including any handle field), INVALID_CATEGORY, MISLEADING_CLAIM or DIGITAL_ONLY."),
      "403": err("403 FORBIDDEN — only the profile owner can edit it."),
      "404": err("404 NOT_FOUND — unknown profile id/handle."),
      "409": err("409 INVALID_STATE — a closed or suspended profile cannot be edited."),
      "503": err("503 MODULE_DISABLED — publishing kill switch is off."),
    },
  },
  "POST /api/v1/creator/profiles/:id/tiers": {
    summary: "Create a membership tier (draft)",
    requestBody: jsonBody({
      type: "object",
      required: ["name", "interval", "priceMinor", "currency"],
      properties: {
        name: str({ minLength: 2, maxLength: 80, description: "Trimmed, 2-80 chars; guaranteed-income copy is 400 MISLEADING_CLAIM." }),
        description: {
          type: ["string", "null"], maxLength: 1000,
          description: "Absent or null means none; otherwise trimmed non-empty <= 1000 chars.",
        },
        interval: {
          type: "string", enum: ["monthly", "yearly"],
          description: "Exact value only — not lowercased, \"Monthly\" is 400 VALIDATION.",
        },
        benefits: {
          type: "array", maxItems: 20,
          items: str({ minLength: 1, maxLength: 200 }),
          description: "Absent means []; null is refused. Each benefit trimmed non-empty <= 200 chars.",
        },
        priceMinor: minorField("Safe integer minor units >= 1 per interval; floats refused. This records the asking price — no membership payment is taken here."),
        currency: upperCurrencyField("3-letter code, trimmed and UPPERCASED server-side."),
        ...creatorPhysical,
      },
    }),
    responses: {
      "201": ok("The draft tier (not yet sellable; activation also needs an active profile).", tierView),
      "400": err("400 VALIDATION, MISLEADING_CLAIM or DIGITAL_ONLY."),
      "403": err("403 FORBIDDEN — only the profile owner can create tiers."),
      "404": err("404 NOT_FOUND — unknown profile id/handle."),
      "409": err("409 INVALID_STATE — a closed or suspended profile cannot create tiers."),
      "503": err("503 MODULE_DISABLED — memberships kill switch is off."),
    },
  },
  "PATCH /api/v1/creator/tiers/:id": {
    summary: "Edit a draft/paused tier (interval/benefits are not read)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        name: str({ minLength: 2, maxLength: 80, description: "Trimmed, 2-80 chars; null is refused." }),
        description: {
          type: ["string", "null"], maxLength: 1000,
          description: "Null clears the description; otherwise trimmed non-empty <= 1000 chars.",
        },
        priceMinor: minorField("Safe integer minor units >= 1; null is refused. Applies to new members only."),
        currency: upperCurrencyField("3-letter code, trimmed and UPPERCASED; null is refused."),
      },
    }, "Only name/description/priceMinor/currency are read; interval, " +
       "benefits and physical fields are ignored, not rejected."),
    responses: {
      "200": ok("The updated tier.", tierView),
      "400": err("400 VALIDATION or MISLEADING_CLAIM."),
      "403": err("403 FORBIDDEN — only the owning creator can edit the tier."),
      "404": err("404 NOT_FOUND — unknown tier id."),
      "409": err("409 INVALID_STATE — pause the tier before editing; active/archived tiers are frozen."),
      "503": err("503 MODULE_DISABLED — memberships kill switch is off."),
    },
  },
  "POST /api/v1/creator/profiles/:id/contents": {
    summary: "Create content (draft; paid/members access recorded, not sold)",
    requestBody: jsonBody({
      type: "object",
      required: ["title", "kind", "category"],
      properties: {
        title: str({ minLength: 3, maxLength: 160, description: "Trimmed, 3-160 chars; guaranteed-income copy is 400 MISLEADING_CLAIM." }),
        summary: {
          type: ["string", "null"], maxLength: 1000,
          description: "Absent or null means none; otherwise trimmed non-empty <= 1000 chars.",
        },
        bodyRef: {
          description: "Https URL without embedded credentials, normalised. A falsy value (absent, null, \"\", false, 0) is ignored as absent.",
        },
        bodyText: {
          type: ["string", "null"], maxLength: 200000,
          description: "Absent or null means none; otherwise trimmed non-empty <= 200000 chars. At least one of bodyRef/bodyText is required.",
        },
        kind: {
          type: "string", enum: contentKinds,
          description: "Trimmed and lowercased; only digital kinds exist, anything else is 400 INVALID_KIND.",
        },
        category: {
          type: "string", enum: creatorCategories,
          description: "Trimmed and lowercased; unknown is 400 INVALID_CATEGORY.",
        },
        languages: languageListField,
        tags: slugListField(15,
          "Absent or null means []; trimmed, lowercased, spaces " +
          "become hyphens, de-duplicated, at most 15."),
        access: {
          type: ["string", "null"], enum: ["free", "paid", "members", null],
          description: "Absent or null defaults to \"free\"; exact value otherwise (not lowercased).",
        },
        priceMinor: {
          type: ["integer", "null"], minimum: 1, maximum: MAX_SAFE,
          description: "Required >= 1 when access is paid; for free/members it is ignored and stored as null, even if sent.",
        },
        currency: {
          type: ["string", "null"], minLength: 3, maxLength: 3,
          pattern: "^[A-Za-z]{3}$",
          description: "Required with paid access (trimmed, UPPERCASED); ignored and stored null for free/members.",
        },
        tierId: {
          type: ["string", "null"], maxLength: 200,
          description: "Required for members access and must be the creator's own non-archived tier; ignored and stored null otherwise.",
        },
        publishAt: isoCoercedField(
          "Absent or null means publish immediately once approved; " +
          "otherwise new Date()-coerced and normalised to ISO " +
          "(scheduling happens at publish time)."),
        ...creatorPhysical,
      },
    }, "Only the named fields are read; entitlement/paid claims in " +
       "the body are ignored."),
    responses: {
      "201": ok("The draft content in the owner's full view, body included. Paid/members pricing is recorded only — nothing is sold or unlocked by creating it.", contentOwn),
      "400": err("400 VALIDATION (bound, missing body, paid price/currency, members tier), INVALID_KIND, INVALID_CATEGORY, MISLEADING_CLAIM or DIGITAL_ONLY."),
      "403": err("403 FORBIDDEN — only the profile owner can create content."),
      "404": err("404 NOT_FOUND — unknown profile, or a members tierId that does not exist."),
      "409": err("409 INVALID_STATE — closed/suspended profile, or members content referencing an archived tier."),
      "503": err("503 MODULE_DISABLED — publishing kill switch is off."),
    },
  },
  "GET /api/v1/creator/contents": {
    summary: "Public content discovery (published, active creators)",
    parameters: [
      queryParam("profileId", { type: "string" },
        "Profile id or handle filter; an unknown value is 404 NOT_FOUND once a published row is compared (an empty catalog answers 200)."),
      queryParam("category", { type: "string" },
        "Trimmed and lowercased against the allowlist; unknown is 400 INVALID_CATEGORY. Empty is ignored."),
      queryParam("kind", { type: "string" },
        "Trimmed and lowercased against the digital kinds; unknown is 400 INVALID_KIND. Empty is ignored."),
      queryParam("access", { type: "string", enum: ["free", "paid", "members"] },
        "Exact value only; anything else is 400 VALIDATION. Empty is ignored."),
      queryParam("language", { type: "string" }, "Lowercased exact language-code match; empty is ignored."),
      queryParam("q", { type: "string" },
        "Lowercased substring over title/summary/tags; empty is ignored."),
      queryParam("limit", { type: "string" },
        "Read with Number() and truncated (default 50); non-numeric falls back to the default, 0 or > 200 is 400 VALIDATION."),
      queryParam("offset", { type: "string" },
        "Read with Number() and truncated (default 0); non-numeric falls back to 0, negative is 400 VALIDATION."),
    ],
    responses: {
      "200": ok("A page of published content, newest first. Paid/members items are locked with bodyRef/bodyText absent; free items carry their body.", obj(["total", "items"], {
        total: int({ minimum: 0 }),
        items: { type: "array", items: contentView },
      })),
      "400": err("400 VALIDATION (access/paging), INVALID_CATEGORY or INVALID_KIND."),
      "404": err("404 NOT_FOUND — profileId names no creator (when rows exist to compare)."),
    },
  },
  "GET /api/v1/creator/contents/:id": {
    summary: "Get one published content (public view)",
    responses: {
      "200": ok("The published content; paid/members bodies are locked and absent for anonymous callers, free bodies are included. Review/takedown internals are stripped.", contentView),
      "404": err("404 NOT_FOUND — unknown id, or the content is not published."),
    },
  },
  "GET /api/v1/creator/contents/:id/access": {
    summary: "Get content with the caller's entitlement applied",
    responses: {
      "200": ok("The content unlocked only for the owner, moderation ops, free access, or a host-verified entitlement/membership. The wired app injects no entitlement lookup, so paid/members content stays locked for every non-owner today — a client-supplied paid/entitlement claim is never read.", contentView),
      "404": err("404 NOT_FOUND — unknown id, or unpublished content the caller does not own."),
    },
  },
  "POST /api/v1/creator/profiles/:id/follow": {
    summary: "Follow a creator (idempotent)",
    requestBody: noBody(),
    responses: {
      "200": ok("Following state and the counted follower total; repeating the call changes nothing.", obj(
        ["profileId", "following", "followerCount"],
        {
          profileId: str(),
          following: { type: "boolean", const: true },
          followerCount: int({ minimum: 0 }),
        },
      )),
      "400": err("400 VALIDATION — a creator cannot follow themselves."),
      "404": err("404 NOT_FOUND — unknown profile id/handle."),
      "409": err("409 INVALID_STATE — only an active creator can be followed."),
      "503": err("503 MODULE_DISABLED — follows kill switch is off."),
    },
  },
  "POST /api/v1/creator/profiles/:id/payouts": {
    summary: "Request a payout of available earnings (reserves, does not pay)",
    parameters: [
      {
        name: "Idempotency-Key", in: "header", required: false,
        description: "Alternative to the body's idempotencyKey; the body string wins when both are sent. One of the two is required.",
        schema: { type: "string", minLength: 8, maxLength: 200 },
      },
    ],
    requestBody: jsonBody({
      type: "object",
      required: ["methodId", "amountMinor", "currency"],
      properties: {
        methodId: str({
          description: "The caller's own verified payout method id; an unknown or foreign id is 404 NOT_FOUND.",
        }),
        amountMinor: minorField(
          "Safe integer minor units >= 1, at least the configured " +
          "minimum (default 1000) and at most the available balance " +
          "in this currency; floats refused."),
        currency: upperCurrencyField("3-letter code, trimmed and UPPERCASED server-side."),
        idempotencyKey: str({
          minLength: 8, maxLength: 200,
          description: "8-200 chars after trimming (or the Idempotency-Key header). Same key + same method/amount/currency replays the original payout with replayed: true, still 201; same key + different details is 409 CONFLICT.",
        }),
        ...creatorSecretProps,
      },
    }, "The payout is created as \"requested\" with earnings " +
       "reserved — no money moves until ops approve, a provider " +
       "processes it, and ops record the provider's exact-amount " +
       "confirmation."),
    responses: {
      "201": ok("The requested payout (or its idempotent replay) with FIFO earning allocations reserved.", payoutView),
      "400": err("400 VALIDATION (key/amount/currency bound) or RAW_SECRET_REJECTED."),
      "403": err("403 FORBIDDEN — only the profile owner can request its payouts."),
      "404": err("404 NOT_FOUND — unknown profile, or methodId is not the caller's method."),
      "409": err("409 CONFLICT — idempotencyKey reused with different payout details."),
      "422": err("422 PAYOUT_NOT_ELIGIBLE (KYC not verified), METHOD_NOT_VERIFIED, BELOW_MINIMUM, or INSUFFICIENT_AVAILABLE (hold/shortfall detail in the message)."),
      "503": err("503 MODULE_DISABLED — payouts kill switch is off."),
    },
  },
  // ---- portfolio (Wave 26) -------------------------------------------------
  "GET /api/v1/portfolio/public": {
    summary: "Public portfolio directory (published snapshots only)",
    parameters: [
      queryParam("skill", { type: "string" },
        "Normalised like a skill slug (trimmed, lowercased, spaces become hyphens); an invalid value is 400 VALIDATION. Empty is ignored."),
      queryParam("q", { type: "string" },
        "Trimmed, lowercased substring over the snapshot's displayName/headline/bio, <= 120 chars; empty is ignored."),
      queryParam("theme", { type: "string" },
        "Trimmed and lowercased theme filter; unknown is 400 VALIDATION. Empty is ignored."),
      queryParam("limit", { type: "string" },
        "Read with Number() and truncated (default 20); non-numeric falls back to 20, but 0 or > 100 is 400 VALIDATION, never clamped."),
      queryParam("offset", { type: "string" },
        "Read with Number() and truncated (default 0); non-numeric falls back to 0, negative or > 100000 is 400 VALIDATION."),
    ],
    responses: {
      "200": ok("Published portfolios by slug, from their frozen snapshots; unpublished/draft/private data never appears.", obj(["total", "items"], {
        total: int({ minimum: 0 }),
        items: {
          type: "array",
          items: obj(["slug", "displayName", "headline", "theme", "skills", "projectCount"], {
            slug: str(), displayName: str(), headline: nullableStr(),
            theme: snapshotContent.properties.theme,
            skills: { type: "array", items: str() },
            projectCount: int({ minimum: 0 }),
          }),
        },
      })),
      "400": err("400 VALIDATION — skill/q/theme filter or paging bound."),
    },
  },
  "GET /api/v1/portfolio/public/:slug": {
    summary: "A published portfolio site snapshot by slug",
    responses: {
      "200": ok("The frozen published snapshot (slug in the path is trimmed and lowercased). Later edits, drafts and private items are not in it until the owner republishes; contact details appear only where the owner opted in.", obj(
        ["slug", "publishVersion", "contentHash", "publishedAt",
         ...Object.keys(snapshotContent.properties)],
        {
          slug: str(), publishVersion: int({ minimum: 1 }),
          contentHash: str({ pattern: "^[0-9a-f]{64}$" }),
          publishedAt: dateTime(),
          ...snapshotContent.properties,
        },
      )),
      "404": err("404 NOT_FOUND — no published site at this slug (unpublished existence is not leaked)."),
    },
  },
  "GET /api/v1/portfolio/public/:slug/cv": {
    summary: "Public CV export (structured JSON from the snapshot)",
    responses: {
      "200": ok("The CV document generated from the published snapshot only — no PDF is claimed and no entry is invented. Email/phone are null unless the owner opted to show them.", cvDocument),
      "404": err("404 NOT_FOUND — no published site at this slug."),
    },
  },
  "POST /api/v1/portfolio/portfolios": {
    summary: "Create the caller's portfolio (draft)",
    requestBody: jsonBody({
      type: "object",
      required: ["slug", "displayName"],
      properties: portfolioFields,
    }, "Only the named fields are read; owner-naming fields are " +
       "ignored. One non-archived portfolio per account; contact " +
       "details are private by default."),
    responses: {
      "201": ok("The draft portfolio in the owner's full view (or its idempotent replay).", portfolioOwn),
      "400": err("400 VALIDATION (slug/name/contact/links/sections) or RESERVED_SLUG."),
      "403": err("403 PROVENANCE_FORBIDDEN — owner writes cannot claim verified provenance."),
      "409": err("409 CONFLICT (caller already has a non-archived portfolio), SLUG_TAKEN or IDEMPOTENCY_CONFLICT."),
      "422": err("422 LIMIT_EXCEEDED — more links than the default cap of 10."),
      "503": err("503 MODULE_DISABLED — profile creation kill switch is off."),
    },
  },
  "GET /api/v1/portfolio/my-portfolio": {
    summary: "The caller's portfolio and counted summary",
    responses: {
      "200": ok("The caller's non-archived portfolio (null when none exists — not an error) with counts from recorded rows only.", obj(["portfolio", "summary"], {
        portfolio: {
          anyOf: [portfolioOwn, { type: "null" }],
        },
        summary: {
          anyOf: [
            obj(["ownerId", "portfolio", "source"], {
              ownerId: str(), portfolio: { type: "null" },
              source: { type: "string", const: "recorded_rows_only" },
            }),
            obj(["ownerId", "portfolioId", "slug", "status",
                 "publishVersion", "projects", "cvEntries", "skills", "source"], {
              ownerId: str(), portfolioId: str(), slug: str(),
              status: portfolioOwn.properties.status,
              publishVersion: int({ minimum: 0 }),
              projects: obj(["total", "published", "draft", "verified"], {
                total: int({ minimum: 0 }), published: int({ minimum: 0 }),
                draft: int({ minimum: 0 }), verified: int({ minimum: 0 }),
              }),
              cvEntries: obj(["total", "published", "draft", "verified"], {
                total: int({ minimum: 0 }), published: int({ minimum: 0 }),
                draft: int({ minimum: 0 }), verified: int({ minimum: 0 }),
              }),
              skills: obj(["total", "verified"], {
                total: int({ minimum: 0 }), verified: int({ minimum: 0 }),
              }),
              source: { type: "string", const: "recorded_rows_only" },
            }),
          ],
        },
      })),
    },
  },
  "GET /api/v1/portfolio/portfolios/:id": {
    summary: "Get a portfolio (owner or moderation ops)",
    responses: {
      "200": ok("The portfolio in the owner's full view, snapshot and publish history included.", portfolioOwn),
      "403": err("403 FORBIDDEN — only the owner (or platform.content.moderate ops) can view it."),
      "404": err("404 NOT_FOUND — unknown portfolio id."),
    },
  },
  "PATCH /api/v1/portfolio/portfolios/:id": {
    summary: "Edit own portfolio (optimistic version check)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        displayName: str({ minLength: 2, maxLength: 80, description: "Trimmed, 2-80 chars; null is refused." }),
        headline: portfolioOptText(160),
        bio: portfolioOptText(3000),
        locationText: portfolioOptText(120),
        avatarFileRef: portfolioOptText(512),
        contactEmail: portfolioFields.contactEmail,
        contactPhone: portfolioFields.contactPhone,
        links: portfolioFields.links,
        theme: {
          type: "string",
          enum: ["minimal", "classic", "modern", "academic", "creative"],
          description: "Trimmed and lowercased; null is refused on PATCH (no default).",
        },
        sections: portfolioFields.sections,
        slug: str({
          minLength: 3, maxLength: 50,
          description: "Changeable only before first publish; after that any slug field is 409 INVALID_STATE. Trimmed/lowercased, reserved names 400 RESERVED_SLUG.",
        }),
        expectedVersion: {
          description: "Optional optimistic lock: absent or null skips the check; any other value must strictly equal the current version (a string \"1\" never equals 1) or 409 VERSION_CONFLICT.",
        },
        ...provenanceProps,
      },
    }, "Partial update: absent fields keep their values; \"\"/null " +
       "clears optional text/contact fields, links null clears to " +
       "[], sections null resets to all-visible. showEmail/showPhone " +
       "are not read here (see contact-visibility); clearing a " +
       "contact field also turns its show flag off. Edits do not " +
       "change the published snapshot until republish."),
    responses: {
      "200": ok("The updated portfolio in the owner's full view.", portfolioOwn),
      "400": err("400 VALIDATION or RESERVED_SLUG."),
      "403": err("403 FORBIDDEN (not the owner) or PROVENANCE_FORBIDDEN."),
      "404": err("404 NOT_FOUND — unknown portfolio id."),
      "409": err("409 VERSION_CONFLICT, SLUG_TAKEN, or INVALID_STATE (suspended/archived portfolio, or slug change after first publish)."),
      "422": err("422 LIMIT_EXCEEDED — more links than the default cap of 10."),
      "503": err("503 MODULE_DISABLED — module kill switch is off."),
    },
  },
  "POST /api/v1/portfolio/portfolios/:id/publish": {
    summary: "Publish the portfolio site (freezes a snapshot)",
    requestBody: noBody(),
    responses: {
      "200": ok("Publish receipt. Republishing identical content answers unchanged: true with the same publishVersion instead of minting a new snapshot.", obj(
        ["portfolioId", "slug", "publishVersion", "contentHash", "publishedAt", "unchanged"],
        {
          portfolioId: str(), slug: str(),
          publishVersion: int({ minimum: 1 }),
          contentHash: str({ pattern: "^[0-9a-f]{64}$" }),
          publishedAt: dateTime(), unchanged: bool(),
        },
      )),
      "400": err("400 VALIDATION — publishing requires a headline, a bio of at least 40 chars, and at least one published public project or CV entry in a visible section."),
      "403": err("403 FORBIDDEN — only the owner can publish."),
      "404": err("404 NOT_FOUND — unknown portfolio id."),
      "409": err("409 INVALID_STATE — suspended or archived portfolio."),
      "503": err("503 MODULE_DISABLED — publishing kill switch is off."),
    },
  },
  "POST /api/v1/portfolio/portfolios/:id/projects": {
    summary: "Add a project (draft, self-reported)",
    requestBody: jsonBody({
      type: "object",
      required: ["title"],
      properties: {
        title: str({ minLength: 3, maxLength: 140, description: "Trimmed, 3-140 chars." }),
        slug: {
          description:
            "Optional project slug (trimmed/lowercased, 3-50 kebab, " +
            "reserved names refused); a falsy value (absent, null, " +
            "\"\") derives one from the title, suffixing -2, -3 on " +
            "collision, while an explicit taken slug is 409 SLUG_TAKEN.",
        },
        summary: portfolioOptText(300),
        description: portfolioOptText(8000),
        role: portfolioOptText(120),
        skills: slugListField(20,
          "Absent or null means []; trimmed, lowercased, spaces " +
          "become hyphens, de-duplicated, at most 20."),
        liveUrl: {
          type: ["string", "null"], maxLength: 2048,
          description: "Absent, null or \"\" means none; otherwise an https URL without embedded credentials, normalised.",
        },
        repoUrl: {
          type: ["string", "null"], maxLength: 2048,
          description: "Absent, null or \"\" means none; otherwise an https URL without embedded credentials, normalised.",
        },
        media: {
          type: ["array", "null"], maxItems: 10,
          items: {
            type: "object", required: ["alt"],
            properties: {
              url: {
                type: ["string", "null"], maxLength: 2048,
                description: "Https URL; exactly one of url/fileRef per item (\"\" counts as absent).",
              },
              fileRef: portfolioOptText(512,
                "Opaque file reference; exactly one of url/fileRef per item (\"\" counts as absent)."),
              alt: str({ minLength: 3, maxLength: 200, description: "Trimmed, 3-200 chars." }),
            },
          },
          description: "Absent or null means []; more than 10 (default limit) is 422 LIMIT_EXCEEDED.",
        },
        startDate: {
          type: ["string", "null"], format: "date",
          description: "Absent, null or \"\" means none; otherwise a real YYYY-MM-DD calendar date exactly.",
        },
        endDate: {
          type: ["string", "null"], format: "date",
          description: "Absent, null or \"\" means none; must not precede startDate, and a current project cannot have one.",
        },
        current: {
          type: ["boolean", "null"],
          description: "Absent or null defaults to false; a non-boolean is 400 VALIDATION, never coerced.",
        },
        featured: {
          type: ["boolean", "null"],
          description: "Absent or null defaults to false; a non-boolean is 400 VALIDATION, never coerced.",
        },
        visibility: {
          type: ["string", "null"], enum: ["public", "private", null],
          description: "Absent or null defaults to \"public\"; trimmed and lowercased otherwise.",
        },
        sortOrder: {
          type: ["integer", "null"], minimum: 0, maximum: 100000,
          description: "Absent or null defaults to the current live project count (append).",
        },
        idempotencyKey: portfolioFields.idempotencyKey,
        ...provenanceProps,
      },
    }),
    responses: {
      "201": ok("The draft project, provenance self_reported (or its idempotent replay).", projectView),
      "400": err("400 VALIDATION (bound, dates, media shape, underivable slug) or RESERVED_SLUG."),
      "403": err("403 FORBIDDEN (not the owner) or PROVENANCE_FORBIDDEN."),
      "404": err("404 NOT_FOUND — unknown portfolio id."),
      "409": err("409 SLUG_TAKEN, IDEMPOTENCY_CONFLICT, or INVALID_STATE (suspended/archived portfolio)."),
      "422": err("422 LIMIT_EXCEEDED — project or media cap reached (defaults 100 / 10)."),
      "503": err("503 MODULE_DISABLED — projects kill switch is off."),
    },
  },
  "PATCH /api/v1/portfolio/projects/:id": {
    summary: "Edit a project (substantive edits reset verification)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        title: str({ minLength: 3, maxLength: 140, description: "Trimmed, 3-140 chars; null is refused." }),
        summary: portfolioOptText(300),
        description: portfolioOptText(8000),
        role: portfolioOptText(120),
        skills: slugListField(20, "Null clears to []; otherwise normalised as on create."),
        liveUrl: {
          type: ["string", "null"], maxLength: 2048,
          description: "Null or \"\" clears it; otherwise https without credentials.",
        },
        repoUrl: {
          type: ["string", "null"], maxLength: 2048,
          description: "Null or \"\" clears it; otherwise https without credentials.",
        },
        media: {
          type: ["array", "null"], maxItems: 10,
          items: {
            type: "object", required: ["alt"],
            properties: {
              url: { type: ["string", "null"], maxLength: 2048 },
              fileRef: portfolioOptText(512),
              alt: str({ minLength: 3, maxLength: 200 }),
            },
          },
          description: "Null clears to []; each item needs exactly one of url/fileRef and an alt.",
        },
        startDate: {
          type: ["string", "null"], format: "date",
          description: "Null or \"\" clears it; otherwise a real YYYY-MM-DD date.",
        },
        endDate: {
          type: ["string", "null"], format: "date",
          description: "Null or \"\" clears it; date-range rules re-checked against the merged entry.",
        },
        current: {
          type: ["boolean", "null"],
          description: "Null becomes false; a non-boolean is 400 VALIDATION.",
        },
        featured: {
          type: ["boolean", "null"],
          description: "Null becomes false; a non-boolean is 400 VALIDATION.",
        },
        visibility: {
          type: "string", enum: ["public", "private"],
          description: "Trimmed and lowercased; null is refused on PATCH.",
        },
        sortOrder: {
          type: ["integer", "null"], minimum: 0, maximum: 100000,
          description: "Null is stored as null (no default on PATCH).",
        },
        expectedVersion: {
          description: "Optional optimistic lock: absent/null skips it; otherwise must strictly equal the current version or 409 VERSION_CONFLICT.",
        },
        ...provenanceProps,
      },
    }, "Partial update; slug is not read. Changing title/summary/" +
       "description/role/skills/urls/dates on a verified project " +
       "resets its provenance to self_reported."),
    responses: {
      "200": ok("The updated project.", projectView),
      "400": err("400 VALIDATION — field bound, dates, or media shape."),
      "403": err("403 FORBIDDEN (not the owner) or PROVENANCE_FORBIDDEN."),
      "404": err("404 NOT_FOUND — unknown project id."),
      "409": err("409 VERSION_CONFLICT or INVALID_STATE (archived project, suspended/archived portfolio)."),
      "422": err("422 LIMIT_EXCEEDED — more media than the default cap of 10."),
      "503": err("503 MODULE_DISABLED — projects kill switch is off."),
    },
  },
  "POST /api/v1/portfolio/portfolios/:id/skills": {
    summary: "Add a skill (self-reported)",
    requestBody: jsonBody({
      type: "object",
      required: ["name"],
      properties: {
        name: str({
          description: "Normalised to a slug (trimmed, lowercased, spaces become hyphens, <= 40 chars); a duplicate normalised name is 409 CONFLICT.",
        }),
        level: {
          type: ["string", "null"],
          enum: ["beginner", "intermediate", "advanced", "expert", null],
          description: "Absent or null defaults to \"intermediate\"; trimmed and lowercased otherwise.",
        },
        yearsExperience: {
          type: ["integer", "null"], minimum: 0, maximum: 60,
          description: "Absent or null means unstated.",
        },
        visibility: {
          type: ["string", "null"], enum: ["public", "private", null],
          description: "Absent or null defaults to \"public\"; trimmed and lowercased otherwise.",
        },
        ...provenanceProps,
      },
    }),
    responses: {
      "201": ok("The skill, provenance self_reported until a non-owner verifier stamps it.", skillView),
      "400": err("400 VALIDATION — name/level/years/visibility bound."),
      "403": err("403 FORBIDDEN (not the owner) or PROVENANCE_FORBIDDEN."),
      "404": err("404 NOT_FOUND — unknown portfolio id."),
      "409": err("409 CONFLICT (skill already exists) or INVALID_STATE (suspended/archived portfolio)."),
      "422": err("422 LIMIT_EXCEEDED — skill cap reached (default 50)."),
      "503": err("503 MODULE_DISABLED — cv kill switch is off."),
    },
  },
  "POST /api/v1/portfolio/portfolios/:id/cv-entries": {
    summary: "Add a CV entry (draft, self-reported)",
    requestBody: jsonBody({
      type: "object",
      required: ["type", "title"],
      properties: {
        type: {
          type: "string",
          enum: ["experience", "education", "certification", "award",
                 "publication", "language", "volunteering", "course"],
          description: "Trimmed and lowercased server-side; null is refused.",
        },
        title: str({ minLength: 2, maxLength: 160, description: "Trimmed, 2-160 chars." }),
        organization: portfolioOptText(160),
        locationText: portfolioOptText(120),
        description: portfolioOptText(4000),
        highlights: slugListField(20,
          "Absent or null means []; entries are slug-normalised " +
          "(trimmed, lowercased, spaces become hyphens — free-text " +
          "sentences do not survive as written), at most 20."),
        level: portfolioOptText(40,
          "Absent, null or \"\" means none; required (truthy) for language entries."),
        credentialId: portfolioOptText(120),
        credentialUrl: {
          type: ["string", "null"], maxLength: 2048,
          description: "Absent, null or \"\" means none; otherwise https without embedded credentials.",
        },
        startDate: {
          type: ["string", "null"], format: "date",
          description: "Absent, null or \"\" means none; otherwise a real YYYY-MM-DD date.",
        },
        endDate: {
          type: ["string", "null"], format: "date",
          description: "Absent, null or \"\" means none; must not precede startDate, and a current entry cannot have one.",
        },
        current: {
          type: ["boolean", "null"],
          description: "Absent or null defaults to false; a non-boolean is 400 VALIDATION.",
        },
        expiresDate: {
          type: ["string", "null"], format: "date",
          description: "Certifications only; absent/null/\"\" means none, otherwise a real YYYY-MM-DD date not before startDate.",
        },
        visibility: {
          type: ["string", "null"], enum: ["public", "private", null],
          description: "Absent or null defaults to \"public\"; trimmed and lowercased otherwise.",
        },
        sortOrder: {
          type: ["integer", "null"], minimum: 0, maximum: 100000,
          description: "Absent or null defaults to the current live entry count (append).",
        },
        idempotencyKey: portfolioFields.idempotencyKey,
        ...provenanceProps,
      },
    }),
    responses: {
      "201": ok("The draft CV entry, provenance self_reported (or its idempotent replay).", cvEntryView),
      "400": err("400 VALIDATION — type/title bound, dates, expiresDate on a non-certification, language without level."),
      "403": err("403 FORBIDDEN (not the owner) or PROVENANCE_FORBIDDEN."),
      "404": err("404 NOT_FOUND — unknown portfolio id."),
      "409": err("409 IDEMPOTENCY_CONFLICT or INVALID_STATE (suspended/archived portfolio)."),
      "422": err("422 LIMIT_EXCEEDED — CV entry cap reached (default 100)."),
      "503": err("503 MODULE_DISABLED — cv kill switch is off."),
    },
  },
  // ---- jobs (Wave 26) ------------------------------------------------------
  "GET /api/v1/jobs/board": {
    summary: "Public remote-job board (published, verified employers)",
    parameters: [
      queryParam("category", { type: "string" },
        "Trimmed and lowercased against the remote categories; unknown is 400 INVALID_CATEGORY. Empty is ignored."),
      queryParam("employmentType", { type: "string" },
        "Trimmed and lowercased; unknown is 400 VALIDATION. Empty is ignored."),
      queryParam("experienceLevel", { type: "string" },
        "Trimmed and lowercased; unknown is 400 VALIDATION. Empty is ignored."),
      queryParam("skill", { type: "string" },
        "Normalised like a skill slug (spaces become hyphens); invalid is 400 VALIDATION. Empty is ignored."),
      queryParam("language", { type: "string" },
        "Normalised language code; invalid is 400 VALIDATION. Empty is ignored."),
      queryParam("country", { type: "string" },
        "Trimmed and uppercased alpha-2; jobs with no eligibleCountries (worldwide) always match. Invalid is 400 VALIDATION."),
      queryParam("currency", { type: "string" },
        "Trimmed and uppercased 3-letter code matched against salaryCurrency; malformed is 400 VALIDATION."),
      queryParam("minSalaryMinor", { type: "string" },
        "Read with Number() and truncated; non-numeric is ignored (no floor). Negative is 400 VALIDATION; jobs without a salary never match a floor."),
      queryParam("q", { type: "string" },
        "Trimmed, lowercased substring over title/description/skills; empty is ignored."),
      queryParam("limit", { type: "string" },
        "Read with Number() and truncated (default 50); non-numeric falls back to 50, 0 or > 200 is 400 VALIDATION."),
      queryParam("offset", { type: "string" },
        "Read with Number() and truncated (default 0); non-numeric falls back to 0, negative is 400 VALIDATION."),
    ],
    responses: {
      "200": ok("Published, in-deadline jobs of currently verified employers, newest first. No application counts or contact data on the board; empty is empty, never seeded.", obj(["total", "jobs"], {
        total: int({ minimum: 0 }),
        jobs: { type: "array", items: jobView },
      })),
      "400": err("400 VALIDATION (filter/paging) or INVALID_CATEGORY."),
    },
  },
  "GET /api/v1/jobs/employers": {
    summary: "Public employer directory (suspended hidden)",
    parameters: [
      queryParam("verifiedOnly", { type: "string", enum: ["true"] },
        "Only the exact value \"true\" filters to currently verified employers; anything else lists all non-suspended."),
      queryParam("q", { type: "string" },
        "Trimmed, lowercased substring over name/description/industry; empty is ignored."),
      queryParam("limit", { type: "string" },
        "Read with Number() and truncated (default 50); non-numeric falls back to 50, 0 or > 200 is 400 VALIDATION."),
      queryParam("offset", { type: "string" },
        "Read with Number() and truncated (default 0); non-numeric falls back to 0, negative is 400 VALIDATION."),
    ],
    responses: {
      "200": ok("Employers oldest first in the public view (no contact email, members or evidence).", obj(["total", "employers"], {
        total: int({ minimum: 0 }),
        employers: { type: "array", items: employerPublic },
      })),
      "400": err("400 VALIDATION — paging bound."),
    },
  },
  "POST /api/v1/jobs/employers": {
    summary: "Register an employer (unverified; owner forced from session)",
    requestBody: jsonBody({
      type: "object",
      required: ["name", "websiteUrl", "description", "contactEmail"],
      properties: {
        name: str({ minLength: 2, maxLength: 120, description: "Trimmed, 2-120 chars." }),
        slug: {
          type: ["string", "null"], maxLength: 80,
          description: "Absent or null derives the slug from name; otherwise trimmed, lowercased and slugified (non-alphanumerics become hyphens), 2-80 chars. An empty string is refused, not derived.",
        },
        websiteUrl: str({
          maxLength: 2048,
          description: "Required https URL without embedded credentials, normalised.",
        }),
        description: str({ minLength: 20, maxLength: 2000, description: "Trimmed, 20-2000 chars." }),
        industry: {
          type: ["string", "null"], maxLength: 80,
          description: "Absent or null means none; otherwise trimmed non-empty <= 80 chars.",
        },
        country: {
          type: ["string", "null"],
          description: "A falsy value (absent, null, \"\") means none; otherwise trimmed and UPPERCASED alpha-2.",
        },
        contactEmail: str({
          maxLength: 254,
          description: "Required; trimmed and lowercased. Never shown in the public view.",
        }),
        ...jobsEmployerForbidden,
      },
    }, "Only the named fields are read. Honest limit: on-site fields " +
       "are forwarded but employer registration does not check them — " +
       "they are silently ignored here (only sensitive document " +
       "numbers are rejected); the remote-only check runs on job " +
       "postings and applications. The employer starts unverified " +
       "and cannot publish until ops verify it."),
    responses: {
      "201": ok("The employer in the owner's member view, verificationStatus unverified.", employerOwn),
      "400": err("400 VALIDATION (name/slug/website/description/email/country) or SENSITIVE_DATA."),
      "409": err("409 SLUG_TAKEN — employer slug already registered."),
      "422": err("422 LIMIT_EXCEEDED — owner already has the maximum employers (default 10)."),
      "503": err("503 MODULE_DISABLED — employer registration kill switch is off."),
    },
  },
  "GET /api/v1/jobs/employers/:id": {
    summary: "Get an employer (public view)",
    responses: {
      "200": ok("The public employer view: verified is computed live, publishedJobCount counted from rows; no contact email, members or evidence.", employerPublic),
      "404": err("404 NOT_FOUND — unknown employer id."),
    },
  },
  "POST /api/v1/jobs/jobs": {
    summary: "Create a remote job draft for an employer",
    requestBody: jsonBody({
      type: "object",
      required: ["employerId", "title", "description", "category",
                 "employmentType", "skills", "applicationDeadline"],
      properties: {
        employerId: str({
          description: "The employer the caller belongs to (owner/admin/recruiter); unknown is 404, non-member is 403.",
        }),
        ...jobFields,
      },
    }, "Drafts may be prepared before employer verification; " +
       "publishing is the gate. This module never collects fees from " +
       "applicants and never pays salaries."),
    responses: {
      "201": ok("The draft job with its application count (0).", jobView),
      "400": err("400 VALIDATION (field/salary/skills), INVALID_CATEGORY, REMOTE_ONLY or SENSITIVE_DATA."),
      "403": err("403 FORBIDDEN (not an owner/admin/recruiter member) or EMPLOYER_SUSPENDED."),
      "404": err("404 NOT_FOUND — unknown employerId."),
      "422": err("422 LIMIT_EXCEEDED — employer already has the maximum active jobs (default 100)."),
      "503": err("503 MODULE_DISABLED — job posting kill switch is off."),
    },
  },
  "GET /api/v1/jobs/jobs/:id": {
    summary: "Get one job (drafts hidden from non-members)",
    responses: {
      "200": ok("The job; applicationCount is present only for employer members/ops. Non-draft jobs are visible to any signed-in caller.", jobView),
      "404": err("404 NOT_FOUND — unknown id, or a draft the caller is not a member/ops for."),
    },
  },
  "PATCH /api/v1/jobs/jobs/:id": {
    summary: "Edit a draft/paused job (merged-field validation)",
    requestBody: jsonBody({
      type: "object",
      properties: jobFields,
    }, "Partial update validated as a merged whole: absent fields " +
       "keep their values, but a field sent as null counts as " +
       "provided — title/description/category/employmentType/" +
       "applicationDeadline null is refused, skills null becomes [] " +
       "and is refused, languages/eligibleCountries null clears, " +
       "experienceLevel null resets to \"mid\", openings null resets " +
       "to 1, screeningQuestions null clears (refused once " +
       "applications exist if that changes them), and clearing one " +
       "salary bound without the other is refused."),
    responses: {
      "200": ok("The updated job with its application count.", jobView),
      "400": err("400 VALIDATION, INVALID_CATEGORY, REMOTE_ONLY or SENSITIVE_DATA."),
      "403": err("403 FORBIDDEN — only owner/admin/recruiter members can edit."),
      "404": err("404 NOT_FOUND — unknown job id."),
      "409": err("409 INVALID_STATE — job is not draft/paused, or screeningQuestions change after applications exist."),
      "503": err("503 MODULE_DISABLED — job posting kill switch is off."),
    },
  },
  "POST /api/v1/jobs/jobs/:id/publish": {
    summary: "Publish a job (verified employer + future deadline)",
    requestBody: noBody(),
    responses: {
      "200": ok("The published job, now on the public board and accepting applications.", jobView),
      "400": err("400 VALIDATION — applicationDeadline must be in the future to publish."),
      "403": err("403 EMPLOYER_NOT_VERIFIED, VERIFICATION_EXPIRED or EMPLOYER_SUSPENDED — only a currently verified, non-suspended employer can publish; also FORBIDDEN for non-members."),
      "404": err("404 NOT_FOUND — unknown job id."),
      "409": err("409 INVALID_STATE — job is not draft/paused."),
      "503": err("503 MODULE_DISABLED — job posting kill switch is off."),
    },
  },
  "POST /api/v1/jobs/jobs/:id/applications": {
    summary: "Apply to a published job",
    requestBody: jsonBody({
      type: "object",
      required: ["coverLetter"],
      properties: {
        coverLetter: str({ minLength: 20, maxLength: 5000, description: "Trimmed, 20-5000 chars." }),
        resumeRef: {
          type: ["string", "null"], minLength: 3, maxLength: 512,
          description: "Opaque uploaded-file reference (no whitespace or \"..\"); exactly one of resumeRef/resumeUrl — sending both or neither (null counts as absent) is 400 VALIDATION.",
        },
        resumeUrl: {
          type: ["string", "null"], maxLength: 2048,
          description: "Https resume link without embedded credentials; exactly one of resumeRef/resumeUrl.",
        },
        portfolioUrl: {
          description: "Optional https link; a falsy value (absent, null, \"\") means none.",
        },
        answers: {
          type: ["array", "null"],
          items: str({ minLength: 1, maxLength: 2000 }),
          description: "Absent or null means []; must contain exactly one trimmed answer per screening question, else 400 VALIDATION.",
        },
        expectedSalaryMinor: {
          type: ["integer", "null"], minimum: 1, maximum: MAX_SAFE,
          description: "Absent or null means unstated (expectedSalaryCurrency is then ignored); otherwise safe integer minor units >= 1.",
        },
        expectedSalaryCurrency: {
          type: ["string", "null"], minLength: 3, maxLength: 3,
          pattern: "^[A-Za-z]{3}$",
          description: "With an expected salary: absent/null defaults to the job's salaryCurrency (refused if the job has none); otherwise trimmed and UPPERCASED.",
        },
        ...jobsForbidden,
      },
    }, "Only the named fields are read; applicant-naming fields are " +
       "ignored. No fee is ever collected from applicants."),
    responses: {
      "201": ok("The submitted application in the applicant view (no internal notes).", applicationApplicant),
      "400": err("400 VALIDATION (cover letter, resume choice, answers count), REMOTE_ONLY or SENSITIVE_DATA."),
      "403": err("403 FORBIDDEN (employer members cannot apply to their own jobs), EMPLOYER_NOT_VERIFIED, VERIFICATION_EXPIRED or EMPLOYER_SUSPENDED."),
      "404": err("404 NOT_FOUND — unknown job id."),
      "409": err("409 DUPLICATE_APPLICATION (live application exists, or already rejected/hired for this job) or INVALID_STATE (job not published)."),
      "422": err("422 DEADLINE_PASSED, or LIMIT_EXCEEDED (application cap, default 1000)."),
      "503": err("503 MODULE_DISABLED — applications kill switch is off."),
    },
  },
  "GET /api/v1/jobs/jobs/:id/applications": {
    summary: "List a job's applications (employer side or ops)",
    parameters: [
      queryParam("status", { type: "string" },
        "Trimmed and lowercased application-status filter; unknown is 400 VALIDATION. Empty is ignored."),
    ],
    responses: {
      "200": ok("Applications oldest first in the employer view, internal notes included. Viewers (role viewer) and other applicants never see this list.", obj(["applications"], {
        applications: { type: "array", items: applicationEmployer },
      })),
      "400": err("400 VALIDATION — unknown status filter."),
      "403": err("403 FORBIDDEN — only the employer's owner/admin/recruiter (or non-member ops) can list applications."),
      "404": err("404 NOT_FOUND — unknown job id."),
    },
  },
  "POST /api/v1/jobs/applications/:id/transition": {
    summary: "Move an application along the hiring pipeline",
    requestBody: jsonBody({
      type: "object",
      required: ["to"],
      properties: {
        to: {
          type: "string",
          enum: ["submitted", "screening", "shortlisted", "interview",
                 "offer", "hired", "rejected", "withdrawn"],
          description: "Trimmed and lowercased. Pipeline: submitted -> screening/shortlisted/rejected, screening -> shortlisted/interview/rejected, shortlisted -> interview/offer/rejected, interview -> offer/rejected, offer -> hired/rejected. \"withdrawn\" here is 400 VALIDATION (applicant-only), \"submitted\" is never a legal target.",
        },
        rejectionReason: {
          type: ["string", "null"],
          enum: ["not_qualified", "experience_mismatch", "skills_mismatch",
                 "salary_expectation", "position_filled", "no_response",
                 "other", null],
          description: "Required (trimmed/lowercased) when to is \"rejected\"; ignored for other targets.",
        },
        rejectionNote: {
          type: ["string", "null"], maxLength: 1000,
          description: "Optional with a rejection (absent/null means none, otherwise trimmed non-empty); ignored for other targets. It is visible in the applicant view.",
        },
      },
    }),
    responses: {
      "200": ok("The application in the employer view with its new status and history entry.", applicationEmployer),
      "400": err("400 VALIDATION — unknown/withdrawn target or missing rejectionReason."),
      "403": err("403 FORBIDDEN — only the employer's owner/admin/recruiter can move applications."),
      "404": err("404 NOT_FOUND — unknown application id."),
      "409": err("409 INVALID_STATE — the pipeline does not allow this move from the current status (terminal states never move)."),
      "422": err("422 LIMIT_EXCEEDED — hiring beyond the job's openings."),
      "503": err("503 MODULE_DISABLED — applications kill switch is off."),
    },
  },
  "POST /api/v1/jobs/applications/:id/withdraw": {
    summary: "Withdraw own application",
    requestBody: noBody(),
    responses: {
      "200": ok("The withdrawn application in the applicant view. A withdrawn applicant may apply again; rejected/hired may not.", applicationApplicant),
      "403": err("403 FORBIDDEN — only the applicant can withdraw."),
      "404": err("404 NOT_FOUND — unknown application id."),
      "409": err("409 INVALID_STATE — hired/rejected/withdrawn applications cannot be withdrawn."),
      "503": err("503 MODULE_DISABLED — module kill switch is off (withdrawal is a safety exit, never sub-flag gated)."),
    },
  },
  // ---- booking (Wave 26) ---------------------------------------------------
  "GET /api/v1/booking/offerings": {
    summary: "Public offering catalog (published only)",
    parameters: [
      queryParam("hostId", { type: "string" },
        "Exact host filter; there is no limit/offset on this list."),
    ],
    responses: {
      "200": ok("Published offerings oldest first; meetingRef is always null here.", obj(["offerings"], {
        offerings: { type: "array", items: offeringView },
      })),
    },
  },
  "POST /api/v1/booking/offerings": {
    summary: "Create a session offering (draft; host forced from session)",
    requestBody: jsonBody({
      type: "object",
      required: ["slug", "title", "durationMinutes"],
      properties: offeringFields,
    }, "Only the named fields are read; host-naming fields are " +
       "ignored. Defaults apply to absent fields only — an explicit " +
       "null for priceMinor/capacity/bufferMinutes/minNoticeMinutes/" +
       "fullRefundBeforeHours is refused, not defaulted."),
    responses: {
      "201": ok("The draft offering in the host view.", offeringView),
      "400": err("400 VALIDATION_FAILED (slug/title/duration/policy bounds), INVALID_PRICE, or INVALID_CURRENCY (paid without an uppercase code)."),
      "409": err("409 SLUG_TAKEN — offering slug already in use."),
      "503": err("503 MODULE_DISABLED — publishing kill switch is off."),
    },
  },
  "GET /api/v1/booking/offerings/:id": {
    summary: "Get one published offering (public view)",
    responses: {
      "200": ok("The published offering; meetingRef is null for non-hosts.", offeringView),
      "404": err("404 OFFERING_NOT_FOUND — unknown id, or the offering is draft/archived."),
    },
  },
  "PATCH /api/v1/booking/offerings/:id": {
    summary: "Edit own offering (price/policy apply to future bookings)",
    requestBody: jsonBody({
      type: "object",
      properties: Object.fromEntries(
        Object.entries(offeringFields).filter(([k]) => k !== "slug")),
    }, "Partial update; slug is not read. Absent fields keep their " +
       "values; null clears description/meetingRef/maxAdvanceDays/" +
       "partial-refund pair, but null priceMinor/durationMinutes/" +
       "capacity/bufferMinutes/minNoticeMinutes/fullRefundBeforeHours " +
       "is refused. Duration/capacity/buffer are frozen once live " +
       "slots exist; existing bookings keep their price/policy snapshot."),
    responses: {
      "200": ok("The updated offering in the host/admin view.", offeringView),
      "400": err("400 VALIDATION_FAILED, INVALID_PRICE or INVALID_CURRENCY."),
      "403": err("403 FORBIDDEN — only the host (or an admin) can edit."),
      "404": err("404 OFFERING_NOT_FOUND — unknown offering id."),
      "409": err("409 OFFERING_HAS_SLOTS — duration/capacity/buffer change after slots exist."),
      "503": err("503 MODULE_DISABLED — publishing kill switch is off."),
    },
  },
  "POST /api/v1/booking/offerings/:id/publish": {
    summary: "Publish an offering (idempotent)",
    requestBody: noBody(),
    responses: {
      "200": ok("The published offering; publishing an already-published offering returns it unchanged.", offeringView),
      "403": err("403 FORBIDDEN — only the host (or an admin) can publish."),
      "404": err("404 OFFERING_NOT_FOUND — unknown offering id."),
      "409": err("409 INVALID_STATE — an archived offering cannot be re-published."),
      "503": err("503 MODULE_DISABLED — publishing kill switch is off."),
    },
  },
  "POST /api/v1/booking/offerings/:id/availability": {
    summary: "Add a weekly availability window",
    requestBody: jsonBody({
      type: "object",
      required: ["weekday", "startTime", "endTime", "timezone"],
      properties: {
        weekday: int({ minimum: 0, maximum: 6, description: "0 = Sunday .. 6 = Saturday; null is refused." }),
        startTime: str({
          pattern: "^([01][0-9]|2[0-3]):[0-5][0-9]$",
          description: "Exact HH:MM 24h wall time in the given timezone.",
        }),
        endTime: str({
          pattern: "^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$",
          description: "Exact HH:MM wall time (\"24:00\" allowed only as the end); must be after startTime the same local day, and the window must fit at least one session.",
        }),
        timezone: str({
          description: "IANA timezone name (e.g. Asia/Dhaka); unknown names are 400 INVALID_TIMEZONE.",
        }),
        effectiveFrom: {
          type: ["string", "null"], format: "date",
          description: "Absent or null means effective immediately; otherwise a real YYYY-MM-DD local date.",
        },
        effectiveTo: {
          type: ["string", "null"], format: "date",
          description: "Absent or null means open-ended; otherwise a real YYYY-MM-DD date >= effectiveFrom.",
        },
      },
    }),
    responses: {
      "201": ok("The availability rule; no slots exist until they are generated.", availabilityView),
      "400": err("400 VALIDATION_FAILED (weekday/time/window/dates) or INVALID_TIMEZONE."),
      "403": err("403 FORBIDDEN — only the host (or an admin) can add availability."),
      "404": err("404 OFFERING_NOT_FOUND — unknown offering id."),
      "503": err("503 MODULE_DISABLED — publishing kill switch is off."),
    },
  },
  "POST /api/v1/booking/offerings/:id/blackouts": {
    summary: "Black out a local date (duplicate returns the existing row)",
    requestBody: jsonBody({
      type: "object",
      required: ["date"],
      properties: {
        date: {
          type: "string", format: "date",
          description: "Real YYYY-MM-DD local date; generation skips it, but slots already generated for that date are NOT cancelled.",
        },
        reason: {
          type: ["string", "null"], maxLength: 500,
          description: "Absent or null means none; a string is stored as sent (empty allowed). On a duplicate date the original reason is kept, not updated.",
        },
      },
    }),
    responses: {
      "201": ok("The blackout (the pre-existing one, unchanged, when the date was already blacked out — still 201).", blackoutView),
      "400": err("400 VALIDATION_FAILED — date is not a real YYYY-MM-DD date, or reason too long."),
      "403": err("403 FORBIDDEN — only the host (or an admin) can add blackouts."),
      "404": err("404 OFFERING_NOT_FOUND — unknown offering id."),
      "503": err("503 MODULE_DISABLED — publishing kill switch is off."),
    },
  },
  "GET /api/v1/booking/offerings/:id/slots": {
    summary: "Public slot calendar for a published offering",
    parameters: [
      queryParam("from", { type: "string", format: "date-time" },
        "Inclusive start bound; must be a parseable date-time string or 400 VALIDATION_FAILED. Empty is ignored."),
      queryParam("to", { type: "string", format: "date-time" },
        "Exclusive end bound; must be a parseable date-time string or 400 VALIDATION_FAILED. Empty is ignored."),
      queryParam("onlyAvailable", { type: "string", enum: ["true"] },
        "Only the exact value \"true\" filters to open, future slots with remaining capacity; anything else lists all non-cancelled slots (closed and past included)."),
    ],
    responses: {
      "200": ok("Slots by start time with live booked/remaining counts; meetingRef is never in a slot view.", obj(["slots"], {
        slots: { type: "array", items: slotView },
      })),
      "400": err("400 VALIDATION_FAILED — from/to is not a parseable date-time."),
      "404": err("404 OFFERING_NOT_FOUND — unknown id, or the offering is not published."),
    },
  },
  "POST /api/v1/booking/offerings/:id/slots/generate": {
    summary: "Generate slots from weekly availability (idempotent)",
    requestBody: jsonBody({
      type: "object",
      required: ["fromDate", "toDate"],
      properties: {
        fromDate: {
          type: "string", format: "date",
          description: "Real YYYY-MM-DD local date, inclusive.",
        },
        toDate: {
          type: "string", format: "date",
          description: "Real YYYY-MM-DD local date, inclusive, >= fromDate; the range may span at most 92 days.",
        },
      },
    }, "Existing live slots, blackout dates, past starts and " +
       "host-overlapping starts are skipped and counted, never " +
       "silently dropped or duplicated. Honest quirk: a range over " +
       "92 days fails only after the first 92 days were processed, " +
       "so those slots may already have been created."),
    responses: {
      "200": ok("Generation counts and the newly created slots (skipped ones are counted, not returned).", obj(
        ["created", "skippedExisting", "skippedBlackout", "skippedPast",
         "skippedHostOverlap", "slots"],
        {
          created: int({ minimum: 0 }),
          skippedExisting: int({ minimum: 0 }),
          skippedBlackout: int({ minimum: 0 }),
          skippedPast: int({ minimum: 0 }),
          skippedHostOverlap: int({ minimum: 0 }),
          slots: { type: "array", items: slotView },
        },
      )),
      "400": err("400 VALIDATION_FAILED — bad dates, toDate before fromDate, or a range over 92 days."),
      "403": err("403 FORBIDDEN — only the host (or an admin) can generate slots."),
      "404": err("404 OFFERING_NOT_FOUND — unknown offering id."),
      "409": err("409 OFFERING_ARCHIVED — archived offerings take no new slots."),
      "422": err("422 NO_AVAILABILITY — add weekly availability before generating."),
      "503": err("503 MODULE_DISABLED — publishing kill switch is off."),
    },
  },
  "POST /api/v1/booking/slots/:id/book": {
    summary: "Book a slot (paid = pending_payment hold, free = confirmed)",
    parameters: [
      {
        name: "Idempotency-Key", in: "header", required: false,
        description: "Alternative to the body's idempotencyKey; a body string wins, otherwise the header is used.",
        schema: { type: "string", maxLength: 200 },
      },
    ],
    requestBody: jsonBody({
      type: "object",
      properties: {
        idempotencyKey: str({
          maxLength: 200,
          description: "Optional; when present (body string or header) it must be non-blank <= 200 chars. Same key + same slot replays the original booking (still 201, even if it has since expired/cancelled; notes are not re-read); same key + different slot is 409 IDEMPOTENCY_CONFLICT.",
        }),
        notes: {
          type: ["string", "null"], maxLength: 2000,
          description: "Absent or null means none; a string is stored as sent (empty allowed), <= 2000 chars.",
        },
      },
    }, "A paid booking is only a time-boxed hold (default 15 " +
       "minutes) in pending_payment — it is not confirmed and no " +
       "money is taken until confirm-payment verifies a real " +
       "payment. A free booking confirms immediately."),
    responses: {
      "201": ok("The booking with price/policy snapshots; meetingRef is revealed only once confirmed.", bookingView),
      "400": err("400 VALIDATION_FAILED — malformed idempotencyKey or notes."),
      "403": err("403 FORBIDDEN — the host cannot book their own session."),
      "404": err("404 SLOT_NOT_FOUND — unknown slot id."),
      "409": err("409 ALREADY_BOOKED, SLOT_FULL, CLIENT_OVERLAP (overlapping live booking) or IDEMPOTENCY_CONFLICT."),
      "422": err("422 OFFERING_NOT_PUBLISHED, SLOT_NOT_OPEN, SLOT_IN_PAST, TOO_SOON (min notice) or TOO_FAR_AHEAD (max advance)."),
      "503": err("503 MODULE_DISABLED — booking kill switch is off."),
    },
  },
  "GET /api/v1/booking/bookings/:id": {
    summary: "Get a booking (client, host or admin)",
    responses: {
      "200": ok("The booking; an unpaid hold past its deadline reads as expired, and meetingRef is present only for a confirmed/completed booking.", bookingView),
      "403": err("403 FORBIDDEN — only the client, host or an admin can view it."),
      "404": err("404 BOOKING_NOT_FOUND — unknown booking id."),
    },
  },
  "POST /api/v1/booking/bookings/:id/cancel": {
    summary: "Cancel a booking (refund owed is pending, never claimed paid)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        reason: {
          type: ["string", "null"], maxLength: 500,
          description: "Absent or null means none; a string is stored as sent (empty allowed). On an already-cancelled booking the call is idempotent and the reason is not even validated.",
        },
      },
    }, "Host/admin cancel owes 100% of a paid price; client cancel " +
       "follows the booking's policy snapshot (full/partial/none). " +
       "The refund is recorded as refundStatus pending — no money " +
       "moves in this call, and with no refund processor wired it " +
       "stays pending. Cancellation is never kill-switch gated."),
    responses: {
      "200": ok("The cancelled booking (or the unchanged already-cancelled one) with its refund state.", bookingView),
      "400": err("400 VALIDATION_FAILED — reason over 500 chars."),
      "403": err("403 FORBIDDEN — only the client, host or an admin can cancel."),
      "404": err("404 BOOKING_NOT_FOUND — unknown booking id."),
      "409": err("409 INVALID_STATE — completed/no-show/expired bookings cannot be cancelled."),
      "422": err("422 SESSION_ALREADY_STARTED — mark completed/no-show instead."),
    },
  },
  "POST /api/v1/booking/bookings/:id/confirm-payment": {
    summary: "Confirm a paid booking by verified payment id",
    requestBody: jsonBody({
      type: "object",
      required: ["paymentId"],
      properties: {
        paymentId: str({
          maxLength: 200,
          description: "Non-blank payment reference <= 200 chars (stored as sent, not trimmed). One paymentId confirms exactly one booking, ever; replaying it on its own confirmed booking returns the booking unchanged.",
        }),
      },
    }, "Confirmation needs the injected paymentVerifier to report " +
       "succeeded with the exact price/currency/client/offering " +
       "snapshot. The wired app injects no verifier, so today a " +
       "pending_payment booking answers 503 and stays " +
       "pending_payment — it is never confirmed on a client claim."),
    responses: {
      "200": ok("The confirmed booking, meetingRef now revealed to the client.", bookingView),
      "400": err("400 VALIDATION_FAILED — paymentId missing, blank or over 200 chars."),
      "403": err("403 FORBIDDEN — only the booking's client can confirm its payment."),
      "404": err("404 BOOKING_NOT_FOUND — unknown booking id."),
      "409": err("409 PAYMENT_ALREADY_USED (payment confirmed another booking) or INVALID_STATE (booking not pending_payment, incl. a free confirmed booking)."),
      "422": err("422 HOLD_EXPIRED (hold lapsed, slot released) or PAYMENT_NOT_VERIFIED (verifier did not confirm the exact snapshot)."),
      "503": err("503 PAYMENT_VERIFIER_NOT_CONFIGURED (no verifier wired — the current wired default; booking stays pending_payment) or MODULE_DISABLED."),
    },
  },
});

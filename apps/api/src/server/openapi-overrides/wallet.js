/**
 * wallet core-route OpenAPI schema overrides (15 operations).
 * Split out of the former single openapi-overrides.js in Wave 28
 * (auto-push per-file limit); provenance/honesty rules are in the
 * aggregator header, ../openapi-overrides.js. Merged there with
 * duplicate-key detection — a key naming a route that no longer
 * exists still fails generation loudly (SPEC_DRIFT).
 */
import {
  MAX_SAFE,
  amountMinorField,
  currencyField,
  dateTime,
  err,
  id128Field,
  idemHeaderParam,
  idemKeyField,
  int,
  jsonBody,
  nullableStr,
  obj,
  ok,
  queryParam,
  str,
} from "./helpers.js";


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

export const WALLET_OVERRIDES = Object.freeze({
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

});

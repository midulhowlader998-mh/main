/**
 * wallet OpenAPI schema overrides (27 operations — every wallet route;
 * Wave 30 completed the remaining 10).
 * Split out of the former single openapi-overrides.js in Wave 28
 * (auto-push per-file limit); provenance/honesty rules are in the
 * aggregator header, ../openapi-overrides.js. Merged there with
 * duplicate-key detection — a key naming a route that no longer
 * exists still fails generation loudly (SPEC_DRIFT).
 */
import {
  MAX_SAFE,
  amountMinorField,
  arr,
  currencyField,
  dateTime,
  enumOf,
  err,
  id128Field,
  idemHeaderParam,
  idemKeyField,
  int,
  jsonBody,
  noBody,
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


// ---- Wave 30: statement / limits / transfers / escrow / freeze ----------
// Read from modules/wallet routes.ts + service.ts (transfer,
// createEscrow, escrowForActor/settleEscrow, freeze/unfreeze,
// getStatement/getWallet) + types.ts + errors.ts, and money-wiring.js
// (provider: null by default — wallets stay pending_provider, so
// assertCanSend refuses every outgoing money movement honestly).

const ledgerEntry = obj(
  ["id", "transactionId", "tenantId", "account", "direction",
   "amountMinor", "currency", "createdAt"],
  {
    id: str(), transactionId: str(), tenantId: str(),
    account: str({ description: "Ledger account, e.g. wallet:<id>:available / :held / :points." }),
    direction: enumOf(["debit", "credit"]),
    amountMinor: amountMinorField(),
    currency: currencyField,
    createdAt: dateTime(),
  },
);
const escrowHold = obj(
  ["id", "tenantId", "buyerWalletId", "sellerWalletId", "amountMinor",
   "currency", "status", "reference", "createdAt", "updatedAt"],
  {
    id: str(), tenantId: str(), buyerWalletId: str(), sellerWalletId: str(),
    amountMinor: amountMinorField(),
    currency: currencyField,
    status: enumOf(["held", "released", "refunded", "disputed"], {
      description: "Disputed funds stay held until platform ops resolve; settled holds never move again.",
    }),
    reference: str({ maxLength: 128 }),
    createdAt: dateTime(), updatedAt: dateTime(),
  },
);
const escrowIdemBody = jsonBody({
  type: "object",
  properties: { idempotencyKey: idemKeyField },
}, "No other body fields are read.");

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

  // ---- Wave 30 wallet completion (10) ----
  "GET /api/v1/wallet/statement": {
    summary: "Paginated ledger statement for a wallet (available/held/points entries)",
    parameters: [
      walletIdQueryParam,
      queryParam("limit", { type: "string" },
        "Page size as an integer string (parseInt; trailing junk ignored), clamped to 1-100, default 50. A non-numeric value yields an empty page, not an error."),
      queryParam("cursor", { type: "string" },
        "Offset cursor from a previous nextCursor (integer string, parseInt). A negative or non-numeric cursor is 400 VALIDATION_FAILED."),
    ],
    responses: {
      "200": ok("One page of real ledger entries in ledger order (points entries carry currency PTS).",
        obj(["items", "nextCursor"], {
          items: arr(ledgerEntry),
          nextCursor: nullableStr({ description: "Offset for the next page; null when exhausted." }),
        })),
      "400": err("400 VALIDATION_FAILED — walletId missing/blank/over 128 chars, or cursor negative/non-numeric."),
      "404": err("404 WALLET_NOT_FOUND — unknown, other-tenant or another owner's wallet (indistinguishable)."),
    },
  },

  "GET /api/v1/wallet/limits": {
    summary: "Wallet status, KYC tier and outgoing limits",
    parameters: [walletIdQueryParam],
    responses: {
      "200": ok("Limits view of the named wallet (own, or any tenant wallet for ops).",
        obj(["walletId", "status", "kycTier", "limits", "freezeReason", "appealPath"], {
          walletId: str(),
          status: walletAccount.properties.status,
          kycTier: walletAccount.properties.kycTier,
          limits: walletAccount.properties.limits,
          freezeReason: nullableStr(),
          appealPath: nullableStr(),
        })),
      "400": err("400 VALIDATION_FAILED — walletId missing, blank or over 128 chars."),
      "404": err("404 WALLET_NOT_FOUND — unknown, other-tenant or another owner's wallet."),
    },
  },

  "POST /api/v1/wallet/transfers": {
    summary: "Transfer between two wallets in this tenant (same currency)",
    parameters: [idemHeaderParam],
    requestBody: jsonBody({
      type: "object",
      required: ["fromWalletId", "toWalletId", "amountMinor"],
      properties: {
        fromWalletId: walletIdBodyField,
        toWalletId: str({
          description: "Receiver wallet in the same tenant (any owner). A missing/non-string value is treated as \"\" and answers 409 TRANSFER_BLOCKED (receiver_not_found).",
        }),
        amountMinor: amountMinorField(),
        idempotencyKey: idemKeyField,
      },
    }, "Currency comes from the wallets; both must match. No licensed provider is wired by default, so wallets stay pending_provider and sending is refused (409 WALLET_NOT_ACTIVE) — no fake movement."),
    responses: {
      "201": ok("The double-entry ledger transaction (debit sender available, credit receiver available). An idempotent replay returns the original transaction even if the wallet has since frozen.",
        obj(["id", "tenantId", "kind", "idempotencyKey", "payloadHash", "entries", "externalRef", "metadata", "createdAt"], {
          id: str(), tenantId: str(), kind: { const: "transfer" },
          idempotencyKey: str(),
          payloadHash: str({ description: "SHA-256 of the canonical payload; detects key reuse with a different body." }),
          entries: arr(ledgerEntry),
          externalRef: { const: null },
          metadata: obj(["fromWalletId", "toWalletId"], {
            fromWalletId: str(), toWalletId: str(),
          }),
          createdAt: dateTime(),
        })),
      "400": err("400 INVALID_AMOUNT, IDEMPOTENCY_KEY_REQUIRED, or CURRENCY_MISMATCH (wallets in different currencies)."),
      "403": err("403 KYC_TIER_INSUFFICIENT — sender tier below its minKycTierToSend."),
      "404": err("404 WALLET_NOT_FOUND — sender wallet unknown, other-tenant or another owner's."),
      "409": err("409 TRANSFER_BLOCKED (same wallet, or receiver unknown/other-tenant), WALLET_FROZEN, WALLET_NOT_ACTIVE (pending_provider/closed sender, or pending_provider/closed receiver; a frozen receiver can still receive), LIMIT_EXCEEDED (per-transaction/daily), INSUFFICIENT_FUNDS, or IDEMPOTENCY_CONFLICT."),
      "503": err("503 WALLET_DISABLED — wallet kill-switch is off."),
    },
  },

  "POST /api/v1/wallet/escrow": {
    summary: "Hold funds in escrow for a seller wallet (available -> held)",
    parameters: [idemHeaderParam],
    requestBody: jsonBody({
      type: "object",
      required: ["buyerWalletId", "sellerWalletId", "amountMinor", "reference"],
      properties: {
        buyerWalletId: str({ description: "Buyer's own wallet; missing/non-string is treated as \"\" and answers 404 WALLET_NOT_FOUND." }),
        sellerWalletId: str({ description: "Seller wallet in the same tenant, not the buyer's; otherwise 409 ESCROW_CONFLICT (seller_invalid)." }),
        amountMinor: amountMinorField(),
        reference: id128Field("Order/reference from the calling module (non-blank, <= 128 chars)."),
        idempotencyKey: idemKeyField,
      },
    }, "The hold is recorded only if the buyer can send; with no licensed provider the buyer wallet is pending_provider and this is 409 WALLET_NOT_ACTIVE."),
    responses: {
      "201": ok("Escrow hold in \"held\" status; the amount moved from the buyer's available to held. An idempotent replay returns the same hold.", escrowHold),
      "400": err("400 INVALID_AMOUNT, VALIDATION_FAILED (reference), IDEMPOTENCY_KEY_REQUIRED, or CURRENCY_MISMATCH."),
      "403": err("403 KYC_TIER_INSUFFICIENT."),
      "404": err("404 WALLET_NOT_FOUND — buyer wallet unknown, other-tenant or another owner's."),
      "409": err("409 ESCROW_CONFLICT (seller invalid), WALLET_FROZEN, WALLET_NOT_ACTIVE, LIMIT_EXCEEDED, INSUFFICIENT_FUNDS, or IDEMPOTENCY_CONFLICT."),
      "503": err("503 WALLET_DISABLED — wallet kill-switch is off."),
    },
  },

  "POST /api/v1/wallet/escrow/:id/release": {
    summary: "Buyer (or ops) releases held escrow funds to the seller",
    parameters: [idemHeaderParam],
    requestBody: escrowIdemBody,
    responses: {
      "200": ok("Hold released to the seller's available balance. Replaying an already-released hold returns it as-is (either party may replay).", escrowHold),
      "400": err("400 IDEMPOTENCY_KEY_REQUIRED."),
      "403": err("403 FORBIDDEN — only the buyer or platform ops releases."),
      "409": err("409 ESCROW_CONFLICT — unknown/other-tenant/non-party escrow (indistinguishable), or status is disputed/refunded; or IDEMPOTENCY_CONFLICT."),
      "503": err("503 WALLET_DISABLED — wallet kill-switch is off."),
    },
  },

  "POST /api/v1/wallet/escrow/:id/refund": {
    summary: "Seller (or ops) refunds held escrow funds to the buyer",
    parameters: [idemHeaderParam],
    requestBody: escrowIdemBody,
    responses: {
      "200": ok("Hold refunded to the buyer's available balance. Replaying an already-refunded hold returns it as-is.", escrowHold),
      "400": err("400 IDEMPOTENCY_KEY_REQUIRED."),
      "403": err("403 FORBIDDEN — only the seller or platform ops refunds."),
      "409": err("409 ESCROW_CONFLICT — unknown/other-tenant/non-party escrow, or status is disputed/released; or IDEMPOTENCY_CONFLICT."),
      "503": err("503 WALLET_DISABLED — wallet kill-switch is off."),
    },
  },

  "POST /api/v1/wallet/escrow/:id/dispute": {
    summary: "Either party disputes a held escrow (funds stay held)",
    requestBody: noBody("No body fields and no idempotency key are read."),
    responses: {
      "200": ok("Hold in \"disputed\" status (re-disputing returns it as-is); only platform ops resolution moves the funds now.", escrowHold),
      "409": err("409 ESCROW_CONFLICT — unknown/other-tenant/non-party escrow, or already released/refunded."),
      "503": err("503 WALLET_DISABLED — wallet kill-switch is off."),
    },
  },

  "POST /api/v1/wallet/escrow/:id/resolve": {
    summary: "Platform ops: resolve an escrow hold (release or refund)",
    parameters: [idemHeaderParam],
    requestBody: jsonBody({
      type: "object",
      required: ["decision"],
      properties: {
        decision: enumOf(["release", "refund"], {
          description: "release pays the seller, refund returns to the buyer. A missing/non-string/other value is 400 VALIDATION_FAILED before the service runs.",
        }),
        idempotencyKey: idemKeyField,
      },
    }),
    responses: {
      "200": ok("Hold settled per the decision (works from held or disputed; there is no replay — a settled hold is 409).", escrowHold),
      "400": err("400 VALIDATION_FAILED (decision) or IDEMPOTENCY_KEY_REQUIRED."),
      "403": err("403 FORBIDDEN — missing platform ops grant."),
      "409": err("409 ESCROW_CONFLICT — unknown/other-tenant escrow or already settled; or IDEMPOTENCY_CONFLICT."),
      "503": err("503 WALLET_DISABLED — wallet kill-switch is off."),
    },
  },

  "POST /api/v1/wallet/:id/freeze": {
    summary: "Platform ops: freeze a wallet (outgoing movement blocked)",
    requestBody: jsonBody({
      type: "object",
      required: ["reason", "appealPath"],
      properties: {
        reason: id128Field("Freeze reason shown to the owner (non-blank, <= 128 chars)."),
        appealPath: id128Field("Where the owner can appeal (non-blank, <= 128 chars)."),
      },
    }, "No idempotency key is read; freezing an already-frozen wallet re-stamps reason/appealPath. Not kill-switch gated — ops freeze is a recovery control."),
    responses: {
      "200": ok("Wallet now frozen (a frozen wallet can still receive and earn/spend points rules apply per route).", walletAccount),
      "400": err("400 VALIDATION_FAILED — reason/appealPath blank, non-string or over 128 chars."),
      "403": err("403 FORBIDDEN — missing platform ops grant."),
      "404": err("404 WALLET_NOT_FOUND — unknown or other-tenant wallet (ops scope is the bound tenant)."),
      "409": err("409 WALLET_NOT_ACTIVE — a closed wallet cannot be frozen."),
    },
  },

  "POST /api/v1/wallet/:id/unfreeze": {
    summary: "Platform ops: unfreeze a wallet",
    requestBody: noBody("No body fields and no idempotency key are read; not kill-switch gated."),
    responses: {
      "200": ok("Wallet unfrozen: back to active only if a provider reference exists, otherwise honestly pending_provider; freezeReason/appealPath cleared. A non-frozen wallet is returned as-is.", walletAccount),
      "403": err("403 FORBIDDEN — missing platform ops grant."),
      "404": err("404 WALLET_NOT_FOUND — unknown or other-tenant wallet."),
    },
  },


  // ---- steps 91-95 wallet ledger ----
  "GET /api/v1/wallet/ledger-history": {
    summary: "Own wallet ledger history with running balances",
    parameters: [
      queryParam("walletId", { type: "string" },
        "Own wallet id in the bound tenant; another owner's or another tenant's wallet is the same 404 as missing.", true),
      queryParam("limit", { type: "string" },
        "Page size (integer string), clamped by the module."),
      queryParam("cursor", { type: "string" },
        "Offset cursor from a previous nextCursor."),
    ],
    responses: {
      "200": ok("One page of real ledger entries; empty history is an honest empty list.",
        obj(["items", "nextCursor"], {
          items: arr(obj(
            ["entryId", "transactionId", "kind", "kindLabel", "bucket",
             "direction", "signedAmountMinor", "amountMinor", "currency",
             "reason", "reference", "reversesTransactionId",
             "reversedByTransactionId", "runningBalanceMinor", "createdAt"],
            {
              entryId: str(), transactionId: str(), kind: str(),
              kindLabel: obj(["bn", "en"], { bn: str(), en: str() }),
              bucket: enumOf(["available", "held", "points"]),
              direction: enumOf(["debit", "credit"]),
              signedAmountMinor: int(),
              amountMinor: int({ minimum: 1 }),
              currency: str(),
              reason: nullableStr(),
              reference: nullableStr(),
              reversesTransactionId: nullableStr(),
              reversedByTransactionId: nullableStr(),
              runningBalanceMinor: int(),
              createdAt: dateTime(),
            })),
          nextCursor: nullableStr(),
        })),
      "403": err("403 PERMISSION_DENIED — tenant.wallet.read in the bound tenant required."),
      "404": err("404 WALLET_NOT_FOUND — unknown, other-owner or other-tenant wallet (indistinguishable)."),
    },
  },

  "POST /api/v1/wallet/ledger/:id/reverse": {
    summary: "Platform ops: reverse a ledger transaction (once, inverse entry)",
    parameters: [idemHeaderParam],
    requestBody: jsonBody({
      type: "object",
      required: ["reason"],
      properties: {
        reason: str({ minLength: 3, maxLength: 500,
          description: "Correction reason recorded on the reversal." }),
        idempotencyKey: idemKeyField,
      },
    }, "A tenant owner/admin can never reverse their own transaction; the original entry is never edited."),
    responses: {
      "201": ok("The reversal transaction (replay of the same correction returns it as-is).",
        { type: "object", additionalProperties: true,
          description: "Ledger transaction with kind reversal and reversesTransactionId linking the original." }),
      "400": err("400 VALIDATION_FAILED (reason) or IDEMPOTENCY_KEY_REQUIRED."),
      "403": err("403 PERMISSION_DENIED — platform.wallet.operate required."),
      "404": err("404 LEDGER_TX_NOT_FOUND — unknown or other-tenant transaction."),
      "409": err("409 LEDGER_REVERSAL_NOT_ALLOWED (already reversed / reversing a reversal / spent money) or IDEMPOTENCY_CONFLICT."),
    },
  },
});

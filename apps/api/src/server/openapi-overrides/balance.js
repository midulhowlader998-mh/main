/**
 * balance OpenAPI schema overrides (3 operations — steps 96-100).
 * Provenance/honesty rules are in the aggregator header,
 * ../openapi-overrides.js. Amounts are ledger-recomputed minor
 * units; verify answers counts only, never amounts.
 */
import { bool, currencyField, dateTime, err, int, noBody, obj, ok, str }
  from "./helpers.js";

const localized = obj(["label", "formatted"], {
  label: obj(["bn", "en"], { bn: str(), en: str() }),
  formatted: obj(["bn", "en"], { bn: str(), en: str() }),
});
const balanceView = obj(
  ["walletId", "currency", "status", "availableMinor", "heldMinor",
   "points", "totalMinor", "usableMinor", "entryCount", "isEmpty",
   "snapshot", "presentation"],
  {
    walletId: str(),
    currency: currencyField,
    status: { type: "string",
      enum: ["pending_provider", "active", "frozen", "closed"] },
    availableMinor: int(),
    heldMinor: int(),
    points: int(),
    totalMinor: int({ description: "available + held; points excluded." }),
    usableMinor: int({ description: "Exactly availableMinor." }),
    entryCount: int({ minimum: 0 }),
    isEmpty: bool({ description: "No ledger entries: zeros are honest." }),
    snapshot: obj(["present", "stale", "asOfEntryCount"], {
      present: bool(), stale: bool(),
      asOfEntryCount: { type: ["integer", "null"], minimum: 0 },
    }),
    presentation: obj(
      ["total", "held", "usable", "points", "statusLabel", "emptyLabel"],
      {
        total: localized, held: localized, usable: localized,
        points: localized,
        statusLabel: obj(["bn", "en"], { bn: str(), en: str() }),
        emptyLabel: { anyOf: [
          obj(["bn", "en"], { bn: str(), en: str() }),
          { type: "null" }] },
      }),
  });

export const BALANCE_OVERRIDES = Object.freeze({
  "GET /api/v1/balance/wallets/:walletId": {
    summary: "Wallet balance recomputed from the shared ledger (own; ops in tenant)",
    responses: {
      "200": ok("Balance view; a mismatch answers 409 with field names only, never amounts.", balanceView),
      "403": err("403 PERMISSION_DENIED — tenant.wallet.read in the bound tenant required."),
      "404": err("404 BALANCE_NOT_FOUND — unknown, other-owner or other-tenant wallet (indistinguishable)."),
      "409": err("409 BALANCE_MISMATCH — recompute disagrees with ledger/snapshot; alerted to the audit chain."),
      "503": err("503 BALANCE_DISABLED — balance kill-switch is off."),
    },
  },

  "GET /api/v1/balance/wallets/:walletId/verify": {
    summary: "Platform ops: verify balance integrity (counts only)",
    responses: {
      "200": ok("Verification counts; no amounts are returned.",
        obj(["walletId", "matched", "entryCount", "bucketEntryCounts",
             "snapshotPresent", "snapshotStale", "checkedAt"], {
          walletId: str(),
          matched: { const: true },
          entryCount: int({ minimum: 0 }),
          bucketEntryCounts: obj(["available", "held", "points"], {
            available: int({ minimum: 0 }), held: int({ minimum: 0 }),
            points: int({ minimum: 0 }),
          }),
          snapshotPresent: bool(),
          snapshotStale: bool(),
          checkedAt: dateTime(),
        })),
      "403": err("403 PERMISSION_DENIED — platform.wallet.operate required."),
      "404": err("404 BALANCE_NOT_FOUND — unknown or other-tenant wallet."),
      "409": err("409 BALANCE_MISMATCH — field names only, never amounts."),
    },
  },

  "POST /api/v1/balance/wallets/:walletId/snapshot/refresh": {
    summary: "Platform ops: refresh the balance snapshot cache from the ledger",
    requestBody: noBody("No body fields are read; the snapshot is recomputed from ledger entries, never a client number."),
    responses: {
      "200": ok("Balance view after refresh.", balanceView),
      "403": err("403 PERMISSION_DENIED — platform.wallet.operate required."),
      "404": err("404 BALANCE_NOT_FOUND — unknown or other-tenant wallet."),
      "503": err("503 snapshot_store_not_configured — no snapshot store is bound (PostgreSQL store unproven); reads still work from the ledger."),
    },
  },
});

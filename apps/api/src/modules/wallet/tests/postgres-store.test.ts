import { test } from "node:test";
import assert from "node:assert/strict";
// Real packages/db adapter over a recording fake pool (see tenant
// postgres-repository.test.ts): withTenant framing is genuine, only the
// server is scripted. No live PostgreSQL is claimed.
// @ts-ignore -- JS package, no types
import { createPostgresAdapter } from "../../../../../../packages/db/src/index.js";
import { PostgresWalletStore, walletScopeKey } from "../postgres-store.ts";
import { WalletService } from "../service.ts";

type ScriptEntry = { match: string; rows?: any[]; error?: any };

function fakeStore(script: ScriptEntry[]) {
  const calls: { sql: string; params: unknown[] }[] = [];
  const queue = [...script];
  async function query(text: string, params: unknown[] = []) {
    calls.push({ sql: text, params });
    if (["BEGIN", "COMMIT", "ROLLBACK"].includes(text.trim()) ||
        text.includes("set_config")) {
      return { rows: [{ set_config: params[0] }], rowCount: 1 };
    }
    const entry = queue.shift();
    assert.ok(entry, `unscripted statement: ${text}`);
    assert.ok(text.includes(entry.match),
      `expected statement containing ${JSON.stringify(entry.match)}, got: ${text}`);
    if (entry.error) throw entry.error;
    return { rows: entry.rows ?? [], rowCount: (entry.rows ?? []).length };
  }
  const pool = {
    query,
    async connect() { return { query, release() {} }; },
    async end() {},
  };
  const store = new PostgresWalletStore(createPostgresAdapter({ pool }) as any);
  return { store, calls, queue };
}

const pgError = (code: string, constraint: string) =>
  Object.assign(new Error(`duplicate key ${constraint}`), { code, constraint });

const NOW = "2026-12-20T00:00:00.000Z";
const wallet = {
  id: "wal_1", tenantId: "ten_1", ownerAccountId: "acc_1", currency: "BDT",
  status: "active" as const, kycTier: 2 as const, providerRef: "prov_1",
  limits: { perTransactionMinor: 100000, dailyOutgoingMinor: 500000, minKycTierToSend: 1 as const },
  freezeReason: null, appealPath: null, createdAt: NOW, updatedAt: NOW,
};
// pg returns bigint as string, timestamptz as Date.
const walletRow = {
  id: "wal_1", tenant_id: "ten_1", owner_account_id: "acc_1", currency: "BDT",
  status: "active", kyc_tier: 2, provider_ref: "prov_1",
  per_transaction_minor: "100000", daily_outgoing_minor: "500000",
  min_kyc_tier_to_send: 1, freeze_reason: null, appeal_path: null,
  created_at: new Date(NOW), updated_at: new Date(NOW),
};
const tx = {
  id: "wtx_1", tenantId: "ten_1", kind: "topup" as const,
  idempotencyKey: "key-topup-1", payloadHash: "hash1",
  entries: [
    { id: "wle_1", transactionId: "wtx_1", tenantId: "ten_1",
      account: "system:external:BDT", direction: "debit" as const,
      amountMinor: 5000, currency: "BDT", createdAt: NOW },
    { id: "wle_2", transactionId: "wtx_1", tenantId: "ten_1",
      account: "wallet:wal_1:available", direction: "credit" as const,
      amountMinor: 5000, currency: "BDT", createdAt: NOW },
  ],
  externalRef: "ext_1", reason: "topup.confirmed", reversesTransactionId: null,
  metadata: { topupId: "top_1" }, createdAt: NOW,
};
const txRow = {
  id: "wtx_1", tenant_id: "ten_1", kind: "topup", idempotency_key: "key-topup-1",
  payload_hash: "hash1", external_ref: "ext_1", metadata: { topupId: "top_1" },
  reason: "topup.confirmed", reverses_transaction_id: null,
  created_at: NOW, idempotency_principal: "resource:topup:top_1",
  idempotency_operation: "topup.confirm",
};
const entryRows = tx.entries.map((e) => ({
  id: e.id, transaction_id: e.transactionId, tenant_id: e.tenantId,
  account: e.account, direction: e.direction, amount_minor: String(e.amountMinor),
  currency: e.currency, created_at: NOW,
}));
const topup = {
  id: "top_1", tenantId: "ten_1", walletId: "wal_1", amountMinor: 5000,
  currency: "BDT", status: "confirmed" as const,
  providerConfirmationRef: "conf_1", ledgerTransactionId: "wtx_1",
  createdAt: NOW, updatedAt: NOW,
};
const topupRow = {
  id: "top_1", tenant_id: "ten_1", wallet_id: "wal_1", amount_minor: "5000",
  currency: "BDT", status: "confirmed", provider_confirmation_ref: "conf_1",
  ledger_transaction_id: "wtx_1", created_at: NOW, updated_at: NOW,
};
const escrow = {
  id: "esc_1", tenantId: "ten_1", buyerWalletId: "wal_1", sellerWalletId: "wal_2",
  amountMinor: 3000, currency: "BDT", status: "held" as const,
  reference: "order_1", createdAt: NOW, updatedAt: NOW,
};
const escrowRow = {
  id: "esc_1", tenant_id: "ten_1", buyer_wallet_id: "wal_1", seller_wallet_id: "wal_2",
  amount_minor: "3000", currency: "BDT", status: "held", reference: "order_1",
  created_at: NOW, updated_at: NOW,
};
const payout = {
  id: "pay_1", tenantId: "ten_1", walletId: "wal_1", amountMinor: 2000,
  currency: "BDT", status: "requested" as const, destinationRef: "bank:****1234",
  providerRef: null, failureReason: null, createdAt: NOW, updatedAt: NOW,
};
const payoutRow = {
  id: "pay_1", tenant_id: "ten_1", wallet_id: "wal_1", amount_minor: "2000",
  currency: "BDT", status: "requested", destination_ref: "bank:****1234",
  provider_ref: null, failure_reason: null, created_at: NOW, updated_at: NOW,
};

test("constructor refuses a missing packages/db adapter", () => {
  assert.throws(() => new PostgresWalletStore(null as any), TypeError);
  assert.throws(() => new PostgresWalletStore({} as any), TypeError);
});

test("wallet insert/find run inside withTenant; bigint strings become exact numbers", async () => {
  const { store, calls } = fakeStore([
    { match: "INSERT INTO wallet_accounts", rows: [walletRow] },
    { match: "FROM wallet_accounts WHERE tenant_id = $1 AND id = $2", rows: [walletRow] },
    { match: "FROM wallet_accounts WHERE tenant_id = $1", rows: [walletRow] },
  ]);
  assert.deepEqual(await store.insertWallet(wallet as any), wallet);
  assert.deepEqual(await store.findWallet("ten_1", "wal_1"), wallet);
  assert.deepEqual(await store.listWallets("ten_1"), [wallet]);
  const setConfigs = calls.filter((c) => c.sql.includes("set_config"));
  assert.equal(setConfigs.length, 3);
  assert.ok(setConfigs.every((c) => c.params[0] === "ten_1"));
  // Every tenant statement also filters tenant_id in SQL (not RLS alone).
  for (const c of calls.filter((x) => x.sql.includes("wallet_accounts") &&
      !x.sql.includes("INSERT"))) {
    assert.match(c.sql, /tenant_id = \$1/);
  }
});

test("ledger append is one tenant transaction: tx row + every entry", async () => {
  const { store, calls, queue } = fakeStore([
    { match: "INSERT INTO wallet_ledger_transactions" },
    { match: "INSERT INTO wallet_ledger_entries" },
    { match: "INSERT INTO wallet_ledger_entries" },
  ]);
  const saved = await store.insertLedgerTransaction(tx as any,
    { principal: "resource:topup:top_1", operation: "topup.confirm" });
  assert.deepEqual(saved, tx);
  assert.equal(queue.length, 0);
  assert.equal(calls[0].sql, "BEGIN");
  assert.equal(calls.at(-1)?.sql, "COMMIT");
  const insert = calls.find((c) => c.sql.includes("wallet_ledger_transactions"));
  assert.equal(insert?.params[7], "topup.confirmed"); // reason (0005)
  assert.equal(insert?.params[8], null); // reverses_transaction_id
  assert.equal(insert?.params[10], "resource:topup:top_1");
  assert.equal(insert?.params[11], "topup.confirm");
  // Append-only: no UPDATE/DELETE against the ledger, ever.
  assert.ok(!calls.some((c) => /UPDATE wallet_ledger|DELETE FROM wallet_ledger/.test(c.sql)));
});

test("topup/escrow/payout inserts carry the caller's key; updates are tenant-pinned", async () => {
  const { store, calls, queue } = fakeStore([
    { match: "INSERT INTO wallet_topups", rows: [topupRow] },
    { match: "UPDATE wallet_topups", rows: [{ id: "top_1" }] },
    { match: "INSERT INTO wallet_escrow_holds", rows: [escrowRow] },
    { match: "UPDATE wallet_escrow_holds", rows: [] },
    { match: "INSERT INTO wallet_payouts", rows: [payoutRow] },
    { match: "UPDATE wallet_payouts", rows: [{ id: "pay_1" }] },
    { match: "UPDATE wallet_accounts", rows: [{ id: "wal_1" }] },
  ]);
  assert.deepEqual(await store.insertTopup(topup as any, "key-topup-1"), topup);
  assert.equal(await store.updateTopup(topup as any), true);
  assert.deepEqual(await store.insertEscrow(escrow as any, "key-escrow-1"), escrow);
  // No row matched (wrong tenant/id): false, not a silent success.
  assert.equal(await store.updateEscrow(escrow as any), false);
  assert.deepEqual(await store.insertPayout(payout as any, "key-payout-1"), payout);
  assert.equal(await store.updatePayout(payout as any), true);
  assert.equal(await store.updateWallet(wallet as any), true);
  assert.equal(queue.length, 0);
  const topupInsert = calls.find((c) => c.sql.includes("INSERT INTO wallet_topups"));
  assert.ok(topupInsert?.params.includes("key-topup-1"));
  for (const c of calls.filter((x) => x.sql.startsWith("UPDATE"))) {
    assert.match(c.sql, /tenant_id = \$2/);
  }
});

test("DB backstops map to wallet errors (idem scope, operation key, one-live)", async () => {
  const { store } = fakeStore([
    { match: "INSERT INTO wallet_ledger_transactions",
      error: pgError("23505", "wallet_ledger_transactions_idem_scope") },
    { match: "INSERT INTO wallet_idempotency_keys",
      error: pgError("23505", "wallet_idempotency_keys_pkey") },
    { match: "INSERT INTO wallet_accounts",
      error: pgError("23505", "wallet_accounts_one_live") },
    { match: "INSERT INTO wallet_topups",
      error: pgError("23505", "wallet_topups_idem_scope") },
  ]);
  await assert.rejects(
    store.insertLedgerTransaction(tx as any,
      { principal: "account:acc_1", operation: "topup.confirm" }),
    (err: any) => err.code === "IDEMPOTENCY_CONFLICT");
  await assert.rejects(
    store.insertOperationKey({ tenantId: "ten_1", principal: "account:acc_1",
      operation: "payout.request", idempotencyKey: "k1", payloadHash: "h", recordId: "pay_1" }),
    (err: any) => err.code === "IDEMPOTENCY_CONFLICT");
  await assert.rejects(store.insertWallet(wallet as any),
    (err: any) => err.code === "VALIDATION_FAILED");
  await assert.rejects(store.insertTopup(topup as any, "key-topup-1"),
    (err: any) => err.code === "IDEMPOTENCY_CONFLICT");
});

test("hydrate rebuilds the store + SEC-17 indexes; service sees the balance", async () => {
  const { store, queue } = fakeStore([
    { match: "FROM wallet_accounts", rows: [walletRow] },
    { match: "FROM wallet_ledger_transactions", rows: [txRow] },
    { match: "FROM wallet_ledger_entries", rows: entryRows },
    { match: "FROM wallet_topups", rows: [topupRow] },
    { match: "FROM wallet_escrow_holds", rows: [escrowRow] },
    { match: "FROM wallet_payouts", rows: [payoutRow] },
    { match: "FROM wallet_payout_destinations", rows: [{
      id: "dst_1", tenant_id: "ten_1", owner_account_id: "acc_1",
      destination_ref: "bank:****1234", label: "Main", last4: "1234",
      status: "verified", verification_ref: "name-match-1",
      rejection_reason: null, verified_by: "ops_1",
      created_at: NOW, updated_at: NOW,
    }] },
    { match: "FROM wallet_idempotency_keys", rows: [{
      tenant_id: "ten_1", principal: "account:acc_1", operation: "payout.request",
      idempotency_key: "key-payout-1", payload_hash: "hash-payout", record_id: "pay_1",
    }] },
  ]);
  const hydrated = await store.hydrate("ten_1");
  assert.equal(queue.length, 0);
  assert.deepEqual(hydrated.wallets.get("wal_1"), wallet);
  assert.deepEqual(hydrated.transactions, [tx]);
  assert.deepEqual(hydrated.topups.get("top_1"), topup);
  assert.deepEqual(hydrated.escrows.get("esc_1"), escrow);
  assert.deepEqual(hydrated.payouts.get("pay_1"), payout);
  assert.equal(hydrated.payoutDestinations.get("dst_1")?.status, "verified");
  assert.equal(
    hydrated.idempotencyIndex.get(
      walletScopeKey("ten_1", "resource:topup:top_1", "topup.confirm", "key-topup-1")),
    "wtx_1");
  assert.deepEqual(
    hydrated.operationIndex.get(
      walletScopeKey("ten_1", "account:acc_1", "payout.request", "key-payout-1")),
    { payloadHash: "hash-payout", recordId: "pay_1" });
  // The real service reads the hydrated store: balance is derived, exact.
  const service = new WalletService({ provider: null }, hydrated);
  const actor = { accountId: "acc_1", tenantId: "ten_1",
    permissions: ["wallet:read"], requestId: "req_1" };
  const balance = await service.getBalance(actor as any, "wal_1");
  assert.equal(balance.availableMinor, 5000);
  assert.equal(balance.currency, "BDT");
});

test("unsafe bigint is refused, never rounded", async () => {
  const { store } = fakeStore([
    { match: "FROM wallet_accounts",
      rows: [{ ...walletRow, per_transaction_minor: "9007199254740993" }] },
  ]);
  await assert.rejects(store.listWallets("ten_1"), /not a safe integer/);
});

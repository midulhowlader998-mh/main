/**
 * Steps 91-95 — wallet ledger (ওয়ালেট খতিয়ান): double-entry balance,
 * immutability, reversal-as-correction, reason/link history (bn/en),
 * edge cases and security attempts. The provider is a TEST DOUBLE
 * only; with provider: null no money ever appears.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { WalletError } from "../errors.ts";
import { assertBalancedLegs } from "../ledger.ts";
import { PostgresWalletStore } from "../postgres-store.ts";
import { createWalletRouter, walletLedgerRoutes, walletRoutes } from "../routes.ts";
import { WALLET_PERMISSIONS, WalletService } from "../service.ts";
import { InMemoryWalletStore } from "../store.ts";
import type { ActorContext, LicensedProviderPort } from "../types.ts";

const TENANT = "tenant-ledger";
const actor = (id: string, permissions: string[], tenantId = TENANT): ActorContext =>
  ({ accountId: id, tenantId, permissions, requestId: "req-ledger" });
const user = (id: string, tenantId = TENANT) =>
  actor(id, [WALLET_PERMISSIONS.read, WALLET_PERMISSIONS.write], tenantId);
const ops = actor("ops-1", [WALLET_PERMISSIONS.ops]);
const ops2 = actor("ops-2", [WALLET_PERMISSIONS.ops]);
const callback = actor("cb", [WALLET_PERMISSIONS.providerCallback]);

class TestProvider implements LicensedProviderPort {
  readonly providerId = "test-double-only";
  private seq = 0;
  async openAccount(input: { ownerAccountId: string }) {
    this.seq += 1;
    return { providerRef: `prov-${input.ownerAccountId}-${this.seq}`, kycTier: 2 as const };
  }
  async confirmTopup(input: { amountMinor: number; currency: string }) {
    return { confirmed: true, amountMinor: input.amountMinor, currency: input.currency };
  }
  async payout() { return { providerPayoutRef: "prov-payout" }; }
}

async function funded(service: WalletService, owner: string, amount: number, prefix: string) {
  const wallet = await service.openWallet(user(owner), { currency: "BDT" });
  const topup = await service.createTopup(user(owner), {
    walletId: wallet.id, amountMinor: amount, idempotencyKey: `${prefix}-topup-create`,
  });
  await service.confirmTopup(callback, {
    topupId: topup.id, confirmationRef: `${prefix}-conf`, idempotencyKey: `${prefix}-topup-confirm`,
  });
  return wallet.id;
}

async function expectCode(promise: Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(promise, (err: unknown) => {
    assert.ok(err instanceof WalletError, `expected WalletError, got ${String(err)}`);
    assert.equal(err.code, code);
    assert.ok(err.messageBn.length > 0);
    return true;
  });
}
function expectThrowCode(fn: () => unknown, code: string): void {
  assert.throws(fn, (err: unknown) => err instanceof WalletError && err.code === code);
}

test("91: legs must balance in one currency, integer minor units, no duplicate/malformed leg", () => {
  const ok = [
    { account: "system:external:BDT", direction: "debit" as const, amountMinor: 500, currency: "BDT" },
    { account: "wallet:wal_1:available", direction: "credit" as const, amountMinor: 500, currency: "BDT" },
  ];
  assert.equal(assertBalancedLegs(ok), "BDT");
  expectThrowCode(() => assertBalancedLegs([ok[0] as never]), "LEDGER_UNBALANCED");
  expectThrowCode(() => assertBalancedLegs([ok[0]!, { ...ok[1]!, amountMinor: 499 }]), "LEDGER_UNBALANCED");
  expectThrowCode(() => assertBalancedLegs([ok[0]!, { ...ok[1]!, currency: "USD" }]), "CURRENCY_MISMATCH");
  for (const amountMinor of [0, -5, 1.5, Number.MAX_SAFE_INTEGER + 1, Number.NaN]) {
    expectThrowCode(() => assertBalancedLegs([{ ...ok[0]!, amountMinor }, ok[1]!]), "INVALID_AMOUNT");
  }
  expectThrowCode(() => assertBalancedLegs([ok[0]!, { ...ok[1]!, currency: "bdt" }]), "INVALID_CURRENCY");
  expectThrowCode(() => assertBalancedLegs([...ok, { ...ok[1]!, amountMinor: 1 },
    { account: "system:fees:BDT", direction: "debit" as const, amountMinor: 1, currency: "BDT" }]),
    "LEDGER_UNBALANCED"); // duplicate leg
  expectThrowCode(() => assertBalancedLegs([
    { account: "wallet:wal_1:points", direction: "credit" as const, amountMinor: 5, currency: "BDT" },
    { account: "system:points_issuance", direction: "debit" as const, amountMinor: 5, currency: "BDT" },
  ]), "CURRENCY_MISMATCH"); // points bucket never carries money
  expectThrowCode(() => assertBalancedLegs([
    { account: "evil:account", direction: "debit" as const, amountMinor: 5, currency: "BDT" },
    ok[1]!,
  ]), "LEDGER_UNBALANCED");
  // Sum overflow beyond exact integers is refused, never rounded.
  expectThrowCode(() => assertBalancedLegs([
    { account: "system:a:BDT", direction: "debit" as const, amountMinor: Number.MAX_SAFE_INTEGER, currency: "BDT" },
    { account: "system:b:BDT", direction: "debit" as const, amountMinor: 1, currency: "BDT" },
    { account: "wallet:wal_1:available", direction: "credit" as const, amountMinor: Number.MAX_SAFE_INTEGER, currency: "BDT" },
    { account: "wallet:wal_1:held", direction: "credit" as const, amountMinor: 1, currency: "BDT" },
  ]), "INVALID_AMOUNT");
});

test("92: reversal exactly inverts, original untouched, balances restored, links both ways", async () => {
  const store = new InMemoryWalletStore();
  const service = new WalletService({ provider: new TestProvider() }, store);
  const a = await funded(service, "a", 10000, "rev-a");
  const b = (await service.openWallet(user("b"), { currency: "BDT" })).id;
  const tx = await service.transfer(user("a"), {
    fromWalletId: a, toWalletId: b, amountMinor: 3000, idempotencyKey: "rev-transfer-1",
  });
  const originalSnapshot = JSON.stringify(store.transactions.find((t) => t.id === tx.id));
  assert.equal((await service.getBalance(user("b"), b)).availableMinor, 3000);

  const reversal = await service.reverseTransaction(ops, {
    transactionId: tx.id, reason: "ভুল প্রাপক — wrong recipient", idempotencyKey: "rev-correct-1",
  });
  assert.equal(reversal.kind, "reversal");
  assert.equal(reversal.reversesTransactionId, tx.id);
  assert.equal(reversal.reason, "ভুল প্রাপক — wrong recipient");
  const debit = reversal.entries.reduce((n, e) => n + (e.direction === "debit" ? e.amountMinor : 0), 0);
  const credit = reversal.entries.reduce((n, e) => n + (e.direction === "credit" ? e.amountMinor : 0), 0);
  assert.equal(debit, 3000);
  assert.equal(credit, 3000);
  assert.equal((await service.getBalance(user("a"), a)).availableMinor, 10000);
  assert.equal((await service.getBalance(user("b"), b)).availableMinor, 0);
  // Original row byte-identical: correction never edits history.
  assert.equal(JSON.stringify(store.transactions.find((t) => t.id === tx.id)), originalSnapshot);

  const historyB = await service.getLedgerHistory(user("b"), b);
  assert.equal(historyB.items.length, 2);
  assert.equal(historyB.items[0]?.reversedByTransactionId, reversal.id);
  assert.equal(historyB.items[1]?.reversesTransactionId, tx.id);
  assert.equal(historyB.items[1]?.kindLabel.bn, "সংশোধনী (উল্টো নথি)");
  assert.equal(historyB.items[1]?.runningBalanceMinor, 0);

  const integrity = await service.verifyLedgerIntegrity(ops);
  assert.deepEqual(
    { transactions: integrity.transactions, reversals: integrity.reversals },
    { transactions: 3, reversals: 1 },
  );
});

test("94/95: reversal is ops-only, once-only, idempotent, never of a reversal, tenant-scoped", async () => {
  const store = new InMemoryWalletStore();
  const service = new WalletService({ provider: new TestProvider() }, store);
  const a = await funded(service, "a", 5000, "once-a");
  const b = (await service.openWallet(user("b"), { currency: "BDT" })).id;
  const tx = await service.transfer(user("a"), {
    fromWalletId: a, toWalletId: b, amountMinor: 2000, idempotencyKey: "once-transfer-1",
  });
  await expectCode(service.reverseTransaction(user("a"), {
    transactionId: tx.id, reason: "mine please", idempotencyKey: "once-rev-user",
  }), "FORBIDDEN");
  await expectCode(service.reverseTransaction(actor("ops-x", [WALLET_PERMISSIONS.ops], "other-tenant"), {
    transactionId: tx.id, reason: "cross tenant", idempotencyKey: "once-rev-xt",
  }), "LEDGER_TX_NOT_FOUND");
  await expectCode(service.reverseTransaction(ops, {
    transactionId: "wtx_missing", reason: "not there", idempotencyKey: "once-rev-missing",
  }), "LEDGER_TX_NOT_FOUND");
  await expectCode(service.reverseTransaction(ops, {
    transactionId: tx.id, reason: "  ", idempotencyKey: "once-rev-noreason",
  }), "VALIDATION_FAILED");
  await expectCode(service.reverseTransaction(ops, {
    transactionId: tx.id, reason: "valid reason", idempotencyKey: "short",
  }), "IDEMPOTENCY_KEY_REQUIRED");
  assert.equal(store.transactions.length, 2); // nothing written by failures

  const first = await service.reverseTransaction(ops, {
    transactionId: tx.id, reason: "duplicate charge", idempotencyKey: "once-rev-1",
  });
  // Replay by a different operator with same key+reason returns the same row.
  const replay = await service.reverseTransaction(ops2, {
    transactionId: tx.id, reason: "duplicate charge", idempotencyKey: "once-rev-1",
  });
  assert.equal(replay.id, first.id);
  await expectCode(service.reverseTransaction(ops, {
    transactionId: tx.id, reason: "different reason", idempotencyKey: "once-rev-1",
  }), "IDEMPOTENCY_CONFLICT");
  await expectCode(service.reverseTransaction(ops, {
    transactionId: tx.id, reason: "second correction", idempotencyKey: "once-rev-2",
  }), "LEDGER_REVERSAL_NOT_ALLOWED");
  await expectCode(service.reverseTransaction(ops, {
    transactionId: first.id, reason: "undo the undo", idempotencyKey: "once-rev-3",
  }), "LEDGER_REVERSAL_NOT_ALLOWED");
  assert.equal(store.transactions.filter((t) => t.kind === "reversal").length, 1);
  assert.equal((await service.getBalance(user("a"), a)).availableMinor, 5000);
});

test("94: concurrent reversals post exactly one; spent money blocks reversal honestly", async () => {
  const store = new InMemoryWalletStore();
  const service = new WalletService({ provider: new TestProvider() }, store);
  const a = await funded(service, "a", 9000, "race-a");
  const b = (await service.openWallet(user("b"), { currency: "BDT" })).id;
  const c = (await service.openWallet(user("c"), { currency: "BDT" })).id;
  const tx = await service.transfer(user("a"), {
    fromWalletId: a, toWalletId: b, amountMinor: 4000, idempotencyKey: "race-transfer-1",
  });
  const results = await Promise.allSettled([
    service.reverseTransaction(ops, { transactionId: tx.id, reason: "race one", idempotencyKey: "race-rev-1" }),
    service.reverseTransaction(ops2, { transactionId: tx.id, reason: "race two", idempotencyKey: "race-rev-2" }),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.filter((r) => r.status === "rejected").length, 1);
  assert.equal(store.transactions.filter((t) => t.kind === "reversal").length, 1);

  // B receives again, spends it onward; reversing the inbound transfer
  // would drive B negative, so it is refused and nothing is written.
  const tx2 = await service.transfer(user("a"), {
    fromWalletId: a, toWalletId: b, amountMinor: 4000, idempotencyKey: "race-transfer-2",
  });
  await service.transfer(user("b"), {
    fromWalletId: b, toWalletId: c, amountMinor: 4000, idempotencyKey: "race-transfer-3",
  });
  const before = store.transactions.length;
  await expectCode(service.reverseTransaction(ops, {
    transactionId: tx2.id, reason: "too late", idempotencyKey: "race-rev-late",
  }), "INSUFFICIENT_FUNDS");
  assert.equal(store.transactions.length, before);
  assert.equal((await service.getBalance(user("b"), b)).availableMinor, 0);
});

test("93: history carries bn/en labels, reason, reference, running balance; leaks nothing extra", async () => {
  const service = new WalletService({ provider: new TestProvider() });
  const a = await funded(service, "a", 10000, "hist-a");
  const b = (await service.openWallet(user("b"), { currency: "BDT" })).id;
  await service.createEscrow(user("a"), {
    buyerWalletId: a, sellerWalletId: b, amountMinor: 2500,
    reference: "order-42", idempotencyKey: "hist-escrow-1",
  });
  const history = await service.getLedgerHistory(user("a"), a);
  assert.equal(history.items.length, 3); // topup credit, escrow available debit, held credit
  const [topupRow, holdDebit, holdCredit] = history.items;
  assert.equal(topupRow?.kindLabel.bn, "অর্থ যোগ");
  assert.equal(topupRow?.kindLabel.en, "Top-up");
  assert.equal(topupRow?.reason, "topup.confirmed");
  assert.equal(topupRow?.runningBalanceMinor, 10000);
  assert.equal(holdDebit?.bucket, "available");
  assert.equal(holdDebit?.signedAmountMinor, -2500);
  assert.equal(holdDebit?.runningBalanceMinor, 7500);
  assert.equal(holdDebit?.reference, "order-42");
  assert.equal(holdCredit?.bucket, "held");
  assert.equal(holdCredit?.runningBalanceMinor, 2500);
  const serialized = JSON.stringify(history);
  for (const secret of ["payloadHash", "idempotencyKey", "externalRef", "hist-a-conf", b]) {
    assert.ok(!serialized.includes(secret), `history must not leak ${secret}`);
  }
  // Empty history is honest; other owner / other tenant see nothing.
  const empty = (await service.openWallet(user("z"), { currency: "BDT" })).id;
  assert.deepEqual((await service.getLedgerHistory(user("z"), empty)).items, []);
  await expectCode(service.getLedgerHistory(user("b"), a), "WALLET_NOT_FOUND");
  await expectCode(service.getLedgerHistory(user("a", "other-tenant"), a), "WALLET_NOT_FOUND");
  // Strict pagination (probe: NaN limit looped, "1abc" cursor parsed).
  for (const page of [{ limit: Number.NaN }, { limit: 0 }, { limit: 101 }, { limit: 1.5 },
    { cursor: "1abc" }, { cursor: "-1" }, { cursor: "99999999999999999999" }]) {
    await expectCode(service.getLedgerHistory(user("a"), a, page), "VALIDATION_FAILED");
    await expectCode(service.getStatement(user("a"), a, page), "VALIDATION_FAILED");
  }
  const page1 = await service.getLedgerHistory(user("a"), a, { limit: 2 });
  assert.equal(page1.items.length, 2);
  assert.equal(page1.nextCursor, "2");
  const page2 = await service.getLedgerHistory(user("a"), a, { limit: 2, cursor: page1.nextCursor ?? "" });
  assert.equal(page2.items.length, 1);
  assert.equal(page2.nextCursor, null);
});

test("95: returned rows are copies/frozen — mutating them cannot rewrite history or balances", async () => {
  const service = new WalletService({ provider: new TestProvider() });
  const a = await funded(service, "a", 7000, "imm-a");
  const b = (await service.openWallet(user("b"), { currency: "BDT" })).id;
  const tx = await service.transfer(user("a"), {
    fromWalletId: a, toWalletId: b, amountMinor: 3000, idempotencyKey: "imm-transfer-1",
  });
  assert.ok(Object.isFrozen(tx));
  assert.ok(Object.isFrozen(tx.entries));
  assert.throws(() => { (tx.entries[0] as { amountMinor: number }).amountMinor = 1; }, TypeError);
  const statement = await service.getStatement(user("b"), b);
  (statement.items[0] as { amountMinor: number }).amountMinor = 999999;
  const history = await service.getLedgerHistory(user("b"), b);
  (history.items[0] as { amountMinor: number }).amountMinor = 999999;
  assert.equal((await service.getBalance(user("b"), b)).availableMinor, 3000);
  const integrity = await service.verifyLedgerIntegrity(ops);
  assert.equal(integrity.transactions, 2);
  assert.equal(integrity.entries, 4);
});

test("95: integrity check catches tampered rows (unbalanced, negative run, bad reversal link)", async () => {
  const mk = () => {
    const store = new InMemoryWalletStore();
    return { store, service: new WalletService({ provider: new TestProvider() }, store) };
  };
  { // unbalanced injected row
    const { store, service } = mk();
    const a = await funded(service, "a", 1000, "tam-a");
    store.transactions.push({
      id: "wtx_fake", tenantId: TENANT, kind: "transfer", idempotencyKey: "fake-key-1",
      payloadHash: "x", externalRef: null, reason: "fake", reversesTransactionId: null,
      metadata: {}, createdAt: new Date().toISOString(),
      entries: [
        { id: "wle_f1", transactionId: "wtx_fake", tenantId: TENANT, account: `wallet:${a}:available`, direction: "credit", amountMinor: 500, currency: "BDT", createdAt: new Date().toISOString() },
        { id: "wle_f2", transactionId: "wtx_fake", tenantId: TENANT, account: "system:external:BDT", direction: "debit", amountMinor: 499, currency: "BDT", createdAt: new Date().toISOString() },
      ],
    });
    await expectCode(service.verifyLedgerIntegrity(ops), "LEDGER_UNBALANCED");
  }
  { // balanced but drives the wallet negative mid-history
    const { store, service } = mk();
    const a = await funded(service, "a", 1000, "tam-b");
    store.transactions.push({
      id: "wtx_fake2", tenantId: TENANT, kind: "transfer", idempotencyKey: "fake-key-2",
      payloadHash: "x", externalRef: null, reason: "fake", reversesTransactionId: null,
      metadata: {}, createdAt: new Date().toISOString(),
      entries: [
        { id: "wle_f3", transactionId: "wtx_fake2", tenantId: TENANT, account: `wallet:${a}:available`, direction: "debit", amountMinor: 1500, currency: "BDT", createdAt: new Date().toISOString() },
        { id: "wle_f4", transactionId: "wtx_fake2", tenantId: TENANT, account: "system:external:BDT", direction: "credit", amountMinor: 1500, currency: "BDT", createdAt: new Date().toISOString() },
      ],
    });
    await expectCode(service.verifyLedgerIntegrity(ops), "BALANCE_MISMATCH");
  }
  { // reversal naming a missing original
    const { store, service } = mk();
    const a = await funded(service, "a", 1000, "tam-c");
    store.transactions.push({
      id: "wtx_fake3", tenantId: TENANT, kind: "reversal", idempotencyKey: "fake-key-3",
      payloadHash: "x", externalRef: null, reason: "fake correction", reversesTransactionId: "wtx_ghost",
      metadata: {}, createdAt: new Date().toISOString(),
      entries: [
        { id: "wle_f5", transactionId: "wtx_fake3", tenantId: TENANT, account: `wallet:${a}:available`, direction: "debit", amountMinor: 100, currency: "BDT", createdAt: new Date().toISOString() },
        { id: "wle_f6", transactionId: "wtx_fake3", tenantId: TENANT, account: "system:external:BDT", direction: "credit", amountMinor: 100, currency: "BDT", createdAt: new Date().toISOString() },
      ],
    });
    await expectCode(service.verifyLedgerIntegrity(ops), "BALANCE_MISMATCH");
  }
  await expectCode(new WalletService({ provider: null }).verifyLedgerIntegrity(user("a")), "FORBIDDEN");
});

test("92/93: routes — history is read-scoped, reversal is ops-only, actor never from body", async () => {
  // Ledger routes live outside walletRoutes so shared fail-closed
  // wiring keeps starting until the Coordinator maps their gates.
  assert.equal(walletLedgerRoutes.length, 2);
  assert.ok(!walletRoutes.some((r) => r.pattern.includes("ledger")));
  const service = new WalletService({ provider: new TestProvider() });
  const router = createWalletRouter(service);
  const a = await funded(service, "a", 6000, "route-a");
  const b = (await service.openWallet(user("b"), { currency: "BDT" })).id;
  const tx = await service.transfer(user("a"), {
    fromWalletId: a, toWalletId: b, amountMinor: 1500, idempotencyKey: "route-transfer-1",
  });
  const hist = await router({
    method: "GET", path: "/api/v1/wallet/ledger-history", actor: user("b"),
    query: { walletId: b },
  });
  assert.equal(hist.status, 200);
  const items = (hist.body["data"] as { items: unknown[] }).items;
  assert.equal(items.length, 1);
  const denied = await router({
    method: "POST", path: `/api/v1/wallet/ledger/${tx.id}/reverse`, actor: user("a"),
    body: { reason: "give it back", actor: { accountId: "ops-1" } },
    headers: { "idempotency-key": "route-rev-user" },
  });
  assert.equal(denied.status, 403);
  const reversed = await router({
    method: "POST", path: `/api/v1/wallet/ledger/${tx.id}/reverse`, actor: ops,
    body: { reason: "ops correction" }, headers: { "idempotency-key": "route-rev-ops" },
  });
  assert.equal(reversed.status, 201);
  assert.equal((await service.getBalance(user("b"), b)).availableMinor, 0);
  const badPage = await router({
    method: "GET", path: "/api/v1/wallet/ledger-history", actor: user("b"),
    query: { walletId: b, limit: "abc" },
  });
  assert.equal(badPage.status, 400);
});

test("92: no licensed provider — no fake money, honest empty history, nothing to reverse", async () => {
  const service = new WalletService({ provider: null });
  const wallet = await service.openWallet(user("a"), { currency: "BDT" });
  assert.equal(wallet.status, "pending_provider");
  assert.deepEqual((await service.getLedgerHistory(user("a"), wallet.id)).items, []);
  assert.equal((await service.getBalance(user("a"), wallet.id)).availableMinor, 0);
  await expectCode(service.reverseTransaction(ops, {
    transactionId: "wtx_anything", reason: "nothing exists", idempotencyKey: "np-rev-1",
  }), "LEDGER_TX_NOT_FOUND");
});

test("95: PostgreSQL adapter refuses unbalanced/mislinked rows before any SQL", async () => {
  let queries = 0;
  const store = new PostgresWalletStore({
    query: async () => { queries += 1; return { rows: [], rowCount: 0 }; },
    transaction: async (fn) => fn({ query: async () => { queries += 1; return { rows: [], rowCount: 0 }; },
      transaction: async (f) => f(null as never) }),
  });
  const base = {
    id: "wtx_pg", tenantId: TENANT, kind: "topup" as const, idempotencyKey: "pg-key-1",
    payloadHash: "h", externalRef: null, reason: "topup.confirmed", reversesTransactionId: null,
    metadata: {}, createdAt: new Date().toISOString(),
  };
  await expectCode(store.insertLedgerTransaction({
    ...base,
    entries: [
      { id: "e1", transactionId: "wtx_pg", tenantId: TENANT, account: "system:external:BDT", direction: "debit", amountMinor: 500, currency: "BDT", createdAt: base.createdAt },
      { id: "e2", transactionId: "wtx_pg", tenantId: TENANT, account: "wallet:wal_1:available", direction: "credit", amountMinor: 400, currency: "BDT", createdAt: base.createdAt },
    ],
  }, { principal: "resource:topup:t1", operation: "topup.confirm" }), "LEDGER_UNBALANCED");
  await expectCode(store.insertLedgerTransaction({
    ...base, kind: "reversal" as const, reversesTransactionId: null,
    entries: [
      { id: "e1", transactionId: "wtx_pg", tenantId: TENANT, account: "system:external:BDT", direction: "credit", amountMinor: 500, currency: "BDT", createdAt: base.createdAt },
      { id: "e2", transactionId: "wtx_pg", tenantId: TENANT, account: "wallet:wal_1:available", direction: "debit", amountMinor: 500, currency: "BDT", createdAt: base.createdAt },
    ],
  }, { principal: "resource:ledger:wtx_x", operation: "ledger.reverse" }), "LEDGER_REVERSAL_NOT_ALLOWED");
  assert.equal(queries, 0);
});

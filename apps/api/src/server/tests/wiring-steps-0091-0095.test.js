/**
 * Steps 91-95 wallet ledger wiring: session actor is truth,
 * history is owner self-service, reversal is platform-ops only,
 * cross-tenant/other-owner answers 404, a second reversal is
 * refused while an idempotent replay returns the same row.
 * Real WalletService behind the handlers; the provider below is
 * a TEST DOUBLE only (host-injected, never a real provider) and
 * the no-provider case proves no money is fabricated. Mounting
 * in money-wiring/wiring, OpenAPI and live PostgreSQL are the
 * coordinator's steps and are NOT claimed here.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { WalletService } from "../../modules/wallet/index.ts";
import {
  createWalletLedgerWiring, sanitizeWalletLedgerBody,
  walletLedgerWiringHttpError, WALLET_LEDGER_ROUTE_PERMISSIONS,
} from "../wiring-steps-0091-0095.js";

const TENANT = "tenant-ledger-wiring";
const HISTORY = "/api/v1/wallet/ledger-history";
const REVERSE = "/api/v1/wallet/ledger/:id/reverse";

// Host test double ONLY: lets the real ledger rules run; with
// provider: null (last test) no balance ever appears.
const testProvider = {
  providerId: "test-double-only",
  openAccount: async ({ ownerAccountId }) =>
    ({ providerRef: `prov-${ownerAccountId}`, kycTier: 2 }),
  confirmTopup: async ({ amountMinor, currency }) =>
    ({ confirmed: true, amountMinor, currency }),
  payout: async () => ({ providerPayoutRef: "prov-payout" }),
};

// RBAC stub shaped like money-wiring's rbac dep: dotted codes
// per scope, re-read per request. Members read/write their own
// wallet; only ops-1 holds the platform operate code.
const DOTTED = {
  tenant: {
    a: ["tenant.wallet.read", "tenant.wallet.write"],
    b: ["tenant.wallet.read", "tenant.wallet.write"],
    z: ["tenant.wallet.read", "tenant.wallet.write"],
  },
  platform: { "ops-1": ["platform.wallet.operate"] },
};
const rbac = {
  effectivePermissions: (accountId, { scope }) =>
    DOTTED[scope]?.[accountId] ?? [],
};
const svcActor = (id, permissions, tenantId = TENANT) =>
  ({ accountId: id, tenantId, permissions, requestId: "req-seed" });
const member = (id) => svcActor(id, ["wallet:read", "wallet:write"]);
const callback = svcActor("cb", ["wallet:provider-callback"]);

async function setup({ provider = testProvider } = {}) {
  const service = new WalletService({ provider });
  const wiring = createWalletLedgerWiring({ service, rbac });
  const route = (method, path) => {
    const found = wiring.routes.find(
      (r) => r.method === method && r.path === path);
    assert.ok(found, `route ${method} ${path} exists`);
    return found;
  };
  const call = (method, path, ctx) => route(method, path).handler(
    { params: {}, query: {}, body: {}, headers: {}, ...ctx });
  const history = (ctx, walletId, query = {}) =>
    call("GET", HISTORY, { ...ctx, query: { walletId, ...query } });
  const reverse = (ctx, txId, body = {}, headers = {}) =>
    call("POST", REVERSE, { ...ctx, params: { id: txId }, body, headers });
  const ctxA = { accountId: "a", tenantId: TENANT };
  const ctxB = { accountId: "b", tenantId: TENANT };
  const ctxOps = { accountId: "ops-1", tenantId: TENANT };
  return { service, wiring, route, call, history, reverse, ctxA, ctxB, ctxOps };
}

/** Fund a's wallet and transfer to b through the real service. */
async function fundedTransfer(service, amount = 3000) {
  const walletA = await service.openWallet(member("a"), { currency: "BDT" });
  const topup = await service.createTopup(member("a"), {
    walletId: walletA.id, amountMinor: 10000,
    idempotencyKey: "wire-topup-create",
  });
  await service.confirmTopup(callback, {
    topupId: topup.id, confirmationRef: "wire-conf",
    idempotencyKey: "wire-topup-confirm",
  });
  const walletB = await service.openWallet(member("b"), { currency: "BDT" });
  const tx = await service.transfer(member("a"), {
    fromWalletId: walletA.id, toWalletId: walletB.id,
    amountMinor: amount, idempotencyKey: "wire-transfer-1",
  });
  return { walletA: walletA.id, walletB: walletB.id, txId: tx.id };
}

test("route table: 2 unique routes, exact gates, boot guards", async () => {
  const { wiring, service } = await setup();
  assert.equal(wiring.routes.length, 2);
  assert.deepEqual(
    wiring.routes.map((r) => [r.method, r.path, r.permission]),
    [
      ["GET", HISTORY, "tenant.wallet.read"],
      ["POST", REVERSE, "platform.wallet.operate"],
    ]);
  assert.deepEqual({ ...WALLET_LEDGER_ROUTE_PERMISSIONS }, {
    [`GET ${HISTORY}`]: "tenant.wallet.read",
    [`POST ${REVERSE}`]: "platform.wallet.operate",
  });
  assert.ok(wiring.routes.every((r) => typeof r.handler === "function"));
  assert.equal(wiring.service, service);
  // Half-configured host fails at boot, never silently ungated.
  assert.throws(() => createWalletLedgerWiring(), TypeError);
  assert.throws(() => createWalletLedgerWiring({ service }), TypeError);
  assert.throws(() => createWalletLedgerWiring({ rbac }), TypeError);
  assert.throws(
    () => createWalletLedgerWiring({ service: {}, rbac }), TypeError);
  assert.throws(
    () => createWalletLedgerWiring({ service, rbac: {} }), TypeError);
});

test("anon and tenant-less sessions are refused before the module", async () => {
  const { service, history, reverse } = await setup();
  const { walletB, txId } = await fundedTransfer(service);
  for (const ctx of [{}, { tenantId: TENANT }]) {
    await assert.rejects(history(ctx, walletB),
      (err) => err.status === 401 && err.code === "UNAUTHENTICATED");
    await assert.rejects(
      reverse(ctx, txId, { reason: "anon attempt" },
        { "idempotency-key": "wire-rev-anon" }),
      (err) => err.status === 401 && err.code === "UNAUTHENTICATED");
  }
  // Logged in but no bound tenant context: 403, both routes.
  await assert.rejects(history({ accountId: "b" }, walletB),
    (err) => err.status === 403 && err.code === "TENANT_CONTEXT_REQUIRED");
  await assert.rejects(
    reverse({ accountId: "ops-1" }, txId, { reason: "no tenant" },
      { "idempotency-key": "wire-rev-notenant" }),
    (err) => err.status === 403 && err.code === "TENANT_CONTEXT_REQUIRED");
  assert.equal((await service.getBalance(member("b"), walletB)).availableMinor, 3000);
});

test("member reads own history; other's and cross-tenant 404", async () => {
  const { service, history, ctxA, ctxB } = await setup();
  const { walletA, walletB } = await fundedTransfer(service);
  const own = await history(ctxB, walletB);
  assert.equal(own.status, 200);
  assert.equal(own.body.items.length, 1);
  assert.equal(own.body.items[0].kindLabel.bn, "স্থানান্তর");
  assert.equal(own.body.items[0].runningBalanceMinor, 3000);
  assert.equal(own.body.nextCursor, null);
  const ownA = await history(ctxA, walletA);
  assert.equal(ownA.body.items.length, 2); // topup credit + transfer debit
  assert.equal(ownA.body.items[0].reason, "topup.confirmed");
  // No hash/key/provider-ref/counterparty leaks in the body.
  const json = JSON.stringify(ownA.body);
  for (const leak of ["payloadHash", "idempotencyKey", "externalRef",
    "wire-conf", walletB])
    assert.ok(!json.includes(leak), `no leak of ${leak}`);
  // Other member's wallet: same 404 as missing, spoofs ignored.
  await assert.rejects(
    history({ ...ctxB, query: {} }, walletA),
    (err) => err.status === 404 && err.code === "WALLET_NOT_FOUND");
  await assert.rejects(
    history({ accountId: "b", tenantId: "other-tenant" }, walletB),
    (err) => err.status === 404 && err.code === "WALLET_NOT_FOUND");
  await assert.rejects(history(ctxB, "wal_missing"),
    (err) => err.status === 404 && err.code === "WALLET_NOT_FOUND");
  // Strict pagination reaches the handler: bad limit is 400.
  await assert.rejects(history(ctxB, walletB, { limit: "abc" }),
    (err) => err.status === 400 && err.code === "VALIDATION_FAILED");
  await assert.rejects(history(ctxB, walletB, { cursor: "1abc" }),
    (err) => err.status === 400 && err.code === "VALIDATION_FAILED");
});

test("reversal is ops-only: member spoof 403, ops succeeds, double refused", async () => {
  const { service, history, reverse, ctxA, ctxB, ctxOps } = await setup();
  const { walletA, walletB, txId } = await fundedTransfer(service);
  // Owner/member reversal, even dressing as ops in the body: 403,
  // and nothing moves.
  await assert.rejects(
    reverse(ctxA, txId,
      { reason: "give it back", actor: { accountId: "ops-1" },
        accountId: "ops-1", tenantId: TENANT, role: "ops",
        permissions: ["platform.wallet.operate", "wallet:ops"] },
      { "idempotency-key": "wire-rev-member" }),
    (err) => err.status === 403 && err.code === "PERMISSION_DENIED" &&
      err.details.permission === "platform.wallet.operate");
  assert.equal((await service.getBalance(member("b"), walletB)).availableMinor, 3000);
  // Ops in another tenant: the transaction does not exist there.
  await assert.rejects(
    reverse({ accountId: "ops-1", tenantId: "other-tenant" }, txId,
      { reason: "cross tenant" }, { "idempotency-key": "wire-rev-xt" }),
    (err) => err.status === 404 && err.code === "LEDGER_TX_NOT_FOUND");
  // Ops reversal succeeds exactly once and restores balances.
  const done = await reverse(ctxOps, txId,
    { reason: "ভুল প্রাপক — wrong recipient" },
    { "idempotency-key": "wire-rev-ops-1" });
  assert.equal(done.status, 201);
  assert.equal(done.body.kind, "reversal");
  assert.equal(done.body.reversesTransactionId, txId);
  assert.equal(done.body.reason, "ভুল প্রাপক — wrong recipient");
  const debit = done.body.entries.reduce(
    (n, e) => n + (e.direction === "debit" ? e.amountMinor : 0), 0);
  const credit = done.body.entries.reduce(
    (n, e) => n + (e.direction === "credit" ? e.amountMinor : 0), 0);
  assert.equal(debit, 3000);
  assert.equal(credit, 3000);
  const json = JSON.stringify(done.body);
  for (const leak of ["payloadHash", "idempotencyKey", "wire-rev-ops-1",
    "externalRef"])
    assert.ok(!json.includes(leak), `no leak of ${leak}`);
  assert.equal((await service.getBalance(member("a"), walletA)).availableMinor, 10000);
  assert.equal((await service.getBalance(member("b"), walletB)).availableMinor, 0);
  // History shows the correction link both ways for the owner.
  const histB = await history(ctxB, walletB);
  assert.equal(histB.body.items.length, 2);
  assert.equal(histB.body.items[0].reversedByTransactionId, done.body.id);
  assert.equal(histB.body.items[1].reversesTransactionId, txId);
  assert.equal(histB.body.items[1].kindLabel.bn, "সংশোধনী (উল্টো নথি)");
  // Idempotent replay (same key + reason) returns the same row…
  const replay = await reverse(ctxOps, txId,
    { reason: "ভুল প্রাপক — wrong recipient" },
    { "idempotency-key": "wire-rev-ops-1" });
  assert.equal(replay.status, 201);
  assert.equal(replay.body.id, done.body.id);
  // …but a second correction under a new key is refused, as is
  // reversing the reversal itself. Balances stay restored.
  await assert.rejects(
    reverse(ctxOps, txId, { reason: "second correction" },
      { "idempotency-key": "wire-rev-ops-2" }),
    (err) => err.status === 409 &&
      err.code === "LEDGER_REVERSAL_NOT_ALLOWED");
  await assert.rejects(
    reverse(ctxOps, done.body.id, { reason: "undo the undo" },
      { "idempotency-key": "wire-rev-ops-3" }),
    (err) => err.status === 409 &&
      err.code === "LEDGER_REVERSAL_NOT_ALLOWED");
  assert.equal((await service.getBalance(member("a"), walletA)).availableMinor, 10000);
  assert.equal((await service.getBalance(member("b"), walletB)).availableMinor, 0);
});

test("no licensed provider: pending wallet, empty history, nothing to reverse", async () => {
  const { service, history, reverse, ctxOps } = await setup({ provider: null });
  const wallet = await service.openWallet(member("z"), { currency: "BDT" });
  assert.equal(wallet.status, "pending_provider");
  const ctxZ = { accountId: "z", tenantId: TENANT };
  const hist = await history(ctxZ, wallet.id);
  assert.equal(hist.status, 200);
  assert.deepEqual(hist.body.items, []);
  assert.equal((await service.getBalance(member("z"), wallet.id)).availableMinor, 0);
  await assert.rejects(
    reverse(ctxOps, "wtx_anything", { reason: "nothing exists" },
      { "idempotency-key": "wire-rev-none" }),
    (err) => err.status === 404 && err.code === "LEDGER_TX_NOT_FOUND");
});

test("helpers: sanitize + error translation units", () => {
  assert.deepEqual(
    sanitizeWalletLedgerBody({ id: "wtx_1", payloadHash: "h",
      idempotencyKey: "k", nested: [{ externalRef: "r", keep: 1 }] }),
    { id: "wtx_1", nested: [{ keep: 1 }] });
  const err = new Error("already reversed");
  err.code = "LEDGER_REVERSAL_NOT_ALLOWED";
  err.status = 409;
  err.messageBn = "এই লেনদেন আগেই সংশোধন করা হয়েছে।";
  err.details = { reason: "already_reversed",
    reversalTransactionId: "wtx_2", idempotencyKey: "must-not-leak" };
  const http = walletLedgerWiringHttpError(err);
  assert.equal(http.status, 409);
  assert.equal(http.code, "LEDGER_REVERSAL_NOT_ALLOWED");
  assert.deepEqual(http.details,
    { reason: "already_reversed", reversalTransactionId: "wtx_2" });
  assert.match(http.messageBn, /সংশোধন/);
  // Unknown errors pass through untouched (app layer collapses to 500).
  const boom = new Error("boom");
  assert.equal(walletLedgerWiringHttpError(boom), boom);
});

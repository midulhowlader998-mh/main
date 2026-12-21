/**
 * Steps 96-100 balance wiring: session actor is truth, own balance
 * recompute-verified through the REAL WalletService adapter, other
 * owner / other tenant / missing one indistinguishable 404, anon
 * 401, no-permission 403 before the ledger port, ops derivation
 * carries balance:ops AND wallet:ops (QA probe: balance:ops alone
 * 404s in the ledger), empty ledger honest zeros, snapshot alert
 * sink hook fires on tamper and ops refresh repairs. The provider
 * below is a TEST DOUBLE ONLY (same as wallet tests); mounting in
 * wiring/money-wiring, OpenAPI, PROGRESS and live PostgreSQL are
 * the coordinator's steps and are NOT claimed here.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { WalletService } from "../../modules/wallet/index.ts";
import { InMemoryBalanceSnapshotStore } from "../../modules/balance/index.ts";
import {
  createBalanceWiring, balanceColonPermissions,
  balanceWiringHttpError, BALANCE_ROUTE_PERMISSIONS,
} from "../wiring-steps-0096-0100.js";

class TestProvider {
  providerId = "test-double-only";
  seq = 0;
  async openAccount({ ownerAccountId }) {
    this.seq += 1;
    return { providerRef: `prov-${ownerAccountId}-${this.seq}`, kycTier: 2 };
  }
  async confirmTopup({ amountMinor, currency }) {
    return { confirmed: true, amountMinor, currency };
  }
  async payout() {
    this.seq += 1;
    return { providerPayoutRef: `prov-payout-${this.seq}` };
  }
}

const wActor = (accountId, permissions, tenantId = "t1") =>
  ({ accountId, tenantId, permissions, requestId: "req-test" });
const wUser = (id) => ({
  ...wActor(id, ["wallet:read", "wallet:write"]),
  stepUpVerifiedAt: new Date().toISOString(),
  verifiedPayoutDestinationRefs: ["bank:****1234"],
});

/** RBAC double: dotted grants per account+scope, re-read per request. */
const GRANTS = {
  "user-1": { tenant: ["tenant.wallet.read"], platform: [] },
  "user-2": { tenant: ["tenant.wallet.read"], platform: [] },
  "user-9": { tenant: ["tenant.wallet.read"], platform: [] },
  "user-3": { tenant: [], platform: [] },
  "ops-1": {
    tenant: ["tenant.wallet.read"],
    platform: ["platform.wallet.operate"],
  },
};
const rbac = {
  effectivePermissions: (accountId, { scope }) =>
    [...(GRANTS[accountId]?.[scope] ?? [])],
};

async function setup(deps = {}) {
  const walletService = new WalletService({ provider: new TestProvider() });
  // user-1: funded 100_000 minor + 250 points. user-2: empty ledger.
  const funded = await walletService.openWallet(wUser("user-1"),
    { currency: "BDT" });
  const topup = await walletService.createTopup(wUser("user-1"), {
    walletId: funded.id, amountMinor: 100_000,
    idempotencyKey: "bal-topup-create",
  });
  await walletService.confirmTopup(
    wActor("provider-callback", ["wallet:provider-callback"]), {
      topupId: topup.id, confirmationRef: "bal-confirmation",
      idempotencyKey: "bal-topup-confirm",
    });
  await walletService.earnPoints(wActor("ops-1", ["wallet:ops"]), {
    walletId: funded.id, points: 250, reason: "course-complete",
    idempotencyKey: "bal-points-earn",
  });
  const empty = await walletService.openWallet(wUser("user-2"),
    { currency: "BDT" });
  const alerts = [];
  const snapshots = new InMemoryBalanceSnapshotStore();
  const wiring = createBalanceWiring({
    walletService, rbac, snapshots,
    onAlert: (alert) => alerts.push(alert), ...deps,
  });
  const route = (method, path) => {
    const found = wiring.routes.find(
      (r) => r.method === method && r.path === path);
    assert.ok(found, `route ${method} ${path} exists`);
    return found;
  };
  const call = (method, path, ctx) => route(method, path).handler(
    { params: { walletId: funded.id }, query: {}, body: {},
      requestId: "req-test", ...ctx });
  return { wiring, walletService, funded, empty, alerts, snapshots, call };
}
const READ = "/api/v1/balance/wallets/:walletId";
const VERIFY = "/api/v1/balance/wallets/:walletId/verify";
const REFRESH = "/api/v1/balance/wallets/:walletId/snapshot/refresh";
const owner = { accountId: "user-1", tenantId: "t1" };
const ops = { accountId: "ops-1", tenantId: "t1" };

test("route table: 3 unique routes, exact gates, boot guards", async () => {
  const { wiring } = await setup();
  assert.equal(wiring.routes.length, 3);
  assert.deepEqual(
    wiring.routes.map((r) => [r.method, r.path, r.permission]),
    [
      ["GET", READ, "tenant.wallet.read"],
      ["GET", VERIFY, "platform.wallet.operate"],
      ["POST", REFRESH, "platform.wallet.operate"],
    ]);
  assert.deepEqual({ ...BALANCE_ROUTE_PERMISSIONS }, {
    [`GET ${READ}`]: "tenant.wallet.read",
    [`GET ${VERIFY}`]: "platform.wallet.operate",
    [`POST ${REFRESH}`]: "platform.wallet.operate",
  });
  assert.equal(wiring.alertSinkConfigured, true);
  assert.equal(wiring.snapshotStoreConfigured, true);
  // Half-configured host fails at boot, never silently degrades.
  assert.throws(() => createBalanceWiring({}), TypeError);
  assert.throws(() => createBalanceWiring({
    walletService: {}, ledger: { readWalletLedger: async () => null },
  }), TypeError);
  assert.throws(() => createBalanceWiring({ walletService: {} }), TypeError);
  assert.throws(() => createBalanceWiring({
    ledger: { readWalletLedger: async () => null }, alertSink: {},
  }), TypeError);
  assert.throws(() => createBalanceWiring({
    service: wiring.service, onAlert: () => {},
  }), TypeError);
  assert.throws(() => createBalanceWiring({
    ledger: { readWalletLedger: async () => null },
    snapshots: { get: async () => null },
  }), TypeError);
});

test("derivation: ops carries balance:ops AND wallet:ops", async () => {
  assert.deepEqual(balanceColonPermissions(["tenant.wallet.read"]),
    ["balance:read", "wallet:read"]);
  assert.deepEqual(balanceColonPermissions(["platform.wallet.operate"]),
    ["balance:ops", "wallet:ops"]);
  assert.deepEqual(balanceColonPermissions(["tenant.wallet.write", "*"]), []);
  const { wiring } = await setup();
  const opsActor = await wiring.actorForCtx(ops);
  assert.ok(opsActor.permissions.includes("balance:ops"));
  assert.ok(opsActor.permissions.includes("wallet:ops"),
    "wallet:ops beside balance:ops (QA probe)");
  const readerActor = await wiring.actorForCtx(owner);
  assert.deepEqual(readerActor.permissions, ["balance:read", "wallet:read"]);
});

test("own balance via real WalletService adapter; spoofs ignored", async () => {
  const { call } = await setup();
  const res = await call("GET", READ, {
    ...owner,
    body: { accountId: "user-9", tenantId: "t2",
      permissions: ["platform.wallet.operate"] },
    query: { accountId: "user-9", tenantId: "t2" },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.availableMinor, 100_000);
  assert.equal(res.body.heldMinor, 0);
  assert.equal(res.body.usableMinor, 100_000);
  assert.equal(res.body.totalMinor, 100_000);
  assert.equal(res.body.points, 250);
  assert.equal(res.body.isEmpty, false);
  assert.equal(res.body.entryCount, 2);
  assert.equal(res.body.presentation.usable.formatted.en, "1,000.00 BDT");
  assert.ok(res.body.presentation.total.label.bn.length > 0);
});

test("empty ledger: honest zeros, bn/en empty label", async () => {
  const { call, empty } = await setup();
  const res = await call("GET", READ, {
    accountId: "user-2", tenantId: "t1",
    params: { walletId: empty.id },
  });
  assert.equal(res.status, 200);
  assert.deepEqual(
    [res.body.totalMinor, res.body.heldMinor, res.body.usableMinor,
     res.body.points, res.body.entryCount],
    [0, 0, 0, 0, 0]);
  assert.equal(res.body.isEmpty, true);
  assert.ok(res.body.presentation.emptyLabel.bn.includes("শূন্য"));
  assert.ok(res.body.presentation.emptyLabel.en.includes("zero"));
  assert.equal(res.body.presentation.usable.formatted.en, "0.00 BDT");
});

test("other owner / other tenant / missing: same 404, no oracle", async () => {
  const { call } = await setup();
  const shapes = [];
  for (const ctx of [
    { accountId: "user-9", tenantId: "t1" }, // other owner, same tenant
    { accountId: "user-1", tenantId: "t2" }, // owner id, other tenant
    { ...owner, params: { walletId: "wal_missing" } }, // missing
  ]) {
    await assert.rejects(call("GET", READ, ctx), (err) => {
      shapes.push([err.status, err.code, err.message, err.messageBn]);
      assert.ok(!JSON.stringify(err.details ?? {}).includes("100000"));
      return err.status === 404 && err.code === "BALANCE_NOT_FOUND";
    });
  }
  assert.deepEqual(shapes[0], shapes[1]);
  assert.deepEqual(shapes[1].slice(0, 3), shapes[2].slice(0, 3));
});

test("anon 401; no permission 403 before the ledger port", async () => {
  const { call } = await setup();
  await assert.rejects(call("GET", READ, {}),
    (err) => err.status === 401 && err.code === "UNAUTHENTICATED");
  await assert.rejects(call("GET", READ, { accountId: "user-1" }),
    (err) => err.status === 401);
  await assert.rejects(call("GET", READ, { tenantId: "t1" }),
    (err) => err.status === 401);
  // Counting port: permission failure must not touch the ledger.
  let calls = 0;
  const guarded = createBalanceWiring({
    ledger: { readWalletLedger: async () => { calls += 1; return null; } },
    rbac,
  });
  const read = guarded.routes.find((r) => r.path === READ);
  await assert.rejects(
    read.handler({ accountId: "user-3", tenantId: "t1",
      params: { walletId: "wal_x" }, query: {}, body: {} }),
    (err) => err.status === 403 && err.code === "FORBIDDEN");
  assert.equal(calls, 0);
  assert.equal(guarded.alertSinkConfigured, false);
  assert.equal(guarded.snapshotStoreConfigured, false);
});

test("ops: read other owner, verify counts only, refresh snapshot", async () => {
  const { call, funded } = await setup();
  // wallet:ops derivation is what lets the ledger answer at all.
  const read = await call("GET", READ, ops);
  assert.equal(read.status, 200);
  assert.equal(read.body.totalMinor, 100_000);
  const verify = await call("GET", VERIFY, ops);
  assert.equal(verify.status, 200);
  assert.equal(verify.body.matched, true);
  assert.equal(verify.body.entryCount, 2);
  for (const key of ["availableMinor", "heldMinor", "totalMinor", "points"])
    assert.ok(!(key in verify.body), `verify carries no ${key}`);
  const refresh = await call("POST", REFRESH, ops);
  assert.equal(refresh.status, 200);
  assert.equal(refresh.body.walletId, funded.id);
  assert.equal(refresh.body.availableMinor, 100_000);
  assert.equal(refresh.body.asOfEntryCount, 2);
  const after = await call("GET", READ, owner);
  assert.deepEqual(after.body.snapshot,
    { present: true, stale: false, asOfEntryCount: 2 });
  // Reader cannot verify or refresh.
  await assert.rejects(call("GET", VERIFY, owner),
    (err) => err.status === 403 && err.code === "FORBIDDEN");
  await assert.rejects(call("POST", REFRESH, owner),
    (err) => err.status === 403 && err.code === "FORBIDDEN");
});

test("alert sink hook: tampered snapshot 409 + alert, ops repairs", async () => {
  const { call, funded, alerts, snapshots } = await setup();
  await call("POST", REFRESH, ops);
  const stored = await snapshots.get("t1", funded.id);
  await snapshots.put("t1", { ...stored, availableMinor: 999_999 });
  await assert.rejects(call("GET", READ, owner), (err) => {
    assert.equal(err.status, 409);
    assert.equal(err.code, "BALANCE_MISMATCH");
    assert.ok(!JSON.stringify(err.details ?? {}).includes("999999"));
    assert.ok(!JSON.stringify(err.details ?? {}).includes("100000"));
    return true;
  });
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].kind, "snapshot_mismatch");
  assert.equal(alerts[0].walletId, funded.id);
  assert.ok(!JSON.stringify(alerts[0]).includes("999999"));
  // Ops refresh recomputes from the ledger and repairs the cache,
  // alerting again instead of silently overwriting.
  const repaired = await call("POST", REFRESH, ops);
  assert.equal(repaired.body.availableMinor, 100_000);
  assert.equal(alerts.length, 2);
  const after = await call("GET", READ, owner);
  assert.equal(after.body.totalMinor, 100_000);
});

test("no rbac: ctx.permissions fallback; body claims buy nothing", async () => {
  const { walletService, funded } = await setup();
  const wiring = createBalanceWiring({ walletService });
  const read = wiring.routes.find((r) => r.path === READ);
  const base = { accountId: "user-1", tenantId: "t1",
    params: { walletId: funded.id }, query: {}, body: {} };
  const ok = await read.handler(
    { ...base, permissions: ["tenant.wallet.read"] });
  assert.equal(ok.status, 200);
  await assert.rejects(
    read.handler({ ...base, permissions: [],
      body: { permissions: ["platform.wallet.operate"] } }),
    (err) => err.status === 403 && err.code === "FORBIDDEN");
});

test("membership re-read + kill-switch + error translation units", async () => {
  const { walletService, funded } = await setup();
  const guarded = createBalanceWiring({
    walletService, rbac,
    membershipRole: async (_tenantId, accountId) =>
      accountId === "user-1" ? "member" : null,
  });
  const read = guarded.routes.find((r) => r.path === READ);
  await assert.rejects(
    read.handler({ accountId: "outsider", tenantId: "t1",
      params: { walletId: funded.id }, query: {}, body: {} }),
    (err) => err.status === 403 && err.code === "PERMISSION_DENIED");
  const killed = createBalanceWiring({ walletService, rbac, enabled: false });
  await assert.rejects(
    killed.routes.find((r) => r.path === READ).handler(
      { ...owner, params: { walletId: funded.id }, query: {}, body: {} }),
    (err) => err.status === 503 && err.code === "BALANCE_DISABLED");
  // Racing wallet not-found becomes the balance not-found shape;
  // detail allowlist strips anything amount-shaped.
  const raced = new Error("Wallet not found.");
  raced.code = "WALLET_NOT_FOUND";
  raced.status = 404;
  const translated = balanceWiringHttpError(raced);
  assert.equal(translated.code, "BALANCE_NOT_FOUND");
  const leaky = new Error("mismatch");
  leaky.code = "BALANCE_MISMATCH";
  leaky.status = 409;
  leaky.details = { walletId: "wal_1", fields: ["available"],
    availableMinor: 100_000, secret: "must-not-leak" };
  assert.deepEqual(balanceWiringHttpError(leaky).details,
    { walletId: "wal_1", fields: ["available"] });
  const boom = new Error("boom");
  assert.equal(balanceWiringHttpError(boom), boom);
});

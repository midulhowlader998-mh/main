/**
 * Balance tests (steps 96-100). The ledger below is a TEST DOUBLE for
 * LedgerBalancePort: it enforces tenant+owner like the real ledger
 * must, so IDOR behaviour is proven against the contract, not assumed.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { BalanceError } from "../errors.ts";
import { createWalletLedgerBalancePort } from "../ledger-adapter.ts";
import type { WalletLedgerReadApi } from "../ledger-adapter.ts";
import { formatMinor, formatPoints } from "../presentation.ts";
import { createBalanceRouter } from "../routes.ts";
import { BALANCE_PERMISSIONS, BalanceService, InMemoryBalanceSnapshotStore } from "../service.ts";
import type {
  BalanceActor,
  BalanceAlert,
  LedgerBalancePort,
  LedgerEntryView,
  WalletLedgerView,
} from "../types.ts";

const TENANT = "tenant-1";
const actor = (accountId: string, permissions: string[], tenantId = TENANT): BalanceActor => ({
  accountId,
  tenantId,
  permissions,
  requestId: "req-test",
});
const reader = actor("user-1", [BALANCE_PERMISSIONS.read]);
const ops = actor("ops-1", [BALANCE_PERMISSIONS.ops]);

let seq = 0;
function entry(
  bucket: LedgerEntryView["bucket"],
  direction: "debit" | "credit",
  amountMinor: number,
  currency = bucket === "points" ? "PTS" : "BDT",
): LedgerEntryView {
  seq += 1;
  return {
    id: `le-${seq}`,
    transactionId: `tx-${seq}`,
    bucket,
    direction,
    amountMinor,
    currency,
    createdAt: "2026-12-21T00:00:00.000Z",
  };
}

/** Owner/tenant-enforcing ledger double, as the port contract requires. */
function ledgerOf(
  entries: LedgerEntryView[],
  opts: Partial<WalletLedgerView> & { owner?: string; tenantId?: string } = {},
): LedgerBalancePort & { calls: number } {
  const port = {
    calls: 0,
    async readWalletLedger(a: BalanceActor, walletId: string): Promise<WalletLedgerView | null> {
      port.calls += 1;
      const owner = opts.owner ?? "user-1";
      const tenantId = opts.tenantId ?? TENANT;
      const isOps = a.permissions.includes(BALANCE_PERMISSIONS.ops);
      if (walletId !== "wallet-1" || a.tenantId !== tenantId || (a.accountId !== owner && !isOps)) {
        return null;
      }
      return {
        walletId,
        currency: opts.currency ?? "BDT",
        status: opts.status ?? "active",
        entries,
        ledgerDerived: opts.ledgerDerived ?? null,
        storedSnapshot: opts.storedSnapshot ?? null,
      };
    },
  };
  return port;
}

async function expectCode(promise: Promise<unknown>, code: string): Promise<BalanceError> {
  try {
    await promise;
  } catch (err) {
    assert.ok(err instanceof BalanceError, `expected BalanceError, got ${String(err)}`);
    assert.equal(err.code, code);
    assert.ok(err.messageBn.length > 0);
    return err;
  }
  assert.fail(`expected ${code}, but the call succeeded`);
}

test("97: total/held/usable from recompute; held excluded, points separate", async () => {
  const entries = [
    entry("available", "credit", 100_000),
    entry("available", "debit", 30_000), // escrow hold out
    entry("held", "credit", 30_000),
    entry("points", "credit", 500),
    entry("points", "debit", 125),
  ];
  const svc = new BalanceService({ ledger: ledgerOf(entries) });
  const view = await svc.getBalance(reader, "wallet-1");
  assert.equal(view.availableMinor, 70_000);
  assert.equal(view.heldMinor, 30_000);
  assert.equal(view.usableMinor, 70_000);
  assert.equal(view.totalMinor, 100_000);
  assert.equal(view.points, 375);
  assert.equal(view.entryCount, 5);
  assert.equal(view.isEmpty, false);
});

test("99: empty ledger shows honest zeros with bn/en empty label", async () => {
  const svc = new BalanceService({ ledger: ledgerOf([]) });
  const view = await svc.getBalance(reader, "wallet-1");
  assert.deepEqual(
    [view.totalMinor, view.heldMinor, view.usableMinor, view.points],
    [0, 0, 0, 0],
  );
  assert.equal(view.isEmpty, true);
  assert.ok(view.presentation.emptyLabel?.bn.includes("শূন্য"));
  assert.ok(view.presentation.emptyLabel?.en.includes("zero"));
  assert.equal(view.presentation.usable.formatted.en, "0.00 BDT");
});

test("98: bn/en labels and exact formatting, incl. very large amounts", async () => {
  const entries = [entry("available", "credit", Number.MAX_SAFE_INTEGER)];
  const svc = new BalanceService({ ledger: ledgerOf(entries) });
  const view = await svc.getBalance(reader, "wallet-1");
  assert.equal(view.presentation.total.formatted.en, "90,071,992,547,409.91 BDT");
  assert.equal(view.presentation.total.label.bn, "মোট ব্যালেন্স");
  assert.equal(view.presentation.held.label.en, "Held amount");
  assert.equal(view.presentation.usable.label.bn, "ব্যবহারযোগ্য ব্যালেন্স");
  assert.ok(view.presentation.points.label.en.includes("not money"));
  // Bangla digits, same value.
  assert.equal(formatMinor(123_456, "BDT", "bn"), "১,২৩৪.৫৬ BDT");
  assert.equal(formatMinor(123_456, "BDT", "en"), "1,234.56 BDT");
  // Currency fraction digits are honoured, never assumed to be 2.
  assert.equal(formatMinor(12_345, "JPY", "en"), "12,345 JPY");
  assert.equal(formatMinor(12_345, "KWD", "en"), "12.345 KWD");
  assert.equal(formatPoints(1_000_000, "en"), "1,000,000");
});

test("97/99: ledger-derived disagreement is mismatch, no amount leaks, alert fires", async () => {
  const alerts: BalanceAlert[] = [];
  const entries = [entry("available", "credit", 50_000)];
  const svc = new BalanceService({
    ledger: ledgerOf(entries, {
      ledgerDerived: { availableMinor: 60_000, heldMinor: 0, points: 0 },
    }),
    onAlert: (a) => {
      alerts.push(a);
    },
  });
  const err = await expectCode(svc.getBalance(reader, "wallet-1"), "BALANCE_MISMATCH");
  assert.deepEqual(err.details?.["fields"], ["available"]);
  assert.ok(!JSON.stringify(err.details).includes("50000"));
  assert.ok(!JSON.stringify(err.details).includes("60000"));
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0]?.kind, "recompute_mismatch");
});

test("99: corrupt entries never produce a shown balance", async () => {
  const cases: [string, LedgerEntryView[]][] = [
    ["negative bucket", [entry("available", "debit", 100)]],
    ["fractional amount", [entry("available", "credit", 10.5)]],
    ["zero amount", [entry("available", "credit", 0)]],
    ["negative amount", [entry("available", "credit", -5)]],
    ["unsafe amount", [entry("available", "credit", Number.MAX_SAFE_INTEGER + 1)]],
    ["currency mismatch", [entry("available", "credit", 100, "USD")]],
    ["points in money currency", [entry("points", "credit", 100, "BDT")]],
  ];
  for (const [name, entries] of cases) {
    const svc = new BalanceService({ ledger: ledgerOf(entries) });
    await expectCode(svc.getBalance(reader, "wallet-1"), "BALANCE_MISMATCH").catch((e) => {
      throw new Error(`${name}: ${String(e)}`);
    });
  }
  // Duplicate entry id (double-counted money) is corruption.
  const dup = entry("available", "credit", 100);
  const svc = new BalanceService({ ledger: ledgerOf([dup, { ...dup }]) });
  await expectCode(svc.getBalance(reader, "wallet-1"), "BALANCE_MISMATCH");
  // Total overflow: each bucket safe, sum is not.
  const big = new BalanceService({
    ledger: ledgerOf([
      entry("available", "credit", Number.MAX_SAFE_INTEGER),
      entry("held", "credit", 1),
    ]),
  });
  await expectCode(big.getBalance(reader, "wallet-1"), "BALANCE_MISMATCH");
});

test("100: other owner / other tenant / missing are one indistinguishable 404", async () => {
  const svc = new BalanceService({ ledger: ledgerOf([entry("available", "credit", 100)]) });
  const stranger = actor("user-2", [BALANCE_PERMISSIONS.read]);
  const foreign = actor("user-1", [BALANCE_PERMISSIONS.read], "tenant-2");
  for (const [a, id] of [
    [stranger, "wallet-1"],
    [foreign, "wallet-1"],
    [reader, "wallet-missing"],
  ] as const) {
    const err = await expectCode(svc.getBalance(a, id), "BALANCE_NOT_FOUND");
    assert.equal(err.status, 404);
  }
});

test("100: no permission = 403 before the ledger port is called; kill-switch = 503", async () => {
  const ledger = ledgerOf([]);
  const svc = new BalanceService({ ledger });
  await expectCode(svc.getBalance(actor("user-1", []), "wallet-1"), "FORBIDDEN");
  assert.equal(ledger.calls, 0);
  const off = new BalanceService({ ledger, enabled: false });
  const err = await expectCode(off.getBalance(reader, "wallet-1"), "BALANCE_DISABLED");
  assert.equal(err.status, 503);
  assert.equal(ledger.calls, 0);
  // Legacy wallet:read is accepted until RBAC carries balance:read.
  const legacy = await svc.getBalance(actor("user-1", ["wallet:read"]), "wallet-1");
  assert.equal(legacy.totalMinor, 0);
});

test("96/97: snapshot refresh writes recompute; stale flagged; tampered snapshot blocks", async () => {
  const entries = [entry("available", "credit", 80_000), entry("held", "credit", 20_000)];
  const store = new InMemoryBalanceSnapshotStore();
  const svc = new BalanceService({ ledger: ledgerOf(entries), snapshots: store });

  // Refresh is ops-only and stores the recomputed values.
  await expectCode(svc.refreshSnapshot(reader, "wallet-1"), "FORBIDDEN");
  const snap = await svc.refreshSnapshot(ops, "wallet-1");
  assert.equal(snap.availableMinor, 80_000);
  assert.equal(snap.asOfEntryCount, 2);
  const view = await svc.getBalance(reader, "wallet-1");
  assert.deepEqual(view.snapshot, { present: true, stale: false, asOfEntryCount: 2 });

  // Ledger moves on: snapshot is stale, shown value is the recompute.
  entries.push(entry("available", "credit", 5_000));
  const moved = await svc.getBalance(reader, "wallet-1");
  assert.equal(moved.availableMinor, 85_000);
  assert.equal(moved.snapshot.stale, true);

  // Hand-tampered snapshot at the current asOf: mismatch, no value.
  await store.put(TENANT, { ...snap, availableMinor: 999_999, asOfEntryCount: 3, lastEntryId: entries[2]?.id ?? null });
  const err = await expectCode(svc.getBalance(reader, "wallet-1"), "BALANCE_MISMATCH");
  assert.ok(!JSON.stringify(err.details).includes("999999"));

  // Snapshot from the future (more entries than the ledger) is corrupt.
  await store.put(TENANT, { ...snap, asOfEntryCount: 99 });
  await expectCode(svc.getBalance(reader, "wallet-1"), "BALANCE_MISMATCH");
});

test("99/100: ops refresh repairs a tampered snapshot from the ledger, with alert", async () => {
  const entries = [entry("available", "credit", 40_000)];
  const store = new InMemoryBalanceSnapshotStore();
  await store.put(TENANT, {
    walletId: "wallet-1",
    currency: "BDT",
    availableMinor: 999_999,
    heldMinor: 0,
    points: 0,
    asOfEntryCount: 1,
    lastEntryId: entries[0]?.id ?? null,
    computedAt: "2026-12-21T00:00:00.000Z",
  });
  const alerts: BalanceAlert[] = [];
  const svc = new BalanceService({
    ledger: ledgerOf(entries),
    snapshots: store,
    onAlert: (a) => {
      alerts.push(a);
    },
  });
  // Reads stay blocked while the cache is tampered...
  await expectCode(svc.getBalance(reader, "wallet-1"), "BALANCE_MISMATCH");
  // ...but ops refresh rewrites it from the recompute and alerts.
  const repaired = await svc.refreshSnapshot(ops, "wallet-1");
  assert.equal(repaired.availableMinor, 40_000);
  assert.ok(alerts.some((a) => a.kind === "snapshot_mismatch"));
  assert.equal((await svc.getBalance(reader, "wallet-1")).availableMinor, 40_000);
});

test("100: verify is ops-only and returns counts without amounts", async () => {
  const entries = [
    entry("available", "credit", 10_000),
    entry("held", "credit", 2_000),
    entry("points", "credit", 7),
  ];
  const svc = new BalanceService({ ledger: ledgerOf(entries) });
  await expectCode(svc.verifyBalance(reader, "wallet-1"), "FORBIDDEN");
  const report = await svc.verifyBalance(ops, "wallet-1");
  assert.equal(report.matched, true);
  assert.equal(report.entryCount, 3);
  assert.deepEqual(report.bucketEntryCounts, { available: 1, held: 1, points: 1 });
  assert.ok(!JSON.stringify(report).includes("10000"));
});

test("99: entry cap is an honest 413, never a truncated balance", async () => {
  const entries = [entry("available", "credit", 1), entry("available", "credit", 1)];
  const svc = new BalanceService({ ledger: ledgerOf(entries), maxEntries: 1 });
  const err = await expectCode(svc.getBalance(reader, "wallet-1"), "BALANCE_RECOMPUTE_TOO_LARGE");
  assert.equal(err.status, 413);
});

/** Structural WalletService double for the adapter contract. */
function walletApi(opts: {
  statement: { account: string; direction: "debit" | "credit"; amountMinor: number; currency: string }[];
  balances: { availableMinor: number; heldMinor: number; points: number }[];
}): WalletLedgerReadApi & { balanceReads: number } {
  let n = 0;
  const api = {
    balanceReads: 0,
    async getWallet(_a: BalanceActor, walletId: string) {
      if (walletId !== "wallet-1") {
        throw Object.assign(new Error("not found"), { code: "WALLET_NOT_FOUND" });
      }
      return { id: walletId, currency: "BDT", status: "active" as const };
    },
    async getBalance(_a: BalanceActor, walletId: string) {
      api.balanceReads += 1;
      const b = opts.balances[Math.min(api.balanceReads - 1, opts.balances.length - 1)] as {
        availableMinor: number;
        heldMinor: number;
        points: number;
      };
      return { walletId, currency: "BDT", ...b };
    },
    async getStatement(_a: BalanceActor, _id: string, page: { limit?: number; cursor?: string }) {
      const offset = page.cursor ? Number.parseInt(page.cursor, 10) : 0;
      const limit = page.limit ?? 100;
      const items = opts.statement.slice(offset, offset + limit).map((s) => {
        n += 1;
        return {
          id: `stmt-${offset + n}`,
          transactionId: `tx-${offset + n}`,
          createdAt: "2026-12-21T00:00:00.000Z",
          ...s,
        };
      });
      const next = offset + items.length;
      return { items, nextCursor: next < opts.statement.length ? String(next) : null };
    },
  };
  return api;
}

test("97: adapter pages the statement and cross-checks derived vs recompute", async () => {
  const statement = Array.from({ length: 250 }, () => ({
    account: "wallet:wallet-1:available",
    direction: "credit" as const,
    amountMinor: 100,
    currency: "BDT",
  }));
  const api = walletApi({
    statement,
    balances: [{ availableMinor: 25_000, heldMinor: 0, points: 0 }],
  });
  const svc = new BalanceService({ ledger: createWalletLedgerBalancePort(api) });
  const view = await svc.getBalance(reader, "wallet-1");
  assert.equal(view.availableMinor, 25_000);
  assert.equal(view.entryCount, 250);
  // Missing wallet through the adapter is the same 404.
  await expectCode(svc.getBalance(reader, "wallet-nope"), "BALANCE_NOT_FOUND");
});

test("99: adapter retries a torn read, then succeeds; a moving ledger is unstable", async () => {
  const statement = [
    { account: "wallet:wallet-1:available", direction: "credit" as const, amountMinor: 500, currency: "BDT" },
  ];
  // Balance changes between before/after on attempt 1, stable after.
  const settling = walletApi({
    statement,
    balances: [
      { availableMinor: 0, heldMinor: 0, points: 0 },
      { availableMinor: 500, heldMinor: 0, points: 0 },
      { availableMinor: 500, heldMinor: 0, points: 0 },
    ],
  });
  const svc = new BalanceService({ ledger: createWalletLedgerBalancePort(settling) });
  assert.equal((await svc.getBalance(reader, "wallet-1")).availableMinor, 500);

  // Balance moves on every read: honest unstable, no half value.
  let tick = 0;
  const moving: WalletLedgerReadApi = {
    async getWallet(_a, walletId) {
      return { id: walletId, currency: "BDT", status: "active" };
    },
    async getBalance(_a, walletId) {
      tick += 1;
      return { walletId, currency: "BDT", availableMinor: tick, heldMinor: 0, points: 0 };
    },
    async getStatement() {
      return { items: [], nextCursor: null };
    },
  };
  const svc2 = new BalanceService({ ledger: createWalletLedgerBalancePort(moving) });
  await expectCode(svc2.getBalance(reader, "wallet-1"), "BALANCE_UNSTABLE");
});

test("99: adapter enforces the entry cap during paging", async () => {
  const statement = Array.from({ length: 250 }, () => ({
    account: "wallet:wallet-1:available",
    direction: "credit" as const,
    amountMinor: 100,
    currency: "BDT",
  }));
  const api = walletApi({
    statement,
    balances: [{ availableMinor: 25_000, heldMinor: 0, points: 0 }],
  });
  const svc = new BalanceService({
    ledger: createWalletLedgerBalancePort(api, { maxEntries: 150 }),
  });
  await expectCode(svc.getBalance(reader, "wallet-1"), "BALANCE_RECOMPUTE_TOO_LARGE");
});

test("98/100: routes bind actor from host, ignore body identity, gate permissions", async () => {
  const svc = new BalanceService({
    ledger: ledgerOf([entry("available", "credit", 12_345)]),
    snapshots: new InMemoryBalanceSnapshotStore(),
  });
  const router = createBalanceRouter(svc);

  const ok = await router({
    method: "GET",
    path: "/api/v1/balance/wallets/wallet-1",
    actor: reader,
  });
  assert.equal(ok.status, 200);
  assert.equal((ok.body["data"] as { usableMinor: number }).usableMinor, 12_345);
  assert.equal(ok.body["requestId"], "req-test");

  // No permission: 403 with bn/en error body.
  const denied = await router({
    method: "GET",
    path: "/api/v1/balance/wallets/wallet-1",
    actor: actor("user-1", []),
  });
  assert.equal(denied.status, 403);
  assert.equal((denied.body["error"] as { code: string }).code, "FORBIDDEN");

  // Reader cannot verify or refresh (ops routes).
  for (const [method, path] of [
    ["GET", "/api/v1/balance/wallets/wallet-1/verify"],
    ["POST", "/api/v1/balance/wallets/wallet-1/snapshot/refresh"],
  ] as const) {
    const res = await router({ method, path, actor: reader });
    assert.equal(res.status, 403, `${method} ${path}`);
  }
  const verified = await router({
    method: "GET",
    path: "/api/v1/balance/wallets/wallet-1/verify",
    actor: ops,
  });
  assert.equal(verified.status, 200);

  // Unknown route and foreign wallet: honest 404s, no amounts.
  const noRoute = await router({ method: "GET", path: "/api/v1/balance/nope", actor: reader });
  assert.equal(noRoute.status, 404);
  const foreign = await router({
    method: "GET",
    path: "/api/v1/balance/wallets/wallet-1",
    actor: actor("user-2", [BALANCE_PERMISSIONS.read]),
  });
  assert.equal(foreign.status, 404);
  assert.ok(!JSON.stringify(foreign.body).includes("12345"));
});

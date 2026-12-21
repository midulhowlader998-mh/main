import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { EarningLedgerService } from "../service.js";
import { createEarningLedgerRoutes } from "../routes.js";

const system = { tenantId: "t1", userId: "sys1", role: "ledger_system" };
const creator = { tenantId: "t1", userId: "c1", role: "creator" };
const ops = { tenantId: "t1", userId: "ops1", role: "ops", isOps: true };
const code = (fn) => {
  try { fn(); } catch (e) { return e.code; }
  return null;
};
function seeded() {
  const svc = new EarningLedgerService({ now: () => 1_700_000_000_000 });
  const tx = svc.recordSale(system, {
    creatorId: "c1", grossMinor: 100_000, currency: "BDT", feeBps: 1000,
    policyVersion: "fee-v1", sourceType: "order", sourceId: "order-1",
    sourceEventId: "paid-1" });
  return { svc, tx };
}

test("tenant isolation: same userId in another tenant sees nothing", () => {
  const { svc, tx } = seeded();
  const foreignCreator = { tenantId: "t2", userId: "c1", role: "creator" };
  const foreignOps = { tenantId: "t2", userId: "ops1", role: "ops",
    isOps: true };
  const foreignSystem = { tenantId: "t2", userId: "sys1",
    role: "ledger_system" };
  assert.equal(svc.summary(foreignCreator, {}).isEmpty, true);
  assert.equal(svc.listEntries(foreignCreator, {}).total, 0);
  assert.equal(svc.summary(foreignOps, { creatorId: "c1" }).heldMinor, 0);
  assert.equal(svc.reconcile(foreignOps).checkedTransactions, 0);
  assert.equal(code(() => svc.releaseHold(foreignSystem, {
    saleTxId: tx.id, sourceEventId: "rel-x", receiptConfirmed: true })),
    "NOT_FOUND");
  assert.equal(code(() => svc.recordRefund(foreignSystem, {
    saleTxId: tx.id, refundGrossMinor: 1, policyVersion: "fee-v1",
    sourceType: "refund", sourceId: "r-x", sourceEventId: "ref-x" })),
    "NOT_FOUND");
  assert.equal(svc.summary(creator, {}).heldMinor, 90_000);
});

test("source identity cannot be reused to steal another creator's sale", () => {
  const { svc } = seeded();
  // Same source event, different beneficiary: conflict, not a transfer.
  assert.equal(code(() => svc.recordSale(system, {
    creatorId: "c2", grossMinor: 100_000, currency: "BDT", feeBps: 1000,
    policyVersion: "fee-v1", sourceType: "order", sourceId: "order-1",
    sourceEventId: "paid-1" })), "SOURCE_CONFLICT");
  assert.equal(svc.summary(
    { tenantId: "t1", userId: "c2", role: "creator" }, {}).isEmpty, true);
});

test("no actor can edit, delete or directly set a balance", async () => {
  const { svc } = seeded();
  const handle = createEarningLedgerRoutes(svc);
  for (const actor of [creator, ops, system]) {
    for (const [method, path] of [
      ["PUT", "/api/me/earnings"], ["PATCH", "/api/me/earnings/entries"],
      ["DELETE", "/api/me/earnings/entries"],
      ["POST", "/api/me/earnings"],
      ["DELETE", "/api/ops/earnings/adjustments"],
    ]) {
      const res = await handle({ method, path, actor,
        body: { availableMinor: 1_000_000 } });
      assert.equal(res.status, 405, `${actor.role} ${method} ${path}`);
    }
  }
  assert.equal(svc.summary(creator, {}).availableMinor, 0);
  assert.equal(svc.summary(creator, {}).heldMinor, 90_000);
});

test("role/tenant spoofing in payload is dropped by whitelists", async () => {
  const { svc } = seeded();
  const handle = createEarningLedgerRoutes(svc);
  const res = await handle({ method: "GET", path: "/api/ops/earnings/summary",
    actor: creator, query: { creatorId: "c1", role: "ops",
      isOps: "true", tenantId: "t1" } });
  assert.equal(res.status, 403);
  const post = await handle({ method: "POST",
    path: "/api/internal/earnings/sales", actor: creator,
    body: { creatorId: "c1", grossMinor: 100, currency: "BDT",
      policyVersion: "fee-v1", sourceType: "order", sourceId: "o9",
      sourceEventId: "e9", role: "ledger_system" } });
  assert.equal(post.status, 403);
  assert.equal(svc.summary(creator, {}).heldMinor, 90_000);
});

test("ops is read-only for money movement; creator cannot post at all", () => {
  const { svc, tx } = seeded();
  assert.equal(code(() => svc.releaseHold(ops, {
    saleTxId: tx.id, sourceEventId: "rel-1", receiptConfirmed: true })),
    "FORBIDDEN");
  assert.equal(code(() => svc.recordPayoutDebit(ops, {
    creatorId: "c1", amountMinor: 1, currency: "BDT",
    sourceType: "payout", sourceId: "p1", sourceEventId: "pay-1" })),
    "FORBIDDEN");
  assert.equal(code(() => svc.postTransaction(creator, {
    kind: "adjustment", sourceType: "m", sourceId: "m1",
    sourceEventId: "e1", policyVersion: "adj-v1", currency: "BDT",
    creatorId: "c1",
    lines: [
      { account: "adjustment_clearing", debitMinor: 1 },
      { account: "creator_available", ownerId: "c1", creditMinor: 1 },
    ] })), "FORBIDDEN");
  assert.equal(code(() => svc.reconcile(creator)), "FORBIDDEN");
  assert.equal(code(() => svc.listAudit(creator)), "FORBIDDEN");
});

test("errors carry bn+en and never leak row data", async () => {
  const { svc } = seeded();
  const handle = createEarningLedgerRoutes(svc);
  const res = await handle({ method: "GET",
    path: "/api/ops/earnings/summary",
    actor: { tenantId: "t1", userId: "c2", role: "creator" },
    query: { creatorId: "c1" } });
  assert.equal(res.status, 403);
  assert.ok(res.body.error.message.bn.length > 0);
  assert.ok(res.body.error.message.en.length > 0);
  assert.doesNotMatch(JSON.stringify(res.body), /order-1|90000|c1/);
});

test("screen escapes source identity (injection)", async () => {
  const svc = new EarningLedgerService({ now: () => 1_700_000_000_000 });
  svc.recordSale(system, {
    creatorId: "c1", grossMinor: 100, currency: "BDT", feeBps: 0,
    policyVersion: "fee-v1", sourceType: "order",
    sourceId: "<script>alert(1)</script>", sourceEventId: "paid-1" });
  const handle = createEarningLedgerRoutes(svc);
  const res = await handle({ method: "GET",
    path: "/api/me/earnings/screen", actor: creator, query: {} });
  assert.doesNotMatch(res.body.html, /<script>/);
  assert.match(res.body.html, /&lt;script&gt;/);
});

test("migration pins append-only, balanced, RLS and two-person rules", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_earning_ledger.sql", import.meta.url), "utf8");
  assert.match(sql, /FORCE ROW LEVEL SECURITY/);
  assert.match(sql, /append-only/);
  assert.match(sql, /DEFERRABLE INITIALLY DEFERRED/);
  assert.match(sql, /UNIQUE \(tenant_id, source_type, source_id, source_event_id\)/);
  assert.match(sql, /decided_by <> proposed_by/);
  assert.match(sql, /\(debit_minor > 0\) <> \(credit_minor > 0\)/);
  assert.doesNotMatch(sql, /balance_minor|available_minor|held_minor/);
});

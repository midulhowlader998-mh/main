import { test } from "node:test";
import assert from "node:assert/strict";
import { CostControlService, createCostControlRoutes,
  costControlScreen } from "../index.js";

const mgr = { tenantId: "t1", actorId: "mgr1", role: "ops_manager" };
const mgr2 = { tenantId: "t1", actorId: "mgr2", role: "ops_manager" };
const op = { tenantId: "t1", actorId: "op1", role: "ops_operator" };
const otherMgr = { tenantId: "t2", actorId: "mgr9", role: "ops_manager" };
const otherOp = { tenantId: "t2", actorId: "op9", role: "ops_operator" };
const make = (opts = {}) => {
  const box = { spent: opts.spent ?? 9000 };
  const { spent, ...rest } = opts;
  const service = new CostControlService({
    usagePort: async (req) => ({ verified: true, tenantId: req.tenantId,
      budgetRef: req.budgetRef, category: req.category,
      serviceRef: req.serviceRef, currency: req.currency,
      spentMinor: box.spent, providerRef: "usage-proof-1" }),
    ...rest });
  return { service, box };
};
const budget = (s, over = {}, actor = mgr, approver = mgr2) => {
  const p = s.proposeBudget(actor, { category: "compute",
    serviceRef: "api-main", currency: "BDT", capMinor: 10000,
    reason: "বাজেট", ...over });
  return s.approveBudget(approver, p.proposalRef).budget;
};

test("দেহে খরচ/প্রমাণ/ভূমিকা পাঠানোই যায় না — ভুয়া খরচ বানানো যায় না", async () => {
  const { service: s, box } = make();
  const b = budget(s);
  box.spent = 1000; // আসল খরচ কম
  for (const field of ["spentMinor", "actualMinor", "usedMinor",
    "usageUnits", "providerRef", "verified", "paid", "billed",
    "tenantId", "actorId", "role", "isAdmin", "superAdmin", "severity",
    "state", "delivered", "applied", "enforced", "approverId",
    "remainingMinor", "utilizationBps"]) {
    await assert.rejects(s.evaluate(op, b.budgetRef, { [field]: 99999 }),
      (e) => e.code === "FORBIDDEN_FIELD", field);
    assert.throws(() => s.proposeBudget(mgr, { category: "ai",
      serviceRef: "gw", currency: "BDT", capMinor: 100, reason: "x",
      [field]: 1 }), (e) => e.code === "FORBIDDEN_FIELD", field);
  }
  const r = await s.evaluate(op, b.budgetRef);
  assert.equal(r.state, "ok"); // দেহের দাবিতে সতর্কতা জ্বলেনি
  assert.equal(s.listAlerts(op).total, 0);
});

test("অন্য ভাড়াটের বাজেট/সতর্কতা/সারাংশ দেখা বা ছোঁয়া যায় না, অস্তিত্বও ফাঁস নয়", async () => {
  const { service: s } = make();
  const b = budget(s);
  const fired = await s.evaluate(op, b.budgetRef);
  assert.equal(s.listBudgets(otherOp).total, 0);
  assert.equal(s.listAlerts(otherOp).total, 0);
  assert.equal(s.summary(otherOp).budgets, 0);
  await assert.rejects(s.evaluate(otherOp, b.budgetRef),
    (e) => e.code === "NOT_FOUND" && e.status === 404);
  assert.throws(() => s.alertDetail(otherOp, fired.alert.alertRef),
    (e) => e.code === "NOT_FOUND");
  assert.throws(() => s.acknowledge(otherOp, fired.alert.alertRef),
    (e) => e.code === "NOT_FOUND");
  assert.throws(() => s.resolve(otherOp, fired.alert.alertRef,
    { reason: "x" }), (e) => e.code === "NOT_FOUND");
  const p = s.proposeBudget(mgr, { category: "ai", serviceRef: "gw",
    currency: "BDT", capMinor: 100, reason: "x" });
  assert.throws(() => s.approveBudget(otherMgr, p.proposalRef),
    (e) => e.code === "NOT_FOUND");
  // একই বিভাগ/সেবা অন্য ভাড়াটেতে আলাদা বাজেট, আসলটি অক্ষত
  const other = budget(s, { capMinor: 777 }, otherMgr,
    { tenantId: "t2", actorId: "mgr8", role: "ops_manager" });
  assert.equal(other.capMinor, 777);
  assert.equal(s.listBudgets(op).budgets[0].capMinor, 10000);
  assert.ok(s.auditTrail(mgr).audit.every((r) => r.tenantId === "t1"));
});

test("usage ছদ্মবেশ: অন্য ভাড়াটে/বিভাগ/সেবা/মুদ্রা, unverified, ঋণাত্মক/ভগ্নাংশ — সব unknown", async () => {
  const { service: s } = make();
  const b = budget(s);
  const good = { verified: true, category: "compute",
    serviceRef: "api-main", currency: "BDT", spentMinor: 100,
    providerRef: "p1" };
  for (const echo of [
    { ...good, tenantId: "t2" }, { ...good, category: "storage" },
    { ...good, serviceRef: "other" }, { ...good, currency: "USD" },
    { ...good, budgetRef: "bud_fake" }, { ...good, verified: false },
    { ...good, spentMinor: -1 }, { ...good, spentMinor: 1.5 },
    { ...good, providerRef: "" }, { ...good, usageUnits: -3 },
    null, "ok"]) {
    s.usagePort = async () => echo;
    const r = await s.evaluate(op, b.budgetRef);
    assert.equal(r.state, "unknown", JSON.stringify(echo));
    assert.equal(r.spentMinor, null);
    assert.equal(r.reason, "usage_echo_invalid");
  }
  assert.equal(s.listAlerts(op).total, 0);
});

test("খারাপ usage দিয়ে খোলা সতর্কতা বন্ধ বা খরচ কম দেখানো যায় না", async () => {
  const { service: s, box } = make();
  const b = budget(s);
  await s.evaluate(op, b.budgetRef); // ৯০০০ — সতর্কতা জ্বলেছে
  s.usagePort = async () => ({ verified: true, category: "compute",
    serviceRef: "api-main", currency: "BDT", spentMinor: 0 }); // প্রমাণ নেই
  const r = await s.evaluate(op, b.budgetRef);
  assert.equal(r.state, "unknown");
  assert.equal(r.alert.state, "firing");
  assert.equal(s.summary(op).unknownCount, 1);
  box.spent = 0;
  s.usagePort = async (req) => ({ verified: true, category: req.category,
    serviceRef: req.serviceRef, currency: req.currency, spentMinor: 0,
    providerRef: "p2" });
  assert.equal((await s.evaluate(op, b.budgetRef)).alert.state, "resolved");
});

test("বাজেট বাড়ানোতে নিজে অনুমোদন নয়; পরিচালক বাজেট বসাতে/বাড়াতে পারেন না", () => {
  const { service: s } = make();
  assert.throws(() => s.proposeBudget(op, { category: "compute",
    serviceRef: "api-main", currency: "BDT", capMinor: 100, reason: "x" }),
    (e) => e.code === "FORBIDDEN");
  const b = budget(s);
  const raise = s.proposeBudget(mgr, { category: "compute",
    serviceRef: "api-main", currency: "BDT", capMinor: 99999,
    reason: "বাড়ানো" });
  assert.throws(() => s.approveBudget(mgr, raise.proposalRef),
    (e) => e.code === "FOUR_EYES_REQUIRED");
  assert.throws(() => s.approveBudget(op, raise.proposalRef),
    (e) => e.code === "FORBIDDEN");
  assert.equal(s.listBudgets(op).budgets[0].capMinor, 10000);
  assert.equal(b.capMinor, 10000);
});

test("সরাসরি পথেও ভূমিকা-নিষেধ ও দেহের ভূমিকা-দাবি চলে না", async () => {
  const { service: s } = make();
  const handle = createCostControlRoutes(s);
  const asOp = await handle({ method: "POST",
    path: "/api/admin/platform/cost-control/budgets", actor: op,
    body: { category: "compute", serviceRef: "api-main", currency: "BDT",
      capMinor: 100, reason: "x", role: "super_admin" } });
  assert.equal(asOp.status, 400); // FORBIDDEN_FIELD আগে
  assert.equal(asOp.body.error.code, "FORBIDDEN_FIELD");
  const clean = await handle({ method: "POST",
    path: "/api/admin/platform/cost-control/budgets", actor: op,
    body: { category: "compute", serviceRef: "api-main", currency: "BDT",
      capMinor: 100, reason: "x" } });
  assert.equal(clean.status, 403);
  const visitor = await handle({ method: "GET",
    path: "/api/platform/cost-control/budgets",
    actor: { tenantId: "t1", actorId: "v1", role: "visitor" } });
  assert.equal(visitor.status, 403);
  const noActor = await handle({ method: "GET",
    path: "/api/platform/cost-control/budgets", actor: {} });
  assert.equal(noActor.status, 403);
});

test("অজানা/ভাঙা ভূমিকা ও পরিচয় সব প্রত্যাখ্যাত", () => {
  const { service: s } = make();
  for (const actor of [
    { tenantId: "t1", actorId: "x", role: "member" },
    { tenantId: "t1", actorId: "x", role: "developer" },
    { tenantId: "", actorId: "x", role: "ops_manager" },
    { tenantId: "t1", actorId: "খারাপ id", role: "ops_manager" },
    null, undefined]) {
    assert.throws(() => s.listBudgets(actor),
      (e) => e.code === "FORBIDDEN");
  }
});

test("জানানো ছদ্মবেশ: অন্য সতর্কতার প্রমাণে sent হয় না", async () => {
  const { service: s } = make({
    notificationPort: async () => ({ delivered: true,
      alertRef: "calert_other", channel: "email", providerRef: "m1" }) });
  const b = budget(s);
  const r = await s.evaluate(op, b.budgetRef);
  assert.equal(r.notifications[0].state, "failed");
  assert.equal(s.summary(op).notificationsSent, 0);
  assert.equal(r.alert.lastNotificationState, "failed");
});

test("enforcement ছদ্মবেশ: অন্য বাজেটের প্রমাণে applied হয় না", async () => {
  const { service: s, box } = make({
    enforcementPort: async () => ({ verified: true, applied: true,
      budgetRef: "bud_other", capAction: "pause_expensive",
      providerRef: "e1" }) });
  const b = budget(s, { capAction: "pause_expensive" });
  box.spent = 15000;
  const r = await s.evaluate(op, b.budgetRef);
  assert.equal(r.enforcement.state, "not_applied");
  assert.equal(r.enforcement.providerRef, null);
});

test("ঝড়-মূল্যায়নে একটিই খোলা সতর্কতা, জানানো একবার — ক্লান্তি-আক্রমণে dedup ধরে", async () => {
  const { service: s } = make();
  const b = budget(s);
  for (let i = 0; i < 20; i++) await s.evaluate(op, b.budgetRef);
  const alerts = s.listAlerts(op);
  assert.equal(alerts.openCount, 1);
  assert.equal(alerts.alerts[0].occurrenceCount, 20);
  assert.equal(s.summary(op).notificationsNotSent, 1);
});

test("সেবার নামে HTML ঢোকানো যায় না, পর্দায় escape হয়", () => {
  const { service: s } = make();
  assert.throws(() => s.proposeBudget(mgr, { category: "compute",
    serviceRef: "<script>", currency: "BDT", capMinor: 100, reason: "x" }),
    (e) => e.code === "VALIDATION");
  const screen = costControlScreen({ budgets: [{
    budgetRef: "bud_1", category: "compute",
    serviceRef: "<img src=x>", currency: "BDT", capMinor: 100,
    spentMinor: null, remainingMinor: null, overBudgetMinor: null,
    utilizationBps: null, usageState: "unknown",
    capAction: "alert_only", alertState: null,
    lowUtilizationCandidate: false }], alerts: [] }, "bn");
  assert.ok(!screen.rows[0].serviceLabel.includes("<img"));
  assert.ok(screen.rows[0].serviceLabel.includes("&lt;img"));
});

test("kill-switch-এও বাজেট বাড়ানো/শিথিল করা যায় না, শুধু কমানো চলে", () => {
  const { service: s } = make();
  budget(s, { capAction: "pause_expensive" });
  s.writesEnabled = false;
  assert.throws(() => s.proposeBudget(mgr, { category: "compute",
    serviceRef: "api-main", currency: "BDT", capMinor: 20000,
    reason: "বাড়ানো" }), (e) => e.code === "MODULE_DISABLED");
  assert.throws(() => s.proposeBudget(mgr, { category: "compute",
    serviceRef: "api-main", currency: "BDT", capMinor: 10000,
    capAction: "alert_only", reason: "শিথিল" }),
    (e) => e.code === "MODULE_DISABLED");
  const lowered = s.proposeBudget(mgr, { category: "compute",
    serviceRef: "api-main", currency: "BDT", capMinor: 100,
    capAction: "alert_only", reason: "জরুরি কমানো" });
  assert.equal(lowered.budget.capMinor, 100);
  assert.equal(lowered.budget.capAction, "pause_expensive"); // সুরক্ষা থাকে
});

test("অস্বীকৃত পাঠ অডিটে থাকে; অডিট/পরিসংখ্যান শুধু ব্যবস্থাপক/super_admin", async () => {
  const { service: s } = make();
  const b = budget(s);
  await assert.rejects(s.evaluate(otherOp, b.budgetRef),
    (e) => e.code === "NOT_FOUND");
  const otherTrail = s.auditTrail(otherMgr);
  assert.ok(otherTrail.audit.some((r) => r.action === "budget.read"
    && r.outcome === "denied"));
  assert.throws(() => s.auditTrail(op), (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.stats(mgr), (e) => e.code === "FORBIDDEN");
  assert.equal(s.stats({ tenantId: "t1", actorId: "root1",
    role: "super_admin" }).budgets, 1);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CostControlService, COST_CONTROL_ROUTES, thresholdCrossed,
  utilizationBps, costControlScreen, costControlErrorScreen,
  createCostControlRoutes, errorMessages } from "../index.js";

const mgr = { tenantId: "t1", actorId: "mgr1", role: "ops_manager" };
const mgr2 = { tenantId: "t1", actorId: "mgr2", role: "ops_manager" };
const op = { tenantId: "t1", actorId: "op1", role: "ops_operator" };
const admin = { tenantId: "t1", actorId: "root1", role: "super_admin" };
// খরচ পরীক্ষা-নিয়ন্ত্রিত, কিন্তু সবসময় usage port দিয়েই আসে।
const make = (opts = {}) => {
  const box = { spent: opts.spent ?? 0 };
  const { spent, ...rest } = opts;
  const service = new CostControlService({
    usagePort: async (req) => ({ verified: true, tenantId: req.tenantId,
      budgetRef: req.budgetRef, category: req.category,
      serviceRef: req.serviceRef, currency: req.currency,
      spentMinor: typeof box.spent === "function"
        ? box.spent(req) : box.spent,
      providerRef: "usage-proof-1" }),
    ...rest });
  return { service, box };
};
const propose = (s, over = {}, actor = mgr) => s.proposeBudget(actor, {
  category: "compute", serviceRef: "api-main", currency: "BDT",
  capMinor: 10000, reason: "প্রথম বাজেট", ...over });
const budget = (s, over = {}) => {
  const p = propose(s, over);
  return s.approveBudget(mgr2, p.proposalRef).budget;
};

test("বাজেট four-eyes: প্রস্তাব অপেক্ষমাণ, অন্যের অনুমোদনে কার্যকর, অবস্থা unknown", () => {
  const { service: s } = make();
  const p = propose(s);
  assert.equal(p.status, "pending");
  assert.equal(p.currentCapMinor, null);
  assert.equal(s.listBudgets(op).total, 0); // অনুমোদনের আগে বাজেট নেই
  assert.throws(() => s.approveBudget(mgr, p.proposalRef),
    (e) => e.code === "FOUR_EYES_REQUIRED");
  const b = s.approveBudget(mgr2, p.proposalRef).budget;
  assert.equal(b.version, 1);
  assert.deepEqual(b.alertThresholds, [80, 100]);
  assert.equal(b.capAction, "alert_only");
  assert.equal(b.usageState, "unknown"); // মূল্যায়ন হয়নি = অজানা
  assert.equal(b.spentMinor, null); // শূন্য সাজানো নয়
  assert.equal(b.remainingMinor, null);
  assert.equal(s.listBudgets(op).unknownCount, 1);
  assert.equal(s.listBudgets(op).usageBound, true);
  assert.equal(s.listBudgets(op).notificationBound, false);
  assert.equal(s.listBudgets(op).enforcementBound, false);
});

test("ভুল বাজেটের নানা রূপ প্রত্যাখ্যাত, কিছুই তৈরি হয় না", () => {
  const { service: s } = make();
  for (const over of [{ category: "ads" }, { serviceRef: "খারাপ ref" },
    { currency: "bdt" }, { capMinor: -1 }, { capMinor: 100.5 },
    { alertThresholds: [] }, { alertThresholds: [80, 80] },
    { alertThresholds: [0] }, { alertThresholds: [101] },
    { capAction: "shutdown" }, { channels: ["pigeon"] },
    { channels: ["email", "email"] }, { reason: "" }]) {
    assert.throws(() => propose(s, over), (e) => e.code === "VALIDATION");
  }
  assert.equal(s.listBudgets(mgr).pendingProposals.length, 0);
});

test("স্তরের সীমানা: ঠিক স্তরে ছোঁয়, এক কমে নয়; শূন্য বাজেটে খরচ মানেই ছোঁয়া", () => {
  assert.equal(thresholdCrossed(7999, 10000, 80), false);
  assert.equal(thresholdCrossed(8000, 10000, 80), true);
  assert.equal(thresholdCrossed(9999, 10000, 100), false);
  assert.equal(thresholdCrossed(10000, 10000, 100), true);
  assert.equal(thresholdCrossed(0, 0, 80), false);
  assert.equal(thresholdCrossed(1, 0, 80), true);
  assert.equal(utilizationBps(null, 10000), null);
  assert.equal(utilizationBps(2500, 10000), 2500);
  assert.equal(utilizationBps(0, 0), 0);
});

test("usage অসংযুক্ত: unknown, খরচ null, সতর্কতা নয়, বাজেটের মধ্যেও নয়", async () => {
  const s = new CostControlService();
  const b = budget(s);
  const r = await s.evaluate(op, b.budgetRef);
  assert.equal(r.state, "unknown");
  assert.equal(r.spentMinor, null);
  assert.equal(r.reason, "usage_unbound");
  assert.equal(r.alert, null);
  assert.equal(r.enforcement.state, "not_applied");
  assert.equal(s.listAlerts(op).total, 0);
  const sum = s.summary(op);
  assert.equal(sum.unknownCount, 1);
  assert.equal(sum.byCategory[0].spentMinor, null); // যোগফলও অজানা
  assert.equal(sum.byCategory[0].complete, false);
});

test("জানা খরচ: বাজেটের মধ্যে, সতর্ক, সংকট — হিসাব হুবহু", async () => {
  const { service: s, box } = make();
  const b = budget(s);
  box.spent = 5000;
  let r = await s.evaluate(op, b.budgetRef);
  assert.equal(r.state, "ok");
  assert.equal(r.remainingMinor, 5000);
  assert.equal(r.utilizationBps, 5000);
  assert.equal(r.providerRef, "usage-proof-1");
  box.spent = 8000;
  r = await s.evaluate(op, b.budgetRef);
  assert.equal(r.state, "warning");
  assert.deepEqual(r.crossedThresholds, [80]);
  box.spent = 12000;
  r = await s.evaluate(op, b.budgetRef);
  assert.equal(r.state, "critical");
  assert.equal(r.overBudgetMinor, 2000);
  assert.equal(r.remainingMinor, 0);
});

test("dedup: বারবার ছুঁলে একটিই খোলা সতর্কতা, ঘটনা বাড়ে, জানানো শুধু প্রথমে ও গুরুত্ব বাড়লে", async () => {
  const { service: s, box } = make();
  const b = budget(s, { channels: ["email", "push"] });
  box.spent = 8500;
  const first = await s.evaluate(op, b.budgetRef);
  assert.equal(first.notifications.length, 2);
  assert.ok(first.notifications.every((n) => n.state === "not_sent"));
  box.spent = 9000;
  const again = await s.evaluate(op, b.budgetRef);
  assert.equal(again.alert.alertRef, first.alert.alertRef);
  assert.equal(again.alert.occurrenceCount, 2);
  assert.equal(again.notifications.length, 0); // আবার জানানো নয়
  box.spent = 11000;
  const up = await s.evaluate(op, b.budgetRef);
  assert.equal(up.alert.severity, "critical");
  assert.equal(up.alert.occurrenceCount, 3);
  assert.equal(up.alert.peakSpentMinor, 11000);
  assert.equal(up.notifications.length, 2); // গুরুত্ব বাড়লে আবার
  assert.equal(s.listAlerts(op).openCount, 1);
  box.spent = 1000;
  const recovered = await s.evaluate(op, b.budgetRef);
  assert.equal(recovered.state, "ok");
  assert.equal(recovered.alert.state, "resolved");
  assert.equal(recovered.alert.resolution, "usage_recovered");
  box.spent = 9000;
  const refired = await s.evaluate(op, b.budgetRef);
  assert.notEqual(refired.alert.alertRef, first.alert.alertRef);
  assert.equal(s.listAlerts(op).total, 2);
});

test("অজানা মূল্যায়নে খোলা সতর্কতা বন্ধ হয় না, জানা মানও বর্তমান থাকে না", async () => {
  const { service: s, box } = make();
  const b = budget(s);
  box.spent = 9000;
  await s.evaluate(op, b.budgetRef);
  s.usagePort = async () => { throw new Error("down"); };
  const r = await s.evaluate(op, b.budgetRef);
  assert.equal(r.state, "unknown");
  assert.equal(r.reason, "usage_failed");
  assert.equal(r.alert.state, "firing"); // বন্ধ সাজানো হয়নি
  assert.equal(s.listBudgets(op).budgets[0].spentMinor, null);
  assert.equal(s.listAlerts(op).openCount, 1);
});

test("বাড়ানো four-eyes, কমানো সঙ্গে সঙ্গে; পুরোনো প্রস্তাব সংস্করণ-দ্বন্দ্বে থামে", () => {
  const { service: s } = make();
  const b = budget(s);
  const raise = propose(s, { capMinor: 20000, reason: "বাড়ানো" });
  assert.equal(raise.status, "pending");
  assert.equal(s.listBudgets(op).budgets[0].capMinor, 10000);
  const lowered = propose(s, { capMinor: 6000, reason: "কমানো" });
  assert.equal(lowered.status, "applied"); // একক কর্মীতেই
  assert.equal(lowered.budget.capMinor, 6000);
  assert.equal(lowered.budget.version, 2);
  assert.equal(lowered.budget.budgetRef, b.budgetRef);
  assert.throws(() => s.approveBudget(mgr2, raise.proposalRef),
    (e) => e.code === "VERSION_CONFLICT" && e.details.currentVersion === 2);
  const raise2 = propose(s, { capMinor: 9000, reason: "আবার বাড়ানো" });
  assert.equal(s.approveBudget(admin, raise2.proposalRef).budget.capMinor,
    9000);
});

test("স্তর দুর্বল বা সীমা-কাজ শিথিল করা four-eyes; কমানোর সময় পুরোনো সুরক্ষা থাকে", () => {
  const { service: s } = make();
  budget(s, { capAction: "pause_expensive" });
  const weaker = propose(s, { alertThresholds: [90, 100],
    capAction: "pause_expensive", reason: "স্তর দুর্বল" });
  assert.equal(weaker.status, "pending"); // একই বাজেট, তবু four-eyes
  const relax = propose(s, { capAction: "alert_only", reason: "কাজ শিথিল" });
  assert.equal(relax.status, "pending");
  const fewerChannels = propose(s, { capAction: "pause_expensive",
    channels: ["push"], reason: "মাধ্যম কমানো" });
  assert.equal(fewerChannels.status, "pending"); // জানানো নীরব করাও four-eyes
  const lower = propose(s, { capMinor: 5000, alertThresholds: [95],
    capAction: "alert_only", reason: "জরুরি কমানো" });
  assert.equal(lower.status, "applied");
  assert.equal(lower.protectionsRetained, true);
  assert.deepEqual(lower.budget.alertThresholds, [80, 100]); // পুরোনোই
  assert.equal(lower.budget.capAction, "pause_expensive");
  const tighten = propose(s, { capMinor: 5000, alertThresholds: [50, 80, 100],
    capAction: "pause_expensive", reason: "কড়া করা" });
  assert.equal(tighten.status, "applied");
  assert.deepEqual(tighten.budget.alertThresholds, [50, 80, 100]);
});

test("প্রস্তাব প্রত্যাখ্যান ও প্রত্যাহার; দ্বৈত প্রস্তাব idempotency-তে একটিই", () => {
  const { service: s } = make();
  const p1 = propose(s, { idempotencyKey: "k1" });
  const dup = propose(s, { idempotencyKey: "k1" });
  assert.equal(dup.duplicate, true);
  assert.equal(dup.proposalRef, p1.proposalRef);
  assert.equal(s.rejectBudget(mgr, p1.proposalRef).status, "withdrawn");
  const p2 = propose(s, { category: "storage", serviceRef: "objects" });
  assert.equal(s.rejectBudget(mgr2, p2.proposalRef).status, "rejected");
  assert.throws(() => s.approveBudget(mgr2, p2.proposalRef),
    (e) => e.code === "INVALID_STATE");
  assert.equal(s.listBudgets(op).total, 0);
});

test("সীমা-কাজ: enforcement অসংযুক্ত হলে not_applied, প্রমাণে applied, ভুয়া প্রমাণে নয়", async () => {
  const { service: s, box } = make();
  const b = budget(s, { capAction: "pause_expensive" });
  box.spent = 5000;
  assert.equal((await s.evaluate(op, b.budgetRef)).enforcement.state,
    "not_required");
  box.spent = 10000;
  let r = await s.evaluate(op, b.budgetRef);
  assert.equal(r.enforcement.state, "not_applied"); // থামানো দাবি নয়
  assert.equal(r.enforcement.reason, "enforcement_unbound");
  s.enforcementPort = async (req) => ({ verified: true, applied: true,
    budgetRef: req.budgetRef, capAction: req.capAction,
    providerRef: "enforce-1" });
  r = await s.evaluate(op, b.budgetRef);
  assert.equal(r.enforcement.state, "applied");
  assert.equal(r.enforcement.providerRef, "enforce-1");
  s.enforcementPort = async () => ({ applied: true });
  r = await s.evaluate(op, b.budgetRef);
  assert.equal(r.enforcement.state, "not_applied");
  assert.equal(r.enforcement.reason, "enforcement_unproven");
});

test("জানানো: প্রমাণসহ sent ও পেলোডে গোপন তথ্য নেই; প্রমাণ ছাড়া failed, সতর্কতা তবু জ্বলে", async () => {
  const seen = [];
  const { service: s, box } = make({
    notificationPort: async (req) => { seen.push(req);
      return { delivered: true, alertRef: req.alertRef,
        channel: req.channel, providerRef: "mail-1" }; } });
  const b = budget(s);
  box.spent = 9000;
  const r = await s.evaluate(op, b.budgetRef);
  assert.equal(r.notifications[0].state, "sent");
  assert.deepEqual(Object.keys(seen[0]).sort(),
    ["alertRef", "capMinor", "category", "channel", "crossedThreshold",
     "currency", "eventType", "serviceRef", "severity", "spentMinor",
     "tenantId"].sort());
  const bad = make({ notificationPort: async () => ({ delivered: true }) });
  const b2 = budget(bad.service);
  bad.box.spent = 9000;
  const r2 = await bad.service.evaluate(op, b2.budgetRef);
  assert.equal(r2.notifications[0].state, "failed");
  assert.equal(r2.alert.state, "firing");
  assert.equal(bad.service.summary(op).notificationsSent, 0);
});

test("স্বীকার ও হাতে বন্ধ: নথি, duplicate সৎ, বন্ধে স্বীকার নয়", async () => {
  const { service: s, box } = make();
  const b = budget(s);
  box.spent = 9000;
  const fired = await s.evaluate(op, b.budgetRef);
  const ack = s.acknowledge(op, fired.alert.alertRef, { note: "দেখছি" });
  assert.equal(ack.alert.state, "acknowledged");
  assert.equal(s.acknowledge(op, fired.alert.alertRef).duplicate, true);
  box.spent = 9500;
  const dedup = await s.evaluate(op, b.budgetRef);
  assert.equal(dedup.alert.occurrenceCount, 2); // স্বীকৃত অবস্থায়ও dedup
  assert.throws(() => s.resolve(op, fired.alert.alertRef, {}),
    (e) => e.code === "VALIDATION");
  assert.equal(s.resolve(op, fired.alert.alertRef,
    { reason: "ব্যবস্থা নেওয়া হয়েছে" }).alert.resolution, "manual");
  assert.equal(s.resolve(op, fired.alert.alertRef,
    { reason: "আবার" }).duplicate, true);
  assert.throws(() => s.acknowledge(op, fired.alert.alertRef),
    (e) => e.code === "INVALID_STATE");
});

test("সারাংশ: বিভাগ/মুদ্রা আলাদা, অজানা আলাদা, আংশিক যোগফল complete নয়, কম-ব্যবহার প্রার্থী", async () => {
  const { service: s, box } = make();
  const b1 = budget(s);
  budget(s, { category: "storage", serviceRef: "objects",
    currency: "USD", capMinor: 5000 });
  const b3 = budget(s, { category: "ai", serviceRef: "gateway",
    capMinor: 20000 });
  box.spent = (req) => req.budgetRef === b1.budgetRef ? 500 : 9000;
  await s.evaluate(op, b1.budgetRef); // ৫% — কম ব্যবহারের প্রার্থী
  await s.evaluate(op, b3.budgetRef);
  const sum = s.summary(op);
  assert.equal(sum.budgets, 3);
  assert.equal(sum.knownCount, 2);
  assert.equal(sum.unknownCount, 1);
  const usd = sum.byCategory.find((g) => g.currency === "USD");
  assert.equal(usd.spentMinor, null);
  assert.equal(usd.spentMinorKnown, null);
  assert.equal(usd.complete, false);
  const bdtAi = sum.byCategory.find((g) => g.category === "ai");
  assert.equal(bdtAi.spentMinor, 9000);
  assert.equal(bdtAi.complete, true);
  assert.deepEqual(sum.lowUtilizationCandidates, [b1.budgetRef]);
  assert.deepEqual([sum.customers, sum.revenue, sum.pilot], [0, 0, 0]);
});

test("সব বাজেট মূল্যায়ন: unknown/ঠিক/সতর্ক/সংকট আলাদা গোনা", async () => {
  const { service: s, box } = make();
  budget(s);
  budget(s, { category: "storage", serviceRef: "objects" });
  budget(s, { category: "ai", serviceRef: "gateway" });
  box.spent = (req) => req.category === "compute" ? 1000
    : req.category === "storage" ? 8500 : 15000;
  const all = await s.evaluateAll(op);
  assert.deepEqual([all.total, all.unknownCount, all.okCount,
    all.warningCount, all.criticalCount], [3, 0, 1, 1, 1]);
  const unbound = new CostControlService();
  budget(unbound);
  const allUnknown = await unbound.evaluateAll(op);
  assert.deepEqual([allUnknown.total, allUnknown.unknownCount], [1, 1]);
});

test("দ্বৈত মূল্যায়ন idempotency-তে একবারই ঘটনা বাড়ে; ভিন্ন বাজেটে দ্বন্দ্ব", async () => {
  const { service: s, box } = make();
  const b = budget(s);
  const b2 = budget(s, { category: "storage", serviceRef: "objects" });
  box.spent = 9000;
  const first = await s.evaluate(op, b.budgetRef, { idempotencyKey: "e1" });
  const dup = await s.evaluate(op, b.budgetRef, { idempotencyKey: "e1" });
  assert.equal(dup.duplicate, true);
  assert.equal(dup.alert.occurrenceCount, 1);
  assert.equal(first.alert.occurrenceCount, 1);
  await assert.rejects(s.evaluate(op, b2.budgetRef,
    { idempotencyKey: "e1" }), (e) => e.code === "INVALID_STATE");
});

test("একসঙ্গে দুই মূল্যায়নে একটিই সতর্কতা (in-flight পাহারা)", async () => {
  const { service: s, box } = make();
  const b = budget(s);
  box.spent = 9000;
  const results = await Promise.allSettled([
    s.evaluate(op, b.budgetRef), s.evaluate(op, b.budgetRef)]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(s.listAlerts(op).openCount, 1);
  assert.equal(s.listAlerts(op).alerts[0].occurrenceCount, 1);
});

test("kill-switch: তৈরি/বাড়ানো/অনুমোদন/মূল্যায়ন বন্ধ, কমানো-স্বীকার-বন্ধ চলে", async () => {
  const { service: s, box } = make();
  const b = budget(s);
  box.spent = 9000;
  const fired = await s.evaluate(op, b.budgetRef);
  const raise = propose(s, { capMinor: 20000, reason: "বাড়ানো" });
  s.writesEnabled = false;
  assert.throws(() => propose(s, { category: "ai", serviceRef: "gw" }),
    (e) => e.code === "MODULE_DISABLED" && e.status === 503);
  assert.throws(() => s.approveBudget(mgr2, raise.proposalRef),
    (e) => e.code === "MODULE_DISABLED");
  await assert.rejects(s.evaluate(op, b.budgetRef),
    (e) => e.code === "MODULE_DISABLED");
  assert.equal(propose(s, { capMinor: 5000, reason: "জরুরি কমানো" })
    .status, "applied");
  assert.equal(s.acknowledge(op, fired.alert.alertRef).alert.state,
    "acknowledged");
  assert.equal(s.resolve(op, fired.alert.alertRef,
    { reason: "বন্ধ" }).alert.state, "resolved");
});

test("পর্দা: মোবাইল-প্রথম, একটিমাত্র বাংলা|EN বদল, unknown ও not_sent সৎ লেখা দুই ভাষায়", async () => {
  const s = new CostControlService();
  const b = budget(s);
  await s.evaluate(op, b.budgetRef);
  const listed = s.listBudgets(op);
  const alerts = s.listAlerts(op);
  for (const [locale, unknownWord] of [["bn", "অজানা"], ["en", "Unknown"]]) {
    const screen = costControlScreen({ budgets: listed.budgets,
      alerts: alerts.alerts, usageBound: false,
      notificationBound: false }, locale);
    assert.equal(screen.layout, "mobile-first");
    assert.equal(screen.languageToggle.count, 1);
    assert.equal(screen.languageToggle.selected, locale);
    assert.equal(screen.unknownCount, 1);
    assert.ok(screen.usageLabel.includes(unknownWord)
      || screen.rows[0].amounts[1].amountLabel === unknownWord);
    assert.equal(screen.rows[0].spentMinor, null);
    assert.equal(screen.rows[0].amounts[1].amountLabel, unknownWord);
  }
  const empty = costControlScreen({}, "bn");
  assert.ok(empty.emptyLabel.length > 0);
  const err = costControlErrorScreen("FOUR_EYES_REQUIRED", "en");
  assert.equal(err.message, errorMessages("FOUR_EYES_REQUIRED").en);
  assert.ok(err.messages.bn.length > 0);
});

test("পথ-কারখানা: ১৩ পথ, পর্দাসহ উত্তর, ত্রুটিতে বাংলা+ইংরেজি, অজানা ৪০৪, ভুল পদ্ধতি ৪০৫", async () => {
  const { service: s, box } = make();
  const handle = createCostControlRoutes(s);
  assert.equal(COST_CONTROL_ROUTES.length, 13);
  const created = await handle({ method: "POST",
    path: "/api/admin/platform/cost-control/budgets", actor: mgr,
    body: { category: "compute", serviceRef: "api-main", currency: "BDT",
      capMinor: 10000, reason: "প্রথম" } });
  assert.equal(created.status, 201);
  const approved = await handle({ method: "POST",
    path: `/api/admin/platform/cost-control/budgets/${created.body.proposalRef}/approve`,
    actor: mgr2, body: {} });
  assert.equal(approved.status, 200);
  box.spent = 9000;
  const evaluated = await handle({ method: "POST",
    path: `/api/platform/cost-control/budgets/${approved.body.budget.budgetRef}/evaluate`,
    actor: op, body: {} });
  assert.equal(evaluated.body.state, "warning");
  const listed = await handle({ method: "GET",
    path: "/api/platform/cost-control/budgets", actor: op,
    query: { locale: "en" } });
  assert.equal(listed.body.screen.headline, "Cost control");
  assert.equal(listed.body.screen.rows[0].spentMinor, 9000);
  const summary = await handle({ method: "GET",
    path: "/api/platform/cost-control/summary", actor: op });
  assert.equal(summary.body.budgets, 1);
  assert.ok(summary.body.screen);
  const denied = await handle({ method: "GET",
    path: "/api/admin/platform/cost-control/stats", actor: op });
  assert.equal(denied.status, 403);
  assert.ok(denied.body.error.messages.bn.length > 0);
  assert.ok(denied.body.error.messages.en.length > 0);
  assert.equal((await handle({ method: "GET",
    path: "/api/platform/cost-control/nope", actor: op })).status, 405);
  assert.equal((await handle({ method: "GET",
    path: "/api/other", actor: op })).status, 404);
});

test("মাইগ্রেশন ফাইল-যাচাই: ৬ টেবিলে RLS, down-এ সব DROP, CHECK-এ সৎ unknown ও four-eyes, সময়-কলাম নেই", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_cost_control.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_cost_control.down.sql", import.meta.url), "utf8");
  const tables = ["infra_cost_budget_proposals", "infra_cost_budgets",
    "infra_cost_evaluations", "infra_cost_alerts",
    "infra_cost_notifications", "infra_cost_audit"];
  for (const t of tables) {
    assert.ok(sql.includes(`CREATE TABLE ${t}`), t);
    assert.ok(sql.includes(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`), t);
    assert.ok(sql.includes(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`), t);
    assert.ok(down.includes(`DROP TABLE IF EXISTS ${t}`), t);
  }
  assert.ok(sql.includes("infra_cost_alerts_one_open"));
  assert.ok(sql.includes("approver_id <> proposer_id"));
  assert.ok(sql.includes("last_outcome = 'unknown'"));
  assert.ok(sql.includes("state = 'sent' AND provider_ref IS NOT NULL"));
  assert.ok(sql.includes("NOT applied to any live database"));
  assert.ok(!/\b(timestamp|timestamptz|created_at|updated_at)\b/i.test(sql));
  assert.ok(!/\b(timestamp|timestamptz|created_at|updated_at)\b/i.test(down));
});

test("অডিটে প্রস্তাব/অনুমোদন/unknown/জ্বলা/জানানো থাকে, auditChain সৎ false, পরিসংখ্যানে ০/০/০", async () => {
  const s = new CostControlService();
  const b = budget(s);
  await s.evaluate(op, b.budgetRef);
  const trail = s.auditTrail(mgr);
  const actions = trail.audit.map((r) => `${r.action}:${r.outcome}`);
  assert.ok(actions.some((x) => x.startsWith("budget.propose")));
  assert.ok(actions.some((x) => x.startsWith("budget.approve")));
  assert.ok(actions.some((x) => x === "budget.evaluate:unknown:usage_unbound"));
  assert.equal(trail.auditChain, false);
  const stats = s.stats(admin);
  assert.deepEqual([stats.customers, stats.revenue, stats.pilot], [0, 0, 0]);
  assert.equal(stats.usageBound, false);
  assert.throws(() => s.auditTrail(op), (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.stats(mgr), (e) => e.code === "FORBIDDEN");
});

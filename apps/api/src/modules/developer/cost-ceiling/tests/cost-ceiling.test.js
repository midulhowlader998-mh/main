import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CostCeilingService, COST_CEILING_ROUTES, thresholdCrossed,
  costCeilingScreen, costCeilingErrorScreen, createCostCeilingRoutes,
  errorMessages } from "../index.js";

const mgr1 = { tenantId: "t1", actorId: "mgr1", role: "cost_manager" };
const mgr2 = { tenantId: "t1", actorId: "mgr2", role: "cost_manager" };
const admin = { tenantId: "t1", actorId: "root1", role: "super_admin" };
const dev = { tenantId: "t1", actorId: "dev1", role: "developer" };
// echo: আসল খরচ পরীক্ষা-নিয়ন্ত্রিত, কিন্তু সবসময় port দিয়েই আসে।
const make = (opts = {}) => {
  const { actual = 2500, ...rest } = opts;
  return new CostCeilingService({
    providerUsagePort: async (req) => ({ verified: true,
      reservationRef: req.reservationRef, currency: req.currency,
      keyRef: req.keyRef, modelRef: req.modelRef,
      actualMinor: typeof actual === "function" ? actual(req) : actual,
      providerRef: "prov-echo-1", inputUnits: 120, outputUnits: 30 }),
    ...rest });
};
const makeCap = (s, over = {}) => {
  const p = s.proposeCap(mgr1, { scopeType: "tenant", currency: "BDT",
    capMinor: 10000, alertThresholds: [50, 80, 100],
    reason: "প্রথম ছাদ", ...over });
  return s.approveCap(mgr2, p.proposalRef);
};
const reserve = (s, over = {}) => s.reserve(dev,
  { currency: "BDT", keyRef: "key-1", modelRef: "model-a",
    estimatedMinor: 4000, ...over });

test("ছাদ তৈরি four-eyes: নিজে অনুমোদন নয়, অন্য কর্মীতে চালু", () => {
  const s = make();
  const p = s.proposeCap(mgr1, { scopeType: "tenant", currency: "BDT",
    capMinor: 10000, reason: "প্রথম ছাদ" });
  assert.equal(p.status, "pending");
  assert.equal(s.listCaps(dev).total, 0);
  assert.equal(s.listCaps(mgr2).pendingProposals.length, 1);
  assert.deepEqual(s.listCaps(dev).pendingProposals, []);
  assert.throws(() => s.approveCap(mgr1, p.proposalRef),
    (e) => e.code === "FOUR_EYES_REQUIRED");
  const done = s.approveCap(mgr2, p.proposalRef);
  assert.equal(done.cap.version, 1);
  assert.deepEqual(done.cap.alertThresholds, [80, 100]); // পূর্বনির্ধারিত
  assert.equal(s.listCaps(dev).caps[0].remainingMinor, 10000);
});

test("ছাদ না থাকলে fail-closed: সংরক্ষণ নয়, খাতা শূন্য", () => {
  const s = make();
  assert.throws(() => reserve(s),
    (e) => e.code === "CAP_NOT_CONFIGURED" && e.status === 409);
  assert.equal(s.listReservations(dev).total, 0);
  assert.equal(s.listLedger(dev).total, 0);
  assert.deepEqual(s.summary(dev).summaries, []);
});

test("সংরক্ষণ ও echo নিষ্পত্তি: হাতে মেলানো বাকি অংশ", async () => {
  const s = make(); makeCap(s);
  const r = reserve(s); // আনুমানিক ৪০০০ ধরে রাখা
  let cap = s.listCaps(dev).caps[0];
  assert.equal(cap.reservedMinor, 4000);
  assert.equal(cap.settledMinor, 0);
  assert.equal(cap.remainingMinor, 6000);
  const entry = await s.settle(dev, r.reservationRef);
  assert.equal(entry.actualMinor, 2500); // echo থেকে, দেহ থেকে নয়
  assert.equal(entry.inputUnits, 120);
  cap = s.listCaps(dev).caps[0];
  assert.equal(cap.settledMinor, 2500);
  assert.equal(cap.reservedMinor, 0);
  assert.equal(cap.committedMinor, 2500);
  assert.equal(cap.remainingMinor, 7500);
  assert.equal(cap.percentBps, 2500);
});

test("hard stop: ছাদ পেরোনো সংরক্ষণ শুরুতেই আটকায়, হুবহু মাপ চলে", () => {
  const s = make(); makeCap(s, { capMinor: 1000 });
  reserve(s, { estimatedMinor: 600 });
  assert.throws(() => reserve(s, { estimatedMinor: 500 }),
    (e) => e.code === "CAP_EXCEEDED" && e.details.remainingMinor === 400
      && e.details.scopeType === "tenant");
  assert.equal(s.listReservations(dev).total, 1); // ব্যর্থটি লেখা হয়নি
  reserve(s, { estimatedMinor: 400 }); // হুবহু ছাদ পর্যন্ত
  assert.equal(s.listCaps(dev).caps[0].remainingMinor, 0);
  assert.throws(() => reserve(s, { estimatedMinor: 1 }),
    (e) => e.code === "CAP_EXCEEDED");
  assert.equal(s.listLedger(dev).total, 0);
});

test("চাবি ও মডেলের ছাদ ভাড়াটের চেয়ে কড়া হলে সেটাই আটকায়", () => {
  const s = make(); makeCap(s);
  makeCap(s, { scopeType: "api_key", scopeRef: "key-1", capMinor: 3000 });
  makeCap(s, { scopeType: "model", scopeRef: "model-a", capMinor: 2000 });
  assert.throws(() => reserve(s, { estimatedMinor: 2500 }),
    (e) => e.code === "CAP_EXCEEDED" && e.details.scopeType === "model");
  const r = reserve(s, { estimatedMinor: 2000 });
  assert.equal(r.capChecks.length, 3);
  // অন্য মডেল/চাবিতে ওই স্তর-ছাদ প্রযোজ্য নয়, ভাড়াটের ছাদ প্রযোজ্য।
  reserve(s, { keyRef: "key-2", modelRef: "model-b", estimatedMinor: 5000 });
  assert.throws(() => reserve(s,
    { keyRef: "key-2", modelRef: "model-b", estimatedMinor: 3001 }),
    (e) => e.code === "CAP_EXCEEDED" && e.details.scopeType === "tenant");
});

test("মুদ্রা আলাদা: এক মুদ্রার ছাদ/খরচ অন্য মুদ্রায় মেশে না", async () => {
  const s = make({ actual: 100 }); makeCap(s);
  assert.throws(() => reserve(s, { currency: "USD", estimatedMinor: 100 }),
    (e) => e.code === "CAP_NOT_CONFIGURED");
  makeCap(s, { currency: "USD", capMinor: 500 });
  const r1 = reserve(s, { estimatedMinor: 1000 });
  const r2 = reserve(s, { currency: "USD", estimatedMinor: 400 });
  await s.settle(dev, r1.reservationRef);
  await s.settle(dev, r2.reservationRef);
  const sums = s.summary(dev).summaries;
  assert.deepEqual(sums.map((x) => x.currency), ["BDT", "USD"]);
  assert.equal(sums[0].settledMinor, 100);
  assert.equal(sums[1].settledMinor, 100);
  assert.equal(sums[0].caps[0].remainingMinor, 9900);
  assert.equal(sums[1].caps[0].remainingMinor, 400);
});

test("সতর্কতার স্তর: ছুঁলেই ঘটনা, ছাড়ে নামলে আবার ছুঁলে আবার ঘটনা", () => {
  const s = make(); makeCap(s, { capMinor: 1000 });
  const r1 = reserve(s, { estimatedMinor: 500 }); // ৫০%
  let alerts = s.alerts(dev);
  assert.equal(alerts.crossedCount, 1);
  assert.equal(alerts.events.length, 1);
  assert.equal(alerts.events[0].threshold, 50);
  const r2 = reserve(s, { estimatedMinor: 300 }); // ৮০%
  alerts = s.alerts(dev);
  assert.equal(alerts.crossedCount, 2);
  assert.deepEqual(alerts.events.map((e) => e.threshold), [50, 80]);
  assert.equal(s.listCaps(dev).caps[0].alertState, 80);
  s.release(dev, r2.reservationRef, { reason: "ডাক হয়নি" });
  assert.equal(s.alerts(dev).crossedCount, 1);
  reserve(s, { estimatedMinor: 300 });
  assert.deepEqual(s.alerts(dev).events.map((e) => e.threshold),
    [50, 80, 80]);
  assert.ok(r1.reservationRef);
});

test("ছাদ বাড়ানো four-eyes ও পুরোনো প্রস্তাব অচল", () => {
  const s = make(); makeCap(s, { capMinor: 1000 });
  const stale = s.proposeCap(mgr1, { scopeType: "tenant", currency: "BDT",
    capMinor: 2000, reason: "বাড়ানো" });
  const fresh = s.proposeCap(mgr2, { scopeType: "tenant", currency: "BDT",
    capMinor: 3000, reason: "আরও বাড়ানো" });
  assert.throws(() => s.approveCap(mgr1, stale.proposalRef),
    (e) => e.code === "FOUR_EYES_REQUIRED");
  assert.equal(s.approveCap(mgr2, stale.proposalRef).cap.capMinor, 2000);
  assert.throws(() => s.approveCap(mgr1, fresh.proposalRef),
    (e) => e.code === "INVALID_STATE"); // মাঝে সংস্করণ বদলেছে
  assert.equal(s.listCaps(dev).caps[0].capMinor, 2000);
});

test("ছাদ কমানো একক কর্মীতে সঙ্গে সঙ্গে; আগের সংরক্ষণ নিষ্পত্ত হয়", async () => {
  const s = make({ actual: 700 }); makeCap(s, { capMinor: 1000 });
  const r = reserve(s, { estimatedMinor: 800 });
  const lowered = s.proposeCap(mgr1, { scopeType: "tenant",
    currency: "BDT", capMinor: 500, reason: "জরুরি কমানো" });
  assert.equal(lowered.status, "applied");
  assert.equal(lowered.cap.capMinor, 500);
  assert.equal(lowered.cap.overCapMinor, 300); // ধরে-রাখা ৮০০ > ৫০০
  assert.throws(() => reserve(s, { estimatedMinor: 1 }),
    (e) => e.code === "CAP_EXCEEDED" && e.details.remainingMinor === 0);
  await s.settle(dev, r.reservationRef); // আগেই অনুমোদিত, আসল ৭০০
  const cap = s.listCaps(dev).caps[0];
  assert.equal(cap.settledMinor, 700);
  assert.equal(cap.overCapMinor, 200);
  assert.equal(cap.alertState, 100);
});

test("provider অসংযুক্ত: নিষ্পত্তি সৎ ৫০৩, খাতা শূন্য, ধরে থাকে", async () => {
  const s = new CostCeilingService(); makeCap(s);
  const r = reserve(s);
  await assert.rejects(() => s.settle(dev, r.reservationRef),
    (e) => e.code === "PROVIDER_UNBOUND" && e.status === 503);
  assert.equal(s.listLedger(dev).total, 0);
  const sum = s.summary(dev).summaries[0];
  assert.equal(sum.settledMinor, 0);
  assert.equal(sum.reservedMinor, 4000);
  assert.equal(sum.providerBound, undefined);
  assert.equal(s.summary(dev).providerBound, false);
  assert.equal(s.listReservations(dev).reservations[0].state, "reserved");
});

test("echo অমিলের প্রতিটি রূপে খাতা শূন্য ও সংরক্ষণ ধরে থাকে", async () => {
  const variants = [
    (req) => ({ verified: false, reservationRef: req.reservationRef,
      currency: "BDT", actualMinor: 10, providerRef: "p1" }),
    (req) => ({ verified: true, reservationRef: req.reservationRef,
      currency: "USD", actualMinor: 10, providerRef: "p1" }),
    (req) => ({ verified: true, reservationRef: req.reservationRef,
      currency: "BDT", actualMinor: 10.5, providerRef: "p1" }),
    (req) => ({ verified: true, reservationRef: req.reservationRef,
      currency: "BDT", actualMinor: 10 }),
    (req) => ({ verified: true, reservationRef: req.reservationRef,
      currency: "BDT", actualMinor: -1, providerRef: "p1" }),
  ];
  for (const port of variants) {
    const s = new CostCeilingService({ providerUsagePort: async (r) => port(r) });
    makeCap(s);
    const r = reserve(s);
    await assert.rejects(() => s.settle(dev, r.reservationRef),
      (e) => e.code === "PROVIDER_ECHO_INVALID");
    assert.equal(s.listLedger(dev).total, 0);
    assert.equal(s.listReservations(dev).reservations[0].state, "reserved");
  }
  const throwing = new CostCeilingService({
    providerUsagePort: async () => { throw new Error("down"); } });
  makeCap(throwing);
  const r = reserve(throwing);
  await assert.rejects(() => throwing.settle(dev, r.reservationRef),
    (e) => e.code === "PROVIDER_UNBOUND");
  assert.equal(throwing.listLedger(dev).total, 0);
});

test("echo সংরক্ষিত সর্বোচ্চের বেশি হলে নিষ্পত্তি থামে, পরে ঠিক echo চলে", async () => {
  let actual = 4001;
  const s = make({ actual: () => actual }); makeCap(s);
  const r = reserve(s); // সর্বোচ্চ ৪০০০
  await assert.rejects(() => s.settle(dev, r.reservationRef),
    (e) => e.code === "ACTUAL_EXCEEDS_RESERVATION"
      && e.details.actualMinor === 4001);
  assert.equal(s.listLedger(dev).total, 0);
  assert.equal(s.listReservations(dev).reservations[0].state, "reserved");
  actual = 4000;
  assert.equal((await s.settle(dev, r.reservationRef)).actualMinor, 4000);
});

test("ছাড়ে জায়গা ফেরে, খরচ লেখা হয় না, ছাড়ের পর নিষ্পত্তি নয়", async () => {
  const s = make(); makeCap(s, { capMinor: 1000 });
  const r = reserve(s, { estimatedMinor: 1000 });
  const released = s.release(dev, r.reservationRef, { reason: "ডাক হয়নি" });
  assert.equal(released.state, "released");
  assert.equal(s.release(dev, r.reservationRef,
    { reason: "আবার" }).duplicate, true);
  assert.equal(s.listCaps(dev).caps[0].remainingMinor, 1000);
  assert.equal(s.listLedger(dev).total, 0);
  await assert.rejects(() => s.settle(dev, r.reservationRef),
    (e) => e.code === "INVALID_STATE");
  assert.throws(() => s.release(dev, r.reservationRef, {}),
    (e) => e.code === "VALIDATION");
});

test("দ্বৈত জমা: একই idempotency-তে একটিই সংরক্ষণ ও একটিই ভুক্তি", async () => {
  const s = make(); makeCap(s);
  const r1 = reserve(s, { idempotencyKey: "call-1" });
  const r2 = reserve(s, { idempotencyKey: "call-1" });
  assert.equal(r2.duplicate, true);
  assert.equal(r2.reservationRef, r1.reservationRef);
  assert.equal(s.listReservations(dev).total, 1);
  assert.throws(() => reserve(s,
    { idempotencyKey: "call-1", estimatedMinor: 1 }),
    (e) => e.code === "INVALID_STATE");
  const e1 = await s.settle(dev, r1.reservationRef);
  const e2 = await s.settle(dev, r1.reservationRef);
  assert.equal(e2.duplicate, true);
  assert.equal(e2.entryRef, e1.entryRef);
  assert.equal(s.listLedger(dev).total, 1);
});

test("শূন্য ছাদ: সব ডাক আটকায়, খরচ ছাড়া সতর্কতা নয়", () => {
  const s = make(); makeCap(s, { capMinor: 0 });
  assert.throws(() => reserve(s, { estimatedMinor: 1 }),
    (e) => e.code === "CAP_EXCEEDED" && e.details.remainingMinor === 0);
  const cap = s.listCaps(dev).caps[0];
  assert.equal(cap.percentBps, 0);
  assert.equal(cap.alertState, null);
  assert.equal(thresholdCrossed(0, 0, 100), false);
  assert.equal(thresholdCrossed(1, 0, 100), true);
  assert.equal(thresholdCrossed(800, 1000, 80), true);
  assert.equal(thresholdCrossed(799, 1000, 80), false);
});

test("যাচাই: ভগ্নাংশ/ঋণাত্মক/ভুল মুদ্রা/স্তর/চাবি-মডেল ছাড়া নয়", () => {
  const s = make();
  const badCaps = [
    { scopeType: "tenant", currency: "BDT", capMinor: 10.5, reason: "x" },
    { scopeType: "tenant", currency: "BDT", capMinor: -1, reason: "x" },
    { scopeType: "tenant", currency: "bdt", capMinor: 10, reason: "x" },
    { scopeType: "user", currency: "BDT", capMinor: 10, reason: "x" },
    { scopeType: "tenant", currency: "BDT", capMinor: 10,
      alertThresholds: [80, 80], reason: "x" },
    { scopeType: "tenant", currency: "BDT", capMinor: 10,
      alertThresholds: [0], reason: "x" },
    { scopeType: "tenant", currency: "BDT", capMinor: 10,
      alertThresholds: [101], reason: "x" },
    { scopeType: "api_key", currency: "BDT", capMinor: 10, reason: "x" },
    { scopeType: "tenant", currency: "BDT", capMinor: 10 },
  ];
  for (const body of badCaps)
    assert.throws(() => s.proposeCap(mgr1, body),
      (e) => e.code === "VALIDATION");
  makeCap(s);
  const badReserves = [
    { currency: "BDT", modelRef: "model-a", estimatedMinor: 10 },
    { currency: "BDT", keyRef: "key-1", estimatedMinor: 10 },
    { currency: "BDT", keyRef: "key-1", modelRef: "model-a",
      estimatedMinor: 0 },
    { currency: "BDT", keyRef: "key-1", modelRef: "model-a",
      estimatedMinor: 1.5 },
    { currency: "BDT", keyRef: "<script>", modelRef: "model-a",
      estimatedMinor: 10 },
  ];
  for (const body of badReserves)
    assert.throws(() => s.reserve(dev, body),
      (e) => e.code === "VALIDATION");
});

test("পর্দা: মোবাইল, একটিমাত্র বদল, বাংলা-ইংরেজি, সৎ খালি অবস্থা", () => {
  const empty = costCeilingScreen({ caps: [], providerBound: false }, "bn");
  assert.equal(empty.layout, "mobile-first");
  assert.equal(empty.languageToggle.count, 1);
  assert.match(empty.emptyLabel, /ছাদ বসানো হয়নি/);
  assert.match(empty.providerLabel, /যুক্ত নয়/);
  const s = make(); makeCap(s, { capMinor: 1000 });
  reserve(s, { estimatedMinor: 800 });
  const bn = costCeilingScreen(s.listCaps(dev), "bn");
  const en = costCeilingScreen(s.listCaps(dev), "en");
  assert.equal(bn.rows[0].alertLabel, "সতর্কতা 80%");
  assert.equal(en.rows[0].alertLabel, "Alert 80%");
  assert.equal(bn.rows[0].amounts[3].amountLabel, "2.00 BDT");
  assert.equal(bn.rows[0].remainingMinor, en.rows[0].remainingMinor);
  assert.match(bn.rows[0].noSpendLabel, /নিষ্পত্ত খরচ নেই/);
  const err = costCeilingErrorScreen("CAP_EXCEEDED", "bn");
  assert.equal(err.languageToggle.count, 1);
  assert.match(err.message, /থামানো হয়েছে/);
  assert.match(costCeilingErrorScreen("CAP_EXCEEDED", "en").message,
    /stopped before/);
});

test("পথ: ছাদ-পর্দা, সংরক্ষণ, নিষ্পত্তি, সতর্কতা, সারাংশ, ত্রুটি", async () => {
  const s = make({ actual: 100 }); makeCap(s, { capMinor: 1000 });
  const handle = createCostCeilingRoutes(s);
  assert.equal(COST_CEILING_ROUTES.length, 13);
  const caps = await handle({ method: "GET",
    path: "/api/developer/cost-ceiling/caps", actor: dev, query: {} });
  assert.equal(caps.status, 200);
  assert.equal(caps.body.screen.languageToggle.count, 1);
  const created = await handle({ method: "POST",
    path: "/api/developer/cost-ceiling/reservations", actor: dev,
    body: { currency: "BDT", keyRef: "key-1", modelRef: "model-a",
      estimatedMinor: 900 } });
  assert.equal(created.status, 201);
  const over = await handle({ method: "POST",
    path: "/api/developer/cost-ceiling/reservations", actor: dev,
    body: { currency: "BDT", keyRef: "key-1", modelRef: "model-a",
      estimatedMinor: 200 } });
  assert.equal(over.status, 409);
  assert.equal(over.body.error.code, "CAP_EXCEEDED");
  assert.match(over.body.error.messages.bn, /ছাদ/);
  assert.ok(over.body.error.messages.en);
  assert.equal(over.body.error.details.remainingMinor, 100);
  const settled = await handle({ method: "POST",
    path: `/api/developer/cost-ceiling/reservations/${created.body.reservationRef}/settle`,
    actor: dev, body: {} });
  assert.equal(settled.status, 200);
  assert.equal(settled.body.actualMinor, 100);
  const alerts = await handle({ method: "GET",
    path: "/api/developer/cost-ceiling/alerts", actor: dev, query: {} });
  assert.equal(alerts.status, 200);
  const summary = await handle({ method: "GET",
    path: "/api/developer/cost-ceiling/summary", actor: dev,
    query: { locale: "en" } });
  assert.equal(summary.body.screen.locale, "en");
  const unknown = await handle({ method: "GET", path: "/nope",
    actor: dev, query: {} });
  assert.equal(unknown.status, 404);
  const wrongMethod = await handle({ method: "DELETE",
    path: "/api/developer/cost-ceiling/caps", actor: dev, query: {} });
  assert.equal(wrongMethod.status, 405);
});

test("সারাংশের সংখ্যা আসল ভুক্তি/সংরক্ষণ গুনে", async () => {
  const s = make({ actual: 100 }); makeCap(s);
  const r1 = reserve(s, { estimatedMinor: 1000 });
  const r2 = reserve(s, { estimatedMinor: 1000 });
  const r3 = reserve(s, { estimatedMinor: 1000 });
  await s.settle(dev, r1.reservationRef);
  s.release(dev, r3.reservationRef, { reason: "ডাক হয়নি" });
  const sum = s.summary(dev).summaries[0];
  assert.equal(sum.settledMinor, 100);
  assert.equal(sum.reservedMinor, 1000);
  assert.equal(sum.ledgerEntries, 1);
  assert.equal(sum.reservationsReserved, 1);
  assert.equal(sum.reservationsSettled, 1);
  assert.equal(sum.reservationsReleased, 1);
  assert.ok(r2.reservationRef);
});

test("kill-switch: নতুন সংরক্ষণ/বাড়ানো বন্ধ, কমানো-ছাড়-নিষ্পত্তি চলে", async () => {
  const s = make({ actual: 100 }); makeCap(s, { capMinor: 1000 });
  const r1 = reserve(s, { estimatedMinor: 500 });
  const r2 = reserve(s, { estimatedMinor: 400 });
  s.writesEnabled = false; // হোস্টের kill-switch
  assert.throws(() => reserve(s, { estimatedMinor: 1 }),
    (e) => e.code === "MODULE_DISABLED" && e.status === 503);
  assert.throws(() => s.proposeCap(mgr1, { scopeType: "tenant",
    currency: "BDT", capMinor: 2000, reason: "বাড়ানো" }),
    (e) => e.code === "MODULE_DISABLED");
  assert.equal(s.proposeCap(mgr1, { scopeType: "tenant", currency: "BDT",
    capMinor: 900, reason: "কমানো" }).status, "applied");
  assert.equal((await s.settle(dev, r1.reservationRef)).actualMinor, 100);
  assert.equal(s.release(dev, r2.reservationRef,
    { reason: "ডাক হয়নি" }).state, "released");
  assert.equal(s.listCaps(dev).total, 1); // পাঠ চলে
});

test("মাইগ্রেশন: RLS+FORCE, down, provider-প্রমাণ ছাড়া settled নয়", () => {
  const up = readFileSync(new URL(
    "../migrations/0001_cost_ceiling.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_cost_ceiling.down.sql", import.meta.url), "utf8");
  for (const table of ["cost_cap_proposals", "cost_caps",
    "cost_reservations", "cost_usage_ledger", "cost_alert_events",
    "cost_audit"]) {
    assert.match(up, new RegExp(`CREATE TABLE ${table}`));
    assert.match(up, new RegExp(
      `ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`));
    assert.match(up, new RegExp(
      `ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`));
    assert.match(down, new RegExp(`DROP TABLE IF EXISTS ${table}`));
  }
  assert.match(up, /NOT applied to any live database/);
  assert.match(up, /actual_minor <= estimated_minor/);
  assert.match(up, /provider_ref IS NOT NULL/);
  assert.doesNotMatch(up, /timestamptz|created_at/);
  assert.match(errorMessages("CAP_EXCEEDED").bn, /ছাদ/);
  assert.ok(admin.actorId);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { CostCeilingService, ERROR_TEXT, errorMessages }
  from "../index.js";

const mgr1 = { tenantId: "t1", actorId: "mgr1", role: "cost_manager" };
const mgr2 = { tenantId: "t1", actorId: "mgr2", role: "cost_manager" };
const admin = { tenantId: "t1", actorId: "root1", role: "super_admin" };
const dev = { tenantId: "t1", actorId: "dev1", role: "developer" };
const dev2 = { tenantId: "t1", actorId: "dev2", role: "developer" };
const otherMgr = { tenantId: "t2", actorId: "mgr9", role: "cost_manager" };
const otherDev = { tenantId: "t2", actorId: "dev9", role: "developer" };
const make = (opts = {}) => new CostCeilingService({
  providerUsagePort: async (req) => ({ verified: true,
    reservationRef: req.reservationRef, currency: req.currency,
    actualMinor: 100, providerRef: "prov-1" }),
  ...opts });
const makeCap = (s, over = {}) => {
  const p = s.proposeCap(mgr1, { scopeType: "tenant", currency: "BDT",
    capMinor: 10000, reason: "প্রথম ছাদ", ...over });
  return s.approveCap(mgr2, p.proposalRef);
};
const reserve = (s, actor = dev, over = {}) => s.reserve(actor,
  { currency: "BDT", keyRef: "key-1", modelRef: "model-a",
    estimatedMinor: 1000, ...over });

test("ভাড়াটে বিচ্ছিন্নতা: অন্যের ছাদ/সংরক্ষণ/খাতা/অডিট দেখা যায় না", async () => {
  const s = make(); makeCap(s);
  const r = reserve(s);
  await s.settle(dev, r.reservationRef);
  assert.equal(s.listCaps(otherDev).total, 0);
  assert.equal(s.listLedger(otherDev).total, 0);
  assert.equal(s.listReservations(otherDev).total, 0);
  assert.deepEqual(s.summary(otherDev).summaries, []);
  assert.equal(s.auditTrail(otherMgr).total, 0);
  await assert.rejects(() => s.settle(otherDev, r.reservationRef),
    (e) => e.code === "NOT_FOUND");
  assert.throws(() => s.release(otherDev, r.reservationRef,
    { reason: "x" }), (e) => e.code === "NOT_FOUND");
  // অন্য ভাড়াটের ছাদ থাকলেও এই ভাড়াটের খরচে তা ধরা হয় না।
  assert.throws(() => reserve(s, otherDev),
    (e) => e.code === "CAP_NOT_CONFIGURED");
});

test("অন্য ভাড়াটের প্রস্তাব অনুমোদন/প্রত্যাখ্যান হয় না", () => {
  const s = make();
  const p = s.proposeCap(mgr1, { scopeType: "tenant", currency: "BDT",
    capMinor: 1000, reason: "ছাদ" });
  assert.throws(() => s.approveCap(otherMgr, p.proposalRef),
    (e) => e.code === "NOT_FOUND");
  assert.throws(() => s.rejectCap(otherMgr, p.proposalRef),
    (e) => e.code === "NOT_FOUND");
  assert.equal(s.listCaps(mgr1).pendingProposals.length, 1);
});

test("ভূমিকা: ডেভেলপার ছাদ বসাতে/অডিট/পরিসংখ্যান পান না", () => {
  const s = make(); makeCap(s);
  assert.throws(() => s.proposeCap(dev, { scopeType: "tenant",
    currency: "BDT", capMinor: 999999, reason: "নিজের ছাদ বাড়াই" }),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.auditTrail(dev), (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.stats(mgr1), (e) => e.code === "FORBIDDEN");
  assert.equal(s.stats(admin).caps, 1);
  for (const actor of [null, {}, { tenantId: "t1", actorId: "x" },
    { tenantId: "t1", actorId: "x", role: "visitor" },
    { tenantId: "t1", actorId: "x", role: "finance_manager" }])
    assert.throws(() => s.listCaps(actor), (e) => e.code === "FORBIDDEN");
});

test("দেহে পরিচয়/আসল খরচ/paid পাঠানোই যায় না", async () => {
  const s = make(); makeCap(s);
  for (const field of ["tenantId", "actorId", "role", "isAdmin",
    "actualMinor", "spentMinor", "verified", "paid", "providerRef",
    "remainingMinor", "status"])
    assert.throws(() => reserve(s, dev, { [field]: "t2" }),
      (e) => e.code === "FORBIDDEN_FIELD", field);
  const r = reserve(s);
  await assert.rejects(() => s.settle(dev, r.reservationRef,
    { actualMinor: 1 }), (e) => e.code === "FORBIDDEN_FIELD");
  assert.throws(() => s.proposeCap(mgr1, { scopeType: "tenant",
    currency: "BDT", capMinor: 1, reason: "x", approverId: "mgr2" }),
    (e) => e.code === "FORBIDDEN_FIELD");
  assert.equal(s.listLedger(dev).total, 0);
});

test("একই ভাড়াটের অন্য ডেভেলপার: সংরক্ষণ/খাতা/চাবি-ছাদ আড়াল", async () => {
  const s = make(); makeCap(s);
  makeCap(s, { scopeType: "api_key", scopeRef: "key-1", capMinor: 5000 });
  const r = reserve(s);
  await assert.rejects(() => s.settle(dev2, r.reservationRef),
    (e) => e.code === "NOT_FOUND");
  assert.throws(() => s.release(dev2, r.reservationRef, { reason: "x" }),
    (e) => e.code === "NOT_FOUND");
  await s.settle(dev, r.reservationRef);
  assert.equal(s.listLedger(dev2).total, 0);
  assert.equal(s.listReservations(dev2).total, 0);
  // ডেভেলপার চাবি-স্তরের ছাদ তালিকায় দেখেন না, কর্মী দেখেন।
  assert.deepEqual(s.listCaps(dev).caps.map((c) => c.scopeType), ["tenant"]);
  assert.equal(s.listCaps(mgr1).caps.length, 2);
  assert.equal(s.alerts(dev).alerts.every(
    (x) => x.scopeType !== "api_key"), true);
});

test("ঝড়-ডাক: ছাদের বেশি সংরক্ষণ একটিও পাস করে না", () => {
  const s = make(); makeCap(s, { capMinor: 1000 });
  let ok = 0, blocked = 0;
  for (let i = 0; i < 20; i++) {
    try { reserve(s, dev, { estimatedMinor: 100 }); ok += 1; }
    catch (e) {
      assert.equal(e.code, "CAP_EXCEEDED"); blocked += 1;
    }
  }
  assert.equal(ok, 10);
  assert.equal(blocked, 10);
  const cap = s.listCaps(mgr1).caps[0];
  assert.equal(cap.committedMinor, 1000);
  assert.equal(cap.remainingMinor, 0);
});

test("echo ছদ্মবেশ: ভাড়াটে/চাবি/মডেল/সংরক্ষণ অমিলে নিষ্পত্তি নয়", async () => {
  const spoofs = [
    { tenantId: "t2" }, { keyRef: "key-other" },
    { modelRef: "model-other" }, { reservationRef: "res_other" },
  ];
  for (const spoof of spoofs) {
    const s = new CostCeilingService({
      providerUsagePort: async (req) => ({ verified: true,
        reservationRef: req.reservationRef, currency: req.currency,
        actualMinor: 100, providerRef: "prov-1", ...spoof }) });
    makeCap(s);
    const r = reserve(s);
    await assert.rejects(() => s.settle(dev, r.reservationRef),
      (e) => e.code === "PROVIDER_ECHO_INVALID");
    assert.equal(s.listLedger(dev).total, 0);
    assert.equal(s.listReservations(dev).reservations[0].state, "reserved");
  }
});

test("four-eyes ভূমিকা বদলেও: একই ব্যক্তি super_admin হয়েও নয়", () => {
  const s = make();
  const p = s.proposeCap(mgr1, { scopeType: "tenant", currency: "BDT",
    capMinor: 1000, reason: "ছাদ" });
  assert.throws(() => s.approveCap(
    { tenantId: "t1", actorId: "mgr1", role: "super_admin" }, p.proposalRef),
    (e) => e.code === "FOUR_EYES_REQUIRED");
  assert.equal(s.approveCap(admin, p.proposalRef).status, "approved");
});

test("ছাদ এড়ানো নয়: অন্য ভাড়াটের scopeRef ও চাবি/মডেল বাদ দেওয়া", () => {
  const s = make(); makeCap(s);
  assert.throws(() => s.proposeCap(mgr1, { scopeType: "tenant",
    scopeRef: "t2", currency: "BDT", capMinor: 1, reason: "অন্যের" }),
    (e) => e.code === "VALIDATION");
  makeCap(s, { scopeType: "api_key", scopeRef: "key-1", capMinor: 100 });
  assert.throws(() => s.reserve(dev, { currency: "BDT",
    modelRef: "model-a", estimatedMinor: 5000 }),
    (e) => e.code === "VALIDATION");
  assert.throws(() => s.reserve(dev, { currency: "BDT", keyRef: "key-1",
    estimatedMinor: 5000 }), (e) => e.code === "VALIDATION");
  // বিশাল আনুমানিকও ছাদ পেরোতে পারে না।
  assert.throws(() => reserve(s, dev, { estimatedMinor: 1000000000000 }),
    (e) => e.code === "CAP_EXCEEDED");
});

test("অডিটে অস্বীকৃতি/অসংযুক্ত থাকে; পরিসংখ্যান সৎ ০/০/০", async () => {
  const s = new CostCeilingService(); makeCap(s, { capMinor: 100 });
  assert.throws(() => reserve(s, dev, { estimatedMinor: 200 }),
    (e) => e.code === "CAP_EXCEEDED");
  const r = reserve(s, dev, { estimatedMinor: 100 });
  await assert.rejects(() => s.settle(dev, r.reservationRef),
    (e) => e.code === "PROVIDER_UNBOUND");
  const audit = s.auditTrail(mgr1);
  assert.equal(audit.auditChain, false);
  assert.ok(audit.audit.some((x) => x.outcome === "cap_exceeded"));
  assert.ok(audit.audit.some((x) => x.outcome === "unbound"));
  assert.ok(audit.audit.every((x) => x.tenantId === "t1"));
  const stats = s.stats(admin);
  assert.equal(stats.providerBound, false);
  assert.equal(stats.ledgerEntries, 0);
  assert.deepEqual([stats.customers, stats.revenue, stats.pilot], [0, 0, 0]);
});

test("সব ত্রুটি-বার্তা বাংলা ও ইংরেজিতে, অস্তিত্ব ফাঁস নয়", () => {
  for (const [code, text] of Object.entries(ERROR_TEXT)) {
    assert.ok(text.bn.length > 3, code);
    assert.ok(text.en.length > 3, code);
    assert.deepEqual(errorMessages(code), text);
  }
  assert.doesNotMatch(errorMessages("NOT_FOUND").bn, /t2|অন্য ভাড়াটে/);
  assert.ok(errorMessages("UNKNOWN_CODE").bn);
});

test("একসঙ্গে দুই settle: একটিই ভুক্তি, মাঝপথে release নয়", async () => {
  let releasePort;
  const s = new CostCeilingService({
    providerUsagePort: (req) => new Promise((resolve) => {
      releasePort = () => resolve({ verified: true,
        reservationRef: req.reservationRef, currency: req.currency,
        actualMinor: 100, providerRef: "prov-1" });
    }) });
  makeCap(s);
  const r = reserve(s);
  const first = s.settle(dev, r.reservationRef);
  await assert.rejects(() => s.settle(dev, r.reservationRef),
    (e) => e.code === "INVALID_STATE");
  assert.throws(() => s.release(dev, r.reservationRef, { reason: "x" }),
    (e) => e.code === "INVALID_STATE");
  releasePort();
  assert.equal((await first).actualMinor, 100);
  assert.equal(s.listLedger(dev).total, 1);
});

test("সতর্কতা দুর্বল করা four-eyes; কমানোতে পুরোনো স্তর থাকে", () => {
  const s = make();
  makeCap(s, { capMinor: 1000, alertThresholds: [50, 80, 100] });
  const weaken = s.proposeCap(mgr1, { scopeType: "tenant",
    currency: "BDT", capMinor: 1000, alertThresholds: [100],
    reason: "সতর্কতা কমাই" });
  assert.equal(weaken.status, "pending"); // সমান ছাদ হলেও অনুমোদন লাগবে
  assert.throws(() => s.approveCap(mgr1, weaken.proposalRef),
    (e) => e.code === "FOUR_EYES_REQUIRED");
  s.rejectCap(mgr2, weaken.proposalRef);
  const lowered = s.proposeCap(mgr1, { scopeType: "tenant",
    currency: "BDT", capMinor: 500, alertThresholds: [100],
    reason: "জরুরি কমানো" });
  assert.equal(lowered.status, "applied");
  assert.equal(lowered.thresholdsRetained, true);
  assert.deepEqual(lowered.cap.alertThresholds, [50, 80, 100]);
});

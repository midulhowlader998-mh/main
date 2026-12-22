import { test } from "node:test";
import assert from "node:assert/strict";
import { AlertingService, createAlertingRoutes } from "../index.js";

const mgr = { tenantId: "t1", actorId: "mgr1", role: "ops_manager" };
const op = { tenantId: "t1", actorId: "op1", role: "ops_operator" };
const admin = { tenantId: "t1", actorId: "root1", role: "super_admin" };
const otherMgr = { tenantId: "t2", actorId: "mgr9", role: "ops_manager" };
const otherOp = { tenantId: "t2", actorId: "op9", role: "ops_operator" };
const make = (value = 1500) => new AlertingService({
  signalPort: async (req) => ({ verified: true, ruleKey: req.ruleKey,
    signalType: req.signalType, sourceRef: req.sourceRef, value }) });
const rule = (s, actor = mgr) => s.upsertRule(actor, "api-errors", {
  name: "API ত্রুটি", signalType: "error_rate_bps", sourceRef: "api-main",
  warningThreshold: 500, criticalThreshold: 1000, enabled: true,
  reason: "নিয়ম" }).rule;

test("ভুয়া সতর্কতা: দেহে মান/গুরুত্ব/অবস্থা পাঠানোই যায় না", async () => {
  const s = make(0); // আসল সংকেত ঠিক আছে
  rule(s);
  for (const body of [{ value: 99999 }, { signalValue: 99999 },
    { severity: "critical" }, { state: "firing" },
    { delivered: true }, { providerRef: "fake" }, { verified: true }]) {
    await assert.rejects(s.evaluate(op, "api-errors", body),
      (e) => e.code === "FORBIDDEN_FIELD");
  }
  assert.equal((await s.evaluate(op, "api-errors")).state, "ok");
  assert.equal(s.listAlerts(op).total, 0);
});

test("পরিচয় ছদ্মবেশ: দেহে ভাড়াটে/অভিনেতা/ভূমিকা নয়", async () => {
  const s = make();
  for (const body of [{ tenantId: "t2" }, { actorId: "root1" },
    { role: "super_admin" }, { isAdmin: true }]) {
    assert.throws(() => s.upsertRule(mgr, "api-errors", {
      name: "x", signalType: "error_rate_bps", sourceRef: "api-main",
      warningThreshold: 500, criticalThreshold: 1000, enabled: true,
      reason: "নিয়ম", ...body }), (e) => e.code === "FORBIDDEN_FIELD");
  }
  rule(s);
  const fired = await s.evaluate(op, "api-errors");
  assert.throws(() => s.acknowledge(op, fired.alert.alertRef,
    { ackedBy: "root1" }), (e) => e.code === "FORBIDDEN_FIELD");
  assert.equal(s.listAlerts(op).alerts[0].ackedBy, null);
});

test("অন্য ভাড়াটে: নিয়ম/সতর্কতা/অডিট কিছুই দেখা বা ছোঁয়া যায় না", async () => {
  const s = make();
  rule(s);
  const fired = await s.evaluate(op, "api-errors");
  assert.equal(s.listRules(otherOp).total, 0);
  assert.equal(s.listAlerts(otherOp).total, 0);
  assert.equal(s.health(otherOp).total, 0);
  assert.equal(s.summary(otherOp).alerts, 0);
  await assert.rejects(s.evaluate(otherOp, "api-errors"),
    (e) => e.code === "NOT_FOUND");
  assert.throws(() => s.alertDetail(otherOp, fired.alert.alertRef),
    (e) => e.code === "NOT_FOUND");
  assert.throws(() => s.acknowledge(otherOp, fired.alert.alertRef),
    (e) => e.code === "NOT_FOUND");
  await assert.rejects(s.escalate(otherOp, fired.alert.alertRef,
    { reason: "x" }), (e) => e.code === "NOT_FOUND");
  assert.throws(() => s.resolve(otherOp, fired.alert.alertRef,
    { reason: "x" }), (e) => e.code === "NOT_FOUND");
  // একই ruleKey অন্য ভাড়াটেতে আলাদা নিয়ম, আসলটি অক্ষত
  rule(s, otherMgr);
  assert.equal(s.listRules(op).rules[0].version, 1);
  assert.equal(s.auditTrail(otherMgr).audit
    .every((r) => r.tenantId === "t2"), true);
});

test("নিয়ম বদল শুধু ব্যবস্থাপক: পরিচালক সীমা শিথিল/বন্ধ করতে পারেন না", () => {
  const s = make();
  assert.throws(() => rule(s, op), (e) => e.code === "FORBIDDEN");
  rule(s);
  assert.throws(() => s.upsertRule(op, "api-errors", {
    name: "API ত্রুটি", signalType: "error_rate_bps",
    sourceRef: "api-main", warningThreshold: 999999,
    criticalThreshold: 9999999, enabled: false, expectedVersion: 1,
    reason: "নীরব করা" }), (e) => e.code === "FORBIDDEN");
  assert.equal(s.listRules(op).rules[0].enabled, true);
  assert.equal(s.listRules(op).rules[0].warningThreshold, 500);
});

test("অজানা ভূমিকা ও ভাঙা পরিচয় সব পথে প্রত্যাখ্যাত", async () => {
  const s = make();
  rule(s);
  for (const actor of [
    { tenantId: "t1", actorId: "u1", role: "member" },
    { tenantId: "t1", actorId: "u1", role: "visitor" },
    { tenantId: "", actorId: "u1", role: "ops_manager" },
    { tenantId: "t1", actorId: "", role: "ops_manager" },
    null, undefined]) {
    assert.throws(() => s.listAlerts(actor),
      (e) => e.code === "FORBIDDEN" && e.status === 403);
    await assert.rejects(s.evaluate(actor, "api-errors"),
      (e) => e.code === "FORBIDDEN");
  }
});

test("অডিট শুধু ব্যবস্থাপক, পরিসংখ্যান শুধু super_admin", () => {
  const s = make();
  rule(s);
  assert.throws(() => s.auditTrail(op), (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.stats(mgr), (e) => e.code === "FORBIDDEN");
  assert.equal(s.stats(admin).rules, 1);
});

test("সংকেত ছদ্মবেশ: অন্য ভাড়াটে/নিয়ম/উৎসের echo unknown", async () => {
  for (const echo of [
    { verified: true, tenantId: "t2", signalType: "error_rate_bps",
      sourceRef: "api-main", value: 0 },
    { verified: true, ruleKey: "other", signalType: "error_rate_bps",
      sourceRef: "api-main", value: 0 },
    { verified: false, signalType: "error_rate_bps",
      sourceRef: "api-main", value: 0 },
    { verified: true, signalType: "error_rate_bps",
      sourceRef: "api-main", value: -5 },
    { verified: true, signalType: "error_rate_bps",
      sourceRef: "api-main", value: 1.5 },
    { verified: true, signalType: "latency_ms",
      sourceRef: "api-main", value: 0 }]) {
    const s = new AlertingService({ signalPort: async () => echo });
    rule(s);
    const r = await s.evaluate(op, "api-errors");
    assert.equal(r.state, "unknown"); // সুস্থ সাজানো নয়
    assert.equal(r.value, null);
    assert.equal(s.listAlerts(op).total, 0);
  }
});

test("জানানো ছদ্মবেশ: অন্য সতর্কতার প্রমাণে sent নয়", async () => {
  const s = new AlertingService({
    signalPort: async (req) => ({ verified: true,
      signalType: req.signalType, sourceRef: req.sourceRef, value: 1500 }),
    notificationPort: async () => ({ delivered: true,
      providerRef: "prov-x", alertRef: "alr_other", channel: "email" }) });
  rule(s);
  const fired = await s.evaluate(op, "api-errors");
  assert.equal(fired.notificationAttempts[0].state, "failed");
  assert.equal(s.summary(op).notificationsSent, 0);
});

test("খোলা সতর্কতায় সংকেত/উৎস বদলে dedup ভাঙা যায় না", async () => {
  const s = make();
  rule(s);
  await s.evaluate(op, "api-errors");
  assert.throws(() => s.upsertRule(mgr, "api-errors", {
    name: "API ত্রুটি", signalType: "latency_ms", sourceRef: "api-main",
    warningThreshold: 500, criticalThreshold: 1000, enabled: true,
    expectedVersion: 1, reason: "বদল" }),
    (e) => e.code === "INVALID_STATE");
  assert.equal(s.listRules(op).rules[0].signalType, "error_rate_bps");
});

test("একসঙ্গে দুই মূল্যায়নে একটিই সতর্কতা", async () => {
  let release;
  const gate = new Promise((res) => { release = res; });
  const s = new AlertingService({ signalPort: async (req) => {
    await gate;
    return { verified: true, signalType: req.signalType,
      sourceRef: req.sourceRef, value: 1500 };
  } });
  rule(s);
  const first = s.evaluate(op, "api-errors");
  await assert.rejects(s.evaluate(op, "api-errors"),
    (e) => e.code === "INVALID_STATE");
  release();
  assert.equal((await first).state, "critical");
  assert.equal(s.listAlerts(op).total, 1);
});

test("ঝড়-মূল্যায়ন: ২০ বার ছুঁলেও একটিই খোলা সতর্কতা", async () => {
  const s = make(2000);
  rule(s);
  for (let i = 0; i < 20; i++) await s.evaluate(op, "api-errors");
  assert.equal(s.listAlerts(op).total, 1);
  assert.equal(s.listAlerts(op).alerts[0].occurrenceCount, 20);
  assert.equal(s.summary(op).notificationsNotSent, 1);
});

test("নামে HTML ঢোকানো যায় না, পর্দায় escape হয়", async () => {
  const s = make();
  assert.throws(() => s.upsertRule(mgr, "api-errors", {
    name: "<script>alert(1)</script>", signalType: "error_rate_bps",
    sourceRef: "api-main", warningThreshold: 500,
    criticalThreshold: 1000, enabled: true, reason: "নিয়ম" }),
    (e) => e.code === "VALIDATION");
  assert.equal(s.listRules(op).total, 0);
});

test("পথে সরাসরি আক্রমণ: ভূমিকা দেহ থেকে নয়, অন্যের সতর্কতা ৪০৪", async () => {
  const s = make();
  rule(s);
  const fired = await s.evaluate(op, "api-errors");
  const handle = createAlertingRoutes(s);
  const put = await handle({ method: "PUT",
    path: "/api/admin/platform/alerting/rules/api-errors", actor: op,
    body: { name: "x", signalType: "error_rate_bps",
      sourceRef: "api-main", warningThreshold: 999999,
      criticalThreshold: 9999999, enabled: false, expectedVersion: 1,
      reason: "নীরব" } });
  assert.equal(put.status, 403);
  const ack = await handle({ method: "POST",
    path: `/api/platform/alerting/alerts/${fired.alert.alertRef}/ack`,
    actor: otherOp, body: {} });
  assert.equal(ack.status, 404);
  assert.equal(s.listAlerts(op).alerts[0].state, "firing");
  const noActor = await handle({ method: "GET",
    path: "/api/platform/alerting/alerts" });
  assert.equal(noActor.status, 403);
});

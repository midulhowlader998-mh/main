import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { AlertingService, ALERTING_ROUTES, severityFor,
  alertingScreen, alertingErrorScreen, createAlertingRoutes,
  errorMessages } from "../index.js";

const mgr = { tenantId: "t1", actorId: "mgr1", role: "ops_manager" };
const op = { tenantId: "t1", actorId: "op1", role: "ops_operator" };
const admin = { tenantId: "t1", actorId: "root1", role: "super_admin" };
// সংকেতের মান পরীক্ষা-নিয়ন্ত্রিত, কিন্তু সবসময় port দিয়েই আসে।
const make = (opts = {}) => {
  const box = { value: opts.value ?? 0 };
  const { value, ...rest } = opts;
  const service = new AlertingService({
    signalPort: async (req) => ({ verified: true, ruleKey: req.ruleKey,
      signalType: req.signalType, sourceRef: req.sourceRef,
      value: typeof box.value === "function" ? box.value(req) : box.value }),
    ...rest });
  return { service, box };
};
const rule = (s, over = {}) => s.upsertRule(mgr, "api-errors", {
  name: "API ত্রুটির হার", signalType: "error_rate_bps",
  sourceRef: "api-main", warningThreshold: 500, criticalThreshold: 1000,
  enabled: true, reason: "প্রথম নিয়ম", ...over }).rule;

test("নিয়ম ঘোষণামূলক: সীমা, মাধ্যম, সংস্করণ ও তালিকা", () => {
  const { service: s } = make();
  const r = rule(s);
  assert.equal(r.version, 1);
  assert.deepEqual(r.channels, ["email"]);
  assert.equal(r.requiredSamples, 1);
  assert.equal(r.lastOutcome, "unknown"); // মূল্যায়ন হয়নি = অজানা
  assert.equal(r.lastValue, null);
  const updated = s.upsertRule(mgr, "api-errors", {
    name: "API ত্রুটির হার", signalType: "error_rate_bps",
    sourceRef: "api-main", warningThreshold: 400,
    criticalThreshold: 900, channels: ["email", "push"],
    requiredSamples: 2, enabled: true, expectedVersion: 1,
    reason: "কড়া করা" });
  assert.equal(updated.created, false);
  assert.equal(updated.rule.version, 2);
  assert.equal(s.listRules(op).total, 1);
  assert.equal(s.listRules(op).signalBound, true);
  assert.equal(s.listRules(op).notificationBound, false);
});

test("ভুল সীমা ও পুরোনো সংস্করণে নিয়ম বদলায় না", () => {
  const { service: s } = make();
  for (const over of [{ warningThreshold: 1000 },
    { warningThreshold: 0 }, { criticalThreshold: 500.5 },
    { signalType: "user_tracking" }, { channels: ["pigeon"] },
    { channels: ["email", "email"] }, { requiredSamples: 0 },
    { enabled: "yes" }, { reason: "" }]) {
    assert.throws(() => rule(s, over), (e) => e.code === "VALIDATION");
  }
  rule(s);
  assert.throws(() => s.upsertRule(mgr, "api-errors", {
    name: "x", signalType: "error_rate_bps", sourceRef: "api-main",
    warningThreshold: 400, criticalThreshold: 900, enabled: true,
    reason: "পুরোনো" }), (e) => e.code === "VERSION_CONFLICT"
    && e.details.currentVersion === 1);
  assert.equal(s.listRules(op).rules[0].warningThreshold, 500);
});

test("সীমার সীমানা: ঠিক সীমায় ছোঁয়, এক কমে নয়", async () => {
  assert.equal(severityFor(499, 500, 1000), null);
  assert.equal(severityFor(500, 500, 1000), "warning");
  assert.equal(severityFor(999, 500, 1000), "warning");
  assert.equal(severityFor(1000, 500, 1000), "critical");
  const { service: s, box } = make();
  rule(s);
  box.value = 499;
  assert.equal((await s.evaluate(op, "api-errors")).state, "ok");
  box.value = 500;
  const fired = await s.evaluate(op, "api-errors");
  assert.equal(fired.state, "warning");
  assert.equal(fired.alert.thresholdValue, 500);
  assert.equal(fired.alert.occurrenceCount, 1);
});

test("সংকেত অসংযুক্ত: unknown, মান null, সতর্কতা নয়, সুস্থও নয়", async () => {
  const s = new AlertingService();
  rule(s);
  const r = await s.evaluate(op, "api-errors");
  assert.equal(r.state, "unknown");
  assert.equal(r.value, null);
  assert.equal(r.reason, "signal_unbound");
  assert.equal(r.alert, null);
  assert.equal(s.listAlerts(op).total, 0);
  const health = s.health(op);
  assert.equal(health.health[0].state, "unknown");
  assert.equal(health.health[0].value, null);
  assert.equal(health.unknown, 1);
  assert.equal(s.summary(op).unknownRules, 1);
});

test("অমিল সংকেতে unknown: খোলা সতর্কতা বন্ধ হয় না", async () => {
  const { service: s, box } = make();
  rule(s);
  box.value = 1500;
  const fired = await s.evaluate(op, "api-errors");
  box.value = () => { throw new Error("down"); };
  const r = await s.evaluate(op, "api-errors");
  assert.equal(r.state, "unknown");
  assert.equal(r.alert.alertRef, fired.alert.alertRef);
  assert.equal(r.alert.state, "firing");
  // ভুল উৎসের echo-ও unknown
  const s2 = new AlertingService({ signalPort: async () => ({
    verified: true, signalType: "error_rate_bps",
    sourceRef: "other", value: 0 }) });
  rule(s2);
  assert.equal((await s2.evaluate(op, "api-errors")).state, "unknown");
  assert.equal(s2.health(op).health[0].value, null);
});

test("dedup: বারবার ছুঁলে একই সতর্কতা, ঘটনা বাড়ে, জানানো বাড়ে না", async () => {
  const { service: s, box } = make();
  rule(s, { channels: ["email", "sms"] });
  box.value = 600;
  const first = await s.evaluate(op, "api-errors");
  box.value = 700;
  const second = await s.evaluate(op, "api-errors");
  box.value = 650;
  const third = await s.evaluate(op, "api-errors");
  assert.equal(second.alert.alertRef, first.alert.alertRef);
  assert.equal(third.alert.occurrenceCount, 3);
  assert.equal(third.alert.peakValue, 700);
  assert.equal(third.alert.lastValue, 650);
  assert.deepEqual(second.notificationAttempts, []);
  assert.equal(s.listAlerts(op).total, 1);
  assert.equal(s.alertDetail(op, first.alert.alertRef)
    .notifications.length, 2); // শুধু প্রথমবার, দুই মাধ্যমে
});

test("গুরুত্ব বাড়লে একই সতর্কতা ঊর্ধ্বে ও আবার জানানো", async () => {
  const { service: s, box } = make();
  rule(s);
  box.value = 600;
  const first = await s.evaluate(op, "api-errors");
  box.value = 2000;
  const up = await s.evaluate(op, "api-errors");
  assert.equal(up.alert.alertRef, first.alert.alertRef);
  assert.equal(up.alert.severity, "critical");
  assert.equal(up.alert.thresholdValue, 1000);
  assert.equal(up.alert.escalationLevel, 1);
  assert.equal(up.notificationAttempts.length, 1);
  assert.equal(up.notificationAttempts[0].state, "not_sent");
  box.value = 700; // নেমে এলেও খোলা থাকে, গুরুত্বের শীর্ষ থাকে
  const down = await s.evaluate(op, "api-errors");
  assert.equal(down.alert.state, "firing");
  assert.equal(down.alert.severity, "critical");
  assert.equal(down.alert.currentSeverity, "warning");
});

test("মান নামলে নিজে বন্ধ, আবার ছুঁলে নতুন সতর্কতা", async () => {
  const { service: s, box } = make();
  rule(s);
  box.value = 600;
  const first = await s.evaluate(op, "api-errors");
  box.value = 100;
  const ok = await s.evaluate(op, "api-errors");
  assert.equal(ok.state, "ok");
  assert.equal(ok.alert.state, "resolved");
  assert.equal(ok.alert.resolution, "signal_recovered");
  box.value = 600;
  const again = await s.evaluate(op, "api-errors");
  assert.notEqual(again.alert.alertRef, first.alert.alertRef);
  assert.equal(s.listAlerts(op).total, 2);
  assert.equal(s.listAlerts(op, { state: "resolved" }).total, 1);
});

test("প্রয়োজনীয় নমুনা: একবারের ঝলকে সতর্কতা নয়", async () => {
  const { service: s, box } = make();
  rule(s, { requiredSamples: 3 });
  box.value = 600;
  assert.equal((await s.evaluate(op, "api-errors")).state, "pending_breach");
  assert.equal((await s.evaluate(op, "api-errors")).pendingCount, 2);
  box.value = 100; // মাঝে ঠিক হলে গণনা নতুন করে
  await s.evaluate(op, "api-errors");
  box.value = 600;
  await s.evaluate(op, "api-errors");
  await s.evaluate(op, "api-errors");
  const fired = await s.evaluate(op, "api-errors");
  assert.equal(fired.state, "warning");
  assert.equal(fired.alert.occurrenceCount, 3);
});

test("জানানো অসংযুক্ত: not_sent, sent সাজানো নয়, সতর্কতা জ্বলে", async () => {
  const { service: s, box } = make();
  rule(s, { channels: ["email", "push"] });
  box.value = 1500;
  const fired = await s.evaluate(op, "api-errors");
  assert.deepEqual(fired.notificationAttempts.map((n) => n.state),
    ["not_sent", "not_sent"]);
  assert.equal(fired.alert.lastNotificationState, "not_sent");
  const sum = s.summary(op);
  assert.equal(sum.notificationsNotSent, 2);
  assert.equal(sum.notificationsSent, 0);
  assert.equal(sum.critical, 1);
});

test("জানানোর port প্রমাণ দিলে sent, ব্যর্থ হলে failed", async () => {
  const sent = [];
  const { service: s, box } = make({ notificationPort: async (req) => {
    sent.push(req);
    return { delivered: true, providerRef: "prov-1",
      alertRef: req.alertRef, channel: req.channel };
  } });
  rule(s);
  box.value = 1500;
  const fired = await s.evaluate(op, "api-errors");
  assert.equal(fired.notificationAttempts[0].state, "sent");
  assert.equal(fired.notificationAttempts[0].providerRef, "prov-1");
  // পেলোডে গোপন/ব্যবহারকারীর তথ্য নেই
  assert.deepEqual(Object.keys(sent[0]).sort(),
    ["alertRef", "channel", "eventType", "severity", "signalType",
      "sourceRef", "tenantId", "threshold", "value"]);
  const bad = make({ notificationPort: async () => {
    throw new Error("smtp down");
  } });
  rule(bad.service);
  bad.box.value = 1500;
  const failed = await bad.service.evaluate(op, "api-errors");
  assert.equal(failed.notificationAttempts[0].state, "failed");
  assert.equal(failed.alert.state, "firing"); // তবু জ্বলে
  const noProof = make({ notificationPort: async () =>
    ({ delivered: true }) }); // providerRef ছাড়া sent নয়
  rule(noProof.service);
  noProof.box.value = 1500;
  assert.equal((await noProof.service.evaluate(op, "api-errors"))
    .notificationAttempts[0].state, "failed");
});

test("স্বীকার: নথি থাকে, দ্বিতীয়বার duplicate, বন্ধে নয়", async () => {
  const { service: s, box } = make();
  rule(s);
  box.value = 600;
  const fired = await s.evaluate(op, "api-errors");
  const ack = s.acknowledge(op, fired.alert.alertRef, { note: "দেখছি" });
  assert.equal(ack.alert.state, "acknowledged");
  assert.equal(ack.alert.ackedBy, "op1");
  assert.equal(s.acknowledge(mgr, fired.alert.alertRef).duplicate, true);
  assert.equal(s.alertDetail(op, fired.alert.alertRef)
    .acknowledgements.length, 1);
  // স্বীকৃত অবস্থায়ও dedup চলে
  const again = await s.evaluate(op, "api-errors");
  assert.equal(again.alert.state, "acknowledged");
  assert.equal(again.alert.occurrenceCount, 2);
  s.resolve(op, fired.alert.alertRef, { reason: "ঠিক হয়েছে" });
  assert.throws(() => s.acknowledge(op, fired.alert.alertRef),
    (e) => e.code === "INVALID_STATE");
});

test("ঊর্ধ্বে তোলা: স্তর বাড়ে, জানানো হয়, সর্বোচ্চে থামে", async () => {
  const { service: s, box } = make();
  rule(s);
  box.value = 600;
  const fired = await s.evaluate(op, "api-errors");
  const up = await s.escalate(op, fired.alert.alertRef,
    { reason: "সাড়া নেই" });
  assert.equal(up.alert.state, "escalated");
  assert.equal(up.alert.escalationLevel, 1);
  assert.equal(up.notificationAttempts[0].state, "not_sent");
  await s.escalate(op, fired.alert.alertRef, { reason: "আবার" });
  await s.escalate(mgr, fired.alert.alertRef, { reason: "শেষ" });
  await assert.rejects(s.escalate(mgr, fired.alert.alertRef,
    { reason: "আর নয়" }), (e) => e.code === "INVALID_STATE");
  await assert.rejects(s.escalate(op, fired.alert.alertRef, {}),
    (e) => e.code === "VALIDATION");
});

test("হাতে বন্ধ: কারণ লাগে, duplicate সৎ, পরে নতুন সতর্কতা হয়", async () => {
  const { service: s, box } = make();
  rule(s);
  box.value = 600;
  const fired = await s.evaluate(op, "api-errors");
  assert.throws(() => s.resolve(op, fired.alert.alertRef, {}),
    (e) => e.code === "VALIDATION");
  const done = s.resolve(op, fired.alert.alertRef,
    { reason: "রক্ষণাবেক্ষণ" });
  assert.equal(done.alert.resolution, "manual");
  assert.equal(s.resolve(op, fired.alert.alertRef,
    { reason: "আবার" }).duplicate, true);
  const again = await s.evaluate(op, "api-errors");
  assert.notEqual(again.alert.alertRef, fired.alert.alertRef);
});

test("বন্ধ রাখা নিয়ম: মূল্যায়নে disabled, মান null, সতর্কতা নয়", async () => {
  const { service: s, box } = make();
  rule(s, { enabled: false });
  box.value = 99999;
  const r = await s.evaluate(op, "api-errors");
  assert.equal(r.state, "disabled");
  assert.equal(r.value, null);
  assert.equal(s.listAlerts(op).total, 0);
  assert.equal(s.health(op).health[0].state, "disabled");
  assert.equal((await s.evaluateAll(op)).total, 0);
  s.upsertRule(mgr, "api-errors", { name: "API ত্রুটির হার",
    signalType: "error_rate_bps", sourceRef: "api-main",
    warningThreshold: 500, criticalThreshold: 1000, enabled: true,
    expectedVersion: 1, reason: "আবার চালু" });
  // চালুর পর মূল্যায়নের আগে অজানা, সুস্থ বা বন্ধ কোনোটিই নয়
  assert.equal(s.health(op).health[0].state, "unknown");
  assert.equal(s.health(op).health[0].value, null);
});

test("সব নিয়ম মূল্যায়ন: unknown ও জ্বলা আলাদা গোনা", async () => {
  const { service: s, box } = make();
  rule(s);
  s.upsertRule(mgr, "queue-jam", { name: "সারির জট",
    signalType: "queue_backlog", sourceRef: "worker-1",
    warningThreshold: 100, criticalThreshold: 500, enabled: true,
    reason: "নিয়ম" });
  box.value = (req) => req.signalType === "queue_backlog" ? 50 : 1500;
  const all = await s.evaluateAll(op);
  assert.equal(all.total, 2);
  assert.equal(all.unknown, 0);
  assert.equal(all.firing, 1);
  const sum = s.summary(op);
  assert.equal(sum.rules, 2);
  assert.equal(sum.firing, 1);
  assert.equal(s.health(op).checks, 2);
});

test("দ্বৈত মূল্যায়ন idempotency: একবারই ঘটনা বাড়ে", async () => {
  const { service: s, box } = make();
  rule(s);
  box.value = 600;
  const first = await s.evaluate(op, "api-errors",
    { idempotencyKey: "eval-1" });
  const dup = await s.evaluate(op, "api-errors",
    { idempotencyKey: "eval-1" });
  assert.equal(dup.duplicate, true);
  assert.equal(dup.alert.occurrenceCount, 1);
  assert.equal(first.alert.alertRef, dup.alert.alertRef);
  s.upsertRule(mgr, "other-rule", { name: "অন্য",
    signalType: "latency_ms", sourceRef: "api-main",
    warningThreshold: 100, criticalThreshold: 500, enabled: true,
    reason: "নিয়ম" });
  await assert.rejects(s.evaluate(op, "other-rule",
    { idempotencyKey: "eval-1" }), (e) => e.code === "INVALID_STATE");
});

test("kill-switch: নতুন নিয়ম/মূল্যায়ন বন্ধ, স্বীকার ও কড়া করা চলে", async () => {
  const { service: s, box } = make();
  rule(s);
  box.value = 600;
  const fired = await s.evaluate(op, "api-errors");
  s.writesEnabled = false;
  await assert.rejects(s.evaluate(op, "api-errors"),
    (e) => e.code === "MODULE_DISABLED" && e.status === 503);
  assert.throws(() => s.upsertRule(mgr, "new-rule", { name: "নতুন",
    signalType: "latency_ms", sourceRef: "api-main",
    warningThreshold: 100, criticalThreshold: 500, enabled: true,
    reason: "নিয়ম" }), (e) => e.code === "MODULE_DISABLED");
  // সীমা শিথিল বা নিয়ম বন্ধ করা kill-switch-এও নয়
  assert.throws(() => s.upsertRule(mgr, "api-errors", {
    name: "API ত্রুটির হার", signalType: "error_rate_bps",
    sourceRef: "api-main", warningThreshold: 900,
    criticalThreshold: 2000, enabled: true, expectedVersion: 1,
    reason: "শিথিল" }), (e) => e.code === "MODULE_DISABLED");
  const tight = s.upsertRule(mgr, "api-errors", {
    name: "API ত্রুটির হার", signalType: "error_rate_bps",
    sourceRef: "api-main", warningThreshold: 400,
    criticalThreshold: 900, enabled: true, expectedVersion: 1,
    reason: "কড়া" });
  assert.equal(tight.rule.version, 2);
  assert.equal(s.acknowledge(op, fired.alert.alertRef).alert.state,
    "acknowledged");
  assert.equal((await s.escalate(op, fired.alert.alertRef,
    { reason: "জরুরি" })).alert.escalationLevel, 1);
});

test("পর্দা: মোবাইল-প্রথম, এক বদল, unknown ও not_sent সৎ লেখা", async () => {
  const s = new AlertingService();
  rule(s);
  await s.evaluate(op, "api-errors");
  const bn = alertingScreen({ alerts: [], rules: s.listRules(op).rules,
    health: s.health(op).health, signalBound: false,
    notificationBound: false }, "bn");
  assert.equal(bn.layout, "mobile-first");
  assert.equal(bn.languageToggle.count, 1);
  assert.match(bn.signalLabel, /অজানা/);
  assert.match(bn.notificationLabel, /পাঠানো হয়নি/);
  assert.equal(bn.healthRows[0].valueLabel, "অজানা");
  assert.equal(bn.emptyLabel, "এখনো কোনো সতর্কতা নেই।");
  const en = alertingScreen({ alerts: s.listAlerts(op).alerts,
    rules: [], health: [], signalBound: true,
    notificationBound: true }, "en");
  assert.equal(en.headline, "Alerting");
  assert.equal(en.signalLabel, null);
  assert.match(en.noRulesLabel, /No alert rules/);
  const { service: s2, box } = make();
  rule(s2);
  box.value = 1500;
  await s2.evaluate(op, "api-errors");
  const row = alertingScreen({ alerts: s2.listAlerts(op).alerts,
    rules: s2.listRules(op).rules, health: s2.health(op).health,
    signalBound: true, notificationBound: false }, "bn").rows[0];
  assert.equal(row.severityLabel, "সংকট");
  assert.equal(row.stateLabel, "জ্বলছে");
  assert.equal(row.notificationLabel, "পাঠানো হয়নি");
  const err = alertingErrorScreen("NOT_FOUND", "en");
  assert.equal(err.message, errorMessages("NOT_FOUND").en);
  assert.equal(err.messages.bn, errorMessages("NOT_FOUND").bn);
});

test("পথ-কারখানা: ১৩ পথ, পর্দাসহ উত্তর, ভুল পথে সৎ ত্রুটি", async () => {
  const { service: s, box } = make();
  const handle = createAlertingRoutes(s);
  assert.equal(ALERTING_ROUTES.length, 13);
  const put = await handle({ method: "PUT",
    path: "/api/admin/platform/alerting/rules/api-errors", actor: mgr,
    body: { name: "API ত্রুটি", signalType: "error_rate_bps",
      sourceRef: "api-main", warningThreshold: 500,
      criticalThreshold: 1000, enabled: true, reason: "নিয়ম" } });
  assert.equal(put.status, 201);
  box.value = 1500;
  const ev = await handle({ method: "POST",
    path: "/api/platform/alerting/rules/api-errors/evaluate", actor: op });
  assert.equal(ev.body.state, "critical");
  const list = await handle({ method: "GET",
    path: "/api/platform/alerting/alerts", actor: op,
    query: { locale: "en" } });
  assert.equal(list.body.total, 1);
  assert.equal(list.body.screen.locale, "en");
  assert.equal(list.body.screen.rows[0].severityLabel, "Critical");
  const ack = await handle({ method: "POST",
    path: `/api/platform/alerting/alerts/${ev.body.alert.alertRef}/ack`,
    actor: op, body: { note: "দেখছি" } });
  assert.equal(ack.body.alert.state, "acknowledged");
  const missing = await handle({ method: "GET",
    path: "/api/nope", actor: op });
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error.messages.bn,
    errorMessages("NOT_FOUND").bn);
  const wrong = await handle({ method: "DELETE",
    path: "/api/platform/alerting/alerts", actor: op });
  assert.equal(wrong.status, 405);
});

test("অডিট ও পরিসংখ্যান: append-only, auditChain মিথ্যা নয়, ০/০/০", async () => {
  const { service: s, box } = make();
  rule(s);
  box.value = 1500;
  const fired = await s.evaluate(op, "api-errors");
  s.acknowledge(op, fired.alert.alertRef);
  const trail = s.auditTrail(mgr);
  assert.equal(trail.auditChain, false);
  assert.ok(trail.audit.some((r) => r.action === "alert.fire"));
  assert.ok(trail.audit.some((r) => r.action === "alert.notify"
    && r.outcome === "email:not_sent"));
  assert.ok(trail.audit.some((r) => r.action === "alert.ack"));
  const stats = s.stats(admin);
  assert.equal(stats.rules, 1);
  assert.equal(stats.alerts, 1);
  assert.deepEqual([stats.customers, stats.revenue, stats.pilot],
    [0, 0, 0]);
});

test("মাইগ্রেশন: ৬ টেবিলে RLS, dedup সূচি, সময়-কলাম নেই, down আছে", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_alerting.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_alerting.down.sql", import.meta.url), "utf8");
  for (const t of ["alert_rules", "alert_events",
    "alert_acknowledgements", "health_checks", "alert_notifications",
    "alert_audit"]) {
    assert.match(sql, new RegExp(`CREATE TABLE ${t} \\(`));
    assert.match(sql, new RegExp(
      `ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`));
    assert.match(sql, new RegExp(
      `ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`));
    assert.match(down, new RegExp(`DROP TABLE IF EXISTS ${t};`));
  }
  assert.match(sql, /alert_events_one_open/);
  assert.match(sql, /warning_threshold < critical_threshold/);
  assert.match(sql, /state = 'sent' AND provider_ref IS NOT NULL/);
  assert.match(sql, /outcome IN \('unknown','disabled'\) AND value IS NULL/);
  assert.doesNotMatch(sql, /timestamp|created_at|updated_at|_at\s/);
  assert.match(sql, /NOT applied to any live database/);
});

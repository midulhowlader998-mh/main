import { test } from "node:test";
import assert from "node:assert/strict";
import { IncidentHandlingService, createIncidentHandlingRoutes }
  from "../index.js";

const support = { tenantId: "t1", actorId: "sup1", role: "support" };
const commander = { tenantId: "t1", actorId: "cmd1",
  role: "incident_commander" };
const reviewer = { tenantId: "t1", actorId: "sec1",
  role: "security_reviewer" };
const officer = { tenantId: "t1", actorId: "cso1",
  role: "child_safety_officer" };
const admin = { tenantId: "t1", actorId: "root1", role: "super_admin" };
const otherTenant = { tenantId: "t2", actorId: "sup9", role: "support" };
const FAKE_SECRET = "sk-" + "a".repeat(24);
const body = (over = {}) => ({ title: "সেবা বন্ধ",
  summary: "সেবা পাওয়া যাচ্ছে না।", category: "outage",
  severity: "critical", ...over });

test("দেহে ভাড়াটে/ভূমিকা/অবস্থা/বিজ্ঞপ্তি-দাবি করলে প্রত্যাখ্যান", async () => {
  const s = new IncidentHandlingService();
  for (const extra of [
    { tenantId: "t2" }, { role: "super_admin" },
    { status: "closed" }, { commanderId: "cmd1" },
    { notificationSent: true }, { delivered: true },
    { postmortemApproved: true }, { childSafetyCleared: true },
  ]) await assert.rejects(
    () => s.createIncident(support, { ...body(), ...extra }),
    (e) => e.code === "FORBIDDEN_FIELD", JSON.stringify(extra));
  assert.equal(s.listIncidents(support).total, 0);
});

test("শিশুর পরিচয় ইনপুটে এলেই প্রত্যাখ্যান, কোথাও থাকে না", async () => {
  const s = new IncidentHandlingService();
  for (const extra of [{ childId: "kid-1" }, { childName: "নাম" },
    { guardianId: "g1" }, { email: "a@example.com" },
    { phone: "01000000000" }])
    await assert.rejects(() => s.createIncident(support,
      { ...body({ category: "child_safety" }), ...extra }),
      (e) => e.code === "FORBIDDEN_FIELD", JSON.stringify(extra));
  const inc = await s.createIncident(support,
    body({ category: "child_safety" }));
  assert.ok(!JSON.stringify(inc).includes("kid-1"));
  await assert.rejects(() => s.escalateChildSafety(support,
    inc.incidentId, { reason: "খবর", childId: "kid-1" }),
    (e) => e.code === "FORBIDDEN_FIELD");
});

test("বিপজ্জনক চাবি (__proto__ জাতীয়) গভীরে থাকলেও প্রত্যাখ্যান", async () => {
  const s = new IncidentHandlingService();
  const evil = JSON.parse('{"title":"x","summary":"y",'
    + '"category":"outage","severity":"low",'
    + '"nested":{"__proto__":{"polluted":true}}}');
  await assert.rejects(() => s.createIncident(support, evil),
    (e) => e.code === "FORBIDDEN_FIELD");
  assert.equal({}.polluted, undefined);
});

test("অন্য ভাড়াটের ঘটনা অস্তিত্বহীন বলে ফেরে", async () => {
  const s = new IncidentHandlingService();
  const inc = await s.createIncident(support, body());
  assert.throws(() => s.incidentDetail(otherTenant, inc.incidentId),
    (e) => e.code === "NOT_FOUND");
  assert.equal(s.listIncidents(otherTenant).total, 0);
  assert.equal(s.publicStatus(otherTenant).total, 0);
  await assert.rejects(() => s.transition(
    { ...commander, tenantId: "t2" }, inc.incidentId,
    { to: "triaged", note: "দায়িত্ব।" }),
    (e) => e.code === "NOT_FOUND");
});

test("অচেনা ভূমিকা ও ভাঙা অভিনেতা নিষিদ্ধ", async () => {
  const s = new IncidentHandlingService();
  for (const actor of [
    { tenantId: "t1", actorId: "x1", role: "member" },
    { tenantId: "", actorId: "x1", role: "support" },
    { tenantId: "t1", actorId: "", role: "support" },
    null, {},
  ]) await assert.rejects(() => s.createIncident(actor, body()),
    (e) => e.code === "FORBIDDEN");
});

test("গোপন আকারের লেখা ছাঁটা থাকে, কাঁচা মান ফেরে না", async () => {
  const s = new IncidentHandlingService();
  const inc = await s.createIncident(support, body({
    summary: `চাবি ফাঁস ${FAKE_SECRET} হয়েছে।` }));
  assert.ok(!JSON.stringify(inc).includes(FAKE_SECRET));
  s.addTimelineEntry(support, inc.incidentId,
    { kind: "note", note: `আরেকটি ${FAKE_SECRET}` });
  const tl = s.timeline(support, inc.incidentId);
  assert.ok(!JSON.stringify(tl).includes(FAKE_SECRET));
  const upd = await s.publishStatusUpdate(support, inc.incidentId, {
    visibility: "public", titleBn: "সমস্যা", titleEn: "Problem",
    impactBn: `প্রভাব ${FAKE_SECRET}`, impactEn: "Impact",
    nextStepBn: "ঠিক হচ্ছে", nextStepEn: "Fixing" });
  assert.ok(!JSON.stringify(upd).includes(FAKE_SECRET));
  assert.ok(!JSON.stringify(s.publicStatus(support))
    .includes(FAKE_SECRET));
});

test("সময়রেখা বদলালে hash যাচাই ধরে ফেলে", async () => {
  const s = new IncidentHandlingService();
  const inc = await s.createIncident(support, body());
  s.addTimelineEntry(support, inc.incidentId,
    { kind: "note", note: "আসল কথা।" });
  assert.equal(s.verifyTimeline(support, inc.incidentId).valid, true);
  // ভেতরের রেকর্ড হাতে বদলে দেখা: যাচাই ভাঙা ধরবে।
  s.incidents[0].timeline[1].note = "বদলে দেওয়া কথা।";
  const check = s.verifyTimeline(support, inc.incidentId);
  assert.equal(check.valid, false);
  assert.equal(check.brokenAtSeq, 2);
});

test("সুপার অ্যাডমিনও শিশু-ছাড়পত্র ও postmortem দরজা পেরোতে পারেন না", async () => {
  const s = new IncidentHandlingService();
  const inc = await s.createIncident(support,
    body({ category: "child_safety", severity: "high" }));
  await assert.rejects(() => s.clearChildSafety(admin, inc.incidentId,
    { note: "আমি ছাড়লাম।" }),
    (e) => e.code === "CHILD_CLEAR_FORBIDDEN");
  await s.transition(commander, inc.incidentId,
    { to: "triaged", note: "দায়িত্ব নিলাম।" });
  await s.transition(commander, inc.incidentId,
    { to: "contained", note: "নিয়ন্ত্রণে।" });
  await s.transition(commander, inc.incidentId,
    { to: "monitoring", note: "পর্যবেক্ষণ।" });
  await assert.rejects(() => s.transition(commander, inc.incidentId,
    { to: "resolved", note: "শেষ।" }),
    (e) => e.code === "CHILD_ESCALATION_PENDING");
  await s.clearChildSafety(officer, inc.incidentId,
    { note: "যাচাই শেষ।" });
  await s.transition(commander, inc.incidentId,
    { to: "resolved", note: "সমাধান।" });
  await assert.rejects(() => s.transition(commander, inc.incidentId,
    { to: "closed", note: "বন্ধ।" }),
    (e) => e.code === "POSTMORTEM_REQUIRED");
});

test("বিজ্ঞপ্তি পোর্ট মিথ্যা delivered ছাড়া sent হয় না; বিবরণ পায় না", async () => {
  const seen = [];
  const s = new IncidentHandlingService({
    notificationPort: async (msg) => {
      seen.push(msg); return { delivered: "yes" }; } });
  const inc = await s.createIncident(support,
    body({ category: "child_safety" }));
  assert.equal(inc.notification.status, "not_sent");
  assert.equal(seen[0].recipientType, "child_safety_officer");
  assert.ok(!("summary" in seen[0]) && !("title" in seen[0]));
  const slow = new IncidentHandlingService({
    notificationTimeoutMs: 20,
    notificationPort: () => new Promise((res) =>
      setTimeout(() => res({ delivered: true }), 200)) });
  const slowInc = await slow.createIncident(support, body());
  assert.equal(slowInc.notification.status, "not_sent");
  assert.equal(slowInc.notification.reason, "port_failed");
});

test("নিরীক্ষা শুধু নিরাপত্তা-পর্যালোচক/সুপার অ্যাডমিনের", async () => {
  const s = new IncidentHandlingService();
  await s.createIncident(support, body());
  assert.throws(() => s.auditTrail(support),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.auditTrail(officer),
    (e) => e.code === "FORBIDDEN");
  assert.ok(s.auditTrail(reviewer).total >= 1);
  assert.equal(s.auditTrail(admin).auditChain, false);
});

test("পথে দেহের ভূমিকা-দাবি চলে না; অধিবেশনের পরিচয়ই চলে", async () => {
  const s = new IncidentHandlingService();
  const handle = createIncidentHandlingRoutes(s);
  const forged = await handle({ method: "POST",
    path: "/api/platform/incidents", actor: support,
    body: { ...body(), role: "super_admin" } });
  assert.equal(forged.status, 400);
  assert.equal(forged.body.error.code, "FORBIDDEN_FIELD");
  const created = await handle({ method: "POST",
    path: "/api/platform/incidents", actor: support, body: body() });
  assert.equal(created.status, 201);
  const stats = await handle({ method: "GET",
    path: "/api/admin/platform/incidents/stats", actor: support });
  assert.equal(stats.status, 403);
  const del = await handle({ method: "DELETE",
    path: `/api/platform/incidents/${created.body.incidentId}`,
    actor: admin });
  assert.equal(del.status, 405);
});

test("গুরুত্ব নামিয়ে public-বার্তার দরজা এড়ানো যায় না (peak থাকে)", async () => {
  const s = new IncidentHandlingService();
  const inc = await s.createIncident(support,
    body({ severity: "high" }));
  await s.transition(commander, inc.incidentId,
    { to: "triaged", note: "দায়িত্ব নিলাম।" });
  await s.changeSeverity(commander, inc.incidentId,
    { severity: "low", reason: "প্রভাব কম মনে হচ্ছে।" });
  await s.transition(commander, inc.incidentId,
    { to: "contained", note: "নিয়ন্ত্রণে।" });
  await s.transition(commander, inc.incidentId,
    { to: "resolved", note: "সমাধান।" });
  const act = s.addAction(commander, inc.incidentId,
    { title: "পরীক্ষা যোগ", ownerId: "dev1" });
  s.completeAction(commander, inc.incidentId, act.action.id,
    { evidenceNote: "শেষ।" });
  s.submitPostmortem(commander, inc.incidentId, {
    rootCause: "কারণ নিশ্চিত।", impact: "প্রভাব ছিল।",
    detection: "খবরে ধরা।", preventionSummary: "পরীক্ষা যোগ হবে।",
    causeConfidence: "confirmed" });
  s.approvePostmortem(reviewer, inc.incidentId, {});
  const detail = s.incidentDetail(support, inc.incidentId);
  assert.equal(detail.severity, "low");
  assert.equal(detail.peakSeverity, "high");
  await assert.rejects(() => s.transition(commander, inc.incidentId,
    { to: "closed", note: "বন্ধ।" }),
    (e) => e.code === "PUBLIC_UPDATE_REQUIRED");
});

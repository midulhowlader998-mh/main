import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { IncidentHandlingService, incidentHandlingScreen,
  incidentHandlingErrorScreen, createIncidentHandlingRoutes,
  INCIDENT_HANDLING_ROUTES, errorMessages, ERROR_TEXT,
  SEVERITY_TEXT, STATUS_TEXT } from "../index.js";

const support = { tenantId: "t1", actorId: "sup1", role: "support" };
const commander = { tenantId: "t1", actorId: "cmd1",
  role: "incident_commander" };
const commander2 = { tenantId: "t1", actorId: "cmd2",
  role: "incident_commander" };
const reviewer = { tenantId: "t1", actorId: "sec1",
  role: "security_reviewer" };
const officer = { tenantId: "t1", actorId: "cso1",
  role: "child_safety_officer" };
const admin = { tenantId: "t1", actorId: "root1", role: "super_admin" };
const otherTenant = { tenantId: "t2", actorId: "sup9", role: "support" };
const mk = (opts = {}) => new IncidentHandlingService(opts);
const body = (over = {}) => ({ title: "পেমেন্ট ব্যর্থ হচ্ছে",
  summary: "অনেক ব্যবহারকারীর পেমেন্ট আটকে যাচ্ছে।",
  category: "payment_error", severity: "high", ...over });
const update = (over = {}) => ({ visibility: "public",
  titleBn: "পেমেন্টে সমস্যা", titleEn: "Payment problem",
  impactBn: "কিছু পেমেন্ট আটকে আছে।", impactEn: "Some payments are stuck.",
  nextStepBn: "আমরা ঠিক করছি; আবার চেষ্টা করবেন না।",
  nextStepEn: "We are fixing it; please do not retry.", ...over });
const postmortem = (over = {}) => ({
  rootCause: "সারির সীমা ভুলভাবে কম ছিল।",
  impact: "কিছু পেমেন্ট দেরি হয়েছে।",
  detection: "সাপোর্টের খবরে ধরা পড়েছে।",
  preventionSummary: "সারির সতর্কতা ও পরীক্ষা যোগ হবে।",
  causeConfidence: "confirmed", ...over });
async function toResolved(s, inc) {
  await s.transition(commander, inc.incidentId,
    { to: "triaged", note: "দায়িত্ব নিলাম।" });
  await s.transition(commander, inc.incidentId,
    { to: "contained", note: "পেমেন্ট সারি সীমিত করা হলো।" });
  await s.transition(commander, inc.incidentId,
    { to: "monitoring", note: "পর্যবেক্ষণ চলছে।" });
  return s.transition(commander, inc.incidentId,
    { to: "resolved", note: "সারি স্বাভাবিক।" });
}

test("ঘটনা খোলা: reported, commander নেই, বিজ্ঞপ্তি not_sent সৎ", async () => {
  const s = mk();
  const r = await s.createIncident(support, body());
  assert.equal(r.status, "reported");
  assert.equal(r.commanderId, null);
  assert.equal(r.notificationBound, false);
  assert.equal(r.notification.status, "not_sent");
  assert.equal(r.notification.reason, "port_unbound");
  assert.ok(r.notification.messages.bn.length > 0);
  assert.equal(r.notifications[0].status, "not_sent");
  assert.equal(s.listIncidents(support).total, 1);
});

test("পূর্ণ জীবনচক্র: triage থেকে postmortemসহ বন্ধ", async () => {
  const s = mk();
  const inc = await s.createIncident(support, body());
  await s.publishStatusUpdate(support, inc.incidentId, update());
  const resolved = await toResolved(s, inc);
  assert.equal(resolved.status, "resolved");
  assert.equal(resolved.commanderId, "cmd1");
  await assert.rejects(() => s.transition(commander, inc.incidentId,
    { to: "closed", note: "বন্ধ।" }),
    (e) => e.code === "POSTMORTEM_REQUIRED");
  const act = s.addAction(commander, inc.incidentId,
    { title: "সারির সতর্কতা যোগ", ownerId: "dev1" });
  s.submitPostmortem(commander, inc.incidentId, postmortem());
  s.approvePostmortem(reviewer, inc.incidentId, {});
  await assert.rejects(() => s.transition(commander, inc.incidentId,
    { to: "closed", note: "বন্ধ।" }),
    (e) => e.code === "ACTIONS_OPEN");
  s.completeAction({ tenantId: "t1", actorId: "dev1", role: "support" },
    inc.incidentId, act.action.id, { evidenceNote: "সতর্কতা চালু।" });
  const closed = await s.transition(commander, inc.incidentId,
    { to: "closed", note: "postmortemসহ বন্ধ।" });
  assert.equal(closed.status, "closed");
  assert.equal(s.verifyTimeline(support, inc.incidentId).valid, true);
});

test("অবৈধ লাফ নিষিদ্ধ; commander ছাড়া triage নয়", async () => {
  const s = mk();
  const inc = await s.createIncident(support, body());
  await assert.rejects(() => s.transition(commander, inc.incidentId,
    { to: "resolved", note: "হয়ে গেছে।" }),
    (e) => e.code === "INVALID_TRANSITION");
  await assert.rejects(() => s.transition(support, inc.incidentId,
    { to: "triaged", note: "দেখছি।" }),
    (e) => e.code === "COMMANDER_REQUIRED");
  await s.transition(commander, inc.incidentId,
    { to: "triaged", note: "দায়িত্ব নিলাম।" });
  await assert.rejects(() => s.transition(commander2, inc.incidentId,
    { to: "contained", note: "আমি করছি।" }),
    (e) => e.code === "NOT_COMMANDER");
  await assert.rejects(() => s.transition(admin, inc.incidentId,
    { to: "contained", note: "আমি সুপার।" }),
    (e) => e.code === "NOT_COMMANDER");
});

test("commander বদল: কারণসহ, সময়রেখায় থাকে", async () => {
  const s = mk();
  const inc = await s.createIncident(support, body());
  await assert.rejects(async () => s.assignCommander(support,
    inc.incidentId, { commanderId: "cmd1" }),
    (e) => e.code === "FORBIDDEN");
  s.assignCommander(admin, inc.incidentId, { commanderId: "cmd1" });
  assert.throws(() => s.assignCommander(commander, inc.incidentId,
    { commanderId: "cmd2" }), (e) => e.code === "VALIDATION");
  const r = s.assignCommander(commander, inc.incidentId,
    { commanderId: "cmd2", reason: "পালা বদল।" });
  assert.equal(r.commanderId, "cmd2");
  const tl = s.timeline(support, inc.incidentId);
  assert.ok(tl.entries.some((e) => e.kind === "commander_change"
    && e.from === "cmd1" && e.to === "cmd2"));
});

test("গুরুত্ব: বাড়ানো যায়, নামাতে commander ও কারণ লাগে", async () => {
  const s = mk();
  const inc = await s.createIncident(support,
    body({ severity: "medium" }));
  const raised = await s.changeSeverity(support, inc.incidentId,
    { severity: "critical", reason: "প্রভাব বড়।" });
  assert.equal(raised.severity, "critical");
  assert.equal(raised.notification.status, "not_sent");
  await s.transition(commander, inc.incidentId,
    { to: "triaged", note: "দায়িত্ব নিলাম।" });
  await assert.rejects(() => s.changeSeverity(commander,
    inc.incidentId, { severity: "high", reason: "কমেছে।" }),
    (e) => e.code === "SEVERITY_DOWNGRADE_BLOCKED");
  const lowered = await s.changeSeverity(reviewer, inc.incidentId,
    { severity: "high", reason: "নিয়ন্ত্রণ প্রমাণিত।" });
  assert.equal(lowered.severity, "high");
  const again = await s.changeSeverity(commander, inc.incidentId,
    { severity: "medium", reason: "প্রভাব সীমিত।" });
  assert.equal(again.severity, "medium");
});

test("শিশু-নিরাপত্তা: মেঝে high, উত্থাপন ও ছাড়পত্রের দরজা", async () => {
  const s = mk();
  const inc = await s.createIncident(support, body({
    title: "শিশু-নিরাপত্তা খবর", category: "child_safety",
    severity: "low" }));
  assert.equal(inc.severity, "high");
  assert.equal(inc.declaredSeverity, "low");
  assert.equal(inc.childSafetyEscalation.status, "pending");
  assert.equal(inc.notification.recipientType, "child_safety_officer");
  await s.transition(commander, inc.incidentId,
    { to: "triaged", note: "দায়িত্ব নিলাম।" });
  await assert.rejects(() => s.changeSeverity(commander,
    inc.incidentId, { severity: "medium", reason: "কম।" }),
    (e) => e.code === "SEVERITY_FLOOR");
  await s.transition(commander, inc.incidentId,
    { to: "contained", note: "যোগাযোগের পথ বন্ধ।" });
  await s.transition(commander, inc.incidentId,
    { to: "monitoring", note: "পর্যবেক্ষণ।" });
  await assert.rejects(() => s.transition(commander, inc.incidentId,
    { to: "resolved", note: "শেষ।" }),
    (e) => e.code === "CHILD_ESCALATION_PENDING");
  await assert.rejects(() => s.clearChildSafety(commander,
    inc.incidentId, { note: "ছাড়লাম।" }),
    (e) => e.code === "CHILD_CLEAR_FORBIDDEN");
  const cleared = await s.clearChildSafety(officer, inc.incidentId,
    { note: "যাচাই শেষ, নিরাপদ।" });
  assert.equal(cleared.childSafetyEscalation.status, "cleared");
  const resolved = await s.transition(commander, inc.incidentId,
    { to: "resolved", note: "সমাধান।" });
  assert.equal(resolved.status, "resolved");
});

test("পরে শিশু-নিরাপত্তা উত্থাপন: গুরুত্ব ওঠে, উত্থাপনকারী ছাড়তে পারেন না", async () => {
  const s = mk();
  const inc = await s.createIncident(support,
    body({ severity: "low", category: "other" }));
  const esc = await s.escalateChildSafety(officer, inc.incidentId,
    { reason: "শিশু জড়িত থাকতে পারে।" });
  assert.equal(esc.severity, "high");
  assert.equal(esc.childSafety, true);
  await assert.rejects(() => s.clearChildSafety(officer,
    inc.incidentId, { note: "আমিই ছাড়ি।" }),
    (e) => e.code === "CHILD_CLEAR_FORBIDDEN");
  const officer2 = { tenantId: "t1", actorId: "cso2",
    role: "child_safety_officer" };
  const cleared = await s.clearChildSafety(officer2, inc.incidentId,
    { note: "যাচাইয়ে শিশু জড়িত নয়।" });
  assert.equal(cleared.childSafetyEscalation.clearedBy, "cso2");
});

test("শিশু উত্থাপন অপেক্ষমাণে public বার্তা শুধু কর্মকর্তার", async () => {
  const s = mk();
  const inc = await s.createIncident(support,
    body({ category: "child_safety", severity: "high" }));
  await assert.rejects(() => s.publishStatusUpdate(support,
    inc.incidentId, update()),
    (e) => e.code === "CHILD_ESCALATION_PENDING");
  const ok = await s.publishStatusUpdate(officer, inc.incidentId,
    update({ titleBn: "নিরাপত্তা ব্যবস্থা",
      titleEn: "Safety measures" }));
  assert.equal(ok.update.visibility, "public");
  const pub = s.publicStatus(support);
  assert.equal(pub.incidents[0].title, null);
  assert.equal(pub.incidents[0].category, null);
  assert.equal(pub.incidents[0].updates.length, 1);
});

test("সময়রেখা append-only: সংশোধন নতুন ভুক্তি, hash যাচাই", async () => {
  const s = mk();
  const inc = await s.createIncident(support, body());
  s.addTimelineEntry(support, inc.incidentId,
    { kind: "note", note: "প্রথম খবর।" });
  s.addTimelineEntry(support, inc.incidentId,
    { kind: "correction", note: "আগের সংখ্যা ভুল ছিল।" });
  assert.throws(() => s.addTimelineEntry(support, inc.incidentId,
    { kind: "status_change", note: "ভুয়া।" }),
    (e) => e.code === "VALIDATION");
  const tl = s.timeline(support, inc.incidentId);
  assert.equal(tl.appendOnly, true);
  assert.equal(tl.total, 3);
  assert.equal(s.verifyTimeline(support, inc.incidentId).valid, true);
  assert.equal(typeof s.deleteTimelineEntry, "undefined");
  assert.equal(typeof s.editTimelineEntry, "undefined");
});

test("অবস্থা-বার্তা দুই ভাষায় বাধ্যতামূলক; public পৃষ্ঠায় internal নয়", async () => {
  const s = mk();
  const inc = await s.createIncident(support, body());
  await assert.rejects(() => s.publishStatusUpdate(support,
    inc.incidentId, update({ impactEn: "" })),
    (e) => e.code === "VALIDATION");
  await s.publishStatusUpdate(support, inc.incidentId,
    update({ visibility: "internal" }));
  assert.equal(s.publicStatus(support).total, 0);
  const pub = await s.publishStatusUpdate(support, inc.incidentId,
    update());
  assert.equal(pub.notification.status, "not_sent");
  assert.equal(pub.notification.recipientType, "subscribers");
  const page = s.publicStatus(support);
  assert.equal(page.total, 1);
  assert.equal(page.incidents[0].updates.length, 1);
  assert.ok(!JSON.stringify(page).includes("internal"));
});

test("গুরুতর ঘটনা public বার্তা ছাড়া বন্ধ নয়", async () => {
  const s = mk();
  const inc = await s.createIncident(support, body());
  await toResolved(s, inc);
  const act = s.addAction(commander, inc.incidentId,
    { title: "পরীক্ষা যোগ", ownerId: "dev1" });
  s.completeAction(commander, inc.incidentId, act.action.id,
    { evidenceNote: "শেষ।" });
  s.submitPostmortem(commander, inc.incidentId, postmortem());
  s.approvePostmortem(reviewer, inc.incidentId, {});
  await assert.rejects(() => s.transition(commander, inc.incidentId,
    { to: "closed", note: "বন্ধ।" }),
    (e) => e.code === "PUBLIC_UPDATE_REQUIRED");
});

test("postmortem: অনুমান অনুমোদন নয়, নিজে অনুমোদন নয়", async () => {
  const s = mk();
  const inc = await s.createIncident(support, body());
  await toResolved(s, inc);
  s.addAction(commander, inc.incidentId,
    { title: "সতর্কতা", ownerId: "dev1" });
  s.submitPostmortem(commander, inc.incidentId,
    postmortem({ causeConfidence: "suspected" }));
  assert.throws(() => s.approvePostmortem(reviewer, inc.incidentId, {}),
    (e) => e.code === "POSTMORTEM_CAUSE_UNCONFIRMED");
  s.submitPostmortem(commander, inc.incidentId, postmortem());
  assert.throws(() => s.approvePostmortem(commander, inc.incidentId, {}),
    (e) => e.code === "POSTMORTEM_SELF_APPROVAL");
  assert.throws(() => s.approvePostmortem(support, inc.incidentId, {}),
    (e) => e.code === "POSTMORTEM_SELF_APPROVAL");
  const ok = s.approvePostmortem(admin, inc.incidentId, {});
  assert.equal(ok.postmortem.status, "approved");
});

test("কাজ মওকুফ শুধু পর্যালোচকের, মালিক নিজে নয়", async () => {
  const s = mk();
  const inc = await s.createIncident(support, body());
  await s.transition(commander, inc.incidentId,
    { to: "triaged", note: "দায়িত্ব নিলাম।" });
  const act = s.addAction(commander, inc.incidentId,
    { title: "পুরোনো কাজ", ownerId: "sec1" });
  assert.throws(() => s.waiveAction(reviewer, inc.incidentId,
    act.action.id, { reason: "দরকার নেই।" }),
    (e) => e.code === "FORBIDDEN");
  const waived = s.waiveAction(admin, inc.incidentId, act.action.id,
    { reason: "অন্য কাজে ঢাকা পড়েছে।" });
  assert.equal(waived.action.status, "waived");
  assert.throws(() => s.completeAction(commander, inc.incidentId,
    act.action.id, { evidenceNote: "শেষ।" }),
    (e) => e.code === "ACTION_ALREADY_CLOSED");
});

test("আবার খুললে postmortem অনুমোদন বাতিল হয়", async () => {
  const s = mk();
  const inc = await s.createIncident(support,
    body({ severity: "medium" }));
  await s.transition(commander, inc.incidentId,
    { to: "triaged", note: "দায়িত্ব নিলাম।" });
  await s.transition(commander, inc.incidentId,
    { to: "contained", note: "নিয়ন্ত্রণে।" });
  await s.transition(commander, inc.incidentId,
    { to: "resolved", note: "সমাধান।" });
  s.submitPostmortem(commander, inc.incidentId, postmortem());
  s.approvePostmortem(reviewer, inc.incidentId, {});
  const reopened = await s.transition(commander, inc.incidentId,
    { to: "contained", note: "আবার দেখা দিয়েছে।" });
  assert.equal(reopened.status, "contained");
  assert.equal(reopened.postmortem.status, "draft");
});

test("বিজ্ঞপ্তি পোর্ট যুক্ত: delivered নিশ্চিত হলেই sent", async () => {
  const seen = [];
  const s = mk({ notificationPort: async (msg) => {
    seen.push(msg); return { delivered: true, id: "msg-1" }; } });
  const r = await s.createIncident(support, body());
  assert.equal(r.notification.status, "sent");
  assert.equal(r.notification.deliveryRef, "msg-1");
  assert.deepEqual(Object.keys(seen[0]).sort(),
    ["event", "incidentId", "recipientType", "severity", "status"]);
  const declined = mk({ notificationPort: async () => ({}) });
  const r2 = await declined.createIncident(support, body());
  assert.equal(r2.notification.status, "not_sent");
  assert.equal(r2.notification.reason, "port_declined");
  const broken = mk({ notificationPort: async () => {
    throw new Error("port-secret-detail"); } });
  const r3 = await broken.createIncident(support, body());
  assert.equal(r3.notification.status, "not_sent");
  assert.equal(r3.notification.reason, "port_failed");
  assert.ok(!JSON.stringify(r3).includes("port-secret-detail"));
});

test("তালিকা গুরুত্ব অনুযায়ী সাজানো; ছাঁকনি চলে", async () => {
  const s = mk();
  await s.createIncident(support, body({ severity: "low",
    category: "other", title: "ছোট" }));
  await s.createIncident(support, body({ severity: "critical",
    title: "বড়" }));
  const list = s.listIncidents(support);
  assert.equal(list.incidents[0].severity, "critical");
  assert.equal(s.listIncidents(support,
    { severity: "low" }).total, 1);
  assert.throws(() => s.listIncidents(support, { status: "gone" }),
    (e) => e.code === "VALIDATION");
});

test("idempotency: একই চাবিতে দ্বিতীয় ঘটনা নয়, ভিন্ন অনুরোধে সংঘর্ষ", async () => {
  const s = mk();
  const first = await s.createIncident(support,
    body({ idempotencyKey: "k1" }));
  const again = await s.createIncident(support,
    body({ idempotencyKey: "k1" }));
  assert.equal(again.duplicate, true);
  assert.equal(again.incidentId, first.incidentId);
  assert.equal(s.listIncidents(support).total, 1);
  await assert.rejects(() => s.createIncident(support,
    body({ idempotencyKey: "k1", title: "অন্য" })),
    (e) => e.code === "IDEMPOTENCY_CONFLICT");
});

test("লেখা বন্ধে সাধারণ কাজ ৫০৩, শিশু উত্থাপন/ছাড়পত্র চলে", async () => {
  const s = mk();
  const inc = await s.createIncident(support,
    body({ severity: "medium" }));
  s.writesEnabled = false;
  await assert.rejects(() => s.createIncident(support, body()),
    (e) => e.code === "MODULE_DISABLED" && e.status === 503);
  await assert.rejects(() => s.transition(commander, inc.incidentId,
    { to: "triaged", note: "দায়িত্ব।" }),
    (e) => e.code === "MODULE_DISABLED");
  const esc = await s.escalateChildSafety(support, inc.incidentId,
    { reason: "শিশু জড়িত থাকতে পারে।" });
  assert.equal(esc.childSafetyEscalation.status, "pending");
  const cleared = await s.clearChildSafety(officer, inc.incidentId,
    { note: "যাচাই শেষ।" });
  assert.equal(cleared.childSafetyEscalation.status, "cleared");
});

test("হার-সীমায় ৪২৯", async () => {
  const s = mk({ rateLimit: { limit: 1, windowSec: 60 } });
  await s.createIncident(support, body());
  await assert.rejects(() => s.createIncident(support, body()),
    (e) => e.code === "RATE_LIMITED" && e.status === 429);
});

test("পর্দা বাংলা/ইংরেজি, মোবাইল, এক ভাষা-বদল, সৎ not_sent", async () => {
  const s = mk();
  await s.createIncident(support, body({ category: "child_safety" }));
  const incidents = s.listIncidents(support).incidents;
  for (const locale of ["bn", "en"]) {
    const screen = incidentHandlingScreen(
      { incidents, notificationBound: false, role: "support" }, locale);
    assert.equal(screen.layout, "mobile-first");
    assert.equal(screen.languageToggle.count, 1);
    assert.equal(screen.languageToggle.selected, locale);
    assert.equal(screen.notification.bound, false);
    assert.ok(screen.notification.stateLabel.length > 0);
    assert.equal(screen.incidents.cards[0].notifications[0].status,
      "not_sent");
    assert.ok(screen.incidents.cards[0].childSafetyLabel.length > 0);
    assert.ok(screen.incidents.cards[0].noCommanderLabel.length > 0);
  }
  const empty = incidentHandlingScreen({ incidents: [] }, "bn");
  assert.ok(empty.incidents.emptyLabel.length > 0);
  const err = incidentHandlingErrorScreen("NOT_FOUND", "en");
  assert.equal(err.state, "error");
  assert.ok(err.message.length > 0);
});

test("পথ-কারখানায় পুরো প্রবাহ; ভুল পদ্ধতিতে ৪০৫, অচেনায় ৪০৪", async () => {
  const s = mk();
  const handle = createIncidentHandlingRoutes(s);
  const created = await handle({ method: "POST",
    path: "/api/platform/incidents", actor: support, body: body(),
    headers: { "idempotency-key": "route-k1" } });
  assert.equal(created.status, 201);
  const id = created.body.incidentId;
  const dup = await handle({ method: "POST",
    path: "/api/platform/incidents", actor: support, body: body(),
    headers: { "idempotency-key": "route-k1" } });
  assert.equal(dup.body.duplicate, true);
  const triaged = await handle({ method: "POST",
    path: `/api/platform/incidents/${id}/transition`,
    actor: commander, body: { to: "triaged", note: "দায়িত্ব নিলাম।" } });
  assert.equal(triaged.status, 200);
  const screen = await handle({ method: "GET",
    path: "/api/platform/incidents/screen", actor: support,
    query: { locale: "en" } });
  assert.equal(screen.body.screen.locale, "en");
  const status = await handle({ method: "GET",
    path: "/api/platform/incidents/status", actor: support });
  assert.equal(status.status, 200);
  const wrong = await handle({ method: "DELETE",
    path: `/api/platform/incidents/${id}/timeline`, actor: support });
  assert.equal(wrong.status, 405);
  const unknown = await handle({ method: "GET",
    path: "/api/nowhere", actor: support });
  assert.equal(unknown.status, 404);
  assert.equal(INCIDENT_HANDLING_ROUTES.length, 22);
});

test("পরিসংখ্যান আসল গণনা থেকে; ০/০/০", async () => {
  const s = mk();
  await s.createIncident(support, body({ category: "child_safety" }));
  const stats = s.stats(admin);
  assert.equal(stats.incidents, 1);
  assert.equal(stats.childSafetyPending, 1);
  assert.equal(stats.notificationsNotSent, 1);
  assert.equal(stats.notificationsSent, 0);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  assert.throws(() => s.stats(support), (e) => e.code === "FORBIDDEN");
});

test("সব ত্রুটি/গুরুত্ব/অবস্থার বার্তা দুই ভাষায়", () => {
  for (const text of Object.values(ERROR_TEXT)) {
    assert.ok(text.bn.length > 0 && text.en.length > 0);
  }
  for (const text of [...Object.values(SEVERITY_TEXT),
    ...Object.values(STATUS_TEXT)]) {
    assert.ok(text.bn.length > 0 && text.en.length > 0);
  }
  assert.ok(errorMessages("WHATEVER").bn.length > 0);
});

test("মাইগ্রেশনে টেবিল ৮, সবকটিতে জোরপূর্বক RLS, down-এ সব মোছা", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_incident_handling.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_incident_handling.down.sql",
    import.meta.url), "utf8");
  const tables = [...sql.matchAll(/CREATE TABLE (\w+)/g)]
    .map((m) => m[1]);
  assert.equal(tables.length, 8);
  for (const t of tables) {
    assert.ok(sql.includes(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`),
      t);
    assert.ok(down.includes(`DROP TABLE IF EXISTS ${t}`), t);
  }
  assert.ok(sql.includes("append-only"));
  assert.ok(!/child_id|child_name/.test(sql));
});

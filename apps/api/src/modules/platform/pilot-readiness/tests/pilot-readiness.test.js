// ধাপ ৮০১–৮০৪ QA: মূল প্রবাহ, প্রান্তিক অবস্থা, পর্দা ও পথ। নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { PilotReadinessService } from "../service.js";
import { CHECKLIST_KEYS } from "../catalog.js";
import { createPilotReadinessRoutes, PILOT_READINESS_ROUTES }
  from "../routes.js";
import { pilotReadinessScreen } from "../screen.js";

const admin = { tenantId: "platform", actorId: "admin-1",
  role: "super_admin", staffGrant: true };
const ops = { tenantId: "platform", actorId: "ops-1",
  role: "ops_staff", staffGrant: true };
const observer = { tenantId: "platform", actorId: "obs-1",
  role: "observer" };
const member = { tenantId: "platform", actorId: "m-1",
  role: "pilot_member" };
const member2 = { tenantId: "platform", actorId: "m-2",
  role: "pilot_member" };
const port = { verify: async (ref) => ({ verified: ref.startsWith("ev-") }) };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const rejects = (p, expected) => assert.rejects(p,
  (e) => e.code === expected);
const cohortBody = (over = {}) => ({
  id: "pilot-a", nameBn: "প্রথম পাইলট দল", nameEn: "First pilot cohort",
  purposeBn: "সীমিত ব্যবহারকারীর কাছে সেবা যাচাই",
  purposeEn: "Verify the service with limited users",
  services: ["course"], supportContact: "support@example.test",
  consentVersion: "1.0",
  consentTextBn: "আমি বুঝেছি এটি সীমিত পাইলট, যেকোনো সময় প্রত্যাহার করতে পারি।",
  consentTextEn: "I understand this is a limited pilot and I may withdraw anytime.",
  maxMembers: 10, ...over });
function makeSvc(over = {}) {
  return new PilotReadinessService({ evidencePort: port, ...over });
}
async function passAll(svc, id = "pilot-a") {
  for (const key of CHECKLIST_KEYS)
    await svc.setChecklistItem(ops, id, key,
      { state: "passed", evidenceRef: `ev-${key}` });
}
async function consented(svc, id = "pilot-a", who = member) {
  const inv = svc.inviteMember(ops, id, { memberActorId: who.actorId });
  return svc.acceptInvite(who, id, { token: inv.invitationToken,
    consentVersion: "1.0", locale: "bn" });
}

test("দল তৈরি হলে ৮ শর্ত pending, প্রস্তুতি সৎভাবে not_ready", async () => {
  const svc = makeSvc();
  const c = svc.createCohort(admin, cohortBody());
  assert.equal(c.status, "draft");
  assert.equal(c.realPilotProven, false);
  const list = svc.listChecklist(ops, "pilot-a");
  assert.equal(list.total, 8);
  assert.ok(list.items.every((i) => i.state === "pending" && i.mandatory));
  const r = await svc.readiness(ops, "pilot-a");
  assert.equal(r.status, "not_ready");
  assert.equal(r.ready, false);
  assert.equal(r.total, 13);
  assert.ok(r.failures.includes("consented_member_present"));
  assert.equal(r.realPilotProven, false);
});

test("অর্ধেক প্রস্তুতিতে দল খুলতে চাইলে GATE_FAILED", async () => {
  const svc = makeSvc();
  svc.createCohort(admin, cohortBody());
  await consented(svc);
  for (const key of CHECKLIST_KEYS.slice(0, 4))
    await svc.setChecklistItem(ops, "pilot-a", key,
      { state: "passed", evidenceRef: `ev-${key}` });
  await rejects(svc.openCohort(admin, "pilot-a"), "GATE_FAILED");
  assert.equal(svc.getCohort(admin, "pilot-a").status, "draft");
});

test("পুরো প্রবাহ: আমন্ত্রণ, সম্মতি, প্রমাণসহ গেট, খোলা, প্রবেশ", async () => {
  const svc = makeSvc();
  svc.createCohort(admin, cohortBody());
  const accepted = await consented(svc);
  assert.equal(accepted.status, "consented");
  assert.equal(accepted.record.decision, "accepted");
  assert.equal(accepted.record.locale, "bn");
  assert.ok(accepted.record.consentHash);
  await passAll(svc);
  const r = await svc.readiness(member, "pilot-a");
  assert.equal(r.status, "ready");
  assert.equal(r.passed, 13);
  assert.equal(r.counts.consented, 1);
  const opened = await svc.openCohort(admin, "pilot-a");
  assert.equal(opened.status, "open");
  assert.equal(opened.realPilotProven, false);
  const access = await svc.access(member, "pilot-a");
  assert.equal(access.canAccess, true);
  const kinds = svc.listEvidence(ops, "pilot-a").entries.map((e) => e.kind);
  for (const k of ["cohort_created", "member_invited", "consent_accepted",
    "checklist_passed", "cohort_opened"]) assert.ok(kinds.includes(k), k);
  const stats = svc.stats(admin);
  assert.equal(stats.pilot, 0);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
});

test("প্রমাণ port অসংযুক্ত থাকলে passed দাবি unknown, প্রস্তুতি not_ready", async () => {
  const svc = new PilotReadinessService(); // port বাঁধা নেই
  svc.createCohort(admin, cohortBody());
  await consented(svc);
  const item = await svc.setChecklistItem(ops, "pilot-a", "audit_log",
    { state: "passed", evidenceRef: "ev-audit" });
  assert.equal(item.state, "unknown");
  assert.equal(item.portBound, false);
  assert.equal(item.evidenceVerified, false);
  const r = await svc.readiness(ops, "pilot-a");
  assert.equal(r.status, "not_ready");
  assert.equal(r.unknown, 1);
  assert.equal(r.evidencePortBound, false);
  await rejects(svc.openCohort(admin, "pilot-a"), "GATE_FAILED");
});

test("port পরে খুলে গেলে আগের passed আর গণনায় ধরা হয় না", async () => {
  const svc = makeSvc();
  svc.createCohort(admin, cohortBody());
  await consented(svc);
  await passAll(svc);
  assert.equal((await svc.readiness(ops, "pilot-a")).ready, true);
  svc.evidencePort = null;
  const r = await svc.readiness(ops, "pilot-a");
  assert.equal(r.ready, false);
  assert.equal(r.unknown, 8);
});

test("port প্রমাণ অস্বীকার করলে failed, ত্রুটি ছুড়লে unknown", async () => {
  const svc = makeSvc();
  svc.createCohort(admin, cohortBody());
  const refused = await svc.setChecklistItem(ops, "pilot-a", "audit_log",
    { state: "passed", evidenceRef: "bad-ref" });
  assert.equal(refused.state, "failed");
  assert.ok(refused.note);
  svc.evidencePort = { verify: async () => { throw new Error("secret-url"); } };
  const unknown = await svc.setChecklistItem(ops, "pilot-a",
    "tenant_isolation", { state: "passed", evidenceRef: "ev-x" });
  assert.equal(unknown.state, "unknown");
  assert.ok(!JSON.stringify(unknown).includes("secret-url"));
});

test("সম্মতি অস্বীকার নথিভুক্ত হয়, প্রবেশ থাকে না", async () => {
  const svc = makeSvc();
  svc.createCohort(admin, cohortBody());
  const inv = svc.inviteMember(ops, "pilot-a", { memberActorId: "m-1" });
  const declined = svc.declineInvite(member, "pilot-a",
    { token: inv.invitationToken, locale: "en" });
  assert.equal(declined.status, "declined");
  assert.equal(declined.record.decision, "declined");
  const access = await svc.access(member, "pilot-a");
  assert.equal(access.canAccess, false);
  assert.ok(access.reasons.includes("member_declined"));
});

test("প্রত্যাহারের পর সঙ্গে সঙ্গে প্রবেশ বন্ধ", async () => {
  const svc = makeSvc();
  svc.createCohort(admin, cohortBody());
  await consented(svc);
  await passAll(svc);
  await svc.openCohort(admin, "pilot-a");
  assert.equal((await svc.access(member, "pilot-a")).canAccess, true);
  const withdrawn = svc.withdrawConsent(member, "pilot-a", {});
  assert.equal(withdrawn.accessRevoked, true);
  const access = await svc.access(member, "pilot-a");
  assert.equal(access.canAccess, false);
  assert.ok(access.reasons.includes("member_withdrawn"));
  assert.equal(svc.withdrawConsent(member, "pilot-a", {})
    .alreadyWithdrawn, true);
});

test("মেয়াদোত্তীর্ণ আমন্ত্রণ, টোকেন পুনঃব্যবহার ও বাতিল টোকেন আটকায়", () => {
  let now = 1000;
  const svc = makeSvc({ now: () => now, inviteTtlMs: 5000 });
  svc.createCohort(admin, cohortBody());
  const inv = svc.inviteMember(ops, "pilot-a", { memberActorId: "m-1" });
  now = 100000;
  code(() => svc.acceptInvite(member, "pilot-a",
    { token: inv.invitationToken, consentVersion: "1.0", locale: "bn" }),
    "TOKEN_EXPIRED");
  const inv2 = svc.inviteMember(ops, "pilot-a", { memberActorId: "m-1" });
  code(() => svc.acceptInvite(member, "pilot-a",
    { token: inv.invitationToken, consentVersion: "1.0", locale: "bn" }),
    "TOKEN_INVALID"); // পুনঃআমন্ত্রণে পুরনো টোকেন অচল
  svc.acceptInvite(member, "pilot-a",
    { token: inv2.invitationToken, consentVersion: "1.0", locale: "bn" });
  const inv3 = svc.inviteMember(ops, "pilot-a", { memberActorId: "m-2" });
  svc.revokeInvite(ops, "pilot-a", "m-2", {});
  code(() => svc.acceptInvite(member2, "pilot-a",
    { token: inv3.invitationToken, consentVersion: "1.0", locale: "bn" }),
    "TOKEN_INVALID");
});

test("একই ব্যক্তিকে দুই সক্রিয় দলে ভিন্ন শর্তে রাখা যায় না", async () => {
  const svc = makeSvc();
  svc.createCohort(admin, cohortBody());
  svc.createCohort(admin, cohortBody({ id: "pilot-b",
    consentVersion: "2.0" }));
  await consented(svc);
  code(() => svc.inviteMember(ops, "pilot-b", { memberActorId: "m-1" }),
    "MEMBER_IN_OTHER_COHORT");
  svc.withdrawConsent(member, "pilot-a", {});
  const inv = svc.inviteMember(ops, "pilot-b", { memberActorId: "m-1" });
  assert.ok(inv.invitationToken);
});

test("সম্মতিপত্রের পুরনো সংস্করণে প্রবেশ নয়, আবার সম্মতিতে ফেরে", async () => {
  const svc = makeSvc();
  svc.createCohort(admin, cohortBody());
  await consented(svc);
  svc.patchCohort(admin, "pilot-a", { consentVersion: "1.1",
    consentTextBn: "আমি বুঝেছি এটি সীমিত পাইলট, শর্ত বদলেছে, প্রত্যাহার করা যায়।",
    consentTextEn: "I understand this limited pilot changed terms and I may withdraw." });
  code(() => svc.giveConsent(member, "pilot-a",
    { consentVersion: "1.0", locale: "bn" }), "CONSENT_VERSION_STALE");
  const r = await svc.readiness(ops, "pilot-a");
  assert.ok(r.failures.includes("consented_member_present"));
  const again = svc.giveConsent(member, "pilot-a",
    { consentVersion: "1.1", locale: "en" });
  assert.equal(again.consentCurrent, true);
  assert.equal(svc.myMemberships(member).consentRecords.length, 2);
});

test("অসম্পূর্ণ দ্বিভাষিক সম্মতিপত্রে সম্মতি ও গেট দুটোই আটকায়", async () => {
  const svc = makeSvc();
  svc.createCohort(admin, cohortBody({ consentTextEn: "TODO" }));
  const inv = svc.inviteMember(ops, "pilot-a", { memberActorId: "m-1" });
  code(() => svc.acceptInvite(member, "pilot-a",
    { token: inv.invitationToken, consentVersion: "1.0", locale: "bn" }),
    "GATE_FAILED");
  const r = await svc.readiness(ops, "pilot-a");
  assert.ok(r.failures.includes("consent_text_complete"));
});

test("পর্যবেক্ষক শুধু পড়ে, সদস্যের পরিচয় দেখে না", async () => {
  const svc = makeSvc();
  svc.createCohort(admin, cohortBody());
  await consented(svc);
  assert.equal(svc.listCohorts(observer).total, 1);
  assert.equal((await svc.readiness(observer, "pilot-a")).cohortId,
    "pilot-a");
  code(() => svc.listMembers(observer, "pilot-a"), "FORBIDDEN");
  const evidence = svc.listEvidence(observer, "pilot-a");
  assert.ok(evidence.entries.every((e) => e.actorId === null));
  await rejects(svc.setChecklistItem(observer, "pilot-a", "audit_log",
    { state: "passed", evidenceRef: "ev-a" }), "FORBIDDEN");
});

test("পর্দা: একটিমাত্র বাংলা|EN, মোবাইল কার্ড, gate ছাড়া খোলা নয়", async () => {
  const svc = makeSvc();
  const empty = pilotReadinessScreen(await svc.screenData(ops), "bn");
  assert.equal(empty.state, "empty");
  assert.ok(empty.emptyLabel);
  assert.equal(empty.languageToggle.count, 1);
  svc.createCohort(admin, cohortBody());
  await consented(svc);
  let screen = pilotReadinessScreen(
    await svc.screenData(ops, "pilot-a"), "bn");
  assert.equal(screen.readinessStatus, "not_ready");
  assert.equal(screen.canOpen, false);
  assert.equal(screen.layout, "mobile_first_cards");
  assert.equal(screen.minTouchTargetPx, 44);
  assert.equal(screen.memberCards.length, 1);
  await passAll(svc);
  screen = pilotReadinessScreen(await svc.screenData(ops, "pilot-a"), "en");
  assert.equal(screen.readinessStatus, "ready");
  assert.equal(screen.canOpen, true);
  assert.equal(screen.languageToggle.selected, "en");
  const memberScreen = pilotReadinessScreen(
    await svc.screenData(member, "pilot-a"), "bn");
  assert.equal(memberScreen.memberCards.length, 0);
  assert.equal(memberScreen.canWithdraw, true);
  assert.equal(memberScreen.realPilotProven, false);
});

test("পথ-কারখানা: পুরো প্রবাহ ও দ্বিভাষিক ত্রুটি", async () => {
  const svc = makeSvc();
  const handle = createPilotReadinessRoutes(svc);
  assert.equal(PILOT_READINESS_ROUTES.length, 23);
  let res = await handle({ method: "POST",
    path: "/api/platform/pilot-readiness/cohorts",
    actor: admin, body: cohortBody() });
  assert.equal(res.status, 201);
  res = await handle({ method: "POST",
    path: "/api/platform/pilot-readiness/cohorts/pilot-a/members",
    actor: ops, body: { memberActorId: "m-1" } });
  assert.equal(res.status, 201);
  const token = res.body.invitationToken;
  res = await handle({ method: "POST",
    path: "/api/platform/pilot-readiness/cohorts/pilot-a/accept-invite",
    actor: member, body: { token, consentVersion: "1.0", locale: "bn" } });
  assert.equal(res.status, 200);
  res = await handle({ method: "GET",
    path: "/api/platform/pilot-readiness/cohorts/pilot-a/readiness",
    actor: observer });
  assert.equal(res.body.status, "not_ready");
  res = await handle({ method: "POST",
    path: "/api/platform/pilot-readiness/cohorts/pilot-a/open",
    actor: admin, body: {} });
  assert.equal(res.status, 422);
  assert.equal(res.body.error.code, "GATE_FAILED");
  assert.ok(res.body.error.messages.bn);
  assert.ok(res.body.error.messages.en);
  assert.equal(res.body.screen.languageToggle.count, 1);
  res = await handle({ method: "DELETE",
    path: "/api/platform/pilot-readiness/cohorts", actor: admin });
  assert.equal(res.status, 405);
  res = await handle({ method: "GET", path: "/api/other", actor: admin });
  assert.equal(res.status, 404);
});

test("দ্বৈত জমায় দ্বৈত ফল নয়, সংস্করণ-সংঘর্ষ সৎভাবে জানায়", async () => {
  const svc = makeSvc();
  const body = cohortBody({ idempotencyKey: "req-1" });
  svc.createCohort(admin, body);
  assert.equal(svc.createCohort(admin, body).id, "pilot-a");
  assert.equal(svc.listCohorts(admin).total, 1);
  code(() => svc.createCohort(admin,
    cohortBody({ idempotencyKey: "req-1", nameEn: "Other name" })),
    "IDEMPOTENCY_CONFLICT");
  code(() => svc.patchCohort(admin, "pilot-a",
    { nameEn: "Renamed cohort", expectedRevision: 99 }),
    "REVISION_CONFLICT");
  await rejects(svc.setChecklistItem(ops, "pilot-a", "audit_log",
    { state: "pending", expectedRevision: 99 }), "REVISION_CONFLICT");
});

test("সদস্য-সীমা পূর্ণ হলে নতুন আমন্ত্রণ আটকায়", () => {
  const svc = makeSvc();
  svc.createCohort(admin, cohortBody({ maxMembers: 1 }));
  svc.inviteMember(ops, "pilot-a", { memberActorId: "m-1" });
  code(() => svc.inviteMember(ops, "pilot-a", { memberActorId: "m-2" }),
    "LIMIT_REACHED");
});

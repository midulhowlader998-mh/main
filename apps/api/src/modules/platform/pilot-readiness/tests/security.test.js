// ধাপ ৮০৫ Security: আক্রমণকারীর চোখে যাচাই, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { PilotReadinessService } from "../service.js";
import { CHECKLIST_KEYS } from "../catalog.js";
import { createPilotReadinessRoutes } from "../routes.js";
import { errorMessages } from "../errors.js";

const admin = { tenantId: "platform", actorId: "admin-1",
  role: "super_admin", staffGrant: true };
const ops = { tenantId: "platform", actorId: "ops-1",
  role: "ops_staff", staffGrant: true };
const observer = { tenantId: "platform", actorId: "obs-1",
  role: "observer" };
const member = { tenantId: "platform", actorId: "m-1",
  role: "pilot_member" };
const stranger = { tenantId: "platform", actorId: "m-9",
  role: "pilot_member" };
const otherTenantAdmin = { tenantId: "other", actorId: "admin-2",
  role: "super_admin", staffGrant: true };
const otherTenantMember = { tenantId: "other", actorId: "m-1",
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
async function ready(svc) {
  svc.createCohort(admin, cohortBody());
  const inv = svc.inviteMember(ops, "pilot-a", { memberActorId: "m-1" });
  svc.acceptInvite(member, "pilot-a", { token: inv.invitationToken,
    consentVersion: "1.0", locale: "bn" });
  for (const key of CHECKLIST_KEYS)
    await svc.setChecklistItem(ops, "pilot-a", key,
      { state: "passed", evidenceRef: `ev-${key}` });
  return inv;
}

test("staff grant বাঁধা না থাকলে কর্মী-ভূমিকার দাবি denied", async () => {
  const svc = new PilotReadinessService({ evidencePort: port });
  const ungrantedAdmin = { ...admin, staffGrant: false };
  const ungrantedOps = { tenantId: "platform", actorId: "ops-2",
    role: "ops_staff" };
  code(() => svc.createCohort(ungrantedAdmin, cohortBody()), "FORBIDDEN");
  svc.createCohort(admin, cohortBody());
  code(() => svc.getCohort(ungrantedOps, "pilot-a"), "FORBIDDEN");
  code(() => svc.listCohorts(ungrantedOps), "FORBIDDEN");
  code(() => svc.inviteMember(ungrantedOps, "pilot-a",
    { memberActorId: "m-1" }), "FORBIDDEN");
  await rejects(svc.setChecklistItem(ungrantedOps, "pilot-a", "audit_log",
    { state: "passed", evidenceRef: "ev-a" }), "FORBIDDEN");
  await rejects(svc.openCohort(ungrantedAdmin, "pilot-a"), "FORBIDDEN");
  code(() => svc.auditTrail(ungrantedAdmin), "FORBIDDEN");
  code(() => svc.stats(ungrantedAdmin), "FORBIDDEN");
  code(() => svc.stats(ops), "FORBIDDEN"); // পরিসংখ্যান শুধু সুপার-অ্যাডমিন
});

test("দেহে পরিচয়, ভূমিকা, grant, অবস্থা বা গেটের দাবি ঢোকালে প্রত্যাখ্যান", async () => {
  const svc = new PilotReadinessService({ evidencePort: port });
  for (const field of ["tenantId", "actorId", "role", "staffGrant",
    "status", "ready", "readiness", "gatePassed", "evidenceVerified",
    "tokenHash", "isAdmin", "superAdmin", "auditChain", "realPilotProven"])
    code(() => svc.createCohort(admin,
      cohortBody({ [field]: "x" })), "FORBIDDEN_FIELD");
  svc.createCohort(admin, cohortBody());
  await rejects(svc.setChecklistItem(ops, "pilot-a", "audit_log",
    { state: "passed", evidenceRef: "ev-a", evidenceVerified: true }),
    "FORBIDDEN_FIELD");
  code(() => svc.inviteMember(ops, "pilot-a",
    { memberActorId: "m-1", role: "super_admin" }), "FORBIDDEN_FIELD");
  assert.equal(svc.listMembers(ops, "pilot-a").total, 0);
});

test("অন্য ভাড়াটের রেকর্ড সব পথে NOT_FOUND", async () => {
  const svc = new PilotReadinessService({ evidencePort: port });
  await ready(svc);
  code(() => svc.getCohort(otherTenantAdmin, "pilot-a"), "NOT_FOUND");
  await rejects(svc.readiness(otherTenantAdmin, "pilot-a"), "NOT_FOUND");
  code(() => svc.listMembers(otherTenantAdmin, "pilot-a"), "NOT_FOUND");
  code(() => svc.listEvidence(otherTenantAdmin, "pilot-a"), "NOT_FOUND");
  await rejects(svc.setChecklistItem(otherTenantAdmin, "pilot-a",
    "audit_log", { state: "pending" }), "NOT_FOUND");
  await rejects(svc.openCohort(otherTenantAdmin, "pilot-a"), "NOT_FOUND");
  code(() => svc.acceptInvite(otherTenantMember, "pilot-a",
    { token: "x".repeat(64), consentVersion: "1.0", locale: "bn" }),
    "NOT_FOUND");
  assert.equal(svc.listCohorts(otherTenantAdmin).total, 0);
});

test("দলের বাইরের সদস্যের কাছে দল নেই, সদস্য কর্মীর কাজ পারে না", async () => {
  const svc = new PilotReadinessService({ evidencePort: port });
  await ready(svc);
  code(() => svc.getCohort(stranger, "pilot-a"), "NOT_FOUND");
  await rejects(svc.readiness(stranger, "pilot-a"), "NOT_FOUND");
  assert.equal(svc.listCohorts(stranger).total, 0);
  code(() => svc.listMembers(member, "pilot-a"), "FORBIDDEN");
  code(() => svc.listEvidence(member, "pilot-a"), "FORBIDDEN");
  code(() => svc.inviteMember(member, "pilot-a",
    { memberActorId: "m-2" }), "FORBIDDEN");
  await rejects(svc.openCohort(member, "pilot-a"), "FORBIDDEN");
  code(() => svc.closeCohort(observer, "pilot-a", { reason: "বন্ধ করুন" }),
    "FORBIDDEN");
});

test("টোকেন শুধু আমন্ত্রিতের, হ্যাশ বা কাঁচা টোকেন কোথাও ফাঁস হয় না", async () => {
  const svc = new PilotReadinessService({ evidencePort: port });
  svc.createCohort(admin, cohortBody());
  const inv = svc.inviteMember(ops, "pilot-a", { memberActorId: "m-1" });
  // অন্য ব্যক্তি টোকেন পেলেও নিজের নামে ব্যবহার করতে পারে না।
  code(() => svc.acceptInvite(stranger, "pilot-a",
    { token: inv.invitationToken, consentVersion: "1.0", locale: "bn" }),
    "NOT_FOUND");
  code(() => svc.acceptInvite(member, "pilot-a",
    { token: "f".repeat(64), consentVersion: "1.0", locale: "bn" }),
    "TOKEN_INVALID");
  const listed = JSON.stringify(svc.listMembers(ops, "pilot-a"));
  assert.ok(!listed.includes(inv.invitationToken));
  assert.ok(!listed.includes("tokenHash"));
  svc.acceptInvite(member, "pilot-a", { token: inv.invitationToken,
    consentVersion: "1.0", locale: "bn" });
  const audit = JSON.stringify(svc.auditTrail(admin));
  const evidence = JSON.stringify(svc.listEvidence(ops, "pilot-a"));
  assert.ok(!audit.includes(inv.invitationToken));
  assert.ok(!evidence.includes(inv.invitationToken));
  assert.equal(svc.auditTrail(admin).auditChain, false);
});

test("কিল-সুইচে নতুন লেখা বন্ধ, কড়া ও প্রত্যাহারের পথ চলে", async () => {
  const svc = new PilotReadinessService({ evidencePort: port,
    killSwitch: { isEnabled: () => true } });
  await ready(svc);
  await svc.openCohort(admin, "pilot-a");
  svc.killSwitch = { isEnabled: () => false };
  code(() => svc.createCohort(admin, cohortBody({ id: "pilot-b" })),
    "MODULE_DISABLED");
  code(() => svc.inviteMember(ops, "pilot-a", { memberActorId: "m-2" }),
    "MODULE_DISABLED");
  await rejects(svc.setChecklistItem(ops, "pilot-a", "audit_log",
    { state: "pending" }), "MODULE_DISABLED");
  const access = await svc.access(member, "pilot-a");
  assert.equal(access.canAccess, false);
  assert.ok(access.reasons.includes("module_frozen"));
  // প্রত্যাহার তবু চলে।
  assert.equal(svc.withdrawConsent(member, "pilot-a", {}).status,
    "withdrawn");
  // দল বন্ধও চলে।
  assert.equal(svc.closeCohort(admin, "pilot-a",
    { reason: "নিরাপত্তার কারণে বন্ধ" }).status, "closed");
});

test("লেখা বন্ধ থাকলেও অস্বীকার, বাতিল ও অপসারণ চলে; সম্মতি গ্রহণ নয়", async () => {
  const svc = new PilotReadinessService({ evidencePort: port });
  svc.createCohort(admin, cohortBody());
  const inv = svc.inviteMember(ops, "pilot-a", { memberActorId: "m-1" });
  const inv2 = svc.inviteMember(ops, "pilot-a", { memberActorId: "m-2" });
  svc.writesEnabled = false;
  code(() => svc.acceptInvite(member, "pilot-a",
    { token: inv.invitationToken, consentVersion: "1.0", locale: "bn" }),
    "MODULE_DISABLED");
  assert.equal(svc.declineInvite(member, "pilot-a",
    { token: inv.invitationToken, locale: "bn" }).status, "declined");
  assert.equal(svc.revokeInvite(ops, "pilot-a", "m-2", {}).inviteState,
    "revoked");
  assert.equal(svc.removeMember(ops, "pilot-a", "m-2",
    { reason: "অপসারণ প্রয়োজন" }).status, "removed");
  assert.ok(inv2.invitationToken);
});

test("অজানা শর্ত, নিজে unknown বসানো ও প্রমাণ ছাড়া passed আটকায়", async () => {
  const svc = new PilotReadinessService({ evidencePort: port });
  svc.createCohort(admin, cohortBody());
  await rejects(svc.setChecklistItem(ops, "pilot-a", "made_up",
    { state: "passed", evidenceRef: "ev-a" }),
    "UNKNOWN_CHECKLIST_ITEM");
  await rejects(svc.setChecklistItem(ops, "pilot-a", "audit_log",
    { state: "unknown", evidenceRef: "ev-a" }), "VALIDATION");
  await rejects(svc.setChecklistItem(ops, "pilot-a", "audit_log",
    { state: "passed" }), "EVIDENCE_REQUIRED");
  await rejects(svc.setChecklistItem(ops, "pilot-a", "audit_log",
    { state: "failed" }), "REASON_REQUIRED");
  const items = svc.listChecklist(ops, "pilot-a").items;
  assert.ok(items.every((i) => i.state === "pending"));
});

test("খোলা দলের শর্ত পরে ভাঙলে প্রবেশও বন্ধ হয়", async () => {
  const svc = new PilotReadinessService({ evidencePort: port });
  await ready(svc);
  await svc.openCohort(admin, "pilot-a");
  assert.equal((await svc.access(member, "pilot-a")).canAccess, true);
  await svc.setChecklistItem(ops, "pilot-a", "tenant_isolation",
    { state: "failed", note: "বিচ্ছিন্নতা ভেঙেছে" });
  const access = await svc.access(member, "pilot-a");
  assert.equal(access.canAccess, false);
  assert.ok(access.reasons.includes("readiness_not_ready"));
});

test("ভুল ইনপুটের সীমা: সেবা, সদস্য-সীমা, সংস্করণ ও কারণ", () => {
  const svc = new PilotReadinessService({ evidencePort: port });
  code(() => svc.createCohort(admin, cohortBody({ services: [] })),
    "VALIDATION");
  code(() => svc.createCohort(admin,
    cohortBody({ services: ["Course"] })), "VALIDATION");
  code(() => svc.createCohort(admin, cohortBody({ maxMembers: 501 })),
    "VALIDATION");
  code(() => svc.createCohort(admin,
    cohortBody({ consentVersion: "v1" })), "VALIDATION");
  code(() => svc.createCohort(admin, cohortBody({ id: "Pilot A" })),
    "VALIDATION");
  svc.createCohort(admin, cohortBody());
  code(() => svc.createCohort(admin, cohortBody()), "COHORT_EXISTS");
  code(() => svc.closeCohort(admin, "pilot-a", {}), "REASON_REQUIRED");
  code(() => svc.removeMember(ops, "pilot-a", "m-1", {}),
    "REASON_REQUIRED");
});

test("পথে দেহের ভূমিকা-দাবি চলে না, ত্রুটি দুই ভাষাতেই আসে", async () => {
  const svc = new PilotReadinessService({ evidencePort: port });
  const handle = createPilotReadinessRoutes(svc);
  let res = await handle({ method: "POST",
    path: "/api/platform/pilot-readiness/cohorts",
    actor: member, body: cohortBody({ role: "super_admin",
      staffGrant: true }) });
  assert.equal(res.status, 403);
  res = await handle({ method: "POST",
    path: "/api/platform/pilot-readiness/cohorts",
    actor: { ...admin, staffGrant: false }, body: cohortBody() });
  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, "FORBIDDEN");
  assert.ok(res.body.error.messages.bn.length > 0);
  assert.ok(res.body.error.messages.en.length > 0);
  for (const codeName of ["GATE_FAILED", "TOKEN_EXPIRED",
    "MEMBER_IN_OTHER_COHORT", "MODULE_DISABLED", "NOT_FOUND"]) {
    const messages = errorMessages(codeName);
    assert.ok(messages.bn && messages.en, codeName);
  }
});

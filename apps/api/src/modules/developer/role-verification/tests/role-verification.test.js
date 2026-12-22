import { test } from "node:test";
import assert from "node:assert/strict";
import { RoleVerificationService, createRoleVerificationRoutes,
  roleVerificationScreen, GRANTABLE_ROLES, GRANT_SCOPES,
  GRANT_STATUSES, ROLE_VERIFICATION_ROUTES } from "../index.js";

const member = { tenantId: "t1", actorId: "u1", role: "member" };
const nominee = { tenantId: "t1", actorId: "u2", role: "member" };
const admin = { tenantId: "t1", actorId: "root1", role: "super_admin" };
const admin2 = { tenantId: "t1", actorId: "root2", role: "super_admin" };
const authority = async () => ({ authorized: true });
const bound = (opts = {}) =>
  new RoleVerificationService({ authorityVerifier: authority, ...opts });
const req = (s, actor = member, body = {}) => s.requestGrant(actor,
  { grantRole: "reviewer", scope: "theme", validityDays: 90,
    justification: "থিম পর্যালোচনার অভিজ্ঞতা আছে", ...body });

test("গণনা বাঁধা: ভূমিকা ৫, পরিধি ৪, অবস্থা ৫, পথ ১১", () => {
  assert.equal(GRANTABLE_ROLES.length, 5);
  assert.equal(GRANT_SCOPES.length, 4);
  assert.equal(GRANT_STATUSES.length, 5);
  assert.equal(ROLE_VERIFICATION_ROUTES.length, 11);
  assert.ok(!GRANTABLE_ROLES.includes("super_admin"));
});

test("আবেদন অপেক্ষমাণ থাকে; অনুমোদন ছাড়া যাচাইয়ে অনুমতি নেই", () => {
  const s = bound();
  const g = req(s);
  assert.equal(g.status, "pending");
  assert.equal(g.evidenceVerified, false);
  const v = s.verify({ tenantId: "t1", subjectId: "u1",
    grantRole: "reviewer", scope: "theme" });
  assert.equal(v.granted, false);
  assert.equal(v.reason, "pending");
  assert.ok(v.messages.bn && v.messages.en);
});

test("কর্তৃপক্ষ পোর্ট অসংযুক্ত: সিদ্ধান্ত ৫০৩, যাচাই সবসময় অনুমতি-নেই", async () => {
  const s = new RoleVerificationService();
  const g = req(s);
  await assert.rejects(() => s.approveGrant(admin, g.grantId),
    (e) => e.code === "GRANT_AUTHORITY_UNBOUND" && e.status === 503);
  await assert.rejects(() => s.rejectGrant(admin, g.grantId,
    { reason: "না" }), (e) => e.code === "GRANT_AUTHORITY_UNBOUND");
  assert.equal(s.grantDetail(admin, g.grantId).status, "pending");
  const v = s.verify({ tenantId: "t1", subjectId: "u1",
    grantRole: "reviewer", scope: "theme" });
  assert.equal(v.granted, false);
  assert.equal(v.reason, "authority_unbound");
  assert.equal(s.authorityBound, false);
});

test("চার-চোখ: আবেদনকারী ও যাঁর জন্য অনুমতি, কেউ সিদ্ধান্ত দিতে পারে না", async () => {
  const s = bound();
  const g = req(s, member, { subjectId: "u2" });
  const asRequester = { ...admin, actorId: "u1" };
  const asSubject = { ...admin, actorId: "u2" };
  await assert.rejects(() => s.approveGrant(asRequester, g.grantId),
    (e) => e.code === "FOUR_EYES");
  await assert.rejects(() => s.approveGrant(asSubject, g.grantId),
    (e) => e.code === "FOUR_EYES");
  const ok = await s.approveGrant(admin, g.grantId);
  assert.equal(ok.status, "active");
  assert.equal(ok.decidedBy, "root1");
});

test("সদস্য সিদ্ধান্ত দিতে পারে না; নিজের আবেদন নিজে অনুমোদনও নয়", async () => {
  const s = bound();
  const g = req(s);
  await assert.rejects(() => s.approveGrant(member, g.grantId),
    (e) => e.code === "FORBIDDEN");
  await assert.rejects(() => s.approveGrant(nominee, g.grantId),
    (e) => e.code === "NOT_FOUND");
});

test("অনুমোদনে মেয়াদ বসে ও যাচাইয়ে পরিধিসহ অনুমতি মেলে", async () => {
  let t = 1_000_000;
  const s = bound({ now: () => t });
  const g = req(s, member, { validityDays: 30 });
  const ok = await s.approveGrant(admin, g.grantId, { note: "যোগ্য" });
  assert.equal(Date.parse(ok.expiresAt) - Date.parse(ok.approvedAt),
    30 * 86400000);
  const v = s.verify({ tenantId: "t1", subjectId: "u1",
    grantRole: "reviewer", scope: "theme" });
  assert.equal(v.granted, true);
  assert.equal(v.grantId, g.grantId);
  const wrong = s.verify({ tenantId: "t1", subjectId: "u1",
    grantRole: "reviewer", scope: "plugin" });
  assert.equal(wrong.granted, false);
  assert.equal(wrong.reason, "scope_mismatch");
});

test("সব-পরিধির অনুমতি প্রতিটি পরিধিতে চলে", async () => {
  const s = bound();
  const g = req(s, member, { grantRole: "moderator", scope: "all" });
  await s.approveGrant(admin, g.grantId);
  for (const scope of ["theme", "plugin", "vendor_application"])
    assert.equal(s.verify({ tenantId: "t1", subjectId: "u1",
      grantRole: "moderator", scope }).granted, true, scope);
});

test("মেয়াদ শেষ হলে অনুমতি থাকে না; নতুন আবেদন করা যায়", async () => {
  let t = 1_000_000;
  const s = bound({ now: () => t });
  const g = req(s, member, { validityDays: 1 });
  await s.approveGrant(admin, g.grantId);
  t += 2 * 86400000;
  const v = s.verify({ tenantId: "t1", subjectId: "u1",
    grantRole: "reviewer", scope: "theme" });
  assert.equal(v.granted, false);
  assert.equal(v.reason, "expired");
  assert.equal(s.grantDetail(member, g.grantId).status, "expired");
  const again = req(s);
  assert.equal(again.status, "pending");
  assert.notEqual(again.grantId, g.grantId);
});

test("প্রত্যাহারে কারণ বাধ্যতামূলক; প্রত্যাহৃত অনুমতি যাচাইয়ে মেলে না", async () => {
  const s = bound();
  const g = req(s);
  await s.approveGrant(admin, g.grantId);
  await assert.rejects(() => s.revokeGrant(admin2, g.grantId, {}),
    (e) => e.code === "VALIDATION");
  const revoked = await s.revokeGrant(admin2, g.grantId,
    { reason: "নিয়ম ভঙ্গ" });
  assert.equal(revoked.status, "revoked");
  assert.equal(revoked.revokedBy, "root2");
  const v = s.verify({ tenantId: "t1", subjectId: "u1",
    grantRole: "reviewer", scope: "theme" });
  assert.equal(v.granted, false);
  assert.equal(v.reason, "revoked");
  await assert.rejects(() => s.revokeGrant(admin2, g.grantId,
    { reason: "আবার" }), (e) => e.code === "GRANT_NOT_ACTIVE");
});

test("প্রত্যাখ্যানে কারণ বাধ্যতামূলক ও অবস্থা চূড়ান্ত", async () => {
  const s = bound();
  const g = req(s);
  await assert.rejects(() => s.rejectGrant(admin, g.grantId, {}),
    (e) => e.code === "VALIDATION");
  const r = await s.rejectGrant(admin, g.grantId, { reason: "অভিজ্ঞতা কম" });
  assert.equal(r.status, "rejected");
  await assert.rejects(() => s.approveGrant(admin2, g.grantId),
    (e) => e.code === "GRANT_NOT_PENDING");
  assert.equal(s.verify({ tenantId: "t1", subjectId: "u1",
    grantRole: "reviewer", scope: "theme" }).reason, "rejected");
});

test("দ্বৈত অপেক্ষমাণ/সক্রিয় আবেদন বাতিল; ভিন্ন পরিধি আলাদা", async () => {
  const s = bound();
  req(s);
  assert.throws(() => req(s), (e) => e.code === "GRANT_EXISTS");
  const other = req(s, member, { scope: "plugin" });
  assert.equal(other.status, "pending");
});

test("মেয়াদ সীমা: ০ ও ৩৬৬ দিন বাতিল, স্থায়ী অনুমতি নেই", () => {
  const s = bound();
  for (const validityDays of [0, 366, -1, 1.5, "90", null])
    assert.throws(() => req(s, member, { validityDays }),
      (e) => e.code === "VALIDATION", String(validityDays));
  assert.equal(req(s, member, { validityDays: 365 }).validityDays, 365);
});

test("অজানা ভূমিকা/পরিধি ও যুক্তি ছাড়া আবেদন বাতিল", () => {
  const s = bound();
  assert.throws(() => req(s, member, { grantRole: "super_admin" }),
    (e) => e.code === "VALIDATION");
  assert.throws(() => req(s, member, { scope: "everything" }),
    (e) => e.code === "VALIDATION");
  assert.throws(() => req(s, member, { justification: "  " }),
    (e) => e.code === "VALIDATION");
});

test("কর্তৃপক্ষ অস্বীকার/নীরব/বিকৃত হলে সিদ্ধান্ত হয় না", async () => {
  for (const authorityVerifier of [
    async () => ({ authorized: false }),
    async () => null,
    async () => { throw new Error("down"); },
    async () => ({ authorized: true, actorId: "someone-else" }),
  ]) {
    const s = new RoleVerificationService({ authorityVerifier });
    const g = req(s);
    await assert.rejects(() => s.approveGrant(admin, g.grantId),
      (e) => e.code === "AUTHORITY_NOT_VERIFIED");
    assert.equal(s.grantDetail(admin, g.grantId).status, "pending");
  }
});

test("কর্তৃপক্ষ সময়সীমা পেরোলে অনুমোদন নয়", async () => {
  const s = new RoleVerificationService({ authorityTimeoutMs: 20,
    authorityVerifier: () => new Promise((r) =>
      setTimeout(() => r({ authorized: true }), 200)) });
  const g = req(s);
  await assert.rejects(() => s.approveGrant(admin, g.grantId),
    (e) => e.code === "AUTHORITY_NOT_VERIFIED");
});

test("grantVerifier পোর্টের আকার: kindsসহ উত্তর, ভাড়াটে ছাড়া নয়", async () => {
  const s = bound();
  const g = req(s, member, { scope: "all" });
  await s.approveGrant(admin, g.grantId);
  const verify = s.grantVerifier();
  const v = await verify({ actorId: "u1", role: "reviewer",
    tenantId: "t1", kind: "plugin" });
  assert.equal(v.granted, true);
  assert.deepEqual(v.kinds.sort(),
    ["plugin", "theme", "vendor_application"]);
  const noTenant = await verify({ actorId: "u1", role: "reviewer",
    tenantId: null, kind: "theme" });
  assert.equal(noTenant.granted, false);
  const other = await verify({ actorId: "u9", role: "reviewer",
    tenantId: "t1", kind: "theme" });
  assert.equal(other.granted, false);
});

test("ভূমিকা ম্যাট্রিক্স লিখিত ও পোর্ট-অবস্থা সৎ", () => {
  const s = new RoleVerificationService();
  const m = s.roleMatrix(member);
  assert.equal(m.roles.length, 5);
  assert.equal(m.fourEyes, true);
  assert.equal(m.authorityBound, false);
  assert.equal(m.maxValidityDays, 365);
  for (const r of m.roles) assert.ok(r.label.bn && r.label.en);
});

test("সদস্য শুধু নিজের আবেদন দেখেন; অন্যেরটা অস্তিত্বহীন", () => {
  const s = bound();
  const g = req(s);
  assert.equal(s.listGrants(member).total, 1);
  assert.equal(s.listGrants(nominee).total, 0);
  assert.throws(() => s.grantDetail(nominee, g.grantId),
    (e) => e.code === "NOT_FOUND");
  assert.equal(s.listGrants(admin).total, 1);
});

test("অন্য ভাড়াটের অনুমতি যাচাইয়ে মেলে না", async () => {
  const s = bound();
  const g = req(s);
  await s.approveGrant(admin, g.grantId);
  assert.equal(s.verify({ tenantId: "t2", subjectId: "u1",
    grantRole: "reviewer", scope: "theme" }).granted, false);
});

test("idempotency: একই চাবিতে দ্বিতীয় আবেদন হয় না, ভিন্ন অনুরোধে সংঘর্ষ", () => {
  const s = bound();
  const a = req(s, member, { idempotencyKey: "k1" });
  const b = req(s, member, { idempotencyKey: "k1" });
  assert.equal(b.grantId, a.grantId);
  assert.equal(b.duplicate, true);
  assert.equal(s.listGrants(member).total, 1);
  assert.throws(() => req(s, member, { idempotencyKey: "k1",
    scope: "plugin" }), (e) => e.code === "IDEMPOTENCY_CONFLICT");
});

test("লেখা বন্ধ থাকলে ৫০৩; হার-সীমায় ৪২৯", async () => {
  const off = bound({ writesEnabled: false });
  assert.throws(() => req(off),
    (e) => e.code === "MODULE_DISABLED" && e.status === 503);
  const s = bound({ rateLimit: { limit: 1, windowSec: 60 } });
  req(s);
  assert.throws(() => req(s, member, { scope: "plugin" }),
    (e) => e.code === "RATE_LIMITED" && e.status === 429);
});

test("নিরীক্ষা ও পরিসংখ্যান আসল গণনা থেকে; গ্রাহক/আয়/পাইলট ০", async () => {
  const s = bound();
  const g = req(s);
  await s.approveGrant(admin, g.grantId);
  const audit = s.auditTrail(admin);
  assert.ok(audit.audit.some((r) => r.action === "grant.request"));
  assert.ok(audit.audit.some((r) => r.action === "grant.approve"));
  assert.throws(() => s.auditTrail(member), (e) => e.code === "FORBIDDEN");
  const stats = s.stats(admin);
  assert.equal(stats.byStatus.active, 1);
  assert.equal(stats.byRole.reviewer, 1);
  assert.equal(stats.activeSubjects, 1);
  assert.equal(stats.auditChain, false);
  assert.deepEqual([stats.customers, stats.revenue, stats.pilot], [0, 0, 0]);
});

test("পর্দা বাংলা/ইংরেজি, মোবাইল-প্রথম, এক ভাষা-বদল, সৎ পোর্ট-অবস্থা", () => {
  const s = new RoleVerificationService();
  req(s);
  const grants = s.listGrants(member).grants;
  const bn = roleVerificationScreen({ grants, authorityBound: false }, "bn");
  const en = roleVerificationScreen({ grants, authorityBound: false }, "en");
  assert.equal(bn.layout, "mobile-first");
  assert.equal(bn.languageToggle.count, 1);
  assert.equal(bn.authority.bound, false);
  assert.match(bn.authority.stateLabel, /যুক্ত নেই/);
  assert.match(en.authority.stateLabel, /not connected/);
  assert.equal(bn.summary.find((x) => x.status === "pending").value, 1);
  const empty = roleVerificationScreen({ grants: [] }, "bn");
  assert.ok(empty.grants.emptyLabel);
});

test("পথ-কারখানায় পুরো প্রবাহ; ভুল পদ্ধতিতে ৪০৫, অচেনা পথে ৪০৪", async () => {
  const s = bound();
  const handle = createRoleVerificationRoutes(s);
  const created = await handle({ method: "POST",
    path: "/api/developer/role-verification/grants", actor: member,
    body: { grantRole: "qa_reviewer", scope: "all", validityDays: 60,
      justification: "QA অভিজ্ঞতা" } });
  assert.equal(created.status, 201);
  const id = created.body.grantId;
  const approved = await handle({ method: "POST",
    path: `/api/developer/role-verification/grants/${id}/approve`,
    actor: admin, body: {} });
  assert.equal(approved.status, 200);
  assert.equal(approved.body.status, "active");
  const verified = await handle({ method: "POST",
    path: "/api/developer/role-verification/verify", actor: member,
    body: { grantRole: "qa_reviewer", scope: "theme" } });
  assert.equal(verified.body.granted, true);
  const screen = await handle({ method: "GET",
    path: "/api/developer/role-verification/screen", actor: member,
    query: { locale: "en" } });
  assert.equal(screen.body.screen.locale, "en");
  assert.equal((await handle({ method: "DELETE",
    path: "/api/developer/role-verification/grants", actor: member }))
    .status, 405);
  assert.equal((await handle({ method: "GET",
    path: "/api/unknown", actor: member })).status, 404);
});

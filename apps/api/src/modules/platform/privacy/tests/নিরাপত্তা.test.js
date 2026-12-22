// ধাপ ৮৩০ Security: আক্রমণকারীর চোখে যাচাই, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { PrivacyService } from "../service.js";
import { createPrivacyRoutes } from "../routes.js";

const member = (id = "m-1", tenantId = "school-1", extra = {}) => ({
  tenantId, actorId: id, role: "member",
  membership: { tenantId, actorId: id, role: "member",
    status: "active", ...extra } });
const tenantAdmin = { tenantId: "school-1", actorId: "ta-1",
  role: "tenant_admin",
  membership: { tenantId: "school-1", actorId: "ta-1",
    role: "tenant_admin", status: "active" } };
const staff = (role, id, tenantId = "school-1") => ({
  tenantId, actorId: id, role,
  staffGrant: { bound: true, tenantId, actorId: id, role,
    scopes: ["privacy"] } });
const ops = staff("privacy_ops", "ops-1");
const ops2 = staff("privacy_ops", "ops-2");
const owner = staff("module_owner", "owner-1");
const owner2 = staff("module_owner", "owner-2");
const admin = staff("super_admin", "admin-1");
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const acode = async (fn, expected) =>
  assert.rejects(fn, (e) => e.code === expected);

const marketing = (over = {}) => ({ key: "marketing_email",
  ownerModule: "mail", dataCategories: ["contact"],
  purposeBn: "নতুন কোর্সের খবর ইমেইলে পাঠানোর জন্য যোগাযোগের তথ্য।",
  purposeEn: "Contact details to email news about new courses.",
  basisDeclared: "consent", optional: true, childAllowed: false,
  retentionClass: "until_withdrawal", recipientKeys: [], ...over });
const noticeBody = (over = {}) => ({ version: "1.0.0",
  titleBn: "গোপনীয়তা বিজ্ঞপ্তি", titleEn: "Privacy notice",
  summaryBn: "কোন তথ্য কেন নেওয়া হয় তার সারসংক্ষেপ এখানে আছে।",
  summaryEn: "A summary of what data is taken and why.",
  sections: [{ headingBn: "উদ্দেশ্য", headingEn: "Purposes",
    bodyBn: "প্রতিটি উদ্দেশ্য আলাদাভাবে তালিকায় দেওয়া আছে।",
    bodyEn: "Each purpose is listed separately in the inventory." }],
  purposeKeys: ["marketing_email"], materialChange: false, ...over });
function seeded(opts = {}) {
  const svc = new PrivacyService(opts);
  svc.createPurpose(owner, marketing());
  svc.activatePurpose(ops, "marketing_email");
  svc.createNotice(ops, noticeBody());
  svc.publishNotice(ops2, "1.0.0");
  return svc;
}

test("staff grant বাঁধা না থাকলে কর্মী ভূমিকা denied", () => {
  const svc = seeded();
  for (const actor of [
    { tenantId: "school-1", actorId: "x-1", role: "super_admin" },
    { tenantId: "school-1", actorId: "x-2", role: "privacy_ops",
      staffGrant: null },
    { tenantId: "school-1", actorId: "x-3", role: "privacy_ops",
      staffGrant: { bound: false, tenantId: "school-1", actorId: "x-3",
        role: "privacy_ops", scopes: ["privacy"] } },
    { tenantId: "school-1", actorId: "x-4", role: "privacy_ops",
      staffGrant: { bound: true, tenantId: "other", actorId: "x-4",
        role: "privacy_ops", scopes: ["privacy"] } },
    { tenantId: "school-1", actorId: "x-5", role: "privacy_ops",
      staffGrant: { bound: true, tenantId: "school-1", actorId: "x-5",
        role: "privacy_ops", scopes: ["legal_pages"] } },
    { tenantId: "school-1", actorId: "x-6", role: "super_admin",
      staffGrant: { bound: true, tenantId: "school-1", actorId: "x-6",
        role: "super_admin", scopes: ["privacy"], status: "revoked" } },
  ]) {
    code(() => svc.queue(actor), "STAFF_GRANT_REQUIRED");
    code(() => svc.stats(actor), "STAFF_GRANT_REQUIRED");
    code(() => svc.auditTrail(actor), "STAFF_GRANT_REQUIRED");
  }
});

test("সদস্যপদ ছাড়া বা অন্য ভাড়াটের সদস্যপদে ভূমিকা নয়", () => {
  const svc = seeded();
  code(() => svc.myConsents({ tenantId: "school-1", actorId: "m-9",
    role: "member" }), "FORBIDDEN");
  code(() => svc.myConsents(member("m-9", "school-1",
    { status: "suspended" })), "FORBIDDEN");
  code(() => svc.myConsents({ ...member(), role: "tenant_admin" }),
    "FORBIDDEN");
  // দেহে role/tenant বসিয়ে উন্নীত হওয়া যায় না।
  code(() => svc.grantConsent(member(), { purposeKey: "marketing_email",
    noticeVersion: "1.0.0", explicitConfirmation: true,
    role: "super_admin" }), "FORBIDDEN_FIELD");
});

test("অন্যের ও অন্য ভাড়াটের অনুরোধ NOT_FOUND — সব ভূমিকায়", async () => {
  const svc = seeded();
  const r = svc.createRequest(member(), { type: "access" });
  code(() => svc.getRequest(member("m-2"), r.id), "NOT_FOUND");
  code(() => svc.getRequest(tenantAdmin, r.id), "NOT_FOUND");
  code(() => svc.getRequest(member("m-1", "school-2"), r.id),
    "NOT_FOUND");
  code(() => svc.getRequest(staff("privacy_ops", "ops-9", "school-2"),
    r.id), "NOT_FOUND");
  code(() => svc.getRequest(staff("super_admin", "a-9", "school-2"),
    r.id), "NOT_FOUND");
  code(() => svc.withdrawRequest(member("m-2"), r.id), "NOT_FOUND");
  // দায়িত্ব না পাওয়া মডিউল-মালিক দেখেন না; দায়িত্ব পেলে দেখেন।
  code(() => svc.getRequest(owner, r.id), "NOT_FOUND");
  svc.assignRequest(ops, r.id, { assignTo: "owner-1" });
  assert.equal(svc.getRequest(owner, r.id).id, r.id);
  code(() => svc.getRequest(owner2, r.id), "NOT_FOUND");
  await acode(() => svc.fulfilRequest(owner, r.id), "FORBIDDEN");
});

test("অন্যের সম্মতি-অবস্থা দেখা যায় না; অপস দেখলে অডিটে লেখা থাকে", () => {
  const svc = seeded();
  svc.grantConsent(member(), { purposeKey: "marketing_email",
    noticeVersion: "1.0.0", explicitConfirmation: true });
  code(() => svc.checkCollection(member("m-2"),
    { purposeKey: "marketing_email", subjectId: "m-1" }), "NOT_FOUND");
  code(() => svc.checkCollection(tenantAdmin,
    { purposeKey: "marketing_email", subjectId: "m-1" }), "NOT_FOUND");
  code(() => svc.checkCollection(owner2,
    { purposeKey: "marketing_email", subjectId: "m-1" }), "NOT_FOUND");
  assert.equal(svc.checkCollection(ops,
    { purposeKey: "marketing_email", subjectId: "m-1" }).allowed, true);
  const r = svc.createRequest(member(), { type: "access" });
  const before = svc.auditTrail(ops).total;
  svc.getRequest(ops, r.id);
  const trail = svc.auditTrail(ops);
  assert.ok(trail.total > before);
  assert.ok(trail.items.some((a) =>
    a.action === "privacy.request_viewed" && a.targetId === r.id));
  assert.equal(trail.auditChain, false);
  // অডিটে অনুরোধের বিবরণ থাকে না।
  assert.ok(!JSON.stringify(trail).includes("detail"));
});

test("অন্যের হয়ে/অভিভাবকের হয়ে সম্মতির ক্ষেত্রই নেই", () => {
  const svc = seeded();
  for (const extra of [{ onBehalfOf: "m-2" }, { guardianConsent: true },
    { consentFor: "m-2" }, { subjectId: "m-2" },
    { acceptAll: true }, { preTicked: true }]) {
    code(() => svc.grantConsent(member(), {
      purposeKey: "marketing_email", noticeVersion: "1.0.0",
      explicitConfirmation: true, ...extra }), "FORBIDDEN_FIELD");
  }
  // কর্মী সদস্যের হয়ে সম্মতি দিতে পারেন না।
  code(() => svc.grantConsent(ops, { purposeKey: "marketing_email",
    noticeVersion: "1.0.0", explicitConfirmation: true }), "FORBIDDEN");
  code(() => svc.withdrawConsent(admin,
    { purposeKey: "marketing_email" }), "FORBIDDEN");
});

test("কর্মী হাতে পরিচয়-যাচাই/পূরণ/সময়সীমা বসাতে পারেন না", async () => {
  const svc = seeded();
  const r = svc.createRequest(member(), { type: "export" });
  for (const extra of [{ verified: true }, { identityVerified: true },
    { fulfilled: true }, { dueAt: "2030-01-01" }, { slaDays: 30 }]) {
    await acode(() => svc.verifyIdentity(ops, r.id, extra),
      "FORBIDDEN_FIELD");
  }
  code(() => svc.createRequest(member(), { type: "access",
    deadline: "soon" }), "FORBIDDEN_FIELD");
});

test("খসড়া উদ্দেশ্য/বিজ্ঞপ্তি সদস্য দেখে না", () => {
  const svc = new PrivacyService();
  svc.createPurpose(owner, marketing());
  code(() => svc.getPurpose(member(), "marketing_email"), "NOT_FOUND");
  assert.equal(svc.listPurposes(member()).total, 0);
  svc.createNotice(ops, noticeBody());
  code(() => svc.getNotice(member(), "1.0.0"), "NOT_FOUND");
  assert.equal(svc.listNotices(member()).total, 0);
  assert.equal(svc.getNotice(ops, "1.0.0").status, "draft");
});

test("নিজের তৈরি উদ্দেশ্য/বিজ্ঞপ্তি নিজে সক্রিয়/প্রকাশ নয়", () => {
  const svc = new PrivacyService();
  svc.createPurpose(admin, marketing());
  code(() => svc.activatePurpose(admin, "marketing_email"),
    "SELF_REVIEW");
  svc.activatePurpose(ops, "marketing_email");
  svc.createNotice(admin, noticeBody());
  code(() => svc.publishNotice(admin, "1.0.0"), "SELF_REVIEW");
  assert.equal(svc.publishNotice(ops, "1.0.0").status, "published");
});

test("বিবরণে গোপন তথ্য, যোগাযোগ, স্ক্রিপ্ট ঢোকে না; শিশুর তথ্য নয়", () => {
  const svc = seeded();
  code(() => svc.createRequest(member(), { type: "correction",
    detail: "আমার নাম ঠিক করুন, password: hunter2hunter" }),
    "SENSITIVE_CONTEXT");
  code(() => svc.createRequest(member(), { type: "correction",
    detail: "যোগাযোগ করুন someone@example.com ঠিকানায়।" }),
    "CONTACT_IN_TEXT");
  code(() => svc.createRequest(member(), { type: "correction",
    detail: "<b>নাম</b> ঠিক করে দিন অনুগ্রহ করে।" }),
    "PLAIN_TEXT_ONLY");
  const kid = member("c-1", "school-1", { childAccount: true });
  code(() => svc.createRequest(kid, { type: "correction",
    detail: "আমার ফোন 01712345678 ঠিক করুন।" }),
    "CHILD_PERSONAL_INFO");
  // prototype দূষণ আটকায়।
  code(() => svc.createRequest(member(), JSON.parse(
    '{"type":"access","__proto__":{"polluted":true}}')),
    "FORBIDDEN_FIELD");
  assert.equal({}.polluted, undefined);
});

test("হার-সীমা: বারবার অনুরোধে RATE_LIMITED", () => {
  const svc = seeded({ rateLimit: { limit: 3, windowSec: 3600 } });
  for (const type of ["access", "export", "restriction"])
    svc.createRequest(member(), { type });
  code(() => svc.createRequest(member(), { type: "objection" }),
    "RATE_LIMITED");
});

test("বিজ্ঞপ্তি পোর্ট: সম্মতি থাকলেও শিশুকে not_sent, পোর্ট ছাড়া not_sent", async () => {
  const ports = { identityPort: async () => ({ verified: true }),
    fulfilmentPort: async () => ({ completed: true }) };
  // সম্মতি আছে কিন্তু বিজ্ঞপ্তি পোর্ট নেই।
  const svc = seeded(ports);
  svc.createPurpose(owner, marketing({ key: "service_notifications" }));
  svc.activatePurpose(ops, "service_notifications");
  // নতুন উদ্দেশ্য বিজ্ঞপ্তিতে নেই বলে সম্মতি আটকায় — সৎ অবস্থা।
  code(() => svc.grantConsent(member(), {
    purposeKey: "service_notifications", noticeVersion: "1.0.0",
    explicitConfirmation: true }), "GATE_FAILED");
  const r = svc.createRequest(member(), { type: "access" });
  await svc.verifyIdentity(ops, r.id);
  const f = await svc.fulfilRequest(ops, r.id);
  assert.equal(f.notification.status, "not_sent");
  // শিশুর অনুরোধে বিজ্ঞপ্তি কখনো নয়।
  const kid = member("c-1", "school-1", { childAccount: true });
  const rk = svc.createRequest(kid, { type: "access" });
  await svc.verifyIdentity(ops, rk.id);
  const fk = await svc.fulfilRequest(ops, rk.id);
  assert.equal(fk.notification.status, "not_sent");
  assert.equal(fk.notification.reason, "child_account");
});

test("পথ দিয়ে অন্য ভাড়াটের তথ্য নয়; দেহের পরিচয় উপেক্ষিত নয়, আটকায়", async () => {
  const svc = seeded();
  const handle = createPrivacyRoutes(svc);
  const r = svc.createRequest(member(), { type: "access" });
  const cross = await handle({ method: "GET",
    path: `/api/platform/privacy/requests/${r.id}`,
    actor: staff("privacy_ops", "ops-9", "school-2") });
  assert.equal(cross.status, 404);
  assert.equal(cross.body.error.code, "NOT_FOUND");
  const forged = await handle({ method: "POST",
    path: "/api/platform/privacy/consents/grant", actor: member(),
    body: { purposeKey: "marketing_email", noticeVersion: "1.0.0",
      explicitConfirmation: true, tenantId: "school-2" } });
  assert.equal(forged.status, 400);
  assert.equal(forged.body.error.code, "FORBIDDEN_FIELD");
  assert.ok(forged.body.error.messages.bn);
  assert.ok(forged.body.error.messages.en);
});

test("অবসরপ্রাপ্ত উদ্দেশ্যে সংগ্রহ বন্ধ; কারণ ছাড়া অবসর নয়", () => {
  const svc = seeded();
  svc.grantConsent(member(), { purposeKey: "marketing_email",
    noticeVersion: "1.0.0", explicitConfirmation: true });
  code(() => svc.retirePurpose(ops, "marketing_email", {}),
    "REASON_REQUIRED");
  svc.retirePurpose(ops, "marketing_email", { reason: "বন্ধ।" });
  const d = svc.checkCollection(member(),
    { purposeKey: "marketing_email" });
  assert.equal(d.allowed, false);
  assert.equal(d.reason, "purpose_not_active");
  code(() => svc.grantConsent(member("m-2"), {
    purposeKey: "marketing_email", noticeVersion: "1.0.0",
    explicitConfirmation: true }), "PURPOSE_NOT_ACTIVE");
});

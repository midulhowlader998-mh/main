// ধাপ ৭৯০ Security: আক্রমণকারীর চোখে যাচাই, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { LegalPagesService } from "../service.js";
import { createLegalPagesRoutes } from "../routes.js";
import { errorMessages } from "../errors.js";

const admin = { tenantId: "platform", actorId: "admin-1", role: "super_admin" };
const reviewer = { tenantId: "platform", actorId: "rev-1", role: "reviewer" };
const tenantAdmin = { tenantId: "school-1", actorId: "ta-1", role: "tenant_admin" };
const member = { tenantId: "school-1", actorId: "m-1", role: "member" };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const full = (over = {}) => ({
  titleBn: "শর্তাবলি", titleEn: "Terms",
  summaryBn: "এই সংস্করণের সারাংশ এখানে।",
  summaryEn: "Summary of this version here.",
  sections: [{ headingBn: "ব্যবহার", headingEn: "Use",
    bodyBn: "সেবাটি সৎভাবে ব্যবহার করতে হবে সবসময়।",
    bodyEn: "The service must always be used honestly." }],
  materialChange: true, ...over });
function publish(svc, slug = "terms", version = "1.0.0") {
  svc.createVersion(admin, { slug, version, ...full() });
  svc.submitVersion(admin, slug, version, {});
  svc.reviewVersion(reviewer, slug, version, { decision: "approved" });
  return svc.publishVersion(admin, slug, version, {});
}

test("দেহে পরিচয়, অবস্থা, গেট, হ্যাশ বা তারিখের দাবি ঢোকালে প্রত্যাখ্যান", () => {
  const svc = new LegalPagesService();
  for (const field of ["tenantId", "actorId", "role", "status",
    "published", "approved", "reviewerId", "gateOk", "contentHash",
    "effectiveDate", "backdate", "lawyerReviewed", "legalAdvice",
    "disclaimer", "isAdmin", "auditChain"])
    code(() => svc.createVersion(admin, { slug: "terms",
      version: "1.0.0", ...full(), [field]: "x" }), "FORBIDDEN_FIELD");
  assert.equal(svc.listVersions(admin, "terms").total, 0);
});

test("অন্যের নামে বা অভিভাবকের হয়ে সম্মতি দেওয়ার পথ নেই", () => {
  const svc = new LegalPagesService();
  publish(svc);
  for (const field of ["acceptedBy", "acceptedFor", "guardianId",
    "guardianConsent", "onBehalfOf", "actorId", "tenantId", "role",
    "contentHash"])
    code(() => svc.acceptPage(member, "terms",
      { version: "1.0.0", locale: "bn", [field]: "m-2" }),
      "FORBIDDEN_FIELD");
  assert.equal(svc.myAcceptances(member).records.length, 0);
  // সুপার-অ্যাডমিনের সম্মতিও শুধু তাঁর নিজের হিসাবে নথিভুক্ত হয়।
  svc.acceptPage(admin, "terms", { version: "1.0.0", locale: "bn" });
  assert.equal(svc.myAcceptances(member).records.length, 0);
});

test("ভূমিকা বাড়ানো যায় না: সদস্য, ভাড়াটে অ্যাডমিন ও পর্যালোচকের সীমা", () => {
  const svc = new LegalPagesService();
  for (const actor of [member, tenantAdmin, reviewer])
    code(() => svc.createVersion(actor, { slug: "terms",
      version: "1.0.0", ...full() }), "FORBIDDEN");
  svc.createVersion(admin, { slug: "terms", version: "1.0.0", ...full() });
  code(() => svc.submitVersion(reviewer, "terms", "1.0.0", {}),
    "FORBIDDEN");
  svc.submitVersion(admin, "terms", "1.0.0", {});
  code(() => svc.reviewVersion(member, "terms", "1.0.0",
    { decision: "approved" }), "FORBIDDEN");
  svc.reviewVersion(reviewer, "terms", "1.0.0", { decision: "approved" });
  code(() => svc.publishVersion(reviewer, "terms", "1.0.0", {}),
    "FORBIDDEN");
  code(() => svc.publishVersion(tenantAdmin, "terms", "1.0.0", {}),
    "FORBIDDEN");
  code(() => svc.getVersion(admin, "terms", "1.0.0") && svc.stats(
    { tenantId: "x", actorId: "y", role: "root" }), "FORBIDDEN");
  code(() => svc.listPages({ tenantId: "", actorId: "m", role: "member" }),
    "FORBIDDEN");
  code(() => svc.listPages(null), "FORBIDDEN");
});

test("খসড়া ফাঁসের সব পথ বন্ধ: পৃষ্ঠা, সংস্করণ, তালিকা, পর্দা-তথ্য", () => {
  const svc = new LegalPagesService();
  svc.createVersion(admin, { slug: "terms", version: "1.0.0",
    ...full({ titleBn: "গোপন খসড়া শিরোনাম" }) });
  code(() => svc.getPage(member, "terms"), "NO_PUBLISHED_PAGE");
  code(() => svc.getVersion(member, "terms", "1.0.0"), "NOT_FOUND");
  code(() => svc.getVersion(tenantAdmin, "terms", "1.0.0"), "NOT_FOUND");
  assert.equal(svc.listVersions(member, "terms").total, 0);
  const data = svc.screenData(member, "terms");
  assert.equal(data.page, null);
  assert.ok(!JSON.stringify(data).includes("গোপন খসড়া"));
  assert.ok(!JSON.stringify(svc.listPages(member))
    .includes("গোপন খসড়া"));
});

test("প্রকাশ-গেট এড়ানোর পথ নেই: জমা ছাড়া অনুমোদন নয়, অনুমোদন ছাড়া প্রকাশ নয়", () => {
  const svc = new LegalPagesService();
  svc.createVersion(admin, { slug: "terms", version: "1.0.0", ...full() });
  code(() => svc.reviewVersion(reviewer, "terms", "1.0.0",
    { decision: "approved" }), "INVALID_STATE");
  code(() => svc.publishVersion(admin, "terms", "1.0.0", {}),
    "INVALID_STATE");
  svc.submitVersion(admin, "terms", "1.0.0", {});
  code(() => svc.publishVersion(admin, "terms", "1.0.0", {}),
    "INVALID_STATE");
  code(() => svc.patchVersion(admin, "terms", "1.0.0",
    { titleEn: "Sneaky" }), "INVALID_STATE");
  svc.reviewVersion(reviewer, "terms", "1.0.0", { decision: "approved" });
  code(() => svc.patchVersion(admin, "terms", "1.0.0",
    { titleEn: "Sneaky" }), "INVALID_STATE");
  assert.equal(svc.publishVersion(admin, "terms", "1.0.0", {})
    .content.titleEn, "Terms");
});

test("লেখায় স্ক্রিপ্ট, ঘটনা-হ্যান্ডলার বা ভুয়া লিংক ঢোকানো যায় না", () => {
  const svc = new LegalPagesService();
  for (const bodyBn of ["<img src=x onerror=alert(1)> লেখা এখানে আছে",
    "যোগাযোগ করুন www.example.invalid ঠিকানায় এখনই",
    "javascript:alert(1) এই লেখাটি এখানে রাখা হয়েছে"])
    code(() => svc.createVersion(admin, { slug: "terms",
      version: "1.0.0", ...full({ sections: [{ headingBn: "ব্যবহার",
        headingEn: "Use", bodyBn,
        bodyEn: "The service must always be used honestly." }] }) }),
      "PLAIN_TEXT_ONLY");
  // অজানা ক্ষেত্র অংশের ভিতরেও প্রত্যাখ্যান, কেটে নেওয়া হয় না।
  code(() => svc.createVersion(admin, { slug: "terms", version: "1.0.0",
    ...full({ sections: [{ headingBn: "ব্যবহার", headingEn: "Use",
      bodyBn: "সেবাটি সৎভাবে ব্যবহার করতে হবে সবসময়।",
      bodyEn: "The service must always be used honestly.",
      html: "<p>x</p>" }] }) }), "VALIDATION");
});

test("পথ-স্তরে ভূমিকা-দাবি ও ভাঙা পরিচয় প্রত্যাখ্যান", async () => {
  const svc = new LegalPagesService();
  publish(svc);
  const handle = createLegalPagesRoutes(svc);
  let r = await handle({ method: "POST",
    path: "/api/platform/legal-pages/pages/terms/accept",
    actor: member,
    body: { version: "1.0.0", locale: "bn", role: "super_admin" } });
  assert.equal(r.status, 400);
  assert.equal(r.body.error.code, "FORBIDDEN_FIELD");
  r = await handle({ method: "GET",
    path: "/api/admin/platform/legal-pages/audit", actor: member });
  assert.equal(r.status, 403);
  r = await handle({ method: "GET",
    path: "/api/platform/legal-pages/pages/terms",
    actor: { tenantId: "school-1", actorId: "m-1", role: "root" } });
  assert.equal(r.status, 403);
  r = await handle({ method: "GET",
    path: "/api/platform/legal-pages/pages/%2e%2e%2fsecret",
    actor: member });
  assert.equal(r.status, 404);
});

test("ত্রুটি-বার্তা দুই ভাষায়, অন্যের তথ্য বা কর্মীর পরিচয় ফাঁস হয় না", () => {
  for (const codeName of ["VALIDATION", "FORBIDDEN", "NOT_FOUND",
    "GATE_FAILED", "NO_PUBLISHED_PAGE", "STALE_VERSION",
    "PLAIN_TEXT_ONLY", "MODULE_DISABLED"]) {
    const messages = errorMessages(codeName);
    assert.ok(messages.bn.length > 0, codeName);
    assert.ok(messages.en.length > 0, codeName);
    assert.ok(!messages.bn.includes("admin-1"));
    assert.ok(!messages.en.includes("school-1"));
  }
});

test("সম্মতির রেকর্ড বদলানো বা মোছার কোনো পদ্ধতি নেই; ফেরত কপি বদলালে মূল অক্ষত", () => {
  const svc = new LegalPagesService();
  publish(svc);
  const res = svc.acceptPage(member, "terms",
    { version: "1.0.0", locale: "bn" });
  res.record.decision = "declined";
  res.record.version = "9.9.9";
  const mine = svc.myAcceptances(member);
  assert.equal(mine.records[0].decision, "accepted");
  assert.equal(mine.records[0].version, "1.0.0");
  assert.equal(typeof svc.deleteAcceptance, "undefined");
  assert.equal(typeof svc.updateAcceptance, "undefined");
});

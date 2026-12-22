// ধাপ ৯০৫ Security যাচাই: আক্রমণ-পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { CompanySiteService } from "../service.js";
import { createCompanySiteRoutes } from "../routes.js";
import { errorMessages } from "../errors.js";

const admin = { tenantId: "org-1", actorId: "ta-1", role: "tenant_admin" };
const editor = { tenantId: "org-1", actorId: "ed-1", role: "editor" };
const viewer = { tenantId: "org-1", actorId: "v-1", role: "viewer" };
const otherAdmin = { tenantId: "org-2", actorId: "ta-9", role: "tenant_admin" };
const otherEditor = { tenantId: "org-2", actorId: "ed-9", role: "editor" };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const rejects = async (fn, expected) => assert.rejects(fn,
  (e) => e.code === expected);
const def = (over = {}) => ({
  slug: "acme-digital", displayNameBn: "অ্যাকমি ডিজিটাল",
  displayNameEn: "Acme Digital",
  taglineBn: "গোপন খসড়া ট্যাগলাইন",
  taglineEn: "Secret draft tagline",
  aboutBn: "আমরা ডিজিটাল সেবা দিই।",
  aboutEn: "We provide digital services.",
  logoFileId: "media:logo-1", logoSizeBytes: 2048, ...over });
const serviceDef = (over = {}) => ({
  serviceId: "web-care", titleBn: "ওয়েব যত্ন",
  titleEn: "Web care", summaryBn: "সাইটের যত্ন",
  summaryEn: "Site care", bodyBn: "আমরা সাইট হালনাগাদ রাখি।",
  bodyEn: "We keep sites updated.", visibility: "public",
  ...over });
const ports = {
  storagePort: async ({ tenantId, fileId }) => ({
    verified: true, tenantId, fileId, sizeBytes: 2048 }),
  domainPort: async ({ slug, revision, contentHash }) => ({
    domainBound: true, slug, revision, contentHash,
    domainRef: `dom:${slug}` }),
  publishPort: async ({ slug, revision, contentHash }) => ({
    published: true, slug, revision, contentHash,
    publicationRef: `pub:${slug}:${revision}` }),
};
function draft(svc) {
  svc.createSite(admin, def());
  svc.saveService(editor, "acme-digital", serviceDef());
}
async function published(svc) {
  draft(svc);
  svc.submitSite(editor, "acme-digital", {});
  await svc.publishSite(admin, "acme-digital", {});
}

test("কর্মী ভূমিকা grant-সহ ব্যবস্থাপনার সব পথে denied", async () => {
  const svc = new CompanySiteService(ports);
  await published(svc);
  for (const role of ["staff", "super_admin", "qa", "verifier",
    "support", "platform_admin"]) {
    const staff = { tenantId: "org-1", actorId: "s-1", role,
      staffGrant: true };
    code(() => svc.createSite(staff, def({ slug: "other-site" })),
      "FORBIDDEN");
    code(() => svc.listSites(staff), "FORBIDDEN");
    code(() => svc.getSite(staff, "acme-digital"), "FORBIDDEN");
    code(() => svc.preview(staff, "acme-digital", {}), "FORBIDDEN");
    code(() => svc.listMessages(staff, "acme-digital"),
      "FORBIDDEN");
    code(() => svc.auditTrail(staff), "FORBIDDEN");
    code(() => svc.stats(staff), "FORBIDDEN");
    await rejects(() => svc.publishSite(staff, "acme-digital", {}),
      "FORBIDDEN");
  }
  const grantedViewer = { ...viewer, staffGrant: true };
  code(() => svc.createSite(grantedViewer, def({ slug: "x-site" })),
    "FORBIDDEN");
  code(() => svc.getSite(viewer, "acme-digital"), "NOT_FOUND");
});

test("অন্য ভাড়াটের সাইট সব ব্যবস্থাপনা-পথে NOT_FOUND, তালিকায় আসে না", async () => {
  const svc = new CompanySiteService(ports);
  await published(svc);
  await svc.submitContact("acme-digital", {
    senderName: "সুমন", senderEmail: "sumon@example.com",
    subject: "প্রশ্ন", message: "জানতে চাই।",
    idempotencyKey: "sec-1" });
  code(() => svc.getSite(otherAdmin, "acme-digital"), "NOT_FOUND");
  code(() => svc.updateSite(otherEditor, "acme-digital",
    { taglineBn: "দখল" }), "NOT_FOUND");
  code(() => svc.saveService(otherEditor, "acme-digital",
    serviceDef({ serviceId: "evil" })), "NOT_FOUND");
  code(() => svc.preview(otherEditor, "acme-digital", {}),
    "NOT_FOUND");
  code(() => svc.withdrawSite(otherAdmin, "acme-digital",
    { reason: "অন্যের সাইট" }), "NOT_FOUND");
  code(() => svc.listMessages(otherAdmin, "acme-digital"),
    "NOT_FOUND");
  await rejects(() => svc.publishSite(otherAdmin, "acme-digital", {}),
    "NOT_FOUND");
  assert.equal(svc.listSites(otherAdmin).total, 0);
  assert.equal(svc.auditTrail(otherAdmin).total, 0);
  // প্রকাশ্য রূপ জনসমক্ষে থাকলেও খসড়া/ইনবক্স তাতে ফাঁস হয় না।
  const read = svc.getPublicSite("acme-digital");
  assert.doesNotMatch(JSON.stringify(read), /sumon@example/);
});

test("খসড়া অনুমানযোগ্য slug-এ জনসমক্ষে খোলে না", () => {
  const svc = new CompanySiteService(ports);
  draft(svc);
  code(() => svc.getPublicSite("acme-digital"), "NOT_FOUND");
  svc.submitSite(editor, "acme-digital", {});
  code(() => svc.getPublicSite("acme-digital"), "NOT_FOUND");
  assert.equal(svc.listSites(viewer).total, 0);
});

test("দেহে দাবি ঢোকানো যায় না: ভূমিকা, অবস্থা, domain, গ্রাহক-সংখ্যা, ফোন", () => {
  const svc = new CompanySiteService(ports);
  for (const field of ["tenantId", "actorId", "role", "staffGrant",
    "status", "published", "publicVisible", "publicationRef",
    "domainRef", "domain", "customDomain", "customerCount",
    "customers", "revenue", "verified", "certified", "phone",
    "privatePhone", "personalEmail", "viewCount"]) {
    code(() => svc.createSite(admin,
      { ...def(), [field]: "x" }), "FORBIDDEN_FIELD");
  }
  draft(svc);
  code(() => svc.saveTeamMember(editor, "acme-digital", {
    memberId: "member-1", personNameBn: "রফিক",
    personNameEn: "Rafik", roleTitleBn: "প্রধান",
    roleTitleEn: "Lead", bioBn: "অভিজ্ঞ।", bioEn: "Experienced.",
    consentFlag: true, visibility: "public",
    privatePhone: "+8801712345678" }), "FORBIDDEN_FIELD");
});

test("স্ক্রিপ্ট, HTML, বাইরের লিংক ও গোপন তথ্য কোনো লেখায় ঢোকে না", () => {
  const svc = new CompanySiteService(ports);
  for (const bad of ["<script>alert(1)</script>",
    "দেখুন https://evil.example", "javascript:alert(1)",
    "api_key=secret123"]) {
    code(() => svc.createSite(admin,
      def({ aboutBn: bad, aboutEn: "About text here." })),
    bad.startsWith("api_key") ? "SECRET_IN_CONTENT"
      : "PLAIN_TEXT_ONLY");
  }
  draft(svc);
  code(() => svc.saveService(editor, "acme-digital",
    serviceDef({ bodyBn: "<img src=x onerror=alert(1)>" })),
  "PLAIN_TEXT_ONLY");
  assert.equal(svc.getSite(admin, "acme-digital")
    .services.length, 1);
});

test("ভুয়া প্রকাশ/domain: পোর্ট ছাড়া নিজে ঘোষণার পথ নেই", async () => {
  const svc = new CompanySiteService();
  draft(svc);
  svc.submitSite(editor, "acme-digital", {});
  const pub = await svc.publishSite(admin, "acme-digital", {});
  assert.equal(pub.status, "publish_pending");
  code(() => svc.getPublicSite("acme-digital"), "NOT_FOUND");
  const stats = svc.stats(admin);
  assert.equal(stats.published, 0);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  assert.equal(stats.auditChain, false);
});

test("পথ-স্তরে দাবি ও কর্মী আটকায়, ত্রুটিতে খসড়া ফাঁস হয় না", async () => {
  const svc = new CompanySiteService(ports);
  draft(svc);
  const handle = createCompanySiteRoutes(svc);
  const base = "/api/platform/company-site";
  const staff = await handle({ method: "GET",
    path: `${base}/sites/acme-digital`,
    actor: { tenantId: "org-1", actorId: "s-1", role: "staff",
      staffGrant: true } });
  assert.equal(staff.status, 403);
  const forged = await handle({ method: "POST",
    path: `${base}/sites`, actor: admin,
    body: { ...def({ slug: "forged-site" }), tenantId: "org-2",
      published: true, domain: "evil.example",
      customerCount: 9999 } });
  assert.equal(forged.status, 400);
  assert.equal(forged.body.error.code, "FORBIDDEN_FIELD");
  const other = await handle({ method: "GET",
    path: `${base}/sites/acme-digital`, actor: otherAdmin });
  assert.equal(other.status, 404);
  assert.doesNotMatch(JSON.stringify(other.body),
    /গোপন খসড়া/);
  const pub = await handle({ method: "GET",
    path: `${base}/public/company/acme-digital` });
  assert.equal(pub.status, 404);
  assert.doesNotMatch(JSON.stringify(pub.body), /গোপন খসড়া/);
  for (const codeName of ["FORBIDDEN", "NOT_FOUND",
    "CONSENT_REQUIRED", "CLAIM_EVIDENCE_REQUIRED",
    "PRIVATE_CONTACT", "EMPTY_SERVICES", "MODULE_DISABLED",
    "SPAM_REJECTED"]) {
    const messages = errorMessages(codeName);
    assert.ok(messages.bn.length > 0);
    assert.ok(messages.en.length > 0);
  }
});

test("ফেরত কপি বদলালে মূল রেকর্ড অক্ষত; বড় ইনপুট ও সীমা কার্যকর", async () => {
  const svc = new CompanySiteService({ ...ports,
    maxServicesPerSite: 1 });
  await published(svc);
  const view = svc.getSite(admin, "acme-digital");
  view.services[0].titleBn = "বদলে দিলাম";
  view.profile.displayNameBn = "বদলে দিলাম";
  assert.equal(svc.getSite(admin, "acme-digital")
    .services[0].titleBn, "ওয়েব যত্ন");
  const read = svc.getPublicSite("acme-digital");
  read.services[0].titleBn = "বদলে দিলাম";
  assert.equal(svc.getPublicSite("acme-digital")
    .services[0].titleBn, "ওয়েব যত্ন");
  code(() => svc.saveService(editor, "acme-digital",
    serviceDef({ serviceId: "second" })), "LIMIT_REACHED");
  code(() => svc.updateSite(editor, "acme-digital",
    { aboutBn: "ক".repeat(5001) }), "VALIDATION");
  code(() => svc.createSite(admin, def({ slug: "big-logo",
    logoSizeBytes: 6 * 1024 * 1024 })), "IMAGE_TOO_LARGE");
  const audit = svc.auditTrail(admin);
  assert.equal(audit.auditChain, false);
  assert.doesNotMatch(JSON.stringify(audit), /গোপন খসড়া/);
});

test("যোগাযোগ স্প্যাম-ঢল: উৎস-সীমা ও বার্তা-সীমা কার্যকর", async () => {
  const svc = new CompanySiteService({ ...ports,
    maxMessagesPerSite: 2 });
  await published(svc);
  for (let i = 1; i <= 2; i++)
    await svc.submitContact("acme-digital", {
      senderName: `ব্যক্তি ${i}`,
      senderEmail: `person${i}@example.com`,
      subject: "প্রশ্ন", message: `বার্তা ${i} জানতে চাই।`,
      idempotencyKey: `cap-${i}` }, "source-1");
  await rejects(() => svc.submitContact("acme-digital", {
    senderName: "ব্যক্তি ৩", senderEmail: "person3@example.com",
    subject: "প্রশ্ন", message: "আরেকটি বার্তা।",
    idempotencyKey: "cap-3" }, "source-1"), "LIMIT_REACHED");
  assert.equal(svc.listMessages(admin, "acme-digital").total, 2);
});

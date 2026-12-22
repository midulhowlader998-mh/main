// ধাপ ৯১৫ Security: আক্রমণ-পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { CvSiteService } from "../service.js";
import { createCvSiteRoutes } from "../routes.js";

const owner = { tenantId: "t-1", actorId: "own-1", role: "cv_owner" };
const owner2 = { tenantId: "t-1", actorId: "own-2", role: "cv_owner" };
const employer = { tenantId: "t-1", actorId: "emp-1", role: "employer" };
const viewer = { tenantId: "t-1", actorId: "v-1", role: "viewer" };
const moderator = { tenantId: "t-1", actorId: "mod-1", role: "moderator" };
const otherTenant = { tenantId: "t-2", actorId: "own-1",
  role: "cv_owner" };
const otherViewer = { tenantId: "t-2", actorId: "v-9", role: "viewer" };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const profile = (over = {}) => ({
  slug: "rahim-uddin", headlineBn: "ওয়েব ডেভেলপার",
  headlineEn: "Web developer",
  summaryBn: "পাঁচ বছর ধরে ওয়েব অ্যাপ বানাই।",
  summaryEn: "I have built web apps for five years.",
  visibility: "public", adultDeclared: true,
  contactEmail: "rahim@example.com",
  contactPhone: "+8801700000000", ...over });
const entry = (over = {}) => ({
  entryId: "job-1", entryKind: "experience",
  titleBn: "সফটওয়্যার প্রকৌশলী", titleEn: "Software engineer",
  startLabel: "2021", endLabel: "present", sortOrder: 1, ...over });
const publishPort = async ({ slug, revision, contentHash }) => ({
  published: true, slug, revision, contentHash,
  publicationRef: `pub:${slug}:${revision}` });
const exportPort = async ({ format, revision, contentHash }) => ({
  ready: true, format, revision, contentHash,
  fileRef: `file:cv:${revision}` });
async function published(svc, over = {}) {
  svc.upsertProfile(owner, profile(over));
  svc.addEntry(owner, entry());
  await svc.publish(owner, {});
}

test("কর্মী ভূমিকা staffGrant থাকলেও সব পথে denied", async () => {
  const svc = new CvSiteService({ publishPort });
  await published(svc);
  for (const role of ["staff", "super_admin", "qa", "verifier",
    "support", "platform_admin", "tenant_admin", "editor"]) {
    const staff = { tenantId: "t-1", actorId: "s-1", role,
      staffGrant: true };
    code(() => svc.getPublic(staff, "rahim-uddin"), "FORBIDDEN");
    code(() => svc.listCvs(staff), "FORBIDDEN");
    code(() => svc.upsertProfile(staff, profile()), "FORBIDDEN");
    code(() => svc.auditTrail(staff), "FORBIDDEN");
    code(() => svc.stats(staff), "FORBIDDEN");
    code(() => svc.withdraw(staff, "rahim-uddin",
      { reason: "কর্মী প্রত্যাহার চেষ্টা" }), "FORBIDDEN");
  }
  const granted = { ...viewer, staffGrant: true };
  code(() => svc.upsertProfile(granted, profile()), "FORBIDDEN");
  code(() => svc.auditTrail(granted), "FORBIDDEN");
});

test("অন্যের সিভি সম্পাদনা, রপ্তানি ও যোগাযোগ — সব পথে NOT_FOUND বা denied", async () => {
  const svc = new CvSiteService({ publishPort, exportPort });
  await published(svc);
  const exp = await svc.requestExport(owner, {});
  // অন্য মালিকের নিজের সিভি নেই; অন্যেরটা তার কাছে অস্তিত্বহীন।
  code(() => svc.getOwnProfile(owner2), "NOT_FOUND");
  code(() => svc.updateEntry(owner2, "job-1", entry()), "NOT_FOUND");
  code(() => svc.removeEntry(owner2, "job-1"), "NOT_FOUND");
  code(() => svc.getExport(owner2, exp.exportId), "NOT_FOUND");
  code(() => svc.withdraw(owner2, "rahim-uddin",
    { reason: "অন্যেরটা বন্ধের চেষ্টা" }), "NOT_FOUND");
  code(() => svc.setContactVisibility(owner2,
    { contactVisibility: "public" }), "NOT_FOUND");
  // দর্শক/নিয়োগকর্তা লিখতে পারে না।
  for (const actor of [viewer, employer, moderator]) {
    code(() => svc.upsertProfile(actor, profile()), "FORBIDDEN");
    code(() => svc.addEntry(actor, entry()), "FORBIDDEN");
    code(() => svc.getExport(actor, exp.exportId), "FORBIDDEN");
  }
  assert.equal(svc.getOwnProfile(owner).entries.length, 1);
});

test("অন্য ভাড়াটের সিভি slug জানলেও NOT_FOUND, তালিকায় আসে না", async () => {
  const svc = new CvSiteService({ publishPort });
  await published(svc);
  code(() => svc.getPublic(otherViewer, "rahim-uddin"), "NOT_FOUND");
  assert.equal(svc.listCvs(otherViewer).cvs.length, 0);
  code(() => svc.getOwnProfile(otherTenant), "NOT_FOUND");
  // অন্য ভাড়াটে একই slug-এ নিজের সিভি বানাতে পারে, প্রথমটা অক্ষত।
  svc.upsertProfile(otherTenant, profile());
  assert.equal(svc.getPublic(viewer, "rahim-uddin")
    .headlineEn, "Web developer");
});

test("slug অনুমান করে খসড়া, pending, ব্যক্তিগত ও প্রত্যাহার করা সিভি খোলে না", async () => {
  const svc = new CvSiteService({ publishPort });
  svc.upsertProfile(owner, profile());
  svc.addEntry(owner, entry());
  code(() => svc.getPublic(viewer, "rahim-uddin"), "NOT_FOUND");
  const pending = new CvSiteService();
  pending.upsertProfile(owner, profile());
  pending.addEntry(owner, entry());
  await pending.publish(owner, {});
  code(() => pending.getPublic(employer, "rahim-uddin"),
    "NOT_FOUND");
  await svc.publish(owner, {});
  assert.ok(svc.getPublic(viewer, "rahim-uddin"));
  svc.withdraw(owner, null, { reason: "বন্ধ রাখলাম" });
  code(() => svc.getPublic(viewer, "rahim-uddin"), "NOT_FOUND");
  assert.equal(svc.listCvs(viewer).cvs.length, 0);
});

test("ব্যক্তিগত ফোন/ইমেইল অযাচিতভাবে প্রকাশ নয়: তালিকা, পর্দা, অডিট, ত্রুটিতে নয়", async () => {
  const svc = new CvSiteService({ publishPort });
  await published(svc);
  const surfaces = [
    JSON.stringify(svc.listCvs(viewer)),
    JSON.stringify(svc.listCvs(employer)),
    JSON.stringify(svc.listCvs(moderator)),
    JSON.stringify(svc.getPublic(viewer, "rahim-uddin")),
    JSON.stringify(svc.getPublic(employer, "rahim-uddin")),
    JSON.stringify(svc.getPublic(moderator, "rahim-uddin")),
    JSON.stringify(svc.screenData(viewer)),
    JSON.stringify(svc.screenData(moderator)),
    JSON.stringify(svc.auditTrail(moderator)),
    JSON.stringify(svc.stats(moderator)),
  ];
  for (const s of surfaces) {
    assert.ok(!s.includes("rahim@example.com"), s);
    assert.ok(!s.includes("8801700000000"), s);
  }
  // মডারেটর খসড়ার লেখাও দেখেন না, শুধু মেটাডেটা।
  const draftSvc = new CvSiteService();
  draftSvc.upsertProfile(owner, profile());
  assert.equal(draftSvc.listCvs(moderator).cvs.length, 0);
});

test("দেহ বা পথ দিয়ে ভূমিকা, মালিকানা, যাচাই বা প্রকাশ ঢোকানো যায় না", async () => {
  const svc = new CvSiteService({ publishPort });
  const handle = createCvSiteRoutes(svc);
  for (const body of [
    profile({ role: "moderator" }),
    profile({ ownerId: "own-2" }),
    profile({ tenantId: "t-2" }),
    profile({ staffGrant: true }),
    profile({ published: true }),
    profile({ ageVerified: true }),
    profile({ auditChain: true }),
  ]) {
    const res = await handle({ method: "PUT",
      path: "/api/platform/cv-site/profile", actor: owner, body });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, "FORBIDDEN_FIELD");
  }
  code(() => svc.getOwnProfile(owner), "NOT_FOUND");
});

test("কিল-সুইচ ও লেখা-বন্ধ: সম্পাদনা/প্রকাশ/রপ্তানি আটকায়, প্রত্যাহার ও যোগাযোগ লুকানো চলে", async () => {
  let enabled = true;
  const svc = new CvSiteService({ publishPort, exportPort,
    killSwitch: { isEnabled: (name) =>
      name === "cv_site" ? enabled : true } });
  await published(svc);
  svc.setContactVisibility(owner, { contactVisibility: "public" });
  enabled = false;
  code(() => svc.upsertProfile(owner, profile()), "MODULE_DISABLED");
  code(() => svc.addEntry(owner, entry({ entryId: "job-2" })),
    "MODULE_DISABLED");
  await assert.rejects(() => svc.publish(owner, {}),
    (e) => e.code === "MODULE_DISABLED");
  await assert.rejects(() => svc.requestExport(owner, {}),
    (e) => e.code === "MODULE_DISABLED");
  // কড়া করা ও প্রত্যাহার বন্ধ-অবস্থাতেও চলে।
  svc.setContactVisibility(owner, { contactVisibility: "hidden" });
  code(() => svc.setContactVisibility(owner,
    { contactVisibility: "employers" }), "MODULE_DISABLED");
  assert.equal(svc.getPublic(viewer, "rahim-uddin").contact, null);
  svc.clearContact(owner);
  svc.withdraw(moderator, "rahim-uddin",
    { reason: "জরুরি প্রত্যাহার" });
  code(() => svc.getPublic(viewer, "rahim-uddin"), "NOT_FOUND");
  code(() => svc.reinstate(moderator, "rahim-uddin",
    { reason: "ফেরত দেওয়ার চেষ্টা" }), "MODULE_DISABLED");
  // ভাঙা কিল-সুইচ fail-closed।
  const broken = new CvSiteService({
    killSwitch: { isEnabled: () => { throw new Error("x"); } } });
  code(() => broken.upsertProfile(owner, profile()),
    "MODULE_DISABLED");
  const frozen = new CvSiteService({ writesEnabled: false });
  code(() => frozen.upsertProfile(owner, profile()),
    "MODULE_DISABLED");
});

test("অডিট অভ্যন্তরীণ ও যোগ-মাত্র: auditChain false, ব্যক্তিগত লেখা নেই, শুধু মডারেটর", async () => {
  const svc = new CvSiteService({ publishPort });
  await published(svc);
  const trail = svc.auditTrail(moderator);
  assert.equal(trail.auditChain, false);
  assert.ok(trail.total >= 3);
  assert.ok(trail.entries.every((e) => e.tenantId === "t-1"));
  const text = JSON.stringify(trail);
  assert.ok(!text.includes("Web developer"));
  assert.ok(!text.includes("rahim@example.com"));
  code(() => svc.auditTrail(owner), "FORBIDDEN");
  code(() => svc.auditTrail(viewer), "FORBIDDEN");
  code(() => svc.stats(owner), "FORBIDDEN");
});

test("সংশোধন-সংঘর্ষ ও সীমা: পুরোনো revision-এ লেখা নয়", () => {
  const svc = new CvSiteService({ maxEntriesPerProfile: 1 });
  const created = svc.upsertProfile(owner, profile());
  svc.addEntry(owner, entry());
  code(() => svc.addEntry(owner, entry({ entryId: "job-2" })),
    "LIMIT_REACHED");
  code(() => svc.updateEntry(owner, "job-1",
    entry({ expectedRevision: created.revision })),
  "REVISION_CONFLICT");
  assert.equal(svc.getOwnProfile(owner).entries[0].titleEn,
    "Software engineer");
});

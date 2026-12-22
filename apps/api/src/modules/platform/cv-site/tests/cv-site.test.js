// ধাপ ৯১১–৯১৫ QA: মূল প্রবাহের পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CvSiteService, CV_ROLES, CV_STATES, ENTRY_KINDS,
  SKILL_LEVELS, CONTACT_VISIBILITIES, EXPORT_FORMATS, EXPORT_STATES,
  CLAIM_STATUS, RESERVED_SLUGS } from "../service.js";
import { cvSiteScreen } from "../screen.js";
import { createCvSiteRoutes, CV_SITE_ROUTES } from "../routes.js";

const owner = { tenantId: "t-1", actorId: "own-1", role: "cv_owner" };
const owner2 = { tenantId: "t-1", actorId: "own-2", role: "cv_owner" };
const employer = { tenantId: "t-1", actorId: "emp-1", role: "employer" };
const viewer = { tenantId: "t-1", actorId: "v-1", role: "viewer" };
const moderator = { tenantId: "t-1", actorId: "mod-1", role: "moderator" };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const rejects = async (fn, expected) => assert.rejects(fn,
  (e) => e.code === expected);
const profile = (over = {}) => ({
  slug: "rahim-uddin", headlineBn: "ওয়েব ডেভেলপার",
  headlineEn: "Web developer",
  summaryBn: "পাঁচ বছর ধরে ওয়েব অ্যাপ বানাই।",
  summaryEn: "I have built web apps for five years.",
  visibility: "public", adultDeclared: true, ...over });
const entry = (over = {}) => ({
  entryId: "job-1", entryKind: "experience",
  titleBn: "সফটওয়্যার প্রকৌশলী", titleEn: "Software engineer",
  organizationBn: "উদাহরণ লিমিটেড", organizationEn: "Example Ltd",
  startLabel: "2021", endLabel: "present",
  descriptionBn: "ওয়েব অ্যাপ তৈরি ও রক্ষণাবেক্ষণ।",
  descriptionEn: "Built and maintained web apps.", sortOrder: 1,
  ...over });
const skill = (over = {}) => ({
  skillId: "js", skillNameBn: "জাভাস্ক্রিপ্ট",
  skillNameEn: "JavaScript", levelLabel: "advanced",
  evidenceUrl: "https://example.com/work", ...over });
const publishPort = async ({ slug, revision, contentHash }) => ({
  published: true, slug, revision, contentHash,
  publicationRef: `pub:${slug}:${revision}` });
const exportPort = async ({ format, revision, contentHash }) => ({
  ready: true, format, revision, contentHash,
  fileRef: `file:cv:${revision}` });
function draft(svc, over = {}) {
  svc.upsertProfile(owner, profile(over));
  svc.addEntry(owner, entry());
  svc.addSkill(owner, skill());
}
async function published(svc, over = {}) {
  draft(svc, over);
  return svc.publish(owner, {});
}

test("গণনা বাঁধা: ভূমিকা ৪, অবস্থা ৪, আইটেম-ধরন ৫, স্তর ৪, যোগাযোগ-পছন্দ ৩, রপ্তানি ১+৩, পথ ২১", () => {
  assert.equal(CV_ROLES.length, 4);
  assert.equal(CV_STATES.length, 4);
  assert.equal(ENTRY_KINDS.length, 5);
  assert.equal(SKILL_LEVELS.length, 4);
  assert.equal(CONTACT_VISIBILITIES.length, 3);
  assert.equal(EXPORT_FORMATS.length, 1);
  assert.equal(EXPORT_STATES.length, 3);
  assert.equal(CV_SITE_ROUTES.length, 21);
  assert.equal(CLAIM_STATUS, "self_declared_unverified");
  assert.ok(RESERVED_SLUGS.includes("admin"));
});

test("পুরো প্রবাহ: প্রোফাইল, আইটেম, দক্ষতা, পূর্বদর্শন, প্রকাশ, দর্শকের পড়া, PDF রপ্তানি", async () => {
  const svc = new CvSiteService({ publishPort, exportPort });
  const created = svc.upsertProfile(owner, profile());
  assert.equal(created.status, "draft");
  assert.equal(created.claimStatus, "self_declared_unverified");
  assert.equal(created.ageVerified, false);
  code(() => svc.getPublic(viewer, "rahim-uddin"), "NOT_FOUND");
  svc.addEntry(owner, entry());
  svc.addSkill(owner, skill());
  const prev = svc.preview(owner);
  assert.equal(prev.viewport, "mobile");
  assert.equal(prev.preview.entries.length, 1);
  assert.ok(!prev.warnings.includes("empty_cv"));
  const pub = await svc.publish(owner, {});
  assert.equal(pub.status, "published");
  assert.equal(pub.publicVisible, true);
  const seen = svc.getPublic(viewer, "rahim-uddin");
  assert.equal(seen.headlineEn, "Web developer");
  assert.equal(seen.entries[0].claimStatus,
    "self_declared_unverified");
  assert.equal(seen.skills[0].claimStatus,
    "self_declared_unverified");
  assert.equal(seen.contact, null);
  const exp = await svc.requestExport(owner, { format: "pdf" });
  assert.equal(exp.status, "export_ready");
  assert.equal(exp.generatedFromRevision, pub.publishedRevision);
  assert.ok(exp.fileRef);
  const again = await svc.publish(owner, {});
  assert.equal(again.alreadyPublished, true);
});

test("প্রকাশ-পোর্ট অসংযুক্ত: publish_pending, জনসমক্ষে নয়, দর্শকের কাছে অস্তিত্বহীন, রপ্তানিও নয়", async () => {
  const svc = new CvSiteService();
  draft(svc);
  const pub = await svc.publish(owner, {});
  assert.equal(pub.status, "publish_pending");
  assert.equal(pub.publicationStatus, "pending_port_unbound");
  assert.equal(pub.publicVisible, false);
  code(() => svc.getPublic(viewer, "rahim-uddin"), "NOT_FOUND");
  code(() => svc.getPublic(employer, "rahim-uddin"), "NOT_FOUND");
  assert.equal(svc.listCvs(viewer).cvs.length, 0);
  await rejects(() => svc.requestExport(owner, {}),
    "EXPORT_NOT_PUBLISHED");
  const stats = svc.stats(moderator);
  assert.equal(stats.publishPending, 1);
  assert.equal(stats.published, 0);
  assert.deepEqual([stats.customers, stats.revenue, stats.pilot],
    [0, 0, 0]);
});

test("পোর্টের অস্বীকার, ব্যর্থতা, অমিল ও সূত্রহীন দাবি — চার ক্ষেত্রেই pending", async () => {
  const ports = [
    async () => ({ published: false }),
    async () => { throw new Error("down"); },
    async () => ({ published: true, slug: "other-cv",
      publicationRef: "pub:other" }),
    async () => ({ published: true }),
  ];
  for (const port of ports) {
    const svc = new CvSiteService({ publishPort: port });
    draft(svc);
    const pub = await svc.publish(owner, {});
    assert.equal(pub.status, "publish_pending");
    assert.equal(pub.publicVisible, false);
    code(() => svc.getPublic(viewer, "rahim-uddin"), "NOT_FOUND");
  }
});

test("খালি সিভি ও ব্যক্তিগত দৃশ্যমানতায় প্রকাশ নয়", async () => {
  const svc = new CvSiteService({ publishPort });
  svc.upsertProfile(owner, profile());
  await rejects(() => svc.publish(owner, {}), "EMPTY_CV");
  svc.addEntry(owner, entry());
  svc.upsertProfile(owner, profile({ visibility: "private" }));
  await rejects(() => svc.publish(owner, {}), "VISIBILITY_PRIVATE");
  assert.equal(svc.preview(owner).warnings
    .includes("visibility_private"), true);
});

test("শিশুর সিভি নয়: প্রাপ্তবয়স্ক ঘোষণা ছাড়া প্রোফাইলই নয়, ঘোষণা যাচাই নয়", () => {
  const svc = new CvSiteService();
  code(() => svc.upsertProfile(owner,
    profile({ adultDeclared: false })), "CHILD_CV_FORBIDDEN");
  const noFlag = profile(); delete noFlag.adultDeclared;
  code(() => svc.upsertProfile(owner, noFlag), "CHILD_CV_FORBIDDEN");
  code(() => svc.upsertProfile(owner,
    profile({ dateOfBirth: "2015-01-01" })), "FORBIDDEN_FIELD");
  const created = svc.upsertProfile(owner, profile());
  assert.equal(created.adultDeclared, true);
  assert.equal(created.ageVerified, false);
});

test("ভুয়া যোগ্যতা/সনদ যাচাইয়ের দাবি বসানো যায় না; সনদ-দাবিও স্ব-ঘোষণা", () => {
  const svc = new CvSiteService({ publishPort });
  svc.upsertProfile(owner, profile());
  for (const f of ["verified", "certificateVerified",
    "qualificationVerified", "endorsedBy", "claimStatus",
    "published", "publicationRef", "viewCount"])
    code(() => svc.addEntry(owner, entry({ [f]: true })),
      "FORBIDDEN_FIELD");
  const cert = svc.addEntry(owner, entry({
    entryId: "cert-1", entryKind: "certificate_claim",
    titleBn: "ক্লাউড সনদ", titleEn: "Cloud certificate",
    evidenceUrl: "https://example.com/cert" }));
  assert.equal(cert.entry.claimStatus, "self_declared_unverified");
});

test("যোগাযোগ মালিকের নিয়ন্ত্রণে: সাধারণত লুকানো, নিয়োগকর্তা-পছন্দ, প্রকাশ্য-পছন্দ, তাৎক্ষণিক লুকানো", async () => {
  const svc = new CvSiteService({ publishPort });
  draft(svc, { contactEmail: "rahim@example.com",
    contactPhone: "+8801700000000" });
  await svc.publish(owner, {});
  assert.equal(svc.getPublic(viewer, "rahim-uddin").contact, null);
  assert.equal(svc.getPublic(employer, "rahim-uddin").contact, null);
  svc.setContactVisibility(owner, { contactVisibility: "employers" });
  assert.equal(svc.getPublic(viewer, "rahim-uddin").contact, null);
  assert.equal(svc.getPublic(employer, "rahim-uddin")
    .contact.contactEmail, "rahim@example.com");
  assert.equal(svc.getPublic(moderator, "rahim-uddin").contact, null);
  svc.setContactVisibility(owner, { contactVisibility: "public" });
  assert.ok(svc.getPublic(viewer, "rahim-uddin").contact);
  svc.setContactVisibility(owner, { contactVisibility: "hidden" });
  assert.equal(svc.getPublic(viewer, "rahim-uddin").contact, null);
  svc.setContactVisibility(owner, { contactVisibility: "public" });
  svc.clearContact(owner);
  const seen = svc.getPublic(viewer, "rahim-uddin");
  assert.equal(seen.contact, null);
  assert.equal(seen.contactVisibility, "hidden");
  assert.equal(svc.getOwnProfile(owner).contactEmail, null);
});

test("বিবরণে ফোন/ইমেইল রাখা যায় না, যাতে লুকানোর পছন্দ ফাঁস না হয়", () => {
  const svc = new CvSiteService();
  code(() => svc.upsertProfile(owner, profile({
    summaryEn: "Reach me at rahim@example.com any time." })),
  "CONTACT_IN_TEXT");
  svc.upsertProfile(owner, profile());
  code(() => svc.addEntry(owner, entry({
    descriptionBn: "যোগাযোগ 01700000000 নম্বরে।" })),
  "CONTACT_IN_TEXT");
  assert.equal(svc.getOwnProfile(owner).entries.length, 0);
});

test("খসড়া বদলালে প্রকাশিত ছবি বদলায় না; আবার প্রকাশে নতুন ছবি", async () => {
  const svc = new CvSiteService({ publishPort });
  await published(svc);
  svc.updateEntry(owner, "job-1", entry({
    titleEn: "Senior software engineer",
    titleBn: "জ্যেষ্ঠ সফটওয়্যার প্রকৌশলী" }));
  assert.equal(svc.getPublic(viewer, "rahim-uddin")
    .entries[0].titleEn, "Software engineer");
  assert.equal(svc.getOwnProfile(owner).hasUnpublishedChanges, true);
  await svc.publish(owner, {});
  assert.equal(svc.getPublic(viewer, "rahim-uddin")
    .entries[0].titleEn, "Senior software engineer");
});

test("প্রত্যাহারে পৃষ্ঠা ও পুরোনো PDF দুটোই বন্ধ; মালিক আবার প্রকাশ করতে পারেন", async () => {
  const svc = new CvSiteService({ publishPort, exportPort });
  await published(svc);
  const exp = await svc.requestExport(owner, {});
  assert.equal(exp.status, "export_ready");
  svc.withdraw(owner, null, { reason: "আপাতত বন্ধ রাখছি" });
  code(() => svc.getPublic(viewer, "rahim-uddin"), "NOT_FOUND");
  const after = svc.getExport(owner, exp.exportId);
  assert.equal(after.status, "revoked");
  assert.equal(after.fileRef, null);
  await rejects(() => svc.requestExport(owner, {}),
    "EXPORT_NOT_PUBLISHED");
  const repub = await svc.publish(owner, {});
  assert.equal(repub.status, "published");
  assert.ok(svc.getPublic(viewer, "rahim-uddin"));
});

test("রপ্তানি-পোর্ট অসংযুক্ত/অমিল: export_pending, ভুয়া ফাইল নয়", async () => {
  const svc = new CvSiteService({ publishPort });
  await published(svc);
  const exp = await svc.requestExport(owner, {});
  assert.equal(exp.status, "export_pending");
  assert.equal(exp.exportStatus, "pending_port_unbound");
  assert.equal(exp.fileRef, null);
  const svc2 = new CvSiteService({ publishPort,
    exportPort: async () => ({ ready: true, revision: 999,
      fileRef: "file:other" }) });
  await published(svc2);
  const exp2 = await svc2.requestExport(owner, {});
  assert.equal(exp2.status, "export_pending");
  assert.equal(exp2.exportStatus, "pending_port_mismatch");
  assert.equal(exp2.fileRef, null);
});

test("প্রান্তিক: শেষের চিহ্ন শুরুর আগে, একই দক্ষতা বারবার, দ্বৈত জমা, সংঘর্ষ", () => {
  const svc = new CvSiteService();
  svc.upsertProfile(owner, profile());
  code(() => svc.addEntry(owner, entry({
    startLabel: "2023", endLabel: "2021" })), "DATE_ORDER");
  code(() => svc.addEntry(owner, entry({
    startLabel: "2023-06", endLabel: "2023-01" })), "DATE_ORDER");
  const first = svc.addEntry(owner, entry());
  const dup = svc.addEntry(owner, entry());
  assert.equal(dup.alreadyExists, true);
  assert.equal(dup.revision, first.revision);
  code(() => svc.addEntry(owner, entry({ titleEn: "Other role" })),
    "ENTRY_EXISTS");
  svc.addSkill(owner, skill());
  assert.equal(svc.addSkill(owner, skill()).alreadyExists, true);
  code(() => svc.addSkill(owner, skill({ skillId: "js-2",
    skillNameBn: "জেএস" })), "DUPLICATE_SKILL");
  code(() => svc.addSkill(owner, skill({ levelLabel: "expert" })),
    "SKILL_EXISTS");
});

test("প্রমাণের লিংক: শুধু নিরাপদ https, ক্ষতিকর/স্থানীয়/পরিচয়সহ লিংক নয়", () => {
  const svc = new CvSiteService();
  svc.upsertProfile(owner, profile());
  for (const bad of ["http://example.com/x",
    "javascript:alert(1)", "https://localhost/x",
    "https://127.0.0.1/x", "https://192.168.1.5/x",
    "https://user:pass@example.com/x", "not a url"])
    code(() => svc.addSkill(owner, skill({ evidenceUrl: bad })),
      "INVALID_EVIDENCE_URL");
  assert.equal(svc.getOwnProfile(owner).skills.length, 0);
  const ok = svc.addSkill(owner, skill());
  assert.equal(ok.skill.claimStatus, "self_declared_unverified");
});

test("অতিলম্বা বিবরণ, স্ক্রিপ্ট ও গোপন তথ্য প্রত্যাখ্যান, তথ্য অপরিবর্তিত", () => {
  const svc = new CvSiteService();
  svc.upsertProfile(owner, profile());
  code(() => svc.addEntry(owner, entry({
    descriptionEn: "x".repeat(2001) })), "VALIDATION");
  code(() => svc.addEntry(owner, entry({
    descriptionEn: "<script>alert(1)</script>" })),
  "PLAIN_TEXT_ONLY");
  code(() => svc.addEntry(owner, entry({
    descriptionEn: "api_key=abc123" })), "SECRET_IN_CONTENT");
  assert.equal(svc.getOwnProfile(owner).entries.length, 0);
});

test("slug: সংরক্ষিত নয়, অন্যের slug সংঘর্ষ, প্রকাশের পর বদল নয়", async () => {
  const svc = new CvSiteService({ publishPort });
  code(() => svc.upsertProfile(owner, profile({ slug: "admin" })),
    "SLUG_RESERVED");
  await published(svc);
  code(() => svc.upsertProfile(owner2, profile()),
    "SLUG_EXISTS");
  code(() => svc.upsertProfile(owner,
    profile({ slug: "rahim-new" })), "SLUG_LOCKED");
});

test("ব্যক্তিগত করলে প্রকাশিত পৃষ্ঠা ও রপ্তানি বন্ধ হয়ে যায়", async () => {
  const svc = new CvSiteService({ publishPort, exportPort });
  await published(svc);
  const exp = await svc.requestExport(owner, {});
  svc.upsertProfile(owner, profile({ visibility: "private" }));
  code(() => svc.getPublic(viewer, "rahim-uddin"), "NOT_FOUND");
  assert.equal(svc.getExport(owner, exp.exportId).status, "revoked");
});

test("মডারেটর প্রত্যাহার: মালিক নিজে আবার প্রকাশ নয়, ফেরত পেলে খসড়া", async () => {
  const svc = new CvSiteService({ publishPort });
  await published(svc);
  svc.withdraw(moderator, "rahim-uddin",
    { reason: "অপব্যবহারের অভিযোগ যাচাই চলছে" });
  code(() => svc.getPublic(viewer, "rahim-uddin"), "NOT_FOUND");
  await rejects(() => svc.publish(owner, {}), "MODERATOR_WITHDRAWN");
  svc.withdraw(owner, null, { reason: "নিজেও বন্ধ রাখলাম" });
  await rejects(() => svc.publish(owner, {}), "MODERATOR_WITHDRAWN");
  const back = svc.reinstate(moderator, "rahim-uddin",
    { reason: "অভিযোগ প্রমাণিত হয়নি" });
  assert.equal(back.status, "draft");
  code(() => svc.getPublic(viewer, "rahim-uddin"), "NOT_FOUND");
  const repub = await svc.publish(owner, {});
  assert.equal(repub.status, "published");
});

test("পর্দা: একটিমাত্র ভাষা-বদল, মোবাইল-প্রথম, যাচাইহীন ও pending-এর সৎ লেবেল দুই ভাষায়", async () => {
  const svc = new CvSiteService();
  draft(svc, { contactEmail: "rahim@example.com" });
  await svc.publish(owner, {});
  for (const loc of ["bn", "en"]) {
    const screen = cvSiteScreen(svc.screenData(owner), loc);
    assert.equal(screen.languageToggle.count, 1);
    assert.equal(screen.layout, "mobile_first_cards");
    assert.equal(screen.minTouchTargetPx, 44);
    assert.equal(screen.status, "publish_pending");
    assert.ok(screen.statusLabel.length > 3);
    assert.ok(screen.unverifiedLabel.length > 10);
    assert.ok(screen.ageUnverifiedLabel.length > 10);
    assert.ok(screen.publishPortLabel.length > 10);
    assert.ok(screen.exportPortLabel.length > 10);
    assert.equal(screen.auditChain, false);
    assert.ok(!JSON.stringify(screen)
      .includes("rahim@example.com"));
  }
  const empty = cvSiteScreen(
    new CvSiteService().screenData(viewer), "bn");
  assert.equal(empty.state, "empty");
  assert.ok(empty.emptyLabel.length > 3);
});

test("পথ-কারখানা: খণ্ডের API এই নাম-স্থানে, ত্রুটিতে বাংলা+ইংরেজি বার্তা", async () => {
  const svc = new CvSiteService({ publishPort, exportPort });
  const handle = createCvSiteRoutes(svc);
  const put = await handle({ method: "PUT",
    path: "/api/platform/cv-site/profile", actor: owner,
    body: profile() });
  assert.equal(put.status, 200);
  const post = await handle({ method: "POST",
    path: "/api/platform/cv-site/entries", actor: owner,
    body: entry() });
  assert.equal(post.status, 201);
  const patch = await handle({ method: "PATCH",
    path: "/api/platform/cv-site/entries/job-1", actor: owner,
    body: entry({ titleEn: "Senior engineer" }) });
  assert.equal(patch.status, 200);
  await handle({ method: "POST",
    path: "/api/platform/cv-site/publish", actor: owner, body: {} });
  const pub = await handle({ method: "GET",
    path: "/api/platform/cv-site/public/rahim-uddin",
    actor: viewer });
  assert.equal(pub.status, 200);
  const exp = await handle({ method: "POST",
    path: "/api/platform/cv-site/export", actor: owner, body: {} });
  assert.equal(exp.status, 201);
  assert.equal(exp.body.status, "export_ready");
  const missing = await handle({ method: "GET",
    path: "/api/platform/cv-site/public/no-such-cv", actor: viewer });
  assert.equal(missing.status, 404);
  assert.ok(missing.body.error.messages.bn.length > 3);
  assert.ok(missing.body.error.messages.en.length > 3);
  assert.equal(missing.body.screen.languageToggle.count, 1);
});

test("মাইগ্রেশন: উপসর্গসহ ৫ টেবিল, RLS, down, তারিখ/সময় ও যাচাই কলাম নেই", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_cv_site.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_cv_site.down.sql", import.meta.url), "utf8");
  for (const t of ["platform_cv_profiles", "platform_cv_entries",
    "platform_cv_skills", "platform_cv_exports",
    "platform_cv_audit"]) {
    assert.ok(sql.includes(`CREATE TABLE ${t}`), t);
    assert.ok(sql.includes(
      `ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`), t);
    assert.ok(down.includes(`DROP TABLE IF EXISTS ${t}`), t);
  }
  assert.ok(!/timestamptz|timestamp|date_of_birth|birth_date/i
    .test(sql));
  assert.ok(!/\bverified\b|certificate_verified|endorsed/i.test(
    sql.replace(/unverified/g, "")));
  assert.ok(sql.includes("self_declared_unverified"));
  assert.ok(sql.includes("adult_declared = true"));
});

// ধাপ ৮৭১–৮৭৫ QA: মূল প্রবাহের পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { FormBuilderService, FORM_ROLES, STAFF_ROLES, FORM_TYPES,
  FORM_STATES, SUBMISSION_STATES, NOTIFICATION_STATES,
  FORM_PATTERNS, FORM_CLASSIFICATIONS, VISIBILITY_OPERATORS,
  FILE_MIME_TYPES } from "../service.js";
import { formBuilderScreen } from "../screen.js";
import { createFormBuilderRoutes, FORM_BUILDER_ROUTES }
  from "../routes.js";

const admin = { tenantId: "school-1", actorId: "ta-1", role: "tenant_admin" };
const editor = { tenantId: "school-1", actorId: "ed-1", role: "form_editor" };
const filler = { tenantId: "school-1", actorId: "ff-1", role: "form_filler" };
const viewer = { tenantId: "school-1", actorId: "sv-1", role: "submission_viewer" };
const member = { tenantId: "school-1", actorId: "m-1", role: "member" };
const staff = { tenantId: "school-1", actorId: "sa-1", role: "super_admin", staffGrant: true };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const rejects = async (fn, expected) => assert.rejects(fn,
  (e) => e.code === expected);
const storePort = async ({ submissionId }) => ({
  stored: true, submissionId, storeRef: `store:${submissionId}` });
const notifyPort = async ({ submissionId }) => ({
  sent: true, submissionId, notificationRef: `mail:${submissionId}` });
const filePort = async ({ fileRef }) => ({
  verified: true, fileRef, verificationRef: `file:${fileRef}` });
const svc = (over = {}) => new FormBuilderService({
  submissionStorePort: storePort, notificationPort: notifyPort,
  fileValidationPort: filePort, ...over });
const form = (over = {}) => ({
  slug: "admission-interest",
  titleBn: "ভর্তির আগ্রহ", titleEn: "Admission interest",
  successMessageBn: "ধন্যবাদ, জমা পেয়েছি।",
  successMessageEn: "Thank you, received.",
  notifyEmail: "office@example.com",
  fields: [
    { fieldKey: "full_name", type: "text", required: true,
      labelBn: "পুরো নাম", labelEn: "Full name",
      validation: { minLength: 2, maxLength: 80 } },
    { fieldKey: "email", type: "text", required: true,
      labelBn: "ইমেইল", labelEn: "Email",
      classification: "personal",
      purposeBn: "যোগাযোগের জন্য", purposeEn: "For contact",
      validation: { pattern: "email" } },
    { fieldKey: "has_question", type: "boolean", required: true,
      labelBn: "প্রশ্ন আছে কি", labelEn: "Has a question" },
    { fieldKey: "question", type: "long_text",
      labelBn: "প্রশ্ন", labelEn: "Question",
      visibility: { dependsOnFieldKey: "has_question",
        operator: "equals", value: true } },
  ], ...over });
const values = (over = {}) => ({
  full_name: "রহিম উদ্দিন", email: "rahim@example.com",
  has_question: false, ...over });
async function published(s, body = form()) {
  const f = s.createForm(editor, body);
  s.publishForm(editor, f.slug, {});
  return s.getForm(editor, f.slug);
}

test("গণনা বাঁধা: ভূমিকা ৬, কর্মী ১, ধরন ৮, অবস্থা ৩, জমা ২, বিজ্ঞপ্তি ৪, আকার ৪, শ্রেণি ২, অপারেটর ৫, ফাইল-ধরন ৫, পথ ১৪", () => {
  assert.equal(FORM_ROLES.length, 6);
  assert.deepEqual([...STAFF_ROLES], ["super_admin"]);
  assert.equal(FORM_TYPES.length, 8);
  assert.equal(FORM_STATES.length, 3);
  assert.deepEqual([...SUBMISSION_STATES], ["pending", "stored"]);
  assert.equal(NOTIFICATION_STATES.length, 4);
  assert.equal(FORM_PATTERNS.length, 4);
  assert.equal(FORM_CLASSIFICATIONS.length, 2);
  assert.equal(VISIBILITY_OPERATORS.length, 5);
  assert.equal(FILE_MIME_TYPES.length, 5);
  assert.equal(FORM_BUILDER_ROUTES.length, 14);
  assert.equal(new Set(FORM_BUILDER_ROUTES).size, 14);
});

test("পুরো প্রবাহ: বানানো, প্রকাশ, জমা সংরক্ষিত, বিজ্ঞপ্তি পাঠানো, দর্শক দেখেন", async () => {
  const s = svc();
  const f = await published(s);
  assert.equal(f.status, "published");
  assert.equal(f.fieldCount, 4);
  assert.equal(f.personalFieldCount, 1);
  const receipt = await s.submitForm(filler, f.slug,
    { values: values(), idempotencyKey: "submit-0001" });
  assert.equal(receipt.status, "stored");
  assert.equal(receipt.notificationStatus, "sent");
  assert.equal(receipt.alreadySubmitted, false);
  assert.equal("values" in receipt, false);
  const listed = s.listSubmissions(viewer, f.slug);
  assert.equal(listed.total, 1);
  assert.equal(listed.submissions[0].values.full_name, "রহিম উদ্দিন");
  assert.deepEqual(listed.counts, { submissions: 1, pending: 0,
    stored: 1, notificationsNotSent: 0, notificationsSent: 1,
    notificationsFailed: 0 });
});

test("পোর্ট অসংযুক্ত হলে জমা pending ও বিজ্ঞপ্তি not_sent, সফল দাবি নয়", async () => {
  const s = new FormBuilderService();
  const f = await published(s);
  const receipt = await s.submitForm(filler, f.slug,
    { values: values(), idempotencyKey: "submit-0002" });
  assert.equal(receipt.status, "pending");
  assert.equal(receipt.notificationStatus, "not_sent");
  assert.equal(receipt.submissionPortBound, false);
  const screen = formBuilderScreen(s.screenData(editor, f.slug), "bn");
  assert.match(screen.submissionPortLabel, /pending/);
  assert.match(screen.notificationPortLabel, /not_sent/);
  assert.equal(screen.submissionCounts.pending, 1);
});

test("সংরক্ষণ হলেও বিজ্ঞপ্তি পোর্ট অসংযুক্ত হলে not_sent, ব্যর্থ হলে failed", async () => {
  const unbound = svc({ notificationPort: null });
  await published(unbound);
  const r1 = await unbound.submitForm(filler, "admission-interest",
    { values: values(), idempotencyKey: "submit-0003" });
  assert.equal(r1.status, "stored");
  assert.equal(r1.notificationStatus, "not_sent");
  const failing = svc({ notificationPort: async () => {
    throw new Error("down"); } });
  await published(failing);
  const r2 = await failing.submitForm(filler, "admission-interest",
    { values: values(), idempotencyKey: "submit-0004" });
  assert.equal(r2.status, "stored");
  assert.equal(r2.notificationStatus, "failed");
});

test("বিজ্ঞপ্তির ঠিকানা না থাকলে not_configured", async () => {
  const s = svc();
  await published(s, form({ notifyEmail: null }));
  const r = await s.submitForm(filler, "admission-interest",
    { values: values(), idempotencyKey: "submit-0005" });
  assert.equal(r.notificationStatus, "not_configured");
});

test("দ্বৈত জমা: একই চাবি ও মানে আগেরটাই, ভিন্ন মানে সংঘর্ষ", async () => {
  const s = svc();
  await published(s);
  const first = await s.submitForm(filler, "admission-interest",
    { values: values(), idempotencyKey: "submit-0006" });
  const again = await s.submitForm(filler, "admission-interest",
    { values: values(), idempotencyKey: "submit-0006" });
  assert.equal(again.alreadySubmitted, true);
  assert.equal(again.submissionId, first.submissionId);
  assert.equal(s.listSubmissions(viewer, "admission-interest").total, 1);
  await rejects(() => s.submitForm(filler, "admission-interest",
    { values: values({ full_name: "করিম" }),
      idempotencyKey: "submit-0006" }), "IDEMPOTENCY_CONFLICT");
});

test("ভুল মান, লুকানো ক্ষেত্র ও অজানা ক্ষেত্রে জমা তৈরি হয় না", async () => {
  const s = svc();
  await published(s);
  await assert.rejects(() => s.submitForm(filler,
    "admission-interest", { idempotencyKey: "submit-0007",
      values: values({ email: "ভুল", question: "লুকানো",
        extra: 1 }) }),
    (e) => e.code === "VALIDATION"
      && e.details.errors.length === 3);
  assert.equal(s.listSubmissions(viewer, "admission-interest").total, 0);
});

test("শর্তের ক্ষেত্র দেখালে বাধ্যতামূলক ভাব ও মান যাচাই হয়", async () => {
  const s = svc();
  await published(s, form({ fields: [
    ...form().fields.slice(0, 3),
    { fieldKey: "question", type: "long_text", required: true,
      labelBn: "প্রশ্ন", labelEn: "Question",
      visibility: { dependsOnFieldKey: "has_question",
        operator: "equals", value: true } },
  ] }));
  const hidden = await s.submitForm(filler, "admission-interest",
    { values: values(), idempotencyKey: "submit-0008" });
  assert.equal(hidden.status, "stored");
  await rejects(() => s.submitForm(filler, "admission-interest",
    { values: values({ has_question: true }),
      idempotencyKey: "submit-0009" }), "VALIDATION");
  const shown = await s.submitForm(filler, "admission-interest",
    { values: values({ has_question: true, question: "কবে শুরু?" }),
      idempotencyKey: "submit-0010" });
  assert.equal(shown.status, "stored");
});

test("জমা বন্ধ থাকলে গ্রহণ নয়, আবার খুললে হয়", async () => {
  const s = svc();
  await published(s);
  s.setSubmissionsOpen(editor, "admission-interest", { open: false });
  await rejects(() => s.submitForm(filler, "admission-interest",
    { values: values(), idempotencyKey: "submit-0011" }),
    "SUBMISSIONS_CLOSED");
  s.setSubmissionsOpen(editor, "admission-interest", { open: true });
  const r = await s.submitForm(filler, "admission-interest",
    { values: values(), idempotencyKey: "submit-0011" });
  assert.equal(r.status, "stored");
});

test("প্রকাশিত ফর্মের ক্ষেত্র বদল নয়, নাম ও বার্তা বদল হয়", async () => {
  const s = svc();
  await published(s);
  code(() => s.updateForm(editor, "admission-interest",
    { fields: form().fields.slice(0, 2) }), "FORM_IMMUTABLE");
  const renamed = s.updateForm(editor, "admission-interest",
    { titleBn: "নতুন নাম", titleEn: "New name" });
  assert.equal(renamed.titleBn, "নতুন নাম");
  assert.equal(renamed.fieldCount, 4);
});

test("খসড়া বদল হয়, দ্বৈত ঠিকানা একই সংজ্ঞায় আগেরটাই, ভিন্নে সংঘর্ষ", () => {
  const s = svc();
  const first = s.createForm(editor, form());
  const again = s.createForm(editor, form());
  assert.equal(again.alreadyExists, true);
  assert.equal(again.revision, first.revision);
  code(() => s.createForm(editor,
    form({ titleEn: "Different" })), "FORM_EXISTS");
  const changed = s.updateForm(editor, "admission-interest",
    { fields: form().fields.slice(0, 2) });
  assert.equal(changed.fieldCount, 2);
});

test("ফাইলসহ জমা: যাচাই পোর্ট থাকলে হয়, না থাকলে গ্রহণ নয়", async () => {
  const withFile = form({ fields: [
    { fieldKey: "document", type: "file", required: true,
      labelBn: "নথি", labelEn: "Document",
      validation: { allowedMimeTypes: ["application/pdf"],
        maxSizeBytes: 100000 } },
  ] });
  const fileValue = { document: { fileRef: "files/doc-1",
    mimeType: "application/pdf", sizeBytes: 500 } };
  const s = svc();
  await published(s, withFile);
  const r = await s.submitForm(filler, "admission-interest",
    { values: fileValue, idempotencyKey: "submit-0012" });
  assert.equal(r.status, "stored");
  const unbound = svc({ fileValidationPort: null });
  await published(unbound, withFile);
  await assert.rejects(() => unbound.submitForm(filler,
    "admission-interest",
    { values: fileValue, idempotencyKey: "submit-0013" }),
    (e) => e.details.errors[0].code
      === "FILE_VALIDATION_UNAVAILABLE");
  assert.equal(unbound.listSubmissions(viewer,
    "admission-interest").total, 0);
});

test("রপ্তানি ও পর্যালোচনা: দর্শক পারেন, সূত্র-ইনজেকশন আটকায়", async () => {
  const s = svc();
  await published(s);
  const r = await s.submitForm(filler, "admission-interest",
    { values: values({ full_name: "=2+2" }),
      idempotencyKey: "submit-0014" });
  const exported = s.exportSubmissions(viewer, "admission-interest");
  assert.equal(exported.total, 1);
  assert.match(exported.csv, /"'=2\+2"/);
  const reviewed = s.reviewSubmission(viewer,
    "admission-interest", r.submissionId, { reviewed: true });
  assert.equal(reviewed.reviewStatus, "reviewed");
});

test("সংবেদনশীল ক্ষেত্রের মান দর্শকের কাছে ঢাকা, অ্যাডমিন দেখেন", async () => {
  const s = svc();
  await published(s, form({ fields: [
    { fieldKey: "health_note", type: "long_text", required: true,
      labelBn: "স্বাস্থ্যের তথ্য", labelEn: "Health note",
      classification: "personal", sensitive: true,
      purposeBn: "সেবার জন্য", purposeEn: "For the service" },
  ] }));
  await s.submitForm(filler, "admission-interest",
    { values: { health_note: "গোপনীয় বিবরণ" },
      idempotencyKey: "submit-0015" });
  const seen = s.listSubmissions(viewer, "admission-interest");
  assert.equal(seen.submissions[0].values.health_note, "•••");
  assert.equal(seen.submissions[0].sensitiveMasked, true);
  const adminSeen = s.listSubmissions(admin, "admission-interest");
  assert.equal(adminSeen.submissions[0].values.health_note,
    "গোপনীয় বিবরণ");
  assert.match(s.exportSubmissions(viewer,
    "admission-interest").csv, /•••/);
});

test("পর্দা: একটিমাত্র বাংলা|EN, দুই ভাষায় শিরোনাম, সীমা লেখা", async () => {
  const s = svc();
  await published(s);
  const bn = formBuilderScreen(s.screenData(filler,
    "admission-interest"), "bn");
  assert.equal(bn.languageToggle.count, 1);
  assert.equal(bn.headline, "ফর্ম নির্মাতা");
  assert.match(bn.sensitiveLimitLabel, /পাসওয়ার্ড/);
  assert.equal(bn.canSubmit, true);
  assert.equal(bn.submissionCounts, null);
  const en = formBuilderScreen(s.screenData(filler,
    "admission-interest"), "en");
  assert.equal(en.headline, "Form builder");
  assert.equal(en.fieldCards[0].title, "Full name");
  assert.equal(en.auditChain, false);
  assert.equal(en.live, false);
});

test("পথ-কারখানা: তৈরি, প্রকাশ, জমা, জমার তালিকা পথে চলে", async () => {
  const s = svc();
  const handle = createFormBuilderRoutes(s);
  const base = "/api/platform/form-builder";
  const created = await handle({ method: "POST",
    path: `${base}/forms`, actor: editor, body: form() });
  assert.equal(created.status, 201);
  const pub = await handle({ method: "POST",
    path: `${base}/forms/admission-interest/publish`,
    actor: editor, body: {} });
  assert.equal(pub.status, 200);
  const sub = await handle({ method: "POST",
    path: `${base}/forms/admission-interest/submissions`,
    actor: filler,
    body: { values: values(), idempotencyKey: "submit-0016" } });
  assert.equal(sub.status, 201);
  assert.equal(sub.body.status, "stored");
  const list = await handle({ method: "GET",
    path: `${base}/forms/admission-interest/submissions`,
    actor: viewer });
  assert.equal(list.body.total, 1);
  const screen = await handle({ method: "GET",
    path: `${base}/screen`, actor: filler,
    query: { form: "admission-interest" } });
  assert.equal(screen.body.screen.languageToggle.count, 1);
});

test("মাইগ্রেশন: ৬ টেবিল, RLS, তারিখ-সময় কলাম নেই, down আছে", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_form_builder.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_form_builder.down.sql", import.meta.url),
    "utf8");
  assert.equal((sql.match(/CREATE TABLE/g) ?? []).length, 6);
  assert.equal((sql.match(/ENABLE ROW LEVEL SECURITY/g) ?? []).length, 6);
  assert.equal((sql.match(/FORCE ROW LEVEL SECURITY/g) ?? []).length, 6);
  assert.doesNotMatch(sql, /timestamptz|timestamp|created_at|now\(\)/i);
  assert.match(sql, /status <> 'stored' OR store_ref IS NOT NULL/);
  assert.match(sql, /status <> 'sent' OR notification_ref IS NOT NULL/);
  assert.equal((down.match(/DROP TABLE/g) ?? []).length, 6);
});

test("পরিসংখ্যান কর্মীর, গণনা আসল, গ্রাহক-আয়-পাইলট শূন্য", async () => {
  const s = svc();
  await published(s);
  await s.submitForm(filler, "admission-interest",
    { values: values(), idempotencyKey: "submit-0017" });
  const stats = s.stats(staff);
  assert.equal(stats.forms, 1);
  assert.equal(stats.submissions, 1);
  assert.equal(stats.storedSubmissions, 1);
  assert.equal(stats.notificationsSent, 1);
  assert.deepEqual([stats.customers, stats.revenue, stats.pilot],
    [0, 0, 0]);
  assert.equal(stats.auditChain, false);
  assert.equal(member.role, "member");
});

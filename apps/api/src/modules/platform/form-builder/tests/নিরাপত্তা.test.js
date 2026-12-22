// ধাপ ৮৭৫ Security: অনুমতি, ভাড়াটে বিচ্ছিন্নতা ও অপব্যবহার-রোধের
// পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { FormBuilderService } from "../service.js";
import { createFormBuilderRoutes } from "../routes.js";

const admin = { tenantId: "school-1", actorId: "ta-1", role: "tenant_admin" };
const editor = { tenantId: "school-1", actorId: "ed-1", role: "form_editor" };
const filler = { tenantId: "school-1", actorId: "ff-1", role: "form_filler" };
const viewer = { tenantId: "school-1", actorId: "sv-1", role: "submission_viewer" };
const member = { tenantId: "school-1", actorId: "m-1", role: "member" };
const staff = { tenantId: "school-1", actorId: "sa-1", role: "super_admin", staffGrant: true };
const staffNoGrant = { tenantId: "school-1", actorId: "sa-2", role: "super_admin" };
const other = { tenantId: "school-2", actorId: "ta-9", role: "tenant_admin" };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const rejects = async (fn, expected) => assert.rejects(fn,
  (e) => e.code === expected);
const storePort = async ({ submissionId }) => ({
  stored: true, submissionId, storeRef: `store:${submissionId}` });
const svc = (over = {}) => new FormBuilderService(
  { submissionStorePort: storePort, ...over });
const form = (over = {}) => ({
  slug: "interest-form",
  titleBn: "আগ্রহের ফর্ম", titleEn: "Interest form",
  successMessageBn: "ধন্যবাদ।", successMessageEn: "Thank you.",
  notifyEmail: "office@example.com",
  fields: [
    { fieldKey: "full_name", type: "text", required: true,
      labelBn: "পুরো নাম", labelEn: "Full name" },
  ], ...over });
const submit = (s, actor = filler, over = {}) => s.submitForm(
  actor, "interest-form",
  { values: { full_name: "রহিম" },
    idempotencyKey: "secure-0001", ...over });
function published(s, body = form()) {
  s.createForm(editor, body);
  s.publishForm(editor, body.slug, {});
}

test("পাসওয়ার্ড, টোকেন বা কার্ড সংগ্রহের ফর্ম বানানোই যাবে না", () => {
  const s = svc();
  for (const fields of [
    [{ fieldKey: "user_password", type: "text",
      labelBn: "পাসওয়ার্ড", labelEn: "Password" }],
    [{ fieldKey: "api_token", type: "text",
      labelBn: "চাবি", labelEn: "Key" }],
    [{ fieldKey: "card_number", type: "text",
      labelBn: "কার্ড", labelEn: "Card" }],
    [{ fieldKey: "note", type: "text",
      labelBn: "ওটিপি লিখুন", labelEn: "Write the code" }],
  ]) code(() => s.createForm(editor, form({ fields })),
    "SENSITIVE_COLLECTION_FORBIDDEN");
  code(() => s.createForm(editor, form({ slug: "password-reset",
    titleBn: "পুনরুদ্ধার", titleEn: "Recovery" })),
    "SENSITIVE_COLLECTION_FORBIDDEN");
  assert.equal(s.listForms(editor).total, 0);
});

test("শিশুর ব্যক্তিগত তথ্যের ফর্ম নয়, শুধু সংখ্যা গোনা চলে", () => {
  const s = svc();
  code(() => s.createForm(editor, form({ fields: [
    { fieldKey: "child_name", type: "text",
      labelBn: "শিশুর নাম", labelEn: "Child name" },
  ] })), "CHILD_DATA_FORBIDDEN");
  code(() => s.createForm(editor, form({
    titleBn: "শিশুর তথ্য", titleEn: "Child details",
    fields: [
      { fieldKey: "email", type: "text",
        labelBn: "ইমেইল", labelEn: "Email",
        classification: "personal",
        purposeBn: "যোগাযোগ", purposeEn: "Contact",
        validation: { pattern: "email" } },
    ] })), "CHILD_DATA_FORBIDDEN");
  const ok = s.createForm(editor, form({ fields: [
    { fieldKey: "children_count", type: "number",
      labelBn: "সন্তান সংখ্যা", labelEn: "Number of children" },
  ] }));
  assert.equal(ok.fieldCount, 1);
});

test("ব্যক্তিগত ক্ষেত্রে উদ্দেশ্য ছাড়া নয়, সংবেদনশীল হলেও নয়", () => {
  const s = svc();
  code(() => s.createForm(editor, form({ fields: [
    { fieldKey: "email", type: "text",
      labelBn: "ইমেইল", labelEn: "Email",
      validation: { pattern: "email" } },
  ] })), "PERSONAL_PURPOSE_REQUIRED");
  code(() => s.createForm(editor, form({ fields: [
    { fieldKey: "health_note", type: "long_text",
      labelBn: "স্বাস্থ্য", labelEn: "Health", sensitive: true },
  ] })), "PERSONAL_PURPOSE_REQUIRED");
});

test("অন্য ভাড়াটের ফর্ম ও জমা NOT_FOUND, তালিকায়ও নেই", async () => {
  const s = svc();
  published(s);
  await submit(s);
  code(() => s.getForm(other, "interest-form"), "NOT_FOUND");
  code(() => s.listSubmissions(other, "interest-form"), "NOT_FOUND");
  code(() => s.exportSubmissions(other, "interest-form"), "NOT_FOUND");
  assert.equal(s.listForms(other).total, 0);
  await rejects(() => submit(s,
    { ...filler, tenantId: "school-2" }), "NOT_FOUND");
});

test("খসড়া পূরণকারী, দর্শক ও সদস্যের কাছে NOT_FOUND", async () => {
  const s = svc();
  s.createForm(editor, form());
  for (const actor of [filler, viewer, member])
    code(() => s.getForm(actor, "interest-form"), "NOT_FOUND");
  assert.equal(s.listForms(filler).total, 0);
  await rejects(() => submit(s), "NOT_FOUND");
});

test("ভূমিকা আলাদা: সম্পাদক জমা দেখেন না, দর্শক বানান না, সদস্য জমা দেন না", async () => {
  const s = svc();
  published(s);
  await submit(s);
  code(() => s.listSubmissions(editor, "interest-form"), "FORBIDDEN");
  code(() => s.exportSubmissions(editor, "interest-form"), "FORBIDDEN");
  code(() => s.createForm(viewer, form({ slug: "another-form" })),
    "FORBIDDEN");
  code(() => s.publishForm(viewer, "interest-form", {}), "FORBIDDEN");
  await rejects(() => submit(s, member,
    { idempotencyKey: "secure-0002" }), "FORBIDDEN");
  await rejects(() => submit(s, viewer,
    { idempotencyKey: "secure-0003" }), "FORBIDDEN");
  assert.equal(s.listSubmissions(viewer, "interest-form").total, 1);
  assert.equal(s.getForm(member, "interest-form").status, "published");
});

test("কর্মী grant ছাড়া denied, grant থাকলেও বানানো বা জমা নয়", async () => {
  const s = svc();
  published(s);
  code(() => s.auditTrail(staffNoGrant), "FORBIDDEN");
  code(() => s.stats(staffNoGrant), "FORBIDDEN");
  code(() => s.archiveForm(staffNoGrant, "interest-form",
    { reason: "বন্ধ করা" }), "FORBIDDEN");
  code(() => s.createForm(staff, form({ slug: "staff-form" })),
    "FORBIDDEN");
  await rejects(() => submit(s, staff,
    { idempotencyKey: "secure-0004" }), "FORBIDDEN");
  assert.equal(s.auditTrail(staff).auditChain, false);
  const archived = s.archiveForm(staff, "interest-form",
    { reason: "অপব্যবহারের কারণে" });
  assert.equal(archived.form.status, "archived");
});

test("দেহ থেকে ভূমিকা, ভাড়াটে, অবস্থা বা স্ক্রিপ্ট পাঠানো যাবে না", async () => {
  const s = svc();
  published(s);
  for (const bad of [{ role: "tenant_admin" }, { tenantId: "school-2" },
    { staffGrant: true }, { status: "published" },
    { script: "alert(1)" }, { webhookUrl: "https://x.example" },
    { submissionCount: 999 }])
    code(() => s.createForm(editor,
      { ...form({ slug: "bad-form" }), ...bad }), "FORBIDDEN_FIELD");
  await rejects(() => s.submitForm(filler, "interest-form",
    { values: { full_name: "রহিম" },
      idempotencyKey: "secure-0005", status: "stored" }),
    "FORBIDDEN_FIELD");
});

test("স্ক্রিপ্ট, HTML ও গোপন-আকারের মান জমায় আটকায়, মান ফেরত যায় না", async () => {
  const s = svc();
  published(s);
  for (const [i, value] of ["<script>alert(1)</script>",
    "password: hunter2", "দেখুন https://evil.example"].entries()) {
    await assert.rejects(() => s.submitForm(filler, "interest-form",
      { values: { full_name: value },
        idempotencyKey: `secure-100${i}` }),
      (e) => e.code === "VALIDATION"
        && !JSON.stringify(e.details).includes(value));
  }
  assert.equal(s.listSubmissions(viewer, "interest-form").total, 0);
  code(() => s.createForm(editor, form({ slug: "markup-form",
    titleBn: "<b>নাম</b>", titleEn: "Name" })), "PLAIN_TEXT_ONLY");
});

test("মধু-ফাঁদে স্প্যাম আটকায় ও জমার সীমা কার্যকর", async () => {
  const s = svc({ maxSubmissionsPerFiller: 2 });
  published(s);
  await rejects(() => submit(s, filler,
    { website: "https://spam.example",
      idempotencyKey: "secure-2001" }), "SPAM_REJECTED");
  await submit(s, filler, { idempotencyKey: "secure-2002" });
  await submit(s, filler, { idempotencyKey: "secure-2003" });
  await rejects(() => submit(s, filler,
    { idempotencyKey: "secure-2004" }), "LIMIT_REACHED");
  assert.equal(s.listSubmissions(viewer, "interest-form").total, 2);
});

test("কিল-সুইচ বন্ধে তৈরি, প্রকাশ ও জমা আটকায়, প্রত্যাহার চলে", async () => {
  let enabled = true;
  const s = svc({ killSwitch: { isEnabled: () => enabled } });
  s.createForm(editor, form());
  enabled = false;
  code(() => s.publishForm(editor, "interest-form", {}),
    "MODULE_DISABLED");
  code(() => s.createForm(editor, form({ slug: "frozen-form" })),
    "MODULE_DISABLED");
  const archived = s.archiveForm(editor, "interest-form",
    { reason: "বন্ধ অবস্থায় প্রত্যাহার" });
  assert.equal(archived.form.status, "archived");
  enabled = true;
  published(s, form({ slug: "second-form" }));
  enabled = false;
  await rejects(() => s.submitForm(filler, "second-form",
    { values: { full_name: "রহিম" },
      idempotencyKey: "secure-3001" }), "MODULE_DISABLED");
  assert.equal(s.listSubmissions(viewer, "second-form").total, 0);
});

test("প্রত্যাহারের পর জমা নয়, দর্শক পুরোনো জমা তবু দেখেন", async () => {
  const s = svc();
  published(s);
  await submit(s);
  s.archiveForm(admin, "interest-form", { reason: "মেয়াদ শেষ" });
  await rejects(() => submit(s, filler,
    { idempotencyKey: "secure-4001" }), "NOT_FOUND");
  code(() => s.getForm(filler, "interest-form"), "NOT_FOUND");
  assert.equal(s.listSubmissions(viewer, "interest-form").total, 1);
});

test("অডিটে জমার মান বা বিজ্ঞপ্তির ঠিকানা যায় না", async () => {
  const s = svc();
  published(s);
  await submit(s);
  const trail = JSON.stringify(s.auditTrail(staff));
  assert.equal(trail.includes("রহিম"), false);
  assert.equal(trail.includes("office@example.com"), false);
  assert.equal(s.getForm(filler, "interest-form").notifyEmail, null);
  assert.equal(s.getForm(editor, "interest-form").notifyEmail,
    "office@example.com");
});

test("পথে দেহের ভূমিকা উপেক্ষিত, ভুল পথে সৎ ত্রুটি দুই ভাষায়", async () => {
  const s = svc();
  published(s);
  const handle = createFormBuilderRoutes(s);
  const denied = await handle({ method: "GET",
    path: "/api/platform/form-builder/forms/interest-form/submissions",
    actor: editor, body: { role: "tenant_admin" } });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.error.code, "FORBIDDEN");
  assert.ok(denied.body.error.messages.bn);
  assert.ok(denied.body.error.messages.en);
  assert.equal(denied.body.screen.languageToggle.count, 1);
  const missing = await handle({ method: "GET",
    path: "/api/platform/form-builder/forms/nope-form",
    actor: other });
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error.code, "NOT_FOUND");
});

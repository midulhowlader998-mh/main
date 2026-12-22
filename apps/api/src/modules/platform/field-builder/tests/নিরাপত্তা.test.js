// ধাপ ৮৬০ Security: আক্রমণকারীর চোখে যাচাই, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { FieldBuilderService } from "../service.js";
import { createFieldBuilderRoutes } from "../routes.js";
import { ERROR_TEXT, VALUE_ERROR_TEXT, errorMessages }
  from "../errors.js";

const admin = { tenantId: "school-1", actorId: "ta-1", role: "tenant_admin" };
const editor = { tenantId: "school-1", actorId: "ed-1", role: "editor" };
const filler = { tenantId: "school-1", actorId: "ff-1", role: "form_filler" };
const member = { tenantId: "school-1", actorId: "m-1", role: "member" };
const otherTenant = { tenantId: "school-2", actorId: "ed-9", role: "editor" };
const staff = { tenantId: "school-1", actorId: "sa-1", role: "super_admin", staffGrant: true };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const rejects = async (fn, expected) => assert.rejects(fn,
  (e) => e.code === expected);
const ownerPort = async ({ ownerKey }) => ({
  exists: true, ownerKey, verificationRef: `owner:${ownerKey}` });
const svc = (over = {}) => new FieldBuilderService(
  { ownerRegistryPort: ownerPort, ...over });
const text = (over = {}) => ({
  ownerKey: "profile-form", fieldKey: "full_name", type: "text",
  labelBn: "পুরো নাম", labelEn: "Full name", required: true,
  validation: { minLength: 2, maxLength: 80 }, ...over });
async function published(s, body = text()) {
  s.createField(editor, body);
  await s.publishField(editor, body.ownerKey, body.fieldKey, {});
}

test("দেহে পরিচয়, অবস্থা, স্ক্রিপ্ট, সূত্র, regex বা বাইরের উৎস ঢোকালে প্রত্যাখ্যান", async () => {
  const s = svc();
  for (const field of ["tenantId", "actorId", "role", "staffGrant",
    "status", "revision", "createdBy", "ownerVerified",
    "verificationRef", "auditChain", "script", "formula", "regex",
    "externalUrl", "lookupUrl", "defaultValue", "onBehalfOf",
    "isAdmin"])
    code(() => s.createField(editor, { ...text(), [field]: "x" }),
      "FORBIDDEN_FIELD");
  await published(s);
  for (const field of ["status", "role", "staffGrant", "tenantId"])
    code(() => s.updateField(editor, "profile-form", "full_name",
      { [field]: "x" }), "FORBIDDEN_FIELD");
  await rejects(() => s.validateValue(filler, "profile-form",
    "full_name", { value: "মিদুল", tenantId: "school-2" }),
    "FORBIDDEN_FIELD");
  assert.equal(s.listFields(editor, "profile-form").total, 1);
});

test("staff grant বাঁধা না থাকলে কর্মী denied; grant থাকলেও তৈরি/মান-জমা নয়", async () => {
  const s = svc();
  await published(s);
  for (const actor of [
    { tenantId: "school-1", actorId: "s-9", role: "super_admin" },
    { tenantId: "school-1", actorId: "s-9", role: "super_admin", staffGrant: "yes" },
    { tenantId: "school-1", actorId: "m-9", role: "member", staffGrant: true },
    { tenantId: "school-1", actorId: "e-9", role: "editor", staffGrant: true },
  ]) {
    code(() => s.auditTrail(actor), "FORBIDDEN");
    code(() => s.stats(actor), "FORBIDDEN");
  }
  code(() => s.createField(staff, text({ fieldKey: "city",
    labelBn: "শহর", labelEn: "City" })), "FORBIDDEN");
  await rejects(() => s.validateValue(staff, "profile-form",
    "full_name", { value: "মিদুল" }), "FORBIDDEN");
  assert.equal(s.stats(staff).fields, 1);
  assert.ok(s.auditTrail(staff).total >= 2);
});

test("অন্য ভাড়াটের ক্ষেত্র সব পথে NOT_FOUND; খসড়া পূরণকারী/সদস্যের কাছে নেই", async () => {
  const s = svc();
  s.createField(editor, text());
  code(() => s.getField(filler, "profile-form", "full_name"),
    "NOT_FOUND");
  code(() => s.getField(member, "profile-form", "full_name"),
    "NOT_FOUND");
  assert.equal(s.listFields(filler, "profile-form").total, 0);
  await s.publishField(editor, "profile-form", "full_name", {});
  code(() => s.getField(otherTenant, "profile-form", "full_name"),
    "NOT_FOUND");
  code(() => s.updateField(otherTenant, "profile-form", "full_name",
    { labelBn: "হ্যাক" }), "NOT_FOUND");
  code(() => s.archiveField(otherTenant, "profile-form", "full_name",
    { reason: "হ্যাক চেষ্টা" }), "NOT_FOUND");
  await rejects(() => s.validateSubmission(
    { ...otherTenant, role: "form_filler" }, "profile-form",
    { values: {} }), "NOT_FOUND");
  assert.equal(s.listFields(otherTenant, "profile-form").total, 0);
});

test("ভূমিকার সীমা: সদস্য শুধু পড়েন, পূরণকারী বানাতে/প্রকাশে পারেন না", async () => {
  const s = svc();
  code(() => s.createField(member, text()), "FORBIDDEN");
  code(() => s.createField(filler, text()), "FORBIDDEN");
  await published(s);
  await rejects(() => s.validateValue(member, "profile-form",
    "full_name", { value: "মিদুল" }), "FORBIDDEN");
  await rejects(() => s.publishField(filler, "profile-form",
    "full_name", {}), "FORBIDDEN");
  code(() => s.archiveField(filler, "profile-form", "full_name",
    { reason: "চেষ্টা" }), "FORBIDDEN");
  assert.equal(s.getField(member, "profile-form", "full_name").status,
    "published");
  assert.equal(admin.role, "tenant_admin");
});

test("পাসওয়ার্ড/টোকেন/গোপন সংগ্রহের ক্ষেত্র বানানো যাবে না", () => {
  const s = svc();
  const attempts = [
    text({ fieldKey: "user_password", labelBn: "গোপন শব্দ",
      labelEn: "Secret word" }),
    text({ fieldKey: "api_key", labelBn: "চাবি", labelEn: "Key" }),
    text({ fieldKey: "auth_token", labelBn: "প্রমাণ", labelEn: "Proof" }),
    text({ fieldKey: "user_otp", labelBn: "কোড", labelEn: "Code" }),
    text({ fieldKey: "nid_number", labelBn: "পরিচয় নম্বর",
      labelEn: "Identity number" }),
    text({ fieldKey: "passport_no", labelBn: "ভ্রমণ নম্বর",
      labelEn: "Travel number" }),
    text({ fieldKey: "bank_account", labelBn: "হিসাব নম্বর",
      labelEn: "Account number" }),
    text({ fieldKey: "login_code", labelBn: "পাসওয়ার্ড",
      labelEn: "Login code" }),
    text({ fieldKey: "login_code", labelBn: "প্রবেশ কোড",
      labelEn: "API token" }),
  ];
  for (const body of attempts)
    code(() => s.createField(editor, body),
      "SENSITIVE_COLLECTION_FORBIDDEN");
  assert.equal(s.listFields(editor).total, 0);
});

test("শিশুর ব্যক্তিগত তথ্যের ক্ষেত্র নয়; শুধু সংখ্যা গোনা ব্যক্তিগত নয়", () => {
  const s = svc();
  for (const body of [
    text({ fieldKey: "child_name", labelBn: "সন্তানের নাম",
      labelEn: "Child name" }),
    text({ fieldKey: "minor_photo", labelBn: "ছবি",
      labelEn: "Photo", type: "file",
      validation: { allowedMimeTypes: ["image/png"],
        maxSizeBytes: 1024 } }),
    text({ fieldKey: "kid_info", labelBn: "শিশুর নাম",
      labelEn: "Kid info" }),
    text({ fieldKey: "child_detail", labelBn: "বিবরণ",
      labelEn: "Child detail", classification: "personal",
      purposeBn: "কোনো উদ্দেশ্য লেখা", purposeEn: "Some purpose" }),
  ])
    code(() => s.createField(editor, body), "CHILD_DATA_FORBIDDEN");
  const ok = s.createField(editor, { ownerKey: "profile-form",
    fieldKey: "child_count", type: "number",
    labelBn: "সন্তান সংখ্যা", labelEn: "Number of children",
    validation: { minValue: 0, maxValue: 20 } });
  assert.equal(ok.classification, "standard");
});

test("মার্কআপ, স্ক্রিপ্ট-লিংক ও পছন্দে বাইরের উৎস আটকায়", () => {
  const s = svc();
  code(() => s.createField(editor, text({
    labelEn: "<script>alert(1)</script>" })), "PLAIN_TEXT_ONLY");
  code(() => s.createField(editor, text({
    helpBn: "দেখুন https://example.com" })), "PLAIN_TEXT_ONLY");
  code(() => s.createField(editor, { ownerKey: "profile-form",
    fieldKey: "level", type: "choice",
    labelBn: "স্তর", labelEn: "Level",
    options: [
      { value: "basic", labelBn: "মৌলিক", labelEn: "Basic",
        externalUrl: "https://example.com" },
      { value: "pro", labelBn: "পেশাদার", labelEn: "Pro" }] }),
    "FORBIDDEN_FIELD");
  code(() => s.createField(editor, text({
    validation: { pattern: "^(a+)+$" } })), "VALIDATION");
});

test("শর্তে স্ক্রিপ্ট-অপারেটর, ফাইল-নির্ভরতা ও ভুল শর্ত-মান আটকায়", () => {
  const s = svc();
  s.createField(editor, text());
  code(() => s.createField(editor, text({ fieldKey: "city",
    labelBn: "শহর", labelEn: "City", visibility: {
      dependsOnFieldKey: "full_name", operator: "eval",
      value: "x" } })), "VALIDATION");
  s.createField(editor, { ownerKey: "profile-form",
    fieldKey: "certificate", type: "file",
    labelBn: "সনদ", labelEn: "Certificate",
    validation: { allowedMimeTypes: ["application/pdf"],
      maxSizeBytes: 1024 } });
  code(() => s.createField(editor, text({ fieldKey: "city",
    labelBn: "শহর", labelEn: "City", visibility: {
      dependsOnFieldKey: "certificate", operator: "is_not_empty" } })),
    "VALIDATION");
  s.createField(editor, { ownerKey: "profile-form",
    fieldKey: "level", type: "choice",
    labelBn: "স্তর", labelEn: "Level",
    options: [{ value: "basic", labelBn: "মৌলিক", labelEn: "Basic" },
      { value: "pro", labelBn: "পেশাদার", labelEn: "Pro" }] });
  code(() => s.createField(editor, text({ fieldKey: "city",
    labelBn: "শহর", labelEn: "City", visibility: {
      dependsOnFieldKey: "level", operator: "equals",
      value: "expert" } })), "VALIDATION");
});

test("গোপন-আকারের মান প্রত্যাখ্যান; মান উত্তরে বা অডিটে ফেরত যায় না", async () => {
  const s = svc();
  await published(s, text({ validation: { maxLength: 200 } }));
  const secret = "password=abc12345";
  const r = await s.validateValue(filler, "profile-form",
    "full_name", { value: secret });
  assert.equal(r.valid, false);
  assert.equal(r.errors[0].code, "SECRET_VALUE_REJECTED");
  assert.ok(!JSON.stringify(r).includes(secret));
  const okValue = "গোপনীয়-নাম-পরীক্ষা";
  await s.validateSubmission(filler, "profile-form",
    { values: { full_name: okValue } });
  assert.ok(!JSON.stringify(s.auditTrail(staff)).includes(okValue));
  assert.ok(!JSON.stringify(s.auditTrail(staff)).includes(secret));
});

test("ফাইলে বিষয়বস্তু বা বাইরের ঠিকানা নয়; svg সংজ্ঞাতেই নয়", async () => {
  const s = svc();
  code(() => s.createField(editor, { ownerKey: "profile-form",
    fieldKey: "logo", type: "file", labelBn: "লোগো",
    labelEn: "Logo", validation: {
      allowedMimeTypes: ["image/svg+xml"], maxSizeBytes: 1024 } }),
    "VALIDATION");
  await published(s, { ownerKey: "profile-form",
    fieldKey: "certificate", type: "file",
    labelBn: "সনদ", labelEn: "Certificate",
    validation: { allowedMimeTypes: ["application/pdf"],
      maxSizeBytes: 1024 } });
  const check = async (value) =>
    (await s.validateValue(filler, "profile-form", "certificate",
      { value })).errors[0]?.code ?? null;
  assert.equal(await check({ fileRef: "https://evil.example/x",
    mimeType: "application/pdf", sizeBytes: 10 }), "INVALID_FILE");
  assert.equal(await check({ fileRef: "upload:x-1",
    mimeType: "application/pdf", sizeBytes: 10,
    base64: "AAAA" }), "INVALID_FILE");
});

test("কিল-সুইচ ছুড়লেও বন্ধ ধরা হয়; কর্মীর প্রত্যাহার তবু চলে", async () => {
  const s = svc({ killSwitch: {
    isEnabled: () => { throw new Error("down"); } } });
  code(() => s.createField(editor, text()), "MODULE_DISABLED");
  let enabled = true;
  const s2 = svc({ killSwitch: { isEnabled: () => enabled } });
  await published(s2);
  enabled = false;
  code(() => s2.updateField(editor, "profile-form", "full_name",
    { labelBn: "নতুন" }), "MODULE_DISABLED");
  const r = s2.archiveField(staff, "profile-form", "full_name",
    { reason: "নিরাপত্তা প্রত্যাহার" });
  assert.equal(r.field.status, "archived");
});

test("সব ত্রুটির বাংলা ও ইংরেজি বার্তা; পথের ভুলেও দুই ভাষা", async () => {
  for (const [codeName, textPair] of [
    ...Object.entries(ERROR_TEXT),
    ...Object.entries(VALUE_ERROR_TEXT)]) {
    assert.ok(textPair.bn.length > 0, codeName);
    assert.ok(textPair.en.length > 0, codeName);
    assert.deepEqual(errorMessages(codeName), textPair);
  }
  const handle = createFieldBuilderRoutes(svc());
  const r = await handle({ method: "POST",
    path: "/api/platform/field-builder/fields", actor: editor,
    body: text({ fieldKey: "user_password" }) });
  assert.equal(r.status, 422);
  assert.equal(r.body.error.code, "SENSITIVE_COLLECTION_FORBIDDEN");
  assert.ok(r.body.error.messages.bn);
  assert.ok(r.body.error.messages.en);
  assert.equal(r.body.screen.languageToggle.count, 1);
});

test("পরিসংখ্যানে ০/০/০ ও auditChain false; অডিটে মান নেই", async () => {
  const s = svc();
  await published(s);
  const stats = s.stats(staff);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  assert.equal(stats.auditChain, false);
  assert.equal(stats.byStatus.published, 1);
  for (const entry of s.auditTrail(staff).entries)
    assert.ok(!("value" in entry));
});

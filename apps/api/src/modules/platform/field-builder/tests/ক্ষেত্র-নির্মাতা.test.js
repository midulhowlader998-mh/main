// ধাপ ৮৫৬–৮৬০ QA: মূল প্রবাহের পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { FieldBuilderService, FIELD_ROLES, STAFF_ROLES, FIELD_TYPES,
  FIELD_STATES, FIELD_PATTERNS, FIELD_CLASSIFICATIONS,
  VISIBILITY_OPERATORS, FILE_MIME_TYPES } from "../service.js";
import { fieldBuilderScreen } from "../screen.js";
import { createFieldBuilderRoutes, FIELD_BUILDER_ROUTES }
  from "../routes.js";

const admin = { tenantId: "school-1", actorId: "ta-1", role: "tenant_admin" };
const editor = { tenantId: "school-1", actorId: "ed-1", role: "editor" };
const filler = { tenantId: "school-1", actorId: "ff-1", role: "form_filler" };
const member = { tenantId: "school-1", actorId: "m-1", role: "member" };
const staff = { tenantId: "school-1", actorId: "sa-1", role: "super_admin", staffGrant: true };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const rejects = async (fn, expected) => assert.rejects(fn,
  (e) => e.code === expected);
const ownerPort = async ({ ownerKey }) => ({
  exists: true, ownerKey, verificationRef: `owner:${ownerKey}` });
const filePort = async ({ fileRef }) => ({
  verified: true, fileRef, verificationRef: `file:${fileRef}` });
const svc = (over = {}) => new FieldBuilderService(
  { ownerRegistryPort: ownerPort, fileValidationPort: filePort, ...over });
const text = (over = {}) => ({
  ownerKey: "profile-form", fieldKey: "full_name", type: "text",
  labelBn: "পুরো নাম", labelEn: "Full name", required: true,
  validation: { minLength: 2, maxLength: 80 }, ...over });
async function published(s, body) {
  const f = s.createField(editor, body);
  await s.publishField(editor, f.ownerKey, f.fieldKey, {});
  return s.getField(editor, f.ownerKey, f.fieldKey);
}

test("গণনা বাঁধা: ভূমিকা ৫, কর্মী ১, ধরন ৮, অবস্থা ৩, আকার ৪, শ্রেণি ২, অপারেটর ৫, ফাইল-ধরন ৫, পথ ১২", () => {
  assert.equal(FIELD_ROLES.length, 5);
  assert.deepEqual([...STAFF_ROLES], ["super_admin"]);
  assert.equal(FIELD_TYPES.length, 8);
  assert.equal(FIELD_STATES.length, 3);
  assert.equal(FIELD_PATTERNS.length, 4);
  assert.equal(FIELD_CLASSIFICATIONS.length, 2);
  assert.equal(VISIBILITY_OPERATORS.length, 5);
  assert.equal(FILE_MIME_TYPES.length, 5);
  assert.equal(FIELD_BUILDER_ROUTES.length, 12);
  assert.equal(new Set(FIELD_BUILDER_ROUTES).size, 12);
});

test("পুরো প্রবাহ: বানানো, প্রকাশ, শর্তসহ জমা যাচাই", async () => {
  const s = svc();
  await published(s, { ownerKey: "profile-form",
    fieldKey: "has_pet", type: "boolean",
    labelBn: "পোষা প্রাণী আছে", labelEn: "Has a pet",
    required: true });
  await published(s, text({ fieldKey: "pet_name",
    labelBn: "পোষা প্রাণীর নাম", labelEn: "Pet name",
    visibility: { dependsOnFieldKey: "has_pet",
      operator: "equals", value: true } }));
  const hidden = await s.validateSubmission(filler, "profile-form",
    { values: { has_pet: false } });
  assert.equal(hidden.valid, true);
  assert.deepEqual(hidden.hiddenFieldKeys, ["pet_name"]);
  const missing = await s.validateSubmission(filler, "profile-form",
    { values: { has_pet: true } });
  assert.equal(missing.valid, false);
  assert.equal(missing.errors[0].code, "REQUIRED");
  const ok = await s.validateSubmission(filler, "profile-form",
    { values: { has_pet: true, pet_name: "মিনি" } });
  assert.equal(ok.valid, true);
  assert.equal(s.listFields(member, "profile-form").published, 2);
});

test("মালিক পোর্ট অসংযুক্ত, অস্বীকার, ব্যর্থ ও অমিলে প্রকাশ নয়, খসড়াই থাকে", async () => {
  const unbound = new FieldBuilderService();
  unbound.createField(editor, text());
  await rejects(() => unbound.publishField(
    editor, "profile-form", "full_name", {}), "OWNER_PORT_UNBOUND");
  assert.equal(unbound.getField(editor, "profile-form", "full_name")
    .status, "draft");
  for (const port of [
    async () => ({ exists: false }),
    async () => { throw new Error("down"); },
    async () => ({ exists: true, ownerKey: "other",
      verificationRef: "owner:other" }),
    async ({ ownerKey }) => ({ exists: true, ownerKey }),
  ]) {
    const s = new FieldBuilderService({ ownerRegistryPort: port });
    s.createField(editor, text());
    await rejects(() => s.publishField(
      editor, "profile-form", "full_name", {}), "OWNER_UNVERIFIED");
    assert.equal(s.getField(editor, "profile-form", "full_name")
      .status, "draft");
  }
});

test("প্রতিটি ধরনের সঠিক ও ভুল মান; ভুল মান চুপচাপ ঠিক হয় না", async () => {
  const s = svc();
  await published(s, text());
  await published(s, { ownerKey: "profile-form", fieldKey: "age",
    type: "number", labelBn: "বয়স", labelEn: "Age",
    validation: { minValue: 18, maxValue: 120 } });
  await published(s, { ownerKey: "profile-form",
    fieldKey: "start_day", type: "date",
    labelBn: "শুরুর দিন", labelEn: "Start day",
    validation: { minDate: "2026-01-01", maxDate: "2026-12-31" } });
  await published(s, { ownerKey: "profile-form", fieldKey: "level",
    type: "choice", labelBn: "স্তর", labelEn: "Level",
    options: [{ value: "basic", labelBn: "মৌলিক", labelEn: "Basic" },
      { value: "pro", labelBn: "পেশাদার", labelEn: "Pro" }] });
  await published(s, { ownerKey: "profile-form", fieldKey: "topics",
    type: "multi_choice", labelBn: "বিষয়", labelEn: "Topics",
    options: [{ value: "math", labelBn: "গণিত", labelEn: "Math" },
      { value: "art", labelBn: "শিল্প", labelEn: "Art" },
      { value: "music", labelBn: "সংগীত", labelEn: "Music" }],
    validation: { maxSelections: 2 } });
  const check = async (key, value) =>
    (await s.validateValue(filler, "profile-form", key, { value }))
      .errors[0]?.code ?? null;
  assert.equal(await check("full_name", "মিদুল"), null);
  assert.equal(await check("full_name", "ম"), "TOO_SHORT");
  assert.equal(await check("full_name", ""), "REQUIRED");
  assert.equal(await check("age", 30), null);
  assert.equal(await check("age", "30"), "NOT_A_NUMBER");
  assert.equal(await check("age", 12), "OUT_OF_RANGE");
  assert.equal(await check("start_day", "2026-06-15"), null);
  assert.equal(await check("start_day", "2026-02-30"), "INVALID_DATE");
  assert.equal(await check("start_day", "2027-01-01"),
    "DATE_OUT_OF_RANGE");
  assert.equal(await check("level", "pro"), null);
  assert.equal(await check("level", "expert"), "INVALID_CHOICE");
  assert.equal(await check("topics", ["math", "art"]), null);
  assert.equal(await check("topics", ["math", "math"]),
    "DUPLICATE_SELECTION");
  assert.equal(await check("topics", ["math", "art", "music"]),
    "TOO_MANY_SELECTIONS");
});

test("লুকানো ক্ষেত্রে মান ও অজানা ক্ষেত্র প্রত্যাখ্যান", async () => {
  const s = svc();
  await published(s, { ownerKey: "profile-form",
    fieldKey: "has_pet", type: "boolean",
    labelBn: "পোষা প্রাণী আছে", labelEn: "Has a pet" });
  await published(s, text({ fieldKey: "pet_name",
    labelBn: "পোষা প্রাণীর নাম", labelEn: "Pet name",
    required: false,
    visibility: { dependsOnFieldKey: "has_pet",
      operator: "equals", value: true } }));
  const r = await s.validateSubmission(filler, "profile-form",
    { values: { has_pet: false, pet_name: "মিনি", ghost: 1 } });
  assert.equal(r.valid, false);
  assert.deepEqual(r.errors.map((e) => e.code).sort(),
    ["HIDDEN_FIELD_VALUE", "UNKNOWN_FIELD"]);
});

test("দ্বৈত চাবি: একই সংজ্ঞায় আগেরটাই ফেরে, ভিন্ন সংজ্ঞা ও দ্বৈত নামে সংঘর্ষ", () => {
  const s = svc();
  const first = s.createField(editor, text());
  assert.equal(first.alreadyExists, false);
  assert.equal(s.createField(editor, text()).alreadyExists, true);
  code(() => s.createField(editor, text({ labelEn: "Other name" })),
    "FIELD_EXISTS");
  code(() => s.createField(editor, text({ fieldKey: "other_name" })),
    "DUPLICATE_FIELD_NAME");
  assert.equal(s.listFields(editor, "profile-form").total, 1);
});

test("প্রকাশিত ক্ষেত্রের ধরন/নিয়ম বদল নয়, নাম বদল হয়; খসড়ার ধরন বদল হয়", async () => {
  const s = svc();
  s.createField(editor, text());
  const changed = s.updateField(editor, "profile-form", "full_name",
    { type: "long_text", validation: { maxLength: 5000 } });
  assert.equal(changed.type, "long_text");
  s.updateField(editor, "profile-form", "full_name",
    { type: "text", validation: { minLength: 2, maxLength: 80 } });
  await s.publishField(editor, "profile-form", "full_name", {});
  code(() => s.updateField(editor, "profile-form", "full_name",
    { type: "number" }), "FIELD_IMMUTABLE");
  code(() => s.updateField(editor, "profile-form", "full_name",
    { required: false }), "FIELD_IMMUTABLE");
  code(() => s.updateField(editor, "profile-form", "full_name",
    { validation: { minLength: 0, maxLength: 80 } }),
    "FIELD_IMMUTABLE");
  const renamed = s.updateField(editor, "profile-form", "full_name",
    { labelBn: "সম্পূর্ণ নাম" });
  assert.equal(renamed.labelBn, "সম্পূর্ণ নাম");
  assert.equal(renamed.status, "published");
});

test("ক্রম সাজানো: ঠিক সব ক্ষেত্রের তালিকাই লাগবে", async () => {
  const s = svc();
  s.createField(editor, text());
  s.createField(editor, text({ fieldKey: "city",
    labelBn: "শহর", labelEn: "City", required: false }));
  const r = s.reorderFields(editor, "profile-form",
    { fieldKeys: ["city", "full_name"] });
  assert.deepEqual(r.fields.map((f) => f.fieldKey),
    ["city", "full_name"]);
  code(() => s.reorderFields(editor, "profile-form",
    { fieldKeys: ["city"] }), "VALIDATION");
  code(() => s.reorderFields(editor, "profile-form",
    { fieldKeys: ["city", "ghost"] }), "VALIDATION");
});

test("ব্যক্তিগত তথ্যে উদ্দেশ্য বাধ্যতামূলক; ইমেইল আকার ব্যক্তিগত ছাড়া নয়", () => {
  const s = svc();
  code(() => s.createField(editor, text({ fieldKey: "contact_email",
    labelBn: "যোগাযোগের ইমেইল", labelEn: "Contact email",
    validation: { pattern: "email" } })),
    "PERSONAL_PURPOSE_REQUIRED");
  const ok = s.createField(editor, text({ fieldKey: "contact_email",
    labelBn: "যোগাযোগের ইমেইল", labelEn: "Contact email",
    validation: { pattern: "email" }, classification: "personal",
    purposeBn: "হিসাবের বার্তা পাঠানোর জন্য",
    purposeEn: "For sending account messages" }));
  assert.equal(ok.classification, "personal");
  code(() => s.createField(editor, text({ fieldKey: "nickname",
    labelBn: "ডাকনাম", labelEn: "Nickname",
    classification: "personal" })), "PERSONAL_PURPOSE_REQUIRED");
});

test("ফাইল ক্ষেত্র: বদ্ধ ধরন, পোর্ট ছাড়া মান নয়, পোর্টে যাচাই হলে হয়", async () => {
  const body = { ownerKey: "profile-form", fieldKey: "certificate",
    type: "file", labelBn: "সনদ", labelEn: "Certificate",
    validation: { allowedMimeTypes: ["application/pdf"],
      maxSizeBytes: 1024 } };
  const noPort = new FieldBuilderService(
    { ownerRegistryPort: ownerPort });
  await published(noPort, body);
  const value = { fileRef: "upload:cert-1",
    mimeType: "application/pdf", sizeBytes: 100 };
  const denied = await noPort.validateValue(
    filler, "profile-form", "certificate", { value });
  assert.equal(denied.valid, false);
  assert.equal(denied.errors[0].code, "FILE_VALIDATION_UNAVAILABLE");
  const s = svc();
  code(() => s.createField(editor, { ...body,
    validation: { allowedMimeTypes: ["image/svg+xml"],
      maxSizeBytes: 1024 } }), "VALIDATION");
  await published(s, body);
  const check = async (v) =>
    (await s.validateValue(filler, "profile-form", "certificate",
      { value: v })).errors[0]?.code ?? null;
  assert.equal(await check(value), null);
  assert.equal(await check({ ...value, sizeBytes: 2048 }),
    "FILE_TOO_LARGE");
  assert.equal(await check({ ...value, mimeType: "image/png" }),
    "FILE_TYPE_NOT_ALLOWED");
  assert.equal(await check({ ...value, content: "abc" }),
    "INVALID_FILE");
});

test("শর্ত: অজানা নির্ভরতা, নিজে-নির্ভরতা ও বৃত্ত আটকায়; অপ্রকাশিত নির্ভরতায় প্রকাশ নয়", async () => {
  const s = svc();
  code(() => s.createField(editor, text({ visibility: {
    dependsOnFieldKey: "ghost", operator: "is_not_empty" } })),
    "DEPENDENCY_NOT_FOUND");
  code(() => s.createField(editor, text({ visibility: {
    dependsOnFieldKey: "full_name", operator: "is_not_empty" } })),
    "VISIBILITY_CYCLE");
  s.createField(editor, text());
  s.createField(editor, text({ fieldKey: "city",
    labelBn: "শহর", labelEn: "City", required: false,
    visibility: { dependsOnFieldKey: "full_name",
      operator: "is_not_empty" } }));
  code(() => s.updateField(editor, "profile-form", "full_name",
    { visibility: { dependsOnFieldKey: "city",
      operator: "is_not_empty" } }), "VISIBILITY_CYCLE");
  await rejects(() => s.publishField(editor, "profile-form", "city", {}),
    "DEPENDENCY_NOT_PUBLISHED");
  await s.publishField(editor, "profile-form", "full_name", {});
  await s.publishField(editor, "profile-form", "city", {});
  assert.equal(s.getField(editor, "profile-form", "city").status,
    "published");
});

test("প্রত্যাহারে নির্ভরশীল ক্ষেত্রও সঙ্গে প্রত্যাহার হয়", async () => {
  const s = svc();
  await published(s, { ownerKey: "profile-form",
    fieldKey: "has_pet", type: "boolean",
    labelBn: "পোষা প্রাণী আছে", labelEn: "Has a pet" });
  await published(s, text({ fieldKey: "pet_name",
    labelBn: "পোষা প্রাণীর নাম", labelEn: "Pet name",
    required: false,
    visibility: { dependsOnFieldKey: "has_pet",
      operator: "equals", value: true } }));
  const r = s.archiveField(editor, "profile-form", "has_pet",
    { reason: "আর দরকার নেই" });
  assert.deepEqual(r.archivedDependents, ["pet_name"]);
  assert.equal(s.getField(editor, "profile-form", "pet_name").status,
    "archived");
  assert.equal(s.listFields(filler, "profile-form").total, 0);
  assert.equal(s.archiveField(editor, "profile-form", "has_pet",
    { reason: "আবার" }).alreadyArchived, true);
});

test("কিল-সুইচে তৈরি/প্রকাশ বন্ধ, প্রত্যাহার চলে", async () => {
  let enabled = true;
  const s = svc({ killSwitch: { isEnabled: () => enabled } });
  await published(s, text());
  enabled = false;
  code(() => s.createField(editor, text({ fieldKey: "city",
    labelBn: "শহর", labelEn: "City" })), "MODULE_DISABLED");
  const r = s.archiveField(staff, "profile-form", "full_name",
    { reason: "জরুরি প্রত্যাহার" });
  assert.equal(r.field.status, "archived");
  const frozen = svc({ writesEnabled: false });
  code(() => frozen.createField(editor, text()), "MODULE_DISABLED");
});

test("পর্দা: একটিমাত্র বাংলা|EN, মোবাইল-প্রথম, সৎ পোর্ট ও সীমার লেখা", () => {
  const s = new FieldBuilderService();
  s.createField(editor, text());
  const bn = fieldBuilderScreen(s.screenData(editor), "bn");
  const en = fieldBuilderScreen(s.screenData(editor), "en");
  assert.equal(bn.languageToggle.count, 1);
  assert.deepEqual(bn.languageToggle.options, ["bn", "en"]);
  assert.equal(bn.layout, "mobile_first_cards");
  assert.equal(bn.minTouchTargetPx, 44);
  assert.equal(bn.live, false);
  assert.equal(bn.auditChain, false);
  assert.match(bn.sensitiveLimitLabel, /পাসওয়ার্ড/);
  assert.match(en.sensitiveLimitLabel, /passwords/);
  assert.ok(bn.ownerPortLabel);
  assert.ok(en.filePortLabel);
  assert.equal(bn.fieldCards[0].statusLabel, "খসড়া — প্রকাশ হয়নি");
  const empty = fieldBuilderScreen(
    new FieldBuilderService().screenData(member), "bn");
  assert.equal(empty.state, "empty");
  assert.ok(empty.emptyLabel);
});

test("পথ-কারখানা: HTTP আকারে তৈরি, প্রকাশ, যাচাই, পর্দা ও ভুল", async () => {
  const handle = createFieldBuilderRoutes(svc());
  const created = await handle({ method: "POST",
    path: "/api/platform/field-builder/fields",
    actor: editor, body: text() });
  assert.equal(created.status, 201);
  const publishedRes = await handle({ method: "POST",
    path: "/api/platform/field-builder/fields/profile-form/full_name/publish",
    actor: editor, body: {} });
  assert.equal(publishedRes.body.status, "published");
  const list = await handle({ method: "GET",
    path: "/api/platform/field-builder/fields",
    actor: filler, query: { owner: "profile-form" } });
  assert.equal(list.body.total, 1);
  const validated = await handle({ method: "POST",
    path: "/api/platform/field-builder/owners/profile-form/validate-submission",
    actor: filler, body: { values: { full_name: "মিদুল" } } });
  assert.equal(validated.body.valid, true);
  const screen = await handle({ method: "GET",
    path: "/api/platform/field-builder/screen",
    actor: member, query: { locale: "en" } });
  assert.equal(screen.body.screen.headline, "Field builder");
  const missing = await handle({ method: "GET",
    path: "/api/platform/field-builder/fields/profile-form/ghost",
    actor: editor });
  assert.equal(missing.status, 404);
  assert.ok(missing.body.error.messages.bn);
  assert.ok(missing.body.error.messages.en);
  const wrongMethod = await handle({ method: "DELETE",
    path: "/api/platform/field-builder/fields", actor: editor });
  assert.equal(wrongMethod.status, 405);
});

test("সংশোধন-সংঘর্ষ ও মালিকপ্রতি সীমা", () => {
  const s = svc({ maxFieldsPerOwner: 1 });
  const f = s.createField(editor, text());
  code(() => s.updateField(editor, "profile-form", "full_name",
    { labelBn: "নতুন নাম", expectedRevision: f.revision + 5 }),
    "REVISION_CONFLICT");
  code(() => s.createField(editor, text({ fieldKey: "city",
    labelBn: "শহর", labelEn: "City" })), "LIMIT_REACHED");
});

test("মাইগ্রেশন: ৫ টেবিলে RLS, তারিখ/সময় কলাম নেই, down-এ ৫ বাদ", () => {
  const up = readFileSync(new URL(
    "../migrations/0001_field_builder.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_field_builder.down.sql", import.meta.url),
    "utf8");
  assert.equal((up.match(/CREATE TABLE/g) ?? []).length, 5);
  assert.equal((up.match(/ENABLE ROW LEVEL SECURITY/g) ?? []).length, 5);
  assert.equal((up.match(/FORCE ROW LEVEL SECURITY/g) ?? []).length, 5);
  assert.equal((up.match(/CREATE POLICY/g) ?? []).length, 5);
  assert.doesNotMatch(up, /timestamp|created_at|updated_at/i);
  assert.match(up, /password\|passwd\|token/);
  assert.equal((down.match(/DROP TABLE/g) ?? []).length, 5);
});

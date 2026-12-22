// ধাপ ৮৫৫ Security: আক্রমণকারীর চোখে যাচাই, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { ContentTypeService } from "../service.js";
import { createContentTypeRoutes } from "../routes.js";
import { errorMessages } from "../errors.js";

const admin = { tenantId: "school-1", actorId: "ta-1", role: "tenant_admin" };
const editor = { tenantId: "school-1", actorId: "ed-1", role: "editor" };
const author = { tenantId: "school-1", actorId: "au-1", role: "author" };
const author2 = { tenantId: "school-1", actorId: "au-2", role: "author" };
const member = { tenantId: "school-1", actorId: "m-1", role: "member" };
const otherAdmin = { tenantId: "school-2", actorId: "ta-9", role: "tenant_admin" };
const otherMember = { tenantId: "school-2", actorId: "m-9", role: "member" };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const rejects = async (fn, expected) => assert.rejects(fn,
  (e) => e.code === expected);
const fields = () => ([
  { key: "headline", labelBn: "শিরোনাম", labelEn: "Headline",
    type: "short_text", required: true },
  { key: "body_text", labelBn: "মূল লেখা", labelEn: "Body",
    type: "long_text", required: true },
]);
const def = (over = {}) => ({
  typeKey: "lesson-note", titleBn: "পাঠের নোট", titleEn: "Lesson note",
  descriptionBn: "প্রতিটি পাঠের সংক্ষিপ্ত নোট",
  descriptionEn: "A short note for each lesson",
  purpose: "lesson", audienceClass: "general",
  accessClass: "public", fields: fields(), ...over });
const publishPort = async ({ entryId, contentHash }) => ({
  published: true, entryId, contentHash,
  publicationRef: `pub:${entryId}` });
async function seeded(svc) {
  svc.createType(admin, def());
  svc.activateType(admin, "lesson-note", {});
  await svc.createEntry(author, "lesson-note", {
    entryKey: "note-one",
    values: { headline: "খসড়া শিরোনাম", body_text: "খসড়া লেখা" } });
}

test("দেহে পরিচয়, অবস্থা, প্রকাশ বা অধিকারের দাবি ঢোকালে প্রত্যাখ্যান", async () => {
  const svc = new ContentTypeService({ publishPort });
  for (const field of ["tenantId", "actorId", "role", "staffGrant",
    "status", "published", "publicVisible", "publicationRef",
    "entitled", "entitlementRef", "contentHash", "authorId",
    "reviewedBy", "publishedBy", "onBehalfOf", "auditChain",
    "schemaVersion", "isAdmin"])
    code(() => svc.createType(admin, { ...def(), [field]: "x" }),
      "FORBIDDEN_FIELD");
  await seeded(svc);
  for (const field of ["status", "authorId", "tenantId", "role",
    "publicationRef"])
    await rejects(() => svc.createEntry(author, "lesson-note", {
      entryKey: "note-two",
      values: { headline: "ক", body_text: "খ" }, [field]: "x" }),
    "FORBIDDEN_FIELD");
  // মানের ভিতরে অজানা/সংরক্ষিত ক্ষেত্রও নয়।
  await rejects(() => svc.createEntry(author, "lesson-note", {
    entryKey: "note-two",
    values: { headline: "ক", body_text: "খ", status: "published" } }),
  "FORBIDDEN_FIELD");
  assert.equal((await svc.listEntries(editor, "lesson-note")).total, 1);
});

test("কর্মী ভূমিকা staffGrant থাকলেও denied; সদস্যের grant-এও ক্ষমতা নয়", async () => {
  const svc = new ContentTypeService({ publishPort });
  await seeded(svc);
  for (const role of ["staff", "super_admin", "qa", "verifier",
    "support", "platform_admin"]) {
    const staff = { tenantId: "school-1", actorId: "s-1", role,
      staffGrant: true };
    code(() => svc.listTypes(staff), "FORBIDDEN");
    code(() => svc.getType(staff, "lesson-note"), "FORBIDDEN");
    code(() => svc.createType(staff, def({ typeKey: "other-note",
      titleBn: "অন্য", titleEn: "Other" })), "FORBIDDEN");
    await rejects(() => svc.getEntry(staff, "lesson-note", "note-one"),
      "FORBIDDEN");
    await rejects(() => svc.publishEntry(
      staff, "lesson-note", "note-one", {}), "FORBIDDEN");
    code(() => svc.stats(staff), "FORBIDDEN");
    code(() => svc.auditTrail(staff), "FORBIDDEN");
  }
  code(() => svc.createType(
    { ...member, staffGrant: true }, def({ typeKey: "other-note",
      titleBn: "অন্য", titleEn: "Other" })), "FORBIDDEN");
  code(() => svc.listTypes({ tenantId: "school-1", actorId: "x-1",
    role: "unknown" }), "FORBIDDEN");
  code(() => svc.listTypes(null), "FORBIDDEN");
});

test("ভূমিকার সীমা: সদস্য লেখে না, লেখক সংজ্ঞা/প্রকাশ নয়, সম্পাদক সংজ্ঞা নয়", async () => {
  const svc = new ContentTypeService({ publishPort });
  await seeded(svc);
  await rejects(() => svc.createEntry(member, "lesson-note", {
    entryKey: "note-two",
    values: { headline: "ক", body_text: "খ" } }), "FORBIDDEN");
  code(() => svc.createType(author, def({ typeKey: "other-note",
    titleBn: "অন্য", titleEn: "Other" })), "FORBIDDEN");
  code(() => svc.createType(editor, def({ typeKey: "other-note",
    titleBn: "অন্য", titleEn: "Other" })), "FORBIDDEN");
  code(() => svc.updateType(editor, "lesson-note",
    { titleEn: "Renamed" }), "FORBIDDEN");
  await svc.submitEntry(author, "lesson-note", "note-one", {});
  await rejects(() => svc.publishEntry(
    author, "lesson-note", "note-one", {}), "FORBIDDEN");
  await rejects(() => svc.publishEntry(
    member, "lesson-note", "note-one", {}), "FORBIDDEN");
  code(() => svc.stats(editor), "FORBIDDEN");
  code(() => svc.auditTrail(member), "FORBIDDEN");
});

test("অন্য ভাড়াটের সংজ্ঞা ও খসড়া সব পথে NOT_FOUND, তালিকায়ও নয়", async () => {
  const svc = new ContentTypeService({ publishPort });
  await seeded(svc);
  assert.equal(svc.listTypes(otherMember).total, 0);
  code(() => svc.getType(otherMember, "lesson-note"), "NOT_FOUND");
  code(() => svc.getType(otherAdmin, "lesson-note"), "NOT_FOUND");
  await rejects(() => svc.listEntries(otherMember, "lesson-note"),
    "NOT_FOUND");
  await rejects(() => svc.getEntry(
    otherMember, "lesson-note", "note-one"), "NOT_FOUND");
  await rejects(() => svc.createEntry(otherAdmin, "lesson-note", {
    entryKey: "note-nine",
    values: { headline: "ক", body_text: "খ" } }), "NOT_FOUND");
  code(() => svc.updateType(otherAdmin, "lesson-note",
    { titleEn: "Hijack" }), "NOT_FOUND");
  code(() => svc.retireType(otherAdmin, "lesson-note",
    { reason: "আক্রমণ" }), "NOT_FOUND");
  code(() => svc.tightenType(otherAdmin, "lesson-note",
    { accessClass: "entitled" }), "NOT_FOUND");
  // অন্য ভাড়াটে একই চাবিতে নিজের সংজ্ঞা বানাতে পারে, সংঘর্ষ নয়।
  const own = svc.createType(otherAdmin, def());
  assert.equal(own.alreadyExists, false);
  assert.equal(svc.listTypes(admin).total, 1);
});

test("অন্য লেখকের খসড়া দেখা/বদলানো নয়; সদস্যের কাছেও খসড়া নেই", async () => {
  const svc = new ContentTypeService({ publishPort });
  await seeded(svc);
  await rejects(() => svc.getEntry(author2, "lesson-note", "note-one"),
    "NOT_FOUND");
  await rejects(() => svc.updateEntry(author2, "lesson-note", "note-one", {
    values: { headline: "চুরি", body_text: "লেখা" } }), "NOT_FOUND");
  await rejects(() => svc.withdrawEntry(
    author2, "lesson-note", "note-one", { reason: "আক্রমণ" }),
  "NOT_FOUND");
  assert.equal((await svc.listEntries(member, "lesson-note")).total, 0);
  assert.equal((await svc.listEntries(author2, "lesson-note")).total, 0);
  assert.equal((await svc.listEntries(editor, "lesson-note")).total, 1);
});

test("স্ক্রিপ্ট, HTML, বাইরের লিংক ও গোপন তথ্য বিষয়বস্তুতে ঢোকে না", async () => {
  const svc = new ContentTypeService({ publishPort });
  svc.createType(admin, def());
  svc.activateType(admin, "lesson-note", {});
  for (const headline of ["<script>alert(1)</script>",
    "দেখুন https://evil.example", "javascript:alert(1)"])
    await rejects(() => svc.createEntry(author, "lesson-note", {
      entryKey: "note-x", values: { headline, body_text: "লেখা" } }),
    "PLAIN_TEXT_ONLY");
  await rejects(() => svc.createEntry(author, "lesson-note", {
    entryKey: "note-x",
    values: { headline: "শিরোনাম",
      body_text: "password: hunter2 লিখে রাখলাম" } }),
  "SECRET_IN_CONTENT");
  code(() => svc.createType(admin, def({ typeKey: "other-note",
    titleBn: "<b>অন্য</b>", titleEn: "Other" })), "PLAIN_TEXT_ONLY");
  // সংবেদনশীল ক্ষেত্র-নাম সংজ্ঞাতেই নয়।
  code(() => svc.createType(admin, def({ typeKey: "other-note",
    titleBn: "অন্য", titleEn: "Other",
    fields: [{ key: "user_password", labelBn: "পাসওয়ার্ড",
      labelEn: "Password", type: "short_text", required: true }] })),
  "VALIDATION");
});

test("শিথিল করার পথ নেই: প্রবেশ, পর্যালোচনা, কাঠামো — কোনোটাই নয়", async () => {
  const svc = new ContentTypeService({ publishPort });
  svc.createType(admin, def({ accessClass: "entitled" }));
  code(() => svc.updateType(admin, "lesson-note",
    { accessClass: "public" }), "LOOSENING_FORBIDDEN");
  code(() => svc.updateType(admin, "lesson-note",
    { publishRule: "editor_direct" }), "LOOSENING_FORBIDDEN");
  code(() => svc.tightenType(editor, "lesson-note",
    { requireReview: false }), "LOOSENING_FORBIDDEN");
  assert.equal(typeof svc.loosenType, "undefined");
  assert.equal(typeof svc.deleteType, "undefined");
  assert.equal(typeof svc.deleteEntry, "undefined");
});

test("পথ-স্তরে দাবি ঢোকানো ও কর্মী পরিচয় আটকায়; ত্রুটিতে ফাঁস নেই", async () => {
  const svc = new ContentTypeService({ publishPort });
  const handle = createContentTypeRoutes(svc);
  const staff = await handle({ method: "GET",
    path: "/api/platform/content-type/types",
    actor: { tenantId: "school-1", actorId: "s-1",
      role: "super_admin", staffGrant: true } });
  assert.equal(staff.status, 403);
  const forged = await handle({ method: "POST",
    path: "/api/platform/content-type/types", actor: admin,
    body: { ...def(), tenantId: "school-2", published: true } });
  assert.equal(forged.status, 400);
  assert.equal(forged.body.error.code, "FORBIDDEN_FIELD");
  await seeded(svc);
  const other = await handle({ method: "GET",
    path: "/api/platform/content-type/types/lesson-note/entries/note-one",
    actor: otherMember });
  assert.equal(other.status, 404);
  assert.doesNotMatch(JSON.stringify(other.body), /খসড়া/);
  for (const codeName of ["FORBIDDEN", "NOT_FOUND", "CHILD_SAFETY",
    "PURPOSE_NOT_IN_SCOPE", "MODULE_DISABLED"]) {
    const messages = errorMessages(codeName);
    assert.ok(messages.bn.length > 0);
    assert.ok(messages.en.length > 0);
  }
});

test("ফেরত কপি বদলালে মূল রেকর্ড অক্ষত; বড় ইনপুট ও সীমা কার্যকর", async () => {
  const svc = new ContentTypeService({ publishPort,
    maxTypesPerTenant: 1 });
  await seeded(svc);
  const view = svc.getType(admin, "lesson-note");
  view.fields[0].key = "hacked";
  view.titleEn = "Hacked";
  assert.equal(svc.getType(admin, "lesson-note").fields[0].key,
    "headline");
  const entry = await svc.getEntry(editor, "lesson-note", "note-one");
  entry.values.headline = "বদলে দিলাম";
  const again = await svc.getEntry(editor, "lesson-note", "note-one");
  assert.equal(again.values.headline, "খসড়া শিরোনাম");
  code(() => svc.createType(admin, def({ typeKey: "other-note",
    titleBn: "অন্য", titleEn: "Other" })), "LIMIT_REACHED");
  await rejects(() => svc.createEntry(author, "lesson-note", {
    entryKey: "note-big",
    values: { headline: "ক".repeat(500), body_text: "লেখা" } }),
  "VALIDATION");
});

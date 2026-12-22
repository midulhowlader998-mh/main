// ধাপ ৮৫১–৮৫৫ QA: মূল প্রবাহের পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ContentTypeService, CONTENT_ROLES, CONTENT_PURPOSES,
  FORBIDDEN_PURPOSES, FIELD_TYPES, AUDIENCE_CLASSES, ACCESS_CLASSES,
  TYPE_STATES, ENTRY_STATES } from "../service.js";
import { contentTypeScreen } from "../screen.js";
import { createContentTypeRoutes, CONTENT_TYPE_ROUTES }
  from "../routes.js";

const admin = { tenantId: "school-1", actorId: "ta-1", role: "tenant_admin" };
const editor = { tenantId: "school-1", actorId: "ed-1", role: "editor" };
const author = { tenantId: "school-1", actorId: "au-1", role: "author" };
const member = { tenantId: "school-1", actorId: "m-1", role: "member" };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const rejects = async (fn, expected) => assert.rejects(fn,
  (e) => e.code === expected);
const fields = () => ([
  { key: "headline", labelBn: "শিরোনাম", labelEn: "Headline",
    type: "short_text", required: true },
  { key: "body_text", labelBn: "মূল লেখা", labelEn: "Body",
    type: "long_text", required: true },
  { key: "level", labelBn: "স্তর", labelEn: "Level",
    type: "choice", required: false, options: ["basic", "advanced"] },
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
const entitlementPort = async ({ entryId }) => ({
  entitled: true, entryId, entitlementRef: `ent:${entryId}` });
async function activeType(svc, over = {}) {
  svc.createType(admin, def(over));
  svc.activateType(admin, "lesson-note", {});
}
async function publishedEntry(svc) {
  await activeType(svc);
  await svc.createEntry(author, "lesson-note", {
    entryKey: "note-one",
    values: { headline: "ভগ্নাংশ", body_text: "ভগ্নাংশের মূল ধারণা" } });
  await svc.submitEntry(author, "lesson-note", "note-one", {});
  return svc.publishEntry(editor, "lesson-note", "note-one", {});
}

test("গণনা বাঁধা: ভূমিকা ৪, উদ্দেশ্য ১৪, পরিধির বাইরে ১, ক্ষেত্র-ধরন ৭, শ্রেণি ৪, প্রবেশ ৩, অবস্থা ৪+৬, পথ ১৯", () => {
  assert.equal(CONTENT_ROLES.length, 4);
  assert.equal(CONTENT_PURPOSES.length, 14);
  assert.deepEqual([...FORBIDDEN_PURPOSES], ["social_post"]);
  assert.equal(FIELD_TYPES.length, 7);
  assert.equal(AUDIENCE_CLASSES.length, 4);
  assert.equal(ACCESS_CLASSES.length, 3);
  assert.equal(TYPE_STATES.length, 4);
  assert.equal(ENTRY_STATES.length, 6);
  assert.equal(CONTENT_TYPE_ROUTES.length, 19);
  assert.equal(new Set(CONTENT_TYPE_ROUTES).size, 19);
});

test("পুরো প্রবাহ: ধরন, খসড়া, পর্যালোচনা, সম্পাদকের প্রকাশ, সদস্যের পড়া", async () => {
  const svc = new ContentTypeService({ publishPort, entitlementPort });
  const type = svc.createType(admin, def());
  assert.equal(type.status, "draft");
  assert.equal(type.schemaVersion, 1);
  svc.activateType(admin, "lesson-note", {});
  const draft = await svc.createEntry(author, "lesson-note", {
    entryKey: "note-one",
    values: { headline: "ভগ্নাংশ", body_text: "মূল ধারণা" } });
  assert.equal(draft.status, "draft");
  assert.equal(draft.publicVisible, false);
  // সদস্যের কাছে খসড়া অস্তিত্বহীন।
  await rejects(() => svc.getEntry(member, "lesson-note", "note-one"),
    "NOT_FOUND");
  await svc.submitEntry(author, "lesson-note", "note-one", {});
  const published = await svc.publishEntry(
    editor, "lesson-note", "note-one", {});
  assert.equal(published.status, "published");
  assert.equal(published.publicationRef, "pub:note-one");
  assert.equal(published.publicVisible, true);
  assert.equal(published.reviewedBy, "ed-1");
  const read = await svc.getEntry(member, "lesson-note", "note-one");
  assert.equal(read.values.headline, "ভগ্নাংশ");
  const again = await svc.publishEntry(
    editor, "lesson-note", "note-one", {});
  assert.equal(again.alreadyPublished, true);
});

test("প্রকাশ-পোর্ট অসংযুক্ত: publish_pending, প্রকাশিত নয়, জনসমক্ষে নয়", async () => {
  const svc = new ContentTypeService();
  await activeType(svc);
  await svc.createEntry(author, "lesson-note", {
    entryKey: "note-one",
    values: { headline: "শিরোনাম", body_text: "লেখা" } });
  await svc.submitEntry(author, "lesson-note", "note-one", {});
  const pending = await svc.publishEntry(
    editor, "lesson-note", "note-one", {});
  assert.equal(pending.status, "publish_pending");
  assert.equal(pending.publicationStatus, "pending_port_unbound");
  assert.equal(pending.publicationRef, null);
  assert.equal(pending.publicVisible, false);
  assert.equal(pending.publishedLive, false);
  assert.equal(pending.publishPortBound, false);
  await rejects(() => svc.getEntry(member, "lesson-note", "note-one"),
    "NOT_FOUND");
  assert.equal(svc.stats(admin).publishPending, 1);
  assert.equal(svc.stats(admin).published, 0);
});

test("প্রকাশ-পোর্ট অস্বীকার, ব্যর্থতা, অমিল — সব publish_pending", async () => {
  const ports = [
    async () => ({ published: false }),
    async () => { throw new Error("down"); },
    async () => ({ published: true, entryId: "other",
      publicationRef: "pub:x" }),
    async ({ entryId }) => ({ published: true, entryId }),
  ];
  for (const p of ports) {
    const svc = new ContentTypeService({ publishPort: p });
    await activeType(svc);
    await svc.createEntry(author, "lesson-note", {
      entryKey: "note-one",
      values: { headline: "শিরোনাম", body_text: "লেখা" } });
    await svc.submitEntry(author, "lesson-note", "note-one", {});
    const r = await svc.publishEntry(editor, "lesson-note", "note-one", {});
    assert.equal(r.status, "publish_pending");
    assert.equal(r.publicationRef, null);
  }
});

test("entitlement পোর্ট অসংযুক্ত: সীমাবদ্ধ মান আটকানো pending; পোর্ট থাকলে পড়া যায়", async () => {
  const make = async (svc) => {
    await activeType(svc, { accessClass: "entitled" });
    await svc.createEntry(author, "lesson-note", {
      entryKey: "note-one",
      values: { headline: "গোপন পাঠ", body_text: "সীমাবদ্ধ লেখা" } });
    await svc.submitEntry(author, "lesson-note", "note-one", {});
    await svc.publishEntry(editor, "lesson-note", "note-one", {});
  };
  const unbound = new ContentTypeService({ publishPort });
  await make(unbound);
  const withheld = await unbound.getEntry(
    member, "lesson-note", "note-one");
  assert.equal(withheld.values, null);
  assert.equal(withheld.valuesWithheld, true);
  assert.equal(withheld.entitlementStatus, "pending_port_unbound");
  const bound = new ContentTypeService({ publishPort, entitlementPort });
  await make(bound);
  const read = await bound.getEntry(member, "lesson-note", "note-one");
  assert.equal(read.values.headline, "গোপন পাঠ");
  assert.equal(read.entitlementStatus, "entitled");
  const denied = new ContentTypeService({ publishPort,
    entitlementPort: async () => ({ entitled: false }) });
  await make(denied);
  const no = await denied.getEntry(member, "lesson-note", "note-one");
  assert.equal(no.values, null);
  assert.equal(no.entitlementStatus, "denied");
});

test("ক্ষেত্র বদলে নতুন সংস্করণ; পুরোনো বিষয়বস্তু পুরোনো কাঠামোতেই অক্ষত", async () => {
  const svc = new ContentTypeService({ publishPort });
  const published = await publishedEntry(svc);
  assert.equal(published.schemaVersion, 1);
  const updated = svc.updateType(admin, "lesson-note", {
    fields: [...fields(),
      { key: "summary", labelBn: "সারাংশ", labelEn: "Summary",
        type: "short_text", required: true }] });
  assert.equal(updated.schemaVersion, 2);
  assert.equal(updated.versionBumped, true);
  assert.equal(updated.versions.length, 2);
  const old = await svc.getEntry(member, "lesson-note", "note-one");
  assert.equal(old.schemaVersion, 1);
  assert.deepEqual(old.fieldKeys, ["headline", "body_text", "level"]);
  assert.equal(old.values.headline, "ভগ্নাংশ");
  // ভাঙা বদল: ক্ষেত্র মোছা, ধরন-বদল, বাধ্যতামূলক শিথিল — সব নয়।
  code(() => svc.updateType(admin, "lesson-note",
    { fields: fields().slice(0, 2) }), "SCHEMA_BREAKING");
  const retyped = fields();
  retyped[0] = { ...retyped[0], type: "long_text" };
  code(() => svc.updateType(admin, "lesson-note",
    { fields: retyped }), "SCHEMA_BREAKING");
  const loosened = fields();
  loosened[0] = { ...loosened[0], required: false };
  code(() => svc.updateType(admin, "lesson-note",
    { fields: loosened }), "SCHEMA_BREAKING");
  assert.equal(svc.getType(admin, "lesson-note").schemaVersion, 2);
});

test("একই চাবি/নামে দুই ধরন নয়; হুবহু দ্বৈত জমায় একই ফল", async () => {
  const svc = new ContentTypeService({ publishPort });
  svc.createType(admin, def());
  assert.equal(svc.createType(admin, def()).alreadyExists, true);
  code(() => svc.createType(admin, def({ titleEn: "Other note" })),
    "TYPE_EXISTS");
  code(() => svc.createType(admin, def({ typeKey: "other-note" })),
    "TYPE_EXISTS");
  svc.activateType(admin, "lesson-note", {});
  const one = await svc.createEntry(author, "lesson-note", {
    entryKey: "note-one", values: { headline: "ক" } });
  const two = await svc.createEntry(author, "lesson-note", {
    entryKey: "note-one", values: { headline: "ক" } });
  assert.equal(one.alreadyExists, false);
  assert.equal(two.alreadyExists, true);
  await rejects(() => svc.createEntry(author, "lesson-note", {
    entryKey: "note-one", values: { headline: "খ" } }), "ENTRY_EXISTS");
});

test("বাধ্যতামূলক ক্ষেত্র ফাঁকা রেখে পর্যালোচনা/প্রকাশ নয়; খসড়া আংশিক চলে", async () => {
  const svc = new ContentTypeService({ publishPort });
  await activeType(svc);
  const draft = await svc.createEntry(author, "lesson-note", {
    entryKey: "note-one", values: { headline: "শুধু শিরোনাম" } });
  assert.equal(draft.status, "draft");
  await rejects(() => svc.submitEntry(
    author, "lesson-note", "note-one", {}), "REQUIRED_FIELD_MISSING");
  const after = await svc.getEntry(author, "lesson-note", "note-one");
  assert.equal(after.status, "draft");
});

test("ব্যবহৃত ধরন বন্ধ/প্রত্যাহার হয়, মোছা নয়; বিষয়বস্তু অনাথ নয়", async () => {
  const svc = new ContentTypeService({ publishPort });
  await publishedEntry(svc);
  assert.equal(typeof svc.deleteType, "undefined");
  const retired = svc.retireType(admin, "lesson-note",
    { reason: "নতুন পাঠ্যক্রম" });
  assert.equal(retired.status, "retired");
  assert.equal(retired.entryCount, 1);
  const read = await svc.getEntry(member, "lesson-note", "note-one");
  assert.equal(read.values.headline, "ভগ্নাংশ");
  await rejects(() => svc.createEntry(author, "lesson-note", {
    entryKey: "note-two",
    values: { headline: "ক", body_text: "খ" } }), "INVALID_STATE");
  svc.withdrawType(admin, "lesson-note", { reason: "ভুল সংজ্ঞা" });
  await rejects(() => svc.getEntry(member, "lesson-note", "note-one"),
    "NOT_FOUND");
  const managerView = await svc.getEntry(
    editor, "lesson-note", "note-one");
  assert.equal(managerView.publishedLive, false);
});

test("শিশু সুরক্ষা শ্রেণি: public নয়, নোট আবশ্যিক, ব্যক্তিগত ক্ষেত্র নয়, পর্যালোচনা আবশ্যিক", () => {
  const svc = new ContentTypeService();
  const child = (over = {}) => def({
    typeKey: "kids-story", titleBn: "শিশুদের গল্প",
    titleEn: "Kids story", audienceClass: "child_directed",
    accessClass: "members",
    safeguardingNoteBn: "শিশুর কোনো ব্যক্তিগত তথ্য নেওয়া হয় না",
    safeguardingNoteEn: "No personal data of children is collected",
    ...over });
  assert.equal(svc.createType(admin, child()).audienceClass,
    "child_directed");
  const svc2 = new ContentTypeService();
  code(() => svc2.createType(admin, child({ accessClass: "public" })),
    "CHILD_SAFETY");
  code(() => svc2.createType(admin, child({
    safeguardingNoteBn: undefined, safeguardingNoteEn: undefined })),
  "CHILD_SAFETY");
  code(() => svc2.createType(admin, child({
    publishRule: "editor_direct" })), "CHILD_SAFETY");
  for (const bad of [
    { key: "child_photo", labelBn: "ছবি", labelEn: "Photo",
      type: "media_ref", required: false },
    { key: "cover", labelBn: "প্রচ্ছদ", labelEn: "Cover",
      type: "media_ref", required: false },
    { key: "home_address", labelBn: "ঠিকানা", labelEn: "Address",
      type: "short_text", required: false },
    { key: "guardian_phone", labelBn: "ফোন", labelEn: "Phone",
      type: "short_text", required: false },
  ]) code(() => svc2.createType(admin,
    child({ fields: [...fields(), bad] })), "CHILD_SAFETY");
  code(() => svc2.createType(admin, def({
    audienceClass: "adult_only", accessClass: "members" })),
  "CHILD_SAFETY");
});

test("শারীরিক ধরন অনুমোদিত; সামাজিক ফিড পরিধির বাইরে; শিশু-সুরক্ষা অক্ষত", () => {
  // Midul-এর ২০২৬-১২-২১ সংশোধন: তিনি নিজে শারীরিক বিক্রি
  // করবেন না, platform বিক্রেতারা পারবে — তাই শারীরিক পণ্য,
  // মজুদ, গুদাম, রেস্তোরাঁ, ভ্রমণ ও মার্কেটপ্লেস ধরন তৈরি হয়।
  const svc = new ContentTypeService();
  const physical = ["physical_product", "inventory", "warehouse",
    "restaurant_order", "travel_booking", "marketplace_listing"];
  physical.forEach((purpose, i) => {
    const created = svc.createType(admin, def({ purpose,
      typeKey: `physical-${i}`, titleBn: `শারীরিক ধরন ${i}`,
      titleEn: `Physical type ${i}` }));
    assert.equal(created.purpose, purpose);
    assert.equal(created.status, "draft");
  });
  // সামাজিক ফিড বাতিল সিদ্ধান্তে পরিধির বাইরে — ডিজিটাল-সীমা নয়।
  for (const purpose of FORBIDDEN_PURPOSES)
    code(() => svc.createType(admin, def({ purpose })),
      "PURPOSE_NOT_IN_SCOPE");
  code(() => svc.createType(admin, def({ purpose: "whatever" })),
    "VALIDATION");
  // শারীরিক ধরনেও শিশু-সুরক্ষা একই: child_directed public নয়,
  // সুরক্ষা-নোট ছাড়া নয়, সংবেদনশীল ক্ষেত্র নয়।
  code(() => svc.createType(admin, def({
    purpose: "physical_product", typeKey: "kids-product",
    titleBn: "শিশু পণ্য", titleEn: "Kids product",
    audienceClass: "child_directed", accessClass: "public",
    safeguardingNoteBn: "অভিভাবকের তত্ত্বাবধানে ব্যবহারের জন্য।",
    safeguardingNoteEn: "For use under guardian supervision." })),
  "CHILD_SAFETY");
  code(() => svc.createType(admin, def({
    purpose: "physical_product", typeKey: "kids-product-two",
    titleBn: "শিশু পণ্য দুই", titleEn: "Kids product two",
    audienceClass: "child_directed", accessClass: "members" })),
  "CHILD_SAFETY");
  code(() => svc.createType(admin, def({
    purpose: "warehouse", typeKey: "warehouse-secret",
    titleBn: "গুদাম গোপন", titleEn: "Warehouse secret",
    fields: [...fields(), { key: "api_key", labelBn: "চাবি",
      labelEn: "Key", type: "short_text", required: false }] })),
  "VALIDATION");
});

test("প্রকাশিত লেখা বদলালে আবার খসড়া; সংশোধনের ইতিহাস থাকে", async () => {
  const svc = new ContentTypeService({ publishPort });
  await publishedEntry(svc);
  const edited = await svc.updateEntry(author, "lesson-note", "note-one", {
    values: { headline: "ভগ্নাংশ ২", body_text: "নতুন লেখা" } });
  assert.equal(edited.status, "draft");
  assert.equal(edited.publicationRef, null);
  assert.equal(edited.revisions.length, 2);
  await rejects(() => svc.getEntry(member, "lesson-note", "note-one"),
    "NOT_FOUND");
});

test("পরিবর্তন-চাওয়া ও আবার জমা; নিজের লেখায় সম্পাদকও প্রকাশ নয়", async () => {
  const svc = new ContentTypeService({ publishPort });
  await activeType(svc);
  await svc.createEntry(editor, "lesson-note", {
    entryKey: "note-one",
    values: { headline: "শিরোনাম", body_text: "লেখা" } });
  await svc.submitEntry(editor, "lesson-note", "note-one", {});
  await rejects(() => svc.publishEntry(
    editor, "lesson-note", "note-one", {}), "SELF_PUBLISH");
  const changes = await svc.requestChanges(
    admin, "lesson-note", "note-one", { reason: "আরও উদাহরণ দিন" });
  assert.equal(changes.status, "changes_requested");
  await svc.submitEntry(editor, "lesson-note", "note-one", {});
  const published = await svc.publishEntry(
    admin, "lesson-note", "note-one", {});
  assert.equal(published.status, "published");
});

test("লেখা বন্ধ ও কিল-সুইচ: নতুন কাজ আটকায়, প্রত্যাহার/বন্ধ/কড়া চলে", async () => {
  const svc = new ContentTypeService({ publishPort });
  await publishedEntry(svc);
  svc.writesEnabled = false;
  code(() => svc.createType(admin, def({ typeKey: "other-note",
    titleBn: "অন্য", titleEn: "Other" })), "MODULE_DISABLED");
  await rejects(() => svc.createEntry(author, "lesson-note", {
    entryKey: "note-two",
    values: { headline: "ক", body_text: "খ" } }), "MODULE_DISABLED");
  const tightened = svc.tightenType(editor, "lesson-note",
    { accessClass: "entitled" });
  assert.equal(tightened.accessClass, "entitled");
  code(() => svc.tightenType(editor, "lesson-note",
    { accessClass: "public" }), "LOOSENING_FORBIDDEN");
  const withdrawn = await svc.withdrawEntry(
    author, "lesson-note", "note-one", { reason: "ভুল তথ্য" });
  assert.equal(withdrawn.status, "withdrawn");
  assert.equal(svc.retireType(admin, "lesson-note",
    { reason: "বন্ধ" }).status, "retired");
  const killed = new ContentTypeService({
    killSwitch: { isEnabled: () => false } });
  code(() => killed.createType(admin, def()), "MODULE_DISABLED");
  const broken = new ContentTypeService({
    killSwitch: { isEnabled: () => { throw new Error("x"); } } });
  assert.equal(broken.isFrozen(), true);
});

test("পর্দা: একটিমাত্র বাংলা|EN, pending সৎ লেবেল, পোর্ট-সতর্কতা দুই ভাষায়", async () => {
  const svc = new ContentTypeService();
  await activeType(svc);
  await svc.createEntry(author, "lesson-note", {
    entryKey: "note-one",
    values: { headline: "শিরোনাম", body_text: "লেখা" } });
  await svc.submitEntry(author, "lesson-note", "note-one", {});
  await svc.publishEntry(editor, "lesson-note", "note-one", {});
  const bn = contentTypeScreen(svc.screenData(editor), "bn");
  assert.equal(bn.languageToggle.count, 1);
  assert.equal(bn.layout, "mobile_first_cards");
  assert.equal(bn.entryCards[0].status, "publish_pending");
  assert.match(bn.entryCards[0].statusLabel, /প্রকাশিত নয়/);
  assert.match(bn.publishPortLabel, /সংযুক্ত নয়/);
  assert.match(bn.entitlementPortLabel, /সংযুক্ত নয়/);
  const en = contentTypeScreen(svc.screenData(editor), "en");
  assert.match(en.entryCards[0].statusLabel, /not published yet/);
  assert.equal(en.auditChain, false);
  assert.equal(en.live, false);
  const empty = contentTypeScreen(
    new ContentTypeService().screenData(member), "bn");
  assert.equal(empty.state, "empty");
  assert.ok(empty.emptyLabel.length > 0);
});

test("পথ-কারখানা HTTP আকারে পুরো প্রবাহ; ভুল পদ্ধতিতে ৪০৫, অজানায় ৪০৪", async () => {
  const svc = new ContentTypeService({ publishPort });
  const handle = createContentTypeRoutes(svc);
  const created = await handle({ method: "POST",
    path: "/api/platform/content-type/types", actor: admin, body: def() });
  assert.equal(created.status, 201);
  await handle({ method: "POST",
    path: "/api/platform/content-type/types/lesson-note/activate",
    actor: admin, body: {} });
  const entry = await handle({ method: "POST",
    path: "/api/platform/content-type/types/lesson-note/entries",
    actor: author, body: { entryKey: "note-one",
      values: { headline: "শিরোনাম", body_text: "লেখা" } } });
  assert.equal(entry.status, 201);
  await handle({ method: "POST",
    path: "/api/platform/content-type/types/lesson-note/entries/note-one/submit",
    actor: author, body: {} });
  const published = await handle({ method: "POST",
    path: "/api/platform/content-type/types/lesson-note/entries/note-one/publish",
    actor: editor, body: {} });
  assert.equal(published.body.status, "published");
  const screen = await handle({ method: "GET",
    path: "/api/platform/content-type/screen", actor: member,
    query: { locale: "en" } });
  assert.equal(screen.body.screen.languageToggle.count, 1);
  const wrong = await handle({ method: "DELETE",
    path: "/api/platform/content-type/types", actor: admin });
  assert.equal(wrong.status, 405);
  assert.ok(wrong.body.error.messages.bn.length > 0);
  assert.ok(wrong.body.error.messages.en.length > 0);
  const unknown = await handle({ method: "GET",
    path: "/api/platform/other", actor: admin });
  assert.equal(unknown.status, 404);
});

test("মাইগ্রেশন পাঠে যাচাই: ৫ টেবিলে RLS ও down, তারিখ/সময় নেই, প্রকাশে সূত্র আবশ্যিক", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_content_type.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_content_type.down.sql", import.meta.url), "utf8");
  for (const t of ["content_type_types", "content_type_versions",
    "content_type_entries", "content_type_revisions",
    "content_type_audit"]) {
    assert.match(sql, new RegExp(`CREATE TABLE ${t}`));
    assert.match(sql, new RegExp(
      `ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`));
    assert.match(down, new RegExp(`DROP TABLE IF EXISTS ${t}`));
  }
  assert.doesNotMatch(sql,
    /\b(timestamptz|timestamp|datetime|created_at|updated_at)\b/i);
  assert.match(sql, /publication_ref IS NOT NULL/);
  assert.match(sql, /reviewed_by <> author_id/);
  assert.match(sql, /child_directed/);
  assert.match(sql, /NOT applied to any live database/);
});

test("পরিসংখ্যানে গ্রাহক ০, আয় ০, পাইলট ০; অডিটে মান নেই", async () => {
  const svc = new ContentTypeService({ publishPort });
  await publishedEntry(svc);
  const stats = svc.stats(admin);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  assert.equal(stats.auditChain, false);
  const audit = svc.auditTrail(admin);
  assert.ok(audit.total > 0);
  assert.doesNotMatch(JSON.stringify(audit), /ভগ্নাংশ/);
});

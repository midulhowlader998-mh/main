import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { TaxonomyService, TAXONOMY_ROLES, STAFF_ROLES,
  TAXONOMY_KINDS, TAXONOMY_STATES, TERM_STATES, MAX_DEPTH }
  from "../service.js";
import { TAXONOMY_ROUTES, createTaxonomyRoutes } from "../routes.js";
import { taxonomyScreen } from "../screen.js";

const admin = { tenantId: "school-1", actorId: "admin-1",
  role: "tenant_admin" };
const editor = { tenantId: "school-1", actorId: "editor-1",
  role: "editor" };
const author = { tenantId: "school-1", actorId: "author-1",
  role: "author" };
const viewer = { tenantId: "school-1", actorId: "viewer-1",
  role: "viewer" };
const staff = { tenantId: "school-1", actorId: "staff-1",
  role: "super_admin", staffGrant: true };

const entries = {
  "entry-pub": { exists: true, tenantId: "school-1",
    entryRef: "entry-pub", visibility: "published" },
  "entry-pub-2": { exists: true, tenantId: "school-1",
    entryRef: "entry-pub-2", visibility: "published" },
  "entry-draft": { exists: true, tenantId: "school-1",
    entryRef: "entry-draft", visibility: "draft" },
  "entry-other": { exists: true, tenantId: "school-2",
    entryRef: "entry-other", visibility: "published" },
};
const contentPort = async ({ entryRef }) =>
  entries[entryRef] ?? { exists: false };
const indexPort = async ({ taxonomyKey, revision }) =>
  ({ indexed: true, taxonomyKey, revision, indexRef: "idx:main" });

const throws = (fn, code) => assert.throws(fn,
  (e) => e.code === code, code);
const rejects = async (fn, code) => assert.rejects(fn,
  (e) => e.code === code, code);

function seeded(svc = new TaxonomyService({ contentPort, indexPort })) {
  svc.createTaxonomy(admin, { key: "subjects", kind: "hierarchical",
    nameBn: "বিষয়", nameEn: "Subjects" });
  svc.createTerm(editor, "subjects", { slug: "science",
    nameBn: "বিজ্ঞান", nameEn: "Science", sortOrder: 2 });
  svc.createTerm(editor, "subjects", { slug: "arts",
    nameBn: "কলা", nameEn: "Arts", sortOrder: 1 });
  svc.createTerm(editor, "subjects", { slug: "physics",
    nameBn: "পদার্থবিজ্ঞান", nameEn: "Physics",
    parentSlug: "science" });
  return svc;
}

test("চুক্তির গণনা: ভূমিকা, ধরন, অবস্থা, পথ, গভীরতা", () => {
  assert.equal(TAXONOMY_ROLES.length, 5);
  assert.equal(STAFF_ROLES.length, 1);
  assert.equal(TAXONOMY_KINDS.length, 2);
  assert.equal(TAXONOMY_STATES.length, 2);
  assert.equal(TERM_STATES.length, 2);
  assert.equal(TAXONOMY_ROUTES.length, 21);
  assert.equal(MAX_DEPTH, 5);
  assert.ok(TAXONOMY_ROUTES.every((r) =>
    r.includes("/api/platform/taxonomy/")
    || r.includes("/api/admin/platform/taxonomy/")));
});

test("পুরো প্রবাহ: শ্রেণি, গাছ, বাঁধা, দর্শকের প্রকাশিত তালিকা", async () => {
  const svc = seeded();
  const tax = svc.getTaxonomy(viewer, "subjects");
  assert.equal(tax.termCount, 3);
  assert.equal(tax.maxDepth, 2);
  assert.deepEqual(tax.terms.map((t) => t.slug),
    ["arts", "science", "physics"]);
  assert.equal(tax.terms[2].depth, 2);
  const assigned = await svc.assignEntry(author, "subjects",
    "physics", { entryRef: "entry-pub" });
  assert.equal(assigned.state, "confirmed");
  assert.equal(assigned.confirmedEntryCount, 1);
  await svc.assignEntry(author, "subjects", "physics",
    { entryRef: "entry-draft" });
  const seen = svc.listEntries(viewer, "subjects", "physics");
  assert.deepEqual(seen.entries.map((e) => e.entryRef), ["entry-pub"]);
  assert.equal(seen.unknownEntryCount, null);
  const all = svc.listEntries(editor, "subjects", "physics");
  assert.equal(all.entries.length, 2);
  assert.equal(all.confirmedEntryCount, 2);
  assert.equal(all.unknownEntryCount, 0);
});

test("ট্যাগে পিতা নয়; দ্বৈত স্লাগ/নাম নয়; উপনামে পদ মেলে", () => {
  const svc = seeded();
  svc.createTaxonomy(admin, { key: "tags", kind: "flat",
    nameBn: "ট্যাগ", nameEn: "Tags" });
  svc.createTerm(editor, "tags", { slug: "exam",
    nameBn: "পরীক্ষা", nameEn: "Exam" });
  throws(() => svc.createTerm(editor, "tags", { slug: "final",
    nameBn: "চূড়ান্ত", nameEn: "Final", parentSlug: "exam" }),
    "FLAT_TAXONOMY");
  throws(() => svc.createTerm(editor, "subjects", { slug: "science",
    nameBn: "অন্য", nameEn: "Other" }), "TERM_EXISTS");
  throws(() => svc.createTerm(editor, "subjects", { slug: "science-2",
    nameBn: "বিজ্ঞান", nameEn: "Science Two" }), "DUPLICATE_TERM");
  svc.addAlias(editor, "subjects", "science", { alias: "biggan" });
  assert.equal(svc.getTerm(viewer, "subjects", "biggan").slug,
    "science");
  throws(() => svc.createTerm(editor, "subjects", { slug: "biggan",
    nameBn: "বিজ্ঞান দুই", nameEn: "Science Again" }), "ALIAS_EXISTS");
  throws(() => svc.addAlias(editor, "subjects", "arts",
    { alias: "science" }), "ALIAS_EXISTS");
});

test("বৃত্ত নয় ও গভীরতা সীমা: নিজে, বংশধর, ষষ্ঠ স্তর, উপগাছ সরানো", () => {
  const svc = seeded();
  throws(() => svc.moveTerm(editor, "subjects", "science",
    { parentSlug: "science" }), "CYCLE");
  throws(() => svc.moveTerm(editor, "subjects", "science",
    { parentSlug: "physics" }), "CYCLE");
  let parent = "physics";
  for (const slug of ["lvl-3", "lvl-4", "lvl-5"]) {
    svc.createTerm(editor, "subjects", { slug,
      nameBn: `স্তর ${slug}`, nameEn: `Level ${slug}`,
      parentSlug: parent });
    parent = slug;
  }
  throws(() => svc.createTerm(editor, "subjects", { slug: "lvl-6",
    nameBn: "স্তর ছয়", nameEn: "Level six", parentSlug: "lvl-5" }),
    "DEPTH_LIMIT");
  // উপগাছসহ সরালে গভীরতা পেরোয় — কিছুই বদলায় না।
  throws(() => svc.moveTerm(editor, "subjects", "science",
    { parentSlug: "arts" }), "DEPTH_LIMIT");
  assert.equal(svc.getTerm(admin, "subjects", "science").parentSlug,
    null);
});

test("পোর্ট অসংযুক্ত: বাঁধা সৎ unknown, দর্শক দেখে না, পুনঃযাচাইয়ে নিশ্চিত", async () => {
  const svc = new TaxonomyService();
  svc.createTaxonomy(admin, { key: "subjects", kind: "hierarchical",
    nameBn: "বিষয়", nameEn: "Subjects" });
  svc.createTerm(editor, "subjects", { slug: "science",
    nameBn: "বিজ্ঞান", nameEn: "Science" });
  const assigned = await svc.assignEntry(author, "subjects",
    "science", { entryRef: "entry-pub" });
  assert.equal(assigned.state, "unknown");
  assert.equal(assigned.reason, "port_unbound");
  assert.equal(assigned.confirmedEntryCount, 0);
  assert.equal(assigned.unknownEntryCount, 1);
  assert.equal(svc.listEntries(viewer, "subjects", "science")
    .entries.length, 0);
  svc.contentPort = contentPort;
  const rechecked = await svc.recheckEntries(editor, "subjects",
    "science");
  assert.equal(rechecked.entries[0].state, "confirmed");
  assert.equal(rechecked.unknownEntryCount, 0);
  assert.equal(svc.listEntries(viewer, "subjects", "science")
    .entries.length, 1);
});

test("পোর্টের অস্বীকার, অমিল, ব্যর্থতা unknown; নেই/অন্যের হলে NOT_FOUND", async () => {
  const svc = seeded();
  await rejects(() => svc.assignEntry(author, "subjects", "physics",
    { entryRef: "entry-missing" }), "NOT_FOUND");
  await rejects(() => svc.assignEntry(author, "subjects", "physics",
    { entryRef: "entry-other" }), "NOT_FOUND");
  const mismatch = seeded(new TaxonomyService({
    contentPort: async () => ({ exists: true, tenantId: "school-1",
      entryRef: "entry-zzz", visibility: "published" }) }));
  const a = await mismatch.assignEntry(author, "subjects", "physics",
    { entryRef: "entry-pub" });
  assert.equal(a.state, "unknown");
  assert.equal(a.reason, "port_mismatch");
  const failed = seeded(new TaxonomyService({
    contentPort: async () => { throw new Error("down"); } }));
  const b = await failed.assignEntry(author, "subjects", "physics",
    { entryRef: "entry-pub" });
  assert.equal(b.state, "unknown");
  assert.equal(b.reason, "port_failed");
});

test("মিলিয়ে দেওয়া: বাঁধা, সন্তান ও উপনাম লক্ষ্যে; উৎস প্রত্যাহার", async () => {
  const svc = seeded();
  svc.createTerm(editor, "subjects", { slug: "natural-science",
    nameBn: "প্রাকৃতিক বিজ্ঞান", nameEn: "Natural Science" });
  await svc.assignEntry(author, "subjects", "science",
    { entryRef: "entry-pub" });
  await svc.assignEntry(author, "subjects", "natural-science",
    { entryRef: "entry-pub" });
  await svc.assignEntry(author, "subjects", "natural-science",
    { entryRef: "entry-pub-2" });
  throws(() => svc.mergeTerm(admin, "subjects", "science",
    { targetSlug: "physics" }), "CYCLE");
  const merged = svc.mergeTerm(admin, "subjects", "science",
    { targetSlug: "natural-science" });
  assert.equal(merged.confirmedEntryCount, 2);
  assert.equal(svc.getTerm(admin, "subjects", "physics").parentSlug,
    "natural-science");
  assert.equal(svc.getTerm(admin, "subjects", "science").slug,
    "natural-science");
  const source = svc.listTerms(admin, "subjects").terms
    .find((t) => t.slug === "science");
  assert.equal(source.status, "withdrawn");
  assert.equal(source.mergedInto, "natural-science");
  assert.equal(svc.listEntries(viewer, "subjects", "science")
    .entries.length, 2);
});

test("ব্যবহৃত পদ মোছা নয়; অব্যবহৃত মোছা যায়; প্রত্যাহারে দর্শক দেখে না", async () => {
  const svc = seeded();
  await svc.assignEntry(author, "subjects", "physics",
    { entryRef: "entry-pub" });
  throws(() => svc.deleteTerm(admin, "subjects", "physics"),
    "TERM_IN_USE");
  throws(() => svc.deleteTerm(admin, "subjects", "science"),
    "TERM_IN_USE");
  svc.createTerm(editor, "subjects", { slug: "temp",
    nameBn: "অস্থায়ী", nameEn: "Temp" });
  assert.equal(svc.deleteTerm(admin, "subjects", "temp").deleted,
    true);
  throws(() => svc.withdrawTerm(admin, "subjects", "physics", {}),
    "REASON_REQUIRED");
  svc.withdrawTerm(admin, "subjects", "physics",
    { reason: "ভুল শ্রেণি" });
  throws(() => svc.getTerm(viewer, "subjects", "physics"),
    "NOT_FOUND");
  assert.equal(svc.getTerm(admin, "subjects", "physics").status,
    "withdrawn");
});

test("দ্বৈত জমায় একই ফল; পুরনো revision-এ সংঘর্ষ", async () => {
  const svc = seeded();
  const again = svc.createTaxonomy(admin, { key: "subjects",
    kind: "hierarchical", nameBn: "বিষয়", nameEn: "Subjects" });
  assert.equal(again.revision, svc.getTaxonomy(admin, "subjects")
    .revision);
  throws(() => svc.createTaxonomy(admin, { key: "subjects",
    kind: "flat", nameBn: "বিষয়", nameEn: "Subjects" }),
    "TAXONOMY_EXISTS");
  await svc.assignEntry(author, "subjects", "physics",
    { entryRef: "entry-pub" });
  const dup = await svc.assignEntry(author, "subjects", "physics",
    { entryRef: "entry-pub" });
  assert.equal(dup.entryCount, 1);
  const term = svc.getTerm(admin, "subjects", "physics");
  throws(() => svc.updateTerm(editor, "subjects", "physics",
    { nameEn: "Physics II", expectedRevision: term.revision + 9 }),
    "REVISION_CONFLICT");
  const updated = svc.updateTerm(editor, "subjects", "physics",
    { nameEn: "Physics II", expectedRevision: term.revision });
  assert.equal(updated.nameEn, "Physics II");
});

test("কিল-সুইচ: তৈরি/বাঁধা বন্ধ, প্রত্যাহার ও বাঁধা খোলা চলে", async () => {
  const svc = new TaxonomyService({ contentPort,
    killSwitch: { isEnabled: (k) => k !== "taxonomy" } });
  assert.equal(svc.isFrozen(), true);
  throws(() => svc.createTaxonomy(admin, { key: "subjects",
    kind: "hierarchical", nameBn: "বিষয়", nameEn: "Subjects" }),
    "MODULE_DISABLED");
  const live = seeded();
  await live.assignEntry(author, "subjects", "physics",
    { entryRef: "entry-pub" });
  live.killSwitch = { isEnabled: () => false };
  throws(() => live.createTerm(editor, "subjects", { slug: "chem",
    nameBn: "রসায়ন", nameEn: "Chemistry" }), "MODULE_DISABLED");
  await rejects(() => live.assignEntry(author, "subjects", "physics",
    { entryRef: "entry-pub-2" }), "MODULE_DISABLED");
  throws(() => live.mergeTerm(admin, "subjects", "physics",
    { targetSlug: "arts" }), "MODULE_DISABLED");
  assert.equal(live.unassignEntry(author, "subjects", "physics",
    { entryRef: "entry-pub" }).removed, true);
  assert.equal(live.withdrawTerm(admin, "subjects", "physics",
    { reason: "বন্ধ অবস্থায় প্রত্যাহার" }).status, "withdrawn");
  assert.equal(live.withdrawTaxonomy(staff, "subjects",
    { reason: "জরুরি প্রত্যাহার" }).status, "withdrawn");
});

test("সূচি: অসংযুক্ত/অমিলে unknown, মিললে indexed", async () => {
  const unbound = seeded(new TaxonomyService({ contentPort }));
  const a = await unbound.reindexTaxonomy(editor, "subjects");
  assert.equal(a.indexState, "unknown");
  assert.equal(a.indexReason, "port_unbound");
  const bound = seeded();
  const b = await bound.reindexTaxonomy(editor, "subjects");
  assert.equal(b.indexState, "indexed");
  const mismatch = seeded(new TaxonomyService({ contentPort,
    indexPort: async () => ({ indexed: true,
      taxonomyKey: "other", revision: 1, indexRef: "idx:x" }) }));
  const c = await mismatch.reindexTaxonomy(editor, "subjects");
  assert.equal(c.indexState, "unknown");
  assert.equal(c.indexReason, "port_mismatch");
});

test("পর্দা: একটিমাত্র বাংলা|EN, সৎ খালি ও অজানা লেবেল", async () => {
  const empty = taxonomyScreen(new TaxonomyService()
    .screenData(viewer), "bn");
  assert.equal(empty.state, "empty");
  assert.equal(empty.languageToggle.count, 1);
  assert.ok(empty.emptyLabel.length > 0);
  assert.ok(empty.contentPortLabel.length > 0);
  assert.equal(empty.auditChain, false);
  assert.equal(empty.live, false);
  const svc = new TaxonomyService();
  svc.createTaxonomy(admin, { key: "subjects", kind: "hierarchical",
    nameBn: "বিষয়", nameEn: "Subjects" });
  svc.createTerm(editor, "subjects", { slug: "science",
    nameBn: "বিজ্ঞান", nameEn: "Science" });
  await svc.assignEntry(author, "subjects", "science",
    { entryRef: "entry-pub" });
  const screen = taxonomyScreen(svc.screenData(editor), "en");
  assert.equal(screen.headline, "Categories and tags");
  assert.equal(screen.termCards[0].unknownEntryCount, 1);
  assert.ok(screen.termCards[0].unknownLabel.includes("Unknown"));
  assert.equal(screen.languageToggle.selected, "en");
});

test("পথ-কারখানা HTTP আকারে পুরো প্রবাহ; ভুল পদ্ধতি ও অজানা পথ", async () => {
  const svc = new TaxonomyService({ contentPort, indexPort });
  const handle = createTaxonomyRoutes(svc);
  const created = await handle({ method: "POST",
    path: "/api/platform/taxonomy/taxonomies", actor: admin,
    body: { key: "subjects", kind: "hierarchical",
      nameBn: "বিষয়", nameEn: "Subjects" } });
  assert.equal(created.status, 201);
  const term = await handle({ method: "POST",
    path: "/api/platform/taxonomy/taxonomies/subjects/terms",
    actor: editor, body: { slug: "science", nameBn: "বিজ্ঞান",
      nameEn: "Science" } });
  assert.equal(term.status, 201);
  const assigned = await handle({ method: "POST",
    path: "/api/platform/taxonomy/taxonomies/subjects/terms/science/assign",
    actor: author, body: { entryRef: "entry-pub" } });
  assert.equal(assigned.status, 201);
  assert.equal(assigned.body.state, "confirmed");
  const entriesRes = await handle({ method: "GET",
    path: "/api/platform/taxonomy/taxonomies/subjects/terms/science/entries",
    actor: viewer });
  assert.equal(entriesRes.body.entries.length, 1);
  const screen = await handle({ method: "GET",
    path: "/api/platform/taxonomy/screen", actor: viewer,
    query: { locale: "en" } });
  assert.equal(screen.body.screen.languageToggle.count, 1);
  const wrong = await handle({ method: "DELETE",
    path: "/api/platform/taxonomy/taxonomies", actor: admin });
  assert.equal(wrong.status, 405);
  const unknown = await handle({ method: "GET",
    path: "/api/other", actor: admin });
  assert.equal(unknown.status, 404);
  assert.ok(unknown.body.error.messages.bn.length > 0);
  assert.ok(unknown.body.error.messages.en.length > 0);
});

test("মাইগ্রেশন পাঠে যাচাই: ৫ টেবিল, RLS, down, তারিখ/সময় কলাম নেই", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_taxonomy.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_taxonomy.down.sql", import.meta.url), "utf8");
  assert.equal((sql.match(/CREATE TABLE/g) ?? []).length, 5);
  assert.equal((sql.match(/FORCE ROW LEVEL SECURITY/g) ?? []).length,
    5);
  assert.equal((sql.match(/CREATE POLICY/g) ?? []).length, 5);
  assert.equal((down.match(/DROP TABLE IF EXISTS/g) ?? []).length, 5);
  assert.ok(!/timestamp|timestamptz|created_at|updated_at|\bdate\b/i
    .test(sql.replace(/--.*$/gm, "")));
  assert.ok(sql.includes("parent_slug <> slug"));
  assert.ok(sql.includes("NOT applied to any live"));
});

test("পরিসংখ্যানে ০/০/০ ও auditChain false; অডিটে বিষয়বস্তুর সূত্র নেই", async () => {
  const svc = seeded();
  await svc.assignEntry(author, "subjects", "physics",
    { entryRef: "entry-pub" });
  const stats = svc.stats(staff);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  assert.equal(stats.auditChain, false);
  assert.equal(stats.confirmedAssignments, 1);
  const audit = svc.auditTrail(staff);
  assert.equal(audit.auditChain, false);
  assert.ok(!JSON.stringify(audit).includes("entry-pub"));
});

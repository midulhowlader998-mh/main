import test from "node:test";
import assert from "node:assert/strict";
import { createSearchQualityService } from "../service.js";
import { createSearchQualityRoutes } from "../routes.js";
import { searchQualityScreen } from "../screen.js";

const T = "tenant-a";
const guest = { tenantId: T, actorId: null, role: "guest" };
const member = { tenantId: T, actorId: "u1", role: "member" };
const admin = { tenantId: T, actorId: "a1", role: "tenant_admin" };
const code = async (p) => { try { await p; return null; } catch (e) { return e.code; } };
function seed(s) {
  s.indexDocument({ id: "c1", tenantId: T, ownerId: "o1", type: "course", visibility: "public",
    titleBn: "গণিত কোর্স", titleEn: "Mathematics course", bodyBn: "ভগ্নাংশ ও জ্যামিতি শেখা",
    tags: ["গণিত"], category: "study", slug: "gonit-course",
    verifiedRating: { average: 4.8, count: 120 } });
  s.indexDocument({ id: "b1", tenantId: T, ownerId: "o2", type: "book", visibility: "public",
    titleBn: "বাংলা ব্যাকরণ বই", titleEn: "Bangla grammar book", bodyBn: "সমাস ও কারক",
    tags: ["বাংলা"], category: "study", slug: "bangla-book" });
  s.indexDocument({ id: "c2", tenantId: T, ownerId: "o3", type: "course", visibility: "public",
    titleEn: "English speaking course", bodyEn: "spoken english practice", tags: ["english"],
    category: "language", slug: "english-course" });
  return s;
}

test("খালি সূচকে সৎ খালি অবস্থা, নমুনা ফলাফল নয়", () => {
  const s = createSearchQualityService();
  const r = s.search(guest, { query: "গণিত" });
  assert.equal(r.total, 0); assert.equal(r.emptyState, "no_results");
  assert.equal(searchQualityScreen(r, "bn").state, "empty");
  assert.match(searchQualityScreen(r, "en").headline, /Nothing was found/);
  assert.equal(s.search(guest, { query: "  " }).emptyState, "empty_query");
  assert.equal(s.search(guest, { query: "!!! ???" }).emptyState, "no_searchable_terms");
});

test("বাংলা প্রশ্নে শিরোনামের মিল প্রথমে, ব্যাখ্যাসহ", () => {
  const s = seed(createSearchQualityService());
  const r = s.search(guest, { query: "গণিত" });
  assert.equal(r.results[0].id, "c1");
  assert.equal(r.results[0].explanation.matches[0].kind, "exact");
  assert.ok(r.results[0].explanation.matches[0].fields.includes("title"));
  assert.equal(r.results[0].explanation.paidInfluence, 0);
  assert.equal(r.queryLanguage, "bn");
});

test("ইংরেজি ও মিশ্র প্রশ্ন একই পথে চলে", () => {
  const s = seed(createSearchQualityService());
  assert.equal(s.search(guest, { query: "english course" }).results[0].id, "c2");
  const mixed = s.search(guest, { query: "গণিত course" });
  assert.equal(mixed.queryLanguage, "mixed");
  assert.equal(mixed.results[0].id, "c1");
});

test("সমার্থক ও লিপ্যন্তর প্রশ্নে ফলাফল আসে, সংশোধন জানানো হয়", () => {
  const s = seed(createSearchQualityService());
  const syn = s.search(guest, { query: "math" });
  assert.equal(syn.results[0].id, "c1");
  assert.equal(syn.results[0].explanation.matches[0].kind, "synonym");
  const tr = s.search(guest, { query: "gonit" });
  assert.equal(tr.results[0].id, "c1");
  assert.equal(tr.results[0].explanation.matches[0].kind, "transliteration");
  assert.ok(tr.corrections.length >= 1);
});

test("বানান ভুলে সহনশীলতা ও পরামর্শ তালিকা", () => {
  const s = seed(createSearchQualityService());
  const r = s.search(guest, { query: "mathematcs" });
  assert.ok(r.results.some((x) => x.id === "c1"));
  assert.equal(r.results[0].explanation.matches[0].kind, "typo");
  const sug = s.suggest(guest, { prefix: "গণি" });
  assert.ok(sug.suggestions.some((x) => x.term.startsWith("গণি")));
  assert.deepEqual(s.suggest(guest, { prefix: "গ" }).suggestions, []);
});

test("ছাঁকনি ও facet গণনা আসল ফলাফল থেকে", () => {
  const s = seed(createSearchQualityService());
  const all = s.search(guest, { query: "course" });
  assert.ok(all.total >= 2);
  const books = s.search(guest, { query: "বই", filters: { type: "book" } });
  assert.deepEqual(books.results.map((x) => x.id), ["b1"]);
  const facet = books.facets.type.find((f) => f.value === "book");
  assert.equal(facet.count, 1);
  assert.throws(() => s.search(guest, { query: "বই", filters: { tenantId: "x" } }),
    (e) => e.code === "VALIDATION");
});

test("যাচাইকৃত মানের সংকেত নমুনা সংখ্যা ছাড়া কাজ করে না", () => {
  const s = createSearchQualityService();
  const base = { tenantId: T, type: "course", visibility: "public", titleEn: "Algebra course" };
  s.indexDocument({ ...base, id: "no-sample", ownerId: "o1", verifiedRating: { average: 5, count: 0 } });
  s.indexDocument({ ...base, id: "real-sample", ownerId: "o2", verifiedRating: { average: 4.5, count: 200 } });
  const r = s.search(guest, { query: "algebra" });
  assert.equal(r.results[0].id, "real-sample");
  assert.equal(r.results.find((x) => x.id === "no-sample").explanation.verifiedQuality, 0);
});

test("অর্থায়িত ফলাফল আলাদা চিহ্নিত ব্লকে, জৈব ক্রম বদলায় না", () => {
  const s = seed(createSearchQualityService());
  const before = s.search(guest, { query: "গণিত" }).results.map((x) => x.id);
  s.indexDocument({ id: "ad1", tenantId: T, ownerId: "adv", type: "course", visibility: "public",
    titleBn: "গণিত গণিত গণিত কোর্স", bodyBn: "গণিত",
    sponsored: { advertiserId: "adv-1", labelBn: "অর্থায়িত", labelEn: "Sponsored" } });
  const r = s.search(guest, { query: "গণিত" });
  assert.deepEqual(r.results.map((x) => x.id), before);
  assert.equal(r.sponsored.length, 1);
  assert.equal(r.sponsored[0].sponsored.labelBn, "অর্থায়িত");
  const screen = searchQualityScreen(r, "bn");
  assert.equal(screen.sponsoredBlock.label, "অর্থায়িত ফলাফল");
  assert.equal(screen.sponsoredBlock.cards[0].sponsoredLabel, "অর্থায়িত");
});

test("চিহ্ন ছাড়া অর্থায়িত বস্তু সূচকেই ঢোকে না", () => {
  const s = createSearchQualityService();
  assert.throws(() => s.indexDocument({ id: "ad", tenantId: T, ownerId: "o", type: "course",
    visibility: "public", titleEn: "Math", sponsored: { advertiserId: "a" } }),
    (e) => e.code === "SPONSOR_DISCLOSURE_REQUIRED");
  assert.throws(() => s.indexDocument({ id: "x", tenantId: T, ownerId: "o", type: "course",
    titleEn: "Math", paidBoost: 10 }), (e) => e.code === "FORBIDDEN_FIELD");
});

test("সূচক কাজ: idempotent, পুনঃচেষ্টা, মৃত কাজ সৎভাবে চিহ্নিত", () => {
  const s = createSearchQualityService();
  const job = s.enqueueIndexJob({ tenantId: T, kind: "upsert", idempotencyKey: "k1",
    payload: { id: "c9", tenantId: T, ownerId: "o", type: "course", visibility: "public", titleBn: "পদার্থ কোর্স" } });
  const dup = s.enqueueIndexJob({ tenantId: T, kind: "upsert", idempotencyKey: "k1",
    payload: { id: "other", tenantId: T, ownerId: "o", type: "course", titleBn: "অন্য" } });
  assert.equal(dup.id, job.id); assert.equal(dup.duplicate, true);
  assert.equal(s.indexState(T).lagging, true);
  assert.equal(s.processIndexJobs({ tenantId: T }).succeeded, 1);
  assert.equal(s.search(guest, { query: "পদার্থ" }).total, 1);
  s.enqueueIndexJob({ tenantId: T, kind: "upsert", idempotencyKey: "bad",
    payload: { id: "bad", tenantId: T, ownerId: "o", type: "nope", titleEn: "X" } });
  s.processIndexJobs({ tenantId: T }); s.processIndexJobs({ tenantId: T });
  const third = s.processIndexJobs({ tenantId: T });
  assert.equal(third.dead, 1);
  assert.equal(s.indexState(T).state, "attention");
});

test("মুছে যাওয়া বস্তু ফেরে না; পুরোনো সংস্করণ উপেক্ষিত", () => {
  const s = seed(createSearchQualityService());
  s.removeDocument({ tenantId: T, id: "c1", version: 5 });
  assert.equal(s.search(guest, { query: "গণিত" }).total, 0);
  const stale = s.indexDocument({ id: "c1", tenantId: T, ownerId: "o1", type: "course",
    visibility: "public", titleBn: "গণিত কোর্স", version: 3 });
  assert.equal(stale.status, "stale_ignored");
  assert.equal(s.search(guest, { query: "গণিত" }).total, 0);
  s.indexDocument({ id: "c1", tenantId: T, ownerId: "o1", type: "course",
    visibility: "public", titleBn: "গণিত কোর্স", version: 6 });
  assert.equal(s.search(guest, { query: "গণিত" }).total, 1);
});

test("খসড়া ও সংরক্ষিত বস্তু ফলাফল, facet ও পরামর্শে আসে না", () => {
  const s = createSearchQualityService();
  s.indexDocument({ id: "d1", tenantId: T, ownerId: "u1", type: "course", visibility: "public",
    status: "draft", titleBn: "গোপনখসড়া কোর্স" });
  s.indexDocument({ id: "d2", tenantId: T, ownerId: "u1", type: "course", visibility: "public",
    status: "archived", titleBn: "গোপনখসড়া বই" });
  const r = s.search(member, { query: "গোপনখসড়া" });
  assert.equal(r.total, 0); assert.deepEqual(r.facets.type, []);
  assert.deepEqual(s.suggest(member, { prefix: "গোপন" }).suggestions, []);
});

test("ফলাফলহীন প্রশ্নের লগে কাঁচা প্রশ্ন বা ব্যক্তিগত তথ্য থাকে না", () => {
  const s = seed(createSearchQualityService());
  s.search(member, { query: "জ্যোতির্বিজ্ঞান" });
  s.search(member, { query: "জ্যোতির্বিজ্ঞান" });
  s.search(member, { query: "someone@example.com গণিতxyz" });
  const zero = s.listZeroResults(admin);
  const row = zero.rows.find((r) => !r.redacted);
  assert.equal(row.count, 2);
  assert.ok(row.tokens.length >= 1);
  const redacted = zero.rows.find((r) => r.redacted);
  assert.equal(redacted.count, 1); assert.deepEqual(redacted.tokens, []);
  assert.equal(JSON.stringify(zero).includes("example.com"), false);
  assert.equal(JSON.stringify(s.listEvents(admin)).includes("জ্যোতির্বিজ্ঞান"), false);
});

test("সমার্থক শব্দ tenant admin যোগ করেন, অন্য tenant পায় না", () => {
  const s = seed(createSearchQualityService());
  const syn = s.addSynonym(admin, { kind: "synonym", terms: ["অঙ্ক", "গণিত"] });
  assert.equal(s.search(guest, { query: "অঙ্ক" }).results[0].id, "c1");
  const other = { tenantId: "tenant-b", actorId: null, role: "guest" };
  assert.equal(s.search(other, { query: "অঙ্ক" }).total, 0);
  assert.throws(() => s.addSynonym(member, { terms: ["ক", "খ"] }), (e) => e.code === "FORBIDDEN");
  s.removeSynonym(admin, { id: syn.id });
  assert.equal(s.search(guest, { query: "অঙ্ক" }).total, 0);
});

test("পুনঃসূচক: উৎস না থাকলে সৎ ব্যর্থতা, থাকলে পুরো বদল", async () => {
  const noSource = createSearchQualityService();
  assert.equal(await code(noSource.reindex(admin, { tenantId: T })), "NOT_CONNECTED");
  const s = seed(createSearchQualityService({ sourcePort: {
    fetchDocuments: async () => [{ id: "n1", tenantId: T, ownerId: "o", type: "book",
      visibility: "public", titleBn: "নতুন বই" }],
  } }));
  const r = await s.reindex(admin, { tenantId: T, idempotencyKey: "r1" });
  assert.equal(r.indexed, 1);
  assert.equal(s.search(guest, { query: "গণিত" }).total, 0);
  assert.equal(s.search(guest, { query: "নতুন" }).total, 1);
  const dup = await s.reindex(admin, { tenantId: T, idempotencyKey: "r1" });
  assert.equal(dup.duplicate, true);
});

test("স্বর্ণ-সমষ্টি মূল্যায়ন আসল চালানো থেকে গোনা হয়", () => {
  const s = seed(createSearchQualityService());
  const r = s.evaluate(admin, { cases: [
    { query: "গণিত", expectedTopId: "c1" },
    { query: "english", expectedTopId: "c2", mustExclude: ["b1"] },
    { query: "জ্যোতির্বিজ্ঞান" },
    { query: "বাংলা", expectedTopId: "nope" },
  ] });
  assert.equal(r.cases, 4); assert.equal(r.passed, 3); assert.equal(r.failed, 1);
  assert.equal(r.zeroResultCases, 1);
  assert.ok(r.meanReciprocalRank > 0 && r.meanReciprocalRank < 1);
  assert.throws(() => s.evaluate(member, { cases: [{ query: "x" }] }), (e) => e.code === "FORBIDDEN");
});

test("একই শিরোনামের বহু বস্তু: সব আসে, ক্রম স্থির", () => {
  const s = createSearchQualityService();
  for (const id of ["a2", "a1", "a3"])
    s.indexDocument({ id, tenantId: T, ownerId: "o", type: "course", visibility: "public",
      titleBn: "একই কোর্স" });
  const first = s.search(guest, { query: "একই" }).results.map((x) => x.id);
  const second = s.search(guest, { query: "একই" }).results.map((x) => x.id);
  assert.equal(first.length, 3); assert.deepEqual(first, second);
});

test("কীওয়ার্ড ঠাসা বস্তু শাস্তি পায় ও ব্যাখ্যায় দেখায়", () => {
  const s = createSearchQualityService();
  s.indexDocument({ id: "stuffed", tenantId: T, ownerId: "o", type: "course", visibility: "public",
    titleEn: "Algebra", bodyEn: Array(40).fill("algebra").join(" ") });
  const r = s.search(guest, { query: "algebra" });
  assert.equal(r.results[0].explanation.keywordStuffingPenalty, true);
});

test("পর্দা: একটিমাত্র ভাষা নিয়ন্ত্রণ, মোবাইল কার্ড, দুই ভাষা", () => {
  const s = seed(createSearchQualityService());
  const bn = searchQualityScreen(s.search(guest, { query: "গণিত" }), "bn");
  const en = searchQualityScreen(s.search(guest, { query: "গণিত" }), "en");
  assert.equal(bn.languageToggle.count, 1);
  assert.equal(bn.layout, "mobile_first_cards");
  assert.ok(bn.minTouchTargetPx >= 44);
  assert.equal(bn.cards[0].title, "গণিত কোর্স");
  assert.equal(en.cards[0].title, "Mathematics course");
  assert.ok(bn.typeFilters.find((f) => f.type === "course").count >= 1);
});

test("route: session-এর tenant জেতে, body-র ছদ্ম মান নয়", async () => {
  const s = seed(createSearchQualityService());
  const handle = createSearchQualityRoutes(s);
  const r = await handle({ method: "GET", path: "/api/search-quality/search",
    actor: guest, query: { q: "গণিত", tenantId: "tenant-b", actorId: "o1" } });
  assert.equal(r.status, 200); assert.equal(r.body.results[0].id, "c1");
  const forbidden = await handle({ method: "GET", path: "/api/admin/search-quality/zero-results",
    actor: member });
  assert.equal(forbidden.status, 403);
  assert.ok(forbidden.body.error.messages.bn.length > 0);
  assert.ok(forbidden.body.error.messages.en.length > 0);
  const missing = await handle({ method: "GET", path: "/api/nope", actor: guest });
  assert.equal(missing.status, 404);
});

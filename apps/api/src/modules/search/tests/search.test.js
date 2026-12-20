import { test } from "node:test";
import assert from "node:assert/strict";
import { SearchService, SearchError, tokenize, normalizeText, detectLanguage,
  editDistance, canView } from "../index.js";

const NOW = Date.parse("2026-12-20T00:00:00Z");
const svc = (opts = {}) => new SearchService({ now: () => NOW, ...opts });
const doc = (over = {}) => ({ id: "d1", type: "course", title: "Bangla Grammar Basics",
  body: "Learn Bangla grammar step by step", ownerId: "u1", visibility: "public",
  publishedAt: "2026-12-01T00:00:00Z", ...over });
const ids = (r) => r.results.map((x) => x.id);

test("normalization: Bangla digits, diacritics, ZWJ, case", () => {
  assert.equal(normalizeText("CAFÉ ১২৩"), "cafe 123");
  assert.deepEqual(tokenize("র‍্যাব"), tokenize("র্যাব"));
  assert.equal(detectLanguage("বাংলা"), "bn");
  assert.equal(detectLanguage("hello"), "en");
  assert.equal(detectLanguage("বাংলা hello"), "mixed");
});

test("tokenization: Bangla suffix stemming, English stemming, stopwords", () => {
  assert.deepEqual(tokenize("বইগুলো শিক্ষার্থীদের জন্য"), ["বই", "শিক্ষার্থী"]);
  assert.deepEqual(tokenize("Learning courses for the students"), ["learn", "cours", "student"]);
  assert.deepEqual(tokenize("বাংলা-শেখা! (সহজ)"), ["বাংলা", "শেখা", "সহজ"]);
});

test("index + search: title beats body, phrase boost, mode all/any", () => {
  const s = svc();
  s.indexMany([
    doc({ id: "title-hit" }),
    doc({ id: "body-hit", title: "Something Else", body: "bangla grammar " + "filler ".repeat(30) }),
    doc({ id: "partial", title: "Bangla Only", body: "nothing" }),
  ]);
  assert.equal(ids(s.search("bangla grammar"))[0], "title-hit");
  assert.deepEqual(ids(s.search("bangla grammar")).sort(), ["body-hit", "title-hit"]);
  assert.ok(ids(s.search("bangla grammar", { mode: "any" })).includes("partial"));
  assert.equal(s.search("the and of").total, 0); // stopword-only is not browse-all
  assert.equal(s.search("").total, 3); // browse mode
});

test("Bangla search end to end, incl. digit folding", () => {
  const s = svc();
  s.indexDocument(doc({ id: "bn", title: "বাংলা ব্যাকরণ বই", body: "শিক্ষার্থীদের জন্য সহজ ব্যাকরণ, দাম ৫০০ টাকা" }));
  assert.deepEqual(ids(s.search("ব্যাকরণ")), ["bn"]);
  assert.deepEqual(ids(s.search("শিক্ষার্থী")), ["bn"]); // stemmed match
  assert.deepEqual(ids(s.search("500")), ["bn"]);
  assert.equal(s.search("ব্যাকরণ").results[0].language, "bn");
});

test("privacy: private/shared/tenant/draft never leak to others", () => {
  const s = svc();
  s.indexMany([
    doc({ id: "pub", title: "Secretword Public" }),
    doc({ id: "priv", title: "Secretword Private", visibility: "private", ownerId: "u1" }),
    doc({ id: "shr", title: "Secretword Shared", visibility: "shared", ownerId: "u1", sharedWith: ["u2"] }),
    doc({ id: "ten", title: "Secretword Tenant", visibility: "tenant", ownerId: "u9", tenantId: "t1" }),
    doc({ id: "drf", title: "Secretword Draft", status: "draft", ownerId: "u1" }),
    doc({ id: "arc", title: "Secretword Archived", status: "archived", ownerId: "u1" }),
  ]);
  assert.deepEqual(ids(s.search("secretword")), ["pub"]); // anonymous
  assert.deepEqual(ids(s.search("secretword", { viewer: { userId: "u3", tenantId: "t2" } })), ["pub"]);
  assert.deepEqual(ids(s.search("secretword", { viewer: { userId: "u2" } })).sort(), ["pub", "shr"]);
  assert.deepEqual(ids(s.search("secretword", { viewer: { userId: "u3", tenantId: "t1" } })).sort(), ["pub", "ten"]);
  assert.deepEqual(ids(s.search("secretword", { viewer: { userId: "u1" } })).sort(),
    ["arc", "drf", "priv", "pub", "shr"]); // owner sees own draft/archived/private
  // totals + facets must not count hidden docs either
  const anon = s.search("secretword", { facets: ["type"] });
  assert.equal(anon.total, 1);
  assert.deepEqual(anon.facets.type, [{ value: "course", count: 1 }]);
});

test("privacy: suggest and typo correction reveal no private-only terms", () => {
  const s = svc();
  s.indexDocument(doc({ id: "priv", title: "Zebraquantum Diary", visibility: "private" }));
  s.indexDocument(doc({ id: "pub", title: "Zebra Facts" }));
  assert.deepEqual(s.suggest("zebr"), [{ term: "zebra", count: 1 }]);
  assert.deepEqual(s.suggest("zebraq"), []);
  const r = s.search("zebraquantun"); // typo of a private-only term
  assert.equal(r.total, 0);
  assert.deepEqual(r.corrections, []);
  assert.equal(s.search("zebraquantun", { viewer: { userId: "u1" } }).total, 1);
});

test("canView fails closed on unknown visibility", () => {
  assert.equal(canView({ status: "published", visibility: "weird", ownerId: "u1", sharedWith: [] },
    { userId: "u2" }), false);
});

test("typo tolerance: distance 1-2, prefix, short terms not corrected", () => {
  const s = svc();
  s.indexDocument(doc({ id: "p", title: "Programming in Python", body: "code" }));
  assert.equal(editDistance("pythn", "python", 2), 1);
  assert.equal(editDistance("abc", "xyz", 2), 3); // early exit reports > maxDist
  const r = s.search("programing"); // stems to "program", typo-matches indexed "programm"
  assert.deepEqual(ids(r), ["p"]);
  assert.deepEqual(ids(s.search("prog")), ["p"]); // prefix
  assert.equal(s.search("pythn").total, 1); // 1 deletion
  assert.equal(s.search("zz").total, 0);
  assert.ok(s.search("pythn").corrections.length >= 1);
});

test("ranking: recency and reputation break relevance ties; weights validated", () => {
  const s = svc();
  const base = { title: "Identical Title", body: "identical body" };
  s.indexMany([
    doc({ id: "old-low", ...base, publishedAt: "2024-01-01T00:00:00Z", reputation: 0.1 }),
    doc({ id: "new-high", ...base, publishedAt: "2026-12-19T00:00:00Z", reputation: 0.9 }),
  ]);
  const r = s.search("identical");
  assert.equal(ids(r)[0], "new-high");
  assert.ok(r.results[0].scoreBreakdown.recency > r.results[1].scoreBreakdown.recency);
  assert.equal(r.results[0].scoreBreakdown.reputation, 0.9);
  assert.throws(() => svc({ weights: { relevance: -1 } }), RangeError);
  assert.throws(() => svc({ weights: { relevance: 0, recency: 0, reputation: 0 } }), RangeError);
});

test("filters and facets, unknown filter rejected", () => {
  const s = svc();
  s.indexMany([
    doc({ id: "a", category: "language", level: "beginner", tags: ["bangla", "free"], priceMinor: 0 }),
    doc({ id: "b", category: "language", level: "advanced", tags: ["bangla"], priceMinor: 50000 }),
    doc({ id: "c", type: "book", category: "math", tags: ["math"], priceMinor: 20000 }),
  ]);
  assert.deepEqual(ids(s.search("bangla", { filters: { level: "beginner" } })), ["a"]);
  assert.deepEqual(ids(s.search("", { filters: { maxPriceMinor: 20000 } })).sort(), ["a", "c"]);
  assert.deepEqual(ids(s.search("", { filters: { tags: ["bangla", "free"] } })), ["a"]);
  const r = s.search("", { facets: ["type", "category", "tags"] });
  assert.deepEqual(r.facets.type, [{ value: "course", count: 2 }, { value: "book", count: 1 }]);
  assert.ok(r.facets.tags.some((f) => f.value === "bangla" && f.count === 2));
  assert.throws(() => s.search("", { filters: { ownerId: "u1" } }),
    (e) => e instanceof SearchError && e.code === "INVALID_FILTER");
  assert.throws(() => s.search("", { facets: ["ownerId"] }), /unknown facet/);
});

test("pagination is capped and stable", () => {
  const s = svc();
  for (let i = 0; i < 30; i++) s.indexDocument(doc({ id: `d${String(i).padStart(2, "0")}` }));
  const page = s.search("bangla", { limit: 500, offset: 25 });
  assert.equal(page.limit, 100);
  assert.equal(page.total, 30);
  assert.equal(page.results.length, 5);
});

test("update reindexes, remove cleans postings, invalid doc rejected atomically", () => {
  const s = svc();
  s.indexDocument(doc({ id: "x", title: "Alpha Topic" }));
  s.indexDocument(doc({ id: "x", title: "Beta Topic" }));
  assert.equal(s.search("alpha").total, 0);
  assert.equal(s.search("beta").total, 1);
  assert.throws(() => s.indexDocument(doc({ id: "x", title: "" })),
    (e) => e.code === "INVALID_DOCUMENT");
  assert.equal(s.search("beta").total, 1); // old version intact after failed update
  assert.equal(s.removeDocument("x"), true);
  assert.equal(s.removeDocument("x"), false);
  assert.equal(s.search("beta").total, 0);
  assert.equal(s.stats().documents, 0);
});

test("document validation: defaults are private, reputation/price checked", () => {
  const s = svc();
  const { visibility, ...noVis } = doc({ id: "v" });
  s.indexDocument(noVis);
  assert.equal(s.search("bangla").total, 0); // default private, anonymous sees nothing
  assert.equal(s.search("bangla", { viewer: { userId: "u1" } }).total, 1);
  assert.throws(() => s.indexDocument(doc({ reputation: 2 })), /reputation/);
  assert.throws(() => s.indexDocument(doc({ priceMinor: 10.5 })), /priceMinor/);
  assert.throws(() => s.indexDocument(doc({ visibility: "tenant" })), /tenantId/);
  assert.throws(() => s.indexDocument(doc({ publishedAt: "not-a-date" })), /publishedAt/);
});

test("kill switch: global and per-tenant, removal still works while killed", () => {
  const s = svc();
  s.indexDocument(doc({ id: "k" }));
  s.setKillSwitch(true);
  assert.equal(s.isEnabled(), false);
  assert.throws(() => s.search("bangla"), (e) => e.code === "SEARCH_DISABLED");
  assert.throws(() => s.suggest("ban"), (e) => e.code === "SEARCH_DISABLED");
  assert.throws(() => s.indexDocument(doc({ id: "k2" })), (e) => e.code === "SEARCH_DISABLED");
  assert.equal(s.removeDocument("k"), true); // privacy deletion never blocked
  s.setKillSwitch(false);
  assert.equal(s.search("bangla").total, 0);

  const t = svc();
  t.indexDocument(doc({ id: "t1doc", tenantId: "t1" }));
  t.setKillSwitch(true, { tenantId: "t1" });
  assert.throws(() => t.search("bangla", { viewer: { userId: "u1", tenantId: "t1" } }),
    (e) => e.code === "SEARCH_DISABLED");
  assert.equal(t.search("bangla", { viewer: { userId: "u1", tenantId: "t2" } }).total, 1);
  assert.throws(() => t.indexDocument(doc({ id: "x", tenantId: "t1" })),
    (e) => e.code === "SEARCH_DISABLED");
});

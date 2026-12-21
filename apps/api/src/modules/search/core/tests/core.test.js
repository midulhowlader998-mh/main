import { test } from "node:test";
import assert from "node:assert/strict";
import { SearchCoreService, createSearchCoreRoutes, screenForSearch }
  from "../index.js";

const NOW = Date.parse("2026-12-21T00:00:00Z");
const member = { accountId: "u-member", tenantId: "t1", role: "member" };
const otherTenant = { accountId: "u-other", tenantId: "t2", role: "member" };
const owner = { accountId: "u-owner", tenantId: "t1", role: "tenant_owner" };
const admin = { accountId: "u-admin", tenantId: null, role: "platform_admin" };
const svc = (opts = {}) => new SearchCoreService({ now: () => NOW, ...opts });
const doc = (over = {}) => ({ id: "d1", type: "course",
  title: "Bangla Grammar Course", body: "Learn Bangla grammar step by step",
  ownerId: "u-owner", tenantId: "t1", visibility: "public",
  publishedAt: "2026-12-01T00:00:00Z", version: 1, ...over });
const ids = (r) => r.results.map((x) => x.id);
const seeded = (opts, docs = [doc()]) => {
  const s = svc(opts);
  for (const d of docs) s.enqueueIndex(d);
  s.processQueue({ limit: 10000 });
  return s;
};

// ---- 137: main flow ------------------------------------------------------
test("137 flow: content change queues, process indexes, search finds sorted", () => {
  const s = svc();
  const queued = s.enqueueIndex(doc());
  assert.equal(queued.immediate, false);
  assert.equal(s.search(member, { q: "grammar" }).total, 0); // not yet indexed
  assert.deepEqual(s.processQueue(), { processed: 1, failed: 0, deadLettered: 0, pendingJobs: 0 });
  const found = s.search(member, { q: "grammar", type: "course" });
  assert.deepEqual(ids(found), ["d1"]);
  assert.equal(found.indexState.lagging, false);
});

test("137 type + tenant filter: only the asked type inside permission", () => {
  const s = seeded({}, [
    doc({ id: "c1" }),
    doc({ id: "p1", type: "person", title: "Grammar Teacher Rahman" }),
    doc({ id: "n1", type: "document", title: "Grammar Notes" }),
    doc({ id: "t9", title: "Grammar Tenant Secret", visibility: "tenant", tenantId: "t2" }),
  ]);
  assert.deepEqual(ids(s.search(member, { q: "grammar", type: "person" })), ["p1"]);
  assert.equal(s.search(member, { q: "grammar" }).total, 3); // t2 tenant doc absent
  assert.equal(s.search(otherTenant, { q: "grammar" }).total, 4);
});

test("137 queue dedupes by document: latest version wins", () => {
  const s = svc();
  s.enqueueIndex(doc({ title: "Alpha Course", version: 1 }));
  const again = s.enqueueIndex(doc({ title: "Beta Course", version: 2 }));
  assert.equal(again.pendingJobs, 1);
  s.processQueue();
  assert.equal(s.search(member, { q: "beta" }).total, 1);
  assert.equal(s.search(member, { q: "alpha" }).total, 0);
});

test("137 invalid queued document dead-letters with error code, queue drains", () => {
  const s = svc();
  s.enqueueIndex(doc({ visibility: "tenant", tenantId: null })); // invalid at index time
  s.processQueue(); s.processQueue();
  const third = s.processQueue();
  assert.equal(third.deadLettered, 1);
  assert.equal(third.pendingJobs, 0);
  assert.equal(s.indexState(admin).lastErrorCode, "INVALID_DOCUMENT");
});

test("137 reindex without a source is honest 503, index untouched", async () => {
  const s = seeded();
  await assert.rejects(() => s.reindex(admin),
    (e) => e.code === "REINDEX_SOURCE_NOT_CONFIGURED" && e.statusCode === 503);
  assert.equal(s.search(member, { q: "grammar" }).total, 1);
  assert.equal(s.indexState(admin).lastReindexAt, null);
});

test("137 reindex from source swaps atomically and counts excluded types", async () => {
  const sourcePort = { listDocuments: async () => [
    doc({ id: "new1", title: "Science Course", body: "Physics and chemistry" }),
    doc({ id: "feed1", type: "social_post", title: "Science Post" }),
    doc({ id: "msg1", type: "private_message", title: "Science Message" }),
  ] };
  const s = seeded({ sourcePort });
  const out = await s.reindex(admin);
  assert.equal(out.indexed, 1);
  assert.equal(out.skippedExcludedType, 2);
  assert.deepEqual(ids(s.search(member, { q: "science" })), ["new1"]);
  assert.equal(s.search(member, { q: "grammar" }).total, 0); // old index replaced
});

test("137 tenant-scoped reindex preserves other tenants, rejects foreign docs", async () => {
  const docs = [doc({ id: "a1", tenantId: "t1" }),
    doc({ id: "b1", tenantId: "t2", title: "History Course", body: "Ancient empires" })];
  const bad = seeded({ sourcePort: { listDocuments: async () =>
    [doc({ id: "x1", tenantId: "t2" })] } }, docs);
  await assert.rejects(() => bad.reindex(admin, { tenantId: "t1" }),
    (e) => e.code === "REINDEX_SOURCE_INVALID");
  assert.equal(bad.search(member, { q: "grammar" }).total, 1); // untouched

  const good = seeded({ sourcePort: { listDocuments: async () =>
    [doc({ id: "a2", tenantId: "t1", title: "Geography Course", body: "Rivers and maps" })] } }, docs);
  await good.reindex(admin, { tenantId: "t1" });
  assert.deepEqual(ids(good.search(member, { q: "geography" })), ["a2"]);
  assert.deepEqual(ids(good.search(otherTenant, { q: "history" })), ["b1"]);
});

// ---- 138: screen + API -----------------------------------------------------
test("138 route search returns results, facets and bn screen; en on request", async () => {
  const handle = createSearchCoreRoutes(seeded());
  const bn = await handle({ method: "GET", path: "/api/search",
    actor: member, query: { q: "grammar", type: "course" } });
  assert.equal(bn.status, 200);
  assert.equal(bn.body.total, 1);
  assert.equal(bn.body.screen.state, "results");
  assert.equal(bn.body.screen.labels.bn, "ফলাফল");
  assert.equal(bn.body.screen.typeFilters.find((f) => f.type === "course").count, 1);
  assert.equal(bn.body.screen.typeFilters.find((f) => f.type === "course").selected, true);
  assert.equal(bn.body.screen.minTouchTargetPx, 44);
  const en = await handle({ method: "GET", path: "/api/search",
    actor: member, query: { q: "grammar", locale: "en" } });
  assert.equal(en.body.screen.label, "Results");
  assert.equal(en.body.screen.searchBox.label, "Search");
});

test("138 empty result is honest empty state with visible-only suggestions", async () => {
  const s = seeded({}, [doc(),
    doc({ id: "priv", title: "Zebraunicorn Private", visibility: "private" })]);
  const handle = createSearchCoreRoutes(s);
  const out = await handle({ method: "GET", path: "/api/search",
    actor: member, query: { q: "zebraunicor" } });
  assert.equal(out.body.screen.state, "empty");
  assert.equal(out.body.screen.labels.en, "No results found");
  assert.ok(!JSON.stringify(out.body).includes("Zebraunicorn"));
  assert.ok(!JSON.stringify(out.body).includes("zebraunicorn"));
});

test("138 empty query shows empty-query state, never browse-all titles", () => {
  const s = seeded();
  const out = s.search(member, { q: "  " });
  assert.equal(out.total, 0);
  assert.equal(screenForSearch(out).state, "empty_query");
});

test("138 result shape carries no body, tenantId or owner internals", () => {
  const [r] = seeded().search(member, { q: "grammar" }).results;
  assert.deepEqual(Object.keys(r).sort(),
    ["category", "id", "language", "publishedAt", "score", "tags", "title", "type"]);
});

test("138 unknown path 404, wrong method 405, no actor 401", async () => {
  const handle = createSearchCoreRoutes(seeded());
  assert.equal((await handle({ method: "GET", path: "/api/nope", actor: member })).status, 404);
  assert.equal((await handle({ method: "POST", path: "/api/search", actor: member })).status, 405);
  assert.equal((await handle({ method: "GET", path: "/api/search", query: { q: "x" } })).status, 401);
});

// ---- 139: edge cases -------------------------------------------------------
test("139 Bangla query finds English content and English finds Bangla (alias bridge)", () => {
  const s = seeded({}, [
    doc({ id: "en1", title: "Mathematics Course", body: "Algebra and geometry" }),
    doc({ id: "bn1", title: "বাংলা ব্যাকরণ বই", body: "সহজ পাঠ" }),
  ]);
  assert.deepEqual(ids(s.search(member, { q: "গণিত" })), ["en1"]);
  assert.deepEqual(ids(s.search(member, { q: "কোর্স" })), ["en1"]);
  assert.deepEqual(ids(s.search(member, { q: "grammar" })), ["bn1"]);
  assert.deepEqual(ids(s.search(member, { q: "book" })), ["bn1"]);
});

test("139 very long / many-term / special-character queries fail safely", () => {
  const s = seeded();
  assert.throws(() => s.search(member, { q: "a".repeat(201) }),
    (e) => e.code === "QUERY_TOO_LONG");
  assert.throws(() => s.search(member,
    { q: "one two three four five six seven eight nine ten eleven twelve thirteen" }),
    (e) => e.code === "QUERY_TOO_MANY_TERMS");
  assert.equal(s.search(member, { q: "'; DROP TABLE search_documents; --" }).total, 0);
  assert.equal(s.search(member, { q: "!!! *** ???" }).total, 0); // not browse-all
  assert.equal(s.search(member, { q: "grammar" }).total, 1); // index unharmed
});

test("139 deleted document disappears immediately, stale upsert cannot resurrect", () => {
  const s = seeded();
  const removed = s.enqueueRemove("d1", 5);
  assert.equal(removed.removed, true);
  assert.equal(s.search(member, { q: "grammar" }).total, 0);
  assert.equal(s.enqueueIndex(doc({ version: 3 })).accepted, false);
  s.processQueue();
  assert.equal(s.search(member, { q: "grammar" }).total, 0);
  assert.equal(s.enqueueIndex(doc({ version: 6 })).accepted, true);
  s.processQueue();
  assert.equal(s.search(member, { q: "grammar" }).total, 1);
});

test("139 privatising a public document applies immediately, queue or not", () => {
  const s = seeded();
  s.enqueueIndex(doc({ visibility: "private", version: 2 }));
  assert.equal(s.search(member, { q: "grammar" }).total, 0);
  assert.deepEqual(ids(s.search(owner, { q: "grammar" })), ["d1"]); // owner still finds own
});

test("139 thousands of results paginate with exact total and capped page size", () => {
  const docs = Array.from({ length: 1200 }, (_, i) =>
    doc({ id: `bulk-${i}`, title: `Common Topic ${i}` }));
  const s = seeded({}, docs);
  const page1 = s.search(member, { q: "common", page: 1, pageSize: 500 });
  assert.equal(page1.total, 1200);
  assert.equal(page1.pageSize, 50);
  assert.equal(page1.results.length, 50);
  const last = s.search(member, { q: "common", page: 24, pageSize: 50 });
  assert.equal(last.results.length, 50);
  const beyond = s.search(member, { q: "common", page: 25, pageSize: 50 });
  assert.equal(beyond.total, 1200);
  assert.equal(beyond.results.length, 0);
  assert.throws(() => s.search(member, { q: "common", page: 0 }),
    (e) => e.code === "INVALID_PAGE");
});

test("139 lagging index is disclosed on results and empty state alike", () => {
  const s = seeded();
  s.enqueueIndex(doc({ id: "d2", title: "Newtopic Course", version: 1 }));
  const staleEmpty = s.search(member, { q: "newtopic" });
  assert.equal(staleEmpty.total, 0);
  assert.equal(staleEmpty.indexState.lagging, true);
  assert.equal(screenForSearch(staleEmpty).state, "stale_empty");
  assert.ok(screenForSearch(staleEmpty).laggingNotice.labels.en.includes("incomplete"));
  const staleHit = s.search(member, { q: "grammar" });
  assert.equal(screenForSearch(staleHit).state, "stale_results");
  // Member sees the flag only; counts/times are admin state.
  assert.deepEqual(Object.keys(staleHit.indexState).sort(), ["lagging", "stale"]);
  assert.equal(s.indexState(admin).pendingJobs, 1);
  s.processQueue();
  assert.equal(s.search(member, { q: "newtopic" }).total, 1);
});

// ---- 140: security -----------------------------------------------------------
test("140 other tenant's content is unknowable: results, total and facets", async () => {
  const s = seeded({}, [doc({ id: "secret", title: "Uniquesecret Plan",
    visibility: "tenant", tenantId: "t2" })]);
  const handle = createSearchCoreRoutes(s);
  // Spoofed tenant identity in the query is ignored by construction.
  const out = await handle({ method: "GET", path: "/api/search", actor: member,
    query: { q: "uniquesecret", tenantId: "t2", userId: "u-owner" } });
  assert.equal(out.body.total, 0);
  assert.deepEqual(out.body.facets.type, []);
  assert.ok(!JSON.stringify(out.body).includes("Uniquesecret"));
  assert.equal(s.search(otherTenant, { q: "uniquesecret" }).total, 1);
});

test("140 private title leaks through nothing: facet, suggestion, correction", () => {
  const s = seeded({}, [doc(),
    doc({ id: "priv", title: "Grammar Zebraunicorn", visibility: "private" })]);
  const found = s.search(member, { q: "grammar" });
  assert.equal(found.total, 1);
  assert.equal(found.facets.type.find((f) => f.value === "course").count, 1);
  const miss = s.search(member, { q: "zebraunicor" });
  assert.equal(miss.total, 0);
  assert.ok(!JSON.stringify(miss).toLowerCase().includes("zebraunicorn"));
  // Admin has no bypass into private documents either.
  assert.equal(s.search(admin, { q: "zebraunicorn" }).total, 0);
});

test("140 excluded types rejected at indexing and at query, both directions", async () => {
  const s = seeded();
  for (const type of ["social_post", "feed", "private_message", "message"])
    assert.throws(() => s.enqueueIndex(doc({ id: `x-${type}`, type })),
      (e) => e.code === "TYPE_NOT_ALLOWED");
  assert.throws(() => s.search(member, { q: "grammar", type: "private_message" }),
    (e) => e.code === "TYPE_NOT_ALLOWED");
  const handle = createSearchCoreRoutes(s);
  const out = await handle({ method: "GET", path: "/api/search", actor: member,
    query: { q: "grammar", type: "social_post" } });
  assert.equal(out.status, 400);
});

test("140 role boundaries: unknown role cannot search, member cannot reindex", async () => {
  const s = seeded({ sourcePort: { listDocuments: async () => [] } });
  assert.throws(() => s.search({ accountId: "u9", tenantId: "t1", role: "guest" },
    { q: "grammar" }), (e) => e.code === "FORBIDDEN");
  await assert.rejects(() => s.reindex(member), (e) => e.code === "FORBIDDEN");
  await assert.rejects(() => s.reindex(owner), (e) => e.code === "FORBIDDEN");
  const handle = createSearchCoreRoutes(s);
  const out = await handle({ method: "POST", path: "/api/admin/search/reindex",
    actor: member, body: { role: "platform_admin" } }); // body role ignored
  assert.equal(out.status, 403);
});

test("140 repeated searching is rate limited per actor with retry hint", () => {
  const s = seeded({ searchPerMinute: 3 });
  s.search(member, { q: "grammar" });
  s.search(member, { q: "grammar" });
  s.search(member, { q: "grammar" });
  assert.throws(() => s.search(member, { q: "grammar" }),
    (e) => e.code === "RATE_LIMITED" && e.statusCode === 429 && e.details.retryAfterSec >= 1);
  assert.equal(s.search(otherTenant, { q: "grammar" }).total, 1); // per actor
});

test("140 reindex with invalid source leaves live index fully intact", async () => {
  const sourcePort = { listDocuments: async () => [
    doc({ id: "good", title: "Replacement Course" }),
    doc({ id: "bad", visibility: "everyone" }),
  ] };
  const s = seeded({ sourcePort });
  await assert.rejects(() => s.reindex(admin),
    (e) => e.code === "REINDEX_SOURCE_INVALID");
  assert.deepEqual(ids(s.search(member, { q: "grammar" })), ["d1"]);
  assert.equal(s.search(member, { q: "replacement" }).total, 0);
});

test("140 turning a searchable doc into an excluded type removes the old copy", () => {
  const s = seeded();
  assert.throws(() => s.enqueueIndex(doc({ type: "private_message", version: 2 })),
    (e) => e.code === "TYPE_NOT_ALLOWED");
  assert.equal(s.search(member, { q: "grammar" }).total, 0);
});

test("140 invalid privatisation fails closed: old public copy does not survive", () => {
  const s = seeded();
  assert.throws(() => s.enqueueIndex(doc({ visibility: "private",
    title: "x".repeat(501), version: 2 })));
  assert.equal(s.search(member, { q: "grammar" }).total, 0);
  assert.equal(s.search(owner, { q: "grammar" }).total, 0);
});

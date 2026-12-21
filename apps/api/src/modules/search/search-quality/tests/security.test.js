import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createSearchQualityService } from "../service.js";
import { createSearchQualityRoutes } from "../routes.js";
import { searchQualityScreen, escapeHtml } from "../screen.js";

const T = "tenant-a", B = "tenant-b";
const guestA = { tenantId: T, actorId: null, role: "guest" };
const memberA = { tenantId: T, actorId: "u1", role: "member" };
const adminA = { tenantId: T, actorId: "a1", role: "tenant_admin" };
const guestB = { tenantId: B, actorId: null, role: "guest" };
const memberB = { tenantId: B, actorId: "u9", role: "member" };
const adminB = { tenantId: B, actorId: "a9", role: "tenant_admin" };
const platform = { tenantId: null, actorId: "root", role: "platform_admin" };

function seed(s) {
  s.indexDocument({ id: "pub", tenantId: T, ownerId: "o1", type: "course", visibility: "public",
    titleBn: "সবার গণিত কোর্স" });
  s.indexDocument({ id: "tenant-only", tenantId: T, ownerId: "o1", type: "course", visibility: "tenant",
    titleBn: "ভাড়াটেগোপন গণিত" });
  s.indexDocument({ id: "priv", tenantId: T, ownerId: "u1", type: "book", visibility: "private",
    titleBn: "ব্যক্তিগোপন গণিত" });
  s.indexDocument({ id: "shared", tenantId: T, ownerId: "o2", type: "book", visibility: "shared",
    sharedWith: ["u1"], titleBn: "ভাগগোপন গণিত" });
  return s;
}

test("অন্য tenant: tenant/private/shared বস্তু ফলাফল, গণনা, facet, পরামর্শে ফাঁস নয়", () => {
  const s = seed(createSearchQualityService());
  for (const viewer of [guestB, memberB, adminB]) {
    const r = s.search(viewer, { query: "গণিত" });
    assert.deepEqual(r.results.map((x) => x.id), ["pub"]);
    assert.equal(r.total, 1);
    assert.equal(JSON.stringify(r).includes("গোপন"), false);
  }
  assert.deepEqual(s.suggest(memberB, { prefix: "ভাড়াটে" }).suggestions, []);
  assert.deepEqual(s.suggest(memberB, { prefix: "ব্যক্তি" }).suggestions, []);
});

test("নিজ tenant-এও private শুধু মালিকের, shared শুধু ভাগ পাওয়া জনের", () => {
  const s = seed(createSearchQualityService());
  const mine = s.search(memberA, { query: "গণিত" }).results.map((x) => x.id).sort();
  assert.deepEqual(mine, ["priv", "pub", "shared", "tenant-only"]);
  const other = s.search({ tenantId: T, actorId: "u2", role: "member" }, { query: "গণিত" })
    .results.map((x) => x.id).sort();
  assert.deepEqual(other, ["pub", "tenant-only"]);
  const guest = s.search(guestA, { query: "গণিত" }).results.map((x) => x.id);
  assert.deepEqual(guest, ["pub"]);
});

test("platform admin-এরও private বস্তুতে পাশ কাটানো পথ নেই", () => {
  const s = seed(createSearchQualityService());
  const r = s.search(platform, { query: "ব্যক্তিগোপন" });
  assert.equal(r.total, 0);
  assert.deepEqual(s.suggest(platform, { prefix: "ব্যক্তি" }).suggestions, []);
});

test("বানান সংশোধন ব্যক্তিগত শব্দ ফাঁস করে না", () => {
  const s = seed(createSearchQualityService());
  const r = s.search(memberB, { query: "ব্যক্তিগোপনন" });
  assert.equal(JSON.stringify(r.corrections).includes("ব্যক্তিগোপন"), false);
  assert.equal(r.total, 0);
});

test("ছাঁকনি দিয়ে অন্য tenant-এর অস্তিত্ব অনুমান করা যায় না", () => {
  const s = seed(createSearchQualityService());
  const r = s.search(memberB, { query: "গণিত", filters: { type: "book" } });
  assert.equal(r.total, 0);
  assert.deepEqual(r.facets.type, []);
  assert.throws(() => s.search(memberB, { query: "গণিত", filters: { tenantId: T } }),
    (e) => e.code === "VALIDATION");
});

test("zero-result ও সমার্থক অন্য tenant-এর admin দেখতে পান না", () => {
  const s = seed(createSearchQualityService());
  s.search(memberA, { query: "অজানাশব্দ" });
  s.addSynonym(adminA, { terms: ["অঙ্ক", "গণিত"] });
  assert.equal(s.listZeroResults(adminA).total, 1);
  assert.equal(s.listZeroResults(adminB).total, 0);
  assert.equal(s.listSynonyms(adminB).own.length, 0);
  assert.throws(() => s.listZeroResults(memberA), (e) => e.code === "FORBIDDEN");
  assert.equal(s.stats(adminB).documents, 0);
});

test("ভুয়া সংকেতের ক্ষেত্র সব পথে বাতিল", () => {
  const s = seed(createSearchQualityService());
  for (const field of ["paidBoost", "views", "likes", "popularity", "clicks", "score", "rank"])
    assert.throws(() => s.search(memberA, { query: "গণিত", [field]: 999 }),
      (e) => e.code === "FORBIDDEN_FIELD", field);
  assert.throws(() => s.indexDocument({ id: "z", tenantId: T, ownerId: "o", type: "course",
    titleEn: "X", views: 100000 }), (e) => e.code === "FORBIDDEN_FIELD");
});

test("ভারী ও ক্ষতিকর প্রশ্ন সীমাবদ্ধ, regex আকার আক্ষরিক শব্দ হিসেবে যায়", () => {
  const s = seed(createSearchQualityService());
  assert.throws(() => s.search(memberA, { query: "ক".repeat(201) }),
    (e) => e.code === "QUERY_TOO_LONG");
  assert.throws(() => s.search(memberA, { query: Array(13).fill("শব্দ").map((w, i) => w + i).join(" ") }),
    (e) => e.code === "QUERY_TOO_MANY_TERMS");
  assert.throws(() => s.search(memberA, { query: "গণিত", limit: 5000 }),
    (e) => e.code === "VALIDATION");
  const r = s.search(memberA, { query: ".* গণিত" });
  assert.ok(r.total >= 1);
  assert.throws(() => s.suggest(memberA, { prefix: "ক".repeat(61) }),
    (e) => e.code === "QUERY_TOO_LONG");
});

test("প্রশ্নের লেখা event, ত্রুটি বা zero লগে কাঁচা আকারে থাকে না", async () => {
  const s = seed(createSearchQualityService());
  const secretQuery = "আমারগোপনপ্রশ্ন someone@example.com";
  s.search(memberA, { query: secretQuery });
  assert.equal(JSON.stringify(s.listEvents(adminA)).includes("আমারগোপনপ্রশ্ন"), false);
  assert.equal(JSON.stringify(s.listZeroResults(adminA)).includes("example.com"), false);
  const handle = createSearchQualityRoutes(s);
  const r = await handle({ method: "GET", path: "/api/search-quality/search",
    actor: memberA, query: { q: "ক".repeat(300) } });
  assert.equal(r.status, 400);
  assert.equal(JSON.stringify(r.body).includes("কককককককককক"), false);
});

test("route-এ ভূমিকা ও tenant session থেকে, body দাবি উপেক্ষিত", async () => {
  const s = seed(createSearchQualityService());
  const handle = createSearchQualityRoutes(s);
  const r = await handle({ method: "POST", path: "/api/admin/search-quality/synonyms",
    actor: memberA, body: { terms: ["কক", "খখ"], role: "platform_admin", tenantId: B } });
  assert.equal(r.status, 403);
  const zero = await handle({ method: "GET", path: "/api/admin/search-quality/zero-results",
    actor: adminB, query: { tenantId: T } });
  assert.equal(zero.body.total, 0);
});

test("ক্ষতিকর শিরোনাম পর্দায় escaped, script চলে না", () => {
  const s = createSearchQualityService();
  s.indexDocument({ id: "xss", tenantId: T, ownerId: "o", type: "course", visibility: "public",
    titleEn: "<script>alert(1)</script> algebra" });
  const screen = searchQualityScreen(s.search(guestA, { query: "algebra" }), "en");
  assert.equal(screen.cards[0].title.includes("<script>"), false);
  assert.ok(screen.cards[0].title.includes("&lt;script&gt;"));
  assert.equal(escapeHtml(`a"b'c`), "a&quot;b&#39;c");
});

test("kill-switch: লেখা বন্ধ, অপসারণ ও পড়া চলে", () => {
  const s = seed(createSearchQualityService());
  s.setEnabled(false);
  assert.throws(() => s.indexDocument({ id: "n", tenantId: T, ownerId: "o", type: "course",
    titleEn: "New" }), (e) => e.code === "MODULE_DISABLED");
  assert.equal(s.search(guestA, { query: "গণিত" }).total, 1);
  assert.equal(s.removeDocument({ tenantId: T, id: "pub" }).status, "removed");
  assert.equal(s.search(guestA, { query: "গণিত" }).total, 0);
});

test("পুনঃসূচকে অন্য tenant-এর বস্তু এলে পুরো কাজ বাতিল, সূচক অক্ষত", async () => {
  const s = seed(createSearchQualityService({ sourcePort: {
    fetchDocuments: async () => [{ id: "evil", tenantId: B, ownerId: "o", type: "course",
      visibility: "public", titleBn: "ঢুকানো বস্তু" }],
  } }));
  await assert.rejects(() => s.reindex(adminA, { tenantId: T }), (e) => e.code === "VALIDATION");
  assert.equal(s.search(guestA, { query: "গণিত" }).total, 1);
  await assert.rejects(() => s.reindex(adminB, { tenantId: T }), (e) => e.code === "FORBIDDEN");
});

test("মূল্যায়ন অন্যের private বস্তুর ওপর নির্ভর করতে পারে না", () => {
  const s = seed(createSearchQualityService());
  const r = s.evaluate(adminA, { cases: [{ query: "ব্যক্তিগোপন", expectedTopId: "priv" }] });
  assert.equal(r.passed, 0);
  assert.equal(r.failures[0].total, 0);
});

test("migration-এ tenant, FORCE RLS, প্রকাশের বাধ্যবাধকতা; কেনা ক্রমের কলাম নেই", () => {
  const sql = readFileSync(new URL("../migrations/0001_search_quality.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL("../migrations/0001_search_quality.down.sql", import.meta.url), "utf8");
  for (const t of ["documents", "postings", "synonyms", "zero_results", "index_jobs", "tombstones", "events"]) {
    assert.ok(sql.includes(`search_quality_${t}`), t);
    assert.ok(down.includes(`search_quality_${t}`), `down ${t}`);
  }
  assert.equal((sql.match(/FORCE ROW LEVEL SECURITY/g) ?? []).length, 7);
  assert.ok(sql.includes("sponsored_label_bn"));
  for (const banned of ["paid_boost", "bid_minor", "view_count", "like_count", "popularity", "raw_query", "actor_id"])
    assert.equal(sql.includes(banned), false, banned);
});

test("অর্থায়িত বস্তু জৈব স্কোর, facet গণনা বা পরামর্শ বদলায় না", () => {
  const s = seed(createSearchQualityService());
  const before = s.search(guestA, { query: "গণিত" });
  s.indexDocument({ id: "ad", tenantId: T, ownerId: "adv", type: "book", visibility: "public",
    titleBn: "গণিত অর্থায়িত বই", bodyBn: "গণিত গণিত গণিত",
    sponsored: { advertiserId: "adv-1", labelBn: "অর্থায়িত", labelEn: "Sponsored" } });
  const after = s.search(guestA, { query: "গণিত" });
  assert.deepEqual(after.results.map((x) => [x.id, x.score]),
    before.results.map((x) => [x.id, x.score]));
  assert.deepEqual(after.facets, before.facets);
  assert.equal(after.sponsored[0].explanation.paidInfluence, "disclosed_separate");
  assert.equal(s.suggest(guestA, { prefix: "অর্থা" }).suggestions.length, 0);
});

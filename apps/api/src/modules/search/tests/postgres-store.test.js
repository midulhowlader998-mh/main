import { test } from "node:test";
import assert from "node:assert/strict";
// Real packages/db adapter over a recording fake pool. No live
// PostgreSQL is claimed.
import { createPostgresAdapter } from "../../../../../../packages/db/src/index.js";
import { PostgresSearchStore } from "../postgres-store.js";

function fakeStore(script) {
  const calls = [];
  const queue = [...script];
  async function query(text, params = []) {
    calls.push({ sql: text, params });
    if (["BEGIN", "COMMIT", "ROLLBACK"].includes(text.trim()) ||
        text.includes("set_config('app.tenant_id'")) {
      return { rows: [], rowCount: 0 };
    }
    const entry = queue.shift();
    assert.ok(entry, `unscripted statement: ${text}`);
    assert.ok(text.includes(entry.match),
      `expected statement containing ${JSON.stringify(entry.match)}, got: ${text}`);
    if (entry.error) throw entry.error;
    return { rows: entry.rows ?? [], rowCount: (entry.rows ?? []).length };
  }
  const pool = {
    query,
    async connect() { return { query, release() {} }; },
    async end() {},
  };
  return { store: new PostgresSearchStore(createPostgresAdapter({ pool })), calls, queue };
}

const AT = "2026-12-20T10:00:00.000Z";
const TENANT = "11111111-1111-4111-8111-111111111111";
const OWNER = "22222222-2222-4222-8222-222222222222";
const doc = {
  id: "doc-1", type: "course", title: "Bangla Grammar Basics",
  body: "grammar grammar rules", tags: ["grammar"], ownerId: OWNER,
  tenantId: TENANT, visibility: "tenant", status: "published",
  sharedWith: [], reputation: 0.5, category: "language", level: null,
  language: "en", priceMinor: 10000, publishedAt: AT,
};
const docRow = {
  id: "doc-1", tenant_id: TENANT, owner_id: OWNER, status: "published",
  visibility: "tenant", shared_with: [], doc_type: "course",
  title: doc.title, body: doc.body, tags: ["grammar"],
  category: "language", language: "en", level: null,
  price_minor: "10000", reputation: "0.500", title_len: 3, tags_len: 1,
  body_len: 3, published_at: new Date(AT), created_at: new Date(AT),
  updated_at: new Date(AT),
};

test("constructor refuses a missing packages/db adapter", () => {
  assert.throws(() => new PostgresSearchStore(null), TypeError);
  assert.throws(() => new PostgresSearchStore({}), TypeError);
});

test("upsertDocument runs in tenant RLS context and replaces postings with tf", async () => {
  const postings = [
    { match: "INSERT INTO search_postings" },
    { match: "INSERT INTO search_postings" },
    { match: "INSERT INTO search_postings" },
    { match: "INSERT INTO search_postings" },
    { match: "INSERT INTO search_postings" },
    { match: "INSERT INTO search_postings" },
  ];
  const { store, calls } = fakeStore([
    { match: "INSERT INTO search_documents" },
    { match: "DELETE FROM search_postings" },
    ...postings,
  ]);
  const out = await store.upsertDocument(doc, { at: AT });
  assert.match(calls[1].sql, /set_config\('app\.tenant_id'/);
  assert.deepEqual(calls[1].params, [TENANT]);
  // bangla, grammar, basic (stemmed), rule (stemmed) = 4 terms;
  // grammar appears in title/tags/body with body tf 2.
  assert.equal(out.indexedTerms, 4);
  const grammarBody = calls.find((c) =>
    c.sql.includes("search_postings") && c.params[0] === "grammar" &&
    c.params[2] === "body");
  assert.equal(grammarBody.params[3], 2);
  assert.equal(calls.at(-1).sql, "COMMIT");
});

test("deleteDocument is tenant-scoped; deleteOwnerDocuments counts", async () => {
  const { store, calls } = fakeStore([
    { match: "DELETE FROM search_documents WHERE id", rows: [{ id: "doc-1" }] },
    { match: "DELETE FROM search_documents WHERE owner_id",
      rows: [{ id: "doc-1" }, { id: "doc-2" }] },
  ]);
  assert.equal(await store.deleteDocument("doc-1", { tenantId: TENANT }), true);
  assert.match(calls[1].sql, /set_config\('app\.tenant_id'/);
  assert.equal(await store.deleteOwnerDocuments(OWNER), 2);
});

test("hydrate: tenant doc invisible to other tenant, visible to owner; kill switch applied", async () => {
  const { store, queue } = fakeStore([
    { match: "FROM search_documents ORDER BY", rows: [docRow] },
    { match: "FROM search_settings", rows: [
      { tenant_id: "00000000-0000-0000-0000-000000000000", killed: false },
      { tenant_id: TENANT, killed: true },
    ] },
  ]);
  const service = await store.hydrate();
  assert.equal(queue.length, 0);
  assert.equal(service.stats().documents, 1);
  // Killed tenant: search fails honestly, not with a fake empty result.
  assert.throws(
    () => service.search("grammar", { viewer: { userId: OWNER, tenantId: TENANT } }),
    (err) => err.code === "SEARCH_DISABLED");
  // Another tenant (not killed) cannot see the tenant document.
  const stranger = service.search("grammar",
    { viewer: { userId: "99999999-9999-4999-8999-999999999999",
      tenantId: "33333333-3333-4333-8333-333333333333" } });
  assert.equal(stranger.total, 0);
  // Owner without tenant context still finds it; price round-trips.
  const own = service.search("grammar", { viewer: { userId: OWNER } });
  assert.equal(own.total, 1);
  assert.equal(own.results[0].priceMinor, 10000);
});

test("Wave 29 split: only published-tenant steady state carries tenant context", async () => {
  const oneDoc = [{ match: "INSERT INTO search_documents" },
    { match: "DELETE FROM search_postings" },
    { match: "INSERT INTO search_postings" }];
  const { store, calls } = fakeStore([
    ...oneDoc, ...oneDoc, ...oneDoc, ...oneDoc, ...oneDoc,
    { match: "DELETE FROM search_documents WHERE id", rows: [{ id: "d" }] },
    { match: "DELETE FROM search_documents WHERE id", rows: [{ id: "d" }] },
  ]);
  const base = { ...doc, title: "Alpha", body: "", tags: [] };
  const contexts = () => calls
    .filter((c) => c.sql.includes("set_config('app.tenant_id'"))
    .map((c) => c.params[0]);
  // Tenantless public, private-with-tenant, draft tenant: plain.
  await store.upsertDocument({ ...base, id: "d-public",
    tenantId: null, visibility: "public" }, { at: AT });
  await store.upsertDocument({ ...base, id: "d-private",
    visibility: "private" }, { at: AT });
  await store.upsertDocument({ ...base, id: "d-draft",
    status: "draft" }, { at: AT });
  assert.deepEqual(contexts(), [],
    "tenantless/private/draft documents stayed plain (service)");
  // Boundary crossing draft -> published-tenant: plain, because
  // the existing row is SELECT-invisible under main_app.
  await store.upsertDocument({ ...base, id: "d-draft" },
    { at: AT, before: { ...base, id: "d-draft", status: "draft" } });
  assert.deepEqual(contexts(), [],
    "publish transition stayed plain (service)");
  // Steady-state published-tenant edit: tenant context.
  await store.upsertDocument({ ...base, id: "d-draft", title: "Beta" },
    { at: AT, before: { ...base, id: "d-draft" } });
  assert.deepEqual(contexts(), [TENANT]);
  // Delete: published-tenant scoped, private plain.
  await store.deleteDocument("d-draft", { tenantId: TENANT,
    visibility: "tenant", status: "published" });
  await store.deleteDocument("d-private", { tenantId: TENANT,
    visibility: "private", status: "published" });
  assert.deepEqual(contexts(), [TENANT, TENANT]);
});

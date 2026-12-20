import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// Real packages/db adapter over a recording fake pool. No live
// PostgreSQL is claimed.
import { createPostgresAdapter } from "../../../../../../packages/db/src/index.js";
import { PostgresSiteBuilderStore } from "../postgres-store.js";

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
  return { store: new PostgresSiteBuilderStore(createPostgresAdapter({ pool })), calls, queue };
}

const AT = "2026-12-20T10:00:00.000Z";
const site = {
  id: "site_1", ownerId: "owner-1", slug: "my-blog", name: "My Blog",
  templateKind: "blog", locale: "bn", timezone: "Asia/Dhaka",
  audienceMinAge: 18, status: "published", members: { "editor-1": "editor" },
  homepagePageId: "page_2", domain: null,
  settings: { commentsEnabled: false, searchIndexable: true },
  createdAt: AT, updatedAt: AT,
};
const entry = {
  id: "entry_9", siteId: "site_1", typeSlug: "post", title: "Hello",
  slug: "hello", fields: { body: "text" }, terms: { category: ["news"] },
  visibility: "public", seo: null, parentId: null, status: "published",
  authorId: "owner-1", publishAt: null, publishedAt: AT,
  revisions: [{ at: AT, by: "owner-1", title: "Hello draft",
    fields: { body: "old" }, terms: {}, seo: null }],
  createdAt: AT, updatedAt: AT,
};

test("constructor refuses a missing packages/db adapter", () => {
  assert.throws(() => new PostgresSiteBuilderStore(null), TypeError);
  assert.throws(() => new PostgresSiteBuilderStore({}), TypeError);
});

test("upsertSite replaces members atomically; duplicate slug maps", async () => {
  const { store, calls } = fakeStore([
    { match: "INSERT INTO sb_sites" },
    { match: "DELETE FROM sb_site_members" },
    { match: "INSERT INTO sb_site_members" },
  ]);
  assert.deepEqual(await store.upsertSite(site), site);
  assert.deepEqual(
    calls.find((c) => c.sql.includes("INSERT INTO sb_site_members")).params,
    ["site_1", "editor-1", "editor"]);
  assert.equal(calls.at(-1).sql, "COMMIT");

  const dup = Object.assign(new Error("duplicate key"),
    { code: "23505", constraint: "sb_sites_slug_key" });
  const failing = fakeStore([{ match: "INSERT INTO sb_sites", error: dup }]);
  await assert.rejects(failing.store.upsertSite(site),
    (err) => err.code === "DUPLICATE_SLUG");
});

test("upsertEntry replaces term links and revisions atomically", async () => {
  const { store, calls } = fakeStore([
    { match: "INSERT INTO sb_entries" },
    { match: "DELETE FROM sb_entry_terms" },
    { match: "INSERT INTO sb_entry_terms" },
    { match: "DELETE FROM sb_entry_revisions" },
    { match: "INSERT INTO sb_entry_revisions" },
  ]);
  assert.deepEqual(await store.upsertEntry(entry), entry);
  const link = calls.find((c) => c.sql.includes("INSERT INTO sb_entry_terms"));
  assert.deepEqual(link.params, ["entry_9", "site_1", "category", ["news"]]);
  const revision = calls.find((c) => c.sql.includes("sb_entry_revisions (id"));
  assert.equal(revision.params[0], "entry_9_rev_0");
  assert.equal(calls.at(-1).sql, "COMMIT");
});

test("hydrate: published entry queryable, seq restored, kill-switch history applied", async () => {
  const siteRow = {
    id: "site_1", owner_id: "owner-1", slug: "my-blog", name: "My Blog",
    template_kind: "blog", locale: "bn", timezone: "Asia/Dhaka",
    audience_min_age: 18, status: "published", homepage_page_id: "page_2",
    domain_hostname: null, domain_status: null, domain_txt_name: null,
    domain_txt_value: null, domain_verified_at: null,
    domain_attached_at: null, settings: site.settings, suspension: null,
    status_before_suspension: null,
    created_at: new Date(AT), updated_at: new Date(AT),
  };
  const { store, queue } = fakeStore([
    { match: "FROM sb_sites ORDER BY", rows: [siteRow] },
    { match: "FROM sb_site_members", rows: [
      { site_id: "site_1", user_id: "editor-1", role: "editor" }] },
    { match: "FROM sb_taxonomies ORDER BY", rows: [] },
    { match: "FROM sb_content_types ORDER BY", rows: [] },
    { match: "FROM sb_terms t JOIN", rows: [] },
    { match: "FROM sb_pages ORDER BY", rows: [{
      id: "page_2", site_id: "site_1", slug: "home", title: "Home",
      blocks: [], seo: null, status: "published",
      created_at: new Date(AT), updated_at: new Date(AT) }] },
    { match: "FROM sb_menus ORDER BY", rows: [] },
    { match: "FROM sb_entries ORDER BY", rows: [{
      id: "entry_9", site_id: "site_1", type_slug: "post", title: "Hello",
      slug: "hello", fields: { body: "text" }, visibility: "public",
      seo: null, parent_id: null, status: "published",
      author_id: "owner-1", publish_at: null, published_at: new Date(AT),
      created_at: new Date(AT), updated_at: new Date(AT) }] },
    { match: "FROM sb_entry_terms et JOIN", rows: [] },
    { match: "FROM sb_entry_revisions", rows: [] },
    { match: "FROM sb_audit_log ORDER BY", rows: [{
      id: "audit_10", site_id: "site_1", actor_id: "owner-1",
      action: "site.created", detail: {}, created_at: new Date(AT) }] },
    { match: "FROM sb_kill_switch_history", rows: [{
      flag: "publishing", value: false, actor_id: "ops-1",
      reason: "incident", created_at: new Date(AT) }] },
  ]);
  const hydrated = await store.hydrate();
  assert.equal(queue.length, 0);
  assert.equal(hydrated.getSite("site_1").members["editor-1"], "editor");
  assert.equal(hydrated.queryEntries("site_1").total, 1);
  assert.equal(hydrated.seq, 10); // audit_10: ids never re-minted
  assert.equal(hydrated.killSwitch.isEnabled("publishing"), false);
  assert.equal(hydrated.killSwitch.isEnabled("module"), true);
});

test("migration 0002 persists suspension, domain attach and kill-switch", () => {
  const up = readFileSync(new URL(
    "../migrations/0002_site_builder_pg_adapter.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0002_site_builder_pg_adapter.down.sql", import.meta.url), "utf8");
  assert.match(up, /ADD COLUMN suspension JSONB/);
  assert.match(up, /CREATE TABLE sb_kill_switch_history/);
  assert.match(down, /DROP TABLE IF EXISTS sb_kill_switch_history/);
  assert.match(down, /DROP COLUMN IF EXISTS suspension/);
});

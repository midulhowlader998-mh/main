import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// Real packages/db adapter over a recording fake pool: transaction
// framing, withTenant set_config and DbError wrapping are genuine,
// only the server is scripted. No live PostgreSQL is claimed.
import { createPostgresAdapter } from "../../../../../../packages/db/src/index.js";
import { PostgresBooksStore } from "../postgres-store.js";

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
  return { store: new PostgresBooksStore(createPostgresAdapter({ pool })), calls, queue };
}

const AT = "2026-12-20T10:00:00.000Z";
const TENANT = "11111111-1111-4111-8111-111111111111";
const OWNER = "22222222-2222-4222-8222-222222222222";
const READER = "33333333-3333-4333-8333-333333333333";

const book = {
  id: "book_1", ownerId: OWNER, tenantId: TENANT, title: "টাকা ব্যবস্থাপনা",
  subtitle: null, author: "লেখক", description: "", category: "money",
  language: "bn", tags: ["money"], isbn13: null, priceMinor: 19900,
  currency: "BDT", status: "published", visibility: "tenant",
  previewChapters: 1,
  chapters: [
    { id: "ch1", title: "শুরু", body: "preview body", order: 0, seq: 0 },
    { id: "ch2", title: "গভীর", body: "paid body", order: 1, seq: 1 },
  ],
  createdAt: AT, updatedAt: AT,
};
const bookRow = {
  id: "book_1", tenant_id: TENANT, owner_id: OWNER, title: book.title,
  subtitle: null, author: "লেখক", description: "", category: "money",
  language: "bn", tags: ["money"], isbn13: null, price_minor: "19900",
  currency: "BDT", status: "published", visibility: "tenant",
  preview_chapters: 1, created_at: new Date(AT), updated_at: new Date(AT),
};
const entitlement = {
  id: "ent_5", userId: READER, bookId: "book_1", source: "purchase",
  sourceRef: "pay_1", expiresAt: null, grantedAt: AT, grantedBy: "system",
  revokedAt: null, revokeReason: null,
};
const entitlementRow = {
  id: "ent_5", user_id: READER, book_id: "book_1", source: "purchase",
  source_ref: "pay_1", expires_at: null, granted_at: new Date(AT),
  granted_by: "system", revoked_at: null, revoke_reason: null,
};

test("constructor refuses a missing packages/db adapter", () => {
  assert.throws(() => new PostgresBooksStore(null), TypeError);
  assert.throws(() => new PostgresBooksStore({}), TypeError);
});

test("upsertBook runs in tenant RLS context and syncs the chapter set", async () => {
  const { store, calls } = fakeStore([
    { match: "INSERT INTO books (" },
    { match: "DELETE FROM book_chapters" },
    { match: "INSERT INTO book_chapters" },
    { match: "INSERT INTO book_chapters" },
  ]);
  assert.deepEqual(await store.upsertBook(book), book);
  assert.match(calls[1].sql, /set_config\('app\.tenant_id'/);
  assert.deepEqual(calls[1].params, [TENANT]);
  const del = calls.find((c) => c.sql.includes("DELETE FROM book_chapters"));
  assert.deepEqual(del.params, ["book_1", ["ch1", "ch2"]]);
  assert.equal(calls.at(-1).sql, "COMMIT");
});

test("grantEntitlement replay returns original (even revoked); mismatch conflicts", async () => {
  const revokedRow = { ...entitlementRow, revoked_at: new Date(AT),
    revoke_reason: "refund" };
  const { store } = fakeStore([
    { match: "INSERT INTO book_entitlements", rows: [entitlementRow] },
    { match: "INSERT INTO book_entitlements", rows: [] },
    { match: "FROM book_entitlements WHERE source", rows: [revokedRow] },
    { match: "INSERT INTO book_entitlements", rows: [] },
    { match: "FROM book_entitlements WHERE source",
      rows: [{ ...entitlementRow, user_id: OWNER }] },
  ]);
  assert.deepEqual(await store.grantEntitlement(entitlement),
    { ...entitlement, duplicate: false });
  const replay = await store.grantEntitlement(entitlement);
  assert.equal(replay.duplicate, true);
  assert.equal(replay.revokedAt, AT); // never resurrects a refund
  await assert.rejects(store.grantEntitlement(entitlement),
    (err) => err.code === "CONFLICT");
});

test("revokeEntitlement is conditional; missing is NOT_FOUND", async () => {
  const { store } = fakeStore([
    { match: "UPDATE book_entitlements SET revoked_at",
      rows: [{ ...entitlementRow, revoked_at: new Date(AT), revoke_reason: "refund" }] },
    { match: "UPDATE book_entitlements SET revoked_at", rows: [] },
    { match: "FROM book_entitlements WHERE id", rows: [] },
  ]);
  const revoked = await store.revokeEntitlement("ent_5",
    { reason: "refund", at: AT });
  assert.equal(revoked.revokeReason, "refund");
  await assert.rejects(store.revokeEntitlement("ent_nope", { at: AT }),
    (err) => err.code === "NOT_FOUND");
});

test("insertBookmark duplicate returns stored row; delete is owner-scoped", async () => {
  const bookmark = {
    id: "bm_7", userId: READER, bookId: "book_1", chapterId: "ch1",
    positionChars: 3, note: null, label: null, createdAt: AT,
  };
  const row = {
    id: "bm_7", user_id: READER, book_id: "book_1", chapter_id: "ch1",
    position_chars: 3, note: null, label: null, created_at: new Date(AT),
  };
  const { store, calls } = fakeStore([
    { match: "INSERT INTO book_bookmarks", rows: [row] },
    { match: "INSERT INTO book_bookmarks", rows: [] },
    { match: "FROM book_bookmarks WHERE user_id", rows: [row] },
    { match: "DELETE FROM book_bookmarks", rows: [{ id: "bm_7" }] },
    { match: "DELETE FROM book_bookmarks", rows: [] },
  ]);
  assert.deepEqual(await store.insertBookmark(bookmark),
    { ...bookmark, duplicate: false });
  assert.deepEqual(await store.insertBookmark({ ...bookmark, id: "bm_8" }),
    { ...bookmark, duplicate: true });
  assert.equal(await store.deleteBookmark(READER, "bm_7"), true);
  assert.equal(await store.deleteBookmark(OWNER, "bm_7"), false);
  assert.match(calls.at(-1).sql, /user_id = \$2/);
});

test("deleteUserData counts deletions and retained entitlements", async () => {
  const { store } = fakeStore([
    { match: "DELETE FROM book_progress", rows: [{ book_id: "book_1" }] },
    { match: "DELETE FROM book_bookmarks", rows: [{ id: "bm_7" }, { id: "bm_8" }] },
    { match: "DELETE FROM book_library_saves", rows: [] },
    { match: "count(*)::int", rows: [{ n: 1 }] },
  ]);
  assert.deepEqual(await store.deleteUserData(READER),
    { progress: 1, bookmarks: 2, saves: 0, entitlementsRetained: 1 });
});

test("hydrate: paid gate holds -- preview open, paid chapter needs entitlement", async () => {
  const { store, queue } = fakeStore([
    { match: "FROM books ORDER BY", rows: [bookRow] },
    { match: "FROM book_chapters ORDER BY", rows: [
      { book_id: "book_1", id: "ch1", title: "শুরু", body: "preview body",
        sort_order: 0, seq: "0" },
      { book_id: "book_1", id: "ch2", title: "গভীর", body: "paid body",
        sort_order: 1, seq: "1" },
    ] },
    { match: "FROM book_entitlements ORDER BY", rows: [entitlementRow] },
    { match: "FROM book_progress ORDER BY", rows: [] },
    { match: "FROM book_bookmarks ORDER BY", rows: [] },
    { match: "FROM book_library_saves ORDER BY", rows: [] },
    { match: "FROM books_settings", rows: [
      { tenant_id: "00000000-0000-0000-0000-000000000000", killed: false },
    ] },
  ]);
  const service = await store.hydrate();
  assert.equal(queue.length, 0);
  const stranger = { userId: OWNER.replace("2", "9"), tenantId: TENANT };
  // Preview chapter readable, paid chapter locked without entitlement.
  assert.equal(service.readChapter("book_1", "ch1", stranger).body,
    "preview body");
  assert.throws(() => service.readChapter("book_1", "ch2", stranger),
    (err) => err.code === "PAYMENT_REQUIRED");
  // Entitled reader reads the paid chapter; metadata never carries bodies.
  const reader = { userId: READER, tenantId: TENANT };
  assert.equal(service.readChapter("book_1", "ch2", reader).body, "paid body");
  assert.equal(JSON.stringify(service.getBook("book_1", stranger))
    .includes("paid body"), false);
  assert.equal(service.getBook("book_1", reader).priceMinor, 19900);
  // Snapshot round-trips through the seam.
  const snap = service.snapshot();
  assert.equal(snap.books[0].chapters.length, 2);
  assert.equal(snap.seq, 5); // ent_5 suffix: ids are never re-minted
});

test("migration 0003 persists chapter seq", () => {
  const up = readFileSync(new URL(
    "../migrations/0003_books_pg_adapter.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0003_books_pg_adapter.down.sql", import.meta.url), "utf8");
  assert.match(up, /ADD COLUMN seq BIGINT/);
  assert.match(down, /DROP COLUMN seq/);
});

test("migration 0004 makes user-scoped tables deny-all for main_app", () => {
  const up = readFileSync(new URL(
    "../migrations/0004_user_tables_deny_all.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0004_user_tables_deny_all.down.sql", import.meta.url),
    "utf8");
  for (const table of ["book_entitlements", "book_progress",
      "book_bookmarks", "book_library_saves"]) {
    assert.match(up, new RegExp(
      `ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`));
    assert.match(down, new RegExp(
      `ALTER TABLE ${table} DISABLE ROW LEVEL SECURITY`));
  }
  // Deny-all means no policy is created for these tables.
  assert.doesNotMatch(up, /CREATE POLICY/);
});

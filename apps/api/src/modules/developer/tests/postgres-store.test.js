import { test } from "node:test";
import assert from "node:assert/strict";
// Real packages/db adapter over a recording fake pool: transaction
// framing and DbError wrapping are genuine, only the server is
// scripted. No live PostgreSQL is claimed.
import { createPostgresAdapter } from "../../../../../../packages/db/src/index.js";
import { PostgresDeveloperStore } from "../postgres-store.js";
import { createApiKey, verifyApiKey } from "../api-keys.js";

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
  return { store: new PostgresDeveloperStore(createPostgresAdapter({ pool })), calls, queue };
}

const AT = "2026-12-20T10:00:00.000Z";
const manifest = {
  slug: "ocean-theme", kind: "theme", name: "Ocean Theme", version: "1.0.0",
  entry: "index.js", permissions: ["content.read"],
  price: { amountMinor: 19900, currency: "BDT" },
};
const record = { manifest, status: "submitted", submittedAt: AT, review: null };
const versionRow = (status, extra = {}) => ({
  slug: "ocean-theme", kind: "theme", version: "1.0.0", status,
  manifest, submitted_at: new Date(AT), review_reviewer_id: null,
  review_decision: null, review_reason: null, reviewed_at: null,
  yanked_by: null, yank_reason: null, yanked_at: null, ...extra,
});
const approvedRow = versionRow("approved", {
  review_reviewer_id: "ops-1", review_decision: "approved", reviewed_at: new Date(AT),
});

test("constructor refuses a missing packages/db adapter", () => {
  assert.throws(() => new PostgresDeveloperStore(null), TypeError);
  assert.throws(() => new PostgresDeveloperStore({}), TypeError);
});

test("createListing inserts listing + submitted version atomically, price lifted", async () => {
  const { store, calls } = fakeStore([
    { match: "INSERT INTO developer_listings" },
    { match: "INSERT INTO developer_listing_versions" },
  ]);
  assert.deepEqual(await store.createListing("dev-1", record),
    { slug: "ocean-theme", kind: "theme", ownerId: "dev-1", currentVersion: null });
  const insert = calls.find((c) => c.sql.includes("developer_listing_versions"));
  assert.equal(insert.params[9], 19900); // price_amount_minor
  assert.equal(insert.params[10], "BDT");
  assert.equal(JSON.parse(insert.params[4]).slug, "ocean-theme");
  assert.equal(calls.at(-1).sql, "COMMIT");
});

test("insertVersion refuses a non-submitted record before any SQL", async () => {
  const { store, calls } = fakeStore([]);
  await assert.rejects(
    store.insertVersion({ ...record, status: "published" }),
    (err) => err.code === "INVALID_TRANSITION");
  assert.equal(calls.filter((c) => c.sql.includes("INSERT")).length, 0);
});

test("review/publish/yank are conditional transitions; loser gets INVALID_TRANSITION", async () => {
  const { store } = fakeStore([
    { match: "UPDATE developer_listing_versions SET status = $3", rows: [approvedRow] },
    { match: "UPDATE developer_listing_versions SET status = 'published'", rows: [{ ...approvedRow, status: "published" }] },
    { match: "INSERT INTO developer_listing_publications" },
    { match: "UPDATE developer_listings SET current_version" },
    { match: "UPDATE developer_listing_versions SET status = 'published'", rows: [] },
  ]);
  const reviewed = await store.reviewVersion("ocean-theme", "1.0.0",
    { reviewerId: "ops-1", decision: "approved", reason: null, at: AT });
  assert.equal(reviewed.review.decision, "approved");
  const published = await store.publishVersion("ocean-theme", "1.0.0",
    { actorId: "dev-1", at: AT });
  assert.equal(published.status, "published");
  await assert.rejects(
    store.publishVersion("ocean-theme", "1.0.0", { actorId: "dev-1", at: AT }),
    (err) => err.code === "INVALID_TRANSITION");
});

test("yank of current version falls back to newest still-published publication", async () => {
  const yankedRow = { ...approvedRow, status: "yanked", yanked_by: "ops-1",
    yank_reason: "malware", yanked_at: new Date(AT) };
  const { store, calls } = fakeStore([
    { match: "SET status = 'yanked'", rows: [yankedRow] },
    { match: "SELECT current_version FROM developer_listings", rows: [{ current_version: "1.0.0" }] },
    { match: "FROM developer_listing_publications p", rows: [{ version: "0.9.0" }] },
    { match: "UPDATE developer_listings SET current_version" },
  ]);
  const out = await store.yankVersion("ocean-theme", "1.0.0",
    { by: "ops-1", reason: "malware", at: AT });
  assert.equal(out.currentVersion, "0.9.0");
  assert.equal(out.yank.reason, "malware");
  assert.match(calls.find((c) => c.sql.includes("publications p")).sql,
    /v\.status = 'published'/);
});

test("api keys persist hash only; verify works on the loaded record; revoke conditional", async () => {
  const { key, record: keyRecord } = createApiKey(
    { scopes: ["listings.read"], now: new Date(AT) });
  const row = {
    id: "key-1", developer_id: "dev-1", prefix: keyRecord.prefix,
    key_hash: keyRecord.keyHash, scopes: ["listings.read"],
    created_at: new Date(AT), expires_at: null, revoked_at: null,
  };
  const { store, calls } = fakeStore([
    { match: "INSERT INTO developer_api_keys", rows: [row] },
    { match: "FROM developer_api_keys WHERE key_hash", rows: [row] },
    { match: "UPDATE developer_api_keys SET revoked_at", rows: [{ ...row, revoked_at: new Date(AT) }] },
    { match: "UPDATE developer_api_keys SET revoked_at", rows: [] },
    { match: "FROM developer_api_keys WHERE id", rows: [{ ...row, revoked_at: new Date(AT) }] },
  ]);
  const saved = await store.insertApiKey("dev-1", "key-1", keyRecord);
  assert.equal(JSON.stringify(calls[0].params).includes(key), false);
  const loaded = await store.findApiKeyByHash(saved.keyHash);
  assert.deepEqual(verifyApiKey(key, loaded, { scope: "listings.read" }), { ok: true });
  assert.equal((await store.revokeApiKey("key-1", AT)).revokedAt, AT);
  assert.equal((await store.revokeApiKey("key-1", AT)).revokedAt, AT);
});

test("duplicate slug maps to DUPLICATE_SLUG", async () => {
  const dup = Object.assign(new Error("duplicate key"),
    { code: "23505", constraint: "developer_listings_pkey" });
  const { store } = fakeStore([{ match: "INSERT INTO developer_listings", error: dup }]);
  await assert.rejects(store.createListing("dev-1", record),
    (err) => err.code === "DUPLICATE_SLUG");
});

test("hydrate rebuilds registry: installable, yank fallback history intact", async () => {
  const { store, queue } = fakeStore([
    { match: "FROM developer_developers ORDER BY", rows: [
      { id: "dev-1", name: "Dev", email: "dev@example.com", created_at: new Date(AT) }] },
    { match: "FROM developer_listings ORDER BY", rows: [
      { slug: "ocean-theme", kind: "theme", owner_id: "dev-1",
        current_version: "1.0.0", created_at: new Date(AT), updated_at: new Date(AT) }] },
    { match: "FROM developer_listing_versions ORDER BY", rows: [
      { ...approvedRow, status: "published" }] },
    { match: "FROM developer_listing_publications ORDER BY", rows: [
      { slug: "ocean-theme", version: "1.0.0" }] },
    { match: "FROM developer_api_keys ORDER BY", rows: [] },
    { match: "FROM developer_kill_switch_history ORDER BY", rows: [
      { flag: "publishing", value: false, actor_id: "ops-1",
        reason: "freeze", created_at: new Date(AT) }] },
  ]);
  const registry = await store.hydrate();
  assert.equal(queue.length, 0);
  assert.equal(registry.canInstall("ocean-theme"), true);
  assert.equal(registry.killSwitch.flags.publishing, false,
    "kill-switch history replayed on hydrate");
  assert.equal(registry.getListing("ocean-theme").currentVersion, "1.0.0");
  // Publishing is killed, so review is refused before self-review;
  // revive it and self-review is still refused on the hydrated registry.
  assert.throws(
    () => registry.review("ocean-theme", "1.0.0",
      { reviewerId: "ops-1", decision: "approved" }),
    (err) => err.code === "MODULE_DISABLED");
  registry.killSwitch.set("publishing", true, { by: "ops-1" });
  assert.throws(
    () => registry.review("ocean-theme", "1.0.0",
      { reviewerId: "dev-1", decision: "approved" }),
    (err) => err.code === "SELF_REVIEW");
});

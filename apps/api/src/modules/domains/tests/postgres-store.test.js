import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
// Real packages/db adapter over a recording fake pool. No live
// PostgreSQL is claimed.
import { createPostgresAdapter } from "../../../../../../packages/db/src/index.js";
import { PostgresDomainsStore } from "../postgres-store.js";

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
  return { store: new PostgresDomainsStore(createPostgresAdapter({ pool })), calls, queue };
}

const AT = "2026-12-20T10:00:00.000Z";
const slugRecord = {
  slug: "my-school", tenantId: "tenant-1", status: "active",
  claimedAt: AT, releasedAt: null, reuseBanUntil: null,
};
const slugRow = {
  slug: "my-school", tenant_id: "tenant-1", status: "active",
  claimed_at: new Date(AT), released_at: null, reuse_ban_until: null,
  created_at: new Date(AT), updated_at: new Date(AT),
};

test("constructor refuses a missing packages/db adapter", () => {
  assert.throws(() => new PostgresDomainsStore(null), TypeError);
  assert.throws(() => new PostgresDomainsStore({}), TypeError);
});

test("upsertSlug tenant-scoped; one-active-per-tenant maps to TENANT_HAS_SLUG", async () => {
  const { store, calls } = fakeStore([
    { match: "INSERT INTO domains_slugs", rows: [slugRow] }]);
  assert.deepEqual(await store.upsertSlug(slugRecord, { at: AT }), slugRecord);
  assert.match(calls[1].sql, /set_config\('app\.tenant_id'/);
  assert.deepEqual(calls[1].params, ["tenant-1"]);

  const dup = Object.assign(new Error("duplicate key"),
    { code: "23505", constraint: "domains_slugs_one_active_per_tenant" });
  const failing = fakeStore([{ match: "INSERT INTO domains_slugs", error: dup }]);
  await assert.rejects(failing.store.upsertSlug(slugRecord, { at: AT }),
    (err) => err.code === "TENANT_HAS_SLUG");
});

test("plaintext TXT token refused before any SQL", async () => {
  const { store, calls } = fakeStore([]);
  await assert.rejects(
    store.upsertCustomDomain({ id: "dom_1", tenantId: "tenant-1", token: "secret" }),
    (err) => err.code === "VALIDATION_ERROR");
  assert.equal(calls.length, 0);
});

test("hydrate: slug yours/taken, reuse ban, dynamic reserved, kill-switch", async () => {
  const releasedRow = {
    slug: "old-school", tenant_id: "tenant-9", status: "released",
    claimed_at: new Date(AT), released_at: new Date(AT),
    reuse_ban_until: new Date("2027-12-20T10:00:00.000Z"),
    created_at: new Date(AT), updated_at: new Date(AT),
  };
  const { store, queue } = fakeStore([
    { match: "FROM domains_slugs ORDER BY", rows: [slugRow, releasedRow] },
    { match: "FROM domains_custom_domains ORDER BY", rows: [{
      id: "dom_7", tenant_id: "tenant-1", domain: "school.example.com",
      status: "pending_dns",
      token_hash: createHash("sha256").update("token").digest("hex"),
      token_expires_at: new Date(AT), verified_at: null,
      verified_ever: false, last_checked_at: null, last_check_outcome: null,
      attempts: 0, ssl_status: "not_started",
      ssl_reason: "awaiting_dns_verification", ssl_expires_at: null,
      ssl_issuer: null, ssl_checked_at: null, routing_status: "not_checked",
      routing_evidence: null, created_at: new Date(AT),
      updated_at: new Date(AT), removed_at: null, reuse_ban_until: null }] },
    { match: "FROM domains_reserved_names", rows: [{
      name: "brandname", added_by: "ops-1", reason: "trademark",
      created_at: new Date(AT) }] },
    { match: "FROM domains_audit_log ORDER BY", rows: [{
      id: "aud_9", actor_id: null, tenant_id: "tenant-1",
      action: "slug.claimed", entity: "slug", entity_id: "my-school",
      detail: {}, created_at: new Date(AT) }] },
    { match: "FROM domains_kill_switch", rows: [
      { flag: "slugClaim", enabled: false }] },
  ]);
  const service = await store.hydrate({
    serviceOptions: { now: () => new Date(AT) } });
  assert.equal(queue.length, 0);
  assert.equal(service.checkSlug("my-school", { tenantId: "tenant-1" }).status, "yours");
  assert.equal(service.checkSlug("my-school", { tenantId: "tenant-2" }).status, "taken");
  assert.equal(
    service.checkSlug("old-school", { tenantId: "tenant-2" }).status, "reuse_banned");
  assert.equal(service.checkSlug("brandname").status, "reserved");
  assert.equal(service.seq, 9);
  assert.equal(service.killSwitch.isEnabled("slugClaim"), false);
  assert.throws(
    () => service.claimSlug({ tenantId: "tenant-2", slug: "new-school" }),
    (err) => err.code === "MODULE_DISABLED");
});

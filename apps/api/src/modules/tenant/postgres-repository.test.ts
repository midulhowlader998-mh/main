import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// Real packages/db adapter over a recording fake pool (see identity
// postgres-repository.test.ts): withTenant framing is genuine, only the
// server is scripted. No live PostgreSQL is claimed.
import { createPostgresAdapter } from "../../../../../packages/db/src/index.js";
import { PostgresTenantRepository } from "./postgres-repository.ts";

type ScriptEntry = { match: string; rows?: any[]; error?: any };

function fakeRepo(script: ScriptEntry[]) {
  const calls: { sql: string; params: unknown[] }[] = [];
  const queue = [...script];
  async function query(text: string, params: unknown[] = []) {
    calls.push({ sql: text, params });
    if (["BEGIN", "COMMIT", "ROLLBACK"].includes(text.trim()) ||
        text.includes("set_config")) {
      return { rows: [{ set_config: params[0] }], rowCount: 1 };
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
  const repo = new PostgresTenantRepository(createPostgresAdapter({ pool }) as any);
  return { repo, calls, queue };
}

const pgError = (code: string, constraint: string, message = "db error") =>
  Object.assign(new Error(message), { code, constraint });

const NOW = "2026-12-20T00:00:00.000Z";
const tenantRow = {
  id: "ten_1", slug: "green-school", kind: "school", status: "active",
  suspended_from: null, display_name: "Green School", brand_color: "#14532d",
  locale: "bn", timezone: "Asia/Dhaka", max_members: 100,
  created_by_account_id: "acc_1",
  created_at: new Date(NOW), updated_at: new Date(NOW),
};
const tenant = {
  id: "ten_1", slug: "green-school", kind: "school" as const,
  status: "active" as const, suspendedFrom: undefined,
  settings: { displayName: "Green School", brandColor: "#14532d",
    locale: "bn" as const, timezone: "Asia/Dhaka" },
  maxMembers: 100, createdByAccountId: "acc_1", createdAt: NOW, updatedAt: NOW,
};
const membership = { id: "mem_1", tenantId: "ten_1", accountId: "acc_1",
  role: "owner" as const, createdAt: NOW, updatedAt: NOW };
const membershipRow = { id: "mem_1", tenant_id: "ten_1", account_id: "acc_1",
  role: "owner", created_at: NOW, updated_at: NOW };
// SEC-37: identifier-addressed blind invite — source/identifier/blind
// round-trip through the adapter like every other invite field.
const invite = { id: "inv_1", tenantId: "ten_1", accountId: "blind-invite:xyz",
  role: "member" as const, invitedByAccountId: "acc_1",
  status: "pending" as const, createdAt: NOW,
  expiresAt: "2026-12-27T00:00:00.000Z", respondedAt: undefined,
  source: "identifier" as const, identifier: "rahim@example.com", blind: true };
const inviteRow = { id: "inv_1", tenant_id: "ten_1", account_id: "blind-invite:xyz",
  role: "member", invited_by_account_id: "acc_1", status: "pending",
  created_at: NOW, expires_at: "2026-12-27T00:00:00.000Z", responded_at: null,
  source: "identifier", identifier: "rahim@example.com", blind: true };

test("constructor refuses a missing packages/db adapter", () => {
  assert.throws(() => new PostgresTenantRepository(null as any), TypeError);
});

test("tenant-known operations run inside withTenant (RLS context set)", async () => {
  const { repo, calls } = fakeRepo([
    { match: "INSERT INTO tenant_tenants" },
    { match: "FROM tenant_tenants WHERE id", rows: [tenantRow] },
    { match: "INSERT INTO tenant_memberships" },
    { match: "FROM tenant_memberships WHERE tenant_id = $1 AND account_id",
      rows: [membershipRow] },
  ]);
  await repo.insertTenant(tenant as any);
  assert.deepEqual(await repo.findTenantById("ten_1"), tenant);
  await repo.insertMembership(membership as any);
  assert.deepEqual(await repo.findMembership("ten_1", "acc_1"), membership);
  const setConfigs = calls.filter((c) => c.sql.includes("set_config"));
  assert.equal(setConfigs.length, 4);
  assert.ok(setConfigs.every((c) => c.params[0] === "ten_1"));
});

test("pre-context lookups do NOT set tenant context", async () => {
  const { repo, calls } = fakeRepo([
    { match: "FROM tenant_tenants WHERE slug", rows: [tenantRow] },
    { match: "FROM tenant_memberships WHERE account_id", rows: [membershipRow] },
    { match: "FROM tenant_invites WHERE id", rows: [inviteRow] },
    { match: "FROM tenant_invites WHERE account_id", rows: [inviteRow] },
  ]);
  assert.equal((await repo.findTenantBySlug("green-school"))?.id, "ten_1");
  assert.equal((await repo.listMembershipsForAccount("acc_1")).length, 1);
  assert.deepEqual(await repo.findInviteById("inv_1"), invite);
  // Wave 26 "my invites": bound to the caller's own account id.
  assert.deepEqual(await repo.listInvitesForAccount("acc_2"), [invite]);
  assert.deepEqual(calls.at(-1)?.params, ["acc_2"]);
  assert.ok(!calls.some((c) => c.sql.includes("set_config")));
});

test("DB backstops map to port errors (slug/member/quota/last-owner/invite)", async () => {
  const { repo } = fakeRepo([
    { match: "INSERT INTO tenant_tenants",
      error: pgError("23505", "tenant_tenants_slug_key") },
    { match: "INSERT INTO tenant_memberships",
      error: pgError("23505", "tenant_memberships_tenant_id_account_id_key") },
    { match: "INSERT INTO tenant_memberships",
      error: pgError("23514", "", "tenant ten_1 member quota 100 exceeded") },
    { match: "DELETE FROM tenant_memberships",
      error: pgError("23514", "", "tenant ten_1 must keep at least one owner") },
    { match: "INSERT INTO tenant_invites",
      error: pgError("23505", "tenant_invites_one_pending_idx") },
  ]);
  await assert.rejects(repo.insertTenant(tenant as any),
    (err: any) => err.code === "SUBDOMAIN_TAKEN");
  await assert.rejects(repo.insertMembership(membership as any),
    (err: any) => err.code === "MEMBER_DUPLICATE");
  await assert.rejects(repo.insertMembership(membership as any),
    (err: any) => err.code === "QUOTA_EXCEEDED");
  await assert.rejects(repo.deleteMembership("ten_1", "acc_1"),
    (err: any) => err.code === "LAST_OWNER");
  await assert.rejects(repo.insertInvite(invite as any),
    (err: any) => err.code === "INVITE_INVALID");
});

test("remaining port surface: updates, lists, invite lifecycle statements", async () => {
  const { repo, calls, queue } = fakeRepo([
    { match: "UPDATE tenant_tenants" },
    { match: "UPDATE tenant_memberships" },
    { match: "DELETE FROM tenant_memberships" },
    { match: "FROM tenant_memberships WHERE tenant_id", rows: [membershipRow] },
    { match: "INSERT INTO tenant_invites" },
    { match: "UPDATE tenant_invites" },
    { match: "FROM tenant_invites WHERE tenant_id", rows: [inviteRow] },
  ]);
  await repo.updateTenant(tenant as any);
  await repo.updateMembership(membership as any);
  await repo.deleteMembership("ten_1", "acc_2");
  assert.deepEqual(await repo.listMemberships("ten_1"), [membership]);
  await repo.insertInvite(invite as any);
  await repo.updateInvite({ ...invite, status: "accepted" as const, respondedAt: NOW });
  assert.deepEqual(await repo.listInvites("ten_1"), [invite]);
  assert.equal(queue.length, 0);
  // Membership writes are plain INSERT/UPDATE (quota trigger safety).
  assert.ok(!calls.some((c) => c.sql.includes("ON CONFLICT")));
  // Every tenant-scoped statement filters by tenant in SQL too.
  for (const c of calls.filter((x) => x.sql.includes("tenant_memberships") ||
      x.sql.includes("tenant_invites"))) {
    assert.match(c.sql, /tenant_id/);
  }
});

test("migration 0002 creates tenant_invites with RLS + one-pending index", () => {
  const up = readFileSync(new URL(
    "./migrations/0002_tenant_invites.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "./migrations/0002_tenant_invites.down.sql", import.meta.url), "utf8");
  assert.match(up, /CREATE TABLE tenant_invites/);
  assert.match(up, /tenant_invites_one_pending_idx[\s\S]*WHERE status = 'pending'/);
  assert.match(up, /ALTER TABLE tenant_invites ENABLE ROW LEVEL SECURITY/);
  assert.match(up, /CREATE POLICY tenant_isolation ON tenant_invites/);
  assert.match(down, /DROP TABLE IF EXISTS tenant_invites/);
  // The existing 0001 shape test counts only 0001; 0002 must not add
  // cross-module FKs either.
  for (const m of up.matchAll(/REFERENCES ([a-z_]+)/g)) {
    assert.equal(m[1], "tenant_tenants");
  }
});

test("platform list: bound filters, honest total, member counts (Wave 30)", async () => {
  const { repo, calls, queue } = fakeRepo([
    { match: "COUNT(*)::int AS total", rows: [{ total: 7 }] },
    {
      match: "LEFT JOIN tenant_memberships",
      rows: [{ ...tenantRow, member_count: 4 }],
    },
    { match: "COUNT(*)::int AS total", rows: [{ total: 7 }] },
    // Offset past the end: no page rows, total still reported.
    { match: "LEFT JOIN tenant_memberships", rows: [] },
  ]);
  const page = await repo.listTenantsForPlatform({
    status: "active", kind: "school", limit: 2, offset: 0,
  });
  assert.equal(page.total, 7);
  assert.equal(page.rows.length, 1);
  assert.equal(page.rows[0].memberCount, 4);
  assert.equal(page.rows[0].tenant.id, "ten_1");
  assert.equal(page.rows[0].tenant.settings.displayName, "Green School");
  const past = await repo.listTenantsForPlatform({ limit: 2, offset: 99 });
  assert.deepEqual(past, { rows: [], total: 7 });
  assert.equal(queue.length, 0);
  // Filters/limit/offset are bound parameters, never interpolated.
  const statements = calls.filter((c) => c.sql.includes("tenant_tenants"));
  assert.deepEqual(statements[0].params, ["active", "school"]);
  assert.deepEqual(statements[1].params, ["active", "school", 2, 0]);
  assert.deepEqual(statements[3].params, [2, 99]);
  assert.ok(!statements.some((c) => c.sql.includes("'active'")));
  assert.match(statements[1].sql, /ORDER BY t\.created_at DESC, t\.id DESC/);
  // Platform read: no single-tenant RLS framing (pre-context, like
  // findTenantBySlug); the service gate is the boundary.
  assert.ok(!calls.some((c) => c.sql.includes("set_config")));
});

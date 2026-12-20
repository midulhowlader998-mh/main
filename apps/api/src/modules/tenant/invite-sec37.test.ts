import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { TenantError } from "./errors.ts";
import { InMemoryTenantRepository } from "./memory-repository.ts";
import { tenantRoutes } from "./routes.ts";
import { TenantService } from "./service.ts";

/**
 * SEC-37 probe: invite-by-identifier answered uniformly, but the
 * owner's GET /tenants/:id/invites list showed the real invite (with
 * the true accountId) for a verified target and an empty list for a
 * ghost / unverified / already-member target — an existence oracle.
 * Now every actor-valid identifier attempt leaves exactly one
 * anonymized entry (identifier as typed, role, expiry; no accountId)
 * that the owner can revoke by id, whether or not anyone matched.
 */

function makeService(
  resolveInviteTarget: (i: { kind: string; value: string }) => string | undefined,
  config: Record<string, unknown> = {},
) {
  let seq = 0;
  const repo = new InMemoryTenantRepository();
  const notified: string[] = [];
  const service = new TenantService({
    repo,
    config: {
      rootDomain: "example.com", defaultMaxMembers: 10,
      maxTenantsPerAccount: 50, inviteTtlMs: 7 * 24 * 60 * 60 * 1000,
      ...config,
    },
    resolveInviteTarget,
    onInviteCreated: (e: { invite: { accountId: string } }) => {
      notified.push(e.invite.accountId);
    },
    now: () => new Date("2026-12-20T00:00:00.000Z"),
    newId: () => `id-${++seq}`,
  } as never);
  return { repo, service, notified };
}

const school = { slug: "shikhor-academy", kind: "school", displayName: "শিখর একাডেমি" };
const TARGET = "rahim@example.com";

// Same typed identifier in all four worlds; only the host resolver's
// answer differs. "unverified" models the identity resolver, which
// returns undefined for a pending/unverified account exactly like a
// missing one (identity/invite-resolver.test.ts).
const WORLDS = {
  verified: () => "user-rahim",
  ghost: () => undefined,
  unverified: () => undefined,
  member: () => "owner-1", // resolves to the owner: already a member
} as const;

async function probeWorld(world: keyof typeof WORLDS, config = {}) {
  const ctx = makeService(WORLDS[world], config);
  const tenant = await ctx.service.createTenant("owner-1", school);
  const answer = await ctx.service.inviteByIdentifier(
    tenant.id, "owner-1", TARGET, "member");
  const list = await ctx.service.listInvites(tenant.id, "owner-1");
  return { ...ctx, tenant, answer, list };
}

test("SEC-37 probe: verified/ghost/unverified/member owner lists are identical, no accountId", async () => {
  const worlds = Object.keys(WORLDS) as Array<keyof typeof WORLDS>;
  const results = [];
  for (const world of worlds) results.push(await probeWorld(world));

  for (const r of results) {
    assert.deepEqual(r.answer, { inviteSent: true });
    assert.equal(r.list.length, 1, "exactly one anonymized entry in every world");
    assert.ok(!("accountId" in r.list[0]!), "no accountId key at all");
    assert.ok(!JSON.stringify(r.list).includes("user-rahim"));
    assert.equal(r.list[0]!.source, "identifier");
    assert.equal(r.list[0]!.identifier, TARGET);
  }
  // Byte-identical lists (deterministic ids/clock): shape AND values.
  for (const r of results.slice(1)) assert.deepEqual(r.list, results[0]!.list);

  // Internally only the verified world delivered anything.
  assert.equal((await results[0]!.service.listMyInvites("user-rahim")).length, 1);
  assert.deepEqual(results[0]!.notified, ["user-rahim"]);
  for (const r of results.slice(1)) {
    assert.deepEqual(await r.service.listMyInvites("user-rahim"), []);
    assert.deepEqual(await r.service.listMyInvites("owner-1"), []);
    assert.deepEqual(r.notified, [], "blind rows never notify");
  }

  // The route returns the same list verbatim.
  const route = tenantRoutes(results[0]!.service).find(
    (r) => r.method === "GET" && r.path === "/api/v1/tenants/:id/invites");
  assert.ok(route);
  const res = await route.handler({
    params: { id: results[0]!.tenant.id }, body: {},
    accountId: "owner-1", requestId: "r",
  });
  assert.deepEqual(res.body, { invites: results[0]!.list });
});

test("SEC-37: owner revokes the anonymized entry in every world; verified invite dies with it", async () => {
  for (const world of Object.keys(WORLDS) as Array<keyof typeof WORLDS>) {
    const r = await probeWorld(world);
    assert.deepEqual(
      await r.service.revokeInvite(r.tenant.id, "owner-1", r.list[0]!.id),
      { revoked: true });
    assert.deepEqual(await r.service.listInvites(r.tenant.id, "owner-1"), []);
    assert.deepEqual(await r.service.listMyInvites("user-rahim"), []);
  }
});

test("SEC-37: account-addressed invites still show accountId; identifier entries beside them do not", async () => {
  const { service } = makeService(WORLDS.verified);
  const tenant = await service.createTenant("owner-1", school);
  const direct = await service.inviteMember(tenant.id, "owner-1", "user-direct", "viewer");
  assert.equal(direct.source, "account");
  assert.equal(direct.accountId, "user-direct");
  await service.inviteByIdentifier(tenant.id, "owner-1", TARGET, "member");
  const list = await service.listInvites(tenant.id, "owner-1");
  assert.equal(list.length, 2);
  const accountRow = list.find((i) => i.source === "account");
  const identifierRow = list.find((i) => i.source === "identifier");
  assert.equal(accountRow!.accountId, "user-direct");
  assert.ok(!("accountId" in identifierRow!));
  assert.equal(identifierRow!.identifier, TARGET);
});

test("SEC-37: decline does not make the entry vanish; re-invite delivers again", async () => {
  const r = await probeWorld("verified");
  const mine = await r.service.listMyInvites("user-rahim");
  await r.service.declineInvite(mine[0]!.id, "user-rahim");
  // Entry stands, same id and shape: disappearance would prove existence.
  assert.deepEqual(await r.service.listInvites(r.tenant.id, "owner-1"), r.list);
  assert.deepEqual(await r.service.listMyInvites("user-rahim"), []);
  // Re-inviting the same identifier replaces the blind row with a
  // fresh deliverable invite (and notifies again).
  await r.service.inviteByIdentifier(r.tenant.id, "owner-1", TARGET, "member");
  assert.equal((await r.service.listMyInvites("user-rahim")).length, 1);
  assert.equal((await r.service.listInvites(r.tenant.id, "owner-1")).length, 1);
  assert.deepEqual(r.notified, ["user-rahim", "user-rahim"]);
});

test("SEC-37: cross-address invites do not collapse entries (email vs handle, identifier vs account)", async () => {
  // Email then handle, same verified account: two anonymized
  // entries, standing invite keeps its role — same list shape as
  // two ghost identifiers.
  const directory: Record<string, string> = {
    "email:rahim@example.com": "user-rahim", "handle:rahim_h": "user-rahim",
  };
  const real = makeService(({ kind, value }) => directory[`${kind}:${value}`]);
  const t1 = await real.service.createTenant("owner-1", school);
  await real.service.inviteByIdentifier(t1.id, "owner-1", TARGET, "member");
  await real.service.inviteByIdentifier(t1.id, "owner-1", "@rahim_h", "admin");
  const realList = await real.service.listInvites(t1.id, "owner-1");
  assert.equal(realList.length, 2);
  assert.ok(realList.every((i) => !("accountId" in i)));
  const mine = await real.service.listMyInvites("user-rahim");
  assert.equal(mine.length, 1);
  assert.equal(mine[0]!.role, "member", "standing invite is not silently re-roled");

  const ghost = makeService(() => undefined);
  const t2 = await ghost.service.createTenant("owner-1", school);
  await ghost.service.inviteByIdentifier(t2.id, "owner-1", TARGET, "member");
  await ghost.service.inviteByIdentifier(t2.id, "owner-1", "@rahim_h", "admin");
  const ghostList = await ghost.service.listInvites(t2.id, "owner-1");
  assert.deepEqual(
    ghostList.map(({ id, tenantId, ...rest }) => rest),
    realList.map(({ id, tenantId, ...rest }) => rest));

  // Identifier invite, then account invite to that same account:
  // the anonymized entry stands (same id) beside the account entry,
  // exactly like a ghost identifier beside an account invite.
  const before = await real.service.listInvites(t1.id, "owner-1");
  await real.service.inviteMember(t1.id, "owner-1", "user-rahim", "viewer");
  const after = await real.service.listInvites(t1.id, "owner-1");
  assert.equal(after.length, 3);
  for (const entry of before) {
    assert.ok(after.some((i) => i.id === entry.id &&
      i.identifier === entry.identifier && !("accountId" in i)),
      "anonymized entries survive an account invite to the same person");
  }
  assert.equal((await real.service.listMyInvites("user-rahim"))[0]!.role, "viewer");
});

test("SEC-37: quota answers stay uniform — blind rows hold a slot like real invites", async () => {
  // Cap 2 = owner + one pending slot. Verified or ghost, the slot is
  // held and the next account invite is quota-refused identically.
  for (const world of ["verified", "ghost"] as const) {
    const r = await probeWorld(world, { defaultMaxMembers: 2 });
    await assert.rejects(
      r.service.inviteMember(r.tenant.id, "owner-1", "user-other", "member"),
      (err: unknown) => err instanceof TenantError && err.code === "QUOTA_EXCEEDED");
    // Owner frees the slot by revoking the anonymized entry.
    await r.service.revokeInvite(r.tenant.id, "owner-1", r.list[0]!.id);
    const ok = await r.service.inviteMember(r.tenant.id, "owner-1", "user-other", "member");
    assert.equal(ok.accountId, "user-other");
  }
  // At cap (owner only): the entry still appears, nothing delivers,
  // in both worlds identically.
  const capped = [];
  for (const world of ["verified", "ghost"] as const) {
    const r = await probeWorld(world, { defaultMaxMembers: 1 });
    assert.deepEqual(await r.service.listMyInvites("user-rahim"), []);
    capped.push(r.list);
  }
  assert.deepEqual(capped[1], capped[0]);
});

test("SEC-37: blind rows can never be accepted or declined, even by id", async () => {
  const r = await probeWorld("ghost");
  const blindId = r.list[0]!.id;
  for (const actor of ["owner-1", "user-rahim", "anyone"]) {
    await assert.rejects(r.service.acceptInvite(blindId, actor),
      (err: unknown) => err instanceof TenantError && err.code === "INVITE_NOT_FOUND");
    await assert.rejects(r.service.declineInvite(blindId, actor),
      (err: unknown) => err instanceof TenantError && err.code === "INVITE_NOT_FOUND");
  }
});

test("SEC-37: pre-fix rows (unknown addressing) are anonymized fail-closed, still revocable", async () => {
  const { repo, service } = makeService(WORLDS.ghost);
  const tenant = await service.createTenant("owner-1", school);
  await repo.insertInvite({
    id: "legacy-1", tenantId: tenant.id, accountId: "user-legacy",
    role: "member", invitedByAccountId: "owner-1", status: "pending",
    createdAt: "2026-12-20T00:00:00.000Z",
    expiresAt: "2026-12-27T00:00:00.000Z", respondedAt: undefined,
  });
  const list = await service.listInvites(tenant.id, "owner-1");
  assert.equal(list.length, 1);
  assert.equal(list[0]!.source, "identifier");
  assert.equal(list[0]!.identifier, null);
  assert.ok(!("accountId" in list[0]!));
  await service.revokeInvite(tenant.id, "owner-1", "legacy-1");
  assert.deepEqual(await service.listInvites(tenant.id, "owner-1"), []);
});

test("SEC-37: migration 0005 adds source/identifier/blind with shape checks and rollback", () => {
  const up = readFileSync(new URL(
    "./migrations/0005_tenant_invite_blind.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "./migrations/0005_tenant_invite_blind.down.sql", import.meta.url), "utf8");
  for (const sql of [up, down]) {
    assert.match(sql, /\nBEGIN;\n/);
    assert.match(sql.trimEnd(), /COMMIT;$/);
  }
  assert.match(up, /ADD COLUMN source text CHECK \(source IN \('account', 'identifier'\)\)/);
  assert.match(up, /ADD COLUMN identifier text/);
  assert.match(up, /ADD COLUMN blind boolean NOT NULL DEFAULT false/);
  assert.match(up, /tenant_invites_identifier_shape/);
  assert.match(down, /DROP COLUMN source/);
  assert.match(down, /DROP COLUMN identifier/);
  assert.match(down, /DROP COLUMN blind/);
});

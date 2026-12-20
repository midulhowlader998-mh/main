import assert from "node:assert/strict";
import { test } from "node:test";
import { TenantError } from "./errors.ts";
import { InMemoryTenantRepository } from "./memory-repository.ts";
import { tenantRoutes } from "./routes.ts";
import { TenantService } from "./service.ts";

/**
 * Wave 26: "my invites" list + invite-by-email/handle.
 * The invite endpoint is the lookup: one uniform answer for existing,
 * already-member, at-cap and nonexistent targets, so it cannot be
 * used as an account-existence oracle.
 */

function makeService(deps: Record<string, unknown> = {}, config: Record<string, unknown> = {}) {
  let seq = 0;
  let clock = new Date("2026-12-20T00:00:00.000Z");
  const repo = new InMemoryTenantRepository();
  const service = new TenantService({
    repo,
    config: {
      rootDomain: "example.com", defaultMaxMembers: 10, maxTenantsPerAccount: 50,
      inviteTtlMs: 7 * 24 * 60 * 60 * 1000, ...config,
    },
    ...deps,
    now: () => clock,
    newId: () => `id-${++seq}`,
  } as never);
  return { repo, service, setClock: (d: Date) => { clock = d; } };
}

const school = { slug: "shikhor-academy", kind: "school", displayName: "শিখর একাডেমি" };
const opsSuspend = { accountId: "ops-1", permissions: ["platform.tenant.suspend"] };

async function expectCode(promise: Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(promise, (err: unknown) => {
    assert.ok(err instanceof TenantError, `expected TenantError, got ${String(err)}`);
    assert.equal(err.code, code);
    return true;
  });
}

test("my invites: only own pending invites, with tenant name/role/expiry", async () => {
  const { service } = makeService();
  const tenant = await service.createTenant("owner-1", school);
  const other = await service.createTenant("owner-2", {
    slug: "green-college", kind: "college", displayName: "Green College",
  });
  const mine = await service.inviteMember(tenant.id, "owner-1", "user-1", "member");
  await service.inviteMember(tenant.id, "owner-1", "user-2", "viewer");
  await service.inviteMember(other.id, "owner-2", "user-1", "manager");

  const list = await service.listMyInvites("user-1");
  assert.equal(list.length, 2);
  const first = list.find((i) => i.id === mine.id);
  assert.ok(first);
  assert.equal(first.tenantId, tenant.id);
  assert.equal(first.tenantSlug, "shikhor-academy");
  assert.equal(first.tenantName, "শিখর একাডেমি");
  assert.equal(first.role, "member");
  assert.equal(first.status, "pending");
  assert.equal(first.expiresAt, "2026-12-27T00:00:00.000Z");
  // Another account sees only its own; a stranger sees an empty list,
  // never an error that could confirm anything.
  assert.equal((await service.listMyInvites("user-2")).length, 1);
  assert.deepEqual(await service.listMyInvites("nobody"), []);
  await expectCode(service.listMyInvites(""), "TENANT_ACCESS_DENIED");
});

test("my invites: expired/revoked/declined/accepted/closed-tenant excluded, suspended shown with status", async () => {
  const { service, setClock } = makeService();
  const t1 = await service.createTenant("owner-1", school);
  const t2 = await service.createTenant("owner-1", {
    slug: "t-two", kind: "school", displayName: "T Two",
  });
  const t3 = await service.createTenant("owner-1", {
    slug: "t-three", kind: "school", displayName: "T Three",
  });
  const revoked = await service.inviteMember(t1.id, "owner-1", "user-1", "member");
  await service.revokeInvite(t1.id, "owner-1", revoked.id);
  const declined = await service.inviteMember(t2.id, "owner-1", "user-1", "member");
  await service.declineInvite(declined.id, "user-1");
  const accepted = await service.inviteMember(t3.id, "owner-1", "user-1", "member");
  await service.acceptInvite(accepted.id, "user-1");
  assert.deepEqual(await service.listMyInvites("user-1"), []);

  const live = await service.inviteMember(t1.id, "owner-1", "user-1", "viewer");
  assert.equal((await service.listMyInvites("user-1")).length, 1);
  // Past expiry: gone from the list (and accept would refuse it).
  setClock(new Date("2026-12-28T00:00:00.000Z"));
  assert.deepEqual(await service.listMyInvites("user-1"), []);
  setClock(new Date("2026-12-20T00:00:00.000Z"));
  // Suspended tenant: still listed, status visible.
  await service.suspend(t1.id, opsSuspend);
  const suspended = await service.listMyInvites("user-1");
  assert.equal(suspended.length, 1);
  assert.equal(suspended[0]!.id, live.id);
  assert.equal(suspended[0]!.tenantStatus, "suspended");
  // Closed tenant: excluded entirely.
  await service.close(t1.id, "owner-1");
  assert.deepEqual(await service.listMyInvites("user-1"), []);
});

test("routes: GET my-invites is not swallowed by GET /tenants/:id, auth required", async () => {
  const { service } = makeService();
  const tenant = await service.createTenant("owner-1", school);
  await service.inviteMember(tenant.id, "owner-1", "user-1", "member");
  const routes = tenantRoutes(service);
  const myIdx = routes.findIndex((r) => r.method === "GET" && r.path === "/api/v1/tenants/my-invites");
  const idIdx = routes.findIndex((r) => r.method === "GET" && r.path === "/api/v1/tenants/:id");
  assert.ok(myIdx >= 0 && myIdx < idIdx, "static my-invites must precede :id");
  const route = routes[myIdx]!;
  assert.equal(route.permission, "authenticated");
  const ok = await route.handler({ params: {}, body: {}, accountId: "user-1", requestId: "r1" });
  assert.equal(ok.status, 200);
  assert.equal((ok.body as { invites: unknown[] }).invites.length, 1);
  await expectCode(
    route.handler({ params: {}, body: {}, accountId: undefined, requestId: "r2" }),
    "TENANT_ACCESS_DENIED",
  );
});

const DIRECTORY: Record<string, string> = {
  "email:rahim@example.com": "user-rahim",
  "handle:rahim_h": "user-rahim",
  "email:owner@example.com": "owner-1",
};
const resolver = ({ kind, value }: { kind: string; value: string }) =>
  DIRECTORY[`${kind}:${value}`];

test("invite by identifier: existing/nonexistent/already-member answers are identical", async () => {
  const { service } = makeService({ resolveInviteTarget: resolver });
  const tenant = await service.createTenant("owner-1", school);

  const existing = await service.inviteByIdentifier(tenant.id, "owner-1", "Rahim@Example.com", "member");
  const missing = await service.inviteByIdentifier(tenant.id, "owner-1", "ghost@example.com", "member");
  const member = await service.inviteByIdentifier(tenant.id, "owner-1", "owner@example.com", "member");
  const missingHandle = await service.inviteByIdentifier(tenant.id, "owner-1", "@no_such_handle", "member");
  for (const answer of [existing, missing, member, missingHandle]) {
    assert.deepEqual(answer, { inviteSent: true });
  }
  // No id of any kind leaks in the answer shape.
  assert.deepEqual(Object.keys(existing), ["inviteSent"]);

  // The real invite exists exactly once, addressed to the resolved
  // account, and the invitee finds it without being handed an id.
  const mine = await service.listMyInvites("user-rahim");
  assert.equal(mine.length, 1);
  assert.equal(mine[0]!.tenantName, "শিখর একাডেমি");
  assert.equal(mine[0]!.role, "member");
  const accepted = await service.acceptInvite(mine[0]!.id, "user-rahim");
  assert.equal(accepted.tenantId, tenant.id);

  // Handle form reaches the same account (fresh invite after accept
  // is a duplicate-member case: still the uniform answer, no error).
  const again = await service.inviteByIdentifier(tenant.id, "owner-1", "rahim_h", "viewer");
  assert.deepEqual(again, { inviteSent: true });
  assert.deepEqual(await service.listMyInvites("user-rahim"), []);
});

test("invite by identifier: at-cap tenant does not become an oracle", async () => {
  const { service } = makeService(
    { resolveInviteTarget: resolver }, { defaultMaxMembers: 1 });
  const tenant = await service.createTenant("owner-1", school); // owner fills the cap
  const existing = await service.inviteByIdentifier(tenant.id, "owner-1", "rahim@example.com", "member");
  const missing = await service.inviteByIdentifier(tenant.id, "owner-1", "ghost@example.com", "member");
  assert.deepEqual(existing, missing);
  assert.deepEqual(await service.listMyInvites("user-rahim"), []);
});

test("invite by identifier: actor-side failures surface identically for any target", async () => {
  const { service } = makeService({ resolveInviteTarget: resolver });
  const tenant = await service.createTenant("owner-1", school);
  await service.inviteMember(tenant.id, "owner-1", "plain-member", "member")
    .then((i) => service.acceptInvite(i.id, "plain-member"));
  // Non-member: tenant existence itself is hidden, target or not.
  await expectCode(
    service.inviteByIdentifier(tenant.id, "outsider", "rahim@example.com", "member"),
    "TENANT_NOT_FOUND");
  await expectCode(
    service.inviteByIdentifier(tenant.id, "outsider", "ghost@example.com", "member"),
    "TENANT_NOT_FOUND");
  // Member without manage permission.
  await expectCode(
    service.inviteByIdentifier(tenant.id, "plain-member", "rahim@example.com", "member"),
    "PERMISSION_DENIED");
  // Role above actor rank / invalid role / malformed identifier shape.
  const adminInvite = await service.inviteMember(tenant.id, "owner-1", "admin-1", "admin");
  await service.acceptInvite(adminInvite.id, "admin-1");
  await expectCode(
    service.inviteByIdentifier(tenant.id, "admin-1", "rahim@example.com", "owner"),
    "ESCALATION_BLOCKED");
  await expectCode(
    service.inviteByIdentifier(tenant.id, "owner-1", "rahim@example.com", "superuser"),
    "VALIDATION_ERROR");
  await expectCode(
    service.inviteByIdentifier(tenant.id, "owner-1", "  ", "member"),
    "VALIDATION_ERROR");
  await expectCode(
    service.inviteByIdentifier(tenant.id, "owner-1", 42, "member"),
    "VALIDATION_ERROR");
});

test("invite by identifier: no host resolver fails closed, never fakes success", async () => {
  const { service } = makeService();
  const tenant = await service.createTenant("owner-1", school);
  await expectCode(
    service.inviteByIdentifier(tenant.id, "owner-1", "rahim@example.com", "member"),
    "MODULE_DISABLED");
});

test("route: POST members/invite answers 202 uniform shape", async () => {
  const { service } = makeService({ resolveInviteTarget: resolver });
  const tenant = await service.createTenant("owner-1", school);
  const route = tenantRoutes(service).find(
    (r) => r.method === "POST" && r.path === "/api/v1/tenants/:id/members/invite");
  assert.ok(route);
  for (const identifier of ["rahim@example.com", "ghost@example.com"]) {
    const res = await route.handler({
      params: { id: tenant.id }, body: { identifier, role: "member" },
      accountId: "owner-1", requestId: "r",
    });
    assert.equal(res.status, 202);
    assert.deepEqual(res.body, { inviteSent: true });
  }
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { TenantError } from "./errors.ts";
import { InMemoryTenantRepository } from "./memory-repository.ts";
import { tenantRoutes } from "./routes.ts";
import { TenantService } from "./service.ts";

function makeService(config: Record<string, unknown> = {}, deps: Record<string, unknown> = {}) {
  let seq = 0;
  const repo = new InMemoryTenantRepository();
  const service = new TenantService({
    repo,
    config: {
      rootDomain: "example.com", defaultMaxMembers: 3, maxTenantsPerAccount: 50,
      ...config,
    },
    ...deps,
    now: () => new Date("2026-12-20T00:00:00.000Z"),
    newId: () => `id-${++seq}`,
  });
  return { repo, service };
}

const school = { slug: "shikhor-academy", kind: "school", displayName: "শিখর একাডেমি" };

const opsReview = { accountId: "ops-1", permissions: ["platform.tenant.review"] };
const opsSuspend = { accountId: "ops-1", permissions: ["platform.tenant.suspend"] };

/** Invite + the invited account accepts for itself (SEC-11). */
async function join(
  service: TenantService, tenantId: string, actor: string, target: string, role: string,
) {
  const invite = await service.inviteMember(tenantId, actor, target, role);
  return service.acceptInvite(invite.id, target);
}

async function expectCode(promise: Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(promise, (err: unknown) => {
    assert.ok(err instanceof TenantError, `expected TenantError, got ${String(err)}`);
    assert.equal(err.code, code);
    assert.ok(err.messageBn.length > 0);
    return true;
  });
}

test("create tenant starts as draft with creator as owner", async () => {
  const { service } = makeService();
  const tenant = await service.createTenant("owner-1", school);
  assert.equal(tenant.status, "draft");
  assert.equal(tenant.memberCount, 1);
  const context = await service.switchContext("owner-1", tenant.id);
  assert.equal(context.role, "owner");
  assert.ok(context.permissions.includes("tenant:close"));
});

test("every tenant kind is accepted, unknown kinds rejected", async () => {
  const { service } = makeService();
  const kinds = [
    "kindergarten", "primary_school", "school", "college", "school_and_college",
    "madrasa", "university", "polytechnic", "coaching", "shop", "creator_space", "custom",
  ];
  for (const [i, kind] of kinds.entries()) {
    const tenant = await service.createTenant("owner-1", {
      slug: `tenant-${i}-x`,
      kind,
      displayName: kind,
    });
    assert.equal(tenant.kind, kind);
  }
  await expectCode(
    service.createTenant("owner-1", { slug: "bad-kind", kind: "factory", displayName: "X" }),
    "VALIDATION_ERROR",
  );
});

test("reserved, look-alike and impersonating slugs are rejected", async () => {
  const { service } = makeService();
  for (const slug of [
    "admin", "student", "ops", "adm1n", "admln", "official-school",
    "school-admin", "ukeea", "gov", "teacher",
  ]) {
    await expectCode(service.checkSlugAvailable(slug), "NAME_RESERVED");
  }
  for (const slug of ["ab", "-school", "school-", "scho ol", "a".repeat(41)]) {
    await expectCode(service.checkSlugAvailable(slug), "VALIDATION_ERROR");
  }
  assert.deepEqual(await service.checkSlugAvailable("green-school"), {
    slug: "green-school",
    available: true,
  });
});

test("duplicate slug cannot be claimed twice", async () => {
  const { service } = makeService();
  await service.createTenant("owner-1", school);
  assert.equal((await service.checkSlugAvailable(school.slug)).available, false);
  await expectCode(service.createTenant("owner-2", school), "SUBDOMAIN_TAKEN");
});

test("isolation: non-member cannot see the tenant exists", async () => {
  const { service } = makeService();
  const tenant = await service.createTenant("owner-1", school);
  await expectCode(service.getTenant(tenant.id, "outsider"), "TENANT_NOT_FOUND");
  await expectCode(service.getTenant("missing-id", "outsider"), "TENANT_NOT_FOUND");
  await expectCode(service.listMembers(tenant.id, "outsider"), "TENANT_NOT_FOUND");
  await expectCode(service.exportTenant(tenant.id, "outsider"), "TENANT_NOT_FOUND");
  assert.deepEqual(await service.listMyTenants("outsider"), []);
});

test("status state machine rejects invalid transitions", async () => {
  const { service } = makeService();
  const tenant = await service.createTenant("owner-1", school);
  await expectCode(service.activate(tenant.id, opsReview), "INVALID_TRANSITION");
  await service.submitForReview(tenant.id, "owner-1");
  const active = await service.activate(tenant.id, opsReview);
  assert.equal(active.status, "active");
  await expectCode(service.submitForReview(tenant.id, "owner-1"), "INVALID_TRANSITION");
});

test("suspension preserves data, blocks context, reactivation restores status", async () => {
  const { service } = makeService();
  const tenant = await service.createTenant("owner-1", school);
  await service.submitForReview(tenant.id, "owner-1");
  await service.activate(tenant.id, opsReview);
  await join(service, tenant.id, "owner-1", "member-1", "member");
  const suspended = await service.suspend(tenant.id, opsSuspend);
  assert.equal(suspended.status, "suspended");
  assert.equal(suspended.memberCount, 2);
  await expectCode(service.switchContext("member-1", tenant.id), "TENANT_SUSPENDED");
  const restored = await service.reactivate(tenant.id, opsSuspend);
  assert.equal(restored.status, "active");
  assert.equal((await service.switchContext("member-1", tenant.id)).role, "member");
});

test("members: duplicate, quota, and least-privilege permissions", async () => {
  const { service } = makeService();
  const tenant = await service.createTenant("owner-1", school); // maxMembers 3
  await join(service, tenant.id, "owner-1", "member-1", "member");
  await expectCode(
    service.inviteMember(tenant.id, "owner-1", "member-1", "member"),
    "MEMBER_DUPLICATE",
  );
  await expectCode(
    service.inviteMember(tenant.id, "member-1", "member-2", "member"),
    "PERMISSION_DENIED",
  );
  await join(service, tenant.id, "owner-1", "member-2", "viewer");
  await expectCode(
    service.inviteMember(tenant.id, "owner-1", "member-3", "viewer"),
    "QUOTA_EXCEEDED",
  );
  const context = await service.switchContext("member-2", tenant.id);
  assert.deepEqual([...context.permissions], ["tenant:read"]);
});

test("role changes: no self-escalation, no granting above own rank", async () => {
  const { service } = makeService({ defaultMaxMembers: 10 });
  const tenant = await service.createTenant("owner-1", school);
  await join(service, tenant.id, "owner-1", "admin-1", "admin");
  await join(service, tenant.id, "owner-1", "member-1", "member");
  await expectCode(
    service.changeRole(tenant.id, "admin-1", "admin-1", "owner"),
    "ESCALATION_BLOCKED",
  );
  await expectCode(
    service.changeRole(tenant.id, "admin-1", "member-1", "owner"),
    "ESCALATION_BLOCKED",
  );
  await expectCode(
    service.inviteMember(tenant.id, "admin-1", "member-9", "owner"),
    "ESCALATION_BLOCKED",
  );
  const changed = await service.changeRole(tenant.id, "admin-1", "member-1", "manager");
  assert.equal(changed.role, "manager");
});

test("last owner cannot be removed or demoted; a second owner unlocks it", async () => {
  const { service } = makeService({ defaultMaxMembers: 10 });
  const tenant = await service.createTenant("owner-1", school);
  await join(service, tenant.id, "owner-1", "admin-1", "admin");
  await expectCode(service.removeMember(tenant.id, "owner-1", "owner-1"), "LAST_OWNER");
  await expectCode(
    service.changeRole(tenant.id, "admin-1", "owner-1", "admin"),
    "ESCALATION_BLOCKED", // admin cannot touch owner rank at all
  );
  await join(service, tenant.id, "owner-1", "owner-2", "owner");
  await service.changeRole(tenant.id, "owner-2", "owner-1", "admin");
  assert.equal((await service.switchContext("owner-1", tenant.id)).role, "admin");
});

test("context switch revalidates: removed member is denied", async () => {
  const { service } = makeService();
  const tenant = await service.createTenant("owner-1", school);
  await join(service, tenant.id, "owner-1", "member-1", "member");
  assert.equal((await service.switchContext("member-1", tenant.id)).role, "member");
  await service.removeMember(tenant.id, "owner-1", "member-1");
  await expectCode(service.switchContext("member-1", tenant.id), "CONTEXT_MISMATCH");
});

test("one account holds different roles in different tenants", async () => {
  const { service } = makeService();
  const a = await service.createTenant("owner-1", school);
  const b = await service.createTenant("owner-2", {
    slug: "green-college",
    kind: "college",
    displayName: "Green College",
  });
  await join(service, b.id, "owner-2", "owner-1", "viewer");
  assert.equal((await service.switchContext("owner-1", a.id)).role, "owner");
  assert.equal((await service.switchContext("owner-1", b.id)).role, "viewer");
  const mine = await service.listMyTenants("owner-1");
  assert.equal(mine.length, 2);
});

test("settings validation: brand colour, locale, timezone", async () => {
  const { service } = makeService();
  const tenant = await service.createTenant("owner-1", school);
  await expectCode(
    service.updateSettings(tenant.id, "owner-1", { brandColor: "green" }),
    "SETTINGS_INVALID",
  );
  await expectCode(
    service.updateSettings(tenant.id, "owner-1", { timezone: "Mars/Olympus" }),
    "SETTINGS_INVALID",
  );
  const updated = await service.updateSettings(tenant.id, "owner-1", {
    brandColor: "#0F766E",
    locale: "en",
    timezone: "Asia/Dhaka",
  });
  assert.equal(updated.settings.brandColor, "#0f766e");
  assert.equal(updated.settings.locale, "en");
});

test("host routing: system, tenant, and unknown hosts", async () => {
  const { service } = makeService();
  const tenant = await service.createTenant("owner-1", school);
  assert.deepEqual(await service.resolveHost("student.example.com"), {
    kind: "system",
    system: "student",
  });
  assert.deepEqual(await service.resolveHost("ops.example.com:443"), {
    kind: "system",
    system: "ops",
  });
  const resolved = await service.resolveHost("shikhor-academy.example.com");
  assert.equal(resolved.kind, "tenant");
  if (resolved.kind === "tenant") assert.equal(resolved.tenantId, tenant.id);
  for (const host of [
    "unknown.example.com",
    "shikhor-academy.evil.com",
    "a.b.example.com",
    "example.com",
    "",
  ]) {
    await expectCode(service.resolveHost(host), "HOST_NOT_FOUND");
  }
});

test("export contains only this tenant's data", async () => {
  const { service } = makeService();
  const a = await service.createTenant("owner-1", school);
  await service.createTenant("owner-2", {
    slug: "other-school",
    kind: "school",
    displayName: "Other",
  });
  const data = await service.exportTenant(a.id, "owner-1");
  const serialized = JSON.stringify(data);
  assert.ok(serialized.includes("shikhor-academy"));
  assert.ok(!serialized.includes("other-school"));
  assert.ok(!serialized.includes("owner-2"));
});

test("routes declare auth and create a tenant end to end", async () => {
  const { service } = makeService();
  const routes = tenantRoutes(service);
  for (const route of routes) {
    assert.ok(route.path.startsWith("/api/v1/tenants"), route.path);
    assert.ok(
      route.permission === "authenticated" ||
        route.permission.startsWith("platform.tenant.") ||
        // Wave 22 kill-switch toggle: same platform gates as every module.
        route.permission === "platform.audit.read" ||
        route.permission === "platform.kill_switch.toggle",
      `${route.method} ${route.path}: ${route.permission}`,
    );
  }
  const activate = routes.find((r) => r.path.endsWith("/activate"))!;
  assert.equal(activate.permission, "platform.tenant.review");
  const suspension = routes.find((r) => r.path.endsWith("/suspension"))!;
  assert.equal(suspension.permission, "platform.tenant.suspend");
  const create = routes.find((r) => r.method === "POST" && r.path === "/api/v1/tenants")!;
  const result = await create.handler({
    params: {},
    body: { ...school },
    accountId: "owner-1",
    requestId: "req-1",
  });
  assert.equal(result.status, 201);
  await expectCode(
    create.handler({
      params: {},
      body: { ...school, slug: "another-school" },
      accountId: undefined,
      requestId: "req-2",
    }),
    "TENANT_ACCESS_DENIED",
  );
});

test("blank account ids cannot create phantom owners or members", async () => {
  const { service } = makeService();
  await expectCode(service.createTenant("", school), "VALIDATION_ERROR");
  await expectCode(service.createTenant("   ", school), "VALIDATION_ERROR");
  const tenant = await service.createTenant("owner-1", school);
  await expectCode(service.inviteMember(tenant.id, "owner-1", "", "member"), "VALIDATION_ERROR");
  await expectCode(service.inviteMember(tenant.id, "owner-1", "   ", "member"), "VALIDATION_ERROR");
  const members = await service.listMembers(tenant.id, "owner-1");
  assert.deepEqual(members.map((m) => m.accountId), ["owner-1"]);
});

test("SEC-11: owner/admin cannot activate or lift suspension; platform can", async () => {
  const { service } = makeService({ defaultMaxMembers: 10 });
  const tenant = await service.createTenant("owner-1", school);
  await join(service, tenant.id, "owner-1", "admin-1", "admin");
  await service.submitForReview(tenant.id, "owner-1");
  // Tenant roles confer no platform power, however senior in the tenant.
  for (const actor of [
    { accountId: "owner-1", permissions: [] as string[] },
    { accountId: "admin-1", permissions: ["tenant:settings"] },
    { accountId: "ops-1", permissions: ["platform.tenant.suspend"] }, // wrong grant
  ]) {
    await expectCode(service.activate(tenant.id, actor), "PERMISSION_DENIED");
  }
  assert.equal((await service.getTenant(tenant.id, "owner-1")).status, "pending_review");
  await service.activate(tenant.id, opsReview);
  await expectCode(
    service.suspend(tenant.id, { accountId: "owner-1", permissions: [] }),
    "PERMISSION_DENIED",
  );
  await service.suspend(tenant.id, opsSuspend);
  // The suspended owner cannot lift it, and mutations stop meanwhile.
  await expectCode(
    service.reactivate(tenant.id, { accountId: "owner-1", permissions: [] }),
    "PERMISSION_DENIED",
  );
  await expectCode(
    service.updateSettings(tenant.id, "owner-1", { displayName: "New" }),
    "TENANT_SUSPENDED",
  );
  await expectCode(
    service.inviteMember(tenant.id, "owner-1", "member-9", "member"),
    "TENANT_SUSPENDED",
  );
  const restored = await service.reactivate(tenant.id, opsSuspend);
  assert.equal(restored.status, "active");
});

test("SEC-11: maxMembers comes from plan/config, client value refused", async () => {
  const { service } = makeService();
  await expectCode(
    service.createTenant("owner-1", { ...school, maxMembers: 999_999 }),
    "VALIDATION_ERROR",
  );
  const planned = makeService({}, {
    planLimits: { maxMembersFor: async () => 7 },
  });
  const tenant = await planned.service.createTenant("owner-1", school);
  assert.equal(tenant.maxMembers, 7);
  const brokenPlan = makeService({}, {
    planLimits: { maxMembersFor: () => Number.NaN },
  });
  await expectCode(brokenPlan.service.createTenant("owner-1", school), "VALIDATION_ERROR");
});

test("SEC-11: tenant creation quota per account (slug squatting bound)", async () => {
  const { service } = makeService({ maxTenantsPerAccount: 2 });
  await service.createTenant("owner-1", school);
  await service.createTenant("owner-1", {
    slug: "second-school", kind: "school", displayName: "Second",
  });
  await expectCode(
    service.createTenant("owner-1", {
      slug: "third-school", kind: "school", displayName: "Third",
    }),
    "QUOTA_EXCEEDED",
  );
  // Another account is unaffected.
  const other = await service.createTenant("owner-2", {
    slug: "third-school", kind: "school", displayName: "Third",
  });
  assert.equal(other.slug, "third-school");
});

test("SEC-11: invite needs the invited account's own acceptance", async () => {
  const { service } = makeService({ defaultMaxMembers: 10 });
  const tenant = await service.createTenant("owner-1", school);
  const invite = await service.inviteMember(tenant.id, "owner-1", "member-1", "member");
  assert.equal(invite.status, "pending");
  // No membership exists yet: context switch is denied.
  await expectCode(service.switchContext("member-1", tenant.id), "CONTEXT_MISMATCH");
  // Nobody else can accept it, and they cannot learn it exists.
  await expectCode(service.acceptInvite(invite.id, "owner-1"), "INVITE_NOT_FOUND");
  await expectCode(service.acceptInvite(invite.id, "stranger"), "INVITE_NOT_FOUND");
  const joined = await service.acceptInvite(invite.id, "member-1");
  assert.equal(joined.role, "member");
  assert.equal((await service.switchContext("member-1", tenant.id)).role, "member");
  // Single use.
  await expectCode(service.acceptInvite(invite.id, "member-1"), "INVITE_INVALID");

  // Decline and revoke both kill a pending invite.
  const declined = await service.inviteMember(tenant.id, "owner-1", "member-2", "member");
  await service.declineInvite(declined.id, "member-2");
  await expectCode(service.acceptInvite(declined.id, "member-2"), "INVITE_INVALID");
  const revoked = await service.inviteMember(tenant.id, "owner-1", "member-3", "member");
  await service.revokeInvite(tenant.id, "owner-1", revoked.id);
  await expectCode(service.acceptInvite(revoked.id, "member-3"), "INVITE_INVALID");
});

test("SEC-11: stale invite grants nothing after inviter demotion/expiry", async () => {
  let clock = new Date("2026-12-20T00:00:00.000Z");
  const repo = new InMemoryTenantRepository();
  let seq = 0;
  const service = new TenantService({
    repo,
    config: {
      rootDomain: "example.com", defaultMaxMembers: 10,
      maxTenantsPerAccount: 50, inviteTtlMs: 60_000,
    },
    now: () => new Date(clock),
    newId: () => `id-${++seq}`,
  });
  const tenant = await service.createTenant("owner-1", school);
  await join(service, tenant.id, "owner-1", "admin-1", "admin");
  const invite = await service.inviteMember(tenant.id, "admin-1", "member-1", "admin");
  await service.changeRole(tenant.id, "owner-1", "admin-1", "member");
  await expectCode(service.acceptInvite(invite.id, "member-1"), "INVITE_INVALID");

  const expiring = await service.inviteMember(tenant.id, "owner-1", "member-2", "member");
  clock = new Date(clock.getTime() + 61_000);
  await expectCode(service.acceptInvite(expiring.id, "member-2"), "INVITE_INVALID");
});

test("SEC-11: invite to nonexistent account refused when identity check wired", async () => {
  const { service } = makeService({ defaultMaxMembers: 10 }, {
    accountExists: async (id: string) => id === "real-1",
  });
  const tenant = await service.createTenant("owner-1", school);
  await expectCode(
    service.inviteMember(tenant.id, "owner-1", "ghost-1", "member"),
    "MEMBER_NOT_FOUND",
  );
  const invite = await service.inviteMember(tenant.id, "owner-1", "real-1", "member");
  assert.equal(invite.status, "pending");
});

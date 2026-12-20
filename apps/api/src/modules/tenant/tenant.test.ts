import assert from "node:assert/strict";
import { test } from "node:test";
import { TenantError } from "./errors.js";
import { InMemoryTenantRepository } from "./memory-repository.js";
import { tenantRoutes } from "./routes.js";
import { TenantService } from "./service.js";

function makeService() {
  let seq = 0;
  const repo = new InMemoryTenantRepository();
  const service = new TenantService({
    repo,
    config: { rootDomain: "example.com", defaultMaxMembers: 3 },
    now: () => new Date("2026-12-20T00:00:00.000Z"),
    newId: () => `id-${++seq}`,
  });
  return { repo, service };
}

const school = { slug: "shikhor-academy", kind: "school", displayName: "শিখর একাডেমি" };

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
  await expectCode(service.activate(tenant.id, "owner-1"), "INVALID_TRANSITION");
  await service.submitForReview(tenant.id, "owner-1");
  const active = await service.activate(tenant.id, "owner-1");
  assert.equal(active.status, "active");
  await expectCode(service.submitForReview(tenant.id, "owner-1"), "INVALID_TRANSITION");
});

test("suspension preserves data, blocks context, reactivation restores status", async () => {
  const { service } = makeService();
  const tenant = await service.createTenant("owner-1", school);
  await service.submitForReview(tenant.id, "owner-1");
  await service.activate(tenant.id, "owner-1");
  await service.addMember(tenant.id, "owner-1", "member-1", "member");
  const suspended = await service.suspend(tenant.id, "owner-1");
  assert.equal(suspended.status, "suspended");
  assert.equal(suspended.memberCount, 2);
  await expectCode(service.switchContext("member-1", tenant.id), "TENANT_SUSPENDED");
  const restored = await service.reactivate(tenant.id, "owner-1");
  assert.equal(restored.status, "active");
  assert.equal((await service.switchContext("member-1", tenant.id)).role, "member");
});

test("members: duplicate, quota, and least-privilege permissions", async () => {
  const { service } = makeService();
  const tenant = await service.createTenant("owner-1", school); // maxMembers 3
  await service.addMember(tenant.id, "owner-1", "member-1", "member");
  await expectCode(
    service.addMember(tenant.id, "owner-1", "member-1", "member"),
    "MEMBER_DUPLICATE",
  );
  await expectCode(
    service.addMember(tenant.id, "member-1", "member-2", "member"),
    "PERMISSION_DENIED",
  );
  await service.addMember(tenant.id, "owner-1", "member-2", "viewer");
  await expectCode(
    service.addMember(tenant.id, "owner-1", "member-3", "viewer"),
    "QUOTA_EXCEEDED",
  );
  const context = await service.switchContext("member-2", tenant.id);
  assert.deepEqual([...context.permissions], ["tenant:read"]);
});

test("role changes: no self-escalation, no granting above own rank", async () => {
  const { service } = makeService();
  const tenant = await service.createTenant("owner-1", { ...school, maxMembers: 10 });
  await service.addMember(tenant.id, "owner-1", "admin-1", "admin");
  await service.addMember(tenant.id, "owner-1", "member-1", "member");
  await expectCode(
    service.changeRole(tenant.id, "admin-1", "admin-1", "owner"),
    "ESCALATION_BLOCKED",
  );
  await expectCode(
    service.changeRole(tenant.id, "admin-1", "member-1", "owner"),
    "ESCALATION_BLOCKED",
  );
  await expectCode(
    service.addMember(tenant.id, "admin-1", "member-9", "owner"),
    "ESCALATION_BLOCKED",
  );
  const changed = await service.changeRole(tenant.id, "admin-1", "member-1", "manager");
  assert.equal(changed.role, "manager");
});

test("last owner cannot be removed or demoted; a second owner unlocks it", async () => {
  const { service } = makeService();
  const tenant = await service.createTenant("owner-1", { ...school, maxMembers: 10 });
  await service.addMember(tenant.id, "owner-1", "admin-1", "admin");
  await expectCode(service.removeMember(tenant.id, "owner-1", "owner-1"), "LAST_OWNER");
  await expectCode(
    service.changeRole(tenant.id, "admin-1", "owner-1", "admin"),
    "ESCALATION_BLOCKED", // admin cannot touch owner rank at all
  );
  await service.addMember(tenant.id, "owner-1", "owner-2", "owner");
  await service.changeRole(tenant.id, "owner-2", "owner-1", "admin");
  assert.equal((await service.switchContext("owner-1", tenant.id)).role, "admin");
});

test("context switch revalidates: removed member is denied", async () => {
  const { service } = makeService();
  const tenant = await service.createTenant("owner-1", school);
  await service.addMember(tenant.id, "owner-1", "member-1", "member");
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
  await service.addMember(b.id, "owner-2", "owner-1", "viewer");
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
    assert.equal(route.permission, "authenticated");
  }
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

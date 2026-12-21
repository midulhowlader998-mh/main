import assert from "node:assert/strict";
import { test } from "node:test";
import { TenantError } from "./errors.ts";
import { InMemoryTenantRepository } from "./memory-repository.ts";
import { tenantRoutes } from "./routes.ts";
import { TenantService } from "./service.ts";

// Wave 30: GET /api/v1/tenants/platform-list — the platform-wide list
// behind platform.tenant.read (catalog grant with no route before).

function makeService() {
  let seq = 0;
  let clock = new Date("2026-12-20T00:00:00.000Z").getTime();
  const repo = new InMemoryTenantRepository();
  const service = new TenantService({
    repo,
    config: { rootDomain: "example.com", maxTenantsPerAccount: 50 },
    now: () => new Date(clock),
    newId: () => `id-${++seq}`,
  });
  return { repo, service, tick: () => { clock += 60_000; } };
}

const ops = { accountId: "ops-1", permissions: ["platform.tenant.read"] };
const superAdmin = {
  accountId: "root-1",
  permissions: [
    "platform.tenant.read", "platform.tenant.review",
    "platform.tenant.suspend", "platform.tenant.delete",
  ],
};
const reviewOnly = { accountId: "ops-2", permissions: ["platform.tenant.review"] };

async function expectCode(promise: Promise<unknown>, code: string, status: number) {
  await assert.rejects(promise, (err: unknown) => {
    assert.ok(err instanceof TenantError, `expected TenantError, got ${String(err)}`);
    assert.equal(err.code, code);
    assert.equal(err.status, status);
    assert.ok(err.messageBn.length > 0);
    return true;
  });
}

/** Three tenants, three owners, mixed kind/status, known member counts. */
async function seed() {
  const ctx = makeService();
  const { service, tick } = ctx;
  const school = await service.createTenant("owner-1", {
    slug: "shikhor-academy", kind: "school", displayName: "শিখর একাডেমি",
  });
  tick();
  const shop = await service.createTenant("owner-2", {
    slug: "bazaar-shop", kind: "shop", displayName: "বাজার শপ",
  });
  tick();
  const college = await service.createTenant("owner-3", {
    slug: "nagar-college", kind: "college", displayName: "নগর কলেজ",
  });
  // school: draft -> pending_review -> active; one extra member joins.
  await service.submitForReview(school.id, "owner-1");
  await service.activate(school.id, {
    accountId: "ops-1", permissions: ["platform.tenant.review"],
  });
  const invite = await service.inviteMember(school.id, "owner-1", "member-1", "member");
  await service.acceptInvite(invite.id, "member-1");
  // shop stays draft; college is suspended by platform ops.
  await service.suspend(college.id, {
    accountId: "ops-1", permissions: ["platform.tenant.suspend"],
  });
  return { ...ctx, school, shop, college };
}

test("route is declared once, gated on platform.tenant.read", () => {
  const { service } = makeService();
  const matches = tenantRoutes(service)
    .filter((r) => r.method === "GET" && r.path === "/api/v1/tenants/platform-list");
  assert.equal(matches.length, 1);
  assert.equal(matches[0].permission, "platform.tenant.read");
  // First-match router: the static segment must precede GET /tenants/:id,
  // or "platform-list" would be swallowed as a tenant id.
  const routes = tenantRoutes(service);
  const listAt = routes.findIndex((r) => r.path === "/api/v1/tenants/platform-list");
  const byIdAt = routes.findIndex(
    (r) => r.method === "GET" && r.path === "/api/v1/tenants/:id");
  assert.ok(listAt >= 0 && byIdAt > listAt);
});

test("ops with only platform.tenant.read lists every tenant, newest first", async () => {
  const { service, school, shop, college } = await seed();
  const result = await service.listTenantsForPlatform(ops);
  assert.equal(result.total, 3);
  assert.equal(result.limit, 50);
  assert.equal(result.offset, 0);
  assert.deepEqual(result.tenants.map((t) => t.id), [college.id, shop.id, school.id]);
  const byId = new Map(result.tenants.map((t) => [t.id, t]));
  assert.equal(byId.get(school.id)?.status, "active");
  assert.equal(byId.get(school.id)?.memberCount, 2);
  assert.equal(byId.get(shop.id)?.status, "draft");
  assert.equal(byId.get(shop.id)?.kind, "shop");
  assert.equal(byId.get(college.id)?.status, "suspended");
  assert.equal(byId.get(college.id)?.name, "নগর কলেজ");
});

test("super-admin grant set lists too; rows carry only safe fields", async () => {
  const { service } = await seed();
  const result = await service.listTenantsForPlatform(superAdmin);
  assert.equal(result.total, 3);
  for (const row of result.tenants) {
    assert.deepEqual(Object.keys(row).sort(), [
      "createdAt", "id", "kind", "maxMembers", "memberCount",
      "name", "slug", "status", "updatedAt",
    ]);
    const serialized = JSON.stringify(row);
    assert.ok(!serialized.includes("owner-"), "no creator/member account id");
    assert.ok(!serialized.includes("@"), "no email-shaped value");
  }
});

test("tenant owner/member without the platform grant gets 403, wrong grant too", async () => {
  const { service } = await seed();
  await expectCode(
    service.listTenantsForPlatform({ accountId: "owner-1", permissions: [] }),
    "PERMISSION_DENIED", 403);
  await expectCode(
    service.listTenantsForPlatform({ accountId: "member-1", permissions: [] }),
    "PERMISSION_DENIED", 403);
  // Holding a neighbouring platform grant is not holding this one.
  await expectCode(service.listTenantsForPlatform(reviewOnly), "PERMISSION_DENIED", 403);
  // Permission is checked before query validation: no probing oracle.
  await expectCode(
    service.listTenantsForPlatform(reviewOnly, { status: "bogus", limit: "abc" }),
    "PERMISSION_DENIED", 403);
});

test("route: anon 401, signed-in without grant 403, ops 200 with query strings", async () => {
  const { service } = await seed();
  const route = tenantRoutes(service)
    .find((r) => r.method === "GET" && r.path === "/api/v1/tenants/platform-list")!;
  const base = { params: {}, body: {}, requestId: "req-1" };
  await expectCode(
    route.handler({ ...base, accountId: undefined, platformPermissions: [] }),
    "UNAUTHENTICATED", 401);
  await expectCode(
    route.handler({ ...base, accountId: "owner-1", platformPermissions: [] }),
    "PERMISSION_DENIED", 403);
  // A permission smuggled in the body/query is never read.
  await expectCode(
    route.handler({
      ...base, accountId: "owner-1", platformPermissions: [],
      body: { platformPermissions: ["platform.tenant.read"] },
      query: { permission: "platform.tenant.read" },
    }),
    "PERMISSION_DENIED", 403);
  const ok = await route.handler({
    ...base, accountId: "ops-1",
    platformPermissions: ["platform.tenant.read"],
    query: { limit: "2", offset: "1" },
  });
  assert.equal(ok.status, 200);
  const body = ok.body as { tenants: unknown[]; total: number; limit: number; offset: number };
  assert.equal(body.total, 3);
  assert.equal(body.limit, 2);
  assert.equal(body.offset, 1);
  assert.equal(body.tenants.length, 2);
});

test("pagination pages are disjoint and total stays honest past the end", async () => {
  const { service } = await seed();
  const page1 = await service.listTenantsForPlatform(ops, { limit: 2, offset: 0 });
  const page2 = await service.listTenantsForPlatform(ops, { limit: 2, offset: 2 });
  assert.equal(page1.tenants.length, 2);
  assert.equal(page2.tenants.length, 1);
  assert.equal(page1.total, 3);
  assert.equal(page2.total, 3);
  const ids = [...page1.tenants, ...page2.tenants].map((t) => t.id);
  assert.equal(new Set(ids).size, 3);
  const past = await service.listTenantsForPlatform(ops, { limit: 2, offset: 99 });
  assert.deepEqual(past.tenants, []);
  assert.equal(past.total, 3);
});

test("status and kind filters narrow rows and total together", async () => {
  const { service, school, college } = await seed();
  const active = await service.listTenantsForPlatform(ops, { status: "active" });
  assert.deepEqual(active.tenants.map((t) => t.id), [school.id]);
  assert.equal(active.total, 1);
  const shops = await service.listTenantsForPlatform(ops, { kind: "shop" });
  assert.equal(shops.total, 1);
  assert.equal(shops.tenants[0].kind, "shop");
  const both = await service.listTenantsForPlatform(ops, {
    status: "suspended", kind: "college",
  });
  assert.deepEqual(both.tenants.map((t) => t.id), [college.id]);
  const none = await service.listTenantsForPlatform(ops, {
    status: "active", kind: "shop",
  });
  assert.deepEqual(none.tenants, []);
  assert.equal(none.total, 0);
});

test("closed tenants stay visible to platform and filterable", async () => {
  const { service, shop } = await seed();
  await service.close(shop.id, "owner-2");
  const all = await service.listTenantsForPlatform(ops);
  assert.equal(all.total, 3);
  const closed = await service.listTenantsForPlatform(ops, { status: "closed" });
  assert.deepEqual(closed.tenants.map((t) => t.id), [shop.id]);
});

test("invalid filter/pagination values are 400, never silently coerced", async () => {
  const { service } = await seed();
  for (const query of [
    { status: "bogus" }, { kind: "bogus" }, { status: 1 },
    { limit: 0 }, { limit: 201 }, { limit: "abc" }, { limit: "1.5" },
    { limit: 2.5 }, { offset: -1 }, { offset: "-1" }, { offset: "x" },
  ]) {
    await expectCode(
      service.listTenantsForPlatform(ops, query), "VALIDATION_ERROR", 400);
  }
  // Boundary values pass.
  assert.equal((await service.listTenantsForPlatform(ops, { limit: 1 })).tenants.length, 1);
  assert.equal((await service.listTenantsForPlatform(ops, { limit: 200 })).total, 3);
});

test("empty platform answers an honest empty list", async () => {
  const { service } = makeService();
  assert.deepEqual(await service.listTenantsForPlatform(ops), {
    tenants: [], total: 0, limit: 50, offset: 0,
  });
});

test("kill switch off: mutations freeze, the platform read stays up", async () => {
  const { service } = await seed();
  service.killSwitch.set("module", false, { by: "ops-1", reason: "incident" });
  const result = await service.listTenantsForPlatform(ops);
  assert.equal(result.total, 3);
  await expectCode(
    service.createTenant("owner-9", {
      slug: "new-place", kind: "custom", displayName: "নতুন",
    }),
    "MODULE_DISABLED", 503);
});

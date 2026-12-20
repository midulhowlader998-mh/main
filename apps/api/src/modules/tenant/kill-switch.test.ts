import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { TenantError } from "./errors.ts";
import { InMemoryTenantRepository } from "./memory-repository.ts";
import { tenantRoutes } from "./routes.ts";
import { TenantService } from "./service.ts";

function makeService(deps: Record<string, unknown> = {}) {
  let seq = 0;
  const service = new TenantService({
    repo: new InMemoryTenantRepository(),
    config: { rootDomain: "example.com", maxTenantsPerAccount: 50 },
    now: () => new Date("2026-12-20T00:00:00.000Z"),
    newId: () => `id-${++seq}`,
    ...deps,
  } as never);
  return service;
}

const school = { slug: "shikhor-academy", kind: "school", displayName: "শিখর একাডেমি" };

async function expectDisabled(promise: Promise<unknown>) {
  await assert.rejects(promise, (err: unknown) => {
    assert.ok(err instanceof TenantError);
    assert.equal(err.code, "MODULE_DISABLED");
    assert.equal(err.status, 503);
    return true;
  });
}

test("creation off: new tenants blocked, existing tenant reads/context/export stay up", async () => {
  const service = makeService();
  const tenant = await service.createTenant("owner-1", school as never);
  service.killSwitch.set("creation", false, { by: "ops-1", reason: "slug squatting wave" });
  await expectDisabled(service.createTenant("owner-2",
    { ...school, slug: "another-school" } as never));
  assert.equal((await service.getTenant(tenant.id, "owner-1")).slug, "shikhor-academy");
  assert.equal((await service.switchContext("owner-1", tenant.id)).role, "owner");
  assert.ok(await service.exportTenant(tenant.id, "owner-1"));
  assert.equal((await service.listMyTenants("owner-1")).length, 1);
  service.killSwitch.set("creation", true, { by: "ops-1" });
  assert.ok((await service.createTenant("owner-2",
    { ...school, slug: "another-school" } as never)).id);
});

test("membership off: invites/role changes blocked, settings still work", async () => {
  const service = makeService();
  const tenant = await service.createTenant("owner-1", school as never);
  service.killSwitch.set("membership", false, { by: "ops-1", reason: "invite abuse" });
  await expectDisabled(service.inviteMember(tenant.id, "owner-1", "user-2", "member" as never));
  const updated = await service.updateSettings(tenant.id, "owner-1",
    { displayName: "নতুন নাম" } as never);
  assert.equal(updated.settings.displayName, "নতুন নাম");
});

test("module off blocks settings/transitions; actor/reason enforced", async () => {
  const service = makeService();
  const tenant = await service.createTenant("owner-1", school as never);
  assert.throws(
    () => service.killSwitch.set("module", false, { by: "ops-1" }),
    (err: unknown) => err instanceof TenantError && err.code === "VALIDATION_ERROR");
  service.killSwitch.set("module", false, { by: "ops-1", reason: "incident" });
  await expectDisabled(service.updateSettings(tenant.id, "owner-1",
    { displayName: "x" } as never));
  await assert.rejects(
    async () => service.submitForReview(tenant.id, "owner-1"),
    (err: unknown) => err instanceof TenantError && err.code === "MODULE_DISABLED");
  assert.equal((await service.getTenant(tenant.id, "owner-1")).status, "draft");
});

test("kill-switch routes: platform gates re-checked, persist hook rolls back on failure", async () => {
  const persisted: unknown[] = [];
  const service = makeService({
    onKillSwitchChange: async (record: unknown) => { persisted.push(record); },
  });
  const routes = tenantRoutes(service);
  const get = routes.find((r) => r.method === "GET" && r.path === "/api/v1/tenants/kill-switch")!;
  const post = routes.find((r) => r.method === "POST" && r.path === "/api/v1/tenants/kill-switch")!;
  assert.equal(get.permission, "platform.audit.read");
  assert.equal(post.permission, "platform.kill_switch.toggle");
  // Static route precedes GET /tenants/:id (first-match router).
  const getTenantIdx = routes.findIndex(
    (r) => r.method === "GET" && r.path === "/api/v1/tenants/:id");
  assert.ok(routes.indexOf(get) < getTenantIdx);

  const ctx = (over: Record<string, unknown> = {}) => ({
    params: {}, body: {}, accountId: "ops-1", requestId: "req-1",
    platformPermissions: ["platform.audit.read", "platform.kill_switch.toggle"],
    ...over,
  }) as never;
  await assert.rejects(
    post.handler(ctx({ platformPermissions: [], body: { flag: "creation", enabled: false, reason: "x" } })),
    (err: unknown) => err instanceof TenantError && err.code === "PERMISSION_DENIED");
  const result = await post.handler(ctx({
    body: { flag: "creation", enabled: false, reason: "freeze" },
  }));
  assert.equal(result.status, 200);
  assert.equal(service.killSwitch.flags.creation, false);
  assert.equal(persisted.length, 1, "flip persisted through the host hook");
  const snap = await get.handler(ctx());
  assert.equal((snap.body as { flags: { creation: boolean } }).flags.creation, false);

  const failing = makeService({
    onKillSwitchChange: async () => { throw new Error("db down"); },
  });
  const failPost = tenantRoutes(failing).find(
    (r) => r.method === "POST" && r.path === "/api/v1/tenants/kill-switch")!;
  await assert.rejects(failPost.handler(ctx({
    body: { flag: "creation", enabled: false, reason: "freeze" },
  })), /db down/);
  assert.equal(failing.killSwitch.flags.creation, true,
    "flag rolled back when persistence fails");
  assert.equal(failing.killSwitch.history.length, 0);
});

test("migration 0004: additive history, deny-all RLS, down drops only it", () => {
  const up = readFileSync(
    new URL("./migrations/0004_kill_switch_history.sql", import.meta.url), "utf8");
  const down = readFileSync(
    new URL("./migrations/0004_kill_switch_history.down.sql", import.meta.url), "utf8");
  assert.match(up, /CREATE TABLE tenant_kill_switch_history/);
  assert.match(up, /'module','creation','membership'/);
  assert.match(up, /FORCE ROW LEVEL SECURITY/);
  assert.doesNotMatch(up, /CREATE POLICY/);
  assert.match(down, /DROP TABLE IF EXISTS tenant_kill_switch_history/);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { InMemoryTenantRepository } from "../memory-repository.ts";
import { ROLE_PERMISSIONS } from "../types.ts";
import { MemoryTenantCreationStore } from "./memory-store.ts";
import { TenantCreationService } from "./service.ts";
import { tenantCreationRoutes } from "./routes.ts";

let seq = 0;
const key = () => `key-${String(++seq).padStart(16, "0")}`;

function setup(overrides: Record<string, unknown> = {}) {
  const repo = new InMemoryTenantRepository();
  const store = new MemoryTenantCreationStore(repo);
  const eligible = new Set(["owner-1", "owner-2", "owner-3"]);
  const service = new TenantCreationService({
    repo,
    store,
    accountEligible: (id: string) => eligible.has(id),
    ...overrides,
  } as never);
  return { repo, store, service, eligible };
}

const input = (slug: string, extra: Record<string, unknown> = {}) => ({
  slug,
  kind: "school",
  displayName: "আলো বিদ্যালয়",
  idempotencyKey: key(),
  ...extra,
});

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "NO_ERROR";
  } catch (err: any) {
    return err.code ?? err.message;
  }
}

test("create: owner-admin membership, seed, audit, draft status", async () => {
  const { repo, store, service } = setup();
  const result = await service.createTenant("owner-1", input("alo-school"));
  assert.equal(result.replayed, false);
  assert.equal(result.status, "draft");
  assert.equal(result.ownerRole, "owner");
  assert.equal(result.settings.locale, "bn");
  assert.equal(result.settings.timezone, "Asia/Dhaka");
  const membership = await repo.findMembership(result.tenantId, "owner-1");
  assert.equal(membership?.role, "owner");
  // Owner permissions are a superset of admin (মালিক-প্রশাসক).
  for (const p of ROLE_PERMISSIONS.admin) {
    assert.ok(ROLE_PERMISSIONS.owner.includes(p), p);
  }
  assert.deepEqual(
    result.seed.roles.map((r) => r.role),
    ["owner", "admin", "manager", "member", "viewer"]);
  assert.deepEqual(
    result.seed.roles[0]?.permissions, [...ROLE_PERMISSIONS.owner]);
  assert.ok(store.seedFor(result.tenantId));
  const audit = await store.listAuditRecords(result.tenantId);
  assert.equal(audit.length, 1);
  assert.equal(audit[0]?.event, "tenant.created");
  const view = await service.getCreatedTenant(result.tenantId, "owner-1");
  assert.equal(view.role, "owner");
});

test("non-member and unknown tenant are indistinguishable", async () => {
  const { service } = setup();
  const created = await service.createTenant("owner-1", input("alo-school"));
  assert.equal(
    await codeOf(service.getCreatedTenant(created.tenantId, "owner-2")),
    "TENANT_NOT_FOUND");
  assert.equal(
    await codeOf(service.getCreatedTenant("no-such-id", "owner-2")),
    "TENANT_NOT_FOUND");
});

test("idempotent replay: same key+data returns original, one tenant", async () => {
  const { repo, service } = setup();
  const body = input("alo-school");
  const first = await service.createTenant("owner-1", body);
  const second = await service.createTenant("owner-1", { ...body });
  assert.equal(second.replayed, true);
  assert.equal(second.tenantId, first.tenantId);
  assert.equal((await repo.listMembershipsForAccount("owner-1")).length, 1);
});

test("same key, different data conflicts; other account key is separate", async () => {
  const { service } = setup();
  const body = input("alo-school");
  await service.createTenant("owner-1", body);
  assert.equal(
    await codeOf(service.createTenant("owner-1",
      { ...body, slug: "other-school" })),
    "IDEMPOTENCY_CONFLICT");
  const other = await service.createTenant("owner-2",
    { ...body, slug: "other-school" });
  assert.equal(other.replayed, false);
});

test("concurrent same slug: exactly one wins, loser SUBDOMAIN_TAKEN", async () => {
  const { repo, service } = setup();
  const results = await Promise.allSettled([
    service.createTenant("owner-1", input("race-school")),
    service.createTenant("owner-2", input("race-school")),
    service.createTenant("owner-3", input("race-school")),
  ]);
  const ok = results.filter((r) => r.status === "fulfilled");
  const bad = results.filter((r) => r.status === "rejected") as
    PromiseRejectedResult[];
  assert.equal(ok.length, 1);
  assert.equal(bad.length, 2);
  for (const r of bad) assert.equal(r.reason.code, "SUBDOMAIN_TAKEN");
  assert.ok(await repo.findTenantBySlug("race-school"));
});

test("concurrent same key double-submit: one tenant, both succeed", async () => {
  const { repo, service } = setup();
  const body = input("double-school");
  const [a, b] = await Promise.all([
    service.createTenant("owner-1", body),
    service.createTenant("owner-1", { ...body }),
  ]);
  assert.equal(a.tenantId, b.tenantId);
  assert.equal((await repo.listMembershipsForAccount("owner-1")).length, 1);
});

test("concurrent creates cannot overshoot owned quota", async () => {
  const { repo, service } = setup({ config: { maxTenantsPerAccount: 2 } });
  const results = await Promise.allSettled(
    ["q-one", "q-two", "q-three", "q-four"].map((slug) =>
      service.createTenant("owner-1", input(slug))));
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 2);
  assert.equal((await repo.listMembershipsForAccount("owner-1")).length, 2);
});

test("lifetime cap stops create->close slug squatting", async () => {
  const { repo, service } = setup({
    config: { maxTenantsPerAccount: 5, maxLifetimeTenantsPerAccount: 2 },
  });
  for (const slug of ["life-one", "life-two"]) {
    const created = await service.createTenant("owner-1", input(slug));
    const tenant = await repo.findTenantById(created.tenantId);
    await repo.updateTenant({ ...tenant!, status: "closed" });
  }
  assert.equal(
    await codeOf(service.createTenant("owner-1", input("life-three"))),
    "QUOTA_EXCEEDED");
});

test("attempt rate limit counts failures, replay does not consume", async () => {
  const { service } = setup({ config: { maxAttemptsPerWindow: 3 } });
  const body = input("rate-school");
  await service.createTenant("owner-1", body);
  await service.createTenant("owner-1", { ...body }); // replay, free
  await codeOf(service.createTenant("owner-1", input("admin"))); // reserved
  await codeOf(service.createTenant("owner-1", input("rate-school")));
  // 1 completed + 1 rejected (slug taken) recorded; reserved-slug
  // validation fails before attempt recording. One more fits, then cap.
  await service.createTenant("owner-1", input("rate-two"));
  assert.equal(
    await codeOf(service.createTenant("owner-1", input("rate-three"))),
    "CREATION_RATE_LIMITED");
});

test("slug-check budget brakes enumeration", async () => {
  const { service } = setup({ config: { maxSlugChecksPerWindow: 2 } });
  assert.deepEqual(
    await service.checkSlugAvailable("owner-1", "free-school"),
    { slug: "free-school", available: true });
  await service.createTenant("owner-1", input("free-school"));
  assert.deepEqual(
    await service.checkSlugAvailable("owner-2", "free-school"),
    { slug: "free-school", available: false });
  await service.checkSlugAvailable("owner-1", "another-one");
  assert.equal(
    await codeOf(service.checkSlugAvailable("owner-1", "third-one")),
    "CREATION_RATE_LIMITED");
  assert.equal(
    await codeOf(service.checkSlugAvailable("owner-1", "admin")),
    "NAME_RESERVED");
});

test("ineligible/ghost account cannot create; missing port fails build", async () => {
  const { service } = setup();
  assert.equal(
    await codeOf(service.createTenant("ghost-9", input("ghost-school"))),
    "ACCOUNT_NOT_ELIGIBLE");
  assert.throws(
    () => new TenantCreationService({
      repo: new InMemoryTenantRepository(),
      store: new MemoryTenantCreationStore(new InMemoryTenantRepository()),
    } as never),
    /accountEligible/);
});

test("mass assignment and strict validation, no silent fallbacks", async () => {
  const { service } = setup();
  for (const extra of [
    { ownerAccountId: "owner-2" },
    { accountId: "owner-2" },
    { role: "owner" },
    { status: "active" },
    { id: "chosen-id" },
    { maxMembers: 999999 },
    { unknownField: true },
  ]) {
    assert.equal(
      await codeOf(service.createTenant("owner-1", input("valid-school", extra))),
      "VALIDATION_ERROR", JSON.stringify(extra));
  }
  assert.equal(await codeOf(service.createTenant("owner-1",
    input("valid-school", { locale: "fr" }))), "VALIDATION_ERROR");
  assert.equal(await codeOf(service.createTenant("owner-1",
    input("valid-school", { displayName: "   " }))), "VALIDATION_ERROR");
  assert.equal(await codeOf(service.createTenant("owner-1",
    input("valid-school", { displayName: "x".repeat(121) }))),
    "VALIDATION_ERROR");
  assert.equal(await codeOf(service.createTenant("owner-1",
    input("valid-school", { displayName: "স্কুল\u202eevil" }))),
    "VALIDATION_ERROR");
  assert.equal(await codeOf(service.createTenant("owner-1",
    input("valid-school", { displayName: "স্কুল\nনাম" }))),
    "VALIDATION_ERROR");
  assert.equal(await codeOf(service.createTenant("owner-1",
    input("valid-school", { timezone: "Mars/Olympus" }))),
    "SETTINGS_INVALID");
  assert.equal(await codeOf(service.createTenant("owner-1",
    input("valid-school", { brandColor: "red" }))), "SETTINGS_INVALID");
  assert.equal(await codeOf(service.createTenant("owner-1",
    input("valid-school", { kind: "castle" }))), "VALIDATION_ERROR");
  assert.equal(await codeOf(service.createTenant("owner-1",
    { ...input("valid-school"), idempotencyKey: "short" })),
    "VALIDATION_ERROR");
  assert.equal(await codeOf(service.createTenant("  ",
    input("valid-school"))), "VALIDATION_ERROR");
  // Reserved and look-alike slugs still refused by slug.ts.
  for (const slug of ["admin", "adm1n", "official-school", "student"]) {
    assert.equal(
      await codeOf(service.createTenant("owner-1", input(slug))),
      "NAME_RESERVED", slug);
  }
});

test("membership failure compensates: closed tenant, honest record", async () => {
  const repo = new InMemoryTenantRepository();
  const failingRepo = Object.create(repo) as InMemoryTenantRepository;
  failingRepo.insertMembership = async () => {
    throw new Error("disk on fire");
  };
  const store = new MemoryTenantCreationStore(failingRepo);
  const service = new TenantCreationService({
    repo: failingRepo,
    store,
    accountEligible: () => true,
  });
  const body = input("fail-school");
  assert.equal(
    await codeOf(service.createTenant("owner-1", body)), "CREATION_FAILED");
  const tenant = await repo.findTenantBySlug("fail-school");
  assert.equal(tenant?.status, "closed"); // no ownerless live tenant
  const status = await service.getCreationStatus(
    "owner-1", body.idempotencyKey);
  assert.equal(status.status, "failed");
  assert.match(status.failure ?? "", /slug not recycled/);
  // Same key returns the honest failure, never a silent second create.
  assert.equal(
    await codeOf(service.createTenant("owner-1", { ...body })),
    "CREATION_FAILED");
  // Another account cannot see this creation record.
  assert.equal(
    await codeOf(service.getCreationStatus("owner-2", body.idempotencyKey)),
    "CREATION_NOT_FOUND");
});

test("compensation failure is recorded orphaned, not hidden", async () => {
  const repo = new InMemoryTenantRepository();
  const failingRepo = Object.create(repo) as InMemoryTenantRepository;
  failingRepo.insertMembership = async () => { throw new Error("boom"); };
  failingRepo.updateTenant = async () => { throw new Error("boom2"); };
  const store = new MemoryTenantCreationStore(failingRepo);
  const service = new TenantCreationService({
    repo: failingRepo, store, accountEligible: () => true,
  });
  const body = input("orphan-school");
  assert.equal(
    await codeOf(service.createTenant("owner-1", body)), "CREATION_FAILED");
  const status = await service.getCreationStatus(
    "owner-1", body.idempotencyKey);
  assert.equal(status.status, "orphaned");
});

test("tenant id collision never overwrites an existing tenant", async () => {
  const repo = new InMemoryTenantRepository();
  const store = new MemoryTenantCreationStore(repo);
  const ids = ["fixed-id", "m-1", "a-1", "fixed-id", "m-2", "a-2"];
  let n = 0;
  const service = new TenantCreationService({
    repo, store, accountEligible: () => true,
    newId: () => ids[n++] ?? `id-${n}`,
  });
  const first = await service.createTenant("owner-1", input("first-school"));
  assert.equal(first.tenantId, "fixed-id");
  assert.equal(
    await codeOf(service.createTenant("owner-2", input("second-school"))),
    "CREATION_FAILED");
  const intact = await repo.findTenantById("fixed-id");
  assert.equal(intact?.slug, "first-school");
});

test("audit hook failure is reported, creation stands, outbox has record", async () => {
  const { store, service } = setup({
    onCreationEvent: () => { throw new Error("audit down"); },
  });
  const result = await service.createTenant("owner-1", input("audit-school"));
  assert.equal(result.auditHookDelivered, false);
  assert.equal((await store.listAuditRecords(result.tenantId)).length, 1);
});

test("kill switch stops creation", async () => {
  const { service } = setup({
    killSwitch: {
      assertEnabled: () => {
        const err: any = new Error("disabled");
        err.code = "MODULE_DISABLED";
        throw err;
      },
    },
  });
  assert.equal(
    await codeOf(service.createTenant("owner-1", input("kill-school"))),
    "MODULE_DISABLED");
});

test("routes: header key dedupes, replay is 200, body owner rejected", async () => {
  const { service } = setup();
  const routes = tenantCreationRoutes(service);
  const post = routes.find((r) => r.method === "POST")!;
  const ctx = (body: Record<string, unknown>) => ({
    params: {}, body, accountId: "owner-1", requestId: "r1",
    headers: { "idempotency-key": "header-key-123456" },
  }) as never;
  const body = { slug: "route-school", kind: "school", displayName: "রুট স্কুল" };
  const first = await post.handler(ctx(body));
  assert.equal(first.status, 201);
  const replay = await post.handler(ctx(body));
  assert.equal(replay.status, 200);
  assert.equal(
    (replay.body as any).tenantId, (first.body as any).tenantId);
  assert.equal(
    await codeOf(post.handler(ctx({ ...body, slug: "route-two",
      ownerAccountId: "owner-2" }))),
    "VALIDATION_ERROR");
  const noAccount = routes[0]!;
  assert.equal(await codeOf(noAccount.handler({
    params: {}, body, accountId: undefined, requestId: "r2",
  } as never)), "TENANT_ACCESS_DENIED");
});

test("membership/audit id collision never overwrites prior owner row", async () => {
  const repo = new InMemoryTenantRepository();
  const store = new MemoryTenantCreationStore(repo);
  const ids = ["t-1", "m-fixed", "a-1", "t-2", "m-fixed", "a-2",
               "t-3", "m-3", "a-1"];
  let n = 0;
  const service = new TenantCreationService({
    repo, store, accountEligible: () => true,
    newId: () => ids[n++] ?? `id-${n}`,
  });
  const first = await service.createTenant("owner-1", input("keep-school"));
  assert.equal(
    await codeOf(service.createTenant("owner-2", input("steal-school"))),
    "CREATION_FAILED");
  const intact = await repo.findMembership(first.tenantId, "owner-1");
  assert.equal(intact?.id, "m-fixed");
  assert.equal(intact?.role, "owner");
  assert.equal(await repo.findTenantBySlug("steal-school"), undefined);
  assert.equal(
    await codeOf(service.createTenant("owner-3", input("audit-steal"))),
    "CREATION_FAILED");
});

test("budget reservation failure blocks honestly, no tenant created", async () => {
  const repo = new InMemoryTenantRepository();
  const store = new MemoryTenantCreationStore(repo);
  store.reserveAttempt = async () => { throw new Error("attempt store down"); };
  const service = new TenantCreationService({
    repo, store, accountEligible: () => true,
  });
  assert.equal(
    await codeOf(service.createTenant("owner-1", input("book-school"))),
    "CREATION_FAILED");
  assert.equal(await repo.findTenantBySlug("book-school"), undefined);
});

test("route with missing/non-object body is validation, not a crash", async () => {
  const { service } = setup();
  const post = tenantCreationRoutes(service).find((r) => r.method === "POST")!;
  for (const body of [undefined, null, "text", [1, 2]]) {
    assert.equal(await codeOf(post.handler({
      params: {}, body, accountId: "owner-1", requestId: "r",
    } as never)), "VALIDATION_ERROR", String(body));
  }
});

test("uppercase brandColor hex is normalised to stored lowercase", async () => {
  const { service } = setup();
  const result = await service.createTenant("owner-1",
    input("color-school", { brandColor: "#AABBCC" }));
  assert.equal(result.settings.brandColor, "#aabbcc");
});

test("eligibility port throwing is a mapped honest failure", async () => {
  const { service } = setup({
    accountEligible: () => { throw new Error("identity down"); },
  });
  assert.equal(
    await codeOf(service.createTenant("owner-1", input("elig-school"))),
    "CREATION_FAILED");
});

test("replay answers under kill switch; new creation still blocked", async () => {
  let disabled = false;
  const { service } = setup({
    killSwitch: {
      assertEnabled: () => {
        if (disabled) {
          const err: any = new Error("disabled");
          err.code = "MODULE_DISABLED";
          throw err;
        }
      },
    },
  });
  const body = input("replay-school");
  const first = await service.createTenant("owner-1", body);
  disabled = true;
  const replay = await service.createTenant("owner-1", { ...body });
  assert.equal(replay.replayed, true);
  assert.equal(replay.tenantId, first.tenantId);
  assert.equal(
    await codeOf(service.createTenant("owner-1", input("new-school"))),
    "MODULE_DISABLED");
});

test("concurrent burst cannot pass the attempt budget (Security P2)", async () => {
  const { service } = setup({
    config: { maxAttemptsPerWindow: 3, maxSlugChecksPerWindow: 5 },
  });
  const checks = await Promise.allSettled(
    Array.from({ length: 60 }, (_, i) =>
      service.checkSlugAvailable("owner-1", `burst-${i}`)));
  assert.equal(checks.filter((r) => r.status === "fulfilled").length, 5);
  await service.createTenant("owner-2", input("taken-slug"));
  const creates = await Promise.allSettled(
    Array.from({ length: 40 }, () =>
      service.createTenant("owner-1", input("taken-slug"))));
  const codes = creates.map((r) =>
    r.status === "rejected" ? r.reason.code : "OK");
  assert.equal(codes.filter((c) => c === "SUBDOMAIN_TAKEN").length, 3);
  assert.equal(codes.filter((c) => c === "CREATION_RATE_LIMITED").length, 37);
});

test("lifetime cap survives ownership transfer + leaving (Security P2)", async () => {
  const { repo, service } = setup({
    config: { maxTenantsPerAccount: 5, maxLifetimeTenantsPerAccount: 2 },
  });
  for (const slug of ["squat-one", "squat-two"]) {
    const created = await service.createTenant("owner-1", input(slug));
    // Alt owner joins, creator leaves, tenant closes: history remains.
    await repo.insertMembership({
      id: `alt-${slug}`, tenantId: created.tenantId, accountId: "owner-2",
      role: "owner", createdAt: created.createdAt,
      updatedAt: created.createdAt,
    });
    await repo.deleteMembership(created.tenantId, "owner-1");
    const tenant = await repo.findTenantById(created.tenantId);
    await repo.updateTenant({ ...tenant!, status: "closed" });
  }
  assert.equal(
    await codeOf(service.createTenant("owner-1", input("squat-three"))),
    "QUOTA_EXCEEDED");
});

test("replay after removal returns snapshot, not live settings", async () => {
  const { repo, service } = setup();
  const body = input("snap-school");
  const first = await service.createTenant("owner-1", body);
  const tenant = await repo.findTenantById(first.tenantId);
  await repo.updateTenant({
    ...tenant!, status: "active",
    settings: { ...tenant!.settings, displayName: "বদলে যাওয়া নাম" },
  });
  await repo.deleteMembership(first.tenantId, "owner-1");
  const replay = await service.createTenant("owner-1", { ...body });
  assert.equal(replay.replayed, true);
  assert.equal(replay.settings.displayName, "আলো বিদ্যালয়");
  assert.equal(replay.status, "draft");
  assert.equal(replay.auditHookDelivered, null);
});

test("truthy non-boolean eligibility fails closed; slug-check gated", async () => {
  const { service } = setup({ accountEligible: () => "false" });
  assert.equal(
    await codeOf(service.createTenant("owner-1", input("truthy-school"))),
    "ACCOUNT_NOT_ELIGIBLE");
  const { service: svc2 } = setup();
  assert.equal(
    await codeOf(svc2.checkSlugAvailable("ghost-9", "free-name")),
    "ACCOUNT_NOT_ELIGIBLE");
});

test("unknown field name is not reflected; zero-width name refused", async () => {
  const { service } = setup();
  try {
    await service.createTenant("owner-1",
      input("field-school", { ["x".repeat(5000)]: 1 }));
    assert.fail("should throw");
  } catch (err: any) {
    assert.equal(err.details.field, "unknown");
  }
  assert.equal(await codeOf(service.createTenant("owner-1",
    input("field-school", { displayName: "স্কুল\u200bনাম" }))),
    "VALIDATION_ERROR");
});

test("legacy ownership floor holds under concurrency (Security variant)", async () => {
  const { repo, service } = setup({
    config: { maxTenantsPerAccount: 5, maxLifetimeTenantsPerAccount: 3 },
  });
  // Two legacy closed tenants owned, no creation records for them.
  for (const slug of ["legacy-one", "legacy-two"]) {
    await repo.insertTenant({
      id: `id-${slug}`, slug, kind: "school", status: "closed",
      suspendedFrom: undefined,
      settings: { displayName: slug, brandColor: "#14532d",
        locale: "bn", timezone: "Asia/Dhaka" },
      maxMembers: 100, createdByAccountId: "owner-1",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    await repo.insertMembership({
      id: `m-${slug}`, tenantId: `id-${slug}`, accountId: "owner-1",
      role: "owner", createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
  }
  const results = await Promise.allSettled(
    ["new-one", "new-two", "new-three", "new-four", "new-five"].map(
      (slug) => service.createTenant("owner-1", input(slug))));
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
});

test("double-submit with budget 1: twin replays, not rate-limited", async () => {
  const { service } = setup({ config: { maxAttemptsPerWindow: 1 } });
  const body = input("twin-school");
  const [a, b] = await Promise.allSettled([
    service.createTenant("owner-1", body),
    service.createTenant("owner-1", { ...body }),
  ]);
  // One creates; the other either replays or (if it reserved first
  // and the creator then replays) also succeeds with same tenant.
  const ok = [a, b].filter((r) => r.status === "fulfilled") as
    PromiseFulfilledResult<any>[];
  assert.equal(ok.length, 2);
  for (const r of ok) assert.equal(r.value.slug, "twin-school");
  const replay = await service.createTenant("owner-1", { ...body });
  assert.equal(replay.replayed, true);
});

test("insertTenant throw before landing: mapped error, honest record", async () => {
  const repo = new InMemoryTenantRepository();
  const failingRepo = Object.create(repo) as InMemoryTenantRepository;
  failingRepo.insertTenant = async () => { throw new Error("db down"); };
  const store = new MemoryTenantCreationStore(failingRepo);
  const service = new TenantCreationService({
    repo: failingRepo, store, accountEligible: () => true,
  });
  const body = input("nowrite-school");
  assert.equal(
    await codeOf(service.createTenant("owner-1", body)), "CREATION_FAILED");
  const status = await service.getCreationStatus(
    "owner-1", body.idempotencyKey);
  assert.equal(status.status, "failed");
  assert.equal(await repo.findTenantBySlug("nowrite-school"), undefined);
});

test("legacy + recorded disjoint sets sum toward lifetime cap", async () => {
  const { repo, service } = setup({
    config: { maxTenantsPerAccount: 5, maxLifetimeTenantsPerAccount: 3 },
  });
  for (const slug of ["old-one", "old-two"]) {
    await repo.insertTenant({
      id: `id-${slug}`, slug, kind: "school", status: "closed",
      suspendedFrom: undefined,
      settings: { displayName: slug, brandColor: "#14532d",
        locale: "bn", timezone: "Asia/Dhaka" },
      maxMembers: 100, createdByAccountId: "owner-1",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    await repo.insertMembership({
      id: `m-${slug}`, tenantId: `id-${slug}`, accountId: "owner-1",
      role: "owner", createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
  }
  const created = await service.createTenant("owner-1", input("new-one"));
  await repo.deleteMembership(created.tenantId, "owner-1");
  const tenant = await repo.findTenantById(created.tenantId);
  await repo.updateTenant({ ...tenant!, status: "closed" });
  assert.equal(
    await codeOf(service.createTenant("owner-1", input("new-two"))),
    "QUOTA_EXCEEDED");
});

test("quota fast-path twin commit replays instead of QUOTA_EXCEEDED", async () => {
  const repo = new InMemoryTenantRepository();
  const store = new MemoryTenantCreationStore(repo);
  // Twin commits during this request's eligibility wait, filling cap.
  let twin: Promise<unknown> | undefined;
  const service = new TenantCreationService({
    repo, store,
    config: { maxTenantsPerAccount: 1 },
    accountEligible: async () => {
      if (!twin) {
        twin = twinService.createTenant("owner-1", body);
        await twin;
      }
      return true;
    },
  });
  const twinService = new TenantCreationService({
    repo, store, accountEligible: () => true,
    config: { maxTenantsPerAccount: 1 },
  });
  const body = input("quota-twin");
  const result = await service.createTenant("owner-1", body);
  assert.equal(result.replayed, true);
  assert.equal(result.slug, "quota-twin");
});

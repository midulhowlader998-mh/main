/**
 * Steps 46-50 reserved-names wiring: the joint service mounted as
 * { service, routes, assertAllowed, checker }, fail-closed on an
 * empty/broken catalog and on store failure, ops permission from
 * the session resolver only (body by/permission never honoured).
 * In-memory store; live PostgreSQL (migration reserved-names/0001)
 * is not proven here.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createReservedNamesWiring } from "../wiring-steps-0046-0050.js";

const OPS = "ops-account";
const resolvePlatformPermissions = (accountId) =>
  accountId === OPS
    ? ["platform.reserved_names.manage", "platform.audit.read"]
    : [];

function route(routes, method, path) {
  const found = routes.find((r) => r.method === method && r.path === path);
  assert.ok(found, `route ${method} ${path} exists`);
  return found;
}

test("routes table shape: 4 routes, declared permissions", () => {
  const { routes, service } = createReservedNamesWiring({
    resolvePlatformPermissions,
  });
  assert.equal(routes.length, 4);
  assert.deepEqual(
    routes.map((r) => `${r.method} ${r.path} ${r.permission}`),
    [
      "POST /api/v1/reserved-names/check authenticated",
      "GET /api/v1/reserved-names platform.reserved_names.manage",
      "POST /api/v1/reserved-names/dynamic platform.reserved_names.manage",
      "DELETE /api/v1/reserved-names/dynamic/:name platform.reserved_names.manage",
    ]);
  assert.equal(service.snapshot().available, true);
  assert.ok(service.snapshot().staticCount >= 200);
});

test("assertAllowed gates all three contexts with one list", async () => {
  const { assertAllowed } = createReservedNamesWiring();
  // wallet/smtp/ns1 passed tenant+handle paths before this wiring.
  for (const context of ["subdomain", "handle"]) {
    for (const name of ["wallet", "smtp", "ns1", "admin123", "support-team",
      "officialbd", "adimn"]) {
      await assert.rejects(
        assertAllowed(context, name),
        (err) => err.code === "NAME_RESERVED" && err.status === 422,
        `${context}/${name}`);
    }
  }
  await assert.rejects(
    assertAllowed("institution", "Official Support"),
    (err) => err.code === "NAME_RESERVED");
  await assert.rejects(
    assertAllowed("institution", "অফিসিয়াল সাপোর্ট"),
    (err) => err.code === "NAME_RESERVED");
  assert.equal(await assertAllowed("subdomain", "alo-school"), "alo-school");
  assert.equal(await assertAllowed("handle", "alo_school"), "alo_school");
  assert.equal(
    await assertAllowed("institution", "সবুজ বিদ্যালয়"), "সবুজ বিদ্যালয়");
  await assert.rejects(
    assertAllowed("subdomain", "-bad-"),
    (err) => err.code === "VALIDATION_ERROR" && err.status === 400);
});

test("checker matches the subdomain reservedChecker contract", async () => {
  const { checker } = createReservedNamesWiring();
  assert.deepEqual(
    await checker({ name: "alo-school", context: "subdomain" }),
    { reserved: false, status: "allowed", normalized: "alo-school" });
  const blocked = await checker({ name: "admin", context: "subdomain" });
  assert.equal(blocked.reserved, true);
  assert.equal(blocked.matched, undefined); // matched word never leaks
  const invalid = await checker({ name: "-bad-", context: "handle" });
  assert.equal(invalid.reserved, true); // never waved through
  await assert.rejects(
    checker({ name: "alo", context: "bogus" }),
    (err) => err.code === "RESERVED_LIST_UNAVAILABLE" && err.status === 503);
});

test("empty catalog fails closed everywhere, never fail-open", async () => {
  const wiring = createReservedNamesWiring({
    catalogOverride: [],
    resolvePlatformPermissions,
  });
  assert.equal(wiring.service.snapshot().available, false);
  for (const context of ["subdomain", "handle", "institution"]) {
    await assert.rejects(
      wiring.assertAllowed(context, "alo-school"),
      (err) => err.code === "RESERVED_LIST_UNAVAILABLE" && err.status === 503,
      context);
    await assert.rejects(
      wiring.checker({ name: "alo-school", context }),
      (err) => err.status === 503, context);
  }
  const check = route(wiring.routes, "POST", "/api/v1/reserved-names/check");
  const res = await check.handler({
    accountId: "user-1",
    body: { context: "subdomain", name: "alo-school" },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, "unavailable"); // approved nothing
});

test("store failure fails closed with 503, not allowed", async () => {
  const brokenStore = {
    listDynamic: async () => { throw new Error("db down"); },
    addDynamicWithAudit: async () => { throw new Error("db down"); },
    removeDynamicWithAudit: async () => { throw new Error("db down"); },
    listAudit: async () => { throw new Error("db down"); },
  };
  const wiring = createReservedNamesWiring({ store: brokenStore });
  await assert.rejects(
    wiring.assertAllowed("subdomain", "alo-school"),
    (err) => err.code === "RESERVED_LIST_UNAVAILABLE" && err.status === 503);
  await assert.rejects(
    wiring.checker({ name: "alo-school", context: "subdomain" }),
    (err) => err.status === 503);
});

test("check route: authenticated, public verdict hides matched/category", async () => {
  const { routes } = createReservedNamesWiring({ resolvePlatformPermissions });
  const check = route(routes, "POST", "/api/v1/reserved-names/check");
  const anon = await check.handler({
    body: { context: "subdomain", name: "alo-school" },
  });
  assert.equal(anon.status, 403);
  const res = await check.handler({
    accountId: "user-1",
    body: { context: "handle", name: "wallet" },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.status, "reserved");
  assert.equal("matched" in res.body, false);
  assert.equal("category" in res.body, false);
  assert.ok(res.body.message.en && res.body.message.bn);
  const smuggled = await check.handler({
    accountId: "user-1",
    body: { context: "handle", name: "alo", permission: "platform.audit.read" },
  });
  assert.equal(smuggled.status, 400); // unknown field rejected
});

test("ops routes: permission from session resolver only", async () => {
  const { routes } = createReservedNamesWiring({ resolvePlatformPermissions });
  const add = route(routes, "POST", "/api/v1/reserved-names/dynamic");
  const list = route(routes, "GET", "/api/v1/reserved-names");
  // Body/ctx claims gain nothing for a non-ops account.
  const forged = await add.handler({
    accountId: "user-1",
    platformPermissions: ["platform.reserved_names.manage"],
    body: {
      name: "brandx", category: "authority", contexts: [],
      reason: "brand protection", by: OPS,
      permission: "platform.reserved_names.manage",
    },
  });
  assert.equal(forged.status, 403); // permission gate runs before body
  const opsForged = await add.handler({
    accountId: OPS,
    body: {
      name: "brandx", category: "authority", contexts: [],
      reason: "x", by: "someone-else",
    },
  });
  assert.equal(opsForged.status, 400); // body by is an unknown field
  const forgedClean = await add.handler({
    accountId: "user-1",
    platformPermissions: ["platform.reserved_names.manage"],
    body: { name: "brandx", category: "authority", contexts: [], reason: "x" },
  });
  assert.equal(forgedClean.status, 403); // ctx claim overwritten by resolver
  assert.equal((await list.handler({ accountId: "user-1" })).status, 403);
  // Real ops account (resolver grants) works; actor is the session.
  const added = await add.handler({
    accountId: OPS,
    body: { name: "brandx", category: "authority", contexts: [], reason: "x" },
  });
  assert.equal(added.status, 201);
  assert.equal(added.body.conflicts, "not_checked"); // no port bound, honest
  const listed = await list.handler({ accountId: OPS });
  assert.equal(listed.status, 200);
  assert.equal(listed.body.dynamic.length, 1);
  assert.equal(listed.body.dynamic[0].addedBy, OPS);
  const removed = await route(
    routes, "DELETE", "/api/v1/reserved-names/dynamic/:name").handler({
    accountId: OPS,
    params: { name: "brandx" },
    body: { reason: "no longer needed" },
  });
  assert.equal(removed.status, 200);
});

test("resolver failure denies ops routes", async () => {
  const { routes } = createReservedNamesWiring({
    resolvePlatformPermissions: () => { throw new Error("rbac down"); },
  });
  const list = route(routes, "GET", "/api/v1/reserved-names");
  const res = await list.handler({
    accountId: OPS,
    platformPermissions: ["platform.audit.read"],
  });
  assert.equal(res.status, 403);
});

test("dynamic add through wiring blocks the checker immediately", async () => {
  const wiring = createReservedNamesWiring({ resolvePlatformPermissions });
  await route(wiring.routes, "POST", "/api/v1/reserved-names/dynamic")
    .handler({
      accountId: OPS,
      body: { name: "brandx", category: "authority", contexts: ["handle"], reason: "x" },
    });
  assert.equal(
    (await wiring.checker({ name: "brandx", context: "handle" })).reserved,
    true);
  assert.equal(
    (await wiring.checker({ name: "brandx", context: "subdomain" })).reserved,
    false); // scoped to handle only, honestly
});

test("bad deps are refused at construction", () => {
  assert.throws(
    () => createReservedNamesWiring({ resolvePlatformPermissions: "yes" }),
    TypeError);
  assert.throws(
    () => createReservedNamesWiring({ service: {} }),
    TypeError);
  assert.throws(
    () => createReservedNamesWiring({ db: {} }),
    TypeError);
});

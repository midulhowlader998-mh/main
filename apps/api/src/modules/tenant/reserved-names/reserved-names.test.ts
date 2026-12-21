import { test } from "node:test";
import assert from "node:assert/strict";
import {
  RESERVED_CATEGORIES,
  RESERVED_NAMES,
  ReservedNamesError,
  ReservedNamesService,
  catalogIntegrityOk,
} from "./index.ts";
import type { NameContext } from "./index.ts";

const svc = () => new ReservedNamesService();

async function statuses(
  service: ReservedNamesService,
  context: NameContext,
  names: string[],
): Promise<string[]> {
  const out: string[] = [];
  for (const name of names) out.push((await service.check(context, name)).status);
  return out;
}

test("catalog: union of the old lists, 7 categories, integrity gate", () => {
  assert.equal(RESERVED_NAMES.length, 260);
  assert.deepEqual(
    Object.fromEntries(
      Object.entries(RESERVED_CATEGORIES).map(([k, v]) => [k, v.length]),
    ),
    {
      systemPanels: 61, infrastructure: 50, authSecurity: 43, money: 19,
      authority: 55, roles: 7, systemPaths: 25,
    },
  );
  // Names the old 36-name tenant/handle lists missed are all present.
  for (const name of ["wallet", "smtp", "app", "graphql", "owner", "school"]) {
    assert.ok(RESERVED_NAMES.includes(name), name);
  }
  assert.equal(new Set(RESERVED_NAMES).size, RESERVED_NAMES.length);
  assert.equal(catalogIntegrityOk(), true);
  assert.equal(catalogIntegrityOk([]), false);
  assert.equal(catalogIntegrityOk(RESERVED_NAMES.slice(0, 100)), false);
});

test("every catalog name is reserved as subdomain and as handle", async () => {
  const service = svc();
  let checked = 0;
  for (const name of RESERVED_NAMES) {
    for (const context of ["subdomain", "handle"] as const) {
      const verdict = await service.check(context, name);
      assert.equal(verdict.status, "reserved", `${context}:${name}`);
      checked++;
    }
  }
  assert.equal(checked, 520);
});

test("one gate, one verdict: old divergence cases now agree", async () => {
  const service = svc();
  // Blocked in domains but allowed by tenant slug / identity handle before.
  for (const name of ["wallet", "smtp", "ns1", "12345", "xn--abc", "app"]) {
    assert.deepEqual(
      await statuses(service, "subdomain", [name]),
      ["reserved"], name);
    assert.deepEqual(
      await statuses(service, "handle", [name]),
      ["reserved"], name);
  }
  // Token impersonation blocked at the handle gate too now.
  assert.equal((await service.check("handle", "support_team")).status, "reserved");
  assert.equal((await service.check("handle", "official_school")).status, "reserved");
  assert.equal((await service.check("subdomain", "official-school")).status, "reserved");
  assert.equal((await service.check("subdomain", "school-admin")).status, "reserved");
  // Non-critical tokens stay allowed (documented divergence from old slug.ts).
  assert.equal((await service.check("subdomain", "student-school")).status, "allowed");
  assert.equal((await service.check("subdomain", "school-student")).status, "allowed");
});

test("lookalikes: leet, homoglyph, fullwidth, zero-width, transposition, vv", async () => {
  const service = svc();
  const reserved = [
    "adm1n", "0ps", "0fficial", "rnain", "admln", "adimn", "vvallet",
    "ａｄｍｉｎ", "аdmin", "ad\u200bmin", "a-d-m-i-n", "ADMIN", "Admin",
    "supp0rt", "5upport", "students", "admins",
  ];
  for (const name of reserved) {
    assert.equal(
      (await service.check("subdomain", name)).status, "reserved", name);
  }
  assert.equal((await service.check("handle", "0ps")).status, "reserved");
  assert.equal((await service.check("handle", "a_d_m_i_n")).status, "reserved");
});

test("embedded critical: digit/affix impersonation blocked, real words allowed", async () => {
  const service = svc();
  for (const name of [
    "admin123", "support24", "adm1n123", "officialbd", "supportteam",
    "myadmin", "theofficial", "adminsupport", "govbd",
  ]) {
    assert.equal(
      (await service.check("subdomain", name)).status, "reserved", name);
  }
  for (const name of [
    "badminton", "supportive", "administration", "greenfield",
    "riverdale", "green123", "school123", "alo-school", "green-teacher",
  ]) {
    assert.equal(
      (await service.check("subdomain", name)).status, "allowed", name);
  }
});

test("shape: invalid is invalid, reserved beats invalid, nothing rewritten", async () => {
  const service = svc();
  for (const name of ["", "ab", "-abc", "abc-", "a--b", "a b", "a.b", "a_b"]) {
    assert.equal(
      (await service.check("subdomain", name)).status, "invalid", name);
  }
  assert.equal((await service.check("subdomain", "x".repeat(41))).status, "invalid");
  assert.equal((await service.check("handle", "1abc")).status, "invalid");
  assert.equal((await service.check("handle", "ab")).status, "invalid");
  assert.equal((await service.check("handle", "a".repeat(31))).status, "invalid");
  assert.equal((await service.check("subdomain", 42 as never)).status, "invalid");
  assert.equal((await service.check("subdomain", null as never)).status, "invalid");
  const ok = await service.check("subdomain", "  Alo-School ");
  assert.equal(ok.status, "allowed");
  assert.equal(ok.normalized, "alo-school");
});

test("institution: authority impersonation blocked, descriptive names allowed", async () => {
  const service = svc();
  for (const name of [
    "Official Support", "MAIN Official", "UKEEA School",
    "অফিসিয়াল সাপোর্ট", "সরকারি বিদ্যালয়", "সহায়তা কেন্দ্র",
    "Government College", "Verified Academy", "0fficial School",
  ]) {
    assert.equal(
      (await service.check("institution", name)).status, "reserved", name);
  }
  for (const name of [
    "Main Street School", "Supportive Learning Centre", "সবুজ বিদ্যালয়",
    "Greenfield School", "Riverdale College", "আলো বিদ্যালয়",
  ]) {
    assert.equal(
      (await service.check("institution", name)).status, "allowed", name);
  }
  assert.equal((await service.check("institution", "")).status, "invalid");
  assert.equal((await service.check("institution", "!!!")).status, "invalid");
  assert.equal(
    (await service.check("institution", "x".repeat(121))).status, "invalid");
  assert.equal(
    (await service.check("institution", "Green\u202eSchool")).status, "invalid");
});

test("fail-closed: empty/truncated catalog approves nothing", async () => {
  for (const catalogOverride of [[], RESERVED_NAMES.slice(0, 50)]) {
    const service = new ReservedNamesService({ catalogOverride });
    assert.equal(service.snapshot().available, false);
    for (const context of ["subdomain", "handle", "institution"] as const) {
      assert.equal(
        (await service.check(context, "greenfield")).status, "unavailable");
    }
    await assert.rejects(
      service.assertAllowed("subdomain", "greenfield"),
      (err: unknown) =>
        err instanceof ReservedNamesError &&
        err.code === "RESERVED_LIST_UNAVAILABLE" && err.status === 503,
    );
  }
});

test("assertAllowed: normalized name or honest bilingual error", async () => {
  const service = svc();
  assert.equal(await service.assertAllowed("subdomain", "Alo-School"), "alo-school");
  assert.equal(await service.assertAllowed("handle", "Green_Teacher"), "green_teacher");
  await assert.rejects(service.assertAllowed("subdomain", "admin"), (err: unknown) => {
    assert.ok(err instanceof ReservedNamesError);
    assert.equal(err.code, "NAME_RESERVED");
    assert.equal(err.status, 422);
    assert.match(err.messageBn, /সংরক্ষিত/);
    // The matched word is not leaked in details.
    assert.deepEqual(err.details, { field: "subdomain" });
    return true;
  });
  await assert.rejects(
    service.assertAllowed("handle", "a b"),
    (err: unknown) =>
      err instanceof ReservedNamesError && err.code === "VALIDATION_ERROR",
  );
});

test("public check: rate-limited, matched word never returned", async () => {
  let now = new Date("2026-12-21T00:00:00Z");
  const service = new ReservedNamesService({
    checkLimit: 3, checkWindowMs: 60_000, now: () => now,
  });
  const verdict = await service.checkPublic("acct-1", "subdomain", "admin");
  assert.equal(verdict.status, "reserved");
  assert.deepEqual(Object.keys(verdict).sort(), ["context", "message", "status"]);
  assert.match(verdict.message!.bn, /সংরক্ষিত/);
  await service.checkPublic("acct-1", "subdomain", "greenfield");
  await service.checkPublic("acct-1", "subdomain", "riverdale");
  await assert.rejects(
    service.checkPublic("acct-1", "subdomain", "alo-school"),
    (err: unknown) =>
      err instanceof ReservedNamesError && err.code === "RESERVED_RATE_LIMITED",
  );
  // Another actor and a later window are unaffected.
  assert.equal(
    (await service.checkPublic("acct-2", "subdomain", "alo-school")).status,
    "allowed");
  now = new Date(now.getTime() + 61_000);
  assert.equal(
    (await service.checkPublic("acct-1", "subdomain", "alo-school")).status,
    "allowed");
});

test("dynamic list: add, conflict scan, idempotent, remove, audit, static locked", async () => {
  const service = new ReservedNamesService({
    listExistingNames: (context) =>
      context === "subdomain"
        ? ["greenbrand", "alo-school", "admin"]
        : context === "handle"
          ? ["greenbrand_fan"]
          : ["Greenbrand School"],
  });
  assert.equal((await service.check("subdomain", "greenbrand")).status, "allowed");
  const added = await service.addDynamic({
    name: "Greenbrand", by: "ops-1", reason: "brand protection",
  });
  assert.equal(added.duplicate, false);
  assert.deepEqual(added.conflicts, [
    { context: "subdomain", name: "greenbrand" },
    { context: "institution", name: "Greenbrand School" },
  ]);
  // Existing names are reported, not revoked; new checks are refused
  // at every gate, lookalikes included.
  assert.equal((await service.check("subdomain", "greenbrand")).status, "reserved");
  assert.equal((await service.check("handle", "greenbrand")).status, "reserved");
  assert.equal((await service.check("subdomain", "greenbrnad")).status, "reserved");
  assert.equal(
    (await service.check("institution", "Greenbrand School")).status, "reserved");

  const again = await service.addDynamic({
    name: "greenbrand", by: "ops-1", reason: "brand protection",
  });
  assert.equal(again.duplicate, true);
  assert.equal((await service.auditLog()).length, 1);

  await assert.rejects(
    service.removeDynamic({ name: "admin", by: "ops-1", reason: "cleanup" }),
    (err: unknown) =>
      err instanceof ReservedNamesError &&
      err.code === "STATIC_NAME_NOT_REMOVABLE",
  );
  const removed = await service.removeDynamic({
    name: "greenbrand", by: "ops-1", reason: "brand released",
  });
  assert.ok(removed.version > added.version);
  assert.equal((await service.check("subdomain", "greenbrand")).status, "allowed");
  assert.equal((await service.auditLog()).length, 2);
  await assert.rejects(
    service.removeDynamic({ name: "greenbrand", by: "ops-1", reason: "again" }),
    (err: unknown) =>
      err instanceof ReservedNamesError &&
      err.code === "DYNAMIC_NAME_NOT_FOUND",
  );
});

test("dynamic list: actor/reason/category/context validation, scoped contexts", async () => {
  const service = svc();
  await assert.rejects(
    service.addDynamic({ name: "brandx", by: "", reason: "r" }),
    (err: unknown) =>
      err instanceof ReservedNamesError && err.code === "ACTOR_REQUIRED");
  await assert.rejects(
    service.addDynamic({ name: "brandx", by: "ops-1", reason: " " }),
    (err: unknown) =>
      err instanceof ReservedNamesError && err.code === "REASON_REQUIRED");
  await assert.rejects(
    service.addDynamic({
      name: "brandx", by: "ops-1", reason: "r", category: "nope",
    }),
    (err: unknown) =>
      err instanceof ReservedNamesError && err.code === "VALIDATION_ERROR");
  await assert.rejects(
    service.addDynamic({
      name: "brandx", by: "ops-1", reason: "r", contexts: ["nope"],
    }),
    (err: unknown) =>
      err instanceof ReservedNamesError && err.code === "VALIDATION_ERROR");
  await assert.rejects(
    service.addDynamic({ name: "bad name!", by: "ops-1", reason: "r" }),
    (err: unknown) =>
      err instanceof ReservedNamesError && err.code === "VALIDATION_ERROR");
  // No existing-names port: conflicts honestly not_checked.
  const added = await service.addDynamic({
    name: "brandx", by: "ops-1", reason: "r", contexts: ["handle"],
  });
  assert.equal(added.conflicts, "not_checked");
  assert.equal((await service.check("handle", "brandx")).status, "reserved");
  assert.equal((await service.check("subdomain", "brandx")).status, "allowed");
  const snap = service.snapshot();
  assert.equal(snap.staticCount, 260);
  assert.equal(snap.dynamicCount, 1);
});

test("parallel add of the same name: one write, one audit, one duplicate", async () => {
  const service = svc();
  const [a, b] = await Promise.all([
    service.addDynamic({ name: "racebrand", by: "ops-1", reason: "r" }),
    service.addDynamic({ name: "racebrand", by: "ops-2", reason: "r" }),
  ]);
  assert.equal([a.duplicate, b.duplicate].filter(Boolean).length, 1);
  assert.equal((await service.listDynamic()).length, 1);
  assert.equal((await service.auditLog()).length, 1);
  assert.equal((await service.check("subdomain", "racebrand")).status, "reserved");
});

test("store failure on add: nothing persisted, nothing claimed reserved", async () => {
  const failingStore = {
    async listDynamic() { return []; },
    async addDynamicWithAudit() { throw new Error("db down"); },
    async removeDynamicWithAudit() { return false; },
    async listAudit() { return []; },
  };
  const service = new ReservedNamesService({ store: failingStore });
  await assert.rejects(
    service.addDynamic({ name: "brandq", by: "ops-1", reason: "r" }),
    /db down/,
  );
  assert.equal((await service.check("subdomain", "brandq")).status, "allowed");
  assert.equal(service.snapshot().dynamicCount, 0);
});

test("ZWJ/ZWNJ cannot split a reserved word (Bangla authority included)", async () => {
  const service = svc();
  assert.equal(
    (await service.check("institution", "অফিসি\u200dয়াল সাপোর্ট")).status,
    "reserved");
  assert.equal(
    (await service.check("handle", "support\u200d_team")).status, "reserved");
  assert.equal(
    (await service.check("subdomain", "ad\u200dmin")).status, "reserved");
  // Legitimate Bangla names still pass.
  assert.equal(
    (await service.check("institution", "সবুজ বিদ্যালয়")).status, "allowed");
});

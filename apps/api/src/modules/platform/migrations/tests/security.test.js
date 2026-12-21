// Step 185: migration security -- every attack must be blocked.
import test from "node:test";
import assert from "node:assert/strict";
import { createMigrationService } from "../service.js";
import { createMigrationRoutes } from "../routes.js";

const NOW = Date.parse("2026-12-21T03:00:00Z");
const iso = (t) => new Date(t).toISOString();
const admin = { accountId: "admin-1", role: "platform_admin" };
const member = { accountId: "mem-1", role: "member" };
const tenantAdmin = { accountId: "ten-1", role: "tenant_admin",
  tenantId: "tenant-a" };
const expand = { id: "0001_add_email", phase: "standalone",
  sql: "CREATE TABLE widgets (id TEXT PRIMARY KEY);" };

function harness({ backup, runner } = {}) {
  const calls = [];
  const service = createMigrationService({
    now: () => NOW,
    runnerPort: { apply: async (input) => { calls.push(input);
      return runner ? runner(input)
        : { appliedNow: input.migrations.map((m) => m.id),
            rowsAffected: {} }; } },
    backupPort: backup === null ? null : { latestVerified: async () =>
      backup ?? { runId: "bk-1", status: "verified",
        verifiedAt: iso(NOW - 3600_000) } },
  });
  const attest = (scope, migrations) => {
    const { planHash } = service.plan(admin, { scope, migrations });
    return { planHash,
      review: { reviewerId: "arch-1", reviewerRole: "architect",
        decision: "approved", planHash, reviewedAt: iso(NOW - 60_000) },
      copyTest: { environment: "copy", result: "passed",
        testerId: "qa-1", planHash, testedAt: iso(NOW - 60_000) } };
  };
  return { service, calls, attest };
}

test("185 permission-table change undeclared is blocked", async () => {
  const { service, calls } = harness();
  const evil = { id: "0001_evil", phase: "standalone",
    sql: "UPDATE role_permissions SET allowed = TRUE;" };
  const plan = service.plan(admin, { scope: "rbac", migrations: [evil] });
  assert.ok(plan.blockers.some(
    (b) => b.kind === "permission-change-undeclared"));
  await assert.rejects(service.apply(admin,
    { scope: "rbac", migrations: [evil] }),
    (e) => e.code === "MIGRATION_BLOCKED");
  assert.equal(calls.length, 0);
});

test("185 declared permission change still needs Security review", async () => {
  const { service, calls, attest } = harness();
  const mig = { id: "0001_perm", phase: "standalone",
    permissionChange: true,
    sql: "CREATE TABLE permissions (id TEXT PRIMARY KEY);" };
  const a = attest("rbac", [mig]);
  await assert.rejects(service.apply(admin,
    { scope: "rbac", migrations: [mig], review: a.review,
      copyTest: a.copyTest }),
    (e) => e.details.blockers.some(
      (b) => b.kind === "security-review-missing-or-stale"));
  assert.equal(calls.length, 0);
  const run = await service.apply(admin, { scope: "rbac",
    migrations: [mig], review: a.review, copyTest: a.copyTest,
    securityReview: { reviewerId: "sec-1", reviewerRole: "security",
      decision: "approved", planHash: a.planHash,
      reviewedAt: iso(NOW - 60_000) } });
  assert.equal(run.status, "applied");
});

test("185 GRANT / role creation without declaration is blocked", () => {
  const { service } = harness();
  for (const sql of ["GRANT ALL ON widgets TO PUBLIC;",
                     "CREATE ROLE superuser2 LOGIN;",
                     "REVOKE SELECT ON users FROM main_app;"]) {
    const plan = service.plan(admin, { scope: "rbac",
      migrations: [{ id: "0001_x", phase: "standalone", sql }] });
    assert.ok(plan.blockers.some(
      (b) => b.kind === "permission-change-undeclared"), sql);
  }
});

test("185 destructive change without verified backup never runs", async () => {
  for (const backup of [null,
      { runId: "bk-1", status: "stored_unverified",
        verifiedAt: iso(NOW - 1000) },
      { runId: "bk-1", status: "verified",
        verifiedAt: iso(NOW - 48 * 3600_000) }, // stale
      { runId: "bk-1", status: "verified",
        verifiedAt: iso(NOW + 3600_000) }]) { // future-dated
    const { service, calls, attest } = harness({ backup });
    const a = attest("widgets", [expand]);
    await assert.rejects(service.apply(admin,
      { scope: "widgets", migrations: [expand],
        review: a.review, copyTest: a.copyTest }),
      (e) => ["BACKUP_NOT_VERIFIED", "MIGRATION_BLOCKED"].includes(e.code));
    assert.equal(calls.length, 0);
    assert.equal((await service.status(admin)).counts.applied, 0);
  }
});

test("185 untested migration cannot go straight to production", async () => {
  const { service, calls, attest } = harness();
  const a = attest("widgets", [expand]);
  // No copy test at all.
  await assert.rejects(service.apply(admin,
    { scope: "widgets", migrations: [expand], review: a.review }),
    (e) => e.details.blockers.some(
      (b) => b.kind === "copy-test-missing-or-stale"));
  // Copy test for different SQL (hash mismatch) does not count.
  await assert.rejects(service.apply(admin,
    { scope: "widgets", migrations: [expand], review: a.review,
      copyTest: { ...a.copyTest, planHash: "0".repeat(64) } }),
    (e) => e.code === "MIGRATION_BLOCKED");
  // Review by the applier themselves does not count.
  await assert.rejects(service.apply(admin,
    { scope: "widgets", migrations: [expand], copyTest: a.copyTest,
      review: { ...a.review, reviewerId: "admin-1" } }),
    (e) => e.details.blockers.some((b) => b.kind.endsWith("self-approval")));
  assert.equal(calls.length, 0);
});

test("185 DROP TABLE / TRUNCATE / secrets in SQL always block", () => {
  const { service } = harness();
  const cases = [
    ["DROP TABLE users;", "destructive-table-drop"],
    ["TRUNCATE users;", "destructive-table-drop"],
    ["INSERT INTO t VALUES ('admin@example.com');",
      "secret-or-personal-data-in-sql"],
    ["CREATE TABLE t (note TEXT DEFAULT 'password=hunter2');",
      "secret-or-personal-data-in-sql"],
  ];
  for (const [sql, kind] of cases) {
    const plan = service.plan(admin, { scope: "x",
      migrations: [{ id: "0001_x", phase: "standalone", sql }] });
    assert.ok(plan.blockers.some((b) => b.kind === kind), sql);
    assert.ok(!JSON.stringify(plan.blockers).includes("hunter2"));
  }
  // A comment mentioning DROP TABLE is not a statement.
  const ok = service.plan(admin, { scope: "x", migrations: [
    { id: "0001_x", phase: "standalone",
      sql: "-- never DROP TABLE here\nCREATE TABLE t (id TEXT);" }] });
  assert.equal(ok.ready, true);
});

test("185 hidden forms: DROP w/o COLUMN, RENAME, function body, DO", () => {
  const { service } = harness();
  const cases = [
    ["ALTER TABLE users DROP email;", "contract-in-expand"],
    ["ALTER TABLE users RENAME COLUMN email TO mail;",
      "rename-in-migration"],
    // Permission change hidden inside a trigger-function body.
    ["CREATE FUNCTION f() RETURNS trigger AS $$ BEGIN "
      + "UPDATE role_permissions SET allowed = TRUE; RETURN NEW; END; "
      + "$$ LANGUAGE plpgsql;", "permission-change-undeclared"],
    ["DO $$ BEGIN DROP TABLE users; END $$;", "dynamic-sql"],
  ];
  for (const [sql, kind] of cases) {
    const plan = service.plan(admin, { scope: "x", migrations: [
      { id: "0001_x", phase: "expand", subject: "users.email", sql }] });
    assert.ok(plan.blockers.some((b) => b.kind === kind), sql);
  }
  // A deny-list naming 'secret'/'password' is not a leaked secret,
  // and a plain trigger function is reviewable and allowed.
  const ok = service.plan(admin, { scope: "x", migrations: [
    { id: "0001_x", phase: "standalone",
      sql: "CREATE FUNCTION guard() RETURNS trigger AS $$ BEGIN "
        + "IF NEW.k IN ('password','secret','token') THEN "
        + "RAISE EXCEPTION 'no'; END IF; RETURN NEW; END; "
        + "$$ LANGUAGE plpgsql;" }] });
  assert.equal(ok.ready, true, JSON.stringify(ok.blockers));
});

test("185 member/tenant cannot read status or apply; query role ignored", async () => {
  const { service, attest } = harness();
  const handle = createMigrationRoutes(service);
  for (const actor of [member, tenantAdmin, null]) {
    const res = await handle({ method: "GET",
      path: "/api/admin/migrations/status", actor,
      query: { role: "platform_admin", tenantId: "tenant-a" } });
    assert.ok([401, 403].includes(res.status));
    assert.equal(res.body.data, undefined);
  }
  const a = attest("widgets", [expand]);
  for (const actor of [member, tenantAdmin,
      { accountId: "dev-1", role: "developer" },
      { accountId: "arch-1", role: "architect" }])
    await assert.rejects(service.apply(actor,
      { scope: "widgets", migrations: [expand],
        review: a.review, copyTest: a.copyTest }),
      (e) => e.code === "FORBIDDEN");
  assert.throws(() => service.plan(member,
    { scope: "widgets", migrations: [expand] }),
    (e) => e.code === "FORBIDDEN");
});

test("185 no HTTP write route: apply via API is impossible", async () => {
  const { service, calls } = harness();
  const handle = createMigrationRoutes(service);
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    const res = await handle({ method,
      path: "/api/admin/migrations/status", actor: admin, query: {} });
    assert.equal(res.status, 405);
  }
  const res = await handle({ method: "POST",
    path: "/api/admin/migrations/apply", actor: admin, query: {} });
  assert.equal(res.status, 404);
  assert.equal(calls.length, 0);
});

test("185 concurrent apply refused; audit carries no SQL or secrets", async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const { service, attest } = harness({
    runner: async (input) => { await gate;
      return { appliedNow: input.migrations.map((m) => m.id),
        rowsAffected: {} }; } });
  const a = attest("widgets", [expand]);
  const first = service.apply(admin, { scope: "widgets",
    migrations: [expand], review: a.review, copyTest: a.copyTest });
  await assert.rejects(service.apply(admin, { scope: "widgets",
    migrations: [expand], review: a.review, copyTest: a.copyTest }),
    (e) => e.code === "MIGRATION_IN_PROGRESS");
  release();
  assert.equal((await first).status, "applied");
  const auditText = JSON.stringify(service.auditEntries());
  assert.ok(!auditText.includes("CREATE TABLE"));
  assert.ok(!auditText.includes("bk-1"));
});

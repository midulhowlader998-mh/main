// Steps 181-184: migration gate main flow, screen/API, edge cases.
import test from "node:test";
import assert from "node:assert/strict";
import { createMigrationService } from "../service.js";
import { createMigrationRoutes } from "../routes.js";
import { screenForMigrationStatus, screenForReleaseResult,
  screenForMigrationLoading, screenForMigrationError } from "../screen.js";
import { checksumOf } from "../policy.js";

const NOW = Date.parse("2026-12-21T03:00:00Z");
const iso = (t) => new Date(t).toISOString();
const admin = { accountId: "admin-1", role: "platform_admin" };
const dev = { accountId: "dev-1", role: "developer" };

const expand = { id: "0001_add_email", phase: "standalone",
  sql: "CREATE TABLE widgets (id TEXT PRIMARY KEY);" };
const expandSubject = { id: "0002_expand_email", phase: "expand",
  subject: "users.email",
  sql: "ALTER TABLE users ADD COLUMN email TEXT;" };
const backfill = { id: "0003_backfill_email", phase: "backfill",
  subject: "users.email",
  sql: "UPDATE users SET email = legacy_email WHERE email IS NULL;",
  transform: { sourceRows: 10, expectedRows: 10 } };
const contract = { id: "0004_contract_email", phase: "contract",
  subject: "users.email",
  sql: "ALTER TABLE users ALTER COLUMN email SET NOT NULL;" };

function harness({ applied = [], runner, backup } = {}) {
  const calls = [];
  const service = createMigrationService({
    applied, now: () => NOW,
    runnerPort: runner === null ? null : { apply: async (input) => {
      calls.push(input);
      if (runner) return runner(input);
      return { appliedNow: input.migrations.map((m) => m.id),
        rowsAffected: Object.fromEntries(input.migrations
          .filter((m) => m.phase === "backfill")
          .map((m) => [m.id, m.transform.expectedRows])) };
    } },
    backupPort: backup === null ? null : { latestVerified: async () =>
      backup ?? { runId: "bk-1", status: "verified",
        verifiedAt: iso(NOW - 3600_000) } },
  });
  // Attestations for the exact plan, as Architect/QA would issue.
  const attest = (scope, migrations, environment = "production") => {
    const { planHash } = service.plan(admin,
      { scope, environment, migrations });
    return {
      review: { reviewerId: "arch-1", reviewerRole: "architect",
        decision: "approved", planHash, reviewedAt: iso(NOW - 60_000) },
      copyTest: { environment: "copy", result: "passed",
        testerId: "qa-1", planHash, testedAt: iso(NOW - 60_000) },
    };
  };
  return { service, calls, attest };
}
const appliedRow = (scope, m) => ({ scope, id: m.id,
  checksum: checksumOf(m.sql), phase: m.phase,
  subject: m.subject ?? null, appliedAt: iso(NOW - 86400_000) });

test("182 main flow: plan -> gates -> apply -> recorded status", async () => {
  const { service, calls, attest } = harness();
  const plan = service.plan(dev, { scope: "widgets",
    migrations: [expand] });
  assert.equal(plan.ready, true);
  assert.equal(plan.counts.pending, 1);
  assert.equal(plan.gates.backup, "not_checked"); // plan claims no gate
  const run = await service.apply(admin, { scope: "widgets",
    migrations: [expand], ...attest("widgets", [expand]) });
  assert.equal(run.status, "applied");
  assert.deepEqual(run.appliedNow, ["0001_add_email"]);
  assert.equal(run.backupRunId, "bk-1");
  assert.equal(run.reviewerId, "arch-1");
  assert.equal(calls.length, 1);
  const status = await service.status(admin);
  assert.equal(status.state, "up_to_date");
  assert.equal(status.counts.applied, 1);
  assert.equal(status.backup.state, "verified");
});

test("182 rerun is up-to-date: same migration never applies twice", async () => {
  const { service, calls, attest } = harness();
  await service.apply(admin, { scope: "widgets", migrations: [expand],
    ...attest("widgets", [expand]) });
  const again = await service.apply(admin, { scope: "widgets",
    migrations: [expand] }); // no gates needed: nothing changes
  assert.equal(again.status, "up-to-date");
  assert.equal(calls.length, 1); // runner not called again
});

test("182 expand+backfill one run, contract only in a later run", async () => {
  const { service, attest } = harness();
  const batch = [expandSubject, backfill];
  const run = await service.apply(admin, { scope: "users",
    migrations: batch, ...attest("users", batch) });
  assert.equal(run.status, "applied");
  const all = [expandSubject, backfill, contract];
  const run2 = await service.apply(admin, { scope: "users",
    migrations: all, precheck: { violations: 0, checkedAt: iso(NOW - 1000) },
    ...attest("users", all) });
  assert.deepEqual(run2.appliedNow, ["0004_contract_email"]);
  assert.equal(run2.counts.alreadyApplied, 2);
});

test("184 contract riding with expand/backfill is blocked, nothing changes", async () => {
  const { service, calls } = harness();
  await assert.rejects(
    service.apply(admin, { scope: "users",
      migrations: [expandSubject, backfill, contract] }),
    (e) => e.code === "MIGRATION_BLOCKED"
      && e.details.blockers.some((b) => b.kind === "phase-same-run"));
  assert.equal(calls.length, 0);
  const status = await service.status(admin);
  assert.equal(status.counts.applied, 0);
  assert.equal(status.counts.blockedRuns, 1); // blocked run on record
});

test("184 contract with old-data violations is blocked before runner", async () => {
  const applied = [appliedRow("users", expandSubject),
    appliedRow("users", backfill)];
  const { service, calls, attest } = harness({ applied });
  const all = [expandSubject, backfill, contract];
  await assert.rejects(
    service.apply(admin, { scope: "users", migrations: all,
      precheck: { violations: 3, checkedAt: iso(NOW - 1000) },
      ...attest("users", all) }),
    (e) => e.details.blockers.some(
      (b) => b.kind === "contract-precheck-failed"));
  assert.equal(calls.length, 0);
});

test("184 drift, unknown-applied, out-of-order and duplicates block", async () => {
  const drifted = { ...expand, sql: "CREATE TABLE widgets (id INT);" };
  const h1 = harness({ applied: [appliedRow("widgets", expand)] });
  assert.ok(h1.service.plan(admin, { scope: "widgets",
    migrations: [drifted] }).blockers
    .some((b) => b.kind === "checksum-drift"));
  const h2 = harness({ applied: [{ scope: "widgets", id: "0009_ghost",
    checksum: "x".repeat(64) }] });
  assert.ok(h2.service.plan(admin, { scope: "widgets",
    migrations: [expand] }).blockers
    .some((b) => b.kind === "unknown-applied"));
  const later = { id: "0002_later", phase: "standalone",
    sql: "CREATE TABLE gadgets (id TEXT);" };
  const h3 = harness({ applied: [appliedRow("widgets", later)] });
  assert.ok(h3.service.plan(admin, { scope: "widgets",
    migrations: [expand, later] }).blockers
    .some((b) => b.kind === "out-of-order"));
  const h4 = harness();
  const dup = h4.service.plan(admin, { scope: "widgets",
    migrations: [expand, expand] });
  assert.ok(dup.blockers.some((b) => b.kind === "duplicate-id"));
  assert.equal(dup.ready, false);
});

test("184 backfill reconciliation mismatch: failed, halted, then ack", async () => {
  const applied = [appliedRow("users", expandSubject)];
  const { service, attest } = harness({ applied,
    runner: (input) => ({ appliedNow: input.migrations.map((m) => m.id),
      rowsAffected: { "0003_backfill_email": 7 } }) }); // 3 records dropped
  const batch = [expandSubject, backfill];
  await assert.rejects(
    service.apply(admin, { scope: "users", migrations: batch,
      ...attest("users", batch) }),
    (e) => e.code === "MIGRATION_FAILED"
      && e.details.failed.kind === "reconciliation-mismatch"
      && e.details.failed.expectedRows === 10
      && e.details.failed.actualRows === 7);
  const status = await service.status(admin);
  assert.equal(status.state, "halted");
  assert.equal(status.counts.haltedScopes, 1);
  // Next apply refuses until an admin acknowledges with a note.
  await assert.rejects(
    service.apply(admin, { scope: "users", migrations: batch,
      ...attest("users", batch) }),
    (e) => e.code === "MIGRATION_HALTED");
  assert.throws(() => service.acknowledgeHalt(dev,
    { scope: "users", note: "checked on copy" }),
    (e) => e.code === "FORBIDDEN");
  service.acknowledgeHalt(admin,
    { scope: "users", note: "3 legacy rows investigated on copy" });
  assert.equal((await service.status(admin)).counts.haltedScopes, 0);
  assert.ok(service.alertEntries().some((a) => a.code === "MIGRATION_FAILED"));
});

test("184 mid-way runner failure: partial applied recorded, honest failed", async () => {
  const second = { id: "0002_second", phase: "standalone",
    sql: "CREATE TABLE gadgets (id TEXT);" };
  const { service, attest } = harness({
    runner: () => { const e = new Error("relation users row secret@x.com");
      e.report = { appliedNow: ["0001_add_email"],
        failed: { id: "0002_second", partialDdlPossible: false } };
      throw e; } });
  const batch = [expand, second];
  await assert.rejects(
    service.apply(admin, { scope: "widgets", migrations: batch,
      ...attest("widgets", batch) }),
    (e) => e.code === "MIGRATION_FAILED"
      && e.details.appliedNow.length === 1
      && !JSON.stringify(e.details).includes("secret@x.com"));
  const status = await service.status(admin);
  assert.equal(status.counts.applied, 1); // first really applied
  assert.equal(status.state, "halted");
  assert.ok(!JSON.stringify(service.auditEntries()).includes("secret"));
});

test("182 no runner wired: honest 503 blocked, never fake applied", async () => {
  const { service, attest } = harness({ runner: null });
  await assert.rejects(
    service.apply(admin, { scope: "widgets", migrations: [expand],
      ...attest("widgets", [expand]) }),
    (e) => e.code === "MIGRATION_RUNNER_NOT_CONFIGURED"
      && e.statusCode === 503);
  assert.equal((await service.status(admin)).counts.applied, 0);
});

test("183 status route + screens bn/en, empty/loading/error states", async () => {
  const { service, attest } = harness();
  const handle = createMigrationRoutes(service);
  let res = await handle({ method: "GET",
    path: "/api/admin/migrations/status", actor: admin, query: {} });
  assert.equal(res.status, 200);
  assert.equal(res.body.screen.state, "empty");
  assert.ok(res.body.screen.label.length > 0);
  await service.apply(admin, { scope: "widgets", migrations: [expand],
    ...attest("widgets", [expand]) });
  res = await handle({ method: "GET",
    path: "/api/admin/migrations/status", actor: admin,
    query: { locale: "en" } });
  assert.equal(res.body.screen.state, "up_to_date");
  assert.equal(res.body.screen.tone, "success");
  assert.equal(res.body.screen.backup.state, "verified");
  assert.equal(res.body.screen.rows.length, 1);
  assert.equal(res.body.screen.minTouchTargetPx, 44);
  const bn = screenForMigrationStatus(res.body.data, "bn");
  assert.notEqual(bn.label, res.body.screen.label);
  assert.equal(screenForMigrationLoading("bn").state, "loading");
  assert.equal(screenForMigrationError("NETWORK_UNREACHABLE").state, "offline");
  const failed = screenForReleaseResult(
    { status: "failed", counts: { planned: 2, applied: 1 },
      nextStep: { bn: "খ", en: "x" } }, "en");
  assert.equal(failed.tone, "danger");
  assert.equal(failed.role, "alert");
});

test("184 policy: NOT NULL without default, row-loss, phase misuse block", () => {
  const { service } = harness();
  const bad1 = { id: "0001_bad", phase: "expand", subject: "users.email",
    sql: "ALTER TABLE users ADD COLUMN email TEXT NOT NULL;" };
  assert.ok(service.plan(admin, { scope: "users", migrations: [bad1] })
    .blockers.some((b) => b.kind === "not-null-without-default"));
  const bad2 = { ...backfill, transform: { sourceRows: 10, expectedRows: 4 } };
  assert.ok(service.plan(admin, { scope: "users",
    migrations: [expandSubject, bad2] }).blockers
    .some((b) => b.kind === "invalid-migration"));
  const bad3 = { id: "0001_bad", phase: "expand", subject: "users.email",
    sql: "UPDATE users SET email = 'x';" };
  assert.ok(service.plan(admin, { scope: "users", migrations: [bad3] })
    .blockers.some((b) => b.kind === "data-write-in-expand"));
  const bad4 = { id: "0001_bad", phase: "backfill", subject: "users.email",
    sql: "UPDATE users SET email = legacy_email;",
    transform: { sourceRows: 1, expectedRows: 1 } };
  assert.ok(service.plan(admin, { scope: "users", migrations: [bad4] })
    .blockers.some((b) => b.kind === "backfill-without-expand"));
});

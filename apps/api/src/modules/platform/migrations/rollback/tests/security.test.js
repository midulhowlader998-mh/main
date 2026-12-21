// Step 190 Security: direct-API attacks against the rollback module
// — erasing ledger/audit via rollback, returning to a weaker
// permission shape, secrets in logs, unapproved execution, role and
// tenant spoofing, raw SQL injection through descriptors.
import test from "node:test";
import assert from "node:assert/strict";
import { createRollbackService, evaluateGate } from "../service.js";
import { createRollbackRoutes } from "../routes.js";

const admin = { accountId: "admin-1", role: "platform_admin" };
const qa = { accountId: "qa-1", role: "qa_engineer" };
const tenantAdmin = { accountId: "t-1", role: "tenant_admin" };
const HASH = "a".repeat(64);

const mig = (seq, over = {}) => ({
  version: `${String(seq).padStart(4, "0")}_change_${seq}`,
  sequence: seq, checksum: HASH, dataLossDeclared: true,
  changes: [{ kind: "add_index", target: "orders", dataLoss: "none" }],
  down: { ref: `down-${seq}`, checksum: "b".repeat(64),
    targets: ["orders"] },
  ...over,
});

function harness(over = {}) {
  const calls = { down: 0, audit: [] };
  const service = createRollbackService({
    backupPort: { async getArtifact(id) {
      return { id, verificationStatus: "passed", encrypted: true,
        checksum: "c".repeat(64), migrationVersion: "0002_change_2" };
    } },
    drillPort: { async run({ plan }) {
      return { appliedSteps: plan.steps.map((s) => s.version),
        countsBefore: { orders: 1 }, countsAfter: { orders: 1 },
        coreFlowOk: true };
    } },
    executorPort: {
      async applyDown() { calls.down += 1; },
      async restoreFromBackup() {},
      async verify({ plan }) {
        return { countsOk: true, coreFlowOk: true,
          currentVersion: plan.targetVersion };
      },
    },
    approvalPort: { async verify({ planHash }) {
      return over.approval ?? { approved: true, approverId: "arch-1",
        approverRole: "architect", planHash };
    } },
    auditPort: { async record(e) {
      if (over.auditFails) throw new Error("audit store gone");
      calls.audit.push(e.type);
    } },
  });
  return { service, calls };
}

async function drilled(service) {
  const plan = await service.planRollback(admin, {
    applied: [mig(1), mig(2)], targetVersion: "0001_change_1",
  });
  await service.drillRollback(qa,
    { planId: plan.id, environmentId: "copy-sec-1" });
  return plan;
}

test("threat: rollback cannot drop ledger/audit/permission tables", () => {
  for (const target of ["audit_log", "ledger_entries",
    "rbac_permissions", "schema_migrations", "user_roles"]) {
    const gate = evaluateGate(mig(1, {
      down: { ref: "down-1", checksum: "b".repeat(64),
        targets: [target] },
    }));
    assert.equal(gate.releasable, false, target);
    assert.ok(gate.blockers.includes("PROTECTED_TARGET"), target);
  }
  const up = evaluateGate(mig(1, {
    changes: [{ kind: "drop_table", target: "audit_log",
      dataLoss: "certain", rowsAtRisk: 1 }],
  }));
  assert.ok(up.blockers.includes("PROTECTED_TARGET"));
});

test("threat: returning to a weaker permission shape is blocked", () => {
  const viaChange = evaluateGate(mig(1, {
    changes: [{ kind: "add_column", target: "orders.note",
      dataLoss: "none", weakensPermissions: true }],
  }));
  assert.ok(viaChange.blockers.includes("PERMISSION_REGRESSION"));
  const viaDown = evaluateGate(mig(1, {
    down: { ref: "down-1", checksum: "b".repeat(64),
      targets: ["orders"], weakensPermissions: true },
  }));
  assert.ok(viaDown.blockers.includes("PERMISSION_REGRESSION"));
});

test("threat: execution without approval, self-approval, wrong plan", async () => {
  const noApproval = harness({ approval: { approved: false } }).service;
  const p1 = await drilled(noApproval);
  await assert.rejects(noApproval.executeRollback(admin,
    { planId: p1.id, approvalId: "ap-x" }),
    (e) => e.code === "APPROVAL_INVALID");

  const self = harness({ approval: { approved: true,
    approverId: "admin-1", approverRole: "platform_admin",
    planHash: undefined } }).service;
  // approver hash must match; rebuild with matching hash via wrapper
  const p2 = await drilled(self);
  await assert.rejects(self.executeRollback(admin,
    { planId: p2.id, approvalId: "ap-x" }),
    (e) => ["APPROVAL_INVALID", "SELF_APPROVAL_FORBIDDEN"].includes(e.code));

  const { service } = harness();
  const plan = await drilled(service);
  const run = await service.executeRollback(admin,
    { planId: plan.id, approvalId: "ap-1" });
  assert.equal(run.status, "succeeded");
  assert.equal(run.approvedBy, "arch-1");
  assert.notEqual(run.approvedBy, run.requestedBy);
});

test("threat: approval bound to another plan hash does not authorise", async () => {
  const { service, calls } = harness({ approval: { approved: true,
    approverId: "arch-1", approverRole: "architect",
    planHash: "f".repeat(64) } });
  const plan = await drilled(service);
  await assert.rejects(service.executeRollback(admin,
    { planId: plan.id, approvalId: "ap-other-plan" }),
    (e) => e.code === "APPROVAL_INVALID");
  assert.equal(calls.down, 0);
});

test("threat: self-approval with a valid hash is still forbidden", async () => {
  const calls = { down: 0 };
  const service = createRollbackService({
    drillPort: { async run({ plan }) {
      return { appliedSteps: plan.steps.map((s) => s.version),
        countsBefore: {}, countsAfter: {}, coreFlowOk: true };
    } },
    executorPort: { async applyDown() { calls.down += 1; },
      async verify({ plan }) {
        return { countsOk: true, coreFlowOk: true,
          currentVersion: plan.targetVersion };
      } },
    approvalPort: { async verify({ planHash }) {
      return { approved: true, approverId: "admin-1",
        approverRole: "platform_admin", planHash };
    } },
    auditPort: { async record() {} },
  });
  const plan = await drilled(service);
  await assert.rejects(service.executeRollback(admin,
    { planId: plan.id, approvalId: "ap-self" }),
    (e) => e.code === "SELF_APPROVAL_FORBIDDEN");
  assert.equal(calls.down, 0);
});

test("threat: no audit record, no execution", async () => {
  const { service, calls } = harness({ auditFails: true });
  const plan = await service.planRollback(admin, {
    applied: [mig(1), mig(2)], targetVersion: "0001_change_1",
  });
  await service.drillRollback(qa,
    { planId: plan.id, environmentId: "copy-sec-2" });
  await assert.rejects(service.executeRollback(admin,
    { planId: plan.id, approvalId: "ap-1" }),
    (e) => e.code === "AUDIT_UNAVAILABLE");
  assert.equal(calls.down, 0);
});

test("threat: role/tenant spoofing in body changes nothing", async () => {
  const { service } = harness();
  const handle = createRollbackRoutes(service);
  const plan = await drilled(service);
  const res = await handle({ method: "POST",
    path: `/api/admin/migrations/rollback/plans/${plan.id}/execute`,
    actor: tenantAdmin,
    body: { approvalId: "ap-1", role: "platform_admin",
      tenantId: "tenant-1", accountId: "admin-1" } });
  assert.equal(res.status, 403);
  const status = await handle({ method: "GET",
    path: "/api/admin/migrations/status", actor: tenantAdmin,
    query: { role: "platform_admin" } });
  assert.equal(status.status, 403);
  const anon = await handle({ method: "GET",
    path: "/api/admin/migrations/status", actor: null });
  assert.equal(anon.status, 401);
});

test("threat: raw SQL in a descriptor is dropped, never stored", async () => {
  const { service } = harness();
  const evil = mig(2, {
    sql: "DROP TABLE audit_log; --",
    downSql: "DROP TABLE ledger_entries",
    down: { ref: "down-2", checksum: "b".repeat(64),
      targets: ["orders"], sql: "DROP TABLE rbac_permissions" },
  });
  const plan = await service.planRollback(admin, {
    applied: [mig(1), evil], targetVersion: "0001_change_1",
  });
  const text = JSON.stringify(plan);
  assert.ok(!text.includes("DROP TABLE"));
  assert.ok(!("sql" in plan.steps[0]));
});

test("threat: secret-like waiver reason is rejected as incomplete", () => {
  const gate = evaluateGate(mig(1, {
    down: null, irreversible: true,
    waiver: { architectId: "arch-1",
      reason: "use password=hunter2 to restore manually please",
      restoreDecision: "restore_from_backup" },
  }));
  assert.equal(gate.releasable, false);
  assert.ok(gate.blockers.includes("DOWN_PATH_MISSING"));
});

test("threat: repeated execute attempts are rate limited", async () => {
  const { service } = harness();
  const plans = [];
  for (let i = 0; i < 11; i += 1) {
    const plan = await service.planRollback(admin, {
      applied: [mig(1), mig(2)], targetVersion: "0001_change_1",
    });
    await service.drillRollback(
      { accountId: `qa-${i}`, role: "qa_engineer" },
      { planId: plan.id, environmentId: "copy-sec-1" });
    plans.push(plan);
  }
  let limited = false;
  for (const plan of plans) {
    try {
      await service.executeRollback(admin,
        { planId: plan.id, approvalId: "ap-1" });
    } catch (e) {
      if (e.code === "RATE_LIMITED") limited = true;
    }
  }
  assert.equal(limited, true);
});

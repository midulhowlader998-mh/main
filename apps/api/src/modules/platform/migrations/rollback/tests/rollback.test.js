// Steps 186-189 QA: release gate, ordered plan, drill on a copy,
// approved execution, and every spec edge case (new data in a new
// field, constraint-blocked down, partial rollback, destructive
// rollback without backup, wrong order).
import test from "node:test";
import assert from "node:assert/strict";
import {
  createRollbackService, evaluateGate,
} from "../service.js";
import { createRollbackRoutes } from "../routes.js";

const admin = { accountId: "admin-1", role: "platform_admin" };
const architect = { accountId: "arch-1", role: "architect" };
const developer = { accountId: "dev-1", role: "developer" };
const qa = { accountId: "qa-1", role: "qa_engineer" };
const HASH = "a".repeat(64);

const mig = (seq, over = {}) => ({
  version: `${String(seq).padStart(4, "0")}_change_${seq}`,
  sequence: seq,
  checksum: HASH,
  dataLossDeclared: true,
  changes: [{ kind: "add_index", target: "orders", dataLoss: "none" }],
  down: { ref: `down-${seq}`, checksum: "b".repeat(64), targets: ["orders"] },
  ...over,
});

function harness(over = {}) {
  const calls = { down: [], restore: 0, audit: [] };
  const service = createRollbackService({
    backupPort: {
      async getArtifact(id) {
        return { id, verificationStatus: "passed", encrypted: true,
          checksum: "c".repeat(64),
          migrationVersion: over.backupVersion ?? "0003_change_3" };
      },
    },
    drillPort: {
      async run({ plan }) {
        return over.drillResult ?? {
          appliedSteps: plan.steps.map((s) => s.version),
          countsBefore: { orders: 100, users: 50 },
          countsAfter: { orders: 100, users: 50 },
          coreFlowOk: true,
        };
      },
    },
    executorPort: {
      async applyDown(step) {
        calls.down.push(step.version);
        if (over.failAt === step.version) {
          throw new Error("postgres://user:secret@host/db exploded");
        }
      },
      async restoreFromBackup() { calls.restore += 1; },
      async verify({ plan }) {
        return over.verifyResult ?? {
          countsOk: true, coreFlowOk: true,
          currentVersion: plan.targetVersion,
        };
      },
    },
    approvalPort: {
      async verify({ planHash }) {
        return over.approval ?? {
          approved: true, approverId: "arch-1",
          approverRole: "architect", planHash,
        };
      },
    },
    auditPort: {
      async record(event) {
        if (over.auditFails) throw new Error("audit down");
        calls.audit.push(event.type);
      },
    },
    ...over.service,
  });
  return { service, calls };
}

const applied3 = () => [mig(1), mig(2), mig(3)];

async function drilledPlan(service, input = {}) {
  const plan = await service.planRollback(admin, {
    applied: applied3(), targetVersion: "0001_change_1", ...input,
  });
  await service.drillRollback(qa,
    { planId: plan.id, environmentId: "copy-rollback-1" });
  return plan;
}

// --- 186/187 release gate ---
test("gate: reversible migration with down step is releasable", () => {
  const gate = evaluateGate(mig(1));
  assert.equal(gate.classification, "reversible");
  assert.equal(gate.releasable, true);
  assert.equal(gate.decision, "down_migration");
});

test("gate: no down path and no waiver blocks release", () => {
  const gate = evaluateGate(mig(1, { down: null }));
  assert.equal(gate.releasable, false);
  assert.ok(gate.blockers.includes("DOWN_PATH_MISSING"));
  assert.equal(gate.decision, "restore_from_backup");
});

test("gate: irreversible with architect waiver = restore decision", () => {
  const gate = evaluateGate(mig(1, {
    down: null, irreversible: true,
    waiver: { architectId: "arch-1",
      reason: "column data is merged and cannot be split again",
      restoreDecision: "restore_from_backup" },
  }));
  assert.equal(gate.releasable, true);
  assert.equal(gate.classification, "irreversible");
  assert.equal(gate.requiresBackup, true);
});

test("gate: waiver without reason or restore decision still blocks", () => {
  for (const waiver of [
    { architectId: "arch-1", reason: "short",
      restoreDecision: "restore_from_backup" },
    { architectId: "arch-1",
      reason: "a long enough written reason here",
      restoreDecision: "just_ship_it" },
    { reason: "a long enough written reason here",
      restoreDecision: "restore_from_backup" },
  ]) {
    const gate = evaluateGate(mig(1, { down: null, waiver }));
    assert.equal(gate.releasable, false);
  }
});

test("gate: undeclared data loss blocks; destructive up is not reversible", () => {
  assert.ok(evaluateGate(mig(1, { dataLossDeclared: false }))
    .blockers.includes("DATA_LOSS_UNDECLARED"));
  const gate = evaluateGate(mig(1, {
    changes: [{ kind: "drop_column", target: "orders.legacy_note",
      dataLoss: "certain", rowsAtRisk: 42 }],
  }));
  assert.equal(gate.classification, "irreversible");
  assert.equal(gate.releasable, false); // no waiver: down cannot undo it
  assert.deepEqual(gate.dataLoss[0].rowsAtRisk, 42);
});

test("edge 189: new data in a new field declared as no-loss is a mismatch", () => {
  const gate = evaluateGate(mig(1, {
    changes: [{ kind: "add_column", target: "orders.priority",
      dataLoss: "none", newRows: 500 }],
  }));
  assert.equal(gate.releasable, false);
  assert.ok(gate.blockers.includes("LOSS_DECLARATION_MISMATCH"));
  assert.equal(gate.dataLoss[0].rowsAtRisk, 500);
  const honest = evaluateGate(mig(1, {
    changes: [{ kind: "add_column", target: "orders.priority",
      dataLoss: "certain", newRows: 500 }],
  }));
  assert.equal(honest.classification, "reversible_with_data_loss");
  assert.equal(honest.requiresBackup, true);
});

test("edge 189: constraint violations block the down step", () => {
  const gate = evaluateGate(mig(1, {
    changes: [{ kind: "add_constraint", target: "orders",
      dataLoss: "none", constraintViolations: 7 }],
  }));
  assert.equal(gate.releasable, false);
  assert.ok(gate.blockers.includes("CONSTRAINT_BLOCKS_ROLLBACK"));
});

// --- 187 plan ---
test("plan: exact reverse order from the top, hash-bound", async () => {
  const { service } = harness();
  const plan = await service.planRollback(architect, {
    applied: applied3(), targetVersion: "0001_change_1",
  });
  assert.deepEqual(plan.steps.map((s) => s.version),
    ["0003_change_3", "0002_change_2"]);
  assert.match(plan.planHash, /^[a-f0-9]{64}$/);
  assert.equal(plan.decision, "down_migration");
});

test("edge 189: wrong order, skipped step, unknown target rejected", async () => {
  const { service } = harness();
  await assert.rejects(service.planRollback(admin, {
    applied: applied3(), targetVersion: "0001_change_1",
    requestedVersions: ["0002_change_2", "0003_change_3"],
  }), (e) => e.code === "ORDER_VIOLATION");
  await assert.rejects(service.planRollback(admin, {
    applied: applied3(), targetVersion: "0001_change_1",
    requestedVersions: ["0003_change_3"],
  }), (e) => e.code === "ORDER_VIOLATION");
  await assert.rejects(service.planRollback(admin, {
    applied: applied3(), targetVersion: "0009_change_9",
  }), (e) => e.code === "TARGET_NOT_APPLIED");
  await assert.rejects(service.planRollback(admin, {
    applied: applied3(), targetVersion: "0003_change_3",
  }), (e) => e.code === "NOTHING_TO_ROLLBACK");
  await assert.rejects(service.planRollback(admin, {
    applied: [mig(2), mig(1)], targetVersion: null,
  }), (e) => e.code === "ORDER_VIOLATION");
});

test("edge 189: destructive rollback without verified backup is refused", async () => {
  const { service } = harness();
  const applied = [mig(1), mig(2), mig(3, {
    changes: [{ kind: "add_column", target: "orders.priority",
      dataLoss: "certain", newRows: 10 }],
  })];
  await assert.rejects(service.planRollback(admin, {
    applied, targetVersion: "0002_change_2",
  }), (e) => e.code === "BACKUP_REQUIRED");
  const plan = await service.planRollback(admin, {
    applied, targetVersion: "0002_change_2",
    backupArtifactId: "backup-2026-12-21",
  });
  assert.equal(plan.requiresBackup, true);
  assert.equal(plan.dataLoss[0].rowsAtRisk, 10);
});

test("plan: backup from another version or unverified is refused", async () => {
  const applied = [mig(1), mig(2), mig(3, {
    changes: [{ kind: "add_column", target: "orders.priority",
      dataLoss: "certain", newRows: 10 }],
  })];
  const wrong = harness({ backupVersion: "0002_change_2" }).service;
  await assert.rejects(wrong.planRollback(admin, {
    applied, targetVersion: "0002_change_2",
    backupArtifactId: "backup-1",
  }), (e) => e.code === "BACKUP_VERSION_MISMATCH");
  const unverified = createRollbackService({
    backupPort: { async getArtifact(id) {
      return { id, verificationStatus: "failed", encrypted: true,
        checksum: "x", migrationVersion: "0003_change_3" };
    } },
  });
  await assert.rejects(unverified.planRollback(admin, {
    applied, targetVersion: "0002_change_2", backupArtifactId: "backup-1",
  }), (e) => e.code === "BACKUP_NOT_VERIFIED");
});

test("plan: blocked step blocks the whole plan with named blockers", async () => {
  const { service } = harness();
  await assert.rejects(service.planRollback(admin, {
    applied: [mig(1), mig(2, { down: null }), mig(3)],
    targetVersion: "0001_change_1",
  }), (e) => e.code === "PLAN_BLOCKED"
    && e.details.blockers[0].version === "0002_change_2");
});

// --- 187/189 drill ---
test("drill: passed drill on a copy unlocks execution", async () => {
  const { service, calls } = harness();
  const plan = await drilledPlan(service);
  const after = service.getPlan(qa, plan.id);
  assert.equal(after.status, "drill_passed");
  assert.deepEqual(after.drill.checks,
    { order: true, counts: true, coreFlow: true });
  assert.ok(calls.audit.includes("rollback.drill_finished"));
});

test("drill: production environment names are refused", async () => {
  const { service } = harness();
  const plan = await service.planRollback(admin, {
    applied: applied3(), targetVersion: "0001_change_1",
  });
  for (const environmentId of ["prod", "production-main",
    "copy-prod-1", "live-db", "main"]) {
    await assert.rejects(service.drillRollback(qa,
      { planId: plan.id, environmentId }),
      (e) => e.code === "ENVIRONMENT_NOT_ISOLATED");
  }
});

test("drill: undeclared count loss or wrong order fails the drill", async () => {
  const lossy = harness({ drillResult: {
    appliedSteps: ["0003_change_3", "0002_change_2"],
    countsBefore: { orders: 100 }, countsAfter: { orders: 90 },
    coreFlowOk: true,
  } }).service;
  const plan = await lossy.planRollback(admin, {
    applied: applied3(), targetVersion: "0001_change_1",
  });
  const drilled = await lossy.drillRollback(qa,
    { planId: plan.id, environmentId: "drill-copy-9" });
  assert.equal(drilled.status, "drill_failed");
  assert.equal(drilled.drill.mismatches[0].reason, "undeclared_loss");
  await assert.rejects(lossy.executeRollback(admin,
    { planId: plan.id, approvalId: "ap-1" }),
    (e) => e.code === "DRILL_REQUIRED");
});

test("drill: no drill port is an honest 503, plan untouched", async () => {
  const service = createRollbackService({});
  const plan = await service.planRollback(admin, {
    applied: applied3(), targetVersion: "0001_change_1",
  });
  await assert.rejects(service.drillRollback(qa,
    { planId: plan.id, environmentId: "copy-1-abc" }),
    (e) => e.code === "DRILL_NOT_CONFIGURED" && e.statusCode === 503);
  assert.equal(service.getPlan(admin, plan.id).drill, null);
});

// --- 187 execute ---
test("execute: approved, drilled rollback succeeds only after verification", async () => {
  const { service, calls } = harness();
  const plan = await drilledPlan(service);
  const run = await service.executeRollback(admin, {
    planId: plan.id, approvalId: "ap-1",
    idempotencyKey: "exec-key-0001",
  });
  assert.equal(run.status, "succeeded");
  assert.deepEqual(calls.down, ["0003_change_3", "0002_change_2"]);
  assert.deepEqual(run.completedSteps, calls.down);
  assert.equal(run.verification.currentVersion, "0001_change_1");
  assert.ok(calls.audit.includes("rollback.execute_started"));
  assert.ok(calls.audit.includes("rollback.execute_finished"));
  // Idempotent replay does not run the down steps twice.
  const again = await service.executeRollback(admin, {
    planId: plan.id, approvalId: "ap-1",
    idempotencyKey: "exec-key-0001",
  });
  assert.equal(again.id, run.id);
  assert.equal(calls.down.length, 2);
});

test("execute: without a passed drill it never runs", async () => {
  const { service, calls } = harness();
  const plan = await service.planRollback(admin, {
    applied: applied3(), targetVersion: "0001_change_1",
  });
  await assert.rejects(service.executeRollback(admin,
    { planId: plan.id, approvalId: "ap-1" }),
    (e) => e.code === "DRILL_REQUIRED");
  assert.equal(calls.down.length, 0);
});

test("edge 189: partial rollback stops, reports half-state, no success", async () => {
  const { service } = harness({ failAt: "0002_change_2" });
  const plan = await drilledPlan(service);
  const run = await service.executeRollback(admin,
    { planId: plan.id, approvalId: "ap-1" });
  assert.equal(run.status, "partial_failed");
  assert.deepEqual(run.completedSteps, ["0003_change_3"]);
  assert.deepEqual(run.remainingSteps, ["0002_change_2"]);
  assert.equal(run.alert, true);
  assert.equal(run.guidance, "fix_forward_or_restore_from_backup");
  assert.ok(!JSON.stringify(run).includes("secret"));
  // The same plan cannot simply be re-run over a half-state.
  await assert.rejects(service.executeRollback(admin,
    { planId: plan.id, approvalId: "ap-2" }),
    (e) => e.code === "PLAN_ALREADY_EXECUTED");
});

test("execute: failed post-verification is not a success", async () => {
  const { service } = harness({ verifyResult: {
    countsOk: false, coreFlowOk: true,
    currentVersion: "0001_change_1",
  } });
  const plan = await drilledPlan(service);
  const run = await service.executeRollback(admin,
    { planId: plan.id, approvalId: "ap-1" });
  assert.equal(run.status, "verification_failed");
  assert.equal(run.alert, true);
});

test("execute: irreversible plan restores from backup, runs no down SQL", async () => {
  const { service, calls } = harness();
  const applied = [mig(1), mig(2), mig(3, {
    down: null, irreversible: true,
    changes: [{ kind: "drop_column", target: "orders.legacy",
      dataLoss: "certain", rowsAtRisk: 100 }],
    waiver: { architectId: "arch-1",
      reason: "merged column cannot be split back apart",
      restoreDecision: "restore_from_backup" },
  })];
  const plan = await service.planRollback(admin, {
    applied, targetVersion: "0002_change_2",
    backupArtifactId: "backup-2026-12-21",
  });
  assert.equal(plan.decision, "restore_from_backup");
  await service.drillRollback(qa,
    { planId: plan.id, environmentId: "copy-restore-1" });
  const run = await service.executeRollback(admin, {
    planId: plan.id, approvalId: "ap-1", acknowledgeDataLoss: true,
  });
  assert.equal(run.status, "succeeded");
  assert.equal(calls.restore, 1);
  assert.equal(calls.down.length, 0);
});

test("execute: data loss must be acknowledged explicitly", async () => {
  const { service } = harness();
  const applied = [mig(1), mig(2), mig(3, {
    changes: [{ kind: "add_column", target: "orders.priority",
      dataLoss: "certain", newRows: 10 }],
  })];
  const plan = await service.planRollback(admin, {
    applied, targetVersion: "0002_change_2",
    backupArtifactId: "backup-2026-12-21",
  });
  await service.drillRollback(qa,
    { planId: plan.id, environmentId: "copy-loss-1" });
  await assert.rejects(service.executeRollback(admin,
    { planId: plan.id, approvalId: "ap-1" }),
    (e) => e.code === "DATA_LOSS_NOT_ACKNOWLEDGED");
});

// --- 188 routes + screens ---
test("routes: status, gate, plan, drill, execute with bn screens", async () => {
  const { service } = harness();
  const handle = createRollbackRoutes(service);
  const empty = await handle({ method: "GET",
    path: "/api/admin/migrations/status", actor: admin });
  assert.equal(empty.status, 200);
  assert.equal(empty.body.screen.state, "empty");

  const gate = await handle({ method: "POST",
    path: "/api/admin/migrations/rollback/gate", actor: developer,
    body: { migration: mig(1), role: "platform_admin" } });
  assert.equal(gate.body.gate.releasable, true);

  const created = await handle({ method: "POST",
    path: "/api/admin/migrations/rollback/plans", actor: admin,
    body: { applied: applied3(), targetVersion: "0001_change_1",
      status: "executed", tenantId: "tenant-9" } });
  assert.equal(created.status, 201);
  assert.equal(created.body.plan.status, "planned"); // body status ignored
  assert.equal(created.body.screen.minTouchTargetPx, 44);
  assert.ok(created.body.screen.label.length > 0);

  const drilled = await handle({ method: "POST",
    path: `/api/admin/migrations/rollback/plans/${created.body.plan.id}/drill`,
    actor: qa, body: { environmentId: "copy-route-1" } });
  assert.equal(drilled.body.plan.status, "drill_passed");

  const executed = await handle({ method: "POST",
    path: `/api/admin/migrations/rollback/plans/${created.body.plan.id}/execute`,
    actor: admin, body: { approvalId: "ap-1" } });
  assert.equal(executed.body.run.status, "succeeded");
  assert.equal(executed.body.screen.tone, "success");

  const en = await handle({ method: "GET",
    path: "/api/admin/migrations/status", actor: admin,
    query: { locale: "en" } });
  assert.equal(en.body.screen.label, "Migration and rollback status");

  const unknown = await handle({ method: "GET",
    path: "/api/admin/migrations/nope", actor: admin });
  assert.equal(unknown.status, 404);
  const wrongMethod = await handle({ method: "DELETE",
    path: "/api/admin/migrations/status", actor: admin });
  assert.equal(wrongMethod.status, 405);
});

test("roles: developer gates, qa drills, only admin executes", async () => {
  const { service } = harness();
  assert.throws(() => service.evaluateReleaseGate(qa, mig(1)),
    (e) => e.code === "FORBIDDEN");
  const plan = await drilledPlan(service);
  await assert.rejects(service.executeRollback(architect,
    { planId: plan.id, approvalId: "ap-1" }),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => service.status(developer),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => service.status(null),
    (e) => e.code === "UNAUTHENTICATED");
});

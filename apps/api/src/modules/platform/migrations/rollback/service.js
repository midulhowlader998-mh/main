// Down migration / rollback (steps 186-190): a tested path back to the
// previous schema, and where that is impossible an honest decision to
// restore from backup — never a claim that a destructive change is
// reversible, never an untested rollback, never a drill on live data.
//
// Invariants (spec 186-190):
//   1. No down path => no release, unless an Architect waiver records
//      why and the decision is restore-from-backup.
//   2. What data a rollback loses is declared before it runs —
//      including new rows accumulated in new tables/columns.
//   3. After a rollback, counts and the core flow are re-verified;
//      success is derived from that verification, never asserted.
//   4. Rollback never deletes ledger/audit/permission records and
//      never reintroduces a weaker permission shape.
//   5. Rollback runs only in exact reverse order, top of stack first.
//
// Host ports (Coordinator wires the real ones; absent = honest 503):
//   backupPort.getArtifact(id)
//     -> { id, verificationStatus:"passed", encrypted:true, checksum,
//          migrationVersion } | null
//   drillPort.run({ plan, environmentId })
//     -> { appliedSteps:[version...], countsBefore:{t:n},
//          countsAfter:{t:n}, coreFlowOk:boolean }
//   executorPort.applyDown({ version, downRef, downChecksum })
//   executorPort.restoreFromBackup({ backupArtifactId, plan })
//   executorPort.verify({ plan })
//     -> { countsOk, coreFlowOk, currentVersion }
//   approvalPort.verify({ approvalId, planHash, requestedBy })
//     -> { approved:true, approverId, approverRole, planHash }
//   auditPort.record(event)   (required before any execution)
//
// Raw SQL is never accepted from a caller: a down step is a reviewed
// artifact reference + checksum. Port error text is never stored or
// returned (it may carry connection strings); only stable codes are.
import { createHash, randomUUID } from "node:crypto";
import { fail } from "./errors.js";

export const GATE_ROLES = Object.freeze(
  ["developer", "architect", "platform_admin"]);
export const PLAN_ROLES = Object.freeze(["architect", "platform_admin"]);
export const DRILL_ROLES = Object.freeze(["qa_engineer", "platform_admin"]);
export const EXECUTE_ROLE = "platform_admin";
export const APPROVER_ROLES = Object.freeze(["architect", "platform_admin"]);
export const READ_ROLES = Object.freeze(
  ["platform_admin", "architect", "qa_engineer", "security_auditor"]);

export const CHANGE_KINDS = Object.freeze([
  "add_table", "add_column", "add_index", "add_constraint",
  "drop_table", "drop_column", "rename_table", "rename_column",
  "alter_type", "backfill",
]);
const DESTRUCTIVE_UP = new Set(["drop_table", "drop_column", "alter_type"]);
// Rolling back an add_* drops the new shape (and any new data in it).
const DOWN_DROPS_SHAPE = new Set(["add_table", "add_column"]);
// A rollback must never be a way to erase the record of itself, the
// ledger, or the permission model (spec threat list, step 190).
const PROTECTED = /(^|_)(audit|ledger|permission|permissions|rbac|role|roles|schema_migrations|migration_runs)(_|$)/;

const VERSION = /^\d{4}_[a-z0-9][a-z0-9_]{2,80}$/;
const CHECKSUM = /^[a-f0-9]{16,128}$/i;
const TARGET = /^[a-z][a-z0-9_.]{0,120}$/;
const ARTIFACT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/;
const DRILL_ENV = /^(copy|drill)-[a-z0-9][a-z0-9-]{2,62}$/;
const FORBIDDEN_ENV = new Set(["prod", "production", "live", "main", "primary"]);
const SECRET_LIKE = /(password|passwd|secret|token|api[_-]?key)\s*[:=]/i;

const isCount = (v) => Number.isInteger(v) && v >= 0;
const clone = (v) => structuredClone(v);
const sha256 = (v) => createHash("sha256").update(v).digest("hex");

function actorOf(actor) {
  if (!actor || typeof actor.accountId !== "string" || !actor.accountId
      || typeof actor.role !== "string" || !actor.role) {
    fail("UNAUTHENTICATED");
  }
  return actor;
}
function requireRole(actor, roles) {
  const who = actorOf(actor);
  if (!roles.includes(who.role)) fail("FORBIDDEN");
  return who;
}

function cleanReason(reason) {
  if (typeof reason !== "string") return null;
  const text = reason.trim();
  if (text.length < 10 || text.length > 500 || SECRET_LIKE.test(text)) {
    return null;
  }
  return text;
}

// Validate + normalise one migration descriptor. Unknown fields are
// dropped on purpose: a caller cannot smuggle SQL, a status, a role
// or a tenant into the record.
export function normaliseMigration(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    fail("VALIDATION_FAILED");
  }
  const { version, sequence, checksum } = input;
  if (typeof version !== "string" || !VERSION.test(version)
      || !Number.isInteger(sequence) || sequence < 1
      || typeof checksum !== "string" || !CHECKSUM.test(checksum)
      || typeof input.dataLossDeclared !== "boolean"
      || !Array.isArray(input.changes) || input.changes.length === 0
      || input.changes.length > 200) {
    fail("VALIDATION_FAILED");
  }
  const changes = input.changes.map((c) => {
    if (!c || typeof c !== "object" || !CHANGE_KINDS.includes(c.kind)
        || typeof c.target !== "string" || !TARGET.test(c.target)
        || !["none", "possible", "certain"].includes(c.dataLoss)
        || (c.newRows !== undefined && !isCount(c.newRows))
        || (c.rowsAtRisk !== undefined && !isCount(c.rowsAtRisk))
        || (c.constraintViolations !== undefined
            && !isCount(c.constraintViolations))) {
      fail("VALIDATION_FAILED");
    }
    return {
      kind: c.kind,
      target: c.target,
      dataLoss: c.dataLoss,
      newRows: c.newRows ?? 0,
      rowsAtRisk: c.rowsAtRisk ?? 0,
      constraintViolations: c.constraintViolations ?? 0,
      weakensPermissions: c.weakensPermissions === true,
    };
  });
  let down = null;
  if (input.down !== null && input.down !== undefined) {
    const d = input.down;
    if (!d || typeof d !== "object"
        || typeof d.ref !== "string" || !ARTIFACT_ID.test(d.ref)
        || typeof d.checksum !== "string" || !CHECKSUM.test(d.checksum)
        || (d.targets !== undefined
            && (!Array.isArray(d.targets) || d.targets.length > 200
                || d.targets.some(
                  (t) => typeof t !== "string" || !TARGET.test(t))))) {
      fail("VALIDATION_FAILED");
    }
    down = {
      ref: d.ref,
      checksum: d.checksum.toLowerCase(),
      targets: [...(d.targets ?? [])],
      weakensPermissions: d.weakensPermissions === true,
    };
  }
  let waiver = null;
  if (input.waiver !== null && input.waiver !== undefined) {
    const w = input.waiver;
    waiver = {
      architectId: typeof w?.architectId === "string" ? w.architectId : null,
      reason: cleanReason(w?.reason),
      restoreDecision: w?.restoreDecision === "restore_from_backup"
        ? "restore_from_backup" : null,
    };
  }
  return {
    version, sequence, checksum: checksum.toLowerCase(),
    dataLossDeclared: input.dataLossDeclared,
    irreversible: input.irreversible === true,
    changes, down, waiver,
  };
}

// Release gate for one migration (steps 186/187): classification,
// blockers, declared losses. Pure — no port, no state.
export function evaluateGate(migrationInput) {
  const m = normaliseMigration(migrationInput);
  const blockers = [];
  const losses = [];

  if (!m.dataLossDeclared) blockers.push("DATA_LOSS_UNDECLARED");
  for (const c of m.changes) {
    // New data accumulated in a new shape is lost when the down step
    // drops that shape; declaring "none" then is a false declaration.
    const losesNewData = DOWN_DROPS_SHAPE.has(c.kind) && c.newRows > 0;
    if (losesNewData && c.dataLoss === "none") {
      blockers.push("LOSS_DECLARATION_MISMATCH");
    }
    if (c.dataLoss !== "none" || losesNewData) {
      losses.push({
        target: c.target, kind: c.kind,
        certainty: losesNewData ? "certain" : c.dataLoss,
        rowsAtRisk: Math.max(c.rowsAtRisk, losesNewData ? c.newRows : 0),
      });
    }
    if (DESTRUCTIVE_UP.has(c.kind) && PROTECTED.test(c.target)) {
      blockers.push("PROTECTED_TARGET");
    }
    if (c.weakensPermissions) blockers.push("PERMISSION_REGRESSION");
    if (c.constraintViolations > 0) {
      blockers.push("CONSTRAINT_BLOCKS_ROLLBACK");
    }
  }
  if (m.down) {
    if (m.down.weakensPermissions) blockers.push("PERMISSION_REGRESSION");
    if (m.down.targets.some((t) => PROTECTED.test(t))) {
      blockers.push("PROTECTED_TARGET");
    }
  }

  let classification;
  if (m.irreversible || !m.down) {
    classification = "irreversible";
    const waiverOk = m.waiver?.architectId && m.waiver?.reason
      && m.waiver?.restoreDecision === "restore_from_backup";
    if (!waiverOk) blockers.push("DOWN_PATH_MISSING");
  } else if (losses.length > 0
      || m.changes.some((c) => DESTRUCTIVE_UP.has(c.kind))) {
    // A destructive up change cannot be undone by a down step alone:
    // dropped data does not come back. Honest label, backup required.
    classification = m.changes.some((c) => DESTRUCTIVE_UP.has(c.kind))
      ? "irreversible" : "reversible_with_data_loss";
    if (classification === "irreversible") {
      const waiverOk = m.waiver?.architectId && m.waiver?.reason
        && m.waiver?.restoreDecision === "restore_from_backup";
      if (!waiverOk) blockers.push("DOWN_PATH_MISSING");
    }
  } else {
    classification = "reversible";
  }

  const uniqueBlockers = [...new Set(blockers)];
  return {
    version: m.version,
    sequence: m.sequence,
    classification,
    releasable: uniqueBlockers.length === 0,
    blockers: uniqueBlockers,
    dataLoss: losses,
    requiresBackup: classification !== "reversible",
    decision: classification === "irreversible"
      ? "restore_from_backup" : "down_migration",
    downRef: m.down?.ref ?? null,
    downChecksum: m.down?.checksum ?? null,
  };
}

// In-memory reference store; a PostgreSQL adapter implements the same
// interface (migration in ./migrations). Records are cloned in/out.
export function createMemoryRollbackStore() {
  const plans = new Map();
  const runs = new Map();
  return {
    savePlan(plan) { plans.set(plan.id, clone(plan)); },
    getPlan(id) {
      const p = plans.get(id);
      return p ? clone(p) : null;
    },
    listPlans() {
      return [...plans.values()]
        .sort((a, b) => b.createdAtMs - a.createdAtMs).map(clone);
    },
    saveRun(run) { runs.set(run.id, clone(run)); },
    getRun(id) {
      const r = runs.get(id);
      return r ? clone(r) : null;
    },
    listRuns() {
      return [...runs.values()]
        .sort((a, b) => b.startedAtMs - a.startedAtMs).map(clone);
    },
    findRunByIdempotency(requestedBy, key) {
      if (!key) return null;
      const r = [...runs.values()].find(
        (x) => x.requestedBy === requestedBy && x.idempotencyKey === key);
      return r ? clone(r) : null;
    },
  };
}

function publicPlan(p) {
  const { createdAtMs, ...rest } = p;
  return clone(rest);
}
function publicRun(r) {
  const { idempotencyKey, payloadHash, startedAtMs, ...rest } = r;
  return clone(rest);
}

export function createRollbackService({
  backupPort = null,
  drillPort = null,
  executorPort = null,
  approvalPort = null,
  auditPort = null,
  store = createMemoryRollbackStore(),
  now = () => Date.now(),
  maxAttemptsPerHour = 10,
} = {}) {
  const attempts = new Map(); // accountId -> [timestamps]
  let running = false;

  function rateLimit(accountId) {
    const t = now();
    const recent = (attempts.get(accountId) ?? [])
      .filter((x) => t - x < 3_600_000);
    if (recent.length >= maxAttemptsPerHour) fail("RATE_LIMITED");
    recent.push(t);
    attempts.set(accountId, recent);
  }

  async function audit(event) {
    if (!auditPort) return false;
    await auditPort.record(event);
    return true;
  }

  async function verifiedBackup(artifactId, currentVersion) {
    if (!artifactId) fail("BACKUP_REQUIRED");
    if (typeof artifactId !== "string" || !ARTIFACT_ID.test(artifactId)) {
      fail("VALIDATION_FAILED");
    }
    if (!backupPort) fail("BACKUP_NOT_CONFIGURED");
    let artifact;
    try {
      artifact = await backupPort.getArtifact(artifactId);
    } catch {
      fail("BACKUP_NOT_VERIFIED");
    }
    if (!artifact || artifact.id !== artifactId) fail("BACKUP_NOT_FOUND");
    if (artifact.verificationStatus !== "passed"
        || artifact.encrypted !== true
        || typeof artifact.checksum !== "string" || !artifact.checksum) {
      fail("BACKUP_NOT_VERIFIED");
    }
    if (artifact.migrationVersion !== currentVersion) {
      fail("BACKUP_VERSION_MISMATCH");
    }
    // Only the id is kept; the checksum itself is not echoed back.
    return { id: artifact.id, migrationVersion: artifact.migrationVersion };
  }

  return {
    // Step 187 main flow, part 1: the release gate.
    evaluateReleaseGate(actor, migration) {
      requireRole(actor, GATE_ROLES);
      return evaluateGate(migration);
    },

    // Step 187 main flow, part 2: an ordered, hash-bound plan.
    async planRollback(actor, {
      applied, targetVersion = null, backupArtifactId = null,
      requestedVersions = null,
    } = {}) {
      const who = requireRole(actor, PLAN_ROLES);
      if (!Array.isArray(applied) || applied.length === 0
          || applied.length > 1000) {
        fail("VALIDATION_FAILED");
      }
      const migrations = applied.map(normaliseMigration);
      const sequences = migrations.map((m) => m.sequence);
      const versions = migrations.map((m) => m.version);
      if (new Set(sequences).size !== sequences.length
          || new Set(versions).size !== versions.length
          || sequences.some((s, i) => i > 0 && s <= sequences[i - 1])) {
        fail("ORDER_VIOLATION");
      }
      const top = migrations[migrations.length - 1];
      let suffix;
      if (targetVersion === null) {
        suffix = migrations;
      } else {
        const idx = versions.indexOf(targetVersion);
        if (idx === -1) fail("TARGET_NOT_APPLIED");
        suffix = migrations.slice(idx + 1);
        if (suffix.length === 0) fail("NOTHING_TO_ROLLBACK");
      }
      // Exact reverse order, top first — a caller-supplied order that
      // skips or reorders a step is rejected, never silently fixed.
      const steps = [...suffix].reverse().map((m) => evaluateGate(m));
      if (requestedVersions !== null) {
        const expected = steps.map((s) => s.version);
        if (!Array.isArray(requestedVersions)
            || requestedVersions.length !== expected.length
            || requestedVersions.some((v, i) => v !== expected[i])) {
          fail("ORDER_VIOLATION");
        }
      }
      const blocked = steps.filter((s) => !s.releasable);
      if (blocked.length > 0) {
        fail("PLAN_BLOCKED", {
          blockers: blocked.map(
            (s) => ({ version: s.version, blockers: s.blockers })),
        });
      }
      const decision = steps.some((s) => s.decision === "restore_from_backup")
        ? "restore_from_backup" : "down_migration";
      const dataLoss = steps.flatMap(
        (s) => s.dataLoss.map((l) => ({ version: s.version, ...l })));
      const requiresBackup = decision === "restore_from_backup"
        || dataLoss.length > 0;
      const backup = requiresBackup
        ? await verifiedBackup(backupArtifactId, top.version)
        : (backupArtifactId
            ? await verifiedBackup(backupArtifactId, top.version) : null);

      const planHash = sha256(JSON.stringify({
        targetVersion, decision,
        backupArtifactId: backup?.id ?? null,
        steps: steps.map((s) => [s.version, s.classification,
          s.downRef, s.downChecksum]),
      }));
      const t = now();
      const plan = {
        id: randomUUID(),
        planHash,
        status: "planned",
        decision,
        fromVersion: top.version,
        targetVersion,
        steps: steps.map((s) => ({
          version: s.version, sequence: s.sequence,
          classification: s.classification, dataLoss: s.dataLoss,
          downRef: s.downRef, downChecksum: s.downChecksum,
        })),
        dataLoss,
        requiresBackup,
        backupArtifactId: backup?.id ?? null,
        drill: null,
        createdBy: who.accountId,
        createdByRole: who.role,
        createdAt: new Date(t).toISOString(),
        createdAtMs: t,
      };
      store.savePlan(plan);
      try {
        await audit({ type: "rollback.plan_created", planId: plan.id,
          planHash, decision, actorId: who.accountId });
      } catch { /* plan exists; audit gap is flagged on the record */
        plan.auditFailed = true;
        store.savePlan(plan);
      }
      return publicPlan(plan);
    },

    // Step 187/189: drill on a copy — counts reconciled against the
    // declared losses, core flow smoked, order checked exactly.
    async drillRollback(actor, { planId, environmentId } = {}) {
      const who = requireRole(actor, DRILL_ROLES);
      const plan = store.getPlan(planId);
      if (!plan) fail("PLAN_NOT_FOUND");
      if (plan.status === "executed" || plan.status === "partial_failed") {
        fail("PLAN_ALREADY_EXECUTED");
      }
      if (typeof environmentId !== "string" || !DRILL_ENV.test(environmentId)
          || environmentId.split("-").some((s) => FORBIDDEN_ENV.has(s))) {
        fail("ENVIRONMENT_NOT_ISOLATED");
      }
      if (!drillPort) fail("DRILL_NOT_CONFIGURED");
      rateLimit(`drill:${who.accountId}`);
      let result = null;
      let portFailed = false;
      try {
        result = await drillPort.run(
          { plan: publicPlan(plan), environmentId });
      } catch {
        portFailed = true; // raw port text is never recorded
      }
      const expectedOrder = plan.steps.map((s) => s.version);
      const lossTargets = new Set(plan.dataLoss.map((l) => l.target));
      const counts = (v) => v && typeof v === "object" && !Array.isArray(v)
        && Object.values(v).every(isCount);
      const mismatches = [];
      if (!portFailed && counts(result?.countsBefore)
          && counts(result?.countsAfter)) {
        const tables = new Set([...Object.keys(result.countsBefore),
          ...Object.keys(result.countsAfter)]);
        for (const table of tables) {
          const before = result.countsBefore[table];
          const after = result.countsAfter[table];
          if (before === undefined || after === undefined) {
            mismatches.push({ table, before: before ?? null,
              after: after ?? null, reason: "table_missing" });
          } else if (after > before) {
            mismatches.push({ table, before, after,
              reason: "count_increased" });
          } else if (after < before && !lossTargets.has(table)) {
            mismatches.push({ table, before, after,
              reason: "undeclared_loss" });
          }
        }
      }
      const checks = {
        order: !portFailed && Array.isArray(result?.appliedSteps)
          && result.appliedSteps.length === expectedOrder.length
          && result.appliedSteps.every((v, i) => v === expectedOrder[i]),
        counts: !portFailed && counts(result?.countsBefore)
          && counts(result?.countsAfter) && mismatches.length === 0,
        coreFlow: !portFailed && result?.coreFlowOk === true,
      };
      const passed = checks.order && checks.counts && checks.coreFlow;
      plan.drill = {
        status: passed ? "passed" : "failed",
        environmentId,
        planHash: plan.planHash,
        checks,
        mismatches,
        errorCode: portFailed ? "DRILL_PORT_FAILED" : null,
        drilledBy: who.accountId,
        drilledAt: new Date(now()).toISOString(),
      };
      plan.status = passed ? "drill_passed" : "drill_failed";
      store.savePlan(plan);
      try {
        await audit({ type: "rollback.drill_finished", planId: plan.id,
          planHash: plan.planHash, passed, actorId: who.accountId });
      } catch {
        plan.auditFailed = true;
        store.savePlan(plan);
      }
      return publicPlan(plan);
    },

    // Step 187 main flow, part 3: execute — approval-bound, drill-
    // bound, audited before it starts, verified after it ends.
    async executeRollback(actor, {
      planId, approvalId = null, idempotencyKey = null,
      acknowledgeDataLoss = false,
    } = {}) {
      const who = requireRole(actor, [EXECUTE_ROLE]);
      if (idempotencyKey !== null
          && (typeof idempotencyKey !== "string"
              || idempotencyKey.length < 8 || idempotencyKey.length > 128)) {
        fail("VALIDATION_FAILED");
      }
      const payloadHash = sha256(JSON.stringify(
        { planId, approvalId, acknowledgeDataLoss }));
      const existing = store.findRunByIdempotency(
        who.accountId, idempotencyKey);
      if (existing) {
        if (existing.payloadHash !== payloadHash) {
          fail("IDEMPOTENCY_CONFLICT");
        }
        return publicRun(existing);
      }
      const plan = store.getPlan(planId);
      if (!plan) fail("PLAN_NOT_FOUND");
      if (plan.status === "executed" || plan.status === "partial_failed"
          || plan.status === "verification_failed") {
        fail("PLAN_ALREADY_EXECUTED");
      }
      if (plan.drill?.status !== "passed"
          || plan.drill?.planHash !== plan.planHash) {
        fail("DRILL_REQUIRED");
      }
      if (plan.dataLoss.length > 0 && acknowledgeDataLoss !== true) {
        fail("DATA_LOSS_NOT_ACKNOWLEDGED");
      }
      if (!approvalPort) fail("APPROVAL_NOT_CONFIGURED");
      let approval = null;
      try {
        approval = await approvalPort.verify({
          approvalId, planHash: plan.planHash, requestedBy: who.accountId,
        });
      } catch {
        approval = null;
      }
      if (!approval || approval.approved !== true
          || approval.planHash !== plan.planHash
          || !APPROVER_ROLES.includes(approval.approverRole)
          || typeof approval.approverId !== "string"
          || !approval.approverId) {
        fail("APPROVAL_INVALID");
      }
      if (approval.approverId === who.accountId) {
        fail("SELF_APPROVAL_FORBIDDEN");
      }
      if (!executorPort) fail("EXECUTOR_NOT_CONFIGURED");
      if (!auditPort) fail("AUDIT_NOT_CONFIGURED");
      if (running) fail("ROLLBACK_ALREADY_RUNNING");
      rateLimit(`execute:${who.accountId}`);

      const t = now();
      const run = {
        id: randomUUID(),
        planId: plan.id,
        planHash: plan.planHash,
        decision: plan.decision,
        fromVersion: plan.fromVersion,
        targetVersion: plan.targetVersion,
        status: "running",
        completedSteps: [],
        remainingSteps: plan.steps.map((s) => s.version),
        dataLoss: plan.dataLoss,
        backupArtifactId: plan.backupArtifactId,
        requestedBy: who.accountId,
        approvedBy: approval.approverId,
        approvedByRole: approval.approverRole,
        idempotencyKey,
        payloadHash,
        alert: false,
        auditFailed: false,
        guidance: null,
        errorCode: null,
        startedAt: new Date(t).toISOString(),
        startedAtMs: t,
        finishedAt: null,
      };
      // Audit intent first: if the record cannot be written, the
      // rollback does not start (no unaudited destructive action).
      try {
        await audit({ type: "rollback.execute_started", runId: run.id,
          planId: plan.id, planHash: plan.planHash,
          actorId: who.accountId, approverId: approval.approverId });
      } catch {
        fail("AUDIT_UNAVAILABLE");
      }
      running = true;
      store.saveRun(run);
      try {
        if (plan.decision === "restore_from_backup") {
          await executorPort.restoreFromBackup(
            { backupArtifactId: plan.backupArtifactId,
              plan: publicPlan(plan) });
          run.completedSteps = plan.steps.map((s) => s.version);
          run.remainingSteps = [];
        } else {
          for (const step of plan.steps) {
            await executorPort.applyDown({
              version: step.version, downRef: step.downRef,
              downChecksum: step.downChecksum,
            });
            run.completedSteps.push(step.version);
            run.remainingSteps = run.remainingSteps.slice(1);
            store.saveRun(run);
          }
        }
      } catch {
        // Partial rollback: honest half-state, never a success claim.
        run.status = "partial_failed";
        run.errorCode = "EXECUTOR_STEP_FAILED";
        run.alert = true;
        run.guidance = "fix_forward_or_restore_from_backup";
        run.finishedAt = new Date(now()).toISOString();
        store.saveRun(run);
        plan.status = "partial_failed";
        store.savePlan(plan);
        running = false;
        try {
          await audit({ type: "rollback.execute_partial_failed",
            runId: run.id, planId: plan.id,
            completedSteps: run.completedSteps });
        } catch {
          run.auditFailed = true;
          store.saveRun(run);
        }
        return publicRun(run);
      }
      let verification = null;
      try {
        verification = await executorPort.verify(
          { plan: publicPlan(plan) });
      } catch {
        verification = null;
      }
      const verified = verification?.countsOk === true
        && verification?.coreFlowOk === true
        && (verification?.currentVersion ?? null) === plan.targetVersion;
      run.verification = {
        countsOk: verification?.countsOk === true,
        coreFlowOk: verification?.coreFlowOk === true,
        currentVersion: verification?.currentVersion ?? null,
      };
      run.status = verified ? "succeeded" : "verification_failed";
      run.alert = !verified;
      run.guidance = verified ? null : "fix_forward_or_restore_from_backup";
      run.errorCode = verified ? null : "POST_ROLLBACK_VERIFICATION_FAILED";
      run.finishedAt = new Date(now()).toISOString();
      store.saveRun(run);
      plan.status = verified ? "executed" : "verification_failed";
      store.savePlan(plan);
      running = false;
      try {
        await audit({ type: "rollback.execute_finished", runId: run.id,
          planId: plan.id, status: run.status });
      } catch {
        run.auditFailed = true;
        run.alert = true;
        store.saveRun(run);
      }
      return publicRun(run);
    },

    // Step 188: GET /api/admin/migrations/status backing data.
    status(actor, { limit = 20 } = {}) {
      requireRole(actor, READ_ROLES);
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
        fail("VALIDATION_FAILED");
      }
      const plans = store.listPlans();
      const runs = store.listRuns();
      return {
        plans: plans.slice(0, limit).map(publicPlan),
        planTotal: plans.length,
        runs: runs.slice(0, limit).map(publicRun),
        runTotal: runs.length,
        alert: runs.some((r) => r.alert)
          || plans.some((p) => p.auditFailed),
      };
    },
    getPlan(actor, planId) {
      requireRole(actor, READ_ROLES);
      const plan = store.getPlan(planId);
      if (!plan) fail("PLAN_NOT_FOUND");
      return publicPlan(plan);
    },
    getRun(actor, runId) {
      requireRole(actor, READ_ROLES);
      const run = store.getRun(runId);
      if (!run) fail("NOT_FOUND");
      return publicRun(run);
    },
  };
}

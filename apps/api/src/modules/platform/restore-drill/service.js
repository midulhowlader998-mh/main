// Restore drill (steps 156-160): prove a verified backup actually
// restores into an isolated environment — counts reconciled against the
// backup's own manifest, core flow smoked, environment torn down, and
// the report derived server-side from checks (never client-supplied).
//
// Host ports (Coordinator wires the real ones; absent = honest 503):
//   backupPort.getArtifact(id) -> manifest | null
//     { id, verificationStatus:"passed", encrypted:true, checksum,
//       migrationVersion, tableCounts:{table:count}, fileCount,
//       includesSecretKeys?:boolean }
//   restorePort.provision({environmentId, drillId})
//     -> { isolated:true, productionSecretsPresent:boolean }
//   restorePort.restore({environmentId, artifact})
//     -> { opened:boolean, migrationVersion, tableCounts, fileCount }
//   restorePort.smoke({environmentId})        (optional)
//     -> { loginOk:boolean, coreScreensOk:boolean }
//   restorePort.teardown({environmentId, drillId}) -> { deleted:true }
//   auditPort.record(event)                    (optional)
//
// Port error text is never stored or returned (it may carry connection
// strings or keys); only stable codes are. Reports carry table names
// and counts only — never row data.
import { randomUUID } from "node:crypto";
import { fail } from "./errors.js";

export const DRILL_RUN_ROLE = "platform_admin";
export const DRILL_READ_ROLES = Object.freeze(
  ["platform_admin", "qa_engineer", "security_auditor"]);
export const CHECK_KEYS = Object.freeze([
  "environment_isolation", "secret_isolation", "artifact_opened",
  "migration_version", "table_counts", "file_store", "smoke_flow",
  "teardown",
]);

const ARTIFACT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/;
const ENVIRONMENT_ID = /^drill-[a-z0-9][a-z0-9-]{2,62}$/;
const FORBIDDEN_ENV_SEGMENTS = new Set(
  ["prod", "production", "live", "main", "primary"]);
const TABLE_NAME = /^[a-z][a-z0-9_]{0,62}$/;

const isCount = (v) => Number.isInteger(v) && v >= 0;
const clone = (v) => structuredClone(v);

function actorOf(actor) {
  if (!actor || typeof actor.accountId !== "string" || !actor.accountId
      || typeof actor.role !== "string" || !actor.role) {
    fail("UNAUTHENTICATED");
  }
  return actor;
}

function requireRead(actor) {
  const who = actorOf(actor);
  if (!DRILL_READ_ROLES.includes(who.role)) fail("FORBIDDEN");
  return who;
}

function validateEnvironment(environmentId, productionEnvironmentId) {
  if (typeof environmentId !== "string"
      || !ENVIRONMENT_ID.test(environmentId)
      || environmentId.split("-").some((s) => FORBIDDEN_ENV_SEGMENTS.has(s))
      || (productionEnvironmentId
          && environmentId === productionEnvironmentId)) {
    fail("ENVIRONMENT_NOT_ISOLATED");
  }
}

function validateManifest(manifest, requestedId) {
  if (!manifest || typeof manifest !== "object") fail("BACKUP_NOT_FOUND");
  if (manifest.id !== requestedId) fail("BACKUP_NOT_FOUND");
  if (manifest.includesSecretKeys === true) fail("BACKUP_CONTAINS_SECRETS");
  if (manifest.verificationStatus !== "passed") fail("BACKUP_NOT_VERIFIED");
  const counts = manifest.tableCounts;
  const countsOk = counts && typeof counts === "object"
    && !Array.isArray(counts) && Object.keys(counts).length > 0
    && Object.entries(counts).every(
      ([t, c]) => TABLE_NAME.test(t) && isCount(c));
  if (!countsOk || !isCount(manifest.fileCount)
      || typeof manifest.migrationVersion !== "string"
      || !manifest.migrationVersion
      || typeof manifest.checksum !== "string" || !manifest.checksum
      || manifest.encrypted !== true) {
    fail("BACKUP_MANIFEST_INCOMPLETE");
  }
  return manifest;
}

// In-memory reference store; a PostgreSQL adapter implements the same
// interface (migration in ./migrations). Records are cloned in/out so
// callers can never mutate a stored report.
export function createMemoryDrillStore() {
  const drills = new Map();
  return {
    save(drill) { drills.set(drill.id, clone(drill)); },
    get(id) {
      const d = drills.get(id);
      return d ? clone(d) : null;
    },
    list() {
      return [...drills.values()]
        .sort((a, b) => b.startedAtMs - a.startedAtMs).map(clone);
    },
    findByIdempotency(requestedBy, key) {
      if (!key) return null;
      const d = [...drills.values()].find(
        (x) => x.requestedBy === requestedBy && x.idempotencyKey === key);
      return d ? clone(d) : null;
    },
  };
}

function publicDrill(d) {
  const { idempotencyKey, startedAtMs, ...rest } = d;
  return clone(rest);
}

export function createRestoreDrillService({
  backupPort = null,
  restorePort = null,
  auditPort = null,
  store = createMemoryDrillStore(),
  productionEnvironmentId = null,
  rateLimit = { max: 5, windowMs: 60 * 60 * 1000 },
  now = () => Date.now(),
  idGen = () => randomUUID(),
} = {}) {
  const runningEnvironments = new Set();
  const inFlightByKey = new Map();
  const startsByActor = new Map();

  function checkRate(accountId) {
    const t = now();
    const recent = (startsByActor.get(accountId) ?? [])
      .filter((x) => t - x < rateLimit.windowMs);
    if (recent.length >= rateLimit.max) {
      fail("RATE_LIMITED", {
        retryAfterSeconds: Math.max(1,
          Math.ceil((rateLimit.windowMs - (t - recent[0])) / 1000)),
      });
    }
    recent.push(t);
    startsByActor.set(accountId, recent);
  }

  async function audit(event, drill) {
    if (!auditPort?.record) return;
    try {
      await auditPort.record({ type: event, drillId: drill.id,
        environmentId: drill.environmentId, status: drill.status,
        at: new Date(now()).toISOString() });
    } catch {
      drill.auditFailed = true; // recorded, never silently swallowed
    }
  }

  async function execute(who, { backupArtifactId, environmentId,
                                 idempotencyKey }) {
    if (!backupPort?.getArtifact || !restorePort?.provision
        || !restorePort?.restore || !restorePort?.teardown) {
      fail("RESTORE_NOT_CONFIGURED");
    }
    let manifest;
    try {
      manifest = await backupPort.getArtifact(backupArtifactId);
    } catch {
      fail("RESTORE_NOT_CONFIGURED"); // port text never leaks
    }
    validateManifest(manifest, backupArtifactId);
    checkRate(who.accountId);

    const startedAtMs = now();
    const drill = {
      id: idGen(),
      backupArtifactId,
      environmentId,
      status: "running",
      requestedBy: who.accountId,
      requestedByRole: who.role,
      idempotencyKey: idempotencyKey ?? null,
      manifest: {
        migrationVersion: manifest.migrationVersion,
        tableCount: Object.keys(manifest.tableCounts).length,
        fileCount: manifest.fileCount,
        checksumPrefix: manifest.checksum.slice(0, 12),
      },
      checks: [],
      teardown: { status: "pending", completedAt: null },
      alert: false,
      auditFailed: false,
      startedAtMs,
      startedAt: new Date(startedAtMs).toISOString(),
      finishedAt: null,
      durationMs: null,
    };
    const addCheck = (key, status, extra = {}) =>
      drill.checks.push({ key, status, ...extra });
    store.save(drill);
    await audit("restore_drill.started", drill);

    let stage = "provision";
    try {
      const provisioned = await restorePort.provision(
        { environmentId, drillId: drill.id });
      if (provisioned?.isolated !== true) {
        addCheck("environment_isolation", "fail",
          { errorCode: "ENVIRONMENT_NOT_ISOLATED" });
        addCheck("secret_isolation", "blocked", { errorCode: "NOT_RUN" });
      } else if (provisioned.productionSecretsPresent === true) {
        addCheck("environment_isolation", "pass");
        addCheck("secret_isolation", "fail",
          { errorCode: "PRODUCTION_SECRETS_PRESENT" });
      } else {
        addCheck("environment_isolation", "pass");
        addCheck("secret_isolation", "pass");
        stage = "restore";
        const restored = await restorePort.restore(
          { environmentId, artifact: clone(manifest) });
        if (restored?.opened !== true) {
          // Checksum may match yet the artifact cannot be opened /
          // decrypted — that is a failed drill, never a pass.
          addCheck("artifact_opened", "fail",
            { errorCode: "ARTIFACT_OPEN_FAILED" });
          for (const key of ["migration_version", "table_counts",
                             "file_store", "smoke_flow"]) {
            addCheck(key, "blocked", { errorCode: "NOT_RUN" });
          }
        } else {
          addCheck("artifact_opened", "pass");
          addCheck("migration_version",
            restored.migrationVersion === manifest.migrationVersion
              ? "pass" : "fail",
            { expected: manifest.migrationVersion,
              actual: typeof restored.migrationVersion === "string"
                ? restored.migrationVersion : null,
              ...(restored.migrationVersion === manifest.migrationVersion
                ? {} : { errorCode: "MIGRATION_VERSION_MISMATCH" }) });

          const actualCounts = (restored.tableCounts
            && typeof restored.tableCounts === "object"
            && !Array.isArray(restored.tableCounts))
            ? restored.tableCounts : {};
          const mismatches = [];
          for (const [table, expected] of
               Object.entries(manifest.tableCounts)) {
            const actual = isCount(actualCounts[table])
              ? actualCounts[table] : null;
            if (actual !== expected) {
              mismatches.push({ table, expected, actual });
            }
          }
          const extraTables = Object.keys(actualCounts)
            .filter((t) => !(t in manifest.tableCounts) && TABLE_NAME.test(t))
            .sort();
          addCheck("table_counts",
            mismatches.length === 0 && extraTables.length === 0
              ? "pass" : "fail",
            { expected: clone(manifest.tableCounts),
              mismatches, extraTables,
              ...(mismatches.length || extraTables.length
                ? { errorCode: "TABLE_COUNT_MISMATCH" } : {}) });

          const actualFiles = isCount(restored.fileCount)
            ? restored.fileCount : null;
          addCheck("file_store",
            actualFiles === manifest.fileCount ? "pass" : "fail",
            { expected: manifest.fileCount, actual: actualFiles,
              ...(actualFiles === manifest.fileCount ? {}
                : { errorCode: manifest.fileCount > 0
                      && (actualFiles === null || actualFiles === 0)
                    ? "FILE_STORE_MISSING" : "FILE_COUNT_MISMATCH" }) });

          if (typeof restorePort.smoke !== "function") {
            addCheck("smoke_flow", "blocked",
              { errorCode: "SMOKE_NOT_CONFIGURED" });
          } else {
            stage = "smoke";
            const smoke = await restorePort.smoke({ environmentId });
            const ok = smoke?.loginOk === true
              && smoke?.coreScreensOk === true;
            addCheck("smoke_flow", ok ? "pass" : "fail",
              { actual: { loginOk: smoke?.loginOk === true,
                          coreScreensOk: smoke?.coreScreensOk === true },
                ...(ok ? {} : { errorCode: "SMOKE_FLOW_FAILED" }) });
          }
        }
      }
    } catch {
      // A port threw: record the stage as a failed check, mark the rest
      // blocked, keep the raw error text out of the report.
      const stageKey = { provision: "environment_isolation",
        restore: "artifact_opened", smoke: "smoke_flow" }[stage];
      if (!drill.checks.some((c) => c.key === stageKey)) {
        addCheck(stageKey, "fail",
          { errorCode: `${stage.toUpperCase()}_FAILED` });
      }
      for (const key of CHECK_KEYS) {
        if (key !== "teardown"
            && !drill.checks.some((c) => c.key === key)) {
          addCheck(key, "blocked", { errorCode: "NOT_RUN" });
        }
      }
    } finally {
      // Teardown is attempted on every path once a drill has started;
      // leftover drill data must never be silent.
      try {
        const torn = await restorePort.teardown(
          { environmentId, drillId: drill.id });
        if (torn?.deleted === true) {
          drill.teardown = { status: "deleted",
            completedAt: new Date(now()).toISOString() };
          addCheck("teardown", "pass");
        } else {
          drill.teardown = { status: "failed", completedAt: null };
          addCheck("teardown", "fail", { errorCode: "TEARDOWN_FAILED" });
        }
      } catch {
        drill.teardown = { status: "failed", completedAt: null };
        addCheck("teardown", "fail", { errorCode: "TEARDOWN_FAILED" });
      }
      drill.checks.sort((a, b) =>
        CHECK_KEYS.indexOf(a.key) - CHECK_KEYS.indexOf(b.key));
      const byKey = Object.fromEntries(
        drill.checks.map((c) => [c.key, c.status]));
      drill.status = byKey.teardown !== "pass" ? "teardown_failed"
        : drill.checks.some((c) => c.status === "fail") ? "failed"
        : drill.checks.some((c) => c.status === "blocked") ? "incomplete"
        : "passed";
      drill.alert = drill.status === "teardown_failed";
      const finishedAtMs = now();
      drill.finishedAt = new Date(finishedAtMs).toISOString();
      drill.durationMs = Math.max(0, finishedAtMs - startedAtMs);
      store.save(drill);
      await audit("restore_drill.finished", drill);
      store.save(drill);
    }
    return publicDrill(drill);
  }

  return {
    // Client-supplied status/counts/role/tenant fields are ignored by
    // design: only these three inputs are read, everything else in the
    // report is derived server-side.
    async runDrill(actor, input = {}) {
      const who = actorOf(actor);
      if (who.role !== DRILL_RUN_ROLE) fail("FORBIDDEN");
      const { backupArtifactId, environmentId, idempotencyKey } = input;
      if (typeof backupArtifactId !== "string"
          || !ARTIFACT_ID.test(backupArtifactId)) {
        fail("VALIDATION_FAILED");
      }
      validateEnvironment(environmentId, productionEnvironmentId);
      if (idempotencyKey !== undefined && idempotencyKey !== null
          && (typeof idempotencyKey !== "string"
              || idempotencyKey.length < 8
              || idempotencyKey.length > 128)) {
        fail("VALIDATION_FAILED");
      }
      const existing = store.findByIdempotency(
        who.accountId, idempotencyKey ?? null);
      if (existing) return publicDrill(existing);
      const flightKey = idempotencyKey
        ? `${who.accountId}\n${idempotencyKey}` : null;
      if (flightKey && inFlightByKey.has(flightKey)) {
        return inFlightByKey.get(flightKey);
      }
      if (runningEnvironments.has(environmentId)) {
        fail("DRILL_ALREADY_RUNNING");
      }
      runningEnvironments.add(environmentId);
      const promise = execute(who,
        { backupArtifactId, environmentId, idempotencyKey })
        .finally(() => {
          runningEnvironments.delete(environmentId);
          if (flightKey) inFlightByKey.delete(flightKey);
        });
      if (flightKey) inFlightByKey.set(flightKey, promise);
      return promise;
    },

    getDrill(actor, id) {
      requireRead(actor);
      if (typeof id !== "string" || !id) fail("VALIDATION_FAILED");
      const drill = store.get(id);
      if (!drill) fail("NOT_FOUND");
      return publicDrill(drill);
    },

    listDrills(actor, { limit = 20 } = {}) {
      requireRead(actor);
      if (!Number.isInteger(limit) || limit < 1) {
        fail("VALIDATION_FAILED");
      }
      const capped = Math.min(limit, 50);
      const all = store.list();
      return { drills: all.slice(0, capped).map(publicDrill),
               total: all.length };
    },
  };
}

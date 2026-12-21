// Migration gate + record service (steps 181-185), logical module
// platform/migrations. The actual DDL runner already exists
// (packages/db runMigrations: sequential files, checksum drift,
// advisory lock, atomic tracking row) and is injected as runnerPort
// by the host; this module is the safety gate and honest record
// around it, NOT a second runner:
//  1. Each migration applies once and is recorded; rerun is
//     up-to-date, drift/unknown/out-of-order block before any change.
//  2. Big changes go expand -> backfill -> contract in separate runs
//     (contract never rides with its expand/backfill), and contract
//     needs old-data violations counted as zero first.
//  3. No verified, fresh backup -> no production/staging apply.
//  4. Production needs Architect review (not the applier) and a
//     passed copy-environment test of the exact same checksum set.
//  5. Backfill row counts are reconciled after the run; a mismatch,
//     a mid-way failure or partial DDL is recorded as failed, the
//     scope halts, an alert fires, and the next step is written in
//     bn/en -- never reported as success.
//  6. Permission-table/grant changes need declaration + Security
//     review; DROP TABLE/TRUNCATE and secrets in SQL always block.
// Apply is host-only (release process); there is no HTTP write route.
// SQL and raw runner error text never enter a response, audit entry
// or alert here. Tenant identity in input is ignored: migrations are
// platform-level and tenant/member roles see nothing of this surface.
import { randomUUID } from "node:crypto";
import { fail } from "./errors.js";
import { SCOPE_RE, normaliseMigration, planHashOf, policyBlockers }
  from "./policy.js";

const ENVIRONMENTS = ["production", "staging", "copy"];
const PLAN_ROLES = ["platform_admin", "system", "architect",
  "developer", "qa", "security"];
const NEXT_STEP = {
  applied: { bn: "প্রয়োগ শেষ; অবস্থা পর্দায় গণনা মিলিয়ে দেখুন।",
    en: "Applied; verify the counts on the status screen." },
  upToDate: { bn: "নতুন কিছু প্রয়োগের নেই।",
    en: "Nothing new to apply." },
  blocked: { bn: "বাধা ঠিক করে আবার পরিকল্পনা (dry-run) চালান; কিছুই বদলায়নি।",
    en: "Fix the blockers and re-run the plan (dry-run); nothing was changed." },
  failed: { bn: "থামানো অংশের কারণ দেখুন, অনুলিপিতে ঠিক করে, তারপর admin স্বীকার করলে আবার চেষ্টা করুন।",
    en: "Inspect the halted scope, fix on a copy, then an admin acknowledges before retrying." },
  halted: { bn: "আগের ব্যর্থতা স্বীকার না করা পর্যন্ত এই অংশে নতুন মাইগ্রেশন চলবে না।",
    en: "No new migration runs in this scope until the earlier failure is acknowledged." },
  empty: { bn: "এখনো কোনো মাইগ্রেশন প্রয়োগ হয়নি।",
    en: "No migration has been applied yet." },
};

export function createMigrationService({
  applied = [], runnerPort = null, backupPort = null,
  auditPort = null, alertPort = null,
  now = () => Date.now(), idGen = () => randomUUID(), limits = {},
} = {}) {
  const lim = { maxBackupAgeMs: 24 * 3600_000, maxReviewAgeMs: 7 * 24 * 3600_000,
    maxPrecheckAgeMs: 24 * 3600_000, appliesPerMinute: 5,
    plansPerMinute: 30, statusPerMinute: 60, ...limits };
  // schema_migrations mirror (host seeds from the real table).
  const appliedByKey = new Map();
  for (const row of applied) {
    if (SCOPE_RE.test(row?.scope ?? "") && typeof row.id === "string"
        && typeof row.checksum === "string")
      appliedByKey.set(`${row.scope}/${row.id}`, { ...row });
  }
  const runs = [];            // migration_runs (reference state)
  const halted = new Map();   // scope -> { runId, code, at }
  const audit = [];
  const alerts = [];
  const hits = new Map();
  let running = false;

  const iso = (t = now()) => new Date(t).toISOString();
  function actorOf(actor, roles) {
    const id = actor?.accountId ?? actor?.userId;
    if (!actor || typeof id !== "string" || !id) fail("UNAUTHENTICATED");
    if (!roles.includes(actor.role)) fail("FORBIDDEN");
    return { accountId: id, role: actor.role };
  }
  function rate(actor, kind, max) {
    const key = `${kind}:${actor.accountId}`;
    const t = now();
    const recent = (hits.get(key) ?? []).filter((x) => t - x < 60_000);
    if (recent.length >= max) {
      hits.set(key, recent);
      fail("RATE_LIMITED", { retryAfterSeconds: Math.max(1,
        Math.ceil((60_000 - (t - recent[0])) / 1000)) });
    }
    recent.push(t);
    hits.set(key, recent);
  }
  function recordAudit(action, actor, scope, runId, code = null, counts = null) {
    const entry = { action, actorId: actor?.accountId ?? null,
      role: actor?.role ?? null, scope: scope ?? null,
      runId: runId ?? null, code, ...(counts ? { counts } : {}), at: iso() };
    audit.push(entry);
    try { auditPort?.record?.({ ...entry }); } catch { /* kept locally */ }
    return entry;
  }
  function raiseAlert(code, scope, runId) {
    const entry = { code, scope, runId, acknowledged: false, at: iso() };
    alerts.push(entry);
    try { alertPort?.raise?.({ ...entry }); } catch { /* kept locally */ }
  }
  const publicRun = (run) => ({
    id: run.id, scope: run.scope, environment: run.environment,
    status: run.status, actorId: run.actorId,
    reviewerId: run.reviewerId, backupRunId: run.backupRunId,
    planHash: run.planHash, planned: [...run.planned],
    appliedNow: [...run.appliedNow], failed: run.failed,
    counts: { planned: run.planned.length,
      applied: run.appliedNow.length,
      alreadyApplied: run.alreadyApplied.length },
    errorCode: run.errorCode, partialDdlPossible: run.partialDdlPossible,
    startedAt: run.startedAt, finishedAt: run.finishedAt,
    nextStep: NEXT_STEP[run.status === "applied" ? "applied"
      : run.status === "up-to-date" ? "upToDate"
      : run.status === "failed" ? "failed" : "blocked"],
  });

  // ---- step 182/184: plan (dry) with order + phase + policy gates --
  function buildPlan(scope, environment, rawMigrations) {
    if (!SCOPE_RE.test(scope ?? ""))
      fail("VALIDATION_FAILED", { problems: ["scope-invalid"] });
    if (!ENVIRONMENTS.includes(environment))
      fail("VALIDATION_FAILED", { problems: ["environment-invalid"] });
    if (!Array.isArray(rawMigrations))
      fail("VALIDATION_FAILED", { problems: ["migrations-must-be-array"] });
    const blockers = [];
    const migrations = [];
    for (const raw of rawMigrations) {
      const { migration, problems } = normaliseMigration(raw);
      if (problems) blockers.push({ kind: "invalid-migration",
        id: typeof raw?.id === "string" ? raw.id.slice(0, 80) : null,
        detail: problems.join(",") });
      else migrations.push(migration);
    }
    const sorted = [...migrations].sort((a, b) => a.version - b.version);
    const seenId = new Set(), seenVersion = new Map();
    for (const m of sorted) {
      if (seenId.has(m.id))
        blockers.push({ kind: "duplicate-id", id: m.id,
          detail: "same migration id listed twice" });
      seenId.add(m.id);
      if (seenVersion.has(m.version) && seenVersion.get(m.version) !== m.id)
        blockers.push({ kind: "duplicate-version", id: m.id,
          detail: `version ${m.version} also used by ${seenVersion.get(m.version)}` });
      seenVersion.set(m.version, m.id);
    }
    const scopeApplied = [...appliedByKey.values()]
      .filter((r) => r.scope === scope);
    const appliedById = new Map(scopeApplied.map((r) => [r.id, r]));
    const known = new Set(sorted.map((m) => m.id));
    const pending = [], alreadyApplied = [];
    for (const m of sorted) {
      const row = appliedById.get(m.id);
      if (!row) pending.push(m);
      else if (row.checksum !== m.checksum)
        blockers.push({ kind: "checksum-drift", id: m.id,
          detail: "migration file changed after it was applied; refusing to run anything" });
      else alreadyApplied.push(m.id);
    }
    for (const row of scopeApplied)
      if (!known.has(row.id))
        blockers.push({ kind: "unknown-applied", id: row.id,
          detail: "recorded as applied but no such migration file; refusing to run anything" });
    const maxAppliedVersion = Math.max(0, ...sorted
      .filter((m) => appliedById.has(m.id)).map((m) => m.version));
    for (const m of pending)
      if (m.version < maxAppliedVersion)
        blockers.push({ kind: "out-of-order", id: m.id,
          detail: "pending migration is older than one already applied; renumber it instead of applying late" });

    // Phase sequencing per subject.
    const appliedPhase = (subject, phase) => scopeApplied.some(
      (r) => r.subject === subject && r.phase === phase);
    for (const m of pending) {
      blockers.push(...policyBlockers(m));
      if (m.phase === "backfill"
          && !appliedPhase(m.subject, "expand")
          && !pending.some((p) => p.phase === "expand"
              && p.subject === m.subject && p.version < m.version))
        blockers.push({ kind: "backfill-without-expand", id: m.id,
          detail: "backfill needs its expand applied earlier or earlier in this run" });
      if (m.phase === "contract") {
        if (pending.some((p) => p.subject === m.subject
            && (p.phase === "expand" || p.phase === "backfill")))
          blockers.push({ kind: "phase-same-run", id: m.id,
            detail: "contract must run separately, after expand+backfill have applied and been observed" });
        else if (!appliedPhase(m.subject, "expand")
            || !appliedPhase(m.subject, "backfill"))
          blockers.push({ kind: "contract-prerequisite-unproven", id: m.id,
            detail: "contract needs expand and backfill for this subject already applied in earlier runs" });
      }
    }
    const planHash = planHashOf(scope, pending);
    return { scope, environment, sorted, pending, alreadyApplied,
      blockers, planHash,
      permissionChange: pending.some((m) => m.permissionChange),
      hasContract: pending.some((m) => m.phase === "contract") };
  }

  function plan(actor, { scope, environment = "production", migrations } = {}) {
    const who = actorOf(actor, PLAN_ROLES);
    rate(who, "plan", lim.plansPerMinute);
    const p = buildPlan(scope, environment, migrations);
    recordAudit("migration.planned", who, scope, null,
      p.blockers.length ? "MIGRATION_BLOCKED" : null,
      { pending: p.pending.length, blockers: p.blockers.length });
    return {
      scope, environment, planHash: p.planHash,
      pending: p.pending.map((m) => ({ id: m.id, phase: m.phase,
        subject: m.subject, checksum: m.checksum })),
      alreadyApplied: p.alreadyApplied, blockers: p.blockers,
      counts: { total: p.sorted.length, pending: p.pending.length,
        alreadyApplied: p.alreadyApplied.length,
        blockers: p.blockers.length },
      ready: p.blockers.length === 0,
      // Gates are checked at apply time; a plan never claims them.
      gates: { backup: "not_checked", review: "not_checked",
        copyTest: environment === "production" ? "not_checked" : "not_required",
        securityReview: p.permissionChange ? "required" : "not_required",
        precheck: p.hasContract ? "required" : "not_required" },
      halted: halted.has(scope),
    };
  }

  // ---- gates -------------------------------------------------------
  function freshAt(value, maxAgeMs) {
    const t = typeof value === "string" ? Date.parse(value)
      : typeof value === "number" ? value : NaN;
    return Number.isFinite(t) && t <= now() && now() - t <= maxAgeMs;
  }
  async function backupGate() {
    if (!backupPort?.latestVerified) return { ok: false, kind: "backup-port-missing" };
    let b;
    try { b = await backupPort.latestVerified(); }
    catch { return { ok: false, kind: "backup-state-unknown" }; }
    const runId = b?.runId ?? b?.id;
    if (!b || b.status !== "verified" || typeof runId !== "string" || !runId)
      return { ok: false, kind: "backup-not-verified" };
    if (!freshAt(b.verifiedAt, lim.maxBackupAgeMs))
      return { ok: false, kind: "backup-stale-or-unproven" };
    return { ok: true, backupRunId: runId, verifiedAt: b.verifiedAt };
  }
  function attestationGate(att, { role, planHash, actorId, kind }) {
    if (!att || att.decision !== "approved" || att.reviewerRole !== role
        || typeof att.reviewerId !== "string" || !att.reviewerId
        || att.planHash !== planHash
        || !freshAt(att.reviewedAt ?? att.testedAt, lim.maxReviewAgeMs))
      return { ok: false, kind };
    if (att.reviewerId === actorId)
      return { ok: false, kind: `${kind}-self-approval` };
    return { ok: true, reviewerId: att.reviewerId };
  }

  function newRun(who, p) {
    const run = { id: idGen(), scope: p.scope, environment: p.environment,
      status: "running", actorId: who.accountId, reviewerId: null,
      backupRunId: null, planHash: p.planHash,
      planned: p.pending.map((m) => m.id), appliedNow: [],
      alreadyApplied: p.alreadyApplied, failed: null,
      errorCode: null, partialDdlPossible: false,
      startedAt: iso(), finishedAt: null };
    runs.push(run);
    return run;
  }
  function finishBlocked(who, run, code, blockers) {
    run.status = "blocked";
    run.errorCode = code;
    run.finishedAt = iso();
    recordAudit("migration.blocked", who, run.scope, run.id, code,
      { planned: run.planned.length, blockers: blockers.length });
    if (run.environment === "production")
      raiseAlert(code, run.scope, run.id);
    fail(code, { runId: run.id, scope: run.scope, blockers,
      counts: { planned: run.planned.length, applied: 0 } });
  }
  function recordApplied(scope, mig) {
    appliedByKey.set(`${scope}/${mig.id}`, { scope, id: mig.id,
      checksum: mig.checksum, phase: mig.phase, subject: mig.subject,
      appliedAt: iso() });
  }
  function finishFailed(who, run, failed, partialDdlPossible) {
    run.status = "failed";
    run.failed = failed;
    run.errorCode = "MIGRATION_FAILED";
    run.partialDdlPossible = partialDdlPossible === true;
    run.finishedAt = iso();
    halted.set(run.scope, { runId: run.id, code: "MIGRATION_FAILED", at: iso() });
    recordAudit("migration.failed", who, run.scope, run.id,
      "MIGRATION_FAILED", { planned: run.planned.length,
        applied: run.appliedNow.length });
    raiseAlert("MIGRATION_FAILED", run.scope, run.id);
    fail("MIGRATION_FAILED", { runId: run.id, scope: run.scope,
      appliedNow: [...run.appliedNow], failed,
      partialDdlPossible: run.partialDdlPossible,
      counts: { planned: run.planned.length,
        applied: run.appliedNow.length } });
  }

  // ---- step 182: apply (host-only) ---------------------------------
  async function apply(actor, { scope, environment = "production",
      migrations, review, copyTest, securityReview, precheck } = {}) {
    const who = actorOf(actor, ["platform_admin", "system"]);
    rate(who, "apply", lim.appliesPerMinute);
    if (running) fail("MIGRATION_IN_PROGRESS");
    const p = buildPlan(scope, environment, migrations);
    const run = newRun(who, p);
    if (halted.has(scope))
      finishBlocked(who, run, "MIGRATION_HALTED",
        [{ kind: "scope-halted", id: null,
           detail: "earlier failure must be acknowledged by an admin first" }]);
    if (p.blockers.length)
      finishBlocked(who, run, "MIGRATION_BLOCKED", p.blockers);
    if (p.pending.length === 0) {
      run.status = "up-to-date";
      run.finishedAt = iso();
      recordAudit("migration.up_to_date", who, scope, run.id, null,
        { alreadyApplied: p.alreadyApplied.length });
      return publicRun(run);
    }
    running = true;
    try {
      const gateBlockers = [];
      if (environment !== "copy") {
        const backup = await backupGate();
        if (!backup.ok) gateBlockers.push({ kind: backup.kind, id: null,
          detail: "a verified, fresh backup must pass before migration" });
        else run.backupRunId = backup.backupRunId;
        const rev = attestationGate(review, { role: "architect",
          planHash: p.planHash, actorId: who.accountId, kind: "review-missing-or-stale" });
        if (!rev.ok) gateBlockers.push({ kind: rev.kind, id: null,
          detail: "Architect review of this exact plan, by someone other than the applier, is required" });
        else run.reviewerId = rev.reviewerId;
      }
      if (environment === "production") {
        const copy = copyTest?.environment === "copy"
          && copyTest?.result === "passed"
          ? attestationGate({ ...copyTest, decision: "approved",
              reviewerRole: "qa",
              reviewerId: copyTest.testerId ?? "qa" },
              { role: "qa", planHash: p.planHash,
                actorId: "__copy_test__", kind: "copy-test-missing-or-stale" })
          : { ok: false, kind: "copy-test-missing-or-stale" };
        if (!copy.ok) gateBlockers.push({ kind: copy.kind, id: null,
          detail: "the exact checksum set must pass on a copy environment before production" });
      }
      if (p.permissionChange) {
        const sec = attestationGate(securityReview, { role: "security",
          planHash: p.planHash, actorId: who.accountId,
          kind: "security-review-missing-or-stale" });
        if (!sec.ok) gateBlockers.push({ kind: sec.kind, id: null,
          detail: "permission/role changes need Security review of this exact plan" });
      }
      if (p.hasContract) {
        if (!precheck || precheck.violations !== 0
            || !freshAt(precheck.checkedAt, lim.maxPrecheckAgeMs))
          gateBlockers.push({ kind: "contract-precheck-failed", id: null,
            detail: "old-data violations for the new constraint must be counted as zero, freshly, before contract" });
      }
      if (gateBlockers.length) {
        const code = gateBlockers.some((b) => b.kind.startsWith("backup-"))
          && gateBlockers.length === 1
          ? "BACKUP_NOT_VERIFIED" : "MIGRATION_BLOCKED";
        finishBlocked(who, run, code, gateBlockers);
      }
      if (!runnerPort?.apply)
        finishBlocked(who, run, "MIGRATION_RUNNER_NOT_CONFIGURED",
          [{ kind: "runner-not-configured", id: null,
             detail: "host has not wired the packages/db migration runner" }]);

      let report;
      try {
        report = await runnerPort.apply({ scope, environment,
          planHash: p.planHash, migrations: p.pending });
      } catch (err) {
        // Sanitised: only ids/counts from the runner report survive;
        // its raw message (SQL, row data) never reaches the caller.
        const appliedIds = Array.isArray(err?.report?.appliedNow)
          ? err.report.appliedNow : [];
        for (const m of p.pending)
          if (appliedIds.includes(m.id)) {
            recordApplied(scope, m);
            run.appliedNow.push(m.id);
          }
        finishFailed(who, run,
          { id: typeof err?.report?.failed?.id === "string"
              ? err.report.failed.id : null,
            kind: "runner-failed" },
          err?.report?.failed?.partialDdlPossible === true
            || p.pending.some((m) => !m.transactional
                && !run.appliedNow.includes(m.id)));
      }
      const appliedIds = Array.isArray(report?.appliedNow)
        ? report.appliedNow : null;
      const expectedIds = p.pending.map((m) => m.id);
      if (!appliedIds
          || appliedIds.length !== expectedIds.length
          || appliedIds.some((id, i) => id !== expectedIds[i])) {
        for (const m of p.pending)
          if (appliedIds?.includes(m.id)) {
            recordApplied(scope, m);
            run.appliedNow.push(m.id);
          }
        finishFailed(who, run, { id: null, kind: "runner-report-mismatch" },
          false);
      }
      for (const m of p.pending) {
        recordApplied(scope, m);
        run.appliedNow.push(m.id);
      }
      // Reconcile transform counts: records must not silently drop.
      for (const m of p.pending) {
        if (m.phase !== "backfill") continue;
        const actual = report.rowsAffected?.[m.id];
        if (actual !== m.transform.expectedRows)
          finishFailed(who, run,
            { id: m.id, kind: "reconciliation-mismatch",
              expectedRows: m.transform.expectedRows,
              actualRows: Number.isInteger(actual) ? actual : null },
            false);
      }
      run.status = "applied";
      run.finishedAt = iso();
      recordAudit("migration.applied", who, scope, run.id, null,
        { planned: run.planned.length, applied: run.appliedNow.length });
      return publicRun(run);
    } finally {
      running = false;
    }
  }

  function acknowledgeHalt(actor, { scope, note } = {}) {
    const who = actorOf(actor, ["platform_admin"]);
    if (!SCOPE_RE.test(scope ?? "") || typeof note !== "string"
        || note.trim().length < 8)
      fail("VALIDATION_FAILED", { problems: ["scope-and-note-required"] });
    if (!halted.has(scope)) fail("NOT_FOUND");
    halted.delete(scope);
    recordAudit("migration.halt_acknowledged", who, scope, null);
    return { scope, halted: false };
  }

  // ---- step 183: admin status --------------------------------------
  async function status(actor) {
    const who = actorOf(actor, ["platform_admin"]);
    rate(who, "status", lim.statusPerMinute);
    const appliedRows = [...appliedByKey.values()]
      .sort((a, b) => `${a.scope}/${a.id}`.localeCompare(`${b.scope}/${b.id}`));
    const scopes = {};
    for (const r of appliedRows) scopes[r.scope] = (scopes[r.scope] ?? 0) + 1;
    let backup = { state: "unknown", backupRunId: null, verifiedAt: null };
    if (backupPort?.latestVerified) {
      const gate = await backupGate();
      backup = gate.ok
        ? { state: "verified", backupRunId: gate.backupRunId,
            verifiedAt: gate.verifiedAt }
        : { state: "not_verified", backupRunId: null, verifiedAt: null };
    }
    const lastRun = runs.length ? publicRun(runs[runs.length - 1]) : null;
    const state = halted.size ? "halted"
      : !appliedRows.length && !runs.length ? "empty"
      : lastRun?.status === "failed" ? "failed"
      : lastRun?.status === "blocked" ? "blocked" : "up_to_date";
    return {
      state, backup,
      counts: { applied: appliedRows.length, scopes: Object.keys(scopes).length,
        runs: runs.length, haltedScopes: halted.size,
        failedRuns: runs.filter((r) => r.status === "failed").length,
        blockedRuns: runs.filter((r) => r.status === "blocked").length },
      scopes,
      applied: appliedRows.map((r) => ({ scope: r.scope, id: r.id,
        phase: r.phase ?? null, subject: r.subject ?? null,
        checksum: r.checksum, appliedAt: r.appliedAt ?? null })),
      halted: [...halted.entries()].map(([scope, h]) =>
        ({ scope, runId: h.runId, code: h.code, at: h.at })),
      recentRuns: runs.slice(-20).reverse().map(publicRun),
      lastRun,
      nextStep: NEXT_STEP[state === "halted" ? "halted"
        : state === "empty" ? "empty"
        : state === "failed" ? "failed"
        : state === "blocked" ? "blocked" : "upToDate"],
    };
  }

  return { plan, apply, acknowledgeHalt, status,
    auditEntries: () => audit.map((e) => ({ ...e })),
    alertEntries: () => alerts.map((e) => ({ ...e })) };
}

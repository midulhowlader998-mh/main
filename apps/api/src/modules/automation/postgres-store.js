import { AutomationError } from "./errors.js";
import { AutomationService } from "./service.js";

/**
 * PostgreSQL persistence for Automation over the packages/db adapter port.
 *
 * Host wiring (coordinator-owned):
 *   import { createPostgresAdapter } from ".../packages/db/src/index.js";
 *   const pg = new PostgresAutomationStore(createPostgresAdapter({ env }));
 *   const service = await pg.hydrate({ serviceOptions });
 * Requires migrations 0001 + 0002 applied.
 *
 * Honest scope: AutomationService is synchronous over in-memory
 * Maps, so this adapter is the durable layer beside it, NOT a
 * drop-in store: hydrate() loads a snapshot at boot and the write
 * methods persist each record in the exact shapes the service
 * produces. Wiring every service mutation through to these writes
 * is host/coordinator work; nothing here claims the live service is
 * already database-backed, no handler/secret resolver is persisted
 * (host wiring), and no live PostgreSQL has been exercised by the
 * tests (recording fake pool).
 *
 * Isolation: workflows/installs/runs/steps/quota/audit are FORCE
 * RLS by text tenant_id (0002); tenant writes run through
 * db.withTenant(tenantId). Templates write under the author tenant;
 * kill-switch writes and the whole-store hydrate run on the plain
 * connection, which must be the BYPASSRLS service role. Workflow
 * definitions are data only and secretRefs are references, never
 * secret values; template definitions carry $secret: placeholders
 * exactly as publishTemplate produced them. Runs are idempotent by
 * (tenant, workflow, idempotencyKey) + payloadHash, like triggerRun.
 * Quota limits overrides ride in automation_quota_usage.limits;
 * hydrate takes the newest period's non-empty limits per tenant.
 * Kill-switch history is not stored (current flags only, 0001).
 */

const WORKFLOW_COLS =
  "id, tenant_id, owner_id, name, status, version, definition, " +
  "estimated_max_cost_units, created_at, updated_at";
const TEMPLATE_COLS =
  "id, author_tenant_id, author_id, slug, name, description, category, " +
  "price_minor, currency, version, definition, required_secrets, status, " +
  "review, installs, created_at, updated_at";
const RUN_COLS =
  "id, tenant_id, workflow_id, workflow_version, status, reason, source, " +
  "idempotency_key, payload_hash, context, logs, executed_steps, " +
  "cost_units, run_quota_charged, cancel_requested, next_step_id, " +
  "resume_at, created_at, updated_at, started_at, finished_at";

function iso(value) {
  if (value instanceof Date) return value.toISOString();
  return new Date(value).toISOString();
}
function isoOpt(value) {
  return value === null || value === undefined ? null : iso(value);
}
const json = (v) => JSON.stringify(v ?? null);

function toWorkflow(r) {
  return {
    id: r.id, tenantId: r.tenant_id, ownerId: r.owner_id, name: r.name,
    status: r.status, version: r.version,
    definition: structuredClone(r.definition),
    estimatedMaxCostUnits: r.estimated_max_cost_units,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function toTemplate(r) {
  return {
    id: r.id, authorTenantId: r.author_tenant_id, authorId: r.author_id,
    slug: r.slug, name: structuredClone(r.name),
    description: structuredClone(r.description), category: r.category,
    priceMinor: r.price_minor, currency: r.currency, version: r.version,
    definition: structuredClone(r.definition),
    requiredSecrets: structuredClone(r.required_secrets ?? []),
    status: r.status, review: r.review ? structuredClone(r.review) : null,
    installs: r.installs, createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  };
}
function toRun(r, steps = []) {
  return {
    id: r.id, tenantId: r.tenant_id, workflowId: r.workflow_id,
    workflowVersion: r.workflow_version, status: r.status,
    reason: r.reason ?? null, source: r.source,
    idempotencyKey: r.idempotency_key ?? null,
    payloadHash: r.payload_hash, context: structuredClone(r.context ?? {}),
    steps, logs: structuredClone(r.logs ?? []),
    executedSteps: r.executed_steps, costUnits: r.cost_units,
    runQuotaCharged: r.run_quota_charged,
    cancelRequested: r.cancel_requested,
    nextStepId: r.next_step_id ?? null, resumeAt: isoOpt(r.resume_at),
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
    startedAt: isoOpt(r.started_at), finishedAt: isoOpt(r.finished_at),
  };
}
function toStep(r) {
  return {
    id: r.step_id, action: r.action, status: r.status,
    attempts: structuredClone(r.attempts ?? []),
    output: r.output ? structuredClone(r.output) : null,
    error: r.error ?? null, errorCode: r.error_code ?? null,
    reason: r.reason ?? null, startedAt: isoOpt(r.started_at),
    finishedAt: isoOpt(r.finished_at),
  };
}

function mapDbError(err) {
  if (err instanceof AutomationError) return err;
  const cause = err?.cause ?? err;
  if (cause?.code === "23505") {
    return new AutomationError("CONFLICT",
      `unique constraint violated (${String(cause.constraint ?? "unknown")}); re-read and retry`);
  }
  return null;
}

const placeholders = (n) =>
  Array.from({ length: n }, (_, i) => `$${i + 1}`).join(",");

export class PostgresAutomationStore {
  constructor(db) {
    if (!db || typeof db.query !== "function" ||
        typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresAutomationStore needs a packages/db adapter ({ query, transaction, withTenant })");
    }
    this.db = db;
  }

  async #guard(fn) {
    try { return await fn(); }
    catch (err) { throw mapDbError(err) ?? err; }
  }

  async #tenant(tenantId, fn) {
    if (typeof this.db.withTenant === "function") {
      return this.db.withTenant(tenantId, fn);
    }
    return this.db.transaction(fn);
  }

  async #upsert(tx, table, cols, params, conflict = "id") {
    const sets = cols.split(", ")
      .filter((col) => col !== conflict && col !== "created_at")
      .map((col) => `${col} = EXCLUDED.${col}`).join(", ");
    const { rows } = await tx.query(
      `INSERT INTO ${table} (${cols}) VALUES (${placeholders(params.length)}) ` +
        `ON CONFLICT (${conflict}) DO UPDATE SET ${sets} RETURNING ${cols}`,
      params);
    return rows[0];
  }

  async upsertWorkflow(workflow) {
    return this.#guard(() => this.#tenant(workflow.tenantId, async (tx) =>
      toWorkflow(await this.#upsert(tx, "automation_workflows", WORKFLOW_COLS,
        [workflow.id, workflow.tenantId, workflow.ownerId, workflow.name,
          workflow.status, workflow.version, json(workflow.definition),
          workflow.estimatedMaxCostUnits, workflow.createdAt,
          workflow.updatedAt]))));
  }

  async upsertTemplate(template) {
    return this.#guard(() => this.#tenant(template.authorTenantId, async (tx) =>
      toTemplate(await this.#upsert(tx, "automation_templates", TEMPLATE_COLS,
        [template.id, template.authorTenantId, template.authorId,
          template.slug, json(template.name), json(template.description),
          template.category, template.priceMinor, template.currency,
          template.version, json(template.definition),
          json(template.requiredSecrets ?? []), template.status,
          template.review ? json(template.review) : null,
          template.installs, template.createdAt, template.updatedAt]))));
  }

  async insertInstall(install) {
    return this.#guard(() => this.#tenant(install.tenantId, async (tx) => {
      await tx.query(
        "INSERT INTO automation_installs (id, tenant_id, template_id, " +
          "template_version, workflow_id, price_minor, currency, " +
          "payment_reference, installed_at) " +
          `VALUES (${placeholders(9)}) ON CONFLICT (id) DO NOTHING`,
        [install.id, install.tenantId, install.templateId,
          install.templateVersion, install.workflowId, install.priceMinor,
          install.currency, install.paymentReference ?? null,
          install.installedAt]);
      return structuredClone(install);
    }));
  }

  /**
   * Persist a run + its steps. With an idempotency key the insert
   * is insert-or-return-existing exactly like triggerRun: same key +
   * same payloadHash deduplicates, different payload conflicts.
   * Without a key (or on later state saves) it upserts and replaces
   * the step set atomically.
   */
  async saveRun(run, { insertOnly = false } = {}) {
    return this.#guard(() => this.#tenant(run.tenantId, async (tx) => {
      const params = [run.id, run.tenantId, run.workflowId,
        run.workflowVersion, run.status, run.reason ?? null, run.source,
        run.idempotencyKey ?? null, run.payloadHash, json(run.context),
        json(run.logs ?? []), run.executedSteps, run.costUnits,
        Boolean(run.runQuotaCharged), Boolean(run.cancelRequested),
        run.nextStepId ?? null, run.resumeAt ?? null, run.createdAt,
        run.updatedAt, run.startedAt ?? null, run.finishedAt ?? null];
      if (insertOnly && run.idempotencyKey) {
        const inserted = await tx.query(
          `INSERT INTO automation_runs (${RUN_COLS}) ` +
            `VALUES (${placeholders(21)}) ON CONFLICT (tenant_id, workflow_id, ` +
            "idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING " +
            `RETURNING ${RUN_COLS}`,
          params);
        if (!inserted.rows.length) {
          const existing = await tx.query(
            `SELECT ${RUN_COLS} FROM automation_runs WHERE tenant_id = $1 ` +
              "AND workflow_id = $2 AND idempotency_key = $3",
            [run.tenantId, run.workflowId, run.idempotencyKey]);
          const row = existing.rows[0];
          if (row.payload_hash !== run.payloadHash) {
            throw new AutomationError("IDEMPOTENCY_CONFLICT",
              "idempotencyKey already used with a different payload");
          }
          return { run: toRun(row, structuredClone(run.steps)), deduplicated: true };
        }
      } else {
        await this.#upsert(tx, "automation_runs", RUN_COLS, params);
      }
      await tx.query(
        "DELETE FROM automation_run_steps WHERE run_id = $1", [run.id]);
      for (const step of run.steps ?? []) {
        await tx.query(
          "INSERT INTO automation_run_steps (run_id, tenant_id, step_id, " +
            "action, status, attempts, output, error, error_code, reason, " +
            "started_at, finished_at) " +
            `VALUES (${placeholders(12)})`,
          [run.id, run.tenantId, step.id, step.action, step.status,
            json(step.attempts ?? []),
            step.output === null || step.output === undefined
              ? null : json(step.output),
            step.error ?? null, step.errorCode ?? null, step.reason ?? null,
            step.startedAt ?? null, step.finishedAt ?? null]);
      }
      return { run: structuredClone(run), deduplicated: false };
    }));
  }

  /** Persist one tenant period's usage + limits override. */
  async saveQuotaUsage(tenantId, period, usage, limits = {}) {
    return this.#guard(() => this.#tenant(tenantId, async (tx) => {
      await tx.query(
        "INSERT INTO automation_quota_usage (tenant_id, period, runs, steps, " +
          "cost_units, limits) VALUES ($1,$2,$3,$4,$5,$6) " +
          "ON CONFLICT (tenant_id, period) DO UPDATE SET runs = EXCLUDED.runs, " +
          "steps = EXCLUDED.steps, cost_units = EXCLUDED.cost_units, " +
          "limits = EXCLUDED.limits",
        [tenantId, period, usage.runs, usage.steps, usage.costUnits,
          json(limits)]);
      return { tenantId, period, ...usage };
    }));
  }

  async insertAudit(entry, { tenantId = null } = {}) {
    const run = async (tx) => {
      await tx.query(
        "INSERT INTO automation_audit_log (actor, action, entity_id, detail, created_at, tenant_id) " +
          `VALUES (${placeholders(6)})`,
        [entry.actor, entry.action, entry.entityId,
          json(entry.detail ?? {}), entry.at, tenantId]);
    };
    return this.#guard(() => tenantId === null
      ? this.db.transaction(run)
      : this.#tenant(tenantId, run));
  }

  async setKillSwitchFlag(record) {
    return this.#guard(async () => {
      await this.db.query(
        "INSERT INTO automation_kill_switches (scope, enabled, updated_by, reason, updated_at) " +
          "VALUES ($1,$2,$3,$4,$5) ON CONFLICT (scope) DO UPDATE SET " +
          "enabled = EXCLUDED.enabled, updated_by = EXCLUDED.updated_by, " +
          "reason = EXCLUDED.reason, updated_at = EXCLUDED.updated_at",
        [record.flag, Boolean(record.value), record.by,
          record.reason ?? null, record.at]);
      return { ...record };
    });
  }

  // ---- snapshot / hydrate (service connection only; see header) ----

  async loadSnapshot() {
    return this.#guard(async () => {
      const workflows = await this.db.query(
        `SELECT ${WORKFLOW_COLS} FROM automation_workflows ORDER BY created_at, id`);
      const templates = await this.db.query(
        `SELECT ${TEMPLATE_COLS} FROM automation_templates ORDER BY created_at, id`);
      const installs = await this.db.query(
        "SELECT id, tenant_id, template_id, template_version, workflow_id, " +
          "price_minor, currency, payment_reference, installed_at " +
          "FROM automation_installs ORDER BY installed_at, id");
      const runs = await this.db.query(
        `SELECT ${RUN_COLS} FROM automation_runs ORDER BY created_at, id`);
      const steps = await this.db.query(
        "SELECT run_id, step_id, action, status, attempts, output, error, " +
          "error_code, reason, started_at, finished_at " +
          "FROM automation_run_steps ORDER BY run_id, step_id");
      const quota = await this.db.query(
        "SELECT tenant_id, period, runs, steps, cost_units, limits " +
          "FROM automation_quota_usage ORDER BY tenant_id, period");
      const audit = await this.db.query(
        "SELECT actor, action, entity_id, detail, created_at, tenant_id " +
          "FROM automation_audit_log ORDER BY id");
      const killSwitch = await this.db.query(
        "SELECT scope, enabled FROM automation_kill_switches");
      const stepsByRun = new Map();
      for (const r of steps.rows) {
        if (!stepsByRun.has(r.run_id)) stepsByRun.set(r.run_id, []);
        stepsByRun.get(r.run_id).push(toStep(r));
      }
      // Step order is definition order, which step_id sorting loses;
      // context.steps keys were built in definition order at trigger.
      const orderedSteps = (runRow) => {
        const byId = new Map((stepsByRun.get(runRow.id) ?? [])
          .map((s) => [s.id, s]));
        const order = Object.keys(runRow.context?.steps ?? {});
        const known = order.filter((id) => byId.has(id)).map((id) => byId.get(id));
        const rest = [...byId.values()].filter((s) => !order.includes(s.id));
        return [...known, ...rest];
      };
      return {
        workflows: workflows.rows.map(toWorkflow),
        templates: templates.rows.map(toTemplate),
        installs: installs.rows.map((r) => ({
          id: r.id, tenantId: r.tenant_id, templateId: r.template_id,
          templateVersion: r.template_version, workflowId: r.workflow_id,
          priceMinor: r.price_minor, currency: r.currency,
          paymentReference: r.payment_reference ?? null,
          installedAt: iso(r.installed_at),
        })),
        runs: runs.rows.map((r) => toRun(r, orderedSteps(r))),
        quotaUsage: quota.rows.map((r) => ({
          tenantId: r.tenant_id, period: r.period, runs: r.runs,
          steps: r.steps, costUnits: r.cost_units,
          limits: structuredClone(r.limits ?? {}),
        })),
        audit: audit.rows.map((r) => ({
          at: iso(r.created_at), actor: r.actor, action: r.action,
          entityId: r.entity_id, detail: structuredClone(r.detail ?? {}),
        })),
        killSwitchFlags: Object.fromEntries(
          killSwitch.rows.map((r) => [r.scope, r.enabled])),
      };
    });
  }

  async hydrate({ serviceOptions = {} } = {}) {
    const snapshot = await this.loadSnapshot();
    const service = new AutomationService(serviceOptions);
    for (const wf of snapshot.workflows) service.store.workflows.set(wf.id, wf);
    for (const tpl of snapshot.templates) service.store.templates.set(tpl.id, tpl);
    for (const install of snapshot.installs) {
      service.store.installs.set(install.id, install);
    }
    for (const run of snapshot.runs) {
      service.store.runs.set(run.id, run);
      if (run.idempotencyKey) {
        service.store.runByIdempotency.set(
          `${run.tenantId}|${run.workflowId}|${run.idempotencyKey}`, run.id);
      }
    }
    service.store.audit = snapshot.audit;
    for (const usage of snapshot.quotaUsage) {
      service.quota.usage.set(`${usage.tenantId}|${usage.period}`, {
        runs: usage.runs, steps: usage.steps, costUnits: usage.costUnits,
      });
      if (usage.limits && Object.keys(usage.limits).length) {
        service.quota.overrides.set(usage.tenantId, usage.limits);
      }
    }
    for (const [flag, value] of Object.entries(snapshot.killSwitchFlags)) {
      if (flag in service.killSwitch.flags) service.killSwitch.flags[flag] = value;
    }
    return service;
  }
}

export function createPostgresAutomationStore(db) {
  return new PostgresAutomationStore(db);
}

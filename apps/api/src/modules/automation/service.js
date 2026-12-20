import { createHash, randomUUID } from "node:crypto";
import { fail } from "./errors.js";
import { DefinitionRegistry } from "./definitions.js";
import { validateWorkflow } from "./validation.js";
import { Quota } from "./quota.js";
import { KillSwitch } from "./kill-switch.js";
import { Store } from "./store.js";
import { Engine } from "./engine.js";
import { verifyWebhook } from "./webhook.js";
import { scanData, isPlainObject } from "./schema.js";

export const TEMPLATE_CATEGORIES = Object.freeze([
  "education","productivity","finance","commerce","communication","utility","other",
]);
const hash = (v) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const clone = (v) => structuredClone(v);

function requireActor(tenantId, actorId) {
  if (!tenantId || typeof tenantId !== "string") fail("TENANT_REQUIRED", "tenantId is required");
  if (!actorId || typeof actorId !== "string") fail("ACTOR_REQUIRED", "actorId is required");
}

/**
 * Facade: workflows, marketplace templates, runs. Digital-only: templates are
 * declarative workflow definitions; installing copies data, never code.
 * Secrets are references resolved by the host — publishing strips every
 * secretRef into a named placeholder the installer must map to its own ref.
 */
export class AutomationService {
  constructor({ handlers = {}, secretResolver = null, quotaDefaults = {},
                now = () => new Date(), idGen = () => randomUUID(), sleep } = {}) {
    this.now = now; this.idGen = idGen; this.secretResolver = secretResolver;
    this.registry = new DefinitionRegistry();
    this.store = new Store();
    this.quota = new Quota({ defaults: quotaDefaults, now });
    this.killSwitch = new KillSwitch({ now: () => this.iso() });
    this.engine = new Engine({ store: this.store, registry: this.registry, quota: this.quota,
      killSwitch: this.killSwitch, handlers, secretResolver, now, ...(sleep ? { sleep } : {}) });
  }
  iso() { return this.now().toISOString(); }
  catalogue() { return this.registry.catalogue(); }
  registerDefinition(def) { return this.registry.register(def); }
  setKillSwitch(flag, value, opts) {
    const rec = this.killSwitch.set(flag, value, opts);
    this.store.auditLog({ at: this.iso(), actor: opts.by, action: "kill_switch", entityId: flag, detail: rec });
    return rec;
  }
  setQuota(tenantId, limits) { return this.quota.setLimits(tenantId, limits); }
  quotaUsage(tenantId) { return { usage: this.quota.usageFor(tenantId), limits: this.quota.limitsFor(tenantId) }; }

  // ---- workflows -------------------------------------------------------
  createWorkflow({ tenantId, actorId, definition }) {
    requireActor(tenantId, actorId);
    this.killSwitch.assertEnabled("module");
    const v = validateWorkflow(definition, this.registry);
    if (!v.ok) fail("VALIDATION_FAILED", "workflow definition invalid", { errors: v.errors });
    const wf = { id: this.idGen(), tenantId, ownerId: actorId, name: v.value.name,
      status: "draft", version: 1, definition: v.value,
      estimatedMaxCostUnits: v.estimatedMaxCostUnits,
      createdAt: this.iso(), updatedAt: this.iso() };
    this.store.workflows.set(wf.id, wf);
    return clone(wf);
  }
  #workflow(tenantId, workflowId) {
    const wf = this.store.workflows.get(workflowId);
    if (!wf || wf.tenantId !== tenantId) fail("WORKFLOW_NOT_FOUND", "workflow not found");
    return wf;
  }
  getWorkflow(tenantId, workflowId) { return clone(this.#workflow(tenantId, workflowId)); }
  listWorkflows(tenantId) {
    return [...this.store.workflows.values()].filter((w) => w.tenantId === tenantId).map(clone);
  }
  updateWorkflow({ tenantId, actorId, workflowId, definition, expectedVersion }) {
    requireActor(tenantId, actorId);
    const wf = this.#workflow(tenantId, workflowId);
    if (expectedVersion !== undefined && expectedVersion !== wf.version)
      fail("VERSION_CONFLICT", `workflow is at version ${wf.version}`);
    const v = validateWorkflow(definition, this.registry);
    if (!v.ok) fail("VALIDATION_FAILED", "workflow definition invalid", { errors: v.errors });
    wf.definition = v.value; wf.name = v.value.name;
    wf.estimatedMaxCostUnits = v.estimatedMaxCostUnits;
    wf.version++; wf.updatedAt = this.iso();
    return clone(wf);
  }
  setWorkflowStatus({ tenantId, actorId, workflowId, status }) {
    requireActor(tenantId, actorId);
    if (!["draft","enabled","disabled"].includes(status)) fail("STATUS_INVALID", "status must be draft|enabled|disabled");
    const wf = this.#workflow(tenantId, workflowId);
    if (status === "enabled") {
      const v = validateWorkflow(wf.definition, this.registry);
      if (!v.ok) fail("VALIDATION_FAILED", "workflow no longer valid", { errors: v.errors });
    }
    wf.status = status; wf.updatedAt = this.iso();
    return clone(wf);
  }

  // ---- runs ------------------------------------------------------------
  triggerRun({ tenantId, actorId = "system", workflowId, payload = {}, idempotencyKey, source }) {
    requireActor(tenantId, actorId);
    this.killSwitch.assertEnabled("module");
    const wf = this.#workflow(tenantId, workflowId);
    if (wf.status !== "enabled") fail("WORKFLOW_NOT_ENABLED", `workflow is ${wf.status}`);
    const triggerType = wf.definition.trigger.type;
    const src = source ?? triggerType;
    if (src !== triggerType)
      fail("TRIGGER_MISMATCH", `workflow trigger is ${triggerType}, cannot fire from ${src}`);
    if (!isPlainObject(payload)) fail("PAYLOAD_INVALID", "payload must be an object");
    const scan = scanData(payload, "payload");
    if (scan.length) fail("PAYLOAD_INVALID", scan.join("; "), { errors: scan });
    if (JSON.stringify(payload).length > 262144) fail("PAYLOAD_INVALID", "payload too large (max 256KB)");
    if (triggerType === "event") {
      const filter = wf.definition.trigger.config.filter ?? {};
      for (const [k, expected] of Object.entries(filter))
        if (JSON.stringify(payload[k]) !== JSON.stringify(expected))
          return { matched: false, run: null }; // honestly not fired, no run created
    }
    if (idempotencyKey !== undefined &&
        (typeof idempotencyKey !== "string" || !idempotencyKey.length || idempotencyKey.length > 200))
      fail("IDEMPOTENCY_INVALID", "idempotencyKey must be a string of 1-200 chars");
    const payloadHash = hash({ payload, src });
    if (idempotencyKey) {
      const existingId = this.store.runByIdempotency.get(`${tenantId}|${workflowId}|${idempotencyKey}`);
      if (existingId) {
        const existing = this.store.runs.get(existingId);
        if (existing.payloadHash !== payloadHash)
          fail("IDEMPOTENCY_CONFLICT", "idempotencyKey already used with a different payload");
        return { matched: true, run: clone(existing), deduplicated: true };
      }
    }
    const held = !this.killSwitch.isEnabled("executions");
    const run = {
      id: this.idGen(), tenantId, workflowId, workflowVersion: wf.version,
      status: held ? "held_disabled" : "queued", reason: held ? "executions_disabled" : null,
      source: src, idempotencyKey: idempotencyKey ?? null, payloadHash,
      context: { trigger: clone(payload), vars: {},
        steps: Object.fromEntries(wf.definition.steps.map((s) => [s.id, { output: null, status: "pending" }])) },
      steps: wf.definition.steps.map((s) => ({ id: s.id, action: s.action, status: "pending",
        attempts: [], output: null, error: null, errorCode: null, reason: null,
        startedAt: null, finishedAt: null })),
      logs: [], executedSteps: 0, costUnits: 0, runQuotaCharged: false,
      cancelRequested: false, nextStepId: null, resumeAt: null,
      createdAt: this.iso(), updatedAt: this.iso(), startedAt: null, finishedAt: null,
    };
    this.store.runs.set(run.id, run);
    if (idempotencyKey) this.store.runByIdempotency.set(`${tenantId}|${workflowId}|${idempotencyKey}`, run.id);
    return { matched: true, run: clone(run), deduplicated: false };
  }
  /** Inbound signed webhook -> run. Event id is the idempotency key (replay-safe). */
  async receiveWebhook({ tenantId, workflowId, rawBody, signatureHeader, eventId }) {
    this.killSwitch.assertEnabled("webhookInbound");
    const wf = this.#workflow(tenantId, workflowId);
    if (wf.definition.trigger.type !== "webhook") fail("TRIGGER_MISMATCH", "workflow trigger is not webhook");
    if (!eventId || typeof eventId !== "string") fail("EVENT_ID_REQUIRED", "eventId is required for replay protection");
    if (!this.secretResolver) fail("NO_HANDLER", "no secret resolver configured; webhook cannot be verified");
    const secret = await this.secretResolver(wf.definition.trigger.config.secretRef, { tenantId });
    if (!secret) fail("SECRET_NOT_FOUND", "webhook secret not found for workflow");
    const body = typeof rawBody === "string" ? rawBody : JSON.stringify(rawBody);
    const verdict = verifyWebhook(secret, body, signatureHeader,
      { nowSec: Math.floor(this.now().getTime() / 1000) });
    if (!verdict.ok) fail("SIGNATURE_INVALID", `webhook signature ${verdict.reason}`, { reason: verdict.reason });
    let payload;
    try { payload = JSON.parse(body); } catch { fail("PAYLOAD_INVALID", "webhook body must be JSON"); }
    return this.triggerRun({ tenantId, workflowId, payload, idempotencyKey: `webhook:${eventId}`, source: "webhook" });
  }
  executeRun(tenantId, runId) {
    const run = this.store.runs.get(runId);
    if (!run || run.tenantId !== tenantId) fail("RUN_NOT_FOUND", "run not found");
    return this.engine.execute(runId);
  }
  getRun(tenantId, runId) {
    const run = this.store.runs.get(runId);
    if (!run || run.tenantId !== tenantId) fail("RUN_NOT_FOUND", "run not found");
    return clone(run);
  }
  listRuns(tenantId, { workflowId, status } = {}) {
    return [...this.store.runs.values()]
      .filter((r) => r.tenantId === tenantId && (!workflowId || r.workflowId === workflowId) && (!status || r.status === status))
      .map(clone);
  }
  cancelRun({ tenantId, actorId, runId }) {
    requireActor(tenantId, actorId);
    const run = this.store.runs.get(runId);
    if (!run || run.tenantId !== tenantId) fail("RUN_NOT_FOUND", "run not found");
    if (["succeeded","failed","quota_exceeded","cancelled"].includes(run.status))
      fail("RUN_TERMINAL", `run already ${run.status}`);
    run.cancelRequested = true;
    if (run.status !== "running") { // queued/held/waiting cancel immediately
      run.status = "cancelled"; run.reason = "cancelled_by_caller";
      for (const s of run.steps) if (["pending","waiting"].includes(s.status)) s.status = "cancelled";
      run.finishedAt = this.iso();
    } // running: engine checks the flag between steps
    run.updatedAt = this.iso();
    return clone(run);
  }

  // ---- marketplace templates -------------------------------------------
  publishTemplate({ tenantId, actorId, workflowId, slug, name, description, category,
                    priceMinor = 0, currency = "BDT", version = "1.0.0" }) {
    requireActor(tenantId, actorId);
    this.killSwitch.assertEnabled("marketplacePublishing");
    const wf = this.#workflow(tenantId, workflowId);
    if (typeof slug !== "string" || !/^[a-z][a-z0-9-]{2,63}$/.test(slug)) fail("SLUG_INVALID", "slug must be 3-64 chars lowercase/hyphens");
    if (!TEMPLATE_CATEGORIES.includes(category)) fail("CATEGORY_INVALID", `category must be one of ${TEMPLATE_CATEGORIES.join("|")}`);
    for (const [field, obj] of [["name", name], ["description", description]])
      if (!isPlainObject(obj) || !obj.bn?.trim() || !obj.en?.trim())
        fail("LOCALE_REQUIRED", `${field} requires both bn and en`);
    if (!Number.isInteger(priceMinor) || priceMinor < 0) fail("PRICE_INVALID", "priceMinor must be a non-negative integer (minor units)");
    if (!/^[A-Z]{3}$/.test(currency)) fail("PRICE_INVALID", "currency must be a 3-letter code");
    if (!/^\d+\.\d+\.\d+$/.test(version)) fail("VERSION_INVALID", "version must be x.y.z");
    const existing = [...this.store.templates.values()]
      .find((t) => t.authorTenantId === tenantId && t.slug === slug);
    if (existing) {
      const cmp = version.split(".").map(Number), cur = existing.version.split(".").map(Number);
      const greater = cmp.some((n, i) => n !== cur[i] && n > cur[i] && cmp.slice(0, i).every((m, j) => m === cur[j]));
      if (!greater) fail("VERSION_NOT_NEWER", `template ${slug} is already at ${existing.version}`);
    }
    // Strip secret refs into named placeholders; template carries no secrets.
    const definition = clone(wf.definition);
    const requiredSecrets = [];
    const refToName = new Map();
    const strip = (obj) => {
      if (Array.isArray(obj)) return obj.forEach(strip);
      if (!isPlainObject(obj)) return;
      for (const [k, v] of Object.entries(obj)) {
        if (k === "secretRef" && typeof v === "string") {
          let name2 = refToName.get(v);
          if (!name2) {
            name2 = `secret_${requiredSecrets.length + 1}`;
            refToName.set(v, name2);
            requiredSecrets.push({ name: name2, placeholder: `$secret:${name2}` });
          }
          obj[k] = `$secret:${name2}`;
        } else strip(v);
      }
    };
    strip(definition);
    const tpl = existing ?? { id: this.idGen(), authorTenantId: tenantId, authorId: actorId,
      slug, installs: 0, createdAt: this.iso() };
    Object.assign(tpl, { name: clone(name), description: clone(description), category,
      priceMinor, currency, version, definition, requiredSecrets,
      status: "pending_review", review: null, updatedAt: this.iso() });
    this.store.templates.set(tpl.id, tpl);
    this.store.auditLog({ at: this.iso(), actor: actorId, action: "template_publish", entityId: tpl.id, detail: { slug, version } });
    return clone(tpl);
  }
  reviewTemplate({ reviewerId, templateId, decision, reason = null }) {
    if (!reviewerId) fail("ACTOR_REQUIRED", "reviewerId is required");
    const tpl = this.store.templates.get(templateId);
    if (!tpl) fail("TEMPLATE_NOT_FOUND", "template not found");
    if (tpl.status !== "pending_review") fail("TEMPLATE_NOT_PENDING", `template is ${tpl.status}`);
    if (reviewerId === tpl.authorId) fail("SELF_REVIEW", "author cannot review their own template");
    if (!["approved","rejected"].includes(decision)) fail("DECISION_INVALID", "decision must be approved|rejected");
    if (decision === "rejected" && !reason) fail("REASON_REQUIRED", "rejection requires a reason");
    tpl.status = decision;
    tpl.review = { reviewerId, decision, reason, at: this.iso() };
    tpl.updatedAt = this.iso();
    this.store.auditLog({ at: this.iso(), actor: reviewerId, action: "template_review", entityId: tpl.id, detail: { decision } });
    return clone(tpl);
  }
  listTemplates({ tenantId } = {}) {
    return [...this.store.templates.values()]
      .filter((t) => t.status === "approved" || (tenantId && t.authorTenantId === tenantId))
      .map(clone);
  }
  installTemplate({ tenantId, actorId, templateId, secretMapping = {}, paymentConfirmation = null, name }) {
    requireActor(tenantId, actorId);
    this.killSwitch.assertEnabled("module");
    const tpl = this.store.templates.get(templateId);
    if (!tpl || (tpl.status !== "approved" && tpl.authorTenantId !== tenantId))
      fail("TEMPLATE_NOT_FOUND", "template not found");
    if (tpl.status !== "approved") fail("TEMPLATE_NOT_APPROVED", `template is ${tpl.status}`);
    if (tpl.priceMinor > 0) {
      // Paid install needs a host-verified payment confirmation matching the
      // price exactly. Without it nothing is installed — never fake-paid.
      const p = paymentConfirmation;
      if (!p || !p.provider || !p.reference || p.amountMinor !== tpl.priceMinor || p.currency !== tpl.currency)
        fail("PAYMENT_REQUIRED", `template costs ${tpl.priceMinor} ${tpl.currency}; verified paymentConfirmation required`);
    }
    const definition = clone(tpl.definition);
    const missing = [];
    const fill = (obj) => {
      if (Array.isArray(obj)) return obj.forEach(fill);
      if (!isPlainObject(obj)) return;
      for (const [k, v] of Object.entries(obj)) {
        if (k === "secretRef" && typeof v === "string" && v.startsWith("$secret:")) {
          const key = v.slice("$secret:".length);
          if (!secretMapping[key]) missing.push(key); else obj[k] = secretMapping[key];
        } else fill(v);
      }
    };
    fill(definition);
    if (missing.length) fail("SECRET_MAPPING_REQUIRED", `map secret placeholders: ${[...new Set(missing)].join(", ")}`,
      { missing: [...new Set(missing)] });
    if (name) definition.name = name;
    const wf = this.createWorkflow({ tenantId, actorId, definition }); // draft, disabled until enabled
    const install = { id: this.idGen(), tenantId, templateId: tpl.id, templateVersion: tpl.version,
      workflowId: wf.id, priceMinor: tpl.priceMinor, currency: tpl.currency,
      paymentReference: paymentConfirmation?.reference ?? null, installedAt: this.iso() };
    this.store.installs.set(install.id, install);
    tpl.installs++;
    return { install: clone(install), workflow: wf };
  }
  stats(tenantId) {
    const runs = [...this.store.runs.values()].filter((r) => r.tenantId === tenantId);
    const byStatus = {};
    for (const r of runs) byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
    return { workflows: this.listWorkflows(tenantId).length, runs: runs.length, runsByStatus: byStatus,
      quota: this.quotaUsage(tenantId), killSwitch: this.killSwitch.snapshot().flags };
  }
}

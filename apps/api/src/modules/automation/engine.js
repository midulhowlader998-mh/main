import { AutomationError, fail } from "./errors.js";
import { resolveTemplates, evaluateCondition } from "./expressions.js";
import { assertSafeHttpsUrl, signWebhook } from "./webhook.js";
import { validateConfig } from "./schema.js";

// Run engine. Honest states only:
//   run:  queued -> running -> succeeded | failed | quota_exceeded | cancelled
//         queued|running -> held_disabled (kill-switch; resumable, not dropped)
//         running -> waiting (delay step; resumeAt) -> running
//   step: pending -> running -> succeeded | failed | no_handler | quota_exceeded
//         pending -> skipped (branch not taken / run ended) | waiting (delay)
// A handlerRequired action with no host handler ends no_handler — never a
// fake success. Handlers receive a stable step idempotency key
// `${runId}:${stepId}` so a retry cannot double-apply at a handler that
// honours idempotency. No step ever executes user-supplied code: pure actions
// are the fixed set below, everything else is a host-injected function.
export const RUN_STATUSES = Object.freeze(["queued","running","waiting","held_disabled","succeeded","failed","quota_exceeded","cancelled"]);
export const STEP_STATUSES = Object.freeze(["pending","running","waiting","succeeded","failed","skipped","no_handler","quota_exceeded","cancelled"]);
const TERMINAL = new Set(["succeeded","failed","quota_exceeded","cancelled"]);
const MAX_OUTPUT_BYTES = 65536;

export class Engine {
  constructor({ store, registry, quota, killSwitch, handlers = {}, secretResolver = null,
                now = () => new Date(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
    this.store = store; this.registry = registry; this.quota = quota;
    this.killSwitch = killSwitch; this.handlers = handlers;
    this.secretResolver = secretResolver; this.now = now; this.sleep = sleep;
    this.inFlight = new Map(); // runId -> Promise (concurrent execute dedupe)
    for (const [id, h] of Object.entries(handlers))
      if (typeof h !== "function") fail("HANDLER_INVALID", `handler ${id} must be a host function`);
  }
  iso() { return this.now().toISOString(); }

  /** Execute/resume a run. Concurrent calls for the same run share one execution. */
  execute(runId) {
    if (this.inFlight.has(runId)) return this.inFlight.get(runId);
    const p = this.#execute(runId).finally(() => this.inFlight.delete(runId));
    this.inFlight.set(runId, p);
    return p;
  }

  async #execute(runId) {
    const run = this.store.runs.get(runId);
    if (!run) fail("RUN_NOT_FOUND", `run not found: ${runId}`);
    if (TERMINAL.has(run.status)) return structuredClone(run);
    const workflow = this.store.workflows.get(run.workflowId);
    if (!workflow) fail("WORKFLOW_NOT_FOUND", `workflow not found: ${run.workflowId}`);

    if (!this.killSwitch.isEnabled("executions")) {
      run.status = "held_disabled"; run.updatedAt = this.iso();
      return structuredClone(run);
    }
    // Concurrency cap per tenant (count other running runs).
    const limits = this.quota.limitsFor(run.tenantId);
    const running = [...this.store.runs.values()]
      .filter((r) => r.tenantId === run.tenantId && r.status === "running" && r.id !== run.id).length;
    if (running >= limits.maxConcurrentRuns) {
      run.status = "queued"; run.reason = "concurrency_limit"; run.updatedAt = this.iso();
      return structuredClone(run);
    }
    // Charge the run quota once, at first real execution start (not while held).
    if (!run.runQuotaCharged) {
      const q = this.quota.consume(run.tenantId, { runs: 1 });
      if (!q.ok) {
        run.status = "quota_exceeded"; run.reason = `quota_${q.exceeded}`;
        this.#skipPending(run); run.finishedAt = this.iso(); run.updatedAt = this.iso();
        return structuredClone(run);
      }
      run.runQuotaCharged = true;
    }
    if (run.status === "waiting" && run.resumeAt && this.now() < new Date(run.resumeAt))
      return structuredClone(run); // delay not elapsed yet

    run.status = "running"; run.reason = null;
    run.startedAt ??= this.iso(); run.updatedAt = this.iso();
    const byId = new Map(workflow.definition.steps.map((s) => [s.id, s]));
    const ctx = run.context; // {trigger, vars, steps:{id:{output,status}}}
    let currentId = run.nextStepId ?? workflow.definition.entryStepId;

    while (currentId) {
      if (run.cancelRequested) return this.#finish(run, "cancelled", "cancelled_by_caller");
      if (!this.killSwitch.isEnabled("executions")) {
        run.status = "held_disabled"; run.nextStepId = currentId; run.updatedAt = this.iso();
        return structuredClone(run);
      }
      const stepDef = byId.get(currentId);
      const step = run.steps.find((s) => s.id === currentId);
      const actionDef = this.registry.action(stepDef.action);

      if (run.executedSteps >= workflow.definition.limits.maxStepsPerRun) {
        step.status = "quota_exceeded"; step.reason = "max_steps_per_run";
        return this.#finish(run, "quota_exceeded", "max_steps_per_run");
      }
      if (run.costUnits + actionDef.costUnits > workflow.definition.limits.maxCostUnitsPerRun) {
        step.status = "quota_exceeded"; step.reason = "max_cost_units_per_run";
        return this.#finish(run, "quota_exceeded", "max_cost_units_per_run");
      }

      // Delay: park the run instead of sleeping in-process.
      if (stepDef.action === "delay" && step.status !== "waiting") {
        const seconds = stepDef.config.seconds;
        const q = this.quota.consume(run.tenantId, { steps: 1, costUnits: actionDef.costUnits });
        if (!q.ok) { step.status = "quota_exceeded"; step.reason = `quota_${q.exceeded}`; return this.#finish(run, "quota_exceeded", step.reason); }
        run.executedSteps++; run.costUnits += actionDef.costUnits;
        if (seconds > 0) {
          step.status = "waiting"; step.startedAt ??= this.iso();
          run.status = "waiting"; run.nextStepId = currentId;
          run.resumeAt = new Date(this.now().getTime() + seconds * 1000).toISOString();
          run.updatedAt = this.iso();
          return structuredClone(run);
        }
        step.status = "succeeded"; step.output = { delayedSeconds: 0 };
        ctx.steps[step.id] = { output: step.output, status: "succeeded" };
        currentId = stepDef.next; continue;
      }
      if (stepDef.action === "delay" && step.status === "waiting") {
        step.status = "succeeded"; step.finishedAt = this.iso();
        step.output = { delayedSeconds: stepDef.config.seconds };
        ctx.steps[step.id] = { output: step.output, status: "succeeded" };
        run.resumeAt = null;
        currentId = stepDef.next; continue;
      }

      const outcome = await this.#runStep(run, workflow, stepDef, step, actionDef, ctx);
      if (outcome.kind === "quota") return this.#finish(run, "quota_exceeded", outcome.reason);
      if (outcome.kind === "failed") {
        const onError = stepDef.onError ?? "fail";
        if (onError === "continue") { currentId = stepDef.next; continue; }
        if (onError && typeof onError === "object" && onError.goto) { currentId = onError.goto; continue; }
        return this.#finish(run, "failed", outcome.reason);
      }
      currentId = outcome.next;
    }
    return this.#finish(run, "succeeded", null);
  }

  async #runStep(run, workflow, stepDef, step, actionDef, ctx) {
    step.status = "running"; step.startedAt ??= this.iso();
    const maxAttempts = stepDef.retry?.maxAttempts ?? 1;
    let lastError = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      // Meter every attempt before it runs; quota failure = step never runs.
      const q = this.quota.consume(run.tenantId, { steps: 1, costUnits: actionDef.costUnits });
      if (!q.ok) { step.status = "quota_exceeded"; step.reason = `quota_${q.exceeded}`; return { kind: "quota", reason: step.reason }; }
      run.executedSteps++; run.costUnits += actionDef.costUnits;
      step.attempts.push({ attempt, at: this.iso(), outcome: "running" });
      const rec = step.attempts[step.attempts.length - 1];
      try {
        const output = await this.#dispatch(run, stepDef, actionDef, ctx);
        const bytes = JSON.stringify(output ?? null).length;
        if (bytes > MAX_OUTPUT_BYTES) throw new AutomationError("OUTPUT_TOO_LARGE", `step output ${bytes}B exceeds ${MAX_OUTPUT_BYTES}B`);
        rec.outcome = "ok";
        step.status = "succeeded"; step.output = output ?? {}; step.finishedAt = this.iso(); step.error = null;
        ctx.steps[step.id] = { output: step.output, status: "succeeded" };
        run.updatedAt = this.iso();
        const next = stepDef.action === "condition"
          ? (output.result ? stepDef.onTrue : stepDef.onFalse) : stepDef.next;
        return { kind: "ok", next: next ?? null };
      } catch (e) {
        rec.outcome = "error"; rec.errorCode = e.code ?? "HANDLER_ERROR";
        lastError = e;
        if (e.code === "NO_HANDLER") {
          step.status = "no_handler"; step.error = e.message; step.finishedAt = this.iso();
          ctx.steps[step.id] = { output: null, status: "no_handler" };
          return { kind: "failed", reason: "no_handler" };
        }
        const retryable = e.retryable === true || [408,429,500,502,503,504].includes(e.statusCode);
        if (!retryable || attempt === maxAttempts) break;
        const backoff = (stepDef.retry?.backoffMs ?? 0) * 2 ** (attempt - 1);
        if (backoff > 0) await this.sleep(Math.min(backoff, 60000));
      }
    }
    step.status = "failed"; step.error = lastError?.message ?? "step failed";
    step.errorCode = lastError?.code ?? "HANDLER_ERROR"; step.finishedAt = this.iso();
    ctx.steps[step.id] = { output: null, status: "failed" };
    run.updatedAt = this.iso();
    return { kind: "failed", reason: step.errorCode };
  }

  async #dispatch(run, stepDef, actionDef, ctx) {
    const config = resolveTemplates(stepDef.config ?? {}, ctx);
    // Re-validate after template resolution (a template can inject bad types/URLs).
    const errors = validateConfig(actionDef.fields, config, "config");
    if (errors.length) throw new AutomationError("CONFIG_INVALID", errors.join("; "), { errors });
    switch (stepDef.action) {
      case "condition": return { result: evaluateCondition(stepDef.config.condition, ctx) };
      case "transform": return { ...config.mapping };
      case "set_variable": ctx.vars[config.name] = config.value; return { name: config.name, value: config.value };
      case "log": run.logs.push({ at: this.iso(), stepId: stepDef.id, message: String(config.message).slice(0, 500) });
        return { logged: true };
      case "delay": return { delayedSeconds: config.seconds }; // handled in main loop
    }
    if (stepDef.action === "http_request" || stepDef.action === "send_webhook")
      assertSafeHttpsUrl(config.url);
    const handler = this.handlers[stepDef.action];
    if (typeof handler !== "function")
      throw new AutomationError("NO_HANDLER", `no host handler configured for action ${stepDef.action}; step not executed`);
    let payload = config;
    if (stepDef.action === "send_webhook") {
      // Engine signs; the transport handler only delivers. Secret resolved by
      // the host from secretRef — never present in workflow/run records.
      if (!this.secretResolver) throw new AutomationError("NO_HANDLER", "no secret resolver configured for send_webhook");
      const secret = await this.secretResolver(config.secretRef, { tenantId: run.tenantId });
      if (!secret) throw new AutomationError("SECRET_NOT_FOUND", `secret not found for ref ${config.secretRef}`);
      const signed = signWebhook(secret, JSON.stringify({ event: "automation.webhook", runId: run.id, stepId: stepDef.id, data: config.payload }),
        Math.floor(this.now().getTime() / 1000));
      payload = { url: config.url, method: "POST", body: signed.body,
        headers: { "content-type": "application/json", "x-automation-signature": signed.header,
                   "x-automation-event-id": `${run.id}:${stepDef.id}` } };
    }
    const result = await handler(payload, {
      tenantId: run.tenantId, workflowId: run.workflowId, runId: run.id, stepId: stepDef.id,
      idempotencyKey: `${run.id}:${stepDef.id}`, scopes: actionDef.scopes ?? [],
      secretRef: config.secretRef ?? null,
    });
    if (result === undefined || result === null) return {};
    return typeof result === "object" ? result : { value: result };
  }

  #skipPending(run) {
    for (const s of run.steps) if (s.status === "pending") s.status = "skipped";
  }
  #finish(run, status, reason) {
    this.#skipPending(run);
    run.status = status; run.reason = reason; run.nextStepId = null; run.resumeAt = null;
    run.finishedAt = this.iso(); run.updatedAt = this.iso();
    return structuredClone(run);
  }
}

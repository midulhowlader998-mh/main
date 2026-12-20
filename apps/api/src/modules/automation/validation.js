import { validateConfig, scanData, isPlainObject } from "./schema.js";
import { validateTemplates, validateCondition } from "./expressions.js";
import { FORBIDDEN_ACTIONS } from "./definitions.js";
import { isSafeHttpsUrl } from "./webhook.js";

export const MAX_STEPS = 50;
const STEP_ID = /^[a-z][a-z0-9_-]{0,63}$/;

/** 5-field cron subset: numbers, *, ranges, steps, lists. No @aliases, no seconds. */
export function validateCron(expr) {
  if (typeof expr !== "string") return "cron must be a string";
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return "cron must have 5 fields (minute hour day month weekday)";
  const ranges = [[0,59],[0,23],[1,31],[1,12],[0,7]];
  for (let i = 0; i < 5; i++) {
    for (const piece of parts[i].split(",")) {
      const m = piece.match(/^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/);
      if (!m) return `cron field ${i + 1} invalid: ${piece}`;
      if (m[2] !== undefined && (Number(m[2]) < 1 || Number(m[2]) > ranges[i][1])) return `cron step invalid: ${piece}`;
      if (m[1] !== "*") for (const n of m[1].split("-").map(Number))
        if (n < ranges[i][0] || n > ranges[i][1]) return `cron value out of range: ${piece}`;
    }
  }
  return null;
}
function validTimezone(tz) {
  try { Intl.DateTimeFormat("en", { timeZone: tz }); return true; } catch { return false; }
}
const FORBIDDEN_HEADERS = new Set(["host","content-length","authorization","cookie","connection"]);

/**
 * Validate a workflow builder definition. Returns {ok, errors, value,
 * estimatedMaxCostUnits}. `value` is a normalized clone (defaults filled).
 * Graph rules: entry = steps[0] unless entryStepId; edges next / onTrue /
 * onFalse / onError.goto; no cycles (loops are not supported — a workflow is
 * a DAG, which bounds cost), no unreachable steps, condition steps branch,
 * other steps must not.
 */
export function validateWorkflow(def, registry) {
  const errors = [];
  if (!isPlainObject(def)) return { ok: false, errors: ["workflow must be an object"] };
  errors.push(...scanData(def, "workflow"));
  if (JSON.stringify(def).length > 262144) errors.push("workflow definition too large (max 256KB)");
  if (typeof def.name !== "string" || def.name.trim().length < 3 || def.name.length > 120)
    errors.push("name must be 3-120 chars");

  // Trigger
  const trigger = def.trigger;
  let triggerDef = null;
  if (!isPlainObject(trigger) || typeof trigger.type !== "string") errors.push("trigger {type, config} is required");
  else {
    triggerDef = registry.trigger(trigger.type);
    if (!triggerDef) errors.push(`unknown trigger type: ${trigger.type}`);
    else {
      errors.push(...validateConfig(triggerDef.fields, trigger.config ?? {}, "trigger.config"));
      if (trigger.type === "schedule") {
        const c = validateCron(trigger.config?.cron); if (c) errors.push(`trigger.config.cron: ${c}`);
        const tz = trigger.config?.timezone ?? "Asia/Dhaka";
        if (!validTimezone(tz)) errors.push(`trigger.config.timezone: invalid IANA timezone ${tz}`);
      }
      if (trigger.type === "event" && trigger.config?.filter !== undefined && !isPlainObject(trigger.config.filter))
        errors.push("trigger.config.filter must be an object");
    }
  }

  // Limits
  const limits = { maxStepsPerRun: MAX_STEPS, maxCostUnitsPerRun: 500, ...(def.limits ?? {}) };
  if (!Number.isInteger(limits.maxStepsPerRun) || limits.maxStepsPerRun < 1 || limits.maxStepsPerRun > MAX_STEPS)
    errors.push(`limits.maxStepsPerRun must be 1-${MAX_STEPS}`);
  if (!Number.isInteger(limits.maxCostUnitsPerRun) || limits.maxCostUnitsPerRun < 0 || limits.maxCostUnitsPerRun > 100000)
    errors.push("limits.maxCostUnitsPerRun must be 0-100000");

  // Steps
  const steps = def.steps;
  if (!Array.isArray(steps) || steps.length < 1 || steps.length > MAX_STEPS) {
    errors.push(`steps must be an array of 1-${MAX_STEPS}`);
    return { ok: false, errors };
  }
  const ids = new Set();
  for (const [i, s] of steps.entries()) {
    const p = `steps[${i}]`;
    if (!isPlainObject(s)) { errors.push(`${p} must be an object`); continue; }
    if (typeof s.id !== "string" || !STEP_ID.test(s.id)) errors.push(`${p}.id must match ${STEP_ID}`);
    else if (ids.has(s.id)) errors.push(`${p}.id duplicate: ${s.id}`); else ids.add(s.id);
    if (typeof s.action !== "string") { errors.push(`${p}.action is required`); continue; }
    if (FORBIDDEN_ACTIONS.includes(s.action)) {
      errors.push(`${p}.action ${s.action} is forbidden: no arbitrary code execution`); continue;
    }
    const actionDef = registry.action(s.action);
    if (!actionDef) { errors.push(`${p}.action unknown: ${s.action}`); continue; }
    errors.push(...validateConfig(actionDef.fields, s.config ?? {}, `${p}.config`));
    if (s.action === "condition") errors.push(...validateCondition(s.config?.condition, `${p}.config.condition`));
    if (s.action === "transform") {
      const m = s.config?.mapping;
      if (isPlainObject(m)) {
        if (!Object.keys(m).length) errors.push(`${p}.config.mapping must not be empty`);
        for (const k of Object.keys(m)) if (!/^[a-z][a-zA-Z0-9_]{0,63}$/.test(k)) errors.push(`${p}.config.mapping.${k}: invalid target field`);
      }
    }
    if (s.action === "http_request") {
      const url = s.config?.url;
      if (typeof url === "string" && !url.includes("{{") && !isSafeHttpsUrl(url))
        errors.push(`${p}.config.url must be a public https URL`);
      if (isPlainObject(s.config?.headers))
        for (const h of Object.keys(s.config.headers))
          if (FORBIDDEN_HEADERS.has(h.toLowerCase()))
            errors.push(`${p}.config.headers.${h}: forbidden header (auth comes from secretRef)`);
    }
    if (s.action === "send_webhook") {
      const url = s.config?.url;
      if (typeof url === "string" && !url.includes("{{") && !isSafeHttpsUrl(url))
        errors.push(`${p}.config.url must be a public https URL`);
    }
    const retry = s.retry ?? { maxAttempts: 1 };
    if (!Number.isInteger(retry.maxAttempts) || retry.maxAttempts < 1 || retry.maxAttempts > 3)
      errors.push(`${p}.retry.maxAttempts must be 1-3`);
    if (retry.backoffMs !== undefined && (!Number.isInteger(retry.backoffMs) || retry.backoffMs < 0 || retry.backoffMs > 60000))
      errors.push(`${p}.retry.backoffMs must be 0-60000`);
    const onError = s.onError ?? "fail";
    if (!(["fail","continue"].includes(onError) || (isPlainObject(onError) && typeof onError.goto === "string")))
      errors.push(`${p}.onError must be "fail" | "continue" | {goto: stepId}`);
    if (s.action === "condition") {
      if (!s.onTrue) errors.push(`${p}.onTrue is required for condition steps`);
      if (s.next) errors.push(`${p}.next not allowed on condition steps (use onTrue/onFalse)`);
    } else if (s.onTrue || s.onFalse) errors.push(`${p}.onTrue/onFalse only allowed on condition steps`);
  }
  // References + templates (need full id set first)
  const byId = new Map(steps.filter(isPlainObject).map((s) => [s.id, s]));
  for (const [i, s] of steps.entries()) {
    if (!isPlainObject(s)) continue;
    for (const ref of ["next","onTrue","onFalse"])
      if (s[ref] !== undefined && s[ref] !== null && !byId.has(s[ref]))
        errors.push(`steps[${i}].${ref} references unknown step: ${s[ref]}`);
    if (isPlainObject(s.onError) && s.onError.goto && !byId.has(s.onError.goto))
      errors.push(`steps[${i}].onError.goto references unknown step: ${s.onError.goto}`);
    validateTemplates(s.config ?? {}, `steps[${i}].config`, ids, errors);
  }
  const entry = def.entryStepId ?? steps[0]?.id;
  if (!byId.has(entry)) errors.push(`entryStepId unknown: ${entry}`);
  if (errors.length) return { ok: false, errors };

  // Reachability + cycle detection over all edges.
  const edges = (s) => [s.next, s.onTrue, s.onFalse, isPlainObject(s.onError) ? s.onError.goto : null].filter(Boolean);
  const seen = new Set(), stack = new Set();
  let cycle = null;
  const dfs = (id) => {
    if (cycle) return;
    if (stack.has(id)) { cycle = id; return; }
    if (seen.has(id)) return;
    seen.add(id); stack.add(id);
    for (const e of edges(byId.get(id))) dfs(e);
    stack.delete(id);
  };
  dfs(entry);
  if (cycle) errors.push(`workflow graph has a cycle at step ${cycle} (loops are not supported)`);
  for (const id of ids) if (!seen.has(id)) errors.push(`step ${id} is unreachable from entry`);
  if (errors.length) return { ok: false, errors };

  // Worst-path cost estimate (DAG longest path, retries multiply step cost).
  const memo = new Map();
  const pathCost = (id) => {
    if (memo.has(id)) return memo.get(id);
    const s = byId.get(id), d = registry.action(s.action);
    const own = d.costUnits * (s.retry?.maxAttempts ?? 1);
    const rest = Math.max(0, ...edges(s).map(pathCost));
    memo.set(id, own + rest);
    return own + rest;
  };
  const estimatedMaxCostUnits = pathCost(entry);
  if (estimatedMaxCostUnits > limits.maxCostUnitsPerRun)
    errors.push(`estimated worst-path cost ${estimatedMaxCostUnits} exceeds limits.maxCostUnitsPerRun ${limits.maxCostUnitsPerRun}`);
  if (errors.length) return { ok: false, errors, estimatedMaxCostUnits };

  const value = structuredClone(def);
  value.entryStepId = entry;
  value.limits = limits;
  if (value.trigger.type === "schedule") value.trigger.config.timezone ??= "Asia/Dhaka";
  for (const s of value.steps) {
    s.config ??= {}; s.retry ??= { maxAttempts: 1 }; s.onError ??= "fail";
    if (s.action !== "condition") s.next ??= null;
    else s.onFalse ??= null;
  }
  return { ok: true, errors: [], value, estimatedMaxCostUnits };
}

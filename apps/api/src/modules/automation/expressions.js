import { AutomationError } from "./errors.js";
import { isPlainObject } from "./schema.js";

// Safe declarative expressions only: {{trigger.a.b}}, {{steps.id.output.x}},
// {{vars.name}}. No function calls, no operators, no prototype access.
const TEMPLATE_RE = /\{\{\s*([^{}]+?)\s*\}\}/g;
const PATH_RE = /^(trigger|vars|steps\.[a-z][a-z0-9_-]{0,63}\.output)(\.[a-zA-Z0-9_]+)*$/;
const BLOCKED = new Set(["__proto__","constructor","prototype"]);

// SEC-22: recursion depth cap — a deeply nested config/trigger value
// must fail as a validation error, not stack-overflow the process.
export const MAX_TEMPLATE_DEPTH = 32;

export function templatePaths(value, out = [], depth = 0) {
  if (depth > MAX_TEMPLATE_DEPTH)
    throw new AutomationError("TEMPLATE_TOO_DEEP", `value nested deeper than ${MAX_TEMPLATE_DEPTH}`);
  if (typeof value === "string") for (const m of value.matchAll(TEMPLATE_RE)) out.push(m[1].trim());
  else if (Array.isArray(value)) value.forEach((v) => templatePaths(v, out, depth + 1));
  else if (isPlainObject(value)) Object.values(value).forEach((v) => templatePaths(v, out, depth + 1));
  return out;
}
export function validateTemplates(value, path, stepIds, errors) {
  let paths;
  try { paths = templatePaths(value); }
  catch { errors.push(`${path}: nested deeper than ${MAX_TEMPLATE_DEPTH}`); return; }
  for (const p of paths) {
    if (!PATH_RE.test(p) || p.split(".").some((s) => BLOCKED.has(s))) {
      errors.push(`${path}: invalid template {{${p}}} (allowed: trigger.*, vars.*, steps.<id>.output.*)`); continue;
    }
    if (p.startsWith("steps.") && stepIds && !stepIds.has(p.split(".")[1]))
      errors.push(`${path}: template references unknown step ${p.split(".")[1]}`);
  }
  if (typeof value === "string" && (value.includes("{{") !== value.includes("}}")))
    errors.push(`${path}: unbalanced template braces`);
}
export function resolvePath(path, ctx) {
  let cur = ctx;
  for (const seg of path.split(".")) {
    if (BLOCKED.has(seg) || cur === null || typeof cur !== "object" || !(seg in cur)) return undefined;
    cur = cur[seg];
  }
  return cur;
}
/** Whole-string template preserves type; embedded templates stringify primitives. */
export function resolveTemplates(value, ctx, depth = 0) {
  if (depth > MAX_TEMPLATE_DEPTH)
    throw new AutomationError("TEMPLATE_TOO_DEEP", `value nested deeper than ${MAX_TEMPLATE_DEPTH}`);
  if (typeof value === "string") {
    const whole = value.match(/^\{\{\s*([^{}]+?)\s*\}\}$/);
    if (whole) return structuredClone(resolvePath(whole[1].trim(), ctx) ?? null);
    return value.replace(TEMPLATE_RE, (_, p) => {
      const v = resolvePath(p.trim(), ctx);
      if (v === undefined || v === null) return "";
      if (typeof v === "object") throw new AutomationError("TEMPLATE_NOT_SCALAR", `{{${p.trim()}}} is an object; use it as a whole value`);
      return String(v).slice(0, 2000);
    });
  }
  if (Array.isArray(value)) return value.map((v) => resolveTemplates(v, ctx, depth + 1));
  if (isPlainObject(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolveTemplates(v, ctx, depth + 1)]));
  return value;
}

export const CONDITION_OPS = Object.freeze(["eq","ne","gt","gte","lt","lte","contains","in","exists","truthy"]);
export function validateCondition(c, path = "condition") {
  const errors = [];
  if (!isPlainObject(c)) return [`${path} must be an object {field, op, value}`];
  for (const k of Object.keys(c)) if (!["field","op","value"].includes(k)) errors.push(`${path}.${k}: unknown field`);
  if (typeof c.field !== "string" || !PATH_RE.test(c.field)) errors.push(`${path}.field must be trigger.* | vars.* | steps.<id>.output.*`);
  if (!CONDITION_OPS.includes(c.op)) errors.push(`${path}.op must be one of ${CONDITION_OPS.join("|")}`);
  if (!["exists","truthy"].includes(c.op) && !("value" in c)) errors.push(`${path}.value is required for op ${c.op}`);
  return errors;
}
export function evaluateCondition(c, ctx) {
  const left = resolvePath(c.field, ctx), right = resolveTemplates(c.value, ctx);
  switch (c.op) {
    case "exists": return left !== undefined && left !== null;
    case "truthy": return !!left;
    case "eq": return JSON.stringify(left) === JSON.stringify(right);
    case "ne": return JSON.stringify(left) !== JSON.stringify(right);
    case "gt": case "gte": case "lt": case "lte": {
      if (typeof left !== "number" || typeof right !== "number")
        throw new AutomationError("CONDITION_TYPE", `${c.op} needs numbers, got ${typeof left} and ${typeof right}`);
      return c.op === "gt" ? left > right : c.op === "gte" ? left >= right : c.op === "lt" ? left < right : left <= right;
    }
    case "contains":
      if (typeof left === "string") return left.includes(String(right));
      if (Array.isArray(left)) return left.some((x) => JSON.stringify(x) === JSON.stringify(right));
      throw new AutomationError("CONDITION_TYPE", "contains needs a string or array field");
    case "in":
      if (!Array.isArray(right)) throw new AutomationError("CONDITION_TYPE", "in needs an array value");
      return right.some((x) => JSON.stringify(x) === JSON.stringify(left));
    default: throw new AutomationError("CONDITION_OP", `unknown op ${c.op}`);
  }
}

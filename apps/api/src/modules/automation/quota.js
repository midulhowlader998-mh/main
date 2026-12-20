import { fail } from "./errors.js";

// Quota + cost caps. Cost units are an abstract meter (each action definition
// declares costUnits); the host maps units to plan limits / billing. Charging
// is all-or-nothing per consume() and happens per attempted step, so a failed
// attempt that consumed resources is still metered — documented, not hidden.
export const DEFAULT_QUOTA = Object.freeze({
  maxRunsPerPeriod: 1000, maxStepsPerPeriod: 20000, maxCostUnitsPerPeriod: 50000,
  maxConcurrentRuns: 5,
});
export class Quota {
  constructor({ defaults = {}, now = () => new Date() } = {}) {
    this.now = now;
    this.defaults = { ...DEFAULT_QUOTA, ...defaults };
    this.validateLimits(this.defaults);
    this.overrides = new Map(); // tenantId -> limits
    this.usage = new Map();     // `${tenantId}|${period}` -> {runs, steps, costUnits}
  }
  validateLimits(l) {
    for (const k of Object.keys(DEFAULT_QUOTA))
      if (!Number.isInteger(l[k]) || l[k] < 0) fail("QUOTA_INVALID", `${k} must be a non-negative integer`);
  }
  setLimits(tenantId, limits) {
    const merged = { ...this.limitsFor(tenantId), ...limits };
    this.validateLimits(merged);
    this.overrides.set(tenantId, merged);
    return { ...merged };
  }
  limitsFor(tenantId) { return { ...(this.overrides.get(tenantId) ?? this.defaults) }; }
  periodKey(at = this.now()) {
    const d = at instanceof Date ? at : new Date(at);
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  }
  usageFor(tenantId, period = this.periodKey()) {
    return { ...(this.usage.get(`${tenantId}|${period}`) ?? { runs: 0, steps: 0, costUnits: 0 }), period };
  }
  /** Returns {ok} or {ok:false, exceeded:'runs'|'steps'|'costUnits', ...}; charges only if ok. */
  consume(tenantId, { runs = 0, steps = 0, costUnits = 0 } = {}) {
    const limits = this.limitsFor(tenantId), period = this.periodKey();
    const key = `${tenantId}|${period}`;
    const cur = this.usage.get(key) ?? { runs: 0, steps: 0, costUnits: 0 };
    const next = { runs: cur.runs + runs, steps: cur.steps + steps, costUnits: cur.costUnits + costUnits };
    if (next.runs > limits.maxRunsPerPeriod) return { ok: false, exceeded: "runs", usage: { ...cur, period }, limits };
    if (next.steps > limits.maxStepsPerPeriod) return { ok: false, exceeded: "steps", usage: { ...cur, period }, limits };
    if (next.costUnits > limits.maxCostUnitsPerPeriod) return { ok: false, exceeded: "costUnits", usage: { ...cur, period }, limits };
    this.usage.set(key, next);
    return { ok: true, usage: { ...next, period }, limits };
  }
}

// Observability (steps 146-150): health checks, error collection,
// metric snapshots and alert rules, from real measurements only.
// Invariants from the spec:
//  - no secret, password or personal content is ever stored in a log
//    record (redacted at write time, context allowlisted);
//  - no measurement => status "unknown", never assumed healthy; stale
//    measurements are shown stale/unknown, not as current green;
//  - an alert fires only when a real recorded metric crosses its rule,
//    once per incident (cooldown + firing state), and delivery is
//    reported honestly (sent / failed / not_configured).
// Writes (probes, errors, metrics) are host/server-side only and are
// never routed, so a client cannot post a fake health answer. Reads
// and alert-rule creation go through the actor: platform_admin and
// operations may view, only platform_admin creates rules, members see
// nothing. An actor bound to a tenant sees only that tenant's errors,
// metrics and rules; a platform actor (no tenant) sees platform scope.
// Honest limits: state is per-process reference state (SQL shape in
// migrations/); notification and audit delivery need host ports, and
// without them nothing is claimed sent or audited externally.
import { fail } from "./errors.js";

export const OBSERVABILITY_ROLES = Object.freeze(["platform_admin", "operations"]);
export const HEALTH_STATUSES = Object.freeze(["healthy", "degraded", "down", "unknown"]);
export const SEVERITIES = Object.freeze(["info", "warning", "error", "critical"]);
// Operational metrics only: no customer/revenue numbers are collected
// or invented here.
export const METRIC_NAMES = Object.freeze([
  "request_count", "error_count", "queue_length", "latency_ms",
  "active_sessions", "job_failures",
]);
const COMPARATORS = Object.freeze(["gt", "gte", "lt", "lte"]);
const MODULE_RE = /^[a-z][a-z0-9_-]{1,63}$/;
const CODE_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
const CONTEXT_KEYS = Object.freeze(["statusCode", "attempt", "route", "method"]);

const isStr = (v) => typeof v === "string" && v.length > 0;

// Redact anything secret- or personal-looking from free text before it
// is stored: bearer tokens, key=value secrets, JWTs, emails, phone-like
// digit runs and long opaque tokens.
export function redactText(text) {
  if (!isStr(text)) return null;
  return text.slice(0, 500)
    .replace(/bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]")
    .replace(/\b(password|passwd|secret|token|api[_-]?key|authorization|cookie|session)\s*[:=]\s*\S+/gi,
      "$1=[redacted]")
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "[redacted]")
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "[redacted-email]")
    .replace(/\+?\d[\d\s-]{8,}\d/g, "[redacted-number]")
    .replace(/\b[A-Za-z0-9+/=_-]{40,}\b/g, "[redacted]");
}

function sanitizeLocation(v) {
  if (!isStr(v)) return null;
  // Location is a module/route label, never a stack trace or URL query.
  const clean = v.split("?")[0].split("\n")[0].slice(0, 200);
  return redactText(clean);
}

function sanitizeContext(context) {
  if (!context || typeof context !== "object") return {};
  const out = {};
  for (const key of CONTEXT_KEYS) {
    const v = context[key];
    if (typeof v === "number" && Number.isFinite(v)) out[key] = v;
    else if (isStr(v)) out[key] = redactText(v.slice(0, 200));
  }
  return out;
}

export function createObservabilityService({
  now = () => Date.now(),
  notifyPort = null,       // async ({rule, value}) => void; host-wired
  auditPort = null,        // ({action, actorId, ruleId}) => void; host-wired
  staleAfterMs = 60_000,
  probeTimeoutMs = 1_000,
  maxErrorFingerprints = 1_000,
  readLimitPerMinute = 120,
  writeLimitPerMinute = 20,
} = {}) {
  const probes = new Map();       // module -> probe fn (host only)
  const health = new Map();       // module -> record
  const errors = new Map();       // fingerprint -> record
  const metrics = [];             // snapshots, newest last
  const rules = new Map();        // id -> rule
  const auditLog = [];
  let droppedErrors = 0;
  let ruleSeq = 0;
  const buckets = new Map();

  function actorOf(actor, { write = false } = {}) {
    const accountId = actor?.accountId ?? actor?.userId ?? null;
    if (!isStr(accountId)) fail("UNAUTHENTICATED");
    if (!OBSERVABILITY_ROLES.includes(actor?.role)) fail("FORBIDDEN");
    if (write && actor.role !== "platform_admin") fail("FORBIDDEN");
    return { accountId, role: actor.role, tenantId: actor?.tenantId ?? null };
  }

  function rateLimit(actor, kind) {
    const limit = kind === "write" ? writeLimitPerMinute : readLimitPerMinute;
    const key = `${actor.accountId}:${kind}`;
    const t = now();
    const bucket = (buckets.get(key) ?? []).filter((ts) => t - ts < 60_000);
    if (bucket.length >= limit) {
      fail("RATE_LIMITED", { retryAfterSeconds: Math.max(1, Math.ceil((60_000 - (t - bucket[0])) / 1000)) });
    }
    bucket.push(t); buckets.set(key, bucket);
  }

  const inScope = (actor, tenantId) =>
    actor.tenantId === null || actor.tenantId === tenantId;

  // ---- host-only writes -------------------------------------------------
  function registerProbe(module, probe) {
    if (!MODULE_RE.test(module ?? "") || typeof probe !== "function")
      fail("VALIDATION_FAILED");
    probes.set(module, probe);
    if (!health.has(module))
      health.set(module, { module, status: "unknown", reason: "not_checked_yet",
        latencyMs: null, checkedAt: null });
    return { module, registered: true };
  }

  async function runHealthChecks() {
    const results = [];
    for (const [module, probe] of probes) {
      const started = now();
      let record;
      try {
        const answer = await Promise.race([
          Promise.resolve().then(probe),
          new Promise((_, reject) => {
            const timer = setTimeout(
              () => reject(new Error("probe_timeout")), probeTimeoutMs);
            timer.unref?.();
          }),
        ]);
        const status = answer?.status;
        if (!["healthy", "degraded", "down"].includes(status)) {
          record = { module, status: "unknown", reason: "invalid_answer",
            latencyMs: null, checkedAt: now() };
        } else {
          record = { module, status, reason: null,
            latencyMs: Number.isFinite(answer.latencyMs) && answer.latencyMs >= 0
              ? answer.latencyMs : Math.max(0, now() - started),
            checkedAt: now() };
        }
      } catch (e) {
        // No answer is not proof of health or of failure: unknown.
        record = { module, status: "unknown",
          reason: e?.message === "probe_timeout" ? "no_response" : "probe_failed",
          latencyMs: null, checkedAt: now() };
      }
      health.set(module, record);
      results.push({ ...record });
    }
    return results;
  }

  function recordError(input = {}) {
    const { module, code, severity = "error", tenantId = null } = input;
    if (!MODULE_RE.test(module ?? "") || !CODE_RE.test(code ?? "") ||
        !SEVERITIES.includes(severity) ||
        (tenantId !== null && !isStr(tenantId)))
      fail("VALIDATION_FAILED");
    const location = sanitizeLocation(input.location);
    const fingerprint = [module, code, location ?? "", tenantId ?? ""].join("|");
    const existing = errors.get(fingerprint);
    if (existing) {
      existing.count += 1; existing.lastSeenAt = now();
      existing.severity = severity;
      return { recorded: true, fingerprint, count: existing.count };
    }
    if (errors.size >= maxErrorFingerprints) {
      // Error flood: cap distinct records, count the overflow honestly
      // instead of silently pretending everything was stored.
      droppedErrors += 1;
      return { recorded: false, dropped: true, reason: "capacity",
        droppedErrors };
    }
    const record = { fingerprint, module, code, severity, location,
      tenantId, message: redactText(input.message),
      context: sanitizeContext(input.context),
      count: 1, firstSeenAt: now(), lastSeenAt: now() };
    errors.set(fingerprint, record);
    return { recorded: true, fingerprint, count: 1 };
  }

  async function recordMetric(input = {}) {
    const { name, value, module = null, tenantId = null } = input;
    if (!METRIC_NAMES.includes(name)) fail("METRIC_NOT_ALLOWED");
    if (!Number.isFinite(value) || value < 0 ||
        (module !== null && !MODULE_RE.test(module)) ||
        (tenantId !== null && !isStr(tenantId)))
      fail("VALIDATION_FAILED");
    const snapshot = { name, value, module, tenantId, recordedAt: now() };
    metrics.push(snapshot);
    if (metrics.length > 10_000) metrics.splice(0, metrics.length - 10_000);
    const alerts = await evaluateAlerts(snapshot);
    return { snapshot: { ...snapshot }, alerts };
  }

  const crosses = (rule, value) =>
    rule.comparator === "gt" ? value > rule.threshold
    : rule.comparator === "gte" ? value >= rule.threshold
    : rule.comparator === "lt" ? value < rule.threshold
    : value <= rule.threshold;

  async function evaluateAlerts(snapshot) {
    const fired = [];
    for (const rule of rules.values()) {
      if (!rule.enabled || rule.metric !== snapshot.name) continue;
      if (rule.module !== null && rule.module !== snapshot.module) continue;
      if (rule.tenantId !== snapshot.tenantId) continue;
      if (!crosses(rule, snapshot.value)) {
        if (rule.state === "firing") { rule.state = "resolved"; rule.resolvedAt = now(); }
        continue;
      }
      if (rule.state === "firing") { rule.suppressedCount += 1; continue; }
      if (rule.lastFiredAt !== null && now() - rule.lastFiredAt < rule.cooldownMs) {
        rule.suppressedCount += 1; continue;
      }
      rule.state = "firing"; rule.lastFiredAt = now(); rule.fireCount += 1;
      rule.lastValue = snapshot.value;
      if (!notifyPort) rule.deliveryStatus = "not_configured";
      else {
        try {
          await notifyPort({ ruleId: rule.id, metric: rule.metric,
            value: snapshot.value, threshold: rule.threshold,
            severity: rule.severity, module: rule.module,
            tenantId: rule.tenantId });
          rule.deliveryStatus = "sent";
        } catch { rule.deliveryStatus = "failed"; }
      }
      fired.push({ ruleId: rule.id, metric: rule.metric, value: snapshot.value,
        threshold: rule.threshold, deliveryStatus: rule.deliveryStatus });
    }
    return fired;
  }

  // ---- actor reads / rule creation --------------------------------------
  function effectiveHealth(record) {
    if (record.checkedAt === null)
      return { ...record, effectiveStatus: "unknown", stale: true, ageMs: null };
    const ageMs = now() - record.checkedAt;
    const stale = ageMs > staleAfterMs;
    return { ...record, ageMs, stale,
      effectiveStatus: stale ? "unknown" : record.status,
      lastKnownStatus: record.status };
  }

  function latestMetrics(actor) {
    const latest = new Map();
    for (const m of metrics) {
      if (!inScope(actor, m.tenantId)) continue;
      latest.set([m.name, m.module ?? "", m.tenantId ?? ""].join("|"), m);
    }
    return [...latest.values()].map((m) => {
      const ageMs = now() - m.recordedAt;
      return { ...m, ageMs, stale: ageMs > staleAfterMs };
    });
  }

  function getHealth(actor) {
    const a = actorOf(actor); rateLimit(a, "read");
    const modules = [...health.values()].map(effectiveHealth)
      .sort((x, y) => x.module.localeCompare(y.module));
    const overall = modules.length === 0 ? "unknown"
      : modules.some((m) => m.effectiveStatus === "down") ? "down"
      : modules.some((m) => m.effectiveStatus === "degraded") ? "degraded"
      : modules.some((m) => m.effectiveStatus === "unknown") ? "unknown"
      : "healthy";
    return { overall, modules, metrics: latestMetrics(a),
      droppedErrors, checkedAt: now() };
  }

  function listErrors(actor, { module = null, page = 1, pageSize = 20 } = {}) {
    const a = actorOf(actor); rateLimit(a, "read");
    if (!Number.isInteger(page) || page < 1 ||
        !Number.isInteger(pageSize) || pageSize < 1 || pageSize > 50)
      fail("VALIDATION_FAILED");
    if (module !== null && !MODULE_RE.test(module)) fail("VALIDATION_FAILED");
    const all = [...errors.values()]
      .filter((e) => inScope(a, e.tenantId) && (module === null || e.module === module))
      .sort((x, y) => y.lastSeenAt - x.lastSeenAt);
    const start = (page - 1) * pageSize;
    return { total: all.length, page, pageSize, droppedErrors,
      errors: all.slice(start, start + pageSize).map((e) => ({ ...e, context: { ...e.context } })) };
  }

  function createAlertRule(actor, input = {}) {
    const a = actorOf(actor, { write: true }); rateLimit(a, "write");
    const { metric, comparator, threshold, module = null,
      severity = "warning", cooldownMs = 300_000 } = input;
    if (!METRIC_NAMES.includes(metric)) fail("METRIC_NOT_ALLOWED");
    if (!COMPARATORS.includes(comparator) || !Number.isFinite(threshold) ||
        threshold < 0 || !SEVERITIES.includes(severity) ||
        (module !== null && !MODULE_RE.test(module)) ||
        !Number.isInteger(cooldownMs) || cooldownMs < 0 || cooldownMs > 86_400_000)
      fail("VALIDATION_FAILED");
    // Scope comes from the session actor; body tenantId is ignored.
    const rule = { id: `alert_${++ruleSeq}`, metric, comparator, threshold,
      module, severity, cooldownMs, tenantId: a.tenantId, enabled: true,
      state: "ok", fireCount: 0, suppressedCount: 0, lastFiredAt: null,
      resolvedAt: null, lastValue: null, deliveryStatus: null,
      createdBy: a.accountId, createdAt: now() };
    rules.set(rule.id, rule);
    const entry = { action: "alert_rule_created", actorId: a.accountId,
      ruleId: rule.id, at: now() };
    auditLog.push(entry);
    let auditStatus = "not_configured";
    if (auditPort) {
      try { auditPort(entry); auditStatus = "sent"; }
      catch { auditStatus = "failed"; }
    }
    return { rule: { ...rule }, auditStatus };
  }

  function listAlertRules(actor) {
    const a = actorOf(actor); rateLimit(a, "read");
    return { rules: [...rules.values()]
      .filter((r) => inScope(a, r.tenantId))
      .map((r) => ({ ...r })) };
  }

  return { registerProbe, runHealthChecks, recordError, recordMetric,
    getHealth, listErrors, createAlertRule, listAlertRules,
    _state: () => ({ probes: probes.size, health: health.size,
      errors: errors.size, metrics: metrics.length, rules: rules.size,
      droppedErrors, auditLog: auditLog.length }) };
}

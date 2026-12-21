// Accessibility service (steps 167-170): host-only registration and
// check runs, tenant-scoped check records, admin report. There is no
// write route -- a fake "passing" record cannot be planted through
// the API; records come only from runChecks() re-auditing specs here.
import { auditScreen, checkRecords } from "./audit.js";
import { A11Y_RULES, SEVERITIES } from "./rules.js";

export class A11yError extends Error {
  constructor(code, status) { super(code); this.code = code; this.status = status; }
}
const fail = (code, status) => { throw new A11yError(code, status); };
const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
const MAX_SCREENS_PER_TENANT = 500;
const MAX_COMPONENTS = 1000;

export function createAccessibilityService({ now = () => new Date() } = {}) {
  const screens = new Map(); // `${tenantId}|${screenId}` -> spec (frozen copy)
  const checks = [];         // accessibility_checks rows (mirror of table)
  const auditLog = [];
  let runSeq = 0;

  function registerScreen({ tenantId, screen, actorId } = {}) {
    if (typeof tenantId !== "string" || !tenantId) fail("VALIDATION_FAILED", 400);
    if (!isObj(screen) || typeof screen.id !== "string" || !screen.id
        || screen.id.length > 120) fail("VALIDATION_FAILED", 400);
    if (Array.isArray(screen.components)
        && screen.components.length > MAX_COMPONENTS)
      fail("VALIDATION_FAILED", 400);
    const ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,119}$/;
    if (!ID.test(screen.id)) fail("VALIDATION_FAILED", 400);
    for (const c of Array.isArray(screen.components) ? screen.components : [])
      if (!isObj(c) || typeof c.id !== "string" || !ID.test(c.id))
        fail("VALIDATION_FAILED", 400);
    const key = `${tenantId}|${screen.id}`;
    if (!screens.has(key)
        && [...screens.keys()].filter((k) => k.startsWith(`${tenantId}|`)).length
           >= MAX_SCREENS_PER_TENANT) fail("VALIDATION_FAILED", 400);
    // Deep-copy + freeze: later mutation of the caller's object must
    // not rewrite what was registered (or what a check was run on).
    screens.set(key, structuredClone(screen));
    auditLog.push({ action: "screen.registered", tenantId,
      screenId: screen.id, actorId: actorId ?? null, at: now().toISOString() });
    return { tenantId, screenId: screen.id,
      componentCount: Array.isArray(screen.components)
        ? screen.components.length : 0 };
  }

  function runChecks({ tenantId, actorId } = {}) {
    if (typeof tenantId !== "string" || !tenantId) fail("VALIDATION_FAILED", 400);
    const mine = [...screens.entries()]
      .filter(([k]) => k.startsWith(`${tenantId}|`))
      .map(([, v]) => v);
    if (mine.length === 0)
      return { tenantId, status: "no_data", screens: 0, checks: 0,
        violations: 0 };
    const at = now().toISOString();
    const seq = ++runSeq;
    let rows = 0, violations = 0;
    for (const screen of mine) {
      const audit = auditScreen(screen);
      violations += audit.violations.length;
      const records = checkRecords(screen, audit,
        { tenantId, checkedBy: actorId ?? "host", at });
      checks.push(...records.map((r) => ({ ...r, runSeq: seq })));
      rows += records.length;
    }
    auditLog.push({ action: "checks.run", tenantId, screens: mine.length,
      checks: rows, violations, actorId: actorId ?? null, at });
    return { tenantId, status: violations ? "violations" : "passing",
      screens: mine.length, checks: rows, violations };
  }

  function reportFor(actor, { tenantId: requestedTenant } = {}) {
    if (!actor || !(actor.accountId ?? actor.userId)) fail("UNAUTHENTICATED", 401);
    let tenantId = null; // null = all tenants (platform_admin only)
    if (actor.role === "platform_admin") {
      tenantId = typeof requestedTenant === "string" && requestedTenant
        ? requestedTenant : null;
    } else if (actor.role === "tenant_admin") {
      // Bound from the session actor; a query tenantId for another
      // tenant is refused, never honoured.
      if (!actor.tenantId) fail("PERMISSION_DENIED", 403);
      if (requestedTenant && requestedTenant !== actor.tenantId)
        fail("PERMISSION_DENIED", 403);
      tenantId = actor.tenantId;
    } else fail("PERMISSION_DENIED", 403);

    const inScope = (t) => tenantId === null || t === tenantId;
    const scopedScreens = [...screens.entries()]
      .filter(([k]) => inScope(k.slice(0, k.indexOf("|"))))
      .map(([, v]) => v);
    const scopedChecks = checks.filter((c) => inScope(c.tenantId));
    if (scopedScreens.length === 0 || scopedChecks.length === 0)
      return { status: "no_data", tenantId, screens: scopedScreens.length,
        summary: null, violations: [],
        rules: A11Y_RULES.map((r) => r.code) };

    // Only the latest run per (tenant, screen) decides state, so a
    // component removed from a screen cannot leave stale failures.
    const latestRun = new Map();
    for (const c of scopedChecks) {
      const k = `${c.tenantId}|${c.screenId}`;
      if ((c.runSeq ?? 0) > (latestRun.get(k) ?? 0))
        latestRun.set(k, c.runSeq ?? 0);
    }
    const current = scopedChecks.filter(
      (c) => (c.runSeq ?? 0) === latestRun.get(`${c.tenantId}|${c.screenId}`));
    const latest = new Map();
    for (const c of current)
      latest.set(`${c.tenantId}|${c.screenId}|${c.componentId ?? ""}|${c.ruleCode}`, c);
    const rows = [...latest.values()];
    const fails = rows.filter((r) => r.status === "fail");
    const bySeverity = Object.fromEntries(SEVERITIES.map((s) => [s, 0]));
    const byRule = {};
    for (const f of fails) {
      bySeverity[f.severity] = (bySeverity[f.severity] ?? 0) + 1;
      byRule[f.ruleCode] = (byRule[f.ruleCode] ?? 0) + 1;
    }
    const ruleByCode = new Map(A11Y_RULES.map((r) => [r.code, r]));
    return { status: fails.length ? "violations" : "passing", tenantId,
      screens: scopedScreens.length,
      summary: { checks: rows.length, passed: rows.length - fails.length,
        failed: fails.length, bySeverity, byRule },
      violations: fails.slice(0, 500).map((f) => ({
        tenantId: f.tenantId, screenId: f.screenId,
        componentId: f.componentId, rule: f.ruleCode,
        severity: f.severity, detail: f.detail,
        title: ruleByCode.get(f.ruleCode)?.title,
        guidance: ruleByCode.get(f.ruleCode)?.guidance,
        checkedAt: f.checkedAt })),
      rules: A11Y_RULES.map((r) => r.code) };
  }

  return { registerScreen, runChecks, reportFor,
    _state: () => ({ screens: screens.size, checks: checks.length,
      auditLog: auditLog.length }) };
}

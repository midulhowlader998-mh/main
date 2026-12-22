// Plugin sandbox service (steps 556-560).
//
// Restricted sandbox, stated honestly: a plugin is DECLARATIVE ONLY.
// Developers submit a manifest (slug, version, declared capabilities,
// named hooks bound to host-registered handler names, config schema
// values). Executable code fields are rejected outright — there is no
// path here that runs arbitrary server code, touches the database
// directly, or makes external network calls. The only callable surface
// is the host API the coordinator injects, exposed per-invocation for
// exactly the capabilities the site owner granted (a subset of what the
// reviewed version declared); ungranted capabilities are ABSENT from
// the context object, not merely denied. An unbound handler fails
// honestly with HANDLER_UNBOUND — never a fake success.
//
// Isolation: installations are tenant+site scoped; cross-tenant access
// answers NOT_FOUND. Plugin KV storage is namespaced per installation,
// so one tenant/installation can never read another's keys. A failing
// or over-budget invocation is recorded, counted, and after the failure
// threshold the installation auto-disables (circuit breaker); the main
// site is never taken down by a plugin. Kill switches exist at module,
// plugin and installation level; disabling always stays available even
// when new writes are off.
import { fail } from "./errors.js";

// Allowlisted capabilities with risk levels. Anything not listed here
// cannot be declared at all.
export const CAPABILITIES = Object.freeze({
  "site.read": { risk: "low" },
  "content.read": { risk: "low" },
  "media.read": { risk: "low" },
  "ui.block.render": { risk: "low" },
  "analytics.read.aggregate": { risk: "medium" },
  "storage.kv": { risk: "medium" },
  "content.write.draft": { risk: "high" },
  "notify.send": { risk: "high" },
});
// Named never-granted capabilities: rejected with a distinct code so a
// developer learns the boundary instead of guessing.
export const NEVER_CAPABILITIES = Object.freeze([
  "db.direct", "db.read", "db.write", "network.raw", "network.fetch",
  "fs.read", "fs.write", "process.exec", "process.spawn", "env.read",
  "secrets.read", "payment.charge", "payment.refund", "identity.read",
  "identity.write", "tenant.cross", "plugin.read.other", "admin.act",
]);
export const PLUGIN_STATES = Object.freeze(["pending_review", "approved", "rejected", "disabled"]);
export const INSTALLATION_STATES = Object.freeze(["enabled", "disabled", "circuit_open"]);
export const ROLES = Object.freeze([
  "plugin_developer", "site_owner", "reviewer", "security_operator", "super_admin", "system",
]);

const CODE_FIELDS = ["code", "script", "source", "eval", "command", "exec", "function", "handlerCode"];
const FORBIDDEN_BODY = ["tenantId", "actorId", "role", "state", "reviewState", "grantedBy", "failureCount"];
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const SLUG = /^[a-z0-9][a-z0-9-]{2,63}$/;
const SEMVER = /^\d+\.\d+\.\d+$/;
const HOOK = /^[a-z][a-z0-9_.]{2,63}$/;

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const byteLen = (v) => Buffer.byteLength(JSON.stringify(v) ?? "", "utf8");

function assertClean(value, depth = 0) {
  if (depth > 8) fail("VALIDATION", "payload nested too deep");
  if (Array.isArray(value)) { for (const v of value) assertClean(v, depth + 1); return; }
  if (isObj(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (DANGEROUS_KEYS.has(k)) fail("FORBIDDEN_FIELD", `dangerous key: ${k}`);
      if (CODE_FIELDS.includes(k)) fail("CODE_NOT_ALLOWED", `code field not allowed: ${k}`, 422);
      assertClean(v, depth + 1);
    }
  }
  if (typeof value === "function") fail("CODE_NOT_ALLOWED", "functions cannot be submitted", 422);
}
function rejectForbidden(body) {
  if (!isObj(body)) fail("VALIDATION", "body must be an object");
  for (const f of FORBIDDEN_BODY)
    if (Object.hasOwn(body, f)) fail("FORBIDDEN_FIELD", `field must not be submitted: ${f}`);
  assertClean(body);
}
function validateCapabilities(list, { allowEmpty = false } = {}) {
  if (!Array.isArray(list) || (!allowEmpty && list.length === 0))
    fail("VALIDATION", "capabilities must be a non-empty array");
  const out = [];
  for (const c of list) {
    if (typeof c !== "string") fail("VALIDATION", "capability must be a string");
    if (NEVER_CAPABILITIES.includes(c)) fail("CAPABILITY_NEVER", `never granted: ${c}`, 422);
    if (!Object.hasOwn(CAPABILITIES, c)) fail("CAPABILITY_UNKNOWN", `unknown capability: ${c}`, 422);
    if (!out.includes(c)) out.push(c);
  }
  return out;
}

export function createPluginSandboxService({
  handlers = {},          // host-registered: handlerName -> async (ctx, input) => output
  hostApi = {},           // host-registered: capability -> async (...args) => result
  limits = {},
  moduleEnabled = true,
} = {}) {
  const L = {
    maxPayloadBytes: limits.maxPayloadBytes ?? 16384,
    maxOutputBytes: limits.maxOutputBytes ?? 16384,
    runBudgetMs: limits.runBudgetMs ?? 1000,
    maxRunBudgetMs: limits.maxRunBudgetMs ?? 5000,
    quotaPerInstallation: limits.quotaPerInstallation ?? 10000,
    maxConcurrent: limits.maxConcurrent ?? 4,
    failureThreshold: limits.failureThreshold ?? 3,
    maxKvKeys: limits.maxKvKeys ?? 256,
    maxKvValueBytes: limits.maxKvValueBytes ?? 4096,
  };
  for (const [k, v] of Object.entries(L))
    if (!Number.isInteger(v) || v <= 0) fail("VALIDATION", `limit ${k} must be a positive integer`);
  if (L.runBudgetMs > L.maxRunBudgetMs) fail("VALIDATION", "runBudgetMs exceeds maxRunBudgetMs");

  const plugins = new Map();       // slug -> plugin
  const installations = new Map(); // id -> installation
  const invocations = [];          // append-only ledger
  const kv = new Map();            // installationId -> Map(key -> value)
  const idempotent = new Map();    // installationId:key -> result
  const audit = [];
  let seq = 0, installSeq = 0, invocationSeq = 0;
  let writesEnabled = moduleEnabled !== false;

  const log = (type, actor, extra = {}) =>
    audit.push({ seq: ++seq, type, actorId: actor.actorId, role: actor.role, tenantId: actor.tenantId ?? null, ...extra });
  const assertWrites = () => { if (!writesEnabled) fail("MODULE_DISABLED", "plugin sandbox writes disabled", 503); };
  const requireActor = (actor) => {
    if (!actor?.actorId || !ROLES.includes(actor.role)) fail("FORBIDDEN", "authenticated actor with a known role required", 403);
  };
  const requireRole = (actor, roles) => {
    requireActor(actor);
    if (!roles.includes(actor.role)) fail("FORBIDDEN", `role ${actor.role} cannot do this`, 403);
  };
  const getPlugin = (slug) => {
    const p = plugins.get(slug);
    if (!p) fail("NOT_FOUND", "plugin not found", 404);
    return p;
  };
  // Tenant isolation: an installation outside the actor's tenant is
  // indistinguishable from a missing one.
  const getInstallation = (actor, id) => {
    const inst = installations.get(id);
    if (!inst || (actor.role !== "super_admin" && actor.role !== "security_operator" && inst.tenantId !== actor.tenantId))
      fail("NOT_FOUND", "installation not found", 404);
    return inst;
  };
  const publicPlugin = (p) => ({
    slug: p.slug, developerId: p.developerId, state: p.state,
    titleBn: p.titleBn, titleEn: p.titleEn,
    version: p.version, declaredCapabilities: [...p.declaredCapabilities],
    capabilityRisk: Object.fromEntries(p.declaredCapabilities.map((c) => [c, CAPABILITIES[c].risk])),
    hooks: p.hooks.map((h) => ({ ...h })),
    pendingVersion: p.pendingVersion ? { version: p.pendingVersion.version, declaredCapabilities: [...p.pendingVersion.declaredCapabilities] } : null,
    reviewNote: p.reviewNote,
  });
  const publicInstallation = (i) => ({
    id: i.id, tenantId: i.tenantId, siteId: i.siteId, pluginSlug: i.pluginSlug,
    version: i.version, state: i.state, grantedCapabilities: [...i.grantedCapabilities],
    invocationCount: i.invocationCount, failureCount: i.failureCount,
    consecutiveFailures: i.consecutiveFailures, quota: L.quotaPerInstallation,
  });

  return {
    limits: Object.freeze({ ...L }),

    // ---- developer: submit / new version (step 557) ----
    submitPlugin(actor, body = {}) {
      requireRole(actor, ["plugin_developer", "super_admin"]);
      assertWrites(); rejectForbidden(body);
      const { slug, version, titleBn, titleEn, declaredCapabilities, hooks } = body;
      if (!SLUG.test(slug ?? "")) fail("VALIDATION", "slug must be lowercase letters, digits, hyphens");
      if (!SEMVER.test(version ?? "")) fail("VALIDATION", "version must be semver x.y.z");
      if (!titleBn && !titleEn) fail("VALIDATION", "a Bangla or English title is required");
      const caps = validateCapabilities(declaredCapabilities);
      if (!Array.isArray(hooks) || hooks.length === 0 || hooks.length > 32)
        fail("VALIDATION", "hooks must be 1..32 entries");
      const cleanHooks = hooks.map((h) => {
        if (!isObj(h) || !HOOK.test(h.hook ?? "") || typeof h.handler !== "string" || !HOOK.test(h.handler))
          fail("VALIDATION", "each hook needs a hook name and a host handler name");
        const needs = validateCapabilities(h.requires ?? [], { allowEmpty: true });
        for (const c of needs)
          if (!caps.includes(c)) fail("CAPABILITY_NOT_DECLARED", `hook requires undeclared capability: ${c}`, 422);
        return { hook: h.hook, handler: h.handler, requires: needs };
      });
      if (new Set(cleanHooks.map((h) => h.hook)).size !== cleanHooks.length)
        fail("VALIDATION", "duplicate hook names");
      const existing = plugins.get(slug);
      if (existing) {
        if (existing.developerId !== actor.actorId && actor.role !== "super_admin")
          fail("DUPLICATE", "slug already taken", 409);
        // New version of own plugin: goes back to review; capability
        // expansion is flagged so owners must re-grant after approval.
        const expanded = caps.filter((c) => !existing.declaredCapabilities.includes(c));
        existing.pendingVersion = { version, declaredCapabilities: caps, hooks: cleanHooks, expandedCapabilities: expanded };
        log("plugin.version_submitted", actor, { slug, version, expandedCapabilities: expanded });
        return { ...publicPlugin(existing), expandedCapabilities: expanded };
      }
      const plugin = {
        slug, developerId: actor.actorId, state: "pending_review",
        titleBn: titleBn ?? null, titleEn: titleEn ?? null,
        version, declaredCapabilities: caps, hooks: cleanHooks,
        pendingVersion: null, reviewNote: null,
      };
      plugins.set(slug, plugin);
      log("plugin.submitted", actor, { slug, version });
      return publicPlugin(plugin);
    },

    // ---- reviewer (steps 557/560): nothing publishes unreviewed ----
    reviewPlugin(actor, slug, body = {}) {
      requireRole(actor, ["reviewer", "super_admin"]);
      assertWrites(); rejectForbidden(body);
      const p = getPlugin(slug);
      if (p.developerId === actor.actorId) fail("FORBIDDEN", "developer cannot review own plugin", 403);
      const decision = body.decision;
      if (!["approve", "reject"].includes(decision)) fail("VALIDATION", "decision must be approve or reject");
      if (p.pendingVersion) {
        if (decision === "approve") {
          p.version = p.pendingVersion.version;
          p.declaredCapabilities = p.pendingVersion.declaredCapabilities;
          p.hooks = p.pendingVersion.hooks;
          if (p.state === "pending_review" || p.state === "rejected") p.state = "approved";
        }
        const expanded = p.pendingVersion.expandedCapabilities;
        p.pendingVersion = null;
        p.reviewNote = body.note ?? null;
        log(`plugin.version_${decision}d`, actor, { slug, expandedCapabilities: expanded });
        return { ...publicPlugin(p), expandedCapabilities: expanded };
      }
      if (p.state !== "pending_review") fail("INVALID_STATE", `plugin is ${p.state}`, 409);
      p.state = decision === "approve" ? "approved" : "rejected";
      p.reviewNote = body.note ?? null;
      log(`plugin.${decision}d`, actor, { slug });
      return publicPlugin(p);
    },

    // ---- site owner: install/enable with capability grants ----
    enableOnSite(actor, siteId, pluginSlug, body = {}) {
      requireRole(actor, ["site_owner", "super_admin"]);
      assertWrites(); rejectForbidden(body);
      if (!actor.tenantId) fail("FORBIDDEN", "tenant-scoped session required", 403);
      if (typeof siteId !== "string" || !siteId) fail("VALIDATION", "siteId required");
      const p = getPlugin(pluginSlug);
      if (p.state === "disabled") fail("PLUGIN_DISABLED", "plugin is disabled platform-wide", 409);
      if (p.state !== "approved") fail("NOT_REVIEWED", "plugin is not approved", 409);
      const granted = validateCapabilities(body.grantedCapabilities ?? p.declaredCapabilities, { allowEmpty: true });
      for (const c of granted)
        if (!p.declaredCapabilities.includes(c))
          fail("CAPABILITY_NOT_DECLARED", `cannot grant undeclared capability: ${c}`, 422);
      // Idempotent enable: same tenant+site+plugin returns the existing
      // installation (grants updated only through grant/revoke below).
      for (const i of installations.values())
        if (i.tenantId === actor.tenantId && i.siteId === siteId && i.pluginSlug === pluginSlug) {
          if (i.state === "circuit_open") fail("CIRCUIT_OPEN", "reset the circuit before re-enabling", 409);
          if (i.state === "disabled") { i.state = "enabled"; i.consecutiveFailures = 0; log("installation.enabled", actor, { id: i.id }); }
          return publicInstallation(i);
        }
      const inst = {
        id: `inst_${++installSeq}`, tenantId: actor.tenantId, siteId,
        pluginSlug, version: p.version, state: "enabled",
        grantedCapabilities: granted, invocationCount: 0,
        failureCount: 0, consecutiveFailures: 0, running: 0,
      };
      installations.set(inst.id, inst);
      log("installation.created", actor, { id: inst.id, slug: pluginSlug, grantedCapabilities: granted });
      return publicInstallation(inst);
    },

    listSitePlugins(actor, siteId) {
      requireRole(actor, ["site_owner", "super_admin", "security_operator"]);
      if (!actor.tenantId && actor.role === "site_owner") fail("FORBIDDEN", "tenant-scoped session required", 403);
      const rows = [...installations.values()]
        .filter((i) => i.siteId === siteId && (actor.role !== "site_owner" || i.tenantId === actor.tenantId))
        .map(publicInstallation);
      return { total: rows.length, installations: rows };
    },
    listPlugins(actor) {
      requireRole(actor, ROLES.filter((r) => r !== "system"));
      const rows = [...plugins.values()]
        .filter((p) => actor.role !== "plugin_developer" || p.developerId === actor.actorId)
        .filter((p) => actor.role !== "site_owner" || p.state === "approved")
        .map(publicPlugin);
      return { total: rows.length, plugins: rows };
    },

    // Owner grant/revoke: revocation takes effect on the next invocation.
    setGrants(actor, installationId, body = {}) {
      requireRole(actor, ["site_owner", "super_admin"]);
      assertWrites(); rejectForbidden(body);
      const inst = getInstallation(actor, installationId);
      const p = getPlugin(inst.pluginSlug);
      const granted = validateCapabilities(body.grantedCapabilities, { allowEmpty: true });
      for (const c of granted)
        if (!p.declaredCapabilities.includes(c))
          fail("CAPABILITY_NOT_DECLARED", `cannot grant undeclared capability: ${c}`, 422);
      inst.grantedCapabilities = granted;
      inst.version = p.version; // owner consent binds to the reviewed version
      log("installation.grants_set", actor, { id: inst.id, grantedCapabilities: granted });
      return publicInstallation(inst);
    },

    // ---- kill switches: disabling ALWAYS works, even with writes off ----
    disableInstallation(actor, installationId, body = {}) {
      requireRole(actor, ["site_owner", "security_operator", "super_admin"]);
      rejectForbidden(body);
      const inst = getInstallation(actor, installationId);
      inst.state = "disabled";
      log("installation.disabled", actor, { id: inst.id, reason: body.reason ?? null });
      return publicInstallation(inst);
    },
    resetCircuit(actor, installationId) {
      requireRole(actor, ["site_owner", "security_operator", "super_admin"]);
      assertWrites();
      const inst = getInstallation(actor, installationId);
      if (inst.state !== "circuit_open") fail("INVALID_STATE", "circuit is not open", 409);
      inst.state = "enabled"; inst.consecutiveFailures = 0;
      log("installation.circuit_reset", actor, { id: inst.id });
      return publicInstallation(inst);
    },
    setPluginDisabled(actor, slug, body = {}) {
      requireRole(actor, ["security_operator", "super_admin"]);
      rejectForbidden(body);
      const p = getPlugin(slug);
      if (body.disabled === true) {
        if (!body.reason) fail("VALIDATION", "disabling a plugin requires a reason");
        p.state = "disabled";
        log("plugin.disabled", actor, { slug, reason: body.reason });
      } else if (body.disabled === false) {
        assertWrites();
        if (p.state !== "disabled") fail("INVALID_STATE", "plugin is not disabled", 409);
        p.state = "approved"; // it was approved before the kill switch
        log("plugin.reenabled", actor, { slug });
      } else fail("VALIDATION", "disabled must be true or false");
      return publicPlugin(p);
    },
    setModuleWrites(actor, body = {}) {
      requireRole(actor, ["security_operator", "super_admin"]);
      rejectForbidden(body);
      if (typeof body.enabled !== "boolean") fail("VALIDATION", "enabled must be boolean");
      if (!body.enabled && !body.reason) fail("VALIDATION", "disabling writes requires a reason");
      writesEnabled = body.enabled;
      log("module.writes_set", actor, { enabled: writesEnabled, reason: body.reason ?? null });
      return { writesEnabled };
    },

    // ---- invocation: the sandbox boundary itself ----
    async invoke(actor, installationId, body = {}) {
      requireRole(actor, ["site_owner", "system", "super_admin"]);
      if (!writesEnabled) fail("MODULE_DISABLED", "plugin sandbox is disabled; invocations stopped", 503);
      rejectForbidden(body);
      const inst = getInstallation(actor, installationId);
      const p = getPlugin(inst.pluginSlug);
      if (p.state === "disabled") fail("PLUGIN_DISABLED", "plugin disabled platform-wide", 409);
      if (p.state !== "approved") fail("NOT_REVIEWED", "plugin is not approved", 409);
      if (inst.state === "circuit_open") fail("CIRCUIT_OPEN", "installation auto-disabled after failures", 409);
      if (inst.state !== "enabled") fail("INSTALLATION_DISABLED", "installation is disabled", 409);
      const hookDef = p.hooks.find((h) => h.hook === body.hook);
      if (!hookDef) fail("VALIDATION", "unknown hook for this plugin");
      // Capability gate: declared by reviewed version AND granted by owner.
      for (const c of hookDef.requires) {
        if (!p.declaredCapabilities.includes(c)) fail("CAPABILITY_NOT_DECLARED", c, 403);
        if (!inst.grantedCapabilities.includes(c)) fail("CAPABILITY_NOT_GRANTED", c, 403);
      }
      const input = body.input ?? {};
      if (!isObj(input)) fail("VALIDATION", "input must be an object");
      if (byteLen(input) > L.maxPayloadBytes) fail("PAYLOAD_TOO_LARGE", "input exceeds limit", 413);
      const idemKey = body.idempotencyKey;
      if (idemKey !== undefined && (typeof idemKey !== "string" || idemKey.length > 128))
        fail("VALIDATION", "idempotencyKey must be a short string");
      if (idemKey && idempotent.has(`${inst.id}:${idemKey}`))
        return structuredClone(idempotent.get(`${inst.id}:${idemKey}`));
      if (inst.invocationCount >= L.quotaPerInstallation)
        fail("QUOTA_EXCEEDED", "invocation quota reached", 429);
      if (inst.running >= L.maxConcurrent)
        fail("CONCURRENCY_LIMIT", "too many concurrent invocations", 429);
      const handler = handlers[hookDef.handler];
      const record = (outcome, code = null) => {
        invocations.push({ seq: ++invocationSeq, installationId: inst.id, tenantId: inst.tenantId,
          pluginSlug: inst.pluginSlug, hook: hookDef.hook, outcome, code });
      };
      if (typeof handler !== "function") {
        record("failed", "HANDLER_UNBOUND");
        fail("HANDLER_UNBOUND", `handler not bound: ${hookDef.handler}`, 503);
      }
      // Context: ONLY granted capabilities exist on ctx.host. No db, no
      // network, no fs, no env — those keys simply are not present.
      const store = kv.get(inst.id) ?? new Map();
      kv.set(inst.id, store);
      const host = {};
      for (const c of inst.grantedCapabilities) {
        if (c === "storage.kv") {
          host[c] = Object.freeze({
            get: (k) => (store.has(k) ? structuredClone(store.get(k)) : null),
            set: (k, v) => {
              if (typeof k !== "string" || k.length > 128) fail("VALIDATION", "kv key too long");
              assertClean(v);
              if (byteLen(v) > L.maxKvValueBytes) fail("PAYLOAD_TOO_LARGE", "kv value too large", 413);
              if (!store.has(k) && store.size >= L.maxKvKeys) fail("QUOTA_EXCEEDED", "kv key limit", 429);
              store.set(k, structuredClone(v));
              return true;
            },
            delete: (k) => store.delete(k),
          });
        } else if (typeof hostApi[c] === "function") {
          const fn = hostApi[c];
          host[c] = (...args) => fn(Object.freeze({ tenantId: inst.tenantId, siteId: inst.siteId, installationId: inst.id }), ...args);
        }
        // Granted but host-unbound capability: absent, handler sees it missing.
      }
      const ctx = Object.freeze({
        tenantId: inst.tenantId, siteId: inst.siteId, installationId: inst.id,
        pluginSlug: inst.pluginSlug, hook: hookDef.hook,
        grantedCapabilities: Object.freeze([...inst.grantedCapabilities]),
        host: Object.freeze(host),
      });
      inst.running += 1; inst.invocationCount += 1;
      let timer;
      try {
        const output = await Promise.race([
          Promise.resolve().then(() => handler(ctx, structuredClone(input))),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(Object.assign(new Error("run budget exceeded"), { code: "INVOCATION_TIMEOUT" })), L.runBudgetMs);
          }),
        ]);
        if (output === undefined || typeof output === "function")
          fail("OUTPUT_INVALID", "output must be JSON-serializable data", 422);
        assertClean(output);
        if (byteLen(output) > L.maxOutputBytes) fail("OUTPUT_TOO_LARGE", "output exceeds limit", 413);
        inst.consecutiveFailures = 0;
        record("succeeded");
        const result = { installationId: inst.id, hook: hookDef.hook, output: structuredClone(output),
          invocationCount: inst.invocationCount };
        if (idemKey) idempotent.set(`${inst.id}:${idemKey}`, structuredClone(result));
        return result;
      } catch (e) {
        const code = e.code === "INVOCATION_TIMEOUT" ? "INVOCATION_TIMEOUT"
          : ["OUTPUT_TOO_LARGE", "OUTPUT_INVALID", "CODE_NOT_ALLOWED", "FORBIDDEN_FIELD"].includes(e.code) ? e.code
          : "HANDLER_FAILED";
        inst.failureCount += 1; inst.consecutiveFailures += 1;
        record("failed", code);
        if (inst.consecutiveFailures >= L.failureThreshold && inst.state === "enabled") {
          inst.state = "circuit_open";
          log("installation.circuit_open", actor, { id: inst.id, consecutiveFailures: inst.consecutiveFailures });
        }
        // Honest failure, no internal detail leaked to the caller.
        fail(code, code === "HANDLER_FAILED" ? "plugin handler failed" : e.message,
          code === "INVOCATION_TIMEOUT" ? 504 : code === "HANDLER_FAILED" ? 502 : (e.status ?? 422));
      } finally {
        clearTimeout(timer); inst.running -= 1;
      }
    },

    invocationLedger(actor, installationId) {
      requireRole(actor, ["site_owner", "security_operator", "super_admin"]);
      const inst = getInstallation(actor, installationId);
      const rows = invocations.filter((r) => r.installationId === inst.id).map((r) => ({ ...r }));
      return { total: rows.length, invocations: rows };
    },
    auditTrail(actor) {
      requireRole(actor, ["security_operator", "super_admin", "reviewer"]);
      return { total: audit.length, entries: audit.map((a) => ({ ...a })) };
    },
    stats(actor) {
      requireRole(actor, ["security_operator", "super_admin"]);
      const byState = (rows, key) => Object.fromEntries([...new Set(rows.map((r) => r[key]))]
        .map((s) => [s, rows.filter((r) => r[key] === s).length]));
      return {
        writesEnabled,
        plugins: plugins.size, pluginsByState: byState([...plugins.values()], "state"),
        installations: installations.size,
        installationsByState: byState([...installations.values()], "state"),
        invocations: invocations.length,
        invocationFailures: invocations.filter((r) => r.outcome === "failed").length,
        customers: 0, revenue: 0, pilot: 0,
      };
    },
  };
}

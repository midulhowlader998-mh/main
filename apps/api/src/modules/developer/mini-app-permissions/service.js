// Mini-app permissions service (steps 606-610).
//
// Consent boundary, stated honestly: a mini-app DECLARES capabilities
// (each with a plain-language purpose); a reviewer approves the
// declaration; the installation owner grants a SUBSET explicitly --
// the default grant is empty, never all-at-once. Ungranted capabilities
// are ABSENT from the call context, not merely denied. Revocation bites
// on the next call, and host use inside a running call re-checks the
// grant, so a mid-call revoke stops the next host use too. A version
// that expands capabilities needs fresh review and then fresh owner
// consent: installations sit in needs_reconsent with every call blocked
// until the owner re-consents. Never-granted capabilities (db.*,
// network.*, fs.*, secrets.*, direct payment, cross-tenant, child
// data, wildcards) are rejected by name. Calls run only through
// host-registered handler names; an unbound handler fails honestly
// with HANDLER_UNBOUND. Every grant and revoke lands in the consent
// ledger; denials land in the audit trail.
import { fail } from "./errors.js";

// Allowlisted capabilities with risk tiers. Anything not listed here
// cannot be declared at all. Read and write are separate capabilities.
export const CAPABILITIES = Object.freeze({
  "profile.read.basic": { risk: "low" },
  "content.read": { risk: "low" },
  "media.read": { risk: "low" },
  "ui.render": { risk: "low" },
  "storage.kv": { risk: "medium" },
  "media.upload": { risk: "medium" },
  "analytics.read.aggregate": { risk: "medium" },
  "location.read.coarse": { risk: "medium" },
  "share.create": { risk: "medium" },
  "payment.request": { risk: "medium" },
  "profile.read.contact": { risk: "high" },
  "content.write.draft": { risk: "high" },
  "notify.send": { risk: "high" },
  "location.read.precise": { risk: "high" },
  "friends.read.list": { risk: "high" },
});
export const RISK_TIERS = Object.freeze(["low", "medium", "high"]);
// Named never-granted capabilities and prefixes: rejected with a
// distinct code so a developer learns the boundary instead of guessing.
// payment.request (ask the host to seek user confirmation) is allowed;
// direct payment.* money movement is not.
export const NEVER_CAPABILITIES = Object.freeze([
  "db.direct", "db.read", "db.write", "network.raw", "network.fetch",
  "fs.read", "fs.write", "process.exec", "process.spawn", "env.read",
  "secrets.read", "secret.read", "payment.charge", "payment.refund",
  "payment.direct", "payment.payout", "tenant.cross", "tenant.read.other",
  "child.data.read", "child.profile.read", "children.data.read",
  "minor.data.read", "identity.write", "admin.act", "app.read.other",
  "contacts.export", "*",
]);
export const NEVER_PREFIXES = Object.freeze([
  "db.", "network.", "fs.", "secrets.", "secret.", "process.", "env.",
  "tenant.", "child.", "children.", "minor.", "admin.",
]);
export const APP_STATES = Object.freeze(["pending_review", "approved", "rejected", "disabled"]);
export const INSTALLATION_STATES = Object.freeze(["enabled", "disabled", "needs_reconsent"]);
export const ROLES = Object.freeze([
  "mini_app_developer", "user", "reviewer", "security_operator", "super_admin", "system",
]);

const CODE_FIELDS = ["code", "script", "source", "eval", "command", "exec", "function", "handlerCode"];
const FORBIDDEN_BODY = ["tenantId", "actorId", "role", "ownerId", "state", "reviewState", "grantedBy", "developerId"];
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const SLUG = /^[a-z0-9][a-z0-9-]{2,63}$/;
const SEMVER = /^\d+\.\d+\.\d+$/;
const HANDLER = /^[a-z][a-z0-9_.]{2,63}$/;

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const byteLen = (v) => Buffer.byteLength(JSON.stringify(v) ?? "", "utf8");
const isNever = (c) =>
  NEVER_CAPABILITIES.includes(c) ||
  NEVER_PREFIXES.some((p) => c.startsWith(p)) ||
  c === "*" || c.endsWith(".*") || c.includes("*");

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
function validateCapabilityName(c) {
  if (typeof c !== "string" || !c) fail("VALIDATION", "capability must be a string");
  if (isNever(c)) fail("CAPABILITY_NEVER", `never granted: ${c}`, 422);
  if (!Object.hasOwn(CAPABILITIES, c)) fail("CAPABILITY_UNKNOWN", `unknown capability: ${c}`, 422);
  return c;
}
// Declared capabilities: [{capability, purposeBn?, purposeEn?}] -- the
// purpose is what the consent screen shows, so it is mandatory.
function validateDeclared(list) {
  if (!Array.isArray(list)) fail("VALIDATION", "declaredCapabilities must be an array");
  if (list.length > Object.keys(CAPABILITIES).length)
    fail("VALIDATION", "too many declared capabilities");
  const out = [], seen = new Set();
  for (const entry of list) {
    if (!isObj(entry)) fail("VALIDATION", "each declared capability needs capability and purpose");
    const capability = validateCapabilityName(entry.capability);
    if (seen.has(capability)) fail("VALIDATION", `duplicate capability: ${capability}`);
    seen.add(capability);
    const purposeBn = typeof entry.purposeBn === "string" ? entry.purposeBn.trim() : "";
    const purposeEn = typeof entry.purposeEn === "string" ? entry.purposeEn.trim() : "";
    if (!purposeBn && !purposeEn)
      fail("PURPOSE_REQUIRED", `purpose required for ${capability}`, 422);
    if (purposeBn.length > 300 || purposeEn.length > 300)
      fail("VALIDATION", "purpose is too long");
    out.push({ capability, purposeBn: purposeBn || null, purposeEn: purposeEn || null });
  }
  return out;
}
function validateGrantList(list) {
  if (!Array.isArray(list)) fail("VALIDATION", "grantedCapabilities must be an array");
  const out = [];
  for (const c of list) {
    validateCapabilityName(c);
    if (!out.includes(c)) out.push(c);
  }
  return out;
}

export function createMiniAppPermissionService({
  handlers = {},   // host-registered: handlerName -> async (ctx, input) => output
  hostApi = {},    // host-registered: capability -> async (scope, ...args) => result
  limits = {},
  moduleEnabled = true,
} = {}) {
  const L = {
    maxPayloadBytes: limits.maxPayloadBytes ?? 16384,
    maxOutputBytes: limits.maxOutputBytes ?? 16384,
    maxKvKeys: limits.maxKvKeys ?? 256,
    maxKvValueBytes: limits.maxKvValueBytes ?? 4096,
    maxGrantCalls: limits.maxGrantCalls ?? 100000,
  };
  for (const [k, v] of Object.entries(L))
    if (!Number.isInteger(v) || v <= 0) fail("VALIDATION", `limit ${k} must be a positive integer`);

  const apps = new Map();          // slug -> mini-app
  const installations = new Map(); // id -> installation
  const kv = new Map();            // `${tenantId}:${installationId}` -> Map
  const consentEvents = [];        // append-only grant/revoke ledger
  const callLedger = [];           // append-only call outcomes
  const audit = [];
  let seq = 0, installSeq = 0, consentSeq = 0, callSeq = 0;
  let writesEnabled = moduleEnabled !== false;

  const log = (type, actor, extra = {}) =>
    audit.push({ seq: ++seq, type, actorId: actor.actorId, role: actor.role, tenantId: actor.tenantId ?? null, ...extra });
  const consentLog = (type, actor, inst, capability, extra = {}) =>
    consentEvents.push({
      seq: ++consentSeq, type, actorId: actor.actorId, tenantId: inst.tenantId,
      installationId: inst.id, miniAppSlug: inst.miniAppSlug, capability,
      version: inst.consentedVersion, ...extra,
    });
  const assertWrites = () => { if (!writesEnabled) fail("MODULE_DISABLED", "mini-app permission writes disabled", 503); };
  const requireActor = (actor) => {
    if (!actor?.actorId || !ROLES.includes(actor.role)) fail("FORBIDDEN", "authenticated actor with a known role required", 403);
  };
  const requireRole = (actor, roles) => {
    requireActor(actor);
    if (!roles.includes(actor.role)) fail("FORBIDDEN", `role ${actor.role} cannot do this`, 403);
  };
  const getApp = (slug) => {
    const a = apps.get(slug);
    if (!a) fail("NOT_FOUND", "mini-app not found", 404);
    return a;
  };
  // Tenant + owner isolation: another tenant's or another user's
  // installation is indistinguishable from a missing one. Security and
  // super-admin may see it for disabling/audit, never to grant for the
  // owner (grant paths check ownership separately).
  const getInstallation = (actor, id, { staff = false } = {}) => {
    const inst = installations.get(id);
    const staffOk = staff && ["security_operator", "super_admin"].includes(actor.role);
    if (!inst || (!staffOk && (inst.tenantId !== actor.tenantId || inst.ownerId !== actor.actorId)))
      fail("NOT_FOUND", "installation not found", 404);
    return inst;
  };
  const declaredNames = (a) => a.declared.map((d) => d.capability);
  const publicApp = (a) => ({
    slug: a.slug, developerId: a.developerId, state: a.state,
    titleBn: a.titleBn, titleEn: a.titleEn, version: a.version,
    declaredCapabilities: a.declared.map((d) => ({
      capability: d.capability, risk: CAPABILITIES[d.capability].risk,
      purposeBn: d.purposeBn, purposeEn: d.purposeEn,
    })),
    pendingVersion: a.pendingVersion ? {
      version: a.pendingVersion.version,
      declaredCapabilities: a.pendingVersion.declared.map((d) => d.capability),
      expandedCapabilities: [...a.pendingVersion.expandedCapabilities],
    } : null,
    reviewNote: a.reviewNote,
  });
  const publicInstallation = (i) => ({
    id: i.id, tenantId: i.tenantId, ownerId: i.ownerId, miniAppSlug: i.miniAppSlug,
    consentedVersion: i.consentedVersion, state: i.state,
    grantedCapabilities: [...i.grants.keys()],
    grants: [...i.grants.entries()].map(([capability, g]) => ({
      capability, risk: CAPABILITIES[capability].risk,
      maxCalls: g.maxCalls, usedCalls: g.usedCalls,
    })),
    pendingExpandedCapabilities: [...i.pendingExpanded],
    callCount: i.callCount,
  });
  const permissionRows = (a, inst = null) => a.declared.map((d) => ({
    capability: d.capability,
    risk: CAPABILITIES[d.capability].risk,
    purposeBn: d.purposeBn, purposeEn: d.purposeEn,
    granted: inst ? inst.grants.has(d.capability) : false,
    needsExtraConfirmation: CAPABILITIES[d.capability].risk === "high",
    canRevoke: inst ? inst.grants.has(d.capability) : false,
  }));

  // Shared grant application: subset-of-declared only, high-risk needs
  // extra confirmation, every added/removed capability is audited.
  function applyGrants(actor, inst, body) {
    const app = getApp(inst.miniAppSlug);
    const granted = validateGrantList(body.grantedCapabilities ?? []);
    for (const c of granted)
      if (!declaredNames(app).includes(c))
        fail("CAPABILITY_NOT_DECLARED", `cannot grant undeclared capability: ${c}`, 422);
    const high = granted.filter((c) => CAPABILITIES[c].risk === "high" && !inst.grants.has(c));
    if (high.length && body.confirmHighRisk !== true)
      fail("HIGH_RISK_CONFIRMATION_REQUIRED", `extra confirmation required: ${high.join(", ")}`, 422);
    const maxCalls = body.maxCalls ?? {};
    if (!isObj(maxCalls)) fail("VALIDATION", "maxCalls must be an object");
    for (const [c, n] of Object.entries(maxCalls)) {
      if (!granted.includes(c)) fail("VALIDATION", `maxCalls for ungranted capability: ${c}`);
      if (!Number.isInteger(n) || n <= 0 || n > L.maxGrantCalls)
        fail("VALIDATION", "maxCalls must be a positive integer within the limit");
    }
    const before = new Set(inst.grants.keys());
    for (const c of before)
      if (!granted.includes(c)) {
        inst.grants.delete(c);
        consentLog("revoke", actor, inst, c);
        log("consent.revoked", actor, { installationId: inst.id, capability: c });
      }
    for (const c of granted) {
      const existing = inst.grants.get(c);
      inst.grants.set(c, {
        maxCalls: maxCalls[c] ?? existing?.maxCalls ?? null,
        usedCalls: existing?.usedCalls ?? 0,
      });
      if (!before.has(c)) {
        consentLog("grant", actor, inst, c, { maxCalls: maxCalls[c] ?? null });
        log("consent.granted", actor, { installationId: inst.id, capability: c });
      }
    }
    return granted;
  }
  const kvStore = (inst) => {
    const key = `${inst.tenantId}:${inst.id}`;
    if (!kv.has(key)) kv.set(key, new Map());
    return kv.get(key);
  };
  const assertKvGranted = (inst) => {
    if (!inst.grants.has("storage.kv"))
      fail("CAPABILITY_NOT_GRANTED", "storage.kv", 403);
  };

  return {
    limits: Object.freeze({ ...L }),

    // ---- developer: declare / new version (step 607) ----
    declareMiniApp(actor, body = {}) {
      requireRole(actor, ["mini_app_developer", "super_admin"]);
      assertWrites(); rejectForbidden(body);
      const { slug, version, titleBn, titleEn, declaredCapabilities } = body;
      if (!SLUG.test(slug ?? "")) fail("VALIDATION", "slug must be lowercase letters, digits, hyphens");
      if (!SEMVER.test(version ?? "")) fail("VALIDATION", "version must be semver x.y.z");
      if (!titleBn && !titleEn) fail("VALIDATION", "a Bangla or English title is required");
      const declared = validateDeclared(declaredCapabilities ?? []);
      const existing = apps.get(slug);
      if (existing) {
        if (existing.developerId !== actor.actorId && actor.role !== "super_admin")
          fail("DUPLICATE", "slug already taken", 409);
        if (version === existing.version)
          fail("VALIDATION", "a new version must differ from the current version");
        const expanded = declared.map((d) => d.capability)
          .filter((c) => !declaredNames(existing).includes(c));
        existing.pendingVersion = { version, declared, expandedCapabilities: expanded };
        log("mini_app.version_submitted", actor, { slug, version, expandedCapabilities: expanded });
        return { ...publicApp(existing), expandedCapabilities: expanded };
      }
      const app = {
        slug, developerId: actor.actorId, state: "pending_review",
        titleBn: titleBn ?? null, titleEn: titleEn ?? null,
        version, declared, pendingVersion: null, reviewNote: null,
      };
      apps.set(slug, app);
      log("mini_app.declared", actor, { slug, version, capabilities: declaredNames(app) });
      return publicApp(app);
    },

    // ---- reviewer: nothing installs unreviewed; expansion forces
    // re-review first and owner re-consent after approval ----
    reviewMiniApp(actor, slug, body = {}) {
      requireRole(actor, ["reviewer", "super_admin"]);
      assertWrites(); rejectForbidden(body);
      const a = getApp(slug);
      if (a.developerId === actor.actorId) fail("FORBIDDEN", "developer cannot review own mini-app", 403);
      const decision = body.decision;
      if (!["approve", "reject"].includes(decision)) fail("VALIDATION", "decision must be approve or reject");
      if (a.pendingVersion) {
        const expanded = a.pendingVersion.expandedCapabilities;
        if (decision === "approve") {
          a.version = a.pendingVersion.version;
          a.declared = a.pendingVersion.declared;
          if (a.state === "pending_review" || a.state === "rejected") a.state = "approved";
          for (const inst of installations.values()) {
            if (inst.miniAppSlug !== slug) continue;
            if (expanded.length) {
              // A disabled installation stays disabled; re-consent is
              // still owed before it can run again.
              if (inst.state === "enabled") inst.state = "needs_reconsent";
              inst.pendingExpanded = [...expanded];
              consentLog("reconsent_required", actor, inst, null, { expandedCapabilities: expanded, version: a.version });
            } else {
              for (const c of [...inst.grants.keys()])
                if (!declaredNames(a).includes(c)) {
                  inst.grants.delete(c);
                  consentLog("revoke", actor, inst, c, { reason: "capability_removed_in_version" });
                }
              inst.consentedVersion = a.version;
            }
          }
        }
        a.pendingVersion = null;
        a.reviewNote = body.note ?? null;
        log(`mini_app.version_${decision}d`, actor, { slug, expandedCapabilities: expanded });
        return { ...publicApp(a), expandedCapabilities: expanded };
      }
      if (a.state !== "pending_review") fail("INVALID_STATE", `mini-app is ${a.state}`, 409);
      a.state = decision === "approve" ? "approved" : "rejected";
      a.reviewNote = body.note ?? null;
      log(`mini_app.${decision}d`, actor, { slug });
      return publicApp(a);
    },

    // ---- owner: install (default grant empty) + consent ----
    install(actor, slug, body = {}) {
      requireRole(actor, ["user", "super_admin"]);
      assertWrites(); rejectForbidden(body);
      if (!actor.tenantId) fail("FORBIDDEN", "tenant-scoped session required", 403);
      const a = getApp(slug);
      if (a.state === "disabled") fail("APP_DISABLED", "mini-app is disabled platform-wide", 409);
      if (a.state !== "approved") fail("NOT_REVIEWED", "mini-app is not approved", 409);
      for (const i of installations.values())
        if (i.tenantId === actor.tenantId && i.ownerId === actor.actorId && i.miniAppSlug === slug) {
          if (i.state === "disabled") {
            i.state = i.pendingExpanded.length ? "needs_reconsent" : "enabled";
            log("installation.enabled", actor, { installationId: i.id });
          }
          return publicInstallation(i); // idempotent; grants change only via consent
        }
      const inst = {
        id: `inst_${++installSeq}`, tenantId: actor.tenantId, ownerId: actor.actorId,
        miniAppSlug: slug, consentedVersion: a.version, state: "enabled",
        grants: new Map(), pendingExpanded: [], callCount: 0,
      };
      installations.set(inst.id, inst);
      try {
        if (body.grantedCapabilities !== undefined) applyGrants(actor, inst, body);
      } catch (e) {
        installations.delete(inst.id); // no half-installed consent
        throw e;
      }
      log("installation.created", actor, { installationId: inst.id, slug, grantedCapabilities: [...inst.grants.keys()] });
      return publicInstallation(inst);
    },

    // Consent: set the granted subset (also the re-consent path after a
    // capability-expanding version). Only the owner consents.
    consent(actor, installationId, body = {}) {
      requireRole(actor, ["user"]);
      assertWrites(); rejectForbidden(body);
      const inst = getInstallation(actor, installationId);
      const a = getApp(inst.miniAppSlug);
      if (a.state === "disabled") fail("APP_DISABLED", "mini-app is disabled platform-wide", 409);
      if (inst.state === "disabled") fail("INSTALLATION_DISABLED", "installation is disabled", 409);
      const wasReconsent = inst.state === "needs_reconsent";
      const priorVersion = inst.consentedVersion;
      inst.consentedVersion = a.version;
      try { applyGrants(actor, inst, body); }
      catch (e) { inst.consentedVersion = priorVersion; throw e; }
      if (wasReconsent) {
        inst.state = "enabled";
        inst.pendingExpanded = [];
        consentLog("reconsent", actor, inst, null, { grantedCapabilities: [...inst.grants.keys()] });
        log("consent.reconsented", actor, { installationId: inst.id });
      }
      return publicInstallation(inst);
    },

    // Revoke one capability. Always works -- even with module writes
    // off or the app disabled -- and bites on the next call.
    revokeGrant(actor, installationId, capability) {
      requireRole(actor, ["user"]);
      const inst = getInstallation(actor, installationId);
      validateCapabilityName(capability);
      const had = inst.grants.delete(capability);
      consentLog("revoke", actor, inst, capability, { changed: had });
      log("consent.revoked", actor, { installationId: inst.id, capability, changed: had });
      return { ...publicInstallation(inst), revoked: capability, changed: had };
    },

    disableInstallation(actor, installationId, body = {}) {
      requireRole(actor, ["user", "security_operator", "super_admin"]);
      rejectForbidden(body);
      const inst = getInstallation(actor, installationId, { staff: true });
      inst.state = "disabled";
      log("installation.disabled", actor, { installationId: inst.id, reason: body.reason ?? null });
      return publicInstallation(inst);
    },
    setAppDisabled(actor, slug, body = {}) {
      requireRole(actor, ["security_operator", "super_admin"]);
      rejectForbidden(body);
      const a = getApp(slug);
      if (body.disabled === true) {
        if (!body.reason) fail("VALIDATION", "disabling a mini-app requires a reason");
        a.state = "disabled";
        log("mini_app.disabled", actor, { slug, reason: body.reason });
      } else if (body.disabled === false) {
        assertWrites();
        if (a.state !== "disabled") fail("INVALID_STATE", "mini-app is not disabled", 409);
        a.state = "approved";
        log("mini_app.reenabled", actor, { slug });
      } else fail("VALIDATION", "disabled must be true or false");
      return publicApp(a);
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

    // ---- read models for the consent screen ----
    getPermissions(actor, id) {
      requireActor(actor);
      if (installations.has(id)) {
        const inst = getInstallation(actor, id, { staff: true });
        const a = getApp(inst.miniAppSlug);
        return {
          kind: "installation", miniApp: publicApp(a),
          installation: publicInstallation(inst),
          permissions: permissionRows(a, inst),
          total: a.declared.length,
        };
      }
      const a = getApp(id);
      const visible = a.state === "approved" || a.developerId === actor.actorId ||
        ["reviewer", "security_operator", "super_admin"].includes(actor.role);
      if (!visible) fail("NOT_FOUND", "mini-app not found", 404);
      return {
        kind: "mini_app", miniApp: publicApp(a), installation: null,
        permissions: permissionRows(a), total: a.declared.length,
      };
    },
    listInstallations(actor) {
      requireRole(actor, ["user", "security_operator", "super_admin"]);
      const rows = [...installations.values()]
        .filter((i) => actor.role !== "user" || (i.tenantId === actor.tenantId && i.ownerId === actor.actorId))
        .map(publicInstallation);
      return { total: rows.length, installations: rows };
    },

    // ---- per-installation KV namespace (needs storage.kv grant) ----
    kvGet(actor, installationId, key) {
      requireRole(actor, ["user"]);
      const inst = getInstallation(actor, installationId);
      assertKvGranted(inst);
      const store = kvStore(inst);
      return { key, value: store.has(key) ? structuredClone(store.get(key)) : null };
    },
    kvSet(actor, installationId, key, value) {
      requireRole(actor, ["user"]);
      assertWrites();
      const inst = getInstallation(actor, installationId);
      assertKvGranted(inst);
      if (typeof key !== "string" || !key || key.length > 128) fail("VALIDATION", "kv key must be a short string");
      assertClean(value);
      if (byteLen(value) > L.maxKvValueBytes) fail("PAYLOAD_TOO_LARGE", "kv value too large", 413);
      const store = kvStore(inst);
      if (!store.has(key) && store.size >= L.maxKvKeys) fail("QUOTA_EXCEEDED", "kv key limit", 429);
      store.set(key, structuredClone(value));
      return { key, stored: true };
    },
    kvDelete(actor, installationId, key) {
      requireRole(actor, ["user"]);
      const inst = getInstallation(actor, installationId);
      assertKvGranted(inst);
      return { key, deleted: kvStore(inst).delete(key) };
    },

    // ---- the call boundary itself ----
    async call(actor, installationId, body = {}) {
      requireRole(actor, ["user", "system", "super_admin"]);
      if (!writesEnabled) fail("MODULE_DISABLED", "mini-app permissions disabled; calls stopped", 503);
      rejectForbidden(body);
      const inst = actor.role === "user"
        ? getInstallation(actor, installationId)
        : (() => { const i = installations.get(installationId); if (!i) fail("NOT_FOUND", "installation not found", 404); return i; })();
      const a = getApp(inst.miniAppSlug);
      const deny = (code, message, status) => {
        callLedger.push({ seq: ++callSeq, installationId: inst.id, tenantId: inst.tenantId,
          miniAppSlug: inst.miniAppSlug, capability: body.capability ?? null, outcome: "denied", code });
        log("call.denied", actor, { installationId: inst.id, capability: body.capability ?? null, code });
        fail(code, message, status);
      };
      if (a.state === "disabled") deny("APP_DISABLED", "mini-app disabled platform-wide", 409);
      if (a.state !== "approved") deny("NOT_REVIEWED", "mini-app is not approved", 409);
      if (inst.state === "needs_reconsent") deny("RECONSENT_REQUIRED", "fresh consent required after capability expansion", 409);
      if (inst.state !== "enabled") deny("INSTALLATION_DISABLED", "installation is disabled", 409);
      const capability = body.capability;
      validateCapabilityName(capability);
      if (!declaredNames(a).includes(capability))
        deny("CAPABILITY_NOT_DECLARED", capability, 403);
      const grant = inst.grants.get(capability);
      if (!grant) deny("CAPABILITY_NOT_GRANTED", capability, 403);
      if (grant.maxCalls !== null && grant.usedCalls >= grant.maxCalls)
        deny("GRANT_EXPIRED", capability, 403);
      if (!HANDLER.test(body.handler ?? "")) fail("VALIDATION", "handler must be a host handler name");
      const input = body.input ?? {};
      if (!isObj(input)) fail("VALIDATION", "input must be an object");
      if (byteLen(input) > L.maxPayloadBytes) fail("PAYLOAD_TOO_LARGE", "input exceeds limit", 413);
      const handler = handlers[body.handler];
      if (typeof handler !== "function") {
        callLedger.push({ seq: ++callSeq, installationId: inst.id, tenantId: inst.tenantId,
          miniAppSlug: inst.miniAppSlug, capability, outcome: "failed", code: "HANDLER_UNBOUND" });
        fail("HANDLER_UNBOUND", `handler not bound: ${body.handler}`, 503);
      }
      // Context: ONLY granted capabilities exist on ctx.host. Each host
      // use re-checks the grant, so revoking mid-call stops the next use.
      const store = kvStore(inst);
      const stillGranted = (c) => {
        if (!inst.grants.has(c)) fail("CAPABILITY_NOT_GRANTED", c, 403);
      };
      const host = {};
      for (const c of inst.grants.keys()) {
        if (c === "storage.kv") {
          host[c] = Object.freeze({
            get: (k) => { stillGranted(c); return store.has(k) ? structuredClone(store.get(k)) : null; },
            set: (k, v) => {
              stillGranted(c);
              if (typeof k !== "string" || !k || k.length > 128) fail("VALIDATION", "kv key too long");
              assertClean(v);
              if (byteLen(v) > L.maxKvValueBytes) fail("PAYLOAD_TOO_LARGE", "kv value too large", 413);
              if (!store.has(k) && store.size >= L.maxKvKeys) fail("QUOTA_EXCEEDED", "kv key limit", 429);
              store.set(k, structuredClone(v));
              return true;
            },
            delete: (k) => { stillGranted(c); return store.delete(k); },
          });
        } else if (typeof hostApi[c] === "function") {
          const fn = hostApi[c];
          host[c] = (...args) => {
            stillGranted(c);
            return fn(Object.freeze({
              tenantId: inst.tenantId, ownerId: inst.ownerId,
              installationId: inst.id, miniAppSlug: inst.miniAppSlug,
            }), ...args);
          };
        }
        // Granted but host-unbound capability: absent, never faked.
      }
      const ctx = Object.freeze({
        tenantId: inst.tenantId, ownerId: inst.ownerId, installationId: inst.id,
        miniAppSlug: inst.miniAppSlug, version: inst.consentedVersion, capability,
        grantedCapabilities: Object.freeze([...inst.grants.keys()]),
        host: Object.freeze(host),
      });
      grant.usedCalls += 1;
      inst.callCount += 1;
      try {
        const output = await handler(ctx, structuredClone(input));
        if (output === undefined || typeof output === "function")
          fail("OUTPUT_INVALID", "output must be JSON-serializable data", 422);
        assertClean(output);
        if (byteLen(output) > L.maxOutputBytes) fail("OUTPUT_INVALID", "output too large", 422);
        callLedger.push({ seq: ++callSeq, installationId: inst.id, tenantId: inst.tenantId,
          miniAppSlug: inst.miniAppSlug, capability, outcome: "succeeded", code: null });
        return { installationId: inst.id, capability, output: structuredClone(output), callCount: inst.callCount };
      } catch (e) {
        const code = ["OUTPUT_INVALID", "CAPABILITY_NOT_GRANTED", "CODE_NOT_ALLOWED", "FORBIDDEN_FIELD"].includes(e.code)
          ? e.code : "HANDLER_FAILED";
        callLedger.push({ seq: ++callSeq, installationId: inst.id, tenantId: inst.tenantId,
          miniAppSlug: inst.miniAppSlug, capability, outcome: "failed", code });
        fail(code, code === "HANDLER_FAILED" ? "mini-app handler failed" : e.message,
          code === "HANDLER_FAILED" ? 502 : (e.status ?? 422));
      }
    },

    consentLedger(actor, installationId) {
      requireRole(actor, ["user", "security_operator", "super_admin", "reviewer"]);
      let rows = consentEvents;
      if (installationId !== undefined) {
        const inst = getInstallation(actor, installationId, { staff: true });
        rows = rows.filter((r) => r.installationId === inst.id);
      } else if (actor.role === "user") {
        rows = rows.filter((r) => r.tenantId === actor.tenantId && r.actorId === actor.actorId);
      }
      return { total: rows.length, events: rows.map((r) => ({ ...r })) };
    },
    callLedger(actor, installationId) {
      requireRole(actor, ["user", "security_operator", "super_admin"]);
      const inst = getInstallation(actor, installationId, { staff: true });
      const rows = callLedger.filter((r) => r.installationId === inst.id).map((r) => ({ ...r }));
      return { total: rows.length, calls: rows };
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
        miniApps: apps.size, miniAppsByState: byState([...apps.values()], "state"),
        installations: installations.size,
        installationsByState: byState([...installations.values()], "state"),
        consentEvents: consentEvents.length,
        calls: callLedger.length,
        callDenials: callLedger.filter((r) => r.outcome === "denied").length,
        customers: 0, revenue: 0, pilot: 0,
      };
    },
  };
}

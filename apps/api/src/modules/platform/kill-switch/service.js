// Kill switch (steps 191-195): when a feature or a provider path is
// in trouble, switch off only that part — never the whole system,
// never silently, and never a security check.
//
// Invariants (spec 191-195):
//   1. There is no switch for permission/security checks. A key or
//      category that names one cannot even be registered, so no
//      toggle can open a security path (also a DB CHECK).
//   2. Every change records who, why and the previous state in an
//      append-only change log, and the audit port is written BEFORE
//      the state moves — audit failure means no change. There is no
//      delete path for change records.
//   3. A disabled feature answers with an honest bn/en message
//      (FEATURE_DISABLED), never an empty or fabricated success.
//      The admin's internal reason is never shown to users.
//   4. Global off is a hard kill: off for every tenant. A tenant
//      exception can only restrict further (one tenant off while the
//      feature is on for others); it can never reopen a global kill.
//      Only a platform admin sets either — a member or a tenant admin
//      cannot touch another tenant's (or their own) switch.
//   5. The server decides from current state on every request.
//      Decisions carry the flag version; a caller presenting an older
//      version is told it is stale and still gets the CURRENT
//      decision — a cached "on" can never outlive a kill.
//
// Edge behaviour (step 194): work already in flight when the switch
// closes may finish (it is not killed mid-transaction) but a
// cooperative checkpoint tells it to stop at the next safe point, and
// no new work starts. Background jobs arriving while disabled are
// held in a bounded queue — released in order on reopen, honestly
// rejected when the queue is full, never silently dropped. A wrong
// or stale admin screen cannot toggle: every change must name the
// version it saw (expectedVersion).
//
// Host port (Coordinator wires the real one; absent = honest 503):
//   auditPort.record(event)   (required before any change)
// Port error text is never stored or returned.
import { randomUUID } from "node:crypto";
import { fail } from "./errors.js";

export const CHANGE_ROLE = "platform_admin";
export const READ_ROLES = Object.freeze(
  ["platform_admin", "architect", "qa_engineer", "security_auditor"]);
export const FLAG_CATEGORIES = Object.freeze(["feature", "provider"]);

// Anything naming a security control is unswitchable by construction.
const SECURITY_KEY =
  /(^|[._-])(security|auth|authn|authz|permission|permissions|rbac|audit|ledger|session|sessions|mfa|password|passkey|rate[._-]?limit|tenant[._-]?isolation|encryption|signature|webhook[._-]?verify)([._-]|$)/;
const KEY = /^[a-z][a-z0-9_-]{1,40}(\.[a-z][a-z0-9_-]{1,40}){0,3}$/;
const TENANT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{1,127}$/;
const JOB_REF = /^[A-Za-z0-9][A-Za-z0-9._:-]{1,127}$/;
const SECRET_LIKE = /(password|passwd|secret|token|api[_-]?key)\s*[:=]/i;
const MAX_EVALUATION_RECORDS = 1000;
const MAX_CHANGE_RECORDS = 10000;

const clone = (v) => structuredClone(v);

function actorOf(actor) {
  if (!actor || typeof actor.accountId !== "string" || !actor.accountId
      || typeof actor.role !== "string" || !actor.role) {
    fail("UNAUTHENTICATED");
  }
  return actor;
}
function requireRole(actor, roles) {
  const who = actorOf(actor);
  if (!roles.includes(who.role)) fail("FORBIDDEN");
  return who;
}

export function isSecurityKey(key) {
  return typeof key === "string" && SECURITY_KEY.test(key);
}

function cleanLabel(value) {
  if (!value || typeof value !== "object") return null;
  const bn = typeof value.bn === "string" ? value.bn.trim() : "";
  const en = typeof value.en === "string" ? value.en.trim() : "";
  if (!bn || !en || bn.length > 120 || en.length > 120) return null;
  return { bn, en };
}

function cleanReason(reason) {
  if (typeof reason !== "string") return null;
  const text = reason.trim();
  if (text.length < 10 || text.length > 500 || SECRET_LIKE.test(text)) {
    return null;
  }
  return text;
}

// Validate + normalise a flag definition. Unknown fields are dropped:
// a caller cannot smuggle an enabled state, a role or a tenant in.
export function normaliseFlagDefinition(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    fail("VALIDATION_FAILED");
  }
  const { key } = input;
  if (typeof key !== "string" || !KEY.test(key)) fail("VALIDATION_FAILED");
  if (isSecurityKey(key) || input.category === "security") {
    fail("SECURITY_FLAG_FORBIDDEN");
  }
  const category = input.category ?? "feature";
  const label = cleanLabel(input.label);
  if (!FLAG_CATEGORIES.includes(category) || !label
      || (input.defaultEnabled !== undefined
          && typeof input.defaultEnabled !== "boolean")
      || (input.tenantExceptionsAllowed !== undefined
          && typeof input.tenantExceptionsAllowed !== "boolean")) {
    fail("VALIDATION_FAILED");
  }
  return {
    key, category, label,
    defaultEnabled: input.defaultEnabled ?? true,
    tenantExceptionsAllowed: input.tenantExceptionsAllowed ?? false,
  };
}

export class KillSwitchService {
  constructor({ flags = [], auditPort = null,
                now = () => new Date().toISOString(),
                changeLimitPerHour = 30, heldQueueCap = 1000 } = {}) {
    this.auditPort = auditPort;
    this.now = now;
    this.changeLimitPerHour = changeLimitPerHour;
    this.heldQueueCap = heldQueueCap;
    this.flags = new Map();       // key -> flag record
    this.changes = [];            // append-only flag_changes
    this.evaluations = [];        // blocked/override evaluations only
    this.heldJobs = [];           // background jobs held while off
    this.inFlight = new Map();    // workId -> work record
    this.idempotency = new Map(); // actorId:key -> {fingerprint, result}
    this.attempts = new Map();    // actorId -> [timestamps ms]
    for (const def of flags) this.registerFlag(def);
  }

  // Host/code-level registration (seed). Not an API route: the spec
  // surface is list / patch / effective. A security key can never be
  // registered, so it can never be toggled later either.
  registerFlag(input) {
    const def = normaliseFlagDefinition(input);
    if (this.flags.has(def.key)) fail("FLAG_ALREADY_REGISTERED");
    const flag = {
      ...def,
      enabled: def.defaultEnabled,
      version: 1,
      tenantOverrides: {},        // tenantId -> {enabled:false, ...}
      disabledSince: def.defaultEnabled ? null : this.now(),
      lastReason: null,
      lastChangedBy: null,
      lastChangedAt: null,
      counts: { allowed: 0, blocked: 0 },
    };
    this.flags.set(def.key, flag);
    return this.#adminView(flag);
  }

  #flag(key) {
    if (typeof key !== "string" || !KEY.test(key)) {
      fail("VALIDATION_FAILED");
    }
    if (isSecurityKey(key)) fail("SECURITY_FLAG_FORBIDDEN");
    const flag = this.flags.get(key);
    if (!flag) fail("FLAG_NOT_FOUND");
    return flag;
  }

  #adminView(flag) {
    return {
      key: flag.key,
      category: flag.category,
      label: clone(flag.label),
      enabled: flag.enabled,
      defaultEnabled: flag.defaultEnabled,
      tenantExceptionsAllowed: flag.tenantExceptionsAllowed,
      version: flag.version,
      disabledSince: flag.disabledSince,
      lastReason: flag.lastReason,
      lastChangedBy: flag.lastChangedBy,
      lastChangedAt: flag.lastChangedAt,
      tenantOverrides: Object.entries(flag.tenantOverrides).map(
        ([tenantId, o]) => ({ tenantId, enabled: o.enabled,
          reason: o.reason, changedBy: o.changedBy,
          changedAt: o.changedAt })),
      heldJobs: this.heldJobs.filter((j) => j.key === flag.key).length,
      evaluations: { ...flag.counts },
    };
  }

  // GET /api/admin/flags — platform staff only. Includes the recent
  // append-only change log so "who/why/previous" is visible.
  listFlags(actor, { limit = 20 } = {}) {
    requireRole(actor, READ_ROLES);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      fail("VALIDATION_FAILED");
    }
    return {
      flags: [...this.flags.values()].map((f) => this.#adminView(f)),
      flagTotal: this.flags.size,
      changes: clone(this.changes.slice(-limit).reverse()),
      changeTotal: this.changes.length,
    };
  }

  #rateLimit(actorId) {
    const cutoff = Date.parse(this.now()) - 3600_000;
    const kept = (this.attempts.get(actorId) ?? []).filter((t) => t > cutoff);
    if (kept.length >= this.changeLimitPerHour) {
      this.attempts.set(actorId, kept);
      fail("RATE_LIMITED");
    }
    kept.push(Date.parse(this.now()));
    this.attempts.set(actorId, kept);
  }

  // PATCH /api/admin/flags/{key} — platform admin only, reason and
  // expectedVersion required, audit written before state moves.
  async changeFlag(actor, key, input = {}) {
    const who = actorOf(actor);
    this.#rateLimit(who.accountId); // failed attempts count too
    if (who.role !== CHANGE_ROLE) fail("FORBIDDEN");
    const flag = this.#flag(key);
    if (!input || typeof input !== "object" || Array.isArray(input)
        || typeof input.enabled !== "boolean"
        || !Number.isInteger(input.expectedVersion)
        || input.expectedVersion < 1) {
      fail("VALIDATION_FAILED");
    }
    const reason = cleanReason(input.reason);
    if (!reason) fail("VALIDATION_FAILED");
    const scope = input.scope ?? "global";
    if (!["global", "tenant"].includes(scope)) fail("VALIDATION_FAILED");
    let tenantId = null;
    if (scope === "tenant") {
      if (!flag.tenantExceptionsAllowed) {
        fail("TENANT_EXCEPTION_NOT_ALLOWED");
      }
      if (typeof input.tenantId !== "string"
          || !TENANT_ID.test(input.tenantId)) {
        fail("VALIDATION_FAILED");
      }
      tenantId = input.tenantId;
      // A tenant exception only restricts. Reopening one tenant
      // while the global kill is on is exactly the conflict the
      // spec names — global off wins, always.
      if (input.enabled && !flag.enabled) fail("GLOBAL_DISABLED");
    }
    if (input.idempotencyKey !== undefined
        && (typeof input.idempotencyKey !== "string"
            || !JOB_REF.test(input.idempotencyKey))) {
      fail("VALIDATION_FAILED");
    }
    const fingerprint = JSON.stringify(
      [key, scope, tenantId, input.enabled, input.expectedVersion, reason]);
    if (input.idempotencyKey) {
      const seen = this.idempotency.get(
        `${who.accountId}:${input.idempotencyKey}`);
      if (seen) {
        if (seen.fingerprint !== fingerprint) {
          fail("IDEMPOTENCY_CONFLICT");
        }
        return clone(seen.result);
      }
    }
    if (input.expectedVersion !== flag.version) fail("VERSION_CONFLICT");

    const previous = scope === "global" ? flag.enabled
      : (flag.tenantOverrides[tenantId]?.enabled ?? true);
    if (previous === input.enabled) {
      // Honest no-op: no version bump, no audit spam, state reported.
      const result = { changed: false, flag: this.#adminView(flag),
        releasedJobs: [] };
      if (input.idempotencyKey) {
        this.idempotency.set(`${who.accountId}:${input.idempotencyKey}`,
          { fingerprint, result: clone(result) });
      }
      return result;
    }
    if (!this.auditPort?.record) fail("AUDIT_NOT_CONFIGURED");
    const change = {
      id: randomUUID(),
      key: flag.key, scope, tenantId,
      previousEnabled: previous, newEnabled: input.enabled,
      reason, changedBy: who.accountId, changedByRole: who.role,
      versionAfter: flag.version + 1, at: this.now(),
    };
    try {
      await this.auditPort.record({ type: "kill_switch.change", ...change });
    } catch {
      fail("AUDIT_UNAVAILABLE"); // state untouched
    }
    if (scope === "global") {
      flag.enabled = input.enabled;
      flag.disabledSince = input.enabled ? null : this.now();
    } else if (input.enabled) {
      delete flag.tenantOverrides[tenantId];
    } else {
      flag.tenantOverrides[tenantId] = { enabled: false, reason,
        changedBy: who.accountId, changedAt: this.now() };
    }
    flag.version += 1;
    flag.lastReason = reason;
    flag.lastChangedBy = who.accountId;
    flag.lastChangedAt = this.now();
    this.changes.push(change);
    if (this.changes.length > MAX_CHANGE_RECORDS) {
      this.changes.splice(0, this.changes.length - MAX_CHANGE_RECORDS);
    }
    // Reopening releases held background work in arrival order.
    let releasedJobs = [];
    if (input.enabled) {
      const mine = this.heldJobs.filter((j) => j.key === flag.key
        && (scope === "global" || j.tenantId === tenantId)
        && this.#decision(flag, j.tenantId).enabled);
      const mineIds = new Set(mine.map((j) => j.id));
      this.heldJobs = this.heldJobs.filter((j) => !mineIds.has(j.id));
      releasedJobs = mine.map((j) => ({ ...j, status: "released",
        releasedAt: this.now() }));
    }
    const result = { changed: true, change: clone(change),
      flag: this.#adminView(flag), releasedJobs };
    if (input.idempotencyKey) {
      this.idempotency.set(`${who.accountId}:${input.idempotencyKey}`,
        { fingerprint, result: clone(result) });
    }
    return result;
  }

  #decision(flag, tenantId) {
    if (!flag.enabled) return { enabled: false, source: "global_off" };
    if (tenantId && flag.tenantOverrides[tenantId]) {
      return { enabled: false, source: "tenant_exception" };
    }
    return { enabled: true, source: "global_on" };
  }

  // Server-side evaluation on every request. tenantId is the host's
  // session/context value, never a client-supplied one (routes pass
  // actor.tenantId). Unknown key fails closed with an honest state —
  // a typo in code turns a feature off, never silently on. A caller
  // presenting knownVersion older than current is told it is stale
  // and still receives the current decision.
  evaluate(key, { tenantId = null, knownVersion = null } = {}) {
    if (typeof key !== "string" || !KEY.test(key)) {
      fail("VALIDATION_FAILED");
    }
    if (isSecurityKey(key)) fail("SECURITY_FLAG_FORBIDDEN");
    const flag = this.flags.get(key);
    if (!flag) {
      return { key, enabled: false, source: "unknown_flag",
        version: null, stale: false,
        message: { bn: "এই সুবিধাটি এখন পাওয়া যাচ্ছে না",
          en: "this feature is not available right now" } };
    }
    const d = this.#decision(flag, tenantId);
    if (d.enabled) flag.counts.allowed += 1;
    else flag.counts.blocked += 1;
    if (!d.enabled || d.source === "tenant_exception") {
      this.evaluations.push({ id: randomUUID(), key, tenantId,
        decision: d.enabled ? "allowed" : "blocked", source: d.source,
        flagVersion: flag.version, at: this.now() });
      if (this.evaluations.length > MAX_EVALUATION_RECORDS) {
        this.evaluations.splice(
          0, this.evaluations.length - MAX_EVALUATION_RECORDS);
      }
    }
    return {
      key, enabled: d.enabled, source: d.source,
      version: flag.version,
      stale: Number.isInteger(knownVersion)
        && knownVersion < flag.version,
      disabledSince: d.enabled ? null : flag.disabledSince,
      message: d.enabled ? null : {
        bn: `“${flag.label.bn}” সাময়িকভাবে বন্ধ আছে — পরে আবার চেষ্টা করুন`,
        en: `"${flag.label.en}" is temporarily switched off; `
          + "try again later",
      },
    };
  }

  // Guard for feature code: throws the honest disabled error instead
  // of letting a fabricated success through.
  assertEnabled(key, opts = {}) {
    const d = this.evaluate(key, opts);
    if (!d.enabled) fail("FEATURE_DISABLED", { key, source: d.source });
    return d;
  }

  // GET /api/flags/effective — any signed-in user, own tenant only.
  // No reasons, no who, no other tenant's exception leaks here.
  effective(actor) {
    const who = actorOf(actor);
    const tenantId = typeof who.tenantId === "string" ? who.tenantId : null;
    return {
      tenantId,
      flags: [...this.flags.values()].map((flag) => {
        const d = this.#decision(flag, tenantId);
        return { key: flag.key, label: clone(flag.label),
          enabled: d.enabled, version: flag.version,
          disabledSince: d.enabled ? null : flag.disabledSince,
          message: d.enabled ? null : {
            bn: `“${flag.label.bn}” সাময়িকভাবে বন্ধ আছে — পরে আবার চেষ্টা করুন`,
            en: `"${flag.label.en}" is temporarily switched off; `
              + "try again later",
          } };
      }),
    };
  }

  // In-flight work (step 194): starts only while enabled; if the
  // switch closes mid-flight the work may finish, checkpoint() asks
  // it to stop at the next safe point, and completion is recorded
  // honestly as after-disable rather than hidden.
  beginWork(key, { tenantId = null } = {}) {
    const d = this.assertEnabled(key, { tenantId });
    const work = { id: randomUUID(), key, tenantId,
      flagVersion: d.version, startedAt: this.now() };
    this.inFlight.set(work.id, work);
    return clone(work);
  }

  checkpoint(workId) {
    const work = this.inFlight.get(workId);
    if (!work) fail("WORK_NOT_FOUND");
    const flag = this.#flag(work.key);
    const d = this.#decision(flag, work.tenantId);
    return { workId, shouldStop: !d.enabled, enabled: d.enabled,
      version: flag.version, startedAtVersion: work.flagVersion };
  }

  completeWork(workId) {
    const work = this.inFlight.get(workId);
    if (!work) fail("WORK_NOT_FOUND");
    this.inFlight.delete(workId);
    const flag = this.#flag(work.key);
    const stillOn = this.#decision(flag, work.tenantId).enabled;
    return { ...clone(work), status: stillOn
      ? "completed" : "completed_after_disable", finishedAt: this.now() };
  }

  // Background work while disabled: held (bounded), never dropped
  // silently and never run. Reopening releases it (changeFlag).
  enqueueBackground(key, { tenantId = null, jobRef } = {}) {
    if (typeof jobRef !== "string" || !JOB_REF.test(jobRef)) {
      fail("VALIDATION_FAILED");
    }
    const flag = this.#flag(key);
    const d = this.#decision(flag, tenantId);
    if (d.enabled) {
      return { key, tenantId, jobRef, status: "admitted",
        version: flag.version };
    }
    const held = this.heldJobs.filter((j) => j.key === key).length;
    if (held >= this.heldQueueCap) fail("HELD_QUEUE_FULL");
    const job = { id: randomUUID(), key, tenantId, jobRef,
      status: "held", enqueuedAt: this.now(), flagVersion: flag.version };
    this.heldJobs.push(job);
    return clone(job);
  }

  heldQueue(actor, key) {
    requireRole(actor, READ_ROLES);
    this.#flag(key);
    return { key,
      jobs: clone(this.heldJobs.filter((j) => j.key === key)) };
  }
}

export function createKillSwitchService(opts) {
  return new KillSwitchService(opts);
}

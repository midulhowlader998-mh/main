import { fail, AuditError } from "./errors.js";
import { CHAIN_VERSION, KEYED_CHAIN_VERSION, canonical, entryHash, ipFingerprint } from "./hash.js";
import { MANDATORY_AUDIT_EVENTS, isMandatoryAction } from "./catalog.js";
import { secretWeakness } from "../../shared/secret-policy.js";
import { KillSwitch } from "./kill-switch.js";
import { redact, looksLikePiiId, looksLikeSecretId } from "./redaction.js";
import { AuditStore } from "./store.js";
import {
  assertTenantId, validateAppend, assertActorId, assertReason,
  ACTOR_TYPES, OUTCOMES, ACTION_RE, RESOURCE_RE,
} from "./validation.js";
import { verifyChain } from "./verify.js";
import { formatExport, EXPORT_FORMATS } from "./export.js";

const DAY = 86_400_000;
const QUERY_FILTERS = ["actorId", "actorType", "action", "actionPrefix", "resourceType", "resourceId", "outcome", "from", "to"];

// Steps 66-70: service-level roles (defense in depth). Tenant roles may
// only touch their own tenant; platform roles may cross tenants.
// Export is narrower than read (platform_ops reads, does not export).
export const AUDIT_READ_ROLES = Object.freeze([
  "tenant_owner", "tenant_admin", "auditor",
  "platform_auditor", "platform_ops", "super_admin", "system"]);
export const AUDIT_EXPORT_ROLES = Object.freeze([
  "tenant_owner", "tenant_admin", "auditor",
  "platform_auditor", "super_admin", "system"]);
export const AUDIT_ADMIN_ROLES = Object.freeze([
  "tenant_owner", "tenant_admin", "platform_ops", "super_admin", "system"]);
const PLATFORM_ROLES = new Set(
  ["platform_auditor", "platform_ops", "super_admin", "system"]);

/**
 * Enforce a supplied viewer. Absent viewer = legacy wiring, whose HTTP
 * permission gate is then the boundary (documented limit, design doc
 * steps 66-70); audit-owned routes always supply one.
 */
export function assertAuditViewer(tenantId, viewer, allowed, what = "read") {
  if (viewer === null || viewer === undefined) return;
  if (!viewer || typeof viewer !== "object" || Array.isArray(viewer))
    fail("FORBIDDEN", `viewer is required to ${what} the audit ledger`);
  assertActorId(viewer.accountId, "viewer.accountId");
  if (!allowed.includes(viewer.role))
    fail("FORBIDDEN", `role ${viewer.role ?? "(none)"} may not ${what} the audit ledger`);
  if (!PLATFORM_ROLES.has(viewer.role) && viewer.tenantId !== tenantId)
    fail("FORBIDDEN", "viewer tenant does not match the requested tenant");
}
export function assertAuditActorRole(actorRole, allowed, what) {
  if (actorRole === null || actorRole === undefined) return;
  if (!allowed.includes(actorRole))
    fail("FORBIDDEN", `role ${actorRole} may not ${what}`);
}

/**
 * Append-only, hash-chained audit log, one chain per tenant.
 *
 * Writes: append() — validated, PII/secret-redacted before hashing,
 * idempotent by key, kill-switch gated.
 * Reads stay: query/get/head/verify are never kill-switch gated.
 * Export: gated, honest counts (totalMatching + truncated), carries the
 * anchor/head envelope needed to verify the export offline.
 * Retention: prefix-only purge past the horizon, anchored so the remaining
 * chain still verifies; legal hold blocks purge absolutely.
 */
export class AuditService {
  constructor({
    store = new AuditStore(),
    killSwitch = new KillSwitch(),
    now = () => Date.now(),
    retentionDays = 730,
    minRetentionDays = 30,
    maxBackfillDays = 90,
    maxExport = 10_000,
    ipHashKey = null,
    chainKey = null,
    maxAppendsPerActorPerMinute = 1200,
    maxAppendsPerTenantPerMinute = 10000,
    rateWindowMs = 60_000,
  } = {}) {
    for (const [name, value] of [
      ["maxAppendsPerActorPerMinute", maxAppendsPerActorPerMinute],
      ["maxAppendsPerTenantPerMinute", maxAppendsPerTenantPerMinute]]) {
      if (value !== null && (!Number.isInteger(value) || value < 1))
        fail("VALIDATION", `${name} must be a positive integer or null (disabled)`);
    }
    if (!Number.isInteger(rateWindowMs) || rateWindowMs < 1000)
      fail("VALIDATION", "rateWindowMs must be an integer of at least 1000");
    if (!(retentionDays >= minRetentionDays)) fail("VALIDATION", "retentionDays must be at least minRetentionDays");
    // SEC-23/34: a configured chain key must be strong; a weak one is
    // worse than none because it looks like protection.
    if (chainKey !== null && secretWeakness(chainKey)) {
      fail("VALIDATION", `chainKey is weak (${secretWeakness(chainKey)}); use at least 32 random characters held outside the database`);
    }
    if (ipHashKey !== null && secretWeakness(ipHashKey)) {
      fail("VALIDATION", `ipHashKey is weak (${secretWeakness(ipHashKey)}); use at least 32 random characters`);
    }
    Object.assign(this, { store, killSwitch, now, retentionDays, minRetentionDays, maxBackfillDays, maxExport, ipHashKey, chainKey,
      maxAppendsPerActorPerMinute, maxAppendsPerTenantPerMinute, rateWindowMs });
    this.lastRecordedMs = new Map(); // per tenant, keeps recordedAt monotonic
    this.appendTimes = new Map(); // rate windows: key -> [timestamps]
    this.rateLimitNotedAt = new Map(); // key -> last denied-entry time
  }

  append(input) {
    this.killSwitch.assertEnabled("append");
    const nowMs = this.now();
    const v = validateAppend(input, { nowMs, maxBackfillDays: this.maxBackfillDays });

    const meta = redact(v.metadata, "metadata");
    const changes = v.changes === null ? { value: null, redactions: [] } : redact(v.changes, "changes");
    const redactions = [...meta.redactions, ...changes.redactions];
    const body = {
      version: this.chainKey ? KEYED_CHAIN_VERSION : CHAIN_VERSION,
      tenantId: v.tenantId,
      actorId: v.actorId, actorType: v.actorType,
      action: v.action, resourceType: v.resourceType, resourceId: v.resourceId,
      outcome: v.outcome, occurredAt: v.occurredAt,
      metadata: meta.value, changes: changes.value,
      context: {
        requestId: v.context.requestId, correlationId: v.context.correlationId,
        ipHash: v.context.ip ? ipFingerprint(v.context.ip, { tenantId: v.tenantId, ipHashKey: this.ipHashKey }) : null,
      },
      redactedPaths: [...new Set(redactions.map((r) => r.path))].sort(),
      idempotencyKey: v.idempotencyKey,
    };

    if (v.idempotencyKey) {
      const prior = this.store.byIdempotencyKey(v.tenantId, v.idempotencyKey);
      if (prior) {
        // Steps 66-70: occurredAt compares only when the caller supplied
        // it — a server-stamped time differs on every honest retry and
        // used to turn that retry into a conflict. Context compares too:
        // the same key under a different request is a different payload.
        const fields = ["actorId", "actorType", "action", "resourceType", "resourceId", "outcome",
          ...(v.occurredAtProvided ? ["occurredAt"] : [])];
        const same = fields.every((f) => prior[f] === body[f])
          && canonical(prior.metadata) === canonical(body.metadata)
          && canonical(prior.changes) === canonical(body.changes)
          && canonical(prior.context) === canonical(body.context);
        if (!same) fail("IDEMPOTENCY_CONFLICT", `idempotencyKey ${v.idempotencyKey} was already used with a different payload`);
        return { status: "duplicate", entry: prior, redactions,
          mandatory: isMandatoryAction(body.action) };
      }
    }

    this.#assertAppendRate(v.tenantId, v.actorId, nowMs);
    return { status: "appended", entry: this.#commit(body, nowMs), redactions,
      mandatory: isMandatoryAction(body.action) };
  }

  #commit(body, nowMs) {
    const head = this.store.head(body.tenantId);
    // recordedAt never goes backwards within a tenant, even if the clock
    // does — retention's prefix purge relies on recorded order = seq order.
    const recordedMs = Math.max(nowMs, this.lastRecordedMs.get(body.tenantId) ?? 0);
    this.lastRecordedMs.set(body.tenantId, recordedMs);
    const entry = {
      ...body,
      id: `${body.tenantId}/${head.seq + 1}`,
      seq: head.seq + 1,
      recordedAt: new Date(recordedMs).toISOString(),
      prevHash: head.hash,
    };
    entry.hash = entryHash(entry, this.chainKey);
    return this.store.append(entry);
  }

  /**
   * Flood guard (steps 66-70): sliding window per (tenant, actor) and
   * per tenant. The first breach in a window is itself recorded once as
   * a system `audit.rate_limited` denied entry (bypassing the limit, or
   * there would be no evidence); later breaches are refused without an
   * entry, or the attacker would fill the ledger with denied entries.
   * In-memory only: multi-instance limiting is host work.
   */
  #assertAppendRate(tenantId, actorId, nowMs) {
    const scopes = [
      { key: `actor\0${tenantId}\0${actorId}`, scope: "actor",
        limit: this.maxAppendsPerActorPerMinute },
      { key: `tenant\0${tenantId}`, scope: "tenant",
        limit: this.maxAppendsPerTenantPerMinute },
    ];
    for (const { key, scope, limit } of scopes) {
      if (limit === null) continue;
      const times = (this.appendTimes.get(key) ?? [])
        .filter((t) => t > nowMs - this.rateWindowMs);
      if (times.length >= limit) {
        this.appendTimes.set(key, times);
        const notedAt = this.rateLimitNotedAt.get(key) ?? -Infinity;
        if (nowMs - notedAt >= this.rateWindowMs) {
          this.rateLimitNotedAt.set(key, nowMs);
          this.#commit({
            version: this.chainKey ? KEYED_CHAIN_VERSION : CHAIN_VERSION,
            tenantId, actorId: "system:audit", actorType: "system",
            action: "audit.rate_limited", resourceType: "tenant",
            resourceId: tenantId, outcome: "denied",
            occurredAt: new Date(nowMs).toISOString(),
            metadata: { scope, limitedActorId: actorId, limit,
              windowMs: this.rateWindowMs },
            changes: null,
            context: { requestId: null, correlationId: null, ipHash: null },
            redactedPaths: [], idempotencyKey: null,
          }, nowMs);
        }
        const err = new AuditError("RATE_LIMITED",
          `audit append rate limit reached for this ${scope}; retry later`);
        err.retryAfterMs = Math.max(0, times[0] + this.rateWindowMs - nowMs);
        throw err;
      }
      times.push(nowMs);
      this.appendTimes.set(key, times);
    }
    if (this.appendTimes.size > 10000) {
      for (const [key, times] of this.appendTimes) {
        const kept = times.filter((t) => t > nowMs - this.rateWindowMs);
        if (kept.length) this.appendTimes.set(key, kept);
        else this.appendTimes.delete(key);
      }
    }
  }

  // ---- reads (never kill-switch gated) -----------------------------------

  #filter(tenantId, filters = {}) {
    assertTenantId(tenantId);
    for (const k of Object.keys(filters))
      if (!QUERY_FILTERS.includes(k)) fail("VALIDATION", `unknown query filter: ${k}`);
    if (filters.actorType && !ACTOR_TYPES.includes(filters.actorType)) fail("VALIDATION", `actorType must be one of ${ACTOR_TYPES.join("|")}`);
    if (filters.outcome && !OUTCOMES.includes(filters.outcome)) fail("VALIDATION", `outcome must be one of ${OUTCOMES.join("|")}`);
    // Steps 66-70: filter values are validated, not silently unmatched
    // (an empty actionPrefix used to match everything).
    for (const f of ["actorId", "resourceId"]) {
      if (filters[f] !== undefined &&
          (typeof filters[f] !== "string" || !/^[^\s]{1,128}$/.test(filters[f]) ||
           looksLikePiiId(filters[f]) || looksLikeSecretId(filters[f])))
        fail("VALIDATION", `${f} filter must be a pseudonymous id`);
    }
    if (filters.action !== undefined &&
        (typeof filters.action !== "string" || !ACTION_RE.test(filters.action)))
      fail("VALIDATION", "action filter must be dot-namespaced lowercase");
    if (filters.actionPrefix !== undefined &&
        (typeof filters.actionPrefix !== "string" ||
         !/^[a-z][a-z0-9_.]{0,63}$/.test(filters.actionPrefix)))
      fail("VALIDATION", "actionPrefix filter must be a non-empty action prefix");
    if (filters.resourceType !== undefined &&
        (typeof filters.resourceType !== "string" || !RESOURCE_RE.test(filters.resourceType)))
      fail("VALIDATION", "resourceType filter must be lowercase [a-z0-9_-], 1-64 chars");
    const fromMs = filters.from ? Date.parse(filters.from) : null;
    const toMs = filters.to ? Date.parse(filters.to) : null;
    if (filters.from && !Number.isFinite(fromMs)) fail("VALIDATION", "from must be an ISO timestamp");
    if (filters.to && !Number.isFinite(toMs)) fail("VALIDATION", "to must be an ISO timestamp");
    if (fromMs !== null && toMs !== null && fromMs >= toMs) fail("VALIDATION", "from must be before to");
    return this.store.list(tenantId).filter((e) =>
      (!filters.actorId || e.actorId === filters.actorId) &&
      (!filters.actorType || e.actorType === filters.actorType) &&
      (!filters.action || e.action === filters.action) &&
      (!filters.actionPrefix || e.action.startsWith(filters.actionPrefix)) &&
      (!filters.resourceType || e.resourceType === filters.resourceType) &&
      (!filters.resourceId || e.resourceId === filters.resourceId) &&
      (!filters.outcome || e.outcome === filters.outcome) &&
      (fromMs === null || Date.parse(e.occurredAt) >= fromMs) &&
      (toMs === null || Date.parse(e.occurredAt) < toMs));
  }

  /** Cursor pagination by seq. `order`: "asc" (chain order) | "desc". */
  query(tenantId, { limit = 100, cursor = null, order = "asc", viewer = null, ...filters } = {}) {
    assertTenantId(tenantId);
    assertAuditViewer(tenantId, viewer, AUDIT_READ_ROLES);
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) fail("VALIDATION", "limit must be an integer 1-500");
    if (!["asc", "desc"].includes(order)) fail("VALIDATION", "order must be asc|desc");
    let rows = this.#filter(tenantId, filters);
    const totalMatching = rows.length;
    if (order === "desc") rows = rows.reverse();
    if (cursor !== null) {
      const c = Number(cursor);
      if (!Number.isInteger(c) || c < 0) fail("VALIDATION", "cursor must be a seq number from a previous page");
      rows = rows.filter((e) => (order === "asc" ? e.seq > c : e.seq < c));
    }
    const page = rows.slice(0, limit);
    return {
      entries: page, totalMatching, order,
      nextCursor: rows.length > limit ? String(page.at(-1).seq) : null,
      hasMore: rows.length > limit,
    };
  }

  get(tenantId, seq, { viewer = null } = {}) {
    assertTenantId(tenantId);
    assertAuditViewer(tenantId, viewer, AUDIT_READ_ROLES);
    if (!Number.isInteger(seq) || seq < 1)
      fail("VALIDATION", "seq must be a positive integer");
    return this.store.list(tenantId).find((e) => e.seq === seq) ?? null;
  }

  /** Checkpoint for external anchoring (publish/store the head elsewhere). */
  head(tenantId, { viewer = null } = {}) {
    assertTenantId(tenantId);
    assertAuditViewer(tenantId, viewer, AUDIT_READ_ROLES);
    const h = this.store.head(tenantId);
    return { tenantId, ...h, legalHold: this.store.legalHold(tenantId) };
  }

  count(tenantId, { viewer = null } = {}) {
    assertTenantId(tenantId);
    assertAuditViewer(tenantId, viewer, AUDIT_READ_ROLES);
    return this.store.count(tenantId);
  }

  /**
   * Mandatory-event coverage (steps 66-70): which catalog actions are
   * present in this tenant's retained chain, counted. Presence only —
   * a missing action means no retained record, which is exactly the
   * signal that an emitter is not wired or the record was purged.
   */
  mandatoryCoverage(tenantId, { viewer = null } = {}) {
    assertTenantId(tenantId);
    assertAuditViewer(tenantId, viewer, AUDIT_READ_ROLES);
    const entries = this.store.list(tenantId);
    const counts = new Map();
    for (const e of entries) counts.set(e.action, (counts.get(e.action) ?? 0) + 1);
    const rows = MANDATORY_AUDIT_EVENTS.map((m) => ({
      action: m.action, category: m.category, label: m.label,
      count: counts.get(m.action) ?? 0,
      present: (counts.get(m.action) ?? 0) > 0,
    }));
    return {
      tenantId,
      retainedEntries: entries.length,
      anchor: this.store.head(tenantId).anchor,
      totalMandatory: rows.length,
      presentCount: rows.filter((r) => r.present).length,
      missing: rows.filter((r) => !r.present).map((r) => r.action),
      rows,
      note: {
        bn: "সংরক্ষিত খাতায় উপস্থিতির গণনা; সব মডিউল ঘটনা পাঠায় কিনা তার প্রমাণ নয়।",
        en: "Presence in the retained ledger only; not proof every module emits.",
      },
    };
  }

  /** Verify the retained chain; pass an anchored checkpoint to also catch truncation. */
  verify(tenantId, { expectedHeadHash = null, expectedCount = null, viewer = null } = {}) {
    assertTenantId(tenantId);
    assertAuditViewer(tenantId, viewer, AUDIT_READ_ROLES);
    return verifyChain(this.store.list(tenantId), {
      tenantId, anchor: this.store.head(tenantId).anchor, expectedHeadHash, expectedCount,
      chainKey: this.chainKey,
    });
  }

  // ---- export (kill-switch gated) ----------------------------------------

  export(tenantId, { format = "json", limit = null, viewer = null, ...filters } = {}) {
    assertTenantId(tenantId);
    assertAuditViewer(tenantId, viewer, AUDIT_EXPORT_ROLES, "export");
    this.killSwitch.assertEnabled("export");
    if (!EXPORT_FORMATS.includes(format)) fail("VALIDATION", `format must be one of ${EXPORT_FORMATS.join("|")}`);
    const cap = limit === null ? this.maxExport : limit;
    if (!Number.isInteger(cap) || cap < 1 || cap > this.maxExport)
      fail("VALIDATION", `export limit must be an integer 1-${this.maxExport}`);
    const rows = this.#filter(tenantId, filters);
    const entries = rows.slice(0, cap);
    const head = this.store.head(tenantId);
    const envelope = {
      tenantId, format, exportedAt: new Date(this.now()).toISOString(),
      count: entries.length, totalMatching: rows.length,
      truncated: rows.length > entries.length,
      anchor: head.anchor, headSeq: head.seq, headHash: head.hash,
      // A filtered/partial export is not a verifiable chain segment unless
      // it starts at the anchor/genesis and is untruncated; say which.
      chainVerifiable: !filters || Object.keys(filters).length === 0
        ? rows.length === entries.length
        : false,
    };
    return { ...envelope, content: formatExport(entries, format, envelope) };
  }

  // ---- retention & legal hold --------------------------------------------

  setLegalHold(tenantId, { by, reason, actorRole = null } = {}) {
    // Protective action: never kill-switch gated.
    assertTenantId(tenantId);
    assertAuditActorRole(actorRole, AUDIT_ADMIN_ROLES, "set a legal hold");
    assertActorId(by);
    const cleanReason = assertReason(reason);
    // Steps 66-70: an existing hold is never silently overwritten.
    const existing = this.store.legalHold(tenantId);
    if (existing)
      fail("LEGAL_HOLD_EXISTS",
        `tenant ${tenantId} is already under legal hold by ${existing.by} since ${existing.at}`);
    const hold = { by, reason: cleanReason, at: new Date(this.now()).toISOString() };
    this.store.setLegalHold(tenantId, hold);
    return { tenantId, legalHold: hold };
  }

  releaseLegalHold(tenantId, { by, reason, actorRole = null } = {}) {
    this.killSwitch.assertEnabled("module");
    assertTenantId(tenantId);
    assertAuditActorRole(actorRole, AUDIT_ADMIN_ROLES, "release a legal hold");
    assertActorId(by);
    assertReason(reason);
    const prior = this.store.legalHold(tenantId);
    // Steps 66-70: releasing a hold that does not exist is not success.
    if (!prior) fail("NO_LEGAL_HOLD", `tenant ${tenantId} is not under legal hold`);
    this.store.setLegalHold(tenantId, null);
    return { tenantId, released: prior };
  }

  /**
   * Purge the contiguous oldest prefix recorded before the retention
   * horizon. Stops at the first entry inside the horizon (never punches a
   * hole in the chain), anchors at the last purged hash, and is blocked
   * absolutely by a legal hold. `dryRun` reports without deleting.
   */
  applyRetention(tenantId, { by, reason, actorRole = null, retentionDays = this.retentionDays, dryRun = false } = {}) {
    this.killSwitch.assertEnabled("module");
    assertTenantId(tenantId);
    assertAuditActorRole(actorRole, AUDIT_ADMIN_ROLES, "run retention purge");
    assertActorId(by);
    if (!reason) fail("REASON_REQUIRED", "retention purge requires a reason");
    if (!Number.isFinite(retentionDays) || retentionDays < this.minRetentionDays)
      fail("VALIDATION", `retentionDays must be at least ${this.minRetentionDays} (floor; raise minRetentionDays to change policy)`);
    reason = assertReason(reason);
    const hold = this.store.legalHold(tenantId);
    if (hold) fail("LEGAL_HOLD", `tenant ${tenantId} is under legal hold by ${hold.by} since ${hold.at}; purge blocked`);
    const cutoffMs = this.now() - retentionDays * DAY;
    const entries = this.store.list(tenantId);
    let throughSeq = this.store.head(tenantId).anchor?.throughSeq ?? 0;
    for (const e of entries) {
      if (Date.parse(e.recordedAt) >= cutoffMs) break;
      throughSeq = e.seq;
    }
    const eligible = entries.filter((e) => e.seq <= throughSeq).length;
    const result = {
      tenantId, cutoff: new Date(cutoffMs).toISOString(), retentionDays,
      eligible, dryRun, purged: 0, anchor: this.store.head(tenantId).anchor,
    };
    if (dryRun || eligible === 0) return result;
    const { purged, anchor } = this.store.purgePrefix(tenantId, throughSeq, {
      purgedAt: new Date(this.now()).toISOString(), purgedBy: by, reason, retentionDays,
    });
    return { ...result, purged, anchor };
  }
}

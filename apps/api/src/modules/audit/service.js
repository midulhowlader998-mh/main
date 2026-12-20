import { fail } from "./errors.js";
import { CHAIN_VERSION, KEYED_CHAIN_VERSION, entryHash, ipFingerprint } from "./hash.js";
import { secretWeakness } from "../../shared/secret-policy.js";
import { KillSwitch } from "./kill-switch.js";
import { redact } from "./redaction.js";
import { AuditStore } from "./store.js";
import { assertTenantId, validateAppend, ACTOR_TYPES, OUTCOMES } from "./validation.js";
import { verifyChain } from "./verify.js";
import { formatExport, EXPORT_FORMATS } from "./export.js";

const DAY = 86_400_000;
const QUERY_FILTERS = ["actorId", "actorType", "action", "actionPrefix", "resourceType", "resourceId", "outcome", "from", "to"];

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
  } = {}) {
    if (!(retentionDays >= minRetentionDays)) fail("VALIDATION", "retentionDays must be at least minRetentionDays");
    // SEC-23/34: a configured chain key must be strong; a weak one is
    // worse than none because it looks like protection.
    if (chainKey !== null && secretWeakness(chainKey)) {
      fail("VALIDATION", `chainKey is weak (${secretWeakness(chainKey)}); use at least 32 random characters held outside the database`);
    }
    if (ipHashKey !== null && secretWeakness(ipHashKey)) {
      fail("VALIDATION", `ipHashKey is weak (${secretWeakness(ipHashKey)}); use at least 32 random characters`);
    }
    Object.assign(this, { store, killSwitch, now, retentionDays, minRetentionDays, maxBackfillDays, maxExport, ipHashKey, chainKey });
    this.lastRecordedMs = new Map(); // per tenant, keeps recordedAt monotonic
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
        const same = ["actorId", "actorType", "action", "resourceType", "resourceId", "outcome", "occurredAt"]
          .every((f) => prior[f] === body[f])
          && JSON.stringify(prior.metadata) === JSON.stringify(body.metadata)
          && JSON.stringify(prior.changes) === JSON.stringify(body.changes);
        if (!same) fail("IDEMPOTENCY_CONFLICT", `idempotencyKey ${v.idempotencyKey} was already used with a different payload`);
        return { status: "duplicate", entry: prior };
      }
    }

    const head = this.store.head(v.tenantId);
    // recordedAt never goes backwards within a tenant, even if the clock
    // does — retention's prefix purge relies on recorded order = seq order.
    const recordedMs = Math.max(nowMs, this.lastRecordedMs.get(v.tenantId) ?? 0);
    this.lastRecordedMs.set(v.tenantId, recordedMs);
    const entry = {
      ...body,
      id: `${v.tenantId}/${head.seq + 1}`,
      seq: head.seq + 1,
      recordedAt: new Date(recordedMs).toISOString(),
      prevHash: head.hash,
    };
    entry.hash = entryHash(entry, this.chainKey);
    return { status: "appended", entry: this.store.append(entry), redactions };
  }

  // ---- reads (never kill-switch gated) -----------------------------------

  #filter(tenantId, filters = {}) {
    assertTenantId(tenantId);
    for (const k of Object.keys(filters))
      if (!QUERY_FILTERS.includes(k)) fail("VALIDATION", `unknown query filter: ${k}`);
    if (filters.actorType && !ACTOR_TYPES.includes(filters.actorType)) fail("VALIDATION", `actorType must be one of ${ACTOR_TYPES.join("|")}`);
    if (filters.outcome && !OUTCOMES.includes(filters.outcome)) fail("VALIDATION", `outcome must be one of ${OUTCOMES.join("|")}`);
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
  query(tenantId, { limit = 100, cursor = null, order = "asc", ...filters } = {}) {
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

  get(tenantId, seq) {
    assertTenantId(tenantId);
    return this.store.list(tenantId).find((e) => e.seq === seq) ?? null;
  }

  /** Checkpoint for external anchoring (publish/store the head elsewhere). */
  head(tenantId) {
    assertTenantId(tenantId);
    const h = this.store.head(tenantId);
    return { tenantId, ...h, legalHold: this.store.legalHold(tenantId) };
  }

  count(tenantId) { assertTenantId(tenantId); return this.store.count(tenantId); }

  /** Verify the retained chain; pass an anchored checkpoint to also catch truncation. */
  verify(tenantId, { expectedHeadHash = null, expectedCount = null } = {}) {
    assertTenantId(tenantId);
    return verifyChain(this.store.list(tenantId), {
      tenantId, anchor: this.store.head(tenantId).anchor, expectedHeadHash, expectedCount,
      chainKey: this.chainKey,
    });
  }

  // ---- export (kill-switch gated) ----------------------------------------

  export(tenantId, { format = "json", limit = null, ...filters } = {}) {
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

  setLegalHold(tenantId, { by, reason } = {}) {
    // Protective action: never kill-switch gated.
    assertTenantId(tenantId);
    if (!by) fail("ACTOR_REQUIRED", "legal hold requires an actor (by)");
    if (!reason) fail("REASON_REQUIRED", "legal hold requires a reason");
    const hold = { by, reason, at: new Date(this.now()).toISOString() };
    this.store.setLegalHold(tenantId, hold);
    return { tenantId, legalHold: hold };
  }

  releaseLegalHold(tenantId, { by, reason } = {}) {
    this.killSwitch.assertEnabled("module");
    assertTenantId(tenantId);
    if (!by) fail("ACTOR_REQUIRED", "releasing a legal hold requires an actor (by)");
    if (!reason) fail("REASON_REQUIRED", "releasing a legal hold requires a reason");
    const prior = this.store.legalHold(tenantId);
    this.store.setLegalHold(tenantId, null);
    return { tenantId, released: prior };
  }

  /**
   * Purge the contiguous oldest prefix recorded before the retention
   * horizon. Stops at the first entry inside the horizon (never punches a
   * hole in the chain), anchors at the last purged hash, and is blocked
   * absolutely by a legal hold. `dryRun` reports without deleting.
   */
  applyRetention(tenantId, { by, reason, retentionDays = this.retentionDays, dryRun = false } = {}) {
    this.killSwitch.assertEnabled("module");
    assertTenantId(tenantId);
    if (!by) fail("ACTOR_REQUIRED", "retention purge requires an actor (by)");
    if (!reason) fail("REASON_REQUIRED", "retention purge requires a reason");
    if (!Number.isFinite(retentionDays) || retentionDays < this.minRetentionDays)
      fail("VALIDATION", `retentionDays must be at least ${this.minRetentionDays} (floor; raise minRetentionDays to change policy)`);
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

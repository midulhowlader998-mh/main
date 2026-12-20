import { fail } from "./errors.js";
import { KillSwitch } from "./kill-switch.js";
import { AnalyticsStore } from "./store.js";
import { validateEvent, validateTenantId, validateRange, validateEventName, LIMITS } from "./validation.js";
import { assertPseudonymousId } from "./privacy.js";
import * as agg from "./aggregate.js";
import { exportEvents as buildExport } from "./export.js";

const DAY = 86_400_000;

/**
 * Product-analytics facade. Every public method is tenant-scoped: tenantId is
 * required and validated on each call, and the store has no cross-tenant read
 * path, so one tenant's events can never enter another tenant's numbers or
 * export. Auth (who may ingest/read for a tenant) is the parent app's job —
 * this module enforces shape, privacy, isolation and honest arithmetic.
 */
export class AnalyticsService {
  constructor({
    now = () => Date.now(),
    killSwitch = new KillSwitch(),
    store = new AnalyticsStore(),
    maxAgeMs = 90 * DAY,          // accepted backfill window for occurredAt
    futureSkewMs = 5 * 60_000,    // tolerated client clock skew
    retentionDays = 395,          // purgeExpired() horizon (~13 months)
  } = {}) {
    this.now = now;
    this.killSwitch = killSwitch;
    this.store = store;
    this.maxAgeMs = maxAgeMs;
    this.futureSkewMs = futureSkewMs;
    this.retentionDays = retentionDays;
  }

  // ---- ingestion -------------------------------------------------------

  /**
   * Ingest one event. Returns { status: "stored"|"duplicate"|"dropped_opt_out", event? }.
   * Opted-out identities are dropped and reported as such — never stored,
   * never reported as stored. Invalid/PII events throw.
   */
  ingest(input) {
    this.killSwitch.assertEnabled("ingestion");
    const draft = validateEvent(input, { nowMs: this.now(), maxAgeMs: this.maxAgeMs, futureSkewMs: this.futureSkewMs });
    if (this.store.isOptedOut(draft.tenantId, draft.identity)
        || (draft.subjectId && this.store.isOptedOut(draft.tenantId, draft.subjectId))
        || (draft.anonymousId && this.store.isOptedOut(draft.tenantId, draft.anonymousId)))
      return { status: "dropped_opt_out", event: null };
    return this.store.insert(draft, this.now());
  }

  /**
   * Batch ingest with honest per-item outcomes: counts always sum to the
   * batch size. A disabled kill-switch rejects the whole batch up front
   * instead of fabricating per-item results.
   */
  ingestBatch(inputs) {
    this.killSwitch.assertEnabled("ingestion");
    if (!Array.isArray(inputs) || inputs.length === 0 || inputs.length > LIMITS.maxBatch)
      fail("INVALID_EVENT", `batch must be an array of 1-${LIMITS.maxBatch} events`);
    const results = inputs.map((input, index) => {
      try {
        const r = this.ingest(input);
        return { index, status: r.status, eventId: r.event?.id ?? null };
      } catch (err) {
        return { index, status: "rejected", code: err.code ?? "ERROR", message: err.message };
      }
    });
    const count = (s) => results.filter((r) => r.status === s).length;
    return {
      accepted: count("stored"), duplicates: count("duplicate"),
      droppedOptOut: count("dropped_opt_out"), rejected: count("rejected"),
      results,
    };
  }

  // ---- aggregation (real events only) ----------------------------------

  #events(tenantId, { from, to, name } = {}) {
    validateTenantId(tenantId);
    if (name !== undefined && name !== null) validateEventName(name);
    const { fromMs, toMs } = validateRange({ from, to }, { nowMs: this.now() });
    return { events: this.store.list(tenantId, { fromMs, toMs, name: name ?? null }), fromMs, toMs };
  }

  summary(tenantId, range = {}) {
    this.killSwitch.assertEnabled("aggregation");
    const { events } = this.#events(tenantId, range);
    return { tenantId, ...agg.summarize(events) };
  }

  timeseries(tenantId, { bucket = "day", name = null, from, to } = {}) {
    this.killSwitch.assertEnabled("aggregation");
    const { events, fromMs, toMs } = this.#events(tenantId, { from, to, name });
    if (events.length === 0 && (fromMs === null || toMs === null))
      return { tenantId, bucket, name, rows: [] }; // no data, no invented range
    const start = fromMs ?? events[0].occurredAtMs;
    const end = toMs ?? events[events.length - 1].occurredAtMs + 1;
    return { tenantId, bucket, name, rows: agg.timeseries(events, { bucket, fromMs: start, toMs: end }) };
  }

  funnel(tenantId, { steps, windowMs = null, from, to } = {}) {
    this.killSwitch.assertEnabled("aggregation");
    const { events } = this.#events(tenantId, { from, to });
    return { tenantId, windowMs, ...agg.funnel(events, { steps, windowMs }) };
  }

  retention(tenantId, { period = "week", periods = 8, cohortEvent = null, returnEvent = null, from, to } = {}) {
    this.killSwitch.assertEnabled("aggregation");
    validateTenantId(tenantId);
    const { fromMs, toMs } = validateRange({ from, to }, { nowMs: this.now() });
    const end = toMs ?? this.now();
    // Full history up to `end`: cohort = first-ever event, so pre-range
    // history must be visible or old subjects would look like new cohorts.
    const events = this.store.list(tenantId, { toMs: end });
    return { tenantId, period, cohorts: agg.retention(events,
      { period, periods, cohortEvent, returnEvent, fromMs, toMs: end }) };
  }

  breakdown(tenantId, { property, name = null, limit = 50, from, to } = {}) {
    this.killSwitch.assertEnabled("aggregation");
    const { events } = this.#events(tenantId, { from, to, name });
    return { tenantId, name, ...agg.breakdown(events, { property, limit }) };
  }

  // ---- export ----------------------------------------------------------

  exportEvents(tenantId, { format = "json", limit, name = null, from, to } = {}) {
    this.killSwitch.assertEnabled("export");
    const { events } = this.#events(tenantId, { from, to, name });
    return { tenantId, ...buildExport(events, { format, ...(limit === undefined ? {} : { limit }) }) };
  }

  // ---- privacy operations (never gated by the kill-switch) -------------

  optOut(tenantId, identity) {
    validateTenantId(tenantId); assertPseudonymousId(identity, "identity");
    this.store.setOptOut(tenantId, identity, true);
    return { tenantId, identity, optedOut: true };
  }
  optIn(tenantId, identity) {
    validateTenantId(tenantId); assertPseudonymousId(identity, "identity");
    this.store.setOptOut(tenantId, identity, false);
    return { tenantId, identity, optedOut: false };
  }
  isOptedOut(tenantId, identity) {
    validateTenantId(tenantId);
    return this.store.isOptedOut(tenantId, identity);
  }

  /** Erase one identity's events in one tenant (right-to-erasure). */
  eraseSubject(tenantId, identity, { alsoOptOut = false } = {}) {
    validateTenantId(tenantId); assertPseudonymousId(identity, "identity");
    const deleted = this.store.eraseIdentity(tenantId, identity);
    if (alsoOptOut) this.store.setOptOut(tenantId, identity, true);
    return { tenantId, identity, deleted, optedOut: this.store.isOptedOut(tenantId, identity) };
  }

  /** Drop events older than the retention horizon for one tenant. */
  purgeExpired(tenantId, { retentionDays = this.retentionDays } = {}) {
    validateTenantId(tenantId);
    if (!Number.isFinite(retentionDays) || retentionDays <= 0)
      fail("INVALID_QUERY", "retentionDays must be positive");
    const cutoffMs = this.now() - retentionDays * DAY;
    const deleted = this.store.purgeOlderThan(tenantId, cutoffMs);
    return { tenantId, cutoff: new Date(cutoffMs).toISOString(), deleted };
  }

  count(tenantId) { validateTenantId(tenantId); return this.store.count(tenantId); }
}

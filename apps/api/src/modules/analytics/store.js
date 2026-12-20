import { fail } from "./errors.js";

/**
 * In-memory reference store, tenant-isolated by construction: every method
 * takes tenantId and only ever touches that tenant's bucket. There is no
 * cross-tenant read path in this module at all — a caller literally cannot
 * ask for "all tenants" (the SQL migration mirrors this with RLS).
 * Swap the Maps for the migration tables in production, keeping the same
 * tenant predicate on every query.
 */
export class AnalyticsStore {
  constructor({ maxEventsPerTenant = 1_000_000, idgen } = {}) {
    this.maxEventsPerTenant = maxEventsPerTenant;
    this.tenants = new Map(); // tenantId -> { events: [], byIdem: Map, optOuts: Set }
    this.seq = 0;
    this.idgen = idgen ?? (() => `evt_${(this.seq + 1).toString(36)}_${Date.now().toString(36)}`);
  }

  #bucket(tenantId, create = false) {
    let b = this.tenants.get(tenantId);
    if (!b && create) {
      b = { events: [], byIdem: new Map(), optOuts: new Set() };
      this.tenants.set(tenantId, b);
    }
    return b ?? null;
  }

  isOptedOut(tenantId, identity) {
    return this.#bucket(tenantId)?.optOuts.has(identity) ?? false;
  }
  setOptOut(tenantId, identity, optedOut) {
    const b = this.#bucket(tenantId, true);
    if (optedOut) b.optOuts.add(identity); else b.optOuts.delete(identity);
    return optedOut;
  }

  static fingerprint(draft) {
    const sort = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a < b ? -1 : 1));
    return JSON.stringify([draft.name, draft.subjectId, draft.anonymousId, draft.sessionId,
      draft.occurredAtMs, sort(draft.properties), sort(draft.context)]);
  }

  /**
   * Insert a validated draft. Returns { status: "stored"|"duplicate", event }.
   * Idempotency scope is tenant+principal+operation (SEC-17, Wave 15);
   * the principal is the event identity (subjectId ?? anonymousId,
   * pseudonymous). Same scope + key + payload = duplicate (safe
   * retry); same scope + key + different payload = conflict, never a
   * silent overwrite. A different identity reusing the key is a
   * separate event — it can neither replay nor conflict-oracle (and
   * silently lose) another subject's event.
   */
  insert(draft, receivedAtMs) {
    const b = this.#bucket(draft.tenantId, true);
    // JSON-encoded scope: no component can forge another scope with
    // separator characters. (Bucket already isolates the tenant;
    // tenantId stays in the key so the scope is self-describing and
    // matches the SQL unique in migration 0003.)
    const scope = draft.idempotencyKey
      ? JSON.stringify([draft.tenantId, `identity:${draft.identity}`,
          "analytics.ingest", draft.idempotencyKey])
      : null;
    if (scope) {
      const prior = b.byIdem.get(scope);
      if (prior) {
        if (prior.fingerprint !== AnalyticsStore.fingerprint(draft))
          fail("IDEMPOTENCY_CONFLICT", "idempotencyKey already used for a different event by this identity in this tenant");
        return { status: "duplicate", event: prior.event };
      }
    }
    if (b.events.length >= this.maxEventsPerTenant)
      fail("TENANT_CAPACITY", `tenant event capacity reached (${this.maxEventsPerTenant}); refusing rather than silently dropping history`);
    const event = Object.freeze({
      id: this.idgen(),
      seq: ++this.seq,
      tenantId: draft.tenantId,
      name: draft.name,
      subjectId: draft.subjectId,
      anonymousId: draft.anonymousId,
      identity: draft.identity,
      sessionId: draft.sessionId,
      occurredAt: new Date(draft.occurredAtMs).toISOString(),
      occurredAtMs: draft.occurredAtMs,
      receivedAt: new Date(receivedAtMs).toISOString(),
      properties: Object.freeze({ ...draft.properties }),
      context: Object.freeze({ ...draft.context }),
      idempotencyKey: draft.idempotencyKey,
    });
    b.events.push(event);
    if (scope)
      b.byIdem.set(scope, { fingerprint: AnalyticsStore.fingerprint(draft), event });
    return { status: "stored", event };
  }

  /** This tenant's events only, optionally filtered, in (occurredAt, seq) order. */
  list(tenantId, { fromMs = null, toMs = null, name = null } = {}) {
    const b = this.#bucket(tenantId);
    if (!b) return [];
    return b.events
      .filter((e) => (fromMs === null || e.occurredAtMs >= fromMs)
        && (toMs === null || e.occurredAtMs < toMs)
        && (name === null || e.name === name))
      .sort((a, z) => a.occurredAtMs - z.occurredAtMs || a.seq - z.seq);
  }

  count(tenantId) { return this.#bucket(tenantId)?.events.length ?? 0; }

  /** Delete every event for one identity in one tenant. Returns deleted count. */
  eraseIdentity(tenantId, identity) {
    const b = this.#bucket(tenantId);
    if (!b) return 0;
    const before = b.events.length;
    b.events = b.events.filter((e) => e.identity !== identity
      && e.subjectId !== identity && e.anonymousId !== identity);
    const alive = new Set(b.events); for (const [k, v] of b.byIdem) if (!alive.has(v.event)) b.byIdem.delete(k);
    return before - b.events.length;
  }

  /** Retention purge for one tenant: drop events older than cutoffMs. */
  purgeOlderThan(tenantId, cutoffMs) {
    const b = this.#bucket(tenantId);
    if (!b) return 0;
    const before = b.events.length;
    b.events = b.events.filter((e) => e.occurredAtMs >= cutoffMs);
    const alive = new Set(b.events); for (const [k, v] of b.byIdem) if (!alive.has(v.event)) b.byIdem.delete(k);
    return before - b.events.length;
  }
}

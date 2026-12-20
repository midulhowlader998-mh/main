/**
 * Wave 18 Dev3 — write-through persistence for snapshot-hydrated
 * modules (money/content batch; other batches reuse this engine).
 *
 * The snapshot modules' services are synchronous over in-memory Maps
 * and their postgres-store adapters already know how to persist each
 * record. This engine closes the gap without rewriting every service
 * async:
 *
 *  - Mutating methods (an explicit allowlist per module) become
 *    async through a Proxy. Reads stay synchronous, so existing
 *    route handlers that compose reads keep working; handlers that
 *    compose a mutation must await it (the route `wrap` helpers
 *    already await the handler result).
 *  - Mutations are serialized per service (a promise-chain mutex),
 *    so diffs and rollbacks never interleave.
 *  - Before a mutation runs, the tracked collections are captured
 *    (deep clone). After it returns — or throws, because several
 *    services deliberately record a failed attempt (provider_error
 *    payments, quarantined collections) before throwing — the diff
 *    is persisted through the module's postgres-store write methods.
 *    The caller only sees success after PostgreSQL accepted the
 *    writes; there is no fire-and-forget queue to lose on restart.
 *  - If persistence fails, in-memory state is rolled back to the
 *    pre-mutation capture and a PersistenceWriteError (503) is
 *    thrown instead of the domain result. Honest limit: a mutation
 *    touching several records issues several statements (the
 *    adapters expose per-record writes, not one transaction), so a
 *    mid-sequence failure can leave earlier rows in PostgreSQL that
 *    the rolled-back memory no longer shows until restart. Writes
 *    are ordered parents-before-children and are upserts /
 *    idempotent inserts, so a caller retry converges instead of
 *    double-applying; external side effects already performed by
 *    the service (a provider charge) cannot be rolled back at all
 *    and are reconciled through the module's own idempotency keys.
 *  - A change with no persistence handler (e.g. a deleted record in
 *    a module whose adapter has no delete) is a hard error, never
 *    silently dropped: the mutation is rolled back and reported.
 *
 * Collection specs (see money-content-write-through.js):
 *   { name, kind: "map"|"array"|"value",
 *     get(service), set(service, value),       // default service[name]
 *     key(record, mapKey),                     // array identity
 *     clone(record, mapKey, service),          // default structuredClone
 *     restore(service, before),                // custom rollback
 *     added(record, ctx), changed(record, before, ctx),
 *     deleted(record, ctx),                    // persistence handlers
 *     persistDiff(diff, ctx),                  // full custom dispatch
 *     derived: true }                          // capture/rollback only;
 *                                              // rebuilt from rows on
 *                                              // hydrate, never written
 * ctx = { service, module, method, before, args, result } where
 * `before` is the whole pre-mutation capture (Map name -> captured
 * value), so a handler can look up e.g. the idempotency claim for a
 * new record; `args`/`result` are the mutation's own (result is
 * undefined when the domain method threw). Handlers may set extra
 * ctx fields to coordinate later collections in the same mutation.
 *
 * Array collections are keyed by spec.key(record) (default id).
 * Append-only arrays whose records carry no unique id (audit logs)
 * set `appendOnly: true`: duplicate keys are disambiguated by
 * occurrence, so two identical entries diff as two additions.
 *
 * proxy.__writeThrough.wrap(otherService) wraps a second service
 * instance that shares the same store (chat's per-request directory
 * snapshot) with the same config AND the same mutation queue, so
 * diffs/rollbacks from both instances can never interleave.
 */

import { isDeepStrictEqual } from "node:util";

export class PersistenceWriteError extends Error {
  constructor(module, method, cause) {
    super(
      `persistence write-through failed for ${module}.${method}: ` +
      `${cause?.message ?? cause}. The mutation was rolled back in ` +
      `memory and must be retried; it was NOT reported as saved.`);
    this.name = "PersistenceWriteError";
    this.code = "PERSISTENCE_FAILED";
    this.messageBn = "তথ্য সংরক্ষণ করা যায়নি; আবার চেষ্টা করুন";
    this.status = 503;
    this.module = module;
    this.method = method;
    this.cause = cause;
  }
}

// Deep equality that sees inside Map/Set (JSON.stringify maps
// both to "{}" and would silently skip real changes).
const eq = isDeepStrictEqual;
const clone = (v) => structuredClone(v);

function captureCollection(spec, service) {
  const raw = spec.get ? spec.get(service) : service[spec.name];
  if (spec.kind === "value") {
    return spec.clone ? spec.clone(raw, null, service) : clone(raw);
  }
  const out = new Map();
  const entries = spec.kind === "map" ? raw.entries()
    : raw.map((r) => [spec.key ? spec.key(r) : r.id, r]);
  const seen = new Map();
  for (const [k, record] of entries) {
    let key = k;
    if (spec.appendOnly && out.has(key)) {
      const n = (seen.get(k) ?? 1) + 1;
      seen.set(k, n);
      key = `${k}#${n}`;
    }
    out.set(key, spec.clone ? spec.clone(record, k, service) : clone(record));
  }
  return out;
}

function currentCollection(spec, service) {
  const raw = spec.get ? spec.get(service) : service[spec.name];
  if (spec.kind === "value") {
    return spec.clone ? spec.clone(raw, null, service) : clone(raw);
  }
  const out = new Map();
  const entries = spec.kind === "map" ? raw.entries()
    : raw.map((r) => [spec.key ? spec.key(r) : r.id, r]);
  const seen = new Map();
  for (const [k, record] of entries) {
    let key = k;
    if (spec.appendOnly && out.has(key)) {
      const n = (seen.get(k) ?? 1) + 1;
      seen.set(k, n);
      key = `${k}#${n}`;
    }
    out.set(key, spec.clone ? spec.clone(record, k, service) : clone(record));
  }
  return out;
}

function diffCollection(spec, before, after) {
  if (spec.kind === "value") {
    return eq(before, after)
      ? { added: [], changed: [], deleted: [] }
      : { added: [], changed: [{ record: after, before }], deleted: [] };
  }
  const added = [], changed = [], deleted = [];
  for (const [k, record] of after) {
    if (!before.has(k)) added.push({ key: k, record });
    else if (!eq(before.get(k), record)) {
      changed.push({ key: k, record, before: before.get(k) });
    }
  }
  for (const [k, record] of before) {
    if (!after.has(k)) deleted.push({ key: k, record });
  }
  return { added, changed, deleted };
}

function restoreCollection(spec, service, before) {
  if (spec.restore) return spec.restore(service, before);
  const set = spec.set ?? ((s, v) => { s[spec.name] = v; });
  if (spec.kind === "value") return set(service, clone(before));
  if (spec.kind === "map") return set(service, new Map(clone([...before])));
  return set(service, clone([...before.values()]));
}

async function persistCollection(spec, diff, ctx) {
  if (spec.derived) return;
  if (spec.persistDiff) return spec.persistDiff(diff, ctx);
  for (const { record } of diff.added) {
    if (!spec.added) {
      throw new Error(
        `${ctx.module}.${spec.name}: new record has no persistence handler`);
    }
    await spec.added(record, ctx);
  }
  for (const { record, before } of diff.changed) {
    if (!spec.changed) {
      throw new Error(
        `${ctx.module}.${spec.name}: changed record has no persistence handler`);
    }
    await spec.changed(record, before, ctx);
  }
  for (const { record } of diff.deleted) {
    if (!spec.deleted) {
      throw new Error(
        `${ctx.module}.${spec.name}: deleted record has no persistence handler`);
    }
    await spec.deleted(record, ctx);
  }
}

/**
 * Wrap `service` so every method in `mutating` persists its diff
 * through `collections` before resolving. Returns a Proxy; the raw
 * service stays reachable as proxy.__writeThrough.raw for host
 * wiring/tests, and proxy.__writeThrough.flush() resolves when all
 * queued mutations have settled (graceful shutdown).
 */
export function attachWriteThrough(service, { module, mutating, collections,
  captureState = null, restoreState = null, sharedQueue = null }) {
  if (!service || typeof service !== "object") {
    throw new TypeError("attachWriteThrough needs a service object");
  }
  const mutatingSet = new Set(mutating);
  for (const name of mutatingSet) {
    if (typeof service[name] !== "function") {
      throw new TypeError(
        `write-through ${module}: mutating method ${name} does not exist`);
    }
  }
  // Shared-queue box: wrap()ed sibling instances serialize together.
  const box = sharedQueue ?? { queue: Promise.resolve() };

  async function runMutation(method, args, invoke = null) {
    const state = captureState ? captureState(service) : null;
    const before = new Map(
      collections.map((spec) => [spec.name, captureCollection(spec, service)]));
    let result, domainError;
    try {
      result = await (invoke ? invoke() : service[method](...args));
    } catch (err) {
      domainError = err;
    }
    const ctx = { service, module, method, before, args, result };
    try {
      for (const spec of collections) {
        const diff = diffCollection(
          spec, before.get(spec.name), currentCollection(spec, service));
        if (diff.added.length || diff.changed.length || diff.deleted.length) {
          await persistCollection(spec, diff, ctx);
        }
      }
    } catch (err) {
      // Roll back every tracked collection (reverse order) so the
      // process never serves state PostgreSQL refused.
      if (restoreState) {
        try { restoreState(service, state); } catch { /* see below */ }
      } else {
        for (const spec of [...collections].reverse()) {
          try { restoreCollection(spec, service, before.get(spec.name)); }
          catch { /* best effort; the persistence error is the report */ }
        }
      }
      const wrapped = new PersistenceWriteError(module, method, err);
      if (domainError) wrapped.domainError = domainError;
      throw wrapped;
    }
    if (domainError) throw domainError;
    return result;
  }

  const proxy = new Proxy(service, {
    get(target, prop, receiver) {
      if (prop === "__writeThrough") {
        return {
          module,
          raw: service,
          mutating: [...mutatingSet],
          flush: () => box.queue,
          wrap: (other) => attachWriteThrough(other, {
            module, mutating, collections, captureState, restoreState,
            sharedQueue: box,
          }),
        };
      }
      const value = Reflect.get(target, prop, target);
      // Hosts toggle some modules via service.killSwitch.set(...)
      // directly (no service method); route that through the same
      // serialized write-through so the flag change is durable.
      if (prop === "killSwitch" && value && typeof value.set === "function" &&
          collections.some((c) => c.name === "killSwitch")) {
        return new Proxy(value, {
          get(ks, ksProp) {
            if (ksProp === "set") {
              return (...args) => {
                const run = box.queue.then(
                  () => runMutation("killSwitch.set", args, () => ks.set(...args)));
                box.queue = run.catch(() => {});
                return run;
              };
            }
            const v = Reflect.get(ks, ksProp, ks);
            return typeof v === "function" ? v.bind(ks) : v;
          },
          set(ks, ksProp, v) { return Reflect.set(ks, ksProp, v, ks); },
        });
      }
      if (typeof value !== "function") return value;
      if (mutatingSet.has(prop)) {
        return (...args) => {
          const run = box.queue.then(() => runMutation(prop, args));
          // The queue itself never rejects; callers see the rejection.
          box.queue = run.catch(() => {});
          return run;
        };
      }
      return value.bind(target);
    },
    set(target, prop, value) {
      return Reflect.set(target, prop, value, target);
    },
  });
  return proxy;
}

/** An update that matched no row means memory and DB diverged. */
export async function mustUpdate(promise, what) {
  const ok = await promise;
  if (ok === false) {
    throw new Error(`${what}: update matched no PostgreSQL row (state diverged)`);
  }
  return ok;
}

/**
 * Kill-switch collection: captures flags+history, persists each
 * newly appended history record through `persistRecord(record)`,
 * rolls flags/history back on failure.
 */
export function killSwitchCollection(persistRecord, { get } = {}) {
  const ks = get ?? ((s) => s.killSwitch);
  return {
    name: "killSwitch",
    kind: "value",
    get: (s) => ks(s).snapshot(),
    clone: (v) => clone(v),
    restore: (s, before) => {
      ks(s).flags = { ...before.flags };
      ks(s).history = clone(before.history);
    },
    changed: async (after, before) => {
      const appended = after.history.slice(before.history.length);
      if (!appended.length) {
        throw new Error("kill-switch flags changed without a history record");
      }
      for (const record of appended) await persistRecord(record);
    },
  };
}

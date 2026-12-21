import { fail } from "./errors.js";
import { genesisHash } from "./hash.js";

/**
 * In-memory reference store. Append-only by construction:
 *  - entries live in a private field; there is no update/delete-single API
 *    at all, and every read returns a deep-frozen clone, so callers cannot
 *    mutate stored history through a returned object;
 *  - `append` enforces chain continuity (seq = head+1, prevHash = head
 *    hash), so a forked or out-of-order write is rejected, not stored;
 *  - the only removal path is `purgePrefix`, used by retention: it drops a
 *    contiguous oldest prefix and records an anchor (last purged seq/hash)
 *    so verification of what remains still starts from a known link;
 *  - per-tenant buckets with no cross-tenant read path.
 * Production swaps this for the PostgreSQL schema in migrations/, which
 * enforces the same rules with constraints, RLS and a no-update/delete
 * trigger.
 */
const deepFreeze = (v) => {
  if (v && typeof v === "object") { Object.values(v).forEach(deepFreeze); Object.freeze(v); }
  return v;
};
export const frozenClone = (v) => deepFreeze(structuredClone(v));

/**
 * Shape check for loaded/restored entries (steps 66-70): tenant match,
 * strictly increasing seq, hash-shaped links. Hashes themselves are
 * NOT trusted here — verify() after loading is still the proof — but
 * a foreign tenant's entry or a duplicate seq is refused at the door
 * instead of being served by query() until someone verifies.
 */
export function assertLoadableEntries(tenantId, entries, anchor = null) {
  if (!Array.isArray(entries)) fail("VALIDATION", "entries must be an array");
  let prevSeq = anchor?.throughSeq ?? 0;
  for (const e of entries) {
    if (!e || typeof e !== "object" || Array.isArray(e))
      fail("VALIDATION", "loaded entry must be an object");
    if (e.tenantId !== tenantId)
      fail("TENANT_MISMATCH", `loaded entry tenant ${e.tenantId} != ${tenantId}`);
    if (!Number.isInteger(e.seq) || e.seq <= prevSeq)
      fail("VALIDATION", `loaded entries must have strictly increasing seq (found ${e.seq} after ${prevSeq})`);
    if (typeof e.hash !== "string" || !/^[0-9a-f]{64}$/.test(e.hash) ||
        typeof e.prevHash !== "string" || !/^[0-9a-f]{64}$/.test(e.prevHash))
      fail("VALIDATION", `loaded entry seq ${e.seq} has malformed hash links`);
    prevSeq = e.seq;
  }
  if (anchor !== null && anchor !== undefined) {
    if (!Number.isInteger(anchor.throughSeq) || anchor.throughSeq < 1 ||
        typeof anchor.throughHash !== "string" ||
        !/^[0-9a-f]{64}$/.test(anchor.throughHash))
      fail("VALIDATION", "anchor must carry throughSeq and a sha256 throughHash");
  }
}

export class AuditStore {
  #tenants = new Map(); // tenantId -> { entries: [], anchor, idempotency: Map, legalHold }

  #bucket(tenantId, create = false) {
    let b = this.#tenants.get(tenantId);
    if (!b && create) {
      b = { entries: [], anchor: null, idempotency: new Map(), legalHold: null };
      this.#tenants.set(tenantId, b);
    }
    return b ?? null;
  }

  head(tenantId) {
    const b = this.#bucket(tenantId);
    const last = b?.entries.at(-1);
    if (last) return { seq: last.seq, hash: last.hash, count: b.entries.length, anchor: b.anchor ? { ...b.anchor } : null };
    return {
      seq: b?.anchor?.throughSeq ?? 0,
      hash: b?.anchor?.throughHash ?? genesisHash(tenantId),
      count: 0,
      anchor: b?.anchor ? { ...b.anchor } : null,
    };
  }

  append(entry) {
    const b = this.#bucket(entry.tenantId, true);
    const head = this.head(entry.tenantId);
    if (entry.seq !== head.seq + 1)
      fail("CHAIN_FORK", `seq ${entry.seq} does not follow head seq ${head.seq} for tenant ${entry.tenantId}`);
    if (entry.prevHash !== head.hash)
      fail("CHAIN_FORK", `prevHash does not match head hash for tenant ${entry.tenantId}`);
    const stored = frozenClone(entry);
    b.entries.push(stored);
    if (stored.idempotencyKey) b.idempotency.set(stored.idempotencyKey, stored);
    return frozenClone(stored);
  }

  byIdempotencyKey(tenantId, key) {
    const e = this.#bucket(tenantId)?.idempotency.get(key);
    return e ? frozenClone(e) : null;
  }

  /** All retained entries for one tenant, oldest first, frozen clones. */
  list(tenantId) {
    return (this.#bucket(tenantId)?.entries ?? []).map((e) => frozenClone(e));
  }

  count(tenantId) { return this.#bucket(tenantId)?.entries.length ?? 0; }

  legalHold(tenantId) {
    const h = this.#bucket(tenantId)?.legalHold;
    return h ? { ...h } : null;
  }
  setLegalHold(tenantId, hold) { this.#bucket(tenantId, true).legalHold = hold ? { ...hold } : null; }

  /**
   * Retention only: drop entries with seq <= throughSeq (a contiguous
   * prefix — the service guarantees that) and anchor the chain at the last
   * purged entry. Idempotency records for purged entries go with them.
   */
  purgePrefix(tenantId, throughSeq, anchorMeta) {
    const b = this.#bucket(tenantId);
    if (!b || throughSeq <= (b.anchor?.throughSeq ?? 0)) return { purged: 0, anchor: b?.anchor ?? null };
    const idx = b.entries.findIndex((e) => e.seq > throughSeq);
    const cut = idx === -1 ? b.entries.length : idx;
    const purgedEntries = b.entries.splice(0, cut);
    const last = purgedEntries.at(-1);
    for (const e of purgedEntries) if (e.idempotencyKey) b.idempotency.delete(e.idempotencyKey);
    b.anchor = {
      throughSeq: last.seq, throughHash: last.hash,
      purgedCount: (b.anchor?.purgedCount ?? 0) + purgedEntries.length,
      ...anchorMeta,
    };
    return { purged: purgedEntries.length, anchor: { ...b.anchor } };
  }

  /**
   * Restore path (e.g. loading rows from PostgreSQL / an export into a
   * fresh store): only into an empty tenant, shape-checked by the caller.
   * Hashes are NOT trusted here — run verify() after loading; that is how
   * tampering in the source is caught.
   */
  /** Whole-store snapshot for host write-through diff/rollback. */
  snapshot() {
    const out = {};
    for (const [tenantId, b] of this.#tenants) {
      out[tenantId] = structuredClone({
        entries: b.entries, anchor: b.anchor, legalHold: b.legalHold,
      });
    }
    return out;
  }

  /** Replace all buckets from snapshot() (rollback; idempotency rebuilt). */
  restoreSnapshot(snapshot) {
    this.#tenants = new Map();
    for (const [tenantId, b] of Object.entries(snapshot ?? {})) {
      assertLoadableEntries(tenantId, b.entries ?? [], b.anchor ?? null);
      const bucket = {
        entries: (b.entries ?? []).map((e) => frozenClone(e)),
        anchor: b.anchor ? { ...b.anchor } : null,
        idempotency: new Map(),
        legalHold: b.legalHold ? { ...b.legalHold } : null,
      };
      for (const e of bucket.entries) {
        if (e.idempotencyKey) bucket.idempotency.set(e.idempotencyKey, e);
      }
      this.#tenants.set(tenantId, bucket);
    }
  }

  load(tenantId, entries, anchor = null) {
    const b = this.#bucket(tenantId, true);
    if (b.entries.length || b.anchor) fail("VALIDATION", `tenant ${tenantId} already has audit entries; load requires an empty tenant`);
    assertLoadableEntries(tenantId, entries, anchor);
    b.entries = entries.map((e) => frozenClone(e));
    b.anchor = anchor ? { ...anchor } : null;
    for (const e of b.entries) if (e.idempotencyKey) b.idempotency.set(e.idempotencyKey, e);
    return { loaded: b.entries.length };
  }
}

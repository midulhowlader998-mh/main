import { createHash, randomUUID } from "node:crypto";
import { validateEventInput } from "./events.js";
import { fail } from "./errors.js";

export const GENESIS_HASH = "0".repeat(64);

// Deterministic JSON (sorted keys) so the hash is stable across processes.
export function canonical(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`;
}
export const hashEntry = (entry) => {
  const { hash, ...rest } = entry;
  return createHash("sha256").update(canonical(rest)).digest("hex");
};

/**
 * Append-only, hash-chained event ledger (in-memory reference implementation;
 * swap the array for the reputation_events table keeping seq/prevHash/hash).
 * There is deliberately no update or delete: corrections are new entries
 * (event_reversed / event_rejected / sanction_lifted) that change how an
 * earlier entry counts. Entries are frozen on append.
 */
export class ReputationLedger {
  #entries = [];
  #byId = new Map();
  #byIdempotency = new Map();

  append(input, { disposition = "accepted", flags = [], now } = {}) {
    const event = validateEventInput(input, { now });
    const seen = this.#byIdempotency.get(event.idempotencyKey);
    if (seen) {
      // Same key + same payload = safe retry; same key + other payload = bug or abuse.
      const { id, seq, prevHash, hash, disposition: _d, flags: _f, createdAt: _t, ...stored } = seen;
      const { createdAt: _t2, ...incoming } = event; // server timestamp may differ on retry
      if (canonical(stored) !== canonical(incoming))
        fail("IDEMPOTENCY_CONFLICT", "idempotencyKey already used for a different event");
      return { entry: seen, duplicate: true };
    }
    if (!["accepted", "flagged"].includes(disposition)) fail("INVALID_EVENT", "bad disposition");
    const prev = this.#entries[this.#entries.length - 1];
    const entry = { id: randomUUID(), seq: this.#entries.length + 1,
      prevHash: prev ? prev.hash : GENESIS_HASH, ...event, disposition,
      flags: Object.freeze([...flags]) };
    entry.hash = hashEntry(entry);
    Object.freeze(entry);
    this.#entries.push(entry);
    this.#byId.set(entry.id, entry);
    this.#byIdempotency.set(event.idempotencyKey, entry);
    return { entry, duplicate: false };
  }

  get(id) { return this.#byId.get(id) ?? null; }
  findByIdempotencyKey(k) { return this.#byIdempotency.get(k) ?? null; }
  all() { return [...this.#entries]; }
  forSubject(subjectId) { return this.#entries.filter((e) => e.subjectId === subjectId); }

  // Whole-ledger snapshot in plain entries (postgres-store hydrate seam).
  snapshot() { return this.#entries.map((e) => structuredClone(e)); }
  restoreSnapshot(entries) {
    const check = verifyChain(entries);
    if (!check.ok)
      fail("INVALID_STATE", `refusing to restore a broken hash chain at seq ${check.atSeq}: ${check.reason}`);
    this.#entries = entries.map((e) => Object.freeze(structuredClone(e)));
    this.#byId = new Map(this.#entries.map((e) => [e.id, e]));
    this.#byIdempotency = new Map(this.#entries.map((e) => [e.idempotencyKey, e]));
    return this;
  }
  get size() { return this.#entries.length; }
  headHash() { return this.#entries.at(-1)?.hash ?? GENESIS_HASH; }
}

/** Recompute the whole chain. Detects edits, deletions, insertions, reordering. */
export function verifyChain(entries) {
  let prevHash = GENESIS_HASH;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (e.seq !== i + 1) return { ok: false, atSeq: e.seq, reason: "sequence_gap" };
    if (e.prevHash !== prevHash) return { ok: false, atSeq: e.seq, reason: "prev_hash_mismatch" };
    if (hashEntry(e) !== e.hash) return { ok: false, atSeq: e.seq, reason: "hash_mismatch" };
    prevHash = e.hash;
  }
  return { ok: true, entries: entries.length, headHash: prevHash };
}

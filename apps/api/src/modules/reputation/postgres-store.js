import { ReputationError } from "./errors.js";
import { ReputationService } from "./service.js";
import { canonical } from "./ledger.js";

/**
 * PostgreSQL persistence for Reputation over the packages/db adapter port.
 *
 * Host wiring (coordinator-owned):
 *   import { createPostgresAdapter } from ".../packages/db/src/index.js";
 *   const pg = new PostgresReputationStore(createPostgresAdapter({ env }));
 *   const service = await pg.hydrate({ serviceOptions });
 * Requires migration 0001 applied.
 *
 * Honest scope: ReputationService is synchronous over private
 * in-memory Maps, so this adapter is the durable layer beside it,
 * NOT a drop-in store: hydrate() loads a snapshot at boot through
 * the service's snapshot()/restoreSnapshot() seam (which re-verifies
 * the hash chain and refuses a broken one) and the write methods
 * persist each record in the exact shapes the service produces.
 * Wiring every service mutation through to these writes is
 * host/coordinator work; nothing here claims the live service is
 * already database-backed, and no live PostgreSQL has been
 * exercised by the tests (recording fake pool).
 *
 * Isolation: reputation is portable across surfaces and deliberately
 * NOT tenant-scoped (0001), so this adapter must only run on the
 * service connection, never a user-facing one; privacy settings and
 * aggregate-only public views stay service-enforced. The ledger is
 * append-only in SQL too (0001 trigger): there is no update/delete
 * method here, corrections are new entries. Optional entry fields
 * (rating/referenceId/targetEventId/metadata) are omitted, never
 * null, in loaded entries -- the hash covers the exact shape.
 */

const EVENT_COLS =
  "id, seq, subject_id, actor_id, type, context, rating, reference_id, " +
  "target_event_id, disposition, flags, metadata, idempotency_key, " +
  "prev_hash, hash, created_at";
const DISPUTE_COLS =
  "id, event_id, subject_id, actor_id, opened_by, reason, state, " +
  "appealed_once, history, created_at, updated_at";

function iso(value) {
  if (value instanceof Date) return value.toISOString();
  return new Date(value).toISOString();
}
function isoOpt(value) {
  return value === null || value === undefined ? null : iso(value);
}
function bigint(value, field) {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(n)) {
    throw new Error(`reputation ${field} is not a safe integer: ${String(value)}`);
  }
  return n;
}

function toEntry(r) {
  return {
    id: r.id, seq: bigint(r.seq, "seq"), prevHash: r.prev_hash,
    subjectId: r.subject_id, actorId: r.actor_id, type: r.type,
    context: r.context,
    ...(r.rating !== null && r.rating !== undefined ? { rating: r.rating } : {}),
    ...(r.reference_id ? { referenceId: r.reference_id } : {}),
    ...(r.target_event_id ? { targetEventId: r.target_event_id } : {}),
    idempotencyKey: r.idempotency_key, createdAt: iso(r.created_at),
    ...(r.metadata ? { metadata: structuredClone(r.metadata) } : {}),
    disposition: r.disposition, flags: [...(r.flags ?? [])], hash: r.hash,
  };
}
function toDispute(r) {
  return {
    id: r.id, eventId: r.event_id, subjectId: r.subject_id,
    actorId: r.actor_id, openedBy: r.opened_by, reason: r.reason,
    state: r.state, appealedOnce: r.appealed_once,
    history: structuredClone(r.history ?? []),
  };
}

function mapDbError(err) {
  if (err instanceof ReputationError) return err;
  const cause = err?.cause ?? err;
  if (cause?.code === "23505") {
    const constraint = String(cause.constraint ?? "");
    if (constraint.includes("peer_reference")) {
      return new ReputationError("DUPLICATE_EVENT",
        "a peer event already exists for this actor/subject/type/reference");
    }
    if (constraint.includes("disputes_one_active")) {
      return new ReputationError("DUPLICATE_DISPUTE",
        "an active dispute already exists for this event");
    }
    return new ReputationError("CONFLICT",
      `unique constraint violated (${constraint || "unknown"}); re-read and retry`);
  }
  return null;
}

const placeholders = (n) =>
  Array.from({ length: n }, (_, i) => `$${i + 1}`).join(",");

export class PostgresReputationStore {
  constructor(db) {
    if (!db || typeof db.query !== "function" ||
        typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresReputationStore needs a packages/db adapter ({ query, transaction })");
    }
    this.db = db;
  }

  async #guard(fn) {
    try { return await fn(); }
    catch (err) { throw mapDbError(err) ?? err; }
  }

  /**
   * Append one ledger entry (the exact frozen shape ReputationLedger
   * produces, hash included). Idempotent by idempotencyKey exactly
   * like the ledger: same key + same payload returns the stored
   * entry as duplicate, same key + different payload is
   * IDEMPOTENCY_CONFLICT. Seq/hash uniqueness in SQL means two
   * writers racing on one chain cannot both commit the same seq.
   */
  async appendEvent(entry) {
    return this.#guard(async () => {
      const inserted = await this.db.query(
        `INSERT INTO reputation_events (${EVENT_COLS}) ` +
          `VALUES (${placeholders(16)}) ` +
          "ON CONFLICT (idempotency_key) DO NOTHING " +
          `RETURNING ${EVENT_COLS}`,
        [entry.id, entry.seq, entry.subjectId, entry.actorId, entry.type,
          entry.context, entry.rating ?? null, entry.referenceId ?? null,
          entry.targetEventId ?? null, entry.disposition,
          JSON.stringify(entry.flags ?? []),
          entry.metadata ? JSON.stringify(entry.metadata) : null,
          entry.idempotencyKey, entry.prevHash, entry.hash, entry.createdAt]);
      if (inserted.rows.length) {
        return { entry: toEntry(inserted.rows[0]), duplicate: false };
      }
      const { rows } = await this.db.query(
        `SELECT ${EVENT_COLS} FROM reputation_events WHERE idempotency_key = $1`,
        [entry.idempotencyKey]);
      const existing = toEntry(rows[0]);
      const strip = (e) => {
        const { id, seq, prevHash, hash, disposition, flags, createdAt, ...rest } = e;
        return rest;
      };
      if (canonical(strip(existing)) !== canonical(strip(entry))) {
        throw new ReputationError("IDEMPOTENCY_CONFLICT",
          "idempotencyKey already used for a different event");
      }
      return { entry: existing, duplicate: true };
    });
  }

  async listEvents(subjectId = null) {
    return this.#guard(async () => {
      const { rows } = subjectId === null
        ? await this.db.query(
            `SELECT ${EVENT_COLS} FROM reputation_events ORDER BY seq`)
        : await this.db.query(
            `SELECT ${EVENT_COLS} FROM reputation_events ` +
              "WHERE subject_id = $1 ORDER BY seq",
            [subjectId]);
      return rows.map(toEntry);
    });
  }

  // ---- disputes ----

  /** Insert a dispute; one active dispute per event is SQL-enforced. */
  async insertDispute(dispute, { at } = {}) {
    return this.#guard(async () => {
      const now = at ?? dispute.history?.[0]?.at ?? new Date().toISOString();
      const { rows } = await this.db.query(
        `INSERT INTO reputation_disputes (${DISPUTE_COLS}) ` +
          `VALUES (${placeholders(11)}) RETURNING ${DISPUTE_COLS}`,
        [dispute.id, dispute.eventId, dispute.subjectId, dispute.actorId,
          dispute.openedBy, dispute.reason, dispute.state,
          Boolean(dispute.appealedOnce), JSON.stringify(dispute.history ?? []),
          now, now]);
      return toDispute(rows[0]);
    });
  }

  /**
   * Persist a dispute transition conditionally on the state the
   * caller read, so two moderators cannot both move it.
   */
  async updateDispute(dispute, { fromState, at } = {}) {
    return this.#guard(async () => {
      const { rows } = await this.db.query(
        "UPDATE reputation_disputes SET state = $2, appealed_once = $3, " +
          "history = $4, updated_at = $5 WHERE id = $1 AND state = $6 " +
          `RETURNING ${DISPUTE_COLS}`,
        [dispute.id, dispute.state, Boolean(dispute.appealedOnce),
          JSON.stringify(dispute.history ?? []),
          at ?? new Date().toISOString(), fromState]);
      if (!rows.length) {
        throw new ReputationError("INVALID_TRANSITION",
          `dispute ${dispute.id} is no longer in state ${fromState}`);
      }
      return toDispute(rows[0]);
    });
  }

  // ---- badges / privacy / kill switch ----

  /** Replace one subject's badge set atomically (derived state). */
  async saveBadges(subjectId, badges) {
    return this.#guard(() => this.db.transaction(async (tx) => {
      await tx.query(
        "DELETE FROM reputation_badges WHERE subject_id = $1", [subjectId]);
      for (const badge of badges) {
        await tx.query(
          "INSERT INTO reputation_badges (subject_id, badge_id, awarded_at, revoked_at) " +
            `VALUES (${placeholders(4)})`,
          [subjectId, badge.badgeId, badge.awardedAt, badge.revokedAt ?? null]);
      }
      return badges.length;
    }));
  }

  async savePrivacy(subjectId, privacy, { at } = {}) {
    return this.#guard(async () => {
      await this.db.query(
        "INSERT INTO reputation_privacy (subject_id, visibility, show_badges, " +
          "visible_contexts, share_portable_credential, updated_at) " +
          `VALUES (${placeholders(6)}) ON CONFLICT (subject_id) DO UPDATE SET ` +
          "visibility = EXCLUDED.visibility, show_badges = EXCLUDED.show_badges, " +
          "visible_contexts = EXCLUDED.visible_contexts, " +
          "share_portable_credential = EXCLUDED.share_portable_credential, " +
          "updated_at = EXCLUDED.updated_at",
        [subjectId, privacy.visibility, privacy.showBadges,
          JSON.stringify(privacy.visibleContexts),
          privacy.sharePortableCredential,
          at ?? new Date().toISOString()]);
      return { subjectId, ...structuredClone(privacy) };
    });
  }

  async setEnabled(enabled, { by = null, reason = null, at } = {}) {
    if (!enabled && !reason) {
      throw new ReputationError("INVALID_STATE", "disabling requires a reason");
    }
    return this.#guard(async () => {
      await this.db.query(
        "INSERT INTO reputation_module_state (id, enabled, changed_by, reason, changed_at) " +
          "VALUES (1,$1,$2,$3,$4) ON CONFLICT (id) DO UPDATE SET " +
          "enabled = EXCLUDED.enabled, changed_by = EXCLUDED.changed_by, " +
          "reason = EXCLUDED.reason, changed_at = EXCLUDED.changed_at",
        [Boolean(enabled), by, enabled ? null : reason,
          at ?? new Date().toISOString()]);
    });
  }

  // ---- snapshot / hydrate (service connection only; see header) ----

  async loadSnapshot() {
    return this.#guard(async () => {
      const entries = await this.listEvents();
      const disputes = await this.db.query(
        `SELECT ${DISPUTE_COLS} FROM reputation_disputes ORDER BY created_at, id`);
      const privacy = await this.db.query(
        "SELECT subject_id, visibility, show_badges, visible_contexts, " +
          "share_portable_credential FROM reputation_privacy ORDER BY subject_id");
      const badges = await this.db.query(
        "SELECT subject_id, badge_id, awarded_at, revoked_at " +
          "FROM reputation_badges ORDER BY subject_id, badge_id");
      const state = await this.db.query(
        "SELECT enabled, changed_by, reason, changed_at " +
          "FROM reputation_module_state WHERE id = 1");
      const row = state.rows[0];
      return {
        entries,
        disputes: disputes.rows.map(toDispute),
        privacy: privacy.rows.map((r) => ({
          subjectId: r.subject_id, visibility: r.visibility,
          showBadges: r.show_badges,
          visibleContexts: [...(r.visible_contexts ?? [])],
          sharePortableCredential: r.share_portable_credential,
        })),
        badges: badges.rows.map((r) => ({
          subjectId: r.subject_id, badgeId: r.badge_id,
          awardedAt: iso(r.awarded_at), revokedAt: isoOpt(r.revoked_at),
        })),
        enabled: row ? row.enabled : true,
        killReason: row && !row.enabled
          ? { by: row.changed_by, reason: row.reason, at: iso(row.changed_at) }
          : null,
      };
    });
  }

  async hydrate({ serviceOptions = {} } = {}) {
    const snapshot = await this.loadSnapshot();
    return new ReputationService(serviceOptions).restoreSnapshot(snapshot);
  }
}

export function createPostgresReputationStore(db) {
  return new PostgresReputationStore(db);
}

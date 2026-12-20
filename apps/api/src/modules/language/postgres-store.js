import { LanguageError } from "./errors.js";
import { LanguageService } from "./service.js";
import { MemoryStore } from "./store.js";
import { KillSwitch } from "./kill-switch.js";

/**
 * PostgreSQL persistence for Language over the packages/db adapter port.
 *
 * Host wiring (coordinator-owned):
 *   import { createPostgresAdapter } from ".../packages/db/src/index.js";
 *   const pg = new PostgresLanguageStore(createPostgresAdapter({ env }));
 *   const service = await pg.hydrate(tenantId);  // LanguageService
 * Requires migrations 0001 + 0002 + 0003 applied (0003 adds the
 * event relay marker; hydrate loads only unrelayed events).
 *
 * Honest scope: LanguageService is synchronous over the in-memory
 * MemoryStore, so this adapter is the durable layer beside it, NOT
 * a drop-in store: hydrate(tenantId) loads one tenant's enrollments/
 * content/cards/drills/attempts/events and the write methods
 * persist each record in the exact shapes the service produces.
 * Wave 19 Dev3 wired every service mutation through to these
 * writes in the live server (server/tenant-write-through.js); no
 * live PostgreSQL has been exercised by the tests (recording fake
 * pool).
 * Content provenance (`source`) is mandatory in the schema exactly
 * as in the service -- this adapter invents no language content.
 * Drill `expected` answers are server state loaded whole; the
 * service prompt remains the only learner-facing gate.
 *
 * Isolation: language_* tenant tables are FORCE RLS on
 * app.tenant_id (0001 + 0002), so every tenant operation runs
 * through db.withTenant(tenantId, ...) when the adapter provides it
 * AND filters tenant_id in SQL. Kill switches are platform state:
 * readable by the app role, writable only on the BYPASSRLS service
 * connection (0002). XP is BIGINT and ease_factor NUMERIC (pg
 * returns strings); converted with checks, never rounded.
 */

const ENROLLMENT_COLS =
  "id, tenant_id, learner_id, language_code, source_language_code, " +
  "daily_goal_xp, daily_new_limit, xp, streak_days, last_activity_date, " +
  "version, created_at, updated_at";
const VOCAB_COLS =
  "id, tenant_id, language_code, term, meaning_bn, example, example_bn, " +
  "cefr, skill, source, status, created_by, version, created_at, updated_at";
const FRAME_COLS =
  "id, tenant_id, language_code, cefr, pattern, gloss_bn, slots, " +
  "transforms, alternatives, source, status, created_by, version, " +
  "created_at, updated_at";
const CARD_COLS =
  "id, tenant_id, learner_id, enrollment_id, vocab_id, language_code, " +
  "repetitions, ease_factor, interval_days, due_date, lapses, reviews, " +
  "last_grade, last_reviewed_date, introduced_date, suspended, version, " +
  "created_at, updated_at";
const DRILL_COLS =
  "id, tenant_id, learner_id, enrollment_id, frame_id, language_code, " +
  "kind, transform_kind, slot_values, expected, alternatives, drill_date, " +
  "status, answered_at, created_at";
const ATTEMPT_COLS =
  "id, tenant_id, learner_id, enrollment_id, language_code, type, card_id, " +
  "frame_id, drill_id, client_attempt_id, attempt_date, grade, correct, " +
  "xp_granted, result, created_at";
const EVENT_COLS =
  "id, tenant_id, actor_id, action, target_type, target_id, reason, created_at";

function iso(value) {
  if (value instanceof Date) return value.toISOString();
  return new Date(value).toISOString();
}
function isoOpt(value) {
  return value === null || value === undefined ? null : iso(value);
}
/** DATE column -> YYYY-MM-DD (pg parses DATE to local-midnight Date). */
function dateOnly(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return value.slice(0, 10);
  const pad = (n) => String(n).padStart(2, "0");
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
}
function num(value, field) {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(n)) {
    throw new Error(`language ${field} is not a safe integer: ${String(value)}`);
  }
  return n;
}
function numOpt(value, field) {
  return value === null || value === undefined ? null : num(value, field);
}
function json(value) {
  return typeof value === "string" ? JSON.parse(value) : value;
}
const placeholders = (n) =>
  Array.from({ length: n }, (_, i) => `$${i + 1}`).join(",");

function toEnrollment(r) {
  return {
    id: r.id, tenantId: r.tenant_id, learnerId: r.learner_id,
    languageCode: r.language_code, sourceLanguageCode: r.source_language_code,
    dailyGoalXp: num(r.daily_goal_xp, "daily_goal_xp"),
    dailyNewLimit: num(r.daily_new_limit, "daily_new_limit"),
    xp: num(r.xp, "xp"), streakDays: num(r.streak_days, "streak_days"),
    lastActivityDate: dateOnly(r.last_activity_date),
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
    version: num(r.version, "version"),
  };
}
function enrollmentParams(e) {
  return [e.id, e.tenantId, e.learnerId, e.languageCode,
    e.sourceLanguageCode, e.dailyGoalXp, e.dailyNewLimit, e.xp,
    e.streakDays, e.lastActivityDate ?? null, e.version,
    e.createdAt, e.updatedAt];
}
function toVocab(r) {
  return {
    id: r.id, tenantId: r.tenant_id, languageCode: r.language_code,
    term: r.term, meaningBn: r.meaning_bn, example: r.example ?? null,
    exampleBn: r.example_bn ?? null, cefr: r.cefr, skill: r.skill,
    source: r.source, status: r.status, createdBy: r.created_by,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
    version: num(r.version, "version"),
  };
}
function vocabParams(v) {
  return [v.id, v.tenantId, v.languageCode, v.term, v.meaningBn,
    v.example ?? null, v.exampleBn ?? null, v.cefr, v.skill, v.source,
    v.status, v.createdBy, v.version, v.createdAt, v.updatedAt];
}
function toFrame(r) {
  return {
    id: r.id, tenantId: r.tenant_id, languageCode: r.language_code,
    cefr: r.cefr, source: r.source, pattern: r.pattern,
    glossBn: r.gloss_bn ?? null, slots: json(r.slots),
    transforms: json(r.transforms) ?? [], alternatives: json(r.alternatives) ?? [],
    status: r.status, createdBy: r.created_by,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
    version: num(r.version, "version"),
  };
}
function frameParams(f) {
  return [f.id, f.tenantId, f.languageCode, f.cefr, f.pattern,
    f.glossBn ?? null, JSON.stringify(f.slots),
    JSON.stringify(f.transforms ?? []), JSON.stringify(f.alternatives ?? []),
    f.source, f.status, f.createdBy, f.version, f.createdAt, f.updatedAt];
}
function toCard(r) {
  return {
    id: r.id, tenantId: r.tenant_id, learnerId: r.learner_id,
    enrollmentId: r.enrollment_id, vocabId: r.vocab_id,
    languageCode: r.language_code,
    repetitions: num(r.repetitions, "repetitions"),
    easeFactor: Number(r.ease_factor),
    intervalDays: num(r.interval_days, "interval_days"),
    dueDate: dateOnly(r.due_date), lapses: num(r.lapses, "lapses"),
    reviews: num(r.reviews, "reviews"),
    lastGrade: numOpt(r.last_grade, "last_grade"),
    lastReviewedDate: dateOnly(r.last_reviewed_date),
    introducedDate: dateOnly(r.introduced_date),
    suspended: Boolean(r.suspended),
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
    version: num(r.version, "version"),
  };
}
function cardParams(c) {
  return [c.id, c.tenantId, c.learnerId, c.enrollmentId, c.vocabId,
    c.languageCode, c.repetitions, c.easeFactor, c.intervalDays, c.dueDate,
    c.lapses, c.reviews, c.lastGrade ?? null, c.lastReviewedDate ?? null,
    c.introducedDate, Boolean(c.suspended), c.version,
    c.createdAt, c.updatedAt];
}
function toDrill(r) {
  const drill = {
    id: r.id, tenantId: r.tenant_id, learnerId: r.learner_id,
    enrollmentId: r.enrollment_id, frameId: r.frame_id,
    languageCode: r.language_code, kind: r.kind,
    transformKind: r.transform_kind ?? null, slotValues: json(r.slot_values),
    expected: r.expected, alternatives: json(r.alternatives) ?? [],
    date: dateOnly(r.drill_date), status: r.status,
    createdAt: iso(r.created_at),
  };
  if (r.answered_at) drill.answeredAt = iso(r.answered_at);
  return drill;
}
function drillParams(d) {
  return [d.id, d.tenantId, d.learnerId, d.enrollmentId, d.frameId,
    d.languageCode, d.kind, d.transformKind ?? null,
    JSON.stringify(d.slotValues), d.expected,
    JSON.stringify(d.alternatives ?? []), d.date, d.status,
    d.answeredAt ?? null, d.createdAt];
}
function toAttempt(r) {
  const attempt = {
    id: r.id, tenantId: r.tenant_id, learnerId: r.learner_id,
    enrollmentId: r.enrollment_id, languageCode: r.language_code,
    type: r.type, cardId: r.card_id ?? null, frameId: r.frame_id ?? null,
    clientAttemptId: r.client_attempt_id ?? null,
    date: dateOnly(r.attempt_date), grade: numOpt(r.grade, "grade"),
    correct: Boolean(r.correct), xpGranted: num(r.xp_granted, "xp_granted"),
    createdAt: iso(r.created_at), result: json(r.result),
  };
  if (r.type === "drill") attempt.drillId = r.drill_id;
  return attempt;
}
function attemptParams(a) {
  return [a.id, a.tenantId, a.learnerId, a.enrollmentId, a.languageCode,
    a.type, a.cardId ?? null, a.frameId ?? null, a.drillId ?? null,
    a.clientAttemptId ?? null, a.date, a.grade ?? null, Boolean(a.correct),
    a.xpGranted, JSON.stringify(a.result), a.createdAt];
}
function toEvent(r) {
  return {
    id: r.id, tenantId: r.tenant_id, actorId: r.actor_id, action: r.action,
    targetType: r.target_type, targetId: r.target_id,
    reason: r.reason ?? null, at: iso(r.created_at),
  };
}

function mapDbError(err) {
  if (err instanceof LanguageError) return err;
  const cause = err?.cause ?? err;
  if (cause?.code === "23505") {
    const constraint = String(cause.constraint ?? "");
    if (constraint.includes("attempt_once")) {
      return new LanguageError("IDEMPOTENCY_CONFLICT",
        "clientAttemptId already recorded for this learner",
        { statusCode: 409 });
    }
    return new LanguageError("CONFLICT",
      `unique constraint violated (${constraint || "unknown"}); re-read and retry`,
      { statusCode: 409 });
  }
  return null;
}

export class PostgresLanguageStore {
  constructor(db) {
    if (!db || typeof db.query !== "function" || typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresLanguageStore needs a packages/db adapter ({ query, transaction, withTenant })");
    }
    this.db = db;
  }

  async #tenant(tenantId, fn) {
    try {
      if (typeof this.db.withTenant === "function") {
        return await this.db.withTenant(tenantId, fn);
      }
      return await this.db.transaction(fn);
    } catch (err) { throw mapDbError(err) ?? err; }
  }

  async #upsert(q, table, cols, params) {
    const list = cols.split(", ");
    const sets = list.slice(1).map((c) => `${c} = EXCLUDED.${c}`).join(", ");
    await q.query(
      `INSERT INTO ${table} (${cols}) VALUES (${placeholders(list.length)}) ` +
        `ON CONFLICT (id) DO UPDATE SET ${sets}`,
      params);
  }

  async upsertEnrollment(enrollment) {
    return this.#tenant(enrollment.tenantId, async (tx) => {
      await this.#upsert(tx, "language_enrollments", ENROLLMENT_COLS,
        enrollmentParams(enrollment));
      return structuredClone(enrollment);
    });
  }

  async upsertVocab(vocab) {
    return this.#tenant(vocab.tenantId, async (tx) => {
      await this.#upsert(tx, "language_vocab", VOCAB_COLS, vocabParams(vocab));
      return structuredClone(vocab);
    });
  }

  async upsertFrame(frame) {
    return this.#tenant(frame.tenantId, async (tx) => {
      await this.#upsert(tx, "language_frames", FRAME_COLS, frameParams(frame));
      return structuredClone(frame);
    });
  }

  async upsertCard(card) {
    return this.#tenant(card.tenantId, async (tx) => {
      await this.#upsert(tx, "language_cards", CARD_COLS, cardParams(card));
      return structuredClone(card);
    });
  }

  async upsertDrill(drill) {
    return this.#tenant(drill.tenantId, async (tx) => {
      await this.#upsert(tx, "language_drills", DRILL_COLS, drillParams(drill));
      return structuredClone(drill);
    });
  }

  /**
   * Append one attempt exactly once per clientAttemptId: a replay
   * returns the stored attempt (with its original result) instead
   * of granting XP twice; the service still checks the replay
   * matches the original card/grade or drill.
   */
  async insertAttempt(attempt) {
    return this.#tenant(attempt.tenantId, async (tx) => {
      if (!attempt.clientAttemptId) {
        await tx.query(
          `INSERT INTO language_attempts (${ATTEMPT_COLS}) VALUES (${placeholders(16)})`,
          attemptParams(attempt));
        return { ...structuredClone(attempt), duplicate: false };
      }
      const { rows } = await tx.query(
        `INSERT INTO language_attempts (${ATTEMPT_COLS}) VALUES (${placeholders(16)}) ` +
          "ON CONFLICT (tenant_id, learner_id, client_attempt_id) " +
          `WHERE client_attempt_id IS NOT NULL DO NOTHING RETURNING ${ATTEMPT_COLS}`,
        attemptParams(attempt));
      if (rows.length) return { ...toAttempt(rows[0]), duplicate: false };
      const existing = await tx.query(
        `SELECT ${ATTEMPT_COLS} FROM language_attempts WHERE tenant_id = $1 ` +
          "AND learner_id = $2 AND client_attempt_id = $3",
        [attempt.tenantId, attempt.learnerId, attempt.clientAttemptId]);
      return { ...toAttempt(existing.rows[0]), duplicate: true };
    });
  }

  async insertEvent(event) {
    return this.#tenant(event.tenantId, async (tx) => {
      const { rows } = await tx.query(
        `INSERT INTO language_events (${EVENT_COLS}) VALUES (${placeholders(8)}) ` +
          "ON CONFLICT (id) DO NOTHING RETURNING id",
        [event.id, event.tenantId, event.actorId, event.action,
          event.targetType, event.targetId, event.reason ?? null, event.at]);
      return rows.length > 0;
    });
  }

  /**
   * Mark drained events relayed (the drainEvents counterpart, 0003):
   * hydrate() then never reloads them, so a restart cannot relay an
   * event into the audit chain twice. Idempotent per event id.
   */
  async markEventsRelayed(tenantId, eventIds, at = null) {
    if (!eventIds.length) return 0;
    return this.#tenant(tenantId, async (tx) => {
      let marked = 0;
      for (const id of eventIds) {
        const { rows } = await tx.query(
          "UPDATE language_events SET relayed_at = COALESCE($3::timestamptz, now()) " +
            "WHERE tenant_id = $1 AND id = $2 AND relayed_at IS NULL RETURNING id",
          [tenantId, id, at]);
        marked += rows.length;
      }
      return marked;
    });
  }

  /** Kill-switch flags only (platform state; no tenant needed). */
  async loadKillSwitch() {
    const { rows } = await this.db.query(
      "SELECT scope, enabled FROM language_kill_switches ORDER BY scope");
    const flags = Object.fromEntries(
      rows.map((r) => [r.scope, Boolean(r.enabled)]));
    return new KillSwitch({ flags });
  }

  /** Platform state: service connection only (app role cannot write). */
  async setKillSwitchFlag(flag, enabled, { by = null, reason = null, at } = {}) {
    try {
      await this.db.query(
        "INSERT INTO language_kill_switches (scope, enabled, updated_by, reason, updated_at) " +
          "VALUES ($1,$2,$3,$4,$5) ON CONFLICT (scope) DO UPDATE SET " +
          "enabled = EXCLUDED.enabled, updated_by = EXCLUDED.updated_by, " +
          "reason = EXCLUDED.reason, updated_at = EXCLUDED.updated_at",
        [flag, Boolean(enabled), by, reason, at ?? new Date().toISOString()]);
    } catch (err) { throw mapDbError(err) ?? err; }
  }

  // ---------- snapshot / hydrate (one tenant) ----------

  async loadSnapshot(tenantId) {
    return this.#tenant(tenantId, async (tx) => {
      const enrollments = await tx.query(
        `SELECT ${ENROLLMENT_COLS} FROM language_enrollments ` +
          "WHERE tenant_id = $1 ORDER BY created_at, id", [tenantId]);
      const vocab = await tx.query(
        `SELECT ${VOCAB_COLS} FROM language_vocab ` +
          "WHERE tenant_id = $1 ORDER BY created_at, id", [tenantId]);
      const frames = await tx.query(
        `SELECT ${FRAME_COLS} FROM language_frames ` +
          "WHERE tenant_id = $1 ORDER BY created_at, id", [tenantId]);
      const cards = await tx.query(
        `SELECT ${CARD_COLS} FROM language_cards ` +
          "WHERE tenant_id = $1 ORDER BY created_at, id", [tenantId]);
      const drills = await tx.query(
        `SELECT ${DRILL_COLS} FROM language_drills ` +
          "WHERE tenant_id = $1 ORDER BY created_at, id", [tenantId]);
      const attempts = await tx.query(
        `SELECT ${ATTEMPT_COLS} FROM language_attempts ` +
          "WHERE tenant_id = $1 ORDER BY created_at, id", [tenantId]);
      const events = await tx.query(
        `SELECT ${EVENT_COLS} FROM language_events ` +
          "WHERE tenant_id = $1 AND relayed_at IS NULL " +
          "ORDER BY created_at, id", [tenantId]);
      const killSwitch = await tx.query(
        "SELECT scope, enabled FROM language_kill_switches ORDER BY scope");
      return {
        enrollments: enrollments.rows.map(toEnrollment),
        vocab: vocab.rows.map(toVocab),
        frames: frames.rows.map(toFrame),
        cards: cards.rows.map(toCard),
        drills: drills.rows.map(toDrill),
        attempts: attempts.rows.map(toAttempt),
        events: events.rows.map(toEvent),
        killSwitchFlags: Object.fromEntries(
          killSwitch.rows.map((r) => [r.scope, Boolean(r.enabled)])),
      };
    });
  }

  /** Load one tenant into a ready-to-use LanguageService. */
  async hydrate(tenantId, service = null, serviceOptions = {}) {
    const snapshot = await this.loadSnapshot(tenantId);
    const store = service?.store ?? serviceOptions.store ?? new MemoryStore();
    for (const e of snapshot.enrollments) store.enrollments.set(e.id, e);
    for (const v of snapshot.vocab) store.vocab.set(v.id, v);
    for (const f of snapshot.frames) store.frames.set(f.id, f);
    for (const c of snapshot.cards) store.cards.set(c.id, c);
    for (const d of snapshot.drills) store.drills.set(d.id, d);
    for (const a of snapshot.attempts) store.attempts.set(a.id, a);
    store.events.push(...snapshot.events);
    if (service) return service;
    return new LanguageService({
      ...serviceOptions,
      store,
      killSwitch: serviceOptions.killSwitch ??
        new KillSwitch({ flags: snapshot.killSwitchFlags }),
    });
  }
}

export function createPostgresLanguageStore(db) {
  return new PostgresLanguageStore(db);
}

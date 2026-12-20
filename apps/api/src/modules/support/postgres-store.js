import { SupportError, conflict, notFound } from "./errors.js";
import { KillSwitch, KILL_SWITCH_FLAGS } from "./kill-switch.js";
import { SupportStore } from "./store.js";

/**
 * PostgreSQL persistence for Support over the packages/db adapter port.
 *
 * Host wiring (coordinator-owned):
 *   import { createPostgresAdapter } from ".../packages/db/src/index.js";
 *   const pg = new PostgresSupportStore(createPostgresAdapter({ env }));
 *   const store = await pg.hydrate(tenantId);   // SupportStore
 *   const service = new SupportService({ store, killSwitch: await pg.hydrateKillSwitch() });
 * Requires migrations 0001 + 0002 + 0003 applied (0003 adds
 * last_reopened_at, which the service record carries).
 *
 * Honest scope: SupportService is synchronous over the in-memory
 * SupportStore, so this adapter is the durable layer beside it, NOT
 * a drop-in store: hydrate(tenantId) loads one tenant's bucket and
 * the write methods persist each record in the exact shapes the
 * service produces (epoch-ms fields, messages/events/csat nested on
 * the ticket). Wiring every service mutation through to these
 * writes (or making the service async) is host/coordinator work;
 * nothing here claims the live service is already database-backed,
 * and no live PostgreSQL has been exercised by the tests (recording
 * fake pool).
 *
 * Race-prone transitions are conditional in SQL: ticket creation is
 * idempotent per (tenant, requester, key) and returns the original
 * ticket id on replay; saveTicket is optimistic-concurrency checked
 * (expectedVersion, matching the service VERSION_CONFLICT contract);
 * macro names are unique per tenant among live macros; CSAT is one
 * immutable row per resolution cycle (archived flag flips on
 * reopen, the rating itself never updates).
 *
 * Isolation: support_* tenant tables are FORCE RLS on app.tenant_id
 * (0002), so tenant operations run through db.withTenant(tenantId,
 * ...) when the adapter provides it AND filter tenant_id in SQL.
 * support_audit_log platform rows (tenant_id NULL, kill-switch) and
 * support_kill_switch_history are deny-all for the app role (0002):
 * those reads/writes only work on the BYPASSRLS service connection.
 * Internal notes are stored whole because that is server state;
 * requester hiding stays in SupportService views.
 */

const TICKET_COLS =
  "tenant_id, id, requester_id, subject, category, channel, priority, " +
  "status, assignee_id, team, tags, created_at, updated_at, " +
  "first_response_at, resolved_at, closed_at, reopen_count, " +
  "last_reopened_at, resolution_cycle, paused_ms, pause_started_at, " +
  "escalation_level, escalated_at, sla_breach_notified, " +
  "sla_policy_snapshot, idempotency_key, version";
const MACRO_COLS =
  "tenant_id, id, name, body, visibility, actions, enabled, version, " +
  "use_count, last_used_at, created_by, created_at, updated_at, deleted_at";
const MESSAGE_COLS =
  "tenant_id, id, ticket_id, author_id, author_role, visibility, body, " +
  "attachments, via_macro_id, created_at";

function isoOfMs(ms) {
  return ms === null || ms === undefined ? null : new Date(ms).toISOString();
}
function toMs(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value;
  return new Date(value).getTime();
}
function iso(value) {
  if (value instanceof Date) return value.toISOString();
  return new Date(value).toISOString();
}
function json(value) {
  return typeof value === "string" ? JSON.parse(value) : value;
}
function bigint(value, field) {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(n)) {
    throw new Error(`support ${field} is not a safe integer: ${String(value)}`);
  }
  return n;
}

function toTicket(r, messages = [], events = [], csat = null, csatHistory = []) {
  return {
    id: r.id, tenantId: r.tenant_id, requesterId: r.requester_id,
    subject: r.subject, category: r.category, channel: r.channel,
    priority: r.priority, status: r.status,
    assigneeId: r.assignee_id ?? null, team: r.team ?? null,
    tags: [...(r.tags ?? [])],
    createdAtMs: toMs(r.created_at), updatedAtMs: toMs(r.updated_at),
    firstResponseAtMs: toMs(r.first_response_at),
    resolvedAtMs: toMs(r.resolved_at), closedAtMs: toMs(r.closed_at),
    reopenCount: r.reopen_count, lastReopenedAtMs: toMs(r.last_reopened_at),
    resolutionCycle: r.resolution_cycle,
    pausedMs: bigint(r.paused_ms, "paused_ms"),
    pauseStartedAtMs: toMs(r.pause_started_at),
    escalationLevel: r.escalation_level, escalatedAtMs: toMs(r.escalated_at),
    slaBreachNotified: json(r.sla_breach_notified),
    slaPolicySnapshot: json(r.sla_policy_snapshot),
    csat, csatHistory, messages, events,
    idempotencyKey: r.idempotency_key ?? null, version: r.version,
  };
}
function ticketParams(t) {
  return [t.tenantId, t.id, t.requesterId, t.subject, t.category, t.channel,
    t.priority, t.status, t.assigneeId ?? null, t.team ?? null, [...t.tags],
    isoOfMs(t.createdAtMs), isoOfMs(t.updatedAtMs),
    isoOfMs(t.firstResponseAtMs), isoOfMs(t.resolvedAtMs),
    isoOfMs(t.closedAtMs), t.reopenCount, isoOfMs(t.lastReopenedAtMs),
    t.resolutionCycle, t.pausedMs, isoOfMs(t.pauseStartedAtMs),
    t.escalationLevel, isoOfMs(t.escalatedAtMs),
    JSON.stringify(t.slaBreachNotified), JSON.stringify(t.slaPolicySnapshot),
    t.idempotencyKey ?? null, t.version];
}
function toMacro(r) {
  return {
    id: r.id, tenantId: r.tenant_id, name: r.name, body: r.body,
    visibility: r.visibility, actions: json(r.actions), enabled: r.enabled,
    version: r.version, useCount: r.use_count,
    lastUsedAtMs: toMs(r.last_used_at), createdBy: r.created_by,
    createdAtMs: toMs(r.created_at), updatedAtMs: toMs(r.updated_at),
    deletedAtMs: toMs(r.deleted_at),
  };
}
function macroParams(m) {
  return [m.tenantId, m.id, m.name, m.body, m.visibility,
    JSON.stringify(m.actions ?? {}), Boolean(m.enabled), m.version,
    m.useCount, isoOfMs(m.lastUsedAtMs), m.createdBy,
    isoOfMs(m.createdAtMs), isoOfMs(m.updatedAtMs), isoOfMs(m.deletedAtMs)];
}
function toMessage(r) {
  return {
    id: r.id, authorId: r.author_id, authorRole: r.author_role,
    visibility: r.visibility, body: r.body,
    attachments: json(r.attachments) ?? [],
    viaMacroId: r.via_macro_id ?? null, createdAtMs: toMs(r.created_at),
  };
}
function toCsat(r) {
  return {
    rating: r.rating, comment: r.comment ?? null,
    submittedBy: r.submitted_by, resolutionCycle: r.resolution_cycle,
    submittedAtMs: toMs(r.submitted_at),
  };
}

function pgCause(err) { return err?.cause ?? err; }
function mapDbError(err) {
  if (err instanceof SupportError) return err;
  const cause = pgCause(err);
  if (cause?.code !== "23505") return null;
  const constraint = String(cause.constraint ?? "");
  if (constraint.includes("macros_name")) {
    return new SupportError("MACRO_NAME_TAKEN",
      "a macro with this name already exists in this tenant", { status: 409 });
  }
  if (constraint.includes("csat")) {
    return new SupportError("CSAT_ALREADY_SUBMITTED",
      "CSAT already submitted for this resolution; ratings are immutable",
      { status: 409 });
  }
  return new SupportError("CONFLICT",
    `duplicate record (${constraint || "unique constraint"})`, { status: 409 });
}

const placeholders = (n) => Array.from({ length: n }, (_, i) => `$${i + 1}`).join(",");

export class PostgresSupportStore {
  constructor(db) {
    if (!db || typeof db.query !== "function" || typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresSupportStore needs a packages/db adapter ({ query, transaction, withTenant })");
    }
    this.db = db;
  }

  async #scoped(tenantId, fn) {
    try {
      if (typeof this.db.withTenant === "function") {
        return await this.db.withTenant(tenantId, fn);
      }
      return await this.db.transaction(fn);
    } catch (err) {
      throw mapDbError(err) ?? err;
    }
  }
  async #guard(fn) {
    try { return await fn(); }
    catch (err) { throw mapDbError(err) ?? err; }
  }

  async #insertMessage(q, tenantId, ticketId, m) {
    await q.query(
      `INSERT INTO support_messages (${MESSAGE_COLS}) VALUES (${placeholders(10)})`,
      [tenantId, m.id, ticketId, m.authorId, m.authorRole, m.visibility,
        m.body, JSON.stringify(m.attachments ?? []), m.viaMacroId ?? null,
        isoOfMs(m.createdAtMs)]);
  }
  async #insertEvent(q, tenantId, ticketId, e) {
    await q.query(
      "INSERT INTO support_events (tenant_id, ticket_id, type, actor_id, details, created_at) " +
        "VALUES ($1,$2,$3,$4,$5::jsonb,$6)",
      [tenantId, ticketId, e.type, e.actorId,
        JSON.stringify(e.details ?? {}), e.at]);
  }
  async #syncCsat(q, ticket) {
    const rows = [
      ...(ticket.csat ? [{ ...ticket.csat, archived: false }] : []),
      ...ticket.csatHistory.map((c) => ({ ...c, archived: true })),
    ];
    for (const c of rows) {
      // Rating/comment/submitter are immutable per cycle; only the
      // archived flag may move (reopen supersedes the rating).
      await q.query(
        "INSERT INTO support_csat (tenant_id, ticket_id, resolution_cycle, rating, " +
          "comment, submitted_by, submitted_at, archived) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) " +
          "ON CONFLICT (tenant_id, ticket_id, resolution_cycle) " +
          "DO UPDATE SET archived = EXCLUDED.archived",
        [ticket.tenantId, ticket.id, c.resolutionCycle, c.rating,
          c.comment ?? null, c.submittedBy, isoOfMs(c.submittedAtMs), c.archived]);
    }
  }

  // ---- tickets ----

  /**
   * Insert a new ticket with its initial messages/events/csat in one
   * transaction. Idempotent replay (same tenant+requester+key)
   * returns the original ticket id with created=false and inserts
   * no children again, matching createTicket dedupe.
   */
  async insertTicket(ticket) {
    return this.#scoped(ticket.tenantId, async (tx) => {
      const inserted = await tx.query(
        `INSERT INTO support_tickets (${TICKET_COLS}) VALUES (${placeholders(27)}) ` +
          "ON CONFLICT (tenant_id, requester_id, idempotency_key) " +
          "WHERE idempotency_key IS NOT NULL DO NOTHING RETURNING id",
        ticketParams(ticket));
      if (!inserted.rows.length) {
        const existing = await tx.query(
          "SELECT id FROM support_tickets WHERE tenant_id = $1 " +
            "AND requester_id = $2 AND idempotency_key = $3",
          [ticket.tenantId, ticket.requesterId, ticket.idempotencyKey]);
        return { ticketId: existing.rows[0].id, created: false };
      }
      for (const m of ticket.messages) {
        await this.#insertMessage(tx, ticket.tenantId, ticket.id, m);
      }
      for (const e of ticket.events) {
        await this.#insertEvent(tx, ticket.tenantId, ticket.id, e);
      }
      await this.#syncCsat(tx, ticket);
      return { ticketId: ticket.id, created: true };
    });
  }

  /**
   * Persist ticket-row mutations with optimistic concurrency: the
   * update only lands when the stored version is expectedVersion
   * (defaults to ticket.version - 1, the version the service read
   * before mutating). Loser gets VERSION_CONFLICT. CSAT archived
   * flags sync in the same transaction; new messages/events go
   * through appendMessage/appendEvent (append-only tables).
   */
  async saveTicket(ticket, { expectedVersion = ticket.version - 1 } = {}) {
    const sets = TICKET_COLS.split(", ").slice(2)
      .map((col, i) => `${col} = $${i + 3}`).join(", ");
    return this.#scoped(ticket.tenantId, async (tx) => {
      const { rows } = await tx.query(
        `UPDATE support_tickets SET ${sets} WHERE tenant_id = $1 AND id = $2 ` +
          `AND version = $${TICKET_COLS.split(", ").length + 1} RETURNING id`,
        [...ticketParams(ticket), expectedVersion]);
      if (!rows.length) {
        const current = await tx.query(
          "SELECT version FROM support_tickets WHERE tenant_id = $1 AND id = $2",
          [ticket.tenantId, ticket.id]);
        if (!current.rows.length) notFound("ticket");
        conflict("VERSION_CONFLICT",
          `ticket was modified (expected version ${expectedVersion}, ` +
            `current ${current.rows[0].version})`,
          { currentVersion: current.rows[0].version });
      }
      await this.#syncCsat(tx, ticket);
      return structuredClone(ticket);
    });
  }

  async appendMessage(tenantId, ticketId, message) {
    await this.#scoped(tenantId,
      (q) => this.#insertMessage(q, tenantId, ticketId, message));
    return structuredClone(message);
  }

  async appendEvent(tenantId, ticketId, event) {
    await this.#scoped(tenantId,
      (q) => this.#insertEvent(q, tenantId, ticketId, event));
    return structuredClone(event);
  }

  /** One immutable rating per resolution cycle. */
  async insertCsat(tenantId, ticketId, csat) {
    await this.#scoped(tenantId, (q) => q.query(
      "INSERT INTO support_csat (tenant_id, ticket_id, resolution_cycle, rating, " +
        "comment, submitted_by, submitted_at, archived) VALUES ($1,$2,$3,$4,$5,$6,$7,false)",
      [tenantId, ticketId, csat.resolutionCycle, csat.rating,
        csat.comment ?? null, csat.submittedBy, isoOfMs(csat.submittedAtMs)]));
    return structuredClone(csat);
  }

  async getTicket(tenantId, ticketId) {
    const snapshot = await this.#scoped(tenantId, async (q) => {
      const { rows } = await q.query(
        `SELECT ${TICKET_COLS} FROM support_tickets WHERE tenant_id = $1 AND id = $2`,
        [tenantId, ticketId]);
      if (!rows.length) return null;
      return this.#hydrateTickets(q, tenantId, rows);
    });
    return snapshot?.[0] ?? null;
  }

  async #hydrateTickets(q, tenantId, ticketRows) {
    const messages = await q.query(
      `SELECT ${MESSAGE_COLS} FROM support_messages WHERE tenant_id = $1 ` +
        "ORDER BY ticket_id, created_at, id", [tenantId]);
    const events = await q.query(
      "SELECT ticket_id, type, actor_id, details, created_at FROM support_events " +
        "WHERE tenant_id = $1 ORDER BY ticket_id, id", [tenantId]);
    const csat = await q.query(
      "SELECT ticket_id, resolution_cycle, rating, comment, submitted_by, " +
        "submitted_at, archived FROM support_csat WHERE tenant_id = $1 " +
        "ORDER BY ticket_id, resolution_cycle", [tenantId]);
    const byTicket = (rows) => {
      const map = new Map();
      for (const r of rows) {
        if (!map.has(r.ticket_id)) map.set(r.ticket_id, []);
        map.get(r.ticket_id).push(r);
      }
      return map;
    };
    const msgMap = byTicket(messages.rows);
    const eventMap = byTicket(events.rows);
    const csatMap = byTicket(csat.rows);
    return ticketRows.map((r) => {
      const csatRows = csatMap.get(r.id) ?? [];
      const current = csatRows.find((c) => !c.archived) ?? null;
      return toTicket(
        r,
        (msgMap.get(r.id) ?? []).map(toMessage),
        (eventMap.get(r.id) ?? []).map((e) => ({
          type: e.type, at: iso(e.created_at), actorId: e.actor_id,
          details: json(e.details) ?? {},
        })),
        current ? toCsat(current) : null,
        csatRows.filter((c) => c.archived).map(toCsat));
    });
  }

  // ---- macros / SLA policies ----

  /** Insert or replace a macro (soft delete is a save with deletedAtMs). */
  async saveMacro(macro) {
    const updates = MACRO_COLS.split(", ").slice(2)
      .map((col) => `${col} = EXCLUDED.${col}`).join(", ");
    const { rows } = await this.#scoped(macro.tenantId, (q) => q.query(
      `INSERT INTO support_macros (${MACRO_COLS}) VALUES (${placeholders(14)}) ` +
        `ON CONFLICT (tenant_id, id) DO UPDATE SET ${updates} RETURNING ${MACRO_COLS}`,
      macroParams(macro)));
    return toMacro(rows[0]);
  }

  /**
   * Replace the tenant SLA policy table atomically. No rows for a
   * tenant means application defaults, so saving defaults is a
   * delete; pass policies=null to reset to defaults.
   */
  async setSlaPolicies(tenantId, policies, { updatedBy, at = null } = {}) {
    return this.#scoped(tenantId, async (tx) => {
      await tx.query("DELETE FROM support_sla_policies WHERE tenant_id = $1",
        [tenantId]);
      if (!policies) return null;
      for (const [priority, p] of Object.entries(policies)) {
        await tx.query(
          "INSERT INTO support_sla_policies (tenant_id, priority, " +
            "first_response_minutes, resolution_minutes, updated_by, updated_at) " +
            "VALUES ($1,$2,$3,$4,$5,COALESCE($6::timestamptz, now()))",
          [tenantId, priority, p.firstResponseMinutes, p.resolutionMinutes,
            updatedBy, at]);
      }
      return structuredClone(policies);
    });
  }

  async getSlaPolicies(tenantId) {
    const { rows } = await this.#scoped(tenantId, (q) => q.query(
      "SELECT priority, first_response_minutes, resolution_minutes " +
        "FROM support_sla_policies WHERE tenant_id = $1", [tenantId]));
    if (!rows.length) return null;
    const policies = {};
    for (const r of rows) {
      policies[r.priority] = {
        firstResponseMinutes: r.first_response_minutes,
        resolutionMinutes: r.resolution_minutes,
      };
    }
    return policies;
  }

  // ---- audit log ----

  /**
   * Append one _emit event ({ type, at, tenantId?, ticketId?,
   * actorId?, ...extra }); extra fields land in details JSONB and
   * are spread back on read, so the shape round-trips. Tenant
   * events run in tenant context; platform events (no tenantId)
   * need the service connection (see header).
   */
  async appendAudit(event) {
    const { type, at, tenantId = null, ticketId = null, actorId = null,
      ...details } = event;
    const run = (q) => q.query(
      "INSERT INTO support_audit_log (tenant_id, type, actor_id, ticket_id, details, created_at) " +
        "VALUES ($1,$2,$3,$4,$5::jsonb,$6)",
      [tenantId, type, actorId, ticketId, JSON.stringify(details), at]);
    if (tenantId) await this.#scoped(tenantId, run);
    else await this.#guard(() => run(this.db));
  }

  async listAudit(tenantId = null, limit = 1000) {
    const run = (q) => q.query(
      "SELECT tenant_id, type, actor_id, ticket_id, details, created_at " +
        "FROM support_audit_log WHERE tenant_id IS NOT DISTINCT FROM $1 " +
        "ORDER BY id LIMIT $2",
      [tenantId, limit]);
    const { rows } = tenantId
      ? await this.#scoped(tenantId, run)
      : await this.#guard(() => run(this.db));
    return rows.map((r) => ({
      type: r.type, at: iso(r.created_at),
      ...(r.tenant_id !== null ? { tenantId: r.tenant_id } : {}),
      ...(r.ticket_id !== null ? { ticketId: r.ticket_id } : {}),
      ...(r.actor_id !== null ? { actorId: r.actor_id } : {}),
      ...(json(r.details) ?? {}),
    }));
  }

  // ---- kill-switch history (service connection only; see header) ----

  async appendKillSwitchHistory(record) {
    await this.#guard(() => this.db.query(
      "INSERT INTO support_kill_switch_history (flag, value, actor, reason, created_at) " +
        "VALUES ($1,$2,$3,$4,$5)",
      [record.flag, Boolean(record.value), record.by, record.reason ?? null,
        record.at]));
  }

  async loadKillSwitchHistory(limit = 1000) {
    const { rows } = await this.#guard(() => this.db.query(
      "SELECT flag, value, actor, reason, created_at FROM support_kill_switch_history " +
        "ORDER BY id DESC LIMIT $1", [limit]));
    return rows.reverse().map((r) => ({
      flag: r.flag, value: r.value, by: r.actor,
      reason: r.reason ?? null, at: iso(r.created_at),
    }));
  }

  /** Latest value per flag wins; history is carried for inspection. */
  async hydrateKillSwitch(options = {}) {
    const history = await this.loadKillSwitchHistory();
    const flags = {};
    for (const rec of history) {
      if (KILL_SWITCH_FLAGS.includes(rec.flag)) flags[rec.flag] = rec.value;
    }
    const killSwitch = new KillSwitch({ ...options, flags });
    killSwitch.history.push(...history);
    return killSwitch;
  }

  // ---- snapshot / hydrate (one tenant) ----

  async loadSnapshot(tenantId) {
    const data = await this.#scoped(tenantId, async (q) => {
      const tickets = await q.query(
        `SELECT ${TICKET_COLS} FROM support_tickets WHERE tenant_id = $1 ` +
          "ORDER BY created_at, id", [tenantId]);
      const hydrated = await this.#hydrateTickets(q, tenantId, tickets.rows);
      const macros = await q.query(
        `SELECT ${MACRO_COLS} FROM support_macros WHERE tenant_id = $1 ` +
          "ORDER BY name, id", [tenantId]);
      return { tickets: hydrated, macros: macros.rows.map(toMacro) };
    });
    const slaPolicies = await this.getSlaPolicies(tenantId);
    const auditLog = await this.listAudit(tenantId, 100000);
    return { ...data, slaPolicies, auditLog };
  }

  /** Load one tenant into a SupportStore ready for SupportService. */
  async hydrate(tenantId, store = new SupportStore()) {
    const snapshot = await this.loadSnapshot(tenantId);
    const bucket = store.bucket(tenantId, true);
    for (const t of snapshot.tickets) {
      bucket.tickets.set(t.id, t);
      if (t.idempotencyKey) {
        bucket.idempotency.set(`${t.requesterId}:${t.idempotencyKey}`, t.id);
      }
    }
    for (const m of snapshot.macros) bucket.macros.set(m.id, m);
    bucket.slaPolicies = snapshot.slaPolicies;
    bucket.auditLog.push(...snapshot.auditLog);
    return store;
  }
}

export function createPostgresSupportStore(db) {
  return new PostgresSupportStore(db);
}

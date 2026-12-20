import { randomUUID } from "node:crypto";
import { conflict, denied, fail, notFound } from "./errors.js";
import { KillSwitch } from "./kill-switch.js";
import { SupportStore } from "./store.js";
import {
  ACTIVE_STATES, AUTO_CLOSE_RESOLVED_MS, PAUSED_STATES, PRIORITIES,
  REOPEN_WINDOW_MS, canTransition, escalatedPriority,
} from "./states.js";
import { DEFAULT_SLA_POLICIES, assertSlaPolicies, slaRisk, ticketSla } from "./sla.js";
import {
  assertActor, assertAttachments, assertBody, assertCategory, assertChannel,
  assertCsatRating, assertId, assertIdempotencyKey, assertMacroBody,
  assertMacroName, assertPagination, assertPriority, assertReason,
  assertState, assertSubject, assertTags, assertTenantId, assertVisibility,
  isStaff,
} from "./validation.js";

export const AUDIT_EVENT_TYPES = Object.freeze([
  "ticket_created", "ticket_replied", "ticket_note_added", "ticket_status_changed",
  "ticket_reopened", "ticket_assigned", "ticket_priority_changed",
  "ticket_escalated", "ticket_tags_changed", "ticket_auto_closed",
  "sla_breached", "macro_created", "macro_updated", "macro_deleted",
  "macro_applied", "csat_submitted", "sla_policy_changed", "kill_switch_changed",
]);

export const MACRO_PLACEHOLDERS = Object.freeze([
  "requester_id", "ticket_id", "subject", "agent_id", "priority", "status",
]);

const iso = (ms) => (ms == null ? null : new Date(ms).toISOString());
const MIN = 60 * 1000;

/**
 * Helpdesk engine: tickets, SLA clock, macros, CSAT. See README.md for the
 * state machine, SLA/pause rules and honest limitations.
 *
 * The host authenticates users and passes a trusted actor {id, role}
 * (requester|agent|admin) plus the tenantId from its session/routing —
 * never from a request body (routes.js enforces that). Tenant isolation:
 * every operation is scoped to one tenant bucket; a ticket/macro id from
 * another tenant is NOT_FOUND, indistinguishable from nonexistent.
 * Requester isolation: a requester only ever sees their own tickets and
 * never internal notes; other people's tickets are also NOT_FOUND.
 */
export class SupportService {
  constructor({
    store = new SupportStore(),
    killSwitch = new KillSwitch(),
    onAudit = null,
    now = () => Date.now(),
  } = {}) {
    this.store = store;
    this.killSwitch = killSwitch;
    this.onAudit = onAudit;
    this.now = now;
    this.globalAudit = []; // kill-switch changes (no tenant)
  }

  // ---------- audit hooks ----------
  /**
   * Fail-closed audit gate: the hook runs BEFORE the mutation commits, so a
   * throwing hook aborts the change instead of silently losing the record.
   * Callers must finish all validation before emitting; the mutation after
   * a successful emit is plain assignments that cannot fail.
   */
  _emit(bucket, type, fields = {}) {
    const event = { type, at: iso(this.now()), ...fields };
    if (this.onAudit) {
      try { this.onAudit(structuredClone(event)); }
      catch (err) {
        fail("AUDIT_HOOK_FAILED", `audit hook failed for ${type}: ${err?.message ?? err}`,
          { status: 500 });
      }
    }
    (bucket ? bucket.auditLog : this.globalAudit).push(event);
    return event;
  }
  auditLog(tenantId = null) {
    if (tenantId == null) return structuredClone(this.globalAudit);
    assertTenantId(tenantId);
    return structuredClone(this.store.bucket(tenantId)?.auditLog ?? []);
  }

  /** Host-only: gate this call in the host (e.g. platform.kill_switch.toggle). */
  setKillSwitch(flag, value, { by, reason = null } = {}) {
    return this.killSwitch.set(flag, value, {
      by, reason,
      onChange: (rec) => this._emit(null, "kill_switch_changed", { ...rec }),
    });
  }

  // ---------- lookup / views ----------
  _bucket(tenantId, create = false) {
    assertTenantId(tenantId);
    return this.store.bucket(tenantId, create);
  }
  _ticket(tenantId, ticketId) {
    assertId("ticketId", ticketId);
    const t = this.store.ticket(tenantId, ticketId);
    if (!t) notFound("ticket");
    return t;
  }
  /** Ticket the actor may see; requesters only their own (else NOT_FOUND). */
  _visibleTicket(tenantId, actor, ticketId) {
    const t = this._ticket(tenantId, ticketId);
    if (!isStaff(actor) && t.requesterId !== actor.id) notFound("ticket");
    return t;
  }
  _macro(tenantId, macroId) {
    assertId("macroId", macroId);
    const m = this.store.macro(tenantId, macroId);
    if (!m || m.deletedAtMs != null) notFound("macro");
    return m;
  }
  _assertStaff(actor, what) {
    if (!isStaff(actor)) denied(`only agents/admins can ${what}`);
  }
  _assertVersion(ticket, expectedVersion) {
    if (expectedVersion != null && expectedVersion !== ticket.version) {
      conflict("VERSION_CONFLICT",
        `ticket was modified (expected version ${expectedVersion}, current ${ticket.version})`,
        { currentVersion: ticket.version });
    }
  }

  _messageView(m) {
    return {
      id: m.id, authorId: m.authorId, authorRole: m.authorRole,
      visibility: m.visibility, body: m.body,
      attachments: structuredClone(m.attachments),
      viaMacroId: m.viaMacroId, createdAt: iso(m.createdAtMs),
    };
  }
  _csatView(c) {
    return c == null ? null : {
      rating: c.rating, comment: c.comment, submittedBy: c.submittedBy,
      resolutionCycle: c.resolutionCycle, submittedAt: iso(c.submittedAtMs),
    };
  }
  _slaView(ticket, nowMs) {
    const s = ticketSla(ticket, nowMs);
    const leg = (l) => ({
      targetMinutes: l.targetMinutes, state: l.state,
      dueAt: iso(l.dueAtMs), remainingMs: l.remainingMs, elapsedMs: l.elapsedMs,
    });
    return {
      priority: s.priority, clockPaused: s.clockPaused, pausedMs: s.pausedMs,
      breached: s.breached,
      firstResponse: leg(s.firstResponse), resolution: leg(s.resolution),
    };
  }
  /**
   * Requester view hides internal notes, internal events, the SLA policy
   * snapshot and idempotency key. Staff view is complete.
   */
  ticketView(ticket, actor, nowMs = this.now()) {
    const staff = isStaff(actor);
    const view = {
      id: ticket.id, tenantId: ticket.tenantId, requesterId: ticket.requesterId,
      subject: ticket.subject, category: ticket.category, channel: ticket.channel,
      priority: ticket.priority, status: ticket.status,
      assigneeId: ticket.assigneeId, team: ticket.team, tags: [...ticket.tags],
      createdAt: iso(ticket.createdAtMs), updatedAt: iso(ticket.updatedAtMs),
      firstResponseAt: iso(ticket.firstResponseAtMs),
      resolvedAt: iso(ticket.resolvedAtMs), closedAt: iso(ticket.closedAtMs),
      reopenCount: ticket.reopenCount, resolutionCycle: ticket.resolutionCycle,
      escalationLevel: ticket.escalationLevel, version: ticket.version,
      csat: this._csatView(ticket.csat),
      sla: this._slaView(ticket, nowMs),
      messages: ticket.messages
        .filter((m) => staff || m.visibility === "public")
        .map((m) => this._messageView(m)),
    };
    if (staff) {
      view.csatHistory = ticket.csatHistory.map((c) => this._csatView(c));
      view.events = structuredClone(ticket.events);
      view.slaPolicySnapshot = structuredClone(ticket.slaPolicySnapshot);
    }
    return view;
  }
  macroView(m) {
    return {
      id: m.id, tenantId: m.tenantId, name: m.name, body: m.body,
      visibility: m.visibility, actions: structuredClone(m.actions),
      enabled: m.enabled, version: m.version, useCount: m.useCount,
      lastUsedAt: iso(m.lastUsedAtMs), createdBy: m.createdBy,
      createdAt: iso(m.createdAtMs), updatedAt: iso(m.updatedAtMs),
    };
  }

  // ---------- SLA policy ----------
  getSlaPolicies(tenantId, actor) {
    assertActor(actor);
    const bucket = this._bucket(tenantId);
    const custom = bucket?.slaPolicies ?? null;
    return {
      tenantId, source: custom ? "tenant" : "default",
      policies: structuredClone(custom ?? DEFAULT_SLA_POLICIES),
      clock: "wall_clock", // no business-hours calendar; see sla.js
    };
  }
  /** Admin only. Applies to tickets created after the change (snapshot). */
  setSlaPolicies(tenantId, actor, policies) {
    actor = assertActor(actor);
    if (actor.role !== "admin") denied("only admins can change SLA policies");
    this.killSwitch.assertEnabled("module");
    const validated = assertSlaPolicies(policies);
    const bucket = this._bucket(tenantId, true);
    this._emit(bucket, "sla_policy_changed", { tenantId, actorId: actor.id });
    bucket.slaPolicies = validated;
    return this.getSlaPolicies(tenantId, actor);
  }
  _policiesFor(bucket) {
    return structuredClone(bucket.slaPolicies ?? DEFAULT_SLA_POLICIES);
  }

  // ---------- tickets ----------
  createTicket(tenantId, actor, input = {}) {
    actor = assertActor(actor);
    const bucket = this._bucket(tenantId, true);
    const subject = assertSubject(input.subject);
    const body = assertBody(input.body);
    const category = assertCategory(input.category ?? "general");
    const channel = assertChannel(input.channel ?? "web");
    const priority = assertPriority(input.priority ?? "normal");
    const tags = assertTags(input.tags);
    const attachments = assertAttachments(input.attachments);
    const idempotencyKey = assertIdempotencyKey(input.idempotencyKey);
    let requesterId = actor.id;
    if (input.requesterId != null) {
      requesterId = assertId("requesterId", input.requesterId);
      if (!isStaff(actor) && requesterId !== actor.id) {
        denied("requesters can only create tickets for themselves");
      }
    }
    let assigneeId = null;
    if (input.assigneeId != null) {
      this._assertStaff(actor, "assign tickets at creation");
      assigneeId = assertId("assigneeId", input.assigneeId);
    }
    const team = input.team == null ? null : assertId("team", input.team);

    // Idempotent replay returns the original ticket even while creation is
    // disabled — it creates nothing. The flag says so honestly.
    if (idempotencyKey) {
      const existingId = bucket.idempotency.get(`${requesterId}:${idempotencyKey}`);
      if (existingId) {
        const existing = bucket.tickets.get(existingId);
        return { ticket: this.ticketView(existing, actor), deduplicated: true };
      }
    }
    this.killSwitch.assertEnabled("ticketCreate");

    const nowMs = this.now();
    const ticket = {
      id: randomUUID(), tenantId, requesterId, subject, category, channel,
      priority, status: "new", assigneeId, team, tags,
      createdAtMs: nowMs, updatedAtMs: nowMs,
      firstResponseAtMs: null, resolvedAtMs: null, closedAtMs: null,
      reopenCount: 0, lastReopenedAtMs: null, resolutionCycle: 1,
      pausedMs: 0, pauseStartedAtMs: null,
      escalationLevel: 0, escalatedAtMs: null,
      slaBreachNotified: { firstResponse: false, resolution: false },
      slaPolicySnapshot: this._policiesFor(bucket),
      csat: null, csatHistory: [], messages: [], events: [],
      idempotencyKey, version: 1,
    };
    ticket.messages.push({
      id: randomUUID(), authorId: requesterId,
      authorRole: isStaff(actor) && requesterId !== actor.id ? "requester" : actor.role,
      visibility: "public", body, attachments, viaMacroId: null, createdAtMs: nowMs,
    });
    ticket.events.push({ type: "created", at: iso(nowMs), actorId: actor.id,
      details: { channel, category, priority, onBehalf: requesterId !== actor.id } });

    this._emit(bucket, "ticket_created",
      { tenantId, ticketId: ticket.id, actorId: actor.id, requesterId, priority });
    bucket.tickets.set(ticket.id, ticket);
    if (idempotencyKey) bucket.idempotency.set(`${requesterId}:${idempotencyKey}`, ticket.id);
    return { ticket: this.ticketView(ticket, actor, nowMs), deduplicated: false };
  }

  getTicket(tenantId, actor, ticketId) {
    actor = assertActor(actor);
    this._bucket(tenantId);
    return this.ticketView(this._visibleTicket(tenantId, actor, ticketId), actor);
  }

  listTickets(tenantId, actor, filters = {}) {
    actor = assertActor(actor);
    this._bucket(tenantId);
    const { limit, offset } = assertPagination(filters);
    const nowMs = this.now();
    let rows = this.store.tickets(tenantId);
    if (!isStaff(actor)) rows = rows.filter((t) => t.requesterId === actor.id);
    else if (filters.requesterId != null) {
      assertId("requesterId", filters.requesterId);
      rows = rows.filter((t) => t.requesterId === filters.requesterId);
    }
    if (filters.status != null) {
      assertState(filters.status);
      rows = rows.filter((t) => t.status === filters.status);
    }
    if (filters.priority != null) {
      assertPriority(filters.priority);
      rows = rows.filter((t) => t.priority === filters.priority);
    }
    if (filters.assigneeId != null) {
      rows = filters.assigneeId === "unassigned"
        ? rows.filter((t) => t.assigneeId == null)
        : rows.filter((t) => t.assigneeId === assertId("assigneeId", filters.assigneeId));
    }
    if (filters.team != null) rows = rows.filter((t) => t.team === filters.team);
    if (filters.tag != null) rows = rows.filter((t) => t.tags.includes(filters.tag));
    if (filters.breachedOnly === true) {
      rows = rows.filter((t) => ACTIVE_STATES.includes(t.status) && ticketSla(t, nowMs).breached);
    }
    if (filters.q != null) {
      if (typeof filters.q !== "string" || filters.q.length > 200) {
        fail("VALIDATION", "q must be a string <=200 chars");
      }
      const q = filters.q.toLowerCase();
      rows = rows.filter((t) => t.subject.toLowerCase().includes(q));
    }
    rows.sort((a, b) => b.createdAtMs - a.createdAtMs || a.id.localeCompare(b.id));
    const total = rows.length;
    return {
      total, limit, offset,
      tickets: rows.slice(offset, offset + limit)
        .map((t) => this.ticketView(t, actor, nowMs)),
    };
  }

  // ---------- status machine ----------
  _validateTransition(ticket, to, actor, { reason = null } = {}) {
    assertState(to);
    if (to === ticket.status) {
      conflict("INVALID_TRANSITION", `ticket is already ${to}`,
        { from: ticket.status, to });
    }
    if (!canTransition(ticket.status, to)) {
      conflict("INVALID_TRANSITION", `cannot move ticket from ${ticket.status} to ${to}`,
        { from: ticket.status, to });
    }
    if (!isStaff(actor)) {
      // Requesters may: confirm resolution (resolved->closed), reopen
      // (resolved/closed->open), withdraw their own ticket (->closed).
      const allowed = to === "closed" || to === "open";
      if (!allowed) denied(`requesters cannot move a ticket to ${to}`);
    }
    if (to === "closed" && ticket.status !== "resolved") {
      assertReason(reason, { required: true }); // closing unresolved needs a why
    }
    if (to === "open" && ticket.status === "closed") {
      const closedFor = this.now() - ticket.closedAtMs;
      if (closedFor > REOPEN_WINDOW_MS) {
        conflict("REOPEN_WINDOW_EXPIRED",
          "closed ticket is past the 14-day reopen window; open a new ticket instead",
          { closedAt: iso(ticket.closedAtMs) });
      }
    }
    return assertReason(reason);
  }

  /** Mutates status + pause/SLA bookkeeping. Caller validated + audited. */
  _commitStatus(ticket, to, actor, nowMs, reason, via = null) {
    const from = ticket.status;
    const reopening = to === "open" && (from === "resolved" || from === "closed");
    if (PAUSED_STATES.includes(from) && ticket.pauseStartedAtMs != null) {
      ticket.pausedMs += Math.max(0, nowMs - ticket.pauseStartedAtMs);
      ticket.pauseStartedAtMs = null;
    }
    if (PAUSED_STATES.includes(to)) ticket.pauseStartedAtMs = nowMs;
    if (to === "resolved") ticket.resolvedAtMs = nowMs;
    if (to === "closed") ticket.closedAtMs = nowMs;
    if (reopening) {
      // A reopened ticket's earlier CSAT no longer describes its outcome:
      // archive it (visible to staff) and require a fresh rating.
      if (ticket.csat) { ticket.csatHistory.push(ticket.csat); ticket.csat = null; }
      ticket.resolvedAtMs = null;
      ticket.closedAtMs = null;
      ticket.reopenCount += 1;
      ticket.resolutionCycle += 1;
      ticket.lastReopenedAtMs = nowMs;
      ticket.slaBreachNotified = { firstResponse: false, resolution: false };
    }
    ticket.status = to;
    ticket.updatedAtMs = nowMs;
    ticket.version += 1;
    ticket.events.push({
      type: reopening ? "reopened" : "status_changed", at: iso(nowMs),
      actorId: actor.id, details: { from, to, reason, via },
    });
    return { from, reopening };
  }

  changeStatus(tenantId, actor, ticketId, { status, reason = null, expectedVersion = null } = {}) {
    actor = assertActor(actor);
    const bucket = this._bucket(tenantId);
    const ticket = this._visibleTicket(tenantId, actor, ticketId);
    this.killSwitch.assertEnabled("module");
    this._assertVersion(ticket, expectedVersion);
    const cleanReason = this._validateTransition(ticket, status, actor, { reason });
    const nowMs = this.now();
    const reopening = status === "open" &&
      (ticket.status === "resolved" || ticket.status === "closed");
    this._emit(bucket, reopening ? "ticket_reopened" : "ticket_status_changed",
      { tenantId, ticketId, actorId: actor.id, from: ticket.status, to: status, reason: cleanReason });
    this._commitStatus(ticket, status, actor, nowMs, cleanReason);
    return this.ticketView(ticket, actor, nowMs);
  }

  // ---------- replies & notes ----------
  /**
   * Public reply. Side effects are explicit and event-logged, never silent:
   *  - first public STAFF reply stamps firstResponseAt (SLA) and moves
   *    new -> open;
   *  - requester reply while pending_customer moves it back to open;
   *  - replying to a resolved ticket reopens it (either side);
   *  - requester reply to a closed ticket reopens within the window,
   *    staff must reopen explicitly first (TICKET_CLOSED).
   */
  reply(tenantId, actor, ticketId, { body, attachments = null, expectedVersion = null } = {}) {
    actor = assertActor(actor);
    const bucket = this._bucket(tenantId);
    const ticket = this._visibleTicket(tenantId, actor, ticketId);
    this.killSwitch.assertEnabled("module");
    this._assertVersion(ticket, expectedVersion);
    const cleanBody = assertBody(body);
    const cleanAttachments = assertAttachments(attachments);

    let nextStatus = null;
    if (ticket.status === "closed") {
      if (isStaff(actor)) {
        conflict("TICKET_CLOSED", "ticket is closed; reopen it before replying");
      }
      this._validateTransition(ticket, "open", actor);
      nextStatus = "open";
    } else if (ticket.status === "resolved") {
      nextStatus = "open";
    } else if (!isStaff(actor) && ticket.status === "pending_customer") {
      nextStatus = "open";
    } else if (isStaff(actor) && ticket.status === "new") {
      nextStatus = "open";
    }

    const nowMs = this.now();
    this._emit(bucket, "ticket_replied",
      { tenantId, ticketId, actorId: actor.id, authorRole: actor.role, nextStatus });
    if (nextStatus) {
      const from = ticket.status;
      this._commitStatus(ticket, nextStatus, actor, nowMs,
        from === "new" ? null : "reply", "reply");
    }
    ticket.messages.push({
      id: randomUUID(), authorId: actor.id, authorRole: actor.role,
      visibility: "public", body: cleanBody, attachments: cleanAttachments,
      viaMacroId: null, createdAtMs: nowMs,
    });
    if (isStaff(actor) && ticket.firstResponseAtMs == null) {
      ticket.firstResponseAtMs = nowMs;
    }
    ticket.updatedAtMs = nowMs;
    ticket.version += 1;
    return this.ticketView(ticket, actor, nowMs);
  }

  /** Internal note: staff only, never visible to the requester, never an SLA response. */
  addNote(tenantId, actor, ticketId, { body, attachments = null } = {}) {
    actor = assertActor(actor);
    this._assertStaff(actor, "add internal notes");
    const bucket = this._bucket(tenantId);
    const ticket = this._ticket(tenantId, ticketId);
    this.killSwitch.assertEnabled("module");
    const cleanBody = assertBody(body);
    const cleanAttachments = assertAttachments(attachments);
    const nowMs = this.now();
    this._emit(bucket, "ticket_note_added", { tenantId, ticketId, actorId: actor.id });
    ticket.messages.push({
      id: randomUUID(), authorId: actor.id, authorRole: actor.role,
      visibility: "internal", body: cleanBody, attachments: cleanAttachments,
      viaMacroId: null, createdAtMs: nowMs,
    });
    ticket.updatedAtMs = nowMs;
    ticket.version += 1;
    return this.ticketView(ticket, actor, nowMs);
  }

  // ---------- assignment / priority / tags / escalation ----------
  assign(tenantId, actor, ticketId, { assigneeId = undefined, team = undefined, expectedVersion = null } = {}) {
    actor = assertActor(actor);
    this._assertStaff(actor, "assign tickets");
    const bucket = this._bucket(tenantId);
    const ticket = this._ticket(tenantId, ticketId);
    this.killSwitch.assertEnabled("module");
    this._assertVersion(ticket, expectedVersion);
    if (ticket.status === "closed") conflict("TICKET_CLOSED", "cannot assign a closed ticket");
    if (assigneeId === undefined && team === undefined) {
      fail("VALIDATION", "provide assigneeId and/or team (null clears)");
    }
    const nextAssignee = assigneeId === undefined ? ticket.assigneeId
      : assigneeId === null ? null : assertId("assigneeId", assigneeId);
    const nextTeam = team === undefined ? ticket.team
      : team === null ? null : assertId("team", team);
    const nowMs = this.now();
    this._emit(bucket, "ticket_assigned",
      { tenantId, ticketId, actorId: actor.id, assigneeId: nextAssignee, team: nextTeam });
    ticket.assigneeId = nextAssignee;
    ticket.team = nextTeam;
    // Picking up a new ticket is starting work on it: new -> open.
    if (ticket.status === "new" && nextAssignee != null) {
      this._commitStatus(ticket, "open", actor, nowMs, null, "assign");
    }
    ticket.updatedAtMs = nowMs;
    ticket.version += 1;
    return this.ticketView(ticket, actor, nowMs);
  }

  setPriority(tenantId, actor, ticketId, { priority, reason = null, expectedVersion = null } = {}) {
    actor = assertActor(actor);
    this._assertStaff(actor, "change ticket priority");
    const bucket = this._bucket(tenantId);
    const ticket = this._ticket(tenantId, ticketId);
    this.killSwitch.assertEnabled("module");
    this._assertVersion(ticket, expectedVersion);
    assertPriority(priority);
    if (ticket.status === "closed") conflict("TICKET_CLOSED", "cannot reprioritise a closed ticket");
    if (priority === ticket.priority) {
      conflict("VALIDATION", `ticket priority is already ${priority}`);
    }
    // Lowering priority loosens the SLA: it must be justified on the record.
    const lowering = PRIORITIES.indexOf(priority) < PRIORITIES.indexOf(ticket.priority);
    const cleanReason = assertReason(reason, { required: lowering });
    const nowMs = this.now();
    this._emit(bucket, "ticket_priority_changed",
      { tenantId, ticketId, actorId: actor.id, from: ticket.priority, to: priority, reason: cleanReason });
    ticket.priority = priority;
    ticket.slaBreachNotified = { firstResponse: false, resolution: false };
    ticket.events.push({ type: "priority_changed", at: iso(nowMs), actorId: actor.id,
      details: { to: priority, reason: cleanReason } });
    ticket.updatedAtMs = nowMs;
    ticket.version += 1;
    return this.ticketView(ticket, actor, nowMs);
  }

  setTags(tenantId, actor, ticketId, { tags } = {}) {
    actor = assertActor(actor);
    this._assertStaff(actor, "change ticket tags");
    const bucket = this._bucket(tenantId);
    const ticket = this._ticket(tenantId, ticketId);
    this.killSwitch.assertEnabled("module");
    const clean = assertTags(tags);
    const nowMs = this.now();
    this._emit(bucket, "ticket_tags_changed", { tenantId, ticketId, actorId: actor.id, tags: clean });
    ticket.tags = clean;
    ticket.updatedAtMs = nowMs;
    ticket.version += 1;
    return this.ticketView(ticket, actor, nowMs);
  }

  /**
   * Escalate: priority one step up (urgent stays urgent — the escalation
   * level still rises, so repeated escalation is visible, not a no-op
   * pretending to work) with a mandatory reason. SLA re-targets from the
   * creation snapshot at the new priority; an instant breach is reported.
   */
  escalate(tenantId, actor, ticketId, { reason } = {}) {
    actor = assertActor(actor);
    this._assertStaff(actor, "escalate tickets");
    const bucket = this._bucket(tenantId);
    const ticket = this._ticket(tenantId, ticketId);
    this.killSwitch.assertEnabled("module");
    const cleanReason = assertReason(reason, { required: true });
    if (!ACTIVE_STATES.includes(ticket.status)) {
      conflict("INVALID_TRANSITION", `cannot escalate a ${ticket.status} ticket`);
    }
    const nowMs = this.now();
    const from = ticket.priority;
    const to = escalatedPriority(from);
    this._emit(bucket, "ticket_escalated",
      { tenantId, ticketId, actorId: actor.id, from, to, reason: cleanReason });
    ticket.priority = to;
    ticket.escalationLevel += 1;
    ticket.escalatedAtMs = nowMs;
    ticket.slaBreachNotified = { firstResponse: false, resolution: false };
    ticket.events.push({ type: "escalated", at: iso(nowMs), actorId: actor.id,
      details: { from, to, level: ticket.escalationLevel, reason: cleanReason } });
    ticket.updatedAtMs = nowMs;
    ticket.version += 1;
    return this.ticketView(ticket, actor, nowMs);
  }

  // ---------- macros ----------
  _assertMacroActions(actions) {
    if (actions == null) return {};
    if (typeof actions !== "object" || Array.isArray(actions)) {
      fail("VALIDATION", "macro actions must be an object");
    }
    const allowed = ["setStatus", "setPriority", "addTags", "assignToSelf", "team"];
    for (const k of Object.keys(actions)) {
      if (!allowed.includes(k)) fail("VALIDATION", `unknown macro action: ${k}`);
    }
    const out = {};
    if (actions.setStatus != null) out.setStatus = assertState(actions.setStatus);
    if (actions.setPriority != null) out.setPriority = assertPriority(actions.setPriority);
    if (actions.addTags != null) out.addTags = assertTags(actions.addTags);
    if (actions.assignToSelf != null) {
      if (typeof actions.assignToSelf !== "boolean") {
        fail("VALIDATION", "macro action assignToSelf must be boolean");
      }
      out.assignToSelf = actions.assignToSelf;
    }
    if (actions.team != null) out.team = assertId("actions.team", actions.team);
    return out;
  }

  createMacro(tenantId, actor, input = {}) {
    actor = assertActor(actor);
    this._assertStaff(actor, "create macros");
    const bucket = this._bucket(tenantId, true);
    this.killSwitch.assertEnabled("macros");
    const name = assertMacroName(input.name);
    const body = assertMacroBody(input.body);
    const visibility = assertVisibility(input.visibility ?? "public");
    const actions = this._assertMacroActions(input.actions);
    const clash = this.store.macros(tenantId)
      .some((m) => m.deletedAtMs == null && m.name.toLowerCase() === name.toLowerCase());
    if (clash) conflict("MACRO_NAME_TAKEN", `a macro named "${name}" already exists in this tenant`);
    const nowMs = this.now();
    const macro = {
      id: randomUUID(), tenantId, name, body, visibility, actions,
      enabled: true, version: 1, useCount: 0, lastUsedAtMs: null,
      createdBy: actor.id, createdAtMs: nowMs, updatedAtMs: nowMs, deletedAtMs: null,
    };
    this._emit(bucket, "macro_created", { tenantId, macroId: macro.id, actorId: actor.id, name });
    bucket.macros.set(macro.id, macro);
    return this.macroView(macro);
  }

  listMacros(tenantId, actor, { includeDisabled = false } = {}) {
    actor = assertActor(actor);
    this._assertStaff(actor, "list macros");
    this._bucket(tenantId);
    return this.store.macros(tenantId)
      .filter((m) => m.deletedAtMs == null && (includeDisabled || m.enabled))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((m) => this.macroView(m));
  }

  updateMacro(tenantId, actor, macroId, patch = {}) {
    actor = assertActor(actor);
    this._assertStaff(actor, "update macros");
    const bucket = this._bucket(tenantId);
    const macro = this._macro(tenantId, macroId);
    this.killSwitch.assertEnabled("macros");
    const next = { ...macro };
    if (patch.name != null) {
      next.name = assertMacroName(patch.name);
      const clash = this.store.macros(tenantId).some((m) =>
        m.id !== macro.id && m.deletedAtMs == null &&
        m.name.toLowerCase() === next.name.toLowerCase());
      if (clash) conflict("MACRO_NAME_TAKEN", `a macro named "${next.name}" already exists in this tenant`);
    }
    if (patch.body != null) next.body = assertMacroBody(patch.body);
    if (patch.visibility != null) next.visibility = assertVisibility(patch.visibility);
    if (patch.actions != null) next.actions = this._assertMacroActions(patch.actions);
    if (patch.enabled != null) {
      if (typeof patch.enabled !== "boolean") fail("VALIDATION", "enabled must be boolean");
      next.enabled = patch.enabled;
    }
    const nowMs = this.now();
    this._emit(bucket, "macro_updated", { tenantId, macroId, actorId: actor.id });
    Object.assign(macro, next, { version: macro.version + 1, updatedAtMs: nowMs });
    return this.macroView(macro);
  }

  deleteMacro(tenantId, actor, macroId) {
    actor = assertActor(actor);
    this._assertStaff(actor, "delete macros");
    const bucket = this._bucket(tenantId);
    const macro = this._macro(tenantId, macroId);
    this.killSwitch.assertEnabled("macros");
    const nowMs = this.now();
    this._emit(bucket, "macro_deleted", { tenantId, macroId, actorId: actor.id, name: macro.name });
    macro.deletedAtMs = nowMs; // soft delete: past viaMacroId refs stay honest
    macro.enabled = false;
    macro.updatedAtMs = nowMs;
    macro.version += 1;
    return { id: macro.id, deleted: true };
  }

  /**
   * Apply a macro atomically: placeholders rendered, every action
   * validated against the ticket's current state, audit hook run — only
   * then message + actions commit together. An unknown {{placeholder}}
   * fails loudly instead of sending a half-rendered canned reply.
   * A public macro on a closed ticket fails (no silent reopen); include
   * setStatus:"open" in the macro to reopen deliberately.
   */
  applyMacro(tenantId, actor, ticketId, macroId, { expectedVersion = null } = {}) {
    actor = assertActor(actor);
    this._assertStaff(actor, "apply macros");
    const bucket = this._bucket(tenantId);
    const ticket = this._ticket(tenantId, ticketId);
    const macro = this._macro(tenantId, macroId);
    this.killSwitch.assertEnabled("macros");
    this._assertVersion(ticket, expectedVersion);
    if (!macro.enabled) conflict("MACRO_DISABLED", `macro "${macro.name}" is disabled`);

    const values = {
      requester_id: ticket.requesterId, ticket_id: ticket.id,
      subject: ticket.subject, agent_id: actor.id,
      priority: ticket.priority, status: ticket.status,
    };
    const rendered = macro.body.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (whole, key) => {
      if (!(key in values)) {
        fail("UNKNOWN_PLACEHOLDER",
          `macro uses unknown placeholder {{${key}}}; known: ${MACRO_PLACEHOLDERS.join(", ")}`);
      }
      return values[key];
    });
    if (/\{\{/.test(rendered)) {
      fail("UNKNOWN_PLACEHOLDER", "macro body contains a malformed {{placeholder}}");
    }

    const a = macro.actions;
    let nextStatus = null;
    if (a.setStatus != null && a.setStatus !== ticket.status) {
      this._validateTransition(ticket, a.setStatus, actor,
        { reason: a.setStatus === "closed" && ticket.status !== "resolved"
            ? `closed via macro "${macro.name}"` : null });
      nextStatus = a.setStatus;
    } else if (macro.visibility === "public" && ticket.status === "closed") {
      conflict("TICKET_CLOSED",
        "cannot send a public macro reply to a closed ticket; reopen it or use a macro with setStatus open");
    } else if (macro.visibility === "public" && ticket.status === "resolved" && a.setStatus == null) {
      nextStatus = "open"; // same rule as a manual public reply
    } else if (macro.visibility === "public" && ticket.status === "new" && a.setStatus == null) {
      nextStatus = "open";
    }

    const nowMs = this.now();
    this._emit(bucket, "macro_applied",
      { tenantId, ticketId, macroId, actorId: actor.id, nextStatus });
    if (nextStatus) {
      this._commitStatus(ticket, nextStatus, actor, nowMs,
        nextStatus === "closed" ? `closed via macro "${macro.name}"` : null, "macro");
    }
    ticket.messages.push({
      id: randomUUID(), authorId: actor.id, authorRole: actor.role,
      visibility: macro.visibility, body: rendered, attachments: [],
      viaMacroId: macro.id, createdAtMs: nowMs,
    });
    if (macro.visibility === "public" && ticket.firstResponseAtMs == null) {
      ticket.firstResponseAtMs = nowMs;
    }
    if (a.setPriority != null) ticket.priority = a.setPriority;
    if (a.addTags?.length) {
      ticket.tags = [...new Set([...ticket.tags, ...a.addTags])].slice(0, 20);
    }
    if (a.assignToSelf) ticket.assigneeId = actor.id;
    if (a.team != null) ticket.team = a.team;
    ticket.events.push({ type: "macro_applied", at: iso(nowMs), actorId: actor.id,
      details: { macroId, macroName: macro.name, macroVersion: macro.version } });
    ticket.updatedAtMs = nowMs;
    ticket.version += 1;
    macro.useCount += 1;
    macro.lastUsedAtMs = nowMs;
    return this.ticketView(ticket, actor, nowMs);
  }

  // ---------- CSAT ----------
  /**
   * CSAT: the ticket's own requester rates 1-5 once per resolution cycle,
   * only while resolved/closed. Ratings are immutable (a second submit in
   * the same cycle is a conflict, not a silent overwrite); reopening
   * archives the rating and a fresh one may be given after re-resolution.
   */
  submitCsat(tenantId, actor, ticketId, { rating, comment = null } = {}) {
    actor = assertActor(actor);
    const bucket = this._bucket(tenantId);
    const ticket = this._visibleTicket(tenantId, actor, ticketId);
    if (isStaff(actor) || ticket.requesterId !== actor.id) {
      denied("only the ticket's requester can submit CSAT");
    }
    this.killSwitch.assertEnabled("csat");
    assertCsatRating(rating);
    const cleanComment = comment == null ? null
      : typeof comment === "string" && comment.trim().length <= 1000
        ? comment.trim() || null
        : fail("VALIDATION", "comment must be a string <=1000 chars");
    if (ticket.status !== "resolved" && ticket.status !== "closed") {
      conflict("CSAT_NOT_AVAILABLE",
        `CSAT is available after resolution; ticket is ${ticket.status}`);
    }
    if (ticket.csat) {
      conflict("CSAT_ALREADY_SUBMITTED",
        "CSAT already submitted for this resolution; ratings are immutable");
    }
    const nowMs = this.now();
    this._emit(bucket, "csat_submitted",
      { tenantId, ticketId, actorId: actor.id, rating, resolutionCycle: ticket.resolutionCycle });
    ticket.csat = {
      rating, comment: cleanComment, submittedBy: actor.id,
      resolutionCycle: ticket.resolutionCycle, submittedAtMs: nowMs,
    };
    ticket.events.push({ type: "csat_submitted", at: iso(nowMs), actorId: actor.id,
      details: { rating, resolutionCycle: ticket.resolutionCycle } });
    ticket.updatedAtMs = nowMs;
    ticket.version += 1;
    return this.ticketView(ticket, actor, nowMs);
  }

  /**
   * Honest CSAT aggregate: average/responseRate are null (not 0) when
   * there is no data to average. Denominator = tickets currently
   * resolved/closed (the ones eligible to be rated this cycle).
   */
  csatStats(tenantId, actor) {
    actor = assertActor(actor);
    this._assertStaff(actor, "read CSAT stats");
    this._bucket(tenantId);
    const tickets = this.store.tickets(tenantId);
    const rated = tickets.filter((t) => t.csat != null);
    const eligible = tickets.filter((t) => t.status === "resolved" || t.status === "closed");
    const distribution = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    for (const t of rated) distribution[t.csat.rating] += 1;
    const sum = rated.reduce((n, t) => n + t.csat.rating, 0);
    return {
      tenantId,
      ratedCount: rated.length,
      eligibleCount: eligible.length,
      average: rated.length ? Math.round((sum / rated.length) * 100) / 100 : null,
      responseRate: eligible.length
        ? Math.round((rated.length / eligible.length) * 10000) / 10000 : null,
      distribution,
    };
  }

  // ---------- stats & sweep ----------
  stats(tenantId, actor) {
    actor = assertActor(actor);
    this._assertStaff(actor, "read support stats");
    this._bucket(tenantId);
    const nowMs = this.now();
    const tickets = this.store.tickets(tenantId);
    const byStatus = Object.fromEntries(
      ["new", "open", "pending_customer", "on_hold", "resolved", "closed"]
        .map((s) => [s, tickets.filter((t) => t.status === s).length]));
    const active = tickets.filter((t) => ACTIVE_STATES.includes(t.status));
    const byPriorityActive = Object.fromEntries(
      PRIORITIES.map((p) => [p, active.filter((t) => t.priority === p).length]));
    const firstResponses = tickets.filter((t) => t.firstResponseAtMs != null)
      .map((t) => ticketSla(t, nowMs).firstResponse.elapsedMs / MIN);
    const resolutions = tickets.filter((t) => t.resolvedAtMs != null)
      .map((t) => ticketSla(t, nowMs).resolution.elapsedMs / MIN);
    const avg = (xs) => xs.length
      ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 100) / 100 : null;
    return {
      tenantId, total: tickets.length, byStatus, byPriorityActive,
      unassignedActive: active.filter((t) => t.assigneeId == null).length,
      breachedActive: active.filter((t) => ticketSla(t, nowMs).breached).length,
      avgFirstResponseMinutes: avg(firstResponses),
      avgResolutionMinutes: avg(resolutions),
      csat: this.csatStats(tenantId, actor),
    };
  }

  /**
   * Periodic sweep (host schedules it; nothing runs on a timer here):
   *  - auto-closes tickets resolved >72h ago (event-logged, reopenable);
   *  - reports SLA breached / at-risk active tickets, marking each breach
   *    notified once per leg per cycle so hosts can alert without spam.
   * Returns exactly what it did/found — no silent side effects.
   */
  sweep(tenantId, actor, { atRiskRatio = 0.2 } = {}) {
    actor = assertActor(actor);
    this._assertStaff(actor, "run the support sweep");
    const bucket = this._bucket(tenantId, true);
    this.killSwitch.assertEnabled("module");
    if (typeof atRiskRatio !== "number" || atRiskRatio < 0 || atRiskRatio > 1) {
      fail("VALIDATION", "atRiskRatio must be a number 0..1");
    }
    const nowMs = this.now();
    const tickets = this.store.tickets(tenantId);

    const toAutoClose = tickets.filter((t) =>
      t.status === "resolved" && nowMs - t.resolvedAtMs >= AUTO_CLOSE_RESOLVED_MS);
    const risks = tickets.map((t) => slaRisk(t, nowMs, atRiskRatio)).filter(Boolean);
    const newlyBreached = [];
    for (const r of risks) {
      const t = bucket.tickets.get(r.ticketId);
      for (const leg of r.legs) {
        if (leg.level === "breached" && !t.slaBreachNotified[leg.leg]) {
          newlyBreached.push({ ticketId: t.id, leg: leg.leg });
        }
      }
    }
    if (toAutoClose.length || newlyBreached.length) {
      this._emit(bucket, toAutoClose.length ? "ticket_auto_closed" : "sla_breached",
        { tenantId, actorId: actor.id,
          autoClosed: toAutoClose.map((t) => t.id), newlyBreached });
    }
    for (const t of toAutoClose) {
      this._commitStatus(t, "closed", actor, nowMs,
        "auto-closed: resolved for over 72 hours without a requester reply", "sweep");
    }
    for (const nb of newlyBreached) {
      bucket.tickets.get(nb.ticketId).slaBreachNotified[nb.leg] = true;
    }
    return {
      tenantId, at: iso(nowMs),
      autoClosed: toAutoClose.map((t) => t.id),
      breached: risks.filter((r) => r.legs.some((l) => l.level === "breached")),
      atRisk: risks.filter((r) => r.legs.every((l) => l.level === "at_risk")),
      newlyBreached,
    };
  }
}

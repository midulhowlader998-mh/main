import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DEFAULT_SLA_POLICIES, SupportService, TRANSITIONS, TICKET_STATES,
  createSupportRoutes,
} from "../index.js";

const T1 = "tenant-1";
const T2 = "tenant-2";
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const req = (id = "user-1") => ({ id, role: "requester" });
const agent = (id = "agent-1") => ({ id, role: "agent" });
const admin = (id = "admin-1") => ({ id, role: "admin" });

function makeService(over = {}) {
  let nowMs = Date.parse("2026-12-20T00:00:00Z");
  const service = new SupportService({ now: () => nowMs, ...over });
  return { service, advance: (ms) => { nowMs += ms; }, now: () => nowMs };
}
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
function newTicket(service, tenant = T1, actor = req(), input = {}) {
  return service.createTicket(tenant, actor,
    { subject: "Cannot log in", body: "Login page loops forever", ...input }).ticket;
}

test("state machine table: known states only, no self-transitions, closed only reopens", () => {
  assert.deepEqual(Object.keys(TRANSITIONS).sort(), [...TICKET_STATES].sort());
  for (const [from, tos] of Object.entries(TRANSITIONS)) {
    assert.ok(!tos.includes(from), from);
    for (const to of tos) assert.ok(TICKET_STATES.includes(to), `${from}->${to}`);
  }
  assert.deepEqual(TRANSITIONS.closed, ["open"]);
  assert.deepEqual(TRANSITIONS.resolved, ["open", "closed"]);
});

test("create + lifecycle: new -> open on agent reply, resolve, close, CSAT", () => {
  const { service, advance } = makeService();
  const t = newTicket(service);
  assert.equal(t.status, "new");
  assert.equal(t.priority, "normal");
  assert.equal(t.sla.firstResponse.targetMinutes, 240);
  assert.equal(t.sla.firstResponse.state, "pending");

  advance(30 * MIN);
  const replied = service.reply(T1, agent(), t.id, { body: "Looking into it" });
  assert.equal(replied.status, "open");
  assert.equal(replied.sla.firstResponse.state, "met");
  assert.equal(replied.sla.firstResponse.elapsedMs, 30 * MIN);

  advance(HOUR);
  const resolved = service.changeStatus(T1, agent(), t.id, { status: "resolved" });
  assert.equal(resolved.sla.resolution.state, "met");

  const rated = service.submitCsat(T1, req(), t.id, { rating: 5, comment: "fast" });
  assert.equal(rated.csat.rating, 5);
  const closed = service.changeStatus(T1, req(), t.id, { status: "closed" });
  assert.equal(closed.status, "closed");
  assert.equal(closed.csat.rating, 5);
});

test("invalid transitions and role limits are refused, state unchanged", () => {
  const { service } = makeService();
  const t = newTicket(service);
  assert.equal(code(() => service.changeStatus(T1, agent(), t.id, { status: "new" })),
    "INVALID_TRANSITION");
  assert.equal(code(() => service.changeStatus(T1, req(), t.id, { status: "pending_customer" })),
    "PERMISSION_DENIED");
  assert.equal(code(() => service.changeStatus(T1, agent(), t.id, { status: "closed" })),
    "REASON_REQUIRED"); // closing unresolved needs a reason
  assert.equal(code(() => service.changeStatus(T1, agent(), t.id, { status: "bogus" })),
    "INVALID_STATUS");
  const closed = service.changeStatus(T1, agent(), t.id,
    { status: "closed", reason: "duplicate of another ticket" });
  assert.equal(closed.sla.resolution.state, "not_applicable"); // never fake "met"
  assert.equal(code(() => service.changeStatus(T1, agent(), t.id, { status: "resolved" })),
    "INVALID_TRANSITION");
  assert.equal(service.getTicket(T1, agent(), t.id).status, "closed");
});

test("tenant isolation: cross-tenant ticket/macro/stats are invisible", () => {
  const { service } = makeService();
  const t = newTicket(service, T1);
  const macro = service.createMacro(T1, agent(), { name: "Greeting", body: "Hello!" });
  assert.equal(code(() => service.getTicket(T2, agent(), t.id)), "NOT_FOUND");
  assert.equal(code(() => service.reply(T2, agent(), t.id, { body: "hi" })), "NOT_FOUND");
  assert.equal(code(() => service.applyMacro(T2, agent(), t.id, macro.id)), "NOT_FOUND");
  assert.equal(service.listTickets(T2, agent()).total, 0);
  assert.equal(service.listMacros(T2, agent()).length, 0);
  assert.equal(service.stats(T2, agent()).total, 0);
  // Same macro name in another tenant is an unrelated macro.
  const m2 = service.createMacro(T2, agent(), { name: "Greeting", body: "Hola" });
  assert.notEqual(m2.id, macro.id);
});

test("requester isolation + internal notes never leak to requester", () => {
  const { service } = makeService();
  const t = newTicket(service, T1, req("user-1"));
  service.addNote(T1, agent(), t.id, { body: "internal: check billing flag" });
  service.reply(T1, agent(), t.id, { body: "public answer" });

  const mine = service.getTicket(T1, req("user-1"), t.id);
  assert.equal(mine.messages.length, 2); // own + public reply, no note
  assert.ok(mine.messages.every((m) => m.visibility === "public"));
  assert.equal(mine.events, undefined);
  assert.equal(mine.slaPolicySnapshot, undefined);

  assert.equal(code(() => service.getTicket(T1, req("user-2"), t.id)), "NOT_FOUND");
  assert.equal(service.listTickets(T1, req("user-2")).total, 0);
  assert.equal(code(() => service.addNote(T1, req("user-1"), t.id, { body: "x" })),
    "PERMISSION_DENIED");
  const staff = service.getTicket(T1, agent(), t.id);
  assert.equal(staff.messages.length, 3);
});

test("SLA breach: first response and resolution, wall-clock targets", () => {
  const { service, advance } = makeService();
  const t = newTicket(service, T1, req(), { priority: "urgent" }); // 15m / 240m
  advance(16 * MIN);
  let view = service.getTicket(T1, agent(), t.id);
  assert.equal(view.sla.firstResponse.state, "breached");
  assert.equal(view.sla.breached, true);
  assert.ok(view.sla.firstResponse.remainingMs < 0);
  advance(4 * HOUR);
  view = service.getTicket(T1, agent(), t.id);
  assert.equal(view.sla.resolution.state, "breached");
  const late = service.changeStatus(T1, agent(), t.id, { status: "resolved" });
  assert.equal(late.sla.resolution.state, "breached"); // late stays late
});

test("SLA clock pauses in pending_customer and on_hold, due time shifts", () => {
  const { service, advance } = makeService();
  const t = newTicket(service, T1, req(), { priority: "high" }); // 60m / 480m
  advance(30 * MIN);
  service.reply(T1, agent(), t.id, { body: "please send a screenshot" }); // met at 30m
  service.changeStatus(T1, agent(), t.id, { status: "pending_customer" });
  advance(10 * HOUR); // paused: must not breach resolution (480m)
  let view = service.getTicket(T1, agent(), t.id);
  assert.equal(view.sla.clockPaused, true);
  assert.equal(view.sla.resolution.state, "paused");
  assert.equal(view.sla.pausedMs, 10 * HOUR);

  // Requester reply unpauses and reopens automatically.
  const back = service.reply(T1, req(), t.id, { body: "screenshot attached" });
  assert.equal(back.status, "open");
  assert.equal(back.sla.clockPaused, false);
  advance(7 * HOUR); // elapsed unpaused = 30m + 7h = 450m < 480m
  view = service.getTicket(T1, agent(), t.id);
  assert.equal(view.sla.resolution.state, "pending");
  advance(HOUR); // 510m unpaused > 480m
  assert.equal(service.getTicket(T1, agent(), t.id).sla.resolution.state, "breached");
});

test("internal note and requester message never count as first response", () => {
  const { service, advance } = makeService();
  const t = newTicket(service, T1, req(), { priority: "urgent" });
  advance(5 * MIN);
  service.addNote(T1, agent(), t.id, { body: "investigating" });
  service.reply(T1, req(), t.id, { body: "any update?" });
  assert.equal(service.getTicket(T1, agent(), t.id).firstResponseAt, null);
  advance(20 * MIN);
  const r = service.reply(T1, agent(), t.id, { body: "on it" });
  assert.equal(r.sla.firstResponse.state, "breached"); // 25m > 15m, honestly
});

test("reopen: reply reopens resolved, CSAT archived, SLA clock resumes from creation", () => {
  const { service, advance } = makeService();
  const t = newTicket(service);
  service.reply(T1, agent(), t.id, { body: "fixed" });
  service.changeStatus(T1, agent(), t.id, { status: "resolved" });
  service.submitCsat(T1, req(), t.id, { rating: 2 });
  advance(HOUR);
  const reopened = service.reply(T1, req(), t.id, { body: "still broken" });
  assert.equal(reopened.status, "open");
  assert.equal(reopened.reopenCount, 1);
  assert.equal(reopened.resolutionCycle, 2);
  assert.equal(reopened.csat, null);
  assert.equal(reopened.resolvedAt, null);
  const staff = service.getTicket(T1, agent(), t.id);
  assert.equal(staff.csatHistory.length, 1);
  assert.equal(staff.csatHistory[0].rating, 2);
  // Can rate again after re-resolution.
  service.changeStatus(T1, agent(), t.id, { status: "resolved" });
  assert.equal(service.submitCsat(T1, req(), t.id, { rating: 4 }).csat.rating, 4);
});

test("closed reopen window: 14 days, then REOPEN_WINDOW_EXPIRED", () => {
  const { service, advance } = makeService();
  const t = newTicket(service);
  service.changeStatus(T1, agent(), t.id, { status: "resolved" });
  service.changeStatus(T1, agent(), t.id, { status: "closed" });
  advance(13 * DAY);
  assert.equal(service.changeStatus(T1, req(), t.id, { status: "open" }).status, "open");
  service.changeStatus(T1, agent(), t.id, { status: "resolved" });
  service.changeStatus(T1, agent(), t.id, { status: "closed" });
  advance(15 * DAY);
  assert.equal(code(() => service.changeStatus(T1, req(), t.id, { status: "open" })),
    "REOPEN_WINDOW_EXPIRED");
  assert.equal(code(() => service.reply(T1, req(), t.id, { body: "hello?" })),
    "REOPEN_WINDOW_EXPIRED");
  assert.equal(code(() => service.reply(T1, agent(), t.id, { body: "hello" })),
    "TICKET_CLOSED");
});

test("assignment picks up new ticket; priority lowering needs reason; escalation", () => {
  const { service, advance } = makeService();
  const t = newTicket(service, T1, req(), { priority: "normal" });
  const assigned = service.assign(T1, agent(), t.id, { assigneeId: "agent-9", team: "billing" });
  assert.equal(assigned.status, "open");
  assert.equal(assigned.assigneeId, "agent-9");
  assert.equal(code(() => service.setPriority(T1, agent(), t.id, { priority: "low" })),
    "REASON_REQUIRED");
  assert.equal(code(() => service.assign(T1, req(), t.id, { assigneeId: "x" })),
    "PERMISSION_DENIED");

  advance(3 * HOUR); // normal resolution 1440m fine; urgent 240m still fine
  const esc = service.escalate(T1, agent(), t.id, { reason: "customer is blocked" });
  assert.equal(esc.priority, "high");
  assert.equal(esc.escalationLevel, 1);
  const esc2 = service.escalate(T1, agent(), t.id, { reason: "still blocked" });
  assert.equal(esc2.priority, "urgent");
  assert.equal(esc2.sla.resolution.targetMinutes, 240);
  const esc3 = service.escalate(T1, agent(), t.id, { reason: "exec escalation" });
  assert.equal(esc3.priority, "urgent"); // stays, but level rises visibly
  assert.equal(esc3.escalationLevel, 3);
  assert.equal(code(() => service.escalate(T1, agent(), t.id, {})), "REASON_REQUIRED");
});

test("macros: placeholders, actions atomically, unknown placeholder fails clean", () => {
  const { service } = makeService();
  const t = newTicket(service, T1, req("user-7"));
  const macro = service.createMacro(T1, agent(), {
    name: "Ask for logs",
    body: "Hi {{requester_id}}, please attach logs for {{subject}}.",
    actions: { setStatus: "pending_customer", addTags: ["needs-logs"], assignToSelf: true },
  });
  const applied = service.applyMacro(T1, agent("agent-3"), t.id, macro.id);
  assert.equal(applied.status, "pending_customer");
  assert.equal(applied.assigneeId, "agent-3");
  assert.deepEqual(applied.tags, ["needs-logs"]);
  const msg = applied.messages.at(-1);
  assert.equal(msg.body, "Hi user-7, please attach logs for Cannot log in.");
  assert.equal(msg.viaMacroId, macro.id);
  assert.ok(applied.firstResponseAt); // public macro = first response
  assert.equal(service.listMacros(T1, agent())[0].useCount, 1);

  const bad = service.createMacro(T1, agent(),
    { name: "Bad", body: "Hello {{customer_name}}" });
  const before = service.getTicket(T1, agent(), t.id);
  assert.equal(code(() => service.applyMacro(T1, agent(), t.id, bad.id)),
    "UNKNOWN_PLACEHOLDER");
  const after = service.getTicket(T1, agent(), t.id);
  assert.equal(after.messages.length, before.messages.length); // nothing half-applied
  assert.equal(after.version, before.version);

  assert.equal(code(() => service.createMacro(T1, agent(),
    { name: "ask for logs", body: "x" })), "MACRO_NAME_TAKEN");
  assert.equal(code(() => service.createMacro(T1, req(), { name: "Nope", body: "x" })),
    "PERMISSION_DENIED");
  service.updateMacro(T1, agent(), macro.id, { enabled: false });
  assert.equal(code(() => service.applyMacro(T1, agent(), t.id, macro.id)), "MACRO_DISABLED");
  assert.equal(service.listMacros(T1, agent()).some((m) => m.id === macro.id), false);
  service.deleteMacro(T1, agent(), macro.id);
  assert.equal(code(() => service.applyMacro(T1, agent(), t.id, macro.id)), "NOT_FOUND");
});

test("internal macro does not count as first response and stays hidden", () => {
  const { service } = makeService();
  const t = newTicket(service);
  const macro = service.createMacro(T1, agent(), {
    name: "Escalation note", body: "Escalating internally", visibility: "internal",
    actions: { setPriority: "high" },
  });
  const applied = service.applyMacro(T1, agent(), t.id, macro.id);
  assert.equal(applied.priority, "high");
  assert.equal(applied.firstResponseAt, null);
  assert.equal(service.getTicket(T1, req(), t.id).messages.length, 1);
});

test("CSAT rules: only requester, only after resolution, immutable, honest stats", () => {
  const { service } = makeService();
  const empty = service.csatStats(T1, agent());
  assert.equal(empty.average, null); // not 0: no data is not a 0 rating
  assert.equal(empty.responseRate, null);

  const t = newTicket(service);
  assert.equal(code(() => service.submitCsat(T1, req(), t.id, { rating: 5 })),
    "CSAT_NOT_AVAILABLE");
  service.changeStatus(T1, agent(), t.id, { status: "resolved" });
  assert.equal(code(() => service.submitCsat(T1, agent(), t.id, { rating: 5 })),
    "PERMISSION_DENIED");
  assert.equal(code(() => service.submitCsat(T1, req("user-2"), t.id, { rating: 5 })),
    "NOT_FOUND");
  assert.equal(code(() => service.submitCsat(T1, req(), t.id, { rating: 6 })),
    "INVALID_RATING");
  assert.equal(code(() => service.submitCsat(T1, req(), t.id, { rating: 4.5 })),
    "INVALID_RATING");
  service.submitCsat(T1, req(), t.id, { rating: 4 });
  assert.equal(code(() => service.submitCsat(T1, req(), t.id, { rating: 1 })),
    "CSAT_ALREADY_SUBMITTED");

  const t2 = newTicket(service, T1, req("user-2"), { subject: "Billing question" });
  service.changeStatus(T1, agent(), t2.id, { status: "resolved" });
  const stats = service.csatStats(T1, agent());
  assert.equal(stats.ratedCount, 1);
  assert.equal(stats.eligibleCount, 2);
  assert.equal(stats.average, 4);
  assert.equal(stats.responseRate, 0.5);
  assert.deepEqual(stats.distribution, { 1: 0, 2: 0, 3: 0, 4: 1, 5: 0 });
});

test("idempotent create dedupes per tenant+requester and says so", () => {
  const { service } = makeService();
  const first = service.createTicket(T1, req(),
    { subject: "Help", body: "please", idempotencyKey: "retry-key-1" });
  const retry = service.createTicket(T1, req(),
    { subject: "Help", body: "please", idempotencyKey: "retry-key-1" });
  assert.equal(first.deduplicated, false);
  assert.equal(retry.deduplicated, true);
  assert.equal(retry.ticket.id, first.ticket.id);
  assert.equal(service.listTickets(T1, agent()).total, 1);
  // Same key, different requester/tenant = different ticket.
  const other = service.createTicket(T1, req("user-2"),
    { subject: "Help", body: "please", idempotencyKey: "retry-key-1" });
  assert.equal(other.deduplicated, false);
  const otherTenant = service.createTicket(T2, req(),
    { subject: "Help", body: "please", idempotencyKey: "retry-key-1" });
  assert.equal(otherTenant.deduplicated, false);
});

test("kill-switch: reads stay, writes blocked per flag, reason required", () => {
  const { service } = makeService();
  const t = newTicket(service);
  const macro = service.createMacro(T1, agent(), { name: "Macro one", body: "hi" });
  assert.equal(code(() => service.setKillSwitch("ticketCreate", false, { by: "ops" })),
    "REASON_REQUIRED");
  service.setKillSwitch("ticketCreate", false, { by: "ops", reason: "spam flood" });
  assert.equal(code(() => newTicket(service)), "MODULE_DISABLED");
  // Existing ticket work continues.
  assert.equal(service.reply(T1, agent(), t.id, { body: "still here" }).status, "open");
  service.setKillSwitch("ticketCreate", true, { by: "ops" });

  service.setKillSwitch("macros", false, { by: "ops", reason: "bad macro rollout" });
  assert.equal(code(() => service.applyMacro(T1, agent(), t.id, macro.id)), "MODULE_DISABLED");
  service.setKillSwitch("macros", true, { by: "ops" });

  service.setKillSwitch("module", false, { by: "ops", reason: "incident" });
  assert.equal(code(() => service.reply(T1, agent(), t.id, { body: "x" })), "MODULE_DISABLED");
  assert.equal(code(() => service.changeStatus(T1, agent(), t.id, { status: "resolved" })),
    "MODULE_DISABLED");
  // Reads never gated.
  assert.equal(service.getTicket(T1, agent(), t.id).id, t.id);
  assert.equal(service.listTickets(T1, agent()).total, 1);
  assert.equal(service.stats(T1, agent()).total, 1);
  assert.equal(service.killSwitch.snapshot().history.length, 5);
  service.setKillSwitch("module", true, { by: "ops" });
  assert.equal(service.changeStatus(T1, agent(), t.id, { status: "resolved" }).status, "resolved");
});

test("sweep: auto-close after 72h, breach/at-risk report, notified once", () => {
  const { service, advance } = makeService();
  const done = newTicket(service, T1, req(), { subject: "Done thing" });
  service.changeStatus(T1, agent(), done.id, { status: "resolved" });
  const urgent = newTicket(service, T1, req(), { subject: "Urgent thing", priority: "urgent" });
  advance(14 * MIN); // first response 15m: at risk (within 20%)
  let sweep = service.sweep(T1, agent());
  assert.deepEqual(sweep.autoClosed, []);
  assert.equal(sweep.atRisk.length, 1);
  assert.equal(sweep.atRisk[0].ticketId, urgent.id);
  advance(2 * MIN); // now breached
  sweep = service.sweep(T1, agent());
  assert.equal(sweep.breached.length, 1);
  assert.deepEqual(sweep.newlyBreached, [{ ticketId: urgent.id, leg: "firstResponse" }]);
  sweep = service.sweep(T1, agent());
  assert.deepEqual(sweep.newlyBreached, []); // no repeat alert spam
  assert.equal(sweep.breached.length, 1);   // still honestly reported

  advance(73 * HOUR);
  sweep = service.sweep(T1, agent());
  assert.deepEqual(sweep.autoClosed, [done.id]);
  assert.equal(service.getTicket(T1, agent(), done.id).status, "closed");
  assert.equal(code(() => service.sweep(T1, req())), "PERMISSION_DENIED");
});

test("SLA policy: admin-only, validated, snapshot protects in-flight tickets", () => {
  const { service } = makeService();
  const before = newTicket(service, T1, req(), { priority: "normal" });
  assert.equal(service.getSlaPolicies(T1, req()).source, "default");
  assert.equal(code(() => service.setSlaPolicies(T1, agent(), DEFAULT_SLA_POLICIES)),
    "PERMISSION_DENIED");
  assert.equal(code(() => service.setSlaPolicies(T1, admin(),
    { ...DEFAULT_SLA_POLICIES, normal: { firstResponseMinutes: 500, resolutionMinutes: 100 } })),
    "INVALID_SLA_POLICY");
  const custom = structuredClone(DEFAULT_SLA_POLICIES);
  custom.normal = { firstResponseMinutes: 30, resolutionMinutes: 300 };
  service.setSlaPolicies(T1, admin(), custom);
  assert.equal(service.getSlaPolicies(T1, req()).source, "tenant");
  const after = newTicket(service, T1, req(), { subject: "New policy ticket" });
  assert.equal(after.sla.firstResponse.targetMinutes, 30);
  assert.equal(service.getTicket(T1, agent(), before.id).sla.firstResponse.targetMinutes, 240);
  // Other tenant unaffected.
  assert.equal(service.getSlaPolicies(T2, req()).source, "default");
});

test("audit hook failure aborts the mutation (fail-closed)", () => {
  const { service } = makeService({
    onAudit: (e) => { if (e.type === "ticket_created") throw new Error("audit down"); },
  });
  assert.equal(code(() => newTicket(service)), "AUDIT_HOOK_FAILED");
  assert.equal(service.listTickets(T1, agent()).total, 0);
});

test("validation: subject/body/tags/attachments/actor, version conflict", () => {
  const { service } = makeService();
  assert.equal(code(() => service.createTicket(T1, req(), { subject: "x", body: "y" })),
    "VALIDATION");
  assert.equal(code(() => service.createTicket(T1, req(),
    { subject: "Valid subject", body: "y", priority: "critical" })), "INVALID_PRIORITY");
  assert.equal(code(() => service.createTicket(T1, req(),
    { subject: "Valid subject", body: "y", tags: ["Bad Tag"] })), "VALIDATION");
  assert.equal(code(() => service.createTicket(T1, req(),
    { subject: "Valid subject", body: "y",
      attachments: [{ name: "a.exe", sizeBytes: 10 ** 9, contentType: "application/x" }] })),
    "VALIDATION");
  assert.equal(code(() => service.createTicket("bad tenant!", req(),
    { subject: "Valid subject", body: "y" })), "INVALID_TENANT");
  assert.equal(code(() => service.createTicket(T1, { id: "x", role: "superuser" },
    { subject: "Valid subject", body: "y" })), "INVALID_ACTOR_ROLE");
  assert.equal(code(() => service.createTicket(T1, req(),
    { subject: "Valid subject", body: "y", requesterId: "someone-else" })),
    "PERMISSION_DENIED");

  const t = newTicket(service);
  assert.equal(code(() => service.reply(T1, agent(), t.id,
    { body: "hi", expectedVersion: 99 })), "VERSION_CONFLICT");
  assert.equal(service.reply(T1, agent(), t.id,
    { body: "hi", expectedVersion: t.version }).status, "open");
});

test("list filters + stats are counted, averages null without data", () => {
  const { service, advance } = makeService();
  const a = newTicket(service, T1, req("user-1"), { subject: "Login broken", priority: "high", tags: ["auth"] });
  newTicket(service, T1, req("user-2"), { subject: "Invoice wrong", category: "billing" });
  service.assign(T1, agent(), a.id, { assigneeId: "agent-1" });
  assert.equal(service.listTickets(T1, agent(), { status: "new" }).total, 1);
  assert.equal(service.listTickets(T1, agent(), { tag: "auth" }).total, 1);
  assert.equal(service.listTickets(T1, agent(), { q: "invoice" }).total, 1);
  assert.equal(service.listTickets(T1, agent(), { assigneeId: "unassigned" }).total, 1);
  assert.equal(service.listTickets(T1, req("user-1")).total, 1);
  advance(2 * HOUR); // high first-response 60m breached; normal 240m not
  assert.equal(service.listTickets(T1, agent(), { breachedOnly: true }).total, 1);

  const stats = service.stats(T1, agent());
  assert.equal(stats.total, 2);
  assert.equal(stats.byStatus.open, 1);
  assert.equal(stats.breachedActive, 1);
  assert.equal(stats.avgFirstResponseMinutes, null);
  assert.equal(stats.avgResolutionMinutes, null);
  assert.equal(code(() => service.stats(T1, req())), "PERMISSION_DENIED");
});

test("routes: context actor/tenant only, body spoofing ignored, kill-switch unrouted", async () => {
  const { service } = makeService();
  const handle = createSupportRoutes(service);
  const created = await handle({
    method: "POST", path: "/support/tickets", tenantId: T1,
    actorId: "user-1", actorRole: "requester",
    body: { subject: "Via route", body: "help", tenantId: T2, actorId: "admin-1",
            actorRole: "admin", requesterId: "user-1" },
  });
  assert.equal(created.status, 201);
  assert.equal(created.body.ticket.tenantId, T1);
  assert.equal(created.body.ticket.requesterId, "user-1");
  const id = created.body.ticket.id;

  const cross = await handle({ method: "GET", path: `/support/tickets/${id}`,
    tenantId: T2, actorId: "agent-1", actorRole: "agent" });
  assert.equal(cross.status, 404);

  const note = await handle({ method: "POST", path: `/support/tickets/${id}/notes`,
    tenantId: T1, actorId: "user-1", actorRole: "requester", body: { body: "sneaky" } });
  assert.equal(note.status, 403);

  const ks = await handle({ method: "POST", path: "/support/kill-switch",
    tenantId: T1, actorId: "admin-1", actorRole: "admin", body: {} });
  assert.equal(ks.status, 403);

  const unauth = await handle({ method: "GET", path: "/support/tickets", tenantId: T1 });
  assert.equal(unauth.status, 401);
});

test("migration mirrors code vocabularies and tenant isolation", () => {
  const sql = readFileSync(new URL("../migrations/0001_support.sql", import.meta.url), "utf8");
  for (const s of TICKET_STATES) assert.ok(sql.includes(`'${s}'`), s);
  for (const table of ["support_tickets", "support_messages", "support_macros",
                       "support_csat", "support_events", "support_sla_policies"]) {
    assert.ok(sql.includes(`CREATE TABLE ${table}`), table);
    assert.match(sql, new RegExp(`ALTER TABLE ${table}\\s+ENABLE ROW LEVEL SECURITY`), table);
  }
  assert.ok(sql.includes("PRIMARY KEY (tenant_id, ticket_id, resolution_cycle)"));
  assert.ok(sql.includes("support_events_append_only"));
  const down = readFileSync(
    new URL("../migrations/0001_support.down.sql", import.meta.url), "utf8");
  assert.ok(down.includes("DROP TABLE IF EXISTS support_tickets"));
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// Real packages/db adapter over a recording fake pool: transaction
// framing, withTenant set_config and DbError wrapping are genuine,
// only the server is scripted. No live PostgreSQL is claimed.
import { createPostgresAdapter } from "../../../../../../packages/db/src/index.js";
import { PostgresSupportStore } from "../postgres-store.js";
import { SupportService } from "../service.js";
import { DEFAULT_SLA_POLICIES } from "../sla.js";

function fakeStore(script) {
  const calls = [];
  const queue = [...script];
  async function query(text, params = []) {
    calls.push({ sql: text, params });
    if (["BEGIN", "COMMIT", "ROLLBACK"].includes(text.trim()) ||
        text.includes("set_config('app.tenant_id'")) {
      return { rows: [], rowCount: 0 };
    }
    const entry = queue.shift();
    assert.ok(entry, `unscripted statement: ${text}`);
    assert.ok(text.includes(entry.match),
      `expected statement containing ${JSON.stringify(entry.match)}, got: ${text}`);
    if (entry.error) throw entry.error;
    return { rows: entry.rows ?? [], rowCount: (entry.rows ?? []).length };
  }
  const pool = {
    query,
    async connect() { return { query, release() {} }; },
    async end() {},
  };
  return { store: new PostgresSupportStore(createPostgresAdapter({ pool })), calls, queue };
}

const pgError = (code, constraint) =>
  Object.assign(new Error(`duplicate key ${constraint}`), { code, constraint });

const NOW = Date.parse("2026-12-20T10:00:00.000Z");
const AT = new Date(NOW).toISOString();
const ticket = {
  id: "tkt_1", tenantId: "ten_1", requesterId: "acc_1",
  subject: "Cannot log in", category: "account", channel: "web",
  priority: "normal", status: "new", assigneeId: null, team: null,
  tags: ["login"], createdAtMs: NOW, updatedAtMs: NOW,
  firstResponseAtMs: null, resolvedAtMs: null, closedAtMs: null,
  reopenCount: 0, lastReopenedAtMs: null, resolutionCycle: 1,
  pausedMs: 0, pauseStartedAtMs: null, escalationLevel: 0,
  escalatedAtMs: null,
  slaBreachNotified: { firstResponse: false, resolution: false },
  slaPolicySnapshot: structuredClone(DEFAULT_SLA_POLICIES),
  csat: null, csatHistory: [],
  messages: [{
    id: "msg_1", authorId: "acc_1", authorRole: "requester",
    visibility: "public", body: "help", attachments: [],
    viaMacroId: null, createdAtMs: NOW,
  }],
  events: [{ type: "created", at: AT, actorId: "acc_1", details: { channel: "web" } }],
  idempotencyKey: "idem-key-1", version: 1,
};
const ticketRow = {
  tenant_id: "ten_1", id: "tkt_1", requester_id: "acc_1",
  subject: "Cannot log in", category: "account", channel: "web",
  priority: "normal", status: "new", assignee_id: null, team: null,
  tags: ["login"], created_at: new Date(NOW), updated_at: new Date(NOW),
  first_response_at: null, resolved_at: null, closed_at: null,
  reopen_count: 0, last_reopened_at: null, resolution_cycle: 1,
  paused_ms: "0", pause_started_at: null, escalation_level: 0,
  escalated_at: null,
  sla_breach_notified: { firstResponse: false, resolution: false },
  sla_policy_snapshot: structuredClone(DEFAULT_SLA_POLICIES),
  idempotency_key: "idem-key-1", version: 1,
};

test("constructor refuses a missing packages/db adapter", () => {
  assert.throws(() => new PostgresSupportStore(null), TypeError);
  assert.throws(() => new PostgresSupportStore({}), TypeError);
});

test("insertTicket writes ticket + message + event in tenant context", async () => {
  const { store, calls } = fakeStore([
    { match: "INSERT INTO support_tickets", rows: [{ id: "tkt_1" }] },
    { match: "INSERT INTO support_messages" },
    { match: "INSERT INTO support_events" },
  ]);
  const out = await store.insertTicket(ticket);
  assert.deepEqual(out, { ticketId: "tkt_1", created: true });
  assert.ok(calls.some((c) => c.sql.includes("set_config('app.tenant_id'") &&
    c.params[0] === "ten_1"));
  const insert = calls.find((c) => c.sql.includes("INSERT INTO support_tickets"));
  assert.match(insert.sql, /ON CONFLICT \(tenant_id, requester_id, idempotency_key\)/);
  assert.equal(insert.params[12], AT);
});

test("idempotent replay returns original ticket id, inserts no children", async () => {
  const { store, calls } = fakeStore([
    { match: "INSERT INTO support_tickets", rows: [] },
    { match: "SELECT id FROM support_tickets", rows: [{ id: "tkt_1" }] },
  ]);
  const out = await store.insertTicket({ ...ticket, id: "tkt_2" });
  assert.deepEqual(out, { ticketId: "tkt_1", created: false });
  assert.ok(!calls.some((c) => c.sql.includes("INSERT INTO support_messages")));
});

test("saveTicket is version-conditional; loser gets VERSION_CONFLICT", async () => {
  const { store, calls } = fakeStore([
    { match: "UPDATE support_tickets", rows: [{ id: "tkt_1" }] },
    { match: "UPDATE support_tickets", rows: [] },
    { match: "SELECT version FROM support_tickets", rows: [{ version: 3 }] },
  ]);
  const saved = await store.saveTicket({ ...ticket, version: 2, status: "open" });
  assert.equal(saved.version, 2);
  const update = calls.find((c) => c.sql.includes("UPDATE support_tickets"));
  assert.match(update.sql, /AND version = \$28/);
  assert.equal(update.params.at(-1), 1);
  await assert.rejects(store.saveTicket({ ...ticket, version: 2 }),
    (err) => err.code === "VERSION_CONFLICT" && err.details.currentVersion === 3);
});

test("macro name clash and duplicate CSAT map to domain codes", async () => {
  const macro = {
    id: "mac_1", tenantId: "ten_1", name: "Reset", body: "hi",
    visibility: "public", actions: {}, enabled: true, version: 1,
    useCount: 0, lastUsedAtMs: null, createdBy: "agent_1",
    createdAtMs: NOW, updatedAtMs: NOW, deletedAtMs: null,
  };
  const { store } = fakeStore([
    { match: "INSERT INTO support_macros",
      error: pgError("23505", "support_macros_name_idx") },
    { match: "INSERT INTO support_csat",
      error: pgError("23505", "support_csat_pkey") },
  ]);
  await assert.rejects(store.saveMacro(macro),
    (err) => err.code === "MACRO_NAME_TAKEN" && err.status === 409);
  await assert.rejects(store.insertCsat("ten_1", "tkt_1", {
    rating: 5, comment: null, submittedBy: "acc_1",
    resolutionCycle: 1, submittedAtMs: NOW,
  }), (err) => err.code === "CSAT_ALREADY_SUBMITTED");
});

test("audit append/list round-trips the _emit shape incl. extra fields", async () => {
  const { store, calls } = fakeStore([
    { match: "INSERT INTO support_audit_log" },
    { match: "FROM support_audit_log", rows: [{
      tenant_id: "ten_1", type: "ticket_created", actor_id: "acc_1",
      ticket_id: "tkt_1", details: { requesterId: "acc_1", priority: "normal" },
      created_at: new Date(NOW),
    }] },
  ]);
  await store.appendAudit({
    type: "ticket_created", at: AT, tenantId: "ten_1", ticketId: "tkt_1",
    actorId: "acc_1", requesterId: "acc_1", priority: "normal",
  });
  const insert = calls.find((c) => c.sql.includes("INSERT INTO support_audit_log"));
  assert.equal(insert.params[4],
    JSON.stringify({ requesterId: "acc_1", priority: "normal" }));
  const events = await store.listAudit("ten_1");
  assert.deepEqual(events, [{
    type: "ticket_created", at: AT, tenantId: "ten_1", ticketId: "tkt_1",
    actorId: "acc_1", requesterId: "acc_1", priority: "normal",
  }]);
});

test("hydrate loads a bucket the real SupportService can read, idempotency rebuilt", async () => {
  const { store, queue } = fakeStore([
    // loadSnapshot: tickets + children, macros (one tenant tx)
    { match: "FROM support_tickets", rows: [ticketRow] },
    { match: "FROM support_messages", rows: [{
      tenant_id: "ten_1", id: "msg_1", ticket_id: "tkt_1",
      author_id: "acc_1", author_role: "requester", visibility: "public",
      body: "help", attachments: [], via_macro_id: null,
      created_at: new Date(NOW),
    }] },
    { match: "FROM support_events", rows: [{
      ticket_id: "tkt_1", type: "created", actor_id: "acc_1",
      details: { channel: "web" }, created_at: new Date(NOW),
    }] },
    { match: "FROM support_csat", rows: [] },
    { match: "FROM support_macros", rows: [] },
    // getSlaPolicies
    { match: "FROM support_sla_policies", rows: [] },
    // listAudit
    { match: "FROM support_audit_log", rows: [] },
  ]);
  const hydrated = await store.hydrate("ten_1");
  assert.equal(queue.length, 0);
  const service = new SupportService({ store: hydrated, now: () => NOW });
  const view = service.getTicket("ten_1", { id: "acc_1", role: "requester" }, "tkt_1");
  assert.equal(view.subject, "Cannot log in");
  assert.equal(view.messages.length, 1);
  assert.equal(view.createdAt, AT);
  // Another tenant sees nothing (structural isolation).
  assert.throws(
    () => service.getTicket("ten_2", { id: "acc_1", role: "requester" }, "tkt_1"),
    (err) => err.code === "NOT_FOUND");
  assert.equal(
    hydrated.bucket("ten_1").idempotency.get("acc_1:idem-key-1"), "tkt_1");
});

test("kill-switch history hydrates latest value per flag", async () => {
  const { store } = fakeStore([
    // Adapter queries newest-first (ORDER BY id DESC) and reverses.
    { match: "FROM support_kill_switch_history", rows: [
      { flag: "ticketCreate", value: true, actor: "ops_1", reason: null,
        created_at: new Date(NOW + 1000) },
      { flag: "csat", value: false, actor: "ops_1", reason: "incident",
        created_at: new Date(NOW) },
      { flag: "ticketCreate", value: false, actor: "ops_1", reason: "incident",
        created_at: new Date(NOW) },
    ] },
  ]);
  const killSwitch = await store.hydrateKillSwitch();
  assert.equal(killSwitch.isEnabled("ticketCreate"), true);
  assert.equal(killSwitch.isEnabled("csat"), false);
  assert.equal(killSwitch.history.length, 3);
});

test("migration 0003 adds last_reopened_at", () => {
  const up = readFileSync(new URL(
    "../migrations/0003_support_pg_adapter.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0003_support_pg_adapter.down.sql", import.meta.url), "utf8");
  assert.match(up, /ADD COLUMN last_reopened_at/);
  assert.match(down, /DROP COLUMN last_reopened_at/);
});

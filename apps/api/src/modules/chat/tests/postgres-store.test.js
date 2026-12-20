import { test } from "node:test";
import assert from "node:assert/strict";
// Real packages/db adapter over a recording fake pool: transaction
// framing, withTenant set_config and DbError wrapping are genuine,
// only the server is scripted. No live PostgreSQL is claimed.
import { createPostgresAdapter } from "../../../../../../packages/db/src/index.js";
import { PostgresChatStore } from "../postgres-store.js";
import { ChatService } from "../service.js";
import { MembershipDirectory } from "../directory.js";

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
  return { store: new PostgresChatStore(createPostgresAdapter({ pool })), calls, queue };
}

const pgError = (code, constraint) =>
  Object.assign(new Error(`duplicate key ${constraint}`), { code, constraint });

const AT = "2026-12-20T10:00:00.000Z";
const conv = {
  id: "conv_1", tenantId: "ten_1", kind: "direct", name: null,
  sharedGroupId: "grp_1", directKey: "acc_1:acc_2", createdBy: "acc_1",
  createdAt: AT, archivedAt: null, archivedBy: null, lastSeq: 0,
  lastMessageAt: null,
};
const convRow = {
  id: "conv_1", tenant_id: "ten_1", kind: "direct", name: null,
  shared_group_id: "grp_1", direct_key: "acc_1:acc_2", created_by: "acc_1",
  created_at: new Date(AT), archived_at: null, archived_by: null,
  last_seq: "0", last_message_at: null,
};
const participant = (userId) => ({
  conversationId: "conv_1", tenantId: "ten_1", userId, role: "member",
  joinedAt: AT, leftAt: null, joinedSeq: 0, lastReadSeq: 0,
  lastReadAt: null, muted: false,
});
const participantRow = (userId) => ({
  conversation_id: "conv_1", tenant_id: "ten_1", user_id: userId,
  role: "member", joined_at: new Date(AT), left_at: null,
  joined_seq: "0", last_read_seq: "0", last_read_at: null, muted: false,
});
const message = {
  id: "msg_1", conversationId: "conv_1", tenantId: "ten_1", seq: 1,
  authorId: "acc_1", body: "hello", status: "visible", holdReason: null,
  clientMessageId: "cli_1", replyToId: null, createdAt: AT, visibleAt: AT,
  editedAt: null, editCount: 0, editHistory: [], deletedAt: null,
  deletedBy: null,
};
const messageRow = {
  id: "msg_1", conversation_id: "conv_1", tenant_id: "ten_1", seq: "1",
  author_id: "acc_1", body: "hello", status: "visible", hold_reason: null,
  client_message_id: "cli_1", reply_to_id: null, created_at: new Date(AT),
  visible_at: new Date(AT), edited_at: null, edit_count: 0,
  edit_history: [], deleted_at: null, deleted_by: null,
};

test("constructor refuses a missing packages/db adapter", () => {
  assert.throws(() => new PostgresChatStore(null), TypeError);
  assert.throws(() => new PostgresChatStore({}), TypeError);
});

test("insertConversation writes conversation + participants in tenant context", async () => {
  const { store, calls } = fakeStore([
    { match: "INSERT INTO chat_conversations", rows: [convRow] },
    { match: "INSERT INTO chat_participants", rows: [participantRow("acc_1")] },
    { match: "INSERT INTO chat_participants", rows: [participantRow("acc_2")] },
  ]);
  const out = await store.insertConversation(conv,
    [participant("acc_1"), participant("acc_2")]);
  assert.equal(out.created, true);
  assert.deepEqual(out.conversation, conv);
  assert.ok(calls.some((c) => c.sql.includes("set_config('app.tenant_id'") &&
    c.params[0] === "ten_1"));
});

test("duplicate direct conversation returns existing, no participant rewrite", async () => {
  const { store, calls } = fakeStore([
    { match: "INSERT INTO chat_conversations", rows: [] },
    { match: "FROM chat_conversations", rows: [convRow] },
  ]);
  const out = await store.insertConversation(conv, [participant("acc_1")]);
  assert.equal(out.created, false);
  assert.equal(out.conversation.id, "conv_1");
  assert.ok(!calls.some((c) => c.sql.includes("INSERT INTO chat_participants")));
  assert.match(calls.find((c) => c.sql.includes("INSERT INTO chat_conversations")).sql,
    /ON CONFLICT \(tenant_id, direct_key\) WHERE kind = 'direct'/);
});

test("insertMessage advances counters; client-id retry returns original", async () => {
  const { store, calls } = fakeStore([
    { match: "INSERT INTO chat_messages", rows: [messageRow] },
    { match: "UPDATE chat_conversations SET last_seq" },
    { match: "INSERT INTO chat_messages", rows: [] },
    { match: "FROM chat_messages", rows: [messageRow] },
  ]);
  const first = await store.insertMessage(message);
  assert.equal(first.created, true);
  assert.deepEqual(first.message, message);
  const retry = await store.insertMessage({ ...message, id: "msg_2", seq: 2 });
  assert.equal(retry.created, false);
  assert.equal(retry.message.id, "msg_1");
  const bumps = calls.filter((c) => c.sql.includes("SET last_seq"));
  assert.equal(bumps.length, 1);
});

test("seq collision maps to SEQ_CONFLICT", async () => {
  const { store } = fakeStore([
    { match: "INSERT INTO chat_messages",
      error: pgError("23505", "chat_messages_conversation_id_seq_key") },
  ]);
  await assert.rejects(store.insertMessage(message),
    (err) => err.code === "SEQ_CONFLICT" && err.statusCode === 409);
});

test("receipts upsert keeps first readAt; sender hold needs an actor", async () => {
  const { store, calls } = fakeStore([
    { match: "INSERT INTO chat_read_receipts", rows: [{ message_id: "msg_1" }] },
    { match: "INSERT INTO chat_read_receipts", rows: [] },
    { match: "INSERT INTO chat_sender_holds" },
    { match: "DELETE FROM chat_sender_holds" },
  ]);
  const inserted = await store.insertReceipts("ten_1", [
    { messageId: "msg_1", userId: "acc_2", readAt: AT },
    { messageId: "msg_1", userId: "acc_2", readAt: AT },
  ]);
  assert.equal(inserted, 1);
  assert.match(calls.find((c) => c.sql.includes("chat_read_receipts")).sql,
    /ON CONFLICT \(message_id, user_id\) DO NOTHING/);
  await store.setSenderHold("ten_1", "acc_9",
    { on: true, reason: "spam", createdBy: "ops_1", at: AT });
  await store.setSenderHold("ten_1", "acc_9", { on: false });
});

test("kill switch loads flags and refuses unknown flag / missing actor", async () => {
  const { store } = fakeStore([
    { match: "FROM chat_kill_switches",
      rows: [{ scope: "module", enabled: true }, { scope: "sending", enabled: false }] },
    { match: "INSERT INTO chat_kill_switches" },
  ]);
  const killSwitch = await store.loadKillSwitch();
  assert.equal(killSwitch.isEnabled("sending"), false);
  assert.equal(killSwitch.isEnabled("groups"), true);
  await assert.rejects(store.setKillSwitch("nope", false, { by: "ops_1", reason: "x" }),
    (err) => err.code === "UNKNOWN_FLAG");
  await assert.rejects(store.setKillSwitch("sending", false, { reason: "x" }),
    (err) => err.code === "ACTOR_REQUIRED");
  const rec = await store.setKillSwitch("sending", true, { by: "ops_1", at: AT });
  assert.equal(rec.value, true);
});

test("hydrate loads a tenant store the real ChatService can read", async () => {
  const empty = (match) => ({ match, rows: [] });
  const { store, queue } = fakeStore([
    { match: "FROM chat_conversations", rows: [{ ...convRow, last_seq: "1", last_message_at: new Date(AT) }] },
    { match: "FROM chat_participants",
      rows: [participantRow("acc_1"), participantRow("acc_2")] },
    { match: "FROM chat_messages", rows: [messageRow] },
    empty("FROM chat_reactions"),
    empty("FROM chat_read_receipts"),
    empty("FROM chat_blocks"),
    empty("FROM chat_reports"),
    { match: "FROM chat_sender_holds", rows: [{ user_id: "acc_9" }] },
    empty("FROM chat_audit_events"),
  ]);
  const hydrated = await store.hydrate("ten_1");
  assert.equal(queue.length, 0);
  const directory = new MembershipDirectory();
  directory.addTenantMember("ten_1", "acc_1");
  directory.addTenantMember("ten_1", "acc_2");
  const service = new ChatService({ store: hydrated, directory });
  const view = service.getConversation(
    { tenantId: "ten_1", userId: "acc_2" }, "conv_1");
  assert.deepEqual(view.participantIds, ["acc_1", "acc_2"]);
  assert.equal(view.unreadCount, 1);
  assert.ok(hydrated.senderHolds.has("ten_1:acc_9"));
});

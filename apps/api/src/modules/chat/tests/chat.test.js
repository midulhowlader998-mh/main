import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ChatService, MembershipDirectory, KillSwitch,
} from "../index.js";

// Tenant t1 (an institution): u1,u2 share community group class-9a;
// u3 is in the tenant but shares no group with u1; u4 is another tenant.
function harness(opts = {}) {
  let now = new Date("2026-12-20T04:00:00Z");
  let seq = 0;
  const directory = new MembershipDirectory();
  for (const u of ["u1", "u2", "u3", "mod"]) directory.addTenantMember("t1", u);
  directory.addTenantMember("t2", "u4");
  directory.setGroupMembers("t1", "class-9a", ["u1", "u2"]);
  const svc = new ChatService({
    directory,
    clock: () => new Date(now),
    idGen: () => `id-${++seq}`,
    ...opts,
  });
  const actor = (userId, over = {}) => ({ tenantId: "t1", userId, ...over });
  return {
    svc, directory, actor,
    advanceMs: (ms) => { now = new Date(now.getTime() + ms); },
  };
}
const code = (fn) => {
  try { fn(); } catch (e) { return e.code; }
  throw new Error("expected throw");
};

// ---- no-stranger boundary -------------------------------------------------

test("direct chat: shared tenant + shared group only, deduped", () => {
  const { svc, actor } = harness();
  const a = svc.openDirect(actor("u1"), "u2");
  assert.equal(a.created, true);
  assert.equal(a.conversation.sharedGroupId, "class-9a");
  const b = svc.openDirect(actor("u2"), "u1"); // same pair, other direction
  assert.equal(b.created, false);
  assert.equal(b.conversation.id, a.conversation.id);
});

test("direct chat refused: no shared group, cross-tenant, non-member, self", () => {
  const { svc, actor } = harness();
  assert.equal(code(() => svc.openDirect(actor("u1"), "u3")), "NO_SHARED_GROUP");
  assert.equal(code(() => svc.openDirect(actor("u1"), "u4")), "NOT_TENANT_MEMBER");
  assert.equal(code(() => svc.openDirect(actor("u1"), "ghost")), "NOT_TENANT_MEMBER");
  assert.equal(code(() => svc.openDirect(actor("u1"), "u1")), "INVALID_PEER");
  assert.equal(
    code(() => svc.openDirect({ tenantId: "t2", userId: "u1" }, "u4")),
    "NOT_TENANT_MEMBER");
});

test("directRequiresSharedGroup:false is an explicit host policy, still tenant-bound", () => {
  const { svc, actor } = harness({ directRequiresSharedGroup: false });
  assert.equal(svc.openDirect(actor("u1"), "u3").created, true);
  assert.equal(code(() => svc.openDirect(actor("u1"), "u4")), "NOT_TENANT_MEMBER");
});

test("directory refuses group members outside the tenant", () => {
  const { directory } = harness();
  assert.equal(code(() => directory.setGroupMembers("t1", "g", ["u4"])), "NOT_TENANT_MEMBER");
});

test("non-participant and cross-tenant actors cannot see a conversation exists", () => {
  const { svc, actor } = harness();
  const { conversation } = svc.openDirect(actor("u1"), "u2");
  assert.equal(code(() => svc.getConversation(actor("u3"), conversation.id)),
    "CONVERSATION_NOT_FOUND");
  assert.equal(code(() => svc.listMessages({ tenantId: "t2", userId: "u4" }, conversation.id)),
    "CONVERSATION_NOT_FOUND");
  assert.equal(code(() => svc.sendMessage(actor("u3"), conversation.id, { body: "hi" })),
    "CONVERSATION_NOT_FOUND");
});

// ---- groups -----------------------------------------------------------------

test("group: tenant members only, roles, add/remove/leave/transfer, archive", () => {
  const { svc, actor } = harness();
  assert.equal(code(() => svc.createGroup(actor("u1"), { name: "X", memberIds: ["u4"] })),
    "NOT_TENANT_MEMBER");
  const { conversation: g } = svc.createGroup(actor("u1"), { name: "Class 9A", memberIds: ["u2"] });
  assert.equal(g.participants.find((p) => p.userId === "u1").role, "owner");

  // plain member cannot add; owner can; duplicate and cross-tenant refused
  assert.equal(code(() => svc.addMember(actor("u2"), g.id, "u3")), "GROUP_ADMIN_REQUIRED");
  svc.addMember(actor("u1"), g.id, "u3");
  assert.equal(code(() => svc.addMember(actor("u1"), g.id, "u3")), "ALREADY_MEMBER");
  assert.equal(code(() => svc.addMember(actor("u1"), g.id, "u4")), "NOT_TENANT_MEMBER");

  // owner must transfer before leaving; admin cannot remove owner/admin
  assert.equal(code(() => svc.leaveGroup(actor("u1"), g.id)), "TRANSFER_OWNERSHIP_FIRST");
  svc.setMemberRole(actor("u1"), g.id, "u2", "admin");
  assert.equal(code(() => svc.removeMember(actor("u2"), g.id, "u1")), "CANNOT_REMOVE_OWNER");
  svc.removeMember(actor("u2"), g.id, "u3");
  assert.equal(code(() => svc.listMessages(actor("u3"), g.id)), "CONVERSATION_NOT_FOUND");

  svc.transferOwnership(actor("u1"), g.id, "u2");
  svc.leaveGroup(actor("u1"), g.id);
  assert.deepEqual(svc.getConversation(actor("u2"), g.id).participantIds, ["u2"]);

  // archived group is read-only
  svc.setArchived(actor("u2"), g.id, true);
  assert.equal(code(() => svc.sendMessage(actor("u2"), g.id, { body: "hi" })),
    "CONVERSATION_ARCHIVED");
  assert.equal(svc.listMessages(actor("u2"), g.id).messages.length, 0);
});

test("late joiner does not see earlier history", () => {
  const { svc, actor } = harness();
  const { conversation: g } = svc.createGroup(actor("u1"), { name: "G", memberIds: ["u2"] });
  svc.sendMessage(actor("u1"), g.id, { body: "before" });
  svc.addMember(actor("u1"), g.id, "u3");
  svc.sendMessage(actor("u1"), g.id, { body: "after" });
  assert.deepEqual(
    svc.listMessages(actor("u3"), g.id).messages.map((m) => m.body), ["after"]);
  assert.equal(svc.listConversations(actor("u3"))[0].unreadCount, 1);
});

// ---- messages: send / edit / delete / idempotency ----------------------------

test("send, reply, pagination, unread, list preview", () => {
  const { svc, actor } = harness();
  const { conversation: d } = svc.openDirect(actor("u1"), "u2");
  const m1 = svc.sendMessage(actor("u1"), d.id, { body: "  hello  " }).message;
  assert.equal(m1.body, "hello");
  assert.equal(m1.status, "visible");
  const m2 = svc.sendMessage(actor("u2"), d.id, { body: "hi", replyToId: m1.id }).message;
  assert.equal(m2.replyToId, m1.id);
  assert.equal(m2.seq, m1.seq + 1);
  assert.equal(code(() => svc.sendMessage(actor("u2"), d.id, { body: "x", replyToId: "nope" })),
    "INVALID_REPLY_TARGET");
  assert.equal(code(() => svc.sendMessage(actor("u1"), d.id, { body: "   " })), "INVALID_BODY");
  assert.equal(code(() => svc.sendMessage(actor("u1"), d.id, { body: "x".repeat(4001) })),
    "BODY_TOO_LONG");

  const page = svc.listMessages(actor("u1"), d.id, { limit: 1 });
  assert.equal(page.messages[0].id, m2.id);
  assert.equal(page.hasMore, true);
  const older = svc.listMessages(actor("u1"), d.id, { beforeSeq: page.nextBeforeSeq });
  assert.equal(older.messages[0].id, m1.id);

  const list = svc.listConversations(actor("u2"));
  assert.equal(list[0].unreadCount, 0); // u2 sent last; own + earlier auto-read
  svc.sendMessage(actor("u1"), d.id, { body: "again" });
  const list2 = svc.listConversations(actor("u2"));
  assert.equal(list2[0].unreadCount, 1);
  assert.equal(list2[0].lastMessage.body, "again");
});

test("idempotent send: retry returns original, different body conflicts", () => {
  const { svc, actor } = harness();
  const { conversation: d } = svc.openDirect(actor("u1"), "u2");
  const first = svc.sendMessage(actor("u1"), d.id, { body: "hi", clientMessageId: "c1" });
  const retry = svc.sendMessage(actor("u1"), d.id, { body: "hi", clientMessageId: "c1" });
  assert.equal(retry.created, false);
  assert.equal(retry.message.id, first.message.id);
  assert.equal(code(() =>
    svc.sendMessage(actor("u1"), d.id, { body: "changed", clientMessageId: "c1" })),
    "IDEMPOTENCY_CONFLICT");
  assert.equal(svc.listMessages(actor("u2"), d.id).messages.length, 1);
});

test("edit: author only, window, history kept for moderators; delete tombstones", () => {
  const { svc, actor, advanceMs } = harness();
  const { conversation: d } = svc.openDirect(actor("u1"), "u2");
  const m = svc.sendMessage(actor("u1"), d.id, { body: "frist" }).message;
  assert.equal(code(() => svc.editMessage(actor("u2"), m.id, "hacked")), "NOT_AUTHOR");
  const edited = svc.editMessage(actor("u1"), m.id, "first");
  assert.equal(edited.body, "first");
  assert.equal(edited.editCount, 1);
  assert.equal(edited.editHistory, undefined); // participants never see history
  advanceMs(16 * 60_000);
  assert.equal(code(() => svc.editMessage(actor("u1"), m.id, "late")), "EDIT_WINDOW_CLOSED");

  assert.equal(code(() => svc.deleteMessage(actor("u3"), m.id)), "MESSAGE_NOT_FOUND");
  const deleted = svc.deleteMessage(actor("u1"), m.id);
  assert.equal(deleted.status, "deleted");
  assert.equal(deleted.body, null);
  const seen = svc.listMessages(actor("u2"), d.id).messages[0];
  assert.equal(seen.body, null);
  assert.equal(code(() => svc.editMessage(actor("u1"), m.id, "back")), "MESSAGE_NOT_EDITABLE");
});

// ---- reactions & receipts -----------------------------------------------------

test("reactions toggle, allowlist, not on held/deleted", () => {
  const { svc, actor } = harness({ heldTerms: ["secretword"] });
  const { conversation: d } = svc.openDirect(actor("u1"), "u2");
  const m = svc.sendMessage(actor("u1"), d.id, { body: "nice" }).message;
  let view = svc.toggleReaction(actor("u2"), m.id, "👍");
  assert.deepEqual(view.reactions, { "👍": 1 });
  assert.deepEqual(view.myReactions, ["👍"]);
  view = svc.toggleReaction(actor("u2"), m.id, "👍");
  assert.deepEqual(view.reactions, {});
  assert.equal(code(() => svc.toggleReaction(actor("u2"), m.id, "🔥")), "REACTION_NOT_ALLOWED");
  assert.equal(code(() => svc.toggleReaction(actor("u3"), m.id, "👍")), "CONVERSATION_NOT_FOUND");

  const held = svc.sendMessage(actor("u1"), d.id, { body: "secretword" }).message;
  assert.equal(code(() => svc.toggleReaction(actor("u1"), held.id, "👍")), "MESSAGE_NOT_VISIBLE");
});

test("read receipts only from real mark-read, monotonic", () => {
  const { svc, actor } = harness();
  const { conversation: g } = svc.createGroup(actor("u1"), { name: "G", memberIds: ["u2", "u3"] });
  const m1 = svc.sendMessage(actor("u1"), g.id, { body: "one" }).message;
  const m2 = svc.sendMessage(actor("u1"), g.id, { body: "two" }).message;
  assert.deepEqual(svc.listMessages(actor("u1"), g.id).messages[0].readBy, []);

  const r = svc.markRead(actor("u2"), g.id, m1.seq);
  assert.equal(r.unreadCount, 1);
  let msgs = svc.listMessages(actor("u1"), g.id).messages;
  assert.deepEqual(msgs[0].readBy.map((x) => x.userId), ["u2"]);
  assert.deepEqual(msgs[1].readBy, []);

  svc.markRead(actor("u2"), g.id); // all
  svc.markRead(actor("u2"), g.id, 0); // never un-reads
  msgs = svc.listMessages(actor("u1"), g.id).messages;
  assert.equal(msgs[1].readBy.length, 1);
  assert.equal(svc.listConversations(actor("u2"))[0].unreadCount, 0);
  assert.equal(svc.listConversations(actor("u3"))[0].unreadCount, 2);
});

// ---- moderation hold ------------------------------------------------------------

test("held term: invisible to peer, author told under_review, moderator approves", () => {
  const { svc, actor } = harness({ heldTerms: ["badword"] });
  const { conversation: d } = svc.openDirect(actor("u1"), "u2");
  const sent = svc.sendMessage(actor("u1"), d.id, { body: "a BadWord here" }).message;
  assert.equal(sent.status, "held");
  assert.equal(sent.holdReason, "under_review"); // trigger not leaked to author
  assert.equal(svc.listMessages(actor("u2"), d.id).messages.length, 0);
  assert.equal(svc.listConversations(actor("u2"))[0].unreadCount, 0);
  assert.equal(svc.listConversations(actor("u2"))[0].lastMessage, null);

  const mod = actor("mod", { role: "moderator" });
  const queue = svc.listHeld(mod);
  assert.equal(queue.length, 1);
  assert.equal(queue[0].holdReason, "term_match");
  assert.equal(code(() => svc.listHeld(actor("u1"))), "MODERATOR_REQUIRED");
  assert.equal(code(() => svc.approveMessage(actor("u1"), sent.id)), "MODERATOR_REQUIRED");

  const approved = svc.approveMessage(mod, sent.id);
  assert.equal(approved.status, "visible");
  assert.equal(svc.listMessages(actor("u2"), d.id).messages.length, 1);
  assert.equal(svc.listConversations(actor("u2"))[0].unreadCount, 1);
});

test("moderator reject + manual hold + sender hold + audit", () => {
  const { svc, actor } = harness();
  const { conversation: d } = svc.openDirect(actor("u1"), "u2");
  const mod = actor("mod", { role: "moderator" });
  const m1 = svc.sendMessage(actor("u1"), d.id, { body: "spammy" }).message;
  svc.holdMessage(mod, m1.id, { reason: "review" });
  assert.equal(svc.listMessages(actor("u2"), d.id).messages.length, 0);
  const rejected = svc.rejectMessage(mod, m1.id, { reason: "spam" });
  assert.equal(rejected.status, "rejected");
  const authorView = svc.listMessages(actor("u1"), d.id).messages[0];
  assert.equal(authorView.status, "rejected");
  assert.equal(authorView.body, null);

  svc.setSenderHold(mod, "t1", "u1", true, { reason: "repeat spam" });
  const m2 = svc.sendMessage(actor("u1"), d.id, { body: "totally fine" }).message;
  assert.equal(m2.status, "held");
  svc.setSenderHold(mod, "t1", "u1", false);
  svc.approveMessage(mod, m2.id);
  assert.equal(svc.sendMessage(actor("u1"), d.id, { body: "free again" }).message.status, "visible");

  const actions = svc.listAudit(mod).map((e) => e.action);
  assert.deepEqual(actions, ["hold", "reject", "sender_hold_on", "sender_hold_off", "approve"]);
});

test("edit into a held term moves visible message into hold", () => {
  const { svc, actor } = harness({ heldTerms: ["badword"] });
  const { conversation: d } = svc.openDirect(actor("u1"), "u2");
  const m = svc.sendMessage(actor("u1"), d.id, { body: "clean" }).message;
  const edited = svc.editMessage(actor("u1"), m.id, "now badword");
  assert.equal(edited.status, "held");
  assert.equal(svc.listMessages(actor("u2"), d.id).messages.length, 0);
});

test("ops moderator is cross-tenant but audited; tenant moderator is not", () => {
  const { svc, actor } = harness();
  const { conversation: d } = svc.openDirect(actor("u1"), "u2");
  svc.sendMessage(actor("u1"), d.id, { body: "hello" });
  const ops = { tenantId: "platform", userId: "ops1", role: "ops" };
  assert.equal(svc.listMessages(ops, d.id).messages.length, 1);
  const audit = svc.listAudit(ops, "t1");
  assert.equal(audit.at(-1).action, "moderator_read");
  const foreignMod = { tenantId: "t2", userId: "u4", role: "moderator" };
  assert.equal(code(() => svc.listMessages(foreignMod, d.id)), "CONVERSATION_NOT_FOUND");
});

// ---- block & report ---------------------------------------------------------------

test("block stops direct chat both ways and hides group messages for blocker", () => {
  const { svc, actor } = harness();
  const { conversation: d } = svc.openDirect(actor("u1"), "u2");
  svc.sendMessage(actor("u1"), d.id, { body: "hi" });
  svc.blockUser(actor("u2"), "u1");
  assert.equal(code(() => svc.sendMessage(actor("u1"), d.id, { body: "more" })), "BLOCKED");
  assert.equal(code(() => svc.sendMessage(actor("u2"), d.id, { body: "reply" })), "BLOCKED");
  assert.equal(code(() => svc.blockUser(actor("u1"), "u1")), "INVALID_PEER");
  assert.deepEqual(svc.listBlocks(actor("u2")).map((b) => b.userId), ["u1"]);

  const { conversation: g } = svc.createGroup(actor("u1"), { name: "G", memberIds: ["u2", "u3"] });
  svc.sendMessage(actor("u1"), g.id, { body: "class note" });
  assert.equal(svc.listMessages(actor("u2"), g.id).messages.length, 0); // hidden for blocker
  assert.equal(svc.listMessages(actor("u3"), g.id).messages.length, 1); // visible to others
  assert.equal(svc.listConversations(actor("u2")).find((c) => c.id === g.id).unreadCount, 0);

  svc.unblockUser(actor("u2"), "u1");
  assert.equal(svc.sendMessage(actor("u1"), d.id, { body: "ok now" }).message.status, "visible");
});

test("report: dedupe, own-message refused, auto-hold at threshold, resolve", () => {
  const { svc, actor, directory } = harness({ reportAutoHoldThreshold: 2 });
  directory.addTenantMember("t1", "u5");
  const { conversation: g } = svc.createGroup(actor("u1"), { name: "G", memberIds: ["u2", "u3"] });
  const m = svc.sendMessage(actor("u1"), g.id, { body: "buy followers" }).message;
  assert.equal(code(() => svc.reportMessage(actor("u1"), m.id, { reason: "spam" })),
    "CANNOT_REPORT_OWN");
  assert.equal(code(() => svc.reportMessage(actor("u2"), m.id, { reason: "rude" })),
    "INVALID_REASON");
  const r1 = svc.reportMessage(actor("u2"), m.id, { reason: "spam" });
  assert.equal(r1.created, true);
  assert.equal(svc.reportMessage(actor("u2"), m.id, { reason: "spam" }).created, false);
  assert.equal(svc.listMessages(actor("u3"), g.id).messages[0].status, "visible");

  svc.reportMessage(actor("u3"), m.id, { reason: "spam" }); // 2nd distinct reporter
  assert.equal(svc.listMessages(actor("u3"), g.id).messages.length, 0); // auto-held
  const mod = actor("mod", { role: "moderator" });
  assert.equal(svc.listHeld(mod)[0].holdReason, "report_threshold");
  assert.equal(svc.listReports(mod).length, 2);
  const closed = svc.resolveReport(mod, r1.report.id, { status: "resolved", note: "held" });
  assert.equal(closed.status, "resolved");
  assert.equal(code(() => svc.resolveReport(mod, r1.report.id, { status: "resolved" })),
    "REPORT_ALREADY_CLOSED");
});

// ---- rate limits & kill-switch -------------------------------------------------------

test("rate limit: send window enforced with retryAfterMs, recovers after window", () => {
  const { svc, actor, advanceMs } = harness({
    rateLimits: { send: { limit: 3, windowMs: 60_000 } },
  });
  const { conversation: d } = svc.openDirect(actor("u1"), "u2");
  for (let i = 0; i < 3; i++) svc.sendMessage(actor("u1"), d.id, { body: `m${i}` });
  let err;
  try { svc.sendMessage(actor("u1"), d.id, { body: "m4" }); } catch (e) { err = e; }
  assert.equal(err.code, "RATE_LIMITED");
  assert.equal(err.statusCode, 429);
  assert.ok(err.retryAfterMs > 0 && err.retryAfterMs <= 60_000);
  // the other user has their own budget
  assert.equal(svc.sendMessage(actor("u2"), d.id, { body: "mine" }).created, true);
  advanceMs(60_001);
  assert.equal(svc.sendMessage(actor("u1"), d.id, { body: "later" }).created, true);
});

test("kill-switch: mutations fail honestly, reads still work, audit of changes", () => {
  const killSwitch = new KillSwitch();
  const { svc, actor } = harness({ killSwitch });
  const { conversation: d } = svc.openDirect(actor("u1"), "u2");
  const m = svc.sendMessage(actor("u1"), d.id, { body: "before" }).message;

  assert.equal(code(() => killSwitch.set("sending", false, { by: "ops1" })), "REASON_REQUIRED");
  killSwitch.set("sending", false, { by: "ops1", reason: "incident" });
  assert.equal(code(() => svc.sendMessage(actor("u1"), d.id, { body: "during" })),
    "MODULE_DISABLED");
  assert.equal(svc.listMessages(actor("u2"), d.id).messages.length, 1); // read ok
  assert.equal(svc.toggleReaction(actor("u2"), m.id, "👍").reactions["👍"], 1); // other flag ok

  killSwitch.set("module", false, { by: "ops1", reason: "full stop" });
  assert.equal(code(() => svc.toggleReaction(actor("u2"), m.id, "❤️")), "MODULE_DISABLED");
  assert.equal(code(() => svc.openDirect(actor("u1"), "u2")), "MODULE_DISABLED");
  assert.equal(svc.listConversations(actor("u1")).length, 1); // history readable
  assert.equal(killSwitch.snapshot().history.length, 2);
  killSwitch.set("module", true, { by: "ops1" });
  killSwitch.set("sending", true, { by: "ops1" });
  assert.equal(svc.sendMessage(actor("u1"), d.id, { body: "after" }).created, true);
});

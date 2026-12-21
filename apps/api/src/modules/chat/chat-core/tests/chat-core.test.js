import test from "node:test";
import assert from "node:assert/strict";
import { createChatCoreService } from "../service.js";
import { createChatCoreRoutes } from "../routes.js";
import { chatListScreen, chatConversationScreen } from "../screen.js";

const T = "tenant-a";
const buyer = { tenantId: T, actorId: "buyer-1", ageBand: "adult" };
const seller = { tenantId: T, actorId: "seller-1", ageBand: "adult" };
const mod = { tenantId: T, actorId: "mod-1", isModerator: true, ageBand: "adult" };
const code = async (p) => { try { await p; return null; } catch (e) { return e.code; } };

const orderContext = async ({ actorId }) => ({
  allowed: ["buyer-1", "seller-1"].includes(actorId),
  contextLabelBn: "অর্ডার: বই", contextLabelEn: "Order: book", contextState: "active",
  participants: [
    { userId: "buyer-1", role: "buyer", ageBand: "adult" },
    { userId: "seller-1", role: "seller", ageBand: "adult" },
  ], relations: [],
});
async function setup(options = {}) {
  const s = createChatCoreService({ contextChecker: orderContext, ...options });
  const conv = await s.openConversation({ ...buyer, contextType: "order", contextId: "order-1" });
  return { s, conv };
}

test("খালি তালিকায় সৎ খালি অবস্থা, নমুনা আলোচনা নয়", async () => {
  const s = createChatCoreService({ contextChecker: orderContext });
  const list = await s.listConversations(buyer);
  assert.equal(list.emptyState, "no_conversations"); assert.equal(list.total, 0);
  assert.ok(chatListScreen(list, "bn").emptyState.message.includes("কোনো কথোপকথন নেই"));
  assert.ok(chatListScreen(list, "en").emptyState.message.includes("No conversations"));
  const { s: s2, conv } = await setup();
  const detail = await s2.getConversation({ ...buyer, conversationId: conv.id });
  assert.equal(detail.emptyState, "no_messages");
  assert.ok(chatConversationScreen(detail, "bn").emptyState.message.includes("কোনো বার্তা নেই"));
});

test("মূল প্রবাহ: প্রসঙ্গ থেকে কথোপকথন, বার্তা, অপঠিত, পড়া-চিহ্ন", async () => {
  const { s, conv } = await setup();
  assert.equal(conv.created, true); assert.equal(conv.contextType, "order");
  const again = await s.openConversation({ ...seller, contextType: "order", contextId: "order-1" });
  assert.equal(again.created, false); assert.equal(again.id, conv.id);
  const m1 = await s.sendMessage({ ...buyer, conversationId: conv.id, bodyBn: "বইটি কবে পাঠাবেন?" });
  assert.equal(m1.delivery.status, "not_connected"); // no port, no fake delivered
  assert.deepEqual(m1.readBy, []);
  const sellerList = await s.listConversations(seller);
  assert.equal(sellerList.conversations[0].unreadCount, 1);
  assert.equal(sellerList.conversations[0].lastMessage.bodyBn, "বইটি কবে পাঠাবেন?");
  const read = await s.markRead({ ...seller, conversationId: conv.id });
  assert.equal(read.unreadCount, 0);
  const detail = await s.getConversation({ ...buyer, conversationId: conv.id });
  assert.deepEqual(detail.messages[0].readBy, ["seller-1"]);
  const m2 = await s.sendMessage({ ...seller, conversationId: conv.id, bodyEn: "Sending it today." });
  assert.equal(m2.bodyEn, "Sending it today.");
  const found = await s.searchMessages({ ...buyer, query: "Sending" });
  assert.equal(found.total, 1);
});

test("পৌঁছানো সৎ: port নিশ্চিত করলেই delivered, ব্যর্থ হলে পুনঃচেষ্টা", async () => {
  let failPort = true;
  const { s, conv } = await setup({ deliveryPort: async ({ recipientIds }) => {
    if (failPort) throw new Error("down");
    return { deliveredTo: recipientIds };
  } });
  const m = await s.sendMessage({ ...buyer, conversationId: conv.id, bodyBn: "হ্যালো" });
  assert.equal(m.delivery.status, "delivery_failed_retryable");
  assert.deepEqual(m.delivery.deliveredTo, []);
  failPort = false;
  const retried = await s.retryDelivery({ ...buyer, messageId: m.id });
  assert.equal(retried.delivery.status, "delivered");
  assert.deepEqual(retried.delivery.deliveredTo, ["seller-1"]);
  assert.equal(await code(s.retryDelivery({ ...seller, messageId: m.id })), "FORBIDDEN");
});

test("আংশিক পৌঁছানো ও বিজ্ঞপ্তি স্প্যাম-সীমা", async () => {
  const groupContext = async () => ({ allowed: true, contextState: "active",
    participants: [
      { userId: "buyer-1", role: "member", ageBand: "adult" },
      { userId: "seller-1", role: "member", ageBand: "adult" },
      { userId: "member-3", role: "member", ageBand: "adult" },
    ], relations: [] });
  const notices = [];
  const s = createChatCoreService({ contextChecker: groupContext,
    deliveryPort: async () => ({ deliveredTo: ["seller-1"] }),
    notificationPort: async (n) => notices.push(n) });
  const conv = await s.openConversation({ ...buyer, contextType: "group", contextId: "g-1" });
  const m1 = await s.sendMessage({ ...buyer, conversationId: conv.id, bodyBn: "প্রথম বার্তা" });
  assert.equal(m1.delivery.status, "partially_delivered");
  assert.equal(m1.notificationStatus, "sent_to_port");
  const m2 = await s.sendMessage({ ...buyer, conversationId: conv.id, bodyBn: "দ্বিতীয় বার্তা" });
  assert.equal(m2.notificationStatus, "coalesced_unread");
  assert.equal(notices.length, 2); // one per recipient, not per message
  await s.markRead({ ...seller, conversationId: conv.id });
  await s.sendMessage({ ...buyer, conversationId: conv.id, bodyBn: "তৃতীয় বার্তা" });
  assert.equal(notices.filter((n) => n.recipientId === "seller-1").length, 2);
});

test("idempotent পাঠানো: একই চাবিতে একটাই বার্তা, ভিন্ন লেখায় সংঘাত", async () => {
  const { s, conv } = await setup();
  const a = await s.sendMessage({ ...buyer, conversationId: conv.id, bodyBn: "একই বার্তা", clientMessageId: "c-1" });
  const b = await s.sendMessage({ ...buyer, conversationId: conv.id, bodyBn: "একই বার্তা", clientMessageId: "c-1" });
  assert.equal(b.id, a.id); assert.equal(b.deduplicated, true);
  assert.equal(await code(s.sendMessage({ ...buyer, conversationId: conv.id,
    bodyBn: "ভিন্ন বার্তা", clientMessageId: "c-1" })), "IDEMPOTENCY_CONFLICT");
  const detail = await s.getConversation({ ...buyer, conversationId: conv.id });
  assert.equal(detail.total, 1);
});

test("সম্পাদনা ইতিহাস ও মোছা সমাধি-চিহ্ন, প্রমাণ থাকে", async () => {
  const { s, conv } = await setup();
  const m = await s.sendMessage({ ...buyer, conversationId: conv.id, bodyBn: "দাম একশো" });
  const edited = await s.editMessage({ ...buyer, messageId: m.id, bodyBn: "দাম দুইশো", expectedVersion: 1 });
  assert.equal(edited.editCount, 1); assert.equal(edited.bodyBn, "দাম দুইশো");
  assert.equal(await code(s.editMessage({ ...seller, messageId: m.id, bodyBn: "বদল" })), "FORBIDDEN");
  assert.equal(await code(s.editMessage({ ...buyer, messageId: m.id, bodyBn: "আবার", expectedVersion: 1 })),
    "VERSION_CONFLICT");
  const histSeller = await s.editHistory({ ...seller, messageId: m.id });
  assert.equal(histSeller.editCount, 1); assert.deepEqual(histSeller.history, []);
  await s.deleteMessage({ ...buyer, messageId: m.id });
  const detail = await s.getConversation({ ...seller, conversationId: conv.id });
  assert.equal(detail.messages[0].state, "deleted"); assert.equal(detail.messages[0].bodyBn, null);
  const histMod = await s.editHistory({ ...mod, messageId: m.id }).catch((e) => e.code);
  assert.equal(histMod, "NOT_FOUND"); // moderator does not silently read
});

test("প্রসঙ্গ বন্ধ হলে শুধু-পড়ার, ইতিহাস থাকে", async () => {
  let state = "active";
  const s = createChatCoreService({ contextChecker: async (q) => {
    const r = await orderContext(q); return { ...r, contextState: state };
  } });
  const conv = await s.openConversation({ ...buyer, contextType: "order", contextId: "order-9" });
  await s.sendMessage({ ...buyer, conversationId: conv.id, bodyBn: "ধন্যবাদ" });
  state = "closed";
  const reopened = await s.openConversation({ ...buyer, contextType: "order", contextId: "order-9" });
  assert.equal(reopened.state, "archived");
  assert.equal(await code(s.sendMessage({ ...buyer, conversationId: conv.id, bodyBn: "আরেকটি" })),
    "INVALID_STATE");
  const detail = await s.getConversation({ ...seller, conversationId: conv.id });
  assert.equal(detail.messages.length, 1);
  assert.ok(chatConversationScreen(detail, "bn").conversation.badges[0].includes("শুধু-পড়ার"));
});

test("সংযুক্তি: যাচাই ছাড়া নয়, ধরন/আকার সীমা, সরালে চিহ্ন থাকে", async () => {
  const noPort = await setup();
  assert.equal(await code(noPort.s.sendMessage({ ...buyer, conversationId: noPort.conv.id,
    bodyBn: "ফাইল", attachment: { fileId: "f-1", name: "a.pdf", mime: "application/pdf", sizeBytes: 100 } })),
    "ATTACHMENT_NOT_CONNECTED");
  const { s, conv } = await setup({ fileChecker: async () => ({ ok: true, scannedClean: true }) });
  assert.equal(await code(s.sendMessage({ ...buyer, conversationId: conv.id, bodyBn: "ফাইল",
    attachment: { fileId: "f-2", name: "x.exe", mime: "application/x-msdownload", sizeBytes: 100 } })),
    "ATTACHMENT_REJECTED");
  assert.equal(await code(s.sendMessage({ ...buyer, conversationId: conv.id, bodyBn: "বড় ফাইল",
    attachment: { fileId: "f-3", name: "big.pdf", mime: "application/pdf", sizeBytes: 99 * 1024 * 1024 } })),
    "ATTACHMENT_REJECTED");
  const m = await s.sendMessage({ ...buyer, conversationId: conv.id, bodyBn: "রসিদ পাঠালাম",
    attachment: { fileId: "f-4", name: "receipt.pdf", mime: "application/pdf", sizeBytes: 2048 } });
  assert.equal(m.attachment.name, "receipt.pdf");
  const removed = await s.removeAttachment({ ...buyer, messageId: m.id });
  assert.equal(removed.attachment.removed, true); assert.equal(removed.attachment.name, null);
});

test("বাইরে যোগাযোগ ও টাকার অনুরোধে সতর্ক-চিহ্ন", async () => {
  const { s, conv } = await setup();
  const m1 = await s.sendMessage({ ...seller, conversationId: conv.id,
    bodyBn: "আমাকে সরাসরি টাকা পাঠান, বিকাশে পাঠান" });
  assert.ok(m1.warnings.includes("outside_payment"));
  const m2 = await s.sendMessage({ ...seller, conversationId: conv.id, bodyEn: "mail me at a@b.com please" });
  assert.ok(m2.warnings.includes("outside_contact"));
  const screen = chatConversationScreen(await s.getConversation({ ...buyer, conversationId: conv.id }), "bn");
  assert.ok(screen.messages[0].warnings[0].includes("সতর্কতা"));
  assert.ok(screen.notice.includes("প্রতিশ্রুতি নয়"));
});

test("ব্লক: ১:১ বন্ধ দুই দিকেই, গ্রুপে শুধু ব্লককারীর কাছে লুকায়", async () => {
  const { s, conv } = await setup();
  await s.sendMessage({ ...seller, conversationId: conv.id, bodyBn: "আগের বার্তা" });
  await s.blockUser({ ...buyer, userId: "seller-1" });
  assert.equal(await code(s.sendMessage({ ...seller, conversationId: conv.id, bodyBn: "নতুন" })), "BLOCKED");
  assert.equal(await code(s.sendMessage({ ...buyer, conversationId: conv.id, bodyBn: "আমিও" })), "BLOCKED");
  const detail = await s.getConversation({ ...buyer, conversationId: conv.id });
  assert.equal(detail.messages[0].state, "blocked"); assert.equal(detail.messages[0].bodyBn, null);
  await s.unblockUser({ ...buyer, userId: "seller-1" });
  const ok = await s.sendMessage({ ...seller, conversationId: conv.id, bodyBn: "আবার চলছে" });
  assert.equal(ok.state, "visible");
});

test("অভিযোগ, সিদ্ধান্তে লুকানো, স্বার্থের সংঘাত আটকায়", async () => {
  const { s, conv } = await setup();
  const m = await s.sendMessage({ ...seller, conversationId: conv.id, bodyBn: "খারাপ কথা" });
  assert.equal(await code(s.reportMessage({ ...seller, messageId: m.id, reason: "harassment" })), "SELF_ACTION");
  const report = await s.reportMessage({ ...buyer, messageId: m.id, reason: "harassment" });
  const dup = await s.reportMessage({ ...buyer, messageId: m.id, reason: "harassment" });
  assert.equal(dup.id, report.id);
  assert.equal(await code(s.decideReport({ ...buyer, isModerator: true, reportId: report.id,
    decision: "hide", reason: "নিজের অভিযোগ" })), "CONFLICT_OF_INTEREST");
  const decided = await s.decideReport({ ...mod, reportId: report.id, decision: "hide", reason: "নীতিভঙ্গ" });
  assert.equal(decided.decision, "hide");
  const detail = await s.getConversation({ ...buyer, conversationId: conv.id });
  assert.equal(detail.messages[0].state, "hidden"); assert.equal(detail.messages[0].bodyBn, null);
  const audit = s.listAudit(mod);
  assert.ok(audit.every((a) => a.messageBn && a.messageEn));
  assert.ok(!JSON.stringify(audit).includes("খারাপ কথা"));
});

test("মধ্যস্থতাকারী: শুধু সেই কথোপকথনে শুধু-পড়া, প্রবেশ ঘটনাপঞ্জিতে", async () => {
  const { s, conv } = await setup();
  await s.sendMessage({ ...buyer, conversationId: conv.id, bodyBn: "প্রমাণ বার্তা" });
  const mediator = { tenantId: T, actorId: "mediator-1", ageBand: "adult" };
  assert.equal(await code(s.getConversation({ ...mediator, conversationId: conv.id })), "NOT_FOUND");
  await s.grantMediatorAccess({ ...mod, conversationId: conv.id, mediatorId: "mediator-1",
    disputeId: "dispute-1", reason: "বিরোধ পর্যালোচনা" });
  const detail = await s.getConversation({ ...mediator, conversationId: conv.id });
  assert.equal(detail.messages[0].bodyBn, "প্রমাণ বার্তা");
  assert.equal(await code(s.sendMessage({ ...mediator, conversationId: conv.id, bodyBn: "আমি লিখি" })),
    "FORBIDDEN");
  await s.revokeMediatorAccess({ ...mod, conversationId: conv.id, mediatorId: "mediator-1", reason: "শেষ" });
  assert.equal(await code(s.getConversation({ ...mediator, conversationId: conv.id })), "NOT_FOUND");
  const actions = s.listAudit(mod).map((a) => a.action);
  assert.ok(actions.includes("mediator_granted") && actions.includes("mediator_read")
    && actions.includes("mediator_revoked"));
});

test("পর্দা ও API মিলন বাংলা-ইংরেজি, body-র ভূমিকা বদলে যায়", async () => {
  const { s, conv } = await setup();
  const handle = createChatCoreRoutes(s);
  const sent = await handle({ method: "POST", path: `/api/chat-core/conversations/${conv.id}/messages`,
    context: { tenantId: T, actorId: "buyer-1", ageBand: "adult", locale: "bn" },
    body: { bodyBn: "পর্দার বার্তা", actorId: "seller-1", isModerator: true } });
  assert.equal(sent.status, 201); assert.equal(sent.body.data.senderId, "buyer-1");
  const screen = await handle({ method: "GET", path: `/api/chat-core/conversations/${conv.id}/screen`,
    context: { tenantId: T, actorId: "seller-1", ageBand: "adult", locale: "en" } });
  assert.equal(screen.body.data.screen, "chat_conversation");
  assert.ok(screen.body.data.messages[0].deliveryLabel.includes("not connected"));
  assert.ok(screen.body.data.notice.includes("not a commitment"));
  const err = await handle({ method: "GET", path: "/api/chat-core/conversations/nope",
    context: { tenantId: T, actorId: "buyer-1", ageBand: "adult", locale: "en" } });
  assert.equal(err.status, 404); assert.ok(err.body.error.message.includes("not found"));
});

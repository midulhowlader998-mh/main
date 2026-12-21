import test from "node:test";
import assert from "node:assert/strict";
import { createChatCoreService } from "../service.js";

const T = "tenant-a";
const buyer = { tenantId: T, actorId: "buyer-1", ageBand: "adult" };
const seller = { tenantId: T, actorId: "seller-1", ageBand: "adult" };
const mod = { tenantId: T, actorId: "mod-1", isModerator: true, ageBand: "adult" };
const platformMod = { tenantId: T, actorId: "pmod-1", isPlatformModerator: true, ageBand: "adult" };
const code = async (p) => { try { await p; return null; } catch (e) { return e.code; } };
const orderContext = async ({ actorId }) => ({
  allowed: ["buyer-1", "seller-1"].includes(actorId), contextState: "active",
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

test("প্রসঙ্গ ছাড়া বা port ছাড়া কথোপকথন খোলে না", async () => {
  const noPort = createChatCoreService();
  assert.equal(await code(noPort.openConversation({ ...buyer, contextType: "order", contextId: "o-1" })),
    "CONTEXT_REQUIRED");
  const { s } = await setup();
  const stranger = { tenantId: T, actorId: "stranger", ageBand: "adult" };
  assert.equal(await code(s.openConversation({ ...stranger, contextType: "order", contextId: "order-1" })),
    "CONTEXT_REQUIRED");
  assert.equal(await code(s.openConversation({ ...buyer, contextType: "order" })), "CONTEXT_REQUIRED");
  assert.equal(await code(s.openConversation({ tenantId: T, actorId: null, contextType: "order",
    contextId: "order-1" })), "AUTH_REQUIRED");
});

test("শিশু-নিরাপত্তা: যাচাইকৃত অভিভাবক/শিক্ষক ছাড়া প্রাপ্তবয়স্ক–অপ্রাপ্তবয়স্ক নয়", async () => {
  const mk = (relations, participants) => createChatCoreService({
    contextChecker: async () => ({ allowed: true, contextState: "active", participants, relations }) });
  const adult = { tenantId: T, actorId: "adult-1", ageBand: "adult" };
  const pair = [
    { userId: "adult-1", role: "teacher", ageBand: "adult" },
    { userId: "kid-1", role: "student", ageBand: "minor" },
  ];
  // No verified relation: blocked even though roles look right.
  assert.equal(await code(mk([], pair).openConversation({ ...adult, contextType: "classroom", contextId: "c-1" })),
    "CHILD_SAFETY");
  // Unverified relation claim: blocked.
  assert.equal(await code(mk([{ adultId: "adult-1", minorId: "kid-1", kind: "teacher", verified: false }], pair)
    .openConversation({ ...adult, contextType: "classroom", contextId: "c-1" })), "CHILD_SAFETY");
  // Verified teacher scope: allowed.
  const ok = await mk([{ adultId: "adult-1", minorId: "kid-1", kind: "teacher", verified: true }], pair)
    .openConversation({ ...adult, contextType: "classroom", contextId: "c-1" });
  assert.equal(ok.hasMinor, true);
  // Group with one unrelated adult beside a verified teacher: blocked.
  const group = [...pair, { userId: "adult-2", role: "member", ageBand: "adult" }];
  assert.equal(await code(mk([{ adultId: "adult-1", minorId: "kid-1", kind: "guardian", verified: true }], group)
    .openConversation({ ...adult, contextType: "group", contextId: "g-1" })), "CHILD_SAFETY");
  // Unknown age counts as not proven adult.
  const unknownPair = [pair[0], { userId: "kid-1", role: "student", ageBand: "unknown" }];
  assert.equal(await code(mk([], unknownPair).openConversation({ ...adult, contextType: "classroom", contextId: "c-2" })),
    "CHILD_SAFETY");
  // Minor in an adult commerce role: blocked.
  const minorSeller = [
    { userId: "adult-1", role: "buyer", ageBand: "adult" },
    { userId: "kid-1", role: "seller", ageBand: "minor" },
  ];
  assert.equal(await code(mk([{ adultId: "adult-1", minorId: "kid-1", kind: "guardian", verified: true }], minorSeller)
    .openConversation({ ...adult, contextType: "order", contextId: "o-2" })), "CHILD_SAFETY");
});

test("অপ্রাপ্তবয়স্কের কথোপকথনে যোগাযোগের তথ্য ও ফাইল সীমাবদ্ধ", async () => {
  const s = createChatCoreService({
    contextChecker: async () => ({ allowed: true, contextState: "active",
      participants: [
        { userId: "teacher-1", role: "teacher", ageBand: "adult" },
        { userId: "kid-1", role: "student", ageBand: "minor" },
        { userId: "kid-2", role: "student", ageBand: "minor" },
      ],
      relations: [
        { adultId: "teacher-1", minorId: "kid-1", kind: "teacher", verified: true },
        { adultId: "teacher-1", minorId: "kid-2", kind: "teacher", verified: true },
      ] }),
    fileChecker: async () => ({ ok: true, scannedClean: true }) });
  const teacher = { tenantId: T, actorId: "teacher-1", ageBand: "adult" };
  const kid = { tenantId: T, actorId: "kid-1", ageBand: "minor" };
  const conv = await s.openConversation({ ...teacher, contextType: "classroom", contextId: "c-9" });
  assert.equal(await code(s.sendMessage({ ...teacher, conversationId: conv.id,
    bodyEn: "call me 01712345678" })), "PERSONAL_INFO");
  assert.equal(await code(s.sendMessage({ ...kid, conversationId: conv.id, bodyBn: "নোট",
    attachment: { fileId: "f-1", name: "n.pdf", mime: "application/pdf", sizeBytes: 10 } })),
    "CHILD_SAFETY");
  const okFile = await s.sendMessage({ ...teacher, conversationId: conv.id, bodyBn: "পড়ার নোট",
    attachment: { fileId: "f-2", name: "note.pdf", mime: "application/pdf", sizeBytes: 10 } });
  assert.equal(okFile.attachment.name, "note.pdf");
  assert.equal(await code(s.sendMessage({ ...teacher, conversationId: conv.id,
    bodyBn: "শিশু, ছবি পাঠাও গোপনে কথা বলি" })), "CHILD_SAFETY");
  const flags = s.listSafetyFlags(platformMod);
  assert.equal(flags.total, 1);
  assert.ok(!JSON.stringify(flags).includes("ছবি পাঠাও"));
  assert.equal(await code(Promise.resolve().then(() => s.listSafetyFlags(mod))), "FORBIDDEN");
});

test("অন্য tenant ও অ-অংশগ্রহণকারীর কাছে অস্তিত্ব ফাঁস নয়", async () => {
  const { s, conv } = await setup();
  const m = await s.sendMessage({ ...buyer, conversationId: conv.id, bodyBn: "গোপন বার্তা" });
  const outsider = { tenantId: T, actorId: "outsider", ageBand: "adult" };
  const otherTenant = { tenantId: "tenant-b", actorId: "buyer-1", ageBand: "adult" };
  for (const who of [outsider, otherTenant]) {
    assert.equal(await code(s.getConversation({ ...who, conversationId: conv.id })), "NOT_FOUND");
    assert.equal(await code(s.sendMessage({ ...who, conversationId: conv.id, bodyBn: "ঢুকি" })), "NOT_FOUND");
    assert.equal(await code(s.markRead({ ...who, conversationId: conv.id })), "NOT_FOUND");
    assert.equal(await code(s.reportMessage({ ...who, messageId: m.id, reason: "spam" })), "NOT_FOUND");
    const list = await s.listConversations(who);
    assert.equal(list.total, 0);
    const found = await s.searchMessages({ ...who, query: "গোপন" });
    assert.equal(found.total, 0);
  }
  assert.equal(s.listAudit({ ...mod, tenantId: "tenant-b" }).length, 0);
});

test("ভুয়া পৌঁছানো/পড়া/অংশগ্রহণকারী ক্ষেত্র পাঠানো যায় না", async () => {
  const { s, conv } = await setup();
  for (const extra of [{ delivered: true }, { readBy: ["seller-1"] }, { unreadCount: 0 },
    { senderId: "seller-1" }, { status: "delivered" }]) {
    assert.equal(await code(s.sendMessage({ ...buyer, conversationId: conv.id, bodyBn: "চেষ্টা", ...extra })),
      "FORBIDDEN_FIELD");
  }
  assert.equal(await code(s.openConversation({ ...buyer, contextType: "order", contextId: "order-2",
    participants: [{ userId: "kid-1", role: "student", ageBand: "minor" }] })), "FORBIDDEN_FIELD");
});

test("অন্যের হয়ে পড়া-চিহ্ন নয়, চিহ্ন পেছনে যায় না", async () => {
  const { s, conv } = await setup();
  const m1 = await s.sendMessage({ ...buyer, conversationId: conv.id, bodyBn: "প্রথম" });
  await s.sendMessage({ ...buyer, conversationId: conv.id, bodyBn: "দ্বিতীয়" });
  const partial = await s.markRead({ ...seller, conversationId: conv.id, upToSeq: m1.seq });
  assert.equal(partial.unreadCount, 1);
  const back = await s.markRead({ ...seller, conversationId: conv.id, upToSeq: 0 });
  assert.equal(back.lastReadSeq, m1.seq); assert.equal(back.unreadCount, 1);
  const detail = await s.getConversation({ ...buyer, conversationId: conv.id });
  assert.deepEqual(detail.messages[0].readBy, ["seller-1"]);
  assert.deepEqual(detail.messages[1].readBy, []);
});

test("স্প্যাম: একই লেখা পুনরাবৃত্তি ও লিংকের বন্যা আটকায়", async () => {
  const { s, conv } = await setup();
  await s.sendMessage({ ...buyer, conversationId: conv.id, bodyBn: "একই কথা" });
  assert.equal(await code(s.sendMessage({ ...buyer, conversationId: conv.id, bodyBn: "একই কথা" })), "SPAM");
  assert.equal(await code(s.sendMessage({ ...buyer, conversationId: conv.id,
    bodyEn: "see https://a.example https://b.example https://c.example" })), "SPAM");
  assert.equal(await code(s.sendMessage({ ...buyer, conversationId: conv.id,
    bodyEn: "<script>alert(1)</script> javascript:evil" })), "SPAM");
});

test("লেখা বন্ধ থাকলেও পড়া, অভিযোগ ও ব্লক চলে", async () => {
  const { s, conv } = await setup();
  const m = await s.sendMessage({ ...seller, conversationId: conv.id, bodyBn: "আগের বার্তা" });
  s.setEnabled(false);
  assert.equal(await code(s.sendMessage({ ...buyer, conversationId: conv.id, bodyBn: "নতুন" })),
    "MODULE_DISABLED");
  const detail = await s.getConversation({ ...buyer, conversationId: conv.id });
  assert.equal(detail.messages.length, 1);
  const report = await s.reportMessage({ ...buyer, messageId: m.id, reason: "spam" });
  assert.equal(report.status, "open");
  const blocked = await s.blockUser({ ...buyer, userId: "seller-1" });
  assert.equal(blocked.blocked, true);
  s.setEnabled(true);
});

test("ব্লক এড়িয়ে নতুন কথোপকথন খোলে না, পুরোনো ইতিহাস পড়া যায়", async () => {
  const { s, conv } = await setup();
  await s.sendMessage({ ...seller, conversationId: conv.id, bodyBn: "আগের বার্তা" });
  await s.blockUser({ ...buyer, userId: "seller-1" });
  // A new context with the same blocked pair cannot open.
  assert.equal(await code(s.openConversation({ ...seller, contextType: "contract", contextId: "contract-1" })),
    "BLOCKED");
  // The existing conversation stays readable; sending stays blocked.
  const again = await s.openConversation({ ...seller, contextType: "order", contextId: "order-1" });
  assert.equal(again.id, conv.id);
  assert.equal(await code(s.sendMessage({ ...seller, conversationId: again.id, bodyBn: "এড়িয়ে যাই" })),
    "BLOCKED");
});

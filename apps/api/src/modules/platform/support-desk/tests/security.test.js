// ধাপ ৭৯৫ Security: আক্রমণকারীর চোখে সরাসরি সেবা/পথ ডেকে যাচাই।
import test from "node:test";
import assert from "node:assert/strict";
import { SupportDeskService } from "../service.js";
import { createSupportDeskRoutes } from "../routes.js";
import { ERROR_TEXT } from "../errors.js";

const admin = { tenantId: "platform", actorId: "admin-1", role: "super_admin" };
const lead = { tenantId: "platform", actorId: "lead-1", role: "support_lead" };
const agent = { tenantId: "platform", actorId: "agent-1", role: "support_agent" };
const member = { tenantId: "school-1", actorId: "m-1", role: "member" };
const otherTenant = { tenantId: "school-2", actorId: "m-9", role: "member" };
const granted = (opts = {}) => new SupportDeskService({
  staffGrantChecker: (a) => ["lead-1", "agent-1"].includes(a.actorId),
  ...opts });
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const ticket = (svc) => svc.createTicket(member, {
  category: "account", subject: "হিসাবে সমস্যা",
  message: "হিসাবের তথ্য বদলাতে পারছি না।" });

test("দেহ থেকে ভাড়াটে/ভূমিকা/অবস্থা বসানো যায় না", () => {
  const svc = granted();
  for (const field of ["tenantId", "actorId", "role", "requesterId",
    "status", "priority", "queue", "notificationSent", "stored",
    "staffGrant", "sla", "deadline"]) {
    code(() => svc.createTicket(member, { category: "account",
      subject: "বিষয় এখানে", message: "বিস্তারিত বিবরণ এখানে।",
      [field]: "x" }), "FORBIDDEN_FIELD");
  }
  const t = ticket(svc);
  code(() => svc.reply(member, t.id,
    { message: "উত্তর", role: "super_admin" }), "FORBIDDEN_FIELD");
  code(() => svc.changeStatus(agent, t.id,
    { action: "resolve", resolution: "ঠিক হয়েছে।",
      notificationStatus: "sent" }), "FORBIDDEN_FIELD");
});

test("ভূমিকার দাবি নিজে অনুমতি নয়: grant ছাড়া কর্মী সব পথে denied", async () => {
  const svc = new SupportDeskService();
  const t = ticket(svc);
  const handle = createSupportDeskRoutes(svc);
  for (const [method, path, body] of [
    ["GET", "/api/platform/support-desk/tickets", {}],
    ["POST", `/api/platform/support-desk/tickets/${t.id}/note`,
      { message: "নোট" }],
    ["POST", `/api/platform/support-desk/tickets/${t.id}/status`,
      { action: "start" }],
    ["POST", "/api/platform/support-desk/articles",
      { slug: "a-1", category: "account" }],
  ]) {
    const r = await handle({ method, path, actor: agent, body,
      query: { scope: "queue" } });
    assert.ok([403, 404].includes(r.status), `${path} -> ${r.status}`);
  }
  // grant checker ব্যতিক্রম ছুড়লেও denied, খোলা নয়।
  const broken = new SupportDeskService({
    staffGrantChecker: () => { throw new Error("down"); } });
  const t2 = ticket(broken);
  code(() => broken.changeStatus(agent, t2.id, { action: "start" }),
    "FORBIDDEN");
});

test("আইডি অনুমান ও অন্য ভাড়াটে: সব উত্তর একই NOT_FOUND", () => {
  const svc = granted();
  const t = ticket(svc);
  for (const actor of [otherTenant,
    { tenantId: "school-1", actorId: "m-2", role: "member" }]) {
    code(() => svc.getTicket(actor, t.id), "NOT_FOUND");
    code(() => svc.getTicket(actor, "sd-424242"), "NOT_FOUND");
    code(() => svc.withdraw(actor, t.id, {}), "NOT_FOUND");
    code(() => svc.rate(actor, t.id, { score: 5 }), "NOT_FOUND");
    code(() => svc.attachmentDownload(actor, t.id, "att-1"),
      "NOT_FOUND");
  }
  // অন্য ভাড়াটের টিকিটে দ্বৈত-সংযোগও হয় না।
  const other = svc.createTicket(otherTenant, { category: "account",
    subject: "অন্য সমস্যা", message: "অন্য ভাড়াটের বিবরণ এখানে।" });
  code(() => svc.linkDuplicate(agent, t.id,
    { duplicateOfId: other.id, reason: "একই মনে হচ্ছে।" }), "NOT_FOUND");
});

test("কর্মীর প্রবেশ নথিভুক্ত: পড়া ও বদল অডিটে, অডিট শুধু সুপার-অ্যাডমিনের", () => {
  const svc = granted();
  const t = ticket(svc);
  svc.getTicket(agent, t.id);
  svc.addInternalNote(agent, t.id, { message: "ভেতরের নোট।" });
  code(() => svc.auditTrail(agent), "FORBIDDEN");
  code(() => svc.auditTrail(lead), "FORBIDDEN");
  const trail = svc.auditTrail(admin);
  assert.equal(trail.auditChain, false);
  const actions = trail.entries.map((e) => e.action);
  assert.ok(actions.includes("support_desk.ticket_read_by_staff"));
  assert.ok(actions.includes("support_desk.internal_note_added"));
  assert.ok(trail.entries.every((e) => e.actorId && e.role));
});

test("স্ক্রিপ্ট/HTML ঢোকে না; সংবেদনশীল মান ত্রুটিতে ফেরত আসে না", () => {
  const svc = granted();
  code(() => svc.createTicket(member, { category: "technical",
    subject: "<script>alert(1)</script>",
    message: "বিস্তারিত বিবরণ এখানে আছে।" }), "PLAIN_TEXT_ONLY");
  const t = ticket(svc);
  try {
    svc.reply(member, t.id, { message: "password: গোপনমান123" });
    assert.fail("আটকানো উচিত ছিল");
  } catch (e) {
    assert.equal(e.code, "SENSITIVE_INFO");
    assert.ok(!JSON.stringify(e.details).includes("গোপনমান123"));
  }
  assert.ok(!JSON.stringify(svc.getTicket(agent, t.id))
    .includes("গোপনমান123"));
});

test("ভুয়া সাফল্য নেই: অসংযুক্ত port-এ sent/stored/resolved দাবি হয় না", () => {
  const svc = granted();
  const t = ticket(svc);
  assert.notEqual(t.notification.status, "sent");
  const att = svc.addAttachment(member, t.id, { fileName: "a.png",
    mimeType: "image/png", sizeBytes: 10 });
  assert.notEqual(att.attachment.status, "stored");
  // সমাধান বিবরণ ছাড়া resolved হয় না, বন্ধে কারণ ছাড়া বন্ধ নয়।
  code(() => svc.changeStatus(agent, t.id, { action: "resolve" }),
    "RESOLUTION_REQUIRED");
  assert.equal(svc.getTicket(member, t.id).status, "open");
  const stats = svc.stats(lead);
  assert.equal(stats.notificationConnected, false);
  assert.equal(stats.storageConnected, false);
  assert.equal(stats.averageRating, null);
});

test("কিল-সুইচ ভাঙা অবস্থায়ও বন্ধ ধরে নেয়; প্রত্যাহার তবু চলে", () => {
  const svc = granted({ killSwitch: {
    isEnabled: () => { throw new Error("down"); } } });
  assert.equal(svc.isFrozen(), true);
  code(() => ticket(svc), "MODULE_DISABLED");
  const svc2 = granted();
  const t = ticket(svc2);
  svc2.killSwitch = { isEnabled: () => false };
  assert.equal(svc2.withdraw(member, t.id, {}).status, "withdrawn");
  code(() => svc2.reopen(member, t.id, { message: "আবার খুলুন" }),
    "MODULE_DISABLED");
});

test("সীমা: খোলা টিকিট ও বার্তার সীমা সৎভাবে আটকায়", () => {
  const svc = granted({ maxTicketsPerRequester: 2,
    maxMessagesPerTicket: 2 });
  ticket(svc); ticket(svc);
  code(() => ticket(svc), "LIMIT_REACHED");
  const svc2 = granted({ maxMessagesPerTicket: 2 });
  const t = ticket(svc2);
  svc2.reply(member, t.id, { message: "আরো তথ্য" });
  code(() => svc2.reply(member, t.id, { message: "আবার" }),
    "LIMIT_REACHED");
});

test("প্রতিটি ত্রুটির বার্তা বাংলা ও ইংরেজি দুই ভাষায়", () => {
  for (const [codeName, text] of Object.entries(ERROR_TEXT)) {
    assert.ok(text.bn.length > 3, codeName);
    assert.ok(text.en.length > 3, codeName);
  }
});

test("অবৈধ অভিনেতা ও অজানা ভূমিকা denied", () => {
  const svc = granted();
  code(() => svc.createTicket(null, {}), "FORBIDDEN");
  code(() => svc.createTicket(
    { tenantId: "school-1", actorId: "m-1", role: "owner" },
    { category: "account", subject: "বিষয় এখানে",
      message: "বিস্তারিত বিবরণ এখানে।" }), "FORBIDDEN");
  code(() => svc.listTickets(
    { tenantId: "", actorId: "m-1", role: "member" }), "FORBIDDEN");
});

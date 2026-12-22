import { test } from "node:test";
import assert from "node:assert/strict";
import {
  HelpdeskService, createHelpdeskRoutes, helpdeskScreen,
} from "../index.js";

const admin = { tenantId: "t1", actorId: "admin1", role: "queue_admin" };
const agent = { tenantId: "t1", actorId: "agent1", role: "agent" };
const member = { tenantId: "t1", actorId: "user1", role: "member" };
const member2 = { tenantId: "t1", actorId: "user2", role: "member" };
const observer = { tenantId: "t1", actorId: "watch1", role: "observer" };
const otherTenantAgent = { tenantId: "t2", actorId: "agent9", role: "agent" };
const otherTenantAdmin = { tenantId: "t2", actorId: "admin9", role: "queue_admin" };
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
function seeded(opts) {
  const s = new HelpdeskService(opts);
  const q = s.createQueue(admin, { category: "account",
    nameBn: "হিসাব সহায়তা", nameEn: "Account help" });
  const t = s.createTicket(member, { category: "account",
    subject: "প্রবেশ হচ্ছে না",
    body: "সকালে থেকে হিসাবে ঢুকতে পারছি না, সাহায্য দরকার।" });
  return { s, q, t };
}

test("দেহ থেকে ভাড়াটে, ভূমিকা, অবস্থা বা ভুয়া সাফল্য বসানো যায় না", () => {
  const { s, t } = seeded();
  for (const extra of [{ tenantId: "t2" }, { role: "queue_admin" },
    { actorId: "admin1" }, { status: "resolved" },
    { notificationSent: true }, { verified: true },
    { staffGrant: true }, { auditChain: true }, { rating: 5 },
    { deadline: "কাল" }]) {
    assert.equal(code(() => s.createTicket(member, {
      category: "account", subject: "আরেকটি সমস্যা",
      body: "আরেকটি সমস্যার বিস্তারিত বিবরণ এখানে।", ...extra })),
      "FORBIDDEN_FIELD", JSON.stringify(extra));
  }
  assert.equal(code(() => s.patchTicket(agent, t.id,
    { action: "status", move: "resolve", status: "resolved",
      resolution: "হয়ে গেছে বলে দাবি" })), "FORBIDDEN_FIELD");
  assert.equal(s.getTicket(member, t.id).status, "open");
});

test("কর্মী ভূমিকার দাবি denied; সদস্যপদ-ভূমিকাই একমাত্র পথ", () => {
  const { s, t } = seeded();
  for (const role of ["staff", "super_admin", "support_agent",
    "support_lead", "tenant_admin", "admin", "qa"]) {
    const actor = { tenantId: "t1", actorId: "x1", role,
      staffGrant: true };
    assert.equal(code(() => s.getTicket(actor, t.id)), "FORBIDDEN", role);
    assert.equal(code(() => s.listTickets(actor, { scope: "queue" })),
      "FORBIDDEN", role);
    assert.equal(code(() => s.createQueue(actor, { category: "x-queue",
      nameBn: "সারি", nameEn: "Queue" })), "FORBIDDEN", role);
  }
  assert.equal(code(() => s.getTicket(
    { tenantId: "t1", actorId: "x1" }, t.id)), "FORBIDDEN");
  assert.equal(code(() => s.getTicket(null, t.id)), "FORBIDDEN");
});

test("অন্যের ও অন্য ভাড়াটের টিকিট সব পথে একই NOT_FOUND", () => {
  const { s, q, t } = seeded();
  for (const actor of [member2, otherTenantAgent, otherTenantAdmin]) {
    assert.equal(code(() => s.getTicket(actor, t.id)), "NOT_FOUND");
    assert.equal(code(() => s.reply(actor, t.id, { body: "জবাব দিচ্ছি" })),
      actor.role === "member" ? "NOT_FOUND" : "NOT_FOUND");
    assert.equal(code(() => s.withdraw(actor, t.id, {})), "NOT_FOUND");
    assert.equal(code(() => s.rate(actor, t.id, { score: 5 })),
      "NOT_FOUND");
  }
  assert.equal(code(() => s.patchTicket(otherTenantAgent, t.id,
    { action: "assign", assigneeId: "agent9" })), "NOT_FOUND");
  assert.equal(code(() => s.getQueue(otherTenantAdmin, q.id)),
    "QUEUE_NOT_FOUND");
  assert.equal(code(() => s.getTicket(agent, "ht-99999")), "NOT_FOUND");
  assert.equal(s.listTickets(otherTenantAgent,
    { scope: "queue" }).total, 0);
  assert.equal(s.getTicket(member, t.id).status, "open");
});

test("পর্যবেক্ষক শুধু পড়েন: লেখা, নোট, সংযুক্তি, পরিসংখ্যান নয়", () => {
  const { s, t } = seeded();
  assert.equal(s.getTicket(observer, t.id).id, t.id);
  assert.equal(s.listTickets(observer, { scope: "queue" }).total, 1);
  assert.equal(code(() => s.patchTicket(observer, t.id,
    { action: "assign", assigneeId: "agent1" })), "FORBIDDEN");
  assert.equal(code(() => s.addAttachment(observer, t.id, {
    fileId: "f1", fileName: "a.png", mimeType: "image/png",
    sizeBytes: 10 })), "FORBIDDEN");
  assert.equal(code(() => s.stats(observer)), "FORBIDDEN");
  assert.equal(code(() => s.auditTrail(observer)), "FORBIDDEN");
  assert.equal(code(() => s.auditTrail(agent)), "FORBIDDEN");
  const audit = s.auditTrail(admin);
  assert.equal(audit.auditChain, false);
  assert.ok(audit.total >= 2);
  assert.equal(JSON.stringify(audit).includes("ঢুকতে পারছি"), false);
});

test("সংবেদনশীল মান আটকায় ও ত্রুটিতে ফেরত আসে না; সাধারণ অভিযোগ চলে", () => {
  const { s, t } = seeded();
  const attempts = [
    "আমার password: hunter2secret কাজ করছে না",
    "otp 482913 দিয়ে ঢুকতে পারছি না",
    "কার্ড 4242 4242 4242 4242 থেকে টাকা কেটেছে",
    "বিকাশ পিন 1357 ভুল দেখাচ্ছে বারবার",
  ];
  for (const body of attempts) {
    let err = null;
    try { s.reply(member, t.id, { body }); } catch (e) { err = e; }
    assert.equal(err?.code, "SENSITIVE_INFO", body);
    assert.equal(JSON.stringify(err.details)
      .includes("hunter2secret"), false);
    assert.equal(JSON.stringify(err.details).includes("482913"), false);
  }
  assert.equal(s.getTicket(member, t.id).replies.length, 1);
  const ok = s.reply(member, t.id,
    { body: "পাসওয়ার্ড কাজ করছে না, বদলাতে চাই।" });
  assert.equal(ok.replies.length, 2);
  assert.equal(code(() => s.reply(agent, t.id,
    { body: "আপনার password: পাঠান দেখি" })), "SENSITIVE_INFO");
});

test("স্ক্রিপ্ট বা HTML লেখায় ঢোকে না; পর্দায় লেখা escape হয়", () => {
  const { s, t } = seeded();
  assert.equal(code(() => s.reply(member, t.id,
    { body: "<script>alert(1)</script>" })), "PLAIN_TEXT_ONLY");
  const t2 = s.createTicket(member, { category: "account",
    subject: "উদ্ধৃতি \"চিহ্ন\" সমস্যা",
    body: "বিষয়ে উদ্ধৃতি চিহ্ন থাকলে পর্দা ভাঙে কিনা দেখুন।" });
  const screen = helpdeskScreen(s.screenData(member), "bn");
  const card = screen.ticketCards.find((c) => c.id === t2.id);
  assert.equal(card.subject.includes('"'), false);
  assert.match(card.subject, /&quot;/);
});

test("ভুয়া সাফল্য নেই: অসংযুক্ত port-এ sent, verified বা সময়ের দাবি নয়", () => {
  const { s, t } = seeded();
  assert.equal(t.notification.status, "not_sent");
  const att = s.addAttachment(member, t.id, { fileId: "f1",
    fileName: "a.png", mimeType: "image/png", sizeBytes: 10 });
  assert.equal(att.attachment.verification, "not_verified");
  const stats = s.stats(admin);
  assert.equal(stats.notification.not_sent, 1);
  assert.equal(stats.notification.sent, 0);
  assert.equal(stats.verification.not_verified, 1);
  assert.equal(stats.averageRating, null);
  assert.equal("averageResolutionTime" in stats, false);
  assert.equal(JSON.stringify(stats).includes("sla\":true"), false);
});

test("সীমা কার্যকর: খোলা টিকিট, জবাব ও সংযুক্তির সীমা সৎভাবে আটকায়", () => {
  const s = new HelpdeskService({ maxOpenTicketsPerRequester: 1,
    maxRepliesPerTicket: 2, maxAttachmentsPerTicket: 1 });
  s.createQueue(admin, { category: "account", nameBn: "হিসাব",
    nameEn: "Account" });
  const t = s.createTicket(member, { category: "account",
    subject: "প্রথম সমস্যা", body: "প্রথম সমস্যার বিস্তারিত বিবরণ।" });
  assert.equal(code(() => s.createTicket(member, { category: "account",
    subject: "দ্বিতীয় সমস্যা", body: "দ্বিতীয় সমস্যার বিস্তারিত বিবরণ।" })),
    "LIMIT_REACHED");
  s.reply(agent, t.id, { body: "দেখছি।" });
  assert.equal(code(() => s.reply(member, t.id, { body: "আরো তথ্য" })),
    "LIMIT_REACHED");
  s.addAttachment(member, t.id, { fileId: "f1", fileName: "a.png",
    mimeType: "image/png", sizeBytes: 10 });
  assert.equal(code(() => s.addAttachment(member, t.id, {
    fileId: "f2", fileName: "b.png", mimeType: "image/png",
    sizeBytes: 10 })), "LIMIT_REACHED");
});

test("ফেরত কপি বদলালে মূল রেকর্ড অক্ষত; পথে দেহের ভূমিকা কাজ করে না", async () => {
  const { s, t } = seeded();
  const view = s.getTicket(member, t.id);
  view.status = "resolved";
  view.replies[0].body = "বদলে দেওয়া লেখা";
  view.notification.status = "sent";
  const again = s.getTicket(member, t.id);
  assert.equal(again.status, "open");
  assert.notEqual(again.replies[0].body, "বদলে দেওয়া লেখা");
  assert.equal(again.notification.status, "not_sent");
  const handle = createHelpdeskRoutes(s);
  const r = await handle({ method: "PATCH",
    path: `/api/platform/helpdesk/tickets/${t.id}`, actor: member,
    body: { action: "status", move: "resolve", role: "agent",
      resolution: "নিজেই সমাধান দাবি" } });
  assert.equal(r.status, 403);
  assert.equal(r.body.error.code, "FORBIDDEN");
  const r1b = await handle({ method: "PATCH",
    path: `/api/platform/helpdesk/tickets/${t.id}`, actor: agent,
    body: { action: "status", move: "resolve", role: "queue_admin",
      resolution: "দেহে ভূমিকা বসানোর চেষ্টা" } });
  assert.equal(r1b.status, 400);
  assert.equal(r1b.body.error.code, "FORBIDDEN_FIELD");
  const r2 = await handle({ method: "GET",
    path: `/api/platform/helpdesk/tickets/${t.id}`,
    actor: otherTenantAgent });
  assert.equal(r2.status, 404);
  assert.equal(r2.body.error.code, "NOT_FOUND");
  assert.ok(r2.body.error.messages.bn);
  assert.ok(r2.body.error.messages.en);
});

test("কর্মীর পড়া ও বদল অডিটে ওঠে; অন্য ভাড়াটের অডিট দেখা যায় না", () => {
  const { s, t } = seeded();
  s.getTicket(agent, t.id);
  s.patchTicket(agent, t.id, { action: "assign", assigneeId: "agent1" });
  const audit = s.auditTrail(admin);
  const actions = audit.entries.map((e) => e.action);
  assert.ok(actions.includes("helpdesk.ticket_read"));
  assert.ok(actions.includes("helpdesk.ticket_assign"));
  assert.ok(audit.entries.every((e) => e.tenantId === "t1"));
  assert.equal(code(() => s.auditTrail(otherTenantAdmin)), null);
  assert.equal(s.auditTrail(otherTenantAdmin).total, 0);
});

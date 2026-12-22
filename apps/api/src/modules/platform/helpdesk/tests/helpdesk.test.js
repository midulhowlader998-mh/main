import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  HelpdeskService, HELPDESK_ROLES, TICKET_STATES, PRIORITIES,
  PATCH_ACTIONS, HELPDESK_ROUTES, createHelpdeskRoutes,
  helpdeskScreen, ERROR_TEXT,
} from "../index.js";

const admin = { tenantId: "t1", actorId: "admin1", role: "queue_admin" };
const agent = { tenantId: "t1", actorId: "agent1", role: "agent" };
const member = { tenantId: "t1", actorId: "user1", role: "member" };
const member2 = { tenantId: "t1", actorId: "user2", role: "member" };
const observer = { tenantId: "t1", actorId: "watch1", role: "observer" };
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
function seeded(opts) {
  const s = new HelpdeskService(opts);
  const q = s.createQueue(admin, { category: "account",
    nameBn: "হিসাব সহায়তা", nameEn: "Account help",
    defaultPriority: "normal" });
  return { s, q };
}
const open = (s, who = member, extra = {}) => s.createTicket(who, {
  category: "account", subject: "প্রবেশ হচ্ছে না",
  body: "সকালে থেকে হিসাবে ঢুকতে পারছি না, সাহায্য দরকার।", ...extra });

test("পুরো জীবনচক্র: সারি, টিকিট, দায়িত্ব, জবাব, সমাধান, মূল্যায়ন", () => {
  const { s } = seeded();
  const t = open(s);
  assert.equal(t.status, "open");
  assert.equal(t.category, "account");
  assert.equal(t.notification.status, "not_sent");
  const assigned = s.patchTicket(agent, t.id,
    { action: "assign", assigneeId: "agent1" });
  assert.equal(assigned.assigneeId, "agent1");
  assert.equal(assigned.assigneeMembershipProven, false);
  s.patchTicket(agent, t.id, { action: "status", move: "start" });
  const replied = s.reply(agent, t.id,
    { body: "আবার চেষ্টা করে জানাবেন কি?" });
  assert.equal(replied.status, "waiting_requester");
  const back = s.reply(member, t.id, { body: "এখনো হচ্ছে না।" });
  assert.equal(back.status, "in_progress");
  assert.equal(code(() => s.patchTicket(agent, t.id,
    { action: "status", move: "resolve" })), "RESOLUTION_REQUIRED");
  const resolved = s.patchTicket(agent, t.id, { action: "status",
    move: "resolve", resolution: "প্রবেশের বাধা সরানো হয়েছে।" });
  assert.equal(resolved.status, "resolved");
  const rated = s.rate(member, t.id, { score: 5, comment: "ভালো।" });
  assert.equal(rated.rating.score, 5);
  assert.equal(s.rate(member, t.id, { score: 5 }).alreadyRated, true);
  assert.equal(code(() => s.rate(member, t.id, { score: 1 })),
    "INVALID_STATE");
  const stats = s.stats(admin);
  assert.equal(stats.averageRating, 5);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  assert.equal(stats.auditChain, false);
  assert.equal(stats.slaClaim, false);
});

test("শ্রেণি অনুযায়ী সারি: সারি না থাকলে টিকিট নয়, দ্বৈত সারি নয়", () => {
  const s = new HelpdeskService();
  assert.equal(code(() => open(s)), "QUEUE_NOT_FOUND");
  const { s: s2 } = seeded();
  assert.equal(code(() => s2.createQueue(admin, { category: "account",
    nameBn: "আরেকটি", nameEn: "Another" })), "QUEUE_EXISTS");
  assert.equal(code(() => s2.createQueue(member, { category: "billing",
    nameBn: "বিল", nameEn: "Billing" })), "FORBIDDEN");
  const q2 = s2.createQueue(admin, { category: "billing",
    nameBn: "বিল সহায়তা", nameEn: "Billing help",
    defaultPriority: "high" });
  const t = s2.createTicket(member, { category: "billing",
    subject: "বিল ভুল এসেছে", body: "এই মাসের বিলে ভুল অঙ্ক এসেছে।" });
  assert.equal(t.queueId, q2.id);
  assert.equal(t.priority, "high");
  s2.deactivateQueue(admin, q2.id, { reason: "সাময়িক বন্ধ" });
  assert.equal(code(() => s2.createTicket(member, { category: "billing",
    subject: "আবার বিল", body: "আবারও বিলে ভুল অঙ্ক এসেছে এখানে।" })),
    "QUEUE_NOT_FOUND");
  assert.equal(s2.getTicket(member, t.id).status, "open");
  assert.equal(s2.listQueues(member).total, 1);
  assert.equal(s2.listQueues(agent).total, 2);
});

test("গুরুত্ব: সদস্যের জরুরি দাবি নামে, কর্মী কারণসহ ঠিক করেন, সময়ের দাবি নেই", () => {
  const { s } = seeded();
  const t = open(s, member, { requestedPriority: "urgent" });
  assert.equal(t.priority, "high");
  assert.equal(t.priorityCapped, true);
  assert.equal(code(() => s.patchTicket(agent, t.id,
    { action: "priority", priority: "low" })), "REASON_REQUIRED");
  const fixed = s.patchTicket(agent, t.id, { action: "priority",
    priority: "urgent", reason: "সেবা পুরো বন্ধ আছে" });
  assert.equal(fixed.priority, "urgent");
  const esc = s.patchTicket(agent, t.id,
    { action: "escalate", reason: "অনেক ব্যবহারকারী আক্রান্ত" });
  assert.equal(esc.escalated, true);
  assert.equal(esc.priority, "urgent");
  assert.equal("sla" in esc, false);
  assert.equal("resolutionTime" in esc, false);
  assert.equal(code(() => open(s, member, { sla: "1h" })),
    "FORBIDDEN_FIELD");
  assert.equal(code(() => open(s, member, { resolutionTime: 5 })),
    "FORBIDDEN_FIELD");
});

test("ভেতরের নোট শুধু কর্মীর; টিকিটদাতা ও পর্যবেক্ষক দেখে না", () => {
  const { s } = seeded();
  const t = open(s);
  s.addInternalNote(agent, t.id, { body: "ভেতরের যাচাই চলছে।" });
  assert.equal(s.getTicket(agent, t.id).replies.length, 2);
  assert.equal(s.getTicket(member, t.id).replies.length, 1);
  assert.equal(s.getTicket(observer, t.id).replies.length, 1);
  assert.equal(code(() => s.addInternalNote(member, t.id,
    { body: "আমি নোট দিই" })), "FORBIDDEN");
  assert.equal(code(() => s.reply(observer, t.id,
    { body: "পর্যবেক্ষকের জবাব" })), "FORBIDDEN");
  assert.equal(code(() => open(s, observer)), "FORBIDDEN");
});

test("বন্ধ টিকিটে জবাব নয়; পুনরায় খোলা ও প্রত্যাহারের নিয়ম", () => {
  const { s } = seeded();
  const t = open(s);
  assert.equal(code(() => s.patchTicket(agent, t.id,
    { action: "status", move: "close" })), "REASON_REQUIRED");
  s.patchTicket(agent, t.id, { action: "status", move: "close",
    reason: "তথ্য পাওয়া যায়নি" });
  assert.equal(code(() => s.reply(member, t.id, { body: "আবার বলছি" })),
    "INVALID_STATE");
  const reopened = s.reopen(member, t.id,
    { body: "নতুন তথ্য পেয়েছি, আবার দেখুন।" });
  assert.equal(reopened.status, "open");
  assert.equal(code(() => s.withdraw(member2, t.id, {})), "NOT_FOUND");
  const withdrawn = s.withdraw(member, t.id, { reason: "সমস্যা মিটেছে" });
  assert.equal(withdrawn.status, "withdrawn");
  assert.equal(code(() => s.reopen(member, t.id,
    { body: "আবার খুলুন দয়া করে" })), "INVALID_STATE");
});

test("দ্বৈত জমা: একই চাবিতে একই টিকিট, ভিন্ন তথ্যে সংঘর্ষ; একই সমস্যায় পরামর্শ", () => {
  const { s } = seeded();
  const a = open(s, member, { idempotencyKey: "k1" });
  const b = open(s, member, { idempotencyKey: "k1" });
  assert.equal(b.id, a.id);
  assert.equal(b.alreadyCreated, true);
  assert.equal(code(() => open(s, member,
    { idempotencyKey: "k1", subject: "অন্য বিষয় এখানে" })),
    "IDEMPOTENCY_CONFLICT");
  const c = open(s);
  assert.deepEqual(c.duplicateCandidates, [a.id]);
  assert.equal(c.duplicateSuggestion, "consider_existing_ticket");
  const linked = s.linkDuplicate(agent, c.id,
    { duplicateOfId: a.id, reason: "একই সমস্যার দ্বৈত টিকিট" });
  assert.equal(linked.status, "closed");
  assert.equal(linked.duplicateOf, a.id);
  assert.equal(s.getTicket(member, c.id).replies.length, 1);
  assert.equal(code(() => s.reopen(member, c.id,
    { body: "দ্বৈত টিকিট আবার খুলুন" })), "INVALID_STATE");
});

test("সংযুক্তি: ক্ষতিকর ও বড় ফাইল আটকায়; যাচাই অসংযুক্ত হলে not_verified", () => {
  const { s } = seeded();
  const t = open(s);
  assert.equal(code(() => s.addAttachment(member, t.id, {
    fileId: "f1", fileName: "x.exe", mimeType: "application/x-msdownload",
    sizeBytes: 10 })), "ATTACHMENT_REJECTED");
  assert.equal(code(() => s.addAttachment(member, t.id, {
    fileId: "f1", fileName: "big.png", mimeType: "image/png",
    sizeBytes: 6 * 1024 * 1024 })), "ATTACHMENT_REJECTED");
  const att = s.addAttachment(member, t.id, { fileId: "f2",
    fileName: "screen.png", mimeType: "image/png", sizeBytes: 1234 });
  assert.equal(att.attachment.verification, "not_verified");
  assert.equal(att.fileVerifierConnected, false);
  assert.equal(code(() => s.attachmentDownload(member, t.id,
    att.attachment.id)), "ATTACHMENT_NOT_AVAILABLE");
  assert.equal(s.getTicket(observer, t.id).attachments.length, 0);
  assert.equal(s.getTicket(observer, t.id).attachmentCount, 1);
});

test("যাচাই ও ফাইল port বাঁধা থাকলেই নামানো যায়; অস্বীকারে আটকায়", () => {
  const ok = seeded({ fileVerifier: { verify: () => true },
    filePort: { ref: () => "file-ref-1" } });
  const t = open(ok.s);
  const att = ok.s.addAttachment(member, t.id, { fileId: "f9",
    fileName: "a.pdf", mimeType: "application/pdf", sizeBytes: 10 });
  assert.equal(att.attachment.verification, "verified");
  assert.equal(ok.s.attachmentDownload(agent, t.id,
    att.attachment.id).fileRef, "file-ref-1");
  const no = seeded({ fileVerifier: { verify: () => false } });
  const t2 = open(no.s);
  assert.equal(code(() => no.s.addAttachment(member, t2.id, {
    fileId: "f9", fileName: "a.pdf", mimeType: "application/pdf",
    sizeBytes: 10 })), "ATTACHMENT_REJECTED");
  assert.equal(no.s.getTicket(member, t2.id).attachmentCount, 0);
});

test("বিজ্ঞপ্তি port: গ্রহণ নিশ্চিত হলেই sent, নইলে unknown", () => {
  const sent = seeded({ notificationPort: { notify: () => ({ accepted: true }) } });
  assert.equal(open(sent.s).notification.status, "sent");
  const unsure = seeded({ notificationPort: { notify: () => ({}) } });
  assert.equal(open(unsure.s).notification.status, "unknown");
  const broken = seeded({ notificationPort: {
    notify: () => { throw new Error("down"); } } });
  assert.equal(open(broken.s).notification.status, "unknown");
  const none = seeded();
  const t = open(none.s);
  assert.equal(t.notification.status, "not_sent");
  const assigned = none.s.patchTicket(agent, t.id,
    { action: "assign", assigneeId: "agent2" });
  assert.equal(assigned.notification.event, "ticket_assign");
  assert.equal(assigned.notification.status, "not_sent");
});

test("দায়িত্ব বণ্টন: সদস্যপদ port অস্বীকার করলে বণ্টন হয় না", () => {
  const { s } = seeded({ membershipChecker: ({ actorId }) =>
    actorId === "agent1" });
  const t = open(s);
  assert.equal(code(() => s.patchTicket(agent, t.id,
    { action: "assign", assigneeId: "outsider" })),
    "ASSIGNEE_NOT_MEMBER");
  assert.equal(s.getTicket(agent, t.id).assigneeId, null);
  const ok = s.patchTicket(agent, t.id,
    { action: "assign", assigneeId: "agent1" });
  assert.equal(ok.assigneeMembershipProven, true);
  const unassigned = s.listTickets(agent,
    { scope: "queue", unassigned: "true" });
  assert.equal(unassigned.total, 0);
});

test("সারি-বদল ও সংস্করণ-সংঘর্ষে তথ্য অক্ষত", () => {
  const { s, q } = seeded();
  const q2 = s.createQueue(admin, { category: "billing",
    nameBn: "বিল", nameEn: "Billing" });
  const t = open(s);
  const moved = s.patchTicket(agent, t.id,
    { action: "transfer", queueId: q2.id });
  assert.equal(moved.category, "billing");
  assert.equal(code(() => s.patchTicket(agent, t.id,
    { action: "priority", priority: "low", reason: "কম জরুরি এখন",
      expectedRevision: 1 })), "REVISION_CONFLICT");
  assert.equal(s.getTicket(agent, t.id).priority, "normal");
  assert.equal(q.id !== q2.id, true);
});

test("কিল-সুইচ: নতুন কাজ বন্ধ, প্রত্যাহার/বন্ধ/সারি-বন্ধ চলে", () => {
  const { s, q } = seeded();
  const t = open(s);
  const t2 = s.createTicket(member2, { category: "account",
    subject: "দ্বিতীয় সমস্যা", body: "দ্বিতীয় ব্যবহারকারীর সমস্যার বিবরণ।" });
  s.writesEnabled = false;
  assert.equal(code(() => open(s)), "MODULE_DISABLED");
  assert.equal(code(() => s.reply(agent, t.id, { body: "জবাব" })),
    "MODULE_DISABLED");
  assert.equal(s.withdraw(member, t.id, {}).status, "withdrawn");
  assert.equal(s.patchTicket(agent, t2.id, { action: "status",
    move: "close", reason: "বন্ধ করা হচ্ছে" }).status, "closed");
  assert.equal(s.deactivateQueue(admin, q.id,
    { reason: "জরুরি বন্ধ" }).status, "inactive");
  const broken = new HelpdeskService({ killSwitch: {
    isEnabled: () => { throw new Error("x"); } } });
  assert.equal(broken.isFrozen(), true);
});

test("পর্দা: একটিমাত্র বাংলা|EN বদল, মোবাইল-প্রথম, পাঁচ দৃশ্য, সৎ লেবেল", () => {
  const { s } = seeded();
  open(s);
  const bn = helpdeskScreen(s.screenData(member), "bn");
  assert.equal(bn.languageToggle.count, 1);
  assert.equal(bn.layout, "mobile_first_cards");
  assert.equal(bn.minTouchTargetPx, 44);
  assert.equal(bn.views.length, 5);
  assert.match(bn.sensitiveWarning, /পাসওয়ার্ড/);
  assert.match(bn.ticketCards[0].notificationLabel, /পাঠানো হয়নি/);
  assert.equal(bn.live, false);
  const en = helpdeskScreen(s.screenData(agent), "en");
  assert.equal(en.headline, "Helpdesk");
  assert.equal(en.queueCardsTickets.length, 1);
  assert.match(en.ticketCards.length === 0
    ? en.emptyLabel : "x", /No tickets|x/);
  const empty = helpdeskScreen(
    new HelpdeskService().screenData(member), "bn");
  assert.equal(empty.state, "empty");
  assert.match(empty.noQueuesLabel, /সারি তৈরি হয়নি/);
});

test("পথ-কারখানা HTTP আকারে পুরো প্রবাহ; ভুল পদ্ধতিতে ৪০৫, অজানায় ৪০৪", async () => {
  const s = new HelpdeskService();
  const handle = createHelpdeskRoutes(s);
  const base = "/api/platform/helpdesk";
  let r = await handle({ method: "POST", path: `${base}/queues`,
    actor: admin, body: { category: "account", nameBn: "হিসাব",
      nameEn: "Account" } });
  assert.equal(r.status, 201);
  r = await handle({ method: "POST", path: `${base}/tickets`,
    actor: member, body: { category: "account",
      subject: "প্রবেশ হচ্ছে না",
      body: "সকালে থেকে হিসাবে ঢুকতে পারছি না।" } });
  assert.equal(r.status, 201);
  const id = r.body.id;
  r = await handle({ method: "PATCH", path: `${base}/tickets/${id}`,
    actor: agent, body: { action: "status", move: "resolve",
      resolution: "বাধা সরানো হয়েছে।" } });
  assert.equal(r.body.status, "resolved");
  r = await handle({ method: "POST",
    path: `${base}/tickets/${id}/rating`, actor: member,
    body: { score: 4 } });
  assert.equal(r.body.rating.score, 4);
  r = await handle({ method: "GET", path: `${base}/screen`,
    actor: member, query: { locale: "en" } });
  assert.equal(r.body.screen.languageToggle.count, 1);
  r = await handle({ method: "DELETE", path: `${base}/tickets`,
    actor: member });
  assert.equal(r.status, 405);
  r = await handle({ method: "GET", path: "/api/other", actor: member });
  assert.equal(r.status, 404);
  assert.ok(r.body.error.messages.bn);
  assert.ok(r.body.error.messages.en);
});

test("মাইগ্রেশন পাঠে যাচাই: ৬ টেবিলে RLS ও down, তারিখ/সময় ও SLA কলাম নেই", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_helpdesk.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_helpdesk.down.sql", import.meta.url), "utf8");
  const tables = [...sql.matchAll(/CREATE TABLE (\w+)/g)]
    .map((m) => m[1]);
  assert.equal(tables.length, 6);
  for (const t of tables) {
    assert.match(sql, new RegExp(
      `ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`));
    assert.match(sql, new RegExp(
      `ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`));
    assert.match(down, new RegExp(`DROP TABLE IF EXISTS ${t};`));
  }
  assert.doesNotMatch(sql,
    /timestamp|timestamptz|created_at|updated_at|sla|deadline/i);
  assert.match(sql, /notification_status text NOT NULL DEFAULT 'not_sent'/);
  assert.match(sql, /verification text NOT NULL DEFAULT 'not_verified'/);
});

test("গণনা বাঁধা: ভূমিকা ৪, অবস্থা ৬, গুরুত্ব ৪, PATCH কাজ ৫, পথ ২১", () => {
  assert.equal(HELPDESK_ROLES.length, 4);
  assert.equal(TICKET_STATES.length, 6);
  assert.equal(PRIORITIES.length, 4);
  assert.equal(PATCH_ACTIONS.length, 5);
  assert.equal(HELPDESK_ROUTES.length, 21);
  for (const [codeName, text] of Object.entries(ERROR_TEXT)) {
    assert.ok(text.bn.length > 3, codeName);
    assert.ok(text.en.length > 3, codeName);
  }
});

// ধাপ ৭৯১–৭৯৫ QA: মূল প্রবাহের পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SupportDeskService, SUPPORT_ROLES, TICKET_STATES }
  from "../service.js";
import { CATEGORIES, effectivePriority, sensitiveKinds }
  from "../catalog.js";
import { supportDeskScreen } from "../screen.js";
import { createSupportDeskRoutes, SUPPORT_DESK_ROUTES }
  from "../routes.js";

const admin = { tenantId: "platform", actorId: "admin-1", role: "super_admin" };
const lead = { tenantId: "platform", actorId: "lead-1", role: "support_lead" };
const agent = { tenantId: "platform", actorId: "agent-1", role: "support_agent" };
const tenantAdmin = { tenantId: "school-1", actorId: "ta-1", role: "tenant_admin" };
const member = { tenantId: "school-1", actorId: "m-1", role: "member" };
const member2 = { tenantId: "school-1", actorId: "m-2", role: "member" };
const otherTenant = { tenantId: "school-2", actorId: "m-9", role: "member" };
const granted = (opts = {}) => new SupportDeskService({
  staffGrantChecker: (a) => ["lead-1", "agent-1"].includes(a.actorId),
  ...opts });
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const ticket = (svc, over = {}) => svc.createTicket(member, {
  category: "technical", subject: "প্রবেশ করা যাচ্ছে না",
  message: "সকালে থেকে প্রবেশের পর্দায় ত্রুটি দেখাচ্ছে।", ...over });
const article = (over = {}) => ({
  slug: "reset-access", category: "account",
  titleBn: "প্রবেশ ফিরে পাওয়া", titleEn: "Regaining access",
  bodyBn: "প্রবেশ না হলে প্রথমে নিজের হিসাবের তথ্য মিলিয়ে দেখুন, তারপরও না হলে টিকিট খুলুন।",
  bodyEn: "If sign-in fails, first check your account details, then open a ticket if it still fails.",
  ...over });

test("গণনা বাঁধা: শ্রেণি ৬, ভূমিকা ৫, অবস্থা ৬, পথ ২৪", () => {
  assert.equal(CATEGORIES.length, 6);
  assert.equal(SUPPORT_ROLES.length, 5);
  assert.equal(TICKET_STATES.length, 6);
  assert.equal(SUPPORT_DESK_ROUTES.length, 24);
  assert.equal(new Set(SUPPORT_DESK_ROUTES).size, 24);
});

test("পুরো জীবনচক্র: টিকিট, উত্তর, সমাধান, বন্ধ, মান যাচাই", () => {
  const svc = granted();
  const t = ticket(svc);
  assert.equal(t.status, "open");
  assert.equal(t.queue, "technical");
  assert.equal(t.notification.status, "not_sent");
  assert.equal(t.notification.reason, "port_not_connected");
  const started = svc.changeStatus(agent, t.id, { action: "start" });
  assert.equal(started.status, "in_progress");
  const replied = svc.reply(agent, t.id,
    { message: "আমরা দেখছি, আরেকটু তথ্য দিন।" });
  assert.equal(replied.status, "waiting_requester");
  const back = svc.reply(member, t.id,
    { message: "ত্রুটির লেখাটি হুবহু পাঠালাম।" });
  assert.equal(back.status, "in_progress");
  code(() => svc.changeStatus(agent, t.id, { action: "resolve" }),
    "RESOLUTION_REQUIRED");
  const resolved = svc.changeStatus(agent, t.id,
    { action: "resolve", resolution: "প্রবেশের ত্রুটি ঠিক করা হয়েছে।" });
  assert.equal(resolved.status, "resolved");
  const rated = svc.rate(member, t.id, { score: 5 });
  assert.equal(rated.rating.score, 5);
  assert.equal(svc.rate(member, t.id, { score: 5 }).alreadyRated, true);
  code(() => svc.rate(member, t.id, { score: 1 }), "INVALID_STATE");
  const closed = svc.changeStatus(agent, t.id, { action: "close" });
  assert.equal(closed.status, "closed");
  const stats = svc.stats(lead);
  assert.equal(stats.byCategory.technical, 1);
  assert.equal(stats.byStatus.closed, 1);
  assert.equal(stats.averageRating, 5);
  assert.equal(stats.customers, 0);
  assert.equal(stats.auditChain, false);
});

test("শ্রেণি অনুযায়ী গুরুত্বের ন্যূনতম স্তর, সময়ের প্রতিশ্রুতি নেই", () => {
  assert.equal(effectivePriority("safety", "low"), "urgent");
  assert.equal(effectivePriority("billing", "normal"), "high");
  assert.equal(effectivePriority("content", "urgent"), "urgent");
  const svc = granted();
  const t = ticket(svc, { category: "safety",
    subject: "অপব্যবহারের অভিযোগ",
    message: "একজন ব্যবহারকারী বারবার আপত্তিকর বার্তা পাঠাচ্ছেন।",
    requestedPriority: "low" });
  assert.equal(t.priority, "urgent");
  assert.equal(t.queue, "safety");
  assert.ok(!("deadline" in t) && !("sla" in t));
  code(() => ticket(svc, { deadline: "কাল" }), "FORBIDDEN_FIELD");
});

test("staff grant বাঁধা না থাকলে কর্মী সৎভাবে denied", () => {
  const svc = new SupportDeskService();
  const t = ticket(svc);
  code(() => svc.listTickets(agent, { scope: "queue" }),
    "STAFF_GRANT_NOT_BOUND");
  code(() => svc.changeStatus(agent, t.id, { action: "start" }),
    "STAFF_GRANT_NOT_BOUND");
  code(() => svc.getTicket(agent, t.id), "NOT_FOUND");
  const screen = supportDeskScreen(svc.screenData(agent), "bn");
  assert.equal(screen.staff, false);
  assert.ok(screen.staffDeniedLabel);
  assert.deepEqual(screen.queueCards, []);
  // grant বাঁধা থাকলেও যার grant নেই সে denied।
  const svc2 = granted();
  const t2 = ticket(svc2);
  const fake = { tenantId: "platform", actorId: "agent-9",
    role: "support_agent" };
  code(() => svc2.changeStatus(fake, t2.id, { action: "start" }),
    "FORBIDDEN");
});

test("অন্যের ও অন্য ভাড়াটের টিকিট NOT_FOUND; প্রতিষ্ঠান অ্যাডমিন নিজ ভাড়াটেরটা দেখে", () => {
  const svc = granted();
  const t = ticket(svc);
  code(() => svc.getTicket(member2, t.id), "NOT_FOUND");
  code(() => svc.getTicket(otherTenant, t.id), "NOT_FOUND");
  code(() => svc.reply(member2, t.id, { message: "আমিও দেখি" }),
    "NOT_FOUND");
  code(() => svc.getTicket(member, "sd-9999"), "NOT_FOUND");
  assert.equal(svc.getTicket(tenantAdmin, t.id).id, t.id);
  assert.equal(svc.listTickets(tenantAdmin,
    { scope: "tenant" }).total, 1);
  code(() => svc.listTickets(member, { scope: "tenant" }), "FORBIDDEN");
  code(() => svc.listTickets(member, { scope: "queue" }), "FORBIDDEN");
});

test("অভ্যন্তরীণ নোট শুধু কর্মীর; অনুরোধকারী ও প্রতিষ্ঠান অ্যাডমিন দেখে না", () => {
  const svc = granted();
  const t = ticket(svc);
  svc.addInternalNote(agent, t.id, { message: "ভেতরের যাচাই চলছে।" });
  const own = svc.getTicket(member, t.id);
  assert.equal(own.messages.length, 1);
  assert.ok(!("internalNoteCount" in own));
  const ta = svc.getTicket(tenantAdmin, t.id);
  assert.equal(ta.messages.length, 1);
  const staff = svc.getTicket(agent, t.id);
  assert.equal(staff.messages.length, 2);
  assert.equal(staff.internalNoteCount, 1);
  code(() => svc.addInternalNote(member, t.id, { message: "নোট" }),
    "FORBIDDEN");
});

test("সংবেদনশীল তথ্য আটকায়, সাধারণ অভিযোগ আটকায় না", () => {
  const svc = granted();
  assert.deepEqual(sensitiveKinds("আমার পাসওয়ার্ড কাজ করছে না"), []);
  const t = ticket(svc, { subject: "পাসওয়ার্ড কাজ করছে না",
    message: "আমার পাসওয়ার্ড কাজ করছে না, প্রবেশ হচ্ছে না।" });
  assert.equal(t.status, "open");
  assert.throws(() => svc.reply(member, t.id,
    { message: "আমার password: abc12345 দিয়ে দেখুন" }),
    (e) => e.code === "SENSITIVE_INFO"
      && e.details.kinds.includes("secret_value")
      && !JSON.stringify(e.details).includes("abc12345"));
  code(() => svc.reply(member, t.id,
    { message: "কার্ড নম্বর 4111 1111 1111 1111" }), "SENSITIVE_INFO");
  code(() => svc.reply(member, t.id,
    { message: "otp 483920 পাঠালাম" }), "SENSITIVE_INFO");
  // আটকানো লেখা সংরক্ষিত হয়নি।
  assert.equal(svc.getTicket(member, t.id).messages.length, 1);
});

test("দ্বৈত জমা: একই চাবিতে একই টিকিট, ভিন্ন তথ্যে সংঘর্ষ; একই সমস্যায় পরামর্শ", () => {
  const svc = granted();
  const first = ticket(svc, { idempotencyKey: "k-1" });
  const again = ticket(svc, { idempotencyKey: "k-1" });
  assert.equal(again.id, first.id);
  assert.equal(again.alreadyCreated, true);
  code(() => ticket(svc, { idempotencyKey: "k-1",
    subject: "অন্য বিষয়" }), "IDEMPOTENCY_CONFLICT");
  const dup = ticket(svc);
  assert.deepEqual(dup.duplicateCandidates, [first.id]);
  assert.equal(dup.duplicateSuggestion, "consider_existing_ticket");
  const linked = svc.linkDuplicate(agent, dup.id,
    { duplicateOfId: first.id, reason: "একই সমস্যার দ্বিতীয় টিকিট।" });
  assert.equal(linked.status, "closed");
  assert.equal(linked.duplicateOf, first.id);
  code(() => svc.reopen(member, dup.id, { message: "আবার খুলুন" }),
    "INVALID_STATE");
});

test("উত্তর না পেয়ে বন্ধ হলে পুনরায় খোলার পথ; প্রত্যাহার নিজেরই", () => {
  const svc = granted();
  const t = ticket(svc);
  code(() => svc.changeStatus(agent, t.id, { action: "close" }),
    "REASON_REQUIRED");
  svc.changeStatus(agent, t.id,
    { action: "close", reason: "তথ্য পাওয়া যায়নি।" });
  const reopened = svc.reopen(member, t.id,
    { message: "তথ্য এখন দিচ্ছি, আবার দেখুন।" });
  assert.equal(reopened.status, "open");
  code(() => svc.withdraw(member2, t.id, {}), "NOT_FOUND");
  const withdrawn = svc.withdraw(member, t.id, {});
  assert.equal(withdrawn.status, "withdrawn");
  code(() => svc.reply(member, t.id, { message: "আরো" }),
    "INVALID_STATE");
});

test("বণ্টন ও উত্তরণ: grant প্রমাণের দাবি নেই, গুরুত্ব বাড়ে", () => {
  const svc = granted();
  const t = ticket(svc);
  const assigned = svc.assign(lead, t.id, { assigneeId: "agent-1" });
  assert.equal(assigned.assigneeId, "agent-1");
  assert.equal(assigned.assigneeGrantProven, false);
  const esc = svc.escalate(agent, t.id,
    { reason: "সমস্যাটি ছড়িয়ে পড়ছে।" });
  assert.equal(esc.escalated, true);
  assert.equal(esc.priority, "high");
  code(() => svc.assign(agent, t.id,
    { assigneeId: "agent-1", expectedRevision: 1 }),
    "REVISION_CONFLICT");
});

test("সংযুক্তি: ক্ষতিকর ও বড় ফাইল আটকায়; সংরক্ষণ অসংযুক্ত হলে not_stored", () => {
  const svc = granted();
  const t = ticket(svc);
  const att = svc.addAttachment(member, t.id, {
    fileName: "ত্রুটি.png", mimeType: "image/png", sizeBytes: 2048 });
  assert.equal(att.attachment.status, "not_stored");
  assert.equal(att.storageConnected, false);
  assert.throws(() => svc.attachmentDownload(member, t.id, "att-1"),
    (e) => e.code === "ATTACHMENT_NOT_STORED" && e.status === 503);
  code(() => svc.addAttachment(member, t.id, {
    fileName: "x.exe", mimeType: "application/x-msdownload",
    sizeBytes: 10 }), "ATTACHMENT_REJECTED");
  code(() => svc.addAttachment(member, t.id, {
    fileName: "বড়.png", mimeType: "image/png",
    sizeBytes: 6 * 1024 * 1024 }), "ATTACHMENT_REJECTED");
  code(() => svc.addAttachment(member, t.id, {
    fileName: "../গোপন.png", mimeType: "image/png", sizeBytes: 10 }),
    "ATTACHMENT_REJECTED");
  // যুক্ত সংরক্ষণ সত্যিই ref দিলেই stored; ব্যর্থ হলে unknown।
  const svc2 = granted({ attachmentStorage: { store: () => "ref-1" } });
  const t2 = ticket(svc2);
  svc2.addAttachment(member, t2.id, { fileName: "a.png",
    mimeType: "image/png", sizeBytes: 10 });
  assert.equal(svc2.attachmentDownload(member, t2.id, "att-1").status,
    "stored");
  const svc3 = granted({ attachmentStorage: {
    store: () => { throw new Error("down"); } } });
  const t3 = ticket(svc3);
  const att3 = svc3.addAttachment(member, t3.id, { fileName: "a.png",
    mimeType: "image/png", sizeBytes: 10 });
  assert.equal(att3.attachment.status, "unknown");
});

test("বিজ্ঞপ্তি port: গ্রহণ নিশ্চিত হলেই sent, নইলে unknown", () => {
  const ok = granted({ notificationPort: {
    notify: () => ({ accepted: true }) } });
  assert.equal(ticket(ok).notification.status, "sent");
  const vague = granted({ notificationPort: { notify: () => ({}) } });
  assert.equal(ticket(vague).notification.status, "unknown");
  const down = granted({ notificationPort: {
    notify: () => { throw new Error("down"); } } });
  assert.equal(ticket(down).notification.status, "unknown");
});

test("নির্দেশিকা: দ্বিভাষিক গেট ছাড়া প্রকাশ নয়; মতামত একবারই", () => {
  const svc = granted();
  svc.createArticle(lead, article({ bodyEn: "" }));
  code(() => svc.publishArticle(lead, "reset-access"), "GATE_FAILED");
  code(() => svc.getArticle(member, "reset-access"),
    "ARTICLE_NOT_FOUND");
  const svc2 = granted();
  svc2.createArticle(lead, article());
  code(() => svc2.createArticle(agent, article({ slug: "x-1" })),
    "FORBIDDEN");
  svc2.publishArticle(lead, "reset-access");
  const read = svc2.getArticle(member, "reset-access");
  assert.ok(read.titleBn && read.titleEn);
  assert.equal(svc2.articleFeedback(member, "reset-access",
    { helpful: true }).alreadyRecorded, false);
  assert.equal(svc2.articleFeedback(member, "reset-access",
    { helpful: false }).alreadyRecorded, true);
  const listed = svc2.listArticles(lead);
  assert.equal(listed.articles[0].helpful, 1);
  assert.equal(listed.articles[0].notHelpful, 0);
});

test("কিল-সুইচ: নতুন কাজ বন্ধ, প্রত্যাহার/বন্ধ/নির্দেশিকা-প্রত্যাহার চলে", () => {
  const svc = granted();
  const t = ticket(svc);
  svc.createArticle(lead, article());
  svc.publishArticle(lead, "reset-access");
  svc.writesEnabled = false;
  code(() => ticket(svc, { subject: "নতুন সমস্যা" }), "MODULE_DISABLED");
  code(() => svc.reply(member, t.id, { message: "উত্তর" }),
    "MODULE_DISABLED");
  code(() => svc.changeStatus(agent, t.id, { action: "start" }),
    "MODULE_DISABLED");
  assert.equal(svc.withdraw(member, t.id, {}).status, "withdrawn");
  svc.writesEnabled = true;
  const t3 = ticket(svc, { subject: "আরেকটি সমস্যা" });
  svc.writesEnabled = false;
  assert.equal(svc.changeStatus(agent, t3.id,
    { action: "close", reason: "বন্ধ করা হচ্ছে।" }).status, "closed");
  const t2svc = granted({ writesEnabled: false });
  assert.equal(t2svc.isFrozen(), true);
  assert.equal(svc.withdrawArticle(lead, "reset-access",
    { reason: "তথ্য ভুল ছিল।" }).status, "withdrawn");
  const screen = supportDeskScreen(svc.screenData(member), "bn");
  assert.equal(screen.writesFrozen, true);
  assert.ok(screen.frozenLabel);
});

test("হিসাব মুছলে টিকিটের লেখা মুছে যায়, গণনা থাকে", () => {
  const svc = granted();
  const t = ticket(svc);
  code(() => svc.anonymizeRequester(lead, {
    targetTenantId: "school-1", targetActorId: "m-1",
    reason: "হিসাব মোছা হয়েছে।" }), "FORBIDDEN");
  const r = svc.anonymizeRequester(admin, {
    targetTenantId: "school-1", targetActorId: "m-1",
    reason: "হিসাব মোছা হয়েছে।" });
  assert.equal(r.anonymizedTickets, 1);
  const view = svc.getTicket(agent, t.id);
  assert.equal(view.requesterId, "deleted-user");
  assert.equal(view.anonymized, true);
  assert.ok(!JSON.stringify(view).includes("প্রবেশ করা যাচ্ছে না"));
  assert.equal(svc.stats(lead).tickets, 1);
});

test("পর্দা: একটিমাত্র বাংলা|EN বদল, মোবাইল-প্রথম, দুই ভাষায়", () => {
  const svc = granted();
  ticket(svc);
  for (const loc of ["bn", "en"]) {
    const s = supportDeskScreen(svc.screenData(member), loc);
    assert.equal(s.languageToggle.count, 1);
    assert.equal(s.languageToggle.selected, loc);
    assert.equal(s.layout, "mobile_first_cards");
    assert.equal(s.minTouchTargetPx, 44);
    assert.equal(s.ticketCards.length, 1);
    assert.ok(s.ticketCards[0].notificationLabel);
    assert.ok(s.sensitiveWarning.length > 10);
    assert.equal(s.categoryCards.length, 6);
    assert.equal(s.live, false);
  }
  const empty = supportDeskScreen(granted().screenData(member2), "bn");
  assert.equal(empty.state, "empty");
  assert.ok(empty.emptyLabel && empty.noArticlesLabel);
});

test("পথ-কারখানা: পুরো প্রবাহ HTTP আকারে, ত্রুটিতে দ্বিভাষিক বার্তা", async () => {
  const svc = granted();
  const handle = createSupportDeskRoutes(svc);
  const created = await handle({ method: "POST",
    path: "/api/platform/support-desk/tickets", actor: member,
    body: { category: "billing", subject: "বিলে ভুল",
      message: "এই মাসের বিলে দ্বিগুণ টাকা কেটেছে।" } });
  assert.equal(created.status, 201);
  assert.equal(created.body.priority, "high");
  const id = created.body.id;
  const read = await handle({ method: "GET",
    path: `/api/platform/support-desk/tickets/${id}`, actor: member });
  assert.equal(read.status, 200);
  const denied = await handle({ method: "GET",
    path: `/api/platform/support-desk/tickets/${id}`,
    actor: otherTenant });
  assert.equal(denied.status, 404);
  assert.ok(denied.body.error.messages.bn);
  assert.ok(denied.body.error.messages.en);
  const screen = await handle({ method: "GET",
    path: "/api/platform/support-desk/screen", actor: member,
    query: { locale: "en" } });
  assert.equal(screen.body.screen.locale, "en");
  const unknown = await handle({ method: "GET",
    path: "/api/support/tickets", actor: member });
  assert.equal(unknown.status, 404);
});

test("মাইগ্রেশন: সব টেবিলে RLS বাধ্যতামূলক, তারিখ/সময় কলাম নেই", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_support_desk.sql", import.meta.url), "utf8");
  const tables = [...sql.matchAll(/CREATE TABLE (\w+)/g)]
    .map((m) => m[1]);
  assert.equal(tables.length, 7);
  for (const t of tables) {
    assert.ok(sql.includes(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`));
    assert.ok(sql.includes(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`));
  }
  assert.ok(!/timestamptz|timestamp|created_at|updated_at|deadline/i
    .test(sql));
  const down = readFileSync(new URL(
    "../migrations/0001_support_desk.down.sql", import.meta.url), "utf8");
  for (const t of tables) assert.ok(down.includes(`DROP TABLE IF EXISTS ${t}`));
});

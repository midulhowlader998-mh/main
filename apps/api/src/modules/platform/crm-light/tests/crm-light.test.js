import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CrmLightService, CRM_LIGHT_ROLES, STAFF_ROLES,
  CONTACT_CATEGORIES, CONSENT_STATES, CONTACT_STATES, DEAL_STAGES,
  TERMINAL_STAGES, TASK_STATES, NOTE_VISIBILITIES,
  MESSAGE_CHANNELS, MESSAGE_STATES } from "../service.js";
import { CRM_LIGHT_ROUTES, createCrmLightRoutes } from "../routes.js";
import { crmLightScreen } from "../screen.js";
import { ERROR_TEXT } from "../errors.js";

const lead = { tenantId: "tenant-1", actorId: "lead-1",
  role: "team_lead" };
const sales = { tenantId: "tenant-1", actorId: "sales-1",
  role: "sales_member" };
const sales2 = { tenantId: "tenant-1", actorId: "sales-2",
  role: "sales_member" };
const observer = { tenantId: "tenant-1", actorId: "obs-1",
  role: "observer" };
const dataAdmin = { tenantId: "tenant-1", actorId: "data-1",
  role: "data_admin" };
const staff = { tenantId: "tenant-1", actorId: "staff-1",
  role: "super_admin", staffGrant: true };

const contactBody = (over = {}) => ({
  id: "contact-1", nameBn: "রহিম উদ্দিন", nameEn: "Rahim Uddin",
  category: "lead", sourceLabel: "ওয়েবসাইটের ফর্ম",
  consentStatus: "granted", email: "rahim@example.com",
  phone: "+8801712345678", ...over,
});
const throws = (fn, code) => assert.throws(fn,
  (e) => e.code === code, code);
const rejects = async (fn, code) => assert.rejects(fn,
  (e) => e.code === code, code);

function seeded(svc = new CrmLightService()) {
  svc.createContact(sales, contactBody());
  return svc;
}

test("চুক্তির গণনা: ভূমিকা, শ্রেণি, সম্মতি, ধাপ, অবস্থা, পথ", () => {
  assert.equal(CRM_LIGHT_ROLES.length, 5);
  assert.equal(STAFF_ROLES.length, 1);
  assert.equal(CONTACT_CATEGORIES.length, 4);
  assert.equal(CONSENT_STATES.length, 4);
  assert.equal(CONTACT_STATES.length, 2);
  assert.equal(DEAL_STAGES.length, 7);
  assert.equal(TERMINAL_STAGES.length, 2);
  assert.equal(TASK_STATES.length, 3);
  assert.equal(NOTE_VISIBILITIES.length, 2);
  assert.equal(MESSAGE_CHANNELS.length, 3);
  assert.equal(MESSAGE_STATES.length, 2);
  assert.equal(CRM_LIGHT_ROUTES.length, 27);
  for (const text of Object.values(ERROR_TEXT)) {
    assert.ok(text.bn.length > 0);
    assert.ok(text.en.length > 0);
  }
});

test("পুরো প্রবাহ: যোগাযোগ, আলোচনা ধাপে এগোয়, নোট, কাজ, ফলাফল", () => {
  const svc = seeded();
  const deal = svc.createDeal(sales, { id: "deal-1",
    contactId: "contact-1", titleBn: "কোর্স বিক্রির আলোচনা",
    titleEn: "Course sale discussion", valueLabel: "ছোট প্যাকেজ" });
  assert.equal(deal.stage, "new");
  assert.equal(deal.stageHistory.length, 1);
  svc.createNote(sales, "contact-1", { id: "note-1",
    text: "প্রথম আলাপে আগ্রহ দেখিয়েছেন।" });
  const task = svc.createTask(lead, { id: "task-1",
    contactId: "contact-1", titleBn: "আবার ফোন করা",
    titleEn: "Call again", assigneeId: "sales-1",
    dueLabel: "আগামী সপ্তাহে" });
  assert.equal(task.status, "open");
  for (const stage of ["contacted", "qualified", "proposal",
    "negotiation"])
    svc.updateDeal(sales, "deal-1", { stage });
  const won = svc.updateDeal(sales, "deal-1", { stage: "won",
    outcomeNote: "প্যাকেজ নিতে রাজি হয়েছেন।" });
  assert.equal(won.stage, "won");
  assert.equal(won.stageHistory.length, 6);
  assert.equal(won.stageHistory[5].fromStage, "negotiation");
  const done = svc.updateTask(sales, "task-1", { status: "done" });
  assert.equal(done.status, "done");
  const board = svc.listDeals(observer, {});
  assert.equal(board.byStage.won, 1);
  assert.equal(svc.listNotes(observer, "contact-1").noteCount, 1);
});

test("সম্মতি ও আড়াল: কাঁচা ঠিকানা থাকে না, সম্মতি ছাড়া তথ্য নয়", () => {
  const svc = seeded();
  const view = svc.getContact(observer, "contact-1");
  assert.equal(view.emailMasked, "r***@example.com");
  assert.equal(view.phoneMasked, "***678");
  const raw = JSON.stringify(view);
  assert.ok(!raw.includes("rahim@example.com"));
  assert.ok(!raw.includes("1712345678"));
  assert.ok(!("emailFingerprint" in view));
  throws(() => svc.createContact(sales, contactBody({
    id: "contact-2", nameEn: "Other Person", nameBn: "অন্য জন",
    consentStatus: "unknown" })), "CONSENT_REQUIRED");
  const noConsent = svc.createContact(sales, contactBody({
    id: "contact-2", nameEn: "Other Person", nameBn: "অন্য জন",
    consentStatus: "declined", email: undefined, phone: undefined }));
  assert.equal(noConsent.emailMasked, null);
  throws(() => svc.createContact(sales, contactBody({
    id: "contact-3", nameEn: "Third Person", nameBn: "তৃতীয় জন",
    sourceLabel: undefined, email: undefined, phone: undefined,
    consentStatus: "unknown" })), "SOURCE_REQUIRED");
});

test("দ্বৈত যোগাযোগ শনাক্ত, একই জমায় একই ফল, ভিন্ন বিবরণে সংঘর্ষ", () => {
  const svc = seeded();
  const again = svc.createContact(sales, contactBody());
  assert.equal(again.revision, 1);
  assert.equal(svc.listContacts(lead, {}).contactCount, 1);
  throws(() => svc.createContact(sales, contactBody({
    id: "contact-2", nameEn: "Different Name", nameBn: "ভিন্ন নাম",
  })), "DUPLICATE_CONTACT");
  throws(() => svc.createContact(sales, contactBody({
    id: "contact-2", email: "other@example.com",
    phone: "+8801812345678" })), "DUPLICATE_CONTACT");
  throws(() => svc.createContact(sales, contactBody({
    category: "customer" })), "CONTACT_EXISTS");
});

test("সম্মতি প্রত্যাহারে তথ্য মুছে ও বার্তা বন্ধ", async () => {
  let calls = 0;
  const svc = seeded(new CrmLightService({
    notificationPort: async ({ tenantId, contactId }) => {
      calls += 1;
      return { sent: true, tenantId, contactId,
        messageRef: "msg:ref-1" };
    } }));
  const sent = await svc.sendMessage(sales, "contact-1",
    { templateRef: "crm:welcome", channel: "email" });
  assert.equal(sent.status, "sent");
  assert.equal(calls, 1);
  const withdrawn = svc.withdrawConsent(dataAdmin, "contact-1", {});
  assert.equal(withdrawn.consentStatus, "withdrawn");
  assert.equal(withdrawn.emailMasked, null);
  assert.equal(withdrawn.phoneMasked, null);
  await rejects(() => svc.sendMessage(sales, "contact-1",
    { templateRef: "crm:welcome" }), "CONSENT_REQUIRED");
  assert.equal(calls, 1);
  const log = svc.listMessages(lead, {});
  assert.equal(log.messages[1].status, "not_sent");
  assert.equal(log.messages[1].reasonCode, "consent_required");
});

test("পোর্ট অসংযুক্ত, ব্যর্থ ও অমিলে সৎ not_sent", async () => {
  const unbound = seeded();
  const r1 = await unbound.sendMessage(sales, "contact-1",
    { templateRef: "crm:welcome" });
  assert.equal(r1.status, "not_sent");
  assert.equal(r1.reasonCode, "port_unbound");
  const failing = seeded(new CrmLightService({
    notificationPort: async () => { throw new Error("down"); } }));
  const r2 = await failing.sendMessage(sales, "contact-1",
    { templateRef: "crm:welcome" });
  assert.equal(r2.status, "not_sent");
  assert.equal(r2.reasonCode, "port_failed");
  const mismatch = seeded(new CrmLightService({
    notificationPort: async () => ({ sent: true,
      tenantId: "tenant-9", contactId: "contact-1",
      messageRef: "msg:x" }) }));
  const r3 = await mismatch.sendMessage(sales, "contact-1",
    { templateRef: "crm:welcome" });
  assert.equal(r3.status, "not_sent");
  assert.equal(r3.reasonCode, "port_mismatch");
});

test("ধাপ পেছনে নেওয়ার হিসাব, ফলাফল ছাড়া শেষ নয়, আবার খোলা নেতার", () => {
  const svc = seeded();
  svc.createDeal(sales, { id: "deal-1", contactId: "contact-1",
    titleBn: "আলোচনা", titleEn: "Discussion" });
  svc.updateDeal(sales, "deal-1", { stage: "proposal" });
  throws(() => svc.updateDeal(sales, "deal-1",
    { stage: "contacted" }), "REASON_REQUIRED");
  const back = svc.updateDeal(sales, "deal-1",
    { stage: "contacted", reason: "আরও তথ্য লাগবে" });
  assert.equal(back.stageHistory.length, 3);
  assert.equal(back.stageHistory[2].fromStage, "proposal");
  assert.equal(back.stageHistory[2].reason, "আরও তথ্য লাগবে");
  const same = svc.updateDeal(sales, "deal-1",
    { stage: "contacted" });
  assert.equal(same.stageHistory.length, 3);
  throws(() => svc.updateDeal(sales, "deal-1", { stage: "lost" }),
    "OUTCOME_REQUIRED");
  svc.updateDeal(sales, "deal-1", { stage: "lost",
    outcomeNote: "এখন নেবেন না বলেছেন।" });
  throws(() => svc.updateDeal(sales, "deal-1",
    { stage: "negotiation", reason: "আবার আগ্রহ" }), "FORBIDDEN");
  const reopened = svc.updateDeal(lead, "deal-1",
    { stage: "negotiation", reason: "আবার আগ্রহ দেখিয়েছেন" });
  assert.equal(reopened.stage, "negotiation");
  assert.equal(reopened.outcomeNote, null);
});

test("মূল্য শুধু লেখা-চিহ্ন: সংখ্যা ও মুদ্রা প্রত্যাখ্যাত", () => {
  const svc = seeded();
  throws(() => svc.createDeal(sales, { id: "deal-1",
    contactId: "contact-1", titleBn: "আলোচনা",
    titleEn: "Discussion", valueLabel: "5000 টাকা" }),
    "VALUE_LABEL_ONLY");
  throws(() => svc.createDeal(sales, { id: "deal-1",
    contactId: "contact-1", titleBn: "আলোচনা",
    titleEn: "Discussion", valueLabel: "BDT 5000" }),
    "VALUE_LABEL_ONLY");
  const deal = svc.createDeal(sales, { id: "deal-1",
    contactId: "contact-1", titleBn: "আলোচনা",
    titleEn: "Discussion", valueLabel: "বড় প্যাকেজ" });
  assert.equal(deal.valueLabel, "বড় প্যাকেজ");
});

test("নোট: ব্যক্তিগত নোট অন্যের কাছে নেই, দলের নোট সবাই পড়ে", () => {
  const svc = seeded();
  svc.createNote(sales, "contact-1", { id: "note-1",
    text: "দলের জন্য নোট।" });
  svc.createNote(sales, "contact-1", { id: "note-2",
    text: "শুধু আমার নোট।", visibility: "private" });
  assert.equal(svc.listNotes(sales, "contact-1").noteCount, 2);
  assert.equal(svc.listNotes(sales2, "contact-1").noteCount, 1);
  assert.equal(svc.listNotes(lead, "contact-1").noteCount, 1);
  assert.equal(svc.listNotes(observer, "contact-1").noteCount, 1);
  throws(() => svc.deleteNote(sales2, "note-2", {}), "NOT_FOUND");
  assert.equal(svc.deleteNote(sales, "note-2", {}).deleted, true);
});

test("কাজ: দায়িত্বপ্রাপ্ত চলে গেলে অনাথ তালিকা ও পুনঃবণ্টন, স্মরণ", async () => {
  const svc = seeded();
  svc.createTask(lead, { id: "task-1", contactId: "contact-1",
    titleBn: "ফোন করা", titleEn: "Call", assigneeId: "sales-9" });
  const orphans = svc.orphanTasks(lead,
    { activeMemberIds: ["lead-1", "sales-1"] });
  assert.equal(orphans.taskCount, 1);
  const moved = svc.updateTask(lead, "task-1",
    { assigneeId: "sales-1" });
  assert.equal(moved.assigneeId, "sales-1");
  assert.equal(svc.orphanTasks(lead,
    { activeMemberIds: ["lead-1", "sales-1"] }).taskCount, 0);
  const reminder = await svc.remindTask(lead, "task-1", {});
  assert.equal(reminder.status, "not_sent");
  assert.equal(reminder.reasonCode, "port_unbound");
});

test("আমদানি: ভুল সারি ত্রুটিসহ ফেরত, ঠিক সারি ওঠে, দ্বৈত ধরা পড়ে", () => {
  const svc = new CrmLightService();
  const result = svc.importContacts(dataAdmin, { rows: [
    contactBody(),
    contactBody({ id: "contact-2", nameEn: "No Source",
      nameBn: "উৎসহীন", sourceLabel: undefined,
      email: "two@example.com", phone: undefined }),
    contactBody({ id: "contact-3", nameEn: "Copy Cat",
      nameBn: "নকল নাম" }),
    contactBody({ id: "contact-4", nameEn: "Karim Mia",
      nameBn: "করিম মিয়া", email: "karim@example.com",
      phone: undefined }),
  ] });
  assert.equal(result.imported, 2);
  assert.equal(result.rejectedCount, 2);
  assert.equal(result.rejected[0].index, 1);
  assert.equal(result.rejected[0].code, "SOURCE_REQUIRED");
  assert.equal(result.rejected[1].code, "DUPLICATE_CONTACT");
  const again = svc.importContacts(dataAdmin,
    { rows: [contactBody()] });
  assert.equal(again.alreadyExists, 1);
  assert.equal(again.imported, 0);
});

test("রপ্তানি: কারণ ও অডিটসহ, শুধু সম্মত সক্রিয়, বাদ যাওয়ার গণনা", () => {
  const svc = seeded();
  svc.createContact(sales, contactBody({ id: "contact-2",
    nameEn: "No Consent", nameBn: "সম্মতিহীন",
    consentStatus: "unknown", email: undefined, phone: undefined }));
  svc.createContact(sales, contactBody({ id: "contact-3",
    nameEn: "Gone Person", nameBn: "চলে গেছেন",
    email: "gone@example.com", phone: undefined }));
  svc.withdrawContact(lead, "contact-3",
    { reason: "যোগাযোগ বন্ধ চেয়েছেন" });
  throws(() => svc.exportContacts(sales, { reason: "দরকার" }),
    "FORBIDDEN");
  throws(() => svc.exportContacts(dataAdmin, {}), "REASON_REQUIRED");
  const out = svc.exportContacts(dataAdmin,
    { reason: "মাসিক হিসাব মেলানো" });
  assert.equal(out.rowCount, 1);
  assert.equal(out.rows[0].emailMasked, "r***@example.com");
  assert.equal(out.excludedByConsent, 1);
  assert.equal(out.excludedWithdrawn, 1);
  assert.ok(!JSON.stringify(out).includes("rahim@example.com"));
  assert.equal(svc.listExports(lead).exports.length, 1);
  const audit = svc.auditTrail(staff);
  assert.ok(audit.rows.some((r) => r.action === "contact_export"));
});

test("পর্দা: একটিমাত্র বাংলা|EN বদল, সৎ খালি অবস্থা, পোর্ট সতর্কবার্তা", () => {
  const empty = crmLightScreen(
    new CrmLightService().screenData(observer), "bn");
  assert.equal(empty.state, "empty");
  assert.equal(empty.languageToggle.count, 1);
  assert.ok(empty.emptyLabel.length > 0);
  assert.ok(empty.notificationPortLabel.length > 0);
  assert.equal(empty.live, false);
  assert.equal(empty.auditChain, false);
  const svc = seeded();
  svc.createDeal(sales, { id: "deal-1", contactId: "contact-1",
    titleBn: "আলোচনা", titleEn: "Discussion" });
  const bn = crmLightScreen(svc.screenData(sales), "bn");
  const en = crmLightScreen(svc.screenData(sales), "en");
  assert.equal(bn.headline, "হালকা CRM");
  assert.equal(en.headline, "Light CRM");
  assert.equal(bn.contactCards[0].emailMasked, "r***@example.com");
  assert.equal(bn.byConsent.granted, 1);
  assert.equal(bn.byStage.new, 1);
  assert.ok(!JSON.stringify(bn).includes("rahim@example.com"));
});

test("পথ: তৈরি, ধাপ বদল, নোট, পর্দা ও ত্রুটির আকার", async () => {
  const svc = new CrmLightService();
  const handle = createCrmLightRoutes(svc);
  const created = await handle({ method: "POST",
    path: "/api/platform/crm-light/contacts", actor: sales,
    body: contactBody() });
  assert.equal(created.status, 201);
  const deal = await handle({ method: "POST",
    path: "/api/platform/crm-light/deals", actor: sales,
    body: { id: "deal-1", contactId: "contact-1",
      titleBn: "আলোচনা", titleEn: "Discussion" } });
  assert.equal(deal.status, 201);
  const patched = await handle({ method: "PATCH",
    path: "/api/platform/crm-light/deals/deal-1", actor: sales,
    body: { stage: "contacted" } });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.stage, "contacted");
  const note = await handle({ method: "POST",
    path: "/api/platform/crm-light/contacts/contact-1/notes",
    actor: sales, body: { id: "note-1", text: "আলাপ হয়েছে।" } });
  assert.equal(note.status, 201);
  const screen = await handle({ method: "GET",
    path: "/api/platform/crm-light/screen", actor: observer,
    query: { locale: "en" } });
  assert.equal(screen.body.screen.headline, "Light CRM");
  assert.equal(screen.body.screen.languageToggle.count, 1);
  const missing = await handle({ method: "GET",
    path: "/api/platform/crm-light/contacts/nope", actor: observer });
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error.code, "NOT_FOUND");
  assert.ok(missing.body.error.messages.bn.length > 0);
  assert.ok(missing.body.error.messages.en.length > 0);
});

test("মাইগ্রেশন: RLS, আড়াল করা কলাম, তারিখ/সময় ও কাঁচা ঠিকানা নেই", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_crm_light.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_crm_light.down.sql", import.meta.url),
    "utf8");
  assert.equal((sql.match(/ENABLE ROW LEVEL SECURITY/g) ?? [])
    .length, 8);
  assert.equal((sql.match(/FORCE ROW LEVEL SECURITY/g) ?? [])
    .length, 8);
  assert.ok(sql.includes("email_masked"));
  assert.ok(!/timestamptz|timestamp|created_at|updated_at/i
    .test(sql));
  assert.ok(!/^\s*email\s+text/m.test(sql));
  assert.ok(!/^\s*phone\s+text/m.test(sql));
  assert.equal((down.match(/DROP TABLE IF EXISTS/g) ?? []).length, 8);
});

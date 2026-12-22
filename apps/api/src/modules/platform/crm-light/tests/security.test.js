import test from "node:test";
import assert from "node:assert/strict";
import { CrmLightService } from "../service.js";
import { createCrmLightRoutes } from "../routes.js";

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
const staffNoGrant = { tenantId: "tenant-1", actorId: "staff-1",
  role: "super_admin" };
const otherTenant = { tenantId: "tenant-2", actorId: "lead-2",
  role: "team_lead" };

const contactBody = (over = {}) => ({
  id: "contact-1", nameBn: "রহিম উদ্দিন", nameEn: "Rahim Uddin",
  category: "lead", sourceLabel: "ওয়েবসাইটের ফর্ম",
  consentStatus: "granted", email: "rahim@example.com",
  phone: "+8801712345678", ...over,
});
const throws = (fn, code) => assert.throws(fn,
  (e) => e.code === code, code);

function seeded(svc = new CrmLightService()) {
  svc.createContact(sales, contactBody());
  svc.createDeal(sales, { id: "deal-1", contactId: "contact-1",
    titleBn: "আলোচনা", titleEn: "Discussion" });
  svc.createNote(sales, "contact-1", { id: "note-1",
    text: "দলের নোট।" });
  svc.createTask(lead, { id: "task-1", contactId: "contact-1",
    titleBn: "ফোন করা", titleEn: "Call", assigneeId: "sales-1" });
  return svc;
}

test("কর্মী grant ছাড়া denied, grant থাকলেও শুধু অডিট/পরিসংখ্যান/প্রত্যাহার", () => {
  const svc = seeded();
  throws(() => svc.auditTrail(staffNoGrant), "FORBIDDEN");
  throws(() => svc.stats(staffNoGrant), "FORBIDDEN");
  throws(() => svc.withdrawContact(staffNoGrant, "contact-1",
    { reason: "কারণ" }), "FORBIDDEN");
  throws(() => svc.auditTrail({ ...sales, staffGrant: true }),
    "FORBIDDEN");
  assert.equal(svc.auditTrail(staff).auditChain, false);
  const stats = svc.stats(staff);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  throws(() => svc.getContact(staff, "contact-1"), "FORBIDDEN");
  throws(() => svc.createContact(staff, contactBody({
    id: "contact-9" })), "FORBIDDEN");
  throws(() => svc.exportContacts(staff, { reason: "কারণ" }),
    "FORBIDDEN");
  const withdrawn = svc.withdrawContact(staff, "contact-1",
    { reason: "অভিযোগ এসেছে" });
  assert.equal(withdrawn.status, "withdrawn");
});

test("অন্য ভাড়াটের রেকর্ড সব পথে NOT_FOUND, তালিকায় আসে না", async () => {
  const svc = seeded();
  throws(() => svc.getContact(otherTenant, "contact-1"),
    "NOT_FOUND");
  throws(() => svc.getDeal(otherTenant, "deal-1"), "NOT_FOUND");
  throws(() => svc.listNotes(otherTenant, "contact-1"),
    "NOT_FOUND");
  throws(() => svc.updateDeal(otherTenant, "deal-1",
    { stage: "contacted" }), "NOT_FOUND");
  throws(() => svc.updateTask(otherTenant, "task-1",
    { status: "done" }), "NOT_FOUND");
  throws(() => svc.deleteContact(otherTenant, "contact-1",
    { reason: "কারণ" }), "NOT_FOUND");
  await assert.rejects(() => svc.sendMessage(otherTenant,
    "contact-1", { templateRef: "crm:x" }),
    (e) => e.code === "NOT_FOUND");
  assert.equal(svc.listContacts(otherTenant, {}).contactCount, 0);
  assert.equal(svc.listDeals(otherTenant, {}).dealCount, 0);
  assert.equal(svc.listTasks(otherTenant, {}).taskCount, 0);
});

test("পর্যবেক্ষক শুধু পড়ে; বিক্রয় সদস্য অন্যের আলোচনা/রপ্তানি পারে না", () => {
  const svc = seeded();
  throws(() => svc.createContact(observer, contactBody({
    id: "contact-2" })), "FORBIDDEN");
  throws(() => svc.createDeal(observer, { id: "deal-2",
    contactId: "contact-1", titleBn: "আলোচনা",
    titleEn: "Discussion" }), "FORBIDDEN");
  throws(() => svc.createNote(observer, "contact-1",
    { id: "note-2", text: "নোট।" }), "FORBIDDEN");
  throws(() => svc.updateDeal(sales2, "deal-1",
    { stage: "contacted" }), "FORBIDDEN");
  throws(() => svc.exportContacts(sales, { reason: "কারণ" }),
    "FORBIDDEN");
  throws(() => svc.deleteContact(sales, "contact-1",
    { reason: "কারণ" }), "FORBIDDEN");
  throws(() => svc.updateDeal(dataAdmin, "deal-1",
    { stage: "contacted" }), "FORBIDDEN");
  throws(() => svc.createTask(sales, { id: "task-2",
    contactId: "contact-1", titleBn: "কাজ", titleEn: "Task",
    assigneeId: "sales-2" }), "FORBIDDEN");
  assert.equal(svc.getDeal(observer, "deal-1").stage, "new");
});

test("দেহে ভূমিকা, grant, অবস্থা, ছাপ বা বিক্রির সংখ্যা ঢোকানো যায় না", async () => {
  const svc = new CrmLightService();
  for (const field of ["role", "staffGrant", "tenantId", "status",
    "emailMasked", "fingerprint", "revenue", "amount",
    "createdBy", "auditChain"])
    throws(() => svc.createContact(sales,
      contactBody({ [field]: "x" })), "FORBIDDEN_FIELD");
  const handle = createCrmLightRoutes(seeded());
  const res = await handle({ method: "POST",
    path: "/api/platform/crm-light/contacts/contact-1/message",
    actor: observer, body: { templateRef: "crm:x",
      role: "team_lead" } });
  assert.equal(res.status, 403);
  const unknown = await handle({ method: "GET",
    path: "/api/platform/crm-light/contacts",
    actor: { tenantId: "tenant-1", actorId: "x-1",
      role: "root" } });
  assert.equal(unknown.status, 403);
});

test("ব্যক্তিগত ও গোপন তথ্য নাম, উৎস ও নোটে প্রত্যাখ্যাত", () => {
  const svc = seeded();
  throws(() => svc.createContact(sales, contactBody({
    id: "contact-2", nameEn: "mail me a@b.com",
    email: undefined, phone: undefined,
    consentStatus: "unknown" })), "PERSONAL_DATA");
  throws(() => svc.createNote(sales, "contact-1", { id: "note-2",
    text: "তার ফোন 01712345678 এখানে।" }), "PERSONAL_DATA");
  throws(() => svc.createNote(sales, "contact-1", { id: "note-2",
    text: "কার্ড 1234 5678 9012 3456 লিখে রাখলাম।" }),
    "PERSONAL_DATA");
  throws(() => svc.createNote(sales, "contact-1", { id: "note-2",
    text: "password: secret123" }), "PERSONAL_DATA");
  throws(() => svc.createNote(sales, "contact-1", { id: "note-2",
    text: "<script>alert(1)</script>" }), "PLAIN_TEXT_ONLY");
  assert.equal(svc.listNotes(lead, "contact-1").noteCount, 1);
});

test("কিল-সুইচে নতুন কাজ বন্ধ, প্রত্যাহার ও মুছে ফেলা চলে", async () => {
  const svc = seeded();
  svc.killSwitch = { isEnabled: (name) => name !== "crm-light" };
  assert.equal(svc.isFrozen(), true);
  throws(() => svc.createContact(sales, contactBody({
    id: "contact-2", nameEn: "New Person", nameBn: "নতুন জন",
    email: "new@example.com", phone: undefined })),
    "MODULE_DISABLED");
  throws(() => svc.updateDeal(sales, "deal-1",
    { stage: "contacted" }), "MODULE_DISABLED");
  throws(() => svc.exportContacts(dataAdmin, { reason: "কারণ" }),
    "MODULE_DISABLED");
  await assert.rejects(() => svc.sendMessage(sales, "contact-1",
    { templateRef: "crm:x" }),
    (e) => e.code === "MODULE_DISABLED");
  const cancelled = svc.updateTask(sales, "task-1",
    { status: "cancelled" });
  assert.equal(cancelled.status, "cancelled");
  const consent = svc.withdrawConsent(dataAdmin, "contact-1", {});
  assert.equal(consent.consentStatus, "withdrawn");
  const deleted = svc.deleteContact(dataAdmin, "contact-1",
    { reason: "মুছে ফেলার অনুরোধ" });
  assert.equal(deleted.deleted, true);
});

test("মুছে ফেললে নোট ও কাজ থাকে না, আলোচনা বিচ্ছিন্ন, পরে NOT_FOUND", () => {
  const svc = seeded();
  const result = svc.deleteContact(lead, "contact-1",
    { reason: "মুছে ফেলার অনুরোধ এসেছে" });
  assert.equal(result.deletedNotes, 1);
  assert.equal(result.deletedTasks, 1);
  assert.equal(result.detachedDeals, 1);
  throws(() => svc.getContact(lead, "contact-1"), "NOT_FOUND");
  throws(() => svc.listNotes(lead, "contact-1"), "NOT_FOUND");
  assert.equal(svc.listTasks(lead, {}).taskCount, 0);
  const deal = svc.getDeal(lead, "deal-1");
  assert.equal(deal.contactId, null);
  assert.equal(deal.stageHistory.length, 1);
});

test("প্রত্যাহার করা যোগাযোগ পর্যবেক্ষক ও বিক্রয়ের কাছে NOT_FOUND", () => {
  const svc = seeded();
  svc.withdrawContact(lead, "contact-1",
    { reason: "যোগাযোগ বন্ধ চেয়েছেন" });
  throws(() => svc.getContact(observer, "contact-1"), "NOT_FOUND");
  throws(() => svc.getContact(sales, "contact-1"), "NOT_FOUND");
  assert.equal(svc.getContact(dataAdmin, "contact-1").status,
    "withdrawn");
  assert.equal(svc.listContacts(observer, {}).contactCount, 0);
  assert.equal(svc.listContacts(lead, {}).contactCount, 1);
});

test("অডিটে ব্যক্তিগত তথ্য নেই, পরিসংখ্যানে বিক্রির সংখ্যা বানানো নয়", async () => {
  const svc = seeded();
  await svc.sendMessage(sales, "contact-1",
    { templateRef: "crm:welcome" });
  svc.exportContacts(dataAdmin, { reason: "হিসাব মেলানো" });
  const audit = svc.auditTrail(staff);
  const raw = JSON.stringify(audit);
  assert.ok(!raw.includes("Rahim"));
  assert.ok(!raw.includes("example.com"));
  assert.ok(!raw.includes("দলের নোট"));
  assert.equal(audit.auditChain, false);
  const stats = svc.stats(staff);
  assert.equal(stats.contactsByConsent.granted, 1);
  assert.equal(stats.dealsByStage.new, 1);
  assert.equal(stats.messagesNotSent, 1);
  assert.equal(stats.messagesSent, 0);
  assert.equal(stats.exports, 1);
  assert.ok(!("salesTotal" in stats));
  assert.ok(!("dealValue" in stats));
});

test("বার্তা ও রপ্তানির সীমা: অপব্যবহার আটকায়", async () => {
  const svc = seeded(new CrmLightService({
    maxMessagesPerActor: 2, maxExportsPerActor: 1 }));
  await svc.sendMessage(sales, "contact-1",
    { templateRef: "crm:a" });
  await svc.sendMessage(sales, "contact-1",
    { templateRef: "crm:b" });
  await assert.rejects(() => svc.sendMessage(sales, "contact-1",
    { templateRef: "crm:c" }),
    (e) => e.code === "LIMIT_REACHED");
  svc.exportContacts(dataAdmin, { reason: "প্রথম রপ্তানি" });
  throws(() => svc.exportContacts(dataAdmin,
    { reason: "দ্বিতীয় রপ্তানি" }), "LIMIT_REACHED");
});

test("সংশোধন সংঘর্ষ ও ভুল ইনপুটে তথ্য অপরিবর্তিত", () => {
  const svc = seeded();
  throws(() => svc.updateContact(sales, "contact-1",
    { nameEn: "Changed Name", expectedRevision: 99 }),
    "REVISION_CONFLICT");
  assert.equal(svc.getContact(lead, "contact-1").nameEn,
    "Rahim Uddin");
  throws(() => svc.updateDeal(sales, "deal-1",
    { stage: "flying" }), "VALIDATION");
  assert.equal(svc.getDeal(lead, "deal-1").stage, "new");
  throws(() => svc.createTask(lead, { id: "task-2",
    contactId: "contact-1", titleBn: "কাজ", titleEn: "Task",
    dueLabel: "2026-12-25" }), "VALIDATION");
});

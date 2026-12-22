// ধাপ ৮২৬–৮৩০ গোপনীয়তা: মূল প্রবাহের পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PrivacyService } from "../service.js";
import { createPrivacyRoutes, PRIVACY_ROUTES } from "../routes.js";
import { privacyScreen } from "../screen.js";
import { errorMessages, ERROR_TEXT } from "../errors.js";

const member = (id = "m-1", tenantId = "school-1", extra = {}) => ({
  tenantId, actorId: id, role: "member",
  membership: { tenantId, actorId: id, role: "member",
    status: "active", ...extra } });
const child = (id = "c-1") => member(id, "school-1",
  { childAccount: true, ageBand: "13_17" });
const staff = (role, id, tenantId = "school-1") => ({
  tenantId, actorId: id, role,
  staffGrant: { bound: true, tenantId, actorId: id, role,
    scopes: ["privacy"] } });
const ops = staff("privacy_ops", "ops-1");
const ops2 = staff("privacy_ops", "ops-2");
const owner = staff("module_owner", "owner-1");
const admin = staff("super_admin", "admin-1");
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const acode = async (fn, expected) =>
  assert.rejects(fn, (e) => e.code === expected);

const marketing = (over = {}) => ({ key: "marketing_email",
  ownerModule: "mail", dataCategories: ["contact", "usage"],
  purposeBn: "নতুন কোর্সের খবর ইমেইলে পাঠানোর জন্য যোগাযোগের তথ্য।",
  purposeEn: "Contact details to email news about new courses.",
  basisDeclared: "consent", optional: true, childAllowed: false,
  retentionClass: "until_withdrawal", recipientKeys: [], ...over });
const accountPurpose = (over = {}) => ({ key: "account_core",
  ownerModule: "identity", dataCategories: ["account"],
  purposeBn: "হিসাব চালু রাখতে প্রয়োজনীয় মৌলিক তথ্য সংরক্ষণ।",
  purposeEn: "Basic data needed to keep the account working.",
  basisDeclared: "contract_declared", optional: false,
  childAllowed: true, retentionClass: "account_life",
  recipientKeys: [], ...over });
const noticeBody = (version, keys, over = {}) => ({ version,
  titleBn: "গোপনীয়তা বিজ্ঞপ্তি", titleEn: "Privacy notice",
  summaryBn: "কোন তথ্য কেন নেওয়া হয় তার সারসংক্ষেপ এখানে আছে।",
  summaryEn: "A summary of what data is taken and why.",
  sections: [{ headingBn: "উদ্দেশ্য", headingEn: "Purposes",
    bodyBn: "প্রতিটি উদ্দেশ্য আলাদাভাবে তালিকায় দেওয়া আছে।",
    bodyEn: "Each purpose is listed separately in the inventory." }],
  purposeKeys: keys, materialChange: false, ...over });
function seeded(opts = {}) {
  const svc = new PrivacyService(opts);
  svc.createPurpose(owner, marketing());
  svc.createPurpose(owner, accountPurpose());
  svc.activatePurpose(ops, "marketing_email");
  svc.activatePurpose(ops, "account_core");
  svc.createNotice(ops, noticeBody("1.0.0",
    ["marketing_email", "account_core"]));
  svc.publishNotice(ops2, "1.0.0");
  return svc;
}
const grantBody = (over = {}) => ({ purposeKey: "marketing_email",
  noticeVersion: "1.0.0", explicitConfirmation: true, locale: "bn",
  ...over });

test("সম্মতি ছাড়া সংগ্রহ নয়; স্পষ্ট সম্মতিতে অনুমতি, প্রত্যাহারে বন্ধ", () => {
  const svc = seeded();
  let d = svc.checkCollection(member(), { purposeKey: "marketing_email" });
  assert.equal(d.allowed, false); assert.equal(d.reason, "not_granted");
  code(() => svc.grantConsent(member(),
    grantBody({ explicitConfirmation: false })), "CONSENT_NOT_EXPLICIT");
  code(() => svc.grantConsent(member(),
    grantBody({ explicitConfirmation: undefined })),
    "CONSENT_NOT_EXPLICIT");
  const g = svc.grantConsent(member(), grantBody());
  assert.equal(g.state, "granted_current");
  assert.equal(g.legalAdvice, false);
  assert.equal(g.guardianConsentProven, false);
  d = svc.checkCollection(member(), { purposeKey: "marketing_email" });
  assert.equal(d.allowed, true); assert.equal(d.reason, "active_consent");
  const w = svc.withdrawConsent(member(),
    { purposeKey: "marketing_email" });
  assert.equal(w.state, "withdrawn");
  assert.equal(w.legalHoldMayRemain, true);
  d = svc.checkCollection(member(), { purposeKey: "marketing_email" });
  assert.equal(d.allowed, false); assert.equal(d.reason, "withdrawn");
  // আবার সম্মতি দেওয়া যায়, ইতিহাস যোগ-মাত্র থাকে।
  svc.grantConsent(member(), grantBody());
  assert.equal(svc.myConsents(member()).items[0].records, 3);
});

test("শিশু ঐচ্ছিক সম্মতি দিতে পারে না, প্রত্যাহার পারে; পর্দায় বোতাম নেই", () => {
  const svc = seeded();
  code(() => svc.grantConsent(child(), grantBody()),
    "CHILD_CONSENT_BLOCKED");
  const w = svc.withdrawConsent(child(),
    { purposeKey: "marketing_email" });
  assert.equal(w.state, "withdrawn");
  const d = svc.checkCollection(child(),
    { purposeKey: "marketing_email" });
  assert.equal(d.allowed, false);
  const screen = privacyScreen(svc.screenData(child()), "bn");
  assert.equal(screen.childAccount, true);
  assert.ok(screen.childLabel);
  assert.ok(screen.purposeCards.every((c) => c.canGrant === false));
  assert.equal(screen.languageToggle.count, 1);
});

test("শিশু-নিষিদ্ধ শ্রেণি তালিকাতেই আটকায়; বিজ্ঞাপন বাধ্যতামূলক ঐচ্ছিক", () => {
  const svc = new PrivacyService();
  for (const cat of ["location", "biometric", "health", "behavioural",
    "advertising_profile", "contacts_list"]) {
    code(() => svc.createPurpose(owner, accountPurpose({
      key: `p_${cat}`, dataCategories: [cat] })),
      "CHILD_CATEGORY_BLOCKED");
  }
  // বিজ্ঞাপন উদ্দেশ্য বাধ্যতামূলক বা সম্মতি-ছাড়া হতে পারে না।
  code(() => svc.createPurpose(owner, marketing({
    key: "ads", dataCategories: ["advertising_profile"],
    basisDeclared: "legitimate_interest_declared", optional: false,
    retentionClass: "account_life" })), "VALIDATION");
  code(() => svc.createPurpose(owner, marketing({
    key: "ads2", optional: false })), "VALIDATION");
  const ok = svc.createPurpose(owner, marketing({
    key: "ads3", dataCategories: ["advertising_profile"] }));
  assert.equal(ok.dataSale, false);
  assert.equal(ok.legalBasisProven, false);
});

test("ঘোষিত অন্য ভিত্তিতে সিদ্ধান্ত unknown — অনুমোদন নয়", () => {
  const svc = seeded();
  const d = svc.checkCollection(member(), { purposeKey: "account_core" });
  assert.equal(d.decision, "unknown");
  assert.equal(d.allowed, false);
  assert.equal(d.legalBasisProven, false);
  code(() => svc.grantConsent(member(),
    grantBody({ purposeKey: "account_core" })), "NOT_CONSENT_BASIS");
});

test("বিজ্ঞপ্তি আবরণ-গেট: সক্রিয় উদ্দেশ্য বাদ গেলে প্রকাশ নয়", () => {
  const svc = new PrivacyService();
  svc.createPurpose(owner, marketing());
  svc.createPurpose(owner, accountPurpose());
  svc.activatePurpose(ops, "marketing_email");
  svc.activatePurpose(ops, "account_core");
  svc.createNotice(ops, noticeBody("1.0.0", ["marketing_email"]));
  code(() => svc.publishNotice(ops2, "1.0.0"), "GATE_FAILED");
  svc.patchNotice(ops, "1.0.0",
    { purposeKeys: ["marketing_email", "account_core"] });
  const pub = svc.publishNotice(ops2, "1.0.0");
  assert.equal(pub.status, "published");
  assert.equal(pub.gate.coverage.activePurposes, 2);
  assert.equal(pub.legalAdvice, false);
  assert.match(pub.disclaimer.bn, /আইনি পরামর্শ নয়/);
});

test("এক ভাষা অসম্পূর্ণ বা বানানো আইনি দাবিতে প্রকাশ নয়", () => {
  const svc = new PrivacyService();
  svc.createPurpose(owner, marketing());
  svc.activatePurpose(ops, "marketing_email");
  svc.createNotice(ops, noticeBody("1.0.0", ["marketing_email"],
    { summaryEn: "" }));
  code(() => svc.publishNotice(ops2, "1.0.0"), "GATE_FAILED");
  svc.patchNotice(ops, "1.0.0", {
    summaryEn: "This service is fully legally compliant always." });
  code(() => svc.publishNotice(ops2, "1.0.0"), "GATE_FAILED");
  code(() => svc.createNotice(ops, noticeBody("2.0.0",
    ["marketing_email"], { summaryBn: "<script>x</script> লেখা" })),
    "PLAIN_TEXT_ONLY");
});

test("গুরুত্বপূর্ণ নতুন সংস্করণে আবার সম্মতি; অগুরুত্বপূর্ণে নয়", () => {
  const svc = seeded();
  svc.grantConsent(member(), grantBody());
  svc.createNotice(ops, noticeBody("1.1.0",
    ["marketing_email", "account_core"]));
  svc.publishNotice(ops2, "1.1.0");
  assert.equal(svc.checkCollection(member(),
    { purposeKey: "marketing_email" }).allowed, true);
  svc.createNotice(ops, noticeBody("2.0.0",
    ["marketing_email", "account_core"], { materialChange: true }));
  svc.publishNotice(ops2, "2.0.0");
  const d = svc.checkCollection(member(),
    { purposeKey: "marketing_email" });
  assert.equal(d.allowed, false);
  assert.equal(d.reason, "reconsent_required");
  code(() => svc.grantConsent(member(), grantBody()), "STALE_NOTICE");
  svc.grantConsent(member(), grantBody({ noticeVersion: "2.0.0" }));
  assert.equal(svc.checkCollection(member(),
    { purposeKey: "marketing_email" }).allowed, true);
});

test("প্রকাশিত বিজ্ঞপ্তি না থাকলে সম্মতি নয়; প্রত্যাহারে আগের রূপে ফেরা", () => {
  const svc = new PrivacyService();
  svc.createPurpose(owner, marketing());
  svc.activatePurpose(ops, "marketing_email");
  code(() => svc.getNotice(member()), "NO_PUBLISHED_NOTICE");
  code(() => svc.grantConsent(member(), grantBody()),
    "NO_PUBLISHED_NOTICE");
  svc.createNotice(ops, noticeBody("1.0.0", ["marketing_email"]));
  svc.publishNotice(ops2, "1.0.0");
  svc.createNotice(ops, noticeBody("1.1.0", ["marketing_email"]));
  svc.publishNotice(ops2, "1.1.0");
  svc.withdrawNotice(ops, "1.1.0", { reason: "ভুল তথ্য ছিল।" });
  assert.equal(svc.getNotice(member()).version, "1.0.0");
  svc.withdrawNotice(ops, "1.0.0", { reason: "সব প্রত্যাহার।" });
  code(() => svc.getNotice(member()), "NO_PUBLISHED_NOTICE");
  const screen = privacyScreen(svc.screenData(member()), "en");
  assert.equal(screen.state, "empty");
  assert.ok(screen.emptyLabel);
});

test("নতুন সক্রিয় উদ্দেশ্য বিজ্ঞপ্তিতে না থাকলে সম্মতি/সংগ্রহ আটকায়", () => {
  const svc = seeded();
  svc.createPurpose(owner, marketing({ key: "product_tips" }));
  svc.activatePurpose(ops, "product_tips");
  code(() => svc.grantConsent(member(),
    grantBody({ purposeKey: "product_tips" })), "GATE_FAILED");
  const d = svc.checkCollection(member(), { purposeKey: "product_tips" });
  assert.equal(d.allowed, false);
});

test("অনুরোধ: পরিচয় পোর্ট ছাড়া unknown, পূরণ নয়, সময়-প্রতিশ্রুতি নেই", async () => {
  const svc = seeded();
  const r = svc.createRequest(member(), { type: "export",
    purposeKeys: ["account_core"] });
  assert.equal(r.status, "identity_unverified");
  assert.equal(r.identityVerification, "unknown");
  assert.equal(r.timePromise, false);
  await acode(() => svc.fulfilRequest(ops, r.id), "IDENTITY_UNVERIFIED");
  const v = await svc.verifyIdentity(ops, r.id);
  assert.equal(v.identityCheck, "unknown");
  assert.equal(v.status, "identity_unverified");
  assert.equal(svc.stats(ops).portsBound.identity, false);
});

test("পরিচয় ও পূরণ পোর্ট থাকলে প্রবাহ; মোছায় রয়ে গেলে আংশিক", async () => {
  const svc = seeded({
    identityPort: async () => ({ verified: true }),
    fulfilmentPort: async ({ type }) => type === "erasure"
      ? { completed: true, retainedCategories: ["payment_record"] }
      : { completed: true } });
  const r = svc.createRequest(member(), { type: "erasure" });
  await svc.verifyIdentity(ops, r.id);
  const f = await svc.fulfilRequest(ops, r.id);
  assert.equal(f.status, "partially_fulfilled");
  assert.equal(f.fulfilment.status, "partial");
  assert.deepEqual(f.fulfilment.retainedCategories, ["payment_record"]);
  assert.equal(f.fulfilment.independentlyProven, false);
  assert.equal(f.notification.status, "not_sent");
  assert.equal(f.notification.reason, "no_consent");
  const r2 = svc.createRequest(member(), { type: "access" });
  await svc.verifyIdentity(ops, r2.id);
  const f2 = await svc.fulfilRequest(ops, r2.id);
  assert.equal(f2.status, "fulfilled");
  assert.equal(f2.fulfilment.status, "completed_by_port");
});

test("পূরণ পোর্ট ব্যর্থ হলে unknown — সম্পন্ন দাবি নয়", async () => {
  const svc = seeded({
    identityPort: async () => ({ verified: true }),
    fulfilmentPort: async () => { throw new Error("down"); } });
  const r = svc.createRequest(member(), { type: "export" });
  await svc.verifyIdentity(ops, r.id);
  const f = await svc.fulfilRequest(ops, r.id);
  assert.equal(f.status, "identity_verified");
  assert.equal(f.fulfilment.status, "unknown");
});

test("দ্বৈত অনুরোধে দ্বৈত সারি নয়; idempotency সংঘর্ষ ধরা পড়ে", () => {
  const svc = seeded();
  const a = svc.createRequest(member(), { type: "access",
    idempotencyKey: "k-1" });
  const b = svc.createRequest(member(), { type: "access",
    idempotencyKey: "k-1" });
  assert.equal(a.id, b.id); assert.equal(b.idempotentReplay, true);
  code(() => svc.createRequest(member(), { type: "export",
    idempotencyKey: "k-1" }), "IDEMPOTENCY_CONFLICT");
  const c = svc.createRequest(member(), { type: "access" });
  assert.equal(c.id, a.id); assert.equal(c.duplicate, true);
  assert.equal(svc.myRequests(member()).total, 1);
});

test("kill-switch বন্ধ থাকলেও প্রত্যাহার চলে, নতুন লেখা আটকায়", () => {
  const svc = seeded();
  svc.grantConsent(member(), grantBody());
  const r = svc.createRequest(member(), { type: "restriction" });
  svc.writesEnabled = false;
  code(() => svc.createRequest(member(), { type: "access" }),
    "MODULE_DISABLED");
  code(() => svc.grantConsent(member("m-2"), grantBody()),
    "MODULE_DISABLED");
  assert.equal(svc.withdrawConsent(member(),
    { purposeKey: "marketing_email" }).state, "withdrawn");
  assert.equal(svc.withdrawRequest(member(), r.id).status, "withdrawn");
  assert.equal(svc.retirePurpose(ops, "marketing_email",
    { reason: "বন্ধ করা হলো।" }).status, "retired");
  assert.equal(svc.withdrawNotice(ops, "1.0.0",
    { reason: "প্রত্যাহার।" }).status, "withdrawn");
});

test("পর্দা: মোবাইল-প্রথম, একটিমাত্র বাংলা|EN, দুই ভাষায় লেবেল", () => {
  const svc = seeded();
  svc.grantConsent(member(), grantBody());
  for (const loc of ["bn", "en"]) {
    const s = privacyScreen(svc.screenData(member()), loc);
    assert.equal(s.layout, "mobile_first_cards");
    assert.equal(s.minTouchTargetPx, 44);
    assert.equal(s.languageToggle.count, 1);
    assert.equal(s.languageToggle.selected, loc);
    assert.equal(s.legalAdvice, false);
    assert.equal(s.live, false);
    assert.ok(s.noTimePromiseLabel);
    const card = s.purposeCards
      .find((c) => c.key === "marketing_email");
    assert.equal(card.consentState, "granted_current");
    assert.equal(card.canWithdraw, true);
    assert.equal(card.dataSale, false);
  }
});

test("পথ-কারখানা: ২৯ পথ, ভুল পথে দ্বিভাষিক ত্রুটি", async () => {
  assert.equal(PRIVACY_ROUTES.length, 29);
  const svc = seeded();
  const handle = createPrivacyRoutes(svc);
  const ok = await handle({ method: "GET",
    path: "/api/platform/privacy/notice", actor: member() });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.version, "1.0.0");
  const grant = await handle({ method: "POST",
    path: "/api/platform/privacy/consents/grant",
    actor: member(), body: grantBody() });
  assert.equal(grant.body.state, "granted_current");
  const bad = await handle({ method: "GET",
    path: "/api/platform/privacy/nope", actor: member() });
  assert.equal(bad.status, 405);
  assert.ok(bad.body.error.messages.bn);
  assert.ok(bad.body.error.messages.en);
  const outside = await handle({ method: "GET",
    path: "/api/other", actor: member() });
  assert.equal(outside.status, 404);
});

test("সব ত্রুটির বাংলা ও ইংরেজি বার্তা আছে", () => {
  for (const [codeName, text] of Object.entries(ERROR_TEXT)) {
    assert.ok(text.bn.length > 3, codeName);
    assert.ok(text.en.length > 3, codeName);
    assert.deepEqual(errorMessages(codeName), text);
  }
});

test("মাইগ্রেশন: RLS ENABLE+FORCE, তারিখ/সময় কলাম নয়, down আছে", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_privacy.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_privacy.down.sql", import.meta.url), "utf8");
  for (const t of ["privacy_inventory", "privacy_notices",
    "privacy_consents", "privacy_requests", "privacy_audit"]) {
    assert.match(sql, new RegExp(
      `ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`));
    assert.match(sql, new RegExp(
      `ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`));
    assert.match(down, new RegExp(`DROP TABLE IF EXISTS ${t}`));
  }
  assert.doesNotMatch(sql,
    /\b(timestamp|timestamptz|datetime|date|time)\b\s+(not|null|default|primary)/i);
  assert.match(sql, /NOT child_account OR decision = 'withdrawn'/);
  assert.match(sql, /CHECK \(NOT data_sale\)/);
});

test("পরিসংখ্যান সৎ: আবরণ, গণনা, গ্রাহক/আয়/পাইলট ০", () => {
  const svc = seeded();
  svc.grantConsent(member(), grantBody());
  svc.createRequest(member(), { type: "access" });
  const s = svc.stats(ops);
  assert.equal(s.purposes.active, 2);
  assert.equal(s.notice.coverage.coveredPurposes, 2);
  assert.equal(s.consents.granted, 1);
  assert.equal(s.requests.byStatus.identity_unverified, 1);
  assert.equal(s.auditChain, false);
  assert.equal(s.customers, 0); assert.equal(s.revenue, 0);
  assert.equal(s.pilot, 0);
  code(() => svc.stats(member()), "FORBIDDEN");
});

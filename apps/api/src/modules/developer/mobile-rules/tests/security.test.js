// ধাপ ৭১৫ মোবাইল নিয়ম নিরাপত্তা পরীক্ষা: আক্রমণকারীর চোখে। নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  MobileRulesService, DEFAULT_RULES, createMobileRulesRoutes,
} from "../index.js";

const dev = { tenantId: "t1", actorId: "dev1", role: "developer" };
const member = { tenantId: "t1", actorId: "mem1", role: "member" };
const reviewer = { tenantId: "t1", actorId: "rev1", role: "reviewer" };
const admin = { tenantId: "t1", actorId: "adm1", role: "super_admin" };
const otherTenant = { tenantId: "t2", actorId: "dev9", role: "developer" };
const otherAdmin = { tenantId: "t2", actorId: "adm9", role: "super_admin" };
const profile = () => ({
  slug: "shop-mobile", nameBn: "দোকানের নিয়ম", nameEn: "Shop rules",
  rules: structuredClone(DEFAULT_RULES),
});
const hash = createHash("sha256").update("x").digest("hex");
const draft = () => ({
  screenSlug: "checkout", fieldNames: ["name"], payloadHash: hash,
  sizeBytes: 100, encryptedAtRest: true,
});
const goodScreen = () => ({
  screenSlug: "home", viewportWidthPx: 360, horizontalScroll: false,
  formFieldCount: 2, itemCount: 5,
  keyboardSafeSubmit: true, longTextWrap: true,
  elements: [{ id: "go_btn", kind: "button", primary: true, widthPx: 300, heightPx: 52, gapPx: 12, labelBn: "যান", labelEn: "Go" }],
  assets: { jsKb: 100, cssKb: 30, imageKb: 100, totalKb: 400, requests: 10, lcpMs: 1500, clsMilli: 10 },
});
function published(svc = new MobileRulesService()) {
  svc.createProfile(dev, profile());
  svc.submitProfile(dev, "shop-mobile");
  svc.reviewProfile(reviewer, "shop-mobile", { decision: "approved" });
  svc.publishProfile(dev, "shop-mobile");
  return svc;
}

test("অন্য ভাড়াটের প্রোফাইল, খসড়া ও অডিট দেখা যায় না, অস্তিত্বও ফাঁস নয়", () => {
  const svc = published();
  assert.throws(() => svc.getProfile(otherTenant, "shop-mobile"), (e) => e.code === "NOT_FOUND");
  assert.equal(svc.listProfiles(otherTenant).total, 0);
  const d = svc.saveDraft(member, draft());
  assert.throws(() => svc.discardDraft({ ...member, tenantId: "t2" }, d.id), (e) => e.code === "NOT_FOUND");
  assert.equal(svc.auditTrail(otherAdmin).total, 0);
  assert.throws(() => svc.checkAgainstProfile(otherTenant, "shop-mobile", goodScreen()),
    (e) => e.code === "NOT_FOUND");
});

test("দেহে ভাড়াটে, ভূমিকা, অবস্থা বা ডিভাইস-যাচাইয়ের দাবি ঢোকালে প্রত্যাখ্যান", () => {
  const svc = new MobileRulesService();
  for (const field of ["tenantId", "actorId", "role", "state", "status", "approved",
    "compliant", "deviceVerified", "verified", "synced", "isAdmin", "script", "html"]) {
    assert.throws(() => svc.createProfile(dev, { ...profile(), [field]: true }),
      (e) => e.code === "FORBIDDEN_FIELD", field);
  }
  assert.throws(() => svc.checkAgainstDefault(member, { ...goodScreen(), deviceVerified: true }),
    (e) => e.code === "FORBIDDEN_FIELD");
  assert.throws(() => svc.saveDraft(member, { ...draft(), values: { name: "x" } }),
    (e) => e.code === "FORBIDDEN_FIELD");
});

test("সদস্য প্রোফাইল বানাতে বা পর্যালোচনা করতে পারে না, পর্যালোচক প্রকাশ পারে না", () => {
  const svc = new MobileRulesService();
  assert.throws(() => svc.createProfile(member, profile()), (e) => e.code === "FORBIDDEN");
  svc.createProfile(dev, profile());
  svc.submitProfile(dev, "shop-mobile");
  assert.throws(() => svc.reviewProfile(member, "shop-mobile", { decision: "approved" }),
    (e) => e.code === "FORBIDDEN");
  svc.reviewProfile(reviewer, "shop-mobile", { decision: "approved" });
  assert.throws(() => svc.publishProfile(reviewer, "shop-mobile"), (e) => e.code === "FORBIDDEN");
  assert.throws(() => svc.auditTrail(member), (e) => e.code === "FORBIDDEN");
  assert.throws(() => svc.stats(dev), (e) => e.code === "FORBIDDEN");
});

test("অজানা ভূমিকা ও ভাঙা অভিনেতা প্রত্যাখ্যান", () => {
  const svc = new MobileRulesService();
  assert.throws(() => svc.defaultRules({ tenantId: "t1", actorId: "x", role: "root" }),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => svc.defaultRules({}), (e) => e.code === "FORBIDDEN");
  assert.throws(() => svc.defaultRules(null), (e) => e.code === "FORBIDDEN");
});

test("লুকানো বোতামে অনুমতি এড়ানো নয়: অপ্রকাশিত প্রোফাইলে যাচাই সরাসরি ডাকেও বন্ধ", () => {
  const svc = new MobileRulesService();
  svc.createProfile(dev, profile());
  assert.throws(() => svc.checkAgainstProfile(member, "shop-mobile", goodScreen()),
    (e) => e.code === "NOT_FOUND" || e.code === "NOT_PUBLISHED");
  svc.submitProfile(dev, "shop-mobile");
  svc.reviewProfile(reviewer, "shop-mobile", { decision: "approved" });
  assert.throws(() => svc.checkAgainstProfile(dev, "shop-mobile", goodScreen()),
    (e) => e.code === "NOT_PUBLISHED");
});

test("সংবেদনশীল খসড়া কোনো পথেই নয়: ক্ষেত্রের নাম, মান, বড় আকার", () => {
  const svc = new MobileRulesService();
  for (const f of ["password", "otp", "card_number", "nid", "token"])
    assert.throws(() => svc.saveDraft(member, { ...draft(), fieldNames: [f] }),
      (e) => e.code === "SENSITIVE_DRAFT", f);
  assert.throws(() => svc.saveDraft(member, { ...draft(), payloadHash: "not-a-hash" }),
    (e) => e.code === "VALIDATION");
  assert.equal(svc.listDrafts(member).total, 0);
});

test("অন্যের খসড়া মেলানো, ফেলা বা দেখা যায় না", async () => {
  const svc = new MobileRulesService({
    syncPort: async (r) => ({ synced: true, payloadHash: r.payloadHash, receipt: "r1" }),
  });
  const d = svc.saveDraft(member, draft());
  const other = { tenantId: "t1", actorId: "mem2", role: "member" };
  await assert.rejects(() => svc.syncDraft(other, d.id), (e) => e.code === "NOT_FOUND");
  assert.throws(() => svc.discardDraft(other, d.id), (e) => e.code === "NOT_FOUND");
  assert.equal(svc.listDrafts(other).total, 0);
});

test("দ্বৈত জমা: একই চাবিতে একই তথ্য একই ফল, ভিন্ন তথ্যে সংঘর্ষ", () => {
  const svc = new MobileRulesService();
  const body = { ...profile(), idempotencyKey: "k1" };
  const first = svc.createProfile(dev, body);
  assert.deepEqual(svc.createProfile(dev, body), first);
  assert.throws(() => svc.createProfile(dev, { ...body, nameEn: "Other" }),
    (e) => e.code === "IDEMPOTENCY_CONFLICT");
  assert.throws(() => svc.createProfile(dev, profile()), (e) => e.code === "DUPLICATE_PROFILE");
});

test("লেখা বন্ধ বা কিল-সুইচ বন্ধে নিরাপত্তার পথ চলে, নতুন লেখা নয়", () => {
  for (const svc of [new MobileRulesService({ writesEnabled: false }),
    new MobileRulesService({ killSwitch: { isEnabled: () => false } })]) {
    assert.throws(() => svc.createProfile(dev, profile()), (e) => e.code === "MODULE_DISABLED");
    assert.throws(() => svc.saveDraft(member, draft()), (e) => e.code === "MODULE_DISABLED");
    assert.equal(svc.purgeDrafts(member).purged, 0);
    // যাচাই পড়া-মাত্র গণনা: বন্ধ অবস্থাতেও সৎ ফল, ডিভাইস-দাবি ছাড়া।
    assert.equal(svc.checkAgainstDefault(member, goodScreen()).deviceVerified, false);
  }
  const svc = published();
  const frozen = new MobileRulesService({ writesEnabled: false });
  frozen.profiles = svc.profiles; frozen.audit = svc.audit;
  assert.equal(frozen.archiveProfile(dev, "shop-mobile", { reason: "নিরাপত্তা" }).state, "archived");
});

test("অডিটে খসড়ার ছাপ বা সংবেদনশীল তথ্য থাকে না", () => {
  const svc = published();
  svc.saveDraft(member, draft());
  const audit = JSON.stringify(svc.auditTrail(admin));
  assert.ok(!audit.includes(hash));
  assert.equal(svc.auditTrail(admin).auditChain, false);
});

test("পথ-স্তরে ভূমিকা-দাবি ও ভাঙা পরিচয় প্রত্যাখ্যান", async () => {
  const svc = new MobileRulesService();
  const handle = createMobileRulesRoutes(svc);
  let r = await handle({
    method: "POST", path: "/api/developer/mobile-rules/profiles",
    actor: dev, body: { ...profile(), role: "super_admin" },
  });
  assert.equal(r.status, 400);
  assert.equal(r.body.error.code, "FORBIDDEN_FIELD");
  r = await handle({
    method: "GET", path: "/api/developer/mobile-rules/profiles/%E0%A4%A",
    actor: dev,
  });
  assert.equal(r.status, 404);
  r = await handle({
    method: "POST", path: "/api/developer/mobile-rules/drafts/x/sync",
    actor: member, body: {},
  });
  assert.equal(r.status, 404);
});

// ধাপ ৭১১–৭১৫ মোবাইল নিয়ম: মূল প্রবাহের পরীক্ষা। নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import {
  MobileRulesService, DEFAULT_RULES, MOBILE_RULES_ROUTES,
  createMobileRulesRoutes, validateRules, checkCompliance,
  mobileRulesScreen, complianceScreen,
} from "../index.js";

const dev = { tenantId: "t1", actorId: "dev1", role: "developer" };
const dev2 = { tenantId: "t1", actorId: "dev2", role: "developer" };
const member = { tenantId: "t1", actorId: "mem1", role: "member" };
const reviewer = { tenantId: "t1", actorId: "rev1", role: "reviewer" };
const admin = { tenantId: "t1", actorId: "adm1", role: "super_admin" };
const rules = () => structuredClone(DEFAULT_RULES);
const profile = (over = {}) => ({
  slug: "shop-mobile", nameBn: "দোকানের মোবাইল নিয়ম", nameEn: "Shop mobile rules",
  rules: rules(), ...over,
});
const goodScreen = (over = {}) => ({
  screenSlug: "checkout", viewportWidthPx: 360, horizontalScroll: false,
  primaryActionCount: 1, formFieldCount: 5, keyboardSafeSubmit: true,
  longTextWrap: true, itemCount: 10, hasPagination: false,
  elements: [
    { id: "pay_btn", kind: "button", primary: true, widthPx: 320, heightPx: 52, gapPx: 12, labelBn: "টাকা দিন", labelEn: "Pay" },
    { id: "back_link", kind: "link", widthPx: 80, heightPx: 44, gapPx: 8, labelBn: "পেছনে", labelEn: "Back" },
    { id: "title", kind: "text", fontPx: 16, labelBn: "শিরোনাম", labelEn: "Title" },
    { id: "hero", kind: "image", spaceReserved: true, labelBn: "ছবি", labelEn: "Image" },
  ],
  assets: { jsKb: 180, cssKb: 40, imageKb: 200, totalKb: 600, requests: 25, lcpMs: 2000, clsMilli: 50 },
  ...over,
});
const hash = createHash("sha256").update("draft-body").digest("hex");
const draft = (over = {}) => ({
  screenSlug: "checkout", fieldNames: ["name", "address"],
  payloadHash: hash, sizeBytes: 2048, encryptedAtRest: true, ...over,
});
function published(svc = new MobileRulesService()) {
  svc.createProfile(dev, profile());
  svc.submitProfile(dev, "shop-mobile");
  svc.reviewProfile(reviewer, "shop-mobile", { decision: "approved" });
  svc.publishProfile(dev, "shop-mobile");
  return svc;
}

test("পূর্বনির্ধারিত নিয়ম মোবাইল-প্রথম: প্রথম ধাপ শূন্য থেকে, স্পর্শ-মেঝে ঠিক", () => {
  const svc = new MobileRulesService();
  const d = svc.defaultRules(member);
  assert.equal(d.rules.breakpoints[0].minWidthPx, 0);
  assert.equal(d.rules.breakpoints[0].tableMode, "cards");
  assert.equal(d.rules.touch.minTargetPx, 44);
  assert.equal(d.deviceVerified, false);
  assert.equal(validateRules(DEFAULT_RULES).ok, true);
});

test("নিয়মের মেঝে নামানো যায় না: স্পর্শ, ফাঁক, স্ক্রল, সংবেদনশীল খসড়া", () => {
  const bad = [
    (r) => { r.touch.minTargetPx = 40; },
    (r) => { r.touch.minGapPx = 4; },
    (r) => { r.layout.allowHorizontalScroll = true; },
    (r) => { r.offlineDraft.sensitiveFieldsAllowed = true; },
    (r) => { r.offlineDraft.encryptAtRestRequired = false; },
    (r) => { r.offlineDraft.clearOnSignOut = false; },
    (r) => { r.breakpoints[0].minWidthPx = 320; },
    (r) => { r.breakpoints[0].tableMode = "table"; },
    (r) => { r.performance.maxTotalTransferKb = 100; },
    (r) => { r.layout.keyboardSafeSubmit = false; },
  ];
  for (const mutate of bad) {
    const r = rules(); mutate(r);
    assert.equal(validateRules(r).ok, false);
  }
});

test("প্রোফাইল পর্যালোচনা-গেট পেরিয়ে প্রকাশিত হয়, প্রকাশিত বদলানো যায় না", () => {
  const svc = new MobileRulesService();
  assert.equal(svc.createProfile(dev, profile()).state, "draft");
  assert.throws(() => svc.publishProfile(dev, "shop-mobile"), /only approved/);
  svc.submitProfile(dev, "shop-mobile");
  assert.throws(() => svc.reviewProfile({ ...reviewer, actorId: "dev1" }, "shop-mobile", { decision: "approved" }),
    (e) => e.code === "SELF_REVIEW");
  assert.throws(() => svc.reviewProfile(reviewer, "shop-mobile", { decision: "rejected" }),
    (e) => e.code === "REASON_REQUIRED");
  svc.reviewProfile(reviewer, "shop-mobile", { decision: "approved" });
  assert.equal(svc.publishProfile(dev, "shop-mobile").state, "published");
  assert.throws(() => svc.updateProfile(dev, "shop-mobile", { nameEn: "New" }),
    (e) => e.code === "INVALID_STATE");
  assert.equal(svc.getProfile(member, "shop-mobile").state, "published");
});

test("প্রত্যাখ্যাত প্রোফাইল সংশোধন করে আবার জমা দেওয়া যায়", () => {
  const svc = new MobileRulesService();
  svc.createProfile(dev, profile());
  svc.submitProfile(dev, "shop-mobile");
  svc.reviewProfile(reviewer, "shop-mobile", { decision: "rejected", reason: "বাজেট খুব ঢিলা" });
  const fixed = svc.updateProfile(dev, "shop-mobile", { nameEn: "Shop mobile v2" });
  assert.equal(fixed.state, "draft");
  assert.equal(svc.submitProfile(dev, "shop-mobile").state, "submitted");
});

test("ভালো পর্দার ঘোষণা নিয়ম মানে, তবু ডিভাইস-যাচাইয়ের দাবি নেই", () => {
  const svc = new MobileRulesService();
  const r = svc.checkAgainstDefault(member, goodScreen());
  assert.equal(r.compliant, true);
  assert.equal(r.violationCount, 0);
  assert.equal(r.breakpoint, "small");
  assert.equal(r.deviceVerified, false);
  assert.equal(r.verificationLevel, "declarative_static_only");
  assert.match(r.disclaimer.bn, /ডিভাইসে/);
  assert.match(r.disclaimer.en, /real device/);
});

test("ছোট স্পর্শ-লক্ষ্য, কম ফাঁক ও অনুভূমিক স্ক্রল লঙ্ঘন হিসেবে ধরা পড়ে", () => {
  const d = goodScreen({ horizontalScroll: true });
  d.elements[1] = { ...d.elements[1], heightPx: 32, gapPx: 2 };
  const r = checkCompliance(DEFAULT_RULES, d);
  assert.equal(r.compliant, false);
  const codes = r.violations.map((v) => v.code);
  assert.ok(codes.includes("HORIZONTAL_SCROLL"));
  assert.ok(codes.includes("TOUCH_TARGET_TOO_SMALL"));
  assert.ok(codes.includes("TOUCH_GAP_TOO_SMALL"));
  for (const v of r.violations) { assert.ok(v.messages.bn); assert.ok(v.messages.en); }
});

test("মাপ না দিলে পাস নয়: অনুপস্থিত মাপ লঙ্ঘন", () => {
  const d = goodScreen();
  delete d.elements[0].heightPx;
  delete d.assets.jsKb;
  const r = checkCompliance(DEFAULT_RULES, d);
  assert.equal(r.compliant, false);
  assert.ok(r.violations.filter((v) => v.code === "MEASUREMENT_MISSING").length >= 2);
});

test("টেবিল কার্ড না হলে, লম্বা ফর্ম ধাপহীন হলে ও বাজেট ছাড়ালে লঙ্ঘন", () => {
  const d = goodScreen({ formFieldCount: 20, formStepped: false, itemCount: 200, hasPagination: false });
  d.elements.push({ id: "orders", kind: "table", renderedAs: "table", labelBn: "তালিকা", labelEn: "Orders" });
  d.assets = { ...d.assets, jsKb: 900, totalKb: 5000, requests: 120, lcpMs: 9000 };
  const codes = checkCompliance(DEFAULT_RULES, d).violations.map((v) => v.code);
  for (const c of ["TABLE_NOT_CARDS", "FORM_NOT_STEPPED", "PAGINATION_MISSING",
    "OVER_JS_BUDGET", "OVER_TRANSFER_BUDGET", "OVER_REQUEST_BUDGET", "OVER_LCP_BUDGET"])
    assert.ok(codes.includes(c), c);
});

test("বাংলা বা ইংরেজি লেবেল না থাকলে লঙ্ঘন, দুই ভাষাই বাধ্যতামূলক", () => {
  const d = goodScreen();
  delete d.elements[0].labelBn;
  delete d.elements[1].labelEn;
  const codes = checkCompliance(DEFAULT_RULES, d).violations.map((v) => v.code);
  assert.ok(codes.includes("MISSING_BN_LABEL"));
  assert.ok(codes.includes("MISSING_EN_LABEL"));
});

test("অপ্রকাশিত প্রোফাইলে যাচাই চলে না, প্রকাশিত প্রোফাইলে চলে", () => {
  const svc = new MobileRulesService();
  svc.createProfile(dev, profile());
  assert.throws(() => svc.checkAgainstProfile(dev, "shop-mobile", goodScreen()),
    (e) => e.code === "NOT_PUBLISHED");
  const svc2 = published();
  assert.equal(svc2.checkAgainstProfile(member, "shop-mobile", goodScreen()).compliant, true);
});

test("অফলাইন খসড়া মান ছাড়া সংরক্ষিত হয়, সংবেদনশীল ক্ষেত্র বাতিল", () => {
  const svc = new MobileRulesService();
  const d = svc.saveDraft(member, draft());
  assert.equal(d.state, "saved");
  assert.equal(d.containsSensitive, false);
  assert.equal(svc.listDrafts(member).total, 1);
  assert.throws(() => svc.saveDraft(member, draft({ screenSlug: "pay", fieldNames: ["card_number"] })),
    (e) => e.code === "SENSITIVE_DRAFT");
  assert.throws(() => svc.saveDraft(member, draft({ screenSlug: "pay", containsSensitive: true })),
    (e) => e.code === "SENSITIVE_DRAFT");
  assert.throws(() => svc.saveDraft(member, draft({ sizeBytes: 99999999 })),
    (e) => e.code === "DRAFT_TOO_LARGE");
  assert.throws(() => svc.saveDraft(member, draft({ encryptedAtRest: false })),
    (e) => e.code === "VALIDATION");
});

test("খসড়ার সংস্করণ-দ্বন্দ্ব ধরা পড়ে, পুরোনো সংস্করণে লেখা হয় না", () => {
  const svc = new MobileRulesService();
  const first = svc.saveDraft(member, draft());
  assert.throws(() => svc.saveDraft(member, draft({ expectedRevision: 99 })),
    (e) => e.code === "REVISION_CONFLICT");
  const second = svc.saveDraft(member, draft({ expectedRevision: first.revision }));
  assert.equal(second.revision, first.revision + 1);
});

test("মেলানোর পোর্ট না থাকলে সৎ ব্যর্থতা, খসড়া সংরক্ষিতই থাকে", async () => {
  const svc = new MobileRulesService();
  const d = svc.saveDraft(member, draft());
  await assert.rejects(() => svc.syncDraft(member, d.id), (e) => e.code === "SYNC_UNBOUND" && e.status === 503);
  assert.equal(svc.listDrafts(member).drafts[0].state, "saved");
});

test("পোর্ট ছাপ মিলিয়ে রসিদ দিলেই খসড়া মেলানো হয়", async () => {
  const svc = new MobileRulesService({
    syncPort: async (req) => ({ synced: true, payloadHash: req.payloadHash, receipt: "rcpt-1" }),
  });
  const d = svc.saveDraft(member, draft());
  const synced = await svc.syncDraft(member, d.id);
  assert.equal(synced.state, "synced");
  assert.equal(synced.syncReceipt, "rcpt-1");
  const bad = new MobileRulesService({
    syncPort: async () => ({ synced: true, payloadHash: "0".repeat(64), receipt: "rcpt-2" }),
  });
  const d2 = bad.saveDraft(member, draft());
  await assert.rejects(() => bad.syncDraft(member, d2.id), (e) => e.code === "SYNC_DENIED");
});

test("খসড়া ফেলা ও সাইন-আউটে সব মোছা লেখা বন্ধ থাকলেও চলে", () => {
  const svc = new MobileRulesService({ writesEnabled: false });
  assert.throws(() => svc.createProfile(dev, profile()), (e) => e.code === "MODULE_DISABLED");
  const open = new MobileRulesService();
  const d = open.saveDraft(member, draft());
  open.saveDraft(member, draft({ screenSlug: "profile" }));
  assert.equal(open.discardDraft(member, d.id).state, "discarded");
  assert.equal(open.purgeDrafts(member).purged, 2);
  assert.equal(open.listDrafts(member).total, 0);
});

test("ব্যক্তিগত পছন্দে compact হলেও স্পর্শ-লক্ষ্য মেঝের নিচে নামে না", () => {
  const svc = new MobileRulesService();
  const p = svc.setPreference(member, { density: "compact", navigation: "top" });
  assert.equal(p.minTouchTargetPx, 44);
  assert.equal(svc.getPreference(member).density, "compact");
  assert.equal(svc.getPreference(dev).density, "comfortable");
});

test("পর্দা: একটিমাত্র ভাষা-বদল, মোবাইল-প্রথম, সৎ খালি অবস্থা, ডিভাইস-নোট", () => {
  const empty = mobileRulesScreen({ profiles: [], total: 0 }, "bn");
  assert.equal(empty.state, "empty");
  assert.equal(empty.languageToggle.count, 1);
  assert.equal(empty.layout, "mobile_first_cards");
  assert.equal(empty.minTouchTargetPx, 44);
  assert.match(empty.deviceNote, /ডিভাইসে/);
  const svc = published();
  const screen = mobileRulesScreen(svc.listProfiles(member), "en");
  assert.equal(screen.cards[0].canCheck, true);
  assert.match(screen.cards[0].touchLabel, /44px/);
  const check = complianceScreen(svc.checkAgainstDefault(member, goodScreen()), "bn");
  assert.equal(check.deviceVerified, false);
  assert.equal(check.languageToggle.count, 1);
});

test("পথ-কারখানা পুরো প্রবাহ চালায়, ভুল পদ্ধতিতে ৪০৫ ও অজানা পথে ৪০৪", async () => {
  const svc = new MobileRulesService();
  const handle = createMobileRulesRoutes(svc);
  const as = (actor) => ({ actor });
  let r = await handle({ method: "POST", path: "/api/developer/mobile-rules/profiles", ...as(dev), body: profile() });
  assert.equal(r.status, 201);
  r = await handle({ method: "POST", path: "/api/developer/mobile-rules/profiles/shop-mobile/submit", ...as(dev) });
  assert.equal(r.body.state, "submitted");
  r = await handle({ method: "POST", path: "/api/developer/mobile-rules/profiles/shop-mobile/review", ...as(reviewer), body: { decision: "approved" } });
  assert.equal(r.body.state, "approved");
  r = await handle({ method: "POST", path: "/api/developer/mobile-rules/profiles/shop-mobile/publish", ...as(dev) });
  assert.equal(r.body.state, "published");
  r = await handle({ method: "POST", path: "/api/developer/mobile-rules/check", ...as(member), body: goodScreen() });
  assert.equal(r.body.compliant, true);
  assert.equal(r.body.screen.deviceVerified, false);
  r = await handle({ method: "DELETE", path: "/api/developer/mobile-rules/profiles", ...as(dev) });
  assert.equal(r.status, 405);
  r = await handle({ method: "GET", path: "/api/nope", ...as(dev) });
  assert.equal(r.status, 404);
  assert.ok(r.body.error.messages.bn && r.body.error.messages.en);
});

test("মাইগ্রেশন: সব টেবিলে বাধ্যতামূলক সারি-নিরাপত্তা, down আছে, ডিভাইস-দাবি বাধায় বন্ধ", () => {
  const sql = readFileSync(new URL("../migrations/0001_mobile_rules.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL("../migrations/0001_mobile_rules.down.sql", import.meta.url), "utf8");
  for (const t of ["mobile_rules_profiles", "mobile_rules_checks", "mobile_rules_drafts",
    "mobile_rules_preferences", "mobile_rules_audit"]) {
    assert.match(sql, new RegExp(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`));
    assert.match(down, new RegExp(`DROP TABLE IF EXISTS ${t}`));
  }
  assert.match(sql, /device_verified = false/);
  assert.match(sql, /contains_sensitive = false/);
  assert.match(sql, /NOT applied to any live database/);
  assert.doesNotMatch(sql, /draft_content|field_values/);
});

test("গণনা: পথ ২১টি, পরিসংখ্যানে গ্রাহক ০ আয় ০ পাইলট ০, ডিভাইস-যাচাই ০", () => {
  assert.equal(MOBILE_RULES_ROUTES.length, 21);
  const svc = published();
  svc.checkAgainstDefault(member, goodScreen());
  const s = svc.stats(admin);
  assert.equal(s.customers, 0); assert.equal(s.revenueMinor, 0); assert.equal(s.pilotSites, 0);
  assert.equal(s.deviceVerifiedChecks, 0);
  assert.equal(s.syncPortBound, false);
  assert.equal(s.auditChain, false);
});

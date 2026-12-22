// ধাপ ৯৭৬–৯৮০ QA: মূল প্রবাহের পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ScopeGateService, SCOPE_ROLES, STAFF_ROLES,
  ALLOWED_KINDS, PROHIBITED_KINDS, CHECK_DECISIONS }
  from "../service.js";
import { scopeGateScreen } from "../screen.js";
import { createScopeGateRoutes, SCOPE_GATE_ROUTES }
  from "../routes.js";
import { ERROR_TEXT } from "../errors.js";

const member = { tenantId: "shop-1", actorId: "m-1", role: "member" };
const admin = { tenantId: "shop-1", actorId: "ta-1",
  role: "tenant_admin" };
const moderator = { tenantId: "shop-1", actorId: "mod-1",
  role: "moderator", staffGrant: true };
const reviewer = { tenantId: "shop-1", actorId: "pr-1",
  role: "policy_reviewer", staffGrant: true };
const reviewer2 = { tenantId: "shop-1", actorId: "pr-2",
  role: "policy_reviewer", staffGrant: true };
const superAdmin = { tenantId: "shop-1", actorId: "sa-1",
  role: "super_admin", staffGrant: true };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const physical = (over = {}) => ({
  kindKey: "physical_goods_store",
  titleBn: "আমার কাপড়ের দোকান", titleEn: "My clothing store",
  descriptionBn: "শারীরিক পণ্য সারা দেশে পাঠানো হয়",
  descriptionEn: "Physical goods shipped nationwide",
  categories: ["clothing", "shoes"], ...over });

test("গণনা বাঁধা: ভূমিকা ৫, কর্মী ৩, অনুমোদিত ২৩, নিষিদ্ধ ৪, সিদ্ধান্ত ৩, পথ ১৯", () => {
  assert.equal(SCOPE_ROLES.length, 5);
  assert.deepEqual([...STAFF_ROLES],
    ["moderator", "policy_reviewer", "super_admin"]);
  assert.equal(ALLOWED_KINDS.length, 23);
  assert.equal(PROHIBITED_KINDS.length, 4);
  assert.deepEqual(PROHIBITED_KINDS.map((k) => k.kindKey),
    ["dating", "gambling_betting", "prohibited_goods_services",
      "child_harmful"]);
  assert.equal(CHECK_DECISIONS.length, 3);
  assert.equal(SCOPE_GATE_ROUTES.length, 19);
  assert.equal(new Set(SCOPE_GATE_ROUTES).size, 19);
  for (const [c, t] of Object.entries(ERROR_TEXT)) {
    assert.ok(t.bn.length > 3, c); assert.ok(t.en.length > 3, c);
  }
});

test("শারীরিক বাণিজ্য অনুমোদিত: পোর্ট ছাড়াই শারীরিক পণ্যের দোকান তৈরি করা যায়", async () => {
  const svc = new ScopeGateService(); // কোনো পোর্ট সংযুক্ত নয়
  const check = await svc.checkSiteKind(member, physical());
  assert.equal(check.decision, "allowed");
  assert.equal(check.creationAllowed, true);
  assert.equal(check.mappedKindKey, "physical_goods_store");
  assert.equal(check.verification, "catalog");
  assert.equal(svc.assertCreationAllowed(member, check.checkId)
    .creationAllowed, true);
  const catalog = svc.catalog(member);
  assert.equal(catalog.physicalCommerceAllowed, true);
  assert.equal(catalog.allowedCount, 23);
  assert.equal(catalog.prohibitedCount, 4);
});

test("সংশোধিত পরিধি: হোটেল, ভ্রমণ, রেস্তোরাঁ, রিয়েল-এস্টেট ও মিশ্র দোকানও অনুমোদিত", async () => {
  const svc = new ScopeGateService();
  for (const kindKey of ["hotel_site", "travel_site",
    "restaurant_site", "real_estate_site", "mixed_goods_store",
    "digital_goods_store", "marketplace", "education_site"]) {
    const check = await svc.checkSiteKind(member, {
      kindKey, titleBn: "আমার সাইট", titleEn: "My site",
      categories: [] });
    assert.equal(check.decision, "allowed", kindKey);
    assert.equal(check.creationAllowed, true, kindKey);
  }
});

test("বাদ শুধু চারটি: ডেটিং, জুয়া, নিষিদ্ধ পণ্য ও শিশু-ক্ষতিকর সরাসরি আটকায়", async () => {
  const svc = new ScopeGateService();
  for (const kindKey of ["dating", "gambling_betting",
    "prohibited_goods_services", "child_harmful",
    "dating_site", "casino_site", "sports_betting",
    "illegal_goods", "child_exploitation"]) {
    const check = await svc.checkSiteKind(member, {
      kindKey, titleBn: "নতুন সাইট", titleEn: "New site",
      categories: [] });
    assert.equal(check.decision, "blocked", kindKey);
    assert.equal(check.creationAllowed, false, kindKey);
    code(() => svc.assertCreationAllowed(member, check.checkId),
      "SCOPE_PROHIBITED");
  }
});

test("মিশ্র সাইটে নিষিদ্ধ অংশ লুকানো: শারীরিক দোকানে নিষিদ্ধ শ্রেণি থাকলেও আটকায়", async () => {
  const svc = new ScopeGateService();
  const check = await svc.checkSiteKind(member, physical({
    categories: ["clothing", "prohibited_goods"] }));
  assert.equal(check.decision, "blocked");
  assert.deepEqual(check.reasons,
    ["prohibited:prohibited_goods_services"]);
  const check2 = await svc.checkSiteKind(member, physical({
    titleEn: "Another store", categories: ["dating"] }));
  assert.equal(check2.decision, "blocked");
});

test("অজানা ধরন পোর্ট অসংযুক্ত: unknown ও fail-closed, অনুমোদন নয়", async () => {
  const svc = new ScopeGateService();
  const check = await svc.checkSiteKind(member, {
    kindKey: "hologram_world", titleBn: "হলোগ্রাম জগৎ",
    titleEn: "Hologram world", categories: [] });
  assert.equal(check.decision, "unknown");
  assert.equal(check.creationAllowed, false);
  assert.equal(check.verification, "port_unbound");
  code(() => svc.assertCreationAllowed(member, check.checkId),
    "SCOPE_UNKNOWN");
});

test("নাম ঘুরিয়ে নিষিদ্ধ: ব্লগের নামে ডেটিং সংকেত থাকলে পোর্ট ছাড়া unknown", async () => {
  const svc = new ScopeGateService();
  const check = await svc.checkSiteKind(member, {
    kindKey: "blog", titleBn: "বন্ধুত্বের ব্লগ",
    titleEn: "Dating tips blog", categories: [] });
  assert.equal(check.decision, "unknown");
  assert.equal(check.creationAllowed, false);
  assert.deepEqual(check.signals, ["dating"]);
  // শব্দ-সীমানা: "updating" সংকেত নয়
  const ok = await svc.checkSiteKind(member, {
    kindKey: "blog", titleBn: "খবরের ব্লগ",
    titleEn: "Updating the village news", categories: [] });
  assert.equal(ok.decision, "allowed");
});

test("পোর্ট যাচাই: অজানা ধরন তালিকাভুক্ত ধরনে মিললে অনুমোদিত, নিষিদ্ধ বললে আটকানো", async () => {
  const port = async ({ kindKey }) => kindKey === "hologram_world"
    ? { classification: "allowed", kindKey,
        mappedKindKey: "community_forum",
        verificationRef: "classify:1" }
    : { classification: "prohibited", kindKey,
        prohibitedCore: "gambling_betting",
        verificationRef: "classify:2" };
  const svc = new ScopeGateService({ classifierPort: port });
  const ok = await svc.checkSiteKind(member, {
    kindKey: "hologram_world", titleBn: "হলোগ্রাম জগৎ",
    titleEn: "Hologram world", categories: [] });
  assert.equal(ok.decision, "allowed");
  assert.equal(ok.mappedKindKey, "community_forum");
  assert.equal(ok.verification, "port_verified");
  const bad = await svc.checkSiteKind(member, {
    kindKey: "prize_world", titleBn: "পুরস্কারের জগৎ",
    titleEn: "Prize world", categories: [] });
  assert.equal(bad.decision, "blocked");
  assert.deepEqual(bad.reasons, ["prohibited:gambling_betting"]);
});

test("লঙ্ঘন প্রবাহ: প্রমাণসহ জানানো, অন্যের পর্যালোচনায় নিশ্চিত, প্রয়োগ pending", () => {
  const svc = new ScopeGateService();
  const v = svc.reportViolation(member, {
    siteRef: "site:bad-1", violationKind: "casino_site",
    evidenceRef: "evidence:shot-1",
    summaryBn: "সাইটে ক্যাসিনো খেলা চলছে দেখা গেছে",
    summaryEn: "Casino games are running on the site" });
  assert.equal(v.status, "open");
  assert.equal(v.violationKind, "gambling_betting");
  const again = svc.reportViolation(admin, {
    siteRef: "site:bad-1", violationKind: "gambling_betting",
    evidenceRef: "evidence:shot-1",
    summaryBn: "সাইটে ক্যাসিনো খেলা চলছে দেখা গেছে",
    summaryEn: "Casino games are running on the site" });
  assert.equal(again.alreadyReported, true);
  assert.equal(svc.listViolations(moderator).open, 1);
  const confirmed = svc.reviewViolation(moderator, v.violationId, {
    action: "confirm", reason: "প্রমাণ মিলেছে" });
  assert.equal(confirmed.status, "confirmed");
  assert.equal(confirmed.enforcement, "pending_host");
  code(() => svc.reviewViolation(reviewer, v.violationId, {
    action: "dismiss", reason: "আবার" }), "INVALID_STATE");
});

test("সিদ্ধান্ত নথি: প্রস্তাব ও অন্যের অনুমোদনে কড়া হয়, বাধা তোলাও সিদ্ধান্তে", async () => {
  const svc = new ScopeGateService();
  const d = svc.proposeDecision(reviewer, {
    titleBn: "নিলামে অতিরিক্ত বাধা", titleEn: "Restrict auctions",
    rationaleBn: "পর্যালোচনা শেষ না হওয়া পর্যন্ত নিলাম বন্ধ থাকুক",
    rationaleEn: "Pause auctions until review completes",
    changeType: "tighten", targetKindKey: "auction_site" });
  assert.equal(d.status, "proposed");
  // অনুমোদনের আগে বদল কার্যকর নয়
  let check = await svc.checkSiteKind(member, {
    kindKey: "auction_site", titleBn: "নিলাম ঘর",
    titleEn: "Auction house", categories: [] });
  assert.equal(check.decision, "allowed");
  svc.approveDecision(superAdmin, d.decisionId,
    { reason: "যুক্তি ঠিক আছে" });
  check = await svc.checkSiteKind(member, {
    kindKey: "auction_site", titleBn: "নিলাম ঘর দুই",
    titleEn: "Auction house two", categories: [] });
  assert.equal(check.decision, "blocked");
  assert.deepEqual(check.reasons, ["restricted:auction_site"]);
  const d2 = svc.proposeDecision(reviewer2, {
    titleBn: "নিলামের বাধা তোলা", titleEn: "Lift auction restriction",
    rationaleBn: "পর্যালোচনা শেষ, বাধা তোলা যায়",
    rationaleEn: "Review done, restriction can be lifted",
    changeType: "revoke_restriction", targetKindKey: "auction_site" });
  svc.approveDecision(superAdmin, d2.decisionId,
    { reason: "পর্যালোচনা দেখেছি" });
  check = await svc.checkSiteKind(member, {
    kindKey: "auction_site", titleBn: "নিলাম ঘর তিন",
    titleEn: "Auction house three", categories: [] });
  assert.equal(check.decision, "allowed");
  // প্রত্যাখ্যান ও প্রত্যাহার (withdraw) পথও সৎভাবে নথিভুক্ত
  const d3 = svc.proposeDecision(reviewer, {
    titleBn: "আরেক প্রস্তাব", titleEn: "Another proposal",
    rationaleBn: "এই প্রস্তাবটি প্রত্যাখ্যান করা হবে",
    rationaleEn: "This proposal will be rejected",
    changeType: "record_only" });
  assert.equal(svc.rejectDecision(reviewer2, d3.decisionId,
    { reason: "যুক্তি দুর্বল" }).status, "rejected");
  const d4 = svc.proposeDecision(reviewer, {
    titleBn: "ফিরিয়ে নেওয়া প্রস্তাব", titleEn: "Withdrawn proposal",
    rationaleBn: "প্রস্তাবক নিজেই ফিরিয়ে নেবেন এটি",
    rationaleEn: "The proposer will withdraw this one",
    changeType: "record_only" });
  assert.equal(svc.withdrawDecision(reviewer, d4.decisionId,
    { reason: "আর দরকার নেই" }).status, "withdrawn");
});

test("মূল তালিকা অপরিবর্তনীয়: ডেটিং শিথিলের প্রস্তাবই গ্রহণ হয় না", () => {
  const svc = new ScopeGateService();
  code(() => svc.proposeDecision(reviewer, {
    titleBn: "ডেটিং চালু", titleEn: "Allow dating",
    rationaleBn: "ডেটিং চালু করা হোক এখনই",
    rationaleEn: "Allow dating right away now",
    changeType: "revoke_restriction", targetKindKey: "dating" }),
  "SCOPE_IMMUTABLE");
  const rec = svc.proposeDecision(reviewer, {
    titleBn: "পরিধি নথি", titleEn: "Scope record",
    rationaleBn: "শারীরিক বাণিজ্য অনুমোদিত, বাদ শুধু চারটি ক্ষেত্র",
    rationaleEn: "Physical commerce allowed, only four excluded",
    changeType: "record_only" });
  assert.equal(rec.status, "proposed");
  svc.approveDecision(superAdmin, rec.decisionId,
    { reason: "নথিভুক্ত হলো" });
  assert.equal(svc.catalog(member).prohibitedCount, 4);
});

test("পর্দা: একটিমাত্র বাংলা|EN, শারীরিক অনুমোদিত লেখা, unknown সৎভাবে", async () => {
  const svc = new ScopeGateService();
  await svc.checkSiteKind(member, physical());
  await svc.checkSiteKind(member, {
    kindKey: "hologram_world", titleBn: "হলোগ্রাম জগৎ",
    titleEn: "Hologram world", categories: [] });
  const screen = scopeGateScreen(svc.screenData(member), "bn");
  assert.equal(screen.languageToggle.count, 1);
  assert.deepEqual(screen.languageToggle.options, ["bn", "en"]);
  assert.equal(screen.physicalCommerceAllowed, true);
  assert.match(screen.physicalLabel, /শারীরিক পণ্য বিক্রি অনুমোদিত/);
  assert.equal(screen.allowedCount, 23);
  assert.equal(screen.prohibitedCount, 4);
  assert.equal(screen.layout, "mobile_first_cards");
  assert.equal(screen.minTouchTargetPx, 44);
  assert.equal(screen.auditChain, false);
  assert.equal(screen.live, false);
  assert.ok(screen.portLabel.includes("সংযুক্ত নয়"));
  const en = scopeGateScreen(svc.screenData(member), "en");
  assert.match(en.physicalLabel, /physical goods is allowed/i);
  assert.equal(en.checkCards[0].creationAllowed, true);
  assert.equal(en.checkCards[1].decision, "unknown");
  assert.equal(en.checkCards[1].creationAllowed, false);
  assert.match(en.checkCards[1].decisionLabel, /Unknown/);
});

test("পথ-কারখানা: ক্যাটালগ, যাচাই, লঙ্ঘন ও পর্দা চলে; অনুপস্থিত 404", async () => {
  const svc = new ScopeGateService();
  const handle = createScopeGateRoutes(svc);
  const catalog = await handle({ method: "GET",
    path: "/api/platform/scope-gate/site-kinds", actor: member });
  assert.equal(catalog.status, 200);
  assert.equal(catalog.body.physicalCommerceAllowed, true);
  const checked = await handle({ method: "POST",
    path: "/api/platform/scope-gate/checks",
    actor: member, body: physical() });
  assert.equal(checked.status, 201);
  assert.equal(checked.body.decision, "allowed");
  const screen = await handle({ method: "GET",
    path: "/api/platform/scope-gate/screen", actor: member });
  assert.equal(screen.body.screen.languageToggle.count, 1);
  const missing = await handle({ method: "GET",
    path: "/api/platform/scope-gate/checks/chk-999", actor: member });
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error.code, "NOT_FOUND");
  assert.ok(missing.body.error.messages.bn.length > 3);
  assert.ok(missing.body.error.messages.en.length > 3);
});

test("মাইগ্রেশন: ৬ টেবিল, FORCE RLS, শারীরিক অনুমোদিত বীজ, তারিখ/সময় নেই", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_scope_gate.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_scope_gate.down.sql", import.meta.url), "utf8");
  assert.equal((sql.match(/CREATE TABLE scope_gate_/g) ?? []).length, 6);
  assert.equal((sql.match(/FORCE ROW LEVEL SECURITY/g) ?? []).length, 6);
  assert.match(sql,
    /'physical_goods_store'[^;]*'allowed'/);
  assert.match(sql, /'dating'[^;]*'prohibited'/);
  assert.match(sql, /creation_allowed = \(decision = 'allowed'\)/);
  assert.doesNotMatch(sql,
    /\b(timestamptz|timestamp|created_at|updated_at)\b/i);
  assert.equal((down.match(/DROP TABLE IF EXISTS/g) ?? []).length, 6);
});

test("পরিসংখ্যান ও অডিট: গ্রাহক/আয়/পাইলট ০/০/০, auditChain false, সময় নেই", async () => {
  const svc = new ScopeGateService();
  await svc.checkSiteKind(member, physical());
  await svc.checkSiteKind(member, {
    kindKey: "dating", titleBn: "নতুন সাইট",
    titleEn: "New site", categories: [] });
  const stats = svc.stats(superAdmin);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  assert.equal(stats.checksAllowed, 1);
  assert.equal(stats.checksBlocked, 1);
  assert.equal(stats.auditChain, false);
  const audit = svc.auditTrail(superAdmin);
  assert.equal(audit.total, 2);
  assert.equal(audit.auditChain, false);
  assert.doesNotMatch(JSON.stringify(audit),
    /createdAt|timestamp|"time"/i);
});

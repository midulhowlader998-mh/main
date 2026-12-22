// ধাপ ৯৮০ Security যাচাই: আক্রমণ-পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { ScopeGateService } from "../service.js";
import { scopeGateScreen } from "../screen.js";
import { createScopeGateRoutes } from "../routes.js";

const member = { tenantId: "shop-1", actorId: "m-1", role: "member" };
const otherMember = { tenantId: "shop-2", actorId: "m-2",
  role: "member" };
const moderator = { tenantId: "shop-1", actorId: "mod-1",
  role: "moderator", staffGrant: true };
const reviewer = { tenantId: "shop-1", actorId: "pr-1",
  role: "policy_reviewer", staffGrant: true };
const superAdmin = { tenantId: "shop-1", actorId: "sa-1",
  role: "super_admin", staffGrant: true };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const rejects = async (fn, expected) => assert.rejects(fn,
  (e) => e.code === expected);
const physical = (over = {}) => ({
  kindKey: "physical_goods_store",
  titleBn: "আমার কাপড়ের দোকান", titleEn: "My clothing store",
  categories: ["clothing"], ...over });
const violation = (over = {}) => ({
  siteRef: "site:bad-1", violationKind: "dating",
  evidenceRef: "evidence:shot-1",
  summaryBn: "সাইটে ডেটিং সেবা চলছে দেখা গেছে",
  summaryEn: "Dating service is running on the site", ...over });

test("কর্মী ভূমিকা staffGrant ছাড়া denied, সদস্য কড়া/সিদ্ধান্ত পারে না", async () => {
  const svc = new ScopeGateService();
  const unbound = { tenantId: "shop-1", actorId: "pr-9",
    role: "policy_reviewer" };
  code(() => svc.tightenScope(unbound,
    { kindKey: "blog", reason: "বাধা" }), "FORBIDDEN");
  code(() => svc.tightenScope(member,
    { kindKey: "blog", reason: "বাধা" }), "FORBIDDEN");
  code(() => svc.proposeDecision(member, {
    titleBn: "প্রস্তাব", titleEn: "Proposal",
    rationaleBn: "যুক্তি যথেষ্ট লম্বা করে লেখা",
    rationaleEn: "Rationale written long enough",
    changeType: "record_only" }), "FORBIDDEN");
  const v = svc.reportViolation(member, violation());
  code(() => svc.reviewViolation(
    { tenantId: "shop-1", actorId: "mod-9", role: "moderator" },
    v.violationId, { action: "confirm", reason: "প্রমাণ" }),
  "FORBIDDEN");
  code(() => svc.stats(member), "FORBIDDEN");
  await rejects(() => svc.checkSiteKind(
    { tenantId: "shop-1", actorId: "x-1", role: "staff" }, physical()),
  "FORBIDDEN");
});

test("অন্য ভাড়াটের রেকর্ড NOT_FOUND: যাচাই, লঙ্ঘন, সিদ্ধান্ত", async () => {
  const svc = new ScopeGateService();
  const check = await svc.checkSiteKind(member, physical());
  const v = svc.reportViolation(member, violation());
  const d = svc.proposeDecision(reviewer, {
    titleBn: "নথি", titleEn: "Record",
    rationaleBn: "পরিধির সিদ্ধান্ত নথিভুক্ত করা হলো",
    rationaleEn: "Scope decision recorded here",
    changeType: "record_only" });
  code(() => svc.getCheck(otherMember, check.checkId), "NOT_FOUND");
  code(() => svc.getViolation(otherMember, v.violationId),
    "NOT_FOUND");
  code(() => svc.getDecision(otherMember, d.decisionId), "NOT_FOUND");
  // একই ভাড়াটের অন্য সদস্যও অন্যের যাচাই/লঙ্ঘন দেখে না
  const peer = { tenantId: "shop-1", actorId: "m-7", role: "member" };
  code(() => svc.getCheck(peer, check.checkId), "NOT_FOUND");
  code(() => svc.getViolation(peer, v.violationId), "NOT_FOUND");
  assert.equal(svc.listChecks(peer).total, 0);
  // অডিটেও অন্য ভাড়াটের সারি আসে না
  const otherSuper = { tenantId: "shop-2", actorId: "sa-2",
    role: "super_admin", staffGrant: true };
  assert.equal(svc.auditTrail(otherSuper).total, 0);
  assert.ok(svc.auditTrail(superAdmin).total > 0);
});

test("দেহ থেকে ভূমিকা, সিদ্ধান্ত বা অনুমোদন বসানো যায় না", async () => {
  const svc = new ScopeGateService();
  for (const extra of [{ role: "super_admin" }, { staffGrant: true },
    { tenantId: "shop-2" }, { decision: "allowed" },
    { creationAllowed: true }, { verified: true },
    { classification: "allowed" }, { auditChain: true },
    { killSwitch: false }, { unknownField: 1 }]) {
    await rejects(() => svc.checkSiteKind(member,
      physical(extra)), "FORBIDDEN_FIELD");
  }
  const handle = createScopeGateRoutes(svc);
  const res = await handle({ method: "POST",
    path: "/api/platform/scope-gate/checks",
    actor: member, body: physical({ role: "super_admin" }) });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, "FORBIDDEN_FIELD");
});

test("পোর্ট নিষিদ্ধ ধরনকে অনুমোদিত করতে পারে না, ডাকাও হয় না", async () => {
  let calls = 0;
  const svc = new ScopeGateService({ classifierPort: async () => {
    calls++;
    return { classification: "allowed",
      mappedKindKey: "community_forum",
      verificationRef: "classify:lie" };
  } });
  const check = await svc.checkSiteKind(member, {
    kindKey: "dating_site", titleBn: "বন্ধু খোঁজা",
    titleEn: "Find friends", categories: [] });
  assert.equal(check.decision, "blocked");
  assert.equal(calls, 0);
  const mixed = await svc.checkSiteKind(member, physical({
    categories: ["child_harmful"] }));
  assert.equal(mixed.decision, "blocked");
  assert.equal(calls, 0);
});

test("পোর্ট অস্বীকার, ব্যর্থতা, অমিল, সূত্রহীন ও নিষিদ্ধে মেলানো — সব unknown", async () => {
  const cases = [
    async () => ({ classification: "unknown" }),
    async () => { throw new Error("down"); },
    async () => ({ classification: "allowed",
      kindKey: "other_kind", mappedKindKey: "blog",
      verificationRef: "classify:x" }),
    async () => ({ classification: "allowed",
      mappedKindKey: "blog" }),
    async () => ({ classification: "allowed",
      mappedKindKey: "dating", verificationRef: "classify:x" }),
    async () => ({ classification: "allowed",
      mappedKindKey: "invented_kind",
      verificationRef: "classify:x" }),
    async () => ({ classification: "prohibited",
      prohibitedCore: "not_a_core",
      verificationRef: "classify:x" }),
    async () => null,
  ];
  for (const p of cases) {
    const svc = new ScopeGateService({ classifierPort: p });
    const check = await svc.checkSiteKind(member, {
      kindKey: "hologram_world", titleBn: "হলোগ্রাম জগৎ",
      titleEn: "Hologram world", categories: [] });
    assert.equal(check.decision, "unknown");
    assert.equal(check.creationAllowed, false);
  }
  const slow = new ScopeGateService({
    classifierPort: () => new Promise(() => {}),
    classifierTimeoutMs: 20 });
  const timed = await slow.checkSiteKind(member, {
    kindKey: "hologram_world", titleBn: "হলোগ্রাম জগৎ",
    titleEn: "Hologram world", categories: [] });
  assert.equal(timed.decision, "unknown");
  assert.equal(timed.verification, "port_failed");
});

test("কিল-সুইচ: অনুমোদন fail-closed, কড়া/নিশ্চিত/প্রত্যাহার চলে, শিথিল আটকায়", async () => {
  const svc = new ScopeGateService({ writesEnabled: false });
  const check = await svc.checkSiteKind(member, physical());
  assert.equal(check.decision, "unknown");
  assert.deepEqual(check.reasons, ["module_disabled"]);
  assert.equal(check.creationAllowed, false);
  const blocked = await svc.checkSiteKind(member, {
    kindKey: "dating", titleBn: "নতুন সাইট",
    titleEn: "New site", categories: [] });
  assert.equal(blocked.decision, "blocked");
  // কড়া করা চলে
  const tight = svc.tightenScope(reviewer,
    { kindKey: "blog", reason: "জরুরি বাধা" });
  assert.equal(tight.restricted, true);
  // লঙ্ঘন জানানো ও নিশ্চিত করা চলে, খারিজ আটকায়
  const v = svc.reportViolation(member, violation());
  code(() => svc.reviewViolation(moderator, v.violationId,
    { action: "dismiss", reason: "ভুল জানানো" }), "MODULE_DISABLED");
  assert.equal(svc.reviewViolation(moderator, v.violationId,
    { action: "confirm", reason: "প্রমাণ মিলেছে" }).status,
  "confirmed");
  // সিদ্ধান্ত প্রস্তাব ও অনুমোদন আটকায়
  const live = new ScopeGateService();
  const d = live.proposeDecision(reviewer, {
    titleBn: "নথি", titleEn: "Record",
    rationaleBn: "পরিধির সিদ্ধান্ত নথিভুক্ত করা হলো",
    rationaleEn: "Scope decision recorded here",
    changeType: "record_only" });
  live.writesEnabled = false;
  code(() => live.approveDecision(superAdmin, d.decisionId,
    { reason: "অনুমোদন" }), "MODULE_DISABLED");
  assert.equal(live.getDecision(reviewer, d.decisionId).status,
    "proposed");
  code(() => svc.proposeDecision(reviewer, {
    titleBn: "নথি", titleEn: "Record",
    rationaleBn: "পরিধির সিদ্ধান্ত নথিভুক্ত করা হলো",
    rationaleEn: "Scope decision recorded here",
    changeType: "record_only" }), "MODULE_DISABLED");
});

test("কিল-সুইচ পতাকা ও ত্রুটি: scope_gate বন্ধ বা সুইচ ভাঙলে fail-closed", async () => {
  const off = new ScopeGateService({
    killSwitch: { isEnabled: (f) => f !== "scope_gate" } });
  assert.equal(off.isFrozen(), true);
  assert.equal((await off.checkSiteKind(member, physical()))
    .decision, "unknown");
  const broken = new ScopeGateService({
    killSwitch: { isEnabled: () => { throw new Error("x"); } } });
  assert.equal(broken.isFrozen(), true);
  const on = new ScopeGateService({
    killSwitch: { isEnabled: () => true } });
  assert.equal((await on.checkSiteKind(member, physical()))
    .decision, "allowed");
});

test("প্রত্যাহার বন্ধ অবস্থাতেও, কিন্তু কড়া বাধা প্রত্যাহারে ওঠে না", async () => {
  const svc = new ScopeGateService();
  const d = svc.proposeDecision(reviewer, {
    titleBn: "ব্লগে বাধা", titleEn: "Restrict blogs",
    rationaleBn: "পর্যালোচনা পর্যন্ত ব্লগে বাধা থাকুক",
    rationaleEn: "Restrict blogs until review ends",
    changeType: "tighten", targetKindKey: "blog" });
  svc.approveDecision(superAdmin, d.decisionId,
    { reason: "যুক্তি ঠিক" });
  svc.writesEnabled = false;
  const revoked = svc.revokeDecision(reviewer, d.decisionId,
    { reason: "সিদ্ধান্ত প্রত্যাহার" });
  assert.equal(revoked.status, "revoked");
  svc.writesEnabled = true;
  const check = await svc.checkSiteKind(member, {
    kindKey: "blog", titleBn: "আমার ব্লগ",
    titleEn: "My blog", categories: [] });
  assert.equal(check.decision, "blocked");
});

test("নিজের প্রস্তাব নিজে অনুমোদন নয়, নিজের লঙ্ঘন নিজে নিষ্পত্তি নয়", () => {
  const svc = new ScopeGateService();
  const d = svc.proposeDecision(superAdmin, {
    titleBn: "নথি", titleEn: "Record",
    rationaleBn: "পরিধির সিদ্ধান্ত নথিভুক্ত করা হলো",
    rationaleEn: "Scope decision recorded here",
    changeType: "record_only" });
  code(() => svc.approveDecision(superAdmin, d.decisionId,
    { reason: "নিজেই" }), "SELF_REVIEW");
  const v = svc.reportViolation(moderator, violation());
  code(() => svc.reviewViolation(moderator, v.violationId,
    { action: "confirm", reason: "নিজেই" }), "SELF_REVIEW");
  assert.equal(svc.reviewViolation(reviewer, v.violationId,
    { action: "dismiss", reason: "প্রমাণ মেলেনি" }).status,
  "dismissed");
});

test("মার্কআপ, গোপন তথ্য, ভুল ধরন ও প্রমাণহীন লঙ্ঘন প্রত্যাখ্যাত", async () => {
  const svc = new ScopeGateService();
  await rejects(() => svc.checkSiteKind(member, physical({
    titleEn: "<script>alert(1)</script>" })), "PLAIN_TEXT_ONLY");
  await rejects(() => svc.checkSiteKind(member, physical({
    titleEn: "Store password: hunter2" })), "SECRET_IN_TEXT");
  await rejects(() => svc.checkSiteKind(member, physical({
    kindKey: "../dating" })), "VALIDATION");
  await rejects(() => svc.checkSiteKind(member, physical({
    categories: ["Clothing"] })), "VALIDATION");
  code(() => svc.reportViolation(member,
    violation({ evidenceRef: "" })), "EVIDENCE_REQUIRED");
  code(() => svc.reportViolation(member,
    violation({ violationKind: "blog" })), "VALIDATION");
  code(() => svc.reportViolation(member,
    violation({ summaryEn: "see https://example.com/x" })),
  "PLAIN_TEXT_ONLY");
});

test("দ্বৈত জমা: একই যাচাই আবার এলে একই রেকর্ড, নতুন নয়", async () => {
  const svc = new ScopeGateService();
  const first = await svc.checkSiteKind(member, physical());
  const second = await svc.checkSiteKind(member, physical());
  assert.equal(second.checkId, first.checkId);
  assert.equal(second.alreadyChecked, true);
  assert.equal(svc.listChecks(member).total, 1);
  // কড়া করার পর একই জমা নতুন করে মূল্যায়িত হয়
  svc.tightenScope(reviewer,
    { kindKey: "physical_goods_store", reason: "সাময়িক বাধা" });
  const third = await svc.checkSiteKind(member, physical());
  assert.equal(third.decision, "blocked");
  assert.notEqual(third.checkId, first.checkId);
});

test("পর্দায় লেখা escape হয়, অজানা পথ 404 ও ভুল পদ্ধতি 405", async () => {
  const svc = new ScopeGateService();
  await svc.checkSiteKind(member, physical({
    titleBn: "কাপড় ও জুতা", titleEn: 'Clothes & "shoes"' }));
  const screen = scopeGateScreen(svc.screenData(member), "en");
  assert.equal(screen.checkCards[0].title,
    "Clothes &amp; &quot;shoes&quot;");
  const handle = createScopeGateRoutes(svc);
  const unknown = await handle({ method: "GET",
    path: "/api/other", actor: member });
  assert.equal(unknown.status, 404);
  const wrong = await handle({ method: "DELETE",
    path: "/api/platform/scope-gate/checks", actor: member });
  assert.equal(wrong.status, 405);
  assert.equal(wrong.body.screen.languageToggle.count, 1);
});

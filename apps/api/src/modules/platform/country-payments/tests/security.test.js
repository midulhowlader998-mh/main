import { test } from "node:test";
import assert from "node:assert/strict";
import { CountryPaymentsService, countryPaymentsScreen }
  from "../index.js";

const mgr = { tenantId: "t1", actorId: "mgr1", role: "payments_manager" };
const buyer = { tenantId: "t1", actorId: "buy1", role: "buyer" };
const other = { tenantId: "t2", actorId: "buy9", role: "buyer" };
const otherMgr = { tenantId: "t2", actorId: "mgr9",
  role: "payments_manager" };
const make = (opts = {}) => new CountryPaymentsService({
  licencePort: async (req) => ({ verified: true, status: "active",
    countryCode: req.countryCode, providerRef: req.providerRef,
    licenceRef: req.licenceRef }),
  kycPort: async (req) => ({ verified: true, level: "full",
    actorId: req.actorId }),
  agePort: async (req) => ({ verified: true, ageYears: 30,
    guardianConsent: false, actorId: req.actorId }),
  providerPort: async (req) => ({ status: "pending",
    providerChargeRef: "chg-1", amountMinor: req.amountMinor,
    currency: req.currency }),
  ...opts });
const cfg = (s, actor = mgr, over = {}) =>
  s.upsertConfig(actor, "BD", "mobile-main", {
    name: "মোবাইল মানি", methodType: "mobile_money",
    providerRef: "prov-bd-1", licenceRef: "lic-bd-1", currency: "BDT",
    minAmountMinor: 100, maxAmountMinor: 100000, taxBps: 500,
    invoiceRequired: true, refundSupported: true,
    kycLevelRequired: "basic", minAge: 13, majorityAge: 18,
    minorAllowed: true, minorMaxAmountMinor: 5000,
    guardianConsentRequiredForMinor: true, enabled: true,
    reason: "প্রথম মাধ্যম", ...over });
const buy = (over = {}) => ({ country: "BD", methodKey: "mobile-main",
  amountMinor: 1000, currency: "BDT", ...over });

test("দেহে paid/যাচাই/বয়সের দাবি পাঠানোই যায় না", async () => {
  const s = make();
  await cfg(s);
  for (const field of ["paid", "status", "available", "verified",
    "licenceVerified", "kycLevel", "ageYears", "isMinor",
    "guardianConsent", "providerChargeRef", "secret", "apiKey",
    "cardNumber", "tenantId", "actorId", "role", "isAdmin"]) {
    await assert.rejects(
      () => s.initiate(buyer, buy({ [field]: true })),
      (e) => e.code === "FORBIDDEN_FIELD", field);
  }
  assert.equal(s.listAttempts(buyer).total, 0);
});

test("config শুধু ব্যবস্থাপক; ক্রেতা চালু/বন্ধ করতে পারেন না", async () => {
  const s = make();
  await assert.rejects(() => cfg(s, buyer),
    (e) => e.code === "FORBIDDEN");
  await cfg(s);
  await assert.rejects(() => cfg(s, buyer,
    { enabled: false, expectedVersion: 1 }),
    (e) => e.code === "FORBIDDEN");
  assert.equal(s.configDetail(buyer, "BD", "mobile-main")
    .config.enabled, true);
});

test("অন্য ভাড়াটের মাধ্যম/চেষ্টা দেখা বা ব্যবহার করা যায় না", async () => {
  const s = make();
  await cfg(s);
  const r = await s.initiate(buyer, buy());
  assert.equal(s.listMethods(other).total, 0);
  assert.throws(() => s.configDetail(other, "BD", "mobile-main"),
    (e) => e.code === "NOT_FOUND");
  await assert.rejects(() => s.evaluateAvailability(other, buy()),
    (e) => e.code === "NOT_FOUND");
  await assert.rejects(() => s.initiate(other, buy()),
    (e) => e.code === "NOT_FOUND");
  assert.throws(() => s.attemptDetail(other, r.attempt.attemptRef),
    (e) => e.code === "NOT_FOUND");
  assert.equal(s.listAttempts(other).total, 0);
  assert.equal(s.auditTrail(otherMgr).total, 1); // শুধু নিজের denied
});

test("একই দেশ-মাধ্যম অন্য ভাড়াটেতে আলাদা, আসলটি অক্ষত", async () => {
  const s = make();
  await cfg(s);
  await cfg(s, otherMgr, { name: "অন্য", enabled: false });
  assert.equal(s.configDetail(buyer, "BD", "mobile-main")
    .config.enabled, true);
  assert.equal(s.configDetail(other, "BD", "mobile-main")
    .config.enabled, false);
});

test("অন্যের চেষ্টা একই ভাড়াটেতেও দেখা যায় না, ব্যবস্থাপক পারেন", async () => {
  const s = make();
  await cfg(s);
  const r = await s.initiate(buyer, buy());
  const peer = { tenantId: "t1", actorId: "buy2", role: "buyer" };
  assert.throws(() => s.attemptDetail(peer, r.attempt.attemptRef),
    (e) => e.code === "NOT_FOUND");
  assert.equal(s.listAttempts(peer).total, 0);
  assert.equal(s.attemptDetail(mgr, r.attempt.attemptRef)
    .attempt.attemptRef, r.attempt.attemptRef);
});

test("লাইসেন্স echo অন্য দেশ/প্রদানকারীর হলে চালু নয়", async () => {
  for (const echo of [
    { countryCode: "IN" }, { providerRef: "prov-x" },
    { licenceRef: "lic-x" }, { verified: false },
    { status: "pending" }, { tenantId: "t2" }]) {
    const s = make({ licencePort: async (req) => ({
      verified: true, status: "active", countryCode: req.countryCode,
      providerRef: req.providerRef, licenceRef: req.licenceRef,
      ...echo }) });
    await assert.rejects(() => cfg(s),
      (e) => e.code === "LICENCE_NOT_VERIFIED");
    assert.equal(s.listMethods(buyer).total, 0);
  }
});

test("KYC/বয়স echo অন্যের হলে অজানা, available নয়", async () => {
  const s = make({
    kycPort: async () => ({ verified: true, level: "full",
      actorId: "someone-else" }),
    agePort: async () => ({ verified: true, ageYears: 30,
      actorId: "someone-else" }) });
  await cfg(s);
  const v = await s.evaluateAvailability(buyer, buy());
  assert.ok(v.reasons.includes("kyc_unknown"));
  assert.ok(v.reasons.includes("age_unknown"));
  assert.equal(v.available, false);
});

test("অপ্রাপ্তবয়স্ক ছদ্মবেশ: বয়স port-ই শেষ কথা", async () => {
  const s = make({ agePort: async (req) => ({ verified: true,
    ageYears: 14, guardianConsent: false, actorId: req.actorId }) });
  await cfg(s);
  const v = await s.evaluateAvailability(buyer, buy());
  assert.deepEqual(v.reasons, ["guardian_consent_required"]);
  const r = await s.initiate(buyer, buy());
  assert.equal(r.attempt.state, "unavailable");
  assert.equal(r.attempt.paid, false);
});

test("provider echo অন্য চেষ্টা/দেশের হলে paid নয়", async () => {
  const s = make({ providerPort: async (req) => ({
    status: "succeeded", providerChargeRef: "chg-x",
    attemptRef: "cpa_other", amountMinor: req.amountMinor,
    currency: req.currency }) });
  await cfg(s);
  const r = await s.initiate(buyer, buy());
  assert.equal(r.attempt.state, "pending_verification");
  assert.equal(r.attempt.paid, false);
});

test("ভূমিকা ও ভাঙা পরিচয় প্রত্যাখ্যাত", async () => {
  const s = make();
  await cfg(s);
  for (const actor of [
    { tenantId: "t1", actorId: "x1", role: "visitor" },
    { tenantId: "t1", actorId: "x1", role: "ops_operator" },
    { tenantId: "", actorId: "x1", role: "buyer" },
    { tenantId: "t1", actorId: "x 1", role: "buyer" },
    null]) {
    assert.throws(() => s.listMethods(actor),
      (e) => e.code === "FORBIDDEN");
  }
  assert.throws(() => s.auditTrail(buyer),
    (e) => e.code === "FORBIDDEN");
});

test("নামে HTML ঢোকানো যায় না, পর্দায় escape হয়", async () => {
  const s = make();
  await assert.rejects(() => cfg(s, mgr, { name: "<script>x</script>" }),
    (e) => e.code === "VALIDATION");
  const screen = countryPaymentsScreen({ methods: [{
    countryCode: "BD", methodKey: "m", name: "<b>x</b>",
    methodType: "card", currency: "BDT", minAmountMinor: 1,
    maxAmountMinor: 2, enabled: true, usable: false,
    kycLevelRequired: "none", minorAllowed: false,
    minorMaxAmountMinor: null, version: 1 }],
    attempts: [], providerBound: false, licenceBound: true }, "bn");
  assert.equal(screen.rows[0].nameLabel, "&lt;b&gt;x&lt;/b&gt;");
});

test("provider পেলোডে গোপন বা কার্ডের তথ্য যায় না", async () => {
  let seen = null;
  const s = make({ providerPort: async (req) => {
    seen = req;
    return { status: "pending", providerChargeRef: "chg-1" };
  } });
  await cfg(s);
  await s.initiate(buyer, buy());
  assert.deepEqual(Object.keys(seen).sort(), [
    "amountMinor", "attemptRef", "countryCode", "currency",
    "methodKey", "payerId", "providerRef", "tenantId"]);
});

test("অডিটে চালু, unavailable ও অস্বীকৃত পাঠ থাকে", async () => {
  const s = make({ providerPort: null });
  await cfg(s);
  await s.initiate(buyer, buy());
  assert.throws(() => s.attemptDetail(other, "cpa_nope"),
    (e) => e.code === "NOT_FOUND");
  const audit = s.auditTrail(mgr);
  const actions = audit.audit.map((r) => `${r.action}:${r.outcome}`);
  assert.ok(actions.some((x) => x.startsWith("config.create")));
  assert.ok(actions.some((x) =>
    x.includes("unavailable:provider_unbound")));
  assert.equal(audit.auditChain, false);
});

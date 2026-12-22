import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CountryPaymentsService, COUNTRY_PAYMENTS_ROUTES,
  countryPaymentsScreen, countryPaymentsErrorScreen,
  createCountryPaymentsRoutes, errorMessages } from "../index.js";

const mgr = { tenantId: "t1", actorId: "mgr1", role: "payments_manager" };
const buyer = { tenantId: "t1", actorId: "buy1", role: "buyer" };
const admin = { tenantId: "t1", actorId: "root1", role: "super_admin" };
// সব যাচাই-মান পরীক্ষা-নিয়ন্ত্রিত, কিন্তু সবসময় port দিয়েই আসে।
const make = (opts = {}) => {
  const box = { licence: opts.licence ?? "active",
    kyc: opts.kyc ?? "full", age: opts.age ?? 30,
    guardian: opts.guardian ?? false,
    provider: opts.provider ?? null };
  const { licence, kyc, age, guardian, provider, ...rest } = opts;
  const service = new CountryPaymentsService({
    licencePort: async (req) => box.licence === "throw"
      ? (() => { throw new Error("down"); })()
      : ({ verified: box.licence === "active",
        status: box.licence, countryCode: req.countryCode,
        providerRef: req.providerRef, licenceRef: req.licenceRef }),
    kycPort: async (req) => ({ verified: true, level: box.kyc,
      actorId: req.actorId, countryCode: req.countryCode }),
    agePort: async (req) => ({ verified: true, ageYears: box.age,
      guardianConsent: box.guardian, actorId: req.actorId }),
    ...(box.provider === "unbound" ? {}
      : { providerPort: async (req) =>
          typeof box.provider === "function"
            ? box.provider(req)
            : ({ status: "pending",
              providerChargeRef: "chg-1",
              attemptRef: req.attemptRef,
              amountMinor: req.amountMinor,
              currency: req.currency }) }),
    ...rest });
  return { service, box };
};
const cfg = (s, over = {}) => s.upsertConfig(mgr, "BD", "mobile-main", {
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

test("config ঘোষণামূলক: দেশ, সীমা, সংস্করণ ও তালিকা", async () => {
  const { service: s } = make();
  const r = await cfg(s);
  assert.equal(r.created, true);
  assert.equal(r.config.version, 1);
  assert.equal(r.config.usable, true);
  assert.equal(s.listMethods(buyer, { country: "BD" }).total, 1);
  assert.equal(s.listMethods(buyer, { country: "IN" }).total, 0);
  const updated = await cfg(s, { maxAmountMinor: 200000,
    expectedVersion: 1, reason: "সীমা বাড়ানো" });
  assert.equal(updated.config.version, 2);
});

test("ভুল ঘোষণা ও পুরোনো সংস্করণে config বদলায় না", async () => {
  const { service: s } = make();
  for (const over of [{ currency: "bdt" }, { minAmountMinor: 0 },
    { maxAmountMinor: 50 }, { taxBps: 10001 },
    { methodType: "crypto" }, { kycLevelRequired: "gold" },
    { minorMaxAmountMinor: null }, { minorMaxAmountMinor: 200000 },
    { minorAllowed: false }, { minAge: 18 }, { majorityAge: 15 },
    { enabled: "yes" }, { reason: "" }]) {
    await assert.rejects(() => cfg(s, over),
      (e) => e.code === "VALIDATION");
  }
  await cfg(s);
  await assert.rejects(() => cfg(s, { expectedVersion: 9 }),
    (e) => e.code === "VERSION_CONFLICT");
  assert.equal(s.configDetail(buyer, "BD", "mobile-main")
    .config.version, 1);
});

test("লাইসেন্স port অসংযুক্ত হলে চালু নয়, বন্ধ config হয়", async () => {
  const s = new CountryPaymentsService();
  await assert.rejects(() => cfg(s),
    (e) => e.code === "LICENCE_PORT_UNBOUND" && e.status === 503);
  assert.equal(s.listMethods(buyer).total, 0);
  const off = await cfg(s, { enabled: false });
  assert.equal(off.config.enabled, false);
  assert.equal(off.config.usable, false);
});

test("লাইসেন্স যাচাই না হলে চালু নয় ও আগের config অক্ষত", async () => {
  const { service: s, box } = make();
  await cfg(s, { enabled: false });
  box.licence = "suspended";
  await assert.rejects(() => cfg(s, { expectedVersion: 1 }),
    (e) => e.code === "LICENCE_NOT_VERIFIED");
  box.licence = "throw";
  await assert.rejects(() => cfg(s, { expectedVersion: 1 }),
    (e) => e.code === "LICENCE_NOT_VERIFIED");
  const c = s.configDetail(buyer, "BD", "mobile-main").config;
  assert.equal(c.enabled, false);
  assert.equal(c.version, 1);
});

test("সব দরজা মিললে available, তবু paid নয়", async () => {
  const { service: s } = make();
  await cfg(s);
  const v = await s.evaluateAvailability(buyer, buy());
  assert.equal(v.available, true);
  assert.deepEqual(v.reasons, []);
  assert.equal(v.paid, false);
  assert.equal(v.checks.licence, "active");
});

test("provider অসংযুক্ত হলে সৎ unavailable, চেষ্টায় paid নয়", async () => {
  const { service: s } = make({ provider: "unbound" });
  await cfg(s);
  const v = await s.evaluateAvailability(buyer, buy());
  assert.equal(v.available, false);
  assert.deepEqual(v.reasons, ["provider_unbound"]);
  const r = await s.initiate(buyer, buy());
  assert.equal(r.attempt.state, "unavailable");
  assert.equal(r.attempt.paid, false);
  assert.equal(r.attempt.providerChargeRef, null);
  assert.equal(s.summary(buyer).paid, 0);
});

test("মুদ্রা, সীমা ও বন্ধ মাধ্যমের কারণ আলাদা করে আসে", async () => {
  const { service: s } = make();
  await cfg(s);
  assert.deepEqual((await s.evaluateAvailability(buyer,
    buy({ currency: "USD" }))).reasons, ["currency_mismatch"]);
  assert.deepEqual((await s.evaluateAvailability(buyer,
    buy({ amountMinor: 99 }))).reasons, ["amount_below_minimum"]);
  assert.deepEqual((await s.evaluateAvailability(buyer,
    buy({ amountMinor: 100001 }))).reasons, ["amount_above_maximum"]);
  await cfg(s, { enabled: false, expectedVersion: 1 });
  assert.deepEqual((await s.evaluateAvailability(buyer, buy()))
    .reasons, ["method_disabled"]);
});

test("KYC স্তর কম হলে বা port অসংযুক্ত হলে unavailable", async () => {
  const { service: s, box } = make();
  await cfg(s);
  box.kyc = "none";
  assert.deepEqual((await s.evaluateAvailability(buyer, buy()))
    .reasons, ["kyc_insufficient"]);
  const bare = new CountryPaymentsService({
    licencePort: async (req) => ({ verified: true, status: "active",
      countryCode: req.countryCode, providerRef: req.providerRef,
      licenceRef: req.licenceRef }),
    providerPort: async () => ({ status: "pending",
      providerChargeRef: "c1" }) });
  await cfg(bare);
  const v = await bare.evaluateAvailability(buyer, buy());
  assert.ok(v.reasons.includes("kyc_unknown"));
  assert.ok(v.reasons.includes("age_unknown"));
  assert.equal(v.available, false);
});

test("অপ্রাপ্তবয়স্ক: সম্মতি ও সীমা ছাড়া নয়, দুটো মিললে হয়", async () => {
  const { service: s, box } = make({ age: 15 });
  await cfg(s);
  assert.deepEqual((await s.evaluateAvailability(buyer, buy()))
    .reasons, ["guardian_consent_required"]);
  box.guardian = true;
  assert.deepEqual((await s.evaluateAvailability(buyer,
    buy({ amountMinor: 5001 }))).reasons, ["minor_amount_exceeded"]);
  const ok = await s.evaluateAvailability(buyer,
    buy({ amountMinor: 5000 }));
  assert.equal(ok.available, true);
  assert.equal(ok.checks.age, "minor");
});

test("অপ্রাপ্তবয়স্ক নিষিদ্ধ মাধ্যমে ও ন্যূনতম বয়সের নিচে নয়", async () => {
  const { service: s, box } = make({ age: 16, guardian: true });
  await cfg(s, { minorAllowed: false, minorMaxAmountMinor: null,
    minAge: 18, guardianConsentRequiredForMinor: false });
  const v = await s.evaluateAvailability(buyer, buy());
  assert.ok(v.reasons.includes("minor_not_allowed"));
  assert.ok(v.reasons.includes("below_min_age"));
  box.age = 18;
  assert.equal((await s.evaluateAvailability(buyer, buy()))
    .available, true);
});

test("provider pending হলে initiated_pending, paid নয়", async () => {
  const { service: s } = make();
  await cfg(s);
  const r = await s.initiate(buyer, buy());
  assert.equal(r.attempt.state, "initiated_pending");
  assert.equal(r.attempt.paid, false);
  assert.equal(r.attempt.providerChargeRef, "chg-1");
});

test("সাফল্য শুধু হুবহু echo ও পরিচয় মিললে confirmed ও paid", async () => {
  const { service: s, box } = make();
  await cfg(s);
  box.provider = async (req) => ({ status: "succeeded",
    providerChargeRef: "chg-9", attemptRef: req.attemptRef,
    amountMinor: req.amountMinor, currency: req.currency });
  const r = await s.initiate(buyer, buy());
  assert.equal(r.attempt.state, "confirmed");
  assert.equal(r.attempt.paid, true);
  assert.equal(s.summary(buyer).paid, 1);
});

test("echo অমিল বা পরিচয় ছাড়া সাফল্য-দাবি paid নয়", async () => {
  const { service: s, box } = make();
  await cfg(s);
  box.provider = async (req) => ({ status: "succeeded",
    providerChargeRef: "chg-9", amountMinor: req.amountMinor - 1,
    currency: req.currency });
  const a = await s.initiate(buyer, buy());
  assert.equal(a.attempt.state, "pending_verification");
  assert.equal(a.attempt.paid, false);
  box.provider = async (req) => ({ status: "succeeded",
    amountMinor: req.amountMinor, currency: req.currency });
  const b = await s.initiate(buyer, buy());
  assert.equal(b.attempt.state, "pending_verification");
  assert.equal(b.attempt.paid, false);
  box.provider = async () => { throw new Error("down"); };
  const c = await s.initiate(buyer, buy());
  assert.equal(c.attempt.state, "pending_verification");
  assert.equal(s.summary(buyer).paid, 0);
});

test("provider ব্যর্থ হলে provider_failed, paid নয়", async () => {
  const { service: s, box } = make();
  await cfg(s);
  box.provider = async () => ({ status: "failed",
    providerChargeRef: "chg-f" });
  const r = await s.initiate(buyer, buy());
  assert.equal(r.attempt.state, "provider_failed");
  assert.equal(r.attempt.paid, false);
});

test("দ্বৈত চেষ্টা idempotency: একবারই, ভিন্ন পরিমাণে দ্বন্দ্ব", async () => {
  const { service: s } = make();
  await cfg(s);
  const a = await s.initiate(buyer, buy({ idempotencyKey: "k1" }));
  const b = await s.initiate(buyer, buy({ idempotencyKey: "k1" }));
  assert.equal(b.duplicate, true);
  assert.equal(b.attempt.attemptRef, a.attempt.attemptRef);
  assert.equal(s.listAttempts(buyer).total, 1);
  await assert.rejects(() => s.initiate(buyer,
    buy({ idempotencyKey: "k1", amountMinor: 2000 })),
    (e) => e.code === "INVALID_STATE");
});

test("লাইসেন্স পরে বাতিল হলে available থাকে না", async () => {
  const { service: s, box } = make();
  await cfg(s);
  box.licence = "revoked";
  const v = await s.evaluateAvailability(buyer, buy());
  assert.deepEqual(v.reasons, ["licence_not_active"]);
  const r = await s.initiate(buyer, buy());
  assert.equal(r.attempt.state, "unavailable");
  assert.equal(r.attempt.paid, false);
});

test("kill-switch: চালু/চেষ্টা বন্ধ, মাধ্যম বন্ধ করা ও পাঠ চলে", async () => {
  const { service: s } = make();
  await cfg(s);
  s.writesEnabled = false;
  await assert.rejects(() => s.initiate(buyer, buy()),
    (e) => e.code === "MODULE_DISABLED");
  const v = await s.evaluateAvailability(buyer, buy());
  assert.ok(v.reasons.includes("module_disabled"));
  const off = await cfg(s, { enabled: false, expectedVersion: 1 });
  assert.equal(off.config.enabled, false);
  await assert.rejects(() => cfg(s, { expectedVersion: 2 }),
    (e) => e.code === "MODULE_DISABLED");
  assert.equal(s.listMethods(buyer).total, 1);
});

test("পর্দা: মোবাইল-প্রথম, এক বদল, অসংযুক্ত সৎ লেখা দুই ভাষায়", async () => {
  const { service: s } = make({ provider: "unbound" });
  await cfg(s);
  const list = s.listMethods(buyer);
  const bn = countryPaymentsScreen({ methods: list.methods,
    attempts: [], providerBound: false, licenceBound: true }, "bn");
  assert.equal(bn.layout, "mobile-first");
  assert.equal(bn.languageToggle.count, 1);
  assert.match(bn.providerLabel, /যুক্ত নয়/);
  assert.equal(bn.rows[0].usableLabel, "ব্যবহারযোগ্য নয়");
  assert.match(bn.rows[0].minorLabel, /অপ্রাপ্তবয়স্ক/);
  const en = countryPaymentsScreen({ methods: list.methods,
    attempts: [], providerBound: false, licenceBound: false }, "en");
  assert.match(en.providerLabel, /connected yet/);
  assert.match(en.licenceLabel, /not connected/);
  assert.equal(en.rows[0].usableLabel, "Not usable");
  const empty = countryPaymentsScreen({}, "bn");
  assert.match(empty.emptyLabel, /বসানো হয়নি/);
});

test("পথ: ১০টি, পর্দাসহ উত্তর, unavailable-এ ৫০৩, ত্রুটি দুই ভাষায়", async () => {
  assert.equal(COUNTRY_PAYMENTS_ROUTES.length, 10);
  const { service: s } = make({ provider: "unbound" });
  const handle = createCountryPaymentsRoutes(s);
  const put = await handle({ method: "PUT", actor: mgr,
    path: "/api/admin/platform/country-payments/methods/BD/mobile-main",
    body: { name: "মোবাইল মানি", methodType: "mobile_money",
      providerRef: "prov-bd-1", licenceRef: "lic-bd-1",
      currency: "BDT", minAmountMinor: 100, maxAmountMinor: 100000,
      taxBps: 500, invoiceRequired: true, refundSupported: true,
      kycLevelRequired: "basic", minAge: 13, majorityAge: 18,
      minorAllowed: true, minorMaxAmountMinor: 5000,
      guardianConsentRequiredForMinor: true, enabled: true,
      reason: "প্রথম মাধ্যম" } });
  assert.equal(put.status, 201);
  const list = await handle({ method: "GET", actor: buyer,
    path: "/api/platform/country-payments/methods",
    query: { country: "BD" } });
  assert.equal(list.status, 200);
  assert.equal(list.body.screen.rows.length, 1);
  const init = await handle({ method: "POST", actor: buyer,
    path: "/api/platform/country-payments/initiate", body: buy() });
  assert.equal(init.status, 503);
  assert.equal(init.body.attempt.state, "unavailable");
  assert.equal(init.body.attempt.paid, false);
  const bad = await handle({ method: "DELETE", actor: buyer,
    path: "/api/platform/country-payments/methods" });
  assert.equal(bad.status, 405);
  assert.ok(bad.body.error.messages.bn);
  assert.ok(bad.body.error.messages.en);
  const missing = await handle({ method: "GET", actor: buyer,
    path: "/api/elsewhere" });
  assert.equal(missing.status, 404);
});

test("সারাংশ ও পরিসংখ্যান আসল নথি গুনে, ০/০/০", async () => {
  const { service: s } = make();
  await cfg(s);
  await s.initiate(buyer, buy());
  const sum = s.summary(mgr);
  assert.equal(sum.methods, 1);
  assert.equal(sum.countries, 1);
  assert.equal(sum.initiatedPending, 1);
  assert.equal(sum.paid, 0);
  const stats = s.stats(admin);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  assert.throws(() => s.stats(mgr), (e) => e.code === "FORBIDDEN");
  const audit = s.auditTrail(mgr);
  assert.ok(audit.total >= 2);
  assert.equal(audit.auditChain, false);
});

test("মাইগ্রেশন: ৩ টেবিলে RLS, down, paid-check, সময়-কলাম নেই", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_country_payments.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_country_payments.down.sql", import.meta.url),
    "utf8");
  for (const t of ["country_payment_configs",
    "country_payment_attempts", "country_payment_audit"]) {
    assert.match(sql, new RegExp(`CREATE TABLE ${t}`));
    assert.match(sql, new RegExp(
      `ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`));
    assert.match(sql, new RegExp(
      `ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`));
    assert.match(down, new RegExp(`DROP TABLE IF EXISTS ${t}`));
  }
  assert.match(sql, /paid = \(state = 'confirmed'\)/);
  assert.match(sql, /NOT applied to any live database/);
  assert.doesNotMatch(sql, /timestamp|timestamptz|created_at/i);
  assert.equal(errorMessages("LICENCE_PORT_UNBOUND").en.length > 0, true);
  assert.equal(countryPaymentsErrorScreen("NOT_FOUND", "en")
    .languageToggle.count, 1);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CurrencyService, CURRENCY_ROUTES, CURRENCY_REGISTRY,
  formatMoney, formatBoth, parseMoney, addMoney, subtractMoney,
  percentMoney, divideMoney, allocateMoney, currencyScreen,
  createCurrencyRoutes, errorMessages } from "../index.js";

const member = { tenantId: "t1", actorId: "u1", role: "member" };
const admin = { tenantId: "t1", actorId: "adm1", role: "tenant_admin" };
const fin = { tenantId: "t1", actorId: "fin1", role: "finance_manager" };
const root = { tenantId: "t1", actorId: "root1", role: "super_admin" };
// ১ USD = ১২০ BDT (যুক্তিসংগত হার, port থেকে)
const ratePort = async ({ fromCurrency, toCurrency }) => {
  if (fromCurrency === "USD" && toCurrency === "BDT")
    return { verified: true, fromCurrency, toCurrency,
      rateNumerator: 120, rateDenominator: 1, sourceRef: "test-rate-book" };
  if (fromCurrency === "BDT" && toCurrency === "USD")
    return { verified: true, fromCurrency, toCurrency,
      rateNumerator: 1, rateDenominator: 120, sourceRef: "test-rate-book" };
  return { verified: false };
};
const enable = (s, codes = ["BDT", "USD", "JPY", "KWD"]) =>
  s.updateSettings(admin, { enabledCurrencies: codes,
    defaultCurrency: "BDT", expectedVersion: 0, reason: "চালু করা হলো" });

test("নিবন্ধন: ২১ মুদ্রা, exponent JPY ০, BDT ২, KWD ৩, নাম দুই ভাষায়", () => {
  const s = new CurrencyService();
  const reg = s.registry(member);
  assert.equal(reg.total, 21);
  const by = Object.fromEntries(reg.currencies.map((c) => [c.code, c]));
  assert.equal(by.JPY.exponent, 0); assert.equal(by.KRW.exponent, 0);
  assert.equal(by.BDT.exponent, 2); assert.equal(by.USD.exponent, 2);
  assert.equal(by.KWD.exponent, 3); assert.equal(by.BHD.exponent, 3);
  assert.equal(by.BDT.nameBn, "বাংলাদেশি টাকা");
  assert.equal(by.BDT.enabled, true); assert.equal(by.BDT.isDefault, true);
  assert.equal(by.USD.enabled, false);
  assert.equal(CURRENCY_REGISTRY.length, 21);
});

test("প্রদর্শন: বাংলা অঙ্ক ও লাখ-দল, ইংরেজিতে হাজার-দল", () => {
  assert.deepEqual(formatBoth({ amountMinor: 123456789, currency: "BDT" }),
    { bn: "১২,৩৪,৫৬৭.৮৯৳", en: "৳1,234,567.89" });
  assert.equal(formatMoney({ amountMinor: 100000000, currency: "BDT" }, "bn"),
    "১০,০০,০০০.০০৳");
  assert.equal(formatMoney({ amountMinor: 5, currency: "USD" }, "en"), "$0.05");
  assert.equal(formatMoney({ amountMinor: 0, currency: "BDT" }, "bn"), "০.০০৳");
});

test("প্রদর্শন: শূন্য ও তিন দশমিকের মুদ্রা, ঋণাত্মক ফেরত", () => {
  assert.deepEqual(formatBoth({ amountMinor: 123456, currency: "JPY" }),
    { bn: "১,২৩,৪৫৬¥", en: "¥123,456" });
  assert.deepEqual(formatBoth({ amountMinor: 1234567, currency: "KWD" }),
    { bn: "১,২৩৪.৫৬৭ KWD", en: "KWD 1,234.567" });
  assert.deepEqual(formatBoth({ amountMinor: -123456, currency: "BDT" }),
    { bn: "-১,২৩৪.৫৬৳", en: "-৳1,234.56" });
});

test("লেখা থেকে পড়া: বাংলা অঙ্ক চলে, অতিরিক্ত ঘর নীরবে গোল নয়", () => {
  assert.deepEqual(parseMoney("১২৩৪.৫৬", "BDT"),
    { amountMinor: 123456, currency: "BDT" });
  assert.deepEqual(parseMoney("-0.05", "USD"),
    { amountMinor: -5, currency: "USD" });
  assert.deepEqual(parseMoney("1234.567", "KWD"),
    { amountMinor: 1234567, currency: "KWD" });
  assert.throws(() => parseMoney("1.234", "BDT"), (e) => e.code === "VALIDATION");
  assert.throws(() => parseMoney("100.5", "JPY"), (e) => e.code === "VALIDATION");
  assert.throws(() => parseMoney("1,234.56", "BDT"), (e) => e.code === "VALIDATION");
  assert.throws(() => parseMoney("abc", "BDT"), (e) => e.code === "VALIDATION");
});

test("যোগ-বিয়োগ একই মুদ্রায়; ভিন্ন মুদ্রা আটকায়", () => {
  assert.deepEqual(addMoney({ amountMinor: 100, currency: "BDT" },
    { amountMinor: 250, currency: "BDT" }),
    { amountMinor: 350, currency: "BDT" });
  assert.deepEqual(subtractMoney({ amountMinor: 100, currency: "BDT" },
    { amountMinor: 250, currency: "BDT" }),
    { amountMinor: -150, currency: "BDT" });
  assert.throws(() => addMoney({ amountMinor: 100, currency: "BDT" },
    { amountMinor: 100, currency: "USD" }),
    (e) => e.code === "CURRENCY_MISMATCH" && e.status === 422);
  assert.throws(() => subtractMoney({ amountMinor: 100, currency: "JPY" },
    { amountMinor: 100, currency: "BDT" }),
    (e) => e.code === "CURRENCY_MISMATCH");
});

test("ভগ্নাংশ পরিমাণ ও অজানা মুদ্রা প্রত্যাখ্যাত", () => {
  assert.throws(() => addMoney({ amountMinor: 10.5, currency: "BDT" },
    { amountMinor: 1, currency: "BDT" }), (e) => e.code === "VALIDATION");
  assert.throws(() => formatMoney({ amountMinor: 100, currency: "XXX" }),
    (e) => e.code === "UNKNOWN_CURRENCY");
  assert.throws(() => formatMoney({ amountMinor: 100, currency: "bdt" }),
    (e) => e.code === "VALIDATION");
  assert.throws(() => formatMoney({ amountMinor: 100 }),
    (e) => e.code === "VALIDATION");
});

test("শতাংশে গোলকরণ স্পষ্ট: half_up, half_even, floor, ceil, truncate", () => {
  const m = { amountMinor: 101, currency: "BDT" }; // ৫০% = ৫০.৫
  assert.equal(percentMoney(m, 5000, "half_up").amountMinor, 51);
  assert.equal(percentMoney(m, 5000, "half_even").amountMinor, 50);
  assert.equal(percentMoney(m, 5000, "floor").amountMinor, 50);
  assert.equal(percentMoney(m, 5000, "ceil").amountMinor, 51);
  assert.equal(percentMoney(m, 5000, "truncate").amountMinor, 50);
  assert.equal(percentMoney({ amountMinor: 103, currency: "BDT" },
    5000, "half_even").amountMinor, 52); // ৫১.৫ -> জোড় ৫২
  const r = percentMoney(m, 5000, "half_up");
  assert.equal(r.rounding, "half_up"); assert.equal(r.roundingApplied, true);
  assert.throws(() => percentMoney(m, 5000),
    (e) => e.code === "ROUNDING_REQUIRED");
  assert.throws(() => percentMoney(m, 5000, "bankers"),
    (e) => e.code === "ROUNDING_REQUIRED");
});

test("ভাগে গোলকরণ ও ঋণাত্মকে floor/truncate আলাদা", () => {
  const m = { amountMinor: -101, currency: "BDT" };
  assert.equal(divideMoney(m, 2, "floor").amountMinor, -51);
  assert.equal(divideMoney(m, 2, "truncate").amountMinor, -50);
  assert.equal(divideMoney(m, 2, "ceil").amountMinor, -50);
  assert.equal(divideMoney(m, 2, "half_up").amountMinor, -51);
  assert.throws(() => divideMoney(m, 0, "floor"),
    (e) => e.code === "VALIDATION");
});

test("allocate: অংশের যোগ হুবহু মূল, অবশিষ্ট প্রথম অংশে", () => {
  const a = allocateMoney({ amountMinor: 100, currency: "BDT" }, 3);
  assert.deepEqual(a.shares.map((x) => x.amountMinor), [34, 33, 33]);
  assert.equal(a.shares.reduce((s, x) => s + x.amountMinor, 0), 100);
  const neg = allocateMoney({ amountMinor: -100, currency: "BDT" }, 3);
  assert.deepEqual(neg.shares.map((x) => x.amountMinor), [-34, -33, -33]);
  assert.equal(neg.remainderRule, "first_parts_get_one_extra_minor_unit");
});

test("বড় পরিমাণে নির্ভুলতা, সীমা পেরোলে overflow থামে", () => {
  const big = { amountMinor: 999_999_999_999_999, currency: "BDT" };
  assert.equal(formatMoney(big, "en"), "৳9,999,999,999,999.99");
  assert.throws(() => addMoney(big, { amountMinor: 2, currency: "BDT" }),
    (e) => e.code === "AMOUNT_OVERFLOW");
});

test("সেটিংস: চালু তালিকা ও মূল মুদ্রা, সংস্করণ মিলিয়ে", () => {
  const s = new CurrencyService();
  assert.deepEqual(s.getSettings(member).settings,
    { enabledCurrencies: ["BDT"], defaultCurrency: "BDT", version: 0 });
  const done = enable(s);
  assert.equal(done.settings.version, 1);
  assert.deepEqual(done.settings.enabledCurrencies,
    ["BDT", "JPY", "KWD", "USD"]);
  assert.throws(() => enable(s), (e) => e.code === "VERSION_CONFLICT");
  assert.throws(() => s.updateSettings(admin,
    { enabledCurrencies: ["USD"], defaultCurrency: "BDT",
      expectedVersion: 1, reason: "ভুল" }), (e) => e.code === "VALIDATION");
  assert.throws(() => s.updateSettings(member,
    { enabledCurrencies: ["BDT"], defaultCurrency: "BDT",
      expectedVersion: 1, reason: "সদস্য" }), (e) => e.code === "FORBIDDEN");
});

test("port অসংযুক্ত হলে হার ও রূপান্তর সৎ unknown, ভুয়া হার নয়", async () => {
  const s = new CurrencyService(); enable(s);
  const rate = await s.rate(member,
    { fromCurrency: "USD", toCurrency: "BDT" });
  assert.equal(rate.known, false); assert.equal(rate.rate, null);
  assert.equal(rate.unknownReason, "port_unbound");
  const q = await s.convert(member, { amountMinor: 10000,
    fromCurrency: "USD", toCurrency: "BDT", rounding: "half_up" });
  assert.equal(q.known, false); assert.equal(q.convertedMinor, null);
  assert.equal(q.rate, null); assert.equal(q.sourceRef, null);
  assert.equal(q.labels.to, null); assert.equal(q.quoteOnly, true);
  assert.equal(s.summary(member).unknownQuoteCount, 1);
});

test("port থেকে হারে রূপান্তর হাতে মেলানো, উৎস ও অবশিষ্টসহ", async () => {
  const s = new CurrencyService({ exchangeRatePort: ratePort }); enable(s);
  const q = await s.convert(member, { amountMinor: 10000, // $১০০.০০
    fromCurrency: "USD", toCurrency: "BDT", rounding: "half_up" });
  assert.equal(q.known, true);
  assert.equal(q.convertedMinor, 1_200_000); // $100 * 120 = 12,000.00 BDT
  assert.deepEqual(q.rate, { numerator: 120, denominator: 1 });
  assert.equal(q.sourceRef, "test-rate-book");
  assert.equal(q.roundingApplied, false);
  assert.equal(q.labels.to.en, "৳12,000.00");
});

test("রূপান্তরে গোলকরণ নিয়ম অনুযায়ী বদলায়, অবশিষ্ট দেখা যায়", async () => {
  const s = new CurrencyService({ exchangeRatePort: ratePort }); enable(s);
  // ৬০ পয়সা = ০.৬০ BDT; /১২০ = ০.৫ সেন্ট
  const up = await s.convert(member, { amountMinor: 60,
    fromCurrency: "BDT", toCurrency: "USD", rounding: "half_up" });
  assert.equal(up.convertedMinor, 1); assert.equal(up.roundingApplied, true);
  const even = await s.convert(member, { amountMinor: 60,
    fromCurrency: "BDT", toCurrency: "USD", rounding: "half_even" });
  assert.equal(even.convertedMinor, 0);
  const trunc = await s.convert(member, { amountMinor: 60,
    fromCurrency: "BDT", toCurrency: "USD", rounding: "truncate" });
  assert.equal(trunc.convertedMinor, 0);
  assert.equal(trunc.remainderDenominator, 12000);
});

test("একই মুদ্রায় রূপান্তর পরিচয় ১/১, উৎস identity লেখা", async () => {
  const s = new CurrencyService(); // port নেই তবু পরিচয় সত্য
  const q = await s.convert(member, { amountMinor: 12345,
    fromCurrency: "BDT", toCurrency: "BDT", rounding: "floor" });
  assert.equal(q.known, true); assert.equal(q.convertedMinor, 12345);
  assert.deepEqual(q.rate, { numerator: 1, denominator: 1 });
  assert.equal(q.sourceRef, "identity");
});

test("ভিন্ন exponent-এ রূপান্তর: JPY (০) থেকে BDT (২)", async () => {
  const port = async ({ fromCurrency, toCurrency }) =>
    ({ verified: true, fromCurrency, toCurrency, rateNumerator: 4,
      rateDenominator: 5, sourceRef: "book" }); // ১ JPY = ০.৮ BDT
  const s = new CurrencyService({ exchangeRatePort: port }); enable(s);
  const q = await s.convert(member, { amountMinor: 1000,
    fromCurrency: "JPY", toCurrency: "BDT", rounding: "half_up" });
  assert.equal(q.convertedMinor, 80000); // ১০০০*০.৮=৮০০.০০ BDT
});

test("চালু নেই এমন মুদ্রায় রূপান্তর আটকায়", async () => {
  const s = new CurrencyService({ exchangeRatePort: ratePort });
  await assert.rejects(() => s.convert(member, { amountMinor: 100,
    fromCurrency: "USD", toCurrency: "BDT", rounding: "half_up" }),
    (e) => e.code === "CURRENCY_NOT_ENABLED" && e.status === 422);
  await assert.rejects(() => s.rate(member,
    { fromCurrency: "BDT", toCurrency: "EUR" }),
    (e) => e.code === "CURRENCY_NOT_ENABLED");
});

test("গোলকরণ না দিলে রূপান্তর হয় না", async () => {
  const s = new CurrencyService({ exchangeRatePort: ratePort }); enable(s);
  await assert.rejects(() => s.convert(member, { amountMinor: 100,
    fromCurrency: "USD", toCurrency: "BDT" }),
    (e) => e.code === "ROUNDING_REQUIRED");
  assert.equal(s.summary(member).quoteCount, 0);
});

test("দ্বৈত রূপান্তর idempotency: একই উদ্ধৃতি, ভিন্ন অনুরোধে দ্বন্দ্ব", async () => {
  let calls = 0;
  const port = async (x) => { calls++; return ratePort(x); };
  const s = new CurrencyService({ exchangeRatePort: port }); enable(s);
  const body = { amountMinor: 10000, fromCurrency: "USD",
    toCurrency: "BDT", rounding: "half_up", idempotencyKey: "k1" };
  const first = await s.convert(member, body);
  const again = await s.convert(member, body);
  assert.equal(again.quoteRef, first.quoteRef);
  assert.equal(again.duplicate, true); assert.equal(calls, 1);
  await assert.rejects(() => s.convert(member,
    { ...body, amountMinor: 5 }),
    (e) => e.code === "IDEMPOTENCY_CONFLICT");
});

test("calculate পথ: যোগ, শতাংশ, allocate লেবেলসহ", () => {
  const s = new CurrencyService();
  const add = s.calculate(member, { operation: "add",
    left: { amountMinor: 100, currency: "BDT" },
    right: { amountMinor: 23, currency: "BDT" } });
  assert.equal(add.result.amountMinor, 123);
  assert.equal(add.labels.bn, "১.২৩৳");
  const alloc = s.calculate(member, { operation: "allocate",
    amount: { amountMinor: 100, currency: "BDT" }, parts: 3 });
  assert.equal(alloc.shareLabels.length, 3);
  assert.throws(() => s.calculate(member, { operation: "multiply" }),
    (e) => e.code === "VALIDATION");
});

test("পর্দা: মোবাইল-প্রথম, এক বদল, নমুনা ও unknown সৎ লেখা", async () => {
  const s = new CurrencyService(); enable(s);
  await s.convert(member, { amountMinor: 10000, fromCurrency: "USD",
    toCurrency: "BDT", rounding: "half_up" });
  const bn = currencyScreen({ summary: s.summary(member) }, "bn");
  assert.equal(bn.layout, "mobile-first");
  assert.equal(bn.languageToggle.count, 1);
  assert.equal(bn.headline, "মুদ্রা");
  assert.equal(bn.quote.known, false);
  assert.match(bn.quote.knownLabel, /জানা নেই/);
  assert.equal(bn.quote.toLabel, null);
  const bdt = bn.rows.find((r) => r.code === "BDT");
  assert.equal(bdt.sample, "১,২৩৪.৫৬৳");
  const en = currencyScreen({ summary: s.summary(member) }, "en");
  assert.equal(en.headline, "Currency");
  assert.match(en.quote.knownLabel, /unknown/);
  const empty = currencyScreen({ summary: new CurrencyService()
    .summary(member) }, "bn");
  assert.match(empty.emptyLabel, /হয়নি/);
});

test("পথ-কারখানা: ১২ পথ, পর্দাসহ উত্তর, ত্রুটি দুই ভাষায়", async () => {
  const s = new CurrencyService({ exchangeRatePort: ratePort });
  const handle = createCurrencyRoutes(s);
  assert.equal(CURRENCY_ROUTES.length, 12);
  const put = await handle({ method: "PUT",
    path: "/api/platform/currency/settings", actor: admin,
    body: { enabledCurrencies: ["BDT", "USD"], defaultCurrency: "BDT",
      expectedVersion: 0, reason: "চালু" } });
  assert.equal(put.status, 200);
  const conv = await handle({ method: "POST",
    path: "/api/platform/currency/convert", actor: member,
    query: { locale: "en" },
    body: { amountMinor: 10000, fromCurrency: "USD",
      toCurrency: "BDT", rounding: "half_up" } });
  assert.equal(conv.status, 201);
  assert.equal(conv.body.convertedMinor, 1_200_000);
  assert.equal(conv.body.screen.headline, "Currency");
  const bad = await handle({ method: "POST",
    path: "/api/platform/currency/convert", actor: member,
    body: { amountMinor: 1, fromCurrency: "USD", toCurrency: "BDT" } });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.code, "ROUNDING_REQUIRED");
  assert.ok(bad.body.error.messages.bn && bad.body.error.messages.en);
  const nf = await handle({ method: "GET", path: "/api/nope", actor: member });
  assert.equal(nf.status, 404);
  const mm = await handle({ method: "DELETE",
    path: "/api/platform/currency/registry", actor: member });
  assert.equal(mm.status, 405);
});

test("kill-switch: নতুন উদ্ধৃতি বন্ধ, কড়া করা ও প্রদর্শন চলে", async () => {
  const s = new CurrencyService({ writesEnabled: false,
    exchangeRatePort: ratePort });
  await assert.rejects(() => s.convert(member, { amountMinor: 100,
    fromCurrency: "BDT", toCurrency: "BDT", rounding: "floor" }),
    (e) => e.code === "MODULE_DISABLED" && e.status === 503);
  assert.equal(s.format(member, { amountMinor: 100, currency: "BDT" })
    .labels.en, "৳1.00");
  assert.throws(() => s.updateSettings(admin,
    { enabledCurrencies: ["BDT", "USD"], defaultCurrency: "BDT",
      expectedVersion: 0, reason: "শিথিল" }),
    (e) => e.code === "MODULE_DISABLED");
  const tight = s.updateSettings(admin,
    { enabledCurrencies: ["BDT"], defaultCurrency: "BDT",
      expectedVersion: 0, reason: "কড়া" });
  assert.equal(tight.settings.version, 1);
});

test("মাইগ্রেশন: ৩ টেবিলে RLS, down-এ DROP, সময়-কলাম নেই", () => {
  const up = readFileSync(new URL(
    "../migrations/0001_currency.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_currency.down.sql", import.meta.url), "utf8");
  for (const t of ["currency_tenant_settings",
    "currency_conversion_quotes", "currency_audit"]) {
    assert.match(up, new RegExp(`CREATE TABLE ${t}`));
    assert.match(up, new RegExp(
      `ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`));
    assert.match(up, new RegExp(
      `ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`));
    assert.match(down, new RegExp(`DROP TABLE IF EXISTS ${t}`));
  }
  assert.doesNotMatch(up, /timestamptz|timestamp|created_at|now\(\)/);
  assert.match(up, /NOT applied to any live database/);
  assert.match(up, /converted_minor IS NULL/);
});

test("অডিট ও পরিসংখ্যান: আসল গণনা, ০/০/০", async () => {
  const s = new CurrencyService({ exchangeRatePort: ratePort }); enable(s);
  await s.convert(member, { amountMinor: 10000, fromCurrency: "USD",
    toCurrency: "BDT", rounding: "half_up" });
  await s.convert(member, { amountMinor: 10000, fromCurrency: "JPY",
    toCurrency: "BDT", rounding: "half_up" }); // port জানে না
  const stats = s.stats(root);
  assert.equal(stats.quotes, 2); assert.equal(stats.knownQuotes, 1);
  assert.equal(stats.unknownQuotes, 1);
  assert.equal(stats.customers, 0); assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  const audit = s.auditTrail(fin);
  assert.equal(audit.auditChain, false);
  assert.ok(audit.audit.some((r) => r.outcome === "unknown:rate_unknown"));
  assert.throws(() => s.stats(member), (e) => e.code === "FORBIDDEN");
  assert.equal(errorMessages("CURRENCY_MISMATCH").en.length > 0, true);
});

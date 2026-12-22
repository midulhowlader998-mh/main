import { test } from "node:test";
import assert from "node:assert/strict";
import { CurrencyService, createCurrencyRoutes } from "../index.js";

const member = { tenantId: "t1", actorId: "u1", role: "member" };
const admin = { tenantId: "t1", actorId: "adm1", role: "tenant_admin" };
const fin = { tenantId: "t1", actorId: "fin1", role: "finance_manager" };
const other = { tenantId: "t2", actorId: "u9", role: "member" };
const otherFin = { tenantId: "t2", actorId: "fin9", role: "finance_manager" };
const enable = (s, actor = admin) => s.updateSettings(actor,
  { enabledCurrencies: ["BDT", "USD"], defaultCurrency: "BDT",
    expectedVersion: 0, reason: "চালু" });
const goodPort = async ({ fromCurrency, toCurrency }) =>
  ({ verified: true, fromCurrency, toCurrency, rateNumerator: 120,
    rateDenominator: 1, sourceRef: "book" });

test("দেহে হার বা রূপান্তরিত পরিমাণ পাঠানোই যায় না", async () => {
  const s = new CurrencyService({ exchangeRatePort: goodPort }); enable(s);
  for (const field of ["rate", "exchangeRate", "rateNumerator",
    "convertedMinor", "priceMinor", "payableMinor", "verified",
    "sourceRef", "exponent", "known"]) {
    await assert.rejects(() => s.convert(member,
      { amountMinor: 100, fromCurrency: "USD", toCurrency: "BDT",
        rounding: "half_up", [field]: 1 }),
      (e) => e.code === "FORBIDDEN_FIELD", field);
  }
  assert.equal(s.summary(member).quoteCount, 0);
});

test("দেহে ভাড়াটে/ভূমিকা দাবি চলে না", async () => {
  const s = new CurrencyService(); enable(s);
  for (const field of ["tenantId", "actorId", "role", "isAdmin",
    "superAdmin"]) {
    await assert.rejects(() => s.convert(member,
      { amountMinor: 100, fromCurrency: "BDT", toCurrency: "BDT",
        rounding: "floor", [field]: "t2" }),
      (e) => e.code === "FORBIDDEN_FIELD", field);
  }
  assert.throws(() => s.updateSettings(admin,
    { enabledCurrencies: ["BDT"], defaultCurrency: "BDT",
      expectedVersion: 1, reason: "x", tenantId: "t2" }),
    (e) => e.code === "FORBIDDEN_FIELD");
});

test("মুদ্রা বদলে কম মূল্য নয়: উদ্ধৃতি পরিশোধযোগ্য নয়, হার port-এর", async () => {
  const s = new CurrencyService({ exchangeRatePort: goodPort }); enable(s);
  const q = await s.convert(member, { amountMinor: 100,
    fromCurrency: "USD", toCurrency: "BDT", rounding: "half_up" });
  assert.equal(q.quoteOnly, true);
  assert.equal("payableMinor" in q, false);
  assert.equal(q.convertedMinor, 12000); // $১.০০ * ১২০
});

test("ছদ্মবেশী port উত্তর unknown: অন্য জোড়া, unverified, ভগ্নাংশ হার", async () => {
  const cases = [
    async () => ({ verified: true, fromCurrency: "EUR",
      toCurrency: "BDT", rateNumerator: 1, rateDenominator: 1,
      sourceRef: "x" }),
    async ({ fromCurrency, toCurrency }) => ({ verified: false,
      fromCurrency, toCurrency, rateNumerator: 1, rateDenominator: 1,
      sourceRef: "x" }),
    async ({ fromCurrency, toCurrency }) => ({ verified: true,
      fromCurrency, toCurrency, rateNumerator: 1.5, rateDenominator: 1,
      sourceRef: "x" }),
    async ({ fromCurrency, toCurrency }) => ({ verified: true,
      fromCurrency, toCurrency, rateNumerator: 0, rateDenominator: 1,
      sourceRef: "x" }),
    async ({ fromCurrency, toCurrency }) => ({ verified: true,
      fromCurrency, toCurrency, rateNumerator: 120, rateDenominator: 1 }),
    async ({ fromCurrency, toCurrency }) => ({ verified: true,
      tenantId: "t2", fromCurrency, toCurrency, rateNumerator: 120,
      rateDenominator: 1, sourceRef: "x" }),
    async () => { throw new Error("down"); },
  ];
  for (const port of cases) {
    const s = new CurrencyService({ exchangeRatePort: port }); enable(s);
    const q = await s.convert(member, { amountMinor: 10000,
      fromCurrency: "USD", toCurrency: "BDT", rounding: "half_up" });
    assert.equal(q.known, false);
    assert.equal(q.convertedMinor, null);
    assert.equal(q.rate, null);
  }
});

test("অন্য ভাড়াটের সেটিংস ও উদ্ধৃতি দেখা যায় না", async () => {
  const s = new CurrencyService({ exchangeRatePort: goodPort }); enable(s);
  await s.convert(member, { amountMinor: 10000, fromCurrency: "USD",
    toCurrency: "BDT", rounding: "half_up" });
  assert.deepEqual(s.getSettings(other).settings.enabledCurrencies, ["BDT"]);
  assert.equal(s.summary(other).quoteCount, 0);
  assert.equal(s.listQuotes(otherFin).total, 0);
  assert.equal(s.auditTrail(otherFin).total, 0);
  await assert.rejects(() => s.convert(other, { amountMinor: 100,
    fromCurrency: "USD", toCurrency: "BDT", rounding: "half_up" }),
    (e) => e.code === "CURRENCY_NOT_ENABLED");
});

test("ভূমিকা: সদস্য সেটিংস/অডিট/তালিকা পারেন না, ভাঙা পরিচয় বাতিল", () => {
  const s = new CurrencyService(); enable(s);
  assert.throws(() => s.listQuotes(member), (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.auditTrail(admin), (e) => e.code === "FORBIDDEN");
  assert.equal(s.listQuotes(fin).total, 0);
  for (const bad of [null, {}, { tenantId: "t1" },
    { tenantId: "t1", actorId: "u1", role: "student" },
    { tenantId: "<script>", actorId: "u1", role: "member" },
    { tenantId: "t1", actorId: "u1", role: "super_admin " }]) {
    assert.throws(() => s.registry(bad), (e) => e.code === "FORBIDDEN");
  }
});

test("নিজের মুদ্রা বানানো বা exponent বদলানো যায় না", () => {
  const s = new CurrencyService();
  assert.throws(() => s.updateSettings(admin,
    { enabledCurrencies: ["BDT", "XXX"], defaultCurrency: "BDT",
      expectedVersion: 0, reason: "নিজের মুদ্রা" }),
    (e) => e.code === "UNKNOWN_CURRENCY");
  assert.throws(() => s.updateSettings(admin,
    { enabledCurrencies: ["BDT"], defaultCurrency: "BDT",
      expectedVersion: 0, reason: "x", exponent: 0 }),
    (e) => e.code === "FORBIDDEN_FIELD");
  assert.throws(() => s.format(member,
    { amountMinor: 100, currency: "BDT", symbol: "FREE" }),
    (e) => e.code === "FORBIDDEN_FIELD");
});

test("সেটিংস বদল কারণ ও অডিট ছাড়া নয়, পুরোনো সংস্করণে নয়", () => {
  const s = new CurrencyService();
  assert.throws(() => s.updateSettings(admin,
    { enabledCurrencies: ["BDT", "USD"], defaultCurrency: "BDT",
      expectedVersion: 0 }),
    (e) => e.code === "VALIDATION");
  enable(s);
  assert.throws(() => s.updateSettings(admin,
    { enabledCurrencies: ["BDT"], defaultCurrency: "BDT",
      expectedVersion: 0, reason: "পুরোনো" }),
    (e) => e.code === "VERSION_CONFLICT");
  assert.equal(s.getSettings(member).settings.version, 1);
  const audit = s.auditTrail(fin);
  assert.ok(audit.audit.some((r) => r.action === "settings.update"));
});

test("একসঙ্গে দুই রূপান্তরে একই চাবি দ্বিগুণ উদ্ধৃতি বানায় না", async () => {
  let release;
  const port = () => new Promise((res) => { release = () =>
    res({ verified: true, fromCurrency: "USD", toCurrency: "BDT",
      rateNumerator: 120, rateDenominator: 1, sourceRef: "book" }); });
  const s = new CurrencyService({ exchangeRatePort: port }); enable(s);
  const body = { amountMinor: 100, fromCurrency: "USD",
    toCurrency: "BDT", rounding: "half_up", idempotencyKey: "same" };
  const first = s.convert(member, body);
  await assert.rejects(() => s.convert(member, body),
    (e) => e.code === "IDEMPOTENCY_CONFLICT");
  release();
  const done = await first;
  assert.equal(done.known, true);
  assert.equal(s.listQuotes(fin).total, 1);
});

test("পথে সরাসরি আক্রমণ: দেহে হার, অন্য ভূমিকা, অজানা পথ", async () => {
  const s = new CurrencyService({ exchangeRatePort: goodPort });
  const handle = createCurrencyRoutes(s);
  await handle({ method: "PUT", path: "/api/platform/currency/settings",
    actor: admin, body: { enabledCurrencies: ["BDT", "USD"],
      defaultCurrency: "BDT", expectedVersion: 0, reason: "চালু" } });
  const forged = await handle({ method: "POST",
    path: "/api/platform/currency/convert", actor: member,
    body: { amountMinor: 10000, fromCurrency: "USD", toCurrency: "BDT",
      rounding: "half_up", rateNumerator: 1, rateDenominator: 1000 } });
  assert.equal(forged.status, 400);
  assert.equal(forged.body.error.code, "FORBIDDEN_FIELD");
  const stats = await handle({ method: "GET",
    path: "/api/admin/platform/currency/stats", actor: member });
  assert.equal(stats.status, 403);
  const visitor = await handle({ method: "GET",
    path: "/api/platform/currency/registry", actor: {} });
  assert.equal(visitor.status, 403);
});

test("অজানা হারে পর্দায় বানানো সংখ্যা নেই", async () => {
  const s = new CurrencyService(); enable(s);
  const handle = createCurrencyRoutes(s);
  const res = await handle({ method: "POST",
    path: "/api/platform/currency/convert", actor: member,
    body: { amountMinor: 10000, fromCurrency: "USD",
      toCurrency: "BDT", rounding: "half_up" } });
  assert.equal(res.status, 201);
  assert.equal(res.body.known, false);
  assert.equal(res.body.screen.quote.toLabel, null);
  assert.match(res.body.screen.quote.knownLabel, /জানা নেই/);
});

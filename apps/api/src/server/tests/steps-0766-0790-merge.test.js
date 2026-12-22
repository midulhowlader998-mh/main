/**
 * Steps 766-790 coordinator merge regression: cost
 * control, language RTL, currency, country payments,
 * legal pages — 69 operations mounted once under
 * platform, membership and child-safety age
 * band/class re-read per request (unknown age is
 * never proven adult), staff grant absent = denied
 * (no tenant user is an ops_manager, super_admin,
 * translator, reviewer, finance_manager or
 * payments_manager; budget proposal/approval,
 * translation submit/review, locale status, quote
 * list, country method configuration, legal version
 * work and audit/stats all refuse tenant users), no
 * audit sink port exists in these modules (internal
 * append-only audit, auditChain false), and
 * usage/notification/enforcement, exchange-rate and
 * provider/licence/KYC/age ports honestly unbound
 * (spend unknown with null amounts, nothing sent or
 * applied, only bn/en live with ar/ur/fa/he planned
 * RTL, rates known false with null rate quoteOnly,
 * no country method enabled and nothing paid, no
 * legal page published with legalAdvice and
 * lawyerReviewProven false). Exact, parameter-pattern
 * and literal/parameter overlap collisions against
 * the live surface and internally were counted zero,
 * so no family needed a prefix. Every assertion runs
 * over real HTTP through createWiredApp, in-memory;
 * live PostgreSQL migration/RLS is NOT proven here.
 * Customers 0, revenue 0, pilot 0.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import {
  COST_CONTROL_ROUTE_PERMISSIONS,
  LANGUAGE_RTL_ROUTE_PERMISSIONS,
  CURRENCY_ROUTE_PERMISSIONS,
  COUNTRY_PAYMENTS_ROUTE_PERMISSIONS,
  LEGAL_PAGES_ROUTE_PERMISSIONS,
} from "../wiring-steps-0766-0790.js";

const PW = "correct-horse-9";

class Client {
  constructor(base) { this.base = base; this.cookies = new Map(); }
  async req(method, path, { body, headers = {} } = {}) {
    const h = { ...headers };
    if (this.cookies.size)
      h.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    if (!["GET", "HEAD"].includes(method)) {
      const token = [...this.cookies].find(([k]) => k.endsWith("csrf"))?.[1];
      if (token) h["x-csrf-token"] = token;
    }
    if (body !== undefined) h["content-type"] = "application/json";
    const res = await fetch(`${this.base}${path}`, {
      method, headers: h, redirect: "manual",
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const sc of res.headers.getSetCookie()) {
      const [pair] = sc.split(";");
      const eq = pair.indexOf("=");
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (value === "" || /max-age=0/i.test(sc)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const json = await res.json().catch(() => null);
    return { status: res.status, json, data: json?.data,
      error: json?.error, headers: res.headers };
  }
  get(p, o) { return this.req("GET", p, o); }
  post(p, b = {}, o) { return this.req("POST", p, { body: b, ...o }); }
  put(p, b = {}, o) { return this.req("PUT", p, { body: b, ...o }); }
  patch(p, b = {}, o) { return this.req("PATCH", p, { body: b, ...o }); }
}

async function makeUser(base, handle) {
  const client = new Client(base);
  const reg = await client.post("/api/v1/auth/register", {
    email: `${handle}@example.com`, handle, displayName: handle,
    password: PW, dateOfBirth: "2000-01-15",
    termsAccepted: true, termsVersion: "v1",
  });
  assert.equal(reg.status, 202, JSON.stringify(reg.json));
  const login = await client.post("/api/v1/auth/login", {
    email: `${handle}@example.com`, password: PW,
    dateOfBirth: "2000-01-15", termsAccepted: true, termsVersion: "v1",
  });
  assert.equal(login.status, 200, JSON.stringify(login.json));
  return { client, id: login.data.accountId };
}

async function makeTenant(user, slug) {
  const created = await user.client.post("/api/v1/tenants", {
    slug, kind: "school", displayName: slug,
    idempotencyKey: `tenant-create-${slug}`,
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  return created.data;
}

async function addMember(owner, tenant, user, role) {
  const invited = await owner.client.post(
    `/api/v1/tenants/${tenant.id}/members`,
    { accountId: user.id, role });
  assert.equal(invited.status, 202, JSON.stringify(invited.json));
  const accepted = await user.client.post(
    `/api/v1/tenants/invites/${invited.data.id}/accept`, {});
  assert.equal(accepted.status, 201, JSON.stringify(accepted.json));
  const ctx = await user.client.post("/api/v1/tenants/context",
    { tenantId: tenant.id });
  assert.equal(ctx.status, 200, JSON.stringify(ctx.json));
}



const ALL = [
  ...Object.entries(COST_CONTROL_ROUTE_PERMISSIONS),
  ...Object.entries(LANGUAGE_RTL_ROUTE_PERMISSIONS),
  ...Object.entries(CURRENCY_ROUTE_PERMISSIONS),
  ...Object.entries(COUNTRY_PAYMENTS_ROUTE_PERMISSIONS),
  ...Object.entries(LEGAL_PAGES_ROUTE_PERMISSIONS),
].map(([key, permission]) => {
  const [method, path] = key.split(" ");
  return [method, path, permission];
});

test("766-790 routes mounted once with exact gates; anonymous refused", async () => {
  assert.equal(
    Object.keys(COST_CONTROL_ROUTE_PERMISSIONS).length, 13);
  assert.equal(
    Object.keys(LANGUAGE_RTL_ROUTE_PERMISSIONS).length, 17);
  assert.equal(
    Object.keys(CURRENCY_ROUTE_PERMISSIONS).length, 12);
  assert.equal(
    Object.keys(COUNTRY_PAYMENTS_ROUTE_PERMISSIONS).length, 10);
  assert.equal(
    Object.keys(LEGAL_PAGES_ROUTE_PERMISSIONS).length, 17);
  assert.equal(new Set(ALL.map(([m, p]) => `${m} ${p}`)).size, 69);
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const list = app.router.list();
    for (const [method, path, permission] of ALL) {
      const rows = list.filter(
        (r) => r.method === method && r.path === path);
      assert.equal(rows.length, 1, `${method} ${path}`);
      assert.equal(rows[0].permission, permission, `${method} ${path}`);
      assert.equal(permission, "tenant.resource.read",
        `${method} ${path}`);
    }
    const summary = app.registry.summary();
    assert.ok(summary.wired.includes("platform"), "platform");
    for (const phantom of ["cost-control", "language-rtl",
      "currency", "country-payments", "legal-pages"])
      assert.ok(!summary.wired.includes(phantom), phantom);
    assert.deepEqual(summary.noEntry, []);
    assert.equal(summary.discovered, 49); // no new top-level module
    assert.equal(app.router.size, 3804); // +32 steps 991-1000, +86 steps 966-990, +115 steps 941-965, +120 steps 916-940, +106 steps 891-915, +94 steps 866-890, +98 steps 841-865, +96 steps 816-840, +93 steps 791-815, 2895 + 69
    assert.deepEqual(ALL.filter(([m]) => m === "DELETE"), []);

    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const anon = new Client(base);
    for (const [method, path] of ALL) {
      const concrete = path.replace(/:[A-Za-z]+/g, "x");
      const res = await anon.req(method, concrete,
        { body: method === "GET" ? undefined : {} });
      assert.equal(res.status, 401, `${method} ${path}: ${res.status}`);
    }
    assert.deepEqual(app.services.costControlWiring.portsBound,
      { usagePort: false, notificationPort: false,
        enforcementPort: false, opsManager: false,
        superAdmin: false, staffGrant: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.languageRtlWiring.portsBound,
      { rtlLive: false, translator: false, reviewer: false,
        superAdmin: false, staffGrant: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.currencyWiring.portsBound,
      { exchangeRatePort: false, quoteOnly: true,
        financeManager: false, superAdmin: false,
        staffGrant: false, internalAudit: true,
        auditChain: false });
    assert.deepEqual(
      app.services.countryPaymentsWiring.portsBound,
      { providerPort: false, licencePort: false,
        kycPort: false, agePort: false,
        paymentsManager: false, superAdmin: false,
        staffGrant: false, internalAudit: true,
        auditChain: false });
    assert.deepEqual(app.services.legalPagesWiring.portsBound,
      { published: false, legalAdvice: false,
        lawyerReviewProven: false, reviewer: false,
        superAdmin: false, staffGrant: false,
        internalAudit: true, auditChain: false });
  } finally { await app.close(); }
});

test("766-790 chain: honest blocked ports, staff denied, member limits", async () => {
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const owner = await makeUser(base, "zeta766owner");
    const tenant = await makeTenant(owner, "zeta766school");
    const student = await makeUser(base, "zeta766student");
    await addMember(owner, tenant, student, "member");

    // Cost control: the tenant operator reads an honest
    // empty summary with every port unbound, budget
    // proposal and audit/stats refuse (no ops_manager),
    // evaluate-all invents no spend, a role claim
    // refuses, and a plain member has no cost role.
    let res = await owner.client.get(
      "/api/v1/platform/cost-control/summary");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.budgets, 0);
    assert.equal(res.data.data.usageBound, false);
    assert.equal(res.data.data.notificationBound, false);
    assert.equal(res.data.data.enforcementBound, false);
    assert.equal(res.data.portsBound.usagePort, false);
    res = await owner.client.get(
      "/api/v1/platform/cost-control/budgets");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 0);
    res = await owner.client.post(
      "/api/v1/admin/platform/cost-control/budgets", {
        category: "compute", serviceRef: "api-main",
        currency: "BDT", capMinor: 100000,
        reason: "মাসিক সীমা",
      });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/cost-control/evaluate-all", {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 0);
    res = await owner.client.post(
      "/api/v1/platform/cost-control/evaluate-all",
      { role: "super_admin" });
    assert.equal(res.status, 400, JSON.stringify(res.json));
    assert.equal(res.error.code, "FORBIDDEN_FIELD");
    res = await owner.client.get(
      "/api/v1/admin/platform/cost-control/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/platform/cost-control/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.get(
      "/api/v1/platform/cost-control/summary");
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Language RTL: only bn/en live, ar/ur/fa/he planned
    // RTL, planned resolve refuses honestly, bn resolves
    // reviewed, translation submit/review, locale status
    // and audit/stats refuse (no translator/reviewer/
    // super_admin), the member reads own language but
    // cannot set the tenant preference.
    res = await owner.client.get(
      "/api/v1/platform/language-rtl/locales");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const locales = res.data.data.locales;
    assert.deepEqual(locales.filter((l) => l.live)
      .map((l) => l.code), ["bn", "en"]);
    assert.deepEqual(locales.filter((l) => !l.live)
      .map((l) => [l.code, l.status, l.direction]),
      [["ar", "planned", "rtl"], ["ur", "planned", "rtl"],
        ["fa", "planned", "rtl"], ["he", "planned", "rtl"]]);
    assert.equal(res.data.portsBound.rtlLive, false);
    res = await owner.client.get(
      "/api/v1/platform/language-rtl/resolve?forLocale=ar&key=nav.home");
    assert.equal(res.status, 409, JSON.stringify(res.json));
    assert.equal(res.error.code, "LOCALE_NOT_LIVE");
    res = await owner.client.get(
      "/api/v1/platform/language-rtl/resolve?forLocale=bn&key=nav.home");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "reviewed");
    assert.equal(res.data.data.machineUnreviewed, false);
    res = await owner.client.post(
      "/api/v1/platform/language-rtl/translations", {
        locale: "ar", key: "nav.home", text: "x",
        source: "human",
      });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/language-rtl/translations/review",
      { locale: "ar", key: "nav.home", decision: "approved",
        reason: "পর্যালোচনা" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/language-rtl/locales/ar/status",
      { status: "live", reason: "চালু" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/platform/language-rtl/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/platform/language-rtl/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.get(
      "/api/v1/platform/language-rtl/me/language");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.locale, "bn");
    res = await student.client.put(
      "/api/v1/platform/language-rtl/tenant-preference", {
        defaultLocale: "en", allowedLocales: ["bn", "en"],
        fallbackLocale: "bn", expectedRevision: 0,
        reason: "বদল",
      });
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Currency: the tenant admin enables USD beside BDT,
    // then rate and conversion stay honestly unknown
    // (known false, rate/convertedMinor null, quoteOnly,
    // port_unbound), a rate claim in the body refuses,
    // quote list and audit/stats refuse (no
    // finance_manager/super_admin), and a member cannot
    // change settings.
    res = await owner.client.put(
      "/api/v1/platform/currency/settings", {
        enabledCurrencies: ["BDT", "USD"],
        defaultCurrency: "BDT", expectedVersion: 0,
        reason: "ডলার চালু",
      });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/platform/currency/rate?fromCurrency=USD&toCurrency=BDT");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.known, false);
    assert.equal(res.data.data.rate, null);
    assert.equal(res.data.data.quoteOnly, true);
    assert.equal(res.data.data.unknownReason, "port_unbound");
    assert.equal(res.data.portsBound.exchangeRatePort, false);
    res = await owner.client.post(
      "/api/v1/platform/currency/convert", {
        amountMinor: 10000, fromCurrency: "USD",
        toCurrency: "BDT", rounding: "half_up",
      });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.known, false);
    assert.equal(res.data.data.convertedMinor, null);
    assert.equal(res.data.data.rate, null);
    assert.equal(res.data.data.quoteOnly, true);
    res = await owner.client.post(
      "/api/v1/platform/currency/convert", {
        amountMinor: 10000, fromCurrency: "USD",
        toCurrency: "BDT", rounding: "half_up", rate: 120,
      });
    assert.equal(res.status, 400, JSON.stringify(res.json));
    assert.equal(res.error.code, "FORBIDDEN_FIELD");
    for (const p of ["quotes", "audit", "stats"]) {
      res = await owner.client.get(
        `/api/v1/admin/platform/currency/${p}`);
      assert.equal(res.status, 403, `${p}: ${JSON.stringify(res.json)}`);
    }
    res = await student.client.put(
      "/api/v1/platform/currency/settings", {
        enabledCurrencies: ["BDT"], defaultCurrency: "BDT",
        expectedVersion: 1, reason: "বদল",
      });
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Country payments: no method exists, provider and
    // licence ports are honestly unbound, configuration
    // refuses (no payments_manager), availability and
    // initiate find no config, summary paid stays 0,
    // audit/stats refuse, and a member buyer reads the
    // same honest empty list.
    res = await owner.client.get(
      "/api/v1/platform/country-payments/methods");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 0);
    assert.equal(res.data.data.providerBound, false);
    assert.equal(res.data.data.licenceBound, false);
    assert.equal(res.data.portsBound.providerPort, false);
    assert.equal(res.data.portsBound.agePort, false);
    res = await owner.client.put(
      "/api/v1/admin/platform/country-payments/methods/BD/bkash",
      {});
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/country-payments/availability", {
        country: "BD", methodKey: "bkash",
        amountMinor: 10000, currency: "BDT",
      });
    assert.equal(res.status, 404, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/country-payments/initiate", {
        country: "BD", methodKey: "bkash",
        amountMinor: 10000, currency: "BDT",
      });
    assert.equal(res.status, 404, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/platform/country-payments/summary");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.methods, 0);
    assert.equal(res.data.data.paid, 0);
    res = await owner.client.get(
      "/api/v1/admin/platform/country-payments/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/platform/country-payments/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.get(
      "/api/v1/platform/country-payments/methods");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 0);

    // Legal pages: all four pages honestly not
    // published with legalAdvice and lawyerReviewProven
    // false, reading or accepting terms refuses with
    // NO_PUBLISHED_PAGE, version creation and
    // audit/stats refuse (no reviewer/super_admin),
    // own acceptances are empty, and a member reads the
    // same unpublished list.
    res = await owner.client.get(
      "/api/v1/platform/legal-pages/pages");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 4);
    for (const page of res.data.data.pages) {
      assert.equal(page.status, "not_published", page.slug);
      assert.equal(page.currentVersion, null, page.slug);
      assert.equal(page.legalAdvice, false, page.slug);
      assert.equal(page.lawyerReviewProven, false, page.slug);
    }
    assert.equal(res.data.portsBound.published, false);
    res = await owner.client.get(
      "/api/v1/platform/legal-pages/pages/terms");
    assert.equal(res.status, 409, JSON.stringify(res.json));
    assert.equal(res.error.code, "NO_PUBLISHED_PAGE");
    res = await owner.client.post(
      "/api/v1/platform/legal-pages/pages/terms/accept",
      { version: "1.0.0", locale: "bn" });
    assert.equal(res.status, 409, JSON.stringify(res.json));
    assert.equal(res.error.code, "NO_PUBLISHED_PAGE");
    res = await owner.client.post(
      "/api/v1/platform/legal-pages/versions", {});
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/platform/legal-pages/me/acceptances");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.deepEqual(res.data.data.records, []);
    res = await owner.client.get(
      "/api/v1/admin/platform/legal-pages/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/platform/legal-pages/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.get(
      "/api/v1/platform/legal-pages/pages");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 4);
  } finally { await app.close(); }
});

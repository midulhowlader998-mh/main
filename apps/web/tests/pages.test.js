/** Wave 15 Dev3: learning / wallet / shop / community pages.
 * Real API shapes only (fake fetch), BN/EN, honest empty/error/
 * pending-provider states, CSRF writes with idempotency keys. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LOCALES, t } from "../src/i18n.js";
import { escapeHtml, parseRoute, renderApp } from "../src/app.js";
import { createApiClient } from "../src/api.js";
import {
  BUILT_MODULE_PAGES, PAGE_NAMES, formatMinor,
  validateGroupCreate, validateTopup, validateWalletOpen,
} from "../src/pages.js";

const ANON = { status: "anonymous", me: null, profile: null, profileError: null, error: null };
const AUTHED = {
  status: "authenticated",
  me: { accountId: "acct-1", tenantId: "t1", authMethod: "cookie" },
  profile: { accountId: "acct-1", handle: "midul_h", displayName: "Midul",
    email: "midul@example.com", emailVerified: true, status: "active", verificationLevel: "none" },
  profileError: null, emailVerified: true, error: null,
};
const ready = (data, errors = {}) => ({ status: "ready", data, errors });
const page = (items) => ({ items, total: items.length, limit: 50, offset: 0 });

test("routes: every page, one toggle, nav links, built-module map", () => {
  for (const name of ["learning", "wallet", "shop", "community", "tenants",
    "institution", "exam", "fees", "creator", "freelance", "jobs", "booking",
    "portfolio", "chat"]) assert.ok(PAGE_NAMES.includes(name), name);
  for (const name of PAGE_NAMES) {
    assert.equal(parseRoute(`#/${name}`).name, name);
    assert.equal(BUILT_MODULE_PAGES[name === "tenants" ? "tenant" : name === "security" ? "identity" : name],
      name === "security" ? "#/settings/security" : `#/${name}`);
    for (const locale of LOCALES) {
      const html = renderApp({ hash: `#/${name}`, locale, auth: AUTHED });
      assert.ok(html.includes(t(locale, `${name}.title`)), `${locale} ${name}`);
      assert.equal((html.match(/data-action="lang"/g) ?? []).length, 1, "one toggle");
      assert.ok(html.includes(`href="#/${name}"`), "nav link");
    }
  }
  assert.equal(parseRoute("#/learning/extra").name, "notfound");
});

test("learning: real courses/enrolments/paths/srs, locale titles, escaping", () => {
  const state = ready({
    courses: page([{ id: "c1", titleBn: "বাংলা কোর্স", titleEn: "English Course",
      descriptionBn: "বিবরণ", descriptionEn: "Desc <script>alert(1)</script>",
      level: "beginner", priceMinor: 0, currency: "BDT", status: "published" },
    { id: "c2", titleBn: "পেইড", titleEn: "Paid", descriptionBn: "", descriptionEn: "",
      level: "all", priceMinor: 12345, currency: "BDT", status: "published" }]),
    enrollments: page([{ id: "e1", courseId: "c1", status: "active", xp: 40,
      streakDays: 3, completedLessonIds: ["l1", "l2"] }]),
    paths: page([{ id: "p1", titleBn: "পথ", titleEn: "Path", courseIds: ["c1", "c2"], status: "published" }]),
    srs: page([{ id: "s1", front: "আপেল", back: "apple", dueDate: "2026-12-20", status: "active" }]),
  });
  for (const locale of LOCALES) {
    const html = renderApp({ hash: "#/learning", locale, auth: AUTHED, pageState: { learning: state } });
    assert.ok(html.includes(locale === "bn" ? "বাংলা কোর্স" : "English Course"));
    assert.ok(html.includes(t(locale, "page.free")));
    assert.ok(html.includes("123.45 BDT"), "minor units formatted with currency");
    assert.ok(html.includes('data-action="enroll" data-id="c2"'), "enrol offered when not enrolled");
    assert.ok(!html.includes('data-action="enroll" data-id="c1"'), "no re-enrol button");
    assert.ok(html.includes('data-action="grade-srs"'));
    assert.doesNotMatch(html, /<script>alert/);
  }
  // Empty lists are stated, never filled.
  const empty = renderApp({ hash: "#/learning", locale: "bn", auth: AUTHED,
    pageState: { learning: ready({ courses: page([]), enrollments: page([]), paths: page([]), srs: page([]) }) } });
  for (const k of ["learning.noCourses", "learning.noEnrollments", "learning.noPaths", "learning.noSrs"])
    assert.ok(empty.includes(t("bn", k)), k);
  // Signed out: gate, no course data claimed.
  const anon = renderApp({ hash: "#/learning", locale: "en", auth: ANON });
  assert.ok(anon.includes(escapeHtml(t("en", "page.signIn"))));
  // One section failing does not hide the others.
  const partial = renderApp({ hash: "#/learning", locale: "en", auth: AUTHED,
    pageState: { learning: ready({ courses: page([{ id: "c1", titleBn: "x", titleEn: "Real",
      descriptionBn: "", descriptionEn: "", level: "all", priceMinor: 0, currency: "BDT", status: "published" }]) },
      { enrollments: { message: "boom", code: "X1" } }) } });
  assert.ok(partial.includes("Real") && partial.includes("boom") && partial.includes("X1"));
});

test("wallet: pending_provider honest, no top-up; active shows top-up; points separate", () => {
  const base = {
    wallet: { id: "w1", currency: "BDT", status: "pending_provider", kycTier: 0 },
    balance: { walletId: "w1", currency: "BDT", availableMinor: 0, heldMinor: 0, points: 7 },
    points: { walletId: "w1", points: 7 },
    limits: { walletId: "w1", status: "pending_provider", kycTier: 0,
      limits: { perTransactionMinor: 1000, dailyOutgoingMinor: 5000 } },
    statement: [],
  };
  for (const locale of LOCALES) {
    const html = renderApp({ hash: "#/wallet", locale, auth: AUTHED,
      pageState: { wallet: { ...ready(base), walletId: "w1" } } });
    assert.ok(html.includes(escapeHtml(t(locale, "wallet.pendingProvider"))), locale);
    assert.ok(html.includes("pending_provider"));
    assert.ok(html.includes("0.00 BDT"));
    assert.ok(!html.includes('data-page-form="wallet-topup"'), "no top-up while not active");
    assert.ok(html.includes(t(locale, "wallet.noStatement")));
  }
  const active = renderApp({ hash: "#/wallet", locale: "en", auth: AUTHED,
    pageState: { wallet: { ...ready({ ...base,
      wallet: { ...base.wallet, status: "active" },
      balance: { ...base.balance, availableMinor: 250, heldMinor: 50 },
      statement: [{ id: "le1", direction: "credit", amountMinor: 300, currency: "BDT",
        account: "wallet:w1:available", createdAt: "2026-12-20T00:00:00Z" }],
    }), walletId: "w1" } } });
  assert.ok(active.includes('data-page-form="wallet-topup"'));
  assert.ok(active.includes("2.50 BDT") && active.includes("3.00 BDT"));
  assert.ok(!active.includes(escapeHtml(t("en", "wallet.pendingProvider"))));
  // No wallet loaded: honest explanation incl. missing list API.
  const none = renderApp({ hash: "#/wallet", locale: "bn", auth: AUTHED,
    pageState: { wallet: ready({}) } });
  assert.ok(none.includes(t("bn", "wallet.noWallet")));
  assert.equal(formatMinor(5, "BDT"), "0.05 BDT");
  assert.equal(formatMinor(-150, "USD"), "-1.50 USD");
  assert.equal(formatMinor(500, "JPY"), "500 JPY");
  assert.equal(formatMinor(1.5, "BDT"), "—");
  assert.deepEqual(validateWalletOpen({ currency: "bdt" }).values, { currency: "BDT" });
  assert.ok(validateWalletOpen({ currency: "BD" }).errors.currency);
  assert.deepEqual(validateTopup({ amountMinor: "100" }).values, { amountMinor: 100 });
  assert.ok(validateTopup({ amountMinor: "1.5" }).errors.amountMinor);
  assert.ok(validateTopup({ amountMinor: "0" }).errors.amountMinor);
});

test("shop: catalog + orders real, checkout only signed in, empty honest", () => {
  const state = ready({
    products: [{ id: "pr1", title: "Ebook <b>x</b>", description: "d", kind: "ebook",
      priceMinor: 9900, currency: "BDT", status: "published" }],
    shops: [{ id: "sh1", name: "Shop One", description: "", status: "active" }],
    orders: [{ id: "o1", status: "pending_payment", totalMinor: 9900, currency: "BDT" }],
    entitlements: [],
  });
  for (const locale of LOCALES) {
    const html = renderApp({ hash: "#/shop", locale, auth: AUTHED, pageState: { shop: state } });
    assert.ok(html.includes("99.00 BDT") && html.includes("pending_payment"));
    assert.ok(html.includes('data-action="checkout" data-id="pr1"'));
    assert.ok(html.includes(t(locale, "shop.noEntitlements")));
    assert.doesNotMatch(html, /<b>x<\/b>/);
  }
  const anon = renderApp({ hash: "#/shop", locale: "en", auth: ANON, pageState: { shop: state } });
  assert.ok(anon.includes("Ebook"), "public catalog visible signed out");
  assert.ok(!anon.includes('data-action="checkout"'), "no checkout signed out");
  assert.ok(anon.includes(escapeHtml(t("en", "page.signIn"))));
});

test("community: groups/my groups/join/leave/create, no feed claim", () => {
  const state = ready({
    groups: page([{ id: "g1", name: "Study", description: "d", kind: "group",
      visibility: "public", memberCount: 3 },
    { id: "g2", name: "Mine", description: "", kind: "channel", visibility: "public", memberCount: 1 }]),
    myGroups: [{ group: { id: "g2", name: "Mine", description: "", kind: "channel",
      visibility: "public", memberCount: 1 }, membership: { role: "owner", status: "active" } }],
  });
  for (const locale of LOCALES) {
    const html = renderApp({ hash: "#/community", locale, auth: AUTHED, pageState: { community: state } });
    assert.ok(html.includes('data-action="join-group" data-id="g1"'));
    assert.ok(!html.includes('data-action="join-group" data-id="g2"'), "already member");
    assert.ok(html.includes('data-action="leave-group" data-id="g2"'));
    assert.ok(html.includes('data-page-form="community-create"'));
    assert.ok(html.includes("owner"));
  }
  assert.deepEqual(validateGroupCreate({ name: "  G  " }).values, { name: "G", description: "" });
  assert.ok(validateGroupCreate({ name: "" }).errors.name);
});

test("api: page endpoints, shape validation, CSRF write + idempotency", async () => {
  const calls = [];
  const ok = (data) => ({ ok: true, status: 200, json: async () => ({ data, requestId: "r" }) });
  const api = createApiClient({
    cookieReader: () => "__Host-csrf=tok123",
    fetchImpl: async (url, opts) => {
      calls.push({ url, opts });
      if (url.includes("/learning/courses?")) return ok(page([]));
      if (url.includes("/shop/products")) return ok({ products: [] });
      if (url.includes("/community/my/groups")) return ok([]);
      if (url.includes("/wallet/statement")) return ok({ items: [], nextCursor: null });
      return ok({ id: "x" });
    },
  });
  await api.learningCourses();
  assert.match(calls.at(-1).url, /\/api\/v1\/learning\/courses\?limit=50&offset=0$/);
  assert.deepEqual(await api.shopProducts(), []);
  assert.deepEqual(await api.communityMyGroups(), []);
  assert.deepEqual(await api.walletStatement("w 1"), []);
  assert.match(calls.at(-1).url, /walletId=w%201/);
  await api.learningEnroll("c1", "idem-1");
  let last = calls.at(-1);
  assert.equal(last.opts.method, "POST");
  assert.equal(last.opts.headers["x-csrf-token"], "tok123");
  assert.deepEqual(JSON.parse(last.opts.body), { idempotencyKey: "idem-1" });
  await api.shopCheckout("pr1", "idem-2");
  last = calls.at(-1);
  assert.deepEqual(JSON.parse(last.opts.body),
    { items: [{ productId: "pr1", qty: 1 }], idempotencyKey: "idem-2" });
  await api.walletTopup("w1", 500, "idem-3");
  assert.deepEqual(JSON.parse(calls.at(-1).opts.body),
    { walletId: "w1", amountMinor: 500, idempotencyKey: "idem-3" });
  // Broken list shape is bad_response, never an empty list.
  const bad = createApiClient({ fetchImpl: async () => ok({ nope: true }) });
  await assert.rejects(() => bad.learningCourses(), (e) => e.kind === "bad_response");
  await assert.rejects(() => bad.shopProducts(), (e) => e.kind === "bad_response");
  // CSRF_FORBIDDEN retries once with a refreshed token.
  let attempts = 0;
  const retry = createApiClient({
    cookieReader: () => "",
    fetchImpl: async (url) => {
      if (url.includes("/auth/csrf")) return ok({ csrfToken: "fresh", required: true });
      attempts++;
      if (attempts === 1) return { ok: false, status: 403,
        json: async () => ({ error: { code: "CSRF_FORBIDDEN", message: { en: "csrf", bn: "csrf" } } }) };
      return ok({ joined: true });
    },
  });
  await retry.communityJoin("g1");
  assert.equal(attempts, 2);
});

test("browser wiring: page loads/actions wired, no token storage", () => {
  const main = readFileSync(new URL("../src/main.js", import.meta.url), "utf8");
  for (const needle of ["loadPage", "api.learningCourses()", "api.walletOpen",
    "api.shopCheckout", "api.communityJoin", "retry-page", "data-page-form"])
    assert.ok(main.includes(needle), needle);
  assert.doesNotMatch(main, /localStorage\.setItem\([^)]*(token|password)/i);
  const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
  assert.match(css, /\.grade-btn\s*\{[^}]*min-height:\s*48px/);
  assert.match(css, /\.page-form \.field input\s*\{[^}]*min-height:\s*52px/);
});

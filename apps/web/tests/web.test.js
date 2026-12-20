import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DICT, LOCALES, normalizeLocale, otherLocale, t } from "../src/i18n.js";
import { AUTH_ROUTES, DASH_PANELS, SYSTEMS, escapeHtml, normalizeTheme, parseRoute, renderApp } from "../src/app.js";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const ANON = { status: "anonymous", me: null, profile: null, profileError: null, error: null };
const AUTHED = {
  status: "authenticated",
  me: { accountId: "acct-1", tenantId: null, authMethod: "cookie" },
  profile: {
    accountId: "acct-1", handle: "midul_h", displayName: "Midul <script>alert(1)</script>",
    bio: "", locale: "bn", avatarUrl: null, verificationLevel: "none",
    email: "midul@example.com", emailVerified: false, status: "active",
  },
  profileError: null, error: null,
};

test("i18n: bn/en key parity, no empty strings, Bangla is default", () => {
  assert.deepEqual(Object.keys(DICT.bn).sort(), Object.keys(DICT.en).sort());
  for (const locale of LOCALES)
    for (const [key, value] of Object.entries(DICT[locale]))
      assert.ok(value.trim().length > 0, `${locale}:${key} empty`);
  assert.equal(normalizeLocale(undefined), "bn");
  assert.equal(normalizeLocale("fr"), "bn");
  assert.equal(otherLocale("bn"), "en");
  assert.equal(otherLocale("en"), "bn");
  assert.throws(() => t("bn", "no.such.key"), /missing i18n key/);
});

test("routes: landing, dashboard, auth screens, reset token, unknown", () => {
  assert.equal(parseRoute("").name, "landing");
  assert.equal(parseRoute("#/").name, "landing");
  assert.equal(parseRoute("#/dashboard").name, "dashboard");
  for (const name of AUTH_ROUTES) assert.equal(parseRoute(`#/${name}`).name, name);
  assert.equal(parseRoute("#/reset?token=abc123").query.token, "abc123");
  assert.equal(parseRoute("#/nope").name, "notfound");
  assert.match(renderApp({ hash: "#/nope", locale: "en" }), /Page not found/);
  assert.match(renderApp({ hash: "#/nope", locale: "bn" }), /পাওয়া যায়নি/);
});

test("exactly one বাংলা|EN toggle on every route, locale and auth state", () => {
  for (const locale of LOCALES)
    for (const auth of [null, ANON, AUTHED])
      for (const hash of ["#/", "#/dashboard", "#/login", "#/register", "#/recovery", "#/reset", "#/verify", "#/verify-pending", "#/nope"]) {
        const html = renderApp({ hash, locale, auth });
        assert.equal((html.match(/data-action="lang"/g) ?? []).length, 1, `${locale} ${hash}`);
        assert.match(html, /বাংলা \| EN|EN \| বাংলা/);
        assert.ok(html.includes(`data-locale="${otherLocale(locale)}"`));
      }
});

test("landing: systems not-yet-open, honest status, auth CTAs, no fake claims", () => {
  for (const locale of LOCALES) {
    const html = renderApp({ hash: "#/", locale, auth: ANON });
    for (const sys of SYSTEMS) assert.ok(html.includes(escapeHtml(t(locale, `sys.${sys}.title`))), sys);
    assert.equal((html.match(/state-badge/g) ?? []).length, SYSTEMS.length);
    assert.ok(html.includes(t(locale, "status.body")));
    assert.ok(html.includes('href="#/login"') && html.includes('href="#/register"'));
    assert.doesNotMatch(html, /\d[\d,]*\+?\s*(users|customers|students|ব্যবহারকারী|শিক্ষার্থী)/i);
    assert.doesNotMatch(html, /testimonial|\$\s?\d|৳\s?\d|BDT\s?\d/i);
    assert.doesNotMatch(html, /href="#systems"/, "anchor must not break hash routing");
  }
  const signedIn = renderApp({ hash: "#/", locale: "bn", auth: AUTHED });
  assert.ok(signedIn.includes('data-action="logout"'));
  assert.doesNotMatch(signedIn, /href="#\/login"/);
});

test("auth screens: real forms wired by data-auth-form, BN/EN labels, autocomplete", () => {
  for (const locale of LOCALES) {
    const login = renderApp({ hash: "#/login", locale, auth: ANON });
    assert.ok(login.includes('data-auth-form="login"'));
    assert.ok(login.includes(t(locale, "auth.login.title")));
    assert.match(login, /name="email" type="email"[^>]*autocomplete="email"/);
    assert.match(login, /name="password" type="password"[^>]*autocomplete="current-password"/);
    assert.ok(login.includes('href="#/recovery"') && login.includes('href="#/register"'));

    const register = renderApp({ hash: "#/register", locale, auth: ANON });
    assert.ok(register.includes('data-auth-form="register"'));
    for (const name of ["displayName", "handle", "email", "phone", "dateOfBirth", "password", "termsAccepted"])
      assert.ok(register.includes(`name="${name}"`), name);
    assert.match(register, /name="password" type="password"[^>]*autocomplete="new-password"/);
    assert.match(register, /name="dateOfBirth" type="date"/);
    assert.ok(register.includes(t(locale, "hint.dob")));

    const recovery = renderApp({ hash: "#/recovery", locale, auth: ANON });
    assert.ok(recovery.includes('data-auth-form="recovery"'));
    assert.ok(recovery.includes('name="email"'));

    const reset = renderApp({ hash: "#/reset?token=tok-123", locale, auth: ANON });
    assert.ok(reset.includes('data-auth-form="reset"'));
    assert.ok(reset.includes('name="token"') && reset.includes('value="tok-123"'), "token prefilled from link");
    assert.match(reset, /name="newPassword" type="password"[^>]*autocomplete="new-password"/);
  }
});

test("auth form errors: server message + code in role=alert, field errors, password never echoed", () => {
  const form = {
    values: { email: "a@b.example", password: "supersecret1" },
    fieldErrors: { email: "err.email" },
    error: { message: "ইমেইল বা পাসওয়ার্ড সঠিক নয়।", code: "AUTH_INVALID" },
    noticeKey: null, submitting: false,
  };
  const html = renderApp({ hash: "#/login", locale: "bn", auth: ANON, form });
  assert.match(html, /role="alert"[^>]*data-error-summary/);
  assert.ok(html.includes("ইমেইল বা পাসওয়ার্ড সঠিক নয়।"));
  assert.ok(html.includes("AUTH_INVALID"));
  assert.ok(html.includes(t("bn", "err.email")));
  assert.match(html, /name="email"[^>]*aria-invalid="true"/);
  assert.ok(html.includes('value="a@b.example"'), "typed email kept");
  assert.doesNotMatch(html, /supersecret1/, "password must never be re-rendered");
});

test("auth form submitting + notice states are explicit", () => {
  const busy = renderApp({ hash: "#/login", locale: "en", auth: ANON,
    form: { values: {}, fieldErrors: {}, error: null, noticeKey: null, submitting: true } });
  assert.match(busy, /disabled aria-busy="true"/);
  assert.ok(busy.includes(t("en", "auth.login.submitting")));
  const notice = renderApp({ hash: "#/login", locale: "bn", auth: ANON,
    form: { values: {}, fieldErrors: {}, error: null, noticeKey: "notice.registeredNotConfigured", submitting: false } });
  assert.match(notice, /role="status"/);
  assert.ok(notice.includes(t("bn", "notice.registeredNotConfigured")));
});

test("dashboard checking/anonymous/error states claim nothing", () => {
  for (const locale of LOCALES) {
    const checking = renderApp({ hash: "#/dashboard", locale, auth: { status: "checking" } });
    assert.ok(checking.includes(t(locale, "dash.checking")));
    assert.doesNotMatch(checking, /profile-list/);

    const anon = renderApp({ hash: "#/dashboard", locale, auth: ANON });
    assert.ok(anon.includes(t(locale, "dash.signInTitle")));
    assert.ok(anon.includes('href="#/login"') && anon.includes('href="#/register"'));
    assert.doesNotMatch(anon, /৳|\$|%|\b\d{2,}\b/, "no invented numbers when signed out");

    const failed = renderApp({ hash: "#/dashboard", locale, auth: {
      status: "error", me: null, profile: null, profileError: null,
      error: { message: locale === "bn" ? "এই সার্ভারে এখনো লগইন ব্যবস্থা চালু হয়নি" : "authentication is not configured", code: "AUTH_NOT_CONFIGURED" },
    } });
    assert.ok(failed.includes(t(locale, "dash.loadErrorTitle")));
    assert.ok(failed.includes("AUTH_NOT_CONFIGURED"));
    assert.ok(failed.includes('data-action="retry-session"'));
    assert.doesNotMatch(failed, /profile-list/);
  }
});

test("dashboard authenticated: real profile (escaped), other panels honest empty", () => {
  for (const locale of LOCALES) {
    const html = renderApp({ hash: "#/dashboard", locale, auth: AUTHED });
    for (const panel of DASH_PANELS) assert.ok(html.includes(t(locale, `dash.${panel}`)), panel);
    assert.ok(html.includes("@midul_h"));
    assert.ok(html.includes("midul@example.com"));
    assert.ok(html.includes(t(locale, "dash.verifiedNo")), "unverified email stated honestly");
    assert.ok(html.includes(t(locale, "verify.none")));
    assert.ok(html.includes(t(locale, "accountStatus.active")));
    assert.doesNotMatch(html, /<script>alert/, "profile text is escaped");
    assert.ok(html.includes("&lt;script&gt;"));
    // Wave 15/17: learning/wallet/notifications link to their real
    // pages (no data faked on the dashboard).
    assert.equal((html.match(/empty-state/g) ?? []).length, 0);
    assert.ok(html.includes('href="#/learning"') && html.includes('href="#/wallet"'));
    assert.ok(html.includes('href="#/notifications"'));
    assert.ok(html.includes(t(locale, "dash.openNotifications")));
    assert.doesNotMatch(html, /৳|\$|%/);
    assert.ok(html.includes('data-action="logout"'));
  }
});

test("dashboard authenticated but profile failed: session kept, failure shown", () => {
  const html = renderApp({ hash: "#/dashboard", locale: "en", auth: {
    ...AUTHED, profile: null,
    profileError: { message: "no route for /api/v1/identity/profile", code: "NOT_FOUND" },
  } });
  assert.ok(html.includes(t("en", "dash.profileError")));
  assert.ok(html.includes("NOT_FOUND"));
  assert.ok(html.includes(t("en", "empty.overview")));
  assert.ok(html.includes('data-action="logout"'), "still signed in");
});

test("theme: light/dark/paper only, invalid falls back to light", () => {
  assert.equal(normalizeTheme("dark"), "dark");
  assert.equal(normalizeTheme("paper"), "paper");
  assert.equal(normalizeTheme("neon"), "light");
  const html = renderApp({ locale: "bn", theme: "paper" });
  assert.match(html, /<option value="paper" selected>কাগজ<\/option>/);
});

test("escapeHtml neutralizes markup", () => {
  assert.equal(escapeHtml('<img src=x onerror="1">'), "&lt;img src=x onerror=&quot;1&quot;&gt;");
});

test("mobile shell: viewport, bottom nav, 44px targets, breakpoints, reduced motion", () => {
  const index = read("../index.html");
  assert.match(index, /name="viewport" content="width=device-width, initial-scale=1/);
  assert.match(index, /lang="bn"/);
  assert.match(index, /name="main-api-base"/);
  const css = read("../src/styles.css");
  assert.match(css, /\.bottom-nav\s*\{[^}]*position:\s*fixed/);
  assert.match(css, /safe-area-inset-bottom/);
  assert.match(css, /min-height:\s*44px/);
  assert.match(css, /@media \(min-width: 640px\)/);
  assert.match(css, /@media \(min-width: 900px\)[\s\S]*\.bottom-nav \{ display: none; \}/);
  assert.match(css, /prefers-reduced-motion/);
  assert.match(css, /overflow-x:\s*hidden/);
  for (const theme of ["light", "dark", "paper"]) assert.ok(css.includes(`data-theme="${theme}"`), theme);
  assert.match(css, /\.field input \{[^}]*min-height:\s*52px/, "auth inputs are touch-sized");
  assert.match(css, /\.alert-error/, "error state styled on every theme");
  const html = renderApp({ locale: "bn" });
  assert.match(html, /class="bottom-nav"/);
  assert.match(html, /class="skip-link"/);
});

test("browser wiring: session from API only, no token/password storage", () => {
  const main = read("../src/main.js");
  assert.match(main, /api\.me\(\)/);
  assert.match(main, /api\.profile\(\)/);
  assert.match(main, /err\?\.status === 401/, "only 401 means signed out");
  assert.doesNotMatch(main, /localStorage\.setItem\([^)]*(token|password|session)/i);
  assert.doesNotMatch(main, /sessionStorage/);
  const api = read("../src/api.js");
  assert.match(api, /credentials: "include"/);
  assert.doesNotMatch(api, /localStorage|sessionStorage/, "CSRF token is memory-only");
});

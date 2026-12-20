import { test } from "node:test";
import assert from "node:assert/strict";
import { DICT, LOCALES, languageToggle, normalizeLocale, otherLocale, t } from "../src/i18n.js";
import {
  TABS, buildDeepLink, guardRoute, normalizeRoute, parseDeepLink,
} from "../src/navigation.js";
import {
  SESSION_UNKNOWN, checkSession, createPreferenceStore, sessionReducer,
} from "../src/session.js";
import { ApiError } from "../src/api-client.js";

test("i18n: bn/en parity, non-empty, Bangla is the default, missing key throws", () => {
  assert.deepEqual(LOCALES, ["bn", "en"]);
  const bnKeys = Object.keys(DICT.bn).sort();
  const enKeys = Object.keys(DICT.en).sort();
  assert.deepEqual(bnKeys, enKeys);
  assert.ok(bnKeys.length >= 80, `dictionary too small: ${bnKeys.length}`);
  for (const loc of LOCALES) {
    for (const key of bnKeys) {
      assert.equal(typeof DICT[loc][key], "string", `${loc}:${key}`);
      assert.ok(DICT[loc][key].trim().length > 0, `${loc}:${key} empty`);
    }
  }
  // Bangla strings are actually Bangla script (not Banglish) for core UI.
  assert.match(t("bn", "auth.login.title"), /[\u0980-\u09FF]/);
  assert.match(t("bn", "tab.home"), /[\u0980-\u09FF]/);
  assert.equal(normalizeLocale("fr"), "bn");
  assert.equal(normalizeLocale(undefined), "bn");
  assert.equal(otherLocale("bn"), "en");
  assert.equal(otherLocale("en"), "bn");
  assert.throws(() => t("bn", "no.such.key"), /missing i18n key/);
});

test("exactly one language toggle model: label is the target language", () => {
  const fromBn = languageToggle("bn");
  assert.equal(fromBn.id, "language-toggle");
  assert.equal(fromBn.current, "bn");
  assert.equal(fromBn.next, "en");
  assert.equal(fromBn.label, "EN");
  const fromEn = languageToggle("en");
  assert.equal(fromEn.next, "bn");
  assert.equal(fromEn.label, "বাংলা");
});

test("navigation: 5 tabs, auth guard redirects signed-out/unknown/error to login", () => {
  assert.equal(TABS.length, 5);
  for (const status of ["signedOut", "unknown", "checking", "error", undefined]) {
    const { route, redirectedFrom } = guardRoute({ name: "notifications" }, status);
    assert.equal(route.name, "login", String(status));
    assert.equal(redirectedFrom.name, "notifications");
  }
  const okGuard = guardRoute({ name: "profile" }, "signedIn");
  assert.equal(okGuard.route.name, "profile");
  assert.equal(okGuard.redirectedFrom, null);
  // Public routes stay public in every state.
  assert.equal(guardRoute({ name: "systems" }, "signedOut").route.name, "systems");
  // No workspace/role switcher route exists.
  assert.equal(normalizeRoute({ name: "switch-workspace" }).name, "not-found");
});

test("module routes need a real catalog slug, never a raw id", () => {
  assert.deepEqual(normalizeRoute({ name: "module", params: { slug: "learning" } }),
    { name: "module", params: { slug: "learning" } });
  assert.equal(normalizeRoute({ name: "module", params: { slug: "12345" } }).name, "not-found");
  assert.equal(normalizeRoute({ name: "module", params: { slug: "nope" } }).name, "not-found");
  assert.equal(normalizeRoute({ name: "module", params: { slug: "../identity" } }).name, "not-found");
  assert.equal(normalizeRoute(null).name, "not-found");
});

test("deep links: allowlist scheme/routes, token only for reset, no config smuggling", () => {
  assert.deepEqual(parseDeepLink("main://home"), { name: "home", params: {} });
  assert.deepEqual(parseDeepLink("main://module/wallet"),
    { name: "module", params: { slug: "wallet" } });
  assert.equal(parseDeepLink("https://evil.example/home").name, "not-found");
  assert.equal(parseDeepLink("main://user:pass@home").name, "not-found");
  assert.equal(parseDeepLink("main://module/999").name, "not-found");
  assert.equal(parseDeepLink("main://admin").name, "not-found");
  assert.equal(parseDeepLink("not a url").name, "not-found");
  assert.deepEqual(parseDeepLink("main://reset?token=abc123"),
    { name: "reset", params: { token: "abc123" } });
  // Query cannot set api base / locale / session on other routes.
  assert.deepEqual(parseDeepLink("main://home?apiBase=https://evil.example&locale=en"),
    { name: "home", params: {} });
  assert.equal(buildDeepLink({ name: "module", params: { slug: "books" } }), "main://module/books");
  assert.equal(buildDeepLink({ name: "reset", params: { token: "secret" } }), "main://reset");
  assert.deepEqual(parseDeepLink(buildDeepLink({ name: "systems" })), { name: "systems", params: {} });
});

test("session reducer: only a real me/login answer signs in; 401 signs out; else error", () => {
  let s = sessionReducer(SESSION_UNKNOWN, { type: "check-started" });
  assert.equal(s.status, "checking");
  s = sessionReducer(s, { type: "me-ok", data: { accountId: "a1", emailVerified: false } });
  assert.equal(s.status, "signedIn");
  assert.equal(s.emailVerified, false); // never upgraded to verified

  const out = sessionReducer(s, { type: "me-error",
    error: new ApiError({ kind: "http", status: 401, code: "UNAUTHENTICATED" }) });
  assert.equal(out.status, "signedOut");
  assert.equal(out.error, null);

  for (const error of [
    new ApiError({ kind: "http", status: 501, code: "AUTH_NOT_CONFIGURED" }),
    new ApiError({ kind: "network" }),
    new ApiError({ kind: "config", code: "config.apiBaseMissing" }),
  ]) {
    const e = sessionReducer(SESSION_UNKNOWN, { type: "me-error", error });
    assert.equal(e.status, "error");
    assert.equal(e.accountId, null);
  }

  // 200 without accountId is not a trusted session.
  const bad = sessionReducer(SESSION_UNKNOWN, { type: "me-ok", data: {} });
  assert.equal(bad.status, "error");

  // Failed logout keeps the signed-in view and surfaces the error.
  const failed = sessionReducer(s, { type: "logout-failed", error: new ApiError({ kind: "network" }) });
  assert.equal(failed.status, "signedIn");
  assert.ok(failed.error);
  assert.equal(sessionReducer(s, { type: "logout-done" }).status, "signedOut");
  assert.equal(sessionReducer(s, { type: "bogus" }), s);
});

test("checkSession folds the real API answer, never throws", async () => {
  const signedIn = await checkSession({ me: async () => ({ accountId: "a1", emailVerified: true }) });
  assert.equal(signedIn.status, "signedIn");
  const signedOut = await checkSession({ me: async () => {
    throw new ApiError({ kind: "http", status: 401, code: "UNAUTHENTICATED" });
  } });
  assert.equal(signedOut.status, "signedOut");
  const errored = await checkSession({ me: async () => { throw new ApiError({ kind: "network" }); } });
  assert.equal(errored.status, "error");
});

test("preference store: locale/theme only, normalized, secrets refused by construction", async () => {
  const backing = new Map();
  const prefs = createPreferenceStore({
    get: async (k) => backing.get(k) ?? null,
    set: async (k, v) => { backing.set(k, v); },
  });
  assert.deepEqual(await prefs.load(), { locale: "bn", theme: "light" });
  assert.equal(await prefs.saveLocale("en"), "en");
  assert.equal(await prefs.saveLocale("fr"), "bn"); // normalized, never stored raw
  assert.equal(await prefs.saveTheme("paper"), "paper");
  assert.equal(await prefs.saveTheme("neon"), "light");
  assert.deepEqual([...backing.keys()].sort(), ["main-mobile:locale", "main-mobile:theme"]);
  // There is no API to persist anything else.
  assert.deepEqual(Object.keys(prefs).sort(), ["load", "saveLocale", "saveTheme"]);
  assert.throws(() => createPreferenceStore(null), TypeError);
});

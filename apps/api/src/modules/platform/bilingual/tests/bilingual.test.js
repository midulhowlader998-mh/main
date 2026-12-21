// Steps 366-369: catalog completeness, honest fallback, machine
// marking, preference persistence, locale resolution, one toggle.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CORE_ENTRIES, createBilingualRoutes, createBilingualService,
  languageToggle, assertSingleToggle, screenForLanguageSettings,
  screenForMessage, validateEntry,
} from "../index.js";

const member = { accountId: "u1", role: "member", tenantId: "tenant-a" };
const admin = { accountId: "a1", role: "platform_admin" };
const BENGALI = /[\u0980-\u09FF]/;

test("core catalog: every entry bn+en together, reviewed, bn is Bangla script", () => {
  assert.ok(CORE_ENTRIES.length >= 12);
  for (const entry of CORE_ENTRIES) {
    assert.deepEqual(validateEntry(entry), [], entry.key);
    assert.match(entry.values.bn.text, BENGALI, entry.key);
    assert.equal(entry.values.bn.reviewed, true);
    assert.equal(entry.values.en.reviewed, true);
  }
});

test("catalog resolves in both locales with no fallback on core entries", () => {
  const svc = createBilingualService();
  for (const locale of ["bn", "en"]) {
    const catalog = svc.catalogFor({ actor: member, locale });
    assert.equal(catalog.count, CORE_ENTRIES.length);
    assert.ok(catalog.entries.every((e) =>
      !e.localeFallback && !e.missing && e.reviewStatus === "reviewed"));
    assert.equal(catalog.gaps, undefined); // gaps are admin-only
  }
  const bn = svc.catalogFor({ actor: member, locale: "bn" });
  assert.ok(bn.entries.every((e) => BENGALI.test(e.text)));
});

test("admin gap count is computed, zero on the core catalog", () => {
  const svc = createBilingualService();
  const catalog = svc.catalogFor({ actor: admin, locale: "bn" });
  assert.deepEqual(catalog.gaps,
    { missing: 0, machineUnreviewed: 0, total: CORE_ENTRIES.length });
});

test("missing bn: en text served, marked fallback with notice, never the key", () => {
  const svc = createBilingualService({ legacyEntries: [{
    key: "legacy.only_en",
    values: { en: { text: "Only English here", origin: "human", reviewed: true } },
  }] });
  const r = svc.resolveMessage({ actor: member, key: "legacy.only_en", locale: "bn" });
  assert.equal(r.text, "Only English here");
  assert.equal(r.textLocale, "en");
  assert.equal(r.localeFallback, true);
  assert.equal(r.missingLocale, "bn");
  assert.match(r.notice.bn, BENGALI);
  assert.notEqual(r.text, r.key);
  const screen = screenForMessage(r, "bn");
  assert.equal(screen.notices[0].kind, "locale_fallback");
  assert.equal(screen.colourOnly, false);
});

test("missing en: bn text served, marked fallback", () => {
  const svc = createBilingualService({ legacyEntries: [{
    key: "legacy.only_bn",
    values: { bn: { text: "শুধু বাংলা লেখা", origin: "human", reviewed: true } },
  }] });
  const r = svc.resolveMessage({ actor: member, key: "legacy.only_bn", locale: "en" });
  assert.equal(r.text, "শুধু বাংলা লেখা");
  assert.equal(r.localeFallback, true);
  assert.equal(r.fallbackFrom, "bn");
});

test("machine translation is marked unreviewed, never presented as reviewed", () => {
  const svc = createBilingualService({ legacyEntries: [{
    key: "legacy.machine_bn",
    values: {
      bn: { text: "যন্ত্রে তৈরি লেখা", origin: "machine", reviewed: false },
      en: { text: "Machine made text", origin: "human", reviewed: true },
    },
  }] });
  const r = svc.resolveMessage({ actor: member, key: "legacy.machine_bn", locale: "bn" });
  assert.equal(r.machineTranslated, true);
  assert.equal(r.reviewStatus, "machine_unreviewed");
  assert.match(r.machineNotice.bn, BENGALI);
  const gaps = svc.catalogFor({ actor: admin, locale: "bn" }).gaps;
  assert.equal(gaps.machineUnreviewed, 1);
});

test("registering machine output as reviewed without a reviewer is rejected", () => {
  const svc = createBilingualService();
  assert.throws(() => svc.register({
    key: "x.claimed",
    values: {
      bn: { text: "দাবি করা লেখা", origin: "machine", reviewed: true },
      en: { text: "Claimed text", origin: "human", reviewed: true },
    },
  }), (e) => e.code === "VALIDATION_FAILED" &&
    e.details.problems.includes("bn:machine_claimed_reviewed"));
  // With a named human reviewer it is legitimate and provenance stays.
  const ok = svc.register({
    key: "x.claimed",
    values: {
      bn: { text: "যাচাই করা লেখা", origin: "machine", reviewed: true, reviewedBy: "rev-1" },
      en: { text: "Reviewed text", origin: "human", reviewed: true },
    },
  });
  assert.equal(ok.key, "x.claimed");
  const r = svc.resolveMessage({ actor: member, key: "x.claimed", locale: "bn" });
  assert.equal(r.origin, "machine");
  assert.equal(r.reviewStatus, "reviewed");
});

test("registration requires both locales; one-locale entry rejected", () => {
  const svc = createBilingualService();
  assert.throws(() => svc.register({
    key: "x.half",
    values: { en: { text: "Half done", origin: "human", reviewed: true } },
  }), (e) => e.code === "VALIDATION_FAILED");
});

test("bn script integrity: Latin-as-bn, mixed sentence, markup, bidi rejected", () => {
  const svc = createBilingualService();
  const bad = (bnText) => () => svc.register({
    key: "x.bad",
    values: {
      bn: { text: bnText, origin: "human", reviewed: true },
      en: { text: "Fine text", origin: "human", reviewed: true },
    },
  });
  assert.throws(bad("This is not Bangla"), /VALIDATION_FAILED/);
  assert.throws(bad("বাংলা লেখা with several English words mixed in"), /VALIDATION_FAILED/);
  assert.throws(bad("বাংলা <script>alert(1)</script>"), /VALIDATION_FAILED/);
  assert.throws(bad("বাংলা \u202Eলেখা"), /VALIDATION_FAILED/);
  // One short Latin token (brand/acronym) inside bn is allowed.
  svc.register({
    key: "x.brand",
    values: {
      bn: { text: "EN বোতামে চাপ দিন", origin: "human", reviewed: true },
      en: { text: "Press the EN button", origin: "human", reviewed: true },
    },
  });
});

test("placeholder parity enforced; params substituted, never invented", () => {
  const svc = createBilingualService();
  assert.throws(() => svc.register({
    key: "x.ph",
    values: {
      bn: { text: "স্বাগতম, {name}", origin: "human", reviewed: true },
      en: { text: "Welcome", origin: "human", reviewed: true },
    },
  }), /VALIDATION_FAILED/);
  const filled = svc.resolveMessage(
    { actor: member, key: "common.welcome", locale: "bn", params: { name: "মিদুল" } });
  assert.equal(filled.text, "স্বাগতম, মিদুল");
  const unfilled = svc.resolveMessage(
    { actor: member, key: "common.welcome", locale: "en" });
  assert.equal(unfilled.text, "Welcome, {name}");
  assert.deepEqual(unfilled.missingParams, ["name"]);
});

test("unknown key: honest unavailable text, input never echoed as text", () => {
  const svc = createBilingualService();
  const r = svc.resolveMessage({ actor: member, key: "no.such_key", locale: "bn" });
  assert.equal(r.missing, true);
  assert.equal(r.key, null);
  assert.match(r.text, BENGALI);
  assert.doesNotMatch(r.text, /no\.such_key/);
});

test("preference persists per user, idempotent, versioned on change", () => {
  const svc = createBilingualService();
  assert.deepEqual(svc.getPreference(member),
    { locale: null, source: "none", version: 0 });
  const first = svc.setPreference(member, "en");
  assert.deepEqual(first, { locale: "en", source: "saved", version: 1, changed: true });
  const again = svc.setPreference(member, "en");
  assert.equal(again.changed, false);
  assert.equal(again.version, 1);
  assert.equal(svc.getPreference(member).locale, "en");
  const switched = svc.setPreference(member, "bn");
  assert.equal(switched.version, 2);
  assert.equal(svc.preferenceDurable, false); // in-memory store, honest
});

test("resolveLocale order: explicit > saved > accept-language > bn default", () => {
  const svc = createBilingualService();
  assert.deepEqual(svc.resolveLocale({ actor: member }),
    { locale: "bn", source: "default" });
  assert.deepEqual(svc.resolveLocale(
    { actor: member, acceptLanguage: "fr-FR, en-US;q=0.9, bn;q=0.8" }),
    { locale: "en", source: "accept_language" });
  svc.setPreference(member, "bn");
  assert.deepEqual(svc.resolveLocale(
    { actor: member, acceptLanguage: "en-US" }),
    { locale: "bn", source: "saved" });
  assert.deepEqual(svc.resolveLocale({ actor: member, explicit: "en" }),
    { locale: "en", source: "explicit" });
  assert.throws(() => svc.resolveLocale({ actor: member, explicit: "fr" }),
    /VALIDATION_FAILED/);
});

test("exactly one বাংলা|EN toggle: model, settings screen, host guard", () => {
  const toggle = languageToggle("bn");
  assert.deepEqual(toggle.options.map((o) => o.label), ["বাংলা", "EN"]);
  assert.equal(toggle.options.filter((o) => o.selected).length, 1);
  assert.ok(toggle.options.every((o) => o.minTouchTargetPx >= 44));
  const screen = screenForLanguageSettings({ locale: "en" });
  assert.equal(screen.toggleCount, 1);
  assert.equal(screen.controls.length, 1);
  assert.equal(screen.controls[0].activeLocale, "en");
  assert.deepEqual(assertSingleToggle(screen.controls), { ok: true, count: 1 });
  assert.equal(assertSingleToggle([]).code, "MISSING_TOGGLE");
  assert.equal(assertSingleToggle([toggle, languageToggle("en", "settings")]).code,
    "DUPLICATE_TOGGLE");
});

test("user content is never auto-translated", () => {
  const svc = createBilingualService();
  const r = svc.presentUserContent(
    { actor: member, text: "আমার নিজের লেখা", sourceLocale: "bn", locale: "en" });
  assert.equal(r.text, "আমার নিজের লেখা");
  assert.equal(r.translated, false);
  assert.equal(r.machineTranslated, false);
});

test("number and currency formatting follow locale, bn digits in bn", () => {
  const svc = createBilingualService();
  assert.match(svc.formatNumber({ value: 1234, locale: "bn" }), /[০-৯]/);
  assert.match(svc.formatNumber({ value: 1234, locale: "en" }), /1,234/);
  assert.match(svc.formatCurrency({ value: 500, locale: "bn" }), /[০-৯]/);
  assert.throws(() => svc.formatNumber({ value: NaN, locale: "bn" }),
    /VALIDATION_FAILED/);
});

test("long text is display-capped on mobile with full text available", () => {
  const long = "word ".repeat(80).trim();
  const screen = screenForMessage(
    { text: long, textLocale: "en", reviewStatus: "reviewed" }, "en");
  assert.equal(screen.truncated, true);
  assert.equal(screen.fullTextAvailable, true);
  assert.ok(screen.text.length <= 160);
  assert.equal(screen.layout.mobileSafe, true);
  assert.equal(screen.layout.wraps, true);
});

test("routes: catalog + own-locale PUT, bilingual errors, 404/405", async () => {
  const svc = createBilingualService();
  const handle = createBilingualRoutes(svc);
  const catalog = await handle(
    { method: "GET", path: "/api/i18n/catalog/bn", actor: member });
  assert.equal(catalog.status, 200);
  assert.equal(catalog.body.screen.toggleCount, 1);
  assert.equal(catalog.body.data.count, CORE_ENTRIES.length);

  const saved = await handle({ method: "PUT", path: "/api/users/me/locale",
    actor: member, body: { locale: "en" } });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.data.preference.locale, "en");
  assert.equal(saved.body.screen.toggleCount, 1);
  assert.equal(svc.getPreference(member).locale, "en");

  const badLocale = await handle(
    { method: "GET", path: "/api/i18n/catalog/fr", actor: member });
  assert.equal(badLocale.status, 400);
  assert.match(badLocale.body.error.message.bn, BENGALI);
  assert.doesNotMatch(JSON.stringify(badLocale.body), /"fr"/);

  const badPut = await handle({ method: "PUT", path: "/api/users/me/locale",
    actor: member, body: { locale: "english" } });
  assert.equal(badPut.status, 400);

  assert.equal((await handle(
    { method: "GET", path: "/api/users/me/locale", actor: member })).status, 405);
  assert.equal((await handle(
    { method: "POST", path: "/api/i18n/catalog/bn", actor: member })).status, 405);
  assert.equal((await handle(
    { method: "GET", path: "/api/i18n/nope", actor: member })).status, 404);
  assert.equal((await handle(
    { method: "GET", path: "/api/i18n/catalog/bn" })).status, 401);
});

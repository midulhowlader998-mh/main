import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DICT, LOCALES, normalizeLocale, otherLocale, t } from "../src/i18n.js";
import { DASH_PANELS, SYSTEMS, escapeHtml, normalizeTheme, parseRoute, renderApp } from "../src/app.js";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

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

test("routes: landing, dashboard, unknown -> notfound", () => {
  assert.equal(parseRoute("").name, "landing");
  assert.equal(parseRoute("#/").name, "landing");
  assert.equal(parseRoute("#/dashboard").name, "dashboard");
  assert.equal(parseRoute("#/nope").name, "notfound");
  assert.match(renderApp({ hash: "#/nope", locale: "en" }), /Page not found/);
  assert.match(renderApp({ hash: "#/nope", locale: "bn" }), /পাওয়া যায়নি/);
});

test("exactly one বাংলা|EN toggle on every route and locale", () => {
  for (const locale of LOCALES)
    for (const hash of ["#/", "#/dashboard", "#/nope"]) {
      const html = renderApp({ hash, locale });
      assert.equal((html.match(/data-action="lang"/g) ?? []).length, 1, `${locale} ${hash}`);
      assert.match(html, /বাংলা \| EN|EN \| বাংলা/);
      assert.ok(html.includes(`data-locale="${otherLocale(locale)}"`));
    }
});

test("landing: all systems shown as not-yet-open, honest status, no fake claims", () => {
  for (const locale of LOCALES) {
    const html = renderApp({ hash: "#/", locale });
    for (const sys of SYSTEMS) assert.ok(html.includes(escapeHtml(t(locale, `sys.${sys}.title`))), sys);
    assert.equal((html.match(/state-badge/g) ?? []).length, SYSTEMS.length);
    assert.ok(html.includes(t(locale, "status.body")));
    assert.doesNotMatch(html, /\d[\d,]*\+?\s*(users|customers|students|ব্যবহারকারী|শিক্ষার্থী)/i);
    assert.doesNotMatch(html, /testimonial|\$\s?\d|৳\s?\d|BDT\s?\d/i);
    assert.doesNotMatch(html, /href="#systems"/, "anchor must not break hash routing");
  }
});

test("dashboard: every panel is an honest empty state, zero invented numbers", () => {
  for (const locale of LOCALES) {
    const html = renderApp({ hash: "#/dashboard", locale });
    assert.equal((html.match(/empty-state/g) ?? []).length, DASH_PANELS.length);
    for (const panel of DASH_PANELS) {
      assert.ok(html.includes(t(locale, `dash.${panel}`)), panel);
      assert.ok(html.includes(t(locale, `empty.${panel}`)), panel);
    }
    assert.ok(html.includes(t(locale, "empty.title")));
    // No balances, counts or percentages presented as data.
    assert.doesNotMatch(html, /৳|\$|%|\b\d{2,}\b/);
  }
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
  const css = read("../src/styles.css");
  assert.match(css, /\.bottom-nav\s*\{[^}]*position:\s*fixed/);
  assert.match(css, /safe-area-inset-bottom/);
  assert.match(css, /min-height:\s*44px/);
  assert.match(css, /@media \(min-width: 640px\)/);
  assert.match(css, /@media \(min-width: 900px\)[\s\S]*\.bottom-nav \{ display: none; \}/);
  assert.match(css, /prefers-reduced-motion/);
  assert.match(css, /overflow-x:\s*hidden/);
  for (const theme of ["light", "dark", "paper"]) assert.ok(css.includes(`data-theme="${theme}"`), theme);
  const html = renderApp({ locale: "bn" });
  assert.match(html, /class="bottom-nav"/);
  assert.match(html, /class="skip-link"/);
});

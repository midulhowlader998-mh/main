/** Wave 14 Dev3: dashboard all-modules navigation, honest state.
 * Catalog completeness is proven against the real API module
 * directories; wired state is proven to come only from a server
 * answer (fake fetch / injected modulesState), never assumed. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { LOCALES, t } from "../src/i18n.js";
import { escapeHtml, parseRoute, renderApp } from "../src/app.js";
import {
  MODULES, MODULE_GROUPS, MODULE_SLUGS, moduleBySlug, moduleState, modulesInGroup,
} from "../src/modules.js";
import { createApiClient } from "../src/api.js";
import { BUILT_MODULE_PAGES } from "../src/pages.js";
import { createWebServer } from "../server.mjs";

const ANON = { status: "anonymous", me: null, profile: null, profileError: null, error: null };
const AUTHED = {
  status: "authenticated",
  me: { accountId: "acct-1", tenantId: null, authMethod: "cookie" },
  profile: {
    accountId: "acct-1", handle: "midul_h", displayName: "Midul",
    email: "midul@example.com", emailVerified: true, status: "active",
    verificationLevel: "none",
  },
  profileError: null, emailVerified: true, error: null,
};
const readyState = (records) => ({
  status: "ready",
  records: new Map(records.map((r) => [r.name, r])),
  error: null,
});
const allWired = () => readyState(
  MODULE_SLUGS.map((name) => ({ name, status: "loaded", wired: true, routes: 7 })));

test("catalog: exactly the API module directories, grouped, bn/en complete", () => {
  const apiModules = readdirSync(
    new URL("../../api/src/modules/", import.meta.url), { withFileTypes: true })
    .filter((e) => e.isDirectory()).map((e) => e.name).sort();
  assert.deepEqual([...MODULE_SLUGS].sort(), apiModules,
    "web navigation must list every API module and no invented one");
  assert.equal(new Set(MODULE_SLUGS).size, MODULE_SLUGS.length, "no duplicate slugs");
  let grouped = 0;
  for (const group of MODULE_GROUPS) {
    const mods = modulesInGroup(group);
    assert.ok(mods.length > 0, `group ${group} not empty`);
    grouped += mods.length;
    for (const locale of LOCALES)
      assert.ok(t(locale, `modules.group.${group}`).trim(), `${locale} group ${group}`);
  }
  assert.equal(grouped, MODULES.length, "every module in exactly one group");
  for (const mod of MODULES) {
    assert.ok(MODULE_GROUPS.includes(mod.group), mod.slug);
    for (const locale of LOCALES) {
      assert.ok(mod.title[locale].trim(), `${mod.slug} title ${locale}`);
      assert.ok(mod.body[locale].trim(), `${mod.slug} body ${locale}`);
    }
  }
});

test("routes: #/modules and every #/modules/<slug>; unknown slug is not-found", () => {
  assert.equal(parseRoute("#/modules").name, "modules");
  for (const slug of MODULE_SLUGS) {
    const route = parseRoute(`#/modules/${slug}`);
    assert.equal(route.name, "module", slug);
    assert.equal(route.module, slug);
  }
  assert.equal(parseRoute("#/modules/nope").name, "notfound");
  assert.equal(parseRoute("#/modules/Wallet").name, "notfound");
  assert.equal(parseRoute("#/modules/wallet/extra").name, "notfound");
  assert.equal(moduleBySlug("nope"), null);
});

test("modules index + dashboard nav link EVERY module, both locales", () => {
  for (const locale of LOCALES) {
    for (const hash of ["#/modules", "#/dashboard"]) {
      const html = renderApp({ hash, locale, auth: AUTHED, modulesState: allWired() });
      for (const slug of MODULE_SLUGS)
        assert.ok(html.includes(`href="#/modules/${slug}"`), `${locale} ${hash} ${slug}`);
      for (const group of MODULE_GROUPS)
        assert.ok(html.includes(escapeHtml(t(locale, `modules.group.${group}`))), `${locale} ${group}`);
      assert.equal((html.match(/data-action="lang"/g) ?? []).length, 1, "one toggle");
      assert.ok(html.includes('href="#/modules"'), "header/bottom nav modules link");
    }
  }
  // Signed-out dashboard still claims nothing and shows no module data.
  const anon = renderApp({ hash: "#/dashboard", locale: "bn", auth: ANON, modulesState: allWired() });
  assert.ok(anon.includes(t("bn", "dash.signInTitle")));
  assert.doesNotMatch(anon, /module-link/);
});

test("honest state: unknown/checking/error never claim wired; server answer decides", () => {
  for (const locale of LOCALES) {
    const unknown = renderApp({ hash: "#/modules", locale, auth: ANON });
    assert.ok(unknown.includes(t(locale, "module.state.unknown")));
    assert.doesNotMatch(unknown, new RegExp(t(locale, "module.state.wired").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));

    const checking = renderApp({ hash: "#/modules", locale, auth: ANON,
      modulesState: { status: "checking", records: null, error: null } });
    assert.ok(checking.includes(t(locale, "modules.checking")));
    assert.match(checking, /aria-busy="true"/);

    const failed = renderApp({ hash: "#/modules/wallet", locale, auth: AUTHED,
      modulesState: { status: "error", records: null,
        error: { message: "API unreachable", code: "API_UNREACHABLE" } } });
    assert.ok(failed.includes(t(locale, "modules.errorTitle")));
    assert.ok(failed.includes("API_UNREACHABLE"));
    assert.ok(failed.includes('data-action="retry-modules"'));
    assert.ok(failed.includes(t(locale, "module.state.unknown")), "error != wired");
  }
  // Mixed real answer: wired+routes, not-wired, load-failed, unreported.
  const mixed = readyState([
    { name: "wallet", status: "loaded", wired: true, routes: 20 },
    { name: "ai", status: "loaded", wired: false, routes: 0 },
    { name: "chat", status: "load-failed", wired: false, routes: 0,
      loadError: { code: "ERR_MODULE_NOT_FOUND", message: "x" } },
  ]);
  assert.deepEqual(moduleState(mixed, "wallet"), { kind: "wired", routes: 20, loadErrorCode: null });
  assert.equal(moduleState(mixed, "ai").kind, "not-wired");
  assert.equal(moduleState(mixed, "chat").kind, "load-failed");
  assert.equal(moduleState(mixed, "shop").kind, "not-reported");
  assert.equal(moduleState(null, "wallet").kind, "unknown");
  assert.equal(moduleState({ status: "ready", records: null }, "wallet").kind, "unknown");
  // A truthy non-boolean wired flag from a broken server must not count.
  assert.equal(moduleState(readyState([{ name: "wallet", wired: "yes" }]), "wallet").kind, "not-wired");

  const html = renderApp({ hash: "#/modules", locale: "en", auth: AUTHED, modulesState: mixed });
  assert.ok(html.includes(`${t("en", "module.routes")}: 20`), "real route count shown");
  assert.ok(html.includes(t("en", "module.state.notWired")));
  assert.ok(html.includes("ERR_MODULE_NOT_FOUND"));
  assert.ok(html.includes(t("en", "module.state.notReported")));
});

test("module page: built pages linked, others UI-not-built, no fake data", () => {
  for (const locale of LOCALES) {
    for (const slug of MODULE_SLUGS) {
      const html = renderApp({ hash: `#/modules/${slug}`, locale, auth: AUTHED, modulesState: allWired() });
      const mod = moduleBySlug(slug);
      assert.ok(html.includes(escapeHtml(mod.title[locale])), `${locale} ${slug} title`);
      const built = BUILT_MODULE_PAGES;
      if (built[slug]) {
        assert.ok(html.includes(`href="${built[slug]}"`), `${locale} ${slug} real page linked`);
        assert.ok(!html.includes(t(locale, "module.uiNotBuilt")), `${locale} ${slug} not claimed unbuilt`);
      } else {
        assert.ok(html.includes(t(locale, "module.uiNotBuilt")), `${locale} ${slug} honest UI state`);
      }
      assert.ok(html.includes('href="#/modules"') && html.includes('href="#/dashboard"'));
      assert.doesNotMatch(html, /৳|\$|%|testimonial/i, `${slug} no fake numbers/claims`);
      assert.equal((html.match(/data-action="lang"/g) ?? []).length, 1);
    }
    const anon = renderApp({ hash: "#/modules/wallet", locale, auth: ANON, modulesState: allWired() });
    assert.ok(anon.includes(t(locale, "module.signInNote")));
    const authed = renderApp({ hash: "#/modules/wallet", locale, auth: AUTHED, modulesState: allWired() });
    assert.doesNotMatch(authed, new RegExp(t(locale, "module.signInNote").slice(0, 12)));
  }
});

test("api.modules(): follows /health/modules pagination, validates shape", async () => {
  const calls = [];
  const page = (names, total) => ({
    ok: true, status: 200,
    json: async () => ({ data: {
      summary: {}, modules: names.map((name) => ({ name, wired: true, routes: 1 })),
      pagination: { total, limit: 100, offset: calls.length * 2 },
    } }),
  });
  const api = createApiClient({
    fetchImpl: async (url, opts) => {
      calls.push(url);
      assert.equal(opts.credentials, "include");
      return url.includes("offset=0") ? page(["wallet", "ai"], 3) : page(["chat"], 3);
    },
  });
  const { records, total } = await api.modules();
  assert.equal(total, 3);
  assert.deepEqual([...records.keys()].sort(), ["ai", "chat", "wallet"]);
  assert.match(calls[0], /\/health\/modules\?limit=100&offset=0$/);
  assert.match(calls[1], /offset=2$/);

  const badShape = createApiClient({
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ data: [] }) }),
  });
  await assert.rejects(() => badShape.modules(), (err) => err.kind === "bad_response");

  const partial = createApiClient({
    fetchImpl: async () => ({
      ok: true, status: 200,
      json: async () => ({ data: { modules: [], pagination: { total: 5, limit: 100, offset: 0 } } }),
    }),
  });
  await assert.rejects(() => partial.modules(), (err) => err.kind === "bad_response",
    "partial list must not pass as complete");

  const down = createApiClient({
    fetchImpl: async () => { throw new TypeError("fetch failed"); },
  });
  await assert.rejects(() => down.modules(), (err) => err.kind === "network");
});

test("dev proxy forwards /health/modules to the API (not the static shell)", async (t2) => {
  const { createServer } = await import("node:http");
  const upstream = createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify({ modules: [], pagination: { total: 0 }, seen: req.url }));
  });
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  t2.after(() => upstream.close());
  const web = await createWebServer({ apiOrigin: `http://127.0.0.1:${upstream.address().port}` });
  await new Promise((r) => web.listen(0, "127.0.0.1", r));
  t2.after(() => web.close());
  const res = await fetch(`http://127.0.0.1:${web.address().port}/health/modules?limit=100&offset=0`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.seen, "/health/modules?limit=100&offset=0");
});

test("browser wiring + styles: modules fetched live, mobile nav targets", () => {
  const main = readFileSync(new URL("../src/main.js", import.meta.url), "utf8");
  assert.match(main, /api\.modules\(\)/);
  assert.match(main, /retry-modules/);
  assert.match(main, /modulesState/);
  const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
  assert.match(css, /\.module-link\s*\{[^}]*min-height:\s*56px/);
  assert.match(css, /@media \(min-width: 640px\)[\s\S]*\.module-list/);
});

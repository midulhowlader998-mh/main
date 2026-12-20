/** Wave 28 Dev4: platform ops dashboard summary (#/ops).
 * Gate honesty is the contract: detail follows only the server's
 * effective platform permissions (platform.audit.read) — without it
 * no readiness check or module number is shown, even if state was
 * handed in. Every number rendered is the server's own (summary
 * counts / name lists, per-module status/wired/routes); a missing
 * summary is said to be missing, never totalled client-side.
 * Readiness 503 is a real answer (failing checks), not an error.
 * Server strings are escaped. Real-server proof lives in
 * real-api-e2e.test.js. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DICT, LOCALES, t } from "../src/i18n.js";
import { escapeHtml, parseRoute, renderApp } from "../src/app.js";
import { createApiClient } from "../src/api.js";
import { canViewOps, OPS_VIEW_PERMISSION } from "../src/ops-page.js";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const ANON = { status: "anonymous", me: null, profile: null, profileError: null, error: null };
const AUTHED = {
  status: "authenticated",
  me: { accountId: "ops-1", tenantId: null, authMethod: "cookie" },
  profile: { accountId: "ops-1", handle: "ops", displayName: "Ops",
    email: "ops@example.com", emailVerified: true, status: "active",
    verificationLevel: "none" },
  profileError: null, emailVerified: true, error: null,
};
const VIEW = { permissions: ["platform.audit.read"] };
const NONE = { permissions: ["platform.tenant.read"] };
const READINESS = {
  ready: false,
  checks: {
    auth: { configured: true, ok: true },
    persistence: { mode: "in-memory<script>", ok: false },
    terms: { ok: false, state: "placeholder", version: "v1" },
    futureCheck: { ok: true, detail: ["a", "b-<b>"] },
  },
};
const MODULES = {
  records: new Map([
    ["tenant", { name: "tenant", status: "loaded", wired: true, routes: 21, loadError: null }],
    ["broken-<i>", { name: "broken-<i>", status: "load-failed", wired: false,
      routes: 0, loadError: { code: "LOAD_FAILED", message: "boom <script>" } }],
  ]),
  total: 2,
  summary: { discovered: 39, loaded: 38, notLoaded: 1,
    loadFailed: ["broken-<i>"], noEntry: [], wired: ["tenant", "identity"],
    wiredRoutes: 1002 },
};
const readyState = (permissions, extra = {}) => ({
  status: "ready", permissions, permissionsError: null,
  readiness: READINESS, readinessError: null,
  modules: MODULES, modulesError: null, ...extra,
});
const render = (locale, auth, opsState) =>
  renderApp({ hash: "#/ops", locale, auth, opsState });

test("route + i18n parity: #/ops, ops keys both locales, one toggle", () => {
  assert.equal(parseRoute("#/ops").name, "ops");
  assert.equal(parseRoute("#/ops/kill-switch").name, "kill-switch");
  assert.equal(parseRoute("#/ops/terms").name, "terms-admin");
  const keys = Object.keys(DICT.bn).filter(
    (k) => k.startsWith("ops.") || k === "nav.ops");
  assert.equal(keys.length, 28, `counted ${keys.length} ops keys`);
  for (const key of keys) {
    assert.ok(DICT.bn[key]?.length > 0, `bn ${key}`);
    assert.ok(DICT.en[key]?.length > 0, `en ${key}`);
  }
  assert.equal(OPS_VIEW_PERMISSION, "platform.audit.read");
  for (const locale of LOCALES) {
    const html = render(locale, AUTHED, readyState(VIEW));
    assert.ok(html.includes(escapeHtml(t(locale, "ops.title"))), locale);
    assert.equal((html.match(/data-action="lang"/g) ?? []).length, 1,
      "exactly one toggle");
    assert.ok(html.includes('href="#/ops/kill-switch"'), "kill-switch link");
    assert.ok(html.includes('href="#/ops/terms"'), "terms-admin link");
  }
  const dash = renderApp({ hash: "#/dashboard", locale: "bn", auth: AUTHED });
  assert.ok(dash.includes('href="#/ops"'), "dashboard links ops summary");
});

test("gate: no permission / unknown / signed out claim no state", () => {
  assert.equal(canViewOps(VIEW), true);
  assert.equal(canViewOps(NONE), false);
  assert.equal(canViewOps(null), false);
  assert.equal(canViewOps({ permissions: "platform.audit.read" }), false,
    "a non-array answer grants nothing");
  for (const locale of LOCALES) {
    const denied = render(locale, AUTHED, readyState(NONE));
    assert.ok(denied.includes(escapeHtml(t(locale, "ops.noPermission"))), locale);
    assert.ok(!denied.includes("<code>persistence</code>"),
      "no check detail without permission");
    assert.ok(!denied.includes("1002"), "no module numbers without permission");
    assert.ok(denied.includes('href="#/ops/kill-switch"'),
      "links stay; their pages gate themselves");

    const unknown = render(locale, AUTHED, readyState(null, {
      permissionsError: { message: "rbac down", code: "INTERNAL" } }));
    assert.ok(unknown.includes("rbac down"), "gate failure verbatim");
    assert.ok(unknown.includes(escapeHtml(t(locale, "ops.gateUnknown"))));
    assert.ok(!unknown.includes("<code>persistence</code>"));
    assert.ok(unknown.includes('data-action="retry-ops"'));

    const signedOut = render(locale, ANON, null);
    assert.ok(signedOut.includes('href="#/login"'));
    assert.ok(!signedOut.includes("<code>persistence</code>"));
  }
});

test("readiness + modules: server values only, escaped, failing shown", () => {
  for (const locale of LOCALES) {
    const html = render(locale, AUTHED, readyState(VIEW));
    assert.ok(html.includes(escapeHtml(t(locale, "ops.notReady"))),
      "overall not-ready from the server boolean");
    assert.ok(html.includes("<code>auth</code>"));
    assert.ok(html.includes("<code>persistence</code>"));
    assert.ok(html.includes("in-memory&lt;script&gt;"), "detail escaped");
    assert.ok(!html.includes("in-memory<script>"), "no injected markup");
    assert.ok(html.includes("placeholder"), "terms detail as sent");
    assert.ok(html.includes("<code>futureCheck</code>"),
      "unknown future check rendered, not dropped");
    assert.ok(html.includes("b-&lt;b&gt;"), "list detail escaped");
    // Summary: server counts and name-list lengths, nothing computed.
    assert.ok(html.includes("<dd>39</dd>"), "discovered as sent");
    assert.ok(html.includes("<dd>1002</dd>"), "wiredRoutes as sent");
    assert.ok(html.includes(`2 ${t(locale, "ops.detailItems")}: tenant, identity`),
      "wired name list as count + names");
    assert.ok(html.includes("broken-&lt;i&gt;"), "module name escaped");
    assert.ok(html.includes("boom &lt;script&gt;"), "load error escaped");
    assert.ok(html.includes(escapeHtml(t(locale, "ops.moduleNotWired"))));
    assert.ok(html.includes(`${t(locale, "ops.moduleRoutes")}: 21`),
      "route count as sent");
  }
  // Ready true renders ready; missing summary is said, not totalled.
  const readyHtml = render("en", AUTHED, readyState(VIEW, {
    readiness: { ready: true, checks: { auth: { ok: true } } },
    modules: { records: MODULES.records, total: 2, summary: null },
  }));
  assert.ok(readyHtml.includes(escapeHtml(t("en", "ops.ready"))));
  assert.ok(readyHtml.includes(escapeHtml(t("en", "ops.summaryMissing"))));
  assert.ok(!readyHtml.includes("<dd>39</dd>"),
    "no summary numbers invented from the list");
  // Section errors are independent and verbatim.
  const errHtml = render("en", AUTHED, readyState(VIEW, {
    readiness: null,
    readinessError: { message: "ready down", code: "INTERNAL" },
  }));
  assert.ok(errHtml.includes("ready down"));
  assert.ok(errHtml.includes(escapeHtml(t("en", "ops.readinessError"))));
  assert.ok(errHtml.includes("<dd>1002</dd>"),
    "module section still shown when readiness fails");
  assert.ok(errHtml.includes('data-action="retry-ops"'));
});

test("api.readiness(): 503 body is the answer; bad shape refused", async () => {
  const calls = [];
  const client = (status, payload) => createApiClient({
    fetchImpl: async (url, opts) => {
      calls.push({ url, opts });
      return { ok: status < 300, status, json: async () => payload };
    },
    cookieReader: () => "",
  });
  const notReady = await client(503, { data: READINESS, requestId: "r1" })
    .readiness();
  assert.equal(notReady.ready, false, "503 failing checks returned, not thrown");
  assert.equal(notReady.checks.persistence.ok, false);
  assert.ok(calls[0].url.endsWith("/health/ready"));
  const ready = await client(200, { data: { ready: true, checks: {} } })
    .readiness();
  assert.equal(ready.ready, true);
  await assert.rejects(
    () => client(503, { error: { code: "INTERNAL", message: { en: "x", bn: "x" } } })
      .readiness(),
    (err) => err.kind === "bad_response" || err.code === "INTERNAL",
    "an error envelope is never dressed as readiness");
  await assert.rejects(
    () => client(200, { data: { ready: "yes", checks: {} } }).readiness(),
    (err) => err.kind === "bad_response");
  await assert.rejects(
    () => client(500, { data: READINESS }).readiness(),
    (err) => err.kind === "bad_response",
    "only 503 is accepted as a readiness answer");
});

test("api.modules(): summary passed through, null when absent", async () => {
  const page = (summary) => createApiClient({
    fetchImpl: async () => ({
      ok: true, status: 200,
      json: async () => ({ data: {
        ...(summary === undefined ? {} : { summary }),
        modules: [{ name: "tenant", status: "loaded", wired: true, routes: 21 }],
        pagination: { total: 1, limit: 100, offset: 0 },
      } }),
    }),
    cookieReader: () => "",
  });
  const withSummary = await page(MODULES.summary).modules();
  assert.deepEqual(withSummary.summary, MODULES.summary);
  assert.equal(withSummary.total, 1);
  const without = await page(undefined).modules();
  assert.equal(without.summary, null, "absent summary stays absent");
});

test("wiring: main.js gates fetches on audit.read, retry + logout clear", () => {
  const main = read("../src/main.js");
  assert.ok(main.includes("canViewOps(permissions)"),
    "detail fetched only behind the platform gate");
  assert.ok(main.includes("api.readiness()"));
  assert.ok(main.includes('el.dataset.action === "retry-ops"'));
  assert.ok(main.includes("opsState = null;"), "logout clears ops state");
  const css = read("../src/styles.css");
  assert.ok(css.includes(".ops-check"), "mobile ops card styles");
});

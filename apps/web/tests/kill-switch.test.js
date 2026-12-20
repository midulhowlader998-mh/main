/** Wave 24/25 Dev4: platform kill-switch admin page (#/ops/kill-switch).
 * Gate honesty is the contract: state and controls follow only the
 * server's effective platform permissions — no permission means no
 * state and no control, audit.read alone means view without controls,
 * toggle permission means one reason-mandatory form per flag the
 * server reported. Server refusals render verbatim; flag names,
 * reasons and history actors are escaped. Real-server proof (ops
 * toggle actually freezing registration, member refused) lives in
 * real-api-e2e.test.js. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DICT, LOCALES, t } from "../src/i18n.js";
import { escapeHtml, parseRoute, renderApp } from "../src/app.js";
import { createApiClient } from "../src/api.js";
import {
  KILL_SWITCH_MODULES, canToggleKillSwitch, canViewKillSwitch,
  validateKillSwitchToggle,
} from "../src/kill-switch-page.js";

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
const TOGGLE = { permissions: ["platform.audit.read", "platform.kill_switch.toggle"] };
const NONE = { permissions: ["platform.tenant.read"] };
const SNAPSHOT = {
  flags: { module: true, registration: false },
  history: [{ flag: "registration", value: false, by: "ops-<b>1</b>",
    reason: "incident <script>", at: "2026-12-20T00:00:00Z" }],
};
const readyState = (permissions, extra = {}) => ({
  status: "ready", permissions, permissionsError: null,
  modules: Object.fromEntries(KILL_SWITCH_MODULES.map((m) =>
    [m.slug, { snapshot: SNAPSHOT, error: null }])),
  busy: null, noticeKey: null, actionError: null, formErrors: {}, reasons: {},
  ...extra,
});
const render = (locale, auth, killSwitchState) =>
  renderApp({ hash: "#/ops/kill-switch", locale, auth, killSwitchState });

test("route + i18n parity: #/ops/kill-switch, ks keys both locales, one toggle", () => {
  assert.equal(parseRoute("#/ops/kill-switch").name, "kill-switch");
  const keys = Object.keys(DICT.bn).filter((k) => k.startsWith("ks.") || k === "nav.killSwitch");
  assert.equal(keys.length, 17, `counted ${keys.length} kill-switch keys`);
  for (const key of keys) {
    assert.ok(DICT.bn[key]?.length > 0, `bn ${key}`);
    assert.ok(DICT.en[key]?.length > 0, `en ${key}`);
  }
  // Wave 25: every snapshot-GET module (15). POST-only switches
  // (miniapps/search/reputation) have no snapshot and stay absent.
  assert.equal(KILL_SWITCH_MODULES.length, 15, "all snapshot modules");
  assert.equal(KILL_SWITCH_MODULES[0].slug, "identity");
  assert.deepEqual(KILL_SWITCH_MODULES.map((m) => m.path), [
    "/api/v1/identity/kill-switch", "/api/v1/tenants/kill-switch",
    "/api/v1/sso/kill-switch", "/api/v1/community/kill-switch",
    "/api/v1/earning/kill-switch", "/api/v1/ai/kill-switch",
    "/api/v1/developer/kill-switch", "/api/v1/site-builder/kill-switch",
    "/api/v1/ads/kill-switch", "/api/v1/automation/kill-switch",
    "/api/v1/analytics/kill-switch", "/api/v1/files/kill-switch",
    "/api/v1/audit/kill-switch", "/api/v1/domains/kill-switch",
    "/api/v1/language/kill-switch",
  ]);
  // infra-wiring reads `value`; the other eleven read `enabled`.
  assert.deepEqual(KILL_SWITCH_MODULES.filter((m) => m.field === "value")
    .map((m) => m.slug), ["files", "audit", "domains", "language"]);
  assert.equal(KILL_SWITCH_MODULES.filter((m) => m.field === "enabled").length, 11);
  for (const locale of LOCALES) {
    const html = render(locale, AUTHED, readyState(TOGGLE));
    assert.ok(html.includes(t(locale, "ks.title")), locale);
    assert.equal((html.match(/data-action="lang"/g) ?? []).length, 1, "exactly one toggle");
  }
  // Dashboard (signed in) links the admin page; the page gates itself.
  const dash = renderApp({ hash: "#/dashboard", locale: "bn", auth: AUTHED });
  assert.ok(dash.includes('href="#/ops/kill-switch"'));
  assert.ok(dash.includes(t("bn", "nav.killSwitch")));
});

test("gate matrix: no permission / view-only / toggle / unknown / signed out", () => {
  assert.equal(canViewKillSwitch(VIEW), true);
  assert.equal(canToggleKillSwitch(VIEW), false);
  assert.equal(canToggleKillSwitch(TOGGLE), true);
  assert.equal(canViewKillSwitch(NONE), false);
  assert.equal(canViewKillSwitch(null), false);
  assert.equal(canToggleKillSwitch({ permissions: "platform.kill_switch.toggle" }),
    false, "a non-array answer grants nothing");

  for (const locale of LOCALES) {
    const denied = render(locale, AUTHED, readyState(NONE));
    assert.ok(denied.includes(escapeHtml(t(locale, "ks.noPermission"))), locale);
    assert.ok(!denied.includes('data-page-form="kill-switch-toggle"'),
      "no control without permission");
    assert.ok(!denied.includes("<code>registration</code>"),
      "no state claimed without permission");

    const viewOnly = render(locale, AUTHED, readyState(VIEW));
    assert.ok(viewOnly.includes(escapeHtml(t(locale, "ks.viewOnly"))), locale);
    assert.ok(viewOnly.includes("<code>registration</code>"), "state shown to auditor");
    assert.ok(viewOnly.includes(t(locale, "ks.off")), "off state labelled");
    assert.ok(!viewOnly.includes('data-page-form="kill-switch-toggle"'),
      "view-only: no toggle control offered");
    assert.ok(!viewOnly.includes('name="reason"'));

    const gateFailed = render(locale, AUTHED, {
      status: "ready", permissions: null, modules: {},
      permissionsError: { message: "rbac <b>down</b>", code: "MODULE_DISABLED" },
    });
    assert.ok(gateFailed.includes("rbac &lt;b&gt;down&lt;/b&gt;"), "gate error verbatim");
    assert.ok(gateFailed.includes(escapeHtml(t(locale, "ks.gateUnknown"))));
    assert.ok(gateFailed.includes('data-action="retry-kill-switch"'));
    assert.ok(!gateFailed.includes('data-page-form="kill-switch-toggle"'));

    const checking = render(locale, AUTHED, null);
    assert.ok(checking.includes(t(locale, "page.checking")));
    assert.ok(!checking.includes('data-page-form="kill-switch-toggle"'));

    const anon = render(locale, ANON, readyState(TOGGLE));
    assert.ok(anon.includes(escapeHtml(t(locale, "page.signIn"))), "signed out: sign-in gate");
    assert.ok(!anon.includes('data-page-form="kill-switch-toggle"'));
    assert.ok(!anon.includes("<code>registration</code>"));
  }
});

test("toggle forms: per server flag, reason mandatory, escaped, busy + errors", () => {
  for (const locale of LOCALES) {
    const html = render(locale, AUTHED, readyState(TOGGLE, {
      reasons: { "identity:module": 'freeze "now" <b>' },
      formErrors: { "identity:registration": "ks.reasonRequired" },
      busy: "identity:module",
      actionError: { message: "refused <i>by</i> server", code: "PERMISSION_DENIED" },
    }));
    const forms = html.match(/data-page-form="kill-switch-toggle"/g) ?? [];
    assert.equal(forms.length, 30, "15 modules x 2 server-reported flags");
    assert.match(html, /data-module="identity" data-flag="module"\s+data-enabled="false"/,
      "on flag offers turn-off");
    assert.match(html, /data-module="identity" data-flag="registration"\s+data-enabled="true"/,
      "off flag offers turn-on");
    assert.equal((html.match(/name="reason"[^>]*required/g) ?? []).length, 30,
      "every form demands a reason");
    assert.ok(html.includes(t(locale, "ks.reason")));
    assert.ok(html.includes(t(locale, "ks.disable")));
    assert.ok(html.includes(t(locale, "ks.enable")));
    assert.ok(html.includes(t(locale, "ks.reasonRequired")), "client reason error shown");
    assert.ok(html.includes("refused &lt;i&gt;by&lt;/i&gt; server"),
      "server refusal verbatim and escaped");
    assert.ok(html.includes("PERMISSION_DENIED"));
    assert.ok(html.includes('value="freeze &quot;now&quot; &lt;b&gt;"'),
      "typed reason preserved and escaped");
    assert.ok(html.includes("ops-&lt;b&gt;1&lt;/b&gt;"), "history actor escaped");
    assert.ok(html.includes("incident &lt;script&gt;"), "history reason escaped");
    assert.ok(!html.includes("<script>"), "no injected markup");
    assert.match(html, /disabled aria-busy="true"/, "in-flight toggle disabled");
  }
  // A module whose snapshot fetch was refused shows that refusal only.
  const partial = render("en", AUTHED, readyState(TOGGLE, {
    modules: { identity: { snapshot: null,
      error: { message: "no audit read", code: "PERMISSION_DENIED" } } },
  }));
  assert.ok(partial.includes("no audit read"));
  assert.ok(partial.includes('data-action="retry-kill-switch"'));
  assert.ok(!partial.includes('data-module="identity"'),
    "no invented flag control for a refused module");

  assert.deepEqual(validateKillSwitchToggle({ reason: "  incident  " }),
    { values: { reason: "incident" }, errors: {} });
  assert.equal(validateKillSwitchToggle({ reason: "   " }).errors.reason,
    "ks.reasonRequired");
  assert.equal(validateKillSwitchToggle({}).errors.reason, "ks.reasonRequired");
});

test("api client: snapshot/toggle paths, CSRF write, path guard, bad shape", async () => {
  const calls = [];
  const api = createApiClient({ cookieReader: () => "__Host-csrf=csrf-9",
    fetchImpl: async (url, opts) => { calls.push({ url, opts });
      return { ok: true, status: 200, json: async () => ({ requestId: "r",
        data: opts.method === "GET"
          ? { flags: { module: true }, history: [] }
          : { flag: "module", value: false, by: "ops-1", reason: "x", at: "t" } }) }; } });
  const snap = await api.killSwitchSnapshot("/api/v1/identity/kill-switch");
  assert.deepEqual(snap.flags, { module: true });
  const record = await api.killSwitchToggle("/api/v1/tenants/kill-switch",
    { flag: "creation", enabled: false, reason: "freeze" });
  assert.equal(record.value, false);
  assert.deepEqual(calls.map((c) => `${c.opts.method} ${c.url}`), [
    "GET /api/v1/identity/kill-switch",
    "POST /api/v1/tenants/kill-switch",
  ]);
  assert.deepEqual(JSON.parse(calls[1].opts.body),
    { flag: "creation", enabled: false, reason: "freeze" });
  assert.equal(calls[1].opts.headers["x-csrf-token"], "csrf-9",
    "toggle is a CSRF-protected cookie write");
  // Wave 25: infra modules send `value`, never `enabled`.
  await api.killSwitchToggle("/api/v1/files/kill-switch",
    { flag: "uploads", enabled: false, reason: "freeze", field: "value" });
  assert.deepEqual(JSON.parse(calls.at(-1).opts.body),
    { flag: "uploads", value: false, reason: "freeze" });
  await assert.rejects(() => api.killSwitchToggle("/api/v1/files/kill-switch",
    { flag: "uploads", enabled: false, reason: "x", field: "tenantId" }),
    TypeError, "only enabled/value may be sent");
  await assert.rejects(() => api.killSwitchSnapshot("/api/v1/identity/profile"),
    TypeError, "non-kill-switch path refused client-side");
  await assert.rejects(() => api.killSwitchToggle("https://evil.example/kill-switch",
    { flag: "module", enabled: false, reason: "x" }), TypeError);

  const badShape = createApiClient({ cookieReader: () => "",
    fetchImpl: async () => ({ ok: true, status: 200,
      json: async () => ({ data: { nope: true }, requestId: "r" }) }) });
  const err = await badShape.killSwitchSnapshot("/api/v1/ai/kill-switch")
    .catch((e) => e);
  assert.equal(err.kind, "bad_response",
    "snapshot without flags is an honest error, not an empty state");
});

test("main wiring + mobile CSS: gate before fetch, reason before send", () => {
  const main = read("../src/main.js");
  assert.match(main, /canViewKillSwitch\(permissions\)\s*\n?\s*\? await fetchKillSwitchModules\(\) : \{\}/,
    "snapshots fetched only behind audit.read");
  assert.match(main, /validateKillSwitchToggle\(raw\)/, "reason validated before send");
  assert.match(main, /canToggleKillSwitch\(killSwitchState\?\.permissions\)/,
    "toggle permission re-checked at submit");
  assert.match(main, /retry-kill-switch/);
  assert.match(main, /routeName === "kill-switch"\) void loadKillSwitch\(\)/);
  const css = read("../src/styles.css");
  assert.match(css, /\.ks-form \.btn \{ min-height: 48px; \}/, "touch target");
  assert.match(css, /\.ks-flag-head \{[^}]*flex-wrap: wrap/, "wraps on mobile");
});

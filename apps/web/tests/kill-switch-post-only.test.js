/** Wave 30 Dev4: POST-only kill-switch ops page
 * (#/ops/kill-switch-post-only) — search / reputation / miniapps.
 * Gate honesty is the contract: without platform.audit.read no
 * state and no blind toggle (even toggle-only); audit-only is
 * view-only. Miniapps with no platform audit event is unknown,
 * never assumed enabled, with both explicit set actions. Reason
 * rules are the server's own (search none, reputation disable,
 * miniapps always). Partial failure stays partial; server
 * strings are escaped. Real-server proof lives in
 * real-api-e2e.test.js. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DICT, LOCALES, t } from "../src/i18n.js";
import { escapeHtml, parseRoute, renderApp } from "../src/app.js";
import {
  POST_ONLY_KILL_SWITCH_SYSTEMS, createApiClient,
  postOnlyKillSwitchSystem, postOnlyReasonRequired,
} from "../src/api.js";
import {
  postOnlyCounts, validatePostOnlyToggle,
} from "../src/kill-switch-post-only-page.js";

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
const TOGGLE_ONLY = { permissions: ["platform.kill_switch.toggle"] };
const NONE = { permissions: ["platform.tenant.read"] };

const searchState = (enabled = true) => ({ systemId: "search", enabled,
  source: "stats", documents: 3, terms: 9,
  killedTenants: ["tenant-<b>1</b>"], killReason: null, entries: null,
  lastEvent: null, auditTotal: null });
const reputationState = (enabled = true) => ({ systemId: "reputation",
  enabled, source: "status", documents: null, terms: null,
  killedTenants: null, entries: 7, lastEvent: null, auditTotal: null,
  killReason: enabled ? null
    : { by: "ops-<i>1</i>", reason: "incident <script>", at: "2026-12-20T00:00:00Z" } });
const miniappsState = (enabled = null) => ({ systemId: "miniapps", enabled,
  source: "audit", documents: null, terms: null, killedTenants: null,
  killReason: null, entries: null, auditTotal: 4,
  lastEvent: enabled === null ? null
    : { action: enabled ? "platform.revived" : "platform.killed",
      at: "2026-12-20T00:00:00Z", actorId: "ops-<u>1</u>",
      reason: "maint <b>window</b>" } });

const readyState = (permissions, extra = {}) => ({
  status: "ready", permissions, permissionsError: null,
  systems: {
    search: { state: searchState(true), error: null },
    reputation: { state: reputationState(false), error: null },
    miniapps: { state: miniappsState(null), error: null },
  },
  busy: null, noticeKey: null, actionError: null, formErrors: {}, reasons: {},
  ...extra,
});
const render = (locale, auth, killSwitchPostOnlyState) =>
  renderApp({ hash: "#/ops/kill-switch-post-only", locale, auth,
    killSwitchPostOnlyState });

test("route + catalog + i18n parity: 3 systems, po keys both locales, one toggle", () => {
  assert.equal(parseRoute("#/ops/kill-switch-post-only").name,
    "kill-switch-post-only");
  assert.deepEqual(POST_ONLY_KILL_SWITCH_SYSTEMS.map((s) =>
    [s.id, s.statePath, s.togglePath, s.source, s.reasonRule]), [
    ["search", "/api/v1/search/stats", "/api/v1/search/kill-switch", "stats", "never"],
    ["reputation", "/api/v1/reputation/status", "/api/v1/reputation/kill-switch", "status", "disable"],
    ["miniapps", "/api/v1/miniapps/audit", "/api/v1/miniapps/platform/kill-switch", "audit", "always"],
  ]);
  const keys = Object.keys(DICT.bn)
    .filter((k) => k.startsWith("po.") || k === "nav.killSwitchPostOnly");
  assert.equal(keys.length, 23, `counted ${keys.length} post-only keys`);
  for (const key of keys) {
    assert.ok(DICT.bn[key]?.length > 0, `bn ${key}`);
    assert.ok(DICT.en[key]?.length > 0, `en ${key}`);
  }
  // Server reason rules, exactly.
  const [search, reputation, miniapps] = POST_ONLY_KILL_SWITCH_SYSTEMS;
  assert.equal(postOnlyReasonRequired(search, false), false);
  assert.equal(postOnlyReasonRequired(search, true), false);
  assert.equal(postOnlyReasonRequired(reputation, false), true);
  assert.equal(postOnlyReasonRequired(reputation, true), false);
  assert.equal(postOnlyReasonRequired(miniapps, false), true);
  assert.equal(postOnlyReasonRequired(miniapps, true), true);
  assert.equal(postOnlyKillSwitchSystem("identity"), null,
    "snapshot systems never join the POST-only catalog");
  for (const locale of LOCALES) {
    const html = render(locale, AUTHED, readyState(TOGGLE));
    assert.ok(html.includes(t(locale, "po.title")), locale);
    assert.equal((html.match(/data-action="lang"/g) ?? []).length, 1,
      "exactly one বাংলা|EN toggle");
  }
  const dash = renderApp({ hash: "#/dashboard", locale: "bn", auth: AUTHED });
  assert.ok(dash.includes('href="#/ops/kill-switch-post-only"'),
    "dashboard links the page; the page gates itself");
  const ops = renderApp({ hash: "#/ops", locale: "bn", auth: AUTHED,
    opsState: { status: "ready", permissions: NONE, permissionsError: null } });
  assert.ok(ops.includes('href="#/ops/kill-switch-post-only"'),
    "ops summary links the page");
});

test("gate matrix: none / toggle-only / view-only / gate error / signed out", () => {
  for (const locale of LOCALES) {
    for (const permissions of [NONE, TOGGLE_ONLY]) {
      const denied = render(locale, AUTHED, readyState(permissions));
      assert.ok(denied.includes(escapeHtml(t(locale, "po.noAudit"))), locale);
      assert.ok(!denied.includes('data-page-form="kill-switch-post-only-toggle"'),
        "no blind toggle without audit.read");
      assert.ok(!denied.includes("tenant-&lt;b&gt;1&lt;/b&gt;"),
        "no state claimed without audit.read");
    }
    const viewOnly = render(locale, AUTHED, readyState(VIEW));
    assert.ok(viewOnly.includes(escapeHtml(t(locale, "ks.viewOnly"))), locale);
    assert.ok(viewOnly.includes("tenant-&lt;b&gt;1&lt;/b&gt;"),
      "state shown to auditor, escaped");
    assert.ok(!viewOnly.includes('data-page-form="kill-switch-post-only-toggle"'),
      "view-only: no toggle control offered");
    assert.ok(!viewOnly.includes('name="reason"'));

    const gateFailed = render(locale, AUTHED, {
      status: "ready", permissions: null, systems: {},
      permissionsError: { message: "rbac <b>down</b>", code: "MODULE_DISABLED" },
    });
    assert.ok(gateFailed.includes("rbac &lt;b&gt;down&lt;/b&gt;"),
      "gate error verbatim and escaped");
    assert.ok(gateFailed.includes(escapeHtml(t(locale, "ks.gateUnknown"))));
    assert.ok(gateFailed.includes('data-action="retry-kill-switch-post-only"'));
    assert.ok(!gateFailed.includes('data-page-form="kill-switch-post-only-toggle"'));

    const checking = render(locale, AUTHED, null);
    assert.ok(checking.includes(t(locale, "page.checking")));
    assert.ok(!checking.includes('data-page-form="kill-switch-post-only-toggle"'));

    const anon = render(locale, ANON, readyState(TOGGLE));
    assert.ok(anon.includes(escapeHtml(t(locale, "page.signIn"))));
    assert.ok(!anon.includes('data-page-form="kill-switch-post-only-toggle"'));
    assert.ok(!anon.includes("tenant-&lt;b&gt;1&lt;/b&gt;"));
  }
});

test("forms follow server reason rules; unknown miniapps offers both sets", () => {
  for (const locale of LOCALES) {
    // search on -> disable (no reason), reputation off -> enable
    // (no reason), miniapps unknown -> both (reason each): 4 forms,
    // exactly 2 reason inputs.
    const html = render(locale, AUTHED, readyState(TOGGLE, {
      busy: "miniapps",
      reasons: { "miniapps:false": 'freeze "now" <b>' },
      formErrors: { "miniapps:true": "ks.reasonRequired" },
      actionError: { message: "refused <i>by</i> server", code: "PERMISSION_DENIED" },
    }));
    assert.equal((html.match(/data-page-form="kill-switch-post-only-toggle"/g) ?? []).length,
      4, "search flip + reputation flip + both unknown sets");
    assert.match(html, /data-system="search" data-enabled="false"/);
    assert.match(html, /data-system="reputation" data-enabled="true"/);
    assert.match(html, /data-system="miniapps" data-enabled="true"/);
    assert.match(html, /data-system="miniapps" data-enabled="false"/);
    assert.equal((html.match(/name="reason"[^>]*required/g) ?? []).length, 2,
      "only miniapps asks a reason here (search never, reputation enable no)");
    assert.ok(html.includes(escapeHtml(t(locale, "po.noReason"))),
      "search says why no reason is asked");
    assert.ok(html.includes(escapeHtml(t(locale, "po.auditUnknown"))),
      "unknown is named, never assumed enabled");
    assert.ok(html.includes(escapeHtml(t(locale, "po.unknownShort"))));
    assert.ok(html.includes(escapeHtml(t(locale, "po.sourceStats"))));
    assert.ok(html.includes(escapeHtml(t(locale, "po.sourceStatus"))));
    assert.ok(html.includes(escapeHtml(t(locale, "po.sourceAudit"))));
    assert.ok(html.includes("ops-&lt;i&gt;1&lt;/i&gt;"), "kill actor escaped");
    assert.ok(html.includes("incident &lt;script&gt;"), "kill reason escaped");
    assert.ok(!html.includes("<script>"), "no injected markup");
    assert.ok(html.includes('value="freeze &quot;now&quot; &lt;b&gt;"'),
      "typed reason preserved and escaped");
    assert.ok(html.includes("refused &lt;i&gt;by&lt;/i&gt; server"),
      "server refusal verbatim and escaped");
    assert.ok(html.includes(t(locale, "ks.reasonRequired")));
    assert.match(html, /disabled aria-busy="true"/, "in-flight system disabled");
    // Counted line: loaded 3/3, on 1, off 1, unknown 1, failed 0.
    assert.ok(html.includes(`${t(locale, "po.loaded")}: 3/3`), "counts from rows");
  }
  // Reputation on -> disable demands a reason; miniapps known off
  // -> one enable form with reason; search off -> enable, none.
  const flipped = render("en", AUTHED, readyState(TOGGLE, {
    systems: {
      search: { state: searchState(false), error: null },
      reputation: { state: reputationState(true), error: null },
      miniapps: { state: miniappsState(false), error: null },
    },
  }));
  assert.equal((flipped.match(/data-page-form="kill-switch-post-only-toggle"/g) ?? []).length, 3);
  assert.equal((flipped.match(/name="reason"[^>]*required/g) ?? []).length, 2,
    "reputation disable + miniapps enable both demand a reason");
  assert.ok(flipped.includes("platform.killed"), "last event shown");
  assert.ok(flipped.includes("ops-&lt;u&gt;1&lt;/u&gt;"), "event actor escaped");
  assert.ok(flipped.includes("maint &lt;b&gt;window&lt;/b&gt;"),
    "event reason escaped");

  assert.deepEqual(postOnlyCounts(readyState(TOGGLE)),
    { catalogTotal: 3, loaded: 3, enabled: 1, disabled: 1, unknown: 1, failed: 0 });
  const [search, reputation, miniapps] = POST_ONLY_KILL_SWITCH_SYSTEMS;
  assert.deepEqual(validatePostOnlyToggle(search, false, {}),
    { values: { reason: "" }, errors: {} }, "search: no reason asked");
  assert.equal(validatePostOnlyToggle(reputation, false, { reason: " " })
    .errors.reason, "ks.reasonRequired");
  assert.deepEqual(validatePostOnlyToggle(reputation, true, {}).errors, {});
  assert.equal(validatePostOnlyToggle(miniapps, true, {}).errors.reason,
    "ks.reasonRequired");
  assert.equal(validatePostOnlyToggle(miniapps, false,
    { reason: "x".repeat(501) }).errors.reason, "po.reasonTooLong",
    "over-long reason refused locally");
});

test("partial failure stays partial: one error beside real answers", () => {
  const html = render("en", AUTHED, readyState(TOGGLE, {
    systems: {
      search: { state: searchState(true), error: null },
      reputation: { state: null,
        error: { message: "status <down>", code: "MODULE_DISABLED" } },
      miniapps: { state: miniappsState(true), error: null },
    },
  }));
  assert.ok(html.includes("status &lt;down&gt;"), "verbatim error, escaped");
  assert.ok(html.includes("MODULE_DISABLED"));
  assert.ok(!html.includes('data-system="reputation"'),
    "no invented control for the failed system");
  assert.match(html, /data-system="search" data-enabled="false"/,
    "other systems keep their real controls");
  assert.match(html, /data-system="miniapps" data-enabled="false"/);
  assert.ok(html.includes('data-action="retry-kill-switch-post-only"'));
  assert.deepEqual(postOnlyCounts({ systems: {
    search: { state: searchState(true), error: null },
    reputation: { state: null, error: { message: "x" } },
    miniapps: { state: miniappsState(null), error: null },
  } }), { catalogTotal: 3, loaded: 2, enabled: 1, disabled: 0, unknown: 1, failed: 1 });
});

test("api client: state parse, toggle bodies, local refusals, bad shapes", async () => {
  const calls = [];
  const answers = {
    "GET /api/v1/search/stats": { documents: 3, terms: 9, enabled: true,
      killedTenants: ["t1"] },
    "GET /api/v1/reputation/status": { enabled: false, entries: 7,
      headHash: "abc", killReason: { by: "ops-1", reason: "incident",
        at: "2026-12-20T00:00:00Z" } },
    "GET /api/v1/miniapps/audit": { audit: [
      { action: "app.published", at: "t0", actorId: "a1" },
      { action: "platform.killed", at: "t1", actorId: "ops-1", reason: "m" },
      { action: "platform.revived", at: "t2", actorId: "ops-1", reason: "done" },
    ] },
    "POST /api/v1/search/kill-switch": { tenantId: null, enabled: false },
    "POST /api/v1/reputation/kill-switch": { enabled: true, entries: 7,
      headHash: "abc", killReason: null },
    "POST /api/v1/miniapps/platform/kill-switch":
      { platformKilled: { actorId: "ops-1", reason: "maint", at: "t3" } },
  };
  const api = createApiClient({ cookieReader: () => "__Host-csrf=csrf-9",
    fetchImpl: async (url, opts) => { calls.push({ url, opts });
      return { ok: true, status: 200, json: async () => ({ requestId: "r",
        data: answers[`${opts.method} ${url}`] }) }; } });

  const search = await api.postOnlyKillSwitchState("search");
  assert.deepEqual([search.enabled, search.documents, search.killedTenants],
    [true, 3, ["t1"]]);
  const reputation = await api.postOnlyKillSwitchState("reputation");
  assert.equal(reputation.enabled, false);
  assert.equal(reputation.killReason.reason, "incident");
  const miniapps = await api.postOnlyKillSwitchState("miniapps");
  assert.equal(miniapps.enabled, true, "last platform event revived");
  assert.equal(miniapps.lastEvent.action, "platform.revived");
  assert.equal(miniapps.auditTotal, 3);

  await api.togglePostOnlyKillSwitch("search", { enabled: false });
  assert.deepEqual(JSON.parse(calls.at(-1).opts.body), { killed: true },
    "search sends no reason");
  assert.equal(calls.at(-1).opts.headers["x-csrf-token"], "csrf-9",
    "toggle is a CSRF-protected cookie write");
  await api.togglePostOnlyKillSwitch("reputation", { enabled: true });
  assert.deepEqual(JSON.parse(calls.at(-1).opts.body), { enabled: true });
  await api.togglePostOnlyKillSwitch("miniapps",
    { enabled: false, reason: " maint " });
  assert.deepEqual(JSON.parse(calls.at(-1).opts.body),
    { killed: true, reason: "maint" });

  // Local refusals: zero network.
  const before = calls.length;
  await assert.rejects(() => api.postOnlyKillSwitchState("identity"), TypeError);
  await assert.rejects(() => api.togglePostOnlyKillSwitch("search",
    { enabled: "false" }), TypeError);
  await assert.rejects(() => api.togglePostOnlyKillSwitch("reputation",
    { enabled: false }), TypeError, "reputation disable needs a reason");
  await assert.rejects(() => api.togglePostOnlyKillSwitch("miniapps",
    { enabled: true, reason: "  " }), TypeError,
    "miniapps always needs a reason");
  await assert.rejects(() => api.togglePostOnlyKillSwitch("miniapps",
    { enabled: true, reason: "x".repeat(501) }), TypeError);
  assert.equal(calls.length, before, "local refusals made no request");

  // Miniapps with no platform event: unknown, not enabled.
  const emptyAudit = createApiClient({ cookieReader: () => "",
    fetchImpl: async () => ({ ok: true, status: 200, json: async () =>
      ({ data: { audit: [{ action: "app.published", at: "t", actorId: "a" }] },
        requestId: "r" }) }) });
  const unknown = await emptyAudit.postOnlyKillSwitchState("miniapps");
  assert.equal(unknown.enabled, null);
  assert.equal(unknown.lastEvent, null);

  // Malformed success shapes are bad_response, never a guessed state.
  const badShapes = [
    ["search", { enabled: "yes", documents: 0, terms: 0, killedTenants: [] }],
    ["reputation", { enabled: true, entries: 0, headHash: "h",
      killReason: { by: "o", reason: "r", at: "t" } }], // enabled+reason
    ["reputation", { enabled: false, entries: 0, headHash: "h",
      killReason: null }], // disabled without reason record
    ["miniapps", { audit: [{ action: "platform.killed" }] }],
    ["miniapps", { nope: true }],
  ];
  for (const [systemId, data] of badShapes) {
    const bad = createApiClient({ cookieReader: () => "",
      fetchImpl: async () => ({ ok: true, status: 200,
        json: async () => ({ data, requestId: "r" }) }) });
    const err = await bad.postOnlyKillSwitchState(systemId).catch((e) => e);
    assert.equal(err.kind, "bad_response", `${systemId} bad shape refused`);
  }
  // Toggle answer that contradicts the request is bad_response.
  const lying = createApiClient({ cookieReader: () => "__Host-csrf=c",
    fetchImpl: async () => ({ ok: true, status: 200, json: async () =>
      ({ data: { tenantId: null, enabled: true }, requestId: "r" }) }) });
  const err = await lying.togglePostOnlyKillSwitch("search",
    { enabled: false }).catch((e) => e);
  assert.equal(err.kind, "bad_response");
});

test("main wiring + mobile CSS: gate before fetch, re-read proof before success", () => {
  const main = read("../src/main.js");
  assert.match(main,
    /canViewKillSwitch\(permissions\)\s*\n?\s*\? await fetchPostOnlySystems\(\) : \{\}/,
    "state surfaces fetched only behind audit.read");
  assert.match(main, /validatePostOnlyToggle\(system, enabled, raw\)/,
    "server reason rule validated before send");
  assert.match(main, /canToggleKillSwitch\(killSwitchPostOnlyState\?\.permissions\)/,
    "toggle permission re-checked at submit");
  assert.match(main, /current\.enabled === enabled/,
    "already-known state refused locally");
  assert.match(main,
    /await api\.togglePostOnlyKillSwitch[\s\S]*?await api\.postOnlyKillSwitchState\(system\.id\)/,
    "state re-read after the POST");
  assert.match(main, /reread\.enabled !== enabled/,
    "success only when the re-read shows the new value");
  assert.match(main, /retry-kill-switch-post-only/);
  assert.match(main,
    /routeName === "kill-switch-post-only"\) void loadKillSwitchPostOnly\(\)/);
  const css = read("../src/styles.css");
  assert.match(css, /\.po-detail \{[^}]*overflow-wrap: anywhere/,
    "detail wraps on mobile");
  assert.match(css, /\.ks-form \.btn \{ min-height: 48px; \}/, "touch target");
});

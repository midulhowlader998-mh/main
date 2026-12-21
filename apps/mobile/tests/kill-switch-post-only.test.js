/** Wave 29 Dev5: POST-only kill-switch systems (search /
 * reputation / miniapps) — state from each system's own
 * audit-gated read, toggle POST-only, re-read proof. Fake
 * fetch/api here; real-server proof in real-api-e2e.test.js. */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ApiError, KILL_SWITCH_SYSTEMS, POST_ONLY_KILL_SWITCH_SYSTEMS,
  createMobileApiClient, postOnlyKillSwitchSystem,
  postOnlyReasonRequired,
} from "../src/api-client.js";
import {
  POST_ONLY_KILL_SWITCH_UNKNOWN, loadPostOnlyKillSwitch,
  postOnlyKillSwitchCounts, togglePostOnlyKillSwitch,
} from "../src/kill-switch-post-only.js";
import {
  postOnlyKillSwitchScreen, profileScreen, screenForRoute,
} from "../src/screens.js";
import { guardRoute, parseDeepLink } from "../src/navigation.js";
import { MODULE_SLUGS } from "../src/modules.js";
import { DICT } from "../src/i18n.js";

const signedIn = { status: "signedIn", accountId: "ops1",
  emailVerified: true, tenantId: null, error: null };
const AUDIT = "platform.audit.read";
const TOGGLE = "platform.kill_switch.toggle";

/** Recording fake fetch; CSRF answered inline like the server. */
function fakeFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    const method = opts.method ?? "GET";
    const body = opts.body ? JSON.parse(opts.body) : null;
    calls.push({ url, method, body });
    const data = url.endsWith("/auth/csrf") ? { csrfToken: "c1" }
      : handler(url, method, body);
    return { ok: true, status: 200, json: async () => ({ data }) };
  };
  return { calls, fetchImpl };
}
const client = (fetchImpl) => createMobileApiClient({
  base: "http://127.0.0.1:9", dev: true, fetchImpl });

const searchStats = (over = {}) => ({ documents: 3, terms: 9,
  enabled: true, killedTenants: ["t9"], ...over });
const repStatus = (over = {}) => ({ enabled: true, killReason: null,
  entries: 4, headHash: "h1", ...over });
const auditEvent = (action, over = {}) => ({ action,
  at: "2026-12-20T00:00:00Z", actorId: "ops1", slug: null,
  reason: "incident", ...over });

test("catalog drift: POST-only ids are catalog modules, disjoint from snapshot systems, paths unique", () => {
  const ids = POST_ONLY_KILL_SWITCH_SYSTEMS.map((s) => s.id);
  assert.deepEqual(ids, ["search", "reputation", "miniapps"]);
  for (const id of ids) assert.ok(MODULE_SLUGS.includes(id), id);
  const snapshotIds = new Set(KILL_SWITCH_SYSTEMS.map((s) => s.id));
  for (const id of ids) assert.ok(!snapshotIds.has(id), id);
  const paths = POST_ONLY_KILL_SWITCH_SYSTEMS
    .flatMap((s) => [s.statePath, s.togglePath]);
  assert.equal(new Set(paths).size, paths.length);
  assert.equal(postOnlyKillSwitchSystem("identity"), null);
  assert.equal(postOnlyKillSwitchSystem("nope"), null);
  // Reason rules are the server's own, per system.
  const byId = Object.fromEntries(
    POST_ONLY_KILL_SWITCH_SYSTEMS.map((s) => [s.id, s]));
  assert.equal(postOnlyReasonRequired(byId.search, false), false);
  assert.equal(postOnlyReasonRequired(byId.reputation, false), true);
  assert.equal(postOnlyReasonRequired(byId.reputation, true), false);
  assert.equal(postOnlyReasonRequired(byId.miniapps, false), true);
  assert.equal(postOnlyReasonRequired(byId.miniapps, true), true);
});

test("client state: search stats / reputation status parse verbatim, invariants cross-checked", async () => {
  const { fetchImpl, calls } = fakeFetch((url) => {
    if (url.endsWith("/search/stats")) return searchStats();
    if (url.endsWith("/reputation/status")) {
      return repStatus({ enabled: false,
        killReason: { by: "ops1", reason: "abuse", at: "2026-12-20T00:00:00Z" } });
    }
    throw new Error(url);
  });
  const api = client(fetchImpl);
  const search = await api.postOnlyKillSwitchState("search");
  assert.equal(search.enabled, true);
  assert.equal(search.source, "stats");
  assert.deepEqual(search.killedTenants, ["t9"]);
  assert.equal(search.documents, 3);
  const rep = await api.postOnlyKillSwitchState("reputation");
  assert.equal(rep.enabled, false);
  assert.equal(rep.killReason.reason, "abuse");
  assert.equal(rep.entries, 4);
  assert.deepEqual(calls.map((c) => c.method), ["GET", "GET"]);

  // Malformed / self-contradicting answers are bad_response.
  for (const [id, data] of [
    ["search", searchStats({ enabled: "yes" })],
    ["search", searchStats({ killedTenants: [42] })],
    ["search", searchStats({ documents: -1 })],
    ["reputation", repStatus({ enabled: false })], // no killReason
    ["reputation", repStatus({ killReason:
      { by: "o", reason: "r", at: "t" } })], // enabled + killReason
    ["reputation", repStatus({ headHash: "" })],
    ["miniapps", { audit: [{ action: "platform.killed" }] }],
    ["miniapps", { audit: "nope" }],
  ]) {
    const bad = client(fakeFetch(() => data).fetchImpl);
    await assert.rejects(bad.postOnlyKillSwitchState(id),
      (err) => err.kind === "bad_response", id);
  }
  // Unknown system: local refusal, zero network.
  const { fetchImpl: f2, calls: c2 } = fakeFetch(() => ({}));
  await assert.rejects(client(f2).postOnlyKillSwitchState("identity"),
    (err) => err.code === "err.killSwitchFlag");
  assert.equal(c2.length, 0);
});

test("client state: miniapps is audit-derived; no platform event stays unknown, never enabled", async () => {
  const cases = [
    [{ audit: [] }, null, null],
    [{ audit: [auditEvent("app.killed", { slug: "x" })] }, null, null],
    [{ audit: [auditEvent("platform.killed")] }, false, "platform.killed"],
    [{ audit: [auditEvent("platform.killed"),
      auditEvent("platform.revived", { reason: "fixed" })] },
      true, "platform.revived"],
    [{ audit: [auditEvent("platform.revived"),
      auditEvent("platform.killed", { reason: "again" })] },
      false, "platform.killed"],
  ];
  for (const [data, enabled, action] of cases) {
    const api = client(fakeFetch(() => data).fetchImpl);
    const state = await api.postOnlyKillSwitchState("miniapps");
    assert.equal(state.enabled, enabled, JSON.stringify(data));
    assert.equal(state.source, "audit");
    assert.equal(state.lastEvent?.action ?? null, action);
    assert.equal(state.auditTotal, data.audit.length);
  }
});

test("client toggle: server-faithful bodies, reason rules refused locally, answers cross-checked", async () => {
  const { fetchImpl, calls } = fakeFetch((url, method, body) => {
    if (url.endsWith("/search/kill-switch")) {
      return { tenantId: null, enabled: !body.killed };
    }
    if (url.endsWith("/reputation/kill-switch")) {
      return body.enabled ? repStatus()
        : repStatus({ enabled: false, killReason:
          { by: "ops1", reason: body.reason, at: "2026-12-20T00:00:00Z" } });
    }
    if (url.endsWith("/miniapps/platform/kill-switch")) {
      return { platformKilled: body.killed
        ? { actorId: "ops1", reason: body.reason, at: "2026-12-20T00:00:00Z" }
        : null };
    }
    throw new Error(url);
  });
  const api = client(fetchImpl);
  // Search: no reason asked, none sent (server records none).
  await api.togglePostOnlyKillSwitch("search", { enabled: false });
  await api.togglePostOnlyKillSwitch("reputation",
    { enabled: false, reason: "abuse" });
  await api.togglePostOnlyKillSwitch("miniapps",
    { enabled: true, reason: "fixed" });
  const posts = calls.filter((c) => c.method === "POST");
  assert.deepEqual(posts.map((c) => c.body), [
    { killed: true },
    { enabled: false, reason: "abuse" },
    { killed: false, reason: "fixed" },
  ]);

  // Local refusals: zero network.
  const { fetchImpl: f2, calls: c2 } = fakeFetch(() => ({}));
  const api2 = client(f2);
  await assert.rejects(
    api2.togglePostOnlyKillSwitch("reputation", { enabled: false }),
    (err) => err.code === "err.killSwitchReason");
  await assert.rejects(
    api2.togglePostOnlyKillSwitch("miniapps", { enabled: true }),
    (err) => err.code === "err.killSwitchReason");
  await assert.rejects(
    api2.togglePostOnlyKillSwitch("search", { enabled: "off" }),
    (err) => err.code === "err.killSwitchFlag");
  assert.equal(c2.length, 0);

  // Answer contradicting the request is bad_response.
  const lying = client(fakeFetch(() =>
    ({ tenantId: null, enabled: true })).fetchImpl);
  await assert.rejects(
    lying.togglePostOnlyKillSwitch("search", { enabled: false }),
    (err) => err.kind === "bad_response");
});

/** In-memory fake api for model tests, with call counting. */
function fakeApi({ permissions = [AUDIT, TOGGLE], fail = {} } = {}) {
  const calls = [];
  const state = {
    search: { systemId: "search", enabled: true, source: "stats",
      documents: 1, terms: 2, killedTenants: [], killReason: null,
      entries: null, lastEvent: null, auditTotal: null },
    reputation: { systemId: "reputation", enabled: true, source: "status",
      documents: null, terms: null, killedTenants: null,
      killReason: null, entries: 0, lastEvent: null, auditTotal: null },
    miniapps: { systemId: "miniapps", enabled: null, source: "audit",
      documents: null, terms: null, killedTenants: null,
      killReason: null, entries: null, lastEvent: null, auditTotal: 0 },
  };
  return {
    calls, state,
    async platformPermissions() {
      calls.push("permissions");
      if (fail.permissions) throw fail.permissions;
      return { permissions };
    },
    async postOnlyKillSwitchState(id) {
      calls.push(`state:${id}`);
      if (fail[id]) throw fail[id];
      return { ...state[id] };
    },
    async togglePostOnlyKillSwitch(id, { enabled, reason }) {
      calls.push(`toggle:${id}:${enabled}`);
      if (fail.toggle) throw fail.toggle;
      if (!fail.staleReread) {
        state[id] = { ...state[id], enabled,
          lastEvent: id === "miniapps"
            ? { action: enabled ? "platform.revived" : "platform.killed",
              at: "2026-12-20T00:00:00Z", actorId: "ops1", reason }
            : state[id].lastEvent };
      }
      return { systemId: id, enabled };
    },
  };
}

test("model gate: no audit permission -> forbidden, zero state calls, loaded state dropped", async () => {
  const api = fakeApi({ permissions: [TOGGLE] });
  const loaded = { ...POST_ONLY_KILL_SWITCH_UNKNOWN, phase: "ready",
    systems: { search: { enabled: true }, reputation: null, miniapps: null } };
  const result = await loadPostOnlyKillSwitch(api, loaded);
  assert.equal(result.state.phase, "forbidden");
  assert.deepEqual(api.calls, ["permissions"]);
  assert.equal(result.state.systems.search, null);
  assert.equal(result.error, null);

  const broken = fakeApi({ fail: {
    permissions: new ApiError({ kind: "network" }) } });
  const failed = await loadPostOnlyKillSwitch(broken);
  assert.equal(failed.state.phase, "error");
  assert.equal(failed.error.kind, "network");
});

test("model load: partial failure stays partial; all failing is error; counts counted", async () => {
  const boom = new ApiError({ kind: "http", status: 503, code: "X" });
  const api = fakeApi({ fail: { reputation: boom } });
  const result = await loadPostOnlyKillSwitch(api);
  assert.equal(result.state.phase, "ready");
  assert.equal(result.state.systems.search.enabled, true);
  assert.equal(result.state.systems.reputation, null);
  assert.equal(result.state.systemErrors.reputation, boom);
  assert.equal(result.state.systems.miniapps.enabled, null); // unknown bucket
  assert.deepEqual(postOnlyKillSwitchCounts(result.state), {
    catalogTotal: 3, loaded: 2, enabled: 1, disabled: 0,
    unknown: 1, failed: 1 });

  const allFail = fakeApi({ fail: { search: boom, reputation: boom,
    miniapps: boom } });
  const failed = await loadPostOnlyKillSwitch(allFail);
  assert.equal(failed.state.phase, "error");
  assert.equal(failed.error, boom);
});

test("model toggle: local refusals zero-network; re-read proof required; unknown miniapps settable", async () => {
  const api = fakeApi();
  const { state } = await loadPostOnlyKillSwitch(api);
  const callsBefore = api.calls.length;

  // Already in known state / missing reason / unknown system.
  for (const [args, code] of [
    [{ systemId: "search", enabled: true }, "err.killSwitchAlready"],
    [{ systemId: "reputation", enabled: false }, "err.killSwitchReason"],
    [{ systemId: "miniapps", enabled: false }, "err.killSwitchReason"],
    [{ systemId: "identity", enabled: false }, "err.killSwitchFlag"],
    [{ systemId: "search", enabled: "off" }, "err.killSwitchFlag"],
  ]) {
    const refused = await togglePostOnlyKillSwitch(api, state, args);
    assert.equal(refused.error.code, code, JSON.stringify(args));
    assert.equal(refused.record, null);
  }
  // No toggle permission.
  const readOnly = { ...state, platformPermissions: [AUDIT] };
  const refused = await togglePostOnlyKillSwitch(api, readOnly,
    { systemId: "search", enabled: false });
  assert.equal(refused.error.code, "err.killSwitchForbidden");
  assert.equal(api.calls.length, callsBefore); // zero network

  // Search disable (no reason, server records none) + re-read proof.
  const frozen = await togglePostOnlyKillSwitch(api, state,
    { systemId: "search", enabled: false });
  assert.equal(frozen.error, null);
  assert.equal(frozen.state.systems.search.enabled, false);
  assert.equal(frozen.state.notice, "killSwitch.changedNotice");
  assert.deepEqual(api.calls.slice(callsBefore),
    ["toggle:search:false", "state:search"]);

  // Miniapps from unknown: explicit set with reason, audit re-read.
  const killed = await togglePostOnlyKillSwitch(api, frozen.state,
    { systemId: "miniapps", enabled: false, reason: "incident" });
  assert.equal(killed.error, null);
  assert.equal(killed.state.systems.miniapps.enabled, false);
  assert.equal(killed.state.systems.miniapps.lastEvent.action,
    "platform.killed");
});

test("model toggle: stale re-read is not claimed; POST failure keeps old row beside error", async () => {
  const stale = fakeApi({ fail: { staleReread: true } });
  const { state } = await loadPostOnlyKillSwitch(stale);
  const result = await togglePostOnlyKillSwitch(stale, state,
    { systemId: "search", enabled: false });
  assert.equal(result.error.kind, "bad_response");
  assert.equal(result.state.notice, null);
  assert.equal(result.state.systems.search.enabled, true); // re-read truth

  const boom = new ApiError({ kind: "http", status: 403, code: "X" });
  const failing = fakeApi({ fail: { toggle: boom } });
  const loaded = (await loadPostOnlyKillSwitch(failing)).state;
  const failed = await togglePostOnlyKillSwitch(failing, loaded,
    { systemId: "search", enabled: false });
  assert.equal(failed.error, boom);
  assert.equal(failed.state.systems.search.enabled, true);
  assert.equal(failed.state.phase, "ready");
});

test("screen: forbidden hides all; unknown miniapps offers both sets; one toggle; bn/en", async () => {
  const api = fakeApi();
  const { state } = await loadPostOnlyKillSwitch(api);
  for (const locale of ["bn", "en"]) {
    const screen = postOnlyKillSwitchScreen(
      { locale, session: signedIn, postOnlyKillSwitchState: state });
    assert.equal(screen.header.toggle.id, "language-toggle");
    assert.equal(screen.state, "ready");
    assert.equal(screen.systems.length, 3);
    const [search, reputation, miniapps] = screen.systems;
    assert.equal(search.enabled, true);
    assert.equal(search.toggleActions.length, 1);
    assert.equal(search.toggleActions[0].nextEnabled, false);
    assert.equal(search.toggleActions[0].reasonField, null);
    assert.ok(search.noReasonLabel);
    assert.equal(reputation.toggleActions[0].reasonRequired, true);
    assert.ok(reputation.toggleActions[0].reasonField);
    // Unknown: both explicit sets, reason always, honest labels.
    assert.equal(miniapps.enabled, null);
    assert.deepEqual(miniapps.toggleActions.map((a) => a.nextEnabled),
      [true, false]);
    assert.ok(miniapps.toggleActions.every((a) => a.reasonRequired));
    assert.ok(miniapps.auditUnknownLabel);
    assert.equal(screen.counts.unknown, 1);
  }
  // Read-only (audit, no toggle): no actions.
  const readOnly = postOnlyKillSwitchScreen({ locale: "bn",
    session: signedIn,
    postOnlyKillSwitchState: { ...state, platformPermissions: [AUDIT] } });
  assert.equal(readOnly.readOnly, true);
  assert.ok(readOnly.systems.every((s) => s.toggleActions.length === 0));
  // Forbidden: nothing renders.
  const forbidden = postOnlyKillSwitchScreen({ locale: "bn",
    session: signedIn,
    postOnlyKillSwitchState: { ...state, phase: "forbidden",
      platformPermissions: [] } });
  assert.equal(forbidden.state, "forbidden");
  assert.deepEqual(forbidden.systems, []);
  // Route + profile entry gated by audit permission.
  const routed = screenForRoute(
    { name: "kill-switch-post-only", params: {} },
    { locale: "bn", session: signedIn, postOnlyKillSwitchState: state });
  assert.equal(routed.screen.name, "kill-switch-post-only");
  assert.equal(guardRoute({ name: "kill-switch-post-only", params: {} },
    "signedOut").route.name, "login");
  assert.equal(parseDeepLink("main://kill-switch-post-only").name,
    "kill-switch-post-only");
  const withPerm = profileScreen({ locale: "bn", session: signedIn,
    platformPermissions: [AUDIT] });
  assert.ok(withPerm.actions.some((a) => a.id === "kill-switch-post-only"));
  const without = profileScreen({ locale: "bn", session: signedIn,
    platformPermissions: [] });
  assert.ok(!without.actions.some((a) => a.id === "kill-switch-post-only"));
});

test("i18n parity: Wave 29 keys exist in bn and en, non-empty", () => {
  assert.deepEqual(Object.keys(DICT.bn).sort(), Object.keys(DICT.en).sort());
  const keys = Object.keys(DICT.bn).filter((k) =>
    k.startsWith("postOnly.") || k === "err.killSwitchAlready"
    || k === "field.killSwitchReasonRequired");
  assert.equal(keys.length, 16);
  for (const key of keys) {
    assert.ok(DICT.bn[key]?.trim(), `bn ${key}`);
    assert.ok(DICT.en[key]?.trim(), `en ${key}`);
  }
  assert.match(DICT.bn["postOnly.auditUnknown"], /অজানা/);
  assert.match(DICT.en["postOnly.auditUnknown"], /unknown/);
});

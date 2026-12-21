/** Steps 11-15 (session) Developer 5: device list page, coarse
 * device label, once-per-page-life rotation, mid-session 401.
 * Design: docs/architecture/steps-0011-0015-session-design.md
 * §2.2 (rotation), §2.3 (device name), §2.10 (#/sessions, 401). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LOCALES, t } from "../src/i18n.js";
import { escapeHtml, parseRoute, renderApp } from "../src/app.js";
import { ApiError, coarseDeviceLabel, createApiClient } from "../src/api.js";
import {
  createSessionLifecycle, deviceLabelFromUserAgent, renderSessionsPage,
} from "../src/sessions.js";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const ANON = { status: "anonymous", me: null, profile: null, profileError: null, emailVerified: null, error: null };
const AUTHED = {
  status: "authenticated",
  me: { accountId: "acct-1", tenantId: null, authMethod: "cookie" },
  profile: null, profileError: null, emailVerified: true, error: null,
};
const err401 = () => Object.assign(new Error("dead"), { status: 401 });
const jsonRes = (status, data) => ({
  ok: status >= 200 && status < 300, status,
  json: async () => (status < 300
    ? { data, requestId: "r" }
    : { error: { code: "SESSION_REVOKED", message: { en: "dead", bn: "মৃত" } }, requestId: "r" }),
});
const sessionRow = (over = {}) => ({
  id: "sess-current", deviceLabel: "Chrome · Android",
  createdAt: "2026-12-20T10:00:00.000Z", expiresAt: "2027-01-19T10:00:00.000Z",
  lastRotatedAt: "2026-12-20T11:00:00.000Z", current: true, revoked: false, ...over,
});

/* ---- §2.3 device label ---- */

test("deviceLabelFromUserAgent: coarse browser/OS, order-safe, never raw UA", () => {
  const cases = [
    ["Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36", "Chrome · Android"],
    ["Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/120.0 Safari/537.36 Edg/120.0", "Edge · Windows"],
    ["Mozilla/5.0 (Linux; Android 13) SamsungBrowser/23.0 Chrome/115.0 Mobile Safari/537.36", "Samsung Internet · Android"],
    ["Mozilla/5.0 (X11; Linux x86_64; rv:121.0) Gecko/20100101 Firefox/121.0", "Firefox · Linux"],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1", "Safari · iOS"],
    ["Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) CriOS/120.0 Mobile/15E148 Safari/604.1", "Chrome · iOS"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15", "Safari · macOS"],
    ["", "Web"], [null, "Web"], [undefined, "Web"], [42, "Web"],
    ["SomeUnknownAgent/1.0", "Web"],
  ];
  for (const [ua, expected] of cases) {
    const label = deviceLabelFromUserAgent(ua);
    assert.equal(label, expected, String(ua));
    if (typeof ua === "string" && ua.length > 20) assert.ok(!ua.includes(label) || label.length < 30);
    assert.ok(label.length <= 32, label);
  }
});

test("login sends the coarse label; raw UA or junk becomes Web, never fixed web", async () => {
  const bodies = [];
  const api = createApiClient({
    fetchImpl: async (url, opts) => { bodies.push(JSON.parse(opts.body)); return jsonRes(200, { accountId: "a" }); },
    cookieReader: () => "",
  });
  await api.login({ email: "a@b.example", password: "pw", deviceLabel: "Chrome · Android" });
  await api.login({ email: "a@b.example", password: "pw",
    deviceLabel: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120.0" });
  await api.login({ email: "a@b.example", password: "pw" });
  await api.login({ email: "a@b.example", password: "pw", deviceLabel: "<script>alert(1)</script>" });
  assert.deepEqual(bodies.map((b) => b.deviceLabel),
    ["Chrome · Android", "Web", "Web", "Web"]);
  assert.equal(coarseDeviceLabel("Firefox · Linux"), "Firefox · Linux");
  assert.equal(coarseDeviceLabel("web"), "web"); // shape-valid; main never sends it
});

/* ---- api session methods ---- */

test("authSessions/authSession strip token/hash/tenant/ip, malformed is bad_response", async () => {
  const dirty = { ...sessionRow(), token: "SECRET", tokenHash: "HASH", accountId: "a", tenantId: "t", ip: "1.2.3.4" };
  const api = createApiClient({
    fetchImpl: async (url) => url.endsWith("/auth/sessions")
      ? jsonRes(200, { sessions: [dirty, sessionRow({ id: "sess-2", current: false })] })
      : jsonRes(200, { session: dirty }),
    cookieReader: () => "",
  });
  const list = await api.authSessions();
  assert.equal(list.length, 2);
  assert.deepEqual(Object.keys(list[0]).sort(),
    ["createdAt", "current", "deviceLabel", "expiresAt", "id", "lastRotatedAt", "revoked"]);
  assert.ok(!JSON.stringify(list).includes("SECRET"));
  const one = await api.authSession();
  assert.equal(one.current, true);
  assert.ok(!JSON.stringify(one).includes("HASH"));

  for (const payload of [{}, { sessions: "nope" }, { sessions: [{ deviceLabel: "x" }] }, null]) {
    const bad = createApiClient({ fetchImpl: async () => jsonRes(200, payload), cookieReader: () => "" });
    await assert.rejects(() => bad.authSessions(),
      (e) => e instanceof ApiError && e.kind === "bad_response", JSON.stringify(payload));
  }
});

test("refresh/revoke/revoke-all: paths, CSRF write, strict booleans, stripped answers", async () => {
  const calls = [];
  const api = createApiClient({
    fetchImpl: async (url, opts) => {
      calls.push({ url, method: opts.method, body: opts.body ? JSON.parse(opts.body) : undefined,
        csrf: opts.headers["x-csrf-token"] });
      if (url.endsWith("/auth/csrf")) return jsonRes(200, { csrfToken: "csrf-1" });
      if (url.endsWith("/session/refresh")) return jsonRes(200,
        { sessionId: "sess-current", expiresAt: "2027-01-19T10:00:00.000Z", lastRotatedAt: "2026-12-20T12:00:00.000Z", token: "SECRET" });
      if (url.endsWith("/sessions/revoke-all")) return jsonRes(200, { revokedCount: 2, keptCurrent: true });
      if (url.includes("/auth/sessions/")) return jsonRes(200, { revoked: true, current: false });
      throw new Error(url);
    },
    cookieReader: () => "__Host-csrf=csrf-cookie",
  });
  const refreshed = await api.refreshSession();
  assert.deepEqual(refreshed, { sessionId: "sess-current",
    expiresAt: "2027-01-19T10:00:00.000Z", lastRotatedAt: "2026-12-20T12:00:00.000Z" });
  assert.deepEqual(await api.revokeSession("sess 2/x"), { revoked: true, current: false });
  assert.deepEqual(await api.revokeAllSessions({ keepCurrent: true }),
    { revokedCount: 2, keptCurrent: true });
  await api.revokeAllSessions({ keepCurrent: "yes" }); // not literal true
  const writes = calls.filter((c) => c.method !== "GET");
  assert.deepEqual(writes.map((c) => `${c.method} ${c.url}`), [
    "POST /api/v1/auth/session/refresh",
    "DELETE /api/v1/auth/sessions/sess%202%2Fx",
    "POST /api/v1/auth/sessions/revoke-all",
    "POST /api/v1/auth/sessions/revoke-all",
  ]);
  assert.deepEqual(writes.map((c) => c.body), [{}, {}, { keepCurrent: true }, { keepCurrent: false }]);
  for (const c of writes) assert.equal(c.csrf, "csrf-cookie");

  // Server that does not report `current`: null, never a guessed logout.
  const old = createApiClient({
    fetchImpl: async () => jsonRes(200, { revoked: true }), cookieReader: () => "__Host-csrf=x",
  });
  assert.deepEqual(await old.revokeSession("s1"), { revoked: true, current: null });
  const bad = createApiClient({
    fetchImpl: async () => jsonRes(200, { revokedCount: "two" }), cookieReader: () => "__Host-csrf=x",
  });
  await assert.rejects(() => bad.revokeAllSessions({ keepCurrent: true }),
    (e) => e.kind === "bad_response");
});

test("onUnauthorized fires on protected 401 only, never on auth-flow paths", async () => {
  const seen = [];
  const api = createApiClient({
    fetchImpl: async () => jsonRes(401, null),
    cookieReader: () => "",
    onUnauthorized: ({ path }) => seen.push(path),
  });
  await assert.rejects(() => api.request("GET", "/api/v1/learning/my-enrollments"));
  await assert.rejects(() => api.authSessions());
  await assert.rejects(() => api.me());
  await assert.rejects(() => api.authSession());
  await assert.rejects(() => api.login({ email: "a@b.example", password: "pw" }));
  await assert.rejects(() => api.logout());
  assert.deepEqual(seen, ["/api/v1/learning/my-enrollments", "/api/v1/auth/sessions"]);
});

/* ---- §2.2 lifecycle ---- */

test("refreshOnce: single-flight, once per page life, not after fresh login", async () => {
  let refreshes = 0;
  const lc = createSessionLifecycle({
    refreshSession: async () => { refreshes++; await new Promise((r) => setTimeout(r, 5)); },
    verifySession: async () => {}, onAnonymous: () => assert.fail("anonymous"),
    onError: () => assert.fail("error"),
  });
  const [a, b] = await Promise.all([lc.refreshOnce(), lc.refreshOnce()]);
  assert.deepEqual([a, b, refreshes], [true, true, 1]);
  assert.equal(await lc.refreshOnce(), false);
  assert.equal(refreshes, 1);

  const fresh = createSessionLifecycle({
    refreshSession: async () => { refreshes++; },
    verifySession: async () => {},
  });
  fresh.markFreshLogin();
  assert.equal(await fresh.refreshOnce(), false);
  assert.equal(refreshes, 1, "no rotation right after login");
});

test("refresh 401 re-verifies once: alive stays, dead goes anonymous, network claims neither", async () => {
  // Other tab won the rotation: recheck passes, no anonymous.
  let anon = 0; let errors = 0;
  const alive = createSessionLifecycle({
    refreshSession: async () => { throw err401(); },
    verifySession: async () => {},
    onAnonymous: () => anon++, onError: () => errors++,
  });
  assert.equal(await alive.refreshOnce(), true);
  assert.deepEqual([anon, errors], [0, 0]);

  const dead = createSessionLifecycle({
    refreshSession: async () => { throw err401(); },
    verifySession: async () => { throw err401(); },
    onAnonymous: () => anon++, onError: () => errors++,
  });
  assert.equal(await dead.refreshOnce(), false);
  assert.deepEqual([anon, errors], [1, 0]);

  // Transport failure: honest error, never "signed out".
  const offline = createSessionLifecycle({
    refreshSession: async () => { throw Object.assign(new Error("net"), { kind: "network" }); },
    verifySession: async () => assert.fail("no recheck on transport failure"),
    onAnonymous: () => anon++, onError: () => errors++,
  });
  assert.equal(await offline.refreshOnce(), false);
  assert.deepEqual([anon, errors], [1, 1]);
});

test("handleUnauthorized/verifyNow: single-flight recheck, verify never rotates", async () => {
  let verifies = 0; let refreshes = 0; let anon = 0;
  const lc = createSessionLifecycle({
    refreshSession: async () => { refreshes++; },
    verifySession: async () => { verifies++; await new Promise((r) => setTimeout(r, 5)); throw err401(); },
    onAnonymous: () => anon++, onError: () => assert.fail("error"),
  });
  const results = await Promise.all(
    [lc.handleUnauthorized(), lc.handleUnauthorized(), lc.verifyNow()]);
  assert.deepEqual(results, [false, false, false]);
  assert.equal(verifies, 1, "concurrent 401s share one re-verification");
  assert.equal(anon, 1);
  assert.equal(refreshes, 0, "focus verification never rotates");
});

/* ---- §2.10 page render ---- */

const readyState = (over = {}) => ({
  status: "ready", error: null, actionError: null, noticeKey: null,
  noticeCount: null, busy: false, confirm: null, emptyInconsistent: false,
  sessions: [sessionRow(),
    sessionRow({ id: "sess-other", deviceLabel: "Firefox · Linux", current: false })],
  ...over,
});

test("#/sessions renders in bn+en: current badge, actions, id only in data-id", () => {
  assert.equal(parseRoute("#/sessions").name, "sessions");
  for (const locale of LOCALES) {
    const html = renderApp({ hash: "#/sessions", locale, auth: AUTHED, sessionsState: readyState() });
    assert.ok(html.includes(escapeHtml(t(locale, "sessions.title"))), locale);
    assert.ok(html.includes(escapeHtml(t(locale, "sessions.current"))), `${locale} this-device badge`);
    assert.ok(html.includes(escapeHtml(t(locale, "sessions.revokeCurrent"))), `${locale} logout wording`);
    assert.ok(html.includes(escapeHtml(t(locale, "sessions.revoke"))), locale);
    assert.ok(html.includes(escapeHtml(t(locale, "sessions.revokeOthers"))), locale);
    assert.ok(html.includes(escapeHtml(t(locale, "sessions.revokeAll"))), locale);
    assert.ok(html.includes('href="#/sessions"'), `${locale} nav link`);
    assert.ok(html.includes(escapeHtml(t(locale, "nav.sessions"))), `${locale} nav label`);
    // Session ids are bindings, never visible text.
    const visible = html.replace(/data-id="[^"]*"/g, "");
    assert.ok(!visible.includes("sess-current") && !visible.includes("sess-other"), locale);
    assert.ok(html.includes('data-id="sess-current"'), locale);
    assert.ok(!html.includes("SECRET") && !html.includes("tokenHash"), locale);
  }
});

test("device name is escaped; two-step confirm wording for current/all/others", () => {
  const evil = readyState({ sessions: [sessionRow({ deviceLabel: '<img src=x onerror="alert(1)">' })] });
  const html = renderSessionsPage("en", evil, AUTHED);
  assert.ok(!html.includes("<img src=x"), "label escaped");
  assert.ok(html.includes("&lt;img"), "escaped form shown");

  for (const locale of LOCALES) {
    const cur = renderSessionsPage(locale,
      readyState({ confirm: "revoke:sess-current" }), AUTHED);
    assert.ok(cur.includes(escapeHtml(t(locale, "sessions.confirmCurrent"))), locale);
    assert.ok(cur.includes('data-confirmed="true"'), locale);
    assert.ok(cur.includes('data-action="session-cancel-confirm"'), locale);
    const all = renderSessionsPage(locale, readyState({ confirm: "revoke-all" }), AUTHED);
    assert.ok(all.includes(escapeHtml(t(locale, "sessions.confirmAll"))), locale);
    const others = renderSessionsPage(locale, readyState({ confirm: "revoke-others" }), AUTHED);
    assert.ok(others.includes(escapeHtml(t(locale, "sessions.confirmOthers"))), locale);
    // No confirm armed: no confirmed button anywhere.
    assert.ok(!renderSessionsPage(locale, readyState(), AUTHED).includes("data-confirmed"), locale);
  }
});

test("states: checking aria-busy, busy disables, error keeps list, empty is honest", () => {
  for (const locale of LOCALES) {
    const checking = renderSessionsPage(locale,
      { status: "checking", sessions: null }, AUTHED);
    assert.ok(checking.includes('aria-busy="true"'), locale);
    assert.ok(checking.includes(t(locale, "sessions.checking")), locale);

    const busy = renderSessionsPage(locale, readyState({ busy: true }), AUTHED);
    assert.match(busy, /data-action="session-revoke"[^>]*disabled aria-busy="true"/, locale);
    assert.match(busy, /data-action="session-revoke-all" disabled aria-busy="true"/, locale);

    // Transport error after a proved list: list stays, error is honest.
    const failed = renderSessionsPage(locale, readyState({
      status: "error", error: { message: "net down", code: null },
    }), AUTHED);
    assert.ok(failed.includes("Chrome · Android"), `${locale} list kept`);
    assert.ok(failed.includes(t(locale, "sessions.loadError")), locale);
    assert.ok(failed.includes('data-action="session-retry"'), locale);

    const empty = renderSessionsPage(locale, readyState({
      sessions: [], emptyInconsistent: true,
    }), AUTHED);
    assert.ok(empty.includes(t(locale, "sessions.emptyTitle")), locale);
    assert.ok(!empty.includes("session-card"), `${locale} no sample device`);

    const anon = renderSessionsPage(locale, null, ANON);
    assert.ok(anon.includes(t(locale, "sessions.signIn")), locale);
    assert.ok(anon.includes('href="#/login"'), locale);
    assert.ok(!anon.includes("session-card"), locale);
  }
  // Revoke-others disabled when there is no other device.
  const only = renderSessionsPage("en",
    readyState({ sessions: [sessionRow()] }), AUTHED);
  assert.match(only, /data-action="session-revoke-others" disabled/);
});

test("touch targets: session buttons carry the 48px rule in styles.css", () => {
  const css = read("../src/styles.css");
  assert.match(css, /\.session-actions \.btn \{ min-height: 48px; min-width: 48px; \}/);
  assert.match(css, /\.btn \{[^}]*min-height: 48px/);
});

/* ---- main.js wiring (source-level, like other page tests) ---- */

test("wiring: route load, confirm-then-act, lifecycle, focus verify, login label", () => {
  const main = read("../src/main.js");
  assert.match(main, /import \{ createSessionLifecycle, deviceLabelFromUserAgent \} from "\.\/sessions\.js"/);
  assert.match(main, /deviceLabel: deviceLabelFromUserAgent\(navigator\.userAgent\)/);
  assert.ok(!main.includes('deviceLabel: "web"'), "no fixed web label");
  assert.match(main, /lifecycle\.markFreshLogin\(\)/);
  assert.match(main, /void lifecycle\.refreshOnce\(\)/);
  assert.match(main, /onUnauthorized: \(\) => \{\s*if \(auth\.status === "authenticated"\) void lifecycle\.handleUnauthorized\(\);/);
  assert.match(main, /routeName === "sessions"\) void loadSessions\(\)/);
  assert.match(main, /api\.authSessions\(\)/);
  assert.match(main, /api\.revokeSession\(id\)/);
  assert.match(main, /api\.revokeAllSessions\(\s*\{ keepCurrent: kind === "revoke-others" \}\)/);
  // First press arms confirm only; confirmed press acts.
  assert.match(main, /el\.dataset\.confirmed === "true"\) \{\s*void sessionAction\(kind, id\);/);
  assert.match(main, /confirm: kind === "revoke" \? `revoke:\$\{id\}` : kind/);
  // Focus/visibility verify, no rotation there.
  assert.match(main, /visibilitychange/);
  assert.match(main, /addEventListener\("focus", verifyOnReturn\)/);
  assert.match(main, /focusVerifyInFlight = lifecycle\.verifyNow\(\)/);
  // Proven-dead clears data to login with the honest ended notice.
  assert.match(main, /clearToLogin\("sessions\.ended"\)/);
  assert.match(main, /function clearPageData\(\)/);
  // Busy guard on the write path.
  assert.match(main, /if \(!sessionsState \|\| sessionsState\.busy\) return;/);
});

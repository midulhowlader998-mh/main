/** Wave 22 Dev3: tenant picker flow, tenant-scoped loaders,
 * step-up/MFA models. Fake fetch / fake api only — the real-server
 * proof lives in real-api-e2e.test.js. */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ApiError, createMobileApiClient, validateStepUp, validateTenantCreate,
} from "../src/api-client.js";
import {
  TENANT_UNKNOWN, createTenantCache, createTenantDraft, loadLearning,
  loadNotifications, loadTenants, submitTenantReview, switchTenant,
} from "../src/tenant.js";
import {
  SECURITY_UNKNOWN, beginMfaEnroll, confirmMfaEnroll, disableMfa,
  dismissShownOnce, issueBackupCodes, loadMfaStatus, submitStepUp,
} from "../src/security.js";
import {
  learningScreen, notificationsScreen, screenForRoute, securityScreen,
  tenantCreateScreen, tenantPickerScreen,
} from "../src/screens.js";
import { guardRoute, parseDeepLink } from "../src/navigation.js";
import { sessionReducer } from "../src/session.js";

const BASE = "https://api.example.com";
const signedIn = { status: "signedIn", accountId: "a1", emailVerified: true, tenantId: null, error: null };
const tenantView = (over = {}) => ({
  id: "t1", slug: "my-school", kind: "school", status: "draft",
  settings: { displayName: "My School", locale: "bn", timezone: "Asia/Dhaka" },
  memberCount: 1, maxMembers: 50, createdAt: "2026-12-20T00:00:00Z", ...over,
});
function fakeFetch(handler) {
  const calls = [];
  const impl = async (url, opts) => {
    calls.push({ url, opts, body: opts.body ? JSON.parse(opts.body) : undefined });
    const { status, body } = await handler(url, opts);
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
  return { impl, calls };
}
const ok = (data, status = 200) => ({ status, body: { data, requestId: "r1" } });
const fail = (status, code) => ({
  status, body: { error: { code, message: { en: code, bn: code } }, requestId: "r2" },
});

test("tenant endpoints: exact paths, allowlist bodies, tenantId only in context switch", async () => {
  const { impl, calls } = fakeFetch(async (url) => {
    if (url.endsWith("/auth/csrf")) return ok({ csrfToken: "csrf-1", required: true });
    if (url.endsWith("/api/v1/tenants") && calls.at(-1).opts.method === "GET") {
      return ok({ tenants: [{ ...tenantView(), role: "owner" }] });
    }
    if (url.endsWith("/api/v1/tenants")) return ok(tenantView(), 201);
    if (url.endsWith("/tenants/context")) {
      return ok({ tenantId: "t1", slug: "my-school", accountId: "a1",
        role: "owner", permissions: ["tenant:read"] });
    }
    if (url.endsWith("/submit-review")) return ok(tenantView({ status: "pending_review" }));
    throw new Error(`unexpected ${url}`);
  });
  const api = createMobileApiClient({ base: BASE, fetchImpl: impl });
  const mine = await api.myTenants();
  assert.equal(mine.tenants[0].displayName, "My School");
  assert.equal(mine.tenants[0].role, "owner");
  const created = await api.createTenant({ slug: "my-school", kind: "school",
    displayName: "My School", locale: "bn", tenantId: "spoof", maxMembers: 9999 });
  assert.equal(created.status, "draft");
  const ctx = await api.switchTenant("t1");
  assert.equal(ctx.role, "owner");
  const submitted = await api.submitTenantReview("t1");
  assert.equal(submitted.status, "pending_review");

  const writes = calls.filter((c) => c.opts.method === "POST");
  const createBody = writes.find((c) => c.url.endsWith("/api/v1/tenants")).body;
  assert.deepEqual(Object.keys(createBody).sort(),
    ["displayName", "idempotencyKey", "kind", "locale", "slug"]);
  assert.match(createBody.idempotencyKey, /^[A-Za-z0-9_-]{16,128}$/);
  const contextBody = writes.find((c) => c.url.endsWith("/tenants/context")).body;
  assert.deepEqual(contextBody, { tenantId: "t1" }); // the one contract exception
  const reviewBody = writes.find((c) => c.url.endsWith("/submit-review")).body;
  assert.deepEqual(reviewBody, {});
  assert.ok(writes.every((c) => c.opts.headers["x-csrf-token"] === "csrf-1"));
});

test("tenant/MFA shape validation: malformed server answers are bad_response", async () => {
  const answers = [
    (api) => api.myTenants(),
    (api) => api.createTenant({ slug: "x-school", kind: "school", displayName: "X" }),
    (api) => api.switchTenant("t1"),
    (api) => api.mfaStatus(),
    (api) => api.mfaEnroll({ password: "pw" }),
    (api) => api.stepUp({ password: "pw" }),
    (api) => api.issueBackupCodes({ password: "pw" }),
  ];
  for (const call of answers) {
    const { impl } = fakeFetch(async (url) =>
      url.endsWith("/auth/csrf") ? ok({ csrfToken: "c" }) : ok({ nope: true }));
    const api = createMobileApiClient({ base: BASE, fetchImpl: impl });
    await assert.rejects(call(api),
      (err) => err instanceof ApiError && err.kind === "bad_response");
  }
  // A tenant with an invented status is refused, not rendered.
  const { impl } = fakeFetch(async () =>
    ok({ tenants: [{ ...tenantView({ status: "live-ish" }), role: "owner" }] }));
  const api = createMobileApiClient({ base: BASE, fetchImpl: impl });
  await assert.rejects(api.myTenants(), (err) => err.kind === "bad_response");
});

test("step-up client: exactly one proof or local refusal with zero network", async () => {
  const { impl, calls } = fakeFetch(async (url) =>
    url.endsWith("/auth/csrf") ? ok({ csrfToken: "c" })
      : ok({ stepUpVerifiedAt: "2026-12-20T00:00:00Z", method: "totp" }));
  const api = createMobileApiClient({ base: BASE, fetchImpl: impl });
  await assert.rejects(api.stepUp({ password: "pw", totpCode: "123456" }),
    (err) => err.kind === "config");
  await assert.rejects(api.stepUp({}), (err) => err.kind === "config");
  assert.equal(calls.length, 0);
  const done = await api.stepUp({ totpCode: "123456" });
  assert.equal(done.method, "totp");
  assert.deepEqual(calls.at(-1).body, { totpCode: "123456" });
});

test("switch: confirmed only when /auth/me names the target; cache dropped first", async () => {
  const cache = createTenantCache();
  cache.set("old", "notifications", { status: "ready", items: [{ id: "n-old" }] });
  let cacheSizeAtSwitch = null;
  const api = {
    switchTenant: async (id) => {
      cacheSizeAtSwitch = cache.size;
      return { tenantId: id, slug: "s", accountId: "a1", role: "owner", permissions: [] };
    },
    me: async () => ({ accountId: "a1", tenantId: "t2" }),
  };
  const state = { ...TENANT_UNKNOWN, status: "ready", currentTenantId: "old" };
  const { state: next, confirmed } = await switchTenant(api, state, cache, "t2");
  assert.equal(confirmed, true);
  assert.equal(next.currentTenantId, "t2");
  assert.equal(cacheSizeAtSwitch, 0); // dropped before the network call
  assert.equal(cache.size, 0);
});

test("switch: server refusal keeps previous tenant; unconfirmed claims none", async () => {
  const state = { ...TENANT_UNKNOWN, status: "ready", currentTenantId: "old" };
  const refused = {
    switchTenant: async () => { throw new ApiError({ kind: "http", status: 403, code: "CONTEXT_MISMATCH" }); },
    me: async () => { throw new Error("must not be called"); },
  };
  const cache = createTenantCache();
  cache.set("old", "learning", { status: "ready" });
  const r1 = await switchTenant(refused, state, cache, "t2");
  assert.equal(r1.confirmed, false);
  assert.equal(r1.state.currentTenantId, "old");
  assert.equal(r1.state.error.code, "CONTEXT_MISMATCH");
  assert.equal(cache.size, 0); // dropped even though switch failed

  const meDisagrees = {
    switchTenant: async (id) => ({ tenantId: id, slug: "s", accountId: "a1", role: "owner", permissions: [] }),
    me: async () => ({ accountId: "a1", tenantId: null }),
  };
  const r2 = await switchTenant(meDisagrees, state, createTenantCache(), "t2");
  assert.equal(r2.confirmed, false);
  assert.equal(r2.state.status, "unconfirmed");
  assert.equal(r2.state.currentTenantId, null); // /auth/me is the truth

  const meDown = {
    switchTenant: async (id) => ({ tenantId: id, slug: "s", accountId: "a1", role: "owner", permissions: [] }),
    me: async () => { throw new ApiError({ kind: "network" }); },
  };
  const r3 = await switchTenant(meDown, state, createTenantCache(), "t2");
  assert.equal(r3.confirmed, false);
  assert.equal(r3.state.status, "unconfirmed");
  assert.equal(r3.state.currentTenantId, null);
});

test("loaders: learning tenant-less zero-network; notifications own-inbox tenant-less (Wave 27); cached per tenant", async () => {
  let calls = 0;
  const api = {
    notificationsInbox: async () => { calls++; return { items: [{ id: "n1" }], unreadCount: 1 }; },
    learningCourses: async () => { calls++; return { items: [{ id: "c1" }] }; },
    learningMyEnrollments: async () => { calls++; return { items: [] }; },
  };
  const cache = createTenantCache();
  // Wave 27: tenant-less notifications fetch the own inbox
  // (server-filtered to invite items), uncached; learning
  // stays a zero-network no-tenant state.
  const own = await loadNotifications(api, cache, null);
  assert.equal(own.status, "ready");
  assert.equal(own.items[0].id, "n1");
  assert.equal(calls, 1);
  await loadNotifications(api, cache, null);
  assert.equal(calls, 2); // account-scoped: never tenant-cached
  assert.equal((await loadLearning(api, cache, null)).status, "no-tenant");
  assert.equal(calls, 2);
  const inbox = await loadNotifications(api, cache, "t1");
  assert.equal(inbox.items[0].id, "n1");
  assert.equal(inbox.unreadCount, 1);
  await loadNotifications(api, cache, "t1");
  assert.equal(calls, 3); // cache hit
  const learning = await loadLearning(api, cache, "t1");
  assert.equal(learning.courses.length, 1);
  assert.equal(calls, 5);
  cache.dropAll(); // what a switch does
  await loadNotifications(api, cache, "t2");
  assert.equal(calls, 6); // refetched under the new tenant
});

test("create draft + submit review: honest statuses from the server only", async () => {
  const api = {
    createTenant: async () => ({ id: "t9", slug: "new-school", kind: "school",
      status: "draft", displayName: "New", memberCount: 1, maxMembers: 50 }),
    submitTenantReview: async () => ({ id: "t9", slug: "new-school", kind: "school",
      status: "pending_review", displayName: "New", memberCount: 1, maxMembers: 50 }),
  };
  const created = await createTenantDraft(api, TENANT_UNKNOWN,
    { slug: "new-school", kind: "school", displayName: "New" });
  assert.equal(created.tenant.status, "draft");
  assert.equal(created.state.tenants[0].role, "owner");
  const submitted = await submitTenantReview(api, created.state, "t9");
  assert.equal(submitted.tenant.status, "pending_review");
  assert.equal(submitted.state.tenants[0].status, "pending_review");
  assert.equal(submitted.state.tenants[0].role, "owner"); // role preserved

  const loaded = await loadTenants({
    myTenants: async () => ({ tenants: [] }),
    me: async () => ({ accountId: "a1", tenantId: null }),
  });
  assert.equal(loaded.status, "ready");
  assert.equal(loaded.currentTenantId, null);
});

test("picker screen: current only when confirmed; draft submit for owner/admin; bn/en", () => {
  const tenantState = {
    status: "ready", currentTenantId: "t1", switchingToId: null, error: null,
    tenants: [
      { id: "t1", slug: "a-school", kind: "school", status: "active", displayName: "A", role: "owner", memberCount: 3, maxMembers: 50 },
      { id: "t2", slug: "b-school", kind: "college", status: "draft", displayName: "B", role: "member", memberCount: 1, maxMembers: 50 },
      { id: "t3", slug: "c-school", kind: "madrasa", status: "pending_review", displayName: "C", role: "admin", memberCount: 1, maxMembers: 50 },
    ],
  };
  for (const locale of ["bn", "en"]) {
    const screen = tenantPickerScreen({ locale, session: signedIn, tenantState });
    assert.equal(screen.header.toggle.id, "language-toggle");
    assert.equal(screen.tabs.length, 5);
    const [a, b, c] = screen.items;
    assert.equal(a.current, true); assert.equal(a.switchAction, null);
    assert.equal(b.current, false); assert.ok(b.switchAction);
    assert.equal(b.submitReviewAction, null); // member cannot submit
    assert.ok(c.pendingReviewNotice);
    assert.ok(screen.createAction.route.name === "tenant-create");
  }
  const unconfirmed = tenantPickerScreen({ locale: "bn", session: signedIn,
    tenantState: { ...tenantState, status: "unconfirmed", currentTenantId: null } });
  assert.ok(unconfirmed.items.every((i) => !i.current));
  assert.match(unconfirmed.unconfirmedLabel, /নিশ্চিত/);
  const empty = tenantPickerScreen({ locale: "en", session: signedIn,
    tenantState: { status: "ready", tenants: [], currentTenantId: null, error: null } });
  assert.match(empty.emptyLabel, /not a member/);
});

test("tenant-create screen: 12 kind options, draft notice, never active claim", () => {
  const form = tenantCreateScreen({ locale: "bn", session: signedIn });
  assert.equal(form.kindOptions.length, 12);
  assert.ok(form.fields.every((f) => f.value === ""));
  const created = tenantCreateScreen({ locale: "en", session: signedIn,
    createdTenant: { id: "t9", slug: "new-school", status: "draft", displayName: "New" } });
  assert.match(created.created.notice, /not live yet/);
  assert.ok(created.created.submitReviewAction);
  const pending = tenantCreateScreen({ locale: "en", session: signedIn,
    createdTenant: { id: "t9", slug: "new-school", status: "pending_review", displayName: "New" } });
  assert.equal(pending.created.submitReviewAction, null);
  assert.match(pending.created.notice, /Waiting for review/);
});

test("notifications/learning screens: no-tenant points at picker; ready shows real rows", () => {
  for (const locale of ["bn", "en"]) {
    const n = notificationsScreen({ locale, session: signedIn, tenantId: null,
      result: { status: "no-tenant", items: [] } });
    assert.equal(n.state, "no-tenant");
    assert.deepEqual(n.items, []);
    assert.equal(n.action.route.name, "tenants");
    const l = learningScreen({ locale, session: signedIn, tenantId: null,
      result: { status: "no-tenant", courses: [], enrollments: [] } });
    assert.equal(l.state, "no-tenant");
    assert.equal(l.action.route.name, "tenants");
  }
  // Through the router: learning stays tenant-less; notifications
  // without a loaded result is honestly loading (Wave 27 own
  // inbox loads tenant-less) with the my-invites entry standing.
  const learningRoute = screenForRoute({ name: "learning", params: {} },
    { locale: "bn", session: signedIn }).screen;
  assert.equal(learningRoute.state, "no-tenant");
  assert.equal(learningRoute.action.route.name, "tenants");
  const notifRoute = screenForRoute(
    { name: "notifications", params: {} },
    { locale: "bn", session: signedIn }).screen;
  assert.equal(notifRoute.state, "loading");
  assert.equal(notifRoute.myInvitesAction.route.name, "my-invites");
  const ready = learningScreen({ locale: "en", session: signedIn, tenantId: "t1",
    result: { status: "ready", courses: [{ id: "c1", title: "Math" }], enrollments: [] } });
  assert.equal(ready.state, "ready");
  assert.equal(ready.courses[0].title, "Math");
  assert.match(ready.emptyEnrollmentsLabel, /not enrolled/);
});

test("security flow: secret/codes shown once, cleared on dismiss/confirm; password never in state", async () => {
  const api = {
    mfaStatus: async () => ({ enabled: false, pending: false, confirmedAt: null }),
    mfaEnroll: async () => ({ secret: "SECRETVALUE", otpauthUri: "otpauth://totp/x", status: "pending" }),
    mfaConfirm: async ({ code }) => {
      if (code !== "123456") throw new ApiError({ kind: "http", status: 401, code: "AUTH_INVALID" });
      return { enabled: true };
    },
    issueBackupCodes: async () => ({ codes: ["AAAA-1111", "BBBB-2222"] }),
    stepUp: async () => ({ stepUpVerifiedAt: "2026-12-20T00:00:00Z", method: "password" }),
    mfaDisable: async () => ({ enabled: false }),
  };
  let { state } = await loadMfaStatus(api, SECURITY_UNKNOWN);
  assert.equal(state.mfa.enabled, false);

  ({ state } = await beginMfaEnroll(api, state, "my-password-9"));
  assert.equal(state.phase, "enroll-secret");
  assert.equal(state.enrollSecret.secret, "SECRETVALUE");
  assert.ok(!JSON.stringify(state).includes("my-password-9"));

  const failed = await confirmMfaEnroll(api, state, "000000");
  assert.ok(failed.error);
  assert.equal(failed.state.phase, "enroll-secret"); // retry with fresh code
  state = failed.state;

  const confirmed = await confirmMfaEnroll(api, state, "123456");
  assert.equal(confirmed.error, null);
  assert.equal(confirmed.state.enrollSecret, null); // secret destroyed
  state = confirmed.state;

  ({ state } = await issueBackupCodes(api, state, "my-password-9"));
  assert.equal(state.phase, "backup-codes");
  assert.deepEqual(state.backupCodes, ["AAAA-1111", "BBBB-2222"]);
  state = dismissShownOnce(state);
  assert.equal(state.backupCodes, null);
  assert.ok(!JSON.stringify(state).includes("AAAA-1111"));

  ({ state } = await submitStepUp(api, state, { password: "my-password-9" }));
  assert.equal(state.stepUp.method, "password");
  assert.ok(!JSON.stringify(state).includes("my-password-9"));

  const dismissed = dismissShownOnce(
    (await beginMfaEnroll(api, state, "my-password-9")).state);
  assert.equal(dismissed.enrollSecret, null);
});

test("security screen: secure empty fields, secret only in shown-once phase, bn/en", async () => {
  const base = { ...SECURITY_UNKNOWN, phase: "ready",
    mfa: { enabled: false, pending: false, confirmedAt: null } };
  for (const locale of ["bn", "en"]) {
    const screen = securityScreen({ locale, session: signedIn, securityState: base });
    assert.equal(screen.header.toggle.id, "language-toggle");
    assert.equal(screen.stepUp.field.secure, true);
    assert.equal(screen.stepUp.field.value, "");
    assert.equal(screen.mfa.enrollSecret, null);
    assert.ok(screen.mfa.enroll);
    assert.ok(!JSON.stringify(screen).includes("SECRETVALUE"));
  }
  const secretPhase = { ...base, phase: "enroll-secret",
    enrollSecret: { secret: "SECRETVALUE", otpauthUri: "otpauth://totp/x" } };
  const shown = securityScreen({ locale: "bn", session: signedIn, securityState: secretPhase });
  assert.equal(shown.mfa.enrollSecret.secret, "SECRETVALUE");
  assert.match(shown.mfa.enrollSecret.warning, /একবারই/);
  const totp = securityScreen({ locale: "en", session: signedIn,
    securityState: base, stepUpMethod: "totp" });
  assert.equal(totp.stepUp.field.name, "totpCode");
  assert.equal(totp.stepUp.methods.filter((m) => m.selected).length, 1);
});

test("validators: tenant slug/kind/name/timezone; step-up keeps exactly one proof", () => {
  const good = validateTenantCreate({ slug: " My-School ", kind: "school",
    displayName: "My School", timezone: "Asia/Dhaka" });
  assert.deepEqual(good.errors, {});
  assert.equal(good.values.slug, "my-school");
  const bad = validateTenantCreate({ slug: "-bad--slug-", kind: "castle",
    displayName: "", timezone: "Nowhere/Place" });
  assert.deepEqual(Object.keys(bad.errors).sort(),
    ["displayName", "kind", "slug", "timezone"]);

  const proof = validateStepUp({ method: "totp", totpCode: "123456", password: "leak" });
  assert.deepEqual(proof.errors, {});
  assert.deepEqual(Object.keys(proof.values).sort(), ["method", "totpCode"]);
  assert.ok(validateStepUp({ method: "totp", totpCode: "12" }).errors.totpCode);
  assert.ok(validateStepUp({}).errors.proof);
});

test("navigation/session: new routes guarded; tenantId from me; confirmed event signed-in only", () => {
  for (const name of ["tenants", "tenant-create", "learning", "security"]) {
    assert.equal(guardRoute({ name, params: {} }, "signedOut").route.name, "login", name);
    assert.equal(guardRoute({ name, params: {} }, "signedIn").route.name, name);
    assert.deepEqual(parseDeepLink(`main://${name}`), { name, params: {} });
  }
  const me = sessionReducer({ status: "checking" },
    { type: "me-ok", data: { accountId: "a1", tenantId: "t7" } });
  assert.equal(me.tenantId, "t7");
  const fresh = sessionReducer({ status: "checking" },
    { type: "me-ok", data: { accountId: "a1", tenantId: null } });
  assert.equal(fresh.tenantId, null);
  assert.equal(sessionReducer(fresh,
    { type: "tenant-confirmed", tenantId: "t9" }).tenantId, "t9");
  const out = { status: "signedOut", accountId: null, tenantId: null };
  assert.equal(sessionReducer(out,
    { type: "tenant-confirmed", tenantId: "t9" }).tenantId, null);
});

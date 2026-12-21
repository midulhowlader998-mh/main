/** Wave 30 Dev5: ops tenant action model — own-membership list +
 * exact-id manual form behind the platform.tenant.* gate, status-
 * driven actions, verbatim refusals, re-read proof. Fake fetch/api
 * here; real-server proof in real-api-e2e.test.js. */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ApiError, createMobileApiClient,
} from "../src/api-client.js";
import {
  OPS_TENANTS_UNKNOWN, canViewOpsTenants, loadOpsTenants,
  opsTenantActionsFor, opsTenantsCounts, performOpsTenantAction,
  validateOpsTenantAction,
} from "../src/ops-tenants.js";
import {
  opsTenantsScreen, profileScreen, screenForRoute,
} from "../src/screens.js";
import { guardRoute, parseDeepLink } from "../src/navigation.js";
import { DICT } from "../src/i18n.js";

const signedIn = { status: "signedIn", accountId: "ops1",
  emailVerified: true, tenantId: null, error: null };
const READ = "platform.tenant.read";
const REVIEW = "platform.tenant.review";
const SUSPEND = "platform.tenant.suspend";

const tenant = (over = {}) => ({ id: "t1", slug: "alpha", kind: "school",
  status: "pending_review", displayName: "Alpha", locale: "bn",
  timezone: null, memberCount: 1, maxMembers: 10,
  createdAt: "2026-12-20T00:00:00Z", role: "owner", ...over });

/** Recording fake api; handlers overridden per test. */
function fakeApi(over = {}) {
  const calls = [];
  const api = {
    calls,
    async platformPermissions() {
      calls.push("permissions");
      return { permissions: over.permissions ?? [READ, REVIEW, SUSPEND] };
    },
    async myTenants() {
      calls.push("myTenants");
      if (over.myTenantsError) throw over.myTenantsError;
      return { tenants: over.tenants ?? [tenant()] };
    },
    async activateTenant(id) {
      calls.push(`activate:${id}`);
      if (over.actionError) throw over.actionError;
      return tenant({ id, status: "active", role: undefined });
    },
    async setTenantSuspension(id, suspended) {
      calls.push(`suspension:${id}:${suspended}`);
      if (over.actionError) throw over.actionError;
      return tenant({ id, status: suspended ? "suspended" : "active",
        role: undefined });
    },
  };
  return api;
}
const httpError = (code, status = 409) => new ApiError({
  kind: "http", status, code,
  messageEn: `${code} en`, messageBn: `${code} bn` });

test("gate: any tenant platform power views; none forbids with zero tenant calls and drops rows", async () => {
  assert.equal(canViewOpsTenants([READ]), true);
  assert.equal(canViewOpsTenants([REVIEW]), true);
  assert.equal(canViewOpsTenants(["platform.audit.read"]), false);
  assert.equal(canViewOpsTenants(null), false);
  const api = fakeApi({ permissions: ["platform.audit.read"] });
  const seeded = { ...OPS_TENANTS_UNKNOWN, phase: "ready",
    tenants: [tenant()], lastResult: tenant() };
  const { state, error } = await loadOpsTenants(api, seeded);
  assert.equal(error, null);
  assert.equal(state.phase, "forbidden");
  assert.equal(state.tenants, null);
  assert.equal(state.lastResult, null);
  assert.deepEqual(api.calls, ["permissions"]);
  const screen = opsTenantsScreen({ locale: "bn", session: signedIn,
    opsTenantsState: state });
  assert.equal(screen.state, "forbidden");
  assert.deepEqual(screen.tenants, []);
  assert.equal(screen.manualForm, null);
});

test("load: own list only, counted by status; list failure keeps gate + manual form", async () => {
  const rows = [tenant(), tenant({ id: "t2", slug: "beta",
      status: "active", role: "member" }),
    tenant({ id: "t3", slug: "gamma", status: "suspended" })];
  const { state } = await loadOpsTenants(fakeApi({ tenants: rows }));
  assert.equal(state.phase, "ready");
  assert.deepEqual(opsTenantsCounts(state), { ownTotal: 3,
    byStatus: { draft: 0, pending_review: 1, active: 1, suspended: 1,
      closed: 0 }, actionable: 3 });
  assert.deepEqual(opsTenantsCounts(OPS_TENANTS_UNKNOWN),
    { ownTotal: null, byStatus: null, actionable: null });

  const failing = fakeApi({ myTenantsError: httpError("BOOM", 500) });
  const failed = await loadOpsTenants(failing);
  assert.equal(failed.state.phase, "ready");
  assert.equal(failed.state.tenants, null);
  assert.equal(failed.state.tenantsError.code, "BOOM");
  const screen = opsTenantsScreen({ locale: "en", session: signedIn,
    opsTenantsState: failed.state });
  assert.equal(screen.tenantsErrorCode, "BOOM");
  assert.ok(screen.manualForm);
  assert.ok(screen.noPlatformListLabel.includes("no platform-wide"));
});

test("actions follow status x permission exactly; read-only gets none", () => {
  const all = [READ, REVIEW, SUSPEND];
  assert.deepEqual(opsTenantActionsFor("pending_review", all),
    ["activate", "suspend"]);
  assert.deepEqual(opsTenantActionsFor("draft", all), ["suspend"]);
  assert.deepEqual(opsTenantActionsFor("active", all), ["suspend"]);
  assert.deepEqual(opsTenantActionsFor("suspended", all), ["reactivate"]);
  assert.deepEqual(opsTenantActionsFor("closed", all), []);
  assert.deepEqual(opsTenantActionsFor("bogus", all), []);
  assert.deepEqual(opsTenantActionsFor("pending_review", [REVIEW]),
    ["activate"]);
  assert.deepEqual(opsTenantActionsFor("pending_review", [SUSPEND]),
    ["suspend"]);
  for (const status of ["draft", "pending_review", "active", "suspended"]) {
    assert.deepEqual(opsTenantActionsFor(status, [READ]), [], status);
  }
});

test("manual form validation: exact id + permitted action only", () => {
  assert.deepEqual(
    validateOpsTenantAction({ tenantId: " t9 ", action: "suspend" },
      [SUSPEND]),
    { values: { tenantId: "t9", action: "suspend" }, errors: {} });
  assert.equal(validateOpsTenantAction(
    { tenantId: "", action: "suspend" }, [SUSPEND]).errors.tenantId,
    "opsTenants.idRequired");
  assert.equal(validateOpsTenantAction(
    { tenantId: "a b", action: "suspend" }, [SUSPEND]).errors.tenantId,
    "opsTenants.idRequired");
  assert.equal(validateOpsTenantAction(
    { tenantId: "t9", action: "activate" }, [SUSPEND]).errors.action,
    "opsTenants.actionRequired");
  assert.equal(validateOpsTenantAction(
    { tenantId: "t9", action: "delete" }, [REVIEW, SUSPEND]).errors.action,
    "opsTenants.actionRequired");
});

test("perform: local refusal (no permission / bad id) makes zero network calls", async () => {
  const api = fakeApi({ permissions: [READ] });
  const { state } = await loadOpsTenants(api);
  api.calls.length = 0;
  const refused = await performOpsTenantAction(api, state,
    { tenantId: "t1", action: "activate" });
  assert.equal(refused.error.code, "opsTenants.actionRequired");
  assert.deepEqual(refused.fieldErrors,
    { action: "opsTenants.actionRequired" });
  assert.deepEqual(api.calls, []);
  assert.equal(refused.state.tenants[0].status, "pending_review");
});

test("perform success: re-read confirms own row; foreign id stands on server answer", async () => {
  // Own tenant: re-read list shows the new status.
  const ownApi = fakeApi({ tenants: [tenant()] });
  let { state } = await loadOpsTenants(ownApi);
  ownApi.myTenants = async () => {
    ownApi.calls.push("myTenants");
    return { tenants: [tenant({ status: "active" })] };
  };
  const done = await performOpsTenantAction(ownApi, state,
    { tenantId: "t1", action: "activate" });
  assert.equal(done.error, null);
  assert.equal(done.state.notice, "opsTenants.doneNotice");
  assert.equal(done.state.tenants[0].status, "active");
  assert.equal(done.state.lastResult.status, "active");
  assert.deepEqual(ownApi.calls.slice(2), ["activate:t1", "myTenants"]);

  // Foreign tenant by exact id: absent from own list after re-read.
  const foreignApi = fakeApi({ tenants: [] });
  ({ state } = await loadOpsTenants(foreignApi));
  const foreign = await performOpsTenantAction(foreignApi, state,
    { tenantId: "foreign-9", action: "suspend" });
  assert.equal(foreign.error, null);
  assert.equal(foreign.state.notice, "opsTenants.doneForeignNotice");
  assert.equal(foreign.state.lastResult.id, "foreign-9");
  assert.equal(foreign.state.lastResult.status, "suspended");
  assert.deepEqual(foreign.state.tenants, []);
});

test("perform refusal: verbatim code+message, rows standing, no local flip", async () => {
  const api = fakeApi({ tenants: [tenant({ status: "active" })],
    actionError: httpError("INVALID_TRANSITION") });
  const { state } = await loadOpsTenants(api);
  const refused = await performOpsTenantAction(api, state,
    { tenantId: "t1", action: "activate" });
  assert.equal(refused.error.code, "INVALID_TRANSITION");
  assert.equal(refused.state.tenants[0].status, "active");
  assert.equal(refused.state.lastResult, null);
  assert.equal(refused.state.notice, null);
  const bn = opsTenantsScreen({ locale: "bn", session: signedIn,
    opsTenantsState: refused.state });
  assert.equal(bn.error, "INVALID_TRANSITION bn");
  assert.equal(bn.errorCode, "INVALID_TRANSITION");
  assert.ok(bn.errorCodeLabel.includes("INVALID_TRANSITION"));
  const en = opsTenantsScreen({ locale: "en", session: signedIn,
    opsTenantsState: refused.state });
  assert.equal(en.error, "INVALID_TRANSITION en");
});

test("perform unconfirmed: re-read failure/disagreement claims no notice", async () => {
  const api = fakeApi({ tenants: [tenant()] });
  const { state } = await loadOpsTenants(api);
  api.myTenants = async () => { throw httpError("BOOM", 500); };
  const unconfirmed = await performOpsTenantAction(api, state,
    { tenantId: "t1", action: "activate" });
  assert.equal(unconfirmed.error.code, "BOOM");
  assert.equal(unconfirmed.state.notice, null);
  assert.equal(unconfirmed.state.lastResult.status, "active");
  assert.equal(unconfirmed.state.tenants[0].status, "pending_review");

  const staleApi = fakeApi({ tenants: [tenant()] });
  const loaded = await loadOpsTenants(staleApi);
  const stale = await performOpsTenantAction(staleApi, loaded.state,
    { tenantId: "t1", action: "activate" });
  assert.equal(stale.error.kind, "bad_response");
  assert.equal(stale.state.notice, null);
  assert.equal(stale.state.tenants[0].status, "pending_review");
});

test("api client: explicit boolean on the wire, id/status cross-checked", async () => {
  const calls = [];
  const fetchImpl = async (url, opts = {}) => {
    const method = opts.method ?? "GET";
    const body = opts.body ? JSON.parse(opts.body) : null;
    calls.push({ url, method, body });
    const data = url.endsWith("/auth/csrf") ? { csrfToken: "c1" }
      : { id: "t1", slug: "alpha", kind: "school",
          status: url.endsWith("/activate") ? "active"
            : body.suspended ? "suspended" : "draft",
          settings: { displayName: "Alpha", locale: "bn" },
          memberCount: 1, maxMembers: 10,
          createdAt: "2026-12-20T00:00:00Z" };
    return { ok: true, status: 200, json: async () => ({ data }) };
  };
  const api = createMobileApiClient({
    base: "http://127.0.0.1:9", dev: true, fetchImpl });
  assert.equal((await api.activateTenant("t1")).status, "active");
  assert.equal((await api.setTenantSuspension("t1", true)).status,
    "suspended");
  // Reactivate restores suspended-from (draft here) — accepted.
  assert.equal((await api.setTenantSuspension("t1", false)).status, "draft");
  const writes = calls.filter((c) => c.method === "POST"
    && !c.url.endsWith("/auth/csrf"));
  assert.deepEqual(writes.map((c) => c.body), [{}, { suspended: true },
    { suspended: false }]);
  // Non-boolean never reaches the wire (route would read it as suspend).
  const before = calls.length;
  await assert.rejects(api.setTenantSuspension("t1", "false"),
    (err) => err.kind === "config");
  await assert.rejects(api.setTenantSuspension("t1"),
    (err) => err.kind === "config");
  await assert.rejects(api.activateTenant(" t1 "),
    (err) => err.kind === "config");
  assert.equal(calls.length, before);
});

test("api client: wrong-id or wrong-status answer is bad_response", async () => {
  const mk = (data) => createMobileApiClient({
    base: "http://127.0.0.1:9", dev: true,
    fetchImpl: async (url) => ({ ok: true, status: 200,
      json: async () => ({ data: url.endsWith("/auth/csrf")
        ? { csrfToken: "c1" } : data }) }) });
  const base = { slug: "alpha", kind: "school",
    settings: { displayName: "Alpha" }, memberCount: 1, maxMembers: 10 };
  await assert.rejects(
    mk({ ...base, id: "other", status: "active" }).activateTenant("t1"),
    (err) => err.kind === "bad_response");
  await assert.rejects(
    mk({ ...base, id: "t1", status: "pending_review" })
      .activateTenant("t1"),
    (err) => err.kind === "bad_response");
  await assert.rejects(
    mk({ ...base, id: "t1", status: "suspended" })
      .setTenantSuspension("t1", false),
    (err) => err.kind === "bad_response");
});

test("screen bn/en: one toggle, status actions, manual options by permission, route+profile", async () => {
  const rows = [tenant(), tenant({ id: "t2", slug: "beta",
    status: "suspended", role: "member" })];
  const { state } = await loadOpsTenants(fakeApi({ tenants: rows }));
  for (const locale of ["bn", "en"]) {
    const screen = opsTenantsScreen({ locale, session: signedIn,
      opsTenantsState: state });
    assert.equal(screen.header.toggle.id, "language-toggle");
    assert.equal(screen.header.toggle.label, locale === "bn" ? "EN" : "বাংলা");
    assert.deepEqual(screen.tenants[0].actions.map((a) => a.id),
      ["activate", "suspend"]);
    assert.deepEqual(screen.tenants[1].actions.map((a) => a.id),
      ["reactivate"]);
    assert.deepEqual(
      screen.manualForm.fields[1].options.map((o) => o.id),
      ["activate", "suspend", "reactivate"]);
    assert.equal(screen.viewOnly, false);
    assert.ok(screen.ownTitle.length > 0);
  }
  // Read-only: rows, no actions, no manual form, view-only label.
  const readOnly = await loadOpsTenants(
    fakeApi({ permissions: [READ], tenants: rows }));
  const roScreen = opsTenantsScreen({ locale: "bn", session: signedIn,
    opsTenantsState: readOnly.state });
  assert.equal(roScreen.viewOnly, true);
  assert.ok(roScreen.viewOnlyLabel);
  assert.equal(roScreen.manualForm, null);
  assert.ok(roScreen.tenants.every((row) => row.actions.length === 0));

  assert.deepEqual(parseDeepLink("main://ops-tenants"),
    { name: "ops-tenants", params: {} });
  assert.equal(guardRoute({ name: "ops-tenants" }, "signedOut")
    .route.name, "login");
  const routed = screenForRoute({ name: "ops-tenants" },
    { locale: "bn", session: signedIn, opsTenantsState: state });
  assert.equal(routed.screen.name, "ops-tenants");
  const profile = profileScreen({ locale: "bn", session: signedIn,
    platformPermissions: [SUSPEND] });
  assert.ok(profile.actions.some((a) => a.id === "ops-tenants"));
  const plain = profileScreen({ locale: "bn", session: signedIn,
    platformPermissions: [] });
  assert.ok(!plain.actions.some((a) => a.id === "ops-tenants"));
});

test("i18n parity: every opsTenants key exists in bn and en", () => {
  const bn = Object.keys(DICT.bn).filter((k) => k.startsWith("opsTenants."));
  const en = Object.keys(DICT.en).filter((k) => k.startsWith("opsTenants."));
  assert.ok(bn.length >= 20, `only ${bn.length} keys`);
  assert.deepEqual(bn.sort(), en.sort());
  assert.deepEqual(Object.keys(DICT.bn).sort(), Object.keys(DICT.en).sort());
});

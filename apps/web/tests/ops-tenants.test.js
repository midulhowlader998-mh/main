/** Wave 29 Dev4: platform tenant review/suspension (#/ops/tenants).
 * Server truth being pinned: there is NO platform-wide tenant list
 * endpoint (GET /tenants = own memberships only), activate is
 * platform.tenant.review from pending_review, suspension is
 * platform.tenant.suspend with an explicit boolean. The page must
 * say the list endpoint is missing, label the own list as own,
 * offer only the actions the caller's permission + the tenant's
 * server status allow, and show refusals verbatim. Real-server
 * proof lives in real-api-e2e.test.js. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DICT, LOCALES, t } from "../src/i18n.js";
import { escapeHtml, parseRoute, renderApp } from "../src/app.js";
import { createApiClient } from "../src/api.js";
import {
  canReadOpsTenants, canReviewOpsTenants, canSuspendOpsTenants,
  canViewOpsTenants, opsTenantActionsFor, validateOpsTenantAction,
  OPS_TENANT_READ_PERMISSION, OPS_TENANT_REVIEW_PERMISSION,
  OPS_TENANT_SUSPEND_PERMISSION,
} from "../src/ops-tenants-page.js";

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
const ALL = { permissions: ["platform.tenant.read",
  "platform.tenant.review", "platform.tenant.suspend"] };
const READ_ONLY = { permissions: ["platform.tenant.read"] };
const REVIEW_ONLY = { permissions: ["platform.tenant.review"] };
const SUSPEND_ONLY = { permissions: ["platform.tenant.suspend"] };
const NONE = { permissions: ["platform.audit.read"] };
const TENANTS = [
  { id: "ten-pending", slug: "pending-school", kind: "school",
    status: "pending_review", role: "owner", memberCount: 3, maxMembers: 50,
    createdAt: "2026-12-20T00:00:00.000Z",
    settings: { displayName: "Pending <script>alert(1)</script>" } },
  { id: "ten-active", slug: "active-school", kind: "college",
    status: "active", role: "admin", memberCount: 10, maxMembers: 50,
    settings: { displayName: "Active" } },
  { id: "ten-suspended", slug: "susp-school", kind: "madrasa",
    status: "suspended", role: "viewer", memberCount: 1, maxMembers: 50,
    settings: { displayName: "Suspended" } },
  { id: "ten-draft", slug: "draft-school", kind: "coaching",
    status: "draft", role: "owner", memberCount: 1, maxMembers: 50,
    settings: { displayName: "Draft" } },
];
const readyState = (permissions, extra = {}) => ({
  status: "ready", permissions, permissionsError: null,
  tenants: TENANTS, tenantsError: null, busy: null, noticeKey: null,
  actionError: null, formErrors: {}, values: {}, lastResult: null,
  ...extra,
});
const render = (locale, auth, opsTenantsState) =>
  renderApp({ hash: "#/ops/tenants", locale, auth, opsTenantsState });
const formsFor = (html, tenantId) =>
  [...html.matchAll(new RegExp(
    `data-page-form="ops-tenant-action"\\s+data-tenant-id="${tenantId}" data-action-kind="([a-z]+)"`, "g"))]
    .map((m) => m[1]);

test("route + i18n parity: #/ops/tenants, 32 keys both locales, one toggle, links", () => {
  assert.equal(parseRoute("#/ops/tenants").name, "ops-tenants");
  assert.equal(parseRoute("#/ops").name, "ops");
  const keys = Object.keys(DICT.bn).filter(
    (k) => k.startsWith("opsTenants.") || k === "nav.opsTenants");
  assert.equal(keys.length, 32, `counted ${keys.length} opsTenants keys`);
  for (const key of keys) {
    assert.ok(DICT.bn[key]?.length > 0, `bn ${key}`);
    assert.ok(DICT.en[key]?.length > 0, `en ${key}`);
  }
  assert.equal(OPS_TENANT_READ_PERMISSION, "platform.tenant.read");
  assert.equal(OPS_TENANT_REVIEW_PERMISSION, "platform.tenant.review");
  assert.equal(OPS_TENANT_SUSPEND_PERMISSION, "platform.tenant.suspend");
  for (const locale of LOCALES) {
    const html = render(locale, AUTHED, readyState(ALL));
    assert.ok(html.includes(escapeHtml(t(locale, "opsTenants.title"))), locale);
    assert.equal((html.match(/data-action="lang"/g) ?? []).length, 1,
      "exactly one toggle");
  }
  const dash = renderApp({ hash: "#/dashboard", locale: "bn", auth: AUTHED });
  assert.ok(dash.includes('href="#/ops/tenants"'), "dashboard links tenant ops");
  const ops = renderApp({ hash: "#/ops", locale: "bn", auth: AUTHED,
    opsState: { status: "ready", permissions: NONE, permissionsError: null,
      readiness: null, readinessError: null, modules: null, modulesError: null } });
  assert.ok(ops.includes('href="#/ops/tenants"'), "ops summary links tenant ops");
});

test("gate: no permission / unknown / signed out claim no list or control", () => {
  assert.equal(canViewOpsTenants(ALL), true);
  assert.equal(canViewOpsTenants(READ_ONLY), true);
  assert.equal(canViewOpsTenants(NONE), false);
  assert.equal(canViewOpsTenants(null), false);
  assert.equal(canViewOpsTenants({ permissions: "platform.tenant.read" }), false,
    "a non-array answer grants nothing");
  assert.equal(canReadOpsTenants(ALL), true);
  assert.equal(canReviewOpsTenants(REVIEW_ONLY), true);
  assert.equal(canReviewOpsTenants(SUSPEND_ONLY), false);
  assert.equal(canSuspendOpsTenants(SUSPEND_ONLY), true);
  assert.equal(canSuspendOpsTenants(REVIEW_ONLY), false);
  for (const locale of LOCALES) {
    const denied = render(locale, AUTHED, readyState(NONE));
    assert.ok(denied.includes(escapeHtml(t(locale, "opsTenants.noPermission"))), locale);
    assert.ok(!denied.includes("pending-school"),
      "no tenant rows without permission, even if state was handed in");
    assert.ok(!denied.includes('data-page-form="ops-tenant-action"'));
    assert.ok(!denied.includes('data-page-form="ops-tenant-manual"'));

    const unknown = render(locale, AUTHED, readyState(null, {
      permissionsError: { message: "rbac down", code: "INTERNAL" } }));
    assert.ok(unknown.includes("rbac down"), "gate failure verbatim");
    assert.ok(unknown.includes(escapeHtml(t(locale, "opsTenants.gateUnknown"))));
    assert.ok(!unknown.includes("pending-school"));
    assert.ok(unknown.includes('data-action="retry-ops-tenants"'));

    const signedOut = render(locale, ANON, null);
    assert.ok(signedOut.includes('href="#/login"'));
    assert.ok(!signedOut.includes("pending-school"));
  }
});

test("honest list: missing platform endpoint stated, own list labelled, escaped", () => {
  for (const locale of LOCALES) {
    const html = render(locale, AUTHED, readyState(ALL));
    assert.ok(html.includes(escapeHtml(t(locale, "opsTenants.noPlatformList"))),
      "missing list endpoint said plainly");
    assert.ok(html.includes(escapeHtml(t(locale, "opsTenants.ownTitle"))));
    assert.ok(html.includes(escapeHtml(t(locale, "opsTenants.ownLead"))),
      "own list never dressed as platform list");
    assert.ok(html.includes("Pending &lt;script&gt;alert(1)&lt;/script&gt;"),
      "display name escaped");
    assert.ok(!html.includes("<script>alert(1)</script>"), "no injected markup");
    assert.ok(html.includes("/pending-school"));
    assert.ok(html.includes("3/50"), "server member counts as sent");
    assert.ok(html.includes(escapeHtml(t(locale, "opsTenants.status.pending_review"))));
    assert.ok(html.includes(escapeHtml(t(locale, "opsTenants.status.suspended"))));
  }
  const empty = render("bn", AUTHED, readyState(ALL, { tenants: [] }));
  assert.ok(empty.includes(escapeHtml(t("bn", "opsTenants.ownNone"))));
  const failed = render("en", AUTHED, readyState(ALL, {
    tenants: null, tenantsError: { message: "db gone", code: "INTERNAL" } }));
  assert.ok(failed.includes("db gone"), "list failure verbatim");
  assert.ok(failed.includes(escapeHtml(t("en", "opsTenants.listError"))));
  assert.ok(failed.includes('data-action="retry-ops-tenants"'));
});

test("actions follow status + own permission only", () => {
  assert.deepEqual(opsTenantActionsFor("pending_review", ALL),
    ["activate", "suspend"]);
  assert.deepEqual(opsTenantActionsFor("draft", ALL), ["suspend"]);
  assert.deepEqual(opsTenantActionsFor("active", ALL), ["suspend"]);
  assert.deepEqual(opsTenantActionsFor("suspended", ALL), ["reactivate"],
    "suspended reactivates; activate is not offered around the restore");
  assert.deepEqual(opsTenantActionsFor("closed", ALL), []);
  assert.deepEqual(opsTenantActionsFor("future_status", ALL), []);
  assert.deepEqual(opsTenantActionsFor("pending_review", REVIEW_ONLY), ["activate"]);
  assert.deepEqual(opsTenantActionsFor("pending_review", SUSPEND_ONLY), ["suspend"]);
  assert.deepEqual(opsTenantActionsFor("suspended", REVIEW_ONLY), []);
  assert.deepEqual(opsTenantActionsFor("active", READ_ONLY), []);

  const all = render("en", AUTHED, readyState(ALL));
  assert.deepEqual(formsFor(all, "ten-pending"), ["activate", "suspend"]);
  assert.deepEqual(formsFor(all, "ten-active"), ["suspend"]);
  assert.deepEqual(formsFor(all, "ten-suspended"), ["reactivate"]);
  assert.deepEqual(formsFor(all, "ten-draft"), ["suspend"]);
  assert.ok(all.includes('data-page-form="ops-tenant-manual"'),
    "by-id form for tenants the operator does not belong to");

  const readOnly = render("en", AUTHED, readyState(READ_ONLY));
  assert.ok(readOnly.includes(escapeHtml(t("en", "opsTenants.viewOnly"))));
  assert.ok(!readOnly.includes('data-page-form="ops-tenant-action"'));
  assert.ok(!readOnly.includes('data-page-form="ops-tenant-manual"'));
  assert.ok(readOnly.includes("/pending-school"), "read-only still sees own list");

  const reviewOnly = render("en", AUTHED, readyState(REVIEW_ONLY));
  assert.deepEqual(formsFor(reviewOnly, "ten-pending"), ["activate"]);
  assert.ok(!reviewOnly.includes('value="suspend"'),
    "manual form offers only permitted actions");
  assert.ok(reviewOnly.includes('value="activate"'));
});

test("manual validation + refusal/result rendering verbatim", () => {
  assert.deepEqual(validateOpsTenantAction({}, ALL).errors,
    { tenantId: "opsTenants.idRequired", action: "opsTenants.actionRequired" });
  assert.deepEqual(
    validateOpsTenantAction({ tenantId: " x ", action: "suspend" }, REVIEW_ONLY).errors,
    { action: "opsTenants.actionRequired" },
    "action outside the caller's permission is refused client-side too");
  assert.deepEqual(
    validateOpsTenantAction({ tenantId: " x ", action: "activate" }, REVIEW_ONLY),
    { values: { tenantId: "x", action: "activate" }, errors: {} });

  const refused = render("en", AUTHED, readyState(ALL, {
    actionError: { message: "tenant not found", code: "TENANT_NOT_FOUND" },
    values: { tenantId: "nope", action: "suspend" },
  }));
  assert.ok(refused.includes("tenant not found"), "refusal verbatim");
  assert.ok(refused.includes("TENANT_NOT_FOUND"), "refusal code verbatim");
  assert.ok(refused.includes('value="nope"'), "typed id kept for correction");

  const done = render("bn", AUTHED, readyState(ALL, {
    noticeKey: "opsTenants.done.suspend",
    lastResult: { id: "ten-active", slug: "active-school", kind: "college",
      status: "suspended", memberCount: 10, maxMembers: 50,
      settings: { displayName: "Active" } },
  }));
  assert.ok(done.includes(escapeHtml(t("bn", "opsTenants.done.suspend"))));
  assert.ok(done.includes(escapeHtml(t("bn", "opsTenants.resultTitle"))));
  assert.ok(done.includes(escapeHtml(t("bn", "opsTenants.status.suspended"))),
    "result status is the server's answer");
});

test("api client: explicit boolean, exact routes, malformed success refused", async () => {
  const calls = [];
  const ok = (data) => ({ ok: true, status: 200,
    headers: { get: () => "application/json" },
    json: async () => ({ data }) });
  const api = createApiClient({ base: "http://x", cookieReader: () => "csrf=tok",
    fetchImpl: async (url, opts) => {
      calls.push({ url, method: opts.method, body: JSON.parse(opts.body) });
      const id = decodeURIComponent(url.split("/tenants/")[1].split("/")[0]);
      return ok({ id, slug: "s", status: "active" });
    } });
  await api.tenantActivate("ten 1");
  await api.tenantSuspension("ten-2", true);
  await api.tenantSuspension("ten-2", false);
  assert.deepEqual(calls, [
    { url: "http://x/api/v1/tenants/ten%201/activate", method: "POST", body: {} },
    { url: "http://x/api/v1/tenants/ten-2/suspension", method: "POST",
      body: { suspended: true } },
    { url: "http://x/api/v1/tenants/ten-2/suspension", method: "POST",
      body: { suspended: false } },
  ]);
  await assert.rejects(() => api.tenantSuspension("ten-2"),
    /explicit boolean/, "omitted boolean never sent (server would suspend)");
  await assert.rejects(() => api.tenantSuspension("ten-2", "false"),
    /explicit boolean/);

  const bad = createApiClient({ base: "http://x", cookieReader: () => "csrf=tok",
    fetchImpl: async () => ok({ id: "someone-else", status: "active" }) });
  await assert.rejects(() => bad.tenantActivate("ten-9"),
    (err) => err.kind === "bad_response",
    "a success naming another tenant is not rendered as done");
});

test("wiring: main.js gates, re-checks, re-reads; mobile CSS present", () => {
  const main = read("../src/main.js");
  assert.ok(main.includes("loadOpsTenants"), "loader wired");
  assert.ok(main.includes('"ops-tenants"'), "route triggers load");
  assert.ok(main.includes('kind === "ops-tenant-action"'), "row form handled");
  assert.ok(main.includes('kind === "ops-tenant-manual"'), "manual form handled");
  assert.ok(main.includes("canReviewOpsTenants(opsTenantsState?.permissions)"),
    "gate re-checked at submit");
  assert.ok(main.includes("api.tenantSuspension(values.tenantId"),
    "suspension goes through the explicit-boolean client");
  assert.ok(main.includes("opsTenantsState = null"), "cleared with page data");
  const css = read("../src/styles.css");
  assert.ok(css.includes(".ops-tenant-action .btn { min-height: 48px; }"),
    "48px touch targets");
  assert.ok(css.includes(".ops-tenant { overflow-wrap: anywhere; }"),
    "long ids wrap on mobile");
});

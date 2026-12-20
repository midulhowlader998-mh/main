/** Wave 26 Dev4: terms admin (#/ops/terms) against the server's
 * real Wave 26 contract (probed over HTTP): GET terms/versions
 * (platform.audit.read) -> { versions, current, acceptedVersions,
 * readiness }; POST terms/versions (platform.terms.manage) registers
 * a real draft (contentRef + SHA-256 hash mandatory, content
 * verified); POST terms/versions/:version/effective makes it
 * effective. View-only accounts get no form; refusals verbatim;
 * content never re-rendered. Real-server proof in real-api-e2e. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DICT, LOCALES, t } from "../src/i18n.js";
import { escapeHtml, parseRoute, renderApp } from "../src/app.js";
import { createApiClient } from "../src/api.js";
import {
  TERMS_ADMIN_MANAGE_PERMISSION, TERMS_ADMIN_VIEW_PERMISSION,
  canManageTermsAdmin, canViewTermsAdmin,
  validateTermsEffective, validateTermsRegister,
} from "../src/terms-admin-page.js";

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
const HASH = `sha256:${"a".repeat(64)}`;
const VERSIONS = {
  versions: [
    { version: "v1", status: "effective", contentRef: null,
      contentHash: null, contentVerified: false, placeholder: true,
      effectiveFrom: "2026-12-20T00:00:00Z",
      registeredAt: "2026-12-20T00:00:00Z", retiredAt: null,
      acceptedUntil: null, consentKind: "placeholder-consent" },
    { version: "v2-<b>x</b>", status: "draft", contentRef: "doc:terms-v2",
      contentHash: HASH, contentVerified: false, placeholder: false,
      effectiveFrom: null, registeredAt: "2026-12-20T01:00:00Z",
      retiredAt: null, acceptedUntil: null, consentKind: "terms-consent" },
    { version: "v0", status: "retired", contentRef: "doc:old",
      contentHash: HASH, contentVerified: true, placeholder: false,
      effectiveFrom: "2026-01-01T00:00:00Z",
      registeredAt: "2026-01-01T00:00:00Z",
      retiredAt: "2026-12-20T00:00:00Z", acceptedUntil: null,
      consentKind: "terms-consent" },
  ],
  current: null, acceptedVersions: ["v1"],
  readiness: { ok: false, state: "placeholder", version: "v1",
    placeholder: true, consentKind: "placeholder-consent",
    contentRef: null, contentHash: null,
    reason: "effective terms v1 is a placeholder <i>now</i>" },
};
const perms = (...codes) => ({ permissions: codes });
const VIEW = perms("platform.audit.read");
const MANAGE = perms("platform.audit.read", "platform.terms.manage");
const render = (locale, auth, termsAdminState) =>
  renderApp({ hash: "#/ops/terms", locale, auth, termsAdminState });

test("route + i18n parity: #/ops/terms, 38 tadmin keys, one toggle", () => {
  assert.equal(parseRoute("#/ops/terms").name, "terms-admin");
  const keys = Object.keys(DICT.bn)
    .filter((k) => k.startsWith("tadmin.") || k === "nav.termsAdmin");
  assert.equal(keys.length, 38, `counted ${keys.length} tadmin keys`);
  for (const key of keys) {
    assert.ok(DICT.bn[key]?.length > 0, `bn ${key}`);
    assert.ok(DICT.en[key]?.length > 0, `en ${key}`);
  }
  assert.equal(TERMS_ADMIN_VIEW_PERMISSION, "platform.audit.read");
  assert.equal(TERMS_ADMIN_MANAGE_PERMISSION, "platform.terms.manage");
  assert.equal(canViewTermsAdmin(VIEW), true);
  assert.equal(canManageTermsAdmin(VIEW), false);
  assert.equal(canManageTermsAdmin(MANAGE), true);
  assert.equal(canViewTermsAdmin(perms("platform.terms.manage")), false,
    "manage without audit.read cannot read the list");
  assert.equal(canViewTermsAdmin(null), false);
  for (const locale of LOCALES) {
    const html = render(locale, AUTHED,
      { status: "ready", permissions: MANAGE, versions: VERSIONS });
    assert.ok(html.includes(escapeHtml(t(locale, "tadmin.title"))), locale);
    assert.equal((html.match(/data-action="lang"/g) ?? []).length, 1,
      "exactly one toggle");
  }
  const dash = renderApp({ hash: "#/dashboard", locale: "bn", auth: AUTHED });
  assert.ok(dash.includes('href="#/ops/terms"'), "dashboard links terms admin");
});

test("manage: list/status/readiness, register + draft-effective forms, escaped", () => {
  for (const locale of LOCALES) {
    const html = render(locale, AUTHED,
      { status: "ready", permissions: MANAGE, versions: VERSIONS });
    assert.ok(html.includes(escapeHtml(t(locale, "tadmin.listTitle"))), locale);
    assert.ok(html.includes("<code>v1</code>"));
    assert.ok(html.includes("v2-&lt;b&gt;x&lt;/b&gt;"), "version escaped");
    assert.ok(!html.includes("<b>x</b>"), "no injected markup");
    assert.ok(html.includes(escapeHtml(t(locale, "terms.placeholderBadge"))));
    assert.ok(html.includes(HASH), "hash shown");
    assert.ok(html.includes("doc:terms-v2"));
    assert.ok(html.includes("placeholder-consent"));
    assert.ok(html.includes("effective terms v1 is a placeholder &lt;i&gt;now&lt;/i&gt;"),
      "readiness reason verbatim and escaped");
    assert.equal((html.match(/data-page-form="terms-admin-register"/g) ?? []).length, 1,
      "one register form");
    assert.ok(html.includes('name="contentHash"'), "hash field present");
    assert.ok(html.includes('name="contentRef"'));
    assert.equal((html.match(/data-page-form="terms-admin-effective"/g) ?? []).length, 1,
      "effective form only for the draft, not effective/retired");
    assert.ok(html.includes('data-version="v2-&lt;b&gt;x&lt;/b&gt;"'),
      "version escaped in attribute");
    assert.ok(html.includes('name="acceptPreviousUntil"'));
  }
});

test("view-only / no permission / anon / errors claim nothing extra", () => {
  const viewOnly = render("en", AUTHED,
    { status: "ready", permissions: VIEW, versions: VERSIONS });
  assert.ok(viewOnly.includes(escapeHtml(t("en", "tadmin.viewOnly"))));
  assert.ok(viewOnly.includes("<code>v1</code>"), "list still readable");
  assert.ok(!viewOnly.includes("<form"), "no form without terms.manage");

  const denied = render("bn", AUTHED,
    { status: "ready", permissions: perms("platform.wallet.operate"),
      versions: VERSIONS });
  assert.ok(denied.includes(escapeHtml(t("bn", "tadmin.noPermission"))));
  assert.ok(!denied.includes("<code>v1</code>"),
    "even a passed-in list is not shown without the gate");
  assert.ok(!denied.includes("<form"));

  const anon = render("en", ANON, null);
  assert.ok(anon.includes(escapeHtml(t("en", "page.signIn"))));
  assert.ok(!anon.includes("<code>v1</code>"));

  const gateFailed = render("en", AUTHED, { status: "ready",
    permissionsError: { message: "rbac down <i>now</i>", code: "INTERNAL" } });
  assert.ok(gateFailed.includes("rbac down &lt;i&gt;now&lt;/i&gt;"));
  assert.ok(gateFailed.includes(escapeHtml(t("en", "tadmin.gateUnknown"))));
  assert.ok(gateFailed.includes('data-action="retry-terms-admin"'));

  const listFailed = render("bn", AUTHED, { status: "ready",
    permissions: MANAGE,
    versionsError: { message: "terms down", code: "MODULE_DISABLED" } });
  assert.ok(listFailed.includes("terms down"));
  assert.ok(listFailed.includes("MODULE_DISABLED"));
  assert.ok(listFailed.includes(escapeHtml(t("bn", "tadmin.listError"))));
  assert.ok(listFailed.includes('data-action="retry-terms-admin"'));
});

test("validators: version/ref/hash/stamps, content optional", () => {
  const ok = validateTermsRegister({ version: " v2 ", contentRef: "doc:x",
    contentHash: HASH, content: "text", effectiveFrom: "" });
  assert.deepEqual(ok.errors, {});
  assert.equal(ok.values.version, "v2");
  assert.equal(ok.values.effectiveFrom, null);
  assert.deepEqual(validateTermsRegister({ version: "v 2",
    contentRef: " ", contentHash: "nope", effectiveFrom: "junk" }).errors, {
    version: "tadmin.versionInvalid",
    contentRef: "tadmin.contentRefInvalid",
    contentHash: "tadmin.hashInvalid",
    effectiveFrom: "tadmin.stampInvalid",
  });
  assert.deepEqual(validateTermsRegister({ version: "v2",
    contentRef: "doc:x", contentHash: "b".repeat(64) }).errors, {},
    "bare 64-hex hash accepted like the server");
  assert.deepEqual(validateTermsEffective({}).values,
    { content: null, acceptPreviousUntil: null });
  assert.equal(validateTermsEffective({ acceptPreviousUntil: "junk" })
    .errors.acceptPreviousUntil, "tadmin.stampInvalid");
});

test("api client: exact routes, optional fields omitted, bad shapes refused", async () => {
  const calls = [];
  const answers = {
    "GET /api/v1/identity/terms/versions": VERSIONS,
    "POST /api/v1/identity/terms/versions":
      { version: "v2", status: "draft", contentHash: HASH },
    "POST /api/v1/identity/terms/versions/v2/effective":
      { version: { version: "v2", status: "effective" },
        current: { version: "v2" }, acceptedVersions: ["v2"] },
  };
  const api = createApiClient({ cookieReader: () => "__Host-csrf=csrf-9",
    fetchImpl: async (url, opts) => { calls.push({ url, opts });
      return { ok: true, status: 200, json: async () => ({
        requestId: "r", data: answers[`${opts.method} ${url}`] }) }; } });
  assert.equal((await api.termsVersions()).versions.length, 3);
  assert.equal((await api.termsRegisterVersion({ version: "v2",
    contentRef: "doc:x", contentHash: HASH })).status, "draft");
  assert.equal((await api.termsMakeEffective("v2", {})).version.status,
    "effective");
  assert.deepEqual(calls.map((c) => `${c.opts.method} ${c.url}`),
    Object.keys(answers), "exact server routes, counted");
  assert.deepEqual(JSON.parse(calls[1].opts.body),
    { version: "v2", contentRef: "doc:x", contentHash: HASH },
    "no null content/effectiveFrom invented");
  assert.deepEqual(JSON.parse(calls[2].opts.body), {});
  for (const call of calls.slice(1)) {
    assert.equal(call.opts.headers["x-csrf-token"], "csrf-9");
  }
  const bad = createApiClient({ cookieReader: () => "",
    fetchImpl: async () => ({ ok: true, status: 200,
      json: async () => ({ data: { nope: true }, requestId: "r" }) }) });
  for (const run of [
    () => bad.termsVersions(),
    () => bad.termsRegisterVersion({ version: "v2", contentRef: "d",
      contentHash: HASH }),
    () => bad.termsMakeEffective("v2", {}),
  ]) {
    const err = await run().catch((e) => e);
    assert.equal(err.kind, "bad_response", "malformed success is not success");
  }
});

test("main wiring: gate before fetch/submit, retry + dispatch, content not kept", () => {
  const main = read("../src/main.js");
  assert.match(main, /canViewTermsAdmin\(permissions\)/);
  assert.ok(main.includes("api.termsVersions()"));
  assert.ok(main.includes("canManageTermsAdmin(termsAdminState?.permissions)"),
    "submit gate re-checked");
  assert.ok(main.includes("validateTermsRegister(raw)"));
  assert.ok(main.includes("validateTermsEffective(raw)"));
  assert.ok(main.includes('el.dataset.action === "retry-terms-admin"'));
  assert.equal((main.match(/routeName === "terms-admin"/g) ?? []).length, 2,
    "hashchange + initial dispatch");
  assert.ok(!/values: \{[^}]*content:/.test(main.split("terms-admin-register")[1] ?? ""),
    "content never kept in re-render values");
  const build = read("../build.mjs");
  assert.ok(build.includes('"#/ops/terms"'), "build renders the route");
});

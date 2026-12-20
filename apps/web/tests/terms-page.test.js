/** Wave 23 Dev4: terms page (#/terms) against the server's real
 * terms-registry contract: GET /identity/terms (public current
 * version, placeholder explicit), GET /identity/terms/me (own
 * acceptance), POST /identity/terms/accept. No legal text is
 * invented while placeholder is true; the accept form appears only
 * when the server says the current version is not yet accepted;
 * fetch failures claim nothing. Placeholder truth is also pinned to
 * the server registry and proven over real HTTP in
 * real-api-e2e.test.js. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { DICT, LOCALES, t } from "../src/i18n.js";
import { escapeHtml, parseRoute, renderApp } from "../src/app.js";
import { TERMS_VERSION } from "../src/register.js";
import { createDefaultTermsRegistry } from "../../api/src/server/terms-registry.js";

const ANON = { status: "anonymous", me: null, profile: null, profileError: null, error: null };
const AUTHED = {
  status: "authenticated",
  me: { accountId: "acct-1", tenantId: null, authMethod: "cookie" },
  profile: { accountId: "acct-1", handle: "midul_h", displayName: "Midul",
    email: "midul@example.com", emailVerified: true, status: "active",
    verificationLevel: "none" },
  profileError: null, emailVerified: true, error: null,
};
const CURRENT = { version: TERMS_VERSION, placeholder: true,
  contentRef: null, acceptedVersions: [TERMS_VERSION] };
const ME_ACCEPTED = { currentVersion: TERMS_VERSION, placeholder: true,
  contentRef: null, acceptedVersions: [TERMS_VERSION],
  acceptedVersion: TERMS_VERSION, hasAcceptedCurrent: true };
const render = (locale, auth, termsState) =>
  renderApp({ hash: "#/terms", locale, auth, termsState });

test("route + i18n parity: #/terms, one toggle, footer/register links, BN/EN keys", () => {
  assert.equal(parseRoute("#/terms").name, "terms");
  const keys = Object.keys(DICT.bn).filter((k) => k.startsWith("terms.") || k === "nav.terms");
  assert.equal(keys.length, 25, `counted ${keys.length} terms keys`);
  for (const key of keys) {
    assert.ok(DICT.bn[key]?.length > 0, `bn ${key}`);
    assert.ok(DICT.en[key]?.length > 0, `en ${key}`);
  }
  for (const locale of LOCALES) {
    const html = render(locale, ANON, { status: "ready", current: CURRENT });
    assert.ok(html.includes(t(locale, "terms.title")), locale);
    assert.equal((html.match(/data-action="lang"/g) ?? []).length, 1, "exactly one toggle");
    assert.ok(html.includes('href="#/terms"'), "footer link");
    const register = renderApp({ hash: "#/register", locale, auth: ANON });
    assert.ok(register.includes('href="#/terms"'), "consent box links the terms state");
    assert.ok(register.includes(escapeHtml(t(locale, "terms.readLink"))));
  }
});

test("placeholder truth pinned to the server registry (version + no contentRef)", () => {
  const current = createDefaultTermsRegistry().currentVersion();
  assert.equal(current.version, TERMS_VERSION,
    "web version and server registry agree; bump both together");
  assert.equal(current.placeholder, true,
    "server still seeds a placeholder — page must say so");
  assert.equal(current.contentRef, null, "no approved legal text attached yet");
  for (const locale of LOCALES) {
    const html = render(locale, ANON, { status: "ready", current: CURRENT });
    assert.ok(html.includes(`<code>${TERMS_VERSION}</code>`), "server version shown");
    assert.ok(html.includes(t(locale, "terms.placeholderBadge")));
    assert.ok(html.includes(escapeHtml(t(locale, "terms.placeholderNote"))));
    assert.ok(html.includes(escapeHtml(t(locale, "terms.noLegalText"))),
      "page states it is not the legal document");
    assert.ok(html.includes(escapeHtml(t(locale, "terms.howBody"))));
    assert.ok(!html.includes('data-page-form="terms-accept"'),
      "signed out: no accept form");
  }
});

test("acceptance states: accepted / outstanding / none / errors / mismatch", () => {
  for (const locale of LOCALES) {
    const accepted = render(locale, AUTHED,
      { status: "ready", current: CURRENT, me: ME_ACCEPTED });
    assert.ok(accepted.includes(escapeHtml(t(locale, "terms.acceptedCurrent"))));
    assert.ok(accepted.includes(escapeHtml(t(locale, "terms.acceptedVersion"))));
    assert.ok(!accepted.includes('data-page-form="terms-accept"'),
      "already accepted: no redundant accept form");

    const outstanding = render(locale, AUTHED, { status: "ready", current: CURRENT,
      me: { ...ME_ACCEPTED, acceptedVersion: "v0-<script>", hasAcceptedCurrent: false } });
    assert.ok(outstanding.includes("v0-&lt;script&gt;"), "server version escaped");
    assert.ok(!outstanding.includes("<script>"), "no injected markup");
    assert.ok(outstanding.includes(escapeHtml(t(locale, "terms.differsCurrent"))));
    assert.ok(outstanding.includes('data-page-form="terms-accept"'),
      "outstanding acceptance offers the real accept action");

    const none = render(locale, AUTHED, { status: "ready", current: CURRENT,
      me: { ...ME_ACCEPTED, acceptedVersion: null, hasAcceptedCurrent: false } });
    assert.ok(none.includes(escapeHtml(t(locale, "terms.notAccepted"))));
    assert.ok(none.includes('data-page-form="terms-accept"'));

    const meFailed = render(locale, AUTHED, { status: "ready", current: CURRENT,
      meError: { message: "terms <b>down</b>", code: "MODULE_DISABLED" } });
    assert.ok(meFailed.includes("terms &lt;b&gt;down&lt;/b&gt;"), "error escaped");
    assert.ok(meFailed.includes("MODULE_DISABLED"));
    assert.ok(meFailed.includes(escapeHtml(t(locale, "terms.authedUnknown"))),
      "unknown status claimed as nothing");
    assert.ok(!meFailed.includes('data-page-form="terms-accept"'),
      "unknown status: no accept form");
    assert.ok(meFailed.includes('data-action="retry-terms"'));

    const currentFailed = render(locale, ANON,
      { status: "ready", currentError: { message: "down", code: "INTERNAL" } });
    assert.ok(currentFailed.includes(escapeHtml(t(locale, "terms.currentError"))),
      "client version labelled not server-confirmed");
    assert.ok(!currentFailed.includes(t(locale, "terms.placeholderBadge")),
      "placeholder not claimed without a server answer");

    const mismatch = render(locale, ANON, { status: "ready",
      current: { ...CURRENT, version: "v2" } });
    assert.ok(mismatch.includes("<code>v2</code>"), "server version wins");
    assert.ok(mismatch.includes(escapeHtml(t(locale, "terms.clientMismatch"))),
      "client/server version mismatch warned, not hidden");

    const checking = render(locale, { status: "checking", me: null, profile: null }, null);
    assert.ok(checking.includes(t(locale, "page.checking")),
      "no answers yet claims no version/status");
  }
});

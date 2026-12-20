import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DICT, LOCALES, t } from "../src/i18n.js";
import { escapeHtml as escapeHtmlText, parseRoute, renderApp } from "../src/app.js";
import { ApiError, createApiClient } from "../src/api.js";
import {
  DELIVERY_STATES, createSubmitGuard, deliveryKey, mapRegisterError,
  registerTermsUsable, validateRegistration,
} from "../src/register.js";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const ANON = { status: "anonymous", me: null, profile: null, profileError: null, error: null };
const NOW = new Date("2026-12-20T00:00:00Z");
const GOOD = {
  displayName: "Midul", handle: "midul_h", email: "Midul@Example.com",
  dateOfBirth: "2000-01-15", password: "correct horse 9", termsAccepted: "on", locale: "bn",
};

test("i18n: registration/verify keys exist in both locales, equal counts", () => {
  assert.equal(Object.keys(DICT.bn).length, Object.keys(DICT.en).length);
  for (const key of ["field.terms", "err.terms", "pending.title", "pending.queued", "pending.accepted",
    "notice.recoveryAccepted",
    "pending.notConfigured", "pending.failed", "verify.title", "verify.success", "verify.failed"])
    for (const locale of LOCALES) assert.ok(t(locale, key).trim().length > 0, `${locale}:${key}`);
});

test("validation: consent binds to the server-reported version, never a literal", () => {
  const good = validateRegistration(GOOD, NOW, "v9-server");
  assert.deepEqual(good.errors, {});
  assert.equal(good.values.termsAccepted, true);
  assert.equal(good.values.termsVersion, "v9-server",
    "exactly the version the server reported is sent");
  // No server version (endpoint failed / not loaded): honest error and
  // a null payload version — no assumed fallback can be sent.
  for (const missing of [undefined, null, "", "  ", 42]) {
    const unknown = validateRegistration(GOOD, NOW, missing);
    assert.equal(unknown.errors.termsVersion, "err.termsVersionUnknown", String(missing));
    assert.equal(unknown.values.termsVersion, null);
  }
  const src = read("../src/register.js") + read("../src/main.js")
    + read("../src/terms-page.js");
  assert.doesNotMatch(src, /TERMS_VERSION\s*=|termsVersion:\s*"/,
    "no client terms-version literal anywhere in the consent path");
  assert.equal(good.values.email, "midul@example.com", "email normalized trim+lowercase");

  const noTerms = validateRegistration({ ...GOOD, termsAccepted: undefined }, NOW, "v9-server");
  assert.equal(noTerms.errors.termsAccepted, "err.terms");
  assert.equal(noTerms.values.termsAccepted, false);

  assert.equal(validateRegistration({ ...GOOD, displayName: " " }, NOW, "v9-server").errors.displayName, "err.displayName");
  assert.equal(validateRegistration({ ...GOOD, email: "nope" }, NOW, "v9-server").errors.email, "err.email");
  assert.equal(validateRegistration({ ...GOOD, password: "short" }, NOW, "v9-server").errors.password, "err.password");
  assert.equal(validateRegistration({ ...GOOD, password: "password123" }, NOW, "v9-server").errors.password, "err.passwordWeak");
  assert.equal(validateRegistration({ ...GOOD, password: "midul-strong-99" }, NOW, "v9-server").errors.password,
    "err.passwordContains", "password containing email local part rejected");
  assert.equal(validateRegistration({ ...GOOD, password: "xx-midul_h-99" }, NOW, "v9-server").errors.password,
    "err.passwordContains", "password containing handle rejected");
});

const READY_TERMS = { status: "ready", version: "v9-server", placeholder: true,
  acceptedVersions: ["v9-server"], error: null };

test("register screen: both locales, server version beside consent, one toggle", () => {
  for (const locale of LOCALES) {
    const html = renderApp({ hash: "#/register", locale, auth: ANON,
      registerTermsState: READY_TERMS });
    assert.ok(html.includes('data-auth-form="register"'));
    for (const name of ["displayName", "handle", "email", "dateOfBirth", "password", "termsAccepted"])
      assert.ok(html.includes(`name="${name}"`), name);
    assert.match(html, /name="termsAccepted" type="checkbox"/);
    assert.ok(html.includes(t(locale, "field.terms")));
    assert.ok(html.includes("(v9-server)"), "server version shown beside consent");
    assert.ok(html.includes(t(locale, "terms.placeholderBadge")),
      "placeholder state stated beside consent");
    assert.doesNotMatch(html, /name="termsAccepted"[^>]*disabled/,
      "consent enabled once the server version is known");
    assert.equal((html.match(/data-action="lang"/g) ?? []).length, 1, "exactly one বাংলা|EN toggle");
  }
  const busy = renderApp({ hash: "#/register", locale: "bn", auth: ANON,
    registerTermsState: READY_TERMS,
    form: { values: {}, fieldErrors: {}, error: null, noticeKey: null, submitting: true } });
  assert.match(busy, /disabled aria-busy="true"/, "double submit blocked while in flight");
  const noTerms = renderApp({ hash: "#/register", locale: "en", auth: ANON,
    registerTermsState: READY_TERMS,
    form: { values: { email: "a@b.example" }, fieldErrors: { termsAccepted: "err.terms" }, error: null, submitting: false } });
  assert.ok(noTerms.includes(t("en", "err.terms")));
  assert.match(noTerms, /name="termsAccepted"[^>]*aria-invalid="true"/);
});

test("register consent states: checking/error/mismatch block consent honestly", () => {
  for (const locale of LOCALES) {
    const checking = renderApp({ hash: "#/register", locale, auth: ANON,
      registerTermsState: { status: "checking", version: null } });
    assert.ok(checking.includes(t(locale, "terms.loadingVersion")), locale);
    assert.match(checking, /name="termsAccepted"[^>]*disabled/,
      "no consent before the server version is known");
    assert.doesNotMatch(checking, /\(v\d/, "no version claimed while checking");

    const failed = renderApp({ hash: "#/register", locale, auth: ANON,
      registerTermsState: { status: "error", version: null,
        error: { message: "terms <b>down</b>", code: "MODULE_DISABLED" } } });
    assert.ok(failed.includes(t(locale, "terms.versionLoadFailed")), locale);
    assert.ok(failed.includes("terms &lt;b&gt;down&lt;/b&gt;"),
      "server error verbatim and escaped");
    assert.ok(failed.includes("MODULE_DISABLED"));
    assert.ok(failed.includes('data-action="retry-register-terms"'), "retry offered");
    assert.match(failed, /name="termsAccepted"[^>]*disabled/);
    assert.match(failed, /type="submit"[^>]*disabled/, "submit blocked on failure");

    // Server current version outside its own accepted list: warning
    // kept, consent blocked — never papered over.
    const mismatch = renderApp({ hash: "#/register", locale, auth: ANON,
      registerTermsState: { status: "ready", version: "v10-server",
        placeholder: false, acceptedVersions: ["v9-server"] } });
    assert.ok(mismatch.includes("(v10-server)"));
    assert.ok(mismatch.includes(escapeHtmlText(t(locale, "terms.clientMismatch"))));
    assert.match(mismatch, /name="termsAccepted"[^>]*disabled/);
    assert.equal(registerTermsUsable({ status: "ready", version: "v10-server",
      acceptedVersions: ["v9-server"] }), false);
    assert.equal(registerTermsUsable(READY_TERMS), true);
    // A newer effective version that IS accepted works with no app change.
    assert.equal(registerTermsUsable({ status: "ready", version: "v2",
      acceptedVersions: ["v2"] }), true);
  }
  // main.js re-reads at submit and never carries consent across versions.
  const main = read("../src/main.js");
  assert.match(main, /current\.version !== consentedVersion/);
  assert.match(main, /terms\.versionChanged/);
  assert.match(main, /loadRegisterTerms/);
});

test("double-submit guard: second acquire fails until release", () => {
  const guard = createSubmitGuard();
  assert.equal(guard.acquire(), true);
  assert.equal(guard.acquire(), false, "second submit in flight is refused");
  guard.release();
  assert.equal(guard.acquire(), true);
  const main = read("../src/main.js");
  assert.match(main, /submitGuard\.acquire\(\)/);
  assert.match(main, /form\?\.submitting\) return/, "submit handler also guards");
});

test("pending screen: honest delivery states, no fake sent claim, resend present", () => {
  for (const locale of LOCALES) {
    const queued = renderApp({ hash: "#/verify-pending", locale, auth: ANON,
      form: { values: {}, fieldErrors: {}, error: null, submitting: false,
        pending: { email: "a@b.example", delivery: "queued" } } });
    assert.ok(queued.includes(t(locale, "pending.queued")));
    assert.ok(queued.includes('data-auth-form="resend"'), "resend path present");

    for (const delivery of ["not_configured", "failed", null, "something-else"]) {
      const html = renderApp({ hash: "#/verify-pending", locale, auth: ANON,
        form: { values: {}, fieldErrors: {}, error: null, submitting: false,
          pending: { email: "a@b.example", delivery } } });
      assert.ok(html.includes(t(locale, deliveryKey(delivery))), String(delivery));
      assert.doesNotMatch(html, /পাঠানো হয়েছে।|was queued for sending|(?<!no )verification email was sent/i,
        `${locale} ${delivery} must not claim mail was sent`);
      assert.ok(html.includes('data-auth-form="resend"'));
    }
    // Direct visit with no server state: honest empty, no invented state.
    const bare = renderApp({ hash: "#/verify-pending", locale, auth: ANON });
    assert.ok(bare.includes(t(locale, "pending.noState")));
    assert.doesNotMatch(bare, /a@b\.example/);
  }
  assert.equal(parseRoute("#/verify-pending").name, "verify-pending");
  assert.equal(parseRoute("#/verify?token=abc").name, "verify");
  assert.equal(parseRoute("#/verify?token=abc").query.token, "abc");
});

test("accepted delivery: enumeration-safe honest message in both locales, no fake sent/not-configured claim", () => {
  assert.ok(DELIVERY_STATES.includes("accepted"), "accepted is a known delivery state");
  assert.equal(deliveryKey("accepted"), "pending.accepted");
  // Wording itself: conditional future only — never "was sent/queued",
  // never "mail not configured".
  assert.match(t("bn", "notice.recoveryAccepted"), /অ্যাকাউন্ট থাকলে ইমেইল পাঠানো হবে/);
  assert.match(t("en", "notice.recoveryAccepted"), /If an account exists for this email, an email will be sent/);
  for (const key of ["notice.recoveryAccepted", "pending.accepted"]) {
    assert.doesNotMatch(t("bn", key), /পাঠানো হয়েছে|সারিতে রাখা হয়েছে|মেইল ব্যবস্থা এখনো চালু নয়/, `bn ${key}`);
    assert.doesNotMatch(t("en", key), /was sent|was queued|not configured/i, `en ${key}`);
  }
  for (const locale of LOCALES) {
    // Resend -> pending screen shows pending.accepted as a notice, not an error.
    const pending = renderApp({ hash: "#/verify-pending", locale, auth: ANON,
      form: { values: {}, fieldErrors: {}, error: null, submitting: false,
        pending: { email: "a@b.example", delivery: "accepted" } } });
    assert.ok(pending.includes(t(locale, "pending.accepted")), locale);
    assert.ok(pending.includes('class="alert alert-notice"'), `${locale} accepted is not shown as an error`);
    assert.doesNotMatch(pending, /পাঠানো হয়েছে।|was queued for sending|(?<!no )verification email was sent/i,
      `${locale} accepted must not claim mail was sent`);
    assert.doesNotMatch(pending, /মেইল ব্যবস্থা এখনো চালু নয়|Mail is not configured/i,
      `${locale} accepted must not claim mail is not configured`);
    assert.ok(pending.includes('data-auth-form="resend"'), "resend path present");
    // Recovery -> notice.recoveryAccepted renders on the recovery screen.
    const recovery = renderApp({ hash: "#/recovery", locale, auth: ANON,
      form: { values: {}, fieldErrors: {}, error: null, submitting: false,
        noticeKey: "notice.recoveryAccepted" } });
    assert.ok(recovery.includes(t(locale, "notice.recoveryAccepted")), locale);
  }
  // main.js maps the server's "accepted" to that notice, not the
  // not-configured fallback.
  const main = read("../src/main.js");
  assert.match(main, /delivery === "accepted"\) return `notice\.\$\{kind\}Accepted`/,
    "deliveryNotice has an explicit accepted branch");
});

test("verify landing: checking/success/failed/no-token all honest, token never rendered", () => {
  for (const locale of LOCALES) {
    const checking = renderApp({ hash: "#/verify?token=secret-tok", locale, auth: ANON,
      verifyState: { status: "checking", error: null } });
    assert.ok(checking.includes(t(locale, "verify.checking")));
    assert.doesNotMatch(checking, /secret-tok/);

    const ok = renderApp({ hash: "#/verify?token=secret-tok", locale, auth: ANON,
      verifyState: { status: "success", error: null } });
    assert.ok(ok.includes(t(locale, "verify.success")));
    assert.doesNotMatch(ok, /secret-tok/);

    const failed = renderApp({ hash: "#/verify?token=secret-tok", locale, auth: ANON,
      verifyState: { status: "failed", error: { message: "x", code: "VERIFICATION_INVALID" } } });
    assert.ok(failed.includes(t(locale, "verify.failed")));
    assert.ok(failed.includes("VERIFICATION_INVALID"));
    assert.ok(failed.includes('href="#/verify-pending"'), "resend path offered");
    assert.doesNotMatch(failed, new RegExp(t(locale, "verify.success").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));

    const noToken = renderApp({ hash: "#/verify", locale, auth: ANON,
      verifyState: { status: "no-token", error: null } });
    assert.ok(noToken.includes(t(locale, "verify.noToken")));
  }
});

test("error-code mapping: handle/rate-limit/field codes land on the right field", () => {
  const http = (code, status = 400, details = undefined) =>
    new ApiError({ kind: "http", status, code, details });
  assert.deepEqual(mapRegisterError(http("HANDLE_TAKEN", 409)), { field: "handle", messageKey: "err.handleTaken" });
  assert.deepEqual(mapRegisterError(http("HANDLE_RESERVED", 409)), { field: "handle", messageKey: "err.handleReserved" });
  assert.deepEqual(mapRegisterError(http("RATE_LIMITED", 429)), { field: null, messageKey: "err.rateLimited" });
  assert.deepEqual(mapRegisterError(http("VALIDATION_ERROR", 400, { field: "termsAccepted" })),
    { field: "termsAccepted", messageKey: "err.terms" });
  assert.deepEqual(mapRegisterError(http("VALIDATION_ERROR", 400, { field: "email" })),
    { field: "email", messageKey: "err.email" });
  assert.deepEqual(mapRegisterError(http("AUTH_NOT_CONFIGURED", 501)), { field: null, messageKey: null },
    "unknown code: server message shown verbatim, nothing invented");
  assert.deepEqual(mapRegisterError(new ApiError({ kind: "network" })), { field: null, messageKey: null });
  // Both locales have every mapped message.
  for (const key of ["err.handleTaken", "err.handleReserved", "err.rateLimited", "err.terms"])
    for (const locale of LOCALES) assert.ok(t(locale, key).length > 0);
});

test("API wiring: register/verify/resend hit the design contract paths via fetch", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, method: init.method, body: JSON.parse(init.body) });
    return { ok: true, status: 202, json: async () => ({ data: { accepted: true, emailVerified: false, verificationDelivery: "not_configured" }, requestId: "r1" }) };
  };
  const api = createApiClient({ fetchImpl, cookieReader: () => "" });
  const { values } = validateRegistration(GOOD, NOW, "v9-server");
  const data = await api.register(values);
  assert.equal(data.verificationDelivery, "not_configured");
  await api.verifyEmail({ token: "tok-1" });
  await api.resendVerification({ email: "a@b.example" });
  assert.deepEqual(calls.map((c) => `${c.method} ${c.url}`), [
    "POST /api/v1/identity/accounts",
    "POST /api/v1/auth/verify-email",
    "POST /api/v1/auth/verify-email/resend",
  ]);
  assert.equal(calls[0].body.termsAccepted, true);
  assert.equal(calls[0].body.termsVersion, "v9-server");
  assert.deepEqual(calls[1].body, { token: "tok-1" });
  assert.deepEqual(calls[2].body, { email: "a@b.example" });
});

test("unreachable API: honest network error, no success state invented", async () => {
  const api = createApiClient({
    fetchImpl: async () => { throw new TypeError("fetch failed"); },
    cookieReader: () => "",
  });
  const err = await api.register(validateRegistration(GOOD, NOW, "v9-server").values).catch((e) => e);
  assert.equal(err.kind, "network");
  const main = read("../src/main.js");
  assert.match(main, /#\/verify-pending/, "pending screen only after server acceptance");
  assert.doesNotMatch(main, /pending: \{[^}]*delivery: "queued"/, "delivery never hardcoded as queued");
});

test("user text escaped on register/pending screens; mobile touch targets", () => {
  const html = renderApp({ hash: "#/register", locale: "bn", auth: ANON,
    form: { values: { displayName: '<img src=x onerror="1">', email: "a@b.example" },
      fieldErrors: {}, error: null, submitting: false } });
  assert.doesNotMatch(html, /<img src=x/);
  assert.ok(html.includes("&lt;img"));
  const css = read("../src/styles.css");
  assert.match(css, /\.check-field \{[^}]*min-height: 52px/, "terms label is a full touch target");
  assert.match(css, /\.check-field input\[type="checkbox"\] \{[^}]*width: 24px/);
  assert.match(css, /\.field input \{[^}]*min-height: 52px/);
});

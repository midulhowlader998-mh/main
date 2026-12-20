import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { LOCALES, t } from "../src/i18n.js";
import { renderApp } from "../src/app.js";
import { ApiError, createApiClient, errorText, loginErrorKey, validateLogin, validateMfaChallenge } from "../src/api.js";
import { createSubmitGuard } from "../src/register.js";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const ANON = { status: "anonymous", me: null, profile: null, profileError: null, emailVerified: null, error: null };
const profile = (emailVerified) => ({
  accountId: "acct-1", handle: "midul_h", displayName: "Midul", bio: "", locale: "bn",
  avatarUrl: null, verificationLevel: "none", email: "midul@example.com",
  emailVerified, status: emailVerified ? "active" : "pending_verification",
});
const authed = (over = {}) => ({
  status: "authenticated",
  me: { accountId: "acct-1", tenantId: null, authMethod: "cookie" },
  profile: profile(true), profileError: null, emailVerified: true, error: null, ...over,
});

test("remember-me checkbox renders in both locales, checked state kept", () => {
  for (const locale of LOCALES) {
    const html = renderApp({ hash: "#/login", locale, auth: ANON });
    assert.match(html, /name="rememberMe" type="checkbox" value="on"/, locale);
    assert.ok(html.includes(t(locale, "field.rememberMe")), locale);
    assert.match(html, /class="check-field" for="field-rememberMe"/, locale);
    assert.doesNotMatch(html, /name="rememberMe"[^>]*checked/, `${locale} unchecked by default`);
    const kept = renderApp({ hash: "#/login", locale, auth: ANON,
      form: { values: { email: "a@b.example", rememberMe: "on" }, fieldErrors: {}, error: null, submitting: false } });
    assert.match(kept, /name="rememberMe"[^>]*checked/, `${locale} choice survives an error re-render`);
    // Design 2.7 fields stay: email inputmode/autocomplete, current-password.
    assert.match(html, /name="email" type="email"[^>]*autocomplete="email"[^>]*inputmode="email"/, locale);
    assert.match(html, /name="password" type="password"[^>]*autocomplete="current-password"/, locale);
    assert.ok(html.includes('href="#/recovery"') && html.includes('href="#/register"'), locale);
  }
});

test("rememberMe reaches the API body as a real boolean, strictly", async () => {
  const bodies = [];
  const api = createApiClient({
    fetchImpl: async (url, opts) => {
      bodies.push(JSON.parse(opts.body));
      return { ok: true, status: 200, json: async () => ({ data: { accountId: "a1", emailVerified: true, expiresAt: "x" }, requestId: "r" }) };
    },
    cookieReader: () => "",
  });
  await api.login({ email: "a@b.example", password: "pw", rememberMe: true });
  await api.login({ email: "a@b.example", password: "pw", rememberMe: false });
  await api.login({ email: "a@b.example", password: "pw", rememberMe: "on" });
  await api.login({ email: "a@b.example", password: "pw" });
  assert.deepEqual(bodies.map((b) => b.rememberMe), [true, false, false, false],
    "only literal true is remembered at the API boundary");
  for (const b of bodies) assert.equal(typeof b.rememberMe, "boolean");

  // validateLogin converts the checkbox value and nothing else.
  assert.equal(validateLogin({ email: "a@b.example", password: "pw", rememberMe: "on" }).values.rememberMe, true);
  assert.equal(validateLogin({ email: "a@b.example", password: "pw", rememberMe: true }).values.rememberMe, true);
  for (const v of [undefined, false, "true", "yes", 1, "off"])
    assert.equal(validateLogin({ email: "a@b.example", password: "pw", rememberMe: v }).values.rememberMe, false, String(v));
});

test("validateLogin: 128 ceiling, empty/malformed field errors, no strength rule", () => {
  assert.deepEqual(validateLogin({ email: "a@b.example", password: "x".repeat(128) }).errors, {},
    "128 characters is allowed");
  assert.equal(validateLogin({ email: "a@b.example", password: "x".repeat(129) }).errors.password,
    "err.passwordTooLong", "129 characters is a field error before any request");
  assert.equal(validateLogin({ email: "a@b.example", password: "" }).errors.password, "err.passwordRequired");
  assert.equal(validateLogin({ email: "a@b.example" }).errors.password, "err.passwordRequired");
  assert.equal(validateLogin({ email: "not-an-email", password: "pw" }).errors.email, "err.email");
  assert.equal(validateLogin({ email: " a@b.example ", password: "pw" }).values.email, "a@b.example",
    "pasted spaces trimmed, email normalized");
  // Strength rules belong to register/reset, never to login.
  assert.deepEqual(validateLogin({ email: "a@b.example", password: "x" }).errors, {});
  assert.deepEqual(validateLogin({ email: "a@b.example", password: "password123" }).errors, {});
  for (const key of ["err.passwordRequired", "err.passwordTooLong"])
    for (const locale of LOCALES) assert.ok(t(locale, key).trim().length > 0, `${locale}:${key}`);
});

test("emailVerified false: honest pending notice with resend path; true: no notice", () => {
  for (const locale of LOCALES) {
    // Profile says unverified (also the reload path).
    const fromProfile = renderApp({ hash: "#/dashboard", locale,
      auth: authed({ profile: profile(false), emailVerified: false }) });
    assert.ok(fromProfile.includes("data-email-unverified"), locale);
    assert.ok(fromProfile.includes(t(locale, "notice.emailUnverified")), locale);
    assert.ok(fromProfile.includes('href="#/verify-pending"'), `${locale} resend path present`);
    assert.ok(fromProfile.includes(t(locale, "dash.verifiedNo")), locale);
    // Login answer says unverified but the profile failed to load.
    const fromLogin = renderApp({ hash: "#/dashboard", locale,
      auth: authed({ profile: null, emailVerified: false,
        profileError: { message: "x", code: "NOT_FOUND" } }) });
    assert.ok(fromLogin.includes("data-email-unverified"), `${locale} login-answer notice`);
    assert.ok(fromLogin.includes('href="#/verify-pending"'), locale);
    // Verified: no banner, no resend link, never a pending claim.
    const verified = renderApp({ hash: "#/dashboard", locale, auth: authed() });
    assert.doesNotMatch(verified, /data-email-unverified/, locale);
    assert.doesNotMatch(verified, /href="#\/verify-pending"/, locale);
    assert.ok(!verified.includes(t(locale, "notice.emailUnverified")), locale);
    // A fresh profile wins over a stale login answer.
    const stale = renderApp({ hash: "#/dashboard", locale,
      auth: authed({ profile: profile(true), emailVerified: false }) });
    assert.doesNotMatch(stale, /data-email-unverified/, `${locale} profile true beats stale false`);
    // Unknown claims nothing either way.
    const unknown = renderApp({ hash: "#/dashboard", locale,
      auth: authed({ profile: null, emailVerified: null,
        profileError: { message: "x", code: "NOT_FOUND" } }) });
    assert.doesNotMatch(unknown, /data-email-unverified/, `${locale} unknown is not shown as unverified`);
  }
  // The notice itself must say verification is NOT complete.
  assert.match(t("bn", "notice.emailUnverified"), /এখনো যাচাই হয়নি/);
  assert.match(t("en", "notice.emailUnverified"), /not verified yet/);
  // main.js records only a literal boolean from the login answer.
  const main = read("../src/main.js");
  assert.match(main, /typeof data\?\.emailVerified === "boolean" \? data\.emailVerified : null/);
  assert.match(main, /verify-pending"[\s\S]*?auth\.profile\?\.email/,
    "resend screen pre-fills the account email from the profile");
});

test("login error codes: honest bn/en wording, no existence leak, unknown = server text", () => {
  const http = (code, status = 401, en = "server en", bn = "সার্ভার বাংলা") =>
    new ApiError({ kind: "http", status, code, messageEn: en, messageBn: bn });
  const cases = [
    ["AUTH_INVALID", 401, "err.authInvalid"],
    ["LOGIN_LOCKED", 423, "err.loginLocked"],
    ["ACCOUNT_CLOSED", 403, "err.accountClosed"],
    ["RATE_LIMITED", 429, "err.rateLimited"],
  ];
  for (const [code, status, key] of cases) {
    assert.equal(loginErrorKey(http(code, status)), key, code);
    for (const locale of LOCALES)
      assert.equal(errorText(locale, http(code, status)), t(locale, key), `${code} ${locale}`);
  }
  // A general 429 with some other code is still rate limiting.
  assert.equal(loginErrorKey(http("TOO_MANY_REQUESTS", 429)), "err.rateLimited");
  assert.equal(errorText("bn", http("WHATEVER", 429)), t("bn", "err.rateLimited"));
  // Unknown code: the server's own localized message, verbatim.
  assert.equal(loginErrorKey(http("AUTH_NOT_CONFIGURED", 501)), null);
  assert.equal(errorText("bn", http("AUTH_NOT_CONFIGURED", 501)), "সার্ভার বাংলা");
  assert.equal(errorText("en", http("AUTH_NOT_CONFIGURED", 501)), "server en");
  // No wording reveals whether an account exists.
  for (const key of ["err.authInvalid", "err.loginLocked"]) {
    assert.doesNotMatch(t("bn", key), /অ্যাকাউন্ট নেই|হিসাব নেই|পাওয়া যায়নি/, key);
    assert.doesNotMatch(t("en", key), /no account|not found|does not exist/i, key);
  }
  // Transport failures stay honest in both locales.
  assert.equal(errorText("bn", new ApiError({ kind: "network" })), t("bn", "err.network"));
  assert.equal(errorText("en", new ApiError({ kind: "timeout" })), t("en", "err.timeout"));
  assert.equal(loginErrorKey(new ApiError({ kind: "network" })), null);
});

test("locked message: repeated failures, retry later, known device may work — both locales, same meaning", () => {
  const bn = t("bn", "err.loginLocked");
  const en = t("en", "err.loginLocked");
  // Cause and temporary nature, honestly stated in both languages.
  assert.match(bn, /বারবার ব্যর্থ চেষ্টা/);
  assert.match(bn, /সাময়িকভাবে/);
  assert.match(en, /repeated failed attempts/i);
  assert.match(en, /temporarily/i);
  // Retry later.
  assert.match(bn, /কিছুক্ষণ পরে আবার চেষ্টা করুন/);
  assert.match(en, /try again later/i);
  // A device with a previous successful sign-in may let the user in —
  // a possibility, never a promise.
  assert.match(bn, /যে যন্ত্রে আগে সফলভাবে লগইন করেছেন/);
  assert.match(bn, /প্রবেশ হতে পারে/);
  assert.doesNotMatch(bn, /অবশ্যই|নিশ্চিতভাবে প্রবেশ/);
  assert.match(en, /device where you have signed in successfully before/i);
  assert.match(en, /may let you in/i);
  assert.doesNotMatch(en, /will let you in|guarantee/i);
  // Still no existence leak in either language.
  assert.doesNotMatch(bn, /অ্যাকাউন্ট নেই|হিসাব নেই|পাওয়া যায়নি|হিসাব আছে|অ্যাকাউন্ট আছে/);
  assert.doesNotMatch(en, /no account|not found|does not exist|account exists/i);
  // The locked code renders exactly this wording in both locales.
  const locked = new ApiError({ kind: "http", status: 423, code: "LOGIN_LOCKED",
    messageEn: "server en", messageBn: "সার্ভার বাংলা" });
  assert.equal(errorText("bn", locked), bn);
  assert.equal(errorText("en", locked), en);
});

test("trusted-device cookie: httpOnly, browser-sent, never read or stored by the web client", async () => {
  const calls = [];
  const api = createApiClient({
    fetchImpl: async (url, opts) => {
      calls.push({ url, opts });
      return { ok: true, status: 200,
        json: async () => ({ data: { accountId: "a1", emailVerified: true, expiresAt: "x" }, requestId: "r" }) };
    },
    // Even if a cookie string somehow exposed the device token, the
    // client must not pick it up: only the CSRF cookie is ever read.
    cookieReader: () => "__Host-device=secret-device-token; __Host-csrf=csrf-abc",
  });
  await api.login({ email: "a@b.example", password: "pw", rememberMe: false });
  assert.equal(calls.length, 1);
  // The browser sends the httpOnly cookie itself; credentials stay on.
  assert.equal(calls[0].opts.credentials, "include");
  // The token appears in no header and no body field the client built.
  assert.doesNotMatch(JSON.stringify(calls[0].opts.headers), /secret-device-token/);
  assert.doesNotMatch(calls[0].opts.body, /secret-device-token|__Host-device/);
  assert.deepEqual(Object.keys(JSON.parse(calls[0].opts.body)).sort(),
    ["deviceLabel", "email", "password", "rememberMe"]);

  const apiSrc = read("../src/api.js");
  // The contract comment states the truth plainly.
  assert.match(apiSrc, /trusted-device cookie \(__Host-device\) is likewise httpOnly/);
  assert.match(apiSrc, /browser itself\s*\n \* {4}sends it/);
  assert.match(apiSrc, /credentials: "include"/);
  // No code path reads the device cookie: it is named only in comments.
  for (const line of apiSrc.split("\n"))
    if (line.includes("__Host-device"))
      assert.match(line.trim(), /^(\*|\/\*)/, `device cookie named outside a comment: ${line}`);
  assert.doesNotMatch(apiSrc, /localStorage|sessionStorage/, "no token in web storage");
  // main.js persists only locale/theme preferences and the wallet id
  // (an identifier, not a secret; cleared on logout — the server has
  // no list-my-wallets API), never any token.
  const main = read("../src/main.js");
  for (const [, key] of main.matchAll(/store\.set\("([^"]+)"/g))
    assert.ok(["main.locale", "main.theme", "main.walletId"].includes(key), `unexpected persisted key: ${key}`);
  assert.doesNotMatch(main, /sessionStorage/);
  assert.doesNotMatch(main, /__Host-device|trusted/i);
});

test("password is never re-rendered or stored", () => {
  for (const locale of LOCALES)
    for (const submitting of [false, true]) {
      const html = renderApp({ hash: "#/login", locale, auth: ANON,
        form: { values: { email: "a@b.example", password: "supersecret1", rememberMe: "on" },
          fieldErrors: {}, error: { message: t(locale, "err.authInvalid"), code: "AUTH_INVALID" },
          noticeKey: null, submitting } });
      assert.doesNotMatch(html, /supersecret1/, `${locale} submitting=${submitting}`);
      assert.match(html, /name="password" type="password" value=""/, locale);
    }
  const main = read("../src/main.js");
  assert.match(main, /delete kept\.password/, "typed password dropped before any re-render");
  assert.doesNotMatch(main, /localStorage\.setItem\([^)]*(password|remember)/i);
  assert.doesNotMatch(read("../src/api.js"), /localStorage|sessionStorage/);
});

test("double submit blocked, waiting state explicit, failure re-enables the button", () => {
  const guard = createSubmitGuard();
  assert.equal(guard.acquire(), true);
  assert.equal(guard.acquire(), false, "second submit in flight is refused");
  guard.release();
  assert.equal(guard.acquire(), true, "guard frees after the request settles");

  const busy = renderApp({ hash: "#/login", locale: "bn", auth: ANON,
    form: { values: {}, fieldErrors: {}, error: null, noticeKey: null, submitting: true } });
  assert.match(busy, /<button type="submit"[^>]*disabled aria-busy="true"/);
  assert.ok(busy.includes(t("bn", "auth.login.submitting")));
  // After a network/timeout failure the form renders enabled again with
  // the honest transport message (main.js sets submitting:false in its
  // catch and releases the guard in finally — asserted on the source).
  const failed = renderApp({ hash: "#/login", locale: "en", auth: ANON,
    form: { values: { email: "a@b.example" }, fieldErrors: {},
      error: { message: t("en", "err.network"), code: null }, noticeKey: null, submitting: false } });
  assert.doesNotMatch(failed, /<button type="submit"[^>]*disabled/);
  assert.ok(failed.includes(t("en", "err.network")));
  const main = read("../src/main.js");
  assert.match(main, /if \(form\?\.submitting\) return/, "submit handler guards re-entry");
  assert.match(main, /submitGuard\.acquire\(\)/);
  assert.match(main, /catch \(err\) \{[\s\S]*?submitting: false/, "failure clears the waiting state");
  assert.match(main, /finally \{\s*submitGuard\.release\(\);/, "guard always released");
});

test("mobile login form: touch targets, readable text, keyboard scroll room (CSS only)", () => {
  const css = read("../src/styles.css");
  assert.match(css, /\.field input \{[^}]*min-height: 52px/, "inputs are touch-sized");
  assert.match(css, /\.auth-form \.field input \{ font-size: 16px; \}/, "16px text, no focus zoom");
  assert.match(css, /\.check-field \{[^}]*min-height: 52px/, "remember-me row is a full touch target");
  assert.match(css, /\.form-links a \{[^}]*min-height: 44px/, "forgot/register links are touch-sized");
  assert.match(css, /scroll-margin-bottom: 112px/, "focused field can scroll clear of nav/keyboard");
  assert.match(css, /\.auth-section \{ padding-bottom: calc\(88px \+ env\(safe-area-inset-bottom\)\)/,
    "room below the form on small screens");
  assert.doesNotMatch(css, /\.auth-(form|section) \{[^}]*height:\s*\d+vh/, "form is never fixed-height");
});

test("MFA challenge (SEC-35): second-step form, token never rendered, one factor only", async () => {
  const challenge = { challengeToken: "secret-challenge-token",
    challengeExpiresAt: "2026-12-20T16:00:00Z", methods: ["totp", "backup_code"] };
  for (const locale of LOCALES) {
    const html = renderApp({ hash: "#/login", locale, auth: ANON,
      form: { values: { email: "a@b.example" }, fieldErrors: {}, error: null,
        submitting: false, mfaChallenge: challenge } });
    assert.ok(html.includes(t(locale, "auth.mfa.title")), locale);
    assert.ok(html.includes('data-auth-form="login-mfa"'));
    assert.ok(!html.includes("secret-challenge-token"), "token never in HTML");
    assert.ok(!html.includes('name="password"'), "password not re-asked");
    assert.ok(html.includes('name="totpCode"') && html.includes('name="backupCode"'));
    assert.ok(html.includes('autocomplete="one-time-code"'));
    assert.ok(html.includes("2026-12-20T16:00:00Z"), "challenge expiry shown");
    assert.ok(html.includes('data-action="mfa-cancel"'));
    assert.equal((html.match(/data-action="lang"/g) ?? []).length, 1, "one toggle");
    // Only server-offered methods render.
    const totpOnly = renderApp({ hash: "#/login", locale, auth: ANON,
      form: { values: {}, fieldErrors: {}, error: null, submitting: false,
        mfaChallenge: { ...challenge, methods: ["totp"] } } });
    assert.ok(!totpOnly.includes('name="backupCode"'), "unoffered method not rendered");
    const noMethod = renderApp({ hash: "#/login", locale, auth: ANON,
      form: { values: {}, fieldErrors: {}, error: null, submitting: false,
        mfaChallenge: { ...challenge, methods: [] } } });
    assert.ok(noMethod.includes(t(locale, "auth.mfa.noMethod")),
      "no method offered is stated, not faked");
    assert.ok(!noMethod.includes('data-auth-form="login-mfa"'));
  }
  // Validator: exactly one factor, chosen by the picker.
  assert.deepEqual(validateMfaChallenge({ method: "totp", totpCode: " 123456 ", backupCode: "X" }).values,
    { totpCode: "123456" });
  assert.deepEqual(validateMfaChallenge({ method: "backup_code", totpCode: "123456", backupCode: " AAAA-BBBB " }).values,
    { backupCode: "AAAA-BBBB" });
  assert.ok(validateMfaChallenge({ method: "totp", totpCode: "12345" }).errors.totpCode);
  assert.ok(validateMfaChallenge({ method: "backup_code", backupCode: "" }).errors.backupCode);
  // API client paths/bodies for challenge completion + terms.
  const calls = [];
  const api = createApiClient({ cookieReader: () => "__Host-csrf=csrf-1",
    fetchImpl: async (url, opts) => { calls.push({ url, opts });
      return { ok: true, status: 200,
        json: async () => ({ data: url.endsWith("/identity/terms")
          ? { version: "v9-server", placeholder: true, contentRef: null,
              acceptedVersions: ["v9-server"] } : {}, requestId: "r" }) }; } });
  await api.loginMfa({ challengeToken: "tok", totpCode: "123456" });
  await api.termsCurrent();
  await api.termsMe();
  await api.termsAccept("v9-server");
  assert.deepEqual(calls.map((c) => `${c.opts.method} ${c.url}`), [
    "POST /api/v1/auth/login/mfa",
    "GET /api/v1/identity/terms",
    "GET /api/v1/identity/terms/me",
    "POST /api/v1/identity/terms/accept",
  ]);
  assert.deepEqual(JSON.parse(calls[0].opts.body),
    { challengeToken: "tok", totpCode: "123456" }, "exactly one factor sent");
  assert.deepEqual(JSON.parse(calls[3].opts.body), { termsVersion: "v9-server" });
  assert.equal(calls[3].opts.headers["x-csrf-token"], "csrf-1", "accept is a CSRF write");
  // Browser wiring: challenge kept in memory, cancel drops it, factor
  // failure is not reported as a wrong email/password.
  const main = read("../src/main.js");
  assert.ok(main.includes("data?.mfaRequired === true"), "challenge branch on real answer");
  assert.ok(main.includes('kind === "login-mfa"'));
  assert.ok(main.includes('"auth.mfa.invalid"'), "factor failure wording");
  assert.ok(!/localStorage\.setItem\([^)]*(challenge|totpCode|backupCode)/i.test(main),
    "challenge/codes never stored");
});

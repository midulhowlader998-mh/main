/** Steps 16-20 (passkey) Developer: web screens (design §7.5).
 * Security-settings passkey section (list/add/revoke, two-step
 * confirm, stale step-up path) + login "sign in with a passkey",
 * base64url conversion both ways, unsupported/cancelled honesty,
 * 503 not_configured honesty. Fake fetch + fake credentials only —
 * no real device/browser WebAuthn is proven here. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DICT, LOCALES, t } from "../src/i18n.js";
import { escapeHtml, renderApp } from "../src/app.js";
import { ApiError, createApiClient } from "../src/api.js";
import {
  PASSKEY_ERROR_KEYS, authenticationOptionsToPublicKey,
  base64UrlToBytes, bytesToBase64Url, classifyPasskeyError,
  credentialToJson, isPasskeyNotConfigured, isPasskeySupported,
  isStepUpRequired, loginWithPasskey, registerPasskey,
  registrationOptionsToPublicKey, renderPasskeyLogin,
  renderPasskeySection, validatePasskeyLabel,
} from "../src/passkey.js";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const ANON = { status: "anonymous", me: null, profile: null, profileError: null, emailVerified: null, error: null };
const AUTHED = {
  status: "authenticated",
  me: { accountId: "acct-1", tenantId: null, authMethod: "cookie" },
  profile: null, profileError: null, emailVerified: true, error: null,
};
const ready = (data, errors = {}, extra = {}) =>
  ({ status: "ready", data, errors, ...extra });
const renderSecurity = (locale, state, auth = AUTHED) =>
  renderApp({ hash: "#/settings/security", locale, auth,
    pageState: { security: state } });
const passkeyRow = (over = {}) => ({
  id: "pk-1", label: "আমার ফোন",
  createdAt: "2026-12-20T10:00:00.000Z", lastUsedAt: null,
  transports: ["internal"], backedUp: true, cloneSuspected: false, ...over,
});
const jsonRes = (status, data) => ({
  ok: status >= 200 && status < 300, status,
  json: async () => (status < 300
    ? { data, requestId: "r" }
    : { error: data, requestId: "r" }),
});
const errRes = (status, code, details) => jsonRes(status, {
  code, message: { en: `en ${code}`, bn: `bn ${code}` },
  ...(details ? { details } : {}),
});

/* ---- base64url conversion ---- */

test("base64url: round-trip incl. url-safe alphabet, empty, all byte values", () => {
  const all = new Uint8Array(256).map((_, i) => i);
  assert.deepEqual(base64UrlToBytes(bytesToBase64Url(all)), all);
  assert.equal(bytesToBase64Url(new Uint8Array([])), "");
  assert.deepEqual(base64UrlToBytes(""), new Uint8Array([]));
  // 0xfb 0xff 0xfe is "+//+" in base64, "-__-" in base64url.
  assert.equal(bytesToBase64Url(new Uint8Array([0xfb, 0xff, 0xfe])), "-__-");
  assert.deepEqual(base64UrlToBytes("-__-"), new Uint8Array([0xfb, 0xff, 0xfe]));
  // Unpadded lengths 2 and 3 mod 4.
  assert.deepEqual(base64UrlToBytes("AQ"), new Uint8Array([1]));
  assert.deepEqual(base64UrlToBytes("AQI"), new Uint8Array([1, 2]));
  assert.equal(bytesToBase64Url(new Uint8Array([1])), "AQ");
  assert.equal(bytesToBase64Url(new Uint8Array([1, 2])), "AQI");
  // ArrayBuffer and offset views encode only their own bytes.
  assert.equal(bytesToBase64Url(new Uint8Array([9, 1, 2, 9]).subarray(1, 3)), "AQI");
  assert.equal(bytesToBase64Url(new Uint8Array([1, 2]).buffer), "AQI");
});

test("base64url: strict decode refuses padding, bad alphabet, impossible length", () => {
  for (const bad of ["AQ==", "AQI=", "a b", "a+b", "a/b", "A", "abcde",
      null, undefined, 42, {}, ["AQ"]]) {
    assert.throws(() => base64UrlToBytes(bad), TypeError, String(bad));
  }
});

/* ---- support + classification ---- */

test("isPasskeySupported: secure context + constructor + both methods required", () => {
  const full = { isSecureContext: true, PublicKeyCredential: function () {},
    navigator: { credentials: { create() {}, get() {} } } };
  assert.equal(isPasskeySupported(full), true);
  assert.equal(isPasskeySupported({ ...full, isSecureContext: false }), false);
  assert.equal(isPasskeySupported({ ...full, PublicKeyCredential: undefined }), false);
  assert.equal(isPasskeySupported({ ...full,
    navigator: { credentials: { create() {} } } }), false);
  assert.equal(isPasskeySupported({}), false);
  assert.equal(isPasskeySupported(null), false);
  // Node test env has no authenticator: honestly unsupported.
  assert.equal(isPasskeySupported(), false);
});

test("classifyPasskeyError + step-up / not-configured signals", () => {
  const named = (name) => Object.assign(new Error(name), { name });
  assert.equal(classifyPasskeyError(named("NotAllowedError")), "cancelled");
  assert.equal(classifyPasskeyError(named("AbortError")), "cancelled");
  assert.equal(classifyPasskeyError(named("NotSupportedError")), "unsupported");
  assert.equal(classifyPasskeyError(named("InvalidStateError")), "alreadyRegistered");
  assert.equal(classifyPasskeyError(named("SecurityError")), "security");
  assert.equal(classifyPasskeyError(named("WhateverError")), "unknown");
  assert.equal(classifyPasskeyError(null), "unknown");
  for (const key of Object.values(PASSKEY_ERROR_KEYS)) {
    for (const locale of LOCALES) assert.ok(t(locale, key).length > 0, `${locale} ${key}`);
  }
  assert.equal(isStepUpRequired({ code: "MFA_REQUIRED" }), true);
  assert.equal(isStepUpRequired({ code: "PASSKEY_FAILED" }), false);
  assert.equal(isStepUpRequired(null), false);
  assert.equal(isPasskeyNotConfigured({ status: 503, code: "MODULE_DISABLED",
    details: { reason: "not_configured" } }), true);
  assert.equal(isPasskeyNotConfigured({ status: 503, code: "MODULE_DISABLED",
    details: { reason: "other" } }), false);
  assert.equal(isPasskeyNotConfigured({ status: 500, code: "MODULE_DISABLED",
    details: { reason: "not_configured" } }), false);
});

/* ---- options / answer conversion ---- */

const regOptions = () => ({
  rp: { id: "example.com", name: "MAIN" },
  user: { id: bytesToBase64Url(new Uint8Array(32).fill(7)),
    name: "midul_h", displayName: "midul_h" },
  challenge: bytesToBase64Url(new Uint8Array(32).fill(9)),
  pubKeyCredParams: [{ type: "public-key", alg: -7 },
    { type: "public-key", alg: -8 }],
  timeout: 300000,
  excludeCredentials: [{ type: "public-key",
    id: bytesToBase64Url(new Uint8Array(32).fill(3)), transports: ["internal"] }],
  authenticatorSelection: { residentKey: "required",
    requireResidentKey: true, userVerification: "required" },
  attestation: "none",
});

test("registrationOptionsToPublicKey: buffers for challenge/user/excluded", () => {
  const pk = registrationOptionsToPublicKey(regOptions());
  assert.deepEqual(pk.challenge, new Uint8Array(32).fill(9));
  assert.deepEqual(pk.user.id, new Uint8Array(32).fill(7));
  assert.equal(pk.user.name, "midul_h");
  assert.deepEqual(pk.excludeCredentials[0].id, new Uint8Array(32).fill(3));
  assert.deepEqual(pk.excludeCredentials[0].transports, ["internal"]);
  assert.deepEqual(pk.pubKeyCredParams.map((p) => p.alg), [-7, -8]);
  assert.equal(pk.authenticatorSelection.userVerification, "required");
  assert.equal(pk.attestation, "none");
  for (const bad of [null, {}, { ...regOptions(), challenge: "!!" },
      { ...regOptions(), rp: {} }, { ...regOptions(), pubKeyCredParams: [] }]) {
    assert.throws(() => registrationOptionsToPublicKey(bad), TypeError);
  }
});

test("authenticationOptionsToPublicKey: discoverable (empty allowCredentials)", () => {
  const pk = authenticationOptionsToPublicKey({
    challenge: bytesToBase64Url(new Uint8Array(32).fill(5)), rpId: "example.com",
    allowCredentials: [], userVerification: "required", timeout: 300000 });
  assert.deepEqual(pk.challenge, new Uint8Array(32).fill(5));
  assert.equal(pk.rpId, "example.com");
  assert.deepEqual(pk.allowCredentials, []);
  assert.equal(pk.userVerification, "required");
  assert.throws(() => authenticationOptionsToPublicKey({ challenge: "AQ" }),
    TypeError);
});

test("credentialToJson: exact server shape, only documented fields", () => {
  const buf = (bytes) => new Uint8Array(bytes).buffer;
  const created = credentialToJson({
    id: "cred-id", rawId: buf([1]), type: "public-key",
    response: { clientDataJSON: buf([1, 2]), attestationObject: buf([3, 4]),
      getTransports: () => ["internal", 42], secretExtra: "nope" },
    authenticatorAttachment: "platform",
  }, "create");
  assert.deepEqual(created, { id: "cred-id", type: "public-key", response: {
    clientDataJSON: "AQI", attestationObject: "AwQ", transports: ["internal"] } });
  const got = credentialToJson({
    id: "cred-id", type: "public-key",
    response: { clientDataJSON: buf([1]), authenticatorData: buf([2]),
      signature: buf([3]), userHandle: buf([4]) },
  }, "get");
  assert.deepEqual(got.response, { clientDataJSON: "AQ",
    authenticatorData: "Ag", signature: "Aw", userHandle: "BA" });
  const noHandle = credentialToJson({ id: "c", response: {
    clientDataJSON: buf([1]), authenticatorData: buf([2]),
    signature: buf([3]), userHandle: null } }, "get");
  assert.equal(noHandle.response.userHandle, null);
  // Cancelled / empty answers are NotAllowedError, never a payload.
  for (const bad of [null, undefined, {}, { id: "c" },
      { id: "c", response: {} }]) {
    assert.throws(() => credentialToJson(bad, "get"),
      (err) => err.name === "NotAllowedError");
  }
});

/* ---- api client: six routes ---- */

test("api passkeys: whitelist strips credentialId/publicKey/handle/aaguid", async () => {
  const dirty = { ...passkeyRow(), credentialId: "CRED", publicKeyCose: "PK",
    userHandle: "UH", aaguid: "AA", accountId: "a" };
  const calls = [];
  const api = createApiClient({
    fetchImpl: async (url, opts) => {
      calls.push([url, opts.method]);
      return jsonRes(200, { passkeys: [dirty] });
    },
    cookieReader: () => "",
  });
  const list = await api.passkeys();
  assert.deepEqual(calls, [["/api/v1/auth/passkeys", "GET"]]);
  assert.deepEqual(Object.keys(list[0]).sort(),
    ["backedUp", "cloneSuspected", "createdAt", "id", "label",
     "lastUsedAt", "transports"]);
  const bad = createApiClient({
    fetchImpl: async () => jsonRes(200, { passkeys: [{ label: "x" }] }),
    cookieReader: () => "",
  });
  await assert.rejects(() => bad.passkeys(),
    (err) => err instanceof ApiError && err.kind === "bad_response");
  const badShape = createApiClient({
    fetchImpl: async () => jsonRes(200, {}), cookieReader: () => "",
  });
  await assert.rejects(() => badShape.passkeys(),
    (err) => err.kind === "bad_response");
});

test("api register/login/revoke routes: paths, bodies, strict rememberMe", async () => {
  const calls = [];
  const api = createApiClient({
    fetchImpl: async (url, opts) => {
      calls.push([url, opts.method, opts.body ? JSON.parse(opts.body) : null]);
      if (url.endsWith("/register/options")) return jsonRes(200, regOptions());
      if (url.endsWith("/register/verify")) {
        return jsonRes(200, { passkey: passkeyRow() });
      }
      if (url.endsWith("/login/options")) {
        return jsonRes(200, { challenge: bytesToBase64Url(new Uint8Array(32).fill(9)), rpId: "example.com",
          allowCredentials: [], userVerification: "required", timeout: 1 });
      }
      if (url.endsWith("/login/verify")) {
        return jsonRes(200, { mfaRequired: false, accountId: "a1",
          emailVerified: true, expiresAt: "x" });
      }
      if (opts.method === "DELETE") return jsonRes(200, { revoked: true });
      if (url.endsWith("/auth/csrf")) return jsonRes(200, { csrfToken: "tok" });
      throw new Error(url);
    },
    cookieReader: () => "__Host-csrf=tok",
  });
  await api.passkeyRegisterOptions();
  const view = await api.passkeyRegisterVerify({ id: "c" }, "ফোন");
  assert.equal(view.id, "pk-1");
  await api.passkeyLoginOptions();
  await api.passkeyLoginVerify({ credential: { id: "c" },
    deviceLabel: "Chrome · Android", rememberMe: "on" });
  await api.passkeyRevoke("pk/1");
  const writes = calls.filter(([url]) => !url.endsWith("/auth/csrf"));
  assert.deepEqual(writes.map(([url, method]) => [method, url]), [
    ["POST", "/api/v1/auth/passkey/register/options"],
    ["POST", "/api/v1/auth/passkey/register/verify"],
    ["POST", "/api/v1/auth/passkey/login/options"],
    ["POST", "/api/v1/auth/passkey/login/verify"],
    ["DELETE", "/api/v1/auth/passkeys/pk%2F1"],
  ]);
  assert.deepEqual(writes[1][2], { credential: { id: "c" }, label: "ফোন" });
  assert.equal(writes[3][2].rememberMe, false, "only literal true");
  assert.equal(writes[3][2].deviceLabel, "Chrome · Android");
});

test("api: 503 not_configured and MFA_REQUIRED pass through verbatim", async () => {
  const notConfigured = createApiClient({
    fetchImpl: async () => errRes(503, "MODULE_DISABLED",
      { reason: "not_configured" }),
    cookieReader: () => "__Host-csrf=tok",
  });
  for (const call of [() => notConfigured.passkeys(),
      () => notConfigured.passkeyLoginOptions(),
      () => notConfigured.passkeyRegisterOptions()]) {
    await assert.rejects(call, (err) => isPasskeyNotConfigured(err)
      && err.status === 503 && err.code === "MODULE_DISABLED");
  }
  const stale = createApiClient({
    fetchImpl: async () => errRes(401, "MFA_REQUIRED",
      { reason: "step_up_required" }),
    cookieReader: () => "__Host-csrf=tok",
    onUnauthorized: () => { throw new Error("must not fire for MFA_REQUIRED"); },
  });
  await assert.rejects(() => stale.passkeyRegisterOptions(),
    (err) => isStepUpRequired(err));
  await assert.rejects(() => stale.passkeyRevoke("pk-1"),
    (err) => isStepUpRequired(err));
  // Public login verify 401 PASSKEY_FAILED never fires the hook either.
  const failed = createApiClient({
    fetchImpl: async () => errRes(401, "PASSKEY_FAILED"),
    cookieReader: () => "",
    onUnauthorized: () => { throw new Error("must not fire"); },
  });
  await assert.rejects(
    () => failed.passkeyLoginVerify({ credential: { id: "c" } }),
    (err) => err.code === "PASSKEY_FAILED");
});

test("api: malformed options / mfaRequired login answer is bad_response", async () => {
  const badOptions = createApiClient({
    fetchImpl: async () => jsonRes(200, { challenge: "AQ" }),
    cookieReader: () => "__Host-csrf=tok",
  });
  await assert.rejects(() => badOptions.passkeyRegisterOptions(),
    (err) => err.kind === "bad_response");
  await assert.rejects(() => badOptions.passkeyLoginOptions(),
    (err) => err.kind === "bad_response");
  const mfa = createApiClient({
    fetchImpl: async () => jsonRes(200, { mfaRequired: true,
      challengeToken: "x" }),
    cookieReader: () => "",
  });
  await assert.rejects(
    () => mfa.passkeyLoginVerify({ credential: { id: "c" } }),
    (err) => err.kind === "bad_response");
});

/* ---- ceremonies with fake credentials ---- */

const fakeCredential = (kind) => ({
  id: "cred-id", type: "public-key",
  response: kind === "create"
    ? { clientDataJSON: new Uint8Array([1]).buffer,
        attestationObject: new Uint8Array([2]).buffer,
        getTransports: () => ["internal"] }
    : { clientDataJSON: new Uint8Array([1]).buffer,
        authenticatorData: new Uint8Array([2]).buffer,
        signature: new Uint8Array([3]).buffer, userHandle: null },
});

test("registerPasskey: options -> create(buffers) -> verify(base64url JSON)", async () => {
  const seen = [];
  const api = {
    passkeyRegisterOptions: async () => regOptions(),
    passkeyRegisterVerify: async (credential, label) => {
      seen.push(["verify", credential, label]);
      return passkeyRow();
    },
  };
  const credentials = { create: async ({ publicKey }) => {
    seen.push(["create", publicKey]);
    return fakeCredential("create");
  } };
  const view = await registerPasskey({ api, credentials, label: "ফোন" });
  assert.equal(view.id, "pk-1");
  assert.ok(seen[0][1].challenge instanceof Uint8Array);
  assert.deepEqual(seen[1][1], { id: "cred-id", type: "public-key",
    response: { clientDataJSON: "AQ", attestationObject: "Ag",
      transports: ["internal"] } });
  assert.equal(seen[1][2], "ফোন");
});

test("loginWithPasskey: options -> get(discoverable) -> verify", async () => {
  const seen = [];
  const api = {
    passkeyLoginOptions: async () => ({ challenge: bytesToBase64Url(new Uint8Array(32).fill(9)),
      rpId: "example.com", allowCredentials: [],
      userVerification: "required", timeout: 1 }),
    passkeyLoginVerify: async (payload) => { seen.push(payload);
      return { accountId: "a1" }; },
  };
  const credentials = { get: async ({ publicKey }) => {
    assert.deepEqual(publicKey.allowCredentials, []);
    return fakeCredential("get");
  } };
  const data = await loginWithPasskey({ api, credentials,
    deviceLabel: "Chrome · Android", rememberMe: true });
  assert.equal(data.accountId, "a1");
  assert.equal(seen[0].rememberMe, true);
  assert.equal(seen[0].credential.response.signature, "Aw");
});

test("ceremonies: unsupported checked before any request; cancel propagates", async () => {
  let apiCalls = 0;
  const api = {
    passkeyRegisterOptions: async () => { apiCalls++; return regOptions(); },
    passkeyLoginOptions: async () => { apiCalls++; return {}; },
  };
  await assert.rejects(() => registerPasskey({ api, credentials: null }),
    (err) => classifyPasskeyError(err) === "unsupported");
  await assert.rejects(() => loginWithPasskey({ api, credentials: {} }),
    (err) => classifyPasskeyError(err) === "unsupported");
  assert.equal(apiCalls, 0, "no challenge minted on unsupported browser");
  const cancelling = { create: async () => {
      throw Object.assign(new Error("no"), { name: "NotAllowedError" }); },
    get: async () => null };
  await assert.rejects(
    () => registerPasskey({ api, credentials: cancelling, label: "" }),
    (err) => classifyPasskeyError(err) === "cancelled");
  const loginApi = { ...api,
    passkeyLoginOptions: async () => ({ challenge: bytesToBase64Url(new Uint8Array(32).fill(9)),
      rpId: "example.com", allowCredentials: [] }) };
  await assert.rejects(
    () => loginWithPasskey({ api: loginApi, credentials: cancelling }),
    (err) => classifyPasskeyError(err) === "cancelled",
    "null credential is a cancellation, not a payload");
  // MFA_REQUIRED from options propagates for the step-up path.
  const staleApi = { passkeyRegisterOptions: async () => {
    throw Object.assign(new Error("stale"), { code: "MFA_REQUIRED", status: 401 });
  } };
  await assert.rejects(
    () => registerPasskey({ api: staleApi,
      credentials: { create: async () => fakeCredential("create") } }),
    (err) => isStepUpRequired(err));
});

test("validatePasskeyLabel: trim + 120 cap", () => {
  assert.deepEqual(validatePasskeyLabel({ label: "  ফোন " }).values,
    { label: "ফোন" });
  assert.deepEqual(validatePasskeyLabel({}).values, { label: "" });
  assert.equal(validatePasskeyLabel({ label: "x".repeat(121) })
    .errors.label, "passkey.labelTooLong");
  assert.deepEqual(validatePasskeyLabel({ label: "x".repeat(120) }).errors, {});
});

/* ---- rendering: security section, both locales ---- */

test("i18n: every passkey key exists in BN and EN, same count", () => {
  const bn = Object.keys(DICT.bn).filter((k) => k.startsWith("passkey."));
  const en = Object.keys(DICT.en).filter((k) => k.startsWith("passkey."));
  assert.ok(bn.length >= 35, `counted ${bn.length} passkey keys`);
  assert.deepEqual(bn.sort(), en.sort());
  for (const key of bn) {
    assert.ok(DICT.bn[key].length > 0 && DICT.en[key].length > 0, key);
  }
  // The exact revocation warning the design requires, both locales.
  assert.ok(DICT.bn["passkey.confirmRevoke"].includes("এই যন্ত্র-চাবি আর চলবে না"));
  assert.ok(DICT.en["passkey.confirmRevoke"].includes("this device key will no longer work"));
});

test("list: escaped label, created/last-used, synced mark, clone warning", () => {
  for (const locale of LOCALES) {
    const html = renderSecurity(locale, ready({
      mfaStatus: { enabled: false, pending: false },
      passkeys: [
        passkeyRow({ label: '<script>alert("x")</script>',
          lastUsedAt: "2026-12-21T09:00:00.000Z", cloneSuspected: true }),
        passkeyRow({ id: "pk-2", label: "ল্যাপটপ", backedUp: false,
          transports: [] }),
      ],
    }, {}, { passkeyUi: { supported: true } }));
    assert.ok(html.includes(escapeHtml(t(locale, "passkey.title"))), locale);
    assert.ok(html.includes("&lt;script&gt;"), `${locale} label escaped`);
    assert.ok(!html.includes("<script>alert"), locale);
    assert.ok(html.includes(escapeHtml(t(locale, "passkey.createdAt"))), locale);
    assert.ok(html.includes(escapeHtml(t(locale, "passkey.lastUsedAt"))), locale);
    assert.ok(html.includes(escapeHtml(t(locale, "passkey.neverUsed"))), locale);
    assert.ok(html.includes(escapeHtml(t(locale, "passkey.synced"))), locale);
    assert.ok(html.includes(escapeHtml(t(locale, "passkey.notSynced"))), locale);
    assert.ok(html.includes(escapeHtml(t(locale, "passkey.cloneWarning"))), locale);
    assert.ok(html.includes('data-action="passkey-revoke" data-id="pk-1"'), locale);
    assert.ok(html.includes('data-page-form="security-passkey-add"'), locale);
    assert.equal((html.match(/data-action="lang"/g) ?? []).length, 1,
      `${locale} exactly one toggle`);
    // No secret fields ever render.
    for (const secret of ["credentialId", "publicKey", "userHandle", "aaguid"]) {
      assert.ok(!html.includes(secret), `${locale} ${secret}`);
    }
  }
});

test("empty / checking / error / not-configured states are honest, BN+EN", () => {
  for (const locale of LOCALES) {
    const base = { mfaStatus: { enabled: false, pending: false } };
    const empty = renderSecurity(locale, ready({ ...base, passkeys: [] },
      {}, { passkeyUi: { supported: true } }));
    assert.ok(empty.includes(escapeHtml(t(locale, "passkey.emptyTitle"))), locale);
    assert.ok(!empty.includes("passkey-card"), `${locale} no sample card`);

    const checking = renderSecurity(locale, ready({ ...base },
      {}, { passkeyUi: { supported: true } }));
    assert.ok(checking.includes(escapeHtml(t(locale, "passkey.checking"))), locale);
    assert.ok(checking.includes('aria-busy="true"'), locale);

    const failed = renderSecurity(locale, ready({ ...base },
      { passkeys: { message: "boom <b>x</b>", code: "INTERNAL" } },
      { passkeyUi: { supported: true } }));
    assert.ok(failed.includes(escapeHtml(t(locale, "passkey.loadError"))), locale);
    assert.ok(failed.includes("boom &lt;b&gt;x&lt;/b&gt;"), locale);
    assert.ok(failed.includes('data-action="passkey-retry"'), locale);
    assert.ok(!failed.includes(escapeHtml(t(locale, "passkey.emptyTitle"))),
      `${locale} error is not faked as empty`);

    const off = renderSecurity(locale, ready({ ...base },
      { passkeys: { message: "not configured msg", code: "MODULE_DISABLED",
          details: { reason: "not_configured" } } },
      { passkeyUi: { supported: true } }));
    assert.ok(off.includes(escapeHtml(t(locale, "passkey.notConfigured"))), locale);
    assert.ok(off.includes("MODULE_DISABLED"), locale);
    assert.ok(!off.includes(escapeHtml(t(locale, "passkey.emptyTitle"))), locale);
    // Add is disabled while the server has no config: no fake path.
    assert.match(off, /data-page-form="security-passkey-add"[\s\S]*?<button type="submit" class="btn btn-primary" disabled>/,
      `${locale} add disabled when not configured`);
  }
});

test("unsupported browser: honest message, add disabled, list+revoke stay", () => {
  for (const locale of LOCALES) {
    const html = renderSecurity(locale, ready({
      mfaStatus: { enabled: false, pending: false },
      passkeys: [passkeyRow()],
    }, {}, { passkeyUi: { supported: false } }));
    assert.ok(html.includes(escapeHtml(t(locale, "passkey.unsupported"))), locale);
    assert.match(html, /data-page-form="security-passkey-add"[\s\S]*?<button type="submit" class="btn btn-primary" disabled>/,
      `${locale} add disabled`);
    assert.ok(html.includes('data-action="passkey-revoke"'),
      `${locale} revoke still offered`);
    assert.ok(html.includes(escapeHtml("আমার ফোন")), locale);
  }
});

test("revoke is two-step: arm shows explicit confirm, only then confirmed", () => {
  for (const locale of LOCALES) {
    const state = (ui) => ready({
      mfaStatus: { enabled: false, pending: false },
      passkeys: [passkeyRow()],
    }, {}, { passkeyUi: { supported: true, ...ui } });
    const armed = renderSecurity(locale, state({}));
    assert.ok(!armed.includes('data-confirmed="true"'),
      `${locale} nothing confirmed before arming`);
    assert.ok(!armed.includes(escapeHtml(t(locale, "passkey.confirmRevoke"))),
      locale);
    const confirming = renderSecurity(locale, state({ confirmId: "pk-1" }));
    assert.ok(confirming.includes(escapeHtml(t(locale, "passkey.confirmRevoke"))),
      `${locale} explicit device-key warning`);
    assert.ok(confirming.includes(
      'data-action="passkey-revoke" data-id="pk-1" data-confirmed="true"'), locale);
    assert.ok(confirming.includes('data-action="passkey-cancel-confirm"'), locale);
    assert.ok(confirming.includes(escapeHtml(t(locale, "passkey.confirmYes"))), locale);
    assert.ok(confirming.includes(escapeHtml(t(locale, "passkey.confirmNo"))), locale);
  }
});

test("stale step-up: passkey section sends user to the step-up section", () => {
  for (const locale of LOCALES) {
    const html = renderSecurity(locale, ready({
      mfaStatus: { enabled: false, pending: false }, passkeys: [],
    }, {}, { passkeyUi: { supported: true, stepUpNeeded: true },
      stepUpNeeded: true }));
    assert.ok(html.includes(escapeHtml(t(locale, "passkey.stepUpNeeded"))), locale);
    assert.ok(html.includes('data-action="passkey-goto-stepup"'), locale);
    assert.ok(html.includes('id="security-step-up"'),
      `${locale} step-up section exists to go to`);
    assert.ok(html.includes(escapeHtml(t(locale, "security.stepUpNeeded"))),
      `${locale} step-up section itself highlighted`);
  }
});

test("busy add: button disabled + aria-busy, label kept and escaped", () => {
  const html = renderPasskeySection("bn", ready({ passkeys: [] }, {},
    { passkeyUi: { supported: true, busy: "add",
        labelValue: '"><b>x</b>', labelErrorKey: "passkey.labelTooLong" } }));
  assert.ok(html.includes(escapeHtml(t("bn", "passkey.adding"))));
  assert.match(html, /<button type="submit" class="btn btn-primary" disabled aria-busy="true">/);
  assert.ok(html.includes("&quot;&gt;&lt;b&gt;"), "label value escaped");
  assert.ok(html.includes(escapeHtml(t("bn", "passkey.labelTooLong"))));
});

test("anon security page: no passkey section behind the sign-in gate", () => {
  for (const locale of LOCALES) {
    const html = renderSecurity(locale, ready({}), ANON);
    assert.ok(!html.includes('data-page-form="security-passkey-add"'), locale);
    assert.ok(!html.includes('data-action="passkey-revoke"'), locale);
  }
});

/* ---- rendering: login screen ---- */

test("login: passkey button beside password form, BN+EN, one toggle", () => {
  for (const locale of LOCALES) {
    const html = renderApp({ hash: "#/login", locale, auth: ANON,
      form: { values: {}, fieldErrors: {}, error: null, submitting: false,
        passkey: { supported: true, busy: false, error: null } } });
    assert.ok(html.includes(escapeHtml(t(locale, "passkey.login"))), locale);
    assert.ok(html.includes('data-action="passkey-login"'), locale);
    assert.ok(html.includes('data-auth-form="login"'),
      `${locale} password path stays`);
    assert.equal((html.match(/data-action="lang"/g) ?? []).length, 1, locale);
  }
});

test("login unsupported/cancelled/not-configured: honest, password path open", () => {
  for (const locale of LOCALES) {
    // Default detection in this env is unsupported.
    const unsupported = renderApp({ hash: "#/login", locale, auth: ANON });
    assert.ok(unsupported.includes(escapeHtml(t(locale, "passkey.unsupported"))),
      locale);
    assert.match(unsupported,
      /data-action="passkey-login" disabled/, `${locale} button disabled`);
    assert.ok(unsupported.includes('data-auth-form="login"'), locale);

    const cancelled = renderPasskeyLogin(locale, { passkey: {
      supported: true, busy: false,
      error: { message: t(locale, "passkey.cancelled"), code: null } } });
    assert.ok(cancelled.includes(escapeHtml(t(locale, "passkey.cancelled"))), locale);
    assert.ok(!cancelled.includes("disabled"),
      `${locale} retry possible after cancel, screen not stuck`);

    const busy = renderPasskeyLogin(locale, { passkey: {
      supported: true, busy: true, error: null } });
    assert.ok(busy.includes(escapeHtml(t(locale, "passkey.loginBusy"))), locale);
    assert.match(busy, /data-action="passkey-login" disabled aria-busy="true"/,
      locale);
  }
});

/* ---- main.js wiring (source pins, like sessions tests) ---- */

test("main wiring: list job, ceremony actions, MFA path, busy always cleared", () => {
  const main = read("../src/main.js");
  assert.ok(main.includes('["passkeys", () => api.passkeys()]'),
    "security page loads the passkey list as its own job");
  assert.ok(main.includes('kind === "security-passkey-add"'));
  assert.ok(main.includes("registerPasskey({ api, credentials: navigator.credentials"));
  assert.ok(main.includes("loginWithPasskey({ api,"));
  assert.ok(main.includes('el.dataset.action === "passkey-login"'));
  assert.ok(main.includes('el.dataset.action === "passkey-revoke"'));
  assert.ok(main.includes('el.dataset.confirmed === "true"'),
    "revoke sends only on the confirmed step");
  assert.ok(main.includes("isStepUpRequired(err)"), "MFA_REQUIRED handled");
  assert.ok(main.includes("gotoStepUp()"), "sent to step-up section");
  assert.ok(main.includes("isPasskeyNotConfigured(err)"));
  assert.ok(main.includes("PASSKEY_ERROR_KEYS[classifyPasskeyError(err)]"),
    "cancelled/unsupported worded honestly");
  assert.ok(main.includes('noticeKey: "passkey.added"'));
  assert.ok(main.includes('noticeKey: "passkey.revoked"'));
  assert.ok(main.includes("lifecycle.markFreshLogin()"),
    "passkey login suppresses rotation like password login");
  // Touch targets: passkey buttons keep the 48px floor (>= 44px).
  const css = read("../src/styles.css");
  assert.match(css, /\.passkey-actions \.btn \{ min-height: 48px/);
  assert.match(css, /\.passkey-login-btn \{ min-height: 54px/);
});

/* ---- Security return (P2 pinning + P3): downgrade refusal ---- */

test("pinning: downgraded register options refused before the device", async () => {
  const downgrades = [
    { authenticatorSelection: { residentKey: "discouraged",
        requireResidentKey: false, userVerification: "required" } },
    { authenticatorSelection: { residentKey: "required",
        requireResidentKey: true, userVerification: "discouraged" } },
    { authenticatorSelection: { residentKey: "preferred",
        requireResidentKey: true, userVerification: "required" } },
    { attestation: "direct" },
    { attestation: "enterprise" },
    { pubKeyCredParams: [{ type: "public-key", alg: -257 }] }, // RS256
    { pubKeyCredParams: [{ type: "public-key", alg: "-7" }] }, // string alg
    { pubKeyCredParams: [{ type: "public-key", alg: -7 },
        { type: "public-key", alg: -35 }] }, // ES384 smuggled beside ES256
    { challenge: "AQ" }, // 1-byte challenge
    { challenge: bytesToBase64Url(new Uint8Array(15).fill(1)) },
    { challenge: bytesToBase64Url(new Uint8Array(65).fill(1)) },
    { user: { id: "AQ", name: "midul_h", displayName: "midul_h" } },
    { excludeCredentials: [{ type: "public-key", id: "" }] },
    { excludeCredentials: [{ type: "public-key", id: "AQ" }] },
    { timeout: -1 },
    { timeout: 0 },
    { timeout: 10_000_000 },
    { rp: { id: "https://example.com", name: "MAIN" } },
    { rp: { id: "example.com:8443", name: "MAIN" } },
    { rp: { id: "evil.example/path", name: "MAIN" } },
  ];
  for (const over of downgrades) {
    assert.throws(
      () => registrationOptionsToPublicKey({ ...regOptions(), ...over }),
      TypeError, JSON.stringify(over));
  }
  // Absent selection/attestation is pinned to the design values,
  // and unknown selection keys never ride along.
  const bare = regOptions();
  delete bare.authenticatorSelection;
  delete bare.attestation;
  const pinned = registrationOptionsToPublicKey(bare);
  assert.deepEqual(pinned.authenticatorSelection,
    { residentKey: "required", requireResidentKey: true,
      userVerification: "required" });
  assert.equal(pinned.attestation, "none");
  const extra = registrationOptionsToPublicKey({ ...regOptions(),
    authenticatorSelection: { residentKey: "required",
      requireResidentKey: true, userVerification: "required",
      authenticatorAttachment: "platform", evil: true } });
  assert.deepEqual(Object.keys(extra.authenticatorSelection).sort(),
    ["requireResidentKey", "residentKey", "userVerification"]);
  // rp id must belong to this site when the hostname is known.
  assert.throws(() => registrationOptionsToPublicKey(regOptions(),
    "other.example"), TypeError);
  assert.equal(registrationOptionsToPublicKey(regOptions(),
    "app.example.com").rp.id, "example.com");
  // The device is never called for a downgraded ceremony.
  let createCalls = 0;
  const api = { passkeyRegisterOptions: async () => ({
      ...regOptions(), attestation: "direct" }),
    passkeyRegisterVerify: async () => { throw new Error("must not verify"); } };
  await assert.rejects(() => registerPasskey({ api,
    credentials: { create: async () => { createCalls++; } }, label: "" }),
    TypeError);
  assert.equal(createCalls, 0, "downgrade stopped before the device");
});

test("pinning: downgraded login options refused before the device", async () => {
  const good = () => ({ challenge: bytesToBase64Url(new Uint8Array(32).fill(9)),
    rpId: "example.com", allowCredentials: [],
    userVerification: "required", timeout: 300000 });
  const credId = bytesToBase64Url(new Uint8Array(32).fill(4));
  for (const over of [
      { userVerification: "discouraged" },
      { userVerification: "preferred" },
      { allowCredentials: [{ type: "public-key", id: credId }] },
      { allowCredentials: "x" },
      { challenge: "AQ" },
      { challenge: bytesToBase64Url(new Uint8Array(8).fill(1)) },
      { timeout: -1 },
      { rpId: "https://example.com" },
    ]) {
    assert.throws(
      () => authenticationOptionsToPublicKey({ ...good(), ...over }),
      TypeError, JSON.stringify(over));
  }
  // Absent UV/allowCredentials pins to required + discoverable.
  const bare = good();
  delete bare.userVerification;
  delete bare.allowCredentials;
  const pinned = authenticationOptionsToPublicKey(bare);
  assert.equal(pinned.userVerification, "required");
  assert.deepEqual(pinned.allowCredentials, []);
  assert.throws(() => authenticationOptionsToPublicKey(good(),
    "other.example"), TypeError);
  let getCalls = 0;
  const api = { passkeyLoginOptions: async () => ({
      ...good(), userVerification: "discouraged" }),
    passkeyLoginVerify: async () => { throw new Error("must not verify"); } };
  await assert.rejects(() => loginWithPasskey({ api,
    credentials: { get: async () => { getCalls++; } } }), TypeError);
  assert.equal(getCalls, 0, "downgrade stopped before the device");
});

test("base64url: size cap + canonical trailing bits", () => {
  // Non-canonical: "AR"/"AQ" would decode to the same byte.
  assert.throws(() => base64UrlToBytes("AR"), TypeError);
  assert.deepEqual(base64UrlToBytes("AQ"), new Uint8Array([1]));
  assert.throws(() => base64UrlToBytes("AQS"), TypeError);
  assert.deepEqual(base64UrlToBytes("AQI"), new Uint8Array([1, 2]));
  // Default cap: 1024 bytes; a multi-megabyte string is refused
  // on length alone, before any decode work.
  assert.throws(() => base64UrlToBytes("A".repeat(4_000_000)), TypeError);
  assert.equal(base64UrlToBytes(
    bytesToBase64Url(new Uint8Array(1024))).length, 1024);
  assert.throws(() => base64UrlToBytes(
    bytesToBase64Url(new Uint8Array(1025))), TypeError);
  // Per-field bounds.
  assert.throws(() => base64UrlToBytes("AQ",
    { minBytes: 16, maxBytes: 64 }), TypeError);
  assert.throws(() => base64UrlToBytes(
    bytesToBase64Url(new Uint8Array(65)),
    { minBytes: 16, maxBytes: 64 }), TypeError);
});

test("api: mfaRequired must be exactly false; login answer whitelisted", async () => {
  for (const mfaRequired of ["true", 1, "false", 0, null, undefined, true]) {
    const api = createApiClient({
      fetchImpl: async () => jsonRes(200,
        { mfaRequired, accountId: "a1", emailVerified: true }),
      cookieReader: () => "",
    });
    await assert.rejects(
      () => api.passkeyLoginVerify({ credential: { id: "c" } }),
      (err) => err.kind === "bad_response", String(mfaRequired));
  }
  const dirty = createApiClient({
    fetchImpl: async () => jsonRes(200, { mfaRequired: false,
      accountId: "a1", emailVerified: false, expiresAt: "x",
      token: "SECRET", credentialId: "CRED", challengeToken: "CT" }),
    cookieReader: () => "",
  });
  const data = await dirty.passkeyLoginVerify({ credential: { id: "c" } });
  assert.deepEqual(data, { mfaRequired: false, accountId: "a1",
    emailVerified: false, expiresAt: "x" });
  // Options answers: 1-byte / oversized challenge is bad_response.
  for (const challenge of ["AQ", "A".repeat(5000)]) {
    const api = createApiClient({
      fetchImpl: async () => jsonRes(200,
        { challenge, rpId: "example.com" }),
      cookieReader: () => "",
    });
    await assert.rejects(() => api.passkeyLoginOptions(),
      (err) => err.kind === "bad_response");
  }
});

test("step-up alias refused; transports whitelisted everywhere", async () => {
  assert.equal(isStepUpRequired({ code: "STEP_UP_REQUIRED" }), false);
  assert.equal(isStepUpRequired({ code: "MFA_REQUIRED" }), true);
  // Device transports: only known values, deduped, reach the server.
  const created = credentialToJson({ id: "cred-id", response: {
    clientDataJSON: new Uint8Array([1]).buffer,
    attestationObject: new Uint8Array([2]).buffer,
    getTransports: () => ["<script>", "internal", "internal", "usb", 42],
  } }, "create");
  assert.deepEqual(created.response.transports, ["internal", "usb"]);
  // Server list view: same whitelist.
  const api = createApiClient({
    fetchImpl: async () => jsonRes(200, { passkeys: [
      passkeyRow({ transports: ["<script>", "hybrid", "hybrid", "evil"] })] }),
    cookieReader: () => "",
  });
  assert.deepEqual((await api.passkeys())[0].transports, ["hybrid"]);
  // Descriptor transports in excludeCredentials: same whitelist.
  const pk = registrationOptionsToPublicKey({ ...regOptions(),
    excludeCredentials: [{ type: "public-key",
      id: bytesToBase64Url(new Uint8Array(32).fill(3)),
      transports: ["evil", "nfc"] }] });
  assert.deepEqual(pk.excludeCredentials[0].transports, ["nfc"]);
});

test("main wiring: passkey list 401 (not MFA_REQUIRED) re-verifies session", () => {
  const main = read("../src/main.js");
  assert.ok(main.includes('errors.passkeys?.status === 401'),
    "list 401 is noticed");
  assert.ok(main.includes('errors.passkeys?.code !== "MFA_REQUIRED"'),
    "step-up signal never reads as sign-out");
  const at = main.indexOf('errors.passkeys?.status === 401');
  assert.ok(main.slice(at, at + 400).includes("lifecycle.handleUnauthorized()"),
    "dead session re-verified once, shell not left authenticated");
});

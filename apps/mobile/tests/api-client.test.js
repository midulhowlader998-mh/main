import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ApiError, createMobileApiClient, errorText, validateLogin,
  validateRecovery, validateRegister, validateReset, serverFieldError,
} from "../src/api-client.js";
import { resolveApiBase } from "../src/config.js";

const BASE = "https://api.example.com";
function fakeFetch(handler) {
  const calls = [];
  const impl = async (url, opts) => {
    calls.push({ url, opts });
    const { status, body } = await handler(url, opts);
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
  return { impl, calls };
}
const ok = (data, status = 200) => ({ status, body: { data, requestId: "req-1" } });
const fail = (status, code, en, bn, details) => ({
  status,
  body: { error: { code, message: { en, bn }, ...(details ? { details } : {}) }, requestId: "req-2" },
});

test("config: https required, http only for dev loopback/emulator, no credentials/query", () => {
  assert.deepEqual(resolveApiBase("https://api.example.com/"), { ok: true, base: BASE });
  assert.equal(resolveApiBase("").error, "config.apiBaseMissing");
  assert.equal(resolveApiBase("not a url").error, "config.apiBaseInvalid");
  assert.equal(resolveApiBase("https://user:pass@api.example.com").ok, false);
  assert.equal(resolveApiBase("https://api.example.com?x=1").ok, false);
  assert.equal(resolveApiBase("http://api.example.com").error, "config.apiBaseInsecure");
  assert.equal(resolveApiBase("http://127.0.0.1:4000").ok, false);
  assert.deepEqual(resolveApiBase("http://10.0.2.2:4000", { dev: true }),
    { ok: true, base: "http://10.0.2.2:4000" });
  assert.equal(resolveApiBase("http://192.168.1.5:4000", { dev: true }).ok, false);
});

test("invalid base: requests refuse locally, zero network calls, honest bn/en text", async () => {
  const { impl, calls } = fakeFetch(async () => ok({}));
  const api = createMobileApiClient({ base: "http://api.example.com", fetchImpl: impl });
  assert.equal(api.base, null);
  assert.equal(api.configError, "config.apiBaseInsecure");
  await assert.rejects(api.me(), (err) => err instanceof ApiError && err.kind === "config");
  assert.equal(calls.length, 0);
  assert.match(errorText("bn", new ApiError({ kind: "config", code: "config.apiBaseInsecure" })), /https/);
  assert.match(errorText("en", new ApiError({ kind: "config", code: "config.apiBaseInsecure" })), /https/);
});

test("login: real endpoint, cookie credentials, deviceLabel mobile, NO Authorization header", async () => {
  const { impl, calls } = fakeFetch(async () =>
    ok({ accountId: "acct-1", emailVerified: false, expiresAt: "2027-01-01T00:00:00Z" }));
  const api = createMobileApiClient({ base: BASE, fetchImpl: impl });
  const data = await api.login({ email: "a@b.example", password: "correct horse 9" });
  assert.equal(data.accountId, "acct-1");
  assert.equal(data.emailVerified, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${BASE}/api/v1/auth/login`);
  assert.equal(calls[0].opts.method, "POST");
  assert.equal(calls[0].opts.credentials, "include");
  assert.equal(calls[0].opts.headers.authorization, undefined);
  assert.equal(calls[0].opts.headers.Authorization, undefined);
  assert.deepEqual(JSON.parse(calls[0].opts.body),
    { email: "a@b.example", password: "correct horse 9", rememberMe: false, deviceLabel: "mobile" });
});

test("auth endpoints hit the identity contract paths exactly", async () => {
  const seen = [];
  const { impl } = fakeFetch(async (url, opts) => {
    seen.push(`${opts.method} ${url.replace(BASE, "")}`);
    if (url.endsWith("/identity/accounts")) {
      return ok({ accepted: true, emailVerified: false, verificationDelivery: "not_configured" }, 202);
    }
    if (url.endsWith("/auth/recovery")) return ok({ accepted: true, delivery: "not_configured" }, 202);
    if (url.endsWith("/auth/csrf")) return ok({ csrfToken: "csrf-1", required: true });
    return ok({});
  });
  const api = createMobileApiClient({ base: BASE, fetchImpl: impl });
  const reg = await api.register({ email: "a@b.example" });
  assert.equal(reg.accepted, true);
  assert.equal(reg.verificationDelivery, "not_configured");
  assert.equal((await api.requestRecovery({ email: "a@b.example" })).delivery, "not_configured");
  await api.consumeRecovery({ token: "tok", newPassword: "new password 9" });
  await api.verifyEmail({ token: "tok" });
  await api.resendVerification({ email: "a@b.example" });
  await api.me();
  await api.profile();
  await api.logout();
  assert.deepEqual(seen, [
    "POST /api/v1/identity/accounts",
    "POST /api/v1/auth/recovery",
    "POST /api/v1/auth/recovery/consume",
    "POST /api/v1/auth/verify-email",
    "POST /api/v1/auth/verify-email/resend",
    "GET /api/v1/auth/me",
    "GET /api/v1/identity/profile",
    "GET /api/v1/auth/csrf",
    "POST /api/v1/auth/logout",
  ]);
});

test("honest server errors: 401/501 keep code + bn/en verbatim; login codes localized", async () => {
  const { impl } = fakeFetch(async (url) => {
    if (url.endsWith("/auth/me")) return fail(401, "UNAUTHENTICATED", "authentication required", "প্রথমে লগইন করতে হবে");
    if (url.endsWith("/auth/login")) return fail(401, "AUTH_INVALID", "invalid", "ভুল");
    return fail(501, "AUTH_NOT_CONFIGURED", "not configured", "চালু হয়নি");
  });
  const api = createMobileApiClient({ base: BASE, fetchImpl: impl });
  await assert.rejects(api.me(), (err) => {
    assert.equal(err.kind, "http"); assert.equal(err.status, 401);
    assert.equal(errorText("bn", err), "প্রথমে লগইন করতে হবে");
    assert.equal(errorText("en", err), "authentication required");
    return true;
  });
  await assert.rejects(api.login({ email: "a@b.example", password: "x".repeat(10) }), (err) => {
    // Client wording, reveals nothing about whether the account exists.
    assert.equal(errorText("en", err), "Email or password is not correct.");
    assert.ok(errorText("bn", err).length > 0);
    return true;
  });
  await assert.rejects(api.profile(), (err) => err.code === "AUTH_NOT_CONFIGURED" && err.status === 501);
});

test("CSRF: fetched from /auth/csrf body, memory-only, one retry on CSRF_FORBIDDEN", async () => {
  let writeAttempts = 0;
  const { impl, calls } = fakeFetch(async (url, opts) => {
    if (url.endsWith("/auth/csrf")) return ok({ csrfToken: `csrf-${calls.length}`, required: true });
    writeAttempts++;
    if (writeAttempts === 1) return fail(403, "CSRF_FORBIDDEN", "csrf", "csrf");
    return ok({ read: true });
  });
  const api = createMobileApiClient({ base: BASE, fetchImpl: impl });
  const data = await api.notificationsMarkRead("n 1/2");
  assert.deepEqual(data, { read: true });
  const writes = calls.filter((c) => c.url.includes("/notifications/"));
  assert.equal(writes.length, 2);
  assert.ok(writes[0].url.endsWith("/notifications/inbox/n%201%2F2/read"));
  assert.ok(writes[0].opts.headers["x-csrf-token"]);
  assert.notEqual(writes[0].opts.headers["x-csrf-token"], writes[1].opts.headers["x-csrf-token"]);
  for (const c of calls) assert.equal(c.opts.headers.authorization, undefined);
});

test("transport failures: network/timeout/bad_response claim nothing about the server", async () => {
  const net = createMobileApiClient({ base: BASE, fetchImpl: async () => { throw new Error("down"); } });
  await assert.rejects(net.me(), (err) => err.kind === "network");
  assert.match(errorText("en", new ApiError({ kind: "network" })), /Cannot reach/);

  const abort = createMobileApiClient({ base: BASE, fetchImpl: async () => {
    const e = new Error("aborted"); e.name = "AbortError"; throw e;
  } });
  await assert.rejects(abort.me(), (err) => err.kind === "timeout");

  const bad = createMobileApiClient({ base: BASE, fetchImpl: async () => ({
    ok: true, status: 200, json: async () => ({ nope: true }),
  }) });
  await assert.rejects(bad.me(), (err) => err.kind === "bad_response");

  const badList = createMobileApiClient({ base: BASE,
    fetchImpl: fakeFetch(async () => ok({ items: "nope" })).impl });
  await assert.rejects(badList.notificationsInbox(), (err) => err.kind === "bad_response");
  await assert.rejects(badList.learningCourses(), (err) => err.kind === "bad_response");
});

test("request() refuses absolute/other-origin paths (credentials cannot be redirected)", async () => {
  const { impl, calls } = fakeFetch(async () => ok({}));
  const api = createMobileApiClient({ base: BASE, fetchImpl: impl });
  await assert.rejects(api.request("GET", "https://evil.example/api/v1/auth/me"),
    (err) => err.kind === "config");
  await assert.rejects(api.request("GET", "/etc/passwd"), (err) => err.kind === "config");
  assert.equal(calls.length, 0);
});

test("modules(): follows pagination, partial answer is bad_response not partial truth", async () => {
  const page = (names, total) => ok({ modules: names.map((name) => ({ name, wired: true, routes: 1 })),
    pagination: { total } });
  // /health answers are envelope-wrapped by the server app.
  const { impl } = fakeFetch(async (url) =>
    url.includes("offset=0") ? page(["identity", "tenant"], 3) : page(["wallet"], 3));
  const api = createMobileApiClient({ base: BASE, fetchImpl: impl });
  const { records, total } = await api.modules();
  assert.equal(total, 3);
  assert.deepEqual([...records.keys()].sort(), ["identity", "tenant", "wallet"]);

  const short = createMobileApiClient({ base: BASE,
    fetchImpl: fakeFetch(async () => page(["identity"], 5)).impl });
  // Second page repeats the same record: total never reached.
  await assert.rejects(short.modules(), (err) => err.kind === "bad_response");
});

test("validation mirrors web/identity rules incl. age 18-60 and terms", () => {
  assert.deepEqual(validateLogin({ email: " A@B.Example ", password: "x" }).values,
    { email: "a@b.example", password: "x", rememberMe: false });
  assert.equal(validateLogin({ email: "bad", password: "" }).errors.email, "err.email");
  assert.equal(validateLogin({ email: "a@b.example", password: "" }).errors.password, "err.passwordRequired");
  assert.equal(validateLogin({ email: "a@b.example", password: "x".repeat(129) }).errors.password, "err.passwordTooLong");

  const now = new Date("2026-12-20T00:00:00Z");
  const good = validateRegister({
    email: "a@b.example", displayName: "Midul", handle: "Midul_1",
    password: "correct horse 9", dateOfBirth: "2000-01-01",
    termsAccepted: true, termsVersion: "v9-server", locale: "bn",
  }, now);
  assert.deepEqual(good.errors, {});
  assert.equal(good.values.handle, "midul_1");
  // The version is whatever the server issued — never a literal.
  assert.equal(good.values.termsVersion, "v9-server");
  assert.equal(good.values.locale, "bn");

  const young = validateRegister({
    email: "a@b.example", displayName: "Kid", handle: "kid_1",
    password: "correct horse 9", dateOfBirth: "2015-01-01", termsAccepted: true,
  }, now);
  assert.equal(young.errors.dateOfBirth, "err.age");
  const noTerms = validateRegister({
    email: "a@b.example", displayName: "Midul", handle: "midul_1",
    password: "password123", dateOfBirth: "2000-02-30", termsAccepted: false,
  }, now);
  assert.equal(noTerms.errors.termsAccepted, "err.terms");
  // No server-issued version = validation failure, no fallback.
  assert.equal(noTerms.errors.termsVersion, "err.termsVersion");
  assert.equal(noTerms.values.termsVersion, null);
  assert.equal(noTerms.errors.password, "err.passwordWeak");
  assert.equal(noTerms.errors.dateOfBirth, "err.dob");

  assert.equal(validateRecovery({ email: "bad" }).errors.email, "err.email");
  assert.equal(validateReset({ token: "", newPassword: "short" }).errors.token, "err.token");
  assert.equal(serverFieldError(new ApiError({ kind: "http", details: { field: "email" } })), "email");
  assert.equal(serverFieldError(new ApiError({ kind: "http", details: { field: "isAdmin" } })), null);
});

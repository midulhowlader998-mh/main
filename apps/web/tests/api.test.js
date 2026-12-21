import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import {
  ApiError, createApiClient, errorText, normalizeApiBase, serverFieldError,
  validateLogin, validateRecovery, validateRegister, validateReset,
} from "../src/api.js";
import { t } from "../src/i18n.js";
import { createWebServer } from "../server.mjs";

/** Fake fetch recording calls; `handler(url, opts)` returns
 * { status, body } or throws to simulate transport failure. */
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
  status, body: { error: { code, message: { en, bn }, ...(details ? { details } : {}) }, requestId: "req-2" },
});

test("login: posts credentials to the real endpoint, cookie session, no token handling", async () => {
  const { impl, calls } = fakeFetch(async () => ok({ accountId: "acct-1", expiresAt: "2027-01-01T00:00:00Z" }));
  const api = createApiClient({ fetchImpl: impl, cookieReader: () => "__Host-csrf=csrf-abc" });
  const data = await api.login({ email: "a@b.example", password: "correct horse 9" });
  assert.equal(data.accountId, "acct-1");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/v1/auth/login");
  assert.equal(calls[0].opts.method, "POST");
  assert.equal(calls[0].opts.credentials, "include");
  // No label supplied by the caller: the coarse fallback "Web"
  // (steps 11-15 §2.3 — main.js passes deviceLabelFromUserAgent).
  assert.deepEqual(JSON.parse(calls[0].opts.body),
    { email: "a@b.example", password: "correct horse 9", rememberMe: false, deviceLabel: "Web" });
});

test("register/recovery/reset/me/profile hit the identity contract paths", async () => {
  const seen = [];
  const { impl } = fakeFetch(async (url, opts) => {
    seen.push(`${opts.method} ${url}`);
    if (url.endsWith("/identity/accounts")) return ok({ accountId: "a1", handle: "h_x", emailVerified: false, verificationDelivery: "not_configured" }, 201);
    if (url.endsWith("/auth/recovery")) return ok({ accepted: true, delivery: "not_configured" }, 202);
    return ok({});
  });
  const api = createApiClient({ fetchImpl: impl, cookieReader: () => "" });
  const reg = await api.register({ email: "a@b.example" });
  assert.equal(reg.verificationDelivery, "not_configured");
  assert.equal((await api.requestRecovery({ email: "a@b.example" })).delivery, "not_configured");
  await api.consumeRecovery({ token: "tok", newPassword: "new password 9" });
  await api.me();
  await api.profile();
  assert.deepEqual(seen, [
    "POST /api/v1/identity/accounts",
    "POST /api/v1/auth/recovery",
    "POST /api/v1/auth/recovery/consume",
    "GET /api/v1/auth/me",
    "GET /api/v1/identity/profile",
  ]);
});

test("honest server errors: 501/401 keep code + bn/en message verbatim", async () => {
  const { impl } = fakeFetch(async (url) => url.endsWith("/auth/me")
    ? fail(401, "UNAUTHENTICATED", "authentication required", "প্রথমে লগইন করতে হবে")
    : fail(501, "AUTH_NOT_CONFIGURED",
        "authentication is not configured on this server yet; no session can be issued or verified",
        "এই সার্ভারে এখনো লগইন ব্যবস্থা চালু হয়নি; কোনো সেশন দেওয়া বা যাচাই করা যাচ্ছে না"));
  const api = createApiClient({ fetchImpl: impl, cookieReader: () => "" });
  await assert.rejects(api.me(), (err) => {
    assert.ok(err instanceof ApiError);
    assert.equal(err.kind, "http");
    assert.equal(err.status, 401);
    assert.equal(err.code, "UNAUTHENTICATED");
    assert.equal(errorText("bn", err), "প্রথমে লগইন করতে হবে");
    assert.equal(errorText("en", err), "authentication required");
    return true;
  });
  await assert.rejects(api.login({ email: "a@b.example", password: "x".repeat(10) }), (err) => {
    assert.equal(err.status, 501);
    assert.equal(err.code, "AUTH_NOT_CONFIGURED");
    assert.match(errorText("bn", err), /চালু হয়নি/);
    assert.match(errorText("en", err), /not configured/);
    return true;
  });
});

test("transport failures claim nothing: network, timeout, bad response", async () => {
  const net = createApiClient({ fetchImpl: async () => { throw new TypeError("fetch failed"); }, cookieReader: () => "" });
  await assert.rejects(net.me(), (err) => err.kind === "network" && errorText("bn", err) === t("bn", "err.network"));

  const slow = createApiClient({
    fetchImpl: (url, opts) => new Promise((_, reject) =>
      opts.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })))),
    cookieReader: () => "", timeoutMs: 10,
  });
  await assert.rejects(slow.me(), (err) => err.kind === "timeout" && errorText("en", err) === t("en", "err.timeout"));

  const garbage = createApiClient({
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => { throw new Error("not json"); } }),
    cookieReader: () => "",
  });
  await assert.rejects(garbage.me(), (err) => err.kind === "bad_response");

  const noEnvelope = createApiClient({
    fetchImpl: async () => ({ ok: false, status: 502, json: async () => "<html>bad gateway</html>" }),
    cookieReader: () => "",
  });
  await assert.rejects(noEnvelope.me(), (err) => err.kind === "bad_response" && err.status === 502);
});

test("logout sends the session-bound CSRF token (cookie, else /auth/csrf)", async () => {
  const withCookie = fakeFetch(async () => ok({ ok: true }));
  const api1 = createApiClient({ fetchImpl: withCookie.impl, cookieReader: () => "__Host-csrf=tok-cookie" });
  await api1.logout();
  assert.equal(withCookie.calls[0].opts.headers["x-csrf-token"], "tok-cookie");

  const split = fakeFetch(async (url) => url.endsWith("/auth/csrf")
    ? ok({ csrfToken: "tok-fetched", required: true }) : ok({ ok: true }));
  const api2 = createApiClient({ fetchImpl: split.impl, cookieReader: () => "" });
  await api2.logout();
  assert.deepEqual(split.calls.map((c) => c.url), ["/api/v1/auth/csrf", "/api/v1/auth/logout"]);
  assert.equal(split.calls[1].opts.headers["x-csrf-token"], "tok-fetched");
});

test("api base: same-origin default, http(s) only, no trailing slash", () => {
  assert.equal(normalizeApiBase(""), "");
  assert.equal(normalizeApiBase(undefined), "");
  assert.equal(normalizeApiBase("https://api.example.com/"), "https://api.example.com");
  assert.equal(normalizeApiBase("http://127.0.0.1:4000"), "http://127.0.0.1:4000");
  assert.equal(normalizeApiBase("javascript:alert(1)"), "");
  assert.equal(normalizeApiBase("not a url"), "");
});

test("validation mirrors the server rules (identity/validation.ts)", () => {
  assert.deepEqual(validateLogin({ email: " A@B.example ", password: "x" }).errors, {});
  assert.equal(validateLogin({ email: "nope", password: "" }).errors.email, "err.email");
  assert.equal(validateLogin({ email: "a@b.example", password: "" }).errors.password, "err.passwordRequired");

  const now = new Date("2026-12-20T00:00:00Z");
  const good = validateRegister({
    email: "a@b.example", displayName: "Midul", handle: "Midul_H",
    phone: "+880 1712-345678", dateOfBirth: "2000-01-15", password: "correct horse 9", locale: "bn",
  }, now);
  assert.deepEqual(good.errors, {});
  assert.equal(good.values.handle, "midul_h");
  assert.equal(good.values.phone, "+8801712345678");

  const bad = validateRegister({
    email: "nope", displayName: "", handle: "9bad", phone: "017123",
    dateOfBirth: "2015-06-01", password: "short",
  }, now);
  assert.equal(bad.errors.email, "err.email");
  assert.equal(bad.errors.displayName, "err.displayName");
  assert.equal(bad.errors.handle, "err.handle");
  assert.equal(bad.errors.phone, "err.phone");
  assert.equal(bad.errors.dateOfBirth, "err.age");
  assert.equal(bad.errors.password, "err.password");
  assert.equal(validateRegister({ email: "a@b.example", displayName: "X", handle: "x_y",
    dateOfBirth: "2000-02-30", password: "password123" }, now).errors.dateOfBirth, "err.dob");
  assert.equal(validateRegister({ email: "a@b.example", displayName: "X", handle: "x_y",
    dateOfBirth: "2000-01-01", password: "password123" }, now).errors.password, "err.passwordWeak");
  // Optional phone omitted from payload entirely, never sent as "".
  const noPhone = validateRegister({ email: "a@b.example", displayName: "X", handle: "x_y",
    phone: "", dateOfBirth: "2000-01-01", password: "correct horse 9" }, now);
  assert.deepEqual(noPhone.errors, {});
  assert.ok(!("phone" in noPhone.values));

  assert.equal(validateRecovery({ email: "nope" }).errors.email, "err.email");
  assert.equal(validateReset({ token: "", newPassword: "correct horse 9" }).errors.token, "err.token");
  assert.deepEqual(validateReset({ token: "tok", newPassword: "correct horse 9" }).errors, {});
});

test("serverFieldError maps details.field only for rendered fields", async () => {
  const { impl } = fakeFetch(async () =>
    fail(400, "VALIDATION_ERROR", "The request data is invalid.", "অনুরোধের তথ্য সঠিক নয়।", { field: "handle" }));
  const api = createApiClient({ fetchImpl: impl, cookieReader: () => "" });
  const err = await api.register({}).catch((e) => e);
  assert.equal(serverFieldError(err), "handle");
  assert.equal(serverFieldError(new ApiError({ kind: "network" })), null);
});

test("dev proxy: /api forwarded with cookies, API-down is honest 502 envelope", async (t2) => {
  const upstream = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      res.writeHead(501, { "content-type": "application/json", "set-cookie": "__Host-session=abc; HttpOnly; Secure; Path=/" });
      res.end(JSON.stringify({ echo: { method: req.method, url: req.url, cookie: req.headers.cookie ?? null, origin: req.headers.origin ?? null, body } }));
    });
  });
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  const apiOrigin = `http://127.0.0.1:${upstream.address().port}`;
  const web = await createWebServer({ apiOrigin });
  await new Promise((r) => web.listen(0, "127.0.0.1", r));
  t2.after(() => { web.close(); upstream.close(); });
  const base = `http://127.0.0.1:${web.address().port}`;

  const res = await fetch(`${base}/api/v1/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: "__Host-session=xyz", origin: base },
    body: JSON.stringify({ email: "a@b.example" }),
  });
  assert.equal(res.status, 501, "upstream status passed through, not masked");
  assert.match(res.headers.get("set-cookie") ?? "", /__Host-session=abc/);
  const echo = (await res.json()).echo;
  assert.equal(echo.url, "/api/v1/auth/login");
  assert.equal(echo.cookie, "__Host-session=xyz");
  assert.equal(echo.origin, apiOrigin, "origin presented as API origin for its CSRF check");
  assert.match(echo.body, /a@b\.example/);

  const page = await fetch(`${base}/`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /id="app"/);

  const dead = await createWebServer({ apiOrigin: "http://127.0.0.1:1" });
  await new Promise((r) => dead.listen(0, "127.0.0.1", r));
  t2.after(() => dead.close());
  const down = await fetch(`http://127.0.0.1:${dead.address().port}/api/v1/auth/me`);
  assert.equal(down.status, 502);
  const downBody = await down.json();
  assert.equal(downBody.error.code, "API_UNREACHABLE");
  assert.ok(downBody.error.message.bn && downBody.error.message.en);
});

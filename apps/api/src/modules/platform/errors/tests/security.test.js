// Step 165 Security: leak, fake-message, existence-oracle and
// permission attacks against the error-message module. Every attack
// must fail; a pass here means the attack was blocked.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  CORE_ERROR_CATALOG, validateCatalogEntry,
  createErrorService, createErrorRoutes,
} from "../index.js";

const admin = { accountId: "a1", role: "platform_admin" };
const base = { httpStatus: 400, category: "validation", retryable: false };

test("attack: message leaking table/path/SQL/secret/stack rejected", () => {
  const leaks = [
    "error_catalog টেবিলে সমস্যা হয়েছে",
    "failed at /home/app/server.js line 9",
    "SELECT * FROM users WHERE id = 1",
    "token=supersecretvalue123",
    "at handler (/srv/app.js:10:5)",
    "কাজটি সফলভাবে হয়েছে", // success claim inside an error
  ];
  for (const [i, message] of leaks.entries()) {
    const entry = { ...base, code: `LEAK_${i}`, messages: {
      bn: { title: "সমস্যা", message, guidance: "আবার চেষ্টা করুন।" },
      en: { title: "Problem", message: "A problem happened.",
        guidance: "Try again." } } };
    assert.ok(validateCatalogEntry(entry).length > 0, message);
    assert.throws(() => createErrorService().register(entry),
      (e) => e.code === "VALIDATION_FAILED", message);
  }
});

test("attack: thrown driver error internals never reach the envelope", () => {
  const svc = createErrorService();
  const driver = new Error(
    "SELECT password_hash FROM users; connect ECONNREFUSED /home/db");
  driver.code = "28P01";
  driver.details = { passwordHash: "abc", tenantId: "other-tenant",
    email: "victim@example.com", hint: "x".repeat(500) };
  const { status, body } = svc.envelopeFromError(driver);
  assert.equal(status, 500);
  assert.equal(body.error.code, "UNKNOWN_ERROR");
  const text = JSON.stringify(body);
  for (const leak of ["SELECT", "password", "ECONNREFUSED", "/home",
                      "victim@example.com", "other-tenant"])
    assert.equal(text.includes(leak), false, leak);
});

test("attack: details scrub drops secrets/PII, keeps safe validation info", () => {
  const svc = createErrorService();
  const { body } = svc.envelope({ code: "VALIDATION_FAILED", details: {
    limit: 5, apiKey: "sk-live-123456789", session: "abc",
    note: "Bearer abcdefgh12345678", nested: { otp: "123456", page: 2 } } });
  assert.deepEqual(body.error.details, { limit: 5, nested: { page: 2 } });
});

test("attack: account existence oracle — same message either way", () => {
  const svc = createErrorService();
  // Wrong password and unknown account both use INVALID_CREDENTIALS;
  // the catalog has no "account not found" style code to leak with.
  const codes = svc.codes();
  assert.equal(codes.some((c) => /ACCOUNT_NOT_FOUND|USER_NOT_FOUND|EMAIL_NOT/.test(c)), false);
  const msg = svc.lookup("INVALID_CREDENTIALS");
  assert.doesNotMatch(msg.message.en, /not found|does not exist|no account/i);
  assert.doesNotMatch(msg.message.bn, /হিসাব নেই|পাওয়া যায়নি/);
  // Other tenant's object and missing object are the same NOT_FOUND.
  assert.equal(svc.envelope({ code: "NOT_FOUND" }).status, 404);
});

test("attack: fake message cannot be planted — no write route", async () => {
  const handle = createErrorRoutes(createErrorService());
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    const res = await handle({ method,
      path: "/api/admin/errors/catalog", actor: admin });
    assert.equal(res.status, 405, method);
  }
  const before = await handle({ method: "GET",
    path: "/api/admin/errors/catalog", actor: admin });
  assert.equal(before.body.data.count, 26);
});

test("attack: catalog not readable by member/anon/role-spoofing query", async () => {
  const handle = createErrorRoutes(createErrorService());
  for (const actor of [undefined, null, {},
      { accountId: "u1", role: "member" },
      { accountId: "u2", role: "tenant_admin" }]) {
    const res = await handle({ method: "GET",
      path: "/api/admin/errors/catalog", actor,
      query: { role: "platform_admin", tenantId: "t1" } });
    assert.ok([401, 403].includes(res.status), JSON.stringify(actor));
    assert.equal(JSON.stringify(res.body).includes("entries"), false);
  }
});

test("attack: retryAfter/retry flags cannot be faked onto non-retryable", () => {
  const svc = createErrorService();
  const { body } = svc.envelope({ code: "PERMISSION_DENIED",
    retryAfterSeconds: 5 });
  assert.equal(body.error.retryable, false);
  assert.equal("retryAfterSeconds" in body.error, false);
  const capped = svc.envelope({ code: "RATE_LIMITED",
    retryAfterSeconds: 99999999 });
  assert.equal(capped.body.error.retryAfterSeconds, 86400);
});

test("catalog itself: no message contains internals or success claims", () => {
  const text = JSON.stringify(CORE_ERROR_CATALOG);
  for (const leak of ["/home/", "node:internal", "SELECT ", "error_catalog",
                      "successfully", "সফলভাবে"])
    assert.equal(text.includes(leak), false, leak);
});

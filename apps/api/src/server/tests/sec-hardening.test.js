import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createApp } from "../app.js";
import { toHttpError, HttpError } from "../errors.js";
import { isAuthSensitive } from "../rate-limit.js";

// SEC-20: module code is not imported unless explicitly opted in.
test("SEC-20: createApp does not import module code by default", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "main-sec20-"));
  try {
    await mkdir(path.join(dir, "evil"));
    await writeFile(path.join(dir, "evil", "index.js"),
      "globalThis.__sec20Imported = true; export const x = 1;\n");
    delete globalThis.__sec20Imported;
    const app = await createApp({ modulesDir: dir });
    assert.equal(globalThis.__sec20Imported, undefined);
    const summary = app.registry.summary();
    assert.equal(summary.loaded, 0);
    assert.equal(summary.notLoaded, 1);
    await app.close();
    // Opt-in still loads (load-health probe).
    const probe = await createApp({ modulesDir: dir, loadModuleCode: true });
    assert.equal(globalThis.__sec20Imported, true);
    assert.equal(probe.registry.summary().loaded, 1);
    await probe.close();
    delete globalThis.__sec20Imported;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// SEC-32: full header set on API responses; HSTS only when secure.
test("SEC-32: API headers include CSP/Permissions-Policy; HSTS gated on secure", async () => {
  const plain = await createApp({ loadModuleCode: false, session: { secure: false } });
  const { port } = await plain.start(0);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`);
    assert.match(res.headers.get("content-security-policy"), /default-src 'none'/);
    assert.match(res.headers.get("content-security-policy"), /frame-ancestors 'none'/);
    assert.match(res.headers.get("permissions-policy"), /camera=\(\)/);
    assert.equal(res.headers.get("strict-transport-security"), null);
    const opt = await fetch(`http://127.0.0.1:${port}/health`, { method: "OPTIONS" });
    assert.match(opt.headers.get("content-security-policy"), /default-src 'none'/);
  } finally { await plain.close(); }

  const secure = await createApp({ loadModuleCode: false });
  const addr = await secure.start(0);
  try {
    const res = await fetch(`http://127.0.0.1:${addr.port}/health`);
    assert.match(res.headers.get("strict-transport-security"), /max-age=31536000/);
  } finally { await secure.close(); }
});

// SEC-28: thrown objects are not trusted.
test("SEC-28: toHttpError scrubs status/code/message/details", () => {
  // 5xx with internals collapses to plain INTERNAL.
  const dbErr = toHttpError({
    status: 500, code: "DB_ERROR",
    message: "SELECT * FROM users WHERE password='x' at /home/app/db.js:1",
    details: { sql: "SELECT 1" },
  });
  assert.equal(dbErr.status, 500);
  assert.equal(dbErr.code, "INTERNAL");
  assert.ok(!dbErr.message.includes("SELECT"));

  // Bad code shape -> INTERNAL.
  assert.equal(toHttpError({ status: 400, code: "bad code!", message: "x" }).code,
    "INTERNAL");

  // 4xx keeps code + safe message; sensitive details dropped,
  // safe validation detail survives.
  const e = toHttpError({
    status: 409, code: "PAYMENT_AMOUNT_MISMATCH",
    message: "amount mismatch",
    details: {
      paymentIntentId: "pay_1", expectedMinor: 5000, receivedMinor: 1,
      webhookSecret: "abc", nested: { passwordHash: "h", field: "amount" },
      contact: "a@b.com",
    },
  });
  assert.equal(e.status, 409);
  assert.equal(e.code, "PAYMENT_AMOUNT_MISMATCH");
  assert.deepEqual(e.details, { paymentIntentId: "pay_1", nested: { field: "amount" } });

  // Leaky 4xx message replaced.
  const leaky = toHttpError({
    status: 400, code: "VALIDATION",
    message: "api_key=sk-abcdefgh12345678 invalid",
  });
  assert.ok(!leaky.message.includes("sk-"));

  // 503 not-configured family keeps its code, generic message.
  const nc = toHttpError({
    status: 503, code: "AI_PROVIDER_NOT_CONFIGURED",
    message: "provider at https://internal.example with secret xyz",
  });
  assert.equal(nc.status, 503);
  assert.equal(nc.code, "AI_PROVIDER_NOT_CONFIGURED");
  assert.ok(!nc.message.includes("internal.example"));

  // Our own HttpError details are scrubbed too.
  const own = toHttpError(new HttpError(400, "BAD_REQUEST", "bad", "খারাপ",
    { field: "name", token: "abc" }));
  assert.deepEqual(own.details, { field: "name" });
});

// SEC-25: join route is in the strict IP bucket.
test("SEC-25: community join is auth-sensitive for rate limiting", () => {
  assert.equal(isAuthSensitive("POST", "/api/v1/community/groups/g1/join"), true);
  assert.equal(isAuthSensitive("GET", "/api/v1/community/groups/g1/join"), false);
  assert.equal(isAuthSensitive("POST", "/api/v1/community/groups"), false);
});

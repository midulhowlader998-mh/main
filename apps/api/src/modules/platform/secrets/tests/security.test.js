// Step 200 Security: direct-API attacks, role/tenant spoofing,
// value-in-request, log/error/screen leakage, code-history leak
// scan, leaked-key rotation, abuse rate limit.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createSecretsService } from "../service.js";
import { createSecretsRoutes } from "../routes.js";

const admin = { accountId: "admin-1", role: "platform_admin" };
const auditor = { accountId: "sec-1", role: "security_auditor" };
const V1 = "fake-alpha-value-0001";
const V2 = "fake-bravo-value-0002";
const REF = "vault://production/payments/PAYMENT_API_KEY";

function harness(over = {}) {
  const vault = new Map();
  const put = (ref, version, value) => {
    const e = vault.get(ref)
      ?? { current: null, values: new Map(), valid: new Set() };
    e.values.set(version, value);
    e.valid.add(version);
    e.current = version;
    vault.set(ref, e);
  };
  const service = createSecretsService({
    definitions: [{ name: "PAYMENT_API_KEY", service: "payments",
      environments: ["production", "staging"],
      consumers: ["payments", "webhooks"] }],
    vaultPort: over.vaultPort === null ? null : {
      async describe(ref) {
        const e = vault.get(ref);
        return e?.current
          ? { present: true, version: e.current }
          : { present: false, version: null };
      },
      async read(ref) {
        const e = vault.get(ref);
        return e?.current
          ? { value: e.values.get(e.current), version: e.current }
          : { value: "", version: null };
      },
      async verify(ref, v) { return vault.get(ref)?.valid.has(v) ?? false; },
      async revoke(ref, v) { vault.get(ref)?.valid.delete(v); },
      async isValid(ref, v) { return vault.get(ref)?.valid.has(v) ?? false; },
    },
    consumerPort: { async reloadModule({ module, version }) {
      return { module, version, selfCheck: "passed" };
    } },
    auditPort: { async record() {} },
  });
  service.registerReference(admin,
    { name: "PAYMENT_API_KEY", environment: "production", vaultRef: REF });
  return { service, put, handle: createSecretsRoutes(service) };
}

test("200: no role can read a value through the API surface", async () => {
  const { put, handle } = harness();
  put(REF, "v1", V1);
  for (const actor of [admin, auditor,
    { accountId: "d", role: "developer" },
    { accountId: "t", role: "tenant_admin" }, null]) {
    for (const path of ["/api/admin/secrets/status",
      "/api/admin/secrets/rotate", "/api/admin/secrets/value",
      "/api/admin/secrets/PAYMENT_API_KEY"]) {
      const r = await handle({ method: "GET", path, actor });
      assert.equal(JSON.stringify(r.body).includes(V1), false, path);
    }
  }
});

test("200: body/query role and tenant spoofing are ignored", async () => {
  const { put, handle } = harness();
  put(REF, "v1", V1);
  const r = await handle({ method: "POST",
    path: "/api/admin/secrets/rotate",
    actor: { accountId: "dev-1", role: "developer" },
    body: { name: "PAYMENT_API_KEY", environment: "production",
      role: "platform_admin", tenantId: "platform" },
    query: { role: "platform_admin" } });
  assert.equal(r.status, 403);
});

test("200: a value in the request is rejected, never accepted/logged", async () => {
  const { service, put, handle } = harness();
  put(REF, "v1", V1);
  for (const body of [
    { name: "PAYMENT_API_KEY", environment: "production", value: V2 },
    { name: "PAYMENT_API_KEY", environment: "production",
      nested: { apiKey: V2 } },
    { name: "PAYMENT_API_KEY", environment: "production", token: V2 },
  ]) {
    const r = await handle({ method: "POST",
      path: "/api/admin/secrets/rotate", actor: admin, body });
    assert.equal(r.status, 400);
    assert.equal(r.body.error.code, "SECRET_VALUE_IN_REQUEST");
    assert.equal(JSON.stringify(r.body).includes(V2), false);
  }
  const log = service.recentAccess(admin, { limit: 20 });
  assert.equal(JSON.stringify(log).includes(V2), false);
});

test("200: leak scan finds patterns + exact value, reports labels only", async () => {
  const { service, put } = harness();
  put(REF, "v1", V1);
  const docs = [
    { path: "src/a.js", text: `const k = "${V1}";` },
    { path: "src/b.js",
      // built dynamically so this fixture itself is not a finding
      text: `${"-".repeat(5)}BEGIN PRIVATE KEY${"-".repeat(5)}\nabc` },
    { path: "src/c.js", text: "Authorization: Bearer abcdef0123456789xyz" },
    { path: "src/d.js",
      text: 'const cfg = { password: "hunter2-hunter2" };' },
    { path: "src/e.js",
      text: "postgres://app:s3cret-pass@db.internal:5432/main" },
    { path: "src/f.js",
      text: 'api_key: "example-placeholder-value"' },
    { path: "src/g.js", text: "const x = process.env.PAYMENT_API_KEY;" },
  ];
  const result = await service.scanForLeaks(auditor, { documents: docs });
  const byPath = Object.fromEntries(
    result.findings.map((f) => [f.path, f.label]));
  assert.equal(byPath["src/a.js"], "exact_current_secret");
  assert.equal(byPath["src/b.js"], "private_key_block");
  assert.equal(byPath["src/c.js"], "bearer_token");
  assert.equal(byPath["src/d.js"], "password_assignment");
  assert.equal(byPath["src/e.js"], "connection_string_with_password");
  assert.equal(byPath["src/f.js"], undefined); // placeholder is not a leak
  assert.equal(byPath["src/g.js"], undefined); // env reference is fine
  const serialized = JSON.stringify(result);
  for (const leaked of [V1, "hunter2", "s3cret-pass", "abcdef0123456789"]) {
    assert.equal(serialized.includes(leaked), false);
  }
  assert.equal(result.clean, false);
});

test("200: scan without vault is incomplete, never claimed clean", async () => {
  const { service } = harness({ vaultPort: null });
  const result = await service.scanForLeaks(auditor,
    { documents: [{ path: "a.js", text: "const x = 1;" }] });
  assert.equal(result.incomplete, true);
  assert.equal(result.clean, false);
  await assert.rejects(service.scanForLeaks(
    { accountId: "d", role: "developer" },
    { documents: [{ path: "a.js", text: "x" }] }),
    (e) => e.code === "FORBIDDEN");
});

test("200: this module's own source scans clean of exact/pattern leaks", async () => {
  const { service, put } = harness();
  put(REF, "v1", V1);
  const dir = new URL("../", import.meta.url);
  const documents = readdirSync(dir)
    .filter((f) => f.endsWith(".js"))
    .map((f) => ({ path: f,
      text: readFileSync(new URL(f, dir), "utf8") }));
  assert.ok(documents.length >= 5);
  const result = await service.scanForLeaks(auditor, { documents });
  assert.deepEqual(result.findings, []);
});

test("200: redact strips exact values and patterns from log text", async () => {
  const { service, put } = harness();
  put(REF, "v1", V1);
  const out = await service.redact(
    `charge failed key=${V1} Authorization: Bearer abcdef0123456789xyz`);
  assert.equal(out.includes(V1), false);
  assert.equal(out.includes("abcdef0123456789"), false);
  assert.match(out, /\[REDACTED\]/);
});

test("200: leaked-key emergency rotation kills the old version", async () => {
  const { service, put } = harness();
  put(REF, "v1", V1);
  await service.status(admin);
  put(REF, "v2", V2);
  const result = await service.rotate(admin,
    { name: "PAYMENT_API_KEY", environment: "production",
      emergency: true });
  assert.equal(result.state, "completed");
  assert.equal(result.oldRevoked, true);
  assert.throws(() => service.checkPresentedVersion(
    { name: "PAYMENT_API_KEY", environment: "production", version: "v1" }),
    (e) => e.code === "OLD_VERSION_REJECTED");
});

test("200: rotate abuse is rate-limited per actor", async () => {
  const { service, put } = harness();
  put(REF, "v1", V1);
  await service.status(admin);
  // Each rotation needs a fresh version; 10 allowed, 11th limited.
  for (let i = 2; i <= 11; i += 1) {
    put(REF, `v${i}`, `fake-value-${i}-xxxx`);
    const r = await service.rotate(admin,
      { name: "PAYMENT_API_KEY", environment: "production" });
    assert.equal(r.state, "completed");
  }
  put(REF, "v12", "fake-value-12-xxxx");
  await assert.rejects(service.rotate(admin,
    { name: "PAYMENT_API_KEY", environment: "production" }),
    (e) => e.code === "RATE_LIMITED");
});

test("200: idempotency-key reuse with different payload conflicts", async () => {
  const { service, put } = harness();
  put(REF, "v1", V1);
  await service.status(admin);
  put(REF, "v2", V2);
  await service.rotate(admin, { name: "PAYMENT_API_KEY",
    environment: "production", idempotencyKey: "rotate-key-1" });
  await assert.rejects(service.rotate(admin, { name: "PAYMENT_API_KEY",
    environment: "production", emergency: true,
    idempotencyKey: "rotate-key-1" }),
    (e) => e.code === "IDEMPOTENCY_CONFLICT");
});

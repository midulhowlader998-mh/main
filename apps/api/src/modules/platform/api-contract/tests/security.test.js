import { test } from "node:test";
import assert from "node:assert/strict";
import { validateContract, validateResponse } from "../contract.js";
import { createApiContractService } from "../service.js";
import { createApiContractRoutes } from "../routes.js";

const dev = { id: "dev-1", role: "developer" };
const qaA = { id: "qa-a", role: "qa", tenantId: "tenant-a" };
const qaB = { id: "qa-b", role: "qa", tenantId: "tenant-b" };
const admin = { id: "admin-1", role: "platform_admin" };
const member = { id: "m-1", role: "member", tenantId: "tenant-a" };

const base = () => ({
  version: "1.0.0", reason: "প্রথম চুক্তি, নিরাপত্তা পরীক্ষার জন্য",
  endpoints: [{
    method: "GET", path: "/api/widgets", permission: "authenticated",
    summary: { bn: "তালিকা", en: "List" }, requestFields: [],
    responseFields: [{ name: "id", type: "string", required: true }],
    errorCodes: ["NOT_FOUND"], paginated: true,
  }],
});
const published = () => {
  const s = createApiContractService();
  s.registerVersion(dev, base());
  s.recordTestResult(qaA, { version: "1.0.0", passed: 3, failed: 0 });
  s.publish(dev, "1.0.0");
  return s;
};

test("175 secret/internal fields cannot enter a response contract", () => {
  for (const name of ["password", "accessToken", "api_key", "sessionId",
      "password_hash", "internalNote", "otp"]) {
    const c = base();
    c.endpoints[0].responseFields.push(
      { name, type: "string", required: false });
    assert.ok(validateContract(c)
      .some((i) => i.includes("secret_field_in_response")), name);
  }
  const s = createApiContractService();
  const c = base();
  c.endpoints[0].responseFields.push(
    { name: "token", type: "string", required: false });
  assert.throws(() => s.registerVersion(dev, c), /VALIDATION_FAILED/);
});

test("175 personal field needs stated purpose; response leak caught live", () => {
  const c = base();
  c.endpoints[0].responseFields.push(
    { name: "email", type: "string", required: false });
  assert.ok(validateContract(c)
    .some((i) => i.includes("personal_field_without_purpose")));
  c.endpoints[0].responseFields[1].purpose =
    { bn: "নিজের হিসাবের ইমেইল দেখানো", en: "Show own account email" };
  assert.deepEqual(validateContract(c), []);
  // Even if a handler tried to ship internals, the contract test fails.
  const issues = validateResponse(base(), "GET", "/api/widgets", {
    data: [{ id: "w1", tenantId: "tenant-b", password_hash: "x" }],
    page: { limit: 10, offset: 0, total: 1 }, requestId: "r",
  });
  assert.ok(issues.some((i) => i.includes("undeclared_field:tenantId")));
  assert.ok(issues.some((i) => i.includes("secret_field:password_hash")));
});

test("175 no path outside the contract is advertised or accepted", async () => {
  const s = published();
  const doc = s.openApiDocument();
  assert.deepEqual(Object.keys(doc.paths), ["/api/widgets"]);
  assert.ok(!JSON.stringify(doc).includes("password"));
  const handle = createApiContractRoutes(s);
  for (const path of ["/api/developer/api-contract/versions/1.0.0/delete",
      "/api/admin/api-contract", "/api/openapi.json/../versions"])
    assert.equal((await handle({ method: "POST", path,
      actor: admin, body: {} })).status, 404, path);
  // No write route into the published document itself.
  assert.equal((await handle({ method: "PUT", path: "/api/openapi.json",
    actor: admin, body: { paths: {} } })).status, 405);
});

test("175 big response cannot drain data: page cap enforced", () => {
  const rows = Array.from({ length: 1000 },
    (_, i) => ({ id: `w${i}` }));
  const issues = validateResponse(base(), "GET", "/api/widgets", {
    data: rows, page: { limit: 1000, offset: 0, total: 1000 },
    requestId: "r",
  });
  assert.ok(issues.some((i) => i.includes("limit_out_of_range")));
  assert.ok(issues.some((i) => i.includes("more_rows_than_limit")));
});

test("175 old superseded version cannot be re-published", () => {
  const s = published();
  const v2 = base(); v2.version = "1.1.0";
  v2.reason = "নতুন ঐচ্ছিক ক্ষেত্রসহ হালনাগাদ";
  v2.endpoints[0].responseFields.push(
    { name: "title", type: "string", required: false });
  s.registerVersion(dev, v2);
  s.recordTestResult(qaA, { version: "1.1.0", passed: 4, failed: 0 });
  s.publish(dev, "1.1.0");
  assert.throws(() => s.publish(dev, "1.0.0"),
    (e) => e.details.issues
      .includes("superseded_version_cannot_republish"));
  assert.equal(s.openApiDocument().info.version, "1.1.0");
});

test("175 tenant isolation on test results; forged tenant refused", () => {
  const s = published();
  s.recordTestResult(qaB, { version: "1.0.0", passed: 2, failed: 1 });
  assert.equal(s.listTestResults(qaA).length, 1);
  assert.equal(s.listTestResults(qaA)[0].tenantId, "tenant-a");
  assert.equal(s.listTestResults(qaB).length, 1);
  assert.equal(s.listTestResults(admin).length, 2);
  assert.throws(() => s.recordTestResult(qaA,
    { version: "1.0.0", passed: 1, failed: 0, tenantId: "tenant-b" }),
    /FORBIDDEN/);
  assert.throws(() => s.listTestResults(member), /FORBIDDEN/);
});

test("175 roles: member/qa cannot write contract, dev cannot fake QA", () => {
  const s = createApiContractService();
  assert.throws(() => s.registerVersion(member, base()), /FORBIDDEN/);
  assert.throws(() => s.registerVersion(qaA, base()), /FORBIDDEN/);
  assert.throws(() => s.registerVersion(null, base()), /UNAUTHORIZED/);
  s.registerVersion(dev, base());
  // Developer cannot record the passing run that unblocks own publish.
  assert.throws(() => s.recordTestResult(dev,
    { version: "1.0.0", passed: 9, failed: 0 }), /FORBIDDEN/);
  assert.throws(() => s.publish(dev, "1.0.0"), /PUBLISH_BLOCKED/);
  assert.throws(() => s.publish(qaA, "1.0.0"), /FORBIDDEN/);
});

test("175 failure notes capped and secret-shaped notes dropped; audit", () => {
  const s = createApiContractService();
  s.registerVersion(dev, base());
  const r = s.recordTestResult(qaA, { version: "1.0.0", passed: 0,
    failed: 60,
    failures: [...Array.from({ length: 60 }, (_, i) => `fail-${i}`),
      "token=abc123", "Bearer xyz"] });
  assert.ok(r.failures.length <= 50);
  assert.ok(!r.failures.some((f) => /token|bearer/i.test(f)));
  const audit = s.auditLog(admin);
  assert.deepEqual(audit.map((a) => a.action),
    ["contract.register", "contract.test_result"]);
  assert.throws(() => s.auditLog(dev), /FORBIDDEN/);
});

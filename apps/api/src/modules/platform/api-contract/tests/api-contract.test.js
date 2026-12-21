import { test } from "node:test";
import assert from "node:assert/strict";
import {
  validateContract, diffContracts, validateRequest, validateResponse,
  validateErrorResponse, projectForScreen, toOpenApi,
} from "../contract.js";
import { createApiContractService } from "../service.js";
import { createApiContractRoutes } from "../routes.js";
import { docsScreen, testResultsScreen } from "../screen.js";

const dev = { id: "dev-1", role: "developer" };
const qa = { id: "qa-1", role: "qa", tenantId: "tenant-a" };
const admin = { id: "admin-1", role: "platform_admin" };
const member = { id: "m-1", role: "member", tenantId: "tenant-a" };

const contractV1 = () => ({
  version: "1.0.0",
  reason: "প্রথম প্রকাশিত চুক্তি, মূল পথগুলোসহ",
  endpoints: [{
    method: "GET", path: "/api/widgets", permission: "authenticated",
    summary: { bn: "উইজেটের তালিকা", en: "List widgets" },
    requestFields: [],
    responseFields: [
      { name: "id", type: "string", required: true },
      { name: "title", type: "string", required: true, maxLength: 120 },
    ],
    errorCodes: ["VALIDATION_FAILED", "NOT_FOUND"],
    paginated: true,
  }, {
    method: "POST", path: "/api/widgets", permission: "widget.create",
    summary: { bn: "উইজেট তৈরি", en: "Create widget" },
    requestFields: [{ name: "title", type: "string", required: true }],
    responseFields: [{ name: "id", type: "string", required: true }],
    errorCodes: ["VALIDATION_FAILED"],
  }],
});

// ---- step 172: main flow -------------------------------------------
test("172 register -> test -> publish -> openapi only contracted surface", () => {
  const s = createApiContractService();
  const reg = s.registerVersion(dev, contractV1());
  assert.equal(reg.endpointCount, 2);
  assert.match(reg.hash, /^[0-9a-f]{64}$/);
  assert.throws(() => s.openApiDocument(), /NOT_FOUND/); // draft not exposed
  assert.throws(() => s.publish(dev, "1.0.0"), /PUBLISH_BLOCKED/);
  s.recordTestResult(qa, { version: "1.0.0", passed: 12, failed: 0 });
  assert.equal(s.publish(dev, "1.0.0").published, true);
  const doc = s.openApiDocument();
  assert.equal(doc.openapi, "3.1.0");
  assert.deepEqual(Object.keys(doc.paths).sort(),
    ["/api/widgets"]);
  assert.equal(doc.paths["/api/widgets"].get["x-permission"], "authenticated");
  assert.equal(doc.paths["/api/widgets"].get.responses[200]
    .content["application/json"].schema.properties.page
    .properties.limit.maximum, 100);
});

test("172 change needs version+reason; identical resubmit idempotent", () => {
  const s = createApiContractService();
  s.registerVersion(dev, contractV1());
  const again = s.registerVersion(dev, contractV1());
  assert.equal(again.idempotent, true);
  assert.equal(s.listVersions(dev).length, 1);
  const noReason = contractV1(); noReason.version = "1.1.0"; noReason.reason = "x";
  assert.throws(() => s.registerVersion(dev, noReason),
    (e) => e.details.issues.some((i) => i.startsWith("reason_required")));
  const sameVersionDifferent = contractV1();
  sameVersionDifferent.reason = "অন্য কারণ লিখে একই সংস্করণ বদল";
  assert.throws(() => s.registerVersion(dev, sameVersionDifferent), /CONFLICT/);
  const backwards = contractV1(); backwards.version = "0.9.0";
  backwards.reason = "পেছনের সংস্করণ আবার নিবন্ধন";
  assert.throws(() => s.registerVersion(dev, backwards),
    (e) => e.details.issues.includes("version_must_increase"));
});

test("172 real response/request/error shapes validated against contract", () => {
  const c = contractV1();
  assert.deepEqual(validateResponse(c, "GET", "/api/widgets", {
    data: [{ id: "w1", title: "এক" }],
    page: { limit: 20, offset: 0, total: 1 }, requestId: "r1",
  }), []);
  assert.deepEqual(validateRequest(c, "POST", "/api/widgets",
    { title: "নতুন" }), []);
  assert.deepEqual(validateErrorResponse(c, "POST", "/api/widgets", {
    error: { code: "VALIDATION_FAILED",
      message: { bn: "তথ্য ঠিক নয়", en: "Invalid input" } },
    requestId: "r2",
  }), []);
});

test("172 definition rejects duplicate routes, missing bn/en, no errors", () => {
  const c = contractV1();
  c.endpoints.push({ ...c.endpoints[0] });
  c.endpoints[1].summary = { en: "Only English" };
  c.endpoints[1].errorCodes = [];
  const issues = validateContract(c);
  assert.ok(issues.some((i) => i.endsWith("duplicate_endpoint")));
  assert.ok(issues.some((i) => i.endsWith("summary_bn_en_required")));
  assert.ok(issues.some((i) => i.endsWith("error_codes_required")));
});

// ---- step 173: screens + API meeting --------------------------------
test("173 routes: role gates, query role ignored, 404/405 honest", async () => {
  const s = createApiContractService();
  const handle = createApiContractRoutes(s);
  assert.equal((await handle({ method: "GET",
    path: "/api/openapi.json" })).status, 404); // nothing published
  assert.equal((await handle({ method: "POST",
    path: "/api/developer/api-contract/versions", actor: member,
    body: { contract: contractV1() } })).status, 403);
  assert.equal((await handle({ method: "POST",
    path: "/api/developer/api-contract/versions",
    body: { contract: contractV1() } })).status, 401);
  const created = await handle({ method: "POST",
    path: "/api/developer/api-contract/versions", actor: dev,
    query: { role: "member" }, body: { contract: contractV1() } });
  assert.equal(created.status, 201);
  const memberList = await handle({ method: "GET",
    path: "/api/developer/api-contract/versions", actor: member,
    query: { role: "platform_admin" } });
  assert.equal(memberList.status, 403);
  assert.equal(memberList.body.data, undefined);
  await handle({ method: "POST",
    path: "/api/developer/api-contract/test-results", actor: qa,
    body: { version: "1.0.0", passed: 5, failed: 0 } });
  assert.equal((await handle({ method: "POST",
    path: "/api/developer/api-contract/versions/1.0.0/publish",
    actor: dev })).status, 200);
  const doc = await handle({ method: "GET", path: "/api/openapi.json" });
  assert.equal(doc.status, 200);
  assert.equal(doc.body.data.info.version, "1.0.0");
  assert.equal((await handle({ method: "DELETE",
    path: "/api/openapi.json", actor: admin })).status, 405);
  assert.equal((await handle({ method: "GET",
    path: "/api/developer/api-contract/secret", actor: admin })).status, 404);
});

test("173 docs + results screens bn/en, empty/offline honest, 44px", () => {
  const bn = docsScreen(contractV1(), { locale: "bn", published: true });
  const en = docsScreen(contractV1(), { locale: "en", published: false });
  assert.equal(bn.endpoints[0].summary, "উইজেটের তালিকা");
  assert.equal(en.endpoints[0].summary, "List widgets");
  assert.match(en.statusLabel, /not published/);
  assert.equal(bn.minTouchTargetPx, 44);
  assert.equal(docsScreen(null, {}).state, "empty");
  const results = testResultsScreen(
    [{ version: "1.0.0", suite: "contract", passed: 3, failed: 2,
       runAt: "2026-12-21T00:00:00Z" }], { locale: "bn" });
  assert.equal(results.summary.failing, 1);
  assert.match(results.rows[0].statusLabel, /আটকে আছে/);
  assert.equal(testResultsScreen([], {}).state, "empty");
  assert.equal(testResultsScreen([], { offline: true }).state, "offline");
});

// ---- step 174: edge cases -------------------------------------------
test("174 new response field: non-breaking, old screen ignores unknown", () => {
  const v2 = contractV1(); v2.version = "1.1.0";
  v2.reason = "উত্তরে নতুন ঐচ্ছিক ক্ষেত্র যোগ";
  v2.endpoints[0].responseFields.push(
    { name: "subtitle", type: "string", required: false });
  const diff = diffContracts(contractV1(), v2);
  assert.deepEqual(diff.breaking, []);
  assert.ok(diff.nonBreaking.some((i) => i.includes("response_field_added")));
  assert.deepEqual(
    projectForScreen({ id: "w1", title: "এক", subtitle: "দুই" },
      ["id", "title"]),
    { id: "w1", title: "এক" });
  const s = createApiContractService();
  s.registerVersion(dev, contractV1());
  assert.equal(s.registerVersion(dev, v2).version, "1.1.0");
});

test("174 breaking changes classified and need a major bump", () => {
  const cases = [
    (c) => { c.endpoints[0].responseFields[1].type = "integer"; },
    (c) => { c.endpoints.pop(); },
    (c) => { c.endpoints[1].requestFields.push(
      { name: "code", type: "string", required: true }); },
    (c) => { c.endpoints[0].paginated = false; },
    (c) => { c.endpoints[0].errorCodes = ["NOT_FOUND"]; },
    (c) => { c.endpoints[0].permission = "public"; },
    (c) => { c.endpoints[0].responseFields =
      c.endpoints[0].responseFields.slice(0, 1); },
    (c) => { c.endpoints[0].responseFields[1].required = false; },
  ];
  for (const mutate of cases) {
    const s = createApiContractService();
    s.registerVersion(dev, contractV1());
    const minor = contractV1(); minor.version = "1.1.0";
    minor.reason = "ভাঙন বদল ছোট সংস্করণে চেষ্টা";
    mutate(minor);
    assert.throws(() => s.registerVersion(dev, minor),
      (e) => e.details.issues
        .includes("breaking_change_needs_major_bump"));
    const major = contractV1(); major.version = "2.0.0";
    major.reason = "ভাঙন বদল বড় সংস্করণে, কারণসহ";
    mutate(major);
    assert.equal(s.registerVersion(dev, major).version, "2.0.0");
  }
});

test("174 shape mismatches caught: type, missing, extra, pagination", () => {
  const c = contractV1();
  const bad = validateResponse(c, "GET", "/api/widgets", {
    data: [{ id: 7, extra: true }],
    page: { limit: 500, offset: -1, total: 0 }, requestId: "r",
  });
  for (const code of ["type_mismatch:id", "undeclared_field:extra",
      "missing_required:title", "limit_out_of_range", "offset_invalid",
      "more_rows_than_total"])
    assert.ok(bad.some((i) => i.includes(code)), code);
  const rows = Array.from({ length: 101 },
    (_, i) => ({ id: `w${i}`, title: "এক" }));
  assert.ok(validateResponse(c, "GET", "/api/widgets", {
    data: rows, page: { limit: 100, offset: 0, total: 101 },
    requestId: "r",
  }).some((i) => i.includes("more_rows_than_limit")));
  assert.ok(validateRequest(c, "POST", "/api/widgets",
    { title: "এক", admin: true })
    .some((i) => i.includes("undeclared_field:admin")));
  assert.ok(validateErrorResponse(c, "POST", "/api/widgets", {
    error: { code: "MADE_UP", message: { en: "x" }, stack: "trace" },
    requestId: "r", success: true,
  }).length >= 3);
  assert.deepEqual(validateResponse(c, "GET", "/api/unknown", {}),
    ["endpoint_not_in_contract"]);
});

test("174 failing latest test run blocks publish until a clean run", () => {
  const s = createApiContractService();
  s.registerVersion(dev, contractV1());
  s.recordTestResult(qa, { version: "1.0.0", passed: 4, failed: 1,
    failures: ["GET /api/widgets response_field_missing:title"] });
  assert.throws(() => s.publish(dev, "1.0.0"),
    (e) => e.details.issues.includes("contract_tests_failing"));
  s.recordTestResult(qa, { version: "1.0.0", passed: 5, failed: 0 });
  assert.equal(s.publish(dev, "1.0.0").published, true);
  assert.throws(() => s.recordTestResult(qa,
    { version: "1.0.0", passed: 0, failed: 0 }), /VALIDATION_FAILED/);
  assert.throws(() => s.recordTestResult(qa,
    { version: "1.0.0", passed: 1, failed: 0, contractHash: "0".repeat(64) }),
    (e) => e.details.issues.includes("test_run_against_wrong_hash"));
});

test("174 openapi generation is deterministic and additionalProperties off", () => {
  const a = JSON.stringify(toOpenApi(contractV1()));
  assert.equal(a, JSON.stringify(toOpenApi(contractV1())));
  assert.ok(a.includes('"additionalProperties":false'));
});

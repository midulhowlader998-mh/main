import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import {
  createApp,
  buildOpenApiDocument,
  serializeOpenApiDocument,
  validateOpenApiDocument,
  operationKeys,
  operationIdFor,
  toOpenApiPath,
} from "../index.js";
import { createWiredApp } from "../wiring.js";

const SAMPLE = [
  { method: "GET", path: "/health", permission: "public", module: "server" },
  { method: "POST", path: "/api/v1/auth/login", permission: "public", module: "identity" },
  { method: "POST", path: "/api/v1/billing/webhooks/:gateway", permission: "public:signature-verified", module: "billing" },
  { method: "GET", path: "/api/v1/auth/me", permission: "authenticated", module: "server" },
  { method: "POST", path: "/api/v1/wallet/top-ups/:id/confirm", permission: "platform.wallet.operate", module: "wallet" },
  { method: "DELETE", path: "/api/v1/tenants/:id/members/:accountId", permission: "tenant.rbac.assign", module: "tenant" },
];

test("path conversion: :params, wildcard, root, and loud failures", () => {
  assert.equal(toOpenApiPath("/api/v1/wallet/:id/confirm"), "/api/v1/wallet/{id}/confirm");
  assert.equal(toOpenApiPath("/api/v1/rbac/*"), "/api/v1/rbac/{wildcard}");
  assert.equal(toOpenApiPath("/"), "/");
  assert.throws(() => toOpenApiPath("api/v1"), /must start with/);
  assert.throws(() => toOpenApiPath("/api/*/x"), /only allowed as the last/);
  assert.throws(() => toOpenApiPath("/api/:9bad"), /bad param name/);
});

test("operationId is deterministic and module-scoped", () => {
  assert.equal(
    operationIdFor({ method: "POST", path: "/api/v1/wallet/top-ups/:id/confirm", module: "wallet" }),
    "wallet_post_api_v1_wallet_top_ups_by_id_confirm",
  );
  assert.equal(operationIdFor({ method: "GET", path: "/", module: "server" }), "server_get_root");
});

test("permission mapping: security, x-permission, CSRF, error responses", () => {
  const doc = buildOpenApiDocument(SAMPLE);
  assert.equal(doc.openapi, "3.1.0");
  assert.deepEqual(doc.security, [{ sessionCookie: [] }]);
  assert.equal(doc.components.securitySchemes.sessionCookie.name, "__Host-session");

  const login = doc.paths["/api/v1/auth/login"].post;
  assert.deepEqual(login.security, [], "public opts out of session security");
  assert.equal(login["x-permission"], "public");
  assert.ok(!("401" in login.responses) && !("403" in login.responses));
  assert.ok("400" in login.responses && "413" in login.responses && "415" in login.responses);
  assert.ok(login.requestBody, "unsafe methods document a JSON body");
  assert.ok(
    !(login.parameters ?? []).some((p) => p.$ref?.includes("CsrfToken")),
    "public writes need no CSRF token (Origin check only)",
  );

  const webhook = doc.paths["/api/v1/billing/webhooks/{gateway}"].post;
  assert.deepEqual(webhook.security, []);
  assert.equal(webhook["x-permission"], "public:signature-verified");
  assert.match(webhook.description, /verifies the provider signature/);
  assert.deepEqual(
    webhook.parameters.filter((p) => p.in === "path").map((p) => p.name),
    ["gateway"],
  );

  const confirm = doc.paths["/api/v1/wallet/top-ups/{id}/confirm"].post;
  assert.equal(confirm.security, undefined, "gated operations inherit document security");
  assert.equal(confirm["x-permission"], "platform.wallet.operate");
  assert.ok("401" in confirm.responses && "403" in confirm.responses && "429" in confirm.responses);
  assert.ok(
    confirm.parameters.some((p) => p.$ref === "#/components/parameters/CsrfToken"),
    "cookie-authenticated writes document x-csrf-token",
  );

  const del = doc.paths["/api/v1/tenants/{id}/members/{accountId}"].delete;
  assert.deepEqual(
    del.parameters.filter((p) => p.in === "path").map((p) => p.name),
    ["id", "accountId"],
  );

  // GET /health is the one rate-limit-exempt probe: no invented 429.
  assert.ok(!("429" in doc.paths["/health"].get.responses));
  assert.ok("429" in doc.paths["/api/v1/auth/me"].get.responses);

  // Honest schema status everywhere; envelope is the proven shape.
  for (const item of Object.values(doc.paths)) {
    for (const op of Object.values(item)) assert.equal(op["x-schema-status"], "envelope-only");
  }
  assert.deepEqual(doc.components.schemas.SuccessEnvelope.required, ["data", "requestId"]);
  assert.deepEqual(doc.components.schemas.ErrorEnvelope.required, ["error", "requestId"]);
  assert.deepEqual(validateOpenApiDocument(doc), []);
});

test("deterministic: shuffled input serializes byte-identically", () => {
  const a = serializeOpenApiDocument(buildOpenApiDocument(SAMPLE));
  const b = serializeOpenApiDocument(buildOpenApiDocument([...SAMPLE].reverse()));
  assert.equal(a, b);
});

test("loud failures: duplicate route, bad permission, bad method, id collision, stale override", () => {
  assert.throws(() => buildOpenApiDocument([...SAMPLE, SAMPLE[0]]), /duplicate route/);
  assert.throws(
    () => buildOpenApiDocument([{ method: "GET", path: "/api/v1/x", permission: "admin", module: "m" }]),
    /invalid permission/,
  );
  assert.throws(
    () => buildOpenApiDocument([{ method: "FETCH", path: "/api/v1/x", permission: "public", module: "m" }]),
    /unsupported method/,
  );
  // "/a-b" and "/a/b" in one module collapse to the same operationId.
  assert.throws(
    () => buildOpenApiDocument([
      { method: "GET", path: "/api/v1/a-b", permission: "public", module: "m" },
      { method: "GET", path: "/api/v1/a/b", permission: "public", module: "m" },
    ]),
    /operationId collision/,
  );
  assert.throws(
    () => buildOpenApiDocument(SAMPLE, { overrides: { "GET /api/v1/gone": { summary: "x" } } }),
    /stale OpenAPI override.*SPEC_DRIFT/,
  );
});

test("override replaces envelope-only marker but cannot rewrite route facts", () => {
  const doc = buildOpenApiDocument(SAMPLE, {
    overrides: {
      "POST /api/v1/auth/login": {
        summary: "Log in",
        requestBody: { required: true, content: { "application/json": { schema: { type: "object" } } } },
        responses: { "200": { description: "session issued" } },
      },
    },
  });
  const login = doc.paths["/api/v1/auth/login"].post;
  assert.equal(login.summary, "Log in");
  assert.equal(login["x-schema-status"], "documented");
  assert.equal(login["x-permission"], "public");
  assert.equal(login.responses["200"].description, "session issued");
  assert.ok("2XX" in login.responses, "generated responses survive alongside overrides");
});

test("validator catches broken documents (not a rubber stamp)", () => {
  const doc = buildOpenApiDocument(SAMPLE);
  const broken = structuredClone(doc);
  broken.paths["/api/v1/auth/me"].get.operationId =
    broken.paths["/health"].get.operationId;
  broken.paths["/api/v1/auth/me"].get.tags = ["nope"];
  broken.paths["/api/v1/wallet/top-ups/{id}/confirm"].post.parameters =
    broken.paths["/api/v1/wallet/top-ups/{id}/confirm"].post.parameters
      .filter((p) => p.in !== "path");
  broken.paths["/api/v1/auth/login"].post.security = [{ sessionCookie: [] }];
  const problems = validateOpenApiDocument(broken);
  assert.ok(problems.some((p) => p.includes("duplicate operationId")), problems.join("; "));
  assert.ok(problems.some((p) => p.includes("undeclared tag")), problems.join("; "));
  assert.ok(problems.some((p) => p.includes("path param {id} not declared")), problems.join("; "));
  assert.ok(problems.some((p) => p.includes("public permission but security not opted out")), problems.join("; "));
});

test("GET /api/v1/openapi.json is ops-gated (SEC-19) and serves the live table", async () => {
  // Verifier: bearer "ops" carries the grant, "member" does not.
  const app = await createApp({
    authVerifier: async (headers) => {
      if (headers.authorization === "Bearer ops") {
        return { accountId: "ops-1", permissions: ["platform.audit.read"] };
      }
      if (headers.authorization === "Bearer member") {
        return { accountId: "member-1", permissions: [] };
      }
      return null;
    },
  });
  const { port } = await app.start(0);
  const base = `http://127.0.0.1:${port}`;
  try {
    const anon = await fetch(`${base}/api/v1/openapi.json`);
    assert.equal(anon.status, 401, "anonymous callers get no route map");

    const member = await fetch(`${base}/api/v1/openapi.json`, {
      headers: { authorization: "Bearer member" },
    });
    assert.equal(member.status, 403, "signed-in non-ops get no route map");

    const ops = await fetch(`${base}/api/v1/openapi.json`, {
      headers: { authorization: "Bearer ops" },
    });
    assert.equal(ops.status, 200);
    const { data, requestId } = await ops.json();
    assert.ok(requestId);
    assert.equal(data.openapi, "3.1.0");
    // The served document is exactly the generator's output for this
    // app's live table — including the openapi route itself.
    assert.deepEqual(data, buildOpenApiDocument(app.router.list()));
    assert.ok(data.paths["/api/v1/openapi.json"].get);
    assert.deepEqual(validateOpenApiDocument(data), []);
  } finally {
    await app.close();
  }
});

test("drift: committed docs/api/parts match the wired route table", async () => {
  const app = await createWiredApp({ rateLimit: { enabled: false } });
  let doc;
  try {
    doc = buildOpenApiDocument(app.router.list());
  } finally {
    await app.close();
  }
  assert.deepEqual(validateOpenApiDocument(doc), []);
  // The full openapi.json exceeds the auto-push per-file limit and is
  // gitignored; the committed copy is its exact byte partition under
  // docs/api/parts/ (see tools/generate-openapi.mjs).
  const partsDir = new URL("../../../../../docs/api/parts/", import.meta.url);
  const names = (await readdir(partsDir))
    .filter((n) => /^openapi-part-\d+\.txt$/.test(n))
    .sort();
  assert.ok(names.length > 0, "docs/api/parts/openapi-part-*.txt missing — run npm run openapi:generate");
  let committed = "";
  for (const name of names) {
    committed += await readFile(new URL(name, partsDir), "utf8");
  }
  if (committed !== serializeOpenApiDocument(doc)) {
    const live = operationKeys(doc);
    const old = operationKeys(JSON.parse(committed));
    const added = live.filter((k) => !old.includes(k));
    const removed = old.filter((k) => !live.includes(k));
    assert.fail(
      `SPEC_DRIFT: docs/api/parts (openapi.json) is stale — run npm run openapi:generate. ` +
      `Undocumented: [${added.join(", ")}]; documented but not mounted: [${removed.join(", ")}]`,
    );
  }
  // Counted sanity: the wired app is the full module set, not a stub.
  assert.ok(operationKeys(doc).length > 900, `expected >900 operations, got ${operationKeys(doc).length}`);
  assert.ok(doc.tags.length >= 40, `expected >=40 module tags, got ${doc.tags.length}`);
});

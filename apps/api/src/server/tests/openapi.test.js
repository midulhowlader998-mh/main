import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir, stat } from "node:fs/promises";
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
import {
  CORE_SCHEMA_OVERRIDES, OVERRIDE_MODULES, mergeOverrideModules,
} from "../openapi-overrides.js";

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
  assert.ok(!("2XX" in login.responses),
    "exact 2xx from the override replaces the generated 2XX placeholder");
  assert.ok("429" in login.responses && "500" in login.responses,
    "generated error responses survive alongside overrides");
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
    doc = buildOpenApiDocument(app.router.list(), { overrides: CORE_SCHEMA_OVERRIDES });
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

test("core overrides: 669 documented operations with real fields, rest envelope-only", async () => {
  const app = await createWiredApp({ rateLimit: { enabled: false } });
  let doc;
  try {
    doc = buildOpenApiDocument(app.router.list(), { overrides: CORE_SCHEMA_OVERRIDES });
  } finally {
    await app.close();
  }
  const ops = [];
  for (const [path, item] of Object.entries(doc.paths)) {
    for (const [method, op] of Object.entries(item)) ops.push([method.toUpperCase(), path, op]);
  }
  const documented = ops.filter(([, , op]) => op["x-schema-status"] === "documented");
  assert.equal(documented.length, 669,
    "auth 9 + tenant 2 + wallet destinations 5 + wallet 10 + billing 6 + " +
    "payments 4 + institution 2 + exam 2 + fees 9 + community 12 + " +
    "chat 10 + support 10 + notifications 11 + learning 11 + courses 11 + " +
    "books 11 + shop 12 + freelance 12 + creator 13 + portfolio 12 + " +
    "jobs 12 + booking 13 + site-builder 16 + miniapps 14 + " +
    "developer 15 + search 8 + reputation 14 + tenant invites 2 + " +
    "terms versions 3 + sso 18 + ads 37 + automation 22 + analytics 16 + " +
    "files 27 + audit 11 + mail 5 + domains 23 + language 24 + ai 7 + earning 35 + " +
    "tenant rest 19 + wallet rest 10 + billing rest 6 + payments rest 5 + rbac 16 + " +
    "password recovery 2 + tenant creation 2 + passkey 6 + " +
    "wallet ledger 2 + balance 3 + billing plans 5 + invoice pay/pdf 2 + payment adapter 3 + webhook 4 + refund 4 + payout 13 + tax 3 + search core 2 + " +
    "rate limit 2 + observability 3 + backup 3 + restore drill 3 + error catalog 1 + accessibility 1 + api contract 6 + data model 2 + migrations/rollback 6 + kill switch 3 + secrets 2 + identity verification 8 + institution onboarding 13 + classes 13");
  assert.equal(Object.keys(CORE_SCHEMA_OVERRIDES).length, 669);
  for (const [, , op] of ops) {
    if (op["x-schema-status"] !== "documented") {
      assert.equal(op["x-schema-status"], "envelope-only");
    }
  }

  const register = doc.paths["/api/v1/auth/register"].post;
  const regSchema = register.requestBody.content["application/json"].schema;
  assert.deepEqual(regSchema.required, [
    "email", "handle", "displayName", "password",
    "dateOfBirth", "termsAccepted", "termsVersion",
  ]);
  assert.equal(regSchema.properties.handle.pattern, "^[a-z][a-z0-9_]{2,29}$");
  assert.equal(regSchema.properties.password.minLength, 10);
  assert.equal(regSchema.properties.termsAccepted.const, true);
  assert.ok("202" in register.responses && !("2XX" in register.responses),
    "exact status replaces the 2XX placeholder");
  assert.ok("409" in register.responses && "422" in register.responses);

  const login = doc.paths["/api/v1/auth/login"].post;
  assert.ok("401" in login.responses, "login failure is documented, not hidden");
  const loginData = login.responses["200"].content["application/json"]
    .schema.properties.data;
  assert.deepEqual(loginData.required, ["accountId", "emailVerified", "expiresAt"]);
  assert.equal(loginData.additionalProperties, false);

  const stepUp = doc.paths["/api/v1/auth/step-up"].post;
  const proof = stepUp.requestBody.content["application/json"].schema;
  assert.equal(proof.oneOf.length, 3, "exactly one proof field");

  const tenant = doc.paths["/api/v1/tenants"].post;
  const tenantSchema = tenant.requestBody.content["application/json"].schema;
  assert.deepEqual(tenantSchema.required, ["slug", "kind", "displayName"]);
  assert.equal(tenantSchema.properties.kind.enum.length, 12);
  assert.ok("201" in tenant.responses);

  const dest = doc.paths["/api/v1/wallet/payout-destinations"].post;
  const destSchema = dest.requestBody.content["application/json"].schema;
  assert.deepEqual(destSchema.required, ["destinationRef"]);
  assert.equal(destSchema.properties.last4.pattern, "^[0-9]{2,4}$");
  const destData = dest.responses["201"].content["application/json"]
    .schema.properties.data;
  assert.deepEqual(destData.properties.status.enum,
    ["pending_verification", "verified", "rejected", "disabled"]);

  // Wave 23 money batch: exact fields/bounds/statuses from the handlers.
  const payout = doc.paths["/api/v1/wallet/payouts"].post;
  const payoutSchema = payout.requestBody.content["application/json"].schema;
  assert.deepEqual(payoutSchema.required, ["walletId", "amountMinor", "destinationRef"]);
  assert.equal(payoutSchema.properties.amountMinor.minimum, 1);
  assert.equal(payoutSchema.properties.idempotencyKey.minLength, 8);
  assert.ok(payout.parameters.some((x) => x.name === "Idempotency-Key" && x.in === "header"));
  assert.ok("201" in payout.responses && "403" in payout.responses && "409" in payout.responses);
  const balance = doc.paths["/api/v1/wallet/balance"].get;
  assert.ok(balance.parameters.some((x) => x.name === "walletId" && x.required === true));
  assert.deepEqual(
    balance.responses["200"].content["application/json"].schema.properties.data.required,
    ["walletId", "currency", "availableMinor", "heldMinor", "points"]);

  const intent = doc.paths["/api/v1/billing/payment-intents"].post;
  assert.deepEqual(
    intent.requestBody.content["application/json"].schema.required,
    ["checkoutSessionId", "gatewayId"]);
  assert.ok("503" in intent.responses, "gateway-unavailable is documented, not hidden");
  const sub = doc.paths["/api/v1/billing/subscriptions"].post;
  assert.match(sub.requestBody.description, /trialDays.*ignored/);

  const charge = doc.paths["/api/v1/payments"].post;
  assert.deepEqual(
    charge.requestBody.content["application/json"].schema.required,
    ["providerId", "amountMinor", "currency", "reference"]);
  assert.match(charge.requestBody.description, /payerId.*ignored/);
  const webhook = doc.paths["/api/v1/payments/webhooks/{provider}"].post;
  assert.deepEqual(webhook.security, []);
  assert.ok(webhook.parameters.some((x) => x.name === "x-signature"));
  assert.equal(
    webhook.requestBody.content["application/json"].schema.required, undefined,
    "webhook body is the provider raw payload; no field is claimed required");

  // Wave 23 education batch.
  const onboard = doc.paths["/api/v1/institution/onboarding"].post;
  const onboardSchema = onboard.requestBody.content["application/json"].schema;
  assert.deepEqual(onboardSchema.required, ["type", "name", "idempotencyKey"]);
  assert.equal(onboardSchema.properties.type.enum.length, 10);
  assert.ok("201" in onboard.responses && "200" in onboard.responses,
    "fresh onboarding 201 and duplicate replay 200 are both documented");
  const submit = doc.paths["/api/v1/exams/attempts/{attemptId}/submit"].post;
  const answers = submit.requestBody.content["application/json"].schema.properties.answers;
  assert.equal(answers.items.additionalProperties, false,
    "unknown answer fields are rejected by the validator, and the schema says so");
  const collection = doc.paths["/api/v1/fees/invoices/{id}/collections"].post;
  assert.deepEqual(
    collection.requestBody.content["application/json"].schema.required,
    ["method", "amountMinor", "reference"]);
  assert.deepEqual(
    collection.requestBody.content["application/json"].schema.properties.method.enum,
    ["cash", "bank_transfer", "mobile_banking_manual", "gateway"]);
  assert.ok("502" in collection.responses && "503" in collection.responses);

  // Wave 24 comms batch: exact fields/bounds/statuses from the handlers.
  const group = doc.paths["/api/v1/community/groups"].post;
  const groupSchema = group.requestBody.content["application/json"].schema;
  assert.deepEqual(groupSchema.required, ["name"]);
  assert.deepEqual(groupSchema.properties.kind.enum, ["group", "channel", null],
    "absent/null kind defaults to group, and the schema says so");
  const groupData = group.responses["201"].content["application/json"]
    .schema.properties.data;
  assert.equal(groupData.properties.createdAt.type, "integer",
    "community timestamps are epoch-ms integers, not date-time strings");
  const join = doc.paths["/api/v1/community/groups/{id}/join"].post;
  assert.ok("201" in join.responses && "422" in join.responses && "409" in join.responses);
  const react = doc.paths["/api/v1/community/reactions"].post;
  assert.match(
    react.requestBody.content["application/json"].schema
      .properties.targetType.description,
    /treated as "comment"/,
    "the unvalidated targetType coercion is documented, not hidden");
  const question = doc.paths["/api/v1/community/groups/{id}/questions"].post;
  assert.equal(
    question.requestBody.content["application/json"].schema
      .properties.tags.maxItems, 5);

  const direct = doc.paths["/api/v1/chat/conversations/direct"].post;
  assert.ok("201" in direct.responses && "200" in direct.responses,
    "fresh direct chat 201 and existing-conversation replay 200");
  assert.ok("403" in direct.responses);
  const send = doc.paths["/api/v1/chat/conversations/{id}/messages"].post;
  assert.deepEqual(
    send.requestBody.content["application/json"].schema.required, ["body"]);
  assert.equal(
    send.requestBody.content["application/json"].schema
      .properties.body.maxLength, 4000);
  const history = doc.paths["/api/v1/chat/conversations/{id}/messages"].get;
  assert.ok(history.parameters.some((x) => x.name === "beforeSeq"));
  const read = doc.paths["/api/v1/chat/conversations/{id}/read"].post;
  assert.equal(
    read.requestBody.content["application/json"].schema
      .properties.upToSeq.type, "number",
    "upToSeq is Number()-coerced, so the schema does not claim integer-only");

  const ticket = doc.paths["/api/v1/support/tickets"].post;
  assert.deepEqual(
    ticket.requestBody.content["application/json"].schema.required,
    ["subject", "body"]);
  assert.ok("201" in ticket.responses && "200" in ticket.responses,
    "fresh ticket 201 and idempotent replay 200");
  const ticketList = doc.paths["/api/v1/support/tickets"].get;
  assert.ok(ticketList.parameters.some((x) => x.name === "limit"));
  assert.ok("400" in ticketList.responses,
    "invalid list filters are a documented 400, not clamped away");
  const csat = doc.paths["/api/v1/support/tickets/{id}/csat"].post;
  assert.equal(
    csat.requestBody.content["application/json"].schema
      .properties.rating.maximum, 5);
  const stats = doc.paths["/api/v1/support/stats"].get;
  assert.deepEqual(
    stats.responses["200"].content["application/json"].schema
      .properties.data.properties.avgFirstResponseMinutes.type,
    ["number", "null"], "no-data averages are null, never a fabricated 0");

  const inbox = doc.paths["/api/v1/notifications/inbox"].get;
  assert.ok(inbox.parameters.some((x) => x.name === "unreadOnly"));
  const prefs = doc.paths["/api/v1/notifications/preferences"].put;
  assert.equal(
    prefs.requestBody.content["application/json"].schema
      .properties.quietHours.properties.start.pattern,
    "^([01]\\d|2[0-3]):[0-5]\\d$");
  const enqueue = doc.paths["/api/v1/notifications"].post;
  assert.deepEqual(
    enqueue.requestBody.content["application/json"].schema.required,
    ["userId", "templateId"]);
  assert.ok("201" in enqueue.responses && "200" in enqueue.responses &&
    "422" in enqueue.responses);
  assert.deepEqual(
    enqueue.responses["200"].content["application/json"].schema
      .properties.data.required,
    ["notification", "deliveries"],
    "on replay only the flag that fired (duplicate/deduped) is present");
  const cancel = doc.paths["/api/v1/notifications/{id}/cancel"].post;
  assert.ok("409" in cancel.responses);
  // Negative numeric bounds are real schema, not description prose:
  // utcOffsetMinutes carries minimum -720 in request and response.
  assert.equal(
    prefs.requestBody.content["application/json"].schema
      .properties.quietHours.properties.utcOffsetMinutes.minimum, -720);
  assert.equal(
    prefs.requestBody.content["application/json"].schema
      .properties.quietHours.properties.utcOffsetMinutes.maximum, 840);
  const prefsData = doc.paths["/api/v1/notifications/preferences"].get
    .responses["200"].content["application/json"].schema.properties.data;
  assert.equal(
    prefsData.properties.preferences.properties.quietHours
      .properties.utcOffsetMinutes.minimum, -720);

  // Wave 25 content batch: exact fields/bounds/statuses from handlers.
  const learnCreate = doc.paths["/api/v1/learning/courses"].post;
  assert.deepEqual(
    learnCreate.requestBody.content["application/json"].schema.required,
    ["slug", "titleBn", "titleEn"]);
  assert.equal(
    learnCreate.requestBody.content["application/json"].schema
      .properties.priceMinor.maximum, 1000000000);
  const learnList = doc.paths["/api/v1/learning/courses"].get;
  assert.ok(learnList.parameters.some((x) => x.name === "status"));
  assert.ok("400" in learnList.responses,
    "learning paging is validated, not clamped");
  const learnPatch = doc.paths["/api/v1/learning/courses/{id}"].patch;
  assert.deepEqual(
    learnPatch.requestBody.content["application/json"].schema.required,
    ["expectedVersionNo"]);
  const transition = doc.paths["/api/v1/learning/courses/{id}/transition"].post;
  assert.ok("409" in transition.responses && "400" in transition.responses,
    "illegal move 409 and publish gate 400 are distinct");
  const learnEnroll = doc.paths["/api/v1/learning/courses/{id}/enroll"].post;
  assert.ok("402" in learnEnroll.responses && "422" in learnEnroll.responses);
  const complete = doc.paths[
    "/api/v1/learning/enrollments/{id}/lessons/{lessonId}/complete"].post;
  assert.equal(
    complete.requestBody.content["application/json"].schema
      .properties.activityDate.format, "date");

  const coursesCreate = doc.paths["/api/v1/courses"].post;
  assert.deepEqual(
    coursesCreate.requestBody.content["application/json"].schema.required,
    ["slug", "title"]);
  assert.match(
    coursesCreate.requestBody.content["application/json"].schema
      .properties.certificateEnabled.description, /Boolean\(value\)/,
    "the Boolean() coercion is documented, not hidden");
  const coursesPublic = doc.paths["/api/v1/courses"].get;
  assert.deepEqual(coursesPublic.security, []);
  assert.ok(!("401" in coursesPublic.responses));
  const enrol = doc.paths["/api/v1/courses/{id}/enrol"].post;
  assert.deepEqual(
    enrol.responses["201"].content["application/json"].schema
      .properties.data.properties.status.enum,
    ["pending_payment", "active", "suspended", "completed", "expired", "cancelled"]);
  assert.ok("409" in enrol.responses && "422" in enrol.responses);
  const lessonList = doc.paths["/api/v1/courses/{id}/lessons"].get;
  assert.ok(lessonList.parameters.some((x) => x.name === "includeDrafts"));

  const booksList = doc.paths["/api/v1/books"].get;
  assert.deepEqual(booksList.security, []);
  assert.ok(booksList.parameters.some((x) => x.name === "sort"));
  assert.match(
    booksList.parameters.find((x) => x.name === "limit").description,
    /clamped/, "books paging clamps instead of erroring, and says so");
  const bookCreate = doc.paths["/api/v1/books"].post;
  assert.deepEqual(
    bookCreate.requestBody.content["application/json"].schema.required,
    ["title", "author"]);
  assert.equal(
    bookCreate.requestBody.content["application/json"].schema
      .properties.chapters.items.required.join(","), "title,body");
  const readChapter = doc.paths["/api/v1/books/{id}/chapters/{chapterId}"].get;
  assert.ok("402" in readChapter.responses,
    "the paid gate on chapter bodies is documented");
  const bookmark = doc.paths["/api/v1/books/bookmarks"].post;
  assert.ok("201" in bookmark.responses && "422" in bookmark.responses);

  const shopProducts = doc.paths["/api/v1/shop/products"].get;
  const publicProduct = shopProducts.responses["200"].content["application/json"]
    .schema.properties.data.properties.products.items;
  assert.ok(!("assetRef" in publicProduct.properties) &&
    !("licenseStock" in publicProduct.properties),
    "public product view strips the paid asset and stock");
  const productCreate = doc.paths["/api/v1/shop/shops/{id}/products"].post;
  assert.deepEqual(
    productCreate.requestBody.content["application/json"].schema.required,
    ["title", "kind", "priceMinor", "currency"]);
  assert.match(
    productCreate.requestBody.content["application/json"].schema
      .properties.currency.description, /uppercased/,
    "shop currency coercion differs from courses/books and says so");
  assert.ok("shippingAddress" in
    productCreate.requestBody.content["application/json"].schema.properties,
    "physical-goods fields are documented as rejected, not omitted");
  const checkout = doc.paths["/api/v1/shop/checkouts"].post;
  assert.deepEqual(
    checkout.requestBody.content["application/json"].schema.required,
    ["items"]);
  assert.ok(checkout.parameters.some((x) => x.name === "Idempotency-Key"));
  assert.ok("403" in checkout.responses && "409" in checkout.responses &&
    "422" in checkout.responses);
  const orderItem = checkout.responses["201"].content["application/json"]
    .schema.properties.data.properties.items.items;
  assert.ok(!orderItem.required.includes("assetRef"),
    "buyer pre-delivery items carry no assetRef");
  const myOrders = doc.paths["/api/v1/shop/my-orders"].get;
  assert.ok(myOrders.parameters.some((x) => x.name === "as"));
  // Wave 26 marketplace batch: escrow/paid honesty is in the schema.
  const gigCreate = doc.paths["/api/v1/freelance/gigs"].post;
  assert.deepEqual(
    gigCreate.requestBody.content["application/json"].schema.required,
    ["kind", "title", "description", "category", "skills",
     "amountMinor", "currency", "deliveryDays"]);
  assert.match(
    gigCreate.requestBody.content["application/json"].schema
      .properties.currency.description, /UPPERCASED/,
    "freelance currency coercion is documented, not hidden");
  const gigPublic = doc.paths["/api/v1/freelance/gigs"].get
    .responses["200"].content["application/json"]
    .schema.properties.data.properties.gigs.items;
  assert.ok(!("ownerId" in gigPublic.properties) &&
    !("closedReason" in gigPublic.properties),
    "public gig view strips owner and close reason");
  const fund = doc.paths["/api/v1/freelance/milestones/{id}/fund"].post;
  assert.ok("503" in fund.responses && "422" in fund.responses,
    "unconfigured escrow verifier is documented, not hidden");
  assert.match(fund.requestBody.description, /pending_funding/);
  const approve = doc.paths["/api/v1/freelance/milestones/{id}/approve"].post;
  assert.match(approve.responses["200"].description, /ledger instructions/,
    "milestone release is an instruction, not a payment claim");

  const profileCreate = doc.paths["/api/v1/creator/profiles"].post;
  assert.deepEqual(
    profileCreate.requestBody.content["application/json"].schema.required,
    ["handle", "displayName"]);
  const contentPublic = doc.paths["/api/v1/creator/contents/{id}"].get
    .responses["200"].content["application/json"]
    .schema.properties.data;
  assert.ok(contentPublic.required.includes("locked") &&
    !contentPublic.required.includes("bodyText"),
    "locked paid body is absent, not null, and the schema says so");
  const access = doc.paths["/api/v1/creator/contents/{id}/access"].get;
  assert.match(access.responses["200"].description, /no entitlement lookup/);
  const creatorPayout = doc.paths["/api/v1/creator/profiles/{id}/payouts"].post;
  assert.ok(creatorPayout.parameters.some((x) => x.name === "Idempotency-Key"));
  assert.ok("422" in creatorPayout.responses);
  assert.match(
    creatorPayout.responses["201"].content["application/json"]
      .schema.properties.data.properties.status.description,
    /no money has moved/);

  const portfolioCreate = doc.paths["/api/v1/portfolio/portfolios"].post;
  assert.deepEqual(
    portfolioCreate.requestBody.content["application/json"].schema.required,
    ["slug", "displayName"]);
  assert.ok("provenance" in
    portfolioCreate.requestBody.content["application/json"].schema.properties,
    "self-verification fields are documented as rejected, not omitted");
  assert.ok("403" in portfolioCreate.responses);
  const publicSite = doc.paths["/api/v1/portfolio/public/{slug}"].get
    .responses["200"].content["application/json"]
    .schema.properties.data;
  assert.ok(!("ownerId" in publicSite.properties) &&
    !("contactEmail" in publicSite.properties),
    "public snapshot carries no owner id or raw contact fields");
  const publish = doc.paths["/api/v1/portfolio/portfolios/{id}/publish"].post;
  assert.ok(publish.responses["200"].content["application/json"]
    .schema.properties.data.required.includes("unchanged"));

  const board = doc.paths["/api/v1/jobs/board"].get;
  assert.ok(board.parameters.some((x) => x.name === "minSalaryMinor"));
  const boardJob = board.responses["200"].content["application/json"]
    .schema.properties.data.properties.jobs.items;
  assert.ok(!boardJob.required.includes("applicationCount"),
    "public board carries no application counts");
  const jobCreate = doc.paths["/api/v1/jobs/jobs"].post;
  assert.deepEqual(
    jobCreate.requestBody.content["application/json"].schema.required,
    ["employerId", "title", "description", "category",
     "employmentType", "skills", "applicationDeadline"]);
  assert.ok("officeAddress" in
    jobCreate.requestBody.content["application/json"].schema.properties,
    "on-site fields are documented as rejected, not omitted");
  const transitionJob = doc.paths["/api/v1/jobs/applications/{id}/transition"].post;
  assert.match(
    transitionJob.requestBody.content["application/json"].schema
      .properties.to.description, /Pipeline:/);
  const apply = doc.paths["/api/v1/jobs/jobs/{id}/applications"].post;
  assert.ok("422" in apply.responses && "409" in apply.responses);

  const offeringCreate = doc.paths["/api/v1/booking/offerings"].post;
  assert.deepEqual(
    offeringCreate.requestBody.content["application/json"].schema.required,
    ["slug", "title", "durationMinutes"]);
  assert.match(
    offeringCreate.requestBody.content["application/json"].schema
      .properties.currency.description, /never uppercased/,
    "booking currency is exact-uppercase, unlike freelance/creator/jobs");
  const book = doc.paths["/api/v1/booking/slots/{id}/book"].post;
  assert.match(book.requestBody.description, /pending_payment/);
  assert.ok(book.parameters.some((x) => x.name === "Idempotency-Key"));
  const confirmPayment =
    doc.paths["/api/v1/booking/bookings/{id}/confirm-payment"].post;
  assert.ok("503" in confirmPayment.responses &&
    "422" in confirmPayment.responses,
    "unconfigured payment verifier is documented, not hidden");
  const cancelBooking = doc.paths["/api/v1/booking/bookings/{id}/cancel"].post;
  assert.match(cancelBooking.requestBody.description, /stays pending/,
    "cancelled refund is pending, never claimed paid");

  // Wave 27 platform batch: honest defaults are in the schema.
  const domainVerify =
    doc.paths["/api/v1/site-builder/sites/{id}/domain/verify"].post;
  assert.ok("503" in domainVerify.responses,
    "unconfigured DNS checker is documented, not hidden");
  assert.match(domainVerify.requestBody.description, /pending_dns/);
  const siteCreate = doc.paths["/api/v1/site-builder/sites"].post;
  assert.deepEqual(
    siteCreate.requestBody.content["application/json"].schema.required,
    ["slug", "name", "templateKind"]);
  assert.match(
    siteCreate.requestBody.content["application/json"].schema
      .properties.locale.description, /stored exactly as sent/,
    "site locale non-validation is documented, not hidden");
  const miniCreate = doc.paths["/api/v1/miniapps/apps"].post;
  assert.ok("filesystem" in
    miniCreate.requestBody.content["application/json"].schema.properties,
    "sandbox-banned manifest fields are documented as rejected");
  const upgrade =
    doc.paths["/api/v1/miniapps/installs/{slug}/upgrade"].post;
  assert.ok("422" in upgrade.responses,
    "scope-consent refusal is documented");
  const apiKeyCreate = doc.paths["/api/v1/developer/api-keys"].post;
  assert.match(apiKeyCreate.requestBody.description,
    /NOT an auth path/,
    "api keys not being an auth path is documented, not hidden");
  const searchDocs = doc.paths["/api/v1/search/documents"].post;
  assert.deepEqual(
    searchDocs.requestBody.content["application/json"].schema.required,
    ["id", "title", "type"]);
  assert.match(searchDocs.requestBody.description,
    /reputation derived/,
    "server-derived search reputation is documented");
  const credential = doc.paths["/api/v1/reputation/me/credential"].post;
  assert.ok("503" in credential.responses && "422" in credential.responses,
    "unconfigured credential secret + consent gate documented");
  const invite =
    doc.paths["/api/v1/tenants/{id}/members/invite"].post;
  assert.ok("202" in invite.responses && !("201" in invite.responses),
    "invite-by-identifier is the uniform 202");
  assert.equal(
    invite.responses["202"].content["application/json"].schema
      .properties.data.properties.inviteSent.const, true);
  const myInvites = doc.paths["/api/v1/tenants/my-invites"].get;
  assert.equal(myInvites["x-schema-status"], "documented");
  const termsCreate = doc.paths["/api/v1/identity/terms/versions"].post;
  assert.deepEqual(
    termsCreate.requestBody.content["application/json"].schema.required,
    ["version", "contentRef", "contentHash"],
    "terms admin registration is real-versions-only");
  assert.ok("422" in termsCreate.responses &&
    "409" in termsCreate.responses);

  // Wave 28 growth batch spot checks: honest limits documented.
  const ssoToken = doc.paths["/api/v1/sso/token"].post;
  assert.deepEqual(
    ssoToken.requestBody.content["application/json"].schema
      .properties.grant_type.enum,
    ["authorization_code", "refresh_token"],
    "no password grant exists");
  assert.match(ssoToken.requestBody.description, /form-encoded/,
    "JSON-only token endpoint is documented, not implied OAuth-form");
  const authorize = doc.paths["/api/v1/sso/authorize"].get;
  assert.ok(authorize.parameters.some((p) => p.name === "state"),
    "mandatory state parameter documented");
  assert.ok("503" in doc.paths["/api/v1/sso/userinfo"].get.responses,
    "kill-switch userinfo refusal documented");
  const eligible = doc.paths["/api/v1/ads/eligible"].get;
  assert.deepEqual(eligible.security, [], "serving is public");
  assert.ok("403" in eligible.responses,
    "sensitive context attribute refusal documented");
  const impression = doc.paths["/api/v1/ads/events/impression"].post;
  assert.ok("200" in impression.responses && "201" in impression.responses,
    "idempotent redelivery 200 vs recorded 201 documented");
  assert.match(impression.requestBody.description, /never read/,
    "server-derived viewer identity documented");
  const autoWebhook =
    doc.paths["/api/v1/automation/tenants/{tenantId}/workflows/{id}/webhook"].post;
  assert.ok(autoWebhook.parameters.some(
    (p) => p.name === "x-automation-signature"),
    "webhook signature header documented");
  assert.match(autoWebhook.responses["503"].description, /NO_HANDLER/,
    "unconfigured secret resolver documented, not fake-verified");
  const install =
    doc.paths["/api/v1/automation/templates/{id}/install"].post;
  assert.ok("402" in install.responses,
    "paid install without verifier stays 402, documented");
  const ingest = doc.paths["/api/v1/analytics/events"].post;
  assert.ok("422" in ingest.responses && "200" in ingest.responses,
    "PII rejection and duplicate/opt-out 200 documented");
  // Wave 29 infra/ai/earning batch spot checks: honest limits.
  const fileComplete = doc.paths["/api/v1/files/{id}/complete"].post;
  assert.match(fileComplete.responses["503"].description,
    /UPLOAD_TRANSFER_NOT_CONFIGURED/,
    "unconfigured byte transfer documented, not fake-completed");
  assert.match(
    doc.paths["/api/v1/files/scan-callback"].post
      .responses["503"].description,
    /SCANNER_NOT_CONFIGURED/, "no scanner means no clean verdict");
  assert.match(
    doc.paths["/api/v1/files/links/redeem"].post
      .responses["503"].description,
    /BYTE_DELIVERY_NOT_CONFIGURED/, "link not consumed without delivery");
  assert.deepEqual(
    doc.paths["/api/v1/files/kill-switch"].post.requestBody
      .content["application/json"].schema.required,
    ["flag", "value"], "infra kill-switch reads value, not enabled");
  const verify = doc.paths["/api/v1/audit/verify"].get;
  assert.ok(verify.parameters.some((p) => p.name === "expectedHeadHash"),
    "truncation anchor parameter documented");
  assert.match(
    doc.paths["/api/v1/domains/custom/{domain}/verify"].post
      .responses["200"].description,
    /dns_resolver_not_configured/,
    "no DNS resolver stays honestly pending, not 503 or verified");
  assert.match(
    doc.paths["/api/v1/domains/custom/{domain}/ssl"].post
      .responses["200"].description,
    /ssl_provider_not_configured/, "no SSL provider documented");
  const drill = doc.paths["/api/v1/language/drills"].post;
  assert.match(drill.responses["201"].description, /never returned/,
    "expected drill answer stays server-side");
  assert.deepEqual(
    doc.paths["/api/v1/language/cards/{id}/review"].post.requestBody
      .content["application/json"].schema.required,
    ["grade"], "grade is the one required review field");
  const aiComplete = doc.paths["/api/v1/ai/complete"].post;
  assert.match(aiComplete.responses["503"].description,
    /AI_PROVIDER_NOT_CONFIGURED/,
    "no AI provider documented, not a fabricated answer");
  assert.ok("402" in aiComplete.responses,
    "zero default budget documented");
  assert.deepEqual(doc.paths["/api/v1/ai/status"].get.security, [],
    "ai status is public");
  const order = doc.paths["/api/v1/earning/orders"].post;
  assert.match(order.requestBody.description, /pending_payment/,
    "paid order stays pending without host payment confirmation");
  assert.match(
    doc.paths["/api/v1/earning/my/payouts"].post.requestBody
      .content["application/json"].schema.properties.destinationRef
      .description,
    /RAW_DESTINATION_REJECTED/, "raw account numbers rejected");
  for (const mod of ["files", "audit", "domains", "language", "ai",
    "earning"]) {
    assert.equal(
      doc.paths[`/api/v1/${mod}/kill-switch`].get["x-schema-status"],
      "documented", `${mod} kill-switch documented`);
    assert.equal(
      doc.paths[`/api/v1/${mod}/kill-switch`].post["x-schema-status"],
      "documented", `${mod} kill-switch toggle documented`);
  }
  for (const mod of ["sso", "ads", "automation", "analytics"]) {
    assert.equal(
      doc.paths[`/api/v1/${mod}/kill-switch`].get["x-schema-status"],
      "documented", `${mod} kill-switch documented`);
    assert.equal(
      doc.paths[`/api/v1/${mod}/kill-switch`].post["x-schema-status"],
      "documented", `${mod} kill-switch toggle documented`);
  }


  // Wave 30 money/tenant/rbac completion spot checks: honest limits.
  const tenantKill = doc.paths["/api/v1/tenants/kill-switch"].post;
  assert.deepEqual(
    tenantKill.requestBody.content["application/json"].schema.required,
    ["flag", "enabled"], "tenant kill-switch reads enabled, not value");
  assert.match(tenantKill.responses["400"].description, /VALIDATION_ERROR/,
    "tenant kill-switch has no REASON_REQUIRED code, documented as-is");
  const platformList = doc.paths["/api/v1/tenants/platform-list"].get;
  assert.equal(platformList["x-schema-status"], "documented");
  assert.ok(platformList.parameters.some((x) => x.name === "limit"));
  assert.match(
    doc.paths["/api/v1/tenants/invites/{inviteId}/accept"].post
      .responses["503"].description,
    /only on the not-found path/,
    "membership kill-switch placement documented as implemented");
  assert.match(
    doc.paths["/api/v1/tenants/{id}/suspension"].post.requestBody
      .content["application/json"].schema.properties.suspended.description,
    /Only literal false reactivates/,
    "suspension coercion documented, not hidden");
  const transfer = doc.paths["/api/v1/wallet/transfers"].post;
  assert.deepEqual(
    transfer.requestBody.content["application/json"].schema.required,
    ["fromWalletId", "toWalletId", "amountMinor"]);
  assert.match(transfer.requestBody.description, /pending_provider/,
    "no licensed provider: transfer refusal documented, not fake movement");
  assert.equal(
    doc.paths["/api/v1/wallet/escrow/{id}/dispute"].post["x-schema-status"],
    "documented");
  assert.match(
    doc.paths["/api/v1/wallet/{id}/unfreeze"].post.responses["200"].description,
    /pending_provider/, "unfreeze without provider stays pending, documented");
  const billingHook = doc.paths["/api/v1/billing/webhooks/{gateway}"].post;
  assert.ok(billingHook.parameters.some((x) => x.name === "x-webhook-signature"));
  assert.match(billingHook.responses["503"].description, /GATEWAY_UNAVAILABLE/,
    "no billing gateway configured, documented not hidden");
  assert.match(
    doc.paths["/api/v1/billing/splits/{orderRef}"].get.responses["409"].description,
    /no 404/, "missing split is 409 SPLIT_MISMATCH, documented as-is");
  assert.match(
    doc.paths["/api/v1/payments/providers"].get.responses["200"].description,
    /Empty by default/, "no payments provider registered, documented");
  assert.match(
    doc.paths["/api/v1/payments/summary"].get.responses["200"].content["application/json"]
      .schema.properties.data.properties.source.const,
    /recorded_settlements_only/);
  const rbacCheck = doc.paths["/api/v1/rbac/check"].post;
  assert.equal(rbacCheck["x-schema-status"], "documented");
  assert.match(rbacCheck.requestBody.description, /unknown_permission/,
    "unknown permission is a 200 denial, documented");
  assert.match(
    doc.paths["/api/v1/rbac/assignments"].post.responses["409"].description,
    /TENANT_ROLE_VIA_MEMBERSHIP/,
    "tenant system roles via membership, documented");
  assert.match(
    doc.paths["/api/v1/rbac/me/effective"].get.responses["200"].description,
    /kill switch is off/, "rbac checks fail closed, documented");
  for (const mod of ["wallet", "payments", "rbac"]) {
    const ops = Object.values(doc.paths)
      .flatMap((item) => Object.values(item))
      .filter((op) => op["x-module"] === mod);
    assert.ok(ops.length > 0, `${mod} operations present`);
    assert.ok(ops.every((op) => op["x-schema-status"] === "documented"),
      `every ${mod} operation documented (${ops.length})`);
  }
  // Billing also carries the membership family (steps
  // 531-535): 46 operations, the 26 billing ones
  // documented, exactly the 20 membership ones
  // envelope-only — counted, not waved through.
  const billingOps = Object.entries(doc.paths)
    .flatMap(([path, item]) => Object.values(item)
      .map((op) => [path, op]))
    .filter(([, op]) => op["x-module"] === "billing");
  assert.equal(billingOps.length, 46);
  assert.equal(billingOps.filter(
    ([, op]) => op["x-schema-status"] === "documented").length, 26);
  assert.ok(billingOps
    .filter(([, op]) => op["x-schema-status"] !== "documented")
    .every(([path]) => path.includes("memberships")),
    "only membership operations are envelope-only in billing");
  assert.equal(billingOps.filter(
    ([, op]) => op["x-schema-status"] !== "documented").length, 20);
  // Tenant module also carries the 4 reserved-names routes
  // (steps 46-50): 29 operations, the 25 tenant ones documented,
  // exactly those 4 envelope-only — counted, not waved through.
  const tenantOps = Object.entries(doc.paths)
    .flatMap(([path, item]) => Object.values(item)
      .map((op) => [path, op]))
    .filter(([, op]) => op["x-module"] === "tenant");
  assert.equal(tenantOps.length, 29);
  assert.deepEqual(
    tenantOps.filter(([, op]) => op["x-schema-status"] !== "documented")
      .map(([path]) => path).sort(),
    ["/api/v1/reserved-names", "/api/v1/reserved-names/check",
      "/api/v1/reserved-names/dynamic",
      "/api/v1/reserved-names/dynamic/{name}"]);
  assert.equal(
    tenantOps.filter(([, op]) => op["x-schema-status"] === "documented")
      .length, 25);

  assert.deepEqual(validateOpenApiDocument(doc), []);
});

test("override validation: malformed overrides fail loud, summary-only is not documented", () => {
  const bad = (overrides, pattern) =>
    assert.throws(() => buildOpenApiDocument(SAMPLE, { overrides }), pattern);
  bad({ "POST /api/v1/auth/login": { operationId: "x" } }, /unknown key "operationId"/);
  bad({ "POST /api/v1/auth/login": { summary: "  " } }, /summary must be/);
  bad({ "POST /api/v1/auth/login": { requestBody: {} } }, /requestBody needs content/);
  bad({ "POST /api/v1/auth/login": { responses: { "2XX": { description: "x" } } } },
    /not an exact status code/);
  bad({ "POST /api/v1/auth/login": { responses: { "200": {} } } },
    /needs a description/);
  bad({
    "POST /api/v1/auth/login": {
      requestBody: { content: { "application/json": { schema: {
        type: "object", required: ["email"], properties: {},
      } } } },
    },
  }, /required field "email" has no property schema/);
  bad({
    "POST /api/v1/auth/login": {
      requestBody: { content: { "application/json": { schema: {
        type: "object", properties: { email: { type: "str" } },
      } } } },
    },
  }, /bad schema type/);
  bad({
    "POST /api/v1/auth/login": {
      requestBody: { content: { "application/json": { schema: {
        type: "object", properties: { email: { type: "string", pattern: "(" } },
      } } } },
    },
  }, /pattern does not compile/);
  // Numeric bounds: negative minimum/maximum/exclusive bounds are
  // legitimate (utcOffsetMinutes [-720, 840]); contradictory or
  // non-numeric bounds and bad counts fail loud.
  const withSchema = (schema) => ({
    "POST /api/v1/auth/login": {
      requestBody: { content: { "application/json": { schema } } },
    },
  });
  const negDoc = buildOpenApiDocument(SAMPLE, {
    overrides: withSchema({
      type: "object",
      properties: {
        utcOffsetMinutes: { type: "integer", minimum: -720, maximum: 840 },
        delta: { type: "number", exclusiveMinimum: -1.5, exclusiveMaximum: -0.5 },
        belowZero: { type: "integer", maximum: -1 },
      },
    }),
  });
  const negProps = negDoc.paths["/api/v1/auth/login"].post
    .requestBody.content["application/json"].schema.properties;
  assert.equal(negProps.utcOffsetMinutes.minimum, -720);
  assert.equal(negProps.delta.exclusiveMinimum, -1.5);
  assert.equal(negProps.belowZero.maximum, -1);
  bad(withSchema({ type: "integer", minimum: 10, maximum: 5 }),
    /minimum \(10\) exceeds maximum \(5\)/);
  bad(withSchema({ type: "integer", minimum: -5, maximum: -10 }),
    /exceeds maximum/);
  bad(withSchema({ type: "number", exclusiveMinimum: 5, maximum: 5 }),
    /exclusiveMinimum.*must be below maximum/);
  bad(withSchema({ type: "number", minimum: 5, exclusiveMaximum: 5 }),
    /exclusiveMaximum.*must be above minimum/);
  bad(withSchema({ type: "number", exclusiveMinimum: 1, exclusiveMaximum: 1 }),
    /exclusiveMinimum.*must be below exclusiveMaximum/);
  bad(withSchema({ type: "integer", minimum: "-720" }),
    /minimum must be a finite number/);
  bad(withSchema({ type: "integer", maximum: Number.NaN }),
    /maximum must be a finite number/);
  bad(withSchema({ type: "integer", exclusiveMinimum: true }),
    /exclusiveMinimum must be a finite number/);
  bad(withSchema({ type: "string", minLength: -1 }),
    /minLength must be a non-negative integer/);
  bad(withSchema({ type: "string", minLength: 2.5 }),
    /minLength must be a non-negative integer/);
  bad(withSchema({ type: "string", minLength: 5, maxLength: 2 }),
    /minLength \(5\) exceeds maxLength \(2\)/);
  bad(withSchema({ type: "array", minItems: 3, maxItems: 1 }),
    /minItems \(3\) exceeds maxItems \(1\)/);
  bad(withSchema({ type: "number", multipleOf: 0 }),
    /multipleOf must be a positive finite number/);
  bad(withSchema({ type: "number", multipleOf: -2 }),
    /multipleOf must be a positive finite number/);
  // A stale core override (route renamed away) is the same loud fail.
  bad({ "POST /api/v1/auth/sign-in": { summary: "x" } }, /stale OpenAPI override/);

  const doc = buildOpenApiDocument(SAMPLE, {
    overrides: { "POST /api/v1/auth/login": { summary: "Log in" } },
  });
  assert.equal(doc.paths["/api/v1/auth/login"].post["x-schema-status"],
    "envelope-only", "prose alone must not claim documented schema");
});

test("live openapi.json serves injected overrides (wired app passes CORE)", async () => {
  const app = await createApp({
    authVerifier: async () => ({
      accountId: "ops-1", permissions: ["platform.audit.read"],
    }),
    openApiOverrides: {
      "GET /api/v1/openapi.json": {
        summary: "This document",
        responses: {
          "200": {
            description: "The OpenAPI document in the standard envelope.",
            content: { "application/json": { schema: { type: "object" } } },
          },
        },
      },
    },
  });
  const { port } = await app.start(0);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/openapi.json`, {
      headers: { authorization: "Bearer <redacted>" },
    });
    assert.equal(res.status, 200);
    const { data } = await res.json();
    const op = data.paths["/api/v1/openapi.json"].get;
    assert.equal(op["x-schema-status"], "documented");
    assert.equal(op.summary, "This document");
  } finally {
    await app.close();
  }
});

test("live wired openapi.json serves the same CORE overrides as docs/api", async () => {
  const app = await createWiredApp({ loadModuleCode: false, rateLimit: false });
  const { port } = await app.start(0);
  const base = `http://127.0.0.1:${port}`;
  const cookies = new Map();
  const req = async (method, path, body) => {
    const headers = {};
    if (cookies.size) {
      headers.cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    }
    const csrf = [...cookies].find(([k]) => k.endsWith("csrf"))?.[1];
    if (csrf && method !== "GET") headers["x-csrf-token"] = csrf;
    if (body !== undefined) headers["content-type"] = "application/json";
    const res = await fetch(`${base}${path}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const setCookie of res.headers.getSetCookie()) {
      const [pair] = setCookie.split(";");
      const eq = pair.indexOf("=");
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (value === "" || /max-age=0/i.test(setCookie)) cookies.delete(name);
      else cookies.set(name, value);
    }
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  try {
    // "test" in the fixture keeps the secret scanner's placeholder
    // exemption honest: this is a throwaway test credential, not a
    // real one, and the scanner rule itself stays as strict as ever.
    const password = "openapi-test-proof-9";
    const registered = await req("POST", "/api/v1/auth/register", {
      email: "openapi_person@example.com", handle: "openapi_person",
      displayName: "OpenAPI Person", password, dateOfBirth: "1995-01-01",
      termsAccepted: true, termsVersion: "v1",
    });
    assert.equal(registered.status, 202, JSON.stringify(registered.json));
    const login = await req("POST", "/api/v1/auth/login", {
      email: "openapi_person@example.com", password,
    });
    assert.equal(login.status, 200, JSON.stringify(login.json));
    // Ops gate: host bootstrap, exactly as a real deployment would.
    app.services.rbac.bootstrapPlatformSuperAdmin(login.json.data.accountId,
      { by: "host", reason: "openapi live-document proof" });
    const res = await req("GET", "/api/v1/openapi.json");
    assert.equal(res.status, 200, JSON.stringify(res.json).slice(0, 200));
    const live = res.json.data;
    // The live document is the generator output for this app's own
    // route table WITH the CORE overrides — not envelope-only stubs.
    assert.deepEqual(live,
      buildOpenApiDocument(app.router.list(), { overrides: CORE_SCHEMA_OVERRIDES }));
    const documented = Object.values(live.paths)
      .flatMap((item) => Object.values(item))
      .filter((op) => op["x-schema-status"] === "documented");
    assert.equal(documented.length, 669);
    const payout = live.paths["/api/v1/wallet/payouts"].post;
    assert.equal(payout["x-schema-status"], "documented");
    assert.deepEqual(
      payout.requestBody.content["application/json"].schema.required,
      ["walletId", "amountMinor", "destinationRef"]);
  } finally {
    await app.close();
  }
});

test("override split: per-module files stay pushable, merge fails on duplicates", async () => {
  // Wave 28: the single overrides file outgrew the auto-push
  // per-file limit (tools/auto_push.py MAX_FILE_BYTES = 450 KiB)
  // and was skipped. Every module file plus the aggregator must
  // stay under it, or the push silently drops documentation again.
  const dir = new URL("../openapi-overrides/", import.meta.url);
  const names = (await readdir(dir)).filter((n) => n.endsWith(".js")).sort();
  assert.equal(names.length, OVERRIDE_MODULES.length + 1,
    "one file per override module plus helpers.js");
  for (const name of names) {
    const { size } = await stat(new URL(name, dir));
    assert.ok(size < 450 * 1024, `${name} is ${size} bytes, over the push limit`);
  }
  const agg = await stat(new URL("../openapi-overrides.js", import.meta.url));
  assert.ok(agg.size < 450 * 1024, `aggregator is ${agg.size} bytes`);
  const total = OVERRIDE_MODULES
    .reduce((n, m) => n + Object.keys(m.overrides).length, 0);
  assert.equal(total, Object.keys(CORE_SCHEMA_OVERRIDES).length,
    "module counts sum to the merged total (no shadowing)");
  assert.throws(() => mergeOverrideModules([
    { module: "a", overrides: { "GET /x": {} } },
    { module: "b", overrides: { "GET /x": {} } },
  ]), /duplicate OpenAPI override for "GET \/x" in modules "a" and "b"/);
});

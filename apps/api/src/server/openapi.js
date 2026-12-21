/**
 * OpenAPI 3.1 generation from the live route table (Wave 20 Dev3).
 *
 * Source of truth is `router.list()` — the routes actually mounted,
 * with the permission each was registered under (wiring may override
 * a module's own declared permission, so static parsing of routes.*
 * files would document a system that is not the one running).
 * Developer-docs rule (volume-01, V1-API-08): the document is
 * generated from the implementation, never hand-maintained, and
 * drift between document and implementation blocks release —
 * `tools/generate-openapi.mjs --check` plus the drift test in
 * tests/openapi.test.js enforce that against docs/api/openapi.json.
 *
 * Honest limit, stated in the document itself: the route table
 * carries method + path + permission + module only, so per-endpoint
 * request/response body schemas are NOT invented here. Operations
 * without a schema override are marked
 * `x-schema-status: "envelope-only"` and bodies are the proven
 * envelope from app.js/errors.js
 * ({ data, requestId } / { error: { code, message: {en,bn},
 * details? }, requestId }) with free-form `data`. Real schemas for
 * the core routes live in openapi-overrides/ (one file per module,
 * merged by openapi-overrides.js; read out of the
 * handlers/services, never guessed) and are passed via `overrides`
 * (keyed "METHOD /path"); an override naming a route that no longer
 * exists throws, and a malformed override throws too, so stale or
 * broken documentation cannot survive silently.
 *
 * Output is deterministic (paths, methods, tags and operations
 * sorted; no timestamps) so --check is a byte comparison.
 */
import { assertValidPermission, isDottedPermission, isPublicPermission } from "./permissions.js";
import { HTTP_METHODS } from "./router.js";
import { CSRF_HEADER } from "./session.js";

export const OPENAPI_VERSION = "3.1.0";
export const OPENAPI_INFO = Object.freeze({
  title: "MAIN API",
  version: "1.0.0",
  description:
    "Generated from the live route table (router.list()) by " +
    "apps/api/src/server/openapi.js — do not hand-edit; regenerate " +
    "with `npm run openapi:generate` and verify with " +
    "`npm run openapi:check`. Every response uses the envelope " +
    "{ data, requestId } on success and { error: { code, " +
    "message: { en, bn }, details? }, requestId } on error. " +
    "Core routes (auth, every tenant/rbac/wallet/billing/payments " +
    "route, institution onboarding, exam attempt " +
    "start/submit, fees invoices/collections, community, chat, " +
    "support, notifications, the learning/courses/books/shop " +
    "core catalog, authoring, enrolment, reading and checkout " +
    "routes, every sso/ads/automation/analytics route, and " +
    "every files/audit/domains/language/ai/earning route) " +
    "carry real body " +
    "schemas read from the handlers " +
    "(x-schema-status: documented); every other operation is " +
    "envelope-only — the route table does not carry body schemas, " +
    "so none are invented. Authentication is " +
    "the session cookie only (no bearer tokens in the wired app); " +
    "cookie-authenticated writes must also send the x-csrf-token " +
    "header. x-permission is the exact gate the server enforces: " +
    "\"public\" needs no session, \"public:signature-verified\" is a " +
    "webhook whose handler verifies the provider signature, " +
    "\"authenticated\" needs any verified session, and a dotted " +
    "code additionally needs that RBAC grant (deny-by-default).",
});

const UNSAFE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
// Canonical operation order inside a path item (OpenAPI field order).
const METHOD_ORDER = ["get", "post", "put", "patch", "delete", "head", "options"];

/** Router pattern "/api/v1/wallet/:id/confirm" -> "/api/v1/wallet/{id}/confirm". */
export function toOpenApiPath(pattern) {
  if (typeof pattern !== "string" || !pattern.startsWith("/")) {
    throw new TypeError(`route pattern must start with "/": ${pattern}`);
  }
  const segments = pattern.split("/").filter(Boolean);
  const out = segments.map((seg, i) => {
    if (seg === "*") {
      if (i !== segments.length - 1) throw new TypeError(`"*" is only allowed as the last segment: ${pattern}`);
      return "{wildcard}";
    }
    if (seg.startsWith(":")) {
      const name = seg.slice(1);
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new TypeError(`bad param name in ${pattern}`);
      return `{${name}}`;
    }
    return seg;
  });
  return `/${out.join("/")}`;
}

function pathParams(pattern) {
  const params = [];
  for (const seg of pattern.split("/").filter(Boolean)) {
    if (seg === "*") {
      params.push({
        name: "wildcard",
        in: "path",
        required: true,
        description:
          "Function-style handler mount: the module dispatches on the " +
          "remaining path internally, so sub-paths are not separate " +
          "operations in this document.",
        schema: { type: "string" },
      });
    } else if (seg.startsWith(":")) {
      params.push({
        name: seg.slice(1),
        in: "path",
        required: true,
        schema: { type: "string" },
      });
    }
  }
  return params;
}

/**
 * Deterministic operationId: module_method_path-segments, params as
 * "by-<name>", wildcard as "wildcard". Collisions are a hard error
 * in buildOpenApiDocument (two routes must never share an id — SDK
 * generators key on it).
 */
export function operationIdFor({ method, path: pattern, module: moduleName }) {
  const parts = [moduleName ?? "server", String(method).toLowerCase()];
  for (const seg of String(pattern).split("/").filter(Boolean)) {
    if (seg === "*") parts.push("wildcard");
    else if (seg.startsWith(":")) parts.push(`by-${seg.slice(1)}`);
    else parts.push(seg);
  }
  if (parts.length === 2) parts.push("root");
  return parts.join("_").replace(/[^A-Za-z0-9_]+/g, "_");
}

function permissionDescription(permission) {
  if (permission === "public") return "Public: no session required.";
  if (permission === "public:signature-verified") {
    return "Signed webhook: no session; the handler verifies the provider signature before acting.";
  }
  if (permission === "authenticated") return "Any verified session.";
  return `Verified session plus the RBAC grant \`${permission}\` (deny-by-default; tenant.* codes also need a session-bound tenant).`;
}

const OVERRIDE_KEYS = new Set(["summary", "description", "requestBody", "responses", "parameters"]);
const SCHEMA_TYPES = new Set(["string", "number", "integer", "boolean", "object", "array", "null"]);

/**
 * Structural validation of one schema override (Wave 22): a broken
 * override must fail generation loudly, exactly like a stale one —
 * otherwise a typo'd schema ships as "documented" documentation that
 * no client can use. This checks shape, not truth: whether the fields
 * match the handler is the override author's counted review
 * (openapi-overrides.js header) plus the drift test.
 */
function validateSchemaNode(node, where, fail) {
  if (!node || typeof node !== "object" || Array.isArray(node)) {
    fail(`${where}: schema must be an object`);
  }
  if (node.type !== undefined) {
    const types = Array.isArray(node.type) ? node.type : [node.type];
    if (!types.length || types.some((t) => !SCHEMA_TYPES.has(t))) {
      fail(`${where}: bad schema type ${JSON.stringify(node.type)}`);
    }
  }
  if (node.enum !== undefined && (!Array.isArray(node.enum) || node.enum.length === 0)) {
    fail(`${where}: enum must be a non-empty array`);
  }
  if (node.required !== undefined) {
    if (!Array.isArray(node.required) ||
        node.required.some((r) => typeof r !== "string" || !r)) {
      fail(`${where}: required must be an array of field names`);
    }
    if (node.properties !== undefined) {
      for (const name of node.required) {
        if (!(name in node.properties)) {
          fail(`${where}: required field "${name}" has no property schema`);
        }
      }
    }
  }
  if (node.properties !== undefined) {
    if (!node.properties || typeof node.properties !== "object" ||
        Array.isArray(node.properties)) {
      fail(`${where}: properties must be an object`);
    }
    for (const [name, sub] of Object.entries(node.properties)) {
      validateSchemaNode(sub, `${where}.properties.${name}`, fail);
    }
  }
  if (node.items !== undefined) validateSchemaNode(node.items, `${where}.items`, fail);
  for (const key of ["oneOf", "anyOf", "allOf"]) {
    if (node[key] !== undefined) {
      if (!Array.isArray(node[key]) || node[key].length === 0) {
        fail(`${where}: ${key} must be a non-empty array`);
      }
      node[key].forEach((sub, i) => validateSchemaNode(sub, `${where}.${key}[${i}]`, fail));
    }
  }
  if (node.not !== undefined) validateSchemaNode(node.not, `${where}.not`, fail);
  if (node.additionalProperties !== undefined &&
      typeof node.additionalProperties === "object" &&
      node.additionalProperties !== null) {
    validateSchemaNode(node.additionalProperties, `${where}.additionalProperties`, fail);
  }
  // Length/item/property counts are non-negative integers (JSON
  // Schema); numeric bounds are any finite number — a negative
  // minimum is legitimate (e.g. utcOffsetMinutes in [-720, 840])
  // and must not be rejected just for its sign. In OpenAPI 3.1
  // exclusiveMinimum/exclusiveMaximum are numbers, not booleans.
  for (const key of ["minLength", "maxLength", "minItems", "maxItems",
                     "minProperties", "maxProperties"]) {
    if (node[key] !== undefined &&
        (!Number.isInteger(node[key]) || node[key] < 0)) {
      fail(`${where}: ${key} must be a non-negative integer`);
    }
  }
  for (const key of ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum"]) {
    if (node[key] !== undefined &&
        (typeof node[key] !== "number" || !Number.isFinite(node[key]))) {
      fail(`${where}: ${key} must be a finite number`);
    }
  }
  if (node.multipleOf !== undefined &&
      (typeof node.multipleOf !== "number" || !Number.isFinite(node.multipleOf) ||
       node.multipleOf <= 0)) {
    fail(`${where}: multipleOf must be a positive finite number`);
  }
  // Contradictory bounds document an empty value set no client can
  // satisfy — a typo'd bound must fail loudly, not ship.
  for (const [lo, hi] of [["minLength", "maxLength"], ["minItems", "maxItems"],
                          ["minProperties", "maxProperties"], ["minimum", "maximum"]]) {
    if (node[lo] !== undefined && node[hi] !== undefined && node[lo] > node[hi]) {
      fail(`${where}: ${lo} (${node[lo]}) exceeds ${hi} (${node[hi]})`);
    }
  }
  if (node.exclusiveMinimum !== undefined && node.maximum !== undefined &&
      node.exclusiveMinimum >= node.maximum) {
    fail(`${where}: exclusiveMinimum (${node.exclusiveMinimum}) must be below maximum (${node.maximum})`);
  }
  if (node.exclusiveMaximum !== undefined && node.minimum !== undefined &&
      node.exclusiveMaximum <= node.minimum) {
    fail(`${where}: exclusiveMaximum (${node.exclusiveMaximum}) must be above minimum (${node.minimum})`);
  }
  if (node.exclusiveMinimum !== undefined && node.exclusiveMaximum !== undefined &&
      node.exclusiveMinimum >= node.exclusiveMaximum) {
    fail(`${where}: exclusiveMinimum (${node.exclusiveMinimum}) must be below exclusiveMaximum (${node.exclusiveMaximum})`);
  }
  if (node.pattern !== undefined) {
    if (typeof node.pattern !== "string") fail(`${where}: pattern must be a string`);
    try { new RegExp(node.pattern); } catch { fail(`${where}: pattern does not compile`); }
  }
}

function validateContentSchemas(content, where, fail) {
  if (content === undefined) return;
  if (!content || typeof content !== "object" || Array.isArray(content)) {
    fail(`${where}: content must be an object`);
  }
  for (const [media, entry] of Object.entries(content)) {
    if (!entry || typeof entry !== "object") fail(`${where}.content.${media}: must be an object`);
    if (entry.schema !== undefined) {
      validateSchemaNode(entry.schema, `${where}.content.${media}.schema`, fail);
    }
  }
}

export function validateSchemaOverride(key, override) {
  const fail = (msg) => {
    throw new TypeError(`invalid OpenAPI override for "${key}": ${msg} (SPEC_DRIFT)`);
  };
  if (!override || typeof override !== "object" || Array.isArray(override)) {
    fail("override must be an object");
  }
  for (const name of Object.keys(override)) {
    if (!OVERRIDE_KEYS.has(name)) {
      fail(`unknown key "${name}" (allowed: ${[...OVERRIDE_KEYS].join(", ")}); ` +
        "operationId/tags/x-permission are route facts, never overridable");
    }
  }
  for (const name of ["summary", "description"]) {
    if (override[name] !== undefined &&
        (typeof override[name] !== "string" || !override[name].trim())) {
      fail(`${name} must be a non-empty string`);
    }
  }
  if (override.requestBody !== undefined) {
    const body = override.requestBody;
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      fail("requestBody must be an object");
    }
    if (body.$ref === undefined && body.content === undefined) {
      fail("requestBody needs content (or a $ref); an empty body documents nothing");
    }
    validateContentSchemas(body.content, "requestBody", fail);
  }
  if (override.responses !== undefined) {
    if (!override.responses || typeof override.responses !== "object" ||
        Array.isArray(override.responses) ||
        Object.keys(override.responses).length === 0) {
      fail("responses must be a non-empty object keyed by status code");
    }
    for (const [status, response] of Object.entries(override.responses)) {
      if (!/^[1-5][0-9][0-9]$/.test(status) && status !== "default") {
        fail(`responses key "${status}" is not an exact status code`);
      }
      if (!response || typeof response !== "object" || Array.isArray(response)) {
        fail(`responses.${status} must be an object`);
      }
      if (response.$ref === undefined &&
          (typeof response.description !== "string" || !response.description.trim())) {
        fail(`responses.${status} needs a description`);
      }
      validateContentSchemas(response.content, `responses.${status}`, fail);
    }
  }
  if (override.parameters !== undefined) {
    if (!Array.isArray(override.parameters)) fail("parameters must be an array");
    override.parameters.forEach((param, i) => {
      if (!param || typeof param !== "object") fail(`parameters[${i}] must be an object`);
      if (param.$ref !== undefined) return;
      if (typeof param.name !== "string" || !param.name ||
          !["query", "header", "path", "cookie"].includes(param.in)) {
        fail(`parameters[${i}] needs a name and in: query|header|path|cookie`);
      }
      if (param.schema !== undefined) {
        validateSchemaNode(param.schema, `parameters[${i}].schema`, fail);
      }
    });
  }
  return override;
}

function operationFor(route, override) {
  const method = String(route.method).toUpperCase();
  const { path: pattern, permission } = route;
  const moduleName = route.module ?? "server";
  const unsafe = UNSAFE_METHODS.has(method);
  const gated = !isPublicPermission(permission);

  const parameters = [...pathParams(pattern)];
  if (unsafe && gated) {
    // app.js checkCsrf: cookie-authenticated writes on non-public
    // routes must echo the session-bound token. Public writes get
    // the Origin check only; signed webhooks are exempt.
    parameters.push({ $ref: "#/components/parameters/CsrfToken" });
  }

  const responses = { "2XX": { $ref: "#/components/responses/Success" } };
  if (unsafe) {
    responses["400"] = { $ref: "#/components/responses/BadRequest" };
    responses["413"] = { $ref: "#/components/responses/PayloadTooLarge" };
    responses["415"] = { $ref: "#/components/responses/UnsupportedMediaType" };
  }
  if (gated) {
    responses["401"] = { $ref: "#/components/responses/Unauthenticated" };
    responses["403"] = { $ref: "#/components/responses/Forbidden" };
  }
  // Rate limiting is global (app.js); GET /health is the one exempt
  // liveness probe, so it must not claim a 429 it never returns.
  if (!(method === "GET" && pattern === "/health")) {
    responses["429"] = { $ref: "#/components/responses/RateLimited" };
  }
  responses["500"] = { $ref: "#/components/responses/InternalError" };

  const operation = {
    operationId: operationIdFor(route),
    summary: `${method} ${pattern}`,
    description: permissionDescription(permission),
    tags: [moduleName],
    "x-module": moduleName,
    "x-permission": permission,
    "x-schema-status": "envelope-only",
    // Public operations explicitly opt out of the document-level
    // security requirement; gated ones inherit the session cookie.
    ...(gated ? {} : { security: [] }),
    ...(parameters.length ? { parameters } : {}),
    ...(unsafe ? { requestBody: { $ref: "#/components/requestBodies/JsonObjectBody" } } : {}),
    responses,
  };
  if (pattern.endsWith("/*")) operation["x-wildcard-handler"] = true;

  if (override) {
    // A real schema replaces the envelope-only marker; anything the
    // override does not name stays generated. operationId, tags and
    // x-permission are facts of the route table, never overridable.
    // A summary-only override is prose, not schema: it must not claim
    // "documented" while the body is still free-form.
    validateSchemaOverride(`${method} ${pattern}`, override);
    const { summary, description, requestBody, responses: extraResponses, parameters: extraParameters } = override;
    if (summary !== undefined) operation.summary = summary;
    if (description !== undefined) operation.description = description;
    if (requestBody !== undefined) operation.requestBody = requestBody;
    if (extraParameters !== undefined) {
      operation.parameters = [...(operation.parameters ?? []), ...extraParameters];
    }
    if (extraResponses !== undefined) {
      Object.assign(operation.responses, extraResponses);
      // An exact 2xx from the handler replaces the generated 2XX
      // placeholder; keeping both would document a status range the
      // route never returns alongside the one it does.
      if (Object.keys(extraResponses).some((s) => /^2[0-9][0-9]$/.test(s))) {
        delete operation.responses["2XX"];
      }
    }
    if (requestBody !== undefined || extraResponses !== undefined) {
      operation["x-schema-status"] = "documented";
    }
  }
  return operation;
}

function components() {
  const errorResponse = (description) => ({
    description,
    content: {
      "application/json": { schema: { $ref: "#/components/schemas/ErrorEnvelope" } },
    },
  });
  return {
    securitySchemes: {
      sessionCookie: {
        type: "apiKey",
        in: "cookie",
        name: "__Host-session",
        description:
          "HttpOnly session cookie issued at login (name is `session` " +
          "only in the insecure dev opt-out SESSION_COOKIE_SECURE=false). " +
          "The wired app accepts no bearer token and ignores identity " +
          "headers (x-user-id, x-tenant-id, ...).",
      },
    },
    parameters: {
      CsrfToken: {
        name: CSRF_HEADER,
        in: "header",
        required: false,
        description:
          "Session-bound CSRF token (readable __Host-csrf cookie, or " +
          "GET /api/v1/auth/csrf). Required on cookie-authenticated " +
          "writes to non-public routes; missing/mismatched is 403 " +
          "CSRF_FORBIDDEN.",
        schema: { type: "string" },
      },
    },
    requestBodies: {
      JsonObjectBody: {
        required: false,
        description:
          "JSON object body (empty body is accepted by the pipeline " +
          "and treated as {}). Fields are module-specific and not yet " +
          "schema-described — see x-schema-status. Non-JSON content " +
          "types are 415; bodies over the server cap are 413.",
        content: {
          "application/json": { schema: { $ref: "#/components/schemas/JsonObject" } },
        },
      },
    },
    schemas: {
      JsonObject: {
        type: "object",
        additionalProperties: true,
        description: "Free-form JSON object; per-endpoint fields are not yet schema-described.",
      },
      SuccessEnvelope: {
        type: "object",
        required: ["data", "requestId"],
        properties: {
          data: {
            description: "Module-specific payload (free-form until per-endpoint schemas land).",
          },
          requestId: { type: "string", format: "uuid" },
        },
        additionalProperties: false,
      },
      BilingualMessage: {
        type: "object",
        required: ["en", "bn"],
        properties: {
          en: { type: "string" },
          bn: { type: "string" },
        },
        additionalProperties: false,
      },
      ErrorEnvelope: {
        type: "object",
        required: ["error", "requestId"],
        properties: {
          error: {
            type: "object",
            required: ["code", "message"],
            properties: {
              code: { type: "string", description: "Machine-readable error code, e.g. PERMISSION_DENIED." },
              // Steps 161-165: catalog-known codes also carry the
              // catalog title/guidance/retryable (bn+en); fields and
              // retryAfterSeconds appear only where they apply.
              title: { $ref: "#/components/schemas/BilingualMessage" },
              message: { $ref: "#/components/schemas/BilingualMessage" },
              guidance: { $ref: "#/components/schemas/BilingualMessage" },
              retryable: { type: "boolean", description: "True only where retrying can help; a retry path is never faked onto a non-retryable error." },
              localeFallback: { type: "boolean", description: "Present and true only when a legacy catalog entry is missing one language and the other is served honestly instead of blank." },
              fields: {
                type: "array",
                maxItems: 20,
                items: {
                  type: "object",
                  required: ["field", "code", "message", "guidance"],
                  properties: {
                    field: { type: "string" },
                    code: { type: "string" },
                    message: { $ref: "#/components/schemas/BilingualMessage" },
                    guidance: { $ref: "#/components/schemas/BilingualMessage" },
                  },
                  additionalProperties: false,
                },
                description: "Field-level errors, each with bn+en message and guidance; absent when the failure is not field-specific.",
              },
              retryAfterSeconds: { type: "integer", minimum: 1, description: "Seconds to wait before retrying; only on retryable errors where a delay applies." },
              details: {
                type: "object",
                additionalProperties: true,
                description: "Scrubbed machine detail (never secrets/PII); absent when none.",
              },
            },
            additionalProperties: false,
          },
          requestId: { type: "string", format: "uuid" },
        },
        additionalProperties: false,
      },
    },
    responses: {
      Success: {
        description:
          "Success envelope. The exact 2xx status is module-specific " +
          "(200 reads, 201 creates, 202 accepted) and not carried by " +
          "the route table, so it is documented as 2XX, not guessed.",
        content: {
          "application/json": { schema: { $ref: "#/components/schemas/SuccessEnvelope" } },
        },
      },
      BadRequest: errorResponse("400 BAD_REQUEST / INVALID_JSON — malformed JSON or a body that is not a JSON object, or module validation failure."),
      Unauthenticated: errorResponse("401 UNAUTHENTICATED — no verified session (501 AUTH_NOT_CONFIGURED on a server with no verifier wired)."),
      Forbidden: errorResponse("403 PERMISSION_DENIED (missing RBAC grant / tenant context) or CSRF_FORBIDDEN (origin or x-csrf-token mismatch)."),
      PayloadTooLarge: errorResponse("413 PAYLOAD_TOO_LARGE — body over the server cap (1 MB by default)."),
      UnsupportedMediaType: errorResponse("415 UNSUPPORTED_MEDIA_TYPE — writes must be application/json."),
      RateLimited: {
        ...errorResponse("429 RATE_LIMITED — per-IP (and per-account) fixed-window limit; retry after the stated delay."),
        headers: {
          "Retry-After": { description: "Seconds to wait before retrying.", schema: { type: "integer" } },
          "RateLimit-Limit": { schema: { type: "integer" } },
          "RateLimit-Remaining": { schema: { type: "integer" } },
          "RateLimit-Reset": { schema: { type: "integer" } },
        },
      },
      InternalError: errorResponse("500 INTERNAL — internals are never leaked in the body; quote the requestId when reporting."),
    },
  };
}

/**
 * Build the document from route-table rows
 * ({ method, path, permission, module } — router.list() shape).
 * Throws on duplicate routes, duplicate operationIds, invalid
 * methods/permissions, and stale overrides: a document that cannot
 * be generated truthfully must fail loudly, not drift quietly.
 */
export function buildOpenApiDocument(routes, { info = OPENAPI_INFO, overrides = {} } = {}) {
  if (!Array.isArray(routes)) throw new TypeError("routes must be an array (router.list())");
  const seenRoutes = new Set();
  const seenOperationIds = new Map();
  const paths = {};
  const tagCounts = new Map();

  const sorted = [...routes].sort((a, b) =>
    String(a.path).localeCompare(String(b.path)) ||
    METHOD_ORDER.indexOf(String(a.method).toLowerCase()) -
      METHOD_ORDER.indexOf(String(b.method).toLowerCase()));

  for (const route of sorted) {
    const method = String(route?.method ?? "").toUpperCase();
    if (!HTTP_METHODS.includes(method)) throw new TypeError(`unsupported method: ${route?.method}`);
    assertValidPermission(route.permission, `${method} ${route.path}`);
    const key = `${method} ${route.path}`;
    if (seenRoutes.has(key)) throw new Error(`duplicate route ${key} in route table`);
    seenRoutes.add(key);

    const operation = operationFor({ ...route, method }, overrides[key]);
    const clash = seenOperationIds.get(operation.operationId);
    if (clash) {
      throw new Error(`operationId collision "${operation.operationId}" for ${clash} and ${key}`);
    }
    seenOperationIds.set(operation.operationId, key);

    const openApiPath = toOpenApiPath(route.path);
    paths[openApiPath] ??= {};
    paths[openApiPath][method.toLowerCase()] = operation;
    const moduleName = route.module ?? "server";
    tagCounts.set(moduleName, (tagCounts.get(moduleName) ?? 0) + 1);
  }

  for (const key of Object.keys(overrides)) {
    if (!seenRoutes.has(key)) {
      throw new Error(`stale OpenAPI override for "${key}": no such route in the route table (SPEC_DRIFT)`);
    }
  }

  // Re-emit paths in sorted order with canonical method order, so
  // shuffled input still produces byte-identical output.
  const orderedPaths = {};
  for (const p of Object.keys(paths).sort()) {
    orderedPaths[p] = {};
    for (const m of METHOD_ORDER) {
      if (paths[p][m]) orderedPaths[p][m] = paths[p][m];
    }
  }

  return {
    openapi: OPENAPI_VERSION,
    info: { ...info },
    servers: [{ url: "/", description: "Same origin as the API server; no public domain is claimed." }],
    security: [{ sessionCookie: [] }],
    tags: [...tagCounts.keys()].sort().map((name) => ({
      name,
      description: `${tagCounts.get(name)} operation(s) registered by the "${name}" module.`,
    })),
    paths: orderedPaths,
    components: components(),
  };
}

/** Canonical serialization: the exact bytes docs/api/openapi.json must hold. */
export function serializeOpenApiDocument(doc) {
  return `${JSON.stringify(doc, null, 2)}\n`;
}

/**
 * Structural self-check (no external validator dependency): every
 * operationId unique, every templated path param declared, every
 * $ref resolvable inside the document, every tag declared, every
 * operation has responses, dotted x-permission implies security.
 * Returns a list of problems ([] = structurally sound). This is a
 * consistency check, not a full OpenAPI schema validation — stated
 * as such wherever it is used.
 */
export function validateOpenApiDocument(doc) {
  const problems = [];
  if (doc?.openapi !== OPENAPI_VERSION) problems.push(`openapi must be ${OPENAPI_VERSION}`);
  if (!doc?.info?.title || !doc?.info?.version) problems.push("info.title/info.version required");
  const declaredTags = new Set((doc?.tags ?? []).map((t) => t.name));
  const operationIds = new Set();
  let operations = 0;

  const resolveRef = (ref) => {
    if (!ref.startsWith("#/")) return false;
    let node = doc;
    for (const part of ref.slice(2).split("/")) {
      node = node?.[part.replace(/~1/g, "/").replace(/~0/g, "~")];
      if (node === undefined) return false;
    }
    return true;
  };
  const checkRefs = (node, where) => {
    if (!node || typeof node !== "object") return;
    if (typeof node.$ref === "string" && !resolveRef(node.$ref)) {
      problems.push(`unresolvable $ref ${node.$ref} at ${where}`);
    }
    for (const [k, v] of Object.entries(node)) checkRefs(v, `${where}.${k}`);
  };
  checkRefs(doc?.paths ?? {}, "paths");
  checkRefs(doc?.components ?? {}, "components");

  for (const [p, item] of Object.entries(doc?.paths ?? {})) {
    const templated = [...p.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
    for (const [method, operation] of Object.entries(item)) {
      if (!METHOD_ORDER.includes(method)) {
        problems.push(`unknown method "${method}" at ${p}`);
        continue;
      }
      operations += 1;
      const where = `${method.toUpperCase()} ${p}`;
      if (!operation.operationId) problems.push(`${where}: missing operationId`);
      else if (operationIds.has(operation.operationId)) problems.push(`${where}: duplicate operationId ${operation.operationId}`);
      else operationIds.add(operation.operationId);
      if (!operation.responses || Object.keys(operation.responses).length === 0) {
        problems.push(`${where}: no responses`);
      }
      for (const tag of operation.tags ?? []) {
        if (!declaredTags.has(tag)) problems.push(`${where}: undeclared tag "${tag}"`);
      }
      const declaredParams = new Set(
        (operation.parameters ?? []).filter((x) => x.in === "path").map((x) => x.name));
      for (const name of templated) {
        if (!declaredParams.has(name)) problems.push(`${where}: path param {${name}} not declared`);
      }
      for (const name of declaredParams) {
        if (!templated.includes(name)) problems.push(`${where}: declared path param "${name}" not in path`);
      }
      if (isDottedPermission(operation["x-permission"]) &&
          Array.isArray(operation.security) && operation.security.length === 0) {
        problems.push(`${where}: dotted permission but security opted out`);
      }
      if (isPublicPermission(operation["x-permission"]) &&
          !(Array.isArray(operation.security) && operation.security.length === 0)) {
        problems.push(`${where}: public permission but security not opted out`);
      }
    }
  }
  if (operations === 0) problems.push("document has no operations");
  return problems;
}

/** Operation keys "METHOD /path" in a document, for drift summaries. */
export function operationKeys(doc) {
  const keys = [];
  for (const [p, item] of Object.entries(doc?.paths ?? {})) {
    for (const method of Object.keys(item)) keys.push(`${method.toUpperCase()} ${p}`);
  }
  return keys.sort();
}

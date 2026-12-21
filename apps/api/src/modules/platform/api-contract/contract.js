// API contract core (steps 171-175): one written contract binds every
// endpoint's method, path, permission, request/response field types
// and requiredness, error codes and pagination shape, so screen and
// server can change independently and breakage is caught, not guessed.
// Rules enforced here, server-side: a change always carries a version
// and a reason; a response carries only contracted fields (never
// internal or secret fields); a failing contract test blocks publish
// (service.js). No endpoint exists outside the contract.
import { createHash } from "node:crypto";

export const METHODS = Object.freeze(["GET", "POST", "PUT", "PATCH", "DELETE"]);
export const FIELD_TYPES = Object.freeze(
  ["string", "number", "integer", "boolean", "array", "object"]);
export const MAX_ENDPOINTS = 500;
export const MAX_FIELDS_PER_ENDPOINT = 100;
export const MAX_PAGE_LIMIT = 100;
export const MAX_CONTRACT_BYTES = 512 * 1024;
export const VERSION_RE = /^\d+\.\d+\.\d+$/;
const PATH_RE = /^\/api\/[A-Za-z0-9/_:{}-]*$/;
const FIELD_RE = /^[a-z][a-zA-Z0-9_]{0,63}$/;
const ERROR_CODE_RE = /^[A-Z][A-Z0-9_]{1,63}$/;
const PERMISSION_RE = /^(public|authenticated|[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+)$/;
// Fields that must never appear in a response contract, whatever a
// developer declares: secrets and internals are not contract surface.
const SECRET_FIELD =
  /(password|passwd|secret|token|apikey|api_key|authorization|cookie|session|otp|cvv|privatekey|private_key|credential|salt|_hash$|^hash$|internal|stack|sql)/i;
// Personal fields are allowed only with a stated purpose (bn+en):
// "extra personal fields in responses" are out of scope by default.
const PERSONAL_FIELD =
  /^(email|phone|mobile|nid|passport|dateofbirth|date_of_birth|address|full_?name)$/i;

export const parseVersion = (v) =>
  VERSION_RE.test(String(v ?? "")) ? String(v).split(".").map(Number) : null;
export function compareVersions(a, b) {
  const x = parseVersion(a), y = parseVersion(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}

export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value).sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
export const contractHash = (contract) =>
  createHash("sha256").update(canonical(contract)).digest("hex");

function checkFields(fields, where, issues, { response = false } = {}) {
  if (!Array.isArray(fields)) { issues.push(`${where}:fields_not_array`); return; }
  if (fields.length > MAX_FIELDS_PER_ENDPOINT)
    issues.push(`${where}:too_many_fields`);
  const seen = new Set();
  for (const f of fields) {
    const at = `${where}:${f?.name ?? "?"}`;
    if (!f || typeof f !== "object" || !FIELD_RE.test(f.name ?? ""))
      { issues.push(`${at}:bad_field_name`); continue; }
    if (seen.has(f.name)) issues.push(`${at}:duplicate_field`);
    seen.add(f.name);
    if (!FIELD_TYPES.includes(f.type)) issues.push(`${at}:bad_type`);
    if (typeof f.required !== "boolean") issues.push(`${at}:required_not_boolean`);
    if (f.type === "array" && f.items !== undefined &&
        !FIELD_TYPES.includes(f.items)) issues.push(`${at}:bad_items_type`);
    if (f.maxLength !== undefined &&
        (!Number.isInteger(f.maxLength) || f.maxLength < 1 || f.maxLength > 100000))
      issues.push(`${at}:bad_max_length`);
    if (response && SECRET_FIELD.test(f.name))
      issues.push(`${at}:secret_field_in_response`);
    if (response && PERSONAL_FIELD.test(f.name) &&
        !(f.purpose?.bn?.trim() && f.purpose?.en?.trim()))
      issues.push(`${at}:personal_field_without_purpose`);
  }
}

// Returns issue codes; empty means the definition may be registered.
export function validateContract(contract) {
  const issues = [];
  if (!contract || typeof contract !== "object") return ["contract_not_object"];
  if (!parseVersion(contract.version)) issues.push("bad_version");
  if (typeof contract.reason !== "string" ||
      contract.reason.trim().length < 10 || contract.reason.length > 500)
    issues.push("reason_required_10_to_500_chars");
  if (canonical(contract).length > MAX_CONTRACT_BYTES)
    issues.push("contract_too_large");
  const eps = contract.endpoints;
  if (!Array.isArray(eps) || eps.length === 0) {
    issues.push("endpoints_required"); return issues;
  }
  if (eps.length > MAX_ENDPOINTS) issues.push("too_many_endpoints");
  const seen = new Set();
  for (const ep of eps) {
    const at = `${ep?.method ?? "?"} ${ep?.path ?? "?"}`;
    if (!METHODS.includes(ep?.method)) issues.push(`${at}:bad_method`);
    if (!PATH_RE.test(ep?.path ?? "") || ep.path.includes("//") ||
        ep.path.includes("..")) issues.push(`${at}:bad_path`);
    if (seen.has(at)) issues.push(`${at}:duplicate_endpoint`);
    seen.add(at);
    if (!PERMISSION_RE.test(ep?.permission ?? ""))
      issues.push(`${at}:bad_permission`);
    if (!(ep?.summary?.bn?.trim() && ep?.summary?.en?.trim()))
      issues.push(`${at}:summary_bn_en_required`);
    checkFields(ep?.requestFields, `${at} request`, issues);
    checkFields(ep?.responseFields, `${at} response`, issues,
      { response: true });
    if (!Array.isArray(ep?.errorCodes) || ep.errorCodes.length === 0)
      issues.push(`${at}:error_codes_required`);
    else for (const c of ep.errorCodes)
      if (!ERROR_CODE_RE.test(c ?? "")) issues.push(`${at}:bad_error_code:${c}`);
    if (ep?.paginated !== undefined && typeof ep.paginated !== "boolean")
      issues.push(`${at}:paginated_not_boolean`);
    if (ep?.paginated && ep.method !== "GET")
      issues.push(`${at}:pagination_only_on_get`);
  }
  return issues;
}

const keyOf = (ep) => `${ep.method} ${ep.path}`;
function diffFields(oldF, newF, at, breaking, nonBreaking, kind) {
  const oldMap = new Map((oldF ?? []).map((f) => [f.name, f]));
  const newMap = new Map((newF ?? []).map((f) => [f.name, f]));
  for (const [name, f] of oldMap) {
    const n = newMap.get(name);
    if (!n) { breaking.push(`${at}:${kind}_field_removed:${name}`); continue; }
    if (n.type !== f.type || (n.items ?? null) !== (f.items ?? null))
      breaking.push(`${at}:${kind}_field_type_changed:${name}`);
    if (!f.required && n.required)
      breaking.push(`${at}:${kind}_field_became_required:${name}`);
    if (kind === "request" && f.required && !n.required)
      nonBreaking.push(`${at}:request_field_relaxed:${name}`);
    // A response field old screens rely on may not silently become
    // optional: that is the same break as removing it.
    if (kind === "response" && f.required && !n.required)
      breaking.push(`${at}:response_field_relaxed:${name}`);
  }
  for (const [name, f] of newMap) {
    if (oldMap.has(name)) continue;
    // A new required request field breaks every existing caller; a new
    // response field is safe only because old screens must ignore
    // unknown fields (projectForScreen) — recorded, not assumed.
    if (kind === "request" && f.required)
      breaking.push(`${at}:required_request_field_added:${name}`);
    else nonBreaking.push(`${at}:${kind}_field_added:${name}`);
  }
}

// Classify a change. Breaking = removed endpoint/field, type change,
// newly-required field, removed error code, pagination shape change,
// permission tightening/loosening (either silently changes who may
// call, so both need a major version and a reasoned decision).
export function diffContracts(oldC, newC) {
  const breaking = [], nonBreaking = [];
  const oldMap = new Map(oldC.endpoints.map((e) => [keyOf(e), e]));
  const newMap = new Map(newC.endpoints.map((e) => [keyOf(e), e]));
  for (const [k, ep] of oldMap) {
    const n = newMap.get(k);
    if (!n) { breaking.push(`${k}:endpoint_removed`); continue; }
    if (n.permission !== ep.permission)
      breaking.push(`${k}:permission_changed`);
    if (Boolean(n.paginated) !== Boolean(ep.paginated))
      breaking.push(`${k}:pagination_changed`);
    diffFields(ep.requestFields, n.requestFields, k, breaking, nonBreaking, "request");
    diffFields(ep.responseFields, n.responseFields, k, breaking, nonBreaking, "response");
    for (const c of ep.errorCodes)
      if (!n.errorCodes.includes(c)) breaking.push(`${k}:error_code_removed:${c}`);
    for (const c of n.errorCodes)
      if (!ep.errorCodes.includes(c)) nonBreaking.push(`${k}:error_code_added:${c}`);
  }
  for (const k of newMap.keys())
    if (!oldMap.has(k)) nonBreaking.push(`${k}:endpoint_added`);
  return { breaking, nonBreaking };
}

function typeOk(type, value) {
  switch (type) {
    case "string": return typeof value === "string";
    case "number": return typeof value === "number" && Number.isFinite(value);
    case "integer": return Number.isInteger(value);
    case "boolean": return typeof value === "boolean";
    case "array": return Array.isArray(value);
    case "object": return value !== null && typeof value === "object" &&
      !Array.isArray(value);
    default: return false;
  }
}

function checkPayload(fields, payload, where, issues) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    issues.push(`${where}:not_object`); return;
  }
  const declared = new Map((fields ?? []).map((f) => [f.name, f]));
  for (const name of Object.keys(payload)) {
    // Extra field = contract violation, even a harmless-looking one:
    // silently shipping undeclared fields is how internals leak.
    if (!declared.has(name)) issues.push(`${where}:undeclared_field:${name}`);
    if (SECRET_FIELD.test(name)) issues.push(`${where}:secret_field:${name}`);
  }
  for (const f of fields ?? []) {
    const v = payload[f.name];
    if (v === undefined) {
      if (f.required) issues.push(`${where}:missing_required:${f.name}`);
      continue;
    }
    if (v === null) {
      if (f.required) issues.push(`${where}:null_required:${f.name}`);
      continue;
    }
    if (!typeOk(f.type, v)) { issues.push(`${where}:type_mismatch:${f.name}`); continue; }
    if (f.type === "string" && f.maxLength && v.length > f.maxLength)
      issues.push(`${where}:too_long:${f.name}`);
    if (f.type === "array") {
      if (v.length > MAX_PAGE_LIMIT && where === "response")
        issues.push(`${where}:list_too_large:${f.name}`);
      if (f.items && v.some((item) => !typeOk(f.items, item)))
        issues.push(`${where}:items_type_mismatch:${f.name}`);
    }
  }
}

export function findEndpoint(contract, method, path) {
  return contract?.endpoints?.find((e) => e.method === method &&
    e.path === path) ?? null;
}

// Validate a real request body against the contract. Unknown fields
// are rejected, never silently accepted and stored.
export function validateRequest(contract, method, path, body) {
  const ep = findEndpoint(contract, method, path);
  if (!ep) return ["endpoint_not_in_contract"];
  const issues = [];
  checkPayload(ep.requestFields, body ?? {}, "request", issues);
  return issues;
}

// Validate a real success envelope {data, requestId} (paginated:
// {data:[...], page:{limit,offset,total}, requestId}). The list cap
// is the "big response drains data" guard: limit may never exceed
// MAX_PAGE_LIMIT and the page may never hold more than its limit.
export function validateResponse(contract, method, path, envelope) {
  const ep = findEndpoint(contract, method, path);
  if (!ep) return ["endpoint_not_in_contract"];
  const issues = [];
  if (!envelope || typeof envelope !== "object")
    return ["envelope_not_object"];
  for (const k of Object.keys(envelope))
    if (!["data", "page", "requestId"].includes(k))
      issues.push(`envelope:undeclared_field:${k}`);
  if (typeof envelope.requestId !== "string" || !envelope.requestId)
    issues.push("envelope:request_id_required");
  if (ep.paginated) {
    const page = envelope.page ?? {};
    if (!Array.isArray(envelope.data)) issues.push("response:data_not_list");
    if (!Number.isInteger(page.limit) || page.limit < 1 ||
        page.limit > MAX_PAGE_LIMIT) issues.push("page:limit_out_of_range");
    if (!Number.isInteger(page.offset) || page.offset < 0)
      issues.push("page:offset_invalid");
    if (!Number.isInteger(page.total) || page.total < 0)
      issues.push("page:total_invalid");
    if (Array.isArray(envelope.data)) {
      if (envelope.data.length > MAX_PAGE_LIMIT)
        issues.push("page:more_rows_than_limit");
      else if (Number.isInteger(page.limit) &&
          envelope.data.length > page.limit)
        issues.push("page:more_rows_than_limit");
      if (Number.isInteger(page.total) && envelope.data.length > page.total)
        issues.push("page:more_rows_than_total");
      envelope.data.forEach((row, i) =>
        checkPayload(ep.responseFields, row, `response[${i}]`, issues));
    }
  } else {
    if (envelope.page !== undefined) issues.push("page:unexpected_on_unpaginated");
    checkPayload(ep.responseFields, envelope.data ?? {}, "response", issues);
  }
  return issues;
}

// Error envelope must stay inside the contract too: a declared error
// code, bn+en message, requestId — and nothing else (no stack, no
// details carrying internals, no success flag on a failure).
export function validateErrorResponse(contract, method, path, envelope) {
  const ep = findEndpoint(contract, method, path);
  if (!ep) return ["endpoint_not_in_contract"];
  const issues = [];
  const err = envelope?.error;
  if (!err || typeof err !== "object") return ["error_envelope_missing"];
  for (const k of Object.keys(envelope))
    if (!["error", "requestId"].includes(k))
      issues.push(`envelope:undeclared_field:${k}`);
  for (const k of Object.keys(err))
    if (!["code", "message", "guidance", "retryable", "fields",
          "retryAfterSeconds"].includes(k))
      issues.push(`error:undeclared_field:${k}`);
  if (!ep.errorCodes.includes(err.code) &&
      !["VALIDATION_FAILED", "UNAUTHORIZED", "FORBIDDEN", "NOT_FOUND",
        "METHOD_NOT_ALLOWED", "RATE_LIMITED", "INTERNAL_ERROR"]
        .includes(err.code))
    issues.push(`error:undeclared_code:${err.code ?? "?"}`);
  if (!(err.message?.bn?.trim() && err.message?.en?.trim()))
    issues.push("error:message_bn_en_required");
  if (typeof envelope.requestId !== "string" || !envelope.requestId)
    issues.push("envelope:request_id_required");
  if ("ok" in envelope || "success" in envelope)
    issues.push("error:success_flag_on_failure");
  return issues;
}

// Old screens survive a new response field by projecting only the
// fields they know; unknown fields are ignored, never rendered raw.
export function projectForScreen(payload, knownFields) {
  const out = {};
  for (const name of knownFields ?? [])
    if (payload && name in payload) out[name] = payload[name];
  return out;
}

const jsonSchema = (f) => ({
  type: f.type,
  ...(f.type === "array" && f.items ? { items: { type: f.items } } : {}),
  ...(f.maxLength ? { maxLength: f.maxLength } : {}),
});
const objectSchema = (fields) => ({
  type: "object",
  additionalProperties: false,
  properties: Object.fromEntries((fields ?? []).map((f) =>
    [f.name, jsonSchema(f)])),
  required: (fields ?? []).filter((f) => f.required).map((f) => f.name),
});

// OpenAPI 3.1 generated from the contract alone: only contracted
// paths/fields can appear, so an undocumented path cannot be
// advertised and a secret field cannot be documented into existence.
// Coordinator note: shared docs/api/openapi.json is NOT touched here.
export function toOpenApi(contract) {
  const paths = {};
  for (const ep of [...contract.endpoints]
      .sort((a, b) => keyOf(a).localeCompare(keyOf(b)))) {
    const item = paths[ep.path] ?? (paths[ep.path] = {});
    const dataSchema = ep.paginated
      ? { type: "array", maxItems: MAX_PAGE_LIMIT,
          items: objectSchema(ep.responseFields) }
      : objectSchema(ep.responseFields);
    item[ep.method.toLowerCase()] = {
      summary: ep.summary.en,
      "x-summary-bn": ep.summary.bn,
      "x-permission": ep.permission,
      "x-error-codes": [...ep.errorCodes],
      ...(ep.requestFields?.length ? { requestBody: {
        required: ep.requestFields.some((f) => f.required),
        content: { "application/json": {
          schema: objectSchema(ep.requestFields) } } } } : {}),
      responses: {
        200: { description: "Contracted success envelope",
          content: { "application/json": { schema: {
            type: "object", additionalProperties: false,
            properties: {
              data: dataSchema,
              ...(ep.paginated ? { page: { type: "object",
                additionalProperties: false,
                properties: {
                  limit: { type: "integer", minimum: 1,
                    maximum: MAX_PAGE_LIMIT },
                  offset: { type: "integer", minimum: 0 },
                  total: { type: "integer", minimum: 0 } },
                required: ["limit", "offset", "total"] } } : {}),
              requestId: { type: "string" } },
            required: ep.paginated ? ["data", "page", "requestId"]
              : ["data", "requestId"] } } } },
        default: { description: "Contracted error envelope",
          content: { "application/json": { schema: {
            type: "object", additionalProperties: false,
            properties: {
              error: { type: "object", additionalProperties: false,
                properties: {
                  code: { type: "string", enum: [...ep.errorCodes] },
                  message: { type: "object", additionalProperties: false,
                    properties: { bn: { type: "string" },
                      en: { type: "string" } },
                    required: ["bn", "en"] } },
                required: ["code", "message"] },
              requestId: { type: "string" } },
            required: ["error", "requestId"] } } } },
      },
    };
  }
  return {
    openapi: "3.1.0",
    info: { title: "MAIN API contract", version: contract.version,
      description: `Contract version ${contract.version}. ` +
        "Generated from the registered API contract; only contracted " +
        "paths and fields appear." },
    paths,
  };
}

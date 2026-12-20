/**
 * automation core-route OpenAPI schema overrides (22 operations,
 * Wave 28). Read from server/growth-wiring.js (tenant-bound model,
 * body tenantId/actorId never read, manual-only HTTP triggering,
 * honest no-handler/no-secret-resolver/no-payment-verifier
 * defaults) and modules/automation service.js / validation.js /
 * definitions.js / schema.js / engine.js / quota.js / webhook.js /
 * kill-switch.js. There is no scheduler/worker: queued/waiting
 * runs advance only via POST runs/:id/execute, and handlerRequired
 * steps end no_handler unless the host injects handlers.
 * Provenance/honesty rules are in the aggregator header,
 * ../openapi-overrides.js.
 */
import {
  arr, bool, countMap, dateTime, enumOf, err, int, jsonBody,
  killSwitchBody, killSwitchRecord, killSwitchSnapshot, noBody,
  nullableDateTime, nullableStr, obj, ok, queryParam, str,
} from "./helpers.js";

const AUTO_FLAGS = ["module", "executions", "webhookInbound", "marketplacePublishing"];
const SCOPES = ["network.http", "notify.send", "records.read",
  "records.write", "webhook.send", "ai.generate", "mail.send"];

const fieldDef = {
  type: "object",
  required: ["type"],
  description:
    "Declarative config field; a code/script/function field type " +
    "does not exist, so no definition can smuggle executable content.",
  properties: {
    type: enumOf(["string", "number", "integer", "boolean", "enum",
      "array", "object", "url", "secret_ref", "any"]),
    required: bool(),
    maxLength: int({ minimum: 0 }),
    pattern: str({ description: "Checked with a linear-time safe regex, never RegExp." }),
    values: arr({ description: "Enum values (required for type enum)." }),
    min: { type: "number" },
    max: { type: "number" },
  },
  additionalProperties: true,
};
const definitionView = obj(["kind", "id", "costUnits", "fields"], {
  kind: enumOf(["trigger", "action"]),
  id: str({ pattern: "^[a-z][a-z0-9_]{1,63}$" }),
  costUnits: int({ minimum: 0, maximum: 1000 }),
  scopes: arr(enumOf(SCOPES), {
    description: "Registered definitions only; builtins omit it.",
  }),
  handlerRequired: bool({
    description: "Registered definitions only; true unless explicitly false for actions.",
  }),
  pure: bool({ description: "Registered definitions only (builtins carry it on actions)." }),
  name: str({ maxLength: 120, description: "Registered definitions only; defaults to id." }),
  fields: {
    type: "object",
    additionalProperties: fieldDef,
    description: "Config schema by field name; unknown config keys fail validation.",
  },
});
const stepInput = {
  type: "object",
  required: ["id", "action"],
  description:
    "One DAG step. Extra keys are preserved as sent. Templates in " +
    "config may reference {{trigger.*}}, {{vars.*}} and " +
    "{{steps.<id>.output.*}} only.",
  properties: {
    id: str({ pattern: "^[a-z][a-z0-9_-]{0,63}$" }),
    action: str({
      description:
        "Catalogue action id (condition, transform, set_variable, " +
        "log, delay, http_request, send_webhook, send_notification, " +
        "send_email, create_record, update_record, ai_generate, or a " +
        "registered definition). code/script/eval/shell/sql/... are forbidden.",
    }),
    config: {
      type: "object", additionalProperties: true,
      description: "Validated strictly against the action's field defs (unknown keys fail); url fields must be public https, secret_ref is a reference id, never a secret value.",
    },
    retry: obj([], {
      maxAttempts: int({ minimum: 1, maximum: 3, description: "Default 1." }),
      backoffMs: int({ minimum: 0, maximum: 60000 }),
    }),
    onError: {
      description: "\"fail\" (default) | \"continue\" | { goto: stepId }.",
      oneOf: [
        { type: "string", enum: ["fail", "continue"] },
        obj(["goto"], { goto: str() }),
      ],
    },
    next: { type: ["string", "null"], description: "Next step id; not allowed on condition steps." },
    onTrue: str({ description: "Condition steps only, required there." }),
    onFalse: { type: ["string", "null"], description: "Condition steps only." },
  },
  additionalProperties: true,
};
const workflowDefinition = {
  type: "object",
  required: ["name", "trigger", "steps"],
  description:
    "Workflow builder definition (max 256KB JSON, nesting depth " +
    "8, forbidden code keys anywhere are refused). The stored " +
    "value is normalised: entryStepId/limits defaults filled, " +
    "schedule timezone defaults to Asia/Dhaka, step " +
    "config/retry/onError/next defaults filled. Extra top-level " +
    "keys are preserved as sent.",
  properties: {
    name: str({ minLength: 3, maxLength: 120 }),
    trigger: obj(["type"], {
      type: str({
        description:
          "Catalogue trigger id: manual | schedule (config.cron " +
          "5-field, config.timezone IANA) | webhook " +
          "(config.secretRef required) | event (config.event dotted " +
          "name, optional config.filter equality match).",
      }),
      config: { type: "object", additionalProperties: true },
    }),
    steps: arr(stepInput, {
      minItems: 1, maxItems: 50,
      description: "1-50 steps forming a DAG: no cycles, no unreachable steps.",
    }),
    entryStepId: str({ description: "Defaults to steps[0].id." }),
    limits: obj([], {
      maxStepsPerRun: int({ minimum: 1, maximum: 50, description: "Default 50." }),
      maxCostUnitsPerRun: int({
        minimum: 0, maximum: 100000,
        description: "Default 500; the worst-path estimate must fit inside it.",
      }),
    }),
  },
  additionalProperties: true,
};
const workflowView = obj(
  ["id", "tenantId", "ownerId", "name", "status", "version",
    "definition", "estimatedMaxCostUnits", "createdAt", "updatedAt"],
  {
    id: str(),
    tenantId: str({ description: "The session-bound tenant." }),
    ownerId: str({ description: "Creating account." }),
    name: str(),
    status: enumOf(["draft", "enabled", "disabled"]),
    version: int({ minimum: 1 }),
    definition: workflowDefinition,
    estimatedMaxCostUnits: int({ minimum: 0 }),
    createdAt: dateTime(), updatedAt: dateTime(),
  },
);
const runStep = obj(
  ["id", "action", "status", "attempts", "output", "error",
    "errorCode", "reason", "startedAt", "finishedAt"],
  {
    id: str(), action: str(),
    status: enumOf(["pending", "running", "waiting", "succeeded",
      "failed", "no_handler", "quota_exceeded", "cancelled", "skipped"]),
    attempts: arr(obj(["attempt", "at", "outcome"], {
      attempt: int({ minimum: 1 }),
      at: dateTime(),
      outcome: str({ description: "\"running\", then \"error\" on a failed attempt." }),
      errorCode: str(),
    })),
    output: { description: "Step output object, or null before/without success." },
    error: nullableStr(),
    errorCode: nullableStr(),
    reason: nullableStr({
      description: "e.g. max_steps_per_run, max_cost_units_per_run, quota_runs/steps/costUnits.",
    }),
    startedAt: nullableDateTime(),
    finishedAt: nullableDateTime(),
  },
);
const runView = obj(
  ["id", "tenantId", "workflowId", "workflowVersion", "status",
    "reason", "source", "idempotencyKey", "payloadHash", "context",
    "steps", "logs", "executedSteps", "costUnits",
    "runQuotaCharged", "cancelRequested", "nextStepId", "resumeAt",
    "createdAt", "updatedAt", "startedAt", "finishedAt"],
  {
    id: str(), tenantId: str(), workflowId: str(),
    workflowVersion: int({ minimum: 1 }),
    status: enumOf(["queued", "held_disabled", "running", "waiting",
      "succeeded", "failed", "quota_exceeded", "cancelled"]),
    reason: nullableStr({
      description:
        "executions_disabled | concurrency_limit | quota_* | " +
        "max_steps_per_run | max_cost_units_per_run | " +
        "cancelled_by_caller | failing step's error code; null otherwise.",
    }),
    source: str({ description: "Trigger type that fired the run." }),
    idempotencyKey: nullableStr(),
    payloadHash: str({ description: "SHA-256 of payload+source, for idempotency comparison." }),
    context: obj(["trigger", "vars", "steps"], {
      trigger: { type: "object", additionalProperties: true },
      vars: { type: "object", additionalProperties: true },
      steps: {
        type: "object",
        additionalProperties: obj(["output", "status"], {
          output: { description: "Step output or null." },
          status: str(),
        }),
      },
    }),
    steps: arr(runStep),
    logs: arr(obj(["at", "stepId", "message"], {
      at: dateTime(), stepId: str(), message: str({ maxLength: 500 }),
    })),
    executedSteps: int({ minimum: 0 }),
    costUnits: int({ minimum: 0 }),
    runQuotaCharged: bool(),
    cancelRequested: bool(),
    nextStepId: nullableStr(),
    resumeAt: nullableDateTime(),
    createdAt: dateTime(), updatedAt: dateTime(),
    startedAt: nullableDateTime(), finishedAt: nullableDateTime(),
  },
);
const runResult = obj(["matched", "run", "deduplicated"], {
  matched: { type: "boolean", enum: [true] },
  run: runView,
  deduplicated: bool({
    description: "True when an idempotency key replayed an existing run (200 instead of 201).",
  }),
});
const quotaLimits = obj(
  ["maxRunsPerPeriod", "maxStepsPerPeriod",
    "maxCostUnitsPerPeriod", "maxConcurrentRuns"],
  {
    maxRunsPerPeriod: int({ minimum: 0 }),
    maxStepsPerPeriod: int({ minimum: 0 }),
    maxCostUnitsPerPeriod: int({ minimum: 0 }),
    maxConcurrentRuns: int({ minimum: 0 }),
  },
);
const quotaView = obj(["usage", "limits"], {
  usage: obj(["runs", "steps", "costUnits", "period"], {
    runs: int({ minimum: 0 }), steps: int({ minimum: 0 }),
    costUnits: int({ minimum: 0 }),
    period: str({ pattern: "^\\d{4}-\\d{2}$", description: "UTC month." }),
  }),
  limits: quotaLimits,
});
const localized = obj(["bn", "en"], {
  bn: str({ minLength: 1, description: "Non-blank Bangla text (required)." }),
  en: str({ minLength: 1, description: "Non-blank English text (required)." }),
});
const templateView = obj(
  ["id", "authorTenantId", "authorId", "slug", "installs",
    "createdAt", "name", "description", "category", "priceMinor",
    "currency", "version", "definition", "requiredSecrets",
    "status", "review", "updatedAt"],
  {
    id: str(), authorTenantId: str(), authorId: str(),
    slug: str({ pattern: "^[a-z][a-z0-9-]{2,63}$" }),
    installs: int({ minimum: 0 }),
    createdAt: dateTime(),
    name: localized, description: localized,
    category: enumOf(["education", "productivity", "finance",
      "commerce", "communication", "utility", "other"]),
    priceMinor: int({ minimum: 0 }),
    currency: str({ pattern: "^[A-Z]{3}$" }),
    version: str({ pattern: "^\\d+\\.\\d+\\.\\d+$" }),
    definition: {
      ...workflowDefinition,
      description:
        "Workflow definition with every secretRef stripped into a " +
        "$secret:<name> placeholder — a template carries no secrets.",
    },
    requiredSecrets: arr(obj(["name", "placeholder"], {
      name: str(), placeholder: str(),
    })),
    status: enumOf(["pending_review", "approved", "rejected"]),
    review: {
      oneOf: [
        { type: "null" },
        obj(["reviewerId", "decision", "reason", "at"], {
          reviewerId: str(),
          decision: enumOf(["approved", "rejected"]),
          reason: { description: "Reason as sent; null when absent." },
          at: dateTime(),
        }),
      ],
    },
    updatedAt: dateTime(),
  },
);
const validationFailed = err(
  "422 VALIDATION_FAILED — definition invalid; error.details.errors lists every problem.");
const workflowNotFound = err(
  "404 WORKFLOW_NOT_FOUND — missing or another tenant's workflow.");
const runNotFound = err("404 RUN_NOT_FOUND — missing or another tenant's run.");
const disabled = (flag) => err(`503 MODULE_DISABLED — ${flag} kill-switch off.`);

export const AUTOMATION_OVERRIDES = Object.freeze({
  "GET /api/v1/automation/catalogue": {
    summary: "Trigger/action definition catalogue",
    responses: {
      "200": ok("Builtin plus registered definitions (metadata only, never code).",
        obj(["triggers", "actions"], {
          triggers: arr(definitionView),
          actions: arr(definitionView),
        })),
    },
  },
  "POST /api/v1/automation/definitions": {
    summary: "Register a marketplace trigger/action definition (platform configure)",
    requestBody: jsonBody({
      type: "object",
      required: ["kind", "id", "costUnits"],
      properties: {
        kind: enumOf(["trigger", "action"]),
        id: str({
          pattern: "^[a-z][a-z0-9_]{1,63}$",
          description: "snake_case 2-64 chars; code/script/eval/shell/sql/... ids are forbidden.",
        }),
        costUnits: int({ minimum: 0, maximum: 1000 }),
        scopes: arr(enumOf(SCOPES)),
        handlerRequired: bool({
          description: "Actions only; anything but false means a host handler must be injected to run it.",
        }),
        pure: bool(),
        name: str({ description: "Truncated to 120 chars; defaults to id." }),
        fields: { type: "object", additionalProperties: fieldDef },
      },
    }, "The whole body is the definition. handler/script/code/eval/function/module keys are refused — behaviour is host-injected, never shipped as code."),
    responses: {
      "201": ok("The registered definition.", definitionView),
      "400": err("400 DEFINITION_INVALID — shape, forbidden id/key, scopes, or field defs (details.errors)."),
      "409": err("409 DEFINITION_EXISTS — a trigger/action with this id already exists."),
    },
  },
  "GET /api/v1/automation/workflows": {
    summary: "List the bound tenant's workflows",
    responses: {
      "200": ok("Workflows of the session-bound tenant only.",
        obj(["workflows"], { workflows: arr(workflowView) })),
    },
  },
  "POST /api/v1/automation/workflows": {
    summary: "Create a draft workflow in the bound tenant",
    requestBody: jsonBody({
      type: "object",
      required: ["definition"],
      properties: { definition: workflowDefinition },
    }, "Body tenantId/actorId are never read; tenant and actor come from the session."),
    responses: {
      "201": ok("The draft workflow (enable it via status before it can run).", workflowView),
      "422": validationFailed,
      "503": disabled("module"),
    },
  },
  "GET /api/v1/automation/workflows/:id": {
    summary: "Get one workflow of the bound tenant",
    responses: {
      "200": ok("The workflow.", workflowView),
      "404": workflowNotFound,
    },
  },
  "PATCH /api/v1/automation/workflows/:id": {
    summary: "Replace a workflow definition (optimistic version check)",
    requestBody: jsonBody({
      type: "object",
      required: ["definition"],
      properties: {
        definition: workflowDefinition,
        expectedVersion: int({
          minimum: 1,
          description: "When present must equal the current version, else 409 VERSION_CONFLICT.",
        }),
      },
    }),
    responses: {
      "200": ok("The updated workflow, version incremented.", workflowView),
      "404": workflowNotFound,
      "409": err("409 VERSION_CONFLICT — expectedVersion is stale."),
      "422": validationFailed,
    },
  },
  "POST /api/v1/automation/workflows/:id/status": {
    summary: "Set workflow status draft/enabled/disabled",
    requestBody: jsonBody({
      type: "object",
      required: ["status"],
      properties: {
        status: enumOf(["draft", "enabled", "disabled"], {
          description: "Enabling re-validates the stored definition first.",
        }),
      },
    }),
    responses: {
      "200": ok("The workflow in its new status.", workflowView),
      "400": err("400 STATUS_INVALID — status not draft|enabled|disabled."),
      "404": workflowNotFound,
      "422": err("422 VALIDATION_FAILED — enabling a definition that no longer validates (details.errors)."),
    },
  },
  "POST /api/v1/automation/workflows/:id/runs": {
    summary: "Trigger a manual workflow run (queued, not executed)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        payload: {
          type: "object", additionalProperties: true,
          description: "Trigger payload (default {}); max 256KB JSON, depth 8, forbidden code keys refused (400 PAYLOAD_INVALID).",
        },
        idempotencyKey: str({
          minLength: 1, maxLength: 200,
          description: "Same key+payload replays the run (200 deduplicated); same key, different payload is 409 IDEMPOTENCY_CONFLICT.",
        }),
      },
    }, "Only manual-trigger workflows fire over HTTP; event/schedule/webhook workflows cannot be faked through here (422 TRIGGER_MISMATCH). The run is queued (or held_disabled when executions are off) and advances via execute."),
    responses: {
      "201": ok("Run created (queued or held_disabled).", runResult),
      "200": ok("Idempotent replay of an existing run.", runResult),
      "400": err("400 PAYLOAD_INVALID / IDEMPOTENCY_INVALID — payload or key shape."),
      "404": workflowNotFound,
      "409": err("409 IDEMPOTENCY_CONFLICT — key reused with a different payload."),
      "422": err("422 TRIGGER_MISMATCH (not a manual workflow) / WORKFLOW_NOT_ENABLED (draft/disabled)."),
      "503": disabled("module"),
    },
  },
  "GET /api/v1/automation/runs": {
    summary: "List the bound tenant's runs",
    parameters: [
      queryParam("workflowId", { type: "string" }, "Only runs of this workflow."),
      queryParam("status", { type: "string" },
        "Only runs in this status; an unknown value simply matches nothing."),
    ],
    responses: {
      "200": ok("Runs of the session-bound tenant.",
        obj(["runs"], { runs: arr(runView) })),
    },
  },
  "GET /api/v1/automation/runs/:id": {
    summary: "Get one run of the bound tenant",
    responses: {
      "200": ok("The run with per-step state.", runView),
      "404": runNotFound,
    },
  },
  "POST /api/v1/automation/runs/:id/execute": {
    summary: "Advance a run (the only execution driver; no worker)",
    requestBody: noBody(),
    responses: {
      "200": ok(
        "The run after execution: succeeded/failed/quota_exceeded, " +
        "waiting (delay), held_disabled (executions off), or queued " +
        "(concurrency limit). handlerRequired steps end no_handler " +
        "when no host handler is injected — never fake success.",
        runView),
      "404": runNotFound,
    },
  },
  "POST /api/v1/automation/runs/:id/cancel": {
    summary: "Cancel a run (queued/held/waiting at once, running between steps)",
    requestBody: noBody(),
    responses: {
      "200": ok("The run with cancelRequested set.", runView),
      "404": runNotFound,
      "422": err("422 RUN_TERMINAL — run already succeeded/failed/quota_exceeded/cancelled."),
    },
  },
  "GET /api/v1/automation/stats": {
    summary: "Bound tenant's workflow/run counts, quota and kill-switch flags",
    responses: {
      "200": ok("Counted stats (no estimates).",
        obj(["workflows", "runs", "runsByStatus", "quota", "killSwitch"], {
          workflows: int({ minimum: 0 }),
          runs: int({ minimum: 0 }),
          runsByStatus: countMap(),
          quota: quotaView,
          killSwitch: obj(AUTO_FLAGS,
            Object.fromEntries(AUTO_FLAGS.map((f) => [f, bool()]))),
        })),
    },
  },
  "GET /api/v1/automation/quota": {
    summary: "Bound tenant's quota usage and limits for the current month",
    responses: {
      "200": ok("Usage against limits.", quotaView),
    },
  },
  "POST /api/v1/automation/tenants/:tenantId/quota": {
    summary: "Set a tenant's quota limits (platform configure)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        maxRunsPerPeriod: int({ minimum: 0 }),
        maxStepsPerPeriod: int({ minimum: 0 }),
        maxCostUnitsPerPeriod: int({ minimum: 0 }),
        maxConcurrentRuns: int({ minimum: 0 }),
      },
    }, "Only fields present change; merged limits must all be non-negative integers (400 QUOTA_INVALID)."),
    responses: {
      "200": ok("The tenant's effective limits.",
        obj(["tenantId", "limits"], {
          tenantId: str(), limits: quotaLimits,
        })),
      "400": err("400 QUOTA_INVALID — a limit is not a non-negative integer."),
    },
  },
  "GET /api/v1/automation/templates": {
    summary: "List approved templates (plus own-tenant ones for integration managers)",
    responses: {
      "200": ok("Templates visible to the caller.",
        obj(["templates"], { templates: arr(templateView) })),
    },
  },
  "POST /api/v1/automation/templates": {
    summary: "Publish a workflow as a marketplace template (pending review)",
    requestBody: jsonBody({
      type: "object",
      required: ["workflowId", "slug", "name", "description", "category"],
      properties: {
        workflowId: str({ description: "Own-tenant workflow to publish; its secretRefs are stripped into placeholders." }),
        slug: str({ pattern: "^[a-z][a-z0-9-]{2,63}$" }),
        name: localized,
        description: localized,
        category: enumOf(["education", "productivity", "finance",
          "commerce", "communication", "utility", "other"]),
        priceMinor: int({ minimum: 0, description: "Default 0 (free)." }),
        currency: str({ pattern: "^[A-Z]{3}$", description: "Default BDT." }),
        version: str({
          pattern: "^\\d+\\.\\d+\\.\\d+$",
          description: "Default 1.0.0; re-publishing the same slug needs a strictly newer version (409 VERSION_NOT_NEWER) and returns to pending_review.",
        }),
      },
    }),
    responses: {
      "201": ok("The template in pending_review.", templateView),
      "400": err("400 SLUG_INVALID / CATEGORY_INVALID / LOCALE_REQUIRED (bn+en) / PRICE_INVALID / VERSION_INVALID."),
      "404": workflowNotFound,
      "409": err("409 VERSION_NOT_NEWER — slug already published at this or a newer version."),
      "503": disabled("marketplacePublishing"),
    },
  },
  "POST /api/v1/automation/templates/:id/review": {
    summary: "Approve or reject a pending template (moderator)",
    requestBody: jsonBody({
      type: "object",
      required: ["decision"],
      properties: {
        decision: enumOf(["approved", "rejected"]),
        reason: {
          description: "Required (truthy) when rejecting; stored as sent.",
        },
      },
    }, "The author cannot review their own template (403 SELF_REVIEW)."),
    responses: {
      "200": ok("The reviewed template.", templateView),
      "400": err("400 DECISION_INVALID / REASON_REQUIRED (reject without a reason)."),
      "403": err("403 SELF_REVIEW — author reviewing their own template."),
      "404": err("404 TEMPLATE_NOT_FOUND — no such template."),
      "422": err("422 TEMPLATE_NOT_PENDING — template is not pending review."),
    },
  },
  "POST /api/v1/automation/templates/:id/install": {
    summary: "Install an approved template as a draft workflow in the bound tenant",
    requestBody: jsonBody({
      type: "object",
      properties: {
        secretMapping: {
          type: "object",
          additionalProperties: { type: "string" },
          description: "Maps each requiredSecrets name to the installing tenant's own secret reference; unmapped placeholders are 422 SECRET_MAPPING_REQUIRED (details.missing).",
        },
        name: str({ description: "Optional workflow name override (validated as a workflow name)." }),
        paymentRef: {
          description:
            "Handed to the host payment verifier for paid templates; " +
            "a body paymentConfirmation is never read. Without an " +
            "injected verifier, paid installs stay 402 PAYMENT_REQUIRED.",
        },
      },
    }),
    responses: {
      "201": ok("Install record plus the created draft workflow.",
        obj(["install", "workflow"], {
          install: obj(
            ["id", "tenantId", "templateId", "templateVersion",
              "workflowId", "priceMinor", "currency",
              "paymentReference", "installedAt"],
            {
              id: str(), tenantId: str(), templateId: str(),
              templateVersion: str(), workflowId: str(),
              priceMinor: int({ minimum: 0 }),
              currency: str({ pattern: "^[A-Z]{3}$" }),
              paymentReference: nullableStr(),
              installedAt: dateTime(),
            },
          ),
          workflow: workflowView,
        })),
      "402": err("402 PAYMENT_REQUIRED — paid template without a host-verified payment confirmation matching price+currency exactly."),
      "404": err("404 TEMPLATE_NOT_FOUND — missing, or not approved and not own-tenant."),
      "422": err("422 TEMPLATE_NOT_APPROVED / SECRET_MAPPING_REQUIRED / VALIDATION_FAILED (installed definition invalid)."),
      "503": disabled("module"),
    },
  },
  "POST /api/v1/automation/tenants/:tenantId/workflows/:id/webhook": {
    summary: "Inbound signed webhook firing a webhook-trigger workflow",
    parameters: [
      {
        name: "x-automation-signature", in: "header", required: true,
        description:
          "t=<unix>,v1=<hmac-sha256 hex> over \"<t>.<rawBody>\" with " +
          "the workflow's resolved secret; 300s freshness window. " +
          "The tenant id in the path is addressing, not authority — " +
          "the signature is.",
        schema: { type: "string", pattern: "^t=\\d+,v1=[0-9a-fA-F]{64}$" },
      },
      {
        name: "x-automation-event-id", in: "header", required: true,
        description: "Replay-protection id; becomes the run idempotency key.",
        schema: { type: "string", minLength: 1 },
      },
    ],
    requestBody: jsonBody({
      type: "object", additionalProperties: true,
      description: "The webhook payload object; signed over the exact raw bytes, then parsed as JSON (non-JSON 400 PAYLOAD_INVALID).",
    }),
    responses: {
      "201": ok("Run created from the webhook payload.", runResult),
      "200": ok("Replayed event id: the original run, deduplicated.", runResult),
      "400": err("400 EVENT_ID_REQUIRED / PAYLOAD_INVALID — missing event-id header, non-JSON or oversized/forbidden payload."),
      "401": err("401 SIGNATURE_INVALID — malformed, stale or mismatched signature (details.reason)."),
      "404": workflowNotFound,
      "409": err("409 IDEMPOTENCY_CONFLICT — event id reused with a different payload."),
      "422": err("422 TRIGGER_MISMATCH (not a webhook workflow) / WORKFLOW_NOT_ENABLED."),
      "503": err("503 MODULE_DISABLED (webhookInbound off) / NO_HANDLER (no secret resolver injected — nothing runs) / SECRET_NOT_FOUND."),
    },
  },
  "GET /api/v1/automation/kill-switch": {
    summary: "Automation kill-switch flags and history (audit read)",
    responses: {
      "200": ok("Flag snapshot.", killSwitchSnapshot(AUTO_FLAGS)),
    },
  },
  "POST /api/v1/automation/kill-switch": {
    summary: "Toggle an automation kill-switch flag (reason required to disable)",
    requestBody: killSwitchBody(AUTO_FLAGS),
    responses: {
      "200": ok("The recorded change (also audit-logged).", killSwitchRecord(AUTO_FLAGS)),
      "400": err("400 INVALID_FIELD (enabled not boolean) / UNKNOWN_FLAG / REASON_REQUIRED (disabling without a reason)."),
    },
  },
});

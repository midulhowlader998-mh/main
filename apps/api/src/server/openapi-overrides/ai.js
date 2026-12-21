/**
 * ai core-route OpenAPI schema overrides (7 operations, Wave 29).
 * Read from server/ai-earning-wiring.js (body picks, text/int
 * bounds, AI_ERROR_HTTP status map, rate limit) and modules/ai
 * provider.js / router.js / quota.js / tutor.js / kill-switch.js.
 *
 * Honest defaults of the wired app: NO provider, NO model
 * catalogue and a default budget of 0 micro-USD, so status says
 * configured: false and complete/tutor answer 503
 * AI_PROVIDER_NOT_CONFIGURED — never a fabricated answer. The
 * caller cannot pick a model, supply a system prompt, or name
 * another userId; spend is reserved server-side and charged to
 * the session account. Provenance/honesty rules are in the
 * aggregator header, ../openapi-overrides.js.
 */
import {
  arr, bool, enabledKillSwitchBody, enumOf, err, int, jsonBody,
  killSwitchRecord, killSwitchSnapshot, obj, ok, str,
} from "./helpers.js";

const AI_FLAGS = ["module", "completions"];
const micro = (description) => int({ minimum: 0, description });
const usage = {
  budgetMicro: micro("Integer micro-USD budget (default 0 until an operator grants spend)."),
  spentMicro: micro("Settled spend, micro-USD."),
  reservedMicro: micro("Currently reserved by in-flight calls, micro-USD."),
};
const completion = {
  text: str({ description: "Provider text after output filtering." }),
  model: str({ description: "Operator-configured model id chosen by the router; never caller-picked." }),
  usageTokens: int({ minimum: 0 }),
  chargedMicro: micro("Actually settled, capped at remaining budget."),
  capped: bool({ description: "True when actual cost exceeded the remaining budget and the charge was capped." }),
  redactions: int({ minimum: 0, description: "PII redactions in prompt + output." }),
  reservedTokens: int({ minimum: 1, description: "Server-computed reservation: estimated input tokens + output cap." }),
  maxOutputTokens: int({ minimum: 1, description: "Output cap handed to the provider (estTokens clamped to the server maximum, default 2048)." }),
};
const estTokens = int({
  minimum: 1, maximum: 8192,
  description: "Requested output cap only, default 1000, clamped server-side; it cannot shrink the reservation below the real prompt cost.",
});
const aiErrors = {
  "402": err("402 BUDGET_EXCEEDED — spent + reserved + estimate exceeds the account budget (default budget is 0)."),
  "422": err("422 PROMPT_INJECTION_SUSPECTED (blocked before any provider call/charge) / AI_OUTPUT_BLOCKED (output withheld after settle)."),
  "502": err("502 AI_PROVIDER_ERROR / AI_BAD_RESPONSE — provider failed or returned malformed output; reservation released, no charge settled. Provider internals are never echoed."),
  "503": err("503 AI_PROVIDER_NOT_CONFIGURED (default wiring: no provider injected, refusing to fabricate) / NO_MODELS / NO_MODEL (no configured model serves the task) / MODULE_DISABLED (kill-switch)."),
  "504": err("504 AI_TIMEOUT — provider exceeded the timeout and was aborted."),
};

export const AI_OVERRIDES = Object.freeze({
  "GET /api/v1/ai/status": {
    summary: "AI provider/model configuration state (public)",
    responses: {
      "200": ok("Honest configuration state; configured never claims budget — that is per account (see /usage).", obj(
        ["providerConfigured", "modelsConfigured", "modelCount",
          "configured", "killSwitch"],
        {
          providerConfigured: bool({ description: "False in the default wiring." }),
          modelsConfigured: bool(),
          modelCount: {
            type: ["integer", "null"], minimum: 0,
            description: "Null when the catalogue size is not known to the wiring.",
          },
          configured: bool({ description: "providerConfigured && modelsConfigured." }),
          killSwitch: obj(AI_FLAGS,
            Object.fromEntries(AI_FLAGS.map((f) => [f, bool()]))),
        })),
    },
  },
  "POST /api/v1/ai/complete": {
    summary: "Run a completion task against the configured provider",
    requestBody: jsonBody({
      type: "object", required: ["task", "prompt"],
      properties: {
        task: str({
          maxLength: 64, pattern: "^[a-z][a-z0-9_-]*$",
          description: "Lowercase task name routed against the operator model catalogue; a task no model serves is 503 NO_MODEL.",
        }),
        prompt: str({
          maxLength: 8000,
          description: "Non-blank, <= 8000 chars. Injection-screened and PII-redacted before any provider call.",
        }),
        minQuality: int({ minimum: 0, maximum: 100, description: "Default 0." }),
        estTokens,
      },
    }, "Model, system prompt and userId are never read from the body; spend charges the session account. Per-account rate limit applies (default 30/min) on top of the server buckets."),
    responses: {
      "200": ok("Completion with real usage and settled charge.", obj(
        Object.keys(completion), completion)),
      "400": err("400 VALIDATION (task/prompt/minQuality/estTokens bounds) / INVALID_REQUEST."),
      ...aiErrors,
    },
  },
  "POST /api/v1/ai/tutor": {
    summary: "Tutor completion (socratic/explain/quiz) in Bangla or English",
    requestBody: jsonBody({
      type: "object", required: ["subject", "level", "question"],
      properties: {
        subject: str({ maxLength: 120, description: "Non-blank, <= 120 chars." }),
        level: str({ maxLength: 80, description: "Non-blank, <= 80 chars." }),
        language: enumOf(["bn", "en"], {
          description: "Default \"bn\" when absent or null; anything else is 400 INVALID_LANGUAGE.",
        }),
        mode: enumOf(["socratic", "explain", "quiz"], {
          description: "Default \"socratic\" when absent or null; anything else is 400 INVALID_MODE.",
        }),
        question: str({ maxLength: 4000, description: "Non-blank, <= 4000 chars; wrapped as untrusted data in the prompt." }),
        context: str({
          maxLength: 8000,
          description: "Optional, but when present must be non-blank <= 8000 chars (empty string is 400 VALIDATION).",
        }),
        estTokens,
      },
    }, "The system prompt is built server-side; body system/model/userId are never read."),
    responses: {
      "200": ok("Tutor answer; quiz mode returns the validated quiz instead of raw text.", {
        oneOf: [
          obj([...Object.keys(completion), "mode"], {
            ...completion,
            mode: enumOf(["socratic", "explain"]),
          }),
          obj([...Object.keys(completion).filter((k) => k !== "text"), "mode", "quiz"], {
            ...Object.fromEntries(
              Object.entries(completion).filter(([k]) => k !== "text")),
            mode: { type: "string", const: "quiz" },
            quiz: obj(["questions"], {
              questions: arr(obj(
                ["prompt", "options", "correctIndex", "explanation"],
                {
                  prompt: str(),
                  options: arr(str(), { minItems: 2, maxItems: 6, description: "Unique non-empty options." }),
                  correctIndex: int({ minimum: 0 }),
                  explanation: str(),
                }), { minItems: 1 }),
            }),
          }),
        ],
      }),
      "400": err("400 VALIDATION (field bounds) / INVALID_LANGUAGE / INVALID_MODE / INVALID_REQUEST."),
      ...aiErrors,
      "502": err("502 AI_PROVIDER_ERROR / AI_BAD_RESPONSE, or INVALID_QUIZ — the provider returned a quiz that failed validation; the call happened and was charged (details carry chargedMicro/usageTokens/model)."),
    },
  },
  "GET /api/v1/ai/usage": {
    summary: "The caller's AI budget, spend and reservations",
    responses: {
      "200": ok("Usage for the session account.", obj(
        [...Object.keys(usage), "providerConfigured", "modelsConfigured"],
        { ...usage, providerConfigured: bool(), modelsConfigured: bool() })),
      "503": err("503 AI_LEDGER_NOT_CONFIGURED — an injected service without a cost ledger."),
    },
  },
  "POST /api/v1/ai/admin/budgets/:userId": {
    summary: "Set an account's AI budget (operator)",
    requestBody: jsonBody({
      type: "object", required: ["budgetMicro"],
      properties: {
        budgetMicro: int({
          minimum: 0, maximum: 1000000000000,
          description: "Integer micro-USD; 0 revokes spend. Absent is 400 VALIDATION.",
        }),
      },
    }),
    responses: {
      "200": ok("New budget with current usage.", obj(
        ["userId", ...Object.keys(usage)],
        { userId: str(), ...usage })),
      "400": err("400 VALIDATION — budgetMicro missing or out of range."),
      "404": err("404 ACCOUNT_NOT_FOUND — no account with that id (when the identity lookup is wired)."),
      "503": err("503 AI_LEDGER_NOT_CONFIGURED — no cost ledger to set a budget on."),
    },
  },
  "GET /api/v1/ai/kill-switch": {
    summary: "AI kill-switch snapshot (ops)",
    responses: {
      "200": ok("Flags and history; status/usage reads stay available while off.", killSwitchSnapshot(AI_FLAGS)),
    },
  },
  "POST /api/v1/ai/kill-switch": {
    summary: "Toggle an AI kill-switch flag (ops)",
    requestBody: enabledKillSwitchBody(AI_FLAGS),
    responses: {
      "200": ok("The recorded change.", killSwitchRecord(AI_FLAGS)),
      "400": err("400 VALIDATION (enabled not boolean) / UNKNOWN_FLAG / REASON_REQUIRED (disabling without a non-empty string reason)."),
    },
  },
});

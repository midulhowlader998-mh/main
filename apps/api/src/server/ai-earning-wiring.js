/**
 * Wave 13 Dev4 — ai + earning HTTP wiring.
 *
 * AI honest provider: there is NO default provider, NO default model
 * catalogue and a default budget of 0 micro-USD. Until the host
 * injects aiDeps { provider, models, defaultBudgetMicro } (or a
 * ready aiDeps.service), GET /api/v1/ai/status says so plainly and
 * complete/tutor answer 503 AI_PROVIDER_NOT_CONFIGURED — never a
 * fabricated answer. A provider without a model catalogue is a
 * half-configuration and fails at boot. Model ids/prices are
 * operator facts from aiDeps.models, never invented here and never
 * accepted from a request body; the caller cannot pick a model,
 * supply a system prompt, or name another userId — spend is always
 * charged to the session account through the module's
 * reserve/settle ledger, after its injection block + PII redaction.
 * Per-account AI rate limit (default 30/min, aiDeps.rateLimit) sits
 * on top of the server buckets because provider calls cost money.
 * Setting a user's budget is platform.system.configure (super-admin
 * only in today's catalog); a moderator/tenant role cannot mint AI
 * spend. Provider error text is never echoed (it can carry provider
 * internals); the reservation is released by the module on failure.
 *
 * Earning permission model (only codes already in the RBAC catalog,
 * proven at boot): public published catalog + visible reviews
 * (redacted: no seller/buyer account ids, no review notes, no order
 * ids); seller/buyer/affiliate flows are "authenticated" with the
 * module's ownership checks, actor always the session account;
 * listing review/suspend/reinstate + review visibility are
 * platform.content.moderate (platform_ops can moderate but cannot
 * move money); payout approve/reject/paid are
 * platform.wallet.operate; reading/refunding somebody else's order
 * as the platform needs platform.billing.refund. The module's
 * platform_admin role is derived per route from exactly those
 * grants — a moderator never inherits money powers through it.
 *
 * Honest money: the module's internal payment-confirmed route is
 * NOT mounted over HTTP at all (EARNING_NOT_MOUNTED_ROUTES). A paid
 * order stays pending_payment until the host calls
 * app.services.earning.confirmPayment(...) in-process after a real
 * gateway webhook is verified server-side; no session — buyer,
 * seller, moderator or super-admin — can claim an order paid over
 * HTTP. Free orders settle in the module with no provider. Payout
 * "paid" records an operator-supplied provider reference under the
 * wallet-operate gate; nothing here collects or sends money, and a
 * raw account/card-like destinationRef is rejected, not stored.
 *
 * Persistence honesty: defaults are in-memory (AI ledger, earning
 * store), so createWiredApp({ persistent: true }) also requires
 * injected aiDeps.service/ledger and earningDeps.service/store.
 */
import { HttpError } from "./errors.js";
import { RateLimiter } from "./rate-limit.js";
import { PERMISSION_BY_CODE } from "../modules/rbac/catalog.js";
import {
  AiService, AiError, CostLedger, createRouter, buildTutorPrompt, parseQuiz,
} from "../modules/ai/index.js";
import { EarningService, earningRoutes } from "../modules/earning/index.ts";

export const AI_ROUTE_PERMISSIONS = Object.freeze({
  "GET /api/v1/ai/status": "public",
  "POST /api/v1/ai/complete": "authenticated",
  "POST /api/v1/ai/tutor": "authenticated",
  "GET /api/v1/ai/usage": "authenticated",
  "POST /api/v1/ai/admin/budgets/:userId": "platform.system.configure",
  "GET /api/v1/ai/kill-switch": "platform.audit.read",
  "POST /api/v1/ai/kill-switch": "platform.kill_switch.toggle",
});

/** Dotted/authenticated gates for the mounted earning routes. */
export const EARNING_ROUTE_PERMISSIONS = Object.freeze({
  "GET /api/v1/earning/listings": "public",
  "GET /api/v1/earning/listings/:slug": "public",
  "GET /api/v1/earning/listings/:id/reviews": "public",
  "POST /api/v1/earning/listings": "authenticated",
  "GET /api/v1/earning/my/listings": "authenticated",
  "PATCH /api/v1/earning/listings/:id": "authenticated",
  "POST /api/v1/earning/listings/:id/submit": "authenticated",
  "POST /api/v1/earning/listings/:id/archive": "authenticated",
  "POST /api/v1/earning/admin/listings/:id/review": "platform.content.moderate",
  "POST /api/v1/earning/admin/listings/:id/suspend": "platform.content.moderate",
  "POST /api/v1/earning/admin/listings/:id/reinstate": "platform.content.moderate",
  "POST /api/v1/earning/admin/reviews/:id/visibility": "platform.content.moderate",
  "POST /api/v1/earning/coupons": "authenticated",
  "POST /api/v1/earning/coupons/:id/active": "authenticated",
  "POST /api/v1/earning/orders": "authenticated",
  "GET /api/v1/earning/orders/:id": "authenticated",
  "GET /api/v1/earning/my/orders": "authenticated",
  "POST /api/v1/earning/orders/:id/cancel": "authenticated",
  "POST /api/v1/earning/orders/:id/confirm-receipt": "authenticated",
  "POST /api/v1/earning/orders/:id/refund": "authenticated",
  "GET /api/v1/earning/my/entitlements": "authenticated",
  "GET /api/v1/earning/my/balance": "authenticated",
  "GET /api/v1/earning/my/ledger": "authenticated",
  "POST /api/v1/earning/my/payouts": "authenticated",
  "GET /api/v1/earning/my/payouts": "authenticated",
  "POST /api/v1/earning/admin/payouts/:id/approve": "platform.wallet.operate",
  "POST /api/v1/earning/admin/payouts/:id/reject": "platform.wallet.operate",
  "POST /api/v1/earning/admin/payouts/:id/paid": "platform.wallet.operate",
  "POST /api/v1/earning/affiliate/register": "authenticated",
  "GET /api/v1/earning/my/affiliate": "authenticated",
  "POST /api/v1/earning/reviews": "authenticated",
  "PATCH /api/v1/earning/reviews/:id": "authenticated",
  "POST /api/v1/earning/reviews/:id/reply": "authenticated",
});

/**
 * Module routes deliberately never mounted over HTTP. Payment
 * confirmation is a server-to-server fact (verified gateway
 * webhook -> host calls the service in-process), not a session
 * claim; mounting it would let a session mark orders paid.
 */
export const EARNING_NOT_MOUNTED_ROUTES = Object.freeze([
  "POST /api/v1/earning/internal/orders/:id/payment-confirmed",
]);

for (const [where, table] of [
  ["ai", AI_ROUTE_PERMISSIONS], ["earning", EARNING_ROUTE_PERMISSIONS],
]) {
  for (const [key, permission] of Object.entries(table)) {
    if (permission.includes(".") && !PERMISSION_BY_CODE.has(permission)) {
      throw new Error(
        `ai-earning-wiring: ${where} ${key} gate ${permission} is not in the RBAC catalog`,
      );
    }
  }
}

const pick = (obj, fields) => Object.fromEntries(
  fields.filter((f) => obj?.[f] !== undefined).map((f) => [f, obj[f]]),
);

const BN_BY_STATUS = {
  400: "অনুরোধটি সঠিক নয়",
  402: "AI বাজেট শেষ হয়ে গেছে",
  403: "এই কাজের অনুমতি আপনার নেই",
  404: "খুঁজে পাওয়া যায়নি",
  409: "অবস্থার সঙ্গে অনুরোধটি মিলছে না",
  422: "অনুরোধটি গ্রহণ করা যায়নি",
  429: "অনেক বেশি অনুরোধ হয়েছে; কিছুক্ষণ পরে আবার চেষ্টা করুন",
  502: "AI সরবরাহকারীর কাছ থেকে সঠিক উত্তর আসেনি",
  503: "এই সেবা এখনো চালু করা হয়নি",
  504: "AI সরবরাহকারী সময়মতো উত্তর দেয়নি",
};

const AI_ERROR_HTTP = {
  MODULE_DISABLED: [503, "ai is disabled by kill switch"],
  AI_PROVIDER_NOT_CONFIGURED: [503, "no AI provider is configured; refusing to fabricate a response"],
  NO_MODELS: [503, "no AI model catalogue is configured"],
  NO_MODEL: [503, "no configured AI model can serve this task"],
  INVALID_REQUEST: [400, null],
  INVALID_LANGUAGE: [400, null],
  INVALID_MODE: [400, null],
  INVALID_TOKENS: [400, null],
  PROMPT_INJECTION_SUSPECTED: [422, "the prompt was blocked by the injection guardrail"],
  AI_OUTPUT_BLOCKED: [422, "the AI provider output was withheld by the output filter"],
  BUDGET_EXCEEDED: [402, "AI budget exceeded for this account"],
  AI_TIMEOUT: [504, "the AI provider did not answer in time"],
  AI_PROVIDER_ERROR: [502, "the AI provider failed; no charge was settled"],
  AI_BAD_RESPONSE: [502, "the AI provider returned a malformed response; no charge was settled"],
  INVALID_QUIZ: [502, "the AI provider returned a quiz that failed validation"],
};

/** Translate a module AiError; provider internals never leak. */
export function aiHttpError(err) {
  if (err instanceof HttpError) return err;
  if (err instanceof AiError || typeof err?.code === "string") {
    const [status, safeMessage] = AI_ERROR_HTTP[err.code] ?? [400, null];
    return new HttpError(status, err.code,
      safeMessage ?? String(err.message ?? err.code),
      BN_BY_STATUS[status] ?? BN_BY_STATUS[400]);
  }
  return err;
}

function badRequest(message) {
  return new HttpError(400, "VALIDATION", message, BN_BY_STATUS[400]);
}

function requireText(value, field, maxLen) {
  if (typeof value !== "string" || value.trim() === "") {
    throw badRequest(`${field} is required`);
  }
  if (value.length > maxLen) throw badRequest(`${field} must be at most ${maxLen} characters`);
  return value;
}

function optionalInt(value, field, { min, max, fallback }) {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < min || value > max) {
    throw badRequest(`${field} must be an integer from ${min} to ${max}`);
  }
  return value;
}

/**
 * Construct (or accept injected) ai + earning services and register
 * their routes on the wired app. Returns { ai, aiLedger, earning }.
 */
export function registerAiEarningModules(app, {
  identity = null, rbac, now = null, aiDeps = {}, earningDeps = {},
} = {}) {
  const can = (accountId, code) =>
    Boolean(accountId) && rbac.can(accountId, code, { tenantId: null });

  // ---- AI service: honest defaults, half-config fails loud ----
  let ai;
  let aiLedger;
  let modelCount = null;
  if (aiDeps.service) {
    ai = aiDeps.service;
    if (typeof ai.complete !== "function") {
      throw new TypeError("aiDeps.service must provide complete()");
    }
    aiLedger = aiDeps.ledger ?? ai.ledger ?? null;
    modelCount = Array.isArray(aiDeps.models) ? aiDeps.models.length : null;
  } else {
    if (aiDeps.provider !== undefined && aiDeps.provider !== null &&
        typeof aiDeps.provider.complete !== "function") {
      throw new TypeError("aiDeps.provider must provide complete({model, system, prompt, task})");
    }
    const router = aiDeps.router ??
      (aiDeps.models !== undefined ? createRouter(aiDeps.models) : null);
    modelCount = Array.isArray(aiDeps.models) ? aiDeps.models.length : null;
    if (aiDeps.provider && !router) {
      throw new TypeError(
        "aiDeps.provider requires aiDeps.models (or aiDeps.router): " +
        "a provider with no model catalogue cannot route or price a call",
      );
    }
    aiLedger = aiDeps.ledger ?? new CostLedger({
      defaultBudgetMicro: aiDeps.defaultBudgetMicro ?? 0,
    });
    ai = new AiService({
      provider: aiDeps.provider ?? null,
      router,
      ledger: aiLedger,
      ...(aiDeps.timeoutMs !== undefined ? { timeoutMs: aiDeps.timeoutMs } : {}),
      ...(aiDeps.blockOnInjection !== undefined
        ? { blockOnInjection: aiDeps.blockOnInjection } : {}),
      ...(aiDeps.killSwitch ? { killSwitch: aiDeps.killSwitch } : {}),
    });
  }
  const providerConfigured = typeof ai.provider?.complete === "function";
  const modelsConfigured = Boolean(ai.router) || modelCount !== null;

  const aiLimit = aiDeps.rateLimit === false ? null : {
    max: aiDeps.rateLimit?.max ?? 30,
    windowMs: aiDeps.rateLimit?.windowMs ?? 60_000,
  };
  if (aiLimit && (!Number.isInteger(aiLimit.max) || aiLimit.max <= 0 ||
      !Number.isInteger(aiLimit.windowMs) || aiLimit.windowMs <= 0)) {
    throw new TypeError("aiDeps.rateLimit max/windowMs must be positive integers");
  }
  const aiLimiter = aiLimit ? new RateLimiter({
    now: now ? () => now().getTime() : Date.now,
  }) : null;
  const enforceAiRateLimit = (accountId) => {
    if (!aiLimiter) return;
    const result = aiLimiter.check(`ai:${accountId}`, aiLimit);
    if (!result.allowed) {
      const retryAfterSeconds = Math.max(1, Math.ceil(result.retryAfterMs / 1000));
      const err = new HttpError(429, "RATE_LIMITED",
        "too many AI requests; try again later", BN_BY_STATUS[429],
        { retryAfterSeconds });
      err.headers = { "retry-after": String(retryAfterSeconds) };
      throw err;
    }
  };

  const aiUsage = (userId) => {
    if (!aiLedger || typeof aiLedger.usage !== "function") {
      throw new HttpError(503, "AI_LEDGER_NOT_CONFIGURED",
        "no AI cost ledger is configured", BN_BY_STATUS[503]);
    }
    return aiLedger.usage(userId);
  };

  const runAi = async (ctx, input) => {
    enforceAiRateLimit(ctx.accountId);
    try {
      return await ai.complete({ userId: ctx.accountId, ...input });
    } catch (err) {
      throw aiHttpError(err);
    }
  };

  app.registry.registerModule({
    name: "ai",
    routes: [
      {
        method: "GET", path: "/api/v1/ai/status",
        permission: AI_ROUTE_PERMISSIONS["GET /api/v1/ai/status"],
        handler: async () => ({
          status: 200,
          body: {
            providerConfigured,
            modelsConfigured,
            modelCount,
            // Configured means a call can be attempted; budget is
            // per account and defaults to 0 until the operator
            // grants spend (see /usage), so this never claims a
            // free/unlimited service.
            configured: providerConfigured && modelsConfigured,
            killSwitch: { ...ai.killSwitch.flags },
          },
        }),
      },
      {
        method: "POST", path: "/api/v1/ai/complete",
        permission: AI_ROUTE_PERMISSIONS["POST /api/v1/ai/complete"],
        handler: async (ctx) => {
          const body = pick(ctx.body, ["task", "prompt", "minQuality", "estTokens"]);
          const task = requireText(body.task, "task", 64);
          if (!/^[a-z][a-z0-9_-]*$/.test(task)) {
            throw badRequest("task must be a lowercase task name");
          }
          const result = await runAi(ctx, {
            task,
            prompt: requireText(body.prompt, "prompt", 8000),
            minQuality: optionalInt(body.minQuality, "minQuality",
              { min: 0, max: 100, fallback: 0 }),
            estTokens: optionalInt(body.estTokens, "estTokens",
              { min: 1, max: 8192, fallback: 1000 }),
          });
          return { status: 200, body: result };
        },
      },
      {
        method: "POST", path: "/api/v1/ai/tutor",
        permission: AI_ROUTE_PERMISSIONS["POST /api/v1/ai/tutor"],
        handler: async (ctx) => {
          const body = pick(ctx.body, [
            "subject", "level", "language", "mode", "question", "context", "estTokens",
          ]);
          let built;
          try {
            built = buildTutorPrompt({
              subject: requireText(body.subject, "subject", 120),
              level: requireText(body.level, "level", 80),
              language: body.language ?? "bn",
              mode: body.mode ?? "socratic",
              question: requireText(body.question, "question", 4000),
              context: body.context === undefined
                ? "" : requireText(body.context, "context", 8000),
            });
          } catch (err) {
            throw aiHttpError(err);
          }
          const mode = body.mode ?? "socratic";
          const result = await runAi(ctx, {
            task: "tutor",
            system: built.system,
            prompt: built.user,
            estTokens: optionalInt(body.estTokens, "estTokens",
              { min: 1, max: 8192, fallback: 1000 }),
          });
          if (mode === "quiz") {
            let quiz;
            try {
              quiz = parseQuiz(result.text);
            } catch (err) {
              // The provider call happened and was charged; say so
              // instead of returning an unvalidated quiz.
              const httpErr = aiHttpError(err);
              httpErr.details = {
                chargedMicro: result.chargedMicro,
                usageTokens: result.usageTokens,
                model: result.model,
              };
              throw httpErr;
            }
            const { text: _raw, ...rest } = result;
            return { status: 200, body: { ...rest, mode, quiz } };
          }
          return { status: 200, body: { ...result, mode } };
        },
      },
      {
        method: "GET", path: "/api/v1/ai/usage",
        permission: AI_ROUTE_PERMISSIONS["GET /api/v1/ai/usage"],
        handler: async (ctx) => ({
          status: 200,
          body: { ...aiUsage(ctx.accountId), providerConfigured, modelsConfigured },
        }),
      },
      {
        method: "POST", path: "/api/v1/ai/admin/budgets/:userId",
        permission: AI_ROUTE_PERMISSIONS["POST /api/v1/ai/admin/budgets/:userId"],
        handler: async (ctx) => {
          const budgetMicro = optionalInt(ctx.body?.budgetMicro, "budgetMicro",
            { min: 0, max: 1_000_000_000_000, fallback: undefined });
          if (budgetMicro === undefined) throw badRequest("budgetMicro is required");
          if (!aiLedger || typeof aiLedger.setBudget !== "function") {
            throw new HttpError(503, "AI_LEDGER_NOT_CONFIGURED",
              "no AI cost ledger is configured", BN_BY_STATUS[503]);
          }
          // Gate already proved system.configure, so probing account
          // existence here is an operator action, not an oracle.
          if (identity && typeof identity.hasAccount === "function" &&
              !(await identity.hasAccount(ctx.params.userId))) {
            throw new HttpError(404, "ACCOUNT_NOT_FOUND",
              "no account with that id", BN_BY_STATUS[404]);
          }
          await aiLedger.setBudget(ctx.params.userId, budgetMicro);
          return {
            status: 200,
            body: { userId: ctx.params.userId, ...aiLedger.usage(ctx.params.userId) },
          };
        },
      },
      {
        // Kill switch (Wave 22): platform toggle. In PG mode the host
        // injects aiDeps.onKillSwitchChange (history append); a
        // persistence failure rolls the flag back, never a fake flip.
        method: "GET", path: "/api/v1/ai/kill-switch",
        permission: AI_ROUTE_PERMISSIONS["GET /api/v1/ai/kill-switch"],
        handler: async () => ({
          status: 200, body: ai.killSwitch.snapshot(),
        }),
      },
      {
        method: "POST", path: "/api/v1/ai/kill-switch",
        permission: AI_ROUTE_PERMISSIONS["POST /api/v1/ai/kill-switch"],
        handler: async (ctx) => {
          if (typeof ctx.body?.enabled !== "boolean") {
            throw badRequest("enabled must be a boolean");
          }
          const before = ai.killSwitch.snapshot();
          let record;
          try {
            record = ai.killSwitch.set(ctx.body.flag, ctx.body.enabled, {
              by: ctx.accountId,
              reason: typeof ctx.body.reason === "string"
                ? ctx.body.reason : null,
            });
            await aiDeps.onKillSwitchChange?.(record);
          } catch (err) {
            ai.killSwitch.flags = { ...before.flags };
            ai.killSwitch.history = before.history;
            throw aiHttpError(err);
          }
          return { status: 200, body: record };
        },
      },
    ],
  });

  // ---- Earning service ----
  if (earningDeps.config !== undefined) {
    const c = earningDeps.config;
    const checks = [
      ["platformFeeBps", 0, 10_000], ["holdMs", 0, Number.MAX_SAFE_INTEGER],
      ["minPayoutMinor", 0, Number.MAX_SAFE_INTEGER],
      ["orderTtlMs", 1, Number.MAX_SAFE_INTEGER],
    ];
    for (const [field, min, max] of checks) {
      if (c[field] !== undefined &&
          (!Number.isInteger(c[field]) || c[field] < min || c[field] > max)) {
        throw new TypeError(`earningDeps.config.${field} must be an integer from ${min} to ${max}`);
      }
    }
  }
  const earning = earningDeps.service ?? new EarningService({
    ...(earningDeps.store ? { store: earningDeps.store } : {}),
    ...(earningDeps.config ? { config: earningDeps.config } : {}),
    ...(now ? { now: () => now().getTime() } : {}),
    ...(earningDeps.newId ? { newId: earningDeps.newId } : {}),
  });

  const EARNING_BODY_ALLOWLIST = {
    "POST /api/v1/earning/listings":
      ["title", "description", "category", "priceMinor", "currency", "affiliateBps"],
    "PATCH /api/v1/earning/listings/:id":
      ["title", "description", "priceMinor", "affiliateBps"],
    "POST /api/v1/earning/admin/listings/:id/review": ["decision", "note"],
    "POST /api/v1/earning/admin/listings/:id/suspend": ["reason"],
    "POST /api/v1/earning/admin/reviews/:id/visibility": ["visible"],
    "POST /api/v1/earning/coupons":
      ["code", "kind", "value", "currency", "listingId", "minSpendMinor",
        "maxRedemptions", "startsAt", "endsAt"],
    "POST /api/v1/earning/coupons/:id/active": ["active"],
    "POST /api/v1/earning/orders":
      ["listingId", "couponCode", "affiliateCode", "idempotencyKey"],
    "POST /api/v1/earning/orders/:id/refund":
      ["amountMinor", "reason", "idempotencyKey"],
    "POST /api/v1/earning/my/payouts": ["amountMinor", "currency", "destinationRef"],
    "POST /api/v1/earning/admin/payouts/:id/reject": ["reason"],
    "POST /api/v1/earning/admin/payouts/:id/paid": ["providerRef"],
    "POST /api/v1/earning/affiliate/register": ["code"],
    "POST /api/v1/earning/reviews": ["orderId", "rating", "text"],
    "PATCH /api/v1/earning/reviews/:id": ["rating", "text"],
    "POST /api/v1/earning/reviews/:id/reply": ["text"],
  };
  const EARNING_QUERY_ALLOWLIST = {
    // No sellerId filter publicly: seller account ids are not public.
    "GET /api/v1/earning/listings":
      ["category", "currency", "maxPriceMinor", "search", "page", "pageSize"],
    "GET /api/v1/earning/listings/:id/reviews": ["page", "pageSize"],
    "GET /api/v1/earning/my/listings": ["page", "pageSize"],
    "GET /api/v1/earning/my/orders": ["role", "page", "pageSize"],
    "GET /api/v1/earning/my/balance": ["currency"],
    "GET /api/v1/earning/my/ledger": ["currency", "page", "pageSize"],
    "GET /api/v1/earning/my/payouts": ["page", "pageSize"],
  };
  // Which platform grant, if any, mints the module's platform_admin
  // role for this route. Moderation and money stay separate.
  const EARNING_ROLE_GRANT = {
    "POST /api/v1/earning/admin/listings/:id/review": "platform.content.moderate",
    "POST /api/v1/earning/admin/listings/:id/suspend": "platform.content.moderate",
    "POST /api/v1/earning/admin/listings/:id/reinstate": "platform.content.moderate",
    "POST /api/v1/earning/admin/reviews/:id/visibility": "platform.content.moderate",
    "POST /api/v1/earning/admin/payouts/:id/approve": "platform.wallet.operate",
    "POST /api/v1/earning/admin/payouts/:id/reject": "platform.wallet.operate",
    "POST /api/v1/earning/admin/payouts/:id/paid": "platform.wallet.operate",
    "GET /api/v1/earning/orders/:id": "platform.billing.refund",
    "POST /api/v1/earning/orders/:id/refund": "platform.billing.refund",
  };

  const strip = (obj, fields) => {
    if (!obj || typeof obj !== "object") return obj;
    for (const f of fields) delete obj[f];
    return obj;
  };
  const redactEarning = (key, body, { actorId, platformMoney }) => {
    // Module results are live store objects: clone before redacting
    // so a response can never mutate stored records.
    const data = structuredClone(body);
    if (key === "GET /api/v1/earning/listings") {
      for (const item of data.items ?? []) strip(item, ["sellerId", "reviewNote"]);
    } else if (key === "GET /api/v1/earning/listings/:slug") {
      if (data.sellerId !== actorId) strip(data, ["sellerId", "reviewNote"]);
    } else if (key === "GET /api/v1/earning/listings/:id/reviews") {
      for (const item of data.items ?? []) strip(item, ["buyerId", "sellerId", "orderId"]);
    } else if ([
      "POST /api/v1/earning/reviews",
      "PATCH /api/v1/earning/reviews/:id",
      "POST /api/v1/earning/reviews/:id/reply",
    ].includes(key)) {
      strip(data, ["buyerId", "sellerId", "orderId"]);
    } else if (!platformMoney && [
      "POST /api/v1/earning/orders",
      "GET /api/v1/earning/orders/:id",
      "POST /api/v1/earning/orders/:id/cancel",
      "POST /api/v1/earning/orders/:id/confirm-receipt",
    ].includes(key)) {
      strip(data, ["providerRef", "idempotencyKey"]);
    } else if (!platformMoney && key === "GET /api/v1/earning/my/orders") {
      for (const item of data.items ?? []) strip(item, ["providerRef", "idempotencyKey"]);
    }
    return data;
  };

  const earningTable = earningRoutes(earning);
  const mounted = [];
  for (const route of earningTable) {
    const key = `${route.method} ${route.pattern}`;
    if (EARNING_NOT_MOUNTED_ROUTES.includes(key)) continue;
    const permission = EARNING_ROUTE_PERMISSIONS[key];
    if (!permission) {
      // A new module route without a gate mapping fails at boot,
      // never mounts as merely-authenticated by accident.
      throw new Error(`ai-earning-wiring: earning route has no permission mapping: ${key}`);
    }
    mounted.push({
      method: route.method,
      path: route.pattern,
      permission,
      handler: async (ctx) => {
        let actorId = ctx.accountId ?? null;
        if (!actorId && permission === "public") {
          // Optional auth: the seller may read their own unpublished
          // listing by slug; anything else is anonymous.
          const auth = await app.auth.authenticate(ctx.headers ?? {});
          actorId = auth.authenticated ? auth.accountId : null;
        }
        const body = pick(ctx.body, EARNING_BODY_ALLOWLIST[key] ?? []);
        if (key === "POST /api/v1/earning/my/payouts" &&
            typeof body.destinationRef === "string" &&
            body.destinationRef.replace(/\D/g, "").length >= 10) {
          throw new HttpError(400, "RAW_DESTINATION_REJECTED",
            "destinationRef must be a masked reference, not a full account/card number",
            "পূর্ণ অ্যাকাউন্ট/কার্ড নম্বর দেওয়া যাবে না; ঢাকা (masked) রেফারেন্স দিন");
        }
        const grant = EARNING_ROLE_GRANT[key];
        const platformRole = grant !== undefined && can(actorId, grant);
        try {
          const result = await route.handler({
            actorId,
            roles: platformRole ? ["platform_admin"] : [],
            params: ctx.params ?? {},
            query: pick(ctx.query, EARNING_QUERY_ALLOWLIST[key] ?? []),
            body,
          });
          return {
            status: result.status,
            body: redactEarning(key, result.body, {
              actorId,
              platformMoney: platformRole && grant === "platform.billing.refund",
            }),
          };
        } catch (err) {
          if (err && typeof err.code === "string" && Number.isInteger(err.httpStatus)) {
            throw new HttpError(err.httpStatus, err.code,
              String(err.message ?? err.code),
              err.messageBn ?? BN_BY_STATUS[err.httpStatus] ?? BN_BY_STATUS[400]);
          }
          throw err;
        }
      },
    });
  }
  // Every gate-map entry must correspond to a real module route, so
  // a renamed route cannot leave a stale gate behind silently.
  for (const key of Object.keys(EARNING_ROUTE_PERMISSIONS)) {
    if (!earningTable.some((r) => `${r.method} ${r.pattern}` === key)) {
      throw new Error(`ai-earning-wiring: gate mapped for unknown earning route: ${key}`);
    }
  }
  // Kill switch (Wave 22): platform toggle, added here rather than
  // the module table (whose gate map is validated against module
  // routes). Write-through services persist before resolving.
  mounted.push(
    {
      method: "GET", path: "/api/v1/earning/kill-switch",
      permission: "platform.audit.read",
      handler: async () => ({
        status: 200, body: earning.killSwitch.snapshot(),
      }),
    },
    {
      method: "POST", path: "/api/v1/earning/kill-switch",
      permission: "platform.kill_switch.toggle",
      handler: async (ctx) => {
        if (typeof ctx.body?.enabled !== "boolean") {
          throw badRequest("enabled must be a boolean");
        }
        try {
          const record = await earning.killSwitch.set(
            ctx.body.flag, ctx.body.enabled, {
              by: ctx.accountId,
              reason: typeof ctx.body.reason === "string"
                ? ctx.body.reason : null,
            });
          return { status: 200, body: record };
        } catch (err) {
          if (err && typeof err.code === "string" &&
              Number.isInteger(err.httpStatus)) {
            throw new HttpError(err.httpStatus, err.code,
              String(err.message ?? err.code),
              err.messageBn ?? BN_BY_STATUS[err.httpStatus] ?? BN_BY_STATUS[400]);
          }
          throw err;
        }
      },
    },
  );
  app.registry.registerModule({ name: "earning", routes: mounted });

  return { ai, aiLedger, earning };
}

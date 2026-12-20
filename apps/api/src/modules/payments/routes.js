/**
 * Payments HTTP contract (Wave 11): /api/v1 prefix, a declared dotted
 * permission on every endpoint, idempotency key on money writes,
 * machine-readable error code + bn/en message + requestId.
 *
 * Framework-agnostic like wallet/billing: the shared server layer
 * adapts its request into { actor, body, query, headers, rawBody } and
 * mounts `paymentsRoutes`. `actor` is host-bound from the verified
 * session + RBAC effective permissions (dotted codes); nothing in the
 * body can set payerId/actorId — both are forced from the actor, so a
 * client can never create or refund a payment as someone else.
 *
 * Ownership: a payment is visible to its payer, or to a holder of
 * platform.payment.read/operate. Anyone else gets PAYMENT_NOT_FOUND —
 * another payer's payment is indistinguishable from a missing one.
 * Refunds and reconciliation are platform.payment.operate only: the
 * payer (or a tenant admin) must never refund themselves.
 *
 * Provider registration / enable-disable and the kill-switch are
 * deliberately NOT routed: adapters and webhook secrets are host
 * configuration, like RBAC bootstrap. The webhook route is
 * public:signature-verified; the service verifies the signature over
 * the RAW body before trusting anything in it.
 */
import { fail, PaymentsError } from "./errors.js";

export const PAYMENT_PERMISSIONS = Object.freeze({
  read: "tenant.payment.read",
  write: "tenant.payment.write",
  platformRead: "platform.payment.read",
  operate: "platform.payment.operate",
});

/** HTTP status + Bangla message per error code (en comes from the error). */
export const PAYMENT_ERROR_HTTP = Object.freeze({
  VALIDATION_FAILED: [400, "তথ্য যাচাই ব্যর্থ।"],
  INVALID_AMOUNT: [400, "অঙ্ক ক্ষুদ্রতম এককে ধনাত্মক পূর্ণসংখ্যা হতে হবে।"],
  INVALID_CURRENCY: [400, "মুদ্রা সঠিক নয়।"],
  INVALID_PROVIDER: [400, "প্রোভাইডারের তথ্য সঠিক নয়।"],
  IDEMPOTENCY_KEY_REQUIRED: [400, "অর্থের কাজে পুনরাবৃত্তি-চাবি আবশ্যক।"],
  WEBHOOK_BAD_PAYLOAD: [400, "ওয়েবহুকের তথ্য পড়া যায়নি।"],
  WEBHOOK_SIGNATURE_INVALID: [400, "ওয়েবহুক স্বাক্ষর যাচাই ব্যর্থ; ঘটনা গ্রহণ হয়নি।"],
  WEBHOOK_TIMESTAMP_STALE: [400, "ওয়েবহুকের সময় মেয়াদোত্তীর্ণ; ঘটনা গ্রহণ হয়নি।"],
  FORBIDDEN: [403, "অনুমতি নেই।"],
  TENANT_CONTEXT_REQUIRED: [403, "আগে প্রতিষ্ঠানের প্রসঙ্গ বেছে নিতে হবে।"],
  PAYMENT_NOT_FOUND: [404, "পেমেন্ট পাওয়া যায়নি।"],
  REFUND_NOT_FOUND: [404, "ফেরতের তথ্য পাওয়া যায়নি।"],
  WEBHOOK_UNKNOWN_PAYMENT: [404, "ওয়েবহুকের পেমেন্ট পাওয়া যায়নি।"],
  WEBHOOK_UNKNOWN_REFUND: [404, "ওয়েবহুকের ফেরত পাওয়া যায়নি।"],
  IDEMPOTENCY_CONFLICT: [409, "একই পুনরাবৃত্তি-চাবি ভিন্ন অনুরোধে ব্যবহার হয়েছে।"],
  PAYMENT_NOT_SETTLED: [409, "পেমেন্ট নিষ্পত্তি হয়নি, তাই ফেরত দেওয়া যাবে না।"],
  REFUND_EXCEEDS_SETTLED: [409, "ফেরতের অঙ্ক নিষ্পত্তি হওয়া অঙ্কের বেশি হতে পারে না।"],
  PROVIDER_EXISTS: [409, "এই প্রোভাইডার ইতিমধ্যে আছে।"],
  WEBHOOK_EVENT_CONFLICT: [409, "একই ওয়েবহুক ঘটনা ভিন্ন তথ্যে আবার এসেছে।"],
  CURRENCY_NOT_SUPPORTED: [422, "এই প্রোভাইডার এই মুদ্রা সমর্থন করে না।"],
  REFUND_NOT_SUPPORTED: [422, "এই প্রোভাইডার ফেরত সমর্থন করে না।"],
  RECONCILE_NOT_SUPPORTED: [422, "এই প্রোভাইডারে মিলিয়ে দেখা যায় না।"],
  PROVIDER_NOT_CONFIGURED: [503, "পেমেন্ট প্রোভাইডার যুক্ত নেই; কোনো অর্থ কাটা হয়নি।"],
  PROVIDER_DISABLED: [503, "এই প্রোভাইডার সাময়িকভাবে বন্ধ আছে।"],
  WEBHOOK_NOT_CONFIGURED: [503, "ওয়েবহুক যাচাইয়ের ব্যবস্থা নেই; ঘটনা গ্রহণ হয়নি।"],
  MODULE_DISABLED: [503, "পেমেন্ট সেবা বন্ধ আছে।"],
  PROVIDER_ERROR: [502, "প্রোভাইডারে সমস্যা হয়েছে; ফলাফল নিশ্চিত নয়।"],
  PROVIDER_BAD_RESPONSE: [502, "প্রোভাইডারের উত্তর গ্রহণযোগ্য নয়।"],
});

export function paymentErrorHttp(err) {
  const [status, messageBn] = PAYMENT_ERROR_HTTP[err?.code] ?? [500, "সার্ভারে অভ্যন্তরীণ ত্রুটি ঘটেছে।"];
  return { status, messageBn };
}

function idempotencyKey(req) {
  const fromHeader = req.headers?.["idempotency-key"] ?? req.headers?.["Idempotency-Key"];
  const fromBody = req.body?.idempotencyKey;
  return typeof fromHeader === "string" ? fromHeader : typeof fromBody === "string" ? fromBody : "";
}

// SEC-17 (Wave 15): the service scopes keys itself —
// tenant+account:<payer>+payment.create for charges,
// tenant+resource:payment:<id>+payment.refund for refunds — so the
// raw client key passes through and a different operator's refund
// retry still dedupes instead of refunding twice. (Wave 11 hashed
// tenant+actor into the key here, which broke that cross-operator
// dedupe and left direct service callers globally scoped.)

const str = (body, field) => (typeof body?.[field] === "string" ? body[field] : "");
const num = (body, field) => (typeof body?.[field] === "number" ? body[field] : Number.NaN);
const has = (req, code) => (req.actor.permissions ?? []).includes(code);

function requireTenantContext(req) {
  if (!req.actor.tenantId) {
    fail("TENANT_CONTEXT_REQUIRED", "switch to a tenant context before using payments");
  }
}

/** Own payment, or platform reader/operator; otherwise "not found". */
function visiblePayment(service, req, paymentId) {
  let payment;
  try {
    payment = service.getPayment(paymentId);
  } catch (err) {
    if (err instanceof PaymentsError && err.code === "PAYMENT_NOT_FOUND") throw err;
    throw err;
  }
  const platform = has(req, PAYMENT_PERMISSIONS.platformRead) ||
    has(req, PAYMENT_PERMISSIONS.operate);
  if (
    !platform &&
    (payment.payerId !== req.actor.accountId ||
      // SEC-17 tenant scope: the same account in another tenant
      // context must not read this tenant's payment.
      (payment.tenantId && req.actor.tenantId && payment.tenantId !== req.actor.tenantId))
  ) {
    fail("PAYMENT_NOT_FOUND", `payment not found: ${paymentId}`);
  }
  return payment;
}

// Static segments (providers/summary/webhooks) precede :id — the
// server router is first-match, so order here is load-bearing.
export const paymentsRoutes = [
  {
    method: "GET",
    pattern: "/api/v1/payments/providers",
    permission: PAYMENT_PERMISSIONS.read,
    handler: async (s) => ({ status: 200, data: { providers: s.listProviders() } }),
  },
  {
    method: "GET",
    pattern: "/api/v1/payments/summary",
    permission: PAYMENT_PERMISSIONS.platformRead,
    handler: async (s) => ({ status: 200, data: s.summary() }),
  },
  {
    method: "POST",
    pattern: "/api/v1/payments/webhooks/:provider",
    permission: "public:signature-verified",
    handler: async (s, req, params) => ({
      status: 200,
      data: await s.handleWebhook({
        providerId: params.provider ?? "",
        rawBody: req.rawBody ?? "",
        headers: req.headers ?? {},
      }),
    }),
  },
  {
    method: "POST",
    pattern: "/api/v1/payments",
    permission: PAYMENT_PERMISSIONS.write,
    handler: async (s, req) => {
      requireTenantContext(req);
      return {
        status: 201,
        data: await s.createPayment({
          tenantId: req.actor.tenantId,
          providerId: str(req.body, "providerId"),
          amountMinor: num(req.body, "amountMinor"),
          currency: str(req.body, "currency"),
          reference: str(req.body, "reference"),
          // Forced from the session; a body payerId is ignored.
          payerId: req.actor.accountId,
          metadata: req.body?.metadata,
          idempotencyKey: idempotencyKey(req),
        }),
      };
    },
  },
  {
    method: "GET",
    pattern: "/api/v1/payments",
    permission: PAYMENT_PERMISSIONS.read,
    handler: async (s, req) => {
      const all = s.listPayments({
        status: req.query?.status || null,
        providerId: req.query?.providerId || null,
      });
      const visible = has(req, PAYMENT_PERMISSIONS.platformRead) || has(req, PAYMENT_PERMISSIONS.operate)
        ? all
        : all.filter((p) => p.payerId === req.actor.accountId &&
            (!p.tenantId || !req.actor.tenantId || p.tenantId === req.actor.tenantId));
      return { status: 200, data: { payments: visible } };
    },
  },
  {
    method: "GET",
    pattern: "/api/v1/payments/:id",
    permission: PAYMENT_PERMISSIONS.read,
    handler: async (s, req, params) => ({
      status: 200,
      data: visiblePayment(s, req, params.id ?? ""),
    }),
  },
  {
    method: "POST",
    pattern: "/api/v1/payments/:id/reconcile",
    permission: PAYMENT_PERMISSIONS.operate,
    handler: async (s, _req, params) => ({
      status: 200,
      data: await s.reconcilePayment(params.id ?? ""),
    }),
  },
  {
    method: "POST",
    pattern: "/api/v1/payments/:id/refunds",
    permission: PAYMENT_PERMISSIONS.operate,
    handler: async (s, req, params) => ({
      status: 201,
      data: await s.requestRefund({
        paymentId: params.id ?? "",
        amountMinor: num(req.body, "amountMinor"),
        reason: typeof req.body?.reason === "string" ? req.body.reason : null,
        // Forced from the session; a body actorId is ignored.
        actorId: req.actor.accountId,
        idempotencyKey: idempotencyKey(req),
      }),
    }),
  },
  {
    method: "GET",
    pattern: "/api/v1/payments/:id/refunds",
    permission: PAYMENT_PERMISSIONS.read,
    handler: async (s, req, params) => {
      visiblePayment(s, req, params.id ?? "");
      return { status: 200, data: { refunds: s.listRefunds(params.id ?? "") } };
    },
  },
];

function matchPattern(pattern, path) {
  const patternParts = pattern.split("/").filter(Boolean);
  const pathParts = path.split("/").filter(Boolean);
  if (patternParts.length !== pathParts.length) return null;
  const params = {};
  for (let i = 0; i < patternParts.length; i += 1) {
    const p = patternParts[i];
    if (p.startsWith(":")) params[p.slice(1)] = decodeURIComponent(pathParts[i]);
    else if (p !== pathParts[i]) return null;
  }
  return params;
}

/** Dispatch one request; unknown route = honest 404, missing permission = 403. */
export function createPaymentsRouter(service) {
  return async (req) => {
    const requestId = req.actor?.requestId ?? null;
    try {
      for (const route of paymentsRoutes) {
        if (route.method !== req.method) continue;
        const params = matchPattern(route.pattern, req.path);
        if (!params) continue;
        const allowed =
          route.permission === "public:signature-verified" ||
          (req.actor.permissions ?? []).includes(route.permission) ||
          // Platform operators may use the tenant read surface for
          // support; ownership checks in the handlers still apply.
          (route.permission === PAYMENT_PERMISSIONS.read &&
            ((req.actor.permissions ?? []).includes(PAYMENT_PERMISSIONS.platformRead) ||
              (req.actor.permissions ?? []).includes(PAYMENT_PERMISSIONS.operate)));
        if (!allowed) fail("FORBIDDEN", `permission denied: ${route.permission}`, { permission: route.permission });
        const { status, data } = await route.handler(service, req, params);
        return { status, body: { data, requestId } };
      }
      return {
        status: 404,
        body: {
          error: { code: "ROUTE_NOT_FOUND", message: { bn: "পথ পাওয়া যায়নি।", en: "Route not found." } },
          requestId,
        },
      };
    } catch (err) {
      if (err instanceof PaymentsError) {
        const { status, messageBn } = paymentErrorHttp(err);
        return {
          status,
          body: {
            error: {
              code: err.code,
              message: { bn: messageBn, en: err.message },
              ...(err.details ? { details: err.details } : {}),
            },
            requestId,
          },
        };
      }
      throw err;
    }
  };
}

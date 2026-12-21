/**
 * Steps 126-130 — payout shared wiring (coordinator merge).
 * Spec paths translate to /api/v1/payouts/* and /api/v1/admin/payouts/*
 * (+ payout-batches), 13 routes. Gates reuse the existing catalog:
 * creator read/request = tenant.wallet.read/write, admin approve/
 * dispatch = platform.wallet.operate (super-admin only); the module's
 * payout:* permissions are derived from those grants + membership, and
 * its separation-of-duties (creator != approver, approver != dispatcher,
 * second approval on destination change, fresh step-up from the session
 * stamp) is module-enforced on account identity.
 *
 * SINGLE HOLD PATH DECISION (documented, binding): this module's
 * reservation is THE hold for creator/seller earnings payout requests
 * made through these routes. The wallet requestPayout hold
 * (POST /api/v1/wallet/payouts) remains the wallet-balance hold only.
 * The two must never be fed the same balance: therefore the ledger/
 * destination ports are NOT bound to wallet available entries here —
 * no entry-level earnings ledger with destination versioning exists
 * yet, and binding wallet entries would double-hold the same money
 * (off-ledger reservation + wallet available->held). Until that port
 * exists the default ports return null: balance/request answer honest
 * PAYOUT_NOT_FOUND (no earnings account), nothing is reserved, and
 * dispatch can never mark paid. Hosts may inject real ports via deps.
 * No licensed provider is registered (merchant 0).
 */
import { HttpError } from "./errors.js";
import {
  PayoutService, createPayoutRouter, payoutRoutes,
} from "../modules/payments/payouts/index.ts";

const GATE = {
  "payout:read": "tenant.wallet.read",
  "payout:request": "tenant.wallet.write",
  "payout:approve": "platform.wallet.operate",
  "payout:dispatch": "platform.wallet.operate",
};

export const PAYOUT_ROUTE_PERMISSIONS = Object.freeze(Object.fromEntries(
  payoutRoutes.map((r) => [
    `${r.method} ${r.pattern.replace(/^\/api\//, "/api/v1/")}`,
    GATE[r.permission],
  ])));

const BN_BY_STATUS = {
  400: "তথ্য ঠিকভাবে দেওয়া হয়নি", 401: "প্রথমে লগইন করতে হবে",
  403: "এই কাজের অনুমতি আপনার নেই", 404: "খুঁজে পাওয়া যায়নি",
  409: "বর্তমান অবস্থায় এই কাজ করা যাবে না",
  422: "তথ্য ঠিকভাবে দেওয়া হয়নি",
  429: "অনেক বেশি অনুরোধ হয়েছে; কিছুক্ষণ পরে আবার চেষ্টা করুন",
  502: "মীমাংসা এখনো সম্পন্ন হয়নি; আবার চেষ্টা করুন",
  503: "লাইসেন্সপ্রাপ্ত পেআউট সরবরাহকারী এখনো যুক্ত হয়নি",
};

/** Honest unbound ports: no earnings account / destination exists. */
export const UNBOUND_PAYOUT_PORTS = Object.freeze({
  ledger: Object.freeze({
    readEarningsAccount: async () => null,
    postSettlement: async () => {
      throw new Error("payout settlement ledger port is not bound");
    },
  }),
  destinations: Object.freeze({
    readDestination: async () => null,
  }),
});

export function createPayoutWiring(deps = {}) {
  const portsBound = Boolean(deps.ledger && deps.destinations);
  let service = deps.service ?? null;
  if (!service) {
    const { service: _s, provider, membershipRole, isPlatformOperator,
      ...opts } = deps;
    service = new PayoutService({
      ledger: UNBOUND_PAYOUT_PORTS.ledger,
      destinations: UNBOUND_PAYOUT_PORTS.destinations,
      ...opts,
    });
  }
  if (deps.provider !== undefined) service.registerProvider(deps.provider);
  const handle = createPayoutRouter(service);
  const actorFor = async (ctx) => {
    if (!ctx?.accountId || !ctx?.tenantId)
      throw new HttpError(403, "TENANT_CONTEXT_REQUIRED",
        "switch to a tenant context first (POST /api/v1/tenants/context)",
        "আগে প্রতিষ্ঠানের প্রসঙ্গ বেছে নিতে হবে");
    const permissions = [];
    const role = typeof deps.membershipRole === "function"
      ? await deps.membershipRole(ctx.tenantId, ctx.accountId) : null;
    if (role) permissions.push("payout:read", "payout:request");
    if (typeof deps.isPlatformOperator === "function" &&
        deps.isPlatformOperator(ctx) === true)
      permissions.push("payout:approve", "payout:dispatch");
    return { accountId: ctx.accountId, tenantId: ctx.tenantId,
      permissions, requestId: ctx.requestId ?? "",
      stepUpVerifiedAt: ctx.stepUpVerifiedAt ?? null };
  };
  const routes = payoutRoutes.map((r) => {
    const path = r.pattern.replace(/^\/api\//, "/api/v1/");
    return {
      method: r.method, path,
      permission: PAYOUT_ROUTE_PERMISSIONS[`${r.method} ${path}`],
      handler: async (ctx) => {
        const actor = await actorFor(ctx);
        const concrete = r.pattern.replace(/:([A-Za-z]+)/g,
          (_m, name) => encodeURIComponent(ctx.params?.[name] ?? ""));
        const res = await handle({ method: r.method, path: concrete,
          actor, body: ctx.body ?? {},
          query: { locale: ctx.query?.locale === "en" ? "en" : "bn",
            status: ctx.query?.status },
          headers: ctx.headers ?? {} });
        if (res.status >= 400) {
          const e = res.body?.error ?? {};
          throw new HttpError(res.status, e.code ?? "INTERNAL",
            e.message?.en ?? e.code ?? "payout error",
            e.message?.bn ?? BN_BY_STATUS[res.status] ?? BN_BY_STATUS[400],
            e.details && typeof e.details === "object" &&
              typeof e.details.field === "string"
              ? { field: e.details.field } : undefined);
        }
        return { status: res.status, body: res.body.data };
      },
    };
  });
  return {
    routes, service, portsBound,
    holdPath: "payouts-module-reservation",
    get providerConfigured() {
      return service.providerStatus().configured;
    },
    registerProvider: (p) => service.registerProvider(p),
  };
}

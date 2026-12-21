/**
 * Wave 11 Dev1 — wallet + billing + payments HTTP wiring.
 *
 * Permission model (catalog expanded in modules/rbac/catalog.js):
 * self-service money codes are tenant-scoped (tenant.wallet.read/write,
 * tenant.billing.read/write/sell, tenant.payment.read/write — viewer
 * reads own records, member buys/uses, manager also sells, admin/owner
 * inherit through the matrix); operating powers are platform-scoped
 * (platform.wallet.operate, platform.wallet.points,
 * platform.payment.operate, platform.billing.refund — super-admin only
 * in the system matrix) so a tenant owner/admin can never execute
 * their own payout, confirm their own top-up, mint points, resolve
 * their own escrow dispute or refund themselves.
 *
 * Every route is mounted with a dotted gate from the maps below; an
 * unmapped module route fails startup instead of mounting ungated.
 * The modules' internal colon permissions (wallet:ops, billing:seller,
 * …) are derived per request from the caller's RBAC effective
 * permissions — never from the request. wallet:provider-callback is
 * never granted to a session: top-up confirmation over HTTP is
 * platform-ops only, and a real provider must arrive via the
 * signature-verified webhooks (billing + payments).
 *
 * Tenant context: wallet/billing records are tenant-scoped in their
 * services (ops included), so those routes require the session's
 * bound tenant; a platform operator must also be a member of that
 * tenant to bind context. Payments records carry payerId instead:
 * create/read are payer-owned (idempotency keys namespaced per
 * tenant+payer in the module routes), refund/reconcile/summary are
 * platform-only and need no tenant context.
 *
 * Honest defaults: no licensed wallet provider (wallets stay
 * pending_provider), no billing gateway (GATEWAY_UNAVAILABLE), no
 * payments provider (PROVIDER_NOT_CONFIGURED). Hosts inject real
 * adapters via walletDeps.provider / billingDeps.gateways /
 * paymentsDeps.providers (registration is never routed — secrets must
 * not travel over HTTP), durable stores via walletDeps.store /
 * billingDeps.store / paymentsDeps.service. Step-up is the identity
 * session stamp (POST /api/v1/auth/step-up, SEC-03) carried on ctx;
 * payout destinations are registered + ops-verified through the
 * wallet routes themselves. walletDeps.actorContext(ctx) remains as
 * an additional host assertion (provider-side verification), and
 * body fields claiming either are ignored by the module routes.
 */
import { HttpError } from "./errors.js";
import { WalletService, walletRoutes } from "../modules/wallet/index.ts";
import { BillingService, billingRoutes } from "../modules/billing/index.ts";
import {
  PaymentsService, PaymentsError, paymentsRoutes, paymentErrorHttp,
} from "../modules/payments/index.js";

/**
 * Dotted gates for the money modules, keyed "METHOD pattern". The
 * wallet/billing tables declare colon permissions (wallet:read, …)
 * which the server grammar rightly rejects; these maps translate.
 */
export const WALLET_ROUTE_PERMISSIONS = Object.freeze({
  "POST /api/v1/wallet/account": "tenant.wallet.write",
  "GET /api/v1/wallet/balance": "tenant.wallet.read",
  "GET /api/v1/wallet/statement": "tenant.wallet.read",
  "GET /api/v1/wallet/limits": "tenant.wallet.read",
  "POST /api/v1/wallet/topups": "tenant.wallet.write",
  "POST /api/v1/wallet/topups/:id/confirm": "platform.wallet.operate",
  "POST /api/v1/wallet/transfers": "tenant.wallet.write",
  "POST /api/v1/wallet/escrow": "tenant.wallet.write",
  "POST /api/v1/wallet/escrow/:id/release": "tenant.wallet.write",
  "POST /api/v1/wallet/escrow/:id/refund": "tenant.wallet.write",
  "POST /api/v1/wallet/escrow/:id/dispute": "tenant.wallet.write",
  "POST /api/v1/wallet/escrow/:id/resolve": "platform.wallet.operate",
  "POST /api/v1/wallet/payout-destinations": "tenant.wallet.write",
  "GET /api/v1/wallet/payout-destinations": "tenant.wallet.read",
  "POST /api/v1/wallet/payout-destinations/:id/verify": "platform.wallet.operate",
  "POST /api/v1/wallet/payout-destinations/:id/reject": "platform.wallet.operate",
  "POST /api/v1/wallet/payout-destinations/:id/disable": "tenant.wallet.write",
  "POST /api/v1/wallet/payouts": "tenant.wallet.write",
  "POST /api/v1/wallet/payouts/:id/execute": "platform.wallet.operate",
  "POST /api/v1/wallet/payouts/:id/reject": "platform.wallet.operate",
  "GET /api/v1/wallet/points": "tenant.wallet.read",
  "POST /api/v1/wallet/points/earn": "platform.wallet.points",
  "POST /api/v1/wallet/points/spend": "tenant.wallet.write",
  "POST /api/v1/wallet/:id/freeze": "platform.wallet.operate",
  "POST /api/v1/wallet/:id/unfreeze": "platform.wallet.operate",
});

export const BILLING_ROUTE_PERMISSIONS = Object.freeze({
  "GET /api/v1/billing/prices": "tenant.billing.read",
  "POST /api/v1/billing/prices": "tenant.billing.sell",
  "POST /api/v1/billing/checkout-sessions": "tenant.billing.write",
  "POST /api/v1/billing/payment-intents": "tenant.billing.write",
  "POST /api/v1/billing/webhooks/:gateway": "public:signature-verified",
  "POST /api/v1/billing/subscriptions": "tenant.billing.write",
  "POST /api/v1/billing/subscriptions/:id/cancel": "tenant.billing.write",
  "GET /api/v1/billing/invoices": "tenant.billing.read",
  "GET /api/v1/billing/invoices/:id": "tenant.billing.read",
  "POST /api/v1/billing/refunds": "platform.billing.refund",
  "POST /api/v1/billing/splits": "tenant.billing.sell",
  // Splits are seller records (the service scopes by tenant only), so
  // reading one needs the seller code, not plain buyer read.
  "GET /api/v1/billing/splits/:orderRef": "tenant.billing.sell",
});

/** Payments routes already declare dotted codes; derived, not copied. */
export const PAYMENTS_ROUTE_PERMISSIONS = Object.freeze(Object.fromEntries(
  paymentsRoutes.map((r) => [`${r.method} ${r.pattern}`, r.permission]),
));

const WALLET_COLON = {
  "tenant.wallet.read": "wallet:read",
  "tenant.wallet.write": "wallet:write",
  "platform.wallet.operate": "wallet:ops",
  "platform.wallet.points": "wallet:points",
};
const BILLING_COLON = {
  "tenant.billing.read": "billing:read",
  "tenant.billing.write": "billing:write",
  "tenant.billing.sell": "billing:seller",
  "platform.billing.refund": "billing:ops",
};

export function registerMoneyModules(app, {
  rbac, now = null, walletDeps = {}, billingDeps = {}, paymentsDeps = {},
  // Steps 106-110: wiring.js mounts ONE unified invoice surface
  // (legacy billing invoices merged with the new invoice module)
  // and passes mountInvoiceReads: false so the two legacy read
  // routes are not registered twice. Default keeps them here.
  mountInvoiceReads = true,
} = {}) {
  const { service: walletService, store: walletStore, actorContext: walletActorContext,
    ...walletConfig } = walletDeps;
  const wallet = walletService ?? new WalletService(
    { provider: null, ...(now ? { now } : {}), ...walletConfig }, walletStore);
  const { service: billingService, store: billingStore, ...billingConfig } = billingDeps;
  const billing = billingService ?? new BillingService(
    { gateways: {}, ...(now ? { now } : {}), ...billingConfig }, billingStore);
  const { service: paymentsService, providers: paymentProviders = [],
    ...paymentsConfig } = paymentsDeps;
  const payments = paymentsService ?? new PaymentsService({
    ...(now ? { now: () => now().toISOString() } : {}), ...paymentsConfig,
  });
  for (const provider of paymentProviders) payments.registerProvider(provider);

  const effectiveDotted = (ctx) => [
    ...(ctx.tenantId
      ? rbac.effectivePermissions(ctx.accountId, { scope: "tenant", tenantId: ctx.tenantId })
      : []),
    ...rbac.effectivePermissions(ctx.accountId, { scope: "platform" }),
  ];
  const moneyActor = (ctx, colonTable, { requireTenant = true } = {}) => {
    if (requireTenant && !ctx.tenantId) {
      throw new HttpError(403, "TENANT_CONTEXT_REQUIRED",
        "switch to a tenant context first (POST /api/v1/tenants/context)",
        "আগে প্রতিষ্ঠানের প্রসঙ্গ বেছে নিতে হবে");
    }
    const dotted = effectiveDotted(ctx);
    return {
      accountId: ctx.accountId,
      tenantId: ctx.tenantId ?? null,
      permissions: colonTable
        ? Object.entries(colonTable)
          .filter(([code]) => dotted.includes(code)).map(([, colon]) => colon)
        : dotted,
      requestId: ctx.requestId,
    };
  };
  const webhookActor = (ctx) => ({
    accountId: "", tenantId: null, permissions: [], requestId: ctx.requestId,
  });

  const mount = ({ name, routes, gates, service, actorFor }) => {
    const mapped = routes.map((route) => {
      const key = `${route.method} ${route.pattern}`;
      const permission = gates[key];
      if (!permission) {
        // Fail closed at startup: a module endpoint with no dotted
        // gate in the map must never mount as merely-authenticated.
        throw new TypeError(`money-wiring: no permission gate mapped for ${key} (${name})`);
      }
      return {
        method: route.method,
        path: route.pattern,
        permission,
        handler: async (ctx) => {
          try {
            const { status, data } = await route.handler(service, {
              method: ctx.method,
              path: ctx.path,
              actor: actorFor(ctx, permission),
              body: ctx.body ?? {},
              query: ctx.query ?? {},
              headers: ctx.headers ?? {},
              rawBody: ctx.rawBody ?? "",
            }, ctx.params ?? {});
            return { status, body: data };
          } catch (err) {
            if (err instanceof PaymentsError) {
              const { status, messageBn } = paymentErrorHttp(err);
              throw new HttpError(status, err.code, err.message, messageBn, err.details);
            }
            // Wallet/Billing errors already carry status+code+
            // messageBn; the server envelope translates them verbatim.
            throw err;
          }
        },
      };
    });
    app.registry.registerModule({ name, routes: mapped });
  };

  mount({
    name: "wallet", routes: walletRoutes, gates: WALLET_ROUTE_PERMISSIONS, service: wallet,
    actorFor: (ctx) => {
      const actor = moneyActor(ctx, WALLET_COLON);
      actor.tenantId = ctx.tenantId;
      // Session-bound step-up stamp (identity) by default; host hook
      // may assert its own stamp/destinations in addition.
      if (typeof ctx.stepUpVerifiedAt === "string") {
        actor.stepUpVerifiedAt = ctx.stepUpVerifiedAt;
      }
      const extra = typeof walletActorContext === "function" ? walletActorContext(ctx) : null;
      if (extra && typeof extra === "object") {
        if (typeof extra.stepUpVerifiedAt === "string") actor.stepUpVerifiedAt = extra.stepUpVerifiedAt;
        if (Array.isArray(extra.verifiedPayoutDestinationRefs)) {
          actor.verifiedPayoutDestinationRefs =
            extra.verifiedPayoutDestinationRefs.filter((x) => typeof x === "string");
        }
      }
      return actor;
    },
  });
  mount({
    name: "billing",
    routes: mountInvoiceReads ? billingRoutes : billingRoutes.filter((r) =>
      !["GET /api/v1/billing/invoices", "GET /api/v1/billing/invoices/:id"]
        .includes(`${r.method} ${r.pattern}`)),
    gates: BILLING_ROUTE_PERMISSIONS, service: billing,
    // The webhook actor is never trusted (the signature is); every
    // session route requires the bound tenant context.
    actorFor: (ctx, permission) => {
      if (permission === "public:signature-verified") {
        return { ...webhookActor(ctx), tenantId: "" };
      }
      const actor = moneyActor(ctx, BILLING_COLON);
      actor.tenantId = ctx.tenantId;
      return actor;
    },
  });
  mount({
    name: "payments", routes: paymentsRoutes, gates: PAYMENTS_ROUTE_PERMISSIONS, service: payments,
    actorFor: (ctx, permission) => permission === "public:signature-verified"
      ? webhookActor(ctx)
      // Platform routes (summary/reconcile/refund) need no tenant;
      // tenant.* gates already required a bound context upstream.
      : moneyActor(ctx, null, { requireTenant: permission.startsWith("tenant.") }),
  });

  return { wallet, billing, payments };
}

/**
 * Steps 391-415 — checkout / order / refund flow / creator
 * profile / publishing shared wiring (coordinator merge; all
 * five teams finished with no collision, module tests
 * 27+32+16+46+32 = 153/153 counted by the coordinator).
 *
 * Spec paths translate to /api/v1: checkout 14, order 20,
 * refund flow 10, creator profile 16, publishing 28 — 88
 * operations, each exactly once; catalog stays 49
 * (shop/creator already discovered), router 1569 -> 1657.
 * Hard delete: checkout cart-item removal only (the buyer's
 * own cart row; no order/payment record is ever deleted).
 *
 * Gates (existing catalog codes only, no new RBAC code; gate
 * necessary not sufficient, each module re-checks its own
 * table per request): all five tenant surfaces use
 * tenant.resource.read. Platform ops read-all is not bound
 * over tenant routes, so ops never sees tenant data here;
 * publishing publish-due/takedown and creator-profile ops
 * decisions follow each module's own role table (tenant
 * owner/admin act as institution_admin/owner inside their
 * tenant; a platform ops actor is not invented).
 *
 * Order creation stays host-internal: the module accepts only
 * the "checkout"/"system" creator roles, and no signed-in
 * user role maps to either, so POST /api/v1/orders refuses
 * every user (FORBIDDEN) — a buyer can never claim a payment
 * into existence. Checkout-to-order creation binds only when
 * a real payment provider is bound.
 *
 * Refund grant (refund flow): the module asks
 * can(accountId, "shop.refund.ops" | "shop.refund.execute" |
 * "shop.refund.audit.read"). Those are module-internal names,
 * not catalog codes; wiring.js maps them per request from
 * real tenant RBAC grants — tenant.content.moderate
 * (owner/admin/manager) covers ops/execute,
 * tenant.audit.read covers audit read — and passes the
 * result as actor.refundGrants. The delegate below binds
 * service.can to that one actor for the duration of the
 * (synchronous) handler call, so a grant can never be read
 * for another account or tenant. A host-injected deps.can or
 * deps.service keeps its own can() untouched. Four-eyes and
 * executor-differs rules stay inside the module.
 *
 * Actor role derives from the session-bound tenant
 * membership, re-read per request (wiring.js): owner/admin
 * keep their names, manager->staff, member->student,
 * viewer->guardian, and a manager with real teacher proof
 * acts as teacher (steps 241-265 rule). Per-module mapping
 * in wiring.js: checkout/order admin->institution_admin,
 * owner keeps the name, staff/teacher->seller,
 * student/guardian->buyer, with age claims bound from the
 * child-safety store (unknown age never invented, guardian
 * consent only from a verified link); creator profile
 * admin->institution_admin, owner keeps the name,
 * staff/teacher->creator, student/guardian keep their
 * names, age claims bound the same way; publishing
 * admin->institution_admin, owner keeps the name,
 * staff/teacher->creator, student/guardian keep their
 * names (review is a non-owner institution_admin/owner —
 * publication_reviewer is not bound to self-registered
 * accounts). body/query role/tenant claims are stripped.
 *
 * Ports bound by wiring.js to real existing stores (every
 * number counted from recorded rows, never invented):
 * checkout catalog to the product-catalog store (published
 * products only reach a cart; price/currency/audience read
 * from the recorded product row, seller is the recorded
 * owner); checkout/order/creator-profile/publishing audit
 * sinks to the per-tenant audit chain (fail-closed inside
 * each module); creator-profile works to published
 * publications of the profile owner (live version snapshot
 * titles/kind/audience; template maps to other, the profile
 * module's own kind table) and completed-order count to
 * fulfilled orders where the owner is the seller.
 *
 * Honestly unbound by default: checkout payment and
 * entitlements (sessions stay pending_payment, pay is honest
 * 503, access is never granted or called bought); order
 * paymentVerifier/entitlement/refundProcessor/
 * receiptExporter (orders cannot be created by users at all
 * until checkout binds a provider; receipt export honest
 * 503); refund orderPort/provider/ledger/entitlement (the
 * order store carries no refund policy version or fee split,
 * so no policy is invented — refund creation answers
 * ORDER_NOT_REFUNDABLE until a policy-bearing order source
 * is bound, execution stays blocked, never "refunded");
 * creator-profile reviews and verification (no review store
 * or evidence provider bound — reviewSummary null, badge
 * decision honest 503, never a fabricated rating or badge);
 * publishing entitlements and fileDelivery (delivery honest
 * 503, no invented URL, fileRef never leaves the server).
 * Every JSON answer from this file carries portsBound.
 */
import { HttpError } from "./errors.js";
import {
  CheckoutService, createCheckoutRoutes, CHECKOUT_ROUTES,
} from "../modules/shop/checkout/index.js";
import {
  OrderService, createOrderRoutes, ORDER_ROUTES,
} from "../modules/shop/order/index.js";
import {
  RefundFlowService, createRefundFlowRoutes,
  REFUND_FLOW_ROUTES,
} from "../modules/shop/refund-flow/index.js";
import {
  CreatorProfileService, createCreatorProfileRoutes,
  CREATOR_PROFILE_ROUTES,
} from "../modules/creator/creator-profile/index.js";
import {
  PublishingService, createPublishingRoutes,
  PUBLISHING_ROUTES,
} from "../modules/creator/publishing/index.js";
import { migrationHttpError } from "./wiring-steps-0181-0185.js";

function translate(spec) {
  const [method, specPath] = spec.split(" ");
  const livePath = specPath.replace(/^\/api\//, "/api/v1/")
    .replace(/\{([A-Za-z]+)\}/g, ":$1");
  return { method, specPath, livePath };
}

function permissionsFor(specs, gateFor = () => "tenant.resource.read") {
  return Object.freeze(Object.fromEntries(specs.map((spec) => {
    const { method, livePath } = translate(spec);
    return [`${method} ${livePath}`, gateFor(method, livePath)];
  })));
}

export const CHECKOUT_ROUTE_PERMISSIONS =
  permissionsFor(CHECKOUT_ROUTES);
export const ORDER_ROUTE_PERMISSIONS =
  permissionsFor(ORDER_ROUTES);
export const REFUND_FLOW_ROUTE_PERMISSIONS =
  permissionsFor(REFUND_FLOW_ROUTES);
export const CREATOR_PROFILE_ROUTE_PERMISSIONS =
  permissionsFor(CREATOR_PROFILE_ROUTES);
export const PUBLISHING_ROUTE_PERMISSIONS =
  permissionsFor(PUBLISHING_ROUTES);

function buildWiring({ deps, createService, createRoutes, specs,
  permissions, portsBound, defaultRole = "buyer",
  beforeHandle = null }) {
  const service = deps.service ?? createService(deps);
  const handle = createRoutes(service);
  const delegate = async (ctx, method, specPath) => {
    const path = specPath.replace(/\{([A-Za-z]+)\}/g,
      (_m, name) => encodeURIComponent(ctx.params?.[name] ?? ""));
    const { role: _r, tenantId: _t, ownerId: _o, accountId: _a,
      ...query } = ctx.query ?? {};
    const cleanQuery = { ...query,
      locale: ctx.query?.locale === "en" ? "en" : "bn" };
    if (!ctx?.accountId)
      throw new HttpError(401, "UNAUTHENTICATED",
        "authentication required", "প্রথমে লগইন করতে হবে");
    const actor = typeof deps.resolveActor === "function"
      ? await deps.resolveActor(ctx)
      : { accountId: ctx.accountId, id: ctx.accountId,
          userId: ctx.accountId, tenantId: ctx.tenantId ?? null,
          role: defaultRole, classIds: [], isOps: false };
    if (!actor?.tenantId)
      throw new HttpError(403, "TENANT_REQUIRED",
        "bind a tenant context before using this section",
        "এই অংশ ব্যবহারের আগে প্রতিষ্ঠানের প্রসঙ্গ বেছে নিন",
        { reason: "tenant_required" });
    const body = { ...(ctx.body ?? {}) };
    delete body.role;
    delete body.tenantId;
    if (beforeHandle) beforeHandle(service, actor);
    const res = await handle({ method, path, actor,
      tenantId: actor.tenantId ?? null, body,
      query: cleanQuery,
      headers: { "x-device-token": ctx.headers?.["x-device-token"] } });
    // A >=400 answer carrying data is a recorded outcome, not
    // a failure (refund blocked-execution 503 carries the
    // honest record): return it intact.
    if (res.status >= 400 && res.body?.error && !res.body?.data) {
      const err = res.body?.error;
      if (err && typeof err === "object") {
        // Refund-flow errors carry messageBn/messageEn; give
        // migrationHttpError the {bn,en} shape every other
        // module uses so neither language is lost.
        if (err.message === undefined &&
            (err.messageBn !== undefined ||
             err.messageEn !== undefined))
          err.message = { bn: err.messageBn, en: err.messageEn };
        if (err.detail !== undefined && err.details === undefined)
          err.details = err.detail;
      }
      throw migrationHttpError(res);
    }
    const headers = res.headers
      ? { ...res.headers,
          ...(res.headers.location
            ? { location: String(res.headers.location)
                .replace(/^\/api\//, "/api/v1/") } : {}) }
      : undefined;
    if (res.body && typeof res.body === "object" &&
        !("html" in res.body))
      return { status: res.status, headers,
        body: { ...res.body, portsBound } };
    return { status: res.status, headers, body: res.body };
  };
  const routes = specs.map((spec) => {
    const { method, specPath, livePath } = translate(spec);
    return { method, path: livePath,
      permission: permissions[`${method} ${livePath}`],
      handler: (ctx) => delegate(ctx, method, specPath) };
  });
  return { routes, service, portsBound };
}

const bound = (deps, key) =>
  Boolean(deps[key] ?? deps.service?.[key]);

export function createCheckoutWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return new CheckoutService(opts);
    },
    createRoutes: createCheckoutRoutes,
    specs: CHECKOUT_ROUTES,
    permissions: CHECKOUT_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      catalog: bound(deps, "catalog"),
      payment: bound(deps, "payment"),
      entitlements: bound(deps, "entitlements"),
      audit: typeof (deps.auditSink ?? deps.service?.auditSink)
        === "function",
    }) });
}

export function createOrderWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return new OrderService(opts);
    },
    createRoutes: createOrderRoutes,
    specs: ORDER_ROUTES,
    permissions: ORDER_ROUTE_PERMISSIONS,
    portsBound: Object.freeze({
      // Order creation is host-checkout-internal; no user role
      // maps to the module's checkout/system creator roles.
      userOrderCreation: false,
      paymentVerifier: bound(deps, "paymentVerifier"),
      entitlement: bound(deps, "entitlementPort") ||
        bound(deps, "entitlements"),
      refundProcessor: bound(deps, "refundProcessor"),
      receiptExporter: bound(deps, "receiptExporter"),
      audit: typeof (deps.auditSink ?? deps.service?.auditSink)
        === "function",
    }) });
}

export function createRefundFlowWiring(deps = {}) {
  // Host-injected service/can keeps its own grant check;
  // otherwise can() is bound per request to the actor's real
  // tenant grants (actor.refundGrants from wiring.js).
  const hostCan = typeof deps.can === "function" ||
    Boolean(deps.service);
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return new RefundFlowService(opts);
    },
    createRoutes: createRefundFlowRoutes,
    specs: REFUND_FLOW_ROUTES,
    permissions: REFUND_FLOW_ROUTE_PERMISSIONS,
    beforeHandle: hostCan ? null : (service, actor) => {
      const grants = new Set(actor.refundGrants ?? []);
      service.can = (accountId, code) =>
        accountId === actor.accountId && grants.has(code);
    },
    portsBound: Object.freeze({
      reviewerGrant: true,
      orderPort: bound(deps, "orderPort"),
      providerPort: bound(deps, "providerPort"),
      ledgerPort: bound(deps, "ledgerPort"),
      entitlementPort: bound(deps, "entitlementPort"),
      internalAudit: true,
      auditChain: false,
    }) });
}

export function createCreatorProfileWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return new CreatorProfileService(opts);
    },
    createRoutes: createCreatorProfileRoutes,
    specs: CREATOR_PROFILE_ROUTES,
    permissions: CREATOR_PROFILE_ROUTE_PERMISSIONS,
    defaultRole: "creator",
    portsBound: Object.freeze({
      audit: typeof (deps.auditSink ?? deps.service?.auditSink)
        === "function",
      works: bound(deps, "works"),
      reviews: bound(deps, "reviews"),
      sales: bound(deps, "sales"),
      verification: bound(deps, "verification"),
    }) });
}

export function createPublishingWiring(deps = {}) {
  return buildWiring({ deps,
    createService: (d) => {
      const { service: _s, resolveActor: _r, ...opts } = d;
      return new PublishingService(opts);
    },
    createRoutes: createPublishingRoutes,
    specs: PUBLISHING_ROUTES,
    permissions: PUBLISHING_ROUTE_PERMISSIONS,
    defaultRole: "creator",
    portsBound: Object.freeze({
      audit: typeof (deps.auditSink ?? deps.service?.auditSink)
        === "function",
      entitlements: bound(deps, "entitlements"),
      fileDelivery: bound(deps, "fileDelivery"),
    }) });
}

/**
 * Wave 12 Dev3 — shop + freelance + creator + portfolio + jobs +
 * booking HTTP wiring.
 *
 * Permission model (only codes that exist in the RBAC catalog today,
 * proven at boot below so a typo fails startup instead of denying
 * everyone as unknown_permission): these are platform-wide
 * marketplaces, not tenant data, so no tenant context is required.
 * Public catalog reads are published-only and redacted in each
 * module's routes.js; personal/owner/party flows are
 * "authenticated" with service-level ownership checks; ops powers
 * are dotted platform gates — moderation
 * (platform.content.moderate, held by platform_ops) is deliberately
 * separate from money execution (platform.billing.refund /
 * platform.wallet.operate / platform.payment.operate, super-admin
 * only in today's catalog), so a moderator can take content down
 * but can never move money, and a tenant owner can do neither.
 * The routes re-derive isOps/isAdmin per request from
 * can(accountId, code) below — RBAC effective platform grants only,
 * never a body/query/header claim.
 *
 * Honest money defaults: no shop payment verifier, no freelance
 * escrow verifier, no creator entitlement lookup, no portfolio
 * institution resolver, no booking paymentVerifier/refundProcessor.
 * Paid shop orders, milestone funding, paid creator bodies,
 * institution-confirmed provenance and paid bookings therefore stay
 * honestly shut (503 / locked / pending) until the host injects:
 *  - shopDeps.verifyPayment({ accountId, order, paymentRef,
 *      amountMinor, currency }) -> true
 *  - freelanceDeps.verifyEscrow({ accountId, milestone, escrowRef,
 *      amountMinor }) -> true
 *  - creatorDeps.entitlementFor(accountId, contentId) ->
 *      { entitlementRef } | { membershipRef } | null
 *  - portfolioDeps.institutionFor(ctx) -> institutionId | null
 *  - bookingDeps.paymentVerifier / bookingDeps.refundProcessor
 *      (service constructor ports, exact-echo contracts)
 * Creator earnings/payouts and shop/freelance dispute money move
 * only through the dotted ops routes above, recording
 * parent-verified references; nothing here collects or pays money.
 *
 * Persistence honesty: defaults are the modules' in-memory stores,
 * so createWiredApp({ persistent: true }) also requires injected
 * shop/freelance/creator/portfolio/jobs/booking services.
 */
import { randomUUID } from "node:crypto";
import { PERMISSION_BY_CODE } from "../modules/rbac/catalog.js";
import { ShopService, createShopRoutes } from "../modules/shop/index.js";
import {
  FreelanceService, createFreelanceRoutes,
} from "../modules/freelance/index.js";
import { CreatorService, createCreatorRoutes } from "../modules/creator/index.js";
import {
  PortfolioService, createPortfolioRoutes,
} from "../modules/portfolio/index.js";
import { JobsService, createJobsRoutes } from "../modules/jobs/index.js";
import { BookingService, createBookingRoutes } from "../modules/booking/index.js";

/** Dotted gates per marketplace module, derived from the route tables. */
export const MARKETPLACE_ROUTE_PERMISSIONS = Object.freeze(Object.fromEntries(
  [
    ...createShopRoutes({}),
    ...createFreelanceRoutes({}),
    ...createCreatorRoutes({}),
    ...createPortfolioRoutes({}),
    ...createJobsRoutes({}),
    ...createBookingRoutes({}),
  ].map((r) => [`${r.method} ${r.path}`, r.permission]),
));

for (const [key, permission] of Object.entries(MARKETPLACE_ROUTE_PERMISSIONS)) {
  if (permission.includes(".") && !PERMISSION_BY_CODE.has(permission)) {
    throw new Error(
      `marketplace-wiring: ${key} gate ${permission} is not in the RBAC catalog`,
    );
  }
}

/**
 * Construct (or accept injected) marketplace services and register
 * their routes on the wired app. Returns the services.
 */
export function registerMarketplaceModules(app, {
  rbac, now = null,
  shopDeps = {}, freelanceDeps = {}, creatorDeps = {},
  portfolioDeps = {}, jobsDeps = {}, bookingDeps = {},
} = {}) {
  const nowOpt = now ? { now: () => now().toISOString() } : {};
  // Platform-scope grants only: a tenant role can never mint ops
  // power here, and vice versa (RBAC scope separation).
  const can = (accountId, code) =>
    Boolean(accountId) && rbac.can(accountId, code, { tenantId: null });

  const { service: shopService, verifyPayment, ...shopOpts } = shopDeps;
  const shop = shopService ?? new ShopService({ ...nowOpt, ...shopOpts });
  const { service: freelanceService, verifyEscrow, ...freelanceOpts } = freelanceDeps;
  const freelance = freelanceService
    ?? new FreelanceService({ ...nowOpt, ...freelanceOpts });
  const { service: creatorService, entitlementFor, ...creatorOpts } = creatorDeps;
  const creator = creatorService ?? new CreatorService({
    // The module default idGen is a predictable sequence; the host
    // wiring uses UUIDs so profile/content ids are not enumerable.
    idGen: (prefix) => `${prefix}_${randomUUID()}`,
    ...nowOpt, ...creatorOpts,
  });
  const { service: portfolioService, institutionFor, ...portfolioOpts } = portfolioDeps;
  const portfolio = portfolioService
    ?? new PortfolioService({ ...nowOpt, ...portfolioOpts });
  const { service: jobsService, ...jobsOpts } = jobsDeps;
  const jobs = jobsService ?? new JobsService({ ...nowOpt, ...jobsOpts });
  const { service: bookingService, ...bookingOpts } = bookingDeps;
  const booking = bookingService ?? new BookingService({
    paymentVerifier: null, refundProcessor: null,
    ...nowOpt, ...bookingOpts,
  });

  app.registry.registerModule({
    name: "shop",
    routes: createShopRoutes(shop, { can, verifyPayment: verifyPayment ?? null }),
  });
  app.registry.registerModule({
    name: "freelance",
    routes: createFreelanceRoutes(freelance, { can, verifyEscrow: verifyEscrow ?? null }),
  });
  app.registry.registerModule({
    name: "creator",
    routes: createCreatorRoutes(creator, { can, entitlementFor: entitlementFor ?? null }),
  });
  app.registry.registerModule({
    name: "portfolio",
    routes: createPortfolioRoutes(portfolio, { can, institutionFor: institutionFor ?? null }),
  });
  app.registry.registerModule({
    name: "jobs",
    routes: createJobsRoutes(jobs, { can }),
  });
  app.registry.registerModule({
    name: "booking",
    routes: createBookingRoutes(booking, { can }),
  });
  return { shop, freelance, creator, portfolio, jobs, booking };
}

// Bundle (steps 476-480) — public surface.
// Routes factory is exported unwired; the Coordinator binds it, the
// catalog/consent/payment/entitlement/refund/notify ports, and can()
// from RBAC.
export { BundleService, COMPONENT_KINDS, BUNDLE_STATUSES, INTENT_STATUSES,
  ENTITLEMENT_STATUSES, COUPON_ORDER_POLICY, allocate,
  rejectPhysical, rejectPriceClaims } from "./service.js";
export { BundleError } from "./errors.js";
export { createBundleRoutes, BUNDLE_ROUTES } from "./routes.js";
export { screenForBundle, screenForLibrary, screenForBuilder } from "./screen.js";

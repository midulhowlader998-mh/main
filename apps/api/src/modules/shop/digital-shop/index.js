// Digital shop storefront (steps 381-385) — public surface.
// Routes factory is exported unwired; the Coordinator binds it, the
// payment/entitlement ports, and can() from RBAC.
export { DigitalShopService, LISTING_KINDS, DELIVERY_TYPES, STORE_STATUSES,
  LISTING_STATUSES, SELLER_VERIFICATIONS, rejectPhysical } from "./service.js";
export { DigitalShopError } from "./errors.js";
export { createDigitalShopRoutes, DIGITAL_SHOP_ROUTES } from "./routes.js";
export { screenForStorefront, screenForSettings } from "./screen.js";

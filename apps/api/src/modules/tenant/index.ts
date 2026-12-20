export { TenantError, type TenantErrorCode } from "./errors.js";
export { TenantService } from "./service.js";
export type { CreateTenantInput, TenantView } from "./service.js";
export { InMemoryTenantRepository } from "./memory-repository.js";
export { tenantRoutes } from "./routes.js";
export type { TenantRoute, TenantRouteContext, TenantRouteResult } from "./routes.js";
export { RESERVED_SLUGS, SYSTEM_SUBDOMAINS, isReservedSlug, normalizeSlug, parseHostLabel } from "./slug.js";
export {
  DEFAULT_TENANT_CONFIG,
  ROLE_PERMISSIONS,
  ROLE_RANK,
  TENANT_KINDS,
  TENANT_TRANSITIONS,
} from "./types.js";
export type {
  HostResolution,
  Membership,
  Tenant,
  TenantConfig,
  TenantContext,
  TenantDeps,
  TenantKind,
  TenantPermission,
  TenantRepository,
  TenantRole,
  TenantSettings,
  TenantStatus,
} from "./types.js";

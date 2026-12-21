export { TenantError, type TenantErrorCode } from "./errors.ts";
export { TenantService } from "./service.ts";
export type {
  CreateTenantInput, MyTenantInviteView, PlatformTenantList,
  PlatformTenantView, TenantInviteView, TenantView,
} from "./service.ts";
export { InMemoryTenantRepository } from "./memory-repository.ts";
export {
  PostgresTenantRepository,
  createPostgresTenantRepository,
  type PostgresDbPort,
} from "./postgres-repository.ts";
export { tenantRoutes } from "./routes.ts";
export type { TenantRoute, TenantRouteContext, TenantRouteResult } from "./routes.ts";
export { RESERVED_SLUGS, SYSTEM_SUBDOMAINS, isReservedSlug, normalizeSlug, parseHostLabel } from "./slug.ts";
export {
  DEFAULT_TENANT_CONFIG,
  PLATFORM_TENANT_READ,
  PLATFORM_TENANT_REVIEW,
  PLATFORM_TENANT_SUSPEND,
  ROLE_PERMISSIONS,
  ROLE_RANK,
  TENANT_KINDS,
  TENANT_STATUSES,
  TENANT_TRANSITIONS,
} from "./types.ts";
export type {
  HostResolution,
  Membership,
  PlatformActor,
  PlatformTenantListFilter,
  PlatformTenantRow,
  Tenant,
  TenantInvite,
  TenantInviteCreatedEvent,
  TenantInviteSource,
  TenantInviteStatus,
  TenantPlanLimits,
  TenantConfig,
  TenantContext,
  TenantDeps,
  TenantKind,
  TenantPermission,
  TenantRepository,
  TenantRole,
  TenantSettings,
  TenantStatus,
} from "./types.ts";
export { KillSwitch, KILL_SWITCH_FLAGS, type KillSwitchFlag, type KillSwitchRecord } from "./kill-switch.ts";

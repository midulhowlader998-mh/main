export { IdentityError, type IdentityErrorCode } from "./errors.ts";
export { IdentityService } from "./service.ts";
export type {
  LoginResult,
  RegisterInput,
  RegisterResult,
  SessionView,
} from "./service.ts";
export { InMemoryIdentityRepository } from "./memory-repository.ts";
export { identityRoutes } from "./routes.ts";
export type { IdentityRoute, RouteContext, RouteResult } from "./routes.ts";
export { RESERVED_HANDLES, foldConfusables, isReservedName } from "./validation.ts";
export { DEFAULT_IDENTITY_CONFIG } from "./types.ts";
export type {
  Account,
  ClosureBlockerPort,
  ContactChannel,
  DeliveryState,
  IdentityConfig,
  IdentityDeps,
  IdentityMailer,
  IdentityRepository,
  PrivateProfile,
  Profile,
  PublicProfile,
  Session,
  VerificationLevel,
} from "./types.ts";

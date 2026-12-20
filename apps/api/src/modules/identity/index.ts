export { IdentityError, type IdentityErrorCode } from "./errors.js";
export { IdentityService } from "./service.js";
export type {
  LoginResult,
  RegisterInput,
  RegisterResult,
  SessionView,
} from "./service.js";
export { InMemoryIdentityRepository } from "./memory-repository.js";
export { identityRoutes } from "./routes.js";
export type { IdentityRoute, RouteContext, RouteResult } from "./routes.js";
export { RESERVED_HANDLES, foldConfusables, isReservedName } from "./validation.js";
export { DEFAULT_IDENTITY_CONFIG } from "./types.js";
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
} from "./types.js";

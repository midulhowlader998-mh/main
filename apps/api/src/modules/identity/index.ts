export { IdentityError, type IdentityErrorCode } from "./errors.ts";
export { IdentityService } from "./service.ts";
export type {
  LoginOptions,
  LoginOutcome,
  LoginResult,
  MfaChallengeResult,
  RegisterInput,
  RegisterResult,
  TermsConsentSummary,
  ResendVerificationResult,
  SessionView,
  VerifyEmailResult,
} from "./service.ts";
export {
  InMemoryIdentityMailQueue,
  InMemoryIdentityRepository,
} from "./memory-repository.ts";
export {
  PostgresIdentityRepository,
  createPostgresIdentityRepository,
  type PostgresDbPort,
} from "./postgres-repository.ts";
export { identityRoutes } from "./routes.ts";
export {
  KillSwitch, KILL_SWITCH_FLAGS,
  type KillSwitchFlag, type KillSwitchRecord,
} from "./kill-switch.ts";
export type { IdentityRoute, RouteContext, RouteResult } from "./routes.ts";
export { RESERVED_HANDLES, foldConfusables, isReservedName } from "./validation.ts";
export { DEFAULT_IDENTITY_CONFIG } from "./types.ts";
export type {
  Account,
  AccountStatus,
  BackupCode,
  ClosureBlockerPort,
  ContactChannel,
  ContactKind,
  ContactView,
  DeliveryState,
  EmailVerification,
  IdentityConfig,
  IdentityDeps,
  IdentityMailer,
  IdentityMailJob,
  IdentityMailJobKind,
  IdentityMailQueue,
  IdentityRepository,
  LoginEvent,
  LoginEventOutcome,
  LoginFailureOutcome,
  LoginFailurePolicy,
  MfaChallenge,
  MfaCredential,
  PrivateProfile,
  Profile,
  PublicProfile,
  RecoveryToken,
  RegistrationBundle,
  Session,
  SessionEvent,
  SessionRevokeReason,
  TermsAcceptanceRecord,
  TermsConsentKind,
  TermsRegistryPort,
  TermsVersionRecord,
  TokenDeliveryState,
  VerificationLevel,
  VerificationRequest,
} from "./types.ts";

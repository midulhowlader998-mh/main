/**
 * Passkey (WebAuthn) core for steps 0016-0020. Coordinator wiring
 * (routes, session issuance, web screens, audit storage) follows
 * docs/architecture/steps-0016-0020-passkey-design.md section 7;
 * this module deliberately registers no routes itself.
 */
export { PasskeyService } from "./service.ts";
export type {
  AuthenticationOptions,
  PasskeyAuthenticationResult,
  RegistrationOptions,
} from "./service.ts";
export { InMemoryPasskeyRepository } from "./memory-repository.ts";
export { PostgresPasskeyRepository } from "./postgres-repository.ts";
export {
  DEFAULT_PASSKEY_LIMITS,
  MAX_STORED_CHALLENGES,
  parsePasskeyConfig,
  validatePasskeyConfig,
} from "./types.ts";
export type {
  PasskeyAccountInfo,
  PasskeyChallengePurpose,
  PasskeyCoseAlg,
  PasskeyConfig,
  PasskeyCredential,
  PasskeyDeps,
  PasskeyEvent,
  PasskeyEventOutcome,
  PasskeyRepository,
  PasskeyView,
  RevokeCredentialResult,
  WebAuthnChallenge,
} from "./types.ts";

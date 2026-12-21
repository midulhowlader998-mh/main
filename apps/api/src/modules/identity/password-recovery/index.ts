export { RecoveryGuard, guardKey } from "./guard.ts";
export { PasswordRecoveryService, isCanonicalRecoveryToken } from "./service.ts";
export {
  DEFAULT_PASSWORD_RECOVERY_CONFIG,
  validatePasswordRecoveryConfig,
  type CompleteRecoveryResetInput,
  type CompleteRecoveryResetResult,
  type PasswordRecoveryConfig,
  type PasswordRecoveryDeps,
  type PasswordRecoveryStore,
  type RecoveryAccountView,
  type RecoveryAuditEvent,
  type RecoveryAuditOutcome,
  type RecoveryConsumeResult,
  type RecoveryMailProvider,
  type RecoveryRequestResult,
  type RecoveryTokenView,
} from "./types.ts";

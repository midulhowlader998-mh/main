/**
 * Payout module public interface (steps 126-130). Other modules
 * import from here only; the host wires the ledger/destination ports
 * and registers a licensed provider (none connected today, so
 * dispatch is honestly blocked and nothing is marked paid).
 */
export { PayoutError, payoutErrorBody } from "./errors.ts";
export type { PayoutErrorCode } from "./errors.ts";
export { PAYOUT_PERMISSIONS, PayoutService } from "./service.ts";
export { payoutRoutes, createPayoutRouter } from "./routes.ts";
export type { PayoutHttpRequest, PayoutHttpResponse, PayoutRoute } from "./routes.ts";
export {
  PAYOUT_LABELS,
  PAYOUT_STATUS_LABELS,
  PAYOUT_BLOCKED_LABELS,
  PAYOUT_BATCH_LABELS,
  formatPayoutMinor,
  payoutScreen,
} from "./presentation.ts";
export type {
  EarningsAccountView,
  EarningsEntryView,
  PayoutActor,
  PayoutApprovalView,
  PayoutAuditEvent,
  PayoutBalanceView,
  PayoutBatchStatus,
  PayoutBatchView,
  PayoutBlockedReason,
  PayoutDestinationPort,
  PayoutDestinationView,
  PayoutLedgerPort,
  PayoutPresentation,
  PayoutProviderAdapter,
  PayoutRequestView,
  PayoutServiceConfig,
  PayoutStatus,
  ProviderPayoutResult,
} from "./types.ts";

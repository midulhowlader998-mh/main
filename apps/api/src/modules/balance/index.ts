/**
 * Balance module public interface (steps 96-100). Other modules
 * import from here only; the ledger side implements LedgerBalancePort
 * or the host wires createWalletLedgerBalancePort over WalletService.
 */
export { BalanceError, balanceErrorBody } from "./errors.ts";
export type { BalanceErrorCode } from "./errors.ts";
export { BALANCE_PERMISSIONS, BalanceService, InMemoryBalanceSnapshotStore } from "./service.ts";
export { createWalletLedgerBalancePort } from "./ledger-adapter.ts";
export type { WalletLedgerReadApi } from "./ledger-adapter.ts";
export { balanceRoutes, createBalanceRouter } from "./routes.ts";
export type { BalanceHttpRequest, BalanceHttpResponse, BalanceRoute } from "./routes.ts";
export { BALANCE_LABELS, STATUS_LABELS, formatMinor, formatPoints } from "./presentation.ts";
export type {
  BalanceActor,
  BalanceAlert,
  BalanceAlertKind,
  BalanceAmounts,
  BalanceBucket,
  BalancePresentation,
  BalanceServiceConfig,
  BalanceSnapshotStore,
  BalanceVerification,
  BalanceView,
  LedgerBalancePort,
  LedgerEntryView,
  LocalizedAmount,
  StoredBalanceSnapshot,
  WalletLedgerView,
  WalletStatusView,
} from "./types.ts";

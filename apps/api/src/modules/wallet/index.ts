/**
 * Wallet module public interface. Other modules import from here only;
 * they must not reach into wallet tables or internals (architecture 02).
 */
export { WalletError, walletErrorBody } from "./errors.ts";
export type { WalletErrorCode } from "./errors.ts";
export { WalletService, WALLET_PERMISSIONS } from "./service.ts";
export { LEDGER_KIND_LABELS } from "./ledger.ts";
export type { LedgerHistoryRow } from "./ledger.ts";
export { createWalletRouter, walletLedgerRoutes, walletRoutes } from "./routes.ts";
export type { WalletHttpRequest, WalletHttpResponse, WalletRoute } from "./routes.ts";
export { InMemoryWalletStore } from "./store.ts";
export { PostgresWalletStore, createPostgresWalletStore, walletScopeKey } from "./postgres-store.ts";
export type { WalletStore } from "./store.ts";
export type {
  ActorContext,
  EscrowHold,
  EscrowStatus,
  KycTier,
  LedgerEntry,
  LedgerTransaction,
  LicensedProviderPort,
  Payout,
  PayoutDestination,
  PayoutDestinationStatus,
  PayoutStatus,
  Topup,
  TopupStatus,
  WalletAccount,
  WalletBalance,
  WalletLimits,
  WalletServiceConfig,
  WalletStatus,
} from "./types.ts";

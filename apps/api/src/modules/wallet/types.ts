/**
 * Wallet domain types and ports.
 *
 * Ownership (architecture 02): this module owns wallet_accounts,
 * wallet_ledger_*, topups, transfers, escrow_holds, payouts,
 * points_ledger and wallet_limits. Other modules talk to it only through
 * the service interface exported from index.ts — never its tables.
 *
 * Honest state (developer docs vol.01 ch.5): the platform is not a bank.
 * Money is held/moved by a licensed provider behind LicensedProviderPort.
 * With no provider connected, wallets stay `pending_provider` and every
 * money movement fails honestly instead of faking success.
 */
import type { CurrencyCode } from "./money.ts";

/**
 * Authenticated request context, bound by the shared identity layer.
 * Every field is host-asserted from the session/identity store — the
 * server layer must NEVER copy any of these from a request body.
 */
export interface ActorContext {
  accountId: string;
  tenantId: string;
  /** Permission strings, e.g. "wallet:read", "wallet:ops". Declared per route. */
  permissions: readonly string[];
  requestId: string;
  /**
   * When the host last completed step-up verification (MFA/passkey/OTP)
   * for this session, ISO 8601. Null/absent = not step-up verified.
   * Payouts require this to be fresh (see WalletServiceConfig).
   */
  stepUpVerifiedAt?: string | null;
  /**
   * Payout destination references whose ownership the host/provider has
   * verified for THIS account. A payout destinationRef must be one of
   * these exact refs; a client claiming "verified" in a body is ignored.
   */
  verifiedPayoutDestinationRefs?: readonly string[];
}

export type WalletStatus = "pending_provider" | "active" | "frozen" | "closed";

/** Verification tier mirrored from the provider/identity layer (0 = unverified). */
export type KycTier = 0 | 1 | 2 | 3;

export interface WalletLimits {
  /** Max single outgoing transfer/payout, minor units. */
  perTransactionMinor: number;
  /** Max total outgoing per UTC day, minor units. */
  dailyOutgoingMinor: number;
  /** Minimum KYC tier required to send money out. */
  minKycTierToSend: KycTier;
}

export interface WalletAccount {
  id: string;
  tenantId: string;
  ownerAccountId: string;
  currency: CurrencyCode;
  status: WalletStatus;
  kycTier: KycTier;
  /** Provider-side account reference; null until a licensed provider opens it. */
  providerRef: string | null;
  limits: WalletLimits;
  freezeReason: string | null;
  /** Where a frozen owner can appeal; shown with WALLET_FROZEN. */
  appealPath: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * One leg of a double-entry transaction. Balance of an account is
 * sum(credit) - sum(debit) over its entries; balances are never stored
 * as a mutable number (ADR-003).
 */
export interface LedgerEntry {
  id: string;
  transactionId: string;
  tenantId: string;
  /** Ledger account, e.g. "wallet:<id>:available", "system:external:BDT". */
  account: string;
  direction: "debit" | "credit";
  amountMinor: number;
  currency: CurrencyCode;
  createdAt: string;
}

export type LedgerTransactionKind =
  | "topup"
  | "transfer"
  | "escrow_hold"
  | "escrow_release"
  | "escrow_refund"
  | "payout_hold"
  | "payout_settle"
  | "payout_release"
  | "points_earn"
  | "points_spend"
  | "reversal";

export interface LedgerTransaction {
  id: string;
  tenantId: string;
  kind: LedgerTransactionKind;
  idempotencyKey: string;
  /** Hash of the canonical request payload; detects key reuse with a different body. */
  payloadHash: string;
  entries: LedgerEntry[];
  /** External/provider reference that proves the movement, when applicable. */
  externalRef: string | null;
  /**
   * Why this transaction exists: a reason code for system movements
   * (e.g. "topup.confirmed") or the recorded free-text reason (points,
   * reversals). Shown in the owner's history; never a secret.
   */
  reason: string | null;
  /**
   * Correction link (steps 91-95): set only on kind "reversal", naming
   * the transaction this one exactly inverts. The original is never
   * edited or deleted; at most one reversal may name it.
   */
  reversesTransactionId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface WalletBalance {
  walletId: string;
  currency: CurrencyCode;
  /** Spendable now. */
  availableMinor: number;
  /** Held for escrow/payout; not spendable, shown separately. */
  heldMinor: number;
  /** Points are not money and never merge into the amounts above. */
  points: number;
}

export type TopupStatus = "pending_confirmation" | "confirmed" | "failed" | "expired";

export interface Topup {
  id: string;
  tenantId: string;
  walletId: string;
  amountMinor: number;
  currency: CurrencyCode;
  status: TopupStatus;
  /** Provider confirmation reference; balance moves only when this is set and matches. */
  providerConfirmationRef: string | null;
  ledgerTransactionId: string | null;
  createdAt: string;
  updatedAt: string;
}

export type EscrowStatus = "held" | "released" | "refunded" | "disputed";

export interface EscrowHold {
  id: string;
  tenantId: string;
  buyerWalletId: string;
  sellerWalletId: string;
  amountMinor: number;
  currency: CurrencyCode;
  status: EscrowStatus;
  /** Order/reference from the calling module; opaque here. */
  reference: string;
  createdAt: string;
  updatedAt: string;
}

export type PayoutStatus =
  | "requested"
  | "settled"
  | "failed"
  | "rejected";

export type PayoutDestinationStatus =
  | "pending_verification" | "verified" | "rejected" | "disabled";

/**
 * A payout destination the owner registered for verification (SEC-03).
 * destinationRef is a masked/tokenised descriptor only — never a raw
 * account number. It becomes usable for payouts ONLY after platform
 * ops verify ownership out of band (provider name-match / micro-
 * deposit evidence named by verificationRef); the owner can never
 * verify their own, and a body flag claiming verification is ignored.
 */
export interface PayoutDestination {
  id: string;
  tenantId: string;
  ownerAccountId: string;
  destinationRef: string;
  label: string | null;
  last4: string | null;
  status: PayoutDestinationStatus;
  verificationRef: string | null;
  rejectionReason: string | null;
  verifiedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Payout {
  id: string;
  tenantId: string;
  walletId: string;
  amountMinor: number;
  currency: CurrencyCode;
  status: PayoutStatus;
  /** Masked destination descriptor only — never raw account numbers in logs. */
  destinationRef: string;
  providerRef: string | null;
  failureReason: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * Port to the licensed money provider. Implemented by an adapter in the
 * payments/provider layer once a real provider + merchant arrangement
 * exists. This module never invents a provider endpoint or a success.
 */
export interface LicensedProviderPort {
  readonly providerId: string;
  openAccount(input: {
    tenantId: string;
    ownerAccountId: string;
    currency: CurrencyCode;
  }): Promise<{ providerRef: string; kycTier: KycTier }>;
  /** Server-to-server confirmation that a top-up was really received. */
  confirmTopup(input: {
    providerRef: string;
    amountMinor: number;
    currency: CurrencyCode;
    confirmationRef: string;
  }): Promise<{ confirmed: boolean; amountMinor: number; currency: CurrencyCode }>;
  payout(input: {
    providerRef: string;
    amountMinor: number;
    currency: CurrencyCode;
    destinationRef: string;
    idempotencyKey: string;
  }): Promise<{ providerPayoutRef: string }>;
}

export interface WalletServiceConfig {
  /** Null = no licensed provider connected yet: wallets cannot activate. */
  provider: LicensedProviderPort | null;
  /** Kill-switch (architecture 02 rule 5). Default true. */
  enabled?: boolean;
  defaultLimits?: WalletLimits;
  /** Max age of actor.stepUpVerifiedAt for a payout. Default 5 minutes. */
  stepUpMaxAgeMinutes?: number;
  /** Injectable clock/id for deterministic tests. */
  now?: () => Date;
  newId?: (prefix: string) => string;
}

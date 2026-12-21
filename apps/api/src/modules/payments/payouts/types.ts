/**
 * Payout domain types and the ports to neighbouring modules
 * (steps 126-130).
 *
 * Ownership: this module owns payout requests, approvals, batches and
 * the reservation (hold) against a creator/seller earnings balance.
 * It never reads wallet/balance/earning tables and never holds money:
 * the ledger side supplies entries and posts the settlement entry,
 * the destination side supplies ops-verified recipients, and a
 * licensed provider (host-registered, none connected today) moves
 * the money. Coordinator wiring must pick ONE hold path — this
 * module's reservation OR wallet requestPayout's hold, never both.
 */

export interface PayoutActor {
  accountId: string;
  tenantId: string;
  /** Host-bound from the session; never copied from a request body. */
  permissions: readonly string[];
  requestId: string;
  /**
   * Host-bound fresh step-up proof (password/TOTP re-verification
   * timestamp from the identity layer). A client-sent boolean never
   * satisfies this; absent/stale means STEP_UP_REQUIRED.
   */
  stepUpVerifiedAt?: string | null;
}

export type PayoutStatus =
  | "pending_approval"
  | "pending_second_approval"
  | "approved"
  | "dispatching"
  | "pending_provider_confirmation"
  | "pending_verification"
  | "provider_error"
  | "settlement_pending"
  | "quarantined"
  | "paid"
  | "failed"
  | "rejected"
  | "cancelled";

export type PayoutBlockedReason =
  | "no_licensed_provider"
  | "provider_disabled"
  | "insufficient_after_refund"
  | "destination_changed"
  | "destination_not_verified"
  | null;

/** One earnings-ledger entry as this module needs to see it. */
export interface EarningsEntryView {
  id: string;
  direction: "debit" | "credit";
  /** Positive integer minor units. */
  amountMinor: number;
  currency: string;
  /** e.g. earning, refund, payout_settlement. Informational only. */
  kind?: string;
}

export interface EarningsAccountView {
  accountId: string;
  tenantId: string;
  currency: string;
  status: "pending_provider" | "active" | "frozen" | "closed";
  /** All available-bucket movements, ledger order. The sum is truth. */
  entries: readonly EarningsEntryView[];
}

/**
 * The ledger interface. Implementations MUST enforce tenant + owner
 * access for `actor` and return null indistinguishably for a missing
 * or foreign account. `postSettlement` MUST be idempotent on
 * `idempotencyKey` (debit creator available / credit provider
 * clearing) and return the entry id; it is called only after the
 * provider confirmed the exact amount/currency/destination.
 */
export interface PayoutLedgerPort {
  readEarningsAccount(actor: PayoutActor): Promise<EarningsAccountView | null>;
  postSettlement(input: {
    tenantId: string;
    accountId: string;
    payoutRequestId: string;
    amountMinor: number;
    currency: string;
    providerPayoutId: string;
    idempotencyKey: string;
  }): Promise<{ entryId: string }>;
}

export interface PayoutDestinationView {
  id: string;
  tenantId: string;
  ownerAccountId: string;
  status: "pending_verification" | "verified" | "rejected" | "disabled";
  /** Bumps on every recipient-detail change; snapshot compares this. */
  version: number;
  /** Masked/tokenised descriptor only — never a raw account number. */
  maskedRef: string;
  last4?: string | null;
  verifiedAt?: string | null;
}

/**
 * The destination interface. Implementations MUST enforce tenant +
 * owner-or-admin-in-tenant access and return null indistinguishably
 * otherwise. Only `verified` destinations can receive a payout.
 */
export interface PayoutDestinationPort {
  readDestination(
    actor: PayoutActor,
    destinationId: string,
  ): Promise<PayoutDestinationView | null>;
}

export interface ProviderPayoutResult {
  providerPayoutId: string;
  status: "succeeded" | "pending" | "failed";
  /** Exact echo required before anything is marked paid. */
  amountMinor?: number;
  currency?: string;
  destinationRef?: string;
  failureReason?: string;
}

/**
 * A licensed provider adapter, registered by the host only. Secrets
 * live in the adapter closure / host secret store, never here.
 * `destinationRef` is the masked/tokenised descriptor from the
 * verified destination record. No adapter ships with this module.
 */
export interface PayoutProviderAdapter {
  sendPayout(input: {
    payoutRequestId: string;
    amountMinor: number;
    currency: string;
    destinationRef: string;
    idempotencyKey: string;
  }): Promise<ProviderPayoutResult>;
  fetchPayoutStatus?(input: {
    payoutRequestId: string;
    providerPayoutId: string | null;
    idempotencyKey: string;
  }): Promise<ProviderPayoutResult>;
}

export interface PayoutAuditEvent {
  kind:
    | "requested"
    | "approved"
    | "second_approval_required"
    | "rejected"
    | "cancelled"
    | "dispatch_blocked"
    | "dispatch_started"
    | "paid"
    | "failed"
    | "provider_error"
    | "quarantined"
    | "settlement_pending"
    | "batch_created"
    | "batch_dispatched";
  tenantId: string;
  payoutRequestId: string | null;
  batchId: string | null;
  actorAccountId: string;
  /** Internal audit only; never returned in API errors. */
  amountMinor: number | null;
  currency: string | null;
  at: string;
}

export interface PayoutServiceConfig {
  ledger: PayoutLedgerPort;
  destinations: PayoutDestinationPort;
  /** Kill-switch. Default true. */
  enabled?: boolean;
  /** Business minimum, host policy. Default 1 minor unit (no invented threshold). */
  minAmountMinor?: number;
  /** Request-creation abuse guard. Default 10 per hour per creator. */
  rateLimit?: { max: number; windowMs: number };
  /** Fresh step-up window. Default 5 minutes (wallet precedent). */
  stepUpMaxAgeMinutes?: number;
  /** Audit sink (host binds it to the audit ledger). */
  onAudit?: (event: PayoutAuditEvent) => void | Promise<void>;
  now?: () => Date;
  idFactory?: (prefix: string) => string;
}

export interface PayoutApprovalView {
  adminAccountId: string;
  destinationVersion: number;
  at: string;
}

export interface PayoutRequestView {
  id: string;
  tenantId: string;
  creatorAccountId: string;
  amountMinor: number;
  currency: string;
  status: PayoutStatus;
  blockedReason: PayoutBlockedReason;
  destination: { id: string; version: number; maskedRef: string; last4: string | null };
  destinationChangedSinceRequest: boolean;
  requiredApprovals: number;
  approvals: PayoutApprovalView[];
  batchId: string | null;
  providerPayoutId: string | null;
  settlementEntryId: string | null;
  failureReason: string | null;
  rejectionReason: string | null;
  createdAt: string;
  updatedAt: string;
  presentation: PayoutPresentation;
}

export interface PayoutBalanceView {
  accountId: string;
  currency: string;
  accountStatus: EarningsAccountView["status"];
  /** Ledger sum (credit − debit), recomputed on every read. */
  ledgerBalanceMinor: number;
  /** Sum of active payout reservations against the balance. */
  reservedMinor: number;
  /** Spendable on a new payout: max(0, ledger − reserved). */
  availableMinor: number;
  /** Reservations the ledger no longer covers (refund shortfall). */
  shortfallMinor: number;
  entryCount: number;
  presentation: {
    ledgerBalance: { label: { bn: string; en: string }; formatted: { bn: string; en: string } };
    reserved: { label: { bn: string; en: string }; formatted: { bn: string; en: string } };
    available: { label: { bn: string; en: string }; formatted: { bn: string; en: string } };
    emptyLabel: { bn: string; en: string } | null;
  };
}

export type PayoutBatchStatus =
  | "created"
  | "blocked_no_provider"
  | "partially_paid"
  | "paid"
  | "partially_failed"
  | "failed"
  | "in_progress";

export interface PayoutBatchView {
  id: string;
  tenantId: string;
  currency: string;
  status: PayoutBatchStatus;
  /** Server-computed sum of member amounts; never client-sent. */
  totalMinor: number;
  requestIds: string[];
  counts: Partial<Record<PayoutStatus, number>>;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  presentation: {
    statusLabel: { bn: string; en: string };
    totalFormatted: { bn: string; en: string };
  };
}

export interface PayoutPresentation {
  statusLabel: { bn: string; en: string };
  blockedLabel: { bn: string; en: string } | null;
  amountFormatted: { bn: string; en: string };
  /** Success renders ONLY for paid. */
  tone: "success" | "pending" | "blocked" | "failure" | "neutral";
}

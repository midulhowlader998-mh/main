/**
 * Balance domain types and the ONE interface to the wallet ledger
 * (steps 91-95, owned by the ledger team).
 *
 * Ownership: this module owns balance reads, recomputation,
 * presentation and balance snapshots. It never reads wallet tables
 * and never writes ledger entries. The ledger side implements
 * LedgerBalancePort (or the host uses the structural adapter in
 * ledger-adapter.ts over WalletService's public methods).
 */

export interface BalanceActor {
  accountId: string;
  tenantId: string;
  /** Host-bound from the session; never copied from a request body. */
  permissions: readonly string[];
  requestId: string;
}

export type BalanceBucket = "available" | "held" | "points";

export type WalletStatusView = "pending_provider" | "active" | "frozen" | "closed";

/** One ledger entry as the balance module needs to see it. */
export interface LedgerEntryView {
  id: string;
  transactionId: string;
  bucket: BalanceBucket;
  direction: "debit" | "credit";
  /** Positive integer minor units (points: whole points). */
  amountMinor: number;
  /** Wallet currency for available/held; "PTS" for points. */
  currency: string;
  createdAt: string;
}

export interface BalanceAmounts {
  availableMinor: number;
  heldMinor: number;
  points: number;
}

/**
 * A stored snapshot value. It is a cache for fast display and
 * verification ONLY — the ledger entries are the truth. `asOfEntryCount`
 * is the number of wallet entries the snapshot was computed from; a
 * snapshot whose count matches the current entry count but whose
 * amounts differ is corruption/tampering, not staleness.
 */
export interface StoredBalanceSnapshot extends BalanceAmounts {
  walletId: string;
  currency: string;
  asOfEntryCount: number;
  lastEntryId: string | null;
  computedAt: string;
}

export interface WalletLedgerView {
  walletId: string;
  currency: string;
  status: WalletStatusView;
  /** All entries for this wallet's available/held/points accounts, ledger order. */
  entries: readonly LedgerEntryView[];
  /**
   * The ledger's own derived amounts, when it can supply them. When
   * present they are cross-checked against the independent recompute;
   * disagreement is a mismatch, never a shown value.
   */
  ledgerDerived?: BalanceAmounts | null;
  /** Stored snapshot held by the ledger side, when it keeps one. */
  storedSnapshot?: StoredBalanceSnapshot | null;
}

/**
 * The ledger interface. Implementations MUST enforce tenant + owner
 * (or same-tenant ops) access for `actor` and return null for a
 * wallet that is missing, another tenant's, or another owner's —
 * indistinguishably, so reads cannot probe existence.
 */
export interface LedgerBalancePort {
  readWalletLedger(actor: BalanceActor, walletId: string): Promise<WalletLedgerView | null>;
}

/** Snapshot persistence owned by this module (see migrations/0001). */
export interface BalanceSnapshotStore {
  get(tenantId: string, walletId: string): Promise<StoredBalanceSnapshot | null>;
  put(tenantId: string, snapshot: StoredBalanceSnapshot): Promise<void>;
}

export type BalanceAlertKind = "recompute_mismatch" | "snapshot_mismatch" | "unstable_read";

export interface BalanceAlert {
  kind: BalanceAlertKind;
  tenantId: string;
  walletId: string;
  /** Field names only — never amounts. */
  fields: readonly string[];
  at: string;
}

export interface BalanceServiceConfig {
  ledger: LedgerBalancePort;
  snapshots?: BalanceSnapshotStore | null;
  /** Kill-switch. Default true. */
  enabled?: boolean;
  /** Hard cap on entries recomputed in one read; above it, honest 413. Default 100000. */
  maxEntries?: number;
  /** Alert sink for mismatch/unstable reads (host binds it to the audit ledger). */
  onAlert?: (alert: BalanceAlert) => void | Promise<void>;
  now?: () => Date;
}

export interface BalanceView extends BalanceAmounts {
  walletId: string;
  currency: string;
  status: WalletStatusView;
  /** available + held. Points are never included. */
  totalMinor: number;
  /** Spendable now: exactly availableMinor; held money is excluded. */
  usableMinor: number;
  entryCount: number;
  /** True when the ledger has no entries: zeros are honest, not missing. */
  isEmpty: boolean;
  snapshot: {
    present: boolean;
    /** Snapshot exists but the ledger has moved on since it was taken. */
    stale: boolean;
    asOfEntryCount: number | null;
  };
  presentation: BalancePresentation;
}

export interface LocalizedAmount {
  label: { bn: string; en: string };
  formatted: { bn: string; en: string };
}

export interface BalancePresentation {
  total: LocalizedAmount;
  held: LocalizedAmount;
  usable: LocalizedAmount;
  points: LocalizedAmount;
  statusLabel: { bn: string; en: string };
  emptyLabel: { bn: string; en: string } | null;
}

export interface BalanceVerification {
  walletId: string;
  matched: true;
  entryCount: number;
  bucketEntryCounts: Record<BalanceBucket, number>;
  snapshotPresent: boolean;
  snapshotStale: boolean;
  checkedAt: string;
}

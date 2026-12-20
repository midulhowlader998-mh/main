/**
 * Wallet persistence boundary.
 *
 * The service depends only on this interface. The in-memory implementation
 * below is real, working storage for local development and tests — it is
 * NOT production persistence. Production uses PostgreSQL (architecture 03)
 * with the schema in migrations/0001_wallet.sql: same tables, tenant_id on
 * every row, RLS, append-only ledger, and one DB transaction per money
 * movement (ADR-008). Swapping the store must not change service rules.
 */
import type {
  EscrowHold,
  LedgerEntry,
  LedgerTransaction,
  Payout,
  PayoutDestination,
  Topup,
  WalletAccount,
} from "./types.ts";

export interface WalletStore {
  wallets: Map<string, WalletAccount>;
  transactions: LedgerTransaction[];
  topups: Map<string, Topup>;
  escrows: Map<string, EscrowHold>;
  payouts: Map<string, Payout>;
  payoutDestinations: Map<string, PayoutDestination>;
  /** SEC-17 scope JSON [tenant, principal, op, key] -> transaction id */
  idempotencyIndex: Map<string, string>;
  /** Non-ledger operations (topup/escrow/payout creation): tenant-scoped key -> record. */
  operationIndex: Map<string, { payloadHash: string; recordId: string }>;
}

export class InMemoryWalletStore implements WalletStore {
  wallets = new Map<string, WalletAccount>();
  transactions: LedgerTransaction[] = [];
  topups = new Map<string, Topup>();
  escrows = new Map<string, EscrowHold>();
  payouts = new Map<string, Payout>();
  payoutDestinations = new Map<string, PayoutDestination>();
  idempotencyIndex = new Map<string, string>();
  operationIndex = new Map<string, { payloadHash: string; recordId: string }>();
}

/** All ledger entries flattened, in write order. Statement source of truth. */
export function allEntries(store: WalletStore): LedgerEntry[] {
  const out: LedgerEntry[] = [];
  for (const tx of store.transactions) out.push(...tx.entries);
  return out;
}

/** Derived balance of one ledger account: credits minus debits. */
export function accountBalanceMinor(store: WalletStore, account: string): number {
  let balance = 0;
  for (const tx of store.transactions) {
    for (const e of tx.entries) {
      if (e.account !== account) continue;
      balance += e.direction === "credit" ? e.amountMinor : -e.amountMinor;
    }
  }
  return balance;
}

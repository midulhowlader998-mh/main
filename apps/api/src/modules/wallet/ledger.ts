/**
 * Wallet ledger rules (steps 91-95): the pure, shared checks behind the
 * one write path (`WalletService.postTransaction`) and the PostgreSQL
 * adapter, plus the owner-facing history view.
 *
 * Invariants: integer minor units only, exactly one currency per
 * transaction, debits = credits (exact BigInt sums, no float, no
 * overflow into an unsafe integer), no duplicate leg, entries are
 * immutable once posted (frozen; readers get copies), and a correction
 * is a new reversal transaction that links back to the original —
 * history is never edited or deleted.
 */
import { WalletError } from "./errors.ts";
import type { LedgerEntry, LedgerTransaction, LedgerTransactionKind } from "./types.ts";

export interface LedgerLeg {
  account: string;
  direction: "debit" | "credit";
  amountMinor: number;
  currency: string;
}

const CURRENCY_RE = /^[A-Z]{3}$/;
const WALLET_ACCOUNT_RE = /^wallet:([^:]+):(available|held|points)$/;
const SYSTEM_ACCOUNT_RE = /^system:[a-z0-9_]+(:[A-Z]{3})?$/;

export function parseWalletAccount(
  account: string,
): { walletId: string; bucket: "available" | "held" | "points" } | null {
  const m = WALLET_ACCOUNT_RE.exec(account);
  return m ? { walletId: m[1] as string, bucket: m[2] as "available" | "held" | "points" } : null;
}

/**
 * Validate the legs of one transaction before anything is written.
 * Throws LEDGER_UNBALANCED / INVALID_AMOUNT / INVALID_CURRENCY /
 * CURRENCY_MISMATCH; returns the transaction's single currency.
 */
export function assertBalancedLegs(legs: readonly LedgerLeg[]): string {
  if (!Array.isArray(legs) || legs.length < 2) {
    throw new WalletError("LEDGER_UNBALANCED", { reason: "at_least_two_legs" });
  }
  let currency: string | null = null;
  let debit = 0n;
  let credit = 0n;
  const seen = new Set<string>();
  for (const leg of legs) {
    if (typeof leg.amountMinor !== "number" || !Number.isSafeInteger(leg.amountMinor) || leg.amountMinor <= 0) {
      throw new WalletError("INVALID_AMOUNT", { field: "amountMinor", value: String(leg.amountMinor) });
    }
    if (typeof leg.currency !== "string" || !CURRENCY_RE.test(leg.currency)) {
      throw new WalletError("INVALID_CURRENCY", { currency: String(leg.currency) });
    }
    if (currency === null) currency = leg.currency;
    else if (leg.currency !== currency) {
      throw new WalletError("CURRENCY_MISMATCH", { expected: currency, got: leg.currency });
    }
    if (leg.direction !== "debit" && leg.direction !== "credit") {
      throw new WalletError("LEDGER_UNBALANCED", { reason: "bad_direction" });
    }
    const walletLeg = parseWalletAccount(leg.account);
    if (!walletLeg && !SYSTEM_ACCOUNT_RE.test(leg.account)) {
      throw new WalletError("LEDGER_UNBALANCED", { reason: "bad_account", account: String(leg.account) });
    }
    // Points are not money: the points bucket only ever carries PTS,
    // and money buckets never carry PTS.
    if (walletLeg && (walletLeg.bucket === "points") !== (leg.currency === "PTS")) {
      throw new WalletError("CURRENCY_MISMATCH", { account: leg.account, currency: leg.currency });
    }
    const legKey = `${leg.account}|${leg.direction}`;
    if (seen.has(legKey)) {
      throw new WalletError("LEDGER_UNBALANCED", { reason: "duplicate_leg", account: leg.account });
    }
    seen.add(legKey);
    if (leg.direction === "debit") debit += BigInt(leg.amountMinor);
    else credit += BigInt(leg.amountMinor);
  }
  if (debit !== credit) {
    throw new WalletError("LEDGER_UNBALANCED", {
      currency,
      debitMinor: debit.toString(),
      creditMinor: credit.toString(),
    });
  }
  if (debit > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new WalletError("INVALID_AMOUNT", { field: "amountMinor", reason: "sum_overflow" });
  }
  return currency as string;
}

/** Deep-freeze a posted transaction so no holder of a reference can edit history. */
export function freezeTransaction(tx: LedgerTransaction): LedgerTransaction {
  for (const entry of tx.entries) Object.freeze(entry);
  Object.freeze(tx.entries);
  Object.freeze(tx.metadata);
  return Object.freeze(tx);
}

/** A detached copy for readers; mutating it cannot touch the ledger. */
export function copyTransaction(tx: LedgerTransaction): LedgerTransaction {
  return {
    ...tx,
    entries: tx.entries.map((e) => ({ ...e })),
    metadata: { ...tx.metadata },
  };
}

export const LEDGER_KIND_LABELS: Record<LedgerTransactionKind, { bn: string; en: string }> = {
  topup: { bn: "অর্থ যোগ", en: "Top-up" },
  transfer: { bn: "স্থানান্তর", en: "Transfer" },
  escrow_hold: { bn: "এসক্রো আটক", en: "Escrow hold" },
  escrow_release: { bn: "এসক্রো ছাড়", en: "Escrow release" },
  escrow_refund: { bn: "এসক্রো ফেরত", en: "Escrow refund" },
  payout_hold: { bn: "উত্তোলন আটক", en: "Payout hold" },
  payout_settle: { bn: "উত্তোলন সম্পন্ন", en: "Payout settled" },
  payout_release: { bn: "উত্তোলন আটক ছাড়", en: "Payout hold released" },
  points_earn: { bn: "পয়েন্ট অর্জন", en: "Points earned" },
  points_spend: { bn: "পয়েন্ট খরচ", en: "Points spent" },
  reversal: { bn: "সংশোধনী (উল্টো নথি)", en: "Reversal (correction)" },
};

/** One owner-facing history row: a real ledger entry with its reason and links. */
export interface LedgerHistoryRow {
  entryId: string;
  transactionId: string;
  kind: LedgerTransactionKind;
  kindLabel: { bn: string; en: string };
  bucket: "available" | "held" | "points";
  direction: "debit" | "credit";
  /** Credit positive, debit negative, from this wallet's point of view. */
  signedAmountMinor: number;
  amountMinor: number;
  currency: string;
  /** Why this entry exists (reason code or the recorded free-text reason). */
  reason: string | null;
  /** Business link recorded with the entry (order/escrow reference), if any. */
  reference: string | null;
  /** Set on a reversal row: the transaction it corrects. */
  reversesTransactionId: string | null;
  /** Set on a corrected row: the reversal that corrected it. */
  reversedByTransactionId: string | null;
  /** This bucket's balance right after this entry (derived, exact). */
  runningBalanceMinor: number;
  createdAt: string;
}

function referenceOf(tx: LedgerTransaction): string | null {
  const ref = tx.metadata["reference"];
  return typeof ref === "string" && ref.length > 0 ? ref : null;
}

/**
 * Build the full chronological history for one wallet from the real
 * transactions. Deliberately excludes payload hashes, idempotency keys,
 * provider references and counterparty wallet ids — the owner sees
 * their own movement, its reason and its correction links, nothing else.
 */
export function buildLedgerHistory(
  transactions: readonly LedgerTransaction[],
  walletId: string,
): LedgerHistoryRow[] {
  const reversedBy = new Map<string, string>();
  for (const tx of transactions) {
    if (tx.kind === "reversal" && tx.reversesTransactionId) {
      reversedBy.set(tx.reversesTransactionId, tx.id);
    }
  }
  const running = new Map<string, number>();
  const rows: LedgerHistoryRow[] = [];
  for (const tx of transactions) {
    for (const entry of tx.entries) {
      const parsed = parseWalletAccount(entry.account);
      if (!parsed || parsed.walletId !== walletId) continue;
      const signed = entry.direction === "credit" ? entry.amountMinor : -entry.amountMinor;
      const balance = (running.get(parsed.bucket) ?? 0) + signed;
      running.set(parsed.bucket, balance);
      rows.push({
        entryId: entry.id,
        transactionId: tx.id,
        kind: tx.kind,
        kindLabel: LEDGER_KIND_LABELS[tx.kind] ?? { bn: tx.kind, en: tx.kind },
        bucket: parsed.bucket,
        direction: entry.direction,
        signedAmountMinor: signed,
        amountMinor: entry.amountMinor,
        currency: entry.currency,
        reason: tx.reason ?? null,
        reference: referenceOf(tx),
        reversesTransactionId: tx.reversesTransactionId ?? null,
        reversedByTransactionId: reversedBy.get(tx.id) ?? null,
        runningBalanceMinor: balance,
        createdAt: entry.createdAt,
      });
    }
  }
  return rows;
}

/** Exact inverse legs for a reversal: same accounts/amounts, flipped direction. */
export function inverseLegs(tx: LedgerTransaction): LedgerLeg[] {
  return tx.entries.map((e: LedgerEntry) => ({
    account: e.account,
    direction: e.direction === "debit" ? "credit" : "debit",
    amountMinor: e.amountMinor,
    currency: e.currency,
  }));
}

// Append-only earnings ledger and payouts.
//
// Honest-state rules:
// - An amount is withdrawable only after its hold (escrow-style) window.
// - A payout request immediately debits the ledger, so the same money can
//   never be requested twice; rejection writes a reversal entry.
// - A payout is "paid" only with a real provider reference. There is no
//   code path that marks money paid on the platform's own word.
// - A refund after payout can drive the balance negative (money owed back);
//   new payouts stay blocked until earnings cover it.

import { fail, paginate, requireCurrency, requireMinorUnits, requireNonEmpty, type Page } from "./errors.ts";
import type { Deps } from "./store.ts";
import type { Balance, LedgerEntry, LedgerEntryType, Payout } from "./types.ts";

export function appendEntry(
  deps: Deps,
  input: {
    accountId: string;
    type: LedgerEntryType;
    amountMinor: number;
    currency: string;
    orderId?: string | null;
    payoutId?: string | null;
    availableAt?: number;
    note?: string;
  },
): LedgerEntry {
  const entry: LedgerEntry = {
    id: deps.newId(),
    accountId: input.accountId,
    type: input.type,
    amountMinor: input.amountMinor,
    currency: input.currency,
    orderId: input.orderId ?? null,
    payoutId: input.payoutId ?? null,
    availableAt: input.availableAt ?? deps.now(),
    createdAt: deps.now(),
    note: input.note ?? "",
  };
  deps.store.ledger.push(entry);
  return entry;
}

export function balanceOf(deps: Deps, userId: string, currency: string): Balance {
  requireCurrency(currency);
  const now = deps.now();
  let availableMinor = 0;
  let pendingMinor = 0;
  for (const e of deps.store.ledger) {
    if (e.accountId !== userId || e.currency !== currency) continue;
    if (e.availableAt <= now) availableMinor += e.amountMinor;
    else if (e.amountMinor > 0) pendingMinor += e.amountMinor;
    else availableMinor += e.amountMinor; // debits always count immediately
  }
  return { currency, availableMinor, pendingMinor };
}

export function listLedger(
  deps: Deps,
  userId: string,
  currency?: string,
  page?: number,
  pageSize?: number,
): Page<LedgerEntry> {
  const all = deps.store.ledger
    .filter((e) => e.accountId === userId && (currency === undefined || e.currency === currency))
    .slice()
    .reverse();
  return paginate(all, page, pageSize);
}

export function requestPayout(
  deps: Deps,
  userId: string,
  input: { amountMinor: number; currency: string; destinationRef: string },
): Payout {
  requireNonEmpty(userId, "userId", 128);
  const amountMinor = requireMinorUnits(input?.amountMinor, "amountMinor", { min: 1 });
  const currency = requireCurrency(input?.currency);
  const destinationRef = requireNonEmpty(input?.destinationRef, "destinationRef", 120);
  if (amountMinor < deps.config.minPayoutMinor) {
    fail(
      "BELOW_MINIMUM",
      `minimum payout is ${deps.config.minPayoutMinor} minor units`,
      `সর্বনিম্ন উত্তোলন ${deps.config.minPayoutMinor} (ছোট এককে)`,
    );
  }
  const balance = balanceOf(deps, userId, currency);
  if (amountMinor > balance.availableMinor) {
    fail("INSUFFICIENT_BALANCE", "amount exceeds your available (post-hold) balance", "পরিমাণ আপনার উত্তোলনযোগ্য ব্যালেন্সের বেশি");
  }
  const payout: Payout = {
    id: deps.newId(),
    userId,
    amountMinor,
    currency,
    destinationRef,
    status: "requested",
    providerRef: null,
    decisionNote: "",
    createdAt: deps.now(),
    decidedAt: null,
    paidAt: null,
  };
  deps.store.payouts.set(payout.id, payout);
  appendEntry(deps, {
    accountId: userId,
    type: "payout_debit",
    amountMinor: -amountMinor,
    currency,
    payoutId: payout.id,
    note: "payout requested",
  });
  return payout;
}

function getPayout(deps: Deps, payoutId: string): Payout {
  const payout = deps.store.payouts.get(payoutId);
  if (!payout) fail("NOT_FOUND", "payout not found", "উত্তোলনের অনুরোধ পাওয়া যায়নি");
  return payout as Payout;
}

export function approvePayout(deps: Deps, actorId: string, payoutId: string): Payout {
  const payout = getPayout(deps, payoutId);
  if (payout.userId === actorId) fail("FORBIDDEN", "you cannot approve your own payout", "নিজের উত্তোলন নিজে অনুমোদন করা যায় না");
  if (payout.status !== "requested") fail("INVALID_STATE", `a ${payout.status} payout cannot be approved`, "এই অবস্থায় অনুমোদন করা যায় না");
  payout.status = "approved";
  payout.decidedAt = deps.now();
  return payout;
}

export function rejectPayout(deps: Deps, actorId: string, payoutId: string, reason: string): Payout {
  const payout = getPayout(deps, payoutId);
  if (payout.userId === actorId) fail("FORBIDDEN", "you cannot reject your own payout", "নিজের উত্তোলন নিজে প্রত্যাখ্যান করা যায় না");
  if (payout.status !== "requested" && payout.status !== "approved") {
    fail("INVALID_STATE", `a ${payout.status} payout cannot be rejected`, "এই অবস্থায় প্রত্যাখ্যান করা যায় না");
  }
  payout.status = "rejected";
  payout.decisionNote = requireNonEmpty(reason, "reason", 500);
  payout.decidedAt = deps.now();
  appendEntry(deps, {
    accountId: payout.userId,
    type: "payout_reversal",
    amountMinor: payout.amountMinor,
    currency: payout.currency,
    payoutId: payout.id,
    note: "payout rejected, funds returned",
  });
  return payout;
}

/** Only a real provider confirmation (with its reference) may call this. */
export function markPayoutPaid(deps: Deps, actorId: string, payoutId: string, providerRef: string): Payout {
  const payout = getPayout(deps, payoutId);
  if (payout.userId === actorId) fail("FORBIDDEN", "you cannot mark your own payout paid", "নিজের উত্তোলন নিজে পরিশোধিত বলা যায় না");
  if (payout.status !== "approved") fail("INVALID_STATE", "only an approved payout can be paid", "শুধু অনুমোদিত উত্তোলন পরিশোধ করা যায়");
  payout.providerRef = requireNonEmpty(providerRef, "providerRef", 200);
  payout.status = "paid";
  payout.paidAt = deps.now();
  return payout;
}

export function listPayouts(deps: Deps, userId: string, page?: number, pageSize?: number): Page<Payout> {
  const all = [...deps.store.payouts.values()]
    .filter((p) => p.userId === userId)
    .sort((a, b) => b.createdAt - a.createdAt);
  return paginate(all, page, pageSize);
}

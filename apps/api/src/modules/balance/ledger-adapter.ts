/**
 * Structural adapter from the existing WalletService public API to
 * LedgerBalancePort. This is the ONLY coupling to the ledger module:
 * three public read methods, no tables, no internals, no import of
 * wallet code (the host passes the service instance in).
 *
 * Torn-read rule: the ledger-derived balance is read before AND after
 * paging the statement. If it changed mid-read, the whole read retries
 * (bounded); a still-moving ledger is BALANCE_UNSTABLE, never a
 * half-read number. A stable derived value that disagrees with the
 * entry recompute is left for BalanceService to report as mismatch.
 */
import { BalanceError } from "./errors.ts";
import type {
  BalanceActor,
  BalanceAmounts,
  LedgerBalancePort,
  LedgerEntryView,
  WalletLedgerView,
  WalletStatusView,
} from "./types.ts";

/** The slice of WalletService this adapter needs — public methods only. */
export interface WalletLedgerReadApi {
  getWallet(
    actor: BalanceActor,
    walletId: string,
  ): Promise<{ id: string; currency: string; status: WalletStatusView }>;
  getBalance(
    actor: BalanceActor,
    walletId: string,
  ): Promise<{ walletId: string; currency: string } & BalanceAmounts>;
  getStatement(
    actor: BalanceActor,
    walletId: string,
    page: { limit?: number; cursor?: string },
  ): Promise<{
    items: readonly {
      id: string;
      transactionId: string;
      account: string;
      direction: "debit" | "credit";
      amountMinor: number;
      currency: string;
      createdAt: string;
    }[];
    nextCursor: string | null;
  }>;
}

const PAGE_LIMIT = 100;
const MAX_ATTEMPTS = 3;
/** Same default cap as BalanceService; enforced DURING paging so a huge
 *  ledger cannot exhaust memory before the service cap is reached. */
const DEFAULT_MAX_ENTRIES = 100_000;

function isNotFound(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { code?: unknown }).code === "WALLET_NOT_FOUND"
  );
}

function sameAmounts(a: BalanceAmounts, b: BalanceAmounts): boolean {
  return (
    a.availableMinor === b.availableMinor && a.heldMinor === b.heldMinor && a.points === b.points
  );
}

export function createWalletLedgerBalancePort(
  api: WalletLedgerReadApi,
  opts: { maxEntries?: number } = {},
): LedgerBalancePort {
  const maxEntries = opts.maxEntries ?? DEFAULT_MAX_ENTRIES;
  return {
    async readWalletLedger(
      actor: BalanceActor,
      walletId: string,
    ): Promise<WalletLedgerView | null> {
      let wallet: { id: string; currency: string; status: WalletStatusView };
      try {
        wallet = await api.getWallet(actor, walletId);
      } catch (err) {
        // Missing / other owner / other tenant: indistinguishable.
        if (isNotFound(err)) return null;
        throw err;
      }

      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
        const before = await api.getBalance(actor, walletId);
        const entries: LedgerEntryView[] = [];
        let cursor: string | undefined;
        for (;;) {
          const page = await api.getStatement(actor, walletId, { limit: PAGE_LIMIT, cursor });
          for (const item of page.items) {
            const prefix = `wallet:${walletId}:`;
            const bucket = item.account.startsWith(prefix)
              ? item.account.slice(prefix.length)
              : "";
            if (bucket !== "available" && bucket !== "held" && bucket !== "points") {
              // An entry the statement should never have returned for
              // this wallet: surface it as a corrupt bucket so the
              // recompute reports mismatch instead of dropping money.
              entries.push({
                id: item.id,
                transactionId: item.transactionId,
                bucket: bucket as LedgerEntryView["bucket"],
                direction: item.direction,
                amountMinor: item.amountMinor,
                currency: item.currency,
                createdAt: item.createdAt,
              });
              continue;
            }
            entries.push({
              id: item.id,
              transactionId: item.transactionId,
              bucket,
              direction: item.direction,
              amountMinor: item.amountMinor,
              currency: item.currency,
              createdAt: item.createdAt,
            });
          }
          if (entries.length > maxEntries) {
            throw new BalanceError("BALANCE_RECOMPUTE_TOO_LARGE", { walletId });
          }
          if (page.nextCursor === null) break;
          if (page.nextCursor === cursor || page.items.length === 0) {
            throw new BalanceError("BALANCE_UNSTABLE", { walletId, reason: "cursor_not_advancing" });
          }
          cursor = page.nextCursor;
        }
        const after = await api.getBalance(actor, walletId);
        if (sameAmounts(before, after)) {
          return {
            walletId: wallet.id,
            currency: wallet.currency,
            status: wallet.status,
            entries,
            ledgerDerived: {
              availableMinor: after.availableMinor,
              heldMinor: after.heldMinor,
              points: after.points,
            },
            storedSnapshot: null,
          };
        }
        // Ledger moved during the read: retry from a fresh snapshot.
      }
      throw new BalanceError("BALANCE_UNSTABLE", { walletId });
    },
  };
}

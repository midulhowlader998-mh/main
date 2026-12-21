/**
 * Balance service (steps 96-100).
 *
 * Invariants:
 *  1. The ledger is the truth. Every read independently recomputes
 *     available/held/points from entries (BigInt, credit - debit);
 *     a stored snapshot is only a verifiable cache.
 *  2. Usable = available. Held money is shown separately and never
 *     counted as spendable. Points are not money and never enter total.
 *  3. Any inconsistency — negative bucket, malformed entry, currency
 *     mismatch, duplicate entry id, safe-integer overflow, derived or
 *     same-asOf snapshot disagreement — is BALANCE_MISMATCH and NO
 *     amount is returned. Honest failure over a plausible number.
 *  4. Permission is checked before the ledger port is called, and a
 *     missing/other-owner/other-tenant wallet is one indistinguishable
 *     404. Error details never carry amounts.
 */
import { BalanceError } from "./errors.ts";
import { buildPresentation } from "./presentation.ts";
import type {
  BalanceActor,
  BalanceAlertKind,
  BalanceAmounts,
  BalanceBucket,
  BalanceServiceConfig,
  BalanceVerification,
  BalanceView,
  StoredBalanceSnapshot,
  WalletLedgerView,
} from "./types.ts";
import { isCurrencyCode, isValidId } from "../../../../../packages/money/src/index.ts";

export const BALANCE_PERMISSIONS = {
  read: "balance:read",
  ops: "balance:ops",
  /** Legacy wallet permissions, accepted until RBAC carries balance:*. */
  walletRead: "wallet:read",
  walletOps: "wallet:ops",
} as const;

const BUCKETS: readonly BalanceBucket[] = ["available", "held", "points"];
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const DEFAULT_MAX_ENTRIES = 100_000;

interface Recomputed {
  amounts: BalanceAmounts;
  bucketEntryCounts: Record<BalanceBucket, number>;
  lastEntryId: string | null;
}

export class BalanceService {
  private readonly config: BalanceServiceConfig;

  constructor(config: BalanceServiceConfig) {
    this.config = config;
  }

  private nowIso(): string {
    return (this.config.now ? this.config.now() : new Date()).toISOString();
  }

  private assertEnabled(): void {
    if (this.config.enabled === false) throw new BalanceError("BALANCE_DISABLED");
  }

  private has(actor: BalanceActor, permission: string): boolean {
    return actor.permissions.includes(permission);
  }

  private isOps(actor: BalanceActor): boolean {
    return this.has(actor, BALANCE_PERMISSIONS.ops) || this.has(actor, BALANCE_PERMISSIONS.walletOps);
  }

  private assertCanRead(actor: BalanceActor): void {
    if (
      !this.has(actor, BALANCE_PERMISSIONS.read) &&
      !this.has(actor, BALANCE_PERMISSIONS.walletRead) &&
      !this.isOps(actor)
    ) {
      throw new BalanceError("FORBIDDEN");
    }
  }

  private assertOps(actor: BalanceActor): void {
    if (!this.isOps(actor)) throw new BalanceError("FORBIDDEN");
  }

  private async alert(
    kind: BalanceAlertKind,
    actor: BalanceActor,
    walletId: string,
    fields: readonly string[],
  ): Promise<void> {
    if (!this.config.onAlert) return;
    try {
      await this.config.onAlert({ kind, tenantId: actor.tenantId, walletId, fields, at: this.nowIso() });
    } catch {
      // Alerting must never turn a mismatch into a success or mask it.
    }
  }

  private async mismatch(
    actor: BalanceActor,
    walletId: string,
    kind: BalanceAlertKind,
    fields: readonly string[],
  ): Promise<never> {
    await this.alert(kind, actor, walletId, fields);
    throw new BalanceError("BALANCE_MISMATCH", { walletId, fields: [...fields] });
  }

  /**
   * Independent recompute from entries. Returns the offending field
   * names instead of amounts when the ledger cannot be trusted.
   */
  private recompute(
    view: WalletLedgerView,
  ): { ok: true; value: Recomputed } | { ok: false; fields: string[] } {
    const sums: Record<BalanceBucket, bigint> = { available: 0n, held: 0n, points: 0n };
    const counts: Record<BalanceBucket, number> = { available: 0, held: 0, points: 0 };
    const seenIds = new Set<string>();
    let lastEntryId: string | null = null;

    for (const entry of view.entries) {
      if (!BUCKETS.includes(entry.bucket)) return { ok: false, fields: ["entry.bucket"] };
      if (entry.direction !== "credit" && entry.direction !== "debit") {
        return { ok: false, fields: ["entry.direction"] };
      }
      if (
        typeof entry.amountMinor !== "number" ||
        !Number.isSafeInteger(entry.amountMinor) ||
        entry.amountMinor <= 0
      ) {
        return { ok: false, fields: ["entry.amountMinor"] };
      }
      const expectedCurrency = entry.bucket === "points" ? "PTS" : view.currency;
      if (entry.currency !== expectedCurrency) return { ok: false, fields: ["entry.currency"] };
      if (!isValidId(entry.id, 200) || seenIds.has(entry.id)) {
        return { ok: false, fields: ["entry.id"] };
      }
      seenIds.add(entry.id);
      counts[entry.bucket] += 1;
      sums[entry.bucket] +=
        entry.direction === "credit" ? BigInt(entry.amountMinor) : -BigInt(entry.amountMinor);
      lastEntryId = entry.id;
    }

    const bad: string[] = [];
    for (const bucket of BUCKETS) {
      // A user bucket can never be negative, and a balance beyond the
      // safe-integer range cannot be shown exactly as a JSON number.
      if (sums[bucket] < 0n || sums[bucket] > MAX_SAFE) bad.push(bucket);
    }
    if (bad.length > 0) return { ok: false, fields: bad };
    if (sums.available + sums.held > MAX_SAFE) return { ok: false, fields: ["total"] };

    return {
      ok: true,
      value: {
        amounts: {
          availableMinor: Number(sums.available),
          heldMinor: Number(sums.held),
          points: Number(sums.points),
        },
        bucketEntryCounts: counts,
        lastEntryId,
      },
    };
  }

  private static differingFields(a: BalanceAmounts, b: BalanceAmounts): string[] {
    const fields: string[] = [];
    if (a.availableMinor !== b.availableMinor) fields.push("available");
    if (a.heldMinor !== b.heldMinor) fields.push("held");
    if (a.points !== b.points) fields.push("points");
    return fields;
  }

  private static validAmounts(value: BalanceAmounts): boolean {
    return [value.availableMinor, value.heldMinor, value.points].every(
      (n) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0,
    );
  }

  /**
   * Read + recompute + cross-check. The single path every public
   * method uses, so no caller can get an unverified number.
   */
  private async verifiedRead(
    actor: BalanceActor,
    walletId: string,
    opts: { repairSnapshot?: boolean } = {},
  ): Promise<{
    view: WalletLedgerView;
    recomputed: Recomputed;
    snapshot: StoredBalanceSnapshot | null;
    snapshotStale: boolean;
  }> {
    if (!isValidId(walletId, 128)) throw new BalanceError("VALIDATION_FAILED", { field: "walletId" });
    const view = await this.config.ledger.readWalletLedger(actor, walletId);
    if (!view || view.walletId !== walletId) {
      throw new BalanceError("BALANCE_NOT_FOUND", { walletId });
    }
    if (!isCurrencyCode(view.currency)) {
      await this.mismatch(actor, walletId, "recompute_mismatch", ["currency"]);
    }
    const maxEntries = this.config.maxEntries ?? DEFAULT_MAX_ENTRIES;
    if (view.entries.length > maxEntries) {
      throw new BalanceError("BALANCE_RECOMPUTE_TOO_LARGE", { walletId });
    }

    const result = this.recompute(view);
    if (!result.ok) {
      await this.mismatch(actor, walletId, "recompute_mismatch", result.fields);
    }
    const recomputed = (result as { ok: true; value: Recomputed }).value;

    if (view.ledgerDerived != null) {
      if (!BalanceService.validAmounts(view.ledgerDerived)) {
        await this.mismatch(actor, walletId, "recompute_mismatch", ["ledgerDerived"]);
      }
      const fields = BalanceService.differingFields(recomputed.amounts, view.ledgerDerived);
      if (fields.length > 0) {
        await this.mismatch(actor, walletId, "recompute_mismatch", fields);
      }
    }

    // Stored snapshot: this module's store wins over a ledger-side one.
    let snapshot: StoredBalanceSnapshot | null = view.storedSnapshot ?? null;
    if (this.config.snapshots) {
      snapshot = (await this.config.snapshots.get(actor.tenantId, walletId)) ?? snapshot;
    }
    let snapshotStale = false;
    if (snapshot && opts.repairSnapshot) {
      // Ops refresh is the repair path for a corrupt cache: the new
      // snapshot is written from the ledger recompute (the truth), so
      // a tampered/stale stored value must not block it forever. The
      // disagreement is still alerted, never silently overwritten.
      const disagrees =
        snapshot.walletId !== walletId ||
        snapshot.currency !== view.currency ||
        !BalanceService.validAmounts(snapshot) ||
        snapshot.asOfEntryCount !== view.entries.length ||
        BalanceService.differingFields(recomputed.amounts, snapshot).length > 0;
      if (disagrees) await this.alert("snapshot_mismatch", actor, walletId, ["snapshot.repair"]);
      snapshotStale = snapshot.asOfEntryCount !== view.entries.length;
    } else if (snapshot) {
      if (
        snapshot.walletId !== walletId ||
        snapshot.currency !== view.currency ||
        !BalanceService.validAmounts(snapshot) ||
        !Number.isSafeInteger(snapshot.asOfEntryCount) ||
        snapshot.asOfEntryCount < 0
      ) {
        await this.mismatch(actor, walletId, "snapshot_mismatch", ["snapshot"]);
      }
      if (snapshot.asOfEntryCount > view.entries.length) {
        // Entries only append; a snapshot from the "future" is corrupt.
        await this.mismatch(actor, walletId, "snapshot_mismatch", ["snapshot.asOfEntryCount"]);
      }
      if (snapshot.asOfEntryCount === view.entries.length) {
        const fields = BalanceService.differingFields(recomputed.amounts, snapshot);
        if (fields.length > 0) {
          await this.mismatch(actor, walletId, "snapshot_mismatch", fields);
        }
        if (snapshot.lastEntryId !== recomputed.lastEntryId) {
          await this.mismatch(actor, walletId, "snapshot_mismatch", ["snapshot.lastEntryId"]);
        }
      } else {
        snapshotStale = true;
      }
    }

    return { view, recomputed, snapshot, snapshotStale };
  }

  /** Total / held / usable (+ points separately), recompute-verified. */
  async getBalance(actor: BalanceActor, walletId: string): Promise<BalanceView> {
    this.assertEnabled();
    this.assertCanRead(actor);
    const { view, recomputed, snapshot, snapshotStale } = await this.verifiedRead(actor, walletId);
    const { availableMinor, heldMinor, points } = recomputed.amounts;
    const totalMinor = availableMinor + heldMinor;
    const isEmpty = view.entries.length === 0;
    return {
      walletId: view.walletId,
      currency: view.currency,
      status: view.status,
      availableMinor,
      heldMinor,
      points,
      totalMinor,
      usableMinor: availableMinor,
      entryCount: view.entries.length,
      isEmpty,
      snapshot: {
        present: snapshot !== null,
        stale: snapshotStale,
        asOfEntryCount: snapshot ? snapshot.asOfEntryCount : null,
      },
      presentation: buildPresentation({
        currency: view.currency,
        status: view.status,
        totalMinor,
        heldMinor,
        usableMinor: availableMinor,
        points,
        isEmpty,
      }),
    };
  }

  /**
   * Ops-only recompute verification. Returns counts only — no amounts —
   * so support can prove reconciliation without reading the money.
   */
  async verifyBalance(actor: BalanceActor, walletId: string): Promise<BalanceVerification> {
    this.assertEnabled();
    this.assertOps(actor);
    const { view, recomputed, snapshot, snapshotStale } = await this.verifiedRead(actor, walletId);
    return {
      walletId: view.walletId,
      matched: true,
      entryCount: view.entries.length,
      bucketEntryCounts: recomputed.bucketEntryCounts,
      snapshotPresent: snapshot !== null,
      snapshotStale,
      checkedAt: this.nowIso(),
    };
  }

  /**
   * Ops-only: recompute and store the snapshot cache. The snapshot is
   * written from the recompute, never from a client- or ledger-supplied
   * number, and a mismatch writes nothing.
   */
  async refreshSnapshot(actor: BalanceActor, walletId: string): Promise<StoredBalanceSnapshot> {
    this.assertEnabled();
    this.assertOps(actor);
    if (!this.config.snapshots) {
      throw new BalanceError("BALANCE_DISABLED", { reason: "snapshot_store_not_configured" });
    }
    const { view, recomputed } = await this.verifiedRead(actor, walletId, {
      repairSnapshot: true,
    });
    const snapshot: StoredBalanceSnapshot = {
      walletId: view.walletId,
      currency: view.currency,
      ...recomputed.amounts,
      asOfEntryCount: view.entries.length,
      lastEntryId: recomputed.lastEntryId,
      computedAt: this.nowIso(),
    };
    await this.config.snapshots.put(actor.tenantId, snapshot);
    return snapshot;
  }
}

/**
 * In-memory snapshot store for local dev/tests ONLY — not production
 * persistence. Production uses the PostgreSQL table in migrations/0001
 * behind the same BalanceSnapshotStore interface (coordinator wiring).
 */
export class InMemoryBalanceSnapshotStore {
  private readonly rows = new Map<string, StoredBalanceSnapshot>();

  private key(tenantId: string, walletId: string): string {
    return JSON.stringify([tenantId, walletId]);
  }

  async get(tenantId: string, walletId: string): Promise<StoredBalanceSnapshot | null> {
    const row = this.rows.get(this.key(tenantId, walletId));
    return row ? { ...row } : null;
  }

  async put(tenantId: string, snapshot: StoredBalanceSnapshot): Promise<void> {
    this.rows.set(this.key(tenantId, snapshot.walletId), { ...snapshot });
  }
}

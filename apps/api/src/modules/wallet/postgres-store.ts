import { WalletError } from "./errors.ts";
import { assertBalancedLegs, freezeTransaction } from "./ledger.ts";
import { InMemoryWalletStore } from "./store.ts";
import type { WalletStore } from "./store.ts";
import type {
  EscrowHold,
  LedgerEntry,
  LedgerTransaction,
  Payout,
  PayoutDestination,
  Topup,
  WalletAccount,
} from "./types.ts";

/**
 * PostgreSQL persistence for Wallet over the packages/db adapter port.
 *
 * Host wiring (coordinator-owned):
 *   import { createPostgresAdapter } from ".../packages/db/src/index.js";
 *   const pg = new PostgresWalletStore(createPostgresAdapter({ env }));
 *   const store = await pg.hydrate(tenantId);   // WalletStore for WalletService
 *   const service = new WalletService(config, store);
 * Requires migrations 0001 + 0002 (FORCE RLS) + 0003 (SEC-17 scope)
 * + 0004 (SEC-03 payout destinations) + 0005 (ledger reason/reversal)
 * applied. The app role is NON-OWNER without BYPASSRLS (0002 contract).
 *
 * Honest scope: WalletService is synchronous over the in-memory
 * WalletStore, so this adapter is the durable layer beside it, NOT a
 * drop-in store: hydrate() loads one tenant's snapshot at boot and the
 * write methods below persist each record in the exact shapes the
 * service produces. Wiring every service mutation through to these
 * writes (or making the service async) is host/coordinator work;
 * nothing here claims the live service is already database-backed, and
 * no live PostgreSQL has been exercised by the tests (recording fake
 * pool, like tenant/rbac).
 *
 * RLS: every wallet table carries wallet_tenant_isolation keyed on
 * app.tenant_id, FORCE-bound since 0002. Every operation here knows
 * its tenant, so all of them run through db.withTenant(tenantId, ...)
 * when the adapter provides it (packages/db does) AND filter by
 * tenant_id in SQL -- isolation never depends on RLS alone. There is
 * no pre-context/platform path in this adapter: cross-tenant money
 * jobs (settlement sweeps) belong on the BYPASSRLS service role named
 * in 0002, explicitly, not here.
 *
 * Idempotency (SEC-17, migration 0003): the ledger table carries
 * (tenant, principal, operation, key); wallet_idempotency_keys carries
 * the operation index for record-creating ops. Entity tables
 * (topups/escrows/payouts) have a NOT NULL idempotency_key column the
 * service records do not carry, so insert methods for those take the
 * caller's key explicitly -- it is never invented here. A duplicate
 * scoped key maps to IDEMPOTENCY_CONFLICT; the caller replays from
 * the operation index / hydrate, exactly as the service does.
 *
 * Money: bigint columns come back from pg as strings; they are
 * converted with a safe-integer check (a value JS cannot represent
 * exactly is refused, never rounded). The ledger is append-only in
 * the schema (triggers); this adapter only ever INSERTs ledger rows.
 */

export interface PostgresDbPort {
  query(text: string, params?: unknown[]): Promise<{ rows: any[]; rowCount: number }>;
  transaction<T>(fn: (tx: PostgresDbPort) => Promise<T>): Promise<T>;
  withTenant?<T>(tenantId: string, fn: (tx: PostgresDbPort) => Promise<T>): Promise<T>;
}

const WALLET_COLS =
  "id, tenant_id, owner_account_id, currency, status, kyc_tier, provider_ref, " +
  "per_transaction_minor, daily_outgoing_minor, min_kyc_tier_to_send, " +
  "freeze_reason, appeal_path, created_at, updated_at";
const TX_COLS =
  "id, tenant_id, kind, idempotency_key, payload_hash, external_ref, metadata, " +
  "reason, reverses_transaction_id, created_at, idempotency_principal, idempotency_operation";
const ENTRY_COLS =
  "id, transaction_id, tenant_id, account, direction, amount_minor, currency, created_at";
const TOPUP_COLS =
  "id, tenant_id, wallet_id, amount_minor, currency, status, " +
  "provider_confirmation_ref, ledger_transaction_id, created_at, updated_at";
const ESCROW_COLS =
  "id, tenant_id, buyer_wallet_id, seller_wallet_id, amount_minor, currency, " +
  "status, reference, created_at, updated_at";
const PAYOUT_COLS =
  "id, tenant_id, wallet_id, amount_minor, currency, status, destination_ref, " +
  "provider_ref, failure_reason, created_at, updated_at";
const DESTINATION_COLS =
  "id, tenant_id, owner_account_id, destination_ref, label, last4, status, " +
  "verification_ref, rejection_reason, verified_by, created_at, updated_at";

function iso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return new Date(value as string).toISOString();
}

/** bigint (string from pg) / integer -> exact JS number, or refuse. */
function num(value: unknown, field: string): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(n)) {
    throw new Error(`wallet ${field} is not a safe integer: ${String(value)}`);
  }
  return n;
}

function json(value: unknown): any {
  return typeof value === "string" ? JSON.parse(value) : value;
}

function toWallet(r: any): WalletAccount {
  return {
    id: r.id, tenantId: r.tenant_id, ownerAccountId: r.owner_account_id,
    currency: r.currency, status: r.status, kycTier: num(r.kyc_tier, "kyc_tier") as WalletAccount["kycTier"],
    providerRef: r.provider_ref ?? null,
    limits: {
      perTransactionMinor: num(r.per_transaction_minor, "per_transaction_minor"),
      dailyOutgoingMinor: num(r.daily_outgoing_minor, "daily_outgoing_minor"),
      minKycTierToSend: num(r.min_kyc_tier_to_send, "min_kyc_tier_to_send") as WalletAccount["limits"]["minKycTierToSend"],
    },
    freezeReason: r.freeze_reason ?? null, appealPath: r.appeal_path ?? null,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function walletParams(w: WalletAccount): unknown[] {
  return [w.id, w.tenantId, w.ownerAccountId, w.currency, w.status, w.kycTier,
    w.providerRef, w.limits.perTransactionMinor, w.limits.dailyOutgoingMinor,
    w.limits.minKycTierToSend, w.freezeReason, w.appealPath, w.createdAt, w.updatedAt];
}
function toEntry(r: any): LedgerEntry {
  return {
    id: r.id, transactionId: r.transaction_id, tenantId: r.tenant_id,
    account: r.account, direction: r.direction,
    amountMinor: num(r.amount_minor, "amount_minor"), currency: r.currency,
    createdAt: iso(r.created_at),
  };
}
function toTopup(r: any): Topup {
  return {
    id: r.id, tenantId: r.tenant_id, walletId: r.wallet_id,
    amountMinor: num(r.amount_minor, "amount_minor"), currency: r.currency,
    status: r.status, providerConfirmationRef: r.provider_confirmation_ref ?? null,
    ledgerTransactionId: r.ledger_transaction_id ?? null,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function toEscrow(r: any): EscrowHold {
  return {
    id: r.id, tenantId: r.tenant_id, buyerWalletId: r.buyer_wallet_id,
    sellerWalletId: r.seller_wallet_id,
    amountMinor: num(r.amount_minor, "amount_minor"), currency: r.currency,
    status: r.status, reference: r.reference,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function toPayout(r: any): Payout {
  return {
    id: r.id, tenantId: r.tenant_id, walletId: r.wallet_id,
    amountMinor: num(r.amount_minor, "amount_minor"), currency: r.currency,
    status: r.status, destinationRef: r.destination_ref,
    providerRef: r.provider_ref ?? null, failureReason: r.failure_reason ?? null,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}

function toDestination(r: any): PayoutDestination {
  return {
    id: r.id, tenantId: r.tenant_id, ownerAccountId: r.owner_account_id,
    destinationRef: r.destination_ref, label: r.label ?? null,
    last4: r.last4 ?? null, status: r.status,
    verificationRef: r.verification_ref ?? null,
    rejectionReason: r.rejection_reason ?? null,
    verifiedBy: r.verified_by ?? null,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function destinationParams(d: PayoutDestination): unknown[] {
  return [d.id, d.tenantId, d.ownerAccountId, d.destinationRef, d.label,
    d.last4, d.status, d.verificationRef, d.rejectionReason, d.verifiedBy,
    d.createdAt, d.updatedAt];
}

/** SEC-17 scope key, byte-identical to WalletService.operationScopeKey. */
export function walletScopeKey(
  tenantId: string, principal: string, operation: string, idempotencyKey: string,
): string {
  return JSON.stringify([tenantId, principal, operation, idempotencyKey]);
}

function pgCause(err: any): any {
  return err?.cause ?? err;
}

/** Map DB backstop violations to wallet errors; null = propagate original. */
function mapDbError(err: any): WalletError | null {
  const cause = pgCause(err);
  const constraint = String(cause?.constraint ?? "");
  if (cause?.code === "23505") {
    if (constraint.includes("idem") || constraint.includes("idempotency") ||
        constraint === "wallet_idempotency_keys_pkey") {
      return new WalletError("IDEMPOTENCY_CONFLICT");
    }
    if (constraint.includes("one_reversal")) {
      return new WalletError("LEDGER_REVERSAL_NOT_ALLOWED", { reason: "already_reversed" });
    }
    if (constraint.includes("one_live")) {
      return new WalletError("VALIDATION_FAILED", { reason: "one_live_wallet_per_owner_currency" });
    }
  }
  return null;
}

export class PostgresWalletStore {
  private readonly db: PostgresDbPort;

  constructor(db: PostgresDbPort) {
    if (!db || typeof db.query !== "function" || typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresWalletStore needs a packages/db adapter ({ query, transaction, withTenant })");
    }
    this.db = db;
  }

  /** Run inside the tenant's RLS context when the adapter supports it. */
  private async scoped<T>(
    tenantId: string,
    fn: (q: PostgresDbPort) => Promise<T>,
  ): Promise<T> {
    try {
      if (typeof this.db.withTenant === "function") {
        return await this.db.withTenant(tenantId, fn);
      }
      return await this.db.transaction(fn);
    } catch (err) {
      throw mapDbError(err) ?? err;
    }
  }

  // ---------- wallets ----------

  async insertWallet(wallet: WalletAccount): Promise<WalletAccount> {
    const { rows } = await this.scoped(wallet.tenantId, (q) => q.query(
      `INSERT INTO wallet_accounts (${WALLET_COLS}) ` +
        "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) " +
        `RETURNING ${WALLET_COLS}`,
      walletParams(wallet)));
    return toWallet(rows[0]);
  }

  /** Full-row update, tenant-pinned: a row from another tenant never matches. */
  async updateWallet(wallet: WalletAccount): Promise<boolean> {
    const { rows } = await this.scoped(wallet.tenantId, (q) => q.query(
      "UPDATE wallet_accounts SET owner_account_id = $3, currency = $4, status = $5, " +
        "kyc_tier = $6, provider_ref = $7, per_transaction_minor = $8, " +
        "daily_outgoing_minor = $9, min_kyc_tier_to_send = $10, freeze_reason = $11, " +
        "appeal_path = $12, created_at = $13, updated_at = $14 " +
        "WHERE id = $1 AND tenant_id = $2 RETURNING id",
      walletParams(wallet)));
    return rows.length > 0;
  }

  async findWallet(tenantId: string, walletId: string): Promise<WalletAccount | undefined> {
    const { rows } = await this.scoped(tenantId, (q) => q.query(
      `SELECT ${WALLET_COLS} FROM wallet_accounts WHERE tenant_id = $1 AND id = $2`,
      [tenantId, walletId]));
    return rows.length ? toWallet(rows[0]) : undefined;
  }

  async listWallets(tenantId: string): Promise<WalletAccount[]> {
    const { rows } = await this.scoped(tenantId, (q) => q.query(
      `SELECT ${WALLET_COLS} FROM wallet_accounts WHERE tenant_id = $1 ` +
        "ORDER BY created_at, id",
      [tenantId]));
    return rows.map(toWallet);
  }

  // ---------- ledger (append-only) ----------

  /**
   * Append one balanced ledger transaction + its entries atomically.
   * `principal`/`operation` are the SEC-17 scope the service claimed
   * under (account:<id> or resource:<kind>:<id>); a duplicate scoped
   * key is IDEMPOTENCY_CONFLICT, never a second posting.
   */
  async insertLedgerTransaction(
    tx: LedgerTransaction, scope: { principal: string; operation: string },
  ): Promise<LedgerTransaction> {
    // Same gate as the service write path: an unbalanced, mixed-
    // currency or malformed transaction never reaches SQL.
    assertBalancedLegs(tx.entries);
    if ((tx.kind === "reversal") !== Boolean(tx.reversesTransactionId)) {
      throw new WalletError("LEDGER_REVERSAL_NOT_ALLOWED", { reason: "reversal_link_mismatch" });
    }
    for (const e of tx.entries) {
      if (e.transactionId !== tx.id || e.tenantId !== tx.tenantId) {
        throw new WalletError("LEDGER_UNBALANCED", { reason: "entry_link_mismatch" });
      }
    }
    return this.scoped(tx.tenantId, async (q) => {
      await q.query(
        "INSERT INTO wallet_ledger_transactions (id, tenant_id, kind, idempotency_key, " +
          "payload_hash, external_ref, metadata, reason, reverses_transaction_id, created_at, " +
          "idempotency_principal, idempotency_operation) " +
          "VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12)",
        [tx.id, tx.tenantId, tx.kind, tx.idempotencyKey, tx.payloadHash,
          tx.externalRef, JSON.stringify(tx.metadata ?? {}), tx.reason ?? null,
          tx.reversesTransactionId ?? null, tx.createdAt,
          scope.principal, scope.operation]);
      for (const e of tx.entries) {
        await q.query(
          `INSERT INTO wallet_ledger_entries (${ENTRY_COLS}) ` +
            "VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
          [e.id, e.transactionId, e.tenantId, e.account, e.direction,
            e.amountMinor, e.currency, e.createdAt]);
      }
      return tx;
    });
  }

  async listLedgerTransactions(tenantId: string): Promise<LedgerTransaction[]> {
    return this.scoped(tenantId, async (q) => {
      const txs = await q.query(
        `SELECT ${TX_COLS} FROM wallet_ledger_transactions WHERE tenant_id = $1 ` +
          "ORDER BY created_at, id",
        [tenantId]);
      const entries = await q.query(
        `SELECT ${ENTRY_COLS} FROM wallet_ledger_entries WHERE tenant_id = $1 ` +
          "ORDER BY created_at, id",
        [tenantId]);
      const byTx = new Map<string, LedgerEntry[]>();
      for (const row of entries.rows) {
        const entry = toEntry(row);
        const list = byTx.get(entry.transactionId) ?? [];
        list.push(entry);
        byTx.set(entry.transactionId, list);
      }
      return txs.rows.map((r: any) => freezeTransaction({
        id: r.id, tenantId: r.tenant_id, kind: r.kind,
        idempotencyKey: r.idempotency_key, payloadHash: r.payload_hash,
        entries: byTx.get(r.id) ?? [], externalRef: r.external_ref ?? null,
        reason: r.reason ?? null, reversesTransactionId: r.reverses_transaction_id ?? null,
        metadata: json(r.metadata) ?? {}, createdAt: iso(r.created_at),
      }));
    });
  }

  // ---------- topups / escrows / payouts ----------

  async insertTopup(topup: Topup, idempotencyKey: string): Promise<Topup> {
    const { rows } = await this.scoped(topup.tenantId, (q) => q.query(
      "INSERT INTO wallet_topups (id, tenant_id, wallet_id, amount_minor, currency, " +
        "status, provider_confirmation_ref, ledger_transaction_id, idempotency_key, " +
        `created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ` +
        `RETURNING ${TOPUP_COLS}`,
      [topup.id, topup.tenantId, topup.walletId, topup.amountMinor, topup.currency,
        topup.status, topup.providerConfirmationRef, topup.ledgerTransactionId,
        idempotencyKey, topup.createdAt, topup.updatedAt]));
    return toTopup(rows[0]);
  }

  async updateTopup(topup: Topup): Promise<boolean> {
    const { rows } = await this.scoped(topup.tenantId, (q) => q.query(
      "UPDATE wallet_topups SET wallet_id = $3, amount_minor = $4, currency = $5, " +
        "status = $6, provider_confirmation_ref = $7, ledger_transaction_id = $8, " +
        "updated_at = $9 WHERE id = $1 AND tenant_id = $2 RETURNING id",
      [topup.id, topup.tenantId, topup.walletId, topup.amountMinor, topup.currency,
        topup.status, topup.providerConfirmationRef, topup.ledgerTransactionId,
        topup.updatedAt]));
    return rows.length > 0;
  }

  async insertEscrow(escrow: EscrowHold, idempotencyKey: string): Promise<EscrowHold> {
    const { rows } = await this.scoped(escrow.tenantId, (q) => q.query(
      "INSERT INTO wallet_escrow_holds (id, tenant_id, buyer_wallet_id, seller_wallet_id, " +
        "amount_minor, currency, status, reference, idempotency_key, created_at, updated_at) " +
        `VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING ${ESCROW_COLS}`,
      [escrow.id, escrow.tenantId, escrow.buyerWalletId, escrow.sellerWalletId,
        escrow.amountMinor, escrow.currency, escrow.status, escrow.reference,
        idempotencyKey, escrow.createdAt, escrow.updatedAt]));
    return toEscrow(rows[0]);
  }

  async updateEscrow(escrow: EscrowHold): Promise<boolean> {
    const { rows } = await this.scoped(escrow.tenantId, (q) => q.query(
      "UPDATE wallet_escrow_holds SET buyer_wallet_id = $3, seller_wallet_id = $4, " +
        "amount_minor = $5, currency = $6, status = $7, reference = $8, updated_at = $9 " +
        "WHERE id = $1 AND tenant_id = $2 RETURNING id",
      [escrow.id, escrow.tenantId, escrow.buyerWalletId, escrow.sellerWalletId,
        escrow.amountMinor, escrow.currency, escrow.status, escrow.reference,
        escrow.updatedAt]));
    return rows.length > 0;
  }

  async insertPayout(payout: Payout, idempotencyKey: string): Promise<Payout> {
    const { rows } = await this.scoped(payout.tenantId, (q) => q.query(
      "INSERT INTO wallet_payouts (id, tenant_id, wallet_id, amount_minor, currency, " +
        "status, destination_ref, provider_ref, failure_reason, idempotency_key, " +
        `created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ` +
        `RETURNING ${PAYOUT_COLS}`,
      [payout.id, payout.tenantId, payout.walletId, payout.amountMinor, payout.currency,
        payout.status, payout.destinationRef, payout.providerRef, payout.failureReason,
        idempotencyKey, payout.createdAt, payout.updatedAt]));
    return toPayout(rows[0]);
  }

  async updatePayout(payout: Payout): Promise<boolean> {
    const { rows } = await this.scoped(payout.tenantId, (q) => q.query(
      "UPDATE wallet_payouts SET wallet_id = $3, amount_minor = $4, currency = $5, " +
        "status = $6, destination_ref = $7, provider_ref = $8, failure_reason = $9, " +
        "updated_at = $10 WHERE id = $1 AND tenant_id = $2 RETURNING id",
      [payout.id, payout.tenantId, payout.walletId, payout.amountMinor, payout.currency,
        payout.status, payout.destinationRef, payout.providerRef, payout.failureReason,
        payout.updatedAt]));
    return rows.length > 0;
  }

  // ---------- payout destinations (SEC-03, migration 0004) ----------

  async insertPayoutDestination(d: PayoutDestination): Promise<PayoutDestination> {
    const { rows } = await this.scoped(d.tenantId, (q) => q.query(
      `INSERT INTO wallet_payout_destinations (${DESTINATION_COLS}) ` +
        "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) " +
        `RETURNING ${DESTINATION_COLS}`, destinationParams(d)));
    return toDestination(rows[0]);
  }

  async updatePayoutDestination(d: PayoutDestination): Promise<boolean> {
    const { rows } = await this.scoped(d.tenantId, (q) => q.query(
      "UPDATE wallet_payout_destinations SET owner_account_id = $3, " +
        "destination_ref = $4, label = $5, last4 = $6, status = $7, " +
        "verification_ref = $8, rejection_reason = $9, verified_by = $10, " +
        "updated_at = $12 WHERE id = $1 AND tenant_id = $2 RETURNING id",
      destinationParams(d)));
    return rows.length > 0;
  }

  // ---------- SEC-17 operation index ----------

  /** Claim one operation key; duplicate scope -> IDEMPOTENCY_CONFLICT. */
  async insertOperationKey(input: {
    tenantId: string; principal: string; operation: string;
    idempotencyKey: string; payloadHash: string; recordId: string;
  }): Promise<void> {
    await this.scoped(input.tenantId, (q) => q.query(
      "INSERT INTO wallet_idempotency_keys (tenant_id, principal, operation, " +
        "idempotency_key, payload_hash, record_id) VALUES ($1,$2,$3,$4,$5,$6)",
      [input.tenantId, input.principal, input.operation, input.idempotencyKey,
        input.payloadHash, input.recordId]));
  }

  // ---------- snapshot / hydrate ----------

  /**
   * Whole-tenant snapshot in WalletStore shape, indexes rebuilt with
   * the service's exact SEC-17 scope keys so replays after a restart
   * dedupe instead of double-posting.
   */
  async loadSnapshot(tenantId: string): Promise<{
    wallets: WalletAccount[]; transactions: LedgerTransaction[];
    topups: Topup[]; escrows: EscrowHold[]; payouts: Payout[];
    payoutDestinations: PayoutDestination[];
    idempotencyIndex: Map<string, string>;
    operationIndex: Map<string, { payloadHash: string; recordId: string }>;
  }> {
    return this.scoped(tenantId, async (q) => {
      const wallets = await q.query(
        `SELECT ${WALLET_COLS} FROM wallet_accounts WHERE tenant_id = $1 ` +
          "ORDER BY created_at, id", [tenantId]);
      const txs = await q.query(
        `SELECT ${TX_COLS} FROM wallet_ledger_transactions WHERE tenant_id = $1 ` +
          "ORDER BY created_at, id", [tenantId]);
      const entries = await q.query(
        `SELECT ${ENTRY_COLS} FROM wallet_ledger_entries WHERE tenant_id = $1 ` +
          "ORDER BY created_at, id", [tenantId]);
      const topups = await q.query(
        `SELECT ${TOPUP_COLS} FROM wallet_topups WHERE tenant_id = $1 ` +
          "ORDER BY created_at, id", [tenantId]);
      const escrows = await q.query(
        `SELECT ${ESCROW_COLS} FROM wallet_escrow_holds WHERE tenant_id = $1 ` +
          "ORDER BY created_at, id", [tenantId]);
      const payouts = await q.query(
        `SELECT ${PAYOUT_COLS} FROM wallet_payouts WHERE tenant_id = $1 ` +
          "ORDER BY created_at, id", [tenantId]);
      const destinations = await q.query(
        `SELECT ${DESTINATION_COLS} FROM wallet_payout_destinations ` +
          "WHERE tenant_id = $1 ORDER BY created_at, id", [tenantId]);
      const ops = await q.query(
        "SELECT tenant_id, principal, operation, idempotency_key, payload_hash, " +
          "record_id FROM wallet_idempotency_keys WHERE tenant_id = $1 " +
          "ORDER BY created_at, principal, operation, idempotency_key", [tenantId]);

      const byTx = new Map<string, LedgerEntry[]>();
      for (const row of entries.rows) {
        const entry = toEntry(row);
        const list = byTx.get(entry.transactionId) ?? [];
        list.push(entry);
        byTx.set(entry.transactionId, list);
      }
      const idempotencyIndex = new Map<string, string>();
      const transactions: LedgerTransaction[] = txs.rows.map((r: any) => {
        idempotencyIndex.set(
          walletScopeKey(r.tenant_id, r.idempotency_principal,
            r.idempotency_operation, r.idempotency_key), r.id);
        return freezeTransaction({
          id: r.id, tenantId: r.tenant_id, kind: r.kind,
          idempotencyKey: r.idempotency_key, payloadHash: r.payload_hash,
          entries: byTx.get(r.id) ?? [], externalRef: r.external_ref ?? null,
          reason: r.reason ?? null, reversesTransactionId: r.reverses_transaction_id ?? null,
          metadata: json(r.metadata) ?? {}, createdAt: iso(r.created_at),
        });
      });
      const operationIndex = new Map<string, { payloadHash: string; recordId: string }>();
      for (const r of ops.rows) {
        operationIndex.set(
          walletScopeKey(r.tenant_id, r.principal, r.operation, r.idempotency_key),
          { payloadHash: r.payload_hash, recordId: r.record_id });
      }
      return {
        wallets: wallets.rows.map(toWallet), transactions,
        topups: topups.rows.map(toTopup), escrows: escrows.rows.map(toEscrow),
        payouts: payouts.rows.map(toPayout),
        payoutDestinations: destinations.rows.map(toDestination),
        idempotencyIndex, operationIndex,
      };
    });
  }

  /** Load a ready-to-use in-memory WalletStore for WalletService. */
  async hydrate(tenantId: string, store: WalletStore = new InMemoryWalletStore()): Promise<WalletStore> {
    const snapshot = await this.loadSnapshot(tenantId);
    for (const w of snapshot.wallets) store.wallets.set(w.id, w);
    store.transactions.push(...snapshot.transactions);
    for (const t of snapshot.topups) store.topups.set(t.id, t);
    for (const e of snapshot.escrows) store.escrows.set(e.id, e);
    for (const p of snapshot.payouts) store.payouts.set(p.id, p);
    for (const d of snapshot.payoutDestinations) store.payoutDestinations.set(d.id, d);
    for (const [k, v] of snapshot.idempotencyIndex) store.idempotencyIndex.set(k, v);
    for (const [k, v] of snapshot.operationIndex) store.operationIndex.set(k, v);
    return store;
  }
}

export function createPostgresWalletStore(db: PostgresDbPort): PostgresWalletStore {
  return new PostgresWalletStore(db);
}

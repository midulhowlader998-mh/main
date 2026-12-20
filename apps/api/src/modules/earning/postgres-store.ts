import { DomainError } from "./errors.ts";
import { EarningService } from "./service.ts";
import { KillSwitch, type KillSwitchRecord } from "./kill-switch.ts";
import { createMemoryStore, type Deps, type EarningStore } from "./store.ts";
import type {
  AffiliateAccount,
  Coupon,
  Entitlement,
  LedgerEntry,
  Listing,
  Order,
  Payout,
  Refund,
  Review,
} from "./types.ts";

/**
 * PostgreSQL persistence for Earning over the packages/db adapter port.
 *
 * Host wiring (coordinator-owned):
 *   import { createPostgresAdapter } from ".../packages/db/src/index.js";
 *   const pg = new PostgresEarningStore(createPostgresAdapter({ env }));
 *   const service = await pg.hydrate();   // EarningService, restored
 * Requires migration 0001 applied.
 *
 * Honest scope: EarningService is synchronous over the in-memory
 * EarningStore, so this adapter is the durable layer beside it, NOT
 * a drop-in store: hydrate() loads a snapshot at boot (rebuilding
 * the affiliate and order/refund idempotency indexes) and the write
 * methods persist each record in the exact shapes the service
 * produces. Wave 18 Dev3 wired every service mutation through to
 * these writes in the live server
 * (server/money-content-write-through.js); no live PostgreSQL has
 * been exercised by the tests (recording fake
 * pool). Persisting rows moves no money: an order is 'paid' only
 * with the provider reference confirmPayment verified, a payout
 * 'paid' only with its provider proof -- the 0001 CHECKs repeat
 * both rules. The ledger is append-only here as in the schema:
 * insertLedgerEntry only INSERTs, and the single permitted
 * mutation (shortening available_at on receipt confirmation) is
 * shortenLedgerHold, conditional on actually shortening.
 *
 * Concurrency honesty (from 0001): coupon reservation must lock the
 * coupon row and payout balance checks must serialise per account
 * (advisory lock) inside the host transaction; the CHECKs are
 * backstops, not substitutes. This adapter does not pretend an
 * upsert alone makes those races safe.
 *
 * Isolation: platform-level marketplace, no tenant_id/RLS in 0001;
 * this adapter must only run on the service connection, never a
 * user-facing one (buyers have no route to confirm their own
 * payment). Times are epoch milliseconds in the service and
 * timestamptz in SQL. Money bigint columns come back from pg as
 * strings; converted with a safe-integer check, never rounded.
 */

export interface PostgresDbPort {
  query(text: string, params?: unknown[]): Promise<{ rows: any[]; rowCount: number }>;
  transaction<T>(fn: (tx: PostgresDbPort) => Promise<T>): Promise<T>;
}

const LISTING_COLS =
  "id, seller_id, slug, title, description, category, price_minor, " +
  "currency, affiliate_bps, status, review_note, rating_count, " +
  "rating_average, created_at, updated_at, published_at";
const COUPON_COLS =
  "id, seller_id, listing_id, code, kind, value, currency, " +
  "min_spend_minor, max_redemptions, reserved_count, redeemed_count, " +
  "starts_at, ends_at, active, created_at";
const AFFILIATE_COLS = "user_id, code, created_at";
const ORDER_COLS =
  "id, buyer_id, seller_id, listing_id, listing_title, currency, " +
  "list_price_minor, discount_minor, total_minor, platform_fee_minor, " +
  "affiliate_minor, seller_minor, affiliate_id, coupon_id, status, " +
  "refunded_minor, provider_ref, idempotency_key, created_at, expires_at, " +
  "paid_at, receipt_confirmed_at";
const ENTITLEMENT_COLS = "id, buyer_id, listing_id, order_id, granted_at, revoked_at";
const PAYOUT_COLS =
  "id, user_id, amount_minor, currency, destination_ref, status, " +
  "provider_ref, decision_note, created_at, decided_at, paid_at";
const LEDGER_COLS =
  "id, account_id, type, amount_minor, currency, order_id, payout_id, " +
  "available_at, created_at, note";
const REFUND_COLS =
  "id, order_id, amount_minor, reason, actor_id, idempotency_key, created_at";
const REVIEW_COLS =
  "id, order_id, listing_id, buyer_id, seller_id, rating, text, " +
  "seller_reply, visible, created_at, updated_at";

function ms(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  return new Date(value as string).getTime();
}
function msOpt(value: unknown): number | null {
  return value === null || value === undefined ? null : ms(value);
}
function ts(value: number): string {
  return new Date(value).toISOString();
}
function tsOpt(value: number | null): string | null {
  return value === null || value === undefined ? null : ts(value);
}
function num(value: unknown, field: string): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(n)) {
    throw new Error(`earning ${field} is not a safe integer: ${String(value)}`);
  }
  return n;
}
function numOpt(value: unknown, field: string): number | null {
  return value === null || value === undefined ? null : num(value, field);
}
const placeholders = (n: number): string =>
  Array.from({ length: n }, (_, i) => `$${i + 1}`).join(",");

function toListing(r: any): Listing {
  return {
    id: r.id, sellerId: r.seller_id, slug: r.slug, title: r.title,
    description: r.description, category: r.category,
    priceMinor: num(r.price_minor, "price_minor"), currency: r.currency,
    affiliateBps: num(r.affiliate_bps, "affiliate_bps"), status: r.status,
    reviewNote: r.review_note, ratingCount: num(r.rating_count, "rating_count"),
    ratingAverage: Number(r.rating_average),
    createdAt: ms(r.created_at), updatedAt: ms(r.updated_at),
    publishedAt: msOpt(r.published_at),
  };
}
function listingParams(l: Listing): unknown[] {
  return [l.id, l.sellerId, l.slug, l.title, l.description, l.category,
    l.priceMinor, l.currency, l.affiliateBps, l.status, l.reviewNote,
    l.ratingCount, l.ratingAverage, ts(l.createdAt), ts(l.updatedAt),
    tsOpt(l.publishedAt)];
}
function toCoupon(r: any): Coupon {
  return {
    id: r.id, sellerId: r.seller_id, listingId: r.listing_id ?? null,
    code: r.code, kind: r.kind, value: num(r.value, "value"),
    currency: r.currency, minSpendMinor: num(r.min_spend_minor, "min_spend_minor"),
    maxRedemptions: numOpt(r.max_redemptions, "max_redemptions"),
    reservedCount: num(r.reserved_count, "reserved_count"),
    redeemedCount: num(r.redeemed_count, "redeemed_count"),
    startsAt: ms(r.starts_at), endsAt: ms(r.ends_at),
    active: Boolean(r.active), createdAt: ms(r.created_at),
  };
}
function couponParams(c: Coupon): unknown[] {
  return [c.id, c.sellerId, c.listingId ?? null, c.code, c.kind, c.value,
    c.currency, c.minSpendMinor, c.maxRedemptions ?? null, c.reservedCount,
    c.redeemedCount, ts(c.startsAt), ts(c.endsAt), Boolean(c.active),
    ts(c.createdAt)];
}
function toAffiliate(r: any): AffiliateAccount {
  return { userId: r.user_id, code: r.code, createdAt: ms(r.created_at) };
}
function toOrder(r: any): Order {
  return {
    id: r.id, buyerId: r.buyer_id, sellerId: r.seller_id,
    listingId: r.listing_id, listingTitle: r.listing_title,
    currency: r.currency,
    listPriceMinor: num(r.list_price_minor, "list_price_minor"),
    discountMinor: num(r.discount_minor, "discount_minor"),
    totalMinor: num(r.total_minor, "total_minor"),
    platformFeeMinor: num(r.platform_fee_minor, "platform_fee_minor"),
    affiliateMinor: num(r.affiliate_minor, "affiliate_minor"),
    sellerMinor: num(r.seller_minor, "seller_minor"),
    affiliateId: r.affiliate_id ?? null, couponId: r.coupon_id ?? null,
    status: r.status, refundedMinor: num(r.refunded_minor, "refunded_minor"),
    providerRef: r.provider_ref ?? null, idempotencyKey: r.idempotency_key,
    createdAt: ms(r.created_at), expiresAt: ms(r.expires_at),
    paidAt: msOpt(r.paid_at), receiptConfirmedAt: msOpt(r.receipt_confirmed_at),
  };
}
function orderParams(o: Order): unknown[] {
  return [o.id, o.buyerId, o.sellerId, o.listingId, o.listingTitle,
    o.currency, o.listPriceMinor, o.discountMinor, o.totalMinor,
    o.platformFeeMinor, o.affiliateMinor, o.sellerMinor,
    o.affiliateId ?? null, o.couponId ?? null, o.status, o.refundedMinor,
    o.providerRef ?? null, o.idempotencyKey, ts(o.createdAt), ts(o.expiresAt),
    tsOpt(o.paidAt), tsOpt(o.receiptConfirmedAt)];
}
function toEntitlement(r: any): Entitlement {
  return {
    id: r.id, buyerId: r.buyer_id, listingId: r.listing_id,
    orderId: r.order_id, grantedAt: ms(r.granted_at),
    revokedAt: msOpt(r.revoked_at),
  };
}
function toPayout(r: any): Payout {
  return {
    id: r.id, userId: r.user_id,
    amountMinor: num(r.amount_minor, "amount_minor"), currency: r.currency,
    destinationRef: r.destination_ref, status: r.status,
    providerRef: r.provider_ref ?? null, decisionNote: r.decision_note,
    createdAt: ms(r.created_at), decidedAt: msOpt(r.decided_at),
    paidAt: msOpt(r.paid_at),
  };
}
function payoutParams(p: Payout): unknown[] {
  return [p.id, p.userId, p.amountMinor, p.currency, p.destinationRef,
    p.status, p.providerRef ?? null, p.decisionNote, ts(p.createdAt),
    tsOpt(p.decidedAt), tsOpt(p.paidAt)];
}
function toLedgerEntry(r: any): LedgerEntry {
  return {
    id: r.id, accountId: r.account_id, type: r.type,
    amountMinor: num(r.amount_minor, "amount_minor"), currency: r.currency,
    orderId: r.order_id ?? null, payoutId: r.payout_id ?? null,
    availableAt: ms(r.available_at), createdAt: ms(r.created_at),
    note: r.note,
  };
}
function ledgerParams(e: LedgerEntry): unknown[] {
  return [e.id, e.accountId, e.type, e.amountMinor, e.currency,
    e.orderId ?? null, e.payoutId ?? null, ts(e.availableAt),
    ts(e.createdAt), e.note];
}
function toRefund(r: any): Refund {
  return {
    id: r.id, orderId: r.order_id,
    amountMinor: num(r.amount_minor, "amount_minor"), reason: r.reason,
    actorId: r.actor_id, idempotencyKey: r.idempotency_key,
    createdAt: ms(r.created_at),
  };
}
function toReview(r: any): Review {
  return {
    id: r.id, orderId: r.order_id, listingId: r.listing_id,
    buyerId: r.buyer_id, sellerId: r.seller_id,
    rating: num(r.rating, "rating"), text: r.text,
    sellerReply: r.seller_reply, visible: Boolean(r.visible),
    createdAt: ms(r.created_at), updatedAt: ms(r.updated_at),
  };
}
function reviewParams(r: Review): unknown[] {
  return [r.id, r.orderId, r.listingId, r.buyerId, r.sellerId, r.rating,
    r.text, r.sellerReply, Boolean(r.visible), ts(r.createdAt),
    ts(r.updatedAt)];
}

function mapDbError(err: unknown): DomainError | null {
  if (err instanceof DomainError) return err;
  const cause = (err as any)?.cause ?? err;
  if (cause?.code === "23505") {
    const constraint = String(cause.constraint ?? "");
    if (constraint.includes("reviews") && constraint.includes("order")) {
      return new DomainError("ALREADY_REVIEWED",
        "this order already has a review", "এই অর্ডারের রিভিউ ইতিমধ্যে আছে");
    }
    return new DomainError("CONFLICT",
      `unique constraint violated (${constraint || "unknown"}); re-read and retry`,
      "তথ্য দ্বন্দ্ব; আবার পড়ে চেষ্টা করুন");
  }
  return null;
}

export class PostgresEarningStore {
  readonly db: PostgresDbPort;

  constructor(db: PostgresDbPort) {
    if (!db || typeof db.query !== "function" ||
        typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresEarningStore needs a packages/db adapter ({ query, transaction })");
    }
    this.db = db;
  }

  async #run<T>(fn: (q: PostgresDbPort) => Promise<T>): Promise<T> {
    try { return await fn(this.db); }
    catch (err) { throw mapDbError(err) ?? err; }
  }

  async #upsert(
    q: PostgresDbPort, table: string, cols: string, params: unknown[],
    conflict = "id",
  ): Promise<void> {
    const list = cols.split(", ");
    const sets = list.slice(1).map((c) => `${c} = EXCLUDED.${c}`).join(", ");
    await q.query(
      `INSERT INTO ${table} (${cols}) VALUES (${placeholders(list.length)}) ` +
        `ON CONFLICT (${conflict}) DO UPDATE SET ${sets}`,
      params);
  }

  async upsertListing(listing: Listing): Promise<Listing> {
    return this.#run(async (q) => {
      await this.#upsert(q, "earning_listings", LISTING_COLS, listingParams(listing));
      return structuredClone(listing);
    });
  }

  async upsertCoupon(coupon: Coupon): Promise<Coupon> {
    return this.#run(async (q) => {
      await this.#upsert(q, "earning_coupons", COUPON_COLS, couponParams(coupon));
      return structuredClone(coupon);
    });
  }

  async upsertAffiliate(account: AffiliateAccount): Promise<AffiliateAccount> {
    return this.#run(async (q) => {
      await this.#upsert(q, "earning_affiliate_accounts", AFFILIATE_COLS,
        [account.userId, account.code, ts(account.createdAt)], "user_id");
      return structuredClone(account);
    });
  }

  /**
   * First checkout insert exactly once per (buyer, idempotencyKey):
   * a replay returns the stored order instead of double-charging.
   * Later state changes go through upsertOrder.
   */
  async insertOrder(order: Order): Promise<Order & { duplicate: boolean }> {
    return this.#run(async (q) => {
      const { rows } = await q.query(
        `INSERT INTO earning_orders (${ORDER_COLS}) ` +
          `VALUES (${placeholders(22)}) ` +
          "ON CONFLICT (buyer_id, idempotency_key) DO NOTHING " +
          `RETURNING ${ORDER_COLS}`,
        orderParams(order));
      if (rows.length) return { ...toOrder(rows[0]), duplicate: false };
      const existing = await q.query(
        `SELECT ${ORDER_COLS} FROM earning_orders ` +
          "WHERE buyer_id = $1 AND idempotency_key = $2",
        [order.buyerId, order.idempotencyKey]);
      const stored = toOrder(existing.rows[0]);
      if (stored.listingId !== order.listingId ||
          stored.totalMinor !== order.totalMinor) {
        throw new DomainError("CONFLICT",
          "idempotencyKey already used for a different order",
          "এই idempotency key অন্য অর্ডারে ব্যবহৃত হয়েছে");
      }
      return { ...stored, duplicate: true };
    });
  }

  async upsertOrder(order: Order): Promise<Order> {
    return this.#run(async (q) => {
      await this.#upsert(q, "earning_orders", ORDER_COLS, orderParams(order));
      return structuredClone(order);
    });
  }

  async upsertEntitlement(entitlement: Entitlement): Promise<Entitlement> {
    return this.#run(async (q) => {
      await this.#upsert(q, "earning_entitlements", ENTITLEMENT_COLS,
        [entitlement.id, entitlement.buyerId, entitlement.listingId,
          entitlement.orderId, ts(entitlement.grantedAt),
          tsOpt(entitlement.revokedAt)]);
      return structuredClone(entitlement);
    });
  }

  async upsertPayout(payout: Payout): Promise<Payout> {
    return this.#run(async (q) => {
      await this.#upsert(q, "earning_payouts", PAYOUT_COLS, payoutParams(payout));
      return structuredClone(payout);
    });
  }

  /** Append-only: insert once; replaying the same id is a duplicate. */
  async insertLedgerEntry(
    entry: LedgerEntry,
  ): Promise<LedgerEntry & { duplicate: boolean }> {
    return this.#run(async (q) => {
      const { rows } = await q.query(
        `INSERT INTO earning_ledger_entries (${LEDGER_COLS}) ` +
          `VALUES (${placeholders(10)}) ` +
          `ON CONFLICT (id) DO NOTHING RETURNING ${LEDGER_COLS}`,
        ledgerParams(entry));
      if (rows.length) return { ...toLedgerEntry(rows[0]), duplicate: false };
      return { ...structuredClone(entry), duplicate: true };
    });
  }

  /**
   * The ledger's single permitted mutation: shorten available_at
   * (receipt confirmation ends the hold early). Conditional in SQL
   * so a hold can never be lengthened through this path; returns
   * false when the entry is absent or already released earlier.
   */
  async shortenLedgerHold(entryId: string, availableAt: number): Promise<boolean> {
    return this.#run(async (q) => {
      const { rows } = await q.query(
        "UPDATE earning_ledger_entries SET available_at = $2 " +
          "WHERE id = $1 AND available_at > $2 RETURNING id",
        [entryId, ts(availableAt)]);
      return rows.length > 0;
    });
  }

  /** Refund exactly once per (order, idempotencyKey); replay returns it. */
  async insertRefund(refund: Refund): Promise<Refund & { duplicate: boolean }> {
    return this.#run(async (q) => {
      const { rows } = await q.query(
        `INSERT INTO earning_refunds (${REFUND_COLS}) ` +
          `VALUES (${placeholders(7)}) ` +
          "ON CONFLICT (order_id, idempotency_key) DO NOTHING " +
          `RETURNING ${REFUND_COLS}`,
        [refund.id, refund.orderId, refund.amountMinor, refund.reason,
          refund.actorId, refund.idempotencyKey, ts(refund.createdAt)]);
      if (rows.length) return { ...toRefund(rows[0]), duplicate: false };
      const existing = await q.query(
        `SELECT ${REFUND_COLS} FROM earning_refunds ` +
          "WHERE order_id = $1 AND idempotency_key = $2",
        [refund.orderId, refund.idempotencyKey]);
      const stored = toRefund(existing.rows[0]);
      if (stored.amountMinor !== refund.amountMinor) {
        throw new DomainError("CONFLICT",
          "idempotencyKey already used for a different refund amount",
          "এই idempotency key অন্য পরিমাণের রিফান্ডে ব্যবহৃত হয়েছে");
      }
      return { ...stored, duplicate: true };
    });
  }

  async upsertReview(review: Review): Promise<Review> {
    return this.#run(async (q) => {
      await this.#upsert(q, "earning_reviews", REVIEW_COLS, reviewParams(review));
      return structuredClone(review);
    });
  }

  // ---------- snapshot / hydrate ----------

  // ---- kill switch (0002; deny-all RLS, service connection only) ----

  async setKillSwitchFlag(record: KillSwitchRecord): Promise<KillSwitchRecord> {
    return this.#run(async (q) => {
      await q.query(
        "INSERT INTO earning_kill_switch_history " +
          "(flag, value, actor_id, reason, created_at) VALUES ($1,$2,$3,$4,$5)",
        [record.flag, Boolean(record.value), record.by,
          record.reason ?? null, record.at]);
      return { ...record };
    });
  }

  async loadKillSwitchHistory(): Promise<KillSwitchRecord[]> {
    return this.#run(async (q) => {
      const { rows } = await q.query(
        "SELECT flag, value, actor_id, reason, created_at " +
          "FROM earning_kill_switch_history ORDER BY id");
      return rows.map((r: any) => ({
        flag: r.flag, value: r.value, by: r.actor_id,
        reason: r.reason ?? null,
        at: r.created_at instanceof Date
          ? r.created_at.toISOString() : String(r.created_at),
      }));
    });
  }

  /** KillSwitch with persisted flags replayed (latest per flag wins). */
  async hydrateKillSwitch(): Promise<KillSwitch> {
    const killSwitch = new KillSwitch();
    killSwitch.restoreHistory(await this.loadKillSwitchHistory());
    return killSwitch;
  }

  async loadSnapshot(): Promise<{
    listings: Listing[]; coupons: Coupon[]; orders: Order[];
    entitlements: Entitlement[]; ledger: LedgerEntry[]; payouts: Payout[];
    affiliates: AffiliateAccount[]; reviews: Review[]; refunds: Refund[];
  }> {
    return this.#run(async (q) => {
      const listings = await q.query(
        `SELECT ${LISTING_COLS} FROM earning_listings ORDER BY created_at, id`);
      const coupons = await q.query(
        `SELECT ${COUPON_COLS} FROM earning_coupons ORDER BY created_at, id`);
      const affiliates = await q.query(
        `SELECT ${AFFILIATE_COLS} FROM earning_affiliate_accounts ORDER BY created_at, user_id`);
      const orders = await q.query(
        `SELECT ${ORDER_COLS} FROM earning_orders ORDER BY created_at, id`);
      const entitlements = await q.query(
        `SELECT ${ENTITLEMENT_COLS} FROM earning_entitlements ORDER BY granted_at, id`);
      const payouts = await q.query(
        `SELECT ${PAYOUT_COLS} FROM earning_payouts ORDER BY created_at, id`);
      const ledger = await q.query(
        `SELECT ${LEDGER_COLS} FROM earning_ledger_entries ORDER BY created_at, id`);
      const refunds = await q.query(
        `SELECT ${REFUND_COLS} FROM earning_refunds ORDER BY created_at, id`);
      const reviews = await q.query(
        `SELECT ${REVIEW_COLS} FROM earning_reviews ORDER BY created_at, id`);
      return {
        listings: listings.rows.map(toListing),
        coupons: coupons.rows.map(toCoupon),
        orders: orders.rows.map(toOrder),
        entitlements: entitlements.rows.map(toEntitlement),
        ledger: ledger.rows.map(toLedgerEntry),
        payouts: payouts.rows.map(toPayout),
        affiliates: affiliates.rows.map(toAffiliate),
        reviews: reviews.rows.map(toReview),
        refunds: refunds.rows.map(toRefund),
      };
    });
  }

  /** Load a ready-to-use EarningService (deps overrides pass through). */
  async hydrate(overrides: Partial<Deps> & { killSwitch?: KillSwitch } = {}): Promise<EarningService> {
    const snapshot = await this.loadSnapshot();
    const store: EarningStore = overrides.store ?? createMemoryStore();
    for (const l of snapshot.listings) store.listings.set(l.id, l);
    for (const c of snapshot.coupons) store.coupons.set(c.id, c);
    for (const o of snapshot.orders) {
      store.orders.set(o.id, o);
      store.orderIdempotency.set(`${o.buyerId}:${o.idempotencyKey}`, o.id);
    }
    for (const e of snapshot.entitlements) store.entitlements.set(e.id, e);
    store.ledger.push(...snapshot.ledger);
    for (const p of snapshot.payouts) store.payouts.set(p.id, p);
    for (const a of snapshot.affiliates) {
      store.affiliatesByCode.set(a.code, a);
      store.affiliatesByUser.set(a.userId, a);
    }
    for (const r of snapshot.reviews) store.reviews.set(r.id, r);
    for (const r of snapshot.refunds) {
      store.refunds.set(r.id, r);
      store.refundIdempotency.set(`${r.orderId}:${r.idempotencyKey}`, r.id);
    }
    const killSwitch = overrides.killSwitch ?? await this.hydrateKillSwitch();
    return new EarningService({ ...overrides, store, killSwitch });
  }
}

export function createPostgresEarningStore(db: PostgresDbPort): PostgresEarningStore {
  return new PostgresEarningStore(db);
}

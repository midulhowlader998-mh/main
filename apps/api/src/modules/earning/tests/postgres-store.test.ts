import { test } from "node:test";
import assert from "node:assert/strict";
// Real packages/db adapter over a recording fake pool: transaction
// framing and DbError wrapping are genuine, only the server is
// scripted. No live PostgreSQL is claimed.
// @ts-ignore -- JS package, no types
import { createPostgresAdapter } from "../../../../../../packages/db/src/index.js";
import { PostgresEarningStore } from "../postgres-store.ts";
import type { LedgerEntry, Order } from "../types.ts";

type ScriptEntry = { match: string; rows?: any[]; error?: any };

function fakeStore(script: ScriptEntry[]) {
  const calls: { sql: string; params: unknown[] }[] = [];
  const queue = [...script];
  async function query(text: string, params: unknown[] = []) {
    calls.push({ sql: text, params });
    const maxPlaceholder = Math.max(0, ...[...text.matchAll(/\$(\d+)/g)].map((m) => Number(m[1])));
    assert.equal(params.length, maxPlaceholder,
      `placeholder count ${maxPlaceholder} != params ${params.length}: ${text}`);
    if (["BEGIN", "COMMIT", "ROLLBACK"].includes(text.trim())) {
      return { rows: [], rowCount: 0 };
    }
    const entry = queue.shift();
    assert.ok(entry, `unscripted statement: ${text}`);
    assert.ok(text.includes(entry.match),
      `expected statement containing ${JSON.stringify(entry.match)}, got: ${text}`);
    if (entry.error) throw entry.error;
    return { rows: entry.rows ?? [], rowCount: (entry.rows ?? []).length };
  }
  const pool = {
    query,
    async connect() { return { query, release() {} }; },
    async end() {},
  };
  const store = new PostgresEarningStore(createPostgresAdapter({ pool }) as any);
  return { store, calls, queue };
}

const NOW = Date.parse("2026-12-20T10:00:00.000Z");
const order: Order = {
  id: "order_1", buyerId: "buyer_1", sellerId: "seller_1",
  listingId: "listing_1", listingTitle: "Bangla course", currency: "BDT",
  listPriceMinor: 10000, discountMinor: 0, totalMinor: 10000,
  platformFeeMinor: 1000, affiliateMinor: 0, sellerMinor: 9000,
  affiliateId: null, couponId: null, status: "paid", refundedMinor: 0,
  providerRef: "pay_1", idempotencyKey: "checkout-1",
  createdAt: NOW, expiresAt: NOW + 1800000, paidAt: NOW,
  receiptConfirmedAt: null,
};
const orderRow = {
  id: "order_1", buyer_id: "buyer_1", seller_id: "seller_1",
  listing_id: "listing_1", listing_title: "Bangla course", currency: "BDT",
  list_price_minor: "10000", discount_minor: "0", total_minor: "10000",
  platform_fee_minor: "1000", affiliate_minor: "0", seller_minor: "9000",
  affiliate_id: null, coupon_id: null, status: "paid", refunded_minor: "0",
  provider_ref: "pay_1", idempotency_key: "checkout-1",
  created_at: new Date(NOW), expires_at: new Date(NOW + 1800000),
  paid_at: new Date(NOW), receipt_confirmed_at: null,
};
const ledgerEntry: LedgerEntry = {
  id: "ledger_1", accountId: "seller_1", type: "sale_credit",
  amountMinor: 9000, currency: "BDT", orderId: "order_1", payoutId: null,
  availableAt: NOW, createdAt: NOW, note: "sale",
};
const ledgerRow = {
  id: "ledger_1", account_id: "seller_1", type: "sale_credit",
  amount_minor: "9000", currency: "BDT", order_id: "order_1",
  payout_id: null, available_at: new Date(NOW),
  created_at: new Date(NOW), note: "sale",
};

test("constructor refuses a missing packages/db adapter", () => {
  assert.throws(() => new PostgresEarningStore(null as any), TypeError);
  assert.throws(() => new PostgresEarningStore({} as any), TypeError);
});

test("insertOrder replay returns stored order; disagreeing replay conflicts", async () => {
  const { store } = fakeStore([
    { match: "INSERT INTO earning_orders", rows: [orderRow] },
    { match: "INSERT INTO earning_orders", rows: [] },
    { match: "FROM earning_orders WHERE buyer_id", rows: [orderRow] },
    { match: "INSERT INTO earning_orders", rows: [] },
    { match: "FROM earning_orders WHERE buyer_id", rows: [orderRow] },
  ]);
  assert.deepEqual(await store.insertOrder(order), { ...order, duplicate: false });
  assert.deepEqual(await store.insertOrder({ ...order, id: "order_9" }),
    { ...order, duplicate: true }); // never double-charges
  await assert.rejects(store.insertOrder({ ...order, totalMinor: 5 }),
    (err: any) => err.code === "CONFLICT");
});

test("ledger is append-only; hold shortening is conditional", async () => {
  const { store, calls } = fakeStore([
    { match: "INSERT INTO earning_ledger_entries", rows: [ledgerRow] },
    { match: "INSERT INTO earning_ledger_entries", rows: [] },
    { match: "UPDATE earning_ledger_entries SET available_at",
      rows: [{ id: "ledger_1" }] },
    { match: "UPDATE earning_ledger_entries SET available_at", rows: [] },
  ]);
  assert.deepEqual(await store.insertLedgerEntry(ledgerEntry),
    { ...ledgerEntry, duplicate: false });
  assert.deepEqual(await store.insertLedgerEntry(ledgerEntry),
    { ...ledgerEntry, duplicate: true });
  assert.equal(await store.shortenLedgerHold("ledger_1", NOW - 1000), true);
  assert.equal(await store.shortenLedgerHold("ledger_1", NOW + 1000), false);
  const update = calls.find((c) => c.sql.includes("UPDATE earning_ledger_entries"));
  assert.match(update!.sql, /available_at > \$2/); // can never lengthen
});

test("hydrate: catalog, entitlement and balance derive from restored rows", async () => {
  const listingRow = {
    id: "listing_1", seller_id: "seller_1", slug: "bangla-course",
    title: "Bangla course", description: "", category: "course",
    price_minor: "10000", currency: "BDT", affiliate_bps: 0,
    status: "published", review_note: "", rating_count: 0,
    rating_average: "0.00", created_at: new Date(NOW),
    updated_at: new Date(NOW), published_at: new Date(NOW),
  };
  const { store, queue } = fakeStore([
    { match: "FROM earning_listings ORDER BY", rows: [listingRow] },
    { match: "FROM earning_coupons ORDER BY", rows: [] },
    { match: "FROM earning_affiliate_accounts ORDER BY", rows: [] },
    { match: "FROM earning_orders ORDER BY", rows: [orderRow] },
    { match: "FROM earning_entitlements ORDER BY", rows: [{
      id: "ent_1", buyer_id: "buyer_1", listing_id: "listing_1",
      order_id: "order_1", granted_at: new Date(NOW), revoked_at: null,
    }] },
    { match: "FROM earning_payouts ORDER BY", rows: [] },
    { match: "FROM earning_ledger_entries ORDER BY", rows: [ledgerRow] },
    { match: "FROM earning_refunds ORDER BY", rows: [] },
    { match: "FROM earning_reviews ORDER BY", rows: [] },
    { match: "FROM earning_kill_switch_history ORDER BY", rows: [
      { flag: "orders", value: false, actor_id: "ops-1",
        reason: "gateway incident", created_at: new Date(NOW) }] },
  ]);
  const service = await store.hydrate({ now: () => NOW });
  assert.equal(queue.length, 0);
  assert.equal(service.killSwitch.flags.orders, false,
    "kill-switch history replayed on hydrate");
  assert.equal(service.getListingBySlug("bangla-course").priceMinor, 10000);
  assert.equal(service.hasEntitlement("buyer_1", "listing_1"), true);
  // Balance derives from the ledger row (hold already elapsed).
  assert.deepEqual(service.balanceOf("seller_1", "BDT"),
    { currency: "BDT", availableMinor: 9000, pendingMinor: 0 });
  // Idempotency index rebuilt: checkout replay is the same order.
  assert.equal(
    service.deps.store.orderIdempotency.get("buyer_1:checkout-1"), "order_1");
});

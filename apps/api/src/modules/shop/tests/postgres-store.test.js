import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
// Real packages/db adapter over a recording fake pool: transaction
// framing and DbError wrapping are genuine, only the server is
// scripted. No live PostgreSQL is claimed.
import { createPostgresAdapter } from "../../../../../../packages/db/src/index.js";
import { PostgresShopStore, checkoutFingerprint } from "../postgres-store.js";

function fakeStore(script) {
  const calls = [];
  const queue = [...script];
  async function query(text, params = []) {
    calls.push({ sql: text, params });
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
  return { store: new PostgresShopStore(createPostgresAdapter({ pool })), calls, queue };
}

const pgError = (code, constraint) =>
  Object.assign(new Error(`duplicate key ${constraint}`), { code, constraint });

const NOW = "2026-12-20T00:00:00.000Z";
const shop = {
  id: "shop_1", ownerId: "seller_1", name: "Green Books", slug: "green-books",
  description: null, status: "active", suspendedReason: null,
  createdAt: NOW, updatedAt: NOW,
};
const shopRow = {
  id: "shop_1", owner_id: "seller_1", name: "Green Books", slug: "green-books",
  description: null, status: "active", suspended_reason: null,
  created_at: new Date(NOW), updated_at: NOW,
};
const product = {
  id: "prod_1", shopId: "shop_1", sellerId: "seller_1", title: "Bangla Grammar",
  description: null, kind: "ebook", deliveryType: "download", assetRef: "file_1",
  priceMinor: 5000, currency: "BDT", licenseStock: null, reservedStock: 1,
  status: "published", saleStartsAt: null, saleEndsAt: null,
  createdAt: NOW, updatedAt: NOW,
};
const productRow = {
  id: "prod_1", shop_id: "shop_1", seller_id: "seller_1", title: "Bangla Grammar",
  description: null, kind: "ebook", delivery_type: "download", asset_ref: "file_1",
  price_minor: "5000", currency: "BDT", license_stock: null, reserved_stock: "1",
  status: "published", sale_starts_at: null, sale_ends_at: null,
  created_at: NOW, updated_at: NOW,
};
const items = [{
  productId: "prod_1", title: "Bangla Grammar", kind: "ebook",
  deliveryType: "download", assetRef: "file_1", qty: 1,
  unitPriceMinor: 5000, lineMinor: 5000,
}];
const order = {
  id: "ord_1", shopId: "shop_1", sellerId: "seller_1", buyerId: "buyer_1",
  items, currency: "BDT", totalMinor: 5000, refundedMinor: 0, status: "delivered",
  escrow: { status: "held", grossMinor: 5000, feeMinor: 500, sellerNetMinor: 4500,
    heldMinor: 5000, releasedMinor: 0, refundedMinor: 0,
    releaseDueAt: "2026-12-27T00:00:00.000Z", releasedAt: null },
  paymentRef: "payref_1", paidAt: NOW, deliveredAt: NOW, buyerConfirmedAt: null,
  dispute: null, expiresAt: "2026-12-20T00:30:00.000Z", createdAt: NOW, updatedAt: NOW,
};
const orderRow = {
  id: "ord_1", shop_id: "shop_1", seller_id: "seller_1", buyer_id: "buyer_1",
  items, currency: "BDT", total_minor: "5000", refunded_minor: "0",
  status: "delivered", escrow_status: "held", escrow_gross_minor: "5000",
  escrow_fee_minor: "500", escrow_seller_net_minor: "4500",
  escrow_held_minor: "5000", escrow_released_minor: "0", escrow_refunded_minor: "0",
  release_due_at: "2026-12-27T00:00:00.000Z", released_at: null,
  payment_ref: "payref_1", paid_at: NOW, delivered_at: NOW,
  buyer_confirmed_at: null, dispute: null,
  expires_at: "2026-12-20T00:30:00.000Z", created_at: NOW, updated_at: NOW,
};
const licenseHash = createHash("sha256").update("KEY-1234").digest("hex");
const entitlement = {
  id: "ent_1", orderId: "ord_1", productId: "prod_1", buyerId: "buyer_1",
  deliveryType: "license_key", assetRef: null, licenseKeyHash: licenseHash,
  status: "active", grantedAt: NOW, revokedAt: null,
};
const entitlementRow = {
  id: "ent_1", order_id: "ord_1", product_id: "prod_1", buyer_id: "buyer_1",
  delivery_type: "license_key", asset_ref: null, license_key_hash: licenseHash,
  status: "active", granted_at: NOW, revoked_at: null,
};
const refund = {
  id: "ref_1", orderId: "ord_1", buyerId: "buyer_1", sellerId: "seller_1",
  amountMinor: 1000, currency: "BDT", reason: "wrong file", status: "requested",
  requestedBy: "buyer_1", approvedBy: null, decidedAt: null, refundRef: null,
  processedAt: null, createdAt: NOW, updatedAt: NOW,
};
const refundRow = {
  id: "ref_1", order_id: "ord_1", buyer_id: "buyer_1", seller_id: "seller_1",
  amount_minor: "1000", currency: "BDT", reason: "wrong file", status: "requested",
  requested_by: "buyer_1", approved_by: null, decision_reason: null,
  failure_reason: null, refund_ref: null, decided_at: null, processed_at: null,
  created_at: NOW, updated_at: NOW,
};
const ledgerEntry = {
  id: "led_1", account: "escrow", type: "escrow_held", amountMinor: 5000,
  currency: "BDT", orderId: "ord_1", ref: "payref_1", at: NOW,
};
const ledgerRow = {
  id: "led_1", account: "escrow", type: "escrow_held", amount_minor: "5000",
  currency: "BDT", order_id: "ord_1", ref: "payref_1", created_at: NOW,
};

test("constructor refuses a missing packages/db adapter", () => {
  assert.throws(() => new PostgresShopStore(null), TypeError);
  assert.throws(() => new PostgresShopStore({}), TypeError);
});

test("shop/product/order/entitlement/refund/ledger round-trip exact shapes", async () => {
  const { store, calls, queue } = fakeStore([
    { match: "INSERT INTO shop_shops", rows: [shopRow] },
    { match: "UPDATE shop_shops", rows: [{ id: "shop_1" }] },
    { match: "INSERT INTO shop_products", rows: [productRow] },
    { match: "UPDATE shop_products", rows: [] },
    { match: "INSERT INTO shop_orders", rows: [orderRow] },
    { match: "UPDATE shop_orders", rows: [{ id: "ord_1" }] },
    { match: "INSERT INTO shop_entitlements", rows: [entitlementRow] },
    { match: "UPDATE shop_entitlements", rows: [{ id: "ent_1" }] },
    { match: "INSERT INTO shop_refunds", rows: [refundRow] },
    { match: "UPDATE shop_refunds", rows: [{ id: "ref_1" }] },
    { match: "INSERT INTO shop_ledger", rows: [ledgerRow] },
    { match: "INSERT INTO shop_audit" },
  ]);
  assert.deepEqual(await store.insertShop(shop), shop);
  assert.equal(await store.updateShop(shop), true);
  assert.deepEqual(await store.insertProduct(product), product);
  assert.equal(await store.updateProduct(product), false);
  assert.deepEqual(await store.insertOrder(order, { idempotencyKey: "key-chk-1" }), order);
  assert.equal(await store.updateOrder(order), true);
  assert.deepEqual(await store.insertEntitlement(entitlement), entitlement);
  assert.equal(await store.updateEntitlement(entitlement), true);
  // decisionReason/failureReason stay absent until set (service shape).
  assert.deepEqual(await store.insertRefund(refund), refund);
  assert.equal(await store.updateRefund(refund), true);
  assert.deepEqual(await store.appendLedger(ledgerEntry), ledgerEntry);
  await store.appendAudit({ id: "audit_1", actorId: "buyer_1",
    action: "order.checkout_created", entityKind: "order", entityId: "ord_1",
    detail: { totalMinor: 5000 }, at: NOW });
  assert.equal(queue.length, 0);
  const orderInsert = calls.find((c) => c.sql.includes("INSERT INTO shop_orders"));
  assert.ok(orderInsert.params.includes("key-chk-1"));
  // License plaintext never reaches SQL, only its hash.
  assert.ok(!calls.some((c) => c.params.includes("KEY-1234")));
});

test("insertOrder without the buyer's key is refused before any SQL", async () => {
  const { store, calls } = fakeStore([]);
  await assert.rejects(store.insertOrder(order, {}),
    (err) => err.code === "VALIDATION");
  assert.equal(calls.length, 0);
});

test("DB backstops map to shop errors (slug, checkout key, payment/refund refs)", async () => {
  const { store } = fakeStore([
    { match: "INSERT INTO shop_shops",
      error: pgError("23505", "shop_shops_slug_live_idx") },
    { match: "INSERT INTO shop_orders",
      error: pgError("23505", "shop_orders_buyer_id_idempotency_key_key") },
    { match: "UPDATE shop_orders",
      error: pgError("23505", "shop_orders_payment_ref_key") },
    { match: "UPDATE shop_refunds",
      error: pgError("23505", "shop_refunds_refund_ref_key") },
  ]);
  await assert.rejects(store.insertShop(shop), (err) => err.code === "SLUG_TAKEN");
  await assert.rejects(store.insertOrder(order, { idempotencyKey: "k" }),
    (err) => err.code === "IDEMPOTENCY_CONFLICT");
  await assert.rejects(store.updateOrder(order),
    (err) => err.code === "PAYMENT_REF_CONFLICT");
  await assert.rejects(store.updateRefund(refund),
    (err) => err.code === "REFUND_REF_CONFLICT");
});

test("checkoutFingerprint matches the service formula (sorted product/qty pairs)", () => {
  const expected = createHash("sha256")
    .update(JSON.stringify([["prod_1", 1]])).digest("hex");
  assert.equal(checkoutFingerprint(items), expected);
  assert.notEqual(checkoutFingerprint([{ productId: "prod_1", qty: 2 }]), expected);
});

test("hydrate restores service state; checkout replay + license verify still work", async () => {
  const { store, queue } = fakeStore([
    { match: "FROM shop_shops", rows: [shopRow] },
    { match: "FROM shop_products", rows: [productRow] },
    { match: "FROM shop_orders", rows: [{ ...orderRow, idempotency_key: "key-chk-1" }] },
    { match: "FROM shop_entitlements", rows: [entitlementRow] },
    { match: "FROM shop_refunds", rows: [refundRow] },
    { match: "FROM shop_ledger", rows: [ledgerRow] },
    { match: "FROM shop_audit", rows: [{
      id: "audit_1", actor_id: "buyer_1", action: "order.checkout_created",
      entity_kind: "order", entity_id: "ord_1", detail: { totalMinor: 5000 },
      created_at: NOW,
    }] },
    { match: "FROM shop_kill_switch_history", rows: [{
      flag: "refunds", value: false, actor_id: "ops_1",
      reason: "incident", created_at: NOW,
    }] },
  ]);
  const service = await store.hydrate();
  assert.equal(queue.length, 0);
  assert.deepEqual(service.getShop("shop_1"), shop);
  assert.deepEqual(service.getOrder("ord_1"), order);
  assert.equal(service.paymentRefs.get("payref_1"), "ord_1");
  assert.equal(service.listLedger({ orderId: "ord_1" }).length, 1);
  assert.equal(service.listAudit({ entityId: "ord_1" }).length, 1);
  assert.equal(service.killSwitch.isEnabled("refunds"), false,
    "kill-switch history hydrated (Wave 18)");
  // Replaying the same checkout key + items returns the recorded order.
  const replay = service.createCheckout({
    buyerId: "buyer_1", idempotencyKey: "key-chk-1",
    items: [{ productId: "prod_1", qty: 1 }],
  });
  assert.equal(replay.id, "ord_1");
  assert.equal(replay.duplicateDelivery, true);
  // Same key, different items: conflict, not a second order.
  assert.throws(() => service.createCheckout({
    buyerId: "buyer_1", idempotencyKey: "key-chk-1",
    items: [{ productId: "prod_1", qty: 2 }],
  }), (err) => err.code === "IDEMPOTENCY_CONFLICT");
  assert.deepEqual(
    service.verifyLicenseKey({ entitlementId: "ent_1", licenseKey: "KEY-1234" }),
    { valid: true });
});

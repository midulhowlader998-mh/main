import { ShopError, fail } from "./errors.js";
import { ShopService } from "./service.js";

/**
 * PostgreSQL persistence for Shop over the packages/db adapter port.
 *
 * Host wiring (coordinator-owned):
 *   import { createPostgresAdapter } from ".../packages/db/src/index.js";
 *   const pg = new PostgresShopStore(createPostgresAdapter({ env }));
 *   const service = await pg.hydrate();        // ShopService, state restored
 * Requires migrations 0001 + 0002 (Wave 18 kill-switch history) applied.
 *
 * Honest scope: ShopService is synchronous over in-memory Maps, so
 * this adapter is the durable layer beside it, NOT a drop-in store:
 * hydrate() loads a snapshot at boot and the write methods below
 * persist each record in the exact shapes the service produces.
 * Wave 18 Dev3 wired every service mutation through to these writes
 * in the live server (server/money-content-write-through.js); no live
 * PostgreSQL has been exercised by the tests (recording fake pool).
 *
 * Isolation: shop_* tables have no tenant_id and no RLS in 0001
 * (marketplace rows are owner/buyer-scoped by the service), so this
 * adapter must only run on the service connection, never a
 * user-facing one; every list method still filters by its owner/
 * buyer/shop column explicitly. Checkout idempotency is
 * UNIQUE (buyer_id, idempotency_key) in 0001, matching the service's
 * `${buyerId}:${key}` map; the fingerprint is not a column, so
 * hydrate() recomputes it from the stored order items with the
 * service's exact formula (sha256 of sorted [productId, qty] pairs)
 * -- replays after a restart dedupe, and a key reused with different
 * items still conflicts. paymentRef/refundRef uniques map to the
 * service's conflict codes.
 *
 * Money: bigint columns come back from pg as strings; converted with
 * a safe-integer check, never rounded. License keys are stored only
 * as SHA-256 hashes, exactly as the service keeps them.
 */

import { createHash } from "node:crypto";

const SHOP_COLS =
  "id, owner_id, name, slug, description, status, suspended_reason, " +
  "created_at, updated_at";
const PRODUCT_COLS =
  "id, shop_id, seller_id, title, description, kind, delivery_type, asset_ref, " +
  "price_minor, currency, license_stock, reserved_stock, status, sale_starts_at, " +
  "sale_ends_at, created_at, updated_at";
const ORDER_COLS =
  "id, shop_id, seller_id, buyer_id, items, currency, total_minor, refunded_minor, " +
  "status, escrow_status, escrow_gross_minor, escrow_fee_minor, " +
  "escrow_seller_net_minor, escrow_held_minor, escrow_released_minor, " +
  "escrow_refunded_minor, release_due_at, released_at, payment_ref, paid_at, " +
  "delivered_at, buyer_confirmed_at, dispute, expires_at, created_at, updated_at";
const ENTITLEMENT_COLS =
  "id, order_id, product_id, buyer_id, delivery_type, asset_ref, " +
  "license_key_hash, status, granted_at, revoked_at";
const REFUND_COLS =
  "id, order_id, buyer_id, seller_id, amount_minor, currency, reason, status, " +
  "requested_by, approved_by, decision_reason, failure_reason, refund_ref, " +
  "decided_at, processed_at, created_at, updated_at";
const LEDGER_COLS = "id, account, type, amount_minor, currency, order_id, ref, created_at";
const AUDIT_COLS = "id, actor_id, action, entity_kind, entity_id, detail, created_at";

function iso(value) {
  if (value instanceof Date) return value.toISOString();
  return new Date(value).toISOString();
}
function isoOpt(value) {
  return value === null || value === undefined ? null : iso(value);
}
function num(value, field) {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(n)) {
    throw new Error(`shop ${field} is not a safe integer: ${String(value)}`);
  }
  return n;
}
function numOpt(value, field) {
  return value === null || value === undefined ? null : num(value, field);
}
function json(value) {
  return typeof value === "string" ? JSON.parse(value) : value;
}

function toShop(r) {
  return {
    id: r.id, ownerId: r.owner_id, name: r.name, slug: r.slug,
    description: r.description ?? null, status: r.status,
    suspendedReason: r.suspended_reason ?? null,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function shopParams(s) {
  return [s.id, s.ownerId, s.name, s.slug, s.description, s.status,
    s.suspendedReason, s.createdAt, s.updatedAt];
}
function toProduct(r) {
  return {
    id: r.id, shopId: r.shop_id, sellerId: r.seller_id, title: r.title,
    description: r.description ?? null, kind: r.kind, deliveryType: r.delivery_type,
    assetRef: r.asset_ref ?? null, priceMinor: num(r.price_minor, "price_minor"),
    currency: r.currency, licenseStock: numOpt(r.license_stock, "license_stock"),
    reservedStock: num(r.reserved_stock, "reserved_stock"), status: r.status,
    saleStartsAt: isoOpt(r.sale_starts_at), saleEndsAt: isoOpt(r.sale_ends_at),
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function productParams(p) {
  return [p.id, p.shopId, p.sellerId, p.title, p.description, p.kind, p.deliveryType,
    p.assetRef, p.priceMinor, p.currency, p.licenseStock, p.reservedStock, p.status,
    p.saleStartsAt, p.saleEndsAt, p.createdAt, p.updatedAt];
}
function toOrder(r) {
  return {
    id: r.id, shopId: r.shop_id, sellerId: r.seller_id, buyerId: r.buyer_id,
    items: json(r.items) ?? [], currency: r.currency,
    totalMinor: num(r.total_minor, "total_minor"),
    refundedMinor: num(r.refunded_minor, "refunded_minor"), status: r.status,
    escrow: {
      status: r.escrow_status, grossMinor: num(r.escrow_gross_minor, "escrow_gross_minor"),
      feeMinor: num(r.escrow_fee_minor, "escrow_fee_minor"),
      sellerNetMinor: num(r.escrow_seller_net_minor, "escrow_seller_net_minor"),
      heldMinor: num(r.escrow_held_minor, "escrow_held_minor"),
      releasedMinor: num(r.escrow_released_minor, "escrow_released_minor"),
      refundedMinor: num(r.escrow_refunded_minor, "escrow_refunded_minor"),
      releaseDueAt: isoOpt(r.release_due_at), releasedAt: isoOpt(r.released_at),
    },
    paymentRef: r.payment_ref ?? null, paidAt: isoOpt(r.paid_at),
    deliveredAt: isoOpt(r.delivered_at), buyerConfirmedAt: isoOpt(r.buyer_confirmed_at),
    dispute: json(r.dispute) ?? null, expiresAt: iso(r.expires_at),
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function orderParams(o) {
  return [o.id, o.shopId, o.sellerId, o.buyerId, JSON.stringify(o.items), o.currency,
    o.totalMinor, o.refundedMinor, o.status, o.escrow.status, o.escrow.grossMinor,
    o.escrow.feeMinor, o.escrow.sellerNetMinor, o.escrow.heldMinor,
    o.escrow.releasedMinor, o.escrow.refundedMinor, o.escrow.releaseDueAt,
    o.escrow.releasedAt, o.paymentRef, o.paidAt, o.deliveredAt, o.buyerConfirmedAt,
    o.dispute ? JSON.stringify(o.dispute) : null, o.expiresAt, o.createdAt, o.updatedAt];
}
function toEntitlement(r) {
  return {
    id: r.id, orderId: r.order_id, productId: r.product_id, buyerId: r.buyer_id,
    deliveryType: r.delivery_type, assetRef: r.asset_ref ?? null,
    licenseKeyHash: r.license_key_hash ?? null, status: r.status,
    grantedAt: iso(r.granted_at), revokedAt: isoOpt(r.revoked_at),
  };
}
function entitlementParams(e) {
  return [e.id, e.orderId, e.productId, e.buyerId, e.deliveryType, e.assetRef,
    e.licenseKeyHash, e.status, e.grantedAt, e.revokedAt];
}
function toRefund(r) {
  const refund = {
    id: r.id, orderId: r.order_id, buyerId: r.buyer_id, sellerId: r.seller_id,
    amountMinor: num(r.amount_minor, "amount_minor"), currency: r.currency,
    reason: r.reason, status: r.status, requestedBy: r.requested_by,
    approvedBy: r.approved_by ?? null, decidedAt: isoOpt(r.decided_at),
    refundRef: r.refund_ref ?? null, processedAt: isoOpt(r.processed_at),
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
  // decisionReason/failureReason exist on the service record only once
  // set; keep absent-vs-null faithful across the round-trip.
  if (r.decision_reason !== null && r.decision_reason !== undefined) {
    refund.decisionReason = r.decision_reason;
  }
  if (r.failure_reason !== null && r.failure_reason !== undefined) {
    refund.failureReason = r.failure_reason;
  }
  return refund;
}
function refundParams(r) {
  return [r.id, r.orderId, r.buyerId, r.sellerId, r.amountMinor, r.currency, r.reason,
    r.status, r.requestedBy, r.approvedBy, r.decisionReason ?? null,
    r.failureReason ?? null, r.refundRef, r.decidedAt, r.processedAt,
    r.createdAt, r.updatedAt];
}
function toLedger(r) {
  return {
    id: r.id, account: r.account, type: r.type,
    amountMinor: num(r.amount_minor, "amount_minor"), currency: r.currency,
    orderId: r.order_id, ref: r.ref ?? null, at: iso(r.created_at),
  };
}
function toAudit(r) {
  return {
    id: r.id, actorId: r.actor_id, action: r.action, entityKind: r.entity_kind,
    entityId: r.entity_id, detail: json(r.detail) ?? {}, at: iso(r.created_at),
  };
}

/** Checkout fingerprint, byte-identical to ShopService.checkout. */
export function checkoutFingerprint(items) {
  const pairs = items.map((it) => [it.productId, it.qty]).sort();
  return createHash("sha256").update(JSON.stringify(pairs)).digest("hex");
}

function pgCause(err) {
  return err?.cause ?? err;
}

/** Map DB backstop violations to shop errors; null = propagate. */
function mapDbError(err) {
  const cause = pgCause(err);
  const constraint = String(cause?.constraint ?? "");
  if (cause?.code === "23505") {
    if (constraint.includes("slug_live")) {
      return new ShopError("SLUG_TAKEN", "slug already in use");
    }
    if (constraint.includes("orders") && constraint.includes("idempotency")) {
      return new ShopError("IDEMPOTENCY_CONFLICT",
        "idempotencyKey already used by this buyer; replay the recorded order");
    }
    if (constraint.includes("payment_ref")) {
      return new ShopError("PAYMENT_REF_CONFLICT", "paymentRef already used for another order");
    }
    if (constraint.includes("refund_ref")) {
      return new ShopError("REFUND_REF_CONFLICT", "refundRef already used for another refund");
    }
  }
  return null;
}

export class PostgresShopStore {
  constructor(db) {
    if (!db || typeof db.query !== "function" || typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresShopStore needs a packages/db adapter ({ query, transaction })");
    }
    this.db = db;
  }

  async #run(fn) {
    try {
      return await fn(this.db);
    } catch (err) {
      throw mapDbError(err) ?? err;
    }
  }

  // ---------- shops / products ----------

  async insertShop(shop) {
    const { rows } = await this.#run((q) => q.query(
      `INSERT INTO shop_shops (${SHOP_COLS}) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ` +
        `RETURNING ${SHOP_COLS}`,
      shopParams(shop)));
    return toShop(rows[0]);
  }

  async updateShop(shop) {
    const { rows } = await this.#run((q) => q.query(
      "UPDATE shop_shops SET owner_id = $2, name = $3, slug = $4, description = $5, " +
        "status = $6, suspended_reason = $7, created_at = $8, updated_at = $9 " +
        "WHERE id = $1 RETURNING id",
      shopParams(shop)));
    return rows.length > 0;
  }

  async insertProduct(product) {
    const { rows } = await this.#run((q) => q.query(
      `INSERT INTO shop_products (${PRODUCT_COLS}) ` +
        "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) " +
        `RETURNING ${PRODUCT_COLS}`,
      productParams(product)));
    return toProduct(rows[0]);
  }

  async updateProduct(product) {
    const { rows } = await this.#run((q) => q.query(
      "UPDATE shop_products SET shop_id = $2, seller_id = $3, title = $4, " +
        "description = $5, kind = $6, delivery_type = $7, asset_ref = $8, " +
        "price_minor = $9, currency = $10, license_stock = $11, reserved_stock = $12, " +
        "status = $13, sale_starts_at = $14, sale_ends_at = $15, created_at = $16, " +
        "updated_at = $17 WHERE id = $1 RETURNING id",
      productParams(product)));
    return rows.length > 0;
  }

  // ---------- orders / entitlements / refunds ----------

  async insertOrder(order, { idempotencyKey } = {}) {
    if (!idempotencyKey) {
      fail("VALIDATION",
        "insertOrder needs the buyer's checkout idempotencyKey; it is never invented here");
    }
    const { rows } = await this.#run((q) => q.query(
      "INSERT INTO shop_orders (id, shop_id, seller_id, buyer_id, items, currency, " +
        "total_minor, refunded_minor, status, escrow_status, escrow_gross_minor, " +
        "escrow_fee_minor, escrow_seller_net_minor, escrow_held_minor, " +
        "escrow_released_minor, escrow_refunded_minor, release_due_at, released_at, " +
        "payment_ref, paid_at, delivered_at, buyer_confirmed_at, dispute, " +
        "idempotency_key, expires_at, created_at, updated_at) " +
        "VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17," +
        `$18,$19,$20,$21,$22,$23::jsonb,$24,$25,$26,$27) RETURNING ${ORDER_COLS}`,
      [...orderParams(order).slice(0, 23), idempotencyKey,
        order.expiresAt, order.createdAt, order.updatedAt]));
    return toOrder(rows[0]);
  }

  async updateOrder(order) {
    const { rows } = await this.#run((q) => q.query(
      "UPDATE shop_orders SET shop_id = $2, seller_id = $3, buyer_id = $4, " +
        "items = $5::jsonb, currency = $6, total_minor = $7, refunded_minor = $8, " +
        "status = $9, escrow_status = $10, escrow_gross_minor = $11, " +
        "escrow_fee_minor = $12, escrow_seller_net_minor = $13, escrow_held_minor = $14, " +
        "escrow_released_minor = $15, escrow_refunded_minor = $16, release_due_at = $17, " +
        "released_at = $18, payment_ref = $19, paid_at = $20, delivered_at = $21, " +
        "buyer_confirmed_at = $22, dispute = $23::jsonb, expires_at = $24, " +
        "created_at = $25, updated_at = $26 WHERE id = $1 RETURNING id",
      orderParams(order)));
    return rows.length > 0;
  }

  async insertEntitlement(entitlement) {
    const { rows } = await this.#run((q) => q.query(
      `INSERT INTO shop_entitlements (${ENTITLEMENT_COLS}) ` +
        `VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING ${ENTITLEMENT_COLS}`,
      entitlementParams(entitlement)));
    return toEntitlement(rows[0]);
  }

  async updateEntitlement(entitlement) {
    const { rows } = await this.#run((q) => q.query(
      "UPDATE shop_entitlements SET order_id = $2, product_id = $3, buyer_id = $4, " +
        "delivery_type = $5, asset_ref = $6, license_key_hash = $7, status = $8, " +
        "granted_at = $9, revoked_at = $10 WHERE id = $1 RETURNING id",
      entitlementParams(entitlement)));
    return rows.length > 0;
  }

  async insertRefund(refund) {
    const { rows } = await this.#run((q) => q.query(
      `INSERT INTO shop_refunds (${REFUND_COLS}) ` +
        `VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) ` +
        `RETURNING ${REFUND_COLS}`,
      refundParams(refund)));
    return toRefund(rows[0]);
  }

  async updateRefund(refund) {
    const { rows } = await this.#run((q) => q.query(
      "UPDATE shop_refunds SET order_id = $2, buyer_id = $3, seller_id = $4, " +
        "amount_minor = $5, currency = $6, reason = $7, status = $8, " +
        "requested_by = $9, approved_by = $10, decision_reason = $11, " +
        "failure_reason = $12, refund_ref = $13, decided_at = $14, processed_at = $15, " +
        "created_at = $16, updated_at = $17 WHERE id = $1 RETURNING id",
      refundParams(refund)));
    return rows.length > 0;
  }

  // ---------- ledger / audit (append-only) ----------

  async appendLedger(entry) {
    const { rows } = await this.#run((q) => q.query(
      `INSERT INTO shop_ledger (${LEDGER_COLS}) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ` +
        `RETURNING ${LEDGER_COLS}`,
      [entry.id, entry.account, entry.type, entry.amountMinor, entry.currency,
        entry.orderId, entry.ref, entry.at]));
    return toLedger(rows[0]);
  }

  async appendAudit(event) {
    await this.#run((q) => q.query(
      "INSERT INTO shop_audit (id, actor_id, action, entity_kind, entity_id, detail, " +
        "created_at) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)",
      [event.id, event.actorId, event.action, event.entityKind, event.entityId,
        JSON.stringify(event.detail ?? {}), event.at]));
  }

  // ---------- kill switch (Wave 18 write-through) ----------
  async setKillSwitchFlag(record) {
    await this.#run((q) => q.query(
      "INSERT INTO shop_kill_switch_history " +
        "(flag, value, actor_id, reason, created_at) VALUES ($1,$2,$3,$4,$5)",
      [record.flag, Boolean(record.value), record.by,
        record.reason ?? null, record.at]));
    return { ...record };
  }

  // ---------- snapshot / hydrate ----------

  /**
   * Whole-store snapshot in ShopService Map shapes. checkoutKeys are
   * rebuilt from (buyer_id, idempotency_key) + the recomputed items
   * fingerprint; paymentRefs/refundRefs from the stored refs.
   */
  async loadSnapshot() {
    return this.#run(async (q) => {
      const shops = await q.query(
        `SELECT ${SHOP_COLS} FROM shop_shops ORDER BY created_at, id`);
      const products = await q.query(
        `SELECT ${PRODUCT_COLS} FROM shop_products ORDER BY created_at, id`);
      const orders = await q.query(
        `SELECT ${ORDER_COLS}, idempotency_key FROM shop_orders ORDER BY created_at, id`);
      const entitlements = await q.query(
        `SELECT ${ENTITLEMENT_COLS} FROM shop_entitlements ORDER BY granted_at, id`);
      const refunds = await q.query(
        `SELECT ${REFUND_COLS} FROM shop_refunds ORDER BY created_at, id`);
      const ledger = await q.query(
        `SELECT ${LEDGER_COLS} FROM shop_ledger ORDER BY created_at, id`);
      const audit = await q.query(
        `SELECT ${AUDIT_COLS} FROM shop_audit ORDER BY created_at, id`);
      const killSwitch = await q.query(
        "SELECT flag, value, actor_id, reason, created_at " +
          "FROM shop_kill_switch_history ORDER BY id");
      const orderRows = orders.rows.map(toOrder);
      return {
        shops: shops.rows.map(toShop), products: products.rows.map(toProduct),
        orders: orderRows, entitlements: entitlements.rows.map(toEntitlement),
        refunds: refunds.rows.map(toRefund), ledger: ledger.rows.map(toLedger),
        audit: audit.rows.map(toAudit),
        checkoutKeys: orders.rows.map((r, i) => ({
          key: `${r.buyer_id}:${r.idempotency_key}`,
          fingerprint: checkoutFingerprint(orderRows[i].items),
          orderId: r.id,
        })),
        killSwitchHistory: killSwitch.rows.map((r) => ({
          flag: r.flag, value: r.value, by: r.actor_id,
          reason: r.reason ?? null,
          at: r.created_at instanceof Date
            ? r.created_at.toISOString() : String(r.created_at),
        })),
      };
    });
  }

  /** Load a ready-to-use ShopService (pass one to fill it instead). */
  async hydrate(service = new ShopService()) {
    const snapshot = await this.loadSnapshot();
    for (const s of snapshot.shops) service.shops.set(s.id, s);
    for (const p of snapshot.products) service.products.set(p.id, p);
    for (const o of snapshot.orders) {
      service.orders.set(o.id, o);
      if (o.paymentRef) service.paymentRefs.set(o.paymentRef, o.id);
    }
    for (const e of snapshot.entitlements) service.entitlements.set(e.id, e);
    for (const r of snapshot.refunds) {
      service.refunds.set(r.id, r);
      if (r.refundRef) service.refundRefs.set(r.refundRef, r.id);
    }
    service.ledger.push(...snapshot.ledger);
    service.audit.push(...snapshot.audit);
    for (const k of snapshot.checkoutKeys) {
      service.checkoutKeys.set(k.key, { fingerprint: k.fingerprint, orderId: k.orderId });
    }
    for (const record of snapshot.killSwitchHistory) {
      if (record.flag in service.killSwitch.flags) {
        service.killSwitch.flags[record.flag] = record.value;
      }
    }
    service.killSwitch.history = snapshot.killSwitchHistory;
    return service;
  }
}

export function createPostgresShopStore(db) {
  return new PostgresShopStore(db);
}

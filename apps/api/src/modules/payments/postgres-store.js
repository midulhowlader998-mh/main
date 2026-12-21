import { PaymentsError, fail } from "./errors.js";
import { PaymentsService } from "./service.js";

/**
 * PostgreSQL persistence for Payments over the packages/db adapter port.
 *
 * Host wiring (coordinator-owned):
 *   import { createPostgresAdapter } from ".../packages/db/src/index.js";
 *   const pg = new PostgresPaymentsStore(createPostgresAdapter({ env }));
 *   const service = await pg.hydrate({ serviceOptions }); // PaymentsService
 *   // host then registerProvider(...)s real adapters + secrets at boot
 * Requires migrations 0001 + 0002 (SEC-17 tenant/principal scope) +
 * 0003 (Wave 16 tenant RLS) + 0004 (Wave 18 kill-switch history) applied.
 *
 * Honest scope: PaymentsService is synchronous over in-memory Maps, so
 * this adapter is the durable layer beside it, NOT a drop-in store:
 * hydrate() loads a snapshot at boot and the write methods below
 * persist each record in the exact shapes the service produces.
 * Wave 18 Dev3 wired every service mutation through to these writes
 * in the live server (server/money-content-write-through.js); no live
 * PostgreSQL has been exercised by the tests (recording fake pool).
 *
 * Secrets: provider adapters and webhook secrets are NEVER persisted
 * (0001 says the same). Only the public provider view (id, enabled,
 * currencies, webhookConfigured, refund/reconcile capability flags)
 * is stored; hydrate() returns it in the snapshot so the host knows
 * what to re-register, and deliberately does NOT fabricate adapters
 * -- a hydrated service with no registered provider fails charges
 * honestly with PROVIDER_NOT_CONFIGURED until the host registers.
 *
 * Isolation: since 0003 (Wave 16) payments is a tenant module under
 * forced RLS -- payments/refunds by tenant_id, settlements through
 * their payment, providers read-only catalog, webhook events and
 * audit log deny-all for the app role. Wave 29 split the store on
 * exactly that boundary (the surface createTenantModuleAdapter
 * routes on): a tenant payment/refund insert/update and a tenant
 * settlement insert run through db.withTenant(tenantId) -- the
 * settlement's tenant is derived from its payment by the
 * write-through and passed explicitly, never invented here --
 * while whole-store snapshot/hydrate, provider upserts,
 * webhook/audit/kill-switch writes and NULL-tenant (platform)
 * charges/refunds/settlements run on the plain connection, which
 * must be the BYPASSRLS service role when roles are on. Wiring
 * does NOT route payments to main_app yet (money sequencing:
 * live-PostgreSQL proof first), so today withTenant runs under
 * main_service + app.tenant_id -- the split is proven by
 * statement shape, the routing flip is a later counted step. A
 * tenant transaction (app.tenant_id set) sees only its own
 * payments/refunds/settlements plus the provider catalog; an
 * update whose record tenant no longer matches the stored row
 * touches 0 rows and the write-through fails closed.
 * Idempotency is SEC-17 scoped since 0002
 * (tenant + principal + operation, matching service.js): charges
 * carry tenant_id (nullable, platform charges) and principal
 * 'account:<payerId|anonymous>', refunds 'resource:payment:<id>';
 * hydrate() rebuilds the service's scope-JSON index keys from those
 * columns. A duplicate scoped key maps to IDEMPOTENCY_CONFLICT.
 * One settlement per
 * payment and one webhook row per (provider, event) are DB UNIQUEs;
 * duplicates map to IDEMPOTENCY_CONFLICT so the caller treats them
 * as the duplicate delivery they are, never a second settlement.
 *
 * Money: bigint columns come back from pg as strings; converted with
 * a safe-integer check, never rounded.
 */

const PROVIDER_COLS =
  "id, enabled, currencies, webhook_configured, supports_refund, " +
  "supports_reconcile, created_at, updated_at";
const PAYMENT_COLS =
  "id, tenant_id, provider_id, provider_charge_id, amount_minor, currency, reference, " +
  "payer_id, metadata, status, redirect_url, mismatch, last_error, " +
  "settled_at, created_at, updated_at";
const SETTLEMENT_COLS =
  "id, payment_id, provider_id, amount_minor, currency, source, event_id, settled_at";
const REFUND_COLS =
  "id, tenant_id, payment_id, provider_id, provider_refund_id, amount_minor, currency, " +
  "status, reason, actor_id, mismatch, last_error, settled_at, created_at, updated_at";
const WEBHOOK_COLS =
  "id, provider_id, event_id, type, payment_id, refund_id, amount_minor, " +
  "currency, outcome, body_fingerprint, received_at";
const AUDIT_COLS = "id, action, entity_id, detail, created_at";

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
    throw new Error(`payments ${field} is not a safe integer: ${String(value)}`);
  }
  return n;
}
function json(value) {
  return typeof value === "string" ? JSON.parse(value) : value;
}

function toProviderView(r) {
  return {
    id: r.id, enabled: Boolean(r.enabled), currencies: [...(r.currencies ?? [])],
    webhookConfigured: Boolean(r.webhook_configured),
    capabilities: {
      refund: Boolean(r.supports_refund), reconcile: Boolean(r.supports_reconcile),
      // Custom verifier/parser presence is adapter behaviour, not data:
      // the host re-registers adapters, so these are honestly unknown here.
      customWebhookVerify: false, customWebhookParse: false,
    },
  };
}
function toPayment(r) {
  return {
    id: r.id, tenantId: r.tenant_id ?? null, providerId: r.provider_id,
    providerChargeId: r.provider_charge_id ?? null,
    amountMinor: num(r.amount_minor, "amount_minor"), currency: r.currency,
    reference: r.reference, payerId: r.payer_id ?? null, metadata: json(r.metadata) ?? {},
    status: r.status, redirectUrl: r.redirect_url ?? null,
    mismatch: json(r.mismatch) ?? null, lastError: r.last_error ?? null,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
    settledAt: isoOpt(r.settled_at),
  };
}
function paymentParams(p) {
  return [p.id, p.tenantId ?? null, p.providerId, p.providerChargeId, p.amountMinor, p.currency,
    p.reference, p.payerId, JSON.stringify(p.metadata ?? {}), p.status,
    p.redirectUrl, p.mismatch ? JSON.stringify(p.mismatch) : null, p.lastError,
    p.settledAt, p.createdAt, p.updatedAt];
}
function toSettlement(r) {
  return {
    id: r.id, paymentId: r.payment_id, providerId: r.provider_id,
    amountMinor: num(r.amount_minor, "amount_minor"), currency: r.currency,
    source: r.source, eventId: r.event_id ?? null, settledAt: iso(r.settled_at),
  };
}
function toRefund(r) {
  return {
    id: r.id, tenantId: r.tenant_id ?? null, paymentId: r.payment_id,
    providerId: r.provider_id, providerRefundId: r.provider_refund_id ?? null,
    amountMinor: num(r.amount_minor, "amount_minor"), currency: r.currency,
    status: r.status, reason: r.reason ?? null, actorId: r.actor_id,
    mismatch: json(r.mismatch) ?? null, lastError: r.last_error ?? null,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
    settledAt: isoOpt(r.settled_at),
  };
}
function refundParams(r) {
  return [r.id, r.tenantId ?? null, r.paymentId, r.providerId, r.providerRefundId, r.amountMinor,
    r.currency, r.status, r.reason, r.actorId,
    r.mismatch ? JSON.stringify(r.mismatch) : null, r.lastError,
    r.settledAt, r.createdAt, r.updatedAt];
}
function toWebhookEvent(r) {
  return {
    id: r.id, providerId: r.provider_id, eventId: r.event_id, type: r.type,
    paymentId: r.payment_id ?? null, refundId: r.refund_id ?? null,
    amountMinor: num(r.amount_minor, "amount_minor"), currency: r.currency,
    outcome: r.outcome, bodyFingerprint: r.body_fingerprint,
    receivedAt: iso(r.received_at),
  };
}
function toAudit(r) {
  return {
    id: r.id, action: r.action, entityId: r.entity_id,
    detail: json(r.detail) ?? {}, at: iso(r.created_at),
  };
}

/** SEC-17 scope key, byte-identical to PaymentsService's scopeKey. */
export function paymentsScopeKey(tenantId, principal, operation, idempotencyKey) {
  return JSON.stringify([tenantId ?? null, principal, operation, idempotencyKey]);
}

function pgCause(err) {
  return err?.cause ?? err;
}

/** Map DB backstop violations to payments errors; null = propagate. */
function mapDbError(err) {
  const cause = pgCause(err);
  const constraint = String(cause?.constraint ?? "");
  const message = String(cause?.message ?? err?.message ?? "");
  if (cause?.code === "23505") {
    if (constraint.includes("idem") || constraint.includes("settlements_payment") ||
        constraint.includes("webhook_events_provider") ||
        constraint.includes("provider_charge") || constraint.includes("provider_refund")) {
      return new PaymentsError("IDEMPOTENCY_CONFLICT",
        `duplicate recorded (${constraint || "unique"}); treat as duplicate delivery, never settle twice`);
    }
  }
  // Both refund-cap raises share sqlstate P0001; the message decides.
  if (message.includes("refund for unsettled payment")) {
    return new PaymentsError("PAYMENT_NOT_SETTLED",
      "refund for unsettled payment (database refund-cap trigger)");
  }
  if (message.includes("refund exceeds settled amount")) {
    return new PaymentsError("REFUND_EXCEEDS_SETTLED",
      "refund exceeds settled amount (database refund-cap trigger)");
  }
  return null;
}

export class PostgresPaymentsStore {
  constructor(db) {
    if (!db || typeof db.query !== "function" || typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresPaymentsStore needs a packages/db adapter ({ query, transaction, withTenant })");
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

  /**
   * Tenant money write: db.withTenant(tenantId) when the record
   * carries a tenant; plain connection for NULL-tenant platform
   * rows (and for a legacy direct caller that passes no tenant
   * context at all -- the write-through always passes it).
   */
  async #scoped(tenantId, fn) {
    try {
      if (tenantId && typeof this.db.withTenant === "function") {
        return await this.db.withTenant(tenantId, fn);
      }
      return await fn(this.db);
    } catch (err) {
      throw mapDbError(err) ?? err;
    }
  }

  // ---------- providers (public view only; never secrets/adapters) ----------

  /** Insert or replace the public provider view from getProvider(). */
  async upsertProvider(view, { now = new Date().toISOString() } = {}) {
    const { rows } = await this.#run((q) => q.query(
      `INSERT INTO payments_providers (${PROVIDER_COLS}) ` +
        "VALUES ($1,$2,$3::text[],$4,$5,$6,$7,$7) " +
        "ON CONFLICT (id) DO UPDATE SET enabled = EXCLUDED.enabled, " +
        "currencies = EXCLUDED.currencies, " +
        "webhook_configured = EXCLUDED.webhook_configured, " +
        "supports_refund = EXCLUDED.supports_refund, " +
        "supports_reconcile = EXCLUDED.supports_reconcile, " +
        `updated_at = EXCLUDED.updated_at RETURNING ${PROVIDER_COLS}`,
      [view.id, Boolean(view.enabled), [...(view.currencies ?? [])],
        Boolean(view.webhookConfigured), Boolean(view.capabilities?.refund),
        Boolean(view.capabilities?.reconcile), now]));
    return toProviderView(rows[0]);
  }

  async listProviders() {
    const { rows } = await this.#run((q) => q.query(
      `SELECT ${PROVIDER_COLS} FROM payments_providers ORDER BY id`));
    return rows.map(toProviderView);
  }

  // ---------- payments / settlements ----------

  async insertPayment(payment, { idempotencyKey, fingerprint }) {
    if (!idempotencyKey || !fingerprint) {
      fail("VALIDATION_FAILED",
        "insertPayment needs the caller's idempotencyKey + fingerprint; they are never invented here");
    }
    const { rows } = await this.#scoped(payment.tenantId ?? null, (q) => q.query(
      "INSERT INTO payments_payments (id, tenant_id, provider_id, provider_charge_id, " +
        "amount_minor, currency, reference, payer_id, metadata, status, redirect_url, " +
        "mismatch, last_error, idempotency_key, idempotency_fingerprint, " +
        "idempotency_principal, settled_at, created_at, updated_at) " +
        "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12::jsonb,$13,$14,$15,$16,$17,$18,$19) " +
        `RETURNING ${PAYMENT_COLS}`,
      [...paymentParams(payment).slice(0, 13), idempotencyKey, fingerprint,
        `account:${payment.payerId ?? "anonymous"}`,
        payment.settledAt, payment.createdAt, payment.updatedAt]));
    return toPayment(rows[0]);
  }

  async updatePayment(payment) {
    const { rows } = await this.#scoped(payment.tenantId ?? null, (q) => q.query(
      "UPDATE payments_payments SET tenant_id = $2, provider_id = $3, " +
        "provider_charge_id = $4, amount_minor = $5, currency = $6, reference = $7, " +
        "payer_id = $8, metadata = $9::jsonb, status = $10, redirect_url = $11, " +
        "mismatch = $12::jsonb, last_error = $13, settled_at = $14, created_at = $15, " +
        "updated_at = $16 WHERE id = $1 RETURNING id",
      paymentParams(payment)));
    return rows.length > 0;
  }

  /**
   * Exactly one settlement per payment (DB UNIQUE is the backstop).
   * { tenantId } is the payment's tenant, derived by the caller
   * (the settlement record carries none); null = platform payment,
   * omitted = legacy direct caller on the plain connection.
   */
  async insertSettlement(settlement, { tenantId } = {}) {
    const { rows } = await this.#scoped(tenantId ?? null, (q) => q.query(
      `INSERT INTO payments_settlements (${SETTLEMENT_COLS}) ` +
        `VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING ${SETTLEMENT_COLS}`,
      [settlement.id, settlement.paymentId, settlement.providerId,
        settlement.amountMinor, settlement.currency, settlement.source,
        settlement.eventId, settlement.settledAt]));
    return toSettlement(rows[0]);
  }

  // ---------- refunds ----------

  async insertRefund(refund, { idempotencyKey, fingerprint }) {
    if (!idempotencyKey || !fingerprint) {
      fail("VALIDATION_FAILED",
        "insertRefund needs the caller's idempotencyKey + fingerprint; they are never invented here");
    }
    const { rows } = await this.#scoped(refund.tenantId ?? null, (q) => q.query(
      "INSERT INTO payments_refunds (id, tenant_id, payment_id, provider_id, " +
        "provider_refund_id, amount_minor, currency, status, reason, actor_id, " +
        "mismatch, last_error, idempotency_key, idempotency_fingerprint, " +
        "idempotency_principal, settled_at, created_at, updated_at) " +
        "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14,$15,$16,$17,$18) " +
        `RETURNING ${REFUND_COLS}`,
      [...refundParams(refund).slice(0, 12), idempotencyKey, fingerprint,
        `resource:payment:${refund.paymentId}`,
        refund.settledAt, refund.createdAt, refund.updatedAt]));
    return toRefund(rows[0]);
  }

  async updateRefund(refund) {
    const { rows } = await this.#scoped(refund.tenantId ?? null, (q) => q.query(
      "UPDATE payments_refunds SET tenant_id = $2, payment_id = $3, provider_id = $4, " +
        "provider_refund_id = $5, amount_minor = $6, currency = $7, status = $8, " +
        "reason = $9, actor_id = $10, mismatch = $11::jsonb, last_error = $12, " +
        "settled_at = $13, created_at = $14, updated_at = $15 " +
        "WHERE id = $1 RETURNING id",
      refundParams(refund)));
    return rows.length > 0;
  }

  // ---------- webhook events / audit ----------

  async insertWebhookEvent(event) {
    const { rows } = await this.#run((q) => q.query(
      `INSERT INTO payments_webhook_events (${WEBHOOK_COLS}) ` +
        `VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING ${WEBHOOK_COLS}`,
      [event.id, event.providerId, event.eventId, event.type, event.paymentId,
        event.refundId, event.amountMinor, event.currency, event.outcome,
        event.bodyFingerprint, event.receivedAt]));
    return toWebhookEvent(rows[0]);
  }

  async appendAudit(event) {
    await this.#run((q) => q.query(
      "INSERT INTO payments_audit_log (id, action, entity_id, detail, created_at) " +
        "VALUES ($1,$2,$3,$4::jsonb,$5)",
      [event.id, event.action, event.entityId, JSON.stringify(event.detail ?? {}),
        event.at]));
  }

  // ---------- kill switch (Wave 18 write-through) ----------
  async setKillSwitchFlag(record) {
    await this.#run((q) => q.query(
      "INSERT INTO payments_kill_switch_history " +
        "(flag, value, actor_id, reason, created_at) VALUES ($1,$2,$3,$4,$5)",
      [record.flag, Boolean(record.value), record.by,
        record.reason ?? null, record.at]));
    return { ...record };
  }

  // ---------- snapshot / hydrate ----------

  /**
   * Whole-store snapshot in PaymentsService Map shapes, idempotency
   * maps rebuilt from the stored key+fingerprint columns so replays
   * after a restart dedupe instead of double-charging.
   */
  async loadSnapshot() {
    return this.#run(async (q) => {
      const providers = await q.query(
        `SELECT ${PROVIDER_COLS} FROM payments_providers ORDER BY id`);
      const payments = await q.query(
        `SELECT ${PAYMENT_COLS}, idempotency_key, idempotency_fingerprint, ` +
          "idempotency_principal " +
          "FROM payments_payments ORDER BY created_at, id");
      const settlements = await q.query(
        `SELECT ${SETTLEMENT_COLS} FROM payments_settlements ORDER BY settled_at, id`);
      const refunds = await q.query(
        `SELECT ${REFUND_COLS}, idempotency_key, idempotency_fingerprint, ` +
          "idempotency_principal " +
          "FROM payments_refunds ORDER BY created_at, id");
      const webhooks = await q.query(
        `SELECT ${WEBHOOK_COLS} FROM payments_webhook_events ORDER BY received_at, id`);
      const audit = await q.query(
        `SELECT ${AUDIT_COLS} FROM payments_audit_log ORDER BY created_at, id`);
      const killSwitch = await q.query(
        "SELECT flag, value, actor_id, reason, created_at " +
          "FROM payments_kill_switch_history ORDER BY id");
      return {
        providers: providers.rows.map(toProviderView),
        payments: payments.rows.map(toPayment),
        settlements: settlements.rows.map(toSettlement),
        refunds: refunds.rows.map(toRefund),
        webhookEvents: webhooks.rows.map(toWebhookEvent),
        paymentIdem: payments.rows.map((r) => ({
          key: paymentsScopeKey(r.tenant_id ?? null, r.idempotency_principal,
            "payment.create", r.idempotency_key),
          fingerprint: r.idempotency_fingerprint, paymentId: r.id,
        })),
        refundIdem: refunds.rows.map((r) => ({
          key: paymentsScopeKey(r.tenant_id ?? null, r.idempotency_principal,
            "payment.refund", r.idempotency_key),
          fingerprint: r.idempotency_fingerprint, refundId: r.id,
        })),
        audit: audit.rows.map(toAudit),
        killSwitchHistory: killSwitch.rows.map((r) => ({
          flag: r.flag, value: r.value, by: r.actor_id,
          reason: r.reason ?? null,
          at: r.created_at instanceof Date
            ? r.created_at.toISOString() : String(r.created_at),
        })),
      };
    });
  }

  /**
   * Load a ready-to-use PaymentsService. Providers are NOT restored
   * (adapters/secrets are host-supplied at boot, see header): the
   * returned service knows every recorded payment/refund/settlement/
   * webhook and dedupes replays, but charges fail honestly until the
   * host registerProvider()s. `snapshot.providers` lists what to
   * re-register. Pass an existing service to fill it instead.
   */
  async hydrate(service = new PaymentsService()) {
    const snapshot = await this.loadSnapshot();
    for (const p of snapshot.payments) service.payments.set(p.id, p);
    for (const s of snapshot.settlements) service.settlements.set(s.paymentId, s);
    for (const r of snapshot.refunds) service.refunds.set(r.id, r);
    for (const e of snapshot.webhookEvents) {
      service.webhookEvents.set(`${e.providerId}:${e.eventId}`, e);
    }
    for (const i of snapshot.paymentIdem) {
      service.paymentIdem.set(i.key, { fingerprint: i.fingerprint, paymentId: i.paymentId });
    }
    for (const i of snapshot.refundIdem) {
      service.refundIdem.set(i.key, { fingerprint: i.fingerprint, refundId: i.refundId });
    }
    service.audit.push(...snapshot.audit);
    for (const record of snapshot.killSwitchHistory) {
      if (record.flag in service.killSwitch.flags) {
        service.killSwitch.flags[record.flag] = record.value;
      }
    }
    service.killSwitch.history = snapshot.killSwitchHistory;
    return { service, providers: snapshot.providers };
  }
}

export function createPostgresPaymentsStore(db) {
  return new PostgresPaymentsStore(db);
}

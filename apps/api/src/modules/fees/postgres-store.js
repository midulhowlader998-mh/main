import { FeesError } from "./errors.js";
import { FeesService } from "./service.js";
import { KillSwitch } from "./kill-switch.js";

/**
 * PostgreSQL persistence for Fees over the packages/db adapter port.
 *
 * Host wiring (coordinator-owned):
 *   import { createPostgresAdapter } from ".../packages/db/src/index.js";
 *   const pg = new PostgresFeesStore(createPostgresAdapter({ env }));
 *   const service = await pg.hydrate({ serviceOptions });
 * Requires migrations 0001 + 0002 + 0003 + 0004 + 0005 applied
 * (0005 adds invoice class_id/discount_minor + fees_discounts; 0002 is
 * the SEC-17 idempotency scope, 0003 persists the kill-switch
 * history, 0004 makes it deny-all).
 *
 * Honest scope: FeesService is synchronous over in-memory Maps, so
 * this adapter is the durable layer beside it, NOT a drop-in store:
 * hydrate() loads a snapshot at boot and the write methods persist
 * each record in the exact shapes the service produces. Wave 18
 * Dev3 wired every service mutation through to these writes in the
 * live server (server/money-content-write-through.js); no gateway
 * is configured or faked here
 * (paymentVerifier stays a host-injected port; null means honestly
 * unavailable), and no live PostgreSQL has been exercised by the
 * tests (recording fake pool).
 *
 * Money is integer minor units end to end (BIGINT columns; pg
 * returns them as strings, converted with safe-integer checks).
 * The stored invoice status is the service's own (draft/issued/
 * void; paid/partially_paid/waived are derived from settled
 * collections on read) — this adapter never writes a derived
 * "paid" the collections do not prove, and the 0001 triggers
 * (collection cap, paid guard) refuse over-collection and unproven
 * paid/waived rows in SQL too; their refusals map to OVERPAYMENT /
 * INVALID_STATE. Invoice/receipt sequences re-derive on hydrate
 * from the highest FEE-/RCPT- numbers per tenant, so numbers are
 * never reissued after a restart.
 *
 * Isolation: plans/invoices/collections/idempotency/audit are
 * FORCE RLS by tenant_id; writes run through db.withTenant, so
 * with the tenant module adapter (Wave 30 app-path routing) they
 * run under main_app + app.tenant_id. Kill-switch history
 * (deny-all since 0004) and the whole-store hydrate run on the
 * plain connection, which must be the BYPASSRLS service role.
 */

const PLAN_COLS =
  "tenant_id, id, name, currency, items, total_minor, active, " +
  "created_by, created_at, updated_at";
const INVOICE_COLS =
  "tenant_id, id, payer_account_id, class_id, fee_plan_id, period_label, currency, " +
  "items, total_minor, waiver_minor, discount_minor, status, invoice_number, due_date, " +
  "issued_at, void_reason, created_by, created_at, updated_at";
const DISCOUNT_COLS =
  "tenant_id, id, invoice_id, kind, percent, amount_minor, reason, status, " +
  "requested_by, decided_by, decided_at, decision_reason, reversal, " +
  "created_at, updated_at";
const COLLECTION_COLS =
  "tenant_id, id, invoice_id, amount_minor, currency, method, reference, " +
  "status, recorded_by, verified_by, verified_at, receipt_number, " +
  "gateway_ref, mismatch, last_error, reject_reason, reversal, " +
  "created_at, updated_at";

function iso(value) {
  if (value instanceof Date) return value.toISOString();
  return new Date(value).toISOString();
}
function isoOpt(value) {
  return value === null || value === undefined ? null : iso(value);
}
function minor(value, field) {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(n)) {
    throw new Error(`fees ${field} is not a safe integer minor amount: ${String(value)}`);
  }
  return n;
}
function dateOnly(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

function toPlan(r) {
  return {
    id: r.id, tenantId: r.tenant_id, name: r.name, currency: r.currency,
    items: structuredClone(r.items ?? []),
    totalMinor: minor(r.total_minor, "total_minor"), active: r.active,
    createdBy: r.created_by, createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  };
}
function toInvoice(r) {
  return {
    id: r.id, tenantId: r.tenant_id, payerAccountId: r.payer_account_id,
    classId: r.class_id ?? null,
    feePlanId: r.fee_plan_id ?? null, periodLabel: r.period_label,
    currency: r.currency, items: structuredClone(r.items ?? []),
    totalMinor: minor(r.total_minor, "total_minor"),
    waiverMinor: minor(r.waiver_minor, "waiver_minor"),
    discountMinor: minor(r.discount_minor ?? 0, "discount_minor"),
    status: r.status,
    invoiceNumber: r.invoice_number ?? null, dueDate: dateOnly(r.due_date),
    issuedAt: isoOpt(r.issued_at), voidReason: r.void_reason ?? null,
    createdBy: r.created_by, createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
  };
}
function toCollection(r) {
  return {
    id: r.id, tenantId: r.tenant_id, invoiceId: r.invoice_id,
    amountMinor: minor(r.amount_minor, "amount_minor"),
    currency: r.currency, method: r.method, reference: r.reference,
    status: r.status, recordedBy: r.recorded_by,
    verifiedBy: r.verified_by ?? null, verifiedAt: isoOpt(r.verified_at),
    receiptNumber: r.receipt_number ?? null,
    gatewayRef: r.gateway_ref ?? null,
    mismatch: r.mismatch ? structuredClone(r.mismatch) : null,
    lastError: r.last_error ?? null,
    rejectReason: r.reject_reason ?? null,
    reversal: r.reversal ? structuredClone(r.reversal) : null,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}

function toDiscount(r) {
  return {
    id: r.id, tenantId: r.tenant_id, invoiceId: r.invoice_id,
    kind: r.kind, percent: r.percent ?? null,
    amountMinor: minor(r.amount_minor, "amount_minor"), reason: r.reason,
    status: r.status, requestedBy: r.requested_by,
    decidedBy: r.decided_by ?? null, decidedAt: isoOpt(r.decided_at),
    decisionReason: r.decision_reason ?? null,
    reversal: r.reversal ? structuredClone(r.reversal) : null,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}

function mapDbError(err) {
  if (err instanceof FeesError) return err;
  const cause = err?.cause ?? err;
  const message = String(cause?.message ?? "");
  if (message.includes("collection exceeds payable amount")) {
    return new FeesError("OVERPAYMENT",
      "collection exceeds outstanding minus pending collections; overpayment/credit is not accepted");
  }
  if (message.includes("invoice cannot be paid") ||
      message.includes("invoice cannot be waived")) {
    return new FeesError("INVALID_STATE",
      "invoice paid/waived state is not proven by settled collections");
  }
  if (cause?.code === "23505") {
    const constraint = String(cause.constraint ?? "");
    if (constraint.includes("live_unique")) {
      return new FeesError("DUPLICATE_INVOICE",
        "a live invoice for this payer, plan and period already exists");
    }
    return new FeesError("CONFLICT",
      `unique constraint violated (${constraint || "unknown"}); re-read and retry`);
  }
  return null;
}

const placeholders = (n) =>
  Array.from({ length: n }, (_, i) => `$${i + 1}`).join(",");

export class PostgresFeesStore {
  constructor(db) {
    if (!db || typeof db.query !== "function" ||
        typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresFeesStore needs a packages/db adapter ({ query, transaction, withTenant })");
    }
    this.db = db;
  }

  async #guard(fn) {
    try { return await fn(); }
    catch (err) { throw mapDbError(err) ?? err; }
  }

  async #tenant(tenantId, fn) {
    if (typeof this.db.withTenant === "function") {
      return this.db.withTenant(tenantId, fn);
    }
    return this.db.transaction(fn);
  }

  async #upsert(tx, table, cols, params) {
    const sets = cols.split(", ")
      .filter((col) => !["tenant_id", "id", "created_at"].includes(col))
      .map((col) => `${col} = EXCLUDED.${col}`).join(", ");
    const { rows } = await tx.query(
      `INSERT INTO ${table} (${cols}) VALUES (${placeholders(params.length)}) ` +
        `ON CONFLICT (tenant_id, id) DO UPDATE SET ${sets} RETURNING ${cols}`,
      params);
    return rows[0];
  }

  async upsertPlan(plan) {
    return this.#guard(() => this.#tenant(plan.tenantId, async (tx) =>
      toPlan(await this.#upsert(tx, "fees_plans", PLAN_COLS,
        [plan.tenantId, plan.id, plan.name, plan.currency,
          JSON.stringify(plan.items), plan.totalMinor,
          plan.active !== false, plan.createdBy, plan.createdAt,
          plan.updatedAt]))));
  }

  async upsertInvoice(invoice) {
    return this.#guard(() => this.#tenant(invoice.tenantId, async (tx) =>
      toInvoice(await this.#upsert(tx, "fees_invoices", INVOICE_COLS,
        [invoice.tenantId, invoice.id, invoice.payerAccountId,
          invoice.classId ?? null,
          invoice.feePlanId ?? null, invoice.periodLabel, invoice.currency,
          JSON.stringify(invoice.items), invoice.totalMinor,
          invoice.waiverMinor ?? 0, invoice.discountMinor ?? 0, invoice.status,
          invoice.invoiceNumber ?? null, invoice.dueDate,
          invoice.issuedAt ?? null, invoice.voidReason ?? null,
          invoice.createdBy, invoice.createdAt, invoice.updatedAt]))));
  }

  async upsertDiscount(discount) {
    return this.#guard(() => this.#tenant(discount.tenantId, async (tx) =>
      toDiscount(await this.#upsert(tx, "fees_discounts", DISCOUNT_COLS,
        [discount.tenantId, discount.id, discount.invoiceId, discount.kind,
          discount.percent ?? null, discount.amountMinor, discount.reason,
          discount.status, discount.requestedBy, discount.decidedBy ?? null,
          discount.decidedAt ?? null, discount.decisionReason ?? null,
          discount.reversal ? JSON.stringify(discount.reversal) : null,
          discount.createdAt, discount.updatedAt]))));
  }

  async upsertCollection(collection) {
    return this.#guard(() => this.#tenant(collection.tenantId, async (tx) =>
      toCollection(await this.#upsert(tx, "fees_collections", COLLECTION_COLS,
        [collection.tenantId, collection.id, collection.invoiceId,
          collection.amountMinor, collection.currency, collection.method,
          collection.reference, collection.status, collection.recordedBy,
          collection.verifiedBy ?? null, collection.verifiedAt ?? null,
          collection.receiptNumber ?? null, collection.gatewayRef ?? null,
          collection.mismatch ? JSON.stringify(collection.mismatch) : null,
          collection.lastError ?? null, collection.rejectReason ?? null,
          collection.reversal ? JSON.stringify(collection.reversal) : null,
          collection.createdAt, collection.updatedAt]))));
  }

  /**
   * Claim an idempotency key in the SEC-17 scope (tenant + principal
   * + operation + key). Same scope + fingerprint returns the prior
   * claim as a duplicate; same scope, different fingerprint is
   * IDEMPOTENCY_CONFLICT; another principal is a different scope and
   * learns nothing.
   */
  async claimIdempotency({ tenantId, principal, operation, key, fingerprint, kind, id }) {
    return this.#guard(() => this.#tenant(tenantId, async (tx) => {
      const { rows } = await tx.query(
        "INSERT INTO fees_idempotency_keys " +
          "(tenant_id, principal, operation, idempotency_key, fingerprint, entity_kind, entity_id) " +
          `VALUES (${placeholders(7)}) ` +
          "ON CONFLICT (tenant_id, principal, operation, idempotency_key) DO NOTHING " +
          "RETURNING entity_kind, entity_id",
        [tenantId, principal, operation, key, fingerprint, kind, id]);
      if (rows.length) return { duplicate: false, kind, id };
      const prior = await tx.query(
        "SELECT fingerprint, entity_kind, entity_id FROM fees_idempotency_keys " +
          "WHERE tenant_id = $1 AND principal = $2 AND operation = $3 AND idempotency_key = $4",
        [tenantId, principal, operation, key]);
      if (!prior.rows.length || prior.rows[0].fingerprint !== fingerprint) {
        throw new FeesError("IDEMPOTENCY_CONFLICT",
          "idempotencyKey already used with a different payload");
      }
      return { duplicate: true, kind: prior.rows[0].entity_kind,
        id: prior.rows[0].entity_id };
    }));
  }

  async insertAudit(entry) {
    return this.#guard(() => this.#tenant(entry.tenantId, async (tx) => {
      await tx.query(
        "INSERT INTO fees_audit_log (id, tenant_id, type, actor_id, entity_id, detail, at) " +
          `VALUES (${placeholders(7)}) ON CONFLICT (id) DO NOTHING`,
        [entry.id, entry.tenantId, entry.type, entry.actorId ?? null,
          entry.entityId, JSON.stringify(entry.detail ?? {}), entry.at]);
    }));
  }

  async setKillSwitchFlag(record) {
    return this.#guard(async () => {
      await this.db.query(
        "INSERT INTO fees_kill_switch_history (flag, value, actor_id, reason, created_at) " +
          `VALUES (${placeholders(5)})`,
        [record.flag, Boolean(record.value), record.by,
          record.reason ?? null, record.at]);
      return { ...record };
    });
  }

  // ---- snapshot / hydrate (service connection only; see header) ----

  async loadSnapshot() {
    return this.#guard(async () => {
      const plans = await this.db.query(
        `SELECT ${PLAN_COLS} FROM fees_plans ORDER BY tenant_id, created_at, id`);
      const invoices = await this.db.query(
        `SELECT ${INVOICE_COLS} FROM fees_invoices ORDER BY tenant_id, created_at, id`);
      const collections = await this.db.query(
        `SELECT ${COLLECTION_COLS} FROM fees_collections ORDER BY tenant_id, created_at, id`);
      const discounts = await this.db.query(
        `SELECT ${DISCOUNT_COLS} FROM fees_discounts ORDER BY tenant_id, created_at, id`);
      const idempotency = await this.db.query(
        "SELECT tenant_id, principal, operation, idempotency_key, fingerprint, entity_kind, entity_id " +
          "FROM fees_idempotency_keys ORDER BY tenant_id, principal, operation, idempotency_key");
      const audit = await this.db.query(
        "SELECT id, tenant_id, type, actor_id, entity_id, detail, at " +
          "FROM fees_audit_log ORDER BY at, id");
      const killSwitch = await this.db.query(
        "SELECT flag, value, actor_id, reason, created_at " +
          "FROM fees_kill_switch_history ORDER BY id");
      return {
        plans: plans.rows.map(toPlan),
        invoices: invoices.rows.map(toInvoice),
        collections: collections.rows.map(toCollection),
        discounts: discounts.rows.map(toDiscount),
        idempotency: idempotency.rows.map((r) => ({
          tenantId: r.tenant_id, principal: r.principal,
          operation: r.operation, key: r.idempotency_key,
          fingerprint: r.fingerprint, kind: r.entity_kind, id: r.entity_id,
        })),
        audit: audit.rows.map((r) => ({
          id: r.id, tenantId: r.tenant_id, type: r.type,
          actorId: r.actor_id ?? null, entityId: r.entity_id,
          detail: structuredClone(r.detail ?? {}), at: iso(r.at),
        })),
        killSwitchHistory: killSwitch.rows.map((r) => ({
          flag: r.flag, value: r.value, by: r.actor_id,
          reason: r.reason ?? null, at: iso(r.created_at),
        })),
      };
    });
  }

  async hydrate({ serviceOptions = {} } = {}) {
    const snapshot = await this.loadSnapshot();
    const service = new FeesService(serviceOptions);
    const killSwitch = new KillSwitch({
      now: serviceOptions.now,
      ...(serviceOptions.flags ? { flags: serviceOptions.flags } : {}),
    });
    for (const record of snapshot.killSwitchHistory) {
      if (record.flag in killSwitch.flags) {
        killSwitch.flags[record.flag] = record.value;
      }
    }
    killSwitch.history = snapshot.killSwitchHistory;
    service.killSwitch = killSwitch;
    for (const plan of snapshot.plans) service.plans.set(plan.id, plan);
    for (const invoice of snapshot.invoices) {
      service.invoices.set(invoice.id, invoice);
      const n = Number(String(invoice.invoiceNumber ?? "").replace(/^FEE-/, ""));
      if (Number.isSafeInteger(n) && n > 0) {
        service.invoiceSeq.set(invoice.tenantId,
          Math.max(service.invoiceSeq.get(invoice.tenantId) ?? 0, n));
      }
    }
    for (const collection of snapshot.collections) {
      service.collections.set(collection.id, collection);
      const n = Number(String(collection.receiptNumber ?? "").replace(/^RCPT-/, ""));
      if (Number.isSafeInteger(n) && n > 0) {
        service.receiptSeq.set(collection.tenantId,
          Math.max(service.receiptSeq.get(collection.tenantId) ?? 0, n));
      }
    }
    for (const discount of snapshot.discounts ?? []) {
      service.discounts.set(discount.id, discount);
    }
    for (const claim of snapshot.idempotency) {
      service.idempotency.set(
        JSON.stringify([claim.tenantId, claim.principal, claim.operation, claim.key]),
        { fingerprint: claim.fingerprint, kind: claim.kind, id: claim.id });
    }
    service.audit = snapshot.audit;
    return service;
  }
}

export function createPostgresFeesStore(db) {
  return new PostgresFeesStore(db);
}

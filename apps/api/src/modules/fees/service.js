import { randomUUID } from "node:crypto";
import { fail } from "./errors.js";
import { KillSwitch } from "./kill-switch.js";
import { assertAmountMinor, assertCurrency, sumMinor } from "./money.js";

/**
 * Fees: fee plans -> invoices -> collections (institution fee collection).
 *
 * HONEST PAID RULE — an invoice is `paid` only when SETTLED collections
 * cover the payable amount, and a collection settles only on proof:
 *  - manual (cash / bank_transfer / mobile_banking_manual): recorded as
 *    `pending_verification`; a DIFFERENT staff member must verify it
 *    (four-eyes) before it counts. Recording cash never pays an invoice.
 *  - gateway: only via an injected `paymentVerifier` port (the payments
 *    module in the parent app). No verifier configured =>
 *    PROVIDER_NOT_CONFIGURED and nothing is created. A "verified" claim
 *    without an exact amount+currency echo => `quarantined`, not settled.
 * There is deliberately NO API to set an invoice/collection status, and
 * status-like fields in input are rejected (mass-assignment guard).
 * Pending money never reduces outstanding and never appears as collected
 * in summaries. Waivers are shown separately from money collected; a
 * fully waived invoice is `waived`, never `paid`.
 *
 * In-memory reference store (local dev/tests), not production persistence;
 * migrations/0001_fees.sql mirrors these rules in PostgreSQL.
 *
 * Idempotency keys are scoped tenant+principal+operation (SEC-17,
 * Wave 15). Principal is the acting account for fee-plan creation,
 * the payer account for invoice creation (so a second staff member's
 * retry of the same deterministic key dedupes instead of issuing a
 * duplicate invoice), and the invoice resource for waiver / late-fee
 * / collection (staff-on-resource work: cross-staff retries dedupe
 * instead of double-waiving or double-recording cash). Another
 * principal reusing a key gets neither a replay nor a conflict oracle.
 */

export const INVOICE_STATUSES = Object.freeze([
  "draft", "issued", "partially_paid", "paid", "overdue", "void", "waived",
]);
export const COLLECTION_STATUSES = Object.freeze([
  "pending_verification", "settled", "rejected", "failed", "quarantined", "reversed",
]);
export const DISCOUNT_STATUSES = Object.freeze([
  "pending", "approved", "rejected", "cancelled", "reversed",
]);
export const COLLECTION_METHODS = Object.freeze([
  "cash", "bank_transfer", "mobile_banking_manual", "gateway",
]);
const STAFF = new Set(["owner", "admin", "accountant"]);
const ADMIN = new Set(["owner", "admin"]);
const READ_ROLES = new Set(["owner", "admin", "accountant", "manager", "viewer"]);
const FORBIDDEN_INPUT_FIELDS = ["status", "paid", "isPaid", "settledMinor", "paidMinor", "outstandingMinor", "verifiedBy", "invoiceNumber", "receiptNumber"];
const MAX_BULK = 1000;

const clone = (v) => structuredClone(v);
function reqString(v, field, max = 200) {
  if (typeof v !== "string" || !v.trim() || v.trim().length > max) fail("INVALID_INPUT", `${field} is required (max ${max} chars)`);
  return v.trim();
}
function optString(v, field, max = 500) {
  if (v == null) return null;
  if (typeof v !== "string" || v.length > max) fail("INVALID_INPUT", `${field} must be a string (max ${max} chars)`);
  return v.trim() || null;
}
function assertNoForbiddenFields(input) {
  for (const f of FORBIDDEN_INPUT_FIELDS) {
    if (Object.hasOwn(input ?? {}, f)) fail("INVALID_FIELD", `${f} is computed by the server and must not be sent`);
  }
}
function assertDate(v, field) {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) fail("INVALID_INPUT", `${field} must be YYYY-MM-DD`);
  const d = new Date(`${v}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) fail("INVALID_INPUT", `${field} is not a real date`);
  return v;
}
function validateItems(items) {
  if (!Array.isArray(items) || items.length < 1 || items.length > 50) fail("INVALID_INPUT", "items must be an array of 1-50 fee heads");
  const seen = new Set();
  return items.map((it) => {
    const code = reqString(it?.code, "items[].code", 64);
    if (seen.has(code)) fail("INVALID_INPUT", `duplicate fee head code: ${code}`);
    seen.add(code);
    const labelBn = optString(it?.labelBn, "items[].labelBn");
    const labelEn = optString(it?.labelEn, "items[].labelEn");
    let classIds = [];
    if (it?.classIds != null) {
      if (!Array.isArray(it.classIds) || it.classIds.length > 50) fail("INVALID_INPUT", "items[].classIds must be an array of at most 50 class ids");
      classIds = [...new Set(it.classIds.map((c) => reqString(c, "items[].classIds[]", 128)))];
    }
    return { code, label: reqString(it?.label, "items[].label"), labelBn, labelEn, classIds, amountMinor: assertAmountMinor(it?.amountMinor, "items[].amountMinor"), kind: "fee" };
  });
}
const fingerprint = (obj) => JSON.stringify(obj, Object.keys(obj).sort());

export class FeesService {
  constructor({ enabled = true, flags = {}, now = () => new Date().toISOString(), paymentVerifier = null, mutationLimitPerMinute = 600 } = {}) {
    this.mutationLimitPerMinute = mutationLimitPerMinute;
    this.mutationRate = new Map(); // tenant+actor+minute -> count (abuse cap, in-memory)
    this.now = now;
    this.killSwitch = new KillSwitch({ enabled, flags, now });
    this.paymentVerifier = paymentVerifier; // async port; null = no gateway, honestly unavailable
    this.plans = new Map();
    this.invoices = new Map();
    this.collections = new Map();
    this.discounts = new Map(); // steps 251-255: fee_discounts
    this.idempotency = new Map(); // SEC-17 scope JSON [tenant, principal, op, key] -> {fingerprint, kind, id}
    this.invoiceSeq = new Map(); // tenantId -> last invoice number
    this.receiptSeq = new Map();
    this.audit = [];
  }

  // ---- actor / access -------------------------------------------------
  #actor(tenantId, actor) {
    reqString(tenantId, "tenantId", 128);
    if (!actor || typeof actor !== "object") fail("ACTOR_REQUIRED", "actor {accountId, tenantId, role} is required");
    reqString(actor.accountId, "actor.accountId", 128);
    if (!actor.isOps && actor.tenantId !== tenantId) fail("NOT_FOUND", "not found");
    return actor;
  }
  #requireStaff(actor, roles = STAFF) {
    if (actor.isOps || !roles.has(actor.role)) fail("FORBIDDEN", "insufficient role for this operation");
    // Abuse cap on money mutations (reads stay unlimited). Host
    // rate limiting still applies in front of this.
    const bucket = JSON.stringify([actor.tenantId, actor.accountId, this.now().slice(0, 16)]);
    const n = (this.mutationRate.get(bucket) ?? 0) + 1;
    this.mutationRate.set(bucket, n);
    if (n > this.mutationLimitPerMinute) fail("RATE_LIMITED", "too many fee mutations; retry in a minute");
  }
  #canReadInvoice(actor, inv) {
    if (actor.isOps) return true;
    if (READ_ROLES.has(actor.role)) return true;
    if (actor.accountId === inv.payerAccountId) return true; // payer/student: own only
    // Guardian: only children the host session links to this actor
    // (childAccountIds is a host claim, never read from a request body).
    return Array.isArray(actor.childAccountIds) && actor.childAccountIds.includes(inv.payerAccountId);
  }
  #log(tenantId, type, actor, entityId, detail = {}) {
    this.audit.push({ id: randomUUID(), tenantId, type, actorId: actor?.accountId ?? null, entityId, detail, at: this.now() });
  }
  // SEC-17 scope key, JSON-encoded so no component can forge another
  // scope with separator characters.
  #scopeKey(tenantId, principal, op, key) {
    return JSON.stringify([tenantId, principal, op, key]);
  }
  #idem(tenantId, principal, op, key, fp) {
    reqString(key, "idempotencyKey", 128);
    const prior = this.idempotency.get(this.#scopeKey(tenantId, principal, op, key));
    if (prior) {
      if (prior.fingerprint !== fp) fail("IDEMPOTENCY_CONFLICT", "idempotencyKey already used with a different payload");
      return prior;
    }
    return null;
  }
  #claimIdem(tenantId, principal, op, key, fp, kind, id) {
    this.idempotency.set(this.#scopeKey(tenantId, principal, op, key), { fingerprint: fp, kind, id });
  }

  // ---- derived amounts / status ---------------------------------------
  #amounts(inv) {
    let settledMinor = 0, pendingMinor = 0;
    for (const c of this.collections.values()) {
      if (c.invoiceId !== inv.id) continue;
      if (c.status === "settled") settledMinor += c.amountMinor;
      else if (c.status === "pending_verification" || c.status === "quarantined") pendingMinor += c.amountMinor;
    }
    const discountMinor = inv.discountMinor ?? 0;
    const payableMinor = inv.totalMinor - inv.waiverMinor - discountMinor;
    return { settledMinor, pendingMinor, discountMinor, payableMinor, outstandingMinor: payableMinor - settledMinor };
  }
  #deriveStatus(inv) {
    if (inv.status === "draft" || inv.status === "void") return inv.status;
    const { settledMinor, outstandingMinor } = this.#amounts(inv);
    if (outstandingMinor === 0) return settledMinor === 0 && (inv.waiverMinor > 0 || (inv.discountMinor ?? 0) > 0) ? "waived" : "paid";
    return settledMinor > 0 ? "partially_paid" : "issued";
  }
  #view(inv) {
    const a = this.#amounts(inv);
    const status = this.#deriveStatus(inv);
    const today = this.now().slice(0, 10);
    const isOverdue = (status === "issued" || status === "partially_paid") && inv.dueDate < today;
    return {
      ...clone(inv), ...a, status,
      effectiveStatus: isOverdue ? "overdue" : status,
      isOverdue,
      settlementBasis: (() => {
        const parts = [];
        if (a.settledMinor > 0) parts.push("payment");
        if (a.discountMinor > 0) parts.push("discount");
        if (inv.waiverMinor > 0) parts.push("waiver");
        return (status === "paid" || status === "waived") && parts.length ? parts.join("_and_") : null;
      })(),
    };
  }
  #getInvoice(tenantId, actor, invoiceId) {
    const inv = this.invoices.get(invoiceId);
    if (!inv || inv.tenantId !== tenantId || !this.#canReadInvoice(actor, inv)) fail("NOT_FOUND", "invoice not found");
    return inv;
  }
  #getCollection(tenantId, actor, collectionId) {
    const c = this.collections.get(collectionId);
    if (!c || c.tenantId !== tenantId) fail("NOT_FOUND", "collection not found");
    const inv = this.invoices.get(c.invoiceId);
    if (!inv || !this.#canReadInvoice(actor, inv)) fail("NOT_FOUND", "collection not found");
    return c;
  }

  // ---- fee plans --------------------------------------------------------
  createFeePlan(input = {}) {
    const { tenantId, actor, idempotencyKey } = input;
    this.#actor(tenantId, actor); this.#requireStaff(actor, ADMIN);
    this.killSwitch.assertEnabled("invoicing");
    assertNoForbiddenFields(input);
    const name = reqString(input.name, "name");
    const currency = assertCurrency(input.currency);
    const items = validateItems(input.items);
    const fp = fingerprint({ name, currency, items: JSON.stringify(items) });
    const prior = this.#idem(tenantId, `account:${actor.accountId}`, "createFeePlan", idempotencyKey, fp);
    if (prior) return { ...clone(this.plans.get(prior.id)), duplicate: true };
    const plan = {
      id: randomUUID(), tenantId, name, currency, items,
      totalMinor: sumMinor(items.map((i) => i.amountMinor)),
      active: true, createdBy: actor.accountId, createdAt: this.now(), updatedAt: this.now(),
    };
    this.plans.set(plan.id, plan);
    this.#claimIdem(tenantId, `account:${actor.accountId}`, "createFeePlan", idempotencyKey, fp, "plan", plan.id);
    this.#log(tenantId, "fee_plan.created", actor, plan.id, { totalMinor: plan.totalMinor, currency });
    return clone(plan);
  }
  deactivateFeePlan({ tenantId, actor, planId } = {}) {
    this.#actor(tenantId, actor); this.#requireStaff(actor, ADMIN);
    this.killSwitch.assertEnabled("invoicing");
    const plan = this.plans.get(planId);
    if (!plan || plan.tenantId !== tenantId) fail("NOT_FOUND", "fee plan not found");
    plan.active = false; plan.updatedAt = this.now();
    this.#log(tenantId, "fee_plan.deactivated", actor, plan.id);
    return clone(plan);
  }
  listFeePlans({ tenantId, actor } = {}) {
    this.#actor(tenantId, actor);
    if (!actor.isOps && !READ_ROLES.has(actor.role)) fail("FORBIDDEN", "insufficient role");
    return [...this.plans.values()].filter((p) => p.tenantId === tenantId).map(clone);
  }

  // ---- invoices ---------------------------------------------------------
  #buildInvoice(tenantId, actor, { payerAccountId, plan, items, currency, periodLabel, dueDate, classId = null }) {
    return {
      id: randomUUID(), tenantId, payerAccountId, classId,
      feePlanId: plan?.id ?? null, periodLabel, currency,
      items: clone(items), totalMinor: sumMinor(items.map((i) => i.amountMinor)),
      waiverMinor: 0, discountMinor: 0, status: "draft", invoiceNumber: null, dueDate,
      issuedAt: null, voidReason: null, createdBy: actor.accountId,
      createdAt: this.now(), updatedAt: this.now(),
    };
  }
  // A fee head applies to every class when classIds is empty, else
  // only to the listed classes. Charging a class snapshots only its
  // applicable heads, so a later plan edit can never rewrite a charge.
  #applicableItems(items, classId) {
    if (!classId) return items;
    const applicable = items.filter((i) => !i.classIds?.length || i.classIds.includes(classId));
    if (!applicable.length) fail("INVALID_INPUT", `no fee head applies to class ${classId}`);
    return applicable;
  }
  createInvoice(input = {}) {
    const { tenantId, actor, idempotencyKey } = input;
    this.#actor(tenantId, actor); this.#requireStaff(actor);
    this.killSwitch.assertEnabled("invoicing");
    assertNoForbiddenFields(input);
    const payerAccountId = reqString(input.payerAccountId, "payerAccountId", 128);
    const periodLabel = reqString(input.periodLabel, "periodLabel", 64);
    const dueDate = assertDate(input.dueDate, "dueDate");
    const classId = optString(input.classId, "classId", 128);
    let plan = null, items, currency;
    if (input.feePlanId) {
      plan = this.plans.get(input.feePlanId);
      if (!plan || plan.tenantId !== tenantId) fail("NOT_FOUND", "fee plan not found");
      if (!plan.active) fail("PLAN_INACTIVE", "fee plan is deactivated; existing invoices are unaffected");
      items = plan.items; currency = plan.currency;
    } else {
      items = validateItems(input.items); currency = assertCurrency(input.currency);
    }
    items = this.#applicableItems(items, classId);
    const fp = fingerprint({ payerAccountId, periodLabel, dueDate, classId: classId ?? "", feePlanId: plan?.id ?? "", items: JSON.stringify(items), currency });
    const prior = this.#idem(tenantId, `account:${payerAccountId}`, "createInvoice", idempotencyKey, fp);
    if (prior) return { ...this.#view(this.invoices.get(prior.id)), duplicate: true };
    const inv = this.#buildInvoice(tenantId, actor, { payerAccountId, plan, items, currency, periodLabel, dueDate, classId });
    this.invoices.set(inv.id, inv);
    this.#claimIdem(tenantId, `account:${payerAccountId}`, "createInvoice", idempotencyKey, fp, "invoice", inv.id);
    this.#log(tenantId, "invoice.created", actor, inv.id, { payerAccountId, periodLabel, totalMinor: inv.totalMinor, currency });
    return this.#view(inv);
  }
  issueInvoice({ tenantId, actor, invoiceId } = {}) {
    this.#actor(tenantId, actor); this.#requireStaff(actor);
    this.killSwitch.assertEnabled("invoicing");
    const inv = this.#getInvoice(tenantId, actor, invoiceId);
    if (inv.status !== "draft") fail("INVALID_STATE", `only a draft invoice can be issued (current: ${this.#deriveStatus(inv)})`);
    const seq = (this.invoiceSeq.get(tenantId) ?? 0) + 1;
    this.invoiceSeq.set(tenantId, seq);
    inv.invoiceNumber = `FEE-${String(seq).padStart(6, "0")}`;
    inv.status = "issued"; inv.issuedAt = this.now(); inv.updatedAt = this.now();
    this.#log(tenantId, "invoice.issued", actor, inv.id, { invoiceNumber: inv.invoiceNumber });
    return this.#view(inv);
  }
  /** Bulk: one issued invoice per payer for a plan+period. Re-runs skip payers who already have a live invoice for that plan+period. */
  generateInvoices(input = {}) {
    const { tenantId, actor, feePlanId, dueDate } = input;
    this.#actor(tenantId, actor); this.#requireStaff(actor);
    this.killSwitch.assertEnabled("invoicing");
    assertNoForbiddenFields(input);
    const periodLabel = reqString(input.periodLabel, "periodLabel", 64);
    assertDate(dueDate, "dueDate");
    if (!Array.isArray(input.payerAccountIds) || input.payerAccountIds.length < 1 || input.payerAccountIds.length > MAX_BULK) {
      fail("INVALID_INPUT", `payerAccountIds must be an array of 1-${MAX_BULK}`);
    }
    const payers = [...new Set(input.payerAccountIds.map((p) => reqString(p, "payerAccountIds[]", 128)))];
    const plan = this.plans.get(feePlanId);
    if (!plan || plan.tenantId !== tenantId) fail("NOT_FOUND", "fee plan not found");
    if (!plan.active) fail("PLAN_INACTIVE", "fee plan is deactivated");
    const classId = optString(input.classId, "classId", 128);
    const items = this.#applicableItems(plan.items, classId); // validate before any write
    // Validate everything before writing anything (atomic bulk).
    const created = [], skipped = [];
    for (const payerAccountId of payers) {
      const existing = [...this.invoices.values()].find((i) =>
        i.tenantId === tenantId && i.payerAccountId === payerAccountId &&
        i.feePlanId === plan.id && i.periodLabel === periodLabel && i.status !== "void");
      if (existing) { skipped.push({ payerAccountId, invoiceId: existing.id, reason: "already_exists" }); continue; }
      const inv = this.#buildInvoice(tenantId, actor, { payerAccountId, plan, items, currency: plan.currency, periodLabel, dueDate, classId });
      this.invoices.set(inv.id, inv);
      created.push(this.issueInvoice({ tenantId, actor, invoiceId: inv.id }));
    }
    this.#log(tenantId, "invoice.bulk_generated", actor, plan.id, { periodLabel, created: created.length, skipped: skipped.length });
    return { created, skipped };
  }
  voidInvoice({ tenantId, actor, invoiceId, reason } = {}) {
    this.#actor(tenantId, actor); this.#requireStaff(actor, ADMIN);
    this.killSwitch.assertEnabled("invoicing");
    const inv = this.#getInvoice(tenantId, actor, invoiceId);
    reqString(reason, "reason");
    if (inv.status === "void") fail("INVALID_STATE", "invoice is already void");
    const { settledMinor, pendingMinor } = this.#amounts(inv);
    if (settledMinor > 0) fail("INVALID_STATE", "an invoice with settled collections cannot be voided; reverse the collections first");
    if (pendingMinor > 0) fail("PENDING_COLLECTIONS", "reject pending collections before voiding");
    inv.status = "void"; inv.voidReason = reason.trim(); inv.updatedAt = this.now();
    this.#log(tenantId, "invoice.voided", actor, inv.id, { reason: inv.voidReason });
    return this.#view(inv);
  }
  getInvoice({ tenantId, actor, invoiceId } = {}) {
    this.#actor(tenantId, actor);
    return this.#view(this.#getInvoice(tenantId, actor, invoiceId));
  }
  listInvoices({ tenantId, actor, payerAccountId = null, effectiveStatus = null } = {}) {
    this.#actor(tenantId, actor);
    if (effectiveStatus && !INVOICE_STATUSES.includes(effectiveStatus)) fail("INVALID_INPUT", `unknown status: ${effectiveStatus}`);
    return [...this.invoices.values()]
      .filter((i) => i.tenantId === tenantId && this.#canReadInvoice(actor, i))
      .filter((i) => !payerAccountId || i.payerAccountId === payerAccountId)
      .map((i) => this.#view(i))
      .filter((i) => !effectiveStatus || i.effectiveStatus === effectiveStatus)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  }

  // ---- adjustments (waiver / late fee) ----------------------------------
  applyWaiver({ tenantId, actor, invoiceId, amountMinor, reason, idempotencyKey } = {}) {
    this.#actor(tenantId, actor); this.#requireStaff(actor, ADMIN);
    this.killSwitch.assertEnabled("adjustments");
    const inv = this.#getInvoice(tenantId, actor, invoiceId);
    assertAmountMinor(amountMinor); reqString(reason, "reason");
    const fp = fingerprint({ invoiceId, amountMinor, reason: reason.trim() });
    const prior = this.#idem(tenantId, `resource:invoice:${inv.id}`, "applyWaiver", idempotencyKey, fp);
    if (prior) return { ...this.#view(inv), duplicate: true };
    const status = this.#deriveStatus(inv);
    if (!["issued", "partially_paid"].includes(status)) fail("INVALID_STATE", `cannot waive a ${status} invoice`);
    const { outstandingMinor, pendingMinor } = this.#amounts(inv);
    if (amountMinor > outstandingMinor - pendingMinor) {
      fail("WAIVER_EXCEEDS_OUTSTANDING", "waiver exceeds outstanding minus pending collections");
    }
    inv.waiverMinor += amountMinor; inv.updatedAt = this.now();
    this.#claimIdem(tenantId, `resource:invoice:${inv.id}`, "applyWaiver", idempotencyKey, fp, "invoice", inv.id);
    this.#log(tenantId, "invoice.waiver_applied", actor, inv.id, { amountMinor, reason: reason.trim() });
    return this.#view(inv);
  }
  assessLateFee({ tenantId, actor, invoiceId, amountMinor, reason, idempotencyKey } = {}) {
    this.#actor(tenantId, actor); this.#requireStaff(actor);
    this.killSwitch.assertEnabled("adjustments");
    const inv = this.#getInvoice(tenantId, actor, invoiceId);
    assertAmountMinor(amountMinor); reqString(reason, "reason");
    const fp = fingerprint({ invoiceId, amountMinor, reason: reason.trim() });
    const prior = this.#idem(tenantId, `resource:invoice:${inv.id}`, "assessLateFee", idempotencyKey, fp);
    if (prior) return { ...this.#view(inv), duplicate: true };
    const view = this.#view(inv);
    if (!view.isOverdue) fail("INVALID_STATE", "late fee can only be assessed on an overdue invoice");
    inv.items.push({ code: `late_fee_${inv.items.filter((i) => i.kind === "late_fee").length + 1}`, label: "Late fee", amountMinor, kind: "late_fee" });
    inv.totalMinor = sumMinor(inv.items.map((i) => i.amountMinor));
    inv.updatedAt = this.now();
    this.#claimIdem(tenantId, `resource:invoice:${inv.id}`, "assessLateFee", idempotencyKey, fp, "invoice", inv.id);
    this.#log(tenantId, "invoice.late_fee_assessed", actor, inv.id, { amountMinor, reason: reason.trim() });
    return this.#view(inv);
  }

  // ---- collections --------------------------------------------------------
  async recordCollection(input = {}) {
    const { tenantId, actor, invoiceId, method, idempotencyKey } = input;
    this.#actor(tenantId, actor); this.#requireStaff(actor);
    this.killSwitch.assertEnabled("collection");
    assertNoForbiddenFields(input);
    if (!COLLECTION_METHODS.includes(method)) fail("INVALID_INPUT", `method must be one of ${COLLECTION_METHODS.join(", ")}`);
    const amountMinor = assertAmountMinor(input.amountMinor);
    const reference = reqString(input.reference, "reference", 128);
    const inv = this.#getInvoice(tenantId, actor, invoiceId);
    const fp = fingerprint({ invoiceId, method, amountMinor, reference });
    const prior = this.#idem(tenantId, `resource:invoice:${inv.id}`, "recordCollection", idempotencyKey, fp);
    if (prior) {
      const existing = this.collections.get(prior.id);
      // Retry of an unsettled gateway collection re-checks proof on the SAME record.
      if (existing.method === "gateway" && ["pending_verification", "quarantined"].includes(existing.status)) {
        return this.#verifyGateway(existing, actor);
      }
      return { ...clone(existing), duplicate: true, invoice: this.#view(inv) };
    }
    const status = this.#deriveStatus(inv);
    if (!["issued", "partially_paid"].includes(status)) fail("INVALID_STATE", `cannot collect against a ${status} invoice`);
    const { outstandingMinor, pendingMinor } = this.#amounts(inv);
    if (amountMinor > outstandingMinor - pendingMinor) {
      fail("OVERPAYMENT", "collection exceeds outstanding minus pending collections; overpayment/credit is not accepted");
    }
    if (method === "gateway" && !this.paymentVerifier) {
      fail("PROVIDER_NOT_CONFIGURED", "no payment gateway verifier is configured; nothing was collected");
    }
    const c = {
      id: randomUUID(), tenantId, invoiceId, amountMinor, currency: inv.currency, method, reference,
      status: "pending_verification", recordedBy: actor.accountId,
      verifiedBy: null, verifiedAt: null, receiptNumber: null,
      gatewayRef: null, mismatch: null, lastError: null,
      rejectReason: null, reversal: null,
      createdAt: this.now(), updatedAt: this.now(),
    };
    this.collections.set(c.id, c);
    this.#claimIdem(tenantId, `resource:invoice:${inv.id}`, "recordCollection", idempotencyKey, fp, "collection", c.id);
    this.#log(tenantId, "collection.recorded", actor, c.id, { invoiceId, method, amountMinor });
    if (method === "gateway") return this.#verifyGateway(c, actor);
    return { ...clone(c), invoice: this.#view(inv) };
  }

  async #verifyGateway(c, actor) {
    const inv = this.invoices.get(c.invoiceId);
    let result;
    try {
      result = await this.paymentVerifier({
        tenantId: c.tenantId, invoiceId: c.invoiceId, reference: c.reference,
        amountMinor: c.amountMinor, currency: c.currency,
      });
    } catch (err) {
      c.lastError = String(err?.message ?? err).slice(0, 500); c.updatedAt = this.now();
      this.#log(c.tenantId, "collection.gateway_error", actor, c.id, { error: c.lastError });
      fail("PROVIDER_ERROR", `gateway verification failed; collection stays pending_verification (${c.lastError})`);
    }
    if (result?.status === "verified") {
      if (result.amountMinor !== c.amountMinor || result.currency !== c.currency) {
        c.status = "quarantined";
        c.mismatch = { expectedAmountMinor: c.amountMinor, expectedCurrency: c.currency, gotAmountMinor: result.amountMinor ?? null, gotCurrency: result.currency ?? null };
        c.updatedAt = this.now();
        this.#log(c.tenantId, "collection.quarantined", actor, c.id, c.mismatch);
        return { ...clone(c), invoice: this.#view(inv) };
      }
      c.gatewayRef = optString(result.gatewayRef, "gatewayRef", 128);
      this.#settle(c, actor, "gateway");
    } else if (result?.status === "failed") {
      c.status = "failed"; c.rejectReason = optString(result.reason, "reason") ?? "gateway reported failure";
      c.updatedAt = this.now();
      this.#log(c.tenantId, "collection.failed", actor, c.id, { reason: c.rejectReason });
    } else {
      c.status = "pending_verification"; c.updatedAt = this.now(); // claim without proof settles nothing
    }
    return { ...clone(c), invoice: this.#view(inv) };
  }
  async verifyGatewayCollection({ tenantId, actor, collectionId } = {}) {
    this.#actor(tenantId, actor); this.#requireStaff(actor);
    this.killSwitch.assertEnabled("module"); // in-flight money: collection flag does not strand it
    const c = this.#getCollection(tenantId, actor, collectionId);
    if (c.method !== "gateway") fail("INVALID_STATE", "only gateway collections are verified via the gateway");
    if (!["pending_verification", "quarantined"].includes(c.status)) fail("INVALID_STATE", `collection is ${c.status}`);
    if (!this.paymentVerifier) fail("PROVIDER_NOT_CONFIGURED", "no payment gateway verifier is configured");
    return this.#verifyGateway(c, actor);
  }
  #settle(c, actor, proof) {
    const seq = (this.receiptSeq.get(c.tenantId) ?? 0) + 1;
    this.receiptSeq.set(c.tenantId, seq);
    c.status = "settled"; c.verifiedBy = actor.accountId; c.verifiedAt = this.now();
    c.receiptNumber = `RCPT-${String(seq).padStart(6, "0")}`;
    c.mismatch = null; c.lastError = null; c.updatedAt = this.now();
    const inv = this.invoices.get(c.invoiceId); inv.updatedAt = this.now();
    this.#log(c.tenantId, "collection.settled", actor, c.id, { invoiceId: c.invoiceId, amountMinor: c.amountMinor, proof, receiptNumber: c.receiptNumber });
  }
  /** Manual proof: a different staff member confirms the money was received. */
  verifyCollection({ tenantId, actor, collectionId } = {}) {
    this.#actor(tenantId, actor); this.#requireStaff(actor);
    this.killSwitch.assertEnabled("module");
    const c = this.#getCollection(tenantId, actor, collectionId);
    if (c.method === "gateway") fail("INVALID_STATE", "gateway collections settle only on gateway proof; use verifyGatewayCollection");
    if (c.status !== "pending_verification") fail("INVALID_STATE", `collection is ${c.status}`);
    if (c.recordedBy === actor.accountId) fail("FOUR_EYES_REQUIRED", "the recorder cannot verify their own collection");
    this.#settle(c, actor, "manual_four_eyes");
    return { ...clone(c), invoice: this.#view(this.invoices.get(c.invoiceId)) };
  }
  rejectCollection({ tenantId, actor, collectionId, reason } = {}) {
    this.#actor(tenantId, actor); this.#requireStaff(actor);
    this.killSwitch.assertEnabled("module");
    const c = this.#getCollection(tenantId, actor, collectionId);
    reqString(reason, "reason");
    if (!["pending_verification", "quarantined"].includes(c.status)) fail("INVALID_STATE", `collection is ${c.status}`);
    c.status = "rejected"; c.rejectReason = reason.trim(); c.updatedAt = this.now();
    this.#log(tenantId, "collection.rejected", actor, c.id, { reason: c.rejectReason });
    return { ...clone(c), invoice: this.#view(this.invoices.get(c.invoiceId)) };
  }
  /** Records a proven return of money; does not itself move money at a gateway. */
  reverseCollection({ tenantId, actor, collectionId, reason, proofRef } = {}) {
    this.#actor(tenantId, actor); this.#requireStaff(actor, ADMIN);
    this.killSwitch.assertEnabled("module");
    const c = this.#getCollection(tenantId, actor, collectionId);
    reqString(reason, "reason"); reqString(proofRef, "proofRef", 128);
    if (c.status !== "settled") fail("INVALID_STATE", `only a settled collection can be reversed (current: ${c.status})`);
    c.status = "reversed";
    c.reversal = { reason: reason.trim(), proofRef: proofRef.trim(), by: actor.accountId, at: this.now() };
    c.updatedAt = this.now();
    this.#log(tenantId, "collection.reversed", actor, c.id, { reason: c.reversal.reason, proofRef: c.reversal.proofRef });
    return { ...clone(c), invoice: this.#view(this.invoices.get(c.invoiceId)) };
  }
  getCollection({ tenantId, actor, collectionId } = {}) {
    this.#actor(tenantId, actor);
    return clone(this.#getCollection(tenantId, actor, collectionId));
  }
  listCollections({ tenantId, actor, invoiceId = null, status = null } = {}) {
    this.#actor(tenantId, actor);
    if (status && !COLLECTION_STATUSES.includes(status)) fail("INVALID_INPUT", `unknown status: ${status}`);
    if (invoiceId) this.#getInvoice(tenantId, actor, invoiceId);
    return [...this.collections.values()]
      .filter((c) => c.tenantId === tenantId && (!invoiceId || c.invoiceId === invoiceId) && (!status || c.status === status))
      .filter((c) => this.#canReadInvoice(actor, this.invoices.get(c.invoiceId)))
      .map(clone)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  }
  /** A receipt exists only for settled money. */
  getReceipt({ tenantId, actor, collectionId } = {}) {
    this.#actor(tenantId, actor);
    const c = this.#getCollection(tenantId, actor, collectionId);
    if (c.status !== "settled") fail("NOT_SETTLED", `no receipt: collection is ${c.status}, not settled`);
    const inv = this.invoices.get(c.invoiceId);
    return {
      receiptNumber: c.receiptNumber, invoiceNumber: inv.invoiceNumber, invoiceId: inv.id,
      payerAccountId: inv.payerAccountId, periodLabel: inv.periodLabel,
      amountMinor: c.amountMinor, currency: c.currency, method: c.method, reference: c.reference,
      verifiedAt: c.verifiedAt, invoice: this.#view(inv),
    };
  }

  // ---- discounts (steps 251-255): requested by staff, approved by a
  // DIFFERENT admin; never self-approved, never counted as money. ----
  requestDiscount(input = {}) {
    const { tenantId, actor, invoiceId, idempotencyKey } = input;
    this.#actor(tenantId, actor); this.#requireStaff(actor);
    this.killSwitch.assertEnabled("adjustments");
    assertNoForbiddenFields(input);
    const inv = this.#getInvoice(tenantId, actor, invoiceId);
    const reason = reqString(input.reason, "reason");
    const kind = input.kind ?? "fixed";
    if (!["fixed", "percent"].includes(kind)) fail("INVALID_INPUT", "kind must be fixed or percent");
    let amountMinor, percent = null;
    if (kind === "percent") {
      percent = input.percent;
      if (!Number.isInteger(percent) || percent < 1 || percent > 100) fail("INVALID_INPUT", "percent must be an integer 1-100");
      // Server-computed on the charged total, floored to minor units;
      // the computed amount is snapshotted and disclosed, never rounded up.
      amountMinor = Math.floor((inv.totalMinor * percent) / 100);
      if (amountMinor < 1) fail("INVALID_AMOUNT", "percent discount computes to zero minor units");
    } else {
      amountMinor = assertAmountMinor(input.amountMinor);
    }
    const fp = fingerprint({ invoiceId, kind, amountMinor, percent: percent ?? 0, reason });
    const prior = this.#idem(tenantId, `resource:invoice:${inv.id}`, "requestDiscount", idempotencyKey, fp);
    if (prior) return { ...clone(this.discounts.get(prior.id)), duplicate: true, invoice: this.#view(inv) };
    const status = this.#deriveStatus(inv);
    if (!["issued", "partially_paid"].includes(status)) fail("INVALID_STATE", `cannot discount a ${status} invoice`);
    const { outstandingMinor, pendingMinor } = this.#amounts(inv);
    if (amountMinor > outstandingMinor - pendingMinor) fail("DISCOUNT_EXCEEDS_OUTSTANDING", "discount exceeds outstanding minus pending collections");
    const d = {
      id: randomUUID(), tenantId, invoiceId, kind, percent, amountMinor, reason,
      status: "pending", requestedBy: actor.accountId, decidedBy: null, decidedAt: null,
      decisionReason: null, reversal: null, createdAt: this.now(), updatedAt: this.now(),
    };
    this.discounts.set(d.id, d);
    this.#claimIdem(tenantId, `resource:invoice:${inv.id}`, "requestDiscount", idempotencyKey, fp, "discount", d.id);
    this.#log(tenantId, "discount.requested", actor, d.id, { invoiceId, kind, percent, amountMinor });
    return { ...clone(d), invoice: this.#view(inv) }; // pending discount changes no amount
  }
  #getDiscount(tenantId, actor, discountId) {
    const d = this.discounts.get(discountId);
    if (!d || d.tenantId !== tenantId) fail("NOT_FOUND", "discount not found");
    this.#getInvoice(tenantId, actor, d.invoiceId); // payer/guardian scope
    return d;
  }
  approveDiscount({ tenantId, actor, discountId } = {}) {
    this.#actor(tenantId, actor); this.#requireStaff(actor, ADMIN);
    this.killSwitch.assertEnabled("adjustments");
    const d = this.#getDiscount(tenantId, actor, discountId);
    if (d.status !== "pending") fail("INVALID_STATE", `discount is ${d.status}`);
    if (d.requestedBy === actor.accountId) fail("FOUR_EYES_REQUIRED", "the requester cannot approve their own discount");
    const inv = this.invoices.get(d.invoiceId);
    const status = this.#deriveStatus(inv);
    if (!["issued", "partially_paid"].includes(status)) fail("INVALID_STATE", `cannot discount a ${status} invoice`);
    const { outstandingMinor, pendingMinor } = this.#amounts(inv);
    if (d.amountMinor > outstandingMinor - pendingMinor) fail("DISCOUNT_EXCEEDS_OUTSTANDING", "discount no longer fits outstanding minus pending collections");
    inv.discountMinor = (inv.discountMinor ?? 0) + d.amountMinor; inv.updatedAt = this.now();
    d.status = "approved"; d.decidedBy = actor.accountId; d.decidedAt = this.now(); d.updatedAt = this.now();
    this.#log(tenantId, "discount.approved", actor, d.id, { invoiceId: d.invoiceId, amountMinor: d.amountMinor });
    return { ...clone(d), invoice: this.#view(inv) };
  }
  rejectDiscount({ tenantId, actor, discountId, reason } = {}) {
    this.#actor(tenantId, actor); this.#requireStaff(actor, ADMIN);
    this.killSwitch.assertEnabled("adjustments");
    const d = this.#getDiscount(tenantId, actor, discountId);
    reqString(reason, "reason");
    if (d.status !== "pending") fail("INVALID_STATE", `discount is ${d.status}`);
    if (d.requestedBy === actor.accountId) fail("FOUR_EYES_REQUIRED", "the requester cannot reject their own discount; cancel it instead");
    d.status = "rejected"; d.decidedBy = actor.accountId; d.decidedAt = this.now();
    d.decisionReason = reason.trim(); d.updatedAt = this.now();
    this.#log(tenantId, "discount.rejected", actor, d.id, { invoiceId: d.invoiceId, reason: d.decisionReason });
    return { ...clone(d), invoice: this.#view(this.invoices.get(d.invoiceId)) };
  }
  cancelDiscount({ tenantId, actor, discountId } = {}) {
    this.#actor(tenantId, actor); this.#requireStaff(actor);
    this.killSwitch.assertEnabled("adjustments");
    const d = this.#getDiscount(tenantId, actor, discountId);
    if (d.status !== "pending") fail("INVALID_STATE", `discount is ${d.status}`);
    if (d.requestedBy !== actor.accountId && !ADMIN.has(actor.role)) fail("FORBIDDEN", "only the requester or an admin can cancel a pending discount");
    d.status = "cancelled"; d.decidedBy = actor.accountId; d.decidedAt = this.now(); d.updatedAt = this.now();
    this.#log(tenantId, "discount.cancelled", actor, d.id, { invoiceId: d.invoiceId });
    return { ...clone(d), invoice: this.#view(this.invoices.get(d.invoiceId)) };
  }
  /** Undo an approved discount; honestly re-opens the outstanding amount. */
  reverseDiscount({ tenantId, actor, discountId, reason } = {}) {
    this.#actor(tenantId, actor); this.#requireStaff(actor, ADMIN);
    this.killSwitch.assertEnabled("adjustments");
    const d = this.#getDiscount(tenantId, actor, discountId);
    reqString(reason, "reason");
    if (d.status !== "approved") fail("INVALID_STATE", `only an approved discount can be reversed (current: ${d.status})`);
    if (d.decidedBy === actor.accountId) fail("FOUR_EYES_REQUIRED", "the approver cannot reverse their own discount approval");
    const inv = this.invoices.get(d.invoiceId);
    if (inv.status === "void") fail("INVALID_STATE", "invoice is void");
    inv.discountMinor = (inv.discountMinor ?? 0) - d.amountMinor; inv.updatedAt = this.now();
    d.status = "reversed"; d.reversal = { reason: reason.trim(), by: actor.accountId, at: this.now() }; d.updatedAt = this.now();
    this.#log(tenantId, "discount.reversed", actor, d.id, { invoiceId: d.invoiceId, amountMinor: d.amountMinor, reason: d.reversal.reason });
    return { ...clone(d), invoice: this.#view(inv) };
  }
  listDiscounts({ tenantId, actor, invoiceId = null, status = null } = {}) {
    this.#actor(tenantId, actor);
    if (status && !DISCOUNT_STATUSES.includes(status)) fail("INVALID_INPUT", `unknown status: ${status}`);
    if (invoiceId) this.#getInvoice(tenantId, actor, invoiceId);
    return [...this.discounts.values()]
      .filter((d) => d.tenantId === tenantId && (!invoiceId || d.invoiceId === invoiceId) && (!status || d.status === status))
      .filter((d) => this.#canReadInvoice(actor, this.invoices.get(d.invoiceId)))
      .map(clone)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  }
  /** Guardian/self/staff statement: charges, discount, waiver, settled,
   * pending and outstanding kept separate; pending is never "paid". */
  payerStatement({ tenantId, actor, payerAccountId } = {}) {
    this.#actor(tenantId, actor);
    reqString(payerAccountId, "payerAccountId", 128);
    const allowed = actor.isOps || READ_ROLES.has(actor.role) ||
      actor.accountId === payerAccountId ||
      (Array.isArray(actor.childAccountIds) && actor.childAccountIds.includes(payerAccountId));
    if (!allowed) fail("NOT_FOUND", "statement not found");
    const invoices = [...this.invoices.values()]
      .filter((i) => i.tenantId === tenantId && i.payerAccountId === payerAccountId && i.status !== "draft" && i.status !== "void")
      .map((i) => this.#view(i))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    const sum = (f) => invoices.reduce((t, i) => t + f(i), 0);
    return {
      tenantId, payerAccountId, invoiceCount: invoices.length, invoices,
      totalMinor: sum((i) => i.totalMinor), discountMinor: sum((i) => i.discountMinor),
      waiverMinor: sum((i) => i.waiverMinor), payableMinor: sum((i) => i.payableMinor),
      settledMinor: sum((i) => i.settledMinor), pendingMinor: sum((i) => i.pendingMinor),
      outstandingMinor: sum((i) => i.outstandingMinor),
    };
  }
  /** Anti-forgery check: a receipt number is valid only while its
   * collection stays settled; other payers learn nothing (NOT_FOUND). */
  verifyReceipt({ tenantId, actor, receiptNumber } = {}) {
    this.#actor(tenantId, actor);
    reqString(receiptNumber, "receiptNumber", 64);
    const c = [...this.collections.values()].find((x) => x.tenantId === tenantId && x.receiptNumber === receiptNumber.trim());
    if (!c || !this.#canReadInvoice(actor, this.invoices.get(c.invoiceId))) fail("NOT_FOUND", "receipt not found");
    const inv = this.invoices.get(c.invoiceId);
    return {
      valid: c.status === "settled", status: c.status, receiptNumber: c.receiptNumber,
      invoiceNumber: inv.invoiceNumber, payerAccountId: inv.payerAccountId,
      amountMinor: c.amountMinor, currency: c.currency, verifiedAt: c.verifiedAt,
    };
  }

  // ---- reporting / audit --------------------------------------------------
  /** Collected = settled only. Pending/quarantined are reported separately, never as income. */
  collectionSummary({ tenantId, actor, currency = null } = {}) {
    this.#actor(tenantId, actor);
    if (!actor.isOps && !READ_ROLES.has(actor.role)) fail("FORBIDDEN", "insufficient role");
    const invoices = [...this.invoices.values()]
      .filter((i) => i.tenantId === tenantId && i.status !== "draft" && i.status !== "void")
      .filter((i) => !currency || i.currency === currency)
      .map((i) => this.#view(i));
    const byStatus = Object.fromEntries(INVOICE_STATUSES.map((s) => [s, 0]));
    let payableMinor = 0, collectedMinor = 0, outstandingMinor = 0, pendingVerificationMinor = 0, waivedMinor = 0, discountMinor = 0;
    for (const i of invoices) {
      byStatus[i.effectiveStatus] += 1;
      payableMinor += i.payableMinor; collectedMinor += i.settledMinor;
      outstandingMinor += i.outstandingMinor; pendingVerificationMinor += i.pendingMinor;
      waivedMinor += i.waiverMinor; discountMinor += i.discountMinor;
    }
    return { tenantId, currency, invoiceCount: invoices.length, byStatus, payableMinor, collectedMinor, outstandingMinor, pendingVerificationMinor, waivedMinor, discountMinor };
  }
  auditLog({ tenantId, actor } = {}) {
    this.#actor(tenantId, actor);
    if (!actor.isOps && !ADMIN.has(actor.role)) fail("FORBIDDEN", "audit log is owner/admin/ops only");
    return clone(this.audit.filter((a) => a.tenantId === tenantId));
  }
  setKillSwitch(flag, value, opts) { return this.killSwitch.set(flag, value, opts); }
}

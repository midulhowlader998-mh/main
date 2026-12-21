// Invoice service (steps 106-110, চালান). Fail-closed by construction:
//  - amounts are server-computed from the price-book + tax ports; client
//    amounts are rejected, never trusted; a missing port blocks honestly;
//  - draft -> issued -> paid/void; issued lines/amounts are immutable,
//    correction is void (unpaid) or a credit note (paid) + a new invoice;
//  - "paid" comes only from a host-verified payment event whose amount and
//    currency match exactly; pay() only opens a gateway checkout;
//  - every money transition posts balanced double-entry ledger entries via
//    the ledger port first; if that fails, no state changes and the payment
//    event is not consumed, so a retry can complete it;
//  - subscription-event dedupe + scoped idempotency stop double invoicing;
//  - tenant isolation + role matrix on every read/write; probing other
//    tenants' numbers is indistinguishable from missing and rate-limited.
import { createHash, randomUUID } from "node:crypto";
import { fail } from "./errors.js";
import { renderInvoicePdf } from "./pdf.js";

export const INVOICE_STATUSES = Object.freeze(["draft", "issued", "paid", "void"]);
export const ROLES = Object.freeze(
  ["tenant_owner", "accountant", "platform_admin", "system", "member"]);
const MESSAGES = {
  draft:  { bn: "খসড়া — এখনো জারি হয়নি", en: "Draft — not issued yet" },
  issued: { bn: "জারি করা — পরিশোধ বাকি", en: "Issued — payment due" },
  paid:   { bn: "পরিশোধিত", en: "Paid" },
  void:   { bn: "বাতিল", en: "Void" },
  unknown:{ bn: "অবস্থা অজানা — আটকানো ধরে নিন", en: "Unknown state — treat as blocked" },
};
export const statusMessage = (s, locale = "bn") =>
  (MESSAGES[s] ?? MESSAGES.unknown)[locale === "en" ? "en" : "bn"];

const stable = (v) => Array.isArray(v) ? `[${v.map(stable).join(",")}]`
  : v && typeof v === "object"
    ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(",")}}`
    : JSON.stringify(v) ?? "null";
const hashOf = (v) => createHash("sha256").update(stable(v)).digest("hex");
const isId = (v) => typeof v === "string" && v.length >= 1 && v.length <= 200 && !/[\s\x00-\x1f]/.test(v);
const AMOUNT_FIELDS = ["amountMinor", "unitAmountMinor", "subtotalMinor", "taxMinor",
  "totalMinor", "amount", "price", "unitPrice"];

export class InvoiceService {
  constructor({ priceBook = null, taxEngine = null, ledger = null,
                paymentGateway = null, pdfRenderer = null,
                now = () => Date.now(), idGen = () => randomUUID(),
                enabled = true, probeLimit = 20, probeWindowMs = 60_000 } = {}) {
    this.priceBook = priceBook; this.taxEngine = taxEngine;
    this.ledger = ledger; this.paymentGateway = paymentGateway;
    this.pdfRenderer = pdfRenderer ?? renderInvoicePdf;
    this.now = now; this.idGen = idGen; this.enabled = enabled;
    this.probeLimit = probeLimit; this.probeWindowMs = probeWindowMs;
    this.invoices = new Map();       // id -> record
    this.bySubscriptionEvent = new Map(); // tenant|event -> id
    this.sequences = new Map();      // tenant|prefix -> last number
    this.idempotency = new Map();    // scope -> {hash, result}
    this.paymentEvents = new Map();  // gatewayEventId -> invoiceId
    this.probes = new Map();         // tenant|actor -> [timestamps]
    this.auditLog = [];
    this._lock = Promise.resolve();
  }
  #iso = () => new Date(this.now()).toISOString();
  #locked(fn) { const run = this._lock.then(fn, fn); this._lock = run.catch(() => {}); return run; }
  #audit(actor, action, rec, detail = {}) {
    this.auditLog.push({ actor: actor?.accountId ?? "system", role: actor?.role ?? "system",
      action, tenantId: rec?.tenantId ?? actor?.tenantId ?? null,
      invoiceId: rec?.id ?? null, number: rec?.number ?? null, at: this.#iso(), ...detail });
  }
  #event(rec, type, actor, detail = {}) {
    rec.events.push({ type, at: this.#iso(), actorRole: actor?.role ?? "system", ...detail });
    rec.updatedAt = this.#iso();
  }
  #assertEnabled() { if (!this.enabled) fail("INVOICE_DISABLED"); }
  #assertActor(actor) {
    if (!actor?.tenantId || !actor?.accountId || !ROLES.includes(actor.role))
      fail("UNAUTHENTICATED");
  }
  #probe(actor) { // failed lookup/pay/pdf attempts: sequential guessing brake
    const key = `${actor.tenantId}|${actor.accountId}`;
    const cutoff = this.now() - this.probeWindowMs;
    const hits = (this.probes.get(key) ?? []).filter((t) => t > cutoff);
    hits.push(this.now()); this.probes.set(key, hits);
    if (hits.length > this.probeLimit) fail("RATE_LIMITED");
  }
  async #idempotent(actor, op, key, payload, fn) {
    if (!isId(key)) fail("IDEMPOTENCY_KEY_REQUIRED", { op });
    const scope = `${actor.tenantId}|${actor.accountId}|${op}|${key}`;
    const hash = hashOf(payload);
    const prior = this.idempotency.get(scope);
    if (prior) {
      if (prior.hash !== hash) fail("IDEMPOTENCY_CONFLICT", { op });
      return { ...structuredClone(prior.result), deduplicated: true };
    }
    const result = await fn();
    this.idempotency.set(scope, { hash, result: structuredClone(result) });
    return result;
  }

  // ---- pricing: server ports only -------------------------------------------
  async #priceLines(tenantId, rawLines) {
    if (!Array.isArray(rawLines) || rawLines.length === 0 || rawLines.length > 100)
      fail("VALIDATION_FAILED", { field: "lines" });
    if (!this.priceBook?.resolve || !this.taxEngine?.rateBps)
      fail("DEPENDENCY_UNAVAILABLE", { dependency: "price_book_or_tax" });
    const lines = []; let currency = null;
    for (const raw of rawLines) {
      if (!raw || typeof raw !== "object") fail("VALIDATION_FAILED", { field: "lines" });
      for (const f of AMOUNT_FIELDS)
        if (f in raw) fail("HAND_ENTERED_AMOUNT", { field: f });
      if (!isId(raw.ref)) fail("VALIDATION_FAILED", { field: "lines.ref" });
      if (!Number.isSafeInteger(raw.quantity) || raw.quantity < 1 || raw.quantity > 100_000)
        fail("VALIDATION_FAILED", { field: "lines.quantity" });
      let price, bps;
      try {
        price = await this.priceBook.resolve({ tenantId, ref: raw.ref });
        bps = price ? await this.taxEngine.rateBps({ tenantId, ref: raw.ref, currency: price.currency }) : null;
      } catch { fail("DEPENDENCY_UNAVAILABLE", { dependency: "price_book_or_tax" }); }
      if (!price) fail("PRICE_NOT_FOUND", { ref: raw.ref });
      if (!Number.isSafeInteger(price.unitAmountMinor) || price.unitAmountMinor < 0
          || !/^[A-Z]{3}$/.test(price.currency ?? "")
          || !Number.isSafeInteger(bps) || bps < 0 || bps > 10_000)
        fail("DEPENDENCY_UNAVAILABLE", { dependency: "price_book_or_tax_invalid" });
      currency ??= price.currency;
      if (price.currency !== currency) fail("VALIDATION_FAILED", { field: "currency_mixed" });
      const subtotal = BigInt(price.unitAmountMinor) * BigInt(raw.quantity);
      const tax = (subtotal * BigInt(bps) + 5_000n) / 10_000n; // half-up
      const total = subtotal + tax;
      if (total > BigInt(Number.MAX_SAFE_INTEGER)) fail("VALIDATION_FAILED", { field: "amount_overflow" });
      lines.push({ ref: raw.ref, description: String(price.description ?? raw.ref).slice(0, 300),
        quantity: raw.quantity, unitAmountMinor: price.unitAmountMinor, taxRateBps: bps,
        subtotalMinor: Number(subtotal), taxMinor: Number(tax), totalMinor: Number(total),
        creditedQuantity: 0 });
    }
    const sum = (k) => lines.reduce((a, l) => a + l[k], 0);
    if (!Number.isSafeInteger(sum("totalMinor"))) fail("VALIDATION_FAILED", { field: "amount_overflow" });
    return { lines, currency, subtotalMinor: sum("subtotalMinor"),
             taxMinor: sum("taxMinor"), totalMinor: sum("totalMinor") };
  }
  #assertIntegrity(rec) {
    const sum = (k) => rec.lines.reduce((a, l) => a + l[k], 0);
    const ok = rec.lines.every((l) => l.subtotalMinor + l.taxMinor === l.totalMinor)
      && sum("subtotalMinor") === rec.subtotalMinor && sum("taxMinor") === rec.taxMinor
      && sum("totalMinor") === rec.totalMinor
      && rec.subtotalMinor + rec.taxMinor === rec.totalMinor;
    if (!ok) { this.#audit(null, "invoice.integrity_mismatch", rec); fail("INTEGRITY_MISMATCH"); }
  }
  async #postLedger(rec, kind, entries, key) {
    const debit = entries.reduce((a, e) => a + e.debitMinor, 0);
    const credit = entries.reduce((a, e) => a + e.creditMinor, 0);
    if (debit !== credit || debit <= 0) fail("INTEGRITY_MISMATCH", { kind });
    if (!this.ledger?.post) fail("DEPENDENCY_UNAVAILABLE", { dependency: "ledger" });
    try {
      return await this.ledger.post({ tenantId: rec.tenantId, invoiceId: rec.id,
        kind, currency: rec.currency, entries, idempotencyKey: key });
    } catch { fail("DEPENDENCY_UNAVAILABLE", { dependency: "ledger" }); }
  }
  #nextNumber(tenantId, prefix) {
    const key = `${tenantId}|${prefix}`;
    const next = (this.sequences.get(key) ?? 0) + 1;
    this.sequences.set(key, next);
    return `${prefix}-${String(next).padStart(6, "0")}`;
  }

  // ---- create / draft --------------------------------------------------------
  async createDraft(actor, input = {}) {
    this.#assertEnabled(); this.#assertActor(actor);
    if (!["platform_admin", "system"].includes(actor.role)) fail("FORBIDDEN");
    const { tenantId, subscriptionId, subscriptionEventId, lines, billing } = input;
    if (!isId(tenantId) || !isId(subscriptionId) || !isId(subscriptionEventId))
      fail("VALIDATION_FAILED", { field: "subscription" });
    if (!billing?.name || typeof billing.name !== "string" || billing.name.length > 200)
      fail("VALIDATION_FAILED", { field: "billing.name" });
    return this.#locked(() => this.#idempotent(actor, "create", input.idempotencyKey,
      { tenantId, subscriptionId, subscriptionEventId, lines }, async () => {
        const eventKey = `${tenantId}|${subscriptionEventId}`;
        const priced = await this.#priceLines(tenantId, lines);
        const existingId = this.bySubscriptionEvent.get(eventKey);
        if (existingId) {
          const existing = this.invoices.get(existingId);
          const same = existing.subscriptionId === subscriptionId
            && hashOf(existing.lines.map(({ creditedQuantity, ...l }) => l)) ===
               hashOf(priced.lines.map(({ creditedQuantity, ...l }) => l));
          if (!same) fail("SUBSCRIPTION_EVENT_CONFLICT");
          return { invoice: this.#view(existing, actor), deduplicated: true };
        }
        const rec = { id: this.idGen(), type: "invoice", tenantId,
          subscriptionId, subscriptionEventId, number: null, status: "draft",
          currency: priced.currency, lines: priced.lines,
          subtotalMinor: priced.subtotalMinor, taxMinor: priced.taxMinor,
          totalMinor: priced.totalMinor, amountPaidMinor: 0, creditedMinor: 0,
          billingName: billing.name, billingEmail: billing.email ?? null,
          issuedAt: null, paidAt: null, voidReason: null, replacesInvoiceId: null,
          creditNoteForId: null, checkoutRef: null, gatewayRef: null,
          events: [], createdAt: this.#iso(), updatedAt: this.#iso() };
        this.#event(rec, "draft_created", actor);
        this.invoices.set(rec.id, rec);
        this.bySubscriptionEvent.set(eventKey, rec.id);
        this.#audit(actor, "invoice.draft_created", rec);
        return { invoice: this.#view(rec, actor), deduplicated: false };
      }));
  }

  async replaceDraftLines(actor, invoiceId, { lines, idempotencyKey } = {}) {
    this.#assertEnabled(); this.#assertActor(actor);
    if (!["platform_admin", "system"].includes(actor.role)) fail("FORBIDDEN");
    return this.#locked(() => this.#idempotent(actor, "replace_lines", idempotencyKey,
      { invoiceId, lines }, async () => {
        const rec = this.#find(actor, invoiceId);
        if (rec.status !== "draft") fail("INVOICE_IMMUTABLE", { status: rec.status });
        const priced = await this.#priceLines(rec.tenantId, lines);
        Object.assign(rec, { lines: priced.lines, currency: priced.currency,
          subtotalMinor: priced.subtotalMinor, taxMinor: priced.taxMinor,
          totalMinor: priced.totalMinor });
        this.#event(rec, "draft_lines_replaced", actor);
        this.#audit(actor, "invoice.draft_lines_replaced", rec);
        return { invoice: this.#view(rec, actor), deduplicated: false };
      }));
  }

  // ---- issue / void / credit note -------------------------------------------
  async issue(actor, invoiceId, { idempotencyKey } = {}) {
    this.#assertEnabled(); this.#assertActor(actor);
    if (!["platform_admin", "system"].includes(actor.role)) fail("FORBIDDEN");
    return this.#locked(() => this.#idempotent(actor, "issue", idempotencyKey,
      { invoiceId }, async () => {
        const rec = this.#find(actor, invoiceId);
        if (rec.status !== "draft") fail("INVOICE_STATE_INVALID", { status: rec.status });
        this.#assertIntegrity(rec);
        if (rec.totalMinor <= 0) fail("VALIDATION_FAILED", { field: "total_zero" });
        await this.#postLedger(rec, "invoice_issued", [
          { account: "receivable", debitMinor: rec.totalMinor, creditMinor: 0 },
          { account: "revenue", debitMinor: 0, creditMinor: rec.subtotalMinor },
          ...(rec.taxMinor > 0
            ? [{ account: "tax_payable", debitMinor: 0, creditMinor: rec.taxMinor }] : []),
        ], `issue:${rec.id}`);
        rec.number = this.#nextNumber(rec.tenantId, "INV");
        rec.status = "issued"; rec.issuedAt = this.#iso();
        this.#event(rec, "issued", actor, { number: rec.number });
        this.#audit(actor, "invoice.issued", rec);
        return { invoice: this.#view(rec, actor), deduplicated: false };
      }));
  }

  async voidInvoice(actor, invoiceId, { reason, idempotencyKey } = {}) {
    this.#assertEnabled(); this.#assertActor(actor);
    if (actor.role !== "platform_admin") fail("FORBIDDEN");
    if (!reason || typeof reason !== "string" || reason.trim().length < 3 || reason.length > 500)
      fail("VALIDATION_FAILED", { field: "reason" });
    return this.#locked(() => this.#idempotent(actor, "void", idempotencyKey,
      { invoiceId, reason }, async () => {
        const rec = this.#find(actor, invoiceId);
        if (rec.status === "paid")
          fail("INVOICE_STATE_INVALID", { status: rec.status, correction: "credit_note" });
        if (rec.status === "void") fail("INVOICE_STATE_INVALID", { status: rec.status });
        if (rec.status === "issued") {
          this.#assertIntegrity(rec);
          await this.#postLedger(rec, "invoice_voided", [
            { account: "revenue", debitMinor: rec.subtotalMinor, creditMinor: 0 },
            ...(rec.taxMinor > 0
              ? [{ account: "tax_payable", debitMinor: rec.taxMinor, creditMinor: 0 }] : []),
            { account: "receivable", debitMinor: 0, creditMinor: rec.totalMinor },
          ], `void:${rec.id}`);
        }
        rec.status = "void"; rec.voidReason = reason.trim(); rec.checkoutRef = null;
        this.#event(rec, "voided", actor, { reason: rec.voidReason, number: rec.number });
        this.#audit(actor, "invoice.voided", rec, { reason: rec.voidReason });
        return { invoice: this.#view(rec, actor), deduplicated: false };
      }));
  }

  /** Credit note against a paid invoice; amounts derive from original lines. */
  async createCreditNote(actor, invoiceId, { lines, reason, idempotencyKey } = {}) {
    this.#assertEnabled(); this.#assertActor(actor);
    if (actor.role !== "platform_admin") fail("FORBIDDEN");
    if (!reason || typeof reason !== "string" || reason.trim().length < 3)
      fail("VALIDATION_FAILED", { field: "reason" });
    if (!Array.isArray(lines) || lines.length === 0) fail("VALIDATION_FAILED", { field: "lines" });
    return this.#locked(() => this.#idempotent(actor, "credit_note", idempotencyKey,
      { invoiceId, lines, reason }, async () => {
        const rec = this.#find(actor, invoiceId);
        if (rec.type !== "invoice" || rec.status !== "paid")
          fail("INVOICE_STATE_INVALID", { status: rec.status });
        this.#assertIntegrity(rec);
        const creditLines = [];
        for (const raw of lines) {
          for (const f of AMOUNT_FIELDS) if (f in (raw ?? {})) fail("HAND_ENTERED_AMOUNT", { field: f });
          const orig = rec.lines[raw?.lineIndex];
          if (!orig || !Number.isSafeInteger(raw.quantity) || raw.quantity < 1
              || orig.creditedQuantity + raw.quantity > orig.quantity)
            fail("VALIDATION_FAILED", { field: "lines.quantity" });
          const subtotal = BigInt(orig.unitAmountMinor) * BigInt(raw.quantity);
          const tax = (subtotal * BigInt(orig.taxRateBps) + 5_000n) / 10_000n;
          creditLines.push({ orig, line: { ref: orig.ref, description: orig.description,
            quantity: raw.quantity, unitAmountMinor: orig.unitAmountMinor,
            taxRateBps: orig.taxRateBps, subtotalMinor: Number(subtotal),
            taxMinor: Number(tax), totalMinor: Number(subtotal + tax), creditedQuantity: 0 } });
        }
        const sum = (k) => creditLines.reduce((a, c) => a + c.line[k], 0);
        if (rec.creditedMinor + sum("totalMinor") > rec.totalMinor)
          fail("VALIDATION_FAILED", { field: "credit_exceeds_total" });
        const note = { id: this.idGen(), type: "credit_note", tenantId: rec.tenantId,
          subscriptionId: rec.subscriptionId, subscriptionEventId: null,
          number: null, status: "issued", currency: rec.currency,
          lines: creditLines.map((c) => c.line), subtotalMinor: sum("subtotalMinor"),
          taxMinor: sum("taxMinor"), totalMinor: sum("totalMinor"),
          amountPaidMinor: 0, creditedMinor: 0, billingName: rec.billingName,
          billingEmail: rec.billingEmail, issuedAt: this.#iso(), paidAt: null,
          voidReason: reason.trim(), replacesInvoiceId: null, creditNoteForId: rec.id,
          checkoutRef: null, gatewayRef: null, events: [],
          createdAt: this.#iso(), updatedAt: this.#iso() };
        await this.#postLedger(note, "credit_note_issued", [
          { account: "revenue", debitMinor: note.subtotalMinor, creditMinor: 0 },
          ...(note.taxMinor > 0
            ? [{ account: "tax_payable", debitMinor: note.taxMinor, creditMinor: 0 }] : []),
          { account: "refund_payable", debitMinor: 0, creditMinor: note.totalMinor },
        ], `credit:${note.id}`);
        note.number = this.#nextNumber(rec.tenantId, "CN");
        this.#event(note, "credit_note_issued", actor, { forInvoiceId: rec.id });
        this.invoices.set(note.id, note);
        for (const c of creditLines) c.orig.creditedQuantity += c.line.quantity;
        rec.creditedMinor += note.totalMinor;
        this.#event(rec, "credit_note_issued", actor, { creditNoteId: note.id, number: note.number });
        this.#audit(actor, "invoice.credit_note_issued", note, { forInvoiceId: rec.id });
        return { invoice: this.#view(note, actor), deduplicated: false };
      }));
  }

  // ---- pay: checkout only; paid only from a verified event -------------------
  async pay(actor, invoiceId, { amountMinor, idempotencyKey } = {}) {
    this.#assertEnabled(); this.#assertActor(actor);
    if (actor.role !== "tenant_owner") fail("FORBIDDEN");
    return this.#locked(() => this.#idempotent(actor, "pay", idempotencyKey,
      { invoiceId, amountMinor: amountMinor ?? null }, async () => {
        const rec = this.#find(actor, invoiceId, { probe: true });
        if (rec.type !== "invoice" || rec.status !== "issued") {
          this.#probe(actor);
          this.#audit(actor, "invoice.pay_rejected", rec, { status: rec.status });
          fail("INVOICE_STATE_INVALID", { status: rec.status });
        }
        this.#assertIntegrity(rec);
        if (amountMinor != null && amountMinor !== rec.totalMinor) {
          this.#probe(actor);
          this.#audit(actor, "invoice.pay_amount_mismatch", rec);
          fail("AMOUNT_MISMATCH");
        }
        if (!this.paymentGateway?.createCheckout) fail("GATEWAY_UNAVAILABLE");
        let checkout;
        try {
          checkout = await this.paymentGateway.createCheckout({
            tenantId: rec.tenantId, invoiceId: rec.id, number: rec.number,
            amountMinor: rec.totalMinor, currency: rec.currency,
            idempotencyKey: hashOf({ scope: "pay", invoiceId: rec.id, key: idempotencyKey }) });
        } catch { fail("GATEWAY_UNAVAILABLE"); }
        if (!checkout?.checkoutRef) fail("GATEWAY_UNAVAILABLE");
        rec.checkoutRef = String(checkout.checkoutRef).slice(0, 200);
        this.#event(rec, "checkout_created", actor);
        this.#audit(actor, "invoice.checkout_created", rec);
        return { invoice: this.#view(rec, actor),
                 checkout: { redirectUrl: checkout.redirectUrl ?? null },
                 deduplicated: false };
      }));
  }

  /** Host calls this only after gateway signature verification. */
  async recordVerifiedPayment(actor, input = {}) {
    this.#assertEnabled(); this.#assertActor(actor);
    if (actor.role !== "system") fail("FORBIDDEN");
    const { gatewayEventId, invoiceId, amountMinor, currency, gatewayRef } = input;
    if (input.signatureVerified !== true) fail("PAYMENT_NOT_VERIFIED");
    if (!isId(gatewayEventId) || !isId(invoiceId) || !isId(gatewayRef))
      fail("VALIDATION_FAILED", { field: "payment_event" });
    return this.#locked(async () => {
      const priorInvoice = this.paymentEvents.get(gatewayEventId);
      if (priorInvoice) {
        if (priorInvoice !== invoiceId) fail("PAYMENT_NOT_VERIFIED", { reason: "event_reused" });
        const rec = this.invoices.get(invoiceId);
        return { invoice: this.#view(rec, actor), deduplicated: true };
      }
      const rec = this.invoices.get(invoiceId);
      if (!rec) fail("INVOICE_NOT_FOUND");
      if (rec.type !== "invoice" || rec.status !== "issued") {
        this.#audit(actor, "invoice.payment_rejected", rec, { status: rec.status });
        fail("INVOICE_STATE_INVALID", { status: rec.status });
      }
      this.#assertIntegrity(rec);
      if (amountMinor !== rec.totalMinor || currency !== rec.currency) {
        this.#audit(actor, "invoice.payment_amount_mismatch", rec);
        fail("AMOUNT_MISMATCH");
      }
      await this.#postLedger(rec, "invoice_paid", [
        { account: "cash", debitMinor: rec.totalMinor, creditMinor: 0 },
        { account: "receivable", debitMinor: 0, creditMinor: rec.totalMinor },
      ], `paid:${gatewayEventId}`);
      rec.status = "paid"; rec.amountPaidMinor = rec.totalMinor;
      rec.paidAt = this.#iso(); rec.gatewayRef = gatewayRef; rec.checkoutRef = null;
      this.paymentEvents.set(gatewayEventId, rec.id);
      this.#event(rec, "paid", actor);
      this.#audit(actor, "invoice.paid", rec);
      return { invoice: this.#view(rec, actor), deduplicated: false };
    });
  }

  // ---- reads / PDF -------------------------------------------------------------
  #find(actor, invoiceId, { probe = false } = {}) {
    const rec = this.invoices.get(invoiceId)
      ?? [...this.invoices.values()].find((r) => r.number === invoiceId);
    const visible = rec && (actor.role === "platform_admin" || actor.role === "system"
      || (["tenant_owner", "accountant"].includes(actor.role) && rec.tenantId === actor.tenantId));
    if (!visible) {
      if (probe) this.#probe(actor);
      this.#audit(actor, "invoice.lookup_miss", rec ?? null);
      fail("INVOICE_NOT_FOUND");
    }
    return rec;
  }
  getInvoice(actor, invoiceId, { locale = "bn" } = {}) {
    this.#assertEnabled(); this.#assertActor(actor);
    if (actor.role === "member") fail("FORBIDDEN");
    return this.#view(this.#find(actor, invoiceId, { probe: true }), actor, locale);
  }
  listInvoices(actor, { status, tenantId, limit = 50, cursor } = {}) {
    this.#assertEnabled(); this.#assertActor(actor);
    if (actor.role === "member") fail("FORBIDDEN");
    if (status && !INVOICE_STATUSES.includes(status)) fail("VALIDATION_FAILED", { field: "status" });
    const lim = Math.min(Math.max(Number(limit) || 50, 1), 100);
    const offset = cursor ? Number.parseInt(cursor, 10) : 0;
    if (!Number.isSafeInteger(offset) || offset < 0) fail("VALIDATION_FAILED", { field: "cursor" });
    const scopeTenant = ["platform_admin", "system"].includes(actor.role)
      ? (tenantId ?? null) : actor.tenantId;
    const rows = [...this.invoices.values()]
      .filter((r) => (!scopeTenant || r.tenantId === scopeTenant)
        && (!status || r.status === status))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
    const items = rows.slice(offset, offset + lim).map((r) => this.#view(r, actor, "bn", { list: true }));
    return { items, nextCursor: offset + items.length < rows.length ? String(offset + items.length) : null };
  }
  async getPdf(actor, invoiceId) {
    this.#assertEnabled(); this.#assertActor(actor);
    if (actor.role === "member") fail("FORBIDDEN");
    const rec = this.#find(actor, invoiceId, { probe: true });
    if (rec.status === "draft") { this.#probe(actor); fail("INVOICE_STATE_INVALID", { status: rec.status }); }
    this.#assertIntegrity(rec);
    let bytes;
    try { bytes = await this.pdfRenderer(structuredClone(rec)); }
    catch {
      this.#probe(actor);
      this.#audit(actor, "invoice.pdf_failed", rec);
      fail("PDF_FAILED");
    }
    if (!(bytes instanceof Uint8Array) || bytes.length < 5
        || new TextDecoder().decode(bytes.slice(0, 5)) !== "%PDF-") {
      this.#audit(actor, "invoice.pdf_failed", rec, { reason: "invalid_bytes" });
      fail("PDF_FAILED");
    }
    this.#audit(actor, "invoice.pdf_downloaded", rec);
    return { filename: `${rec.number}.pdf`, contentType: "application/pdf", bytes };
  }

  #view(rec, actor, locale = "bn", { list = false } = {}) {
    // No gateway/checkout refs, ledger ids, idempotency or probe data.
    return { id: rec.id, type: rec.type, number: rec.number, status: rec.status,
      tenantId: rec.tenantId, subscriptionId: rec.subscriptionId,
      currency: rec.currency,
      lines: rec.lines.map(({ creditedQuantity, ...l }) => ({ ...l })),
      subtotalMinor: rec.subtotalMinor, taxMinor: rec.taxMinor, totalMinor: rec.totalMinor,
      amountPaidMinor: rec.amountPaidMinor, creditedMinor: rec.creditedMinor,
      billingName: rec.billingName,
      ...(list ? {} : { billingEmail: rec.billingEmail }),
      issuedAt: rec.issuedAt, paidAt: rec.paidAt, voidReason: rec.voidReason,
      creditNoteForId: rec.creditNoteForId,
      canPay: actor?.role === "tenant_owner" && rec.type === "invoice" && rec.status === "issued",
      canDownloadPdf: rec.status !== "draft",
      message: statusMessage(rec.status, locale),
      messages: { bn: statusMessage(rec.status, "bn"), en: statusMessage(rec.status, "en") },
      events: list ? undefined : rec.events.map((e) => ({ type: e.type, at: e.at })),
      createdAt: rec.createdAt, updatedAt: rec.updatedAt };
  }
}

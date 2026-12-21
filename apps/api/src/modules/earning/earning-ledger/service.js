// Earning ledger service (steps 416-420): immutable double-entry
// ledger for creator/seller earnings. Every amount a creator sees is
// recomputed from recorded entries — there is no stored balance field
// anywhere, no edit/delete path, and no entry without a source event.
// Held (escrow) and available money live in separate accounts, so held
// money can never be shown or paid out as available earnings. Sale
// splits (creator / platform fee / affiliate) are one balanced
// transaction; refunds post proportional reversing lines that converge
// exactly on the original split; corrections are new reversing
// transactions, the original stays. Each transaction carries a
// per-tenant hash chain so tampering is detected by reconcile(),
// which reports mismatches and never silently fixes them — while a
// mismatch stands, payout debits are blocked. Test entries are marked
// and excluded from real summaries. Distinct from the earning core
// beside it, whose ledger is single-entry signed amounts with no
// tenant, no debit/credit balance proof and no source-event rule —
// those gaps are this submodule. In-memory reference store;
// migrations/ mirrors it in PostgreSQL (not yet run live). Actor,
// tenant and role come from the host session argument only.
import { randomUUID, createHash } from "node:crypto";
import { fail } from "./errors.js";

export const LEDGER_ACCOUNTS = Object.freeze([
  "payment_clearing", "creator_held", "creator_available",
  "platform_fee", "affiliate_held", "affiliate_available",
  "refund_clearing", "payout_clearing", "adjustment_clearing",
]);
export const TX_KINDS = Object.freeze([
  "sale", "hold_release", "refund", "payout_debit", "adjustment", "reversal",
]);
export const ADJUSTMENT_REASON_CODES = Object.freeze([
  "correction", "chargeback", "policy", "goodwill", "other",
]);
const OWNER_ACCOUNTS = new Set([
  "creator_held", "creator_available", "affiliate_held", "affiliate_available",
]);
const READERS = new Set(["creator", "seller", "institution_admin", "owner"]);
const FAKE_FIELDS = [
  "balance", "balanceMinor", "availableMinor", "heldMinor",
  "totalEarnings", "totalEarningsMinor", "earnings", "payoutEligibleMinor",
];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const CURRENCY_RE = /^[A-Z]{3}$/;
const RATE_LIMIT = 240;
const RATE_WINDOW_MS = 60_000;
const DAY_MS = 86_400_000;

const fingerprint = (obj) =>
  createHash("sha256").update(JSON.stringify(obj)).digest("hex");

function rejectFakeFields(input) {
  if (!input || typeof input !== "object") return;
  for (const f of FAKE_FIELDS) if (input[f] !== undefined) fail("VALIDATION");
}
function reqString(v, max) {
  if (typeof v !== "string") fail("VALIDATION");
  const t = v.trim().replace(/\s+/g, " ");
  if (!t || t.length > max) fail("VALIDATION");
  return t;
}
function optString(v, max) {
  if (v === undefined || v === null) return null;
  return reqString(v, max);
}
function reqId(v) {
  if (typeof v !== "string" || !ID_RE.test(v)) fail("VALIDATION");
  return v;
}
function reqMinor(v, { min = 1 } = {}) {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < min)
    fail("VALIDATION");
  return v;
}
function optBps(v, fallback = 0) {
  if (v === undefined || v === null) return fallback;
  if (!Number.isSafeInteger(v) || v < 0 || v > 10_000) fail("VALIDATION");
  return v;
}
function reqCurrency(v) {
  if (typeof v !== "string" || !CURRENCY_RE.test(v)) fail("VALIDATION");
  return v;
}
function optBool(v, fallback = false) {
  if (v === undefined || v === null) return fallback;
  if (typeof v !== "boolean") fail("VALIDATION");
  return v;
}
// Server-side FX: converted = round-half-up(original * num / den),
// computed in BigInt so no float ever touches money. The rate and
// its source are recorded on the transaction; without a source the
// conversion is refused rather than guessed.
function convertMinor(originalMinor, fx) {
  if (!fx || typeof fx !== "object") fail("VALIDATION");
  const fromCurrency = reqCurrency(fx.fromCurrency);
  const num = reqMinor(fx.rateNumerator);
  const den = reqMinor(fx.rateDenominator);
  const rateSource = reqString(fx.rateSource, 200);
  const converted = Number(
    (BigInt(originalMinor) * BigInt(num) * 2n + BigInt(den)) /
      (BigInt(den) * 2n));
  if (!Number.isSafeInteger(converted) || converted < 1) fail("VALIDATION");
  return {
    convertedMinor: converted,
    fx: { fromCurrency, originalMinor, rateNumerator: num,
      rateDenominator: den, rateSource },
  };
}

export class EarningLedgerService {
  constructor({ auditSink = null, now = () => Date.now(),
    holdMs = 7 * DAY_MS, maxTransactionsPerTenant = 1_000_000 } = {}) {
    if (!Number.isSafeInteger(holdMs) || holdMs < 0) fail("VALIDATION");
    if (!Number.isSafeInteger(maxTransactionsPerTenant) ||
        maxTransactionsPerTenant < 1) fail("VALIDATION");
    this.auditSink = auditSink;
    this.now = now;
    this.holdMs = holdMs;
    this.maxTransactionsPerTenant = maxTransactionsPerTenant;
    this.state = {
      transactions: [], entries: [], adjustments: [],
      audit: [], idempotency: [],
    };
    this.rate = new Map();
  }

  // ---- actor / guards -------------------------------------------------
  actor(actor) {
    if (!actor || typeof actor !== "object") fail("UNAUTHENTICATED");
    return {
      tenantId: reqId(actor.tenantId),
      userId: reqId(actor.userId),
      role: reqString(actor.role, 40),
      isOps: actor.isOps === true,
    };
  }
  // Ops-view routes call this first: a creator asking the ops surface
  // for their own ledger is still refused there (their surface is
  // /api/me/earnings), so ops-only fields never leak by route choice.
  assertOps(actor) { const a = this.actor(actor); this.requireOps(a); }
  isSystem(a) { return a.role === "ledger_system"; }
  requireSystem(a) { if (!this.isSystem(a)) fail("FORBIDDEN"); }
  requireOps(a) { if (!a.isOps) fail("FORBIDDEN"); }
  checkRate(a) {
    const key = `${a.tenantId}:${a.userId}`;
    const t = this.now();
    const hits = (this.rate.get(key) ?? []).filter((x) => t - x < RATE_WINDOW_MS);
    if (hits.length >= RATE_LIMIT) fail("RATE_LIMITED");
    hits.push(t);
    this.rate.set(key, hits);
  }
  // Every mutation runs against a snapshot: any failure (including an
  // audit-sink failure) restores the whole prior state — no partial
  // transaction, no half-posted lines.
  mutate(a, fn) {
    this.checkRate(a);
    const snapshot = structuredClone(this.state);
    try { return fn(); }
    catch (e) { this.state = snapshot; throw e; }
  }
  audit(a, action, detail = {}) {
    const row = {
      id: randomUUID(), tenantId: a.tenantId, actorId: a.userId,
      role: a.role, action, detail,
      at: new Date(this.now()).toISOString(),
    };
    if (this.auditSink) {
      try { this.auditSink(structuredClone(row)); }
      catch { fail("AUDIT_UNAVAILABLE"); }
    }
    this.state.audit.push(row);
  }

  // ---- derived views over entries (the only balance source) -----------
  tenantTxs(tenantId) {
    return this.state.transactions.filter((t) => t.tenantId === tenantId);
  }
  txEntries(txId) {
    return this.state.entries.filter((e) => e.txId === txId);
  }
  // Net credit-minus-debit for one account/owner/currency, live
  // entries only unless test entries are explicitly asked for.
  accountNet(tenantId, account, ownerId, currency, includeTest = false) {
    const testTx = new Set(this.tenantTxs(tenantId)
      .filter((t) => t.isTest).map((t) => t.id));
    let net = 0;
    for (const e of this.state.entries) {
      if (e.tenantId !== tenantId || e.account !== account ||
          e.ownerId !== ownerId || e.currency !== currency) continue;
      if (!includeTest && testTx.has(e.txId)) continue;
      net += e.creditMinor - e.debitMinor;
    }
    return net;
  }
  findTx(a, txId) {
    const tx = this.state.transactions.find(
      (t) => t.tenantId === a.tenantId && t.id === txId);
    if (!tx) fail("NOT_FOUND"); // other tenant reads as absent
    return tx;
  }
  // Held remainder of one sale for one beneficiary account pair,
  // derived from the sale's credit minus releases and held-refunds
  // that reference it. Never a stored number.
  heldRemaining(saleTx, heldAccount, ownerId) {
    let held = 0;
    for (const e of this.txEntries(saleTx.id))
      if (e.account === heldAccount && e.ownerId === ownerId)
        held += e.creditMinor - e.debitMinor;
    for (const tx of this.tenantTxs(saleTx.tenantId)) {
      if (tx.relatedTxId !== saleTx.id) continue;
      if (tx.kind !== "hold_release" && tx.kind !== "refund") continue;
      for (const e of this.txEntries(tx.id))
        if (e.account === heldAccount && e.ownerId === ownerId)
          held -= e.debitMinor - e.creditMinor;
    }
    return held;
  }
  saleSplit(saleTx) {
    const split = { grossMinor: 0, creatorMinor: 0, feeMinor: 0,
      affiliateMinor: 0, affiliateId: null };
    for (const e of this.txEntries(saleTx.id)) {
      if (e.account === "payment_clearing") split.grossMinor += e.debitMinor;
      if (e.account === "creator_held") split.creatorMinor += e.creditMinor;
      if (e.account === "platform_fee") split.feeMinor += e.creditMinor;
      if (e.account === "affiliate_held") {
        split.affiliateMinor += e.creditMinor;
        split.affiliateId = e.ownerId;
      }
    }
    return split;
  }
  refundedSoFar(saleTx) {
    const done = { grossMinor: 0, creatorMinor: 0, feeMinor: 0,
      affiliateMinor: 0 };
    for (const tx of this.tenantTxs(saleTx.tenantId)) {
      if (tx.kind !== "refund" || tx.relatedTxId !== saleTx.id) continue;
      for (const e of this.txEntries(tx.id)) {
        if (e.account === "refund_clearing") done.grossMinor += e.creditMinor;
        if (e.account === "creator_held" || e.account === "creator_available")
          done.creatorMinor += e.debitMinor;
        if (e.account === "platform_fee") done.feeMinor += e.debitMinor;
        if (e.account === "affiliate_held" ||
            e.account === "affiliate_available")
          done.affiliateMinor += e.debitMinor;
      }
    }
    return done;
  }

  // ---- posting core -----------------------------------------------------
  // The one door into the ledger. Balanced lines, a source event and
  // (for money-moving kinds) a policy version are mandatory; a repeat
  // of the same source event with identical data returns the original
  // transaction, with different data it conflicts. Nothing here can
  // edit or delete what is already posted.
  postTransaction(actor, input = {}) {
    const a = this.actor(actor);
    this.requireSystem(a);
    rejectFakeFields(input);
    return this.mutate(a, () => this.post(a, input));
  }
  post(a, input) {
    const kind = input.kind;
    if (!TX_KINDS.includes(kind)) fail("VALIDATION");
    const sourceField = (v, max) =>
      (typeof v === "string" && !v.trim()) ? null : optString(v, max);
    const sourceType = sourceField(input.sourceType, 60);
    const sourceId = sourceField(input.sourceId, 200);
    const sourceEventId = sourceField(input.sourceEventId, 200);
    if (!sourceType || !sourceId || !sourceEventId) fail("SOURCE_REQUIRED");
    const policyVersion = optString(input.policyVersion, 60);
    if (["sale", "refund", "adjustment"].includes(kind) && !policyVersion)
      fail("VALIDATION");
    const currency = reqCurrency(input.currency);
    const creatorId = input.creatorId == null ? null : reqId(input.creatorId);
    const isTest = optBool(input.isTest, false);
    if (!Array.isArray(input.lines) || input.lines.length < 2)
      fail("VALIDATION");
    const lines = input.lines.map((l) => {
      if (!l || typeof l !== "object") fail("VALIDATION");
      rejectFakeFields(l);
      if (!LEDGER_ACCOUNTS.includes(l.account)) fail("VALIDATION");
      const debitMinor = l.debitMinor ?? 0;
      const creditMinor = l.creditMinor ?? 0;
      if (!Number.isSafeInteger(debitMinor) || debitMinor < 0 ||
          !Number.isSafeInteger(creditMinor) || creditMinor < 0 ||
          (debitMinor > 0) === (creditMinor > 0)) fail("VALIDATION");
      const ownerId = l.ownerId == null ? null : reqId(l.ownerId);
      if (OWNER_ACCOUNTS.has(l.account) && !ownerId) fail("VALIDATION");
      if (!OWNER_ACCOUNTS.has(l.account) && ownerId) fail("VALIDATION");
      return { account: l.account, ownerId, debitMinor, creditMinor };
    });
    const debitTotal = lines.reduce((s, l) => s + l.debitMinor, 0);
    const creditTotal = lines.reduce((s, l) => s + l.creditMinor, 0);
    if (debitTotal !== creditTotal || debitTotal < 1) fail("UNBALANCED");
    const payload = { kind, sourceType, sourceId, sourceEventId,
      policyVersion, currency, creatorId, isTest,
      relatedTxId: input.relatedTxId ?? null,
      reversesTxId: input.reversesTxId ?? null,
      holdUntil: input.holdUntil ?? null, fx: input.fx ?? null, lines };
    const fp = fingerprint(payload);
    const prior = this.tenantTxs(a.tenantId).find(
      (t) => t.sourceType === sourceType && t.sourceId === sourceId &&
             t.sourceEventId === sourceEventId);
    if (prior) {
      if (prior.fingerprint !== fp) fail("SOURCE_CONFLICT");
      return { ...this.txView(prior), duplicate: true };
    }
    const tenantTxs = this.tenantTxs(a.tenantId);
    if (tenantTxs.length >= this.maxTransactionsPerTenant)
      fail("LIMIT_EXCEEDED");
    const seq = tenantTxs.length + 1;
    const prevHash = tenantTxs.length
      ? tenantTxs[tenantTxs.length - 1].hash : "GENESIS";
    const tx = {
      id: randomUUID(), tenantId: a.tenantId, seq, kind,
      sourceType, sourceId, sourceEventId, policyVersion, currency,
      creatorId, isTest,
      relatedTxId: payload.relatedTxId, reversesTxId: payload.reversesTxId,
      holdUntil: payload.holdUntil, fx: payload.fx,
      reasonCode: optString(input.reasonCode, 60),
      fingerprint: fp, prevHash,
      hash: fingerprint({ prevHash, seq, ...payload }),
      createdAt: new Date(this.now()).toISOString(),
    };
    this.state.transactions.push(tx);
    for (const l of lines)
      this.state.entries.push({
        id: randomUUID(), tenantId: a.tenantId, txId: tx.id,
        account: l.account, ownerId: l.ownerId,
        debitMinor: l.debitMinor, creditMinor: l.creditMinor,
        currency, createdAt: tx.createdAt,
      });
    this.audit(a, `ledger.${kind}`, { txId: tx.id, sourceType, sourceId });
    return { ...this.txView(tx), duplicate: false };
  }
  txView(tx) {
    return {
      id: tx.id, seq: tx.seq, kind: tx.kind,
      sourceType: tx.sourceType, sourceId: tx.sourceId,
      policyVersion: tx.policyVersion, currency: tx.currency,
      creatorId: tx.creatorId, isTest: tx.isTest,
      relatedTxId: tx.relatedTxId, reversesTxId: tx.reversesTxId,
      holdUntil: tx.holdUntil, fx: tx.fx, reasonCode: tx.reasonCode,
      hash: tx.hash, createdAt: tx.createdAt,
      lines: this.txEntries(tx.id).map((e) => ({
        account: e.account, ownerId: e.ownerId,
        debitMinor: e.debitMinor, creditMinor: e.creditMinor,
      })),
    };
  }

  // ---- domain events (system actor only; creators never post) ----------
  recordSale(actor, input = {}) {
    const a = this.actor(actor);
    this.requireSystem(a);
    rejectFakeFields(input);
    return this.mutate(a, () => {
      const creatorId = reqId(input.creatorId);
      const currency = reqCurrency(input.currency);
      let grossMinor = reqMinor(input.grossMinor);
      let fx = null;
      if (input.fx !== undefined && input.fx !== null) {
        const converted = convertMinor(grossMinor, input.fx);
        if (converted.fx.fromCurrency === currency) fail("VALIDATION");
        grossMinor = converted.convertedMinor;
        fx = converted.fx;
      }
      const feeBps = optBps(input.feeBps);
      const affiliateBps = optBps(input.affiliateBps);
      if (feeBps + affiliateBps > 10_000) fail("VALIDATION");
      const affiliateId = input.affiliateId == null
        ? null : reqId(input.affiliateId);
      if (affiliateBps > 0 && !affiliateId) fail("VALIDATION");
      if (affiliateId && affiliateId === creatorId) fail("VALIDATION");
      const feeMinor = Math.floor(grossMinor * feeBps / 10_000);
      const affiliateMinor = Math.floor(grossMinor * affiliateBps / 10_000);
      const creatorMinor = grossMinor - feeMinor - affiliateMinor;
      const receiptConfirmed = optBool(input.receiptConfirmed, false);
      let holdUntil;
      if (receiptConfirmed) holdUntil = new Date(this.now()).toISOString();
      else if (input.holdUntil !== undefined && input.holdUntil !== null) {
        const t = Date.parse(input.holdUntil);
        if (!Number.isFinite(t)) fail("VALIDATION");
        holdUntil = new Date(t).toISOString();
      } else holdUntil = new Date(this.now() + this.holdMs).toISOString();
      const lines = [
        { account: "payment_clearing", debitMinor: grossMinor },
      ];
      if (creatorMinor > 0)
        lines.push({ account: "creator_held", ownerId: creatorId,
          creditMinor: creatorMinor });
      if (feeMinor > 0)
        lines.push({ account: "platform_fee", creditMinor: feeMinor });
      if (affiliateMinor > 0)
        lines.push({ account: "affiliate_held", ownerId: affiliateId,
          creditMinor: affiliateMinor });
      if (lines.length < 2) fail("VALIDATION");
      return this.post(a, {
        kind: "sale", sourceType: input.sourceType ?? "order",
        sourceId: input.sourceId, sourceEventId: input.sourceEventId,
        policyVersion: input.policyVersion, currency, creatorId,
        isTest: input.isTest, holdUntil, fx, lines,
      });
    });
  }

  // Hold release: only when the hold window has elapsed or the buyer
  // receipt source event confirms early release; never more than the
  // held remainder of that sale. Held money is not earnings until
  // this transaction exists.
  releaseHold(actor, input = {}) {
    const a = this.actor(actor);
    this.requireSystem(a);
    rejectFakeFields(input);
    return this.mutate(a, () => {
      const sale = this.findTx(a, reqId(input.saleTxId));
      if (sale.kind !== "sale") fail("VALIDATION");
      const beneficiary = input.beneficiary ?? "creator";
      if (!["creator", "affiliate"].includes(beneficiary)) fail("VALIDATION");
      const split = this.saleSplit(sale);
      const ownerId = beneficiary === "creator"
        ? sale.creatorId : split.affiliateId;
      if (!ownerId) fail("VALIDATION");
      const heldAccount = `${beneficiary}_held`;
      const availableAccount = `${beneficiary}_available`;
      const remaining = this.heldRemaining(sale, heldAccount, ownerId);
      const amountMinor = input.amountMinor === undefined ||
        input.amountMinor === null
        ? remaining : reqMinor(input.amountMinor);
      if (amountMinor < 1) fail("EXCEEDS_HELD");
      if (amountMinor > remaining) fail("EXCEEDS_HELD");
      const receiptConfirmed = optBool(input.receiptConfirmed, false);
      const due = sale.holdUntil && Date.parse(sale.holdUntil) <= this.now();
      if (!due && !receiptConfirmed) fail("HOLD_NOT_DUE");
      return this.post(a, {
        kind: "hold_release",
        sourceType: input.sourceType ?? "hold_release",
        sourceId: input.sourceId ?? sale.sourceId,
        sourceEventId: input.sourceEventId,
        currency: sale.currency, creatorId: sale.creatorId,
        isTest: sale.isTest, relatedTxId: sale.id,
        lines: [
          { account: heldAccount, ownerId, debitMinor: amountMinor },
          { account: availableAccount, ownerId, creditMinor: amountMinor },
        ],
      });
    });
  }

  // Refund: proportional reversing lines against the original split.
  // Cumulative floor targets make partial refunds converge exactly —
  // a full refund returns every component to the last minor unit.
  // The creator part comes out of held first, then available, so a
  // refund after release can drive available negative (money owed);
  // new payout debits stay blocked until earnings cover it.
  recordRefund(actor, input = {}) {
    const a = this.actor(actor);
    this.requireSystem(a);
    rejectFakeFields(input);
    return this.mutate(a, () => {
      const sale = this.findTx(a, reqId(input.saleTxId));
      if (sale.kind !== "sale") fail("VALIDATION");
      const refundGross = reqMinor(input.refundGrossMinor);
      const split = this.saleSplit(sale);
      const done = this.refundedSoFar(sale);
      const cumulative = done.grossMinor + refundGross;
      if (cumulative > split.grossMinor) fail("EXCEEDS_REFUNDABLE");
      const target = (component) => Math.floor(
        cumulative * component / split.grossMinor);
      let creatorPart = target(split.creatorMinor) - done.creatorMinor;
      let feePart = target(split.feeMinor) - done.feeMinor;
      let affiliatePart = target(split.affiliateMinor) - done.affiliateMinor;
      // Rounding remainder goes to the creator part so the lines
      // always sum to the refund gross exactly.
      creatorPart += refundGross - creatorPart - feePart - affiliatePart;
      if (creatorPart < 0 || feePart < 0 || affiliatePart < 0)
        fail("VALIDATION");
      const lines = [];
      if (creatorPart > 0) {
        const fromHeld = Math.min(creatorPart, Math.max(0,
          this.heldRemaining(sale, "creator_held", sale.creatorId)));
        if (fromHeld > 0)
          lines.push({ account: "creator_held", ownerId: sale.creatorId,
            debitMinor: fromHeld });
        if (creatorPart - fromHeld > 0)
          lines.push({ account: "creator_available",
            ownerId: sale.creatorId,
            debitMinor: creatorPart - fromHeld });
      }
      if (feePart > 0)
        lines.push({ account: "platform_fee", debitMinor: feePart });
      if (affiliatePart > 0) {
        const fromHeld = Math.min(affiliatePart, Math.max(0,
          this.heldRemaining(sale, "affiliate_held", split.affiliateId)));
        if (fromHeld > 0)
          lines.push({ account: "affiliate_held",
            ownerId: split.affiliateId, debitMinor: fromHeld });
        if (affiliatePart - fromHeld > 0)
          lines.push({ account: "affiliate_available",
            ownerId: split.affiliateId,
            debitMinor: affiliatePart - fromHeld });
      }
      lines.push({ account: "refund_clearing", creditMinor: refundGross });
      if (lines.length < 2) fail("VALIDATION");
      return this.post(a, {
        kind: "refund", sourceType: input.sourceType ?? "refund",
        sourceId: input.sourceId, sourceEventId: input.sourceEventId,
        policyVersion: input.policyVersion, currency: sale.currency,
        creatorId: sale.creatorId, isTest: sale.isTest,
        relatedTxId: sale.id, reasonCode: input.reasonCode, lines,
      });
    });
  }

  // Payout debit only: moves available money into payout clearing.
  // Whether a payout was actually paid is the payout module's proof
  // (steps 421-425); this ledger never claims payment. Blocked while
  // available is short or the ledger does not reconcile.
  recordPayoutDebit(actor, input = {}) {
    const a = this.actor(actor);
    this.requireSystem(a);
    rejectFakeFields(input);
    return this.mutate(a, () => {
      const creatorId = reqId(input.creatorId);
      const currency = reqCurrency(input.currency);
      const amountMinor = reqMinor(input.amountMinor);
      if (!this.reconcileTenant(a.tenantId).ok) fail("LEDGER_MISMATCH");
      const available = this.accountNet(
        a.tenantId, "creator_available", creatorId, currency);
      if (amountMinor > available) fail("INSUFFICIENT_AVAILABLE");
      return this.post(a, {
        kind: "payout_debit", sourceType: input.sourceType ?? "payout",
        sourceId: input.sourceId, sourceEventId: input.sourceEventId,
        currency, creatorId, isTest: input.isTest,
        lines: [
          { account: "creator_available", ownerId: creatorId,
            debitMinor: amountMinor },
          { account: "payout_clearing", creditMinor: amountMinor },
        ],
      });
    });
  }

  // Correction: a new reversing transaction with swapped lines; the
  // original stays readable forever. A transaction can be reversed
  // once, and a reversal cannot itself be reversed.
  reverseTransaction(actor, input = {}) {
    const a = this.actor(actor);
    if (!this.isSystem(a) && !a.isOps) fail("FORBIDDEN");
    rejectFakeFields(input);
    return this.mutate(a, () => {
      const original = this.findTx(a, reqId(input.txId));
      if (original.kind === "reversal") fail("INVALID_STATE");
      if (this.tenantTxs(a.tenantId).some(
        (t) => t.reversesTxId === original.id)) fail("ALREADY_REVERSED");
      const reason = optString(input.reason, 1000);
      if (!reason) fail("REASON_REQUIRED");
      const lines = this.txEntries(original.id).map((e) => ({
        account: e.account, ownerId: e.ownerId,
        debitMinor: e.creditMinor, creditMinor: e.debitMinor,
      }));
      // post() requires the system door; an ops correction is still
      // recorded under the ops actor in the audit trail.
      const poster = this.isSystem(a) ? a
        : { ...a, role: "ledger_system" };
      const result = this.post(poster, {
        kind: "reversal", sourceType: input.sourceType ?? "correction",
        sourceId: input.sourceId ?? original.id,
        sourceEventId: input.sourceEventId,
        policyVersion: original.policyVersion,
        currency: original.currency, creatorId: original.creatorId,
        isTest: original.isTest, relatedTxId: original.relatedTxId,
        reversesTxId: original.id, reasonCode: input.reasonCode, lines,
      });
      this.audit(a, "ledger.reversal.requested",
        { txId: original.id, reason });
      return result;
    });
  }

  // ---- adjustments: two-person rule -------------------------------------
  proposeAdjustment(actor, input = {}) {
    const a = this.actor(actor);
    this.requireOps(a);
    rejectFakeFields(input);
    return this.mutate(a, () => {
      const creatorId = reqId(input.creatorId);
      const currency = reqCurrency(input.currency);
      const amountMinor = reqMinor(input.amountMinor);
      const direction = input.direction;
      if (!["credit", "debit"].includes(direction)) fail("VALIDATION");
      if (!ADJUSTMENT_REASON_CODES.includes(input.reasonCode))
        fail("VALIDATION");
      const reason = optString(input.reason, 1000);
      if (!reason) fail("REASON_REQUIRED");
      const sourceType = optString(input.sourceType, 60);
      const sourceId = optString(input.sourceId, 200);
      if (!sourceType || !sourceId) fail("SOURCE_REQUIRED");
      const policyVersion = optString(input.policyVersion, 60);
      if (!policyVersion) fail("VALIDATION");
      const row = {
        id: randomUUID(), tenantId: a.tenantId, creatorId, currency,
        amountMinor, direction, reasonCode: input.reasonCode, reason,
        sourceType, sourceId, policyVersion,
        isTest: optBool(input.isTest, false),
        status: "pending", proposedBy: a.userId, decidedBy: null,
        txId: null, createdAt: new Date(this.now()).toISOString(),
      };
      this.state.adjustments.push(row);
      this.audit(a, "ledger.adjustment.proposed", { adjustmentId: row.id });
      return this.adjustmentView(row);
    });
  }
  decideAdjustment(actor, adjustmentId, decision) {
    const a = this.actor(actor);
    this.requireOps(a);
    return this.mutate(a, () => {
      const row = this.state.adjustments.find(
        (x) => x.tenantId === a.tenantId && x.id === adjustmentId);
      if (!row) fail("NOT_FOUND");
      if (row.status !== "pending") fail("INVALID_STATE");
      if (row.proposedBy === a.userId) fail("SELF_APPROVAL_FORBIDDEN");
      if (!["approve", "reject"].includes(decision)) fail("VALIDATION");
      row.decidedBy = a.userId;
      if (decision === "reject") {
        row.status = "rejected";
        this.audit(a, "ledger.adjustment.rejected",
          { adjustmentId: row.id });
        return this.adjustmentView(row);
      }
      const lines = row.direction === "credit"
        ? [{ account: "adjustment_clearing", debitMinor: row.amountMinor },
           { account: "creator_available", ownerId: row.creatorId,
             creditMinor: row.amountMinor }]
        : [{ account: "creator_available", ownerId: row.creatorId,
             debitMinor: row.amountMinor },
           { account: "adjustment_clearing", creditMinor: row.amountMinor }];
      const posted = this.post({ ...a, role: "ledger_system" }, {
        kind: "adjustment", sourceType: row.sourceType,
        sourceId: row.sourceId, sourceEventId: `adjustment:${row.id}`,
        policyVersion: row.policyVersion, currency: row.currency,
        creatorId: row.creatorId, isTest: row.isTest,
        reasonCode: row.reasonCode, lines,
      });
      row.status = "approved";
      row.txId = posted.id;
      this.audit(a, "ledger.adjustment.approved",
        { adjustmentId: row.id, txId: posted.id });
      return this.adjustmentView(row);
    });
  }
  adjustmentView(row) {
    return { id: row.id, creatorId: row.creatorId, currency: row.currency,
      amountMinor: row.amountMinor, direction: row.direction,
      reasonCode: row.reasonCode, reason: row.reason,
      sourceType: row.sourceType, sourceId: row.sourceId,
      policyVersion: row.policyVersion, isTest: row.isTest,
      status: row.status, proposedBy: row.proposedBy,
      decidedBy: row.decidedBy, txId: row.txId, createdAt: row.createdAt };
  }
  listAdjustments(actor) {
    const a = this.actor(actor);
    this.requireOps(a);
    return this.state.adjustments
      .filter((x) => x.tenantId === a.tenantId)
      .map((x) => this.adjustmentView(x));
  }

  // ---- reading: own ledger, or ops read-only ----------------------------
  resolveCreator(a, requestedCreatorId) {
    if (a.isOps) {
      if (requestedCreatorId == null) fail("VALIDATION");
      return reqId(requestedCreatorId);
    }
    if (!READERS.has(a.role)) fail("FORBIDDEN");
    // Asking for someone else's ledger reads as absent, not forbidden:
    // existence of another creator's earnings is not disclosed.
    if (requestedCreatorId != null && requestedCreatorId !== a.userId)
      fail("NOT_FOUND");
    return a.userId;
  }
  summary(actor, input = {}) {
    const a = this.actor(actor);
    const creatorId = this.resolveCreator(a, input.creatorId);
    const currency = reqCurrency(input.currency ?? "BDT");
    const includeTest = optBool(input.includeTest, false);
    if (includeTest && !a.isOps) fail("FORBIDDEN");
    const txs = this.tenantTxs(a.tenantId)
      .filter((t) => includeTest || !t.isTest);
    const txIds = new Set(txs.map((t) => t.id));
    const mine = this.state.entries.filter((e) =>
      e.tenantId === a.tenantId && e.currency === currency &&
      txIds.has(e.txId));
    const txById = new Map(txs.map((t) => [t.id, t]));
    let grossMinor = 0, feeMinor = 0, refundedMinor = 0, withdrawnMinor = 0;
    for (const e of mine) {
      const tx = txById.get(e.txId);
      if (tx?.creatorId !== creatorId) continue;
      // Clearing accounts net out reversals too: a reversed sale no
      // longer counts as gross, a reversed payout debit no longer
      // counts as withdrawn.
      if (e.account === "payment_clearing")
        grossMinor += e.debitMinor - e.creditMinor;
      if (e.account === "platform_fee")
        feeMinor += e.creditMinor - e.debitMinor;
      if (e.account === "refund_clearing")
        refundedMinor += e.creditMinor - e.debitMinor;
      if (e.account === "payout_clearing")
        withdrawnMinor += e.creditMinor - e.debitMinor;
    }
    const heldMinor = this.accountNet(
      a.tenantId, "creator_held", creatorId, currency, includeTest);
    const availableMinor = this.accountNet(
      a.tenantId, "creator_available", creatorId, currency, includeTest);
    const reconciled = this.reconcileTenant(a.tenantId).ok;
    const entryCount = mine.filter((e) => e.ownerId === creatorId).length;
    return {
      creatorId, currency, includeTest,
      grossMinor, feeMinor, heldMinor, availableMinor,
      refundedMinor, withdrawnMinor,
      owedMinor: Math.max(0, -availableMinor),
      payoutEligibleMinor: reconciled ? Math.max(0, availableMinor) : 0,
      ledgerReconciled: reconciled,
      entryCount, isEmpty: entryCount === 0,
    };
  }
  txStatus(tx) {
    if (tx.kind !== "sale") return tx.kind;
    const split = this.saleSplit(tx);
    const refunded = this.refundedSoFar(tx).grossMinor;
    if (split.grossMinor > 0 && refunded >= split.grossMinor)
      return "refunded";
    const held = this.heldRemaining(tx, "creator_held", tx.creatorId);
    if (held <= 0) return refunded > 0 ? "partially_refunded" : "released";
    return refunded > 0 ? "partially_refunded" : "held";
  }
  listEntries(actor, input = {}) {
    const a = this.actor(actor);
    const creatorId = this.resolveCreator(a, input.creatorId);
    const currency = input.currency == null
      ? null : reqCurrency(input.currency);
    const includeTest = optBool(input.includeTest, false);
    if (includeTest && !a.isOps) fail("FORBIDDEN");
    const limit = input.limit === undefined ? 50 : reqMinor(input.limit);
    const offset = input.offset === undefined
      ? 0 : reqMinor(input.offset, { min: 0 });
    if (limit > 200) fail("VALIDATION");
    const txById = new Map(this.tenantTxs(a.tenantId).map((t) => [t.id, t]));
    const rows = this.state.entries
      .filter((e) => e.tenantId === a.tenantId && e.ownerId === creatorId &&
        (currency === null || e.currency === currency) &&
        (includeTest || !txById.get(e.txId)?.isTest))
      .map((e) => {
        const tx = txById.get(e.txId);
        return {
          id: e.id, txId: e.txId, kind: tx.kind,
          status: this.txStatus(tx),
          sourceType: tx.sourceType, sourceId: tx.sourceId,
          policyVersion: tx.policyVersion, account: e.account,
          debitMinor: e.debitMinor, creditMinor: e.creditMinor,
          currency: e.currency, holdUntil: tx.holdUntil,
          isTest: tx.isTest, createdAt: e.createdAt,
        };
      })
      .reverse();
    return { entries: rows.slice(offset, offset + limit),
      total: rows.length, limit, offset };
  }
  // Export carries only the creator's own ledger fields — no buyer
  // identity, no actor ids, no other creator's rows.
  exportEntries(actor, input = {}) {
    const { entries } = this.listEntries(actor,
      { ...input, limit: 200, offset: 0 });
    const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const header = "created_at,kind,status,source_type,source_id," +
      "policy_version,account,debit_minor,credit_minor,currency";
    const lines = entries.map((e) => [
      e.createdAt, e.kind, e.status, e.sourceType, e.sourceId,
      e.policyVersion, e.account, e.debitMinor, e.creditMinor, e.currency,
    ].map(esc).join(","));
    return { format: "csv", content: [header, ...lines].join("\n") };
  }
  listAudit(actor) {
    const a = this.actor(actor);
    this.requireOps(a);
    return this.state.audit
      .filter((x) => x.tenantId === a.tenantId)
      .map((x) => structuredClone(x));
  }

  // ---- reconciliation: report, never auto-fix ---------------------------
  reconcileTenant(tenantId) {
    const txs = this.tenantTxs(tenantId).slice()
      .sort((x, y) => x.seq - y.seq);
    const mismatches = [];
    let prevHash = "GENESIS";
    const seenSources = new Set();
    txs.forEach((tx, i) => {
      if (tx.seq !== i + 1)
        mismatches.push({ txId: tx.id, code: "SEQ_GAP" });
      if (tx.prevHash !== prevHash)
        mismatches.push({ txId: tx.id, code: "CHAIN_BREAK" });
      const payload = { kind: tx.kind, sourceType: tx.sourceType,
        sourceId: tx.sourceId, sourceEventId: tx.sourceEventId,
        policyVersion: tx.policyVersion, currency: tx.currency,
        creatorId: tx.creatorId, isTest: tx.isTest,
        relatedTxId: tx.relatedTxId, reversesTxId: tx.reversesTxId,
        holdUntil: tx.holdUntil, fx: tx.fx,
        lines: this.txEntries(tx.id).map((e) => ({
          account: e.account, ownerId: e.ownerId,
          debitMinor: e.debitMinor, creditMinor: e.creditMinor })) };
      if (fingerprint({ prevHash: tx.prevHash, seq: tx.seq, ...payload }) !==
          tx.hash)
        mismatches.push({ txId: tx.id, code: "HASH_MISMATCH" });
      const entries = this.txEntries(tx.id);
      const debit = entries.reduce((s, e) => s + e.debitMinor, 0);
      const credit = entries.reduce((s, e) => s + e.creditMinor, 0);
      if (debit !== credit || debit < 1)
        mismatches.push({ txId: tx.id, code: "UNBALANCED" });
      if (entries.some((e) => e.currency !== tx.currency ||
          e.tenantId !== tenantId))
        mismatches.push({ txId: tx.id, code: "CURRENCY_MISMATCH" });
      const sourceKey =
        `${tx.sourceType}:${tx.sourceId}:${tx.sourceEventId}`;
      if (seenSources.has(sourceKey))
        mismatches.push({ txId: tx.id, code: "DUPLICATE_SOURCE" });
      seenSources.add(sourceKey);
      prevHash = tx.hash;
    });
    return {
      ok: mismatches.length === 0,
      checkedTransactions: txs.length,
      checkedEntries: this.state.entries
        .filter((e) => e.tenantId === tenantId).length,
      mismatches,
    };
  }
  reconcile(actor) {
    const a = this.actor(actor);
    if (!a.isOps && !this.isSystem(a)) fail("FORBIDDEN");
    return this.reconcileTenant(a.tenantId);
  }
}

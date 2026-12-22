// ধাপ ৫৯৬–৬০০ রাজস্ব ভাগ সেবা-স্তর। একটিমাত্র নিয়ম-জায়গা: পর্দা ও
// পথ সবাই এই চুক্তি মানে। বিদ্যমান developer মডিউল ছোঁয়া হয়নি।
//
// সূত্র (লিখিত, সবার কাছে একই):
//   নিট ভিত্তি = মোট বিক্রি − পেমেন্ট খরচ − কর   (সব পূর্ণসংখ্যা
//   minor এককে; ভগ্নাংশ টাকা কোথাও নেই)
//   প্ল্যাটফর্ম অংশ = floor(নিট × platformBps / 10000)
//   ডেভেলপার অংশ = নিট − প্ল্যাটফর্ম অংশ
// অর্থাৎ গোল করার অবশিষ্ট ডেভেলপার পান (roundingRemainderTo:
// "developer"), আর দুই অংশের যোগ সবসময় হুবহু নিটের সমান।
//
// সততার ভিত্তি:
// - আয়ের ভুক্তি শুধু verified sale port-এর যাচাইকৃত তথ্য থেকে;
//   দেহে টাকার পরিমাণ পাঠানোই যায় না। port অসংযুক্ত থাকলে সৎ
//   ৫০৩, ভুক্তি শূন্য, বিবরণী সৎ খালি — ভুয়া আয় কখনো নয়।
// - খরচ/কর অজানা হলে হিসাব অসম্পূর্ণ বলে থামে; খরচ+কর মোটের
//   বেশি হলেও থামে। ঋণাত্মক বিক্রি-ভাগ বানানো হয় না।
// - হার বদল four-eyes: প্রস্তাবক ও অনুমোদনকারী আলাদা ব্যক্তি;
//   নতুন হার শুধু ভবিষ্যৎ বিক্রিতে, পুরোনো ভুক্তিতে হার-ছবি
//   (snapshot) থাকে বলে পেছনের হিসাব বদলায় না।
// - ফেরত এলে পুরোনো ভুক্তি মোছা হয় না: মূল ভুক্তির হারেই
//   বিপরীত প্রত্যাহার (clawback) ভুক্তি হয়, প্রথমে pending
//   অবস্থায়; অন্য অর্থ-কর্মী নিষ্পত্তি করলে তবেই জমা কমে।
// - payout port অসংযুক্ত থাকলে টাকা পাঠানো হয় না: অনুরোধ
//   pending থাকে, paid শূন্য। provider-প্রমাণ ছাড়া paid নয়।
// - বিবরণীর প্রতিটি সংখ্যা খতিয়ান-ভুক্তি গুনে/যোগ করে আসে;
//   মুদ্রা মেশানো হয় না, রূপান্তরের ভুয়া হার নেই।
import { randomBytes } from "node:crypto";
import { fail } from "./errors.js";

export const REVENUE_ROLES = Object.freeze(
  ["developer", "finance_manager", "super_admin"]);
export const ENTRY_KINDS = Object.freeze(["sale", "refund_clawback"]);
export const ENTRY_STATES = Object.freeze(["pending", "settled"]);
export const PROPOSAL_STATES = Object.freeze(
  ["pending", "approved", "rejected", "withdrawn"]);
export const PAYOUT_STATES = Object.freeze(["pending", "paid"]);
export const ROUNDING_REMAINDER_TO = "developer";
export const BPS_TOTAL = 10000;
const MAX_MINOR = 1_000_000_000_000;
const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id", "role",
  "isAdmin", "superAdmin", "verified", "paid", "paidMinor", "providerRef",
  "developerShareMinor", "platformShareMinor", "netMinor", "earnings",
  "balance", "availableMinor", "status", "ruleVersion"];
const MONEY_BODY = ["grossMinor", "paymentCostMinor", "taxMinor",
  "refundGrossMinor", "developerActorId", "currency", "amountMinor"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CURRENCY_RE = /^[A-Z]{3}$/;

const cleanText = (v, max, min = 1) => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t.length >= min && t.length <= max && !/[<>\u0000-\u001f]/.test(t) ? t : null;
};
const cleanRef = (v) =>
  typeof v === "string" && ID_RE.test(v) ? v : null;
const isMinor = (v, min = 0) =>
  Number.isSafeInteger(v) && v >= min && v <= MAX_MINOR;

// ভাগের হিসাব: BigInt দিয়ে, যাতে বড় অঙ্কেও ভগ্নাংশ-ভুল না হয়।
export function computeSplit(netMinor, developerBps, platformBps) {
  if (!isMinor(netMinor) || !Number.isSafeInteger(developerBps)
    || !Number.isSafeInteger(platformBps)
    || developerBps < 0 || platformBps < 0
    || developerBps + platformBps !== BPS_TOTAL) fail("VALIDATION");
  const platformShareMinor = Number(
    (BigInt(netMinor) * BigInt(platformBps)) / BigInt(BPS_TOTAL));
  return { developerShareMinor: netMinor - platformShareMinor,
    platformShareMinor, roundingRemainderTo: ROUNDING_REMAINDER_TO };
}
export const computeNetMinor = (grossMinor, paymentCostMinor, taxMinor) =>
  grossMinor - paymentCostMinor - taxMinor;

export class RevenueShareService {
  // পোর্ট: verifiedSalePort / verifiedRefundPort / payoutPort অসংযুক্ত
  // থাকলে সৎ ৫০৩ ও শূন্য ভুক্তি; ভুয়া আয়/paid কখনো নয়।
  constructor({ now = () => Date.now(), writesEnabled = true,
    verifiedSalePort = null, verifiedRefundPort = null,
    payoutPort = null, maxAuditRows = 5000 } = {}) {
    this.now = now; this.writesEnabled = writesEnabled;
    this.verifiedSalePort = verifiedSalePort;
    this.verifiedRefundPort = verifiedRefundPort;
    this.payoutPort = payoutPort;
    this.maxAuditRows = maxAuditRows;
    this.proposals = new Map();   // proposalRef -> record
    this.activeRules = new Map(); // tenantId -> rule
    this.ruleHistory = [];        // অনুমোদিত সব সংস্করণ, ক্রমে
    this.entries = new Map();     // entryRef -> ledger record
    this.payouts = new Map();     // payoutRef -> record
    this.statements = new Map();  // statementRef -> frozen snapshot
    this.audit = []; this.auditDropped = 0;
    this.seq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !REVENUE_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    return { tenantId: actor.tenantId, actorId: actor.actorId, role: actor.role };
  }
  #body(body, { money = false } = {}) {
    if (!body || typeof body !== "object" || Array.isArray(body)) fail("VALIDATION");
    for (const f of FORBIDDEN_BODY) if (f in body) fail("FORBIDDEN_FIELD");
    if (money) for (const f of MONEY_BODY) if (f in body) fail("FORBIDDEN_FIELD");
    return body;
  }
  #writable() { if (!this.writesEnabled) fail("MODULE_DISABLED", 503); }
  #finance(a) {
    if (a.role !== "finance_manager" && a.role !== "super_admin")
      fail("FORBIDDEN", 403);
  }
  #audit(tenantId, actorId, action, targetRef, outcome) {
    this.audit.push({ seq: ++this.seq, at: new Date(this.now()).toISOString(),
      tenantId, actorId, action, targetRef, outcome });
    if (this.audit.length > this.maxAuditRows) {
      this.audit.splice(0, this.audit.length - this.maxAuditRows);
      this.auditDropped += 1;
    }
  }
  #ref(prefix) { return prefix + randomBytes(9).toString("base64url"); }

  // ---- ভাগের নিয়ম: প্রস্তাব ও four-eyes অনুমোদন ----
  #ruleView(rule) {
    if (!rule) return null;
    return { version: rule.version, developerBps: rule.developerBps,
      platformBps: rule.platformBps,
      developerPercent: rule.developerBps / 100,
      platformPercent: rule.platformBps / 100,
      payoutThresholdMinor: rule.payoutThresholdMinor,
      roundingRemainderTo: ROUNDING_REMAINDER_TO,
      formula: "net = gross - paymentCost - tax; "
        + "platform = floor(net * platformBps / 10000); "
        + "developer = net - platform" };
  }
  proposeRule(actor, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    this.#finance(a);
    const { developerBps, platformBps, payoutThresholdMinor } = body;
    if (!Number.isSafeInteger(developerBps) || !Number.isSafeInteger(platformBps)
      || developerBps < 0 || platformBps < 0
      || developerBps + platformBps !== BPS_TOTAL) fail("VALIDATION");
    if (!isMinor(payoutThresholdMinor)) fail("VALIDATION");
    const reason = cleanText(body.reason, 500);
    if (!reason) fail("VALIDATION");
    const idem = body.idempotencyKey == null ? null
      : cleanText(body.idempotencyKey, 128);
    if (body.idempotencyKey != null && !idem) fail("VALIDATION");
    if (idem) {
      const dup = [...this.proposals.values()].find((p) =>
        p.tenantId === a.tenantId && p.proposerId === a.actorId
        && p.idempotencyKey === idem);
      if (dup) return { proposalRef: dup.ref, status: dup.status, duplicate: true };
    }
    const active = this.activeRules.get(a.tenantId) ?? null;
    const ref = this.#ref("rule_");
    this.proposals.set(ref, { ref, tenantId: a.tenantId, proposerId: a.actorId,
      developerBps, platformBps, payoutThresholdMinor, reason,
      basedOnVersion: active?.version ?? 0, status: "pending",
      approverId: null, idempotencyKey: idem, createdSeq: ++this.seq });
    this.#audit(a.tenantId, a.actorId, "rule.propose", ref, "pending");
    return { proposalRef: ref, status: "pending", duplicate: false,
      basedOnVersion: active?.version ?? 0 };
  }
  #proposal(a, proposalRef) {
    const p = this.proposals.get(proposalRef);
    if (!p || p.tenantId !== a.tenantId) fail("NOT_FOUND", 404);
    return p;
  }
  approveRule(actor, proposalRef) {
    const a = this.#actor(actor); this.#writable(); this.#finance(a);
    const p = this.#proposal(a, proposalRef);
    if (p.status !== "pending") fail("INVALID_STATE", 409);
    // four-eyes: ভূমিকা বদলালেও একই ব্যক্তি নিজের প্রস্তাব অনুমোদন নয়।
    if (p.proposerId === a.actorId) fail("FOUR_EYES_REQUIRED", 403);
    const active = this.activeRules.get(a.tenantId) ?? null;
    if (p.basedOnVersion !== (active?.version ?? 0))
      fail("INVALID_STATE", 409); // মাঝে হার বদলেছে; পুরোনো প্রস্তাব অচল
    const rule = { tenantId: a.tenantId, version: (active?.version ?? 0) + 1,
      developerBps: p.developerBps, platformBps: p.platformBps,
      payoutThresholdMinor: p.payoutThresholdMinor,
      proposerId: p.proposerId, approverId: a.actorId,
      proposalRef: p.ref, createdSeq: ++this.seq };
    this.activeRules.set(a.tenantId, rule);
    this.ruleHistory.push(rule);
    p.status = "approved"; p.approverId = a.actorId;
    this.#audit(a.tenantId, a.actorId, "rule.approve", p.ref,
      `version-${rule.version}`);
    return { proposalRef: p.ref, status: "approved", rule: this.#ruleView(rule) };
  }
  rejectRule(actor, proposalRef) {
    const a = this.#actor(actor); this.#finance(a);
    const p = this.#proposal(a, proposalRef);
    if (p.status !== "pending") fail("INVALID_STATE", 409);
    // প্রস্তাবক নিজে প্রত্যাহার, অন্য কর্মী প্রত্যাখ্যান; kill-switch-এও চলে।
    p.status = p.proposerId === a.actorId ? "withdrawn" : "rejected";
    p.approverId = a.actorId;
    this.#audit(a.tenantId, a.actorId, "rule.reject", p.ref, p.status);
    return { proposalRef: p.ref, status: p.status };
  }
  getRule(actor) {
    const a = this.#actor(actor);
    const staff = a.role !== "developer";
    return { rule: this.#ruleView(this.activeRules.get(a.tenantId) ?? null),
      pendingProposals: staff ? [...this.proposals.values()]
        .filter((p) => p.tenantId === a.tenantId && p.status === "pending")
        .map((p) => ({ proposalRef: p.ref, developerBps: p.developerBps,
          platformBps: p.platformBps,
          payoutThresholdMinor: p.payoutThresholdMinor,
          basedOnVersion: p.basedOnVersion,
          proposedByMe: p.proposerId === a.actorId })) : [] };
  }

  // ---- খতিয়ান ভুক্তি: শুধু যাচাইকৃত port থেকে ----
  #entryView(e, { staff = false } = {}) {
    return { entryRef: e.ref, kind: e.kind, status: e.status,
      saleRef: e.saleRef, refundRef: e.refundRef, productSlug: e.productSlug,
      currency: e.currency, grossMinor: e.grossMinor,
      paymentCostMinor: e.paymentCostMinor, taxMinor: e.taxMinor,
      netMinor: e.netMinor, developerShareMinor: e.developerShareMinor,
      platformShareMinor: e.platformShareMinor,
      developerBps: e.developerBps, platformBps: e.platformBps,
      ruleVersion: e.ruleVersion,
      ...(staff ? { developerActorId: e.developerActorId } : {}) };
  }
  #saleEntry(tenantId, saleRef) {
    return [...this.entries.values()].find((e) => e.tenantId === tenantId
      && e.kind === "sale" && e.saleRef === saleRef) ?? null;
  }
  async recordSale(actor, body = {}) {
    const a = this.#actor(actor); this.#body(body, { money: true });
    this.#writable(); this.#finance(a);
    const saleRef = cleanRef(body.saleRef);
    if (!saleRef) fail("VALIDATION");
    const existing = this.#saleEntry(a.tenantId, saleRef);
    if (existing) // দ্বৈত ঘটনায় একই ভুক্তি, দ্বিগুণ আয় নয়
      return { ...this.#entryView(existing, { staff: true }), duplicate: true };
    const rule = this.activeRules.get(a.tenantId) ?? null;
    if (!rule) fail("RULE_NOT_CONFIGURED", 409);
    if (typeof this.verifiedSalePort !== "function")
      fail("SALE_PORT_UNBOUND", 503);
    let sale;
    try {
      sale = await this.verifiedSalePort({ tenantId: a.tenantId, saleRef });
    } catch { fail("SALE_PORT_UNBOUND", 503); }
    if (!sale || typeof sale !== "object" || sale.verified !== true
      || sale.saleRef !== saleRef
      || (sale.tenantId != null && sale.tenantId !== a.tenantId))
      fail("SALE_NOT_VERIFIED", 409);
    if (!ID_RE.test(sale.developerActorId ?? "")
      || !CURRENCY_RE.test(sale.currency ?? "")
      || !isMinor(sale.grossMinor, 1)
      || (sale.productSlug != null && !SLUG_RE.test(sale.productSlug)))
      fail("SALE_NOT_VERIFIED", 409);
    if (!isMinor(sale.paymentCostMinor) || !isMinor(sale.taxMinor))
      fail("SALE_INCOMPLETE", 409); // খরচ/কর অজানা: অনুমানে ভাগ নয়
    const netMinor = computeNetMinor(
      sale.grossMinor, sale.paymentCostMinor, sale.taxMinor);
    if (netMinor < 0) {
      this.#audit(a.tenantId, a.actorId, "sale.record", saleRef, "denied");
      fail("COST_EXCEEDS_GROSS", 409);
    }
    const split = computeSplit(netMinor, rule.developerBps, rule.platformBps);
    const ref = this.#ref("led_");
    const entry = { ref, tenantId: a.tenantId, kind: "sale", status: "settled",
      saleRef, refundRef: null, productSlug: sale.productSlug ?? null,
      developerActorId: sale.developerActorId, currency: sale.currency,
      grossMinor: sale.grossMinor, paymentCostMinor: sale.paymentCostMinor,
      taxMinor: sale.taxMinor, netMinor,
      developerShareMinor: split.developerShareMinor,
      platformShareMinor: split.platformShareMinor,
      developerBps: rule.developerBps, platformBps: rule.platformBps,
      ruleVersion: rule.version, recordedBy: a.actorId,
      createdSeq: ++this.seq };
    this.entries.set(ref, entry);
    this.#audit(a.tenantId, a.actorId, "sale.record", ref, "settled");
    return { ...this.#entryView(entry, { staff: true }), duplicate: false };
  }
  async recordRefund(actor, body = {}) {
    const a = this.#actor(actor); this.#body(body, { money: true });
    this.#finance(a); // প্রত্যাহার সুরক্ষা-কাজ: kill-switch-এও চলে
    const saleRef = cleanRef(body.saleRef), refundRef = cleanRef(body.refundRef);
    if (!saleRef || !refundRef) fail("VALIDATION");
    const dup = [...this.entries.values()].find((e) =>
      e.tenantId === a.tenantId && e.kind === "refund_clawback"
      && e.refundRef === refundRef);
    if (dup) return { ...this.#entryView(dup, { staff: true }), duplicate: true };
    const original = this.#saleEntry(a.tenantId, saleRef);
    if (!original) fail("NOT_FOUND", 404);
    if (typeof this.verifiedRefundPort !== "function")
      fail("REFUND_PORT_UNBOUND", 503);
    let refund;
    try {
      refund = await this.verifiedRefundPort(
        { tenantId: a.tenantId, saleRef, refundRef });
    } catch { fail("REFUND_PORT_UNBOUND", 503); }
    if (!refund || typeof refund !== "object" || refund.verified !== true
      || refund.refundRef !== refundRef || refund.saleRef !== saleRef
      || (refund.tenantId != null && refund.tenantId !== a.tenantId)
      || refund.currency !== original.currency
      || (refund.developerActorId != null
        && refund.developerActorId !== original.developerActorId)
      || !isMinor(refund.refundGrossMinor, 1))
      fail("REFUND_NOT_VERIFIED", 409);
    if (!isMinor(refund.paymentCostReversalMinor)
      || !isMinor(refund.taxReversalMinor))
      fail("REFUND_INCOMPLETE", 409);
    const netRefund = computeNetMinor(refund.refundGrossMinor,
      refund.paymentCostReversalMinor, refund.taxReversalMinor);
    if (netRefund < 0) fail("COST_EXCEEDS_GROSS", 409);
    const prior = [...this.entries.values()].filter((e) =>
      e.tenantId === a.tenantId && e.kind === "refund_clawback"
      && e.saleRef === saleRef);
    const priorGross = prior.reduce((s, e) => s - e.grossMinor, 0);
    const priorNet = prior.reduce((s, e) => s - e.netMinor, 0);
    if (priorGross + refund.refundGrossMinor > original.grossMinor
      || priorNet + netRefund > original.netMinor)
      fail("REFUND_EXCEEDS_SALE", 409);
    // মূল ভুক্তির হারেই প্রত্যাহার; মাঝে হার বদলালেও পেছনের হিসাব নয়।
    const split = computeSplit(
      netRefund, original.developerBps, original.platformBps);
    const ref = this.#ref("led_");
    const entry = { ref, tenantId: a.tenantId, kind: "refund_clawback",
      status: "pending", saleRef, refundRef,
      productSlug: original.productSlug,
      developerActorId: original.developerActorId,
      currency: original.currency,
      grossMinor: -refund.refundGrossMinor,
      paymentCostMinor: -refund.paymentCostReversalMinor,
      taxMinor: -refund.taxReversalMinor, netMinor: -netRefund,
      developerShareMinor: -split.developerShareMinor,
      platformShareMinor: -split.platformShareMinor,
      developerBps: original.developerBps,
      platformBps: original.platformBps,
      ruleVersion: original.ruleVersion, recordedBy: a.actorId,
      createdSeq: ++this.seq };
    this.entries.set(ref, entry);
    this.#audit(a.tenantId, a.actorId, "refund.clawback", ref, "pending");
    return { ...this.#entryView(entry, { staff: true }), duplicate: false };
  }
  settleClawback(actor, entryRef) {
    const a = this.#actor(actor); this.#finance(a);
    const e = this.entries.get(entryRef);
    if (!e || e.tenantId !== a.tenantId || e.kind !== "refund_clawback")
      fail("NOT_FOUND", 404);
    if (e.status === "settled")
      return { ...this.#entryView(e, { staff: true }), duplicate: true };
    if (e.recordedBy === a.actorId) fail("FOUR_EYES_REQUIRED", 403);
    e.status = "settled"; // পুরোনো ভুক্তি অক্ষত; শুধু প্রত্যাহার কার্যকর
    this.#audit(a.tenantId, a.actorId, "refund.settle", e.ref, "settled");
    return { ...this.#entryView(e, { staff: true }), duplicate: false };
  }

  // ---- বিবরণী: আসল ভুক্তি গুনে, মুদ্রা আলাদা ----
  #group(tenantId, developerActorId, currency) {
    const rows = [...this.entries.values()].filter((e) =>
      e.tenantId === tenantId && e.developerActorId === developerActorId
      && e.currency === currency);
    const settled = rows.filter((e) => e.status === "settled");
    const pending = rows.filter((e) => e.status === "pending");
    const sum = (list, key) => list.reduce((s, e) => s + e[key], 0);
    const payouts = [...this.payouts.values()].filter((p) =>
      p.tenantId === tenantId && p.developerActorId === developerActorId
      && p.currency === currency);
    const paidOutMinor = payouts.filter((p) => p.status === "paid")
      .reduce((s, p) => s + p.paidMinor, 0);
    const pendingPayoutMinor = payouts.filter((p) => p.status === "pending")
      .reduce((s, p) => s + p.amountMinor, 0);
    const developerShareMinor = sum(settled, "developerShareMinor");
    return { currency,
      saleCount: settled.filter((e) => e.kind === "sale").length,
      settledClawbackCount:
        settled.filter((e) => e.kind === "refund_clawback").length,
      pendingClawbackCount: pending.length,
      entryCount: rows.length,
      grossMinor: sum(settled, "grossMinor"),
      paymentCostMinor: sum(settled, "paymentCostMinor"),
      taxMinor: sum(settled, "taxMinor"),
      netMinor: sum(settled, "netMinor"),
      developerShareMinor,
      platformShareMinor: sum(settled, "platformShareMinor"),
      pendingClawbackNetMinor: -sum(pending, "netMinor"),
      pendingClawbackDeveloperMinor: -sum(pending, "developerShareMinor"),
      paidOutMinor, pendingPayoutMinor,
      availableMinor: developerShareMinor - paidOutMinor - pendingPayoutMinor };
  }
  #statementTarget(a, requested) {
    if (a.role === "developer") {
      if (requested != null && requested !== a.actorId) fail("FORBIDDEN", 403);
      return a.actorId;
    }
    if (requested == null) fail("VALIDATION");
    if (!ID_RE.test(requested)) fail("VALIDATION");
    return requested;
  }
  statement(actor, query = {}) {
    const a = this.#actor(actor);
    const developerActorId = this.#statementTarget(a, query.developerActorId);
    if (query.currency != null) {
      if (!CURRENCY_RE.test(query.currency)) fail("VALIDATION");
      return { statement: this.#group(a.tenantId, developerActorId, query.currency),
        rule: this.#ruleView(this.activeRules.get(a.tenantId) ?? null) };
    }
    const currencies = [...new Set([...this.entries.values()]
      .filter((e) => e.tenantId === a.tenantId
        && e.developerActorId === developerActorId)
      .map((e) => e.currency))].sort();
    return { statements: currencies.map((c) =>
        this.#group(a.tenantId, developerActorId, c)),
      totalEntries: currencies.reduce((s, c) =>
        s + this.#group(a.tenantId, developerActorId, c).entryCount, 0),
      rule: this.#ruleView(this.activeRules.get(a.tenantId) ?? null) };
  }
  generateStatement(actor, body = {}) {
    const a = this.#actor(actor); this.#body(body);
    if (!CURRENCY_RE.test(body.currency ?? "")) fail("VALIDATION");
    const developerActorId = this.#statementTarget(a, body.developerActorId);
    const totals = this.#group(a.tenantId, developerActorId, body.currency);
    const ref = this.#ref("stmt_");
    const record = { ref, tenantId: a.tenantId, developerActorId,
      currency: body.currency, totals: { ...totals },
      entrySeqMax: this.seq, createdSeq: ++this.seq };
    this.statements.set(ref, record);
    this.#audit(a.tenantId, a.actorId, "statement.generate", ref, "ok");
    return { statementRef: ref, statement: { ...totals } };
  }
  getStatement(actor, statementRef) {
    const a = this.#actor(actor);
    const r = this.statements.get(statementRef);
    if (!r || r.tenantId !== a.tenantId
      || (a.role === "developer" && r.developerActorId !== a.actorId)) {
      this.#audit(a.tenantId, a.actorId, "statement.read",
        statementRef ?? null, "denied");
      fail("NOT_FOUND", 404);
    }
    return { statementRef: r.ref, statement: { ...r.totals } };
  }
  listEntries(actor, query = {}) {
    const a = this.#actor(actor);
    const staff = a.role !== "developer";
    for (const [key, allowed] of [["kind", ENTRY_KINDS], ["status", ENTRY_STATES]])
      if (query[key] != null && query[key] !== "" && !allowed.includes(query[key]))
        fail("VALIDATION");
    if (query.currency != null && query.currency !== ""
      && !CURRENCY_RE.test(query.currency)) fail("VALIDATION");
    let rows = [...this.entries.values()].filter((e) =>
      e.tenantId === a.tenantId
      && (staff || e.developerActorId === a.actorId));
    if (staff && query.developerActorId)
      rows = rows.filter((e) => e.developerActorId === query.developerActorId);
    if (query.kind) rows = rows.filter((e) => e.kind === query.kind);
    if (query.status) rows = rows.filter((e) => e.status === query.status);
    if (query.currency) rows = rows.filter((e) => e.currency === query.currency);
    rows.sort((x, y) => y.createdSeq - x.createdSeq);
    return { entries: rows.map((e) => this.#entryView(e, { staff })),
      total: rows.length };
  }

  // ---- পেআউট: port ছাড়া কখনো paid নয় ----
  #payoutView(p, { staff = false } = {}) {
    return { payoutRef: p.ref, currency: p.currency,
      amountMinor: p.amountMinor, status: p.status,
      paidMinor: p.paidMinor, providerRef: p.providerRef,
      ...(staff ? { developerActorId: p.developerActorId } : {}) };
  }
  requestPayout(actor, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    if (a.role !== "developer") fail("FORBIDDEN", 403);
    if (!CURRENCY_RE.test(body.currency ?? "")
      || !isMinor(body.amountMinor, 1)) fail("VALIDATION");
    const idem = body.idempotencyKey == null ? null
      : cleanText(body.idempotencyKey, 128);
    if (body.idempotencyKey != null && !idem) fail("VALIDATION");
    if (idem) {
      const dup = [...this.payouts.values()].find((p) =>
        p.tenantId === a.tenantId && p.developerActorId === a.actorId
        && p.idempotencyKey === idem);
      if (dup) return { ...this.#payoutView(dup), duplicate: true };
    }
    const rule = this.activeRules.get(a.tenantId) ?? null;
    const threshold = rule?.payoutThresholdMinor ?? 0;
    if (body.amountMinor < threshold) fail("PAYOUT_BELOW_THRESHOLD", 409);
    const available = this.#group(a.tenantId, a.actorId, body.currency)
      .availableMinor;
    if (body.amountMinor > available) fail("PAYOUT_EXCEEDS_AVAILABLE", 409);
    const ref = this.#ref("pay_");
    const payout = { ref, tenantId: a.tenantId, developerActorId: a.actorId,
      currency: body.currency, amountMinor: body.amountMinor,
      status: "pending", paidMinor: 0, providerRef: null,
      idempotencyKey: idem, createdSeq: ++this.seq };
    this.payouts.set(ref, payout); // pending অনুরোধ জমা আটকে রাখে (hold)
    this.#audit(a.tenantId, a.actorId, "payout.request", ref, "pending");
    return { ...this.#payoutView(payout), duplicate: false };
  }
  async processPayout(actor, payoutRef) {
    const a = this.#actor(actor); this.#writable(); this.#finance(a);
    const p = this.payouts.get(payoutRef);
    if (!p || p.tenantId !== a.tenantId) fail("NOT_FOUND", 404);
    if (p.status === "paid")
      return { ...this.#payoutView(p, { staff: true }), duplicate: true };
    if (typeof this.payoutPort !== "function") {
      this.#audit(a.tenantId, a.actorId, "payout.process", p.ref, "unbound");
      fail("PAYOUT_PORT_UNBOUND", 503); // pending-ই থাকে, paid নয়
    }
    let result;
    try {
      result = await this.payoutPort({ tenantId: a.tenantId, payoutRef: p.ref,
        developerActorId: p.developerActorId, amountMinor: p.amountMinor,
        currency: p.currency, idempotencyKey: p.ref });
    } catch {
      this.#audit(a.tenantId, a.actorId, "payout.process", p.ref, "unbound");
      fail("PAYOUT_PORT_UNBOUND", 503);
    }
    const providerRef = cleanText(result?.providerRef, 128);
    if (!result || result.paid !== true || !providerRef
      || (result.amountMinor != null && result.amountMinor !== p.amountMinor)
      || (result.currency != null && result.currency !== p.currency)) {
      this.#audit(a.tenantId, a.actorId, "payout.process", p.ref, "not_paid");
      fail("PAYOUT_NOT_PAID", 409);
    }
    p.status = "paid"; p.paidMinor = p.amountMinor; p.providerRef = providerRef;
    this.#audit(a.tenantId, a.actorId, "payout.process", p.ref, "paid");
    return { ...this.#payoutView(p, { staff: true }), duplicate: false };
  }
  listPayouts(actor) {
    const a = this.#actor(actor);
    const staff = a.role !== "developer";
    const rows = [...this.payouts.values()].filter((p) =>
      p.tenantId === a.tenantId && (staff || p.developerActorId === a.actorId))
      .sort((x, y) => y.createdSeq - x.createdSeq);
    return { payouts: rows.map((p) => this.#payoutView(p, { staff })),
      total: rows.length };
  }

  auditTrail(actor) {
    const a = this.#actor(actor); this.#finance(a);
    const rows = this.audit.filter((r) => r.tenantId === a.tenantId);
    return { audit: rows, total: rows.length, dropped: this.auditDropped,
      auditChain: false };
  }
  stats(actor) {
    const a = this.#actor(actor);
    if (a.role !== "super_admin") fail("FORBIDDEN", 403);
    const mine = [...this.entries.values()].filter((e) => e.tenantId === a.tenantId);
    return { tenantId: a.tenantId, entries: mine.length,
      sales: mine.filter((e) => e.kind === "sale").length,
      pendingClawbacks: mine.filter((e) => e.status === "pending").length,
      payouts: [...this.payouts.values()]
        .filter((p) => p.tenantId === a.tenantId).length,
      ruleVersion: this.activeRules.get(a.tenantId)?.version ?? null,
      salePortBound: typeof this.verifiedSalePort === "function",
      refundPortBound: typeof this.verifiedRefundPort === "function",
      payoutPortBound: typeof this.payoutPort === "function",
      customers: 0, revenue: 0, pilot: 0 };
  }
}

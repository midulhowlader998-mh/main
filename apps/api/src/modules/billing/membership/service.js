// Membership (steps 531-535): recurring entitlement, not just payment.
// Fail-closed honesty rules:
//  - A membership becomes active ONLY on a host-bound verified payment
//    port whose proof matches the server snapshot amount+currency
//    exactly. Port unbound => join/change/renew stay pending, honest
//    503 on confirmation, zero entitlement. No free activation path.
//  - Price, entitlement keys, seat limit, grace and proration are
//    server truth from the plan snapshot; client-sent amount / tenant /
//    role / status / entitlement fields are rejected, never trusted.
//  - Cancel: active -> cancelled_but_running (entitlement to cycle end,
//    no renewal); pending/grace -> ended. Refund: only a verified
//    refund port revokes; full (cumulative) refund revokes entitlement
//    and seats at once, partial refund is recorded and access continues.
//  - Tenant and role come only from the host actor. Cross-tenant or
//    other-member records read as NOT_FOUND. Every state change writes
//    a bn+en audit entry without payment references or secrets.
// Customers 0, revenue 0, pilot 0: no count/rating/retention field exists.
import { randomUUID } from "node:crypto";
import { fail } from "./errors.js";

export const ROLES = Object.freeze([
  "platform_admin", "billing_manager", "institution_admin", "member", "seat_member",
]);
export const PLAN_STATUSES = Object.freeze(["draft", "published", "inactive"]);
export const MEMBERSHIP_STATUSES = Object.freeze([
  "pending_payment", "active", "grace", "cancelled_but_running",
  "suspended", "ended", "refunded",
]);
export const ENTITLED_STATUSES = Object.freeze(["active", "grace", "cancelled_but_running"]);
const CURRENCIES = new Set(["BDT", "USD", "EUR", "GBP", "INR", "JPY", "AUD", "CAD", "SGD", "AED"]);
const INTERVALS = new Set(["month", "year"]);
const MAX_AMOUNT_MINOR = 10 ** 12;
const DAY_MS = 86_400_000;

const isInt = (v) => typeof v === "number" && Number.isSafeInteger(v);
const clone = (v) => structuredClone(v);
const normName = (s) => String(s).normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");

function allowOnly(input, allowed) {
  if (!input || typeof input !== "object" || Array.isArray(input)) fail("VALIDATION", "body");
  for (const k of Object.keys(input)) if (!allowed.includes(k)) fail("FORBIDDEN_FIELD", k);
}
function reqStr(v, f, { min = 1, max = 200 } = {}) {
  if (typeof v !== "string" || v.trim().length < min || v.trim().length > max)
    fail("VALIDATION", f);
  return v.trim();
}
function idemKey(v) {
  if (typeof v !== "string" || v.length < 8 || v.length > 128)
    fail("IDEMPOTENCY_KEY_REQUIRED");
  return v;
}
function addInterval(startMs, interval) {
  const d = new Date(startMs);
  if (interval === "year") d.setUTCFullYear(d.getUTCFullYear() + 1);
  else d.setUTCMonth(d.getUTCMonth() + 1);
  return d.getTime();
}
/** Prorated upgrade due: ceil(diff * remaining / total), integer minor. */
export function proratedDueMinor(oldMinor, newMinor, cycleStartMs, cycleEndMs, nowMs) {
  const diff = newMinor - oldMinor;
  if (diff <= 0) return 0;
  const total = cycleEndMs - cycleStartMs;
  const remaining = Math.min(Math.max(cycleEndMs - nowMs, 0), total);
  if (total <= 0 || remaining <= 0) return diff;
  const num = BigInt(diff) * BigInt(remaining);
  const den = BigInt(total);
  return Number((num + den - 1n) / den); // ceil: never undercharge by rounding
}

function validatePlanInput(input, { partial = false } = {}) {
  allowOnly(input, ["nameBn", "nameEn", "descriptionBn", "descriptionEn", "prices",
    "entitlementKeys", "seatLimit", "graceDays", "status", "expectedVersion"]);
  const out = {};
  for (const f of ["nameBn", "nameEn"])
    if (!partial || f in input) out[f] = reqStr(input[f], f, { max: 120 });
  for (const f of ["descriptionBn", "descriptionEn"])
    if (f in input) out[f] = input[f] == null ? null : reqStr(input[f], f, { max: 1000 });
    else if (!partial) out[f] = null;
  if (!partial || "prices" in input) {
    if (!Array.isArray(input.prices) || input.prices.length === 0 || input.prices.length > 20)
      fail("VALIDATION", "prices");
    const seen = new Set();
    out.prices = input.prices.map((p) => {
      if (!p || typeof p !== "object") fail("VALIDATION", "prices");
      allowOnly(p, ["currency", "interval", "amountMinor"]);
      if (!CURRENCIES.has(p.currency) || !INTERVALS.has(p.interval)
          || !isInt(p.amountMinor) || p.amountMinor <= 0 || p.amountMinor > MAX_AMOUNT_MINOR)
        fail("VALIDATION", "prices.amountMinor must be a positive integer; no free activation");
      const key = `${p.currency}:${p.interval}`;
      if (seen.has(key)) fail("VALIDATION", "prices.duplicate");
      seen.add(key);
      return { currency: p.currency, interval: p.interval, amountMinor: p.amountMinor };
    });
  }
  if (!partial || "entitlementKeys" in input) {
    const list = input.entitlementKeys ?? [];
    if (!Array.isArray(list) || list.length === 0 || list.length > 100)
      fail("VALIDATION", "entitlementKeys");
    const seen = new Set();
    out.entitlementKeys = list.map((k) => {
      if (typeof k !== "string" || !/^[a-z][a-z0-9_.-]{0,63}$/.test(k) || seen.has(k))
        fail("VALIDATION", "entitlementKeys");
      seen.add(k); return k;
    });
  }
  if (!partial || "seatLimit" in input) {
    const v = input.seatLimit ?? 1;
    if (!isInt(v) || v < 1 || v > 100_000) fail("VALIDATION", "seatLimit");
    out.seatLimit = v;
  }
  if (!partial || "graceDays" in input) {
    const v = input.graceDays ?? 7;
    if (!isInt(v) || v < 0 || v > 30) fail("VALIDATION", "graceDays");
    out.graceDays = v;
  }
  return out;
}
const snapshotOf = (plan, price) => ({
  planId: plan.id, planRevision: plan.revision,
  nameBn: plan.nameBn, nameEn: plan.nameEn,
  price: { ...price }, entitlementKeys: [...plan.entitlementKeys],
  seatLimit: plan.seatLimit, graceDays: plan.graceDays,
});

export class MembershipService {
  constructor({ now = () => Date.now(), idGen = () => randomUUID(),
                paymentPort = null, refundPort = null,
                maxWritesPerMinute = 60 } = {}) {
    this.now = now; this.idGen = idGen;
    // Host binds ONLY with a real verified adapter/webhook checker:
    // paymentPort.verify({purpose, membershipId, tenantId, provider,
    //   reference, amountMinor, currency})
    //   -> {verified:true, provider, reference, amountMinor, currency}
    // refundPort.verifyRefund({...same, amountMinor}) -> same shape.
    this.paymentPort = paymentPort;
    this.refundPort = refundPort;
    this.maxWritesPerMinute = maxWritesPerMinute;
    this.plans = new Map();
    this.memberships = new Map();   // id -> membership
    this.idempotency = new Map();   // scope -> {fingerprint, result}
    this.confirmedRefs = new Map(); // provider:reference -> membershipId
    this.writeLog = new Map();
    this.auditLog = [];
  }
  #iso = (ms = this.now()) => new Date(ms).toISOString();
  #audit(actor, action, bn, en, detail = {}) {
    this.auditLog.push({ id: this.idGen(), actorId: actor?.accountId ?? "system",
      role: actor?.role ?? null, tenantId: actor?.tenantId ?? detail.tenantId ?? null,
      action, message: { bn, en }, ...detail, at: this.#iso() });
  }
  #rateLimit(actor) {
    const t = this.now();
    const list = (this.writeLog.get(actor.accountId) ?? []).filter((x) => t - x < 60_000);
    if (list.length >= this.maxWritesPerMinute) fail("RATE_LIMITED");
    list.push(t); this.writeLog.set(actor.accountId, list);
  }
  #actor(actor, { tenant = true } = {}) {
    if (!actor?.accountId || !ROLES.includes(actor.role)) fail("UNAUTHENTICATED");
    if (tenant && actor.role !== "platform_admin"
        && (typeof actor.tenantId !== "string" || !actor.tenantId)) fail("FORBIDDEN", "tenant");
    return actor;
  }
  #idem(actor, key, fingerprint, produce) {
    const scope = `${actor.tenantId ?? "platform"}:${actor.accountId}:${key}`;
    const prior = this.idempotency.get(scope);
    if (prior) {
      if (prior.fingerprint !== fingerprint) fail("IDEMPOTENCY_CONFLICT");
      return { ...clone(prior.result), deduplicated: true };
    }
    const result = produce();
    this.idempotency.set(scope, { fingerprint, result: clone(result) });
    return result;
  }
  // Lazy, explainable expiry: entitlement never outlives its paid cycle
  // (+ declared grace). Transitions are audited as system actions.
  #refresh(m) {
    const t = this.now();
    const end = (reasonBn, reasonEn) => {
      m.status = "ended"; m.endedAt = this.#iso();
      for (const s of m.seats.values()) if (s.status === "active") s.status = "revoked";
      this.#audit(null, "membership.ended", reasonBn, reasonEn,
        { tenantId: m.tenantId, membershipId: m.id });
    };
    if (m.status === "cancelled_but_running" && t >= m.cycleEndMs)
      end("বাতিল করা সদস্যপদের চক্র শেষ — অধিকার শেষ", "Cancelled membership cycle ended — entitlement ended");
    else if (m.status === "active" && t >= m.cycleEndMs) {
      const graceEnd = m.cycleEndMs + m.snapshot.graceDays * DAY_MS;
      if (t < graceEnd) {
        m.status = "grace"; m.graceEndsMs = graceEnd;
        this.#audit(null, "membership.grace",
          "নবায়ন বাকি — করুণা-অবস্থায় অধিকার চলমান",
          "Renewal due — entitlement continues in grace period",
          { tenantId: m.tenantId, membershipId: m.id });
      } else end("করুণা-সময় শেষ — সদস্যপদ শেষ", "Grace period over — membership ended");
    } else if (m.status === "grace" && t >= m.graceEndsMs)
      end("করুণা-সময় শেষ — সদস্যপদ শেষ", "Grace period over — membership ended");
    return m;
  }
  #find(actor, membershipId) {
    const m = this.memberships.get(membershipId);
    if (!m) fail("NOT_FOUND");
    if (actor.role === "platform_admin") return this.#refresh(m);
    if (m.tenantId !== actor.tenantId) fail("NOT_FOUND");
    if (actor.role === "billing_manager" || actor.role === "institution_admin")
      return this.#refresh(m);
    if (m.ownerAccountId === actor.accountId) return this.#refresh(m);
    if (m.seats.get(actor.accountId)?.status === "active") return this.#refresh(m);
    fail("NOT_FOUND");
  }
  #ownMembership(actor, membershipId) {
    const m = this.#find(actor, membershipId);
    if (m.ownerAccountId !== actor.accountId) fail("NOT_FOUND");
    return m;
  }
  #planView(p) {
    return { id: p.id, nameBn: p.nameBn, nameEn: p.nameEn,
      descriptionBn: p.descriptionBn, descriptionEn: p.descriptionEn,
      status: p.status, prices: p.prices.map((x) => ({ ...x })),
      entitlementKeys: [...p.entitlementKeys], seatLimit: p.seatLimit,
      graceDays: p.graceDays, revision: p.revision, version: p.version,
      createdAt: p.createdAt, updatedAt: p.updatedAt };
  }
  #view(m, { seats = false } = {}) {
    const entitled = ENTITLED_STATUSES.includes(m.status);
    return { id: m.id, tenantId: m.tenantId, ownerAccountId: m.ownerAccountId,
      ownerKind: m.ownerKind, status: m.status, entitled,
      plan: clone(m.snapshot),
      cycleStartAt: m.cycleStartMs ? this.#iso(m.cycleStartMs) : null,
      cycleEndAt: m.cycleEndMs ? this.#iso(m.cycleEndMs) : null,
      graceEndsAt: m.graceEndsMs ? this.#iso(m.graceEndsMs) : null,
      cancelAtCycleEnd: m.status === "cancelled_but_running",
      pendingChange: m.pendingChange ? clone(m.pendingChange) : null,
      refund: m.refund ? { status: m.refund.status,
        requestedMinor: m.refund.requestedMinor,
        refundedMinor: m.refund.refundedMinor, currency: m.snapshot.price.currency } : null,
      seatsUsed: [...m.seats.values()].filter((s) => s.status === "active").length,
      seatLimit: m.snapshot.seatLimit,
      ...(seats ? { seats: [...m.seats.values()].map((s) => ({ ...s })) } : {}),
      cycles: m.cycles.map((c) => ({ ...c })),
      createdAt: m.createdAt, updatedAt: m.updatedAt };
  }

  // ---- Plans (platform_admin; never deleted, only deactivated) ----
  createPlan(actor, input = {}) {
    this.#actor(actor, { tenant: false });
    if (actor.role !== "platform_admin") fail("FORBIDDEN");
    this.#rateLimit(actor);
    const data = validatePlanInput(input);
    for (const p of this.plans.values())
      if ([normName(p.nameBn), normName(p.nameEn)]
          .some((n) => n === normName(data.nameBn) || n === normName(data.nameEn)))
        fail("PLAN_NAME_TAKEN");
    const plan = { id: this.idGen(), ...data, status: "draft", revision: 1,
      version: 1, createdAt: this.#iso(), updatedAt: this.#iso() };
    this.plans.set(plan.id, plan);
    this.#audit(actor, "membership_plan.created",
      "সদস্যপদ পরিকল্পনা তৈরি হয়েছে", "Membership plan created", { planId: plan.id });
    return { plan: this.#planView(plan) };
  }
  updatePlan(actor, planId, input = {}) {
    this.#actor(actor, { tenant: false });
    if (actor.role !== "platform_admin") fail("FORBIDDEN");
    this.#rateLimit(actor);
    const plan = this.plans.get(planId);
    if (!plan) fail("PLAN_NOT_FOUND");
    if (!isInt(input.expectedVersion)) fail("VALIDATION", "expectedVersion");
    if (input.expectedVersion !== plan.version) fail("PLAN_VERSION_CONFLICT");
    const data = validatePlanInput(input, { partial: true });
    let status = plan.status;
    if ("status" in input) {
      const allowed = { draft: ["draft", "published", "inactive"],
        published: ["published", "inactive"], inactive: ["inactive", "published"] };
      if (!PLAN_STATUSES.includes(input.status) || !allowed[plan.status].includes(input.status))
        fail("INVALID_STATE", `${plan.status} -> ${input.status}`);
      status = input.status;
    }
    for (const p of this.plans.values()) {
      if (p.id === plan.id) continue;
      const bn = normName(data.nameBn ?? plan.nameBn), en = normName(data.nameEn ?? plan.nameEn);
      if ([normName(p.nameBn), normName(p.nameEn)].some((n) => n === bn || n === en))
        fail("PLAN_NAME_TAKEN");
    }
    Object.assign(plan, data, { status });
    plan.version += 1;
    if (data.prices || data.entitlementKeys || data.seatLimit || data.graceDays)
      plan.revision += 1; // existing memberships keep their snapshot
    plan.updatedAt = this.#iso();
    this.#audit(actor, "membership_plan.updated",
      "সদস্যপদ পরিকল্পনা হালনাগাদ হয়েছে", "Membership plan updated",
      { planId: plan.id, status: plan.status, revision: plan.revision });
    return { plan: this.#planView(plan) };
  }
  listPlans(actor) {
    this.#actor(actor, { tenant: false });
    const all = [...this.plans.values()];
    const visible = actor.role === "platform_admin"
      ? all : all.filter((p) => p.status === "published");
    return { plans: visible.map((p) => this.#planView(p)) };
  }

  // ---- Join: creates pending_payment only. Activation is separate. ----
  join(actor, input = {}) {
    this.#actor(actor);
    if (!["member", "institution_admin"].includes(actor.role)) fail("FORBIDDEN");
    this.#rateLimit(actor);
    allowOnly(input, ["planId", "currency", "interval", "idempotencyKey"]);
    const key = idemKey(input.idempotencyKey);
    const fingerprint = JSON.stringify({ op: "join", planId: input.planId,
      currency: input.currency, interval: input.interval });
    return this.#idem(actor, key, fingerprint, () => {
      const plan = this.plans.get(input.planId);
      if (!plan || plan.status === "draft") fail("PLAN_NOT_FOUND");
      if (plan.status !== "published") fail("PLAN_NOT_PUBLISHED");
      const price = plan.prices.find((p) => p.currency === input.currency
        && p.interval === input.interval);
      if (!price) fail("PRICE_NOT_FOUND");
      for (const m of this.memberships.values()) {
        this.#refresh(m);
        if (m.tenantId === actor.tenantId && m.ownerAccountId === actor.accountId
            && !["ended", "refunded"].includes(m.status)) fail("MEMBERSHIP_EXISTS");
      }
      const m = { id: this.idGen(), tenantId: actor.tenantId,
        ownerAccountId: actor.accountId,
        ownerKind: actor.role === "institution_admin" ? "institution" : "individual",
        snapshot: snapshotOf(plan, price), status: "pending_payment",
        cycleStartMs: null, cycleEndMs: null, graceEndsMs: null,
        paidMinor: 0, pendingChange: null, refund: null, suspendedFrom: null,
        seats: new Map(), cycles: [], createdAt: this.#iso(), updatedAt: this.#iso() };
      this.memberships.set(m.id, m);
      this.#audit(actor, "membership.join_pending",
        "যোগদান অপেক্ষমাণ — যাচাইকৃত পেমেন্ট ছাড়া সক্রিয় নয়",
        "Join pending — not active without verified payment",
        { membershipId: m.id, planId: plan.id,
          amountMinor: price.amountMinor, currency: price.currency });
      return { membership: this.#view(m),
        payment: { state: this.paymentPort ? "awaiting_verified_payment" : "payment_port_unbound",
          amountMinor: price.amountMinor, currency: price.currency,
          message: { bn: "পেমেন্ট যাচাই না হওয়া পর্যন্ত অধিকার মিলবে না",
            en: "No entitlement until payment is verified" } } };
    });
  }

  async #verify(port, kind, actor, m, { provider, reference, amountMinor, currency, purpose }) {
    if (!port || typeof (kind === "refund" ? port.verifyRefund : port.verify) !== "function")
      fail(kind === "refund" ? "REFUND_PORT_UNBOUND" : "PAYMENT_PORT_UNBOUND");
    const refKey = `${provider}:${reference}`;
    if (this.confirmedRefs.has(refKey)) fail("PAYMENT_REFERENCE_REUSED");
    let proof;
    try {
      const fn = kind === "refund" ? port.verifyRefund : port.verify;
      proof = await fn.call(port, { purpose, membershipId: m.id, tenantId: m.tenantId,
        provider, reference, amountMinor, currency });
    } catch { fail(kind === "refund" ? "REFUND_NOT_VERIFIED" : "PAYMENT_NOT_VERIFIED"); }
    if (!proof || proof.verified !== true)
      fail(kind === "refund" ? "REFUND_NOT_VERIFIED" : "PAYMENT_NOT_VERIFIED");
    if (proof.amountMinor !== amountMinor || proof.currency !== currency
        || proof.provider !== provider || proof.reference !== reference)
      fail("AMOUNT_MISMATCH");
    this.confirmedRefs.set(refKey, m.id);
    return proof;
  }
  #paymentInput(input, extra = []) {
    allowOnly(input, ["membershipId", "provider", "reference", "idempotencyKey", ...extra]);
    return { membershipId: reqStr(input.membershipId, "membershipId", { max: 128 }),
      provider: reqStr(input.provider, "provider", { max: 64 }),
      reference: reqStr(input.reference, "reference", { min: 4, max: 200 }),
      key: idemKey(input.idempotencyKey) };
  }
  #startCycle(m, startMs, amountMinor, purpose) {
    m.cycleStartMs = startMs;
    m.cycleEndMs = addInterval(startMs, m.snapshot.price.interval);
    m.graceEndsMs = null;
    m.paidMinor = amountMinor;
    m.status = "active";
    m.cycles.push({ purpose, amountMinor, currency: m.snapshot.price.currency,
      cycleStartAt: this.#iso(m.cycleStartMs), cycleEndAt: this.#iso(m.cycleEndMs),
      planId: m.snapshot.planId, planRevision: m.snapshot.planRevision });
    m.updatedAt = this.#iso();
  }

  /** Activate a pending join (or a pending upgrade) on verified payment. */
  async confirmPayment(actor, input = {}) {
    this.#actor(actor);
    this.#rateLimit(actor);
    const { membershipId, provider, reference, key } = this.#paymentInput(input);
    const m = this.#find(actor, membershipId);
    if (!["billing_manager", "platform_admin"].includes(actor.role)
        && m.ownerAccountId !== actor.accountId) fail("NOT_FOUND");
    const fingerprint = JSON.stringify({ op: "confirm", membershipId, provider, reference });
    const scope = `${actor.tenantId ?? "platform"}:${actor.accountId}:${key}`;
    const prior = this.idempotency.get(scope);
    if (prior) {
      if (prior.fingerprint !== fingerprint) fail("IDEMPOTENCY_CONFLICT");
      return { ...clone(prior.result), deduplicated: true };
    }
    let result;
    if (m.status === "pending_payment") {
      const { amountMinor, currency } = m.snapshot.price;
      await this.#verify(this.paymentPort, "payment", actor, m,
        { provider, reference, amountMinor, currency, purpose: "membership_join" });
      this.#startCycle(m, this.now(), amountMinor, "join");
      this.#audit(actor, "membership.activated",
        "যাচাইকৃত পেমেন্টে সদস্যপদ সক্রিয় হয়েছে",
        "Membership activated on verified payment",
        { tenantId: m.tenantId, membershipId: m.id, amountMinor, currency });
      result = { membership: this.#view(m) };
    } else if (m.pendingChange?.kind === "upgrade"
        && ["active", "grace"].includes(m.status)) {
      const { amountDueMinor, snapshot } = m.pendingChange;
      await this.#verify(this.paymentPort, "payment", actor, m,
        { provider, reference, amountMinor: amountDueMinor,
          currency: snapshot.price.currency, purpose: "membership_change_plan" });
      m.snapshot = clone(snapshot);
      m.paidMinor += amountDueMinor;
      m.pendingChange = null;
      m.updatedAt = this.#iso();
      this.#audit(actor, "membership.plan_upgraded",
        "আনুপাতিক অর্থের যাচাইকৃত পেমেন্টে পরিকল্পনা উন্নীত হয়েছে",
        "Plan upgraded on verified prorated payment",
        { tenantId: m.tenantId, membershipId: m.id, amountMinor: amountDueMinor,
          currency: snapshot.price.currency });
      result = { membership: this.#view(m) };
    } else fail("INVALID_STATE", m.status);
    this.idempotency.set(scope, { fingerprint, result: clone(result) });
    return result;
  }

  /** Renewal: verified payment only; duplicate reference never re-charges. */
  async renew(actor, input = {}) {
    this.#actor(actor);
    this.#rateLimit(actor);
    const { membershipId, provider, reference, key } = this.#paymentInput(input);
    const m = this.#find(actor, membershipId);
    if (!["billing_manager", "platform_admin"].includes(actor.role)
        && m.ownerAccountId !== actor.accountId) fail("NOT_FOUND");
    if (!["active", "grace", "ended"].includes(m.status)
        || (m.status === "ended" && !m.cycleEndMs)) fail("INVALID_STATE", m.status);
    const scheduled = m.pendingChange?.kind === "scheduled" ? m.pendingChange : null;
    const target = scheduled ? scheduled.snapshot : m.snapshot;
    const { amountMinor, currency } = target.price;
    const fingerprint = JSON.stringify({ op: "renew", membershipId, provider, reference });
    const scope = `${actor.tenantId ?? "platform"}:${actor.accountId}:${key}`;
    const prior = this.idempotency.get(scope);
    if (prior) {
      if (prior.fingerprint !== fingerprint) fail("IDEMPOTENCY_CONFLICT");
      return { ...clone(prior.result), deduplicated: true };
    }
    await this.#verify(this.paymentPort, "payment", actor, m,
      { provider, reference, amountMinor, currency, purpose: "membership_renewal" });
    const t = this.now();
    // Continuous cycle when paid in time/in grace; a late payment after
    // the membership ended starts fresh — the gap is never backdated.
    const startMs = m.status === "ended" ? t : m.cycleEndMs;
    if (scheduled) { m.snapshot = clone(scheduled.snapshot); m.pendingChange = null; }
    if (m.refund?.status === "pending") m.refund = null;
    this.#startCycle(m, startMs, amountMinor, "renewal");
    this.#audit(actor, "membership.renewed",
      "যাচাইকৃত পেমেন্টে সদস্যপদ নবায়ন হয়েছে",
      "Membership renewed on verified payment",
      { tenantId: m.tenantId, membershipId: m.id, amountMinor, currency });
    const result = { membership: this.#view(m) };
    this.idempotency.set(scope, { fingerprint, result: clone(result) });
    return result;
  }

  /** Host/billing reports a failed renewal charge: grace, never instant cut. */
  recordRenewalFailure(actor, input = {}) {
    this.#actor(actor);
    if (!["billing_manager", "platform_admin"].includes(actor.role)) fail("FORBIDDEN");
    this.#rateLimit(actor);
    allowOnly(input, ["membershipId", "reasonCode"]);
    const m = this.#find(actor, reqStr(input.membershipId, "membershipId", { max: 128 }));
    const reasonCode = reqStr(input.reasonCode ?? "payment_failed", "reasonCode", { max: 64 });
    if (!/^[a-z][a-z0-9_]{0,63}$/.test(reasonCode)) fail("VALIDATION", "reasonCode");
    if (m.status === "active" && this.now() >= m.cycleEndMs) {
      m.status = "grace";
      m.graceEndsMs = m.cycleEndMs + m.snapshot.graceDays * DAY_MS;
      this.#refresh(m);
    } else if (!["active", "grace"].includes(m.status)) fail("INVALID_STATE", m.status);
    // Failure before cycle end: recorded, entitlement untouched.
    this.#audit(actor, "membership.renewal_failed",
      "নবায়নের পেমেন্ট ব্যর্থ — অধিকার হঠাৎ কাটা হয়নি",
      "Renewal payment failed — entitlement was not cut abruptly",
      { tenantId: m.tenantId, membershipId: m.id, reasonCode, status: m.status });
    m.updatedAt = this.#iso();
    return { membership: this.#view(m),
      message: { bn: "পেমেন্ট ব্যর্থ হয়েছে; করুণা-সময়ের মধ্যে নবায়ন করুন",
        en: "Payment failed; renew within the grace period" } };
  }

  cancel(actor, input = {}) {
    this.#actor(actor);
    this.#rateLimit(actor);
    allowOnly(input, ["membershipId", "idempotencyKey"]);
    const key = idemKey(input.idempotencyKey);
    const m = this.#ownMembership(actor, reqStr(input.membershipId, "membershipId", { max: 128 }));
    return this.#idem(actor, key,
      JSON.stringify({ op: "cancel", membershipId: m.id }), () => {
        if (m.status === "active") m.status = "cancelled_but_running";
        else if (["pending_payment", "grace"].includes(m.status)) {
          m.status = "ended"; m.endedAt = this.#iso();
          for (const s of m.seats.values()) if (s.status === "active") s.status = "revoked";
        } else if (!["cancelled_but_running", "ended", "refunded"].includes(m.status))
          fail("INVALID_STATE", m.status);
        m.pendingChange = null;
        m.updatedAt = this.#iso();
        this.#audit(actor, "membership.cancelled",
          m.status === "cancelled_but_running"
            ? "বাতিল হয়েছে — চলমান চক্রের শেষ পর্যন্ত অধিকার থাকবে, নবায়ন হবে না"
            : "সদস্যপদ বাতিল ও শেষ হয়েছে",
          m.status === "cancelled_but_running"
            ? "Cancelled — entitlement runs to cycle end, no renewal"
            : "Membership cancelled and ended",
          { tenantId: m.tenantId, membershipId: m.id, status: m.status });
        return { membership: this.#view(m) };
      });
  }
  resume(actor, input = {}) {
    this.#actor(actor);
    this.#rateLimit(actor);
    allowOnly(input, ["membershipId", "idempotencyKey"]);
    const key = idemKey(input.idempotencyKey);
    const m = this.#ownMembership(actor, reqStr(input.membershipId, "membershipId", { max: 128 }));
    return this.#idem(actor, key,
      JSON.stringify({ op: "resume", membershipId: m.id }), () => {
        if (m.status !== "cancelled_but_running") fail("INVALID_STATE", m.status);
        m.status = "active"; m.updatedAt = this.#iso();
        this.#audit(actor, "membership.resumed",
          "বাতিল ফিরিয়ে সদস্যপদ আবার চলমান", "Cancellation reversed; membership running again",
          { tenantId: m.tenantId, membershipId: m.id });
        return { membership: this.#view(m) };
      });
  }

  changePlan(actor, input = {}) {
    this.#actor(actor);
    this.#rateLimit(actor);
    allowOnly(input, ["membershipId", "planId", "currency", "interval", "idempotencyKey"]);
    const key = idemKey(input.idempotencyKey);
    const m = this.#ownMembership(actor, reqStr(input.membershipId, "membershipId", { max: 128 }));
    return this.#idem(actor, key, JSON.stringify({ op: "change", membershipId: m.id,
      planId: input.planId, currency: input.currency, interval: input.interval }), () => {
      if (!["active", "grace"].includes(m.status)) fail("INVALID_STATE", m.status);
      const plan = this.plans.get(input.planId);
      if (!plan || plan.status === "draft") fail("PLAN_NOT_FOUND");
      if (plan.status !== "published") fail("PLAN_NOT_PUBLISHED");
      const price = plan.prices.find((p) => p.currency === input.currency
        && p.interval === input.interval);
      if (!price) fail("PRICE_NOT_FOUND");
      if (plan.id === m.snapshot.planId
          && price.currency === m.snapshot.price.currency
          && price.interval === m.snapshot.price.interval)
        fail("INVALID_STATE", "same plan");
      const seatsUsed = [...m.seats.values()].filter((s) => s.status === "active").length;
      if (seatsUsed > plan.seatLimit) fail("DOWNGRADE_SEATS_BLOCK");
      const snap = snapshotOf(plan, price);
      const sameTerms = price.currency === m.snapshot.price.currency
        && price.interval === m.snapshot.price.interval;
      const upgrade = sameTerms && price.amountMinor > m.snapshot.price.amountMinor;
      if (upgrade) {
        const amountDueMinor = proratedDueMinor(m.snapshot.price.amountMinor,
          price.amountMinor, m.cycleStartMs, m.cycleEndMs, this.now());
        m.pendingChange = { kind: "upgrade", snapshot: snap, amountDueMinor,
          currency: price.currency, state: this.paymentPort
            ? "awaiting_verified_payment" : "payment_port_unbound" };
        this.#audit(actor, "membership.change_pending",
          "উন্নীতকরণ অপেক্ষমাণ — আনুপাতিক অর্থ যাচাই না হলে পুরোনো অধিকারই থাকবে",
          "Upgrade pending — old entitlement stays until prorated payment is verified",
          { tenantId: m.tenantId, membershipId: m.id, amountDueMinor,
            currency: price.currency });
      } else {
        // Downgrade / equal / different terms: next cycle, no silent
        // refund of the difference and no mid-cycle entitlement cut.
        m.pendingChange = { kind: "scheduled", snapshot: snap, amountDueMinor: 0,
          currency: price.currency, effectiveAt: this.#iso(m.cycleEndMs) };
        this.#audit(actor, "membership.change_scheduled",
          "পরিকল্পনা বদল পরের চক্র থেকে কার্যকর হবে",
          "Plan change takes effect from the next cycle",
          { tenantId: m.tenantId, membershipId: m.id });
      }
      m.updatedAt = this.#iso();
      return { membership: this.#view(m) };
    });
  }

  // ---- Refund: request is pending; only verified refund revokes ----
  requestRefund(actor, input = {}) {
    this.#actor(actor);
    this.#rateLimit(actor);
    allowOnly(input, ["membershipId", "amountMinor", "reason", "idempotencyKey"]);
    const key = idemKey(input.idempotencyKey);
    const m = this.#find(actor, reqStr(input.membershipId, "membershipId", { max: 128 }));
    if (!["billing_manager", "platform_admin"].includes(actor.role)
        && m.ownerAccountId !== actor.accountId) fail("NOT_FOUND");
    return this.#idem(actor, key, JSON.stringify({ op: "refund_req",
      membershipId: m.id, amountMinor: input.amountMinor }), () => {
      if (!["active", "grace", "cancelled_but_running", "suspended"].includes(m.status))
        fail("INVALID_STATE", m.status);
      if (!isInt(input.amountMinor) || input.amountMinor <= 0) fail("VALIDATION", "amountMinor");
      const already = m.refund?.refundedMinor ?? 0;
      if (already + input.amountMinor > m.paidMinor) fail("REFUND_EXCEEDS_PAID");
      const reason = reqStr(input.reason ?? "requested", "reason", { max: 500 });
      m.refund = { status: "pending", requestedMinor: input.amountMinor,
        refundedMinor: already, reason };
      m.updatedAt = this.#iso();
      this.#audit(actor, "membership.refund_requested",
        "ফেরতের অনুরোধ অপেক্ষমাণ — যাচাই না হলে ফেরত সম্পন্ন নয়",
        "Refund requested and pending — not completed until verified",
        { tenantId: m.tenantId, membershipId: m.id,
          amountMinor: input.amountMinor, currency: m.snapshot.price.currency });
      return { membership: this.#view(m) };
    });
  }
  async confirmRefund(actor, input = {}) {
    this.#actor(actor);
    if (!["billing_manager", "platform_admin"].includes(actor.role)) fail("FORBIDDEN");
    this.#rateLimit(actor);
    const { membershipId, provider, reference, key } = this.#paymentInput(input);
    const m = this.#find(actor, membershipId);
    if (m.refund?.status !== "pending") fail("INVALID_STATE", "no pending refund");
    const amountMinor = m.refund.requestedMinor;
    const currency = m.snapshot.price.currency;
    const fingerprint = JSON.stringify({ op: "refund_confirm", membershipId, provider, reference });
    const scope = `${actor.tenantId ?? "platform"}:${actor.accountId}:${key}`;
    const prior = this.idempotency.get(scope);
    if (prior) {
      if (prior.fingerprint !== fingerprint) fail("IDEMPOTENCY_CONFLICT");
      return { ...clone(prior.result), deduplicated: true };
    }
    await this.#verify(this.refundPort, "refund", actor, m,
      { provider, reference, amountMinor, currency, purpose: "membership_refund" });
    m.refund.refundedMinor += amountMinor;
    m.refund.requestedMinor = 0;
    const full = m.refund.refundedMinor >= m.paidMinor;
    if (full) {
      m.refund.status = "refunded";
      m.status = "refunded"; m.pendingChange = null;
      for (const s of m.seats.values()) if (s.status === "active") s.status = "revoked";
    } else m.refund.status = "partially_refunded";
    m.updatedAt = this.#iso();
    this.#audit(actor, full ? "membership.refunded" : "membership.partially_refunded",
      full ? "পূর্ণ ফেরত যাচাই হয়েছে — অধিকার ও আসন প্রত্যাহার হয়েছে"
           : "আংশিক ফেরত যাচাই হয়েছে — সদস্যপদ চলমান আছে",
      full ? "Full refund verified — entitlement and seats revoked"
           : "Partial refund verified — membership continues",
      { tenantId: m.tenantId, membershipId: m.id, amountMinor, currency });
    const result = { membership: this.#view(m) };
    this.idempotency.set(scope, { fingerprint, result: clone(result) });
    return result;
  }

  suspend(actor, input = {}) {
    this.#actor(actor);
    if (!["billing_manager", "platform_admin"].includes(actor.role)) fail("FORBIDDEN");
    this.#rateLimit(actor);
    allowOnly(input, ["membershipId", "reason"]);
    const m = this.#find(actor, reqStr(input.membershipId, "membershipId", { max: 128 }));
    const reason = reqStr(input.reason, "reason", { max: 500 });
    if (!["active", "grace", "cancelled_but_running"].includes(m.status))
      fail("INVALID_STATE", m.status);
    m.suspendedFrom = m.status; m.status = "suspended"; m.updatedAt = this.#iso();
    this.#audit(actor, "membership.suspended",
      "সদস্যপদ স্থগিত — অধিকার বন্ধ", "Membership suspended — entitlement off",
      { tenantId: m.tenantId, membershipId: m.id, reason });
    return { membership: this.#view(m) };
  }
  reinstate(actor, input = {}) {
    this.#actor(actor);
    if (!["billing_manager", "platform_admin"].includes(actor.role)) fail("FORBIDDEN");
    this.#rateLimit(actor);
    allowOnly(input, ["membershipId"]);
    const m = this.#find(actor, reqStr(input.membershipId, "membershipId", { max: 128 }));
    if (m.status !== "suspended") fail("INVALID_STATE", m.status);
    m.status = m.suspendedFrom ?? "active"; m.suspendedFrom = null;
    this.#refresh(m); // paid cycle may have run out while suspended
    m.updatedAt = this.#iso();
    this.#audit(actor, "membership.reinstated",
      "স্থগিতাদেশ উঠেছে", "Suspension lifted",
      { tenantId: m.tenantId, membershipId: m.id, status: m.status });
    return { membership: this.#view(m) };
  }

  // ---- Institution seats (owner not counted in seatLimit) ----
  assignSeat(actor, input = {}) {
    this.#actor(actor);
    if (actor.role !== "institution_admin") fail("FORBIDDEN");
    this.#rateLimit(actor);
    allowOnly(input, ["membershipId", "accountId", "idempotencyKey"]);
    const key = idemKey(input.idempotencyKey);
    const m = this.#ownMembership(actor, reqStr(input.membershipId, "membershipId", { max: 128 }));
    const accountId = reqStr(input.accountId, "accountId", { max: 128 });
    return this.#idem(actor, key, JSON.stringify({ op: "seat_assign",
      membershipId: m.id, accountId }), () => {
      if (["ended", "refunded"].includes(m.status)) fail("INVALID_STATE", m.status);
      if (accountId === m.ownerAccountId) fail("VALIDATION", "owner needs no seat");
      const existing = m.seats.get(accountId);
      if (existing?.status === "active")
        return { membership: this.#view(m, { seats: true }), deduplicatedSeat: true };
      const used = [...m.seats.values()].filter((s) => s.status === "active").length;
      if (used >= m.snapshot.seatLimit) fail("SEAT_LIMIT_EXCEEDED");
      m.seats.set(accountId, { accountId, status: "active",
        assignedBy: actor.accountId, assignedAt: this.#iso() });
      m.updatedAt = this.#iso();
      this.#audit(actor, "membership.seat_assigned",
        "প্রতিষ্ঠানের আসন বণ্টন হয়েছে", "Institution seat assigned",
        { tenantId: m.tenantId, membershipId: m.id, seatAccountId: accountId });
      return { membership: this.#view(m, { seats: true }) };
    });
  }
  revokeSeat(actor, input = {}) {
    this.#actor(actor);
    if (actor.role !== "institution_admin") fail("FORBIDDEN");
    this.#rateLimit(actor);
    allowOnly(input, ["membershipId", "accountId"]);
    const m = this.#ownMembership(actor, reqStr(input.membershipId, "membershipId", { max: 128 }));
    const accountId = reqStr(input.accountId, "accountId", { max: 128 });
    const seat = m.seats.get(accountId);
    if (!seat || seat.status !== "active") fail("SEAT_NOT_FOUND");
    seat.status = "revoked"; m.updatedAt = this.#iso();
    this.#audit(actor, "membership.seat_revoked",
      "প্রতিষ্ঠানের আসন প্রত্যাহার হয়েছে", "Institution seat revoked",
      { tenantId: m.tenantId, membershipId: m.id, seatAccountId: accountId });
    return { membership: this.#view(m, { seats: true }) };
  }

  // ---- Reads: one entitlement answer for course/book/tool callers ----
  getMembership(actor, membershipId) {
    this.#actor(actor);
    const m = this.#find(actor, membershipId);
    if (actor.role === "platform_admin")
      this.#audit(actor, "membership.read_by_platform_admin",
        "প্ল্যাটফর্ম অ্যাডমিন সদস্যপদ পড়েছেন", "Platform admin read a membership",
        { tenantId: m.tenantId, membershipId: m.id });
    return { membership: this.#view(m,
      { seats: actor.role === "institution_admin" && m.ownerAccountId === actor.accountId }) };
  }
  listTenantMemberships(actor) {
    this.#actor(actor);
    if (!["billing_manager", "institution_admin", "platform_admin"].includes(actor.role))
      fail("FORBIDDEN");
    const rows = [...this.memberships.values()]
      .filter((m) => actor.role === "platform_admin" || m.tenantId === actor.tenantId)
      .map((m) => this.#view(this.#refresh(m)));
    if (actor.role === "platform_admin")
      this.#audit(actor, "membership.list_by_platform_admin",
        "প্ল্যাটফর্ম অ্যাডমিন সদস্যপদের তালিকা পড়েছেন",
        "Platform admin listed memberships", { count: rows.length });
    return { memberships: rows };
  }
  #entitlementView(m, via) {
    const entitled = ENTITLED_STATUSES.includes(m.status);
    return { entitled, status: m.status, via,
      membershipId: m.id,
      sourcePlan: { planId: m.snapshot.planId, nameBn: m.snapshot.nameBn,
        nameEn: m.snapshot.nameEn, planRevision: m.snapshot.planRevision },
      entitlementKeys: entitled ? [...m.snapshot.entitlementKeys] : [],
      cycleEndAt: m.cycleEndMs ? this.#iso(m.cycleEndMs) : null,
      graceEndsAt: m.graceEndsMs ? this.#iso(m.graceEndsMs) : null,
      message: entitled
        ? { bn: "অধিকার চালু আছে", en: "Entitlement is active" }
        : { bn: "এখন কোনো অধিকার চালু নেই", en: "No entitlement is active now" } };
  }
  getMyEntitlements(actor) {
    this.#actor(actor);
    const candidates = [];
    for (const m of this.memberships.values()) {
      if (m.tenantId !== actor.tenantId) continue;
      this.#refresh(m);
      if (m.ownerAccountId === actor.accountId) candidates.push({ m, via: "owner" });
      else if (m.seats.get(actor.accountId)?.status === "active")
        candidates.push({ m, via: "seat" });
    }
    // An entitled membership wins over an ended one; owner wins ties.
    candidates.sort((a, b) =>
      (ENTITLED_STATUSES.includes(b.m.status) - ENTITLED_STATUSES.includes(a.m.status))
      || ((a.via === "owner" ? 0 : 1) - (b.via === "owner" ? 0 : 1)));
    const best = candidates[0] ?? null;
    if (!best) return { entitlement: { entitled: false, status: "none", via: null,
      membershipId: null, sourcePlan: null, entitlementKeys: [],
      cycleEndAt: null, graceEndsAt: null,
      message: { bn: "কোনো সদস্যপদ নেই", en: "No membership" } } };
    return { entitlement: this.#entitlementView(best.m, best.via) };
  }
  checkEntitlement(actor, entitlementKey) {
    const { entitlement } = this.getMyEntitlements(actor);
    return { ...entitlement, entitlementKey,
      allowed: entitlement.entitled && entitlement.entitlementKeys.includes(entitlementKey) };
  }
  listAudit(actor) {
    this.#actor(actor, { tenant: false });
    if (!["platform_admin", "billing_manager"].includes(actor.role)) fail("FORBIDDEN");
    const rows = actor.role === "platform_admin" ? this.auditLog
      : this.auditLog.filter((a) => a.tenantId === actor.tenantId);
    return { audit: clone(rows) };
  }
}

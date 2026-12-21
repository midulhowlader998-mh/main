// Billing plan service (steps 101-105): plan catalog, feature limits,
// role entitlements and tenant plan-change requests. Fail-closed rules:
//  - price and limits are server truth (plan_prices / plan_features);
//    client-sent amounts, limits, usage and tenant ids are never trusted;
//  - a plan is never deleted, only deactivated; draft/inactive plans
//    accept no new tenant, existing subscriptions keep their snapshot;
//  - a change request is only "pending_payment": entitlement moves solely
//    on a host-verified payment proof whose amount+currency match the
//    server snapshot exactly. No payment availability => honest 503,
//    no state change, no fake success. Money itself is never held here;
//  - downgrading below current usage is blocked; usage comes from the
//    host port, and unknown usage blocks a limit-reducing change.
import { randomUUID } from "node:crypto";
import { fail } from "./errors.js";

export const PLAN_STATUSES = Object.freeze(["draft", "published", "inactive"]);
export const ROLES = Object.freeze(["platform_admin", "tenant_owner", "member"]);
export const LIMIT_KEYS = Object.freeze(["seats", "storageBytes", "apiCallsPerMonth"]);
const LIMIT_CAPS = { seats: 1_000_000, storageBytes: 2 ** 50, apiCallsPerMonth: 10 ** 12 };
const CURRENCIES = new Set(["BDT", "USD", "EUR", "GBP", "INR", "JPY", "AUD", "CAD", "SGD", "AED"]);
const INTERVALS = new Set(["month", "year"]);
const MAX_AMOUNT_MINOR = 10 ** 12;

const normName = (s) => String(s).normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
const isInt = (v) => typeof v === "number" && Number.isSafeInteger(v);

function validatePlanInput(input, { partial = false } = {}) {
  const out = {};
  const bad = (field) => fail("PLAN_INPUT_INVALID",
    `প্ল্যানের তথ্য ঠিক নয়: ${field}`, `invalid plan input: ${field}`, { statusCode: 422 });
  if (!partial || "nameBn" in input) {
    if (typeof input.nameBn !== "string" || !input.nameBn.trim() || input.nameBn.trim().length > 120) bad("nameBn");
    out.nameBn = input.nameBn.trim();
  }
  if (!partial || "nameEn" in input) {
    if (typeof input.nameEn !== "string" || !input.nameEn.trim() || input.nameEn.trim().length > 120) bad("nameEn");
    out.nameEn = input.nameEn.trim();
  }
  if (!partial || "tenantTypes" in input) {
    if (!Array.isArray(input.tenantTypes) || input.tenantTypes.length === 0
        || input.tenantTypes.some((t) => typeof t !== "string" || !/^[a-z][a-z0-9_-]{0,39}$/.test(t)))
      bad("tenantTypes");
    out.tenantTypes = [...new Set(input.tenantTypes)];
  }
  if (!partial || "prices" in input) {
    if (!Array.isArray(input.prices) || input.prices.length === 0) bad("prices");
    const seen = new Set();
    out.prices = input.prices.map((p) => {
      if (!p || !CURRENCIES.has(p.currency) || !INTERVALS.has(p.interval)
          || !isInt(p.amountMinor) || p.amountMinor <= 0 || p.amountMinor > MAX_AMOUNT_MINOR)
        fail("PLAN_PRICE_INVALID", "দাম ধনাত্মক পূর্ণ অঙ্ক হতে হবে",
          "price must be a positive integer amount in minor units", { statusCode: 422 });
      const key = `${p.currency}:${p.interval}`;
      if (seen.has(key)) bad("prices.duplicate");
      seen.add(key);
      return { currency: p.currency, interval: p.interval, amountMinor: p.amountMinor };
    });
  }
  if (!partial || "limits" in input) {
    const limits = input.limits ?? {};
    if (typeof limits !== "object" || Array.isArray(limits)) bad("limits");
    out.limits = {};
    for (const key of LIMIT_KEYS) {
      const v = limits[key];
      if (v === null || v === undefined) { out.limits[key] = null; continue; } // null = unlimited
      if (!isInt(v) || v < 0 || v > LIMIT_CAPS[key]) bad(`limits.${key}`);
      out.limits[key] = v;
    }
    for (const key of Object.keys(limits)) if (!LIMIT_KEYS.includes(key)) bad(`limits.${key}`);
  }
  if (!partial || "entitlements" in input) {
    const list = input.entitlements ?? [];
    if (!Array.isArray(list) || list.length > 100) bad("entitlements");
    const seen = new Set();
    out.entitlements = list.map((e) => {
      if (!e || typeof e.key !== "string" || !/^[a-z][a-z0-9_.-]{0,63}$/.test(e.key)
          || !Array.isArray(e.roles) || e.roles.length === 0
          || e.roles.some((r) => !ROLES.includes(r)) || seen.has(e.key)) bad("entitlements");
      seen.add(e.key);
      return { key: e.key, roles: [...new Set(e.roles)] };
    });
  }
  return out;
}

const snapshotOf = (plan, price) => ({
  planId: plan.id, planRevision: plan.revision,
  nameBn: plan.nameBn, nameEn: plan.nameEn,
  price: { ...price }, limits: { ...plan.limits },
  entitlements: plan.entitlements.map((e) => ({ key: e.key, roles: [...e.roles] })),
});

export class BillingPlanService {
  constructor({ now = () => Date.now(), idGen = () => randomUUID(),
                paymentAvailable = false, usagePort = null,
                maxWritesPerMinute = 30 } = {}) {
    this.now = now; this.idGen = idGen;
    this.paymentAvailable = paymentAvailable; // host flips only with a real adapter
    this.usagePort = usagePort; // { getUsage(tenantId) -> {seats, storageBytes, apiCallsPerMonth} }
    this.maxWritesPerMinute = maxWritesPerMinute;
    this.plans = new Map();          // planId -> plan
    this.subscriptions = new Map();  // tenantId -> subscription (snapshot)
    this.changeRequests = new Map(); // requestId -> request
    this.idempotency = new Map();    // tenant:actor:key -> {fingerprint, requestId}
    this.confirmedRefs = new Map();  // provider:reference -> requestId
    this.writeLog = new Map();       // actorId -> [timestamps]
    this.auditLog = [];
  }
  #iso = () => new Date(this.now()).toISOString();
  #audit(actor, action, detail = {}) {
    this.auditLog.push({ actorId: actor?.accountId ?? "system", role: actor?.role ?? null,
      tenantId: actor?.tenantId ?? null, action, at: this.#iso(), ...detail });
  }
  #rateLimit(actor) {
    const t = this.now();
    const list = (this.writeLog.get(actor.accountId) ?? []).filter((x) => t - x < 60_000);
    if (list.length >= this.maxWritesPerMinute)
      fail("RATE_LIMITED", "অতিরিক্ত চেষ্টা — কিছুক্ষণ পরে আবার করুন",
        "too many attempts — retry later", { statusCode: 429 });
    list.push(t);
    this.writeLog.set(actor.accountId, list);
  }
  #requireActor(actor) {
    if (!actor?.accountId || !ROLES.includes(actor.role))
      fail("UNAUTHENTICATED", "সাইন ইন প্রয়োজন", "sign in required", { statusCode: 401 });
  }
  #requireAdmin(actor) {
    this.#requireActor(actor);
    if (actor.role !== "platform_admin")
      fail("FORBIDDEN", "শুধু প্ল্যাটফর্ম অ্যাডমিন প্ল্যান সাজাতে পারে",
        "only a platform admin manages plans", { statusCode: 403 });
  }
  #assertNameFree(nameBn, nameEn, exceptId = null) {
    const bn = normName(nameBn), en = normName(nameEn);
    for (const p of this.plans.values()) {
      if (p.id === exceptId) continue;
      if (normName(p.nameBn) === bn || normName(p.nameEn) === en
          || normName(p.nameBn) === en || normName(p.nameEn) === bn)
        fail("PLAN_NAME_TAKEN", "একই নামে প্ল্যান ইতিমধ্যে আছে",
          "a plan with this name already exists", { statusCode: 409 });
    }
  }
  #planView(plan) {
    return { id: plan.id, nameBn: plan.nameBn, nameEn: plan.nameEn,
      status: plan.status, tenantTypes: [...plan.tenantTypes],
      prices: plan.prices.map((p) => ({ ...p })), limits: { ...plan.limits },
      entitlements: plan.entitlements.map((e) => ({ key: e.key, roles: [...e.roles] })),
      revision: plan.revision, version: plan.version,
      createdAt: plan.createdAt, updatedAt: plan.updatedAt };
  }

  createPlan(actor, input = {}) {
    this.#requireAdmin(actor);
    this.#rateLimit(actor);
    const data = validatePlanInput(input);
    this.#assertNameFree(data.nameBn, data.nameEn);
    const plan = { id: this.idGen(), ...data, status: "draft",
      revision: 1, version: 1, createdAt: this.#iso(), updatedAt: this.#iso() };
    this.plans.set(plan.id, plan);
    this.#audit(actor, "plan.created", { planId: plan.id, limits: { ...plan.limits },
      prices: plan.prices.map((p) => ({ ...p })) });
    return { plan: this.#planView(plan) };
  }

  updatePlan(actor, planId, input = {}) {
    this.#requireAdmin(actor);
    this.#rateLimit(actor);
    const plan = this.plans.get(planId);
    if (!plan) fail("PLAN_NOT_FOUND", "প্ল্যান পাওয়া যায়নি", "plan not found", { statusCode: 404 });
    if (!isInt(input.expectedVersion))
      fail("PLAN_VERSION_REQUIRED", "expectedVersion আবশ্যিক",
        "expectedVersion is required", { statusCode: 422 });
    if (input.expectedVersion !== plan.version)
      fail("PLAN_VERSION_CONFLICT", "প্ল্যানটি অন্য কেউ বদলেছে — আবার পড়ে চেষ্টা করুন",
        "plan was changed by someone else — reload and retry", { statusCode: 409 });
    const data = validatePlanInput(input, { partial: true });
    let status = plan.status;
    if ("status" in input) {
      const allowed = { draft: ["draft", "published", "inactive"],
        published: ["published", "inactive"], inactive: ["inactive", "published"] };
      if (!PLAN_STATUSES.includes(input.status) || !allowed[plan.status].includes(input.status))
        fail("PLAN_STATUS_INVALID", "এই অবস্থা-বদল চলবে না",
          `cannot move plan from ${plan.status} to ${input.status}`, { statusCode: 409 });
      status = input.status;
    }
    this.#assertNameFree(data.nameBn ?? plan.nameBn, data.nameEn ?? plan.nameEn, plan.id);
    const before = { limits: { ...plan.limits }, prices: plan.prices.map((p) => ({ ...p })),
      status: plan.status };
    Object.assign(plan, data, { status });
    plan.version += 1;
    if (data.prices || data.limits || data.entitlements) plan.revision += 1;
    plan.updatedAt = this.#iso();
    this.#audit(actor, status !== before.status ? `plan.${status}` : "plan.updated",
      { planId: plan.id, before, after: { limits: { ...plan.limits },
        prices: plan.prices.map((p) => ({ ...p })), status: plan.status } });
    return { plan: this.#planView(plan) };
  }

  /** Published plans applicable to the actor's tenant type (admin sees all). */
  listPlans(actor) {
    this.#requireActor(actor);
    const all = [...this.plans.values()];
    const visible = actor.role === "platform_admin" ? all
      : all.filter((p) => p.status === "published"
          && (!actor.tenantType || p.tenantTypes.includes(actor.tenantType)));
    return { plans: visible.map((p) => this.#planView(p)) };
  }

  getSubscription(actor) {
    this.#requireActor(actor);
    if (!actor.tenantId)
      fail("FORBIDDEN", "ভাড়াটে পরিচয় নেই", "no tenant context", { statusCode: 403 });
    const sub = this.subscriptions.get(actor.tenantId) ?? null;
    const pending = [...this.changeRequests.values()]
      .find((r) => r.tenantId === actor.tenantId && r.status === "pending_payment") ?? null;
    return { subscription: sub ? { tenantId: sub.tenantId, status: sub.status,
        ...structuredClone(sub.snapshot), since: sub.since } : null,
      pendingChange: pending ? { requestId: pending.id, status: pending.status,
        ...structuredClone(pending.snapshot), requestedAt: pending.requestedAt } : null };
  }

  /**
   * Tenant owner asks to move to a published plan. Client-sent amount /
   * limits / usage / tenantId are ignored by construction (not read).
   */
  requestChange(actor, input = {}) {
    this.#requireActor(actor);
    if (actor.role !== "tenant_owner" || !actor.tenantId)
      fail("FORBIDDEN", "শুধু ভাড়াটে মালিক প্ল্যান বদলাতে পারে",
        "only the tenant owner can change the plan", { statusCode: 403 });
    this.#rateLimit(actor);
    const { planId, currency, interval, idempotencyKey } = input;
    if (typeof idempotencyKey !== "string" || idempotencyKey.length < 8 || idempotencyKey.length > 128)
      fail("IDEMPOTENCY_KEY_REQUIRED", "idempotency চাবি আবশ্যিক",
        "an idempotency key is required", { statusCode: 422 });
    const fingerprint = JSON.stringify({ planId, currency, interval });
    const scope = `${actor.tenantId}:${actor.accountId}:${idempotencyKey}`;
    const prior = this.idempotency.get(scope);
    if (prior) {
      if (prior.fingerprint !== fingerprint)
        fail("IDEMPOTENCY_CONFLICT", "একই চাবিতে ভিন্ন অনুরোধ",
          "idempotency key reused with a different request", { statusCode: 409 });
      const req = this.changeRequests.get(prior.requestId);
      return { changeRequest: this.#requestView(req), deduplicated: true };
    }
    if (!this.paymentAvailable)
      fail("PAYMENT_UNAVAILABLE", "পেমেন্ট এখন উপলব্ধ নয় — প্ল্যান বদল সম্পন্ন হয়নি",
        "payment is not available — plan change not completed", { statusCode: 503 });
    const plan = this.plans.get(planId);
    if (!plan || plan.status === "draft")
      fail("PLAN_NOT_FOUND", "প্ল্যান পাওয়া যায়নি", "plan not found", { statusCode: 404 });
    if (plan.status !== "published")
      fail("PLAN_INACTIVE", "নিষ্ক্রিয় প্ল্যানে যোগ দেওয়া যায় না",
        "cannot join an inactive plan", { statusCode: 409 });
    if (!actor.tenantType || !plan.tenantTypes.includes(actor.tenantType))
      fail("PLAN_NOT_APPLICABLE", "এই প্ল্যান আপনার প্রতিষ্ঠান-ধরনের জন্য নয়",
        "this plan does not apply to your tenant type", { statusCode: 422 });
    const price = plan.prices.find((p) => p.currency === currency && p.interval === interval);
    if (!price)
      fail("PLAN_PRICE_NOT_OFFERED", "এই মুদ্রা/মেয়াদে দাম নেই",
        "no price offered for that currency/interval", { statusCode: 422 });
    const current = this.subscriptions.get(actor.tenantId) ?? null;
    if (current && current.snapshot.planId === plan.id
        && current.snapshot.price.currency === currency
        && current.snapshot.price.interval === interval)
      fail("PLAN_UNCHANGED", "ইতিমধ্যে এই প্ল্যানেই আছেন",
        "already on this plan and price", { statusCode: 409 });
    // Downgrade guard: usage is host truth, never the request body.
    const reduces = LIMIT_KEYS.some((k) => plan.limits[k] !== null
      && (current === null || current.snapshot.limits[k] === null
          || plan.limits[k] < current.snapshot.limits[k]));
    if (current && reduces) {
      const usage = this.usagePort?.getUsage?.(actor.tenantId) ?? null;
      if (!usage || LIMIT_KEYS.some((k) => !isInt(usage[k]) || usage[k] < 0))
        fail("USAGE_UNVERIFIED", "বর্তমান ব্যবহার যাচাই করা যায়নি — সীমা কমানো আটকানো",
          "current usage unverified — limit-reducing change blocked", { statusCode: 503 });
      const exceeded = LIMIT_KEYS.filter((k) => plan.limits[k] !== null && usage[k] > plan.limits[k]);
      if (exceeded.length)
        fail("USAGE_EXCEEDS_PLAN", "বর্তমান ব্যবহার নতুন সীমার বেশি",
          "current usage exceeds the new plan limits",
          { statusCode: 422, details: { exceeded } });
    }
    for (const r of this.changeRequests.values())
      if (r.tenantId === actor.tenantId && r.status === "pending_payment")
        r.status = "superseded";
    const req = { id: this.idGen(), tenantId: actor.tenantId, requestedBy: actor.accountId,
      status: "pending_payment", snapshot: snapshotOf(plan, price),
      previous: current ? structuredClone(current.snapshot) : null,
      requestedAt: this.#iso() };
    this.changeRequests.set(req.id, req);
    this.idempotency.set(scope, { fingerprint, requestId: req.id });
    this.#audit(actor, "subscription.change_requested", { requestId: req.id,
      before: req.previous ? { limits: req.previous.limits, price: req.previous.price } : null,
      after: { limits: { ...plan.limits }, price: { ...price } } });
    return { changeRequest: this.#requestView(req), deduplicated: false };
  }
  #requestView(req) {
    return { requestId: req.id, tenantId: req.tenantId, status: req.status,
      ...structuredClone(req.snapshot), requestedAt: req.requestedAt };
  }

  /**
   * Host-only completion: a licensed provider's verified proof. Amount and
   * currency must match the server snapshot exactly; replay of the same
   * provider reference never double-applies.
   */
  confirmPaidChange({ requestId, proof } = {}) {
    const req = this.changeRequests.get(requestId);
    if (!req) fail("CHANGE_NOT_FOUND", "বদল-অনুরোধ পাওয়া যায়নি",
      "change request not found", { statusCode: 404 });
    if (!proof || proof.signatureVerified !== true || !proof.provider || !proof.reference)
      fail("PAYMENT_PROOF_INVALID", "যাচাই করা পেমেন্ট-প্রমাণ ছাড়া প্ল্যান বদলায় না",
        "plan does not change without a verified payment proof", { statusCode: 422 });
    const refKey = `${proof.provider}:${proof.reference}`;
    if (this.confirmedRefs.has(refKey)) {
      if (this.confirmedRefs.get(refKey) !== req.id)
        fail("PAYMENT_REFERENCE_REUSED", "এই পেমেন্ট-তথ্য আগেই ব্যবহৃত",
          "payment reference already used for another change", { statusCode: 409 });
      return { subscription: this.#subView(req.tenantId), deduplicated: true };
    }
    if (req.status !== "pending_payment")
      fail("CHANGE_NOT_PENDING", "অনুরোধটি আর অপেক্ষমাণ নয়",
        "change request is no longer pending", { statusCode: 409 });
    const { price } = req.snapshot;
    if (proof.amountMinor !== price.amountMinor || proof.currency !== price.currency)
      fail("PAYMENT_AMOUNT_MISMATCH", "পেমেন্টের অঙ্ক প্ল্যানের দামের সঙ্গে মেলে না",
        "payment amount does not match the plan price", { statusCode: 422 });
    req.status = "completed";
    this.confirmedRefs.set(refKey, req.id);
    this.subscriptions.set(req.tenantId, { tenantId: req.tenantId, status: "active",
      snapshot: structuredClone(req.snapshot), since: this.#iso() });
    this.#audit({ accountId: "system", role: null, tenantId: req.tenantId },
      "subscription.change_completed", { requestId: req.id,
        before: req.previous ? { limits: req.previous.limits, price: req.previous.price } : null,
        after: { limits: { ...req.snapshot.limits }, price: { ...price } } });
    return { subscription: this.#subView(req.tenantId), deduplicated: false };
  }
  #subView(tenantId) {
    const sub = this.subscriptions.get(tenantId);
    return { tenantId, status: sub.status, ...structuredClone(sub.snapshot), since: sub.since };
  }

  /** Entitlement check for neighbour modules: role + limit, server-side. */
  checkEntitlement({ tenantId, role, featureKey = null, limitKey = null, usage = null } = {}) {
    const sub = this.subscriptions.get(tenantId) ?? null;
    if (!sub) return { allowed: false, reason: "no_subscription" };
    if (featureKey) {
      const ent = sub.snapshot.entitlements.find((e) => e.key === featureKey);
      if (!ent || !ent.roles.includes(role))
        return { allowed: false, reason: "role_not_entitled" };
    }
    if (limitKey) {
      if (!LIMIT_KEYS.includes(limitKey)) return { allowed: false, reason: "unknown_limit" };
      const limit = sub.snapshot.limits[limitKey];
      if (limit !== null && (!isInt(usage) || usage >= limit))
        return { allowed: false, reason: "limit_reached", limit };
      return { allowed: true, limit };
    }
    return { allowed: true };
  }
}

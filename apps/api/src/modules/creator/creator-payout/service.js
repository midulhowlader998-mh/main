// Creator payout service (steps 421-425): a creator withdraws
// ledger-eligible earnings to a verified payout method through a
// licensed provider only. Distinct from the creator core beside it
// (profile-scoped earnings/payout records, read-only) and from
// payments/payouts: this submodule is the spec's me-scoped flow
// (POST /api/me/payout-methods, POST /api/me/payouts,
// POST /api/payouts/:id/approve) with KYC, ledger-hold and
// licensed-provider ports, four-eyes approval/dispatch, masked
// methods and bn/en audit. In-memory reference store; migrations/
// mirrors it in PostgreSQL (not yet run live). Actor, tenant, role
// and child/age claims come from the host session argument only.
//
// Honesty rules enforced in code:
// - Money moves only through the licensed provider port. Unbound,
//   unlicensed or unidentified provider = honest 503
//   PROVIDER_UNBOUND, status stays approved, never sent/paid.
//   "completed" exists only with a provider reference returned by
//   that port; a client-sent status/paid flag is rejected.
// - KYC/identity is a port gate at method registration, request,
//   approval and dispatch. Unbound identity port = 503, unverified
//   identity = 422. Nobody self-certifies.
// - Eligible balance and the hold come from the ledger port.
//   Escrow is reported separately and is never eligible. Unbound
//   ledger = balance unknown (null), request blocked, never an
//   invented number. The amount is held at request time so the same
//   money cannot fund two requests; failure/return releases it.
// - Raw account/wallet numbers are rejected; only the provider's
//   opaque destination token is stored, and only a masked last-4
//   ever leaves in a view, screen, audit or error.
// - Four eyes: approver is never the creator, dispatcher is never
//   the creator and never the approver. Method verification is an
//   ops act confirmed by the provider port, never the owner alone.
import { randomUUID, createHash } from "node:crypto";
import { fail } from "./errors.js";

export const PAYOUT_STATUSES = Object.freeze([
  "requested", "verifying", "approved", "dispatching", "sent",
  "completed", "partially_completed", "failed", "returned",
  "rejected", "cancelled",
]);
export const METHOD_KINDS = Object.freeze(
  ["bank", "mobile_wallet", "card"]);
export const METHOD_STATUSES = Object.freeze(
  ["pending_verification", "verified", "rejected", "disabled"]);
const ACTIVE_HOLD = new Set(
  ["requested", "verifying", "approved", "dispatching", "sent"]);
const OPS_ROLES = new Set(["ops", "institution_admin", "owner"]);
const RAW_FIELDS = [
  "accountNumber", "bankAccount", "accountNo", "cardNumber", "pan",
  "bkash", "bkashNumber", "nagad", "nagadNumber", "walletNumber",
  "mobileNumber", "phone", "phoneNumber", "routingNumber", "iban",
  "swift", "pin", "otp", "password",
];
const FAKE_FIELDS = [
  "status", "paid", "isPaid", "paidAt", "providerRef", "providerReference",
  "balance", "eligibleMinor", "availableMinor", "feeMinor", "netMinor",
  "kycVerified", "identityVerified", "verified", "approvedBy",
  "dispatchedBy", "holdRef", "ledgerRef", "completedMinor",
];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const HTML_RE = /<[^>]*>/;
const RATE_LIMIT = 120;
const RATE_WINDOW_MS = 60_000;
export const MAX_METHODS = 5;

export const STATUS_LABELS = Object.freeze({
  requested: { bn: "আবেদন জমা হয়েছে", en: "Requested" },
  verifying: { bn: "যাচাই চলছে", en: "Verifying" },
  approved: { bn: "অনুমোদিত, পাঠানো হয়নি", en: "Approved, not sent yet" },
  dispatching: { bn: "পাঠানোর চেষ্টা চলছে, ফল নিশ্চিত নয়", en: "Dispatch in progress, outcome unconfirmed" },
  sent: { bn: "প্রদানকারীর কাছে পাঠানো হয়েছে, সম্পন্ন নয়", en: "Sent to provider, not completed" },
  completed: { bn: "সম্পন্ন", en: "Completed" },
  partially_completed: { bn: "আংশিক সম্পন্ন, বাকি অংশ ফিরেছে", en: "Partially completed, remainder returned" },
  failed: { bn: "ব্যর্থ, অঙ্ক খাতায় ফিরেছে", en: "Failed, amount returned to the ledger" },
  returned: { bn: "ফিরে এসেছে, অঙ্ক খাতায় ফিরেছে", en: "Returned, amount back in the ledger" },
  rejected: { bn: "প্রত্যাখ্যাত, অঙ্ক খাতায় ফিরেছে", en: "Rejected, amount returned to the ledger" },
  cancelled: { bn: "বাতিল, অঙ্ক খাতায় ফিরেছে", en: "Cancelled, amount returned to the ledger" },
  pending_verification: { bn: "মাধ্যম যাচাই বাকি", en: "Method verification pending" },
  verified: { bn: "মাধ্যম যাচাই করা", en: "Method verified" },
  disabled: { bn: "মাধ্যম বন্ধ", en: "Method disabled" },
});
const NEXT_ACTION = {
  requested: { bn: "পরিচালনার যাচাইয়ের অপেক্ষা করুন।", en: "Wait for operations review." },
  verifying: { bn: "যাচাই শেষ হলে অনুমোদনের সিদ্ধান্ত আসবে।", en: "An approval decision follows verification." },
  approved: { bn: "আলাদা পরিচালনাকারী লাইসেন্সপ্রাপ্ত প্রদানকারী দিয়ে পাঠাবেন।", en: "A different operator will dispatch via the licensed provider." },
  dispatching: { bn: "ফল নিশ্চিত না হওয়া পর্যন্ত সম্পন্ন ধরা হবে না।", en: "Not completed until the outcome is confirmed." },
  sent: { bn: "প্রদানকারীর চূড়ান্ত জবাবের অপেক্ষা করুন।", en: "Wait for the provider's final response." },
  completed: { bn: "আর কিছু করার নেই।", en: "Nothing further to do." },
  partially_completed: { bn: "বাকি অংশ আবার আবেদন করা যাবে।", en: "The remainder can be requested again." },
  failed: { bn: "কারণ দেখে মাধ্যম ঠিক করে আবার আবেদন করুন।", en: "Fix the method using the reason, then request again." },
  returned: { bn: "মাধ্যম যাচাই করে আবার আবেদন করুন।", en: "Verify the method, then request again." },
  rejected: { bn: "কারণ দেখুন; প্রয়োজনে নতুন আবেদন করুন।", en: "Read the reason; request again if needed." },
  cancelled: { bn: "প্রয়োজনে নতুন আবেদন করুন।", en: "Request again if needed." },
};
const AUDIT_LABELS = {
  "creator_payout.method_add": { bn: "পেআউট মাধ্যম যোগ", en: "Payout method added" },
  "creator_payout.method_verify": { bn: "পেআউট মাধ্যম যাচাই", en: "Payout method verified" },
  "creator_payout.method_reject": { bn: "পেআউট মাধ্যম প্রত্যাখ্যান", en: "Payout method rejected" },
  "creator_payout.method_disable": { bn: "পেআউট মাধ্যম বন্ধ", en: "Payout method disabled" },
  "creator_payout.request": { bn: "পেআউট আবেদন ও খাতায় হোল্ড", en: "Payout requested and held in ledger" },
  "creator_payout.review": { bn: "পেআউট যাচাই শুরু", en: "Payout review started" },
  "creator_payout.approve": { bn: "পেআউট অনুমোদন", en: "Payout approved" },
  "creator_payout.reject": { bn: "পেআউট প্রত্যাখ্যান", en: "Payout rejected" },
  "creator_payout.cancel": { bn: "পেআউট বাতিল", en: "Payout cancelled" },
  "creator_payout.dispatch_start": { bn: "প্রদানকারীতে পাঠানোর চেষ্টা", en: "Provider dispatch attempted" },
  "creator_payout.provider_result": { bn: "প্রদানকারীর ফল নথিভুক্ত", en: "Provider outcome recorded" },
  "creator_payout.reconcile": { bn: "প্রদানকারীর ফল মিলিয়ে দেখা", en: "Provider outcome reconciled" },
};

const fingerprint = (obj) =>
  createHash("sha256").update(JSON.stringify(obj)).digest("hex");

function rejectForbidden(input) {
  if (!input || typeof input !== "object") return;
  for (const f of RAW_FIELDS)
    if (input[f] !== undefined) fail("RAW_DESTINATION_FORBIDDEN");
  for (const f of FAKE_FIELDS)
    if (input[f] !== undefined) fail("FAKE_FIELD_FORBIDDEN");
}
function reqId(v) {
  if (typeof v !== "string" || !ID_RE.test(v)) fail("VALIDATION");
  return v;
}
// Opaque provider token: URLs, whitespace and long digit strings
// (a raw account number in disguise) are rejected.
function reqDestinationRef(v) {
  if (typeof v !== "string") fail("VALIDATION");
  const t = v.trim();
  if (!t || t.length > 200 || /^[a-z][a-z0-9+.-]*:/i.test(t) ||
      t.startsWith("//") || /\s/.test(t) || /^\d{8,}$/.test(t))
    fail("RAW_DESTINATION_FORBIDDEN");
  return t;
}
function optText(v, max) {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") fail("VALIDATION");
  const t = v.trim().replace(/\s+/g, " ");
  if (!t || t.length > max || HTML_RE.test(t)) fail("VALIDATION");
  return t;
}
function reqReason(v) {
  const t = optText(v, 500);
  if (!t) fail("REASON_REQUIRED");
  return t;
}
function reqMinor(v) {
  if (!Number.isSafeInteger(v) || v <= 0) fail("VALIDATION");
  return v;
}

export class CreatorPayoutService {
  // Ports (host-wired; unbound = honest blocked, never faked):
  // identity.check({tenantId,userId}) ->
  //   { verified:true, level, reference }
  // ledger.eligibleBalance({tenantId,userId,currency}) ->
  //   { eligibleMinor, escrowMinor, currency } where eligibleMinor is
  //   settled non-escrow earnings before this module's payout holds
  // ledger.placeHold / verifyHold / releaseHold / settleHold with
  //   idempotencyKey -> { holdRef } / { valid:true, heldMinor }
  // provider { licensed:true, providerId,
  //   verifyDestination({tenantId,userId,kind,destinationRef}) ->
  //     { verified:true, reference, nameMatch:true },
  //   dispatchPayout({...,netMinor,currency,idempotencyKey}) ->
  //     { status, providerRef, completedMinor?, failureCode? },
  //   getPayoutStatus({providerRef,idempotencyKey}) -> same shape }
  constructor({ identity = null, ledger = null, provider = null,
    auditSink = null, notifier = null, now = () => Date.now(),
    policy = {} } = {}) {
    this.policy = {
      version: policy.version ?? "payout-policy-1",
      minMinor: policy.minMinor ?? 10_000,
      feeBps: policy.feeBps ?? 100,
      feeFixedMinor: policy.feeFixedMinor ?? 0,
      currencies: policy.currencies ?? ["BDT"],
    };
    if (typeof this.policy.version !== "string" || !this.policy.version ||
        !Number.isSafeInteger(this.policy.minMinor) ||
        this.policy.minMinor <= 0 ||
        !Number.isSafeInteger(this.policy.feeBps) ||
        this.policy.feeBps < 0 || this.policy.feeBps > 10_000 ||
        !Number.isSafeInteger(this.policy.feeFixedMinor) ||
        this.policy.feeFixedMinor < 0 ||
        !Array.isArray(this.policy.currencies) ||
        !this.policy.currencies.length ||
        !this.policy.currencies.every((c) => /^[A-Z]{3}$/.test(c)))
      fail("VALIDATION");
    this.identity = identity;
    this.ledger = ledger;
    this.provider = provider;
    this.auditSink = auditSink;
    this.notifier = notifier;
    this.now = now;
    this.state = {
      methods: [], payouts: [], events: [], ledgerEntries: [],
      alerts: [], audit: [], idempotency: [],
    };
    this.rate = new Map();
  }

  // ---- actor / guards -------------------------------------------------
  actor(actor) {
    if (!actor || typeof actor !== "object") fail("UNAUTHENTICATED");
    const role = typeof actor.role === "string" && actor.role
      ? actor.role : "guest";
    const a = {
      tenantId: reqId(actor.tenantId),
      userId: actor.userId == null ? null : reqId(actor.userId),
      role,
      isOps: actor.isOps === true || OPS_ROLES.has(role),
      isChild: actor.isChild === true,
      ageYears: Number.isSafeInteger(actor.ageYears) &&
        actor.ageYears >= 0 && actor.ageYears <= 120
        ? actor.ageYears : null,
    };
    if (!a.userId) fail("UNAUTHENTICATED");
    return a;
  }
  checkRate(a) {
    const key = `${a.tenantId}:${a.userId}`;
    const t = this.now();
    const hits = (this.rate.get(key) ?? [])
      .filter((x) => t - x < RATE_WINDOW_MS);
    if (hits.length >= RATE_LIMIT) fail("RATE_LIMITED");
    hits.push(t);
    this.rate.set(key, hits);
  }
  assertAdult(a) {
    if (a.isChild || (a.ageYears !== null && a.ageYears < 18))
      fail("CHILD_NOT_ALLOWED");
  }
  assertOps(a) { if (!a.isOps) fail("FORBIDDEN"); }
  snapshot() { return structuredClone(this.state); }
  mutate(a, action, entityId, fn) {
    const before = this.snapshot();
    try {
      const result = fn();
      const entry = {
        id: randomUUID(), tenantId: a.tenantId, actorId: a.userId,
        action, entityId, at: this.now(),
      };
      this.state.audit.push(entry);
      if (this.auditSink) {
        try { this.auditSink(structuredClone(entry)); }
        catch { fail("AUDIT_UNAVAILABLE"); }
      }
      return result;
    } catch (e) {
      this.state = before;
      throw e;
    }
  }
  idempotent(a, key, input, fn, { required = false } = {}) {
    if (key === undefined || key === null) {
      if (required) fail("IDEMPOTENCY_REQUIRED");
      return fn();
    }
    if (typeof key !== "string" || !key || key.length > 200)
      fail("VALIDATION");
    const fp = fingerprint(input);
    const prior = this.state.idempotency.find((r) =>
      r.tenantId === a.tenantId && r.actorId === a.userId && r.key === key);
    if (prior) {
      if (prior.fingerprint !== fp) fail("IDEMPOTENCY_CONFLICT");
      return { ...structuredClone(prior.result), duplicate: true };
    }
    const result = fn();
    this.state.idempotency.push({
      tenantId: a.tenantId, actorId: a.userId, key,
      fingerprint: fp, result: structuredClone(result),
    });
    return result;
  }
  // Async variant: the record is written only after success, so a
  // blocked attempt (unbound port) can be retried with the same key.
  async idempotentAsync(a, key, input, fn, { required = false } = {}) {
    if (key === undefined || key === null) {
      if (required) fail("IDEMPOTENCY_REQUIRED");
      return fn();
    }
    if (typeof key !== "string" || !key || key.length > 200)
      fail("VALIDATION");
    const fp = fingerprint(input);
    const prior = this.state.idempotency.find((r) =>
      r.tenantId === a.tenantId && r.actorId === a.userId && r.key === key);
    if (prior) {
      if (prior.fingerprint !== fp) fail("IDEMPOTENCY_CONFLICT");
      return { ...structuredClone(prior.result), duplicate: true };
    }
    const result = await fn();
    this.state.idempotency.push({
      tenantId: a.tenantId, actorId: a.userId, key,
      fingerprint: fp, result: structuredClone(result),
    });
    return result;
  }

  // ---- ports ------------------------------------------------------------
  providerBound() {
    return Boolean(this.provider && this.provider.licensed === true &&
      typeof this.provider.providerId === "string" &&
      this.provider.providerId.trim());
  }
  async requireKyc(tenantId, userId) {
    if (!this.identity?.check) fail("KYC_UNAVAILABLE");
    let verdict;
    try {
      verdict = await this.identity.check({ tenantId, userId });
    } catch { fail("KYC_UNAVAILABLE"); }
    if (!verdict || verdict.verified !== true ||
        typeof verdict.reference !== "string" || !verdict.reference.trim())
      fail("KYC_NOT_VERIFIED");
    return {
      level: typeof verdict.level === "string"
        ? verdict.level.slice(0, 60) : "identity",
      reference: verdict.reference.slice(0, 200),
    };
  }
  async ledgerBalance(tenantId, userId, currency) {
    if (!this.ledger?.eligibleBalance) return null;
    let row;
    try {
      row = await this.ledger.eligibleBalance(
        { tenantId, userId, currency });
    } catch { fail("LEDGER_UNAVAILABLE"); }
    if (!row || !Number.isSafeInteger(row.eligibleMinor) ||
        row.eligibleMinor < 0 ||
        !Number.isSafeInteger(row.escrowMinor ?? 0) ||
        (row.escrowMinor ?? 0) < 0 ||
        (row.currency !== undefined && row.currency !== currency))
      fail("LEDGER_UNAVAILABLE");
    return { eligibleMinor: row.eligibleMinor,
      escrowMinor: row.escrowMinor ?? 0, currency };
  }
  activeHoldMinor(tenantId, userId, currency) {
    return this.state.payouts
      .filter((p) => p.tenantId === tenantId && p.creatorId === userId &&
        p.currency === currency && ACTIVE_HOLD.has(p.status))
      .reduce((sum, p) => sum + p.amountMinor, 0);
  }
  async requireHoldValid(p) {
    if (!this.ledger?.verifyHold) fail("LEDGER_UNAVAILABLE");
    let verdict;
    try {
      verdict = await this.ledger.verifyHold({
        tenantId: p.tenantId, userId: p.creatorId, payoutId: p.id,
        holdRef: p.holdRef, amountMinor: p.amountMinor,
        currency: p.currency,
      });
    } catch { fail("LEDGER_UNAVAILABLE"); }
    if (!verdict || verdict.valid !== true ||
        verdict.heldMinor !== p.amountMinor)
      fail("LEDGER_UNAVAILABLE");
  }
  feeFor(amountMinor) {
    const fee = Math.ceil(amountMinor * this.policy.feeBps / 10_000) +
      this.policy.feeFixedMinor;
    return fee;
  }

  // ---- lookups (always tenant-scoped) ---------------------------------
  methodById(tenantId, id) {
    return this.state.methods.find((m) =>
      m.tenantId === tenantId && m.id === id) ?? null;
  }
  payoutById(tenantId, id) {
    return this.state.payouts.find((p) =>
      p.tenantId === tenantId && p.id === id) ?? null;
  }
  alert(tenantId, userId, kind) {
    const row = { id: randomUUID(), tenantId, userId, kind,
      delivery: "recorded", at: this.now() };
    this.state.alerts.push(row);
    if (this.notifier?.notify) {
      // Best-effort host notification; the recorded alert is the
      // proof, a failed send never claims delivery.
      try {
        const sent = this.notifier.notify(
          { tenantId, userId, kind });
        if (sent && typeof sent.catch === "function")
          sent.catch(() => {});
        row.delivery = "handed_to_notifier";
      } catch { /* stays "recorded" */ }
    }
    return row;
  }
  event(p, type, reasonCode = null) {
    this.state.events.push({
      id: randomUUID(), tenantId: p.tenantId, payoutId: p.id,
      type, status: p.status, reasonCode, at: this.now(),
    });
  }
  ledgerEntry(p, kind, amountMinor, reference = null) {
    this.state.ledgerEntries.push({
      id: randomUUID(), tenantId: p.tenantId, payoutId: p.id,
      creatorId: p.creatorId, kind, amountMinor,
      currency: p.currency, reference, at: this.now(),
    });
  }

  // ---- views (explicit whitelists; destination token never leaves) ----
  methodView(m) {
    return {
      id: m.id, kind: m.kind, status: m.status,
      statusLabel: STATUS_LABELS[m.status],
      masked: `••••${m.last4}`, last4: m.last4,
      labelBn: m.labelBn, labelEn: m.labelEn,
      providerBound: this.providerBound(),
      version: m.version,
    };
  }
  payoutView(p, { ops = false } = {}) {
    const method = this.methodById(p.tenantId, p.methodId);
    const view = {
      id: p.id, status: p.status,
      statusLabel: STATUS_LABELS[p.status],
      nextAction: NEXT_ACTION[p.status],
      amountMinor: p.amountMinor, feeMinor: p.feeMinor,
      netMinor: p.netMinor, currency: p.currency,
      policyVersion: p.policyVersion,
      method: method ? {
        id: method.id, kind: method.kind, masked: `••••${method.last4}`,
        status: method.status,
      } : null,
      kycVerified: Boolean(p.kycReference),
      providerBound: this.providerBound(),
      providerState: this.providerBound() ? "bound" : "unbound_blocked",
      completedMinor: p.completedMinor,
      remainingMinor: p.remainingMinor,
      failureCode: p.failureCode,
      decisionReason: p.decisionReason,
      events: this.state.events
        .filter((e) => e.payoutId === p.id)
        .map((e) => ({ type: e.type, status: e.status,
          statusLabel: STATUS_LABELS[e.status],
          reasonCode: e.reasonCode })),
      ledgerEntries: this.state.ledgerEntries
        .filter((e) => e.payoutId === p.id)
        .map((e) => ({ kind: e.kind, amountMinor: e.amountMinor,
          currency: e.currency })),
      version: p.version,
    };
    if (ops) {
      view.creatorId = p.creatorId;
      view.approvedBy = p.approvedBy;
      view.dispatchedBy = p.dispatchedBy;
      view.riskFlags = [
        ...(method && method.status !== "verified"
          ? ["method_not_verified"] : []),
        ...(!this.providerBound() ? ["provider_unbound"] : []),
        ...(p.status === "dispatching" ? ["outcome_unconfirmed"] : []),
      ];
    }
    return view;
  }

  // ---- payout methods ---------------------------------------------------
  async addMethod(actor, input = {}) {
    const a = this.actor(actor);
    this.checkRate(a);
    this.assertAdult(a);
    rejectForbidden(input);
    if (!METHOD_KINDS.includes(input.kind)) fail("VALIDATION");
    const destinationRef = reqDestinationRef(input.destinationRef);
    if (typeof input.last4 !== "string" || !/^\d{4}$/.test(input.last4))
      fail("VALIDATION");
    const labelBn = optText(input.labelBn, 80);
    const labelEn = optText(input.labelEn, 80);
    return this.idempotentAsync(a, input.idempotencyKey, input,
      async () => {
        await this.requireKyc(a.tenantId, a.userId);
        return this.mutate(a, "creator_payout.method_add", a.userId,
          () => {
            const mine = this.state.methods.filter((m) =>
              m.tenantId === a.tenantId && m.ownerId === a.userId &&
              m.status !== "disabled" && m.status !== "rejected");
            if (mine.length >= MAX_METHODS) fail("LIMIT_EXCEEDED");
            // Same destination token anywhere in the tenant is
            // refused without naming its holder (fraud + privacy).
            const dupe = this.state.methods.some((m) =>
              m.tenantId === a.tenantId &&
              m.destinationRef === destinationRef &&
              m.status !== "disabled" && m.status !== "rejected");
            if (dupe) fail("DUPLICATE_METHOD");
            const m = {
              id: randomUUID(), tenantId: a.tenantId, ownerId: a.userId,
              kind: input.kind, destinationRef, last4: input.last4,
              labelBn, labelEn, status: "pending_verification",
              verifiedBy: null, providerReference: null, version: 1,
            };
            this.state.methods.push(m);
            // Method change is always alerted to the creator; a new
            // method needs fresh verification before any payout.
            this.alert(a.tenantId, a.userId, "payout_method_added");
            return this.methodView(m);
          });
      });
  }
  listOwnMethods(actor) {
    const a = this.actor(actor);
    return this.state.methods
      .filter((m) => m.tenantId === a.tenantId && m.ownerId === a.userId)
      .map((m) => this.methodView(m));
  }
  disableMethod(actor, methodId) {
    const a = this.actor(actor);
    this.checkRate(a);
    return this.mutate(a, "creator_payout.method_disable",
      reqId(methodId), () => {
        const m = this.methodById(a.tenantId, methodId);
        if (!m || m.ownerId !== a.userId) fail("NOT_FOUND");
        if (m.status === "disabled") fail("INVALID_TRANSITION");
        m.status = "disabled";
        m.version += 1;
        this.alert(a.tenantId, a.userId, "payout_method_disabled");
        return this.methodView(m);
      });
  }
  async verifyMethod(actor, methodId) {
    const a = this.actor(actor);
    this.checkRate(a);
    this.assertOps(a);
    const m = this.methodById(a.tenantId, reqId(methodId));
    if (!m) fail("NOT_FOUND");
    if (a.userId === m.ownerId) fail("SELF_DECISION_FORBIDDEN");
    if (m.status !== "pending_verification") fail("INVALID_TRANSITION");
    if (!this.providerBound() || !this.provider.verifyDestination)
      fail("PROVIDER_UNBOUND");
    await this.requireKyc(a.tenantId, m.ownerId);
    let verdict;
    try {
      verdict = await this.provider.verifyDestination({
        tenantId: a.tenantId, userId: m.ownerId, kind: m.kind,
        destinationRef: m.destinationRef,
      });
    } catch { fail("PROVIDER_UNAVAILABLE"); }
    if (!verdict || verdict.verified !== true ||
        verdict.nameMatch !== true ||
        typeof verdict.reference !== "string" || !verdict.reference.trim())
      fail("METHOD_VERIFICATION_FAILED");
    return this.mutate(a, "creator_payout.method_verify", m.id, () => {
      const row = this.methodById(a.tenantId, m.id);
      if (!row || row.status !== "pending_verification")
        fail("INVALID_TRANSITION");
      row.status = "verified";
      row.verifiedBy = a.userId;
      row.providerReference = verdict.reference.slice(0, 200);
      row.version += 1;
      this.alert(a.tenantId, row.ownerId, "payout_method_verified");
      return this.methodView(row);
    });
  }
  rejectMethod(actor, methodId, input = {}) {
    const a = this.actor(actor);
    this.checkRate(a);
    this.assertOps(a);
    const reason = reqReason(input.reason);
    return this.mutate(a, "creator_payout.method_reject",
      reqId(methodId), () => {
        const m = this.methodById(a.tenantId, methodId);
        if (!m) fail("NOT_FOUND");
        if (a.userId === m.ownerId) fail("SELF_DECISION_FORBIDDEN");
        if (m.status !== "pending_verification")
          fail("INVALID_TRANSITION");
        m.status = "rejected";
        m.decisionReason = reason;
        m.version += 1;
        this.alert(a.tenantId, m.ownerId, "payout_method_rejected");
        return this.methodView(m);
      });
  }

  // ---- balance ------------------------------------------------------------
  async getBalance(actor, currencyInput = "BDT") {
    const a = this.actor(actor);
    const currency = typeof currencyInput === "string"
      ? currencyInput : "BDT";
    if (!this.policy.currencies.includes(currency)) fail("VALIDATION");
    const row = await this.ledgerBalance(a.tenantId, a.userId, currency);
    if (!row) {
      // Honest unknown: no ledger port, no invented zero-or-more.
      return { available: false, currency, eligibleMinor: null,
        escrowMinor: null, heldMinor: null, availableMinor: null,
        providerBound: this.providerBound(),
        policy: { version: this.policy.version,
          minMinor: this.policy.minMinor, feeBps: this.policy.feeBps,
          feeFixedMinor: this.policy.feeFixedMinor } };
    }
    const heldMinor = this.activeHoldMinor(a.tenantId, a.userId, currency);
    return { available: true, currency,
      eligibleMinor: row.eligibleMinor, escrowMinor: row.escrowMinor,
      heldMinor,
      availableMinor: Math.max(0, row.eligibleMinor - heldMinor),
      providerBound: this.providerBound(),
      policy: { version: this.policy.version,
        minMinor: this.policy.minMinor, feeBps: this.policy.feeBps,
        feeFixedMinor: this.policy.feeFixedMinor } };
  }

  // ---- payout request -----------------------------------------------------
  async requestPayout(actor, input = {}) {
    const a = this.actor(actor);
    this.checkRate(a);
    this.assertAdult(a);
    rejectForbidden(input);
    const methodId = reqId(input.methodId);
    const amountMinor = reqMinor(input.amountMinor);
    const currency = input.currency ?? "BDT";
    if (!this.policy.currencies.includes(currency)) fail("VALIDATION");
    if (amountMinor < this.policy.minMinor) fail("BELOW_MINIMUM");
    const feeMinor = this.feeFor(amountMinor);
    const netMinor = amountMinor - feeMinor;
    if (netMinor <= 0) fail("VALIDATION");
    return this.idempotentAsync(a, input.idempotencyKey, input,
      async () => {
        const kyc = await this.requireKyc(a.tenantId, a.userId);
        const method = this.methodById(a.tenantId, methodId);
        if (!method || method.ownerId !== a.userId) fail("NOT_FOUND");
        if (method.status !== "verified") fail("METHOD_NOT_VERIFIED");
        const row = await this.ledgerBalance(a.tenantId, a.userId,
          currency);
        if (!row) fail("LEDGER_UNAVAILABLE");
        const held = this.activeHoldMinor(a.tenantId, a.userId, currency);
        if (row.eligibleMinor - held < amountMinor)
          fail("INSUFFICIENT_ELIGIBLE");
        if (!this.ledger?.placeHold) fail("LEDGER_UNAVAILABLE");
        // Deterministic per idempotency key: if recording the
        // request fails after the ledger hold, a retry reuses the
        // same payout id and hold key instead of holding twice.
        const digest = fingerprint(
          `${a.tenantId}:${a.userId}:${input.idempotencyKey}`);
        const payoutId = [
          digest.slice(0, 8), digest.slice(8, 12),
          `4${digest.slice(13, 16)}`,
          `8${digest.slice(17, 20)}`, digest.slice(20, 32),
        ].join("-");
        let hold;
        try {
          hold = await this.ledger.placeHold({
            tenantId: a.tenantId, userId: a.userId, payoutId,
            amountMinor, currency,
            idempotencyKey: `payout-hold:${payoutId}`,
          });
        } catch { fail("LEDGER_UNAVAILABLE"); }
        if (!hold || typeof hold.holdRef !== "string" ||
            !hold.holdRef.trim())
          fail("LEDGER_UNAVAILABLE");
        return this.mutate(a, "creator_payout.request", payoutId, () => {
          const p = {
            id: payoutId, tenantId: a.tenantId, creatorId: a.userId,
            methodId, amountMinor, feeMinor, netMinor, currency,
            policyVersion: this.policy.version,
            status: "requested", holdRef: hold.holdRef.slice(0, 200),
            kycReference: kyc.reference, kycLevel: kyc.level,
            approvedBy: null, dispatchedBy: null, providerRef: null,
            completedMinor: null, remainingMinor: null,
            failureCode: null, decisionReason: null, version: 1,
          };
          this.state.payouts.push(p);
          this.event(p, "requested");
          this.ledgerEntry(p, "hold", amountMinor);
          return this.payoutView(p);
        });
      }, { required: true });
  }
  listOwnPayouts(actor) {
    const a = this.actor(actor);
    return this.state.payouts
      .filter((p) => p.tenantId === a.tenantId &&
        p.creatorId === a.userId)
      .map((p) => this.payoutView(p));
  }
  getOwnPayout(actor, payoutId) {
    const a = this.actor(actor);
    const p = this.payoutById(a.tenantId, reqId(payoutId));
    if (!p || p.creatorId !== a.userId) fail("NOT_FOUND");
    return this.payoutView(p);
  }
  opsQueue(actor) {
    const a = this.actor(actor);
    this.assertOps(a);
    return this.state.payouts
      .filter((p) => p.tenantId === a.tenantId)
      .map((p) => this.payoutView(p, { ops: true }));
  }
  getPayoutForOps(actor, payoutId) {
    const a = this.actor(actor);
    this.assertOps(a);
    const p = this.payoutById(a.tenantId, reqId(payoutId));
    if (!p) fail("NOT_FOUND");
    return this.payoutView(p, { ops: true });
  }
  listOwnAlerts(actor) {
    const a = this.actor(actor);
    return this.state.alerts
      .filter((r) => r.tenantId === a.tenantId && r.userId === a.userId)
      .map((r) => ({ kind: r.kind, delivery: r.delivery }));
  }

  // ---- review / approve / reject / cancel --------------------------------
  startReview(actor, payoutId) {
    const a = this.actor(actor);
    this.checkRate(a);
    this.assertOps(a);
    return this.mutate(a, "creator_payout.review", reqId(payoutId),
      () => {
        const p = this.payoutById(a.tenantId, payoutId);
        if (!p) fail("NOT_FOUND");
        if (a.userId === p.creatorId) fail("SELF_DECISION_FORBIDDEN");
        if (p.status !== "requested") fail("INVALID_TRANSITION");
        p.status = "verifying";
        p.version += 1;
        this.event(p, "verifying");
        return this.payoutView(p, { ops: true });
      });
  }
  async approvePayout(actor, payoutId) {
    const a = this.actor(actor);
    this.checkRate(a);
    this.assertOps(a);
    const p = this.payoutById(a.tenantId, reqId(payoutId));
    if (!p) fail("NOT_FOUND");
    if (a.userId === p.creatorId) fail("SELF_DECISION_FORBIDDEN");
    if (p.status !== "requested" && p.status !== "verifying")
      fail("INVALID_TRANSITION");
    const method = this.methodById(a.tenantId, p.methodId);
    if (!method || method.status !== "verified")
      fail("METHOD_NOT_VERIFIED");
    const kyc = await this.requireKyc(a.tenantId, p.creatorId);
    await this.requireHoldValid(p);
    return this.mutate(a, "creator_payout.approve", p.id, () => {
      const row = this.payoutById(a.tenantId, p.id);
      if (!row || (row.status !== "requested" &&
          row.status !== "verifying"))
        fail("INVALID_TRANSITION");
      row.status = "approved";
      row.approvedBy = a.userId;
      row.kycReference = kyc.reference;
      row.version += 1;
      this.event(row, "approved");
      return this.payoutView(row, { ops: true });
    });
  }
  async releaseHold(p, kind) {
    if (!this.ledger?.releaseHold) fail("LEDGER_UNAVAILABLE");
    try {
      await this.ledger.releaseHold({
        tenantId: p.tenantId, userId: p.creatorId, payoutId: p.id,
        holdRef: p.holdRef, amountMinor: p.amountMinor,
        currency: p.currency,
        idempotencyKey: `payout-release:${p.id}`,
      });
    } catch { fail("LEDGER_UNAVAILABLE"); }
    void kind;
  }
  async rejectPayout(actor, payoutId, input = {}) {
    const a = this.actor(actor);
    this.checkRate(a);
    this.assertOps(a);
    const reason = reqReason(input.reason);
    const p = this.payoutById(a.tenantId, reqId(payoutId));
    if (!p) fail("NOT_FOUND");
    if (a.userId === p.creatorId) fail("SELF_DECISION_FORBIDDEN");
    if (p.status !== "requested" && p.status !== "verifying")
      fail("INVALID_TRANSITION");
    await this.releaseHold(p, "returned");
    return this.mutate(a, "creator_payout.reject", p.id, () => {
      const row = this.payoutById(a.tenantId, p.id);
      if (!row || (row.status !== "requested" &&
          row.status !== "verifying"))
        fail("INVALID_TRANSITION");
      row.status = "rejected";
      row.decisionReason = reason;
      row.version += 1;
      this.event(row, "rejected");
      this.ledgerEntry(row, "returned", row.amountMinor);
      this.alert(a.tenantId, row.creatorId, "payout_rejected");
      return this.payoutView(row, { ops: true });
    });
  }
  async cancelPayout(actor, payoutId) {
    const a = this.actor(actor);
    this.checkRate(a);
    const p = this.payoutById(a.tenantId, reqId(payoutId));
    if (!p || p.creatorId !== a.userId) fail("NOT_FOUND");
    if (!["requested", "verifying", "approved"].includes(p.status))
      fail("INVALID_TRANSITION");
    await this.releaseHold(p, "returned");
    return this.mutate(a, "creator_payout.cancel", p.id, () => {
      const row = this.payoutById(a.tenantId, p.id);
      if (!row || !["requested", "verifying", "approved"]
          .includes(row.status))
        fail("INVALID_TRANSITION");
      row.status = "cancelled";
      row.version += 1;
      this.event(row, "cancelled");
      this.ledgerEntry(row, "returned", row.amountMinor);
      return this.payoutView(row);
    });
  }

  // ---- dispatch / reconcile (licensed provider only) ----------------------
  validateProviderResult(p, result) {
    const statuses = ["sent", "completed", "partially_completed",
      "failed", "returned"];
    if (!result || !statuses.includes(result.status))
      fail("PROVIDER_RESPONSE_INVALID");
    if (["sent", "completed", "partially_completed"]
        .includes(result.status) &&
        (typeof result.providerRef !== "string" ||
         !result.providerRef.trim()))
      fail("PROVIDER_RESPONSE_INVALID");
    if (result.status === "partially_completed" &&
        (!Number.isSafeInteger(result.completedMinor) ||
         result.completedMinor <= 0 ||
         result.completedMinor >= p.netMinor))
      fail("PROVIDER_RESPONSE_INVALID");
    if (result.status === "completed" &&
        result.completedMinor !== undefined &&
        result.completedMinor !== p.netMinor)
      fail("PROVIDER_RESPONSE_INVALID");
    return {
      status: result.status,
      providerRef: typeof result.providerRef === "string"
        ? result.providerRef.slice(0, 200) : null,
      completedMinor: result.status === "completed" ? p.netMinor
        : result.status === "partially_completed"
          ? result.completedMinor : null,
      failureCode: typeof result.failureCode === "string"
        ? result.failureCode.slice(0, 80) : null,
    };
  }
  async applyProviderResult(a, p, result, action) {
    const r = this.validateProviderResult(p, result);
    if (r.status === "completed" || r.status === "partially_completed") {
      if (!this.ledger?.settleHold) fail("LEDGER_UNAVAILABLE");
      const settledNet = r.completedMinor;
      const releasedMinor = r.status === "completed" ? 0
        : p.amountMinor - settledNet -
          Math.round(p.feeMinor * settledNet / p.netMinor);
      try {
        await this.ledger.settleHold({
          tenantId: p.tenantId, userId: p.creatorId, payoutId: p.id,
          holdRef: p.holdRef, amountMinor: p.amountMinor,
          feeMinor: p.feeMinor, netMinor: p.netMinor,
          settledNetMinor: settledNet, releasedMinor,
          currency: p.currency,
          idempotencyKey: `payout-settle:${p.id}`,
        });
      } catch { fail("LEDGER_UNAVAILABLE"); }
      return this.mutate(a, action, p.id, () => {
        const row = this.payoutById(a.tenantId, p.id);
        if (!row || !["dispatching", "sent"].includes(row.status))
          fail("INVALID_TRANSITION");
        row.status = r.status;
        row.providerRef = r.providerRef;
        row.completedMinor = settledNet;
        row.remainingMinor = r.status === "completed" ? 0
          : row.netMinor - settledNet;
        row.version += 1;
        this.event(row, r.status);
        this.ledgerEntry(row, "paid_out", settledNet, r.providerRef);
        if (r.status === "completed") {
          if (row.feeMinor > 0)
            this.ledgerEntry(row, "fee", row.feeMinor);
        } else {
          const feePart = Math.round(
            row.feeMinor * settledNet / row.netMinor);
          if (feePart > 0) this.ledgerEntry(row, "fee", feePart);
          this.ledgerEntry(row, "returned", releasedMinor);
        }
        this.alert(a.tenantId, row.creatorId,
          r.status === "completed" ? "payout_completed"
            : "payout_partially_completed");
        return this.payoutView(row, { ops: a.isOps });
      });
    }
    if (r.status === "failed" || r.status === "returned") {
      await this.releaseHold(p, "returned");
      return this.mutate(a, action, p.id, () => {
        const row = this.payoutById(a.tenantId, p.id);
        if (!row || !["dispatching", "sent"].includes(row.status))
          fail("INVALID_TRANSITION");
        row.status = r.status;
        row.providerRef = r.providerRef;
        row.failureCode = r.failureCode;
        row.completedMinor = 0;
        row.remainingMinor = row.netMinor;
        row.version += 1;
        this.event(row, r.status, r.failureCode);
        this.ledgerEntry(row, "returned", row.amountMinor);
        this.alert(a.tenantId, row.creatorId,
          r.status === "failed" ? "payout_failed" : "payout_returned");
        return this.payoutView(row, { ops: a.isOps });
      });
    }
    // sent: provider has it, money is not yet completed.
    return this.mutate(a, action, p.id, () => {
      const row = this.payoutById(a.tenantId, p.id);
      if (!row || !["dispatching", "sent"].includes(row.status))
        fail("INVALID_TRANSITION");
      row.status = "sent";
      row.providerRef = r.providerRef;
      row.version += 1;
      this.event(row, "sent");
      this.ledgerEntry(row, "sent", row.netMinor, r.providerRef);
      return this.payoutView(row, { ops: a.isOps });
    });
  }
  async dispatchPayout(actor, payoutId) {
    const a = this.actor(actor);
    this.checkRate(a);
    this.assertOps(a);
    const p = this.payoutById(a.tenantId, reqId(payoutId));
    if (!p) fail("NOT_FOUND");
    if (a.userId === p.creatorId) fail("SELF_DECISION_FORBIDDEN");
    if (p.approvedBy && a.userId === p.approvedBy)
      fail("FOUR_EYES_REQUIRED");
    if (p.status !== "approved" && p.status !== "dispatching")
      fail("INVALID_TRANSITION");
    const method = this.methodById(a.tenantId, p.methodId);
    if (!method || method.status !== "verified")
      fail("METHOD_NOT_VERIFIED");
    // The hard gate: no licensed provider, no dispatch, no "paid".
    if (!this.providerBound() || !this.provider.dispatchPayout)
      fail("PROVIDER_UNBOUND");
    await this.requireKyc(a.tenantId, p.creatorId);
    await this.requireHoldValid(p);
    if (p.status === "approved") {
      this.mutate(a, "creator_payout.dispatch_start", p.id, () => {
        const row = this.payoutById(a.tenantId, p.id);
        if (!row || row.status !== "approved")
          fail("INVALID_TRANSITION");
        row.status = "dispatching";
        row.dispatchedBy = a.userId;
        row.version += 1;
        this.event(row, "dispatching");
        return null;
      });
    }
    let result;
    try {
      result = await this.provider.dispatchPayout({
        tenantId: a.tenantId, userId: p.creatorId, payoutId: p.id,
        kind: method.kind, destinationRef: method.destinationRef,
        netMinor: p.netMinor, currency: p.currency,
        // Stable per payout: a retry can never pay twice at a
        // provider that honours idempotency keys (port contract).
        idempotencyKey: `payout:${p.id}`,
      });
    } catch {
      // Unknown outcome: stays dispatching for reconcile, never
      // marked failed or completed on a guess.
      fail("PROVIDER_UNAVAILABLE");
    }
    const fresh = this.payoutById(a.tenantId, p.id);
    return this.applyProviderResult(
      a, fresh, result, "creator_payout.provider_result");
  }
  async reconcilePayout(actor, payoutId) {
    const a = this.actor(actor);
    this.checkRate(a);
    this.assertOps(a);
    const p = this.payoutById(a.tenantId, reqId(payoutId));
    if (!p) fail("NOT_FOUND");
    if (a.userId === p.creatorId) fail("SELF_DECISION_FORBIDDEN");
    if (p.status !== "dispatching" && p.status !== "sent")
      fail("INVALID_TRANSITION");
    if (!this.providerBound() || !this.provider.getPayoutStatus)
      fail("PROVIDER_UNBOUND");
    let result;
    try {
      result = await this.provider.getPayoutStatus({
        tenantId: a.tenantId, payoutId: p.id,
        providerRef: p.providerRef,
        idempotencyKey: `payout:${p.id}`,
      });
    } catch { fail("PROVIDER_UNAVAILABLE"); }
    const fresh = this.payoutById(a.tenantId, p.id);
    return this.applyProviderResult(
      a, fresh, result, "creator_payout.reconcile");
  }

  // ---- audit (bn/en labels; no destination or KYC data) -------------------
  listAudit(actor, payoutId) {
    const a = this.actor(actor);
    const p = this.payoutById(a.tenantId, reqId(payoutId));
    if (!p) fail("NOT_FOUND");
    if (!a.isOps && a.userId !== p.creatorId) fail("NOT_FOUND");
    return this.state.audit
      .filter((e) => e.tenantId === a.tenantId && e.entityId === p.id)
      .map((e) => ({
        action: e.action,
        label: AUDIT_LABELS[e.action] ?? { bn: e.action, en: e.action },
        actorId: e.actorId, at: e.at,
      }));
  }
}

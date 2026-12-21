// Tax calculation service (steps 131-135, কর হিসাব). Fail-closed:
//  - rates come only from versioned, source-documented rules an admin wrote;
//    no matching rule BLOCKS (never assumed zero); an explicit 0-bps rule
//    with a source is the only way tax is zero;
//  - rules are immutable: a change is a new version effective from a date;
//    every calculation snapshots rule id + version + rate + source, so
//    editing rules can never rewrite an old invoice's breakdown;
//  - one rounding rule, documented: half-up (half away from zero for
//    negative credit lines) per line, BigInt; the total IS the sum of the
//    rounded lines, so line/total can never disagree by a paisa;
//  - country/region come from the server-side tenant profile port, never
//    the client (sending a different region is rejected, not honoured);
//    client-sent tax amounts/rates are rejected outright;
//  - equal-specificity rules matching one line block as ambiguous;
//    more specific (region / exact service) beats less specific;
//  - preview persists nothing and is marked previewOnly; the persisted
//    calculation is system-only, idempotent per invoice, append-only.
// Money movement / double-entry posting stays with the invoice module
// (tax_payable); this module is the calculation record, not a ledger.
import { createHash, randomUUID } from "node:crypto";
import { fail } from "./errors.js";

export const ROLES = Object.freeze(
  ["tenant_owner", "accountant", "platform_admin", "system", "member"]);
export const ROUNDING_RULE = "half_up_per_line_total_is_line_sum";
const CLIENT_TAX_FIELDS = ["taxMinor", "taxAmountMinor", "rateBps", "taxRateBps",
  "taxRate", "rate", "totalMinor", "totalWithTaxMinor"];
const stable = (v) => Array.isArray(v) ? `[${v.map(stable).join(",")}]`
  : v && typeof v === "object"
    ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(",")}}`
    : JSON.stringify(v) ?? "null";
const hashOf = (v) => createHash("sha256").update(stable(v)).digest("hex");
const isId = (v) => typeof v === "string" && v.length >= 1 && v.length <= 200
  && !/[\s\x00-\x1f]/.test(v);
const isCode = (v, re) => typeof v === "string" && re.test(v);
// Half-up on magnitude, sign preserved: -2.5 -> -3 (credit mirrors debit).
export function taxForLine(amountMinor, rateBps, taxInclusive = false) {
  const sign = amountMinor < 0 ? -1n : 1n;
  const abs = BigInt(Math.abs(amountMinor)), bps = BigInt(rateBps);
  const tax = taxInclusive
    ? (2n * abs * bps + (10_000n + bps)) / (2n * (10_000n + bps))
    : (abs * bps + 5_000n) / 10_000n;
  return Number(sign * tax);
}

export class TaxService {
  constructor({ tenantProfile = null, now = () => Date.now(),
                idGen = () => randomUUID(), enabled = true,
                attemptLimit = 30, attemptWindowMs = 60_000 } = {}) {
    this.tenantProfile = tenantProfile;
    this.now = now; this.idGen = idGen; this.enabled = enabled;
    this.attemptLimit = attemptLimit; this.attemptWindowMs = attemptWindowMs;
    this.rules = new Map();        // id -> immutable rule version
    this.calculations = new Map(); // id -> persisted breakdown
    this.byInvoice = new Map();    // tenant|invoice -> calculation id
    this.idempotency = new Map();  // scope -> {hash, result}
    this.attempts = new Map();     // actor -> [timestamps] (preview/probe brake)
    this.auditLog = [];
    this._lock = Promise.resolve();
  }
  #iso = (t = this.now()) => new Date(t).toISOString();
  #locked(fn) { const run = this._lock.then(fn, fn); this._lock = run.catch(() => {}); return run; }
  #audit(actor, action, detail = {}) {
    this.auditLog.push({ actor: actor?.accountId ?? "system",
      role: actor?.role ?? "system", action,
      tenantId: actor?.tenantId ?? null, at: this.#iso(), ...detail });
  }
  #assertEnabled() { if (!this.enabled) fail("TAX_DISABLED"); }
  #assertActor(actor) {
    if (!actor?.accountId || !ROLES.includes(actor.role)) fail("UNAUTHENTICATED");
    if (["tenant_owner", "accountant", "member"].includes(actor.role) && !actor.tenantId)
      fail("UNAUTHENTICATED");
  }
  #brake(actor) {
    const key = `${actor.tenantId ?? "platform"}|${actor.accountId}`;
    const cutoff = this.now() - this.attemptWindowMs;
    const hits = (this.attempts.get(key) ?? []).filter((t) => t > cutoff);
    hits.push(this.now()); this.attempts.set(key, hits);
    if (hits.length > this.attemptLimit) fail("RATE_LIMITED");
  }
  #idempotent(actor, op, key, payload, fn) {
    if (!isId(key)) fail("IDEMPOTENCY_KEY_REQUIRED", { op });
    const scope = `${actor.tenantId ?? "platform"}|${actor.accountId}|${op}|${key}`;
    const hash = hashOf(payload);
    const prior = this.idempotency.get(scope);
    if (prior) {
      if (prior.hash !== hash) fail("IDEMPOTENCY_CONFLICT", { op });
      return { ...structuredClone(prior.result), deduplicated: true };
    }
    const result = fn();
    this.idempotency.set(scope, { hash, result: structuredClone(result) });
    return result;
  }

  // ---- rules (platform admin only) -----------------------------------------
  async createRule(actor, input = {}) {
    this.#assertEnabled(); this.#assertActor(actor);
    if (actor.role !== "platform_admin") fail("FORBIDDEN");
    return this.#locked(() => this.#idempotent(actor, "create_rule",
      input.idempotencyKey, { ...input, idempotencyKey: undefined }, () => {
      const { serviceType = "*", country = "*", region = null, rateBps,
              taxInclusive = false, currency = null, sourceRef,
              effectiveFrom, effectiveTo = null, retired = false } = input;
      if (!isId(serviceType) || !(country === "*" || isCode(country, /^[A-Z]{2}$/))
          || !(region === null || isCode(region, /^[A-Z0-9-]{1,12}$/))
          || (region !== null && country === "*")
          || !Number.isSafeInteger(rateBps) || rateBps < 0 || rateBps > 10_000
          || typeof taxInclusive !== "boolean" || typeof retired !== "boolean"
          || !(currency === null || isCode(currency, /^[A-Z]{3}$/)))
        fail("VALIDATION_FAILED", { field: "rule" });
      if (!isId(sourceRef)) fail("TAX_SOURCE_REQUIRED");
      const from = Date.parse(effectiveFrom ?? "");
      const to = effectiveTo === null ? null : Date.parse(effectiveTo);
      if (!Number.isFinite(from) || (to !== null && (!Number.isFinite(to) || to <= from)))
        fail("VALIDATION_FAILED", { field: "effectiveFrom/effectiveTo" });
      const scope = `${serviceType}|${country}|${region ?? ""}|${currency ?? ""}`;
      const siblings = [...this.rules.values()].filter((r) => r.scope === scope);
      if (siblings.some((r) => r.effectiveFromMs === from))
        fail("TAX_RULE_VERSION_CONFLICT", { scope });
      const rule = { id: this.idGen(), scope, serviceType, country, region,
        rateBps, taxInclusive, currency, sourceRef, retired,
        version: siblings.length + 1,
        effectiveFrom: this.#iso(from), effectiveFromMs: from,
        effectiveTo: to === null ? null : this.#iso(to), effectiveToMs: to,
        createdBy: actor.accountId, createdAt: this.#iso() };
      this.rules.set(rule.id, rule);
      this.#audit(actor, "tax_rule_created",
        { ruleId: rule.id, scope, version: rule.version, rateBps });
      return { rule: this.#ruleView(rule) };
    }));
  }
  listRules(actor, { serviceType, country, limit = 50, cursor } = {}) {
    this.#assertEnabled(); this.#assertActor(actor);
    if (actor.role !== "platform_admin") fail("FORBIDDEN");
    let rows = [...this.rules.values()]
      .filter((r) => (!serviceType || r.serviceType === serviceType)
        && (!country || r.country === country))
      .sort((a, b) => a.scope.localeCompare(b.scope)
        || a.effectiveFromMs - b.effectiveFromMs || a.id.localeCompare(b.id));
    if (cursor) { const i = rows.findIndex((r) => r.id === cursor);
      rows = i >= 0 ? rows.slice(i + 1) : rows; }
    const pageSize = Math.min(Math.max(Number(limit) || 50, 1), 100);
    const page = rows.slice(0, pageSize);
    return { rules: page.map((r) => this.#ruleView(r)),
      nextCursor: rows.length > pageSize ? page[page.length - 1].id : null };
  }
  #ruleView(r) {
    const { effectiveFromMs, effectiveToMs, scope, ...view } = r;
    return { ...view, activeNow: !r.retired
      && r.effectiveFromMs <= this.now()
      && (r.effectiveToMs === null || this.now() < r.effectiveToMs) };
  }
  // Latest version per scope effective at asOf, then specificity contest.
  #matchRule({ serviceType, country, region, currency, asOfMs }) {
    const byScope = new Map();
    for (const r of this.rules.values()) {
      if (r.effectiveFromMs > asOfMs
          || (r.effectiveToMs !== null && asOfMs >= r.effectiveToMs)) continue;
      const prev = byScope.get(r.scope);
      if (!prev || r.effectiveFromMs > prev.effectiveFromMs) byScope.set(r.scope, r);
    }
    const matches = [...byScope.values()].filter((r) => !r.retired
      && (r.serviceType === "*" || r.serviceType === serviceType)
      && (r.country === "*" || r.country === country)
      && (r.region === null || r.region === region)
      && (r.currency === null || r.currency === currency))
      .map((r) => ({ r, specificity:
        (r.serviceType !== "*" ? 8 : 0) + (r.region !== null ? 4 : 0)
        + (r.country !== "*" ? 2 : 0) + (r.currency !== null ? 1 : 0) }));
    if (matches.length === 0)
      fail("TAX_RULE_NOT_FOUND", { serviceType, country, region });
    const best = Math.max(...matches.map((m) => m.specificity));
    const winners = matches.filter((m) => m.specificity === best);
    if (winners.length > 1)
      fail("TAX_RULE_AMBIGUOUS",
        { serviceType, ruleIds: winners.map((w) => w.r.id).sort() });
    return winners[0].r;
  }

  // ---- calculation core -----------------------------------------------------
  async #profile(actor, tenantId, sent) {
    if (!this.tenantProfile?.resolve)
      fail("DEPENDENCY_UNAVAILABLE", { dependency: "tenant_profile" });
    let profile;
    try { profile = await this.tenantProfile.resolve({ tenantId }); }
    catch { fail("DEPENDENCY_UNAVAILABLE", { dependency: "tenant_profile" }); }
    if (!profile || !isCode(profile.country, /^[A-Z]{2}$/)
        || !(profile.region == null || isCode(profile.region, /^[A-Z0-9-]{1,12}$/)))
      fail("DEPENDENCY_UNAVAILABLE", { dependency: "tenant_profile_invalid" });
    // Region-shopping brake: a sent country/region that disagrees with the
    // server record is rejected outright, never silently honoured.
    if ((sent?.country !== undefined && sent.country !== profile.country)
        || (sent?.region !== undefined && (sent.region ?? null) !== (profile.region ?? null))) {
      this.#audit(actor, "tax_region_mismatch_rejected", { tenantId });
      fail("REGION_MISMATCH");
    }
    return { country: profile.country, region: profile.region ?? null };
  }
  #compute(lines, { country, region, currency, asOfMs }) {
    if (!Array.isArray(lines) || lines.length === 0 || lines.length > 100)
      fail("VALIDATION_FAILED", { field: "lines" });
    if (!isCode(currency, /^[A-Z]{3}$/)) fail("VALIDATION_FAILED", { field: "currency" });
    if (new Set(lines.map((l) => l?.lineRef)).size !== lines.length)
      fail("VALIDATION_FAILED", { field: "lines.lineRef_duplicate" });
    const out = lines.map((raw) => {
      if (!raw || typeof raw !== "object") fail("VALIDATION_FAILED", { field: "lines" });
      for (const f of CLIENT_TAX_FIELDS)
        if (f in raw) fail("CLIENT_TAX_REJECTED", { field: f });
      if (!isId(raw.lineRef) || !isId(raw.serviceType) || raw.serviceType === "*" 
          || !Number.isSafeInteger(raw.taxableAmountMinor))
        fail("VALIDATION_FAILED", { field: "lines.lineRef/serviceType/taxableAmountMinor" });
      const rule = this.#matchRule({ serviceType: raw.serviceType,
        country, region, currency, asOfMs });
      const taxMinor = taxForLine(raw.taxableAmountMinor, rule.rateBps, rule.taxInclusive);
      const netMinor = rule.taxInclusive
        ? raw.taxableAmountMinor - taxMinor : raw.taxableAmountMinor;
      const totalMinor = rule.taxInclusive
        ? raw.taxableAmountMinor : raw.taxableAmountMinor + taxMinor;
      if (!Number.isSafeInteger(totalMinor))
        fail("VALIDATION_FAILED", { field: "amount_overflow" });
      return { lineRef: raw.lineRef, serviceType: raw.serviceType,
        taxableAmountMinor: raw.taxableAmountMinor, netMinor, taxMinor, totalMinor,
        ruleId: rule.id, ruleVersion: rule.version, rateBps: rule.rateBps,
        taxInclusive: rule.taxInclusive, sourceRef: rule.sourceRef };
    });
    const sum = (k) => out.reduce((a, l) => a + l[k], 0);
    const totals = { netMinor: sum("netMinor"), taxMinor: sum("taxMinor"),
                     totalMinor: sum("totalMinor") };
    if (!Object.values(totals).every(Number.isSafeInteger)
        || totals.netMinor + totals.taxMinor !== totals.totalMinor)
      fail("INTEGRITY_MISMATCH");
    return { lines: out, ...totals, currency, country, region,
             roundingRule: ROUNDING_RULE };
  }

  // Preview: owner-only, persists nothing, brake on abuse. Amounts here are
  // the owner's stated prices for preview only — never invoice truth.
  async preview(actor, input = {}) {
    this.#assertEnabled(); this.#assertActor(actor);
    if (actor.role !== "tenant_owner") fail("FORBIDDEN");
    this.#brake(actor);
    for (const f of CLIENT_TAX_FIELDS)
      if (f in input) fail("CLIENT_TAX_REJECTED", { field: f });
    const profile = await this.#profile(actor, actor.tenantId, input);
    const result = this.#compute(input.lines,
      { ...profile, currency: input.currency, asOfMs: this.now() });
    this.#audit(actor, "tax_preview", { taxMinor: result.taxMinor });
    return { previewOnly: true, ...result };
  }

  // Persisted calculation for an invoice: system-only (the server computes
  // on every invoice), idempotent, one calculation per invoice. asOf is the
  // invoice's issue time from the host, audited — never client-chosen.
  async calculateForInvoice(actor, input = {}) {
    this.#assertEnabled(); this.#assertActor(actor);
    if (actor.role !== "system") fail("FORBIDDEN");
    if (!isId(input.tenantId) || !isId(input.invoiceId))
      fail("VALIDATION_FAILED", { field: "tenantId/invoiceId" });
    const profile = await this.#profile(actor, input.tenantId, input);
    const asOfMs = input.asOf === undefined ? this.now() : Date.parse(input.asOf);
    if (!Number.isFinite(asOfMs) || asOfMs > this.now() + 60_000)
      fail("VALIDATION_FAILED", { field: "asOf" });
    return this.#locked(() => this.#idempotent(
      { ...actor, tenantId: input.tenantId }, "calculate", input.idempotencyKey,
      { ...input, idempotencyKey: undefined }, () => {
      const priorId = this.byInvoice.get(`${input.tenantId}|${input.invoiceId}`);
      if (priorId) { // one breakdown per invoice, ever
        const prior = this.calculations.get(priorId);
        if (hashOf({ lines: input.lines, currency: input.currency })
            !== prior.inputHash)
          fail("IDEMPOTENCY_CONFLICT", { op: "invoice_already_calculated" });
        return { calculation: this.#calcView(prior), deduplicated: true };
      }
      const computed = this.#compute(input.lines,
        { ...profile, currency: input.currency, asOfMs });
      const rec = { id: this.idGen(), tenantId: input.tenantId,
        invoiceId: input.invoiceId, asOf: this.#iso(asOfMs),
        createdAt: this.#iso(),
        inputHash: hashOf({ lines: input.lines, currency: input.currency }),
        ...computed };
      this.calculations.set(rec.id, rec);
      this.byInvoice.set(`${input.tenantId}|${input.invoiceId}`, rec.id);
      this.#audit(actor, "tax_calculated",
        { tenantId: input.tenantId, invoiceId: input.invoiceId,
          calculationId: rec.id, taxMinor: rec.taxMinor });
      return { calculation: this.#calcView(rec) };
    }));
  }
  #calcView(rec) {
    const { inputHash, ...view } = rec;
    // Integrity re-check on every read: tampered storage blocks, not shows.
    const sum = (k) => rec.lines.reduce((a, l) => a + l[k], 0);
    if (sum("taxMinor") !== rec.taxMinor || sum("netMinor") !== rec.netMinor
        || sum("totalMinor") !== rec.totalMinor
        || rec.lines.some((l) => l.netMinor + l.taxMinor !== l.totalMinor))
      fail("INTEGRITY_MISMATCH");
    return structuredClone(view);
  }
  getCalculation(actor, id) {
    this.#assertEnabled(); this.#assertActor(actor);
    const rec = this.calculations.get(id);
    const visible = rec && (actor.role === "platform_admin"
      || (["tenant_owner", "accountant"].includes(actor.role)
          && rec.tenantId === actor.tenantId));
    if (!visible) { this.#brake(actor); fail("CALCULATION_NOT_FOUND"); }
    return { calculation: this.#calcView(rec) };
  }
  // Adapter for the invoice module's tax port. Throws (no rule / ambiguous)
  // rather than returning an invented rate; host wiring must surface that
  // as a blocked invoice, not a zero. Coordinator-owned binding.
  async rateBps({ tenantId, serviceType, ref, currency = null } = {}) {
    this.#assertEnabled();
    const profile = await this.#profile({ role: "system" }, tenantId, null);
    const rule = this.#matchRule({ serviceType: serviceType ?? ref,
      ...profile, currency, asOfMs: this.now() });
    return rule.rateBps;
  }
}

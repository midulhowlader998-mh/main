// Webhook verification (steps 116-120): a provider event is applied to
// the ledger/invoice only after signature, amount and identity all
// match. Ships NO provider and invents no endpoint: the host registers
// the real merchant's webhook secret (host-only, never routed, never
// echoed). Signature failure keeps only a rejection record; an
// unverified eventId never claims the dedup key, so an attacker cannot
// poison a future legitimate event. Settlement reuses the adapter's
// attempt:{id}:settlement idempotency key so the verify path and the
// webhook path can never settle the same attempt twice.
import { createHash, randomUUID } from "node:crypto";
import { fail } from "./errors.js";
import { secretWeakness, verifySignature, MAX_TOLERANCE_SECONDS } from "./signature.js";

export const EVENT_TYPES = Object.freeze([
  "payment.succeeded", "payment.failed", "payment.cancelled", "payment.expired",
]);
export const EVENT_STATUSES = Object.freeze([
  "applied", "ignored", "held", "quarantined", "settlement_pending", "rejected",
]);
const TERMINAL_FAILURE = ["failed", "cancelled", "expired"];
const APPLIABLE = ["awaiting_provider", "awaiting_verification",
  "pending_verification", "settlement_pending", "provider_error", "quarantined"];
const REPROCESSABLE = ["held", "quarantined", "settlement_pending", "rejected"];

const isId = (v) => typeof v === "string" && v.length >= 1 && v.length <= 200 && !/[\s\x00-\x1f]/.test(v);
const isMinor = (v) => Number.isSafeInteger(v) && v > 0;
const isCurrency = (v) => typeof v === "string" && /^[A-Z]{3}$/.test(v);
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

function assertAdmin(actor) {
  if (!actor?.accountId) fail("UNAUTHENTICATED");
  if (actor.role !== "platform_admin") fail("FORBIDDEN");
}

/* Default body shape: flat fields or one `data` level, eventId or id.
 * Hosts with a different provider shape pass parseEvent at registration;
 * signature verification is always ours, on the raw bytes, first. */
function defaultParse(parsed) {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const d = parsed.data && typeof parsed.data === "object" ? parsed.data : parsed;
  return {
    eventId: parsed.eventId ?? parsed.id ?? d.eventId ?? d.id,
    type: parsed.type ?? d.type,
    invoiceId: d.invoiceId ?? d.reference ?? null,
    providerSessionId: d.providerSessionId ?? d.sessionId ?? null,
    attemptId: d.attemptId ?? null,
    amountMinor: d.amountMinor ?? null,
    currency: d.currency ?? null,
  };
}

export class WebhookService {
  constructor({ attemptPort, invoicePort = null, ledgerPort = null,
                now = () => Date.now(), maxBodyBytes = 256 * 1024,
                rateLimit = { max: 600, windowMs: 60 * 1000 },
                failedSignatureLimit = { max: 60, windowMs: 60 * 1000 },
                idGen = () => randomUUID() } = {}) {
    if (!attemptPort?.findAttempt) fail("VALIDATION_FAILED", { field: "attemptPort" });
    this.attemptPort = attemptPort;
    this.invoicePort = invoicePort;
    this.ledgerPort = ledgerPort;
    this.now = now;
    this.maxBodyBytes = maxBodyBytes;
    this.rateLimit = rateLimit;
    this.failedSignatureLimit = failedSignatureLimit;
    this.idGen = idGen;
    this.providers = new Map();  // id -> {id, secrets, toleranceSeconds, enabled, parseEvent}
    this.records = [];           // every receipt, in arrival order
    this.byId = new Map();       // recordId -> record
    this.byEventKey = new Map(); // provider|eventId -> record (VERIFIED only)
    this.audit = [];             // append-only, no secrets, no raw bodies
    this.hits = new Map();       // provider -> [timestamps]
    this.failedHits = new Map(); // provider -> [timestamps]
    this.inFlight = new Set();   // recordIds currently applying
  }

  /* Host-only registration (never routed). The secret lives only in this
   * map; views expose configured/enabled flags, never the secret. */
  registerProvider({ id, secret, previousSecret = null, toleranceSeconds = 300,
                     enabled = true, parseEvent = null } = {}) {
    if (!isId(id)) fail("INVALID_PROVIDER", { field: "id" });
    if (secretWeakness(secret)) fail("INVALID_PROVIDER", { field: "secret" });
    if (previousSecret !== null && secretWeakness(previousSecret))
      fail("INVALID_PROVIDER", { field: "previousSecret" });
    if (!Number.isFinite(toleranceSeconds) || toleranceSeconds < 0 ||
        toleranceSeconds > MAX_TOLERANCE_SECONDS)
      fail("INVALID_PROVIDER", { field: "toleranceSeconds" });
    if (parseEvent !== null && typeof parseEvent !== "function")
      fail("INVALID_PROVIDER", { field: "parseEvent" });
    this.providers.set(id, { id,
      secrets: previousSecret ? [secret, previousSecret] : [secret],
      toleranceSeconds, enabled: enabled !== false, parseEvent });
    return this.providerView(id);
  }
  setProviderEnabled(id, enabled) {
    const p = this.providers.get(id);
    if (!p) fail("PROVIDER_NOT_CONFIGURED", { providerId: id });
    p.enabled = enabled === true;
    return this.providerView(id);
  }
  providerView(id) {
    const p = this.providers.get(id);
    return p ? { id: p.id, enabled: p.enabled, webhookConfigured: true,
                 toleranceSeconds: p.toleranceSeconds } : null;
  }
  listProviders() { return [...this.providers.keys()].map((id) => this.providerView(id)); }

  #audit(type, record, extra = {}) {
    this.audit.push({ seq: this.audit.length + 1, type,
      recordId: record?.id ?? null, providerId: record?.providerId ?? extra.providerId ?? null,
      eventId: record?.eventId ?? null,
      at: new Date(this.now()).toISOString(), ...extra });
  }
  #rateHit(map, key, limit) {
    const t = this.now();
    const hits = (map.get(key) ?? []).filter((x) => t - x < limit.windowMs);
    if (hits.length >= limit.max) { map.set(key, hits); return false; }
    hits.push(t);
    map.set(key, hits);
    return true;
  }
  #newRecord(providerId, rawBuf, { storeRaw = true } = {}) {
    const record = { id: this.idGen(), seq: this.records.length + 1,
      providerId, eventId: null, type: null, status: "rejected", reason: null,
      tenantId: null, attemptId: null, invoiceId: null, providerSessionId: null,
      amountMinor: null, currency: null, signatureValid: false,
      rawBody: storeRaw ? rawBuf.toString("utf8") : null,
      rawBodySha256: sha256(rawBuf), rawBodyBytes: rawBuf.length,
      deliveries: [], receivedAt: new Date(this.now()).toISOString(),
      receivedAtMs: this.now(), signatureHeader: null,
      appliedAt: null };
    this.records.push(record);
    this.byId.set(record.id, record);
    return record;
  }
  #deliver(record, outcome, httpStatus, extra = {}) {
    record.deliveries.push({ at: new Date(this.now()).toISOString(),
      outcome, httpStatus, ...extra });
    return { httpStatus, outcome, deduplicated: outcome === "duplicate",
             event: this.#view(record) };
  }
  #view(r) {
    return { id: r.id, providerId: r.providerId, eventId: r.eventId, type: r.type,
      status: r.status, reason: r.reason, tenantId: r.tenantId,
      attemptId: r.attemptId, invoiceId: r.invoiceId,
      providerSessionId: r.providerSessionId,
      amountMinor: r.amountMinor, currency: r.currency,
      signatureValid: r.signatureValid,
      rawBodySha256: r.rawBodySha256, rawBodyBytes: r.rawBodyBytes,
      deliveryCount: r.deliveries.length,
      canReprocess: REPROCESSABLE.includes(r.status) && r.rawBody !== null,
      receivedAt: r.receivedAt, appliedAt: r.appliedAt };
  }

  /* Step 117 main flow: raw receipt -> signature -> dedup claim ->
   * identity/amount match -> one idempotent settlement. Returns an
   * outcome object for every provider-facing result; the route maps
   * httpStatus verbatim. Held/quarantined answer 202 (stored, admin
   * reprocesses — no infinite provider retry); settlement_pending
   * answers 502 so the provider retries the transient failure. */
  async receive({ providerId, rawBody, signatureHeader } = {}) {
    if (!isId(providerId)) fail("VALIDATION_FAILED", { field: "providerId" });
    if (typeof rawBody !== "string" && !Buffer.isBuffer(rawBody))
      fail("RAW_BODY_REQUIRED");
    const rawBuf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, "utf8");

    const provider = this.providers.get(providerId);
    if (!provider) {
      const r = this.#newRecord(providerId, rawBuf, { storeRaw: false });
      r.signatureHeader = signatureHeader ?? null;
      r.reason = "provider_not_configured";
      this.#audit("webhook.rejected", r, { category: r.reason });
      return this.#deliver(r, "provider_not_configured", 404);
    }
    if (!this.#rateHit(this.hits, providerId, this.rateLimit)) {
      this.#audit("webhook.rate_limited", null, { providerId });
      return { httpStatus: 429, outcome: "rate_limited", deduplicated: false, event: null };
    }
    if (rawBuf.length > this.maxBodyBytes) {
      const r = this.#newRecord(providerId, rawBuf, { storeRaw: false });
      r.signatureHeader = signatureHeader ?? null;
      r.reason = "payload_too_large";
      this.#audit("webhook.rejected", r, { category: r.reason });
      return this.#deliver(r, "rejected_too_large", 413);
    }
    if (!provider.enabled) {
      const r = this.#newRecord(providerId, rawBuf);
      r.signatureHeader = signatureHeader ?? null;
      r.reason = "provider_disabled";
      this.#audit("webhook.rejected", r, { category: r.reason });
      return this.#deliver(r, "provider_disabled", 503);
    }

    const verdict = verifySignature({ secrets: provider.secrets, rawBody: rawBuf,
      signatureHeader, toleranceSeconds: provider.toleranceSeconds, nowMs: this.now() });
    if (!verdict.valid) {
      if (!this.#rateHit(this.failedHits, providerId, this.failedSignatureLimit)) {
        this.#audit("webhook.rate_limited", null, { providerId, category: "failed_signature" });
        return { httpStatus: 429, outcome: "rate_limited", deduplicated: false, event: null };
      }
      const r = this.#newRecord(providerId, rawBuf);
      r.signatureHeader = signatureHeader ?? null;
      r.reason = verdict.reason === "stale" ? "timestamp_stale" : "signature_invalid";
      this.#audit("webhook.rejected", r, { category: r.reason });
      return this.#deliver(r,
        verdict.reason === "stale" ? "rejected_stale" : "rejected_signature", 400);
    }

    // Verified. Parse only now; a signed-but-malformed body is stored
    // as a rejection record, never applied, never dedup-claimed.
    let normalized = null;
    try {
      const parsed = JSON.parse(rawBuf.toString("utf8"));
      normalized = provider.parseEvent ? provider.parseEvent(parsed) : defaultParse(parsed);
    } catch { normalized = null; }
    if (!normalized || !isId(normalized.eventId) || typeof normalized.type !== "string") {
      const r = this.#newRecord(providerId, rawBuf);
      r.signatureHeader = signatureHeader ?? null;
      r.signatureValid = true;
      r.reason = "malformed_body";
      this.#audit("webhook.rejected", r, { category: r.reason });
      return this.#deliver(r, "rejected_malformed", 400);
    }

    const key = `${providerId}|${normalized.eventId}`;
    const existing = this.byEventKey.get(key);
    if (existing) {
      if (existing.rawBodySha256 !== sha256(rawBuf)) {
        const r = this.#newRecord(providerId, rawBuf);
        r.signatureHeader = signatureHeader ?? null;
        r.signatureValid = true;
        r.eventId = normalized.eventId; r.type = normalized.type;
        r.status = "quarantined"; r.reason = "event_conflict";
        this.#audit("webhook.quarantined", r, { category: r.reason });
        return this.#deliver(r, "quarantined_conflict", 409);
      }
      // Redelivery: applied/ignored is a duplicate; anything still
      // pending re-runs application (provider retry after 502/202).
      if (["applied", "ignored"].includes(existing.status) || this.inFlight.has(existing.id))
        return this.#deliver(existing, "duplicate", 200);
      return this.#apply(existing);
    }

    // Claim the dedup key synchronously, before any await, so a
    // concurrent redelivery can never apply twice.
    const record = this.#newRecord(providerId, rawBuf);
    record.signatureHeader = signatureHeader ?? null;
    record.signatureValid = true;
    record.eventId = normalized.eventId;
    record.type = normalized.type;
    record.invoiceId = isId(normalized.invoiceId) ? normalized.invoiceId : null;
    record.providerSessionId = isId(normalized.providerSessionId) ? normalized.providerSessionId : null;
    record.attemptId = isId(normalized.attemptId) ? normalized.attemptId : null;
    record.amountMinor = isMinor(normalized.amountMinor) ? normalized.amountMinor : null;
    record.currency = isCurrency(normalized.currency) ? normalized.currency : null;
    record.status = "held"; record.reason = "received";
    this.byEventKey.set(key, record);
    this.#audit("webhook.received", record);
    return this.#apply(record);
  }

  async #apply(record) {
    if (this.inFlight.has(record.id))
      return this.#deliver(record, "duplicate", 200);
    this.inFlight.add(record.id);
    try {
      return await this.#applyInner(record);
    } finally {
      this.inFlight.delete(record.id);
    }
  }

  async #applyInner(record) {
    if (!EVENT_TYPES.includes(record.type)) {
      record.status = "ignored"; record.reason = "unknown_type";
      this.#audit("webhook.ignored", record, { category: record.reason });
      return this.#deliver(record, "ignored_unknown_type", 200);
    }
    if (record.amountMinor === null || record.currency === null ||
        (!record.invoiceId && !record.providerSessionId && !record.attemptId)) {
      record.status = "held"; record.reason = "incomplete";
      this.#audit("webhook.held", record, { category: record.reason });
      return this.#deliver(record, "held_incomplete", 202);
    }
    const attempt = await this.attemptPort.findAttempt({
      providerId: record.providerId, providerSessionId: record.providerSessionId,
      invoiceId: record.invoiceId, attemptId: record.attemptId });
    if (!attempt || attempt.providerId !== record.providerId) {
      record.status = "held"; record.reason = "unmatched";
      this.#audit("webhook.held", record, { category: record.reason });
      return this.#deliver(record, "held_unmatched", 202);
    }
    record.tenantId = attempt.tenantId ?? null;
    record.attemptId = attempt.id;
    record.invoiceId = record.invoiceId ?? attempt.invoiceId;

    const mismatch =
      record.amountMinor !== attempt.amountMinor ? "amount"
      : record.currency !== attempt.currency ? "currency"
      : record.invoiceId !== attempt.invoiceId ? "invoice"
      : record.providerSessionId && attempt.providerSessionId &&
        record.providerSessionId !== attempt.providerSessionId ? "session"
      : null;
    if (mismatch) {
      record.status = "quarantined"; record.reason = `mismatch_${mismatch}`;
      this.#audit("webhook.quarantined", record, { category: record.reason });
      return this.#deliver(record, "quarantined_mismatch", 202);
    }

    if (record.type === "payment.succeeded") return this.#applySuccess(record, attempt);

    // Failure-family outcome.
    const toStatus = record.type.slice("payment.".length);
    if (attempt.status === "verified_paid") {
      // Out-of-order failure after success: paid is never un-paid.
      record.status = "ignored"; record.reason = "out_of_order_after_paid";
      this.#audit("webhook.ignored", record, { category: record.reason });
      return this.#deliver(record, "ignored_out_of_order", 200);
    }
    if (TERMINAL_FAILURE.includes(attempt.status)) {
      record.status = "applied"; record.reason = "already_terminal";
      record.appliedAt = new Date(this.now()).toISOString();
      this.#audit("webhook.applied", record, { category: record.reason });
      return this.#deliver(record, "applied", 200);
    }
    if (!this.attemptPort.transitionAttempt) {
      record.status = "held"; record.reason = "apply_port_missing";
      this.#audit("webhook.held", record, { category: record.reason });
      return this.#deliver(record, "held_incomplete", 202);
    }
    try {
      await this.attemptPort.transitionAttempt({ tenantId: attempt.tenantId,
        attemptId: attempt.id, toStatus, eventId: record.eventId,
        idempotencyKey: `webhook:${record.providerId}:${record.eventId}` });
    } catch {
      record.status = "settlement_pending"; record.reason = "apply_failed";
      this.#audit("webhook.pending", record, { category: record.reason });
      return this.#deliver(record, "settlement_pending", 502);
    }
    record.status = "applied"; record.reason = null;
    record.appliedAt = new Date(this.now()).toISOString();
    this.#audit("webhook.applied", record);
    return this.#deliver(record, "applied", 200);
  }

  async #applySuccess(record, attempt) {
    if (attempt.status === "verified_paid") {
      record.status = "applied"; record.reason = "already_settled";
      record.appliedAt = new Date(this.now()).toISOString();
      this.#audit("webhook.applied", record, { category: record.reason });
      return this.#deliver(record, "applied", 200);
    }
    if (TERMINAL_FAILURE.includes(attempt.status)) {
      // Success after a terminal failure: human review, never auto-settle.
      record.status = "quarantined"; record.reason = "contradiction";
      this.#audit("webhook.quarantined", record, { category: record.reason });
      return this.#deliver(record, "quarantined_contradiction", 202);
    }
    if (!APPLIABLE.includes(attempt.status)) {
      record.status = "held"; record.reason = "attempt_not_appliable";
      this.#audit("webhook.held", record, { category: record.reason });
      return this.#deliver(record, "held_unmatched", 202);
    }
    if (!this.ledgerPort?.postDoubleEntry || !this.invoicePort?.markPaid ||
        !this.attemptPort.transitionAttempt) {
      record.status = "settlement_pending"; record.reason = "settlement_not_configured";
      this.#audit("webhook.pending", record, { category: record.reason });
      return this.#deliver(record, "settlement_pending", 502);
    }
    // Same settlement key as the adapter verify path: ports are
    // idempotent by key (host contract), so webhook + verify, or a
    // provider retry, can never post the ledger twice.
    const key = `attempt:${attempt.id}:settlement`;
    try {
      await this.ledgerPort.postDoubleEntry({ tenantId: attempt.tenantId,
        attemptId: attempt.id, invoiceId: attempt.invoiceId,
        amountMinor: attempt.amountMinor, currency: attempt.currency,
        idempotencyKey: key,
        entries: [
          { account: "provider_clearing", direction: "debit",
            amountMinor: attempt.amountMinor, currency: attempt.currency },
          { account: "invoice_receivable", direction: "credit",
            amountMinor: attempt.amountMinor, currency: attempt.currency },
        ] });
      await this.invoicePort.markPaid({ tenantId: attempt.tenantId,
        invoiceId: attempt.invoiceId, attemptId: attempt.id,
        amountMinor: attempt.amountMinor, currency: attempt.currency,
        idempotencyKey: key });
      await this.attemptPort.transitionAttempt({ tenantId: attempt.tenantId,
        attemptId: attempt.id, toStatus: "verified_paid", eventId: record.eventId,
        idempotencyKey: key });
    } catch {
      record.status = "settlement_pending"; record.reason = "settlement_failed";
      this.#audit("webhook.pending", record, { category: record.reason });
      return this.#deliver(record, "settlement_pending", 502);
    }
    record.status = "applied"; record.reason = null;
    record.appliedAt = new Date(this.now()).toISOString();
    this.#audit("webhook.applied", record);
    return this.#deliver(record, "applied", 200);
  }

  /* ---- Admin surface (platform_admin only; step 118) ---- */
  listEvents({ actor, providerId = null, status = null, limit = 50, beforeSeq = null } = {}) {
    assertAdmin(actor);
    const cap = Math.min(Math.max(Number.isSafeInteger(limit) ? limit : 50, 1), 100);
    const filtered = this.records.filter((r) =>
      (!providerId || r.providerId === providerId) &&
      (!status || r.status === status) &&
      (beforeSeq === null || r.seq < beforeSeq));
    const page = filtered.slice(-cap).reverse();
    return { events: page.map((r) => this.#view(r)), total: filtered.length,
             nextCursor: filtered.length > cap ? page[page.length - 1].seq : null };
  }
  getEvent({ actor, recordId } = {}) {
    assertAdmin(actor);
    const r = this.byId.get(recordId);
    if (!r) fail("EVENT_NOT_FOUND");
    return { ...this.#view(r), deliveries: r.deliveries.map((d) => ({ ...d })) };
  }

  /* Reprocess: re-verify the stored raw body against the CURRENT secret
   * (a rejection from before a rotation can now pass), then re-run
   * match/apply. Applied/ignored is an honest no-op duplicate. */
  async reprocess({ actor, recordId } = {}) {
    assertAdmin(actor);
    const record = this.byId.get(recordId);
    if (!record) fail("EVENT_NOT_FOUND");
    if (["applied", "ignored"].includes(record.status))
      return this.#deliver(record, "duplicate", 200, { reprocessedBy: actor.accountId });
    if (record.rawBody === null) {
      record.reason = record.reason ?? "raw_not_stored";
      return this.#deliver(record, "rejected_too_large", 413, { reprocessedBy: actor.accountId });
    }
    const provider = this.providers.get(record.providerId);
    if (!provider) return this.#deliver(record, "provider_not_configured", 404,
      { reprocessedBy: actor.accountId });
    if (!provider.enabled) return this.#deliver(record, "provider_disabled", 503,
      { reprocessedBy: actor.accountId });

    if (!record.signatureValid) {
      // Timestamp tolerance is not re-applied to a stored receipt: the
      // delivery time was bounded when it arrived; reprocess checks the
      // signature itself against the current secret.
      const verdict = verifySignature({ secrets: provider.secrets,
        rawBody: Buffer.from(record.rawBody, "utf8"),
        signatureHeader: record.signatureHeader ?? null,
        toleranceSeconds: MAX_TOLERANCE_SECONDS, nowMs: record.receivedAtMs ?? this.now() });
      if (!verdict.valid) {
        this.#audit("webhook.reprocess_rejected", record, { actorId: actor.accountId });
        return this.#deliver(record, "rejected_signature", 400,
          { reprocessedBy: actor.accountId });
      }
      let normalized = null;
      try {
        const parsed = JSON.parse(record.rawBody);
        normalized = provider.parseEvent ? provider.parseEvent(parsed) : defaultParse(parsed);
      } catch { normalized = null; }
      if (!normalized || !isId(normalized.eventId)) {
        record.reason = "malformed_body";
        return this.#deliver(record, "rejected_malformed", 400,
          { reprocessedBy: actor.accountId });
      }
      const key = `${record.providerId}|${normalized.eventId}`;
      const existing = this.byEventKey.get(key);
      if (existing && existing.id !== record.id) {
        record.status = "ignored"; record.reason = "duplicate_of_verified";
        record.eventId = normalized.eventId;
        this.#audit("webhook.ignored", record, { category: record.reason, actorId: actor.accountId });
        return this.#deliver(record, "duplicate", 200, { reprocessedBy: actor.accountId });
      }
      record.signatureValid = true;
      record.eventId = normalized.eventId;
      record.type = normalized.type;
      record.invoiceId = isId(normalized.invoiceId) ? normalized.invoiceId : null;
      record.providerSessionId = isId(normalized.providerSessionId) ? normalized.providerSessionId : null;
      record.attemptId = isId(normalized.attemptId) ? normalized.attemptId : null;
      record.amountMinor = isMinor(normalized.amountMinor) ? normalized.amountMinor : null;
      record.currency = isCurrency(normalized.currency) ? normalized.currency : null;
      this.byEventKey.set(key, record);
    }
    this.#audit("webhook.reprocess", record, { actorId: actor.accountId });
    return this.#apply(record);
  }

  counts() {
    const byStatus = {};
    for (const r of this.records) byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
    return { records: this.records.length, verifiedEvents: this.byEventKey.size,
             providers: this.providers.size, audit: this.audit.length, byStatus };
  }
}

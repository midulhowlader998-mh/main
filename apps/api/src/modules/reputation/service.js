import { randomUUID } from "node:crypto";
import { ReputationLedger, verifyChain } from "./ledger.js";
import { EVENT_TYPES, validateEventInput, cleanReason, weightOf } from "./events.js";
import { buildExplanation, assertExplanationViewer, DISPUTE_WINDOW_MS }
  from "./explanation.js";
import { computeScore } from "./score.js";
import { checkAntiGaming } from "./anti-gaming.js";
import { BADGES, qualifyingBadges } from "./badges.js";
import { transitionDispute, SUSPENDING_STATES } from "./disputes.js";
import { defaultPrivacy, validatePrivacy, canView, signCredential,
  CREDENTIAL_ISSUER, CREDENTIAL_AUDIENCE, MAX_CREDENTIAL_TTL_MS } from "./privacy.js";
import { fail } from "./errors.js";

const SYSTEM_ROLES = new Set(["system", "ops", "moderator"]);
const OPS_ROLES = new Set(["system", "ops"]);
// Bookkeeping entries are born only inside moderation/dispute flows;
// accepting them through recordEvent would let a caller forge a
// clearance, rejection or dispute note.
const INTERNAL_ONLY = new Set(["event_cleared", "event_rejected",
  "dispute_opened", "dispute_resolved"]);
// actorRole is enforced whenever the caller supplies it (the
// reputation-owned routes always do). Legacy host wiring that does
// not pass a role yet keeps its HTTP permission gate as the
// boundary; see design doc coordinator follow-ups.
function assertRole(actorRole, allowed, what) {
  if (actorRole !== undefined && !allowed.has(actorRole))
    fail("FORBIDDEN", `${what} requires a ${[...allowed].join("/")} role`);
}

/**
 * Orchestrates ledger + anti-gaming + disputes + badges + privacy.
 * In-memory reference store: replace Maps with the migration tables keeping
 * the same transitions. Parent app owns HTTP/auth and passes actorRole from
 * the authenticated session — never from the request body.
 */
export class ReputationService {
  #disputes = new Map();
  #privacy = new Map();
  #badges = new Map(); // subjectId -> Map(badgeId -> {badgeId, awardedAt, revokedAt})
  #enabled = true;
  #killReason = null;

  constructor({ ledger = new ReputationLedger(), limits, halfLifeDays,
    credentialSecret, now = () => Date.now() } = {}) {
    this.ledger = ledger; this.limits = limits; this.halfLifeDays = halfLifeDays;
    this.credentialSecret = credentialSecret; this.now = now;
  }

  // Kill-switch: stops all writes and credential issuance; reads keep working
  // so surfaces degrade to read-only trust instead of breaking.
  setEnabled(enabled, { by, reason, actorRole } = {}) {
    assertRole(actorRole, OPS_ROLES, "the kill-switch");
    if (!by) fail("INVALID_STATE", "kill-switch changes require an actor");
    if (!enabled && !reason) fail("INVALID_STATE", "disabling requires a reason");
    this.#enabled = Boolean(enabled);
    this.#killReason = enabled ? null : { by, reason, at: new Date(this.now()).toISOString() };
    return this.status();
  }
  status() { return { enabled: this.#enabled, killReason: this.#killReason,
    entries: this.ledger.size, headHash: this.ledger.headHash() }; }
  #assertEnabled() {
    if (!this.#enabled) fail("MODULE_DISABLED", "reputation module is disabled (kill-switch)");
  }

  recordEvent(input, { actorRole = "member", historicalImport = false } = {}) {
    this.#assertEnabled();
    const event = validateEventInput(input, { now: this.now() });
    const def = EVENT_TYPES[event.type];
    if (INTERNAL_ONLY.has(event.type))
      fail("FORBIDDEN",
        `${event.type} is recorded only by the moderation/dispute flow`);
    if (def.system && !SYSTEM_ROLES.has(actorRole))
      fail("FORBIDDEN", `${event.type} can only be recorded by system/ops/moderator`);
    // Server time is authoritative: a backdated event is born outside
    // the 90-day dispute window and evades velocity/ring windows.
    // Historical import is a system-only, explicit act.
    if (input?.createdAt !== undefined &&
        Date.parse(event.createdAt) < this.now() - 5 * 60_000) {
      if (!historicalImport)
        fail("INVALID_EVENT",
          "createdAt is server-assigned; backdating is not accepted");
      if (!OPS_ROLES.has(actorRole))
        fail("FORBIDDEN", "historical import requires a system/ops role");
    }
    if (def.targets) {
      const target = this.ledger.get(event.targetEventId);
      if (!target) fail("NOT_FOUND", "targetEventId does not exist in the ledger");
      if (target.subjectId !== event.subjectId)
        fail("INVALID_EVENT", "targetEventId belongs to a different subject");
      if (event.type === "sanction_lifted" && target.type !== "sanction")
        fail("INVALID_EVENT", "sanction_lifted must target a sanction");
      if (event.type === "event_reversed" && weightOf(target) === 0)
        fail("INVALID_EVENT", "event_reversed must target a scored event");
    }
    // Idempotent retry short-circuits before anti-gaming (which would
    // otherwise see its own first append as a duplicate). The ledger still
    // rejects same-key/different-payload.
    if (this.ledger.findByIdempotencyKey(event.idempotencyKey)) {
      const { entry } = this.ledger.append(event, { now: this.now() });
      return { entry, duplicate: true, flagged: entry.disposition === "flagged" };
    }
    const { flags } = checkAntiGaming(this.ledger.all(), event,
      { now: this.now(), limits: this.limits });
    const { entry, duplicate } = this.ledger.append(event,
      { disposition: flags.length ? "flagged" : "accepted", flags, now: this.now() });
    if (!duplicate) this.refreshBadges(entry.subjectId);
    return { entry, duplicate, flagged: entry.disposition === "flagged" };
  }

  // Moderator verdict on a flagged entry, recorded as a new ledger entry.
  moderateEvent(eventId, { by, decision, reason, actorRole } = {}) {
    this.#assertEnabled();
    assertRole(actorRole, SYSTEM_ROLES, "moderation");
    const target = this.ledger.get(eventId);
    if (!target) fail("NOT_FOUND", "event not found");
    if (by === target.actorId || by === target.subjectId)
      fail("SELF_ADJUDICATION", "a party to the event cannot moderate it");
    if (!["clear", "reject"].includes(decision)) fail("INVALID_STATE", "decision must be clear|reject");
    // Moderation is the review of a flagged entry, once. Rejecting an
    // accepted event goes through dispute/event_reversed, with the
    // safeguards those paths carry.
    if (target.disposition !== "flagged")
      fail("INVALID_STATE", "only a flagged event can be moderated");
    if (this.ledger.all().some((e) => e.targetEventId === eventId &&
        ["event_cleared", "event_rejected", "event_reversed"].includes(e.type)))
      fail("INVALID_STATE", "this event was already moderated");
    if (decision === "reject")
      reason = cleanReason(reason, { field: "rejecting" });
    const { entry } = this.ledger.append({ subjectId: target.subjectId, actorId: by,
      type: decision === "clear" ? "event_cleared" : "event_rejected",
      context: target.context, targetEventId: eventId,
      idempotencyKey: `moderate:${eventId}:${decision}`,
      metadata: reason ? { reason: String(reason).slice(0, 200) } : undefined },
      { now: this.now() });
    this.refreshBadges(target.subjectId);
    return entry;
  }

  #suspendedIds(subjectId) {
    const ids = new Set();
    for (const d of this.#disputes.values())
      if (d.subjectId === subjectId && SUSPENDING_STATES.has(d.state)) ids.add(d.eventId);
    return ids;
  }

  getScore(subjectId, { context } = {}) {
    return { subjectId, ...computeScore(this.ledger.forSubject(subjectId),
      { now: this.now(), halfLifeDays: this.halfLifeDays, context,
        excludedIds: this.#suspendedIds(subjectId) }) };
  }

  /**
   * The subject's own ledger, explained (see explanation.js).
   * Only the subject or ops/moderator/system may read it; another
   * member probing someone else's reasons gets FORBIDDEN.
   */
  getExplanation(subjectId, { viewerId, viewerRole, context } = {}) {
    const privilegedViewer = assertExplanationViewer(subjectId,
      { viewerId, viewerRole });
    return buildExplanation({ subjectId,
      entries: this.ledger.forSubject(subjectId),
      disputes: this.listDisputes(subjectId),
      now: this.now(), halfLifeDays: this.halfLifeDays, context,
      privilegedViewer });
  }

  refreshBadges(subjectId) {
    const score = this.getScore(subjectId);
    const qualifies = new Set(qualifyingBadges(score));
    const held = this.#badges.get(subjectId) ?? new Map();
    for (const badge of BADGES) {
      const record = held.get(badge.id);
      if (qualifies.has(badge.id) && (!record || record.revokedAt))
        held.set(badge.id, { badgeId: badge.id, awardedAt: new Date(this.now()).toISOString(), revokedAt: null });
      else if (!qualifies.has(badge.id) && record && !record.revokedAt && !badge.permanent)
        record.revokedAt = new Date(this.now()).toISOString();
    }
    this.#badges.set(subjectId, held);
    return this.getBadges(subjectId);
  }
  getBadges(subjectId, { includeRevoked = false } = {}) {
    return [...(this.#badges.get(subjectId)?.values() ?? [])]
      .filter((b) => includeRevoked || !b.revokedAt);
  }

  // --- Disputes -----------------------------------------------------------
  openDispute(eventId, { openedBy, reason } = {}) {
    this.#assertEnabled();
    const target = this.ledger.get(eventId);
    if (!target) fail("NOT_FOUND", "event not found");
    if (openedBy !== target.subjectId)
      fail("FORBIDDEN", "only the subject of an event can dispute it");
    if (weightOf(target) === 0)
      fail("INVALID_STATE", "a record-only entry cannot be disputed");
    if (target.disposition === "flagged" &&
        !this.ledger.all().some((e) => e.type === "event_cleared" &&
          e.targetEventId === eventId))
      fail("INVALID_STATE",
        "a flagged event is awaiting moderation and does not count yet");
    // One dispute per event, ever. Opening suspends the event, so
    // open -> withdraw -> reopen (or reopening after a final
    // decision) would let a subject hide a harmful event forever.
    if ([...this.#disputes.values()].some((d) => d.eventId === eventId))
      fail("DUPLICATE_DISPUTE",
        "a dispute already exists for this event; it cannot be disputed again");
    if (this.now() - Date.parse(target.createdAt) > DISPUTE_WINDOW_MS)
      fail("DISPUTE_WINDOW_CLOSED", "events can be disputed within 90 days");
    reason = cleanReason(reason, { field: "a dispute" });
    const dispute = { id: randomUUID(), eventId, subjectId: target.subjectId,
      actorId: target.actorId, openedBy, reason, state: "open", appealedOnce: false,
      history: [Object.freeze({ state: "open", by: openedBy, reason,
        at: new Date(this.now()).toISOString() })] };
    this.#disputes.set(dispute.id, dispute);
    this.#ledgerNote(target, "dispute_opened", openedBy, dispute.id);
    this.refreshBadges(target.subjectId);
    return dispute;
  }

  transitionDispute(disputeId, to, opts = {}) {
    this.#assertEnabled();
    if (["under_review", "upheld", "rejected", "final_upheld",
        "final_rejected"].includes(to))
      assertRole(opts.actorRole, SYSTEM_ROLES, "dispute decisions");
    const dispute = this.#disputes.get(disputeId);
    if (!dispute) fail("NOT_FOUND", "dispute not found");
    transitionDispute(dispute, to, { ...opts, now: this.now() });
    const target = this.ledger.get(dispute.eventId);
    if (["upheld", "rejected", "final_upheld", "final_rejected", "withdrawn"].includes(to))
      this.#ledgerNote(target, "dispute_resolved", opts.by, dispute.id);
    this.refreshBadges(dispute.subjectId);
    return dispute;
  }
  getDispute(id) { return this.#disputes.get(id) ?? null; }
  listDisputes(subjectId) {
    return [...this.#disputes.values()].filter((d) => d.subjectId === subjectId);
  }
  #ledgerNote(target, type, by, disputeId) {
    this.ledger.append({ subjectId: target.subjectId, actorId: by, type,
      context: target.context, targetEventId: target.id,
      idempotencyKey: `${type}:${disputeId}:${this.ledger.size}`,
      metadata: { disputeId } }, { now: this.now() });
  }

  // --- Privacy + portable profile -----------------------------------------
  getPrivacy(subjectId) { return this.#privacy.get(subjectId) ?? defaultPrivacy(); }
  setPrivacy(subjectId, patch, { by } = {}) {
    this.#assertEnabled();
    if (by !== subjectId) fail("FORBIDDEN", "only the subject can change their privacy settings");
    const next = validatePrivacy(patch, this.getPrivacy(subjectId));
    this.#privacy.set(subjectId, next);
    return next;
  }

  /** Aggregate-only public view: score, tier, badges, visible contexts. No actors, no raw events. */
  getPublicProfile(subjectId, viewer = {}) {
    const privacy = this.getPrivacy(subjectId);
    if (!canView(privacy, viewer, subjectId))
      fail("FORBIDDEN", "this reputation profile is not visible to you");
    const score = this.getScore(subjectId);
    const byContext = Object.fromEntries(Object.entries(score.byContext)
      .filter(([c]) => privacy.visibleContexts.includes(c)));
    return { subjectId, score: score.score, tier: score.tier,
      confidence: score.confidence, events: score.events,
      distinctActors: score.distinctActors, byContext,
      badges: privacy.showBadges ? this.getBadges(subjectId).map((b) => b.badgeId) : [] };
  }

  /** Signed portable summary; requires the subject's explicit opt-in. */
  exportCredential(subjectId, { by, ttlMs = 30 * 86_400_000 } = {}) {
    this.#assertEnabled();
    if (by !== subjectId) fail("FORBIDDEN", "only the subject can export their credential");
    if (!this.getPrivacy(subjectId).sharePortableCredential)
      fail("CONSENT_REQUIRED", "enable sharePortableCredential before exporting");
    if (!this.credentialSecret) fail("INVALID_STATE", "credentialSecret is not configured");
    if (!Number.isFinite(ttlMs) || ttlMs <= 0 || ttlMs > MAX_CREDENTIAL_TTL_MS)
      fail("INVALID_CREDENTIAL", "credential ttlMs must be within 90 days (SEC-08)");
    const profile = this.getPublicProfile(subjectId, { viewerId: subjectId });
    const now = this.now();
    return signCredential({ v: 1, iss: CREDENTIAL_ISSUER, aud: CREDENTIAL_AUDIENCE,
      sub: subjectId, score: profile.score,
      tier: profile.tier, confidence: profile.confidence, badges: profile.badges,
      iat: now, exp: now + ttlMs }, this.credentialSecret);
  }

  // Whole-store snapshot in plain records (postgres-store hydrate seam).
  snapshot() {
    return {
      entries: this.ledger.snapshot(),
      disputes: [...this.#disputes.values()].map((d) => structuredClone(d)),
      privacy: [...this.#privacy.entries()].map(([subjectId, p]) =>
        ({ subjectId, ...structuredClone(p) })),
      badges: [...this.#badges.entries()].flatMap(([subjectId, held]) =>
        [...held.values()].map((b) => ({ subjectId, ...b }))),
      enabled: this.#enabled,
      killReason: structuredClone(this.#killReason),
    };
  }
  restoreSnapshot(snapshot) {
    this.ledger.restoreSnapshot(snapshot.entries ?? []);
    this.#disputes = new Map((snapshot.disputes ?? []).map((d) => [d.id, structuredClone(d)]));
    this.#privacy = new Map((snapshot.privacy ?? []).map(({ subjectId, ...p }) => [subjectId, p]));
    this.#badges = new Map();
    for (const { subjectId, ...badge } of snapshot.badges ?? []) {
      if (!this.#badges.has(subjectId)) this.#badges.set(subjectId, new Map());
      this.#badges.get(subjectId).set(badge.badgeId, badge);
    }
    this.#enabled = snapshot.enabled !== false;
    this.#killReason = snapshot.killReason ?? null;
    return this;
  }

  verifyLedger() { return verifyChain(this.ledger.all()); }
}

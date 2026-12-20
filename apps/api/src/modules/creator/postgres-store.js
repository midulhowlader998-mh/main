import { CreatorError } from "./errors.js";
import { CreatorService } from "./service.js";
import { KillSwitch } from "./kill-switch.js";

/**
 * PostgreSQL persistence for Creator over the packages/db adapter port.
 *
 * Host wiring (coordinator-owned):
 *   import { createPostgresAdapter } from ".../packages/db/src/index.js";
 *   const pg = new PostgresCreatorStore(createPostgresAdapter({ env }));
 *   const service = await pg.hydrate();   // CreatorService, state restored
 * Requires migration 0001 applied.
 *
 * Honest scope: CreatorService is synchronous over in-memory Maps, so
 * this adapter is the durable layer beside it, NOT a drop-in store:
 * hydrate() loads a snapshot at boot (including kill-switch flags)
 * and the write methods persist each record in the exact shapes the
 * service produces. Wave 18 Dev3 wired every service mutation
 * through to these writes in the live server
 * (server/money-content-write-through.js); no live PostgreSQL has
 * been exercised by the tests (recording
 * fake pool). Earnings/payout rows remain records/instructions for
 * the parent payment system -- persisting them moves no money, and
 * a payout reaches 'paid' only with the provider confirmation the
 * service and the 0001 CHECKs both require.
 *
 * Isolation: creator_* tables have no tenant_id and no RLS in 0001
 * (rows are owner/profile-scoped by the service), so this adapter
 * must only run on the service connection, never a user-facing one.
 * Paid/members content bodies are loaded by hydrate for server-side
 * state only; no method here returns a body to a viewer -- the
 * service entitlement/membership gate remains the only gate.
 * Follower identities are never listed back to a creator here
 * either; follows exist only inside the whole-store snapshot.
 *
 * DB backstops map to service codes: a taken handle is HANDLE_TAKEN;
 * a replayed earning sourceRef / payout idempotency key returns the
 * original row with duplicate:true (and conflicts when the replay
 * disagrees), exactly as the service dedupes in memory. Money:
 * bigint columns come back from pg as strings; converted with a
 * safe-integer check, never rounded.
 */

const PROFILE_COLS =
  "id, owner_id, handle, display_name, bio, categories, languages, status, " +
  "payout_eligibility, payout_eligibility_ref, payout_eligibility_reason, " +
  "suspended_reason, closed_reason, version, created_at, updated_at";
const TIER_COLS =
  "id, profile_id, name, description, price_minor, currency, interval, " +
  "benefits, status, version, created_at, updated_at";
const CONTENT_COLS =
  "id, profile_id, kind, title, summary, body_ref, body_text, category, " +
  "languages, tags, access, price_minor, currency, tier_id, delivery_mode, " +
  "status, review_status, review_reason, reviewed_by, rejected_at_version, " +
  "takedown_reason, takedown_appeal, publish_at, published_at, version, " +
  "created_at, updated_at";
const FOLLOW_COLS = "follower_id, profile_id, created_at";
const EARNING_COLS =
  "id, profile_id, source_kind, source_ref, content_id, tier_id, gross_minor, " +
  "fee_bps, fee_minor, net_minor, currency, status, available_at, " +
  "reversed_minor, allocated_minor, paid_out_minor, settled_cover_minor, " +
  "reversals, occurred_at, version, created_at, updated_at";
const METHOD_COLS =
  "id, profile_id, kind, destination_ref, label, last4, status, " +
  "verification_ref, rejection_reason, version, created_at, updated_at";
const PAYOUT_COLS =
  "id, profile_id, method_id, amount_minor, currency, idempotency_key, " +
  "status, debit_cover_minor, approved_by, rejected_reason, cancelled_by, " +
  "provider_ref, processing_started_at, confirmation_ref, paid_at, " +
  "failure_reason, provider_failure_ref, version, created_at, updated_at";
const ALLOCATION_COLS =
  "payout_id, earning_id, amount_minor, status, paid_out_minor, debit_cover_minor";
const DEBIT_COLS =
  "id, profile_id, earning_id, amount_minor, currency, reason, reversal_ref, created_at";
const AUDIT_COLS =
  "id, actor_id, action, entity_kind, entity_id, profile_id, detail, created_at";

function iso(value) {
  if (value instanceof Date) return value.toISOString();
  return new Date(value).toISOString();
}
function isoOpt(value) {
  return value === null || value === undefined ? null : iso(value);
}
function num(value, field) {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(n)) {
    throw new Error(`creator ${field} is not a safe integer: ${String(value)}`);
  }
  return n;
}
function numOpt(value, field) {
  return value === null || value === undefined ? null : num(value, field);
}
function json(value) {
  return typeof value === "string" ? JSON.parse(value) : value;
}
const placeholders = (n) =>
  Array.from({ length: n }, (_, i) => `$${i + 1}`).join(",");

function toProfile(r) {
  return {
    id: r.id, ownerId: r.owner_id, handle: r.handle,
    displayName: r.display_name, bio: r.bio ?? null,
    categories: [...(r.categories ?? [])], languages: [...(r.languages ?? [])],
    status: r.status, payoutEligibility: r.payout_eligibility,
    payoutEligibilityRef: r.payout_eligibility_ref ?? null,
    payoutEligibilityReason: r.payout_eligibility_reason ?? null,
    suspendedReason: r.suspended_reason ?? null,
    closedReason: r.closed_reason ?? null,
    version: num(r.version, "version"),
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function profileParams(p) {
  return [p.id, p.ownerId, p.handle, p.displayName, p.bio ?? null,
    [...(p.categories ?? [])], [...(p.languages ?? [])], p.status,
    p.payoutEligibility, p.payoutEligibilityRef ?? null,
    p.payoutEligibilityReason ?? null, p.suspendedReason ?? null,
    p.closedReason ?? null, p.version, p.createdAt, p.updatedAt];
}
function toTier(r) {
  return {
    id: r.id, profileId: r.profile_id, name: r.name,
    description: r.description ?? null,
    priceMinor: num(r.price_minor, "price_minor"), currency: r.currency,
    interval: r.interval, benefits: [...(r.benefits ?? [])], status: r.status,
    version: num(r.version, "version"),
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function tierParams(t) {
  return [t.id, t.profileId, t.name, t.description ?? null, t.priceMinor,
    t.currency, t.interval, [...(t.benefits ?? [])], t.status, t.version,
    t.createdAt, t.updatedAt];
}
function toContent(r) {
  return {
    id: r.id, profileId: r.profile_id, kind: r.kind, title: r.title,
    summary: r.summary ?? null, bodyRef: r.body_ref ?? null,
    bodyText: r.body_text ?? null, category: r.category,
    languages: [...(r.languages ?? [])], tags: [...(r.tags ?? [])],
    access: r.access, priceMinor: numOpt(r.price_minor, "price_minor"),
    currency: r.currency ?? null, tierId: r.tier_id ?? null,
    deliveryMode: r.delivery_mode, status: r.status,
    reviewStatus: r.review_status, reviewReason: r.review_reason ?? null,
    reviewedBy: r.reviewed_by ?? null,
    rejectedAtVersion: numOpt(r.rejected_at_version, "rejected_at_version"),
    takedownReason: r.takedown_reason ?? null,
    takedownAppeal: json(r.takedown_appeal) ?? null,
    publishAt: isoOpt(r.publish_at), publishedAt: isoOpt(r.published_at),
    version: num(r.version, "version"),
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function contentParams(c) {
  return [c.id, c.profileId, c.kind, c.title, c.summary ?? null,
    c.bodyRef ?? null, c.bodyText ?? null, c.category,
    [...(c.languages ?? [])], [...(c.tags ?? [])], c.access,
    c.priceMinor ?? null, c.currency ?? null, c.tierId ?? null,
    c.deliveryMode ?? "digital", c.status, c.reviewStatus,
    c.reviewReason ?? null, c.reviewedBy ?? null,
    c.rejectedAtVersion ?? null, c.takedownReason ?? null,
    c.takedownAppeal ? JSON.stringify(c.takedownAppeal) : null,
    c.publishAt ?? null, c.publishedAt ?? null, c.version,
    c.createdAt, c.updatedAt];
}
function toFollow(r) {
  return { followerId: r.follower_id, profileId: r.profile_id, at: iso(r.created_at) };
}
function toEarning(r) {
  return {
    id: r.id, profileId: r.profile_id, sourceKind: r.source_kind,
    sourceRef: r.source_ref, contentId: r.content_id ?? null,
    tierId: r.tier_id ?? null, grossMinor: num(r.gross_minor, "gross_minor"),
    feeBps: num(r.fee_bps, "fee_bps"), feeMinor: num(r.fee_minor, "fee_minor"),
    netMinor: num(r.net_minor, "net_minor"), currency: r.currency,
    status: r.status, availableAt: iso(r.available_at),
    reversedMinor: num(r.reversed_minor, "reversed_minor"),
    allocatedMinor: num(r.allocated_minor, "allocated_minor"),
    paidOutMinor: num(r.paid_out_minor, "paid_out_minor"),
    settledCoverMinor: num(r.settled_cover_minor, "settled_cover_minor"),
    reversals: json(r.reversals) ?? [], occurredAt: iso(r.occurred_at),
    version: num(r.version, "version"),
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function earningParams(e) {
  return [e.id, e.profileId, e.sourceKind, e.sourceRef, e.contentId ?? null,
    e.tierId ?? null, e.grossMinor, e.feeBps, e.feeMinor, e.netMinor,
    e.currency, e.status, e.availableAt, e.reversedMinor, e.allocatedMinor,
    e.paidOutMinor, e.settledCoverMinor, JSON.stringify(e.reversals ?? []),
    e.occurredAt, e.version, e.createdAt, e.updatedAt];
}
function toMethod(r) {
  return {
    id: r.id, profileId: r.profile_id, kind: r.kind,
    destinationRef: r.destination_ref, label: r.label ?? null,
    last4: r.last4 ?? null, status: r.status,
    verificationRef: r.verification_ref ?? null,
    rejectionReason: r.rejection_reason ?? null,
    version: num(r.version, "version"),
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function methodParams(m) {
  return [m.id, m.profileId, m.kind, m.destinationRef, m.label ?? null,
    m.last4 ?? null, m.status, m.verificationRef ?? null,
    m.rejectionReason ?? null, m.version, m.createdAt, m.updatedAt];
}
function toPayout(r, allocations = []) {
  return {
    id: r.id, profileId: r.profile_id, methodId: r.method_id,
    amountMinor: num(r.amount_minor, "amount_minor"), currency: r.currency,
    idempotencyKey: r.idempotency_key, status: r.status, allocations,
    debitCoverMinor: num(r.debit_cover_minor, "debit_cover_minor"),
    approvedBy: r.approved_by ?? null,
    rejectedReason: r.rejected_reason ?? null,
    cancelledBy: r.cancelled_by ?? null, providerRef: r.provider_ref ?? null,
    processingStartedAt: isoOpt(r.processing_started_at),
    confirmationRef: r.confirmation_ref ?? null, paidAt: isoOpt(r.paid_at),
    failureReason: r.failure_reason ?? null,
    providerFailureRef: r.provider_failure_ref ?? null,
    version: num(r.version, "version"),
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function payoutParams(p) {
  return [p.id, p.profileId, p.methodId, p.amountMinor, p.currency,
    p.idempotencyKey, p.status, p.debitCoverMinor, p.approvedBy ?? null,
    p.rejectedReason ?? null, p.cancelledBy ?? null, p.providerRef ?? null,
    p.processingStartedAt ?? null, p.confirmationRef ?? null,
    p.paidAt ?? null, p.failureReason ?? null, p.providerFailureRef ?? null,
    p.version, p.createdAt, p.updatedAt];
}
function toAllocation(r) {
  const a = {
    earningId: r.earning_id, amountMinor: num(r.amount_minor, "amount_minor"),
    status: r.status,
  };
  if (r.paid_out_minor !== null && r.paid_out_minor !== undefined) {
    a.paidOutMinor = num(r.paid_out_minor, "paid_out_minor");
    a.debitCoverMinor = num(r.debit_cover_minor, "debit_cover_minor");
  }
  return a;
}
function toDebit(r) {
  return {
    id: r.id, profileId: r.profile_id, earningId: r.earning_id,
    amountMinor: num(r.amount_minor, "amount_minor"), currency: r.currency,
    reason: r.reason, reversalRef: r.reversal_ref, at: iso(r.created_at),
  };
}
function toAudit(r) {
  return {
    id: r.id, actorId: r.actor_id, action: r.action,
    entityKind: r.entity_kind, entityId: r.entity_id,
    profileId: r.profile_id ?? null, detail: json(r.detail) ?? {},
    at: iso(r.created_at),
  };
}

function mapDbError(err) {
  if (err instanceof CreatorError) return err;
  const cause = err?.cause ?? err;
  if (cause?.code === "23505") {
    const constraint = String(cause.constraint ?? "");
    if (constraint.includes("handle")) {
      return new CreatorError("HANDLE_TAKEN", "handle is taken (permanent, never recycled)");
    }
    if (constraint.includes("one_live_per_owner")) {
      return new CreatorError("CONFLICT", "owner already has a live creator profile");
    }
    return new CreatorError("CONFLICT",
      `unique constraint violated (${constraint || "unknown"}); re-read and retry`);
  }
  return null;
}

export class PostgresCreatorStore {
  constructor(db) {
    if (!db || typeof db.query !== "function" || typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresCreatorStore needs a packages/db adapter ({ query, transaction })");
    }
    this.db = db;
  }

  async #run(fn) {
    try { return await fn(this.db); }
    catch (err) { throw mapDbError(err) ?? err; }
  }

  /** Generic id-keyed upsert; params[0] is the id column value. */
  async #upsert(q, table, cols, params, conflict = "id") {
    const list = cols.split(", ");
    const sets = list.slice(1).map((c) => `${c} = EXCLUDED.${c}`).join(", ");
    await q.query(
      `INSERT INTO ${table} (${cols}) VALUES (${placeholders(list.length)}) ` +
        `ON CONFLICT (${conflict}) DO UPDATE SET ${sets}`,
      params);
  }

  async upsertProfile(profile) {
    return this.#run(async (q) => {
      await this.#upsert(q, "creator_profiles", PROFILE_COLS, profileParams(profile));
      return structuredClone(profile);
    });
  }

  async upsertTier(tier) {
    return this.#run(async (q) => {
      await this.#upsert(q, "creator_tiers", TIER_COLS, tierParams(tier));
      return structuredClone(tier);
    });
  }

  async upsertContent(content) {
    return this.#run(async (q) => {
      await this.#upsert(q, "creator_contents", CONTENT_COLS, contentParams(content));
      return structuredClone(content);
    });
  }

  /** Idempotent follow; duplicate:true when the row already existed. */
  async insertFollow(follow) {
    return this.#run(async (q) => {
      const { rows } = await q.query(
        `INSERT INTO creator_follows (${FOLLOW_COLS}) VALUES ($1,$2,$3) ` +
          `ON CONFLICT (follower_id, profile_id) DO NOTHING RETURNING ${FOLLOW_COLS}`,
        [follow.followerId, follow.profileId, follow.at]);
      if (rows.length) return { ...toFollow(rows[0]), duplicate: false };
      return { ...follow, duplicate: true };
    });
  }

  async deleteFollow(followerId, profileId) {
    return this.#run(async (q) => {
      const { rows } = await q.query(
        "DELETE FROM creator_follows WHERE follower_id = $1 AND profile_id = $2 " +
          "RETURNING profile_id",
        [followerId, profileId]);
      return rows.length > 0;
    });
  }

  /**
   * Record an earning exactly once per sourceRef. A replay returns
   * the stored row (never double-credits); a replay that disagrees
   * on profile/amount/currency is a CONFLICT, as in the service.
   * Later state changes go through upsertEarning.
   */
  async insertEarning(earning) {
    return this.#run(async (q) => {
      const { rows } = await q.query(
        `INSERT INTO creator_earnings (${EARNING_COLS}) ` +
          `VALUES (${placeholders(22)}) ` +
          `ON CONFLICT (source_ref) DO NOTHING RETURNING ${EARNING_COLS}`,
        earningParams(earning));
      if (rows.length) return { ...toEarning(rows[0]), duplicate: false };
      const existing = await q.query(
        `SELECT ${EARNING_COLS} FROM creator_earnings WHERE source_ref = $1`,
        [earning.sourceRef]);
      const stored = toEarning(existing.rows[0]);
      if (stored.profileId !== earning.profileId ||
          stored.grossMinor !== earning.grossMinor ||
          stored.currency !== earning.currency ||
          stored.sourceKind !== earning.sourceKind) {
        throw new CreatorError("CONFLICT",
          "sourceRef already used for a different earning");
      }
      return { ...stored, duplicate: true };
    });
  }

  async upsertEarning(earning) {
    return this.#run(async (q) => {
      await this.#upsert(q, "creator_earnings", EARNING_COLS, earningParams(earning));
      return structuredClone(earning);
    });
  }

  async upsertMethod(method) {
    return this.#run(async (q) => {
      await this.#upsert(q, "creator_payout_methods", METHOD_COLS, methodParams(method));
      return structuredClone(method);
    });
  }

  /**
   * Persist a payout and its allocation set atomically (allocations
   * removed by the service -- e.g. debit-cover consumption -- are
   * deleted; the rest upserted). Idempotency: a first insert that
   * collides on (profile_id, idempotency_key) returns the original
   * payout with duplicate:true instead of reserving twice.
   */
  async upsertPayout(payout) {
    return this.#run(() => this.db.transaction(async (tx) => {
      const list = PAYOUT_COLS.split(", ");
      const sets = list.slice(1).map((c) => `${c} = EXCLUDED.${c}`).join(", ");
      const { rows } = await tx.query(
        `INSERT INTO creator_payouts (${PAYOUT_COLS}) VALUES (${placeholders(list.length)}) ` +
          `ON CONFLICT (id) DO UPDATE SET ${sets} RETURNING ${PAYOUT_COLS}`,
        payoutParams(payout));
      const allocations = payout.allocations ?? [];
      await tx.query(
        "DELETE FROM creator_payout_allocations WHERE payout_id = $1 " +
          "AND earning_id <> ALL($2::text[])",
        [payout.id, allocations.map((a) => a.earningId)]);
      for (const a of allocations) {
        await tx.query(
          `INSERT INTO creator_payout_allocations (${ALLOCATION_COLS}) ` +
            `VALUES (${placeholders(6)}) ` +
            "ON CONFLICT (payout_id, earning_id) DO UPDATE SET " +
            "amount_minor = EXCLUDED.amount_minor, status = EXCLUDED.status, " +
            "paid_out_minor = EXCLUDED.paid_out_minor, " +
            "debit_cover_minor = EXCLUDED.debit_cover_minor",
          [payout.id, a.earningId, a.amountMinor, a.status,
            a.paidOutMinor ?? null, a.debitCoverMinor ?? null]);
      }
      return toPayout(rows[0], structuredClone(allocations));
    }));
  }

  /** Append-only debit; replaying the same id is a no-op duplicate. */
  async insertDebit(debit) {
    return this.#run(async (q) => {
      const { rows } = await q.query(
        `INSERT INTO creator_debits (${DEBIT_COLS}) VALUES (${placeholders(8)}) ` +
          `ON CONFLICT (id) DO NOTHING RETURNING ${DEBIT_COLS}`,
        [debit.id, debit.profileId, debit.earningId, debit.amountMinor,
          debit.currency, debit.reason, debit.reversalRef, debit.at]);
      if (rows.length) return { ...toDebit(rows[0]), duplicate: false };
      return { ...debit, duplicate: true };
    });
  }

  /** Debits are consumed (shrunk/removed) when a payout settles. */
  async syncDebits(profileId, currency, debits) {
    return this.#run(() => this.db.transaction(async (tx) => {
      await tx.query(
        "DELETE FROM creator_debits WHERE profile_id = $1 AND currency = $2 " +
          "AND id <> ALL($3::text[])",
        [profileId, currency, debits.map((d) => d.id)]);
      for (const d of debits) {
        await this.#upsert(tx, "creator_debits", DEBIT_COLS,
          [d.id, d.profileId, d.earningId, d.amountMinor, d.currency,
            d.reason, d.reversalRef, d.at]);
      }
      return debits.length;
    }));
  }

  async insertAudit(event) {
    return this.#run(async (q) => {
      const { rows } = await q.query(
        `INSERT INTO creator_audit_log (${AUDIT_COLS}) VALUES (${placeholders(8)}) ` +
          "ON CONFLICT (id) DO NOTHING RETURNING id",
        [event.id, event.actorId, event.action, event.entityKind,
          event.entityId, event.profileId ?? null,
          JSON.stringify(event.detail ?? {}), event.at]);
      return rows.length > 0;
    });
  }

  async setKillSwitchFlag(flag, enabled, { by = null, reason = null, at } = {}) {
    return this.#run(async (q) => {
      await q.query(
        "INSERT INTO creator_kill_switch (flag, enabled, changed_by, reason, changed_at) " +
          "VALUES ($1,$2,$3,$4,$5) ON CONFLICT (flag) DO UPDATE SET " +
          "enabled = EXCLUDED.enabled, changed_by = EXCLUDED.changed_by, " +
          "reason = EXCLUDED.reason, changed_at = EXCLUDED.changed_at",
        [flag, Boolean(enabled), by, reason, at ?? new Date().toISOString()]);
    });
  }

  // ---------- snapshot / hydrate ----------

  async loadSnapshot() {
    return this.#run(async (q) => {
      const profiles = await q.query(
        `SELECT ${PROFILE_COLS} FROM creator_profiles ORDER BY created_at, id`);
      const tiers = await q.query(
        `SELECT ${TIER_COLS} FROM creator_tiers ORDER BY created_at, id`);
      const contents = await q.query(
        `SELECT ${CONTENT_COLS} FROM creator_contents ORDER BY created_at, id`);
      const follows = await q.query(
        `SELECT ${FOLLOW_COLS} FROM creator_follows ORDER BY created_at, follower_id, profile_id`);
      const earnings = await q.query(
        `SELECT ${EARNING_COLS} FROM creator_earnings ORDER BY created_at, id`);
      const methods = await q.query(
        `SELECT ${METHOD_COLS} FROM creator_payout_methods ORDER BY created_at, id`);
      const payouts = await q.query(
        `SELECT ${PAYOUT_COLS} FROM creator_payouts ORDER BY created_at, id`);
      const allocations = await q.query(
        `SELECT ${ALLOCATION_COLS} FROM creator_payout_allocations ORDER BY payout_id, earning_id`);
      const debits = await q.query(
        `SELECT ${DEBIT_COLS} FROM creator_debits ORDER BY created_at, id`);
      const audit = await q.query(
        `SELECT ${AUDIT_COLS} FROM creator_audit_log ORDER BY created_at, id`);
      const killSwitch = await q.query(
        "SELECT flag, enabled FROM creator_kill_switch ORDER BY flag");
      const byPayout = new Map(payouts.rows.map((r) => [r.id, []]));
      for (const r of allocations.rows) byPayout.get(r.payout_id)?.push(toAllocation(r));
      return {
        profiles: profiles.rows.map(toProfile),
        tiers: tiers.rows.map(toTier),
        contents: contents.rows.map(toContent),
        follows: follows.rows.map(toFollow),
        earnings: earnings.rows.map(toEarning),
        methods: methods.rows.map(toMethod),
        payouts: payouts.rows.map((r) => toPayout(r, byPayout.get(r.id) ?? [])),
        debits: debits.rows.map(toDebit),
        audit: audit.rows.map(toAudit),
        killSwitchFlags: Object.fromEntries(
          killSwitch.rows.map((r) => [r.flag, Boolean(r.enabled)])),
      };
    });
  }

  /** Load a ready-to-use CreatorService (pass one to fill it instead). */
  async hydrate(service = null, serviceOptions = {}) {
    const snapshot = await this.loadSnapshot();
    const svc = service ?? new CreatorService({
      ...serviceOptions,
      killSwitch: serviceOptions.killSwitch ??
        new KillSwitch({ flags: snapshot.killSwitchFlags }),
    });
    for (const p of snapshot.profiles) svc.profiles.set(p.id, p);
    for (const t of snapshot.tiers) svc.tiers.set(t.id, t);
    for (const c of snapshot.contents) svc.contents.set(c.id, c);
    for (const f of snapshot.follows) {
      svc.follows.set(`${f.followerId}:${f.profileId}`, f);
    }
    for (const e of snapshot.earnings) svc.earnings.set(e.id, e);
    for (const m of snapshot.methods) svc.methods.set(m.id, m);
    for (const p of snapshot.payouts) svc.payouts.set(p.id, p);
    svc.debits.push(...snapshot.debits);
    svc.audit.push(...snapshot.audit);
    return svc;
  }
}

export function createPostgresCreatorStore(db) {
  return new PostgresCreatorStore(db);
}

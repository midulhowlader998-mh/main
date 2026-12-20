import { FreelanceError } from "./errors.js";
import { FreelanceService } from "./service.js";

/**
 * PostgreSQL persistence for Freelance over the packages/db adapter port.
 *
 * Host wiring (coordinator-owned):
 *   import { createPostgresAdapter } from ".../packages/db/src/index.js";
 *   const pg = new PostgresFreelanceStore(createPostgresAdapter({ env }));
 *   const service = await pg.hydrate();      // FreelanceService, state restored
 * Requires migration 0001 applied.
 *
 * Honest scope: FreelanceService is synchronous over in-memory Maps,
 * so this adapter is the durable layer beside it, NOT a drop-in
 * store: hydrate() loads a snapshot at boot and the write methods
 * below persist each record in the exact shapes the service
 * produces. Wave 18 Dev3 wired every service mutation through to
 * these writes in the live server
 * (server/money-content-write-through.js); no live PostgreSQL has
 * been exercised by the tests (recording fake
 * pool). Escrow/ledger rows remain records/instructions for the
 * parent payment system -- persisting them moves no money.
 *
 * Isolation: freelance_* tables have no tenant_id and no RLS in 0001
 * (marketplace rows are party-scoped by the service), so this
 * adapter must only run on the service connection, never a
 * user-facing one. DB backstops map to service codes: one live
 * proposal per (gig, proposer) and one live dispute per milestone
 * and a reused escrow_ref are DUPLICATE, exactly as the service
 * refuses them in memory.
 *
 * Dispute evidence lives in its own table (freelance_dispute_evidence)
 * while the service record embeds evidence[]; hydrate() re-embeds it
 * in insertion order, and insertDispute/insertEvidence write the two
 * shapes. Money: bigint columns come back from pg as strings;
 * converted with a safe-integer check, never rounded.
 */

const GIG_COLS =
  "id, owner_id, kind, title, description, category, skills, languages, " +
  "delivery_mode, amount_minor, currency, delivery_days, revisions_included, " +
  "status, expires_at, published_at, closed_reason, created_at, updated_at";
const PROPOSAL_COLS =
  "id, gig_id, proposer_id, cover_letter, amount_minor, currency, delivery_days, " +
  "revisions_included, milestone_plan, status, rejection_reason, contract_id, " +
  "expires_at, created_at, updated_at";
const CONTRACT_COLS =
  "id, gig_id, proposal_id, client_id, freelancer_id, title, category, " +
  "total_minor, currency, delivery_days, revisions_included, platform_fee_bps, " +
  "status, outcome, cancel_requested_by, cancel_reason, started_at, " +
  "completed_at, cancelled_at, created_at, updated_at";
const MILESTONE_COLS =
  "id, contract_id, seq, title, amount_minor, currency, due_in_days, status, " +
  "escrow_ref, funded_at, started_at, deliverable_note, deliverable_url, " +
  "deliverable_file_ref, submitted_at, submission_count, revision_count, " +
  "revision_reason, approved_at, auto_approved, released_gross_minor, " +
  "refunded_minor, created_at, updated_at";
const DISPUTE_COLS =
  "id, contract_id, milestone_id, opened_by, reason, description, status, " +
  "milestone_status_before, outcome, freelancer_share_bps, resolution, " +
  "resolved_by, resolved_at, created_at, updated_at";
const EVIDENCE_COLS = "id, dispute_id, submitted_by, note, url, file_ref, created_at";
const LEDGER_COLS =
  "id, type, status, contract_id, milestone_id, dispute_id, party_id, " +
  "amount_minor, currency, detail, created_at";
const AUDIT_COLS = "id, actor_id, action, entity_kind, entity_id, detail, created_at";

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
    throw new Error(`freelance ${field} is not a safe integer: ${String(value)}`);
  }
  return n;
}
function numOpt(value, field) {
  return value === null || value === undefined ? null : num(value, field);
}
function json(value) {
  return typeof value === "string" ? JSON.parse(value) : value;
}

function toGig(r) {
  return {
    id: r.id, ownerId: r.owner_id, kind: r.kind, title: r.title,
    description: r.description, category: r.category,
    skills: [...(r.skills ?? [])], languages: [...(r.languages ?? [])],
    deliveryMode: r.delivery_mode, amountMinor: num(r.amount_minor, "amount_minor"),
    currency: r.currency, deliveryDays: num(r.delivery_days, "delivery_days"),
    revisionsIncluded: num(r.revisions_included, "revisions_included"),
    expiresAt: isoOpt(r.expires_at), status: r.status,
    publishedAt: isoOpt(r.published_at), closedReason: r.closed_reason ?? null,
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function gigParams(g) {
  return [g.id, g.ownerId, g.kind, g.title, g.description, g.category,
    [...g.skills], [...g.languages], g.deliveryMode, g.amountMinor, g.currency,
    g.deliveryDays, g.revisionsIncluded, g.status, g.expiresAt, g.publishedAt,
    g.closedReason, g.createdAt, g.updatedAt];
}
function toProposal(r) {
  return {
    id: r.id, gigId: r.gig_id, proposerId: r.proposer_id, coverLetter: r.cover_letter,
    amountMinor: num(r.amount_minor, "amount_minor"), currency: r.currency,
    deliveryDays: num(r.delivery_days, "delivery_days"),
    revisionsIncluded: num(r.revisions_included, "revisions_included"),
    milestonePlan: (json(r.milestone_plan) ?? []).map((m) => ({
      seq: num(m.seq, "milestone_plan.seq"), title: m.title,
      amountMinor: num(m.amountMinor, "milestone_plan.amountMinor"),
      dueInDays: m.dueInDays === null || m.dueInDays === undefined
        ? null : num(m.dueInDays, "milestone_plan.dueInDays"),
    })),
    status: r.status, rejectionReason: r.rejection_reason ?? null,
    contractId: r.contract_id ?? null, expiresAt: iso(r.expires_at),
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function proposalParams(p) {
  return [p.id, p.gigId, p.proposerId, p.coverLetter, p.amountMinor, p.currency,
    p.deliveryDays, p.revisionsIncluded, JSON.stringify(p.milestonePlan), p.status,
    p.rejectionReason, p.contractId, p.expiresAt, p.createdAt, p.updatedAt];
}
function toContract(r) {
  return {
    id: r.id, gigId: r.gig_id, proposalId: r.proposal_id, clientId: r.client_id,
    freelancerId: r.freelancer_id, title: r.title, category: r.category,
    totalMinor: num(r.total_minor, "total_minor"), currency: r.currency,
    deliveryDays: num(r.delivery_days, "delivery_days"),
    revisionsIncluded: num(r.revisions_included, "revisions_included"),
    platformFeeBps: num(r.platform_fee_bps, "platform_fee_bps"), status: r.status,
    outcome: r.outcome ?? null, cancelRequestedBy: r.cancel_requested_by ?? null,
    cancelReason: r.cancel_reason ?? null, startedAt: iso(r.started_at),
    completedAt: isoOpt(r.completed_at), cancelledAt: isoOpt(r.cancelled_at),
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function contractParams(c) {
  return [c.id, c.gigId, c.proposalId, c.clientId, c.freelancerId, c.title, c.category,
    c.totalMinor, c.currency, c.deliveryDays, c.revisionsIncluded, c.platformFeeBps,
    c.status, c.outcome, c.cancelRequestedBy, c.cancelReason, c.startedAt,
    c.completedAt, c.cancelledAt, c.createdAt, c.updatedAt];
}
function toMilestone(r) {
  return {
    id: r.id, contractId: r.contract_id, seq: num(r.seq, "seq"), title: r.title,
    amountMinor: num(r.amount_minor, "amount_minor"), currency: r.currency,
    dueInDays: numOpt(r.due_in_days, "due_in_days"), status: r.status,
    escrowRef: r.escrow_ref ?? null, fundedAt: isoOpt(r.funded_at),
    startedAt: isoOpt(r.started_at), deliverableNote: r.deliverable_note ?? null,
    deliverableUrl: r.deliverable_url ?? null,
    deliverableFileRef: r.deliverable_file_ref ?? null,
    submittedAt: isoOpt(r.submitted_at),
    submissionCount: num(r.submission_count, "submission_count"),
    revisionCount: num(r.revision_count, "revision_count"),
    revisionReason: r.revision_reason ?? null, approvedAt: isoOpt(r.approved_at),
    autoApproved: Boolean(r.auto_approved),
    releasedGrossMinor: num(r.released_gross_minor, "released_gross_minor"),
    refundedMinor: num(r.refunded_minor, "refunded_minor"),
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function milestoneParams(m) {
  return [m.id, m.contractId, m.seq, m.title, m.amountMinor, m.currency, m.dueInDays,
    m.status, m.escrowRef, m.fundedAt, m.startedAt, m.deliverableNote,
    m.deliverableUrl, m.deliverableFileRef, m.submittedAt, m.submissionCount,
    m.revisionCount, m.revisionReason, m.approvedAt, m.autoApproved,
    m.releasedGrossMinor, m.refundedMinor, m.createdAt, m.updatedAt];
}
function toDispute(r, evidence = []) {
  return {
    id: r.id, contractId: r.contract_id, milestoneId: r.milestone_id,
    openedBy: r.opened_by, reason: r.reason, description: r.description,
    status: r.status, evidence,
    milestoneStatusBefore: r.milestone_status_before, outcome: r.outcome ?? null,
    freelancerShareBps: numOpt(r.freelancer_share_bps, "freelancer_share_bps"),
    resolution: json(r.resolution) ?? null, resolvedBy: r.resolved_by ?? null,
    resolvedAt: isoOpt(r.resolved_at),
    createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}
function disputeParams(d) {
  return [d.id, d.contractId, d.milestoneId, d.openedBy, d.reason, d.description,
    d.status, d.milestoneStatusBefore, d.outcome, d.freelancerShareBps,
    d.resolution ? JSON.stringify(d.resolution) : null, d.resolvedBy, d.resolvedAt,
    d.createdAt, d.updatedAt];
}
function toEvidence(r) {
  return {
    id: r.id, by: r.submitted_by, note: r.note, url: r.url ?? null,
    fileRef: r.file_ref ?? null, at: iso(r.created_at),
  };
}
function toLedger(r) {
  return {
    id: r.id, type: r.type, status: r.status, contractId: r.contract_id,
    milestoneId: r.milestone_id ?? null, disputeId: r.dispute_id ?? null,
    partyId: r.party_id, amountMinor: num(r.amount_minor, "amount_minor"),
    currency: r.currency, detail: json(r.detail) ?? {}, at: iso(r.created_at),
  };
}
function toAudit(r) {
  return {
    id: r.id, actorId: r.actor_id, action: r.action, entityKind: r.entity_kind,
    entityId: r.entity_id, detail: json(r.detail) ?? {}, at: iso(r.created_at),
  };
}

function pgCause(err) {
  return err?.cause ?? err;
}

/** Map DB backstop violations to freelance errors; null = propagate. */
function mapDbError(err) {
  const cause = pgCause(err);
  const constraint = String(cause?.constraint ?? "");
  if (cause?.code === "23505") {
    if (constraint.includes("proposals_one_live")) {
      return new FreelanceError("DUPLICATE",
        "proposer already has a submitted proposal on this gig; update or withdraw it first");
    }
    if (constraint.includes("disputes_one_live")) {
      return new FreelanceError("DUPLICATE",
        "a live dispute already exists for this milestone");
    }
    if (constraint.includes("escrow_ref")) {
      return new FreelanceError("DUPLICATE",
        "escrowRef is already recorded on another milestone");
    }
    if (constraint.includes("milestones") && constraint.includes("seq")) {
      return new FreelanceError("DUPLICATE",
        "a milestone with this seq already exists on the contract");
    }
    if (constraint.includes("proposal_id")) {
      return new FreelanceError("DUPLICATE",
        "a contract already exists for this proposal");
    }
  }
  return null;
}

export class PostgresFreelanceStore {
  constructor(db) {
    if (!db || typeof db.query !== "function" || typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresFreelanceStore needs a packages/db adapter ({ query, transaction })");
    }
    this.db = db;
  }

  async #run(fn) {
    try {
      return await fn(this.db);
    } catch (err) {
      throw mapDbError(err) ?? err;
    }
  }

  // ---------- gigs / proposals ----------

  async insertGig(gig) {
    const { rows } = await this.#run((q) => q.query(
      `INSERT INTO freelance_gigs (${GIG_COLS}) ` +
        "VALUES ($1,$2,$3,$4,$5,$6,$7::text[],$8::text[],$9,$10,$11,$12,$13,$14,$15," +
        `$16,$17,$18,$19) RETURNING ${GIG_COLS}`,
      gigParams(gig)));
    return toGig(rows[0]);
  }

  async updateGig(gig) {
    const { rows } = await this.#run((q) => q.query(
      "UPDATE freelance_gigs SET owner_id = $2, kind = $3, title = $4, " +
        "description = $5, category = $6, skills = $7::text[], languages = $8::text[], " +
        "delivery_mode = $9, amount_minor = $10, currency = $11, delivery_days = $12, " +
        "revisions_included = $13, status = $14, expires_at = $15, published_at = $16, " +
        "closed_reason = $17, created_at = $18, updated_at = $19 " +
        "WHERE id = $1 RETURNING id",
      gigParams(gig)));
    return rows.length > 0;
  }

  async insertProposal(proposal) {
    const { rows } = await this.#run((q) => q.query(
      `INSERT INTO freelance_proposals (${PROPOSAL_COLS}) ` +
        "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13,$14,$15) " +
        `RETURNING ${PROPOSAL_COLS}`,
      proposalParams(proposal)));
    return toProposal(rows[0]);
  }

  async updateProposal(proposal) {
    const { rows } = await this.#run((q) => q.query(
      "UPDATE freelance_proposals SET gig_id = $2, proposer_id = $3, " +
        "cover_letter = $4, amount_minor = $5, currency = $6, delivery_days = $7, " +
        "revisions_included = $8, milestone_plan = $9::jsonb, status = $10, " +
        "rejection_reason = $11, contract_id = $12, expires_at = $13, " +
        "created_at = $14, updated_at = $15 WHERE id = $1 RETURNING id",
      proposalParams(proposal)));
    return rows.length > 0;
  }

  // ---------- contracts / milestones ----------

  async insertContract(contract) {
    const { rows } = await this.#run((q) => q.query(
      `INSERT INTO freelance_contracts (${CONTRACT_COLS}) ` +
        "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19," +
        `$20,$21) RETURNING ${CONTRACT_COLS}`,
      contractParams(contract)));
    return toContract(rows[0]);
  }

  async updateContract(contract) {
    const { rows } = await this.#run((q) => q.query(
      "UPDATE freelance_contracts SET gig_id = $2, proposal_id = $3, client_id = $4, " +
        "freelancer_id = $5, title = $6, category = $7, total_minor = $8, " +
        "currency = $9, delivery_days = $10, revisions_included = $11, " +
        "platform_fee_bps = $12, status = $13, outcome = $14, " +
        "cancel_requested_by = $15, cancel_reason = $16, started_at = $17, " +
        "completed_at = $18, cancelled_at = $19, created_at = $20, updated_at = $21 " +
        "WHERE id = $1 RETURNING id",
      contractParams(contract)));
    return rows.length > 0;
  }

  async insertMilestone(milestone) {
    const { rows } = await this.#run((q) => q.query(
      `INSERT INTO freelance_milestones (${MILESTONE_COLS}) ` +
        "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19," +
        `$20,$21,$22,$23,$24) RETURNING ${MILESTONE_COLS}`,
      milestoneParams(milestone)));
    return toMilestone(rows[0]);
  }

  async updateMilestone(milestone) {
    const { rows } = await this.#run((q) => q.query(
      "UPDATE freelance_milestones SET contract_id = $2, seq = $3, title = $4, " +
        "amount_minor = $5, currency = $6, due_in_days = $7, status = $8, " +
        "escrow_ref = $9, funded_at = $10, started_at = $11, deliverable_note = $12, " +
        "deliverable_url = $13, deliverable_file_ref = $14, submitted_at = $15, " +
        "submission_count = $16, revision_count = $17, revision_reason = $18, " +
        "approved_at = $19, auto_approved = $20, released_gross_minor = $21, " +
        "refunded_minor = $22, created_at = $23, updated_at = $24 " +
        "WHERE id = $1 RETURNING id",
      milestoneParams(milestone)));
    return rows.length > 0;
  }

  // ---------- disputes / evidence ----------

  /** Insert the dispute row plus any embedded evidence, atomically. */
  async insertDispute(dispute) {
    return this.#run((q) => q.transaction(async (tx) => {
      const { rows } = await tx.query(
        `INSERT INTO freelance_disputes (${DISPUTE_COLS}) ` +
          "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14,$15) " +
          `RETURNING ${DISPUTE_COLS}`,
        disputeParams(dispute));
      const evidence = [];
      for (const item of dispute.evidence ?? []) {
        evidence.push(await this.#insertEvidence(tx, dispute.id, item));
      }
      return toDispute(rows[0], evidence);
    }));
  }

  async updateDispute(dispute) {
    const { rows } = await this.#run((q) => q.query(
      "UPDATE freelance_disputes SET contract_id = $2, milestone_id = $3, " +
        "opened_by = $4, reason = $5, description = $6, status = $7, " +
        "milestone_status_before = $8, outcome = $9, freelancer_share_bps = $10, " +
        "resolution = $11::jsonb, resolved_by = $12, resolved_at = $13, " +
        "created_at = $14, updated_at = $15 WHERE id = $1 RETURNING id",
      disputeParams(dispute)));
    return rows.length > 0;
  }

  async #insertEvidence(q, disputeId, item) {
    const { rows } = await q.query(
      `INSERT INTO freelance_dispute_evidence (${EVIDENCE_COLS}) ` +
        `VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING ${EVIDENCE_COLS}`,
      [item.id, disputeId, item.by, item.note, item.url, item.fileRef, item.at]);
    return toEvidence(rows[0]);
  }

  async insertEvidence(disputeId, item) {
    return this.#run((q) => this.#insertEvidence(q, disputeId, item));
  }

  // ---------- ledger / audit (append-only) ----------

  async appendLedger(entry) {
    const { rows } = await this.#run((q) => q.query(
      `INSERT INTO freelance_ledger_entries (${LEDGER_COLS}) ` +
        "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11) " +
        `RETURNING ${LEDGER_COLS}`,
      [entry.id, entry.type, entry.status, entry.contractId, entry.milestoneId,
        entry.disputeId, entry.partyId, entry.amountMinor, entry.currency,
        JSON.stringify(entry.detail ?? {}), entry.at]));
    return toLedger(rows[0]);
  }

  async appendAudit(event) {
    await this.#run((q) => q.query(
      "INSERT INTO freelance_audit_log (id, actor_id, action, entity_kind, entity_id, " +
        "detail, created_at) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)",
      [event.id, event.actorId, event.action, event.entityKind, event.entityId,
        JSON.stringify(event.detail ?? {}), event.at]));
  }

  // ---------- kill switch (Wave 18 write-through) ----------
  async setKillSwitchFlag(record) {
    await this.#run((q) => q.query(
      "INSERT INTO freelance_kill_switch " +
        "(flag, enabled, changed_by, reason, changed_at) VALUES ($1,$2,$3,$4,$5) " +
        "ON CONFLICT (flag) DO UPDATE SET enabled = EXCLUDED.enabled, " +
        "changed_by = EXCLUDED.changed_by, reason = EXCLUDED.reason, " +
        "changed_at = EXCLUDED.changed_at",
      [record.flag, Boolean(record.value), record.by,
        record.reason ?? null, record.at]));
    return { ...record };
  }

  // ---------- snapshot / hydrate ----------

  /** Whole-store snapshot in FreelanceService Map shapes, evidence re-embedded. */
  async loadSnapshot() {
    return this.#run(async (q) => {
      const gigs = await q.query(
        `SELECT ${GIG_COLS} FROM freelance_gigs ORDER BY created_at, id`);
      const proposals = await q.query(
        `SELECT ${PROPOSAL_COLS} FROM freelance_proposals ORDER BY created_at, id`);
      const contracts = await q.query(
        `SELECT ${CONTRACT_COLS} FROM freelance_contracts ORDER BY created_at, id`);
      const milestones = await q.query(
        `SELECT ${MILESTONE_COLS} FROM freelance_milestones ORDER BY contract_id, seq`);
      const disputes = await q.query(
        `SELECT ${DISPUTE_COLS} FROM freelance_disputes ORDER BY created_at, id`);
      const evidence = await q.query(
        `SELECT ${EVIDENCE_COLS} FROM freelance_dispute_evidence ` +
          "ORDER BY dispute_id, created_at, id");
      const ledger = await q.query(
        `SELECT ${LEDGER_COLS} FROM freelance_ledger_entries ORDER BY created_at, id`);
      const audit = await q.query(
        `SELECT ${AUDIT_COLS} FROM freelance_audit_log ORDER BY created_at, id`);
      const killSwitch = await q.query(
        "SELECT flag, enabled, changed_by, reason, changed_at " +
          "FROM freelance_kill_switch ORDER BY flag");
      const evidenceByDispute = new Map();
      for (const row of evidence.rows) {
        const list = evidenceByDispute.get(row.dispute_id) ?? [];
        list.push(toEvidence(row));
        evidenceByDispute.set(row.dispute_id, list);
      }
      return {
        gigs: gigs.rows.map(toGig), proposals: proposals.rows.map(toProposal),
        contracts: contracts.rows.map(toContract),
        milestones: milestones.rows.map(toMilestone),
        disputes: disputes.rows.map((r) => toDispute(r, evidenceByDispute.get(r.id) ?? [])),
        ledger: ledger.rows.map(toLedger), audit: audit.rows.map(toAudit),
        killSwitchFlags: Object.fromEntries(
          killSwitch.rows.map((r) => [r.flag, r.enabled])),
      };
    });
  }

  /** Load a ready-to-use FreelanceService (pass one to fill it instead). */
  async hydrate(service = new FreelanceService()) {
    const snapshot = await this.loadSnapshot();
    for (const g of snapshot.gigs) service.gigs.set(g.id, g);
    for (const p of snapshot.proposals) service.proposals.set(p.id, p);
    for (const c of snapshot.contracts) service.contracts.set(c.id, c);
    for (const m of snapshot.milestones) service.milestones.set(m.id, m);
    for (const d of snapshot.disputes) service.disputes.set(d.id, d);
    service.ledger.push(...snapshot.ledger);
    service.audit.push(...snapshot.audit);
    for (const [flag, value] of Object.entries(snapshot.killSwitchFlags)) {
      if (flag in service.killSwitch.flags) {
        service.killSwitch.flags[flag] = value;
      }
    }
    return service;
  }
}

export function createPostgresFreelanceStore(db) {
  return new PostgresFreelanceStore(db);
}

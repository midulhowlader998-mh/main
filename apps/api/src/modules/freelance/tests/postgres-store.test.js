import { test } from "node:test";
import assert from "node:assert/strict";
// Real packages/db adapter over a recording fake pool: transaction
// framing and DbError wrapping are genuine, only the server is
// scripted. No live PostgreSQL is claimed.
import { createPostgresAdapter } from "../../../../../../packages/db/src/index.js";
import { PostgresFreelanceStore } from "../postgres-store.js";

function fakeStore(script) {
  const calls = [];
  const queue = [...script];
  async function query(text, params = []) {
    calls.push({ sql: text, params });
    if (["BEGIN", "COMMIT", "ROLLBACK"].includes(text.trim())) {
      return { rows: [], rowCount: 0 };
    }
    const entry = queue.shift();
    assert.ok(entry, `unscripted statement: ${text}`);
    assert.ok(text.includes(entry.match),
      `expected statement containing ${JSON.stringify(entry.match)}, got: ${text}`);
    if (entry.error) throw entry.error;
    return { rows: entry.rows ?? [], rowCount: (entry.rows ?? []).length };
  }
  const pool = {
    query,
    async connect() { return { query, release() {} }; },
    async end() {},
  };
  return { store: new PostgresFreelanceStore(createPostgresAdapter({ pool })), calls, queue };
}

const pgError = (code, constraint) =>
  Object.assign(new Error(`duplicate key ${constraint}`), { code, constraint });

const NOW = "2026-12-20T00:00:00.000Z";
const gig = {
  id: "gig_1", ownerId: "free_1", kind: "service", title: "Logo design service",
  description: "Digital logo design with source files included.",
  category: "logo-and-branding", skills: ["logo", "branding"], languages: ["bn", "en"],
  deliveryMode: "digital", amountMinor: 500000, currency: "BDT", deliveryDays: 7,
  revisionsIncluded: 2, expiresAt: null, status: "published", publishedAt: NOW,
  closedReason: null, createdAt: NOW, updatedAt: NOW,
};
const gigRow = {
  id: "gig_1", owner_id: "free_1", kind: "service", title: "Logo design service",
  description: "Digital logo design with source files included.",
  category: "logo-and-branding", skills: ["logo", "branding"], languages: ["bn", "en"],
  delivery_mode: "digital", amount_minor: "500000", currency: "BDT",
  delivery_days: 7, revisions_included: 2, status: "published", expires_at: null,
  published_at: new Date(NOW), closed_reason: null, created_at: NOW, updated_at: NOW,
};
const milestonePlan = [
  { seq: 1, title: "Concepts", amountMinor: 200000, dueInDays: 3 },
  { seq: 2, title: "Final files", amountMinor: 300000, dueInDays: null },
];
const proposal = {
  id: "proposal_1", gigId: "gig_1", proposerId: "client_1",
  coverLetter: "I need a logo for my new digital shop please.",
  amountMinor: 500000, currency: "BDT", deliveryDays: 7, revisionsIncluded: 2,
  milestonePlan, status: "accepted", rejectionReason: null, contractId: "contract_1",
  expiresAt: "2027-01-19T00:00:00.000Z", createdAt: NOW, updatedAt: NOW,
};
const proposalRow = {
  id: "proposal_1", gig_id: "gig_1", proposer_id: "client_1",
  cover_letter: "I need a logo for my new digital shop please.",
  amount_minor: "500000", currency: "BDT", delivery_days: 7, revisions_included: 2,
  milestone_plan: milestonePlan, status: "accepted", rejection_reason: null,
  contract_id: "contract_1", expires_at: "2027-01-19T00:00:00.000Z",
  created_at: NOW, updated_at: NOW,
};
const contract = {
  id: "contract_1", gigId: "gig_1", proposalId: "proposal_1", clientId: "client_1",
  freelancerId: "free_1", title: "Logo design service", category: "logo-and-branding",
  totalMinor: 500000, currency: "BDT", deliveryDays: 7, revisionsIncluded: 2,
  platformFeeBps: 1000, status: "active", outcome: null, cancelRequestedBy: null,
  cancelReason: null, startedAt: NOW, completedAt: null, cancelledAt: null,
  createdAt: NOW, updatedAt: NOW,
};
const contractRow = {
  id: "contract_1", gig_id: "gig_1", proposal_id: "proposal_1", client_id: "client_1",
  freelancer_id: "free_1", title: "Logo design service", category: "logo-and-branding",
  total_minor: "500000", currency: "BDT", delivery_days: 7, revisions_included: 2,
  platform_fee_bps: 1000, status: "active", outcome: null, cancel_requested_by: null,
  cancel_reason: null, started_at: NOW, completed_at: null, cancelled_at: null,
  created_at: NOW, updated_at: NOW,
};
const milestone = {
  id: "milestone_1", contractId: "contract_1", seq: 1, title: "Concepts",
  amountMinor: 200000, currency: "BDT", dueInDays: 3, status: "funded",
  escrowRef: "esc_1", fundedAt: NOW, startedAt: null, deliverableNote: null,
  deliverableUrl: null, deliverableFileRef: null, submittedAt: null,
  submissionCount: 0, revisionCount: 0, revisionReason: null, approvedAt: null,
  autoApproved: false, releasedGrossMinor: 0, refundedMinor: 0,
  createdAt: NOW, updatedAt: NOW,
};
const milestoneRow = {
  id: "milestone_1", contract_id: "contract_1", seq: 1, title: "Concepts",
  amount_minor: "200000", currency: "BDT", due_in_days: 3, status: "funded",
  escrow_ref: "esc_1", funded_at: NOW, started_at: null, deliverable_note: null,
  deliverable_url: null, deliverable_file_ref: null, submitted_at: null,
  submission_count: 0, revision_count: 0, revision_reason: null, approved_at: null,
  auto_approved: false, released_gross_minor: "0", refunded_minor: "0",
  created_at: NOW, updated_at: NOW,
};
const evidenceItem = {
  id: "evidence_1", by: "client_1", note: "No files received yet.",
  url: null, fileRef: null, at: NOW,
};
const evidenceRow = {
  id: "evidence_1", dispute_id: "dispute_1", submitted_by: "client_1",
  note: "No files received yet.", url: null, file_ref: null, created_at: NOW,
};
const dispute = {
  id: "dispute_1", contractId: "contract_1", milestoneId: "milestone_1",
  openedBy: "client_1", reason: "work_not_delivered",
  description: "The milestone deadline passed with no delivery at all.",
  status: "open", evidence: [evidenceItem], milestoneStatusBefore: "funded",
  outcome: null, freelancerShareBps: null, resolution: null, resolvedBy: null,
  resolvedAt: null, createdAt: NOW, updatedAt: NOW,
};
const disputeRow = {
  id: "dispute_1", contract_id: "contract_1", milestone_id: "milestone_1",
  opened_by: "client_1", reason: "work_not_delivered",
  description: "The milestone deadline passed with no delivery at all.",
  status: "open", milestone_status_before: "funded", outcome: null,
  freelancer_share_bps: null, resolution: null, resolved_by: null, resolved_at: null,
  created_at: NOW, updated_at: NOW,
};
const ledgerEntry = {
  id: "ledger_1", type: "milestone_release", status: "recorded",
  contractId: "contract_1", milestoneId: "milestone_1", disputeId: null,
  partyId: "free_1", amountMinor: 180000, currency: "BDT",
  detail: { grossMinor: 200000, feeMinor: 20000, feeBps: 1000, autoApproved: false },
  at: NOW,
};
const ledgerRow = {
  id: "ledger_1", type: "milestone_release", status: "recorded",
  contract_id: "contract_1", milestone_id: "milestone_1", dispute_id: null,
  party_id: "free_1", amount_minor: "180000", currency: "BDT",
  detail: ledgerEntry.detail, created_at: NOW,
};

test("constructor refuses a missing packages/db adapter", () => {
  assert.throws(() => new PostgresFreelanceStore(null), TypeError);
  assert.throws(() => new PostgresFreelanceStore({}), TypeError);
});

test("gig/proposal/contract/milestone/ledger round-trip exact shapes", async () => {
  const { store, queue } = fakeStore([
    { match: "INSERT INTO freelance_gigs", rows: [gigRow] },
    { match: "UPDATE freelance_gigs", rows: [{ id: "gig_1" }] },
    { match: "INSERT INTO freelance_proposals", rows: [proposalRow] },
    { match: "UPDATE freelance_proposals", rows: [] },
    { match: "INSERT INTO freelance_contracts", rows: [contractRow] },
    { match: "UPDATE freelance_contracts", rows: [{ id: "contract_1" }] },
    { match: "INSERT INTO freelance_milestones", rows: [milestoneRow] },
    { match: "UPDATE freelance_milestones", rows: [{ id: "milestone_1" }] },
    { match: "INSERT INTO freelance_ledger_entries", rows: [ledgerRow] },
    { match: "INSERT INTO freelance_audit_log" },
  ]);
  assert.deepEqual(await store.insertGig(gig), gig);
  assert.equal(await store.updateGig(gig), true);
  assert.deepEqual(await store.insertProposal(proposal), proposal);
  assert.equal(await store.updateProposal(proposal), false);
  assert.deepEqual(await store.insertContract(contract), contract);
  assert.equal(await store.updateContract(contract), true);
  assert.deepEqual(await store.insertMilestone(milestone), milestone);
  assert.equal(await store.updateMilestone(milestone), true);
  assert.deepEqual(await store.appendLedger(ledgerEntry), ledgerEntry);
  await store.appendAudit({ id: "audit_1", actorId: "client_1",
    action: "contract.created", entityKind: "contract", entityId: "contract_1",
    detail: { totalMinor: 500000 }, at: NOW });
  assert.equal(queue.length, 0);
});

test("insertDispute writes dispute + embedded evidence in one transaction", async () => {
  const { store, calls, queue } = fakeStore([
    { match: "INSERT INTO freelance_disputes", rows: [disputeRow] },
    { match: "INSERT INTO freelance_dispute_evidence", rows: [evidenceRow] },
    { match: "UPDATE freelance_disputes", rows: [{ id: "dispute_1" }] },
    { match: "INSERT INTO freelance_dispute_evidence",
      rows: [{ ...evidenceRow, id: "evidence_2" }] },
  ]);
  assert.deepEqual(await store.insertDispute(dispute), dispute);
  assert.equal(calls[0].sql, "BEGIN");
  assert.equal(await store.updateDispute(dispute), true);
  const added = await store.insertEvidence("dispute_1",
    { ...evidenceItem, id: "evidence_2" });
  assert.equal(added.id, "evidence_2");
  assert.equal(added.by, "client_1");
  assert.equal(queue.length, 0);
});

test("DB backstops map to DUPLICATE (live proposal/dispute, escrow ref, seq, contract)", async () => {
  const { store } = fakeStore([
    { match: "INSERT INTO freelance_proposals",
      error: pgError("23505", "freelance_proposals_one_live_idx") },
    { match: "INSERT INTO freelance_disputes",
      error: pgError("23505", "freelance_disputes_one_live_idx") },
    { match: "UPDATE freelance_milestones",
      error: pgError("23505", "freelance_milestones_escrow_ref_key") },
    { match: "INSERT INTO freelance_milestones",
      error: pgError("23505", "freelance_milestones_contract_id_seq_key") },
    { match: "INSERT INTO freelance_contracts",
      error: pgError("23505", "freelance_contracts_proposal_id_key") },
  ]);
  await assert.rejects(store.insertProposal(proposal),
    (err) => err.code === "DUPLICATE");
  await assert.rejects(store.insertDispute({ ...dispute, evidence: [] }),
    (err) => err.code === "DUPLICATE");
  await assert.rejects(store.updateMilestone(milestone),
    (err) => err.code === "DUPLICATE");
  await assert.rejects(store.insertMilestone(milestone),
    (err) => err.code === "DUPLICATE");
  await assert.rejects(store.insertContract(contract),
    (err) => err.code === "DUPLICATE");
});

test("hydrate restores service state with evidence re-embedded", async () => {
  const { store, queue } = fakeStore([
    { match: "FROM freelance_gigs", rows: [gigRow] },
    { match: "FROM freelance_proposals", rows: [proposalRow] },
    { match: "FROM freelance_contracts", rows: [contractRow] },
    { match: "FROM freelance_milestones", rows: [milestoneRow] },
    { match: "FROM freelance_disputes", rows: [disputeRow] },
    { match: "FROM freelance_dispute_evidence", rows: [evidenceRow] },
    { match: "FROM freelance_ledger_entries", rows: [ledgerRow] },
    { match: "FROM freelance_audit_log", rows: [{
      id: "audit_1", actor_id: "client_1", action: "contract.created",
      entity_kind: "contract", entity_id: "contract_1",
      detail: { totalMinor: 500000 }, created_at: NOW,
    }] },
    { match: "FROM freelance_kill_switch", rows: [{
      flag: "proposals", enabled: false, changed_by: "ops_1",
      reason: "incident", changed_at: NOW,
    }] },
  ]);
  const service = await store.hydrate();
  assert.equal(queue.length, 0);
  const gigView = service.getGig("gig_1");
  assert.equal(gigView.title, gig.title);
  assert.equal(gigView.proposalCount, 1);
  assert.deepEqual(service.getProposal("proposal_1"), proposal);
  const contractView = service.getContract({ contractId: "contract_1", actorId: "client_1" });
  assert.equal(contractView.milestoneCount, 1);
  assert.equal(contractView.fundedMinor, 200000);
  assert.deepEqual(
    service.getDispute({ disputeId: "dispute_1", actorId: "client_1" }), dispute);
  assert.equal(service.ledger.length, 1);
  assert.equal(service.listAudit({ entityId: "contract_1" }).length, 1);
  assert.equal(service.killSwitch.isEnabled("proposals"), false,
    "kill-switch flags hydrated (Wave 18)");
  assert.deepEqual(
    service.getMilestone({ milestoneId: "milestone_1", actorId: "client_1" }),
    milestone);
});

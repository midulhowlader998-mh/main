import { createHash, randomUUID } from "node:crypto";
import { fail } from "./errors.js";

/**
 * Dispute submodule (steps 446-450). Standalone beside the freelance core:
 * it imports nothing from existing modules and owns no shared state. The
 * host injects ports — contractPort (contract + escrow truth), escrowPort
 * (freeze / settle / unfreeze: the ONLY way money moves), scanPort
 * (evidence file scanning, optional). Nothing is faked:
 *  - no contract, no dispute; escrow freeze unconfirmed, no dispute;
 *  - a decision is recorded with its bn/en rationale, but money moves
 *    only when escrowPort.settleDispute confirms the exact split. With
 *    the provider port unbound the decision stays honestly in
 *    decided_pending_execution / executionStatus blocked_no_provider.
 *
 * States: awaiting_response -> evidence_open -> under_review ->
 * decided_pending_execution -> executed; appealed (execution suspended);
 * withdrawal_pending_unfreeze -> withdrawn. Mutual settlement follows the
 * same decided -> executed path. The decider is never a party; an appeal
 * is heard by a different neutral decider. Money is integer minor units
 * and refund + release + fee always equals the frozen escrow amount.
 * Evidence is visible to the two parties and the assigned decider only;
 * decider_only evidence shows the other party metadata, never content.
 */
export const DISPUTE_STATES = Object.freeze([
  "awaiting_response", "evidence_open", "under_review",
  "decided_pending_execution", "executed", "appealed",
  "withdrawal_pending_unfreeze", "withdrawn",
]);
const LIVE = new Set(["awaiting_response", "evidence_open", "under_review", "appealed"]);
const REASONS = new Set([
  "non_delivery", "quality", "partial_delivery", "refund_request",
  "scope_disagreement", "other",
]);
const DISPUTABLE_CONTRACT_STATES = new Set([
  "escrow_held", "in_progress", "delivered", "revision_requested",
]);
const OUTCOMES = new Set(["full_release", "full_refund", "split", "mutual_agreement"]);
const EVIDENCE_KINDS = new Set(["statement", "file", "message_ref", "delivery_ref"]);
const SAFE_MIME = new Set([
  "application/pdf", "image/png", "image/jpeg", "image/webp",
  "text/plain", "audio/mpeg", "audio/ogg", "video/mp4",
]);
const FORBIDDEN_INPUT = new Set([
  "status", "state", "buyerId", "freelancerId", "deciderId", "isMediator",
  "escrowHeldMinor", "escrowRef", "currency", "feeBps", "decision",
  "settlementRef", "executed", "password", "otp", "cardNumber",
]);
const OPS_ROLES = new Set(["ops", "admin", "dispute_ops"]);
const DECIDER_ROLES = new Set(["mediator", "dispute_decider"]);

const clone = (v) => structuredClone(v);
const deepFreeze = (v) => {
  if (v && typeof v === "object") { Object.values(v).forEach(deepFreeze); Object.freeze(v); }
  return v;
};
const hash = (s) => createHash("sha256").update(s).digest("hex");

function reqId(v, field) {
  if (typeof v !== "string" || !v.trim() || v.trim().length > 128) fail("VALIDATION", `${field} is required`);
  return v.trim();
}
function optText(v, field, max) {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string" || !v.trim() || v.trim().length > max) fail("VALIDATION", `${field} must be 1-${max} characters`);
  return v.trim();
}
function reqBilingual(input, bnField, enField, max) {
  const bn = optText(input[bnField], bnField, max);
  const en = optText(input[enField], enField, max);
  if (!bn || !en) fail("VALIDATION", `${bnField} and ${enField} are both required`);
  return { bn, en };
}
function minor(v, field, { allowZero = false } = {}) {
  if (!Number.isSafeInteger(v) || v < (allowZero ? 0 : 1)) {
    fail("VALIDATION", `${field} must be a ${allowZero ? "non-negative" : "positive"} integer (minor units)`);
  }
  return v;
}
function rejectUnknown(input, allowed) {
  for (const k of Object.keys(input ?? {})) {
    if (allowed.has(k)) continue; // e.g. deciderId is legitimate only when assigning
    if (FORBIDDEN_INPUT.has(k)) fail("FORBIDDEN_FIELD", `${k} must not be submitted`, 422, { field: k });
    fail("VALIDATION", `unknown field: ${k}`, 422, { field: k });
  }
}

const AUDIT_TEXT = {
  opened: { bn: "বিরোধ খোলা হয়েছে; এসক্রোর টাকা আটকানো হয়েছে।", en: "Dispute opened; escrow funds are frozen." },
  freeze_failed: { bn: "এসক্রো আটকানো যায়নি; বিরোধ খোলা হয়নি।", en: "Escrow freeze failed; no dispute was opened." },
  responded: { bn: "অপর পক্ষ সাড়া দিয়েছেন।", en: "The other party responded." },
  evidence_added: { bn: "প্রমাণ জমা হয়েছে।", en: "Evidence submitted." },
  decider_assigned: { bn: "নিরপেক্ষ সিদ্ধান্তদাতা নিয়োগ হয়েছে।", en: "A neutral decider was assigned." },
  review_started: { bn: "পর্যালোচনা শুরু হয়েছে; প্রমাণ জমা বন্ধ।", en: "Review started; evidence submission is closed." },
  evidence_reopened: { bn: "প্রমাণ জমা আবার খোলা হয়েছে।", en: "Evidence submission reopened." },
  settlement_proposed: { bn: "মিটমাটের প্রস্তাব দেওয়া হয়েছে।", en: "A settlement was proposed." },
  settlement_rejected: { bn: "মিটমাটের প্রস্তাব প্রত্যাখ্যাত হয়েছে।", en: "The settlement proposal was rejected." },
  decided: { bn: "সিদ্ধান্ত লেখা হয়েছে; টাকা এখনো সরানো হয়নি।", en: "Decision recorded; no money has moved yet." },
  execution_blocked: { bn: "টাকা কার্যকর করা আটকে আছে; অর্থ সরানো হয়নি।", en: "Execution is blocked; no money has moved." },
  executed: { bn: "সিদ্ধান্ত অনুযায়ী টাকা ভাগ কার্যকর হয়েছে।", en: "The decision split was executed." },
  acknowledged: { bn: "এক পক্ষ সিদ্ধান্ত মেনে নিয়েছেন।", en: "A party acknowledged the decision." },
  appealed: { bn: "আপিল হয়েছে; কার্যকর করা স্থগিত।", en: "An appeal was filed; execution is suspended." },
  appeal_decided: { bn: "আপিলের সিদ্ধান্ত লেখা হয়েছে।", en: "The appeal decision was recorded." },
  withdrawal_pending: { bn: "প্রত্যাহার অপেক্ষমাণ; এসক্রো এখনো আটকানো।", en: "Withdrawal pending; escrow is still frozen." },
  withdrawn: { bn: "বিরোধ প্রত্যাহৃত; এসক্রোর আটক ছাড়া হয়েছে।", en: "Dispute withdrawn; the escrow freeze was released." },
};

export function createDisputeService({
  contractPort = null, escrowPort = null, scanPort = null,
  clock = () => Date.now(), idGen = () => randomUUID(),
  limits = {}, enabled = {},
} = {}) {
  const L = {
    maxDisputesPerContract: 3, opensPerWindow: 5, evidencePerWindow: 30,
    maxEvidencePerParty: 50, maxFileBytes: 25 * 1024 * 1024,
    windowMs: 60 * 60 * 1000, ...limits,
  };
  const flags = { opening: true, decisions: true, execution: true, ...enabled };

  const disputes = new Map();      // id -> record (tenantId inside, checked on every access)
  const audit = [];                // append-only, bn/en, never carries statement/evidence text
  const outbox = [];               // notifications pending host delivery, never "sent"
  const reputationOutbox = [];     // dispute-outcome events pending host delivery
  const idempotency = new Map();   // tenant|actor|key -> disputeId
  const openLog = [];              // {tenantId, actorId, at}
  const evidenceLog = [];          // {tenantId, actorId, at}
  const executing = new Set();     // disputeId lock across the provider await
  let seq = 0;

  const now = () => clock();
  const stamp = () => new Date(now()).toISOString();
  function logAudit(d, action, actorId) {
    audit.push({
      seq: ++seq, tenantId: d.tenantId, disputeId: d.id, contractId: d.contractId,
      action, actorId, at: stamp(), messages: { ...AUDIT_TEXT[action] },
    });
  }
  function notify(d, recipientId, kind) {
    outbox.push({
      id: idGen(), tenantId: d.tenantId, disputeId: d.id, recipientId, kind,
      status: "pending_host_delivery", at: stamp(),
    });
  }
  function getOwned(tenantId, disputeId) {
    const d = disputes.get(disputeId);
    if (!d || d.tenantId !== tenantId) fail("NOT_FOUND", "dispute not found", 404);
    return d;
  }
  const isParty = (d, actorId) => actorId === d.buyerId || actorId === d.freelancerId;
  const otherParty = (d, actorId) => (actorId === d.buyerId ? d.freelancerId : d.buyerId);
  // Privacy gate: parties and the assigned decider(s) only. Everyone else,
  // including an unassigned mediator, gets NOT_FOUND so existence, amounts
  // and evidence never leak.
  function visibleRecord(tenantId, actorId, disputeId) {
    const d = getOwned(tenantId, disputeId);
    if (isParty(d, actorId) || actorId === d.deciderId || actorId === d.appealDeciderId) return d;
    fail("NOT_FOUND", "dispute not found", 404);
  }
  function rateCheck(log, tenantId, actorId, cap) {
    const since = now() - L.windowMs;
    const count = log.filter((e) => e.tenantId === tenantId && e.actorId === actorId && e.at > since).length;
    if (count >= cap) fail("RATE_LIMITED", "rate limit exceeded", 429);
  }
  function checkVersion(d, expectedVersion) {
    if (expectedVersion !== undefined && expectedVersion !== d.version) {
      fail("VERSION_CONFLICT", "dispute version changed", 409);
    }
  }

  function evidenceView(d, viewerId) {
    return d.evidence.map((e) => {
      const canSeeContent = e.visibility === "shared"
        || e.submittedBy === viewerId
        || viewerId === d.deciderId || viewerId === d.appealDeciderId;
      if (canSeeContent) return clone(e);
      // decider_only evidence: the other party sees that it exists and its
      // fingerprint, never its content or file reference.
      return {
        id: e.id, kind: e.kind, visibility: e.visibility, submittedBy: e.submittedBy,
        sha256: e.sha256, scanStatus: e.scanStatus, at: e.at, contentRedacted: true,
      };
    });
  }
  function view(d, viewerId) {
    const v = clone(d);
    v.evidence = evidenceView(d, viewerId);
    delete v.openIdempotencyKey;
    return v;
  }

  async function getContract(tenantId, contractId) {
    if (!contractPort?.getContract) {
      fail("CONTRACT_PORT_UNAVAILABLE", "contract port is not connected", 503);
    }
    const c = await contractPort.getContract({ tenantId, contractId });
    if (!c || c.tenantId !== tenantId || c.id !== contractId) fail("NOT_FOUND", "contract not found", 404);
    return c;
  }

  function addEvidenceRecord(d, actorId, fields) {
    const e = { id: idGen(), submittedBy: actorId, at: stamp(), ...fields };
    d.evidence.push(e);
    return e;
  }

  async function openDispute(input = {}) {
    rejectUnknown(input, new Set(["tenantId", "actorId", "contractId", "reasonCode",
      "statementBn", "statementEn", "idempotencyKey"]));
    const tenantId = reqId(input.tenantId, "tenantId");
    const actorId = reqId(input.actorId, "actorId");
    const contractId = reqId(input.contractId, "contractId");
    if (input.idempotencyKey !== undefined) {
      const prior = idempotency.get(`${tenantId}|${actorId}|${reqId(input.idempotencyKey, "idempotencyKey")}`);
      if (prior) return view(getOwned(tenantId, prior), actorId);
    }
    if (!flags.opening) fail("MODULE_DISABLED", "dispute opening is disabled", 503);
    if (!REASONS.has(input.reasonCode)) fail("VALIDATION", "unknown reasonCode");
    const statementBn = optText(input.statementBn, "statementBn", 5000);
    const statementEn = optText(input.statementEn, "statementEn", 5000);
    if (!statementBn && !statementEn) fail("VALIDATION", "statement is required in Bangla or English");

    const contract = await getContract(tenantId, contractId);
    if (actorId !== contract.buyerId && actorId !== contract.freelancerId) {
      fail("NOT_FOUND", "contract not found", 404);
    }
    if (contract.buyerId === contract.freelancerId) fail("CONTRACT_NOT_DISPUTABLE", "contract parties must differ", 409);
    if (contract.state !== undefined && !DISPUTABLE_CONTRACT_STATES.has(contract.state)) {
      fail("CONTRACT_NOT_DISPUTABLE", "contract is not in a disputable state", 409);
    }
    const escrowHeldMinor = minor(contract.escrowHeldMinor, "contract.escrowHeldMinor");
    const currency = reqId(contract.currency, "contract.currency").toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) fail("VALIDATION", "contract currency must be an ISO 4217 code");
    const escrowRef = reqId(contract.escrowRef, "contract.escrowRef");

    const siblings = [...disputes.values()]
      .filter((d) => d.tenantId === tenantId && d.contractId === contractId);
    if (siblings.some((d) => LIVE.has(d.state) || d.state === "decided_pending_execution"
        || d.state === "withdrawal_pending_unfreeze")) {
      fail("DUPLICATE_DISPUTE", "an active dispute already exists for this contract", 409);
    }
    if (siblings.some((d) => d.state === "executed" && d.escrowRef === escrowRef)) {
      fail("DUPLICATE_DISPUTE", "this escrow amount was already settled by a dispute decision", 409);
    }
    if (siblings.length >= L.maxDisputesPerContract) {
      fail("DISPUTE_LIMIT", "dispute limit reached for this contract", 429);
    }
    rateCheck(openLog, tenantId, actorId, L.opensPerWindow);

    const d = {
      id: idGen(), tenantId, contractId,
      buyerId: contract.buyerId, freelancerId: contract.freelancerId,
      openedBy: actorId, respondentId: actorId === contract.buyerId ? contract.freelancerId : contract.buyerId,
      reasonCode: input.reasonCode, state: "awaiting_response", version: 1,
      escrowRef, escrowHeldMinor, currency,
      milestones: Array.isArray(contract.milestones) ? clone(contract.milestones) : [],
      deciderId: null, appealDeciderId: null,
      evidence: [], decision: null, appeal: null, pendingSettlement: null,
      acknowledgements: [], appealWindowClosedByHost: false,
      executionStatus: "not_decided", settlementRef: null,
      noResponseDeclared: false, openedAt: stamp(),
    };
    // Freeze first, persist second: an unconfirmed freeze means no dispute
    // exists and the escrow release was never claimed to be blocked.
    if (!escrowPort?.freeze) {
      logAudit(d, "freeze_failed", actorId);
      fail("ESCROW_FREEZE_UNAVAILABLE", "escrow freeze port is not connected; dispute not opened", 503);
    }
    let frozen;
    try {
      frozen = await escrowPort.freeze({
        tenantId, contractId, disputeId: d.id, escrowRef,
        amountMinor: escrowHeldMinor, currency,
        idempotencyKey: `dispute-freeze:${d.id}`,
      });
    } catch {
      logAudit(d, "freeze_failed", actorId);
      fail("ESCROW_NOT_FROZEN", "escrow freeze failed; dispute not opened", 502);
    }
    if (!frozen || frozen.status !== "frozen" || frozen.escrowRef !== escrowRef
        || frozen.amountMinor !== escrowHeldMinor || frozen.currency !== currency) {
      logAudit(d, "freeze_failed", actorId);
      fail("ESCROW_NOT_FROZEN", "escrow freeze was not confirmed for the exact amount; dispute not opened", 502,
        { reconciliation: frozen?.escrowRef ? "required" : "none" });
    }
    addEvidenceRecord(d, actorId, {
      kind: "statement", visibility: "shared", statementBn, statementEn,
      fileRef: null, mimeType: null, sizeBytes: null,
      sha256: hash(`${statementBn ?? ""}|${statementEn ?? ""}`), scanStatus: "not_a_file",
      openingStatement: true,
    });
    disputes.set(d.id, d);
    openLog.push({ tenantId, actorId, at: now() });
    if (input.idempotencyKey !== undefined) {
      idempotency.set(`${tenantId}|${actorId}|${input.idempotencyKey}`, d.id);
    }
    logAudit(d, "opened", actorId);
    notify(d, d.respondentId, "dispute_opened");
    return view(d, actorId);
  }

  async function getDispute({ tenantId, actorId, disputeId } = {}) {
    const d = visibleRecord(reqId(tenantId, "tenantId"), reqId(actorId, "actorId"), reqId(disputeId, "disputeId"));
    return view(d, actorId);
  }

  async function listMine({ tenantId, actorId } = {}) {
    tenantId = reqId(tenantId, "tenantId"); actorId = reqId(actorId, "actorId");
    return [...disputes.values()]
      .filter((d) => d.tenantId === tenantId
        && (isParty(d, actorId) || actorId === d.deciderId || actorId === d.appealDeciderId))
      .map((d) => view(d, actorId));
  }

  async function respondDispute(input = {}) {
    rejectUnknown(input, new Set(["tenantId", "actorId", "disputeId", "statementBn", "statementEn", "expectedVersion"]));
    const d = visibleRecord(reqId(input.tenantId, "tenantId"), reqId(input.actorId, "actorId"), reqId(input.disputeId, "disputeId"));
    if (input.actorId !== d.respondentId) fail("FORBIDDEN", "only the respondent can respond", 403);
    if (d.state !== "awaiting_response") fail("INVALID_STATE", "response is no longer open", 409);
    checkVersion(d, input.expectedVersion);
    const statementBn = optText(input.statementBn, "statementBn", 5000);
    const statementEn = optText(input.statementEn, "statementEn", 5000);
    if (!statementBn && !statementEn) fail("VALIDATION", "statement is required in Bangla or English");
    addEvidenceRecord(d, input.actorId, {
      kind: "statement", visibility: "shared", statementBn, statementEn,
      fileRef: null, mimeType: null, sizeBytes: null,
      sha256: hash(`${statementBn ?? ""}|${statementEn ?? ""}`), scanStatus: "not_a_file",
      responseStatement: true,
    });
    d.state = "evidence_open"; d.version += 1;
    logAudit(d, "responded", input.actorId); notify(d, d.openedBy, "dispute_responded");
    return view(d, input.actorId);
  }

  async function addEvidence(input = {}) {
    rejectUnknown(input, new Set(["tenantId", "actorId", "disputeId", "kind", "visibility",
      "statementBn", "statementEn", "fileRef", "mimeType", "sizeBytes", "sha256", "refId"]));
    const d = visibleRecord(reqId(input.tenantId, "tenantId"), reqId(input.actorId, "actorId"), reqId(input.disputeId, "disputeId"));
    if (!isParty(d, input.actorId)) fail("FORBIDDEN", "only the two parties can submit evidence", 403);
    if (!["awaiting_response", "evidence_open"].includes(d.state)) {
      fail("INVALID_STATE", "evidence submission is closed in this state", 409);
    }
    if (!EVIDENCE_KINDS.has(input.kind)) fail("VALIDATION", "unknown evidence kind");
    const visibility = input.visibility ?? "shared";
    if (!["shared", "decider_only"].includes(visibility)) fail("VALIDATION", "unknown visibility");
    const mine = d.evidence.filter((e) => e.submittedBy === input.actorId).length;
    if (mine >= L.maxEvidencePerParty) fail("EVIDENCE_LIMIT", "evidence limit reached", 429);
    rateCheck(evidenceLog, d.tenantId, input.actorId, L.evidencePerWindow);

    let fields;
    if (input.kind === "statement") {
      const statementBn = optText(input.statementBn, "statementBn", 5000);
      const statementEn = optText(input.statementEn, "statementEn", 5000);
      if (!statementBn && !statementEn) fail("VALIDATION", "statement is required in Bangla or English");
      fields = { statementBn, statementEn, fileRef: null, mimeType: null, sizeBytes: null,
        sha256: hash(`${statementBn ?? ""}|${statementEn ?? ""}`), scanStatus: "not_a_file" };
    } else if (input.kind === "file") {
      // Opaque host file reference only: no URLs, no paths, no raw content.
      if (typeof input.fileRef !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(input.fileRef)) {
        fail("EVIDENCE_REJECTED", "fileRef must be an opaque host reference", 422);
      }
      if (!SAFE_MIME.has(input.mimeType)) {
        fail("EVIDENCE_REJECTED", "this file type is not accepted as evidence", 422);
      }
      if (!Number.isSafeInteger(input.sizeBytes) || input.sizeBytes < 1 || input.sizeBytes > L.maxFileBytes) {
        fail("EVIDENCE_REJECTED", "file size is outside the accepted range", 422);
      }
      if (typeof input.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(input.sha256)) {
        fail("EVIDENCE_REJECTED", "a sha256 fingerprint is required for file evidence", 422);
      }
      // Quarantine until the host scanner clears it; without a scan port a
      // file is never presented as safe or downloadable evidence.
      let scanStatus = "quarantined_unscanned";
      if (scanPort?.scan) {
        const verdict = await scanPort.scan({
          tenantId: d.tenantId, disputeId: d.id, fileRef: input.fileRef,
          mimeType: input.mimeType, sizeBytes: input.sizeBytes, sha256: input.sha256,
        });
        if (verdict?.status === "infected") fail("EVIDENCE_REJECTED", "file failed the safety scan", 422);
        if (verdict?.status === "clean" && verdict.sha256 === input.sha256) scanStatus = "clean";
      }
      fields = { statementBn: optText(input.statementBn, "statementBn", 1000),
        statementEn: optText(input.statementEn, "statementEn", 1000),
        fileRef: input.fileRef, mimeType: input.mimeType, sizeBytes: input.sizeBytes,
        sha256: input.sha256, scanStatus };
    } else {
      // message_ref / delivery_ref: opaque references into host records.
      if (typeof input.refId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(input.refId)) {
        fail("EVIDENCE_REJECTED", "refId must be an opaque host reference", 422);
      }
      fields = { statementBn: optText(input.statementBn, "statementBn", 1000),
        statementEn: optText(input.statementEn, "statementEn", 1000),
        fileRef: null, mimeType: null, sizeBytes: null, refId: input.refId,
        sha256: hash(input.refId), scanStatus: "not_a_file" };
    }
    const e = addEvidenceRecord(d, input.actorId, { kind: input.kind, visibility, ...fields });
    evidenceLog.push({ tenantId: d.tenantId, actorId: input.actorId, at: now() });
    d.version += 1;
    logAudit(d, "evidence_added", input.actorId);
    notify(d, otherParty(d, input.actorId), "dispute_evidence_added");
    if (d.deciderId) notify(d, d.deciderId, "dispute_evidence_added");
    return { evidence: evidenceView(d, input.actorId).find((x) => x.id === e.id), dispute: view(d, input.actorId) };
  }

  function assertNeutral(d, deciderId) {
    if (isParty(d, deciderId)) fail("DECIDER_CONFLICT", "decider must not be a party", 422);
  }

  async function assignDecider(input = {}) {
    rejectUnknown(input, new Set(["tenantId", "actorId", "actorRole", "disputeId", "deciderId", "conflictFree"]));
    const d = getOwned(reqId(input.tenantId, "tenantId"), reqId(input.disputeId, "disputeId"));
    const actorId = reqId(input.actorId, "actorId");
    const deciderId = reqId(input.deciderId, "deciderId");
    const selfClaim = actorId === deciderId && DECIDER_ROLES.has(input.actorRole);
    if (!OPS_ROLES.has(input.actorRole) && !selfClaim) {
      fail("FORBIDDEN", "only operations or a mediator claiming the case can assign a decider", 403);
    }
    if (input.conflictFree !== true) fail("VALIDATION", "conflictFree declaration is required", 422);
    assertNeutral(d, deciderId);
    if (!["awaiting_response", "evidence_open", "under_review"].includes(d.state)) {
      fail("INVALID_STATE", "a decider cannot be assigned in this state", 409);
    }
    if (d.deciderId && d.deciderId !== deciderId && !OPS_ROLES.has(input.actorRole)) {
      fail("FORBIDDEN", "only operations can reassign a decider", 403);
    }
    d.deciderId = deciderId; d.version += 1;
    logAudit(d, "decider_assigned", actorId);
    notify(d, d.buyerId, "dispute_decider_assigned"); notify(d, d.freelancerId, "dispute_decider_assigned");
    return view(d, deciderId);
  }

  async function moveToReview(input = {}) {
    rejectUnknown(input, new Set(["tenantId", "actorId", "disputeId", "noResponse", "expectedVersion"]));
    const d = visibleRecord(reqId(input.tenantId, "tenantId"), reqId(input.actorId, "actorId"), reqId(input.disputeId, "disputeId"));
    if (!d.deciderId) fail("DECIDER_REQUIRED", "assign a neutral decider first", 409);
    if (input.actorId !== d.deciderId) fail("FORBIDDEN", "only the assigned decider can start review", 403);
    checkVersion(d, input.expectedVersion);
    if (d.state === "awaiting_response") {
      // One-sided silence must be declared openly, never silently assumed.
      if (input.noResponse !== true) {
        fail("INVALID_STATE", "the respondent has not responded; declare noResponse to proceed", 409);
      }
      d.noResponseDeclared = true;
    } else if (d.state !== "evidence_open") {
      fail("INVALID_STATE", "review cannot start in this state", 409);
    }
    d.state = "under_review"; d.version += 1;
    logAudit(d, "review_started", input.actorId);
    notify(d, d.buyerId, "dispute_review_started"); notify(d, d.freelancerId, "dispute_review_started");
    return view(d, input.actorId);
  }

  async function reopenEvidence(input = {}) {
    rejectUnknown(input, new Set(["tenantId", "actorId", "disputeId"]));
    const d = visibleRecord(reqId(input.tenantId, "tenantId"), reqId(input.actorId, "actorId"), reqId(input.disputeId, "disputeId"));
    if (input.actorId !== d.deciderId) fail("FORBIDDEN", "only the assigned decider can reopen evidence", 403);
    if (d.state !== "under_review") fail("INVALID_STATE", "evidence can only reopen from review", 409);
    d.state = "evidence_open"; d.version += 1;
    logAudit(d, "evidence_reopened", input.actorId);
    notify(d, d.buyerId, "dispute_evidence_reopened"); notify(d, d.freelancerId, "dispute_evidence_reopened");
    return view(d, input.actorId);
  }

  function validateSplit(d, input) {
    const buyerRefundMinor = minor(input.buyerRefundMinor, "buyerRefundMinor", { allowZero: true });
    const freelancerReleaseMinor = minor(input.freelancerReleaseMinor, "freelancerReleaseMinor", { allowZero: true });
    const feeMinor = minor(input.feeMinor ?? 0, "feeMinor", { allowZero: true });
    const feePayer = input.feePayer ?? (feeMinor > 0 ? null : "none");
    if (!["buyer", "freelancer", "platform", "none"].includes(feePayer)) {
      fail("VALIDATION", "feePayer must be buyer, freelancer, platform or none");
    }
    if (feeMinor > 0 && feePayer === "none") fail("VALIDATION", "feePayer is required when a fee is charged", 422);
    if (feeMinor === 0 && feePayer !== "none" && feePayer !== "platform") {
      fail("VALIDATION", "feePayer must be none or platform when no fee is charged", 422);
    }
    const sum = buyerRefundMinor + freelancerReleaseMinor + feeMinor;
    if (sum !== d.escrowHeldMinor) {
      fail("SPLIT_SUM_MISMATCH", "refund + release + fee must equal the frozen escrow amount", 422,
        { sum, escrowHeldMinor: d.escrowHeldMinor });
    }
    return { buyerRefundMinor, freelancerReleaseMinor, feeMinor, feePayer };
  }

  function validateMilestoneAllocations(d, allocations, split) {
    if (allocations === undefined || allocations === null) return null;
    if (!Array.isArray(allocations) || allocations.length < 1 || allocations.length > 20) {
      fail("VALIDATION", "milestoneAllocations must contain 1-20 items");
    }
    const known = new Map(d.milestones.map((m) => [m.id, m]));
    let release = 0; let refund = 0;
    const rows = allocations.map((a, i) => {
      rejectUnknown(a, new Set(["milestoneId", "releaseMinor", "refundMinor"]));
      const milestoneId = reqId(a.milestoneId, `milestoneAllocations[${i}].milestoneId`);
      if (known.size && !known.has(milestoneId)) fail("VALIDATION", `unknown milestone: ${milestoneId}`, 422);
      const releaseMinor = minor(a.releaseMinor, `milestoneAllocations[${i}].releaseMinor`, { allowZero: true });
      const refundMinor = minor(a.refundMinor, `milestoneAllocations[${i}].refundMinor`, { allowZero: true });
      const milestone = known.get(milestoneId);
      if (milestone?.amountMinor !== undefined && releaseMinor + refundMinor !== milestone.amountMinor) {
        fail("SPLIT_SUM_MISMATCH", "each milestone allocation must sum to the milestone amount", 422,
          { milestoneId });
      }
      release += releaseMinor; refund += refundMinor;
      return { milestoneId, releaseMinor, refundMinor };
    });
    if (release !== split.freelancerReleaseMinor || refund !== split.buyerRefundMinor) {
      fail("SPLIT_SUM_MISMATCH", "milestone allocations must sum to the decision split", 422,
        { release, refund });
    }
    return rows;
  }

  function recordDecision(d, { decidedBy, outcome, split, rationale, citedEvidenceIds, milestoneAllocations, final }) {
    const decision = deepFreeze({
      id: idGen(), disputeId: d.id, decidedBy, outcome, ...split,
      currency: d.currency, escrowHeldMinor: d.escrowHeldMinor,
      rationaleBn: rationale.bn, rationaleEn: rationale.en,
      citedEvidenceIds: [...citedEvidenceIds],
      milestoneAllocations: milestoneAllocations ? clone(milestoneAllocations) : null,
      final: final === true, decidedAt: stamp(),
    });
    d.decision = { ...decision, snapshotHash: hash(JSON.stringify(decision)) };
    deepFreeze(d.decision);
    d.state = "decided_pending_execution";
    d.executionStatus = escrowPort?.settleDispute ? "pending_execution" : "blocked_no_provider";
    d.acknowledgements = [];
    d.pendingSettlement = null;
    d.version += 1;
    logAudit(d, "decided", decidedBy);
    notify(d, d.buyerId, "dispute_decided"); notify(d, d.freelancerId, "dispute_decided");
    return d.decision;
  }

  async function decide(input = {}) {
    rejectUnknown(input, new Set(["tenantId", "actorId", "disputeId", "outcome",
      "buyerRefundMinor", "freelancerReleaseMinor", "feeMinor", "feePayer",
      "rationaleBn", "rationaleEn", "citedEvidenceIds", "milestoneAllocations",
      "expectedVersion", "idempotencyKey"]));
    const d = visibleRecord(reqId(input.tenantId, "tenantId"), reqId(input.actorId, "actorId"), reqId(input.disputeId, "disputeId"));
    if (input.idempotencyKey !== undefined && d.decision
        && d.decision.idempotencyKey === input.idempotencyKey) {
      return view(d, input.actorId);
    }
    if (!flags.decisions) fail("MODULE_DISABLED", "dispute decisions are disabled", 503);
    if (!d.deciderId) fail("DECIDER_REQUIRED", "assign a neutral decider first", 409);
    if (input.actorId !== d.deciderId) fail("FORBIDDEN", "only the assigned neutral decider can decide", 403);
    assertNeutral(d, input.actorId);
    if (d.state !== "under_review") fail("INVALID_STATE", "a decision requires the review state", 409);
    checkVersion(d, input.expectedVersion);
    if (!OUTCOMES.has(input.outcome) || input.outcome === "mutual_agreement") {
      fail("VALIDATION", "outcome must be full_release, full_refund or split");
    }
    const split = validateSplit(d, input);
    if (input.outcome === "full_release" && split.buyerRefundMinor !== 0) {
      fail("VALIDATION", "full_release cannot refund the buyer", 422);
    }
    if (input.outcome === "full_refund" && split.freelancerReleaseMinor !== 0) {
      fail("VALIDATION", "full_refund cannot release funds to the freelancer", 422);
    }
    if (input.outcome === "split" && (split.buyerRefundMinor === 0 || split.freelancerReleaseMinor === 0)) {
      fail("VALIDATION", "split must give both parties a share; use full_release or full_refund otherwise", 422);
    }
    const rationale = reqBilingual(input, "rationaleBn", "rationaleEn", 5000);
    if (!Array.isArray(input.citedEvidenceIds) || input.citedEvidenceIds.length < 1) {
      fail("VALIDATION", "a decision must cite at least one piece of evidence", 422);
    }
    const known = new Set(d.evidence.map((e) => e.id));
    for (const id of input.citedEvidenceIds) {
      if (!known.has(id)) fail("VALIDATION", "cited evidence does not belong to this dispute", 422);
    }
    const milestoneAllocations = validateMilestoneAllocations(d, input.milestoneAllocations, split);
    recordDecision(d, {
      decidedBy: input.actorId, outcome: input.outcome, split, rationale,
      citedEvidenceIds: input.citedEvidenceIds, milestoneAllocations, final: false,
    });
    if (input.idempotencyKey !== undefined) {
      d.decision = deepFreeze({ ...d.decision, idempotencyKey: reqId(input.idempotencyKey, "idempotencyKey") });
    }
    return view(d, input.actorId);
  }

  async function proposeSettlement(input = {}) {
    rejectUnknown(input, new Set(["tenantId", "actorId", "disputeId",
      "buyerRefundMinor", "freelancerReleaseMinor", "feeMinor", "feePayer",
      "noteBn", "noteEn", "expectedVersion"]));
    const d = visibleRecord(reqId(input.tenantId, "tenantId"), reqId(input.actorId, "actorId"), reqId(input.disputeId, "disputeId"));
    if (!isParty(d, input.actorId)) fail("FORBIDDEN", "only a party can propose settlement", 403);
    if (!LIVE.has(d.state) || d.state === "appealed") fail("INVALID_STATE", "settlement cannot be proposed in this state", 409);
    if (d.pendingSettlement) fail("INVALID_STATE", "a settlement proposal is already pending", 409);
    checkVersion(d, input.expectedVersion);
    const split = validateSplit(d, input);
    d.pendingSettlement = {
      ...split, proposedBy: input.actorId,
      noteBn: optText(input.noteBn, "noteBn", 2000), noteEn: optText(input.noteEn, "noteEn", 2000),
      at: stamp(),
    };
    d.version += 1;
    logAudit(d, "settlement_proposed", input.actorId);
    notify(d, otherParty(d, input.actorId), "dispute_settlement_proposed");
    return view(d, input.actorId);
  }

  async function respondSettlement(input = {}) {
    rejectUnknown(input, new Set(["tenantId", "actorId", "disputeId", "accept", "expectedVersion"]));
    const d = visibleRecord(reqId(input.tenantId, "tenantId"), reqId(input.actorId, "actorId"), reqId(input.disputeId, "disputeId"));
    if (!isParty(d, input.actorId)) fail("FORBIDDEN", "only a party can respond to settlement", 403);
    if (!d.pendingSettlement) fail("INVALID_STATE", "no settlement proposal is pending", 409);
    if (input.actorId === d.pendingSettlement.proposedBy) {
      fail("FORBIDDEN", "the proposer cannot accept their own settlement", 403);
    }
    if (typeof input.accept !== "boolean") fail("VALIDATION", "accept must be a boolean");
    checkVersion(d, input.expectedVersion);
    if (!input.accept) {
      d.pendingSettlement = null; d.version += 1;
      logAudit(d, "settlement_rejected", input.actorId);
      notify(d, otherParty(d, input.actorId), "dispute_settlement_rejected");
      return view(d, input.actorId);
    }
    const { proposedBy, noteBn, noteEn, at, ...split } = d.pendingSettlement;
    recordDecision(d, {
      decidedBy: "both_parties", outcome: "mutual_agreement", split,
      rationale: {
        bn: noteBn ?? "দুই পক্ষ যৌথ সম্মতিতে মিটমাট করেছেন।",
        en: noteEn ?? "Both parties settled by mutual agreement.",
      },
      citedEvidenceIds: d.evidence.slice(0, 1).map((e) => e.id),
      milestoneAllocations: null, final: true,
    });
    return view(d, input.actorId);
  }

  async function acknowledgeDecision(input = {}) {
    rejectUnknown(input, new Set(["tenantId", "actorId", "disputeId"]));
    const d = visibleRecord(reqId(input.tenantId, "tenantId"), reqId(input.actorId, "actorId"), reqId(input.disputeId, "disputeId"));
    if (!isParty(d, input.actorId)) fail("FORBIDDEN", "only a party can acknowledge", 403);
    if (d.state !== "decided_pending_execution") fail("INVALID_STATE", "no decision is awaiting acknowledgement", 409);
    if (!d.acknowledgements.includes(input.actorId)) {
      d.acknowledgements.push(input.actorId); d.version += 1;
      logAudit(d, "acknowledged", input.actorId);
    }
    return view(d, input.actorId);
  }

  async function closeAppealWindow(input = {}) {
    rejectUnknown(input, new Set(["tenantId", "actorId", "actorRole", "disputeId"]));
    const d = getOwned(reqId(input.tenantId, "tenantId"), reqId(input.disputeId, "disputeId"));
    reqId(input.actorId, "actorId");
    if (!OPS_ROLES.has(input.actorRole)) fail("FORBIDDEN", "only operations can close the appeal window", 403);
    if (d.state !== "decided_pending_execution") fail("INVALID_STATE", "no decision is pending execution", 409);
    d.appealWindowClosedByHost = true; d.version += 1;
    return view(d, d.buyerId);
  }

  function executionGate(d) {
    if (d.state === "executed") return "already_executed";
    if (d.state === "appealed") fail("EXECUTION_BLOCKED", "execution is suspended by an appeal", 409);
    if (d.state !== "decided_pending_execution" || !d.decision) {
      fail("INVALID_STATE", "no decision is pending execution", 409);
    }
    const appealResolved = d.decision.final === true
      || d.appealWindowClosedByHost
      || (d.acknowledgements.includes(d.buyerId) && d.acknowledgements.includes(d.freelancerId));
    if (!appealResolved) {
      fail("EXECUTION_BLOCKED",
        "money does not move until both parties acknowledge, the host closes the appeal window, or an appeal is decided", 409);
    }
    if (!flags.execution) fail("MODULE_DISABLED", "dispute execution is disabled", 503);
    if (!escrowPort?.settleDispute) {
      d.executionStatus = "blocked_no_provider";
      fail("EXECUTION_BLOCKED", "money provider port is not connected; no money has moved", 503);
    }
    return "ready";
  }

  async function executeDecision(input = {}) {
    rejectUnknown(input, new Set(["tenantId", "actorId", "actorRole", "disputeId"]));
    const d = getOwned(reqId(input.tenantId, "tenantId"), reqId(input.disputeId, "disputeId"));
    const actorId = reqId(input.actorId, "actorId");
    if (actorId !== d.deciderId && actorId !== d.appealDeciderId && !OPS_ROLES.has(input.actorRole)) {
      // Parties may trigger execution of a mutual agreement they both made.
      if (!(d.decision?.outcome === "mutual_agreement" && isParty(d, actorId))) {
        fail("NOT_FOUND", "dispute not found", 404);
      }
    }
    if (executionGate(d) === "already_executed") return view(d, isParty(d, actorId) ? actorId : d.buyerId);
    if (executing.has(d.id)) fail("EXECUTION_BLOCKED", "execution is already in progress", 409);
    const dec = d.decision;
    executing.add(d.id);
    let settled;
    try {
      settled = await escrowPort.settleDispute({
        tenantId: d.tenantId, contractId: d.contractId, disputeId: d.id,
        decisionId: dec.id, escrowRef: d.escrowRef, currency: d.currency,
        buyerId: d.buyerId, freelancerId: d.freelancerId,
        buyerRefundMinor: dec.buyerRefundMinor,
        freelancerReleaseMinor: dec.freelancerReleaseMinor,
        feeMinor: dec.feeMinor, feePayer: dec.feePayer,
        idempotencyKey: `dispute-settle:${d.id}:${dec.id}`,
      });
    } catch {
      d.executionStatus = "provider_failed";
      logAudit(d, "execution_blocked", actorId);
      fail("EXECUTION_BLOCKED", "provider settlement failed; no money movement is claimed", 502);
    } finally {
      executing.delete(d.id);
    }
    if (!settled || settled.status !== "settled"
        || typeof settled.settlementRef !== "string" || !settled.settlementRef
        || settled.buyerRefundMinor !== dec.buyerRefundMinor
        || settled.freelancerReleaseMinor !== dec.freelancerReleaseMinor
        || settled.feeMinor !== dec.feeMinor || settled.currency !== d.currency) {
      d.executionStatus = "provider_mismatch";
      logAudit(d, "execution_blocked", actorId);
      fail("EXECUTION_BLOCKED", "provider settlement was not confirmed for the exact split; reconciliation required", 502,
        { reconciliation: settled?.settlementRef ? "required" : "none" });
    }
    d.state = "executed"; d.executionStatus = "executed";
    d.settlementRef = settled.settlementRef; d.version += 1;
    logAudit(d, "executed", actorId);
    notify(d, d.buyerId, "dispute_executed"); notify(d, d.freelancerId, "dispute_executed");
    // Reputation learns the outcome only after real execution, and only as
    // a pending host event — never applied or claimed here.
    reputationOutbox.push({
      id: idGen(), tenantId: d.tenantId, disputeId: d.id, contractId: d.contractId,
      buyerId: d.buyerId, freelancerId: d.freelancerId, outcome: dec.outcome,
      buyerRefundMinor: dec.buyerRefundMinor, freelancerReleaseMinor: dec.freelancerReleaseMinor,
      status: "pending_host_delivery", at: stamp(),
    });
    return view(d, isParty(d, actorId) ? actorId : d.buyerId);
  }

  async function appeal(input = {}) {
    rejectUnknown(input, new Set(["tenantId", "actorId", "disputeId", "groundsBn", "groundsEn", "expectedVersion"]));
    const d = visibleRecord(reqId(input.tenantId, "tenantId"), reqId(input.actorId, "actorId"), reqId(input.disputeId, "disputeId"));
    if (!isParty(d, input.actorId)) fail("FORBIDDEN", "only a party can appeal", 403);
    if (d.state !== "decided_pending_execution" || !d.decision || d.decision.final) {
      fail("APPEAL_NOT_ALLOWED", "appeal is only open before execution of a non-final decision", 409);
    }
    if (d.appeal) fail("APPEAL_NOT_ALLOWED", "this decision was already appealed", 409);
    checkVersion(d, input.expectedVersion);
    const grounds = reqBilingual(input, "groundsBn", "groundsEn", 5000);
    d.appeal = {
      id: idGen(), appellantId: input.actorId, decisionId: d.decision.id,
      groundsBn: grounds.bn, groundsEn: grounds.en, status: "open", at: stamp(),
    };
    d.state = "appealed"; d.executionStatus = "suspended_by_appeal"; d.version += 1;
    logAudit(d, "appealed", input.actorId);
    notify(d, otherParty(d, input.actorId), "dispute_appealed");
    if (d.deciderId) notify(d, d.deciderId, "dispute_appealed");
    return view(d, input.actorId);
  }

  async function assignAppealDecider(input = {}) {
    rejectUnknown(input, new Set(["tenantId", "actorId", "actorRole", "disputeId", "deciderId", "conflictFree"]));
    const d = getOwned(reqId(input.tenantId, "tenantId"), reqId(input.disputeId, "disputeId"));
    const actorId = reqId(input.actorId, "actorId");
    const deciderId = reqId(input.deciderId, "deciderId");
    const selfClaim = actorId === deciderId && DECIDER_ROLES.has(input.actorRole);
    if (!OPS_ROLES.has(input.actorRole) && !selfClaim) fail("FORBIDDEN", "only operations or a mediator can assign the appeal decider", 403);
    if (input.conflictFree !== true) fail("VALIDATION", "conflictFree declaration is required", 422);
    if (d.state !== "appealed") fail("INVALID_STATE", "no appeal is open", 409);
    assertNeutral(d, deciderId);
    if (deciderId === d.deciderId) {
      fail("DECIDER_CONFLICT", "the appeal must be heard by a different decider", 422);
    }
    d.appealDeciderId = deciderId; d.version += 1;
    logAudit(d, "decider_assigned", actorId);
    notify(d, d.buyerId, "dispute_appeal_decider_assigned");
    notify(d, d.freelancerId, "dispute_appeal_decider_assigned");
    return view(d, deciderId);
  }

  async function decideAppeal(input = {}) {
    rejectUnknown(input, new Set(["tenantId", "actorId", "disputeId", "uphold",
      "outcome", "buyerRefundMinor", "freelancerReleaseMinor", "feeMinor", "feePayer",
      "rationaleBn", "rationaleEn", "citedEvidenceIds", "expectedVersion"]));
    const d = visibleRecord(reqId(input.tenantId, "tenantId"), reqId(input.actorId, "actorId"), reqId(input.disputeId, "disputeId"));
    if (d.state !== "appealed" || !d.appeal) fail("INVALID_STATE", "no appeal is open", 409);
    if (!d.appealDeciderId) fail("DECIDER_REQUIRED", "assign an appeal decider first", 409);
    if (input.actorId !== d.appealDeciderId) fail("FORBIDDEN", "only the assigned appeal decider can decide the appeal", 403);
    assertNeutral(d, input.actorId);
    if (typeof input.uphold !== "boolean") fail("VALIDATION", "uphold must be a boolean");
    checkVersion(d, input.expectedVersion);
    const rationale = reqBilingual(input, "rationaleBn", "rationaleEn", 5000);
    // Validate the overturn split before mutating anything, so a rejected
    // appeal decision leaves the appeal open and untouched.
    let overturn = null;
    if (!input.uphold) {
      if (!OUTCOMES.has(input.outcome) || input.outcome === "mutual_agreement") {
        fail("VALIDATION", "outcome must be full_release, full_refund or split");
      }
      const split = validateSplit(d, input);
      if (!Array.isArray(input.citedEvidenceIds) || input.citedEvidenceIds.length < 1) {
        fail("VALIDATION", "an appeal decision must cite at least one piece of evidence", 422);
      }
      const known = new Set(d.evidence.map((e) => e.id));
      for (const id of input.citedEvidenceIds) {
        if (!known.has(id)) fail("VALIDATION", "cited evidence does not belong to this dispute", 422);
      }
      overturn = { split };
    }
    d.appeal = { ...d.appeal, status: input.uphold ? "upheld" : "overturned", decidedBy: input.actorId };
    logAudit(d, "appeal_decided", input.actorId);
    if (input.uphold) {
      // Original decision stands and becomes final: executable, no re-appeal.
      const dec = d.decision;
      d.decision = deepFreeze({ ...dec, final: true, appealRationaleBn: rationale.bn, appealRationaleEn: rationale.en });
      d.state = "decided_pending_execution";
      d.executionStatus = escrowPort?.settleDispute ? "pending_execution" : "blocked_no_provider";
      d.version += 1;
      notify(d, d.buyerId, "dispute_appeal_decided"); notify(d, d.freelancerId, "dispute_appeal_decided");
      return view(d, input.actorId);
    }
    const supersededDecisionId = d.decision.id;
    recordDecision(d, {
      decidedBy: input.actorId, outcome: input.outcome, split: overturn.split, rationale,
      citedEvidenceIds: input.citedEvidenceIds, milestoneAllocations: null, final: true,
    });
    d.decision = deepFreeze({ ...d.decision, supersededDecisionId });
    return view(d, input.actorId);
  }

  async function withdrawDispute(input = {}) {
    rejectUnknown(input, new Set(["tenantId", "actorId", "disputeId", "mutualConsent", "expectedVersion"]));
    const d = visibleRecord(reqId(input.tenantId, "tenantId"), reqId(input.actorId, "actorId"), reqId(input.disputeId, "disputeId"));
    if (!isParty(d, input.actorId)) fail("FORBIDDEN", "only a party can withdraw", 403);
    checkVersion(d, input.expectedVersion);
    if (d.state === "withdrawn") return view(d, input.actorId);
    if (d.state !== "withdrawal_pending_unfreeze") {
      const openerAlone = input.actorId === d.openedBy && d.state === "awaiting_response";
      const mutual = input.mutualConsent === true && LIVE.has(d.state) && d.state !== "appealed";
      if (!openerAlone && !mutual) {
        fail("INVALID_STATE", "withdrawal needs the opener before response, or mutual consent", 409);
      }
      d.state = "withdrawal_pending_unfreeze"; d.version += 1;
      logAudit(d, "withdrawal_pending", input.actorId);
    }
    // Escrow stays frozen until the provider confirms the unfreeze.
    if (!escrowPort?.unfreeze) {
      fail("EXECUTION_BLOCKED", "escrow unfreeze port is not connected; funds remain frozen", 503);
    }
    let released;
    try {
      released = await escrowPort.unfreeze({
        tenantId: d.tenantId, contractId: d.contractId, disputeId: d.id,
        escrowRef: d.escrowRef, amountMinor: d.escrowHeldMinor, currency: d.currency,
        idempotencyKey: `dispute-unfreeze:${d.id}`,
      });
    } catch {
      fail("EXECUTION_BLOCKED", "escrow unfreeze failed; funds remain frozen", 502);
    }
    if (!released || released.status !== "unfrozen" || released.escrowRef !== d.escrowRef
        || released.amountMinor !== d.escrowHeldMinor || released.currency !== d.currency) {
      fail("EXECUTION_BLOCKED", "escrow unfreeze was not confirmed; funds remain frozen", 502);
    }
    d.state = "withdrawn"; d.pendingSettlement = null; d.version += 1;
    logAudit(d, "withdrawn", input.actorId);
    notify(d, otherParty(d, input.actorId), "dispute_withdrawn");
    return view(d, input.actorId);
  }

  function auditFor({ tenantId, actorId, disputeId } = {}) {
    const d = visibleRecord(reqId(tenantId, "tenantId"), reqId(actorId, "actorId"), reqId(disputeId, "disputeId"));
    return clone(audit.filter((a) => a.tenantId === d.tenantId && a.disputeId === d.id));
  }
  function notificationsFor({ tenantId, recipientId } = {}) {
    tenantId = reqId(tenantId, "tenantId"); recipientId = reqId(recipientId, "recipientId");
    return clone(outbox.filter((n) => n.tenantId === tenantId && n.recipientId === recipientId));
  }
  function reputationEventsFor({ tenantId, actorRole } = {}) {
    tenantId = reqId(tenantId, "tenantId");
    if (!OPS_ROLES.has(actorRole)) fail("FORBIDDEN", "only operations can read reputation events", 403);
    return clone(reputationOutbox.filter((e) => e.tenantId === tenantId));
  }
  function setEnabled(next = {}) {
    for (const k of ["opening", "decisions", "execution"]) {
      if (next[k] !== undefined) flags[k] = next[k] === true;
    }
    return { ...flags };
  }

  return {
    openDispute, getDispute, listMine, respondDispute, addEvidence,
    assignDecider, moveToReview, reopenEvidence, decide,
    proposeSettlement, respondSettlement, acknowledgeDecision,
    closeAppealWindow, executeDecision, appeal, assignAppealDecider,
    decideAppeal, withdrawDispute, auditFor, notificationsFor,
    reputationEventsFor, setEnabled,
  };
}

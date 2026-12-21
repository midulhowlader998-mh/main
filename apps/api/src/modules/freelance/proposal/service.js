import { createHash, randomUUID } from "node:crypto";
import { fail } from "./errors.js";
import { assertNoContactLeak } from "./contact-scan.js";

/**
 * Proposal submodule (steps 436-440). Standalone beside the freelance core:
 * it imports nothing from existing modules and owns no shared state. The
 * host injects ports — jobPort (published job), escrowPort (money hold),
 * reputationPort and portfolioPort (optional, honestly labelled when
 * absent). Acceptance is never faked: without a verified escrow hold there
 * is no accepted proposal and no contract.
 *
 * States: submitted -> in_discussion -> accepted / rejected / withdrawn /
 * expired. Money is integer minor units; milestone amounts sum exactly to
 * the total. Contact details are never stored, so none can leak pre-hire.
 */
export const PROPOSAL_STATES = Object.freeze([
  "submitted", "in_discussion", "accepted", "rejected", "withdrawn", "expired",
]);
const LIVE = new Set(["submitted", "in_discussion"]);
const REJECT_REASONS = new Set(["price", "fit", "timeline", "experience", "gig_filled", "other"]);
const FORBIDDEN_INPUT = new Set([
  "contactEmail", "contactPhone", "email", "phone", "whatsapp", "telegram",
  "rating", "reviews", "reputation", "accepted", "status", "escrowHeld",
  "escrowRef", "contractId", "feeBps", "isVerified", "hireCount",
]);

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
  const s = v.trim();
  assertNoContactLeak(s, field);
  return s;
}
function minor(v, field) {
  if (!Number.isSafeInteger(v) || v < 1) fail("VALIDATION", `${field} must be a positive integer (minor units)`);
  return v;
}
function rejectUnknown(input, allowed) {
  for (const k of Object.keys(input ?? {})) {
    if (FORBIDDEN_INPUT.has(k)) fail("FORBIDDEN_FIELD", `${k} must not be submitted`, 422, { field: k });
    if (!allowed.has(k)) fail("VALIDATION", `unknown field: ${k}`, 422, { field: k });
  }
}

const AUDIT_TEXT = {
  submitted: { bn: "প্রস্তাব জমা হয়েছে।", en: "Proposal submitted." },
  revised: { bn: "প্রস্তাব সংশোধিত হয়েছে।", en: "Proposal revised." },
  discussion: { bn: "আলোচনায় বার্তা যোগ হয়েছে।", en: "Discussion message added." },
  counter_offered: { bn: "পাল্টা প্রস্তাব দেওয়া হয়েছে।", en: "Counter-offer made." },
  counter_accepted: { bn: "পাল্টা প্রস্তাব গৃহীত হয়েছে।", en: "Counter-offer accepted." },
  counter_declined: { bn: "পাল্টা প্রস্তাব প্রত্যাখ্যাত হয়েছে।", en: "Counter-offer declined." },
  withdrawn: { bn: "প্রস্তাব প্রত্যাহার করা হয়েছে।", en: "Proposal withdrawn." },
  rejected: { bn: "প্রস্তাব প্রত্যাখ্যাত হয়েছে।", en: "Proposal rejected." },
  expired: { bn: "প্রস্তাবের মেয়াদ শেষ হয়েছে।", en: "Proposal expired." },
  accepted: { bn: "এসক্রো নিশ্চিত হয়ে প্রস্তাব গৃহীত হয়েছে।", en: "Proposal accepted after confirmed escrow hold." },
  escrow_failed: { bn: "এসক্রো নিশ্চিত হয়নি; বাছাই হয়নি।", en: "Escrow not confirmed; acceptance did not happen." },
};

export function createProposalService({
  jobPort = null, escrowPort = null, reputationPort = null, portfolioPort = null,
  clock = () => Date.now(), idGen = () => randomUUID(),
  feeBps = 1000, feePayer = "freelancer",
  limits = {}, enabled = {},
} = {}) {
  if (!Number.isSafeInteger(feeBps) || feeBps < 0 || feeBps > 5000) fail("VALIDATION", "feeBps must be 0-5000");
  if (!["freelancer", "buyer"].includes(feePayer)) fail("VALIDATION", "feePayer must be freelancer or buyer");
  const L = {
    maxLivePerProposer: 20, submissionsPerWindow: 10, discussionPerWindow: 30,
    identicalCoverLimit: 3, windowMs: 60 * 60 * 1000, ...limits,
  };
  const flags = { submissions: true, acceptance: true, ...enabled };

  const proposals = new Map(); // id -> record (tenantId inside, checked on every access)
  const contracts = new Map(); // id -> frozen snapshot
  const audit = [];            // append-only, bn/en, never carries cover/contact text
  const outbox = [];           // notifications pending host delivery, never "sent"
  const idempotency = new Map(); // tenant|actor|key -> proposalId
  const submissionLog = [];    // {tenantId, actorId, coverHash, jobId, at}
  const discussionLog = [];    // {tenantId, actorId, at}
  const acceptingJobs = new Set(); // tenant|jobId lock across the escrow await
  let seq = 0;

  const now = () => clock();
  function logAudit(p, action, actorId) {
    audit.push({
      seq: ++seq, tenantId: p.tenantId, proposalId: p.id, jobId: p.jobId,
      action, actorId, at: new Date(now()).toISOString(),
      messages: { ...AUDIT_TEXT[action] },
    });
  }
  function notify(p, recipientId, kind) {
    outbox.push({
      id: idGen(), tenantId: p.tenantId, proposalId: p.id, recipientId, kind,
      status: "pending_host_delivery", at: new Date(now()).toISOString(),
    });
  }
  function getOwned(tenantId, proposalId) {
    const p = proposals.get(proposalId);
    if (!p || p.tenantId !== tenantId) fail("NOT_FOUND", "proposal not found", 404);
    return p;
  }
  async function getJob(tenantId, jobId) {
    if (!jobPort?.getJob) fail("JOB_PORT_UNAVAILABLE", "job port is not connected", 503);
    const job = await jobPort.getJob({ tenantId, jobId });
    if (!job || job.tenantId !== tenantId || job.id !== jobId) fail("NOT_FOUND", "job not found", 404);
    return job;
  }
  function validateTerms(input, job) {
    const totalMinor = minor(input.totalMinor, "totalMinor");
    const currency = reqId(input.currency, "currency").toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) fail("VALIDATION", "currency must be an ISO 4217 code");
    if (job && currency !== job.currency) fail("VALIDATION", "currency must match the job currency", 422);
    if (job?.budgetMinor != null && totalMinor > job.budgetMinor) fail("VALIDATION", "totalMinor exceeds the job budget", 422);
    if (job?.minAmountMinor != null && totalMinor < job.minAmountMinor) fail("VALIDATION", "totalMinor is below the job minimum", 422);
    if (!Array.isArray(input.milestones) || input.milestones.length < 1 || input.milestones.length > 20) {
      fail("VALIDATION", "milestones must contain 1-20 items");
    }
    const milestones = input.milestones.map((m, i) => {
      rejectUnknown(m, new Set(["titleBn", "titleEn", "amountMinor", "deliveryNoteBn", "deliveryNoteEn"]));
      const titleBn = optText(m.titleBn, `milestones[${i}].titleBn`, 200);
      const titleEn = optText(m.titleEn, `milestones[${i}].titleEn`, 200);
      if (!titleBn && !titleEn) fail("VALIDATION", `milestones[${i}] needs a title in Bangla or English`);
      return {
        titleBn, titleEn, amountMinor: minor(m.amountMinor, `milestones[${i}].amountMinor`),
        deliveryNoteBn: optText(m.deliveryNoteBn, `milestones[${i}].deliveryNoteBn`, 1000),
        deliveryNoteEn: optText(m.deliveryNoteEn, `milestones[${i}].deliveryNoteEn`, 1000),
      };
    });
    const sum = milestones.reduce((a, m) => a + m.amountMinor, 0);
    if (sum !== totalMinor) fail("MILESTONE_SUM_MISMATCH", "milestone amounts must sum exactly to totalMinor", 422, { sum, totalMinor });
    if (!Number.isSafeInteger(input.deliveryDays) || input.deliveryDays < 1 || input.deliveryDays > 365) {
      fail("VALIDATION", "deliveryDays must be an integer 1-365");
    }
    const revisions = input.revisions ?? 0;
    if (!Number.isSafeInteger(revisions) || revisions < 0 || revisions > 20) fail("VALIDATION", "revisions must be an integer 0-20");
    return { totalMinor, currency, milestones, deliveryDays: input.deliveryDays, revisions };
  }
  function rateCheck(log, tenantId, actorId, cap) {
    const since = now() - L.windowMs;
    const count = log.filter((e) => e.tenantId === tenantId && e.actorId === actorId && e.at > since).length;
    if (count >= cap) fail("RATE_LIMITED", "rate limit exceeded", 429);
  }
  function publicView(p) {
    const v = clone(p);
    delete v.coverHash;
    return v;
  }
  function expireIfDue(p) {
    if (LIVE.has(p.state) && p.expiresAt && now() >= Date.parse(p.expiresAt)) {
      p.state = "expired"; p.version += 1;
      logAudit(p, "expired", "system"); notify(p, p.proposerId, "proposal_expired"); notify(p, p.jobOwnerId, "proposal_expired");
      return true;
    }
    return false;
  }

  async function submitProposal(input = {}) {
    rejectUnknown(input, new Set(["tenantId", "actorId", "jobId", "idempotencyKey", "coverBn", "coverEn",
      "totalMinor", "currency", "milestones", "deliveryDays", "revisions", "proofRefs", "expiresAt"]));
    const tenantId = reqId(input.tenantId, "tenantId");
    const actorId = reqId(input.actorId, "actorId");
    const jobId = reqId(input.jobId, "jobId");
    if (input.idempotencyKey !== undefined) {
      const prior = idempotency.get(`${tenantId}|${actorId}|${reqId(input.idempotencyKey, "idempotencyKey")}`);
      if (prior) return publicView(getOwned(tenantId, prior));
    }
    if (!flags.submissions) fail("MODULE_DISABLED", "proposal submissions are disabled", 503);
    const coverBn = optText(input.coverBn, "coverBn", 5000);
    const coverEn = optText(input.coverEn, "coverEn", 5000);
    if (!coverBn && !coverEn) fail("VALIDATION", "cover letter is required in Bangla or English");
    const proofRefs = input.proofRefs ?? [];
    if (!Array.isArray(proofRefs) || proofRefs.length > 10) fail("VALIDATION", "proofRefs must contain at most 10 items");
    for (const r of proofRefs) {
      // Opaque portfolio references only — a URL here is a contact/link leak.
      if (typeof r !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(r)) {
        fail("CONTACT_LEAK", "proofRefs must be opaque portfolio references, not links", 422, { field: "proofRefs" });
      }
    }
    const job = await getJob(tenantId, jobId);
    if (job.status !== "published" || (job.expiresAt && now() >= Date.parse(job.expiresAt))) {
      fail("JOB_NOT_OPEN", "job is not open for proposals", 409);
    }
    if (job.ownerId === actorId) fail("OWN_JOB", "cannot propose on your own job", 403);
    const terms = validateTerms(input, job);
    let expiresAt = null;
    if (input.expiresAt !== undefined && input.expiresAt !== null) {
      const t = Date.parse(input.expiresAt);
      if (Number.isNaN(t) || t <= now()) fail("VALIDATION", "expiresAt must be in the future");
      if (job.expiresAt && t > Date.parse(job.expiresAt)) fail("VALIDATION", "expiresAt cannot exceed the job expiry", 422);
      expiresAt = new Date(t).toISOString();
    }
    for (const p of proposals.values()) {
      expireIfDue(p);
      if (p.tenantId === tenantId && p.jobId === jobId && p.proposerId === actorId && LIVE.has(p.state)) {
        fail("DUPLICATE_PROPOSAL", "a live proposal already exists for this job", 409);
      }
    }
    const liveCount = [...proposals.values()].filter(
      (p) => p.tenantId === tenantId && p.proposerId === actorId && LIVE.has(p.state)).length;
    if (liveCount >= L.maxLivePerProposer) fail("RATE_LIMITED", "live proposal limit reached", 429);
    rateCheck(submissionLog, tenantId, actorId, L.submissionsPerWindow);
    const coverHash = hash((coverBn ?? coverEn).toLowerCase().replace(/\s+/g, " "));
    const since = now() - L.windowMs;
    const identicalJobs = new Set(submissionLog
      .filter((e) => e.tenantId === tenantId && e.actorId === actorId && e.coverHash === coverHash && e.at > since)
      .map((e) => e.jobId));
    if (!identicalJobs.has(jobId) && identicalJobs.size >= L.identicalCoverLimit) {
      fail("SPAM_DETECTED", "identical cover letter sent to too many jobs", 429);
    }
    // Portfolio proof: verified only through the host port, else labelled.
    let proofStatus = proofRefs.length ? "unverified_no_port" : "none";
    if (proofRefs.length && portfolioPort?.verifyRefs) {
      const ok = await portfolioPort.verifyRefs({ tenantId, ownerId: actorId, refs: [...proofRefs] });
      if (ok !== true) fail("VALIDATION", "proofRefs could not be verified as your portfolio work", 422);
      proofStatus = "verified_by_port";
    }
    const p = {
      id: idGen(), tenantId, jobId, jobOwnerId: job.ownerId, proposerId: actorId,
      state: "submitted", version: 1, coverBn, coverEn, coverHash,
      ...terms, proofRefs: [...proofRefs], proofStatus, expiresAt,
      pendingCounter: null, discussion: [], history: [],
      rejectionReason: null, contractId: null,
      submittedAt: new Date(now()).toISOString(),
    };
    proposals.set(p.id, p);
    submissionLog.push({ tenantId, actorId, coverHash, jobId, at: now() });
    if (input.idempotencyKey !== undefined) {
      idempotency.set(`${tenantId}|${actorId}|${input.idempotencyKey}`, p.id);
    }
    logAudit(p, "submitted", actorId); notify(p, job.ownerId, "proposal_submitted");
    return publicView(p);
  }

  function participantView(tenantId, actorId, proposalId) {
    const p = getOwned(tenantId, proposalId);
    expireIfDue(p);
    // Privacy: only the proposer and the job owner may see terms. Everyone
    // else gets NOT_FOUND so price/cover existence is not leaked.
    if (actorId !== p.proposerId && actorId !== p.jobOwnerId) fail("NOT_FOUND", "proposal not found", 404);
    return p;
  }

  async function getProposal({ tenantId, actorId, proposalId } = {}) {
    return publicView(participantView(reqId(tenantId, "tenantId"), reqId(actorId, "actorId"), reqId(proposalId, "proposalId")));
  }

  async function listForJob({ tenantId, actorId, jobId } = {}) {
    tenantId = reqId(tenantId, "tenantId"); actorId = reqId(actorId, "actorId"); jobId = reqId(jobId, "jobId");
    const job = await getJob(tenantId, jobId);
    const rows = [...proposals.values()].filter((p) => p.tenantId === tenantId && p.jobId === jobId);
    rows.forEach(expireIfDue);
    const visible = job.ownerId === actorId ? rows : rows.filter((p) => p.proposerId === actorId);
    return visible.map(publicView);
  }

  async function compareForJob({ tenantId, actorId, jobId } = {}) {
    tenantId = reqId(tenantId, "tenantId"); actorId = reqId(actorId, "actorId"); jobId = reqId(jobId, "jobId");
    const job = await getJob(tenantId, jobId);
    if (job.ownerId !== actorId) fail("FORBIDDEN", "only the job owner can compare proposals", 403);
    const rows = [...proposals.values()]
      .filter((p) => p.tenantId === tenantId && p.jobId === jobId);
    rows.forEach(expireIfDue);
    const cards = [];
    for (const p of rows.filter((r) => LIVE.has(r.state))) {
      let reputation = null; // honest empty when no port — never invented
      if (reputationPort?.summaryFor) {
        reputation = await reputationPort.summaryFor({ tenantId, userId: p.proposerId }) ?? null;
      }
      cards.push({
        proposalId: p.id, proposerId: p.proposerId, state: p.state, version: p.version,
        totalMinor: p.totalMinor, currency: p.currency,
        milestones: clone(p.milestones), deliveryDays: p.deliveryDays, revisions: p.revisions,
        proofRefs: [...p.proofRefs], proofStatus: p.proofStatus, reputation,
        expiresAt: p.expiresAt,
      });
    }
    cards.sort((a, b) => a.totalMinor - b.totalMinor || a.proposalId.localeCompare(b.proposalId));
    return { jobId, currency: job.currency, count: cards.length, cards };
  }

  async function reviseProposal(input = {}) {
    rejectUnknown(input, new Set(["tenantId", "actorId", "proposalId", "expectedVersion",
      "coverBn", "coverEn", "totalMinor", "currency", "milestones", "deliveryDays", "revisions"]));
    const p = participantView(reqId(input.tenantId, "tenantId"), reqId(input.actorId, "actorId"), reqId(input.proposalId, "proposalId"));
    if (input.actorId !== p.proposerId) fail("FORBIDDEN", "only the proposer can revise; the buyer must counter-offer", 403);
    if (!LIVE.has(p.state)) fail("INVALID_STATE", "only a live proposal can be revised", 409);
    if (p.pendingCounter) fail("INVALID_STATE", "respond to the pending counter-offer first", 409);
    if (input.expectedVersion !== undefined && input.expectedVersion !== p.version) {
      fail("VERSION_CONFLICT", "proposal version changed", 409);
    }
    const job = await getJob(p.tenantId, p.jobId);
    const terms = validateTerms({ ...input, currency: input.currency ?? p.currency }, job);
    const coverBn = input.coverBn === undefined ? p.coverBn : optText(input.coverBn, "coverBn", 5000);
    const coverEn = input.coverEn === undefined ? p.coverEn : optText(input.coverEn, "coverEn", 5000);
    if (!coverBn && !coverEn) fail("VALIDATION", "cover letter is required in Bangla or English");
    p.history.push({ version: p.version, totalMinor: p.totalMinor, milestones: clone(p.milestones) });
    Object.assign(p, terms, { coverBn, coverEn });
    p.version += 1;
    logAudit(p, "revised", input.actorId); notify(p, p.jobOwnerId, "proposal_revised");
    return publicView(p);
  }

  async function addDiscussionMessage(input = {}) {
    rejectUnknown(input, new Set(["tenantId", "actorId", "proposalId", "messageBn", "messageEn"]));
    const p = participantView(reqId(input.tenantId, "tenantId"), reqId(input.actorId, "actorId"), reqId(input.proposalId, "proposalId"));
    if (!LIVE.has(p.state)) fail("INVALID_STATE", "discussion is closed for this proposal", 409);
    const messageBn = optText(input.messageBn, "messageBn", 2000);
    const messageEn = optText(input.messageEn, "messageEn", 2000);
    if (!messageBn && !messageEn) fail("VALIDATION", "message is required in Bangla or English");
    rateCheck(discussionLog, p.tenantId, input.actorId, L.discussionPerWindow);
    discussionLog.push({ tenantId: p.tenantId, actorId: input.actorId, at: now() });
    p.discussion.push({ id: idGen(), authorId: input.actorId, messageBn, messageEn, at: new Date(now()).toISOString() });
    if (p.state === "submitted") p.state = "in_discussion";
    p.version += 1;
    logAudit(p, "discussion", input.actorId);
    notify(p, input.actorId === p.proposerId ? p.jobOwnerId : p.proposerId, "proposal_discussion");
    return publicView(p);
  }

  async function counterOffer(input = {}) {
    rejectUnknown(input, new Set(["tenantId", "actorId", "proposalId", "totalMinor", "currency",
      "milestones", "deliveryDays", "revisions", "messageBn", "messageEn"]));
    const p = participantView(reqId(input.tenantId, "tenantId"), reqId(input.actorId, "actorId"), reqId(input.proposalId, "proposalId"));
    if (input.actorId !== p.jobOwnerId) fail("FORBIDDEN", "only the job owner can counter-offer", 403);
    if (!LIVE.has(p.state)) fail("INVALID_STATE", "only a live proposal can receive a counter-offer", 409);
    if (p.pendingCounter) fail("INVALID_STATE", "a counter-offer is already pending", 409);
    const job = await getJob(p.tenantId, p.jobId);
    // A counter-offer is a separate event; it never silently edits terms.
    const terms = validateTerms({ ...input, currency: input.currency ?? p.currency,
      deliveryDays: input.deliveryDays ?? p.deliveryDays, revisions: input.revisions ?? p.revisions }, job);
    p.pendingCounter = {
      ...terms,
      messageBn: optText(input.messageBn, "messageBn", 2000),
      messageEn: optText(input.messageEn, "messageEn", 2000),
      offeredBy: input.actorId, at: new Date(now()).toISOString(),
    };
    p.state = "in_discussion"; p.version += 1;
    logAudit(p, "counter_offered", input.actorId); notify(p, p.proposerId, "proposal_counter_offered");
    return publicView(p);
  }

  async function respondCounter(input = {}) {
    rejectUnknown(input, new Set(["tenantId", "actorId", "proposalId", "accept"]));
    const p = participantView(reqId(input.tenantId, "tenantId"), reqId(input.actorId, "actorId"), reqId(input.proposalId, "proposalId"));
    if (input.actorId !== p.proposerId) fail("FORBIDDEN", "only the proposer can respond to a counter-offer", 403);
    if (!p.pendingCounter || !LIVE.has(p.state)) fail("INVALID_STATE", "no pending counter-offer", 409);
    if (typeof input.accept !== "boolean") fail("VALIDATION", "accept must be a boolean");
    if (input.accept) {
      const { messageBn, messageEn, offeredBy, at, ...terms } = p.pendingCounter;
      p.history.push({ version: p.version, totalMinor: p.totalMinor, milestones: clone(p.milestones) });
      Object.assign(p, terms);
      logAudit(p, "counter_accepted", input.actorId);
    } else {
      logAudit(p, "counter_declined", input.actorId);
    }
    p.pendingCounter = null; p.version += 1;
    notify(p, p.jobOwnerId, input.accept ? "proposal_counter_accepted" : "proposal_counter_declined");
    return publicView(p);
  }

  async function withdrawProposal({ tenantId, actorId, proposalId, expectedVersion } = {}) {
    const p = participantView(reqId(tenantId, "tenantId"), reqId(actorId, "actorId"), reqId(proposalId, "proposalId"));
    if (actorId !== p.proposerId) fail("FORBIDDEN", "only the proposer can withdraw", 403);
    if (expectedVersion !== undefined && expectedVersion !== p.version) fail("VERSION_CONFLICT", "proposal version changed", 409);
    if (!LIVE.has(p.state)) fail("INVALID_STATE", "only a live proposal can be withdrawn", 409);
    p.state = "withdrawn"; p.pendingCounter = null; p.version += 1;
    logAudit(p, "withdrawn", actorId); notify(p, p.jobOwnerId, "proposal_withdrawn");
    return publicView(p);
  }

  async function rejectProposal({ tenantId, actorId, proposalId, reasonCode = "other" } = {}) {
    const p = participantView(reqId(tenantId, "tenantId"), reqId(actorId, "actorId"), reqId(proposalId, "proposalId"));
    if (actorId !== p.jobOwnerId) fail("FORBIDDEN", "only the job owner can reject", 403);
    if (!REJECT_REASONS.has(reasonCode)) fail("VALIDATION", "unknown rejection reasonCode");
    if (!LIVE.has(p.state)) fail("INVALID_STATE", "only a live proposal can be rejected", 409);
    p.state = "rejected"; p.rejectionReason = reasonCode; p.pendingCounter = null; p.version += 1;
    logAudit(p, "rejected", actorId); notify(p, p.proposerId, "proposal_rejected");
    return publicView(p);
  }

  async function acceptProposal(input = {}) {
    rejectUnknown(input, new Set(["tenantId", "actorId", "proposalId", "expectedVersion", "consent"]));
    const tenantId = reqId(input.tenantId, "tenantId");
    const actorId = reqId(input.actorId, "actorId");
    const p = participantView(tenantId, actorId, reqId(input.proposalId, "proposalId"));
    if (actorId !== p.jobOwnerId) fail("FORBIDDEN", "only the job owner can accept", 403);
    if (input.consent !== true) fail("CONSENT_REQUIRED", "explicit consent to the contract terms is required", 422);
    if (!flags.acceptance) fail("MODULE_DISABLED", "proposal acceptance is disabled", 503);
    if (p.state === "expired") fail("PROPOSAL_EXPIRED", "proposal has expired", 409);
    if (!LIVE.has(p.state)) fail("INVALID_STATE", "only a live proposal can be accepted", 409);
    if (input.expectedVersion !== undefined && input.expectedVersion !== p.version) {
      fail("VERSION_CONFLICT", "proposal version changed", 409);
    }
    const job = await getJob(tenantId, p.jobId);
    if (job.status !== "published") fail("JOB_NOT_OPEN", "job is not open", 409);
    const versionAtStart = p.version;
    const lockKey = `${tenantId}|${p.jobId}`;
    if (acceptingJobs.has(lockKey)) fail("ACCEPT_IN_PROGRESS", "another acceptance is in progress for this job", 409);
    const feeMinor = Math.floor((p.totalMinor * feeBps) / 10000);
    const requiredHoldMinor = feePayer === "buyer" ? p.totalMinor + feeMinor : p.totalMinor;
    if (!escrowPort?.hold) {
      logAudit(p, "escrow_failed", actorId);
      fail("ESCROW_UNAVAILABLE", "escrow port is not connected; acceptance has not completed", 503);
    }
    acceptingJobs.add(lockKey);
    let hold;
    try {
      hold = await escrowPort.hold({
        tenantId, jobId: p.jobId, proposalId: p.id, buyerId: actorId,
        freelancerId: p.proposerId, amountMinor: requiredHoldMinor, currency: p.currency,
        idempotencyKey: `proposal-accept:${p.id}:v${p.version}`,
      });
    } catch {
      logAudit(p, "escrow_failed", actorId);
      fail("ESCROW_NOT_HELD", "escrow hold failed; acceptance has not completed", 502);
    } finally {
      acceptingJobs.delete(lockKey);
    }
    // Re-check after the await: a withdraw/revise during the hold must win
    // over a stale acceptance, and the hold then needs host reconciliation.
    if (!LIVE.has(p.state) || p.version !== versionAtStart) {
      logAudit(p, "escrow_failed", actorId);
      fail("VERSION_CONFLICT", "proposal changed during escrow hold; hold needs reconciliation, acceptance did not complete", 409,
        { escrowRef: hold?.escrowRef ?? null, reconciliation: "required" });
    }
    if (!hold || hold.status !== "held" || typeof hold.escrowRef !== "string" || !hold.escrowRef
        || hold.amountMinor !== requiredHoldMinor || hold.currency !== p.currency) {
      logAudit(p, "escrow_failed", actorId);
      fail("ESCROW_NOT_HELD", "escrow hold was not confirmed for the exact amount; acceptance has not completed", 502,
        { reconciliation: hold?.escrowRef ? "required" : "none" });
    }
    const snapshot = deepFreeze({
      id: idGen(), tenantId, jobId: p.jobId, proposalId: p.id, proposalVersion: p.version,
      buyerId: actorId, freelancerId: p.proposerId,
      totalMinor: p.totalMinor, currency: p.currency, milestones: clone(p.milestones),
      deliveryDays: p.deliveryDays, revisions: p.revisions,
      coverBn: p.coverBn, coverEn: p.coverEn, proofRefs: [...p.proofRefs],
      feeBps, feePayer, feeMinor,
      freelancerNetMinor: feePayer === "freelancer" ? p.totalMinor - feeMinor : p.totalMinor,
      escrowRef: hold.escrowRef, escrowHeldMinor: requiredHoldMinor,
      state: "escrow_held", // work may start only from here, never before
      acceptedAt: new Date(now()).toISOString(),
    });
    const contract = { ...snapshot, snapshotHash: hash(JSON.stringify(snapshot)) };
    contracts.set(contract.id, deepFreeze(contract));
    p.state = "accepted"; p.pendingCounter = null; p.contractId = contract.id; p.version += 1;
    logAudit(p, "accepted", actorId); notify(p, p.proposerId, "proposal_accepted");
    // Single-hire job: remaining live proposals close openly, not silently.
    if (job.singleHire !== false) {
      for (const other of proposals.values()) {
        if (other.tenantId === tenantId && other.jobId === p.jobId && other.id !== p.id && LIVE.has(other.state)) {
          other.state = "rejected"; other.rejectionReason = "gig_filled";
          other.pendingCounter = null; other.version += 1;
          logAudit(other, "rejected", actorId); notify(other, other.proposerId, "proposal_rejected");
        }
      }
    }
    return { proposal: publicView(p), contract: clone(contract) };
  }

  async function getContract({ tenantId, actorId, contractId } = {}) {
    tenantId = reqId(tenantId, "tenantId"); actorId = reqId(actorId, "actorId");
    const c = contracts.get(reqId(contractId, "contractId"));
    if (!c || c.tenantId !== tenantId || (actorId !== c.buyerId && actorId !== c.freelancerId)) {
      fail("NOT_FOUND", "contract not found", 404);
    }
    return clone(c);
  }

  async function expireDue({ tenantId } = {}) {
    tenantId = reqId(tenantId, "tenantId");
    let expired = 0;
    for (const p of proposals.values()) if (p.tenantId === tenantId && expireIfDue(p)) expired += 1;
    return { expired };
  }

  function auditFor({ tenantId, actorId, proposalId } = {}) {
    const p = participantView(reqId(tenantId, "tenantId"), reqId(actorId, "actorId"), reqId(proposalId, "proposalId"));
    return clone(audit.filter((a) => a.tenantId === p.tenantId && a.proposalId === p.id));
  }
  function notificationsFor({ tenantId, recipientId } = {}) {
    tenantId = reqId(tenantId, "tenantId"); recipientId = reqId(recipientId, "recipientId");
    return clone(outbox.filter((n) => n.tenantId === tenantId && n.recipientId === recipientId));
  }
  function setEnabled(next = {}) {
    if (next.submissions !== undefined) flags.submissions = next.submissions === true;
    if (next.acceptance !== undefined) flags.acceptance = next.acceptance === true;
    return { ...flags };
  }

  return {
    submitProposal, getProposal, listForJob, compareForJob, reviseProposal,
    addDiscussionMessage, counterOffer, respondCounter, withdrawProposal,
    rejectProposal, acceptProposal, getContract, expireDue,
    auditFor, notificationsFor, setEnabled,
  };
}

import { createHash } from "node:crypto";
import { EVENT_TYPES, weightOf } from "./events.js";
import { computeScore, contributionBreakdown } from "./score.js";
import { SUSPENDING_STATES } from "./disputes.js";
import { fail } from "./errors.js";

/**
 * Subject-facing explanation of a reputation score: every ledger
 * entry for the subject, what it contributed (or why it counts for
 * nothing), and whether/how it can be disputed. This is the
 * due-process surface of the ledger — a score nobody can inspect
 * or appeal is a defamation risk, however accurate the arithmetic.
 *
 * Privacy: the subject sees a pseudonymous actorRef, never the
 * actor's id, referenceId or metadata (retaliation / PII path).
 * Ops/moderator viewers see actorId + referenceId for adjudication.
 * The one exception is a system action's stated reason
 * (sanction / content_removed metadata.reason): the subject is
 * entitled to know why; its absence is reported, not hidden.
 */

export const DISPUTE_WINDOW_MS = 90 * 86_400_000;

export const EVENT_LABELS = Object.freeze({
  review: { bn: "পর্যালোচনা", en: "Review" },
  endorsement: { bn: "সমর্থন", en: "Endorsement" },
  transaction_completed: { bn: "সম্পন্ন লেনদেন", en: "Completed transaction" },
  transaction_disputed: { bn: "বিতর্কিত লেনদেন", en: "Disputed transaction" },
  content_approved: { bn: "অনুমোদিত বিষয়বস্তু", en: "Approved content" },
  content_removed: { bn: "সরানো বিষয়বস্তু", en: "Removed content" },
  verification_completed: { bn: "পরিচয় যাচাই", en: "Identity verification" },
  sanction: { bn: "নিষেধাজ্ঞা", en: "Sanction" },
  sanction_lifted: { bn: "নিষেধাজ্ঞা প্রত্যাহার", en: "Sanction lifted" },
  event_cleared: { bn: "পর্যালোচনায় ছাড়", en: "Cleared on review" },
  event_rejected: { bn: "পর্যালোচনায় বাতিল", en: "Rejected on review" },
  event_reversed: { bn: "ঘটনা উল্টানো", en: "Event reversed" },
  dispute_opened: { bn: "আপত্তি খোলা", en: "Dispute opened" },
  dispute_resolved: { bn: "আপত্তির সিদ্ধান্ত", en: "Dispute decided" },
});

export const STATUS_LABELS = Object.freeze({
  counted: { bn: "গণনায় আছে", en: "Counted" },
  flagged_pending: { bn: "পর্যালোচনার অপেক্ষায়, গণনায় নেই", en: "Awaiting review, not counted" },
  dispute_suspended: { bn: "আপত্তির কারণে স্থগিত", en: "Suspended while disputed" },
  dispute_upheld: { bn: "আপত্তি গৃহীত, গণনায় নেই", en: "Dispute upheld, not counted" },
  rejected: { bn: "বাতিল, গণনায় নেই", en: "Rejected, not counted" },
  reversed: { bn: "উল্টানো, গণনায় নেই", en: "Reversed, not counted" },
  sanction_lifted: { bn: "প্রত্যাহার করা, গণনায় নেই", en: "Lifted, not counted" },
  duplicate_verification: { bn: "যাচাই একবারই গণনা হয়", en: "Verification counts once" },
  other_context: { bn: "অন্য প্রসঙ্গের ঘটনা", en: "Different context" },
  record_only: { bn: "শুধু নথি, মানে প্রভাব নেই", en: "Record only, no score effect" },
});

export const TIER_LABELS = Object.freeze({
  new: { bn: "নতুন", en: "New" },
  emerging: { bn: "গড়ে উঠছে", en: "Emerging" },
  established: { bn: "প্রতিষ্ঠিত", en: "Established" },
  trusted: { bn: "আস্থাভাজন", en: "Trusted" },
  exemplary: { bn: "অনুকরণীয়", en: "Exemplary" },
  at_risk: { bn: "ঝুঁকিতে", en: "At risk" },
});

const actorRef = (actorId) =>
  `actor-${createHash("sha256").update(actorId).digest("hex").slice(0, 12)}`;
const round2 = (n) => Math.round(n * 100) / 100;
const round4 = (n) => Math.round(n * 10000) / 10000;

/**
 * Build the explanation. `entries` are the subject's ledger entries
 * (seq order), `disputes` the subject's disputes. Viewer must
 * already be authorized by the caller (service.getExplanation).
 */
export function buildExplanation({ subjectId, entries, disputes = [],
  now = Date.now(), halfLifeDays, context, privilegedViewer = false }) {
  const suspendedIds = new Set(disputes
    .filter((d) => SUSPENDING_STATES.has(d.state)).map((d) => d.eventId));
  const score = computeScore(entries, { now, halfLifeDays, context,
    excludedIds: suspendedIds });
  const { rows } = contributionBreakdown(entries, { now, halfLifeDays,
    context, excludedIds: suspendedIds });
  const contributionById = new Map(rows.map((r) => [r.entry.id, r]));

  const cleared = new Set(), excludedBy = new Map();
  for (const e of entries) {
    if (e.type === "event_cleared") cleared.add(e.targetEventId);
    if (e.type === "event_rejected") excludedBy.set(e.targetEventId, "rejected");
    if (e.type === "event_reversed") excludedBy.set(e.targetEventId, "reversed");
    if (e.type === "sanction_lifted") excludedBy.set(e.targetEventId, "sanction_lifted");
  }
  const disputeByEvent = new Map(disputes.map((d) => [d.eventId, d]));

  const outRows = entries.map((e) => {
    const contribution = contributionById.get(e.id);
    const dispute = disputeByEvent.get(e.id) ?? null;
    let status;
    if (weightOf(e) === 0) status = "record_only";
    else if (excludedBy.has(e.id)) status = excludedBy.get(e.id);
    else if (dispute && ["upheld", "final_upheld"].includes(dispute.state))
      status = "dispute_upheld";
    else if (suspendedIds.has(e.id)) status = "dispute_suspended";
    else if (e.disposition === "flagged" && !cleared.has(e.id))
      status = "flagged_pending";
    else if (context && e.context !== context) status = "other_context";
    else if (contribution && !contribution.counted)
      status = contribution.skipReason;
    else status = "counted";

    const windowEndsAt = Date.parse(e.createdAt) + DISPUTE_WINDOW_MS;
    const disputable = weightOf(e) !== 0 && !dispute &&
      status === "counted" && now <= windowEndsAt;
    const systemReason = ["sanction", "content_removed"].includes(e.type)
      ? (typeof e.metadata?.reason === "string" ? e.metadata.reason : null)
      : undefined;
    return {
      eventId: e.id, seq: e.seq, type: e.type,
      label: EVENT_LABELS[e.type] ?? { bn: e.type, en: e.type },
      context: e.context, rating: e.rating ?? null,
      createdAt: e.createdAt,
      ...(privilegedViewer
        ? { actorId: e.actorId, referenceId: e.referenceId ?? null }
        : { actorRef: actorRef(e.actorId) }),
      weight: weightOf(e),
      decay: contribution ? round4(contribution.decay) : null,
      repeatIndex: contribution?.repeatIndex ?? null,
      contribution: contribution?.counted ? round4(contribution.contribution) : 0,
      status, statusLabel: STATUS_LABELS[status],
      flags: [...(e.flags ?? [])],
      ...(systemReason !== undefined
        ? { systemReason, reasonMissing: systemReason === null } : {}),
      appeal: {
        disputable,
        disputeWindowEndsAt: new Date(windowEndsAt).toISOString(),
        disputeState: dispute?.state ?? null,
        // One dispute per event, ever; withdrawing is final.
        guidance: {
          bn: disputable
            ? "এই ঘটনায় একবার আপত্তি করা যাবে; আপত্তি তুলে নিলে আবার করা যাবে না।"
            : dispute
              ? "এই ঘটনায় আপত্তি আগেই হয়েছে; নতুন আপত্তি করা যাবে না।"
              : "এই ঘটনায় এখন আপত্তি করা যাবে না।",
          en: disputable
            ? "This event can be disputed once; withdrawing a dispute is final."
            : dispute
              ? "This event was already disputed; it cannot be disputed again."
              : "This event cannot be disputed now.",
        },
      },
    };
  });

  const rowsRaw = round2(outRows.reduce((sum, r) => sum + r.contribution, 0));
  return {
    subjectId, context: context ?? null,
    score: score.score, uncappedScore: score.uncappedScore,
    tier: score.tier, tierLabel: TIER_LABELS[score.tier],
    confidence: score.confidence, raw: score.raw,
    positive: score.positive, negative: score.negative,
    events: score.events, distinctActors: score.distinctActors,
    sanctionActive: score.sanctionActive,
    sanctionCapApplied: score.sanctionActive && score.uncappedScore > 299,
    isEmpty: entries.length === 0,
    emptyNote: entries.length === 0 ? {
      bn: "এখনো কোনো ঘটনা নেই। ৫০০ হলো নিরপেক্ষ শুরু, অর্জিত মান নয়।",
      en: "No events yet. 500 is the neutral starting point, not an earned score.",
    } : null,
    // Counted proof the displayed rows explain the displayed score.
    totals: { rowsRaw, raw: score.raw,
      matches: Math.abs(rowsRaw - score.raw) <= 0.01 },
    rows: outRows,
    computedAt: score.computedAt,
  };
}

export function assertExplanationViewer(subjectId, { viewerId, viewerRole } = {}) {
  if (viewerId === subjectId) return false;
  if (["ops", "moderator", "system"].includes(viewerRole)) return true;
  fail("FORBIDDEN", "only the subject or a moderator can view this explanation");
}

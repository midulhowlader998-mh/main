import { EVENT_TYPES, weightOf } from "./events.js";
import { fail } from "./errors.js";

const DAY = 86_400_000;
export const DEFAULT_LIMITS = Object.freeze({
  actorPerDay: 30,          // one actor minting reputation at volume
  actorToSubjectPerDay: 3,  // one actor inflating one subject
  subjectPositivePerHour: 20, // burst on one subject -> flag, don't reject
  subjectNegativePerHour: 10, // brigading: negative harm lands faster
  ringWindowDays: 14,
});

/**
 * Pre-append checks. Hard violations throw; suspicious-but-possible patterns
 * return flags and the entry is appended as "flagged" (excluded from score
 * until a moderator clears it) — honest users caught by a heuristic get a
 * review path instead of a silent rejection, and the attempt stays auditable.
 */
export function checkAntiGaming(entries, candidate, { now = Date.now(), limits = {} } = {}) {
  const L = { ...DEFAULT_LIMITS, ...limits };
  const def = EVENT_TYPES[candidate.type];
  const flags = [];
  if (def.peer && candidate.actorId === candidate.subjectId)
    fail("SELF_REVIEW", "an account cannot review, endorse or transact with itself");
  if (def.needsReference && entries.some((e) => e.actorId === candidate.actorId &&
      e.subjectId === candidate.subjectId && e.type === candidate.type &&
      e.referenceId === candidate.referenceId))
    fail("DUPLICATE_EVENT", "this actor already recorded this event for this reference");
  if (!def.peer) return { flags };

  const age = (e) => now - Date.parse(e.createdAt);
  const mine = entries.filter((e) => e.actorId === candidate.actorId &&
    EVENT_TYPES[e.type]?.peer && age(e) >= 0 && age(e) < DAY);
  if (mine.length >= L.actorPerDay)
    fail("VELOCITY_LIMIT", `actor exceeded ${L.actorPerDay} reputation events per day`);
  if (mine.filter((e) => e.subjectId === candidate.subjectId).length >= L.actorToSubjectPerDay)
    fail("VELOCITY_LIMIT", `actor exceeded ${L.actorToSubjectPerDay} events for one subject per day`);

  if (weightOf(candidate) > 0) {
    const burst = entries.filter((e) => e.subjectId === candidate.subjectId &&
      weightOf(e) > 0 && age(e) >= 0 && age(e) < 3_600_000).length;
    if (burst >= L.subjectPositivePerHour) flags.push("positive_burst");
    flags.push(...detectRing(entries, candidate, L.ringWindowDays, now));
  }
  if (weightOf(candidate) < 0) {
    // Brigading: many actors piling negative events onto one subject
    // in an hour. Flagged (excluded until a moderator clears), not
    // rejected, so a genuine wave of complaints keeps a review path.
    const burst = entries.filter((e) => e.subjectId === candidate.subjectId &&
      weightOf(e) < 0 && age(e) >= 0 && age(e) < 3_600_000).length;
    if (burst >= L.subjectNegativePerHour) flags.push("negative_burst");
    // Retaliation: the subject recently rated the actor negatively.
    const retaliation = entries.some((e) => EVENT_TYPES[e.type]?.peer &&
      weightOf(e) < 0 && e.actorId === candidate.subjectId &&
      e.subjectId === candidate.actorId &&
      age(e) >= 0 && age(e) < L.ringWindowDays * DAY);
    if (retaliation) flags.push("retaliatory_negative");
  }
  return { flags };
}

/** Reciprocal praise (A->B then B->A) and 3-cycles (A->B->C->A), recent + positive only. */
export function detectRing(entries, candidate, windowDays = 14, now = Date.now()) {
  const recent = entries.filter((e) => weightOf(e) > 0 && EVENT_TYPES[e.type]?.peer &&
    now - Date.parse(e.createdAt) >= 0 &&
    now - Date.parse(e.createdAt) < windowDays * DAY);
  const edge = (from, to) => recent.some((e) => e.actorId === from && e.subjectId === to);
  const { actorId: a, subjectId: b } = candidate;
  const flags = [];
  if (edge(b, a)) flags.push("reciprocal_positive");
  // A->B closes a 3-cycle if some C has B->C and C->A.
  const viaB = new Set(recent.filter((e) => e.actorId === b).map((e) => e.subjectId));
  if ([...viaB].some((c) => c !== a && c !== b && edge(c, a))) flags.push("positive_cycle_3");
  return flags;
}

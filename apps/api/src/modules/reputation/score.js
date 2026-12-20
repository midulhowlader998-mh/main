import { weightOf, CONTEXTS } from "./events.js";

const DAY = 86_400_000;
export const DEFAULT_HALF_LIFE_DAYS = 180;

/**
 * Fold bookkeeping entries into the set of entries that currently count.
 * Flagged entries count only after event_cleared; event_rejected /
 * event_reversed permanently exclude their target; sanction_lifted excludes
 * its target sanction; dispute-suspended ids (from the dispute store) are
 * excluded while a dispute is live or upheld. Nothing is ever mutated.
 */
export function resolveEffective(entries, { excludedIds = new Set() } = {}) {
  const cleared = new Set(), excluded = new Set(excludedIds);
  for (const e of entries) {
    if (e.type === "event_cleared") cleared.add(e.targetEventId);
    if (["event_rejected", "event_reversed", "sanction_lifted"].includes(e.type))
      excluded.add(e.targetEventId);
  }
  return entries.filter((e) =>
    weightOf(e) !== 0 && !excluded.has(e.id) &&
    (e.disposition !== "flagged" || cleared.has(e.id)));
}

export const decayFactor = (ageMs, halfLifeDays = DEFAULT_HALF_LIFE_DAYS) =>
  Math.pow(0.5, Math.max(0, ageMs) / (halfLifeDays * DAY));

/**
 * Score 0-1000, neutral 500. Contributions decay with a half-life (old glory
 * and old sins both fade), repeat contributions from the same actor diminish
 * as 1/sqrt(n) (one fan or one enemy cannot dominate), and verification
 * counts once. Confidence reflects distinct-actor volume, so a new account
 * at 500 is visibly different from an established account at 500.
 */
export function computeScore(entries, { now = Date.now(), halfLifeDays = DEFAULT_HALF_LIFE_DAYS,
  context, excludedIds } = {}) {
  const effective = resolveEffective(entries, { excludedIds })
    .filter((e) => !context || e.context === context)
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  const perActor = new Map();
  let raw = 0, positive = 0, negative = 0, verificationCounted = false;
  const byContext = Object.fromEntries(CONTEXTS.map((c) => [c, { events: 0, raw: 0 }]));
  const counts = {};
  for (const e of effective) {
    if (e.type === "verification_completed") {
      if (verificationCounted) continue;
      verificationCounted = true;
    }
    const n = (perActor.get(e.actorId) ?? 0) + 1;
    perActor.set(e.actorId, n);
    const contribution = weightOf(e) * decayFactor(now - Date.parse(e.createdAt), halfLifeDays)
      / Math.sqrt(n);
    raw += contribution;
    if (contribution > 0) positive += contribution; else negative += -contribution;
    byContext[e.context].events++; byContext[e.context].raw += contribution;
    counts[e.type] = (counts[e.type] ?? 0) + 1;
  }
  let score = Math.round(500 + 500 * Math.tanh(raw / 50));
  // An active (not lifted, not decayed away) sanction caps trust hard.
  const sanctionActive = effective.some((e) => e.type === "sanction" &&
    now - Date.parse(e.createdAt) < halfLifeDays * DAY);
  if (sanctionActive) score = Math.min(score, 299);
  const distinctActors = perActor.size;
  const confidence = Math.round((1 - Math.exp(-distinctActors / 10)) * 100) / 100;
  const tier = effective.length < 3 ? "new"
    : sanctionActive || score < 400 ? "at_risk"
    : score >= 850 && confidence >= 0.6 ? "exemplary"
    : score >= 700 ? "trusted"
    : score >= 550 ? "established" : "emerging";
  for (const c of CONTEXTS) byContext[c].raw = Math.round(byContext[c].raw * 100) / 100;
  return { score, tier, confidence, raw: Math.round(raw * 100) / 100,
    positive: Math.round(positive * 100) / 100, negative: Math.round(negative * 100) / 100,
    events: effective.length, distinctActors, counts, byContext, sanctionActive,
    halfLifeDays, computedAt: new Date(now).toISOString() };
}

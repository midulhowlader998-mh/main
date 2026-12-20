// Badges are derived from the ledger + score, never granted by hand.
// `permanent` badges (identity verification) survive score changes; the rest
// are revoked when criteria stop holding, so a badge always means "true now".
export const BADGES = Object.freeze([
  { id: "verified_identity", label: "Verified identity", permanent: true,
    test: (s) => (s.counts.verification_completed ?? 0) >= 1 },
  { id: "first_transaction", label: "First completed transaction", permanent: true,
    test: (s) => (s.counts.transaction_completed ?? 0) >= 1 },
  { id: "reliable_commerce", label: "Reliable in commerce",
    test: (s) => s.byContext.commerce.events >= 25 && s.score >= 650 && !s.sanctionActive },
  { id: "trusted_member", label: "Trusted member",
    test: (s) => s.score >= 700 && s.distinctActors >= 20 && !s.sanctionActive },
  { id: "exemplary_member", label: "Exemplary member",
    test: (s) => s.tier === "exemplary" },
  { id: "community_mentor", label: "Community mentor",
    test: (s) => s.byContext.learning.events + s.byContext.community.events >= 20 && s.score >= 600 },
  { id: "clean_record", label: "Clean record",
    test: (s) => s.events >= 50 && !s.sanctionActive &&
      !(s.counts.content_removed > 0) && !(s.counts.transaction_disputed > 0) },
]);

export const qualifyingBadges = (scoreResult) =>
  BADGES.filter((b) => b.test(scoreResult)).map((b) => b.id);

import { fail } from "./errors.js";
import { cleanReason } from "./events.js";

export const APPEAL_WINDOW_MS = 30 * 86_400_000;

// open -> under_review -> upheld | rejected | withdrawn
// upheld | rejected -> appealed -> final_upheld | final_rejected
// While open/under_review/appealed the disputed event is suspended from the
// score; upheld/final_upheld excludes it for good; rejected/final_rejected
// restores it. "Upheld" means the dispute succeeded (event was unfair/wrong).
// final_* names the DISPUTE outcome, not the appeal outcome: upheld ->
// appealed -> final_rejected means the appeal reversed the first decision
// and the event counts again.
export const DISPUTE_STATES = Object.freeze(
  ["open", "under_review", "upheld", "rejected", "withdrawn", "appealed", "final_upheld", "final_rejected"]);
export const SUSPENDING_STATES = new Set(["open", "under_review", "appealed", "upheld", "final_upheld"]);
const TRANSITIONS = {
  open: ["under_review", "withdrawn"],
  under_review: ["upheld", "rejected", "withdrawn"],
  upheld: ["appealed"], rejected: ["appealed"],
  appealed: ["final_upheld", "final_rejected"],
  withdrawn: [], final_upheld: [], final_rejected: [],
};
export const canTransition = (from, to) => (TRANSITIONS[from] ?? []).includes(to);

export function transitionDispute(dispute, to, { by, reason, now = Date.now() } = {}) {
  if (!canTransition(dispute.state, to))
    fail("INVALID_TRANSITION", `dispute cannot move ${dispute.state} -> ${to}`);
  const isParty = by === dispute.openedBy || by === dispute.subjectId ||
    by === dispute.actorId;
  // under_review is administrative (no decision), so a party who is
  // also a moderator may move it there; deciding is what is banned.
  if (["upheld", "rejected", "final_upheld", "final_rejected"].includes(to)) {
    // No self-adjudication: neither party to the event decides its dispute.
    if (isParty)
      fail("SELF_ADJUDICATION", "a party to the event cannot decide its dispute");
    // The appeal is heard by a different adjudicator than the first
    // decision, or it is not an appeal at all.
    if (to.startsWith("final_")) {
      const first = [...dispute.history].reverse()
        .find((h) => ["upheld", "rejected"].includes(h.state));
      if (first && first.by === by)
        fail("SELF_ADJUDICATION",
          "the final appeal decision needs a different adjudicator");
    }
    reason = cleanReason(reason, { code: "INVALID_TRANSITION",
      field: "a decision" });
  }
  if (to === "withdrawn" && by !== dispute.openedBy)
    fail("FORBIDDEN", "only the opener can withdraw a dispute");
  if (to === "appealed") {
    if (dispute.appealedOnce) fail("INVALID_TRANSITION", "a dispute can be appealed only once");
    // The loser appeals: subject lost when rejected, actor lost when upheld.
    const loser = dispute.state === "rejected" ? dispute.subjectId : dispute.actorId;
    if (by !== loser) fail("FORBIDDEN", "only the party who lost the decision can appeal");
    const decided = [...dispute.history].reverse()
      .find((h) => ["upheld", "rejected"].includes(h.state));
    if (decided && now - Date.parse(decided.at) > APPEAL_WINDOW_MS)
      fail("APPEAL_WINDOW_CLOSED", "appeals must be filed within 30 days of the decision");
    reason = cleanReason(reason, { code: "INVALID_TRANSITION",
      field: "an appeal" });
  }
  dispute.state = to;
  if (to === "appealed") dispute.appealedOnce = true;
  dispute.history.push(Object.freeze({ state: to, by, reason: reason ?? null,
    at: new Date(now).toISOString() }));
  return dispute;
}

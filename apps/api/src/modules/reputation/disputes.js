import { fail } from "./errors.js";

// open -> under_review -> upheld | rejected | withdrawn
// upheld | rejected -> appealed -> final_upheld | final_rejected
// While open/under_review/appealed the disputed event is suspended from the
// score; upheld/final_upheld excludes it for good; rejected/final_rejected
// restores it. "Upheld" means the dispute succeeded (event was unfair/wrong).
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
  if (["upheld", "rejected", "final_upheld", "final_rejected"].includes(to)) {
    if (!reason) fail("INVALID_TRANSITION", "a decision requires a reason");
    // No self-adjudication: neither party to the event decides its dispute.
    if (by === dispute.openedBy || by === dispute.subjectId || by === dispute.actorId)
      fail("SELF_ADJUDICATION", "a party to the event cannot decide its dispute");
  }
  if (to === "withdrawn" && by !== dispute.openedBy)
    fail("FORBIDDEN", "only the opener can withdraw a dispute");
  if (to === "appealed") {
    if (dispute.appealedOnce) fail("INVALID_TRANSITION", "a dispute can be appealed only once");
    if (!reason) fail("INVALID_TRANSITION", "an appeal requires a reason");
    // The loser appeals: subject lost when rejected, actor lost when upheld.
    const loser = dispute.state === "rejected" ? dispute.subjectId : dispute.actorId;
    if (by !== loser) fail("FORBIDDEN", "only the party who lost the decision can appeal");
  }
  dispute.state = to;
  if (to === "appealed") dispute.appealedOnce = true;
  dispute.history.push(Object.freeze({ state: to, by, reason: reason ?? null,
    at: new Date(now).toISOString() }));
  return dispute;
}

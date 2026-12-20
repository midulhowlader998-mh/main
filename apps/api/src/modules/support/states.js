/**
 * Ticket state machine + controlled vocabularies.
 *
 * States:
 *   new              created, no agent has picked it up / replied publicly
 *   open             being worked
 *   pending_customer waiting on the requester   (SLA clock PAUSED)
 *   on_hold          waiting on something else  (SLA clock PAUSED)
 *   resolved         agent believes it is fixed; requester may confirm
 *                    (close), reopen, or rate (CSAT)
 *   closed           terminal, except reopen within REOPEN_WINDOW_MS
 *
 * There are no self-transitions and no transition that skips the machine:
 * every status change is checked against TRANSITIONS, so a ticket can
 * never silently jump e.g. closed -> pending_customer.
 */
export const TICKET_STATES = Object.freeze([
  "new", "open", "pending_customer", "on_hold", "resolved", "closed",
]);

export const TRANSITIONS = Object.freeze({
  new: Object.freeze(["open", "pending_customer", "on_hold", "resolved", "closed"]),
  open: Object.freeze(["pending_customer", "on_hold", "resolved", "closed"]),
  pending_customer: Object.freeze(["open", "on_hold", "resolved", "closed"]),
  on_hold: Object.freeze(["open", "pending_customer", "resolved", "closed"]),
  resolved: Object.freeze(["open", "closed"]),
  closed: Object.freeze(["open"]),
});

/** States in which the SLA clock does not advance. */
export const PAUSED_STATES = Object.freeze(["pending_customer", "on_hold"]);
/** States that still need work (not resolved/closed). */
export const ACTIVE_STATES = Object.freeze(["new", "open", "pending_customer", "on_hold"]);

export const canTransition = (from, to) =>
  Boolean(TRANSITIONS[from]?.includes(to));

export const PRIORITIES = Object.freeze(["low", "normal", "high", "urgent"]);
/** One escalation step up; urgent stays urgent. */
export const escalatedPriority = (p) =>
  PRIORITIES[Math.min(PRIORITIES.indexOf(p) + 1, PRIORITIES.length - 1)];

export const CATEGORIES = Object.freeze([
  "general", "technical", "billing", "account", "abuse_report", "other",
]);
export const CHANNELS = Object.freeze(["web", "email", "chat", "api", "phone"]);
export const ACTOR_ROLES = Object.freeze(["requester", "agent", "admin"]);
export const MESSAGE_VISIBILITIES = Object.freeze(["public", "internal"]);

/** A closed ticket may be reopened for 14 days; after that, open a new one. */
export const REOPEN_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
/** Resolved tickets auto-close after 72h without a requester reply (sweep). */
export const AUTO_CLOSE_RESOLVED_MS = 72 * 60 * 60 * 1000;

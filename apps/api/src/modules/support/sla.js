import { fail } from "./errors.js";
import { ACTIVE_STATES, PAUSED_STATES, PRIORITIES } from "./states.js";

/**
 * SLA policies: wall-clock minutes per priority.
 *
 * HONEST SCOPE: this is a wall-clock clock. There is no business-hours /
 * holiday calendar in this module, so a target of 240 minutes means 240
 * real minutes (minus paused time), nights and weekends included. A host
 * that needs business hours must not present these numbers as business
 * hours — that calendar is future work, not silently approximated here.
 *
 * The clock PAUSES in pending_customer / on_hold: paused intervals are
 * accumulated on the ticket and push both due times out by exactly the
 * paused duration. First response = first PUBLIC agent reply (internal
 * notes and requester messages never count). Resolution = entering
 * `resolved`; reopening clears it and the clock resumes from the original
 * creation time (reopening does not buy a fresh SLA).
 *
 * Each ticket snapshots the tenant policy table at creation, so editing a
 * policy never rewrites the SLA of tickets already in flight. Raising
 * priority re-targets from that snapshot, measured from creation — an
 * escalation can therefore breach immediately, which is the truth, and
 * the breach is reported rather than hidden.
 */
export const DEFAULT_SLA_POLICIES = Object.freeze({
  urgent: Object.freeze({ firstResponseMinutes: 15, resolutionMinutes: 240 }),
  high: Object.freeze({ firstResponseMinutes: 60, resolutionMinutes: 480 }),
  normal: Object.freeze({ firstResponseMinutes: 240, resolutionMinutes: 1440 }),
  low: Object.freeze({ firstResponseMinutes: 1440, resolutionMinutes: 4320 }),
});

/** Validate + deep-copy a policy table; every priority must be present. */
export function assertSlaPolicies(policies) {
  if (!policies || typeof policies !== "object" || Array.isArray(policies)) {
    fail("INVALID_SLA_POLICY", "sla policies must be an object keyed by priority");
  }
  const out = {};
  for (const p of PRIORITIES) {
    const entry = policies[p];
    if (!entry || typeof entry !== "object") {
      fail("INVALID_SLA_POLICY", `sla policy missing for priority: ${p}`);
    }
    const { firstResponseMinutes, resolutionMinutes } = entry;
    for (const [name, v] of [["firstResponseMinutes", firstResponseMinutes],
                             ["resolutionMinutes", resolutionMinutes]]) {
      if (!Number.isInteger(v) || v < 1 || v > 60 * 24 * 90) {
        fail("INVALID_SLA_POLICY", `${p}.${name} must be an integer 1..${60 * 24 * 90} minutes`);
      }
    }
    if (resolutionMinutes <= firstResponseMinutes) {
      fail("INVALID_SLA_POLICY", `${p}.resolutionMinutes must exceed firstResponseMinutes`);
    }
    out[p] = { firstResponseMinutes, resolutionMinutes };
  }
  for (const k of Object.keys(policies)) {
    if (!PRIORITIES.includes(k)) fail("INVALID_SLA_POLICY", `unknown priority in sla policy: ${k}`);
  }
  return out;
}

const MIN = 60 * 1000;

/** Total paused ms up to `nowMs`, including a pause still in progress. */
export function pausedMsAt(ticket, nowMs) {
  let paused = ticket.pausedMs;
  if (ticket.pauseStartedAtMs != null) {
    paused += Math.max(0, Math.min(nowMs, ticket.resolvedAtMs ?? nowMs) - ticket.pauseStartedAtMs);
  }
  return paused;
}

/**
 * SLA status for one ticket at `nowMs`.
 * Each leg: { targetMinutes, dueAtMs, state, remainingMs, elapsedMs }
 * state: met | breached | pending | paused | not_applicable
 *  - met:      completed within target (elapsed excludes paused time)
 *  - breached: completed late, or still incomplete past the due time
 *  - pending:  incomplete, clock running, time remains
 *  - paused:   incomplete, clock paused (pending_customer/on_hold)
 * remainingMs is negative once breached. For a resolved/closed ticket the
 * resolution leg is frozen at resolvedAtMs (or closedAtMs if closed
 * without ever resolving => not_applicable, never counted as "met").
 */
export function slaStatus(ticket, nowMs) {
  const policy = ticket.slaPolicySnapshot[ticket.priority];
  const pausedNow = PAUSED_STATES.includes(ticket.status) && ticket.pauseStartedAtMs != null;
  const leg = (targetMinutes, completedAtMs, { applicable = true } = {}) => {
    if (!applicable) {
      return { targetMinutes, dueAtMs: null, state: "not_applicable",
               remainingMs: null, elapsedMs: null };
    }
    const targetMs = targetMinutes * MIN;
    if (completedAtMs != null) {
      // Paused time before completion does not count against the target.
      const elapsedMs = completedAtMs - ticket.createdAtMs - pausedMsAt(ticket, completedAtMs);
      return {
        targetMinutes,
        dueAtMs: ticket.createdAtMs + targetMs + pausedMsAt(ticket, completedAtMs),
        state: elapsedMs <= targetMs ? "met" : "breached",
        remainingMs: targetMs - elapsedMs,
        elapsedMs,
      };
    }
    const paused = pausedMsAt(ticket, nowMs);
    const elapsedMs = nowMs - ticket.createdAtMs - paused;
    const dueAtMs = ticket.createdAtMs + targetMs + paused;
    const state = elapsedMs > targetMs ? "breached" : pausedNow ? "paused" : "pending";
    return { targetMinutes, dueAtMs, state, remainingMs: targetMs - elapsedMs, elapsedMs };
  };

  const closedUnresolved = ticket.status === "closed" && ticket.resolvedAtMs == null;
  return {
    priority: ticket.priority,
    clockPaused: pausedNow,
    pausedMs: pausedMsAt(ticket, nowMs),
    firstResponse: leg(policy.firstResponseMinutes, ticket.firstResponseAtMs),
    resolution: leg(policy.resolutionMinutes, ticket.resolvedAtMs,
      { applicable: !closedUnresolved }),
    breached: false, // filled below (needs both legs)
  };
}

/** slaStatus with the combined breach flag resolved. */
export function withBreachFlag(status) {
  status.breached =
    status.firstResponse.state === "breached" || status.resolution.state === "breached";
  return status;
}

export const ticketSla = (ticket, nowMs) => withBreachFlag(slaStatus(ticket, nowMs));

/** Active tickets whose leg is breached or within `atRiskRatio` of target. */
export function slaRisk(ticket, nowMs, atRiskRatio = 0.2) {
  if (!ACTIVE_STATES.includes(ticket.status)) return null;
  const s = ticketSla(ticket, nowMs);
  const legs = [];
  for (const [name, l] of [["firstResponse", s.firstResponse], ["resolution", s.resolution]]) {
    if (l.state === "breached") legs.push({ leg: name, level: "breached", remainingMs: l.remainingMs });
    else if ((l.state === "pending" || l.state === "paused") &&
             l.remainingMs <= l.targetMinutes * MIN * atRiskRatio) {
      legs.push({ leg: name, level: "at_risk", remainingMs: l.remainingMs });
    }
  }
  return legs.length ? { ticketId: ticket.id, priority: ticket.priority, legs } : null;
}

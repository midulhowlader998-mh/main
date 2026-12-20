import { fail } from "./errors.js";

/**
 * Kill-switch flags: module (all mutations), gigCreation, proposals,
 * contracts, milestones, disputes. Reads, listings, ledger and audit stay
 * available while disabled so parties/operators can always see recorded
 * state; a blocked mutation throws instead of silently succeeding. Safety
 * exits (pause/close a gig, withdraw a proposal/dispute, mutual cancel,
 * adding dispute evidence) are gated only by `module`, never by a sub-flag,
 * so turning off new work cannot trap people in existing work.
 */
export const KILL_SWITCH_FLAGS = Object.freeze([
  "module", "gigCreation", "proposals", "contracts", "milestones", "disputes",
]);

export class KillSwitch {
  constructor({ enabled = true, flags = {}, now = () => new Date().toISOString() } = {}) {
    this.now = now;
    this.flags = { module: enabled, gigCreation: true, proposals: true, contracts: true, milestones: true, disputes: true };
    for (const [k, v] of Object.entries(flags)) {
      if (!KILL_SWITCH_FLAGS.includes(k)) fail("UNKNOWN_FLAG", `unknown kill-switch flag: ${k}`);
      this.flags[k] = Boolean(v);
    }
    this.history = [];
  }
  isEnabled(flag = "module") {
    if (!KILL_SWITCH_FLAGS.includes(flag)) fail("UNKNOWN_FLAG", `unknown kill-switch flag: ${flag}`);
    return flag === "module" ? this.flags.module : this.flags.module && this.flags[flag];
  }
  assertEnabled(flag = "module") {
    if (!this.isEnabled(flag)) fail("MODULE_DISABLED", `freelance disabled (${flag})`);
  }
  set(flag, value, { by, reason = null } = {}) {
    if (!KILL_SWITCH_FLAGS.includes(flag)) fail("UNKNOWN_FLAG", `unknown kill-switch flag: ${flag}`);
    if (!by) fail("ACTOR_REQUIRED", "kill-switch change requires an actor (by)");
    if (!value && !reason) fail("REASON_REQUIRED", "disabling requires a reason");
    this.flags[flag] = Boolean(value);
    const rec = { flag, value: Boolean(value), by, reason, at: this.now() };
    this.history.push(rec);
    return { ...rec };
  }
  snapshot() { return { flags: { ...this.flags }, history: structuredClone(this.history) }; }
}

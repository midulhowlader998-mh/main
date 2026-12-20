import { fail } from "./errors.js";

/**
 * Kill-switch flags: module (all mutations), publishing, memberships,
 * earnings, payouts, follows. Reads, balances, listings and audit stay
 * available while disabled so creators/operators can always see recorded
 * state; a blocked mutation throws instead of silently succeeding.
 *
 * Safety exits are gated only by `module`, never by a sub-flag, so turning
 * off new work cannot trap people or money in existing work: unpublish /
 * archive / withdraw-from-review, pause/archive a tier, unfollow, close a
 * profile, cancel a payout request, release due earnings, reverse an
 * earning (refund/chargeback), and resolve an in-flight payout as
 * paid/failed all keep working when their sub-flag is off. Only *new*
 * publishing, tiers, earnings, payout requests and follows stop.
 */
export const KILL_SWITCH_FLAGS = Object.freeze([
  "module", "publishing", "memberships", "earnings", "payouts", "follows",
]);

export class KillSwitch {
  constructor({ enabled = true, flags = {}, now = () => new Date().toISOString() } = {}) {
    this.now = now;
    this.flags = { module: enabled, publishing: true, memberships: true, earnings: true, payouts: true, follows: true };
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
    if (!this.isEnabled(flag)) fail("MODULE_DISABLED", `creator disabled (${flag})`);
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

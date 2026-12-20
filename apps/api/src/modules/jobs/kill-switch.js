import { fail } from "./errors.js";

/**
 * Kill-switch flags: module (all mutations), employerRegistration,
 * verification, jobPosting, applications, reports. Reads, listings and
 * audit stay available while disabled so applicants/employers/operators can
 * always see recorded state; a blocked mutation throws instead of silently
 * succeeding. Safety exits — pausing/closing a job, withdrawing an
 * application, unsaving a job, ops suspending an employer and resolving a
 * report — are gated only by `module`, never by a sub-flag, so turning off
 * new work cannot trap people in existing work or block scam takedowns.
 */
export const KILL_SWITCH_FLAGS = Object.freeze([
  "module", "employerRegistration", "verification",
  "jobPosting", "applications", "reports",
]);

export class KillSwitch {
  constructor({ enabled = true, flags = {}, now = () => new Date().toISOString() } = {}) {
    this.now = now;
    this.flags = {
      module: enabled, employerRegistration: true, verification: true,
      jobPosting: true, applications: true, reports: true,
    };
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
    if (!this.isEnabled(flag)) fail("MODULE_DISABLED", `jobs disabled (${flag})`);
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

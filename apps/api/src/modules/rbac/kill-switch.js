import { disabled, fail } from "./errors.js";

/**
 * Kill-switch / feature flags.
 * - module:         master. Off => every permission check denies
 *                   (fail-closed), no new assignments or custom-role changes.
 *                   Revocation is NEVER gated, and the host can always toggle
 *                   the switch back on — those two are the recovery path.
 * - roleAssignment: off => no new role assignments (revoke still works).
 * - customRoles:    off => no custom-role create/update/delete.
 * `set` runs the optional `onChange` audit hook BEFORE applying; if the hook
 * throws, the flag and history are left untouched.
 */
export const KILL_SWITCH_FLAGS = Object.freeze(["module", "roleAssignment", "customRoles"]);

export const DEFAULT_KILL_SWITCH_HISTORY_MAX = 10_000;

export class KillSwitch {
  constructor({ enabled = true, flags = {}, now = () => new Date().toISOString(),
    maxHistory = DEFAULT_KILL_SWITCH_HISTORY_MAX } = {}) {
    if (!Number.isInteger(maxHistory) || maxHistory < 1) {
      fail("AUDIT_CAP_INVALID",
        `kill-switch maxHistory must be a positive integer, got ${maxHistory}`);
    }
    this.maxHistory = maxHistory;
    this.historyDropped = 0;
    this.now = now;
    this.flags = { module: enabled, roleAssignment: true, customRoles: true };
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
    if (!this.isEnabled(flag)) disabled(flag);
  }
  set(flag, value, { by, reason = null, onChange = null } = {}) {
    if (!KILL_SWITCH_FLAGS.includes(flag)) fail("UNKNOWN_FLAG", `unknown kill-switch flag: ${flag}`);
    if (!by) fail("ACTOR_REQUIRED", "kill-switch change requires an actor (by)");
    if (!value && !reason) fail("REASON_REQUIRED", "disabling requires a reason");
    const rec = { flag, value: Boolean(value), by, reason, at: this.now() };
    if (onChange) onChange({ ...rec }); // audit gate: throw => nothing changes
    this.flags[flag] = Boolean(value);
    this.history.push(rec);
    // Bounded memory (Wave 23): the durable record is the
    // kill_switch_changed audit event; history is a retained
    // window, oldest dropped and counted.
    if (this.history.length > this.maxHistory) {
      const overflow = this.history.length - this.maxHistory;
      this.history.splice(0, overflow);
      this.historyDropped += overflow;
    }
    return { ...rec };
  }
  snapshot() {
    return { flags: { ...this.flags }, history: structuredClone(this.history),
      historyDropped: this.historyDropped };
  }
}

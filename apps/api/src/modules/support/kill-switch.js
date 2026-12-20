import { disabled, fail } from "./errors.js";

/**
 * Kill-switch / feature flags.
 * - module:       master. Off => every WRITE is refused (MODULE_DISABLED).
 *                 READS STAY: get/list/stats/SLA status are never gated, so
 *                 existing tickets remain inspectable during exactly the
 *                 incident that caused someone to pull the switch.
 * - ticketCreate: off => no new tickets; replies/status/assignment on
 *                 existing tickets keep working (nobody is stranded).
 * - macros:       off => no macro create/update/delete/apply.
 * - csat:         off => no new CSAT submissions; recorded ratings and
 *                 stats stay readable.
 * Nothing silently succeeds while disabled; gated calls throw.
 * `set` runs the optional `onChange` audit hook BEFORE applying; if the
 * hook throws, the flag and history are left untouched.
 */
export const KILL_SWITCH_FLAGS = Object.freeze(["module", "ticketCreate", "macros", "csat"]);

export class KillSwitch {
  constructor({ enabled = true, flags = {}, now = () => new Date().toISOString() } = {}) {
    this.now = now;
    this.flags = { module: enabled, ticketCreate: true, macros: true, csat: true };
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
    return { ...rec };
  }
  snapshot() { return { flags: { ...this.flags }, history: structuredClone(this.history) }; }
}

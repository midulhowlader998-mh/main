import { fail } from "./errors.js";

/**
 * Kill-switch / feature flags. Flags: module (all mutations),
 * directMessages, groups, sending, reactions, reports.
 * Reads (history, receipts, moderation inspection) stay available when a
 * flag is off so operators/users can still see existing data; nothing
 * silently succeeds while disabled — mutations fail with MODULE_DISABLED.
 */
export const KILL_SWITCH_FLAGS = Object.freeze([
  "module", "directMessages", "groups", "sending", "reactions", "reports",
]);

export class KillSwitch {
  constructor({ enabled = true, flags = {}, now = () => new Date().toISOString() } = {}) {
    this.now = now;
    this.flags = {
      module: enabled, directMessages: true, groups: true,
      sending: true, reactions: true, reports: true,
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
    if (!this.isEnabled(flag)) {
      fail("MODULE_DISABLED", `chat disabled (${flag})`, { statusCode: 503 });
    }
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

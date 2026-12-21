import { fail } from "./errors.js";
import { assertActorId, assertReason } from "./validation.js";

export const KILL_SWITCH_ROLES = Object.freeze(
  ["platform_ops", "super_admin", "system"]);
export const MAX_KILL_SWITCH_HISTORY = 1000;

/**
 * Kill-switch / feature flags: module (writes), append, export.
 *
 * READS STAY: query, get, head and verify are never gated, even with the
 * module flag off — audit evidence must remain inspectable during exactly
 * the incident that caused someone to pull the switch. Setting a legal
 * hold (protective) is also never gated. What the switch stops is new
 * appends, exports, and destructive retention purge / hold release.
 * Nothing silently succeeds while disabled; gated calls throw
 * MODULE_DISABLED.
 */
export const KILL_SWITCH_FLAGS = Object.freeze(["module", "append", "export"]);

export class KillSwitch {
  constructor({ enabled = true, flags = {}, now = () => new Date().toISOString() } = {}) {
    this.now = now;
    this.flags = { module: enabled, append: true, export: true };
    for (const [k, v] of Object.entries(flags)) {
      if (!KILL_SWITCH_FLAGS.includes(k)) fail("UNKNOWN_FLAG", `unknown kill-switch flag: ${k}`);
      this.flags[k] = Boolean(v);
    }
    this.history = [];
    this.droppedHistory = 0;
  }
  isEnabled(flag = "module") {
    if (!KILL_SWITCH_FLAGS.includes(flag)) fail("UNKNOWN_FLAG", `unknown kill-switch flag: ${flag}`);
    return flag === "module" ? this.flags.module : this.flags.module && this.flags[flag];
  }
  assertEnabled(flag = "module") {
    if (!this.isEnabled(flag)) fail("MODULE_DISABLED", `audit disabled (${flag})`);
  }
  set(flag, value, { by, reason = null, actorRole = null } = {}) {
    if (!KILL_SWITCH_FLAGS.includes(flag)) fail("UNKNOWN_FLAG", `unknown kill-switch flag: ${flag}`);
    // Steps 66-70: when the caller supplies a role it is enforced here
    // too (defense in depth); absent role = legacy wiring, whose HTTP
    // permission gate is then the boundary (documented limit).
    if (actorRole !== null && actorRole !== undefined &&
        !KILL_SWITCH_ROLES.includes(actorRole))
      fail("FORBIDDEN", `role ${actorRole} may not change the audit kill-switch`);
    assertActorId(by);
    const cleanReason = !value
      ? assertReason(reason, "reason (disabling requires a reason)")
      : (reason ? assertReason(reason) : null);
    this.flags[flag] = Boolean(value);
    const rec = { flag, value: Boolean(value), by, reason: cleanReason, at: this.now() };
    this.history.push(rec);
    if (this.history.length > MAX_KILL_SWITCH_HISTORY) {
      const dropped = this.history.length - MAX_KILL_SWITCH_HISTORY;
      this.history.splice(0, dropped);
      this.droppedHistory += dropped;
    }
    return { ...rec };
  }
  snapshot() {
    return { flags: { ...this.flags },
      history: structuredClone(this.history),
      droppedHistory: this.droppedHistory };
  }
}

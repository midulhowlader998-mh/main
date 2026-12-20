import { fail } from "./errors.js";

/**
 * Kill-switch flags: module (master), slugClaim, customDomain,
 * dnsVerification, sslProvisioning, resolution.
 * Reads of a tenant's own records and release/remove are NEVER gated:
 * turning the module off must not trap a tenant on a name/domain, and
 * operators must still see recorded state. Resolution IS gated (flag
 * `resolution`, and the master flag) so a disabled module serves nothing
 * and says so honestly instead of silently serving stale routing.
 */
export const KILL_SWITCH_FLAGS = Object.freeze([
  "module", "slugClaim", "customDomain", "dnsVerification",
  "sslProvisioning", "resolution",
]);

export class KillSwitch {
  constructor({ enabled = true, flags = {}, now = () => new Date().toISOString() } = {}) {
    this.now = now;
    this.flags = {
      module: enabled, slugClaim: true, customDomain: true,
      dnsVerification: true, sslProvisioning: true, resolution: true,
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
    if (!this.isEnabled(flag)) fail("MODULE_DISABLED", `domains disabled (${flag})`, { flag });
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

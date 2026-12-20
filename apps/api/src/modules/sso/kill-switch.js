import { disabled, fail } from "./errors.js";

/**
 * Kill-switch / feature flags.
 * - module:            master. Off => no new clients/codes/tokens, introspection
 *                      reports every token inactive and userinfo is refused,
 *                      so resource servers stop accepting existing tokens.
 * - clientRegistration: off => no new third-party clients.
 * - authorization:     off => no new authorization codes (consent screen too).
 * - tokenIssuance:     off => code exchange and refresh mint nothing new;
 *                      already-issued access tokens stay valid until expiry.
 * Revocation is NEVER gated: turning the module off must not trap live tokens.
 */
export const KILL_SWITCH_FLAGS = Object.freeze(
  ["module", "clientRegistration", "authorization", "tokenIssuance"]);

export class KillSwitch {
  constructor({ enabled = true, flags = {}, now = () => new Date().toISOString() } = {}) {
    this.now = now;
    this.flags = { module: enabled, clientRegistration: true, authorization: true, tokenIssuance: true };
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

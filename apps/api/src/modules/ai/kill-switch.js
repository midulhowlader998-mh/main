import { AiError } from "./errors.js";

/**
 * Kill-switch flags: module (all mutations), completions (provider
 * calls — the spend path). Reads (status/usage) stay available while
 * disabled so operators can still see recorded spend; a disabled
 * completion fails loudly with MODULE_DISABLED, never a fabricated
 * answer and never a silent charge. Same shape as shop/ads
 * kill-switch.js: actor required, reason required to disable,
 * append-only history (persisted via ai_kill_switch_history).
 */
export const KILL_SWITCH_FLAGS = Object.freeze(["module", "completions"]);

export class KillSwitch {
  constructor({ enabled = true, flags = {}, now = () => new Date().toISOString() } = {}) {
    this.now = now;
    this.flags = { module: enabled, completions: true };
    for (const [k, v] of Object.entries(flags)) {
      if (!KILL_SWITCH_FLAGS.includes(k)) {
        throw new AiError("UNKNOWN_FLAG", `unknown kill-switch flag: ${k}`);
      }
      this.flags[k] = Boolean(v);
    }
    this.history = [];
  }
  isEnabled(flag = "module") {
    if (!KILL_SWITCH_FLAGS.includes(flag)) {
      throw new AiError("UNKNOWN_FLAG", `unknown kill-switch flag: ${flag}`);
    }
    return flag === "module" ? this.flags.module : this.flags.module && this.flags[flag];
  }
  assertEnabled(flag = "module") {
    if (!this.isEnabled(flag)) {
      throw new AiError("MODULE_DISABLED", `ai disabled (${flag})`);
    }
  }
  set(flag, value, { by, reason = null } = {}) {
    if (!KILL_SWITCH_FLAGS.includes(flag)) {
      throw new AiError("UNKNOWN_FLAG", `unknown kill-switch flag: ${flag}`);
    }
    if (!by) throw new AiError("ACTOR_REQUIRED", "kill-switch change requires an actor (by)");
    if (!value && !reason) throw new AiError("REASON_REQUIRED", "disabling requires a reason");
    this.flags[flag] = Boolean(value);
    const rec = { flag, value: Boolean(value), by, reason, at: this.now() };
    this.history.push(rec);
    return { ...rec };
  }
  /** Replay persisted history (latest row per flag wins). */
  restoreHistory(records = []) {
    this.history = records.map((r) => ({ ...r }));
    for (const r of this.history) {
      if (KILL_SWITCH_FLAGS.includes(r.flag)) this.flags[r.flag] = Boolean(r.value);
    }
    return this.snapshot();
  }
  snapshot() { return { flags: { ...this.flags }, history: structuredClone(this.history) }; }
}

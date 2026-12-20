import { DeveloperError } from "./errors.js";

/**
 * Kill-switch flags: module (all mutations), registration (new
 * developers), publishing (listings/versions/review/publish/
 * rollback), apiKeys (new API keys; revoking stays available).
 * Reads stay available while disabled. Yank rides `module` only,
 * never `publishing`: turning publishing off must not strand a bad
 * published version un-yankable. Nothing silently succeeds while a
 * flag is off (MODULE_DISABLED). Actor required, reason required to
 * disable, append-only history (developer_kill_switch_history).
 */
export const KILL_SWITCH_FLAGS = Object.freeze([
  "module", "registration", "publishing", "apiKeys",
]);

export class KillSwitch {
  constructor({ enabled = true, flags = {}, now = () => new Date().toISOString() } = {}) {
    this.now = now;
    this.flags = { module: enabled, registration: true, publishing: true, apiKeys: true };
    for (const [k, v] of Object.entries(flags)) {
      if (!KILL_SWITCH_FLAGS.includes(k)) {
        throw new DeveloperError("UNKNOWN_FLAG", `unknown kill-switch flag: ${k}`);
      }
      this.flags[k] = Boolean(v);
    }
    this.history = [];
  }
  isEnabled(flag = "module") {
    if (!KILL_SWITCH_FLAGS.includes(flag)) {
      throw new DeveloperError("UNKNOWN_FLAG", `unknown kill-switch flag: ${flag}`);
    }
    return flag === "module" ? this.flags.module : this.flags.module && this.flags[flag];
  }
  assertEnabled(flag = "module") {
    if (!this.isEnabled(flag)) {
      throw new DeveloperError("MODULE_DISABLED", `developer disabled (${flag})`);
    }
  }
  set(flag, value, { by, reason = null } = {}) {
    if (!KILL_SWITCH_FLAGS.includes(flag)) {
      throw new DeveloperError("UNKNOWN_FLAG", `unknown kill-switch flag: ${flag}`);
    }
    if (!by) throw new DeveloperError("ACTOR_REQUIRED", "kill-switch change requires an actor (by)");
    if (!value && !reason) throw new DeveloperError("REASON_REQUIRED", "disabling requires a reason");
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

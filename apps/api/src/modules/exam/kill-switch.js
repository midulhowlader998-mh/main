import { fail } from "./errors.js";

/**
 * Kill-switch / feature flags: module (everything), creation (new exams),
 * attempts (start/submit), cqMarking (manual CQ marking), resultPublishing
 * (releasing results to students).
 *
 * Honest rule: a gated call throws MODULE_DISABLED — it never silently
 * succeeds, queues, or fakes a result. Reads of already-published results
 * and staff result computation are not gated by the sub-flags (a student
 * must not lose a published result because marking was paused); the
 * `module` flag gates everything except reading/changing the switch
 * itself, so an operator can always turn it back on.
 */
export const KILL_SWITCH_FLAGS = Object.freeze(
  ["module", "creation", "attempts", "cqMarking", "resultPublishing"]);

export class KillSwitch {
  constructor({ enabled = true, flags = {}, now = () => new Date().toISOString() } = {}) {
    this.now = now;
    this.flags = { module: enabled, creation: true, attempts: true, cqMarking: true, resultPublishing: true };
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
    if (!this.isEnabled(flag)) fail("MODULE_DISABLED", `exam disabled (${flag})`);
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

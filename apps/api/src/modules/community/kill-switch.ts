// Community kill switch (Wave 22). Flags: module (all mutations),
// groupCreation, posting (posts/comments/reactions), qa
// (questions/answers/votes), moderation (reports/moderation actions/
// appeals/blocks and content removal). Reads stay available while
// disabled; nothing silently succeeds while a flag is off — every
// gated mutation fails with MODULE_DISABLED (503). Same shape as
// shop/ads kill-switch: actor required, reason required to disable,
// append-only history (persisted via community_kill_switch_history).
import { fail } from "./errors.ts";

export const KILL_SWITCH_FLAGS = [
  "module", "groupCreation", "posting", "qa", "moderation",
] as const;
export type KillSwitchFlag = (typeof KILL_SWITCH_FLAGS)[number];

export interface KillSwitchRecord {
  flag: KillSwitchFlag;
  value: boolean;
  by: string;
  reason: string | null;
  at: string;
}

export class KillSwitch {
  readonly now: () => string;
  flags: Record<KillSwitchFlag, boolean>;
  history: KillSwitchRecord[] = [];

  constructor(options: {
    enabled?: boolean;
    flags?: Partial<Record<KillSwitchFlag, boolean>>;
    now?: () => string;
  } = {}) {
    this.now = options.now ?? (() => new Date().toISOString());
    this.flags = {
      module: options.enabled ?? true,
      groupCreation: true, posting: true, qa: true, moderation: true,
    };
    for (const [k, v] of Object.entries(options.flags ?? {})) {
      if (!(KILL_SWITCH_FLAGS as readonly string[]).includes(k)) {
        fail("VALIDATION", `unknown kill-switch flag: ${k}`, `অজানা কিল-সুইচ ফ্ল্যাগ: ${k}`);
      }
      this.flags[k as KillSwitchFlag] = Boolean(v);
    }
  }

  isEnabled(flag: KillSwitchFlag = "module"): boolean {
    if (!(KILL_SWITCH_FLAGS as readonly string[]).includes(flag)) {
      fail("VALIDATION", `unknown kill-switch flag: ${flag}`, `অজানা কিল-সুইচ ফ্ল্যাগ: ${flag}`);
    }
    return flag === "module" ? this.flags.module : this.flags.module && this.flags[flag];
  }

  assertEnabled(flag: KillSwitchFlag = "module"): void {
    if (!this.isEnabled(flag)) {
      fail("MODULE_DISABLED", `community disabled (${flag})`,
        "কমিউনিটি সেবা সাময়িকভাবে বন্ধ আছে");
    }
  }

  set(
    flag: KillSwitchFlag,
    value: boolean,
    options: { by?: string; reason?: string | null } = {},
  ): KillSwitchRecord {
    if (!(KILL_SWITCH_FLAGS as readonly string[]).includes(flag)) {
      fail("VALIDATION", `unknown kill-switch flag: ${flag}`, `অজানা কিল-সুইচ ফ্ল্যাগ: ${flag}`);
    }
    if (!options.by) {
      fail("VALIDATION", "kill-switch change requires an actor (by)",
        "কিল-সুইচ বদলাতে অভিনেতা (by) আবশ্যক");
    }
    if (!value && !options.reason) {
      fail("VALIDATION", "disabling requires a reason", "বন্ধ করতে কারণ আবশ্যক");
    }
    this.flags[flag] = Boolean(value);
    const rec: KillSwitchRecord = {
      flag, value: Boolean(value), by: options.by,
      reason: options.reason ?? null, at: this.now(),
    };
    this.history.push(rec);
    return { ...rec };
  }

  /** Replay persisted history (latest row per flag wins). */
  restoreHistory(records: readonly KillSwitchRecord[] = []): {
    flags: Record<KillSwitchFlag, boolean>; history: KillSwitchRecord[];
  } {
    this.history = records.map((r) => ({ ...r }));
    for (const r of this.history) {
      if ((KILL_SWITCH_FLAGS as readonly string[]).includes(r.flag)) {
        this.flags[r.flag] = Boolean(r.value);
      }
    }
    return this.snapshot();
  }

  snapshot(): { flags: Record<KillSwitchFlag, boolean>; history: KillSwitchRecord[] } {
    return { flags: { ...this.flags }, history: structuredClone(this.history) };
  }
}

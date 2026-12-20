// Identity kill switch (Wave 23, last of the 39 modules). Flags:
// module (all identity mutations), registration (new accounts),
// recovery (recovery + resend-verification mail flows). Deliberately
// NO login flag: freezing identity must never lock existing users
// out — login (including MFA challenge completion), authenticate,
// logout, session list/revoke, step-up and every read stay available
// while any flag is off. An operator who needs to stop sign-ins has
// account closure / session revocation, not a module freeze that
// would also strand the operator. Nothing silently succeeds while a
// flag is off (MODULE_DISABLED, 503). Actor required, reason
// required to disable, append-only history
// (identity_kill_switch_history, migration 0005).
import { IdentityError } from "./errors.ts";

export const KILL_SWITCH_FLAGS = ["module", "registration", "recovery"] as const;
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
      module: options.enabled ?? true, registration: true, recovery: true,
    };
    for (const [k, v] of Object.entries(options.flags ?? {})) {
      if (!(KILL_SWITCH_FLAGS as readonly string[]).includes(k)) {
        throw new IdentityError("VALIDATION_ERROR", { field: `killSwitch.${k}` });
      }
      this.flags[k as KillSwitchFlag] = Boolean(v);
    }
  }

  isEnabled(flag: KillSwitchFlag = "module"): boolean {
    if (!(KILL_SWITCH_FLAGS as readonly string[]).includes(flag)) {
      throw new IdentityError("VALIDATION_ERROR", { field: `killSwitch.${flag}` });
    }
    return flag === "module" ? this.flags.module : this.flags.module && this.flags[flag];
  }

  assertEnabled(flag: KillSwitchFlag = "module"): void {
    if (!this.isEnabled(flag)) {
      throw new IdentityError("MODULE_DISABLED", { flag });
    }
  }

  set(
    flag: KillSwitchFlag,
    value: boolean,
    options: { by?: string; reason?: string | null } = {},
  ): KillSwitchRecord {
    if (!(KILL_SWITCH_FLAGS as readonly string[]).includes(flag)) {
      throw new IdentityError("VALIDATION_ERROR", { field: `killSwitch.${flag}` });
    }
    if (!options.by) {
      throw new IdentityError("VALIDATION_ERROR", { field: "killSwitch.by" });
    }
    if (!value && !options.reason) {
      throw new IdentityError("VALIDATION_ERROR", { field: "killSwitch.reason" });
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

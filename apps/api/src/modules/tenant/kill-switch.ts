// Tenant kill switch (Wave 22). Flags: module (all mutations),
// creation (new tenants), membership (invite/accept/decline/revoke/
// role change/member removal). Reads, context switching, host
// resolution and export stay available while disabled — an operator
// freeze on new tenants must never lock existing members out of
// their own tenant or its data. Settings/review/suspend/reactivate/
// close ride `module` only. Nothing silently succeeds while a flag
// is off (MODULE_DISABLED, 503). Actor required, reason required to
// disable, append-only history (tenant_kill_switch_history).
import { TenantError } from "./errors.ts";

export const KILL_SWITCH_FLAGS = ["module", "creation", "membership"] as const;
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
      module: options.enabled ?? true, creation: true, membership: true,
    };
    for (const [k, v] of Object.entries(options.flags ?? {})) {
      if (!(KILL_SWITCH_FLAGS as readonly string[]).includes(k)) {
        throw new TenantError("VALIDATION_ERROR", { field: `killSwitch.${k}` });
      }
      this.flags[k as KillSwitchFlag] = Boolean(v);
    }
  }

  isEnabled(flag: KillSwitchFlag = "module"): boolean {
    if (!(KILL_SWITCH_FLAGS as readonly string[]).includes(flag)) {
      throw new TenantError("VALIDATION_ERROR", { field: `killSwitch.${flag}` });
    }
    return flag === "module" ? this.flags.module : this.flags.module && this.flags[flag];
  }

  assertEnabled(flag: KillSwitchFlag = "module"): void {
    if (!this.isEnabled(flag)) {
      throw new TenantError("MODULE_DISABLED", { flag });
    }
  }

  set(
    flag: KillSwitchFlag,
    value: boolean,
    options: { by?: string; reason?: string | null } = {},
  ): KillSwitchRecord {
    if (!(KILL_SWITCH_FLAGS as readonly string[]).includes(flag)) {
      throw new TenantError("VALIDATION_ERROR", { field: `killSwitch.${flag}` });
    }
    if (!options.by) {
      throw new TenantError("VALIDATION_ERROR", { field: "killSwitch.by" });
    }
    if (!value && !options.reason) {
      throw new TenantError("VALIDATION_ERROR", { field: "killSwitch.reason" });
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

/** POST-only kill-switch state + flows (Wave 29, platform gate).
 *
 * search / reputation / miniapps expose only a POST toggle
 * (platform.kill_switch.toggle) — no GET snapshot pair like the
 * systems in kill-switch.js. Their state is read from each
 * system's own audit-gated surface (platform.audit.read):
 * search stats, reputation status, miniapps audit log.
 *
 * Platform gate, exactly like kill-switch.js / ops-summary.js:
 * the viewer's own platform permissions are read first; without
 * platform.audit.read the phase is "forbidden", NO state endpoint
 * is called, and previously loaded state is dropped. The server
 * still gates every request; this only decides what is offered.
 *
 * Honesty rules:
 *  - enabled is only ever the server's answer. Miniapps has no
 *    direct state read: state is audit-derived from the last
 *    platform.killed/platform.revived event, labelled as such,
 *    and stays null (unknown) when the log holds no such event —
 *    absence is never read as "enabled".
 *  - Partial failure stays partial: one system's failed read
 *    keeps its verbatim error beside the other systems' real
 *    answers; all three failing is the error phase.
 *  - Reason rules are the server's own (api-client catalog):
 *    search records no reason (none asked, none sent),
 *    reputation requires one to disable, miniapps always.
 *    Local refusals make zero network calls.
 *  - A toggle is claimed only after the system's state is
 *    re-read and shows the new value (for miniapps, the audit
 *    log's last platform event must match); the POST answer
 *    alone is not proof. Toggling to the already-known state is
 *    refused locally; from unknown (miniapps) either direction
 *    is a real, explicit set.
 */
import {
  ApiError, POST_ONLY_KILL_SWITCH_SYSTEMS, postOnlyKillSwitchSystem,
  postOnlyReasonRequired,
} from "./api-client.js";
import {
  canReadKillSwitch, canToggleKillSwitch,
} from "./kill-switch.js";

const emptySystems = () => Object.fromEntries(
  POST_ONLY_KILL_SWITCH_SYSTEMS.map((s) => [s.id, null]));
const emptyErrors = () => Object.fromEntries(
  POST_ONLY_KILL_SWITCH_SYSTEMS.map((s) => [s.id, null]));

export const POST_ONLY_KILL_SWITCH_UNKNOWN = Object.freeze({
  // unknown|loading|ready|busy|forbidden|error
  phase: "unknown",
  systems: Object.freeze(emptySystems()), // id -> server state | null
  systemErrors: Object.freeze(emptyErrors()), // id -> verbatim error | null
  platformPermissions: null, // string[], null = unknown
  busySystemId: null,
  notice: null, // i18n key for a re-read-confirmed change
  error: null, // permission read failed / all reads failed / toggle failed
});

export function postOnlyKillSwitchReducer(state, event) {
  switch (event?.type) {
    case "load-started":
      // A refresh keeps previous answers standing until the
      // server answers again; first load stays honestly null.
      return { ...state, phase: "loading", notice: null, error: null };
    case "permissions-ok":
      return { ...state, platformPermissions: event.permissions };
    case "forbidden":
      // No gate, no data: a revoked permission must not keep
      // showing platform state.
      return { ...state, phase: "forbidden", systems: emptySystems(),
        systemErrors: emptyErrors(), busySystemId: null,
        notice: null, error: null };
    case "loaded": {
      const anyLoaded = Object.values(event.systems).some((s) => s !== null);
      return { ...state,
        phase: anyLoaded ? "ready" : "error",
        systems: event.systems, systemErrors: event.systemErrors,
        error: anyLoaded ? null
          : (Object.values(event.systemErrors).find(Boolean) ?? null) };
    }
    case "busy":
      return { ...state, phase: "busy", busySystemId: event.systemId,
        notice: null, error: null };
    case "toggled":
      return { ...state, phase: "ready", busySystemId: null,
        systems: { ...state.systems, [event.systemId]: event.systemState },
        systemErrors: { ...state.systemErrors, [event.systemId]: null },
        notice: "killSwitch.changedNotice", error: null };
    case "toggle-failed":
      // The re-read state (when we got one) replaces the old row:
      // what the server says now is what shows, beside the error.
      return { ...state, phase: "ready", busySystemId: null,
        systems: event.systemState
          ? { ...state.systems, [event.systemId]: event.systemState }
          : state.systems,
        notice: null, error: event.error ?? null };
    case "error":
      return { ...state, phase: "error", busySystemId: null,
        notice: null, error: event.error ?? null };
    case "reset":
      return { ...POST_ONLY_KILL_SWITCH_UNKNOWN,
        systems: emptySystems(), systemErrors: emptyErrors() };
    default:
      return state;
  }
}

/** Load all three POST-only systems behind the platform gate.
 * Without platform.audit.read: forbidden, zero state calls. */
export async function loadPostOnlyKillSwitch(
  api, state = POST_ONLY_KILL_SWITCH_UNKNOWN) {
  let next = postOnlyKillSwitchReducer(state, { type: "load-started" });
  let permissions;
  try {
    ({ permissions } = await api.platformPermissions());
  } catch (error) {
    return { state: postOnlyKillSwitchReducer(next, { type: "error", error }),
      error };
  }
  next = postOnlyKillSwitchReducer(next, { type: "permissions-ok", permissions });
  if (!canReadKillSwitch(permissions)) {
    return { state: postOnlyKillSwitchReducer(next, { type: "forbidden" }),
      error: null };
  }
  const results = await Promise.allSettled(
    POST_ONLY_KILL_SWITCH_SYSTEMS.map((s) => api.postOnlyKillSwitchState(s.id)));
  const systems = emptySystems();
  const systemErrors = emptyErrors();
  POST_ONLY_KILL_SWITCH_SYSTEMS.forEach((system, i) => {
    if (results[i].status === "fulfilled") systems[system.id] = results[i].value;
    else systemErrors[system.id] = results[i].reason;
  });
  const loaded = postOnlyKillSwitchReducer(next,
    { type: "loaded", systems, systemErrors });
  return { state: loaded,
    error: loaded.phase === "error" ? loaded.error : null };
}

/** Toggle one POST-only system. Local refusals (zero network):
 * no toggle permission, unknown system, state not loaded,
 * non-boolean target, already in the known target state, or a
 * missing reason where the server requires one. On success the
 * state is re-read; the change counts only when the re-read
 * shows the new value. */
export async function togglePostOnlyKillSwitch(
  api, state, { systemId, enabled, reason } = {}) {
  const refuse = (code) => {
    const error = new ApiError({ kind: "config", code });
    return { state: { ...state, error }, record: null, error };
  };
  if (!canToggleKillSwitch(state.platformPermissions)) {
    return refuse("err.killSwitchForbidden");
  }
  const system = postOnlyKillSwitchSystem(systemId);
  const current = system ? state.systems?.[system.id] ?? null : null;
  if (!system || current === null || typeof enabled !== "boolean") {
    return refuse("err.killSwitchFlag");
  }
  if (current.enabled === enabled) return refuse("err.killSwitchAlready");
  const cleanReason = typeof reason === "string" ? reason.trim() : "";
  if (postOnlyReasonRequired(system, enabled) && !cleanReason) {
    return refuse("err.killSwitchReason");
  }
  const busy = postOnlyKillSwitchReducer(state,
    { type: "busy", systemId: system.id });
  try {
    const record = await api.togglePostOnlyKillSwitch(system.id,
      { enabled, reason: cleanReason || undefined });
    const systemState = await api.postOnlyKillSwitchState(system.id);
    if (systemState.enabled !== enabled) {
      const error = new ApiError({ kind: "bad_response", status: 200 });
      return { state: postOnlyKillSwitchReducer(busy,
          { type: "toggle-failed", systemId: system.id, systemState, error }),
        record, error };
    }
    return { state: postOnlyKillSwitchReducer(busy,
        { type: "toggled", systemId: system.id, systemState }),
      record, error: null };
  } catch (error) {
    return { state: postOnlyKillSwitchReducer(busy,
        { type: "toggle-failed", systemId: system.id,
          systemState: null, error }),
      record: null, error };
  }
}

/** Counted view: every number counted from the catalog + the
 * server rows actually loaded; unknown (miniapps no-event) is
 * its own bucket, never folded into enabled. */
export function postOnlyKillSwitchCounts(state) {
  const rows = POST_ONLY_KILL_SWITCH_SYSTEMS
    .map((s) => state?.systems?.[s.id] ?? null);
  return {
    catalogTotal: POST_ONLY_KILL_SWITCH_SYSTEMS.length,
    loaded: rows.filter((r) => r !== null).length,
    enabled: rows.filter((r) => r?.enabled === true).length,
    disabled: rows.filter((r) => r?.enabled === false).length,
    unknown: rows.filter((r) => r !== null && r.enabled === null).length,
    failed: POST_ONLY_KILL_SWITCH_SYSTEMS
      .filter((s) => state?.systemErrors?.[s.id]).length,
  };
}

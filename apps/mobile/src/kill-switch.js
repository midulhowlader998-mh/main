/** Kill-switch state + flows (Wave 24, platform gate).
 *
 * Read and toggle are platform powers, never tenant powers:
 *  - GET snapshot requires platform.audit.read;
 *  - POST toggle requires platform.kill_switch.toggle.
 * The model reads the viewer's own platform permissions first
 * (GET /rbac/me/effective?scope=platform) and withholds the
 * snapshot/controls without them — zero snapshot call when the
 * audit permission is absent. The server still gates every
 * request; this only decides what is offered/shown.
 *
 * Honesty rules:
 *  - Flag state is only ever the server snapshot; unknown stays
 *    unknown, never assumed enabled.
 *  - Disabling requires a non-empty reason, refused locally with
 *    zero network calls (the server enforces the same rule).
 *  - A toggle is claimed only after the snapshot is re-read and
 *    shows the new value; the POST record alone is not proof.
 *  - Only catalog systems (api-client KILL_SWITCH_SYSTEMS) with a
 *    snapshot endpoint exist here; POST-only toggles
 *    (search/miniapps/reputation) live in kill-switch-post-only.js
 *    with their own audit-gated state source, so no state is
 *    invented in either model.
 */
import { ApiError, killSwitchSystem } from "./api-client.js";

export const PLATFORM_AUDIT_READ = "platform.audit.read";
export const PLATFORM_KILL_SWITCH_TOGGLE = "platform.kill_switch.toggle";

export const KILL_SWITCH_UNKNOWN = Object.freeze({
  // unknown|loading|ready|busy|forbidden|error
  phase: "unknown",
  systemId: null,
  snapshot: null, // { flags, history } from the server, null = not loaded
  platformPermissions: null, // string[], null = unknown
  lastRecord: null, // last server toggle record (after re-read proof)
  notice: null, // i18n key for a re-read-confirmed change
  error: null,
});

export function killSwitchReducer(state, event) {
  switch (event?.type) {
    case "load-started":
      return { ...state, phase: "loading", systemId: event.systemId,
        snapshot: null, notice: null, error: null };
    case "permissions-ok":
      return { ...state, platformPermissions: event.permissions };
    case "forbidden":
      return { ...state, phase: "forbidden", snapshot: null,
        notice: null, error: null };
    case "snapshot-ok":
      return { ...state, phase: "ready", snapshot: event.snapshot,
        error: null };
    case "busy":
      return { ...state, phase: "busy", notice: null, error: null };
    case "toggled":
      return { ...state, phase: "ready", snapshot: event.snapshot,
        lastRecord: event.record, notice: "killSwitch.changedNotice",
        error: null };
    case "error":
      return { ...state, phase: "error", notice: null,
        error: event.error ?? null };
    case "reset":
      return { ...KILL_SWITCH_UNKNOWN };
    default:
      return state;
  }
}

export function canReadKillSwitch(platformPermissions) {
  return Array.isArray(platformPermissions)
    && platformPermissions.includes(PLATFORM_AUDIT_READ);
}

export function canToggleKillSwitch(platformPermissions) {
  return Array.isArray(platformPermissions)
    && platformPermissions.includes(PLATFORM_KILL_SWITCH_TOGGLE);
}

/** Load one system's snapshot behind the platform gate. Without
 * platform.audit.read the phase is "forbidden" and the snapshot
 * endpoint is never called. */
export async function loadKillSwitch(api, state = KILL_SWITCH_UNKNOWN, systemId) {
  if (!killSwitchSystem(systemId)) {
    const error = new ApiError({ kind: "config", code: "err.killSwitchFlag" });
    return { state: killSwitchReducer(state, { type: "error", error }),
      snapshot: null, error };
  }
  let next = killSwitchReducer(state, { type: "load-started", systemId });
  try {
    const { permissions } = await api.platformPermissions();
    next = killSwitchReducer(next, { type: "permissions-ok", permissions });
    if (!canReadKillSwitch(permissions)) {
      return { state: killSwitchReducer(next, { type: "forbidden" }),
        snapshot: null, error: null };
    }
    const snapshot = await api.killSwitchSnapshot(systemId);
    return { state: killSwitchReducer(next, { type: "snapshot-ok", snapshot }),
      snapshot, error: null };
  } catch (error) {
    return { state: killSwitchReducer(next, { type: "error", error }),
      snapshot: null, error };
  }
}

/** Toggle one flag. Local refusals (zero network): no toggle
 * permission, snapshot not loaded for this system, flag not in
 * the server snapshot, disabling without a reason. On success
 * the snapshot is re-read; the change counts only when the
 * re-read shows the new value. */
export async function toggleKillSwitch(api, state, { flag, enabled, reason } = {}) {
  const refuse = (code) => {
    const error = new ApiError({ kind: "config", code });
    return { state: { ...state, error }, record: null, error };
  };
  if (!canToggleKillSwitch(state.platformPermissions)) {
    return refuse("err.killSwitchForbidden");
  }
  if (!state.systemId || !state.snapshot
      || typeof flag !== "string"
      || !(flag in state.snapshot.flags)
      || typeof enabled !== "boolean") {
    return refuse("err.killSwitchFlag");
  }
  const cleanReason = typeof reason === "string" ? reason.trim() : "";
  if (!enabled && !cleanReason) return refuse("err.killSwitchReason");

  const busy = killSwitchReducer(state, { type: "busy" });
  try {
    const record = await api.toggleKillSwitch(state.systemId,
      { flag, enabled, reason: cleanReason || undefined });
    const snapshot = await api.killSwitchSnapshot(state.systemId);
    if (snapshot.flags[flag] !== enabled) {
      const error = new ApiError({ kind: "bad_response", status: 200 });
      return { state: { ...killSwitchReducer(busy, { type: "error", error }),
          snapshot }, record, error };
    }
    return { state: killSwitchReducer(busy,
        { type: "toggled", snapshot, record }),
      record, error: null };
  } catch (error) {
    return { state: killSwitchReducer(busy, { type: "error", error }),
      record: null, error };
  }
}

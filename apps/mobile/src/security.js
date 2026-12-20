/** Step-up / MFA state + flows (Wave 22 Dev3, Wave 21 identity routes).
 *
 * Secret-handling rules baked into the state machine:
 *  - Passwords and codes are NEVER stored in state: flow functions
 *    take them as arguments, pass them to the API client, and the
 *    reducer events carry only server answers. There is no event
 *    type that could hold a password.
 *  - The TOTP enroll secret exists in state only in the
 *    "enroll-secret" phase (shown once); confirm success, dismiss,
 *    or any error path out of that phase clears it.
 *  - Backup codes exist in state only in the "backup-codes" phase
 *    (shown once); dismiss clears them. Reissue is a new server
 *    call that invalidates the old set server-side.
 *  - Step-up success is the server's stamp (stepUpVerifiedAt +
 *    method), never a client-side boolean.
 * Nothing here is persisted to device storage.
 */

export const SECURITY_UNKNOWN = Object.freeze({
  phase: "unknown", // unknown|loading|ready|busy|enroll-secret|backup-codes|error
  mfa: null, // { enabled, pending, confirmedAt } from GET /auth/mfa
  stepUp: null, // { stepUpVerifiedAt, method } from POST /auth/step-up
  enrollSecret: null, // { secret, otpauthUri } — once only, see above
  backupCodes: null, // string[] — once only, see above
  error: null,
});

export function securityReducer(state, event) {
  switch (event?.type) {
    case "load-started":
      return { ...state, phase: "loading", error: null };
    case "status-ok":
      return { ...state, phase: "ready", mfa: event.mfa, error: null };
    case "busy":
      return { ...state, phase: "busy", error: null };
    case "step-up-ok":
      return { ...state, phase: "ready", stepUp: event.stepUp, error: null };
    case "enroll-secret":
      return { ...state, phase: "enroll-secret",
        enrollSecret: event.enrollSecret, backupCodes: null, error: null };
    case "backup-codes":
      return { ...state, phase: "backup-codes",
        backupCodes: event.codes, enrollSecret: null, error: null };
    case "secret-dismissed":
      // Leaving a shown-once phase destroys the secret in state.
      return { ...state, phase: "ready",
        enrollSecret: null, backupCodes: null, error: null };
    case "mfa-changed":
      return { ...state, phase: "ready", mfa: event.mfa,
        enrollSecret: null, backupCodes: null, error: null };
    case "error":
      // Errors never keep a shown-once secret alive either: a failed
      // confirm keeps the enroll phase (user may retry the code)
      // only when the caller explicitly says so.
      return { ...state,
        phase: event.keepPhase === true ? state.phase : "ready",
        enrollSecret: event.keepPhase === true ? state.enrollSecret : null,
        backupCodes: event.keepPhase === true ? state.backupCodes : null,
        error: event.error ?? null };
    case "reset":
      return { ...SECURITY_UNKNOWN };
    default:
      return state;
  }
}

async function run(state, busyEvent, fn, okEvent, { keepPhaseOnError = false } = {}) {
  const busy = busyEvent ? securityReducer(state, busyEvent) : state;
  try {
    const result = await fn();
    return { state: securityReducer(busy, okEvent(result)),
      result, error: null };
  } catch (error) {
    return { state: securityReducer(busy,
      { type: "error", error, keepPhase: keepPhaseOnError }),
      result: null, error };
  }
}

export function loadMfaStatus(api, state = SECURITY_UNKNOWN) {
  return run(state, { type: "load-started" },
    () => api.mfaStatus(),
    (mfa) => ({ type: "status-ok", mfa }));
}

/** Step-up with exactly one proof (validateStepUp shapes it; the
 * API client refuses anything else before any network call). */
export function submitStepUp(api, state, proof) {
  return run(state, { type: "busy" },
    () => api.stepUp(proof),
    (stepUp) => ({ type: "step-up-ok", stepUp }));
}

/** Begin MFA enrollment: password proof in, shown-once secret out. */
export function beginMfaEnroll(api, state, password) {
  return run(state, { type: "busy" },
    () => api.mfaEnroll({ password }),
    (enrollSecret) => ({ type: "enroll-secret", enrollSecret }));
}

/** Confirm enrollment with a TOTP code. Success clears the secret
 * and re-reads status; failure keeps the enroll phase so the user
 * can retry a fresh code (the secret is still on screen anyway). */
export async function confirmMfaEnroll(api, state, code) {
  const confirmed = await run(state, null,
    () => api.mfaConfirm({ code }),
    () => ({ type: "secret-dismissed" }),
    { keepPhaseOnError: true });
  if (confirmed.error) return confirmed;
  const status = await loadMfaStatus(api, confirmed.state);
  return { ...status, result: confirmed.result };
}

/** Disable MFA: password + second factor, then re-read status so
 * the screen shows the server's word, not an assumption. */
export async function disableMfa(api, state, { password, code }) {
  const disabled = await run(state, { type: "busy" },
    () => api.mfaDisable({ password, code }),
    () => ({ type: "secret-dismissed" }));
  if (disabled.error) return disabled;
  const status = await loadMfaStatus(api, disabled.state);
  return { ...status, result: disabled.result };
}

/** Issue backup codes (password proof): shown once, then dismissed. */
export function issueBackupCodes(api, state, password) {
  return run(state, { type: "busy" },
    () => api.issueBackupCodes({ password }),
    ({ codes }) => ({ type: "backup-codes", codes }));
}

export function dismissShownOnce(state) {
  return securityReducer(state, { type: "secret-dismissed" });
}

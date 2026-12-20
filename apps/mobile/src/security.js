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

/** Issue backup codes: password proof, plus a second factor when
 * MFA is active (SEC-35 — the server answers MFA_REQUIRED without
 * one). Shown once, then dismissed; proofs never enter state. */
export function issueBackupCodes(api, state, password, factor = {}) {
  return run(state, { type: "busy" },
    () => api.issueBackupCodes({ password, ...factor }),
    ({ codes }) => ({ type: "backup-codes", codes }));
}

export function dismissShownOnce(state) {
  return securityReducer(state, { type: "secret-dismissed" });
}

/* ---- MFA login challenge (Wave 23, SEC-35) ----
 * When MFA is enrolled, password login answers a challenge instead
 * of a session: the user is NOT signed in until the second factor
 * completes. State carries only the server's challenge descriptor
 * (id/methods/expiry) — the password is gone after the first call
 * and the code exists only as a flow argument. */

export const LOGIN_UNKNOWN = Object.freeze({
  phase: "idle", // idle|busy|challenge|signed-in|error
  challenge: null, // { challengeToken, methods, expiresAt } — memory only, never rendered/persisted
  session: null, // { accountId, emailVerified, expiresAt } once real
  error: null,
});

export function loginReducer(state, event) {
  switch (event?.type) {
    case "busy":
      return { ...state, phase: "busy", error: null };
    case "challenge":
      return { phase: "challenge", challenge: event.challenge,
        session: null, error: null };
    case "signed-in":
      return { phase: "signed-in", challenge: null,
        session: event.session, error: null };
    case "challenge-error":
      // Wrong/expired code: stay on the challenge step so a fresh
      // code can be tried; still not signed in.
      return { ...state, phase: "challenge", session: null,
        error: event.error ?? null };
    case "error":
      return { phase: "error", challenge: null, session: null,
        error: event.error ?? null };
    case "reset":
      return { ...LOGIN_UNKNOWN };
    default:
      return state;
  }
}

function foldLoginResult(state, result) {
  if (result?.kind === "mfa_challenge") {
    return loginReducer(state, { type: "challenge", challenge: {
      challengeToken: result.challengeToken ?? null,
      methods: Array.isArray(result.methods) ? result.methods : ["totp", "backup_code"],
      expiresAt: result.expiresAt ?? null,
    } });
  }
  if (result?.kind === "session" && result.accountId) {
    return loginReducer(state, { type: "signed-in", session: {
      accountId: result.accountId,
      emailVerified: result.emailVerified === true,
      expiresAt: result.expiresAt ?? null,
    } });
  }
  return loginReducer(state, { type: "error", error: null });
}

/** Password step. Resolves to signed-in (no MFA / not enforced) or
 * the challenge phase (second factor owed) — the server decides. */
export async function submitLogin(api, state, { email, password, rememberMe }) {
  const busy = loginReducer(state, { type: "busy" });
  try {
    const result = await api.login({ email, password, rememberMe });
    return { state: foldLoginResult(busy, result), result, error: null };
  } catch (error) {
    return { state: loginReducer(busy, { type: "error", error }),
      result: null, error };
  }
}

/** Second-factor step: exactly one code, sent once, never stored.
 * Success is the server's session answer; a fresh challenge answer
 * replaces the old one instead of claiming sign-in. */
export async function submitLoginChallenge(api, state, proof) {
  if (state.phase !== "challenge" || !state.challenge) {
    return { state, result: null, error: null };
  }
  try {
    const result = await api.completeLoginMfa({
      challengeToken: state.challenge.challengeToken, ...proof });
    return { state: foldLoginResult(state, result), result, error: null };
  } catch (error) {
    return { state: loginReducer(state, { type: "challenge-error", error }),
      result: null, error };
  }
}

export function cancelLoginChallenge(state) {
  return loginReducer(state, { type: "reset" });
}

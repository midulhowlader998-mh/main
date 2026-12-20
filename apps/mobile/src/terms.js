/** Terms model (Wave 23 Dev5; Wave 24 registration consent).
 *
 * The current version is ONLY what GET /identity/terms just
 * issued — this client carries no literal version and no fallback.
 * Before that answer arrives (or when it fails) `current` is null,
 * consent cannot be recorded, and registration refuses with an
 * honest error instead of guessing a version. The server's
 * registry today seeds one effective version explicitly marked
 * placeholder: no approved legal text exists yet and none is
 * invented here — the screen says the text is not published yet
 * instead of dressing up invented clauses.
 *
 * Server contract (identity routes):
 *  - GET /identity/terms (public): { version, placeholder,
 *    contentRef, acceptedVersions } — what registration consents to.
 *  - GET /identity/terms/me: { currentVersion, placeholder,
 *    contentRef, acceptedVersion, hasAcceptedCurrent }.
 *  - POST /identity/terms/accept { termsVersion }: appends a real
 *    acceptance record; success is re-read from /terms/me, never
 *    assumed from the POST alone.
 * Registration (submitRegistration) fetches the current version
 * fresh at submit time, sends exactly that version with consent,
 * and the server refuses registration without it / with an
 * unaccepted version. A 202 is "consent submitted", not echoed
 * acceptance. Acceptance starts "unknown" and is only ever what
 * the server reported — never assumed accepted.
 */
import { ApiError, isTermsVersion, validateRegister } from "./api-client.js";

/** Nothing is known until the server answers: current is null,
 * not a client-side guess at the version. */
export const TERMS_UNKNOWN = Object.freeze({
  current: null, // { version, placeholder, contentRef } from the server
  // unknown | not-reported | consent-submitted |
  // accepted-current | accepted-older | not-accepted
  acceptanceStatus: "unknown",
  acceptedVersion: null,
  acceptedAt: null,
  consentChecked: false, // local registration checkbox, not a server record
  error: null,
});

export function termsReducer(state, event) {
  switch (event?.type) {
    case "consent-toggled":
      return { ...state, consentChecked: event.checked === true, error: null };
    case "consent-submitted":
      // Sent with a registration the server accepted (202); the
      // acceptance itself is not echoed back — see header. Without
      // a server-issued version there is nothing to submit.
      if (!state.current) return state;
      return { ...state, acceptanceStatus: "consent-submitted",
        acceptedVersion: state.current.version, acceptedAt: null, error: null };
    case "server-acceptance":
      return { ...state, current: event.current ?? state.current,
        acceptanceStatus: event.acceptanceStatus,
        acceptedVersion: event.acceptedVersion ?? null,
        acceptedAt: event.acceptedAt ?? null, error: null };
    case "not-reported":
      return { ...state, acceptanceStatus: "not-reported",
        acceptedVersion: null, acceptedAt: null, error: null };
    case "current-unknown":
      // The version could not be (re)loaded: drop any earlier one
      // and the consent tied to it rather than consenting to a
      // possibly stale version.
      return { ...state, current: null, consentChecked: false,
        error: event.error ?? null };
    case "error":
      return { ...state, error: event.error ?? null };
    case "reset":
      return { ...TERMS_UNKNOWN };
    default:
      return state;
  }
}

export function toggleTermsConsent(state, checked) {
  return termsReducer(state, { type: "consent-toggled", checked });
}

/** The accept action: consent for the server-issued current
 * version, shaped for the registration payload. Unchecked consent
 * or an unloaded version is an error key, not a payload —
 * registration must not proceed on either. */
export function termsConsentPayload(state) {
  if (!state.current || !isTermsVersion(state.current.version)) {
    return { payload: null, errorKey: "err.termsVersion" };
  }
  if (state.consentChecked !== true) {
    return { payload: null, errorKey: "err.terms" };
  }
  return { payload: { termsAccepted: true, termsVersion: state.current.version },
    errorKey: null };
}

export function markConsentSubmitted(state) {
  return termsReducer(state, { type: "consent-submitted" });
}

/** Fold a server answer into state, reading only fields the
 * server actually sent:
 *  - GET /identity/terms: { version, placeholder, contentRef }
 *    (current only; acceptance stays whatever it was / unknown)
 *  - GET /identity/terms/me: { currentVersion, placeholder,
 *    contentRef, acceptedVersion, hasAcceptedCurrent }
 * No recognizable field = not-reported (never assumed accepted);
 * a malformed version is ignored the same way, not rendered. A
 * version change drops consent checked against the old version. */
export function acceptanceFromServer(state, data) {
  if (!data || typeof data !== "object") {
    return termsReducer(state, { type: "not-reported" });
  }
  const currentVersion = isTermsVersion(data.currentVersion)
    ? data.currentVersion
    : isTermsVersion(data.version) ? data.version : null;
  const current = currentVersion === null ? state.current : {
    version: currentVersion,
    placeholder: data.placeholder === true
      || !(typeof data.contentRef === "string" && data.contentRef),
    contentRef: typeof data.contentRef === "string" && data.contentRef
      ? data.contentRef : null,
  };
  const consentChecked = current?.version === state.current?.version
    ? state.consentChecked : false;
  if (!("acceptedVersion" in data) && !("hasAcceptedCurrent" in data)) {
    // Current-version answer only: acceptance is not in it. An
    // answer with neither current nor acceptance is not-reported.
    if (currentVersion === null) {
      return termsReducer(state, { type: "not-reported" });
    }
    return { ...state, current, consentChecked, error: null };
  }
  const acceptedVersion = isTermsVersion(data.acceptedVersion)
    ? data.acceptedVersion : null;
  if (acceptedVersion === null) {
    return { ...termsReducer(state, { type: "server-acceptance", current,
      acceptanceStatus: "not-accepted", acceptedVersion: null, acceptedAt: null }),
      consentChecked };
  }
  return { ...termsReducer(state, { type: "server-acceptance", current,
    acceptanceStatus: current !== null
      && acceptedVersion === current.version
      && data.hasAcceptedCurrent !== false
      ? "accepted-current" : "accepted-older",
    acceptedVersion, acceptedAt: null }), consentChecked };
}

/** Load current terms (public) and, when signed in, the account's
 * acceptance state. A failed current-version read leaves current
 * unknown (null) with the error surfaced — never a fallback
 * version. A failed status read keeps the just-loaded current
 * version; acceptance is never guessed. */
export async function loadTerms(api, state = TERMS_UNKNOWN, { signedIn = false } = {}) {
  let next;
  try {
    next = acceptanceFromServer(state, await api.currentTerms());
    if (!next.current) {
      // A 200 without a recognizable version is not consentable.
      const error = new ApiError({ kind: "bad_response", status: 200 });
      return { state: termsReducer(next, { type: "current-unknown", error }),
        error };
    }
  } catch (error) {
    return { state: termsReducer(state, { type: "current-unknown", error }),
      error };
  }
  if (signedIn) {
    try {
      next = acceptanceFromServer(next, await api.termsStatus());
    } catch (error) {
      next = termsReducer(next, { type: "error", error });
      return { state: next, error };
    }
  }
  return { state: next, error: null };
}

/** Accept action for a signed-in account: requires the consent
 * checkbox and a server-issued current version, posts that
 * version, then re-reads /terms/me so the shown acceptance is
 * the server's record, not the POST echo. */
export async function acceptCurrentTerms(api, state) {
  const { payload, errorKey } = termsConsentPayload(state);
  if (payload === null) {
    const error = new ApiError({ kind: "config", code: errorKey });
    return { state: termsReducer(state, { type: "error", error }),
      result: null, error };
  }
  try {
    const result = await api.acceptTerms(payload.termsVersion);
    const status = await api.termsStatus();
    return { state: acceptanceFromServer(state, status), result, error: null };
  } catch (error) {
    return { state: termsReducer(state, { type: "error", error }),
      result: null, error };
  }
}

/** Registration submit (Wave 24): fetch the current terms version
 * fresh from GET /identity/terms, then register with consent for
 * exactly that version. Any termsVersion in the form input is
 * ignored — only the server's answer counts. If the version
 * cannot be loaded, registration is NOT attempted and the honest
 * load error is the result. Field errors are returned before any
 * register call; a server refusal is shown verbatim. The password
 * rides in the request values only, never in state. */
export async function submitRegistration(api, state, input = {}, now = new Date()) {
  const loaded = await loadTerms(api, state ?? TERMS_UNKNOWN);
  if (loaded.error || !loaded.state.current) {
    return { state: loaded.state, result: null,
      error: loaded.error
        ?? new ApiError({ kind: "config", code: "err.termsVersion" }),
      fieldErrors: { termsVersion: "err.termsVersion" } };
  }
  const checked = toggleTermsConsent(loaded.state,
    input.termsAccepted === true);
  const { values, errors } = validateRegister(
    { ...input, termsVersion: checked.current.version }, now);
  if (Object.keys(errors).length > 0) {
    return { state: checked, result: null, error: null, fieldErrors: errors };
  }
  try {
    const result = await api.register(values);
    return { state: markConsentSubmitted(checked), result,
      error: null, fieldErrors: {} };
  } catch (error) {
    return { state: termsReducer(checked, { type: "error", error }),
      result: null, error, fieldErrors: {} };
  }
}

/** True only when the server itself reported acceptance of the
 * current version — local consent/submission never counts. */
export function hasAcceptedCurrentTerms(state) {
  return state.current !== null
    && state.acceptanceStatus === "accepted-current"
    && state.acceptedVersion === state.current.version;
}

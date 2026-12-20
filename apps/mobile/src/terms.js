/** Terms model (Wave 23 Dev5, identity terms routes).
 *
 * The server's terms registry seeds exactly one effective version,
 * "v1", explicitly marked placeholder: no approved legal text
 * exists yet and none is invented here. This model carries the
 * version + placeholder flag and NO legal wording — the screen
 * says the text is not published yet instead of dressing up
 * invented clauses.
 *
 * Server contract (identity routes):
 *  - GET /identity/terms (public): { version, placeholder,
 *    contentRef, acceptedVersions } — what registration consents to.
 *  - GET /identity/terms/me: { currentVersion, placeholder,
 *    contentRef, acceptedVersion, hasAcceptedCurrent }.
 *  - POST /identity/terms/accept { termsVersion }: appends a real
 *    acceptance record; success is re-read from /terms/me, never
 *    assumed from the POST alone.
 * Registration consent remains an accept action too:
 * consentPayload() yields { termsAccepted, termsVersion } and the
 * server refuses registration without it / with an unaccepted
 * version. A 202 is "consent submitted", not echoed acceptance.
 * Acceptance starts "unknown" and is only ever what the server
 * reported — never assumed accepted.
 */
import { ApiError, TERMS_VERSION } from "./api-client.js";

/** Current effective terms as the registry seeds them today. Bump
 * together with the server registry + web register.js. */
export const TERMS_CURRENT = Object.freeze({
  version: TERMS_VERSION, // "v1"
  placeholder: true,
  contentRef: null, // no approved text published yet
});

export const TERMS_UNKNOWN = Object.freeze({
  current: TERMS_CURRENT,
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
      // acceptance itself is not echoed back — see header.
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

/** The accept action: consent for the current version, shaped for
 * the registration payload. Unchecked consent is an error key, not
 * a payload — registration must not proceed without it. */
export function termsConsentPayload(state) {
  if (state.consentChecked !== true) {
    return { payload: null, errorKey: "err.terms" };
  }
  return { payload: { termsAccepted: true, termsVersion: state.current.version },
    errorKey: null };
}

export function markConsentSubmitted(state) {
  return termsReducer(state, { type: "consent-submitted" });
}

const isVersion = (v) => typeof v === "string" && v.trim() === v
  && v.length > 0 && v.length <= 64 && !/[\u0000-\u0020\u007f]/.test(v);

/** Fold a server answer into state, reading only fields the
 * server actually sent:
 *  - GET /identity/terms: { version, placeholder, contentRef }
 *    (current only; acceptance stays whatever it was / unknown)
 *  - GET /identity/terms/me: { currentVersion, placeholder,
 *    contentRef, acceptedVersion, hasAcceptedCurrent }
 * No recognizable field = not-reported (never assumed accepted);
 * a malformed version is ignored the same way, not rendered. */
export function acceptanceFromServer(state, data) {
  if (!data || typeof data !== "object") {
    return termsReducer(state, { type: "not-reported" });
  }
  const currentVersion = isVersion(data.currentVersion)
    ? data.currentVersion
    : isVersion(data.version) ? data.version : null;
  const current = currentVersion === null ? state.current : {
    version: currentVersion,
    placeholder: data.placeholder === true
      || !(typeof data.contentRef === "string" && data.contentRef),
    contentRef: typeof data.contentRef === "string" && data.contentRef
      ? data.contentRef : null,
  };
  if (!("acceptedVersion" in data) && !("hasAcceptedCurrent" in data)) {
    // Current-version answer only: acceptance is not in it. An
    // answer with neither current nor acceptance is not-reported.
    if (currentVersion === null) {
      return termsReducer(state, { type: "not-reported" });
    }
    return { ...state, current };
  }
  const acceptedVersion = isVersion(data.acceptedVersion)
    ? data.acceptedVersion : null;
  if (acceptedVersion === null) {
    return termsReducer(state, { type: "server-acceptance", current,
      acceptanceStatus: "not-accepted", acceptedVersion: null, acceptedAt: null });
  }
  return termsReducer(state, { type: "server-acceptance", current,
    acceptanceStatus: acceptedVersion === current.version
      && data.hasAcceptedCurrent !== false
      ? "accepted-current" : "accepted-older",
    acceptedVersion, acceptedAt: null });
}

/** Load current terms (public) and, when signed in, the account's
 * acceptance state. A failed status read keeps the current version
 * and surfaces the error; acceptance is never guessed. */
export async function loadTerms(api, state = TERMS_UNKNOWN, { signedIn = false } = {}) {
  try {
    const current = await api.currentTerms();
    let next = acceptanceFromServer(state, current);
    if (signedIn) {
      try {
        next = acceptanceFromServer(next, await api.termsStatus());
      } catch (error) {
        next = termsReducer(next, { type: "error", error });
        return { state: next, error };
      }
    }
    return { state: next, error: null };
  } catch (error) {
    return { state: termsReducer(state, { type: "error", error }), error };
  }
}

/** Accept action for a signed-in account: requires the consent
 * checkbox, posts the current version, then re-reads /terms/me so
 * the shown acceptance is the server's record, not the POST echo. */
export async function acceptCurrentTerms(api, state) {
  if (state.consentChecked !== true) {
    const error = new ApiError({ kind: "config", code: "err.terms" });
    return { state: termsReducer(state, { type: "error", error }),
      result: null, error };
  }
  try {
    const result = await api.acceptTerms(state.current.version);
    const status = await api.termsStatus();
    return { state: acceptanceFromServer(state, status), result, error: null };
  } catch (error) {
    return { state: termsReducer(state, { type: "error", error }),
      result: null, error };
  }
}

/** True only when the server itself reported acceptance of the
 * current version — local consent/submission never counts. */
export function hasAcceptedCurrentTerms(state) {
  return state.acceptanceStatus === "accepted-current"
    && state.acceptedVersion === state.current.version;
}

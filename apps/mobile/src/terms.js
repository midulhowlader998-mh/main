/** Terms model (Wave 23 Dev5; Wave 24 registration consent;
 * Wave 26 consent-kind / reconsent state).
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
 * Server contract (identity routes / service):
 *  - GET /identity/terms (public): { version, placeholder,
 *    consentKind, contentRef, contentHash, acceptedVersions }.
 *  - GET /identity/terms/me: { currentVersion, placeholder,
 *    consentKind, contentRef, contentHash, acceptedVersions,
 *    acceptedVersion, acceptedPlaceholder, acceptedConsentKind,
 *    hasAcceptedCurrent, requiresReconsent }.
 *  - POST /identity/terms/accept { termsVersion } answers
 *    { accepted, version, placeholder, consentKind, contentHash,
 *    hasAcceptedCurrent }; success is re-read from /terms/me,
 *    never assumed from the POST alone.
 * consentKind / acceptedConsentKind / requiresReconsent are kept
 * EXACTLY as the server sent them (SEC-36): placeholder consent
 * is never relabelled terms consent, reconsent is never derived
 * from version strings, and an absent field stays null (unknown),
 * never guessed. placeholder is likewise the server's boolean
 * verbatim — it is NOT inferred from a missing contentRef.
 * Registration (submitRegistration) fetches the current version
 * fresh at submit time, sends exactly that version with consent,
 * and the server refuses registration without it / with an
 * unaccepted version. A 202 is "consent submitted", not echoed
 * acceptance. Acceptance starts "unknown" and is only ever what
 * the server reported — never assumed accepted.
 */
import {
  ApiError, isTermsConsentKind, isTermsVersion,
  termsConsentKindMatches, validateRegister,
} from "./api-client.js";

/** Nothing is known until the server answers: current is null,
 * not a client-side guess at the version, and every consent-kind /
 * reconsent field is null (unknown), not a default. */
export const TERMS_UNKNOWN = Object.freeze({
  // { version, placeholder, consentKind, contentRef, contentHash }
  current: null,
  // unknown | not-reported | consent-submitted |
  // accepted-current | accepted-older | reconsent-required |
  // not-accepted
  acceptanceStatus: "unknown",
  acceptedVersion: null,
  acceptedPlaceholder: null, // server boolean, null = unknown/none
  acceptedConsentKind: null, // server kind, null = unknown/none
  hasAcceptedCurrent: null, // server boolean, null = not reported
  requiresReconsent: null, // server boolean, null = not reported
  acceptedAt: null,
  consentChecked: false, // local registration checkbox, not a server record
  error: null,
});

export function termsReducer(state, event) {
  switch (event?.type) {
    case "consent-toggled":
      return { ...state, consentChecked: event.checked === true, error: null };
    case "consent-submitted": {
      // Sent with a registration the server accepted (202); the
      // acceptance itself is not echoed back — see header. The
      // register answer's terms summary, when it names exactly
      // the version consented to, is kept verbatim as the
      // submitted kind; anything else stays unknown. Without a
      // server-issued version there is nothing to submit.
      if (!state.current) return state;
      const summary = event.summary;
      const named = summary && summary.version === state.current.version
        && termsConsentKindMatches(summary.placeholder, summary.consentKind)
        ? summary : null;
      return { ...state, acceptanceStatus: "consent-submitted",
        acceptedVersion: state.current.version,
        acceptedPlaceholder: named ? named.placeholder : null,
        acceptedConsentKind: named ? named.consentKind : null,
        hasAcceptedCurrent: null, requiresReconsent: null,
        acceptedAt: null, error: null };
    }
    case "server-acceptance":
      return { ...state, current: event.current ?? state.current,
        acceptanceStatus: event.acceptanceStatus,
        acceptedVersion: event.acceptedVersion ?? null,
        acceptedPlaceholder: event.acceptedPlaceholder ?? null,
        acceptedConsentKind: event.acceptedConsentKind ?? null,
        hasAcceptedCurrent: event.hasAcceptedCurrent ?? null,
        requiresReconsent: event.requiresReconsent ?? null,
        acceptedAt: event.acceptedAt ?? null, error: null };
    case "not-reported":
      return { ...state, acceptanceStatus: "not-reported",
        acceptedVersion: null, acceptedPlaceholder: null,
        acceptedConsentKind: null, hasAcceptedCurrent: null,
        requiresReconsent: null, acceptedAt: null, error: null };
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
 * version, shaped for the registration payload. Unchecked consent,
 * an unloaded version, or a version whose placeholder/consentKind
 * the server did not state consistently is an error key, not a
 * payload — registration must not proceed on any of them. */
export function termsConsentPayload(state) {
  if (!state.current || !isTermsVersion(state.current.version)
      || !termsConsentKindMatches(
        state.current.placeholder, state.current.consentKind)) {
    return { payload: null, errorKey: "err.termsVersion" };
  }
  if (state.consentChecked !== true) {
    return { payload: null, errorKey: "err.terms" };
  }
  return { payload: { termsAccepted: true, termsVersion: state.current.version },
    errorKey: null };
}

export function markConsentSubmitted(state, summary = null) {
  return termsReducer(state, { type: "consent-submitted", summary });
}

/** A terms field the server sent must be well-formed and
 * self-consistent; a malformed or contradictory answer is not
 * partially trusted. Absent fields are unknown (null), not
 * malformed — the api client enforces presence on the wire, this
 * model only refuses to render a contradiction. */
function termsAnswerMalformed(data) {
  if ("placeholder" in data && typeof data.placeholder !== "boolean") {
    return true;
  }
  if ("consentKind" in data && !isTermsConsentKind(data.consentKind)) {
    return true;
  }
  if (typeof data.placeholder === "boolean"
      && "consentKind" in data
      && !termsConsentKindMatches(data.placeholder, data.consentKind)) {
    return true;
  }
  if ("contentRef" in data
      && !(data.contentRef === null || typeof data.contentRef === "string")) {
    return true;
  }
  if ("contentHash" in data
      && !(data.contentHash === null || typeof data.contentHash === "string")) {
    return true;
  }
  if ("acceptedPlaceholder" in data
      && !(data.acceptedPlaceholder === null
        || typeof data.acceptedPlaceholder === "boolean")) return true;
  if ("acceptedConsentKind" in data
      && !(data.acceptedConsentKind === null
        || isTermsConsentKind(data.acceptedConsentKind))) return true;
  if (typeof data.acceptedPlaceholder === "boolean"
      && isTermsConsentKind(data.acceptedConsentKind)
      && !termsConsentKindMatches(
        data.acceptedPlaceholder, data.acceptedConsentKind)) return true;
  if ("hasAcceptedCurrent" in data
      && typeof data.hasAcceptedCurrent !== "boolean") return true;
  if ("requiresReconsent" in data
      && typeof data.requiresReconsent !== "boolean") return true;
  if (typeof data.hasAcceptedCurrent === "boolean"
      && typeof data.requiresReconsent === "boolean"
      && data.requiresReconsent === data.hasAcceptedCurrent) return true;
  // An accepted kind/placeholder with no accepted version is a
  // pairing the server never sends.
  if ("acceptedVersion" in data) {
    const none = data.acceptedVersion === null
      || !isTermsVersion(data.acceptedVersion);
    if (none && (isTermsConsentKind(data.acceptedConsentKind)
        || typeof data.acceptedPlaceholder === "boolean")) return true;
  }
  return false;
}

/** Fold a server answer into state, reading only fields the
 * server actually sent:
 *  - GET /identity/terms: current only; acceptance stays whatever
 *    it was / unknown.
 *  - GET /identity/terms/me: current + the account's acceptance,
 *    consent kinds and requiresReconsent verbatim.
 * No recognizable field = not-reported (never assumed accepted);
 * a malformed version or a contradictory kind/reconsent pairing
 * is ignored the same way, not rendered. A version change drops
 * consent checked against the old version. Status follows the
 * server's hasAcceptedCurrent, not version-string equality: the
 * same version string consented as placeholder does NOT count
 * once real terms publish (SEC-36) — that is reconsent-required,
 * neither accepted-current nor accepted-older. */
export function acceptanceFromServer(state, data) {
  if (!data || typeof data !== "object" || termsAnswerMalformed(data)) {
    return termsReducer(state, { type: "not-reported" });
  }
  const currentVersion = isTermsVersion(data.currentVersion)
    ? data.currentVersion
    : isTermsVersion(data.version) ? data.version : null;
  const current = currentVersion === null ? state.current : {
    version: currentVersion,
    // Verbatim server boolean/kind; absent stays null (unknown),
    // never inferred from contentRef or from each other.
    placeholder: typeof data.placeholder === "boolean"
      ? data.placeholder : null,
    consentKind: isTermsConsentKind(data.consentKind)
      ? data.consentKind : null,
    contentRef: typeof data.contentRef === "string" && data.contentRef
      ? data.contentRef : null,
    contentHash: typeof data.contentHash === "string" && data.contentHash
      ? data.contentHash : null,
  };
  const consentChecked = current?.version === state.current?.version
    ? state.consentChecked : false;
  if (!("acceptedVersion" in data) && !("hasAcceptedCurrent" in data)
      && !("requiresReconsent" in data)) {
    // Current-version answer only: acceptance is not in it. An
    // answer with neither current nor acceptance is not-reported.
    if (currentVersion === null) {
      return termsReducer(state, { type: "not-reported" });
    }
    return { ...state, current, consentChecked, error: null };
  }
  const acceptedVersion = isTermsVersion(data.acceptedVersion)
    ? data.acceptedVersion : null;
  const hasAcceptedCurrent = typeof data.hasAcceptedCurrent === "boolean"
    ? data.hasAcceptedCurrent : null;
  const requiresReconsent = typeof data.requiresReconsent === "boolean"
    ? data.requiresReconsent : null;
  const acceptanceStatus = hasAcceptedCurrent === true
    ? "accepted-current"
    : acceptedVersion === null ? "not-accepted"
    : current !== null && acceptedVersion === current.version
      ? "reconsent-required" : "accepted-older";
  return { ...termsReducer(state, { type: "server-acceptance", current,
    acceptanceStatus, acceptedVersion,
    acceptedPlaceholder: typeof data.acceptedPlaceholder === "boolean"
      ? data.acceptedPlaceholder : null,
    acceptedConsentKind: isTermsConsentKind(data.acceptedConsentKind)
      ? data.acceptedConsentKind : null,
    hasAcceptedCurrent, requiresReconsent, acceptedAt: null }),
    consentChecked };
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
    if (!next.current || next.current === state.current) {
      // A 200 without a recognizable, consistent version folded
      // in fresh is not consentable — a stale earlier version
      // must never ride through a malformed fresh answer.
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
    // The register answer names the consent summary it recorded
    // ({ version, placeholder, consentKind, contentHash }); keep
    // that kind verbatim when it matches what was consented to.
    return { state: markConsentSubmitted(checked, result?.terms ?? null),
      result, error: null, fieldErrors: {} };
  } catch (error) {
    return { state: termsReducer(checked, { type: "error", error }),
      result: null, error, fieldErrors: {} };
  }
}

/** True only when the server itself reported acceptance of the
 * current version with no reconsent owed — local
 * consent/submission and version-string equality never count. */
export function hasAcceptedCurrentTerms(state) {
  return state.current !== null
    && state.acceptanceStatus === "accepted-current"
    && state.hasAcceptedCurrent === true
    && state.requiresReconsent === false
    && state.acceptedVersion === state.current.version;
}

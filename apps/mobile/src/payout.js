/** Payout destination state + flows (Wave 23 Dev5, SEC-03).
 *
 * Honesty rules baked into the state machine:
 *  - Destination status is only ever what the server answered:
 *    pending_verification / verified / rejected / disabled.
 *    Registering lands pending — never shown verified.
 *  - Registering (and requesting a payout) needs a fresh step-up
 *    stamp on the session. A STEP_UP_REQUIRED answer moves the
 *    model to an explicit step-up prompt phase holding the
 *    (non-secret, masked) pending input; after a server-confirmed
 *    step-up the held action retries exactly once. Passwords/codes
 *    are flow arguments only — no event or state field can hold one.
 *  - Ops verify/reject is offered only with the server's own
 *    platform.wallet.operate permission and never for the viewer's
 *    own destination; the flow refuses self-review locally with
 *    zero network calls (the server refuses it too).
 *  - A payout refusal (DESTINATION_NOT_VERIFIED, PAYOUT_REJECTED…)
 *    is stored as the server's error and shown verbatim; a created
 *    payout is "requested", never "paid/settled".
 *  - Tenant-less is an explicit no-tenant state with zero network
 *    calls (wallet records are tenant-scoped server-side).
 * Nothing here is persisted to device storage.
 */
import { ApiError } from "./api-client.js";

export const DESTINATION_STATUSES = Object.freeze(
  ["pending_verification", "verified", "rejected", "disabled"]);
export const PLATFORM_WALLET_OPERATE = "platform.wallet.operate";

export const PAYOUT_UNKNOWN = Object.freeze({
  phase: "unknown", // unknown|loading|ready|busy|step-up-required|no-tenant|error
  destinations: null, // server list, null = not loaded yet
  platformPermissions: null, // string[] from rbac/me/effective, null = unknown
  permissionsError: null,
  pendingAction: null, // { kind:"register"|"payout", input } held across step-up
  lastPayout: null, // server payout answer, status as answered
  notice: null, // i18n key for a server-confirmed outcome
  error: null,
});

export function payoutReducer(state, event) {
  switch (event?.type) {
    case "load-started":
      return { ...state, phase: "loading", error: null, notice: null };
    case "no-tenant":
      return { ...state, phase: "no-tenant", destinations: null,
        pendingAction: null, error: null, notice: null };
    case "list-ok":
      return { ...state, phase: "ready", destinations: event.destinations,
        error: null };
    case "permissions-ok":
      return { ...state, platformPermissions: event.permissions,
        permissionsError: null };
    case "permissions-error":
      // Unknown permissions = ops controls not offered; list stands.
      return { ...state, platformPermissions: null,
        permissionsError: event.error ?? null };
    case "busy":
      return { ...state, phase: "busy", error: null, notice: null };
    case "step-up-required":
      return { ...state, phase: "step-up-required",
        pendingAction: event.pendingAction, error: event.error ?? null,
        notice: null };
    case "destination-upserted": {
      const list = Array.isArray(state.destinations) ? state.destinations : [];
      const next = list.some((d) => d.id === event.destination.id)
        ? list.map((d) => (d.id === event.destination.id ? event.destination : d))
        : [...list, event.destination];
      return { ...state, phase: "ready", destinations: next,
        pendingAction: null, notice: event.notice ?? null, error: null };
    }
    case "payout-ok":
      return { ...state, phase: "ready", lastPayout: event.payout,
        pendingAction: null, notice: "payout.requested", error: null };
    case "prompt-dismissed":
      return { ...state, phase: "ready", pendingAction: null, error: null };
    case "error":
      return { ...state, phase: "error", pendingAction: null,
        notice: null, error: event.error ?? null };
    case "reset":
      return { ...PAYOUT_UNKNOWN };
    default:
      return state;
  }
}

const isStepUpRequired = (err) =>
  err instanceof ApiError && err.code === "STEP_UP_REQUIRED";

/** Ops may verify/reject a pending destination — never their own. */
export function canOpsReviewDestination(destination, accountId, platformPermissions) {
  return Array.isArray(platformPermissions)
    && platformPermissions.includes(PLATFORM_WALLET_OPERATE)
    && destination?.status === "pending_verification"
    && Boolean(destination?.id)
    && Boolean(accountId)
    && destination?.ownerAccountId !== accountId;
}

/** Load the server list (+ platform permissions for ops controls).
 * Tenant-less: zero network, explicit no-tenant state. A failed
 * permissions read never hides the list; it only withholds ops
 * controls (platformPermissions stays null = unknown). */
export async function loadPayoutDestinations(api, state = PAYOUT_UNKNOWN, tenantId) {
  if (!tenantId) {
    return { state: payoutReducer(state, { type: "no-tenant" }),
      destinations: null, error: null };
  }
  const loading = payoutReducer(state, { type: "load-started" });
  try {
    const { destinations } = await api.payoutDestinations();
    let next = payoutReducer(loading, { type: "list-ok", destinations });
    try {
      const { permissions } = await api.platformPermissions();
      next = payoutReducer(next, { type: "permissions-ok", permissions });
    } catch (error) {
      next = payoutReducer(next, { type: "permissions-error", error });
    }
    return { state: next, destinations, error: null };
  } catch (error) {
    return { state: payoutReducer(loading, { type: "error", error }),
      destinations: null, error };
  }
}

async function runHeldAction(api, state, pendingAction) {
  const busy = payoutReducer(state, { type: "busy" });
  try {
    if (pendingAction.kind === "register") {
      const destination = await api.registerPayoutDestination(pendingAction.input);
      return { state: payoutReducer(busy, { type: "destination-upserted",
          destination, notice: "payout.destRegistered" }),
        destination, payout: null, error: null };
    }
    const payout = await api.requestPayout(pendingAction.input);
    return { state: payoutReducer(busy, { type: "payout-ok", payout }),
      destination: null, payout, error: null };
  } catch (error) {
    if (isStepUpRequired(error)) {
      return { state: payoutReducer(busy,
          { type: "step-up-required", pendingAction, error }),
        destination: null, payout: null, error };
    }
    return { state: payoutReducer(busy, { type: "error", error }),
      destination: null, payout: null, error };
  }
}

/** Register a destination. Without a fresh step-up stamp the model
 * stops at the prompt phase (input held, nothing claimed); with one
 * it lands pending_verification exactly as the server answered. */
export function registerPayoutDestination(api, state, input) {
  return runHeldAction(api, state, { kind: "register", input });
}

/** Request a payout. An unverified destination is refused by the
 * server (DESTINATION_NOT_VERIFIED) and that refusal is the result;
 * success is only ever the server's "requested" payout. */
export function requestPayout(api, state, input) {
  return runHeldAction(api, state, { kind: "payout", input });
}

/** Answer the step-up prompt: one proof to the server, then the
 * held action retries exactly once. A failed proof keeps the
 * prompt (input still held); a second STEP_UP_REQUIRED after a
 * confirmed step-up is surfaced as an error, never looped. */
export async function submitPayoutStepUp(api, state, proof) {
  const pendingAction = state.pendingAction;
  if (!pendingAction) {
    const error = new ApiError({ kind: "config", code: "err.proofRequired" });
    return { state, destination: null, payout: null, error };
  }
  try {
    await api.stepUp(proof);
  } catch (error) {
    // SEC-35: password-only step-up is refused when MFA is active
    // (MFA_REQUIRED) — keep the prompt and flag that a second
    // factor method must be picked next.
    const factorRequired = error instanceof ApiError
      && error.code === "MFA_REQUIRED";
    return { state: { ...state, error,
        stepUpFactorRequired: factorRequired || state.stepUpFactorRequired === true },
      destination: null, payout: null, error };
  }
  const retried = await runHeldAction(api, state, pendingAction);
  if (retried.state.phase === "step-up-required") {
    return { ...retried,
      state: payoutReducer(retried.state, { type: "error", error: retried.error }) };
  }
  return retried;
}

export function dismissStepUpPrompt(state) {
  return payoutReducer(state, { type: "prompt-dismissed" });
}

async function runDestinationWrite(api, state, fn, notice) {
  const busy = payoutReducer(state, { type: "busy" });
  try {
    const destination = await fn();
    return { state: payoutReducer(busy,
        { type: "destination-upserted", destination, notice }),
      destination, error: null };
  } catch (error) {
    return { state: payoutReducer(busy, { type: "error", error }),
      destination: null, error };
  }
}

export function disablePayoutDestination(api, state, destinationId) {
  return runDestinationWrite(api, state,
    () => api.disablePayoutDestination(destinationId), "payout.destDisabledNotice");
}

/** Ops verify. Self-review and missing platform permission are
 * refused locally (zero network) — the button is not offered for
 * them either; the server remains the final gate. */
export function verifyPayoutDestination(api, state, destination, accountId, verificationRef) {
  if (!canOpsReviewDestination(destination, accountId, state.platformPermissions)) {
    const error = new ApiError({ kind: "config", code: "err.cannotVerifyOwn" });
    return Promise.resolve({ state: { ...state, error }, destination: null, error });
  }
  return runDestinationWrite(api, state,
    () => api.verifyPayoutDestination(destination.id, verificationRef),
    "payout.destVerifiedNotice");
}

export function rejectPayoutDestination(api, state, destination, accountId, reason) {
  if (!canOpsReviewDestination(destination, accountId, state.platformPermissions)) {
    const error = new ApiError({ kind: "config", code: "err.cannotVerifyOwn" });
    return Promise.resolve({ state: { ...state, error }, destination: null, error });
  }
  return runDestinationWrite(api, state,
    () => api.rejectPayoutDestination(destination.id, reason),
    "payout.destRejectedNotice");
}

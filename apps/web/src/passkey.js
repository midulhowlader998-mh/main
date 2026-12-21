/** Passkey (WebAuthn) screens + ceremony helpers (steps 16-20,
 * design §7.5). Pure and injectable like sessions.js: rendering is
 * string-in/string-out and the browser ceremony takes the api client
 * and navigator.credentials as arguments, so every state is
 * unit-testable without a DOM or a real authenticator. main.js owns
 * the wiring; api.js owns the six server routes.
 *
 * Honesty rules:
 *  - The private key and biometric check never leave the device:
 *    this file only converts the server's base64url options into
 *    the buffers navigator.credentials needs and converts the
 *    device's answer back to base64url JSON for the server.
 *  - Unsupported device/browser and a user-cancelled ceremony are
 *    stated plainly with the password path pointed out; no screen
 *    is left stuck busy and no success is claimed before the
 *    server's own 2xx answer.
 *  - A 503 not_configured answer (server has no WebAuthn config)
 *    is shown as exactly that, never as an empty list or success.
 *  - MFA_REQUIRED (stale step-up) sends the user to the step-up
 *    section on the same security page; the ceremony is retried by
 *    the user afterwards, never silently replayed.
 *  - Revoking is two-step and the confirm wording says plainly
 *    that this device key will no longer work (design §2.7: a
 *    revoked credential stays revoked; a new passkey must be made).
 *  - Labels and every other server string are escaped; passkey ids
 *    live only in data-* bindings, never as visible text. */
import { normalizeLocale, t } from "./i18n.js";
import { escapeHtml } from "./register.js";
import { formatSessionMoment } from "./sessions.js";

/* ---- base64url <-> bytes (WebAuthn JSON encoding) ---- */

const BASE64URL_PATTERN = /^[A-Za-z0-9_-]*$/;
const BASE64URL_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** Strict base64url decode: anything outside the alphabet, bad
 * padding, a length that cannot be whole bytes, non-canonical
 * trailing bits (e.g. "AR" for the byte "AQ" encodes), or a value
 * over the byte cap is a TypeError, never a silently mangled or
 * unbounded buffer handed to the authenticator. The default cap
 * (1024 bytes, the WebAuthn credential-id ceiling) stops a broken
 * or hostile server answer from making the page decode megabytes;
 * callers pass tighter min/max bounds per field. */
export function base64UrlToBytes(value, { minBytes = 0, maxBytes = 1024 } = {}) {
  if (typeof value !== "string" || !BASE64URL_PATTERN.test(value)
      || value.length % 4 === 1
      || value.length > Math.ceil(maxBytes / 3) * 4) {
    throw new TypeError("not base64url");
  }
  const rem = value.length % 4;
  if (rem === 2 || rem === 3) {
    const last = BASE64URL_ALPHABET.indexOf(value[value.length - 1]);
    if ((rem === 2 && (last & 0x0f) !== 0)
        || (rem === 3 && (last & 0x03) !== 0)) {
      throw new TypeError("not canonical base64url");
    }
  }
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/")
    + "=".repeat((4 - (value.length % 4)) % 4);
  let binary;
  try {
    binary = atob(base64);
  } catch {
    throw new TypeError("not base64url");
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  if (bytes.length < minBytes || bytes.length > maxBytes) {
    throw new TypeError("base64url length out of bounds");
  }
  return bytes;
}

/** Encode an ArrayBuffer / typed array / byte array as unpadded
 * base64url, the exact shape the server's strict decoder accepts. */
export function bytesToBase64Url(input) {
  const bytes = input instanceof Uint8Array ? input
    : ArrayBuffer.isView(input)
      ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
      : new Uint8Array(input ?? []);
  let binary = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/* ---- support detection + error classification ---- */

/** True only when this browser can actually run a ceremony:
 * a secure context, the PublicKeyCredential constructor, and both
 * navigator.credentials methods. Injectable for tests; the default
 * reads the real globals and never throws where they are absent. */
export function isPasskeySupported(env = globalThis) {
  try {
    if (env?.isSecureContext === false) return false;
    const credentials = env?.navigator?.credentials;
    return typeof env?.PublicKeyCredential === "function"
      && typeof credentials?.create === "function"
      && typeof credentials?.get === "function";
  } catch {
    return false;
  }
}

function namedError(name, message) {
  const err = new Error(message);
  err.name = name;
  return err;
}

/** Classify a ceremony failure for honest wording. NotAllowedError
 * is deliberately ambiguous in WebAuthn (user cancelled, timed
 * out, or no usable passkey on this device) — the copy says all
 * three instead of guessing one. */
export function classifyPasskeyError(err) {
  const name = typeof err?.name === "string" ? err.name : "";
  if (name === "NotAllowedError" || name === "AbortError") return "cancelled";
  if (name === "NotSupportedError") return "unsupported";
  if (name === "InvalidStateError") return "alreadyRegistered";
  if (name === "SecurityError") return "security";
  return "unknown";
}

export const PASSKEY_ERROR_KEYS = Object.freeze({
  cancelled: "passkey.cancelled",
  unsupported: "passkey.unsupported",
  alreadyRegistered: "passkey.alreadyRegistered",
  security: "passkey.securityError",
  unknown: "passkey.ceremonyFailed",
});

/** Stale step-up: the server's own signal that a fresh identity
 * proof is needed before register/revoke (design §2.3). */
export function isStepUpRequired(err) {
  // Only the documented code (design §2.3). The STEP_UP_REQUIRED
  // alias is deliberately not honoured here: a forged/foreign
  // answer must not be able to raise the step-up prompt.
  return err?.code === "MFA_REQUIRED";
}

/** Server has no WebAuthn configuration (design §7.1): 503
 * MODULE_DISABLED with reason not_configured. A display error that
 * kept code+details but not status (older page state) still counts;
 * an explicit different status does not. */
export function isPasskeyNotConfigured(err) {
  return (err?.status === 503 || err?.status === undefined)
    && err?.code === "MODULE_DISABLED"
    && err?.details?.reason === "not_configured";
}

/* ---- options -> navigator.credentials, answer -> JSON ---- */

function requireRecord(value, what) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError(`bad passkey ${what}`);
  }
  return value;
}

/** Transports this platform knows (same list the server keeps);
 * anything else a server or device claims is dropped, never
 * forwarded or rendered as-is. */
export const KNOWN_TRANSPORTS = Object.freeze(
  ["usb", "nfc", "ble", "internal", "hybrid", "smart-card"]);

function knownTransports(list) {
  if (!Array.isArray(list)) return [];
  return [...new Set(list.filter((x) => KNOWN_TRANSPORTS.includes(x)))];
}

/* Options pinning (Security return P2, design §2.3/§2.4): the
 * security-critical ceremony values are never taken on trust from
 * the server answer. A field that is absent is pinned to the
 * design value; a field present with a weaker/different value is
 * an honest rejection before the device is ever called — a
 * downgraded ceremony (no user verification, non-discoverable
 * credential, direct attestation, RS256, injected
 * allowCredentials, a 1-byte challenge) must not reach the
 * authenticator even if the server answer is broken or hostile. */
const PINNED_ALGS = Object.freeze([-7, -8]); // ES256, EdDSA only
const CHALLENGE_BOUNDS = { minBytes: 16, maxBytes: 64 };
const USER_ID_BOUNDS = { minBytes: 16, maxBytes: 64 };
const CREDENTIAL_ID_BOUNDS = { minBytes: 16, maxBytes: 1023 };
const MAX_EXCLUDED = 256;
const MAX_TIMEOUT_MS = 600_000;

/** rp id must be a bare hostname (no scheme/port/path); when the
 * page's own hostname is known it must also be that host or a
 * registrable parent of it, exactly as WebAuthn requires. */
function pinnedRpId(value, hostname) {
  if (typeof value !== "string" || !value || value.length > 253
      || !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i
        .test(value)) {
    throw new TypeError("bad passkey rp id");
  }
  const rpId = value.toLowerCase();
  if (typeof hostname === "string" && hostname) {
    const host = hostname.toLowerCase();
    if (host !== rpId && !host.endsWith(`.${rpId}`)) {
      throw new TypeError("passkey rp id is not this site");
    }
  }
  return rpId;
}

function pinnedTimeout(value) {
  if (value === undefined) return {};
  if (!Number.isFinite(value) || value <= 0 || value > MAX_TIMEOUT_MS) {
    throw new TypeError("bad passkey timeout");
  }
  return { timeout: value };
}

function descriptorToPublicKey(descriptor) {
  requireRecord(descriptor, "credential descriptor");
  if (descriptor.type !== undefined && descriptor.type !== "public-key") {
    throw new TypeError("bad passkey credential descriptor");
  }
  const transports = knownTransports(descriptor.transports);
  return {
    type: "public-key",
    id: base64UrlToBytes(descriptor.id, CREDENTIAL_ID_BOUNDS),
    ...(transports.length ? { transports } : {}),
  };
}

/** Server registration options (base64url JSON) -> the
 * PublicKeyCredentialCreationOptions navigator.credentials.create
 * expects. challenge / user handle / excluded ids become buffers;
 * userVerification, residentKey, attestation and the algorithm
 * list are pinned to design §2.3 (see pinning note above). */
export function registrationOptionsToPublicKey(options,
    hostname = globalThis.location?.hostname) {
  requireRecord(options, "registration options");
  requireRecord(options.rp, "registration rp");
  requireRecord(options.user, "registration user");
  if (typeof options.user.name !== "string" || !options.user.name
      || options.user.name.length > 128
      || !Array.isArray(options.pubKeyCredParams)
      || options.pubKeyCredParams.length === 0
      || options.pubKeyCredParams.length > PINNED_ALGS.length) {
    throw new TypeError("bad passkey registration options");
  }
  const algs = [];
  for (const param of options.pubKeyCredParams) {
    if (!param || typeof param !== "object"
        || (param.type !== undefined && param.type !== "public-key")
        || !PINNED_ALGS.includes(param.alg)) {
      throw new TypeError("passkey algorithm not allowed");
    }
    if (!algs.includes(param.alg)) algs.push(param.alg);
  }
  const selection = options.authenticatorSelection;
  if (selection !== undefined) {
    requireRecord(selection, "authenticator selection");
    if ((selection.residentKey !== undefined
          && selection.residentKey !== "required")
        || (selection.requireResidentKey !== undefined
          && selection.requireResidentKey !== true)
        || (selection.userVerification !== undefined
          && selection.userVerification !== "required")) {
      throw new TypeError("passkey selection downgrade refused");
    }
  }
  if (options.attestation !== undefined && options.attestation !== "none") {
    throw new TypeError("passkey attestation downgrade refused");
  }
  const excluded = options.excludeCredentials ?? [];
  if (!Array.isArray(excluded) || excluded.length > MAX_EXCLUDED) {
    throw new TypeError("bad passkey excludeCredentials");
  }
  const displayName = options.user.displayName ?? options.user.name;
  if (typeof displayName !== "string" || displayName.length > 128) {
    throw new TypeError("bad passkey registration options");
  }
  return {
    rp: { id: pinnedRpId(options.rp.id, hostname),
      name: String(options.rp.name ?? options.rp.id).slice(0, 128) },
    user: {
      id: base64UrlToBytes(options.user.id, USER_ID_BOUNDS),
      name: options.user.name,
      displayName,
    },
    challenge: base64UrlToBytes(options.challenge, CHALLENGE_BOUNDS),
    pubKeyCredParams: algs.map((alg) => ({ type: "public-key", alg })),
    ...pinnedTimeout(options.timeout),
    excludeCredentials: excluded.map(descriptorToPublicKey),
    // Built here, never spread from the server answer: unknown
    // selection keys (e.g. an attachment restriction) do not ride
    // along, and the design values hold even if the server omits
    // the whole selection object.
    authenticatorSelection: { residentKey: "required",
      requireResidentKey: true, userVerification: "required" },
    attestation: "none",
  };
}

/** Server authentication options -> PublicKeyCredentialRequestOptions.
 * Discoverable login only (design §2.4): allowCredentials is pinned
 * empty — an injected credential list is refused, not forwarded —
 * and userVerification is pinned "required". */
export function authenticationOptionsToPublicKey(options,
    hostname = globalThis.location?.hostname) {
  requireRecord(options, "authentication options");
  if (options.userVerification !== undefined
      && options.userVerification !== "required") {
    throw new TypeError("passkey userVerification downgrade refused");
  }
  if (options.allowCredentials !== undefined
      && (!Array.isArray(options.allowCredentials)
        || options.allowCredentials.length !== 0)) {
    throw new TypeError("passkey allowCredentials must stay empty");
  }
  return {
    challenge: base64UrlToBytes(options.challenge, CHALLENGE_BOUNDS),
    rpId: pinnedRpId(options.rpId, hostname),
    allowCredentials: [],
    userVerification: "required",
    ...pinnedTimeout(options.timeout),
  };
}

function bufferField(response, field) {
  const value = response?.[field];
  if (!value || (typeof value !== "object")) {
    throw namedError("NotAllowedError", `passkey answer missing ${field}`);
  }
  const byteLength = value.byteLength ?? value.length;
  if (!Number.isFinite(byteLength) || byteLength > 1_048_576) {
    throw namedError("NotAllowedError", `passkey answer ${field} too large`);
  }
  return bytesToBase64Url(value);
}

/** Device answer -> the exact JSON shape the server parses
 * (design §7.3): { id, type: "public-key", response: {...} } with
 * every buffer base64url. Only the documented fields are sent;
 * nothing else the device returned is forwarded or stored. */
export function credentialToJson(credential, kind) {
  if (!credential || typeof credential !== "object" || !credential.response) {
    throw namedError("NotAllowedError", "passkey ceremony returned no credential");
  }
  const id = typeof credential.id === "string" && credential.id
      && credential.id.length <= 2048
    ? credential.id : bytesToBase64Url(credential.rawId);
  if (!id) throw namedError("NotAllowedError", "passkey answer missing id");
  const response = credential.response;
  if (kind === "create") {
    let transports = [];
    try {
      const listed = typeof response.getTransports === "function"
        ? response.getTransports() : [];
      transports = knownTransports(listed);
    } catch { transports = []; }
    return {
      id, type: "public-key",
      response: {
        clientDataJSON: bufferField(response, "clientDataJSON"),
        attestationObject: bufferField(response, "attestationObject"),
        ...(transports.length ? { transports } : {}),
      },
    };
  }
  return {
    id, type: "public-key",
    response: {
      clientDataJSON: bufferField(response, "clientDataJSON"),
      authenticatorData: bufferField(response, "authenticatorData"),
      signature: bufferField(response, "signature"),
      userHandle: response.userHandle
        ? bytesToBase64Url(response.userHandle) : null,
    },
  };
}

/** Optional device name for a new passkey: trimmed, capped at the
 * server's 120 characters; empty means the caller supplies the
 * coarse device label instead. */
export function validatePasskeyLabel(input = {}) {
  const label = String(input.label ?? "").trim();
  if (label.length > 120) {
    return { values: {}, errors: { label: "passkey.labelTooLong" } };
  }
  return { values: { label }, errors: {} };
}

/* ---- ceremonies (injectable api + credentials) ---- */

/** Add a passkey: server options -> device ceremony -> server
 * verify. Support is checked before any request, so an unsupported
 * browser never mints a challenge. Server errors (MFA_REQUIRED,
 * 503 not_configured, PASSKEY_FAILED, limit) propagate unchanged
 * for the caller to word honestly. */
export async function registerPasskey({ api, credentials, label } = {}) {
  if (typeof credentials?.create !== "function") {
    throw namedError("NotSupportedError", "passkey not supported here");
  }
  const options = await api.passkeyRegisterOptions();
  const credential = await credentials.create({
    publicKey: registrationOptionsToPublicKey(options),
  });
  return api.passkeyRegisterVerify(credentialToJson(credential, "create"), label);
}

/** Sign in with a passkey (discoverable): server options -> device
 * ceremony -> server verify, which issues the session cookie.
 * rememberMe/deviceLabel ride along exactly like password login. */
export async function loginWithPasskey({ api, credentials, deviceLabel, rememberMe } = {}) {
  if (typeof credentials?.get !== "function") {
    throw namedError("NotSupportedError", "passkey not supported here");
  }
  const options = await api.passkeyLoginOptions();
  const credential = await credentials.get({
    publicKey: authenticationOptionsToPublicKey(options),
  });
  return api.passkeyLoginVerify({
    credential: credentialToJson(credential, "get"),
    deviceLabel, rememberMe: rememberMe === true,
  });
}

/* ---- rendering: security-settings section ---- */

function passkeyCard(locale, ui, passkey) {
  const busy = ui.busy ? ' disabled aria-busy="true"' : "";
  const label = typeof passkey.label === "string" && passkey.label
    ? passkey.label : t(locale, "passkey.unknownDevice");
  const rows = [
    ["passkey.createdAt", formatSessionMoment(locale, passkey.createdAt)],
    ["passkey.lastUsedAt", passkey.lastUsedAt
      ? formatSessionMoment(locale, passkey.lastUsedAt)
      : t(locale, "passkey.neverUsed")],
  ];
  const transports = Array.isArray(passkey.transports) && passkey.transports.length
    ? `<p class="muted">${escapeHtml(t(locale, "passkey.transports"))}: ${escapeHtml(passkey.transports.join(", "))}</p>` : "";
  const clone = passkey.cloneSuspected === true
    ? `<div class="alert alert-error" role="alert"><p>${escapeHtml(t(locale, "passkey.cloneWarning"))}</p></div>` : "";
  const confirm = ui.confirmId === passkey.id
    ? `<div class="alert alert-notice passkey-confirm" role="alertdialog" aria-label="${escapeHtml(t(locale, "passkey.confirmRevoke"))}">
  <p>${escapeHtml(t(locale, "passkey.confirmRevoke"))}</p>
  <p class="passkey-actions">
    <button type="button" class="btn btn-primary" data-action="passkey-revoke" data-id="${escapeHtml(passkey.id)}" data-confirmed="true"${busy}>${escapeHtml(t(locale, "passkey.confirmYes"))}</button>
    <button type="button" class="btn" data-action="passkey-cancel-confirm"${busy}>${escapeHtml(t(locale, "passkey.confirmNo"))}</button>
  </p>
</div>` : "";
  return `<article class="card passkey-card">
  <h3>${escapeHtml(label)} <span class="state-badge">${escapeHtml(t(locale,
    passkey.backedUp === true ? "passkey.synced" : "passkey.notSynced"))}</span></h3>
  <dl class="profile-list">${rows.map(([key, value]) =>
    `<div><dt>${escapeHtml(t(locale, key))}</dt><dd>${escapeHtml(value)}</dd></div>`).join("")}</dl>
  ${transports}${clone}${confirm}
  ${ui.confirmId === passkey.id ? "" : `<p class="passkey-actions">
    <button type="button" class="btn" data-action="passkey-revoke" data-id="${escapeHtml(passkey.id)}"${busy}>${escapeHtml(t(locale, "passkey.revoke"))}</button>
  </p>`}
</article>`;
}

/** Passkey section of the security-settings page (design §7.5).
 * `state` is the whole security page state: the list and its error
 * come from the page data jobs (data.passkeys / errors.passkeys),
 * ceremony UI state from state.passkeyUi { supported?, busy,
 * confirmId, labelValue, labelErrorKey, stepUpNeeded }.
 * Unsupported browsers still see (and can revoke) the list; only
 * adding is disabled, with the password path stated. */
export function renderPasskeySection(locale, state) {
  const loc = normalizeLocale(locale);
  const ui = state?.passkeyUi ?? {};
  const supported = typeof ui.supported === "boolean"
    ? ui.supported : isPasskeySupported();
  const passkeys = state?.data?.passkeys;
  const listError = state?.errors?.passkeys ?? null;
  const notConfigured = listError && isPasskeyNotConfigured(listError);
  let list;
  if (notConfigured) {
    list = `<div class="alert alert-error" role="alert">
  <p>${escapeHtml(t(loc, "passkey.notConfigured"))}</p>
  <p class="muted">${escapeHtml(listError.message)} (<code>${escapeHtml(listError.code)}</code>)</p>
</div>`;
  } else if (listError?.message) {
    list = `<div class="alert alert-error" role="alert">
  <p>${escapeHtml(t(loc, "passkey.loadError"))} ${escapeHtml(listError.message)}${listError.code ? ` (<code>${escapeHtml(listError.code)}</code>)` : ""}</p>
  <p class="passkey-actions"><button type="button" class="btn" data-action="passkey-retry"${ui.busy ? ' disabled aria-busy="true"' : ""}>${escapeHtml(t(loc, "passkey.retry"))}</button></p>
</div>`;
  } else if (!Array.isArray(passkeys)) {
    list = `<div class="empty-state" role="status" aria-busy="true">
  <p><span class="spinner" aria-hidden="true"></span>${escapeHtml(t(loc, "passkey.checking"))}</p></div>`;
  } else if (passkeys.length === 0) {
    list = `<div class="empty-state" role="status">
  <p class="empty-title">${escapeHtml(t(loc, "passkey.emptyTitle"))}</p>
  <p>${escapeHtml(t(loc, "passkey.emptyBody"))}</p></div>`;
  } else {
    list = `<div class="passkey-grid">${passkeys.map((p) => passkeyCard(loc, ui, p)).join("")}</div>`;
  }
  const stepUp = ui.stepUpNeeded
    ? `<div class="alert alert-notice" role="alert">
  <p>${escapeHtml(t(loc, "passkey.stepUpNeeded"))}</p>
  <p class="passkey-actions"><button type="button" class="btn btn-primary" data-action="passkey-goto-stepup">${escapeHtml(t(loc, "passkey.gotoStepUp"))}</button></p>
</div>` : "";
  const unsupported = supported ? ""
    : `<div class="alert alert-notice" role="status"><p>${escapeHtml(t(loc, "passkey.unsupported"))}</p></div>`;
  const addBusy = ui.busy === "add";
  const addDisabled = !supported || Boolean(ui.busy) || Boolean(notConfigured);
  const labelError = ui.labelErrorKey
    ? `<p class="field-error" id="err-passkey-label" role="alert">${escapeHtml(t(loc, ui.labelErrorKey))}</p>` : "";
  const add = `<h3>${escapeHtml(t(loc, "passkey.addTitle"))}</h3>
  <p class="muted">${escapeHtml(t(loc, "passkey.addNote"))}</p>
  ${unsupported}
  <form class="page-form" data-page-form="security-passkey-add">
    <div class="field"><label for="passkey-label">${escapeHtml(t(loc, "passkey.label"))}</label>
    <input id="passkey-label" name="label" maxlength="120" autocomplete="off"
      value="${escapeHtml(ui.labelValue ?? "")}" aria-describedby="passkey-label-hint${ui.labelErrorKey ? " err-passkey-label" : ""}"${ui.labelErrorKey ? ' aria-invalid="true"' : ""}>
    <p class="hint" id="passkey-label-hint">${escapeHtml(t(loc, "passkey.labelHint"))}</p>${labelError}</div>
    <button type="submit" class="btn btn-primary"${addDisabled ? " disabled" : ""}${addBusy ? ' aria-busy="true"' : ""}>${escapeHtml(t(loc, addBusy ? "passkey.adding" : "passkey.add"))}</button>
  </form>`;
  return `<section class="page-section passkey-section" aria-label="${escapeHtml(t(loc, "passkey.title"))}">
  <h2>${escapeHtml(t(loc, "passkey.title"))}</h2>
  <p class="muted">${escapeHtml(t(loc, "passkey.lead"))}</p>
  ${stepUp}${list}${add}
</section>`;
}

/* ---- rendering: login screen ---- */

/** "Sign in with a passkey" block under the password form
 * (design §7.5). form.passkey = { supported?, busy, error }.
 * Unsupported: the button is disabled and the honest message
 * points at the password form above — the screen never hangs
 * waiting for a ceremony that cannot run. */
export function renderPasskeyLogin(locale, form) {
  const loc = normalizeLocale(locale);
  const ui = form?.passkey ?? {};
  const supported = typeof ui.supported === "boolean"
    ? ui.supported : isPasskeySupported();
  const busy = ui.busy === true;
  const error = ui.error?.message
    ? `<div class="alert alert-error" role="alert"><p>${escapeHtml(ui.error.message)}${ui.error.code ? ` (<code>${escapeHtml(ui.error.code)}</code>)` : ""}</p></div>` : "";
  const unsupported = supported ? ""
    : `<p class="muted" role="status">${escapeHtml(t(loc, "passkey.unsupported"))}</p>`;
  return `<section class="passkey-login" aria-label="${escapeHtml(t(loc, "passkey.loginTitle"))}">
  <h2>${escapeHtml(t(loc, "passkey.loginTitle"))}</h2>
  <p class="muted">${escapeHtml(t(loc, "passkey.loginNote"))}</p>
  ${error}${unsupported}
  <button type="button" class="btn btn-block passkey-login-btn" data-action="passkey-login"${!supported || busy ? " disabled" : ""}${busy ? ' aria-busy="true"' : ""}>${escapeHtml(t(loc, busy ? "passkey.loginBusy" : "passkey.login"))}</button>
</section>`;
}

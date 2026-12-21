/** Wave 22 Dev4: security settings (MFA / step-up / backup codes) and
 * the wallet payout-destination section. Pure render functions like
 * pages.js; main.js owns fetching/actions and passes real API answers.
 *
 * Honesty rules:
 *  - MFA state, destination status and step-up results render only
 *    what the server answered; a failed section shows its own error.
 *  - The TOTP secret / otpauth URI and fresh backup codes exist only
 *    in in-memory page state from the server's one-time answer. They
 *    are never stored, never re-fetched, and main.js clears them on
 *    navigation away. No QR code is claimed: the otpauth text is
 *    shown for manual entry, labelled as such.
 *  - Passwords and codes are password/one-time-code inputs with no
 *    value ever rendered back.
 *  - Ops verify/reject controls render only behind the platform gate
 *    (platform.wallet.operate from GET /rbac/me/effective?scope=
 *    platform) and never for the viewer's own destination — the
 *    server refuses self-verification, so the button is not offered.
 *  - Every server string is escaped, ids in data-* attributes too. */
import { normalizeLocale, t } from "./i18n.js";
import { escapeHtml } from "./register.js";
import { renderPasskeySection } from "./passkey.js";

const busyAttr = (state, key) => (state?.busy === key ? ' disabled aria-busy="true"' : "");

function sectionError(locale, error) {
  if (!error?.message) return "";
  const code = error.code ? ` (<code>${escapeHtml(error.code)}</code>)` : "";
  return `<div class="alert alert-error" role="alert"><p>${escapeHtml(t(locale, "page.sectionError"))} ${escapeHtml(error.message)}${code}</p></div>`;
}

function signInGate(locale) {
  return `<div class="notice"><p>${escapeHtml(t(locale, "page.signIn"))}</p>
  <p class="cta-row"><a class="btn btn-primary" href="#/login">${escapeHtml(t(locale, "nav.login"))}</a>
  <a class="btn" href="#/register">${escapeHtml(t(locale, "nav.register"))}</a></p></div>`;
}

function shell(locale, name, state, inner) {
  const notice = state?.noticeKey
    ? `<div class="alert alert-notice" role="status"><p>${escapeHtml(t(locale, state.noticeKey))}</p></div>` : "";
  const actionError = state?.actionError ? sectionError(locale, state.actionError) : "";
  const retry = state?.status === "error" || state?.errors
    ? `<p class="cta-row"><button type="button" class="btn" data-action="retry-page" data-page="${name}">${escapeHtml(t(locale, "page.retry"))}</button></p>` : "";
  return `<section class="section">
  <h1>${escapeHtml(t(locale, `${name}.title`))}</h1>
  <p class="lead">${escapeHtml(t(locale, `${name}.lead`))}</p>
  ${notice}${actionError}${inner}${retry}
</section>`;
}

function passwordField(locale, id, name, labelKey) {
  return `<div class="field"><label for="${id}">${escapeHtml(t(locale, labelKey))}</label>
    <input id="${id}" name="${name}" type="password" required autocomplete="current-password"></div>`;
}

function codeField(locale, id, name, labelKey, { required = true } = {}) {
  return `<div class="field"><label for="${id}">${escapeHtml(t(locale, labelKey))}</label>
    <input id="${id}" name="${name}" type="text" ${required ? "required" : ""}
      autocomplete="one-time-code" autocapitalize="characters" spellcheck="false"></div>`;
}

/** Step-up prompt (POST /auth/step-up): exactly one proof — current
 * password, a TOTP code, or a single-use backup code. The method
 * picker decides which single field main.js sends; the server stamps
 * this session and money routes read that stamp, never a client
 * claim. `needed` highlights the prompt after a STEP_UP_REQUIRED
 * answer; the last server-confirmed result is shown when present. */
export function renderStepUpSection(locale, state, { formKind, prefix }) {
  const needed = state?.stepUpNeeded
    ? `<div class="alert alert-notice" role="alert"><p>${escapeHtml(t(locale, "security.stepUpNeeded"))}</p></div>` : "";
  const done = state?.stepUp?.stepUpVerifiedAt
    ? `<p class="muted">${escapeHtml(t(locale, "security.stepUpDone"))}:
      ${escapeHtml(state.stepUp.method ?? "—")} · ${escapeHtml(state.stepUp.stepUpVerifiedAt)}</p>` : "";
  return `<section class="page-section" id="${prefix}-step-up"><h2>${escapeHtml(t(locale, "security.stepUpTitle"))}</h2>
  <p class="muted">${escapeHtml(t(locale, "security.stepUpNote"))}</p>
  ${needed}${done}
  <form class="page-form" data-page-form="${formKind}">
    <div class="field"><label for="${prefix}-stepup-method">${escapeHtml(t(locale, "security.stepUpMethod"))}</label>
    <select id="${prefix}-stepup-method" name="method">
      <option value="password">${escapeHtml(t(locale, "security.stepUpPassword"))}</option>
      <option value="totp">${escapeHtml(t(locale, "security.stepUpTotp"))}</option>
      <option value="backup">${escapeHtml(t(locale, "security.stepUpBackup"))}</option>
    </select></div>
    ${passwordField(locale, `${prefix}-stepup-password`, "password", "field.password")}
    ${codeField(locale, `${prefix}-stepup-totp`, "totpCode", "security.totpCode", { required: false })}
    ${codeField(locale, `${prefix}-stepup-backup`, "backupCode", "security.backupCode", { required: false })}
    <button type="submit" class="btn btn-primary"${busyAttr(state, formKind)}>${escapeHtml(t(locale, "security.stepUpSubmit"))}</button>
  </form></section>`;
}

/* ---- Security settings page (#/settings/security, #/security) ---- */

export function renderSecurityPage(locale, state, auth) {
  const loc = normalizeLocale(locale);
  if (auth?.status !== "authenticated") return shell(loc, "security", state, signInGate(loc));
  const status = state?.data?.mfaStatus ?? null;
  const statusError = state?.errors?.mfaStatus ?? null;
  let statusBody;
  if (statusError) statusBody = sectionError(loc, statusError);
  else if (!status) {
    statusBody = `<div class="empty-state" role="status" aria-busy="true"><p>${escapeHtml(t(loc, "page.checking"))}</p></div>`;
  } else {
    const key = status.enabled === true ? "security.mfaEnabled"
      : status.pending === true ? "security.mfaPending" : "security.mfaDisabled";
    statusBody = `<p><span class="state-badge">${escapeHtml(t(loc, key))}</span>
      ${status.confirmedAt ? `<span class="muted"> · ${escapeHtml(t(loc, "security.mfaConfirmedAt"))}: ${escapeHtml(status.confirmedAt)}</span>` : ""}</p>`;
  }
  const enrollment = state?.enrollment?.secret
    ? `<div class="alert alert-notice" role="status">
      <p>${escapeHtml(t(loc, "security.secretOnce"))}</p>
      <p>${escapeHtml(t(loc, "security.secretLabel"))}: <code class="secret-code">${escapeHtml(state.enrollment.secret)}</code></p>
      ${state.enrollment.otpauthUri
        ? `<p>${escapeHtml(t(loc, "security.otpauthLabel"))}: <code class="secret-code">${escapeHtml(state.enrollment.otpauthUri)}</code></p>` : ""}
      <p class="muted">${escapeHtml(t(loc, "security.noQrNote"))}</p>
    </div>` : "";
  const enroll = status?.enabled === true ? "" : `<section class="page-section">
    <h2>${escapeHtml(t(loc, "security.mfaEnrollTitle"))}</h2>
    <p class="muted">${escapeHtml(t(loc, "security.mfaEnrollNote"))}</p>
    ${enrollment}
    <form class="page-form" data-page-form="security-mfa-enroll">
      ${passwordField(loc, "security-enroll-password", "password", "field.password")}
      <button type="submit" class="btn btn-primary"${busyAttr(state, "security-mfa-enroll")}>${escapeHtml(t(loc, "security.mfaEnroll"))}</button>
    </form></section>`;
  const confirm = (status?.pending === true || state?.enrollment)
    ? `<section class="page-section"><h2>${escapeHtml(t(loc, "security.mfaConfirmTitle"))}</h2>
    <form class="page-form" data-page-form="security-mfa-confirm">
      ${codeField(loc, "security-confirm-code", "code", "security.totpCode")}
      <button type="submit" class="btn btn-primary"${busyAttr(state, "security-mfa-confirm")}>${escapeHtml(t(loc, "security.mfaConfirm"))}</button>
    </form></section>` : "";
  const disable = (status?.enabled === true || status?.pending === true)
    ? `<section class="page-section"><h2>${escapeHtml(t(loc, "security.mfaDisableTitle"))}</h2>
    <p class="muted">${escapeHtml(t(loc, "security.mfaDisableNote"))}</p>
    <form class="page-form" data-page-form="security-mfa-disable">
      ${passwordField(loc, "security-disable-password", "password", "field.password")}
      ${codeField(loc, "security-disable-code", "code", "security.mfaDisableCode", { required: status?.enabled === true })}
      <button type="submit" class="btn"${busyAttr(state, "security-mfa-disable")}>${escapeHtml(t(loc, "security.mfaDisable"))}</button>
    </form></section>` : "";
  const freshCodes = Array.isArray(state?.freshBackupCodes) && state.freshBackupCodes.length
    ? `<div class="alert alert-notice" role="status">
      <p>${escapeHtml(t(loc, "security.backupOnce"))} (${state.freshBackupCodes.length})</p>
      <ul class="page-list">${state.freshBackupCodes.map((code) =>
        `<li class="card"><code class="secret-code">${escapeHtml(code)}</code></li>`).join("")}</ul>
    </div>` : "";
  const backup = `<section class="page-section"><h2>${escapeHtml(t(loc, "security.backupTitle"))}</h2>
    <p class="muted">${escapeHtml(t(loc, "security.backupNote"))}</p>
    ${freshCodes}
    <form class="page-form" data-page-form="security-backup-codes">
      ${passwordField(loc, "security-backup-password", "password", "field.password")}
      ${codeField(loc, "security-backup-factor", "code", "security.mfaDisableCode", { required: status?.enabled === true })}
      <button type="submit" class="btn btn-primary"${busyAttr(state, "security-backup-codes")}>${escapeHtml(t(loc, "security.backupRegenerate"))}</button>
    </form></section>`;
  // Honest scope (Wave 23): login does not challenge for MFA yet
  // (SEC-35 pending server-side; pinned by real-api-e2e.test.js).
  // The note keeps "MFA on" from reading as login protection until
  // the server actually challenges — then this note and that test
  // change together with the second-step login form.
  const inner = `<section class="page-section"><h2>${escapeHtml(t(loc, "security.mfaTitle"))}</h2>${statusBody}
    <p class="muted">${escapeHtml(t(loc, "security.mfaScopeNote"))}</p></section>`
    + enroll + confirm + disable + backup
    // Steps 16-20 (§7.5): passkey list/add/revoke, directly above
    // the step-up section its MFA_REQUIRED path sends the user to.
    + renderPasskeySection(loc, state)
    + renderStepUpSection(loc, state, { formKind: "security-step-up", prefix: "security" });
  return shell(loc, "security", state, inner);
}

/* ---- Wallet payout destinations ------------------------------------ */

export const DESTINATION_STATUS_KEYS = Object.freeze({
  pending_verification: "wallet.destPending",
  verified: "wallet.destVerified",
  rejected: "wallet.destRejected",
  disabled: "wallet.destDisabled",
});

export function destinationStatusKey(status) {
  return DESTINATION_STATUS_KEYS[status] ?? null;
}

/** Platform gate for ops verify/reject: only the server's effective
 * platform permissions count; anything else (missing, error, tenant
 * scope) means the controls are not offered. */
export function hasPlatformWalletOperate(platformPermissions) {
  return Array.isArray(platformPermissions?.permissions)
    && platformPermissions.permissions.includes("platform.wallet.operate");
}

/** Ops may verify/reject a pending destination — never their own
 * (the server refuses self-verification with FORBIDDEN). */
export function canOpsReviewDestination(destination, auth, platformPermissions) {
  return hasPlatformWalletOperate(platformPermissions)
    && destination?.status === "pending_verification"
    && Boolean(destination?.id)
    && destination?.ownerAccountId !== auth?.me?.accountId;
}

function destinationCard(locale, state, auth, destination) {
  const d = destination ?? {};
  const statusKey = destinationStatusKey(d.status);
  const badge = statusKey ? t(locale, statusKey) : String(d.status ?? "—");
  const ops = canOpsReviewDestination(d, auth, state?.data?.platformPermissions);
  const own = d.ownerAccountId !== undefined && d.ownerAccountId === auth?.me?.accountId;
  const meta = [
    d.destinationRef ? `${t(locale, "wallet.destRef")}: ${d.destinationRef}` : null,
    d.last4 ? `${t(locale, "wallet.destLast4")}: ${d.last4}` : null,
    !own && d.ownerAccountId ? `${t(locale, "wallet.destOwner")}: ${d.ownerAccountId}` : null,
    d.rejectionReason ? `${t(locale, "wallet.destRejectionReason")}: ${d.rejectionReason}` : null,
    d.verificationRef ? `${t(locale, "wallet.destVerificationRef")}: ${d.verificationRef}` : null,
    d.createdAt ? String(d.createdAt) : null,
  ].filter(Boolean).join(" · ");
  const opsForms = ops ? `
    <form class="page-form" data-page-form="wallet-destination-verify" data-destination-id="${escapeHtml(d.id)}">
      <div class="field"><label for="dest-verify-ref-${escapeHtml(d.id)}">${escapeHtml(t(locale, "wallet.destVerificationRef"))}</label>
      <input id="dest-verify-ref-${escapeHtml(d.id)}" name="verificationRef" required maxlength="200" autocomplete="off"></div>
      <button type="submit" class="btn btn-primary"${busyAttr(state, `destination-verify:${d.id}`)}>${escapeHtml(t(locale, "wallet.destVerify"))}</button>
    </form>
    <form class="page-form" data-page-form="wallet-destination-reject" data-destination-id="${escapeHtml(d.id)}">
      <div class="field"><label for="dest-reject-reason-${escapeHtml(d.id)}">${escapeHtml(t(locale, "wallet.destRejectionReason"))}</label>
      <input id="dest-reject-reason-${escapeHtml(d.id)}" name="reason" required maxlength="500" autocomplete="off"></div>
      <button type="submit" class="btn"${busyAttr(state, `destination-reject:${d.id}`)}>${escapeHtml(t(locale, "wallet.destReject"))}</button>
    </form>` : "";
  const disable = d.status !== "disabled" && d.id
    ? `<button type="button" class="btn" data-action="destination-disable" data-id="${escapeHtml(d.id)}"${busyAttr(state, `destination-disable:${d.id}`)}>${escapeHtml(t(locale, "wallet.destDisable"))}</button>` : "";
  return `<li class="card">
    <strong>${escapeHtml(d.label ?? d.destinationRef ?? d.id ?? "—")}</strong>
    <span class="state-badge dest-status-${escapeHtml(d.status ?? "unknown")}">${escapeHtml(badge)}</span>
    <p class="muted">${escapeHtml(meta)}</p>
    ${opsForms}${disable}
  </li>`;
}

/** Payout-destination section of the wallet page: the server's list
 * with honest status badges, register form (fresh step-up required
 * server-side; a STEP_UP_REQUIRED answer opens the step-up prompt
 * below and main.js retries the held registration once), payout
 * request form (the server refuses unverified destinations — that
 * refusal is shown verbatim, never dressed as success), and the
 * step-up prompt itself. */
export function renderPayoutDestinations(locale, state, auth) {
  const loc = normalizeLocale(locale);
  const destinations = state?.data?.destinations;
  const listError = state?.errors?.destinations ?? null;
  let list;
  if (listError) list = sectionError(loc, listError);
  else if (!Array.isArray(destinations)) {
    list = `<div class="empty-state" role="status" aria-busy="true"><p>${escapeHtml(t(loc, "page.checking"))}</p></div>`;
  } else if (destinations.length === 0) {
    list = `<div class="empty-state" role="status"><p>${escapeHtml(t(loc, "wallet.destNone"))}</p></div>`;
  } else {
    list = `<ul class="page-list">${destinations.map((d) => destinationCard(loc, state, auth, d)).join("")}</ul>`;
  }
  const gateError = state?.errors?.platformPermissions
    ? sectionError(loc, state.errors.platformPermissions) : "";
  const register = `<form class="page-form" data-page-form="wallet-destination-register">
    <div class="field"><label for="dest-ref">${escapeHtml(t(loc, "wallet.destRef"))}</label>
    <input id="dest-ref" name="destinationRef" required maxlength="200" autocomplete="off"
      aria-describedby="dest-ref-hint">
    <p class="hint" id="dest-ref-hint">${escapeHtml(t(loc, "wallet.destRefHint"))}</p></div>
    <div class="field"><label for="dest-label">${escapeHtml(t(loc, "wallet.destLabel"))}</label>
    <input id="dest-label" name="label" maxlength="80" autocomplete="off"></div>
    <div class="field"><label for="dest-last4">${escapeHtml(t(loc, "wallet.destLast4"))}</label>
    <input id="dest-last4" name="last4" maxlength="4" inputmode="numeric" autocomplete="off"></div>
    <button type="submit" class="btn btn-primary"${busyAttr(state, "wallet-destination-register")}>${escapeHtml(t(loc, "wallet.destRegister"))}</button>
  </form>`;
  const refs = Array.isArray(destinations)
    ? destinations.filter((d) => d?.destinationRef) : [];
  const payoutRefField = refs.length
    ? `<div class="field"><label for="payout-dest-ref">${escapeHtml(t(loc, "wallet.destRef"))}</label>
    <select id="payout-dest-ref" name="destinationRef">${refs.map((d) => {
      const key = destinationStatusKey(d.status);
      const label = `${d.label ?? d.destinationRef} (${key ? t(loc, key) : String(d.status ?? "—")})`;
      return `<option value="${escapeHtml(d.destinationRef)}">${escapeHtml(label)}</option>`;
    }).join("")}</select></div>`
    : `<div class="field"><label for="payout-dest-ref">${escapeHtml(t(loc, "wallet.destRef"))}</label>
    <input id="payout-dest-ref" name="destinationRef" required maxlength="200" autocomplete="off"></div>`;
  const payout = `<h3>${escapeHtml(t(loc, "wallet.payoutTitle"))}</h3>
  <p class="muted">${escapeHtml(t(loc, "wallet.payoutNote"))}</p>
  <form class="page-form" data-page-form="wallet-payout">
    ${payoutRefField}
    <div class="field"><label for="payout-amount">${escapeHtml(t(loc, "wallet.amountMinor"))}</label>
    <input id="payout-amount" name="amountMinor" type="number" min="1" step="1" required inputmode="numeric"></div>
    <button type="submit" class="btn btn-primary"${busyAttr(state, "wallet-payout")}>${escapeHtml(t(loc, "wallet.payoutSubmit"))}</button>
  </form>`;
  return `<section class="page-section"><h2>${escapeHtml(t(loc, "wallet.destTitle"))}</h2>
  <p class="muted">${escapeHtml(t(loc, "wallet.destNote"))}</p>
  ${gateError}${list}
  <h3>${escapeHtml(t(loc, "wallet.destRegisterTitle"))}</h3>
  ${register}
  ${payout}
</section>
${renderStepUpSection(loc, state, { formKind: "wallet-step-up", prefix: "wallet" })}`;
}

/* ---- Client validation (server re-validates everything) ------------ */

const present = (value) => typeof value === "string" && value.length > 0;

/** Exactly one proof leaves the client, chosen by the method picker;
 * the other fields are dropped even if filled, because the server
 * refuses more than one proof. */
export function validateStepUp(input = {}) {
  const method = ["password", "totp", "backup"].includes(input.method) ? input.method : "password";
  if (method === "password") {
    return present(input.password)
      ? { values: { password: input.password }, errors: {} }
      : { values: {}, errors: { password: "err.passwordRequired" } };
  }
  if (method === "totp") {
    const totpCode = String(input.totpCode ?? "").trim();
    return /^\d{6}$/.test(totpCode)
      ? { values: { totpCode }, errors: {} }
      : { values: {}, errors: { totpCode: "security.totpCode" } };
  }
  const backupCode = String(input.backupCode ?? "").trim();
  return backupCode
    ? { values: { backupCode }, errors: {} }
    : { values: {}, errors: { backupCode: "security.backupCode" } };
}

export function validatePasswordProof(input = {}) {
  return present(input.password)
    ? { values: { password: input.password }, errors: {} }
    : { values: {}, errors: { password: "err.passwordRequired" } };
}

export function validateMfaConfirm(input = {}) {
  const code = String(input.code ?? "").trim();
  return /^\d{6}$/.test(code)
    ? { values: { code }, errors: {} }
    : { values: {}, errors: { code: "security.totpCode" } };
}

/** Disable needs the password plus, while MFA is active, the second
 * factor (TOTP or backup code) — the server decides; the client only
 * requires the password and passes the code through when given. */
export function validateMfaDisable(input = {}) {
  if (!present(input.password)) {
    return { values: {}, errors: { password: "err.passwordRequired" } };
  }
  const code = String(input.code ?? "").trim();
  return { values: { password: input.password, ...(code ? { code } : {}) }, errors: {} };
}

/** Backup-code regeneration (SEC-35): password plus, while MFA is
 * active, one factor — a 6-digit code is the TOTP, anything else is
 * treated as a backup code; exactly one factor leaves the client. */
export function validateBackupCodes(input = {}) {
  if (!present(input.password)) {
    return { values: {}, errors: { password: "err.passwordRequired" } };
  }
  const code = String(input.code ?? "").trim();
  const factor = !code ? {}
    : /^\d{6}$/.test(code) ? { totpCode: code } : { backupCode: code };
  return { values: { password: input.password, factor }, errors: {} };
}

export function validateDestinationRegister(input = {}) {
  const destinationRef = String(input.destinationRef ?? "").trim();
  const label = String(input.label ?? "").trim();
  const last4 = String(input.last4 ?? "").trim();
  const errors = {};
  if (!destinationRef || destinationRef.length > 200) errors.destinationRef = "wallet.destRef";
  if (label.length > 80) errors.label = "wallet.destLabel";
  if (last4 && !/^[0-9]{2,4}$/.test(last4)) errors.last4 = "wallet.destLast4";
  return {
    values: {
      destinationRef,
      ...(label ? { label } : {}),
      ...(last4 ? { last4 } : {}),
    },
    errors,
  };
}

export function validateDestinationVerify(input = {}) {
  const verificationRef = String(input.verificationRef ?? "").trim();
  return verificationRef
    ? { values: { verificationRef }, errors: {} }
    : { values: {}, errors: { verificationRef: "wallet.destVerificationRef" } };
}

export function validateDestinationReject(input = {}) {
  const reason = String(input.reason ?? "").trim();
  return reason
    ? { values: { reason }, errors: {} }
    : { values: {}, errors: { reason: "wallet.destRejectionReason" } };
}

export function validatePayout(input = {}) {
  const destinationRef = String(input.destinationRef ?? "").trim();
  const amountMinor = Number(input.amountMinor);
  const errors = {};
  if (!destinationRef) errors.destinationRef = "wallet.destRef";
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
    errors.amountMinor = "wallet.amountMinor";
  }
  return { values: { destinationRef, amountMinor }, errors };
}

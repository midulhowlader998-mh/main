/** Registration + email-verification screens (steps 1–5, Developer 5).
 * Pure logic and render only; main.js owns state and side effects, api.js
 * owns the fetch. Contract (docs/architecture/
 * steps-0001-0005-registration-design.md §2.5/2.6/2.9):
 *  - Register is POST /api/v1/identity/accounts (no second path); the
 *    answer is an enumeration-safe acceptance { accepted, emailVerified,
 *    verificationDelivery } — the same for a new and a duplicate email,
 *    so this screen never claims an account was created.
 *  - verificationDelivery is queued | accepted | not_configured | failed.
 *    Only "queued" may say the mail was queued; "accepted" (resend) means
 *    the request was accepted and the send outcome is not disclosed, to
 *    stay enumeration-safe — neither "sent" nor "mail not configured".
 *    not_configured/failed/unknown state honestly that nothing was sent,
 *    with a resend path.
 *  - Verify landing is #/verify?token=… -> POST /api/v1/auth/verify-email;
 *    resend is POST /api/v1/auth/verify-email/resend. Until the server
 *    wires these, the real server/transport error is shown — never a
 *    fake success.
 *  - Terms consent is required and sent as termsAccepted + termsVersion. */
import { normalizeLocale, t } from "./i18n.js";
import { validateRegister, ApiError } from "./api.js";

/** Version of the terms the checkbox refers to; sent with every
 * registration so the server records exactly what was accepted. Bump
 * this when the terms text changes. */
export const TERMS_VERSION = "v1";

export const DELIVERY_STATES = Object.freeze(["queued", "accepted", "not_configured", "failed"]);

export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

/** Full registration validation: api.js field rules plus terms consent
 * and the password-must-not-contain-email/handle rule (§2.2). Returns
 * { values, errors }; values is the exact API payload, including
 * termsAccepted/termsVersion. */
export function validateRegistration(input = {}, now = new Date()) {
  const { values, errors } = validateRegister(input, now);
  const accepted = input.termsAccepted === true || input.termsAccepted === "on" || input.termsAccepted === "true";
  if (!accepted) errors.termsAccepted = "err.terms";
  if (!errors.password && typeof values.password === "string") {
    const pw = values.password.toLowerCase();
    const emailLocal = String(values.email ?? "").split("@")[0];
    if ((emailLocal && pw.includes(emailLocal)) || (values.handle && pw.includes(values.handle))) {
      errors.password = "err.passwordContains";
    }
  }
  return { values: { ...values, termsAccepted: accepted, termsVersion: TERMS_VERSION }, errors };
}

/** Honest i18n key for a delivery state; anything unrecognized is
 * "unknown" and claims nothing was sent. */
export function deliveryKey(delivery) {
  if (delivery === "queued") return "pending.queued";
  // Enumeration-safe acceptance: outcome undisclosed, claim neither
  // "sent" nor "mail not configured".
  if (delivery === "accepted") return "pending.accepted";
  if (delivery === "failed") return "pending.failed";
  if (delivery === "not_configured") return "pending.notConfigured";
  return "pending.unknown";
}

/** Map a server/transport failure to a form field + client message key
 * when the code is known (§2.5: handle errors are explicit; duplicate
 * email/phone never surface as errors). Unknown codes return nulls and
 * the caller shows the server's own localized message. */
export function mapRegisterError(err) {
  if (!(err instanceof ApiError) || err.kind !== "http") return { field: null, messageKey: null };
  if (err.code === "HANDLE_TAKEN") return { field: "handle", messageKey: "err.handleTaken" };
  if (err.code === "HANDLE_RESERVED") return { field: "handle", messageKey: "err.handleReserved" };
  if (err.status === 429 || err.code === "RATE_LIMITED") return { field: null, messageKey: "err.rateLimited" };
  if (err.code === "VERIFICATION_INVALID") return { field: null, messageKey: "verify.failed" };
  const field = err.details?.field;
  const fieldKeys = {
    email: "err.email", password: "err.password", displayName: "err.displayName",
    handle: "err.handle", phone: "err.phone", dateOfBirth: "err.dob",
    termsAccepted: "err.terms", avatarUrl: null,
  };
  if (typeof field === "string" && field in fieldKeys) {
    return { field, messageKey: fieldKeys[field] };
  }
  return { field: null, messageKey: null };
}

/** Double-submit guard: acquire() returns false while a submit is in
 * flight, so a second tap/Enter cannot send a second request. */
export function createSubmitGuard() {
  let busy = false;
  return {
    acquire() { if (busy) return false; busy = true; return true; },
    release() { busy = false; },
    get busy() { return busy; },
  };
}

/* ---- Render ------------------------------------------------------------ */

function field(locale, form, { name, labelKey, type = "text", autocomplete = "", hintKey = null, required = true, inputmode = null }) {
  const errorKey = form?.fieldErrors?.[name];
  const describedBy = [hintKey ? `hint-${name}` : null, errorKey ? `err-${name}` : null].filter(Boolean).join(" ");
  const secret = type === "password";
  const value = secret ? "" : escapeHtml(form?.values?.[name] ?? "");
  return `<div class="field">
  <label for="field-${name}">${escapeHtml(t(locale, labelKey))}</label>
  <input id="field-${name}" name="${name}" type="${type}" value="${value}"
    ${autocomplete ? `autocomplete="${autocomplete}"` : ""}${inputmode ? ` inputmode="${inputmode}"` : ""}
    ${required ? "required" : ""}${errorKey ? ' aria-invalid="true"' : ""}
    ${describedBy ? `aria-describedby="${describedBy}"` : ""}>
  ${hintKey ? `<p class="hint" id="hint-${name}">${escapeHtml(t(locale, hintKey))}</p>` : ""}
  ${errorKey ? `<p class="field-error" id="err-${name}" role="alert">${escapeHtml(t(locale, errorKey))}</p>` : ""}
</div>`;
}

function termsField(locale, form) {
  const errorKey = form?.fieldErrors?.termsAccepted;
  const checked = form?.values?.termsAccepted === true || form?.values?.termsAccepted === "on";
  return `<div class="field">
  <label class="check-field" for="field-termsAccepted">
    <input id="field-termsAccepted" name="termsAccepted" type="checkbox" value="on"
      ${checked ? "checked" : ""}${errorKey ? ' aria-invalid="true" aria-describedby="err-termsAccepted"' : ""}>
    <span>${escapeHtml(t(locale, "field.terms"))} (${escapeHtml(TERMS_VERSION)})</span>
  </label>
  <p class="form-links"><a href="#/terms">${escapeHtml(t(locale, "terms.readLink"))}</a></p>
  ${errorKey ? `<p class="field-error" id="err-termsAccepted" role="alert">${escapeHtml(t(locale, errorKey))}</p>` : ""}
</div>`;
}

/** Registration screen. `errorBoxHtml`/`noticeHtml` are rendered by
 * app.js so every auth screen shares one honest error/notice style. */
export function renderRegisterScreen(locale, form, { errorBoxHtml = "", noticeHtml = "" } = {}) {
  const loc = normalizeLocale(locale);
  const submitting = form?.submitting === true;
  return `<section class="section auth-section">
  <h1>${escapeHtml(t(loc, "auth.register.title"))}</h1>
  <p class="lead">${escapeHtml(t(loc, "auth.register.lead"))}</p>
  ${noticeHtml}
  ${errorBoxHtml}
  <form class="auth-form" data-auth-form="register" novalidate>
  ${field(loc, form, { name: "displayName", labelKey: "field.displayName", autocomplete: "name" })}
  ${field(loc, form, { name: "handle", labelKey: "field.handle", autocomplete: "username", hintKey: "hint.handle" })}
  ${field(loc, form, { name: "email", labelKey: "field.email", type: "email", autocomplete: "email", inputmode: "email" })}
  ${field(loc, form, { name: "phone", labelKey: "field.phone", type: "tel", autocomplete: "tel", hintKey: "hint.phone", required: false, inputmode: "tel" })}
  ${field(loc, form, { name: "dateOfBirth", labelKey: "field.dateOfBirth", type: "date", autocomplete: "bday", hintKey: "hint.dob" })}
  ${field(loc, form, { name: "password", labelKey: "field.password", type: "password", autocomplete: "new-password", hintKey: "hint.password" })}
  ${termsField(loc, form)}
  <button type="submit" class="btn btn-primary btn-block" ${submitting ? 'disabled aria-busy="true"' : ""}>${escapeHtml(t(loc, submitting ? "auth.register.submitting" : "auth.register.submit"))}</button>
  </form>
  <p class="form-links">${escapeHtml(t(loc, "auth.haveAccount"))} <a href="#/login">${escapeHtml(t(loc, "nav.login"))}</a></p>
</section>`;
}

/** Verification-pending screen. form.pending = { email, delivery } from
 * the server's acceptance answer; without it (direct visit) no state is
 * invented — only the honest explanation and the resend form. */
export function renderPendingScreen(locale, form, { errorBoxHtml = "" } = {}) {
  const loc = normalizeLocale(locale);
  const pending = form?.pending ?? null;
  const submitting = form?.submitting === true;
  const deliveryHtml = pending
    ? `<div class="alert ${pending.delivery === "queued" || pending.delivery === "accepted" ? "alert-notice" : "alert-error"}" role="status">
  <p>${escapeHtml(t(loc, deliveryKey(pending.delivery)))}</p>
</div>`
    : `<div class="empty-state" role="status"><p class="empty-title">${escapeHtml(t(loc, "empty.title"))}</p>
  <p>${escapeHtml(t(loc, "pending.noState"))}</p></div>`;
  const resendForm = { ...form, values: { email: pending?.email ?? form?.values?.email ?? "" } };
  return `<section class="section auth-section">
  <h1>${escapeHtml(t(loc, "pending.title"))}</h1>
  <p class="lead">${escapeHtml(t(loc, "pending.lead"))}</p>
  ${deliveryHtml}
  ${errorBoxHtml}
  <h2>${escapeHtml(t(loc, "pending.resendTitle"))}</h2>
  <form class="auth-form" data-auth-form="resend" novalidate>
  ${field(loc, resendForm, { name: "email", labelKey: "field.email", type: "email", autocomplete: "email", inputmode: "email" })}
  <button type="submit" class="btn btn-primary btn-block" ${submitting ? 'disabled aria-busy="true"' : ""}>${escapeHtml(t(loc, submitting ? "pending.resending" : "pending.resendSubmit"))}</button>
  </form>
  <p class="form-links"><a href="#/login">${escapeHtml(t(loc, "auth.backToLogin"))}</a></p>
</section>`;
}

/** Verify-link landing. state: { status: "checking"|"success"|"failed"|
 * "no-token", error: { message, code } | null }. The token itself is
 * never rendered. */
export function renderVerifyScreen(locale, state, { errorBoxHtml = "" } = {}) {
  const loc = normalizeLocale(locale);
  const status = state?.status ?? "no-token";
  const body = {
    checking: `<div class="empty-state" role="status" aria-busy="true"><p class="empty-title">${escapeHtml(t(loc, "verify.checking"))}</p></div>`,
    success: `<div class="alert alert-notice" role="status"><p>${escapeHtml(t(loc, "verify.success"))}</p></div>
  <p class="cta-row"><a class="btn btn-primary" href="#/login">${escapeHtml(t(loc, "nav.login"))}</a></p>`,
    failed: `<div class="alert alert-error" role="alert"><p>${escapeHtml(t(loc, "verify.failed"))}</p></div>
  ${errorBoxHtml}
  <p class="cta-row"><a class="btn btn-primary" href="#/verify-pending">${escapeHtml(t(loc, "pending.resendTitle"))}</a>
  <a class="btn" href="#/login">${escapeHtml(t(loc, "auth.backToLogin"))}</a></p>`,
    "no-token": `<div class="alert alert-error" role="alert"><p>${escapeHtml(t(loc, "verify.noToken"))}</p></div>
  <p class="cta-row"><a class="btn btn-primary" href="#/verify-pending">${escapeHtml(t(loc, "pending.resendTitle"))}</a></p>`,
  }[status] ?? "";
  return `<section class="section auth-section">
  <h1>${escapeHtml(t(loc, "verify.title"))}</h1>
  ${body}
</section>`;
}

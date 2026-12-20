/** Wave 26 Dev4: terms admin page (#/ops/terms), platform-gated.
 * Pure render like kill-switch-page.js; main.js fetches the real
 * server answers into `state`: { status, permissions,
 * permissionsError, versions, versionsError, busy, noticeKey,
 * actionError, formErrors, values } where versions is the server's
 * list answer below. Form values kept for re-render never include
 * the terms content itself.
 *
 * Server contract (identity terms admin, Wave 26 — probed over
 * real HTTP against the wired app):
 *  - GET  /api/v1/identity/terms/versions (platform.audit.read)
 *      -> { versions: [{ version, status, contentRef, contentHash,
 *           contentVerified, placeholder, effectiveFrom,
 *           registeredAt, retiredAt, acceptedUntil, consentKind }],
 *           current, acceptedVersions,
 *           readiness: { ok, state, version, placeholder,
 *           consentKind, contentRef, contentHash, reason } }
 *  - POST /api/v1/identity/terms/versions (platform.terms.manage)
 *      body { version, contentRef, contentHash, content?,
 *      effectiveFrom? } -> 201 the registered draft record. Real
 *      versions only: contentRef + SHA-256 hash are mandatory, a
 *      placeholder cannot be created or edited here, supplied
 *      content is verified against the hash (mismatch refuses with
 *      TERMS_CONTENT_REJECTED and registers nothing).
 *  - POST /api/v1/identity/terms/versions/:version/effective
 *      (platform.terms.manage) body { content?,
 *      acceptPreviousUntil?, effectiveFrom? } -> { version,
 *      current, acceptedVersions, readiness }. An unverified real
 *      version needs its content here; a retired version can never
 *      become effective again; the previous version retires.
 *
 * Gate honesty: controls follow the server's effective platform
 * permissions only. audit.read without terms.manage sees the list
 * and no form; terms.manage without audit.read cannot read the
 * list, so no blind form is offered either. The server re-checks
 * every call and its refusal is shown verbatim — nothing is
 * flipped locally. Every server string is escaped. */
import { normalizeLocale, t } from "./i18n.js";
import { escapeHtml } from "./register.js";

export const TERMS_ADMIN_VIEW_PERMISSION = "platform.audit.read";
export const TERMS_ADMIN_MANAGE_PERMISSION = "platform.terms.manage";

function hasPermission(permissions, code) {
  return Array.isArray(permissions?.permissions)
    && permissions.permissions.includes(code);
}
export function canViewTermsAdmin(permissions) {
  return hasPermission(permissions, TERMS_ADMIN_VIEW_PERMISSION);
}
export function canManageTermsAdmin(permissions) {
  return hasPermission(permissions, TERMS_ADMIN_MANAGE_PERMISSION);
}

const HASH_RE = /^(?:sha256:)?[0-9a-fA-F]{64}$/;

/** Register form: mirrors the server's shape rules so an obviously
 * invalid submit never leaves the page; the server still decides.
 * Content is optional here (verification can happen at effective
 * time) and is never kept in re-render values. */
export function validateTermsRegister(input = {}) {
  const version = String(input.version ?? "").trim();
  const contentRef = String(input.contentRef ?? "").trim();
  const contentHash = String(input.contentHash ?? "").trim();
  const content = typeof input.content === "string" && input.content
    ? input.content : null;
  const effectiveFrom = String(input.effectiveFrom ?? "").trim() || null;
  const errors = {};
  if (!version || version.length > 64 || /\s/.test(version)) {
    errors.version = "tadmin.versionInvalid";
  }
  if (!contentRef || contentRef.length > 500) {
    errors.contentRef = "tadmin.contentRefInvalid";
  }
  if (!HASH_RE.test(contentHash)) errors.contentHash = "tadmin.hashInvalid";
  if (effectiveFrom && Number.isNaN(Date.parse(effectiveFrom))) {
    errors.effectiveFrom = "tadmin.stampInvalid";
  }
  return {
    values: { version, contentRef, contentHash, content, effectiveFrom },
    errors,
  };
}

/** Effective form: content optional (required by the server only
 * while the version is unverified), grace stamp optional. */
export function validateTermsEffective(input = {}) {
  const content = typeof input.content === "string" && input.content
    ? input.content : null;
  const acceptPreviousUntil =
    String(input.acceptPreviousUntil ?? "").trim() || null;
  const errors = {};
  if (acceptPreviousUntil && Number.isNaN(Date.parse(acceptPreviousUntil))) {
    errors.acceptPreviousUntil = "tadmin.stampInvalid";
  }
  return { values: { content, acceptPreviousUntil }, errors };
}

function errorLine(locale, error) {
  if (!error?.message) return "";
  const code = error.code ? ` (<code>${escapeHtml(error.code)}</code>)` : "";
  return `<div class="alert alert-error" role="alert"><p>${escapeHtml(t(locale, "page.sectionError"))} ${escapeHtml(error.message)}${code}</p></div>`;
}

const busyAttr = (state, key) =>
  (state?.busy === key ? ' disabled aria-busy="true"' : "");

function fieldError(locale, state, key, field) {
  const errorKey = state?.formErrors?.[key]?.[field];
  return errorKey
    ? `<p class="field-error" role="alert">${escapeHtml(t(locale, errorKey))}</p>` : "";
}

function versionRow(locale, state, record, index, canManage) {
  const version = String(record?.version ?? "");
  const meta = [
    [t(locale, "tadmin.consentKind"), record?.consentKind],
    [t(locale, "terms.contentRef"), record?.contentRef],
    [t(locale, "tadmin.contentHash"), record?.contentHash],
    [t(locale, "tadmin.contentVerified"),
      record?.contentVerified === true ? t(locale, "tadmin.yes")
        : record?.contentVerified === false ? t(locale, "tadmin.no") : null],
    [t(locale, "tadmin.effectiveFrom"), record?.effectiveFrom],
    [t(locale, "tadmin.registeredAt"), record?.registeredAt],
    [t(locale, "tadmin.retiredAt"), record?.retiredAt],
    [t(locale, "tadmin.acceptedUntil"), record?.acceptedUntil],
  ].filter(([, value]) => typeof value === "string" && value);
  const head = `<p class="member-head"><code>${escapeHtml(version || "—")}</code>
    <span class="state-badge">${escapeHtml(record?.status ?? "—")}</span>
    ${record?.placeholder === true
      ? `<span class="state-badge">${escapeHtml(t(locale, "terms.placeholderBadge"))}</span>` : ""}</p>
    ${meta.map(([label, value]) =>
      `<p class="muted">${escapeHtml(label)}: <code>${escapeHtml(value)}</code></p>`).join("")}`;
  if (!canManage || record?.status !== "draft") {
    return `<li class="card member-card">${head}</li>`;
  }
  const key = `effective:${version}`;
  const contentId = `tadmin-effective-content-${index}`;
  const graceId = `tadmin-effective-grace-${index}`;
  return `<li class="card member-card">${head}
    <form class="page-form" data-page-form="terms-admin-effective"
      data-version="${escapeHtml(version)}">
      <div class="field"><label for="${contentId}">${escapeHtml(t(locale, "tadmin.content"))}</label>
      <textarea id="${contentId}" name="content" rows="4" autocomplete="off"
        aria-describedby="${contentId}-hint"></textarea>
      <p class="hint" id="${contentId}-hint">${escapeHtml(t(locale, "tadmin.effectiveContentHint"))}</p></div>
      <div class="field"><label for="${graceId}">${escapeHtml(t(locale, "tadmin.acceptPreviousUntil"))}</label>
      <input id="${graceId}" name="acceptPreviousUntil" maxlength="64" autocomplete="off"
        placeholder="2026-12-31T00:00:00Z">
      ${fieldError(locale, state, key, "acceptPreviousUntil")}</div>
      <button type="submit" class="btn btn-primary"${busyAttr(state, key)}>${escapeHtml(t(locale, "tadmin.makeEffective"))}</button>
    </form>
  </li>`;
}

function registerForm(locale, state) {
  const values = state?.values ?? {};
  const field = (name, labelKey, attrs = "", hintKey = null) => `
    <div class="field"><label for="tadmin-register-${name}">${escapeHtml(t(locale, labelKey))}</label>
    <input id="tadmin-register-${name}" name="${name}"
      value="${escapeHtml(values[name] ?? "")}" autocomplete="off" ${attrs}>
    ${hintKey ? `<p class="hint">${escapeHtml(t(locale, hintKey))}</p>` : ""}
    ${fieldError(locale, state, "register", name)}</div>`;
  return `<form class="page-form" data-page-form="terms-admin-register">
    ${field("version", "terms.currentVersion", 'maxlength="64" required', "tadmin.versionHint")}
    ${field("contentRef", "terms.contentRef", 'maxlength="500" required', "tadmin.contentRefHint")}
    ${field("contentHash", "tadmin.contentHash", 'maxlength="100" required', "tadmin.hashHint")}
    <div class="field"><label for="tadmin-register-content">${escapeHtml(t(locale, "tadmin.content"))}</label>
    <textarea id="tadmin-register-content" name="content" rows="4" autocomplete="off"
      aria-describedby="tadmin-register-content-hint"></textarea>
    <p class="hint" id="tadmin-register-content-hint">${escapeHtml(t(locale, "tadmin.contentHint"))}</p></div>
    ${field("effectiveFrom", "tadmin.effectiveFrom", 'maxlength="64" placeholder="2026-12-31T00:00:00Z"', "tadmin.effectiveFromHint")}
    <button type="submit" class="btn btn-primary"${busyAttr(state, "register")}>${escapeHtml(t(locale, "tadmin.registerSubmit"))}</button>
  </form>`;
}

export function renderTermsAdminPage(locale, auth, state = null) {
  const loc = normalizeLocale(locale);
  const head = `<h1>${escapeHtml(t(loc, "tadmin.title"))}</h1>
  <p class="lead">${escapeHtml(t(loc, "tadmin.lead"))}</p>`;
  const shell = (inner) => `<section class="section">${head}${inner}</section>`;

  if (!auth || auth.status === "unknown" || auth.status === "checking") {
    return shell(`<div class="empty-state" role="status" aria-busy="true"><p>${escapeHtml(t(loc, "page.checking"))}</p></div>`);
  }
  if (auth.status !== "authenticated") {
    return shell(`<div class="notice"><p>${escapeHtml(t(loc, "page.signIn"))}</p>
  <p class="cta-row"><a class="btn btn-primary" href="#/login">${escapeHtml(t(loc, "nav.login"))}</a></p></div>`);
  }
  if (state?.permissionsError) {
    return shell(`${errorLine(loc, state.permissionsError)}
  <p>${escapeHtml(t(loc, "tadmin.gateUnknown"))}</p>
  <p class="cta-row"><button type="button" class="btn" data-action="retry-terms-admin">${escapeHtml(t(loc, "page.retry"))}</button></p>`);
  }
  if (!state || state.status === "checking" || !state.permissions) {
    return shell(`<div class="empty-state" role="status" aria-busy="true"><p>${escapeHtml(t(loc, "page.checking"))}</p></div>`);
  }
  const canView = canViewTermsAdmin(state.permissions);
  const canManage = canManageTermsAdmin(state.permissions);
  if (!canView) {
    return shell(`<div class="alert alert-notice" role="status"><p>${escapeHtml(t(loc, "tadmin.noPermission"))}</p></div>`);
  }
  const notice = state.noticeKey
    ? `<div class="alert alert-notice" role="status"><p>${escapeHtml(t(loc, state.noticeKey))}</p></div>` : "";
  const viewOnly = canManage ? ""
    : `<div class="alert alert-notice" role="status"><p>${escapeHtml(t(loc, "tadmin.viewOnly"))}</p></div>`;

  let list;
  if (state.versionsError) {
    list = `${errorLine(loc, state.versionsError)}
    <p>${escapeHtml(t(loc, "tadmin.listError"))}</p>
    <p class="cta-row"><button type="button" class="btn" data-action="retry-terms-admin">${escapeHtml(t(loc, "page.retry"))}</button></p>`;
  } else if (!state.versions || !Array.isArray(state.versions.versions)) {
    list = `<div class="empty-state" role="status" aria-busy="true"><p>${escapeHtml(t(loc, "page.checking"))}</p></div>`;
  } else {
    const { versions, acceptedVersions, readiness } = state.versions;
    const readinessLine = readiness
      ? `<p class="muted">${escapeHtml(t(loc, "tadmin.readiness"))}:
        <code>${escapeHtml(readiness.state ?? "—")}</code>${readiness.reason
          ? ` · ${escapeHtml(readiness.reason)}` : ""}</p>` : "";
    const acceptedLine = Array.isArray(acceptedVersions)
      ? `<p class="muted">${escapeHtml(t(loc, "tadmin.acceptedVersions"))}:
        ${acceptedVersions.map((v) => `<code>${escapeHtml(v)}</code>`).join(" ") || "—"}</p>` : "";
    list = `${readinessLine}${acceptedLine}
    ${versions.length === 0
      ? `<div class="empty-state" role="status"><p>${escapeHtml(t(loc, "tadmin.none"))}</p></div>`
      : `<ul class="page-list">${versions.map((record, i) =>
          versionRow(loc, state, record, i, canManage)).join("")}</ul>`}`;
  }

  const register = canManage
    ? `<section class="page-section"><h2>${escapeHtml(t(loc, "tadmin.registerTitle"))}</h2>
  <p class="muted">${escapeHtml(t(loc, "tadmin.registerLead"))}</p>
  ${registerForm(loc, state)}
</section>` : "";

  return shell(`${notice}${errorLine(loc, state.actionError)}${viewOnly}
<section class="page-section"><h2>${escapeHtml(t(loc, "tadmin.listTitle"))}</h2>
  ${list}
</section>
${register}`);
}

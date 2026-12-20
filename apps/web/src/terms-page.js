/** Wave 23 Dev4: terms page (#/terms). Pure render like pages.js;
 * main.js fetches the real server answers and passes them in
 * `state`: { status, current, currentError, me, meError, busy,
 * noticeKey, actionError }.
 *
 * Server contract (identity terms registry, Wave 23):
 *  - GET /api/v1/identity/terms (public) ->
 *    { version, placeholder, contentRef, acceptedVersions }.
 *    placeholder: true means no approved legal text exists yet —
 *    stated plainly, and NO legal text is invented on this page.
 *  - GET /api/v1/identity/terms/me (authenticated) ->
 *    { currentVersion, placeholder, contentRef, acceptedVersions,
 *      acceptedVersion, hasAcceptedCurrent }.
 *  - POST /api/v1/identity/terms/accept { termsVersion } appends a
 *    real acceptance record; the accept form is offered only when
 *    the server says the current version is not yet accepted.
 * A failed fetch shows its own error and claims nothing: the app
 * carries no terms-version literal (Wave 24 — registration reads the
 * version from this same endpoint), so without a server answer no
 * version is shown at all. If the server's current version is missing
 * from its own accepted-versions list, that mismatch is warned about
 * instead of hidden, because registration consent would be refused. */
import { normalizeLocale, t } from "./i18n.js";
import { escapeHtml } from "./register.js";

function errorLine(locale, error) {
  if (!error?.message) return "";
  const code = error.code ? ` (<code>${escapeHtml(error.code)}</code>)` : "";
  return `<div class="alert alert-error" role="alert"><p>${escapeHtml(t(locale, "page.sectionError"))} ${escapeHtml(error.message)}${code}</p></div>`;
}

function currentSection(locale, state) {
  const current = state?.current ?? null;
  if (state?.currentError) {
    return `${errorLine(locale, state.currentError)}
    <p>${escapeHtml(t(locale, "terms.currentError"))}</p>`;
  }
  if (!current || typeof current.version !== "string") {
    return `<div class="empty-state" role="status" aria-busy="true"><p>${escapeHtml(t(locale, "page.checking"))}</p></div>`;
  }
  const placeholder = current.placeholder === true
    ? `<span class="state-badge">${escapeHtml(t(locale, "terms.placeholderBadge"))}</span>
    <div class="alert alert-notice" role="status">
      <p>${escapeHtml(t(locale, "terms.placeholderNote"))}</p>
      <p>${escapeHtml(t(locale, "terms.noLegalText"))}</p>
    </div>` : "";
  const contentRef = typeof current.contentRef === "string" && current.contentRef
    ? `<p class="muted">${escapeHtml(t(locale, "terms.contentRef"))}:
      <code>${escapeHtml(current.contentRef)}</code></p>` : "";
  const mismatch = Array.isArray(current.acceptedVersions)
    && !current.acceptedVersions.includes(current.version)
    ? `<div class="alert alert-error" role="alert"><p>${escapeHtml(t(locale, "terms.clientMismatch"))}</p></div>` : "";
  return `<p>${escapeHtml(t(locale, "terms.currentVersion"))}:
      <code>${escapeHtml(current.version)}</code> ${placeholder}</p>
    ${contentRef}${mismatch}`;
}

function yourSection(locale, auth, state) {
  const signedIn = auth?.status === "authenticated";
  if (!signedIn) {
    if (auth?.status === "checking" || auth?.status === "unknown" || !auth) {
      return `<div class="empty-state" role="status" aria-busy="true"><p>${escapeHtml(t(locale, "page.checking"))}</p></div>`;
    }
    return `<p>${escapeHtml(t(locale, "terms.anonNote"))}</p>
    <p class="cta-row"><a class="btn btn-primary" href="#/register">${escapeHtml(t(locale, "nav.register"))}</a>
    <a class="btn" href="#/login">${escapeHtml(t(locale, "nav.login"))}</a></p>`;
  }
  if (state?.meError) {
    return `${errorLine(locale, state.meError)}
    <p>${escapeHtml(t(locale, "terms.authedUnknown"))}</p>
    <p class="muted">${escapeHtml(t(locale, "terms.noAcceptAction"))}</p>`;
  }
  const me = state?.me ?? null;
  if (!me || typeof me.currentVersion !== "string") {
    return `<div class="empty-state" role="status" aria-busy="true"><p>${escapeHtml(t(locale, "page.checking"))}</p></div>`;
  }
  const accepted = typeof me.acceptedVersion === "string" && me.acceptedVersion
    ? `<p>${escapeHtml(t(locale, "terms.acceptedVersion"))}:
      <code>${escapeHtml(me.acceptedVersion)}</code></p>`
    : `<p>${escapeHtml(t(locale, "terms.notAccepted"))}</p>`;
  if (me.hasAcceptedCurrent === true) {
    return `${accepted}
    <p><span class="state-badge">${escapeHtml(t(locale, "terms.acceptedCurrent"))}</span></p>`;
  }
  const differs = me.acceptedVersion
    ? `<p class="muted">${escapeHtml(t(locale, "terms.differsCurrent"))}</p>` : "";
  const busy = state?.busy === "terms-accept" ? ' disabled aria-busy="true"' : "";
  return `${accepted}${differs}
  <form class="page-form" data-page-form="terms-accept">
    <p>${escapeHtml(t(locale, "terms.currentVersion"))}:
      <code>${escapeHtml(me.currentVersion)}</code></p>
    <button type="submit" class="btn btn-primary"${busy}>${escapeHtml(t(locale, "terms.acceptSubmit"))}</button>
  </form>`;
}

export function renderTermsPage(locale, auth, state = null) {
  const loc = normalizeLocale(locale);
  const notice = state?.noticeKey
    ? `<div class="alert alert-notice" role="status"><p>${escapeHtml(t(loc, state.noticeKey))}</p></div>` : "";
  const retry = state?.currentError || state?.meError
    ? `<p class="cta-row"><button type="button" class="btn" data-action="retry-terms">${escapeHtml(t(loc, "page.retry"))}</button></p>` : "";
  return `<section class="section">
  <h1>${escapeHtml(t(loc, "terms.title"))}</h1>
  <p class="lead">${escapeHtml(t(loc, "terms.lead"))}</p>
  ${notice}${errorLine(loc, state?.actionError)}
  <section class="page-section"><h2>${escapeHtml(t(loc, "terms.currentTitle"))}</h2>
    ${currentSection(loc, state)}
  </section>
  <section class="page-section"><h2>${escapeHtml(t(loc, "terms.howTitle"))}</h2>
    <p>${escapeHtml(t(loc, "terms.howBody"))}</p>
  </section>
  <section class="page-section"><h2>${escapeHtml(t(loc, "terms.yourTitle"))}</h2>
    ${yourSection(loc, auth, state)}
  </section>
  ${retry}
</section>`;
}

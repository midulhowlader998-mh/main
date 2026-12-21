/** Session screens + lifecycle (steps 11-15, design §2.2/§2.3/§2.10).
 * Pure and injectable like app.js/api.js so the device list, the
 * once-per-page-life token rotation and the mid-session 401 handling
 * are unit-testable without a DOM. main.js owns the wiring.
 *
 * Honesty rules:
 *  - The device name is a coarse browser/OS label derived locally;
 *    the raw user-agent string is never sent or stored.
 *  - Rotation happens at most once per page life, single-flight, and
 *    never right after login (that token is already new). A 401 from
 *    rotation does not by itself prove sign-out: another tab may have
 *    won the rotation and replaced the shared cookie, so the session
 *    is re-verified once before going anonymous. A transport failure
 *    proves nothing either way and is reported as an error, never as
 *    "signed out".
 *  - The device list renders only what GET /auth/sessions proved.
 *    Session ids live only in data-* bindings, never as visible text;
 *    tokens/hashes are stripped in api.js and never reach this file. */
import { normalizeLocale, t } from "./i18n.js";
import { escapeHtml } from "./register.js";

/** Coarse device label from a user-agent string, e.g.
 * "Chrome · Android", "Firefox · Linux", "Safari · iOS".
 * Unknown browser and OS both fall back to "Web" — a coarse truth,
 * never the raw UA. Order matters: Edge/Opera/Samsung UAs also carry
 * a Chrome token, and Chrome's UA also carries a Safari token. */
export function deviceLabelFromUserAgent(userAgent) {
  const ua = typeof userAgent === "string" ? userAgent : "";
  const browser =
    /EdgA?\/|Edge\//.test(ua) ? "Edge"
    : /OPR\/|Opera/.test(ua) ? "Opera"
    : /SamsungBrowser\//.test(ua) ? "Samsung Internet"
    : /CriOS\//.test(ua) ? "Chrome"
    : /FxiOS\//.test(ua) ? "Firefox"
    : /Firefox\//.test(ua) ? "Firefox"
    : /Chromium\//.test(ua) ? "Chromium"
    : /Chrome\//.test(ua) ? "Chrome"
    : /Safari\//.test(ua) ? "Safari"
    : null;
  const os =
    /Android/.test(ua) ? "Android"
    : /iPhone|iPad|iPod/.test(ua) ? "iOS"
    : /CrOS/.test(ua) ? "ChromeOS"
    : /Windows/.test(ua) ? "Windows"
    : /Macintosh|Mac OS X/.test(ua) ? "macOS"
    : /Linux/.test(ua) ? "Linux"
    : null;
  if (browser && os) return `${browser} · ${os}`;
  if (browser) return browser;
  if (os) return `Web · ${os}`;
  return "Web";
}

const is401 = (err) => err?.status === 401;

/**
 * Session lifecycle coordinator for one page life.
 *  - refreshSession(): POST /auth/session/refresh (rotation).
 *  - verifySession(): resolves when the session is proven alive,
 *    rejects with status 401 when proven dead, rejects otherwise
 *    when the check itself could not be made.
 *  - onAnonymous(): proven signed out — clear page data, login screen.
 *  - onError(err): honest failure; the session is NOT declared dead.
 */
export function createSessionLifecycle({ refreshSession, verifySession, onAnonymous, onError } = {}) {
  let refreshAttempted = false; // at most once per page life
  let refreshInFlight = null;   // single-flight
  let recheckInFlight = null;   // single-flight 401 re-verification

  /** One re-verification shared by concurrent callers. Resolves true
   * when alive, false when proven dead (onAnonymous already called),
   * and reports transport failure via onError without claiming
   * either state. */
  function recheck() {
    if (recheckInFlight) return recheckInFlight;
    recheckInFlight = (async () => {
      try {
        await verifySession();
        return true;
      } catch (err) {
        if (is401(err)) { onAnonymous?.(); return false; }
        onError?.(err);
        return false;
      } finally {
        recheckInFlight = null;
      }
    })();
    return recheckInFlight;
  }

  return {
    /** The token was just issued by a login in this page life, so the
     * once-per-page-life rotation must not run for it. */
    markFreshLogin() { refreshAttempted = true; },
    get refreshAttempted() { return refreshAttempted; },

    /** Rotate once after the first successful session check of this
     * page life. Concurrent callers share the one call; later callers
     * get the settled result without a second request. */
    refreshOnce() {
      if (refreshInFlight) return refreshInFlight;
      if (refreshAttempted) return Promise.resolve(false);
      refreshAttempted = true;
      refreshInFlight = (async () => {
        try {
          await refreshSession();
          return true;
        } catch (err) {
          if (is401(err)) {
            // Another tab may have won the rotation and already
            // replaced the shared cookie: only a failed
            // re-verification proves sign-out.
            return recheck();
          }
          // Network/timeout/server failure: the session is not
          // declared dead; the honest error is surfaced.
          onError?.(err);
          return false;
        } finally {
          refreshInFlight = null;
        }
      })();
      return refreshInFlight;
    },

    /** A protected API call answered 401 mid-session: re-verify once
     * (single-flight across concurrent 401s) and go anonymous only
     * when the session is proven dead. */
    handleUnauthorized() {
      return recheck();
    },

    /** Page became visible / regained focus: verify the session is
     * still alive (same single-flight recheck), but never rotate on
     * focus — rotation stays once per page life (design §2.2/§2.10). */
    verifyNow() {
      return recheck();
    },
  };
}

/** Locale date-time for a server ISO instant; an unparseable value
 * renders as an em dash, never as a guessed or echoed string. */
export function formatSessionMoment(locale, iso) {
  if (typeof iso !== "string" || !iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  try {
    return new Intl.DateTimeFormat(normalizeLocale(locale) === "bn" ? "bn-BD" : "en-GB", {
      dateStyle: "medium", timeStyle: "short",
    }).format(date);
  } catch {
    return "—";
  }
}

/** Device-list page state (owned by main.js):
 * { status: "checking"|"ready"|"error", sessions: [...] | null,
 *   error, actionError, noticeKey, noticeCount, busy,
 *   confirm: null | "revoke-others" | "revoke-all" | `revoke:${id}`,
 *   emptyInconsistent: boolean }
 * `sessions` keeps the last server-proved list across a failed
 * reload — a transport failure never blanks it. */
function confirmBox(locale, state, key, textKey, action, id = null) {
  if (state?.confirm !== key) return "";
  const busy = state?.busy ? ' disabled aria-busy="true"' : "";
  return `<div class="alert alert-notice session-confirm" role="alertdialog" aria-label="${escapeHtml(t(locale, textKey))}">
  <p>${escapeHtml(t(locale, textKey))}</p>
  <p class="session-actions">
    <button type="button" class="btn btn-primary" data-action="${action}"${id ? ` data-id="${escapeHtml(id)}"` : ""} data-confirmed="true"${busy}>${escapeHtml(t(locale, "sessions.confirmYes"))}</button>
    <button type="button" class="btn" data-action="session-cancel-confirm"${busy}>${escapeHtml(t(locale, "sessions.confirmNo"))}</button>
  </p>
</div>`;
}

function sessionCard(locale, state, session) {
  const current = session.current === true;
  const busy = state?.busy ? ' disabled aria-busy="true"' : "";
  const label = typeof session.deviceLabel === "string" && session.deviceLabel
    ? session.deviceLabel : t(locale, "sessions.unknownDevice");
  const rows = [
    ["sessions.createdAt", formatSessionMoment(locale, session.createdAt)],
    ["sessions.lastRotatedAt",
      formatSessionMoment(locale, session.lastRotatedAt ?? session.createdAt)],
    ["sessions.expiresAt", formatSessionMoment(locale, session.expiresAt)],
  ];
  return `<article class="card session-card">
  <h3>${escapeHtml(label)}${current
    ? ` <span class="state-badge session-current">${escapeHtml(t(locale, "sessions.current"))}</span>` : ""}</h3>
  <dl class="profile-list">${rows.map(([key, value]) =>
    `<div><dt>${escapeHtml(t(locale, key))}</dt><dd>${escapeHtml(value)}</dd></div>`).join("")}</dl>
  ${confirmBox(locale, state, `revoke:${session.id}`,
    current ? "sessions.confirmCurrent" : "sessions.confirmRevoke",
    "session-revoke", session.id)}
  ${state?.confirm === `revoke:${session.id}` ? "" : `<p class="session-actions">
    <button type="button" class="btn${current ? "" : " btn-primary"}" data-action="session-revoke" data-id="${escapeHtml(session.id)}"${busy}>${escapeHtml(t(locale, current ? "sessions.revokeCurrent" : "sessions.revoke"))}</button>
  </p>`}
</article>`;
}

/** #/sessions — the signed-in user's own live devices. */
export function renderSessionsPage(locale, state, auth) {
  const loc = normalizeLocale(locale);
  const head = `<h1>${escapeHtml(t(loc, "sessions.title"))}</h1>
  <p class="lead">${escapeHtml(t(loc, "sessions.lead"))}</p>`;
  if (auth?.status !== "authenticated") {
    return `<section class="section">${head}
  <div class="notice"><p>${escapeHtml(t(loc, "sessions.signIn"))}</p>
  <p class="cta-row"><a class="btn btn-primary" href="#/login">${escapeHtml(t(loc, "nav.login"))}</a>
  <a class="btn" href="#/register">${escapeHtml(t(loc, "nav.register"))}</a></p></div>
</section>`;
  }
  const notice = state?.noticeKey
    ? `<div class="alert alert-notice" role="status"><p>${escapeHtml(t(loc, state.noticeKey))}${Number.isSafeInteger(state.noticeCount) ? ` (${state.noticeCount})` : ""}</p></div>` : "";
  const error = state?.error?.message
    ? `<div class="alert alert-error" role="alert"><p>${escapeHtml(t(loc, "sessions.loadError"))} ${escapeHtml(state.error.message)}${state.error.code ? ` (<code>${escapeHtml(state.error.code)}</code>)` : ""}</p>
  <p class="session-actions"><button type="button" class="btn" data-action="session-retry"${state?.busy ? ' disabled aria-busy="true"' : ""}>${escapeHtml(t(loc, "sessions.retry"))}</button></p></div>` : "";
  const actionError = state?.actionError?.message
    ? `<div class="alert alert-error" role="alert"><p>${escapeHtml(state.actionError.message)}${state.actionError.code ? ` (<code>${escapeHtml(state.actionError.code)}</code>)` : ""}</p></div>` : "";
  let body;
  if (!state || (state.status === "checking" && !Array.isArray(state.sessions))) {
    body = `<div class="empty-state" role="status" aria-busy="true">
  <p><span class="spinner" aria-hidden="true"></span>${escapeHtml(t(loc, "sessions.checking"))}</p></div>`;
  } else if (Array.isArray(state.sessions) && state.sessions.length > 0) {
    const busy = state?.busy ? ' disabled aria-busy="true"' : "";
    const others = state.sessions.filter((s) => s.current !== true).length;
    body = `<div class="session-grid" ${state.status === "checking" ? 'aria-busy="true"' : ""}>${state.sessions.map((s) => sessionCard(loc, state, s)).join("")}</div>
  <section class="page-section" aria-label="${escapeHtml(t(loc, "sessions.dangerTitle"))}">
    <h2>${escapeHtml(t(loc, "sessions.dangerTitle"))}</h2>
    <p class="muted">${escapeHtml(t(loc, "sessions.dangerLead"))}</p>
    ${confirmBox(loc, state, "revoke-others", "sessions.confirmOthers", "session-revoke-others")}
    ${confirmBox(loc, state, "revoke-all", "sessions.confirmAll", "session-revoke-all")}
    <p class="session-actions">
      <button type="button" class="btn" data-action="session-revoke-others"${others === 0 ? " disabled" : busy}>${escapeHtml(t(loc, "sessions.revokeOthers"))}</button>
      <button type="button" class="btn" data-action="session-revoke-all"${busy}>${escapeHtml(t(loc, "sessions.revokeAll"))}</button>
    </p>
  </section>`;
  } else if (state.emptyInconsistent) {
    // The server answered with no live session for a signed-in user:
    // an inconsistency, stated as such — no sample device invented.
    body = `<div class="empty-state" role="status">
  <p class="empty-title">${escapeHtml(t(loc, "sessions.emptyTitle"))}</p>
  <p>${escapeHtml(t(loc, "sessions.emptyBody"))}</p>
  <p class="session-actions"><button type="button" class="btn" data-action="session-retry">${escapeHtml(t(loc, "sessions.retry"))}</button></p></div>`;
  } else if (state.status === "error") {
    body = "";
  } else {
    body = `<div class="empty-state" role="status" aria-busy="true">
  <p><span class="spinner" aria-hidden="true"></span>${escapeHtml(t(loc, "sessions.checking"))}</p></div>`;
  }
  return `<section class="section">${head}${notice}${error}${actionError}${body}</section>`;
}

/** Wave 18 Dev4: the remaining module web pages — attendance,
 * admission, books, courses, language, ai, ads, automation,
 * analytics, domains, files, audit, miniapps, sso, billing,
 * payments, earning, rbac, balance (steps 96-100). Pure renderers
 * like pages.js; main.js
 * owns fetching/actions and passes real API answers in pageState.
 *
 * Honesty rules (same as pages.js):
 *  - A section renders only what its own API answer proved; a failed
 *    section shows the server's error + code in that section.
 *  - Empty means the server returned an empty list. No sample data,
 *    no invented counts/balances/statuses anywhere.
 *  - Money is integer minor units + currency from the server.
 *  - One-time secrets (SSO client secret) render only from in-memory
 *    page state after the server issued them; never stored.
 *  - A payment/order/subscription request is never shown as paid:
 *    the server's own status string is what renders.
 *  - Every server string is escaped, ids in data-* attributes too. */
import { normalizeLocale, t } from "./i18n.js";
import { escapeHtml } from "./register.js";

export const REMAINING_PAGE_NAMES = Object.freeze([
  "attendance", "admission", "books", "courses", "language", "ai",
  "ads", "automation", "analytics", "domains", "files", "audit",
  "miniapps", "sso", "billing", "payments", "earning", "rbac",
  "balance",
]);

const ZERO_DECIMAL = new Set(["JPY", "KRW", "VND", "CLP", "ISK"]);
export function formatMinor18(amountMinor, currency) {
  if (!Number.isSafeInteger(amountMinor) || typeof currency !== "string" || !currency) return "—";
  if (ZERO_DECIMAL.has(currency)) return `${amountMinor} ${currency}`;
  const sign = amountMinor < 0 ? "-" : "";
  const abs = Math.abs(amountMinor);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")} ${currency}`;
}

const esc = escapeHtml;
const busyAttr = (state, key) => (state?.busy === key ? ' disabled aria-busy="true"' : "");
const val = (v) => (v === null || v === undefined || v === "" ? "—"
  : typeof v === "boolean" ? String(v) : String(v));
const intOr = (v) => (Number.isSafeInteger(v) ? String(v) : "—");

function sectionError(locale, error) {
  if (!error?.message) return "";
  const code = error.code ? ` (<code>${esc(error.code)}</code>)` : "";
  return `<div class="alert alert-error" role="alert"><p>${esc(t(locale, "page.sectionError"))} ${esc(error.message)}${code}</p></div>`;
}

/** One data section: checking / its own error / empty / real items. */
function section(locale, state, key, titleKey, renderItems) {
  const data = state?.data?.[key];
  const error = state?.errors?.[key];
  let body;
  if (error) body = sectionError(locale, error);
  else if (!state || state.status === "unknown" || state.status === "checking") {
    body = `<div class="empty-state" role="status" aria-busy="true"><p>${esc(t(locale, "page.checking"))}</p></div>`;
  } else if (!data || (Array.isArray(data) && data.length === 0)
      || (Array.isArray(data?.items) && data.items.length === 0)) {
    body = `<div class="empty-state" role="status"><p>${esc(t(locale, "page.none"))}</p></div>`;
  } else body = renderItems(data);
  return `<section class="page-section" aria-label="${esc(t(locale, titleKey))}">
  <h2>${esc(t(locale, titleKey))}</h2>${body}
</section>`;
}

function shell(locale, name, state, inner) {
  const notice = state?.noticeKey
    ? `<div class="alert alert-notice" role="status"><p>${esc(t(locale, state.noticeKey))}</p></div>` : "";
  const actionError = state?.actionError ? sectionError(locale, state.actionError) : "";
  const retry = state?.status === "error" || state?.errors
    ? `<p class="cta-row"><button type="button" class="btn" data-action="retry-page" data-page="${name}">${esc(t(locale, "page.retry"))}</button></p>` : "";
  return `<section class="section">
  <h1>${esc(t(locale, `${name}.title`))}</h1>
  <p class="lead">${esc(t(locale, `${name}.lead`))}</p>
  ${notice}${actionError}${inner}${retry}
</section>`;
}

function signInGate(locale) {
  return `<div class="notice"><p>${esc(t(locale, "page.signIn"))}</p>
  <p class="cta-row"><a class="btn btn-primary" href="#/login">${esc(t(locale, "nav.login"))}</a>
  <a class="btn" href="#/register">${esc(t(locale, "nav.register"))}</a></p></div>`;
}

function tenantNote(locale, auth) {
  if (auth?.status !== "authenticated" || auth?.me?.tenantId) return "";
  return `<div class="alert alert-notice" role="status"><p>${esc(t(locale, "page.tenantNote"))}</p>
  <p><a class="btn btn-primary" href="#/tenants">${esc(t(locale, "page.pickTenant"))}</a></p></div>`;
}

const note = (locale, key) =>
  `<div class="alert alert-notice" role="status"><p>${esc(t(locale, key))}</p></div>`;

/** Key/value rows for a real server object; only listed fields render,
 * so hashes/secrets/internal fields can never leak through a page. */
function kv(locale, obj, fields) {
  if (!obj || typeof obj !== "object") return "";
  const rows = fields
    .map(([key, labelKey, fmt]) => [t(locale, labelKey), fmt ? fmt(obj[key]) : val(obj[key])])
    .filter(([, v]) => v !== "—");
  if (!rows.length) return `<div class="empty-state" role="status"><p>${esc(t(locale, "page.none"))}</p></div>`;
  return `<dl class="profile-list card">${rows.map(([k, v]) =>
    `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>`;
}

function btn(locale, state, action, id, labelKey, primary = false) {
  return `<button type="button" class="btn${primary ? " btn-primary" : ""}" data-action="${action}" data-id="${esc(id ?? "")}"${busyAttr(state, `${action}:${id}`)}>${esc(t(locale, labelKey))}</button>`;
}

/** Generic list renderer: title field + muted meta fields + buttons. */
function list(locale, state, items, { title, meta = [], buttons = null }) {
  return `<div class="grid">${items.map((item) => `<article class="card">
    <h3>${esc(val(typeof title === "function" ? title(item) : item[title]))}</h3>
    ${meta.length ? `<p class="muted">${meta.map(([key, labelKey, fmt]) =>
      `${esc(t(locale, labelKey))}: ${esc(fmt ? fmt(item[key], item) : val(item[key]))}`).join(" · ")}</p>` : ""}
    ${buttons ? `<p class="cta-row">${buttons(item)}</p>` : ""}
  </article>`).join("")}</div>`;
}
const moneyMeta = ["priceMinor", "f.price", (v, item) => formatMinor18(v, item.currency)];

/* ---- Forms -----------------------------------------------------------
 * One spec table drives rendering (below) and client validation
 * (validateRemainingForm); the server re-validates everything.
 * Field: [name, type, required] type: text|textarea|int|money|date|
 * datetime|email|url|csv|json|select:opt1,opt2 */
export const REMAINING_FORMS = Object.freeze({
  "attendance-routine": ["attendance", [["groupId", "text", 1], ["title", "text", 1], ["startsOn", "date"], ["endsOn", "date"]]],
  "attendance-slot": ["attendance", [["routineId", "text", 1], ["weekday", "select:0,1,2,3,4,5,6", 1], ["title", "text"], ["startMinute", "int", 1], ["endMinute", "int", 1]]],
  "attendance-leave": ["attendance", [["personId", "text", 1], ["type", "select:sick,casual,earned,maternity,paternity,study,unpaid,other", 1], ["startsOn", "date", 1], ["endsOn", "date", 1], ["reason", "text"]]],
  "admission-cycle": ["admission", [["title", "text", 1], ["program", "text"], ["session", "text"], ["capacity", "int"], ["opensAt", "datetime"], ["closesAt", "datetime"]]],
  "admission-apply": ["admission", [["cycleId", "text", 1], ["fullName", "text", 1], ["contactEmail", "email", 1], ["contactPhone", "text"], ["statement", "textarea"]]],
  "books-create": ["books", [["title", "text", 1], ["author", "text", 1], ["category", "text"], ["language", "text"], ["priceMinor", "money"], ["currency", "text"]]],
  "courses-create": ["courses", [["slug", "text", 1], ["title", "text", 1], ["description", "textarea"], ["priceMinor", "money"], ["currency", "text"], ["level", "text"], ["language", "text"]]],
  "courses-lesson": ["courses", [["courseId", "text", 1], ["title", "text", 1], ["position", "int", 1], ["type", "select:video,text,quiz,file,live", 1], ["contentRef", "text", 1]]],
  "courses-publish-lesson": ["courses", [["lessonId", "text", 1]]],
  "courses-verify-cert": ["courses", [["code", "text", 1]]],
  "language-enroll": ["language", [["languageCode", "text", 1], ["sourceLanguageCode", "text"], ["dailyGoalXp", "int"], ["dailyNewLimit", "int"]]],
  "language-vocab": ["language", [["languageCode", "text", 1], ["term", "text", 1], ["meaningBn", "text", 1], ["example", "text"], ["cefr", "select:A1,A2,B1,B2,C1,C2"]]],
  "language-load": ["language", [["languageCode", "text", 1]]],
  "ai-tutor": ["ai", [["subject", "text", 1], ["level", "text", 1], ["language", "select:bn,en"], ["mode", "select:socratic,explain,quiz"], ["question", "textarea", 1]]],
  "ads-advertiser": ["ads", [["name", "text", 1], ["contactEmail", "email"]]],
  "ads-campaign": ["ads", [["advertiserId", "text", 1], ["name", "text", 1], ["pricingModel", "select:cpc,cpi", 1], ["bidMinor", "money", 1], ["totalBudgetMinor", "money", 1], ["currency", "text", 1]]],
  "ads-ad": ["ads", [["campaignId", "text", 1], ["headline", "text", 1], ["body", "textarea"], ["destinationUrl", "https", 1]]],
  "ads-load": ["ads", [["advertiserId", "text", 1]]],
  "automation-create": ["automation", [["definition", "json", 1]]],
  "analytics-event": ["analytics", [["name", "text", 1], ["properties", "json"], ["anonymousId", "text"]]],
  "analytics-optout": ["analytics", [["identity", "text", 1]]],
  "domains-check": ["domains", [["slug", "text", 1]]],
  "domains-claim": ["domains", [["slug", "text", 1]]],
  "domains-custom": ["domains", [["domain", "text", 1]]],
  // context is mandatory on POST /api/v1/files/uploads (steps 81-85);
  // the options mirror the server upload-context catalogue exactly.
  "files-upload": ["files", [["context", "select:attachment,document,profile_photo,course_material,media", 1], ["filename", "text", 1], ["contentType", "text", 1], ["sizeBytes", "int", 1], ["sha256", "text", 1], ["visibility", "select:private,tenant"]]],
  "audit-export": ["audit", [["actionPrefix", "text"], ["limit", "int"]]],
  "miniapps-create": ["miniapps", [["slug", "text", 1], ["name", "text", 1], ["description", "textarea", 1], ["version", "text", 1], ["entryUrl", "https", 1], ["category", "select:education,productivity,finance,commerce,health,entertainment,utility,social", 1], ["scopes", "csv"]]],
  "sso-client": ["sso", [["name", "text", 1], ["clientType", "select:confidential,public", 1], ["redirectUris", "csv", 1], ["allowedScopes", "csv"]]],
  "billing-price": ["billing", [["productRef", "text", 1], ["currency", "text", 1], ["amountMinor", "money", 1], ["interval", "select:one_time,month,year", 1]]],
  "billing-cancel-sub": ["billing", [["subscriptionId", "text", 1]]],
  "payments-create": ["payments", [["providerId", "text", 1], ["amountMinor", "money", 1], ["currency", "text", 1], ["reference", "text"]]],
  "earning-listing": ["earning", [["title", "text", 1], ["description", "textarea", 1], ["category", "select:course,ebook,software,template,theme,plugin,audio,video,design_asset,consulting,other_digital", 1], ["priceMinor", "money", 1], ["currency", "text", 1]]],
  "earning-payout": ["earning", [["amountMinor", "money", 1], ["currency", "text", 1], ["destinationRef", "text", 1]]],
  "earning-affiliate": ["earning", [["code", "text"]]],
  "rbac-check": ["rbac", [["permission", "text", 1]]],
  "rbac-custom-role": ["rbac", [["code", "text", 1], ["name", "text", 1], ["permissions", "csv", 1]]],
  "rbac-assign": ["rbac", [["userId", "text", 1], ["roleCode", "text", 1], ["reason", "text"]]],
  // Steps 96-100: balance is read by wallet id only; there is no
  // wallet-list API, so no id means no figures are shown at all.
  "balance-load": ["balance", [["walletId", "text", 1]]],
});

export function validateRemainingForm(kind, raw = {}) {
  const spec = REMAINING_FORMS[kind];
  if (!spec) return { values: {}, errors: { form: "page.none" } };
  const values = {};
  const errors = {};
  for (const [name, type, required] of spec[1]) {
    const text = String(raw[name] ?? "").trim();
    if (!text) {
      if (required) errors[name] = `f.${name}`;
      continue;
    }
    if (type === "int" || type === "money") {
      const n = Number(text);
      if (!Number.isSafeInteger(n) || n < 0 || (type === "money" && n < 0)) errors[name] = `f.${name}`;
      else values[name] = n;
    } else if (type === "csv") {
      values[name] = text.split(",").map((s) => s.trim()).filter(Boolean);
      if (required && values[name].length === 0) errors[name] = `f.${name}`;
    } else if (type === "json") {
      try {
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) errors[name] = `f.${name}`;
        else values[name] = parsed;
      } catch { errors[name] = `f.${name}`; }
    } else if (type === "email") {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(text)) errors[name] = `f.${name}`;
      else values[name] = text;
    } else if (type === "url" || type === "https") {
      try {
        const u = new URL(text);
        if (type === "https" ? u.protocol !== "https:"
          : (u.protocol !== "https:" && u.protocol !== "http:")) errors[name] = `f.${name}`;
        else values[name] = text;
      } catch { errors[name] = `f.${name}`; }
    } else if (type.startsWith("select:")) {
      if (!type.slice(7).split(",").includes(text)) errors[name] = `f.${name}`;
      else values[name] = text;
    } else if (type === "date") {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) errors[name] = `f.${name}`;
      else values[name] = text;
    } else if (type === "datetime") {
      if (Number.isNaN(Date.parse(text))) errors[name] = `f.${name}`;
      else values[name] = new Date(text).toISOString();
    } else {
      if (text.length > 4000) errors[name] = `f.${name}`;
      else values[name] = text;
    }
  }
  if (kind === "earning-listing" && values.description && values.description.length < 20) {
    errors.description = "f.description";
  }
  if (kind === "miniapps-create" && values.description && values.description.length < 10) {
    errors.description = "f.description";
  }
  return { values, errors };
}

function formHtml(locale, state, kind, titleKey, submitKey) {
  const [, fields] = REMAINING_FORMS[kind];
  const inputs = fields.map(([name, type, required]) => {
    const id = `${kind}-${name}`;
    const label = `<label for="${id}">${esc(t(locale, `f.${name}`))}</label>`;
    let control;
    if (type === "textarea" || type === "json") {
      control = `<textarea id="${id}" name="${name}" rows="3" maxlength="8000"${required ? " required" : ""}></textarea>`;
    } else if (type.startsWith("select:")) {
      control = `<select id="${id}" name="${name}"${required ? " required" : ""}>${type.slice(7).split(",")
        .map((o) => `<option value="${esc(o)}">${esc(o)}</option>`).join("")}</select>`;
    } else {
      const inputType = type === "int" || type === "money" ? "number"
        : type === "date" ? "date" : type === "datetime" ? "datetime-local"
        : type === "email" ? "email" : type === "url" || type === "https" ? "url" : "text";
      const extra = inputType === "number" ? ' min="0" step="1" inputmode="numeric"' : ' maxlength="500"';
      control = `<input id="${id}" name="${name}" type="${inputType}"${extra}${required ? " required" : ""} autocomplete="off">`;
    }
    return `<div class="field">${label}${control}</div>`;
  }).join("");
  return `<section class="page-section"><h2>${esc(t(locale, titleKey))}</h2>
  <form class="page-form" data-page-form="${kind}">${inputs}
    <button type="submit" class="btn btn-primary"${busyAttr(state, kind)}>${esc(t(locale, submitKey))}</button>
  </form></section>`;
}

/* ---- Attendance / admission ------------------------------------------ */

function attendancePage(locale, state, auth) {
  if (auth?.status !== "authenticated") return shell(locale, "attendance", state, signInGate(locale));
  const inner = [
    section(locale, state, "routines", "attendance.routines", (items) =>
      list(locale, state, items, {
        title: "title",
        meta: [["groupId", "f.groupId"], ["status", "page.status"], ["startsOn", "f.startsOn"], ["endsOn", "f.endsOn"]],
        buttons: (r) => `${btn(locale, state, "attendance-publish-routine", r.id, "act.publish")}${btn(locale, state, "attendance-archive-routine", r.id, "act.archive")}`,
      })),
    section(locale, state, "sessions", "attendance.sessions", (items) =>
      list(locale, state, items, {
        title: (s) => s.title ?? s.date ?? s.id,
        meta: [["date", "f.date"], ["status", "page.status"], ["groupId", "f.groupId"]],
        buttons: (s) => btn(locale, state, "attendance-check-in", s.id, "act.checkIn", true),
      })),
    section(locale, state, "leave", "attendance.leave", (items) =>
      list(locale, state, items, {
        title: (l) => l.type ?? l.id,
        meta: [["personId", "f.personId"], ["startsOn", "f.startsOn"], ["endsOn", "f.endsOn"], ["status", "page.status"]],
        buttons: (l) => btn(locale, state, "attendance-cancel-leave", l.id, "act.cancel"),
      })),
    formHtml(locale, state, "attendance-routine", "attendance.createRoutine", "act.create"),
    formHtml(locale, state, "attendance-slot", "attendance.addSlot", "act.add"),
    formHtml(locale, state, "attendance-leave", "attendance.requestLeave", "act.request"),
  ].join("\n");
  return shell(locale, "attendance", state, tenantNote(locale, auth) + inner);
}

function admissionPage(locale, state, auth) {
  if (auth?.status !== "authenticated") return shell(locale, "admission", state, signInGate(locale));
  const inner = [
    section(locale, state, "cycles", "admission.cycles", (items) =>
      list(locale, state, items, {
        title: "title",
        meta: [["id", "f.id"], ["program", "f.program"], ["session", "f.session"],
          ["capacity", "f.capacity", intOr], ["status", "page.status"],
          ["opensAt", "f.opensAt"], ["closesAt", "f.closesAt"]],
        buttons: (c) => `${btn(locale, state, "admission-open-cycle", c.id, "act.open")}${btn(locale, state, "admission-close-cycle", c.id, "act.close")}`,
      })),
    formHtml(locale, state, "admission-apply", "admission.apply", "act.apply"),
    formHtml(locale, state, "admission-cycle", "admission.createCycle", "act.create"),
  ].join("\n");
  return shell(locale, "admission", state, tenantNote(locale, auth) + note(locale, "admission.note") + inner);
}

/* ---- Books / courses -------------------------------------------------- */

function booksPage(locale, state, auth) {
  const signedIn = auth?.status === "authenticated";
  const inner = [
    section(locale, state, "catalog", "books.catalog", (items) =>
      list(locale, state, items, {
        title: "title",
        meta: [["author", "f.author"], ["category", "f.category"], ["language", "f.language"],
          moneyMeta, ["status", "page.status"]],
        buttons: signedIn
          ? (b) => btn(locale, state, "books-save", b.id, "act.save", true)
          : () => `<a class="btn" href="#/login">${esc(t(locale, "nav.login"))}</a>`,
      })),
    signedIn ? section(locale, state, "library", "books.library", (items) =>
      list(locale, state, items, {
        title: (b) => b.title ?? b.bookId ?? b.id,
        meta: [["author", "f.author"], ["status", "page.status"]],
        buttons: (b) => btn(locale, state, "books-remove-library", b.bookId ?? b.id, "act.remove"),
      })) : signInGate(locale),
    signedIn ? section(locale, state, "continueReading", "books.continue", (data) =>
      list(locale, state, data.items, {
        title: (b) => b.bookTitle ?? b.title ?? b.bookId,
        meta: [["author", "f.author"], ["percent", "f.percent", intOr]],
      })) : "",
    signedIn ? section(locale, state, "bookmarks", "books.bookmarks", (items) =>
      list(locale, state, items, {
        title: (b) => b.label ?? b.note ?? b.bookId,
        meta: [["bookId", "f.bookId"], ["chapterId", "f.chapterId"]],
        buttons: (b) => btn(locale, state, "books-remove-bookmark", b.id, "act.remove"),
      })) : "",
    signedIn ? section(locale, state, "entitlements", "books.entitlements", (items) =>
      list(locale, state, items, {
        title: (e) => e.bookId ?? e.id,
        meta: [["source", "f.source"], ["expiresAt", "f.expiresAt"], ["status", "page.status"]],
      })) : "",
    signedIn ? formHtml(locale, state, "books-create", "books.create", "act.create") : "",
  ].join("\n");
  return shell(locale, "books", state, note(locale, "books.note") + inner);
}

function coursesPage(locale, state, auth) {
  const signedIn = auth?.status === "authenticated";
  const cert = state?.certResult
    ? `<section class="page-section"><h2>${esc(t(locale, "courses.certResult"))}</h2>${kv(locale, state.certResult, [
      ["valid", "f.valid"], ["status", "page.status"], ["courseTitle", "f.title"],
      ["learnerName", "f.fullName"], ["issuedAt", "f.issuedAt"], ["code", "f.code"]])}</section>` : "";
  const certError = state?.certError ? sectionError(locale, state.certError) : "";
  const inner = [
    section(locale, state, "catalog", "courses.catalog", (items) =>
      list(locale, state, items, {
        title: "title",
        meta: [["slug", "f.slug"], ["level", "f.level"], ["language", "f.language"],
          moneyMeta, ["status", "page.status"]],
        buttons: signedIn
          ? (c) => btn(locale, state, "courses-enrol", c.id, "act.enrol", true)
          : () => `<a class="btn" href="#/login">${esc(t(locale, "nav.login"))}</a>`,
      })),
    signedIn ? section(locale, state, "mine", "courses.mine", (items) =>
      list(locale, state, items, {
        title: "title",
        meta: [["slug", "f.slug"], moneyMeta, ["status", "page.status"]],
        buttons: (c) => `${btn(locale, state, "courses-publish", c.id, "act.publish")}${btn(locale, state, "courses-archive", c.id, "act.archive")}`,
      })) : signInGate(locale),
    signedIn ? section(locale, state, "enrolments", "courses.enrolments", (items) =>
      list(locale, state, items, {
        title: (e) => e.courseTitle ?? e.courseId ?? e.id,
        meta: [["status", "page.status"], ["enrolledAt", "f.enrolledAt"]],
        buttons: (e) => btn(locale, state, "courses-cancel-enrolment", e.id, "act.cancel"),
      })) : "",
    signedIn ? formHtml(locale, state, "courses-create", "courses.create", "act.create") : "",
    signedIn ? formHtml(locale, state, "courses-lesson", "courses.addLesson", "act.add") : "",
    signedIn ? formHtml(locale, state, "courses-publish-lesson", "courses.publishLesson", "act.publish") : "",
    formHtml(locale, state, "courses-verify-cert", "courses.verifyCert", "act.verify"),
    certError, cert,
  ].join("\n");
  return shell(locale, "courses", state, note(locale, "courses.note") + inner);
}

/* ---- Language / AI ---------------------------------------------------- */

function languagePage(locale, state, auth) {
  if (auth?.status !== "authenticated") return shell(locale, "language", state, signInGate(locale));
  const inner = [
    section(locale, state, "enrollments", "language.enrollments", (items) =>
      list(locale, state, items, {
        title: "languageCode",
        meta: [["sourceLanguageCode", "f.sourceLanguageCode"],
          ["dailyGoalXp", "f.dailyGoalXp", intOr], ["status", "page.status"]],
      })),
    section(locale, state, "vocab", "language.vocab", (data) =>
      list(locale, state, data.items, {
        title: "term",
        meta: [["meaningBn", "f.meaningBn"], ["languageCode", "f.languageCode"],
          ["cefr", "f.cefr"], ["status", "page.status"]],
        buttons: (v) => btn(locale, state, "language-add-card", v.id, "act.addCard"),
      })),
    section(locale, state, "frames", "language.frames", (data) =>
      list(locale, state, data.items, {
        title: "pattern",
        meta: [["glossBn", "f.meaningBn"], ["languageCode", "f.languageCode"], ["cefr", "f.cefr"]],
      })),
    formHtml(locale, state, "language-load", "language.loadDue", "act.load"),
    state?.languageCode ? section(locale, state, "due", "language.due", (data) =>
      list(locale, state, data.items, {
        title: (x) => x.prompt?.term ?? x.card?.id,
        meta: [["answer", "f.meaningBn", (_v, x) => val(x.answer?.meaningBn)]],
        buttons: (x) => [0, 1, 2, 3, 4, 5].map((g) =>
          `<button type="button" class="btn grade-btn" data-action="language-review" data-id="${esc(x.card?.id ?? "")}" data-grade="${g}"${busyAttr(state, `language-review:${x.card?.id}`)}>${g}</button>`).join(""),
      })) : "",
    state?.languageCode ? section(locale, state, "progress", "language.progress", (data) =>
      kv(locale, data, [["languageCode", "f.languageCode"],
        ["cefrContentMastery", "f.cefr"], ["totalCards", "f.total", intOr],
        ["dueToday", "f.due", intOr], ["xpToday", "f.xp", intOr]])) : "",
    formHtml(locale, state, "language-enroll", "language.enroll", "act.enrol"),
    formHtml(locale, state, "language-vocab", "language.createVocab", "act.create"),
  ].join("\n");
  return shell(locale, "language", state, tenantNote(locale, auth) + note(locale, "language.note") + inner);
}

function aiPage(locale, state, auth) {
  const signedIn = auth?.status === "authenticated";
  const result = state?.aiResult
    ? `<section class="page-section"><h2>${esc(t(locale, "ai.answer"))}</h2>
       <article class="card"><p>${esc(state.aiResult.text ?? "")}</p>
       <p class="muted">${esc(t(locale, "f.model"))}: ${esc(val(state.aiResult.model))} ·
       ${esc(t(locale, "f.mode"))}: ${esc(val(state.aiResult.mode))}</p></article></section>` : "";
  const inner = [
    section(locale, state, "status", "ai.status", (data) =>
      kv(locale, data, [["configured", "f.configured"], ["providerConfigured", "f.provider"],
        ["modelsConfigured", "f.models"], ["modelCount", "f.modelCount", intOr]])),
    signedIn ? section(locale, state, "usage", "ai.usage", (data) =>
      kv(locale, data, [["budgetMicro", "f.budget", intOr], ["spentMicro", "f.spent", intOr],
        ["remainingMicro", "f.remaining", intOr], ["requests", "f.requests", intOr]])) : signInGate(locale),
    signedIn ? formHtml(locale, state, "ai-tutor", "ai.tutor", "act.ask") : "",
    state?.aiError ? sectionError(locale, state.aiError) : "",
    result,
  ].join("\n");
  return shell(locale, "ai", state, note(locale, "ai.note") + inner);
}

/* ---- Ads / automation / analytics ------------------------------------- */

function adsPage(locale, state, auth) {
  if (auth?.status !== "authenticated") return shell(locale, "ads", state, signInGate(locale));
  const inner = [
    section(locale, state, "advertisers", "ads.advertisers", (items) =>
      list(locale, state, items, {
        title: "name",
        meta: [["id", "f.id"], ["contactEmail", "f.contactEmail"], ["status", "page.status"]],
      })),
    formHtml(locale, state, "ads-load", "ads.loadCampaigns", "act.load"),
    state?.advertiserId ? section(locale, state, "campaigns", "ads.campaigns", (items) =>
      list(locale, state, items, {
        title: "name",
        meta: [["pricingModel", "f.pricingModel"],
          ["bidMinor", "f.bid", (v, c) => formatMinor18(v, c.currency)],
          ["totalBudgetMinor", "f.budget", (v, c) => formatMinor18(v, c.currency)],
          ["status", "page.status"]],
        buttons: (c) => `${btn(locale, state, "ads-submit-campaign", c.id, "act.submit")}${btn(locale, state, "ads-activate-campaign", c.id, "act.activate")}${btn(locale, state, "ads-pause-campaign", c.id, "act.pause")}`,
      })) : "",
    formHtml(locale, state, "ads-advertiser", "ads.createAdvertiser", "act.create"),
    formHtml(locale, state, "ads-campaign", "ads.createCampaign", "act.create"),
    formHtml(locale, state, "ads-ad", "ads.createAd", "act.create"),
  ].join("\n");
  return shell(locale, "ads", state, note(locale, "ads.note") + inner);
}

function automationPage(locale, state, auth) {
  if (auth?.status !== "authenticated") return shell(locale, "automation", state, signInGate(locale));
  const inner = [
    section(locale, state, "catalogue", "automation.catalogue", (data) =>
      `<div class="grid">${[...(data.triggers ?? []), ...(data.actions ?? [])].map((d) =>
        `<article class="card"><h3>${esc(val(d.id ?? d.name))}</h3>
         <p class="muted">${esc(val(d.kind ?? d.type))} · ${esc(val(d.descriptionBn ?? d.description ?? ""))}</p></article>`).join("")}</div>`),
    section(locale, state, "workflows", "automation.workflows", (items) =>
      list(locale, state, items, {
        title: (w) => w.definition?.name ?? w.name ?? w.id,
        meta: [["status", "page.status"], ["version", "f.version", intOr],
          ["trigger", "f.trigger", (_v, w) => val(w.definition?.trigger?.type)]],
        buttons: (w) => `${btn(locale, state, "automation-run", w.id, "act.run", true)}${btn(locale, state, "automation-enable", w.id, "act.enable")}${btn(locale, state, "automation-disable", w.id, "act.disable")}`,
      })),
    section(locale, state, "runs", "automation.runs", (items) =>
      list(locale, state, items, {
        title: (r) => r.id,
        meta: [["workflowId", "f.workflowId"], ["status", "page.status"], ["startedAt", "f.startedAt"]],
        buttons: (r) => btn(locale, state, "automation-cancel-run", r.id, "act.cancel"),
      })),
    section(locale, state, "templates", "automation.templates", (items) =>
      list(locale, state, items, {
        title: (x) => x.nameBn ?? x.name ?? x.slug,
        meta: [["slug", "f.slug"], ["category", "f.category"],
          ["priceMinor", "f.price", (v, x) => formatMinor18(v, x.currency)], ["status", "page.status"]],
        buttons: (x) => btn(locale, state, "automation-install-template", x.id, "act.install"),
      })),
    section(locale, state, "stats", "automation.stats", (data) =>
      kv(locale, data, [["workflows", "f.workflows", intOr], ["runs", "f.runs", intOr],
        ["succeeded", "f.succeeded", intOr], ["failed", "f.failed", intOr]])),
    formHtml(locale, state, "automation-create", "automation.create", "act.create"),
  ].join("\n");
  return shell(locale, "automation", state, tenantNote(locale, auth) + note(locale, "automation.note") + inner);
}

function analyticsPage(locale, state, auth) {
  if (auth?.status !== "authenticated") return shell(locale, "analytics", state, signInGate(locale));
  const inner = [
    section(locale, state, "summary", "analytics.summary", (data) =>
      kv(locale, data, [["totalEvents", "f.events", intOr],
        ["distinctSubjects", "f.uniqueSubjects", intOr],
        ["distinctSessions", "f.sessions", intOr]])),
    section(locale, state, "count", "analytics.count", (data) =>
      kv(locale, data, [["count", "f.total", intOr]])),
    section(locale, state, "timeseries", "analytics.timeseries", (data) =>
      list(locale, state, data.rows ?? [], {
        title: (r) => r.bucket ?? r.date ?? r.start ?? "—",
        meta: [["count", "f.total", intOr], ["events", "f.events", intOr]],
      })),
    formHtml(locale, state, "analytics-event", "analytics.ingest", "act.send"),
    formHtml(locale, state, "analytics-optout", "analytics.optOut", "act.optOut"),
  ].join("\n");
  return shell(locale, "analytics", state, tenantNote(locale, auth) + note(locale, "analytics.note") + inner);
}

/* ---- Domains / files / audit ------------------------------------------ */

function domainsPage(locale, state, auth) {
  if (auth?.status !== "authenticated") return shell(locale, "domains", state, signInGate(locale));
  const check = state?.slugCheck
    ? `<section class="page-section"><h2>${esc(t(locale, "domains.checkResult"))}</h2>${kv(locale, state.slugCheck, [
      ["slug", "f.slug"], ["available", "f.available"], ["reason", "f.reason"], ["status", "page.status"]])}</section>` : "";
  const inner = [
    section(locale, state, "slug", "domains.slug", (data) =>
      kv(locale, data.slug ?? data, [["slug", "f.slug"], ["status", "page.status"], ["claimedAt", "f.claimedAt"]])),
    section(locale, state, "custom", "domains.custom", (items) =>
      list(locale, state, items, {
        title: "domain",
        meta: [["status", "page.status"], ["sslStatus", "f.ssl"], ["verifiedAt", "f.verifiedAt"]],
        buttons: (d) => `${btn(locale, state, "domains-verify", d.domain, "act.verify")}${btn(locale, state, "domains-reissue", d.domain, "act.reissue")}${btn(locale, state, "domains-remove", d.domain, "act.remove")}`,
      })),
    formHtml(locale, state, "domains-check", "domains.check", "act.check"),
    state?.slugCheckError ? sectionError(locale, state.slugCheckError) : "",
    check,
    formHtml(locale, state, "domains-claim", "domains.claim", "act.claim"),
    formHtml(locale, state, "domains-custom", "domains.addCustom", "act.add"),
  ].join("\n");
  return shell(locale, "domains", state, tenantNote(locale, auth) + note(locale, "domains.note") + inner);
}

function filesPage(locale, state, auth) {
  if (auth?.status !== "authenticated") return shell(locale, "files", state, signInGate(locale));
  const inner = [
    section(locale, state, "files", "files.list", (items) =>
      list(locale, state, items, {
        title: "filename",
        meta: [["contentType", "f.contentType"], ["sizeBytes", "f.sizeBytes", intOr],
          ["status", "page.status"], ["scanStatus", "f.scanStatus"], ["visibility", "f.visibility"]],
        buttons: (f) => `${btn(locale, state, "files-abort", f.id, "act.abort")}${btn(locale, state, "files-delete", f.id, "act.delete")}`,
      })),
    section(locale, state, "quota", "files.quota", (data) =>
      kv(locale, data.usage ?? data, [["usedBytes", "f.usedBytes", intOr],
        ["fileCount", "f.fileCount", intOr], ["pendingUploads", "f.pending", intOr],
        ["maxStorageBytes", "f.maxBytes", intOr], ["maxFiles", "f.maxFiles", intOr]])),
    formHtml(locale, state, "files-upload", "files.initiate", "act.request"),
  ].join("\n");
  return shell(locale, "files", state, tenantNote(locale, auth) + note(locale, "files.note") + inner);
}

function auditPage(locale, state, auth) {
  if (auth?.status !== "authenticated") return shell(locale, "audit", state, signInGate(locale));
  const exp = state?.exportResult
    ? `<section class="page-section"><h2>${esc(t(locale, "audit.exportResult"))}</h2>${kv(locale, state.exportResult, [
      ["count", "f.total", intOr], ["totalMatching", "f.totalMatching", intOr],
      ["truncated", "f.truncated"], ["format", "f.format"], ["exportedAt", "f.exportedAt"]])}</section>` : "";
  const inner = [
    section(locale, state, "entries", "audit.entries", (data) =>
      list(locale, state, data.entries ?? [], {
        title: (e) => e.action ?? e.seq,
        meta: [["seq", "f.seq", intOr], ["actorId", "f.actorId"], ["outcome", "f.outcome"],
          ["resourceType", "f.resourceType"], ["createdAt", "f.createdAt"]],
      })),
    section(locale, state, "head", "audit.head", (data) =>
      kv(locale, data, [["seq", "f.seq", intOr], ["count", "f.total", intOr],
        ["hash", "f.hash"], ["headHash", "f.hash"]])),
    section(locale, state, "verify", "audit.verify", (data) =>
      kv(locale, data, [["ok", "f.ok"], ["valid", "f.valid"], ["count", "f.total", intOr],
        ["checked", "f.checked", intOr], ["reason", "f.reason"]])),
    formHtml(locale, state, "audit-export", "audit.export", "act.export"),
    state?.exportError ? sectionError(locale, state.exportError) : "",
    exp,
  ].join("\n");
  return shell(locale, "audit", state, tenantNote(locale, auth) + note(locale, "audit.note") + inner);
}

/* ---- Miniapps / SSO ---------------------------------------------------- */

function miniappsPage(locale, state, auth) {
  const signedIn = auth?.status === "authenticated";
  const installed = new Set((state?.data?.installs?.installs ?? []).map((i) => i.slug ?? i.appSlug));
  const inner = [
    section(locale, state, "store", "miniapps.store", (items) =>
      list(locale, state, items, {
        title: (a) => a.name ?? a.slug,
        meta: [["slug", "f.slug"], ["category", "f.category"], ["version", "f.version"],
          ["description", "f.description"]],
        buttons: signedIn
          ? (a) => (installed.has(a.slug)
            ? btn(locale, state, "miniapps-uninstall", a.slug, "act.uninstall")
            : btn(locale, state, "miniapps-install", a.slug, "act.install", true))
          : () => `<a class="btn" href="#/login">${esc(t(locale, "nav.login"))}</a>`,
      })),
    section(locale, state, "scopes", "miniapps.scopes", (items) =>
      list(locale, state, items, {
        title: "name",
        meta: [["description", "f.description"], ["risk", "f.risk"]],
      })),
    signedIn ? section(locale, state, "installs", "miniapps.installs", (data) =>
      list(locale, state, data.installs ?? [], {
        title: (i) => i.slug ?? i.appSlug ?? i.id,
        meta: [["version", "f.version"], ["status", "page.status"], ["installedAt", "f.installedAt"]],
        buttons: (i) => btn(locale, state, "miniapps-uninstall", i.slug ?? i.appSlug, "act.uninstall"),
      })) : signInGate(locale),
    signedIn ? section(locale, state, "myApps", "miniapps.myApps", (items) =>
      list(locale, state, items, {
        title: (a) => a.name ?? a.slug,
        meta: [["slug", "f.slug"], ["status", "page.status"], ["version", "f.version"]],
      })) : "",
    signedIn ? formHtml(locale, state, "miniapps-create", "miniapps.create", "act.create") : "",
  ].join("\n");
  return shell(locale, "miniapps", state, tenantNote(locale, auth) + note(locale, "miniapps.note") + inner);
}

function ssoPage(locale, state, auth) {
  if (auth?.status !== "authenticated") return shell(locale, "sso", state, signInGate(locale));
  const secret = state?.freshSecret
    ? `<div class="alert alert-notice" role="status"><p>${esc(t(locale, "sso.secretOnce"))}</p>
       <p><code>${esc(state.freshSecret)}</code></p></div>` : "";
  const inner = [
    secret,
    section(locale, state, "clients", "sso.clients", (items) =>
      list(locale, state, items, {
        title: "name",
        meta: [["clientId", "f.clientId"], ["id", "f.id"], ["clientType", "f.clientType"],
          ["status", "page.status"],
          ["redirectUris", "f.redirectUris", (v) => (Array.isArray(v) ? v.join(", ") : val(v))],
          ["allowedScopes", "f.scopes", (v) => (Array.isArray(v) ? v.join(", ") : val(v))]],
        buttons: (c) => {
          const id = c.clientId ?? c.id;
          return `${btn(locale, state, "sso-rotate", id, "act.rotate")}${btn(locale, state, "sso-disable", id, "act.disable")}${btn(locale, state, "sso-enable", id, "act.enable")}`;
        },
      })),
    section(locale, state, "consents", "sso.consents", (items) =>
      list(locale, state, items, {
        title: (c) => c.clientName ?? c.clientId ?? c.id,
        meta: [["scopes", "f.scopes", (v) => (Array.isArray(v) ? v.join(", ") : val(v))],
          ["grantedAt", "f.grantedAt"], ["status", "page.status"]],
        buttons: (c) => btn(locale, state, "sso-revoke-consent", c.clientId ?? c.id, "act.revoke"),
      })),
    formHtml(locale, state, "sso-client", "sso.register", "act.register"),
  ].join("\n");
  return shell(locale, "sso", state, note(locale, "sso.note") + inner);
}

/* ---- Billing / payments / earning -------------------------------------- */

function billingPage(locale, state, auth) {
  if (auth?.status !== "authenticated") return shell(locale, "billing", state, signInGate(locale));
  const inner = [
    section(locale, state, "prices", "billing.prices", (data) =>
      list(locale, state, data.items, {
        title: "productRef",
        meta: [["amountMinor", "f.price", (v, p) => formatMinor18(v, p.currency)],
          ["interval", "f.interval"], ["active", "f.active"]],
        buttons: (p) => `${btn(locale, state, "billing-subscribe", p.id, "act.subscribe", true)}${btn(locale, state, "billing-checkout", p.id, "act.checkout")}`,
      })),
    section(locale, state, "invoices", "billing.invoices", (data) =>
      list(locale, state, data.items, {
        title: (i) => i.number ?? i.id,
        meta: [["status", "page.status"],
          ["totalMinor", "f.total", (v, i) => formatMinor18(v, i.currency)],
          ["amountMinor", "f.price", (v, i) => formatMinor18(v, i.currency)],
          ["dueAt", "f.dueAt"], ["createdAt", "f.createdAt"]],
      })),
    formHtml(locale, state, "billing-price", "billing.createPrice", "act.create"),
    formHtml(locale, state, "billing-cancel-sub", "billing.cancelSub", "act.cancel"),
  ].join("\n");
  return shell(locale, "billing", state, tenantNote(locale, auth) + note(locale, "billing.note") + inner);
}

function paymentsPage(locale, state, auth) {
  if (auth?.status !== "authenticated") return shell(locale, "payments", state, signInGate(locale));
  const inner = [
    section(locale, state, "providers", "payments.providers", (items) =>
      list(locale, state, items, {
        title: (p) => p.name ?? p.id ?? p.providerId,
        meta: [["id", "f.id"], ["status", "page.status"], ["configured", "f.configured"]],
      })),
    section(locale, state, "payments", "payments.list", (items) =>
      list(locale, state, items, {
        title: (p) => p.reference ?? p.id,
        meta: [["providerId", "f.providerId"],
          ["amountMinor", "f.price", (v, p) => formatMinor18(v, p.currency)],
          ["status", "page.status"], ["createdAt", "f.createdAt"]],
        buttons: (p) => btn(locale, state, "payments-refunds", p.id, "act.refunds"),
      })),
    state?.refundPaymentId ? section(locale, state, "refunds", "payments.refunds", (items) =>
      list(locale, state, items, {
        title: (r) => r.id,
        meta: [["amountMinor", "f.price", (v, r) => formatMinor18(v, r.currency)],
          ["status", "page.status"], ["reason", "f.reason"]],
      })) : "",
    formHtml(locale, state, "payments-create", "payments.create", "act.request"),
  ].join("\n");
  return shell(locale, "payments", state, tenantNote(locale, auth) + note(locale, "payments.note") + inner);
}

function earningPage(locale, state, auth) {
  const signedIn = auth?.status === "authenticated";
  const inner = [
    section(locale, state, "listings", "earning.listings", (data) =>
      list(locale, state, data.items, {
        title: "title",
        meta: [["category", "f.category"], moneyMeta, ["status", "page.status"]],
        buttons: signedIn
          ? (l) => btn(locale, state, "earning-order", l.id, "act.buy", true)
          : () => `<a class="btn" href="#/login">${esc(t(locale, "nav.login"))}</a>`,
      })),
    signedIn ? section(locale, state, "balance", "earning.balance", (data) =>
      kv(locale, data, [["currency", "f.currency"],
        ["availableMinor", "f.available", (v) => formatMinor18(v, data.currency)],
        ["heldMinor", "f.held", (v) => formatMinor18(v, data.currency)],
        ["pendingMinor", "f.pending", (v) => formatMinor18(v, data.currency)]])) : signInGate(locale),
    signedIn ? section(locale, state, "myListings", "earning.myListings", (data) =>
      list(locale, state, data.items, {
        title: "title",
        meta: [moneyMeta, ["status", "page.status"]],
        buttons: (l) => `${btn(locale, state, "earning-submit-listing", l.id, "act.submit")}${btn(locale, state, "earning-archive-listing", l.id, "act.archive")}`,
      })) : "",
    signedIn ? section(locale, state, "myOrders", "earning.myOrders", (data) =>
      list(locale, state, data.items, {
        title: (o) => o.listingTitle ?? o.listingId ?? o.id,
        meta: [["status", "page.status"],
          ["totalMinor", "f.total", (v, o) => formatMinor18(v, o.currency)],
          ["amountMinor", "f.price", (v, o) => formatMinor18(v, o.currency)]],
        buttons: (o) => `${btn(locale, state, "earning-cancel-order", o.id, "act.cancel")}${btn(locale, state, "earning-confirm-receipt", o.id, "act.confirmReceipt")}`,
      })) : "",
    signedIn ? section(locale, state, "ledger", "earning.ledger", (data) =>
      list(locale, state, data.items, {
        title: (e) => e.kind ?? e.type ?? e.id,
        meta: [["amountMinor", "f.price", (v, e) => formatMinor18(v, e.currency)],
          ["status", "page.status"], ["createdAt", "f.createdAt"]],
      })) : "",
    signedIn ? section(locale, state, "payouts", "earning.payouts", (data) =>
      list(locale, state, data.items, {
        title: (p) => p.id,
        meta: [["amountMinor", "f.price", (v, p) => formatMinor18(v, p.currency)],
          ["status", "page.status"], ["destinationRef", "f.destinationRef"]],
      })) : "",
    signedIn ? section(locale, state, "affiliate", "earning.affiliate", (data) =>
      kv(locale, data.affiliate ?? data, [["code", "f.code"], ["status", "page.status"],
        ["createdAt", "f.createdAt"]])) : "",
    signedIn ? formHtml(locale, state, "earning-listing", "earning.createListing", "act.create") : "",
    signedIn ? formHtml(locale, state, "earning-payout", "earning.requestPayout", "act.request") : "",
    signedIn ? formHtml(locale, state, "earning-affiliate", "earning.registerAffiliate", "act.register") : "",
  ].join("\n");
  return shell(locale, "earning", state, note(locale, "earning.note") + inner);
}

/* ---- RBAC --------------------------------------------------------------- */

function rbacPage(locale, state, auth) {
  if (auth?.status !== "authenticated") return shell(locale, "rbac", state, signInGate(locale));
  const check = state?.checkResult
    ? `<section class="page-section"><h2>${esc(t(locale, "rbac.checkResult"))}</h2>${kv(locale, state.checkResult, [
      ["permission", "f.permission"], ["allowed", "f.allowed"], ["decision", "f.decision"],
      ["reason", "f.reason"]])}</section>` : "";
  const inner = [
    section(locale, state, "effective", "rbac.effective", (data) =>
      `<div class="grid">${(data.permissions ?? []).map((p) =>
        `<article class="card"><h3>${esc(val(typeof p === "string" ? p : p.code ?? p.permission))}</h3></article>`).join("")}</div>`),
    section(locale, state, "matrix", "rbac.matrix", (data) => {
      const roles = data.roles ?? data.systemRoles ?? [];
      const rows = Array.isArray(roles) ? roles : Object.entries(roles).map(([code, r]) => ({ code, ...(r ?? {}) }));
      return list(locale, state, rows, {
        title: (r) => r.code ?? r.name ?? r.id,
        meta: [["scope", "f.scope"],
          ["permissions", "f.permissions", (v) => (Array.isArray(v) ? String(v.length) : val(v))]],
      });
    }),
    section(locale, state, "assignments", "rbac.assignments", (items) =>
      list(locale, state, items, {
        title: (a) => a.roleCode ?? a.id,
        meta: [["userId", "f.userId"], ["scope", "f.scope"], ["status", "page.status"],
          ["expiresAt", "f.expiresAt"]],
        buttons: (a) => btn(locale, state, "rbac-revoke-assignment", a.id, "act.revoke"),
      })),
    section(locale, state, "customRoles", "rbac.customRoles", (items) =>
      list(locale, state, items, {
        title: (r) => r.name ?? r.code,
        meta: [["code", "f.code"],
          ["permissions", "f.permissions", (v) => (Array.isArray(v) ? v.join(", ") : val(v))]],
        buttons: (r) => btn(locale, state, "rbac-delete-custom-role", r.code, "act.delete"),
      })),
    formHtml(locale, state, "rbac-check", "rbac.check", "act.check"),
    state?.checkError ? sectionError(locale, state.checkError) : "",
    check,
    formHtml(locale, state, "rbac-custom-role", "rbac.createCustomRole", "act.create"),
    formHtml(locale, state, "rbac-assign", "rbac.assign", "act.assign"),
  ].join("\n");
  return shell(locale, "rbac", state, tenantNote(locale, auth) + note(locale, "rbac.note") + inner);
}

/* ---- Balance (steps 96-100) -------------------------------------------
 * GET /api/v1/balance/wallets/:walletId recomputes from the ledger.
 * Total / held / usable are separate money rows; points are a
 * separate non-money row, never merged into any money figure. An
 * empty ledger renders the server's honest zero state; without a
 * wallet id nothing is fetched and no figure is invented. */

function balancePage(locale, state, auth) {
  if (auth?.status !== "authenticated") return shell(locale, "balance", state, signInGate(locale));
  const data = state?.data?.balance ?? null;
  let detail;
  if (state?.errors?.balance) detail = sectionError(locale, state.errors.balance);
  else if (state?.status === "checking" || state?.status === "unknown" || !state) {
    detail = `<div class="empty-state" role="status" aria-busy="true"><p>${esc(t(locale, "page.checking"))}</p></div>`;
  } else if (!data) {
    detail = `<div class="empty-state" role="status"><p>${esc(t(locale, "balance.noWalletId"))}</p></div>`;
  } else {
    const money = (v) => formatMinor18(v, data.currency);
    const statusLabel = data.presentation?.statusLabel?.[locale] ?? data.status;
    const rows = kv(locale, data, [
      ["walletId", "f.walletId"],
      ["status", "page.status", () => val(statusLabel)],
      ["currency", "f.currency"],
      ["totalMinor", "balance.total", money],
      ["heldMinor", "balance.held", money],
      ["usableMinor", "balance.usable",
        (v) => money(Number.isSafeInteger(v) ? v : data.availableMinor)],
      ["points", "balance.points", intOr],
      ["entryCount", "balance.entryCount", intOr],
    ]);
    const empty = data.isEmpty === true
      ? `<div class="alert alert-notice" role="status"><p>${esc(
        data.presentation?.emptyLabel?.[locale] ?? t(locale, "balance.empty"))}</p></div>` : "";
    detail = `<section class="page-section" aria-label="${esc(t(locale, "balance.title"))}">
  <h2>${esc(t(locale, "balance.title"))}</h2>${empty}${rows}</section>`;
  }
  const inner = [
    formHtml(locale, state, "balance-load", "balance.load", "act.load"),
    detail,
  ].join("\n");
  return shell(locale, "balance", state, tenantNote(locale, auth) + note(locale, "balance.note") + inner);
}

const RENDERERS = {
  attendance: attendancePage, admission: admissionPage, books: booksPage,
  courses: coursesPage, language: languagePage, ai: aiPage, ads: adsPage,
  automation: automationPage, analytics: analyticsPage, domains: domainsPage,
  files: filesPage, audit: auditPage, miniapps: miniappsPage, sso: ssoPage,
  billing: billingPage, payments: paymentsPage, earning: earningPage,
  rbac: rbacPage, balance: balancePage,
};

export function renderRemainingPage(name, locale, state, auth) {
  const fn = RENDERERS[name];
  return fn ? fn(normalizeLocale(locale), state, auth) : "";
}

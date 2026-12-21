/** Wave 15 Dev3: learning / wallet / shop / community web pages.
 * Pure render functions (string in, string out) like app.js; main.js
 * owns fetching/actions and passes real API answers in `pageState`.
 *
 * Honesty rules:
 *  - A section renders only what its own API answer proved. A failed
 *    section shows the server's error in that section; other sections
 *    that did load still show their real data (no all-or-nothing, no
 *    hiding a failure behind an empty list).
 *  - Empty means the server returned an empty list — stated as such,
 *    never filled with sample courses/products/groups/balances.
 *  - Money is integer minor units from the server, formatted with its
 *    currency code; points are never merged into money. A wallet in
 *    pending_provider is labelled not active, with no top-up form.
 *  - Every server string is escaped; ids in data-* attributes too. */
import { normalizeLocale, t } from "./i18n.js";
import { escapeHtml } from "./register.js";
import { REMAINING_PAGE_NAMES, renderRemainingPage } from "./remaining-pages.js";
import { renderPayoutDestinations, renderSecurityPage } from "./security-pages.js";
import { renderTenantMembers } from "./tenant-members.js";

export const PAGE_NAMES = Object.freeze([
  "learning", "wallet", "security", "shop", "community",
  "tenants", "institution", "exam", "fees",
  "creator", "freelance", "jobs", "booking", "portfolio", "chat",
  "site-builder", "developer", "search", "reputation", "support", "notifications",
  ...REMAINING_PAGE_NAMES,
]);
/** Module slugs whose web page now exists (module page links here
 * instead of claiming the UI is not built). */
export const BUILT_MODULE_PAGES = Object.freeze({
  learning: "#/learning", wallet: "#/wallet", shop: "#/shop", community: "#/community",
  // Wave 22: identity's built page is the security settings page
  // (MFA/step-up/backup codes); auth/profile screens also exist.
  identity: "#/settings/security",
  tenant: "#/tenants", institution: "#/institution", exam: "#/exam", fees: "#/fees",
  creator: "#/creator", freelance: "#/freelance", jobs: "#/jobs",
  booking: "#/booking", portfolio: "#/portfolio", chat: "#/chat",
  "site-builder": "#/site-builder", developer: "#/developer", search: "#/search",
  reputation: "#/reputation", support: "#/support", notifications: "#/notifications",
  // Wave 18 Dev4: every remaining module except identity (auth/profile
  // screens already exist) now has a real page.
  attendance: "#/attendance", admission: "#/admission", books: "#/books",
  courses: "#/courses", language: "#/language", ai: "#/ai", ads: "#/ads",
  automation: "#/automation", analytics: "#/analytics", domains: "#/domains",
  files: "#/files", audit: "#/audit", miniapps: "#/miniapps", sso: "#/sso",
  billing: "#/billing", payments: "#/payments", earning: "#/earning",
  rbac: "#/rbac",
  // Steps 96-100: balance verification page (ledger recompute).
  balance: "#/balance",
});

const ZERO_DECIMAL = new Set(["JPY", "KRW", "VND", "CLP", "ISK"]);

/** Integer minor units -> "12.34 BDT" (or "500 JPY"). Non-integer or
 * missing amounts render as an em dash, never a guessed number. */
export function formatMinor(amountMinor, currency) {
  if (!Number.isSafeInteger(amountMinor) || typeof currency !== "string" || !currency) return "—";
  if (ZERO_DECIMAL.has(currency)) return `${amountMinor} ${currency}`;
  const sign = amountMinor < 0 ? "-" : "";
  const abs = Math.abs(amountMinor);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")} ${currency}`;
}

function localized(locale, obj, bnKey, enKey) {
  const primary = locale === "bn" ? obj?.[bnKey] : obj?.[enKey];
  const fallback = locale === "bn" ? obj?.[enKey] : obj?.[bnKey];
  return typeof primary === "string" && primary ? primary
    : typeof fallback === "string" ? fallback : "";
}

function sectionError(locale, error) {
  if (!error?.message) return "";
  const code = error.code ? ` (<code>${escapeHtml(error.code)}</code>)` : "";
  return `<div class="alert alert-error" role="alert"><p>${escapeHtml(t(locale, "page.sectionError"))} ${escapeHtml(error.message)}${code}</p></div>`;
}

/** One data section: checking / its own error / empty / real items. */
function section(locale, state, key, titleKey, emptyKey, renderItems) {
  const data = state?.data?.[key];
  const error = state?.errors?.[key];
  let body;
  if (error) body = sectionError(locale, error);
  else if (!state || state.status === "unknown" || state.status === "checking") {
    body = `<div class="empty-state" role="status" aria-busy="true"><p>${escapeHtml(t(locale, "page.checking"))}</p></div>`;
  } else if (!data || (Array.isArray(data) && data.length === 0)
      || (Array.isArray(data?.items) && data.items.length === 0)) {
    body = `<div class="empty-state" role="status"><p>${escapeHtml(t(locale, emptyKey))}</p></div>`;
  } else body = renderItems(data);
  return `<section class="page-section" aria-label="${escapeHtml(t(locale, titleKey))}">
  <h2>${escapeHtml(t(locale, titleKey))}</h2>${body}
</section>`;
}

function pageShell(locale, name, state, auth, inner) {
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

/** Learning/wallet data is tenant-scoped server-side; without a
 * tenant context the API answers PERMISSION_DENIED. Say so plainly
 * instead of leaving a bare permission error as the whole story. */
function tenantNote(locale, auth) {
  if (auth?.status !== "authenticated" || auth?.me?.tenantId) return "";
  return `<div class="alert alert-notice" role="status"><p>${escapeHtml(t(locale, "page.tenantNote"))}</p>
  <p><a class="btn btn-primary" href="#/tenants">${escapeHtml(t(locale, "page.pickTenant"))}</a></p></div>`;
}

function signInGate(locale) {
  return `<div class="notice"><p>${escapeHtml(t(locale, "page.signIn"))}</p>
  <p class="cta-row"><a class="btn btn-primary" href="#/login">${escapeHtml(t(locale, "nav.login"))}</a>
  <a class="btn" href="#/register">${escapeHtml(t(locale, "nav.register"))}</a></p></div>`;
}

const busyAttr = (state, key) => (state?.busy === key ? ' disabled aria-busy="true"' : "");

/* ---- Learning -------------------------------------------------------- */

function learningPage(locale, state, auth) {
  if (auth?.status !== "authenticated") return pageShell(locale, "learning", state, auth, signInGate(locale));
  const courses = state?.data?.courses?.items ?? [];
  const enrolledIds = new Set((state?.data?.enrollments?.items ?? []).map((e) => e.courseId));
  const courseTitle = (id) => {
    const c = courses.find((x) => x.id === id);
    return c ? localized(locale, c, "titleBn", "titleEn") : id;
  };
  const inner = [
    section(locale, state, "courses", "learning.courses", "learning.noCourses", (data) =>
      `<div class="grid">${data.items.map((c) => `<article class="card">
        <h3>${escapeHtml(localized(locale, c, "titleBn", "titleEn"))}</h3>
        <p>${escapeHtml(localized(locale, c, "descriptionBn", "descriptionEn"))}</p>
        <p class="muted">${escapeHtml(t(locale, "learning.level"))}: ${escapeHtml(c.level ?? "—")} ·
        ${escapeHtml(t(locale, "learning.price"))}: ${c.priceMinor === 0
          ? escapeHtml(t(locale, "page.free")) : escapeHtml(formatMinor(c.priceMinor, c.currency))} ·
        ${escapeHtml(t(locale, "page.status"))}: ${escapeHtml(c.status ?? "—")}</p>
        ${enrolledIds.has(c.id) ? "" : `<button type="button" class="btn btn-primary" data-action="enroll" data-id="${escapeHtml(c.id)}"${busyAttr(state, `enroll:${c.id}`)}>${escapeHtml(t(locale, "learning.enroll"))}</button>`}
      </article>`).join("")}</div>`),
    section(locale, state, "enrollments", "learning.myEnrollments", "learning.noEnrollments", (data) =>
      `<ul class="page-list">${data.items.map((e) => `<li class="card">
        <strong>${escapeHtml(courseTitle(e.courseId))}</strong>
        <span class="muted"> · ${escapeHtml(t(locale, "page.status"))}: ${escapeHtml(e.status ?? "—")} ·
        ${escapeHtml(t(locale, "learning.xp"))}: ${Number.isSafeInteger(e.xp) ? e.xp : "—"} ·
        ${escapeHtml(t(locale, "learning.streak"))}: ${Number.isSafeInteger(e.streakDays) ? e.streakDays : "—"} ·
        ${escapeHtml(t(locale, "learning.completedLessons"))}: ${Array.isArray(e.completedLessonIds) ? e.completedLessonIds.length : "—"}</span>
      </li>`).join("")}</ul>`),
    section(locale, state, "paths", "learning.paths", "learning.noPaths", (data) =>
      `<ul class="page-list">${data.items.map((p) => `<li class="card">
        <strong>${escapeHtml(localized(locale, p, "titleBn", "titleEn"))}</strong>
        <span class="muted"> · ${escapeHtml(t(locale, "learning.courseCount"))}: ${Array.isArray(p.courseIds) ? p.courseIds.length : "—"} ·
        ${escapeHtml(t(locale, "page.status"))}: ${escapeHtml(p.status ?? "—")}</span>
      </li>`).join("")}</ul>`),
    section(locale, state, "srs", "learning.srsDue", "learning.noSrs", (data) =>
      `<div class="grid">${data.items.map((card) => `<article class="card">
        <h3>${escapeHtml(card.front ?? "")}</h3>
        <p class="muted">${escapeHtml(t(locale, "learning.due"))}: ${escapeHtml(card.dueDate ?? "—")}</p>
        <p>${escapeHtml(t(locale, "learning.grade"))}</p>
        <p class="grade-row">${[0, 1, 2, 3, 4, 5].map((g) =>
          `<button type="button" class="btn grade-btn" data-action="grade-srs" data-id="${escapeHtml(card.id)}" data-grade="${g}"${busyAttr(state, `grade:${card.id}`)}>${g}</button>`).join("")}</p>
      </article>`).join("")}</div>`),
  ].join("\n");
  return pageShell(locale, "learning", state, auth, tenantNote(locale, auth) + inner);
}

/* ---- Wallet ---------------------------------------------------------- */

function walletPage(locale, state, auth) {
  if (auth?.status !== "authenticated") return pageShell(locale, "wallet", state, auth, signInGate(locale));
  const wallet = state?.data?.wallet ?? null;
  const balance = state?.data?.balance ?? null;
  const points = state?.data?.points ?? null;
  const limits = state?.data?.limits ?? null;
  const openForm = `<section class="page-section"><h2>${escapeHtml(t(locale, "wallet.openTitle"))}</h2>
  <form class="page-form" data-page-form="wallet-open">
    <div class="field"><label for="wallet-currency">${escapeHtml(t(locale, "wallet.currency"))}</label>
    <input id="wallet-currency" name="currency" value="${escapeHtml(state?.currency ?? "BDT")}" maxlength="3" required autocomplete="off"></div>
    <button type="submit" class="btn btn-primary"${busyAttr(state, "wallet-open")}>${escapeHtml(t(locale, "wallet.open"))}</button>
  </form>
  <form class="page-form" data-page-form="wallet-load">
    <div class="field"><label for="wallet-id">${escapeHtml(t(locale, "wallet.id"))}</label>
    <input id="wallet-id" name="walletId" value="${escapeHtml(state?.walletId ?? "")}" required autocomplete="off"></div>
    <button type="submit" class="btn"${busyAttr(state, "wallet-load")}>${escapeHtml(t(locale, "wallet.loadById"))}</button>
  </form></section>`;
  let detail = "";
  if (state?.errors?.wallet) detail = sectionError(locale, state.errors.wallet);
  else if (!wallet && !balance) {
    detail = state?.status === "checking"
      ? `<div class="empty-state" role="status" aria-busy="true"><p>${escapeHtml(t(locale, "page.checking"))}</p></div>`
      : `<div class="empty-state" role="status"><p>${escapeHtml(t(locale, "wallet.noWallet"))}</p></div>`;
  } else {
    const status = wallet?.status ?? limits?.status ?? "—";
    const currency = wallet?.currency ?? balance?.currency;
    const pending = status === "pending_provider"
      ? `<div class="alert alert-notice" role="status"><p>${escapeHtml(t(locale, "wallet.pendingProvider"))}</p></div>` : "";
    const rows = [
      [t(locale, "wallet.id"), wallet?.id ?? balance?.walletId ?? state?.walletId],
      [t(locale, "page.status"), status],
      [t(locale, "wallet.available"), balance ? formatMinor(balance.availableMinor, currency) : null],
      [t(locale, "wallet.held"), balance ? formatMinor(balance.heldMinor, currency) : null],
      [t(locale, "wallet.points"), points && Number.isSafeInteger(points.points) ? String(points.points)
        : balance && Number.isSafeInteger(balance.points) ? String(balance.points) : null],
      [t(locale, "wallet.kyc"), limits && Number.isSafeInteger(limits.kycTier) ? String(limits.kycTier) : null],
      [t(locale, "wallet.perTx"), limits?.limits && Number.isSafeInteger(limits.limits.perTransactionMinor)
        ? String(limits.limits.perTransactionMinor) : null],
      [t(locale, "wallet.daily"), limits?.limits && Number.isSafeInteger(limits.limits.dailyOutgoingMinor)
        ? String(limits.limits.dailyOutgoingMinor) : null],
    ].filter(([, v]) => v !== null && v !== undefined && v !== "");
    detail = `${pending}
    ${state?.errors?.balance ? sectionError(locale, state.errors.balance) : ""}
    <dl class="profile-list card">${rows.map(([k, v]) =>
      `<div><dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd></div>`).join("")}</dl>
    ${section(locale, state, "statement", "wallet.statement", "wallet.noStatement", (items) =>
      `<ul class="page-list">${items.map((e) => `<li class="card">
        <strong>${escapeHtml(e.direction ?? "—")}</strong>
        <span class="muted"> · ${escapeHtml(formatMinor(
          Number.isSafeInteger(e.amountMinor)
            ? (e.direction === "debit" ? -e.amountMinor : e.amountMinor) : e.amountMinor,
          e.currency ?? currency))} · ${escapeHtml(e.account ?? "")} · ${escapeHtml(e.createdAt ?? "")}</span>
      </li>`).join("")}</ul>`)}
    ${status === "active" ? `<section class="page-section"><h2>${escapeHtml(t(locale, "wallet.topupTitle"))}</h2>
      <p class="muted">${escapeHtml(t(locale, "wallet.topupNote"))}</p>
      <form class="page-form" data-page-form="wallet-topup">
        <div class="field"><label for="topup-amount">${escapeHtml(t(locale, "wallet.amountMinor"))}</label>
        <input id="topup-amount" name="amountMinor" type="number" min="1" step="1" required inputmode="numeric"></div>
        <button type="submit" class="btn btn-primary"${busyAttr(state, "wallet-topup")}>${escapeHtml(t(locale, "wallet.topup"))}</button>
      </form></section>` : ""}`;
  }
  // Wave 22: payout destinations + payout + step-up prompt. Shown
  // regardless of wallet detail state: destinations are account/
  // tenant state, not wallet state, and their own section errors
  // render inside the section.
  return pageShell(locale, "wallet", state, auth,
    tenantNote(locale, auth) + openForm + detail
    + renderPayoutDestinations(locale, state, auth));
}

/* ---- Shop ------------------------------------------------------------ */

function shopPage(locale, state, auth) {
  const signedIn = auth?.status === "authenticated";
  const inner = [
    section(locale, state, "products", "shop.products", "shop.noProducts", (items) =>
      `<div class="grid">${items.map((p) => `<article class="card">
        <h3>${escapeHtml(p.title ?? "")}</h3>
        <p>${escapeHtml(p.description ?? "")}</p>
        <p class="muted">${escapeHtml(t(locale, "shop.kind"))}: ${escapeHtml(p.kind ?? "—")} ·
        ${escapeHtml(t(locale, "shop.price"))}: ${p.priceMinor === 0
          ? escapeHtml(t(locale, "page.free")) : escapeHtml(formatMinor(p.priceMinor, p.currency))}</p>
        ${signedIn
          ? `<button type="button" class="btn btn-primary" data-action="checkout" data-id="${escapeHtml(p.id)}"${busyAttr(state, `checkout:${p.id}`)}>${escapeHtml(t(locale, "shop.buy"))}</button>`
          : `<a class="btn" href="#/login">${escapeHtml(t(locale, "nav.login"))}</a>`}
      </article>`).join("")}</div>`),
    section(locale, state, "shops", "shop.shops", "shop.noShops", (items) =>
      `<ul class="page-list">${items.map((s) => `<li class="card">
        <strong>${escapeHtml(s.name ?? "")}</strong>
        <span class="muted"> · ${escapeHtml(s.description ?? "")} · ${escapeHtml(t(locale, "page.status"))}: ${escapeHtml(s.status ?? "—")}</span>
      </li>`).join("")}</ul>`),
    signedIn ? section(locale, state, "orders", "shop.myOrders", "shop.noOrders", (items) =>
      `<ul class="page-list">${items.map((o) => `<li class="card">
        <strong>${escapeHtml(o.id ?? "")}</strong>
        <span class="muted"> · ${escapeHtml(t(locale, "page.status"))}: ${escapeHtml(o.status ?? "—")} ·
        ${escapeHtml(t(locale, "shop.orderTotal"))}: ${escapeHtml(formatMinor(o.totalMinor, o.currency))}</span>
      </li>`).join("")}</ul>`) : signInGate(locale),
    signedIn ? section(locale, state, "entitlements", "shop.myEntitlements", "shop.noEntitlements", (items) =>
      `<ul class="page-list">${items.map((e) => `<li class="card">
        <strong>${escapeHtml(e.productId ?? e.id ?? "")}</strong>
        <span class="muted"> · ${escapeHtml(t(locale, "page.status"))}: ${escapeHtml(e.status ?? "—")}</span>
      </li>`).join("")}</ul>`) : "",
  ].join("\n");
  return pageShell(locale, "shop", state, auth, inner);
}

/* ---- Community ------------------------------------------------------- */

function groupCard(locale, g, state, signedIn, action) {
  return `<article class="card">
    <h3>${escapeHtml(g.name ?? "")}</h3>
    <p>${escapeHtml(g.description ?? "")}</p>
    <p class="muted">${escapeHtml(g.kind ?? "—")} · ${escapeHtml(g.visibility ?? "—")} ·
    ${Number.isSafeInteger(g.memberCount) ? g.memberCount : "—"} ${escapeHtml(t(locale, "community.members"))}</p>
    ${action === "join" ? (signedIn
      ? `<button type="button" class="btn btn-primary" data-action="join-group" data-id="${escapeHtml(g.id)}"${busyAttr(state, `join:${g.id}`)}>${escapeHtml(t(locale, "community.join"))}</button>`
      : `<a class="btn" href="#/login">${escapeHtml(t(locale, "nav.login"))}</a>`) : ""}
    ${action === "leave"
      ? `<button type="button" class="btn" data-action="leave-group" data-id="${escapeHtml(g.id)}"${busyAttr(state, `leave:${g.id}`)}>${escapeHtml(t(locale, "community.leave"))}</button>` : ""}
  </article>`;
}

function communityPage(locale, state, auth) {
  const signedIn = auth?.status === "authenticated";
  const myIds = new Set((state?.data?.myGroups ?? []).map((x) => x.group?.id));
  const inner = [
    section(locale, state, "groups", "community.groups", "community.noGroups", (data) =>
      `<div class="grid">${data.items.map((g) =>
        groupCard(locale, g, state, signedIn, myIds.has(g.id) ? null : "join")).join("")}</div>`),
    signedIn ? section(locale, state, "myGroups", "community.myGroups", "community.noMyGroups", (items) =>
      `<div class="grid">${items.map((x) => `<div>${groupCard(locale, x.group ?? {}, state, signedIn, "leave")}
        <p class="muted">${escapeHtml(t(locale, "community.role"))}: ${escapeHtml(x.membership?.role ?? "—")}</p></div>`).join("")}</div>`)
      : signInGate(locale),
    // Wave 17: group posts + Q&A. Loaded only for the group the user
    // picked (state.groupId); nothing is fetched or shown for other
    // groups, and removed items render as the server's tombstone.
    `<section class="page-section"><h2>${escapeHtml(t(locale, "community.posts"))} · ${escapeHtml(t(locale, "community.questions"))}</h2>
      <form class="page-form" data-page-form="community-load-group">
        <div class="field"><label for="community-group-id">${escapeHtml(t(locale, "community.groupId"))}</label>
        <input id="community-group-id" name="groupId" value="${escapeHtml(state?.groupId ?? "")}" required autocomplete="off"></div>
        <button type="submit" class="btn"${busyAttr(state, "community-load-group")}>${escapeHtml(t(locale, "community.loadGroup"))}</button>
      </form></section>`,
    state?.groupId ? section(locale, state, "posts", "community.posts", "community.noPosts", (data) =>
      `<ul class="page-list">${data.items.map((p) => `<li class="card">
        <p>${escapeHtml(p.removedAt ? "" : (p.body ?? ""))}</p>
        <span class="muted">${escapeHtml(p.authorId ?? "")} · ${Number.isSafeInteger(p.commentCount) ? p.commentCount : "—"} ${escapeHtml(t(locale, "community.comments"))}${p.pinned ? " · 📌" : ""}</span>
      </li>`).join("")}</ul>`) : "",
    state?.groupId ? section(locale, state, "questions", "community.questions", "community.noQuestions", (data) =>
      `<ul class="page-list">${data.items.map((q) => `<li class="card">
        <strong>${escapeHtml(q.removedAt ? "" : (q.title ?? ""))}</strong>
        <p>${escapeHtml(q.removedAt ? "" : (q.body ?? ""))}</p>
        <span class="muted">${Number.isSafeInteger(q.answerCount) ? q.answerCount : "—"} ${escapeHtml(t(locale, "community.answers"))} · ${escapeHtml((q.tags ?? []).join(", "))}</span>
      </li>`).join("")}</ul>`) : "",
    signedIn && state?.groupId ? `<section class="page-section"><h2>${escapeHtml(t(locale, "community.createPost"))}</h2>
      <form class="page-form" data-page-form="community-post" data-group-id="${escapeHtml(state.groupId)}">
        <div class="field"><label for="post-body">${escapeHtml(t(locale, "community.postBody"))}</label>
        <textarea id="post-body" name="body" rows="3" maxlength="10000" required></textarea></div>
        <button type="submit" class="btn btn-primary"${busyAttr(state, "community-post")}>${escapeHtml(t(locale, "community.createPost"))}</button>
      </form>
      <form class="page-form" data-page-form="community-question" data-group-id="${escapeHtml(state.groupId)}">
        <div class="field"><label for="question-title">${escapeHtml(t(locale, "community.questionTitle"))}</label>
        <input id="question-title" name="title" maxlength="200" required></div>
        <div class="field"><label for="question-body">${escapeHtml(t(locale, "community.questionBody"))}</label>
        <textarea id="question-body" name="body" rows="3" maxlength="10000"></textarea></div>
        <button type="submit" class="btn btn-primary"${busyAttr(state, "community-question")}>${escapeHtml(t(locale, "community.ask"))}</button>
      </form></section>` : "",
    signedIn ? `<section class="page-section"><h2>${escapeHtml(t(locale, "community.createTitle"))}</h2>
      <form class="page-form" data-page-form="community-create">
        <div class="field"><label for="group-name">${escapeHtml(t(locale, "community.groupName"))}</label>
        <input id="group-name" name="name" maxlength="100" required></div>
        <div class="field"><label for="group-desc">${escapeHtml(t(locale, "community.groupDesc"))}</label>
        <input id="group-desc" name="description" maxlength="2000"></div>
        <button type="submit" class="btn btn-primary"${busyAttr(state, "community-create")}>${escapeHtml(t(locale, "community.create"))}</button>
      </form></section>` : "",
  ].join("\n");
  return pageShell(locale, "community", state, auth, inner);
}

export function renderPage(name, locale, state, auth) {
  const loc = normalizeLocale(locale);
  if (name === "learning") return learningPage(loc, state, auth);
  if (name === "wallet") return walletPage(loc, state, auth);
  if (name === "security") return renderSecurityPage(loc, state, auth);
  if (name === "shop") return shopPage(loc, state, auth);
  if (name === "community") return communityPage(loc, state, auth);
  if (name === "tenants") return tenantsPage(loc, state, auth);
  if (name === "institution") return institutionPage(loc, state, auth);
  if (name === "exam") return examPage(loc, state, auth);
  if (name === "fees") return feesPage(loc, state, auth);
  if (name === "creator") return creatorPage(loc, state, auth);
  if (name === "freelance") return freelancePage(loc, state, auth);
  if (name === "jobs") return jobsPage(loc, state, auth);
  if (name === "booking") return bookingPage(loc, state, auth);
  if (name === "portfolio") return portfolioPage(loc, state, auth);
  if (name === "chat") return chatPage(loc, state, auth);
  if (name === "site-builder") return siteBuilderPage(loc, state, auth);
  if (name === "developer") return developerPage(loc, state, auth);
  if (name === "search") return searchPage(loc, state, auth);
  if (name === "reputation") return reputationPage(loc, state, auth);
  if (name === "support") return supportPage(loc, state, auth);
  if (name === "notifications") return notificationsPage(loc, state, auth);
  if (REMAINING_PAGE_NAMES.includes(name)) return renderRemainingPage(name, loc, state, auth);
  return "";
}

/** Client validation for page forms; the server re-validates all. */
export function validateWalletOpen(input = {}) {
  const currency = String(input.currency ?? "").trim().toUpperCase();
  return /^[A-Z]{3}$/.test(currency) ? { values: { currency }, errors: {} }
    : { values: { currency }, errors: { currency: "wallet.currency" } };
}
export function validateTopup(input = {}) {
  const amountMinor = Number(input.amountMinor);
  return Number.isSafeInteger(amountMinor) && amountMinor > 0
    ? { values: { amountMinor }, errors: {} }
    : { values: {}, errors: { amountMinor: "wallet.amountMinor" } };
}
export function validateGroupCreate(input = {}) {
  const name = String(input.name ?? "").trim();
  const description = String(input.description ?? "").trim();
  if (!name || name.length > 100 || description.length > 2000) {
    return { values: { name, description }, errors: { name: "community.groupName" } };
  }
  return { values: { name, description }, errors: {} };
}

/* ---- Wave 16: tenant picker ------------------------------------------ */

export const TENANT_KINDS = Object.freeze([
  "kindergarten", "primary_school", "school", "college", "school_and_college",
  "madrasa", "university", "polytechnic", "coaching", "shop", "creator_space", "custom",
]);
export const INSTITUTION_TYPES = Object.freeze([
  "kindergarten", "primary_school", "school", "college", "school_and_college",
  "madrasa", "university", "polytechnic", "coaching", "custom",
]);

function tenantsPage(locale, state, auth) {
  if (auth?.status !== "authenticated") return pageShell(locale, "tenants", state, auth, signInGate(locale));
  const currentId = auth.me?.tenantId ?? null;
  const noContext = currentId ? ""
    : `<div class="alert alert-notice" role="status"><p>${escapeHtml(t(locale, "tenants.noContext"))}</p></div>`;
  const list = section(locale, state, "tenants", "tenants.mine", "tenants.none", (items) =>
    `<div class="grid">${items.map((tn) => `<article class="card">
      <h3>${escapeHtml(tn.settings?.displayName ?? tn.slug ?? "")}</h3>
      <p class="muted">${escapeHtml(t(locale, "tenants.slug"))}: ${escapeHtml(tn.slug ?? "—")} ·
      ${escapeHtml(t(locale, "tenants.kind"))}: ${escapeHtml(tn.kind ?? "—")} ·
      ${escapeHtml(t(locale, "page.status"))}: ${escapeHtml(tn.status ?? "—")} ·
      ${escapeHtml(t(locale, "tenants.role"))}: ${escapeHtml(tn.role ?? "—")} ·
      ${Number.isSafeInteger(tn.memberCount) ? tn.memberCount : "—"} ${escapeHtml(t(locale, "tenants.members"))}</p>
      ${tn.id === currentId
        ? `<p class="state-badge">${escapeHtml(t(locale, "tenants.current"))}</p>`
        : `<button type="button" class="btn btn-primary" data-action="switch-tenant" data-id="${escapeHtml(tn.id)}"${busyAttr(state, `switch:${tn.id}`)}>${escapeHtml(t(locale, "tenants.switch"))}</button>`}
      ${tn.status === "draft"
        ? `<button type="button" class="btn" data-action="submit-review" data-id="${escapeHtml(tn.id)}"${busyAttr(state, `review:${tn.id}`)}>${escapeHtml(t(locale, "tenants.submitReview"))}</button>` : ""}
    </article>`).join("")}</div>`);
  const create = `<section class="page-section"><h2>${escapeHtml(t(locale, "tenants.createTitle"))}</h2>
  <form class="page-form" data-page-form="tenant-create">
    <div class="field"><label for="tenant-name">${escapeHtml(t(locale, "tenants.displayName"))}</label>
    <input id="tenant-name" name="displayName" maxlength="120" required></div>
    <div class="field"><label for="tenant-slug">${escapeHtml(t(locale, "tenants.slug"))}</label>
    <input id="tenant-slug" name="slug" maxlength="40" required autocomplete="off" aria-describedby="tenant-slug-hint">
    <p class="hint" id="tenant-slug-hint">${escapeHtml(t(locale, "tenants.slugHint"))}</p></div>
    <div class="field"><label for="tenant-kind">${escapeHtml(t(locale, "tenants.kind"))}</label>
    <select id="tenant-kind" name="kind">${TENANT_KINDS.map((k) =>
      `<option value="${k}">${escapeHtml(k)}</option>`).join("")}</select></div>
    <button type="submit" class="btn btn-primary"${busyAttr(state, "tenant-create")}>${escapeHtml(t(locale, "tenants.create"))}</button>
  </form></section>`;
  return pageShell(locale, "tenants", state, auth,
    noContext + list + renderTenantMembers(locale, state, auth) + create);
}

/* ---- Wave 16: institution -------------------------------------------- */

const countRow = (locale, counts) => counts ? `<dl class="profile-list card">${[
  ["institution.countClasses", counts.classes], ["institution.countSections", counts.sections],
  ["institution.countSubjects", counts.subjects], ["institution.countTerms", counts.terms],
].map(([k, v]) => `<div><dt>${escapeHtml(t(locale, k))}</dt><dd>${Number.isSafeInteger(v) ? v : "—"}</dd></div>`).join("")}</dl>` : "";

function institutionPage(locale, state, auth) {
  if (auth?.status !== "authenticated") return pageShell(locale, "institution", state, auth, signInGate(locale));
  const summary = state?.data?.summary ?? null;
  const inst = summary?.institution ?? null;
  const summarySection = section(locale, state, "summary", "institution.summary", "institution.noClasses", (data) => {
    const i = data.institution ?? {};
    const name = locale === "bn" ? (i.nameBn || i.name) : i.name;
    return `<article class="card"><h3>${escapeHtml(name ?? "")}</h3>
    <p class="muted">${escapeHtml(t(locale, "institution.type"))}: ${escapeHtml(i.type ?? "—")} ·
    ${escapeHtml(t(locale, "institution.academicYear"))}: ${escapeHtml(i.academicYear ?? "—")} ·
    ${i.eiin ? `${escapeHtml(t(locale, "institution.eiin"))}: ${escapeHtml(i.eiin)} · ` : ""}
    ${escapeHtml(t(locale, "page.status"))}: ${escapeHtml(i.status ?? "—")}</p>
    ${countRow(locale, data.counts)}</article>`;
  });
  const classes = section(locale, state, "classes", "institution.classes", "institution.noClasses", (items) =>
    `<ul class="page-list">${items.map((c) => `<li class="card">
      <strong>${escapeHtml(locale === "bn" ? (c.nameBn || c.nameEn || c.code || "") : (c.nameEn || c.code || ""))}</strong>
      <span class="muted"> · ${escapeHtml(c.code ?? "")} · ${escapeHtml(c.stage ?? "")} ·
      ${escapeHtml(t(locale, "institution.sections"))}: ${Array.isArray(c.sections)
        ? c.sections.map((x) => escapeHtml(x.name ?? "")).join(", ") : "—"} ·
      ${escapeHtml(t(locale, "institution.subjectCount"))}: ${Array.isArray(c.subjects) ? c.subjects.length : "—"}</span>
    </li>`).join("")}</ul>`);
  const subjects = section(locale, state, "subjects", "institution.subjects", "institution.noSubjects", (items) =>
    `<ul class="page-list">${items.map((x) => `<li class="card">
      <strong>${escapeHtml(locale === "bn" ? (x.nameBn || x.nameEn || x.code || "") : (x.nameEn || x.code || ""))}</strong>
      <span class="muted"> · ${escapeHtml(x.code ?? "")}</span></li>`).join("")}</ul>`);
  const terms = section(locale, state, "terms", "institution.terms", "institution.noTerms", (items) =>
    `<ul class="page-list">${items.map((x) => `<li class="card">
      <strong>${escapeHtml(locale === "bn" ? (x.nameBn || x.nameEn || x.code || "") : (x.nameEn || x.code || ""))}</strong>
      <span class="muted"> · ${escapeHtml(x.academicYear ?? "—")} · ${escapeHtml(x.startsOn ?? "")} – ${escapeHtml(x.endsOn ?? "")}</span>
    </li>`).join("")}</ul>`);
  const preview = state?.preview
    ? `<section class="page-section"><h2>${escapeHtml(t(locale, "institution.previewResult"))}</h2>
      ${countRow(locale, state.preview.counts)}</section>` : "";
  const onboardForm = inst ? "" : `<section class="page-section"><h2>${escapeHtml(t(locale, "institution.onboardTitle"))}</h2>
  <p class="muted">${escapeHtml(t(locale, "institution.onboardNote"))}</p>
  <form class="page-form" data-page-form="institution-onboard">
    <div class="field"><label for="inst-type">${escapeHtml(t(locale, "institution.type"))}</label>
    <select id="inst-type" name="type">${INSTITUTION_TYPES.map((k) =>
      `<option value="${k}">${escapeHtml(k)}</option>`).join("")}</select></div>
    <div class="field"><label for="inst-name">${escapeHtml(t(locale, "institution.name"))}</label>
    <input id="inst-name" name="name" maxlength="200" required></div>
    <div class="field"><label for="inst-name-bn">${escapeHtml(t(locale, "institution.nameBn"))}</label>
    <input id="inst-name-bn" name="nameBn" maxlength="200"></div>
    <div class="field"><label for="inst-eiin">${escapeHtml(t(locale, "institution.eiinOptional"))}</label>
    <input id="inst-eiin" name="eiin" maxlength="20" autocomplete="off"></div>
    <div class="field"><label for="inst-year">${escapeHtml(t(locale, "institution.academicYear"))}</label>
    <input id="inst-year" name="academicYear" type="number" min="2000" max="2100" required inputmode="numeric"></div>
    <p class="cta-row">
    <button type="submit" class="btn" name="intent" value="preview"${busyAttr(state, "institution-preview")}>${escapeHtml(t(locale, "institution.preview"))}</button>
    <button type="submit" class="btn btn-primary" name="intent" value="onboard"${busyAttr(state, "institution-onboard")}>${escapeHtml(t(locale, "institution.onboard"))}</button></p>
  </form></section>`;
  const addClass = inst ? `<section class="page-section"><h2>${escapeHtml(t(locale, "institution.addClassTitle"))}</h2>
  <form class="page-form" data-page-form="institution-add-class">
    <div class="field"><label for="class-code">${escapeHtml(t(locale, "institution.classCode"))}</label>
    <input id="class-code" name="code" maxlength="64" required autocomplete="off"></div>
    <div class="field"><label for="class-name-en">${escapeHtml(t(locale, "institution.classNameEn"))}</label>
    <input id="class-name-en" name="nameEn" maxlength="120" required></div>
    <div class="field"><label for="class-name-bn">${escapeHtml(t(locale, "institution.classNameBn"))}</label>
    <input id="class-name-bn" name="nameBn" maxlength="120"></div>
    <button type="submit" class="btn btn-primary"${busyAttr(state, "institution-add-class")}>${escapeHtml(t(locale, "institution.addClass"))}</button>
  </form></section>` : "";
  return pageShell(locale, "institution", state, auth,
    tenantNote(locale, auth) + summarySection + onboardForm + preview + classes + subjects + terms + addClass);
}

/* ---- Wave 16: exam ---------------------------------------------------- */

function examResultHtml(locale, r) {
  if (!r) return "";
  const num = (v) => (typeof v === "number" && Number.isFinite(v) ? String(v) : "—");
  const pending = r.status === "pending_marking"
    ? `<div class="alert alert-notice" role="status"><p>${escapeHtml(t(locale, "exam.pendingMarking"))}</p></div>` : "";
  const rows = [
    [t(locale, "page.status"), r.status ?? "—"],
    [t(locale, "exam.mcqScore"), num(r.mcqScore)],
    [t(locale, "exam.cqScore"), num(r.cqScore)],
    [t(locale, "exam.totalScore"), r.total === null || r.total === undefined ? "—" : `${num(r.total)} / ${num(r.totalMarks)}`],
    [t(locale, "exam.percentage"), num(r.percentage)],
    [t(locale, "exam.grade"), r.grade ?? "—"],
    [t(locale, "exam.passed"), r.passed === true ? t(locale, "exam.passed")
      : r.passed === false ? t(locale, "exam.failed") : "—"],
    [t(locale, "exam.pendingParts"), num(r.pendingCqParts)],
    [t(locale, "exam.attemptId"), r.attemptId ?? "—"],
  ];
  return `${pending}<dl class="profile-list card">${rows.map(([k, v]) =>
    `<div><dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd></div>`).join("")}</dl>`;
}

function examPage(locale, state, auth) {
  if (auth?.status !== "authenticated") return pageShell(locale, "exam", state, auth, signInGate(locale));
  const list = section(locale, state, "exams", "exam.list", "exam.none", (items) =>
    `<div class="grid">${items.map((e) => `<article class="card">
      <h3>${escapeHtml(e.title ?? "")}</h3>
      <p class="muted">${e.subject ? `${escapeHtml(t(locale, "exam.subject"))}: ${escapeHtml(e.subject)} · ` : ""}
      ${escapeHtml(t(locale, "page.status"))}: ${escapeHtml(e.status ?? "—")} ·
      ${escapeHtml(t(locale, "exam.totalMarks"))}: ${escapeHtml(e.totalMarks ?? "—")} ·
      ${escapeHtml(t(locale, "exam.passMark"))}: ${escapeHtml(e.passMark ?? "—")} ·
      ${escapeHtml(t(locale, "exam.questions"))}: ${Array.isArray(e.questions) ? e.questions.length : "—"}
      ${e.startsAt ? ` · ${escapeHtml(t(locale, "exam.startsAt"))}: ${escapeHtml(e.startsAt)}` : ""}
      ${e.endsAt ? ` · ${escapeHtml(t(locale, "exam.endsAt"))}: ${escapeHtml(e.endsAt)}` : ""}
      ${e.resultsPublished ? ` · ${escapeHtml(t(locale, "exam.resultsPublished"))}` : ""}</p>
      ${e.status === "published"
        ? `<button type="button" class="btn btn-primary" data-action="start-attempt" data-id="${escapeHtml(e.id)}"${busyAttr(state, `attempt:${e.id}`)}>${escapeHtml(t(locale, "exam.start"))}</button>` : ""}
      ${e.status === "draft"
        ? `<button type="button" class="btn" data-action="publish-exam" data-id="${escapeHtml(e.id)}"${busyAttr(state, `publish:${e.id}`)}>${escapeHtml(t(locale, "exam.publish"))}</button>` : ""}
      ${e.status === "published"
        ? `<button type="button" class="btn" data-action="close-exam" data-id="${escapeHtml(e.id)}"${busyAttr(state, `close:${e.id}`)}>${escapeHtml(t(locale, "exam.close"))}</button>
           <button type="button" class="btn" data-action="publish-results" data-id="${escapeHtml(e.id)}"${busyAttr(state, `results:${e.id}`)}>${escapeHtml(t(locale, "exam.publishResults"))}</button>` : ""}
    </article>`).join("")}</div>`);
  const attempt = state?.attempt ?? null;
  const attemptExam = state?.attemptExam ?? null;
  let answerForm = "";
  if (attempt && attemptExam && attempt.status === "in_progress") {
    const qs = Array.isArray(attemptExam.questions) ? attemptExam.questions : [];
    answerForm = `<section class="page-section"><h2>${escapeHtml(t(locale, "exam.answerTitle"))}: ${escapeHtml(attemptExam.title ?? "")}</h2>
    <p class="muted">${escapeHtml(t(locale, "exam.attemptId"))}: ${escapeHtml(attempt.id ?? "")}</p>
    <form class="page-form" data-page-form="exam-submit" data-attempt-id="${escapeHtml(attempt.id ?? "")}">
    ${qs.map((q) => `<fieldset class="field"><legend>${escapeHtml(q.prompt ?? "")} (${escapeHtml(q.marks ?? "—")} ${escapeHtml(t(locale, "exam.marks"))})</legend>
      ${q.stimulus ? `<p>${escapeHtml(q.stimulus)}</p>` : ""}
      ${q.type === "mcq" ? (Array.isArray(q.options) ? q.options.map((o) =>
        `<label class="check-field"><input type="checkbox" name="mcq:${escapeHtml(q.id)}" value="${escapeHtml(o.id)}"> <span>${escapeHtml(o.text ?? "")}</span></label>`).join("") : "")
      : (Array.isArray(q.parts) ? q.parts.map((part) =>
        `<div class="field"><label for="cq-${escapeHtml(q.id)}-${escapeHtml(part.id)}">${escapeHtml(part.label ?? part.id)} (${escapeHtml(part.maxMarks ?? "—")} ${escapeHtml(t(locale, "exam.marks"))})</label>
        <textarea id="cq-${escapeHtml(q.id)}-${escapeHtml(part.id)}" name="cq:${escapeHtml(q.id)}:${escapeHtml(part.id)}" rows="4" maxlength="50000"></textarea></div>`).join("") : "")}
    </fieldset>`).join("")}
    <button type="submit" class="btn btn-primary"${busyAttr(state, "exam-submit")}>${escapeHtml(t(locale, "exam.submit"))}</button>
    </form></section>`;
  }
  const resultSection = `<section class="page-section"><h2>${escapeHtml(t(locale, "exam.resultTitle"))}</h2>
  <form class="page-form" data-page-form="exam-result">
    <div class="field"><label for="exam-attempt-id">${escapeHtml(t(locale, "exam.attemptId"))}</label>
    <input id="exam-attempt-id" name="attemptId" value="${escapeHtml(state?.resultAttemptId ?? attempt?.id ?? "")}" required autocomplete="off"></div>
    <button type="submit" class="btn"${busyAttr(state, "exam-result")}>${escapeHtml(t(locale, "exam.checkResult"))}</button>
  </form>
  ${state?.resultError ? sectionError(locale, state.resultError) : ""}
  ${examResultHtml(locale, state?.result ?? null)}</section>`;
  return pageShell(locale, "exam", state, auth, tenantNote(locale, auth) + list + answerForm + resultSection);
}

/** Build the submit answers array from flat form entries:
 * "mcq:<qid>" repeated option ids, "cq:<qid>:<partId>" text. */
export function buildExamAnswers(entries, questions) {
  const byQuestion = new Map();
  for (const [name, value] of entries) {
    const parts = String(name).split(":");
    if (parts[0] === "mcq" && parts.length === 2) {
      const a = byQuestion.get(parts[1]) ?? { questionId: parts[1], selectedOptionIds: [] };
      a.selectedOptionIds.push(String(value));
      byQuestion.set(parts[1], a);
    } else if (parts[0] === "cq" && parts.length === 3) {
      const a = byQuestion.get(parts[1]) ?? { questionId: parts[1], partResponses: {} };
      a.partResponses[parts[2]] = String(value ?? "");
      byQuestion.set(parts[1], a);
    }
  }
  // Every question gets an entry (blank MCQ = empty selection, blank
  // CQ part = empty text) so nothing is silently dropped.
  for (const q of Array.isArray(questions) ? questions : []) {
    if (!byQuestion.has(q.id)) {
      byQuestion.set(q.id, q.type === "mcq"
        ? { questionId: q.id, selectedOptionIds: [] }
        : { questionId: q.id, partResponses: Object.fromEntries(
            (Array.isArray(q.parts) ? q.parts : []).map((part) => [part.id, ""])) });
    }
  }
  return [...byQuestion.values()];
}

/* ---- Wave 16: fees ---------------------------------------------------- */

function feesPage(locale, state, auth) {
  if (auth?.status !== "authenticated") return pageShell(locale, "fees", state, auth, signInGate(locale));
  const plans = state?.data?.plans ?? [];
  const invoices = state?.data?.invoices ?? [];
  const plansSection = section(locale, state, "plans", "fees.plans", "fees.noPlans", (items) =>
    `<div class="grid">${items.map((plan) => `<article class="card">
      <h3>${escapeHtml(plan.name ?? "")}</h3>
      <p class="muted">${escapeHtml(formatMinor(plan.totalMinor, plan.currency))} ·
      ${escapeHtml(plan.active ? t(locale, "fees.active") : t(locale, "fees.inactive"))}</p>
      ${Array.isArray(plan.items) ? `<ul>${plan.items.map((i) =>
        `<li>${escapeHtml(i.label ?? i.code ?? "")}: ${escapeHtml(formatMinor(i.amountMinor, plan.currency))}</li>`).join("")}</ul>` : ""}
    </article>`).join("")}</div>`);
  const invoicesSection = section(locale, state, "invoices", "fees.invoices", "fees.noInvoices", (items) =>
    `<ul class="page-list">${items.map((inv) => `<li class="card">
      <strong>${escapeHtml(inv.invoiceNumber ?? inv.id ?? "")}</strong>
      <span class="muted"> · ${escapeHtml(inv.periodLabel ?? "")} ·
      ${escapeHtml(t(locale, "page.status"))}: ${escapeHtml(inv.effectiveStatus ?? inv.status ?? "—")} ·
      ${escapeHtml(t(locale, "fees.payable"))}: ${escapeHtml(formatMinor(inv.payableMinor ?? inv.totalMinor, inv.currency))} ·
      ${escapeHtml(t(locale, "fees.settled"))}: ${escapeHtml(formatMinor(inv.settledMinor, inv.currency))} ·
      ${escapeHtml(t(locale, "fees.pending"))}: ${escapeHtml(formatMinor(inv.pendingMinor, inv.currency))} ·
      ${escapeHtml(t(locale, "fees.waived"))}: ${escapeHtml(formatMinor(inv.waiverMinor, inv.currency))} ·
      ${escapeHtml(t(locale, "fees.outstanding"))}: ${escapeHtml(formatMinor(inv.outstandingMinor, inv.currency))} ·
      ${escapeHtml(t(locale, "fees.dueDate"))}: ${escapeHtml(inv.dueDate ?? "—")}</span>
      ${inv.status === "draft"
        ? `<button type="button" class="btn" data-action="issue-invoice" data-id="${escapeHtml(inv.id)}"${busyAttr(state, `issue:${inv.id}`)}>${escapeHtml(t(locale, "fees.issue"))}</button>` : ""}
    </li>`).join("")}</ul>`);
  const collectionsSection = section(locale, state, "collections", "fees.collections", "fees.noCollections", (items) =>
    `<ul class="page-list">${items.map((c) => `<li class="card">
      <strong>${escapeHtml(formatMinor(c.amountMinor, c.currency))}</strong>
      <span class="muted"> · ${escapeHtml(c.method ?? "")} · ${escapeHtml(c.reference ?? "")} ·
      ${escapeHtml(t(locale, "page.status"))}: ${escapeHtml(c.status ?? "—")}
      ${c.receiptNumber ? ` · ${escapeHtml(t(locale, "fees.receiptNumber"))}: ${escapeHtml(c.receiptNumber)}` : ""}</span>
      ${c.status === "pending_verification"
        ? `<button type="button" class="btn btn-primary" data-action="verify-collection" data-id="${escapeHtml(c.id)}"${busyAttr(state, `verify:${c.id}`)}>${escapeHtml(t(locale, "fees.verify"))}</button>
           <form class="page-form" data-page-form="fees-reject" data-collection-id="${escapeHtml(c.id)}">
             <div class="field"><label for="reject-${escapeHtml(c.id)}">${escapeHtml(t(locale, "fees.rejectReason"))}</label>
             <input id="reject-${escapeHtml(c.id)}" name="reason" required maxlength="200"></div>
             <button type="submit" class="btn"${busyAttr(state, `reject:${c.id}`)}>${escapeHtml(t(locale, "fees.reject"))}</button>
           </form>` : ""}
      ${c.status === "settled"
        ? `<button type="button" class="btn" data-action="view-receipt" data-id="${escapeHtml(c.id)}"${busyAttr(state, `receipt:${c.id}`)}>${escapeHtml(t(locale, "fees.receipt"))}</button>` : ""}
    </li>`).join("")}</ul>`);
  // Summary currency is null when the server summed every currency;
  // then show integer minor units labelled as such, never invent BDT.
  const summaryMoney = (minor, currency) => currency
    ? formatMinor(minor, currency)
    : (Number.isSafeInteger(minor) ? `${minor} (${t(locale, "fees.amountMinor")})` : "—");
  const summarySection = section(locale, state, "summary", "fees.summary", "fees.noInvoices", (data) =>
    `<dl class="profile-list card">${[
      [t(locale, "fees.invoiceCount"), Number.isSafeInteger(data.invoiceCount) ? String(data.invoiceCount) : "—"],
      [t(locale, "fees.payable"), summaryMoney(data.payableMinor, data.currency)],
      [t(locale, "fees.collected"), summaryMoney(data.collectedMinor, data.currency)],
      [t(locale, "fees.pending"), summaryMoney(data.pendingVerificationMinor, data.currency)],
      [t(locale, "fees.outstanding"), summaryMoney(data.outstandingMinor, data.currency)],
      [t(locale, "fees.waived"), summaryMoney(data.waivedMinor, data.currency)],
    ].map(([k, v]) => `<div><dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd></div>`).join("")}</dl>`);
  const receipt = state?.receipt ? `<section class="page-section"><h2>${escapeHtml(t(locale, "fees.receipt"))}</h2>
    <dl class="profile-list card">${[
      [t(locale, "fees.receiptNumber"), state.receipt.receiptNumber ?? "—"],
      [t(locale, "fees.invoiceNumber"), state.receipt.invoiceNumber ?? "—"],
      [t(locale, "fees.settled"), formatMinor(state.receipt.amountMinor, state.receipt.currency)],
      [t(locale, "fees.method"), state.receipt.method ?? "—"],
      [t(locale, "fees.reference"), state.receipt.reference ?? "—"],
    ].map(([k, v]) => `<div><dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd></div>`).join("")}</dl></section>` : "";
  const forms = `<section class="page-section"><h2>${escapeHtml(t(locale, "fees.createPlan"))}</h2>
  <form class="page-form" data-page-form="fees-plan">
    <div class="field"><label for="plan-name">${escapeHtml(t(locale, "fees.planName"))}</label>
    <input id="plan-name" name="name" maxlength="200" required></div>
    <div class="field"><label for="plan-currency">${escapeHtml(t(locale, "fees.currency"))}</label>
    <input id="plan-currency" name="currency" value="BDT" maxlength="3" required autocomplete="off"></div>
    <div class="field"><label for="plan-item-code">${escapeHtml(t(locale, "fees.itemCode"))}</label>
    <input id="plan-item-code" name="itemCode" maxlength="64" required autocomplete="off"></div>
    <div class="field"><label for="plan-item-label">${escapeHtml(t(locale, "fees.itemLabel"))}</label>
    <input id="plan-item-label" name="itemLabel" maxlength="200" required></div>
    <div class="field"><label for="plan-amount">${escapeHtml(t(locale, "fees.amountMinor"))}</label>
    <input id="plan-amount" name="amountMinor" type="number" min="1" step="1" required inputmode="numeric"></div>
    <button type="submit" class="btn btn-primary"${busyAttr(state, "fees-plan")}>${escapeHtml(t(locale, "fees.createPlan"))}</button>
  </form></section>
  <section class="page-section"><h2>${escapeHtml(t(locale, "fees.createInvoiceTitle"))}</h2>
  <form class="page-form" data-page-form="fees-invoice">
    <div class="field"><label for="inv-payer">${escapeHtml(t(locale, "fees.payerAccountId"))}</label>
    <input id="inv-payer" name="payerAccountId" required autocomplete="off"></div>
    <div class="field"><label for="inv-plan">${escapeHtml(t(locale, "fees.plan"))}</label>
    <select id="inv-plan" name="feePlanId" required>${plans.filter((x) => x.active).map((plan) =>
      `<option value="${escapeHtml(plan.id)}">${escapeHtml(plan.name ?? plan.id)}</option>`).join("")}</select></div>
    <div class="field"><label for="inv-period">${escapeHtml(t(locale, "fees.period"))}</label>
    <input id="inv-period" name="periodLabel" maxlength="64" required autocomplete="off"></div>
    <div class="field"><label for="inv-due">${escapeHtml(t(locale, "fees.dueDate"))}</label>
    <input id="inv-due" name="dueDate" type="date" required></div>
    <button type="submit" class="btn btn-primary"${busyAttr(state, "fees-invoice")}>${escapeHtml(t(locale, "fees.createInvoice"))}</button>
  </form></section>
  <section class="page-section"><h2>${escapeHtml(t(locale, "fees.recordTitle"))}</h2>
  <form class="page-form" data-page-form="fees-collect">
    <div class="field"><label for="col-invoice">${escapeHtml(t(locale, "fees.invoice"))}</label>
    <select id="col-invoice" name="invoiceId" required>${invoices
      .filter((x) => ["issued", "partially_paid", "overdue"].includes(x.effectiveStatus ?? x.status))
      .map((inv) => `<option value="${escapeHtml(inv.id)}">${escapeHtml(inv.invoiceNumber ?? inv.id)} · ${escapeHtml(inv.periodLabel ?? "")}</option>`).join("")}</select></div>
    <div class="field"><label for="col-method">${escapeHtml(t(locale, "fees.method"))}</label>
    <select id="col-method" name="method">
      <option value="cash">cash</option><option value="bank_transfer">bank_transfer</option>
      <option value="mobile_banking_manual">mobile_banking_manual</option></select></div>
    <div class="field"><label for="col-amount">${escapeHtml(t(locale, "fees.amountMinor"))}</label>
    <input id="col-amount" name="amountMinor" type="number" min="1" step="1" required inputmode="numeric"></div>
    <div class="field"><label for="col-reference">${escapeHtml(t(locale, "fees.reference"))}</label>
    <input id="col-reference" name="reference" maxlength="128" required autocomplete="off"></div>
    <button type="submit" class="btn btn-primary"${busyAttr(state, "fees-collect")}>${escapeHtml(t(locale, "fees.record"))}</button>
  </form></section>`;
  return pageShell(locale, "fees", state, auth,
    tenantNote(locale, auth) + plansSection + invoicesSection + collectionsSection
    + summarySection + receipt + forms);
}

/* ---- Wave 16 validators (server re-validates everything) ------------- */

export function validateTenantCreate(input = {}) {
  const slug = String(input.slug ?? "").trim().toLowerCase();
  const displayName = String(input.displayName ?? "").trim();
  const kind = String(input.kind ?? "");
  const errors = {};
  if (!/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/.test(slug)) errors.slug = "tenants.slug";
  if (!displayName || displayName.length > 120) errors.displayName = "tenants.displayName";
  if (!TENANT_KINDS.includes(kind)) errors.kind = "tenants.kind";
  return { values: { slug, displayName, kind }, errors };
}

export function validateOnboard(input = {}) {
  const type = String(input.type ?? "");
  const name = String(input.name ?? "").trim();
  const nameBn = String(input.nameBn ?? "").trim();
  const eiin = String(input.eiin ?? "").trim();
  const academicYear = Number(input.academicYear);
  const errors = {};
  if (!INSTITUTION_TYPES.includes(type)) errors.type = "institution.type";
  if (!name || name.length > 200) errors.name = "institution.name";
  if (!Number.isInteger(academicYear) || academicYear < 2000 || academicYear > 2100) {
    errors.academicYear = "institution.academicYear";
  }
  const values = { type, name, academicYear };
  if (nameBn) values.nameBn = nameBn;
  if (eiin) values.eiin = eiin;
  return { values, errors };
}

export function validateFeePlan(input = {}) {
  const name = String(input.name ?? "").trim();
  const currency = String(input.currency ?? "").trim().toUpperCase();
  const code = String(input.itemCode ?? "").trim();
  const label = String(input.itemLabel ?? "").trim();
  const amountMinor = Number(input.amountMinor);
  const errors = {};
  if (!name) errors.name = "fees.planName";
  if (!/^[A-Z]{3}$/.test(currency)) errors.currency = "fees.currency";
  if (!code || !label) errors.item = "fees.itemLabel";
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) errors.amountMinor = "fees.amountMinor";
  return { values: { name, currency, items: [{ code, label, amountMinor }] }, errors };
}

export function validateFeeInvoice(input = {}) {
  const payerAccountId = String(input.payerAccountId ?? "").trim();
  const feePlanId = String(input.feePlanId ?? "").trim();
  const periodLabel = String(input.periodLabel ?? "").trim();
  const dueDate = String(input.dueDate ?? "").trim();
  const errors = {};
  if (!payerAccountId) errors.payerAccountId = "fees.payerAccountId";
  if (!feePlanId) errors.feePlanId = "fees.plan";
  if (!periodLabel) errors.periodLabel = "fees.period";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) errors.dueDate = "fees.dueDate";
  return { values: { payerAccountId, feePlanId, periodLabel, dueDate }, errors };
}

export function validateFeeCollect(input = {}) {
  const invoiceId = String(input.invoiceId ?? "").trim();
  const method = String(input.method ?? "");
  const amountMinor = Number(input.amountMinor);
  const reference = String(input.reference ?? "").trim();
  const errors = {};
  if (!invoiceId) errors.invoiceId = "fees.invoice";
  if (!["cash", "bank_transfer", "mobile_banking_manual"].includes(method)) errors.method = "fees.method";
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) errors.amountMinor = "fees.amountMinor";
  if (!reference) errors.reference = "fees.reference";
  return { values: { invoiceId, method, amountMinor, reference }, errors };
}

/* ---- Wave 17 Dev2: creator / freelance / jobs / booking /
 * portfolio / chat (+ community posts/Q&A above).
 * Same honesty rules as Wave 15/16: public lists load signed out,
 * personal sections only signed in; a section renders only its own
 * API answer; draft/pending states are labelled as such and never
 * presented as published/confirmed/paid. Money is integer minor
 * units with its currency; no income, escrow or payment claim is
 * made beyond what the server's status field says. */

const csvList = (value, max = 20) => [...new Set(String(value ?? "")
  .split(",").map((x) => x.trim().toLowerCase()).filter(Boolean))].slice(0, max);
const moneyOrFree = (locale, minor, currency) => minor === 0
  ? escapeHtml(t(locale, "page.free")) : escapeHtml(formatMinor(minor, currency));
const statusLine = (locale, obj) =>
  `${escapeHtml(t(locale, "page.status"))}: ${escapeHtml(obj?.status ?? "—")}`;
function field(locale, id, name, labelKey, attrs = "") {
  return `<div class="field"><label for="${id}">${escapeHtml(t(locale, labelKey))}</label>
    <input id="${id}" name="${name}" ${attrs}></div>`;
}

/* ---- Creator --------------------------------------------------------- */

function creatorPage(locale, state, auth) {
  const signedIn = auth?.status === "authenticated";
  const followingIds = new Set((state?.data?.following ?? []).map((c) => c.id));
  const creatorCard = (c, action) => `<article class="card">
    <h3>${escapeHtml(c.displayName ?? "")}</h3>
    <p>${escapeHtml(c.bio ?? "")}</p>
    <p class="muted">@${escapeHtml(c.handle ?? "—")} · ${escapeHtml((c.categories ?? []).join(", "))} ·
    ${Number.isSafeInteger(c.followerCount) ? c.followerCount : "—"} ${escapeHtml(t(locale, "creator.followers"))} ·
    ${statusLine(locale, c)}</p>
    ${action === "follow" ? (signedIn
      ? `<button type="button" class="btn btn-primary" data-action="follow-creator" data-id="${escapeHtml(c.id)}"${busyAttr(state, `follow:${c.id}`)}>${escapeHtml(t(locale, "creator.follow"))}</button>`
      : `<a class="btn" href="#/login">${escapeHtml(t(locale, "nav.login"))}</a>`) : ""}
    ${action === "unfollow"
      ? `<button type="button" class="btn" data-action="unfollow-creator" data-id="${escapeHtml(c.id)}"${busyAttr(state, `unfollow:${c.id}`)}>${escapeHtml(t(locale, "creator.unfollow"))}</button>` : ""}
  </article>`;
  const inner = [
    section(locale, state, "creators", "creator.creators", "creator.noCreators", (data) =>
      `<div class="grid">${data.items.map((c) =>
        creatorCard(c, followingIds.has(c.id) ? null : "follow")).join("")}</div>`),
    section(locale, state, "contents", "creator.contents", "creator.noContents", (data) =>
      `<div class="grid">${data.items.map((c) => `<article class="card">
        <h3>${escapeHtml(c.title ?? "")}</h3>
        <p>${escapeHtml(c.summary ?? "")}</p>
        <p class="muted">${escapeHtml(t(locale, "shop.kind"))}: ${escapeHtml(c.kind ?? "—")} ·
        ${escapeHtml(t(locale, "creator.access"))}: ${escapeHtml(c.access ?? "—")} ·
        ${escapeHtml(t(locale, "shop.price"))}: ${moneyOrFree(locale, c.priceMinor, c.currency)} ·
        ${statusLine(locale, c)}</p>
      </article>`).join("")}</div>`),
    signedIn ? section(locale, state, "following", "creator.following", "creator.noFollowing", (items) =>
      `<div class="grid">${items.map((c) => creatorCard(c, "unfollow")).join("")}</div>`)
      : signInGate(locale),
    signedIn ? `<section class="page-section"><h2>${escapeHtml(t(locale, "creator.createTitle"))}</h2>
      <form class="page-form" data-page-form="creator-create">
        ${field(locale, "creator-handle", "handle", "creator.handle", 'maxlength="30" required autocomplete="off"')}
        ${field(locale, "creator-name", "displayName", "tenants.displayName", 'maxlength="80" required')}
        ${field(locale, "creator-bio", "bio", "creator.bio", 'maxlength="1000"')}
        ${field(locale, "creator-categories", "categories", "creator.categories", 'autocomplete="off"')}
        <button type="submit" class="btn btn-primary"${busyAttr(state, "creator-create")}>${escapeHtml(t(locale, "creator.create"))}</button>
      </form></section>` : "",
  ].join("\n");
  return pageShell(locale, "creator", state, auth, inner);
}

/* ---- Freelance ------------------------------------------------------- */

function freelancePage(locale, state, auth) {
  const signedIn = auth?.status === "authenticated";
  const gigCard = (g, mine) => `<article class="card">
    <h3>${escapeHtml(g.title ?? "")}</h3>
    <p>${escapeHtml(g.description ?? "")}</p>
    <p class="muted">${escapeHtml(g.kind ?? "—")} · ${escapeHtml(g.category ?? "—")} ·
    ${escapeHtml((g.skills ?? []).join(", "))} ·
    ${escapeHtml(formatMinor(g.amountMinor, g.currency))} ·
    ${Number.isSafeInteger(g.deliveryDays) ? g.deliveryDays : "—"} ${escapeHtml(t(locale, "freelance.deliveryDays"))} ·
    ${statusLine(locale, g)}</p>
    ${mine && g.status === "draft"
      ? `<button type="button" class="btn btn-primary" data-action="publish-gig" data-id="${escapeHtml(g.id)}"${busyAttr(state, `publish-gig:${g.id}`)}>${escapeHtml(t(locale, "freelance.publish"))}</button>` : ""}
    ${mine && g.status === "published"
      ? `<button type="button" class="btn" data-action="pause-gig" data-id="${escapeHtml(g.id)}"${busyAttr(state, `pause-gig:${g.id}`)}>${escapeHtml(t(locale, "freelance.pause"))}</button>` : ""}
  </article>`;
  const inner = [
    section(locale, state, "gigs", "freelance.gigs", "freelance.noGigs", (items) =>
      `<div class="grid">${items.map((g) => gigCard(g, false)).join("")}</div>`),
    signedIn ? section(locale, state, "myGigs", "freelance.myGigs", "freelance.noMyGigs", (items) =>
      `<div class="grid">${items.map((g) => gigCard(g, true)).join("")}</div>`) : signInGate(locale),
    signedIn ? section(locale, state, "myProposals", "freelance.myProposals", "freelance.noMyProposals", (items) =>
      `<ul class="page-list">${items.map((p) => `<li class="card">
        <strong>${escapeHtml(p.gigId ?? "")}</strong>
        <span class="muted"> · ${escapeHtml(formatMinor(p.amountMinor, p.currency))} · ${statusLine(locale, p)}</span>
        ${p.status === "submitted"
          ? `<button type="button" class="btn" data-action="withdraw-proposal" data-id="${escapeHtml(p.id)}"${busyAttr(state, `withdraw:${p.id}`)}>${escapeHtml(t(locale, "freelance.withdraw"))}</button>` : ""}
      </li>`).join("")}</ul>`) : "",
    signedIn ? section(locale, state, "myContracts", "freelance.myContracts", "freelance.noMyContracts", (items) =>
      `<ul class="page-list">${items.map((c) => `<li class="card">
        <strong>${escapeHtml(c.id ?? "")}</strong>
        <span class="muted"> · ${escapeHtml(formatMinor(c.amountMinor, c.currency))} · ${statusLine(locale, c)}</span>
      </li>`).join("")}</ul>`) : "",
    signedIn ? `<section class="page-section"><h2>${escapeHtml(t(locale, "freelance.createTitle"))}</h2>
      <form class="page-form" data-page-form="freelance-create">
        ${field(locale, "gig-kind", "kind", "freelance.kind", 'value="service" maxlength="16" required autocomplete="off"')}
        ${field(locale, "gig-title", "title", "freelance.titleField", 'maxlength="120" required')}
        <div class="field"><label for="gig-desc">${escapeHtml(t(locale, "freelance.description"))}</label>
        <textarea id="gig-desc" name="description" rows="3" maxlength="5000" required></textarea></div>
        ${field(locale, "gig-category", "category", "freelance.category", 'required autocomplete="off"')}
        ${field(locale, "gig-skills", "skills", "freelance.skills", 'autocomplete="off"')}
        ${field(locale, "gig-amount", "amountMinor", "wallet.amountMinor", 'type="number" min="1" step="1" required inputmode="numeric"')}
        ${field(locale, "gig-currency", "currency", "wallet.currency", 'value="BDT" maxlength="3" required autocomplete="off"')}
        ${field(locale, "gig-days", "deliveryDays", "freelance.deliveryDays", 'type="number" min="1" step="1" required inputmode="numeric"')}
        <button type="submit" class="btn btn-primary"${busyAttr(state, "freelance-create")}>${escapeHtml(t(locale, "freelance.create"))}</button>
      </form></section>
      <section class="page-section"><h2>${escapeHtml(t(locale, "freelance.proposalTitle"))}</h2>
      <form class="page-form" data-page-form="freelance-propose">
        ${field(locale, "proposal-gig", "gigId", "freelance.gigId", 'required autocomplete="off"')}
        <div class="field"><label for="proposal-letter">${escapeHtml(t(locale, "freelance.coverLetter"))}</label>
        <textarea id="proposal-letter" name="coverLetter" rows="3" maxlength="5000" required></textarea></div>
        ${field(locale, "proposal-amount", "amountMinor", "wallet.amountMinor", 'type="number" min="1" step="1" required inputmode="numeric"')}
        ${field(locale, "proposal-currency", "currency", "wallet.currency", 'value="BDT" maxlength="3" required autocomplete="off"')}
        ${field(locale, "proposal-days", "deliveryDays", "freelance.deliveryDays", 'type="number" min="1" step="1" required inputmode="numeric"')}
        <button type="submit" class="btn btn-primary"${busyAttr(state, "freelance-propose")}>${escapeHtml(t(locale, "freelance.propose"))}</button>
      </form></section>` : "",
  ].join("\n");
  return pageShell(locale, "freelance", state, auth, inner);
}

/* ---- Jobs ------------------------------------------------------------ */

function jobsPage(locale, state, auth) {
  const signedIn = auth?.status === "authenticated";
  const savedIds = new Set((state?.data?.saved ?? []).map((x) => x.jobId ?? x.id));
  const salary = (j) => (Number.isSafeInteger(j.salaryMinMinor) || Number.isSafeInteger(j.salaryMaxMinor))
    ? `${escapeHtml(formatMinor(j.salaryMinMinor, j.salaryCurrency))} – ${escapeHtml(formatMinor(j.salaryMaxMinor, j.salaryCurrency))} / ${escapeHtml(j.salaryPeriod ?? "")}`
    : "—";
  const inner = [
    section(locale, state, "board", "jobs.board", "jobs.noJobs", (data) =>
      `<div class="grid">${(data.jobs ?? data.items ?? []).map((j) => `<article class="card">
        <h3>${escapeHtml(j.title ?? "")}</h3>
        <p>${escapeHtml(j.description ?? "")}</p>
        <p class="muted">${escapeHtml(j.category ?? "—")} · ${escapeHtml(j.employmentType ?? "—")} ·
        ${escapeHtml(j.experienceLevel ?? "—")} · ${escapeHtml(t(locale, "jobs.salary"))}: ${salary(j)} ·
        ${escapeHtml(t(locale, "jobs.deadline"))}: ${escapeHtml(j.applicationDeadline ?? "—")} ·
        ${statusLine(locale, j)}</p>
        ${signedIn ? (savedIds.has(j.id)
          ? `<button type="button" class="btn" data-action="unsave-job" data-id="${escapeHtml(j.id)}"${busyAttr(state, `unsave:${j.id}`)}>${escapeHtml(t(locale, "jobs.unsave"))}</button>`
          : `<button type="button" class="btn" data-action="save-job" data-id="${escapeHtml(j.id)}"${busyAttr(state, `save:${j.id}`)}>${escapeHtml(t(locale, "jobs.save"))}</button>`)
          : `<a class="btn" href="#/login">${escapeHtml(t(locale, "nav.login"))}</a>`}
      </article>`).join("")}</div>`),
    section(locale, state, "employers", "jobs.employers", "jobs.noEmployers", (data) =>
      `<ul class="page-list">${(data.employers ?? data.items ?? []).map((e) => `<li class="card">
        <strong>${escapeHtml(e.name ?? "")}</strong>
        <span class="muted"> · ${escapeHtml(e.description ?? "")} · ${escapeHtml(e.verificationStatus ?? e.status ?? "—")}</span>
      </li>`).join("")}</ul>`),
    signedIn ? section(locale, state, "myApplications", "jobs.myApplications", "jobs.noApplications", (items) =>
      `<ul class="page-list">${items.map((a) => `<li class="card">
        <strong>${escapeHtml(a.jobId ?? a.id ?? "")}</strong>
        <span class="muted"> · ${statusLine(locale, a)}</span></li>`).join("")}</ul>`)
      : signInGate(locale),
    signedIn ? section(locale, state, "saved", "jobs.saved", "jobs.noSaved", (items) =>
      `<ul class="page-list">${items.map((x) => `<li class="card">
        <strong>${escapeHtml(x.title ?? x.jobId ?? x.id ?? "")}</strong></li>`).join("")}</ul>`) : "",
    signedIn ? `<section class="page-section"><h2>${escapeHtml(t(locale, "jobs.apply"))}</h2>
      <form class="page-form" data-page-form="jobs-apply">
        ${field(locale, "apply-job", "jobId", "jobs.jobId", 'required autocomplete="off"')}
        <div class="field"><label for="apply-letter">${escapeHtml(t(locale, "jobs.coverLetter"))}</label>
        <textarea id="apply-letter" name="coverLetter" rows="3" maxlength="5000" required></textarea></div>
        <button type="submit" class="btn btn-primary"${busyAttr(state, "jobs-apply")}>${escapeHtml(t(locale, "jobs.apply"))}</button>
      </form></section>
      <section class="page-section"><h2>${escapeHtml(t(locale, "jobs.employerCreateTitle"))}</h2>
      <form class="page-form" data-page-form="jobs-employer">
        ${field(locale, "employer-name", "name", "jobs.name", 'maxlength="120" required')}
        ${field(locale, "employer-slug", "slug", "tenants.slug", 'maxlength="80" required autocomplete="off"')}
        <div class="field"><label for="employer-desc">${escapeHtml(t(locale, "jobs.description"))}</label>
        <textarea id="employer-desc" name="description" rows="3" maxlength="2000" required></textarea></div>
        <button type="submit" class="btn btn-primary"${busyAttr(state, "jobs-employer")}>${escapeHtml(t(locale, "jobs.createEmployer"))}</button>
      </form></section>` : "",
  ].join("\n");
  return pageShell(locale, "jobs", state, auth, inner);
}

/* ---- Booking --------------------------------------------------------- */

function bookingPage(locale, state, auth) {
  const signedIn = auth?.status === "authenticated";
  const offeringCard = (o, mine) => `<article class="card">
    <h3>${escapeHtml(o.title ?? "")}</h3>
    <p>${escapeHtml(o.description ?? "")}</p>
    <p class="muted">${Number.isSafeInteger(o.durationMinutes) ? o.durationMinutes : "—"} ${escapeHtml(t(locale, "booking.minutes"))} ·
    ${moneyOrFree(locale, o.priceMinor, o.currency)} ·
    ${escapeHtml(t(locale, "booking.capacity"))}: ${Number.isSafeInteger(o.capacity) ? o.capacity : "—"} ·
    ${statusLine(locale, o)}</p>
    <button type="button" class="btn" data-action="load-slots" data-id="${escapeHtml(o.id)}"${busyAttr(state, `slots:${o.id}`)}>${escapeHtml(t(locale, "booking.loadSlots"))}</button>
    ${mine && o.status === "draft"
      ? `<button type="button" class="btn btn-primary" data-action="publish-offering" data-id="${escapeHtml(o.id)}"${busyAttr(state, `publish-offering:${o.id}`)}>${escapeHtml(t(locale, "booking.publish"))}</button>` : ""}
  </article>`;
  const inner = [
    section(locale, state, "offerings", "booking.offerings", "booking.noOfferings", (items) =>
      `<div class="grid">${items.map((o) => offeringCard(o, false)).join("")}</div>`),
    state?.offeringId ? section(locale, state, "slots", "booking.slots", "booking.noSlots", (items) =>
      `<ul class="page-list">${items.map((s) => `<li class="card">
        <strong>${escapeHtml(t(locale, "booking.startsAt"))}: ${escapeHtml(s.startsAt ?? "—")}</strong>
        <span class="muted"> · ${statusLine(locale, s)}</span>
        ${signedIn && (s.status === "open" || s.status === "available")
          ? `<button type="button" class="btn btn-primary" data-action="book-slot" data-id="${escapeHtml(s.id)}"${busyAttr(state, `book:${s.id}`)}>${escapeHtml(t(locale, "booking.book"))}</button>` : ""}
      </li>`).join("")}</ul>`) : "",
    signedIn ? section(locale, state, "myOfferings", "booking.myOfferings", "booking.noMyOfferings", (items) =>
      `<div class="grid">${items.map((o) => offeringCard(o, true)).join("")}</div>`) : signInGate(locale),
    signedIn ? section(locale, state, "myBookings", "booking.myBookings", "booking.noBookings", (items) =>
      `<ul class="page-list">${items.map((b) => `<li class="card">
        <strong>${escapeHtml(b.id ?? "")}</strong>
        <span class="muted"> · ${escapeHtml(formatMinor(b.priceMinor ?? b.amountMinor, b.currency))} · ${statusLine(locale, b)}</span>
        ${["pending_payment", "confirmed", "booked"].includes(b.status)
          ? `<button type="button" class="btn" data-action="cancel-booking" data-id="${escapeHtml(b.id)}"${busyAttr(state, `cancel-booking:${b.id}`)}>${escapeHtml(t(locale, "booking.cancel"))}</button>` : ""}
      </li>`).join("")}</ul>`) : "",
    signedIn ? `<section class="page-section"><h2>${escapeHtml(t(locale, "booking.createTitle"))}</h2>
      <form class="page-form" data-page-form="booking-create">
        ${field(locale, "offering-slug", "slug", "tenants.slug", 'maxlength="80" required autocomplete="off"')}
        ${field(locale, "offering-title", "title", "booking.titleField", 'maxlength="200" required')}
        ${field(locale, "offering-desc", "description", "booking.description", 'maxlength="2000"')}
        ${field(locale, "offering-duration", "durationMinutes", "booking.duration", 'type="number" min="5" step="1" required inputmode="numeric"')}
        ${field(locale, "offering-price", "priceMinor", "wallet.amountMinor", 'type="number" min="0" step="1" required inputmode="numeric"')}
        ${field(locale, "offering-currency", "currency", "wallet.currency", 'value="BDT" maxlength="3" required autocomplete="off"')}
        ${field(locale, "offering-capacity", "capacity", "booking.capacity", 'type="number" min="1" step="1" value="1" required inputmode="numeric"')}
        <button type="submit" class="btn btn-primary"${busyAttr(state, "booking-create")}>${escapeHtml(t(locale, "booking.create"))}</button>
      </form></section>` : "",
  ].join("\n");
  return pageShell(locale, "booking", state, auth, inner);
}

/* ---- Portfolio ------------------------------------------------------- */

function portfolioPage(locale, state, auth) {
  const signedIn = auth?.status === "authenticated";
  const mine = state?.data?.mine?.portfolio ?? null;
  const mineSection = !signedIn ? signInGate(locale)
    : state?.errors?.mine ? sectionError(locale, state.errors.mine)
    : !state || state.status === "checking"
      ? `<section class="page-section"><h2>${escapeHtml(t(locale, "portfolio.mine"))}</h2>
         <div class="empty-state" role="status" aria-busy="true"><p>${escapeHtml(t(locale, "page.checking"))}</p></div></section>`
      : `<section class="page-section"><h2>${escapeHtml(t(locale, "portfolio.mine"))}</h2>
        ${mine ? `<article class="card"><h3>${escapeHtml(mine.displayName ?? "")}</h3>
          <p>${escapeHtml(mine.headline ?? "")}</p>
          <p class="muted">/${escapeHtml(mine.slug ?? "—")} · ${statusLine(locale, mine)}</p>
          ${mine.status === "draft"
            ? `<button type="button" class="btn btn-primary" data-action="publish-portfolio" data-id="${escapeHtml(mine.id)}"${busyAttr(state, `publish-portfolio:${mine.id}`)}>${escapeHtml(t(locale, "portfolio.publish"))}</button>` : ""}
          ${mine.status === "published"
            ? `<button type="button" class="btn" data-action="unpublish-portfolio" data-id="${escapeHtml(mine.id)}"${busyAttr(state, `unpublish-portfolio:${mine.id}`)}>${escapeHtml(t(locale, "portfolio.unpublish"))}</button>` : ""}
        </article>`
        : `<div class="empty-state" role="status"><p>${escapeHtml(t(locale, "portfolio.noMine"))}</p></div>`}
        </section>`;
  const inner = [
    section(locale, state, "public", "portfolio.public", "portfolio.noPublic", (data) =>
      `<div class="grid">${data.items.map((p) => `<article class="card">
        <h3>${escapeHtml(p.displayName ?? "")}</h3>
        <p>${escapeHtml(p.headline ?? "")}</p>
        <p class="muted">/${escapeHtml(p.slug ?? "—")} · ${escapeHtml(t(locale, "portfolio.skills"))}: ${escapeHtml((p.skills ?? []).join(", "))} ·
        ${Number.isSafeInteger(p.projectCount) ? p.projectCount : "—"} ${escapeHtml(t(locale, "portfolio.projects"))}</p>
      </article>`).join("")}</div>`),
    mineSection,
    signedIn && !mine ? `<section class="page-section"><h2>${escapeHtml(t(locale, "portfolio.createTitle"))}</h2>
      <form class="page-form" data-page-form="portfolio-create">
        ${field(locale, "portfolio-slug", "slug", "tenants.slug", 'maxlength="80" required autocomplete="off"')}
        ${field(locale, "portfolio-name", "displayName", "tenants.displayName", 'maxlength="80" required')}
        ${field(locale, "portfolio-headline", "headline", "portfolio.headline", 'maxlength="200"')}
        ${field(locale, "portfolio-bio", "bio", "portfolio.bio", 'maxlength="2000"')}
        <button type="submit" class="btn btn-primary"${busyAttr(state, "portfolio-create")}>${escapeHtml(t(locale, "portfolio.create"))}</button>
      </form></section>` : "",
  ].join("\n");
  return pageShell(locale, "portfolio", state, auth, inner);
}

/* ---- Chat ------------------------------------------------------------ */

function chatPage(locale, state, auth) {
  if (auth?.status !== "authenticated") return pageShell(locale, "chat", state, auth, signInGate(locale));
  const convTitle = (c) => c.name || c.title
    || (Array.isArray(c.participants) ? c.participants.map((p) => p.userId ?? p).join(", ") : c.id ?? "");
  const inner = [
    tenantNote(locale, auth),
    section(locale, state, "conversations", "chat.conversations", "chat.noConversations", (items) =>
      `<ul class="page-list">${items.map((c) => `<li class="card">
        <strong>${escapeHtml(convTitle(c))}</strong>
        <span class="muted"> · ${escapeHtml(c.kind ?? c.type ?? "—")} ·
        ${Number.isSafeInteger(c.unreadCount) ? c.unreadCount : "—"} ${escapeHtml(t(locale, "chat.unread"))}
        ${c.lastMessage?.body ? ` · ${escapeHtml(c.lastMessage.body)}` : ""}</span>
        <button type="button" class="btn btn-primary" data-action="open-conversation" data-id="${escapeHtml(c.id)}"${busyAttr(state, `open:${c.id}`)}>${escapeHtml(t(locale, "chat.open"))}</button>
      </li>`).join("")}</ul>`),
    state?.conversationId ? section(locale, state, "messages", "chat.messages", "chat.noMessages", (data) =>
      `<ul class="page-list">${data.items.map((m) => `<li class="card">
        <p>${m.status === "deleted" || m.body === null
          ? escapeHtml(t(locale, "chat.deleted")) : escapeHtml(m.body ?? "")}</p>
        <span class="muted">${escapeHtml(m.authorId ?? "")} · ${statusLine(locale, m)}</span>
        ${m.status === "held" ? `<p class="muted">${escapeHtml(t(locale, "chat.held"))}</p>` : ""}
      </li>`).join("")}</ul>`) : "",
    state?.conversationId ? `<section class="page-section">
      <form class="page-form" data-page-form="chat-send" data-conversation-id="${escapeHtml(state.conversationId)}">
        <div class="field"><label for="chat-body">${escapeHtml(t(locale, "chat.body"))}</label>
        <textarea id="chat-body" name="body" rows="2" maxlength="4000" required></textarea></div>
        <button type="submit" class="btn btn-primary"${busyAttr(state, "chat-send")}>${escapeHtml(t(locale, "chat.send"))}</button>
      </form>
      <p class="cta-row"><button type="button" class="btn" data-action="mark-read" data-id="${escapeHtml(state.conversationId)}"${busyAttr(state, "mark-read")}>${escapeHtml(t(locale, "chat.markRead"))}</button></p>
      </section>` : "",
    `<section class="page-section"><h2>${escapeHtml(t(locale, "chat.directTitle"))}</h2>
      <form class="page-form" data-page-form="chat-direct">
        ${field(locale, "chat-other", "otherUserId", "chat.otherUserId", 'required autocomplete="off"')}
        <button type="submit" class="btn btn-primary"${busyAttr(state, "chat-direct")}>${escapeHtml(t(locale, "chat.openDirect"))}</button>
      </form></section>
     <section class="page-section"><h2>${escapeHtml(t(locale, "chat.groupTitle"))}</h2>
      <form class="page-form" data-page-form="chat-group">
        ${field(locale, "chat-group-name", "name", "chat.groupName", 'maxlength="120" required')}
        ${field(locale, "chat-members", "memberIds", "chat.memberIds", 'required autocomplete="off"')}
        <button type="submit" class="btn btn-primary"${busyAttr(state, "chat-group")}>${escapeHtml(t(locale, "chat.createGroup"))}</button>
      </form></section>`,
  ].join("\n");
  return pageShell(locale, "chat", state, auth, inner);
}

/* ---- Wave 17 validators (server re-validates everything) ------------- */

const reqText = (input, key, min, max, errors, errKey) => {
  const v = String(input[key] ?? "").trim();
  if (v.length < min || v.length > max) errors[key] = errKey;
  return v;
};
const reqMinor = (input, errors, { min = 1 } = {}) => {
  const v = Number(input.amountMinor ?? input.priceMinor);
  if (!Number.isSafeInteger(v) || v < min) errors.amountMinor = "wallet.amountMinor";
  return v;
};
const reqCurrency = (input, errors) => {
  const v = String(input.currency ?? "").trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(v)) errors.currency = "wallet.currency";
  return v;
};
const reqDays = (input, errors) => {
  const v = Number(input.deliveryDays);
  if (!Number.isSafeInteger(v) || v < 1 || v > 365) errors.deliveryDays = "freelance.deliveryDays";
  return v;
};

export function validateCreatorCreate(input = {}) {
  const errors = {};
  const handle = reqText(input, "handle", 3, 30, errors, "creator.handle").toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{1,28}[a-z0-9]$/.test(handle)) errors.handle = "creator.handle";
  const displayName = reqText(input, "displayName", 2, 80, errors, "tenants.displayName");
  const bio = String(input.bio ?? "").trim();
  if (bio.length > 1000) errors.bio = "creator.bio";
  const values = { handle, displayName, categories: csvList(input.categories, 5), languages: [] };
  if (bio) values.bio = bio;
  return { values, errors };
}
export function validateGigCreate(input = {}) {
  const errors = {};
  const kind = String(input.kind ?? "").trim().toLowerCase();
  if (!["service", "request"].includes(kind)) errors.kind = "freelance.kind";
  const values = {
    kind,
    title: reqText(input, "title", 5, 120, errors, "freelance.titleField"),
    description: reqText(input, "description", 20, 5000, errors, "freelance.description"),
    category: reqText(input, "category", 2, 80, errors, "freelance.category").toLowerCase(),
    skills: csvList(input.skills),
    amountMinor: reqMinor(input, errors),
    currency: reqCurrency(input, errors),
    deliveryDays: reqDays(input, errors),
  };
  return { values, errors };
}
export function validateProposal(input = {}) {
  const errors = {};
  const gigId = reqText(input, "gigId", 1, 200, errors, "freelance.gigId");
  const values = {
    coverLetter: reqText(input, "coverLetter", 1, 5000, errors, "freelance.coverLetter"),
    amountMinor: reqMinor(input, errors),
    currency: reqCurrency(input, errors),
    deliveryDays: reqDays(input, errors),
  };
  return { values, gigId, errors };
}
export function validateJobApply(input = {}) {
  const errors = {};
  const jobId = reqText(input, "jobId", 1, 200, errors, "jobs.jobId");
  const coverLetter = reqText(input, "coverLetter", 1, 5000, errors, "jobs.coverLetter");
  return { values: { coverLetter }, jobId, errors };
}
export function validateEmployerCreate(input = {}) {
  const errors = {};
  const name = reqText(input, "name", 2, 120, errors, "jobs.name");
  const slug = reqText(input, "slug", 2, 80, errors, "tenants.slug").toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{0,78}[a-z0-9]$/.test(slug)) errors.slug = "tenants.slug";
  const description = reqText(input, "description", 20, 2000, errors, "jobs.description");
  return { values: { name, slug, description }, errors };
}
export function validateOfferingCreate(input = {}) {
  const errors = {};
  const slug = reqText(input, "slug", 2, 80, errors, "tenants.slug").toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{0,78}[a-z0-9]$/.test(slug)) errors.slug = "tenants.slug";
  const durationMinutes = Number(input.durationMinutes);
  if (!Number.isSafeInteger(durationMinutes) || durationMinutes < 5 || durationMinutes > 1440) {
    errors.durationMinutes = "booking.duration";
  }
  const capacity = Number(input.capacity ?? 1);
  if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > 10000) errors.capacity = "booking.capacity";
  const values = {
    slug,
    title: reqText(input, "title", 2, 200, errors, "booking.titleField"),
    durationMinutes, capacity,
    priceMinor: reqMinor(input, errors, { min: 0 }),
    currency: reqCurrency(input, errors),
  };
  const description = String(input.description ?? "").trim();
  if (description) values.description = description;
  return { values, errors };
}
export function validatePortfolioCreate(input = {}) {
  const errors = {};
  const slug = reqText(input, "slug", 2, 80, errors, "tenants.slug").toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{0,78}[a-z0-9]$/.test(slug)) errors.slug = "tenants.slug";
  const values = { slug, displayName: reqText(input, "displayName", 2, 80, errors, "tenants.displayName") };
  const headline = String(input.headline ?? "").trim();
  const bio = String(input.bio ?? "").trim();
  if (headline) values.headline = headline;
  if (bio) values.bio = bio;
  return { values, errors };
}
export function validateChatSend(input = {}) {
  const errors = {};
  const body = reqText(input, "body", 1, 4000, errors, "chat.body");
  return { values: { body }, errors };
}
export function validateChatGroup(input = {}) {
  const errors = {};
  const name = reqText(input, "name", 1, 120, errors, "chat.groupName");
  const memberIds = [...new Set(String(input.memberIds ?? "")
    .split(",").map((x) => x.trim()).filter(Boolean))];
  if (!memberIds.length || memberIds.length > 500) errors.memberIds = "chat.memberIds";
  return { values: { name, memberIds }, errors };
}
export { csvList as splitCsvList };

/* ---- Wave 17 Dev3: site-builder / developer / search / reputation /
 * support / notifications ------------------------------------------ */

export const SITE_TEMPLATE_KINDS = Object.freeze([
  "blog", "portfolio", "company", "landing-page", "jobs", "directory",
  "classified-digital", "booking", "membership", "podcast", "wiki",
  "helpdesk", "newsletter", "digital-store", "online-event", "documentation",
]);
export const SUPPORT_CATEGORIES = Object.freeze([
  "general", "technical", "billing", "account", "abuse_report", "other",
]);
export const SUPPORT_PRIORITIES = Object.freeze(["low", "normal", "high", "urgent"]);
export const REPUTATION_VISIBILITIES = Object.freeze(["public", "members", "private"]);
export const NOTIFICATION_CHANNELS = Object.freeze(["in_app", "email", "sms", "push"]);
export const NOTIFICATION_CATEGORIES = Object.freeze([
  "security", "transactional", "learning", "social", "marketing",
]);

const numText = (v) => (typeof v === "number" && Number.isFinite(v) ? String(v) : "—");
const listText = (v) => (Array.isArray(v) ? v.join(", ") : "—");

function siteBuilderPage(locale, state, auth) {
  const signedIn = auth?.status === "authenticated";
  const templates = section(locale, state, "templates", "site-builder.templates",
    "site-builder.noTemplates", (items) =>
      `<div class="grid">${items.map((tpl) => `<article class="card">
        <h3>${escapeHtml(tpl.label ?? tpl.kind ?? "")}</h3>
        <p>${escapeHtml(tpl.description ?? "")}</p>
        <p class="muted">${escapeHtml(tpl.kind ?? "—")} ·
        ${escapeHtml(t(locale, "site-builder.contentTypes"))}: ${escapeHtml(listText(tpl.contentTypes))}</p>
      </article>`).join("")}</div>`);
  if (!signedIn) return pageShell(locale, "site-builder", state, auth, templates + signInGate(locale));
  const mySites = section(locale, state, "mySites", "site-builder.mySites",
    "site-builder.noSites", (items) =>
      `<div class="grid">${items.map((site) => `<article class="card">
        <h3>${escapeHtml(site.name ?? "")}</h3>
        <p class="muted">${escapeHtml(t(locale, "site-builder.slug"))}: ${escapeHtml(site.slug ?? "—")} ·
        ${escapeHtml(t(locale, "site-builder.templateKind"))}: ${escapeHtml(site.templateKind ?? "—")} ·
        ${escapeHtml(t(locale, "page.status"))}: ${escapeHtml(site.status ?? "—")} ·
        ${escapeHtml(t(locale, "site-builder.role"))}: ${escapeHtml(site.myRole ?? "—")}
        ${site.domain ? ` · ${escapeHtml(t(locale, "site-builder.domain"))}: ${escapeHtml(site.domain.hostname ?? "")} (${escapeHtml(site.domain.status ?? "—")})` : ""}</p>
        ${site.status === "draft"
          ? `<button type="button" class="btn btn-primary" data-action="publish-site" data-id="${escapeHtml(site.id)}"${busyAttr(state, `publish-site:${site.id}`)}>${escapeHtml(t(locale, "site-builder.publish"))}</button>` : ""}
        ${site.status === "published"
          ? `<button type="button" class="btn" data-action="unpublish-site" data-id="${escapeHtml(site.id)}"${busyAttr(state, `unpublish-site:${site.id}`)}>${escapeHtml(t(locale, "site-builder.unpublish"))}</button>` : ""}
      </article>`).join("")}</div>`);
  const create = `<section class="page-section"><h2>${escapeHtml(t(locale, "site-builder.createTitle"))}</h2>
  <form class="page-form" data-page-form="site-create">
    <div class="field"><label for="site-name">${escapeHtml(t(locale, "site-builder.name"))}</label>
    <input id="site-name" name="name" maxlength="120" required></div>
    <div class="field"><label for="site-slug">${escapeHtml(t(locale, "site-builder.slug"))}</label>
    <input id="site-slug" name="slug" maxlength="40" required autocomplete="off"></div>
    <div class="field"><label for="site-template">${escapeHtml(t(locale, "site-builder.templateKind"))}</label>
    <select id="site-template" name="templateKind">${SITE_TEMPLATE_KINDS.map((k) =>
      `<option value="${k}">${escapeHtml(k)}</option>`).join("")}</select></div>
    <button type="submit" class="btn btn-primary"${busyAttr(state, "site-create")}>${escapeHtml(t(locale, "site-builder.create"))}</button>
  </form></section>`;
  return pageShell(locale, "site-builder", state, auth, templates + mySites + create);
}

function developerPage(locale, state, auth) {
  const signedIn = auth?.status === "authenticated";
  const listings = section(locale, state, "listings", "developer.listings",
    "developer.noListings", (items) =>
      `<div class="grid">${items.map((l) => `<article class="card">
        <h3>${escapeHtml(l.name ?? l.slug ?? "")}</h3>
        <p>${escapeHtml(l.description ?? "")}</p>
        <p class="muted">${escapeHtml(l.kind ?? "—")} · ${escapeHtml(l.slug ?? "")} ·
        ${escapeHtml(t(locale, "developer.currentVersion"))}: ${escapeHtml(l.currentVersion ?? "—")}
        ${l.price ? ` · ${escapeHtml(formatMinor(l.price.amountMinor, l.price.currency))}` : ""}</p>
      </article>`).join("")}</div>`);
  if (!signedIn) return pageShell(locale, "developer", state, auth, listings + signInGate(locale));
  const me = state?.data?.me ?? null;
  const meSection = `<section class="page-section"><h2>${escapeHtml(t(locale, "developer.me"))}</h2>
  ${state?.errors?.me ? sectionError(locale, state.errors.me)
    : me ? `<article class="card"><h3>${escapeHtml(me.name ?? "")}</h3>
      <p class="muted">${escapeHtml(me.email ?? "")}</p></article>`
    : state?.status === "checking"
      ? `<div class="empty-state" role="status" aria-busy="true"><p>${escapeHtml(t(locale, "page.checking"))}</p></div>`
      : `<div class="empty-state" role="status"><p>${escapeHtml(t(locale, "developer.notRegistered"))}</p></div>
      <p class="cta-row"><button type="button" class="btn btn-primary" data-action="developer-register"${busyAttr(state, "developer-register")}>${escapeHtml(t(locale, "developer.register"))}</button></p>`}
  </section>`;
  const myListings = section(locale, state, "myListings", "developer.myListings",
    "developer.noMyListings", (items) =>
      `<div class="grid">${items.map((l) => `<article class="card">
        <h3>${escapeHtml(l.slug ?? "")}</h3>
        <p class="muted">${escapeHtml(l.kind ?? "—")} ·
        ${escapeHtml(t(locale, "developer.currentVersion"))}:
        ${escapeHtml(l.currentVersion ?? t(locale, "developer.nonePublished"))}</p>
        ${Array.isArray(l.versions) ? `<ul>${l.versions.map((v) => `<li>
          ${escapeHtml(v.version ?? "")} · ${escapeHtml(t(locale, "page.status"))}: ${escapeHtml(v.status ?? "—")}
          ${v.status === "approved"
            ? `<button type="button" class="btn btn-primary" data-action="publish-listing-version" data-id="${escapeHtml(l.slug)}" data-version="${escapeHtml(v.version)}"${busyAttr(state, `publish-version:${l.slug}:${v.version}`)}>${escapeHtml(t(locale, "developer.publishVersion"))}</button>` : ""}
        </li>`).join("")}</ul>` : ""}
      </article>`).join("")}</div>`);
  const create = `<section class="page-section"><h2>${escapeHtml(t(locale, "developer.createTitle"))}</h2>
  <form class="page-form" data-page-form="developer-listing">
    <div class="field"><label for="listing-kind">${escapeHtml(t(locale, "developer.kind"))}</label>
    <select id="listing-kind" name="kind"><option value="theme">theme</option>
    <option value="plugin">plugin</option></select></div>
    <div class="field"><label for="listing-slug">${escapeHtml(t(locale, "developer.slug"))}</label>
    <input id="listing-slug" name="slug" maxlength="40" required autocomplete="off"></div>
    <div class="field"><label for="listing-name">${escapeHtml(t(locale, "developer.name"))}</label>
    <input id="listing-name" name="name" maxlength="80" required></div>
    <div class="field"><label for="listing-desc">${escapeHtml(t(locale, "developer.description"))}</label>
    <input id="listing-desc" name="description" maxlength="2000"></div>
    <div class="field"><label for="listing-version">${escapeHtml(t(locale, "developer.version"))}</label>
    <input id="listing-version" name="version" maxlength="32" required autocomplete="off"></div>
    <div class="field"><label for="listing-entry">${escapeHtml(t(locale, "developer.entry"))}</label>
    <input id="listing-entry" name="entry" maxlength="200" required autocomplete="off"></div>
    <button type="submit" class="btn btn-primary"${busyAttr(state, "developer-listing")}>${escapeHtml(t(locale, "developer.create"))}</button>
  </form></section>`;
  const keys = section(locale, state, "apiKeys", "developer.apiKeys",
    "developer.noApiKeys", (items) =>
      `<ul class="page-list">${items.map((k) => `<li class="card">
        <strong>${escapeHtml(t(locale, "developer.prefix"))}: ${escapeHtml(k.prefix ?? "—")}</strong>
        <span class="muted"> · ${escapeHtml(t(locale, "developer.scopes"))}: ${escapeHtml(listText(k.scopes))}
        ${k.expiresAt ? ` · ${escapeHtml(t(locale, "developer.expiresAt"))}: ${escapeHtml(k.expiresAt)}` : ""}
        ${k.revokedAt ? ` · ${escapeHtml(t(locale, "developer.revokedAt"))}: ${escapeHtml(k.revokedAt)}` : ""}</span>
        ${k.revokedAt ? "" : `<button type="button" class="btn" data-action="revoke-api-key" data-id="${escapeHtml(k.id)}"${busyAttr(state, `revoke-key:${k.id}`)}>${escapeHtml(t(locale, "developer.revokeKey"))}</button>`}
      </li>`).join("")}</ul>`);
  // The raw key exists only in this in-memory page state, from the
  // server's one-time answer; it is never stored or re-fetched.
  const freshKey = state?.freshApiKey
    ? `<section class="page-section"><div class="alert alert-notice" role="status">
      <p>${escapeHtml(t(locale, "developer.keyOnce"))}</p>
      <p><code>${escapeHtml(state.freshApiKey)}</code></p></div></section>` : "";
  const createKey = `<section class="page-section"><h2>${escapeHtml(t(locale, "developer.createKeyTitle"))}</h2>
  <form class="page-form" data-page-form="developer-api-key">
    <div class="field"><label for="key-scopes">${escapeHtml(t(locale, "developer.scopes"))}</label>
    <input id="key-scopes" name="scopes" maxlength="500" autocomplete="off"></div>
    <button type="submit" class="btn btn-primary"${busyAttr(state, "developer-api-key")}>${escapeHtml(t(locale, "developer.createKey"))}</button>
  </form></section>`;
  return pageShell(locale, "developer", state, auth,
    listings + meSection + myListings + create + keys + freshKey + createKey);
}

function searchPage(locale, state, auth) {
  const form = `<section class="page-section">
  <form class="page-form" data-page-form="search-run">
    <div class="field"><label for="search-query">${escapeHtml(t(locale, "search.query"))}</label>
    <input id="search-query" name="query" maxlength="200" required
      value="${escapeHtml(state?.query ?? "")}" autocomplete="off"></div>
    <div class="field"><label for="search-mode">${escapeHtml(t(locale, "search.mode"))}</label>
    <select id="search-mode" name="mode">
      <option value="all"${state?.mode === "any" ? "" : " selected"}>${escapeHtml(t(locale, "search.modeAll"))}</option>
      <option value="any"${state?.mode === "any" ? " selected" : ""}>${escapeHtml(t(locale, "search.modeAny"))}</option>
    </select></div>
    <div class="field"><label for="search-sort">${escapeHtml(t(locale, "search.sort"))}</label>
    <select id="search-sort" name="sort">${["relevance", "newest", "oldest", "reputation"].map((s) =>
      `<option value="${s}"${state?.sort === s ? " selected" : ""}>${escapeHtml(s)}</option>`).join("")}</select></div>
    <button type="submit" class="btn btn-primary"${busyAttr(state, "search-run")}>${escapeHtml(t(locale, "search.submit"))}</button>
  </form></section>`;
  const suggestions = state?.suggestions
    ? `<section class="page-section"><h2>${escapeHtml(t(locale, "search.suggestions"))}</h2>
      ${state.suggestions.length
        ? `<ul class="page-list">${state.suggestions.map((s) =>
            `<li class="card"><strong>${escapeHtml(s.term ?? "")}</strong>
            <span class="muted"> · ${escapeHtml(numText(s.count))}</span></li>`).join("")}</ul>`
        : `<div class="empty-state" role="status"><p>${escapeHtml(t(locale, "search.noSuggestions"))}</p></div>`}
      </section>` : "";
  let results;
  if (state?.searchError) {
    results = `<section class="page-section"><h2>${escapeHtml(t(locale, "search.results"))}</h2>${sectionError(locale, state.searchError)}</section>`;
  } else if (!state?.results) {
    results = `<section class="page-section"><h2>${escapeHtml(t(locale, "search.results"))}</h2>
      <div class="empty-state" role="status"><p>${escapeHtml(t(locale, "search.notSearched"))}</p></div></section>`;
  } else if (!Array.isArray(state.results.results) || state.results.results.length === 0) {
    results = `<section class="page-section"><h2>${escapeHtml(t(locale, "search.results"))}</h2>
      <div class="empty-state" role="status"><p>${escapeHtml(t(locale, "search.noResults"))}</p></div></section>`;
  } else {
    results = `<section class="page-section"><h2>${escapeHtml(t(locale, "search.results"))}</h2>
      <p class="muted">${escapeHtml(t(locale, "search.total"))}: ${escapeHtml(numText(state.results.total))}</p>
      <div class="grid">${state.results.results.map((r) => `<article class="card">
        <h3>${escapeHtml(r.title ?? "")}</h3>
        <p class="muted">${escapeHtml(t(locale, "search.type"))}: ${escapeHtml(r.type ?? "—")} ·
        ${escapeHtml(t(locale, "search.score"))}: ${escapeHtml(numText(r.score))}
        ${r.category ? ` · ${escapeHtml(r.category)}` : ""}
        ${r.publishedAt ? ` · ${escapeHtml(t(locale, "search.publishedAt"))}: ${escapeHtml(r.publishedAt)}` : ""}
        ${Array.isArray(r.tags) && r.tags.length ? ` · ${escapeHtml(r.tags.join(", "))}` : ""}</p>
      </article>`).join("")}</div></section>`;
  }
  return pageShell(locale, "search", state, auth, form + suggestions + results);
}

function reputationScoreRows(locale, s) {
  return `<dl class="profile-list card">${[
    [t(locale, "reputation.score"), numText(s?.score)],
    [t(locale, "reputation.tier"), s?.tier ?? "—"],
    [t(locale, "reputation.confidence"), numText(s?.confidence)],
    [t(locale, "reputation.events"), numText(s?.events)],
    [t(locale, "reputation.actors"), numText(s?.distinctActors)],
  ].map(([k, v]) => `<div><dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd></div>`).join("")}</dl>`;
}

function reputationPage(locale, state, auth) {
  const profileForm = `<section class="page-section"><h2>${escapeHtml(t(locale, "reputation.profileTitle"))}</h2>
  <form class="page-form" data-page-form="reputation-profile">
    <div class="field"><label for="rep-subject">${escapeHtml(t(locale, "reputation.subjectId"))}</label>
    <input id="rep-subject" name="subjectId" required autocomplete="off"
      value="${escapeHtml(state?.profileSubjectId ?? "")}"></div>
    <button type="submit" class="btn"${busyAttr(state, "reputation-profile")}>${escapeHtml(t(locale, "reputation.viewProfile"))}</button>
  </form>
  ${state?.profileError ? sectionError(locale, state.profileError) : ""}
  ${state?.profile ? `<h3>${escapeHtml(t(locale, "reputation.profile"))}</h3>${reputationScoreRows(locale, state.profile)}
    ${Array.isArray(state.profile.badges) && state.profile.badges.length
      ? `<p class="muted">${escapeHtml(t(locale, "reputation.badges"))}: ${escapeHtml(state.profile.badges.join(", "))}</p>` : ""}`
    : `<div class="empty-state" role="status"><p>${escapeHtml(t(locale, "reputation.noProfile"))}</p></div>`}
  </section>`;
  if (auth?.status !== "authenticated") {
    return pageShell(locale, "reputation", state, auth, signInGate(locale) + profileForm);
  }
  const score = section(locale, state, "score", "reputation.myScore",
    "reputation.noBadges", (data) => reputationScoreRows(locale, data));
  const badges = section(locale, state, "badges", "reputation.badges",
    "reputation.noBadges", (items) =>
      `<ul class="page-list">${items.map((b) => `<li class="card">
        <strong>${escapeHtml(b.badgeId ?? "")}</strong>
        <span class="muted"> · ${escapeHtml(b.awardedAt ?? "")}</span></li>`).join("")}</ul>`);
  const privacy = state?.data?.privacy ?? null;
  const privacySection = `<section class="page-section"><h2>${escapeHtml(t(locale, "reputation.privacy"))}</h2>
  ${state?.errors?.privacy ? sectionError(locale, state.errors.privacy) : ""}
  <form class="page-form" data-page-form="reputation-privacy">
    <div class="field"><label for="rep-visibility">${escapeHtml(t(locale, "reputation.visibility"))}</label>
    <select id="rep-visibility" name="visibility">${REPUTATION_VISIBILITIES.map((v) =>
      `<option value="${v}"${privacy?.visibility === v ? " selected" : ""}>${escapeHtml(v)}</option>`).join("")}</select></div>
    <div class="field"><label class="check-field" for="rep-badges">
      <input id="rep-badges" name="showBadges" type="checkbox" value="on"${privacy?.showBadges ? " checked" : ""}>
      <span>${escapeHtml(t(locale, "reputation.showBadges"))}</span></label></div>
    <div class="field"><label class="check-field" for="rep-credential">
      <input id="rep-credential" name="sharePortableCredential" type="checkbox" value="on"${privacy?.sharePortableCredential ? " checked" : ""}>
      <span>${escapeHtml(t(locale, "reputation.shareCredential"))}</span></label></div>
    <button type="submit" class="btn btn-primary"${busyAttr(state, "reputation-privacy")}>${escapeHtml(t(locale, "reputation.savePrivacy"))}</button>
  </form></section>`;
  const disputes = section(locale, state, "disputes", "reputation.disputes",
    "reputation.noDisputes", (items) =>
      `<ul class="page-list">${items.map((d) => `<li class="card">
        <strong>${escapeHtml(d.id ?? "")}</strong>
        <span class="muted"> · ${escapeHtml(t(locale, "page.status"))}: ${escapeHtml(d.state ?? "—")} ·
        ${escapeHtml(d.reason ?? "")}</span></li>`).join("")}</ul>`);
  return pageShell(locale, "reputation", state, auth,
    score + badges + privacySection + disputes + profileForm);
}

function supportPage(locale, state, auth) {
  if (auth?.status !== "authenticated") {
    return pageShell(locale, "support", state, auth, signInGate(locale));
  }
  const tickets = section(locale, state, "tickets", "support.tickets",
    "support.noTickets", (items) =>
      `<div class="grid">${items.map((tk) => `<article class="card">
        <h3>${escapeHtml(tk.subject ?? "")}</h3>
        <p class="muted">${escapeHtml(t(locale, "page.status"))}: ${escapeHtml(tk.status ?? "—")} ·
        ${escapeHtml(t(locale, "support.category"))}: ${escapeHtml(tk.category ?? "—")} ·
        ${escapeHtml(t(locale, "support.priority"))}: ${escapeHtml(tk.priority ?? "—")} ·
        ${escapeHtml(t(locale, "support.createdAt"))}: ${escapeHtml(tk.createdAt ?? "—")}</p>
        <button type="button" class="btn" data-action="open-ticket" data-id="${escapeHtml(tk.id)}"${busyAttr(state, `open-ticket:${tk.id}`)}>${escapeHtml(t(locale, "support.open"))}</button>
      </article>`).join("")}</div>`);
  const create = `<section class="page-section"><h2>${escapeHtml(t(locale, "support.createTitle"))}</h2>
  <form class="page-form" data-page-form="support-create">
    <div class="field"><label for="ticket-subject">${escapeHtml(t(locale, "support.subject"))}</label>
    <input id="ticket-subject" name="subject" maxlength="200" required></div>
    <div class="field"><label for="ticket-body">${escapeHtml(t(locale, "support.body"))}</label>
    <textarea id="ticket-body" name="body" rows="4" maxlength="10000" required></textarea></div>
    <div class="field"><label for="ticket-category">${escapeHtml(t(locale, "support.category"))}</label>
    <select id="ticket-category" name="category">${SUPPORT_CATEGORIES.map((c) =>
      `<option value="${c}">${escapeHtml(c)}</option>`).join("")}</select></div>
    <div class="field"><label for="ticket-priority">${escapeHtml(t(locale, "support.priority"))}</label>
    <select id="ticket-priority" name="priority">${SUPPORT_PRIORITIES.map((p) =>
      `<option value="${p}"${p === "normal" ? " selected" : ""}>${escapeHtml(p)}</option>`).join("")}</select></div>
    <button type="submit" class="btn btn-primary"${busyAttr(state, "support-create")}>${escapeHtml(t(locale, "support.create"))}</button>
  </form></section>`;
  const detail = state?.ticket ?? null;
  const detailSection = `<section class="page-section"><h2>${escapeHtml(t(locale, "support.detail"))}</h2>
  ${state?.ticketError ? sectionError(locale, state.ticketError) : ""}
  ${detail ? `<article class="card"><h3>${escapeHtml(detail.subject ?? "")}</h3>
    <p class="muted">${escapeHtml(t(locale, "page.status"))}: ${escapeHtml(detail.status ?? "—")} ·
    ${escapeHtml(t(locale, "support.priority"))}: ${escapeHtml(detail.priority ?? "—")}</p>
    <h3>${escapeHtml(t(locale, "support.messages"))}</h3>
    ${Array.isArray(detail.messages) && detail.messages.length
      ? `<ul class="page-list">${detail.messages.map((m) => `<li class="card">
          <p>${escapeHtml(m.body ?? "")}</p>
          <span class="muted">${escapeHtml(m.authorRole ?? "")} · ${escapeHtml(m.createdAt ?? "")}</span>
        </li>`).join("")}</ul>`
      : `<div class="empty-state" role="status"><p>${escapeHtml(t(locale, "support.noMessages"))}</p></div>`}
    </article>
    ${detail.status !== "closed" ? `<form class="page-form" data-page-form="support-reply" data-ticket-id="${escapeHtml(detail.id)}">
      <div class="field"><label for="ticket-reply">${escapeHtml(t(locale, "support.replyTitle"))}</label>
      <textarea id="ticket-reply" name="body" rows="3" maxlength="10000" required></textarea></div>
      <button type="submit" class="btn btn-primary"${busyAttr(state, "support-reply")}>${escapeHtml(t(locale, "support.reply"))}</button>
    </form>` : ""}
    ${["resolved", "closed"].includes(detail.status) && !detail.csat
      ? `<form class="page-form" data-page-form="support-csat" data-ticket-id="${escapeHtml(detail.id)}">
      <h3>${escapeHtml(t(locale, "support.csatTitle"))}</h3>
      <div class="field"><label for="ticket-rating">${escapeHtml(t(locale, "support.rating"))}</label>
      <input id="ticket-rating" name="rating" type="number" min="1" max="5" step="1" required inputmode="numeric"></div>
      <div class="field"><label for="ticket-comment">${escapeHtml(t(locale, "support.comment"))}</label>
      <input id="ticket-comment" name="comment" maxlength="1000"></div>
      <button type="submit" class="btn"${busyAttr(state, "support-csat")}>${escapeHtml(t(locale, "support.csat"))}</button>
    </form>` : ""}`
    : `<div class="empty-state" role="status"><p>${escapeHtml(t(locale, "support.noDetail"))}</p></div>`}
  </section>`;
  return pageShell(locale, "support", state, auth,
    tenantNote(locale, auth) + tickets + create + detailSection);
}

/** Wave 27: an invite notification is recognised only by the
 * server-sent templateId (inbox items carry templateId/category/
 * subject/body — notifications service listInbox). Subject/body
 * text is never guessed at. The server has no invite template yet,
 * so today this simply never fires; when one is sent, the row
 * links to the my-invites section on #/tenants. */
export function isInviteNotification(item) {
  return /(^|[_-])invite([_-]|$)/i.test(String(item?.templateId ?? ""));
}

function notificationsPage(locale, state, auth) {
  if (auth?.status !== "authenticated") {
    return pageShell(locale, "notifications", state, auth, signInGate(locale));
  }
  const inbox = state?.data?.inbox ?? null;
  const inboxSection = section(locale, state, "inboxItems", "notifications.inbox",
    "notifications.noInbox", (items) =>
      `${inbox && Number.isSafeInteger(inbox.unreadCount)
        ? `<p class="muted">${escapeHtml(t(locale, "notifications.unread"))}: ${inbox.unreadCount}</p>` : ""}
      <ul class="page-list">${items.map((n) => `<li class="card">
        <strong>${escapeHtml(n.subject ?? "")}</strong>
        <p>${escapeHtml(n.body ?? "")}</p>
        <span class="muted">${escapeHtml(t(locale, "notifications.category"))}: ${escapeHtml(n.category ?? "—")} ·
        ${escapeHtml(t(locale, "notifications.deliveredAt"))}: ${escapeHtml(n.deliveredAt ?? "—")} ·
        ${n.readAt
          ? `${escapeHtml(t(locale, "notifications.readAt"))}: ${escapeHtml(n.readAt)}`
          : escapeHtml(t(locale, "notifications.unreadLabel"))}</span>
        ${isInviteNotification(n) ? `<p class="cta-row"><a class="btn btn-primary" href="#/tenants">${escapeHtml(t(locale, "notifications.viewInvites"))}</a></p>` : ""}
        ${n.readAt ? "" : `<button type="button" class="btn" data-action="mark-notification-read" data-id="${escapeHtml(n.notificationId)}"${busyAttr(state, `mark-read:${n.notificationId}`)}>${escapeHtml(t(locale, "notifications.markRead"))}</button>`}
      </li>`).join("")}</ul>`);
  const prefs = state?.data?.preferences ?? null;
  const check = (group, key) => `<div class="field"><label class="check-field" for="pref-${group}-${key}">
    <input id="pref-${group}-${key}" name="${group}:${key}" type="checkbox" value="on"${prefs?.[group]?.[key] ? " checked" : ""}>
    <span>${escapeHtml(key)}</span></label></div>`;
  const prefsSection = `<section class="page-section"><h2>${escapeHtml(t(locale, "notifications.preferences"))}</h2>
  ${state?.errors?.preferences ? sectionError(locale, state.errors.preferences) : ""}
  <form class="page-form" data-page-form="notifications-preferences">
    <div class="field"><label for="pref-locale">${escapeHtml(t(locale, "notifications.locale"))}</label>
    <select id="pref-locale" name="locale">
      <option value="bn"${prefs?.locale === "en" ? "" : " selected"}>বাংলা</option>
      <option value="en"${prefs?.locale === "en" ? " selected" : ""}>English</option>
    </select></div>
    <h3>${escapeHtml(t(locale, "notifications.channels"))}</h3>
    ${NOTIFICATION_CHANNELS.map((c) => check("channels", c)).join("")}
    <h3>${escapeHtml(t(locale, "notifications.categories"))}</h3>
    ${NOTIFICATION_CATEGORIES.map((c) => check("categories", c)).join("")}
    <div class="field"><label class="check-field" for="pref-quiet">
      <input id="pref-quiet" name="quietEnabled" type="checkbox" value="on"${prefs?.quietHours?.enabled ? " checked" : ""}>
      <span>${escapeHtml(t(locale, "notifications.quietEnabled"))}</span></label></div>
    <div class="field"><label for="pref-quiet-start">${escapeHtml(t(locale, "notifications.quietStart"))}</label>
    <input id="pref-quiet-start" name="quietStart" value="${escapeHtml(prefs?.quietHours?.start ?? "22:00")}" maxlength="5" autocomplete="off"></div>
    <div class="field"><label for="pref-quiet-end">${escapeHtml(t(locale, "notifications.quietEnd"))}</label>
    <input id="pref-quiet-end" name="quietEnd" value="${escapeHtml(prefs?.quietHours?.end ?? "07:00")}" maxlength="5" autocomplete="off"></div>
    <button type="submit" class="btn btn-primary"${busyAttr(state, "notifications-preferences")}>${escapeHtml(t(locale, "notifications.savePreferences"))}</button>
  </form></section>`;
  return pageShell(locale, "notifications", state, auth,
    tenantNote(locale, auth) + inboxSection + prefsSection);
}

/* ---- Wave 17 validators (server re-validates everything) ------------- */

export function validateSiteCreate(input = {}) {
  const slug = String(input.slug ?? "").trim().toLowerCase();
  const name = String(input.name ?? "").trim();
  const templateKind = String(input.templateKind ?? "");
  const errors = {};
  if (!/^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/.test(slug)) errors.slug = "site-builder.slug";
  if (!name || name.length > 120) errors.name = "site-builder.name";
  if (!SITE_TEMPLATE_KINDS.includes(templateKind)) errors.templateKind = "site-builder.templateKind";
  return { values: { slug, name, templateKind }, errors };
}

export function validateListingCreate(input = {}) {
  const kind = String(input.kind ?? "");
  const slug = String(input.slug ?? "").trim().toLowerCase();
  const name = String(input.name ?? "").trim();
  const description = String(input.description ?? "").trim();
  const version = String(input.version ?? "").trim();
  const entry = String(input.entry ?? "").trim();
  const errors = {};
  if (!["theme", "plugin"].includes(kind)) errors.kind = "developer.kind";
  if (!/^[a-z][a-z0-9-]{2,39}$/.test(slug) || slug.includes("--") || slug.endsWith("-")) {
    errors.slug = "developer.slug";
  }
  if (name.length < 3 || name.length > 80) errors.name = "developer.name";
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version)) {
    errors.version = "developer.version";
  }
  if (!entry || entry.startsWith("/") || entry.includes("..") || entry.includes("\\")
      || !/\.(js|css|json)$/.test(entry)) errors.entry = "developer.entry";
  const values = { kind, slug, name, version, entry, permissions: [] };
  if (description) values.description = description;
  return { values, errors };
}

export function validateApiKeyCreate(input = {}) {
  const scopes = [...new Set(String(input.scopes ?? "").split(",")
    .map((s) => s.trim()).filter(Boolean))];
  const errors = {};
  if (scopes.length > 20 || scopes.some((s) => s.includes("*") || s.length > 64)) {
    errors.scopes = "developer.scopes";
  }
  return { values: { scopes }, errors };
}

export function validateSearch(input = {}) {
  const query = String(input.query ?? "").trim();
  const mode = ["all", "any"].includes(input.mode) ? input.mode : "all";
  const sort = ["relevance", "newest", "oldest", "reputation"].includes(input.sort)
    ? input.sort : "relevance";
  const errors = {};
  if (!query || query.length > 200) errors.query = "search.query";
  return { values: { query, mode, sort }, errors };
}

export function validateSupportCreate(input = {}) {
  const subject = String(input.subject ?? "").trim();
  const body = String(input.body ?? "").trim();
  const category = String(input.category ?? "general");
  const priority = String(input.priority ?? "normal");
  const errors = {};
  if (!subject || subject.length > 200) errors.subject = "support.subject";
  if (!body || body.length > 10000) errors.body = "support.body";
  if (!SUPPORT_CATEGORIES.includes(category)) errors.category = "support.category";
  if (!SUPPORT_PRIORITIES.includes(priority)) errors.priority = "support.priority";
  return { values: { subject, body, category, priority, channel: "web" }, errors };
}

export function validateCsat(input = {}) {
  const rating = Number(input.rating);
  const comment = String(input.comment ?? "").trim();
  const errors = {};
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) errors.rating = "support.rating";
  const values = { rating };
  if (comment) values.comment = comment;
  return { values, errors };
}

/** Checkbox groups arrive as "channels:in_app" etc. in FormData
 * entries; an unchecked box is absent, which means false here (the
 * form renders every channel/category, so absence is a real choice). */
export function buildNotificationPreferences(entries, raw = {}) {
  const present = new Set([...entries].map(([name]) => String(name)));
  const group = (name, keys) => Object.fromEntries(
    keys.map((k) => [k, present.has(`${name}:${k}`)]));
  const quietStart = String(raw.quietStart ?? "22:00").trim();
  const quietEnd = String(raw.quietEnd ?? "07:00").trim();
  const errors = {};
  const time = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (!time.test(quietStart)) errors.quietStart = "notifications.quietStart";
  if (!time.test(quietEnd) || quietEnd === quietStart) errors.quietEnd = "notifications.quietEnd";
  return {
    values: {
      locale: raw.locale === "en" ? "en" : "bn",
      channels: group("channels", NOTIFICATION_CHANNELS),
      categories: group("categories", NOTIFICATION_CATEGORIES),
      quietHours: {
        enabled: present.has("quietEnabled"), start: quietStart, end: quietEnd,
        utcOffsetMinutes: 360,
      },
    },
    errors,
  };
}

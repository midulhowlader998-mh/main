/** Browser bootstrap: hash routing, persisted locale/theme, and the real
 * auth/dashboard wiring against the API (src/api.js). Rendering lives in
 * app.js (pure, tested); this file owns state and side effects only.
 *
 * Honesty rules enforced here:
 *  - Session state comes only from GET /api/v1/auth/me (+ profile). A 401
 *    means signed out; 501 AUTH_NOT_CONFIGURED / network / timeout mean
 *    "could not check" and are shown as errors — never as signed in or out.
 *  - Form success is claimed only after the server's 2xx answer, and the
 *    notice reflects the server's delivery state (queued / accepted /
 *    not_configured / failed) instead of claiming mail was sent.
 *    "accepted" (resend/recovery) means the request was accepted and the
 *    send outcome is not disclosed, to stay enumeration-safe — it is
 *    neither a "mail was sent" claim nor a "mail not configured" claim.
 *  - Passwords are read from the form, sent once, and never stored or
 *    re-rendered. The session itself is the server's httpOnly cookie.
 * API base: same origin by default (dev server proxies /api, see
 * server.mjs); set <meta name="main-api-base" content="https://api…">
 * for split-origin deploys (API CORS_ORIGINS must allowlist this origin). */
import { renderApp, normalizeTheme, parseRoute, ANONYMOUS } from "./app.js";
import { normalizeLocale } from "./i18n.js";
import {
  createApiClient, errorText, serverFieldError,
  validateLogin, validateMfaChallenge, validateRecovery, validateReset,
} from "./api.js";
import {
  createSubmitGuard, mapRegisterError, registerTermsUsable, validateRegistration,
} from "./register.js";
import {
  KILL_SWITCH_MODULES, canToggleKillSwitch, canViewKillSwitch,
  killSwitchModule, validateKillSwitchToggle,
} from "./kill-switch-page.js";
import {
  canManageTermsAdmin, canViewTermsAdmin,
  validateTermsEffective, validateTermsRegister,
} from "./terms-admin-page.js";
import { canViewOps } from "./ops-page.js";
import {
  PAGE_NAMES, REPUTATION_VISIBILITIES, buildExamAnswers,
  buildNotificationPreferences, validateApiKeyCreate, validateCsat,
  validateListingCreate, validateSearch, validateSiteCreate,
  validateSupportCreate, validateChatGroup, validateChatSend,
  validateCreatorCreate, validateEmployerCreate, validateFeeCollect,
  validateFeeInvoice, validateFeePlan, validateGigCreate, validateGroupCreate,
  validateJobApply, validateOfferingCreate, validateOnboard,
  validatePortfolioCreate, validateProposal, validateTenantCreate,
  validateTopup, validateWalletOpen,
} from "./pages.js";
import { t } from "./i18n.js";
import {
  validateIdentifierInvite, validateInviteRespond, validateMemberInvite,
  validateMemberRole,
} from "./tenant-members.js";
import { REMAINING_FORMS, validateRemainingForm } from "./remaining-pages.js";
import {
  validateDestinationRegister, validateDestinationReject,
  validateDestinationVerify, validateMfaConfirm, validateMfaDisable,
  validateBackupCodes, validatePasswordProof, validatePayout, validateStepUp,
} from "./security-pages.js";

const root = document.getElementById("app");
const store = {
  get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch { /* private mode */ } },
};
let locale = normalizeLocale(store.get("main.locale"));
let theme = normalizeTheme(store.get("main.theme"));
const apiBase = document.querySelector('meta[name="main-api-base"]')?.content ?? "";
const api = createApiClient({ base: apiBase });

let auth = { status: "unknown", me: null, profile: null, profileError: null, emailVerified: null, error: null };
let loginEmailVerified = null; // from the login answer; null = not known
let form = null; // per-route form state; reset on navigation
let sessionCheckSeq = 0;
let verifyState = null; // #/verify landing: checking | success | failed | no-token
let verifyTokenTried = null;
let modulesState = { status: "unknown", records: null, error: null };
let modulesCheckSeq = 0;
let pageState = {}; // Wave 15 pages: per-page {status,data,errors,noticeKey,actionError,busy,walletId,currency}
let pageLoadSeq = 0;
let pageLoadedKey = null; // page+auth identity the data was loaded for
let termsState = null; // #/terms: {status,current,currentError,me,meError,busy,noticeKey,actionError}
let termsLoadSeq = 0;
let registerTermsState = null; // #/register consent: {status,version,placeholder,acceptedVersions,error}
let registerTermsSeq = 0;
let killSwitchState = null; // #/ops/kill-switch: {status,permissions,permissionsError,modules,busy,noticeKey,actionError,formErrors,reasons}
let killSwitchSeq = 0;
let termsAdminState = null; // #/ops/terms: {status,permissions,permissionsError,versions,versionsError,busy,noticeKey,actionError,formErrors,values}
let termsAdminSeq = 0;
let opsState = null; // #/ops: {status,permissions,permissionsError,readiness,readinessError,modules,modulesError}
let opsSeq = 0;
const submitGuard = createSubmitGuard();

function paint({ focusError = false } = {}) {
  document.documentElement.lang = locale === "bn" ? "bn" : "en";
  document.documentElement.dataset.theme = theme;
  root.innerHTML = renderApp({ hash: location.hash, locale, theme, auth, form, verifyState, modulesState, pageState, termsState, registerTermsState, killSwitchState, termsAdminState, opsState });
  if (focusError) root.querySelector("[data-error-summary]")?.focus();
}

function toDisplayError(err) {
  return { message: errorText(locale, err), code: err?.code ?? null };
}

/** Resolve the session from the API. Only a 401 proves "signed out";
 * anything else that fails is an error state with the server's message. */
async function checkSession() {
  const seq = ++sessionCheckSeq;
  auth = { ...auth, status: auth.status === "authenticated" ? "authenticated" : "checking", error: null };
  paint();
  try {
    const me = await api.me();
    if (seq !== sessionCheckSeq) return;
    let profile = null;
    let profileError = null;
    try {
      profile = await api.profile();
    } catch (err) {
      // Session is real even if the profile route is not wired yet;
      // the dashboard shows the session plus this exact failure.
      profileError = toDisplayError(err);
    }
    if (seq !== sessionCheckSeq) return;
    auth = { status: "authenticated", me, profile, profileError, emailVerified: loginEmailVerified, error: null };
  } catch (err) {
    if (seq !== sessionCheckSeq) return;
    auth = err?.status === 401
      ? { ...ANONYMOUS }
      : { status: "error", me: null, profile: null, profileError: null, emailVerified: null, error: toDisplayError(err) };
  }
  paint();
  if (parseRoute(location.hash).name === "kill-switch") void loadKillSwitch();
  if (parseRoute(location.hash).name === "terms-admin") void loadTermsAdmin();
  if (parseRoute(location.hash).name === "ops") void loadOps();
}


/** Terms page data (Wave 23): current version is public; own
 * acceptance status only when signed in. Each fetch fails into its
 * own error slot — a failure claims no version/status. */
async function loadTerms() {
  const seq = ++termsLoadSeq;
  const signedIn = auth.status === "authenticated";
  termsState = { ...termsState, status: "checking",
    currentError: null, meError: null, actionError: null };
  paint();
  const [current, me] = await Promise.all([
    api.termsCurrent().then((data) => ({ data }), (err) => ({ error: toDisplayError(err) })),
    signedIn
      ? api.termsMe().then((data) => ({ data }), (err) => ({ error: toDisplayError(err) }))
      : Promise.resolve({ data: null }),
  ]);
  if (seq !== termsLoadSeq) return;
  termsState = { ...termsState, status: "ready",
    current: current.data ?? null, currentError: current.error ?? null,
    me: me.data ?? null, meError: me.error ?? null };
  paint();
}

/** Registration consent version (Wave 24): read from the server,
 * never a client literal. Failure leaves the consent box disabled
 * with the server's own error and a retry — no assumed version. */
async function loadRegisterTerms() {
  const seq = ++registerTermsSeq;
  registerTermsState = { status: "checking", version: null,
    placeholder: null, acceptedVersions: null, error: null };
  paint();
  try {
    const current = await api.termsCurrent();
    if (seq !== registerTermsSeq) return;
    registerTermsState = { status: "ready", version: current.version,
      placeholder: current.placeholder === true,
      acceptedVersions: Array.isArray(current.acceptedVersions)
        ? current.acceptedVersions : null, error: null };
  } catch (err) {
    if (seq !== registerTermsSeq) return;
    registerTermsState = { status: "error", version: null,
      placeholder: null, acceptedVersions: null, error: toDisplayError(err) };
  }
  paint();
}

/** Kill-switch snapshots, one error slot per module: a refusal on
 * one module never hides or fakes another module's state. */
async function fetchKillSwitchModules() {
  const entries = await Promise.all(KILL_SWITCH_MODULES.map(async (mod) => {
    try {
      return [mod.slug, { snapshot: await api.killSwitchSnapshot(mod.path), error: null }];
    } catch (err) {
      return [mod.slug, { snapshot: null, error: toDisplayError(err) }];
    }
  }));
  return Object.fromEntries(entries);
}

/** Platform kill-switch page data (Wave 24): the gate is the
 * server's effective platform permissions. Without audit.read the
 * snapshots are not fetched at all; without the toggle permission
 * the page renders no controls. */
async function loadKillSwitch() {
  const seq = ++killSwitchSeq;
  if (auth.status !== "authenticated") {
    killSwitchState = null;
    paint();
    return;
  }
  killSwitchState = { status: "checking", permissions: null,
    permissionsError: null, modules: {}, busy: null, noticeKey: null,
    actionError: null, formErrors: {}, reasons: {} };
  paint();
  let permissions;
  try {
    permissions = await api.rbacEffective("platform");
  } catch (err) {
    if (seq !== killSwitchSeq) return;
    killSwitchState = { ...killSwitchState, status: "ready",
      permissionsError: toDisplayError(err) };
    paint();
    return;
  }
  if (seq !== killSwitchSeq) return;
  const modules = canViewKillSwitch(permissions)
    ? await fetchKillSwitchModules() : {};
  if (seq !== killSwitchSeq) return;
  killSwitchState = { ...killSwitchState, status: "ready",
    permissions, modules };
  paint();
}

/** Terms admin page data (Wave 26): platform gate first; the
 * version list is fetched only with platform.audit.read. Without
 * it nothing is fetched and no state is claimed. */
async function loadTermsAdmin() {
  const seq = ++termsAdminSeq;
  if (auth.status !== "authenticated") {
    termsAdminState = null;
    paint();
    return;
  }
  termsAdminState = { status: "checking", permissions: null,
    permissionsError: null, versions: null, versionsError: null,
    busy: null, noticeKey: null, actionError: null, formErrors: {},
    values: {} };
  paint();
  let permissions;
  try {
    permissions = await api.rbacEffective("platform");
  } catch (err) {
    if (seq !== termsAdminSeq) return;
    termsAdminState = { ...termsAdminState, status: "ready",
      permissionsError: toDisplayError(err) };
    paint();
    return;
  }
  if (seq !== termsAdminSeq) return;
  if (!canViewTermsAdmin(permissions)) {
    termsAdminState = { ...termsAdminState, status: "ready", permissions };
    paint();
    return;
  }
  const versions = await api.termsVersions()
    .then((data) => ({ data }), (err) => ({ error: toDisplayError(err) }));
  if (seq !== termsAdminSeq) return;
  termsAdminState = { ...termsAdminState, status: "ready", permissions,
    versions: versions.data ?? null,
    versionsError: versions.error ?? null };
  paint();
}

/** Platform ops summary data (Wave 28): platform gate first;
 * readiness + module detail are fetched only with
 * platform.audit.read (the server only sends detail to that
 * caller — SEC-19), each into its own error slot so one failing
 * answer never hides or fakes the other. */
async function loadOps() {
  const seq = ++opsSeq;
  if (auth.status !== "authenticated") {
    opsState = null;
    paint();
    return;
  }
  opsState = { status: "checking", permissions: null,
    permissionsError: null, readiness: null, readinessError: null,
    modules: null, modulesError: null };
  paint();
  let permissions;
  try {
    permissions = await api.rbacEffective("platform");
  } catch (err) {
    if (seq !== opsSeq) return;
    opsState = { ...opsState, status: "ready",
      permissionsError: toDisplayError(err) };
    paint();
    return;
  }
  if (seq !== opsSeq) return;
  if (!canViewOps(permissions)) {
    opsState = { ...opsState, status: "ready", permissions };
    paint();
    return;
  }
  const [readiness, modules] = await Promise.all([
    api.readiness().then((data) => ({ data }),
      (err) => ({ error: toDisplayError(err) })),
    api.modules().then((data) => ({ data }),
      (err) => ({ error: toDisplayError(err) })),
  ]);
  if (seq !== opsSeq) return;
  opsState = { ...opsState, status: "ready", permissions,
    readiness: readiness.data ?? null,
    readinessError: readiness.error ?? null,
    modules: modules.data ?? null,
    modulesError: modules.error ?? null };
  paint();
}

/** Wave 15 page data: each section fetched independently so one
 * failing endpoint shows its own error and never hides the sections
 * that did load (or fakes them empty). Learning/wallet need a
 * session; shop/community public lists load signed out, personal
 * sections only when authenticated. */
async function loadPage(name, { force = false } = {}) {
  if (!PAGE_NAMES.includes(name)) return;
  const signedIn = auth.status === "authenticated";
  // Tenant context is part of the identity: switching institution
  // must never serve the previous tenant's cached page data.
  const key = `${name}:${signedIn ? `${auth.me?.accountId ?? "in"}:${auth.me?.tenantId ?? "none"}` : auth.status}`;
  if (!force && pageLoadedKey === key && pageState[name]?.status === "ready") return;
  if (["learning", "wallet", "security", "tenants", "institution", "exam", "fees", "chat",
      "support", "notifications",
      // Wave 18: no public sections on these pages.
      "attendance", "admission", "language", "ads", "automation",
      "analytics", "domains", "files", "audit", "sso", "billing",
      "payments", "rbac"].includes(name) && !signedIn) {
    pageState = { ...pageState, [name]: { status: "ready", data: {}, errors: {} } };
    pageLoadedKey = key;
    paint();
    return;
  }
  const seq = ++pageLoadSeq;
  const prev = pageState[name] ?? {};
  pageState = { ...pageState, [name]: { ...prev, status: "checking", errors: {} } };
  paint();
  const jobs = {
    learning: [["courses", () => api.learningCourses()],
      ["enrollments", () => api.learningMyEnrollments()],
      ["paths", () => api.learningPaths()],
      ["srs", () => api.learningSrsDue()]],
    // Wave 22: payout destinations + the platform gate that decides
    // whether ops verify/reject controls may be offered at all.
    wallet: [["destinations", () => api.walletPayoutDestinations()],
      ["platformPermissions", () => api.rbacEffective("platform")]],
    security: [["mfaStatus", () => api.mfaStatus()]],
    shop: [["products", () => api.shopProducts()], ["shops", () => api.shopShops()],
      ...(signedIn ? [["orders", () => api.shopMyOrders()],
        ["entitlements", () => api.shopMyEntitlements()]] : [])],
    community: [["groups", () => api.communityGroups()],
      ...(signedIn ? [["myGroups", () => api.communityMyGroups()]] : []),
      ...(prev.groupId ? [["posts", () => api.communityPosts(prev.groupId)],
        ["questions", () => api.communityQuestions(prev.groupId)]] : [])],
    // Wave 25: member management is scoped to the bound tenant
    // context; without one only the tenant list (and the invite
    // respond form, which needs no context) is offered.
    tenants: [["tenants", () => api.tenants()],
      // Wave 26: my invites need no tenant context (the invitee is
      // not a member yet), so they load for every signed-in account.
      ["myInvites", () => api.tenantMyInvites()],
      ...(auth.me?.tenantId
        ? [["members", () => api.tenantMembers(auth.me.tenantId)],
           ["invites", () => api.tenantInvites(auth.me.tenantId)]]
        : [])],
    institution: [["summary", () => api.institutionSummary()],
      ["classes", () => api.institutionClasses()],
      ["subjects", () => api.institutionSubjects()],
      ["terms", () => api.institutionTerms()]],
    exam: [["exams", () => api.exams()]],
    fees: [["plans", () => api.feesPlans()], ["invoices", () => api.feesInvoices()],
      ["collections", () => api.feesCollections()], ["summary", () => api.feesSummary()]],
    creator: [["creators", () => api.creatorCreators()], ["contents", () => api.creatorContents()],
      ...(signedIn ? [["following", () => api.creatorFollowing()]] : [])],
    freelance: [["gigs", () => api.freelanceGigs()],
      ...(signedIn ? [["myGigs", () => api.freelanceMyGigs()],
        ["myProposals", () => api.freelanceMyProposals()],
        ["myContracts", () => api.freelanceMyContracts()]] : [])],
    jobs: [["board", () => api.jobsBoard()], ["employers", () => api.jobsEmployers()],
      ...(signedIn ? [["myApplications", () => api.jobsMyApplications()],
        ["saved", () => api.jobsSaved()]] : [])],
    booking: [["offerings", () => api.bookingOfferings()],
      ...(prev.offeringId ? [["slots", () => api.bookingSlots(prev.offeringId)]] : []),
      ...(signedIn ? [["myOfferings", () => api.bookingMyOfferings()],
        ["myBookings", () => api.bookingMyBookings()]] : [])],
    portfolio: [["public", () => api.portfolioPublic()],
      ...(signedIn ? [["mine", () => api.portfolioMine()]] : [])],
    chat: [["conversations", () => api.chatConversations()],
      ...(prev.conversationId
        ? [["messages", () => api.chatMessages(prev.conversationId)]] : [])],
    "site-builder": [["templates", () => api.siteTemplates()],
      ...(signedIn ? [["mySites", () => api.siteMySites()]] : [])],
    developer: [["listings", () => api.developerListings()],
      ...(signedIn ? [["me", () => api.developerMe()],
        ["myListings", () => api.developerMyListings()],
        ["apiKeys", () => api.developerApiKeys()]] : [])],
    search: [],
    reputation: signedIn ? [["score", () => api.reputationMyScore()],
      ["badges", () => api.reputationMyBadges()],
      ["privacy", () => api.reputationMyPrivacy()],
      ["disputes", () => api.reputationMyDisputes()]] : [],
    support: [["tickets", () => api.supportTickets()]],
    notifications: [["inbox", () => api.notificationsInbox()],
      ["preferences", () => api.notificationsPreferences()]],
    // Wave 18 Dev4: remaining pages. Public sections (books/courses
    // catalogs, miniapps store/scopes, earning listings, ai status)
    // load signed out; personal sections only when authenticated.
    attendance: [["routines", () => api.attendanceRoutines()],
      ["sessions", () => api.attendanceSessions()],
      ["leave", () => api.attendanceLeave()]],
    admission: [["cycles", () => api.admissionCycles()]],
    books: [["catalog", () => api.booksCatalog()],
      ...(signedIn ? [["library", () => api.booksLibrary()],
        ["continueReading", () => api.booksContinue()],
        ["bookmarks", () => api.booksBookmarks()],
        ["entitlements", () => api.booksEntitlements()]] : [])],
    courses: [["catalog", () => api.coursesCatalog()],
      ...(signedIn ? [["mine", () => api.coursesMine()],
        ["enrolments", () => api.coursesMyEnrolments()]] : [])],
    language: [["enrollments", () => api.languageEnrollments()],
      ["vocab", () => api.languageVocab()],
      ["frames", () => api.languageFrames()],
      ...(prev.languageCode ? [["due", () => api.languageDue(prev.languageCode)],
        ["progress", () => api.languageProgress(prev.languageCode)]] : [])],
    ai: [["status", () => api.aiStatus()],
      ...(signedIn ? [["usage", () => api.aiUsage()]] : [])],
    ads: [["advertisers", () => api.adsAdvertisers()],
      ...(prev.advertiserId ? [["campaigns", () => api.adsCampaigns(prev.advertiserId)]] : [])],
    automation: [["catalogue", () => api.automationCatalogue()],
      ["workflows", () => api.automationWorkflows()],
      ["runs", () => api.automationRuns()],
      ["templates", () => api.automationTemplates()],
      ["stats", () => api.automationStats()]],
    analytics: [["summary", () => api.analyticsSummary()],
      ["count", () => api.analyticsCount()],
      ["timeseries", () => api.analyticsTimeseries()]],
    domains: [["slug", () => api.domainsSlug()],
      ["custom", () => api.domainsCustom()]],
    files: [["files", () => api.filesList()],
      ["quota", () => api.filesQuota()]],
    audit: [["entries", () => api.auditEntries()],
      ["head", () => api.auditHead()],
      ["verify", () => api.auditVerify()]],
    miniapps: [["store", () => api.miniappsStore()],
      ["scopes", () => api.miniappsScopes()],
      ...(signedIn ? [["installs", () => api.miniappsInstalls()],
        ["myApps", () => api.miniappsMyApps()]] : [])],
    sso: [["clients", () => api.ssoClients()],
      ["consents", () => api.ssoConsents()]],
    billing: [["prices", () => api.billingPrices()],
      ["invoices", () => api.billingInvoices()]],
    payments: [["providers", () => api.paymentsProviders()],
      ["payments", () => api.paymentsList()],
      ...(prev.refundPaymentId
        ? [["refunds", () => api.paymentsRefunds(prev.refundPaymentId)]] : [])],
    earning: [["listings", () => api.earningListings()],
      ...(signedIn ? [["balance", () => api.earningBalance()],
        ["myListings", () => api.earningMyListings()],
        ["myOrders", () => api.earningMyOrders()],
        ["ledger", () => api.earningLedger()],
        ["payouts", () => api.earningPayouts()],
        ["affiliate", () => api.earningAffiliate()]] : [])],
    rbac: [["effective", () => api.rbacEffective()],
      ["matrix", () => api.rbacMatrix()],
      ["assignments", () => api.rbacAssignments()],
      ["customRoles", () => api.rbacCustomRoles()]],
  }[name] ?? [];
  const data = { ...(prev.data ?? {}) };
  const errors = {};
  await Promise.all(jobs.map(async ([section, run]) => {
    try { data[section] = await run(); }
    catch (err) { errors[section] = toDisplayError(err); delete data[section]; }
  }));
  if (name === "wallet" && (prev.walletId || store.get("main.walletId"))) {
    const walletId = prev.walletId ?? store.get("main.walletId");
    await loadWalletDetail(walletId, data, errors);
    if (seq !== pageLoadSeq) return;
    pageState = { ...pageState, wallet: { ...pageState.wallet, walletId } };
  }
  if (name === "notifications" && data.inbox) data.inboxItems = data.inbox.items;
  if (seq !== pageLoadSeq) return;
  pageLoadedKey = key;
  pageState = { ...pageState, [name]: {
    ...pageState[name], status: "ready", data, errors,
  } };
  paint();
}

async function loadWalletDetail(walletId, data, errors) {
  const jobs = [["balance", () => api.walletBalance(walletId)],
    ["points", () => api.walletPoints(walletId)],
    ["limits", () => api.walletLimits(walletId)],
    ["statement", () => api.walletStatement(walletId)]];
  await Promise.all(jobs.map(async ([section, run]) => {
    try { data[section] = await run(); }
    catch (err) { errors[section] = toDisplayError(err); delete data[section]; }
  }));
}

const newIdempotencyKey = () => (globalThis.crypto?.randomUUID
  ? globalThis.crypto.randomUUID() : `web-${Date.now()}-${Math.random().toString(36).slice(2)}`);

/** Page write action: busy state, server error shown verbatim on
 * failure, notice + fresh reload only after the server's 2xx. */
async function pageAction(name, busyKey, run, noticeKey) {
  if (pageState[name]?.busy) return;
  pageState = { ...pageState, [name]: { ...pageState[name], busy: busyKey, actionError: null, noticeKey: null } };
  paint();
  try {
    await run();
    pageState = { ...pageState, [name]: { ...pageState[name], busy: null, noticeKey: noticeKey ?? null } };
    paint();
    await loadPage(name, { force: true });
    pageState = { ...pageState, [name]: { ...pageState[name], noticeKey: noticeKey ?? null } };
    paint();
  } catch (err) {
    pageState = { ...pageState, [name]: {
      ...pageState[name], busy: null, actionError: toDisplayError(err),
    } };
    paint({ focusError: true });
  }
}

/** Wave 22 money write (destination register / payout): like
 * pageAction, but a STEP_UP_REQUIRED answer opens the step-up prompt
 * and holds the (non-secret) request in memory so a successful
 * step-up retries it exactly once. Every other refusal — e.g.
 * DESTINATION_NOT_VERIFIED for a pending destination — is shown
 * verbatim as the server's honest answer. */
async function walletMoneyAction(busyKey, run, noticeKey, pending) {
  if (pageState.wallet?.busy) return false;
  pageState = { ...pageState, wallet: { ...pageState.wallet, busy: busyKey, actionError: null, noticeKey: null } };
  paint();
  try {
    await run();
    pageState = { ...pageState, wallet: { ...pageState.wallet, busy: null,
      stepUpNeeded: false, pendingDestination: null, pendingPayout: null, noticeKey } };
    paint();
    await loadPage("wallet", { force: true });
    pageState = { ...pageState, wallet: { ...pageState.wallet, noticeKey } };
    paint();
    return true;
  } catch (err) {
    const stepUpNeeded = err?.code === "STEP_UP_REQUIRED";
    pageState = { ...pageState, wallet: { ...pageState.wallet, busy: null,
      actionError: toDisplayError(err),
      ...(stepUpNeeded ? {
        stepUpNeeded: true,
        pendingDestination: pending?.kind === "destination" ? pending.values : null,
        pendingPayout: pending?.kind === "payout" ? pending.values : null,
      } : {}) } };
    paint({ focusError: true });
    return false;
  }
}

/** Wallet step-up submit: one proof to POST /auth/step-up; on the
 * server's confirmation, retry the held destination/payout request
 * once. A failed proof shows the server error and keeps the held
 * request so the user can try another proof. */
async function submitWalletStepUp(raw) {
  const { values, errors } = validateStepUp(raw);
  if (Object.keys(errors).length) {
    pageState = { ...pageState, wallet: { ...pageState.wallet,
      actionError: { message: t(locale, Object.values(errors)[0]), code: null } } };
    paint({ focusError: true });
    return;
  }
  if (pageState.wallet?.busy) return;
  pageState = { ...pageState, wallet: { ...pageState.wallet, busy: "wallet-step-up", actionError: null, noticeKey: null } };
  paint();
  let result;
  try {
    result = await api.stepUp(values);
  } catch (err) {
    pageState = { ...pageState, wallet: { ...pageState.wallet, busy: null,
      actionError: toDisplayError(err) } };
    paint({ focusError: true });
    return;
  }
  const pendingDestination = pageState.wallet?.pendingDestination ?? null;
  const pendingPayout = pageState.wallet?.pendingPayout ?? null;
  pageState = { ...pageState, wallet: { ...pageState.wallet, busy: null,
    stepUpNeeded: false,
    stepUp: { method: result?.method ?? null, stepUpVerifiedAt: result?.stepUpVerifiedAt ?? null },
    noticeKey: "security.stepUpDone" } };
  paint();
  if (pendingDestination) {
    await walletMoneyAction("wallet-destination-register",
      () => api.walletRegisterPayoutDestination(pendingDestination),
      "wallet.destRegistered", { kind: "destination", values: pendingDestination });
  } else if (pendingPayout) {
    const walletId = pageState.wallet?.walletId ?? store.get("main.walletId");
    if (walletId) {
      await walletMoneyAction("wallet-payout",
        () => api.walletRequestPayout(walletId, pendingPayout.amountMinor,
          pendingPayout.destinationRef, newIdempotencyKey()),
        "wallet.payoutRequested", { kind: "payout", values: pendingPayout });
    }
  }
}

async function submitPageForm(kind, formEl, submitter = null) {
  // The clicked submit button (preview vs onboard intent) is only in
  // FormData when the submitter is passed explicitly.
  const raw = Object.fromEntries(new FormData(formEl, submitter ?? undefined).entries());
  if (kind === "kill-switch-toggle") {
    const mod = killSwitchModule(formEl.dataset.module);
    const flag = formEl.dataset.flag;
    const enabled = formEl.dataset.enabled === "true";
    if (!mod || !flag || killSwitchState?.busy) return;
    const key = `${mod.slug}:${flag}`;
    const { values, errors } = validateKillSwitchToggle(raw);
    if (Object.keys(errors).length) {
      // Reason is mandatory: nothing is sent, the typed text is kept.
      killSwitchState = { ...killSwitchState,
        formErrors: { ...killSwitchState.formErrors, [key]: errors.reason },
        reasons: { ...killSwitchState.reasons, [key]: raw.reason ?? "" } };
      paint();
      return;
    }
    if (!canToggleKillSwitch(killSwitchState?.permissions)) {
      // Gate re-checked at submit: no toggle permission, no request.
      killSwitchState = { ...killSwitchState,
        actionError: { message: t(locale, "ks.noPermission"), code: null } };
      paint({ focusError: true });
      return;
    }
    killSwitchState = { ...killSwitchState, busy: key, actionError: null,
      noticeKey: null,
      formErrors: { ...killSwitchState.formErrors, [key]: undefined },
      reasons: { ...killSwitchState.reasons, [key]: values.reason } };
    paint();
    try {
      await api.killSwitchToggle(mod.path,
        { flag, enabled, reason: values.reason, field: mod.field });
    } catch (err) {
      // Server refusal verbatim; the flag is not flipped locally.
      killSwitchState = { ...killSwitchState, busy: null,
        actionError: toDisplayError(err) };
      paint({ focusError: true });
      return;
    }
    // Success is claimed only after the server's 2xx, and the state
    // shown afterwards is re-read from the server.
    const modules = canViewKillSwitch(killSwitchState.permissions)
      ? await fetchKillSwitchModules() : killSwitchState.modules;
    killSwitchState = { ...killSwitchState, busy: null, modules,
      noticeKey: "ks.done",
      reasons: { ...killSwitchState.reasons, [key]: "" } };
    paint();
    return;
  }
  if (kind === "terms-accept") {
    // Accept exactly the version the server last reported as current
    // for this account; success is claimed only on its 2xx, then the
    // status is re-read from the server.
    const version = termsState?.me?.currentVersion;
    if (!version || termsState?.busy) return;
    termsState = { ...termsState, busy: "terms-accept", actionError: null, noticeKey: null };
    paint();
    try {
      await api.termsAccept(version);
      termsState = { ...termsState, busy: null, noticeKey: "terms.acceptDone" };
      paint();
      await loadTerms();
      termsState = { ...termsState, noticeKey: "terms.acceptDone" };
      paint();
    } catch (err) {
      termsState = { ...termsState, busy: null, actionError: toDisplayError(err) };
      paint({ focusError: true });
    }
    return;
  }
  if (kind === "terms-admin-register" || kind === "terms-admin-effective") {
    // Wave 26 terms admin: gate re-checked at submit; success is
    // claimed only on the server's 2xx, then the list is re-read.
    // The terms content is sent once and never kept in state.
    if (termsAdminState?.busy) return;
    if (!canManageTermsAdmin(termsAdminState?.permissions)) {
      termsAdminState = { ...termsAdminState,
        actionError: { message: t(locale, "tadmin.noPermission"), code: null } };
      paint({ focusError: true });
      return;
    }
    const version = kind === "terms-admin-effective"
      ? formEl.dataset.version : null;
    const { values, errors } = kind === "terms-admin-register"
      ? validateTermsRegister(raw) : validateTermsEffective(raw);
    const key = kind === "terms-admin-register"
      ? "register" : `effective:${version}`;
    if (Object.keys(errors).length) {
      termsAdminState = { ...termsAdminState,
        formErrors: { ...termsAdminState.formErrors, [key]: errors },
        values: kind === "terms-admin-register"
          ? { version: values.version, contentRef: values.contentRef,
              contentHash: values.contentHash,
              effectiveFrom: values.effectiveFrom ?? "" }
          : termsAdminState.values };
      paint();
      return;
    }
    termsAdminState = { ...termsAdminState, busy: key,
      actionError: null, noticeKey: null,
      formErrors: { ...termsAdminState.formErrors, [key]: undefined } };
    paint();
    try {
      if (kind === "terms-admin-register") {
        await api.termsRegisterVersion(values);
      } else {
        await api.termsMakeEffective(version, values);
      }
      const noticeKey = kind === "terms-admin-register"
        ? "tadmin.registered" : "tadmin.effectiveDone";
      termsAdminState = { ...termsAdminState, busy: null, noticeKey,
        values: {} };
      paint();
      await loadTermsAdmin();
      termsAdminState = { ...termsAdminState, noticeKey };
      paint();
    } catch (err) {
      termsAdminState = { ...termsAdminState, busy: null,
        actionError: toDisplayError(err),
        values: kind === "terms-admin-register"
          ? { version: values.version, contentRef: values.contentRef,
              contentHash: values.contentHash,
              effectiveFrom: values.effectiveFrom ?? "" }
          : termsAdminState.values };
      paint({ focusError: true });
    }
    return;
  }
  if (kind === "wallet-open") {
    const { values, errors } = validateWalletOpen(raw);
    if (Object.keys(errors).length) {
      pageState = { ...pageState, wallet: { ...pageState.wallet,
        actionError: { message: t(locale, "wallet.currency"), code: null } } };
      paint({ focusError: true });
      return;
    }
    await pageAction("wallet", "wallet-open", async () => {
      const wallet = await api.walletOpen(values.currency);
      const walletId = wallet?.id;
      if (walletId) store.set("main.walletId", walletId);
      pageState = { ...pageState, wallet: { ...pageState.wallet,
        currency: values.currency, walletId: walletId ?? null,
        data: { ...(pageState.wallet?.data ?? {}), wallet } } };
    }, "wallet.opened");
    return;
  }
  if (kind === "wallet-load") {
    const walletId = String(raw.walletId ?? "").trim();
    if (!walletId) return;
    store.set("main.walletId", walletId);
    pageState = { ...pageState, wallet: { ...pageState.wallet, walletId,
      data: { ...(pageState.wallet?.data ?? {}), wallet: null } } };
    await loadPage("wallet", { force: true });
    return;
  }
  if (kind === "wallet-topup") {
    const { values, errors } = validateTopup(raw);
    const walletId = pageState.wallet?.walletId ?? store.get("main.walletId");
    if (Object.keys(errors).length || !walletId) {
      pageState = { ...pageState, wallet: { ...pageState.wallet,
        actionError: { message: t(locale, "wallet.amountMinor"), code: null } } };
      paint({ focusError: true });
      return;
    }
    await pageAction("wallet", "wallet-topup",
      () => api.walletTopup(walletId, values.amountMinor, newIdempotencyKey()),
      "wallet.topupCreated");
    return;
  }
  if (kind === "community-create") {
    const { values, errors } = validateGroupCreate(raw);
    if (Object.keys(errors).length) {
      pageState = { ...pageState, community: { ...pageState.community,
        actionError: { message: t(locale, "community.groupName"), code: null } } };
      paint({ focusError: true });
      return;
    }
    await pageAction("community", "community-create",
      () => api.communityCreateGroup(values), "community.created");
    return;
  }
  const invalid = (page, key) => {
    pageState = { ...pageState, [page]: { ...pageState[page],
      actionError: { message: t(locale, key), code: null } } };
    paint({ focusError: true });
  };
  // ---- Wave 22: security settings + payout destinations ----
  // Passwords/codes are read from the form, sent once, never kept in
  // page state. The enroll secret and fresh backup codes are the one
  // exception: memory-only, shown once, cleared on navigation away.
  if (kind === "security-mfa-enroll") {
    const { values, errors } = validatePasswordProof(raw);
    if (Object.keys(errors).length) { invalid("security", Object.values(errors)[0]); return; }
    await pageAction("security", kind, async () => {
      const enrollment = await api.mfaEnroll(values.password);
      pageState = { ...pageState, security: { ...pageState.security,
        enrollment: typeof enrollment?.secret === "string"
          ? { secret: enrollment.secret,
              otpauthUri: typeof enrollment.otpauthUri === "string" ? enrollment.otpauthUri : null }
          : null } };
    }, "security.mfaEnrolled");
    return;
  }
  if (kind === "security-mfa-confirm") {
    const { values, errors } = validateMfaConfirm(raw);
    if (Object.keys(errors).length) { invalid("security", Object.values(errors)[0]); return; }
    await pageAction("security", kind, async () => {
      await api.mfaConfirm(values.code);
      pageState = { ...pageState, security: { ...pageState.security, enrollment: null } };
    }, "security.mfaConfirmed");
    return;
  }
  if (kind === "security-mfa-disable") {
    const { values, errors } = validateMfaDisable(raw);
    if (Object.keys(errors).length) { invalid("security", Object.values(errors)[0]); return; }
    await pageAction("security", kind, async () => {
      await api.mfaDisable(values.password, values.code);
      pageState = { ...pageState, security: { ...pageState.security, enrollment: null } };
    }, "security.mfaDisabledNotice");
    return;
  }
  if (kind === "security-backup-codes") {
    const { values, errors } = validateBackupCodes(raw);
    if (Object.keys(errors).length) { invalid("security", Object.values(errors)[0]); return; }
    await pageAction("security", kind, async () => {
      const codes = await api.issueBackupCodes(values.password, values.factor);
      pageState = { ...pageState, security: { ...pageState.security,
        freshBackupCodes: codes.filter((c) => typeof c === "string") } };
    }, "security.backupRegenerated");
    return;
  }
  if (kind === "security-step-up") {
    const { values, errors } = validateStepUp(raw);
    if (Object.keys(errors).length) { invalid("security", Object.values(errors)[0]); return; }
    await pageAction("security", kind, async () => {
      const result = await api.stepUp(values);
      pageState = { ...pageState, security: { ...pageState.security,
        stepUpNeeded: false,
        stepUp: { method: result?.method ?? null,
          stepUpVerifiedAt: result?.stepUpVerifiedAt ?? null } } };
    }, "security.stepUpDone");
    return;
  }
  if (kind === "wallet-step-up") {
    await submitWalletStepUp(raw);
    return;
  }
  if (kind === "wallet-destination-register") {
    const { values, errors } = validateDestinationRegister(raw);
    if (Object.keys(errors).length) { invalid("wallet", Object.values(errors)[0]); return; }
    await walletMoneyAction(kind,
      () => api.walletRegisterPayoutDestination(values),
      "wallet.destRegistered", { kind: "destination", values });
    return;
  }
  if (kind === "wallet-destination-verify" || kind === "wallet-destination-reject") {
    const destinationId = formEl.dataset.destinationId;
    const validate = kind === "wallet-destination-verify"
      ? validateDestinationVerify : validateDestinationReject;
    const { values, errors } = validate(raw);
    if (!destinationId || Object.keys(errors).length) {
      invalid("wallet", Object.values(errors)[0] ?? "wallet.destRef");
      return;
    }
    await pageAction("wallet",
      `${kind === "wallet-destination-verify" ? "destination-verify" : "destination-reject"}:${destinationId}`,
      () => (kind === "wallet-destination-verify"
        ? api.walletVerifyPayoutDestination(destinationId, values.verificationRef)
        : api.walletRejectPayoutDestination(destinationId, values.reason)),
      kind === "wallet-destination-verify" ? "wallet.destVerifiedNotice" : "wallet.destRejectedNotice");
    return;
  }
  if (kind === "wallet-payout") {
    const { values, errors } = validatePayout(raw);
    const walletId = pageState.wallet?.walletId ?? store.get("main.walletId");
    if (Object.keys(errors).length || !walletId) {
      invalid("wallet", Object.values(errors)[0] ?? "wallet.id");
      return;
    }
    await walletMoneyAction(kind,
      () => api.walletRequestPayout(walletId, values.amountMinor,
        values.destinationRef, newIdempotencyKey()),
      "wallet.payoutRequested", { kind: "payout", values });
    return;
  }
  if (kind === "tenant-create") {
    const { values, errors } = validateTenantCreate(raw);
    if (Object.keys(errors).length) { invalid("tenants", Object.values(errors)[0]); return; }
    await tenantBoundAction("tenant-create",
      () => api.tenantCreate({ ...values, locale }), "tenants.created");
    return;
  }
  // Wave 25 tenant members: the tenant id comes only from the
  // session's bound context (auth.me.tenantId) into the route path;
  // it is never read from the form and never sent in a body.
  if (kind === "tenant-member-invite" || kind === "tenant-member-role"
      || kind === "tenant-member-invite-identifier") {
    const tenantId = auth.me?.tenantId;
    if (!tenantId) { invalid("tenants", "members.pickFirst"); return; }
    if (kind === "tenant-member-invite-identifier") {
      // Wave 27: uniform 202 — the success note must not claim the
      // account exists or an invite was created (members.
      // invitedByIdentifier says exactly that).
      const { values, errors } = validateIdentifierInvite(raw);
      if (Object.keys(errors).length) { invalid("tenants", Object.values(errors)[0]); return; }
      await pageAction("tenants", "member-invite-identifier",
        () => api.tenantInviteByIdentifier(tenantId, values),
        "members.invitedByIdentifier");
    } else if (kind === "tenant-member-invite") {
      const { values, errors } = validateMemberInvite(raw);
      if (Object.keys(errors).length) { invalid("tenants", Object.values(errors)[0]); return; }
      await pageAction("tenants", "member-invite",
        () => api.tenantInviteMember(tenantId, values), "members.invited");
    } else {
      const accountId = formEl.dataset.accountId;
      const { values, errors } = validateMemberRole(raw);
      if (!accountId || Object.keys(errors).length) {
        invalid("tenants", Object.values(errors)[0] ?? "members.accountId"); return;
      }
      await pageAction("tenants", `member-role:${accountId}`,
        () => api.tenantChangeMemberRole(tenantId, accountId, values.role),
        "members.roleChanged");
    }
    return;
  }
  if (kind === "tenant-invite-respond") {
    const { values, errors } = validateInviteRespond(raw);
    if (Object.keys(errors).length) { invalid("tenants", Object.values(errors)[0]); return; }
    await pageAction("tenants", `invite-${values.intent}`,
      () => (values.intent === "accept"
        ? api.tenantAcceptInvite(values.inviteId)
        : api.tenantDeclineInvite(values.inviteId)),
      values.intent === "accept" ? "members.accepted" : "members.declined");
    return;
  }
  if (kind === "institution-onboard") {
    const { values, errors } = validateOnboard(raw);
    if (Object.keys(errors).length) { invalid("institution", Object.values(errors)[0]); return; }
    if (raw.intent === "preview") {
      await pageAction("institution", "institution-preview", async () => {
        const preview = await api.institutionPreview({ ...values, locale });
        pageState = { ...pageState, institution: { ...pageState.institution, preview } };
      }, "institution.previewResult");
    } else {
      await pageAction("institution", "institution-onboard",
        () => api.institutionOnboard({ ...values, locale }, newIdempotencyKey()),
        "institution.onboarded");
    }
    return;
  }
  if (kind === "institution-add-class") {
    const code = String(raw.code ?? "").trim();
    const nameEn = String(raw.nameEn ?? "").trim();
    const nameBn = String(raw.nameBn ?? "").trim();
    if (!code || !nameEn) { invalid("institution", "institution.classCode"); return; }
    await pageAction("institution", "institution-add-class",
      () => api.institutionAddClass({ code, nameEn, ...(nameBn ? { nameBn } : {}) }),
      "institution.classAdded");
    return;
  }
  if (kind === "exam-submit") {
    const attemptId = formEl.dataset.attemptId;
    const questions = pageState.exam?.attemptExam?.questions ?? [];
    const answers = buildExamAnswers([...new FormData(formEl).entries()], questions);
    await pageAction("exam", "exam-submit", async () => {
      const res = await api.examSubmitAttempt(attemptId, answers, newIdempotencyKey());
      // The submit answer carries a computed result, but student
      // results are publication-gated server-side; do not display it
      // here. The result form below asks the server, which decides.
      pageState = { ...pageState, exam: { ...pageState.exam,
        attempt: res?.attempt ?? { id: attemptId, status: "submitted" },
        result: null, resultAttemptId: attemptId } };
    }, "exam.submitted");
    return;
  }
  if (kind === "exam-result") {
    const attemptId = String(raw.attemptId ?? "").trim();
    if (!attemptId) { invalid("exam", "exam.attemptId"); return; }
    pageState = { ...pageState, exam: { ...pageState.exam, busy: "exam-result",
      result: null, resultError: null, resultAttemptId: attemptId } };
    paint();
    try {
      const result = await api.examResult(attemptId);
      pageState = { ...pageState, exam: { ...pageState.exam, busy: null, result } };
    } catch (err) {
      pageState = { ...pageState, exam: { ...pageState.exam, busy: null,
        resultError: toDisplayError(err) } };
    }
    paint();
    return;
  }
  if (kind === "fees-plan") {
    const { values, errors } = validateFeePlan(raw);
    if (Object.keys(errors).length) { invalid("fees", Object.values(errors)[0]); return; }
    await pageAction("fees", "fees-plan",
      () => api.feesCreatePlan(values, newIdempotencyKey()), "fees.planCreated");
    return;
  }
  if (kind === "fees-invoice") {
    const { values, errors } = validateFeeInvoice(raw);
    if (Object.keys(errors).length) { invalid("fees", Object.values(errors)[0]); return; }
    await pageAction("fees", "fees-invoice",
      () => api.feesCreateInvoice(values, newIdempotencyKey()), "fees.invoiceCreated");
    return;
  }
  if (kind === "fees-collect") {
    const { values, errors } = validateFeeCollect(raw);
    if (Object.keys(errors).length) { invalid("fees", Object.values(errors)[0]); return; }
    const { invoiceId, ...payload } = values;
    await pageAction("fees", "fees-collect",
      () => api.feesRecordCollection(invoiceId, payload, newIdempotencyKey()),
      "fees.recorded");
    return;
  }
  if (kind === "site-create") {
    const { values, errors } = validateSiteCreate(raw);
    if (Object.keys(errors).length) { invalid("site-builder", Object.values(errors)[0]); return; }
    await pageAction("site-builder", "site-create",
      () => api.siteCreate({ ...values, locale }), "site-builder.created");
    return;
  }
  if (kind === "developer-listing") {
    const { values, errors } = validateListingCreate(raw);
    if (Object.keys(errors).length) { invalid("developer", Object.values(errors)[0]); return; }
    await pageAction("developer", "developer-listing",
      () => api.developerCreateListing(values), "developer.created");
    return;
  }
  if (kind === "developer-api-key") {
    const { values, errors } = validateApiKeyCreate(raw);
    if (Object.keys(errors).length) { invalid("developer", Object.values(errors)[0]); return; }
    await pageAction("developer", "developer-api-key", async () => {
      const created = await api.developerCreateApiKey(values.scopes);
      // Raw key: memory-only page state, shown once, never stored.
      pageState = { ...pageState, developer: { ...pageState.developer,
        freshApiKey: typeof created?.key === "string" ? created.key : null } };
    }, "developer.keyCreated");
    // pageAction reloads the page data; restore the one-time key after.
    return;
  }
  if (kind === "search-run") {
    const { values, errors } = validateSearch(raw);
    if (Object.keys(errors).length) { invalid("search", Object.values(errors)[0]); return; }
    const signedIn = auth.status === "authenticated";
    pageState = { ...pageState, search: { ...pageState.search, busy: "search-run",
      query: values.query, mode: values.mode, sort: values.sort,
      results: null, suggestions: null, searchError: null, actionError: null } };
    paint();
    try {
      const [results, suggestions] = await Promise.all([
        api.searchRun(values, signedIn),
        api.searchSuggest(values.query, signedIn).catch(() => null),
      ]);
      pageState = { ...pageState, search: { ...pageState.search, busy: null,
        results, suggestions } };
    } catch (err) {
      pageState = { ...pageState, search: { ...pageState.search, busy: null,
        searchError: toDisplayError(err) } };
    }
    paint();
    return;
  }
  if (kind === "reputation-profile") {
    const subjectId = String(raw.subjectId ?? "").trim();
    if (!subjectId) { invalid("reputation", "reputation.subjectId"); return; }
    pageState = { ...pageState, reputation: { ...pageState.reputation,
      busy: "reputation-profile", profile: null, profileError: null,
      profileSubjectId: subjectId } };
    paint();
    try {
      const profile = await api.reputationProfile(
        subjectId, auth.status === "authenticated");
      pageState = { ...pageState, reputation: { ...pageState.reputation,
        busy: null, profile } };
    } catch (err) {
      pageState = { ...pageState, reputation: { ...pageState.reputation,
        busy: null, profileError: toDisplayError(err) } };
    }
    paint();
    return;
  }
  if (kind === "reputation-privacy") {
    const payload = {
      visibility: REPUTATION_VISIBILITIES.includes(raw.visibility)
        ? raw.visibility : "members",
      showBadges: raw.showBadges === "on",
      sharePortableCredential: raw.sharePortableCredential === "on",
    };
    await pageAction("reputation", "reputation-privacy",
      () => api.reputationSetPrivacy(payload), "reputation.privacySaved");
    return;
  }
  if (kind === "support-create") {
    const { values, errors } = validateSupportCreate(raw);
    if (Object.keys(errors).length) { invalid("support", Object.values(errors)[0]); return; }
    await pageAction("support", "support-create", async () => {
      const res = await api.supportCreateTicket(values, newIdempotencyKey());
      if (res?.ticket) {
        pageState = { ...pageState, support: { ...pageState.support,
          ticket: res.ticket, ticketError: null } };
      }
    }, "support.created");
    return;
  }
  if (kind === "support-reply") {
    const ticketId = formEl.dataset.ticketId;
    const body = String(raw.body ?? "").trim();
    if (!ticketId || !body) { invalid("support", "support.body"); return; }
    await pageAction("support", "support-reply", async () => {
      const ticket = await api.supportReply(ticketId, body);
      pageState = { ...pageState, support: { ...pageState.support,
        ticket: ticket?.ticket ?? ticket, ticketError: null } };
    }, "support.replied");
    return;
  }
  if (kind === "support-csat") {
    const ticketId = formEl.dataset.ticketId;
    const { values, errors } = validateCsat(raw);
    if (!ticketId || Object.keys(errors).length) { invalid("support", "support.rating"); return; }
    await pageAction("support", "support-csat", async () => {
      const ticket = await api.supportCsat(ticketId, values);
      pageState = { ...pageState, support: { ...pageState.support,
        ticket: ticket?.ticket ?? ticket, ticketError: null } };
    }, "support.csatDone");
    return;
  }
  if (kind === "notifications-preferences") {
    const { values, errors } = buildNotificationPreferences(
      [...new FormData(formEl).entries()], raw);
    if (Object.keys(errors).length) {
      invalid("notifications", Object.values(errors)[0]);
      return;
    }
    await pageAction("notifications", "notifications-preferences",
      () => api.notificationsSetPreferences(values),
      "notifications.preferencesSaved");
    return;
  }
  if (kind === "fees-reject") {
    const collectionId = formEl.dataset.collectionId;
    const reason = String(raw.reason ?? "").trim();
    if (!collectionId || !reason) { invalid("fees", "fees.rejectReason"); return; }
    await pageAction("fees", `reject:${collectionId}`,
      () => api.feesRejectCollection(collectionId, reason), "fees.rejected");
  }  // ---- Wave 17 forms ----
  const wave17Forms = {
    "creator-create": ["creator", validateCreatorCreate,
      (v) => api.creatorCreateProfile(v), "creator.created"],
    "freelance-create": ["freelance", validateGigCreate,
      (v) => api.freelanceCreateGig(v), "freelance.created"],
    "jobs-employer": ["jobs", validateEmployerCreate,
      (v) => api.jobsCreateEmployer(v), "jobs.employerCreated"],
    "booking-create": ["booking", validateOfferingCreate,
      (v) => api.bookingCreateOffering(v), "booking.created"],
    "portfolio-create": ["portfolio", validatePortfolioCreate,
      (v) => api.portfolioCreate(v, newIdempotencyKey()), "portfolio.created"],
    "chat-group": ["chat", validateChatGroup,
      async (v) => {
        const res = await api.chatCreateGroup(v);
        const id = res?.conversation?.id ?? res?.id;
        if (id) pageState = { ...pageState, chat: { ...pageState.chat, conversationId: id } };
      }, "chat.created"],
  };
  if (wave17Forms[kind]) {
    const [page, validate, run, notice] = wave17Forms[kind];
    const { values, errors } = validate(raw);
    if (Object.keys(errors).length) { invalid(page, Object.values(errors)[0]); return; }
    await pageAction(page, kind, () => run(values), notice);
    return;
  }
  if (kind === "freelance-propose") {
    const { values, gigId, errors } = validateProposal(raw);
    if (Object.keys(errors).length) { invalid("freelance", Object.values(errors)[0]); return; }
    await pageAction("freelance", kind, () => api.freelancePropose(gigId, values), "freelance.proposed");
    return;
  }
  if (kind === "jobs-apply") {
    const { values, jobId, errors } = validateJobApply(raw);
    if (Object.keys(errors).length) { invalid("jobs", Object.values(errors)[0]); return; }
    await pageAction("jobs", kind, () => api.jobsApply(jobId, values), "jobs.applied");
    return;
  }
  if (kind === "community-load-group") {
    const groupId = String(raw.groupId ?? "").trim();
    if (!groupId) { invalid("community", "community.groupId"); return; }
    pageState = { ...pageState, community: { ...pageState.community, groupId } };
    await loadPage("community", { force: true });
    return;
  }
  if (kind === "community-post" || kind === "community-question") {
    const groupId = formEl.dataset.groupId;
    const body = String(raw.body ?? "").trim();
    const title = String(raw.title ?? "").trim();
    if (!groupId || (kind === "community-post" ? !body : !title)) {
      invalid("community", kind === "community-post" ? "community.postBody" : "community.questionTitle");
      return;
    }
    await pageAction("community", kind,
      () => (kind === "community-post"
        ? api.communityCreatePost(groupId, body)
        : api.communityAskQuestion(groupId, { title, ...(body ? { body } : {}) })),
      kind === "community-post" ? "community.postCreated" : "community.asked");
    return;
  }
  if (kind === "chat-direct") {
    const otherUserId = String(raw.otherUserId ?? "").trim();
    if (!otherUserId) { invalid("chat", "chat.otherUserId"); return; }
    await pageAction("chat", kind, async () => {
      const res = await api.chatOpenDirect(otherUserId);
      const id = res?.conversation?.id ?? res?.id;
      if (id) pageState = { ...pageState, chat: { ...pageState.chat, conversationId: id } };
    }, "chat.created");
    return;
  }
  if (kind === "chat-send") {
    const conversationId = formEl.dataset.conversationId;
    const { values, errors } = validateChatSend(raw);
    if (!conversationId || Object.keys(errors).length) { invalid("chat", "chat.body"); return; }
    await pageAction("chat", kind,
      () => api.chatSend(conversationId, values.body, newIdempotencyKey()), "chat.sent");
    return;
  }
  // ---- Wave 18 forms (remaining-pages.js specs) ----
  if (REMAINING_FORMS[kind]) {
    const [page] = REMAINING_FORMS[kind];
    const { values, errors } = validateRemainingForm(kind, raw);
    if (Object.keys(errors).length) { invalid(page, Object.values(errors)[0]); return; }
    const done = `${page}.done`;
    // Load-only forms set page state, then fetch that section.
    if (kind === "language-load") {
      pageState = { ...pageState, language: { ...pageState.language, languageCode: values.languageCode } };
      await loadPage("language", { force: true });
      return;
    }
    if (kind === "ads-load") {
      pageState = { ...pageState, ads: { ...pageState.ads, advertiserId: values.advertiserId } };
      await loadPage("ads", { force: true });
      return;
    }
    // Result forms keep the server's answer in memory-only page state.
    const resultForms = {
      "ai-tutor": ["aiResult", "aiError", () => api.aiTutor(values)],
      "courses-verify-cert": ["certResult", "certError",
        () => api.coursesVerifyCertificate(values.code)],
      "domains-check": ["slugCheck", "slugCheckError",
        () => api.domainsCheckSlug(values.slug)],
      "audit-export": ["exportResult", "exportError", () => api.auditExport(values)],
      "rbac-check": ["checkResult", "checkError", () => api.rbacCheck(values.permission)],
    };
    if (resultForms[kind]) {
      const [resultKey, errorKey, run] = resultForms[kind];
      pageState = { ...pageState, [page]: { ...pageState[page], busy: kind,
        [resultKey]: null, [errorKey]: null, actionError: null } };
      paint();
      try {
        const result = await run();
        pageState = { ...pageState, [page]: { ...pageState[page], busy: null, [resultKey]: result } };
      } catch (err) {
        pageState = { ...pageState, [page]: { ...pageState[page], busy: null,
          [errorKey]: toDisplayError(err) } };
      }
      paint();
      return;
    }
    const runs = {
      "attendance-routine": () => api.attendanceCreateRoutine(values),
      "attendance-slot": () => {
        const { routineId, weekday, ...payload } = values;
        return api.attendanceAddSlot(routineId, { ...payload, weekday: Number(weekday) });
      },
      "attendance-leave": () => api.attendanceRequestLeave(values),
      "admission-cycle": () => api.admissionCreateCycle(values),
      "admission-apply": () => {
        const { cycleId, ...payload } = values;
        return api.admissionApply(cycleId, payload);
      },
      "books-create": () => api.booksCreate(values),
      "courses-create": () => {
        // Server rule: a free course must not carry a currency.
        const payload = { ...values };
        if (!payload.priceMinor) { delete payload.priceMinor; delete payload.currency; }
        return api.coursesCreate(payload);
      },
      "courses-lesson": () => {
        const { courseId, ...payload } = values;
        return api.coursesAddLesson(courseId, payload);
      },
      "courses-publish-lesson": () => api.coursesPublishLesson(values.lessonId),
      "language-enroll": async () => {
        const res = await api.languageEnroll(values);
        pageState = { ...pageState, language: { ...pageState.language,
          languageCode: values.languageCode } };
        return res;
      },
      "language-vocab": () => api.languageCreateVocab(values),
      "ads-advertiser": () => api.adsCreateAdvertiser(values),
      "ads-campaign": () => {
        const { advertiserId, ...payload } = values;
        return api.adsCreateCampaign(advertiserId, payload);
      },
      "ads-ad": () => {
        const { campaignId, ...payload } = values;
        return api.adsCreateAd(campaignId, payload);
      },
      "automation-create": () => api.automationCreateWorkflow(values.definition),
      "analytics-event": () => api.analyticsIngest(
        { ...values, anonymousId: values.anonymousId || newIdempotencyKey() },
        newIdempotencyKey()),
      "analytics-optout": () => api.analyticsOptOut(values.identity),
      "domains-claim": () => api.domainsClaimSlug(values.slug),
      "domains-custom": () => api.domainsAddCustom(values.domain),
      "files-upload": () => api.filesInitiateUpload(values, newIdempotencyKey()),
      "miniapps-create": () => api.miniappsCreate(values),
      "sso-client": async () => {
        const res = await api.ssoRegisterClient(values);
        // One-time secret: memory-only, cleared on navigation.
        pageState = { ...pageState, sso: { ...pageState.sso,
          freshSecret: typeof res?.clientSecret === "string" ? res.clientSecret : null } };
        return res;
      },
      "billing-price": () => api.billingCreatePrice(values),
      "billing-cancel-sub": () => api.billingCancelSubscription(values.subscriptionId),
      "payments-create": () => api.paymentsCreate(values, newIdempotencyKey()),
      "earning-listing": () => api.earningCreateListing(values),
      "earning-payout": () => api.earningRequestPayout(values),
      "earning-affiliate": () => api.earningRegisterAffiliate(values.code),
      "rbac-custom-role": () => api.rbacCreateCustomRole(values),
      "rbac-assign": () => api.rbacAssign(values),
    };
    if (runs[kind]) {
      await pageAction(page, kind, runs[kind], done);
      // pageAction reloads page data; restore the one-time secret.
      if (kind === "sso-client" && pageState.sso?.freshSecret) paint();
      return;
    }
  }
}


/** Tenant create/switch binds the session server-side. Success is
 * claimed only after re-reading /auth/me and seeing the bound
 * tenant; every other page's cached data is dropped so no previous
 * tenant's data can render under the new context. */
async function tenantBoundAction(busyKey, run, noticeKey, expectedTenantId = null) {
  if (pageState.tenants?.busy) return;
  pageState = { ...pageState, tenants: { ...pageState.tenants, busy: busyKey,
    actionError: null, noticeKey: null } };
  paint();
  try {
    const res = await run();
    const boundId = expectedTenantId ?? res?.tenantId ?? res?.id ?? null;
    await checkSession();
    if (boundId && auth.me?.tenantId !== boundId) {
      throw Object.assign(new Error(t(locale, "err.badResponse")), { code: "TENANT_CONTEXT_UNCONFIRMED" });
    }
    pageState = { tenants: { ...pageState.tenants, busy: null, noticeKey } };
    pageLoadedKey = null;
    paint();
    await loadPage("tenants", { force: true });
    pageState = { ...pageState, tenants: { ...pageState.tenants, noticeKey } };
    paint();
  } catch (err) {
    pageState = { ...pageState, tenants: { ...pageState.tenants, busy: null,
      actionError: err?.code === "TENANT_CONTEXT_UNCONFIRMED"
        ? { message: err.message, code: err.code } : toDisplayError(err) } };
    paint({ focusError: true });
  }
}

/** Live per-module wired state for dashboard/module navigation, from
 * GET /health/modules only. Failure keeps state "error" with the real
 * message — badges then say "state unknown", never assumed wired. */
async function checkModules() {
  const seq = ++modulesCheckSeq;
  modulesState = { ...modulesState, status: modulesState.status === "ready" ? "ready" : "checking", error: null };
  paint();
  try {
    const { records } = await api.modules();
    if (seq !== modulesCheckSeq) return;
    modulesState = { status: "ready", records, error: null };
  } catch (err) {
    if (seq !== modulesCheckSeq) return;
    modulesState = { status: "error", records: null, error: toDisplayError(err) };
  }
  paint();
}

function deliveryNotice(kind, delivery) {
  if (delivery === "queued") return `notice.${kind}Queued`;
  // Enumeration-safe acceptance: outcome undisclosed, claim neither
  // "sent" nor "mail not configured".
  if (delivery === "accepted") return `notice.${kind}Accepted`;
  if (delivery === "failed") return `notice.${kind}Failed`;
  return `notice.${kind}NotConfigured`;
}

async function submitAuth(kind, formEl) {
  const raw = Object.fromEntries(new FormData(formEl).entries());
  const validators = { login: validateLogin, "login-mfa": validateMfaChallenge,
    // Consent binds to the server version on screen; without a usable
    // one validation fails and nothing is sent (no literal fallback).
    register: (input) => validateRegistration(input, new Date(),
      registerTermsUsable(registerTermsState) ? registerTermsState.version : null),
    recovery: validateRecovery, reset: validateReset,
    resend: (input) => validateRecovery(input) };
  const { values, errors } = validators[kind]({ ...raw, locale });
  // Keep what the user typed (except secrets) so an error never wipes it.
  const kept = { ...raw };
  delete kept.password;
  delete kept.newPassword;
  delete kept.totpCode;
  delete kept.backupCode;
  if (Object.keys(errors).length > 0) {
    form = { ...form, values: kept, fieldErrors: errors, error: null, noticeKey: null, submitting: false };
    paint();
    root.querySelector('[aria-invalid="true"]')?.focus();
    return;
  }
  if (!submitGuard.acquire()) return;
  form = { ...form, values: kept, fieldErrors: {}, error: null, noticeKey: null, submitting: true };
  paint();
  try {
    if (kind === "login") {
      const data = await api.login(values);
      // SEC-35 challenge: password matched, MFA active, NO session
      // was issued. Keep the challenge in memory only and show the
      // second-step form; never navigate as if signed in.
      if (data?.mfaRequired === true && typeof data.challengeToken === "string") {
        form = { values: { email: values.email }, fieldErrors: {}, error: null,
          noticeKey: null, submitting: false,
          mfaChallenge: { challengeToken: data.challengeToken,
            challengeExpiresAt: data.challengeExpiresAt ?? null,
            methods: Array.isArray(data.methods) ? data.methods : [] } };
        paint();
        root.querySelector("#field-totpCode, #field-backupCode")?.focus();
        return;
      }
      // Honest pending-verification state for the dashboard: only a
      // literal boolean from the server counts; anything else is
      // unknown and claims neither verified nor unverified.
      loginEmailVerified = typeof data?.emailVerified === "boolean" ? data.emailVerified : null;
      form = null;
      location.hash = "#/dashboard";
      await checkSession();
      return;
    }
    if (kind === "login-mfa") {
      const challengeToken = form?.mfaChallenge?.challengeToken;
      if (!challengeToken) throw Object.assign(
        new Error(t(locale, "auth.mfa.invalid")), { code: "AUTH_INVALID" });
      const data = await api.loginMfa({ challengeToken, ...values });
      loginEmailVerified = typeof data?.emailVerified === "boolean" ? data.emailVerified : null;
      form = null; // challenge token dropped with the form state
      location.hash = "#/dashboard";
      await checkSession();
      return;
    }
    if (kind === "register") {
      // Re-read the current version at submit time: the registry may
      // have moved (e.g. v2 became effective) since the page loaded.
      const consentedVersion = values.termsVersion;
      let current;
      try {
        current = await api.termsCurrent();
      } catch (err) {
        // Honest failure, no registration sent with a stale version.
        registerTermsState = { status: "error", version: null,
          placeholder: null, acceptedVersions: null,
          error: toDisplayError(err) };
        form = { ...form, values: kept, fieldErrors: {}, error: null,
          noticeKey: null, submitting: false };
        paint({ focusError: true });
        return;
      }
      registerTermsState = { status: "ready", version: current.version,
        placeholder: current.placeholder === true,
        acceptedVersions: Array.isArray(current.acceptedVersions)
          ? current.acceptedVersions : null, error: null };
      const mismatch = Array.isArray(current.acceptedVersions)
        && !current.acceptedVersions.includes(current.version);
      if (mismatch || current.version !== consentedVersion) {
        // Consent was given for the version on screen, not this one:
        // show the new version, uncheck, and ask again. Never carry
        // consent over silently.
        const keptUnchecked = { ...kept };
        delete keptUnchecked.termsAccepted;
        form = { ...form, values: keptUnchecked, fieldErrors: {},
          error: { message: t(locale,
            mismatch ? "terms.clientMismatch" : "terms.versionChanged"),
            code: null },
          noticeKey: null, submitting: false };
        paint({ focusError: true });
        return;
      }
      const data = await api.register({ ...values, termsVersion: current.version });
      // Enumeration-safe acceptance: same screen for new/duplicate email.
      // The delivery state is shown exactly as the server reported it.
      form = { values: { email: values.email }, fieldErrors: {}, error: null, submitting: false,
        noticeKey: null, pending: { email: values.email, delivery: data?.verificationDelivery ?? null } };
      location.hash = "#/verify-pending";
      paint();
      return;
    }
    if (kind === "resend") {
      const data = await api.resendVerification(values);
      form = { values: { email: values.email }, fieldErrors: {}, error: null, submitting: false,
        noticeKey: null, pending: { email: values.email, delivery: data?.verificationDelivery ?? null } };
      paint();
      return;
    }
    if (kind === "recovery") {
      const data = await api.requestRecovery(values);
      form = { values: kept, fieldErrors: {}, error: null, submitting: false,
        noticeKey: deliveryNotice("recovery", data?.delivery) };
      paint();
      return;
    }
    // reset
    await api.consumeRecovery(values);
    loginEmailVerified = null;
    pageState = {};
    pageLoadedKey = null;
    try { localStorage.removeItem("main.walletId"); } catch { /* private mode */ }
    auth = { ...ANONYMOUS };
    form = { values: {}, fieldErrors: {}, error: null, submitting: false, noticeKey: "notice.resetDone" };
    location.hash = "#/login";
    paint();
  } catch (err) {
    const mapped = mapRegisterError(err);
    const field = mapped.field ?? serverFieldError(err);
    form = {
      ...form,
      values: kept,
      fieldErrors: field && mapped.messageKey ? { [field]: mapped.messageKey } : {},
      // At the MFA step AUTH_INVALID means the factor/challenge, not
      // the email/password (already proven) — say that, keep the code.
      error: kind === "login-mfa" && err?.code === "AUTH_INVALID"
        ? { message: t(locale, "auth.mfa.invalid"), code: err.code }
        : mapped.messageKey && !field
          ? { message: t(locale, mapped.messageKey), code: err?.code ?? null }
          : toDisplayError(err),
      noticeKey: null,
      submitting: false,
    };
    // The summary carries the server's real message; the marker points
    // at the input the server named (details.field / known code).
    paint({ focusError: true });
    if (field && !mapped.messageKey) root.querySelector(`#field-${field}`)?.setAttribute("aria-invalid", "true");
  } finally {
    submitGuard.release();
  }
}

/** Verify-link landing (#/verify?token=…): one real API call per token.
 * Success is claimed only on the server's 2xx; every failure shows the
 * generic honest message plus the server's own error. */
async function runVerify() {
  const route = parseRoute(location.hash);
  if (route.name !== "verify") return;
  const token = route.query.token ?? "";
  if (!token) { verifyState = { status: "no-token", error: null }; paint(); return; }
  if (verifyTokenTried === token) return;
  verifyTokenTried = token;
  verifyState = { status: "checking", error: null };
  paint();
  try {
    await api.verifyEmail({ token });
    verifyState = { status: "success", error: null };
  } catch (err) {
    verifyState = { status: "failed", error: toDisplayError(err) };
  }
  paint();
}

async function logout() {
  try {
    await api.logout();
    loginEmailVerified = null;
    pageState = {};
    termsState = null;
    killSwitchState = null;
    termsAdminState = null;
    opsState = null;
    pageLoadedKey = null;
    try { localStorage.removeItem("main.walletId"); } catch { /* private mode */ }
    auth = { ...ANONYMOUS };
    form = { values: {}, fieldErrors: {}, error: null, submitting: false, noticeKey: "notice.loggedOut" };
    location.hash = "#/login";
    paint();
  } catch (err) {
    // Logout failed on the server (e.g. auth not configured): say so and
    // re-check the session instead of pretending to be signed out.
    form = { values: {}, fieldErrors: {}, error: toDisplayError(err), noticeKey: null, submitting: false };
    if (parseRoute(location.hash).name !== "dashboard") location.hash = "#/dashboard";
    paint({ focusError: true });
    await checkSession();
  }
}

root.addEventListener("click", (event) => {
  const el = event.target.closest("[data-action]");
  if (!el) return;
  if (el.dataset.action === "lang") {
    locale = normalizeLocale(el.dataset.locale);
    store.set("main.locale", locale);
    // Re-localize a shown server error is impossible (message already
    // rendered); re-checking the session re-fetches it in the new locale
    // only when it was a session error. Form errors keep their text until
    // the next submit — the rest of the page switches immediately.
    paint();
  } else if (el.dataset.action === "scroll") {
    document.getElementById(el.dataset.target)?.scrollIntoView({ behavior: "smooth" });
  } else if (el.dataset.action === "logout") {
    void logout();
  } else if (el.dataset.action === "retry-session") {
    void checkSession();
  } else if (el.dataset.action === "retry-modules") {
    void checkModules();
  } else if (el.dataset.action === "retry-page") {
    void loadPage(el.dataset.page, { force: true });
  } else if (el.dataset.action === "retry-terms") {
    void loadTerms();
  } else if (el.dataset.action === "retry-register-terms") {
    void loadRegisterTerms();
  } else if (el.dataset.action === "retry-kill-switch") {
    void loadKillSwitch();
  } else if (el.dataset.action === "retry-terms-admin") {
    void loadTermsAdmin();
  } else if (el.dataset.action === "retry-ops") {
    void loadOps();
  } else if (el.dataset.action === "mfa-cancel") {
    // Drop the in-memory challenge and return to the password form;
    // no session was ever issued for it.
    form = { values: { email: form?.values?.email ?? "" }, fieldErrors: {},
      error: null, noticeKey: null, submitting: false };
    paint();
  } else if (el.dataset.action === "enroll") {
    void pageAction("learning", `enroll:${el.dataset.id}`,
      () => api.learningEnroll(el.dataset.id, newIdempotencyKey()), "learning.enrolled");
  } else if (el.dataset.action === "grade-srs") {
    void pageAction("learning", `grade:${el.dataset.id}`,
      () => api.learningGradeSrs(el.dataset.id, Number(el.dataset.grade)), "learning.graded");
  } else if (el.dataset.action === "destination-disable") {
    void pageAction("wallet", `destination-disable:${el.dataset.id}`,
      () => api.walletDisablePayoutDestination(el.dataset.id), "wallet.destDisabledNotice");
  } else if (el.dataset.action === "checkout") {
    void pageAction("shop", `checkout:${el.dataset.id}`,
      () => api.shopCheckout(el.dataset.id, newIdempotencyKey()), "shop.orderCreated");
  } else if (el.dataset.action === "join-group") {
    void pageAction("community", `join:${el.dataset.id}`,
      () => api.communityJoin(el.dataset.id), "community.joined");
  } else if (el.dataset.action === "leave-group") {
    void pageAction("community", `leave:${el.dataset.id}`,
      () => api.communityLeave(el.dataset.id), "community.left");
  } else if (el.dataset.action === "switch-tenant") {
    void tenantBoundAction(`switch:${el.dataset.id}`,
      () => api.tenantSwitch(el.dataset.id), "tenants.switched", el.dataset.id);
  } else if (el.dataset.action === "submit-review") {
    void pageAction("tenants", `review:${el.dataset.id}`,
      () => api.tenantSubmitReview(el.dataset.id), "tenants.submitted");
  } else if (el.dataset.action === "tenant-my-invite-accept"
      || el.dataset.action === "tenant-my-invite-decline") {
    // Wave 26: accept/decline straight from the my-invites list; no
    // bound tenant context is involved, the server checks the
    // invite is addressed to this account.
    const accept = el.dataset.action === "tenant-my-invite-accept";
    void pageAction("tenants",
      `my-invite-${accept ? "accept" : "decline"}:${el.dataset.id}`,
      () => (accept ? api.tenantAcceptInvite(el.dataset.id)
        : api.tenantDeclineInvite(el.dataset.id)),
      accept ? "members.accepted" : "members.declined");
  } else if (el.dataset.action === "tenant-member-remove"
      || el.dataset.action === "tenant-invite-revoke"
      || el.dataset.action === "tenant-member-leave") {
    // Bound-context tenant only; refusal (e.g. LAST_OWNER when the
    // last owner tries to leave) is shown verbatim by pageAction.
    const tenantId = auth.me?.tenantId;
    if (!tenantId) return;
    if (el.dataset.action === "tenant-member-remove") {
      void pageAction("tenants", `member-remove:${el.dataset.id}`,
        () => api.tenantRemoveMember(tenantId, el.dataset.id), "members.removed");
    } else if (el.dataset.action === "tenant-invite-revoke") {
      void pageAction("tenants", `invite-revoke:${el.dataset.id}`,
        () => api.tenantRevokeInvite(tenantId, el.dataset.id), "members.revoked");
    } else if (auth.me?.accountId) {
      const accountId = auth.me.accountId;
      void pageAction("tenants", "member-leave", async () => {
        await api.tenantRemoveMember(tenantId, accountId);
        await checkSession();
      }, "members.left");
    }
  } else if (el.dataset.action === "start-attempt") {
    const exam = (pageState.exam?.data?.exams ?? []).find((e) => e.id === el.dataset.id) ?? null;
    void pageAction("exam", `attempt:${el.dataset.id}`, async () => {
      const attempt = await api.examStartAttempt(el.dataset.id);
      pageState = { ...pageState, exam: { ...pageState.exam, attempt,
        attemptExam: exam, result: null, resultError: null } };
    }, null);
  } else if (el.dataset.action === "publish-exam") {
    void pageAction("exam", `publish:${el.dataset.id}`,
      () => api.examPublish(el.dataset.id), "exam.published");
  } else if (el.dataset.action === "close-exam") {
    void pageAction("exam", `close:${el.dataset.id}`,
      () => api.examClose(el.dataset.id), "exam.closed");
  } else if (el.dataset.action === "publish-results") {
    void pageAction("exam", `results:${el.dataset.id}`,
      () => api.examPublishResults(el.dataset.id), "exam.resultsNowPublished");
  } else if (el.dataset.action === "issue-invoice") {
    void pageAction("fees", `issue:${el.dataset.id}`,
      () => api.feesIssueInvoice(el.dataset.id), "fees.issued");
  } else if (el.dataset.action === "verify-collection") {
    void pageAction("fees", `verify:${el.dataset.id}`,
      () => api.feesVerifyCollection(el.dataset.id), "fees.verified");
  } else if (el.dataset.action === "view-receipt") {
    void pageAction("fees", `receipt:${el.dataset.id}`, async () => {
      const receipt = await api.feesReceipt(el.dataset.id);
      pageState = { ...pageState, fees: { ...pageState.fees, receipt } };
    }, null);
  } else if (el.dataset.action === "follow-creator") {
    void pageAction("creator", `follow:${el.dataset.id}`,
      () => api.creatorFollow(el.dataset.id), "creator.followed");
  } else if (el.dataset.action === "unfollow-creator") {
    void pageAction("creator", `unfollow:${el.dataset.id}`,
      () => api.creatorUnfollow(el.dataset.id), "creator.unfollowed");
  } else if (el.dataset.action === "publish-gig") {
    void pageAction("freelance", `publish-gig:${el.dataset.id}`,
      () => api.freelancePublishGig(el.dataset.id), "freelance.published");
  } else if (el.dataset.action === "pause-gig") {
    void pageAction("freelance", `pause-gig:${el.dataset.id}`,
      () => api.freelancePauseGig(el.dataset.id), "freelance.paused");
  } else if (el.dataset.action === "withdraw-proposal") {
    void pageAction("freelance", `withdraw:${el.dataset.id}`,
      () => api.freelanceWithdrawProposal(el.dataset.id), "freelance.withdrawn");
  } else if (el.dataset.action === "save-job") {
    void pageAction("jobs", `save:${el.dataset.id}`,
      () => api.jobsSave(el.dataset.id), "jobs.savedNotice");
  } else if (el.dataset.action === "unsave-job") {
    void pageAction("jobs", `unsave:${el.dataset.id}`,
      () => api.jobsUnsave(el.dataset.id), "jobs.unsaved");
  } else if (el.dataset.action === "load-slots") {
    pageState = { ...pageState, booking: { ...pageState.booking, offeringId: el.dataset.id } };
    void loadPage("booking", { force: true });
  } else if (el.dataset.action === "publish-offering") {
    void pageAction("booking", `publish-offering:${el.dataset.id}`,
      () => api.bookingPublishOffering(el.dataset.id), "booking.published");
  } else if (el.dataset.action === "book-slot") {
    void pageAction("booking", `book:${el.dataset.id}`,
      () => api.bookingBookSlot(el.dataset.id, newIdempotencyKey()), "booking.booked");
  } else if (el.dataset.action === "cancel-booking") {
    void pageAction("booking", `cancel-booking:${el.dataset.id}`,
      () => api.bookingCancel(el.dataset.id), "booking.cancelled");
  } else if (el.dataset.action === "publish-portfolio") {
    void pageAction("portfolio", `publish-portfolio:${el.dataset.id}`,
      () => api.portfolioPublish(el.dataset.id), "portfolio.published");
  } else if (el.dataset.action === "unpublish-portfolio") {
    void pageAction("portfolio", `unpublish-portfolio:${el.dataset.id}`,
      () => api.portfolioUnpublish(el.dataset.id), "portfolio.unpublished");
  } else if (el.dataset.action === "open-conversation") {
    pageState = { ...pageState, chat: { ...pageState.chat, conversationId: el.dataset.id } };
    void loadPage("chat", { force: true });
  } else if (el.dataset.action === "mark-read") {
    void pageAction("chat", "mark-read",
      () => api.chatMarkRead(el.dataset.id), "chat.read");
  } else if (el.dataset.action === "publish-site") {
    void pageAction("site-builder", `publish-site:${el.dataset.id}`,
      () => api.sitePublish(el.dataset.id), "site-builder.published");
  } else if (el.dataset.action === "unpublish-site") {
    void pageAction("site-builder", `unpublish-site:${el.dataset.id}`,
      () => api.siteUnpublish(el.dataset.id), "site-builder.unpublished");
  } else if (el.dataset.action === "developer-register") {
    void pageAction("developer", "developer-register",
      () => api.developerRegister(), "developer.registered");
  } else if (el.dataset.action === "publish-listing-version") {
    void pageAction("developer", `publish-version:${el.dataset.id}:${el.dataset.version}`,
      () => api.developerPublishVersion(el.dataset.id, el.dataset.version),
      "developer.versionPublished");
  } else if (el.dataset.action === "revoke-api-key") {
    void pageAction("developer", `revoke-key:${el.dataset.id}`, async () => {
      await api.developerRevokeApiKey(el.dataset.id);
      pageState = { ...pageState, developer: { ...pageState.developer, freshApiKey: null } };
    }, "developer.keyRevoked");
  } else if (el.dataset.action === "open-ticket") {
    void pageAction("support", `open-ticket:${el.dataset.id}`, async () => {
      const ticket = await api.supportTicket(el.dataset.id);
      pageState = { ...pageState, support: { ...pageState.support,
        ticket, ticketError: null } };
    }, null);
  } else if (el.dataset.action === "mark-notification-read") {
    void pageAction("notifications", `mark-read:${el.dataset.id}`,
      () => api.notificationsMarkRead(el.dataset.id), "notifications.markedRead");
  } else if (WAVE18_ACTIONS[el.dataset.action]) {
    const [page, run] = WAVE18_ACTIONS[el.dataset.action];
    void pageAction(page, `${el.dataset.action}:${el.dataset.id}`,
      () => run(el.dataset.id, el), `${page}.done`);
  }
});

// Wave 18 button actions: action -> [page, (id, el) => api call].
// Every one is a real server write; the notice claims only that the
// server confirmed, and the page reloads its real state after.
const WAVE18_ACTIONS = {
  "attendance-publish-routine": ["attendance", (id) => api.attendancePublishRoutine(id)],
  "attendance-archive-routine": ["attendance", (id) => api.attendanceArchiveRoutine(id)],
  "attendance-check-in": ["attendance", (id) => api.attendanceCheckIn(id)],
  "attendance-cancel-leave": ["attendance", (id) => api.attendanceCancelLeave(id)],
  "admission-open-cycle": ["admission", (id) => api.admissionOpenCycle(id)],
  "admission-close-cycle": ["admission", (id) => api.admissionCloseCycle(id)],
  "books-save": ["books", (id) => api.booksSave(id)],
  "books-remove-library": ["books", (id) => api.booksRemoveLibrary(id)],
  "books-remove-bookmark": ["books", (id) => api.booksRemoveBookmark(id)],
  "courses-enrol": ["courses", (id) => api.coursesEnrol(id)],
  "courses-publish": ["courses", (id) => api.coursesPublish(id)],
  "courses-archive": ["courses", (id) => api.coursesArchive(id)],
  "courses-cancel-enrolment": ["courses", (id) => api.coursesCancelEnrolment(id)],
  "language-add-card": ["language", (id) => api.languageAddCard(id)],
  "language-review": ["language", (id, el) =>
    api.languageReviewCard(id, Number(el.dataset.grade), newIdempotencyKey())],
  "ads-submit-campaign": ["ads", (id) => api.adsCampaignAction(id, "submit")],
  "ads-activate-campaign": ["ads", (id) => api.adsCampaignAction(id, "activate")],
  "ads-pause-campaign": ["ads", (id) => api.adsCampaignAction(id, "pause")],
  "automation-run": ["automation", (id) => api.automationRun(id, newIdempotencyKey())],
  "automation-enable": ["automation", (id) => api.automationSetStatus(id, "enabled")],
  "automation-disable": ["automation", (id) => api.automationSetStatus(id, "disabled")],
  "automation-cancel-run": ["automation", (id) => api.automationCancelRun(id)],
  "automation-install-template": ["automation", (id) => api.automationInstallTemplate(id)],
  "domains-verify": ["domains", (id) => api.domainsVerify(id)],
  "domains-reissue": ["domains", (id) => api.domainsReissue(id)],
  "domains-remove": ["domains", (id) => api.domainsRemove(id)],
  "files-abort": ["files", (id) => api.filesAbort(id)],
  "files-delete": ["files", (id) => api.filesDelete(id)],
  "miniapps-install": ["miniapps", (id) => api.miniappsInstall(id)],
  "miniapps-uninstall": ["miniapps", (id) => api.miniappsUninstall(id)],
  "sso-rotate": ["sso", async (id) => {
    const res = await api.ssoRotateSecret(id);
    pageState = { ...pageState, sso: { ...pageState.sso,
      freshSecret: typeof res?.clientSecret === "string" ? res.clientSecret : null } };
    return res;
  }],
  "sso-disable": ["sso", (id) => api.ssoDisableClient(id)],
  "sso-enable": ["sso", (id) => api.ssoEnableClient(id)],
  "sso-revoke-consent": ["sso", (id) => api.ssoRevokeConsent(id)],
  "billing-subscribe": ["billing", (id) => api.billingSubscribe(id, newIdempotencyKey())],
  "billing-checkout": ["billing", (id) => api.billingCheckout(id, newIdempotencyKey())],
  "payments-refunds": ["payments", async (id) => {
    pageState = { ...pageState, payments: { ...pageState.payments, refundPaymentId: id } };
    return api.paymentsRefunds(id);
  }],
  "earning-order": ["earning", (id) => api.earningOrder(id, newIdempotencyKey())],
  "earning-submit-listing": ["earning", (id) => api.earningSubmitListing(id)],
  "earning-archive-listing": ["earning", (id) => api.earningArchiveListing(id)],
  "earning-cancel-order": ["earning", (id) => api.earningCancelOrder(id)],
  "earning-confirm-receipt": ["earning", (id) => api.earningConfirmReceipt(id)],
  "rbac-revoke-assignment": ["rbac", (id) => api.rbacRevokeAssignment(id)],
  "rbac-delete-custom-role": ["rbac", (id) => api.rbacDeleteCustomRole(id)],
};
root.addEventListener("change", (event) => {
  if (event.target.dataset?.action === "theme") {
    theme = normalizeTheme(event.target.value);
    store.set("main.theme", theme);
    paint();
  }
});
root.addEventListener("submit", (event) => {
  const pageFormEl = event.target.closest("[data-page-form]");
  if (pageFormEl) {
    event.preventDefault();
    void submitPageForm(pageFormEl.dataset.pageForm, pageFormEl, event.submitter ?? null);
    return;
  }
  const formEl = event.target.closest("[data-auth-form]");
  if (!formEl) return;
  event.preventDefault();
  if (form?.submitting) return;
  void submitAuth(formEl.dataset.authForm, formEl);
});
addEventListener("hashchange", () => {
  // A notice/error belongs to the screen that produced it; keep it only
  // when the hash change was our own redirect to login (form already set
  // with a notice). Plain navigation starts clean.
  if (!form?.noticeKey && !form?.pending) form = null;
  // Arriving at the resend screen from the dashboard's unverified
  // notice: pre-fill the account's own email (from the loaded profile)
  // so resending is one tap; no delivery state is invented.
  if (parseRoute(location.hash).name === "verify-pending"
      && auth.status === "authenticated" && auth.profile?.email && !form?.values?.email) {
    form = { values: { email: auth.profile.email }, fieldErrors: {}, error: null, noticeKey: null, submitting: false };
  }
  // The one-time raw API key lives only while its page is open.
  if (parseRoute(location.hash).name !== "developer" && pageState.developer?.freshApiKey) {
    pageState = { ...pageState, developer: { ...pageState.developer, freshApiKey: null } };
  }
  // Same for the one-time SSO client secret.
  if (parseRoute(location.hash).name !== "sso" && pageState.sso?.freshSecret) {
    pageState = { ...pageState, sso: { ...pageState.sso, freshSecret: null } };
  }
  // Wave 22: the one-time TOTP secret / otpauth text and fresh backup
  // codes live only while the security page is open.
  if (parseRoute(location.hash).name !== "security"
      && (pageState.security?.enrollment || pageState.security?.freshBackupCodes)) {
    pageState = { ...pageState, security: { ...pageState.security,
      enrollment: null, freshBackupCodes: null } };
  }
  paint();
  void runVerify();
  const routeName = parseRoute(location.hash).name;
  if (PAGE_NAMES.includes(routeName)) void loadPage(routeName);
  if (routeName === "terms") void loadTerms();
  if (routeName === "register") void loadRegisterTerms();
  if (routeName === "kill-switch") void loadKillSwitch();
  if (routeName === "terms-admin") void loadTermsAdmin();
  if (routeName === "ops") void loadOps();
  if (routeName === "dashboard" && auth.status !== "authenticated") {
    void checkSession();
  }
});
paint();
void runVerify();
if (parseRoute(location.hash).name === "register") void loadRegisterTerms();
void checkSession().then(() => {
  const routeName = parseRoute(location.hash).name;
  if (PAGE_NAMES.includes(routeName)) void loadPage(routeName, { force: true });
  if (routeName === "terms") void loadTerms();
  if (routeName === "kill-switch") void loadKillSwitch();
  if (routeName === "terms-admin") void loadTermsAdmin();
  if (routeName === "ops") void loadOps();
});
void checkModules();

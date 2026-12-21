/** Mobile screen models (Wave 20 Dev2): pure descriptors the native
 * shell renders. No JSX, no platform imports — so every screen's
 * content, language and honesty state is unit-testable in Node.
 *
 * Honesty rules baked into the models:
 *  - Exactly one language toggle per screen (header.toggle).
 *  - No fake numbers, users, balances or sample rows anywhere: a
 *    list screen carries only items the caller fetched from the API,
 *    or an explicit empty/error/loading state.
 *  - Module state text comes from the server answer via
 *    modules.moduleState(); unknown is shown as unknown.
 *  - emailVerified:false renders the unverified notice.
 *  - Password fields are secure-entry and never prefilled.
 */
import { normalizeLocale, languageToggle, t } from "./i18n.js";
import { MODULES, moduleBody, moduleBySlug, moduleState, moduleTitle } from "./modules.js";
import { TABS, guardRoute, routeForNotification } from "./navigation.js";
import { errorText, TENANT_KINDS, TENANT_ROLES } from "./api-client.js";
import {
  MEMBERS_UNKNOWN, TENANT_ROLE_RANK, canManageMembers,
} from "./tenant-members.js";
import { canOpsReviewDestination } from "./payout.js";
import { TERMS_UNKNOWN } from "./terms.js";
import {
  KILL_SWITCH_UNKNOWN, canReadKillSwitch, canToggleKillSwitch,
} from "./kill-switch.js";
import {
  OPS_SUMMARY_UNKNOWN, canReadOpsSummary, opsSummaryCounts,
} from "./ops-summary.js";
import {
  KILL_SWITCH_SYSTEMS, POST_ONLY_KILL_SWITCH_SYSTEMS,
  postOnlyReasonRequired,
} from "./api-client.js";
import {
  POST_ONLY_KILL_SWITCH_UNKNOWN, postOnlyKillSwitchCounts,
} from "./kill-switch-post-only.js";
import {
  OPS_TENANTS_UNKNOWN, canReviewOpsTenants, canSuspendOpsTenants,
  canViewOpsTenants, opsTenantActionsFor, opsTenantAllowedActions,
  opsTenantsCounts,
} from "./ops-tenants.js";

function header(locale) {
  return { brand: t(locale, "brand"), toggle: languageToggle(locale) };
}

/** Consent-kind label from the server's kind verbatim; an absent
 * or unknown kind is null (not labelled), never guessed from the
 * placeholder flag. */
function consentKindLabel(locale, kind) {
  if (kind === "placeholder-consent") {
    return t(locale, "terms.consentKind.placeholderConsent");
  }
  if (kind === "terms-consent") {
    return t(locale, "terms.consentKind.termsConsent");
  }
  return null;
}

function tabBar(locale, activeRoute, sessionStatus) {
  return TABS.map((tab) => ({
    id: tab.id,
    route: tab.route,
    label: t(locale, tab.labelKey),
    active: tab.route === activeRoute,
    // Locked tabs stay visible; tapping one goes through the guard
    // to login instead of hiding features or faking access.
    locked: tab.authRequired && sessionStatus !== "signedIn",
  }));
}

const STATE_KEY = {
  "unknown": "module.state.unknown",
  "not-reported": "module.state.notReported",
  "wired": "module.state.wired",
  "not-wired": "module.state.notWired",
  "load-failed": "module.state.loadFailed",
};

export function moduleCard(locale, mod, modulesState) {
  const loc = normalizeLocale(locale);
  const state = modulesState?.status === "checking"
    ? { kind: "checking", routes: null, loadErrorCode: null }
    : moduleState(modulesState, mod.slug);
  return {
    slug: mod.slug,
    group: mod.group,
    title: moduleTitle(loc, mod),
    body: moduleBody(loc, mod),
    stateKind: state.kind,
    stateLabel: state.kind === "checking"
      ? t(loc, "module.state.checking") : t(loc, STATE_KEY[state.kind]),
    route: { name: "module", params: { slug: mod.slug } },
  };
}

export function homeScreen({ locale, session, modulesState }) {
  const loc = normalizeLocale(locale);
  return {
    name: "home",
    header: header(loc),
    tabs: tabBar(loc, "home", session?.status),
    title: t(loc, "home.title"),
    lead: t(loc, "home.lead"),
    signedIn: session?.status === "signedIn",
    emailUnverifiedNotice: session?.status === "signedIn" && session.emailVerified !== true
      ? t(loc, "notice.emailUnverified") : null,
    sessionError: session?.status === "error" && session.error
      ? errorText(loc, session.error) : null,
    actions: session?.status === "signedIn"
      ? [
          { id: "tenants", label: t(loc, "home.ctaTenants"), route: { name: "tenants", params: {} } },
          { id: "systems", label: t(loc, "home.ctaSystems"), route: { name: "systems", params: {} } },
        ]
      : [
          { id: "login", label: t(loc, "home.ctaLogin"), route: { name: "login", params: {} } },
          { id: "systems", label: t(loc, "home.ctaSystems"), route: { name: "systems", params: {} } },
        ],
    // Preview cards carry live state only; no counts are invented.
    modulePreview: MODULES.slice(0, 6).map((mod) => moduleCard(loc, mod, modulesState)),
  };
}

export function systemsScreen({ locale, session, modulesState }) {
  const loc = normalizeLocale(locale);
  return {
    name: "systems",
    header: header(loc),
    tabs: tabBar(loc, "systems", session?.status),
    title: t(loc, "systems.title"),
    lead: t(loc, "systems.lead"),
    modulesError: modulesState?.status === "error" && modulesState.error
      ? errorText(loc, modulesState.error) : null,
    cards: MODULES.map((mod) => moduleCard(loc, mod, modulesState)),
  };
}

export function moduleScreen({ locale, session, modulesState, slug }) {
  const loc = normalizeLocale(locale);
  const mod = moduleBySlug(slug);
  if (mod === null) return notFoundScreen({ locale: loc, session });
  const card = moduleCard(loc, mod, modulesState);
  return {
    name: "module",
    header: header(loc),
    tabs: tabBar(loc, "systems", session?.status),
    ...card,
    // No per-module native UI yet: say so, show no sample data.
    emptyLabel: t(loc, "module.noData"),
  };
}

function formScreen({ locale, session, name, titleKey, leadKey, fields, submitKey, submitting, error, fieldErrors, links }) {
  const loc = normalizeLocale(locale);
  return {
    name,
    header: header(loc),
    tabs: tabBar(loc, name, session?.status),
    title: t(loc, titleKey),
    lead: leadKey ? t(loc, leadKey) : null,
    fields: fields.map((f) => ({
      name: f.name,
      label: t(loc, f.labelKey),
      kind: f.kind,
      secure: f.kind === "password",
      autoComplete: f.autoComplete ?? "off",
      value: "", // never prefilled — least of all passwords/tokens
      error: fieldErrors?.[f.name] ? t(loc, fieldErrors[f.name]) : null,
    })),
    submit: { label: t(loc, submitKey), busy: submitting === true },
    error: error ? errorText(loc, error) : null,
    links: (links ?? []).map((l) => ({
      id: l.id, label: t(loc, l.labelKey), route: { name: l.route, params: {} },
    })),
  };
}

export function loginScreen({ locale, session, submitting = false, error = null, fieldErrors = {} }) {
  const loc = normalizeLocale(locale);
  const screen = formScreen({
    locale: loc, session, name: "login",
    titleKey: "auth.login.title", leadKey: "auth.login.lead",
    fields: [
      { name: "email", labelKey: "field.email", kind: "email", autoComplete: "email" },
      { name: "password", labelKey: "field.password", kind: "password", autoComplete: "current-password" },
      { name: "rememberMe", labelKey: "field.rememberMe", kind: "checkbox" },
    ],
    submitKey: "auth.login.submit", submitting, error, fieldErrors,
    links: [
      { id: "register", labelKey: "auth.noAccount", route: "register" },
      { id: "recovery", labelKey: "auth.forgot", route: "recovery" },
    ],
  });
  screen.submit.label = t(loc, submitting ? "auth.login.submitting" : "auth.login.submit");
  return screen;
}

export function registerScreen({ locale, session, submitting = false, error = null, fieldErrors = {}, termsState = null }) {
  const loc = normalizeLocale(locale);
  const screen = formScreen({
    locale: loc, session, name: "register",
    titleKey: "auth.register.title", leadKey: "auth.register.lead",
    fields: [
      { name: "displayName", labelKey: "field.displayName", kind: "text", autoComplete: "name" },
      { name: "handle", labelKey: "field.handle", kind: "text", autoComplete: "username" },
      { name: "email", labelKey: "field.email", kind: "email", autoComplete: "email" },
      { name: "phone", labelKey: "field.phone", kind: "tel", autoComplete: "tel" },
      { name: "dateOfBirth", labelKey: "field.dateOfBirth", kind: "date", autoComplete: "bday" },
      { name: "password", labelKey: "field.password", kind: "password", autoComplete: "new-password" },
      { name: "termsAccepted", labelKey: "field.termsAccepted", kind: "checkbox" },
    ],
    submitKey: "auth.register.submit", submitting, error, fieldErrors,
    links: [{ id: "login", labelKey: "auth.haveAccount", route: "login" }],
  });
  screen.submit.label = t(loc, submitting ? "auth.register.submitting" : "auth.register.submit");
  // Consent version is the server's word (GET /identity/terms via
  // terms.js). Until it loads — or if loading failed — the version
  // is unknown, the error/retry shows, and submit stays disabled:
  // there is no client-side fallback version to consent to.
  const terms = termsState ?? TERMS_UNKNOWN;
  const versionKnown = Boolean(terms.current?.version);
  screen.terms = {
    state: versionKnown ? "ready" : terms.error ? "error" : "unknown",
    version: versionKnown ? terms.current.version : null,
    versionLabel: versionKnown
      ? `${t(loc, "terms.currentVersion")}: ${terms.current.version}`
      : t(loc, "terms.versionUnknown"),
    // Server boolean/kind verbatim; unknown stays null, and the
    // placeholder notice shows only on the server's true.
    placeholder: typeof terms.current?.placeholder === "boolean"
      ? terms.current.placeholder : null,
    placeholderNotice: terms.current?.placeholder === true
      ? t(loc, "terms.placeholder") : null,
    consentKind: terms.current?.consentKind ?? null,
    consentKindLabel: consentKindLabel(loc, terms.current?.consentKind),
    consentChecked: terms.consentChecked === true,
    error: !versionKnown && terms.error ? errorText(loc, terms.error)
      : fieldErrors?.termsVersion ? t(loc, fieldErrors.termsVersion) : null,
    retryLabel: versionKnown ? null : t(loc, "terms.loadRetry"),
  };
  const consentField = screen.fields.find((f) => f.name === "termsAccepted");
  consentField.checked = terms.consentChecked === true;
  consentField.disabled = !versionKnown;
  if (versionKnown) {
    consentField.label = `${t(loc, "field.termsAccepted")} (${terms.current.version})`;
  }
  screen.submit.enabled = versionKnown && submitting !== true;
  return screen;
}

export function recoveryScreen({ locale, session, submitting = false, error = null, fieldErrors = {} }) {
  const loc = normalizeLocale(locale);
  return formScreen({
    locale: loc, session, name: "recovery",
    titleKey: "auth.recovery.title", leadKey: "auth.recovery.lead",
    fields: [{ name: "email", labelKey: "field.email", kind: "email", autoComplete: "email" }],
    submitKey: "auth.recovery.submit", submitting, error, fieldErrors,
    links: [{ id: "login", labelKey: "auth.backToLogin", route: "login" }],
  });
}

/** List screen from a real API answer only. `result` is one of
 * { status:"loading" } | { status:"error", error } |
 * { status:"ready", items:[...] } — items are passed through
 * untouched; this layer invents none. */
export function notificationsScreen({ locale, session, result, tenantId }) {
  const loc = normalizeLocale(locale);
  const base = {
    name: "notifications",
    header: header(loc),
    tabs: tabBar(loc, "notifications", session?.status),
    title: t(loc, "notifications.title"),
    // Wave 27 notification -> my-invites path: an invite arrives
    // as a tenant_invite inbox item (readable tenant-less via
    // the server's own-inbox) and tapping it routes to
    // my-invites, where accept/decline run against the server
    // list. This standing entry also stands in EVERY state
    // below — tenant-less, empty, error — for invites whose
    // notification was suppressed/queued or already read. It
    // claims no invite exists; the list itself is the server's.
    myInvitesLead: t(loc, "notifications.myInvitesLead"),
    myInvitesAction: { label: t(loc, "notifications.myInvitesAction"),
      route: { name: "my-invites", params: {} } },
  };
  if (result?.status === "no-tenant") {
    return { ...base, ...noTenantState(loc) };
  }
  if (result?.status === "ready" && Array.isArray(result.items)) {
    return { ...base, state: result.items.length === 0 ? "empty" : "ready",
      // Rows verbatim, plus the tap route navigation.js allows
      // for that row's templateId (null = no destination claimed).
      items: result.items.map((item) => (
        { ...item, actionRoute: routeForNotification(item) })),
      emptyLabel: result.items.length === 0 ? t(loc, "notifications.empty") : null,
      error: null };
  }
  if (result?.status === "error") {
    return { ...base, state: "error", items: [], emptyLabel: null,
      error: errorText(loc, result.error),
      retryLabel: t(loc, "common.retry") };
  }
  return { ...base, state: "loading", items: [], emptyLabel: null,
    error: null, loadingLabel: t(loc, "common.loading") };
}

export function profileScreen({ locale, session, profile = null, error = null, platformPermissions = null }) {
  const loc = normalizeLocale(locale);
  return {
    name: "profile",
    header: header(loc),
    tabs: tabBar(loc, "profile", session?.status),
    title: t(loc, "profile.title"),
    signedIn: session?.status === "signedIn",
    signedOutLabel: session?.status === "signedIn" ? null : t(loc, "auth.signedOut"),
    emailUnverifiedNotice: session?.status === "signedIn" && session.emailVerified !== true
      ? t(loc, "notice.emailUnverified") : null,
    // Only fields the server actually sent; missing stays null.
    displayName: typeof profile?.displayName === "string" ? profile.displayName : null,
    handle: typeof profile?.handle === "string" ? profile.handle : null,
    avatarUrl: typeof profile?.avatarUrl === "string" && profile.avatarUrl ? profile.avatarUrl : null,
    error: error ? errorText(loc, error) : null,
    actions: session?.status === "signedIn" ? [
      { id: "tenants", label: t(loc, "home.ctaTenants"), route: { name: "tenants", params: {} } },
      { id: "tenant-members", label: t(loc, "member.title"), route: { name: "tenant-members", params: {} } },
      { id: "security", label: t(loc, "security.title"), route: { name: "security", params: {} } },
      { id: "payout-destinations", label: t(loc, "payout.title"), route: { name: "payout-destinations", params: {} } },
      { id: "terms", label: t(loc, "terms.title"), route: { name: "terms", params: {} } },
      // Platform kill-switch is offered only to audit-permission
      // holders; everyone else never sees the entry.
      ...(canReadKillSwitch(platformPermissions)
        ? [{ id: "kill-switch", label: t(loc, "killSwitch.title"),
            route: { name: "kill-switch", params: {} } }]
        : []),
      // POST-only kill-switch systems: same audit gate.
      ...(canReadKillSwitch(platformPermissions)
        ? [{ id: "kill-switch-post-only", label: t(loc, "postOnly.title"),
            route: { name: "kill-switch-post-only", params: {} } }]
        : []),
      // Ops summary likewise: audit-permission holders only.
      ...(canReadOpsSummary(platformPermissions)
        ? [{ id: "ops-summary", label: t(loc, "ops.title"),
            route: { name: "ops-summary", params: {} } }]
        : []),
      // Ops tenant actions: any platform.tenant.* holder only.
      ...(canViewOpsTenants(platformPermissions)
        ? [{ id: "ops-tenants", label: t(loc, "opsTenants.title"),
            route: { name: "ops-tenants", params: {} } }]
        : []),
    ] : [],
    logout: session?.status === "signedIn" ? { label: t(loc, "auth.logout") } : null,
  };
}

export function settingsScreen({ locale, session, theme }) {
  const loc = normalizeLocale(locale);
  return {
    name: "settings",
    header: header(loc),
    tabs: tabBar(loc, "settings", session?.status),
    title: t(loc, "settings.title"),
    language: { label: t(loc, "settings.language"), toggle: languageToggle(loc) },
    theme: {
      label: t(loc, "settings.theme"),
      current: theme,
      options: ["light", "dark", "paper"].map((id) => ({
        id, label: t(loc, `theme.${id}`), selected: id === theme,
      })),
    },
  };
}

export function notFoundScreen({ locale, session }) {
  const loc = normalizeLocale(locale);
  return {
    name: "not-found",
    header: header(loc),
    tabs: tabBar(loc, "not-found", session?.status),
    title: t(loc, "notFound.title"),
    body: t(loc, "notFound.body"),
    action: { label: t(loc, "tab.home"), route: { name: "home", params: {} } },
  };
}

/** Resolve a route to its screen model, applying the auth guard.
 * `context` carries { locale, session, modulesState, ... } and the
 * per-screen data the shell fetched. Returns { screen, redirectedFrom }. */
export function screenForRoute(route, context) {
  const { route: guarded, redirectedFrom } = guardRoute(route, context.session?.status);
  const ctx = { ...context, slug: guarded.params.slug,
    // null is meaningful (confirmed tenant-less); only a session
    // that never reported tenantId leaves it undefined.
    tenantId: context.tenantId !== undefined
      ? context.tenantId : context.session?.tenantId };
  const builders = {
    "home": homeScreen, "systems": systemsScreen, "module": moduleScreen,
    "login": loginScreen, "register": registerScreen, "recovery": recoveryScreen,
    "reset": recoveryScreen, "notifications": notificationsScreen,
    "profile": profileScreen, "settings": settingsScreen, "not-found": notFoundScreen,
    "tenants": tenantPickerScreen, "tenant-create": tenantCreateScreen,
    "tenant-members": tenantMembersScreen,
    "my-invites": (ctx) => tenantMembersScreen(
      { ...ctx, focusSection: "my-invites" }),
    "learning": learningScreen, "security": securityScreen,
    "payout-destinations": payoutDestinationsScreen,
    "terms": termsScreen, "login-mfa": loginMfaScreen,
    "kill-switch": killSwitchScreen, "ops-summary": opsSummaryScreen,
    "kill-switch-post-only": postOnlyKillSwitchScreen,
    "ops-tenants": opsTenantsScreen,
  };
  return { screen: builders[guarded.name](ctx), redirectedFrom };
}

/* ---- Wave 22: tenant picker / create, learning, security ---- */

/** Honest tenant-less state shared by notifications + learning:
 * no rows, no counts, a direct route to the picker. */
function noTenantState(loc) {
  return {
    state: "no-tenant",
    items: [],
    emptyLabel: t(loc, "noTenant.body"),
    noTenantTitle: t(loc, "noTenant.title"),
    action: { label: t(loc, "noTenant.action"),
      route: { name: "tenants", params: {} } },
    error: null,
  };
}

const TENANT_STATUS_KEYS = {
  draft: "tenant.status.draft",
  pending_review: "tenant.status.pending_review",
  active: "tenant.status.active",
  suspended: "tenant.status.suspended",
  closed: "tenant.status.closed",
};
const TENANT_ROLE_KEYS = {
  owner: "tenant.role.owner", admin: "tenant.role.admin",
  manager: "tenant.role.manager", member: "tenant.role.member",
  viewer: "tenant.role.viewer",
};

/** Picker from tenant.js state. `current` is marked only for the
 * server-confirmed currentTenantId; switching/unconfirmed states
 * say so and never mark the target as current. */
export function tenantPickerScreen({ locale, session, tenantState }) {
  const loc = normalizeLocale(locale);
  const state = tenantState ?? { status: "unknown", tenants: [], currentTenantId: null };
  const items = (state.tenants ?? []).map((tenant) => {
    const current = state.currentTenantId === tenant.id;
    const canSubmitReview = tenant.status === "draft"
      && ["owner", "admin"].includes(tenant.role);
    return {
      id: tenant.id,
      slug: tenant.slug,
      displayName: tenant.displayName,
      kindLabel: TENANT_KINDS.includes(tenant.kind)
        ? t(loc, `tenant.kind.${tenant.kind}`) : tenant.kind,
      status: tenant.status,
      statusLabel: t(loc, TENANT_STATUS_KEYS[tenant.status] ?? "tenant.status.draft"),
      role: tenant.role ?? null,
      roleLabel: tenant.role ? t(loc, TENANT_ROLE_KEYS[tenant.role]) : null,
      memberCount: tenant.memberCount,
      membersLabel: t(loc, "tenant.members"),
      current,
      currentLabel: current ? t(loc, "tenant.current") : null,
      pendingReviewNotice: tenant.status === "pending_review"
        ? t(loc, "tenant.pendingReviewNotice") : null,
      switchAction: current || tenant.status === "suspended"
          || tenant.status === "closed" ? null : {
            label: state.status === "switching" && state.switchingToId === tenant.id
              ? t(loc, "tenant.switching") : t(loc, "tenant.switch"),
            busy: state.status === "switching",
            tenantId: tenant.id,
          },
      submitReviewAction: canSubmitReview ? {
        label: t(loc, "tenant.submitReview"), tenantId: tenant.id,
      } : null,
    };
  });
  return {
    name: "tenants",
    header: header(loc),
    tabs: tabBar(loc, "profile", session?.status),
    title: t(loc, "tenant.title"),
    lead: t(loc, "tenant.lead"),
    state: state.status,
    currentTenantId: state.currentTenantId ?? null,
    noneLabel: state.status === "ready" && !state.currentTenantId
      ? t(loc, "tenant.none") : null,
    unconfirmedLabel: state.status === "unconfirmed"
      ? t(loc, "tenant.unconfirmed") : null,
    recheckAction: state.status === "unconfirmed"
      ? { label: t(loc, "tenant.recheck") } : null,
    loadingLabel: ["unknown", "loading"].includes(state.status)
      ? t(loc, "common.loading") : null,
    emptyLabel: state.status === "ready" && items.length === 0
      ? t(loc, "tenant.empty") : null,
    items,
    createAction: { label: t(loc, "tenant.create"),
      route: { name: "tenant-create", params: {} } },
    error: state.error ? errorText(loc, state.error) : null,
  };
}

/** Create-draft form. `createdTenant` (server answer) switches the
 * model to the honest draft state with a submit-review action —
 * never an "active/live" claim. */
export function tenantCreateScreen({
  locale, session, submitting = false, error = null,
  fieldErrors = {}, createdTenant = null,
}) {
  const loc = normalizeLocale(locale);
  const screen = formScreen({
    locale: loc, session, name: "tenant-create",
    titleKey: "tenant.createTitle", leadKey: "tenant.createLead",
    fields: [
      { name: "displayName", labelKey: "field.tenantName", kind: "text" },
      { name: "slug", labelKey: "field.tenantSlug", kind: "text" },
      { name: "kind", labelKey: "field.tenantKind", kind: "select" },
      { name: "timezone", labelKey: "field.timezone", kind: "text" },
    ],
    submitKey: "tenant.createSubmit", submitting, error, fieldErrors,
    links: [{ id: "tenants", labelKey: "tenant.title", route: "tenants" }],
  });
  screen.tabs = tabBar(loc, "profile", session?.status);
  screen.submit.label = t(loc, submitting ? "tenant.creating" : "tenant.createSubmit");
  screen.kindOptions = TENANT_KINDS.map((id) => ({
    id, label: t(loc, `tenant.kind.${id}`),
  }));
  screen.created = createdTenant ? {
    id: createdTenant.id,
    slug: createdTenant.slug,
    displayName: createdTenant.displayName,
    status: createdTenant.status,
    statusLabel: t(loc, TENANT_STATUS_KEYS[createdTenant.status] ?? "tenant.status.draft"),
    notice: createdTenant.status === "pending_review"
      ? t(loc, "tenant.pendingReviewNotice") : t(loc, "tenant.draftNotice"),
    submitReviewAction: createdTenant.status === "draft"
      ? { label: t(loc, "tenant.submitReview"), tenantId: createdTenant.id }
      : null,
  } : null;
  return screen;
}

/** Member management from tenant-members.js state (Wave 25).
 * Rows are the server's verbatim (accountId + role + joinedAt —
 * no invented names). Manage controls render only for owner/
 * admin and never above the viewer's own rank or on the viewer
 * themself (self gets leave instead); the server still gates
 * every write and its refusal is shown verbatim. The my-invites
 * section is always present for a signed-in user: pending invites
 * addressed to them load from GET /tenants/my-invites (Wave 26)
 * with tenant name/slug/status and role verbatim, accept/decline
 * work from each row, and a handed-in inviteId remains a fallback
 * about which nothing is claimed until accept/decline answers. */
export function tenantMembersScreen({
  locale, session, membersState, fieldErrors = {}, focusSection = null,
}) {
  const loc = normalizeLocale(locale);
  const state = membersState ?? MEMBERS_UNKNOWN;
  const errors = { ...(state.fieldErrors ?? {}), ...fieldErrors };
  const fieldError = (name) => errors[name] ? t(loc, errors[name]) : null;
  const manage = canManageMembers(state.myRole);
  const myRank = TENANT_ROLE_RANK[state.myRole] ?? -1;
  const roleLabel = (role) => TENANT_ROLES.includes(role)
    ? t(loc, TENANT_ROLE_KEYS[role]) : role;
  const grantableRoles = TENANT_ROLES
    .filter((role) => TENANT_ROLE_RANK[role] <= myRank)
    .map((role) => ({ id: role, label: roleLabel(role) }));
  const busy = state.phase === "busy" || state.phase === "loading";

  const items = (state.members ?? []).map((member) => {
    const isYou = Boolean(state.myAccountId)
      && member.accountId === state.myAccountId;
    const manageable = manage && !isYou
      && TENANT_ROLE_RANK[member.role] <= myRank;
    return {
      accountId: member.accountId,
      role: member.role,
      roleLabel: roleLabel(member.role),
      joinedAt: member.joinedAt,
      joinedLabel: t(loc, "member.joined"),
      isYou,
      youLabel: isYou ? t(loc, "member.you") : null,
      roleOptions: manageable
        ? grantableRoles.filter((r) => r.id !== member.role)
          .map((r) => ({ ...r, accountId: member.accountId,
            label: `${t(loc, "member.roleChange")}: ${r.label}`,
            busy }))
        : [],
      removeAction: manageable
        ? { label: t(loc, "member.remove"),
            accountId: member.accountId, busy }
        : null,
      leaveAction: isYou
        ? { label: t(loc, "member.leave"),
            accountId: member.accountId, busy }
        : null,
    };
  });

  const inviteItems = (state.invites ?? []).map((invite) => ({
    id: invite.id,
    // SEC-37: an anonymized row names no account. targetLabel is
    // the honest display text either way — never null/undefined,
    // never the identifier that was typed.
    accountId: invite.accountId ?? null,
    source: invite.source
      ?? (invite.accountId ? "account" : "identifier"),
    // The identifier is the inviter's own typed text shown back
    // (SEC-37); null (pre-SEC-37 row) gets the hidden label.
    identifier: invite.identifier ?? null,
    anonymized: invite.anonymized === true || !invite.accountId,
    targetLabel: invite.accountId ?? invite.identifier
      ?? t(loc, "member.inviteAnonymous"),
    role: invite.role,
    roleLabel: roleLabel(invite.role),
    status: invite.status,
    statusLabel: invite.status === "pending"
      ? t(loc, "member.invitePending") : invite.status,
    expiresAt: invite.expiresAt,
    expiresLabel: t(loc, "member.inviteExpires"),
    revokeAction: manage && invite.status === "pending"
      ? { label: t(loc, "member.revoke"), inviteId: invite.id, busy }
      : null,
  }));

  const myInvite = state.myInvite ?? null;
  const myInviteItems = (state.myInvites ?? []).map((invite) => {
    const rowBusy = busy && state.busyInviteId === invite.id;
    const acceptBlocked = invite.tenantStatus === "suspended"
      ? t(loc, "member.acceptBlockedSuspended")
      : invite.tenantStatus === "closed"
        ? t(loc, "member.acceptBlockedClosed") : null;
    return {
      id: invite.id,
      tenantId: invite.tenantId,
      tenantSlug: invite.tenantSlug,
      tenantName: invite.tenantName,
      tenantStatus: invite.tenantStatus,
      tenantStatusLabel: t(loc,
        TENANT_STATUS_KEYS[invite.tenantStatus] ?? "tenant.status.draft"),
      tenantStatusFieldLabel: t(loc, "member.tenantStatus"),
      role: invite.role,
      roleLabel: roleLabel(invite.role),
      status: invite.status,
      statusLabel: invite.status === "pending"
        ? t(loc, "member.invitePending") : invite.status,
      expiresAt: invite.expiresAt,
      expiresLabel: t(loc, "member.inviteExpires"),
      createdAt: invite.createdAt,
      createdLabel: t(loc, "member.inviteCreated"),
      busy: rowBusy,
      acceptBlockedLabel: acceptBlocked,
      acceptAction: acceptBlocked === null
        ? { label: t(loc, "member.accept"), inviteId: invite.id,
            busy: rowBusy } : null,
      declineAction: { label: t(loc, "member.decline"),
        inviteId: invite.id, busy: rowBusy },
    };
  });
  return {
    name: "tenant-members",
    header: header(loc),
    tabs: tabBar(loc, focusSection === "my-invites"
      ? "notifications" : "profile", session?.status),
    focusSection,
    title: t(loc, "member.title"),
    lead: t(loc, "member.lead"),
    state: state.phase,
    tenantId: state.tenantId ?? null,
    myRole: state.myRole ?? null,
    myRoleLabel: state.myRole ? roleLabel(state.myRole) : null,
    noTenant: state.phase === "no-tenant" ? noTenantState(loc) : null,
    contextMismatchLabel: state.phase === "context-mismatch"
      ? t(loc, "member.contextMismatch") : null,
    pickAction: ["no-tenant", "context-mismatch"].includes(state.phase)
      ? { label: t(loc, "noTenant.action"),
          route: { name: "tenants", params: {} } }
      : null,
    forbiddenLabel: state.phase === "forbidden"
      ? t(loc, "member.forbidden") : null,
    loadingLabel: ["unknown", "loading"].includes(state.phase)
      && state.members === null ? t(loc, "common.loading") : null,
    readOnlyNotice: state.myRole === "manager"
      && state.members !== null ? t(loc, "member.readOnlyNotice") : null,
    items,
    emptyLabel: state.members !== null && items.length === 0
      ? t(loc, "member.empty") : null,
    invitesTitle: manage ? t(loc, "member.invitesTitle") : null,
    inviteItems: manage ? inviteItems : [],
    invitesEmptyLabel: manage && state.invites !== null
      && inviteItems.length === 0 ? t(loc, "member.invitesEmpty") : null,
    invitesError: state.invitesError
      ? errorText(loc, state.invitesError) : null,
    invitesStaleHint: manage && state.invitesStale
      ? t(loc, "member.invitesStaleHint") : null,
    invitesAnonymousNote: manage
      && inviteItems.some((i) => i.anonymized)
      ? t(loc, "member.invitesAnonymousNote") : null,
    // Wave 27: email/handle invite. The lead states the uniform
    // answer plainly — existence is never revealed here.
    inviteByIdentifierForm: manage && state.members !== null ? {
      title: t(loc, "member.inviteByIdentifierTitle"),
      lead: t(loc, "member.inviteByIdentifierLead"),
      fields: [
        { name: "identifier", label: t(loc, "field.identifier"),
          kind: "text", value: "", error: fieldError("identifier") },
        { name: "role", label: t(loc, "field.memberRole"),
          kind: "select", value: "", error: fieldError("role") },
      ],
      roleOptions: grantableRoles,
      submit: { label: t(loc, "member.inviteByIdentifierSubmit"), busy },
    } : null,
    inviteForm: manage && state.members !== null ? {
      title: t(loc, "member.inviteTitle"),
      lead: t(loc, "member.inviteLead"),
      fields: [
        { name: "accountId", label: t(loc, "field.accountId"),
          kind: "text", value: "", error: fieldError("accountId") },
        { name: "role", label: t(loc, "field.memberRole"),
          kind: "select", value: "", error: fieldError("role") },
      ],
      roleOptions: grantableRoles,
      submit: { label: t(loc, "member.inviteSubmit"), busy },
    } : null,
    myInvite: {
      title: t(loc, "member.myInviteTitle"),
      lead: t(loc, "member.myInviteLead"),
      listState: state.myInvitesStatus ?? "unknown",
      items: myInviteItems,
      loadingLabel: state.myInvitesStatus === "loading"
          && state.myInvites === null ? t(loc, "common.loading") : null,
      unknownLabel: state.myInvites === null
          && state.myInvitesStatus !== "loading"
          && state.myInvitesStatus !== "error"
        ? t(loc, "member.myInvitesUnknown") : null,
      emptyLabel: state.myInvites !== null && myInviteItems.length === 0
        ? t(loc, "member.myInvitesEmpty") : null,
      listError: state.myInvitesError
        ? errorText(loc, state.myInvitesError) : null,
      retryLabel: state.myInvitesStatus === "error"
        ? t(loc, "common.retry") : null,
      field: { name: "inviteId", label: t(loc, "field.inviteId"),
        kind: "text", value: myInvite?.inviteId ?? "",
        error: fieldError("inviteId") },
      status: myInvite?.status ?? null,
      tenantId: myInvite?.tenantId ?? null,
      role: myInvite?.role ?? null,
      roleLabel: myInvite?.role ? roleLabel(myInvite.role) : null,
      acceptAction: myInvite?.status !== "accepted"
          && myInvite?.status !== "declined"
        ? { label: t(loc, "member.accept"), busy } : null,
      declineAction: myInvite?.status !== "accepted"
          && myInvite?.status !== "declined"
        ? { label: t(loc, "member.decline"), busy } : null,
      pickAction: myInvite?.status === "accepted"
        ? { label: t(loc, "noTenant.action"),
            route: { name: "tenants", params: {} } }
        : null,
    },
    notice: state.notice ? t(loc, state.notice) : null,
    error: state.error ? errorText(loc, state.error) : null,
    retryLabel: state.phase === "error" ? t(loc, "common.retry") : null,
  };
}

/** Learning from loadLearning() result; tenant-less is the honest
 * picker-pointing empty state, rows are the API's untouched. */
export function learningScreen({ locale, session, result, tenantId }) {
  const loc = normalizeLocale(locale);
  const base = {
    name: "learning",
    header: header(loc),
    tabs: tabBar(loc, "systems", session?.status),
    title: t(loc, "learning.title"),
    coursesTitle: t(loc, "learning.courses"),
    enrollmentsTitle: t(loc, "learning.myEnrollments"),
  };
  if (tenantId === null || result?.status === "no-tenant") {
    return { ...base, ...noTenantState(loc), courses: [], enrollments: [] };
  }
  if (result?.status === "ready") {
    return { ...base, state: "ready", error: null,
      courses: result.courses, enrollments: result.enrollments,
      emptyCoursesLabel: result.courses.length === 0
        ? t(loc, "learning.emptyCourses") : null,
      emptyEnrollmentsLabel: result.enrollments.length === 0
        ? t(loc, "learning.emptyEnrollments") : null };
  }
  if (result?.status === "error") {
    return { ...base, state: "error", courses: [], enrollments: [],
      error: errorText(loc, result.error), retryLabel: t(loc, "common.retry") };
  }
  return { ...base, state: "loading", courses: [], enrollments: [],
    error: null, loadingLabel: t(loc, "common.loading") };
}

/** Step-up + MFA screen from security.js state. Password/code
 * fields are secure and never prefilled; the enroll secret and
 * backup codes render only in their shown-once phases. */
export function securityScreen({
  locale, session, securityState, stepUpMethod = null, fieldErrors = {},
}) {
  const loc = normalizeLocale(locale);
  const state = securityState ?? { phase: "unknown", mfa: null };
  // SEC-35: password-only step-up is refused when MFA is active,
  // so the prompt defaults to the TOTP method for MFA accounts.
  const effectiveStepUpMethod = stepUpMethod
    ?? (state.mfa?.enabled ? "totp" : "password");
  const busy = state.phase === "busy" || state.phase === "loading";
  const field = (name, labelKey, kind = "password") => ({
    name, label: t(loc, labelKey), kind,
    secure: kind === "password", autoComplete: "off", value: "",
    error: fieldErrors?.[name] ? t(loc, fieldErrors[name]) : null,
  });
  const mfaStatusLabel = state.mfa === null || state.mfa === undefined
    ? t(loc, "mfa.unknown")
    : state.mfa.enabled ? t(loc, "mfa.enabled")
    : state.mfa.pending ? t(loc, "mfa.pending") : t(loc, "mfa.disabled");
  return {
    name: "security",
    header: header(loc),
    tabs: tabBar(loc, "profile", session?.status),
    title: t(loc, "security.title"),
    lead: t(loc, "security.lead"),
    phase: state.phase,
    busy,
    error: state.error ? errorText(loc, state.error) : null,
    stepUp: {
      methods: ["password", "totp", "backup_code"].map((id) => ({
        id, label: t(loc, `security.method.${id}`),
        selected: id === effectiveStepUpMethod,
      })),
      field: effectiveStepUpMethod === "totp"
        ? field("totpCode", "field.totpCode", "text")
        : effectiveStepUpMethod === "backup_code"
          ? field("backupCode", "field.backupCode", "text")
          : field("password", "field.password"),
      submit: { label: t(loc, busy ? "common.busy" : "security.stepUp"), busy },
      doneLabel: state.stepUp ? t(loc, "security.stepUpDone") : null,
      verifiedAt: state.stepUp?.stepUpVerifiedAt ?? null,
      method: state.stepUp?.method ?? null,
    },
    mfa: {
      title: t(loc, "mfa.title"),
      statusLabel: mfaStatusLabel,
      enabled: state.mfa?.enabled === true,
      pending: state.mfa?.pending === true,
      enroll: state.mfa && !state.mfa.enabled
          && state.phase !== "enroll-secret" ? {
            lead: t(loc, "mfa.enrollLead"),
            field: field("enrollPassword", "field.password"),
            submit: { label: t(loc, "mfa.enroll"), busy },
          } : null,
      enrollSecret: state.phase === "enroll-secret" && state.enrollSecret ? {
        secret: state.enrollSecret.secret,
        otpauthUri: state.enrollSecret.otpauthUri,
        warning: t(loc, "mfa.secretOnce"),
        confirmField: field("code", "field.mfaCode", "text"),
        confirmSubmit: { label: t(loc, "mfa.confirm"), busy },
        dismiss: { label: t(loc, "mfa.dismissSecret") },
      } : null,
      disable: state.mfa?.enabled ? {
        lead: t(loc, "mfa.disableLead"),
        passwordField: field("disablePassword", "field.password"),
        codeField: field("disableCode", "field.totpCode", "text"),
        submit: { label: t(loc, "mfa.disable"), busy },
      } : null,
      backupCodesAction: state.mfa?.enabled && state.phase !== "backup-codes" ? {
        passwordField: field("backupPassword", "field.password"),
        // SEC-35: reissue with MFA active also needs a second factor.
        codeField: field("backupTotpCode", "field.totpCode", "text"),
        submit: { label: t(loc, "mfa.backupCodes"), busy },
      } : null,
      backupCodes: state.phase === "backup-codes" && state.backupCodes ? {
        codes: state.backupCodes,
        warning: t(loc, "mfa.backupOnce"),
        dismiss: { label: t(loc, "mfa.dismissCodes") },
      } : null,
    },
  };
}

/* ---- Wave 23: payout destinations, terms, MFA login challenge ---- */

const DESTINATION_STATUS_KEYS = {
  pending_verification: "payout.status.pending_verification",
  verified: "payout.status.verified",
  rejected: "payout.status.rejected",
  disabled: "payout.status.disabled",
};

/** Payout destinations from payout.js state. Statuses render only
 * the server's word; ops verify/reject appears only behind the
 * platform permission and never on the viewer's own destination;
 * a STEP_UP_REQUIRED answer surfaces the prompt step (one proof
 * field, secure, never prefilled) instead of a dead error. */
export function payoutDestinationsScreen({
  locale, session, payoutState, tenantId, stepUpMethod = null,
  fieldErrors = {},
}) {
  // SEC-35: after an MFA_REQUIRED answer the prompt defaults to the
  // TOTP method — password alone cannot step up an MFA account.
  const effectiveStepUpMethod = stepUpMethod
    ?? (payoutState?.stepUpFactorRequired ? "totp" : "password");
  const loc = normalizeLocale(locale);
  const state = payoutState ?? { phase: "unknown", destinations: null };
  const base = {
    name: "payout-destinations",
    header: header(loc),
    tabs: tabBar(loc, "profile", session?.status),
    title: t(loc, "payout.title"),
    lead: t(loc, "payout.lead"),
  };
  if (tenantId === null || state.phase === "no-tenant") {
    return { ...base, ...noTenantState(loc), destinations: [],
      register: null, stepUpPrompt: null, payoutRequest: null };
  }
  const busy = state.phase === "busy" || state.phase === "loading";
  const field = (name, labelKey, kind = "text") => ({
    name, label: t(loc, labelKey), kind,
    secure: kind === "password", autoComplete: "off", value: "",
    error: fieldErrors?.[name] ? t(loc, fieldErrors[name]) : null,
  });
  const destinations = Array.isArray(state.destinations)
    ? state.destinations.map((d) => {
      const own = Boolean(session?.accountId)
        && d.ownerAccountId === session.accountId;
      const ops = canOpsReviewDestination(
        d, session?.accountId, state.platformPermissions);
      return {
        id: d.id,
        label: d.label ?? d.destinationRef,
        destinationRef: d.destinationRef,
        last4: d.last4 ?? null,
        status: d.status,
        statusLabel: t(loc, DESTINATION_STATUS_KEYS[d.status]
          ?? "payout.status.pending_verification"),
        usableForPayout: d.status === "verified",
        own,
        ownerLabel: !own && d.ownerAccountId
          ? `${t(loc, "payout.owner")}: ${d.ownerAccountId}` : null,
        rejectionReason: d.rejectionReason ?? null,
        verificationRef: d.verificationRef ?? null,
        createdAt: d.createdAt ?? null,
        disableAction: d.status !== "disabled"
          ? { label: t(loc, "payout.disable"), destinationId: d.id, busy }
          : null,
        verifyAction: ops ? {
          label: t(loc, "payout.verify"), destinationId: d.id, busy,
          field: field("verificationRef", "field.verificationRef"),
        } : null,
        rejectAction: ops ? {
          label: t(loc, "payout.reject"), destinationId: d.id, busy,
          field: field("reason", "field.rejectionReason"),
        } : null,
      };
    }) : [];
  return {
    ...base,
    phase: state.phase,
    busy,
    state: state.phase === "error" ? "error"
      : state.destinations === null || state.destinations === undefined
        ? "loading"
        : destinations.length === 0 ? "empty" : "ready",
    destinations,
    emptyLabel: Array.isArray(state.destinations) && destinations.length === 0
      ? t(loc, "payout.destNone") : null,
    loadingLabel: state.destinations === null || state.destinations === undefined
      ? t(loc, "common.loading") : null,
    notice: state.notice ? t(loc, state.notice) : null,
    error: state.error && state.phase !== "step-up-required"
      ? errorText(loc, state.error) : null,
    permissionsError: state.permissionsError
      ? errorText(loc, state.permissionsError) : null,
    register: {
      title: t(loc, "payout.registerTitle"),
      hint: t(loc, "payout.destRefHint"),
      fields: [
        field("destinationRef", "field.destinationRef"),
        field("label", "field.destinationLabel"),
        field("last4", "field.last4"),
      ],
      submit: { label: t(loc, busy ? "common.busy" : "payout.register"), busy },
    },
    stepUpPrompt: state.phase === "step-up-required" ? {
      title: t(loc, "payout.stepUpTitle"),
      lead: t(loc, "payout.stepUpLead"),
      pendingKind: state.pendingAction?.kind ?? null,
      error: state.error ? errorText(loc, state.error) : null,
      methods: ["password", "totp", "backup_code"].map((id) => ({
        id, label: t(loc, `security.method.${id}`),
        selected: id === effectiveStepUpMethod,
      })),
      field: effectiveStepUpMethod === "totp"
        ? field("totpCode", "field.totpCode")
        : effectiveStepUpMethod === "backup_code"
          ? field("backupCode", "field.backupCode")
          : field("password", "field.password", "password"),
      submit: { label: t(loc, "security.stepUp"), busy },
      dismiss: { label: t(loc, "payout.stepUpDismiss") },
    } : null,
    payoutRequest: {
      title: t(loc, "payout.requestTitle"),
      lead: t(loc, "payout.requestLead"),
      // Every destination is listed with its honest status; the
      // server refuses unverified ones and that refusal is shown.
      options: destinations.map((d) => ({
        destinationRef: d.destinationRef,
        label: `${d.label} (${d.statusLabel})`,
        status: d.status,
      })),
      amountField: field("amountMinor", "field.amountMinor"),
      submit: { label: t(loc, busy ? "common.busy" : "payout.requestSubmit"), busy },
      lastPayout: state.lastPayout ? {
        id: state.lastPayout.id, status: state.lastPayout.status,
        amountMinor: state.lastPayout.amountMinor,
        currency: state.lastPayout.currency,
        destinationRef: state.lastPayout.destinationRef,
      } : null,
    },
  };
}

const TERMS_ACCEPTANCE_KEYS = {
  "unknown": "terms.acceptance.unknown",
  "not-reported": "terms.acceptance.notReported",
  "consent-submitted": "terms.acceptance.consentSubmitted",
  "accepted-current": "terms.acceptance.acceptedCurrent",
  "accepted-older": "terms.acceptance.acceptedOlder",
  "reconsent-required": "terms.acceptance.reconsentRequired",
  "not-accepted": "terms.acceptance.notAccepted",
};

/** Terms from terms.js state: current version, placeholder and
 * consent kind stated plainly exactly as the server sent them,
 * acceptance and requiresReconsent verbatim, and the consent
 * checkbox (the accept action registration sends). No legal text
 * is shown because none is published — contentRef is named,
 * never invented. */
export function termsScreen({ locale, session, termsState, fieldErrors = {} }) {
  const loc = normalizeLocale(locale);
  const state = termsState ?? TERMS_UNKNOWN;
  return {
    name: "terms",
    header: header(loc),
    tabs: tabBar(loc, "settings", session?.status),
    title: t(loc, "terms.title"),
    lead: t(loc, "terms.lead"),
    currentVersion: state.current?.version ?? null,
    currentVersionLabel: state.current?.version
      ? t(loc, "terms.currentVersion") : t(loc, "terms.versionUnknown"),
    placeholder: typeof state.current?.placeholder === "boolean"
      ? state.current.placeholder : null,
    placeholderNotice: state.current?.placeholder === true
      ? t(loc, "terms.placeholder") : null,
    consentKind: state.current?.consentKind ?? null,
    consentKindFieldLabel: state.current?.consentKind
      ? t(loc, "terms.consentKind") : null,
    consentKindLabel: consentKindLabel(loc, state.current?.consentKind),
    contentRef: state.current?.contentRef ?? null,
    contentHash: state.current?.contentHash ?? null,
    contentRefLabel: state.current?.contentRef
      ? t(loc, "terms.contentRef") : null,
    legalText: null, // never invented; published text loads via contentRef later
    acceptanceStatus: state.acceptanceStatus,
    acceptanceLabel: t(loc, TERMS_ACCEPTANCE_KEYS[state.acceptanceStatus]
      ?? "terms.acceptance.unknown"),
    acceptedVersion: state.acceptedVersion ?? null,
    acceptedVersionLabel: state.acceptedVersion
      ? t(loc, "terms.acceptedVersion") : null,
    acceptedPlaceholder: typeof state.acceptedPlaceholder === "boolean"
      ? state.acceptedPlaceholder : null,
    acceptedConsentKind: state.acceptedConsentKind ?? null,
    acceptedConsentKindFieldLabel: state.acceptedConsentKind
      ? t(loc, "terms.acceptedConsentKind") : null,
    acceptedConsentKindLabel: consentKindLabel(
      loc, state.acceptedConsentKind),
    hasAcceptedCurrent: typeof state.hasAcceptedCurrent === "boolean"
      ? state.hasAcceptedCurrent : null,
    requiresReconsent: typeof state.requiresReconsent === "boolean"
      ? state.requiresReconsent : null,
    reconsentNotice: state.requiresReconsent === true
      ? t(loc, "terms.reconsent") : null,
    acceptedAt: state.acceptedAt ?? null,
    consent: {
      name: "termsAccepted",
      label: state.current?.version
        ? `${t(loc, "terms.accept")} (${state.current.version})`
        : t(loc, "terms.accept"),
      kind: "checkbox",
      checked: state.consentChecked === true,
      error: fieldErrors?.termsAccepted
        ? t(loc, fieldErrors.termsAccepted) : null,
    },
    acceptNote: t(loc, "terms.acceptNote"),
    acceptSubmit: session?.status === "signedIn" ? {
      label: t(loc, "terms.acceptSubmit"),
      enabled: Boolean(state.current?.version)
        && state.consentChecked === true
        && state.acceptanceStatus !== "accepted-current",
    } : null,
    error: state.error ? errorText(loc, state.error) : null,
  };
}

/** MFA login challenge second step (SEC-35). Renders only when a
 * real server challenge is in state; otherwise an honest
 * no-challenge state pointing back to login. Code fields are
 * never prefilled and the password is not asked again here. */
export function loginMfaScreen({
  locale, session, loginState, method = "totp", fieldErrors = {},
}) {
  const loc = normalizeLocale(locale);
  const state = loginState ?? { phase: "idle", challenge: null };
  const base = {
    name: "login-mfa",
    header: header(loc),
    tabs: tabBar(loc, "login-mfa", session?.status),
    title: t(loc, "auth.mfaChallenge.title"),
  };
  if (state.phase !== "challenge" || !state.challenge) {
    return { ...base, state: "no-challenge", challenge: null,
      body: t(loc, "auth.mfaChallenge.none"),
      action: { label: t(loc, "auth.backToLogin"),
        route: { name: "login", params: {} } },
      error: state.error ? errorText(loc, state.error) : null };
  }
  const methods = (state.challenge.methods ?? ["totp", "backup_code"])
    .filter((m) => m === "totp" || m === "backup_code");
  const selected = methods.includes(method) ? method : methods[0];
  return {
    ...base,
    state: "challenge",
    lead: t(loc, "auth.mfaChallenge.lead"),
    challenge: {
      methods,
      expiresAt: state.challenge.expiresAt ?? null,
    },
    signedIn: false, // not until the server answers a session
    methods: methods.map((id) => ({
      id, label: t(loc, `security.method.${id}`), selected: id === selected,
    })),
    field: selected === "backup_code"
      ? { name: "backupCode", label: t(loc, "field.backupCode"),
          kind: "text", secure: false, autoComplete: "one-time-code",
          value: "",
          error: fieldErrors?.backupCode ? t(loc, fieldErrors.backupCode) : null }
      : { name: "totpCode", label: t(loc, "field.totpCode"),
          kind: "text", secure: false, autoComplete: "one-time-code",
          value: "",
          error: fieldErrors?.totpCode ? t(loc, fieldErrors.totpCode) : null },
    submit: { label: t(loc, "auth.mfaChallenge.submit"), busy: false },
    cancel: { label: t(loc, "auth.mfaChallenge.cancel"),
      route: { name: "login", params: {} } },
    error: state.error ? errorText(loc, state.error) : null,
  };
}

/* ---- Wave 24: platform kill-switch ---- */

/** Kill-switch from kill-switch.js state. Without
 * platform.audit.read no flag state renders at all (forbidden);
 * with audit but no toggle permission it is read-only; toggle
 * actions carry a reason field that disabling requires. Flag
 * names are the server's identifiers; enabled/disabled wording
 * is localized. History rows are the server's records. */
export function killSwitchScreen({ locale, session, killSwitchState, fieldErrors = {} }) {
  const loc = normalizeLocale(locale);
  const state = killSwitchState ?? KILL_SWITCH_UNKNOWN;
  const base = {
    name: "kill-switch",
    header: header(loc),
    tabs: tabBar(loc, "profile", session?.status),
    title: t(loc, "killSwitch.title"),
    lead: t(loc, "killSwitch.lead"),
    systems: KILL_SWITCH_SYSTEMS.map((system) => {
      const mod = moduleBySlug(system.id);
      return { id: system.id,
        label: mod ? moduleTitle(loc, mod) : system.id,
        selected: system.id === state.systemId };
    }),
    systemId: state.systemId ?? null,
    phase: state.phase,
    busy: state.phase === "busy" || state.phase === "loading",
  };
  if (state.phase === "forbidden"
      || (state.platformPermissions !== null
        && !canReadKillSwitch(state.platformPermissions))) {
    return { ...base, state: "forbidden", flags: [], history: [],
      emptyLabel: t(loc, "killSwitch.forbidden"), readOnly: true,
      error: null };
  }
  const canToggle = canToggleKillSwitch(state.platformPermissions);
  const flags = state.snapshot
    ? Object.entries(state.snapshot.flags).map(([flag, enabled]) => ({
        flag,
        enabled,
        statusLabel: t(loc, enabled
          ? "killSwitch.enabled" : "killSwitch.disabled"),
        toggleAction: canToggle ? {
          label: t(loc, enabled
            ? "killSwitch.disable" : "killSwitch.enable"),
          flag,
          nextEnabled: !enabled,
          reasonRequired: enabled, // disabling requires a reason
          reasonField: {
            name: "reason", label: t(loc, "field.killSwitchReason"),
            kind: "text", secure: false, autoComplete: "off", value: "",
            error: fieldErrors?.reason ? t(loc, fieldErrors.reason) : null,
          },
          busy: base.busy,
        } : null,
      }))
    : [];
  const history = (state.snapshot?.history ?? []).slice(-20).reverse()
    .map((record) => ({
      flag: record.flag,
      value: record.value,
      statusLabel: t(loc, record.value
        ? "killSwitch.enabled" : "killSwitch.disabled"),
      byLabel: `${t(loc, "killSwitch.changedBy")}: ${record.by}`,
      reason: record.reason ?? null,
      at: record.at,
    }));
  return {
    ...base,
    state: state.phase === "error" ? "error"
      : state.snapshot ? "ready" : "loading",
    flags,
    flagLabel: t(loc, "killSwitch.flag"),
    systemLabel: t(loc, "killSwitch.system"),
    readOnly: !canToggle,
    readOnlyLabel: state.snapshot && !canToggle
      ? t(loc, "killSwitch.readOnly") : null,
    emptyLabel: state.snapshot ? null : t(loc, "killSwitch.unknown"),
    loadingLabel: state.snapshot ? null : t(loc, "common.loading"),
    history,
    historyTitle: t(loc, "killSwitch.history"),
    historyEmptyLabel: state.snapshot && history.length === 0
      ? t(loc, "killSwitch.historyEmpty") : null,
    notice: state.notice ? t(loc, state.notice) : null,
    error: state.error ? errorText(loc, state.error) : null,
  };
}

/** Ops summary screen (Wave 28) from ops-summary.js state.
 * Read-only: readiness gates + counted module state, behind the
 * platform gate. Forbidden shows no counts at all; a public-shape
 * answer says the detail was withheld; not-ready names the
 * failing gates. Exactly one language toggle (header). */
const OPS_CHECK_KEYS = Object.freeze({
  auth: "ops.check.auth", rbac: "ops.check.rbac",
  csrf: "ops.check.csrf", rateLimit: "ops.check.rateLimit",
  modulesLoaded: "ops.check.modulesLoaded",
  modulesWired: "ops.check.modulesWired",
  persistence: "ops.check.persistence", terms: "ops.check.terms",
  mail: "ops.check.mail", database: "ops.check.database",
  databaseRoles: "ops.check.databaseRoles",
});

function opsDetailLines(detail) {
  return Object.entries(detail ?? {}).map(([key, value]) => ({
    key,
    value: Array.isArray(value) ? value.join(", ") : String(value),
  }));
}

export function opsSummaryScreen({ locale, session, opsSummaryState }) {
  const loc = normalizeLocale(locale);
  const state = opsSummaryState ?? OPS_SUMMARY_UNKNOWN;
  const base = {
    name: "ops-summary",
    header: header(loc),
    tabs: tabBar(loc, "profile", session?.status),
    title: t(loc, "ops.title"),
    lead: t(loc, "ops.lead"),
    phase: state.phase,
    busy: state.phase === "loading",
  };
  if (state.phase === "forbidden"
      || (state.platformPermissions !== null
        && !canReadOpsSummary(state.platformPermissions))) {
    return { ...base, state: "forbidden", readiness: null,
      modules: null, emptyLabel: t(loc, "ops.forbidden"),
      error: null };
  }
  const counts = opsSummaryCounts(state);
  const readiness = state.readiness === null ? null : {
    ready: state.readiness.ready,
    readyLabel: t(loc, state.readiness.ready
      ? "ops.ready" : "ops.notReady"),
    detailLevel: state.readiness.detailLevel,
    detailWithheldLabel: state.readiness.detailLevel === "public"
      ? t(loc, "ops.detailWithheld") : null,
    checksTotal: counts.checksTotal,
    checksOk: counts.checksOk,
    failedChecks: counts.failedChecks,
    checks: state.readiness.checks.map((check) => ({
      name: check.name,
      label: OPS_CHECK_KEYS[check.name]
        ? t(loc, OPS_CHECK_KEYS[check.name]) : check.name,
      ok: check.ok,
      statusLabel: t(loc, check.ok ? "ops.checkOk" : "ops.checkFailed"),
      detail: opsDetailLines(check.detail),
    })),
  };
  const moduleGroup = (key, slugs) => ({
    id: key, label: t(loc, key), count: slugs.length,
    items: slugs.map((slug) => {
      const mod = moduleBySlug(slug);
      return { slug, title: mod ? moduleTitle(loc, mod) : slug };
    }),
  });
  const summary = counts.modules?.summary ?? null;
  const modules = counts.modules === null ? null : {
    reportedTotal: counts.modules.reportedTotal,
    catalogTotal: counts.modules.catalogTotal,
    groups: [
      moduleGroup("ops.modulesWired", counts.modules.wired),
      moduleGroup("ops.modulesNotWired", counts.modules.notWired),
      moduleGroup("ops.modulesLoadFailed", counts.modules.loadFailed),
      moduleGroup("ops.modulesNotReported", counts.modules.notReported),
      moduleGroup("ops.modulesUnknown", counts.modules.unknownNames),
    ],
    // Server summary verbatim counts; name lists only when the
    // server sent them (ops detail), null when withheld.
    summary: summary === null ? null : {
      detailLevel: summary.detailLevel,
      rows: [
        ["ops.summaryDiscovered", summary.discovered],
        ["ops.summaryLoaded", summary.loaded],
        ["ops.summaryNotLoaded", summary.notLoaded],
        ["ops.modulesWired", summary.wiredCount],
        ["ops.modulesLoadFailed", summary.loadFailedCount],
        ["ops.summaryWiredRoutes", summary.wiredRoutes],
      ].map(([key, value]) => ({ label: t(loc, key), value })),
      loadFailedNames: summary.loadFailedNames,
      noEntryNames: summary.noEntryNames,
      wiredNames: summary.wiredNames,
    },
  };
  return {
    ...base,
    state: state.phase === "error" ? "error"
      : readiness !== null || modules !== null ? "ready" : "loading",
    readinessTitle: t(loc, "ops.readinessTitle"),
    readiness,
    readinessError: state.readinessError
      ? errorText(loc, state.readinessError) : null,
    modulesTitle: t(loc, "ops.modulesTitle"),
    modules,
    modulesError: state.modulesError
      ? errorText(loc, state.modulesError) : null,
    emptyLabel: readiness === null && modules === null
      ? t(loc, "ops.unknown") : null,
    loadingLabel: state.phase === "loading"
      && readiness === null && modules === null
      ? t(loc, "common.loading") : null,
    error: state.error ? errorText(loc, state.error) : null,
    retryLabel: state.phase === "error" ? t(loc, "common.retry") : null,
  };
}

/** POST-only kill-switch screen (Wave 29) from
 * kill-switch-post-only.js state. Without platform.audit.read no
 * state renders at all; with audit but no toggle permission it
 * is read-only. Each row names its state source (stats/status
 * direct, miniapps audit-derived); miniapps with no platform
 * event renders unknown with BOTH explicit set actions, never
 * an assumed enabled. Reason fields follow the server's own
 * rule per system; search asks for none and says why. Exactly
 * one language toggle (header). */
const POST_ONLY_SOURCE_KEYS = Object.freeze({
  stats: "postOnly.sourceStats", status: "postOnly.sourceStatus",
  audit: "postOnly.sourceAudit",
});

export function postOnlyKillSwitchScreen(
  { locale, session, postOnlyKillSwitchState, fieldErrors = {} }) {
  const loc = normalizeLocale(locale);
  const state = postOnlyKillSwitchState ?? POST_ONLY_KILL_SWITCH_UNKNOWN;
  const base = {
    name: "kill-switch-post-only",
    header: header(loc),
    tabs: tabBar(loc, "profile", session?.status),
    title: t(loc, "postOnly.title"),
    lead: t(loc, "postOnly.lead"),
    phase: state.phase,
    busy: state.phase === "busy" || state.phase === "loading",
    busySystemId: state.busySystemId ?? null,
    counts: postOnlyKillSwitchCounts(state),
  };
  if (state.phase === "forbidden"
      || (state.platformPermissions !== null
        && !canReadKillSwitch(state.platformPermissions))) {
    return { ...base, state: "forbidden", systems: [],
      emptyLabel: t(loc, "postOnly.forbidden"), readOnly: true,
      notice: null, error: null };
  }
  const canToggle = canToggleKillSwitch(state.platformPermissions);
  const actionFor = (system, row, nextEnabled) => {
    const reasonRequired = postOnlyReasonRequired(system, nextEnabled);
    return {
      label: t(loc, nextEnabled
        ? "killSwitch.enable" : "killSwitch.disable"),
      systemId: system.id,
      nextEnabled,
      reasonRequired,
      reasonField: reasonRequired ? {
        name: "reason",
        label: t(loc, system.reasonRule === "always"
          ? "field.killSwitchReasonRequired" : "field.killSwitchReason"),
        kind: "text", secure: false, autoComplete: "off", value: "",
        error: fieldErrors?.reason ? t(loc, fieldErrors.reason) : null,
      } : null,
      busy: base.busy,
    };
  };
  const systems = POST_ONLY_KILL_SWITCH_SYSTEMS.map((system) => {
    const mod = moduleBySlug(system.id);
    const row = state.systems?.[system.id] ?? null;
    const rowError = state.systemErrors?.[system.id] ?? null;
    const detail = [];
    if (row?.killedTenants !== null && row?.killedTenants !== undefined) {
      detail.push({ label: t(loc, "postOnly.killedTenants"),
        value: row.killedTenants.length,
        items: [...row.killedTenants] });
      detail.push({ label: t(loc, "postOnly.documents"),
        value: row.documents, items: null });
      detail.push({ label: t(loc, "postOnly.terms"),
        value: row.terms, items: null });
    }
    if (row?.entries !== null && row?.entries !== undefined) {
      detail.push({ label: t(loc, "postOnly.entries"),
        value: row.entries, items: null });
    }
    return {
      id: system.id,
      label: mod ? moduleTitle(loc, mod) : system.id,
      source: system.source,
      sourceLabel: t(loc, POST_ONLY_SOURCE_KEYS[system.source]),
      enabled: row ? row.enabled : null,
      statusLabel: row === null ? t(loc, "killSwitch.unknown")
        : row.enabled === null ? t(loc, "postOnly.unknown")
        : t(loc, row.enabled
          ? "killSwitch.enabled" : "killSwitch.disabled"),
      auditUnknownLabel: row !== null && row.enabled === null
        ? t(loc, "postOnly.auditUnknown") : null,
      noReasonLabel: system.reasonRule === "never"
        ? t(loc, "postOnly.noReasonRecorded") : null,
      detail,
      killReason: row?.killReason ? {
        byLabel: `${t(loc, "killSwitch.changedBy")}: ${row.killReason.by}`,
        reason: row.killReason.reason, at: row.killReason.at,
      } : null,
      lastEvent: row?.lastEvent ? {
        label: t(loc, "postOnly.lastEvent"),
        action: row.lastEvent.action,
        byLabel: `${t(loc, "killSwitch.changedBy")}: ${row.lastEvent.actorId}`,
        reason: row.lastEvent.reason, at: row.lastEvent.at,
      } : null,
      // Known state: one flip action. Unknown (miniapps): both
      // explicit sets. Not loaded / read-only: none.
      toggleActions: canToggle && row !== null
        ? (row.enabled === null
          ? [actionFor(system, row, true), actionFor(system, row, false)]
          : [actionFor(system, row, !row.enabled)])
        : [],
      error: rowError ? errorText(loc, rowError) : null,
    };
  });
  const anyLoaded = systems.some((s) => state.systems?.[s.id] !== null
    && state.systems?.[s.id] !== undefined);
  return {
    ...base,
    state: state.phase === "error" ? "error"
      : anyLoaded ? "ready" : "loading",
    systems,
    systemLabel: t(loc, "killSwitch.system"),
    readOnly: !canToggle,
    readOnlyLabel: anyLoaded && !canToggle
      ? t(loc, "killSwitch.readOnly") : null,
    emptyLabel: anyLoaded ? null : t(loc, "killSwitch.unknown"),
    loadingLabel: anyLoaded ? null : t(loc, "common.loading"),
    notice: state.notice ? t(loc, state.notice) : null,
    error: state.error ? errorText(loc, state.error) : null,
    retryLabel: state.phase === "error" ? t(loc, "common.retry") : null,
  };
}

/** Ops tenant actions screen (Wave 30) from ops-tenants.js state.
 * No platform-wide list exists server-side, so the screen says so
 * and labels the rows as own memberships; a foreign tenant is
 * acted on by exact id in the manual form. Controls follow the
 * server's effective platform.tenant.* permissions and each
 * row's server status; read-only holders get no control.
 * Refusals carry the server code + message verbatim. Exactly one
 * language toggle (header). */
export function opsTenantsScreen(
  { locale, session, opsTenantsState, fieldErrors = {}, values = {} }) {
  const loc = normalizeLocale(locale);
  const state = opsTenantsState ?? OPS_TENANTS_UNKNOWN;
  const base = {
    name: "ops-tenants",
    header: header(loc),
    tabs: tabBar(loc, "profile", session?.status),
    title: t(loc, "opsTenants.title"),
    lead: t(loc, "opsTenants.lead"),
    phase: state.phase,
    busy: state.phase === "busy" || state.phase === "loading",
    busyAction: state.busyAction ?? null,
    counts: opsTenantsCounts(state),
  };
  if (state.phase === "forbidden"
      || (state.platformPermissions !== null
        && !canViewOpsTenants(state.platformPermissions))) {
    return { ...base, state: "forbidden", tenants: [],
      manualForm: null, lastResult: null,
      emptyLabel: t(loc, "opsTenants.forbidden"),
      notice: null, error: null, errorCode: null };
  }
  const permissions = state.platformPermissions;
  const rowFor = (tenant, { withActions }) => ({
    id: tenant.id,
    slug: tenant.slug,
    displayName: tenant.displayName || tenant.slug,
    kindLabel: TENANT_KINDS.includes(tenant.kind)
      ? t(loc, `tenant.kind.${tenant.kind}`) : tenant.kind,
    status: tenant.status,
    statusLabel: t(loc, TENANT_STATUS_KEYS[tenant.status]
      ?? "tenant.status.draft"),
    role: tenant.role ?? null,
    roleLabel: tenant.role ? t(loc, TENANT_ROLE_KEYS[tenant.role]) : null,
    membersLabel: `${t(loc, "opsTenants.members")}: `
      + `${tenant.memberCount}/${tenant.maxMembers}`,
    tenantIdLabel: `${t(loc, "opsTenants.tenantId")}: ${tenant.id}`,
    createdAt: tenant.createdAt ?? null,
    actions: withActions
      ? opsTenantActionsFor(tenant.status, permissions).map((action) => ({
          id: action,
          label: t(loc, `opsTenants.action.${action}`),
          tenantId: tenant.id,
          busy: state.busyAction === `${action}:${tenant.id}`,
        }))
      : [],
  });
  const allowedActions = opsTenantAllowedActions(permissions);
  const manualForm = allowedActions.length === 0 ? null : {
    title: t(loc, "opsTenants.manualTitle"),
    lead: t(loc, "opsTenants.manualLead"),
    fields: [
      { name: "tenantId", label: t(loc, "opsTenants.tenantId"),
        kind: "text", secure: false, autoComplete: "off",
        maxLength: 200,
        value: typeof values?.tenantId === "string" ? values.tenantId : "",
        error: fieldErrors?.tenantId ? t(loc, fieldErrors.tenantId) : null },
      { name: "action", label: t(loc, "opsTenants.actionLabel"),
        kind: "select", secure: false, autoComplete: "off",
        value: allowedActions.includes(values?.action)
          ? values.action : allowedActions[0],
        options: allowedActions.map((action) => ({
          id: action, label: t(loc, `opsTenants.action.${action}`),
          selected: action === (allowedActions.includes(values?.action)
            ? values.action : allowedActions[0]),
        })),
        error: fieldErrors?.action ? t(loc, fieldErrors.action) : null },
    ],
    submit: { label: t(loc, "opsTenants.manualSubmit"),
      busy: state.phase === "busy" },
  };
  const tenants = (state.tenants ?? []).map(
    (tenant) => rowFor(tenant, { withActions: true }));
  return {
    ...base,
    state: state.phase === "error" ? "error"
      : state.tenants !== null || state.tenantsError ? "ready" : "loading",
    noPlatformListLabel: t(loc, "opsTenants.noPlatformList"),
    viewOnly: !canReviewOpsTenants(permissions)
      && !canSuspendOpsTenants(permissions),
    viewOnlyLabel: permissions !== null
        && !canReviewOpsTenants(permissions)
        && !canSuspendOpsTenants(permissions)
      ? t(loc, "opsTenants.viewOnly") : null,
    ownTitle: t(loc, "opsTenants.ownTitle"),
    ownLead: t(loc, "opsTenants.ownLead"),
    tenants,
    tenantsError: state.tenantsError
      ? errorText(loc, state.tenantsError) : null,
    tenantsErrorCode: state.tenantsError?.code ?? null,
    listErrorLabel: state.tenantsError
      ? t(loc, "opsTenants.listError") : null,
    emptyLabel: state.tenants !== null && tenants.length === 0
      ? t(loc, "opsTenants.ownNone")
      : state.tenants === null && !state.tenantsError
        ? t(loc, "opsTenants.unknown") : null,
    loadingLabel: state.phase === "loading" && state.tenants === null
      ? t(loc, "common.loading") : null,
    manualForm,
    resultTitle: state.lastResult ? t(loc, "opsTenants.resultTitle") : null,
    lastResult: state.lastResult
      ? rowFor(state.lastResult, { withActions: false }) : null,
    notice: state.notice ? t(loc, state.notice) : null,
    error: state.error ? errorText(loc, state.error) : null,
    // Refusal code verbatim beside the server's own message.
    errorCode: state.error?.code ?? null,
    errorCodeLabel: state.error?.code
      ? `${t(loc, "opsTenants.errorCode")}: ${state.error.code}` : null,
    retryLabel: state.phase === "error" || state.tenantsError
      ? t(loc, "common.retry") : null,
  };
}

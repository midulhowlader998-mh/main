/** Wave 25 Dev4: tenant member management on #/tenants.
 * Pure render like pages.js; main.js fetches the real server answers
 * into pageState.tenants.data.{members,invites} (+ per-section errors)
 * and owns every action.
 *
 * Server contract (apps/api tenant routes.ts/service.ts, verified):
 *  - GET    /tenants/:id/members            members:read (owner/admin/manager)
 *      -> { members: [{ accountId, role, joinedAt }] }
 *  - POST   /tenants/:id/members            members:manage (owner/admin)
 *      body { accountId, role } -> 202 invite view; NO membership
 *      exists until the invited account accepts for itself.
 *  - POST   /tenants/:id/members/invite     members:manage (Wave 27 UI)
 *      body { identifier, role } — exact email or handle. Uniform
 *      202 { inviteSent: true } for existing / already-member /
 *      nonexistent targets alike; no id returned. The UI must not
 *      claim the account exists or an invite was created.
 *  - GET    /tenants/:id/invites            members:manage
 *      -> { invites: [{ id, tenantId, accountId, role, status,
 *                       expiresAt, createdAt }] } (pending only)
 *      Wave 28 / SEC-37 (probed live after the server fix landed):
 *      account-addressed rows are { source:"account", accountId,
 *      ... }; identifier-addressed rows are { source:"identifier",
 *      identifier:<the address the inviter typed>, ... } with NO
 *      accountId — and a nonexistent identifier leaves an identical
 *      entry, so the list cannot prove an account exists. Revoke
 *      travels on the row id either way. This UI also tolerates
 *      anonymous/revokeId/handle variants and, for an identifier
 *      invite, never prints an accountId even if a server answer
 *      still carried one.
 *  - POST   /tenants/invites/:inviteId/accept   invited account only
 *  - POST   /tenants/invites/:inviteId/decline  invited account only
 *  - DELETE /tenants/:id/invites/:inviteId  members:manage (revoke)
 *  - GET    /tenants/my-invites (Wave 26)   authenticated, no context
 *      -> { invites: [{ id, tenantId, tenantSlug, tenantName,
 *           tenantStatus, role, status, expiresAt, createdAt }] }
 *      pending invites addressed to the caller only (expired /
 *      accepted / declined / revoked / closed-tenant excluded).
 *  - PATCH  /tenants/:id/members/:accountId/role  roles:manage
 *      body { role }; self-change and above-rank grants are refused
 *      (ESCALATION_BLOCKED), demoting the last owner is LAST_OWNER.
 *  - DELETE /tenants/:id/members/:accountId members:manage, or self
 *      (leave); removing the last owner is LAST_OWNER.
 * Wave 26: the my-invites list above is the invite inbox; the
 * paste-an-invite-id form stays as a fallback (e.g. an id shared
 * out of band) and both paths hit the same accept/decline routes.
 *
 * Honesty rules:
 *  - Management is scoped to the session's bound tenant context
 *    (auth.me.tenantId, server-revalidated). The tenant id travels
 *    only in the route path, never in a request body.
 *  - Manage controls are offered only when the server's own tenant
 *    list reports this account as owner/admin of the bound tenant.
 *    The list sections are still fetched for every bound member, so
 *    a manager/member/viewer sees the server's real answer or its
 *    refusal verbatim — never a client-invented empty list.
 *  - Every server string (account ids, roles, invite ids, errors)
 *    is escaped, including data-* attributes. */
import { normalizeLocale, t } from "./i18n.js";
import { escapeHtml } from "./register.js";

/** Server role enum (tenant types.ts TenantRole); the server
 * re-validates and refuses above-rank grants verbatim. */
export const TENANT_ROLES = Object.freeze(
  ["owner", "admin", "manager", "member", "viewer"]);

export function validateMemberInvite(input = {}) {
  const accountId = String(input.accountId ?? "").trim();
  const role = String(input.role ?? "");
  const errors = {};
  if (!accountId || accountId.length > 200) errors.accountId = "members.accountId";
  if (!TENANT_ROLES.includes(role)) errors.role = "members.roleLabel";
  return { values: { accountId, role }, errors };
}
/** Mirror of the server's identifier shape check (tenant service
 * inviteByIdentifier): trimmed, 1..254, no whitespace/control. The
 * server stays the judge — a well-shaped but unknown identifier
 * still gets the same uniform 202, never an existence answer. */
export function validateIdentifierInvite(input = {}) {
  const identifier = String(input.identifier ?? "").trim();
  const role = String(input.role ?? "");
  const errors = {};
  if (!identifier || identifier.length > 254
      || /[\s\u0000-\u001f\u007f]/.test(identifier)) {
    errors.identifier = "members.identifier";
  }
  if (!TENANT_ROLES.includes(role)) errors.role = "members.roleLabel";
  return { values: { identifier, role }, errors };
}
export function validateMemberRole(input = {}) {
  const role = String(input.role ?? "");
  return TENANT_ROLES.includes(role)
    ? { values: { role }, errors: {} }
    : { values: { role }, errors: { role: "members.roleLabel" } };
}
export function validateInviteRespond(input = {}) {
  const inviteId = String(input.inviteId ?? "").trim();
  const intent = String(input.intent ?? "");
  const errors = {};
  if (!inviteId || inviteId.length > 200) errors.inviteId = "members.inviteId";
  if (intent !== "accept" && intent !== "decline") errors.intent = "members.inviteId";
  return { values: { inviteId, intent }, errors };
}

const busyAttr = (state, key) =>
  (state?.busy === key ? ' disabled aria-busy="true"' : "");

function sectionError(locale, error) {
  if (!error?.message) return "";
  const code = error.code ? ` (<code>${escapeHtml(error.code)}</code>)` : "";
  return `<div class="alert alert-error" role="alert"><p>${escapeHtml(t(locale, "page.sectionError"))} ${escapeHtml(error.message)}${code}</p></div>`;
}

/** One fetched section: checking / its own server error / empty / items. */
function fetched(locale, state, key, emptyKey, renderItems) {
  const data = state?.data?.[key];
  const error = state?.errors?.[key];
  if (error) return sectionError(locale, error);
  if (!state || state.status === "unknown" || state.status === "checking"
      || !Array.isArray(data)) {
    return `<div class="empty-state" role="status" aria-busy="true"><p>${escapeHtml(t(locale, "page.checking"))}</p></div>`;
  }
  if (data.length === 0) {
    return `<div class="empty-state" role="status"><p>${escapeHtml(t(locale, emptyKey))}</p></div>`;
  }
  return renderItems(data);
}

function roleOptions(locale, selected) {
  return TENANT_ROLES.map((role) =>
    `<option value="${role}"${role === selected ? " selected" : ""}>${escapeHtml(role)}</option>`).join("");
}

function memberRow(locale, state, member, index, { canManage, isSelf }) {
  const accountId = String(member?.accountId ?? "");
  const head = `<p class="member-head"><code>${escapeHtml(accountId || "—")}</code>
    <span class="state-badge">${escapeHtml(member?.role ?? "—")}</span>
    ${isSelf ? `<span class="state-badge">${escapeHtml(t(locale, "members.you"))}</span>` : ""}</p>
    <p class="muted">${escapeHtml(t(locale, "members.joined"))}: ${escapeHtml(member?.joinedAt ?? "—")}</p>`;
  if (!canManage) return `<li class="card member-card">${head}</li>`;
  const roleId = `member-role-${index}`;
  return `<li class="card member-card">${head}
    <form class="page-form member-form" data-page-form="tenant-member-role"
      data-account-id="${escapeHtml(accountId)}">
      <div class="field"><label for="${roleId}">${escapeHtml(t(locale, "members.roleLabel"))}</label>
      <select id="${roleId}" name="role">${roleOptions(locale, member?.role)}</select></div>
      <button type="submit" class="btn"${busyAttr(state, `member-role:${accountId}`)}>${escapeHtml(t(locale, "members.changeRole"))}</button>
    </form>
    ${isSelf ? "" : `<p class="cta-row"><button type="button" class="btn"
      data-action="tenant-member-remove" data-id="${escapeHtml(accountId)}"${busyAttr(state, `member-remove:${accountId}`)}>${escapeHtml(t(locale, "members.remove"))}</button></p>`}
  </li>`;
}

/** Wave 28 / SEC-37: is this list row an identifier invite whose
 * invitee must stay anonymous? True when the server marks it
 * (anonymous / invitedVia|via|source === "identifier") or simply
 * withholds the accountId. An account-id invite always carries the
 * id the inviter typed, so a missing id is never rendered as "—"
 * beside a role — it is the anonymous shape. */
export function isAnonymousInvite(invite) {
  if (!invite || typeof invite !== "object") return true;
  if (invite.anonymous === true) return true;
  const via = invite.invitedVia ?? invite.via ?? invite.source;
  if (via === "identifier" || via === "email" || via === "handle") return true;
  return typeof invite.accountId !== "string" || invite.accountId.trim() === "";
}

/** The opaque handle revoke travels on: the server's revokeId /
 * handle when it gives one, else the invite id (the pre-SEC-37
 * shape, where DELETE /tenants/:id/invites/:inviteId takes the id).
 * Empty string means the server gave no revoke path for this row. */
export function inviteRevokeHandle(invite) {
  for (const value of [invite?.revokeId, invite?.handle, invite?.id]) {
    if (typeof value === "string" && value.trim() !== "") return value;
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return "";
}

function inviteRow(locale, state, invite, canManage) {
  const anonymous = isAnonymousInvite(invite);
  const handle = inviteRevokeHandle(invite);
  // Anonymous rows never print an accountId — even if a not-yet-fixed
  // server answer carried one, the UI does not become the oracle.
  // The identifier label is the address the inviter themselves
  // typed (the server returns it for real and ghost rows alike),
  // so showing it distinguishes rows without leaking existence.
  const identifierLabel = anonymous
    && typeof invite?.identifier === "string" && invite.identifier.trim() !== ""
    ? ` <code>${escapeHtml(invite.identifier)}</code>` : "";
  const head = anonymous
    ? `<strong>${escapeHtml(t(locale, "members.inviteAnonymous"))}</strong>${identifierLabel}
    <span class="state-badge">${escapeHtml(t(locale, "members.inviteViaIdentifier"))}</span>`
    : `<code>${escapeHtml(String(invite.accountId))}</code>`;
  const refLabel = anonymous ? "members.inviteRef" : "members.inviteId";
  const revoke = !canManage ? ""
    : handle
      ? `<p class="cta-row"><button type="button" class="btn"
      data-action="tenant-invite-revoke" data-id="${escapeHtml(handle)}"${busyAttr(state, `invite-revoke:${handle}`)}>${escapeHtml(t(locale, "members.revoke"))}</button></p>`
      : `<p class="muted">${escapeHtml(t(locale, "members.revokeUnavailable"))}</p>`;
  return `<li class="card member-card">
    <p class="member-head">${head}
    <span class="state-badge">${escapeHtml(invite?.role ?? "—")}</span>
    <span class="state-badge">${escapeHtml(invite?.status ?? "—")}</span></p>
    ${anonymous ? `<p class="muted">${escapeHtml(t(locale, "members.inviteAnonymousNote"))}</p>` : ""}
    <p class="muted">${escapeHtml(t(locale, refLabel))}: <code>${escapeHtml(handle || "—")}</code> ·
    ${escapeHtml(t(locale, "members.inviteExpires"))}: ${escapeHtml(invite?.expiresAt ?? "—")}</p>
    ${revoke}
  </li>`;
}

function myInviteRow(locale, state, invite) {
  const id = String(invite?.id ?? "");
  const suspended = invite?.tenantStatus === "suspended"
    ? `<p class="muted">${escapeHtml(t(locale, "members.myInviteSuspended"))}</p>` : "";
  return `<li class="card member-card">
    <p class="member-head"><strong>${escapeHtml(invite?.tenantName ?? "—")}</strong>
    <code>${escapeHtml(invite?.tenantSlug ?? "—")}</code>
    <span class="state-badge">${escapeHtml(invite?.role ?? "—")}</span>
    <span class="state-badge">${escapeHtml(invite?.status ?? "—")}</span></p>
    <p class="muted">${escapeHtml(t(locale, "members.tenantStatus"))}: ${escapeHtml(invite?.tenantStatus ?? "—")} ·
    ${escapeHtml(t(locale, "members.inviteExpires"))}: ${escapeHtml(invite?.expiresAt ?? "—")}</p>
    ${suspended}
    <p class="cta-row">
      <button type="button" class="btn btn-primary" data-action="tenant-my-invite-accept"
        data-id="${escapeHtml(id)}"${busyAttr(state, `my-invite-accept:${id}`)}>${escapeHtml(t(locale, "members.accept"))}</button>
      <button type="button" class="btn" data-action="tenant-my-invite-decline"
        data-id="${escapeHtml(id)}"${busyAttr(state, `my-invite-decline:${id}`)}>${escapeHtml(t(locale, "members.decline"))}</button>
    </p>
  </li>`;
}

/** Member management for the bound tenant + invite respond form.
 * `auth` must already be authenticated (tenantsPage gates that). */
export function renderTenantMembers(locale, state, auth) {
  const loc = normalizeLocale(locale);
  const currentId = auth?.me?.tenantId ?? null;
  const myAccountId = auth?.me?.accountId ?? null;
  const tenants = Array.isArray(state?.data?.tenants) ? state.data.tenants : null;
  const current = currentId && tenants
    ? tenants.find((tn) => tn?.id === currentId) ?? null : null;
  const canManage = current?.role === "owner" || current?.role === "admin";

  const myInvites = fetched(loc, state, "myInvites", "members.myInvitesNone",
    (items) => `<ul class="page-list">${items.map((invite) =>
      myInviteRow(loc, state, invite)).join("")}</ul>`);
  const respond = `<section class="page-section" id="my-invites" aria-label="${escapeHtml(t(loc, "members.myInvitesTitle"))}">
  <h2>${escapeHtml(t(loc, "members.myInvitesTitle"))}</h2>
  <p class="muted">${escapeHtml(t(loc, "members.myInvitesLead"))}</p>
  ${myInvites}
  <h3>${escapeHtml(t(loc, "members.respondTitle"))}</h3>
  <p class="muted">${escapeHtml(t(loc, "members.respondLead"))}</p>
  <form class="page-form" data-page-form="tenant-invite-respond">
    <div class="field"><label for="invite-respond-id">${escapeHtml(t(loc, "members.inviteId"))}</label>
    <input id="invite-respond-id" name="inviteId" maxlength="200" required autocomplete="off"></div>
    <p class="cta-row">
      <button type="submit" class="btn btn-primary" name="intent" value="accept"${busyAttr(state, "invite-accept")}>${escapeHtml(t(loc, "members.accept"))}</button>
      <button type="submit" class="btn" name="intent" value="decline"${busyAttr(state, "invite-decline")}>${escapeHtml(t(loc, "members.decline"))}</button>
    </p>
  </form>
</section>`;

  if (!currentId) {
    return `<section class="page-section" aria-label="${escapeHtml(t(loc, "members.title"))}">
  <h2>${escapeHtml(t(loc, "members.title"))}</h2>
  <div class="alert alert-notice" role="status"><p>${escapeHtml(t(loc, "members.pickFirst"))}</p></div>
</section>${respond}`;
  }

  const members = fetched(loc, state, "members", "members.none", (items) =>
    `<ul class="page-list">${items.map((member, i) => memberRow(loc, state, member, i,
      { canManage, isSelf: myAccountId !== null && member?.accountId === myAccountId })).join("")}</ul>`);
  const invites = fetched(loc, state, "invites", "members.invitesNone", (items) =>
    `<ul class="page-list">${items.map((invite) =>
      inviteRow(loc, state, invite, canManage)).join("")}</ul>`);
  const inviteForm = canManage ? `<h4>${escapeHtml(t(loc, "members.inviteByIdentifierTitle"))}</h4>
  <form class="page-form" data-page-form="tenant-member-invite-identifier">
    <div class="field"><label for="member-invite-identifier">${escapeHtml(t(loc, "members.identifier"))}</label>
    <input id="member-invite-identifier" name="identifier" maxlength="254" required
      autocomplete="off" autocapitalize="none" spellcheck="false"
      aria-describedby="member-invite-identifier-hint">
    <p class="hint" id="member-invite-identifier-hint">${escapeHtml(t(loc, "members.identifierHint"))}</p></div>
    <div class="field"><label for="member-invite-identifier-role">${escapeHtml(t(loc, "members.roleLabel"))}</label>
    <select id="member-invite-identifier-role" name="role">${roleOptions(loc, "member")}</select></div>
    <button type="submit" class="btn btn-primary"${busyAttr(state, "member-invite-identifier")}>${escapeHtml(t(loc, "members.invite"))}</button>
  </form>
  <h4>${escapeHtml(t(loc, "members.inviteByAccountTitle"))}</h4>
  <form class="page-form" data-page-form="tenant-member-invite">
    <div class="field"><label for="member-invite-account">${escapeHtml(t(loc, "members.accountId"))}</label>
    <input id="member-invite-account" name="accountId" maxlength="200" required autocomplete="off"
      aria-describedby="member-invite-hint">
    <p class="hint" id="member-invite-hint">${escapeHtml(t(loc, "members.accountIdHint"))}</p></div>
    <div class="field"><label for="member-invite-role">${escapeHtml(t(loc, "members.roleLabel"))}</label>
    <select id="member-invite-role" name="role">${roleOptions(loc, "member")}</select></div>
    <button type="submit" class="btn btn-primary"${busyAttr(state, "member-invite")}>${escapeHtml(t(loc, "members.invite"))}</button>
  </form>` : (current
    ? `<div class="alert alert-notice" role="status"><p>${escapeHtml(t(loc, "members.manageNote"))}</p></div>`
    : "");

  return `<section class="page-section" aria-label="${escapeHtml(t(loc, "members.title"))}">
  <h2>${escapeHtml(t(loc, "members.title"))}</h2>
  <p class="muted">${escapeHtml(t(loc, "members.lead"))}</p>
  <h3>${escapeHtml(t(loc, "members.list"))}</h3>
  ${members}
  <p class="cta-row"><button type="button" class="btn" data-action="tenant-member-leave"${busyAttr(state, "member-leave")}>${escapeHtml(t(loc, "members.leave"))}</button></p>
  <h3>${escapeHtml(t(loc, "members.inviteTitle"))}</h3>
  ${inviteForm}
  <h3>${escapeHtml(t(loc, "members.invitesTitle"))}</h3>
  <p class="muted">${escapeHtml(t(loc, "members.invitesLead"))}</p>
  ${invites}
</section>${respond}`;
}

/** Tenant member management state + flows (Wave 25 Dev5;
 * Wave 26 my-invites list; Wave 27 invite by email/handle +
 * notification -> my-invites path).
 *
 * Honesty rules baked into the state machine:
 *  - Members/invites are only ever the server's rows, verbatim:
 *    a member is { accountId, role, joinedAt } (the server sends
 *    no name/handle here — none is invented), an invite is the
 *    server's pending view. Inviting adds an INVITE, never a
 *    member: membership exists only after the invited account
 *    accepts for itself (SEC-11), and this model says so.
 *  - Management is scoped to the server-confirmed current tenant
 *    (tenant.js switchTenant + /auth/me). No tenant, or a tenant
 *    that is not the confirmed current one, is an explicit local
 *    state with ZERO network calls — rows from another tenant can
 *    never render here. Loaded rows live in the tenant-scoped
 *    cache (tenant.createTenantCache), which a switch drops
 *    before its first network call; nothing is persisted.
 *  - Controls follow the server-reported own role (owner/admin
 *    manage, manager read-only, member/viewer cannot read the
 *    list), but the server is the final gate: every refusal
 *    (PERMISSION_DENIED, MEMBER_DUPLICATE, ACCOUNT_NOT_FOUND,
 *    ESCALATION_BLOCKED, LAST_OWNER, QUOTA_EXCEEDED,
 *    INVITE_INVALID…) is stored as the server's error and shown
 *    verbatim, with the previously loaded rows left standing.
 *  - "My invites" (Wave 26): GET /tenants/my-invites lists the
 *    pending invites addressed to the authenticated account,
 *    across tenants, each naming its tenant slug/name/status and
 *    role verbatim. The list is account-scoped, not tenant-scoped:
 *    it needs no tenant context, is not in the tenant cache, and
 *    a tenant switch / self-leave does not drop it. Accept/decline
 *    work from a list row by its invite id; a server-confirmed
 *    accept/decline removes exactly that row, a refusal keeps the
 *    row standing with the server error verbatim. Suspended/closed
 *    tenants stay listed with their status — accept would be
 *    refused server-side, so the screen offers decline only.
 *    A handed-in inviteId (notification / link / manual entry)
 *    still works as a fallback; its tenant and role are unknown
 *    until accept answers with them. Accepting does NOT switch
 *    tenant context — entering the tenant stays the separate
 *    me-confirmed switch flow.
 *  - Invite by email/handle (Wave 27): the server answer is
 *    uniform ({ inviteSent: true }) whether the identifier
 *    matches an account, an existing member, or nobody, and no
 *    id returns. This model therefore adds NO invite row and
 *    claims NO existence: it shows the uniform notice only and
 *    marks the loaded invite list stale (a real invite may now
 *    exist that the list does not show; a refresh re-reads the
 *    server's list, which is the manage role's own view).
 *    Actor-side refusals (permission/rank/suspended/rate limit)
 *    are verbatim. The identifier itself is never stored in
 *    state — it leaves in the request body only.
 *  - Invite list shape (Wave 28, SEC-37): identifier-created
 *    invites must not make this list an existence oracle, so a
 *    row may arrive anonymized (accountId null, invite id as the
 *    revoke handle) or be withheld from the list entirely. The
 *    model renders exactly the rows sent, never fills an
 *    anonymized row's identity from the identifier that was
 *    typed, and never reads absence as "no such account".
 *  - Notification -> my-invites (Wave 27): creating an invite
 *    enqueues a tenant_invite in-app notification (server
 *    wiring; in-app only, no mail/SMS/push claimed), readable
 *    by the invitee tenant-less through the own-inbox.
 *    tenant.loadNotifications therefore fetches tenant-less,
 *    navigation.routeForNotification maps a tenant_invite item
 *    to route "my-invites" (deep link main://my-invites,
 *    auth-guarded), which opens this screen focused on the
 *    my-invites section; the notifications screen also carries
 *    a standing my-invites entry for suppressed/read notices.
 *    The notification proves nothing by itself — accept/decline
 *    still run against the server list.
 *  - Removing yourself is leaving: on the server's { removed }
 *    the model drops the tenant cache and clears the rows,
 *    because the server unbinds the session context too.
 */
import {
  ApiError, TENANT_ROLES, validateTenantInvite,
  validateTenantInviteByIdentifier, validateTenantInviteId,
} from "./api-client.js";

/** Role rank, mirroring tenant types.ts ROLE_RANK. Used only to
 * decide which controls to offer; the server re-checks rank on
 * every write and its refusal wins. */
export const TENANT_ROLE_RANK = Object.freeze({
  owner: 40, admin: 30, manager: 20, member: 10, viewer: 0,
});

/** Owner/admin hold tenant:members:manage + tenant:roles:manage. */
export function canManageMembers(role) {
  return role === "owner" || role === "admin";
}

/** Owner/admin/manager hold tenant:members:read (service rule). */
export function canReadMembers(role) {
  return canManageMembers(role) || role === "manager";
}

export const MEMBERS_UNKNOWN = Object.freeze({
  phase: "unknown", // unknown|loading|ready|busy|no-tenant|context-mismatch|forbidden|left|error
  tenantId: null, // tenant the rows below belong to
  myAccountId: null,
  myRole: null, // server-reported own role in tenantId, null = unknown
  members: null, // server rows, null = not loaded (never a fake [])
  invites: null, // pending invites (manage roles), null = not loaded/none offered
  invitesError: null, // invite-list refusal; member list still stands
  invitesStale: false, // an identifier invite may exist unlisted
  // My invites (account-scoped): null = not loaded (never a fake
  // []), rows are the server's MyTenantInviteView verbatim.
  myInvites: null,
  myInvitesStatus: "unknown", // unknown|loading|ready|error
  myInvitesError: null, // list refusal, verbatim; rows stand
  busyInviteId: null, // invite id with an accept/decline in flight
  myInvite: null, // { inviteId, status, tenantId?, role?, accountId? }
  notice: null, // i18n key for a server-confirmed outcome
  error: null, // server error, verbatim
  fieldErrors: {},
});

export function membersReducer(state, event) {
  switch (event?.type) {
    case "load-started":
      // A different tenant than the rows on hand: drop them first,
      // so the old tenant's members can never render under the new.
      return {
        ...state,
        phase: "loading",
        tenantId: event.tenantId,
        myAccountId: event.myAccountId ?? state.myAccountId,
        myRole: event.myRole ?? null,
        members: state.tenantId === event.tenantId ? state.members : null,
        invites: state.tenantId === event.tenantId ? state.invites : null,
        invitesError: null,
        notice: null,
        error: null,
        fieldErrors: {},
      };
    case "no-tenant":
      return { ...state, phase: "no-tenant", tenantId: null,
        members: null, invites: null, invitesError: null,
        notice: null, error: null, fieldErrors: {} };
    case "context-mismatch":
      return { ...state, phase: "context-mismatch",
        tenantId: event.tenantId, members: null, invites: null,
        invitesError: null, notice: null, error: null, fieldErrors: {} };
    case "list-ok":
      return { ...state, phase: "ready", members: event.members,
        invites: event.invites ?? state.invites,
        invitesStale: event.invites ? false : state.invitesStale,
        invitesError: event.invitesError ?? null, error: null };
    case "forbidden":
      // The server refused the list itself: no rows are claimed.
      return { ...state, phase: "forbidden", members: null,
        invites: null, invitesError: null, notice: null,
        error: event.error ?? null };
    case "busy":
      return { ...state, phase: "busy", notice: null, error: null,
        busyInviteId: event.inviteId ?? null, fieldErrors: {} };
    case "my-invites-loading":
      // Refresh keeps the rows on hand standing until the server
      // answers again; first load stays null (not a fake []).
      return { ...state, myInvitesStatus: "loading",
        myInvitesError: null };
    case "my-invites-ok":
      return { ...state, myInvites: event.invites,
        myInvitesStatus: "ready", myInvitesError: null };
    case "my-invites-error":
      // Refusal verbatim; previously loaded rows stand, and with
      // none loaded the list stays honestly unknown (null).
      return { ...state, myInvitesStatus: "error",
        myInvitesError: event.error ?? null };
    case "invite-upserted": {
      // A fresh invite supersedes the account's older pending one
      // server-side; mirror that, and never touch the member rows.
      // Not loaded yet: keep null rather than present a partial
      // list as the whole pending set.
      if (state.invites === null) {
        return { ...state, phase: state.members !== null ? "ready" : state.phase,
          notice: "member.inviteSentNotice", error: null, fieldErrors: {} };
      }
      // Supersede by account only when the server named one: an
      // anonymized invite (accountId null, SEC-37) must not wipe
      // every other anonymized row from the list.
      const rest = state.invites.filter(
        (i) => i.id !== event.invite.id
          && (event.invite.accountId === null
            || i.accountId !== event.invite.accountId));
      return { ...state, phase: "ready",
        invites: [...rest, event.invite],
        notice: "member.inviteSentNotice", error: null, fieldErrors: {} };
    }
    case "invite-by-identifier-sent":
      // Uniform answer: no row is added, no existence claimed,
      // members untouched. The loaded invite list may now be
      // missing a real row, so it is marked stale until re-read.
      return { ...state,
        phase: state.members !== null ? "ready" : state.phase,
        invitesStale: state.invites !== null,
        notice: "member.inviteByIdentifierNotice",
        error: null, fieldErrors: {} };
    case "invite-removed":
      return { ...state,
        phase: state.members !== null ? "ready" : "unknown",
        invites: state.invites === null ? null
          : state.invites.filter((i) => i.id !== event.inviteId),
        notice: "member.revokedNotice", error: null, fieldErrors: {} };
    case "member-role-changed":
      return { ...state,
        phase: state.members !== null ? "ready" : "unknown",
        members: state.members === null ? null : state.members.map((m) =>
          m.accountId === event.accountId ? { ...m, role: event.role } : m),
        myRole: state.myAccountId === event.accountId
          ? event.role : state.myRole,
        notice: "member.roleChangedNotice", error: null, fieldErrors: {} };
    case "member-removed":
      return { ...state,
        phase: state.members !== null ? "ready" : "unknown",
        members: state.members === null ? null
          : state.members.filter((m) => m.accountId !== event.accountId),
        notice: "member.removedNotice", error: null, fieldErrors: {} };
    case "left":
      return { ...state, phase: "left", members: null, invites: null,
        invitesError: null, myRole: null,
        notice: "member.leftNotice", error: null, fieldErrors: {} };
    case "my-invite-presented":
      return { ...state, myInvite: { inviteId: event.inviteId,
        status: "unknown", tenantId: null, role: null, accountId: null },
        notice: null, error: null, fieldErrors: {} };
    case "my-invite-accepted":
      return { ...state,
        phase: state.members !== null ? "ready" : "unknown",
        busyInviteId: null,
        myInvites: state.myInvites === null ? null
          : state.myInvites.filter((i) => i.id !== event.inviteId),
        myInvite: { inviteId: event.inviteId, status: "accepted",
          tenantId: event.result.tenantId, role: event.result.role,
          accountId: event.result.accountId },
        notice: "member.acceptedNotice", error: null, fieldErrors: {} };
    case "my-invite-declined":
      return { ...state,
        phase: state.members !== null ? "ready" : "unknown",
        busyInviteId: null,
        myInvites: state.myInvites === null ? null
          : state.myInvites.filter((i) => i.id !== event.inviteId),
        myInvite: { ...(state.myInvite ?? { inviteId: event.inviteId }),
          inviteId: event.inviteId, status: "declined" },
        notice: "member.declinedNotice", error: null, fieldErrors: {} };
    case "field-errors":
      return { ...state, fieldErrors: event.fieldErrors, error: null,
        notice: null };
    case "error":
      // A write refusal keeps the loaded rows standing; only a
      // load with nothing on hand falls to the bare error phase.
      return { ...state,
        phase: state.members !== null ? "ready" : "error",
        busyInviteId: null,
        notice: null, error: event.error ?? null, fieldErrors: {} };
    case "reset":
      return { ...MEMBERS_UNKNOWN };
    default:
      return state;
  }
}

const CACHE_KEY = "members";

function cacheRows(cache, state) {
  if (cache && state.tenantId && state.members !== null) {
    cache.set(state.tenantId, CACHE_KEY, {
      members: state.members, invites: state.invites,
      myRole: state.myRole, myAccountId: state.myAccountId,
    });
  }
}

/** Load members (+ pending invites for manage roles) for the
 * confirmed current tenant. No tenant / not-current tenant:
 * zero network. Cache hit (same tenant, since the last switch
 * dropped it): zero network. A member/viewer list refusal is
 * the server's 403, surfaced as the forbidden phase; an invite
 * list refusal never hides the member rows. */
export async function loadTenantMembers(
  api, state = MEMBERS_UNKNOWN, cache,
  { tenantId, currentTenantId, myRole = null, myAccountId = null,
    refresh = false } = {},
) {
  if (!tenantId || !currentTenantId) {
    return { state: membersReducer(state, { type: "no-tenant" }),
      members: null, invites: null, error: null };
  }
  if (tenantId !== currentTenantId) {
    return { state: membersReducer(state,
        { type: "context-mismatch", tenantId }),
      members: null, invites: null, error: null };
  }
  // refresh:true (pull-to-retry) bypasses the cache: another
  // member's accept/decline is invisible until a re-read.
  const hit = refresh ? undefined : cache?.get(tenantId, CACHE_KEY);
  // A role change since caching (e.g. manager -> admin) changes
  // what may be read; stale-role rows are not served.
  const cached = hit && (myRole === null || hit.myRole === myRole)
    ? hit : undefined;
  if (cached !== undefined) {
    const base = membersReducer(state, { type: "load-started",
      tenantId, myAccountId: myAccountId ?? cached.myAccountId,
      myRole: myRole ?? cached.myRole });
    return { state: membersReducer(base, { type: "list-ok",
        members: cached.members, invites: cached.invites }),
      members: cached.members, invites: cached.invites, error: null };
  }
  const loading = membersReducer(state,
    { type: "load-started", tenantId, myAccountId, myRole });
  let members;
  try {
    ({ members } = await api.tenantMembers(tenantId));
  } catch (error) {
    const forbidden = error instanceof ApiError && error.status === 403;
    return { state: membersReducer(loading, forbidden
        ? { type: "forbidden", error } : { type: "error", error }),
      members: null, invites: null, error };
  }
  let invites = null;
  let invitesError = null;
  if (canManageMembers(myRole)) {
    try {
      ({ invites } = await api.tenantInvites(tenantId));
    } catch (error) {
      invitesError = error; // rows stand; invites honestly unknown
    }
  }
  const next = membersReducer(loading,
    { type: "list-ok", members, invites, invitesError });
  cacheRows(cache, next);
  return { state: next, members, invites, error: null };
}

function localRefusal(state, fieldErrors) {
  return { state: membersReducer(state, { type: "field-errors", fieldErrors }),
    invite: null, member: null, result: null, error: null, fieldErrors };
}

async function runWrite(api, state, cache, fn, eventOf, pick, inviteId = null) {
  const busy = membersReducer(state, { type: "busy", inviteId });
  try {
    const answer = await fn();
    const next = membersReducer(busy, eventOf(answer));
    cacheRows(cache, next);
    return { state: next, ...pick(answer), error: null, fieldErrors: {} };
  } catch (error) {
    // Server refusal verbatim; loaded rows stand (reducer rule).
    return { state: membersReducer(busy, { type: "error", error }),
      invite: null, member: null, result: null, error, fieldErrors: {} };
  }
}

/** Invite an accountId with a role. Success is a PENDING invite
 * (202) — the member list does not change. Invalid input is a
 * local field error with zero network calls. */
export function inviteTenantMember(api, state, cache, input) {
  const { values, errors } = validateTenantInvite(input);
  if (Object.keys(errors).length) {
    return Promise.resolve(localRefusal(state, errors));
  }
  return runWrite(api, state, cache,
    () => api.inviteTenantMember(state.tenantId, values),
    (invite) => ({ type: "invite-upserted", invite }),
    (invite) => ({ invite, member: null, result: invite }));
}

/** Invite by exact email/handle (Wave 27). Success is the
 * server's uniform { inviteSent: true } — identical for an
 * existing account, an existing member and a nonexistent
 * identifier — so the result carries no invite, no accountId
 * and no existence claim, only the uniform notice. Invalid
 * shape is a local field error with zero network calls; the
 * identifier is sent normalized (trim/lowercase/@handle) and
 * is never kept in state. */
export function inviteTenantMemberByIdentifier(api, state, cache, input) {
  const { values, errors } = validateTenantInviteByIdentifier(input);
  if (Object.keys(errors).length) {
    return Promise.resolve(localRefusal(state, errors));
  }
  return runWrite(api, state, cache,
    () => api.inviteTenantMemberByIdentifier(state.tenantId, values),
    () => ({ type: "invite-by-identifier-sent" }),
    (result) => ({ invite: null, member: null, result }));
}

/** Revoke a pending invite (manage roles; server gates). */
export function revokeTenantInvite(api, state, cache, inviteId) {
  const { values, errors } = validateTenantInviteId({ inviteId });
  if (Object.keys(errors).length) {
    return Promise.resolve(localRefusal(state, errors));
  }
  return runWrite(api, state, cache,
    () => api.revokeTenantInvite(state.tenantId, values.inviteId),
    () => ({ type: "invite-removed", inviteId: values.inviteId }),
    (result) => ({ invite: null, member: null, result }));
}

/** Change a member's role. The row updates only from the
 * server's { accountId, role } answer. */
export function changeTenantMemberRole(api, state, cache, accountId, role) {
  if (!TENANT_ROLES.includes(role)) {
    return Promise.resolve(localRefusal(state, { role: "err.memberRole" }));
  }
  return runWrite(api, state, cache,
    () => api.changeTenantMemberRole(state.tenantId, accountId, role),
    (answer) => ({ type: "member-role-changed",
      accountId: answer.accountId, role: answer.role }),
    (member) => ({ invite: null, member, result: member }));
}

/** Remove a member, or leave when the target is yourself.
 * Self-removal drops the whole tenant cache (the server unbinds
 * the session context) and clears the rows. */
export async function removeTenantMember(api, state, cache, accountId) {
  const isSelf = Boolean(accountId) && accountId === state.myAccountId;
  const busy = membersReducer(state, { type: "busy" });
  try {
    const result = await api.removeTenantMember(state.tenantId, accountId);
    if (isSelf) {
      cache?.dropAll();
      return { state: membersReducer(busy, { type: "left" }),
        invite: null, member: null, result, left: true,
        error: null, fieldErrors: {} };
    }
    const next = membersReducer(busy,
      { type: "member-removed", accountId });
    cacheRows(cache, next);
    return { state: next, invite: null, member: null, result,
      left: false, error: null, fieldErrors: {} };
  } catch (error) {
    return { state: membersReducer(busy, { type: "error", error }),
      invite: null, member: null, result: null, left: false,
      error, fieldErrors: {} };
  }
}

/** Load my pending invites (GET /tenants/my-invites). No tenant
 * context is needed or sent — the invitee is not a member yet —
 * and the rows are account-scoped, so they are not tenant-cached
 * and survive a tenant switch. A refusal (401 signed out, kill
 * switch, transport) is stored verbatim; rows already on hand
 * stand, and with none loaded the list stays null, never a
 * guessed empty list. */
export async function loadMyTenantInvites(api, state = MEMBERS_UNKNOWN) {
  const loading = membersReducer(state, { type: "my-invites-loading" });
  try {
    const { invites } = await api.myTenantInvites();
    return { state: membersReducer(loading,
        { type: "my-invites-ok", invites }),
      invites, error: null };
  } catch (error) {
    return { state: membersReducer(loading,
        { type: "my-invites-error", error }),
      invites: null, error };
  }
}

/** Hand an inviteId to the model (notification/link/manual) as a
 * fallback to the my-invites list. Nothing about its tenant/role
 * is claimed — status stays "unknown" until accept or decline
 * answers. */
export function presentMyInvite(state, inviteId) {
  const { values, errors } = validateTenantInviteId({ inviteId });
  if (Object.keys(errors).length) {
    return { state: membersReducer(state,
        { type: "field-errors", fieldErrors: errors }),
      fieldErrors: errors };
  }
  return { state: membersReducer(state,
      { type: "my-invite-presented", inviteId: values.inviteId }),
    fieldErrors: {} };
}

/** Accept my invite — from a my-invites list row or a handed-in
 * id. Success is the server's { accountId, role, tenantId } and
 * removes that row from the list; tenant context is NOT switched
 * here — the shell runs the me-confirmed switch next. */
export function acceptMyTenantInvite(api, state, inviteId) {
  const { values, errors } = validateTenantInviteId(
    { inviteId: inviteId ?? state.myInvite?.inviteId });
  if (Object.keys(errors).length) {
    return Promise.resolve(localRefusal(state, errors));
  }
  return runWrite(api, state, null,
    () => api.acceptTenantInvite(values.inviteId),
    (result) => ({ type: "my-invite-accepted",
      inviteId: values.inviteId, result }),
    (result) => ({ invite: null, member: null, result }),
    values.inviteId);
}

/** Decline my invite — from a list row or a handed-in id;
 * success is the server's { declined: true } and removes the row. */
export function declineMyTenantInvite(api, state, inviteId) {
  const { values, errors } = validateTenantInviteId(
    { inviteId: inviteId ?? state.myInvite?.inviteId });
  if (Object.keys(errors).length) {
    return Promise.resolve(localRefusal(state, errors));
  }
  return runWrite(api, state, null,
    () => api.declineTenantInvite(values.inviteId),
    () => ({ type: "my-invite-declined", inviteId: values.inviteId }),
    (result) => ({ invite: null, member: null, result }),
    values.inviteId);
}

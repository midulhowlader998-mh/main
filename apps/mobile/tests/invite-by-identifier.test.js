/** Wave 27 Dev5: invite by email/handle (uniform answer, no
 * existence claim) + notification -> my-invites path model.
 * Server contract: POST /tenants/:id/members/invite answers
 * 202 { inviteSent: true } for existing, already-member and
 * nonexistent targets alike (tenant service inviteByIdentifier).
 * Creating an invite enqueues a tenant_invite in-app
 * notification readable tenant-less via the own inbox; tapping
 * it (or the standing entry) routes to "my-invites". */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ApiError, createMobileApiClient, normalizeInviteIdentifier,
  serverFieldError, validateTenantInviteByIdentifier,
} from "../src/api-client.js";
import {
  MEMBERS_UNKNOWN, inviteTenantMemberByIdentifier, loadTenantMembers,
} from "../src/tenant-members.js";
import { createTenantCache } from "../src/tenant.js";
import {
  notificationsScreen, screenForRoute, tenantMembersScreen,
} from "../src/screens.js";
import {
  buildDeepLink, guardRoute, parseDeepLink, routeForNotification,
} from "../src/navigation.js";
import { DICT } from "../src/i18n.js";

const member = (accountId, role) => ({
  accountId, role, joinedAt: "2026-12-20T00:00:00Z",
});
const invite = (id, accountId) => ({
  id, tenantId: "t1", accountId, role: "member", status: "pending",
  expiresAt: "2026-12-27T00:00:00Z", createdAt: "2026-12-20T00:00:00Z",
});
const httpError = (status, code, bn = "সার্ভারের বার্তা", en = "server message") =>
  new ApiError({ kind: "http", status, code, messageBn: bn, messageEn: en });

function fakeFetch(responses) {
  const calls = [];
  const queue = [...responses];
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url, method: opts.method ?? "GET",
      body: opts.body ? JSON.parse(opts.body) : undefined,
      headers: opts.headers ?? {} });
    const next = queue.shift();
    if (!next) throw new Error(`unexpected fetch ${url}`);
    if (next.csrf) {
      return { ok: true, status: 200,
        json: async () => ({ data: { csrfToken: "csrf-1" } }) };
    }
    return { ok: next.status < 400, status: next.status,
      json: async () => next.status < 400
        ? { data: next.data }
        : { error: { code: next.code,
            message: { en: next.en ?? "no", bn: next.bn ?? "না" },
            details: next.details } } };
  };
  return { calls, fetchImpl };
}
const client = (fetchImpl) => createMobileApiClient({
  base: "http://127.0.0.1:9", dev: true, fetchImpl });

test("validator: server normalization mirrored, shape only, no existence signal", () => {
  assert.equal(normalizeInviteIdentifier("  @Some_Handle "), "some_handle");
  assert.equal(normalizeInviteIdentifier(" Person@Example.COM "),
    "person@example.com");
  assert.equal(normalizeInviteIdentifier("@a@b"), "@a@b"); // email-shaped
  assert.deepEqual(
    validateTenantInviteByIdentifier(
      { identifier: "@Some_Handle", role: "viewer" }),
    { values: { identifier: "some_handle", role: "viewer",
        kind: "handle" }, errors: {} });
  assert.equal(validateTenantInviteByIdentifier(
    { identifier: "a@b.co", role: "member" }).values.kind, "email");
  for (const bad of ["", "  ", "@", "a b@c.co", "x".repeat(255),
    "a\u0007b"]) {
    assert.equal(validateTenantInviteByIdentifier(
      { identifier: bad, role: "member" }).errors.identifier,
      "err.inviteIdentifier", JSON.stringify(bad));
  }
  assert.equal(validateTenantInviteByIdentifier(
    { identifier: "a@b.co", role: "superuser" }).errors.role,
    "err.memberRole");
  // A misshapen-but-accepted identifier is NOT judged locally:
  // the server's uniform answer decides, not a client oracle.
  assert.deepEqual(validateTenantInviteByIdentifier(
    { identifier: "not-an-email@", role: "member" }).errors, {});
  assert.equal(serverFieldError(new ApiError({ kind: "http",
    details: { field: "identifier" } })), "identifier");
});

test("client: exact path/body, uniform answer only, existence leak is bad_response", async () => {
  const { calls, fetchImpl } = fakeFetch([
    { csrf: true },
    { status: 202, data: { inviteSent: true } },
    { status: 202, data: { inviteSent: true } },
  ]);
  const api = client(fetchImpl);
  assert.deepEqual(await api.inviteTenantMemberByIdentifier("t1",
    { identifier: " Person@Example.com ", role: "member",
      accountId: "spoof", status: "accepted" }),
    { inviteSent: true });
  assert.deepEqual(await api.inviteTenantMemberByIdentifier("t1",
    { identifier: "@some_handle", role: "viewer" }),
    { inviteSent: true });
  const wire = calls.filter((c) => !c.url.endsWith("/auth/csrf"));
  assert.deepEqual(wire.map((c) => [c.method,
    c.url.replace("http://127.0.0.1:9", ""), c.body]), [
    ["POST", "/api/v1/tenants/t1/members/invite",
      { identifier: "person@example.com", role: "member" }],
    ["POST", "/api/v1/tenants/t1/members/invite",
      { identifier: "some_handle", role: "viewer" }],
  ]);
  assert.equal(wire[0].headers["x-csrf-token"], "csrf-1");

  // Any answer that would reveal existence (ids, found flags,
  // a pending invite row) or deny the uniform shape is refused.
  for (const data of [
    { inviteSent: true, accountId: "a2" },
    { inviteSent: true, inviteId: "i1" },
    { inviteSent: true, found: true },
    { inviteSent: false },
    { ...invite("i1", "a2") },
    null,
  ]) {
    const bad = fakeFetch([{ csrf: true }, { status: 202, data }]);
    await assert.rejects(
      client(bad.fetchImpl).inviteTenantMemberByIdentifier("t1",
        { identifier: "a@b.co", role: "member" }),
      (err) => err.kind === "bad_response", JSON.stringify(data));
  }
  // Local refusal: zero network.
  const none = fakeFetch([]);
  await assert.rejects(
    client(none.fetchImpl).inviteTenantMemberByIdentifier("t1",
      { identifier: " ", role: "member" }),
    (err) => err.code === "err.inviteIdentifier");
  await assert.rejects(
    client(none.fetchImpl).inviteTenantMemberByIdentifier("t1",
      { identifier: "a@b.co", role: "nope" }),
    (err) => err.code === "err.memberRole");
  assert.equal(none.calls.length, 0);
});

async function loadedOwner(api) {
  const cache = createTenantCache();
  const loaded = await loadTenantMembers(api, MEMBERS_UNKNOWN, cache,
    { tenantId: "t1", currentTenantId: "t1",
      myRole: "owner", myAccountId: "me" });
  return { cache, state: loaded.state };
}
const ownerApi = (over = {}) => ({
  tenantMembers: async () => ({
    members: [member("me", "owner"), member("a2", "member")] }),
  tenantInvites: async () => ({ invites: [invite("i-old", "a3")] }),
  inviteTenantMemberByIdentifier: async () => ({ inviteSent: true }),
  ...over,
});

test("model: uniform notice, no row added, no existence claim, list marked stale", async () => {
  const seen = [];
  const api = ownerApi({
    inviteTenantMemberByIdentifier: async (tenantId, values) => {
      seen.push([tenantId, values]);
      return { inviteSent: true };
    },
  });
  const { cache, state } = await loadedOwner(api);
  assert.equal(state.invitesStale, false);
  // Existing, already-member and nonexistent targets are the
  // same call and the same outcome in this model by construction.
  for (const identifier of ["a2@example.com", "@a2handle",
    "nobody@example.com"]) {
    const sent = await inviteTenantMemberByIdentifier(
      api, state, cache, { identifier, role: "viewer" });
    assert.equal(sent.error, null);
    assert.deepEqual(sent.result, { inviteSent: true });
    assert.equal(sent.invite, null); // no invite row invented
    assert.equal(sent.member, null); // nobody became a member
    assert.equal(sent.state.notice, "member.inviteByIdentifierNotice");
    assert.deepEqual(sent.state.members, state.members);
    assert.deepEqual(sent.state.invites, state.invites); // unchanged
    assert.equal(sent.state.invitesStale, true);
    // The identifier itself is never kept in state.
    assert.ok(!JSON.stringify(sent.state).includes(
      identifier.replace("@", "")), identifier);
  }
  assert.deepEqual(seen.map(([, v]) => v.identifier),
    ["a2@example.com", "a2handle", "nobody@example.com"]);

  // A re-read (list-ok with invites) clears the stale mark.
  const refreshed = await loadTenantMembers(api,
    { ...state, invitesStale: true }, cache,
    { tenantId: "t1", currentTenantId: "t1", myRole: "owner",
      myAccountId: "me", refresh: true });
  assert.equal(refreshed.state.invitesStale, false);
});

test("model: actor refusal verbatim, rows stand; invalid shape zero-network", async () => {
  const denied = httpError(403, "PERMISSION_DENIED",
    "এই কাজের অনুমতি আপনার নেই", "You do not have permission.");
  const api = ownerApi({
    inviteTenantMemberByIdentifier: async () => { throw denied; },
  });
  const { cache, state } = await loadedOwner(api);
  const refused = await inviteTenantMemberByIdentifier(
    api, state, cache, { identifier: "a@b.co", role: "member" });
  assert.equal(refused.error, denied);
  assert.equal(refused.state.phase, "ready");
  assert.deepEqual(refused.state.members, state.members);
  assert.deepEqual(refused.state.invites, state.invites);
  assert.equal(refused.state.invitesStale, false);
  assert.equal(refused.state.notice, null);

  const limited = httpError(429, "RATE_LIMITED", "খুব বেশি চেষ্টা", "slow down");
  const limitedApi = ownerApi({
    inviteTenantMemberByIdentifier: async () => { throw limited; },
  });
  const slowed = await inviteTenantMemberByIdentifier(
    limitedApi, state, cache, { identifier: "a@b.co", role: "member" });
  assert.equal(slowed.error, limited); // probing bound, verbatim

  let calls = 0;
  const invalid = await inviteTenantMemberByIdentifier(
    { inviteTenantMemberByIdentifier: async () => { calls++; } },
    state, cache, { identifier: "a b", role: "nope" });
  assert.equal(calls, 0);
  assert.deepEqual(Object.keys(invalid.fieldErrors).sort(),
    ["identifier", "role"]);
});

test("screen: identifier form bn/en for manage roles only, uniform lead, stale hint", async () => {
  const session = { status: "signedIn", accountId: "me" };
  const ownerState = { ...MEMBERS_UNKNOWN, phase: "ready",
    tenantId: "t1", myAccountId: "me", myRole: "owner",
    members: [member("me", "owner")], invites: [], invitesStale: true };
  const bn = tenantMembersScreen(
    { locale: "bn", session, membersState: ownerState });
  assert.equal(bn.header.toggle.id, "language-toggle");
  assert.ok(bn.inviteByIdentifierForm);
  assert.match(bn.inviteByIdentifierForm.lead, /জানা যাবে না/);
  assert.deepEqual(bn.inviteByIdentifierForm.fields.map((f) => f.name),
    ["identifier", "role"]);
  assert.equal(bn.inviteByIdentifierForm.fields[0].value, "");
  assert.equal(bn.inviteByIdentifierForm.roleOptions.length, 5);
  assert.match(bn.invitesStaleHint, /আবার লোড/);
  assert.ok(bn.inviteForm); // accountId path still offered

  const en = tenantMembersScreen({ locale: "en", session,
    membersState: { ...ownerState, myRole: "admin" },
    fieldErrors: { identifier: "err.inviteIdentifier" } });
  assert.equal(en.header.toggle.label, "বাংলা");
  assert.match(en.inviteByIdentifierForm.lead, /cannot be learned/);
  assert.ok(!en.inviteByIdentifierForm.roleOptions
    .some((r) => r.id === "owner")); // rank cap, server still gates
  assert.match(en.inviteByIdentifierForm.fields[0].error, /valid email/);

  const manager = tenantMembersScreen({ locale: "en", session,
    membersState: { ...ownerState, myRole: "manager", invites: null,
      invitesStale: false } });
  assert.equal(manager.inviteByIdentifierForm, null);
  assert.equal(manager.invitesStaleHint, null);
});

test("notification path: standing my-invites entry in every inbox state, one toggle", () => {
  const session = { status: "signedIn", accountId: "me" };
  const states = [
    // Tenant-less ready (own inbox, Wave 27): entry must stand.
    notificationsScreen({ locale: "bn", session, tenantId: null,
      result: { status: "ready", items: [
        { notificationId: "n9", templateId: "tenant_invite" }] } }),
    notificationsScreen({ locale: "en", session, tenantId: "t1",
      result: { status: "loading" } }),
    notificationsScreen({ locale: "bn", session, tenantId: "t1",
      result: { status: "ready", items: [] } }),
    notificationsScreen({ locale: "en", session, tenantId: "t1",
      result: { status: "error",
        error: new ApiError({ kind: "timeout" }) } }),
  ];
  for (const screen of states) {
    assert.equal(screen.header.toggle.id, "language-toggle");
    assert.equal(screen.tabs.length, 5);
    assert.deepEqual(screen.myInvitesAction.route,
      { name: "my-invites", params: {} });
    assert.ok(screen.myInvitesLead.length > 0);
  }
  assert.match(states[0].myInvitesLead, /আমার আমন্ত্রণ/);
  assert.match(states[1].myInvitesLead, /My invites/);
  // No invite is claimed to exist by the entry itself.
  assert.doesNotMatch(JSON.stringify(states[2].myInvitesAction),
    /pending|inviteId/);
});

test("notification path: item route only for invite templates; route guard + deep link", () => {
  const session = { status: "signedIn", accountId: "me" };
  const ready = notificationsScreen({ locale: "en", session,
    tenantId: "t1", result: { status: "ready", items: [
      { notificationId: "n1", templateId: "welcome", subject: "Hi" },
      { notificationId: "n2", templateId: "tenant_invite",
        subject: "Invite" },
      { notificationId: "n3", subject: "No template" },
    ] } });
  assert.equal(ready.items[0].actionRoute, null);
  assert.deepEqual(ready.items[1].actionRoute,
    { name: "my-invites", params: {} });
  assert.equal(ready.items[2].actionRoute, null);
  assert.equal(ready.items[0].subject, "Hi"); // rows verbatim
  assert.equal(routeForNotification(null), null);
  assert.equal(routeForNotification({ templateId: "otp_code" }), null);
  assert.deepEqual(routeForNotification({ templateId: "invite" }),
    { name: "my-invites", params: {} });

  // The route is auth-guarded and deep-linkable; signed-out goes
  // to login remembering the intended route, never renders.
  assert.equal(guardRoute({ name: "my-invites" }, "signedIn")
    .route.name, "my-invites");
  const guarded = guardRoute({ name: "my-invites" }, "signedOut");
  assert.equal(guarded.route.name, "login");
  assert.equal(guarded.redirectedFrom.name, "my-invites");
  assert.deepEqual(parseDeepLink("main://my-invites"),
    { name: "my-invites", params: {} });
  assert.equal(buildDeepLink({ name: "my-invites" }), "main://my-invites");

  const { screen, redirectedFrom } = screenForRoute(
    { name: "my-invites" },
    { locale: "bn", session, membersState: MEMBERS_UNKNOWN });
  assert.equal(redirectedFrom, null);
  assert.equal(screen.name, "tenant-members");
  assert.equal(screen.focusSection, "my-invites");
  assert.equal(screen.tabs.find((t) => t.active).id, "notifications");
  assert.equal(screen.header.toggle.id, "language-toggle");
  assert.ok(screen.myInvite.acceptAction);
  // Unknown list is not claimed empty on this path either.
  assert.equal(screen.myInvite.emptyLabel, null);
  assert.ok(screen.myInvite.unknownLabel);
});

test("i18n parity: Wave 27 keys exist in bn and en, non-empty", () => {
  assert.deepEqual(Object.keys(DICT.bn).sort(), Object.keys(DICT.en).sort());
  for (const key of [
    "member.inviteByIdentifierTitle", "member.inviteByIdentifierLead",
    "member.inviteByIdentifierSubmit",
    "member.inviteByIdentifierNotice", "member.invitesStaleHint",
    "notifications.myInvitesAction", "notifications.myInvitesLead",
    "field.identifier", "err.inviteIdentifier",
  ]) {
    assert.ok(DICT.bn[key]?.trim(), `bn ${key}`);
    assert.ok(DICT.en[key]?.trim(), `en ${key}`);
  }
  // Uniform wording in both locales: existence not revealed.
  assert.match(DICT.bn["member.inviteByIdentifierNotice"], /জানা যায়নি/);
  assert.match(DICT.en["member.inviteByIdentifierNotice"],
    /not revealed/);
});

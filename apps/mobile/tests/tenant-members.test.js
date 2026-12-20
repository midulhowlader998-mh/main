/** Wave 25/26 Dev5: tenant member management model + client +
 * screen. Server state/refusals verbatim, cache dropped on
 * switch, my-invites list (GET /tenants/my-invites) with
 * accept/decline from the list, handed-in id as fallback. */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ApiError, createMobileApiClient, validateTenantInvite,
  validateTenantInviteId,
} from "../src/api-client.js";
import {
  MEMBERS_UNKNOWN, acceptMyTenantInvite, canManageMembers,
  canReadMembers, changeTenantMemberRole, declineMyTenantInvite,
  inviteTenantMember, loadMyTenantInvites, loadTenantMembers,
  membersReducer,
  presentMyInvite, removeTenantMember, revokeTenantInvite,
} from "../src/tenant-members.js";
import { createTenantCache, switchTenant, TENANT_UNKNOWN } from "../src/tenant.js";
import { tenantMembersScreen, screenForRoute } from "../src/screens.js";
import { guardRoute } from "../src/navigation.js";
import { DICT } from "../src/i18n.js";

const member = (accountId, role) => ({
  accountId, role, joinedAt: "2026-12-20T00:00:00Z",
});
const invite = (id, accountId, role = "member") => ({
  id, tenantId: "t1", accountId, role, status: "pending",
  expiresAt: "2026-12-27T00:00:00Z", createdAt: "2026-12-20T00:00:00Z",
});
const myInviteRow = (id, over = {}) => ({
  id, tenantId: "t7", tenantSlug: "shop-seven",
  tenantName: "Shop Seven", tenantStatus: "active",
  role: "member", status: "pending",
  expiresAt: "2026-12-27T00:00:00Z", createdAt: "2026-12-20T00:00:00Z",
  ...over,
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

test("client: member/invite paths, methods, allowlist bodies, picked fields", async () => {
  const { calls, fetchImpl } = fakeFetch([
    { status: 200, data: { members: [
      { ...member("a1", "owner"), secret: "drop-me" }] } },
    { csrf: true },
    { status: 202, data: { ...invite("i1", "a2"), invitedBy: "drop" } },
    { status: 200, data: { invites: [invite("i1", "a2")] } },
    { status: 201, data: { accountId: "a2", role: "member", tenantId: "t1" } },
    { status: 200, data: { declined: true } },
    { status: 200, data: { revoked: true } },
    { status: 200, data: { accountId: "a2", role: "manager" } },
    { status: 200, data: { removed: true } },
  ]);
  const api = client(fetchImpl);
  assert.deepEqual(await api.tenantMembers("t1"),
    { members: [member("a1", "owner")] });
  const sent = await api.inviteTenantMember("t1",
    { accountId: "a2", role: "member", status: "accepted" });
  assert.equal(sent.status, "pending");
  assert.equal(sent.invitedBy, undefined);
  // Wave 28: rows carry anonymized:false when the server named
  // the account, plus the counted anonymized total (0 here).
  assert.deepEqual(await api.tenantInvites("t1"),
    { invites: [{ ...invite("i1", "a2"), source: "account",
        identifier: null, anonymized: false }],
      anonymizedCount: 0 });
  assert.deepEqual(await api.acceptTenantInvite("i1"),
    { accountId: "a2", role: "member", tenantId: "t1" });
  assert.deepEqual(await api.declineTenantInvite("i1"), { declined: true });
  assert.deepEqual(await api.revokeTenantInvite("t1", "i1"), { revoked: true });
  assert.deepEqual(await api.changeTenantMemberRole("t1", "a2", "manager"),
    { accountId: "a2", role: "manager" });
  assert.deepEqual(await api.removeTenantMember("t1", "a2"), { removed: true });

  const wire = calls.filter((c) => !c.url.endsWith("/auth/csrf"));
  assert.deepEqual(wire.map((c) => [c.method,
    c.url.replace("http://127.0.0.1:9", "")]), [
    ["GET", "/api/v1/tenants/t1/members"],
    ["POST", "/api/v1/tenants/t1/members"],
    ["GET", "/api/v1/tenants/t1/invites"],
    ["POST", "/api/v1/tenants/invites/i1/accept"],
    ["POST", "/api/v1/tenants/invites/i1/decline"],
    ["DELETE", "/api/v1/tenants/t1/invites/i1"],
    ["PATCH", "/api/v1/tenants/t1/members/a2/role"],
    ["DELETE", "/api/v1/tenants/t1/members/a2"],
  ]);
  // Allowlist: no status/membership claim leaves in the invite body.
  assert.deepEqual(wire[1].body, { accountId: "a2", role: "member" });
  assert.deepEqual(wire[6].body, { role: "manager" });
  assert.equal(wire[1].headers["x-csrf-token"], "csrf-1");
});

test("client: malformed member/invite answers are bad_response, never half-true", async () => {
  const cases = [
    [{ status: 200, data: { members: [{ accountId: "a1", role: "superuser", joinedAt: "x" }] } },
      (api) => api.tenantMembers("t1")],
    [{ status: 200, data: { members: "nope" } },
      (api) => api.tenantMembers("t1")],
    [{ status: 202, data: { ...invite("i1", "a2"), status: "joined" } },
      (api) => api.inviteTenantMember("t1", { accountId: "a2", role: "member" })],
    [{ status: 200, data: { declined: false } },
      (api) => api.declineTenantInvite("i1")],
    [{ status: 200, data: { removed: "yes" } },
      (api) => api.removeTenantMember("t1", "a2")],
    [{ status: 201, data: { accountId: "a2", role: "member" } },
      (api) => api.acceptTenantInvite("i1")],
  ];
  for (const [response, run] of cases) {
    const { fetchImpl } = fakeFetch([{ csrf: true }, response]);
    await assert.rejects(run(client(fetchImpl)),
      (err) => err.kind === "bad_response");
  }
});

test("client+validators: invalid invite input refused locally, zero network", async () => {
  const { calls, fetchImpl } = fakeFetch([]);
  const api = client(fetchImpl);
  await assert.rejects(
    api.inviteTenantMember("t1", { accountId: "a2", role: "superuser" }),
    (err) => err.code === "err.memberRole");
  await assert.rejects(
    api.inviteTenantMember("t1", { accountId: " ", role: "member" }),
    (err) => err.code === "err.memberAccount");
  await assert.rejects(api.acceptTenantInvite(""),
    (err) => err.code === "err.inviteId");
  assert.equal(calls.length, 0);
  assert.deepEqual(validateTenantInvite({ accountId: " a2 ", role: "viewer" }),
    { values: { accountId: "a2", role: "viewer" }, errors: {} });
  assert.equal(validateTenantInvite({ accountId: "a b", role: "x" })
    .errors.accountId, "err.memberAccount");
  assert.equal(validateTenantInviteId({ inviteId: " " })
    .errors.inviteId, "err.inviteId");
});

test("load: no-tenant and not-current tenant are zero-network local states", async () => {
  let calls = 0;
  const api = { tenantMembers: async () => { calls++; } };
  const none = await loadTenantMembers(api, MEMBERS_UNKNOWN,
    createTenantCache(), { tenantId: null, currentTenantId: null });
  assert.equal(none.state.phase, "no-tenant");
  assert.equal(none.state.members, null);
  const mismatch = await loadTenantMembers(api, MEMBERS_UNKNOWN,
    createTenantCache(), { tenantId: "t2", currentTenantId: "t1" });
  assert.equal(mismatch.state.phase, "context-mismatch");
  assert.equal(mismatch.state.members, null);
  assert.equal(calls, 0);
});

test("load: owner gets members+invites, cached per tenant, switch drops cache", async () => {
  let memberCalls = 0;
  const api = {
    tenantMembers: async () => { memberCalls++;
      return { members: [member("me", "owner"), member("a2", "member")] }; },
    tenantInvites: async () => ({ invites: [invite("i1", "a3")] }),
    switchTenant: async (tenantId) => ({ tenantId, slug: "s",
      accountId: "me", role: "owner", permissions: [] }),
    me: async () => ({ tenantId: "t2" }),
  };
  const cache = createTenantCache();
  const opts = { tenantId: "t1", currentTenantId: "t1",
    myRole: "owner", myAccountId: "me" };
  const first = await loadTenantMembers(api, MEMBERS_UNKNOWN, cache, opts);
  assert.equal(first.state.phase, "ready");
  assert.equal(first.state.members.length, 2);
  assert.equal(first.state.invites.length, 1);
  const second = await loadTenantMembers(api, first.state, cache, opts);
  assert.equal(memberCalls, 1); // cache hit, zero network
  // Role changed since caching: stale-role rows are not served.
  await loadTenantMembers(api, second.state, cache,
    { ...opts, myRole: "admin" });
  assert.equal(memberCalls, 2);
  assert.deepEqual(second.state.members, first.state.members);

  // Switching tenant drops the cache before anything else; the
  // next load must hit the network again, never serve t1 rows.
  const switched = await switchTenant(api,
    { ...TENANT_UNKNOWN, currentTenantId: "t1" }, cache, "t2");
  assert.equal(switched.confirmed, true);
  assert.equal(cache.size, 0);
  await loadTenantMembers(api, second.state, cache, opts);
  assert.equal(memberCalls, 3);

  // Rows of one tenant never render under another while loading.
  const loading = membersReducer(first.state,
    { type: "load-started", tenantId: "t9", myRole: "owner" });
  assert.equal(loading.members, null);
  assert.equal(loading.invites, null);
});

test("load: member/viewer 403 is forbidden verbatim; manager read-only; invite error keeps rows", async () => {
  const denied = httpError(403, "PERMISSION_DENIED",
    "এই কাজের অনুমতি আপনার নেই", "You do not have permission for this action.");
  const memberApi = { tenantMembers: async () => { throw denied; } };
  const forbidden = await loadTenantMembers(memberApi, MEMBERS_UNKNOWN,
    createTenantCache(), { tenantId: "t1", currentTenantId: "t1",
      myRole: "member", myAccountId: "me" });
  assert.equal(forbidden.state.phase, "forbidden");
  assert.equal(forbidden.state.members, null);
  assert.equal(forbidden.error, denied);

  let inviteCalls = 0;
  const managerApi = {
    tenantMembers: async () => ({ members: [member("me", "manager")] }),
    tenantInvites: async () => { inviteCalls++; return { invites: [] }; },
  };
  const manager = await loadTenantMembers(managerApi, MEMBERS_UNKNOWN,
    createTenantCache(), { tenantId: "t1", currentTenantId: "t1",
      myRole: "manager", myAccountId: "me" });
  assert.equal(manager.state.phase, "ready");
  assert.equal(manager.state.invites, null); // not offered, not fake-empty
  assert.equal(inviteCalls, 0);
  assert.equal(canReadMembers("manager"), true);
  assert.equal(canManageMembers("manager"), false);
  assert.equal(canReadMembers("viewer"), false);

  const flakyApi = {
    tenantMembers: async () => ({ members: [member("me", "owner")] }),
    tenantInvites: async () => { throw httpError(503, "MODULE_DISABLED"); },
  };
  const flaky = await loadTenantMembers(flakyApi, MEMBERS_UNKNOWN,
    createTenantCache(), { tenantId: "t1", currentTenantId: "t1",
      myRole: "owner", myAccountId: "me" });
  assert.equal(flaky.state.phase, "ready");
  assert.equal(flaky.state.members.length, 1);
  assert.equal(flaky.state.invites, null);
  assert.equal(flaky.state.invitesError.code, "MODULE_DISABLED");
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
  ...over,
});

test("invite: 202 pending upserts + supersedes, members unchanged; refusal verbatim", async () => {
  const api = ownerApi({
    inviteTenantMember: async (_t, { accountId, role }) =>
      invite("i-new", accountId, role),
  });
  const { cache, state } = await loadedOwner(api);
  const sent = await inviteTenantMember(api, state, cache,
    { accountId: "a3", role: "viewer" });
  assert.equal(sent.error, null);
  assert.equal(sent.invite.status, "pending");
  assert.deepEqual(sent.state.invites.map((i) => i.id), ["i-new"]);
  assert.deepEqual(sent.state.members, state.members); // not a member yet
  assert.equal(sent.state.notice, "member.inviteSentNotice");

  const dupe = httpError(409, "MEMBER_DUPLICATE",
    "এই অ্যাকাউন্ট ইতিমধ্যে সদস্য।", "This account is already a member.");
  const refusing = ownerApi({
    inviteTenantMember: async () => { throw dupe; },
  });
  const refused = await inviteTenantMember(refusing, sent.state, cache,
    { accountId: "a2", role: "member" });
  assert.equal(refused.error, dupe);
  assert.equal(refused.state.phase, "ready");
  assert.deepEqual(refused.state.invites, sent.state.invites);
  assert.deepEqual(refused.state.members, sent.state.members);

  let calls = 0;
  const invalid = await inviteTenantMember(
    { inviteTenantMember: async () => { calls++; } },
    sent.state, cache, { accountId: "", role: "nope" });
  assert.equal(calls, 0);
  assert.deepEqual(Object.keys(invalid.fieldErrors).sort(),
    ["accountId", "role"]);
});

test("revoke/role/remove: server answers applied; refusals keep rows; self-leave drops cache", async () => {
  const api = ownerApi({
    revokeTenantInvite: async () => ({ revoked: true }),
    changeTenantMemberRole: async (_t, accountId, role) =>
      ({ accountId, role }),
    removeTenantMember: async () => ({ removed: true }),
  });
  const { cache, state } = await loadedOwner(api);
  const revoked = await revokeTenantInvite(api, state, cache, "i-old");
  assert.deepEqual(revoked.state.invites, []);
  const promoted = await changeTenantMemberRole(
    api, revoked.state, cache, "a2", "manager");
  assert.equal(promoted.state.members
    .find((m) => m.accountId === "a2").role, "manager");
  const removed = await removeTenantMember(api, promoted.state, cache, "a2");
  assert.deepEqual(removed.state.members.map((m) => m.accountId), ["me"]);
  assert.equal(removed.left, false);

  const lastOwner = httpError(409, "LAST_OWNER",
    "শেষ মালিককে অপসারণ বা পদাবনত করা যাবে না।",
    "The last owner cannot be removed or demoted.");
  const refusing = ownerApi({
    removeTenantMember: async () => { throw lastOwner; },
  });
  const refused = await removeTenantMember(
    refusing, removed.state, cache, "me");
  assert.equal(refused.error, lastOwner);
  assert.equal(refused.left, false);
  assert.deepEqual(refused.state.members, removed.state.members);
  assert.ok(cache.size > 0); // refusal drops nothing

  const left = await removeTenantMember(api, removed.state, cache, "me");
  assert.equal(left.left, true);
  assert.equal(left.state.phase, "left");
  assert.equal(left.state.members, null);
  assert.equal(cache.size, 0);
});

test("my invite: presented unknown, accept/decline from server, refusal verbatim", async () => {
  const presented = presentMyInvite(MEMBERS_UNKNOWN, "i9");
  assert.deepEqual(presented.fieldErrors, {});
  assert.equal(presented.state.myInvite.status, "unknown");
  assert.equal(presented.state.myInvite.tenantId, null);
  assert.equal(presented.state.myInvite.role, null);

  const api = {
    acceptTenantInvite: async () =>
      ({ accountId: "me", role: "member", tenantId: "t7" }),
    declineTenantInvite: async () => ({ declined: true }),
  };
  const accepted = await acceptMyTenantInvite(api, presented.state);
  assert.equal(accepted.error, null);
  assert.deepEqual(accepted.result,
    { accountId: "me", role: "member", tenantId: "t7" });
  assert.equal(accepted.state.myInvite.status, "accepted");
  assert.equal(accepted.state.notice, "member.acceptedNotice");

  const declined = await declineMyTenantInvite(api, presented.state, "i9");
  assert.equal(declined.state.myInvite.status, "declined");

  const invalid = httpError(409, "INVITE_INVALID",
    "এই আমন্ত্রণ আর বৈধ নয়।", "This invitation is no longer valid.");
  const refusing = { acceptTenantInvite: async () => { throw invalid; } };
  const refused = await acceptMyTenantInvite(refusing, presented.state);
  assert.equal(refused.error, invalid);
  assert.equal(refused.state.myInvite.status, "unknown"); // not claimed

  let calls = 0;
  const bad = await acceptMyTenantInvite(
    { acceptTenantInvite: async () => { calls++; } },
    MEMBERS_UNKNOWN, " ");
  assert.equal(calls, 0);
  assert.equal(bad.fieldErrors.inviteId, "err.inviteId");
});

test("client: my-invites exact path, picked fields, malformed is bad_response", async () => {
  const row = myInviteRow("i9");
  const { calls, fetchImpl } = fakeFetch([
    { status: 200, data: { invites: [
      { ...row, accountId: "drop", invitedByAccountId: "drop" }] } },
  ]);
  assert.deepEqual(await client(fetchImpl).myTenantInvites(),
    { invites: [row] });
  assert.deepEqual(calls.map((c) => [c.method,
    c.url.replace("http://127.0.0.1:9", "")]),
    [["GET", "/api/v1/tenants/my-invites"]]);
  // Empty list is a real server answer, distinct from not loaded.
  const empty = fakeFetch([{ status: 200, data: { invites: [] } }]);
  assert.deepEqual(await client(empty.fetchImpl).myTenantInvites(),
    { invites: [] });
  const bad = [
    { invites: "nope" },
    { invites: [{ ...row, status: "accepted" }] },
    { invites: [{ ...row, tenantStatus: "gone" }] },
    { invites: [{ ...row, role: "superuser" }] },
    { invites: [{ ...row, tenantName: "" }] },
    { invites: [row, row] }, // duplicate ids
  ];
  for (const data of bad) {
    const { fetchImpl: impl } = fakeFetch([{ status: 200, data }]);
    await assert.rejects(client(impl).myTenantInvites(),
      (err) => err.kind === "bad_response", JSON.stringify(data));
  }
});

test("my invites: load verbatim, accept/decline from list, refusal keeps row", async () => {
  const rows = [myInviteRow("i9"),
    myInviteRow("i10", { tenantId: "t8", tenantSlug: "school-eight",
      tenantName: "School Eight", tenantStatus: "suspended",
      role: "viewer" })];
  const api = {
    myTenantInvites: async () => ({ invites: rows }),
    acceptTenantInvite: async (id) => {
      assert.equal(id, "i9");
      return { accountId: "me", role: "member", tenantId: "t7" };
    },
    declineTenantInvite: async (id) => {
      assert.equal(id, "i10");
      return { declined: true };
    },
  };
  assert.equal(MEMBERS_UNKNOWN.myInvites, null); // not loaded, not []
  const loaded = await loadMyTenantInvites(api, MEMBERS_UNKNOWN);
  assert.equal(loaded.error, null);
  assert.deepEqual(loaded.state.myInvites, rows); // server order/fields
  assert.equal(loaded.state.myInvitesStatus, "ready");

  const accepted = await acceptMyTenantInvite(api, loaded.state, "i9");
  assert.equal(accepted.error, null);
  assert.deepEqual(accepted.state.myInvites.map((i) => i.id), ["i10"]);
  assert.equal(accepted.state.myInvite.status, "accepted");
  assert.equal(accepted.state.notice, "member.acceptedNotice");
  assert.equal(accepted.state.busyInviteId, null);

  const declined = await declineMyTenantInvite(api, accepted.state, "i10");
  assert.deepEqual(declined.state.myInvites, []);
  assert.equal(declined.state.notice, "member.declinedNotice");

  // Refusal: row stands, server error verbatim, nothing claimed.
  const invalid = httpError(409, "INVITE_INVALID",
    "এই আমন্ত্রণ আর বৈধ নয়।", "This invitation is no longer valid.");
  const refusing = { acceptTenantInvite: async () => { throw invalid; } };
  const refused = await acceptMyTenantInvite(refusing, loaded.state, "i9");
  assert.equal(refused.error, invalid);
  assert.deepEqual(refused.state.myInvites, rows);
  assert.equal(refused.state.busyInviteId, null);

  // List load refusal: unknown stays null; loaded rows stand.
  const unauth = httpError(401, "UNAUTHENTICATED", "লগইন করুন", "sign in");
  const down = { myTenantInvites: async () => { throw unauth; } };
  const failedFirst = await loadMyTenantInvites(down, MEMBERS_UNKNOWN);
  assert.equal(failedFirst.error, unauth);
  assert.equal(failedFirst.state.myInvites, null);
  assert.equal(failedFirst.state.myInvitesStatus, "error");
  assert.equal(failedFirst.state.myInvitesError, unauth);
  const failedRefresh = await loadMyTenantInvites(down, loaded.state);
  assert.deepEqual(failedRefresh.state.myInvites, rows);

  // Account-scoped: tenant-context events never drop the list.
  for (const event of [{ type: "no-tenant" },
    { type: "context-mismatch", tenantId: "t2" }, { type: "left" }]) {
    assert.deepEqual(
      membersReducer(loaded.state, event).myInvites, rows, event.type);
  }
  assert.equal(membersReducer(loaded.state, { type: "reset" }).myInvites,
    null);
});

test("screen: my-invites rows bn/en, suspended accept blocked, empty/unknown honest", async () => {
  const session = { status: "signedIn", accountId: "me" };
  const rows = [myInviteRow("i9"),
    myInviteRow("i10", { tenantStatus: "suspended", role: "viewer" })];
  const loaded = await loadMyTenantInvites(
    { myTenantInvites: async () => ({ invites: rows }) },
    MEMBERS_UNKNOWN);
  const bn = tenantMembersScreen(
    { locale: "bn", session, membersState: loaded.state });
  assert.equal(bn.header.toggle.id, "language-toggle");
  assert.equal(bn.myInvite.listState, "ready");
  assert.equal(bn.myInvite.items.length, 2);
  assert.equal(bn.myInvite.items[0].tenantName, "Shop Seven");
  assert.equal(bn.myInvite.items[0].tenantSlug, "shop-seven");
  assert.equal(bn.myInvite.items[0].tenantStatusLabel, "চালু");
  assert.equal(bn.myInvite.items[0].statusLabel, "গ্রহণের অপেক্ষায়");
  assert.deepEqual(
    [bn.myInvite.items[0].acceptAction.inviteId,
     bn.myInvite.items[0].declineAction.inviteId], ["i9", "i9"]);
  assert.equal(bn.myInvite.emptyLabel, null);
  // Suspended tenant: listed with status, accept withheld with
  // the reason, decline still offered (server allows decline).
  assert.equal(bn.myInvite.items[1].tenantStatusLabel, "স্থগিত");
  assert.equal(bn.myInvite.items[1].acceptAction, null);
  assert.match(bn.myInvite.items[1].acceptBlockedLabel, /স্থগিত/);
  assert.equal(bn.myInvite.items[1].declineAction.inviteId, "i10");
  assert.match(bn.myInvite.lead, /তালিকা থেকে/);

  const en = tenantMembersScreen(
    { locale: "en", session, membersState: loaded.state });
  assert.equal(en.header.toggle.label, "বাংলা");
  assert.equal(en.myInvite.items[1].tenantStatusLabel, "Suspended");
  assert.match(en.myInvite.items[1].acceptBlockedLabel, /suspended/);

  const empty = tenantMembersScreen({ locale: "bn", session,
    membersState: { ...MEMBERS_UNKNOWN, myInvites: [],
      myInvitesStatus: "ready" } });
  assert.deepEqual(empty.myInvite.items, []);
  assert.match(empty.myInvite.emptyLabel, /কোনো অপেক্ষমাণ আমন্ত্রণ নেই/);
  const unknown = tenantMembersScreen({ locale: "en", session,
    membersState: MEMBERS_UNKNOWN });
  assert.deepEqual(unknown.myInvite.items, []);
  assert.equal(unknown.myInvite.emptyLabel, null); // not claimed empty
  assert.match(unknown.myInvite.unknownLabel, /not loaded yet/);
  const errored = tenantMembersScreen({ locale: "en", session,
    membersState: { ...MEMBERS_UNKNOWN, myInvitesStatus: "error",
      myInvitesError: httpError(401, "UNAUTHENTICATED",
        "লগইন করুন", "Please sign in.") } });
  assert.equal(errored.myInvite.listError, "Please sign in.");
  assert.ok(errored.myInvite.retryLabel);
});

test("screen: owner controls, admin rank cap, manager read-only, forbidden, one toggle bn/en", async () => {
  const session = { status: "signedIn", accountId: "me" };
  const ownerState = { ...MEMBERS_UNKNOWN, phase: "ready", tenantId: "t1",
    myAccountId: "me", myRole: "owner",
    members: [member("me", "owner"), member("a2", "admin")],
    invites: [invite("i1", "a3")] };
  const bn = tenantMembersScreen(
    { locale: "bn", session, membersState: ownerState });
  assert.equal(bn.header.toggle.id, "language-toggle");
  assert.equal(bn.tabs.length, 5);
  assert.match(bn.title, /সদস্য/);
  const me = bn.items.find((i) => i.isYou);
  assert.ok(me.leaveAction);
  assert.equal(me.removeAction, null);
  assert.deepEqual(me.roleOptions, []);
  const a2 = bn.items.find((i) => i.accountId === "a2");
  assert.ok(a2.removeAction);
  assert.ok(a2.roleOptions.some((r) => r.id === "owner"));
  assert.ok(!a2.roleOptions.some((r) => r.id === "admin")); // current excluded
  assert.equal(bn.inviteItems[0].statusLabel, "গ্রহণের অপেক্ষায়");
  assert.ok(bn.inviteItems[0].revokeAction);
  assert.ok(bn.inviteForm);
  assert.equal(bn.inviteForm.roleOptions.length, 5);
  assert.ok(bn.myInvite.acceptAction);
  assert.ok(bn.myInvite.declineAction);

  // Admin cannot grant owner (rank cap), server still final gate.
  const admin = tenantMembersScreen({ locale: "en", session,
    membersState: { ...ownerState, myRole: "admin",
      members: [member("me", "admin"), member("a2", "member"),
        member("boss", "owner")] } });
  assert.equal(admin.header.toggle.label, "বাংলা");
  assert.ok(!admin.inviteForm.roleOptions.some((r) => r.id === "owner"));
  const boss = admin.items.find((i) => i.accountId === "boss");
  assert.equal(boss.removeAction, null); // above own rank
  assert.deepEqual(boss.roleOptions, []);

  const manager = tenantMembersScreen({ locale: "en", session,
    membersState: { ...ownerState, myRole: "manager", invites: null } });
  assert.match(manager.readOnlyNotice, /only view/);
  assert.equal(manager.inviteForm, null);
  assert.deepEqual(manager.inviteItems, []);
  assert.ok(manager.items.every((i) => i.removeAction === null));

  const forbidden = tenantMembersScreen({ locale: "bn", session,
    membersState: { ...MEMBERS_UNKNOWN, phase: "forbidden",
      tenantId: "t1", myRole: "member",
      error: httpError(403, "PERMISSION_DENIED",
        "এই কাজের অনুমতি আপনার নেই", "denied") } });
  assert.match(forbidden.forbiddenLabel, /অনুমতি/);
  assert.deepEqual(forbidden.items, []);
  assert.equal(forbidden.error, "এই কাজের অনুমতি আপনার নেই");
  assert.ok(forbidden.myInvite.acceptAction); // my invite still reachable

  const mismatch = tenantMembersScreen({ locale: "en", session,
    membersState: { ...MEMBERS_UNKNOWN, phase: "context-mismatch",
      tenantId: "t2" } });
  assert.match(mismatch.contextMismatchLabel, /not your current/);
  assert.equal(mismatch.pickAction.route.name, "tenants");
});

test("route guard + i18n parity for member keys", () => {
  assert.equal(guardRoute({ name: "tenant-members" }, "signedOut")
    .route.name, "login");
  assert.equal(guardRoute({ name: "tenant-members" }, "signedIn")
    .route.name, "tenant-members");
  const { screen } = screenForRoute({ name: "tenant-members" },
    { locale: "bn", session: { status: "signedIn", accountId: "me" },
      membersState: MEMBERS_UNKNOWN });
  assert.equal(screen.name, "tenant-members");
  assert.equal(screen.header.toggle.id, "language-toggle");
  assert.deepEqual(Object.keys(DICT.bn).sort(), Object.keys(DICT.en).sort());
  const memberKeys = Object.keys(DICT.bn)
    .filter((k) => k.startsWith("member."));
  assert.ok(memberKeys.length >= 25, memberKeys.join(","));
  for (const key of memberKeys) {
    assert.ok(DICT.bn[key].trim() && DICT.en[key].trim(), key);
  }
});

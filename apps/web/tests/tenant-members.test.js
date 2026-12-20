/** Wave 25 Dev4: tenant member management on #/tenants.
 * Contract: management is scoped to the bound tenant context, manage
 * controls follow the server-reported own role (owner/admin), list
 * sections show the server's answer or refusal verbatim, invite is
 * pending-only (no membership until accept), Wave 26 my-invites
 * list (GET /tenants/my-invites) with per-row accept/decline plus
 * the paste-an-id fallback, and no request body ever
 * carries a tenantId. Real-server proof lives in real-api-e2e. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DICT, LOCALES, t } from "../src/i18n.js";
import { escapeHtml, renderApp } from "../src/app.js";
import { createApiClient } from "../src/api.js";
import {
  TENANT_ROLES, inviteRevokeHandle, isAnonymousInvite,
  validateIdentifierInvite, validateInviteRespond,
  validateMemberInvite,
  validateMemberRole,
} from "../src/tenant-members.js";

const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const auth = (tenantId, accountId = "me-1") => ({
  status: "authenticated",
  me: { accountId, tenantId, authMethod: "cookie" },
  profile: { accountId, handle: "me", displayName: "Me",
    email: "me@example.com", emailVerified: true, status: "active",
    verificationLevel: "none" },
  profileError: null, emailVerified: true, error: null,
});
const tenant = (role) => ({ id: "tn-1", slug: "school", kind: "school",
  status: "active", role, memberCount: 2,
  settings: { displayName: "School" } });
const MEMBERS = [
  { accountId: "me-1", role: "owner", joinedAt: "2026-12-01T00:00:00Z" },
  { accountId: "other-<b>2</b>", role: "member", joinedAt: "2026-12-02T00:00:00Z" },
];
const INVITES = [{ id: "inv-<i>1</i>", tenantId: "tn-1", accountId: "new-3",
  role: "manager", status: "pending", expiresAt: "2026-12-27T00:00:00Z",
  createdAt: "2026-12-20T00:00:00Z" }];
const ready = (data, errors = {}, extra = {}) =>
  ({ status: "ready", data, errors, ...extra });
const render = (locale, a, state) => renderApp({
  hash: "#/tenants", locale, auth: a, pageState: { tenants: state } });

test("i18n parity: 48 members keys both locales, one toggle, roles counted", () => {
  const keys = Object.keys(DICT.bn).filter((k) => k.startsWith("members."));
  assert.equal(keys.length, 48, `counted ${keys.length} members keys`);
  for (const key of keys) {
    assert.ok(DICT.bn[key]?.length > 0, `bn ${key}`);
    assert.ok(DICT.en[key]?.length > 0, `en ${key}`);
  }
  assert.deepEqual([...TENANT_ROLES],
    ["owner", "admin", "manager", "member", "viewer"]);
  for (const locale of LOCALES) {
    const html = render(locale, auth("tn-1"),
      ready({ tenants: [tenant("owner")], members: MEMBERS, invites: INVITES }));
    assert.ok(html.includes(escapeHtml(t(locale, "members.title"))), locale);
    assert.equal((html.match(/data-action="lang"/g) ?? []).length, 1,
      "exactly one toggle");
  }
});

test("owner: list, invite form, role forms, remove, revoke, leave, respond", () => {
  for (const locale of LOCALES) {
    const html = render(locale, auth("tn-1"),
      ready({ tenants: [tenant("owner")], members: MEMBERS, invites: INVITES }));
    assert.ok(html.includes("<code>me-1</code>"), locale);
    assert.ok(html.includes(escapeHtml(t(locale, "members.you"))), "self marked");
    assert.ok(html.includes("other-&lt;b&gt;2&lt;/b&gt;"), "member id escaped");
    assert.ok(!html.includes("<b>2</b>"), "no injected markup");
    assert.equal((html.match(/data-page-form="tenant-member-role"/g) ?? []).length, 2,
      "one role form per member");
    assert.ok(html.includes('data-account-id="other-&lt;b&gt;2&lt;/b&gt;"'),
      "account id escaped in attribute");
    assert.equal((html.match(/data-action="tenant-member-remove"/g) ?? []).length, 1,
      "remove offered for the other member, not self");
    assert.ok(html.includes('data-page-form="tenant-member-invite"'));
    assert.ok(html.includes(escapeHtml(t(locale, "members.accountIdHint"))));
    // Wave 27: email/handle invite beside the accountId path, with
    // the uniform-answer honesty note in both locales.
    assert.equal((html.match(
      /data-page-form="tenant-member-invite-identifier"/g) ?? []).length, 1,
      "one identifier invite form");
    assert.ok(html.includes('name="identifier" maxlength="254" required'));
    assert.ok(html.includes(escapeHtml(t(locale, "members.identifierHint"))));
    assert.ok(html.includes(escapeHtml(
      t(locale, "members.inviteByIdentifierTitle"))));
    assert.ok(html.includes(escapeHtml(
      t(locale, "members.inviteByAccountTitle"))));
    assert.ok(html.includes("inv-&lt;i&gt;1&lt;/i&gt;"), "invite id escaped");
    assert.equal((html.match(/data-action="tenant-invite-revoke"/g) ?? []).length, 1);
    assert.ok(html.includes('data-action="tenant-member-leave"'));
    assert.ok(html.includes('data-page-form="tenant-invite-respond"'));
    assert.ok(html.includes('name="intent" value="accept"'));
    assert.ok(html.includes('name="intent" value="decline"'));
    assert.ok(html.includes(escapeHtml(t(locale, "members.respondLead"))),
      "id fallback stated");
    assert.ok(html.includes(escapeHtml(t(locale, "members.myInvitesTitle"))),
      "my-invites section present");
    for (const role of TENANT_ROLES) {
      assert.ok(html.includes(`<option value="${role}"`), `role ${role} offered`);
    }
  }
});

test("manager/member: no manage controls; server refusal verbatim; leave kept", () => {
  // Manager can read members (server answer) but not invites/manage.
  const manager = render("en", auth("tn-1"), ready(
    { tenants: [tenant("manager")], members: MEMBERS },
    { invites: { message: "permission denied: tenant:members:manage",
        code: "PERMISSION_DENIED" } }));
  assert.ok(manager.includes("<code>me-1</code>"), "manager reads the list");
  assert.ok(manager.includes("permission denied: tenant:members:manage"),
    "invite refusal verbatim");
  assert.ok(manager.includes("PERMISSION_DENIED"));
  assert.ok(!manager.includes('data-page-form="tenant-member-invite"'));
  assert.ok(!manager.includes('data-page-form="tenant-member-invite-identifier"'),
    "identifier invite is manage-only too");
  assert.ok(!manager.includes('data-page-form="tenant-member-role"'));
  assert.ok(!manager.includes('data-action="tenant-member-remove"'));
  assert.ok(!manager.includes('data-action="tenant-invite-revoke"'));
  assert.ok(manager.includes(escapeHtml(t("en", "members.manageNote"))));
  assert.ok(manager.includes('data-action="tenant-member-leave"'),
    "self-leave still offered (server decides, LAST_OWNER verbatim)");

  // Member: both sections refused by the server, shown as-is.
  const denied = { message: "permission denied <b>now</b>", code: "PERMISSION_DENIED" };
  const member = render("bn", auth("tn-1"), ready(
    { tenants: [tenant("member")] }, { members: denied, invites: denied }));
  assert.equal((member.match(/permission denied &lt;b&gt;now&lt;\/b&gt;/g) ?? []).length, 2,
    "both refusals verbatim and escaped");
  assert.ok(!member.includes('data-page-form="tenant-member-invite"'));
  assert.ok(!member.includes('data-page-form="tenant-member-invite-identifier"'));
  assert.ok(member.includes('data-page-form="tenant-invite-respond"'),
    "respond form needs no membership");
});

test("no context: pick-first, no member state claimed, respond still offered", () => {
  const html = render("bn", auth(null), ready({ tenants: [tenant("owner")] }));
  assert.ok(html.includes(escapeHtml(t("bn", "members.pickFirst"))));
  assert.ok(!html.includes('data-page-form="tenant-member-invite"'));
  assert.ok(!html.includes('data-page-form="tenant-member-invite-identifier"'));
  assert.ok(!html.includes('data-action="tenant-member-leave"'));
  assert.ok(html.includes('data-page-form="tenant-invite-respond"'),
    "an invited non-member can still accept/decline");
  const anon = renderApp({ hash: "#/tenants", locale: "en",
    auth: { status: "anonymous", me: null, profile: null } });
  assert.ok(!anon.includes('data-page-form="tenant-invite-respond"'),
    "signed out: no respond form");
});

test("my invites: server rows, accept/decline per row, suspended note, empty/error", () => {
  const MY = [
    { id: "my-<i>1</i>", tenantId: "tn-9", tenantSlug: "college",
      tenantName: "College <b>X</b>", tenantStatus: "active",
      role: "manager", status: "pending",
      expiresAt: "2026-12-27T00:00:00Z", createdAt: "2026-12-20T00:00:00Z" },
    { id: "my-2", tenantId: "tn-8", tenantSlug: "madrasa",
      tenantName: "Madrasa", tenantStatus: "suspended",
      role: "viewer", status: "pending",
      expiresAt: "2026-12-28T00:00:00Z", createdAt: "2026-12-20T00:00:00Z" },
  ];
  for (const locale of LOCALES) {
    // No bound context: an invited non-member still sees the list.
    const html = render(locale, auth(null),
      ready({ tenants: [], myInvites: MY }));
    assert.ok(html.includes(escapeHtml(t(locale, "members.myInvitesLead"))), locale);
    assert.ok(html.includes("College &lt;b&gt;X&lt;/b&gt;"), "tenant name escaped");
    assert.ok(!html.includes("<b>X</b>"), "no injected markup");
    assert.ok(html.includes("<code>college</code>"));
    assert.equal((html.match(/data-action="tenant-my-invite-accept"/g) ?? []).length, 2,
      "one accept per invite");
    assert.equal((html.match(/data-action="tenant-my-invite-decline"/g) ?? []).length, 2,
      "one decline per invite");
    assert.ok(html.includes('data-id="my-&lt;i&gt;1&lt;/i&gt;"'),
      "invite id escaped in attribute");
    assert.ok(html.includes(escapeHtml(t(locale, "members.myInviteSuspended"))),
      "suspended tenant explained");
    assert.ok(html.includes('data-page-form="tenant-invite-respond"'),
      "id fallback kept");
    assert.equal((html.match(/data-action="lang"/g) ?? []).length, 1,
      "exactly one toggle");
  }
  const empty = render("bn", auth(null), ready({ tenants: [], myInvites: [] }));
  assert.ok(empty.includes(escapeHtml(t("bn", "members.myInvitesNone"))),
    "server empty list stated, not invented");
  const failed = render("en", auth(null), ready({ tenants: [] },
    { myInvites: { message: "invites down <b>now</b>", code: "INTERNAL" } }));
  assert.ok(failed.includes("invites down &lt;b&gt;now&lt;/b&gt;"),
    "list refusal verbatim and escaped");
  assert.ok(!failed.includes('data-action="tenant-my-invite-accept"'),
    "no control invented on failure");
});

test("validators: account/role/invite-id/intent", () => {
  assert.deepEqual(validateMemberInvite({ accountId: " a-1 ", role: "admin" }),
    { values: { accountId: "a-1", role: "admin" }, errors: {} });
  assert.equal(validateMemberInvite({ accountId: " ", role: "member" })
    .errors.accountId, "members.accountId");
  assert.equal(validateMemberInvite({ accountId: "a", role: "super" })
    .errors.role, "members.roleLabel");
  assert.deepEqual(validateMemberRole({ role: "viewer" }),
    { values: { role: "viewer" }, errors: {} });
  assert.equal(validateMemberRole({ role: "" }).errors.role, "members.roleLabel");
  assert.deepEqual(validateInviteRespond({ inviteId: " i-1 ", intent: "accept" }),
    { values: { inviteId: "i-1", intent: "accept" }, errors: {} });
  assert.equal(validateInviteRespond({ inviteId: "", intent: "accept" })
    .errors.inviteId, "members.inviteId");
  assert.equal(validateInviteRespond({ inviteId: "i", intent: "maybe" })
    .errors.intent, "members.inviteId");
  // Wave 27 identifier shape mirrors the server (trim, 1..254, no
  // whitespace/control); existence is never judged client-side.
  assert.deepEqual(validateIdentifierInvite(
    { identifier: " @rahim_h ", role: "member" }),
    { values: { identifier: "@rahim_h", role: "member" }, errors: {} });
  assert.deepEqual(validateIdentifierInvite(
    { identifier: "rahim@example.com", role: "viewer" }).errors, {});
  for (const bad of ["", "  ", "a b@example.com", "a\tb", "x".repeat(255)]) {
    assert.equal(validateIdentifierInvite({ identifier: bad, role: "member" })
      .errors.identifier, "members.identifier", JSON.stringify(bad));
  }
  assert.equal(validateIdentifierInvite(
    { identifier: "rahim_h", role: "super" }).errors.role, "members.roleLabel");
});

test("api client: paths, methods, bodies carry no tenantId, bad shapes refused", async () => {
  const calls = [];
  const answers = {
    "GET /api/v1/tenants/tn-1/members": { members: MEMBERS },
    "POST /api/v1/tenants/tn-1/members":
      { id: "inv-9", status: "pending", accountId: "new-3", role: "member" },
    "POST /api/v1/tenants/tn-1/members/invite": { inviteSent: true },
    "GET /api/v1/tenants/tn-1/invites": { invites: INVITES },
    "GET /api/v1/tenants/my-invites": { invites: INVITES },
    "POST /api/v1/tenants/invites/inv-9/accept":
      { accountId: "me-1", role: "member", tenantId: "tn-1" },
    "POST /api/v1/tenants/invites/inv-9/decline": { declined: true },
    "DELETE /api/v1/tenants/tn-1/invites/inv-9": { revoked: true },
    "PATCH /api/v1/tenants/tn-1/members/other-2/role":
      { accountId: "other-2", role: "admin" },
    "DELETE /api/v1/tenants/tn-1/members/other-2": { removed: true },
  };
  const api = createApiClient({ cookieReader: () => "__Host-csrf=csrf-9",
    fetchImpl: async (url, opts) => { calls.push({ url, opts });
      return { ok: true, status: 200, json: async () => ({
        requestId: "r", data: answers[`${opts.method} ${url}`] }) }; } });
  assert.equal((await api.tenantMembers("tn-1")).length, 2);
  assert.equal((await api.tenantInviteMember("tn-1",
    { accountId: "new-3", role: "member" })).status, "pending");
  assert.deepEqual(await api.tenantInviteByIdentifier("tn-1",
    { identifier: "rahim@example.com", role: "member" }),
    { inviteSent: true }, "uniform answer, no id invented");
  assert.equal((await api.tenantInvites("tn-1")).length, 1);
  assert.equal((await api.tenantMyInvites()).length, 1);
  assert.equal((await api.tenantAcceptInvite("inv-9")).role, "member");
  assert.equal((await api.tenantDeclineInvite("inv-9")).declined, true);
  assert.equal((await api.tenantRevokeInvite("tn-1", "inv-9")).revoked, true);
  assert.equal((await api.tenantChangeMemberRole("tn-1", "other-2", "admin")).role,
    "admin");
  assert.equal((await api.tenantRemoveMember("tn-1", "other-2")).removed, true);
  assert.deepEqual(calls.map((c) => `${c.opts.method} ${c.url}`),
    Object.keys(answers), "exact server routes, counted");
  for (const call of calls) {
    if (call.opts.body) {
      assert.ok(!("tenantId" in JSON.parse(call.opts.body)),
        `no tenantId in body: ${call.url}`);
    }
    if (call.opts.method !== "GET") {
      assert.equal(call.opts.headers["x-csrf-token"], "csrf-9",
        "cookie write is CSRF-protected");
    }
  }
  assert.deepEqual(JSON.parse(calls[1].opts.body),
    { accountId: "new-3", role: "member" });
  assert.deepEqual(JSON.parse(calls[2].opts.body),
    { identifier: "rahim@example.com", role: "member" });
  assert.deepEqual(JSON.parse(calls[8].opts.body), { role: "admin" });

  const bad = createApiClient({ cookieReader: () => "",
    fetchImpl: async () => ({ ok: true, status: 200,
      json: async () => ({ data: { nope: true }, requestId: "r" }) }) });
  for (const run of [
    () => bad.tenantMembers("tn-1"),
    () => bad.tenantMyInvites(),
    () => bad.tenantInviteMember("tn-1", { accountId: "a", role: "member" }),
    () => bad.tenantInviteByIdentifier("tn-1",
      { identifier: "a@example.com", role: "member" }),
    () => bad.tenantAcceptInvite("inv-9"),
    () => bad.tenantDeclineInvite("inv-9"),
    () => bad.tenantRemoveMember("tn-1", "other-2"),
  ]) {
    const err = await run().catch((e) => e);
    assert.equal(err.kind, "bad_response", "malformed success is not success");
  }
});

test("main wiring + mobile CSS: context-only tenant, actions wired", () => {
  const main = read("../src/main.js");
  assert.match(main, /api\.tenantMembers\(auth\.me\.tenantId\)/,
    "members fetched for the bound context only");
  assert.match(main, /api\.tenantInvites\(auth\.me\.tenantId\)/);
  assert.ok(main.includes('["myInvites", () => api.tenantMyInvites()]'),
    "my invites load without a tenant context");
  for (const needle of ["tenant-my-invite-accept", "tenant-my-invite-decline"]) {
    assert.ok(main.includes(needle), needle);
  }
  for (const needle of ["tenant-member-invite", "tenant-member-role",
    "tenant-member-invite-identifier", "validateIdentifierInvite(raw)",
    "api.tenantInviteByIdentifier(tenantId, values)",
    '"members.invitedByIdentifier"', 
    "tenant-invite-respond", "tenant-member-remove",
    "tenant-invite-revoke", "tenant-member-leave",
    "validateMemberInvite(raw)", "validateInviteRespond(raw)"]) {
    assert.ok(main.includes(needle), needle);
  }
  assert.ok(!/tenantInviteMember\([^)]*tenantId:/.test(main),
    "tenantId never sent as a body field");
  const css = read("../src/styles.css");
  assert.match(css, /\.member-head \{[^}]*flex-wrap: wrap/, "wraps on mobile");
  assert.match(css, /\.member-form \.btn, \.member-card \.btn \{ min-height: 48px; \}/,
    "touch targets");
});

test("Wave 28 SEC-37: anonymous identifier invites, revoke handle paths", () => {
  // Shape classification: marker, missing id, and account-id rows.
  assert.equal(isAnonymousInvite({ accountId: null, role: "viewer" }), true);
  assert.equal(isAnonymousInvite({ role: "viewer" }), true);
  assert.equal(isAnonymousInvite(
    { accountId: "leaked-1", invitedVia: "identifier" }), true,
    "identifier marker wins even if a server still sent accountId");
  assert.equal(isAnonymousInvite({ accountId: "new-3" }), false);
  assert.equal(inviteRevokeHandle({ revokeId: "rv-1", id: "inv-1" }), "rv-1");
  assert.equal(inviteRevokeHandle({ handle: "h-1", id: "inv-1" }), "h-1");
  assert.equal(inviteRevokeHandle({ id: "inv-1" }), "inv-1",
    "pre-SEC-37 shape revokes by invite id");
  assert.equal(inviteRevokeHandle({ accountId: null }), "",
    "no handle given, no revoke path invented");

  const invites = [
    // New anonymous shape: no accountId, opaque revoke handle.
    { revokeId: "rv-<b>1</b>", tenantId: "tn-1", source: "identifier",
      identifier: "typed-<i>@example.com", role: "viewer", status: "pending",
      expiresAt: "2026-12-27T00:00:00Z", createdAt: "2026-12-20T00:00:00Z" },
    // Marker shape with a leaked accountId: UI must not print it.
    { id: "inv-2", tenantId: "tn-1", accountId: "leaked-secret-9",
      invitedVia: "identifier", role: "member", status: "pending",
      expiresAt: "2026-12-27T00:00:00Z", createdAt: "2026-12-20T00:00:00Z" },
    // Anonymous with no revoke handle at all.
    { tenantId: "tn-1", accountId: null, role: "member", status: "pending",
      expiresAt: "2026-12-27T00:00:00Z", createdAt: "2026-12-20T00:00:00Z" },
    // Account-id invite keeps its known shape.
    ...INVITES,
  ];
  for (const locale of LOCALES) {
    const html = render(locale, auth("tn-1"),
      ready({ tenants: [tenant("owner")], members: MEMBERS, invites }));
    assert.ok(html.includes(escapeHtml(t(locale, "members.inviteAnonymous"))),
      locale);
    assert.ok(html.includes(escapeHtml(t(locale, "members.inviteViaIdentifier"))));
    assert.ok(html.includes(escapeHtml(t(locale, "members.invitesLead"))),
      "list anonymity explained");
    assert.ok(html.includes("typed-&lt;i&gt;@example.com"),
      "typed identifier label shown, escaped");
    assert.ok(!html.includes("leaked-secret-9"),
      "identifier invite accountId never rendered (no oracle in the UI)");
    assert.ok(html.includes('data-id="rv-&lt;b&gt;1&lt;/b&gt;"'),
      "revoke travels on the opaque handle, escaped");
    assert.ok(html.includes('data-id="inv-2"'),
      "marker row revokes by its id handle");
    assert.ok(html.includes('data-id="inv-&lt;i&gt;1&lt;/i&gt;"'),
      "account-id invite revoke unchanged");
    assert.equal((html.match(/data-action="tenant-invite-revoke"/g) ?? []).length,
      3, "revoke offered exactly where a handle exists");
    assert.ok(html.includes(escapeHtml(t(locale, "members.revokeUnavailable"))),
      "handle-less row says so instead of a dead button");
    assert.ok(html.includes("<code>new-3</code>"),
      "account-id invite still shows the id the inviter typed");
  }
});

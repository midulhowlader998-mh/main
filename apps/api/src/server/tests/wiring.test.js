/**
 * Wave 10 Dev1: identity + tenant + rbac wired end to end over real
 * HTTP — register, login, session cookie/CSRF, tenant context binding,
 * membership<->RBAC sync, dotted permission gates, logout/revoke.
 * Flow tests skip module-code loading (routes are registered
 * explicitly); the readiness test loads everything for real.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createWiredApp } from "../wiring.js";
import { InMemoryIdentityRepository } from "../../modules/identity/memory-repository.ts";
import { InMemoryTenantRepository } from "../../modules/tenant/memory-repository.ts";
import { RbacStore } from "../../modules/rbac/store.js";
import { LearningService } from "../../modules/learning/index.ts";
import { CoursesService } from "../../modules/courses/index.js";
import { BooksService } from "../../modules/books/index.js";
import { InMemoryWalletStore } from "../../modules/wallet/index.ts";
import { InMemoryBillingStore } from "../../modules/billing/index.ts";
import { PaymentsService } from "../../modules/payments/index.js";
import { InMemoryBalanceSnapshotStore } from "../../modules/balance/index.ts";
import {
  createDefaultTermsRegistry, hashTermsContent,
} from "../terms-registry.js";

// Every module createWiredApp mounts, sorted (Wave 12: content, money,
// comms, platform, education and marketplace wiring; Wave 13: ai +
// earning, files/audit/domains/language and sso/ads/automation/
// analytics wiring included — every discovered module is wired).
const WIRED_MODULES = [
  "academic", "admission", "ads", "ai", "analytics", "attendance", "audit",
  "automation", "backup", "balance", "billing", "booking", "books",
  "certificate", "chat", "communication", "community", "courses", "creator", "design", "developer",
  "domains",
  "earning", "exam", "fees", "files", "freelance", "identity",
  "institution", "jobs", "language", "learning", "miniapps",
  "notifications", "observability", "payments", "platform",
  "portfolio", "rbac", "reputation", "safety", "search", "shop", "site-builder",
  "sso", "support", "tenant", "wallet",
];

async function withWired(options, fn) {
  const app = await createWiredApp({ loadModuleCode: false, rateLimit: false, ...options });
  const { port } = await app.start(0);
  try {
    return await fn(app, `http://127.0.0.1:${port}`);
  } finally {
    await app.close();
  }
}

/** Minimal cookie-jar client: stores Set-Cookie, echoes CSRF on writes. */
class Client {
  constructor(base) {
    this.base = base;
    this.cookies = new Map();
  }
  async req(method, path, { body, csrf = true, headers = {} } = {}) {
    const h = { ...headers };
    if (this.cookies.size) {
      h.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    }
    if (csrf && !["GET", "HEAD"].includes(method)) {
      const token = [...this.cookies].find(([k]) => k.endsWith("csrf"))?.[1];
      if (token) h["x-csrf-token"] = token;
    }
    if (body !== undefined) h["content-type"] = "application/json";
    const res = await fetch(`${this.base}${path}`, {
      method, headers: h, body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const setCookie of res.headers.getSetCookie()) {
      const [pair] = setCookie.split(";");
      const eq = pair.indexOf("=");
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (value === "" || /max-age=0/i.test(setCookie)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const json = await res.json().catch(() => null);
    return { status: res.status, json, data: json?.data, error: json?.error, headers: res.headers };
  }
  get(p, opts) { return this.req("GET", p, opts); }
  post(p, body = {}, opts) { return this.req("POST", p, { body, ...opts }); }
  patch(p, body = {}, opts) { return this.req("PATCH", p, { body, ...opts }); }
  delete(p, opts) { return this.req("DELETE", p, opts); }
}

const PASSWORD = "correct-horse-9";
async function makeUser(base, handle) {
  const client = new Client(base);
  const registered = await client.post("/api/v1/auth/register", {
    email: `${handle}@example.com`, handle, displayName: handle,
    password: PASSWORD, dateOfBirth: "2000-01-15",
    termsAccepted: true, termsVersion: "v1",
  });
  // Register answers 202 acceptance with no account fields
  // (anti-enumeration); accountId comes from the login response.
  assert.equal(registered.status, 202, JSON.stringify(registered.json));
  assert.deepEqual(registered.data, {
    accepted: true, emailVerified: false, verificationDelivery: "not_configured",
    terms: {
      version: "v1", placeholder: true,
      consentKind: "placeholder-consent", contentHash: null,
    },
  });
  const login = await client.post("/api/v1/auth/login", {
    email: `${handle}@example.com`, password: PASSWORD,
  });
  assert.equal(login.status, 200, JSON.stringify(login.json));
  return { client, accountId: login.data.accountId, login };
}
async function makeTenant(client, slug) {
  const created = await client.post("/api/v1/tenants", {
    slug, kind: "school", displayName: slug,
    idempotencyKey: `tenant-create-${slug}`,
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  return created.data;
}
/** Invite (202 pending, grants nothing) + invitee accepts (201 member). */
async function addMember(ownerClient, invitee, tenantId, role) {
  const invited = await ownerClient.post(`/api/v1/tenants/${tenantId}/members`,
    { accountId: invitee.accountId, role });
  assert.equal(invited.status, 202, JSON.stringify(invited.json));
  assert.equal(invited.data.status, "pending");
  const accepted = await invitee.client.post(
    `/api/v1/tenants/invites/${invited.data.id}/accept`, {});
  assert.equal(accepted.status, 201, JSON.stringify(accepted.json));
  assert.deepEqual(accepted.data,
    { accountId: invitee.accountId, role, tenantId });
  return invited.data;
}

test("register -> login -> session: cookie flags, me/profile, honest failures", async () => {
  await withWired({}, async (_app, base) => {
    const anon = new Client(base);
    assert.equal((await anon.get("/api/v1/auth/me")).status, 401);
    // Spoofed identity headers and fake bearer tokens authenticate nobody.
    assert.equal((await anon.get("/api/v1/auth/me", { headers: { "x-user-id": "x" } })).status, 401);
    assert.equal((await anon.get("/api/v1/auth/me", { headers: { authorization: "Bearer nope" } })).status, 401);

    const { client, accountId, login } = await makeUser(base, "alice_a");
    const setCookies = login.headers.getSetCookie().join("\n");
    assert.match(setCookies, /__Host-session=[^;]+;[^]*HttpOnly/);
    assert.match(setCookies, /__Host-session=[^;]+;[^]*Secure/);
    assert.match(setCookies, /__Host-csrf=/);
    assert.ok(!JSON.stringify(login.json).includes(client.cookies.get("__Host-session")),
      "session token never appears in the body");

    const me = await client.get("/api/v1/auth/me");
    assert.equal(me.status, 200);
    assert.equal(me.data.accountId, accountId);
    assert.equal(me.data.tenantId, null, "fresh login has no tenant context");
    assert.equal(me.data.authMethod, "cookie");
    const profile = await client.get("/api/v1/identity/profile");
    // Steps 51-55 owner view: handle/displayName/visibility/version,
    // and no email/phone/dateOfBirth (identity layer owns those).
    assert.equal(profile.data.handle, "alice_a");
    assert.equal(profile.data.displayName, "alice_a");
    assert.equal(profile.data.canEdit, true);
    assert.equal(profile.data.version, 1);
    assert.ok(!("email" in profile.data), "profile view carries no email");
    assert.ok(!("emailVerified" in profile.data));
    assert.equal(login.data.emailVerified, false,
      "no mailer: honestly unverified");

    const dupe = await anon.post("/api/v1/identity/accounts", {
      email: "alice_a@example.com", handle: "alice_b", displayName: "B",
      password: PASSWORD, dateOfBirth: "2000-01-15",
      termsAccepted: true, termsVersion: "v1",
    });
    // Duplicate contact gets the same 202 acceptance — no existence leak.
    assert.equal(dupe.status, 202);
    assert.deepEqual(dupe.data, {
      accepted: true, emailVerified: false, verificationDelivery: "not_configured",
      terms: {
        version: "v1", placeholder: true,
        consentKind: "placeholder-consent", contentHash: null,
      },
    });
    const wrong = await anon.post("/api/v1/auth/login", {
      email: "alice_a@example.com", password: "wrong-password-1",
    });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.error.code, "AUTH_INVALID");
    assert.equal(wrong.headers.getSetCookie().length, 0, "failed login issues no cookie");
  });
});

test("logout revokes the session server-side; CSRF guards cookie writes", async () => {
  await withWired({}, async (_app, base) => {
    const { client } = await makeUser(base, "bob_b");
    // Steps 51-55 PATCH contract: expectedVersion is required.
    const own = await client.get("/api/v1/identity/profile");
    assert.equal(own.status, 200);
    const patchBody = { displayName: "Bob", expectedVersion: own.data.version };
    const noCsrf = await client.patch("/api/v1/identity/profile",
      patchBody, { csrf: false });
    assert.equal(noCsrf.status, 403);
    assert.equal(noCsrf.error.code, "CSRF_FORBIDDEN");
    const patched = await client.patch("/api/v1/identity/profile", patchBody);
    assert.equal(patched.status, 200, JSON.stringify(patched.json));
    assert.equal(patched.data.displayName, "Bob");
    assert.equal(patched.data.version, own.data.version + 1);

    const cookieBefore = [...client.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    assert.equal((await client.post("/api/v1/auth/logout", {}, { csrf: false })).status, 403);
    assert.equal((await client.get("/api/v1/auth/me")).status, 200, "blocked logout kept session");
    const out = await client.post("/api/v1/auth/logout");
    assert.equal(out.status, 200);
    // Session + CSRF cookies cleared; the trusted-device cookie
    // (login design 7.1) deliberately survives logout — it is not a
    // credential and only exempts a later password-proved login
    // from the lock. It is revoked on recovery/closure, not logout.
    assert.equal(client.cookies.has("__Host-session"), false, "session cookie cleared");
    assert.equal(client.cookies.has("__Host-csrf"), false, "csrf cookie cleared");
    assert.deepEqual([...client.cookies.keys()], ["__Host-device"],
      "only the trusted-device cookie remains");
    assert.equal((await client.get("/api/v1/auth/me")).status, 401,
      "remaining device cookie authenticates nobody");
    // Replaying the old cookie fails: revocation is server-side.
    const replay = await fetch(`${base}/api/v1/auth/me`, { headers: { cookie: cookieBefore } });
    assert.equal(replay.status, 401);
  });
});

test("revoking another session kills only that session", async () => {
  await withWired({}, async (_app, base) => {
    const first = await makeUser(base, "carol_c");
    const second = new Client(base);
    await second.post("/api/v1/auth/login", { email: "carol_c@example.com", password: PASSWORD });
    assert.equal((await second.get("/api/v1/auth/me")).status, 200);
    const sessions = await first.client.get("/api/v1/auth/sessions");
    assert.equal(sessions.data.sessions.length, 2);
    // Revoke every session except the caller's own: identify own via
    // list order is unreliable, so revoke one and see exactly one die.
    const [victim] = sessions.data.sessions;
    assert.equal((await first.client.delete(`/api/v1/auth/sessions/${victim.id}`)).status, 200);
    const statuses = [
      (await first.client.get("/api/v1/auth/me")).status,
      (await second.get("/api/v1/auth/me")).status,
    ].sort();
    assert.deepEqual(statuses, [200, 401]);
  });
});

test("tenant create binds context and mirrors owner into RBAC", async () => {
  await withWired({}, async (_app, base) => {
    const { client, accountId } = await makeUser(base, "dina_d");
    const tenant = await makeTenant(client, "dina-school");
    assert.equal((await client.get("/api/v1/auth/me")).data.tenantId, tenant.id);
    const effective = await client.get("/api/v1/rbac/me/effective");
    assert.equal(effective.data.tenantId, tenant.id, "session context fills tenantId");
    assert.equal(effective.data.permissions.length, 46, "tenant_owner holds all tenant permissions");
    assert.ok(effective.data.permissions.includes("tenant.rbac.assign"));
    const check = await client.post("/api/v1/rbac/check", { permission: "tenant.data.delete" });
    assert.equal(check.data.allowed, true);
    assert.deepEqual(check.data.viaRoles, ["tenant_owner"]);
    // Dotted gates pass for the owner in the bound tenant.
    assert.equal((await client.patch(`/api/v1/tenants/${tenant.id}/settings`,
      { displayName: "Dina School" })).status, 200);
    assert.equal((await client.get(`/api/v1/tenants/${tenant.id}/members`)).status, 200);
    assert.equal((await client.get("/api/v1/rbac/custom-roles")).status, 200);
    const assignments = await client.get("/api/v1/rbac/assignments?scope=tenant");
    assert.equal(assignments.data.assignments.length, 1);
    assert.equal(assignments.data.assignments[0].userId, accountId);
    assert.equal(assignments.data.assignments[0].roleCode, "tenant_owner");
  });
});

test("viewer: context required, dotted gates deny, role change syncs both ways", async () => {
  await withWired({}, async (_app, base) => {
    const owner = await makeUser(base, "lead_o");
    const viewer = await makeUser(base, "watcher_v");
    const tenant = await makeTenant(owner.client, "owner-school");

    // No context + no membership: gate denies before anything leaks.
    const early = await viewer.client.get(`/api/v1/tenants/${tenant.id}`);
    assert.equal(early.status, 403);
    assert.equal(early.error.code, "PERMISSION_DENIED");
    assert.equal(early.error.details.reason, "tenant_required");
    const switchDenied = await viewer.client.post("/api/v1/tenants/context", { tenantId: tenant.id });
    assert.equal(switchDenied.status, 403);
    assert.equal(switchDenied.error.code, "CONTEXT_MISMATCH");

    const missing = await owner.client.post(`/api/v1/tenants/${tenant.id}/members`,
      { accountId: "no-such-account", role: "viewer" });
    assert.equal(missing.status, 404);
    assert.equal(missing.error.code, "ACCOUNT_NOT_FOUND");
    // Invite only (SEC-11): 202 pending — no membership and no RBAC
    // mirror until the invited account accepts for itself.
    const invited = await owner.client.post(`/api/v1/tenants/${tenant.id}/members`,
      { accountId: viewer.accountId, role: "viewer" });
    assert.equal(invited.status, 202, JSON.stringify(invited.json));
    assert.equal(invited.data.status, "pending");
    assert.equal(invited.data.role, "viewer");
    assert.equal((await viewer.client.post("/api/v1/tenants/context",
      { tenantId: tenant.id })).status, 403, "pending invite earns no context");
    const pendingEffective = await viewer.client.get(
      `/api/v1/rbac/me/effective?scope=tenant&tenantId=${tenant.id}`);
    assert.deepEqual(pendingEffective.data.permissions, [],
      "pending invite mirrors no RBAC grant");
    // A fresh invite supersedes the pending one; the stale id is dead,
    // and nobody but the invited account can accept the live one.
    const reinvited = await owner.client.post(`/api/v1/tenants/${tenant.id}/members`,
      { accountId: viewer.accountId, role: "viewer" });
    assert.equal(reinvited.status, 202, JSON.stringify(reinvited.json));
    assert.notEqual(reinvited.data.id, invited.data.id);
    const stale = await viewer.client.post(
      `/api/v1/tenants/invites/${invited.data.id}/accept`, {});
    assert.equal(stale.status, 409);
    assert.equal(stale.error.code, "INVITE_INVALID");
    const wrongAccepter = await owner.client.post(
      `/api/v1/tenants/invites/${reinvited.data.id}/accept`, {});
    assert.equal(wrongAccepter.status, 404);
    assert.equal(wrongAccepter.error.code, "INVITE_NOT_FOUND");
    const accepted = await viewer.client.post(
      `/api/v1/tenants/invites/${reinvited.data.id}/accept`, {});
    assert.equal(accepted.status, 201, JSON.stringify(accepted.json));
    assert.deepEqual(accepted.data,
      { accountId: viewer.accountId, role: "viewer", tenantId: tenant.id });
    const dupe = await owner.client.post(`/api/v1/tenants/${tenant.id}/members`,
      { accountId: viewer.accountId, role: "viewer" });
    assert.equal(dupe.status, 409);
    assert.equal(dupe.error.code, "MEMBER_DUPLICATE");

    assert.equal((await viewer.client.post("/api/v1/tenants/context", { tenantId: tenant.id })).status, 200);
    assert.equal((await viewer.client.get(`/api/v1/tenants/${tenant.id}`)).status, 200);
    // RBAC viewer holds tenant.member.read, but the tenant service is
    // stricter (member list is manager+): both gates must pass.
    const memberList = await viewer.client.get(`/api/v1/tenants/${tenant.id}/members`);
    assert.equal(memberList.status, 403);
    assert.equal(memberList.error.code, "PERMISSION_DENIED");
    assert.equal(memberList.error.details.permission, "tenant:members:read");
    const settings = await viewer.client.patch(`/api/v1/tenants/${tenant.id}/settings`,
      { displayName: "Hijack" });
    assert.equal(settings.status, 403);
    assert.deepEqual(settings.error.details,
      { permission: "tenant.settings.update", reason: "not_granted" });
    assert.equal((await viewer.client.post(`/api/v1/tenants/${tenant.id}/members`,
      { accountId: owner.accountId, role: "viewer" })).status, 403);
    assert.equal((await viewer.client.get("/api/v1/rbac/custom-roles")).status, 403,
      "viewer lacks tenant.rbac.read");
    const effective = await viewer.client.get("/api/v1/rbac/me/effective");
    assert.deepEqual(effective.data.permissions,
      ["tenant.admission.read", "tenant.attendance.read", "tenant.billing.read",
        "tenant.exam.read", "tenant.fees.read", "tenant.institution.read",
        "tenant.member.read", "tenant.payment.read", "tenant.profile.read",
        "tenant.resource.read", "tenant.wallet.read"]);
    const check = await viewer.client.post("/api/v1/rbac/check",
      { permission: "tenant.settings.update" });
    assert.equal(check.data.allowed, false);

    // Promote to manager: RBAC mirror grows immediately.
    assert.equal((await owner.client.patch(
      `/api/v1/tenants/${tenant.id}/members/${viewer.accountId}/role`, { role: "manager" })).status, 200);
    assert.equal((await viewer.client.get("/api/v1/rbac/custom-roles")).status, 200,
      "manager holds tenant.rbac.read");
    assert.equal((await viewer.client.get(`/api/v1/tenants/${tenant.id}/members`)).status, 200,
      "manager may list members in both systems");
    assert.equal((await viewer.client.patch(`/api/v1/tenants/${tenant.id}/settings`,
      { displayName: "Still no" })).status, 403, "manager still lacks settings.update");
    // Demote back: mirror shrinks immediately.
    assert.equal((await owner.client.patch(
      `/api/v1/tenants/${tenant.id}/members/${viewer.accountId}/role`, { role: "viewer" })).status, 200);
    assert.equal((await viewer.client.get("/api/v1/rbac/custom-roles")).status, 403);
  });
});

test("member removal unbinds context and revokes RBAC; self-leave works", async () => {
  await withWired({}, async (_app, base) => {
    const owner = await makeUser(base, "lead_r");
    const member = await makeUser(base, "person_m");
    const tenant = await makeTenant(owner.client, "remove-school");
    await addMember(owner.client, member, tenant.id, "member");
    await member.client.post("/api/v1/tenants/context", { tenantId: tenant.id });
    assert.equal((await member.client.get("/api/v1/auth/me")).data.tenantId, tenant.id);

    assert.equal((await owner.client.delete(
      `/api/v1/tenants/${tenant.id}/members/${member.accountId}`)).status, 200);
    assert.equal((await member.client.get("/api/v1/auth/me")).data.tenantId, null,
      "removal unbinds the live session");
    assert.equal((await member.client.get(`/api/v1/tenants/${tenant.id}`)).status, 403);
    assert.equal((await member.client.post("/api/v1/tenants/context",
      { tenantId: tenant.id })).status, 403);
    const effective = await member.client.get(
      `/api/v1/rbac/me/effective?scope=tenant&tenantId=${tenant.id}`);
    assert.deepEqual(effective.data.permissions, [], "RBAC assignment revoked with membership");

    // Re-join, then leave voluntarily (no member.remove grant needed).
    await addMember(owner.client, member, tenant.id, "member");
    await member.client.post("/api/v1/tenants/context", { tenantId: tenant.id });
    assert.equal((await member.client.delete(
      `/api/v1/tenants/${tenant.id}/members/${member.accountId}`)).status, 200);
    assert.equal((await member.client.get("/api/v1/auth/me")).data.tenantId, null);
  });
});

test("rbac routes: system roles via membership only, custom roles end to end", async () => {
  await withWired({}, async (_app, base) => {
    const owner = await makeUser(base, "lead_c");
    const member = await makeUser(base, "person_c");
    const outsider = await makeUser(base, "outsider_x");
    const tenant = await makeTenant(owner.client, "custom-school");
    await addMember(owner.client, member, tenant.id, "member");
    await member.client.post("/api/v1/tenants/context", { tenantId: tenant.id });

    const direct = await owner.client.post("/api/v1/rbac/assignments",
      { userId: member.accountId, roleCode: "tenant_admin", reason: "shortcut" });
    assert.equal(direct.status, 409);
    assert.equal(direct.error.code, "TENANT_ROLE_VIA_MEMBERSHIP");

    const created = await owner.client.post("/api/v1/rbac/custom-roles", {
      code: "publisher", name: "Publisher", permissions: ["tenant.resource.publish"],
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    assert.equal(created.data.tenantId, tenant.id, "session context fills tenantId");

    const toOutsider = await owner.client.post("/api/v1/rbac/assignments",
      { userId: outsider.accountId, roleCode: "publisher", reason: "help out" });
    assert.equal(toOutsider.status, 422);
    assert.equal(toOutsider.error.code, "TARGET_NOT_TENANT_MEMBER");

    const granted = await owner.client.post("/api/v1/rbac/assignments",
      { userId: member.accountId, roleCode: "publisher", reason: "publishing duty" });
    assert.equal(granted.status, 201, JSON.stringify(granted.json));
    const check = await member.client.post("/api/v1/rbac/check",
      { permission: "tenant.resource.publish" });
    assert.equal(check.data.allowed, true);
    assert.deepEqual(check.data.viaRoles, ["publisher"]);

    // A member cannot assign roles; the module denial reaches the client.
    const selfGrant = await member.client.post("/api/v1/rbac/assignments",
      { userId: member.accountId, roleCode: "publisher", reason: "more power" });
    assert.equal(selfGrant.status, 403);
    assert.equal(selfGrant.error.code, "SELF_ASSIGNMENT_FORBIDDEN");
    const grantOther = await member.client.post("/api/v1/rbac/assignments",
      { userId: owner.accountId, roleCode: "publisher", reason: "more power" });
    assert.equal(grantOther.status, 403);
    assert.equal(grantOther.error.code, "PERMISSION_DENIED");

    // System assignment cannot be revoked around the membership API…
    const assignments = await owner.client.get("/api/v1/rbac/assignments?scope=tenant");
    const ownerAssignment = assignments.data.assignments.find((a) => a.roleCode === "tenant_owner");
    const revokeSystem = await owner.client.delete(
      `/api/v1/rbac/assignments/${ownerAssignment.id}`, { body: { reason: "test" } });
    assert.equal(revokeSystem.status, 409);
    assert.equal(revokeSystem.error.code, "TENANT_ROLE_VIA_MEMBERSHIP");
    // …but the custom assignment revokes cleanly and the grant ends.
    const revoked = await owner.client.delete(
      `/api/v1/rbac/assignments/${granted.data.id}`, { body: { reason: "duty over" } });
    assert.equal(revoked.status, 200, JSON.stringify(revoked.json));
    const after = await member.client.post("/api/v1/rbac/check",
      { permission: "tenant.resource.publish" });
    assert.equal(after.data.allowed, false);
  });
});

test("context is per-session: owner of B bound to A is gated as A until switching", async () => {
  await withWired({}, async (_app, base) => {
    const ownerA = await makeUser(base, "lead_a");
    const user = await makeUser(base, "dual_d");
    const tenantA = await makeTenant(ownerA.client, "alpha-school");
    const tenantB = await makeTenant(user.client, "beta-school");
    await addMember(ownerA.client, user, tenantA.id, "viewer");
    await user.client.post("/api/v1/tenants/context", { tenantId: tenantA.id });
    const denied = await user.client.patch(`/api/v1/tenants/${tenantB.id}/settings`,
      { displayName: "Beta" });
    assert.equal(denied.status, 403, "bound to A as viewer: gate uses A, not B ownership");
    await user.client.post("/api/v1/tenants/context", { tenantId: tenantB.id });
    assert.equal((await user.client.patch(`/api/v1/tenants/${tenantB.id}/settings`,
      { displayName: "Beta" })).status, 200);
  });
});

test("platform review/suspension: owner cannot, platform can; suspension unbinds", async () => {
  await withWired({}, async (app, base) => {
    const owner = await makeUser(base, "lead_s");
    const ops = await makeUser(base, "person_s");
    const tenant = await makeTenant(owner.client, "suspend-school");
    // Review approval is a platform decision (SEC-11): the owner can
    // submit, but platform.tenant.review is not theirs to hold.
    assert.equal((await owner.client.post(
      `/api/v1/tenants/${tenant.id}/submit-review`, {})).status, 200);
    const ownerActivate = await owner.client.post(
      `/api/v1/tenants/${tenant.id}/activate`, {});
    assert.equal(ownerActivate.status, 403);
    assert.equal(ownerActivate.error.code, "PERMISSION_DENIED");
    assert.equal(ownerActivate.error.details.permission, "platform.tenant.review");
    app.services.rbac.bootstrapPlatformSuperAdmin(ops.accountId,
      { by: "host", reason: "platform operator for review/suspension" });
    const activated = await ops.client.post(`/api/v1/tenants/${tenant.id}/activate`, {});
    assert.equal(activated.status, 200, JSON.stringify(activated.json));
    assert.equal(activated.data.status, "active");
    // Suspension/reactivation likewise: platform.tenant.suspend only.
    const ownerSuspend = await owner.client.post(
      `/api/v1/tenants/${tenant.id}/suspension`, {});
    assert.equal(ownerSuspend.status, 403);
    assert.equal(ownerSuspend.error.details.permission, "platform.tenant.suspend");
    assert.equal((await ops.client.post(`/api/v1/tenants/${tenant.id}/suspension`, {})).status, 200);
    assert.equal((await owner.client.get("/api/v1/auth/me")).data.tenantId, null,
      "suspension unbinds every session");
    assert.equal((await owner.client.patch(`/api/v1/tenants/${tenant.id}/settings`,
      { displayName: "X" })).status, 403);
    const ctx = await owner.client.post("/api/v1/tenants/context", { tenantId: tenant.id });
    assert.equal(ctx.status, 403);
    assert.equal(ctx.error.code, "TENANT_SUSPENDED");
    assert.equal((await owner.client.post(`/api/v1/tenants/${tenant.id}/suspension`,
      { suspended: false })).status, 403, "owner cannot lift own suspension");
    assert.equal((await ops.client.post(`/api/v1/tenants/${tenant.id}/suspension`,
      { suspended: false })).status, 200);
    // Reactivation does not rebind: a fresh context switch is required.
    assert.equal((await owner.client.get("/api/v1/auth/me")).data.tenantId, null);
    assert.equal((await owner.client.post("/api/v1/tenants/context",
      { tenantId: tenant.id })).status, 200);
    assert.equal((await owner.client.patch(`/api/v1/tenants/${tenant.id}/settings`,
      { displayName: "Back" })).status, 200);
  });
});

test("platform scope stays separate; host bootstrap enables platform assignment", async () => {
  await withWired({}, async (app, base) => {
    const root = await makeUser(base, "person_p");
    const staff = await makeUser(base, "helper_h");
    const tenant = await makeTenant(root.client, "platform-school");
    // Tenant owner alone cannot grant platform roles.
    const denied = await root.client.post("/api/v1/rbac/assignments",
      { userId: staff.accountId, roleCode: "platform_ops", reason: "staff" });
    assert.equal(denied.status, 403);
    app.services.rbac.bootstrapPlatformSuperAdmin(root.accountId,
      { by: "host", reason: "first platform operator" });
    const effective = await root.client.get("/api/v1/rbac/me/effective?scope=platform");
    assert.equal(effective.data.permissions.length, 27);
    assert.ok(effective.data.permissions.includes("platform.tenant.review"));
    const granted = await root.client.post("/api/v1/rbac/assignments",
      { userId: staff.accountId, roleCode: "platform_ops", reason: "staff" });
    assert.equal(granted.status, 201, JSON.stringify(granted.json));
    assert.equal(granted.data.tenantId, null, "bound tenant context never leaks into platform grants");
    const staffPlatform = await staff.client.get("/api/v1/rbac/me/effective?scope=platform");
    assert.ok(staffPlatform.data.permissions.includes("platform.support.read"));
    assert.ok(staffPlatform.data.permissions.includes("platform.tenant.review"),
      "platform_ops reviews tenants");
    assert.ok(staffPlatform.data.permissions.includes("platform.tenant.suspend"));
    const staffTenant = await staff.client.get(
      `/api/v1/rbac/me/effective?scope=tenant&tenantId=${tenant.id}`);
    assert.deepEqual(staffTenant.data.permissions, [], "platform role grants no tenant access");
  });
});

test("readiness is honest: wired + auth + rbac green, in-memory persistence not ready", async () => {
  const app = await createWiredApp({ rateLimit: false }); // loads all modules for real
  const { port } = await app.start(0);
  const base = `http://127.0.0.1:${port}`;
  try {
    const root = await (await fetch(`${base}/`)).json();
    // SEC-19: public root discloses no wiring state.
    assert.deepEqual(Object.keys(root.data).sort(), ["api", "health", "service"]);
    assert.deepEqual([...app.registry.summary().wired].sort(), WIRED_MODULES);
    const ready = await fetch(`${base}/health/ready`);
    assert.equal(ready.status, 503, "in-memory wiring must not claim production readiness");
    const { data } = await ready.json();
    assert.equal(data.checks.auth.ok, true);
    assert.equal(data.checks.rbac.ok, true);
    assert.equal(data.checks.modulesLoaded.ok, true);
    assert.equal(data.checks.modulesWired.ok, true);
    // Public persistence detail is the ok flag only (mode is ops detail).
    assert.deepEqual(data.checks.persistence, { ok: false });
    // SEC-36: placeholder terms also fail readiness, ok-flag only.
    assert.deepEqual(data.checks.terms, { ok: false });
  } finally {
    await app.close();
  }
});

test("persistent declaration requires injected stores; with them readiness can go green", async () => {
  await assert.rejects(createWiredApp({ persistent: true }), /persistent: true requires/);
  const dir = await mkdtemp(path.join(tmpdir(), "main-wiring-"));
  try {
    await mkdir(path.join(dir, "fake"));
    await writeFile(path.join(dir, "fake", "index.js"), "export const x = 1;\n");
    // In-memory instances stand in for durable adapters here: this
    // proves the gate logic, not durability of these doubles. A probe
    // app supplies one double per wired module, so a newly wired
    // module without a persistent dep fails this test loudly.
    const probe = await createWiredApp({ loadModuleCode: false, rateLimit: false });
    const svc = probe.services;
    // SEC-36: green readiness also needs real, hash-verified terms
    // effective — the default placeholder registry fails the gate.
    const termsRegistry = createDefaultTermsRegistry();
    const termsContent = "operator-approved terms text (test fixture)";
    termsRegistry.registerVersion({
      version: "v2", contentRef: "docs/legal/terms-v2",
      contentHash: hashTermsContent(termsContent), content: termsContent,
    });
    termsRegistry.makeEffective("v2");
    await withWired({
      modulesDir: dir,
      loadModuleCode: true,
      persistent: true,
      identityDeps: {
        repo: new InMemoryIdentityRepository(), termsRegistry,
        // Steps 21-25: persistent mode requires an injected
        // recovery store (repository mode keeps history/audit in
        // process and must not be declared durable).
        passwordRecovery: { store: svc.recoveryStore },
      },
      tenantDeps: {
        repo: new InMemoryTenantRepository(),
        // Steps 36-40: same for the tenant-creation store.
        creation: { store: svc.tenantCreationStore },
      },
      rbacDeps: { store: new RbacStore() },
      learningDeps: { service: new LearningService() },
      coursesDeps: { service: new CoursesService() },
      booksDeps: { service: new BooksService() },
      walletDeps: { store: new InMemoryWalletStore() },
      billingDeps: { store: new InMemoryBillingStore() },
      paymentsDeps: { service: new PaymentsService() },
      communityDeps: { service: svc.community },
      chatDeps: { service: svc.chat },
      supportDeps: { service: svc.support },
      notificationsDeps: { service: svc.notifications },
      siteBuilderDeps: { store: svc.siteBuilder },
      miniappsDeps: { registry: svc.miniApps, installs: svc.miniAppInstalls },
      developerDeps: { registry: svc.developer },
      searchDeps: { service: svc.search },
      reputationDeps: { service: svc.reputation },
      institutionDeps: { service: svc.institution },
      examDeps: { service: svc.exam },
      attendanceDeps: { service: svc.attendance },
      feesDeps: { service: svc.fees },
      admissionDeps: { service: svc.admission },
      shopDeps: { service: svc.shop },
      freelanceDeps: { service: svc.freelance },
      creatorDeps: { service: svc.creator },
      portfolioDeps: { service: svc.portfolio },
      jobsDeps: { service: svc.jobs },
      bookingDeps: { service: svc.booking },
      aiDeps: { service: svc.ai },
      earningDeps: { service: svc.earning },
      filesDeps: { service: svc.files },
      auditDeps: { service: svc.audit, tenantId: "platform-login-audit" },
      domainsDeps: { service: svc.domains },
      languageDeps: { service: svc.language },
      ssoDeps: { service: svc.sso },
      adsDeps: { service: svc.ads },
      automationDeps: { service: svc.automation },
      analyticsDeps: { service: svc.analytics },
      // Steps 91-115: balance snapshot store + plan/invoice/adapter
      // services must be injected too — in-memory defaults must
      // never be declared durable.
      balanceDeps: { snapshots: new InMemoryBalanceSnapshotStore() },
      billingPlanDeps: { service: svc.billingPlans },
      invoiceDeps: { service: svc.invoices106.service },
      paymentAdapterDeps: { service: svc.paymentAdapter },
    }, async (_app, base) => {
      const ready = await fetch(`${base}/health/ready`);
      assert.equal(ready.status, 200);
      assert.equal((await ready.json()).data.ready, true);
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("entry point: `node server.js` boots the wired app (no import-cycle deadlock)", async () => {
  const { spawn } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const entry = fileURLToPath(new URL("../server.js", import.meta.url));
  const child = spawn(process.execPath, [entry], {
    env: { ...process.env, PORT: "0", SESSION_COOKIE_SECURE: "false",
      // Subdomain layer (steps 41-45) needs a two-label root domain.
      TENANT_ROOT_DOMAIN: "example.com" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    const output = await new Promise((resolve, reject) => {
      let buf = "";
      const timer = setTimeout(() => reject(new Error(`no listening line in 15s: ${buf}`)), 15_000);
      child.stdout.on("data", (chunk) => {
        buf += chunk;
        if (buf.includes("persistence:")) { clearTimeout(timer); resolve(buf); }
      });
      child.stderr.on("data", (chunk) => { buf += chunk; });
      child.once("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`entry exited (${code}) before listening: ${buf}`));
      });
    });
    assert.ok(output.includes(`wired: [${WIRED_MODULES.join(", ")}]`), output);
    assert.match(output, /persistence: in-memory/);
    const port = Number(output.match(/127\.0\.0\.1:(\d+)/)[1]);
    const client = new Client(`http://127.0.0.1:${port}`);
    const { accountId } = await makeUser(`http://127.0.0.1:${port}`, "entry_user");
    assert.ok(accountId);
    assert.equal((await client.get("/health")).status, 200);
  } finally {
    child.kill("SIGTERM");
  }
});

test("declared identity rate limits are enforced (ip bucket, generic 429)", async () => {
  await withWired({ rateLimit: {} }, async (_app, base) => {
    const client = new Client(base);
    // Recovery declares ip 5/hour and deliberately NO email bucket
    // (design 7.6 P2-5): the brake is the source IP, so rotating the
    // email cannot dodge it and nobody can lock a victim's address.
    for (let i = 0; i < 5; i++) {
      const res = await client.post("/api/v1/auth/recovery",
        { email: i % 2 ? "Person@Example.com" : "person@example.com" });
      assert.equal(res.status, 202, `attempt ${i + 1}`);
    }
    const limited = await client.post("/api/v1/auth/recovery", { email: "person@example.com" });
    assert.equal(limited.status, 429);
    assert.equal(limited.error.code, "RATE_LIMITED");
    assert.ok(Number(limited.headers.get("retry-after")) > 0);
    assert.ok(!JSON.stringify(limited.json).includes("email"),
      "429 does not say which bucket tripped");
    // A different email from the same IP is still limited.
    assert.equal((await client.post("/api/v1/auth/recovery",
      { email: "other@example.com" })).status, 429);
  });
});

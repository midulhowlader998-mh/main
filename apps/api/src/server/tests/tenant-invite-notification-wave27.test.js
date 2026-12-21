/**
 * Wave 27 Dev3: tenant invite -> invitee in-app notification.
 *
 * Counted end-to-end over real HTTP: invite creation (by account id
 * and by identifier) enqueues exactly one in_app notification under
 * the inviting tenant; the invitee — not a member yet, no tenant
 * context bound — reads it from the inbox; a duplicate invite does
 * not notify twice, a role change and a re-invite after decline do;
 * no email/SMS/push delivery is ever queued (no mail claim); the
 * tenant_invite template cannot be forged through HTTP enqueue;
 * another account sees and can mark nothing.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import { InMemoryIdentityRepository } from "../../modules/identity/memory-repository.ts";

class Client {
  constructor(base) { this.base = base; this.cookies = new Map(); }
  async req(method, path, body) {
    const h = {};
    if (this.cookies.size) {
      h.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    }
    if (!["GET", "HEAD"].includes(method)) {
      const token = [...this.cookies].find(([k]) => k.endsWith("csrf"))?.[1];
      if (token) h["x-csrf-token"] = token;
    }
    if (body !== undefined) h["content-type"] = "application/json";
    const res = await fetch(`${this.base}${path}`, {
      method, headers: h,
      body: body === undefined ? undefined : JSON.stringify(body),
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
    return { status: res.status, json, data: json?.data, error: json?.error };
  }
  get(p) { return this.req("GET", p); }
  post(p, body = {}) { return this.req("POST", p, body); }
}

const PASSWORD = "correct-horse-9";
async function makeUser(base, handle) {
  const client = new Client(base);
  const registered = await client.post("/api/v1/auth/register", {
    email: `${handle}@example.com`, handle, displayName: handle,
    password: PASSWORD, dateOfBirth: "2000-01-15",
    termsAccepted: true, termsVersion: "v1",
  });
  assert.equal(registered.status, 202, JSON.stringify(registered.json));
  const login = await client.post("/api/v1/auth/login", {
    email: `${handle}@example.com`, password: PASSWORD,
  });
  assert.equal(login.status, 200, JSON.stringify(login.json));
  return { client, accountId: login.data.accountId };
}

const inboxOf = async (user) => {
  const res = await user.client.get("/api/v1/notifications/inbox");
  assert.equal(res.status, 200, JSON.stringify(res.json));
  return res.data;
};

test("invite notifies invitee in-app once; duplicate does not re-notify", async () => {
  const identityRepo = new InMemoryIdentityRepository();
  const app = await createWiredApp({
    loadModuleCode: false, rateLimit: false,
    identityDeps: { repo: identityRepo },
  });
  const { port } = await app.start(0);
  const base = `http://127.0.0.1:${port}`;
  try {
    const owner = await makeUser(base, "inv_owner");
    const invitee = await makeUser(base, "inv_rahim");
    const stranger = await makeUser(base, "inv_stranger");
    // Verified so invite-by-identifier can resolve the invitee.
    const account = await identityRepo.findAccountByEmail("inv_rahim@example.com");
    account.emailVerified = true;
    account.status = "active";
    await identityRepo.updateAccount(account);

    const created = await owner.client.post("/api/v1/tenants", {
      slug: "shikhor-academy", kind: "school", displayName: "শিখর একাডেমি",
      idempotencyKey: "tenant-create-shikhor-academy",
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    const tenantId = created.data.id;

    // No invite yet: invitee inbox (no tenant context) is empty,
    // not a 403 — the own-invite exception needs no membership.
    const emptyInbox = await inboxOf(invitee);
    assert.deepEqual(emptyInbox.items, []);
    assert.equal(emptyInbox.unreadCount, 0);
    assert.equal(emptyInbox.total, 0);
    assert.equal(emptyInbox.nextCursor, null);
    assert.equal(emptyInbox.push.status, "no_provider");

    // 1) Invite by account id -> exactly one in-app notification.
    const invited = await owner.client.post(
      `/api/v1/tenants/${tenantId}/members`,
      { accountId: invitee.accountId, role: "member" });
    assert.equal(invited.status, 202, JSON.stringify(invited.json));
    let inbox = await inboxOf(invitee);
    assert.equal(inbox.items.length, 1);
    assert.equal(inbox.unreadCount, 1);
    assert.equal(inbox.items[0].templateId, "tenant_invite");
    assert.match(inbox.items[0].body, /শিখর একাডেমি/);
    assert.match(inbox.items[0].body, /সদস্য/);
    const firstNotificationId = inbox.items[0].notificationId;

    // Stored under the inviting tenant, in_app channel only:
    // no email/SMS/push delivery exists, so no mail is claimed.
    const view = app.services.notifications.getNotification(firstNotificationId);
    assert.equal(view.notification.tenantId, tenantId);
    assert.equal(view.notification.userId, invitee.accountId);
    assert.deepEqual(view.deliveries.map((d) => [d.channel, d.status]),
      [["in_app", "delivered"]]);

    // Nobody else sees it: stranger (no context) and the owner
    // (bound to the inviting tenant) both get an empty inbox.
    const strangerInbox = await inboxOf(stranger);
    assert.deepEqual(strangerInbox.items, []);
    assert.equal(strangerInbox.unreadCount, 0);
    assert.equal(strangerInbox.total, 0);
    const ownerInbox = await inboxOf(owner);
    assert.deepEqual(ownerInbox.items, []);
    assert.equal(ownerInbox.unreadCount, 0);
    assert.equal(ownerInbox.total, 0);
    // Stranger cannot mark the invitee's notification read.
    assert.equal((await stranger.client.post(
      `/api/v1/notifications/inbox/${firstNotificationId}/read`, {})).status, 404);
    assert.equal((await inboxOf(invitee)).unreadCount, 1);

    // 2) Duplicate invite, same role (both paths): no new notification.
    assert.equal((await owner.client.post(
      `/api/v1/tenants/${tenantId}/members`,
      { accountId: invitee.accountId, role: "member" })).status, 202);
    assert.equal((await owner.client.post(
      `/api/v1/tenants/${tenantId}/members/invite`,
      { identifier: "inv_rahim@example.com", role: "member" })).status, 202);
    inbox = await inboxOf(invitee);
    assert.equal(inbox.items.length, 1, "duplicate invite must not re-notify");
    assert.equal(inbox.unreadCount, 1);

    // 3) Role change while pending: that is new information, notify.
    assert.equal((await owner.client.post(
      `/api/v1/tenants/${tenantId}/members`,
      { accountId: invitee.accountId, role: "viewer" })).status, 202);
    inbox = await inboxOf(invitee);
    assert.equal(inbox.items.length, 2);
    assert.equal(inbox.unreadCount, 2);
    assert.match(inbox.items[0].body, /দর্শক/);

    // 4) The template cannot be forged through HTTP enqueue.
    const forged = await owner.client.post("/api/v1/notifications", {
      userId: owner.accountId, templateId: "tenant_invite",
      vars: { tenantName: "ভুয়া", tenantSlug: "fake", role: "মালিক" },
    });
    assert.equal(forged.status, 400, JSON.stringify(forged.json));
    assert.equal(forged.error.code, "TEMPLATE_NOT_ENQUEUEABLE");
    assert.equal((await inboxOf(invitee)).items.length, 2);

    // 5) Invitee marks one read without any tenant context.
    const read = await invitee.client.post(
      `/api/v1/notifications/inbox/${firstNotificationId}/read`, {});
    assert.equal(read.status, 200, JSON.stringify(read.json));
    assert.equal(read.data.unreadCount, 1);

    // 6) Decline, then re-invite with the same role: notify again
    // (the previous invite is no longer live).
    const mine = await invitee.client.get("/api/v1/tenants/my-invites");
    assert.equal(mine.data.invites.length, 1);
    assert.equal(mine.data.invites[0].role, "viewer");
    assert.equal((await invitee.client.post(
      `/api/v1/tenants/invites/${mine.data.invites[0].id}/decline`, {})).status, 200);
    assert.equal((await owner.client.post(
      `/api/v1/tenants/${tenantId}/members`,
      { accountId: invitee.accountId, role: "viewer" })).status, 202);
    inbox = await inboxOf(invitee);
    assert.equal(inbox.items.length, 3);
    assert.equal(inbox.unreadCount, 2);

    // 7) Accept + switch into the tenant: the same 3 notifications,
    // counted once each, still readable from the bound context.
    const mine2 = await invitee.client.get("/api/v1/tenants/my-invites");
    assert.equal((await invitee.client.post(
      `/api/v1/tenants/invites/${mine2.data.invites[0].id}/accept`, {})).status, 201);
    assert.equal((await invitee.client.post(
      "/api/v1/tenants/context", { tenantId })).status, 200);
    inbox = await inboxOf(invitee);
    assert.equal(inbox.items.length, 3);
    assert.equal(inbox.unreadCount, 2);
    assert.equal(new Set(inbox.items.map((i) => i.notificationId)).size, 3);

    // Every delivery in the whole store is in_app: no mail claim.
    const channels = [...app.services.notifications.store.deliveries.values()]
      .map((d) => d.channel);
    assert.equal(channels.length, 3);
    assert.ok(channels.every((c) => c === "in_app"));
  } finally {
    await app.close();
  }
});

test("invite to a nonexistent identifier notifies nobody", async () => {
  const app = await createWiredApp({ loadModuleCode: false, rateLimit: false });
  const { port } = await app.start(0);
  const base = `http://127.0.0.1:${port}`;
  try {
    const owner = await makeUser(base, "inv2_owner");
    const created = await owner.client.post("/api/v1/tenants", {
      slug: "ghost-school", kind: "school", displayName: "Ghost School",
      idempotencyKey: "tenant-create-ghost-school",
      locale: "en",
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    const res = await owner.client.post(
      `/api/v1/tenants/${created.data.id}/members/invite`,
      { identifier: "nobody@example.com", role: "member" });
    assert.equal(res.status, 202);
    assert.deepEqual(res.data, { inviteSent: true });
    assert.equal(app.services.notifications.stats().notifications, 0);
    const ownerInbox2 = await inboxOf(owner);
    assert.deepEqual(ownerInbox2.items, []);
    assert.equal(ownerInbox2.unreadCount, 0);
    assert.equal(ownerInbox2.total, 0);
  } finally {
    await app.close();
  }
});

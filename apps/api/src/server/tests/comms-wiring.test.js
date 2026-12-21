/**
 * Wave 12 Dev4: community + chat + support + notifications wired end
 * to end over real HTTP — session auth, tenant context, dotted gates,
 * membership-derived roles, optional-auth public reads, anti-stranger
 * chat directory, requester isolation, honest notification delivery,
 * and body-spoofing attempts (actorId/roles/tenantId/category/channel
 * claims must never grant anything).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import {
  COMMUNITY_ROUTE_PERMISSIONS, CHAT_ROUTE_PERMISSIONS,
  SUPPORT_ROUTE_PERMISSIONS, NOTIFICATION_ROUTE_PERMISSIONS,
} from "../comms-wiring.js";
import { communityRoutes } from "../../modules/community/index.ts";
import { PERMISSION_BY_CODE } from "../../modules/rbac/catalog.js";
import { isValidPermission } from "../permissions.js";

async function withWired(options, fn) {
  const app = await createWiredApp({ loadModuleCode: false, rateLimit: false, ...options });
  const { port } = await app.start(0);
  try {
    return await fn(app, `http://127.0.0.1:${port}`);
  } finally {
    await app.close();
  }
}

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
  put(p, body = {}, opts) { return this.req("PUT", p, { body, ...opts }); }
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
  assert.equal(registered.status, 202, JSON.stringify(registered.json));
  const login = await client.post("/api/v1/auth/login", {
    email: `${handle}@example.com`, password: PASSWORD,
  });
  assert.equal(login.status, 200, JSON.stringify(login.json));
  return { client, accountId: login.data.accountId };
}
async function makeTenant(client, slug) {
  const created = await client.post("/api/v1/tenants", {
    slug, kind: "school", displayName: slug,
    idempotencyKey: `tenant-create-${slug}`,
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  return created.data;
}
async function addMember(owner, tenant, user, role) {
  const invited = await owner.client.post(`/api/v1/tenants/${tenant.id}/members`,
    { accountId: user.accountId, role });
  assert.equal(invited.status, 202, JSON.stringify(invited.json));
  const accepted = await user.client.post(
    `/api/v1/tenants/invites/${invited.data.id}/accept`, {});
  assert.equal(accepted.status, 201, JSON.stringify(accepted.json));
  const ctx = await user.client.post("/api/v1/tenants/context", { tenantId: tenant.id });
  assert.equal(ctx.status, 200, JSON.stringify(ctx.json));
}

test("route tables: counts, valid permissions, catalog-backed dotted codes", () => {
  assert.equal(Object.keys(COMMUNITY_ROUTE_PERMISSIONS).length, 44);
  assert.equal(Object.keys(CHAT_ROUTE_PERMISSIONS).length, 30);
  assert.equal(Object.keys(SUPPORT_ROUTE_PERMISSIONS).length, 21);
  assert.equal(Object.keys(NOTIFICATION_ROUTE_PERMISSIONS).length, 11);
  for (const map of [COMMUNITY_ROUTE_PERMISSIONS, CHAT_ROUTE_PERMISSIONS,
    SUPPORT_ROUTE_PERMISSIONS, NOTIFICATION_ROUTE_PERMISSIONS]) {
    for (const [key, permission] of Object.entries(map)) {
      assert.ok(isValidPermission(permission), `${key} -> ${permission}`);
      if (permission.includes(".")) {
        assert.ok(PERMISSION_BY_CODE.has(permission),
          `${permission} exists in the RBAC catalog (not unknown_permission)`);
      }
    }
  }
  // Community public only where the module itself declares public.
  for (const route of communityRoutes({})) {
    const key = `${route.method} ${route.pattern}`;
    assert.equal(COMMUNITY_ROUTE_PERMISSIONS[key] === "public",
      route.permission === "public", key);
  }
  assert.ok(Object.values(SUPPORT_ROUTE_PERMISSIONS)
    .every((p) => p === "authenticated"));
});

test("community: public discovery, optional-auth private reads, moderation", async () => {
  await withWired({}, async (app, base) => {
    const anon = new Client(base);
    assert.deepEqual((await anon.get("/api/v1/community/groups")).data.items, []);
    assert.equal((await anon.post("/api/v1/community/groups", { name: "Nope" })).status, 401);

    const owner = await makeUser(base, "comm_owner");
    const member = await makeUser(base, "comm_member");
    const outsider = await makeUser(base, "comm_outsider");

    const group = await owner.client.post("/api/v1/community/groups", {
      name: "English Practice BD", description: "Practice together",
      actorId: member.accountId, roles: ["platform_moderator"],
    });
    assert.equal(group.status, 201, JSON.stringify(group.json));
    assert.equal(group.data.ownerId, owner.accountId, "body actorId ignored");
    const groupId = group.data.id;
    assert.equal((await anon.get("/api/v1/community/groups")).data.total, 1);
    assert.equal((await anon.get(`/api/v1/community/groups/by-slug/${group.data.slug}`)).status, 200);

    assert.equal((await member.client.post(
      `/api/v1/community/groups/${groupId}/join`, {})).status, 201);
    const post = await member.client.post(`/api/v1/community/groups/${groupId}/posts`,
      { body: "Hello everyone" });
    assert.equal(post.status, 201, JSON.stringify(post.json));
    // CSRF still enforced on community writes.
    assert.equal((await member.client.post(`/api/v1/community/groups/${groupId}/posts`,
      { body: "no csrf" }, { csrf: false })).status, 403);
    const reaction = await owner.client.post("/api/v1/community/reactions",
      { targetType: "post", targetId: post.data.id, type: "support" });
    assert.deepEqual(reaction.data.counts, { support: 1 });
    assert.equal((await anon.get(`/api/v1/community/groups/${groupId}/posts`)).data.total, 1);

    // Q&A: ask, answer, vote, accept (asker only).
    const question = await member.client.post(
      `/api/v1/community/groups/${groupId}/questions`,
      { title: "How to practise speaking?", body: "Daily tips?", tags: ["speaking"] });
    assert.equal(question.status, 201, JSON.stringify(question.json));
    const answer = await owner.client.post(
      `/api/v1/community/questions/${question.data.id}/answers`,
      { body: "Speak ten minutes daily." });
    assert.equal(answer.status, 201, JSON.stringify(answer.json));
    const vote = await member.client.post("/api/v1/community/votes",
      { targetType: "answer", targetId: answer.data.id, value: 1 });
    assert.equal(vote.data.score, 1);
    assert.equal((await owner.client.post(
      `/api/v1/community/questions/${question.data.id}/accept`,
      { answerId: answer.data.id })).status, 403, "only the asker accepts");
    const accepted = await member.client.post(
      `/api/v1/community/questions/${question.data.id}/accept`,
      { answerId: answer.data.id });
    assert.equal(accepted.data.acceptedAnswerId, answer.data.id);

    // Private group: invisible to anon and outsiders, readable by its
    // owner/member over the same public routes via optional auth.
    const priv = await owner.client.post("/api/v1/community/groups", {
      name: "Secret Class", visibility: "private",
    });
    assert.equal(priv.status, 201, JSON.stringify(priv.json));
    assert.equal((await anon.get(
      `/api/v1/community/groups/by-slug/${priv.data.slug}`)).status, 404);
    assert.equal((await outsider.client.get(
      `/api/v1/community/groups/by-slug/${priv.data.slug}`)).status, 404);
    assert.equal((await owner.client.get(
      `/api/v1/community/groups/by-slug/${priv.data.slug}`)).status, 200,
      "verified session personalizes the public read");
    const secretPost = await owner.client.post(
      `/api/v1/community/groups/${priv.data.id}/posts`, { body: "class only" });
    assert.equal(secretPost.status, 201);
    assert.equal((await anon.get(
      `/api/v1/community/groups/${priv.data.id}/posts`)).status, 404);
    assert.equal((await owner.client.get(
      `/api/v1/community/groups/${priv.data.id}/posts`)).data.total, 1);
    // Approval join: pending until the group owner decides.
    const joinReq = await member.client.post(
      `/api/v1/community/groups/${priv.data.id}/join`, {});
    assert.equal(joinReq.data.status, "pending");
    assert.equal((await member.client.get(
      `/api/v1/community/groups/${priv.data.id}/posts`)).status, 404);
    assert.equal((await owner.client.post(
      `/api/v1/community/groups/${priv.data.id}/join-requests/${member.accountId}/decide`,
      { decision: "approve" })).status, 200);
    assert.equal((await member.client.get(
      `/api/v1/community/groups/${priv.data.id}/posts`)).data.total, 1);

    // Report -> group-owner moderation -> appeal -> platform decision.
    const report = await owner.client.post("/api/v1/community/reports",
      { targetType: "post", targetId: post.data.id, reason: "spam" });
    assert.equal(report.status, 201, JSON.stringify(report.json));
    const memberModerate = await member.client.post(
      "/api/v1/community/moderation/actions", {
        targetType: "post", targetId: post.data.id, kind: "remove_content",
        note: "spam", roles: ["platform_moderator"], isPlatformModerator: true,
      });
    assert.equal(memberModerate.status, 403, "body role claims grant nothing");
    const action = await owner.client.post("/api/v1/community/moderation/actions", {
      reportId: report.data.id, targetType: "post", targetId: post.data.id,
      kind: "remove_content", note: "Spam",
    });
    assert.equal(action.status, 201, JSON.stringify(action.json));
    assert.equal((await anon.get(
      `/api/v1/community/groups/${groupId}/posts`)).data.items[0].body, "");
    const appeal = await member.client.post(
      `/api/v1/community/moderation/actions/${action.data.id}/appeal`,
      { grounds: "It was an introduction" });
    assert.equal(appeal.status, 201, JSON.stringify(appeal.json));
    assert.equal((await owner.client.post(
      `/api/v1/community/moderation/appeals/${appeal.data.id}/decide`,
      { decision: "overturn", note: "ok" })).status, 403,
      "the acting moderator cannot decide the appeal");
    app.services.rbac.bootstrapPlatformSuperAdmin(outsider.accountId,
      { by: "host", reason: "test platform moderator" });
    const decided = await outsider.client.post(
      `/api/v1/community/moderation/appeals/${appeal.data.id}/decide`,
      { decision: "overturn", note: "Introduction posts are allowed" });
    assert.equal(decided.status, 200, JSON.stringify(decided.json));
    assert.equal((await anon.get(
      `/api/v1/community/groups/${groupId}/posts`)).data.items[0].body,
    "Hello everyone", "overturn restores the removed post");
  });
});

test("chat: tenant gates, shared-group direct rule, moderation hold", async () => {
  await withWired({}, async (_app, base) => {
    const anon = new Client(base);
    assert.equal((await anon.get("/api/v1/chat/conversations")).status, 401);

    const owner = await makeUser(base, "chat_owner");
    const member = await makeUser(base, "chat_member");
    const viewer = await makeUser(base, "chat_viewer");
    const tenant = await makeTenant(owner.client, "chat-school");
    await addMember(owner, tenant, member, "member");
    await addMember(owner, tenant, viewer, "viewer");

    // No shared community group yet: direct chat is refused (no strangers).
    const stranger = await member.client.post("/api/v1/chat/conversations/direct",
      { otherUserId: viewer.accountId });
    assert.equal(stranger.status, 403);
    assert.equal(stranger.error.code, "NO_SHARED_GROUP");

    // Both join the same community group -> direct chat opens.
    const group = await owner.client.post("/api/v1/community/groups",
      { name: "Class Six A" });
    await member.client.post(`/api/v1/community/groups/${group.data.id}/join`, {});
    const direct = await member.client.post("/api/v1/chat/conversations/direct",
      { otherUserId: owner.accountId, tenantId: "spoofed", role: "ops" });
    assert.equal(direct.status, 201, JSON.stringify(direct.json));
    assert.equal(direct.data.conversation.tenantId, tenant.id, "body tenantId ignored");
    const convId = direct.data.conversation.id;
    const again = await owner.client.post("/api/v1/chat/conversations/direct",
      { otherUserId: member.accountId });
    assert.equal(again.status, 200);
    assert.equal(again.data.created, false);
    assert.equal(again.data.conversation.id, convId);

    const sent = await member.client.post(`/api/v1/chat/conversations/${convId}/messages`,
      { body: "Assalamu alaikum", clientMessageId: "m-1" });
    assert.equal(sent.status, 201, JSON.stringify(sent.json));
    const retry = await member.client.post(`/api/v1/chat/conversations/${convId}/messages`,
      { body: "Assalamu alaikum", clientMessageId: "m-1" });
    assert.equal(retry.status, 200);
    assert.equal(retry.data.created, false, "idempotent send");
    const inbox = await owner.client.get(`/api/v1/chat/conversations/${convId}/messages`);
    assert.equal(inbox.data.messages.length, 1);
    const read = await owner.client.post(`/api/v1/chat/conversations/${convId}/read`, {});
    assert.equal(read.data.unreadCount, 0);
    const reacted = await owner.client.post(
      `/api/v1/chat/messages/${sent.data.message.id}/reactions`, { emoji: "👍" });
    assert.equal(reacted.status, 200, JSON.stringify(reacted.json));

    // Group conversation: viewer participant reads but cannot write.
    const groupConv = await owner.client.post("/api/v1/chat/conversations/group",
      { name: "Class chat", memberIds: [member.accountId, viewer.accountId] });
    assert.equal(groupConv.status, 201, JSON.stringify(groupConv.json));
    const gId = groupConv.data.conversation.id;
    await owner.client.post(`/api/v1/chat/conversations/${gId}/messages`,
      { body: "Welcome class" });
    assert.equal((await viewer.client.get(
      `/api/v1/chat/conversations/${gId}/messages`)).data.messages.length, 1);
    assert.equal((await viewer.client.post(
      `/api/v1/chat/conversations/${gId}/messages`, { body: "hi" })).status, 403,
    "viewer lacks tenant.resource.create");

    // Cross-tenant: another tenant's owner cannot see the conversation.
    const other = await makeUser(base, "chat_other");
    await makeTenant(other.client, "chat-other-school");
    assert.equal((await other.client.get(
      `/api/v1/chat/conversations/${convId}`)).status, 404);
    assert.equal((await other.client.get(
      `/api/v1/chat/conversations/${convId}/messages`)).status, 404);

    // Moderation: plain member denied; tenant owner (admin) holds and
    // releases a message; held content is invisible to participants.
    assert.equal((await member.client.get("/api/v1/chat/moderation/held")).status, 403);
    const held = await owner.client.post(
      `/api/v1/chat/moderation/messages/${sent.data.message.id}/hold`,
      { reason: "review" });
    assert.equal(held.status, 200, JSON.stringify(held.json));
    assert.equal(held.data.status, "held");
    const memberView = await member.client.get(
      `/api/v1/chat/conversations/${convId}/messages`);
    assert.equal(memberView.data.messages[0].holdReason, "under_review",
      "author sees under_review, not the trigger");
    const heldList = await owner.client.get("/api/v1/chat/moderation/held");
    assert.equal(heldList.data.messages.length, 1);
    assert.equal((await owner.client.post(
      `/api/v1/chat/moderation/messages/${sent.data.message.id}/approve`,
      { reason: "fine" })).data.status, "visible");

    // Block stops direct sending both ways; unblock restores it.
    assert.equal((await member.client.post("/api/v1/chat/blocks",
      { userId: owner.accountId })).status, 200);
    const blockedSend = await owner.client.post(
      `/api/v1/chat/conversations/${convId}/messages`, { body: "hello?" });
    assert.equal(blockedSend.status, 403);
    assert.equal(blockedSend.error.code, "BLOCKED");
    assert.equal((await member.client.delete(
      `/api/v1/chat/blocks/${owner.accountId}`)).status, 200);
    assert.equal((await owner.client.post(
      `/api/v1/chat/conversations/${convId}/messages`, { body: "hello again" })).status, 201);

    // No tenant context: dotted gate denies before anything leaks.
    const noCtx = await makeUser(base, "chat_noctx");
    const denied = await noCtx.client.get("/api/v1/chat/conversations");
    assert.equal(denied.status, 403);
    assert.equal(denied.error.details.reason, "tenant_required");
  });
});

test("support: requester isolation, staff roles, macros, SLA, CSAT", async () => {
  await withWired({}, async (_app, base) => {
    const owner = await makeUser(base, "sup_owner");
    const member = await makeUser(base, "sup_member");
    const manager = await makeUser(base, "sup_manager");
    const viewer = await makeUser(base, "sup_viewer");
    const tenant = await makeTenant(owner.client, "sup-school");
    await addMember(owner, tenant, member, "member");
    await addMember(owner, tenant, manager, "manager");
    await addMember(owner, tenant, viewer, "viewer");

    // No tenant context -> honest 403, nothing created.
    const noCtx = await makeUser(base, "sup_noctx");
    assert.equal((await noCtx.client.post("/api/v1/support/tickets",
      { subject: "Help", body: "please" })).status, 403);

    // Requester cannot create for someone else (body spoof denied).
    assert.equal((await member.client.post("/api/v1/support/tickets", {
      subject: "For owner", body: "spoof", requesterId: owner.accountId,
    })).status, 403);
    const created = await member.client.post("/api/v1/support/tickets", {
      subject: "Cannot see result", body: "Result page is blank",
      actorId: owner.accountId, actorRole: "admin", tenantId: "spoofed",
      idempotencyKey: "ticket-key-1",
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    assert.equal(created.data.ticket.requesterId, member.accountId);
    assert.equal(created.data.ticket.tenantId, tenant.id);
    const ticketId = created.data.ticket.id;
    const replay = await member.client.post("/api/v1/support/tickets", {
      subject: "Cannot see result", body: "Result page is blank",
      idempotencyKey: "ticket-key-1",
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.data.deduplicated, true);

    // Another requester cannot see it; staff can.
    assert.equal((await viewer.client.get(
      `/api/v1/support/tickets/${ticketId}`)).status, 404);
    assert.deepEqual((await viewer.client.get("/api/v1/support/tickets")).data.tickets ?? [], []);
    const staffList = await manager.client.get("/api/v1/support/tickets");
    assert.equal(staffList.status, 200, JSON.stringify(staffList.json));

    // Staff reply + internal note; requester never sees the note.
    const reply = await manager.client.post(
      `/api/v1/support/tickets/${ticketId}/replies`,
      { body: "We are checking your result." });
    assert.equal(reply.status, 200, JSON.stringify(reply.json));
    assert.equal(reply.data.status, "open");
    assert.ok(reply.data.firstResponseAt);
    assert.equal((await member.client.post(
      `/api/v1/support/tickets/${ticketId}/notes`, { body: "sneaky" })).status, 403);
    assert.equal((await manager.client.post(
      `/api/v1/support/tickets/${ticketId}/notes`,
      { body: "internal: db row missing" })).status, 200);
    const memberView = await member.client.get(`/api/v1/support/tickets/${ticketId}`);
    assert.ok(!JSON.stringify(memberView.data).includes("internal: db row missing"),
      "internal notes never reach the requester");

    // Staff-only operations deny requesters, work for the agent.
    assert.equal((await member.client.post(
      `/api/v1/support/tickets/${ticketId}/assign`,
      { assigneeId: manager.accountId })).status, 403);
    assert.equal((await manager.client.post(
      `/api/v1/support/tickets/${ticketId}/assign`,
      { assigneeId: manager.accountId })).status, 200);
    assert.equal((await manager.client.post(
      `/api/v1/support/tickets/${ticketId}/priority`,
      { priority: "high" })).status, 200);
    assert.equal((await manager.client.post(
      `/api/v1/support/tickets/${ticketId}/tags`,
      { tags: ["result"] })).status, 200);
    assert.equal((await member.client.get("/api/v1/support/stats")).status, 403);
    assert.equal((await manager.client.get("/api/v1/support/stats")).status, 200);

    // Macro: staff create + apply on a fresh ticket.
    const macro = await manager.client.post("/api/v1/support/macros", {
      name: "Greeting", body: "Hello, ticket {{ticket_id}} received.",
      visibility: "public",
    });
    assert.equal(macro.status, 201, JSON.stringify(macro.json));
    const second = await viewer.client.post("/api/v1/support/tickets",
      { subject: "Fee question", body: "How to pay?" });
    assert.equal(second.status, 201, JSON.stringify(second.json));
    const applied = await manager.client.post(
      `/api/v1/support/tickets/${second.data.ticket.id}/macros/${macro.data.id}/apply`, {});
    assert.equal(applied.status, 200, JSON.stringify(applied.json));
    assert.ok(JSON.stringify(applied.data).includes(second.data.ticket.id));

    // Resolve + CSAT by the requester only, once.
    assert.equal((await manager.client.post(
      `/api/v1/support/tickets/${ticketId}/status`,
      { status: "resolved" })).status, 200);
    assert.equal((await viewer.client.post(
      `/api/v1/support/tickets/${ticketId}/csat`, { rating: 5 })).status, 404,
    "someone else's ticket is indistinguishable from missing");
    assert.equal((await member.client.post(
      `/api/v1/support/tickets/${ticketId}/csat`,
      { rating: 5, comment: "Solved" })).status, 200);
    assert.equal((await member.client.post(
      `/api/v1/support/tickets/${ticketId}/csat`, { rating: 1 })).status, 409);

    // SLA policy: agent cannot change it, tenant admin (owner) can.
    const sla = await owner.client.get("/api/v1/support/sla-policy");
    assert.equal(sla.status, 200);
    assert.equal((await manager.client.put("/api/v1/support/sla-policy",
      { policies: sla.data.policies })).status, 403);
    assert.equal((await owner.client.put("/api/v1/support/sla-policy",
      { policies: sla.data.policies })).status, 200);

    // Cross-tenant ticket id is NOT_FOUND.
    const other = await makeUser(base, "sup_other");
    await makeTenant(other.client, "sup-other-school");
    assert.equal((await other.client.get(
      `/api/v1/support/tickets/${ticketId}`)).status, 404);
  });
});

test("notifications: honest in-app delivery, preferences, opt-out, gates", async () => {
  await withWired({}, async (app, base) => {
    const owner = await makeUser(base, "notif_owner");
    const member = await makeUser(base, "notif_member");
    const viewer = await makeUser(base, "notif_viewer");
    const tenant = await makeTenant(owner.client, "notif-school");
    await addMember(owner, tenant, member, "member");
    await addMember(owner, tenant, viewer, "viewer");

    // Wave 27: joining via invite left each member exactly one
    // tenant_invite notification, unread in their inbox.
    const memberInbox0 = (await member.client.get("/api/v1/notifications/inbox")).data;
    assert.equal(memberInbox0.items.length, 1);
    assert.equal(memberInbox0.items[0].templateId, "tenant_invite");
    assert.equal(memberInbox0.unreadCount, 1);
    // Plain members cannot enqueue; manager+ (tenant.content.moderate) can.
    assert.equal((await member.client.post("/api/v1/notifications", {
      userId: member.accountId, templateId: "welcome", vars: { name: "Member" },
    })).status, 403);
    // Non-member target is refused, never silently queued.
    const outsider = await makeUser(base, "notif_outsider");
    assert.equal((await owner.client.post("/api/v1/notifications", {
      userId: outsider.accountId, templateId: "welcome", vars: { name: "X" },
    })).status, 422);

    // Channel/category/destination spoofs are ignored: in_app only.
    const sent = await owner.client.post("/api/v1/notifications", {
      userId: member.accountId, templateId: "welcome", vars: { name: "Member" },
      channels: ["email"], category: "security",
      destinations: { email: "victim@example.com" },
      tenantId: "spoofed", idempotencyKey: "n-1",
    });
    assert.equal(sent.status, 201, JSON.stringify(sent.json));
    assert.equal(sent.data.notification.tenantId, tenant.id);
    assert.equal(sent.data.notification.category, "transactional",
      "body category ignored (no security opt-out bypass)");
    assert.equal(sent.data.deliveries.length, 1);
    assert.equal(sent.data.deliveries[0].channel, "in_app");
    assert.equal(sent.data.deliveries[0].status, "delivered",
      "delivered only after the real inbox write");
    const notificationId = sent.data.notification.id;
    const replay = await owner.client.post("/api/v1/notifications", {
      userId: member.accountId, templateId: "welcome", vars: { name: "Member" },
      idempotencyKey: "n-1",
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.data.duplicate, true);

    const inbox = await member.client.get("/api/v1/notifications/inbox");
    assert.equal(inbox.data.unreadCount, 2, "welcome + tenant_invite");
    assert.equal(inbox.data.items[0].notificationId, notificationId);
    const viewerInbox = (await viewer.client.get("/api/v1/notifications/inbox")).data;
    assert.equal(viewerInbox.items.length, 1, "inbox is per-user");
    assert.equal(viewerInbox.items[0].templateId, "tenant_invite");
    assert.equal(viewerInbox.unreadCount, 1);
    const read = await member.client.post(
      `/api/v1/notifications/inbox/${notificationId}/read`, {});
    assert.equal(read.status, 200);
    assert.equal(read.data.unreadCount, 1, "tenant_invite still unread");
    assert.equal((await viewer.client.post(
      `/api/v1/notifications/inbox/${notificationId}/read`, {})).status, 404);

    // Preferences: locale + category opt-out are honoured on enqueue.
    const prefs = await member.client.put("/api/v1/notifications/preferences", {
      locale: "en", categories: { transactional: false },
      userId: viewer.accountId,
    });
    assert.equal(prefs.status, 200, JSON.stringify(prefs.json));
    assert.equal(prefs.data.preferences.locale, "en");
    assert.equal((await viewer.client.get("/api/v1/notifications/preferences"))
      .data.preferences.locale, "bn", "body userId ignored");
    const suppressed = await owner.client.post("/api/v1/notifications", {
      userId: member.accountId, templateId: "welcome", vars: { name: "Member" },
      category: "security",
    });
    assert.equal(suppressed.data.deliveries[0].status, "suppressed",
      "opt-out honoured; security claim in body changes nothing");
    assert.equal((await member.client.get("/api/v1/notifications/inbox"))
      .data.unreadCount, 1, "suppressed welcome adds nothing");

    // Future-scheduled stays honestly queued, then cancels.
    const scheduled = await owner.client.post("/api/v1/notifications", {
      userId: viewer.accountId, templateId: "welcome", vars: { name: "Viewer" },
      scheduledFor: new Date(Date.now() + 3600_000).toISOString(),
    });
    assert.equal(scheduled.data.deliveries[0].status, "queued");
    const viewerInbox2 = (await viewer.client.get("/api/v1/notifications/inbox")).data;
    assert.equal(viewerInbox2.items.length, 1,
      "scheduled welcome not in inbox; only tenant_invite");
    assert.equal(viewerInbox2.unreadCount, 1);
    assert.equal((await owner.client.post(
      `/api/v1/notifications/${scheduled.data.notification.id}/cancel`, {})).status, 200);

    // Cross-tenant read is NOT_FOUND even for a tenant moderator there.
    const other = await makeUser(base, "notif_other");
    await makeTenant(other.client, "notif-other-school");
    assert.equal((await other.client.get(
      `/api/v1/notifications/${notificationId}`)).status, 404);
    assert.equal((await owner.client.get(
      `/api/v1/notifications/${notificationId}`)).status, 200);

    // Queue stats/process are platform-system gated.
    assert.equal((await owner.client.get("/api/v1/notifications/stats")).status, 403);
    app.services.rbac.bootstrapPlatformSuperAdmin(owner.accountId,
      { by: "host", reason: "test platform operator" });
    const stats = await owner.client.get("/api/v1/notifications/stats");
    assert.equal(stats.status, 200, JSON.stringify(stats.json));
    assert.ok(stats.data.stats.notifications >= 3);
    assert.equal((await owner.client.post(
      "/api/v1/notifications/process-queue", {})).status, 200);
  });
});

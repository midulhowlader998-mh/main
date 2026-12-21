/**
 * Wave 12 Dev4 — community + chat + support + notifications HTTP wiring.
 *
 * Permission model (only codes that exist in the RBAC catalog today;
 * module-internal codes like community.post.create would deny everyone
 * as unknown_permission, so they are translated, never mounted raw):
 *
 * Community is platform-wide. Module-declared public reads stay public
 * (anonymous discovery), but the handler optionally verifies a session
 * cookie through app.auth so a signed-in member can read their private
 * groups on the same routes — an invalid/absent cookie is simply
 * anonymous, never an error and never trusted unverified. Every other
 * route is "authenticated" and the domain enforces group membership /
 * ownership / group-admin itself; platform.content.moderate (platform
 * ops/super-admin) additionally derives the module's platform_moderator
 * role. Body actorId/roles/isAdmin claims are stripped/allowlisted.
 *
 * Chat is tenant-bound and anti-stranger (module rule): reads need
 * tenant.resource.read, writes tenant.resource.create (viewer/guardian
 * is read-only, as in learning), and current tenant membership is
 * re-read per request so removal/demotion applies at once. The chat
 * directory is a per-request snapshot built server-side from tenant
 * membership + shared community groups (never from the request), so a
 * direct chat still requires a shared community group. Tenant
 * owner/admin derive chat role "admin", manager "moderator";
 * platform.content.moderate derives cross-tenant "ops" for the
 * moderation routes only. No realtime transport exists — clients poll;
 * nothing here claims device delivery.
 *
 * Support is tenant-bound: any current tenant member may open/read
 * their own tickets (requester); owner/admin derive support "admin",
 * manager or platform.support.reply derives "agent". The service then
 * enforces requester isolation, staff-only notes/macros/stats and
 * admin-only SLA policy. Kill-switch stays host-only, unrouted.
 *
 * Notifications: self-service inbox/preferences are tenant-bound to
 * the session user (tenant+user from session, never body), with one
 * Wave 27 exception: the inbox also shows the caller's own
 * tenant_invite notifications (stored under the inviting tenant,
 * which the invitee has not joined yet; system-only template, HTTP
 * enqueue refuses it). Enqueue
 * over HTTP is tenant.content.moderate (manager+) into the bound
 * tenant, in_app channel ONLY — external destinations must come from
 * verified identity data, not a request body, so email/SMS/push stay
 * host-internal (Wave 19: the email provider itself is wired from
 * env by mail-wiring.js for host enqueues; HTTP still cannot name a
 * destination); category is never body-supplied
 * (claiming "security" would bypass opt-outs). The enqueue handler
 * runs one queue-processing step so in-app delivery is real before it
 * answers, and reports the stored delivery state honestly (queued for
 * future-scheduled, delivered only after the inbox write). Provider
 * receipts, kill-switch and provider config are host-only, unrouted —
 * nobody can mark a message delivered over HTTP.
 *
 * Persistence honesty: defaults are the modules' in-memory stores.
 * createWiredApp({ persistent: true }) therefore also requires
 * injected community/chat/support/notifications services.
 */
import { HttpError } from "./errors.js";
import { CommunityService, communityRoutes } from "../modules/community/index.ts";
import { ChatService, MembershipDirectory } from "../modules/chat/index.js";
import { SupportService, createSupportRoutes } from "../modules/support/index.js";
import { NotificationService } from "../modules/notifications/index.js";
import { createNotificationInboxWiring } from "./wiring-steps-0071-0075.js";

const BN_BY_STATUS = {
  400: "তথ্য ঠিকভাবে দেওয়া হয়নি",
  401: "প্রথমে লগইন করতে হবে",
  403: "এই কাজের অনুমতি আপনার নেই",
  404: "খুঁজে পাওয়া যায়নি",
  409: "একই তথ্য আগেই আছে বা অবস্থা বদলে গেছে",
  422: "বর্তমান অবস্থায় এই কাজ করা যাবে না",
  429: "অনেক বেশি অনুরোধ হয়েছে; কিছুক্ষণ পরে আবার চেষ্টা করুন",
  503: "এই সেবা সাময়িকভাবে বন্ধ আছে",
};
const bn = (status) => BN_BY_STATUS[status] ?? "অনুরোধটি সম্পন্ন করা যায়নি";

const pick = (obj, keys) => {
  const out = {};
  for (const k of keys) if (obj && obj[k] !== undefined) out[k] = obj[k];
  return out;
};

/** Community: public stays public; the rest is authenticated + domain. */
export const COMMUNITY_ROUTE_PERMISSIONS = Object.freeze(Object.fromEntries(
  communityRoutes({}).map((r) => [
    `${r.method} ${r.pattern}`,
    r.permission === "public" ? "public" : "authenticated",
  ]),
));
// Passthrough-body routes get an allowlist; other module handlers pick
// named fields themselves and never read actor/role claims.
const COMMUNITY_BODY_ALLOWLIST = {
  "POST /api/v1/community/groups":
    ["name", "description", "kind", "visibility", "joinPolicy", "commentsEnabled"],
  "PATCH /api/v1/community/groups/:id":
    ["name", "description", "joinPolicy", "commentsEnabled"],
  "POST /api/v1/community/groups/:id/invites": ["maxUses", "ttlMs"],
  "POST /api/v1/community/groups/:id/questions": ["title", "body", "tags"],
  "POST /api/v1/community/reports": ["targetType", "targetId", "reason", "detail"],
  "POST /api/v1/community/moderation/actions":
    ["reportId", "targetType", "targetId", "kind", "note", "suspendMs", "groupId"],
};
const SPOOF_KEYS = ["actorId", "actor", "roles", "isAdmin", "isPlatformModerator", "tenantId"];

export const CHAT_ROUTE_PERMISSIONS = Object.freeze({
  "GET /api/v1/chat/conversations": "tenant.resource.read",
  "POST /api/v1/chat/conversations/direct": "tenant.resource.create",
  "POST /api/v1/chat/conversations/group": "tenant.resource.create",
  "GET /api/v1/chat/conversations/:id": "tenant.resource.read",
  "PATCH /api/v1/chat/conversations/:id": "tenant.resource.create",
  "POST /api/v1/chat/conversations/:id/archive": "tenant.resource.create",
  "POST /api/v1/chat/conversations/:id/mute": "tenant.resource.create",
  "POST /api/v1/chat/conversations/:id/leave": "tenant.resource.create",
  "POST /api/v1/chat/conversations/:id/transfer-ownership": "tenant.resource.create",
  "POST /api/v1/chat/conversations/:id/members": "tenant.resource.create",
  "DELETE /api/v1/chat/conversations/:id/members/:userId": "tenant.resource.create",
  "POST /api/v1/chat/conversations/:id/members/:userId/role": "tenant.resource.create",
  "GET /api/v1/chat/conversations/:id/messages": "tenant.resource.read",
  "POST /api/v1/chat/conversations/:id/messages": "tenant.resource.create",
  "POST /api/v1/chat/conversations/:id/read": "tenant.resource.create",
  "PATCH /api/v1/chat/messages/:id": "tenant.resource.create",
  "DELETE /api/v1/chat/messages/:id": "tenant.resource.create",
  "POST /api/v1/chat/messages/:id/reactions": "tenant.resource.create",
  "POST /api/v1/chat/messages/:id/report": "tenant.resource.create",
  "GET /api/v1/chat/blocks": "tenant.resource.read",
  "POST /api/v1/chat/blocks": "tenant.resource.create",
  "DELETE /api/v1/chat/blocks/:userId": "tenant.resource.create",
  // Moderation: authenticated at the router, then the handler requires
  // tenant.content.moderate in the bound tenant OR platform.content.moderate.
  "GET /api/v1/chat/moderation/held": "authenticated",
  "GET /api/v1/chat/moderation/reports": "authenticated",
  "GET /api/v1/chat/moderation/audit": "authenticated",
  "POST /api/v1/chat/moderation/messages/:id/approve": "authenticated",
  "POST /api/v1/chat/moderation/messages/:id/reject": "authenticated",
  "POST /api/v1/chat/moderation/messages/:id/hold": "authenticated",
  "POST /api/v1/chat/moderation/reports/:id/resolve": "authenticated",
  "POST /api/v1/chat/moderation/sender-hold": "authenticated",
});

export const SUPPORT_ROUTE_PERMISSIONS = Object.freeze(Object.fromEntries([
  "POST /api/v1/support/tickets",
  "GET /api/v1/support/tickets",
  "GET /api/v1/support/tickets/:id",
  "POST /api/v1/support/tickets/:id/replies",
  "POST /api/v1/support/tickets/:id/notes",
  "POST /api/v1/support/tickets/:id/status",
  "POST /api/v1/support/tickets/:id/assign",
  "POST /api/v1/support/tickets/:id/priority",
  "POST /api/v1/support/tickets/:id/tags",
  "POST /api/v1/support/tickets/:id/escalate",
  "POST /api/v1/support/tickets/:id/csat",
  "POST /api/v1/support/tickets/:id/macros/:macroId/apply",
  "GET /api/v1/support/macros",
  "POST /api/v1/support/macros",
  "PATCH /api/v1/support/macros/:id",
  "DELETE /api/v1/support/macros/:id",
  "GET /api/v1/support/sla-policy",
  "PUT /api/v1/support/sla-policy",
  "GET /api/v1/support/stats",
  "GET /api/v1/support/csat/stats",
  "POST /api/v1/support/sweep",
].map((key) => [key, "authenticated"])));

export const NOTIFICATION_ROUTE_PERMISSIONS = Object.freeze({
  "GET /api/v1/notifications/inbox": "authenticated",
  "POST /api/v1/notifications/inbox/read-all": "authenticated",
  "POST /api/v1/notifications/inbox/:notificationId/read": "authenticated",
  "POST /api/v1/notifications/inbox/:notificationId/open": "authenticated",
  "GET /api/v1/notifications/preferences": "authenticated",
  "PUT /api/v1/notifications/preferences": "authenticated",
  "POST /api/v1/notifications": "tenant.content.moderate",
  "GET /api/v1/notifications/stats": "platform.system.configure",
  "POST /api/v1/notifications/process-queue": "platform.system.configure",
  "GET /api/v1/notifications/:id": "tenant.content.moderate",
  "POST /api/v1/notifications/:id/cancel": "tenant.content.moderate",
});

export const TENANT_ROLE_TO_SUPPORT_ROLE = Object.freeze({
  owner: "admin", admin: "admin", manager: "agent",
  member: "requester", viewer: "requester",
});
export const TENANT_ROLE_TO_CHAT_ROLE = Object.freeze({
  owner: "admin", admin: "admin", manager: "moderator",
  member: "member", viewer: "member",
});

function chatHttpError(err) {
  if (err instanceof HttpError) return err;
  if (!err || typeof err.code !== "string") return err;
  let status = Number.isInteger(err.statusCode) ? err.statusCode : null;
  if (!status) {
    if (err.code.endsWith("_NOT_FOUND")) status = 404;
    else if (["BLOCKED", "NO_SHARED_GROUP", "NOT_TENANT_MEMBER", "NOT_AUTHOR",
      "GROUP_ADMIN_REQUIRED", "GROUP_OWNER_REQUIRED", "MODERATOR_REQUIRED"].includes(err.code)) status = 403;
    else if (["ALREADY_MEMBER", "IDEMPOTENCY_CONFLICT", "REPORT_ALREADY_CLOSED",
      "CONVERSATION_ARCHIVED", "TRANSFER_OWNERSHIP_FIRST", "CANNOT_REMOVE_OWNER",
      "EDIT_WINDOW_CLOSED", "MESSAGE_NOT_EDITABLE", "MESSAGE_NOT_HELD",
      "MESSAGE_NOT_VISIBLE"].includes(err.code)) status = 409;
    else status = 400;
  }
  const details = err.retryAfterMs !== undefined ? { retryAfterMs: err.retryAfterMs } : undefined;
  return new HttpError(status, err.code, String(err.message ?? err.code), bn(status), details);
}

function notificationHttpError(err) {
  if (err instanceof HttpError) return err;
  if (!err || typeof err.code !== "string") return err;
  const status = err.code === "NOT_FOUND" || err.code === "TEMPLATE_NOT_FOUND" ? 404
    : err.code === "IDEMPOTENCY_CONFLICT" || err.code === "NOT_CANCELLABLE" ? 409
    : 400;
  return new HttpError(status, err.code, String(err.message ?? err.code), bn(status));
}

export function registerCommsModules(app, {
  tenant, rbac, now = null,
  communityDeps = {}, chatDeps = {}, supportDeps = {}, notificationsDeps = {},
} = {}) {
  const { service: communityService, ...communityConfig } = communityDeps;
  const community = communityService ?? new CommunityService({
    ...(now ? { now: () => now().getTime() } : {}), ...communityConfig,
  });
  const { service: chatService, ...chatConfig } = chatDeps;
  const chat = chatService ?? new ChatService({
    ...(now ? { clock: now } : {}), ...chatConfig,
  });
  // A host-injected chat service/directory owns its membership facts;
  // the default service gets a live per-request directory snapshot.
  // The Postgres write-through service (Wave 19) also gets the live
  // snapshot: it carries no directory of its own, and its
  // __writeThrough.wrap() re-wraps each snapshot instance on the
  // same mutation queue so writes still persist before success.
  const chatLiveDirectory =
    (!chatService || chatService.__writeThrough?.wrap) &&
    !chatConfig.directory;
  const { service: supportService, ...supportConfig } = supportDeps;
  const support = supportService ?? new SupportService({
    ...(now ? { now: () => now().getTime() } : {}), ...supportConfig,
  });
  const { service: notificationService, targetExists: notificationTargetExists,
    ...notificationConfig } = notificationsDeps;
  const notifications = notificationService ?? new NotificationService({
    ...(now ? { clock: now } : {}), ...notificationConfig,
  });

  const platformCan = (accountId, code) =>
    Boolean(accountId) && rbac.can(accountId, code, { tenantId: null });

  const requireTenantMember = async (ctx) => {
    if (!ctx.tenantId) {
      throw new HttpError(403, "TENANT_CONTEXT_REQUIRED",
        "switch to a tenant context first (POST /api/v1/tenants/context)",
        "আগে প্রতিষ্ঠানের প্রসঙ্গ বেছে নিতে হবে");
    }
    const role = await tenant.membershipRole(ctx.tenantId, ctx.accountId);
    if (!role) {
      throw new HttpError(403, "PERMISSION_DENIED",
        "current membership of the bound tenant is required",
        "এই প্রতিষ্ঠানের বর্তমান সদস্য না হলে এই অংশ ব্যবহার করা যাবে না",
        { reason: "not_tenant_member" });
    }
    return role;
  };

  // ---- community -------------------------------------------------------
  // Kill switch (Wave 22): platform toggle routes are added here, not
  // in the module table, because COMMUNITY_ROUTE_PERMISSIONS maps
  // every non-public module route to "authenticated" — a module-table
  // toggle would silently lose its platform gate.
  const communityKillSwitchRoutes = [
    {
      method: "GET", path: "/api/v1/community/kill-switch",
      permission: "platform.audit.read",
      handler: async () => ({
        status: 200, body: community.killSwitch.snapshot(),
      }),
    },
    {
      method: "POST", path: "/api/v1/community/kill-switch",
      permission: "platform.kill_switch.toggle",
      handler: async (ctx) => {
        if (typeof ctx.body?.enabled !== "boolean") {
          throw new HttpError(400, "VALIDATION",
            "enabled must be a boolean", bn(400));
        }
        try {
          // Write-through-wrapped services persist the flip before
          // this resolves; the await covers both shapes.
          const record = await community.killSwitch.set(
            ctx.body.flag, ctx.body.enabled, {
              by: ctx.accountId,
              reason: typeof ctx.body.reason === "string"
                ? ctx.body.reason : null,
            });
          return { status: 200, body: record };
        } catch (err) {
          if (err && typeof err.code === "string" &&
              Number.isInteger(err.httpStatus)) {
            throw new HttpError(err.httpStatus, err.code,
              String(err.message ?? err.code),
              err.messageBn ?? bn(err.httpStatus));
          }
          throw err;
        }
      },
    },
  ];
  app.registry.registerModule({
    name: "community",
    routes: [...communityKillSwitchRoutes,
      ...communityRoutes(community).map((route) => {
      const key = `${route.method} ${route.pattern}`;
      const permission = COMMUNITY_ROUTE_PERMISSIONS[key];
      if (!permission) throw new Error(`community route has no permission mapping: ${key}`);
      return {
        method: route.method,
        path: route.pattern,
        permission,
        handler: async (ctx) => {
          let actorId = ctx.accountId ?? null;
          if (!actorId && permission === "public") {
            // Optional auth: a verified session personalizes public
            // reads (private-group members); anything else is anonymous.
            const auth = await app.auth.authenticate(ctx.headers ?? {});
            actorId = auth.authenticated ? auth.accountId : null;
          }
          const allowlist = COMMUNITY_BODY_ALLOWLIST[key];
          const body = allowlist ? pick(ctx.body, allowlist) : { ...(ctx.body ?? {}) };
          for (const k of SPOOF_KEYS) delete body[k];
          try {
            const result = await route.handler({
              actorId,
              roles: platformCan(actorId, "platform.content.moderate")
                ? ["platform_moderator"] : [],
              params: ctx.params ?? {},
              query: ctx.query ?? {},
              body,
            });
            return { status: result.status, body: result.body };
          } catch (err) {
            if (err && typeof err.code === "string" && Number.isInteger(err.httpStatus)) {
              throw new HttpError(err.httpStatus, err.code,
                String(err.message ?? err.code), err.messageBn ?? bn(err.httpStatus));
            }
            throw err;
          }
        },
      };
      })],
  });

  // ---- chat ------------------------------------------------------------
  const chatSnapshot = async (ctx, referencedUserIds) => {
    const directory = new MembershipDirectory();
    const tenantId = ctx.tenantId;
    const ids = [...new Set([ctx.accountId, ...referencedUserIds]
      .filter((id) => typeof id === "string" && id))];
    const member = new Map();
    for (const id of ids) {
      member.set(id, (await tenant.membershipRole(tenantId, id)) !== null);
      if (member.get(id)) directory.addTenantMember(tenantId, id);
    }
    if (member.get(ctx.accountId)) {
      const mine = new Set(community.listMyGroups(ctx.accountId).map((x) => x.group.id));
      const byGroup = new Map();
      for (const id of ids) {
        if (id === ctx.accountId || !member.get(id)) continue;
        for (const { group } of community.listMyGroups(id)) {
          if (!mine.has(group.id)) continue;
          if (!byGroup.has(group.id)) byGroup.set(group.id, new Set([ctx.accountId]));
          byGroup.get(group.id).add(id);
        }
      }
      for (const [groupId, members] of byGroup) {
        directory.setGroupMembers(tenantId, groupId, [...members]);
      }
    }
    // Same store/kill-switch/rate-limiter/config, fresh directory:
    // concurrent requests never share a mutable membership snapshot.
    const raw = chat.__writeThrough?.raw ?? chat;
    const snapshot = new ChatService({
      store: raw.store, directory, killSwitch: raw.killSwitch,
      rateLimiter: raw.rateLimiter, clock: raw.clock, idGen: raw.idGen,
      maxBodyLength: raw.maxBodyLength, editWindowMs: raw.editWindowMs,
      maxGroupMembers: raw.maxGroupMembers,
      directRequiresSharedGroup: raw.directRequiresSharedGroup,
      heldTerms: raw.heldTerms,
      reportAutoHoldThreshold: raw.reportAutoHoldThreshold,
      allowedReactions: raw.allowedReactions,
    });
    return chat.__writeThrough?.wrap
      ? chat.__writeThrough.wrap(snapshot)
      : snapshot;
  };

  const chatRoute = (key, run) => {
    const [method, path] = key.split(" ");
    return {
      method, path, permission: CHAT_ROUTE_PERMISSIONS[key],
      handler: async (ctx) => {
        try {
          return await run(ctx);
        } catch (err) {
          throw chatHttpError(err);
        }
      },
    };
  };
  // Write-through mutations resolve after persistence; a route body
  // holding that promise must be awaited, never serialized as {}.
  const unwrapBody = async (out) => {
    const resolved = await out;
    if (resolved && typeof resolved === "object" &&
        resolved.body instanceof Promise) {
      resolved.body = await resolved.body;
    }
    return resolved;
  };
  // Normal (non-moderation) chat call: current membership + snapshot.
  const chatCall = async (ctx, referenced, fn) => {
    const tenantRole = await requireTenantMember(ctx);
    const actor = {
      tenantId: ctx.tenantId, userId: ctx.accountId,
      role: TENANT_ROLE_TO_CHAT_ROLE[tenantRole],
    };
    const svc = chatLiveDirectory ? await chatSnapshot(ctx, referenced(ctx)) : chat;
    return unwrapBody(fn(svc, actor));
  };
  const chatModerationCall = async (ctx, fn) => {
    let actor;
    let svc = chat;
    if (platformCan(ctx.accountId, "platform.content.moderate")) {
      actor = {
        tenantId: ctx.tenantId ?? ctx.query?.tenantId ?? ctx.body?.tenantId ?? "platform",
        userId: ctx.accountId, role: "ops",
      };
    } else {
      const tenantRole = await requireTenantMember(ctx);
      if (!rbac.can(ctx.accountId, "tenant.content.moderate", { tenantId: ctx.tenantId })) {
        throw new HttpError(403, "PERMISSION_DENIED",
          "chat moderation requires tenant.content.moderate or platform.content.moderate",
          "চ্যাট মডারেশনের অনুমতি আপনার নেই",
          { permission: "tenant.content.moderate", reason: "not_granted" });
      }
      actor = {
        tenantId: ctx.tenantId, userId: ctx.accountId,
        role: TENANT_ROLE_TO_CHAT_ROLE[tenantRole],
      };
      if (chatLiveDirectory) {
        svc = await chatSnapshot(ctx,
          [ctx.body?.userId].filter((id) => typeof id === "string"));
      }
    }
    return unwrapBody(fn(svc, actor));
  };
  const bodyUserIds = (ctx) => [
    ctx.params?.userId, ctx.body?.otherUserId, ctx.body?.userId,
    ...(Array.isArray(ctx.body?.memberIds) ? ctx.body.memberIds : []),
  ].filter((id) => typeof id === "string");
  const createdOrOk = async (pending) => {
    const result = await pending;
    return { status: result.created ? 201 : 200, body: result };
  };

  app.registry.registerModule({
    name: "chat",
    routes: [
      chatRoute("GET /api/v1/chat/conversations", (ctx) =>
        chatCall(ctx, () => [], (svc, actor) =>
          ({ status: 200, body: { conversations: svc.listConversations(actor) } }))),
      chatRoute("POST /api/v1/chat/conversations/direct", (ctx) =>
        chatCall(ctx, bodyUserIds, (svc, actor) =>
          createdOrOk(svc.openDirect(actor, ctx.body?.otherUserId)))),
      chatRoute("POST /api/v1/chat/conversations/group", (ctx) =>
        chatCall(ctx, bodyUserIds, (svc, actor) =>
          createdOrOk(svc.createGroup(actor,
            pick(ctx.body, ["name", "memberIds"]))))),
      chatRoute("GET /api/v1/chat/conversations/:id", (ctx) =>
        chatCall(ctx, () => [], (svc, actor) =>
          ({ status: 200, body: svc.getConversation(actor, ctx.params.id) }))),
      chatRoute("PATCH /api/v1/chat/conversations/:id", (ctx) =>
        chatCall(ctx, () => [], (svc, actor) =>
          ({ status: 200, body: svc.renameGroup(actor, ctx.params.id, ctx.body?.name) }))),
      chatRoute("POST /api/v1/chat/conversations/:id/archive", (ctx) =>
        chatCall(ctx, () => [], (svc, actor) =>
          ({ status: 200, body: svc.setArchived(actor, ctx.params.id, ctx.body?.archived === true) }))),
      chatRoute("POST /api/v1/chat/conversations/:id/mute", (ctx) =>
        chatCall(ctx, () => [], (svc, actor) =>
          ({ status: 200, body: svc.setMuted(actor, ctx.params.id, ctx.body?.muted === true) }))),
      chatRoute("POST /api/v1/chat/conversations/:id/leave", (ctx) =>
        chatCall(ctx, () => [], (svc, actor) =>
          ({ status: 200, body: svc.leaveGroup(actor, ctx.params.id) }))),
      chatRoute("POST /api/v1/chat/conversations/:id/transfer-ownership", (ctx) =>
        chatCall(ctx, bodyUserIds, (svc, actor) =>
          ({ status: 200, body: svc.transferOwnership(actor, ctx.params.id, ctx.body?.userId) }))),
      chatRoute("POST /api/v1/chat/conversations/:id/members", (ctx) =>
        chatCall(ctx, bodyUserIds, (svc, actor) =>
          ({ status: 200, body: svc.addMember(actor, ctx.params.id, ctx.body?.userId) }))),
      chatRoute("DELETE /api/v1/chat/conversations/:id/members/:userId", (ctx) =>
        chatCall(ctx, bodyUserIds, (svc, actor) =>
          ({ status: 200, body: svc.removeMember(actor, ctx.params.id, ctx.params.userId) }))),
      chatRoute("POST /api/v1/chat/conversations/:id/members/:userId/role", (ctx) =>
        chatCall(ctx, bodyUserIds, (svc, actor) =>
          ({ status: 200, body: svc.setMemberRole(actor, ctx.params.id, ctx.params.userId, ctx.body?.role) }))),
      chatRoute("GET /api/v1/chat/conversations/:id/messages", (ctx) =>
        chatCall(ctx, () => [], (svc, actor) => ({
          status: 200,
          body: svc.listMessages(actor, ctx.params.id, {
            beforeSeq: ctx.query?.beforeSeq === undefined ? null : Number(ctx.query.beforeSeq),
            limit: ctx.query?.limit === undefined ? 50 : Number(ctx.query.limit),
          }),
        }))),
      chatRoute("POST /api/v1/chat/conversations/:id/messages", (ctx) =>
        chatCall(ctx, () => [], (svc, actor) => createdOrOk(svc.sendMessage(
          actor, ctx.params.id,
          pick(ctx.body, ["body", "clientMessageId", "replyToId"]))))),
      chatRoute("POST /api/v1/chat/conversations/:id/read", (ctx) =>
        chatCall(ctx, () => [], (svc, actor) => ({
          status: 200,
          body: svc.markRead(actor, ctx.params.id,
            ctx.body?.upToSeq === undefined ? null : Number(ctx.body.upToSeq)),
        }))),
      chatRoute("PATCH /api/v1/chat/messages/:id", (ctx) =>
        chatCall(ctx, () => [], (svc, actor) =>
          ({ status: 200, body: svc.editMessage(actor, ctx.params.id, ctx.body?.body) }))),
      chatRoute("DELETE /api/v1/chat/messages/:id", (ctx) =>
        chatCall(ctx, () => [], (svc, actor) =>
          ({ status: 200, body: svc.deleteMessage(actor, ctx.params.id) }))),
      chatRoute("POST /api/v1/chat/messages/:id/reactions", (ctx) =>
        chatCall(ctx, () => [], (svc, actor) =>
          ({ status: 200, body: svc.toggleReaction(actor, ctx.params.id, ctx.body?.emoji) }))),
      chatRoute("POST /api/v1/chat/messages/:id/report", (ctx) =>
        chatCall(ctx, () => [], (svc, actor) => createdOrOk(svc.reportMessage(
          actor, ctx.params.id, pick(ctx.body, ["reason", "details"]))))),
      chatRoute("GET /api/v1/chat/blocks", (ctx) =>
        chatCall(ctx, () => [], (svc, actor) =>
          ({ status: 200, body: { blocks: svc.listBlocks(actor) } }))),
      chatRoute("POST /api/v1/chat/blocks", (ctx) =>
        chatCall(ctx, bodyUserIds, (svc, actor) =>
          ({ status: 200, body: svc.blockUser(actor, ctx.body?.userId) }))),
      chatRoute("DELETE /api/v1/chat/blocks/:userId", (ctx) =>
        chatCall(ctx, bodyUserIds, (svc, actor) =>
          ({ status: 200, body: svc.unblockUser(actor, ctx.params.userId) }))),
      chatRoute("GET /api/v1/chat/moderation/held", (ctx) =>
        chatModerationCall(ctx, (svc, actor) => ({
          status: 200,
          body: { messages: svc.listHeld(actor, ctx.query?.tenantId ?? actor.tenantId) },
        }))),
      chatRoute("GET /api/v1/chat/moderation/reports", (ctx) =>
        chatModerationCall(ctx, (svc, actor) => ({
          status: 200,
          body: {
            reports: svc.listReports(actor, {
              tenantId: ctx.query?.tenantId ?? actor.tenantId,
              status: ctx.query?.status ?? "open",
            }),
          },
        }))),
      chatRoute("GET /api/v1/chat/moderation/audit", (ctx) =>
        chatModerationCall(ctx, (svc, actor) => ({
          status: 200,
          body: { entries: svc.listAudit(actor, ctx.query?.tenantId ?? actor.tenantId) },
        }))),
      chatRoute("POST /api/v1/chat/moderation/messages/:id/approve", (ctx) =>
        chatModerationCall(ctx, (svc, actor) => ({
          status: 200,
          body: svc.approveMessage(actor, ctx.params.id, pick(ctx.body, ["reason"])),
        }))),
      chatRoute("POST /api/v1/chat/moderation/messages/:id/reject", (ctx) =>
        chatModerationCall(ctx, (svc, actor) => ({
          status: 200,
          body: svc.rejectMessage(actor, ctx.params.id, pick(ctx.body, ["reason"])),
        }))),
      chatRoute("POST /api/v1/chat/moderation/messages/:id/hold", (ctx) =>
        chatModerationCall(ctx, (svc, actor) => ({
          status: 200,
          body: svc.holdMessage(actor, ctx.params.id, pick(ctx.body, ["reason"])),
        }))),
      chatRoute("POST /api/v1/chat/moderation/reports/:id/resolve", (ctx) =>
        chatModerationCall(ctx, (svc, actor) => ({
          status: 200,
          body: svc.resolveReport(actor, ctx.params.id, pick(ctx.body, ["status", "note"])),
        }))),
      chatRoute("POST /api/v1/chat/moderation/sender-hold", (ctx) =>
        chatModerationCall(ctx, (svc, actor) => ({
          status: 200,
          body: svc.setSenderHold(actor,
            actor.role === "ops" ? (ctx.body?.tenantId ?? actor.tenantId) : actor.tenantId,
            ctx.body?.userId, ctx.body?.on === true, pick(ctx.body, ["reason"])),
        }))),
    ],
  });

  // ---- support ---------------------------------------------------------
  const supportHandle = createSupportRoutes(support);
  app.registry.registerModule({
    name: "support",
    routes: Object.entries(SUPPORT_ROUTE_PERMISSIONS).map(([key, permission]) => {
      const [method, path] = key.split(" ");
      return {
        method, path, permission,
        handler: async (ctx) => {
          const tenantRole = await requireTenantMember(ctx);
          const actorRole = platformCan(ctx.accountId, "platform.support.reply") &&
              TENANT_ROLE_TO_SUPPORT_ROLE[tenantRole] === "requester"
            ? "agent"
            : TENANT_ROLE_TO_SUPPORT_ROLE[tenantRole];
          const result = await supportHandle({
            method: ctx.method,
            path: ctx.path.replace(/^\/api\/v1\/support/, "/support"),
            tenantId: ctx.tenantId,
            actorId: ctx.accountId,
            actorRole,
            body: ctx.body ?? {},
            query: ctx.query ?? {},
          });
          if (result.status >= 400) {
            const code = typeof result.body?.error === "string" ? result.body.error : "INTERNAL";
            throw new HttpError(result.status, code,
              String(result.body?.message ?? code), bn(result.status),
              result.body?.details ?? undefined);
          }
          return result;
        },
      };
    }),
  });

  // ---- notifications ---------------------------------------------------
  const notificationRoute = (key, run) => {
    const [method, path] = key.split(" ");
    return {
      method, path, permission: NOTIFICATION_ROUTE_PERMISSIONS[key],
      handler: async (ctx) => {
        try {
          return await run(ctx);
        } catch (err) {
          throw notificationHttpError(err);
        }
      },
    };
  };
  const ownNotification = (ctx) => {
    let view;
    try {
      view = notifications.getNotification(ctx.params.id);
    } catch (err) {
      throw notificationHttpError(err);
    }
    if (view.notification.tenantId !== ctx.tenantId) {
      // Cross-tenant ids are indistinguishable from missing.
      throw new HttpError(404, "NOT_FOUND", "notification not found", bn(404));
    }
    return view;
  };

  // Wave 27: the inbox also carries tenant-invite notifications
  // addressed to the caller. Those are stored under the inviting
  // tenant, which the invitee has not joined yet, so requiring a
  // bound tenant context would hide them until after acceptance.
  // Bound-tenant items still need current membership; invite items
  // are the caller's own by construction (listOwnInbox). With no
  // tenant context the inbox is invite-only, never other tenants'
  // notifications.
  const boundTenantId = async (ctx) => {
    if (!ctx.tenantId) return null;
    const role = await tenant.membershipRole(ctx.tenantId, ctx.accountId);
    return role ? ctx.tenantId : null;
  };

  // Steps 71-75: cursor inbox page + read-all + open replace the old
  // clamped inbox handler (same service instance, same bound-tenant
  // membership rule; limit is validated 1-100, never silently clamped).
  const inboxWiring = createNotificationInboxWiring({
    notifications, tenant,
    targetExists: typeof notificationTargetExists === "function"
      ? notificationTargetExists : null,
  });
  app.registry.registerModule({
    name: "notifications",
    routes: [
      ...inboxWiring.routes,
      notificationRoute("POST /api/v1/notifications/inbox/:notificationId/read", async (ctx) => {
        const tenantId = await boundTenantId(ctx);
        const delivery = await notifications.markOwnRead(
          ctx.accountId, ctx.params.notificationId, { tenantId });
        return {
          status: 200,
          body: {
            delivery,
            unreadCount: notifications.unreadOwnCount(ctx.accountId,
              { tenantId }),
          },
        };
      }),
      notificationRoute("GET /api/v1/notifications/preferences", async (ctx) => {
        await requireTenantMember(ctx);
        return {
          status: 200,
          body: { preferences: notifications.getPreferences(ctx.tenantId, ctx.accountId) },
        };
      }),
      notificationRoute("PUT /api/v1/notifications/preferences", async (ctx) => {
        await requireTenantMember(ctx);
        return {
          status: 200,
          body: {
            preferences: await notifications.setPreferences(ctx.tenantId, ctx.accountId,
              pick(ctx.body, ["locale", "channels", "categories", "quietHours"])),
          },
        };
      }),
      notificationRoute("POST /api/v1/notifications", async (ctx) => {
        await requireTenantMember(ctx);
        const input = pick(ctx.body, ["userId", "templateId", "vars", "locale",
          "idempotencyKey", "dedupeKey", "priority", "scheduledFor",
          // Steps 71-75: internal action link for /open; the service
          // validates it (internal path only, no scheme/host escape).
          "action"]);
        // Wave 27: tenant_invite is system-only. It is the one
        // template readable across tenant contexts (own-invite
        // inbox exception), so letting a tenant manager enqueue it
        // with arbitrary vars would forge invite notifications.
        if (input.templateId === "tenant_invite") {
          throw new HttpError(400, "TEMPLATE_NOT_ENQUEUEABLE",
            "the tenant_invite template is sent by the system when an invite is created",
            "আমন্ত্রণের বিজ্ঞপ্তি সিস্টেম নিজে পাঠায়; হাতে পাঠানো যায় না");
        }
        if (typeof input.userId !== "string" ||
            (await tenant.membershipRole(ctx.tenantId, input.userId)) === null) {
          throw new HttpError(422, "TARGET_NOT_TENANT_MEMBER",
            "notifications can only be sent to a member of the bound tenant",
            "শুধু এই প্রতিষ্ঠানের সদস্যকেই বিজ্ঞপ্তি পাঠানো যাবে");
        }
        if (input.vars !== undefined &&
            (typeof input.vars !== "object" || input.vars === null || Array.isArray(input.vars) ||
             Object.values(input.vars).some((v) => !["string", "number", "boolean"].includes(typeof v)))) {
          throw new HttpError(400, "INVALID_REQUEST",
            "vars must be an object of string/number/boolean values", bn(400));
        }
        const enqueued = await notifications.enqueue({
          ...input,
          tenantId: ctx.tenantId,
          senderId: ctx.accountId, // SEC-17 principal, session-forced
          channels: ["in_app"], // external destinations are never body-supplied
          destinations: {},
        });
        // One real processing step: in-app delivery happens (or honestly
        // stays queued when scheduled/quiet-hours) before we answer.
        await notifications.processQueue({ limit: 100 });
        const view = notifications.getNotification(enqueued.notification.id);
        return {
          status: enqueued.duplicate || enqueued.deduped ? 200 : 201,
          body: { ...view, duplicate: enqueued.duplicate, deduped: enqueued.deduped },
        };
      }),
      notificationRoute("GET /api/v1/notifications/stats", async () => ({
        status: 200, body: { stats: notifications.stats() },
      })),
      notificationRoute("POST /api/v1/notifications/process-queue", async (ctx) => ({
        status: 200,
        body: {
          summary: await notifications.processQueue({
            limit: Math.min(1000, Math.max(1, Math.floor(Number(ctx.body?.limit)) || 100)),
          }),
        },
      })),
      notificationRoute("GET /api/v1/notifications/:id", async (ctx) => {
        await requireTenantMember(ctx);
        return { status: 200, body: ownNotification(ctx) };
      }),
      notificationRoute("POST /api/v1/notifications/:id/cancel", async (ctx) => {
        await requireTenantMember(ctx);
        ownNotification(ctx); // tenant check before any mutation
        return { status: 200, body: await notifications.cancel(ctx.params.id) };
      }),
    ],
  });

  return { community, chat, support, notifications };
}

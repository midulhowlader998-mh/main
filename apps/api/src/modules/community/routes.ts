// Framework-agnostic HTTP route table for the community module.
// The integrator mounts these on whatever server the API app uses:
// actorId + roles come from identity/RBAC, never from the request body.
// Platform moderation requires the "platform_moderator" role; group
// moderation is checked against group admin membership in the domain.

import { DomainError, fail } from "./errors.ts";
import type { CommunityService } from "./service.ts";

export interface RouteContext {
  actorId: string | null;
  roles: string[];
  params: Record<string, string>;
  query: Record<string, string>;
  body: Record<string, unknown>;
}

export interface RouteResult {
  status: number;
  body: unknown;
}

export interface Route {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  pattern: string;
  permission: string;
  handler: (ctx: RouteContext) => Promise<RouteResult>;
}

function actor(ctx: RouteContext): string {
  if (!ctx.actorId) fail("FORBIDDEN", "sign-in required", "লগইন আবশ্যক");
  return ctx.actorId as string;
}

const isPlatformModerator = (ctx: RouteContext): boolean =>
  ctx.roles.includes("platform_moderator") || ctx.roles.includes("platform_admin");

const ok = async (body: unknown): Promise<RouteResult> =>
  ({ status: 200, body: await body });
const created = async (body: unknown): Promise<RouteResult> =>
  ({ status: 201, body: await body });
const num = (v: string | undefined): number | undefined => (v === undefined ? undefined : Number(v));

export function communityRoutes(svc: CommunityService): Route[] {
  return [
    // Discovery / reading
    {
      method: "GET", pattern: "/api/v1/community/groups", permission: "public",
      handler: (ctx) => ok(svc.listPublicGroups({
        kind: ctx.query.kind, search: ctx.query.search,
        page: num(ctx.query.page), pageSize: num(ctx.query.pageSize),
      })),
    },
    {
      method: "GET", pattern: "/api/v1/community/groups/by-slug/:slug", permission: "public",
      handler: (ctx) => ok(svc.getGroupBySlug(ctx.actorId, ctx.params.slug)),
    },
    {
      method: "GET", pattern: "/api/v1/community/my/groups", permission: "community.group.own.read",
      handler: (ctx) => ok(svc.listMyGroups(actor(ctx))),
    },
    {
      method: "GET", pattern: "/api/v1/community/groups/:id/members", permission: "community.member.read",
      handler: (ctx) => ok(svc.listMembers(
        actor(ctx), ctx.params.id,
        (ctx.query.status as never) ?? "active", num(ctx.query.page), num(ctx.query.pageSize),
      )),
    },
    {
      method: "GET", pattern: "/api/v1/community/groups/:id/posts", permission: "public",
      handler: (ctx) => ok(svc.listPosts(ctx.actorId, ctx.params.id, num(ctx.query.page), num(ctx.query.pageSize))),
    },
    {
      method: "GET", pattern: "/api/v1/community/posts/:id/comments", permission: "public",
      handler: (ctx) => ok(svc.listComments(ctx.actorId, ctx.params.id, num(ctx.query.page), num(ctx.query.pageSize))),
    },
    {
      method: "GET", pattern: "/api/v1/community/groups/:id/questions", permission: "public",
      handler: (ctx) => ok(svc.listQuestions(ctx.actorId, ctx.params.id, {
        tag: ctx.query.tag, unansweredOnly: ctx.query.unanswered === "1",
        page: num(ctx.query.page), pageSize: num(ctx.query.pageSize),
      })),
    },
    {
      method: "GET", pattern: "/api/v1/community/questions/:id/answers", permission: "public",
      handler: (ctx) => ok(svc.listAnswers(ctx.actorId, ctx.params.id)),
    },
    {
      method: "GET", pattern: "/api/v1/community/users/:id/reputation", permission: "public",
      handler: (ctx) => ok(svc.reputationOf(ctx.params.id)),
    },

    // Groups / membership
    {
      method: "POST", pattern: "/api/v1/community/groups", permission: "community.group.create",
      handler: (ctx) => created(svc.createGroup(actor(ctx), ctx.body as never)),
    },
    {
      method: "PATCH", pattern: "/api/v1/community/groups/:id", permission: "community.group.admin.update",
      handler: (ctx) => ok(svc.updateGroup(actor(ctx), ctx.params.id, ctx.body as never)),
    },
    {
      method: "POST", pattern: "/api/v1/community/groups/:id/archive", permission: "community.group.owner.archive",
      handler: (ctx) => ok(svc.archiveGroup(actor(ctx), ctx.params.id)),
    },
    {
      method: "POST", pattern: "/api/v1/community/groups/:id/join", permission: "community.group.join",
      handler: (ctx) => created(svc.joinGroup(actor(ctx), ctx.params.id, ctx.body.inviteCode as string | undefined)),
    },
    {
      method: "POST", pattern: "/api/v1/community/groups/:id/leave", permission: "community.group.leave",
      handler: async (ctx) => { await svc.leaveGroup(actor(ctx), ctx.params.id); return ok({ left: true }); },
    },
    {
      method: "POST", pattern: "/api/v1/community/groups/:id/join-requests/:userId/decide",
      permission: "community.group.admin.members",
      handler: (ctx) => ok(svc.decideJoinRequest(
        actor(ctx), ctx.params.id, ctx.params.userId, ctx.body.decision as "approve" | "reject",
      )),
    },
    {
      method: "POST", pattern: "/api/v1/community/groups/:id/invites", permission: "community.group.admin.invite",
      handler: (ctx) => created(svc.createInvite(actor(ctx), ctx.params.id, ctx.body as never)),
    },
    {
      method: "POST", pattern: "/api/v1/community/invites/:id/revoke", permission: "community.group.admin.invite",
      handler: (ctx) => ok(svc.revokeInvite(actor(ctx), ctx.params.id)),
    },
    {
      method: "POST", pattern: "/api/v1/community/groups/:id/members/:userId/role",
      permission: "community.group.owner.roles",
      handler: (ctx) => ok(svc.setMemberRole(actor(ctx), ctx.params.id, ctx.params.userId, ctx.body.role as "admin" | "member")),
    },
    {
      method: "POST", pattern: "/api/v1/community/groups/:id/transfer-ownership",
      permission: "community.group.owner.transfer",
      handler: (ctx) => ok(svc.transferOwnership(actor(ctx), ctx.params.id, String(ctx.body.newOwnerId ?? ""))),
    },
    {
      method: "POST", pattern: "/api/v1/community/groups/:id/members/:userId/remove",
      permission: "community.group.admin.members",
      handler: async (ctx) => { await svc.removeMember(actor(ctx), ctx.params.id, ctx.params.userId); return ok({ removed: true }); },
    },
    {
      method: "POST", pattern: "/api/v1/community/groups/:id/members/:userId/ban",
      permission: "community.group.admin.members",
      handler: (ctx) => ok(svc.banMember(actor(ctx), ctx.params.id, ctx.params.userId, String(ctx.body.reason ?? ""))),
    },
    {
      method: "POST", pattern: "/api/v1/community/groups/:id/members/:userId/unban",
      permission: "community.group.admin.members",
      handler: async (ctx) => { await svc.unbanMember(actor(ctx), ctx.params.id, ctx.params.userId); return ok({ unbanned: true }); },
    },

    // Posts / comments / reactions
    {
      method: "POST", pattern: "/api/v1/community/groups/:id/posts", permission: "community.post.create",
      handler: (ctx) => created(svc.createPost(actor(ctx), ctx.params.id, String(ctx.body.body ?? ""))),
    },
    {
      method: "PATCH", pattern: "/api/v1/community/posts/:id", permission: "community.post.own.update",
      handler: (ctx) => ok(svc.editPost(actor(ctx), ctx.params.id, String(ctx.body.body ?? ""))),
    },
    {
      method: "DELETE", pattern: "/api/v1/community/posts/:id", permission: "community.post.own.delete",
      handler: (ctx) => ok(svc.removePost(actor(ctx), ctx.params.id, String(ctx.body.reason ?? ""))),
    },
    {
      method: "POST", pattern: "/api/v1/community/posts/:id/pin", permission: "community.group.admin.pin",
      handler: (ctx) => ok(svc.setPostPinned(actor(ctx), ctx.params.id, ctx.body.pinned === true)),
    },
    {
      method: "POST", pattern: "/api/v1/community/posts/:id/comments", permission: "community.comment.create",
      handler: (ctx) => created(svc.createComment(
        actor(ctx), ctx.params.id, String(ctx.body.body ?? ""),
        (ctx.body.parentCommentId as string | undefined) ?? null,
      )),
    },
    {
      method: "PATCH", pattern: "/api/v1/community/comments/:id", permission: "community.comment.own.update",
      handler: (ctx) => ok(svc.editComment(actor(ctx), ctx.params.id, String(ctx.body.body ?? ""))),
    },
    {
      method: "DELETE", pattern: "/api/v1/community/comments/:id", permission: "community.comment.own.delete",
      handler: (ctx) => ok(svc.removeComment(actor(ctx), ctx.params.id, String(ctx.body.reason ?? ""))),
    },
    {
      method: "POST", pattern: "/api/v1/community/reactions", permission: "community.reaction.create",
      handler: (ctx) => ok(svc.react(
        actor(ctx), ctx.body.targetType as "post" | "comment",
        String(ctx.body.targetId ?? ""), String(ctx.body.type ?? ""),
      )),
    },

    // Q&A
    {
      method: "POST", pattern: "/api/v1/community/groups/:id/questions", permission: "community.question.create",
      handler: (ctx) => created(svc.askQuestion(actor(ctx), ctx.params.id, ctx.body as never)),
    },
    {
      method: "POST", pattern: "/api/v1/community/questions/:id/answers", permission: "community.answer.create",
      handler: (ctx) => created(svc.answerQuestion(actor(ctx), ctx.params.id, String(ctx.body.body ?? ""))),
    },
    {
      method: "POST", pattern: "/api/v1/community/questions/:id/accept", permission: "community.question.asker.accept",
      handler: (ctx) => ok(svc.acceptAnswer(
        actor(ctx), ctx.params.id,
        ctx.body.answerId === null || ctx.body.answerId === undefined ? null : String(ctx.body.answerId),
      )),
    },
    {
      method: "POST", pattern: "/api/v1/community/votes", permission: "community.vote.create",
      handler: (ctx) => ok(svc.vote(
        actor(ctx), ctx.body.targetType as "question" | "answer",
        String(ctx.body.targetId ?? ""), Number(ctx.body.value),
      )),
    },

    // Moderation / safety
    {
      method: "POST", pattern: "/api/v1/community/reports", permission: "community.report.create",
      handler: (ctx) => created(svc.reportContent(actor(ctx), ctx.body as never)),
    },
    {
      method: "GET", pattern: "/api/v1/community/moderation/reports", permission: "community.moderation.queue",
      handler: (ctx) => ok(svc.listOpenReports(
        actor(ctx), isPlatformModerator(ctx), ctx.query.groupId, num(ctx.query.page), num(ctx.query.pageSize),
      )),
    },
    {
      method: "POST", pattern: "/api/v1/community/moderation/actions", permission: "community.moderation.act",
      handler: (ctx) => created(svc.moderate(actor(ctx), isPlatformModerator(ctx), ctx.body as never)),
    },
    {
      method: "POST", pattern: "/api/v1/community/moderation/actions/:id/appeal", permission: "community.appeal.create",
      handler: (ctx) => created(svc.appealAction(actor(ctx), ctx.params.id, String(ctx.body.grounds ?? ""))),
    },
    {
      method: "POST", pattern: "/api/v1/community/moderation/appeals/:id/decide", permission: "community.moderation.appeal.decide",
      handler: (ctx) => ok(svc.decideAppeal(
        actor(ctx), isPlatformModerator(ctx), ctx.params.id,
        ctx.body.decision as "uphold" | "overturn", String(ctx.body.note ?? ""),
      )),
    },
    {
      method: "GET", pattern: "/api/v1/community/moderation/audit", permission: "community.moderation.audit.read",
      handler: (ctx) => ok(svc.listAudit(
        actor(ctx), isPlatformModerator(ctx), ctx.query.groupId, num(ctx.query.page), num(ctx.query.pageSize),
      )),
    },
    {
      method: "POST", pattern: "/api/v1/community/blocks", permission: "community.block.create",
      handler: async (ctx) => { await svc.blockUser(actor(ctx), String(ctx.body.userId ?? "")); return created({ blocked: true }); },
    },
    {
      method: "DELETE", pattern: "/api/v1/community/blocks/:userId", permission: "community.block.delete",
      handler: async (ctx) => { await svc.unblockUser(actor(ctx), ctx.params.userId); return ok({ blocked: false }); },
    },
    {
      method: "GET", pattern: "/api/v1/community/my/blocks", permission: "community.block.own.read",
      handler: (ctx) => ok(svc.listBlocked(actor(ctx))),
    },
    {
      method: "GET", pattern: "/api/v1/community/my/warnings", permission: "community.warning.own.read",
      handler: (ctx) => ok({ warnings: svc.listWarnings(actor(ctx)), suspensionUntil: svc.suspensionUntil(actor(ctx)) }),
    },
  ];
}

export async function dispatchCommunity(
  svc: CommunityService,
  method: string,
  path: string,
  ctx: Omit<RouteContext, "params">,
): Promise<RouteResult> {
  try {
    for (const route of communityRoutes(svc)) {
      if (route.method !== method) continue;
      const params = matchPattern(route.pattern, path);
      if (params) return await route.handler({ ...ctx, params });
    }
    return { status: 404, body: { error: { code: "NOT_FOUND", message: "route not found", messageBn: "পথ পাওয়া যায়নি" } } };
  } catch (err) {
    if (err instanceof DomainError) {
      return { status: err.httpStatus, body: { error: { code: err.code, message: err.message, messageBn: err.messageBn } } };
    }
    throw err;
  }
}

export function matchPattern(pattern: string, path: string): Record<string, string> | null {
  const p = pattern.split("/").filter(Boolean);
  const a = path.split("/").filter(Boolean);
  if (p.length !== a.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < p.length; i++) {
    if (p[i].startsWith(":")) params[p[i].slice(1)] = decodeURIComponent(a[i]);
    else if (p[i] !== a[i]) return null;
  }
  return params;
}

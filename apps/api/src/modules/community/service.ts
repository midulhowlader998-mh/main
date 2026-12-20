// CommunityService — the module's public facade. Other modules and the
// HTTP layer talk to this (or to routes.ts), never to the store directly.

import {
  archiveGroup,
  banMember,
  createGroup,
  createInvite,
  decideJoinRequest,
  getGroupBySlug,
  getGroupForViewer,
  joinGroup,
  leaveGroup,
  listMembers,
  listMyGroups,
  listPublicGroups,
  membershipOf,
  removeMember,
  revokeInvite,
  setMemberRole,
  transferOwnership,
  unbanMember,
  updateGroup,
} from "./groups.ts";
import {
  appealAction,
  blockUser,
  decideAppeal,
  listAudit,
  listBlocked,
  listOpenReports,
  listWarnings,
  moderate,
  reportContent,
  suspensionUntil,
  unblockUser,
} from "./moderation.ts";
import {
  createComment,
  createPost,
  editComment,
  editPost,
  listComments,
  listPosts,
  react,
  removeComment,
  removePost,
  setPostPinned,
} from "./posts.ts";
import {
  acceptAnswer,
  answerQuestion,
  askQuestion,
  getQuestion,
  listAnswers,
  listQuestions,
  reputationOf,
  vote,
} from "./qa.ts";
import { RateLimiter } from "./ratelimit.ts";
import { KillSwitch, type KillSwitchFlag } from "./kill-switch.ts";
import { defaultDeps, type Deps } from "./store.ts";

/**
 * Kill-switch gate per mutation (Wave 22). Every facade mutation is
 * listed; reads (get/list/membershipOf/reputationOf/suspensionUntil)
 * are deliberately absent and stay available while disabled.
 * Content removal rides `moderation`, not `posting`, so turning
 * posting off never strands harmful content undeletable.
 */
const KILL_SWITCH_GATES: Record<string, KillSwitchFlag> = {
  createGroup: "groupCreation",
  updateGroup: "module", archiveGroup: "module", joinGroup: "module",
  leaveGroup: "module", decideJoinRequest: "module",
  createInvite: "module", revokeInvite: "module",
  setMemberRole: "module", transferOwnership: "module",
  removeMember: "module", banMember: "moderation", unbanMember: "moderation",
  createPost: "posting", editPost: "posting", setPostPinned: "posting",
  createComment: "posting", editComment: "posting", react: "posting",
  removePost: "moderation", removeComment: "moderation",
  askQuestion: "qa", answerQuestion: "qa", acceptAnswer: "qa", vote: "qa",
  reportContent: "moderation", moderate: "moderation",
  appealAction: "moderation", decideAppeal: "moderation",
  blockUser: "moderation", unblockUser: "moderation",
};

export class CommunityService {
  readonly deps: Deps;
  readonly killSwitch: KillSwitch;
  private limiter = new RateLimiter();

  constructor(overrides: Partial<Deps> & { killSwitch?: KillSwitch } = {}) {
    this.deps = defaultDeps(overrides);
    this.killSwitch = overrides.killSwitch ?? new KillSwitch({
      now: () => new Date(this.deps.now()).toISOString(),
    });
    // Gate every listed mutation at the facade: routes and other
    // modules only ever reach the domain through here.
    const self = this as unknown as Record<string, (...args: unknown[]) => unknown>;
    for (const [name, flag] of Object.entries(KILL_SWITCH_GATES)) {
      const original = self[name];
      if (typeof original !== "function") {
        throw new Error(`community kill-switch gate names unknown method: ${name}`);
      }
      self[name] = (...args: unknown[]) => {
        this.killSwitch.assertEnabled(flag);
        return original(...args);
      };
    }
  }

  // Groups / membership
  createGroup = (ownerId: string, input: Parameters<typeof createGroup>[2]) => createGroup(this.deps, ownerId, input);
  updateGroup = (actorId: string, groupId: string, input: Parameters<typeof updateGroup>[3]) =>
    updateGroup(this.deps, actorId, groupId, input);
  archiveGroup = (actorId: string, groupId: string) => archiveGroup(this.deps, actorId, groupId);
  getGroupForViewer = (viewerId: string | null, groupId: string) => getGroupForViewer(this.deps, viewerId, groupId);
  getGroupBySlug = (viewerId: string | null, slug: string) => getGroupBySlug(this.deps, viewerId, slug);
  listPublicGroups = (query?: Parameters<typeof listPublicGroups>[1]) => listPublicGroups(this.deps, query);
  listMyGroups = (userId: string) => listMyGroups(this.deps, userId);
  joinGroup = (userId: string, groupId: string, inviteCode?: string) => {
    if (inviteCode !== undefined && inviteCode !== "") {
      this.limiter.check(this.deps, userId, "inviteJoin");
    }
    return joinGroup(this.deps, userId, groupId, inviteCode);
  };
  leaveGroup = (userId: string, groupId: string) => leaveGroup(this.deps, userId, groupId);
  decideJoinRequest = (actorId: string, groupId: string, userId: string, decision: "approve" | "reject") =>
    decideJoinRequest(this.deps, actorId, groupId, userId, decision);
  createInvite = (actorId: string, groupId: string, input?: Parameters<typeof createInvite>[3]) =>
    createInvite(this.deps, actorId, groupId, input);
  revokeInvite = (actorId: string, inviteId: string) => revokeInvite(this.deps, actorId, inviteId);
  setMemberRole = (actorId: string, groupId: string, userId: string, role: "admin" | "member") =>
    setMemberRole(this.deps, actorId, groupId, userId, role);
  transferOwnership = (actorId: string, groupId: string, newOwnerId: string) =>
    transferOwnership(this.deps, actorId, groupId, newOwnerId);
  removeMember = (actorId: string, groupId: string, userId: string) => removeMember(this.deps, actorId, groupId, userId);
  banMember = (actorId: string, groupId: string, userId: string, reason: string) =>
    banMember(this.deps, actorId, groupId, userId, reason);
  unbanMember = (actorId: string, groupId: string, userId: string) => unbanMember(this.deps, actorId, groupId, userId);
  listMembers = (viewerId: string, groupId: string, status?: Parameters<typeof listMembers>[3], page?: number, pageSize?: number) =>
    listMembers(this.deps, viewerId, groupId, status, page, pageSize);
  membershipOf = (groupId: string, userId: string) => membershipOf(this.deps, groupId, userId);

  // Posts / comments / reactions
  createPost = (authorId: string, groupId: string, body: string) => createPost(this.deps, this.limiter, authorId, groupId, body);
  listPosts = (viewerId: string | null, groupId: string, page?: number, pageSize?: number) =>
    listPosts(this.deps, viewerId, groupId, page, pageSize);
  editPost = (authorId: string, postId: string, body: string) => editPost(this.deps, authorId, postId, body);
  removePost = (actorId: string, postId: string, reason?: string) => removePost(this.deps, actorId, postId, reason);
  setPostPinned = (actorId: string, postId: string, pinned: boolean) => setPostPinned(this.deps, actorId, postId, pinned);
  createComment = (authorId: string, postId: string, body: string, parentCommentId?: string | null) =>
    createComment(this.deps, this.limiter, authorId, postId, body, parentCommentId);
  listComments = (viewerId: string | null, postId: string, page?: number, pageSize?: number) =>
    listComments(this.deps, viewerId, postId, page, pageSize);
  editComment = (authorId: string, commentId: string, body: string) => editComment(this.deps, authorId, commentId, body);
  removeComment = (actorId: string, commentId: string, reason?: string) => removeComment(this.deps, actorId, commentId, reason);
  react = (userId: string, targetType: "post" | "comment", targetId: string, type: string) =>
    react(this.deps, userId, targetType, targetId, type);

  // Q&A
  askQuestion = (authorId: string, groupId: string, input: Parameters<typeof askQuestion>[4]) =>
    askQuestion(this.deps, this.limiter, authorId, groupId, input);
  getQuestion = (questionId: string) => getQuestion(this.deps, questionId);
  listQuestions = (viewerId: string | null, groupId: string, query?: Parameters<typeof listQuestions>[3]) =>
    listQuestions(this.deps, viewerId, groupId, query);
  answerQuestion = (authorId: string, questionId: string, body: string) =>
    answerQuestion(this.deps, this.limiter, authorId, questionId, body);
  listAnswers = (viewerId: string | null, questionId: string) => listAnswers(this.deps, viewerId, questionId);
  acceptAnswer = (askerId: string, questionId: string, answerId: string | null) =>
    acceptAnswer(this.deps, askerId, questionId, answerId);
  vote = (userId: string, targetType: "question" | "answer", targetId: string, value: number) =>
    vote(this.deps, userId, targetType, targetId, value);
  reputationOf = (userId: string) => reputationOf(this.deps, userId);

  // Moderation / safety
  reportContent = (reporterId: string, input: Parameters<typeof reportContent>[3]) =>
    reportContent(this.deps, this.limiter, reporterId, input);
  listOpenReports = (moderatorId: string, isPlatformModerator: boolean, groupId?: string, page?: number, pageSize?: number) =>
    listOpenReports(this.deps, moderatorId, isPlatformModerator, groupId, page, pageSize);
  moderate = (moderatorId: string, isPlatformModerator: boolean, input: Parameters<typeof moderate>[3]) =>
    moderate(this.deps, moderatorId, isPlatformModerator, input);
  appealAction = (appellantId: string, actionId: string, grounds: string) =>
    appealAction(this.deps, appellantId, actionId, grounds);
  decideAppeal = (moderatorId: string, isPlatformModerator: boolean, appealId: string, decision: "uphold" | "overturn", note: string) =>
    decideAppeal(this.deps, moderatorId, isPlatformModerator, appealId, decision, note);
  blockUser = (blockerId: string, blockedId: string) => blockUser(this.deps, blockerId, blockedId);
  unblockUser = (blockerId: string, blockedId: string) => unblockUser(this.deps, blockerId, blockedId);
  listBlocked = (blockerId: string) => listBlocked(this.deps, blockerId);
  listWarnings = (userId: string) => listWarnings(this.deps, userId);
  suspensionUntil = (userId: string) => suspensionUntil(this.deps, userId);
  listAudit = (actorId: string, isPlatformModerator: boolean, groupId?: string, page?: number, pageSize?: number) =>
    listAudit(this.deps, actorId, isPlatformModerator, groupId, page, pageSize);
}

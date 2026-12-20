// Posts, comments and reactions inside groups/channels.
// Channels: only owner/admins post. Soft-deleted content keeps a tombstone
// (body blanked) so threads and moderation history stay coherent.

import { fail, paginate, requireNonEmpty, type Page } from "./errors.ts";
import {
  assertGroupWritable,
  assertNotBlockedBy,
  assertNotSuspended,
  getGroupForViewer,
  getGroupRaw,
  membershipOf,
  requireActiveMember,
  requireGroupAdmin,
} from "./groups.ts";
import type { RateLimiter } from "./ratelimit.ts";
import { audit, type Deps } from "./store.ts";
import { REACTION_TYPES, type Comment, type Post, type Reaction, type ReactionType } from "./types.ts";

export function createPost(deps: Deps, limiter: RateLimiter, authorId: string, groupId: string, body: string): Post {
  const group = getGroupRaw(deps, groupId);
  assertGroupWritable(group);
  assertNotSuspended(deps, authorId);
  const member = requireActiveMember(deps, group, authorId);
  if (group.kind === "channel" && member.role === "member") {
    fail("FORBIDDEN", "only channel admins can post here", "এখানে শুধু চ্যানেল প্রশাসকরা পোস্ট করতে পারেন");
  }
  limiter.check(deps, authorId, "post");
  const now = deps.now();
  const post: Post = {
    id: deps.newId(), groupId, authorId,
    body: requireNonEmpty(body, "body", 10_000),
    pinned: false, editCount: 0, commentCount: 0, reactionCounts: {},
    createdAt: now, updatedAt: now,
    removedAt: null, removedBy: null, removalReason: "",
  };
  deps.store.posts.set(post.id, post);
  return post;
}

export function getPost(deps: Deps, postId: string): Post {
  const post = deps.store.posts.get(postId);
  if (!post) fail("NOT_FOUND", "post not found", "পোস্ট পাওয়া যায়নি");
  return post as Post;
}

export function listPosts(
  deps: Deps, viewerId: string | null, groupId: string, page?: number, pageSize?: number,
): Page<Post> {
  getGroupForViewer(deps, viewerId, groupId);
  const all = [...deps.store.posts.values()]
    .filter((p) => p.groupId === groupId)
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.createdAt - a.createdAt);
  return paginate(all, page, pageSize);
}

function assertEditable(deps: Deps, createdAt: number, removedAt: number | null): void {
  if (removedAt !== null) fail("INVALID_STATE", "removed content cannot be edited", "সরানো লেখা বদলানো যায় না");
  if (deps.now() - createdAt > deps.config.editWindowMs) {
    fail("INVALID_STATE", "the edit window for this content has closed", "এই লেখা বদলানোর সময় শেষ");
  }
}

export function editPost(deps: Deps, authorId: string, postId: string, body: string): Post {
  const post = getPost(deps, postId);
  if (post.authorId !== authorId) fail("FORBIDDEN", "only the author can edit this post", "শুধু লেখকই পোস্ট বদলাতে পারবেন");
  assertEditable(deps, post.createdAt, post.removedAt);
  post.body = requireNonEmpty(body, "body", 10_000);
  post.editCount += 1;
  post.updatedAt = deps.now();
  return post;
}

/** Author delete or group-admin removal. Idempotent. */
export function removePost(deps: Deps, actorId: string, postId: string, reason = "", trustedModerator = false): Post {
  const post = getPost(deps, postId);
  if (post.removedAt !== null) return post;
  if (actorId !== post.authorId && !trustedModerator) {
    requireGroupAdmin(deps, getGroupRaw(deps, post.groupId), actorId);
  }
  post.body = "";
  post.pinned = false;
  post.removedAt = deps.now();
  post.removedBy = actorId;
  post.removalReason = reason;
  post.updatedAt = deps.now();
  audit(deps, { groupId: post.groupId, actorId, action: "post.removed", targetType: "post", targetId: post.id, detail: reason });
  return post;
}

/** Restore a removed post (appeal overturn). Body cannot be recovered after blanking,
 *  so moderation removal stores it in the audit detail only via moderation.ts snapshot. */
export function restorePost(deps: Deps, postId: string, body: string): Post {
  const post = getPost(deps, postId);
  post.body = body;
  post.removedAt = null;
  post.removedBy = null;
  post.removalReason = "";
  post.updatedAt = deps.now();
  return post;
}

export function setPostPinned(deps: Deps, actorId: string, postId: string, pinned: boolean): Post {
  const post = getPost(deps, postId);
  requireGroupAdmin(deps, getGroupRaw(deps, post.groupId), actorId);
  if (post.removedAt !== null) fail("INVALID_STATE", "a removed post cannot be pinned", "সরানো পোস্ট পিন করা যায় না");
  if (pinned && !post.pinned) {
    const pinnedCount = [...deps.store.posts.values()].filter((p) => p.groupId === post.groupId && p.pinned).length;
    if (pinnedCount >= deps.config.maxPinnedPosts) {
      fail("PIN_LIMIT", `at most ${deps.config.maxPinnedPosts} posts can be pinned`, `সর্বোচ্চ ${deps.config.maxPinnedPosts}টি পোস্ট পিন করা যায়`);
    }
  }
  post.pinned = pinned;
  post.updatedAt = deps.now();
  return post;
}

export function createComment(
  deps: Deps, limiter: RateLimiter, authorId: string, postId: string, body: string,
  parentCommentId?: string | null,
): Comment {
  const post = getPost(deps, postId);
  const group = getGroupRaw(deps, post.groupId);
  assertGroupWritable(group);
  if (!group.commentsEnabled) fail("INVALID_STATE", "comments are turned off here", "এখানে মন্তব্য বন্ধ আছে");
  if (post.removedAt !== null) fail("INVALID_STATE", "cannot comment on a removed post", "সরানো পোস্টে মন্তব্য করা যায় না");
  assertNotSuspended(deps, authorId);
  requireActiveMember(deps, group, authorId);
  assertNotBlockedBy(deps, authorId, post.authorId);
  let parent: Comment | null = null;
  if (parentCommentId) {
    parent = deps.store.comments.get(parentCommentId) ?? null;
    if (!parent || parent.postId !== postId) fail("NOT_FOUND", "parent comment not found on this post", "মূল মন্তব্য এই পোস্টে পাওয়া যায়নি");
    if (parent.parentCommentId !== null) {
      fail("VALIDATION", "replies nest one level deep", "উত্তর এক স্তর পর্যন্তই হয়");
    }
    if (parent.removedAt !== null) fail("INVALID_STATE", "cannot reply to a removed comment", "সরানো মন্তব্যে উত্তর দেওয়া যায় না");
    assertNotBlockedBy(deps, authorId, parent.authorId);
  }
  limiter.check(deps, authorId, "comment");
  const now = deps.now();
  const comment: Comment = {
    id: deps.newId(), postId, groupId: post.groupId, authorId,
    parentCommentId: parent ? parent.id : null,
    body: requireNonEmpty(body, "body", 5000),
    editCount: 0, reactionCounts: {},
    createdAt: now, updatedAt: now,
    removedAt: null, removedBy: null, removalReason: "",
  };
  deps.store.comments.set(comment.id, comment);
  post.commentCount += 1;
  return comment;
}

export function getComment(deps: Deps, commentId: string): Comment {
  const comment = deps.store.comments.get(commentId);
  if (!comment) fail("NOT_FOUND", "comment not found", "মন্তব্য পাওয়া যায়নি");
  return comment as Comment;
}

export function listComments(
  deps: Deps, viewerId: string | null, postId: string, page?: number, pageSize?: number,
): Page<Comment> {
  const post = getPost(deps, postId);
  getGroupForViewer(deps, viewerId, post.groupId);
  const all = [...deps.store.comments.values()]
    .filter((c) => c.postId === postId)
    .sort((a, b) => a.createdAt - b.createdAt);
  return paginate(all, page, pageSize);
}

export function editComment(deps: Deps, authorId: string, commentId: string, body: string): Comment {
  const comment = getComment(deps, commentId);
  if (comment.authorId !== authorId) fail("FORBIDDEN", "only the author can edit this comment", "শুধু লেখকই মন্তব্য বদলাতে পারবেন");
  assertEditable(deps, comment.createdAt, comment.removedAt);
  comment.body = requireNonEmpty(body, "body", 5000);
  comment.editCount += 1;
  comment.updatedAt = deps.now();
  return comment;
}

export function removeComment(deps: Deps, actorId: string, commentId: string, reason = "", trustedModerator = false): Comment {
  const comment = getComment(deps, commentId);
  if (comment.removedAt !== null) return comment;
  if (actorId !== comment.authorId && !trustedModerator) {
    requireGroupAdmin(deps, getGroupRaw(deps, comment.groupId), actorId);
  }
  comment.body = "";
  comment.removedAt = deps.now();
  comment.removedBy = actorId;
  comment.removalReason = reason;
  comment.updatedAt = deps.now();
  const post = deps.store.posts.get(comment.postId);
  if (post && post.commentCount > 0) post.commentCount -= 1;
  audit(deps, { groupId: comment.groupId, actorId, action: "comment.removed", targetType: "comment", targetId: comment.id, detail: reason });
  return comment;
}

export function restoreComment(deps: Deps, commentId: string, body: string): Comment {
  const comment = getComment(deps, commentId);
  comment.body = body;
  comment.removedAt = null;
  comment.removedBy = null;
  comment.removalReason = "";
  comment.updatedAt = deps.now();
  const post = deps.store.posts.get(comment.postId);
  if (post) post.commentCount += 1;
  return comment;
}

function recountReactions(deps: Deps, targetType: "post" | "comment", targetId: string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const r of deps.store.reactions.values()) {
    if (r.targetType === targetType && r.targetId === targetId) {
      counts[r.type] = (counts[r.type] ?? 0) + 1;
    }
  }
  return counts;
}

/**
 * One reaction per user per target: same type again toggles off,
 * a different type replaces. Returns the user's current reaction or null.
 */
export function react(
  deps: Deps, userId: string, targetType: "post" | "comment", targetId: string, type: string,
): { reaction: Reaction | null; counts: Record<string, number> } {
  if (!(REACTION_TYPES as readonly string[]).includes(type)) {
    fail("VALIDATION", `reaction must be one of: ${REACTION_TYPES.join(", ")}`, "প্রতিক্রিয়ার ধরন ঠিক নয়");
  }
  const target = targetType === "post" ? getPost(deps, targetId) : getComment(deps, targetId);
  if (target.removedAt !== null) fail("INVALID_STATE", "cannot react to removed content", "সরানো লেখায় প্রতিক্রিয়া দেওয়া যায় না");
  const group = getGroupRaw(deps, target.groupId);
  assertNotSuspended(deps, userId);
  requireActiveMember(deps, group, userId);
  assertNotBlockedBy(deps, userId, target.authorId);
  const key = `${targetType}:${targetId}:${userId}`;
  const existing = deps.store.reactions.get(key);
  let reaction: Reaction | null;
  if (existing && existing.type === type) {
    deps.store.reactions.delete(key);
    reaction = null;
  } else {
    reaction = { targetType, targetId, userId, type: type as ReactionType, createdAt: deps.now() };
    deps.store.reactions.set(key, reaction);
  }
  const counts = recountReactions(deps, targetType, targetId);
  target.reactionCounts = counts;
  return { reaction, counts };
}

export function myMembership(deps: Deps, groupId: string, userId: string) {
  return membershipOf(deps, groupId, userId);
}

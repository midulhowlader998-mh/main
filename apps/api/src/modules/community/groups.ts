// Groups and channels: membership, roles, join policies, invites, bans.
// Private groups do not leak existence to non-members (NOT_FOUND).

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { fail, optionalText, paginate, requireNonEmpty, slugify, type Page } from "./errors.ts";
import { audit, type Deps } from "./store.ts";
import type { Group, GroupKind, GroupVisibility, Invite, JoinPolicy, Membership } from "./types.ts";

export function membershipOf(deps: Deps, groupId: string, userId: string): Membership | null {
  return deps.store.memberships.get(`${groupId}:${userId}`) ?? null;
}

function setMembership(deps: Deps, m: Membership): Membership {
  deps.store.memberships.set(`${m.groupId}:${m.userId}`, m);
  return m;
}

export function recountMembers(deps: Deps, group: Group): void {
  group.memberCount = [...deps.store.memberships.values()].filter(
    (m) => m.groupId === group.id && m.status === "active",
  ).length;
}

export function getGroupRaw(deps: Deps, groupId: string): Group {
  const group = deps.store.groups.get(groupId);
  if (!group) fail("NOT_FOUND", "group not found", "গ্রুপ পাওয়া যায়নি");
  return group as Group;
}

/** Read access: public groups for everyone, private only for active members. */
export function getGroupForViewer(deps: Deps, viewerId: string | null, groupId: string): Group {
  const group = deps.store.groups.get(groupId);
  if (!group) fail("NOT_FOUND", "group not found", "গ্রুপ পাওয়া যায়নি");
  const g = group as Group;
  if (g.visibility === "private") {
    const m = viewerId ? membershipOf(deps, g.id, viewerId) : null;
    if (!m || m.status !== "active") fail("NOT_FOUND", "group not found", "গ্রুপ পাওয়া যায়নি");
  }
  return g;
}

export function getGroupBySlug(deps: Deps, viewerId: string | null, slug: string): Group {
  const group = [...deps.store.groups.values()].find((g) => g.slug === slug);
  if (!group) fail("NOT_FOUND", "group not found", "গ্রুপ পাওয়া যায়নি");
  return getGroupForViewer(deps, viewerId, (group as Group).id);
}

/** Throws unless the user is an active member. Returns the membership. */
export function requireActiveMember(deps: Deps, group: Group, userId: string): Membership {
  const m = membershipOf(deps, group.id, userId);
  if (m?.status === "banned") fail("BANNED", "you are banned from this group", "আপনি এই গ্রুপ থেকে নিষিদ্ধ");
  if (!m || m.status !== "active") fail("NOT_MEMBER", "join this group first", "আগে এই গ্রুপে যোগ দিন");
  return m as Membership;
}

export function requireGroupAdmin(deps: Deps, group: Group, userId: string): Membership {
  const m = requireActiveMember(deps, group, userId);
  if (m.role !== "owner" && m.role !== "admin") {
    fail("FORBIDDEN", "group admin permission required", "গ্রুপ প্রশাসকের অনুমতি আবশ্যক");
  }
  return m;
}

export function assertNotSuspended(deps: Deps, userId: string): void {
  const until = deps.store.suspensions.get(userId);
  if (until !== undefined && until > deps.now()) {
    fail("SUSPENDED", "your community access is suspended; see the notice and appeal path", "আপনার কমিউনিটি প্রবেশ স্থগিত; নোটিশ ও আপিলের পথ দেখুন");
  }
}

export function assertNotBlockedBy(deps: Deps, actorId: string, otherId: string): void {
  if (deps.store.blocks.has(`${otherId}:${actorId}`)) {
    fail("BLOCKED", "this interaction is not available", "এই যোগাযোগ এখন সম্ভব নয়");
  }
}

export interface CreateGroupInput {
  name: string;
  description?: string;
  kind?: GroupKind;
  visibility?: GroupVisibility;
  joinPolicy?: JoinPolicy;
  commentsEnabled?: boolean;
}

export function createGroup(deps: Deps, ownerId: string, input: CreateGroupInput): Group {
  requireNonEmpty(ownerId, "ownerId", 128);
  assertNotSuspended(deps, ownerId);
  const name = requireNonEmpty(input?.name, "name", 100);
  const kind = input.kind ?? "group";
  if (kind !== "group" && kind !== "channel") fail("VALIDATION", "kind must be group or channel", "ধরন group বা channel হতে হবে");
  const visibility = input.visibility ?? "public";
  if (visibility !== "public" && visibility !== "private") fail("VALIDATION", "visibility must be public or private", "দৃশ্যমানতা public বা private হতে হবে");
  const joinPolicy = input.joinPolicy ?? (visibility === "private" ? "approval" : "open");
  if (!["open", "approval", "invite_only"].includes(joinPolicy)) {
    fail("VALIDATION", "joinPolicy must be open, approval or invite_only", "যোগদানের নীতি open, approval বা invite_only হতে হবে");
  }
  const id = deps.newId();
  const base = slugify(name) || `group-${id.slice(0, 8)}`;
  const taken = new Set([...deps.store.groups.values()].map((g) => g.slug));
  let slug = base;
  for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;
  const now = deps.now();
  const group: Group = {
    id, slug, name,
    description: optionalText(input.description, "description", 2000),
    kind, visibility, joinPolicy,
    commentsEnabled: input.commentsEnabled ?? true,
    ownerId, memberCount: 1,
    createdAt: now, updatedAt: now, archivedAt: null,
  };
  deps.store.groups.set(id, group);
  setMembership(deps, {
    groupId: id, userId: ownerId, role: "owner", status: "active",
    joinedAt: now, decidedBy: null, banReason: "",
  });
  audit(deps, { groupId: id, actorId: ownerId, action: "group.created", targetType: "group", targetId: id });
  return group;
}

export function updateGroup(
  deps: Deps, actorId: string, groupId: string,
  input: { name?: string; description?: string; joinPolicy?: JoinPolicy; commentsEnabled?: boolean },
): Group {
  const group = getGroupRaw(deps, groupId);
  requireGroupAdmin(deps, group, actorId);
  if (input.name !== undefined) group.name = requireNonEmpty(input.name, "name", 100);
  if (input.description !== undefined) group.description = optionalText(input.description, "description", 2000);
  if (input.joinPolicy !== undefined) {
    if (!["open", "approval", "invite_only"].includes(input.joinPolicy)) {
      fail("VALIDATION", "joinPolicy must be open, approval or invite_only", "যোগদানের নীতি open, approval বা invite_only হতে হবে");
    }
    group.joinPolicy = input.joinPolicy;
  }
  if (input.commentsEnabled !== undefined) group.commentsEnabled = input.commentsEnabled === true;
  group.updatedAt = deps.now();
  return group;
}

export function archiveGroup(deps: Deps, actorId: string, groupId: string): Group {
  const group = getGroupRaw(deps, groupId);
  if (group.ownerId !== actorId) fail("FORBIDDEN", "only the owner can archive this group", "শুধু মালিকই গ্রুপ আর্কাইভ করতে পারবেন");
  group.archivedAt = deps.now();
  audit(deps, { groupId, actorId, action: "group.archived", targetType: "group", targetId: groupId });
  return group;
}

export function assertGroupWritable(group: Group): void {
  if (group.archivedAt !== null) fail("INVALID_STATE", "this group is archived (read-only)", "এই গ্রুপ আর্কাইভ করা (শুধু পড়া যায়)");
}

/** Join according to policy. Returns the membership (active or pending). */
export function joinGroup(deps: Deps, userId: string, groupId: string, inviteCode?: string): Membership {
  requireNonEmpty(userId, "userId", 128);
  assertNotSuspended(deps, userId);
  const group = getGroupRaw(deps, groupId);
  assertGroupWritable(group);
  const existing = membershipOf(deps, groupId, userId);
  if (existing?.status === "banned") fail("BANNED", "you are banned from this group", "আপনি এই গ্রুপ থেকে নিষিদ্ধ");
  if (existing?.status === "active") fail("ALREADY_MEMBER", "you are already a member", "আপনি ইতিমধ্যে সদস্য");
  if (existing?.status === "pending") return existing;

  let status: Membership["status"];
  if (inviteCode !== undefined && inviteCode !== "") {
    consumeInvite(deps, group, inviteCode);
    status = "active";
  } else if (group.joinPolicy === "open") {
    status = "active";
  } else if (group.joinPolicy === "approval") {
    status = "pending";
  } else {
    fail("INVITE_INVALID", "this group is invite-only", "এই গ্রুপে শুধু আমন্ত্রণে যোগ দেওয়া যায়");
  }
  const membership = setMembership(deps, {
    groupId, userId, role: "member", status: status as Membership["status"],
    joinedAt: deps.now(), decidedBy: null, banReason: "",
  });
  recountMembers(deps, group);
  audit(deps, { groupId, actorId: userId, action: `member.${status === "active" ? "joined" : "requested"}`, targetType: "user", targetId: userId });
  return membership;
}

/** SEC-25 defaults/caps: invites are never unlimited or eternal. */
export const INVITE_DEFAULT_MAX_USES = 25;
export const INVITE_MAX_USES_CAP = 1000;
export const INVITE_DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const INVITE_MAX_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export const hashInviteCode = (code: string): string =>
  createHash("sha256").update(code.trim(), "utf8").digest("hex");

function consumeInvite(deps: Deps, group: Group, code: string): Invite {
  // SEC-25/31: lookup by hash, compared in constant time. The
  // plaintext code is never stored, so a store/DB leak yields no
  // usable invites.
  const wanted = Buffer.from(hashInviteCode(code), "hex");
  const invite = [...deps.store.invites.values()].find((i) => {
    if (i.groupId !== group.id || typeof i.codeHash !== "string") return false;
    const stored = Buffer.from(i.codeHash, "hex");
    return stored.length === wanted.length && timingSafeEqual(stored, wanted);
  });
  if (
    !invite || invite.revokedAt !== null || deps.now() >= invite.expiresAt ||
    (invite.maxUses !== null && invite.usedCount >= invite.maxUses)
  ) {
    fail("INVITE_INVALID", "this invite is invalid, expired or fully used", "এই আমন্ত্রণ অবৈধ, মেয়াদোত্তীর্ণ বা শেষ");
  }
  (invite as Invite).usedCount += 1;
  return invite as Invite;
}

export function createInvite(
  deps: Deps, actorId: string, groupId: string,
  input: { maxUses?: number; ttlMs?: number } = {},
): Invite & { code: string } {
  const group = getGroupRaw(deps, groupId);
  requireGroupAdmin(deps, group, actorId);
  const ttlMs = input.ttlMs === undefined ? INVITE_DEFAULT_TTL_MS : input.ttlMs;
  if (!Number.isFinite(ttlMs) || ttlMs <= 0 || ttlMs > INVITE_MAX_TTL_MS) {
    fail("VALIDATION", `invite lifetime must be positive and at most ${INVITE_MAX_TTL_MS}ms`, "আমন্ত্রণের মেয়াদ সীমার মধ্যে হতে হবে");
  }
  const maxUses = input.maxUses === undefined ? INVITE_DEFAULT_MAX_USES : input.maxUses;
  if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > INVITE_MAX_USES_CAP) {
    fail("VALIDATION", `maxUses must be a positive integer up to ${INVITE_MAX_USES_CAP} (unlimited invites are not issued)`, "maxUses সীমার মধ্যে ধনাত্মক পূর্ণসংখ্যা হতে হবে");
  }
  // 256-bit code, shown once in the return value; only its hash is
  // stored (SEC-25).
  const code = randomBytes(32).toString("base64url");
  const invite: Invite = {
    id: deps.newId(),
    groupId,
    codeHash: hashInviteCode(code),
    createdBy: actorId,
    maxUses,
    usedCount: 0,
    expiresAt: deps.now() + ttlMs,
    revokedAt: null,
    createdAt: deps.now(),
  };
  deps.store.invites.set(invite.id, invite);
  audit(deps, { groupId, actorId, action: "invite.created", targetType: "invite", targetId: invite.id });
  return { ...invite, code };
}

export function revokeInvite(deps: Deps, actorId: string, inviteId: string): Invite {
  const invite = deps.store.invites.get(inviteId);
  if (!invite) fail("NOT_FOUND", "invite not found", "আমন্ত্রণ পাওয়া যায়নি");
  requireGroupAdmin(deps, getGroupRaw(deps, (invite as Invite).groupId), actorId);
  (invite as Invite).revokedAt = deps.now();
  return invite as Invite;
}

export function decideJoinRequest(
  deps: Deps, actorId: string, groupId: string, userId: string, decision: "approve" | "reject",
): Membership | null {
  const group = getGroupRaw(deps, groupId);
  requireGroupAdmin(deps, group, actorId);
  const m = membershipOf(deps, groupId, userId);
  if (!m || m.status !== "pending") fail("NOT_FOUND", "no pending join request for this user", "এই ব্যবহারকারীর কোনো অপেক্ষমাণ অনুরোধ নেই");
  if (decision === "reject") {
    deps.store.memberships.delete(`${groupId}:${userId}`);
    audit(deps, { groupId, actorId, action: "member.rejected", targetType: "user", targetId: userId });
    return null;
  }
  m.status = "active";
  m.joinedAt = deps.now();
  m.decidedBy = actorId;
  recountMembers(deps, group);
  audit(deps, { groupId, actorId, action: "member.approved", targetType: "user", targetId: userId });
  return m;
}

export function leaveGroup(deps: Deps, userId: string, groupId: string): void {
  const group = getGroupRaw(deps, groupId);
  const m = membershipOf(deps, groupId, userId);
  if (!m || m.status === "banned") fail("NOT_MEMBER", "you are not a member of this group", "আপনি এই গ্রুপের সদস্য নন");
  if (m.role === "owner") {
    fail("INVALID_STATE", "the owner must transfer ownership before leaving", "মালিককে ছাড়ার আগে মালিকানা হস্তান্তর করতে হবে");
  }
  deps.store.memberships.delete(`${groupId}:${userId}`);
  recountMembers(deps, group);
  audit(deps, { groupId, actorId: userId, action: "member.left", targetType: "user", targetId: userId });
}

export function setMemberRole(
  deps: Deps, actorId: string, groupId: string, userId: string, role: "admin" | "member",
): Membership {
  const group = getGroupRaw(deps, groupId);
  if (group.ownerId !== actorId) fail("FORBIDDEN", "only the owner changes admin roles", "শুধু মালিকই প্রশাসকের ভূমিকা বদলাতে পারবেন");
  const m = membershipOf(deps, groupId, userId);
  if (!m || m.status !== "active") fail("NOT_MEMBER", "target is not an active member", "লক্ষ্য সক্রিয় সদস্য নন");
  if (m.role === "owner") fail("INVALID_STATE", "the owner's role cannot be changed here", "মালিকের ভূমিকা এখানে বদলানো যায় না");
  m.role = role;
  audit(deps, { groupId, actorId, action: `member.role.${role}`, targetType: "user", targetId: userId });
  return m;
}

export function transferOwnership(deps: Deps, actorId: string, groupId: string, newOwnerId: string): Group {
  const group = getGroupRaw(deps, groupId);
  if (group.ownerId !== actorId) fail("FORBIDDEN", "only the owner can transfer ownership", "শুধু মালিকই মালিকানা হস্তান্তর করতে পারবেন");
  if (newOwnerId === actorId) fail("SELF_ACTION", "you already own this group", "আপনি ইতিমধ্যে এই গ্রুপের মালিক");
  const target = membershipOf(deps, groupId, newOwnerId);
  if (!target || target.status !== "active") fail("NOT_MEMBER", "new owner must be an active member", "নতুন মালিককে সক্রিয় সদস্য হতে হবে");
  const old = membershipOf(deps, groupId, actorId) as Membership;
  old.role = "admin";
  target.role = "owner";
  group.ownerId = newOwnerId;
  group.updatedAt = deps.now();
  audit(deps, { groupId, actorId, action: "group.ownership_transferred", targetType: "user", targetId: newOwnerId });
  return group;
}

export function removeMember(deps: Deps, actorId: string, groupId: string, userId: string): void {
  const group = getGroupRaw(deps, groupId);
  const actor = requireGroupAdmin(deps, group, actorId);
  if (userId === actorId) fail("SELF_ACTION", "use leave instead of removing yourself", "নিজেকে সরাতে ছাড়ার অপশন ব্যবহার করুন");
  const target = membershipOf(deps, groupId, userId);
  if (!target || target.status === "banned") fail("NOT_MEMBER", "target is not a member", "লক্ষ্য সদস্য নন");
  if (target.role === "owner") fail("FORBIDDEN", "the owner cannot be removed", "মালিককে সরানো যায় না");
  if (target.role === "admin" && actor.role !== "owner") {
    fail("FORBIDDEN", "only the owner can remove an admin", "শুধু মালিকই প্রশাসক সরাতে পারবেন");
  }
  deps.store.memberships.delete(`${groupId}:${userId}`);
  recountMembers(deps, group);
  audit(deps, { groupId, actorId, action: "member.removed", targetType: "user", targetId: userId });
}

export function banMember(deps: Deps, actorId: string, groupId: string, userId: string, reason: string, trustedModerator = false): Membership {
  const group = getGroupRaw(deps, groupId);
  const actor = trustedModerator ? { role: "owner" as const } : requireGroupAdmin(deps, group, actorId);
  if (userId === actorId) fail("SELF_ACTION", "you cannot ban yourself", "নিজেকে নিষিদ্ধ করা যায় না");
  const target = membershipOf(deps, groupId, userId);
  if (target?.role === "owner") fail("FORBIDDEN", "the owner cannot be banned", "মালিককে নিষিদ্ধ করা যায় না");
  if (target?.role === "admin" && actor.role !== "owner") {
    fail("FORBIDDEN", "only the owner can ban an admin", "শুধু মালিকই প্রশাসককে নিষিদ্ধ করতে পারবেন");
  }
  const banned = setMembership(deps, {
    groupId, userId,
    role: target?.role === "admin" ? "member" : (target?.role ?? "member"),
    status: "banned",
    joinedAt: target?.joinedAt ?? deps.now(),
    decidedBy: actorId,
    banReason: requireNonEmpty(reason, "reason", 500),
  });
  recountMembers(deps, group);
  audit(deps, { groupId, actorId, action: "member.banned", targetType: "user", targetId: userId, detail: banned.banReason });
  return banned;
}

export function unbanMember(deps: Deps, actorId: string, groupId: string, userId: string, trustedModerator = false): void {
  const group = getGroupRaw(deps, groupId);
  if (!trustedModerator) requireGroupAdmin(deps, group, actorId);
  const target = membershipOf(deps, groupId, userId);
  if (!target || target.status !== "banned") fail("INVALID_STATE", "this user is not banned", "এই ব্যবহারকারী নিষিদ্ধ নন");
  deps.store.memberships.delete(`${groupId}:${userId}`);
  audit(deps, { groupId, actorId, action: "member.unbanned", targetType: "user", targetId: userId });
}

export function listMembers(
  deps: Deps, viewerId: string, groupId: string,
  status: Membership["status"] = "active", page?: number, pageSize?: number,
): Page<Membership> {
  const group = getGroupForViewer(deps, viewerId, groupId);
  if (status !== "active") requireGroupAdmin(deps, group, viewerId);
  const all = [...deps.store.memberships.values()]
    .filter((m) => m.groupId === groupId && m.status === status)
    .sort((a, b) => a.joinedAt - b.joinedAt);
  return paginate(all, page, pageSize);
}

export function listPublicGroups(
  deps: Deps, query: { kind?: string; search?: string; page?: number; pageSize?: number } = {},
): Page<Group> {
  let all = [...deps.store.groups.values()].filter((g) => g.visibility === "public" && g.archivedAt === null);
  if (query.kind) all = all.filter((g) => g.kind === query.kind);
  if (query.search) {
    const needle = query.search.toLowerCase();
    all = all.filter((g) => g.name.toLowerCase().includes(needle) || g.description.toLowerCase().includes(needle));
  }
  all.sort((a, b) => b.memberCount - a.memberCount || b.createdAt - a.createdAt);
  return paginate(all, query.page, query.pageSize);
}

export function listMyGroups(deps: Deps, userId: string): { group: Group; membership: Membership }[] {
  return [...deps.store.memberships.values()]
    .filter((m) => m.userId === userId && m.status === "active")
    .map((m) => ({ group: deps.store.groups.get(m.groupId) as Group, membership: m }))
    .filter((x) => x.group !== undefined)
    .sort((a, b) => b.membership.joinedAt - a.membership.joinedAt);
}

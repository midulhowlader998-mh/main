import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { DomainError } from "../errors.ts";
import { CommunityService } from "../service.ts";

const DAY = 24 * 60 * 60 * 1000;

function harness(config = {}) {
  let now = 1_700_000_000_000;
  let seq = 0;
  const svc = new CommunityService({
    now: () => now,
    newId: () => `id-${++seq}`,
    config: config as never,
  });
  return { svc, advance: (ms: number) => { now += ms; }, now: () => now };
}

function expectCode(fn: () => unknown, code: string) {
  assert.throws(fn, (err: unknown) => err instanceof DomainError && err.code === code);
}

function openGroup(svc: CommunityService, over: Record<string, unknown> = {}) {
  return svc.createGroup("owner-1", { name: "Freelancers Bangladesh", description: "Freelance community", ...over } as never);
}

describe("groups and membership", () => {
  it("open group: join, member count, duplicate join rejected, leave", () => {
    const { svc } = harness();
    const g = openGroup(svc);
    assert.equal(g.memberCount, 1);
    assert.equal(g.slug, "freelancers-bangladesh");
    const m = svc.joinGroup("user-2", g.id);
    assert.equal(m.status, "active");
    assert.equal(svc.getGroupForViewer(null, g.id).memberCount, 2);
    expectCode(() => svc.joinGroup("user-2", g.id), "ALREADY_MEMBER");
    svc.leaveGroup("user-2", g.id);
    assert.equal(svc.getGroupForViewer(null, g.id).memberCount, 1);
    expectCode(() => svc.leaveGroup("owner-1", g.id), "INVALID_STATE");
  });

  it("approval group: pending until admin decides; private group hidden from outsiders", () => {
    const { svc } = harness();
    const g = svc.createGroup("owner-1", { name: "Secret Study Circle", visibility: "private" });
    assert.equal(g.joinPolicy, "approval");
    expectCode(() => svc.getGroupForViewer("outsider", g.id), "NOT_FOUND");
    expectCode(() => svc.listPosts("outsider", g.id), "NOT_FOUND");
    assert.equal(svc.listPublicGroups().total, 0);
    const pending = svc.joinGroup("user-2", g.id);
    assert.equal(pending.status, "pending");
    expectCode(() => svc.createPost("user-2", g.id, "hello"), "NOT_MEMBER");
    expectCode(() => svc.decideJoinRequest("user-3", g.id, "user-2", "approve"), "NOT_MEMBER");
    svc.decideJoinRequest("owner-1", g.id, "user-2", "approve");
    assert.equal(svc.createPost("user-2", g.id, "আসসালামু আলাইকুম সবাইকে").body.length > 0, true);
    const pending2 = svc.joinGroup("user-4", g.id);
    assert.equal(pending2.status, "pending");
    assert.equal(svc.decideJoinRequest("owner-1", g.id, "user-4", "reject"), null);
    assert.equal(svc.membershipOf(g.id, "user-4"), null);
  });

  it("invite-only group: invite uses, expiry and revocation enforced", () => {
    const { svc, advance } = harness();
    const g = svc.createGroup("owner-1", { name: "Invite Club", joinPolicy: "invite_only" });
    expectCode(() => svc.joinGroup("user-2", g.id), "INVITE_INVALID");
    const invite = svc.createInvite("owner-1", g.id, { maxUses: 1, ttlMs: DAY });
    svc.joinGroup("user-2", g.id, invite.code);
    expectCode(() => svc.joinGroup("user-3", g.id, invite.code), "INVITE_INVALID");
    const invite2 = svc.createInvite("owner-1", g.id, { ttlMs: 1000 });
    advance(2000);
    expectCode(() => svc.joinGroup("user-3", g.id, invite2.code), "INVITE_INVALID");
    const invite3 = svc.createInvite("owner-1", g.id, {});
    svc.revokeInvite("owner-1", invite3.id);
    expectCode(() => svc.joinGroup("user-3", g.id, invite3.code), "INVITE_INVALID");
  });

  it("roles: only owner promotes; admin cannot remove admin; ownership transfer then leave", () => {
    const { svc } = harness();
    const g = openGroup(svc);
    svc.joinGroup("user-2", g.id);
    svc.joinGroup("user-3", g.id);
    expectCode(() => svc.setMemberRole("user-2", g.id, "user-3", "admin"), "FORBIDDEN");
    svc.setMemberRole("owner-1", g.id, "user-2", "admin");
    svc.setMemberRole("owner-1", g.id, "user-3", "admin");
    expectCode(() => svc.removeMember("user-2", g.id, "user-3"), "FORBIDDEN");
    expectCode(() => svc.removeMember("user-2", g.id, "owner-1"), "FORBIDDEN");
    svc.transferOwnership("owner-1", g.id, "user-2");
    assert.equal(svc.getGroupForViewer(null, g.id).ownerId, "user-2");
    svc.leaveGroup("owner-1", g.id); // now a plain admin, may leave
    assert.equal(svc.getGroupForViewer(null, g.id).memberCount, 2);
  });

  it("ban blocks rejoin and posting; unban allows rejoin", () => {
    const { svc } = harness();
    const g = openGroup(svc);
    svc.joinGroup("user-2", g.id);
    svc.banMember("owner-1", g.id, "user-2", "Repeated spam");
    expectCode(() => svc.joinGroup("user-2", g.id), "BANNED");
    expectCode(() => svc.createPost("user-2", g.id, "spam again"), "BANNED");
    assert.equal(svc.getGroupForViewer(null, g.id).memberCount, 1);
    svc.unbanMember("owner-1", g.id, "user-2");
    assert.equal(svc.joinGroup("user-2", g.id).status, "active");
  });
});

describe("posts, comments, reactions", () => {
  it("channel: members read/comment/react but only admins post", () => {
    const { svc } = harness();
    const ch = svc.createGroup("owner-1", { name: "Daily Tips", kind: "channel" });
    svc.joinGroup("user-2", ch.id);
    expectCode(() => svc.createPost("user-2", ch.id, "member post"), "FORBIDDEN");
    const post = svc.createPost("owner-1", ch.id, "আজকের টিপস: প্রতিদিন অনুশীলন করুন");
    const comment = svc.createComment("user-2", post.id, "ধন্যবাদ!");
    assert.equal(comment.parentCommentId, null);
    const reply = svc.createComment("owner-1", post.id, "স্বাগতম", comment.id);
    assert.equal(reply.parentCommentId, comment.id);
    expectCode(() => svc.createComment("user-2", post.id, "too deep", reply.id), "VALIDATION");
  });

  it("edit window, soft delete tombstone, comment count stays honest", () => {
    const { svc, advance } = harness();
    const g = openGroup(svc);
    svc.joinGroup("user-2", g.id);
    const post = svc.createPost("user-2", g.id, "first version");
    svc.editPost("user-2", post.id, "edited version");
    assert.equal(post.editCount, 1);
    advance(16 * 60 * 1000);
    expectCode(() => svc.editPost("user-2", post.id, "too late"), "INVALID_STATE");
    const comment = svc.createComment("owner-1", post.id, "nice");
    assert.equal(post.commentCount, 1);
    svc.removeComment("owner-1", comment.id);
    assert.equal(post.commentCount, 0);
    assert.equal(svc.listComments(null, post.id).items[0].body, "");
    svc.removePost("owner-1", post.id, "rule break"); // admin removal
    assert.equal(post.body, "");
    expectCode(() => svc.createComment("user-2", post.id, "why?"), "INVALID_STATE");
  });

  it("pin limit enforced; pinned posts sort first", () => {
    const { svc } = harness({ maxPinnedPosts: 2 });
    const g = openGroup(svc);
    const p1 = svc.createPost("owner-1", g.id, "one");
    const p2 = svc.createPost("owner-1", g.id, "two");
    const p3 = svc.createPost("owner-1", g.id, "three");
    svc.setPostPinned("owner-1", p1.id, true);
    svc.setPostPinned("owner-1", p2.id, true);
    expectCode(() => svc.setPostPinned("owner-1", p3.id, true), "PIN_LIMIT");
    const listed = svc.listPosts(null, g.id).items;
    assert.equal(listed[2].id, p3.id);
  });

  it("reactions: one per user, toggle off, replace, counts follow", () => {
    const { svc } = harness();
    const g = openGroup(svc);
    svc.joinGroup("user-2", g.id);
    svc.joinGroup("user-3", g.id);
    const post = svc.createPost("owner-1", g.id, "react to me");
    let r = svc.react("user-2", "post", post.id, "like");
    assert.deepEqual(r.counts, { like: 1 });
    r = svc.react("user-2", "post", post.id, "love"); // replace
    assert.deepEqual(r.counts, { love: 1 });
    svc.react("user-3", "post", post.id, "love");
    r = svc.react("user-2", "post", post.id, "love"); // toggle off
    assert.equal(r.reaction, null);
    assert.deepEqual(r.counts, { love: 1 });
    expectCode(() => svc.react("user-2", "post", post.id, "angry"), "VALIDATION");
    expectCode(() => svc.react("outsider", "post", post.id, "like"), "NOT_MEMBER");
  });

  it("rate limit stops post flooding", () => {
    const { svc, advance } = harness({ rateLimits: { post: { limit: 3, windowMs: 60_000 } } });
    const g = openGroup(svc);
    svc.createPost("owner-1", g.id, "1");
    svc.createPost("owner-1", g.id, "2");
    svc.createPost("owner-1", g.id, "3");
    expectCode(() => svc.createPost("owner-1", g.id, "4"), "RATE_LIMITED");
    advance(61_000);
    assert.ok(svc.createPost("owner-1", g.id, "after wait"));
  });

  it("blocks stop comments/reactions/answers on the blocker's content", () => {
    const { svc } = harness();
    const g = openGroup(svc);
    svc.joinGroup("user-2", g.id);
    const post = svc.createPost("owner-1", g.id, "my post");
    svc.blockUser("owner-1", "user-2");
    expectCode(() => svc.createComment("user-2", post.id, "hi"), "BLOCKED");
    expectCode(() => svc.react("user-2", "post", post.id, "like"), "BLOCKED");
    expectCode(() => svc.blockUser("owner-1", "owner-1"), "SELF_ACTION");
    svc.unblockUser("owner-1", "user-2");
    assert.ok(svc.createComment("user-2", post.id, "hi again"));
  });
});

describe("Q&A and reputation", () => {
  it("ask, answer, vote, accept; reputation computed from evidence", () => {
    const { svc } = harness();
    const g = openGroup(svc);
    svc.joinGroup("asker", g.id);
    svc.joinGroup("expert", g.id);
    svc.joinGroup("voter", g.id);
    const q = svc.askQuestion("asker", g.id, { title: "How to start freelancing?", tags: ["Freelance", "career"] });
    assert.deepEqual(q.tags, ["freelance", "career"]);
    const a = svc.answerQuestion("expert", q.id, "Build one skill, make samples, then apply daily.");
    expectCode(() => svc.vote("expert", "answer", a.id, 1), "SELF_ACTION");
    assert.equal(svc.vote("voter", "answer", a.id, 1).score, 1);
    assert.equal(svc.vote("voter", "answer", a.id, -1).score, -1); // flip
    assert.equal(svc.vote("voter", "answer", a.id, -1).score, 0); // toggle off
    svc.vote("voter", "answer", a.id, 1);
    expectCode(() => svc.acceptAnswer("expert", q.id, a.id), "FORBIDDEN");
    const ownAnswer = svc.answerQuestion("asker", q.id, "my own note");
    expectCode(() => svc.acceptAnswer("asker", q.id, ownAnswer.id), "SELF_ACTION");
    svc.acceptAnswer("asker", q.id, a.id);
    assert.equal(svc.listAnswers(null, q.id)[0].id, a.id);
    const rep = svc.reputationOf("expert");
    assert.equal(rep.acceptedAnswers, 1);
    assert.equal(rep.points, 15 + 10);
    assert.equal(svc.listQuestions(null, g.id, { unansweredOnly: true }).total, 0);
    assert.equal(svc.listQuestions(null, g.id, { tag: "freelance" }).total, 1);
  });
});

describe("moderation, appeals, audit", () => {
  function setup() {
    const h = harness();
    const g = openGroup(h.svc);
    h.svc.joinGroup("spammer", g.id);
    h.svc.joinGroup("reporter", g.id);
    const post = h.svc.createPost("spammer", g.id, "BUY FOLLOWERS CHEAP!!! link spam");
    return { ...h, g, post };
  }

  it("report is idempotent per reporter; group admin removes; audit records it", () => {
    const { svc, g, post } = setup();
    const r1 = svc.reportContent("reporter", { targetType: "post", targetId: post.id, reason: "spam" });
    const r2 = svc.reportContent("reporter", { targetType: "post", targetId: post.id, reason: "spam" });
    assert.equal(r1.id, r2.id);
    expectCode(
      () => svc.reportContent("spammer", { targetType: "post", targetId: post.id, reason: "spam" }),
      "SELF_ACTION",
    );
    assert.equal(svc.listOpenReports("owner-1", false, g.id).total, 1);
    expectCode(() => svc.listOpenReports("reporter", false, g.id), "FORBIDDEN");
    const action = svc.moderate("owner-1", false, {
      reportId: r1.id, targetType: "post", targetId: post.id,
      kind: "remove_content", note: "Spam link, rule 3",
    });
    assert.equal(post.body, "");
    assert.equal(svc.listOpenReports("owner-1", false, g.id).total, 0);
    const audit = svc.listAudit("owner-1", false, g.id).items;
    assert.ok(audit.some((e) => e.action === "moderation.remove_content"));
    assert.equal(action.sanctionedUserId, "spammer");
  });

  it("appeal decided by a different moderator; overturn restores the post", () => {
    const { svc, g, post } = setup();
    svc.joinGroup("admin-2", g.id);
    svc.setMemberRole("owner-1", g.id, "admin-2", "admin");
    const action = svc.moderate("owner-1", false, {
      targetType: "post", targetId: post.id, kind: "remove_content", note: "Looks like spam",
    });
    expectCode(() => svc.appealAction("reporter", action.id, "not mine"), "FORBIDDEN");
    const appeal = svc.appealAction("spammer", action.id, "It was my own course announcement, allowed by rule 5");
    expectCode(() => svc.appealAction("spammer", action.id, "again"), "CONFLICT");
    expectCode(() => svc.decideAppeal("owner-1", false, appeal.id, "overturn", "ok"), "FORBIDDEN");
    const decided = svc.decideAppeal("admin-2", false, appeal.id, "overturn", "Announcement is allowed");
    assert.equal(decided.status, "overturned");
    assert.equal(post.body, "BUY FOLLOWERS CHEAP!!! link spam");
    assert.equal(post.removedAt, null);
  });

  it("platform suspension blocks posting everywhere until it ends; overturn lifts it", () => {
    const { svc, g, post, advance } = setup();
    expectCode(
      () => svc.moderate("owner-1", false, {
        targetType: "user", targetId: "spammer", kind: "suspend_user", note: "spam", suspendMs: DAY,
      }),
      "FORBIDDEN",
    );
    const action = svc.moderate("mod-1", true, {
      targetType: "post", targetId: post.id, kind: "suspend_user", note: "Repeated spam", suspendMs: DAY,
    });
    expectCode(() => svc.createPost("spammer", g.id, "more"), "SUSPENDED");
    assert.ok(svc.suspensionUntil("spammer") !== null);
    const appeal = svc.appealAction("spammer", action.id, "First offence, please review");
    svc.decideAppeal("mod-2", true, appeal.id, "overturn", "Warning is enough");
    assert.equal(svc.suspensionUntil("spammer"), null);
    assert.ok(svc.createPost("spammer", g.id, "sorry, will follow rules"));
    advance(DAY);
  });

  it("warn and ban_from_group actions; dismiss closes report without sanction", () => {
    const { svc, g, post } = setup();
    const report = svc.reportContent("reporter", { targetType: "post", targetId: post.id, reason: "scam_fraud" });
    const dismissed = svc.moderate("owner-1", false, {
      reportId: report.id, targetType: "post", targetId: post.id, kind: "dismiss", note: "Not a scam, just an ad",
    });
    assert.equal(dismissed.sanctionedUserId, null);
    expectCode(() => svc.appealAction("spammer", dismissed.id, "why"), "INVALID_STATE");
    svc.moderate("owner-1", false, {
      targetType: "user", targetId: "spammer", kind: "warn_user", note: "No follower-selling ads", groupId: g.id,
    });
    assert.equal(svc.listWarnings("spammer").length, 1);
    const ban = svc.moderate("mod-1", true, {
      targetType: "user", targetId: "spammer", kind: "ban_from_group", note: "Continued spam", groupId: g.id,
    });
    assert.equal(svc.membershipOf(g.id, "spammer")?.status, "banned");
    const appeal = svc.appealAction("spammer", ban.id, "I will stop");
    svc.decideAppeal("mod-2", true, appeal.id, "overturn", "Second chance");
    assert.equal(svc.membershipOf(g.id, "spammer"), null); // unbanned, must rejoin
    assert.equal(svc.joinGroup("spammer", g.id).status, "active");
  });

  it("archived group is read-only", () => {
    const { svc, g } = setup();
    svc.archiveGroup("owner-1", g.id);
    expectCode(() => svc.createPost("owner-1", g.id, "anyone?"), "INVALID_STATE");
    expectCode(() => svc.joinGroup("new-user", g.id), "INVALID_STATE");
    assert.equal(svc.listPublicGroups().total, 0);
  });
});

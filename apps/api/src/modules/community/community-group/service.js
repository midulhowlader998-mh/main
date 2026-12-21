// Community groups (steps 481-485): member-chosen groups only.
// A short-post social feed was cancelled by the owner; there is no feed,
// no follow graph and no pushing strangers' posts here. Discussion,
// announcements and shared resources live inside a group a member chose.
//
// Safety posture: public community is verified-adult only (identity
// supplies `adultVerified` in ctx, never the request body). Supervised
// institution spaces for younger learners are a separate surface and are
// deliberately not modelled as public groups. No direct messages, no
// contact details in posts, child-safety reports hide content at once
// pending moderator review. Member counts are always computed from
// active memberships; nothing accepts a supplied count.
import { createHash, randomUUID } from "node:crypto";
import { fail, optionalText, rejectFakeFields, requireText } from "./errors.js";

export const JOIN_POLICIES = ["open", "approval", "invite_only"];
export const VISIBILITIES = ["public", "private"];
export const ROLES = ["owner", "moderator", "member", "readonly"];
export const POST_KINDS = ["discussion", "announcement", "resource"];
export const REPORT_REASONS = ["spam", "harassment", "hate", "sexual_content", "violence", "scam_fraud", "misinformation", "child_safety", "other"];
const CONTACT_RE = /(\+?\d[\d\s-]{7,}\d)|([^\s@]+@[^\s@]+\.[^\s@]+)/;
const hash = (s) => createHash("sha256").update(String(s)).digest("hex");
const slugify = (s) => s.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "group";

export function createCommunityGroupService(options = {}) {
  const now = options.now ?? (() => Date.now());
  const idgen = options.idgen ?? (() => randomUUID());
  const maxPinned = options.maxPinned ?? 3;
  const postLimit = options.postLimit ?? { max: 20, windowMs: 60_000 };
  const groups = new Map();       // id -> group (tenantId inside)
  const members = new Map();      // `${groupId}:${userId}` -> membership
  const posts = new Map();        // id -> post
  const invites = new Map();      // id -> invite (code stored hashed only)
  const reports = new Map();      // id -> report
  const audit = [];               // append-only
  const outbox = [];              // member notifications (no spam: deduped)
  const idempotency = new Map();  // `${tenant}:${actor}:${key}` -> result id
  const postTimes = new Map();    // actor -> [timestamps]

  const key = (g, u) => `${g}:${u}`;
  const memberOf = (g, u) => members.get(key(g, u)) ?? null;
  const activeMembers = (g) => [...members.values()].filter((m) => m.groupId === g && m.status === "active");
  const memberCount = (g) => activeMembers(g).length; // computed, never stored from input
  const log = (ctx, groupId, action, targetId = "", reason = "") =>
    audit.push({ id: idgen(), tenantId: ctx.tenantId, groupId, actorId: ctx.actorId, action, targetId, reason, at: now() });
  function notify(groupId, kind, exceptUserId = "") {
    for (const m of activeMembers(groupId)) {
      if (m.userId === exceptUserId) continue;
      if (outbox.some((n) => n.groupId === groupId && n.userId === m.userId && n.kind === kind && !n.read)) continue;
      outbox.push({ id: idgen(), groupId, userId: m.userId, kind, read: false, at: now() });
    }
  }
  function requireCtx(ctx) {
    if (!ctx?.tenantId || !ctx?.actorId) fail("VALIDATION", "session context");
    if (ctx.adultVerified !== true) fail("ADULT_ONLY");
  }
  // Tenant isolation + private-group existence hiding in one gate:
  // another tenant, or a private group the actor is not in, is NOT_FOUND.
  function visibleGroup(ctx, groupId) {
    const g = groups.get(groupId);
    if (!g || g.tenantId !== ctx.tenantId || g.deletedAt) fail("NOT_FOUND");
    if (g.visibility === "private") {
      const m = memberOf(g.id, ctx.actorId);
      if (!m || m.status !== "active") fail("NOT_FOUND");
    }
    return g;
  }
  function requireMember(ctx, groupId, roles = null) {
    const g = visibleGroup(ctx, groupId);
    const m = memberOf(g.id, ctx.actorId);
    if (!m || m.status !== "active") fail(g.visibility === "private" ? "NOT_FOUND" : "FORBIDDEN");
    if (roles && !roles.includes(m.role)) fail("FORBIDDEN");
    return { group: g, membership: m };
  }
  const publicGroup = (g, ctx) => ({
    id: g.id, slug: g.slug, name: g.name, description: g.description,
    visibility: g.visibility, joinPolicy: g.joinPolicy, rules: g.rules,
    rulesVersion: g.rulesVersion, linkedCourseId: g.linkedCourseId,
    membershipEndsWithCourse: g.membershipEndsWithCourse,
    memberCount: memberCount(g.id), archived: g.archivedAt !== null,
    myRole: memberOf(g.id, ctx.actorId)?.status === "active" ? memberOf(g.id, ctx.actorId).role : null,
    myStatus: memberOf(g.id, ctx.actorId)?.status ?? null,
  });
  // Privacy projection: display name + role only. Contact details are
  // never stored here, so they can never leak to other members.
  const publicMember = (m) => ({ userId: m.userId, displayName: m.displayName, role: m.role, status: m.status });
  const publicPost = (p) => ({
    id: p.id, groupId: p.groupId, authorId: p.authorId, kind: p.kind,
    body: p.removedAt ? "" : p.body, pinned: p.pinned, parentPostId: p.parentPostId,
    replyCount: [...posts.values()].filter((r) => r.parentPostId === p.id && !r.removedAt).length,
    edited: p.editCount > 0, removed: p.removedAt !== null, heldForReview: p.heldForReview,
    createdAt: p.createdAt,
  });

  function createGroup(ctx, input = {}) {
    requireCtx(ctx); rejectFakeFields(input);
    const name = requireText(input.name, "name", 120);
    const joinPolicy = input.joinPolicy ?? "approval";
    const visibility = input.visibility ?? "private";
    if (!JOIN_POLICIES.includes(joinPolicy)) fail("VALIDATION", "joinPolicy");
    if (!VISIBILITIES.includes(visibility)) fail("VALIDATION", "visibility");
    if (input.idempotencyKey) {
      const seen = idempotency.get(`${ctx.tenantId}:${ctx.actorId}:group:${input.idempotencyKey}`);
      if (seen && groups.has(seen)) return publicGroup(groups.get(seen), ctx);
    }
    const id = idgen();
    // Same name is allowed; identity stays distinct via id + slug suffix.
    const base = slugify(name);
    const slugTaken = [...groups.values()].some((g) => g.tenantId === ctx.tenantId && g.slug === base && !g.deletedAt);
    const g = {
      id, tenantId: ctx.tenantId, slug: slugTaken ? `${base}-${id.slice(0, 6)}` : base,
      name, description: optionalText(input.description, "description", 1000),
      rules: optionalText(input.rules, "rules", 4000), rulesVersion: 1,
      visibility, joinPolicy, ownerId: ctx.actorId,
      linkedCourseId: optionalText(input.linkedCourseId, "linkedCourseId", 120) || null,
      membershipEndsWithCourse: input.membershipEndsWithCourse === true,
      createdAt: now(), archivedAt: null, deletedAt: null,
    };
    groups.set(id, g);
    members.set(key(id, ctx.actorId), { groupId: id, userId: ctx.actorId, displayName: optionalText(input.displayName, "displayName", 80) || "Member", role: "owner", status: "active", joinedAt: now(), banReason: "" });
    if (input.idempotencyKey) idempotency.set(`${ctx.tenantId}:${ctx.actorId}:group:${input.idempotencyKey}`, id);
    log(ctx, id, "group_created");
    return publicGroup(g, ctx);
  }

  function listGroups(ctx) {
    requireCtx(ctx);
    const mine = [], discover = [];
    for (const g of groups.values()) {
      if (g.tenantId !== ctx.tenantId || g.deletedAt) continue;
      const m = memberOf(g.id, ctx.actorId);
      if (m?.status === "active") mine.push(publicGroup(g, ctx));
      else if (g.visibility === "public" && m?.status !== "banned") discover.push(publicGroup(g, ctx));
      // private groups never appear in discovery; banned users see nothing
    }
    return { mine, discover };
  }

  function getGroup(ctx, groupId) { requireCtx(ctx); return publicGroup(visibleGroup(ctx, groupId), ctx); }

  function join(ctx, groupId, input = {}) {
    requireCtx(ctx); rejectFakeFields(input);
    const g = groups.get(groupId);
    if (!g || g.tenantId !== ctx.tenantId || g.deletedAt) fail("NOT_FOUND");
    const existing = memberOf(g.id, ctx.actorId);
    if (existing?.status === "banned") fail("BANNED");
    if (existing?.status === "active") return { status: "active", role: existing.role, alreadyMember: true };
    if (existing?.status === "pending") return { status: "pending", alreadyMember: false };
    if (g.archivedAt) fail("ARCHIVED");
    let status = "active";
    if (g.joinPolicy === "approval") status = "pending";
    if (g.joinPolicy === "invite_only") {
      if (!input.inviteCode) fail("INVITE_REQUIRED");
      const inv = [...invites.values()].find((i) => i.groupId === g.id && i.codeHash === hash(input.inviteCode));
      if (!inv || inv.revokedAt || inv.expiresAt <= now() || (inv.maxUses !== null && inv.usedCount >= inv.maxUses)) fail("INVITE_INVALID");
      inv.usedCount += 1;
    }
    if (g.visibility === "private" && g.joinPolicy === "open") status = "pending"; // private never silently open
    members.set(key(g.id, ctx.actorId), { groupId: g.id, userId: ctx.actorId, displayName: optionalText(input.displayName, "displayName", 80) || "Member", role: "member", status, joinedAt: now(), banReason: "" });
    log(ctx, g.id, status === "pending" ? "join_requested" : "joined");
    return { status, role: "member", alreadyMember: false };
  }

  function decideJoin(ctx, groupId, userId, approve) {
    requireCtx(ctx);
    requireMember(ctx, groupId, ["owner", "moderator"]);
    const m = memberOf(groupId, userId);
    if (!m || m.status !== "pending") fail("NOT_FOUND");
    if (approve) { m.status = "active"; m.joinedAt = now(); } else members.delete(key(groupId, userId));
    log(ctx, groupId, approve ? "join_approved" : "join_rejected", userId);
    return { userId, status: approve ? "active" : "rejected" };
  }

  function createInvite(ctx, groupId, input = {}) {
    requireCtx(ctx);
    requireMember(ctx, groupId, ["owner", "moderator"]);
    const code = idgen() + idgen();
    const inv = { id: idgen(), groupId, codeHash: hash(code), createdBy: ctx.actorId,
      maxUses: Number.isInteger(input.maxUses) && input.maxUses > 0 ? input.maxUses : null,
      usedCount: 0, expiresAt: Number.isFinite(input.expiresAt) ? input.expiresAt : now() + 7 * 24 * 3600_000, revokedAt: null };
    invites.set(inv.id, inv);
    log(ctx, groupId, "invite_created", inv.id);
    return { inviteId: inv.id, code, expiresAt: inv.expiresAt }; // plaintext shown once, never stored
  }
  function revokeInvite(ctx, groupId, inviteId) {
    requireCtx(ctx); requireMember(ctx, groupId, ["owner", "moderator"]);
    const inv = invites.get(inviteId);
    if (!inv || inv.groupId !== groupId) fail("NOT_FOUND");
    inv.revokedAt = now(); log(ctx, groupId, "invite_revoked", inviteId);
    return { inviteId, revoked: true };
  }

  function setRole(ctx, groupId, userId, role) {
    requireCtx(ctx);
    const { group } = requireMember(ctx, groupId, ["owner"]);
    if (!["moderator", "member", "readonly"].includes(role)) fail("VALIDATION", "role");
    const m = memberOf(groupId, userId);
    if (!m || m.status !== "active" || userId === group.ownerId) fail("NOT_FOUND");
    m.role = role; log(ctx, groupId, "role_changed", userId, role);
    return publicMember(m);
  }

  function leave(ctx, groupId) {
    requireCtx(ctx);
    const { group, membership } = requireMember(ctx, groupId);
    if (membership.role === "owner") fail("OWNER_MUST_TRANSFER");
    members.delete(key(groupId, ctx.actorId));
    log(ctx, groupId, "left");
    return { left: true, memberCount: memberCount(groupId) };
  }

  function transferOwnership(ctx, groupId, userId) {
    requireCtx(ctx);
    const { group } = requireMember(ctx, groupId, ["owner"]);
    const target = memberOf(groupId, userId);
    if (!target || target.status !== "active" || userId === ctx.actorId) fail("NOT_FOUND");
    memberOf(groupId, ctx.actorId).role = "moderator";
    target.role = "owner"; group.ownerId = userId;
    log(ctx, groupId, "ownership_transferred", userId);
    notify(groupId, "ownership_transferred", ctx.actorId);
    return publicGroup(group, ctx);
  }

  // Owner account closure: longest-serving moderator inherits; with no
  // moderator the group archives read-only instead of vanishing silently.
  function ownerAccountClosed(ctx, groupId) {
    requireCtx(ctx);
    const { group } = requireMember(ctx, groupId, ["owner"]);
    const mods = activeMembers(groupId).filter((m) => m.role === "moderator").sort((a, b) => a.joinedAt - b.joinedAt);
    members.delete(key(groupId, ctx.actorId));
    if (mods.length) {
      mods[0].role = "owner"; group.ownerId = mods[0].userId;
      log(ctx, groupId, "ownership_inherited_on_closure", mods[0].userId);
      notify(groupId, "ownership_transferred");
      return { outcome: "transferred", newOwnerId: mods[0].userId };
    }
    group.archivedAt = now();
    log(ctx, groupId, "archived_on_owner_closure");
    notify(groupId, "group_archived");
    return { outcome: "archived" };
  }

  function updateRules(ctx, groupId, rules) {
    requireCtx(ctx);
    const { group } = requireMember(ctx, groupId, ["owner", "moderator"]);
    group.rules = requireText(rules, "rules", 4000);
    group.rulesVersion += 1;
    log(ctx, groupId, "rules_changed", "", `v${group.rulesVersion}`);
    notify(groupId, "rules_changed", ctx.actorId); // every active member told
    return { rulesVersion: group.rulesVersion };
  }

  // Course-linked groups state the rule up front; when enrolment ends the
  // member becomes read-only (keeps reading, stops posting) and is told.
  function endCourseMembership(ctx, groupId, userId) {
    requireCtx(ctx);
    const { group } = requireMember(ctx, groupId, ["owner", "moderator"]);
    if (!group.linkedCourseId || !group.membershipEndsWithCourse) fail("VALIDATION", "not a course-linked group");
    const m = memberOf(groupId, userId);
    if (!m || m.status !== "active" || ["owner", "moderator"].includes(m.role)) fail("NOT_FOUND");
    m.role = "readonly";
    log(ctx, groupId, "course_membership_ended_readonly", userId);
    outbox.push({ id: idgen(), groupId, userId, kind: "course_membership_ended", read: false, at: now() });
    return publicMember(m);
  }

  function createPost(ctx, groupId, input = {}) {
    requireCtx(ctx); rejectFakeFields(input);
    const { group, membership } = requireMember(ctx, groupId);
    if (group.archivedAt) fail("ARCHIVED");
    if (membership.role === "readonly") fail("READ_ONLY");
    const kind = input.kind ?? "discussion";
    if (!POST_KINDS.includes(kind)) fail("VALIDATION", "kind");
    if (kind === "announcement" && !["owner", "moderator"].includes(membership.role)) fail("FORBIDDEN");
    const body = requireText(input.body, "body", 8000);
    if (CONTACT_RE.test(body)) fail("CONTACT_INFO");
    let parent = null;
    if (input.parentPostId) {
      parent = posts.get(input.parentPostId);
      if (!parent || parent.groupId !== groupId || parent.parentPostId) fail("NOT_FOUND");
      if (parent.removedAt) fail("VALIDATION", "cannot reply to a removed post");
    }
    if (input.idempotencyKey) {
      const seen = idempotency.get(`${ctx.tenantId}:${ctx.actorId}:post:${input.idempotencyKey}`);
      if (seen && posts.has(seen)) return publicPost(posts.get(seen));
    }
    const times = (postTimes.get(ctx.actorId) ?? []).filter((t) => now() - t < postLimit.windowMs);
    if (times.length >= postLimit.max) fail("RATE_LIMITED");
    const dup = [...posts.values()].some((p) => p.groupId === groupId && p.authorId === ctx.actorId && !p.removedAt && p.bodyHash === hash(body) && now() - p.createdAt < postLimit.windowMs);
    if (dup) fail("DUPLICATE");
    times.push(now()); postTimes.set(ctx.actorId, times);
    const p = { id: idgen(), groupId, authorId: ctx.actorId, kind, body, bodyHash: hash(body),
      pinned: false, parentPostId: parent?.id ?? null, editCount: 0,
      createdAt: now(), removedAt: null, removedBy: null, removalReason: "", heldForReview: false };
    posts.set(p.id, p);
    if (input.idempotencyKey) idempotency.set(`${ctx.tenantId}:${ctx.actorId}:post:${input.idempotencyKey}`, p.id);
    if (kind === "announcement") notify(groupId, "announcement", ctx.actorId);
    return publicPost(p);
  }

  function listPosts(ctx, groupId) {
    requireCtx(ctx); requireMember(ctx, groupId);
    const all = [...posts.values()].filter((p) => p.groupId === groupId && !p.parentPostId && !p.heldForReview)
      .sort((a, b) => (b.pinned - a.pinned) || (a.createdAt - b.createdAt));
    return {
      announcements: all.filter((p) => p.kind === "announcement").map(publicPost),
      discussions: all.filter((p) => p.kind !== "announcement").map(publicPost),
    };
  }
  function listReplies(ctx, groupId, postId) {
    requireCtx(ctx); requireMember(ctx, groupId);
    const parent = posts.get(postId);
    if (!parent || parent.groupId !== groupId) fail("NOT_FOUND");
    // Parent deleted: tombstone stays, replies remain readable in place.
    return { parent: publicPost(parent),
      replies: [...posts.values()].filter((p) => p.parentPostId === postId && !p.heldForReview)
        .sort((a, b) => a.createdAt - b.createdAt).map(publicPost) };
  }
  function editPost(ctx, groupId, postId, body) {
    requireCtx(ctx); requireMember(ctx, groupId);
    const p = posts.get(postId);
    if (!p || p.groupId !== groupId || p.removedAt) fail("NOT_FOUND");
    if (p.authorId !== ctx.actorId) fail("FORBIDDEN");
    const text = requireText(body, "body", 8000);
    if (CONTACT_RE.test(text)) fail("CONTACT_INFO");
    p.body = text; p.bodyHash = hash(text); p.editCount += 1;
    return publicPost(p);
  }
  function deletePost(ctx, groupId, postId) {
    requireCtx(ctx);
    const { membership } = requireMember(ctx, groupId);
    const p = posts.get(postId);
    if (!p || p.groupId !== groupId || p.removedAt) fail("NOT_FOUND");
    if (p.authorId !== ctx.actorId && !["owner", "moderator"].includes(membership.role)) fail("FORBIDDEN");
    p.removedAt = now(); p.removedBy = ctx.actorId; p.pinned = false;
    log(ctx, groupId, "post_removed", postId, p.authorId === ctx.actorId ? "author" : "moderator");
    return publicPost(p);
  }
  function pinPost(ctx, groupId, postId, pinned = true) {
    requireCtx(ctx); requireMember(ctx, groupId, ["owner", "moderator"]);
    const p = posts.get(postId);
    if (!p || p.groupId !== groupId || p.removedAt) fail("NOT_FOUND");
    if (pinned && [...posts.values()].filter((x) => x.groupId === groupId && x.pinned && !x.removedAt).length >= maxPinned) fail("VALIDATION", "pin limit");
    p.pinned = pinned; log(ctx, groupId, pinned ? "post_pinned" : "post_unpinned", postId);
    return publicPost(p);
  }

  function listMembers(ctx, groupId) {
    requireCtx(ctx); requireMember(ctx, groupId);
    return activeMembers(groupId).map(publicMember);
  }
  function pendingJoins(ctx, groupId) {
    requireCtx(ctx); requireMember(ctx, groupId, ["owner", "moderator"]);
    return [...members.values()].filter((m) => m.groupId === groupId && m.status === "pending").map(publicMember);
  }

  function report(ctx, groupId, input = {}) {
    requireCtx(ctx); requireMember(ctx, groupId);
    if (!REPORT_REASONS.includes(input.reason)) fail("VALIDATION", "reason");
    const p = posts.get(input.postId);
    if (!p || p.groupId !== groupId) fail("NOT_FOUND");
    const open = [...reports.values()].find((r) => r.postId === p.id && r.reporterId === ctx.actorId && r.status === "open");
    if (open) return { reportId: open.id, status: "open", duplicate: true };
    const r = { id: idgen(), groupId, postId: p.id, reporterId: ctx.actorId, reason: input.reason,
      note: optionalText(input.note, "note", 1000), status: "open", decidedBy: null, action: "", createdAt: now() };
    reports.set(r.id, r);
    // Child safety: hide first, review after. Never leave it visible.
    if (input.reason === "child_safety") { p.heldForReview = true; log(ctx, groupId, "post_held_child_safety", p.id); }
    return { reportId: r.id, status: "open", duplicate: false };
  }
  function reportQueue(ctx, groupId) {
    requireCtx(ctx); requireMember(ctx, groupId, ["owner", "moderator"]);
    return [...reports.values()].filter((r) => r.groupId === groupId && r.status === "open")
      .map((r) => ({ id: r.id, postId: r.postId, reason: r.reason, note: r.note, status: r.status }));
  }
  // Moderator actions all need a written reason and land in the audit log.
  function moderate(ctx, groupId, input = {}) {
    requireCtx(ctx);
    const { group } = requireMember(ctx, groupId, ["owner", "moderator"]);
    const reason = requireText(input.reason, "reason", 1000);
    const action = input.action;
    if (action === "dismiss_report" || action === "remove_post") {
      const r = reports.get(input.reportId);
      if (!r || r.groupId !== groupId || r.status !== "open") fail("NOT_FOUND");
      r.status = action === "dismiss_report" ? "dismissed" : "actioned";
      r.decidedBy = ctx.actorId; r.action = action;
      const p = posts.get(r.postId);
      if (action === "remove_post" && p && !p.removedAt) { p.removedAt = now(); p.removedBy = ctx.actorId; p.removalReason = reason; p.heldForReview = false; p.pinned = false; }
      if (action === "dismiss_report" && p) p.heldForReview = false;
      log(ctx, groupId, action, r.postId, reason);
      return { reportId: r.id, status: r.status };
    }
    if (action === "ban_member" || action === "warn_member") {
      const m = memberOf(groupId, input.userId);
      if (!m || m.status !== "active") fail("NOT_FOUND");
      if (input.userId === group.ownerId) fail("FORBIDDEN");
      if (m.role === "moderator" && ctx.actorId !== group.ownerId) fail("FORBIDDEN");
      if (action === "ban_member") { m.status = "banned"; m.banReason = reason; }
      log(ctx, groupId, action, input.userId, reason);
      outbox.push({ id: idgen(), groupId, userId: input.userId, kind: action, read: false, at: now() });
      return { userId: input.userId, action, memberCount: memberCount(groupId) };
    }
    fail("VALIDATION", "action");
  }
  function appealBan(ctx, groupId, note) {
    requireCtx(ctx);
    const g = groups.get(groupId);
    if (!g || g.tenantId !== ctx.tenantId) fail("NOT_FOUND");
    const m = memberOf(groupId, ctx.actorId);
    if (!m || m.status !== "banned") fail("NOT_FOUND");
    const r = { id: idgen(), groupId, postId: "", reporterId: ctx.actorId, reason: "other",
      note: requireText(note, "note", 1000), status: "appeal_open", decidedBy: null, action: "appeal", createdAt: now() };
    reports.set(r.id, r); log(ctx, groupId, "ban_appealed");
    return { appealId: r.id, status: r.status };
  }
  function decideAppeal(ctx, groupId, appealId, uphold) {
    requireCtx(ctx); requireMember(ctx, groupId, ["owner", "moderator"]);
    const r = reports.get(appealId);
    if (!r || r.groupId !== groupId || r.status !== "appeal_open") fail("NOT_FOUND");
    const banEntry = [...audit].reverse().find((a) => a.groupId === groupId && a.action === "ban_member" && a.targetId === r.reporterId);
    if (banEntry && banEntry.actorId === ctx.actorId) fail("SAME_MODERATOR");
    r.status = uphold ? "appeal_upheld" : "appeal_overturned"; r.decidedBy = ctx.actorId;
    if (!uphold) { const m = memberOf(groupId, r.reporterId); if (m) { m.status = "active"; m.banReason = ""; } }
    log(ctx, groupId, r.status, r.reporterId);
    return { appealId, status: r.status };
  }

  function deleteGroup(ctx, groupId, confirmName) {
    requireCtx(ctx);
    const { group } = requireMember(ctx, groupId, ["owner"]);
    if (confirmName !== group.name) fail("CONFIRM_REQUIRED");
    notify(groupId, "group_deleted", ctx.actorId);
    group.deletedAt = now();
    log(ctx, groupId, "group_deleted");
    return { deleted: true };
  }
  function archiveGroup(ctx, groupId) {
    requireCtx(ctx);
    const { group } = requireMember(ctx, groupId, ["owner"]);
    group.archivedAt = now(); log(ctx, groupId, "group_archived");
    notify(groupId, "group_archived", ctx.actorId);
    return publicGroup(group, ctx);
  }
  function myNotifications(ctx) {
    requireCtx(ctx);
    return outbox.filter((n) => n.userId === ctx.actorId && groups.get(n.groupId)?.tenantId === ctx.tenantId)
      .map((n) => ({ id: n.id, groupId: n.groupId, kind: n.kind, read: n.read }));
  }
  function auditLog(ctx, groupId) {
    requireCtx(ctx); requireMember(ctx, groupId, ["owner", "moderator"]);
    return audit.filter((a) => a.groupId === groupId && a.tenantId === ctx.tenantId)
      .map((a) => ({ actorId: a.actorId, action: a.action, targetId: a.targetId, reason: a.reason, at: a.at }));
  }

  return { createGroup, listGroups, getGroup, join, decideJoin, createInvite, revokeInvite,
    setRole, leave, transferOwnership, ownerAccountClosed, updateRules, endCourseMembership,
    createPost, listPosts, listReplies, editPost, deletePost, pinPost, listMembers,
    pendingJoins, report, reportQueue, moderate, appealBan, decideAppeal, deleteGroup,
    archiveGroup, myNotifications, auditLog };
}

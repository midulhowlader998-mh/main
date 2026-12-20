// Moderation and safety: reports, actions, warnings, suspensions, group
// bans, blocks — and appeals decided by a DIFFERENT moderator than the one
// who acted. Every action lands in the append-only audit trail with a
// written reason; a report alone is never treated as proof.

import { fail, optionalText, paginate, requireNonEmpty, type Page } from "./errors.ts";
import { banMember, getGroupRaw, membershipOf, requireGroupAdmin, unbanMember } from "./groups.ts";
import { getComment, getPost, removeComment, removePost, restoreComment, restorePost } from "./posts.ts";
import { getAnswer, getQuestion, removeAnswer, removeQuestion, restoreAnswer, restoreQuestion } from "./qa.ts";
import type { RateLimiter } from "./ratelimit.ts";
import { audit, type Deps } from "./store.ts";
import {
  REPORT_REASONS,
  type Appeal,
  type AuditEntry,
  type ModerationAction,
  type ModerationActionKind,
  type Report,
  type ReportReason,
  type ReportTargetType,
} from "./types.ts";

interface ResolvedTarget {
  authorId: string;
  groupId: string | null;
  body: string;
  alreadyRemoved: boolean;
}

function resolveTarget(deps: Deps, targetType: ReportTargetType, targetId: string): ResolvedTarget {
  switch (targetType) {
    case "post": {
      const p = getPost(deps, targetId);
      return { authorId: p.authorId, groupId: p.groupId, body: p.body, alreadyRemoved: p.removedAt !== null };
    }
    case "comment": {
      const c = getComment(deps, targetId);
      return { authorId: c.authorId, groupId: c.groupId, body: c.body, alreadyRemoved: c.removedAt !== null };
    }
    case "question": {
      const q = getQuestion(deps, targetId);
      return { authorId: q.authorId, groupId: q.groupId, body: q.body, alreadyRemoved: q.removedAt !== null };
    }
    case "answer": {
      const a = getAnswer(deps, targetId);
      return { authorId: a.authorId, groupId: a.groupId, body: a.body, alreadyRemoved: a.removedAt !== null };
    }
    case "user":
      return { authorId: targetId, groupId: null, body: "", alreadyRemoved: false };
  }
}

export function reportContent(
  deps: Deps, limiter: RateLimiter, reporterId: string,
  input: { targetType: ReportTargetType; targetId: string; reason: string; detail?: string },
): Report {
  requireNonEmpty(reporterId, "reporterId", 128);
  if (!["post", "comment", "question", "answer", "user"].includes(input.targetType)) {
    fail("VALIDATION", "invalid report target type", "অভিযোগের লক্ষ্যের ধরন ঠিক নয়");
  }
  if (!(REPORT_REASONS as readonly string[]).includes(input.reason)) {
    fail("VALIDATION", `reason must be one of: ${REPORT_REASONS.join(", ")}`, "অভিযোগের কারণ ঠিক নয়");
  }
  const target = resolveTarget(deps, input.targetType, requireNonEmpty(input.targetId, "targetId", 128));
  if (target.authorId === reporterId) fail("SELF_ACTION", "you cannot report your own content", "নিজের লেখা নিজে অভিযোগ করা যায় না");
  // Idempotent per reporter+target while a report is still open.
  const existing = [...deps.store.reports.values()].find(
    (r) => r.reporterId === reporterId && r.targetType === input.targetType &&
      r.targetId === input.targetId && r.status === "open",
  );
  if (existing) return existing;
  limiter.check(deps, reporterId, "report");
  const report: Report = {
    id: deps.newId(),
    reporterId,
    targetType: input.targetType,
    targetId: input.targetId,
    groupId: target.groupId,
    reason: input.reason as ReportReason,
    detail: optionalText(input.detail, "detail", 2000),
    status: "open",
    createdAt: deps.now(),
    decidedBy: null,
    decidedAt: null,
    decisionNote: "",
  };
  deps.store.reports.set(report.id, report);
  return report;
}

export function listOpenReports(
  deps: Deps, moderatorId: string, isPlatformModerator: boolean,
  groupId?: string, page?: number, pageSize?: number,
): Page<Report> {
  if (!isPlatformModerator) {
    if (!groupId) fail("FORBIDDEN", "group moderators must scope the queue to their group", "গ্রুপ মডারেটরকে নিজের গ্রুপের সারি দেখতে হবে");
    requireGroupAdmin(deps, getGroupRaw(deps, groupId), moderatorId);
  }
  const all = [...deps.store.reports.values()]
    .filter((r) => r.status === "open" && (groupId === undefined || r.groupId === groupId))
    .sort((a, b) => a.createdAt - b.createdAt);
  return paginate(all, page, pageSize);
}

function assertCanModerate(
  deps: Deps, moderatorId: string, isPlatformModerator: boolean, groupId: string | null,
): void {
  if (isPlatformModerator) return;
  if (!groupId) fail("FORBIDDEN", "only platform moderators act outside a group", "গ্রুপের বাইরে শুধু প্ল্যাটফর্ম মডারেটর কাজ করেন");
  requireGroupAdmin(deps, getGroupRaw(deps, groupId), moderatorId);
}

export interface ModerateInput {
  reportId?: string;
  targetType: ReportTargetType;
  targetId: string;
  kind: ModerationActionKind;
  note: string;
  /** suspend_user only */
  suspendMs?: number;
  /** ban_from_group only (defaults to the target's group) */
  groupId?: string;
}

export function moderate(
  deps: Deps, moderatorId: string, isPlatformModerator: boolean, input: ModerateInput,
): ModerationAction {
  const note = requireNonEmpty(input.note, "note", 1000);
  const target = resolveTarget(deps, input.targetType, requireNonEmpty(input.targetId, "targetId", 128));
  const groupId = input.groupId ?? target.groupId;
  assertCanModerate(deps, moderatorId, isPlatformModerator, groupId);
  if (target.authorId === moderatorId && input.kind !== "dismiss") {
    fail("SELF_ACTION", "a moderator cannot sanction their own content", "মডারেটর নিজের লেখায় শাস্তি দিতে পারবেন না");
  }

  let report: Report | null = null;
  if (input.reportId) {
    report = deps.store.reports.get(input.reportId) ?? null;
    if (!report) fail("NOT_FOUND", "report not found", "অভিযোগ পাওয়া যায়নি");
    if (report.status !== "open") fail("INVALID_STATE", "this report is already decided", "এই অভিযোগের সিদ্ধান্ত ইতিমধ্যে হয়েছে");
    if (report.targetType !== input.targetType || report.targetId !== input.targetId) {
      fail("VALIDATION", "report does not match the moderation target", "অভিযোগ ও লক্ষ্য মেলেনি");
    }
  }

  const action: ModerationAction = {
    id: deps.newId(),
    reportId: input.reportId ?? null,
    moderatorId,
    kind: input.kind,
    targetType: input.targetType,
    targetId: input.targetId,
    sanctionedUserId: input.kind === "dismiss" ? null : target.authorId,
    groupId,
    note,
    suspendUntil: null,
    createdAt: deps.now(),
    overturnedAt: null,
    overturnedBy: null,
  };

  switch (input.kind) {
    case "dismiss":
      break;
    case "remove_content": {
      if (input.targetType === "user") fail("VALIDATION", "remove_content needs a content target", "লেখা সরাতে লেখার লক্ষ্য লাগবে");
      if (target.alreadyRemoved) fail("INVALID_STATE", "this content is already removed", "এই লেখা ইতিমধ্যে সরানো");
      deps.store.contentSnapshots.set(action.id, target.body);
      if (input.targetType === "post") removePost(deps, moderatorId, input.targetId, note, true);
      else if (input.targetType === "comment") removeComment(deps, moderatorId, input.targetId, note, true);
      else if (input.targetType === "question") removeQuestion(deps, moderatorId, input.targetId);
      else removeAnswer(deps, moderatorId, input.targetId);
      break;
    }
    case "warn_user":
      deps.store.warnings.push({
        id: deps.newId(), userId: target.authorId, moderatorId, note, createdAt: deps.now(),
      });
      break;
    case "suspend_user": {
      if (!isPlatformModerator) fail("FORBIDDEN", "community-wide suspension is a platform action", "সারা কমিউনিটিতে স্থগিত করা প্ল্যাটফর্মের কাজ");
      const suspendMs = input.suspendMs ?? 0;
      if (!Number.isFinite(suspendMs) || suspendMs <= 0) {
        fail("VALIDATION", "suspendMs must be a positive duration", "স্থগিতের মেয়াদ ধনাত্মক হতে হবে");
      }
      const until = deps.now() + suspendMs;
      const existing = deps.store.suspensions.get(target.authorId) ?? 0;
      deps.store.suspensions.set(target.authorId, Math.max(existing, until));
      action.suspendUntil = until;
      break;
    }
    case "ban_from_group": {
      if (!groupId) fail("VALIDATION", "ban_from_group needs a group", "গ্রুপ থেকে নিষিদ্ধ করতে গ্রুপ লাগবে");
      banMember(deps, moderatorId, groupId, target.authorId, note, true);
      break;
    }
    default:
      fail("VALIDATION", "unknown moderation action", "অজানা মডারেশন কাজ");
  }

  deps.store.moderationActions.set(action.id, action);
  if (report) {
    report.status = input.kind === "dismiss" ? "dismissed" : "actioned";
    report.decidedBy = moderatorId;
    report.decidedAt = deps.now();
    report.decisionNote = note;
  }
  audit(deps, {
    groupId, actorId: moderatorId, action: `moderation.${input.kind}`,
    targetType: input.targetType, targetId: input.targetId, detail: note,
  });
  return action;
}

/** The sanctioned user appeals once. Dismissals are not appealable sanctions. */
export function appealAction(deps: Deps, appellantId: string, actionId: string, grounds: string): Appeal {
  const action = deps.store.moderationActions.get(actionId);
  if (!action) fail("NOT_FOUND", "moderation action not found", "মডারেশন সিদ্ধান্ত পাওয়া যায়নি");
  const a = action as ModerationAction;
  if (a.kind === "dismiss" || a.sanctionedUserId === null) {
    fail("INVALID_STATE", "there is no sanction to appeal", "আপিল করার মতো কোনো শাস্তি নেই");
  }
  if (a.sanctionedUserId !== appellantId) {
    fail("FORBIDDEN", "only the sanctioned user can appeal", "শুধু শাস্তিপ্রাপ্ত ব্যবহারকারীই আপিল করতে পারবেন");
  }
  if (a.overturnedAt !== null) fail("INVALID_STATE", "this action was already overturned", "এই সিদ্ধান্ত ইতিমধ্যে বাতিল হয়েছে");
  const existing = [...deps.store.appeals.values()].find((x) => x.actionId === actionId);
  if (existing) fail("CONFLICT", "this action already has an appeal", "এই সিদ্ধান্তে ইতিমধ্যে আপিল আছে");
  const appeal: Appeal = {
    id: deps.newId(), actionId, appellantId,
    grounds: requireNonEmpty(grounds, "grounds", 2000),
    status: "open", createdAt: deps.now(),
    decidedBy: null, decidedAt: null, decisionNote: "",
  };
  deps.store.appeals.set(appeal.id, appeal);
  audit(deps, { groupId: a.groupId, actorId: appellantId, action: "appeal.filed", targetType: a.targetType, targetId: a.targetId });
  return appeal;
}

/** Appeal decision by a different moderator; overturning restores what was taken. */
export function decideAppeal(
  deps: Deps, moderatorId: string, isPlatformModerator: boolean, appealId: string,
  decision: "uphold" | "overturn", note: string,
): Appeal {
  const appeal = deps.store.appeals.get(appealId);
  if (!appeal) fail("NOT_FOUND", "appeal not found", "আপিল পাওয়া যায়নি");
  const ap = appeal as Appeal;
  if (ap.status !== "open") fail("INVALID_STATE", "this appeal is already decided", "এই আপিলের সিদ্ধান্ত ইতিমধ্যে হয়েছে");
  const action = deps.store.moderationActions.get(ap.actionId) as ModerationAction;
  assertCanModerate(deps, moderatorId, isPlatformModerator, action.groupId);
  if (action.moderatorId === moderatorId) {
    fail("FORBIDDEN", "the moderator who acted cannot decide the appeal", "যিনি সিদ্ধান্ত নিয়েছেন তিনি আপিলের বিচার করতে পারবেন না");
  }
  ap.decisionNote = requireNonEmpty(note, "note", 1000);
  ap.decidedBy = moderatorId;
  ap.decidedAt = deps.now();
  ap.status = decision === "uphold" ? "upheld" : "overturned";

  if (decision === "overturn") {
    action.overturnedAt = deps.now();
    action.overturnedBy = moderatorId;
    const snapshot = deps.store.contentSnapshots.get(action.id) ?? "";
    switch (action.kind) {
      case "remove_content":
        if (action.targetType === "post") restorePost(deps, action.targetId, snapshot);
        else if (action.targetType === "comment") restoreComment(deps, action.targetId, snapshot);
        else if (action.targetType === "question") restoreQuestion(deps, action.targetId);
        else if (action.targetType === "answer") restoreAnswer(deps, action.targetId);
        break;
      case "suspend_user": {
        const userId = action.sanctionedUserId as string;
        const current = deps.store.suspensions.get(userId);
        if (current !== undefined && action.suspendUntil !== null && current <= action.suspendUntil) {
          deps.store.suspensions.delete(userId);
        }
        break;
      }
      case "ban_from_group":
        if (action.groupId && action.sanctionedUserId) {
          const m = membershipOf(deps, action.groupId, action.sanctionedUserId);
          if (m?.status === "banned") unbanMember(deps, moderatorId, action.groupId, action.sanctionedUserId, true);
        }
        break;
      default:
        break; // warnings stay in history; the overturn is recorded on the action
    }
  }
  audit(deps, {
    groupId: action.groupId, actorId: moderatorId, action: `appeal.${ap.status}`,
    targetType: action.targetType, targetId: action.targetId, detail: ap.decisionNote,
  });
  return ap;
}

export function blockUser(deps: Deps, blockerId: string, blockedId: string): void {
  requireNonEmpty(blockerId, "blockerId", 128);
  requireNonEmpty(blockedId, "blockedId", 128);
  if (blockerId === blockedId) fail("SELF_ACTION", "you cannot block yourself", "নিজেকে ব্লক করা যায় না");
  deps.store.blocks.add(`${blockerId}:${blockedId}`);
}

export function unblockUser(deps: Deps, blockerId: string, blockedId: string): void {
  deps.store.blocks.delete(`${blockerId}:${blockedId}`);
}

export function listBlocked(deps: Deps, blockerId: string): string[] {
  return [...deps.store.blocks]
    .filter((k) => k.startsWith(`${blockerId}:`))
    .map((k) => k.slice(blockerId.length + 1));
}

export function listWarnings(deps: Deps, userId: string) {
  return deps.store.warnings.filter((w) => w.userId === userId);
}

export function suspensionUntil(deps: Deps, userId: string): number | null {
  const until = deps.store.suspensions.get(userId);
  return until !== undefined && until > deps.now() ? until : null;
}

export function listAudit(
  deps: Deps, actorId: string, isPlatformModerator: boolean,
  groupId?: string, page?: number, pageSize?: number,
): Page<AuditEntry> {
  if (!isPlatformModerator) {
    if (!groupId) fail("FORBIDDEN", "group admins must scope the audit log to their group", "গ্রুপ প্রশাসককে নিজের গ্রুপের খাতা দেখতে হবে");
    requireGroupAdmin(deps, getGroupRaw(deps, groupId), actorId);
  }
  const all = deps.store.audit
    .filter((e) => groupId === undefined || e.groupId === groupId)
    .slice()
    .reverse();
  return paginate(all, page, pageSize);
}

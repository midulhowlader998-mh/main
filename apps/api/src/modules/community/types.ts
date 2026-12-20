// Community module domain types: groups/channels, posts, comments,
// reactions, Q&A, moderation with appeals, blocks and an audit trail.
// Public community is 18+; institution spaces are a separate, supervised
// surface and are intentionally not modelled as public groups here.

export type GroupKind = "group" | "channel";
export type GroupVisibility = "public" | "private";
export type JoinPolicy = "open" | "approval" | "invite_only";
export type MemberRole = "owner" | "admin" | "member";
export type MemberStatus = "active" | "pending" | "banned";

export interface Group {
  id: string;
  slug: string;
  name: string;
  description: string;
  kind: GroupKind;
  visibility: GroupVisibility;
  joinPolicy: JoinPolicy;
  /** Channels: only owner/admins post. Groups: every active member posts. */
  commentsEnabled: boolean;
  ownerId: string;
  memberCount: number; // active members, maintained on every transition
  createdAt: number;
  updatedAt: number;
  archivedAt: number | null;
}

export interface Membership {
  groupId: string;
  userId: string;
  role: MemberRole;
  status: MemberStatus;
  joinedAt: number;
  decidedBy: string | null;
  banReason: string;
}

export interface Invite {
  id: string;
  groupId: string;
  /** SHA-256 hex of the invite code (SEC-25). The plaintext code is
   *  returned exactly once by createInvite and never stored. */
  codeHash: string;
  createdBy: string;
  maxUses: number | null;
  usedCount: number;
  expiresAt: number;
  revokedAt: number | null;
  createdAt: number;
}

export interface Post {
  id: string;
  groupId: string;
  authorId: string;
  body: string;
  pinned: boolean;
  editCount: number;
  commentCount: number;
  reactionCounts: Record<string, number>;
  createdAt: number;
  updatedAt: number;
  /** Soft delete / moderation removal: body is blanked, tombstone remains. */
  removedAt: number | null;
  removedBy: string | null;
  removalReason: string;
}

export interface Comment {
  id: string;
  postId: string;
  groupId: string;
  authorId: string;
  parentCommentId: string | null; // one reply level
  body: string;
  editCount: number;
  reactionCounts: Record<string, number>;
  createdAt: number;
  updatedAt: number;
  removedAt: number | null;
  removedBy: string | null;
  removalReason: string;
}

export const REACTION_TYPES = ["like", "love", "insightful", "celebrate", "support"] as const;
export type ReactionType = (typeof REACTION_TYPES)[number];

export interface Reaction {
  targetType: "post" | "comment";
  targetId: string;
  userId: string;
  type: ReactionType;
  createdAt: number;
}

export interface Question {
  id: string;
  groupId: string;
  authorId: string;
  title: string;
  body: string;
  tags: string[];
  acceptedAnswerId: string | null;
  answerCount: number;
  score: number; // upvotes - downvotes
  createdAt: number;
  updatedAt: number;
  removedAt: number | null;
  removedBy: string | null;
}

export interface Answer {
  id: string;
  questionId: string;
  groupId: string;
  authorId: string;
  body: string;
  score: number;
  createdAt: number;
  updatedAt: number;
  removedAt: number | null;
  removedBy: string | null;
}

export interface Vote {
  targetType: "question" | "answer";
  targetId: string;
  userId: string;
  value: 1 | -1;
}

export type ReportTargetType = "post" | "comment" | "question" | "answer" | "user";
export const REPORT_REASONS = [
  "spam",
  "harassment",
  "hate",
  "sexual_content",
  "violence",
  "scam_fraud",
  "misinformation",
  "copyright",
  "other",
] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];

export type ReportStatus = "open" | "dismissed" | "actioned";

export interface Report {
  id: string;
  reporterId: string;
  targetType: ReportTargetType;
  targetId: string;
  groupId: string | null;
  reason: ReportReason;
  detail: string;
  status: ReportStatus;
  createdAt: number;
  decidedBy: string | null;
  decidedAt: number | null;
  decisionNote: string;
}

export type ModerationActionKind =
  | "dismiss"
  | "remove_content"
  | "warn_user"
  | "suspend_user"
  | "ban_from_group";

export interface ModerationAction {
  id: string;
  reportId: string | null;
  moderatorId: string;
  kind: ModerationActionKind;
  targetType: ReportTargetType;
  targetId: string;
  /** User the sanction lands on (content author / reported user). */
  sanctionedUserId: string | null;
  groupId: string | null;
  note: string;
  /** For suspend_user: when the suspension ends. */
  suspendUntil: number | null;
  createdAt: number;
  overturnedAt: number | null;
  overturnedBy: string | null;
}

export type AppealStatus = "open" | "upheld" | "overturned";

export interface Appeal {
  id: string;
  actionId: string;
  appellantId: string;
  grounds: string;
  status: AppealStatus;
  createdAt: number;
  decidedBy: string | null;
  decidedAt: number | null;
  decisionNote: string;
}

export interface Warning {
  id: string;
  userId: string;
  moderatorId: string;
  note: string;
  createdAt: number;
}

export interface AuditEntry {
  id: string;
  groupId: string | null;
  actorId: string;
  action: string;
  targetType: string;
  targetId: string;
  detail: string;
  createdAt: number;
}

export interface ReputationSummary {
  userId: string;
  points: number;
  acceptedAnswers: number;
  answersGiven: number;
  questionsAsked: number;
  upvotesReceived: number;
  downvotesReceived: number;
}

// Storage port for the community module. The in-memory implementation is
// the reference behaviour; a SQL adapter must preserve the same semantics
// (unique membership/reaction/vote keys, append-only audit, soft deletes).

import type {
  Answer,
  Appeal,
  AuditEntry,
  Comment,
  Group,
  Invite,
  Membership,
  ModerationAction,
  Post,
  Question,
  Reaction,
  Report,
  Vote,
  Warning,
} from "./types.ts";

export interface CommunityStore {
  groups: Map<string, Group>;
  /** `${groupId}:${userId}` -> membership */
  memberships: Map<string, Membership>;
  invites: Map<string, Invite>;
  posts: Map<string, Post>;
  comments: Map<string, Comment>;
  /** `${targetType}:${targetId}:${userId}` -> reaction (one per user per target) */
  reactions: Map<string, Reaction>;
  questions: Map<string, Question>;
  answers: Map<string, Answer>;
  /** `${targetType}:${targetId}:${userId}` -> vote */
  votes: Map<string, Vote>;
  reports: Map<string, Report>;
  moderationActions: Map<string, ModerationAction>;
  appeals: Map<string, Appeal>;
  warnings: Warning[];
  /** `${blockerId}:${blockedId}` */
  blocks: Set<string>;
  /** userId -> suspension end timestamp (community-wide) */
  suspensions: Map<string, number>;
  audit: AuditEntry[]; // append-only
  /** moderationActionId -> removed content body, so an overturned appeal can restore it */
  contentSnapshots: Map<string, string>;
}

export function createMemoryStore(): CommunityStore {
  return {
    groups: new Map(),
    memberships: new Map(),
    invites: new Map(),
    posts: new Map(),
    comments: new Map(),
    reactions: new Map(),
    questions: new Map(),
    answers: new Map(),
    votes: new Map(),
    reports: new Map(),
    moderationActions: new Map(),
    appeals: new Map(),
    warnings: [],
    blocks: new Set(),
    suspensions: new Map(),
    audit: [],
    contentSnapshots: new Map(),
  };
}

export interface RateLimitRule {
  limit: number;
  windowMs: number;
}

export interface CommunityConfig {
  maxPinnedPosts: number;
  /** Posts/comments editable only inside this window after creation. */
  editWindowMs: number;
  rateLimits: Record<string, RateLimitRule>;
}

export const DEFAULT_CONFIG: CommunityConfig = {
  maxPinnedPosts: 3,
  editWindowMs: 15 * 60 * 1000,
  rateLimits: {
    post: { limit: 10, windowMs: 60 * 1000 },
    comment: { limit: 30, windowMs: 60 * 1000 },
    question: { limit: 5, windowMs: 60 * 1000 },
    answer: { limit: 20, windowMs: 60 * 1000 },
    report: { limit: 20, windowMs: 60 * 60 * 1000 },
    // SEC-25: invite-code guessing bucket (per account; the server
    // also applies its auth-sensitive IP bucket to the join route).
    inviteJoin: { limit: 20, windowMs: 60 * 60 * 1000 },
  },
};

export interface Deps {
  store: CommunityStore;
  config: CommunityConfig;
  now: () => number;
  newId: () => string;
}

export function defaultDeps(overrides: Partial<Deps> = {}): Deps {
  return {
    store: overrides.store ?? createMemoryStore(),
    config: {
      ...DEFAULT_CONFIG,
      ...(overrides.config ?? {}),
      rateLimits: { ...DEFAULT_CONFIG.rateLimits, ...(overrides.config?.rateLimits ?? {}) },
    },
    now: overrides.now ?? (() => Date.now()),
    newId: overrides.newId ?? (() => globalThis.crypto.randomUUID()),
  };
}

export function audit(
  deps: Deps,
  input: { groupId?: string | null; actorId: string; action: string; targetType: string; targetId: string; detail?: string },
): void {
  deps.store.audit.push({
    id: deps.newId(),
    groupId: input.groupId ?? null,
    actorId: input.actorId,
    action: input.action,
    targetType: input.targetType,
    targetId: input.targetId,
    detail: input.detail ?? "",
    createdAt: deps.now(),
  });
}

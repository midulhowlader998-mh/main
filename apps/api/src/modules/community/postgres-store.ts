import { DomainError } from "./errors.ts";
import { createMemoryStore, type CommunityStore } from "./store.ts";
import { KillSwitch, type KillSwitchRecord } from "./kill-switch.ts";
import type {
  Answer, Appeal, AuditEntry, Comment, Group, Invite, Membership,
  ModerationAction, Post, Question, Reaction, Report, Vote, Warning,
} from "./types.ts";

/**
 * PostgreSQL persistence for Community over the packages/db adapter port.
 *
 * Host wiring (coordinator-owned):
 *   import { createPostgresAdapter } from ".../packages/db/src/index.js";
 *   const pg = new PostgresCommunityStore(createPostgresAdapter({ env }));
 *   const store = await pg.hydrate();          // CommunityStore
 *   const service = new CommunityService({ store });
 * Requires migration 0001 applied.
 *
 * Honest scope: CommunityService is synchronous over the in-memory
 * CommunityStore, so this adapter is the durable layer beside it, NOT a
 * drop-in store: hydrate() loads a snapshot at boot and the write
 * methods persist each record in the exact shapes types.ts defines
 * (epoch-ms timestamps, derived counters carried on the records).
 * Wiring every service mutation through to these writes (or making
 * the service async) is host/coordinator work; nothing here claims
 * the live service is already database-backed, and no live
 * PostgreSQL has been exercised by the tests (recording fake pool).
 *
 * Race-prone transitions are conditional in SQL, not read-then-write:
 * invite consumption only while unrevoked/unexpired/under max uses,
 * one open report per reporter+target (duplicate returns the open
 * row, matching moderation.ts idempotence), ownership transfer
 * demotes before promoting inside one transaction (the one-owner
 * index is immediate), suspension keeps the latest end-time.
 *
 * Isolation: community is platform-level (no tenant_id in the domain,
 * 0001), so there is no RLS to lean on. This adapter must only run
 * on the service connection, never a user-facing one; private-group
 * existence hiding and who may moderate where stay in the service.
 * Content snapshots are moderator-only data: loadSnapshot/hydrate
 * return them because the store needs them for appeal restore, and
 * they must never be serialised into a member-facing response.
 */

export interface PostgresDbPort {
  query(text: string, params?: unknown[]): Promise<{ rows: any[]; rowCount: number }>;
  transaction<T>(fn: (tx: PostgresDbPort) => Promise<T>): Promise<T>;
  withTenant?<T>(tenantId: string, fn: (tx: PostgresDbPort) => Promise<T>): Promise<T>;
}

type Kind = "raw" | "ms" | "msOpt" | "json" | "textArray";
interface Col { db: string; field: string; kind: Kind }
const c = (db: string, field: string, kind: Kind = "raw"): Col => ({ db, field, kind });

interface Spec<T> { table: string; cols: Col[]; pk: string[]; label: string }

const GROUPS: Spec<Group> = { table: "community_groups", label: "group", pk: ["id"], cols: [
  c("id", "id"), c("slug", "slug"), c("name", "name"), c("description", "description"),
  c("kind", "kind"), c("visibility", "visibility"), c("join_policy", "joinPolicy"),
  c("comments_enabled", "commentsEnabled"), c("owner_id", "ownerId"),
  c("member_count", "memberCount"), c("created_at", "createdAt", "ms"),
  c("updated_at", "updatedAt", "ms"), c("archived_at", "archivedAt", "msOpt"),
]};
const MEMBERSHIPS: Spec<Membership> = {
  table: "community_memberships", label: "membership", pk: ["group_id", "user_id"], cols: [
    c("group_id", "groupId"), c("user_id", "userId"), c("role", "role"),
    c("status", "status"), c("joined_at", "joinedAt", "ms"),
    c("decided_by", "decidedBy"), c("ban_reason", "banReason"),
  ] };
const INVITES: Spec<Invite> = { table: "community_invites", label: "invite", pk: ["id"], cols: [
  c("id", "id"), c("group_id", "groupId"), c("code_hash", "codeHash"),
  c("created_by", "createdBy"), c("max_uses", "maxUses"),
  c("used_count", "usedCount"), c("expires_at", "expiresAt", "ms"),
  c("revoked_at", "revokedAt", "msOpt"), c("created_at", "createdAt", "ms"),
]};
const POSTS: Spec<Post> = { table: "community_posts", label: "post", pk: ["id"], cols: [
  c("id", "id"), c("group_id", "groupId"), c("author_id", "authorId"),
  c("body", "body"), c("pinned", "pinned"), c("edit_count", "editCount"),
  c("comment_count", "commentCount"), c("reaction_counts", "reactionCounts", "json"),
  c("created_at", "createdAt", "ms"), c("updated_at", "updatedAt", "ms"),
  c("removed_at", "removedAt", "msOpt"), c("removed_by", "removedBy"),
  c("removal_reason", "removalReason"),
]};
const COMMENTS: Spec<Comment> = { table: "community_comments", label: "comment", pk: ["id"], cols: [
  c("id", "id"), c("post_id", "postId"), c("group_id", "groupId"),
  c("author_id", "authorId"), c("parent_comment_id", "parentCommentId"),
  c("body", "body"), c("edit_count", "editCount"),
  c("reaction_counts", "reactionCounts", "json"),
  c("created_at", "createdAt", "ms"), c("updated_at", "updatedAt", "ms"),
  c("removed_at", "removedAt", "msOpt"), c("removed_by", "removedBy"),
  c("removal_reason", "removalReason"),
]};
const REACTIONS: Spec<Reaction> = {
  table: "community_reactions", label: "reaction",
  pk: ["target_type", "target_id", "user_id"], cols: [
    c("target_type", "targetType"), c("target_id", "targetId"),
    c("user_id", "userId"), c("type", "type"), c("created_at", "createdAt", "ms"),
  ] };
const QUESTIONS: Spec<Question> = { table: "community_questions", label: "question", pk: ["id"], cols: [
  c("id", "id"), c("group_id", "groupId"), c("author_id", "authorId"),
  c("title", "title"), c("body", "body"), c("tags", "tags", "textArray"),
  c("accepted_answer_id", "acceptedAnswerId"), c("answer_count", "answerCount"),
  c("score", "score"), c("created_at", "createdAt", "ms"),
  c("updated_at", "updatedAt", "ms"), c("removed_at", "removedAt", "msOpt"),
  c("removed_by", "removedBy"),
]};
const ANSWERS: Spec<Answer> = { table: "community_answers", label: "answer", pk: ["id"], cols: [
  c("id", "id"), c("question_id", "questionId"), c("group_id", "groupId"),
  c("author_id", "authorId"), c("body", "body"), c("score", "score"),
  c("created_at", "createdAt", "ms"), c("updated_at", "updatedAt", "ms"),
  c("removed_at", "removedAt", "msOpt"), c("removed_by", "removedBy"),
]};
const VOTES: Spec<Vote> = {
  table: "community_votes", label: "vote",
  pk: ["target_type", "target_id", "user_id"], cols: [
    c("target_type", "targetType"), c("target_id", "targetId"),
    c("user_id", "userId"), c("value", "value"),
  ] };
const REPORTS: Spec<Report> = { table: "community_reports", label: "report", pk: ["id"], cols: [
  c("id", "id"), c("reporter_id", "reporterId"), c("target_type", "targetType"),
  c("target_id", "targetId"), c("group_id", "groupId"), c("reason", "reason"),
  c("detail", "detail"), c("status", "status"),
  c("created_at", "createdAt", "ms"), c("decided_by", "decidedBy"),
  c("decided_at", "decidedAt", "msOpt"), c("decision_note", "decisionNote"),
]};
const ACTIONS: Spec<ModerationAction> = {
  table: "community_moderation_actions", label: "moderation action", pk: ["id"], cols: [
    c("id", "id"), c("report_id", "reportId"), c("moderator_id", "moderatorId"),
    c("kind", "kind"), c("target_type", "targetType"), c("target_id", "targetId"),
    c("sanctioned_user_id", "sanctionedUserId"), c("group_id", "groupId"),
    c("note", "note"), c("suspend_until", "suspendUntil", "msOpt"),
    c("created_at", "createdAt", "ms"), c("overturned_at", "overturnedAt", "msOpt"),
    c("overturned_by", "overturnedBy"),
  ] };
const APPEALS: Spec<Appeal> = { table: "community_appeals", label: "appeal", pk: ["id"], cols: [
  c("id", "id"), c("action_id", "actionId"), c("appellant_id", "appellantId"),
  c("grounds", "grounds"), c("status", "status"),
  c("created_at", "createdAt", "ms"), c("decided_by", "decidedBy"),
  c("decided_at", "decidedAt", "msOpt"), c("decision_note", "decisionNote"),
]};
const WARNINGS: Spec<Warning> = { table: "community_warnings", label: "warning", pk: ["id"], cols: [
  c("id", "id"), c("user_id", "userId"), c("moderator_id", "moderatorId"),
  c("note", "note"), c("created_at", "createdAt", "ms"),
]};
const AUDIT: Spec<AuditEntry> = { table: "community_audit_entries", label: "audit entry", pk: ["id"], cols: [
  c("id", "id"), c("group_id", "groupId"), c("actor_id", "actorId"),
  c("action", "action"), c("target_type", "targetType"), c("target_id", "targetId"),
  c("detail", "detail"), c("created_at", "createdAt", "ms"),
]};

function toMs(value: unknown): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value;
  return new Date(value as string).getTime();
}
function fromDb(col: Col, value: any): any {
  switch (col.kind) {
    case "ms": return toMs(value);
    case "msOpt": return value === null || value === undefined ? null : toMs(value);
    case "json": return typeof value === "string" ? JSON.parse(value) : value;
    case "textArray": return [...(value ?? [])];
    default: return value ?? null;
  }
}
function toDb(col: Col, value: any): unknown {
  if (value === undefined || value === null) return null;
  if (col.kind === "ms" || col.kind === "msOpt") return new Date(value).toISOString();
  if (col.kind === "json") return JSON.stringify(value);
  return value;
}
const colList = (spec: Spec<any>) => spec.cols.map((col) => col.db).join(", ");
function toRow<T>(spec: Spec<T>, r: any): T {
  const out: any = {};
  for (const col of spec.cols) out[col.field] = fromDb(col, r[col.db]);
  return out as T;
}
function paramsOf(spec: Spec<any>, row: any): unknown[] {
  return spec.cols.map((col) => toDb(col, row[col.field]));
}
const placeholders = (n: number) =>
  Array.from({ length: n }, (_, i) => `$${i + 1}`).join(",");

function pgCause(err: any): any { return err?.cause ?? err; }
/** Unique backstops (slug, invite code, one owner, one appeal) -> CONFLICT. */
function mapDbError(err: any): DomainError | null {
  if (err instanceof DomainError) return err;
  const cause = pgCause(err);
  if (cause?.code === "23505") {
    return new DomainError("CONFLICT",
      `a record with this identity already exists (${String(cause.constraint ?? "unique")})`,
      "একই পরিচয়ে রেকর্ড ইতিমধ্যে আছে");
  }
  return null;
}

export interface CommunitySnapshot {
  groups: Group[]; memberships: Membership[]; invites: Invite[];
  posts: Post[]; comments: Comment[]; reactions: Reaction[];
  questions: Question[]; answers: Answer[]; votes: Vote[];
  reports: Report[]; moderationActions: ModerationAction[];
  appeals: Appeal[]; warnings: Warning[];
  blocks: { blockerId: string; blockedId: string }[];
  suspensions: { userId: string; untilMs: number }[];
  audit: AuditEntry[];
  contentSnapshots: { actionId: string; body: string }[];
}

export class PostgresCommunityStore {
  private readonly db: PostgresDbPort;

  constructor(db: PostgresDbPort) {
    if (!db || typeof db.query !== "function" || typeof db.transaction !== "function") {
      throw new TypeError(
        "PostgresCommunityStore needs a packages/db adapter ({ query, transaction })");
    }
    this.db = db;
  }

  private async guard<T>(fn: () => Promise<T>): Promise<T> {
    try { return await fn(); }
    catch (err) { throw mapDbError(err) ?? err; }
  }

  /** Insert or replace one record by its primary key; returns the stored row. */
  private async upsert<T>(spec: Spec<T>, row: T, q: PostgresDbPort = this.db): Promise<T> {
    const updates = spec.cols.filter((col) => !spec.pk.includes(col.db))
      .map((col) => `${col.db} = EXCLUDED.${col.db}`).join(", ");
    const { rows } = await this.guard(() => q.query(
      `INSERT INTO ${spec.table} (${colList(spec)}) VALUES (${placeholders(spec.cols.length)}) ` +
        `ON CONFLICT (${spec.pk.join(", ")}) DO UPDATE SET ${updates} ` +
        `RETURNING ${colList(spec)}`,
      paramsOf(spec, row)));
    return toRow(spec, rows[0]);
  }

  private async insertOnly<T>(spec: Spec<T>, row: T): Promise<T> {
    const { rows } = await this.guard(() => this.db.query(
      `INSERT INTO ${spec.table} (${colList(spec)}) VALUES (${placeholders(spec.cols.length)}) ` +
        `RETURNING ${colList(spec)}`,
      paramsOf(spec, row)));
    return toRow(spec, rows[0]);
  }

  private async list<T>(
    spec: Spec<T>, orderBy: string, q: PostgresDbPort = this.db,
  ): Promise<T[]> {
    const { rows } = await this.guard(() => q.query(
      `SELECT ${colList(spec)} FROM ${spec.table} ORDER BY ${orderBy}`));
    return rows.map((r: any) => toRow(spec, r));
  }

  // ---- groups / memberships / invites ----

  saveGroup(group: Group): Promise<Group> { return this.upsert(GROUPS, group); }
  saveMembership(m: Membership): Promise<Membership> { return this.upsert(MEMBERSHIPS, m); }

  async deleteMembership(groupId: string, userId: string): Promise<boolean> {
    const { rows } = await this.guard(() => this.db.query(
      "DELETE FROM community_memberships WHERE group_id = $1 AND user_id = $2 RETURNING user_id",
      [groupId, userId]));
    return rows.length > 0;
  }

  /**
   * Ownership transfer in one transaction: demote the old owner to
   * admin BEFORE promoting the new one (one-owner index is
   * immediate), then point the group at the new owner. False when
   * either membership is missing/not in the expected role — nothing
   * is half-transferred.
   */
  async transferOwnership(
    groupId: string, fromUserId: string, toUserId: string, atMs: number,
  ): Promise<boolean> {
    return this.guard(() => this.db.transaction(async (tx) => {
      const demoted = await tx.query(
        "UPDATE community_memberships SET role = 'admin' " +
          "WHERE group_id = $1 AND user_id = $2 AND role = 'owner' RETURNING user_id",
        [groupId, fromUserId]);
      if (!demoted.rows.length) return false;
      const promoted = await tx.query(
        "UPDATE community_memberships SET role = 'owner' " +
          "WHERE group_id = $1 AND user_id = $2 AND status = 'active' RETURNING user_id",
        [groupId, toUserId]);
      if (!promoted.rows.length) {
        throw new DomainError("NOT_MEMBER",
          "new owner must be an active member", "নতুন মালিককে সক্রিয় সদস্য হতে হবে");
      }
      await tx.query(
        "UPDATE community_groups SET owner_id = $2, updated_at = $3 WHERE id = $1",
        [groupId, toUserId, new Date(atMs).toISOString()]);
      return true;
    }));
  }

  saveInvite(invite: Invite): Promise<Invite> { return this.upsert(INVITES, invite); }

  /**
   * Consume one invite use atomically: only while unrevoked,
   * unexpired and under max_uses. Returns the updated invite, or
   * null when the invite cannot be used (caller maps to
   * INVITE_INVALID without learning which check failed).
   */
  async consumeInvite(inviteId: string, atMs: number): Promise<Invite | null> {
    const { rows } = await this.guard(() => this.db.query(
      "UPDATE community_invites SET used_count = used_count + 1 WHERE id = $1 " +
        "AND revoked_at IS NULL AND expires_at > $2 " +
        "AND (max_uses IS NULL OR used_count < max_uses) " +
        `RETURNING ${colList(INVITES)}`,
      [inviteId, new Date(atMs).toISOString()]));
    return rows.length ? toRow(INVITES, rows[0]) : null;
  }

  // ---- posts / comments / reactions ----

  savePost(post: Post): Promise<Post> { return this.upsert(POSTS, post); }
  saveComment(comment: Comment): Promise<Comment> { return this.upsert(COMMENTS, comment); }
  /** One reaction per user per target: re-reacting replaces the type. */
  setReaction(reaction: Reaction): Promise<Reaction> { return this.upsert(REACTIONS, reaction); }

  async deleteReaction(
    targetType: Reaction["targetType"], targetId: string, userId: string,
  ): Promise<boolean> {
    const { rows } = await this.guard(() => this.db.query(
      "DELETE FROM community_reactions WHERE target_type = $1 AND target_id = $2 " +
        "AND user_id = $3 RETURNING user_id",
      [targetType, targetId, userId]));
    return rows.length > 0;
  }

  // ---- Q&A / votes ----

  saveQuestion(question: Question): Promise<Question> { return this.upsert(QUESTIONS, question); }
  saveAnswer(answer: Answer): Promise<Answer> { return this.upsert(ANSWERS, answer); }
  setVote(vote: Vote): Promise<Vote> { return this.upsert(VOTES, vote); }

  async deleteVote(
    targetType: Vote["targetType"], targetId: string, userId: string,
  ): Promise<boolean> {
    const { rows } = await this.guard(() => this.db.query(
      "DELETE FROM community_votes WHERE target_type = $1 AND target_id = $2 " +
        "AND user_id = $3 RETURNING user_id",
      [targetType, targetId, userId]));
    return rows.length > 0;
  }

  // ---- moderation ----

  /**
   * Insert a report; a duplicate OPEN report from the same reporter
   * on the same target returns the existing open row with
   * created=false (moderation.ts treats it as idempotent), instead
   * of leaking a unique-violation.
   */
  async insertReport(report: Report): Promise<{ report: Report; created: boolean }> {
    return this.guard(() => this.db.transaction(async (tx) => {
      const inserted = await tx.query(
        `INSERT INTO community_reports (${colList(REPORTS)}) ` +
          `VALUES (${placeholders(REPORTS.cols.length)}) ` +
          "ON CONFLICT (reporter_id, target_type, target_id) WHERE status = 'open' " +
          `DO NOTHING RETURNING ${colList(REPORTS)}`,
        paramsOf(REPORTS, report));
      if (inserted.rows.length) {
        return { report: toRow(REPORTS, inserted.rows[0]), created: true };
      }
      const existing = await tx.query(
        `SELECT ${colList(REPORTS)} FROM community_reports ` +
          "WHERE reporter_id = $1 AND target_type = $2 AND target_id = $3 AND status = 'open'",
        [report.reporterId, report.targetType, report.targetId]);
      return { report: toRow(REPORTS, existing.rows[0]), created: false };
    }));
  }

  /** Persist a report decision (dismissed/actioned) or other mutation. */
  saveReport(report: Report): Promise<Report> { return this.upsert(REPORTS, report); }
  saveModerationAction(action: ModerationAction): Promise<ModerationAction> {
    return this.upsert(ACTIONS, action);
  }
  saveAppeal(appeal: Appeal): Promise<Appeal> { return this.upsert(APPEALS, appeal); }
  /** Warnings are immutable history: insert only. */
  insertWarning(warning: Warning): Promise<Warning> { return this.insertOnly(WARNINGS, warning); }

  async setBlock(blockerId: string, blockedId: string, blocked: boolean): Promise<void> {
    if (blocked) {
      await this.guard(() => this.db.query(
        "INSERT INTO community_blocks (blocker_id, blocked_id) VALUES ($1,$2) " +
          "ON CONFLICT (blocker_id, blocked_id) DO NOTHING",
        [blockerId, blockedId]));
    } else {
      await this.guard(() => this.db.query(
        "DELETE FROM community_blocks WHERE blocker_id = $1 AND blocked_id = $2",
        [blockerId, blockedId]));
    }
  }

  /**
   * Community-wide suspension; the latest end-time wins
   * (moderation.ts), so an older sanction never shortens a newer one.
   */
  async setSuspension(userId: string, untilMs: number, atMs: number): Promise<number> {
    const { rows } = await this.guard(() => this.db.query(
      "INSERT INTO community_suspensions (user_id, suspended_until, updated_at) " +
        "VALUES ($1,$2,$3) ON CONFLICT (user_id) DO UPDATE SET " +
        "suspended_until = GREATEST(community_suspensions.suspended_until, EXCLUDED.suspended_until), " +
        "updated_at = EXCLUDED.updated_at RETURNING suspended_until",
      [userId, new Date(untilMs).toISOString(), new Date(atMs).toISOString()]));
    return toMs(rows[0].suspended_until);
  }

  async clearSuspension(userId: string): Promise<boolean> {
    const { rows } = await this.guard(() => this.db.query(
      "DELETE FROM community_suspensions WHERE user_id = $1 RETURNING user_id",
      [userId]));
    return rows.length > 0;
  }

  /** Removed-content body for appeal restore. Moderator-only data. */
  async saveContentSnapshot(actionId: string, body: string): Promise<void> {
    await this.guard(() => this.db.query(
      "INSERT INTO community_content_snapshots (action_id, body) VALUES ($1,$2) " +
        "ON CONFLICT (action_id) DO UPDATE SET body = EXCLUDED.body",
      [actionId, body]));
  }

  async deleteContentSnapshot(actionId: string): Promise<boolean> {
    const { rows } = await this.guard(() => this.db.query(
      "DELETE FROM community_content_snapshots WHERE action_id = $1 RETURNING action_id",
      [actionId]));
    return rows.length > 0;
  }

  /** Audit trail is append-only (0001 trigger refuses UPDATE/DELETE). */
  appendAudit(entry: AuditEntry): Promise<AuditEntry> { return this.insertOnly(AUDIT, entry); }

  // ---- snapshot / hydrate ----

  // ---- kill switch (0003; deny-all RLS, service connection only) ----

  async setKillSwitchFlag(record: KillSwitchRecord): Promise<KillSwitchRecord> {
    await this.guard(() => this.db.query(
      "INSERT INTO community_kill_switch_history " +
        "(flag, value, actor_id, reason, created_at) VALUES ($1,$2,$3,$4,$5)",
      [record.flag, Boolean(record.value), record.by,
        record.reason ?? null, record.at]));
    return { ...record };
  }

  async loadKillSwitchHistory(): Promise<KillSwitchRecord[]> {
    const { rows } = await this.guard(() => this.db.query(
      "SELECT flag, value, actor_id, reason, created_at " +
        "FROM community_kill_switch_history ORDER BY id"));
    return rows.map((r: any) => ({
      flag: r.flag, value: r.value, by: r.actor_id,
      reason: r.reason ?? null,
      at: r.created_at instanceof Date
        ? r.created_at.toISOString() : String(r.created_at),
    }));
  }

  /** KillSwitch with persisted flags replayed (latest per flag wins). */
  async hydrateKillSwitch(): Promise<KillSwitch> {
    const killSwitch = new KillSwitch();
    killSwitch.restoreHistory(await this.loadKillSwitchHistory());
    return killSwitch;
  }

  async loadSnapshot(): Promise<CommunitySnapshot> {
    // One transaction so the snapshot is a single consistent read.
    return this.guard(() => this.db.transaction(async (tx) => {
    // Sequential: one transaction client must not run parallel queries.
    const groups = await this.list(GROUPS, "created_at, id", tx);
    const memberships = await this.list(MEMBERSHIPS, "group_id, joined_at, user_id", tx);
    const invites = await this.list(INVITES, "created_at, id", tx);
    const posts = await this.list(POSTS, "created_at, id", tx);
    const comments = await this.list(COMMENTS, "created_at, id", tx);
    const reactions = await this.list(REACTIONS, "created_at, target_id, user_id", tx);
    const questions = await this.list(QUESTIONS, "created_at, id", tx);
    const answers = await this.list(ANSWERS, "created_at, id", tx);
    const votes = await this.list(VOTES, "target_id, user_id", tx);
    const reports = await this.list(REPORTS, "created_at, id", tx);
    const moderationActions = await this.list(ACTIONS, "created_at, id", tx);
    const appeals = await this.list(APPEALS, "created_at, id", tx);
    const warnings = await this.list(WARNINGS, "created_at, id", tx);
    const audit = await this.list(AUDIT, "created_at, id", tx);
    const blocks = await tx.query(
      "SELECT blocker_id, blocked_id FROM community_blocks ORDER BY blocker_id, blocked_id");
    const suspensions = await tx.query(
      "SELECT user_id, suspended_until FROM community_suspensions ORDER BY user_id");
    const snapshots = await tx.query(
      "SELECT action_id, body FROM community_content_snapshots ORDER BY action_id");
    return {
      groups, memberships, invites, posts, comments, reactions,
      questions, answers, votes, reports, moderationActions, appeals,
      warnings, audit,
      blocks: blocks.rows.map((r: any) => ({ blockerId: r.blocker_id, blockedId: r.blocked_id })),
      suspensions: suspensions.rows.map((r: any) => ({
        userId: r.user_id, untilMs: toMs(r.suspended_until),
      })),
      contentSnapshots: snapshots.rows.map((r: any) => ({ actionId: r.action_id, body: r.body })),
    };
    }));
  }

  /** Load a ready-to-use in-memory CommunityStore for CommunityService. */
  async hydrate(store: CommunityStore = createMemoryStore()): Promise<CommunityStore> {
    const s = await this.loadSnapshot();
    for (const g of s.groups) store.groups.set(g.id, g);
    for (const m of s.memberships) store.memberships.set(`${m.groupId}:${m.userId}`, m);
    for (const i of s.invites) store.invites.set(i.id, i);
    for (const p of s.posts) store.posts.set(p.id, p);
    for (const cm of s.comments) store.comments.set(cm.id, cm);
    for (const r of s.reactions) {
      store.reactions.set(`${r.targetType}:${r.targetId}:${r.userId}`, r);
    }
    for (const q of s.questions) store.questions.set(q.id, q);
    for (const a of s.answers) store.answers.set(a.id, a);
    for (const v of s.votes) store.votes.set(`${v.targetType}:${v.targetId}:${v.userId}`, v);
    for (const r of s.reports) store.reports.set(r.id, r);
    for (const a of s.moderationActions) store.moderationActions.set(a.id, a);
    for (const a of s.appeals) store.appeals.set(a.id, a);
    store.warnings.push(...s.warnings);
    for (const b of s.blocks) store.blocks.add(`${b.blockerId}:${b.blockedId}`);
    for (const x of s.suspensions) store.suspensions.set(x.userId, x.untilMs);
    store.audit.push(...s.audit);
    for (const x of s.contentSnapshots) store.contentSnapshots.set(x.actionId, x.body);
    return store;
  }
}

export function createPostgresCommunityStore(db: PostgresDbPort): PostgresCommunityStore {
  return new PostgresCommunityStore(db);
}

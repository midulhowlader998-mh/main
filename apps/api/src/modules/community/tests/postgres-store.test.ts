import { test } from "node:test";
import assert from "node:assert/strict";
// Real packages/db adapter over a recording fake pool: transaction
// framing and DbError wrapping are genuine, only the server is scripted.
// No live PostgreSQL is claimed.
// @ts-ignore - JS module without types
import { createPostgresAdapter } from "../../../../../../packages/db/src/index.js";
import { PostgresCommunityStore } from "../postgres-store.ts";
import { CommunityService } from "../service.ts";

function fakeStore(script: any[]) {
  const calls: any[] = [];
  const queue = [...script];
  async function query(text: string, params: unknown[] = []) {
    calls.push({ sql: text, params });
    if (["BEGIN", "COMMIT", "ROLLBACK"].includes(text.trim())) {
      return { rows: [], rowCount: 0 };
    }
    const entry = queue.shift();
    assert.ok(entry, `unscripted statement: ${text}`);
    assert.ok(text.includes(entry.match),
      `expected statement containing ${JSON.stringify(entry.match)}, got: ${text}`);
    if (entry.error) throw entry.error;
    return { rows: entry.rows ?? [], rowCount: (entry.rows ?? []).length };
  }
  const pool = {
    query,
    async connect() { return { query, release() {} }; },
    async end() {},
  };
  return { store: new PostgresCommunityStore(createPostgresAdapter({ pool })), calls, queue };
}

const pgError = (code: string, constraint: string) =>
  Object.assign(new Error(`duplicate key ${constraint}`), { code, constraint });

const NOW = Date.parse("2026-12-20T00:00:00.000Z");
const group = {
  id: "grp_1", slug: "study-circle", name: "Study Circle", description: "",
  kind: "group" as const, visibility: "public" as const,
  joinPolicy: "open" as const, commentsEnabled: true, ownerId: "acc_1",
  memberCount: 1, createdAt: NOW, updatedAt: NOW, archivedAt: null,
};
const groupRow = {
  id: "grp_1", slug: "study-circle", name: "Study Circle", description: "",
  kind: "group", visibility: "public", join_policy: "open",
  comments_enabled: true, owner_id: "acc_1", member_count: 1,
  created_at: new Date(NOW), updated_at: new Date(NOW), archived_at: null,
};

test("constructor refuses a missing packages/db adapter", () => {
  assert.throws(() => new PostgresCommunityStore(null as any), TypeError);
  assert.throws(() => new PostgresCommunityStore({} as any), TypeError);
});

test("saveGroup upserts by id and round-trips epoch-ms timestamps", async () => {
  const { store, calls } = fakeStore([
    { match: "INSERT INTO community_groups", rows: [groupRow] },
  ]);
  assert.deepEqual(await store.saveGroup(group), group);
  assert.match(calls[0].sql, /ON CONFLICT \(id\) DO UPDATE/);
  assert.equal(calls[0].params[10], "2026-12-20T00:00:00.000Z");
});

test("slug collision maps to CONFLICT", async () => {
  const { store } = fakeStore([
    { match: "INSERT INTO community_groups",
      error: pgError("23505", "community_groups_slug_key") },
  ]);
  await assert.rejects(store.saveGroup(group),
    (err: any) => err.code === "CONFLICT" && err.httpStatus === 409);
});

test("consumeInvite is conditional on revocation, expiry and max uses", async () => {
  const inviteRow = {
    id: "inv_1", group_id: "grp_1", code: "abc", created_by: "acc_1",
    max_uses: 5, used_count: 1, expires_at: new Date(NOW + 60000),
    revoked_at: null, created_at: new Date(NOW),
  };
  const { store, calls } = fakeStore([
    { match: "UPDATE community_invites SET used_count", rows: [inviteRow] },
    { match: "UPDATE community_invites SET used_count", rows: [] },
  ]);
  const used = await store.consumeInvite("inv_1", NOW);
  assert.equal(used?.usedCount, 1);
  assert.match(calls[0].sql, /revoked_at IS NULL AND expires_at > \$2/);
  assert.match(calls[0].sql, /used_count < max_uses/);
  assert.equal(await store.consumeInvite("inv_1", NOW), null);
});

test("transferOwnership demotes before promoting in one transaction", async () => {
  const { store, calls } = fakeStore([
    { match: "SET role = 'admin'", rows: [{ user_id: "acc_1" }] },
    { match: "SET role = 'owner'", rows: [{ user_id: "acc_2" }] },
    { match: "UPDATE community_groups SET owner_id" },
  ]);
  assert.equal(await store.transferOwnership("grp_1", "acc_1", "acc_2", NOW), true);
  assert.equal(calls[0].sql, "BEGIN");
  assert.equal(calls.at(-1).sql, "COMMIT");
  const demote = calls.findIndex((c) => c.sql.includes("SET role = 'admin'"));
  const promote = calls.findIndex((c) => c.sql.includes("SET role = 'owner'"));
  assert.ok(demote < promote);
});

test("transferOwnership to a non-member rolls back", async () => {
  const { store, calls } = fakeStore([
    { match: "SET role = 'admin'", rows: [{ user_id: "acc_1" }] },
    { match: "SET role = 'owner'", rows: [] },
  ]);
  await assert.rejects(store.transferOwnership("grp_1", "acc_1", "acc_9", NOW),
    (err: any) => err.code === "NOT_MEMBER");
  assert.equal(calls.at(-1).sql, "ROLLBACK");
});

test("duplicate open report returns the existing row, created=false", async () => {
  const report = {
    id: "rep_2", reporterId: "acc_2", targetType: "post" as const,
    targetId: "post_1", groupId: "grp_1", reason: "spam" as const,
    detail: "", status: "open" as const, createdAt: NOW,
    decidedBy: null, decidedAt: null, decisionNote: "",
  };
  const existingRow = {
    id: "rep_1", reporter_id: "acc_2", target_type: "post",
    target_id: "post_1", group_id: "grp_1", reason: "spam", detail: "",
    status: "open", created_at: new Date(NOW), decided_by: null,
    decided_at: null, decision_note: "",
  };
  const { store, calls } = fakeStore([
    { match: "INSERT INTO community_reports", rows: [] },
    { match: "FROM community_reports", rows: [existingRow] },
  ]);
  const out = await store.insertReport(report);
  assert.equal(out.created, false);
  assert.equal(out.report.id, "rep_1");
  assert.match(calls[1].sql, /ON CONFLICT \(reporter_id, target_type, target_id\) WHERE status = 'open'/);
});

test("setSuspension keeps the latest end-time", async () => {
  const { store, calls } = fakeStore([
    { match: "INSERT INTO community_suspensions",
      rows: [{ suspended_until: new Date(NOW + 86400000) }] },
  ]);
  assert.equal(await store.setSuspension("acc_2", NOW + 3600000, NOW),
    NOW + 86400000);
  assert.match(calls[0].sql, /GREATEST\(community_suspensions\.suspended_until/);
});

test("hydrate loads a store the real CommunityService can read", async () => {
  const empty = (match: string) => ({ match, rows: [] });
  const { store, queue } = fakeStore([
    { match: "FROM community_groups", rows: [groupRow] },
    { match: "FROM community_memberships", rows: [{
      group_id: "grp_1", user_id: "acc_1", role: "owner", status: "active",
      joined_at: new Date(NOW), decided_by: null, ban_reason: "",
    }] },
    empty("FROM community_invites"),
    { match: "FROM community_posts", rows: [{
      id: "post_1", group_id: "grp_1", author_id: "acc_1", body: "hello",
      pinned: false, edit_count: 0, comment_count: 0,
      reaction_counts: { like: 2 }, created_at: new Date(NOW),
      updated_at: new Date(NOW), removed_at: null, removed_by: null,
      removal_reason: "",
    }] },
    empty("FROM community_comments"),
    empty("FROM community_reactions"),
    empty("FROM community_questions"),
    empty("FROM community_answers"),
    empty("FROM community_votes"),
    empty("FROM community_reports"),
    empty("FROM community_moderation_actions"),
    empty("FROM community_appeals"),
    empty("FROM community_warnings"),
    empty("FROM community_audit_entries"),
    { match: "FROM community_blocks",
      rows: [{ blocker_id: "acc_1", blocked_id: "acc_9" }] },
    { match: "FROM community_suspensions",
      rows: [{ user_id: "acc_8", suspended_until: new Date(NOW + 1000) }] },
    empty("FROM community_content_snapshots"),
  ]);
  const hydrated = await store.hydrate();
  assert.equal(queue.length, 0);
  const service = new CommunityService({ store: hydrated, now: () => NOW });
  const groups = service.listPublicGroups();
  assert.equal(groups.total, 1);
  assert.equal(groups.items[0].slug, "study-circle");
  assert.equal(service.membershipOf("grp_1", "acc_1")?.role, "owner");
  assert.deepEqual(service.listBlocked("acc_1"), ["acc_9"]);
  assert.equal(service.suspensionUntil("acc_8"), NOW + 1000);
  assert.equal(hydrated.posts.get("post_1")?.reactionCounts.like, 2);
});

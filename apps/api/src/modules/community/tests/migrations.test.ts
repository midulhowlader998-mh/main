import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { REACTION_TYPES, REPORT_REASONS } from "../types.ts";

// Static migration proof: no live PostgreSQL exists in this workspace, so
// these tests pin the SQL to types.ts/store.ts instead of claiming a
// server applied it. Runner-level proof:
// packages/db/tests/apply-proof.test.js.

const up = readFileSync(new URL("../migrations/0001_community.sql", import.meta.url), "utf8");
const down = readFileSync(new URL("../migrations/0001_community.down.sql", import.meta.url), "utf8");
const tablesOf = (sql: string, verb: string) =>
  [...sql.matchAll(new RegExp(`${verb} TABLE (?:IF EXISTS )?([a-z_]+)`, "g"))].map((m) => m[1]);

test("migration shape: wrapper, prefix, down drops exactly what up creates", () => {
  for (const sql of [up, down]) {
    assert.match(sql, /\nBEGIN;\n/);
    assert.match(sql.trimEnd(), /COMMIT;$/);
    assert.doesNotMatch(sql, /CONCURRENTLY|CREATE EXTENSION/);
  }
  const created = tablesOf(up, "CREATE");
  assert.deepEqual(created, [
    "community_groups", "community_memberships", "community_invites",
    "community_posts", "community_comments", "community_reactions",
    "community_questions", "community_answers", "community_votes",
    "community_reports", "community_moderation_actions",
    "community_content_snapshots", "community_appeals",
    "community_warnings", "community_blocks", "community_suspensions",
    "community_audit_entries",
  ]);
  assert.deepEqual(tablesOf(down, "DROP"), [...created].reverse());
  for (const m of up.matchAll(/REFERENCES ([a-z_]+)/g))
    assert.ok(created.includes(m[1]), `foreign reference to ${m[1]}`);
  // No personal-feed surface (owner-cancelled): no follow/share tables.
  assert.doesNotMatch(up, /CREATE TABLE community_(follows|shares|feed)/);
  // Reputation is computed from evidence: no stored balance table.
  assert.doesNotMatch(up, /CREATE TABLE community_reputation/);
});

test("reactions, report reasons and enums equal the code (no drift)", () => {
  for (const type of REACTION_TYPES) assert.ok(up.includes(`'${type}'`), type);
  for (const reason of REPORT_REASONS) assert.ok(up.includes(`'${reason}'`), reason);
  for (const value of [
    "group", "channel", "public", "private", "open", "approval",
    "invite_only", "owner", "admin", "member", "active", "pending",
    "banned", "dismissed", "actioned", "dismiss", "remove_content",
    "warn_user", "suspend_user", "ban_from_group", "upheld", "overturned",
  ]) assert.ok(up.includes(`'${value}'`), value);
});

test("uniqueness, tombstones and append-only audit are in the schema", () => {
  assert.match(up, /PRIMARY KEY \(group_id, user_id\)/);
  assert.match(up, /community_memberships_one_owner/);
  assert.match(up, /UNIQUE \(group_id, code\)/);
  assert.match(up, /used_count <= max_uses/);
  assert.match(up, /PRIMARY KEY \(target_type, target_id, user_id\)/);
  assert.match(up, /value\s+smallint NOT NULL CHECK \(value IN \(1, -1\)\)/);
  assert.match(up, /community_reports_one_open/);
  assert.match(up, /action_id\s+text NOT NULL UNIQUE/);
  assert.match(up, /blocker_id <> blocked_id/);
  assert.match(up, /community_comments_depth/);
  assert.match(up, /community_questions_accepted_answer_fk/);
  assert.match(up, /community_audit_append_only/);
  assert.doesNotMatch(up, /ON DELETE CASCADE/);
});

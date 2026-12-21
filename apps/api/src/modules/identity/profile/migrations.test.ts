import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const up = readFileSync(
  new URL("../migrations/0009_profile_visibility.sql", import.meta.url),
  "utf8");
const down = readFileSync(
  new URL("../migrations/0009_profile_visibility.down.sql", import.meta.url),
  "utf8");

test("0009 adds visibility/version and the three profile tables", () => {
  for (const needle of [
    "bio_visibility", "locale_visibility", "avatar_visibility",
    "version INTEGER NOT NULL DEFAULT 1",
    "identity_profile_name_changes",
    "identity_profile_update_attempts",
    "identity_profile_audit_outbox",
    "profile.admin_viewed",
    "delivered_at",
  ]) {
    assert.ok(up.includes(needle), `missing ${needle}`);
  }
  assert.equal((up.match(/ENABLE ROW LEVEL SECURITY/g) ?? []).length, 3);
  assert.equal((up.match(/FORCE ROW LEVEL SECURITY/g) ?? []).length, 3);
  // No app-role policy: fail closed outside the service connection.
  assert.ok(!up.includes("CREATE POLICY"));
  // Audit stores field names only; no bio/name value columns.
  assert.ok(up.includes("changed_fields"));
  assert.ok(!/audit_outbox[\s\S]*\bbio\b/.test(up.split("identity_profile_audit_outbox")[1] ?? ""));
});

test("0009 down reverses in opposite order", () => {
  const order = [
    "identity_profile_audit_outbox",
    "identity_profile_update_attempts",
    "identity_profile_name_changes",
    "DROP COLUMN IF EXISTS version",
    "DROP COLUMN IF EXISTS avatar_visibility",
    "DROP COLUMN IF EXISTS locale_visibility",
    "DROP COLUMN IF EXISTS bio_visibility",
  ];
  let last = -1;
  for (const needle of order) {
    const at = down.indexOf(needle);
    assert.ok(at > last, `${needle} out of order`);
    last = at;
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DeveloperRegistry } from "../index.js";

const manifest = (version = "1.0.0") => ({
  kind: "plugin", slug: "hello-plugin", name: "Hello",
  description: "demo", version, entry: "index.js",
  permissions: [], networkHosts: [],
});

function registry() {
  const reg = new DeveloperRegistry({ now: () => "2026-12-20T00:00:00.000Z" });
  reg.registerDeveloper({ id: "dev-1", name: "Dev", email: "dev@example.com" });
  return reg;
}

test("publishing off: listing/version/review/publish blocked, yank and reads still work", () => {
  const reg = registry();
  reg.createListing("dev-1", manifest());
  reg.review("hello-plugin", "1.0.0", { reviewerId: "rev-1", decision: "approved" });
  reg.publish("dev-1", "hello-plugin", "1.0.0");
  assert.equal(reg.canInstall("hello-plugin"), true);

  reg.killSwitch.set("publishing", false, { by: "ops-1", reason: "bad release wave" });
  assert.throws(() => reg.submitVersion("dev-1", "hello-plugin", manifest("1.1.0")),
    (err) => err.code === "MODULE_DISABLED");
  assert.throws(() => reg.createListing("dev-1", { ...manifest(), slug: "other" }),
    (err) => err.code === "MODULE_DISABLED");
  // Yank rides module only: a bad published version stays yankable.
  reg.yank("hello-plugin", "1.0.0", { by: "ops-1", reason: "malicious" });
  assert.equal(reg.canInstall("hello-plugin"), false);
  assert.equal(reg.getListing("hello-plugin").currentVersion, null);
});

test("registration off blocks new developers only; module off blocks yank too", () => {
  const reg = registry();
  reg.killSwitch.set("registration", false, { by: "ops-1", reason: "freeze" });
  assert.throws(
    () => reg.registerDeveloper({ id: "dev-2", name: "Two", email: "two@example.com" }),
    (err) => err.code === "MODULE_DISABLED");
  assert.ok(reg.createListing("dev-1", manifest()).slug, "existing devs still publish");

  assert.throws(() => reg.killSwitch.set("module", false, { by: "ops-1" }),
    (err) => err.code === "REASON_REQUIRED");
  assert.throws(() => reg.killSwitch.set("module", false, { reason: "x" }),
    (err) => err.code === "ACTOR_REQUIRED");
  reg.killSwitch.set("module", false, { by: "ops-1", reason: "incident" });
  assert.throws(() => reg.yank("hello-plugin", "1.0.0", { by: "ops-1", reason: "x" }),
    (err) => err.code === "MODULE_DISABLED");
  assert.equal(reg.getListing("hello-plugin").slug, "hello-plugin", "reads stay up");
});

test("migration 0002: additive history, platform classification, down drops only it", () => {
  const up = readFileSync(new URL("../migrations/0002_kill_switch_history.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL("../migrations/0002_kill_switch_history.down.sql", import.meta.url), "utf8");
  assert.match(up, /CREATE TABLE developer_kill_switch_history/);
  assert.match(up, /'module','registration','publishing','apiKeys'/);
    assert.doesNotMatch(up, /ALTER TABLE \w+ (ENABLE|FORCE) ROW LEVEL SECURITY/,
      "platform module: history gains RLS only module-wide (rls-coverage gate)");
  assert.doesNotMatch(up, /CREATE POLICY/);
  assert.match(down, /DROP TABLE IF EXISTS developer_kill_switch_history/);
});

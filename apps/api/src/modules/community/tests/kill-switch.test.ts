import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { DomainError } from "../errors.ts";
import { CommunityService } from "../service.ts";

function harness() {
  let seq = 0;
  const svc = new CommunityService({
    now: () => 1_700_000_000_000,
    newId: () => `id-${++seq}`,
  });
  return svc;
}

function expectDisabled(fn: () => unknown) {
  assert.throws(fn, (err: unknown) =>
    err instanceof DomainError && err.code === "MODULE_DISABLED" &&
    err.httpStatus === 503);
}

describe("community kill switch (Wave 22)", () => {
  it("posting off: create/edit/react blocked, reads and removal still work", () => {
    const svc = harness();
    const g = svc.createGroup("owner-1", { name: "Study Circle" } as never);
    const post = svc.createPost("owner-1", g.id, "hello");
    svc.killSwitch.set("posting", false, { by: "ops-1", reason: "spam wave" });
    expectDisabled(() => svc.createPost("owner-1", g.id, "again"));
    expectDisabled(() => svc.createComment("owner-1", post.id, "c"));
    expectDisabled(() => svc.react("owner-1", "post", post.id, "like"));
    expectDisabled(() => svc.editPost("owner-1", post.id, "edited"));
    // Reads stay available.
    assert.equal(svc.listPosts("owner-1", g.id).total, 1);
    assert.equal(svc.getGroupForViewer(null, g.id).memberCount, 1);
    // Removal rides moderation, not posting: harmful content stays deletable.
    const removed = svc.removePost("owner-1", post.id, "cleanup");
    assert.equal(removed.body, "", "tombstone: body blanked");
    assert.notEqual(removed.removedAt, null);
    // Revive.
    svc.killSwitch.set("posting", true, { by: "ops-1" });
    assert.ok(svc.createPost("owner-1", g.id, "back").id);
  });

  it("groupCreation and qa flags gate only their surface", () => {
    const svc = harness();
    const g = svc.createGroup("owner-1", { name: "QA Group" } as never);
    svc.killSwitch.set("groupCreation", false, { by: "ops-1", reason: "freeze" });
    expectDisabled(() => svc.createGroup("owner-1", { name: "Another" } as never));
    assert.ok(svc.createPost("owner-1", g.id, "still posting").id);
    svc.killSwitch.set("qa", false, { by: "ops-1", reason: "abuse" });
    expectDisabled(() =>
      svc.askQuestion("owner-1", g.id, { title: "t", body: "b" } as never));
    assert.equal(svc.listQuestions("owner-1", g.id).total, 0, "qa reads stay up");
  });

  it("module off blocks every mutation incl. moderation; actor/reason enforced", () => {
    const svc = harness();
    const g = svc.createGroup("owner-1", { name: "Frozen" } as never);
    assert.throws(
      () => svc.killSwitch.set("module", false, { reason: "x" }),
      (err: unknown) => err instanceof DomainError && err.code === "VALIDATION");
    assert.throws(
      () => svc.killSwitch.set("module", false, { by: "ops-1" }),
      (err: unknown) => err instanceof DomainError && err.code === "VALIDATION");
    svc.killSwitch.set("module", false, { by: "ops-1", reason: "incident" });
    expectDisabled(() => svc.joinGroup("user-2", g.id));
    expectDisabled(() => svc.createPost("owner-1", g.id, "x"));
    expectDisabled(() => svc.reportContent("owner-1",
      { targetType: "post", targetId: "p1", reason: "spam" } as never));
    assert.equal(svc.listPublicGroups().total, 1, "reads stay up while frozen");
    assert.equal(svc.killSwitch.history.length, 1);
    assert.equal(svc.killSwitch.history[0].by, "ops-1");
  });

  it("migration 0003: additive history, platform classification, down drops only it", () => {
    const up = readFileSync(
      new URL("../migrations/0003_kill_switch_history.sql", import.meta.url), "utf8");
    const down = readFileSync(
      new URL("../migrations/0003_kill_switch_history.down.sql", import.meta.url), "utf8");
    assert.match(up, /CREATE TABLE community_kill_switch_history/);
    assert.match(up, /'module','groupCreation','posting','qa','moderation'/);
    assert.doesNotMatch(up, /ALTER TABLE \w+ (ENABLE|FORCE) ROW LEVEL SECURITY/,
      "platform module: history gains RLS only module-wide (rls-coverage gate)");
    assert.doesNotMatch(up, /CREATE POLICY/);
    assert.match(down, /DROP TABLE IF EXISTS community_kill_switch_history/);
  });
});

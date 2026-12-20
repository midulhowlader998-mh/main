import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { communityRoutes, dispatchCommunity } from "../routes.ts";
import { CommunityService } from "../service.ts";

function ctx(actorId: string | null, roles: string[] = [], body: Record<string, unknown> = {}, query: Record<string, string> = {}) {
  return { actorId, roles, body, query };
}

describe("community routes", () => {
  it("every route declares a permission", () => {
    const svc = new CommunityService();
    for (const route of communityRoutes(svc)) {
      assert.ok(route.permission.length > 0, `${route.method} ${route.pattern}`);
      assert.ok(route.pattern.startsWith("/api/v1/community/"));
    }
  });

  it("end-to-end: create group, join, post, react, report, moderate, appeal", async () => {
    const svc = new CommunityService();
    const created = await dispatchCommunity(svc, "POST", "/api/v1/community/groups", ctx("owner-1", [], {
      name: "English Practice BD", description: "Practice English together",
    }));
    assert.equal(created.status, 201);
    const group = created.body as { id: string; slug: string };
    assert.equal(group.slug, "english-practice-bd");

    assert.equal((await dispatchCommunity(svc, "POST", `/api/v1/community/groups/${group.id}/join`, ctx("user-2"))).status, 201);
    const postRes = await dispatchCommunity(svc, "POST", `/api/v1/community/groups/${group.id}/posts`,
      ctx("user-2", [], { body: "Hello everyone, I am learning English." }));
    assert.equal(postRes.status, 201);
    const post = postRes.body as { id: string };

    const reaction = await dispatchCommunity(svc, "POST", "/api/v1/community/reactions",
      ctx("owner-1", [], { targetType: "post", targetId: post.id, type: "support" }));
    assert.deepEqual((reaction.body as { counts: unknown }).counts, { support: 1 });

    const report = await dispatchCommunity(svc, "POST", "/api/v1/community/reports",
      ctx("owner-1", [], { targetType: "post", targetId: post.id, reason: "spam" }));
    assert.equal(report.status, 201);

    // a plain member cannot moderate
    assert.equal(
      (await dispatchCommunity(svc, "POST", "/api/v1/community/moderation/actions", ctx("user-2", [], {
        targetType: "post", targetId: post.id, kind: "remove_content", note: "spam",
      }))).status,
      403,
    );
    const action = await dispatchCommunity(svc, "POST", "/api/v1/community/moderation/actions", ctx("owner-1", [], {
      reportId: (report.body as { id: string }).id,
      targetType: "post", targetId: post.id, kind: "remove_content", note: "Spam",
    }));
    assert.equal(action.status, 201);

    const appeal = await dispatchCommunity(svc,
      "POST", `/api/v1/community/moderation/actions/${(action.body as { id: string }).id}/appeal`,
      ctx("user-2", [], { grounds: "It was an introduction post" }));
    assert.equal(appeal.status, 201);

    // same moderator cannot decide; platform moderator can
    assert.equal(
      (await dispatchCommunity(svc, "POST",
        `/api/v1/community/moderation/appeals/${(appeal.body as { id: string }).id}/decide`,
        ctx("owner-1", [], { decision: "overturn", note: "ok" }))).status,
      403,
    );
    const decided = await dispatchCommunity(svc, "POST",
      `/api/v1/community/moderation/appeals/${(appeal.body as { id: string }).id}/decide`,
      ctx("mod-9", ["platform_moderator"], { decision: "overturn", note: "Introduction posts are allowed" }));
    assert.equal(decided.status, 200);
    const posts = await dispatchCommunity(svc, "GET", `/api/v1/community/groups/${group.id}/posts`, ctx(null));
    assert.equal((posts.body as { items: { body: string }[] }).items[0].body, "Hello everyone, I am learning English.");
  });

  it("unauthenticated writes rejected; unknown route 404 bilingual", async () => {
    const svc = new CommunityService();
    assert.equal((await dispatchCommunity(svc, "POST", "/api/v1/community/groups", ctx(null, [], { name: "x" }))).status, 403);
    const missing = await dispatchCommunity(svc, "GET", "/api/v1/community/nope", ctx(null));
    assert.equal(missing.status, 404);
    assert.ok((missing.body as { error: { messageBn: string } }).error.messageBn.length > 0);
  });
});

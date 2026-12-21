/**
 * Steps 61-65 reputation wiring: explanation route privacy,
 * actorRole forwarding on moderate / dispute-transition /
 * kill-switch, and sanction/content_removed reason forwarding.
 * Real ReputationService behind the handlers (no fake success);
 * permission source is an explicit can() map. Live HTTP mounting in
 * platform-wiring is the coordinator's step and is NOT claimed here.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { ReputationService } from "../../modules/reputation/index.js";
import {
  createReputationExplanationWiring, sanitizeExplanation,
  withSystemReason,
} from "../wiring-steps-0061-0065.js";

const MOD = "platform.content.moderate";
const KILL = "platform.kill_switch.toggle";
let seq = 0;
const key = () => `wire61-${++seq}-abcdefgh`;

// mod1 moderates; ops1 also holds the kill-switch (=> actorRole ops).
const can = (id, code) =>
  (id === "mod1" && code === MOD) ||
  (id === "ops1" && (code === MOD || code === KILL));

function setup(deps = {}) {
  const service = new ReputationService({});
  const calls = [];
  for (const method of ["recordEvent", "moderateEvent",
    "transitionDispute", "setEnabled", "getExplanation"]) {
    const original = service[method].bind(service);
    service[method] = (...args) => {
      calls.push({ method, args });
      return original(...args);
    };
  }
  const wiring = createReputationExplanationWiring(
    { reputation: service, can, ...deps });
  const route = (method, path) => {
    const found = wiring.routes.find(
      (r) => r.method === method && r.path === path);
    assert.ok(found, `route ${method} ${path} exists`);
    return found;
  };
  const call = (method, path, ctx) => route(method, path).handler(
    { params: {}, query: {}, body: {}, ...ctx });
  const review = (actorId, subjectId, rating = 5) => service.recordEvent({
    actorId, subjectId, type: "review", context: "commerce", rating,
    referenceId: `order-secret-${++seq}`, idempotencyKey: key(),
  }).entry;
  return { service, wiring, calls, route, call, review };
}
const lastCall = (calls, method) =>
  [...calls].reverse().find((c) => c.method === method);

test("route table: 6 unique routes with exact permissions", () => {
  const { wiring } = setup();
  assert.equal(wiring.routes.length, 6);
  const seen = new Set(wiring.routes.map((r) => `${r.method} ${r.path}`));
  assert.equal(seen.size, 6);
  assert.deepEqual(
    wiring.routes.map((r) => [r.method, r.path, r.permission]),
    [
      ["GET", "/api/v1/reputation/me/explanation", "authenticated"],
      ["GET", "/api/v1/reputation/subjects/:subjectId/explanation", MOD],
      ["POST", "/api/v1/reputation/events", "authenticated"],
      ["POST", "/api/v1/reputation/events/:id/moderate", MOD],
      ["POST", "/api/v1/reputation/disputes/:id/transition", "authenticated"],
      ["POST", "/api/v1/reputation/kill-switch", KILL],
    ]);
  assert.ok(wiring.routes.every((r) => typeof r.handler === "function"));
  // rbac-shaped dep (platform-wiring scope) derives the same roles.
  const viaRbac = createReputationExplanationWiring({
    reputation: new ReputationService({}),
    rbac: { can: (id, code, opts) => {
      assert.equal(opts.tenantId, null);
      return can(id, code);
    } },
  });
  assert.equal(viaRbac.actorRoleFor({ accountId: "ops1" }), "ops");
  assert.equal(viaRbac.actorRoleFor({ accountId: "mod1" }), "moderator");
  assert.equal(viaRbac.actorRoleFor({ accountId: "member1" }), "member");
  assert.throws(() => createReputationExplanationWiring({}), TypeError);
  assert.throws(
    () => createReputationExplanationWiring({ reputation: {} }), TypeError);
});

test("me/explanation: subject only, sanitized, spoofs ignored", async () => {
  const { call, review } = setup();
  review("reviewer-secret", "subject1", 1);
  review("fan1", "subject1", 5);
  const res = await call("GET", "/api/v1/reputation/me/explanation", {
    accountId: "subject1",
    // Spoofs: another subject + privileged viewer role must not read.
    query: { subjectId: "fan1", viewerId: "ops1", viewerRole: "ops",
      actorRole: "ops" },
  });
  assert.equal(res.status, 200);
  const { explanation, presentation } = res.body;
  assert.equal(explanation.subjectId, "subject1");
  assert.equal(explanation.rows.length, 2);
  assert.equal(explanation.totals.matches, true);
  assert.ok(explanation.rows.every((r) => r.actorRef?.startsWith("actor-")));
  const json = JSON.stringify(res.body);
  for (const leak of ["reviewer-secret", "order-secret", "actorId",
    "referenceId", "metadata"])
    assert.ok(!json.includes(leak), `no leak of ${leak}`);
  assert.equal(presentation.locale, "bn");
  assert.equal(presentation.rows.length, 2);
  // Unauthenticated and bad query fail honestly.
  await assert.rejects(
    call("GET", "/api/v1/reputation/me/explanation", {}),
    (err) => err.status === 401);
  await assert.rejects(
    call("GET", "/api/v1/reputation/me/explanation",
      { accountId: "subject1", query: { locale: "fr" } }),
    (err) => err.status === 400 && err.code === "INVALID_QUERY");
  await assert.rejects(
    call("GET", "/api/v1/reputation/me/explanation",
      { accountId: "subject1", query: { context: "nope" } }),
    (err) => err.status === 400);
});

test("subjects/:id/explanation: ops/moderator only, still sanitized", async () => {
  const { call, review } = setup();
  review("reviewer-secret", "subject1", 2);
  const path = "/api/v1/reputation/subjects/:subjectId/explanation";
  const params = { subjectId: "subject1" };
  await assert.rejects(
    call("GET", path, { accountId: "member2", params }),
    (err) => err.status === 403);
  await assert.rejects(call("GET", path, { params }),
    (err) => err.status === 401);
  for (const accountId of ["mod1", "ops1"]) {
    const res = await call("GET", path,
      { accountId, params, query: { locale: "en" } });
    assert.equal(res.status, 200);
    assert.equal(res.body.explanation.subjectId, "subject1");
    assert.equal(res.body.presentation.locale, "en");
    const json = JSON.stringify(res.body);
    assert.ok(!json.includes("reviewer-secret"));
    assert.ok(!json.includes("order-secret"));
    assert.ok(!json.includes('"actorId"') && !json.includes("metadata"));
  }
  // Opt-in adjudication view exposes actor/reference to ops route
  // only, metadata still never; /me stays sanitized regardless.
  const opted = setup({ exposeActorToOps: true });
  opted.review("reviewer-secret", "subject1", 2);
  const opsView = await opted.call("GET", path,
    { accountId: "ops1", params });
  assert.ok(JSON.stringify(opsView.body).includes("reviewer-secret"));
  assert.ok(!JSON.stringify(opsView.body).includes("metadata"));
  const meView = await opted.call(
    "GET", "/api/v1/reputation/me/explanation", { accountId: "subject1" });
  assert.ok(!JSON.stringify(meView.body).includes("reviewer-secret"));
});

test("events: sanction/content_removed reason required + forwarded", async () => {
  const { call, calls } = setup();
  const post = (accountId, body) =>
    call("POST", "/api/v1/reputation/events", { accountId, body });
  // Member cannot record system events at all.
  await assert.rejects(post("member2", {
    subjectId: "subject1", type: "sanction", idempotencyKey: key(),
    reason: "repeated abuse reports",
  }), (err) => err.status === 403);
  // Moderator without / with a meaningless / over-long reason: 400,
  // nothing written (no fake sanction).
  for (const reason of [undefined, "bad", "x".repeat(201)]) {
    await assert.rejects(post("mod1", {
      subjectId: "subject1", type: "sanction", idempotencyKey: key(),
      ...(reason === undefined ? {} : { reason }),
    }), (err) => err.status === 400 && err.code === "INVALID_EVENT");
  }
  // Body reason forwards into metadata.reason; actor/createdAt spoofs
  // are dropped; actorRole is the derived moderator role.
  const sanction = await post("mod1", {
    subjectId: "subject1", type: "sanction", idempotencyKey: key(),
    reason: "  repeated abuse reports verified  ",
    actorId: "subject1", actorRole: "ops",
    createdAt: "2020-01-01T00:00:00.000Z",
  });
  assert.equal(sanction.status, 201);
  assert.equal(sanction.body.entry.actorId, "mod1");
  assert.equal(sanction.body.entry.metadata.reason,
    "repeated abuse reports verified");
  assert.ok(Date.parse(sanction.body.entry.createdAt) >
    Date.parse("2025-01-01"));
  assert.equal(lastCall(calls, "recordEvent").args[1].actorRole, "moderator");
  // The subject now reads the stated reason, not reasonMissing.
  const mine = await call("GET", "/api/v1/reputation/me/explanation",
    { accountId: "subject1" });
  const row = mine.body.explanation.rows.find((r) => r.type === "sanction");
  assert.equal(row.systemReason, "repeated abuse reports verified");
  assert.equal(row.reasonMissing, false);
  // metadata.reason form forwards too (content_removed).
  const removed = await post("ops1", {
    subjectId: "subject1", type: "content_removed",
    idempotencyKey: key(),
    metadata: { reason: "spam links in listing" },
  });
  assert.equal(removed.status, 201);
  assert.equal(removed.body.entry.metadata.reason, "spam links in listing");
  assert.equal(lastCall(calls, "recordEvent").args[1].actorRole, "ops");
  // Peer events: body reason is NOT written into the permanent ledger.
  const peer = await post("reviewer1", {
    subjectId: "subject1", type: "review", rating: 4,
    referenceId: "order-9", idempotencyKey: key(),
    reason: "defamatory free text must not be stored",
  });
  assert.equal(peer.status, 201);
  assert.equal(peer.body.entry.metadata, undefined);
  assert.equal(lastCall(calls, "recordEvent").args[1].actorRole, "member");
});

test("moderate: actorRole forwarded, member re-checked to 403", async () => {
  const { call, calls, review } = setup();
  review("user-a", "user-b", 5);
  const flagged = review("user-b", "user-a", 5); // reciprocal -> flagged
  assert.equal(flagged.disposition, "flagged");
  const path = "/api/v1/reputation/events/:id/moderate";
  const params = { id: flagged.id };
  await assert.rejects(call("POST", path, {
    accountId: "member2", params, body: { decision: "clear" },
  }), (err) => err.status === 403);
  const res = await call("POST", path, {
    accountId: "mod1", params,
    body: { decision: "clear", actorRole: "member" }, // spoof ignored
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.type, "event_cleared");
  assert.equal(lastCall(calls, "moderateEvent").args[1].actorRole,
    "moderator");
  assert.equal(lastCall(calls, "moderateEvent").args[1].by, "mod1");
});

test("dispute transition: actorRole forwarded, gates preserved", async () => {
  const { service, call, calls, review } = setup();
  const bad = review("critic1", "subject1", 1);
  const dispute = service.openDispute(bad.id, {
    openedBy: "subject1", reason: "this order never happened",
  });
  const path = "/api/v1/reputation/disputes/:id/transition";
  const params = { id: dispute.id };
  // Non-party sees the same 404 as a missing dispute.
  await assert.rejects(call("POST", path, {
    accountId: "member2", params, body: { to: "withdrawn" },
  }), (err) => err.status === 404);
  // Subject cannot decide their own dispute.
  await assert.rejects(call("POST", path, {
    accountId: "subject1", params,
    body: { to: "upheld", reason: "deciding for myself" },
  }), (err) => err.status === 403);
  const review1 = await call("POST", path, {
    accountId: "mod1", params, body: { to: "under_review" },
  });
  assert.equal(review1.status, 200);
  assert.equal(lastCall(calls, "transitionDispute").args[2].actorRole,
    "moderator");
  const decided = await call("POST", path, {
    accountId: "mod1", params,
    body: { to: "upheld", reason: "no such order exists" },
  });
  assert.equal(decided.status, 200);
  assert.equal(decided.body.state, "upheld");
  assert.equal(lastCall(calls, "transitionDispute").args[2].actorRole,
    "moderator");
});

test("kill-switch: ops actorRole only; moderator honestly rejected", async () => {
  const { call, calls, review } = setup();
  review("fan1", "subject1", 5);
  const path = "/api/v1/reputation/kill-switch";
  await assert.rejects(call("POST", path, {
    accountId: "ops1", body: { enabled: "no" },
  }), (err) => err.status === 400 && err.code === "INVALID_FIELD");
  // Moderator (no kill permission) derives actorRole "moderator",
  // which the service rejects — no fake ops pass.
  await assert.rejects(call("POST", path, {
    accountId: "mod1", body: { enabled: false, reason: "maintenance" },
  }), (err) => err.status === 403);
  assert.equal(lastCall(calls, "setEnabled").args[1].actorRole, "moderator");
  const off = await call("POST", path, {
    accountId: "ops1", body: { enabled: false, reason: "maintenance" },
  });
  assert.equal(off.status, 200);
  assert.equal(off.body.enabled, false);
  assert.equal(lastCall(calls, "setEnabled").args[1].actorRole, "ops");
  // Reads keep working while writes are honestly blocked (503).
  const mine = await call("GET", "/api/v1/reputation/me/explanation",
    { accountId: "subject1" });
  assert.equal(mine.status, 200);
  await assert.rejects(call("POST", "/api/v1/reputation/events", {
    accountId: "fan2",
    body: { subjectId: "subject1", type: "review", rating: 5,
      referenceId: "order-10", idempotencyKey: key() },
  }), (err) => err.status === 503 && err.code === "MODULE_DISABLED");
  const on = await call("POST", path, {
    accountId: "ops1", body: { enabled: true },
  });
  assert.equal(on.body.enabled, true);
});

test("helpers: sanitize + withSystemReason units", () => {
  const dirty = { rows: [{ actorId: "a1", referenceId: "r1",
    actorRef: "actor-abc", metadata: { reason: "x" },
    nested: { actorId: "a2", keep: 1 } }] };
  assert.deepEqual(sanitizeExplanation(dirty),
    { rows: [{ actorRef: "actor-abc", nested: { keep: 1 } }] });
  assert.deepEqual(
    sanitizeExplanation(dirty, { exposeActor: true }).rows[0].actorId, "a1");
  assert.equal(
    sanitizeExplanation(dirty, { exposeActor: true }).rows[0].metadata,
    undefined);
  // Non-reason types pass through untouched (same object).
  const peer = { type: "review" };
  assert.equal(withSystemReason(peer, { reason: "whatever text" }), peer);
  assert.throws(
    () => withSystemReason({ type: "sanction" }, {}),
    (err) => err.code === "INVALID_EVENT");
  const merged = withSystemReason(
    { type: "content_removed", metadata: { source: "report" } },
    { reason: "spam links in listing" });
  assert.deepEqual(merged.metadata,
    { source: "report", reason: "spam links in listing" });
});

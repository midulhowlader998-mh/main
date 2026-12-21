import { test } from "node:test";
import assert from "node:assert/strict";
import { ReputationLinkService } from "../service.js";
import { createReputationLinkRoutes } from "../routes.js";

const clock = Date.parse("2026-01-15T00:00:00.000Z");
const now = () => clock;
const sys = { tenantId: "t1", userId: "svc-1", role: "reputation_service" };
const mod = { tenantId: "t1", userId: "mod-1", role: "moderator" };
const creator = { tenantId: "t1", userId: "creator-1", role: "creator" };
const guest = { tenantId: "t1", userId: "guest-1", role: "guest" };
const other = (actor) => ({ ...actor, tenantId: "t2" });

function make() {
  const sources = new Map();
  let n = 0;
  const addSource = (over = {}) => {
    n += 1;
    const ref = `ref-${n}`;
    sources.set(ref, {
      sourceId: `src-${n}`, subjectId: "creator-1",
      counterpartId: `client-${n}`, status: "verified",
      occurredAt: new Date(clock).toISOString(), ...over,
    });
    return ref;
  };
  const service = new ReputationLinkService({
    now,
    sourcePort: { verify: async ({ tenantId, sourceRef }) => {
      const r = sources.get(sourceRef);
      return r && tenantId === "t1" ? r : null;
    } },
    slugPort: { resolveSlug: async ({ tenantId, slug }) =>
      tenantId === "t1" && slug === "creator-one"
        ? { subjectId: "creator-1" } : null },
  });
  let k = 0;
  const ingest = (type, over = {}, actor = sys) => {
    k += 1;
    return service.ingestEvent(actor, {
      sourceType: type, sourceRef: addSource(over),
      idempotencyKey: `key-${k}-abcdefgh`,
    });
  };
  return { service, ingest, addSource };
}
const code = (p, expected) =>
  assert.rejects(p, (e) => e.code === expected);
const throwsCode = (fn, expected) =>
  assert.throws(fn, (e) => e.code === expected);

test("ভাড়াটে বিচ্ছিন্নতা: অন্য tenant-এ পড়া, আপিল, মডারেশন, audit বন্ধ", async () => {
  const { service, ingest } = make();
  const e = await ingest("dispute_lost");
  await ingest("work_completed", { counterpartId: "client-x" });
  await ingest("work_completed", { counterpartId: "client-x" });
  const flagged = await ingest("work_completed",
    { counterpartId: "client-x" });
  await code(service.getPublicSummary(other(guest), "creator-one"),
    "NOT_FOUND");
  assert.equal(
    service.getSubjectDetail(other(creator), "creator-1").eventCount, 0);
  throwsCode(() => service.appealEvent(other(creator), e.id, {
    reason: "অন্য tenant থেকে আপিলের চেষ্টা",
  }), "NOT_FOUND");
  throwsCode(() => service.moderateFlag(other(mod), flagged.id,
    { decision: "clear" }), "NOT_FOUND");
  assert.equal(service.listFlagged(other(mod)).events.length, 0);
  assert.equal(service.listAudit(other(mod)).audit.length, 0);
  assert.deepEqual(service.verifyChain(other(mod)),
    { ok: true, events: 0 });
  const cmp = service.compareSubjects(
    { tenantId: "t2", userId: "client-1", role: "client" },
    ["creator-1"]);
  assert.equal(cmp.subjects[0].score, null);
  assert.equal(service.getMyDetail(creator).eventCount, 3);
});

test("প্রকাশ্য ও নিজের view-তে পক্ষ/উৎসের পরিচয় নেই", async () => {
  const { service, ingest } = make();
  await ingest("review_received", { rating: 1 });
  const pub = await service.getPublicSummary(guest, "creator-one");
  const detail = service.getMyDetail(creator);
  for (const view of [pub, detail]) {
    const text = JSON.stringify(view);
    assert.ok(!text.includes("client-1"));
    assert.ok(!text.includes("src-1"));
    assert.ok(!text.includes("counterpartId"));
    assert.ok(!text.includes("sourceId"));
  }
  assert.ok(detail.events[0].counterpartRef.length === 12);
  throwsCode(() => service.getSubjectDetail(
    { tenantId: "t1", userId: "client-1", role: "client" },
    "creator-1"), "NOT_FOUND");
});

test("জাল প্রমাণ: tenant/ধরন না মিললে ও ভবিষ্যৎ ঘটনা বাতিল", async () => {
  const { service, ingest } = make();
  await code(ingest("work_completed", { tenantId: "t2" }),
    "SOURCE_NOT_VERIFIED");
  await code(ingest("work_completed", { outcome: "dispute_won" }),
    "SOURCE_NOT_VERIFIED");
  await code(ingest("work_completed", {
    occurredAt: new Date(clock + 86_400_000).toISOString(),
  }), "SOURCE_NOT_VERIFIED");
  await code(ingest("review_received", { rating: 9 }),
    "SOURCE_NOT_VERIFIED");
  await code(ingest("work_completed", { rating: 5 }),
    "SOURCE_NOT_VERIFIED");
  await code(ingest("work_completed", { counterpartId: null }),
    "SOURCE_NOT_VERIFIED");
  assert.equal(service.getMyDetail(creator).eventCount, 0);
});

test("ছদ্ম জাল: একই জোড়া ও পারস্পরিক ঘটনা নম্বরে ঢোকে না", async () => {
  const { service, ingest } = make();
  for (let i = 0; i < 6; i += 1)
    await ingest("review_received",
      { counterpartId: "sock-1", rating: 5 });
  const detail = service.getMyDetail(creator);
  assert.equal(detail.eventCount, 2);
  assert.equal(detail.events.filter(
    (e) => e.status === "flagged").length, 4);
  assert.ok(detail.score < 560, `score ${detail.score}`);
});

test("বিচারকের সংঘাত: পক্ষ ও বিষয় মডারেটর সেজেও বিচার নয়", async () => {
  const { service, ingest } = make();
  const e = await ingest("dispute_lost",
    { counterpartId: "client-7" });
  const appeal = service.appealEvent(creator, e.id, {
    reason: "এই সিদ্ধান্ত ভুল বলে আপিল করছি",
  });
  for (const judge of [
    { tenantId: "t1", userId: "creator-1", role: "moderator" },
    { tenantId: "t1", userId: "client-7", role: "moderator" },
    { tenantId: "t1", userId: "client-1", role: "client" },
  ]) {
    throwsCode(() => service.decideAppeal(judge, appeal.id, {
      decision: "reject", reason: "নিজের ঘটনার বিচার করতে চাই",
    }), judge.role === "client" ? "FORBIDDEN" : "CONFLICT_OF_INTEREST");
  }
  assert.equal(service.listAppeals(mod).appeals.length, 1);
});

test("ভূমিকা spoof: payload-এর role/tenant গ্রহণ হয় না", async () => {
  const { service, addSource } = make();
  const handle = createReputationLinkRoutes(service);
  const res = await handle({
    method: "POST", path: "/api/reputation/events", actor: creator,
    body: {
      sourceType: "work_completed", sourceRef: addSource(),
      idempotencyKey: "key-12345678",
      role: "ops", tenantId: "t2", score: 1000,
    },
  });
  assert.equal(res.status, 422);
  assert.ok(res.body.error.message.bn);
  assert.ok(res.body.error.message.en);
  assert.equal(service.getMyDetail(creator).eventCount, 0);
  const noActor = await handle({
    method: "GET", path: "/api/reputation/me", actor: null,
  });
  assert.equal(noActor.status, 401);
});

test("ত্রুটিতে bn+en বার্তা, সারির তথ্য নয়", async () => {
  const { service, ingest } = make();
  const e = await ingest("dispute_lost");
  try {
    service.appealEvent(creator, e.id, { reason: "ছোট" });
    assert.fail("should throw");
  } catch (err) {
    assert.equal(err.code, "REASON_REQUIRED");
    assert.ok(err.messages.bn && err.messages.en);
    assert.ok(!err.messages.en.includes(e.id));
    assert.ok(!err.messages.bn.includes("creator-1"));
  }
});

test("হার-সীমা: mutation বন্যা আটকায়, অবস্থা অসংগত নয়", async () => {
  const { service, ingest } = make();
  const e = await ingest("dispute_lost");
  let limited = false;
  for (let i = 0; i < 300 && !limited; i += 1) {
    try {
      service.appealEvent(creator, e.id, { reason: "x" });
    } catch (err) {
      if (err.code === "RATE_LIMITED") limited = true;
    }
  }
  assert.equal(limited, true);
  assert.equal(service.getMyDetail(creator).eventCount, 1);
});

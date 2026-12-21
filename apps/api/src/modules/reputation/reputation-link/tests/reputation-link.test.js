import { test } from "node:test";
import assert from "node:assert/strict";
import { ReputationLinkService } from "../service.js";
import { createReputationLinkRoutes } from "../routes.js";
import { screenForSummary, screenForMyDetail } from "../screen.js";

const DAY = 86_400_000;
let clock = Date.parse("2026-01-15T00:00:00.000Z");
const now = () => clock;
const sys = { tenantId: "t1", userId: "svc-1", role: "reputation_service" };
const ops = { tenantId: "t1", userId: "ops-1", role: "ops" };
const mod = { tenantId: "t1", userId: "mod-1", role: "moderator" };
const mod2 = { tenantId: "t1", userId: "mod-2", role: "moderator" };
const creator = { tenantId: "t1", userId: "creator-1", role: "creator" };
const guest = { tenantId: "t1", userId: "guest-1", role: "guest" };
const client = { tenantId: "t1", userId: "client-1", role: "client" };

function make({ withPorts = true, auditSink = null } = {}) {
  clock = Date.parse("2026-01-15T00:00:00.000Z");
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
    now, auditSink,
    sourcePort: withPorts
      ? { verify: async ({ sourceRef }) => sources.get(sourceRef) ?? null }
      : null,
    slugPort: withPorts ? {
      resolveSlug: async ({ slug }) =>
        slug === "creator-one" ? { subjectId: "creator-1" } : null,
    } : null,
  });
  let k = 0;
  const ingest = (type, over = {}, actor = sys) => {
    const ref = addSource(over);
    k += 1;
    return service.ingestEvent(actor, {
      sourceType: type, sourceRef: ref,
      idempotencyKey: `key-${k}-abcdefgh`,
    });
  };
  return { service, sources, addSource, ingest };
}
const code = (p, expected) =>
  assert.rejects(p, (e) => e.code === expected);
const throwsCode = (fn, expected) =>
  assert.throws(fn, (e) => e.code === expected);

test("সফল পথ: যাচাই করা ঘটনা থেকে নম্বর, সম্পন্ন কাজ ও ব্যাখ্যা মেলে", async () => {
  const { service, ingest } = make();
  await ingest("work_completed");
  await ingest("review_received", { rating: 5 });
  await ingest("delivery_on_time");
  const pub = await service.getPublicSummary(guest, "creator-one");
  assert.equal(pub.state, "scored");
  assert.ok(pub.score > 500 && pub.score < 650);
  assert.equal(pub.completedWorkCount, 1);
  assert.equal(pub.reviewCount, 1);
  assert.equal(pub.averageRating, 5);
  assert.equal(pub.eventCount, 3);
  const detail = service.getMyDetail(creator);
  assert.equal(detail.totals.matches, true);
  assert.equal(detail.events.length, 3);
  assert.ok(detail.events.every((e) => e.label.bn && e.label.en));
  assert.ok(!JSON.stringify(pub).includes("client-"));
  assert.ok(!JSON.stringify(detail).includes("src-"));
});

test("ঘটনা শূন্য হলে নম্বর null ও নতুন অবস্থা, ভুয়া নম্বর নয়", async () => {
  const { service } = make();
  const pub = await service.getPublicSummary(guest, "creator-one");
  assert.equal(pub.score, null);
  assert.equal(pub.state, "new");
  assert.equal(pub.tier, "new");
  assert.equal(pub.averageRating, null);
  assert.equal(pub.rankSignal, null);
  assert.match(screenForSummary(pub, "bn"), /নম্বর নেই/);
  assert.match(screenForSummary(pub, "en"), /no score/);
});

test("উৎস-পোর্ট না থাকলে সৎ 503, ঘটনা জমা হয় না", async () => {
  const { service } = make({ withPorts: false });
  await code(service.ingestEvent(sys, {
    sourceType: "work_completed", sourceRef: "ref-1",
    idempotencyKey: "key-12345678",
  }), "SOURCE_VERIFICATION_UNAVAILABLE");
  await code(service.getPublicSummary(guest, "creator-one"),
    "SOURCE_VERIFICATION_UNAVAILABLE");
});

test("উৎস ছাড়া, অযাচাইকৃত বা ভুল ধরনের ঘটনা বাতিল", async () => {
  const { service, sources, addSource } = make();
  await code(service.ingestEvent(sys, {
    sourceType: "work_completed", sourceRef: "nope",
    idempotencyKey: "key-12345678",
  }), "SOURCE_NOT_VERIFIED");
  const ref = addSource({ status: "pending" });
  await code(service.ingestEvent(sys, {
    sourceType: "work_completed", sourceRef: ref,
    idempotencyKey: "key-87654321",
  }), "SOURCE_NOT_VERIFIED");
  const ref2 = addSource({ sourceType: "dispute_lost" });
  await code(service.ingestEvent(sys, {
    sourceType: "work_completed", sourceRef: ref2,
    idempotencyKey: "key-11112222",
  }), "SOURCE_NOT_VERIFIED");
  assert.equal(sources.size, 2);
  assert.equal(service.getMyDetail(creator).eventCount, 0);
});

test("নিজের কাজে নিজের সুনাম ও পক্ষের নিজে জমা বাতিল", async () => {
  const { service, ingest } = make();
  await code(ingest("work_completed",
    { counterpartId: "creator-1" }), "SELF_EVENT_FORBIDDEN");
  await code(ingest("work_completed", {},
    { tenantId: "t1", userId: "creator-1", role: "ops" }),
  "CONFLICT_OF_INTEREST");
  await code(ingest("work_completed", {}, creator), "FORBIDDEN");
  await code(ingest("work_completed", {}, guest), "FORBIDDEN");
});

test("payload-এ নম্বর, ওজন, বিষয় বা তারকা দাবি বাতিল", async () => {
  const { service, addSource } = make();
  for (const fake of [{ score: 999 }, { weight: 50 },
    { subjectId: "creator-1" }, { rating: 5 }, { verified: true },
    { tier: "exemplary" }]) {
    const ref = addSource();
    await code(service.ingestEvent(sys, {
      sourceType: "work_completed", sourceRef: ref,
      idempotencyKey: `key-${Math.random()}abcdefgh`, ...fake,
    }), "VALIDATION");
  }
  assert.equal(service.getMyDetail(creator).eventCount, 0);
});

test("এক উৎসে এক ঘটনা; idempotency replay ও সংঘর্ষ", async () => {
  const { service, addSource } = make();
  const ref = addSource();
  const first = await service.ingestEvent(sys, {
    sourceType: "work_completed", sourceRef: ref,
    idempotencyKey: "key-12345678",
  });
  const replay = await service.ingestEvent(sys, {
    sourceType: "work_completed", sourceRef: ref,
    idempotencyKey: "key-12345678",
  });
  assert.equal(replay.duplicate, true);
  assert.equal(replay.id, first.id);
  await code(service.ingestEvent(sys, {
    sourceType: "work_completed", sourceRef: ref,
    idempotencyKey: "key-99999999",
  }), "DUPLICATE_SOURCE");
  await code(service.ingestEvent(sys, {
    sourceType: "delivery_on_time", sourceRef: ref,
    idempotencyKey: "key-12345678",
  }), "IDEMPOTENCY_CONFLICT");
  assert.equal(service.getMyDetail(creator).eventCount, 1);
});

test("অল্প ঘটনায় চরম নম্বর নয়; একটি খারাপ ঘটনায় সব শেষ নয়", async () => {
  const { service, ingest } = make();
  await ingest("review_received", { rating: 5 });
  let pub = await service.getPublicSummary(guest, "creator-one");
  assert.ok(pub.score > 500 && pub.score < 560, `score ${pub.score}`);
  const second = make();
  await second.ingest("dispute_lost");
  pub = await second.service.getPublicSummary(guest, "creator-one");
  assert.ok(pub.score < 500 && pub.score > 400, `score ${pub.score}`);
  assert.notEqual(pub.tier, "at_risk");
});

test("decay: পুরোনো ঘটনার ওজন কমে, ব্যাখ্যায় দেখায়", async () => {
  const { service, ingest } = make();
  await ingest("work_completed", {
    occurredAt: new Date(clock - 180 * DAY).toISOString(),
  });
  const detail = service.getMyDetail(creator);
  assert.equal(detail.events[0].decay, 0.5);
  const fresh = make();
  await fresh.ingest("work_completed");
  assert.ok(detail.score
    < fresh.service.getMyDetail(creator).score);
});

test("একই জোড়ার বারবার ঘটনা চিহ্নিত, গণনায় নয়; মডারেটর ছাড়লে গণনা", async () => {
  const { service, ingest } = make();
  await ingest("work_completed", { counterpartId: "client-x" });
  await ingest("work_completed", { counterpartId: "client-x" });
  const third = await ingest("work_completed",
    { counterpartId: "client-x" });
  assert.equal(third.status, "flagged");
  assert.ok(third.flags.includes("pair_repeat"));
  assert.equal(service.getMyDetail(creator).eventCount, 2);
  assert.equal(service.listFlagged(mod).events.length, 1);
  service.moderateFlag(mod, third.id, { decision: "clear" });
  assert.equal(service.getMyDetail(creator).eventCount, 3);
  throwsCode(() => service.moderateFlag(mod, third.id,
    { decision: "clear" }), "INVALID_TRANSITION");
});

test("পারস্পরিক প্রশংসা ও burst চিহ্নিত হয়", async () => {
  const { service, ingest } = make();
  await ingest("review_received", {
    subjectId: "client-9", counterpartId: "creator-1", rating: 5,
  });
  const back = await ingest("review_received", {
    counterpartId: "client-9", rating: 5,
  });
  assert.equal(back.status, "flagged");
  assert.ok(back.flags.includes("reciprocal"));
  const burst = make();
  for (let i = 0; i < 5; i += 1)
    await burst.ingest("delivery_on_time");
  const sixth = await burst.ingest("delivery_on_time");
  assert.equal(sixth.status, "flagged");
  assert.ok(sixth.flags.includes("burst"));
});

test("আপিলে ঘটনা স্থগিত, মানলে বাতিল, খারিজে ফেরত ও চূড়ান্ত আপিল", async () => {
  const { service, ingest } = make();
  const bad = await ingest("dispute_lost");
  await ingest("work_completed");
  const before = service.getMyDetail(creator).score;
  const appeal = service.appealEvent(creator, bad.id, {
    reason: "বিরোধের সিদ্ধান্ত পরে আমার পক্ষে বদলেছে",
  });
  assert.equal(service.getMyDetail(creator).eventCount, 1);
  assert.ok(service.getMyDetail(creator).score > before);
  throwsCode(() => service.appealEvent(creator, bad.id, {
    reason: "আবার একই ঘটনায় আপিল করতে চাই",
  }), "INVALID_TRANSITION");
  service.decideAppeal(mod, appeal.id, {
    decision: "reject", reason: "প্রমাণে সিদ্ধান্ত ঠিক আছে বলে মনে হয়",
  });
  assert.equal(service.getMyDetail(creator).eventCount, 2);
  const final = service.finalAppeal(creator, appeal.id, {
    reason: "নতুন প্রমাণসহ চূড়ান্ত আপিল করছি",
  });
  assert.equal(final.status, "final_open");
  assert.equal(service.getMyDetail(creator).eventCount, 1);
  throwsCode(() => service.decideAppeal(mod, appeal.id, {
    decision: "uphold", reason: "নতুন প্রমাণে ঘটনাটি বাতিলযোগ্য",
  }), "CONFLICT_OF_INTEREST");
  service.decideAppeal(mod2, appeal.id, {
    decision: "uphold", reason: "নতুন প্রমাণে ঘটনাটি বাতিলযোগ্য",
  });
  const detail = service.getMyDetail(creator);
  assert.equal(detail.eventCount, 1);
  assert.equal(detail.events[0].status, "overturned");
});

test("আপিলের সময় পেরোলে ও অন্যের ঘটনায় আপিল বাতিল", async () => {
  const { service, ingest } = make();
  const e = await ingest("dispute_lost");
  throwsCode(() => service.appealEvent(client, e.id, {
    reason: "অন্যের ঘটনায় আপিল করার চেষ্টা",
  }), "NOT_FOUND");
  clock += 91 * DAY;
  throwsCode(() => service.appealEvent(creator, e.id, {
    reason: "দেরি করে আপিল করতে এসেছি এখন",
  }), "APPEAL_WINDOW_CLOSED");
});

test("সংশোধনীতে পুরোনো ঘটনা বাদ, ইতিহাস থাকে", async () => {
  const { service, ingest } = make();
  const e = await ingest("dispute_lost");
  await ingest("work_completed");
  const out = service.correctEvent(ops, e.id, {
    reason: "উৎসে বিরোধের সিদ্ধান্ত বদলে গেছে",
    correctionRef: "dispute-reversal-1",
  });
  assert.equal(out.event.status, "corrected");
  const detail = service.getMyDetail(creator);
  assert.equal(detail.eventCount, 1);
  assert.equal(detail.events.length, 2);
  throwsCode(() => service.correctEvent(ops, e.id, {
    reason: "আবার সংশোধন করার চেষ্টা করছি",
    correctionRef: "dispute-reversal-2",
  }), "INVALID_TRANSITION");
});

test("সূত্র-সংস্করণ বদল: পুরোনো হিসাব পুনর্গণনায় মেলে", async () => {
  const { service, ingest } = make();
  await ingest("work_completed");
  await ingest("review_received", { rating: 4 });
  const v1 = service.getMyDetail(creator);
  throwsCode(() => service.setFormulaVersion(mod, {
    formulaVersion: "v2", reason: "মডারেটর সূত্র বদলাতে চান",
  }), "FORBIDDEN");
  service.setFormulaVersion(ops, {
    formulaVersion: "v2", reason: "নতুন সূত্র অনুমোদিত হয়েছে এখন",
  });
  const current = service.getMyDetail(creator);
  assert.equal(current.formulaVersion, "v2");
  const recomputed = service.getMyDetail(creator,
    { formulaVersion: "v1" });
  assert.equal(recomputed.score, v1.score);
  assert.equal(recomputed.raw, v1.raw);
  assert.equal(recomputed.totals.matches, true);
});

test("তুলনায় নতুন হিসাব শেষে, খারাপ নম্বর হিসেবে নয়", async () => {
  const { service, ingest } = make();
  await ingest("work_completed");
  await ingest("work_completed");
  await ingest("dispute_lost", { subjectId: "creator-2" });
  const out = service.compareSubjects(client,
    ["creator-new", "creator-2", "creator-1"]);
  assert.equal(out.subjects[0].subjectId, "creator-1");
  assert.equal(out.subjects[2].subjectId, "creator-new");
  assert.equal(out.subjects[2].score, null);
  throwsCode(() => service.compareSubjects(guest, ["creator-1"]),
    "FORBIDDEN");
});

test("নীতিভঙ্গ নম্বর সীমিত করে; পুরোনো হলে সীমা ওঠে", async () => {
  const { service, ingest } = make();
  for (let i = 0; i < 6; i += 1) await ingest("work_completed");
  await ingest("policy_violation", { counterpartId: null });
  let pub = await service.getPublicSummary(guest, "creator-one");
  assert.ok(pub.score <= 299);
  assert.equal(pub.tier, "at_risk");
  clock += 181 * DAY;
  pub = await service.getPublicSummary(guest, "creator-one");
  assert.ok(pub.score > 299, `score ${pub.score}`);
});

test("audit sink ব্যর্থ হলে পুরো বদল rollback", async () => {
  const { service, ingest } = make({
    auditSink: () => { throw new Error("down"); },
  });
  await code(ingest("work_completed"), "AUDIT_UNAVAILABLE");
  assert.equal(service.getMyDetail(creator).events.length, 0);
});

test("hash chain যাচাই হয়", async () => {
  const { service, ingest } = make();
  await ingest("work_completed");
  await ingest("delivery_on_time");
  assert.deepEqual(service.verifyChain(mod), { ok: true, events: 2 });
});

test("পর্দা ও API মিল: spec পথ, bn/en, নম্বর বসানোর পথ নেই", async () => {
  const { service, addSource } = make();
  const handle = createReputationLinkRoutes(service);
  const ref = addSource();
  const created = await handle({
    method: "POST", path: "/api/reputation/events", actor: sys,
    body: { sourceType: "work_completed", sourceRef: ref,
      idempotencyKey: "key-12345678" },
  });
  assert.equal(created.status, 201);
  const pub = await handle({
    method: "GET", path: "/api/creators/creator-one/reputation",
    actor: guest,
  });
  assert.equal(pub.status, 200);
  assert.equal(pub.body.data.completedWorkCount, 1);
  const screen = await handle({
    method: "GET",
    path: "/api/creators/creator-one/reputation/screen",
    actor: guest, query: { locale: "en" },
  });
  assert.match(screen.body.html, /Reputation/);
  const mine = await handle({
    method: "GET", path: "/api/reputation/me/screen",
    actor: creator, query: { locale: "bn" },
  });
  assert.match(mine.body.html, /আমার সুনামের বিস্তারিত/);
  assert.match(mine.body.html, /44px/);
  const fake = await handle({
    method: "PUT", path: "/api/creators/creator-one/reputation",
    actor: ops, body: { score: 1000 },
  });
  assert.equal(fake.status, 405);
  assert.equal(fake.body.error.message.bn.length > 0, true);
  const missing = await handle({
    method: "GET", path: "/api/creators/nobody/reputation",
    actor: guest,
  });
  assert.equal(missing.status, 404);
  const detail = service.getMyDetail(creator);
  assert.match(screenForMyDetail(detail, "en"), /Work completed/);
});

test("চিহ্নিত ঘটনায় আপিল খারিজ হলে চিহ্নিত অবস্থায়ই ফেরে; আপিল চলাকালে সংশোধনী নয়", async () => {
  const { service, ingest } = make();
  await ingest("work_completed", { counterpartId: "client-x" });
  await ingest("work_completed", { counterpartId: "client-x" });
  const flagged = await ingest("dispute_lost",
    { counterpartId: "client-x" });
  assert.equal(flagged.status, "flagged");
  const appeal = service.appealEvent(creator, flagged.id, {
    reason: "এই বিরোধের ঘটনা ভুল বলে আপিল",
  });
  throwsCode(() => service.correctEvent(ops, flagged.id, {
    reason: "আপিল চলাকালে সংশোধনীর চেষ্টা",
    correctionRef: "corr-1",
  }), "INVALID_TRANSITION");
  service.decideAppeal(mod, appeal.id, {
    decision: "reject", reason: "প্রমাণে ঘটনাটি ঠিক আছে মনে হয়",
  });
  const detail = service.getMyDetail(creator);
  assert.equal(detail.events[2].status, "flagged");
  assert.equal(detail.eventCount, 2);
});

test("অতিথি নিজের বিস্তারিত পান না; তুলনা পর্দা bn/en মেলে", async () => {
  const { service, ingest } = make();
  await ingest("work_completed");
  throwsCode(() => service.getMyDetail(guest), "FORBIDDEN");
  const handle = createReputationLinkRoutes(service);
  const cmp = await handle({
    method: "GET", path: "/api/reputation/compare/screen",
    actor: client, query: { subjects: "creator-1,creator-new",
      locale: "en" },
  });
  assert.match(cmp.body.html, /Proposal comparison/);
  assert.match(cmp.body.html, /New/);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createPodcastService } from "../service.js";

const creator = { tenantId: "t1", actorId: "creator1", role: "creator", ageBand: "adult" };
const otherCreator = { tenantId: "t1", actorId: "creator2", role: "creator", ageBand: "adult" };
const listener = (id, extra = {}) =>
  ({ tenantId: "t1", actorId: id, role: "listener", ageBand: "adult", ...extra });
const manager = { tenantId: "t1", actorId: "mgr1", role: "content_manager", ageBand: "adult" };
const checksumOf = (ref) => createHash("sha256").update(ref).digest("hex");
const filePort = {
  verifyUpload: async (r) => ({ status: "ready", episodeId: r.episodeId,
    mediaRef: r.mediaRef, contentType: r.contentType, sizeBytes: r.sizeBytes,
    durationSec: 600, checksum: checksumOf(r.mediaRef) }),
  processingStatus: async (r) => ({ status: "ready", episodeId: r.episodeId,
    mediaRef: r.mediaRef, checksum: checksumOf(r.mediaRef) }),
};
const streamPort = { grant: async (r) => ({ status: "granted", episodeId: r.episodeId,
  actorId: r.actorId, streamRef: "signed-secret-ref", expiresInSec: 900 }) };
function make(opts = {}) {
  let n = 0;
  return createPodcastService({ idGen: (p) => `${p}_${++n}`,
    filePort, streamPort, ...opts });
}
const showInput = (extra = {}) => ({ slug: "biggan-kotha", titleBn: "বিজ্ঞান কথা",
  audience: "all_ages", ...extra });
const epInput = (extra = {}) => ({ episodeNumber: 1, titleBn: "প্রথম পর্ব",
  access: "free", rightsBasis: "own_work",
  rightsStatement: "গোপন অধিকার-বিবরণ", ...extra });
async function published(svc, showExtra = {}, epExtra = {}) {
  const show = svc.createShow(creator, showInput(showExtra));
  const ep = svc.createEpisode(creator, show.id, epInput(epExtra));
  await svc.attachMedia(creator, ep.id,
    { mediaRef: "file-1", contentType: "audio/mpeg", sizeBytes: 1000 });
  svc.publishEpisode(creator, ep.id);
  return { show, ep };
}

test("ভাড়াটে বদল: অন্য ভাড়াটের অনুষ্ঠান, পর্ব, অনুসরণ, শোনা, অডিট — কিছুই মেলে না", async () => {
  const svc = make();
  const { show, ep } = await published(svc);
  const alien = { tenantId: "t2", actorId: "x1", role: "listener", ageBand: "adult" };
  const alienMgr = { tenantId: "t2", actorId: "x2", role: "content_manager", ageBand: "adult" };
  assert.throws(() => svc.getShowBySlug(alien, "biggan-kotha"),
    (e) => e.code === "NOT_FOUND");
  assert.equal(svc.listShows(alien).total, 0);
  assert.throws(() => svc.follow(alien, show.id), (e) => e.code === "NOT_FOUND");
  await assert.rejects(svc.getStreamGrant(alien, ep.id), (e) => e.code === "NOT_FOUND");
  await assert.rejects(svc.recordProgress(alien, ep.id, { positionSec: 1 }),
    (e) => e.code === "NOT_FOUND");
  await assert.rejects(svc.getTranscript(alien, ep.id), (e) => e.code === "NOT_FOUND");
  assert.equal(svc.auditTrail(alienMgr).total, 0);
  assert.equal(svc.stats(alienMgr).shows, 0);
});

test("দেহে পরিচয়, ভূমিকা, বয়স, সম্মতি, অবস্থা বা ভুয়া সংখ্যা বসালে প্রত্যাখ্যান", async () => {
  const svc = make();
  const { show, ep } = await published(svc);
  for (const field of ["tenantId", "actorId", "role", "ageBand", "guardianConsent",
      "state", "listenCount", "playCount", "followerCount", "entitled",
      "ownerId", "isAdmin", "streamRef", "checksum", "durationSec"]) {
    assert.throws(() => svc.createShow(creator, showInput({ slug: "onno", [field]: 1 })),
      (e) => e.code === "FORBIDDEN_FIELD", field);
    assert.throws(() => svc.follow(listener("l9"), show.id, { [field]: 1 }),
      (e) => e.code === "FORBIDDEN_FIELD", field);
  }
  await assert.rejects(svc.recordProgress(listener("l1"), ep.id,
    { positionSec: 1, completed: true }), (e) => e.code === "FORBIDDEN_FIELD");
});

test("অন্য স্রষ্টা বা শ্রোতা সম্পাদনা, প্রকাশ, প্রত্যাহার করতে পারেন না; পরিচালক প্রত্যাহার পারেন", async () => {
  const svc = make();
  const show = svc.createShow(creator, showInput());
  const ep = svc.createEpisode(creator, show.id, epInput());
  assert.throws(() => svc.createEpisode(otherCreator, show.id, epInput({ episodeNumber: 2 })),
    (e) => e.code === "FORBIDDEN");
  await assert.rejects(svc.attachMedia(otherCreator, ep.id,
    { mediaRef: "f2", contentType: "audio/mpeg", sizeBytes: 10 }),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => svc.publishEpisode(listener("l1"), ep.id),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => svc.withdrawEpisode(otherCreator, ep.id),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => svc.createShow(listener("l1"), showInput({ slug: "shrota" })),
    (e) => e.code === "FORBIDDEN");
  assert.equal(svc.withdrawEpisode(manager, ep.id).state, "withdrawn");
  // খসড়া পর্ব অন্যের কাছে অস্তিত্বহীন
  const ep2 = svc.createEpisode(creator, show.id, epInput({ episodeNumber: 2 }));
  await assert.rejects(svc.getTranscript(listener("l1"), ep2.id),
    (e) => e.code === "NOT_FOUND");
  assert.equal(svc.getShowBySlug(listener("l1"), "biggan-kotha").episodes.length, 0);
  assert.equal(svc.getShowBySlug(manager, "biggan-kotha").episodes.length, 2);
});

test("শিশু-নিরাপত্তা: সম্মতি ছাড়া নয়, প্রাপ্তবয়স্ক-পর্বে কখনো নয়, অজানা বয়সে শুধু বিবরণ", async () => {
  const svc = make();
  const { show, ep } = await published(svc);
  const minorNo = listener("m1", { ageBand: "minor", guardianConsent: false });
  const minorYes = listener("m2", { ageBand: "minor", guardianConsent: true });
  const unknown = listener("u1", { ageBand: "unknown" });
  assert.throws(() => svc.follow(minorNo, show.id), (e) => e.code === "CHILD_SAFETY");
  await assert.rejects(svc.getStreamGrant(minorNo, ep.id),
    (e) => e.code === "CHILD_SAFETY");
  assert.equal(svc.follow(minorYes, show.id).following, true);
  assert.ok((await svc.getStreamGrant(minorYes, ep.id)).streamRef);
  assert.equal(svc.getShowBySlug(unknown, "biggan-kotha").episodes.length, 1);
  assert.throws(() => svc.follow(unknown, show.id), (e) => e.code === "CHILD_SAFETY");
  await assert.rejects(svc.getStreamGrant(unknown, ep.id),
    (e) => e.code === "CHILD_SAFETY");

  const svc2 = make();
  const adult = await published(svc2, { audience: "adults_only" },
    { audience: "adults_only" });
  await assert.rejects(svc2.getStreamGrant(minorYes, adult.ep.id),
    (e) => e.code === "CHILD_SAFETY");
  assert.throws(() => svc2.follow(minorYes, adult.show.id),
    (e) => e.code === "CHILD_SAFETY");
});

test("অপ্রাপ্তবয়স্ক স্রষ্টা: সম্মতি ছাড়া নয়, প্রাপ্তবয়স্ক-অনুষ্ঠান নয়", () => {
  const svc = make();
  const minorCreator = { tenantId: "t1", actorId: "mc1", role: "creator",
    ageBand: "minor", guardianConsent: false };
  assert.throws(() => svc.createShow(minorCreator, showInput()),
    (e) => e.code === "CHILD_SAFETY");
  assert.throws(() => svc.createShow(
    { ...minorCreator, guardianConsent: true },
    showInput({ audience: "adults_only" })), (e) => e.code === "CHILD_SAFETY");
  assert.ok(svc.createShow({ ...minorCreator, guardianConsent: true }, showInput()).id);
});

test("অডিট ও পরিসংখ্যান শুধু পরিচালকের; গোপন বিবরণ, ফাইল-পরিচয়, শোনার ঠিকানা অডিটে নেই", async () => {
  const svc = make();
  const { ep } = await published(svc);
  await svc.getStreamGrant(listener("l1"), ep.id);
  assert.throws(() => svc.auditTrail(listener("l1")), (e) => e.code === "FORBIDDEN");
  assert.throws(() => svc.stats(creator), (e) => e.code === "FORBIDDEN");
  const audit = svc.auditTrail(manager);
  const blob = JSON.stringify(audit);
  assert.equal(blob.includes("গোপন অধিকার-বিবরণ"), false);
  assert.equal(blob.includes("file-1"), false);
  assert.equal(blob.includes("signed-secret-ref"), false);
  const stats = svc.stats(manager);
  assert.deepEqual([stats.customers, stats.revenueMinor, stats.pilot], [0, 0, 0]);
  assert.equal(stats.listensMeasured, false);
  assert.equal("listens" in stats, false);
  assert.equal(stats.publishedEpisodes, 1);
});

test("মিথ্যা শোনা-অনুমতি ও মিথ্যা সদস্য-ফল গ্রহণ হয় না", async () => {
  const badStream = { grant: async (r) => ({ status: "granted", episodeId: r.episodeId,
    actorId: "someone-else", streamRef: "x", expiresInSec: 900 }) };
  const svc = make({ streamPort: badStream });
  const { ep } = await published(svc);
  await assert.rejects(svc.getStreamGrant(listener("l1"), ep.id),
    (e) => e.code === "STREAM_PORT_UNBOUND" && e.status === 503);

  const badEntitlement = { check: async () => ({ entitled: true }) };
  const svc2 = make({ entitlementPort: badEntitlement });
  const m = await published(svc2, {}, { access: "members" });
  await assert.rejects(svc2.getStreamGrant(listener("l1"), m.ep.id),
    (e) => e.code === "ENTITLEMENT_UNAVAILABLE" && e.status === 503);
});

test("লেখা বন্ধ থাকলে নতুন কাজ বন্ধ, প্রত্যাহার ও অনুসরণ-বাতিল চলবে", async () => {
  let writes = true;
  const svc = make({ writesEnabled: () => writes });
  const { show, ep } = await published(svc);
  svc.follow(listener("l1"), show.id);
  writes = false;
  assert.throws(() => svc.createShow(creator, showInput({ slug: "bondho" })),
    (e) => e.code === "MODULE_DISABLED" && e.status === 503);
  assert.throws(() => svc.follow(listener("l2"), show.id),
    (e) => e.code === "MODULE_DISABLED");
  assert.equal(svc.withdrawEpisode(creator, ep.id).state, "withdrawn");
  assert.equal(svc.unfollow(listener("l1"), show.id).following, false);
});

test("শিরোনামে যোগাযোগের তথ্য নয়; অন্যের অগ্রগতি অন্যের তালিকায় নয়", async () => {
  const svc = make();
  assert.throws(() => svc.createShow(creator,
    showInput({ titleBn: "কল করুন 01712345678" })), (e) => e.code === "VALIDATION");
  const { ep } = await published(svc);
  await svc.recordProgress(listener("l1"), ep.id, { positionSec: 42 });
  assert.equal(svc.myProgress(listener("l1")).total, 1);
  assert.equal(svc.myProgress(listener("l2")).total, 0);
  assert.equal(svc.myProgress(listener("l1")).listensMeasured, false);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createPodcastService } from "../service.js";
import { createPodcastRoutes } from "../routes.js";
import { podcastScreen } from "../screen.js";
import { ERROR_TEXT } from "../errors.js";

const creator = { tenantId: "t1", actorId: "creator1", role: "creator", ageBand: "adult" };
const listener = (id, extra = {}) =>
  ({ tenantId: "t1", actorId: id, role: "listener", ageBand: "adult", ...extra });
const checksumOf = (ref) => createHash("sha256").update(ref).digest("hex");
const filePort = (status = "ready") => ({
  verifyUpload: async (r) => ({ status, episodeId: r.episodeId, mediaRef: r.mediaRef,
    contentType: r.contentType, sizeBytes: r.sizeBytes, durationSec: 600,
    checksum: checksumOf(r.mediaRef) }),
  processingStatus: async (r) => ({ status: "ready", episodeId: r.episodeId,
    mediaRef: r.mediaRef, checksum: checksumOf(r.mediaRef) }),
});
const streamPort = { grant: async (r) => ({ status: "granted", episodeId: r.episodeId,
  actorId: r.actorId, streamRef: "signed-ref-1", expiresInSec: 900 }) };
const entitlementPort = (entitled) => ({ check: async (r) =>
  ({ entitled, actorId: r.actorId, episodeId: r.episodeId }) });
function make(opts = {}) {
  let n = 0;
  return createPodcastService({ idGen: (p) => `${p}_${++n}`, ...opts });
}
const showInput = (extra = {}) => ({ slug: "biggan-kotha", titleBn: "বিজ্ঞান কথা",
  titleEn: "Science Talk", category: "education", audience: "all_ages", ...extra });
const epInput = (extra = {}) => ({ episodeNumber: 1, titleBn: "প্রথম পর্ব",
  titleEn: "First episode", access: "free", rightsBasis: "own_work",
  rightsStatement: "নিজের কণ্ঠ ও নিজের লেখা", ...extra });
const mediaInput = (extra = {}) =>
  ({ mediaRef: "file-1", contentType: "audio/mpeg", sizeBytes: 1000000, ...extra });
async function publishedShow(svc, epExtra = {}) {
  const show = svc.createShow(creator, showInput());
  const ep = svc.createEpisode(creator, show.id, epInput(epExtra));
  await svc.attachMedia(creator, ep.id, mediaInput());
  svc.publishEpisode(creator, ep.id);
  return { show, ep };
}

test("মূল প্রবাহ: অনুষ্ঠান, অধিকারসহ পর্ব, প্রস্তুত, প্রকাশ, অনুসরণ, অগ্রগতি, শোনা", async () => {
  const svc = make({ filePort: filePort(), streamPort });
  const { show, ep } = await publishedShow(svc);
  svc.setTranscript(creator, ep.id, { transcriptBn: "আজকের আলোচনা মহাকাশ নিয়ে।" });
  const pub = svc.getShowBySlug(listener("l1"), "biggan-kotha");
  assert.equal(pub.publishedEpisodeCount, 1);
  assert.equal(pub.episodes[0].state, "published");
  assert.equal(pub.episodes[0].durationSec, 600);
  assert.equal("rightsStatement" in pub.episodes[0], false);
  assert.equal("mediaRef" in pub.episodes[0], false);
  assert.equal("listenCount" in pub.episodes[0], false);
  assert.equal("playCount" in pub.episodes[0], false);
  assert.equal(svc.follow(listener("l1"), show.id).followerCount, 1);
  const prog = await svc.recordProgress(listener("l1"), ep.id, { positionSec: 120 });
  assert.equal(prog.positionSec, 120); assert.equal(prog.completed, false);
  assert.equal(prog.listensMeasured, false);
  const grant = await svc.getStreamGrant(listener("l1"), ep.id);
  assert.equal(grant.streamRef, "signed-ref-1");
  const tr = await svc.getTranscript(listener("l1"), ep.id);
  assert.equal(tr.transcriptState, "available");
});

test("পোর্ট অসংযুক্ত: ফাইল, শোনা ও সদস্যপদ — তিনটিই সৎ 503, ভুয়া সাফল্য নয়", async () => {
  const svc = make();
  assert.deepEqual([svc.fileBound, svc.streamBound, svc.entitlementBound],
    [false, false, false]);
  const show = svc.createShow(creator, showInput());
  const ep = svc.createEpisode(creator, show.id, epInput());
  await assert.rejects(svc.attachMedia(creator, ep.id, mediaInput()),
    (e) => e.code === "FILE_PORT_UNBOUND" && e.status === 503);
  assert.equal(svc.getShowBySlug(creator, "biggan-kotha").episodes[0].state, "draft");
  assert.throws(() => svc.publishEpisode(creator, ep.id),
    (e) => e.code === "INVALID_STATE");
  assert.equal(svc.listShows(listener("l1")).shows[0].publishedEpisodeCount, 0);

  const svc2 = make({ filePort: filePort() }); // stream + entitlement unbound
  const m = await publishedShow(svc2, { access: "members" });
  await assert.rejects(svc2.getStreamGrant(listener("l1"), m.ep.id),
    (e) => e.code === "ENTITLEMENT_PORT_UNBOUND" && e.status === 503);
  await assert.rejects(svc2.recordProgress(listener("l1"), m.ep.id, { positionSec: 1 }),
    (e) => e.code === "ENTITLEMENT_PORT_UNBOUND");
  const svc3 = make({ filePort: filePort() });
  const f = await publishedShow(svc3);
  await assert.rejects(svc3.getStreamGrant(listener("l1"), f.ep.id),
    (e) => e.code === "STREAM_PORT_UNBOUND" && e.status === 503);
});

test("অধিকার-ঘোষণা ছাড়া ফাইল বা প্রকাশ নয়; লাইসেন্সে প্রমাণ-পরিচয় লাগে", async () => {
  const svc = make({ filePort: filePort() });
  const show = svc.createShow(creator, showInput());
  const ep = svc.createEpisode(creator, show.id,
    epInput({ rightsBasis: undefined, rightsStatement: undefined }));
  assert.equal(ep.rightsDeclared, false);
  await assert.rejects(svc.attachMedia(creator, ep.id, mediaInput()),
    (e) => e.code === "RIGHTS_REQUIRED");
  assert.throws(() => svc.declareRights(creator, ep.id,
    { rightsBasis: "licensed", rightsStatement: "অনুমতি আছে" }),
    (e) => e.code === "RIGHTS_REQUIRED");
  svc.declareRights(creator, ep.id, { rightsBasis: "licensed",
    rightsStatement: "লিখিত অনুমতি আছে", licenceRef: "licence-9" });
  await svc.attachMedia(creator, ep.id, mediaInput());
  svc.publishEpisode(creator, ep.id);
  assert.throws(() => svc.declareRights(creator, ep.id,
    { rightsBasis: "own_work", rightsStatement: "বদল" }),
    (e) => e.code === "INVALID_STATE");
});

test("প্রক্রিয়াকরণ শেষ না হলে প্রকাশ নয়; ব্যর্থ হলে আবার ফাইল দেওয়া যায়", async () => {
  const svc = make({ filePort: filePort("processing") });
  const show = svc.createShow(creator, showInput());
  const ep = svc.createEpisode(creator, show.id, epInput());
  assert.equal((await svc.attachMedia(creator, ep.id, mediaInput())).state, "processing");
  assert.throws(() => svc.publishEpisode(creator, ep.id),
    (e) => e.code === "INVALID_STATE");
  assert.equal(svc.getShowBySlug(listener("l1"), "biggan-kotha").episodes.length, 0);
  assert.equal((await svc.refreshProcessing(creator, ep.id)).state, "ready");
  assert.equal(svc.publishEpisode(creator, ep.id).state, "published");
  assert.equal(svc.publishEpisode(creator, ep.id).state, "published"); // দ্বৈত জমা নিরাপদ

  const svc2 = make({ filePort: filePort("failed") });
  const s2 = svc2.createShow(creator, showInput());
  const e2 = svc2.createEpisode(creator, s2.id, epInput());
  assert.equal((await svc2.attachMedia(creator, e2.id, mediaInput())).state,
    "processing_failed");
  assert.throws(() => svc2.publishEpisode(creator, e2.id),
    (e) => e.code === "INVALID_STATE");
});

test("ভুল ধরন, বড় ফাইল, লিংক-পরিচয় ও মিথ্যা যাচাই-ফল প্রত্যাখ্যান, অবস্থা অক্ষত", async () => {
  const lying = { verifyUpload: async (r) => ({ status: "ready", episodeId: "other",
      mediaRef: r.mediaRef, contentType: r.contentType, sizeBytes: r.sizeBytes,
      durationSec: 600, checksum: checksumOf(r.mediaRef) }),
    processingStatus: async () => ({}) };
  const svc = make({ filePort: lying, maxMediaBytes: 2000000 });
  const show = svc.createShow(creator, showInput());
  const ep = svc.createEpisode(creator, show.id, epInput());
  await assert.rejects(svc.attachMedia(creator, ep.id,
    mediaInput({ contentType: "video/mp4" })), (e) => e.code === "MEDIA_TYPE");
  await assert.rejects(svc.attachMedia(creator, ep.id,
    mediaInput({ sizeBytes: 3000000 })), (e) => e.code === "MEDIA_TOO_LARGE");
  await assert.rejects(svc.attachMedia(creator, ep.id,
    mediaInput({ mediaRef: "https://example.com/a.mp3" })),
    (e) => e.code === "VALIDATION");
  await assert.rejects(svc.attachMedia(creator, ep.id, mediaInput()),
    (e) => e.code === "MEDIA_NOT_VERIFIED");
  assert.equal(svc.getShowBySlug(creator, "biggan-kotha").episodes[0].state, "draft");
});

test("একই অডিও দ্বিতীয় পর্বে নয়", async () => {
  const svc = make({ filePort: filePort() });
  const show = svc.createShow(creator, showInput());
  const e1 = svc.createEpisode(creator, show.id, epInput());
  const e2 = svc.createEpisode(creator, show.id, epInput({ episodeNumber: 2 }));
  await svc.attachMedia(creator, e1.id, mediaInput());
  await assert.rejects(svc.attachMedia(creator, e2.id, mediaInput()),
    (e) => e.code === "MEDIA_DUPLICATE");
});

test("সদস্য-পর্ব: ঝলকে শুধু বিবরণ, প্রতিলিপি ও শোনা অধিকার যাচাইয়ের পর", async () => {
  const no = make({ filePort: filePort(), streamPort, entitlementPort: entitlementPort(false) });
  const m1 = await publishedShow(no, { access: "members" });
  no.setTranscript(creator, m1.ep.id, { transcriptBn: "গোপন প্রতিলিপি" });
  const teaser = no.getShowBySlug(listener("l1"), "biggan-kotha").episodes[0];
  assert.equal(teaser.transcriptState, "members_only");
  assert.equal(teaser.transcriptBn, null);
  await assert.rejects(no.getStreamGrant(listener("l1"), m1.ep.id),
    (e) => e.code === "MEMBERS_ONLY" && e.status === 403);
  await assert.rejects(no.getTranscript(listener("l1"), m1.ep.id),
    (e) => e.code === "MEMBERS_ONLY");

  const yes = make({ filePort: filePort(), streamPort, entitlementPort: entitlementPort(true) });
  const m2 = await publishedShow(yes, { access: "members" });
  assert.equal((await yes.getStreamGrant(listener("l1"), m2.ep.id)).streamRef, "signed-ref-1");
  assert.equal((await yes.recordProgress(listener("l1"), m2.ep.id,
    { positionSec: 10 })).positionSec, 10);
});

test("অনুসরণ ও অগ্রগতির প্রান্ত: নিজের অনুষ্ঠান নয়, দ্বৈত অনুসরণ একটিই, সীমার বাইরে অগ্রগতি নয়", async () => {
  const svc = make({ filePort: filePort(), streamPort });
  const { show, ep } = await publishedShow(svc);
  assert.throws(() => svc.follow(creator, show.id), (e) => e.code === "FORBIDDEN");
  assert.equal(svc.follow(listener("l1"), show.id).followerCount, 1);
  assert.equal(svc.follow(listener("l1"), show.id).followerCount, 1);
  assert.equal(svc.follow(listener("l2"), show.id).followerCount, 2);
  assert.equal(svc.unfollow(listener("l2"), show.id).followerCount, 1);
  await assert.rejects(svc.recordProgress(listener("l1"), ep.id, { positionSec: 601 }),
    (e) => e.code === "VALIDATION");
  const done = await svc.recordProgress(listener("l1"), ep.id, { positionSec: 580 });
  assert.equal(done.completed, true);
  const back = await svc.recordProgress(listener("l1"), ep.id, { positionSec: 5 });
  assert.equal(back.completed, true); assert.equal(back.maxPositionSec, 580);
});

test("প্রত্যাহার: পর্ব প্রকাশ্য তালিকা থেকে যায়, শোনা ও অগ্রগতি বন্ধ; অনুষ্ঠান প্রত্যাহারে অনুসরণ থাকে", async () => {
  const svc = make({ filePort: filePort(), streamPort });
  const { show, ep } = await publishedShow(svc);
  svc.follow(listener("l1"), show.id);
  svc.withdrawEpisode(creator, ep.id);
  assert.equal(svc.getShowBySlug(listener("l1"), "biggan-kotha").episodes.length, 0);
  await assert.rejects(svc.getStreamGrant(listener("l1"), ep.id),
    (e) => e.code === "NOT_FOUND");
  await assert.rejects(svc.recordProgress(listener("l1"), ep.id, { positionSec: 1 }),
    (e) => e.code === "NOT_FOUND");
  svc.withdrawShow(creator, show.id);
  assert.equal(svc.listShows(listener("l1")).total, 0);
  assert.throws(() => svc.getShowBySlug(listener("l1"), "biggan-kotha"),
    (e) => e.code === "NOT_FOUND");
  const mine = svc.myFollows(listener("l1"));
  assert.equal(mine.total, 1); assert.equal(mine.shows[0].available, false);
  assert.equal(svc.unfollow(listener("l1"), show.id).following, false);
});

test("ঠিকানা-নাম ও পর্ব-নম্বর অনন্য, দ্বৈত জমায় একই ফল, ঢিলা বয়স-শ্রেণি নয়", () => {
  const svc = make();
  const show = svc.createShow(creator, showInput({ idempotencyKey: "k1" }));
  assert.equal(svc.createShow(creator, showInput({ idempotencyKey: "k1" })).id, show.id);
  assert.throws(() => svc.createShow(creator, showInput()),
    (e) => e.code === "SLUG_TAKEN");
  const ep = svc.createEpisode(creator, show.id, epInput({ idempotencyKey: "e1" }));
  assert.equal(svc.createEpisode(creator, show.id,
    epInput({ idempotencyKey: "e1" })).id, ep.id);
  assert.throws(() => svc.createEpisode(creator, show.id, epInput()),
    (e) => e.code === "EPISODE_NUMBER_TAKEN");
  const adult = svc.createShow(creator,
    showInput({ slug: "prapto-boyosko", audience: "adults_only" }));
  assert.throws(() => svc.createEpisode(creator, adult.id,
    epInput({ audience: "all_ages" })), (e) => e.code === "VALIDATION");
});

test("প্রতিলিপিহীন পর্ব সৎ খালি দেখায়, যোগাযোগের তথ্য প্রতিলিপিতে নয়", async () => {
  const svc = make({ filePort: filePort() });
  const { ep } = await publishedShow(svc);
  const tr = await svc.getTranscript(listener("l1"), ep.id);
  assert.deepEqual([tr.transcriptState, tr.transcriptBn], ["absent", null]);
  assert.throws(() => svc.setTranscript(creator, ep.id,
    { transcriptBn: "যোগাযোগ করুন test@example.com" }), (e) => e.code === "VALIDATION");
});

test("পর্দা: বাংলা ও ইংরেজি, একটিমাত্র ভাষা-বদল, সৎ খালি, শোনার সংখ্যা নেই", async () => {
  const empty = podcastScreen({ shows: [], total: 0 }, "bn");
  assert.equal(empty.state, "empty"); assert.equal(empty.languageToggle.count, 1);
  const svc = make({ filePort: filePort() }); // stream unbound
  const { show } = await publishedShow(svc, { access: "members" });
  const bn = podcastScreen(svc.getShowBySlug(listener("l1"), "biggan-kotha"), "bn");
  const en = podcastScreen(svc.getShowBySlug(listener("l1"), "biggan-kotha"), "en");
  assert.equal(bn.cards[0].accessLabel, "শুধু সদস্যদের জন্য");
  assert.equal(en.cards[0].accessLabel, "Members only");
  assert.equal(bn.cards[0].canStream, false);
  assert.equal("listenCount" in bn.cards[0], false);
  assert.equal(show.slug, "biggan-kotha");
});

test("পথ: তৈরি থেকে প্রকাশ ও অনুসরণ, ত্রুটিতে দুই ভাষা", async () => {
  const svc = make({ filePort: filePort(), streamPort });
  const handle = createPodcastRoutes(svc);
  const as = (actor) => actor;
  let r = await handle({ method: "POST", path: "/api/podcasts/shows",
    actor: as(creator), body: showInput() });
  assert.equal(r.status, 201);
  const showId = r.body.id;
  r = await handle({ method: "POST", path: `/api/podcasts/shows/${showId}/episodes`,
    actor: creator, body: epInput() });
  assert.equal(r.status, 201);
  const epId = r.body.id;
  r = await handle({ method: "POST", path: `/api/podcasts/episodes/${epId}/media`,
    actor: creator, body: mediaInput() });
  assert.equal(r.body.state, "ready");
  r = await handle({ method: "POST", path: `/api/podcasts/episodes/${epId}/publish`,
    actor: creator, body: {} });
  assert.equal(r.body.state, "published");
  r = await handle({ method: "GET", path: "/api/podcasts/shows/biggan-kotha",
    actor: listener("l1") });
  assert.equal(r.body.episodes.length, 1);
  r = await handle({ method: "POST", path: `/api/podcasts/shows/${showId}/follow`,
    actor: listener("l1"), body: {} });
  assert.equal(r.body.followerCount, 1);
  r = await handle({ method: "POST", path: `/api/podcasts/episodes/${epId}/progress`,
    actor: listener("l1"), body: { positionSec: 30 } });
  assert.equal(r.body.positionSec, 30);
  r = await handle({ method: "DELETE", path: "/api/podcasts/shows", actor: creator });
  assert.equal(r.status, 405);
  assert.ok(r.body.error.messages.bn && r.body.error.messages.en);
  r = await handle({ method: "GET", path: "/api/other", actor: creator });
  assert.equal(r.status, 404);
});

test("সব ত্রুটি-বার্তায় বাংলা ও ইংরেজি দুটোই আছে", () => {
  const codes = Object.keys(ERROR_TEXT);
  assert.ok(codes.length >= 18);
  for (const c of codes) {
    assert.ok(ERROR_TEXT[c].bn.length > 0, c);
    assert.ok(ERROR_TEXT[c].en.length > 0, c);
  }
});

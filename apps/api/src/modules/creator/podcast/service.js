// Steps 541-545 podcast. New disjoint submodule under creator/; the
// existing creator module is read-only and untouched. A creator runs a
// show of audio episodes; a listener follows a show, listens to
// published episodes and keeps listen progress. No live broadcast, no
// comments, no republishing of another creator's audio.
//
// Honesty rules, enforced in this service layer (never only on screen):
//  - Rights declaration first: an episode needs a declared rights basis
//    (own work / licensed with a licence reference / public domain) and
//    a rights statement before any media can attach or anything can
//    publish. The statement is review material: owner and content
//    managers only, never in a public view, screen or audit entry.
//  - File port UNBOUND by default: attaching media fails with
//    FILE_PORT_UNBOUND (503) and the episode stays a draft -- never a
//    fake "uploaded / ready / published". A bound port is the authority
//    on type, size, duration and checksum and must echo the exact
//    episode, media reference, declared type and declared size.
//  - Stream port UNBOUND by default: a listening grant fails with
//    STREAM_PORT_UNBOUND (503); no playback address is ever invented,
//    stored in a listing, or written to the audit log.
//  - Membership port UNBOUND by default: a members-only episode answers
//    ENTITLEMENT_PORT_UNBOUND (503) -- neither opened nor falsely
//    reported as "not a member". Free episodes are unaffected.
//  - No fake listens: there is no listen/play count anywhere. Issuing a
//    stream grant is not a listen and progress is client-reported, so
//    neither is counted as one; stats say listensMeasured: false.
//    Follower and published-episode counts are real row counts only.
//  - Processing is a real state: draft -> processing -> ready ->
//    published, with processing_failed and withdrawn. Only a ready
//    episode can publish; a withdrawn episode leaves every public list
//    and cannot be streamed or progressed.
//
// Child safety: age band and guardian consent come from the host
// session, never the body. A minor needs guardian consent and an
// age-appropriate audience (adults_only is never open to a minor); an
// unknown age band may read public show metadata but cannot follow,
// stream or record progress. A minor creator likewise needs guardian
// consent and cannot create adults-only content. Contact details are
// rejected in titles, descriptions and transcripts, and no comment or
// contact field exists, so no off-platform channel opens.
//
// Tenant isolation: every entity carries tenantId; cross-tenant access
// answers NOT_FOUND (no existence leak), including slug lookup, audit
// and stats. Inputs are allowlisted per operation, so tenant, actor,
// role, age band, consent, state, counts and entitlement fields in a
// body are rejected rather than trusted.
import { randomUUID } from "node:crypto";
import { fail } from "./errors.js";

export const EPISODE_STATES = Object.freeze([
  "draft", "processing", "processing_failed", "ready", "published", "withdrawn",
]);
export const SHOW_STATES = Object.freeze(["active", "withdrawn"]);
export const AUDIENCES = Object.freeze(["all_ages", "guardian_required", "adults_only"]);
export const ACCESS_KINDS = Object.freeze(["free", "members"]);
export const RIGHTS_BASES = Object.freeze(["own_work", "licensed", "public_domain"]);
export const CATEGORIES = Object.freeze([
  "education", "storytelling", "interview", "discussion", "language", "other",
]);
export const AUDIO_TYPES = Object.freeze([
  "audio/mpeg", "audio/mp4", "audio/ogg", "audio/wav",
]);
const AUDIENCE_RANK = { all_ages: 0, guardian_required: 1, adults_only: 2 };
const CREATOR_ROLES = new Set(["creator", "institution_admin"]);
const MANAGER_ROLES = new Set(["content_manager", "institution_admin", "platform_admin"]);
const CONTACT = /[^\s@]+@[^\s@]+\.[^\s@]+|https?:\/\/|www\.|(?:\+?\d[\s-]?){7,}\d/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{2,79}$/;
const CHECKSUM_RE = /^[a-f0-9]{64}$/;
const isStr = (v) => typeof v === "string" && v.trim().length > 0;

function allowOnly(input, allowed) {
  if (!input || typeof input !== "object" || Array.isArray(input))
    fail("VALIDATION", "an object body is required");
  for (const k of Object.keys(input))
    if (!allowed.has(k)) fail("FORBIDDEN_FIELD", `field not accepted: ${k}`);
}
function actorOf(actor) {
  if (!actor || !isStr(actor.tenantId) || !isStr(actor.actorId))
    fail("FORBIDDEN", "host session tenant and actor are required", 403);
  return {
    tenantId: actor.tenantId, actorId: actor.actorId,
    role: actor.role ?? "listener",
    ageBand: actor.ageBand ?? "unknown",
    guardianConsent: actor.guardianConsent === true,
  };
}
function optText(v, max, field) {
  if (v === undefined || v === null) return null;
  if (!isStr(v) || v.trim().length > max) fail("VALIDATION", `${field} invalid`);
  const t = v.trim();
  if (CONTACT.test(t)) fail("VALIDATION", `${field} must not carry contact details`);
  return t;
}
function titlePair(input) {
  const titleBn = optText(input.titleBn, 200, "titleBn");
  const titleEn = optText(input.titleEn, 200, "titleEn");
  if (!titleBn && !titleEn) fail("VALIDATION", "a Bangla or English title is required");
  return {
    titleBn, titleEn,
    descriptionBn: optText(input.descriptionBn, 2000, "descriptionBn"),
    descriptionEn: optText(input.descriptionEn, 2000, "descriptionEn"),
  };
}
// Opaque host reference (files-module id). URLs are rejected: a raw link
// must never become the stored media or licence address.
function opaqueRef(v, field) {
  if (!isStr(v) || v.length > 500) fail("VALIDATION", `${field} invalid`);
  const t = v.trim();
  if (/^[a-z][a-z0-9+.-]*:/i.test(t) || t.startsWith("//") ||
      t.includes("..") || t.includes("\\") || /\s/.test(t))
    fail("VALIDATION", `${field} must be an opaque reference, not a link`);
  return t;
}
function rightsOf(input) {
  if (!RIGHTS_BASES.includes(input.rightsBasis))
    fail("RIGHTS_REQUIRED", "rightsBasis must be own_work, licensed or public_domain");
  if (!isStr(input.rightsStatement) || input.rightsStatement.trim().length > 2000)
    fail("RIGHTS_REQUIRED", "a rights statement is required");
  const licenceRef = input.licenceRef === undefined || input.licenceRef === null
    ? null : opaqueRef(input.licenceRef, "licenceRef");
  if (input.rightsBasis === "licensed" && !licenceRef)
    fail("RIGHTS_REQUIRED", "licensed audio needs a licence reference");
  if (input.rightsBasis !== "licensed" && licenceRef)
    fail("VALIDATION", "licenceRef is only for licensed audio");
  return { rightsBasis: input.rightsBasis, rightsStatement: input.rightsStatement.trim(), licenceRef };
}

export function createPodcastService({
  now = () => Date.now(),
  idGen = (p) => `${p}_${randomUUID()}`,
  filePort = null,         // UNBOUND by default: no fake upload/ready
  streamPort = null,       // UNBOUND by default: no invented playback address
  entitlementPort = null,  // UNBOUND by default: members episodes stay shut
  writesEnabled = true,
  maxShowsPerCreator = 50,
  maxEpisodesPerShow = 1000,
  maxFollowsPerListener = 500,
  maxMediaBytes = 500 * 1024 * 1024,
} = {}) {
  if (filePort !== null &&
      (typeof filePort?.verifyUpload !== "function" ||
       typeof filePort?.processingStatus !== "function"))
    fail("VALIDATION", "filePort must expose verifyUpload() and processingStatus() or be null");
  if (streamPort !== null && typeof streamPort?.grant !== "function")
    fail("VALIDATION", "streamPort must expose grant() or be null");
  if (entitlementPort !== null && typeof entitlementPort?.check !== "function")
    fail("VALIDATION", "entitlementPort must expose check() or be null");
  void now; // ordering is by sequence; no wall-clock claim is made anywhere

  const shows = new Map();     // id -> show (tenantId inside; lookup checks tenant)
  const episodes = new Map();  // id -> episode
  const follows = new Map();   // tenant\0show\0listener -> {showId, listenerId, active}
  const progress = new Map();  // tenant\0episode\0listener -> progress record
  const auditLog = [];         // {seq, tenantId, type, actorId, showId, episodeId}
  const idempotency = new Map(); // tenant\0actor\0op\0key -> entity id
  let seq = 0;
  const audit = (tenantId, type, actorId, showId, episodeId = null) =>
    auditLog.push({ seq: ++seq, tenantId, type, actorId, showId, episodeId });
  // writesEnabled may be a live kill-switch function from the host.
  const assertWrites = () => {
    const on = typeof writesEnabled === "function" ? writesEnabled() : writesEnabled;
    if (!on) fail("MODULE_DISABLED", "writes disabled", 503);
  };

  const showIn = (a, showId) => {
    const s = shows.get(showId);
    if (!s || s.tenantId !== a.tenantId) fail("NOT_FOUND", "show not found", 404);
    return s;
  };
  const episodeIn = (a, episodeId) => {
    const e = episodes.get(episodeId);
    if (!e || e.tenantId !== a.tenantId) fail("NOT_FOUND", "episode not found", 404);
    return e;
  };
  const isManager = (a) => MANAGER_ROLES.has(a.role);
  const canSeeAll = (a, show) => show.ownerId === a.actorId || isManager(a);
  const episodesOf = (showId) => [...episodes.values()].filter((e) => e.showId === showId);
  const followerCount = (showId) =>
    [...follows.values()].filter((f) => f.showId === showId && f.active).length;
  const followKey = (a, showId) => `${a.tenantId}\0${showId}\0${a.actorId}`;

  function assertCreator(a, audience) {
    if (!CREATOR_ROLES.has(a.role)) fail("FORBIDDEN", "only a creator can do this", 403);
    if (a.ageBand === "minor") {
      if (!a.guardianConsent || audience === "adults_only")
        fail("CHILD_SAFETY", "a minor creator needs guardian consent and cannot make adults-only content", 403);
    } else if (a.ageBand !== "adult") {
      fail("CHILD_SAFETY", "age band must be established by the host session", 403);
    }
  }
  // Listening/following gate. Public metadata stays readable with an
  // unknown age band; anything that opens audio or a follow does not.
  function assertAudience(a, audience) {
    if (a.ageBand === "adult") return;
    if (a.ageBand === "minor") {
      if (audience === "adults_only" || !a.guardianConsent)
        fail("CHILD_SAFETY", "minor needs guardian consent and an age-appropriate episode", 403);
      return;
    }
    fail("CHILD_SAFETY", "age band must be established by the host session", 403);
  }
  async function assertAccess(a, ep) {
    if (ep.ownerId === a.actorId || isManager(a)) return;
    if (ep.access === "free") return;
    if (entitlementPort === null)
      fail("ENTITLEMENT_PORT_UNBOUND", "membership checking is not connected yet", 503);
    let verdict;
    try {
      verdict = await entitlementPort.check({
        tenantId: a.tenantId, actorId: a.actorId, showId: ep.showId,
        episodeId: ep.id, entitlementKey: `podcast:${ep.showId}`,
      });
    } catch { verdict = null; }
    if (!verdict || verdict.actorId !== a.actorId || verdict.episodeId !== ep.id ||
        typeof verdict.entitled !== "boolean")
      fail("ENTITLEMENT_UNAVAILABLE", "membership verdict did not echo this listener and episode", 503);
    if (!verdict.entitled) fail("MEMBERS_ONLY", "this episode is for members only", 403);
  }

  function episodeView(a, ep) {
    const privileged = ep.ownerId === a.actorId || isManager(a);
    const view = {
      id: ep.id, tenantId: ep.tenantId, showId: ep.showId, ownerId: ep.ownerId,
      seasonNumber: ep.seasonNumber, episodeNumber: ep.episodeNumber,
      titleBn: ep.titleBn, titleEn: ep.titleEn,
      descriptionBn: ep.descriptionBn, descriptionEn: ep.descriptionEn,
      access: ep.access, audience: ep.audience, state: ep.state,
      durationSec: ep.media?.durationSec ?? null,
      contentType: ep.media?.contentType ?? null,
      rightsDeclared: ep.rightsBasis !== null,
      // A members-only teaser is title, description and duration only:
      // transcript and playback stay shut until entitlement is verified.
      transcriptState: !(ep.transcriptBn || ep.transcriptEn) ? "absent"
        : ep.access === "members" && !privileged ? "members_only" : "available",
      transcriptBn: null, transcriptEn: null,
      streamState: ep.state !== "published" ? "not_published"
        : ep.access === "members" && !privileged
          ? (entitlementPort === null ? "entitlement_unbound" : "members_check_required")
          : streamPort === null ? "stream_unbound" : "available",
      // Deliberately no listen/play count: none is measured here.
    };
    if ((view.transcriptState === "available" && ep.state === "published") || privileged) {
      view.transcriptBn = ep.transcriptBn; view.transcriptEn = ep.transcriptEn;
      if (ep.transcriptBn || ep.transcriptEn) view.transcriptState = "available";
    }
    if (privileged) {
      view.rightsBasis = ep.rightsBasis;
      view.rightsStatement = ep.rightsStatement;
      view.licenceRef = ep.licenceRef;
    }
    if (ep.ownerId === a.actorId && ep.media) view.mediaRef = ep.media.mediaRef;
    return view;
  }
  function showView(a, show) {
    const all = episodesOf(show.id);
    const visible = canSeeAll(a, show) ? all : all.filter((e) => e.state === "published");
    visible.sort((x, y) => x.seasonNumber - y.seasonNumber || x.episodeNumber - y.episodeNumber);
    return {
      id: show.id, tenantId: show.tenantId, ownerId: show.ownerId, slug: show.slug,
      titleBn: show.titleBn, titleEn: show.titleEn,
      descriptionBn: show.descriptionBn, descriptionEn: show.descriptionEn,
      category: show.category, audience: show.audience, language: show.language,
      state: show.state,
      followerCount: followerCount(show.id), // real active-follow rows only
      publishedEpisodeCount: all.filter((e) => e.state === "published").length,
      following: follows.get(followKey(a, show.id))?.active === true,
      episodes: visible.map((e) => episodeView(a, e)),
    };
  }
  const idemGet = (a, op, input) => {
    if (!isStr(input.idempotencyKey)) return null;
    return idempotency.get(`${a.tenantId}\0${a.actorId}\0${op}\0${input.idempotencyKey}`) ?? null;
  };
  const idemSet = (a, op, input, id) => {
    if (isStr(input.idempotencyKey))
      idempotency.set(`${a.tenantId}\0${a.actorId}\0${op}\0${input.idempotencyKey}`, id);
  };

  return {
    fileBound: filePort !== null,
    streamBound: streamPort !== null,
    entitlementBound: entitlementPort !== null,

    createShow(actor, input = {}) {
      const a = actorOf(actor); assertWrites();
      allowOnly(input, new Set(["slug", "titleBn", "titleEn", "descriptionBn",
        "descriptionEn", "category", "audience", "language", "idempotencyKey"]));
      const prev = idemGet(a, "createShow", input);
      if (prev && shows.has(prev)) return showView(a, shows.get(prev));
      const audience = input.audience ?? "all_ages";
      if (!AUDIENCES.includes(audience)) fail("VALIDATION", "audience invalid");
      assertCreator(a, audience);
      if (!isStr(input.slug) || !SLUG_RE.test(input.slug))
        fail("VALIDATION", "slug must be a readable lowercase address name");
      const category = input.category ?? "other";
      if (!CATEGORIES.includes(category)) fail("VALIDATION", "category invalid");
      const language = input.language ?? "bn";
      if (!["bn", "en", "bn_en"].includes(language)) fail("VALIDATION", "language invalid");
      const titles = titlePair(input);
      for (const s of shows.values())
        if (s.tenantId === a.tenantId && s.slug === input.slug)
          fail("SLUG_TAKEN", "slug already taken in this tenant", 409);
      const mine = [...shows.values()].filter(
        (s) => s.tenantId === a.tenantId && s.ownerId === a.actorId && s.state === "active");
      if (mine.length >= maxShowsPerCreator) fail("LIMIT", "show limit reached", 429);
      const show = {
        id: idGen("psh"), tenantId: a.tenantId, ownerId: a.actorId, slug: input.slug,
        ...titles, category, audience, language, state: "active",
      };
      shows.set(show.id, show);
      idemSet(a, "createShow", input, show.id);
      audit(a.tenantId, "show_created", a.actorId, show.id);
      return showView(a, show);
    },

    createEpisode(actor, showId, input = {}) {
      const a = actorOf(actor); assertWrites();
      allowOnly(input, new Set(["seasonNumber", "episodeNumber", "titleBn", "titleEn",
        "descriptionBn", "descriptionEn", "access", "audience", "rightsBasis",
        "rightsStatement", "licenceRef", "idempotencyKey"]));
      const show = showIn(a, showId);
      if (show.ownerId !== a.actorId) fail("FORBIDDEN", "only the show owner adds episodes", 403);
      const prev = idemGet(a, "createEpisode", input);
      if (prev && episodes.has(prev)) return episodeView(a, episodes.get(prev));
      if (show.state !== "active") fail("INVALID_STATE", "a withdrawn show takes no episodes", 409);
      const audience = input.audience ?? show.audience;
      if (!AUDIENCES.includes(audience)) fail("VALIDATION", "audience invalid");
      // An episode may be stricter than its show, never looser: a show
      // declared adults-only cannot smuggle an all-ages episode.
      if (AUDIENCE_RANK[audience] < AUDIENCE_RANK[show.audience])
        fail("VALIDATION", "episode audience cannot be looser than the show audience");
      assertCreator(a, audience);
      const access = input.access ?? "free";
      if (!ACCESS_KINDS.includes(access)) fail("VALIDATION", "access invalid");
      const seasonNumber = input.seasonNumber ?? 1;
      if (!Number.isInteger(seasonNumber) || seasonNumber < 1 || seasonNumber > 1000)
        fail("VALIDATION", "seasonNumber invalid");
      if (!Number.isInteger(input.episodeNumber) || input.episodeNumber < 1 ||
          input.episodeNumber > 100000)
        fail("VALIDATION", "episodeNumber invalid");
      const titles = titlePair(input);
      // Rights may be declared now or later, but a partial declaration
      // is rejected whole rather than stored half-true.
      const rights = input.rightsBasis === undefined && input.rightsStatement === undefined &&
        input.licenceRef === undefined
        ? { rightsBasis: null, rightsStatement: null, licenceRef: null }
        : rightsOf(input);
      const siblings = episodesOf(show.id).filter((e) => e.state !== "withdrawn");
      if (siblings.some((e) => e.seasonNumber === seasonNumber &&
          e.episodeNumber === input.episodeNumber))
        fail("EPISODE_NUMBER_TAKEN", "episode number already used in this season", 409);
      if (siblings.length >= maxEpisodesPerShow) fail("LIMIT", "episode limit reached", 429);
      const ep = {
        id: idGen("pep"), tenantId: a.tenantId, showId: show.id, ownerId: a.actorId,
        seasonNumber, episodeNumber: input.episodeNumber, ...titles,
        access, audience, state: "draft", ...rights,
        transcriptBn: null, transcriptEn: null, media: null,
      };
      episodes.set(ep.id, ep);
      idemSet(a, "createEpisode", input, ep.id);
      audit(a.tenantId, "episode_created", a.actorId, show.id, ep.id);
      return episodeView(a, ep);
    },

    declareRights(actor, episodeId, input = {}) {
      const a = actorOf(actor); assertWrites();
      allowOnly(input, new Set(["rightsBasis", "rightsStatement", "licenceRef"]));
      const ep = episodeIn(a, episodeId);
      if (ep.ownerId !== a.actorId) fail("FORBIDDEN", "only the owner declares rights", 403);
      if (ep.state === "published" || ep.state === "withdrawn")
        fail("INVALID_STATE", "withdraw the episode before changing its rights declaration", 409);
      Object.assign(ep, rightsOf(input));
      audit(a.tenantId, "rights_declared", a.actorId, ep.showId, ep.id);
      return episodeView(a, ep);
    },

    setTranscript(actor, episodeId, input = {}) {
      const a = actorOf(actor); assertWrites();
      allowOnly(input, new Set(["transcriptBn", "transcriptEn"]));
      const ep = episodeIn(a, episodeId);
      if (ep.ownerId !== a.actorId) fail("FORBIDDEN", "only the owner sets the transcript", 403);
      if (ep.state === "withdrawn") fail("INVALID_STATE", "a withdrawn episode is closed", 409);
      const bn = optText(input.transcriptBn, 100000, "transcriptBn");
      const en = optText(input.transcriptEn, 100000, "transcriptEn");
      if (!bn && !en) fail("VALIDATION", "a Bangla or English transcript is required");
      ep.transcriptBn = bn; ep.transcriptEn = en;
      audit(a.tenantId, "transcript_set", a.actorId, ep.showId, ep.id);
      return episodeView(a, ep);
    },

    async attachMedia(actor, episodeId, input = {}) {
      const a = actorOf(actor); assertWrites();
      allowOnly(input, new Set(["mediaRef", "contentType", "sizeBytes"]));
      const ep = episodeIn(a, episodeId);
      if (ep.ownerId !== a.actorId) fail("FORBIDDEN", "only the owner attaches media", 403);
      if (!["draft", "processing_failed"].includes(ep.state))
        fail("INVALID_STATE", `cannot attach media to a ${ep.state} episode`, 409);
      if (ep.rightsBasis === null)
        fail("RIGHTS_REQUIRED", "declare rights before attaching audio", 422);
      const mediaRef = opaqueRef(input.mediaRef, "mediaRef");
      if (!AUDIO_TYPES.includes(input.contentType))
        fail("MEDIA_TYPE", "only approved audio types are accepted", 415);
      if (!Number.isSafeInteger(input.sizeBytes) || input.sizeBytes < 1)
        fail("VALIDATION", "sizeBytes invalid");
      if (input.sizeBytes > maxMediaBytes)
        fail("MEDIA_TOO_LARGE", "audio exceeds the size limit", 413);
      // Unbound port: honest 503, episode untouched in its draft state.
      if (filePort === null)
        fail("FILE_PORT_UNBOUND", "file verification is not connected yet", 503);
      let verdict;
      try {
        verdict = await filePort.verifyUpload({
          tenantId: a.tenantId, episodeId: ep.id, mediaRef,
          contentType: input.contentType, sizeBytes: input.sizeBytes,
        });
      } catch { verdict = null; }
      // Every check runs before any mutation, so a bad verdict (or a
      // state change while verification was in flight) changes nothing.
      if (!["draft", "processing_failed"].includes(ep.state))
        fail("INVALID_STATE", "episode state changed during verification", 409);
      if (!verdict || verdict.episodeId !== ep.id || verdict.mediaRef !== mediaRef ||
          verdict.contentType !== input.contentType || verdict.sizeBytes !== input.sizeBytes ||
          !Number.isSafeInteger(verdict.durationSec) || verdict.durationSec < 1 ||
          !CHECKSUM_RE.test(verdict.checksum ?? "") ||
          !["ready", "processing", "failed"].includes(verdict.status))
        fail("MEDIA_NOT_VERIFIED", "file verdict did not echo this episode and media", 422);
      for (const other of episodes.values()) {
        if (other.id !== ep.id && other.tenantId === a.tenantId &&
            other.media?.checksum === verdict.checksum)
          fail("MEDIA_DUPLICATE", "the same audio already exists on another episode", 409);
      }
      ep.media = {
        mediaRef, contentType: input.contentType, sizeBytes: input.sizeBytes,
        durationSec: verdict.durationSec, checksum: verdict.checksum,
      };
      ep.state = verdict.status === "ready" ? "ready"
        : verdict.status === "processing" ? "processing" : "processing_failed";
      audit(a.tenantId, `media_${ep.state}`, a.actorId, ep.showId, ep.id);
      return episodeView(a, ep);
    },

    async refreshProcessing(actor, episodeId, input = {}) {
      const a = actorOf(actor); assertWrites(); allowOnly(input, new Set());
      const ep = episodeIn(a, episodeId);
      if (ep.ownerId !== a.actorId && !isManager(a))
        fail("FORBIDDEN", "only the owner or a content manager checks processing", 403);
      if (ep.state !== "processing")
        fail("INVALID_STATE", `a ${ep.state} episode is not processing`, 409);
      if (filePort === null)
        fail("FILE_PORT_UNBOUND", "file verification is not connected yet", 503);
      let verdict;
      try {
        verdict = await filePort.processingStatus({
          tenantId: a.tenantId, episodeId: ep.id, mediaRef: ep.media.mediaRef,
        });
      } catch { verdict = null; }
      if (ep.state !== "processing")
        fail("INVALID_STATE", "episode state changed during the check", 409);
      if (!verdict || verdict.episodeId !== ep.id ||
          verdict.mediaRef !== ep.media.mediaRef ||
          verdict.checksum !== ep.media.checksum ||
          !["ready", "processing", "failed"].includes(verdict.status))
        fail("MEDIA_NOT_VERIFIED", "processing verdict did not echo this episode and media", 422);
      if (verdict.status === "ready") ep.state = "ready";
      else if (verdict.status === "failed") ep.state = "processing_failed";
      audit(a.tenantId, `processing_${ep.state}`, a.actorId, ep.showId, ep.id);
      return episodeView(a, ep);
    },

    publishEpisode(actor, episodeId, input = {}) {
      const a = actorOf(actor); assertWrites(); allowOnly(input, new Set());
      const ep = episodeIn(a, episodeId);
      if (ep.ownerId !== a.actorId) fail("FORBIDDEN", "only the owner publishes", 403);
      if (ep.state === "published") return episodeView(a, ep); // idempotent
      const show = showIn(a, ep.showId);
      if (show.state !== "active") fail("INVALID_STATE", "a withdrawn show cannot publish", 409);
      if (ep.rightsBasis === null)
        fail("RIGHTS_REQUIRED", "declare rights before publishing", 422);
      // Processing, failed, draft and withdrawn never appear published.
      if (ep.state !== "ready")
        fail("INVALID_STATE", `a ${ep.state} episode cannot publish`, 409);
      ep.state = "published";
      audit(a.tenantId, "episode_published", a.actorId, ep.showId, ep.id);
      return episodeView(a, ep);
    },

    withdrawEpisode(actor, episodeId, input = {}) {
      const a = actorOf(actor); allowOnly(input, new Set());
      // withdrawal works even if writes are disabled
      const ep = episodeIn(a, episodeId);
      if (ep.ownerId !== a.actorId && !isManager(a))
        fail("FORBIDDEN", "only the owner or a content manager withdraws", 403);
      if (ep.state === "withdrawn") return episodeView(a, ep); // idempotent
      ep.state = "withdrawn";
      audit(a.tenantId, "episode_withdrawn", a.actorId, ep.showId, ep.id);
      return episodeView(a, ep);
    },

    withdrawShow(actor, showId, input = {}) {
      const a = actorOf(actor); allowOnly(input, new Set());
      // withdrawal works even if writes are disabled
      const show = showIn(a, showId);
      if (show.ownerId !== a.actorId && !isManager(a))
        fail("FORBIDDEN", "only the owner or a content manager withdraws a show", 403);
      if (show.state === "withdrawn") return showView(a, show);
      show.state = "withdrawn";
      // Follows are kept (they are the listeners' own records and the
      // audit trail); the show simply leaves every public surface and
      // unfollowing still works. Nothing is hard-deleted here.
      audit(a.tenantId, "show_withdrawn", a.actorId, show.id);
      return showView(a, show);
    },

    getShowBySlug(actor, slug) {
      const a = actorOf(actor);
      const show = [...shows.values()].find(
        (s) => s.tenantId === a.tenantId && s.slug === slug);
      if (!show || (show.state !== "active" && !canSeeAll(a, show)))
        fail("NOT_FOUND", "show not found", 404);
      return showView(a, show);
    },

    listShows(actor) {
      const a = actorOf(actor);
      const out = [...shows.values()]
        .filter((s) => s.tenantId === a.tenantId && s.state === "active")
        .map((s) => { const v = showView(a, s); delete v.episodes; return v; });
      out.sort((x, y) => x.slug.localeCompare(y.slug));
      return { shows: out, total: out.length };
    },

    follow(actor, showId, input = {}) {
      const a = actorOf(actor); assertWrites();
      allowOnly(input, new Set(["idempotencyKey"]));
      const show = showIn(a, showId);
      if (show.state !== "active") fail("NOT_FOUND", "show not found", 404);
      if (show.ownerId === a.actorId)
        fail("FORBIDDEN", "a creator cannot follow their own show", 403);
      assertAudience(a, show.audience);
      const key = followKey(a, show.id);
      const existing = follows.get(key);
      if (existing?.active)
        return { showId: show.id, following: true, followerCount: followerCount(show.id) };
      const mine = [...follows.values()].filter(
        (f) => f.tenantId === a.tenantId && f.listenerId === a.actorId && f.active);
      if (mine.length >= maxFollowsPerListener) fail("LIMIT", "follow limit reached", 429);
      follows.set(key, { tenantId: a.tenantId, showId: show.id, listenerId: a.actorId, active: true });
      audit(a.tenantId, "show_followed", a.actorId, show.id);
      return { showId: show.id, following: true, followerCount: followerCount(show.id) };
    },

    unfollow(actor, showId, input = {}) {
      const a = actorOf(actor); allowOnly(input, new Set());
      // unfollowing works even if writes are disabled
      const show = showIn(a, showId);
      const existing = follows.get(followKey(a, show.id));
      if (existing?.active) {
        existing.active = false;
        audit(a.tenantId, "show_unfollowed", a.actorId, show.id);
      }
      return { showId: show.id, following: false, followerCount: followerCount(show.id) };
    },

    myFollows(actor) {
      const a = actorOf(actor);
      const out = [];
      for (const f of follows.values()) {
        if (f.tenantId !== a.tenantId || f.listenerId !== a.actorId || !f.active) continue;
        const show = shows.get(f.showId);
        if (!show) continue;
        const v = showView(a, show); delete v.episodes;
        out.push({ ...v, available: show.state === "active" });
      }
      return { shows: out, total: out.length };
    },

    async getTranscript(actor, episodeId) {
      const a = actorOf(actor);
      const ep = episodeIn(a, episodeId);
      const privileged = ep.ownerId === a.actorId || isManager(a);
      if (ep.state !== "published" && !privileged)
        fail("NOT_FOUND", "episode not found", 404);
      if (!privileged) { assertAudience(a, ep.audience); await assertAccess(a, ep); }
      // Absent transcript is an honest empty answer, never an error page
      // and never invented text.
      return {
        episodeId: ep.id,
        transcriptState: ep.transcriptBn || ep.transcriptEn ? "available" : "absent",
        transcriptBn: ep.transcriptBn, transcriptEn: ep.transcriptEn,
      };
    },

    async getStreamGrant(actor, episodeId) {
      const a = actorOf(actor);
      const ep = episodeIn(a, episodeId);
      const privileged = ep.ownerId === a.actorId || isManager(a);
      if (ep.state !== "published" && !privileged)
        fail("NOT_FOUND", "episode not found", 404);
      if (ep.state === "withdrawn") fail("NOT_FOUND", "episode not found", 404);
      if (!privileged) { assertAudience(a, ep.audience); await assertAccess(a, ep); }
      if (!ep.media || !["ready", "published"].includes(ep.state))
        fail("INVALID_STATE", "this episode has no playable media yet", 409);
      if (streamPort === null)
        fail("STREAM_PORT_UNBOUND", "playback is not connected yet", 503);
      let grant;
      try {
        grant = await streamPort.grant({
          tenantId: a.tenantId, actorId: a.actorId, episodeId: ep.id,
          mediaRef: ep.media?.mediaRef ?? null,
        });
      } catch { grant = null; }
      if (!grant || grant.status !== "granted" || grant.episodeId !== ep.id ||
          grant.actorId !== a.actorId || !isStr(grant.streamRef) ||
          grant.streamRef.length > 2000 ||
          !Number.isInteger(grant.expiresInSec) ||
          grant.expiresInSec < 60 || grant.expiresInSec > 3600)
        fail("STREAM_PORT_UNBOUND", "playback grant did not echo this listener and episode", 503);
      // The grant itself is never stored or audited, and issuing one is
      // not counted as a listen.
      audit(a.tenantId, "stream_granted", a.actorId, ep.showId, ep.id);
      return { episodeId: ep.id, streamRef: grant.streamRef, expiresInSec: grant.expiresInSec };
    },

    async recordProgress(actor, episodeId, input = {}) {
      const a = actorOf(actor); assertWrites();
      allowOnly(input, new Set(["positionSec"]));
      const ep = episodeIn(a, episodeId);
      if (ep.state !== "published") fail("NOT_FOUND", "episode not found", 404);
      assertAudience(a, ep.audience);
      await assertAccess(a, ep);
      const durationSec = ep.media.durationSec;
      if (!Number.isInteger(input.positionSec) || input.positionSec < 0 ||
          input.positionSec > durationSec)
        fail("VALIDATION", "positionSec must be within the episode duration");
      const key = `${a.tenantId}\0${ep.id}\0${a.actorId}`;
      const prev = progress.get(key);
      const rec = {
        tenantId: a.tenantId, episodeId: ep.id, showId: ep.showId, listenerId: a.actorId,
        positionSec: input.positionSec,
        maxPositionSec: Math.max(prev?.maxPositionSec ?? 0, input.positionSec),
        durationSec,
      };
      rec.completed = rec.maxPositionSec >= Math.ceil(durationSec * 0.95);
      progress.set(key, rec);
      return {
        episodeId: ep.id, positionSec: rec.positionSec,
        maxPositionSec: rec.maxPositionSec, durationSec, completed: rec.completed,
        listensMeasured: false, // progress is not a listen count
      };
    },

    myProgress(actor) {
      const a = actorOf(actor);
      const out = [...progress.values()]
        .filter((p) => p.tenantId === a.tenantId && p.listenerId === a.actorId)
        .map((p) => ({
          episodeId: p.episodeId, showId: p.showId, positionSec: p.positionSec,
          maxPositionSec: p.maxPositionSec, durationSec: p.durationSec,
          completed: p.completed,
          episodeAvailable: episodes.get(p.episodeId)?.state === "published",
        }));
      return { progress: out, total: out.length, listensMeasured: false };
    },

    auditTrail(actor) {
      const a = actorOf(actor);
      if (!isManager(a)) fail("FORBIDDEN", "audit trail is for content managers and admins", 403);
      const entries = auditLog.filter((e) => e.tenantId === a.tenantId);
      return { entries: entries.map((e) => ({ ...e })), total: entries.length };
    },

    stats(actor) {
      const a = actorOf(actor);
      if (!isManager(a)) fail("FORBIDDEN", "stats are for content managers and admins", 403);
      const myShows = [...shows.values()].filter((s) => s.tenantId === a.tenantId);
      const myEpisodes = [...episodes.values()].filter((e) => e.tenantId === a.tenantId);
      return {
        tenantId: a.tenantId,
        shows: myShows.length,
        activeShows: myShows.filter((s) => s.state === "active").length,
        episodes: myEpisodes.length,
        publishedEpisodes: myEpisodes.filter((e) => e.state === "published").length,
        activeFollows: [...follows.values()].filter(
          (f) => f.tenantId === a.tenantId && f.active).length,
        progressRecords: [...progress.values()].filter(
          (p) => p.tenantId === a.tenantId).length,
        listensMeasured: false,
        fileBound: filePort !== null, streamBound: streamPort !== null,
        entitlementBound: entitlementPort !== null,
        customers: 0, revenueMinor: 0, pilot: 0,
      };
    },
  };
}

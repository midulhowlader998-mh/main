// Search core (steps 136-140): the contract layer over the existing
// SearchService inverted index. Adds what the topic spec requires and
// the base module deliberately left to the host: an allowlist of
// searchable types (no social feed, no private messages), tenant +
// permission bound from the session actor, an index-update queue with
// honest lag state, immediate privacy removal with version tombstones,
// a curated Bangla<->English alias bridge, query bounds, per-actor rate
// limits, and an admin reindex that fails honestly without a source.
//
// Privacy rule inherited and preserved: visibility filtering happens
// inside the index before ranking, totals, facets, suggestions and
// corrections, so a document outside the viewer's permission cannot
// leak through any of them. There is no admin bypass.
//
// Honest limits: queue, tombstones and rate limits are per-process
// reference state (SQL shape in migrations/, shared limiter and queue
// worker are coordinator wiring); the alias bridge is a small curated
// list, not translation; no vector/semantic search is claimed.
import { SearchService } from "../service.js";
import { tokenize } from "../normalize.js";
import { fail } from "./errors.js";

export const SEARCH_TYPES = Object.freeze(["content", "course", "document", "person"]);
export const SEARCH_ROLES = Object.freeze(["member", "tenant_owner", "platform_admin"]);
const MAX_QUERY_CHARS = 200;
const MAX_QUERY_TERMS = 12;
const MAX_PAGE = 1000;
const MAX_PAGE_SIZE = 50;
const MAX_JOB_ATTEMPTS = 3;
const WINDOW_MS = 60_000;

// Curated Bangla<->English alias pairs (education/content vocabulary).
// Keys/values are stemmed through tokenize() so they match index terms.
const ALIAS_PAIRS = [
  ["কোর্স", "course"], ["গণিত", "mathematics"], ["গণিত", "math"],
  ["ইংরেজি", "english"], ["বাংলা", "bangla"], ["বিজ্ঞান", "science"],
  ["ইতিহাস", "history"], ["বই", "book"], ["শিক্ষক", "teacher"],
  ["ছাত্র", "student"], ["শিক্ষার্থী", "student"], ["পরীক্ষা", "exam"],
  ["নথি", "document"], ["মানুষ", "person"], ["বিষয়বস্তু", "content"],
  ["পাঠ", "lesson"], ["ব্যাকরণ", "grammar"], ["ভূগোল", "geography"],
  ["রসায়ন", "chemistry"], ["পদার্থ", "physics"], ["জীববিজ্ঞান", "biology"],
];
const ALIASES = new Map();
for (const [bn, en] of ALIAS_PAIRS) {
  const b = tokenize(bn)[0], e = tokenize(en)[0];
  if (!b || !e) continue;
  if (!ALIASES.has(b)) ALIASES.set(b, new Set());
  if (!ALIASES.has(e)) ALIASES.set(e, new Set());
  ALIASES.get(b).add(e);
  ALIASES.get(e).add(b);
}

// Index-time bridge: alias terms join the body index only, so a Bangla
// query finds an English document (and vice versa) while the stored
// title/tags stay exactly as the source wrote them.
function withAliases(doc) {
  const terms = new Set([
    ...tokenize(doc.title ?? ""),
    ...(doc.tags ?? []).flatMap((t) => tokenize(t)),
    ...tokenize(doc.body ?? ""),
  ]);
  const extra = new Set();
  for (const term of terms)
    for (const alias of ALIASES.get(term) ?? []) extra.add(alias);
  if (!extra.size) return doc;
  const body = `${(doc.body ?? "").slice(0, 99_000)} ${[...extra].join(" ")}`;
  return { ...doc, body };
}

const isStr = (v) => typeof v === "string" && v.length > 0;

function actorOf(actor) {
  const accountId = actor?.accountId ?? actor?.userId ?? null;
  if (!isStr(accountId)) fail("UNAUTHENTICATED");
  if (!SEARCH_ROLES.includes(actor?.role)) fail("FORBIDDEN");
  return { accountId, tenantId: actor?.tenantId ?? null, role: actor.role };
}

function versionOf(doc) {
  const v = doc?.version ?? 1;
  if (!Number.isInteger(v) || v < 1) fail("VALIDATION_FAILED", { field: "version" });
  return v;
}

export class SearchCoreService {
  #index;
  #sourcePort;
  #now;
  #limits;
  #queue = new Map();       // docId -> { doc, version, enqueuedAt, attempts }
  #sourceDocs = new Map();  // docId -> original doc (reindex preservation)
  #indexedVersion = new Map();
  #tombstones = new Map();  // docId -> removed-at version
  #hits = new Map();        // rate key -> timestamps[]
  #lastProcessedAt = null;
  #lastReindexAt = null;
  #lastErrorCode = null;

  constructor({ sourcePort = null, weights, now = () => Date.now(),
    searchPerMinute = 60, reindexPerMinute = 5 } = {}) {
    this.#index = new SearchService({ weights, now });
    this.#sourcePort = sourcePort;
    this.#now = now;
    this.#limits = { search: searchPerMinute, reindex: reindexPerMinute };
  }

  // ---- rate limit (per process; shared limiter is coordinator work) --
  #rateLimit(kind, accountId) {
    const key = `${kind}:${accountId}`;
    const now = this.#now();
    const hits = (this.#hits.get(key) ?? []).filter((t) => now - t < WINDOW_MS);
    if (hits.length >= this.#limits[kind]) {
      this.#hits.set(key, hits);
      fail("RATE_LIMITED",
        { retryAfterSec: Math.max(1, Math.ceil((hits[0] + WINDOW_MS - now) / 1000)) });
    }
    hits.push(now);
    this.#hits.set(key, hits);
  }

  // ---- indexing (host-only; never routed) ------------------------------
  #assertIndexable(doc) {
    if (!doc || typeof doc !== "object") fail("VALIDATION_FAILED");
    if (!SEARCH_TYPES.includes(doc.type)) fail("TYPE_NOT_ALLOWED", { type: doc.type ?? null });
    if (!isStr(doc.id) || !isStr(doc.title) || !isStr(doc.ownerId))
      fail("VALIDATION_FAILED", { field: "id/title/ownerId" });
  }

  #applyIndex(doc, version) {
    this.#index.indexDocument(withAliases(doc));
    this.#sourceDocs.set(doc.id, structuredClone(doc));
    this.#indexedVersion.set(doc.id, version);
    this.#tombstones.delete(doc.id);
    this.#lastProcessedAt = new Date(this.#now()).toISOString();
  }

  // Content changes queue for the index worker. Privacy narrowing does
  // not wait: a document that becomes private/shared/draft/archived is
  // applied immediately, so it cannot stay visible behind a lagging queue.
  enqueueIndex(doc) {
    // Fail closed: if a known document is re-submitted as an excluded
    // type (e.g. turned into a private message), the old searchable
    // copy is removed before the rejection, never left behind.
    if (doc && typeof doc === "object" && isStr(doc.id) &&
        !SEARCH_TYPES.includes(doc.type) && this.#sourceDocs.has(doc.id))
      this.enqueueRemove(doc.id,
        Number.isInteger(doc.version) && doc.version >= 1 ? doc.version : 1);
    this.#assertIndexable(doc);
    const version = versionOf(doc);
    const tomb = this.#tombstones.get(doc.id);
    if (tomb !== undefined && version <= tomb)
      return { accepted: false, reason: "stale_version", id: doc.id };
    const indexed = this.#indexedVersion.get(doc.id);
    if (indexed !== undefined && version < indexed)
      return { accepted: false, reason: "stale_version", id: doc.id };
    const narrowing = (doc.status ?? "published") !== "published" ||
      ["private", "shared"].includes(doc.visibility ?? "private");
    if (narrowing) {
      this.#queue.delete(doc.id);
      // Remove first: if the narrowed document is itself invalid, the
      // old wider-visibility copy must not survive the failure.
      this.#index.removeDocument(doc.id);
      this.#applyIndex(doc, version);
      return { accepted: true, immediate: true, id: doc.id, pendingJobs: this.#queue.size };
    }
    this.#queue.set(doc.id,
      { doc: structuredClone(doc), version, enqueuedAt: this.#now(), attempts: 0 });
    return { accepted: true, immediate: false, id: doc.id, pendingJobs: this.#queue.size };
  }

  // Deletion is immediate, kill switch or queue lag notwithstanding,
  // and leaves a tombstone so a stale upsert cannot resurrect it.
  enqueueRemove(id, version = 1) {
    if (!isStr(id)) fail("VALIDATION_FAILED", { field: "id" });
    if (!Number.isInteger(version) || version < 1)
      fail("VALIDATION_FAILED", { field: "version" });
    this.#queue.delete(id);
    const removed = this.#index.removeDocument(id);
    this.#sourceDocs.delete(id);
    this.#indexedVersion.delete(id);
    this.#tombstones.set(id, Math.max(version, this.#tombstones.get(id) ?? 0));
    return { accepted: true, immediate: true, id, removed, pendingJobs: this.#queue.size };
  }

  processQueue({ limit = 100 } = {}) {
    let processed = 0, failed = 0, deadLettered = 0;
    for (const [id, job] of [...this.#queue.entries()].slice(0, limit)) {
      try {
        this.#applyIndex(job.doc, job.version);
        this.#queue.delete(id);
        processed++;
      } catch (e) {
        failed++;
        job.attempts++;
        this.#lastErrorCode = e.code ?? "INTERNAL";
        if (job.attempts >= MAX_JOB_ATTEMPTS) {
          this.#queue.delete(id);
          deadLettered++;
        }
      }
    }
    return { processed, failed, deadLettered, pendingJobs: this.#queue.size };
  }

  // ---- state ------------------------------------------------------------
  indexState(actor) {
    const lagging = this.#queue.size > 0;
    if (actor?.role !== "platform_admin") return { lagging, stale: lagging };
    return {
      lagging, stale: lagging,
      pendingJobs: this.#queue.size,
      documents: this.#index.stats().documents,
      lastProcessedAt: this.#lastProcessedAt,
      lastReindexAt: this.#lastReindexAt,
      lastErrorCode: this.#lastErrorCode,
      state: lagging ? "lagging" : this.#lastErrorCode ? "error" : "ready",
    };
  }

  // ---- search -------------------------------------------------------------
  search(actor, { q = "", type = null, page = 1, pageSize = 20 } = {}) {
    const who = actorOf(actor);
    this.#rateLimit("search", who.accountId);
    if (typeof q !== "string") fail("VALIDATION_FAILED", { field: "q" });
    if (q.length > MAX_QUERY_CHARS) fail("QUERY_TOO_LONG", { maxChars: MAX_QUERY_CHARS });
    if (type !== null && type !== undefined && type !== "" && !SEARCH_TYPES.includes(type))
      fail("TYPE_NOT_ALLOWED", { type });
    if (!Number.isInteger(page) || page < 1 || page > MAX_PAGE) fail("INVALID_PAGE");
    if (!Number.isInteger(pageSize) || pageSize < 1) fail("INVALID_PAGE");
    const size = Math.min(MAX_PAGE_SIZE, pageSize);
    const state = this.indexState(who);
    const base = { type: type || null, page, pageSize: size, indexState: state };

    if (q.trim() === "")
      return { ...base, total: 0, results: [], facets: { type: [] },
        corrections: [], suggestions: [], emptyQuery: true };
    if (tokenize(q).length > MAX_QUERY_TERMS)
      fail("QUERY_TOO_MANY_TERMS", { maxTerms: MAX_QUERY_TERMS });

    // Viewer is bound from the session only; any tenant/user identity in
    // the request is ignored by construction (it is never read here).
    const viewer = { userId: who.accountId, tenantId: who.tenantId };
    let found;
    try {
      found = this.#index.search(q, {
        viewer,
        filters: { types: type ? [type] : [...SEARCH_TYPES] },
        facets: ["type"],
        limit: size,
        offset: (page - 1) * size,
      });
    } catch (e) {
      if (e.code === "SEARCH_DISABLED") fail("SEARCH_DISABLED");
      throw e;
    }
    const suggestions = found.total === 0
      ? this.#index.suggest(q.trim().split(/\s+/).at(-1), { viewer, limit: 5 })
      : [];
    return {
      ...base,
      total: found.total,
      facets: found.facets,
      corrections: found.corrections,
      suggestions,
      emptyQuery: false,
      // Minimal result shape: no body, no tenantId, no owner internals.
      results: found.results.map((r) => ({
        id: r.id, type: r.type, title: r.title, tags: r.tags,
        category: r.category, language: r.language,
        publishedAt: r.publishedAt, score: r.score,
      })),
    };
  }

  // ---- admin reindex --------------------------------------------------------
  async reindex(actor, { tenantId = null } = {}) {
    const who = actorOf(actor);
    if (who.role !== "platform_admin") fail("FORBIDDEN");
    this.#rateLimit("reindex", who.accountId);
    if (!this.#sourcePort?.listDocuments) fail("REINDEX_SOURCE_NOT_CONFIGURED");

    let source;
    try {
      source = await this.#sourcePort.listDocuments({ tenantId });
    } catch {
      fail("REINDEX_SOURCE_INVALID");
    }
    if (!Array.isArray(source)) fail("REINDEX_SOURCE_INVALID");

    // Build the replacement fully before swapping: any invalid source
    // document leaves the live index untouched.
    const fresh = new SearchService({ now: this.#now });
    const kill = this.#index.snapshotState();
    const nextSource = new Map();
    const nextVersions = new Map();
    let indexed = 0, skippedExcludedType = 0;
    const put = (doc) => {
      fresh.indexDocument(withAliases(doc));
      nextSource.set(doc.id, structuredClone(doc));
      nextVersions.set(doc.id, versionOf(doc));
    };
    try {
      if (tenantId !== null)
        for (const doc of this.#sourceDocs.values())
          if ((doc.tenantId ?? null) !== tenantId) put(doc);
      for (const doc of source) {
        if (!SEARCH_TYPES.includes(doc?.type)) { skippedExcludedType++; continue; }
        if (tenantId !== null && (doc.tenantId ?? null) !== tenantId)
          fail("REINDEX_SOURCE_INVALID", { reason: "tenant_scope" });
        this.#assertIndexable(doc);
        put(doc);
        indexed++;
      }
    } catch (e) {
      this.#lastErrorCode = "REINDEX_SOURCE_INVALID";
      if (e.code === "REINDEX_SOURCE_INVALID") throw e;
      fail("REINDEX_SOURCE_INVALID");
    }
    fresh.setKillSwitch(kill.killed);
    for (const t of kill.killedTenants) fresh.setKillSwitch(true, { tenantId: t });

    this.#index = fresh;
    this.#sourceDocs = nextSource;
    this.#indexedVersion = nextVersions;
    if (tenantId === null) {
      this.#queue.clear();
      this.#tombstones.clear();
    } else {
      for (const [id, job] of this.#queue)
        if ((job.doc.tenantId ?? null) === tenantId) this.#queue.delete(id);
    }
    this.#lastReindexAt = new Date(this.#now()).toISOString();
    this.#lastErrorCode = null;
    return { indexed, skippedExcludedType, tenantId,
      indexState: this.indexState(who) };
  }
}

// Search/discovery service: in-memory inverted index reference implementation.
// Privacy is enforced BEFORE ranking, facet counting, totals and suggestions,
// and BM25 document frequencies are computed over viewer-visible docs only,
// so private documents cannot leak through results, counts, facets,
// corrections, suggestions, or scores. There is no admin bypass in search:
// a private doc is visible to its owner (and explicit sharedWith) only.
//
// Honest limits: single-process in-memory index (swap Maps for the tables in
// migrations/ keeping the same visibility rules); typo expansion scans the
// vocabulary; no vector/semantic search. Parent app wires HTTP/auth and
// supplies viewer + reputation; nothing here claims a live search cluster.

import { SearchError } from "./errors.js";
import { tokenize, normalizePhrase, detectLanguage } from "./normalize.js";
import { expandTerm } from "./typo.js";
import { bm25, recencyScore, combineScore, validateWeights, FIELD_WEIGHTS } from "./ranking.js";

export const VISIBILITIES = Object.freeze(["public", "tenant", "shared", "private"]);
export const DOC_STATUSES = Object.freeze(["published", "draft", "archived"]);
const MAX_TITLE = 500, MAX_BODY = 100_000, MAX_TAGS = 50, MAX_LIMIT = 100;
const FILTER_KEYS = new Set(["type", "types", "category", "language", "tenantId",
  "tag", "tags", "level", "minPriceMinor", "maxPriceMinor", "publishedAfter", "publishedBefore"]);
const FACET_KEYS = new Set(["type", "category", "language", "level", "tags", "tenantId"]);

const isStr = (v) => typeof v === "string" && v.length > 0;

export function canView(doc, viewer) {
  const uid = viewer?.userId ?? null;
  if (doc.status !== "published") return uid !== null && uid === doc.ownerId;
  switch (doc.visibility) {
    case "public": return true;
    case "private": return uid !== null && uid === doc.ownerId;
    case "shared":
      return uid !== null && (uid === doc.ownerId || doc.sharedWith.includes(uid));
    case "tenant":
      return (uid !== null && uid === doc.ownerId) ||
        (viewer?.tenantId != null && doc.tenantId != null && viewer.tenantId === doc.tenantId);
    default: return false; // unknown visibility: fail closed
  }
}

function validateDocument(input) {
  const bad = (m) => { throw new SearchError("INVALID_DOCUMENT", m); };
  if (!input || typeof input !== "object") bad("document must be an object");
  if (!isStr(input.id)) bad("id is required");
  if (!isStr(input.title) || input.title.length > MAX_TITLE) bad("title required, <= 500 chars");
  if (input.body !== undefined && (typeof input.body !== "string" || input.body.length > MAX_BODY))
    bad("body must be a string <= 100000 chars");
  if (!isStr(input.type)) bad("type is required");
  if (!isStr(input.ownerId)) bad("ownerId is required");
  const visibility = input.visibility ?? "private"; // default: safest
  if (!VISIBILITIES.includes(visibility)) bad(`visibility must be one of ${VISIBILITIES.join(",")}`);
  const status = input.status ?? "published";
  if (!DOC_STATUSES.includes(status)) bad(`status must be one of ${DOC_STATUSES.join(",")}`);
  if (visibility === "tenant" && !isStr(input.tenantId)) bad("tenant visibility requires tenantId");
  const tags = input.tags ?? [];
  if (!Array.isArray(tags) || tags.length > MAX_TAGS || tags.some((t) => !isStr(t)))
    bad("tags must be an array of <= 50 non-empty strings");
  const sharedWith = input.sharedWith ?? [];
  if (!Array.isArray(sharedWith) || sharedWith.some((t) => !isStr(t)))
    bad("sharedWith must be an array of user ids");
  const reputation = input.reputation ?? 0;
  if (typeof reputation !== "number" || !(reputation >= 0 && reputation <= 1))
    bad("reputation must be a number in 0..1 (normalized by the caller)");
  const publishedAt = input.publishedAt ?? input.createdAt ?? null;
  const publishedAtMs = publishedAt === null ? null : Date.parse(publishedAt);
  if (publishedAt !== null && !Number.isFinite(publishedAtMs)) bad("publishedAt must be a valid date");
  if (input.priceMinor !== undefined &&
      (!Number.isInteger(input.priceMinor) || input.priceMinor < 0))
    bad("priceMinor must be a non-negative integer (minor units)");
  for (const k of ["category", "language", "level", "tenantId"])
    if (input[k] !== undefined && input[k] !== null && !isStr(input[k])) bad(`${k} must be a string`);
  return {
    id: input.id, type: input.type, title: input.title, body: input.body ?? "",
    tags: [...tags], ownerId: input.ownerId, tenantId: input.tenantId ?? null,
    visibility, status, sharedWith: [...sharedWith], reputation,
    category: input.category ?? null, level: input.level ?? null,
    language: input.language ?? detectLanguage(`${input.title} ${input.body ?? ""}`),
    priceMinor: input.priceMinor ?? null,
    publishedAt: publishedAtMs === null ? null : new Date(publishedAtMs).toISOString(),
    publishedAtMs,
  };
}

export class SearchService {
  #docs = new Map();      // id -> stored doc (+ field token counts/lengths)
  #postings = new Map();  // term -> Map(docId -> {title,tags,body} tf)
  #killed = false;
  #killedTenants = new Set();
  #weights;
  #now;

  constructor({ enabled = true, weights, now = () => Date.now() } = {}) {
    this.#killed = !enabled;
    this.#weights = validateWeights(weights);
    this.#now = now;
  }

  // ---- kill switch -------------------------------------------------------
  setKillSwitch(killed, { tenantId = null } = {}) {
    if (tenantId === null) this.#killed = Boolean(killed);
    else if (killed) this.#killedTenants.add(tenantId);
    else this.#killedTenants.delete(tenantId);
    return this.isEnabled(tenantId);
  }
  isEnabled(tenantId = null) {
    return !this.#killed && (tenantId === null || !this.#killedTenants.has(tenantId));
  }
  #assertEnabled(tenantId = null) {
    if (!this.isEnabled(tenantId))
      throw new SearchError("SEARCH_DISABLED", "search is disabled by kill switch");
  }

  // ---- indexing ----------------------------------------------------------
  indexDocument(input) {
    this.#assertEnabled(input?.tenantId ?? null);
    const doc = validateDocument(input); // validate before touching the index
    if (this.#docs.has(doc.id)) this.#removeFromIndex(doc.id);
    const fields = {
      title: tokenize(doc.title),
      tags: doc.tags.flatMap((t) => tokenize(t)),
      body: tokenize(doc.body),
    };
    const stored = { ...doc, fieldLens: {
      title: fields.title.length, tags: fields.tags.length, body: fields.body.length } };
    this.#docs.set(doc.id, stored);
    for (const [field, tokens] of Object.entries(fields)) {
      for (const term of tokens) {
        let posting = this.#postings.get(term);
        if (!posting) this.#postings.set(term, (posting = new Map()));
        let tf = posting.get(doc.id);
        if (!tf) posting.set(doc.id, (tf = { title: 0, tags: 0, body: 0 }));
        tf[field]++;
      }
    }
    return { id: doc.id, indexedTerms: new Set(Object.values(fields).flat()).size };
  }

  indexMany(docs) {
    if (!Array.isArray(docs)) throw new SearchError("INVALID_DOCUMENT", "docs must be an array");
    return docs.map((d) => this.indexDocument(d));
  }

  // Removal always works, even while killed: privacy deletion must not wait.
  removeDocument(id) {
    if (!this.#docs.has(id)) return false;
    this.#removeFromIndex(id);
    return true;
  }
  #removeFromIndex(id) {
    this.#docs.delete(id);
    for (const [term, posting] of this.#postings) {
      if (posting.delete(id) && posting.size === 0) this.#postings.delete(term);
    }
  }

  stats() {
    return { documents: this.#docs.size, terms: this.#postings.size,
      enabled: this.isEnabled(), killedTenants: [...this.#killedTenants] };
  }

  // Whole-store snapshot in plain records (write-through seam, like
  // books/reputation snapshot()): documents without derived index
  // fields, plus the kill-switch state.
  snapshotState() {
    return {
      documents: [...this.#docs.values()].map(
        ({ fieldLens, publishedAtMs, ...doc }) => structuredClone(doc)),
      killed: this.#killed,
      killedTenants: [...this.#killedTenants],
    };
  }
  restoreState(state) {
    this.#docs.clear();
    this.#postings.clear();
    this.#killed = false;
    this.#killedTenants = new Set();
    for (const doc of state.documents ?? []) this.indexDocument(doc);
    this.#killed = Boolean(state.killed);
    this.#killedTenants = new Set(state.killedTenants ?? []);
    return this;
  }

  // ---- internals ---------------------------------------------------------
  #visibleDocs(viewer) {
    return [...this.#docs.values()].filter((d) => canView(d, viewer));
  }
  #visibleDf(term, viewer) {
    const posting = this.#postings.get(term);
    if (!posting) return 0;
    let n = 0;
    for (const id of posting.keys()) if (canView(this.#docs.get(id), viewer)) n++;
    return n;
  }

  #applyFilters(docs, filters) {
    for (const k of Object.keys(filters))
      if (!FILTER_KEYS.has(k)) throw new SearchError("INVALID_FILTER", `unknown filter: ${k}`);
    const after = filters.publishedAfter ? Date.parse(filters.publishedAfter) : null;
    const before = filters.publishedBefore ? Date.parse(filters.publishedBefore) : null;
    if ((filters.publishedAfter && !Number.isFinite(after)) ||
        (filters.publishedBefore && !Number.isFinite(before)))
      throw new SearchError("INVALID_FILTER", "publishedAfter/publishedBefore must be valid dates");
    return docs.filter((d) =>
      (filters.type === undefined || d.type === filters.type) &&
      (filters.types === undefined || filters.types.includes(d.type)) &&
      (filters.category === undefined || d.category === filters.category) &&
      (filters.language === undefined || d.language === filters.language) &&
      (filters.level === undefined || d.level === filters.level) &&
      (filters.tenantId === undefined || d.tenantId === filters.tenantId) &&
      (filters.tag === undefined || d.tags.includes(filters.tag)) &&
      (filters.tags === undefined || filters.tags.every((t) => d.tags.includes(t))) &&
      (filters.minPriceMinor === undefined ||
        (d.priceMinor !== null && d.priceMinor >= filters.minPriceMinor)) &&
      (filters.maxPriceMinor === undefined ||
        (d.priceMinor !== null && d.priceMinor <= filters.maxPriceMinor)) &&
      (after === null || (d.publishedAtMs !== null && d.publishedAtMs >= after)) &&
      (before === null || (d.publishedAtMs !== null && d.publishedAtMs <= before)));
  }

  #facets(docs, facetKeys) {
    const out = {};
    for (const key of facetKeys) {
      if (!FACET_KEYS.has(key)) throw new SearchError("INVALID_FILTER", `unknown facet: ${key}`);
      const counts = new Map();
      for (const d of docs) {
        const values = key === "tags" ? d.tags : [d[key]];
        for (const v of values) if (v !== null && v !== undefined)
          counts.set(v, (counts.get(v) ?? 0) + 1);
      }
      out[key] = [...counts.entries()]
        .map(([value, count]) => ({ value, count }))
        .sort((a, b) => b.count - a.count || String(a.value).localeCompare(String(b.value)));
    }
    return out;
  }

  // ---- search ------------------------------------------------------------
  search(query, { viewer = null, filters = {}, facets = [], limit = 20,
    offset = 0, mode = "all", sort = "relevance" } = {}) {
    this.#assertEnabled(viewer?.tenantId ?? null);
    if (typeof query !== "string") throw new SearchError("INVALID_QUERY", "query must be a string");
    if (!["all", "any"].includes(mode)) throw new SearchError("INVALID_QUERY", "mode must be all|any");
    if (!["relevance", "newest", "oldest", "reputation"].includes(sort))
      throw new SearchError("INVALID_QUERY", "sort must be relevance|newest|oldest|reputation");
    limit = Math.min(MAX_LIMIT, Math.max(1, Math.trunc(limit) || 20));
    offset = Math.max(0, Math.trunc(offset) || 0);

    const visible = this.#visibleDocs(viewer);
    const visibleIds = new Set(visible.map((d) => d.id));
    const queryTerms = [...new Set(tokenize(query))];
    const corrections = [];
    let matched; // Map docId -> relevanceRaw

    if (query.trim() === "") {
      matched = new Map(visible.map((d) => [d.id, 0])); // browse mode
    } else if (queryTerms.length === 0) {
      matched = new Map(); // stopword/punctuation-only query: no results, not browse-all
    } else {
      const avgLen = { title: 0, tags: 0, body: 0 };
      for (const d of visible) for (const f of Object.keys(avgLen)) avgLen[f] += d.fieldLens[f];
      for (const f of Object.keys(avgLen)) avgLen[f] = visible.length ? avgLen[f] / visible.length : 0;

      const perTerm = queryTerms.map((term) => {
        const expansions = expandTerm(term, this.#postings.keys(),
          (t) => this.#visibleDf(t, viewer));
        if (expansions.length && expansions[0].kind !== "exact")
          corrections.push({ from: term, to: expansions.map((e) => e.term) });
        const scores = new Map();
        for (const exp of expansions) {
          for (const [docId, tf] of this.#postings.get(exp.term) ?? []) {
            if (!visibleIds.has(docId)) continue;
            const doc = this.#docs.get(docId);
            let s = 0;
            for (const f of Object.keys(FIELD_WEIGHTS))
              s += FIELD_WEIGHTS[f] * bm25({ tf: tf[f], docLen: doc.fieldLens[f],
                avgDocLen: avgLen[f], df: exp.df, docCount: visible.length });
            scores.set(docId, Math.max(scores.get(docId) ?? 0, s * exp.penalty));
          }
        }
        return scores;
      });

      matched = new Map();
      const candidateIds = mode === "all"
        ? [...(perTerm[0]?.keys() ?? [])].filter((id) => perTerm.every((m) => m.has(id)))
        : [...new Set(perTerm.flatMap((m) => [...m.keys()]))];
      const phrase = normalizePhrase(query);
      for (const id of candidateIds) {
        let raw = perTerm.reduce((sum, m) => sum + (m.get(id) ?? 0), 0);
        if (phrase && normalizePhrase(this.#docs.get(id).title).includes(phrase)) raw *= 1.5;
        matched.set(id, raw);
      }
    }

    const matchedDocs = this.#applyFilters(
      [...matched.keys()].map((id) => this.#docs.get(id)), filters);
    const facetCounts = this.#facets(matchedDocs, facets);
    const now = this.#now();

    const results = matchedDocs.map((doc) => {
      const breakdown = combineScore({
        relevanceRaw: matched.get(doc.id) ?? 0,
        recency: recencyScore(doc.publishedAtMs, now),
        reputation: doc.reputation, weights: this.#weights });
      return { doc, score: breakdown.total, breakdown };
    });
    const byId = (a, b) => a.doc.id.localeCompare(b.doc.id);
    results.sort((a, b) =>
      sort === "newest" ? (b.doc.publishedAtMs ?? 0) - (a.doc.publishedAtMs ?? 0) || byId(a, b)
      : sort === "oldest" ? (a.doc.publishedAtMs ?? 0) - (b.doc.publishedAtMs ?? 0) || byId(a, b)
      : sort === "reputation" ? b.doc.reputation - a.doc.reputation || b.score - a.score || byId(a, b)
      : b.score - a.score || byId(a, b));

    return {
      total: results.length,
      limit, offset, corrections,
      facets: facetCounts,
      results: results.slice(offset, offset + limit).map(({ doc, score, breakdown }) => ({
        id: doc.id, type: doc.type, title: doc.title, tags: doc.tags,
        category: doc.category, language: doc.language, level: doc.level,
        tenantId: doc.tenantId, priceMinor: doc.priceMinor,
        publishedAt: doc.publishedAt, score: Number(score.toFixed(6)),
        scoreBreakdown: { relevance: Number(breakdown.relevance.toFixed(6)),
          recency: Number(breakdown.recency.toFixed(6)), reputation: breakdown.reputation },
      })),
    };
  }

  // Prefix suggestions from viewer-visible vocabulary only.
  suggest(prefix, { viewer = null, limit = 10 } = {}) {
    this.#assertEnabled(viewer?.tenantId ?? null);
    const terms = tokenize(prefix ?? "", { stem: false });
    const needle = terms[terms.length - 1] ?? "";
    if (!needle) return [];
    const out = [];
    for (const term of this.#postings.keys()) {
      if (!term.startsWith(needle)) continue;
      const df = this.#visibleDf(term, viewer);
      if (df > 0) out.push({ term, count: df });
    }
    return out.sort((a, b) => b.count - a.count || a.term.localeCompare(b.term))
      .slice(0, Math.min(MAX_LIMIT, Math.max(1, Math.trunc(limit) || 10)));
  }
}

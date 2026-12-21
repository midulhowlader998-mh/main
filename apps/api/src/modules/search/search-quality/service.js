// Steps 506-510 search quality. Quality layer in its own submodule; the
// existing search module is read-only and only its tokeniser / typo / BM25
// primitives are reused. Ranking uses real signals only: field-weighted
// BM25 over viewer-visible documents, exact phrase, match kind
// (exact > synonym/transliteration > prefix/typo) and a host-verified
// rating shrunk by its real sample count. There is no paid-boost, view,
// like or popularity input anywhere: submitting one is rejected, and
// sponsored documents are indexed only with advertiser + disclosure
// labels, returned in a separate labelled section, and never change the
// organic score or order. Visibility is applied before ranking, totals,
// facets, suggestions, corrections and document frequencies, so private,
// draft, deleted and other-tenant documents cannot leak through counts
// or scores. Raw queries are never stored or logged: zero-result records
// keep scrubbed normalised tokens only (no actor, no address), and a
// query carrying personal data is counted redacted with no tokens kept.
import { createHash } from "node:crypto";
import { tokenize, normalizePhrase, detectLanguage } from "../normalize.js";
import { expandTerm } from "../typo.js";
import { bm25 } from "../ranking.js";
import { fail } from "./errors.js";

export const DOC_TYPES = Object.freeze(["course", "book", "institution", "theme", "plugin", "service", "content"]);
export const VISIBILITIES = Object.freeze(["public", "tenant", "shared", "private"]);
export const DOC_STATUSES = Object.freeze(["published", "draft", "archived", "deleted"]);
const FIELD_WEIGHTS = Object.freeze({ title: 3, tags: 2, body: 1 });
const KIND_PENALTY = Object.freeze({ exact: 1, synonym: 0.75, transliteration: 0.75, prefix: 0.8, typo: 0.6 });
const MAX_QUERY_CHARS = 200, MAX_QUERY_TERMS = 12, MAX_LIMIT = 50, MAX_SPONSORED = 2;
const FORBIDDEN = new Set(["paidBoost", "boost", "bid", "bidMinor", "views", "viewCount",
  "likes", "likeCount", "popularity", "clicks", "clickCount", "score", "rank",
  "rating", "qualityScore", "isVerified", "verified", "tenantIdOverride"]);
// Small curated dictionary; tenant admins extend it per tenant. It is a
// recall aid, not a claim of complete Bangla morphology.
const BUILTIN_GROUPS = Object.freeze([
  { kind: "synonym", terms: ["কোর্স", "course"] },
  { kind: "synonym", terms: ["বই", "book"] },
  { kind: "synonym", terms: ["গণিত", "mathematics", "math"] },
  { kind: "synonym", terms: ["ইংরেজি", "english"] },
  { kind: "synonym", terms: ["বিজ্ঞান", "science"] },
  { kind: "synonym", terms: ["শিক্ষক", "teacher"] },
  { kind: "synonym", terms: ["প্রতিষ্ঠান", "institution", "school", "স্কুল"] },
  { kind: "synonym", terms: ["থিম", "theme"] },
  { kind: "synonym", terms: ["প্লাগইন", "plugin"] },
  { kind: "transliteration", terms: ["গণিত", "gonit"] },
  { kind: "transliteration", terms: ["বাংলা", "bangla"] },
  { kind: "transliteration", terms: ["শিক্ষা", "shikkha", "shikha"] },
  { kind: "transliteration", terms: ["কোর্স", "course", "kors"] },
]);
const isStr = (v) => typeof v === "string" && v.trim().length > 0;
const key = (tenantId, id) => `${tenantId ?? ""}\u0000${id}`;
const PII = /[^\s@]+@[^\s@]+\.[^\s@]+|https?:\/\/|www\.|(?:\+?\d[\s-]?){7,}\d/;
const scrubTokens = (tokens) => tokens.filter((t) =>
  [...t].length <= 40 && !/^\d{7,}$/.test(t) && !/^[a-z0-9]{24,}$/.test(t));

function rejectForbidden(input) {
  for (const k of Object.keys(input ?? {}))
    if (FORBIDDEN.has(k)) fail("FORBIDDEN_FIELD", `field not accepted: ${k}`);
}
function validateDocument(input) {
  rejectForbidden(input);
  const bad = (m) => fail("VALIDATION", m);
  if (!input || typeof input !== "object") bad("document must be an object");
  if (!isStr(input.id) || input.id.length > 128) bad("id is required");
  if (!isStr(input.titleBn) && !isStr(input.titleEn)) bad("a Bangla or English title is required");
  for (const f of ["titleBn", "titleEn"]) if (input[f] !== undefined && (!isStr(input[f]) || input[f].length > 500)) bad(`${f} invalid`);
  for (const f of ["bodyBn", "bodyEn"]) if (input[f] !== undefined && (typeof input[f] !== "string" || input[f].length > 100000)) bad(`${f} invalid`);
  if (!DOC_TYPES.includes(input.type)) bad(`type must be one of ${DOC_TYPES.join(",")}`);
  if (!isStr(input.ownerId)) bad("ownerId is required");
  const tenantId = input.tenantId ?? null;
  if (tenantId !== null && !isStr(tenantId)) bad("tenantId invalid");
  const visibility = input.visibility ?? "private";
  if (!VISIBILITIES.includes(visibility)) bad("visibility invalid");
  if (visibility === "tenant" && !tenantId) bad("tenant visibility requires tenantId");
  if (tenantId === null && visibility !== "public" && visibility !== "private")
    bad("platform documents are public or owner-private");
  const status = input.status ?? "published";
  if (!DOC_STATUSES.includes(status)) bad("status invalid");
  const tags = input.tags ?? [];
  if (!Array.isArray(tags) || tags.length > 50 || tags.some((t) => !isStr(t) || t.length > 80)) bad("tags invalid");
  const sharedWith = input.sharedWith ?? [];
  if (!Array.isArray(sharedWith) || sharedWith.length > 500 || sharedWith.some((t) => !isStr(t))) bad("sharedWith invalid");
  const version = input.version ?? 1;
  if (!Number.isInteger(version) || version < 1) bad("version must be a positive integer");
  // Verified rating comes from the host only (indexing is never routed),
  // as average + real sample count; no sample means no quality signal.
  let verifiedRating = null;
  if (input.verifiedRating !== undefined && input.verifiedRating !== null) {
    const r = input.verifiedRating;
    if (typeof r?.average !== "number" || !(r.average >= 1 && r.average <= 5) ||
        !Number.isInteger(r?.count) || r.count < 0) bad("verifiedRating needs average 1..5 and count >= 0");
    verifiedRating = { average: r.average, count: r.count };
  }
  let sponsored = null;
  if (input.sponsored !== undefined && input.sponsored !== null && input.sponsored !== false) {
    const s = input.sponsored;
    if (!isStr(s?.advertiserId) || !isStr(s?.labelBn) || !isStr(s?.labelEn))
      fail("SPONSOR_DISCLOSURE_REQUIRED", "sponsored documents need advertiserId, labelBn and labelEn");
    sponsored = { advertiserId: s.advertiserId, labelBn: s.labelBn.trim(), labelEn: s.labelEn.trim() };
  }
  for (const f of ["category", "level", "slug"])
    if (input[f] !== undefined && input[f] !== null && !isStr(input[f])) bad(`${f} invalid`);
  const publishedAtMs = input.publishedAt ? Date.parse(input.publishedAt) : null;
  if (input.publishedAt && !Number.isFinite(publishedAtMs)) bad("publishedAt invalid");
  return {
    id: input.id, tenantId, ownerId: input.ownerId, type: input.type,
    titleBn: input.titleBn?.trim() ?? null, titleEn: input.titleEn?.trim() ?? null,
    bodyBn: input.bodyBn ?? "", bodyEn: input.bodyEn ?? "", tags: [...tags],
    category: input.category ?? null, level: input.level ?? null, slug: input.slug ?? null,
    visibility, status, sharedWith: [...sharedWith], version, verifiedRating, sponsored,
    language: detectLanguage(`${input.titleBn ?? ""} ${input.titleEn ?? ""} ${input.bodyBn ?? ""} ${input.bodyEn ?? ""}`),
    publishedAt: publishedAtMs === null ? null : new Date(publishedAtMs).toISOString(), publishedAtMs,
  };
}
export function canViewQualityDoc(doc, viewer) {
  if (doc.status !== "published") return false; // draft/archived/deleted never surface in search
  const actorId = viewer?.actorId ?? null, tenantId = viewer?.tenantId ?? null;
  if (doc.tenantId !== null && tenantId !== doc.tenantId) {
    // A tenant document is visible outside its tenant only when public.
    return doc.visibility === "public";
  }
  switch (doc.visibility) {
    case "public": return true;
    case "tenant": return actorId !== null && tenantId === doc.tenantId;
    case "shared": return actorId !== null && (actorId === doc.ownerId || doc.sharedWith.includes(actorId));
    case "private": return actorId !== null && actorId === doc.ownerId;
    default: return false;
  }
}

export function createSearchQualityService(options = {}) {
  const docs = new Map();        // key(tenant,id) -> stored doc + field tokens
  const postings = new Map();    // term -> Set(docKey)
  const tombstones = new Map();  // key -> highest deleted version
  const synonyms = new Map();    // id -> {id, tenantId, kind, terms[]}
  const zeroResults = new Map(); // key(tenant,signature) -> {tenantId,tokens,count,redacted}
  const jobs = new Map();        // id -> job
  const jobIdem = new Map();     // key(tenant,idempotencyKey) -> job id
  const events = [];
  let seq = 0, enabled = options.enabled !== false;
  const sourcePort = options.sourcePort ?? null;
  const nextSeq = () => ++seq;
  const event = (tenantId, type, detail = {}) =>
    events.push({ seq: nextSeq(), tenantId: tenantId ?? null, type, ...detail });
  const assertEnabled = () => { if (!enabled) fail("MODULE_DISABLED", "writes disabled", 503); };
  const isAdmin = (v) => v?.role === "tenant_admin" || v?.role === "platform_admin";
  function assertAdmin(viewer, tenantId) {
    if (viewer?.role === "platform_admin") return;
    if (viewer?.role === "tenant_admin" && tenantId !== null && viewer.tenantId === tenantId) return;
    fail("FORBIDDEN", "admin of this tenant only", 403);
  }

  function fieldTokens(doc) {
    return {
      title: tokenize(`${doc.titleBn ?? ""} ${doc.titleEn ?? ""}`),
      tags: doc.tags.flatMap((t) => tokenize(t)),
      body: tokenize(`${doc.bodyBn} ${doc.bodyEn}`),
    };
  }
  function unindex(k) {
    const old = docs.get(k); if (!old) return;
    for (const term of old.terms) {
      const set = postings.get(term);
      if (set) { set.delete(k); if (!set.size) postings.delete(term); }
    }
    docs.delete(k);
  }
  function store(doc) {
    const k = key(doc.tenantId, doc.id);
    unindex(k);
    const fields = fieldTokens(doc);
    const tf = {};
    for (const [field, tokens] of Object.entries(fields))
      for (const t of tokens) { (tf[t] ??= { title: 0, tags: 0, body: 0 })[field]++; }
    const bodyCounts = new Map();
    for (const t of fields.body) bodyCounts.set(t, (bodyCounts.get(t) ?? 0) + 1);
    const maxBodyShare = fields.body.length
      ? Math.max(...bodyCounts.values()) / fields.body.length : 0;
    const stored = { ...doc, fields, tf, terms: new Set(Object.keys(tf)),
      fieldLens: { title: fields.title.length, tags: fields.tags.length, body: fields.body.length },
      stuffingPenalty: fields.body.length >= 20 && maxBodyShare > 0.3 ? 0.7 : 1,
      indexedSeq: nextSeq() };
    docs.set(k, stored);
    for (const term of stored.terms) {
      if (!postings.has(term)) postings.set(term, new Set());
      postings.get(term).add(k);
    }
    return stored;
  }

  // Host-only indexing (never routed): the host owns source truth.
  function indexDocument(input) {
    assertEnabled();
    const doc = validateDocument(input);
    const k = key(doc.tenantId, doc.id);
    const existing = docs.get(k);
    const tomb = tombstones.get(k) ?? 0;
    if (doc.version <= tomb || (existing && doc.version < existing.version))
      return { id: doc.id, tenantId: doc.tenantId, status: "stale_ignored", version: doc.version };
    if (doc.status === "deleted") { unindex(k); tombstones.set(k, doc.version); }
    else store(doc);
    event(doc.tenantId, "document_indexed", { docId: doc.id, version: doc.version, docStatus: doc.status });
    return { id: doc.id, tenantId: doc.tenantId, status: "indexed", version: doc.version };
  }
  // Removal always works, even while writes are disabled.
  function removeDocument({ tenantId = null, id, version } = {}) {
    if (!isStr(id)) fail("VALIDATION", "id is required");
    const k = key(tenantId, id);
    const existing = docs.get(k);
    const v = Number.isInteger(version) ? version : (existing?.version ?? tombstones.get(k) ?? 0) + 1;
    if (v <= (tombstones.get(k) ?? 0)) return { id, status: "stale_ignored" };
    unindex(k); tombstones.set(k, v);
    event(tenantId, "document_removed", { docId: id, version: v });
    return { id, status: "removed", version: v, existed: Boolean(existing) };
  }

  function enqueueIndexJob(input = {}) {
    assertEnabled(); rejectForbidden(input);
    const { tenantId = null, kind, idempotencyKey } = input;
    if (!["upsert", "delete"].includes(kind)) fail("VALIDATION", "kind must be upsert|delete");
    if (!isStr(idempotencyKey)) fail("VALIDATION", "idempotencyKey is required");
    const idemK = key(tenantId, idempotencyKey);
    if (jobIdem.has(idemK)) return { ...jobs.get(jobIdem.get(idemK)), duplicate: true };
    const job = { id: `job-${nextSeq()}`, tenantId, kind, payload: input.payload ?? null,
      docId: input.docId ?? input.payload?.id ?? null, version: input.version ?? input.payload?.version ?? null,
      state: "pending", attempts: 0, maxAttempts: 3, lastErrorCode: null, seq: seq };
    jobs.set(job.id, job); jobIdem.set(idemK, job.id);
    event(tenantId, "index_job_enqueued", { jobId: job.id, kind });
    return { ...job };
  }
  function processIndexJobs({ tenantId = undefined, max = 100 } = {}) {
    const counts = { processed: 0, succeeded: 0, stale: 0, failed: 0, dead: 0 };
    for (const job of jobs.values()) {
      if (counts.processed >= Math.min(1000, Math.max(1, max))) break;
      if (job.state !== "pending") continue;
      if (tenantId !== undefined && job.tenantId !== tenantId) continue;
      counts.processed++; job.attempts++;
      try {
        if (job.payload?.tenantId !== undefined && job.payload.tenantId !== job.tenantId)
          fail("VALIDATION", "job payload belongs to another tenant");
        const r = job.kind === "delete"
          ? removeDocument({ tenantId: job.tenantId, id: job.docId, version: job.version ?? undefined })
          : indexDocument({ ...(job.payload ?? {}), tenantId: job.tenantId });
        job.state = "done"; job.resultStatus = r.status;
        if (r.status === "stale_ignored") counts.stale++; else counts.succeeded++;
      } catch (e) {
        job.lastErrorCode = e.code ?? "INTERNAL";
        if (job.attempts >= job.maxAttempts) { job.state = "dead"; counts.dead++; }
        else counts.failed++;
        event(job.tenantId, "index_job_failed", { jobId: job.id, errorCode: job.lastErrorCode, attempts: job.attempts });
      }
    }
    return counts;
  }
  function indexState(tenantId) {
    let pending = 0, dead = 0;
    for (const j of jobs.values()) {
      if (tenantId !== undefined && j.tenantId !== tenantId) continue;
      if (j.state === "pending") pending++;
      if (j.state === "dead") dead++;
    }
    return { lagging: pending > 0, pendingJobs: pending, deadJobs: dead,
      state: dead > 0 ? "attention" : pending > 0 ? "updating" : "current" };
  }

  async function reindex(viewer = {}, { tenantId = null, idempotencyKey } = {}) {
    assertEnabled(); assertAdmin(viewer, tenantId);
    if (!sourcePort?.fetchDocuments)
      fail("NOT_CONNECTED", "index source port is not connected", 503);
    if (isStr(idempotencyKey)) {
      const prior = [...events].find((e) => e.type === "reindex_done" &&
        e.tenantId === tenantId && e.idempotencyKey === idempotencyKey);
      if (prior) return { tenantId, indexed: prior.indexed, duplicate: true };
    }
    let fetched;
    try { fetched = await sourcePort.fetchDocuments(tenantId); }
    catch { fail("NOT_CONNECTED", "index source could not be read", 503); }
    if (!Array.isArray(fetched)) fail("NOT_CONNECTED", "index source returned no document list", 503);
    // Validate everything before touching the index: no partial swap.
    const validated = fetched.map((d) => validateDocument({ ...d, tenantId: d.tenantId ?? tenantId }));
    for (const d of validated)
      if (d.tenantId !== tenantId) fail("VALIDATION", "source returned a document of another tenant");
    for (const [k, doc] of [...docs]) if (doc.tenantId === tenantId) unindex(k);
    let indexed = 0;
    for (const d of validated) {
      if (d.status === "deleted") { tombstones.set(key(d.tenantId, d.id), d.version); continue; }
      store(d); indexed++;
    }
    event(tenantId, "reindex_done", { indexed, idempotencyKey: idempotencyKey ?? null });
    return { tenantId, indexed, total: validated.length };
  }

  function synonymGroups(tenantId) {
    const own = [...synonyms.values()].filter((s) => s.tenantId === tenantId || s.tenantId === null);
    return [...BUILTIN_GROUPS, ...own];
  }
  function expandQueryTerm(term, tenantId, visibleDf) {
    const out = new Map();
    const add = (t, kind) => {
      const penalty = KIND_PENALTY[kind];
      const prev = out.get(t);
      if (!prev || penalty > prev.penalty) out.set(t, { term: t, kind, penalty });
    };
    if (visibleDf(term) > 0) add(term, "exact");
    for (const group of synonymGroups(tenantId)) {
      const terms = group.terms.flatMap((t) => tokenize(t));
      if (terms.includes(term))
        for (const t of terms) if (t !== term && visibleDf(t) > 0) add(t, group.kind);
    }
    if (!out.size) {
      for (const e of expandTerm(term, postings.keys(), visibleDf))
        add(e.term, e.kind === "exact" ? "exact" : e.kind);
    }
    return [...out.values()];
  }

  function parseQuery(query) {
    if (typeof query !== "string") fail("VALIDATION", "query must be a string");
    if ([...query].length > MAX_QUERY_CHARS) fail("QUERY_TOO_LONG", "query too long");
    const terms = [...new Set(tokenize(query))];
    if (terms.length > MAX_QUERY_TERMS) fail("QUERY_TOO_MANY_TERMS", "too many terms");
    return terms;
  }
  function recordZero(tenantId, rawQuery, terms) {
    const redacted = PII.test(rawQuery);
    const tokens = redacted ? [] : scrubTokens(terms);
    const signature = redacted ? "redacted"
      : createHash("sha256").update(tokens.join(" ")).digest("hex").slice(0, 32);
    const k = key(tenantId, signature);
    const row = zeroResults.get(k) ?? { tenantId, tokens, count: 0, redacted, lastSeq: 0 };
    row.count++; row.lastSeq = nextSeq();
    zeroResults.set(k, row);
  }

  function search(viewer = {}, input = {}) {
    rejectForbidden(input);
    const tenantId = viewer.tenantId ?? null;
    const query = input.query ?? "";
    const terms = parseQuery(query);
    const limit = input.limit === undefined ? 20 : input.limit;
    const offset = input.offset === undefined ? 0 : input.offset;
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) fail("VALIDATION", `limit must be 1..${MAX_LIMIT}`);
    if (!Number.isInteger(offset) || offset < 0) fail("VALIDATION", "offset must be >= 0");
    const filters = input.filters ?? {};
    for (const k of Object.keys(filters))
      if (!["type", "category", "level", "language"].includes(k))
        fail("VALIDATION", `unknown filter: ${k}`);
    if (filters.type !== undefined && !DOC_TYPES.includes(filters.type)) fail("VALIDATION", "unknown type filter");
    const visible = [...docs.values()].filter((d) => canViewQualityDoc(d, viewer));
    const visibleKeys = new Set(visible.map((d) => key(d.tenantId, d.id)));
    const visibleDf = (term) => {
      let n = 0;
      for (const k of postings.get(term) ?? []) if (visibleKeys.has(k)) n++;
      return n;
    };
    const emptyState = query.trim() === "" ? "empty_query"
      : terms.length === 0 ? "no_searchable_terms" : null;
    if (emptyState) return { total: 0, limit, offset, results: [], sponsored: [],
      corrections: [], facets: {}, emptyState, queryLanguage: detectLanguage(query),
      indexState: indexState(tenantId) };
    const organicVisible = visible.filter((d) => !d.sponsored);
    const organicKeys = new Set(organicVisible.map((d) => key(d.tenantId, d.id)));
    const organicDf = (term) => {
      let n = 0;
      for (const k of postings.get(term) ?? []) if (organicKeys.has(k)) n++;
      return n;
    };
    const avgLen = { title: 0, tags: 0, body: 0 };
    for (const d of organicVisible) for (const f of Object.keys(avgLen)) avgLen[f] += d.fieldLens[f];
    for (const f of Object.keys(avgLen)) avgLen[f] = organicVisible.length ? avgLen[f] / organicVisible.length : 0;
    const corrections = [];
    const perTerm = terms.map((term) => {
      const expansions = expandQueryTerm(term, tenantId, visibleDf);
      const nonExact = expansions.filter((e) => e.kind !== "exact");
      if (nonExact.length && !expansions.some((e) => e.kind === "exact"))
        corrections.push({ from: term, to: nonExact.map((e) => ({ term: e.term, kind: e.kind })) });
      const scores = new Map();
      for (const exp of expansions) {
        const df = organicDf(exp.term);
        for (const k of postings.get(exp.term) ?? []) {
          if (!visibleKeys.has(k)) continue;
          const doc = docs.get(k);
          let raw = 0; const fieldsHit = [];
          for (const f of Object.keys(FIELD_WEIGHTS)) {
            const tf = doc.tf[exp.term]?.[f] ?? 0;
            if (tf > 0) fieldsHit.push(f);
            raw += FIELD_WEIGHTS[f] * bm25({ tf, docLen: doc.fieldLens[f],
              avgDocLen: avgLen[f], df: doc.sponsored ? Math.max(df, 1) : df,
              docCount: Math.max(organicVisible.length, 1) });
          }
          const value = raw * exp.penalty;
          const prev = scores.get(k);
          if (!prev || value > prev.value)
            scores.set(k, { value, match: { queryTerm: term, matchedTerm: exp.term, kind: exp.kind, fields: fieldsHit } });
        }
      }
      return scores;
    });
    const phrase = normalizePhrase(query);
    const ranked = [];
    const candidateKeys = new Set(perTerm.flatMap((m) => [...m.keys()]));
    for (const k of candidateKeys) {
      if (!perTerm.every((m) => m.has(k))) continue; // every term must match some way
      const doc = docs.get(k);
      let relevanceRaw = perTerm.reduce((s, m) => s + m.get(k).value, 0);
      const phraseHit = phrase.length > 0 &&
        normalizePhrase(`${doc.titleBn ?? ""} ${doc.titleEn ?? ""}`).includes(phrase);
      if (phraseHit) relevanceRaw *= 1.5;
      relevanceRaw *= doc.stuffingPenalty;
      const relevance = relevanceRaw > 0 ? relevanceRaw / (relevanceRaw + 1) : 0;
      const r = doc.verifiedRating;
      const quality = r && r.count > 0 ? (r.count / (r.count + 10)) * ((r.average - 1) / 4) : 0;
      const score = 0.9 * relevance + 0.1 * quality;
      ranked.push({ doc, score, relevance, quality, phraseHit,
        matches: perTerm.map((m) => m.get(k).match) });
    }
    const filtered = ranked.filter(({ doc }) =>
      (filters.type === undefined || doc.type === filters.type) &&
      (filters.category === undefined || doc.category === filters.category) &&
      (filters.level === undefined || doc.level === filters.level) &&
      (filters.language === undefined || doc.language === filters.language));
    const facetOf = (pick) => {
      const counts = new Map();
      for (const { doc } of filtered.filter((r) => !r.doc.sponsored)) for (const v of pick(doc))
        if (v !== null && v !== undefined) counts.set(v, (counts.get(v) ?? 0) + 1);
      return [...counts.entries()].map(([value, count]) => ({ value, count }))
        .sort((a, b) => b.count - a.count || String(a.value).localeCompare(String(b.value)));
    };
    const facets = { type: facetOf((d) => [d.type]), category: facetOf((d) => [d.category]),
      language: facetOf((d) => [d.language]) };
    const byScore = (a, b) => b.score - a.score ||
      (b.doc.publishedAtMs ?? 0) - (a.doc.publishedAtMs ?? 0) ||
      a.doc.id.localeCompare(b.doc.id);
    const organic = filtered.filter((r) => !r.doc.sponsored).sort(byScore);
    const sponsored = filtered.filter((r) => r.doc.sponsored).sort(byScore).slice(0, MAX_SPONSORED);
    const present = ({ doc, score, relevance, quality, phraseHit, matches }) => ({
      id: doc.id, slug: doc.slug, type: doc.type, titleBn: doc.titleBn, titleEn: doc.titleEn,
      category: doc.category, level: doc.level, language: doc.language, tags: [...doc.tags],
      tenantId: doc.tenantId, publishedAt: doc.publishedAt,
      sponsored: doc.sponsored ? { advertiserId: doc.sponsored.advertiserId,
        labelBn: doc.sponsored.labelBn, labelEn: doc.sponsored.labelEn } : null,
      score: Number(score.toFixed(6)),
      explanation: { relevance: Number(relevance.toFixed(6)),
        verifiedQuality: Number(quality.toFixed(6)),
        verifiedRatingCount: doc.verifiedRating?.count ?? 0,
        phraseMatch: phraseHit, keywordStuffingPenalty: doc.stuffingPenalty < 1,
        paidInfluence: doc.sponsored ? "disclosed_separate" : 0, matches },
    });
    if (organic.length === 0 && sponsored.length === 0 && input.recordZero !== false)
      recordZero(tenantId, query, terms);
    return { total: organic.length, limit, offset,
      results: organic.slice(offset, offset + limit).map(present),
      sponsored: sponsored.map(present), corrections, facets,
      emptyState: organic.length === 0 ? "no_results" : null,
      queryLanguage: detectLanguage(query), indexState: indexState(tenantId) };
  }

  function suggest(viewer = {}, { prefix = "", limit = 10 } = {}) {
    if (typeof prefix !== "string" || [...prefix].length > 60) fail("QUERY_TOO_LONG", "prefix too long");
    if (!Number.isInteger(limit) || limit < 1 || limit > 20) fail("VALIDATION", "limit must be 1..20");
    const terms = tokenize(prefix, { stem: false });
    const needle = terms[terms.length - 1] ?? "";
    if ([...needle].length < 2) return { suggestions: [] };
    const visible = [...docs.values()].filter((d) => canViewQualityDoc(d, viewer) && !d.sponsored);
    const visibleKeys = new Set(visible.map((d) => key(d.tenantId, d.id)));
    const out = [];
    for (const term of postings.keys()) {
      if (!term.startsWith(needle)) continue;
      let count = 0;
      for (const k of postings.get(term)) if (visibleKeys.has(k)) count++;
      if (count > 0) out.push({ term, count });
    }
    return { suggestions: out.sort((a, b) => b.count - a.count || a.term.localeCompare(b.term)).slice(0, limit) };
  }

  function addSynonym(viewer = {}, input = {}) {
    assertEnabled(); rejectForbidden(input);
    const tenantId = viewer.role === "platform_admin" ? (input.tenantId ?? null) : (viewer.tenantId ?? null);
    assertAdmin(viewer, tenantId);
    const kind = input.kind ?? "synonym";
    if (!["synonym", "transliteration"].includes(kind)) fail("VALIDATION", "kind invalid");
    if (!Array.isArray(input.terms) || input.terms.length < 2 || input.terms.length > 8 ||
        input.terms.some((t) => !isStr(t) || tokenize(t).length !== 1))
      fail("VALIDATION", "terms must be 2..8 single searchable words");
    const terms = [...new Set(input.terms.flatMap((t) => tokenize(t)))];
    if (terms.length < 2) fail("VALIDATION", "terms must differ after normalisation");
    const row = { id: `syn-${nextSeq()}`, tenantId, kind, terms };
    synonyms.set(row.id, row);
    event(tenantId, "synonym_added", { synonymId: row.id, kind, termCount: terms.length });
    return { ...row, terms: [...terms] };
  }
  function listSynonyms(viewer = {}) {
    const tenantId = viewer.tenantId ?? null;
    assertAdmin(viewer, tenantId);
    return { builtin: BUILTIN_GROUPS.map((g) => ({ kind: g.kind, terms: [...g.terms], scope: "platform" })),
      own: [...synonyms.values()].filter((s) => s.tenantId === tenantId || s.tenantId === null)
        .map((s) => ({ ...s, terms: [...s.terms], scope: s.tenantId === null ? "platform" : "tenant" })) };
  }
  function removeSynonym(viewer = {}, { id } = {}) {
    assertEnabled();
    const row = synonyms.get(id);
    if (!row || (viewer.role !== "platform_admin" && row.tenantId !== (viewer.tenantId ?? null)))
      fail("NOT_FOUND", "synonym not found", 404);
    assertAdmin(viewer, row.tenantId);
    synonyms.delete(id);
    event(row.tenantId, "synonym_removed", { synonymId: id });
    return { id, removed: true };
  }
  function listZeroResults(viewer = {}) {
    const tenantId = viewer.tenantId ?? null;
    assertAdmin(viewer, tenantId);
    const rows = [...zeroResults.values()].filter((r) => r.tenantId === tenantId)
      .sort((a, b) => b.count - a.count || b.lastSeq - a.lastSeq)
      .map((r) => ({ tokens: [...r.tokens], count: r.count, redacted: r.redacted }));
    return { total: rows.length, searches: rows.reduce((s, r) => s + r.count, 0), rows };
  }
  // Golden-set evaluation over real runs; private documents of others are
  // not used (actor is cleared), so a pass cannot depend on a leak.
  function evaluate(viewer = {}, { cases } = {}) {
    const tenantId = viewer.tenantId ?? null;
    assertAdmin(viewer, tenantId);
    if (!Array.isArray(cases) || cases.length === 0 || cases.length > 200)
      fail("VALIDATION", "cases must be 1..200");
    let passed = 0, reciprocalRankSum = 0, zero = 0;
    const failures = [];
    for (const [i, c] of cases.entries()) {
      if (!isStr(c?.query)) fail("VALIDATION", `case ${i} needs a query`);
      const r = search({ tenantId, actorId: null, role: "member" },
        { query: c.query, limit: MAX_LIMIT, recordZero: false });
      const ids = r.results.map((x) => x.id);
      if (ids.length === 0) zero++;
      const topOk = c.expectedTopId === undefined || ids[0] === c.expectedTopId;
      const includeOk = (c.mustInclude ?? []).every((id) => ids.includes(id));
      const excludeOk = (c.mustExclude ?? []).every((id) => !ids.includes(id));
      if (c.expectedTopId !== undefined) {
        const rank = ids.indexOf(c.expectedTopId);
        if (rank >= 0) reciprocalRankSum += 1 / (rank + 1);
      }
      if (topOk && includeOk && excludeOk) passed++;
      else failures.push({ index: i, topId: ids[0] ?? null, total: r.total });
    }
    const withTop = cases.filter((c) => c.expectedTopId !== undefined).length;
    return { cases: cases.length, passed, failed: cases.length - passed,
      zeroResultCases: zero,
      meanReciprocalRank: withTop ? Number((reciprocalRankSum / withTop).toFixed(6)) : null,
      failures };
  }
  function stats(viewer = {}) {
    const tenantId = viewer.tenantId ?? null;
    assertAdmin(viewer, tenantId);
    const own = [...docs.values()].filter((d) => d.tenantId === tenantId);
    return { tenantId, documents: own.length,
      published: own.filter((d) => d.status === "published").length,
      sponsored: own.filter((d) => d.sponsored).length,
      synonyms: [...synonyms.values()].filter((s) => s.tenantId === tenantId).length,
      indexState: indexState(tenantId) };
  }
  function listEvents(viewer = {}) {
    const tenantId = viewer.tenantId ?? null;
    assertAdmin(viewer, tenantId);
    return { events: events.filter((e) => e.tenantId === tenantId).map((e) => ({ ...e })) };
  }
  return {
    indexDocument, removeDocument, enqueueIndexJob, processIndexJobs, reindex,
    search, suggest, addSynonym, listSynonyms, removeSynonym, listZeroResults,
    evaluate, stats, listEvents, indexState,
    setEnabled(v) { enabled = Boolean(v); return enabled; },
    isEnabled: () => enabled,
    sourceConnected: () => Boolean(sourcePort?.fetchDocuments),
  };
}

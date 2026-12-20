// Ranking: field-weighted BM25 relevance + recency decay + reputation input.
// All inputs are explicit; reputation is supplied by the caller (0..1,
// e.g. normalized rating/quality from another module) — search never
// invents it. Weights are configurable and must be non-negative.

export const DEFAULT_WEIGHTS = Object.freeze({
  relevance: 0.7, recency: 0.15, reputation: 0.15,
});
export const FIELD_WEIGHTS = Object.freeze({ title: 3, tags: 2, body: 1 });

const DAY_MS = 86_400_000;

export function validateWeights(w = {}) {
  const weights = { ...DEFAULT_WEIGHTS, ...w };
  for (const k of Object.keys(DEFAULT_WEIGHTS)) {
    if (typeof weights[k] !== "number" || !Number.isFinite(weights[k]) || weights[k] < 0)
      throw new RangeError(`weight ${k} must be a non-negative number`);
  }
  if (weights.relevance + weights.recency + weights.reputation === 0)
    throw new RangeError("at least one ranking weight must be positive");
  return weights;
}

// BM25 term score for one field. df/N must be viewer-visible counts so
// private documents cannot influence (and thereby leak through) scores.
export function bm25({ tf, docLen, avgDocLen, df, docCount, k1 = 1.2, b = 0.75 }) {
  if (tf <= 0 || df <= 0 || docCount <= 0) return 0;
  const idf = Math.log(1 + (docCount - df + 0.5) / (df + 0.5));
  const norm = avgDocLen > 0 ? docLen / avgDocLen : 1;
  return idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + b * norm)));
}

export function recencyScore(publishedAtMs, nowMs, halfLifeDays = 180) {
  if (!Number.isFinite(publishedAtMs)) return 0;
  const ageDays = Math.max(0, (nowMs - publishedAtMs) / DAY_MS);
  return 0.5 ** (ageDays / halfLifeDays);
}

export function clampReputation(r) {
  if (typeof r !== "number" || !Number.isFinite(r)) return 0;
  return Math.min(1, Math.max(0, r));
}

// relevanceRaw is unbounded BM25 sum; squash to 0..1 for combination.
export function combineScore({ relevanceRaw, recency, reputation, weights }) {
  const relevance = relevanceRaw > 0 ? relevanceRaw / (relevanceRaw + 1) : 0;
  const total =
    weights.relevance * relevance +
    weights.recency * recency +
    weights.reputation * clampReputation(reputation);
  return { total, relevance, recency, reputation: clampReputation(reputation) };
}

// Basic typo tolerance: bounded Levenshtein over the visible vocabulary.
// Honest limit: candidate generation scans the vocabulary (fine for the
// in-memory reference index; a production engine would use a BK-tree /
// trigram index). Callers must pass only terms the viewer may see, so a
// correction can never reveal a term that exists only in private docs.

// Edit distance with early exit once it exceeds maxDist. Code-point based
// so Bangla combining marks count as units, not UTF-16 halves.
export function editDistance(a, b, maxDist = Infinity) {
  const A = [...a], B = [...b];
  if (Math.abs(A.length - B.length) > maxDist) return maxDist + 1;
  let prev = Array.from({ length: B.length + 1 }, (_, j) => j);
  for (let i = 1; i <= A.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= B.length; j++) {
      cur[j] = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (A[i - 1] === B[j - 1] ? 0 : 1),
      );
      if (cur[j] < rowMin) rowMin = cur[j];
    }
    if (rowMin > maxDist) return maxDist + 1;
    prev = cur;
  }
  return prev[B.length];
}

export function maxTypoDistance(term) {
  const len = [...term].length;
  if (len < 4) return 0; // too short: corrections would be noise
  return len <= 5 ? 1 : 2;
}

// Expand one query term against visible vocabulary.
// visibleDf(term) -> number of viewer-visible docs containing term (0 = hidden/absent).
// Returns [{term, kind: 'exact'|'prefix'|'typo', distance, penalty, df}]
export function expandTerm(term, vocabulary, visibleDf, { maxCandidates = 5 } = {}) {
  const exactDf = visibleDf(term);
  if (exactDf > 0) return [{ term, kind: "exact", distance: 0, penalty: 1, df: exactDf }];

  const out = [];
  const maxDist = maxTypoDistance(term);
  for (const cand of vocabulary) {
    if (cand === term) continue;
    let kind = null, distance = 0, penalty = 1;
    if ([...term].length >= 3 && cand.startsWith(term)) {
      kind = "prefix"; penalty = 0.8;
    } else if (maxDist > 0) {
      distance = editDistance(term, cand, maxDist);
      if (distance <= maxDist) { kind = "typo"; penalty = 0.6 ** distance; }
    }
    if (!kind) continue;
    const df = visibleDf(cand);
    if (df === 0) continue; // exists only in docs this viewer cannot see
    out.push({ term: cand, kind, distance, penalty, df });
  }
  out.sort((x, y) =>
    (x.kind === y.kind ? 0 : x.kind === "prefix" ? -1 : 1) ||
    x.distance - y.distance || y.df - x.df || x.term.localeCompare(y.term));
  return out.slice(0, maxCandidates);
}

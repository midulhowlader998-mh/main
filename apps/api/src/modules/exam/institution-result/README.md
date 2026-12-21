# Institution result (steps 266-270)

Result computation from a complete mark set: per-subject grade,
total/percentage/GPA, merit ranking, four-eyes publish,
withdraw/republish, and correction revisions that preserve every
prior result. School, college, madrasa, university, polytechnic and
coaching share one shape; the institution type and its grade bands
are data. Consumes completed marks (steps 261-265) as an input mark
set pinned by a canonical SHA-256 hash.

Run: `node --test tests/*.test.js` (14 tests)

## Hard rules

- **No result without marks.** Every candidate × subject needs a mark
  or an absence, else `INCOMPLETE_MARKS` with the missing count and
  nothing written. A mark never exceeds the full marks; absent is
  `absent: true` with `score: null`, never a fake 0.
- **Absent/fail honesty.** Absent in any subject → status `absent`,
  null total/percentage/GPA/rank. Failed in any subject (below the
  subject's explicit `passMarks`) → GPA and rank null. Merit rank is
  for passed students only, competition ranking on total (1,2,2,4).
- **Grade bands are snapshotted** into the sheet at computation
  (documented BD default when none supplied); later rule changes
  never rewrite an old result. Computation is integer-hundredths,
  half-up, and re-verifiable (`verify` recomputes from the stored
  mark snapshot and compares entries + hash).
- **Four-eyes publish.** Whoever computed the result cannot publish
  it (`PUBLISHER_MUST_DIFFER`). Before publish (and after withdraw)
  students/guardians cannot see the sheet at all — `NOT_FOUND`, empty
  list. After publish they see only their own (child's) card and
  rank, never the merit list or anyone else's row. Teachers see
  aggregate counts only.
- **Corrections keep history.** Draft corrections recompute as a new
  revision with a reason. Published corrections are two-step: one
  manager requests, a different manager approves; the prior revision
  (mark set, hash, entries) stays untouched. One pending correction
  at a time.
- Mutations snapshot-rollback on any failure (including audit-sink
  failure); idempotency keys and optimistic `expectedVersion` guard
  double submission / double editing. Computed fields
  (total/grade/rank/GPA) are never accepted from callers.

## Surface

Pure route handler under `/api/institution-results` (see
`routes.js`); actor/tenant come from the host session argument only.
Shared wiring/OpenAPI are the Coordinator's — nothing here is claimed
live until wired. In-memory reference store; `migrations/` mirrors it
in PostgreSQL (composite tenant FKs, forced RLS) and has not been run
against a live database in this workspace.

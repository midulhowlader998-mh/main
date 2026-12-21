# Search core (steps 136–140)

Contract layer over the existing `search` inverted index: content,
courses, documents and people searchable in Bangla and English, where
anything outside the viewer's permission never appears in results,
totals, facets, suggestions or corrections.

- Types allowlist `content|course|document|person`; social-feed and
  private-message types are rejected at indexing and at query time.
- Viewer (tenant + permission) is bound from the host session actor;
  tenant/user identity in the request is ignored. No admin bypass.
- Content changes queue (`enqueueIndex` → `processQueue`) with honest
  lag state; deletion and privacy narrowing apply immediately and a
  version tombstone stops stale upserts resurrecting a removed doc.
- Curated Bangla↔English alias bridge at index time (কোর্স↔course,
  গণিত↔mathematics, …). It is a small list, not translation: words
  outside it do not cross languages.
- Query bounds (≤200 chars, ≤12 terms), page/pageSize (≤50),
  per-actor rate limits (search 60/min, reindex 5/min, per process).
- Admin reindex needs a host `sourcePort.listDocuments`; without one
  it returns honest `REINDEX_SOURCE_NOT_CONFIGURED` (503). With one,
  the new index is built aside and swapped only on full success.
- Routes (pure handler, coordinator wires): `GET /api/search?q=&type=`,
  `POST /api/admin/search/reindex`. Screen model carries bn+en labels,
  type filters with facet counts, empty/stale/error states.

Honest limits: queue, tombstones and rate limits are per-process
reference state; the SQL shape is in `migrations/0001` and has NOT
been run against a live PostgreSQL here. No vector/semantic search,
no live search cluster is claimed.

Run: `node --test tests/*.test.js`

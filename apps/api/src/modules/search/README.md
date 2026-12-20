# Search module (discovery)

Real, dependency-free logic: Bangla+English normalization/tokenization
(NFC, Bengali-digit folding, ZWJ/ZWNJ removal, Latin-diacritic stripping,
light English/Bangla suffix stemming, bn+en stopwords), inverted index
with field term frequencies, field-weighted BM25 relevance (title 3,
tags 2, body 1, phrase boost) combined with recency decay (180-day
half-life) and a caller-supplied reputation input (0..1, never invented
here), filters (type/category/language/level/tenant/tags/price/date),
facets, basic typo tolerance (bounded Levenshtein + prefix expansion),
prefix suggestions, browse mode, and a global + per-tenant kill switch.

Privacy (the hard rule): visibility is `public | tenant | shared |
private` (default `private`), non-published docs are owner-only, unknown
visibility fails closed, and there is no admin bypass. Visibility is
applied before ranking, totals, facets, suggestions and typo correction,
and BM25 document frequencies count viewer-visible docs only — so a
private document cannot leak through results, counts, facet values,
corrections, suggestions, or scores. Document removal works even while
the kill switch is on, so privacy deletion never waits.

Honest limits: storage is an in-memory reference implementation (swap
the Maps for the tables in `migrations/`, keeping the same visibility
predicate in SQL); typo candidate generation scans the vocabulary (a
production engine would use a BK-tree/trigram index); stemming is a
recall heuristic, not a morphological analyser; no vector/semantic
search, no highlighting/snippets. The migration has NOT been run against
a live PostgreSQL in this workspace. Parent app wires HTTP routes/auth,
supplies `viewer` and `reputation`, and owns reindexing from source
modules; nothing here claims a live search cluster.

Run: `node --test tests/*.test.js`

## PostgreSQL adapter (Wave 16)

`postgres-store.js` exports `PostgresSearchStore` over the `packages/db` adapter port,
persisting tenant documents + stemmed postings (atomic re-index), privacy deletion and kill-switch settings. Tenantless documents/hydrate need the BYPASSRLS service connection. `hydrate()` loads a snapshot at boot into the existing
synchronous service; the write methods persist each record in the exact
shapes the service produces. Honest scope: this is the durable layer
beside the in-memory service, not yet a drop-in database-backed service —
wiring every mutation through to these writes (and the service/BYPASSRLS
connection for hydrate) is host/coordinator work. Tests
(`tests/postgres-store.test.js`) run the real `packages/db` adapter over a
recording fake pool; no live PostgreSQL has been exercised.

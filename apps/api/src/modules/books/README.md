# Books module (ebook library)

Real, dependency-free logic: book catalog (title/author/subtitle/description/
category/language/tags, ISBN-13 checksum validation, integer minor-unit price
+ ISO currency, `draft|published|archived`, `public|tenant` visibility),
ordered text chapters with a table of contents, catalog search/filter/sort/
pagination, reading progress, bookmarks, a personal library shelf
(entitled ∪ saved ∪ in-progress), and a global + per-tenant kill switch.

Paid gate (the hard rule): chapter bodies are returned only to the owner, for
a free book, inside the configured preview chapters, or with a live
entitlement. Metadata and TOC never contain bodies; locked chapters are
marked `locked` in the TOC and reading one throws `PAYMENT_REQUIRED` with the
price. Entitlements (`purchase|subscription|admin_grant|promo`, optional
expiry) can be granted/revoked **only by a system/admin actor** — the parent
app must verify payment with a real gateway server-side (webhook/order check)
before granting. A client-supplied `paid` flag is never read. Grants are
idempotent by `(source, sourceRef)`, so a replayed payment webhook returns
the original row and can never resurrect a revoked (refunded) grant; purchase
grants require a `sourceRef`. Price/status changes never revoke existing
buyers. Draft/archived/tenant-mismatched books are `NOT_FOUND` to everyone
else, so existence never leaks.

Progress percent is computed server-side from chapter character offsets (any
client-sent percent is ignored), `furthestPercent` never decreases when
re-reading, completion is `furthest >= 98%` with `completedAt` set once, and
reading-time deltas are capped at 3600s per update. Progress/bookmarks in a
locked chapter are rejected with `PAYMENT_REQUIRED`. Bookmarks dedupe on
(user, book, chapter, position) and are capped per book.

Kill switch: while killed, catalog/reading/writes fail honestly with
`BOOKS_DISABLED` (never a fake empty library). Takedown (`archiveBook`),
entitlement revoke (refunds), bookmark removal and `deleteUserData` always
work. `deleteUserData` removes progress/bookmarks/saves but retains
entitlements as financial records for refund/audit, and reports the count.

Honest limits: storage is an in-memory reference implementation (swap the
Maps for the tables in `migrations/`, keeping the same `decideAccess`
predicate in SQL and never selecting `body` for metadata queries). This
module processes **no payment**, holds no card data, and is not a store.
Chapter text is stored as-is: no DRM, no EPUB/PDF parsing or rendering, no
file/object hosting, no signed URLs, no offline sync, no reviews/ratings.
Progress is character-offset based, not page-image based. The migration has
NOT been run against a live PostgreSQL in this workspace.
`postgres-store.js` (`PostgresBooksStore`, Wave 15, migration 0003 for
chapter seq) persists books/chapters/entitlements/progress/bookmarks/
saves/kill-switch and `hydrate()` restores a `BooksService` through its
snapshot seam (service connection only; chapter bodies are server state,
never a reader response); tested over a recording fake pool
(`tests/postgres-store.test.js`, 8 tests), NOT a live PostgreSQL. Wave 18 Dev3 wired write-through persistence into the live service (`server/money-content-write-through.js`): mutations resolve only after the diff is persisted, and a persistence failure rolls back with 503 `PERSISTENCE_FAILED`. Parent app wires
HTTP routes/auth, supplies `viewer`/`actor`, verifies payments, and owns
upload/conversion of book files; nothing here claims a live ebook store.

Run: `node --test tests/*.test.js`

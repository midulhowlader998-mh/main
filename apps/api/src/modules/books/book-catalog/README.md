# Book catalog (steps 296–300)

Digital book catalog with author/publisher data, chapter structure,
sample limit, free/paid reading access, rights declaration and
publication review — for institutions and independent
publishers/authors. Fills the gaps the books core beside it does not
cover: cover, bn+en title/description, publisher, child-suitability
marker, a reviewer who is never the owner, published-edition
versioning, unique ISBN-13, price snapshots for readers, and
file-delivery through a host port.

Plain JS ESM, no dependencies, in-memory reference store.
Run: `node --test tests/*.test.js`

```js
import { BookCatalogService } from "./index.js";
const svc = new BookCatalogService({ entitlements, fileDelivery }); // host wires both
const book = svc.createBook(publisher, { slug: "bangla-golpo",
  titleBn: "…", titleEn: "Bangla Stories", authorName: "…",
  publisherName: "…", descriptionBn: "…", descriptionEn: "…",
  coverRef: "files/cover-1", childSuitability: "all_ages",
  rightsBasis: "own_work", rightsStatement: "…", priceMinor: 0 });
svc.addChapter(publisher, book.id, { titleBn: "…", titleEn: "One",
  isSample: true, contentRef: "files/ch-1" });
svc.submitForReview(publisher, book.id);
svc.reviewBook(reviewer, book.id, { decision: "approve" }); // reviewer ≠ owner
await svc.acquire(reader, book.id, { idempotencyKey: "…" });
await svc.requestChapterFile(reader, book.id, chapterId); // via fileDelivery port
```

## Honest by construction

- **No self-review, no rights-less publish.** Publish needs a
  `book_reviewer` / `institution_admin` / `owner` who is not the book
  owner (`SELF_REVIEW_FORBIDDEN`); rejection needs a reason; every
  decision is append-only history. Submit and approve both re-check
  the publish gate (cover, bn+en description, author, publisher,
  rights declaration + licence ref when licensed, child suitability,
  ≥1 chapter, every chapter has a `contentRef`, sample limit) — a
  chapter-less, cover-less or rights-less book cannot publish.
- **Sample limit.** Sample chapters are contiguous from the start,
  at most `max(1, floor(20% of chapters))`, and never the whole paid
  book. Beyond the sample, content stays locked without access.
- **Published means frozen.** Structure edits only in draft; a
  published book changes only price, or via a new edition that goes
  through review again. Each publish freezes a version snapshot.
  Readers keep their price/edition snapshot and access through price
  changes and withdrawal; withdrawal needs a reason and closes new
  access (`BOOK_WITHDRAWN`).
- **No fake paid, no fake counts, no fake files.** Paid access stays
  `pending_payment` (content locked) until the injected entitlement
  port confirms; no port → never active. Chapter files come only
  from the injected file-delivery port after the server-side chapter
  check; unbound → `FILE_DELIVERY_BLOCKED`, never an invented URL or
  the raw `contentRef` as a link. `readerCount` is derived from
  recorded active access; caller-supplied counts/ratings/`paid` flags
  are dropped by the route whitelists.
- **Child safety from session claims.** `childSuitability`
  (`all_ages` / `guardian_required` / `adults_only`) + `minAge` are
  checked server-side against host-session `isChild` / `ageYears` /
  `guardianConsent` claims — payload values cannot bypass them, and
  even sample chapters stay locked for an unsuitable reader.
- **Content stays locked.** Chapter `contentRef` is visible only to
  owner/admin, the reviewer during review, active readers, anyone for
  a free published book, and on sample chapters of a published book.
  Drafts are `NOT_FOUND` to readers and other publishers; other
  tenants always `NOT_FOUND`. Rights statements are manager/reviewer
  only; ops reads metadata, never content.

## Honest limits

In-memory reference store; `migrations/` mirrors it in PostgreSQL
(composite tenant FKs, forced RLS, publish-gate CHECK) but has not
been run against a live database here. Shared wiring/OpenAPI, the
real entitlement (payment) port, cover/chapter file storage and
signed-URL delivery, the real source of age/child claims, and merging
with the books core's entitlements are Coordinator/host work.
Nothing here claims a live book, collected money, or real readers.

# Course catalog (steps 286–290)

Digital course creation, module-based lesson structure, free/paid
state, enrollment + progress basis, and publication review — for
institutions and independent teachers. Fills the gaps the learning
core beside it does not cover: `course_modules` structure, subject,
cover, child-suitability marker, a reviewer who is never the owner,
published-edition versioning, enrollment close, ownership transfer,
and price snapshots for enrolled learners.

Plain JS ESM, no dependencies, in-memory reference store.
Run: `node --test tests/*.test.js`

```js
import { CourseCatalogService } from "./index.js";
const svc = new CourseCatalogService({ entitlements }); // host wires payments
const course = svc.createCourse(teacher, { slug: "spoken-english",
  titleBn: "…", titleEn: "Spoken English", subject: "English",
  descriptionBn: "…", descriptionEn: "…", coverRef: "files/cover-1",
  childSuitability: "all_ages", priceMinor: 0 });
const mod = svc.addModule(teacher, course.id, { titleBn: "…", titleEn: "Basics" });
svc.addLesson(teacher, course.id, mod.id, { titleBn: "…", titleEn: "Intro",
  freePreview: true, contentRef: "files/lesson-1" });
svc.submitForReview(teacher, course.id);
svc.reviewCourse(reviewer, course.id, { decision: "approve" }); // reviewer ≠ owner
await svc.enroll(learner, course.id, { idempotencyKey: "…" });
```

## Honest by construction

- **No self-review.** Publish needs a `course_reviewer` /
  `institution_admin` / `owner` who is not the course owner
  (`SELF_REVIEW_FORBIDDEN`); rejection needs a reason; every decision
  is append-only history. Submit and approve both re-check the
  publish gate (cover, bn+en description, subject, ≥1 module, no
  empty module, every lesson has a `contentRef`, child suitability
  declared) — an empty or cover-less course cannot publish.
- **Published means frozen.** Structure edits only in draft; a
  published course changes only price / enrollment-open, or via a new
  edition that goes through review again. Each publish freezes a
  version snapshot. Enrolled learners keep their price/edition
  snapshot and access through price changes, enrollment close and
  archive.
- **No fake paid, no fake counts.** Paid enrollment stays
  `pending_payment` (content locked) until the injected entitlement
  port confirms; no port → never active. `learnerCount` is derived
  from recorded active enrollments; caller-supplied counts/ratings
  are dropped by the route whitelists.
- **Child safety from session claims.** `childSuitability`
  (`all_ages` / `guardian_required` / `adults_only`) + `minAge` are
  checked server-side against host-session `isChild` / `ageYears` /
  `guardianConsent` claims — payload values cannot bypass them.
- **Content stays locked.** Lesson `contentRef` is visible only to
  owner/admin, the reviewer during review, active enrolled learners,
  and on `freePreview` lessons. Drafts are `NOT_FOUND` to learners
  and other teachers; other tenants always `NOT_FOUND`.

## Honest limits

In-memory reference store; `migrations/` mirrors it in PostgreSQL
(composite tenant FKs, forced RLS, publish-gate CHECK) but has not
been run against a live database here. Shared wiring/OpenAPI, the
real entitlement (payment) port, cover/content file storage and
signed URLs, and the real source of age/child claims are
Coordinator/host work. Nothing here claims a live course, collected
money, or enrolled learners.

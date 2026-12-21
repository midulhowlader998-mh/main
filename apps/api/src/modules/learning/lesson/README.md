# Lesson experience (steps 291–295)

The deep lesson layer over a course-catalog / learning-core lesson,
keyed by the external `(courseId, lessonId)` pair — no second course
or lesson catalogue. Content blocks (text, video, audio, exercise,
file, external link), block order, lesson prerequisites,
evidence-based completion rules, published versions and revisions,
teacher preview and the learner reading view. Fills the gaps the
neighbouring modules do not cover: they have one kind + one
`contentRef` per lesson and completion as a bare id list.

Plain JS ESM, no dependencies, in-memory reference store.
Run: `node --test tests/*.test.js`

```js
import { LessonService } from "./index.js";
const svc = new LessonService({ entitlements, exercises, media,
  externalAllowlist: ["example.org"] }); // host wires the ports
const exp = svc.createExperience(teacher, { courseId: "c1", lessonId: "l1",
  titleBn: "…", titleEn: "Intro", childSuitability: "all_ages" });
svc.addBlock(teacher, exp.id, { type: "text", titleBn: "…", titleEn: "Read",
  bodyBn: "…", bodyEn: "…", freePreview: true });
svc.addBlock(teacher, exp.id, { type: "video", titleBn: "…", titleEn: "Watch",
  mediaRef: "files/v1", sourceAttribution: "Own recording",
  rightsDeclaration: "own" });
svc.publish(teacher, exp.id);
await svc.recordProgress(learner, exp.id, { blockId, watchedPercent: 95 });
```

## Honest by construction

- **Completion is evidence, not a claim.** Text/file/external blocks
  need read confirmation, video/audio the watched-percent threshold,
  exercises a score verified by the injected exercise port — a
  learner-supplied score is dropped by the route whitelist, and with
  no exercise port that path is `blocked`, never a fake pass.
  Evidence is monotonic and keyed by block id, so reordering blocks
  or publishing a revision never erases proof; completion is always
  derived from the current published rule.
- **No enrollment bypass.** Locked blocks hide body, `mediaRef`,
  external URL and exercise reference; only free-preview blocks open
  without the entitlement port saying yes. Prerequisites must be
  completed first (cycles are rejected), and a lesson others depend
  on cannot be archived out from under them.
- **Child safety from session claims.** `childSuitability` + `minAge`
  are checked against host-session `isChild` / `ageYears` /
  `guardianConsent`. External links are https-only with a safe host,
  and on child-facing lessons only allowlisted domains — no
  allowlist configured means the block is blocked, not waved through.
- **Published means frozen.** Edits only in draft; a published lesson
  changes via a revision draft (block ids kept) while learners keep
  the published revision. Publish gates on blocks, bn+en text,
  source attribution + rights declaration, suitability and published
  prerequisites; every publish freezes a version snapshot + hash.
- **Media failure is honest.** `mediaRef` is an opaque key; a real
  address exists only when the media port returns one
  (`not_configured` / `unavailable` otherwise, never an invented URL).

## Honest limits

In-memory reference store; `migrations/` mirrors it in PostgreSQL
(composite tenant FKs, forced RLS, one-draft/one-published partial
unique indexes) but has not been run against a live database here.
Shared wiring/OpenAPI, the entitlement (enrollment) port, exercise
verification, media storage and signed URLs, the real external-link
allowlist, and the real source of age/child claims are
Coordinator/host work. Watched percent is device-reported; the server
keeps it monotonic and bounded but cannot prove viewing off-device —
which is why exercise scores are never accepted from the learner.
Nothing here claims a live lesson, enrolled learners, or revenue.

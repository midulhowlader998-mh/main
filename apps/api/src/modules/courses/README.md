# Courses module (course · lessons · enrolment · progress · certificate)

Plain JS ESM, no dependencies, in-memory reference store.
Run: `node --test tests/*.test.js`

```js
import { CoursesService } from "./index.js";
const svc = new CoursesService({ paymentVerifier }); // parent wires real payments
const course = svc.createCourse({ actorId: instructorId, slug: "spoken-english",
  title: "Spoken English", priceMinor: 50000, currency: "BDT" });
const lesson = svc.addLesson(course.id, { actorId: instructorId, title: "Intro",
  position: 1, type: "video", durationSeconds: 600, contentRef: "https://…" });
svc.publishLesson(lesson.id, { actorId: instructorId });
svc.publishCourse(course.id, { actorId: instructorId });
const enrolment = svc.enrol(course.id, { learnerId });          // pending_payment
await svc.confirmPayment(enrolment.id, { paymentId, learnerId }); // verified -> active
svc.completeLesson(enrolment.id, lesson.id, { learnerId, watchedSeconds: 600 });
const cert = svc.issueCertificate(enrolment.id, { learnerId });  // code shown once
svc.verifyCertificate(cert.code);                                 // { valid: true, … }
```

## Honest by construction — paid gate, no fake completion

- **Paid gate.** A paid course (`priceMinor > 0`, integer minor units, floats
  rejected) enrols as `pending_payment` and grants **nothing**: non-preview
  lesson `contentRef` is redacted in `listLessons`, `getLessonContent` throws
  `PAYMENT_REQUIRED`, progress is refused. Activation happens only in
  `confirmPayment`, and only when the injected `paymentVerifier` reports
  `succeeded` with the **exact** price/currency snapshot taken at enrolment
  and matching learner/course. No verifier configured →
  `PAYMENT_VERIFIER_NOT_CONFIGURED`; wrong amount/currency/status/learner, or
  a bare "succeeded" with no exact echo → `PAYMENT_NOT_VERIFIED`, enrolment
  stays pending. This module ships no payment system and invents none; the
  parent wires the verifier to the payments module / a real gateway.
- **One payment, one enrolment.** A `paymentId` can activate exactly one
  enrolment ever (`PAYMENT_ALREADY_USED`). Price changes affect future
  enrolments only; pending enrolments keep their snapshot.
- **Refund.** `handlePaymentRefunded` suspends access, revokes any issued
  certificate, and removes the amount from reported revenue. A refunded
  enrolment cannot be reinstated or silently cancelled (`ALREADY_PAID`).
- **Progress needs evidence.** Video with known duration: ≥90% watch-time.
  Quiz: score ≥ its pass mark. Text/file/live: explicit acknowledgement,
  recorded as `self_reported`. Sequential courses lock later required
  lessons. Duplicates are idempotent. Percent is derived from exact counts,
  never stored as proof.
- **Certificate.** Issues exactly once per enrolment, only when **every**
  required published lesson is complete (`COURSE_NOT_COMPLETED` otherwise),
  never for suspended enrolments or certificate-disabled courses. Only the
  SHA-256 hash of the code is stored; the code is returned once at issue,
  duplicates return the record with `code: null`. `verifyCertificate` is
  public and honest (`valid` only while issued); revocation needs a reason.
- **Meaning is frozen.** After certificates are issued, publishing a new
  required lesson is refused (`CERTIFICATES_ISSUED`); before that, it
  honestly reopens completed enrolments. A lesson with learner progress
  cannot be unpublished.
- **Lifecycle.** Course `draft → published → archived`; publish requires ≥1
  published required lesson with content (quiz also needs a pass mark).
  Archiving stops new enrolments but existing learners keep access, progress
  and certificate rights. Enrolment window, `maxEnrolments`, prerequisites
  (must be *completed*), and access expiry (`accessDurationDays`, lazily
  `expired` and re-locked) are enforced. Instructor cannot enrol in their
  own course; only instructor/admin may edit/publish/suspend/revoke.
- **Reporting.** `summary()` counts recorded state only
  (`source: "recorded_enrolments_only"`); revenue is verified-payment
  snapshots per currency, never summed across currencies, never estimated.

## Kill-switch

Flags: `module`, `publishing`, `enrolment`, `progress`, `certificates`.
Disabling requires actor + reason and is audit-logged. Reads — course/lesson
metadata (still paid-gated), progress, certificate verification — stay
available while disabled.

## Honest limits

Storage is an in-memory reference implementation; `migrations/` holds the
matching PostgreSQL schema (up/down: paid-gate CHECK, one-payment UNIQUE,
one live enrolment / progress row / certificate UNIQUEs, code-hash-only) but
it has not been applied to a live database here. `postgres-store.js`
(`PostgresCoursesStore`, Wave 15) persists courses/lessons/enrolments/
progress/certificates/audit over packages/db and `hydrate()` rebuilds a
`CoursesService` incl. slug/payment-use indexes; tested over a recording
fake pool (`tests/postgres-store.test.js`, 6 tests), NOT a live
PostgreSQL. Wave 18 Dev3 wired write-through persistence into the live service (`server/money-content-write-through.js`): mutations resolve only after the diff is persisted, and a persistence failure rolls back with 503 `PERSISTENCE_FAILED`. Kill-switch history persists via migration 0002. The payment verifier stays host wiring, never persisted. HTTP routes are wired
(Wave 11 Dev5, `routes.js` + server `content-wiring.js`): actor identity
comes from the verified session only, body actor fields are ignored, and
`isAdmin` is resolved from RBAC `platform.content.moderate`. Still not
wired: a real `paymentVerifier` (none by default, so paid enrolment stays
`pending_payment`), the refund webhook into `handlePaymentRefunded`
(deliberately not HTTP-exposed), and content hosting/signed URLs for
`contentRef`. Watch-time/quiz scores are evidence as reported by the client
or grader the parent trusts; this module validates their shape and
thresholds, it cannot prove a human watched. Nothing here claims a live
course, collected money, or an accredited certificate.

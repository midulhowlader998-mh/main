# Admission module (cycle · application · document · review · seat)

Plain JS ESM, no dependencies, in-memory reference store.
Run: `node --test tests/*.test.js`

```js
import { AdmissionService } from "./index.js";
const svc = new AdmissionService();
const cycle = svc.createCycle({ actorId: adminId, institutionId, title: "Class 6 Admission 2026",
  program: "Class 6", session: "2026", capacity: 120, ranking: "fifo", // or "merit"
  reviewerIds: [reviewerId],
  requiredDocuments: [{ key: "transcript", label: "Transcript" }, { key: "photo", label: "Photo" }] });
svc.openCycle(cycle.id, { actorId: adminId });
const app = svc.createApplication(cycle.id, { applicantId, fullName, contactEmail });
svc.uploadDocument(app.id, "transcript", { applicantId, fileRef });   // submitted, NOT verified
svc.uploadDocument(app.id, "photo", { applicantId, fileRef });
svc.submitApplication(app.id, { applicantId });                        // needs docs submitted
svc.startReview(app.id, { actorId: reviewerId });
svc.verifyDocument(app.id, "transcript", { actorId: reviewerId });     // staff decision
svc.verifyDocument(app.id, "photo", { actorId: reviewerId });
svc.approveApplication(app.id, { actorId: reviewerId });               // offered, or waitlisted if full
svc.acceptOffer(app.id, { applicantId });
svc.enrolApplication(app.id, { applicantId });                         // accepted offer required
svc.summary(cycle.id);                                                 // recorded counts only
```

## State machines

- **Cycle** `draft → open → closed → archived`. Applications are accepted
  only while `open` and inside `opensAt`/`closesAt` (time is checked, not
  just status). Closing stops new applications; review, offers and
  enrolment of existing applicants continue. Archiving is refused while
  live applications remain (enrolled/terminal/draft do not block).
  Ranking and window freeze once an application is submitted — the terms
  applicants applied under cannot be silently rewritten.
- **Application** `draft → submitted → under_review → offered / waitlisted /
  rejected`, with `documents_required` looping back to `submitted`, and
  `offered → accepted → enrolled`. Terminal: `rejected`, `declined`,
  `withdrawn`, `expired` (offer lapsed). One live application per applicant
  per cycle; after a terminal outcome the applicant may apply again and the
  old record stays as history.
- **Document** `pending → submitted → verified | rejected`. One slot per
  required document is created with the application; extra documents are
  allowed, labelled `required: false`, and never satisfy a required slot.
- **Seat** is not a row: it is the count of `offered + accepted + enrolled`
  against `capacity`, reported on every cycle read as
  `seats {capacity, allocated, available, offered, accepted, enrolled, waitlisted}`.

## Honest by construction — no fake seats, no fake verification

- **Capacity is a hard ceiling.** Approving into a full cycle waitlists
  (with a real `waitlistPosition`); it never over-offers. Capacity cannot
  be cut below seats already allocated (`CAPACITY_BELOW_ALLOCATED`).
  Increasing capacity promotes the waitlist immediately, in order.
- **Upload proves nothing.** Submission requires every required document
  at least `submitted`; an offer requires every required document
  `verified` by staff (`DOCUMENTS_NOT_VERIFIED` otherwise). Rejection needs
  a reason, is shown to the applicant, and re-upload bumps `version`.
  A verified document cannot be silently replaced, and documents of an
  offered/accepted/enrolled application cannot be rejected out from under
  the offer — revoke the offer first (reason required).
- **Waitlist order is explicit.** `fifo`: waitlisted time, then submission
  time. `merit`: review score descending (score is required to approve in
  a merit cycle), then time. A new approval never jumps an existing
  waitlist. When a seat frees — decline, withdraw, revoke, offer expiry,
  capacity increase — the head is promoted automatically and audited
  (`promoted_from_waitlist` review record). If the head's documents are
  not all verified, promotion stops at the head rather than skipping them;
  verifying the last document then promotes them if a seat is free.
- **Offers expire.** `offerValidityDays` (default 7) sets `offerExpiresAt`;
  expiry is reflected lazily on any read/mutation, frees the seat and
  promotes the waitlist. Accepting after expiry fails (`OFFER_EXPIRED` /
  already `expired`). Accepted offers do not expire.
- **People gates.** Only cycle staff (creator, listed `reviewerIds`, or
  admin) review, verify documents, assign reviewers or change capacity.
  Nobody reviews or verifies their own application
  (`SELF_REVIEW_FORBIDDEN`). Applicants read/act only on their own
  application; application lists are staff-only.
- **Enrolment is a recorded transition, not a payment claim.**
  `enrolApplication` requires an accepted offer and verified documents.
  This module collects no fee and verifies no identity/payment — the
  parent must gate the call on its own checks.
- **Reporting.** `summary()` counts recorded state only
  (`source: "recorded_applications_only"`); every decision is in the
  append-only review history (`listReviews`) and audit log (`listAudit`).

## Kill-switch

Flags: `module`, `cycles`, `applications`, `review`, `documents`, `seats`.
Disabling requires actor + reason and is audit-logged. Reads stay available
while disabled, and offer expiry is still reflected (it is time truth) —
but the waitlist promotion it would cause is a new seat allocation, so it
waits until `seats` is re-enabled (`promoteWaitlist` then fills the seat).

## Honest limits

Storage is an in-memory reference implementation; `migrations/` holds the
matching PostgreSQL schema (up/down: one-live-application partial UNIQUE,
one document slot UNIQUE, state-coherence CHECKs, and a trigger refusing
seat allocation beyond capacity) but it has not been applied to a live
database here. HTTP is wired (Wave 12, `routes.js` +
`server/education-wiring.js`, 35 routes under `/api/v1/admission`):
applying is authenticated + own-application (applicants are not
tenant members yet), open cycles are a sanitized authenticated
catalog, staff use `tenant.admission.manage` (cycles/capacity) and
`tenant.admission.review` (review/offers) inside the bound tenant —
another tenant's cycle/application is 404. The parent must still
wire file storage/signed URLs for `fileRef`, notifications, any fee payment
before enrolment, and per-cycle serialisation of seat decisions
(`SELECT … FOR UPDATE` on the cycle row; the trigger is the backstop).
Nothing here claims a real admission, a verified identity, or a collected fee.

## PostgreSQL adapter (Wave 16)

`postgres-store.js` exports `PostgresAdmissionStore` over the `packages/db` adapter port,
persisting cycles with reviewer/required-document sets, applications, documents (fileRef/checksum only), append-only reviews, audit and kill-switch history, scoped by institution RLS. Migration `0003_admission_pg_adapter.sql` adds `admission_kill_switch_history`; the 0001 seat-capacity trigger still refuses over-allocation in SQL. `hydrate()` loads a snapshot at boot into the existing
synchronous service; the write methods persist each record in the exact
shapes the service produces. Honest scope: this is the durable layer
beside the in-memory service, not yet a drop-in database-backed service —
wiring every mutation through to these writes (and the service/BYPASSRLS
connection for hydrate) is host/coordinator work. Tests
(`tests/postgres-store.test.js`) run the real `packages/db` adapter over a
recording fake pool; no live PostgreSQL has been exercised.

## Steps 246-250: guardian, sections, eligibility, decisions

- Cycle may carry `institutionType` (school/college/madrasa/university/
  polytechnic/coaching), `classId`, `sections: [{sectionId,label,capacity}]`
  (sum <= capacity) and `eligibility: {minAgeYears,maxAgeYears}`. Sections
  and eligibility freeze once an application is submitted; capacity cannot
  drop below allocated seats or the section-capacity sum.
- A minor applicant (date of birth under 18, or declared `isMinor`) cannot
  submit or be offered a seat until the declared guardian records consent
  through their own authenticated call (`recordGuardianConsent` /
  `POST .../guardian-consent`); consent declared in the application body
  counts for nothing, and changing the guardian clears prior consent.
  `guardianView` shows the guardian status/section/waitlist/reason and
  document statuses only — no fileRefs, answers or contact details.
- Age eligibility is checked at submit and approve; missing date of birth
  fails honestly (`ELIGIBILITY_UNVERIFIED`), out of bounds `NOT_ELIGIBLE`.
- Section allocation: preferred section is honoured at offer/promotion if
  it has room (never over its own ceiling); staff `assignSection` for
  seat-holding applicants, reason required on change, written to the
  decision history. With sections defined, enrolment requires a section.
  Withdraw/reject/decline/revoke/expiry free the section seat with the
  cycle seat.
- `listDecisions` / `listSeatAllocations` (staff only) count from the
  append-only review history and recorded applications; `summary()` adds
  `decisions` and `seatAllocations` counts. Application creation accepts
  an `idempotencyKey` (same key+data returns the same application,
  different data conflicts; the key never appears in output or audit).
- Screens (`screen.js`): applicant status, admin review queue, guardian
  status — bn/en, honest empty state, 44px targets, escaped.
- Migration `0005_admission_guardian_sections.sql` (+down): new columns,
  `admission_sections`, `admission_seat_allocations`, section-capacity
  trigger, RLS ENABLE+FORCE with cycle-tenant policies. Decisions keep
  one truth in `admission_reviews`; no duplicate decisions table.
  Not run against live PostgreSQL; persisting the new fields through
  `postgres-store.js`, snapshot write-through for the two new mutating
  methods, OpenAPI and web/mobile screen wiring are coordinator/host work.

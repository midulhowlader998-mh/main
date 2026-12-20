# Language module — language learning (SRS, sentence frames, progress)

Digital-only, plain JavaScript (ESM), no dependencies.
Tests: `npm test` (`node --test tests/*.test.js`, 23 tests).

Any target language learned from a source language (Bangla `bn` by
default): spaced-repetition vocabulary cards, sentence-frame drills
for sentence automaticity, and progress counted from real attempts.

**This module contains no language content.** Vocab and frames are
authored/imported packs with mandatory provenance (`source`); nothing
here invents words, meanings or grammar. A 91-language catalogue is a
data import through `importPack`, not code.

## Boundaries (enforced in `service.js`)

- **Actor** = `{ tenantId, userId, role? }` from the host's
  authenticated session — never from a request body. Content and
  learner data are tenant-scoped; another tenant's (or another
  learner's) record reads as `NOT_FOUND`, existence does not leak.
- **Content writes are admin/ops only** (`createVocab`, `createFrame`,
  publish/archive, `importPack`). Learners only ever see
  `published` content; drafts require admin + explicit `status`.
- **Enrollment** per learner + target language (deduped), source
  language defaults to `bn`, target ≠ source, daily XP goal
  (10–500, default 50) and daily new-card limit (1–100, default 20).

## Content packs

`importPack(actor, { languageCode, source, publish?, vocab[], frames[] })`
is **atomic**: every entry is validated before anything is inserted,
so one bad entry rejects the whole pack. Duplicates (same language +
normalised term/pattern + CEFR, already stored or repeated inside the
pack) are skipped and counted in the result, never doubled. Packs
land as `draft` unless `publish: true`. Cap 5,000 entries per pack.

- Vocab: `term`, `meaningBn`, optional example (+ Bangla), CEFR
  A1–C2, skill `vocabulary|grammar|phrase`, mandatory `source`.
- Frames: see below.

## SRS cards (`srs.js`, SM-2)

- Grades `again|hard|good|easy` (or 0–5). Intervals 1 → 6 →
  ease-multiplied; ease floored at 1.3. A lapse (`again`) resets
  repetitions and makes the card due again **the same day** for
  relearning; lapses are counted.
- **Leech**: 8 lapses auto-suspends the card (excluded from the due
  queue, reviews refused) until `resetCard` restarts it.
- `addNextCards` introduces published vocab in CEFR order up to the
  daily new limit; `addCard` adds one specific entry (deduped).
  `dueQueue` returns due cards oldest-first with prompt + answer.
- **Idempotent review** on `clientAttemptId`: a retry returns the
  original result; reuse with a different card/grade is
  `IDEMPOTENCY_CONFLICT`.

## Sentence frames (`frames.js`)

A frame is an authored pattern with named slots — `"I want {object}."`
— each slot declaring ≥2 filler options (optionally glossed in
Bangla), plus optional authored **transforms** (question / negative /
past / future / plural / polite / other) as patterns over the same
slots. Validation refuses slot-less patterns, undeclared/unused
slots, duplicate fillers and transforms using undeclared slots.

Drills (`startDrill` / `submitDrill`):

- **Substitution**: server picks a filler per slot (injected `rng`);
  prompt shows pattern, Bangla gloss and slot values — the expected
  sentence never leaves the server before answering.
- **Transform**: prompt shows the base sentence + instruction; learner
  produces the transformed sentence.
- Checking is normalised exact match (Unicode NFC, case, punctuation
  and spacing ignored; authored `alternatives` accepted, literal or
  slot patterns). Different words are wrong — this is not free-text
  or AI grading, and is not presented as such.
- One answer per drill (`ALREADY_ANSWERED`); idempotent replay via
  `clientAttemptId`.

## Progress — counted, not claimed (`getProgress`)

- XP pays **once per card / frame per day** (review 2/6/10/12 by
  grade, drill 8 correct / 2 incorrect) under a daily cap
  (default 300): repeat attempts still record and reschedule, they
  just stop paying. XP level from lifetime XP.
- Streak moves only on real activity; activity dates are
  learner-local `YYYY-MM-DD`, at most one day ahead of the server
  clock, and **monotonic per enrollment** — back-dated attempts are
  refused, so XP cannot be farmed into past days.
- Today/lifetime attempts, accuracy, goal met, card counts
  (new/learning/mature/leech/due), catalogue size and mastery %
  (mature cards ÷ published vocab, denominator exposed).
- `cefrContentMastery` is the highest CEFR level whose whole ladder
  is ≥80% mature **content in this catalogue**, `null` until A1 is
  actually mastered. It is labelled content mastery — never a
  proficiency certificate or a fluency claim.

## Kill-switch (`kill-switch.js`)

Flags: `module, reviews, drills, contentImport`. Disabling requires
an admin actor + reason and is recorded in history (audited via
`drainEvents()`). While disabled, gated mutations fail with
`MODULE_DISABLED` (503); reads — progress, due queue, published
content — stay available. Nothing silently succeeds.

## Files

| File | Purpose |
|---|---|
| `service.js` | `LanguageService` — all rules above |
| `srs.js` | pure SM-2, streak, XP helpers |
| `frames.js` | pure frame validation/render/answer-check |
| `validation.js` | ids, language tags, CEFR, learner-local dates |
| `store.js` | `MemoryStore` reference store |
| `kill-switch.js` | feature flags |
| `errors.js` | `LanguageError` with `code` (+ `statusCode`) |
| `migrations/0001_language.sql` / `.down.sql` | PostgreSQL schema, RLS tenant isolation |
| `tests/language.test.js` | 23 `node --test` tests |

## Honest gaps — not built, not faked

- **No content included**: zero vocab/frames ship with this module.
  Real packs (per language, with provenance and licence review) must
  be imported by an admin; until then the catalogue is honestly empty.
- **No audio/pronunciation, listening or speaking assessment**, no
  speech recognition, no AI tutor/grading — typed sentence production
  and self-graded SRS only.
- **In-memory reference store**: single instance, data does not
  survive restart. `postgres-store.js` (`PostgresLanguageStore`,
  Wave 16 Dev3) is the durable layer beside the synchronous service
  over the `packages/db` adapter: `hydrate(tenantId)` restores one
  tenant's enrollments/vocab/frames/cards/drills/attempts/events
  plus kill-switch flags inside tenant RLS context, attempt inserts
  dedupe on `clientAttemptId`, and write methods persist each
  record. Not yet wired into the live service; tests use a
  recording fake pool (`tests/postgres-store.test.js`, 4 tests).
  The SQL has **not** been executed against a live PostgreSQL in
  this environment — apply to a scratch database first.
- **No HTTP routes / auth / rate limiting**: the host mounts
  `LanguageService` behind its own session layer (building `actor`
  server-side), maps `LanguageError.code` to responses, supplies the
  learner-local date, and relays `drainEvents()` to audit.
- Content is per-tenant: a platform-wide pack must currently be
  imported per tenant (or shared by the host layer above this module).

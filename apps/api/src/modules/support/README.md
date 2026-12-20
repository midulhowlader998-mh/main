# Support — helpdesk tickets, SLA, macros, CSAT

Tenant-scoped helpdesk for the platform: tickets with a strict state
machine, a pausable SLA clock, agent macros (canned replies + actions),
and honest CSAT. No fake success anywhere: breaches stay breached,
averages are `null` when there is no data, and every automatic side
effect (reopen on reply, auto-close, macro actions) is event-logged.

## Actors and isolation

The host authenticates and passes a trusted actor `{id, role}`
(`requester` | `agent` | `admin`) plus `tenantId` from its session —
routes never take either from a request body.

- **Tenant isolation is structural**: records live in per-tenant buckets
  with no cross-tenant read path. A ticket/macro id from another tenant
  is `NOT_FOUND`, indistinguishable from nonexistent. The migration
  mirrors this with composite `(tenant_id, …)` keys + row-level security
  (`app.tenant_id` must be set per transaction).
- **Requester isolation**: a requester only sees their own tickets,
  never internal notes, internal events or the SLA policy snapshot.
  Someone else's ticket is also `NOT_FOUND`.
- Agents/admins work the whole tenant queue. Only admins change SLA
  policy. Only the ticket's own requester can submit CSAT.

## State machine

```
new ──► open ──► pending_customer ──► open …
 │       │  └────► on_hold ─────────► open …
 │       ├───────► resolved ──► closed
 │       └───────► closed (reason required: closing unresolved)
 └───────────────► resolved / closed (reason) / pending / on_hold
resolved ──► open (reopen)        closed ──► open (reopen ≤ 14 days)
```

- No self-transitions, no skipping the machine (`INVALID_TRANSITION`).
- Requesters may only close (confirm/withdraw) or reopen; staff do the rest.
- Closing an unresolved ticket requires a reason, and its resolution SLA
  reports `not_applicable` — never a fake "met".
- Explicit, event-logged side effects: first public staff reply moves
  `new → open`; requester reply in `pending_customer` reopens to `open`;
  replying to a `resolved` ticket reopens it; requester reply to a
  `closed` ticket reopens within 14 days (after that
  `REOPEN_WINDOW_EXPIRED` — open a new ticket); staff must reopen a
  closed ticket explicitly before replying (`TICKET_CLOSED`); assigning
  a `new` ticket moves it to `open`.
- `sweep()` (host-scheduled, nothing runs on a timer here) auto-closes
  tickets resolved >72h and reports SLA breached/at-risk tickets,
  marking each breach notified once per leg per resolution cycle.

## SLA

Wall-clock minutes per priority — **there is no business-hours/holiday
calendar in this module**, and the numbers must not be presented as
business hours:

| Priority | First response | Resolution |
|---|---|---|
| urgent | 15m | 4h |
| high | 1h | 8h |
| normal | 4h | 24h |
| low | 24h | 72h |

- First response = first **public staff** reply. Internal notes and
  requester messages never count.
- The clock **pauses** in `pending_customer` / `on_hold`; paused time
  pushes both due times out by exactly the paused duration.
- Each leg reports `met | breached | pending | paused | not_applicable`
  with `dueAt`, `remainingMs` (negative once breached) and `elapsedMs`.
- Tickets **snapshot** the tenant policy at creation; editing policy
  (admin-only, validated) affects only new tickets.
- Priority lowering loosens the SLA, so it requires a reason.
  `escalate()` raises priority one step with a mandatory reason and
  re-targets from creation — an instant breach is reported, not hidden.
  Escalating an already-urgent ticket still raises `escalationLevel`,
  so it is visible rather than a silent no-op.
- Reopening resumes the resolution clock from the original creation
  time; it does not buy a fresh SLA.

## Macros

Tenant-scoped canned replies, staff-managed: unique name per tenant
(case-insensitive), `public` or `internal` visibility, optional actions
(`setStatus`, `setPriority`, `addTags`, `assignToSelf`, `team`).

- Placeholders `{{requester_id}} {{ticket_id}} {{subject}} {{agent_id}}
  {{priority}} {{status}}` are rendered; an unknown/malformed placeholder
  fails loudly (`UNKNOWN_PLACEHOLDER`) instead of sending a half-rendered
  reply.
- Apply is **atomic**: rendering, transition validation and the audit
  hook all pass before the message + actions commit together.
- A public macro on a closed ticket fails unless the macro itself sets
  `setStatus: "open"` (no silent reopen). Internal macros never count
  as first response. Disabled macros refuse (`MACRO_DISABLED`); delete
  is soft so past `viaMacroId` references stay honest. `useCount` /
  `lastUsedAt` are counted from real applies.

## CSAT

- The ticket's own requester rates **1–5 once per resolution cycle**,
  only while `resolved`/`closed`. Ratings are immutable — a second
  submit is `CSAT_ALREADY_SUBMITTED`, not an overwrite.
- Reopening archives the rating (staff-visible history) and a fresh
  rating may be given after re-resolution.
- `csatStats`: `ratedCount`, `eligibleCount` (currently
  resolved/closed), `average` and `responseRate` are **`null` when
  there is no data** (never 0), plus the 1–5 distribution.

## Other behaviour

- **Idempotent create**: `idempotencyKey` dedupes per tenant+requester
  and returns `{deduplicated: true}` — including while creation is
  kill-switched off, since a replay creates nothing.
- **Optimistic concurrency**: mutations accept `expectedVersion`;
  a stale write is `VERSION_CONFLICT`.
- **Attachments are references only** (`{name, sizeBytes, contentType,
  storageKey?}`, ≤10, ≤25 MiB each). This module does not upload, store,
  scan or serve files — making an attachment real is the host storage
  layer's job.
- **Audit hooks**: every mutation emits an event to the per-tenant log
  and the optional `onAudit` hook **before** committing; a throwing hook
  aborts the change (`AUDIT_HOOK_FAILED`).
- **Kill-switch** flags `module`, `ticketCreate`, `macros`, `csat`
  (actor + reason required to disable, audited, host-only — not routed).
  `module` off blocks all writes; **reads always stay** (get/list/stats)
  so tickets remain inspectable during an incident. `ticketCreate` off
  stops new tickets while existing-ticket work continues.

## Routes

Framework-agnostic `createSupportRoutes(service)`; `tenantId`/`actorId`/
`actorRole` come from host context only. `POST|GET /support/tickets`,
`GET /support/tickets/:id`, `POST …/:id/replies|notes|status|assign|
priority|tags|escalate|csat`, `POST …/:id/macros/:macroId/apply`,
`GET|POST /support/macros`, `PATCH|DELETE /support/macros/:id`,
`GET|PUT /support/sla-policy`, `GET /support/stats`,
`GET /support/csat/stats`, `POST /support/sweep`. Kill-switch is 403.

## Honest limitations

- **In-memory reference store.** `SupportStore` is the contract;
  production needs an adapter over `migrations/0001_support.sql`
  (RLS, composite tenant FKs, append-only events, CSAT uniqueness).
  The migration has **not** been run against a live PostgreSQL in this
  module's tests; vocabulary/RLS presence is test-verified.
- **Wall-clock SLA only** — no business-hours, holiday or timezone
  calendar. Do not sell these targets as business hours.
- **No notifications**: breach/at-risk is reported by `sweep()` for the
  host to alert on; this module sends nothing (no fake "notified").
- **No file storage, email ingestion, live chat or AI drafting** —
  `channel` records where a ticket came from; the host owns transport.
- The host owns authentication, tenant existence, agent identity, and
  gating the host-only kill-switch call.

## Layout

| File | Purpose |
|---|---|
| `states.js` | state machine, vocabularies, reopen/auto-close windows |
| `sla.js` | default policies, pause-aware SLA computation, risk scan |
| `service.js` | `SupportService`: tickets, replies/notes, macros, CSAT, stats, sweep |
| `routes.js` | framework-agnostic HTTP handler |
| `validation.js` | ids, actor, text/tags/attachments, rating, pagination |
| `kill-switch.js`, `errors.js`, `store.js` | flags; stable error codes; per-tenant store |
| `migrations/` | PostgreSQL up/down (`support_*` tables, RLS) |
| `tests/support.test.js` | `node --test` suite (23 tests) |

## Run tests

```sh
node --test tests/*.test.js   # or: npm test
```

## PostgreSQL adapter (Wave 16)

`postgres-store.js` (`PostgresSupportStore`) persists tickets (with
messages/events/CSAT), macros, SLA policies, audit log and kill-switch
history over the packages/db port (migrations 0001+0002+0003; 0003 adds
`last_reopened_at`): creation is idempotent per requester+key,
`saveTicket` is version-conditional, and `hydrate(tenantId)` loads a
`SupportStore` bucket with the idempotency map rebuilt. It is the
durable layer beside the synchronous service, not yet wired into the
live path (host/coordinator work), and is tested against a recording
fake pool (`tests/postgres-store.test.js`, 9 tests), NOT a live
PostgreSQL.

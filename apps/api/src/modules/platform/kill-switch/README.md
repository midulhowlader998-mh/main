# Kill switch (steps 191–195)

When a feature or a provider path is in trouble, switch off only
that part — never the whole system, never silently, and never a
security check.

## Rules

1. **No switch for security checks.** A key/category naming one
   (auth, rbac, audit, session, rate-limit, webhook-verify, …)
   cannot even be registered (`SECURITY_FLAG_FORBIDDEN`, DB CHECK
   too), so no toggle can open a security path.
2. **Every change is audited before it moves.** Platform admin only,
   reason (10–500 chars, no secret-like text) and `expectedVersion`
   required; who/why/previous state go to the append-only
   `flag_changes` log and the audit port. Audit absent/failing =
   honest 503, state untouched. No delete path exists.
3. **Disabled means an honest bn/en message** (`FEATURE_DISABLED`
   503), never an empty or fabricated success. The admin's internal
   reason is never shown to users.
4. **Global off is a hard kill** for every tenant. A tenant exception
   (only where the flag allows it) can only restrict further — one
   tenant off while others stay on — and can never reopen a global
   kill (`GLOBAL_DISABLED`).
5. **The server decides from current state on every request.**
   Decisions carry the flag version; a stale caller is told so and
   still gets the current decision — a cached "on" never outlives a
   kill. Unknown keys fail closed.

## Edge behaviour (step 194)

- In-flight work may finish (`completed_after_disable`), a
  cooperative `checkpoint()` says stop at the next safe point, and
  no new work starts while off.
- Background jobs arriving while off are held in a bounded queue,
  released in order on reopen, honestly rejected when full
  (`HELD_QUEUE_FULL`) — never silently dropped, never run.
- A stale/wrong admin screen cannot toggle (`VERSION_CONFLICT`);
  the admin screen shows the all-tenant warning before any action.
- Idempotency keys replay the same change; a different payload on
  the same key conflicts. Change attempts (including forbidden
  ones) are rate-limited per actor (30/hour default).
- Blocked evaluations are counted and recorded for observability.

## Host port (Coordinator wires; absent = honest 503)

`auditPort.record(event)`. Port error text is never stored/returned.
Flag registration is host/code-level seeding (`registerFlag`), not
an API route.

## API (pure handler; shared wiring/OpenAPI are the Coordinator's)

`GET /api/admin/flags`, `PATCH /api/admin/flags/{key}`,
`GET /api/flags/effective` (own session tenant only; no reasons,
no who, no other tenant's exception). Screens: admin switch list +
honest disabled-feature message, bn/en, text state label (never
colour-only), touch target ≥ 44px.

Tables: `feature_flags`, `flag_changes`, `flag_evaluations`
(RLS forced, no app-role policy; change log references the flag
`ON DELETE RESTRICT`).

# Collision fix design: passkey (steps 16–20) × tenant creation (steps 36–40)

Architect decision record for the whole-repo run **2,209 pass / 11 fail**
(2,220 total). No code is changed by this document; it assigns the fix.

## 0. State at writing (recounted, not assumed)

The passkey return-cycle fixes were already landing while this was
written. Architect re-ran the affected subset
(`apps/api/src/modules/identity/passkey/*.test.ts` +
`packages/db/tests/rls-coverage.test.js`): **99 tests, 96 pass, 3 fail**
(one test was added since the 2,220 run, so totals must be recounted,
not carried over). Of the original 11 failures, **8 are already green**
in current code; **3 remain**:

1. `probe: postgres adapter expresses atomicity in SQL shape`
   (`security-probe.test.ts`, unscripted eviction `DELETE`).
2. `RLS: every tenant-module table is ENABLE+FORCE except named exemptions`
   (deny-all set gained two tenant-creation tables).
3. `RLS: every table carrying a tenant column has a policy`
   (`tenant/tenant_creation_requests`).

The verdicts below cover all 11, because the 8 green ones must be
verified as *correctly* fixed (not test-weakened) before merge, and
two small hardening items in §3 ride the same pass.

## 1. Root cause of the collision

Not one bug — two parallel topics each finished their own files and
missed a cross-owned exact gate:

- **Passkey QA/Security return cycle** correctly changed behaviour
  (burn-first challenges, atomic cap, challenge-store cap) and updated
  its own scripted test (`postgres-repository.test.ts`), but not the
  Security-owned scripted probe (`security-probe.test.ts`), whose fake
  pool asserts the exact statement sequence.
- **Tenant creation (steps 36–40)** shipped migration `0006` with a
  deliberate RLS posture (see §4) but did not classify the two new
  tables in the Wave-14 exact-set gate (`rls-coverage.test.js`).

Both gates working as designed: exact-set/scripted tests exist so a
new table or a new statement cannot slip in unclassified. Prevention
is process, not weaker gates: whole-repo `npm test` before a topic is
called done, however green the topic's own files are.

## 2. Verdict per failure

Rule applied throughout: `[defect]` and `probe:` behaviour tests encode
intended security behaviour (passkey design §2.2/§2.3) — **code must
meet them, they are never edited to pass**. Scripted fake-DB tests may
be updated only where the new SQL is correct and at least as atomic,
and the update must keep or add assertions.

| # | Failure | Wrong side | Root cause / fix |
|---|---------|-----------|------------------|
| 1 | `insertChallenge` script mismatch | test script (stale) | Code added a second `DELETE` (cap eviction beyond `MAX_STORED_CHALLENGES = 10_000`, `OFFSET $1` with `9999`) inside the same transaction as the bounded expired cleanup (`LIMIT 100`) and insert. Correct and stronger: the public options endpoint cannot grow the table without bound, matching the in-memory adapter (design §2.2). Script updated to `BEGIN, DELETE, DELETE, INSERT, COMMIT` with `LIMIT 100` / `OFFSET` / param assertions. **Done, green.** |
| 2 | `insertCredential` plain INSERT vs `SELECT … FOR UPDATE` | test script (stale) | Code now serialises on the account row lock, then duplicate check, live-cap count, insert — one transaction. Correct and stronger (see #4). Script updated; duplicate-in-transaction, cap-reached, and unique-index-backstop (23505 → `IDENTITY_DUPLICATE`) cases added. **Done, green.** |
| 3 | `[defect]` credential-id length mismatch must be `PASSKEY_FAILED`, not crash | **code** | `timingSafeEqual(attested, presented)` throws `RangeError` on unequal lengths, escaping as a crash instead of generic failure. Fix: length check first, short-circuit (`service.ts:295`). Same guard already on user-handle compare (`service.ts:413`); `rpIdHash` compare is fixed-length SHA-256, safe. **Done, green.** |
| 4 | `[defect]` cap under parallel registration | **code** | Cap was a service-side `countLiveCredentials` pre-check — two parallel finishes both pass, both insert. Fix: cap re-checked atomically inside `insertCredential(credential, maxLivePerAccount)` in **both** adapters (memory: one synchronous step; PostgreSQL: account-row lock). Pre-check stays as the friendly path only; atomic rejection is the same `VALIDATION_ERROR/limit_reached`. Duplicate `credential_id` (live or revoked, any account) throws `IDENTITY_DUPLICATE`, genericised by the service so ownership never leaks. **Done, green.** |
| 5 | `[defect]` challenge burns even when origin validation fails | **code** | Strict `clientDataJSON` parsing (origin/type/crossOrigin) ran before the challenge was consumed, so a wrong-origin attempt left the challenge reusable corrected. Fix (design §2.2 burn-first): leniently extract the challenge value, `consumeChallenge` (one conditional `UPDATE … RETURNING`) **before** any judging; every later failure leaves it burned. Owner pre-checks (account state, fresh step-up, cap, kill-switch) still run before extraction in registration and do not burn — the design's stated exception. **Done, green.** |
| 6 | probe: challenge burns on clientData parse fail | **code** | Same root as #5, authentication + registration variants (origin, `crossOrigin`, type). "Parse fail" here means strict validation fails after the challenge is extractable. A response whose challenge cannot be extracted at all (broken JSON/base64) has nothing identifiable to burn and fails generically — that is the design boundary, not a gap. **Done, green.** |
| 7 | probe: credential cap + challenge flooding | **code** | Same root as #4 (parallel cap) plus unbounded challenge store. Fix: atomic cap (#4) and `MAX_STORED_CHALLENGES` in both adapters — expired first (bounded batch), then oldest evicted. Trade-off, accepted in design §2.2: under a flood, oldest live challenges are evicted; route rate-limiting on the options endpoint is the outer brake (coordinator wiring). **Done, green** (exactness caveat §3). |
| 8 | probe: credential-id length mismatch generic | **code** | Same root as #3, swept over presented lengths. **Done, green.** |
| 9 | probe: postgres adapter atomicity SQL shape, unscripted `DELETE` | test script (stale) | Same new SQL as #1/#2; this script was not updated. **Remaining — exact rewrite in §3.** |
| 10 | RLS deny-all set: `tenant/tenant_creation_attempts`, `tenant/tenant_creation_requests` | gate classification missing | Migration `0006` is correct (§4); the exact `DENY_ALL` set was not extended. **Remaining — test-only fix in §4.** |
| 11 | RLS tenant-column: `tenant_creation_requests` has `tenant_id`, no policy | gate classification missing | `tenant_id` there is a nullable **outcome reference**, not row ownership (§4). Adding a tenant policy would be wrong and weaker. **Remaining — test-only fix in §4.** |

## 3. Developer A — passkey (remaining work + hardening)

Files (exclusive): `apps/api/src/modules/identity/passkey/postgres-repository.ts`,
`memory-repository.ts`, `types.ts` (port doc only),
`postgres-repository.test.ts`, and the scripted section of
`security-probe.test.ts` (the postgres-shape test, ~line 1904).
**Not** `qa-probe.test.ts`, `passkey.test.ts`, `service.ts` behaviour,
or any `[defect]`/probe assertion — those are already correct and green.

### 3.1 Rewrite the probe script to the new statement sequence (#9)

Script entries, in order, with the existing `check()` assertions kept
and the marked ones added:

```
insertChallenge:  SELECT pg_advisory_xact_lock…   (new, §3.2)
                  DELETE … expires_at … LIMIT 100
                  DELETE … ORDER BY created_at DESC, id DESC OFFSET $1
                  INSERT INTO identity_webauthn_challenges
consumeChallenge: UPDATE … used_at IS NULL … expires_at > $2 … RETURNING  (unchanged)
insertCredential: SELECT id FROM identity_accounts WHERE id = $1 FOR UPDATE  rows [{id}]
                  SELECT id FROM identity_passkey_credentials WHERE credential_id = $1  rows []
                  SELECT COUNT(*) … revoked_at IS NULL  rows [{count: "0"}]
                  INSERT INTO identity_passkey_credentials  error 23505
revoke / record:  unchanged
```

- Pass an explicit cap: `repo.insertCredential(credential, 10)` — the
  old call omitted it, which under the new signature silently disables
  the cap check (`count >= undefined` is false). See §3.3.
- Added checks: advisory lock present before the deletes; eviction
  statement contains `OFFSET $1` with param `9999`
  (`MAX_STORED_CHALLENGES - 1`); account-lock statement present before
  the credential insert; `BEGIN`/`COMMIT` framing around
  `insertChallenge`. No existing `check()` removed; tally attempts
  must not drop.

### 3.2 Make the PostgreSQL challenge cap exact, like memory

Current eviction is correct per transaction but the cap is **soft
under concurrency**: two concurrent `insertChallenge` transactions
each evict to 9,999 visible rows and insert, landing above 10,000;
neither sees the other's uncommitted row. The code comment claims
"the same cap the in-memory adapter enforces" — currently false under
parallel options calls. Fix: first statement in the transaction,

```sql
SELECT pg_advisory_xact_lock(hashtext('identity_webauthn_challenges'))
```

serialising challenge inserts (options-endpoint rate; the eviction
already walks the `(created_at DESC, id DESC)` index to offset 9,999,
so the lock is not the expensive part). Update
`postgres-repository.test.ts` script likewise
(`BEGIN, SELECT, DELETE, DELETE, INSERT, COMMIT`). With the lock the
invariant `rows ≤ 10,000` holds, so the eviction `DELETE` removes at
most a row or two after expired cleanup — no separate bound needed.
Memory adapter: add `id` as eviction tie-break (currently
`createdAt` only) for deterministic parity with the SQL ordering.

### 3.3 Cap argument must fail closed

Both adapters: `insertCredential` throws `TypeError` unless
`maxLivePerAccount` is an integer `>= 1`. A missing/`NaN` cap must
never mean "no cap". The service already passes validated config;
this guards direct repository callers (as the stale probe showed).

### 3.4 Account-lock row must exist (PostgreSQL)

If `SELECT … FOR UPDATE` returns no row, throw
`IdentityError("ACCOUNT_NOT_FOUND")` instead of proceeding to an FK
violation (`23503`, unmapped raw `DbError`). Unreachable via the
service (`requireOpenAccount` runs first); this is honest failure for
direct callers. Script rows for the lock become `[{ id: "acct-1" }]`;
add the missing-account case to `postgres-repository.test.ts`. Note in
the `types.ts` port doc that PostgreSQL is stricter here (memory has
no account table to check).

Explicitly **not** changed: duplicate-check-then-insert cross-account
race is already decided by the `credential_id` unique index with
23505 mapped to `IDENTITY_DUPLICATE`; no `ON CONFLICT` upsert path
(revoked credentials must never resurrect).

## 4. Developer B — RLS classification (test-only)

File (exclusive): `packages/db/tests/rls-coverage.test.js`.
**No migration edit** — `0006_tenant_creation.sql` is correct as
shipped and editing it would cause checksum drift on applied
databases. No policy is added anywhere.

### 4.1 Why deny-all is the correct design for both tables

Following the existing patterns, not inventing a new one:

- Tenant creation is **pre-context**: no tenant exists yet, so no
  `app.tenant_id` can authorise the rows. Migration `0003` already
  puts create / slug-availability / host-resolution on the BYPASSRLS
  service role; `creation/postgres-store.ts` runs on that same
  pre-context service connection. `0006` therefore gives
  `tenant_creation_requests` and `tenant_creation_attempts`
  `ENABLE + FORCE` RLS with **no app-role policy**: the app role fails
  closed, only the service role touches creation records. This is the
  established deny-all pattern — kill-switch history tables,
  `billing_webhook_events`, `payments_webhook_events`,
  `payments_audit_log`, and books user tables (`books 0004`: user-scoped,
  no `app.account_id` in RLS, deny-all until that separate work exists).
- `tenant_creation_requests.tenant_id` is **not row ownership**: it is
  nullable, set only on `status = 'completed'`, and names the tenant
  the creation produced. Ownership is `account_id` (PK is
  `(account_id, idempotency_key)`). A `tenant_isolation` policy on it
  would (a) never match failed/orphaned rows, (b) let any
  tenant-context connection read the creator's `account_id`,
  fingerprint, slug and failure record — a leak, not a protection —
  and (c) if all-command, let a tenant connection write creation
  records. Deny-all is strictly stronger.
- `tenant_creation_attempts` has no tenant column at all; it is the
  per-account rate-limit log. App-readable attempts would be a
  rate-limit oracle. Deny-all.
- The genuinely tenant-scoped `0006` tables already have policies and
  are not in dispute: `tenant_settings` (select + update, split),
  `tenant_creation_audit_outbox` (select only, append-only for app
  role). `tenant/creation/migrations.test.ts` already asserts
  4× ENABLE, 4× FORCE, exactly those 3 policies.
- Future `app.account_id` policy (does not exist anywhere yet) is
  separate work; if it ever lands, `tenant_creation_requests` gets
  SELECT-own-account only, writes stay service-role, attempts stay
  deny-all. Not this fix.

### 4.2 Exact gate edits

1. Add to `DENY_ALL`, with the reason in a comment:
   `"tenant/tenant_creation_attempts"`, `"tenant/tenant_creation_requests"`
   (steps 36–40, pre-context account-scoped, service role only).
2. In the tenant-column test, extend the existing conscious-exemption
   set (today `identity/identity_sessions`, whose `tenant_id` is bound
   context, not ownership) with `"tenant/tenant_creation_requests"`
   and a comment stating the outcome-reference reasoning above.
   Rename the set to reflect both cases (e.g. `notRowOwnership`) or
   keep the name — either way the exemption stays an exact, commented
   set, never a pattern/wildcard.
3. Strengthen, mirroring the payments classification test: an explicit
   tenant-creation block asserting the four `0006` tables are
   ENABLE+FORCE with policies exactly
   `tenant_settings: [tenant_isolation_select, tenant_isolation_update]`,
   `tenant_creation_audit_outbox: [tenant_isolation_select]`,
   `tenant_creation_requests: []`, `tenant_creation_attempts: []`,
   and that no fifth `tenant_creation_*` table appears unclassified.

This is classification, not weakening: the tables move from
"unclassified, gate red" to "named deny-all, gate exact" — the same
treatment every prior deny-all table received.

## 5. Ownership split (disjoint, parallel-safe)

| | Developer A (passkey) | Developer B (RLS) |
|---|---|---|
| Edits | `identity/passkey/{postgres-repository,memory-repository,types}.ts`, `postgres-repository.test.ts`, scripted section of `security-probe.test.ts` | `packages/db/tests/rls-coverage.test.js` only |
| Reads only | passkey design §2.2/§2.3, `qa-probe.test.ts` | tenant `0003`/`0006`, `creation/postgres-store.ts`, books `0004` |
| Must not touch | tenant module, `rls-coverage.test.js`, migrations, `[defect]`/probe assertions | any migration, tenant code, passkey files |

No shared file, no signature change (`insertCredential` cap parameter
already landed), no import change — the two can run in parallel.
Coordinator-only: whole-repo test + typecheck, diff audit, status
docs, commit/push. If Developer B finds the creation store wired on
the app role anywhere, that is a coordinator escalation (it must fail
closed there by design), not a reason to add a policy.

## 6. Acceptance criteria

1. Affected subset green: passkey tests + `rls-coverage.test.js`,
   **fail 0**, count recounted and stated (99 at writing).
2. Whole-repo `npm test` green: **fail 0**, total recounted (was
   2,209 pass / 11 fail / 2,220 total before the return cycle landed).
3. `npm run typecheck` clean.
4. Diff audit: no `check()`/`assert` removed from
   `security-probe.test.ts` or `qa-probe.test.ts`; security tally
   attempts ≥ 727 with `open: 0`; `[defect]` tests byte-unchanged.
5. Probe script asserts the full new sequences (§3.1), including
   advisory lock, eviction `OFFSET`/param, account lock, explicit cap.
6. Cap guard (§3.3) and missing-account (§3.4) cases covered in
   `postgres-repository.test.ts`.
7. RLS gate: both tables in `DENY_ALL`; tenant-column exemption exact
   and commented; explicit four-table classification block (§4.2.3);
   **zero diff** to any migration file.
8. Honest limits stated in the merge report: real-PostgreSQL
   application is still not proven (SQL shape over a recording fake
   pool + in-memory reference semantics only, passkey design §6);
   route rate-limiting for the options endpoint remains coordinator
   wiring. Neither is claimed fixed by this collision pass.

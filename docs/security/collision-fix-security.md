# Collision fix — security review

Reviewer: security (independent re-run, no code edited, no push).
Scope: passkey hardening (advisory-lock challenge cap, fail-closed cap
`TypeError`, `ACCOUNT_NOT_FOUND`, challenge burn, credential-id length
guard) + RLS deny-all classification for tenant-creation tables, per
`docs/architecture/collision-fix-design.md`.

## Verdict

**Approve.** Every attack I ran was blocked; no open attack path found
in the changed code. Residual items are proof/wiring limits (§5), not
code defects. Real PostgreSQL behaviour is **unproven** (§5.1) — this
review does not claim it.

## 1. Counted evidence (run by reviewer, 2026-12-21)

| Run | Result |
|---|---|
| `security-probe.test.ts` + `rls-coverage.test.js` | 27 tests, 27 pass, 0 fail |
| Probe tally (printed by the probe itself) | **741 attempts / 741 blocked / 0 open** (≥ 727 floor in design §6.4; cap-flooding 11/11, postgres-shape 14/14, challenge 46/46) |
| Full passkey subset + RLS gate (`passkey/*.test.ts` + `rls-coverage.test.js`) | **114 tests, 114 pass, 0 fail** (design counted 99 at writing; tests were added since — recounted, not carried over) |
| Reviewer's own attack script (direct repository attacks, §3) | **32 attempts / 32 blocked / 0 open** |
| RLS gate tests | 8/8 pass, incl. new exact tenant-creation classification block |

## 2. Code inspection (changed surfaces)

- `postgres-repository.ts:insertChallenge` — first statement in the
  transaction is `SELECT pg_advisory_xact_lock(hashtext('identity_webauthn_challenges'))`,
  then bounded expired cleanup (`LIMIT 100`), then eviction
  `ORDER BY created_at DESC, id DESC OFFSET $1` with
  `MAX_STORED_CHALLENGES - 1 = 9999`, then INSERT. The lock makes the
  10,000 cap exact under concurrency (previously soft: two
  transactions each evicted to their visible rows). A `hashtext`
  collision with another advisory lock would only add serialisation,
  never break correctness.
- Both adapters, `insertCredential`: `TypeError` unless
  `maxLivePerAccount` is an integer `>= 1`, thrown **before** any
  transaction/storage. A missing/`NaN` cap can no longer silently mean
  "no cap" (`count >= undefined` is false — the exact stale-probe bug).
- PostgreSQL `insertCredential`: account-row `SELECT … FOR UPDATE`
  serialises duplicate check → live-cap count → INSERT in one
  transaction; empty lock result throws `IdentityError("ACCOUNT_NOT_FOUND")`
  instead of leaking a raw FK violation (23503). Cross-account
  duplicate race is still decided by the `credential_id` unique index,
  23505 mapped to `IDENTITY_DUPLICATE`, which the service genericises
  to `PASSKEY_FAILED` — ownership (own/other/revoked) never leaks. No
  `ON CONFLICT` upsert: revoked credentials cannot resurrect.
- Challenge burn (`service.ts`): `extractChallenge` → `spendChallenge`
  (one conditional `UPDATE … used_at IS NULL AND expires_at > $2 …
  RETURNING`) runs before strict `clientDataJSON` judging in both
  registration and authentication; wrong-origin/`crossOrigin`/type
  failures leave the challenge burned. Registration owner pre-checks
  (account state, step-up, cap, kill-switch) still precede extraction
  and do not burn — the design's stated exception, not a hole: those
  checks reveal nothing to a non-owner and the challenge stays bound
  to account + purpose. A response with no extractable challenge has
  nothing identifiable to burn and fails generically (design boundary).
- Credential-id length guard (`service.ts:295`): length check
  short-circuits before `timingSafeEqual`, so a length mismatch is
  generic `PASSKEY_FAILED`, not a `RangeError` crash. I swept every
  `timingSafeEqual` site in the identity module: user-handle compare
  length-guarded, `rpIdHash` is fixed 32-vs-32, password compare
  length-checked against `KEY_LENGTH`, token-hash compare guarded,
  TOTP both sides 6 digits. No other length-mismatch crash path.
- Memory adapter: eviction ordering now `createdAt` + `id` tie-break,
  deterministic parity with the SQL ordering; cap/duplicate/insert in
  one synchronous step (no `await` between check and mutate).

## 3. Reviewer attack checks (32/32 blocked)

Direct attacks against both adapters (memory for real, PostgreSQL over
a recording fake — SQL shape/order only, see §5.1):

- **Cap race**: 20 parallel `insertCredential`, cap 5 → exactly 5
  stored, 15 `VALIDATION_ERROR/limit_reached`. Cross-account parallel
  claim of one `credentialId` → exactly 1 wins, loser
  `IDENTITY_DUPLICATE`. PostgreSQL shape: `FOR UPDATE` precedes count
  and INSERT in one transaction; cap-reached case never issues INSERT.
- **Fail-closed cap**: `undefined, null, NaN, 0, -1, 1.5, Infinity,
  "10"` × both adapters (16 attempts) → `TypeError` every time;
  memory stored nothing, PostgreSQL opened zero transactions.
- **Missing account**: lock returns no row → `ACCOUNT_NOT_FOUND`,
  exactly 1 statement issued, no INSERT (no raw 23503 path).
- **Challenge flooding**: 10,025 inserts into memory store → oldest 25
  evicted, `hash-25` and newest consumable: cap is exactly 10,000,
  not 10,001. PostgreSQL shape: advisory lock is statement 1,
  expired-cleanup `LIMIT 100` statement 2, eviction `OFFSET $1`
  param `9999` statement 3, INSERT last.
- **Burn/replay**: 10 parallel consumes of one challenge → exactly 1
  winner; replay after burn → `null`; expired challenge → `null`.
  Duplicate challenge hash → `IDENTITY_DUPLICATE`. Burn-on-parse-
  failure itself is covered by the probe (challenge 46/46) and the
  code order in §2.

## 4. RLS deny-all classification (tenant creation, steps 36–40)

- Migration `0006` (read, not edited): all four tables
  `ENABLE + FORCE` RLS; exactly 3 policies —
  `tenant_settings` select+update split, `tenant_creation_audit_outbox`
  select-only; `tenant_creation_requests` and
  `tenant_creation_attempts` deliberately **no policy** = deny-all for
  the app role. No `GRANT`/`REVOKE` in the migration (role names are
  host wiring, §5.3).
- Classification is correct and is not a weakening: creation is
  pre-context (no tenant exists, so no `app.tenant_id` can authorise
  the rows); `tenant_creation_requests.tenant_id` is a nullable
  outcome reference, not ownership (ownership is `account_id`, PK
  `(account_id, idempotency_key)`). The alternative — a
  `tenant_isolation` policy on that column — would be the leak: any
  tenant-context connection could read the creator's `account_id`,
  fingerprint, slug and failure record, and failed/orphaned rows
  (`tenant_id NULL`) would match nobody. App-readable attempts would
  be a rate-limit oracle. Deny-all is strictly stronger, matching the
  established webhook/audit/kill-switch-history pattern.
- Gate edits are exact sets, no wildcards: both tables added to
  `DENY_ALL` with reason comments; tenant-column exemption set renamed
  `notRowOwnership` = {`identity/identity_sessions`,
  `tenant/tenant_creation_requests`}, each commented; new explicit
  block asserts the four 0006 tables' ENABLE+FORCE and exact policy
  lists and that no further `tenant_creation_*` table appears
  unclassified. A future table or policy cannot slip in silently.
- `creation/postgres-store.ts` documents it runs on the pre-context
  service connection; I found no construction site wiring it (or
  `PostgresPasskeyRepository`) outside tests/exports — see §5.3.

## 5. Open / honest limits (3 open, 0 attack paths)

1. **Blocked — real PostgreSQL unproven.** All PostgreSQL evidence is
   SQL shape over a recording fake pool plus in-memory reference
   semantics. Not proven on a server: advisory-lock serialisation,
   eviction `OFFSET` behaviour, `FOR UPDATE` cap race, RLS deny-all
   actually refusing the app role, `FORCE` vs table-owner, and
   `BYPASSRLS` service-role behaviour. Needs the pg-proof run against
   a real server before any "proven" claim.
2. **Open — options-endpoint rate limiting is still coordinator
   wiring.** The cap stops unbounded growth, but under a flood the
   oldest *live* challenges are evicted (availability attack on
   in-flight ceremonies), and the advisory lock serialises all
   unauthenticated challenge inserts, so a flood also creates lock
   contention. Accepted trade-off in design §2.2; the outer brake
   (route rate limit) is not in this diff and must not be forgotten.
3. **Open — host wiring unproven.** No production construction site
   exists yet for the creation store / passkey PostgreSQL repository,
   so which role each connection uses is unverified. Wired on the app
   role, creation fails closed (availability bug, safe direction);
   if the app role ever held `BYPASSRLS`, deny-all would be void.
   Check role assignment at host integration.

Low notes (not counted open, no action required for this fix):
memory `insertChallenge` evicts before the duplicate-hash check and a
same-`id` insert would overwrite — neither is attacker-reachable via
the service (ids/hashes are server-generated random), PostgreSQL PK
rejects both. `tenant_settings`/outbox policies compare bare
`current_setting('app.tenant_id', true)` as text (no `NULLIF`/cast):
unset setting yields `''`, matching no real tenant row; only a
hypothetical `tenant_id = ''` row could be read by an unset-context
connection. Pre-existing in 0006, not introduced by this fix.

## 6. Counts summary

- Probe: 741 attempts / 741 blocked / 0 open.
- Reviewer attacks: 32 / 32 / 0.
- Tests re-run: 114 pass / 0 fail (passkey subset + RLS gate).
- Open items: 3 (1 blocked on real PostgreSQL, 2 wiring) — none is an
  exploitable path in the reviewed code.
- Code edited by reviewer: none. Push: none.

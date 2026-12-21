# Collision fix QA — passkey (16–20) × tenant creation (36–40)

QA Engineer verification of `docs/architecture/collision-fix-design.md`
acceptance criteria (§6), run independently on 2026-12-21 (Asia/Dhaka).
No code edited by QA; no push.

## Verdict

**PASS with two evidence caveats** (below): whole repo green,
typecheck clean, no test weakening found in current content. The
"byte-unchanged" / "zero migration diff" claims cannot be diff-proven
because the repo has **0 git commits** (every file untracked), and the
five former `[defect]` tests were renamed to `[regression]` during
this QA run — assertions intact, but not byte-unchanged.

## Counted evidence (QA's own runs)

| Run | Command | Result |
|---|---|---|
| Whole repo | `npm test` | **2,233 pass / 0 fail** / 0 cancelled / 0 skipped / 0 todo, 29 suites, exit 0, 126.7 s |
| Typecheck | `npm run typecheck` (`tsc -p tsconfig.json`) | exit 0, no diagnostics |
| Passkey subset | `node --import ./tools/test-setup.mjs --test "apps/api/src/modules/identity/passkey/*.test.ts"` | **106 pass / 0 fail**, exit 0 |
| RLS gate | `node --import ./tools/test-setup.mjs --test packages/db/tests/rls-coverage.test.js` | **8 pass / 0 fail**, exit 0 |

Claim reconciliation:

- Claimed "passkey subset 100/100, RLS 8/8": RLS exact. Passkey
  recount is 106/106 for the whole directory; 100 = 106 − 6
  (`cbor.test.ts`), i.e. the claim excluded cbor. Per file:
  cbor 6, passkey 29, postgres-repository 11, qa-probe 41,
  security-probe 19 (= 106). Combined affected subset
  (passkey dir + RLS) = **114 pass / 0 fail** (design §6.1 said
  "99 at writing" — recounted, not carried over).
- Whole-repo total moved 2,220 (2,209 + 11 fail, pre-fix) →
  **2,233 pass / 0 fail** (+13 net new tests, consistent with the
  added cap-guard, missing-account, RLS classification and
  duplicate/cap script cases).

## No test weakened — checks performed

- `security-probe.test.ts`: **119 `check(` call sites** (incl. the
  `check` definition), **14 inside the postgres-shape test**;
  `assert` occurrences: security-probe 32, qa-probe 144,
  postgres-repository 74, passkey 79, cbor 22.
- Security tally printed by the whole-repo run:
  `SECURITY-PROBE-TALLY … "total":{"attempts":741,"blocked":741,"open":0}`
  — **741 ≥ 727** required by §6.4, `open: 0`; postgres-shape
  category 14 attempts / 14 blocked / 0 open (the added advisory-lock,
  eviction OFFSET/param, BEGIN/COMMIT and account-lock checks are in
  that count).
- No `.skip`, `.only` or `todo(` in any passkey test file or
  `rls-coverage.test.js` (grep: no matches); whole-repo run confirms
  skipped 0 / todo 0.
- The five defect-behaviour tests (credential-id length mismatch,
  parallel cap, challenge burn on origin failure, one user handle,
  label surrogate) were read in full: assertions still encode the
  strict behaviour (exact `PASSKEY_FAILED`, exactly-one-of-two
  parallel finishes at cap 1, corrected retry also rejected, single
  user handle, well-formed label ≤ 120). **But:** at QA start they
  were named `[defect] …`; during the run the file changed
  (mtime 2026-12-20 19:18 UTC) and they are now `[regression] …`,
  header comment included. Rename only, no assertion change seen —
  yet §6.4 "`[defect]` tests byte-unchanged" is **not literally
  true** and, with no git baseline, byte-level unchangedness of any
  file (including "no `check()` removed" and "zero migration diff")
  is **unprovable from this repo**. Current counts/tally above are
  the substitute evidence; coordinator should confirm the rename was
  intended.
- Migration `0006_tenant_creation.sql` present, sha256
  `99e326791dc01273310a4817c446907d2e785bdd7c12dc8424273f5db71bcb03`;
  QA made no edit. Zero-diff vs. shipped version: not verifiable
  (no commits).

## Acceptance criteria (§6) one by one

1. **Affected subset green** — ✅ 114/114 (106 passkey dir + 8 RLS),
   recounted above.
2. **Whole-repo `npm test` fail 0** — ✅ 2,233/2,233.
3. **Typecheck clean** — ✅ exit 0.
4. **No check/assert removed; tally ≥ 727, open 0; [defect]
   byte-unchanged** — ⚠️ tally 741/open 0 ✅; counts strong, no
   skip/only; byte-unchanged unprovable (no git baseline) and the
   `[defect]`→`[regression]` rename happened mid-QA (assertions
   intact on read).
5. **Probe script full new sequences (§3.1)** — ✅ read at
   `security-probe.test.ts:1904`: script order advisory lock →
   DELETE → DELETE → INSERT; consume conditional UPDATE; account
   `FOR UPDATE` rows `[{id:"acct-1"}]` → duplicate SELECT → COUNT
   `"0"` → INSERT 23505; explicit cap `insertCredential(…, 10)`;
   added checks for lock-before-delete, `OFFSET $1` + param `9999`
   + `ORDER BY created_at DESC, id DESC`, BEGIN/COMMIT framing,
   account-lock-before-insert, no `ON CONFLICT`.
6. **Cap guard (§3.3) + missing account (§3.4) covered** — ✅
   `postgres-repository.test.ts`: "cap argument fails closed in both
   adapters" (missing/NaN/fractional/<1 → `TypeError`, cap 1 valid);
   missing account-lock row → `ACCOUNT_NOT_FOUND`. Code side verified
   in both adapters (`Number.isInteger … < 1` → `TypeError`) and
   `types.ts` port doc notes PostgreSQL stricter here. Memory
   eviction tie-break `createdAt` then `id` present (§3.2 parity);
   advisory lock is first statement in the challenge transaction.
7. **RLS gate classification (§4.2)** — ✅ both
   `tenant/tenant_creation_attempts` and
   `tenant/tenant_creation_requests` in `DENY_ALL` with reason
   comment; tenant-column exemption set renamed `notRowOwnership`,
   exact two entries (`identity/identity_sessions`,
   `tenant/tenant_creation_requests`) with outcome-reference comment,
   no wildcard; explicit four-table block asserts ENABLE+FORCE and
   policies exactly `tenant_settings: [select, update]`,
   `tenant_creation_audit_outbox: [select]`, requests/attempts `[]`,
   and no fifth `tenant_creation_*` table. Zero migration diff:
   unprovable, see caveat.
8. **Honest limits** — stated, not claimed fixed: real-PostgreSQL
   application still unproven (recording fake pool + in-memory
   semantics only); options-endpoint route rate-limiting remains
   coordinator wiring. QA's runs do not change either limit.

## Failures

None. No failing, skipped, cancelled or todo tests in any run.

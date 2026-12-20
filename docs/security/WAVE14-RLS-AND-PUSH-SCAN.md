# Wave 14 — RLS expansion (SEC-13) + auto_push secret scan (SEC-14)

- **Scope:** `apps/api/src/modules/*/migrations/0002_rls_tenant_isolation.sql`
  (0003 in rbac/tenant, where a concurrent PG-adapter migration took 0002),
  `packages/db/tests/rls-coverage.test.js`, `tools/auto_push.py`,
  `tools/test_auto_push.py`, one NUL-byte fix in miniapps installs.js.
- **Method:** counted inventory of every migration table, then a new
  migration per tenant module. **0001 files are not edited** — changing
  an applied migration's checksum blocks every database that ran it
  (drift), so RLS expansion is additive 0002/0003 with exact downs.

## RLS: counted before / after

Wave 13 counted 271 tables, 71 ENABLE statements, 17 FORCE statements
(loops in institution/learning made the true table counts 89 enabled /
24 forced). At this snapshot the repo has **274 tables** (concurrent
work added tenant_invites + billing/wallet idempotency keys).

**Tenant modules (22):** admission, analytics, attendance, audit,
automation, billing, books, chat, domains, exam, fees, files,
institution, language, learning, miniapps, notifications, rbac, search,
support, tenant, wallet — **141 tables**.

After this wave, in those modules:

| State | Tables |
|---|---|
| ENABLE + FORCE + policy | 132 |
| ENABLE + FORCE, deliberately no policy (deny-all) | 5 |
| No tenant RLS, named exemption | 4 |
| **Total** | **141** |

- Deny-all (app role gets nothing; service role only):
  `analytics/audit/exam/support_kill_switch_history`,
  `billing_webhook_events` (gateway-scoped dedupe, no tenant).
- Exempt, user-scoped not tenant tables: `book_entitlements`,
  `book_progress`, `book_bookmarks`, `book_library_saves`. They need a
  future `app.account_id` policy, which does not exist yet; a tenant
  policy on them would break public-book reading for non-members.
- Fees needed no new migration (already ENABLE+FORCE+policy on all 5).
- Every table carrying `tenant_id` / `institution_id` / `scope_id` /
  `author_tenant_id` now has a policy. Child rows without a tenant
  column inherit through their parent (admission via cycle, attendance
  slots/records via routine/session, rbac permissions via role, book
  chapters / search postings via book/document).
- Audit logs that had no tenant column (admission, attendance,
  automation, miniapps) gain `tenant_id` + index in 0002; NULL means
  platform event, invisible to the app role. Adapter contract: audit
  inserts inside a tenant transaction must set it.
- Kill-switch *current-state* tables and reserved names are read-only
  for the app role (SELECT policy, no write policy), so a tenant-context
  connection can check state but cannot flip platform switches or
  un-kill itself (books/search settings likewise).
- Where read is broader than write (open admission cycles, approved
  automation templates, public books/search docs, system RBAC roles),
  policies are split per command. The old automation template policy
  was all-command `USING (approved OR author) WITH CHECK (author)`,
  which let another tenant UPDATE an approved template and reassign it
  to itself; the replacement closes that row-stealing hole.
- Learning's 0001 policy had no WITH CHECK and cast the setting
  straight to uuid (unset/non-uuid setting raised instead of matching
  no rows). Replaced with NULLIF + uuid-shape guard + explicit check.
  Miniapps policies gained explicit WITH CHECK. Unset `app.tenant_id`
  now matches no tenant row anywhere.

Platform/user-scoped modules (identity, ai, community, earning,
developer, ads, booking, courses, creator, freelance, jobs, payments,
portfolio, reputation, shop, site-builder, sso) still have no tenant
RLS — they have no `tenant_id` in the domain, by their own 0001 design.
That is a classification, not an oversight; the coverage test pins the
tenant-module list so a new module/table must be classified consciously.

## Role contract (required for this to mean anything)

RLS only binds if the database roles exist. They do not yet — this wave
ships the policies, not the roles:

1. **App role:** non-owner, no BYPASSRLS, sets `app.tenant_id` per
   transaction (`packages/db` `withTenant`). FORCE binds even the table
   owner, so connecting as owner no longer silently bypasses.
2. **Service role:** BYPASSRLS, used only for named pre-context/platform
   flows: tenant create/slug/host resolution/list-my-tenants/membership
   proof, domain host resolution + slug availability, platform RBAC
   permission checks + platform assignments/audit, billing webhook
   dedupe, kill-switch writes + history, public catalogue/indexing
   writes (books/search/miniapps), private/shared search documents,
   cross-tenant money sweeps. Each migration header names its flows.
3. **Migration role:** owner; runs migrations, serves no traffic.

Until those roles and GRANTs exist, do not claim tenant isolation is
proven in production. Grants are not in these migrations (role names
are deployment facts); a follow-up must create roles + least-privilege
grants and prove cross-tenant denial on a real PostgreSQL
(`docs/db/migration-apply-proof-plan.md`). No real PostgreSQL exists in
this workspace, so nothing here was applied to a live server: proof is
the static coverage gate + the fake-pool loader applying every module
migration set scoped, rerunning clean, and rolling back.

Known remaining inconsistency: `tenant_id` is `text` in most modules
but `uuid` in books/search/learning. Policies handle both (uuid-shape
guard), but unifying the type is a separate data migration.

## auto_push secret scan (SEC-14)

Before: 6 content patterns, name hints that missed `secrets.ts`, no
symlink check, scan-then-push by path with no recheck.

Now (`tools/auto_push.py`, tests in `tools/test_auto_push.py`):

- **28 known-format patterns** with labels: private keys, GitHub/GitLab,
  AWS, GCP (API key, OAuth secret, service-account JSON), Slack,
  Discord, Telegram, Stripe, Square, Shopify, SendGrid, Mailgun,
  Twilio, npm, PyPI, DigitalOcean, Linear, Notion, Supabase, age, Vault,
  AI API keys, JWT, Bearer, Basic auth. Skip reasons name the label,
  never the value.
- **Credential URLs** (`postgres://user:pass@real-host/...`,
  `https://user:pass@...`) with example/localhost hosts exempt.
- **Generic assignment backstop:** `api_key = "..."`, `API_KEY=...`,
  `"client_secret": "..."` with a long, mixed-class, non-placeholder
  value. Test fixtures (`correct-horse-9`, `test-signing-secret-...`,
  `postgres://user:s3cret@db.example.com`) deliberately pass; a scanner
  that flags the repo's own fixtures gets bypassed. Full-repo scan at
  this snapshot: **0 secret findings**; only skips are the >450 KB
  master plan (and, before its fix, the NUL-byte file below).
- **Filename gate:** `.env*`, key material suffixes, `id_rsa` etc.,
  credentials/secrets names including code files (`secrets.js`).
  Reviewed exception by exact path: `identity/secrets.ts` (hashing
  code, no values). `.env.example`, `*.pub` pass the name gate and are
  still content-scanned.
- **Symlinks never followed** (any path component), absolute/`..`/`.git`/
  state-file paths refused, non-regular files refused — `--only` can no
  longer smuggle a file from outside the repo.
- **TOCTOU recheck:** each chunk is re-read and re-hashed immediately
  before pushing; a file changed after the scan refuses the chunk.
  Commit messages are scanned too.
- **Binary:** NUL byte = binary skip. This caught a real defect:
  `miniapps/installs.js` contained literal NUL bytes as a key separator
  (git treated it as binary); now written as the `\u0000` escape,
  miniapps tests 26/26.
- Already-pushed files are rescanned every run, so a pattern added
  today still surfaces a secret pushed yesterday.
- Performance: literal-trigger window search keeps a full-repo scan at
  ~7 s (naive full-file regex over ~27 MB took >60 s).

Honest limits: this is a push-time net, not a guarantee. A secret in a
format/assignment shape not covered, split across lines, or encoded
(base64 of a key with no header) can still pass; short/dictionary
passwords in generic assignments deliberately do not trip it. Server-side
secret scanning on the GitHub repo remains the backstop.

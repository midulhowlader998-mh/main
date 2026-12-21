# File verification (steps 86–90, ফাইল যাচাই)

Decides whether an uploaded file is really its declared type, carries
harmful/active content, and may be released or must stay blocked. Content
quality/truth is out of scope (owning module's job).

**Fail-closed, no fake clean scan.** Built-in inspection (`inspect.js`:
real signature, structure/trailing-data, active-content markers, ZIP
central-directory guards incl. macro/dangerous/nested/encrypted/bomb,
EICAR test signature) can only block or defer. `cleared` requires the
injected scanner port to return a named, host-verified (`signatureVerified`)
verdict bound to the exact scanned sha256. No scanner, scanner
error/timeout, unverified or hash-mismatched verdict ⇒ `unavailable`
(blocked, retryable with backoff; manual revalidate with cooldown/cap) —
never silently cleared. Infected/type-mismatch/active-content are
terminal for that content hash: revalidation of the same bytes is
refused (no verdict laundering); changed bytes void any old clearance
and start fresh. `assertUsable` is the gate every download/preview/link
path must call, re-checked at serve time against the current hash.

User views carry status + reason category + bn/en message only — no
storage key, scanner detail, or threat name. Cross-tenant/private
non-owner lookups are indistinguishable from missing. `routes.js` is a
pure handler (actor from session, never body); `screen.js` is the
bn/en badge model (চলছে/ছাড়া/আটকানো + honest unknown).

Honest limits: in-memory reference store (bytes retained only while
queued/unavailable); the real AV scanner + its callback verification,
object storage, and shared wiring/OpenAPI/PROGRESS are Coordinator/host
work — not claimed live here. Migration
`migrations/0001_file_verification.sql` mirrors the honesty rules in SQL
(cleared ⇒ scanner + scanned hash = content hash) with tenant RLS; not
run against live PostgreSQL.

Run: `node --test tests/verification.test.js`

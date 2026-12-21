# Reserved names (steps 46-50)

One joint validation service for the three name entry points —
subdomain, user handle, institution display name — so a name refused
at one gate cannot enter through another. Before this layer there
were three divergent lists (domains 212 names, tenant slug 36,
identity handle 36): `wallet`, `smtp`, `ns1`, `admin123`,
`officialbd` and `adimn` each passed at least one gate.

Run: `node --test apps/api/src/modules/tenant/reserved-names/*.test.ts`
(21 tests). Design: `docs/architecture/steps-0046-0050-reserved-names-design.md`.

## Rules

- **Catalog** (`catalog.ts`): 260 built-in names in 7 categories
  (systemPanels 61, infrastructure 50, authSecurity 43, money 19,
  authority 55, roles 7, systemPaths 25), versioned in code. The
  database stores only ops-added dynamic names — no seeded copy.
- **Matching** (`check.ts`): reserved check runs on the folded form
  before the shape check (NFKC, homoglyph, leet, `rn`→`m`, `vv`→`w`,
  separators removed), so `0ps`, fullwidth/Cyrillic/zero-width
  spellings report `reserved`, not merely `invalid`. Exact,
  confusable, Damerau ≤1 lookalike (transposition included),
  critical separator tokens (`official-school`, `support_team`),
  embedded critical (`admin123`, `officialbd`, `myadmin`), infra
  patterns (`ns1`), all-numeric, punycode. Real words stay allowed:
  `badminton`, `supportive`, `administration`, `student-school`.
- **Contexts**: subdomain 3–40 `[a-z0-9-]`; handle 3–30
  `[a-z][a-z0-9_]`; institution display name 1–120 (Bangla/unicode
  valid) refused only for authority impersonation (`Official
  Support`, `অফিসিয়াল সাপোর্ট`, brand tokens) — `Main Street
  School` and `সবুজ বিদ্যালয়` are allowed.
- **Fail-closed**: catalog integrity (≥200 names + sentinels) is
  checked at construction; on failure every verdict is
  `unavailable` and `assertAllowed` throws 503. An empty list never
  releases all names.
- **Dynamic list**: ops add/remove with actor + reason, category,
  optional context scope, audit records, version counter. Adding
  reports existing-name conflicts across all three contexts via the
  injected `listExistingNames` port (or honestly `not_checked`);
  existing names are never silently revoked. Built-in names cannot
  be removed.
- **Public check**: per-actor rate limit; the reply never contains
  the matched word or category, so ops-added brand-protection
  targets are not leaked. Messages are Bangla + English, same meaning.

## Honest limits / coordinator wiring (not done by this topic)

This topic is disjoint: no shared wiring, OpenAPI or PROGRESS was
touched. Until the coordinator wires it, the old private lists in
`tenant/slug.ts`, `identity/validation.ts`, `domains/reserved.js`
(and smaller sets in learning/developer/miniapps/site-builder/
portfolio/creator) still guard their own gates. Wiring list is in
the design doc. PostgreSQL store is verified over a recording fake
pool only; no live database was exercised. The rate limit is
per-instance in memory; host IP/account limits belong in wiring.
Residual accepted risk: separator-less embedding with an unknown
prefix (`schooladmin`) passes; `school-admin` is refused.

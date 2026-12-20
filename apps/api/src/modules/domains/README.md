# Domains module (subdomains + custom domains)

Platform subdomains (tenant slugs), reserved names, tenant custom domains
with DNS TXT verification, honest SSL state, takeover/reuse-ban protection
and a kill-switch. Plain JS ESM, no dependencies, in-memory reference store.

Run: `node --test tests/*.test.js`

## Slugs (platform subdomains)

- One rule everywhere: **3–40 chars, lowercase letters/digits/single
  hyphens**, never starting/ending with a hyphen, no consecutive hyphens.
  Input is trimmed/lowercased; anything else (spaces, underscores, dots,
  unicode) is rejected, never silently rewritten.
- **Reserved names (212 built in, ops can add more):** system panels
  (`student`, `teacher`, `ops`, `developer`, `wallet`, …), infrastructure
  (`www`, `smtp`, `cdn`, …), auth/security (`login`, `admin`, `password`,
  …), money (`billing`, `checkout`, …) and authority/brand impersonation
  (`official`, `gov`, `main`, …). Checks cover exact matches, confusable
  folds (`adm1n`, `0fficial`, `rnain`), one-edit lookalikes (`admln`,
  `students`), reserved hyphen tokens (`official-school`, `school-admin`),
  infra patterns (`ns1`, `mail3`), all-numeric and punycode labels.
  Adding a reserved name reports existing active conflicts for ops review;
  it never silently revokes a tenant.
- One active slug per tenant; `renameSlug` validates the new name before
  releasing the old. `checkSlug` reports
  `available | yours | taken | reserved | reuse_banned | invalid` without
  leaking who owns a taken name. `suggestSlugs` only returns names that
  are actually available.
- **Reuse ban / takeover protection:** a released slug is tombstoned for
  **365 days** — a different tenant cannot claim it, and resolution answers
  `gone` (never a redirect to a new owner). The original tenant may reclaim
  inside the ban (continuity). Ops `banSlug` is permanent; even lifting a
  ban restarts the reuse ban.

## Custom domains — honest pending, end to end

`addCustomDomain` returns a TXT record to publish
(`_main-verify.<domain>` → `main-verify=<token>`, shown once; only the
SHA-256 hash is stored, token valid 7 days, reissue invalidates the old).

- Status stays **`pending_dns`** until `verifyCustomDomain` gets the exact
  token back from the injected `dnsResolver` (node `resolveTxt` shape,
  chunked records supported). Outcomes are recorded honestly:
  `txt_matched`, `txt_not_found`, `txt_mismatch`, `dns_lookup_failed`,
  `token_expired`, and — with **no resolver configured** —
  `dns_resolver_not_configured`. Nothing is ever marked verified on trust,
  on a timer, or because a button was clicked.
- A pending claim by one tenant blocks others (`DOMAIN_TAKEN`, no owner
  leak) but frees itself when the verification window closes, so nobody
  can squat a domain forever without proving control.
- Re-checking a verified domain whose TXT record has disappeared drops it
  to **`verification_lost`** and stops it being servable (dangling-domain
  takeover defence). A transient resolver failure never degrades a
  verified domain. Verify attempts are cooldown-limited (30s default).
- Removing a **verified** domain tombstones it for **30 days** against
  other tenants; a never-verified domain frees immediately.

## SSL — honest state

`not_started` → (after DNS verification) `pending` → `active` **only** when
the injected `sslProvider` returns an active certificate with a future
expiry and an issuer; a provider claiming `active` without those is
`failed/invalid_provider_response`, provider errors stay
`pending/ssl_provider_error`, and with **no provider configured** the state
is `pending/ssl_provider_not_configured` forever. Expired certificates
become `expired` and stop being servable. The migration enforces the same
rule with a CHECK constraint.

Verified + SSL-active is still **not servable** until routing (CNAME/A
pointing at the platform) is confirmed with recorded evidence via
`markRoutingConfirmed`. `resolveHost` returns the exact blocking reason
(`pending_dns`, `ssl_pending`, `routing_not_confirmed`, `ssl_expired`, …)
and only exposes the tenant id for a fully servable custom domain.

## Host resolution

`resolveHost(host)` → `platform_root | system | tenant | custom_domain |
gone | not_found | invalid_host | disabled`. Only an exact active slug or a
fully verified/SSL-active/routing-confirmed custom domain is servable.
Nested/malformed labels under the root, userinfo tricks and unknown hosts
never receive tenant data (host-header/cache-poisoning defence).

## Kill-switch

Flags: `module`, `slugClaim`, `customDomain`, `dnsVerification`,
`sslProvisioning`, `resolution`. Disabling requires actor + reason and is
audit-logged. Reads, `releaseSlug` and `removeCustomDomain` are **never**
gated — turning the module off must not trap a tenant on a name/domain —
while resolution honestly reports `disabled` and serves nothing.

## Honest limits

Storage is an in-memory reference implementation; `migrations/` contains
the matching PostgreSQL schema (up/down, same statuses/checks, reserved
names seeded from `reserved.js`) but it has not been applied to a live
database here. The parent app must wire HTTP routes, authentication and
ops roles (`tenantId`/`actorId`/`by` are inputs, not proof of identity), a
real DNS resolver, a real ACME/SSL provider, routing observation, wildcard
TLS/DNS for platform subdomains, and periodic re-verification scheduling.
Nothing here claims a live domain, a real certificate, or working routing
until those providers are wired and proven.

## PostgreSQL adapter (Wave 16)

`postgres-store.js` exports `PostgresDomainsStore` over the `packages/db` adapter port,
persisting slug tombstones, custom domains (TXT token hash only), dynamic reserved names, audit and current kill-switch flags (history is not stored in the existing schema). `hydrate()` loads a snapshot at boot into the existing
synchronous service; the write methods persist each record in the exact
shapes the service produces. Honest scope: this is the durable layer
beside the in-memory service, not yet a drop-in database-backed service —
wiring every mutation through to these writes (and the service/BYPASSRLS
connection for hydrate) is host/coordinator work. Tests
(`tests/postgres-store.test.js`) run the real `packages/db` adapter over a
recording fake pool; no live PostgreSQL has been exercised.

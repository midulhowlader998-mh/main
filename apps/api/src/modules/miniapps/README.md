# Mini-apps module (mini-app platform core)

Real, dependency-free logic for third-party mini-apps inside the platform:

- **Manifest validation** (`manifest.js`) — slug (reserved names blocked),
  semver version, public-https `entryUrl` (no http, localhost, private-IP
  literals, or embedded credentials), category, permission scopes.
  Sensitive scopes (`user.email.read`, `payments.request`, …) require a
  privacy policy URL. Manifest fields asking for filesystem/network/secrets
  are rejected, not ignored.
- **Registry + review states** (`registry.js`) — version lifecycle
  `draft → submitted → in_review → approved → published`, with `rejected`
  (reason required, resubmittable) and `yanked` (rolls current version back).
  Versions are immutable and must strictly increase; no self-review; scope
  expansion over the published version is flagged on the review record.
  Every transition lands in an append-only audit log.
- **Install / uninstall** (`installs.js`) — per user `(tenant, user)` and
  per tenant (admin-installed, covers that tenant's users; tenants are
  isolated). Install pins version + exact granted scopes and records
  consent; optional scopes only when explicitly named. Upgrading to a
  version that adds required scopes needs fresh consent, otherwise the
  install stays pinned. Uninstall is a state (consent history kept), not a
  delete; reinstall reuses the record.
- **Permission scopes** — a fixed scope catalogue with sensitivity flags.
  There is deliberately no scope for filesystem, raw network, environment,
  or secrets: those capabilities do not exist in the sandbox.
- **Sandbox policy** (`sandbox.js`) — CSP (`default-src 'none'`,
  `connect-src 'none'`: no direct network, host bridge only), iframe
  sandbox `allow-scripts` only (opaque origin, no top navigation/popups/
  downloads), Permissions-Policy denying camera/mic/geolocation/payment,
  and a bridge-method gate: `fs.*`/`net.*`/`secrets.*` methods do not
  exist, so no grant can enable them. Plus timeout + window quota helpers.
- **Kill-switch** — per app and platform-wide, actor + reason required;
  blocks install, launch, publishing, and store listing until revived.
  `canLaunch` returns every blocking reason; `launch` throws rather than
  faking a start.

Honest limits: storage is an in-memory reference implementation (swap Maps
for the tables in `migrations/0001_miniapps.sql`, keeping the same
transitions). The sandbox here is policy + bridge gating, not process/OS
isolation — the parent app must render each mini-app in a cross-origin
sandboxed iframe (or WebView equivalent) applying exactly this policy, wire
HTTP routes/auth, and do DNS-rebinding checks on entry hosts at deploy time.
Nothing here claims a live mini-app store.

Run: `node --test tests/*.test.js`

## PostgreSQL adapter (Wave 16)

`postgres-store.js` exports `PostgresMiniAppsStore` over the `packages/db` adapter port,
persisting apps/versions (conditional review/publish/yank), installs + consent history (tenant-scoped), audit and the platform kill switch; `publishedHistory` is reconstructed from audit entries. `hydrate()` loads a snapshot at boot into the existing
synchronous service; the write methods persist each record in the exact
shapes the service produces. Honest scope: this is the durable layer
beside the in-memory service, not yet a drop-in database-backed service —
wiring every mutation through to these writes (and the service/BYPASSRLS
connection for hydrate) is host/coordinator work. Tests
(`tests/postgres-store.test.js`) run the real `packages/db` adapter over a
recording fake pool; no live PostgreSQL has been exercised.

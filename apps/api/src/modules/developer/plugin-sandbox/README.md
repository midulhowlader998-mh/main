# Plugin sandbox (steps 556–560)

Disjoint submodule under `developer/`; the existing developer module
(including its `sandbox.js` capability gate and `kill-switch.js`) is
read-only and untouched. This submodule is the reviewed, owner-granted
plugin lifecycle on top of that boundary.

- **Declarative only, honestly restricted.** Developers submit a
  manifest (slug, semver, declared capabilities, hooks bound to
  host-registered handler names). Code fields are rejected; there is
  no arbitrary server code, no direct database access, no raw external
  calls, no filesystem/process/env surface. Never-granted capabilities
  (`db.*`, `network.*`, `fs.*`, `process.*`, `secrets.read`,
  `payment.*`, `tenant.cross`, …) are rejected by name; unknown
  capabilities cannot be declared either.
- **Capability grants.** Reviewer approval is required before any site
  can enable a plugin (developer cannot self-review). The site owner
  grants a subset of the reviewed declaration; ungranted capabilities
  are absent from the invocation context, not merely denied. Revocation
  bites on the next invocation. A new version expanding capabilities
  needs fresh review and fresh owner grants.
- **Resource limits.** Payload/output byte caps, run budget, per-
  installation invocation quota, concurrency cap, KV key/value caps.
  An unbound handler fails honestly (`HANDLER_UNBOUND`), never fake
  success. Repeated failures open the circuit and auto-disable the
  installation; the main site is unaffected.
- **Kill switches** at module, plugin and installation level; disabling
  always works even when new writes/invocations are stopped.
- **Tenant isolation.** Installations and KV are tenant-scoped;
  cross-tenant access answers `NOT_FOUND`.
- Routes are a factory, not wired into the shared server; the
  coordinator mounts them. Migration is not applied to any live
  database. Customers 0, revenue 0, pilot 0.

Run own tests: `node --test tests/*.test.js`

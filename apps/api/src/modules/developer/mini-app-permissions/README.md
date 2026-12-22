# Mini-app permissions (steps 606–610)

Disjoint submodule under `developer/`; neighbouring developer modules
are read-only and untouched. This is the consent boundary between a
mini-app and the user who installed it.

- **Declared capabilities with risk tiers.** Developers declare each
  capability with a plain-language purpose; read and write are separate
  capabilities. High-risk grants need extra confirmation
  (`confirmHighRisk`). Grants may carry a call limit (`maxCalls`);
  reaching it expires the grant honestly (`GRANT_EXPIRED`).
- **Never-list, rejected by name.** `db.*`, `network.*`, `fs.*`,
  `secrets.*`, `process.*`, `env.*`, direct payment
  (`payment.charge`/`refund`/`direct` — `payment.request` only asks the
  host to seek user confirmation), cross-tenant (`tenant.*`), child
  data (`child.*`, `children.*`, `minor.*`), `admin.*`, wildcards and
  unknown capabilities cannot be declared or granted.
- **Owner grants a subset only.** Install defaults to zero grants;
  ungranted capabilities are absent from the call context, not merely
  denied. Revocation bites on the next call, and host use inside a
  running call re-checks the grant. Every grant and revoke is written
  to the consent ledger; denials are audited.
- **Version expansion forces re-review + re-grant.** After approval of
  an expanding version, installations sit in `needs_reconsent` with
  calls blocked (`RECONSENT_REQUIRED`) until the owner re-consents.
- **KV namespace isolation.** `storage.kv` is per installation; another
  installation or tenant cannot read its keys.
- **Honest handler port.** Calls run only through host-registered
  handler names; unbound fails `HANDLER_UNBOUND`, never fake success.
  Granted-but-host-unbound capabilities are absent from the context.
- **Kill switches.** Module writes off blocks declare/review/install/
  consent/call; revoking and disabling always work.
- Routes are a factory, not wired into the shared server; the
  coordinator mounts them. Migration is not applied to any live
  database. Customers 0, revenue 0, pilot 0.

Run own tests: `node --test tests/*.test.js`

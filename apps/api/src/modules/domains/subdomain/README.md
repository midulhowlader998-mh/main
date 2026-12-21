# Subdomain layer (steps 41-45)

Authorized platform-subdomain claim/rename/release, availability,
settings-screen contract and host-to-tenant resolution, on top of the
existing `domains` slug truth. Design:
`docs/architecture/steps-0041-0045-subdomain-design.md`.

Run: `node --test tests/*.test.js` (from this directory)

## Wiring (Coordinator-owned, not done here)

```js
import { SubdomainService, MemorySubdomainStore, createReservedChecker,
  subdomainRoutes } from "./subdomain/index.js";

const service = new SubdomainService({
  store: new MemorySubdomainStore(domainsService.store), // shared truth
  authorize: async ({ actorAccountId, tenantId, action }) => /* RBAC */,
  reservedChecker: createReservedChecker(
    () => [...domainsService.store.dynamicReserved.keys()]),
  killSwitch: domainsService.killSwitch,
  rootDomain: env.TENANT_ROOT_DOMAIN ?? null,
  systemPanels: ["student", "teacher", "ops", "developer", /* exact only */],
  trustForwardedHost: false, // true only behind a trusted proxy
  wildcardDnsProven: false, // true only after real DNS+TLS proof
});
```

Mount `subdomainRoutes(service)` **instead of** the old
`DomainsService` slug handlers on the same paths. Per request, resolve
the host with `service.resolveRequestHost({host, forwardedHost},
{sessionTenantId})`, apply its `cacheControl`/`vary` headers, and fail
closed on `TENANT_HOST_MISMATCH`. Session cookies stay host-only
(`__Host-`, no Domain).

For PostgreSQL use `PostgresSubdomainStore` (migrations 0001+0002+0003)
on the service-role connection; authorization still happens in this
layer first.

## Honest limits

- No live domain/wildcard DNS/TLS is proven here: `dnsState` stays
  `wildcard_dns_unproven` (or `root_domain_not_configured`) and
  `servableViaDns` stays false until ops proves DNS and flips config.
- Reserved-name rules belong to steps 46-50; this layer only depends
  on the `reservedChecker` interface and fails closed without it.
- Memory store guarantees are single-process; PostgreSQL is the
  multi-instance path. Rename cap counting is per-process serialized
  plus store count; across instances it is best-effort, while the
  mutation budget (advisory-lock reservation) is hard.
- Custom domains, ops bans and the reserved list itself stay in the
  parent `domains` module, sharing the same slug records.

# Escrow-status submodule (steps 441-445)

Standalone beside the freelance core — imports nothing from existing
modules, touches no shared files, not yet wired into the server (the
coordinator mounts `createEscrowStatusRoutes`).

Run: `node --test tests/*.test.js`

- **Money truth is the provider port only.** Unbound or malformed
  provider = `providerStatus: "not_connected"`, escrow state
  `not_connected`, held 0; fund/release/refund fail with
  `PROVIDER_NOT_CONNECTED`. Nothing ever reads held or released without
  a provider confirmation of the exact amount, currency, tenant,
  contract and milestone, with a provider reference.
- **Contract truth is the contract port.** Parties, milestones, fee and
  release terms are snapshotted immutably at creation; clients cannot
  submit states, provider references, fee terms, parties or totals. A
  hold merely claimed by the contract is verified through
  `provider.getStatus` before any milestone reads held, and funding a
  claimed hold again is refused.
- **Flow:** create from an accepted contract → buyer funds each
  milestone through the provider → freelancer delivers → buyer approves
  and releases (full or partial), or the contract's own auto-release
  condition is met → refund before delivery by the buyer, after delivery
  only with freelancer consent or a dispute decision. Dispute freezes
  release and refund; operations propose a split with evidence and a
  second, distinct operations approver executes it leg by leg through
  the provider. Milestone split changes need both parties and stop once
  money is held.
- **Ledger:** every provider-confirmed transition writes balanced
  lines in the same step. Escrow money sits in `escrow_liability`,
  never platform revenue; only the explicit fee line reaches
  `platform_fee_revenue`. Buyer-paid fee is held separately and returns
  in proportion to refunds.
- **Unknown outcomes stay unknown.** A provider throw leaves
  `funding_unknown` / `reconciliation_required`; sync reconciles from
  provider status, including funding reversal. Amount or currency
  mismatch records no ledger line and claims no money state.
- **Tenant isolation:** every record and lookup is tenant-bound;
  cross-tenant and outsider access is `NOT_FOUND`, ops totals count
  provider-confirmed held money only. Audit is append-only with bn/en
  messages and no evidence text; notifications are outbox rows
  `pending_host_delivery`, never claimed sent.

Honest limits: in-memory reference store; `migrations/` mirrors it in
PostgreSQL (prefixed `freelance_escrow_status_*`, FORCE RLS,
held-needs-provider-ref and milestone-sum checks, append-only ledger)
but has not been applied to a live database. Route factory is not wired
into shared routing. Contract and escrow-provider ports are host work;
without them the flow is honestly blocked. Customers 0, revenue 0,
pilot 0 — tests use fixtures, no real money movement is claimed.

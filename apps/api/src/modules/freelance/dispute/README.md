# Dispute submodule (steps 446-450)

Standalone beside the freelance core — imports nothing from existing
modules, touches no shared files, not yet wired into the server (the
coordinator mounts `createDisputeRoutes`).

Run: `node --test tests/*.test.js`

- **Flow:** open against a real contract (host `contractPort`) → escrow
  freeze confirmed through the provider port → respondent replies → both
  parties submit evidence → neutral decider (never a party, conflict
  declaration required) reviews → decision with bn/en rationale citing
  evidence, refund + release + fee exactly equal to the frozen escrow →
  money moves only via `escrowPort.settleDispute` after both parties
  acknowledge, the host closes the appeal window, or an appeal is decided.
  Mutual settlement follows the same decided → executed path.
- **Money honesty:** no contract, no dispute; unconfirmed freeze, no
  dispute. With the provider port unbound a decision stays
  `decided_pending_execution` / `blocked_no_provider` — never "paid".
  Provider failure or a mismatched confirmation leaves execution pending
  for retry/reconciliation; double execution never calls the provider
  twice. Withdrawal likewise stays `withdrawal_pending_unfreeze` until
  the provider confirms the unfreeze.
- **Evidence privacy:** only the two parties and the assigned decider(s)
  can see a dispute at all; everyone else (including unassigned
  mediators and other tenants) gets `NOT_FOUND`. `decider_only` evidence
  shows the other party metadata only. File evidence is an opaque host
  reference with a mime allowlist, size cap and sha256; without a host
  scan port it stays `quarantined_unscanned`, infected files are rejected.
- **Appeal:** before execution only, one appeal per decision, heard by a
  different neutral decider; execution is suspended while appealed.
  Uphold makes the original decision final; overturn records a new final
  decision superseding the old one.
- **Abuse limits:** one active dispute per contract, a per-contract
  dispute cap, opening/evidence rate limits, evidence caps, tenant+actor
  idempotency, optimistic version checks, forbidden-field rejection.
- **Audit:** append-only bn/en events for every action including decider
  actions and failed freezes/executions; never carries statement or
  evidence text. Notifications and the reputation outcome event are
  outbox rows `pending_host_delivery`, never claimed sent/applied.
- **Honest limits:** in-memory reference store; `migrations/` holds the
  matching PostgreSQL schema (prefixed `freelance_dispute*`, FORCE RLS,
  split-sum and neutral-decider checks, one-active/one-live-decision
  partial unique indexes) but it has not been applied to a live database.
  Contract, escrow and scan truth comes from host ports; real money
  movement is blocked until a provider port is bound. Customers 0,
  revenue 0, pilot 0: tests use fixtures, no real settlement is claimed.

# Payout module (`payments/payouts`, steps 126–130)

Creator/seller earnings payout: request → ledger-derived balance
check + reservation (hold) → admin approval (second, different admin
when the recipient changed) → dispatch by a different admin through
a host-registered licensed provider → paid only on exact provider
echo + ledger settlement entry. TypeScript ESM, no dependencies,
in-memory reference store; `migrations/0001` holds the matching
PostgreSQL schema (not applied to a live database here).

## Honest by construction — no licensed provider, no fake paid

**No provider is connected and none is invented.** Without a
host-registered adapter, dispatch fails `PROVIDER_NOT_CONFIGURED`
(503), the request stays `approved` with
`blockedReason: "no_licensed_provider"`, the reservation stays held,
and nothing is marked paid. The host registers a real licensed
adapter (host-only, never routed; secret-shaped fields refused,
secrets never stored/echoed):

```ts
import { PayoutService } from "./index.ts";
const svc = new PayoutService({ ledger, destinations, onAudit });
svc.registerProvider({ id: "my-licensed-provider", currencies: ["BDT"], adapter });
// adapter.sendPayout({ payoutRequestId, amountMinor, currency,
//   destinationRef, idempotencyKey })
//   -> { providerPayoutId, status, amountMinor, currency, destinationRef }
// adapter.fetchPayoutStatus(...) optional, for reconcile
```

## Rules implemented

- **Ledger is the truth.** Balance is recomputed from earnings
  entries (credit − debit, BigInt) on every read/decision; a stored
  number is never trusted. Malformed/duplicate/currency-mismatched
  entries or a negative sum = `LEDGER_MISMATCH`, nothing proceeds.
  Currency comes from the ledger account; a client claim must match.
- **Hold prevents double-spend.** Balance check and reservation share
  one lock, so the same balance cannot fund two requests (concurrent
  requests included). Available = ledger sum − active reservations.
  Cancel/reject/definitive provider failure releases the hold;
  unknown outcomes (`provider_error`, pending, quarantined,
  settlement-pending) keep it.
- **Recipient safety.** Only ops-verified destinations (port),
  snapshot = id + version + masked ref/last4; raw bank/card/secret
  fields in a body are refused. A recipient change after the request
  forces re-verification plus a second approval from a different
  admin; a change detected at dispatch sends the request back to
  approval with approvals cleared.
- **Separation of duties.** The creator can never approve/reject/
  dispatch their own payout; one admin cannot approve twice; the
  approver cannot dispatch. Sensitive actions need fresh host-bound
  step-up (`stepUpVerifiedAt`), never a client-sent flag.
- **Refund shortfall blocks honestly.** Approval/dispatch re-check
  FIFO coverage; earnings reversed by a refund yield
  `INSUFFICIENT_AFTER_REFUND` with `blockedReason` recorded — money
  is never invented to cover a payout.
- **Paid is proof.** Provider `succeeded` settles only with exact
  amount+currency+destination echo and a posted ledger settlement
  entry (`payout:{id}:settlement`, idempotent). Missing echo →
  `pending_verification`; wrong echo → `quarantined` (human review,
  no in-module release); settlement failure → `settlement_pending`,
  completed via reconcile. Provider throw → `provider_error`;
  blind re-send is refused (`RECONCILE_REQUIRED`).
- **Idempotency** is scoped tenant+creator+operation; replay returns
  the same request, a different payload conflicts. The provider
  receives a hashed dispatch key. Request creation is rate-limited;
  kill-switch (`enabled: false`) fails everything with 503.
- **Batches** group approved requests (one tenant, one currency, one
  batch per request, ≤100); the total is server-computed and batch
  dispatch reports per-item outcomes — partial is reported partial,
  no-provider is `blocked_no_provider`.
- **No oracle.** Other-owner/other-tenant requests are one
  indistinguishable 404; errors carry no amounts or destination
  details; audit events carry no destination/secret material.

## Ports (coordinator wiring)

- `PayoutLedgerPort.readEarningsAccount(actor)` — tenant+owner
  enforced, `null` for missing/foreign. Admin approval/dispatch
  coverage reads call it with the creator's identity after this
  module's own separation-of-duties checks; the host implementation
  must support that call shape. `postSettlement` must be idempotent
  on its key (debit creator available / credit provider clearing).
- `PayoutDestinationPort.readDestination(actor, id)` — owner-or-
  admin-in-tenant enforced, `null` otherwise; only `verified` pays.
- **One hold path only:** this module's reservation OR wallet
  `requestPayout`'s hold — wiring both would double-hold funds.

## HTTP contract

`routes.ts` exports framework-agnostic definitions: spec paths
`POST /api/payouts/requests`, `GET /api/payouts/requests`,
`POST /api/admin/payouts/{id}/approve`, plus balance, get, cancel,
admin queue, reject, dispatch, reconcile and payout-batches.
Permissions `payout:request/read/approve/dispatch`; actor is
host-bound from the session, body/query identity is never read.
Responses carry bn/en status labels, exact formatted amounts and an
honest screen model (success only for `paid`). Errors:
`{ error: { code, message: {bn, en} }, requestId }`.

## Honest state

Not wired into the shared server, OpenAPI or PROGRESS (coordinator
work). The migration has not run against a live PostgreSQL; the
in-memory store is dev/test only, not production persistence. No
licensed provider, merchant account or real earnings exist today —
dispatch is blocked by design until the host connects one.
Customers 0, revenue 0, pilot 0.

## Tests

```bash
node --test "apps/api/src/modules/payments/payouts/tests/*.test.ts"
```

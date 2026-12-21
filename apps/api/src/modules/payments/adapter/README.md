# Payment adapter (steps 111–115)

One internal contract to a licensed payment provider: invoice-bound
checkout, server-side verification, attempt state, double-submit
prevention. Plain JS ESM, no dependencies, in-memory reference store;
`migrations/0001` holds the matching PostgreSQL schema (not applied to a
live database here).

## Honest by construction — no merchant, no fake success

Ships **no provider and invents no endpoint**. The host registers a real
merchant adapter (host-only, never routed); secrets stay in the adapter
closure / host secret store — secret-shaped registration fields are
refused and never stored or echoed.

```js
import { PaymentAdapterService } from "./index.js";
const svc = new PaymentAdapterService({ invoicePort, ledgerPort,
  returnUrlOrigins: ["https://app.example"] });
svc.registerProvider({ id: "my-gateway", currencies: ["BDT"], adapter });
// adapter.createCheckout({attemptId, invoiceId, amountMinor, currency,
//   returnUrl, idempotencyKey}) -> {providerSessionId, redirectUrl, status}
// adapter.fetchStatus({providerSessionId, attemptId}) ->
//   {providerSessionId, status, amountMinor, currency, reference}
```

- No/disabled provider → `PROVIDER_NOT_CONFIGURED`/`PROVIDER_DISABLED`
  (503), no attempt created. No `fetchStatus` → `pending_verification`.
- Amount/currency/payer are read server-side from the invoice via
  `invoicePort`; browser-sent amount/currency are ignored. Card fields
  are refused — payment happens on the provider's page.
- A provider `succeeded` claim is never paid until `verify` echoes
  amount + currency + invoice reference + session exactly; missing echo
  → `pending_verification`, wrong echo → `quarantined`, success after
  failure → quarantined contradiction (human review).
- Settlement is once-only: `ledgerPort.postDoubleEntry` (debit
  provider-clearing / credit invoice-receivable) + `invoicePort.markPaid`,
  both under `attempt:{id}:settlement`; either failing/missing →
  `settlement_pending`, never reported paid.
- Idempotency key (tenant+payer+key) is claimed before the provider call;
  replay returns the same attempt, different payload conflicts, and a
  blocking attempt prevents a second checkout for the same invoice.

## API (pure handler, Coordinator wires it)

`POST /api/payments/checkout`, `POST /api/payments/verify`,
`GET /api/payments/attempts/{id}` — actor from the host session, never
the body; errors carry code + bn/en messages + honest screen model
(success only for `verified_paid`).

## Honest limits

Reference store is in-memory; durable store, shared wiring, OpenAPI,
real merchant adapter + secrets, live PostgreSQL proof, and webhook
handling (steps 116–120) are Coordinator/host follow-ups. Nothing here
claims a live gateway, collected money, customers, or revenue.

# Refunds (steps 121–125)

Controlled partial/full refund of a paid digital service: request,
approval/rejection, provider refund, invoice + entitlement effect,
ledger reversal. Plain JS ESM, no dependencies, in-memory reference
store; `migrations/0001` holds the matching PostgreSQL schema (not
applied to a live database here).

## Honest by construction — no merchant, no fake refund

Ships **no provider and invents no endpoint**. The host registers a
real merchant adapter (host-only, never routed); secrets stay in the
adapter closure / host secret store — secret-shaped registration
fields are refused and never stored or echoed.

```js
import { RefundService } from "./index.js";
const svc = new RefundService({ invoicePort, ledgerPort, entitlementPort });
svc.registerProvider({ id: "my-gateway", currencies: ["BDT"], adapter });
// invoicePort.getPaidInvoice({tenantId, invoiceId}) ->
//   {id, tenantId, payerId, status:"paid", amountPaidMinor, currency,
//    providerId, providerSessionId}
// invoicePort.recordRefund({...}) / entitlementPort.applyRefundEffect({...})
// ledgerPort.postDoubleEntry({...})
// adapter.createRefund({refundId, invoiceId, providerSessionId,
//   amountMinor, currency, idempotencyKey}) -> {providerRefundId, status}
// adapter.fetchRefundStatus({providerRefundId, refundId}) ->
//   {providerRefundId, status, amountMinor, currency, reference}
```

- No/disabled provider → approved refund waits in
  `approved_awaiting_provider` (honest not-configured screen), never
  reported completed; re-calling approve retries dispatch only.
- Paid amount/currency/payer are read server-side from the invoice;
  the server sums counting refunds so the total can never exceed the
  paid amount. Unpaid/void invoices cannot be refunded. Card fields
  are refused — refunds go back through the provider.
- Self-approval is only a first approval: a second, different
  `platform_admin` must complete it.
- A provider `succeeded` claim is never completed until verification
  echoes amount + currency + invoice reference + provider refund id
  exactly; missing echo → `pending_verification`, wrong echo →
  `quarantined`, rejection after a success claim → contradiction
  quarantine. Webhook callers use `applyProviderEvent` only after the
  webhook topic verified the signature.
- Settlement is once-only: ledger reversal (debit invoice-receivable /
  credit provider-clearing) + `invoicePort.recordRefund` +
  `entitlementPort.applyRefundEffect`, all under
  `refund:{id}:settlement`; any failing/missing →
  `settlement_pending`, never reported completed.

## API (pure handler, Coordinator wires it)

`POST /api/billing/invoices/{id}/refunds`, `GET /api/billing/refunds`,
`POST /api/admin/refunds/{id}/approve`, plus the rejection companion
`POST /api/admin/refunds/{id}/reject` — actor from the host session,
never the body; errors carry code + bn/en messages + honest screen
model (success only for `completed`).

## Honest limits

Reference store is in-memory; durable store, shared wiring, OpenAPI,
real merchant adapter + secrets, live PostgreSQL proof, and webhook
signature verification (steps 116–120) are Coordinator/host
follow-ups. Nothing here claims a live gateway, returned money,
customers, or revenue.

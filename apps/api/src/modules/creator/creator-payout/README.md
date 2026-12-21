# Creator payout (steps 421–425)

Me-scoped creator payout: verified method, ledger-held request,
four-eyes approval and dispatch, licensed-provider settlement.
Plain JS ESM, no dependencies, in-memory reference store.
Run: `node --test tests/*.test.js`

```js
import { CreatorPayoutService } from "./index.js";
const svc = new CreatorPayoutService({ identity, ledger, provider });
const m = await svc.addMethod(creator, { kind: "mobile_wallet",
  destinationRef: "tok_provider_1", last4: "1234" });
await svc.verifyMethod(opsA, m.id);          // provider-confirmed
const p = await svc.requestPayout(creator, { methodId: m.id,
  amountMinor: 50000, currency: "BDT", idempotencyKey: "req-1" });
await svc.approvePayout(opsA, p.id);         // never the creator
await svc.dispatchPayout(opsB, p.id);        // never the approver
```

## Honest by construction

- **Licensed provider only.** Unbound, unlicensed or unidentified
  provider = 503 `PROVIDER_UNBOUND`; the payout stays `approved`,
  never `sent`/`completed`. `completed` needs a provider reference
  from the port; client-sent `paid`/`status`/`providerRef` fields
  are rejected.
- **KYC gate.** Identity port checked at method registration,
  request, approval and dispatch. Unbound = 503, unverified = 422.
- **Ledger hold.** Eligible balance and hold come from the ledger
  port; escrow is never eligible. Unbound ledger = balance `null`
  (unknown), request blocked. Hold at request time stops the same
  money funding two requests; failure/return/reject/cancel
  releases it with a `returned` ledger line.
- **Masked methods.** Raw account/wallet numbers are rejected;
  only the provider's opaque token is stored and only `••••last4`
  leaves in views, screens, audit or errors. Method add/disable/
  verify/reject records a creator alert; a new method needs fresh
  provider-confirmed verification.
- **Four eyes.** Approver ≠ creator; dispatcher ≠ creator and
  ≠ approver; method verifier ≠ owner. Policy version, minimum
  and fee bind to the request at creation.
- **Unknown outcome stays unknown.** Provider throw or invalid
  response leaves the payout `dispatching`/`sent` for reconcile
  with the same idempotency key — never guessed failed or paid.
  Partial completion settles the paid part and returns the rest.

## Honest limits

In-memory reference store; `migrations/` mirrors it in PostgreSQL
(composite tenant FKs, forced RLS, completed-needs-provider-ref
and four-eyes CHECKs) but has not been run against a live
database here. Route factory is not wired into shared routing or
OpenAPI — that is the Coordinator's work. Identity, ledger and
licensed-provider ports remain host work; without them the flow
is honestly blocked. Customers 0, revenue 0, pilot 0 — nothing
here claims a real payout.

# Wallet module (`wallet-ledger`)

Owner: Backend + Finance. Tables: `wallet_accounts`,
`wallet_ledger_transactions`, `wallet_ledger_entries`, `wallet_topups`,
`wallet_escrow_holds`, `wallet_payouts` (+ points inside the ledger,
unit `PTS`). No other module reads these tables; it calls
`WalletService` from `index.ts` (architecture 02).

## Honest state

The platform is not a bank (developer docs vol.01 ch.5). Money is held by
a **licensed provider** behind `LicensedProviderPort`. No provider is
connected today, so with `provider: null`:

- `openWallet` creates a `pending_provider` wallet — never shown active;
- top-up creation, payout requests and activation fail with
  `WALLET_NOT_ACTIVE` / `PAYOUT_REJECTED`;
- no balance ever appears without a provider confirmation.

The provider in `tests/` is a test double only. Wiring a real provider
means implementing the port in the payments/provider layer with that
provider's official documentation and merchant arrangement — no invented
endpoints, no fake success (ADR-006).

## Rules implemented

- Double-entry ledger; balances derived, never mutated (ADR-003).
  Debits = credits per currency or nothing is written; user accounts
  (available / held / points) never go negative.
- Integer minor units only; floats, zero and unsafe integers rejected.
- Idempotency key required on every money write (ADR-009): same key +
  same payload replays the original result; same key + different payload
  is `IDEMPOTENCY_CONFLICT`.
- Available vs held balances separate; escrow and payout holds move
  available → held so held money cannot be spent twice.
- Top-up credits only after server-to-server provider confirmation with
  exact amount + currency; mismatch stays pending for reconciliation
  (`BALANCE_MISMATCH`), never credits a guessed amount.
- Payout needs step-up verification + verified destination ownership;
  provider failure releases the hold and leaves an honest `failed` state.
- Escrow: buyer releases, seller refunds, either disputes (funds frozen),
  ops resolves. No party can move disputed funds alone.
- Points are a separate ledger (`PTS`), never merge into money, no
  conversion promise.
- Limits (per-transaction, daily outgoing), KYC tier gate, freeze with
  reason + appeal path, kill-switch (`enabled: false`).
- Tenant + owner isolation: another tenant's/owner's wallet returns
  `WALLET_NOT_FOUND` (IDOR), ops access is same-tenant only.
- Concurrent mutations are serialized in-process so double-spend races
  fail; the PostgreSQL store must use one DB transaction + row locks.

## HTTP contract

`routes.ts` exports framework-agnostic route definitions under
`/api/v1/wallet/...`, each with a declared permission
(`wallet:read|write|ops|provider-callback|points`), plus
`createWalletRouter(service)` for dispatch. The shared server layer
adapts its framework request, binds the actor from identity/tenancy, and
mounts these routes. Errors: `{ error: { code, message: {bn, en} },
requestId }`.

## Persistence

`store.ts` defines the boundary; `InMemoryWalletStore` is real working
storage for local dev/tests, **not** production persistence.
`migrations/0001_wallet.sql` is the PostgreSQL schema (tenant_id + RLS,
append-only ledger triggers, idempotency uniques, active-requires-provider
check). Implementing the Postgres store against that schema is the next
step when the shared DB layer lands; service rules must not change.

## Tests

```bash
node --test "apps/api/src/modules/wallet/tests/*.test.ts"
```

Zero dependencies; Node ≥ 22 type-stripping runs the TypeScript directly
(erasable syntax only, `.ts` import extensions for NodeNext).

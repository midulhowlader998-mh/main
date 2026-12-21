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
  Debits = credits in exactly one currency per transaction or nothing
  is written; user accounts (available / held / points) never go
  negative. Every transaction records its `reason` (steps 91-95).
- Posted transactions are immutable: frozen in-process, readers get
  copies, append-only triggers in PostgreSQL. A mistake is corrected
  only by `reverseTransaction` — ops-only, reason + idempotency key
  required, exactly inverts the original, links to it
  (`reversesTransactionId`), at most once, never of a reversal, and
  refused if the money was already spent. It does not rewrite
  topup/escrow/payout status; reconciling those is an ops duty.
- Owner history (`getLedgerHistory`): real entries with bn/en kind
  labels, reason, business reference, correction links and running
  bucket balance; no payload hash, idempotency key, provider ref or
  counterparty wallet id. Empty history is an honest empty list.
- Integer minor units only; floats, zero and unsafe integers rejected.
- Idempotency key required on every money write (ADR-009), scoped
  tenant+principal+operation (SEC-17, Wave 14): same scope + same
  payload replays the original result; same scope + different payload
  is `IDEMPOTENCY_CONFLICT`; another tenant member reusing a key gets
  neither a replay nor a conflict oracle. Principal is the acting
  account, except ops/provider-on-resource work (top-up confirm,
  escrow settle, payout settle/release, points earn) where it is the
  resource, so cross-operator retries dedupe instead of double-paying.
- Available vs held balances separate; escrow and payout holds move
  available → held so held money cannot be spent twice.
- Top-up credits only after server-to-server provider confirmation with
  exact amount + currency; mismatch stays pending for reconciliation
  (`BALANCE_MISMATCH`), never credits a guessed amount.
- Payout needs step-up verification + verified destination ownership,
  read **only** from the host-bound actor context (`stepUpVerifiedAt`,
  fresh ≤5 min by default, and `verifiedPayoutDestinationRefs`).
  Client-sent `stepUpVerified`/`destinationOwnershipVerified` body
  flags are ignored (Wave9 body-trust fix). Provider failure releases
  the hold and leaves an honest `failed` state.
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

Wired (Wave 11 Dev1, `server/money-wiring.js`): the original 20 routes mounted
with dotted RBAC gates — `tenant.wallet.read/write` self-service,
`platform.wallet.operate` for confirm/resolve/payout-execute/freeze,
`platform.wallet.points` for points earn. Colon permissions are
derived from RBAC effective permissions; `wallet:provider-callback`
is never granted to a session. Default provider is `null`
(`pending_provider`, honest); host injects `walletDeps.provider` and
host-bound step-up/destinations via `walletDeps.actorContext`.
Steps 91-95 added two wallet-owned routes in the separate
`walletLedgerRoutes` export (not `walletRoutes`, whose shared wiring
mounts fail-closed on unmapped gates): `GET
/api/v1/wallet/ledger-history` (`wallet:read`) and `POST
/api/v1/wallet/ledger/:id/reverse` (`wallet:ops`). Mounting them in
shared wiring/OpenAPI is Coordinator follow-up.

## Persistence

`store.ts` defines the boundary; `InMemoryWalletStore` is real working
storage for local dev/tests, **not** production persistence.
`migrations/0001_wallet.sql` is the PostgreSQL schema (tenant_id + RLS,
append-only ledger triggers, idempotency uniques, active-requires-provider
check), with 0002 FORCE RLS, 0003 SEC-17 idempotency scope and 0005
ledger reason/reversal (one-reversal unique index, reversal-link
checks, entry-tenant composite FK, deferred balanced-commit trigger;
not yet run against a live PostgreSQL).
`postgres-store.ts` (`PostgresWalletStore`, Wave 15 Dev1) is the durable
layer beside the synchronous service over the `packages/db` adapter:
`hydrate(tenantId)` loads a tenant snapshot with SEC-17 indexes rebuilt,
and write methods persist wallets, append-only ledger transactions,
topups/escrows/payouts and operation keys inside `withTenant` (RLS) with
tenant filters in SQL. It is **not** yet wired into the live service
(host/coordinator work) and has not run against a live PostgreSQL —
tests use the real adapter over a recording fake pool
(`tests/postgres-store.test.ts`, 7 tests).

## Tests

```bash
node --test "apps/api/src/modules/wallet/tests/*.test.ts"
```

Zero dependencies; Node ≥ 22 type-stripping runs the TypeScript directly
(erasable syntax only, `.ts` import extensions for NodeNext).

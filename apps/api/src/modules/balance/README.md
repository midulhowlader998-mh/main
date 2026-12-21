# Balance module (`balance`, steps 96–100)

Owner: Backend + Finance. Reads the wallet ledger through ONE
interface (`LedgerBalancePort` in `types.ts`) and answers: total,
held, and usable (available) balance, with points kept separate.
No other module's tables are read here; no ledger entry is written.

## Rules implemented

- **Ledger is the truth.** Every read independently recomputes
  available/held/points from entries (BigInt, credit − debit).
  A stored snapshot (`wallet_balance_snapshots`, migration 0001) is
  only a verifiable cache: same `asOfEntryCount` but different
  amounts = `BALANCE_MISMATCH`, no amount shown, alert fired. A
  snapshot the ledger has moved past is reported `stale`, and the
  shown value is still the recompute.
- **Usable excludes held.** `usableMinor === availableMinor`,
  `totalMinor === availableMinor + heldMinor`; points never enter
  the total and are labelled "not money" in bn/en.
- **Never negative, never approximate.** Negative bucket, fractional/
  zero/unsafe entry amount, currency mismatch (points must be
  `PTS`), duplicate entry id, or safe-integer overflow is a mismatch
  with no shown value. Formatting is float-free and exact even at
  `Number.MAX_SAFE_INTEGER` minor units, using the currency's own
  fraction digits (BDT 2, JPY 0, KWD 3).
- **Torn reads are honest.** The WalletService adapter reads the
  ledger-derived balance before and after paging the statement,
  retries a bounded number of times while the ledger moves, then
  fails `BALANCE_UNSTABLE` instead of showing a half-read number.
- **No oracle.** Permission is checked before the ledger port is
  called; missing/other-owner/other-tenant wallets are one
  indistinguishable 404; error details never carry amounts; the
  ops-only verify endpoint returns counts only.
- Empty ledger shows honest zeros with a bn/en empty label.
  Kill-switch (`enabled: false`) fails every read with 503 before
  the port is called.

## Interface to the ledger (steps 91–95)

The ledger team implements `LedgerBalancePort.readWalletLedger(actor,
walletId)`, enforcing tenant + owner/ops access and returning `null`
indistinguishably for missing/foreign wallets — or the host wires
`createWalletLedgerBalancePort(walletService)`, a structural adapter
over the public `getWallet` / `getBalance` / `getStatement` methods
(no wallet import, no internals). Through the adapter, an ops actor
needs BOTH `balance:ops` (this module's gate) and `wallet:ops`
(the ledger's own check), or the ledger returns not-found.

## Honest state

Not wired into the shared server, OpenAPI or PROGRESS (coordinator
work). The snapshot migration has not run against a live PostgreSQL;
`InMemoryBalanceSnapshotStore` is dev/test only, not production
persistence. No licensed provider is connected, so real wallets stay
`pending_provider` upstream and no real balance exists today —
nothing here invents one. Customers 0, revenue 0, pilot 0.

## HTTP contract

`routes.ts` exports framework-agnostic definitions:
`GET /api/v1/balance/wallets/:walletId` (`balance:read`, legacy
`wallet:read` accepted), `GET .../verify` and
`POST .../snapshot/refresh` (ops). Actor is host-bound from the
session; body/query identity is never read. Errors:
`{ error: { code, message: {bn, en} }, requestId }`.

## Tests

```bash
node --test "apps/api/src/modules/balance/tests/*.test.ts"
```

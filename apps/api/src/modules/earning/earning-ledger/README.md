# Earning ledger (steps 416–420)

Immutable double-entry ledger for creator/seller earnings: sale,
platform fee, affiliate share, hold/release, refund, payout debit,
two-person adjustment and reversing corrections — every balance
recomputed from recorded entries, never stored.

## Rules enforced in code

- Every transaction balances (debit sum = credit sum, integer minor
  units), names a source event (`sourceType`/`sourceId`/
  `sourceEventId`, unique per tenant) and, for sale/refund/adjustment,
  the policy version it was posted under. Repeating a source event
  with identical data returns the original; different data conflicts.
- No edit, no delete, no direct balance setting — those routes answer
  405 and fake balance fields in payloads are rejected. Corrections
  are new reversing transactions; the original stays readable.
- Held and available money are separate accounts
  (`creator_held`/`creator_available`, same for affiliates), so held
  money is never shown or paid as available earnings. Release needs
  the hold window elapsed or a buyer-receipt source confirmation, and
  never exceeds the held remainder of that sale.
- Refunds post proportional reversing lines (creator part from held
  first, then available; fee and affiliate parts likewise) using
  cumulative targets, so partial refunds converge exactly on the
  original split. A refund after payout can drive available negative
  (owed); payout debits stay blocked until earnings cover it.
- Payout debit only moves available money to `payout_clearing`; it
  never claims a payout was paid (that proof is steps 421–425).
- Adjustments are two-person: one ops proposes with reason + source,
  a different ops approves; the proposer cannot approve their own.
- Each transaction extends a per-tenant hash chain. `reconcile()`
  re-proves balance, chain, sequence and source uniqueness, reports
  mismatches and never auto-fixes; while a mismatch stands, payout
  eligibility is 0 and payout debits are refused.
- Test entries are marked (`isTest`) and excluded from real
  summaries; only ops may include them explicitly.
- FX conversion is server-side integer arithmetic (round-half-up via
  BigInt) and requires the rate source, recorded on the transaction.
- Creators read only their own ledger (another creator's reads as
  absent); ops is read-only for money movement and cannot post sales;
  only the internal `ledger_system` actor posts domain events.
  Export carries only the creator's own ledger fields.

## Integration

Framework-agnostic factory: `createEarningLedgerRoutes(service)`
handles the spec paths `GET /api/me/earnings` and
`GET /api/me/earnings/entries` plus screen/export, ops read/reconcile/
audit/adjustment paths and internal posting paths. Actor, tenant and
role come from the host session argument, never the payload. Shared
wiring/OpenAPI are the Coordinator's — not claimed live until wired.
In-memory reference store; `migrations/0001_earning_ledger.sql`
mirrors it in PostgreSQL (append-only triggers, deferred balanced
constraint trigger, composite tenant FKs, FORCE RLS) and has not been
run against a live PostgreSQL in this workspace.

## Tests

```bash
node --test apps/api/src/modules/earning/earning-ledger/tests/*.test.js
```

# Fees module (fee plans, invoices, collection)

Institution fee collection: fee plans → invoices → collections.
Plain JS ESM, no dependencies, in-memory reference store.

Run: `node --test tests/*.test.js`

## Honest paid — no fake success

An invoice is `paid` **only** when settled collections cover the payable
amount, and a collection settles only on proof:

- **Manual** (`cash`, `bank_transfer`, `mobile_banking_manual`): recording
  creates `pending_verification` and changes nothing on the invoice. A
  **different** staff member must verify (four-eyes,
  `FOUR_EYES_REQUIRED`) before it counts. Receipts exist only for settled
  collections (`NOT_SETTLED` otherwise).
- **Gateway**: only through an injected `paymentVerifier` port (parent app
  wires the payments module). No verifier configured →
  `PROVIDER_NOT_CONFIGURED`, nothing created. A "verified" claim must echo
  the exact amount + currency, else the collection is `quarantined` with
  the mismatch recorded. A pending claim or a verifier error settles
  nothing and is reported as such.
- There is **no API to set a status**; `status`/`paid`/`settledMinor`/…
  in input are rejected (`INVALID_FIELD`, mass-assignment guard).
- Pending/quarantined money never reduces outstanding and never counts
  as collected in `collectionSummary` (reported separately as
  `pendingVerificationMinor`). Overpayment/credit is rejected
  (`OVERPAYMENT`); pending collections reserve capacity so two collectors
  cannot over-collect the same invoice.
- **Waivers** (owner/admin, reason required) are separate from money:
  fully waived → `waived`, never `paid`; part waiver + part payment →
  `paid` with `settlementBasis: "payment_and_waiver"` and both amounts
  disclosed. Waiver cannot exceed outstanding minus pending.
- **Reversal** of a settled collection requires admin + reason + proof
  reference and honestly un-pays the invoice. It records a proven return
  of money; it does not itself move money at a gateway.

## States

Invoice: `draft → issued → partially_paid → paid`, plus `void` (only with
no settled money; pending must be rejected first) and `waived`.
`overdue` is **derived** (`effectiveStatus`/`isOverdue` from due date),
never stored, so it cannot go stale. Late fees can be assessed only on
an actually overdue invoice, with a reason; they append an item and
raise the total — never silently.

Collection: `pending_verification → settled | rejected | failed |
quarantined`, and `settled → reversed`.

Invoice numbers (`FEE-000001`) and receipt numbers (`RCPT-000001`) are
sequential per tenant, assigned at issue/settlement respectively.

## Operations

- `createFeePlan` (admin; server-computed total from fee heads, integer
  minor units, floats rejected), `deactivateFeePlan` (blocks new
  invoices, existing ones unaffected), `listFeePlans`.
- `createInvoice` (from a plan snapshot or explicit items; client totals
  never trusted), `issueInvoice`, `generateInvoices` (bulk ≤1000 payers,
  one issued invoice each; re-runs skip payers who already have a live
  invoice for that plan+period), `voidInvoice`, `getInvoice`,
  `listInvoices` (filter by payer / effective status).
- `recordCollection`, `verifyCollection` (manual four-eyes),
  `verifyGatewayCollection` (re-check gateway proof; idempotent retry of
  a pending/quarantined gateway collection does the same on the same
  record), `rejectCollection`, `reverseCollection`, `getReceipt`,
  `listCollections`.
- `applyWaiver`, `assessLateFee`, `collectionSummary`, `auditLog`.
- Idempotency key required on plan/invoice/collection/waiver/late-fee
  writes, scoped tenant+principal+operation (SEC-17, Wave 15):
  principal is the acting account (plan), the payer account (invoice,
  so cross-staff retries dedupe instead of double-invoicing), or the
  invoice resource (waiver/late-fee/collection, so cross-staff retries
  never double-waive or double-record cash). Same scope + key + same
  payload replays, different payload → `IDEMPOTENCY_CONFLICT`; another
  principal reusing a key gets neither a replay nor an oracle.

## Access

Every call takes `{ tenantId, actor: { accountId, tenantId, role, isOps? } }`
from the parent app's auth (an input, not proof of identity).
Owner/admin/accountant write; waivers/voids/reversals/plans are
owner/admin only. Manager/viewer read tenant-wide. A payer (e.g. student)
reads **only their own** invoices/collections/receipts. Cross-tenant or
other-payer access is `NOT_FOUND`, never `FORBIDDEN`. Ops (`isOps`) may
read for support, never mutate.

## Kill-switch

Flags: `module`, `invoicing`, `collection`, `adjustments`. Disabling
requires actor + reason and is audit-logged in the switch history.
Reads always stay available. The `collection` flag blocks **new**
collections only — verifying/rejecting/reversing money already handed
over stays possible so it is never stranded unverified; `module` stops
all mutations. Nothing silently succeeds while a flag is off.

## Persistence / limits (stated plainly)

The in-memory store is real working storage for local dev/tests, **not**
production persistence. `migrations/0001_fees.sql` is the PostgreSQL
schema mirroring these rules: integer minor units, composite
`(tenant_id, id)` FKs, forced RLS, one live invoice per
payer+plan+period, four-eyes/gateway proof CHECKs on settled
collections, an over-collection trigger, and a paid/waived guard
trigger (a row cannot claim `paid` unless settled money exactly covers
payable). The Postgres store implementation must update invoice status
in the same transaction as the collection change; the guard trigger
rejects any inconsistent claim. `overdue` is derived, so it is not a
stored status in the schema either.

HTTP is wired (Wave 12, `routes.js` + `server/education-wiring.js`,
21 routes under `/api/v1/fees`): `tenant.fees.read` own
invoices/receipts + plan catalog, `tenant.fees.collect`
accountant issue/collect/verify, `tenant.fees.manage` owner/admin
plans/waivers/voids/reversals/audit. Actor role is derived from
membership/grants; gateway collections need the host-injected
`paymentVerifier` (`feesDeps.paymentVerifier`), otherwise
`PROVIDER_NOT_CONFIGURED` and nothing is created.

Not included: receipt PDF /
SMS / email sending, automatic late-fee schedules, instalment plans,
refunds executed at a gateway, and any real gateway adapter (that is
the payments module; no merchant account is assumed here).

## PostgreSQL adapter (Wave 16)

`postgres-store.js` exports `PostgresFeesStore` over the `packages/db` adapter port,
persisting plans/invoices/collections in integer minor units, SEC-17 idempotency claims, audit and kill-switch history. Migration `0003_fees_pg_adapter.sql` adds `fees_kill_switch_history`. The stored invoice status is never a derived "paid" the settled collections do not prove, and no gateway is configured or faked here. `hydrate()` loads a snapshot at boot into the existing
synchronous service; the write methods persist each record in the exact
shapes the service produces. Honest scope: this is the durable layer
beside the in-memory service. Wave 18 Dev3 wired write-through persistence into the live service (`server/money-content-write-through.js`): mutations resolve only after the diff is persisted, and a persistence failure rolls back with 503 `PERSISTENCE_FAILED`. The service/BYPASSRLS connection for hydrate remains host work. Tests
(`tests/postgres-store.test.js`) run the real `packages/db` adapter over a
recording fake pool; no live PostgreSQL has been exercised.

## Steps 251–255 (ফি): class heads, discounts, guardian view

- Fee heads carry `labelBn`/`labelEn` and optional `classIds`
  (empty = every class). Charging with `classId` snapshots only the
  applicable heads into the invoice (`class_id`, migration 0005);
  a later plan change never rewrites an existing charge.
- **Discounts** (`requestDiscount` → `approveDiscount` /
  `rejectDiscount` / `cancelDiscount` / `reverseDiscount`) are
  separate from waivers and from money: staff request (fixed or
  percent, server-computed, floored to minor units), a **different**
  admin approves; pending discounts reduce nothing, approved ones
  reduce payable and are disclosed in `settlementBasis`
  (`payment_and_discount`, full discount = `waived`, never `paid`)
  and in `collectionSummary.discountMinor`, never as collected.
  Reversal by a different admin honestly re-opens outstanding.
  Discount routes are deliberately **not** exposed yet: the
  coordinator must add the five methods to the write-through
  mutating list plus a `discounts` collection (`upsertDiscount`)
  and apply migration 0005, so an approved discount can never look
  final and then vanish on restart.
- **Guardian view**: `payerStatement` + actor `childAccountIds`
  (host session claim only) let a guardian read only their own
  children's invoices/collections/receipts/statement; anyone else
  gets `NOT_FOUND`. Statement keeps total/discount/waiver/settled/
  pending/outstanding separate. Routes:
  `GET /api/v1/fees/payers/:id/statement`,
  `GET /api/v1/fees/receipts/:number/verify` (anti-forgery: valid
  only while the collection stays settled). 23 routes total.
- `screen.js`: admin fee board, guardian statement and receipt in
  Bangla/English, honest empty state, pending labelled "not paid",
  discount/waiver lines disclosed, ≥44px rows, escaped values.
- Money mutations are rate-capped per actor (default 600/minute,
  `RATE_LIMITED`); reads stay available.

# Membership (steps 531–535)

Recurring entitlement: plan definition, join, renewal, grace on failed
payment, cancel, plan change with proration, entitlement check and
institution seat assignment.

- **Active only on verified payment.** `join` creates
  `pending_payment` with zero entitlement. Activation, upgrade and
  renewal require the host-bound `paymentPort.verify` proof matching
  the server snapshot amount+currency exactly. Port unbound (default)
  → pending stays pending, confirmation is an honest 503. No free
  activation path; plan prices must be positive.
- States: `pending_payment → active → grace → ended`,
  `active → cancelled_but_running → ended` (entitlement to cycle end,
  no renewal, resume allowed), `suspended` (billing/platform, reason
  required), `refunded`. Entitled: active, grace, cancelled_but_running.
- Cancel pending/grace ends at once. Refund request stays pending;
  only `refundPort.verifyRefund` revokes — full cumulative refund
  revokes entitlement and seats immediately, partial is recorded and
  access continues. Refund never exceeds paid.
- Upgrade: prorated due `ceil(diff × remaining / total)`, old
  entitlement until verified payment. Downgrade/equal/different terms:
  scheduled next cycle, no silent difference refund, seat-limit check.
- Seats: `institution_admin` assigns within snapshot `seatLimit`
  (owner not counted); seat members read the same entitlement answer
  with source plan named. Tenant/role only from host actor;
  cross-tenant reads as `NOT_FOUND`; every state change audits bn+en
  without payment references.
- Routes are a pure handler (`routes.js`); shared wiring/OpenAPI are
  the Coordinator's. Migration static-reviewed only, not run on live
  PostgreSQL. Customers 0, revenue 0, pilot 0.

Tests: `node --test apps/api/src/modules/billing/membership/tests/*.test.js`
Design/QA/Security: `docs/{architecture,qa,security}/steps-0531-0535-*`.

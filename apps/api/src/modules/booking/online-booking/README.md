# Online booking (steps 536–540)

Disjoint submodule under `booking/`; the existing booking module is
read-only and untouched. Digital services only: `online_session`,
`live_class_seat`, `digital_consultation`.

- Numbered seats `1..capacity`, one live booking per seat and per
  booker/slot; holds expire and free the seat; waitlist promotion is
  FIFO into a fresh hold only the promoted booker can confirm.
- Payment port is **unbound by default (pending)**: paid confirm fails
  with `PAYMENT_PORT_UNBOUND` and the seat stays held — never a fake
  confirmation. A bound port must echo exact amount/currency/booking;
  one `paymentId` confirms one booking ever. Refunds likewise stay
  `pending` (owed) until a bound refund port echoes exactly.
- Child safety: age band + guardian consent come from the host session,
  never the body. Minors need an `allowsMinor` slot with guardian
  welcome and a recorded/guardian-present policy. No notes or contact
  fields are accepted anywhere.
- Tenant isolation: cross-tenant access answers `NOT_FOUND`. Join
  reference is provider-supplied, revealed only for a confirmed booking
  to its booker/provider/institution admin, and rotatable on leak.
- Routes are a factory, not wired into the shared server; the
  coordinator mounts them. Migration is not applied to any live database.

Run own tests: `node --test tests/*.test.js`

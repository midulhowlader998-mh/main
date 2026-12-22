# Online event (steps 546–550)

Disjoint submodule under `booking/`; existing modules are read-only and
untouched. Digital only: `webinar`, `online_workshop`, `live_class`,
`online_conference`. No venue, address, notes or contact field exists.

- Numbered seats `1..capacity`, one live registration per seat and per
  person/event; holds expire and free the seat; waitlist promotion is
  FIFO into a fresh hold only the promoted person can confirm.
- Payment port is **unbound by default (pending)**: paid confirm fails
  with `PAYMENT_PORT_UNBOUND` and the seat stays held — never a fake
  confirmation. A bound port must echo exact amount/currency/
  registration; one `paymentId` confirms one registration ever. Refunds
  likewise stay `pending` (owed) until a bound refund port echoes
  exactly. Organizer cancellation owes full refunds.
- Join token is per confirmed registration, revealed only to its owner,
  rotatable/revocable; check-in needs owner session plus token, so a
  shared link alone admits nobody. Attendance is recorded check-ins per
  session, counted distinctly.
- Child safety: age band + guardian consent come from the host session,
  never the body. Minors need an `allowsMinor` event with guardian
  welcome, a recorded/guardian-present policy and moderated/disabled
  chat. Organizers must be adults.
- Tenant isolation: cross-tenant access (including slug) answers
  `NOT_FOUND`. Routes are a factory, not wired into the shared server;
  the coordinator mounts them. Migration is not applied to any live
  database.

Run own tests: `node --test tests/*.test.js`

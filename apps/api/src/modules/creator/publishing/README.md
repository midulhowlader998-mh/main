# Creator publishing (steps 411–415)

Controlled path from a creator's draft to a published digital work
(course, ebook, template, digital product, service description):
rights declaration, a reviewer who is never the owner, an immutable
version snapshot per submission, honest scheduled state, and
takedown with appeal. Fills the gaps the creator core beside it does
not cover: bn+en fields, rights declaration, version snapshots,
completeness checklist, fee-split binding, appeal record.
Plain JS ESM, no dependencies, in-memory reference store.
Run: `node --test tests/*.test.js`

```js
import { PublishingService } from "./index.js";
const svc = new PublishingService({ entitlements, fileDelivery }); // host wires both
const p = svc.createPublication(creator, { slug: "bangla-ebook",
  titleBn: "…", titleEn: "Bangla Ebook", descriptionBn: "…",
  descriptionEn: "…", kind: "ebook", category: "education",
  fileRef: "files/book-1", priceMinor: 30000, creatorShareBps: 7000,
  licenceTermsBn: "…", licenceTermsEn: "…", audience: "all_ages",
  rightsBasis: "own_work", rightsStatement: "…" });
svc.completeness(creator, p.id); // { complete, missing: [...] }
svc.submit(creator, p.id); // freezes version 1
svc.review(reviewer, p.id, { decision: "approve" }); // reviewer ≠ owner
await svc.requestFileDelivery(buyer, p.id); // via host ports, else 503
```

## Honest by construction

- **No rights-less, no self-reviewed publish.** The gate (bn+en
  title/description, kind, category, body or file, server price,
  fee split, bn+en licence terms, audience, rights basis +
  statement, licence ref when licensed) is checked at submit and
  again at approve against the submitted snapshot. The reviewer is
  never the owner, admin included; changes-requested needs a
  reason code and a reason. There is no direct-publish path: the
  owner can only publish an already-approved version.
- **Immutable versions, bound terms.** Each submission freezes a
  snapshot; price and fee split bind to that snapshot, so existing
  buyers keep the terms of the version they bought. A revision is
  reviewed behind the live version, which stays public meanwhile.
  Minor typo correction has a stated edit-distance limit and can
  never smuggle an unreviewed working-copy change live.
- **Scheduled means not live.** An approved scheduled publication
  is absent from the public catalogue and search and says so on
  screen; it goes live only through the explicit host
  `publishDue` transition, which reports published/skipped counts.
  No silent timer claims a publish happened.
- **Takedown and appeal.** Ops takedown needs a reason code and a
  reason; rights/illegal takedown revokes even existing buyers,
  every other stop keeps existing access and blocks new access.
  The owner appeals with a statement; the takedown actor cannot
  judge the appeal; an upheld appeal restores to `approved`, never
  straight back live. History is never deleted.
- **File address stays secret.** `fileRef` is opaque (URLs
  rejected), never returned in any view, screen or diff, and unique
  per tenant. Delivery needs the host entitlement port to confirm
  access (a claimed purchase is verified, never trusted) and the
  host file port to issue a token; either unbound is an honest
  503, never an invented link.
- **Tenant isolation, no fake counts.** Cross-tenant and
  unpublished work is `NOT_FOUND`; actor/tenant/role come from the
  host session, payload spoofs are dropped. Sales/rating/discount
  fields are rejected and never shown.

## Honest limits

In-memory reference store; `migrations/` mirrors it in PostgreSQL
(composite tenant FKs, forced RLS, publish-gate CHECK, unique slug
and file ref, one pending appeal) but has not been run against a
live database here. Route factory is not wired into shared routing
or OpenAPI — that is the Coordinator's work. The real entitlement
and file-delivery ports remain host work. Customers 0, revenue 0,
pilot 0 — nothing here claims a live publication or collected money.

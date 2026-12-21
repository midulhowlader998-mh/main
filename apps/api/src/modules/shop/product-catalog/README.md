# Product catalog (steps 386–390)

Digital products only — file, course/service access, software,
template, audio, video, document, dataset, licence — with bn+en
description, server-side price, rights/licence declaration and
publication review. Fills the gaps the shop core beside it
(checkout/order/escrow) does not cover: rights declaration, a
reviewer who is never the owner, price history, edition snapshots,
asset metadata, audience suitability, and file delivery through a
host port.

Plain JS ESM, no dependencies, in-memory reference store.
Run: `node --test tests/*.test.js`

```js
import { ProductCatalogService } from "./index.js";
const svc = new ProductCatalogService({ entitlements, fileDelivery }); // host wires both
const p = svc.createProduct(seller, { slug: "bangla-template",
  titleBn: "…", titleEn: "Bangla Template", descriptionBn: "…",
  descriptionEn: "…", kind: "template", priceMinor: 50000,
  licenceTermsBn: "…", licenceTermsEn: "…", audience: "all_ages",
  rightsBasis: "own_work", rightsStatement: "…" });
svc.addAsset(seller, p.id, { assetRef: "files/tpl-1", fileName: "tpl.zip",
  mimeType: "application/zip", sizeBytes: 12345, checksumSha256: "…" });
svc.submitForReview(seller, p.id);
svc.reviewProduct(reviewer, p.id, { decision: "approve" }); // reviewer ≠ owner
svc.quote(buyer, p.id); // always the stored server price
await svc.requestAssetDelivery(buyer, p.id, assetId); // via host ports
```

## Honest by construction

- **Digital only.** No physical kind; shipping/weight/tracking
  fields are rejected (`PHYSICAL_GOODS_FORBIDDEN`), never ignored.
- **No self-review, no rights-less publish.** Publish needs a
  `product_reviewer` / `institution_admin` / `owner` who is not the
  product owner; rejection needs a reason; submit and approve both
  re-check the gate (bn+en description, ≥1 asset, rights declaration
  + licence ref when licensed, bn+en licence terms, audience).
  A file-less product cannot publish.
- **Server price, no fake discount, no fake counts.** Price is
  integer minor units; zero needs an explicit `isFree` declaration;
  negatives/floats rejected. `compareAt`/`discountPercent`/
  `salesCount`/`rating` fields are rejected and never shown —
  price changes live in an append-only history, quote returns only
  the stored price, caller-sent prices are not even a parameter.
- **Asset address stays secret.** `assetRef` is opaque (URLs
  rejected), never returned to owner/reviewer/ops/buyer, and unique
  per tenant so another product's asset cannot be copied. Delivery
  needs the host entitlement port to confirm access and the host
  file-delivery port to produce an https URL; either unbound is an
  honest 503, never an invented link.
- **Published means frozen.** Content edits only in draft; a
  published product changes only price (history kept), pause/resume,
  archive, ops suspend, or a new edition that is reviewed again.
  Each publish freezes a version snapshot.
- **Tenant isolation.** Cross-tenant and unpublished products are
  `NOT_FOUND` to buyers and other sellers; actor/tenant/role/child
  claims come from the host session, payload spoofs are dropped.
  Audience suitability is checked server-side on view, list,
  quote and delivery.

## Honest limits

In-memory reference store; `migrations/` mirrors it in PostgreSQL
(composite tenant FKs, forced RLS, publish-gate CHECK, unique
asset ref) but has not been run against a live database here.
Wired by the Coordinator (`wiring-steps-0366-0390.js`, gate
`tenant.resource.read`; audit to the tenant chain;
product_reviewer not bound to self-registered accounts — a
non-owner institution_admin/owner reviews). The real entitlement
(checkout) port, file storage and signed-URL delivery, and
merging with the shop core's products/orders remain host work. Customers 0, revenue 0,
pilot 0 — nothing here claims a live product or collected money.

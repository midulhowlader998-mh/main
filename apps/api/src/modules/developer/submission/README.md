# Submission intake (steps 571–575)

Disjoint submodule under `developer/`; existing modules are read-only
and untouched. Intake for themes, plugins and apps: submission is the
start of review, never publication. Approval/rejection and directory
listing belong to later topics and do not exist here.

- **Declarative manifests only.** Code/script/eval fields and dangerous
  string content are rejected at any depth; secrets are rejected by
  field name and recognisable shape. Package file lists may contain
  only declarative files (json/png/jpg/webp/md/txt/woff2) — executable
  extensions are refused by name.
- **Original work only.** `originalWorkAttestation` plus a source
  declaration are mandatory. A structural fingerprint (kind, category,
  declared shape, package file hashes; slug/name/price excluded)
  matching another developer's work holds the submission in
  `submitted` with `copy_suspicion`; only a reviewer (never the
  owner) can clear it, with a reason. A match is suspicion, not proof.
- **States:** `draft -> submitted -> in_review`, plus `check_failed`
  (fix and resubmit the same version) and `withdrawn` (review stops;
  withdrawing always works, even with writes disabled).
- **Version rules:** one active submission per kind+slug; a submitted
  version never resubmits; a new version must exceed every submitted
  version; slugs are never recycled to another developer.
- **Private stays private.** Only the owner and review staff can read
  a submission; there is no public listing here, and visibility cannot
  flip by editing a draft. Cross-tenant access answers `NOT_FOUND`.
- **Honest file port.** The coordinator injects `packagePort.store`.
  Unbound means 503 `PACKAGE_PORT_UNBOUND` and no state change — never
  a fake upload. A receipt whose size/hash differs from the
  declaration attaches nothing. Storage references never leave the
  service or enter the audit trail.
- **Checks recorded** per submit attempt (8 checks), rate limits on
  create/update/package/submit, audit entries with ids/states/codes
  only — no manifest bodies, source declarations or secrets.
- Routes are a factory, not wired into the shared server; the
  coordinator mounts them. Migration is not applied to any live
  database. Customers 0, revenue 0, pilot 0.

Run own tests: `node --test tests/*.test.js`

# Certificate (steps 276-280)

Institution certificates for school, college, madrasa, university,
polytechnic and coaching alike (the institution type is data, not a
hard-coded shape): recorded completions, bn/en templates, issue,
public verification by code, revocation and reissue. Separate from
the learning module's own course certificates
(`learning_certificates`).

Run: `node --test tests/*.test.js`

## Hard rules — no fake certificate

- **Issue only from a recorded completion.** The issue request carries
  only `completionId` + `templateId`; name, grade, institution and
  dates are snapshots of the completion. Hand-typed certificate data
  has no path in (route whitelist drops it, service never reads it).
- **Two-person chain:** whoever recorded the completion cannot issue
  its certificate (`ISSUER_IS_RECORDER`).
- **One active certificate per completion**
  (`DUPLICATE_CERTIFICATE`); reissue after revocation links
  `supersedesId`. Idempotent resubmission returns the same result
  without re-showing the code.
- **Verification code:** 128-bit random, only its SHA-256 hash is
  stored, shown once at issue/rotate; rotate kills the old code.
  Serial is public and sequential, the code is the secret.
- **Revocation is permanent and visible:** reason required, no
  un-revoke, public verify answers `revoked` + date (never the grade).
  Revoking a completion revokes its active certificate in the same
  mutation (`completion_revoked`); a name correction revokes the
  printed certificate (`name_correction`) instead of editing it.
- **Template edits never rewrite issued certificates** (rendered
  bn/en text + template version are snapshotted). Placeholders are
  whitelisted; a template from another institution cannot issue
  (`INSTITUTION_MISMATCH`).
- **Child data limits:** no date-of-birth/address/guardian fields
  exist; public verify masks a minor's name, never returns grade or
  studentId, and answers one generic `invalid` for any wrong code.
  Verify still works from the snapshot if the institution closes;
  expired certificates verify as `expired`, never `valid`.

## Surface

Pure route handler under `/api/certificates` (see `routes.js`);
actor/tenant come from the host session argument only, public verify
takes no actor (host passes `callerKey` for rate limiting). Shared
wiring/OpenAPI are the Coordinator's — nothing here is claimed live
until wired. Download is an honest text rendition with the serial
(not a PDF, no code in it). In-memory reference store; `migrations/`
mirrors it in PostgreSQL (composite tenant FKs, forced RLS, partial
unique index for one issued certificate per completion) and has not
been run against a live database in this workspace.

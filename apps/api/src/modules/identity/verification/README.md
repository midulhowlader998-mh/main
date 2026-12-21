# Identity verification (steps 201–205)

Subject identity claims (institution / teacher / student / guardian /
staff) with required documents per subject, a human reviewer queue,
append-only decisions with bn/en rejection reasons, and resubmission
after rejection.

**Honest blocked state:** no automated KYC provider is wired.
`requestProviderCheck` returns 503 `KYC_PROVIDER_NOT_CONFIGURED`
until the host supplies a real `kycPort`, and even then a provider
signal never approves a case by itself — a reviewer decision is
always required. No government ID is issued, no biometric matching
is built, nobody is marked trusted without a recorded decision.

Ports the host must supply (absence = honest 503, never fake
success): `accountPort`, `auditPort`, `filePort`, optional
`kycPort`. Document bytes live in the files module; only opaque
refs + metadata are kept here and refs never appear in any view —
access is a short-lived, single-use, actor-bound grant.

Shared wiring/OpenAPI/PROGRESS are the Coordinator's. The older stub
`POST /api/v1/identity/verifications` in `../routes.ts` must be
retired onto this module's handler by the Coordinator; nothing here
is claimed live until wired.

Tests: `node --test "tests/*.test.js"` (24 tests).
Docs: `docs/architecture/steps-0201-0205-identity-verification-design.md`,
`docs/qa/steps-0201-0205-qa.md`,
`docs/security/steps-0201-0205-security.md`.

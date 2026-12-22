/**
 * Wave 10 Dev1 — real wiring: identity + tenant + rbac into the server.
 * Wave 11 Dev5 — learning + courses + books (content-wiring.js).
 * Wave 11 Dev1 — wallet + billing + payments (money-wiring.js).
 * Wave 12 Dev4 — community + chat + support + notifications (comms-wiring.js).
 * Wave 12 Dev5 — site-builder + miniapps + developer + search +
 *                reputation (platform-wiring.js).
 * Wave 12 Dev2 — institution + exam + attendance + fees +
 *                admission (education-wiring.js).
 * Wave 12 Dev3 — shop + freelance + creator + portfolio + jobs +
 *                booking (marketplace-wiring.js).
 * Wave 13 Dev4 — ai + earning (ai-earning-wiring.js).
 * Wave 13 Dev3 — files + audit + domains + language (infra-wiring.js).
 * Wave 13 Dev2 — sso + ads + automation + analytics (growth-wiring.js).
 *
 * createWiredApp() constructs the services, injects identity as
 * the session verifier and RBAC as the permission checker, and mounts:
 *  - identity routes  register/login/logout/session/profile/…
 *  - tenant routes    create/list/members/context/… with dotted
 *                     permission gates (TENANT_ROUTE_PERMISSIONS)
 *  - rbac routes      matrix/me/check/assignments/custom-roles
 *  - learning routes  tenant.resource.* gates + membership-derived
 *                     learning roles (content-wiring.js)
 *  - courses routes   public published catalog, authenticated
 *                     instructor/learner flows, paid gate in service
 *  - books routes     public catalog, authenticated reading/shelf,
 *                     platform-gated entitlement grant/revoke
 *  - wallet routes    tenant.wallet.* self-service, platform.wallet.*
 *                     operating powers (money-wiring.js)
 *  - billing routes   tenant.billing.* buy/sell, signed webhook,
 *                     platform.billing.refund
 *  - payments routes  tenant.payment.* payer-owned, signed webhook,
 *                     platform.payment.* operate/read
 *  - community routes public discovery (optional-auth private reads),
 *                     authenticated domain-checked writes/moderation
 *  - chat routes      tenant.resource.* gates, membership+shared-group
 *                     directory snapshot, tenant/platform moderation
 *  - support routes   tenant-bound tickets, membership-derived
 *                     requester/agent/admin roles
 *  - notifications    tenant-bound inbox/preferences, manager enqueue
 *                     (in_app only), platform queue stats/process
 *  - site-builder     public published sites/render, member editorial
 *                     workflow, platform suspension/kill-switch
 *  - miniapps         public store, publisher review lifecycle,
 *                     tenant-bound installs/launch sandbox policy
 *  - developer        theme/plugin listings, review lifecycle,
 *                     hashed API keys (never a session auth path)
 *  - search           public + viewer-scoped search/suggest, owner-
 *                     only indexing with server-derived reputation
 *  - reputation       peer events (actor = session), moderator system
 *                     events/disputes, privacy-gated profiles
 *  - education routes tenant.institution/exam/attendance/fees/
 *                     admission.* gates + membership-derived roles
 *                     (admission applying is authenticated/own)
 *  - marketplace      shop/freelance/creator/portfolio/jobs/booking:
 *                     public published catalogs (redacted),
 *                     authenticated owner/party flows, platform
 *                     moderation vs money gates kept separate
 *                     (marketplace-wiring.js)
 *  - ai routes        public honest status (no provider/models by
 *                     default), authenticated complete/tutor/usage
 *                     charged to the session account, budget grants
 *                     platform.system.configure (ai-earning-wiring.js)
 *  - files/audit/     tenant-bound files (host byte/scan ports,
 *    domains/language honest 503s when absent), audit reads/export
 *                     (no HTTP append), slug/custom-domain lifecycle
 *                     (pending_dns/ssl pending without providers),
 *                     language SRS/drills with events relayed to
 *                     the tenant audit chain (infra-wiring.js)
 *  - earning routes   public redacted catalog/reviews, authenticated
 *                     seller/buyer flows, moderation vs payout vs
 *                     refund gates separate; payment confirmation
 *                     is never an HTTP route (host calls the service
 *                     after a verified gateway webhook)
 *  - growth routes    sso OAuth+PKCE (client-credential token
 *                     endpoint, Bearer userinfo), ads owner/ops
 *                     split + public serving, automation +
 *                     analytics tenant.integration.manage-bound
 *                     (growth-wiring.js)
 * plus the built-in session routes (GET /auth/me, /auth/csrf).
 * createApp() alone keeps the honest auth stub; `node server.js`
 * runs this wired app.
 *
 * Session -> tenant context (session design 2.7): a login starts
 * with NO tenant context. Creating a tenant or
 * POST /api/v1/tenants/context binds the tenant onto the session
 * RECORD itself (identity repository setSessionTenant; never a
 * header or body value, and no process-local map — a restart or a
 * second instance keeps the binding wherever the session store is
 * durable). The verifier revalidates membership + tenant status on
 * EVERY request; a binding that no longer validates is cleared from
 * the record and that request proceeds contextless, so
 * removal/suspension takes effect on the session's next request.
 * Logout, session revoke, closure and recovery revoke the session,
 * so its binding dies with the record. Dotted tenant.* gates check
 * the bound tenant: acting in another tenant requires switching
 * context first, even for its owner.
 *
 * Membership <-> RBAC: tenant membership is the authority for system
 * tenant roles. Create/invite-accept/change-role/remove mirror into
 * RBAC via rbac.syncTenantMembership, and the RBAC HTTP routes
 * refuse direct
 * assignment/revocation of tenant system roles, so the two can never
 * diverge through the API. Custom roles are assigned via RBAC routes,
 * to tenant members only.
 *
 * Declared route rate limits: identity routes declare per-route
 * buckets (ip/email/account/token); the wrapping below enforces them
 * on top of the server's global+auth IP buckets, answering a generic
 * 429 that does not say which bucket tripped. Token buckets key on a
 * SHA-256 of the token, never the raw value. Login/recovery declare
 * an IP bucket only — no email bucket, which would punish the
 * mailbox owner (login design 2.2).
 *
 * Login session fixation (login design 2.6): a session cookie
 * presented with a successful login is revoked server-side before
 * the answer returns; if that revoke fails the login errors instead
 * of claiming success. Login audit (2.5): identity's onLoginEvent
 * hook is bound to the audit module only when the caller injects
 * auditDeps { service, tenantId } — the audit log is per-tenant and
 * a login has no tenant context, so the default wiring records no
 * login audit and app.loginAudit states that plainly.
 *
 * Persistence honesty: defaults are the modules' in-memory adapters —
 * a restart loses accounts, tenants and assignments. Readiness says
 * so (persistence check fails, /health/ready 503) until the caller
 * injects durable repositories/store and declares persistent: true.
 * The tenant-context binding lives on the session record (2.7), so
 * it is exactly as durable as the identity repository — in the
 * default in-memory mode a restart loses sessions and bindings
 * together, never one without the other.
 *
 * Wave 17 Dev1 — database mode: createWiredApp({ database: { env } })
 * (server.js passes process.env, so DATABASE_URL turns it on) wires
 * PostgreSQL via postgres-wiring.js: identity+tenant become truly
 * durable (async SQL repositories), 26 modules hydrate a boot
 * snapshot, and the 11 tenant-scoped modules merged-hydrate every
 * tenant into their single wired service (Wave 19 Dev3). All 37
 * snapshot/tenant modules write through (Wave 18 + Wave 19
 * batches); none is left purely in-memory. Readiness gains a live
 * `database` SELECT 1
 * check and persistence reports "postgres-partial" with the exact
 * module lists, ok:false — DATABASE_URL alone never makes readiness
 * green. A configured-but-unreachable DB aborts boot; there is no
 * silent in-memory fallback. app.close() closes the pool.
 *
 * Wave 19 Dev5 — mail: createWiredApp({ mail: { env } }) (server.js
 * passes process.env) builds the notifications module's real mail
 * provider (SMTP/Resend from MAIL_* env, mail-wiring.js) and wires
 * ONE provider into both identity (verification/recovery/existing-
 * account mailer — register stops answering not_configured) and
 * notifications (email channel for host enqueues; HTTP enqueue stays
 * in_app-only). A queue worker drains identity mail jobs and the
 * notifications queue; app.close() stops it. Readiness gains a
 * `mail` check that is ok ONLY after proof (a provider acceptance
 * or SMTP verify probe) — configured-but-unverified and
 * not_configured both fail it honestly. Caller-injected
 * identityDeps.mailer / notifications email provider always win.
 * No mail option: previous behaviour exactly (no mailer, no check).
 *
 * Steps 21-25 / 31-35 / 36-40 (steps-0021-0040-wiring.js): the
 * password-recovery layer replaces the identity core's recovery
 * handlers (same two public routes, same declared rate limits, plus
 * the mail-flood guard, reuse refusal and one atomic completion);
 * the permission matrix mounts its guarded grid/export/cell routes,
 * the old GET /rbac/matrix now requires platform.rbac.read without a
 * tenantId, and the effective-permission cache backs the dotted
 * checker; tenant creation runs through the creation layer
 * (POST /api/v1/tenants requires an idempotency key, header or body,
 * and answers the tenant view plus the creation result; replay is
 * 200, fresh creation 201) with creation-status and slug-check
 * routes mounted before GET /tenants/:id. Database mode uses the
 * PostgreSQL adapters (identity migration 0008, tenant migration
 * 0006 must be applied); repository mode holds recovery history /
 * audit and creation records in this process and readiness says so
 * through the persistence check.
 *
 * Steps 16-20 passkey (passkey-wiring.js): the six WebAuthn routes
 * mount on the identity module. Config comes from
 * WEBAUTHN_RP_ID/WEBAUTHN_RP_NAME/WEBAUTHN_ORIGINS (passkey: { env },
 * server.js passes process.env) or identityDeps.passkey
 * { config | env | repo | onPasskeyEvent }; absent config answers
 * an honest 503 MODULE_DISABLED (reason not_configured), partial
 * config aborts boot. Configured RP origins join the CORS
 * allowlist and the public login routes re-check Origin exactly.
 * A proven assertion issues its session through identity's
 * existing issueSession path (issueSessionForVerifiedAccount);
 * database mode stores credentials/challenges in PostgreSQL
 * (identity migration 0007), otherwise in memory, and readiness
 * persistence says which. Real device/browser WebAuthn and a real
 * RP domain are not proven here.
 *
 * Steps 91-115 (wiring-steps-0091-0095 / 0096-0100 / 0101-0105 /
 * 0111-0115): wallet ledger history/reversal and balance reads mount
 * on the SAME WalletService money-wiring created (never a second
 * store); billing plans mount beside billing with
 * platform.billing.plan.manage (platform_super_admin only in the
 * catalog), resolvers from RBAC + tenant membership + the tenant
 * record's kind, paymentAvailable false and no usage port (no real
 * merchant, no real usage counts — honest 503s, never invented);
 * the payment adapter mounts beside payments with invoicePort bound
 * to the existing billing invoices (amount/currency/tenant/payer
 * from the server record) and NO merchant registered (checkout
 * 503 PROVIDER_NOT_CONFIGURED, no attempt) and no ledgerPort /
 * markPaid (the wallet has no generic double-entry host method and
 * billing has no mark-paid method, so a verified payment would
 * honestly stay settlement_pending). Steps 106-110 invoices mount
 * as ONE unified surface (money-wiring mountInvoiceReads: false):
 * list/detail merge the legacy billing invoices with the new
 * module's, pay/pdf are the new module's with unbound ports
 * answering honest 503s; app.js carries the {status, headers,
 * bodyBytes} binary answer path for the PDF route. Routes register
 * under the existing wallet / balance / billing / payments module
 * names (balance is a real discovered module; no phantom catalog
 * entries).
 *
 * Steps 116-140 (wiring-steps-0116-0120 / 0121-0125 / 0126-0130 /
 * 0131-0135 / 0136-0140): webhook verification mounts raw-body
 * (app.js route.rawBody, signature-verified only) with attemptPort
 * bound to the SAME payment-adapter attempt store and no provider
 * registered (merchant 0; settlement ports unbound ->
 * settlement_pending, never fake-paid); refunds bind invoicePort to
 * the legacy billing invoices, no merchant adapter (approved refunds
 * park approved_awaiting_provider); payouts mount with the single
 * hold path = this module's reservation and ledger/destination ports
 * honestly unbound (binding wallet entries would double-hold against
 * wallet requestPayout); tax rules mount with no seeded rule and no
 * tenant-profile port (preview honest 503, no invented rate); search
 * core mounts beside legacy search with no sourcePort (reindex honest
 * 503, index fed host-side only). Routes register under the existing
 * payments / billing / search module names.
 *
 * Steps 141-165 (wiring-steps-0141-0145 / 0146-0150 / 0151-0155 /
 * 0156-0160 / 0161-0165): the category rate-limit layer is the one
 * authority for login subject/IP and search/upload/payment/general
 * user/tenant/IP, replacing the server auth-strict and declared
 * login IP buckets on the paths it covers (aggregate global/account
 * ceilings and the sso/webhook/slug/invite strict buckets remain);
 * observability mounts with real api/database/mail/backup/rate-limit
 * probes and request/error/latency feeds, notify/audit ports unbound
 * (not_configured, never claimed sent); backup mounts with source/
 * storage/key ports honestly unbound (run 503 + recorded failure +
 * observability alert, no download/delete route, no scheduler by
 * default); restore drills mount with backupPort bound to the real
 * backup service (manifest counts/migration version still missing,
 * so a verified backup stops at BACKUP_MANIFEST_INCOMPLETE) and no
 * restore environment (503, no fabricated report); the error
 * catalog mounts read-only and enriches every catalog-known API
 * error envelope in server/errors.js. Routes register under the
 * platform / observability / backup module names.
 *
 * Steps 166-190 (wiring-steps-0166-0170 / 0171-0175 / 0176-0180 /
 * 0181-0185 / 0186-0190): accessibility report mounts read-only
 * under design (platform_admin all tenants, tenant owner/admin own
 * tenant, host-only registration/checks, no_data until real screens
 * register); the API-contract registry mounts under platform with
 * its published document at /developer/api-contract/openapi.json
 * (the live ops route-table document keeps /api/v1/openapi.json;
 * writer is admin-only live, QA test results come from platform_ops
 * staff, self-registered developers gain nothing); the data-model
 * registry mounts read-only with migration status bound live to the
 * migrations service; migrations + rollback share one role-scoped
 * status route (admin sees both sections, QA/auditor rollback only),
 * no apply/execute shortcut exists, backup ports bind to the real
 * backup service, and runner/drill/executor/approval/audit ports
 * stay honestly unbound until the host injects them. Routes
 * register under the design / platform module names.
 *
 * Steps 191-215 (wiring-steps-0191-0195 / 0196-0200 / 0201-0205 /
 * 0206-0210 / 0211-0215): the central kill switch mounts with no
 * seeded flag and no audit port (a global change has no tenant
 * audit chain; change answers honest 503 until the host binds
 * one, security checks have no switch at all); secret protection
 * mounts status/rotate with no declared secret and no vault
 * (specific *_NOT_CONFIGURED 503s, values never accepted or
 * shown); identity verification retires the identity core's stub
 * submit route onto the document/decision handler, accountPort
 * bound to the real identity service and auditPort to the real
 * per-tenant audit chain, KYC/file ports unbound (provider-check
 * honest 503, approval human-only); institution onboarding mounts
 * the wizard beside the existing institution routes with
 * subdomain availability bound to real tenant slugs + reserved
 * names, EIIN verification unbound (unverified claim, public read
 * 404 until ops-approved publication; no tenant/DNS provisioning
 * claimed); classes mount under the new academic module with
 * membership-derived roles and auditSink bound to the tenant
 * audit chain (onboarding institution_classes stay a separate
 * record until provisioning joins them). Routes register under
 * the platform / identity / institution / academic module names.
 *
 * Steps 216-240 (wiring-steps-0216-0240.js): sections, subjects,
 * teacher invitations, website draft and routine mount 88
 * operations under the existing academic / institution /
 * site-builder names (catalog stays 46). Membership-derived roles
 * as in classes (manager->staff, member->student, viewer->
 * guardian; narrow teacher view unbound, stated); guardian
 * childIds and routine class/section ids derive from real
 * class/section membership. Audit sinks bind to the tenant audit
 * chain; class/subject/assignment/subject-duty ports bind to the
 * real classes/subjects stores. Invitee accept/decline/mine are
 * authenticated with the tenant taken from the invitation record
 * and role forced to invitee; notifier/institutionDirectory/
 * accountDirectory stay unbound by default (mail honestly
 * not_sent_no_provider, email-invite acceptance blocked until the
 * host binds an account directory). Website publish review is
 * platform.tenant.review ops-only, public read serves only an
 * ops-approved snapshot.
 *
 * Steps 241-265 (wiring-steps-0241-0265.js): academic attendance,
 * notice and institution exam mount 35 operations under academic /
 * communication (real new discovered module, catalog 46 -> 47) /
 * exam; admission's 5 and fees' 8 new operations mount through
 * education-wiring on the shared services (discount routes open
 * only with their write-through list + collection). Net router
 * 1245 -> 1293; old top-level attendance (/attendance) and online
 * exam (/exam) keep distinct scopes, nothing retired. A manager
 * with real teacher proof (class/section/subject assignment) acts
 * as teacher for these topics; class/section/child ids derive
 * from membership. Audit sinks bind to the tenant audit chain;
 * attendance roster and notice audience checkers bind to real
 * class/section stores. Calendar and attachment checkers stay
 * unbound by default (closed days / attachment existence honestly
 * unchecked); guardian/notice delivery is outbox pending only.
 *
 * Steps 266-290 (wiring-steps-0266-0290.js): institution result and
 * question bank mount under exam, certificate and child safety are
 * real new discovered modules (catalog 47 -> 49), course catalog
 * mounts under learning — 84 operations, router 1293 -> 1377; old
 * online exam and learning-certificate scopes stay distinct,
 * nothing retired. Membership roles + teacher proof as in steps
 * 241-265; course actor maps admin->institution_admin and
 * student/guardian/staff->learner, age claims bind from the
 * child-safety store. Certificate verify is public (hashed caller
 * key, module rate limit). safety_officer and course_reviewer are
 * not bound to self-registered accounts (report review honestly
 * FORBIDDEN live until a staff grant exists); course entitlements,
 * marks pull, image/PDF/evidence storage and notification delivery
 * stay unbound by default (pending states, never fake success).
 *
 * Steps 291-315 (wiring-steps-0291-0315.js): lesson, book
 * catalog, learning progress, course assessment and language
 * learning mount 87 operations under learning/books/language
 * (catalog stays 49), router 1377 -> 1464; the two colliding
 * duplicate implementations (books/library, language/academy)
 * were retired out of the repo, one winner per topic by counted
 * tests + spec fit. Membership roles + teacher proof as in
 * steps 241-265; guardian child links are child-safety
 * verified-only in this cycle, age claims bind from the
 * child-safety store. Lesson enrollment access, progress
 * structure/enrollments and assessment course access bind to
 * the real course-catalog store (active enrollment only);
 * progress guardian/teacher scope binds to verified links /
 * class teacher membership. Book entitlements + file delivery,
 * lesson exercise/media, progress completion verifier and
 * language content/evidence/speech/SRS stay unbound by default
 * (pending_payment / blocked / unavailable, never fake success);
 * lesson/book reviewers are not bound to self-registered
 * accounts.
 *
 * Steps 316-340 (wiring-steps-0316-0340.js): practice, mistake
 * notebook, streak, AI teacher and guardian link mount 34
 * operations under learning/guardian (catalog stays 49),
 * router 1464 -> 1498; the colliding duplicate
 * safety/parent-link was retired out of the repo, one winner
 * per topic by counted tests + spec fit. Membership roles +
 * teacher proof as in steps 241-265; guardian child links are
 * verified-only (child-safety verified plus active
 * guardian-link links), age claims bind from the child-safety
 * store (unknown age never invented). Mistake attempts bind
 * to the real practice-answer and released assessment-answer
 * stores; streak activity verification binds to the real
 * practice/assessment/mistake-review stores; practice
 * guardian/roster, mistake/streak guardian/teacher scope bind
 * to verified links / class teacher membership. Practice
 * question source + written grader, streak learner profiles,
 * AI provider + lesson source + exam state and guardian
 * evidence stay unbound by default (honest 503 / pending /
 * declared default, never fake success or canned AI answers);
 * safety_officer is not bound to self-registered accounts.
 *
 * Steps 341-365 (wiring-steps-0341-0365.js): teacher dashboard,
 * student dashboard, institution dashboard, mobile learning and
 * empty states mount 22 operations under dashboard/learning/ui/
 * admin (catalog stays 49), router 1498 -> 1520; all five teams
 * finished with no collision (module tests 131/131). Membership
 * roles + teacher proof as in steps 241-265; guardian child
 * links are verified-only (child-safety verified plus active
 * guardian-link links); ops read-all is not bound over tenant
 * routes. Dashboard ports bind to the real class/subject/
 * course-catalog/streak/mistake/language/result/admission
 * stores — every number counted from recorded rows, small-group
 * suppression (k=5) kept inside the modules, blocked sections
 * carry null, never a fabricated zero. Teacher upcoming/widgets,
 * mobile progress recorder / device registry / push and
 * empty-state list facts stay unbound by default (honest
 * blocked/pending/503 or declared default, never fake success;
 * a client completion claim is never recorded as completion).
 *
 * Steps 366-390 (wiring-steps-0366-0390.js): bilingual,
 * offline draft, progress report, digital shop and product
 * catalog mount 49 operations under platform/learning/shop
 * (catalog stays 49), router 1520 -> 1569; all five teams
 * finished with no collision (module tests 149/149).
 * Membership roles + teacher proof as in steps 241-265;
 * guardian child links are verified-only (child-safety
 * verified plus active guardian-link links), age claims bind
 * from the child-safety store; ops read-all is not bound over
 * tenant routes. Digital-shop reviewer names map per request
 * from real tenant grants (tenant.content.moderate /
 * tenant.audit.read; no new RBAC code, self-review refused in
 * the module); product_reviewer is not bound to
 * self-registered accounts (non-owner institution_admin/
 * owner reviews). Progress-report sources bind to the real
 * course-catalog/assessment/mistake-notebook/class stores and
 * its audit, like product catalog's, to the tenant audit
 * chain. Bilingual preference durability, offline-draft
 * encryption at rest, digital-shop payment/entitlement,
 * progress-report file export and product entitlement/file
 * delivery stay unbound by default (preferenceDurable:false,
 * encryptionAtRest:false, pending_payment, honest 503 —
 * never fake success, a granted entitlement or an invented
 * file link).
 *
 * Steps 391-415 (wiring-steps-0391-0415.js): checkout, order,
 * refund flow, creator profile and publishing mount 88
 * operations under shop/creator (catalog stays 49), router
 * 1569 -> 1657; all five teams finished with no collision
 * (module tests 153/153). Membership roles + teacher proof as
 * in steps 241-265; age claims bind from the child-safety
 * store; ops read-all is not bound over tenant routes.
 * Checkout catalog binds to the real product-catalog store
 * and its audit, like order/creator-profile/publishing
 * audits, to the tenant audit chain; creator-profile works
 * bind to published publications and completed-order count
 * to fulfilled orders. Refund grant names map per request
 * from real tenant grants (tenant.content.moderate /
 * tenant.audit.read; no new RBAC code, four-eyes inside the
 * module); publication_reviewer is not bound to
 * self-registered accounts (non-owner institution_admin/
 * owner reviews). Order creation is host-checkout-internal —
 * no user role maps to the module's checkout/system creator
 * roles, so a buyer can never claim a payment into
 * existence. Checkout payment/entitlements, order payment/
 * entitlement/refund/export, refund order/provider/ledger/
 * entitlement (no refund policy version exists in the order
 * store, none is invented), creator-profile reviews/
 * verification and publishing entitlements/file delivery
 * stay unbound by default (pending_payment, honest 503 —
 * never fake success, a granted entitlement, a fabricated
 * rating/badge or an invented file link).
 *
 * Steps 416-440 (wiring-steps-0416-0440.js): earning ledger,
 * creator payout, review, freelance work and proposal mount
 * 100 operations under earning/creator/freelance (catalog
 * stays 49), router 1657 -> 1757; all five teams finished
 * with no collision (module tests 160/160). Membership roles
 * + teacher proof as in steps 241-265; age claims bind from
 * the child-safety store; ops read-all is not bound over
 * tenant routes. Earning-ledger internal posting
 * (ledger_system) and ops adjustments, and review
 * purchase-refunded (system), refuse every user — money is
 * never posted or adjusted by a user claim; review_moderator
 * is not bound to self-registered accounts. Payout
 * institution_admin/owner act as ops inside their tenant
 * and the owner moderates others' jobs, per each module's
 * own table (four-eyes/self-moderation rules stay inside).
 * Audits bind to the tenant audit chain; proposal jobPort
 * binds to the freelance-work store, freelance proposal
 * stats count live proposals through the proposal service,
 * and the creator-profile review summary counts published
 * review rows. Creator-payout KYC/ledger/provider, review
 * purchase-verification/reputation, freelance payment-
 * verification/escrow/completion/consent and proposal
 * escrow/reputation/portfolio stay unbound by default
 * (honest 503, balance null-unknown, aggregate average
 * null — never fake success, a paid payout, an escrow hold
 * or an invented rating). Freelance work + proposal
 * register after the marketplace modules so
 * GET /api/v1/jobs/:id never shadows the jobs literals.
 *
 * Steps 441-465 (wiring-steps-0441-0465.js): escrow status,
 * dispute, reputation link, portfolio items and personal
 * project mount 96 operations under freelance/reputation/
 * portfolio (catalog stays 49), router 1757 -> 1853; all
 * five teams finished with no collision (module tests
 * 139/139). The reputation-link ingest spec collides with
 * the live reputation-core POST /api/v1/reputation/events,
 * so it mounts at POST /api/v1/reputation/link/events and
 * the live route stays intact; portfolio-reports mounts
 * under portfolio-item-reports (OpenAPI operationId
 * collision with live portfolio/reports). Membership roles
 * re-read per
 * request; ops read-all is not bound over tenant routes and
 * no tenant user is escrow/dispute ops, a mediator/decider,
 * a reputation moderator/ingestor or a portfolio moderator
 * (actorRole member, isModerator/isOps false until a real
 * staff grant exists). Reputation-link audit binds to the
 * tenant audit chain and its slugPort to published creator
 * profiles; portfolio creation carries the actor's recorded
 * creator slug only; personal-project shares check real
 * tenant membership. Escrow contract/provider, dispute
 * contract/escrow/scan, reputation source verification,
 * portfolio file/verified-work and personal-project file
 * scanning stay unbound by default (honest 503, score null,
 * badge null, attachment unverified_no_port — never fake
 * success, held/paid money or an invented rating).
 *
 * Steps 466-490 (wiring-steps-0466-0490.js): affiliate,
 * coupon, bundle, community group and forum mount 87
 * operations under earning/shop/community (catalog stays
 * 49), router 1853 -> 1940; all five teams finished with
 * no collision (module tests 131/131). The community-group
 * spec paths collide with the live community module's
 * /api/v1/community/groups... routes, so that surface
 * mounts under /api/v1/community/member-groups and the
 * live routes stay intact. Membership roles re-read per
 * request; no tenant user is affiliate ops, a platform
 * coupon creator, a forum moderator or a community
 * moderator by claim. The bundle module's proposed
 * internal codes ride existing catalog gates only
 * (shop.audit.read -> tenant.audit.read,
 * shop.bundle.dispute.resolve and
 * shop.bundle.entitlement.moderate ->
 * tenant.content.moderate, re-read per request); no new
 * RBAC code was created. Coupon audit binds to the tenant
 * audit chain. Affiliate catalog/sale/refund/identity-
 * risk, coupon catalog/order/ledger, bundle catalog/
 * consent/payment/entitlement/refund/notify and verified-
 * adult sources for community group/forum stay unbound by
 * default (honest 503 CATALOG_UNAVAILABLE /
 * SALE_UNVERIFIED / ORDER_UNAVAILABLE /
 * CATALOG_PORT_UNBOUND, honest 403 ADULT_ONLY /
 * AGE_RESTRICTED, counted-empty lists — never fake
 * success, commission, discount redemption, entitlement
 * or adult verification).
 *
 * Steps 491-515 (wiring-steps-0491-0515.js): chat core,
 * moderation, report system, search quality and fraud
 * prevention mount 77 operations under chat/community/
 * search/platform (catalog stays 49), router 1940 ->
 * 2017; all five teams finished with no collision
 * (module tests 143/143). Moderation and the report
 * system both claim POST /api/reports, so moderation
 * filing mounts under /api/v1/moderation/reports... and
 * the report system keeps /api/v1/reports.... Membership
 * and child-safety age band re-read per request; unknown
 * age is never proven adult. Moderator grant absent =
 * denied: no tenant user is a chat/moderation moderator,
 * report reviewer, search platform admin or fraud
 * internal/reviewer/platform admin by claim. Fraud audit
 * binds to the tenant audit chain, fail-closed. Chat
 * context/delivery/notification/file, moderation content/
 * effect/reputation/notify, report resolver/executor/
 * notifier/evidence and search source ports stay unbound
 * by default (honest 503 CONTEXT_REQUIRED /
 * CONTENT_PORT_NOT_CONNECTED / TARGET_UNVERIFIABLE /
 * NOT_CONNECTED, counted-empty lists — never fake
 * delivery, hiding, enforcement or search results).
 *
 * Steps 516-540 (wiring-steps-0516-0540.js): ads
 * structure, analytics core, multi-vendor, membership
 * and online booking mount 89 operations under
 * ads/analytics/shop/billing/booking (catalog stays
 * 49), router 2017 -> 2106; all five teams finished
 * with no collision (module tests 160/160). The live
 * ads surface already owns campaigns submit/pause/
 * report and live analytics owns POST events, so those
 * families mount under /api/v1/ads-structure/... and
 * /api/v1/analytics-core/... with live surfaces intact.
 * Membership and child-safety age band re-read per
 * request; unknown age is never proven adult, so no ad
 * is served to an unproven audience. Staff grant absent
 * = denied: no tenant user is an ads reviewer/platform
 * admin, analytics internal/director/super admin,
 * marketplace admin/internal service, membership
 * platform admin/billing manager or booking platform
 * admin by claim. Ads/analytics/multi-vendor audits
 * bind to the tenant audit chain, fail-closed. Ads
 * payment/bot signal, analytics producers/scope source,
 * multi-vendor order/refund/payout, membership
 * payment/refund and booking payment/refund ports stay
 * unbound by default (honest 503 PAYMENT_NOT_BOUND /
 * PAYOUT_UNAVAILABLE / PAYMENT_PORT_UNBOUND, counted-
 * empty lists and ledgers — never fake funding, payout,
 * entitlement, confirmation or audience).
 *
 * Steps 541-565 (wiring-steps-0541-0565.js): podcast,
 * online event, theme structure, plugin sandbox and SDK
 * mount 97 operations under creator/booking/developer
 * (catalog stays 49), router 2106 -> 2203; all five
 * teams finished with no collision (module tests
 * 124/124, exact and parameter-pattern route overlap
 * counted zero, spec paths kept under /api/v1).
 * Membership and child-safety age band re-read per
 * request; unknown age is never proven adult. Staff
 * grant absent = denied: no tenant user is a podcast
 * platform admin/content manager, online-event platform
 * admin, theme/plugin reviewer, security operator or
 * super admin, or SDK docs maintainer/reviewer/super
 * admin by claim — submitted themes/plugins never
 * self-publish. No module here exposes an audit sink
 * port, so audits stay internal append-only
 * (auditChain false, honestly declared). Podcast file/
 * stream/entitlement, online-event payment/refund,
 * theme entitlement, plugin handler/host-API and SDK
 * site/content/capability ports stay unbound by default
 * (honest 503 / HANDLER_UNBOUND / PORT_UNBOUND,
 * counted-empty lists — never fake upload, playback,
 * confirmation, entitlement or invocation).
 *
 * Steps 566-590 (wiring-steps-0566-0590.js): CLI,
 * submission, review queue, directory and versioning
 * mount 90 operations under developer (catalog stays
 * 49), router 2203 -> 2293; all five teams finished
 * with no collision in their own files (module tests
 * 138/138, live-surface exact and parameter-pattern
 * route overlap counted zero). One internal collision
 * was counted and resolved by prefixing the new
 * family: submission and review queue both claim the
 * submissions withdraw path, so the review-queue
 * feedback family mounts under developer/review-queue/
 * submissions and the submission surface keeps its
 * canonical path. Membership and child-safety age band
 * re-read per request; unknown age is never proven
 * adult. Staff grant absent = denied: no tenant user
 * is a CLI/submission/review-queue/versioning reviewer,
 * security operator, directory manager or super admin
 * by claim — the review-queue reviewer grant port
 * stays unbound, directory sync is admin-only and
 * denied, the submission copy-hold release is
 * staff-only and denied, and versioning approval is
 * not-own and staff-only. No module here exposes an
 * audit sink port, so audits stay internal append-only
 * (auditChain false, honestly declared). CLI submit/
 * preview, submission package, review notification,
 * directory entitlement/install and versioning
 * signing/registry ports stay unbound by default
 * (honest 503 PORT_UNBOUND / PACKAGE_PORT_UNBOUND,
 * notification not_sent, entitlement pending, install
 * unavailable, published versions unsigned — never
 * fake upload, submission, notice, ownership or
 * signature).
 *
 * Steps 591-615 (wiring-steps-0591-0615.js): rollback,
 * revenue share, mini-app structure, mini-app
 * permissions and mini-app market mount 81 operations
 * under developer (catalog stays 49), router 2293 ->
 * 2374; all five teams finished with no collision in
 * their own files (module tests 143/143, live-surface
 * exact and parameter-pattern route overlap counted
 * zero). Two internal collisions were counted and
 * resolved by prefixing the newer family: structure
 * and permissions both claim the developer mini-apps
 * create path, and the structure slug pattern would
 * capture the permissions installations list, so the
 * permissions developer family mounts under developer/
 * mini-app-permissions/mini-apps and its installations
 * family under mini-apps/permissions/installations.
 * Membership and child-safety age band re-read per
 * request; the market receives child/teen/adult/
 * unknown and unknown age is never proven adult.
 * Staff grant absent = denied: no tenant user is a
 * rollback/mini-app reviewer, revenue finance manager,
 * security operator, market manager or super admin by
 * claim — revenue rule/sale/refund/payout processing,
 * mini-app review and market sync all refuse tenant
 * users, so nothing self-approves, self-publishes or
 * self-lists. No module here exposes an audit sink
 * port, so audits stay internal append-only
 * (auditChain false, honestly declared). Rollback
 * deployment, revenue sale/refund/payout, mini-app
 * runtime, permissions handler/host-API and market
 * entitlement/install/verification ports stay unbound
 * by default (honest 503 PORT_UNBOUND /
 * RUNTIME_UNBOUND / HANDLER_UNBOUND / INSTALL_UNBOUND,
 * entitlement pending, ratings unavailable — never
 * fake rollback, earnings, paid, launch, call,
 * ownership or install; the rollback safety path
 * itself stays reachable).
 *
 * Steps 616-640 (wiring-steps-0616-0640.js): api key,
 * webhook delivery, AI gateway, model routing and
 * cost ceiling mount 69 operations under developer
 * (catalog stays 49), router 2374 -> 2443; all five
 * teams finished with no collision in their own files
 * (module tests 158/158). Three exact collisions with
 * the live surface were counted: the older developer
 * api-keys surface already owns POST/GET
 * /developer/api-keys and DELETE
 * /developer/api-keys/:id, so the newer api-key
 * tenant family mounts under developer/api-key/
 * api-keys and the older surface keeps its canonical
 * paths. Membership and child-safety age band/class
 * re-read per request; the AI subject receives
 * adult/minor/unknown and routing child/teen/adult/
 * unknown, and unknown age is never proven adult, so
 * adult-only AI tasks and non-child-safe models stay
 * closed. Staff grant absent = denied: no tenant user
 * is a security operator, safety reviewer, cost
 * manager, system actor or super admin by claim —
 * audit/stats, webhook event emission, routing model/
 * rule writes and cost cap proposal/approval all
 * refuse tenant users. No module here exposes an
 * audit sink port, so audits stay internal append-only
 * (auditChain false, honestly declared). Live-key
 * approval, webhook transport/DNS/sealer, AI provider
 * and model catalog, routing provider health and cost
 * provider-usage echo ports stay unbound by default
 * (test keys work, live key honest 503 PORT_UNBOUND,
 * webhook test pending and never delivered, AI honest
 * 503 PROVIDER_UNBOUND with no canned answer, routing
 * health unknown and NO_ROUTE without a registered
 * model/rule, cost reservation fail-closed and no
 * fake spend without a provider echo).
 *
 * Steps 641-665 (wiring-steps-0641-0665.js): prompt
 * safety, AI assistant, automation market, SSO
 * provider and hosting structure mount 93 operations
 * under developer/identity (catalog stays 49), router
 * 2443 -> 2536; all five teams finished with no
 * collision in their own files (module tests 157/157).
 * Exact and parameter-pattern collisions against the
 * live surface and internally were counted zero, so no
 * family needed a prefix; SSO /oauth and /.well-known
 * spec paths translate under /api/v1. Membership and
 * child-safety age band/class re-read per request;
 * prompt/assistant subjects and the SSO actor receive
 * adult/minor/unknown and the automation market
 * child/teen/adult/unknown, and unknown age is never
 * proven adult, so contact info stays blocked,
 * adult-only assistants and SSO client registration
 * and email/phone/offline_access scopes stay closed,
 * and the market shows everyone-rated templates only.
 * Staff grant absent = denied: no tenant user is a
 * safety reviewer, market manager, security operator,
 * hosting reviewer or super admin by claim — policy
 * writes, appeal decisions, automation sync/withdraw/
 * report work and audit/stats all refuse tenant users.
 * No module here exposes an audit sink port, so audits
 * stay internal append-only (auditChain false,
 * honestly declared). Classifier, AI provider and tool
 * executor, automation entitlement/install/runtime/
 * verifier, SSO signer and profile resolver, and
 * hosting domain/SSL ports stay unbound by default
 * (guard rules_only, assistant honest 503
 * PROVIDER_UNBOUND with approved actions pending
 * execution, paid entitlement pending and install/run
 * honest 503, idToken honestly null with opaque tokens
 * and sub-only userinfo, domains pending_verification
 * and SSL pending with live:false everywhere).
 *
 * Steps 666-690 (wiring-steps-0666-0690.js): developer
 * analytics, theme templates, plugin templates,
 * security scan and license verification mount 76
 * operations under developer (catalog stays 49),
 * router 2536 -> 2612; all five teams finished with no
 * collision in their own files (module tests 171/171).
 * Exact and parameter-pattern collisions against the
 * live surface and internally were counted zero, so no
 * family needed a prefix. Membership and child-safety
 * age band/class re-read per request; unknown age is
 * never proven adult. Privileged members develop on
 * the analytics/scan/license surfaces and are
 * path-derived theme/plugin developer or site owner
 * on the template surfaces; other members carry no
 * role here. Staff grant absent = denied: no tenant
 * user is an analytics reviewer, system actor,
 * reviewer, security reviewer/operator or super admin
 * by claim — event recording, review/yank, appeal
 * decisions, conflict work and audit/stats all refuse
 * tenant users. No module here exposes an audit sink
 * port, so audits stay internal append-only
 * (auditChain false, honestly declared). Analytics
 * source, theme entitlement/materialization, plugin
 * handler/host-API, scanner and license verification
 * ports stay unbound by default (sources unavailable
 * with null numbers and k>=5 suppression, paid theme
 * entitlement pending with live:false, invoke honest
 * HANDLER_UNBOUND, scan rules_only with no AV/CVE
 * claim and critical blocking publish, license
 * pending_verification with the gate closed).
 *
 * Steps 691-715 (wiring-steps-0691-0715.js): update
 * system, support forum, design system, color control
 * and mobile rules mount 104 operations under
 * developer (catalog stays 49), router 2612 -> 2716;
 * all five teams finished with no collision in their
 * own files (module tests 148/148). Exact and
 * parameter-pattern collisions against the live
 * surface and internally were counted zero, so no
 * family needed a prefix. Membership and child-safety
 * age band/class re-read per request; unknown age is
 * never proven adult, and the adult-only support
 * forum refuses unknown age outright. Privileged
 * members develop on the update/support/mobile
 * surfaces; owner/admin are tenant_admin on the
 * design/color surfaces and everyone else member
 * there. Staff grant absent = denied: no tenant user
 * is a reviewer, moderator or super admin by claim —
 * release approval, forum moderation, design version
 * work, palette/profile review and audit/stats all
 * refuse tenant users. No module here exposes an
 * audit sink port, so audits stay internal append-only
 * (auditChain false, honestly declared). Registry,
 * moderator-grant/search-index, design/color
 * materialization and mobile sync ports stay unbound
 * by default (unknown artifact known:false with null
 * answers and live:false delivery, moderator work
 * honest 503 in the module, NO_PUBLISHED_VERSION
 * until a version is published, brand assignment
 * pending_unbound with live:false, draft sync honest
 * 503 and deviceVerified false everywhere).
 *
 * Steps 716-740 (wiring-steps-0716-0740.js):
 * accessibility checks, mockup, QA strategy,
 * automated testing and regression mount 93
 * operations under developer (catalog stays 49),
 * router 2716 -> 2809; all five teams finished with
 * no collision in their own files (module tests
 * 162/162). Exact and parameter-pattern collisions
 * against the live surface and internally were
 * counted zero, so no family needed a prefix.
 * Membership and child-safety age band/class re-read
 * per request; unknown age is never proven adult.
 * Owner/admin are tenant_admin on the accessibility
 * surface and everyone else member there; privileged
 * members develop on the mockup/QA/testing/regression
 * surfaces, a plain member reads only approved
 * mockups and carries no QA/testing/regression role.
 * Staff grant absent = denied: no tenant user is a
 * reviewer, security reviewer, qa, qa_reviewer or
 * super admin by claim — waive, mockup review, plan
 * review/sign-off, defect verify/waive, quarantine,
 * baseline and audit/stats all refuse tenant users.
 * No module here exposes an audit sink port, so
 * audits stay internal append-only (auditChain
 * false, honestly declared). Device/screen-reader/
 * keyboard verification, image, execution and runner
 * ports stay unbound by default (staticOnly with
 * deviceVerified false, screenshot null and gate
 * closed unapproved, cases not_executed with honest
 * EXECUTION_UNBOUND, runs pending/not_run with null
 * or real-zero counts and every gate fail-closed).
 *
 * Steps 741-765 (wiring-steps-0741-0765.js): role
 * verification, defect list, release process,
 * incident handling and alerting mount 86 operations
 * under developer/platform (catalog stays 49),
 * router 2809 -> 2895; all five teams finished with
 * no collision in their own files (module tests
 * 164/164). Exact and parameter-pattern collisions
 * against the live surface and internally were
 * counted zero, so no family needed a prefix.
 * Membership and child-safety age band/class re-read
 * per request; unknown age is never proven adult.
 * Everyone is member on role verification (own grant
 * requests and own verify only); privileged members
 * develop on the defect/release surfaces, support on
 * incidents and operate alerts, a plain member
 * carries no role there. Staff grant absent =
 * denied: no tenant user is a super_admin, qa,
 * architect, reviewer, security reviewer, incident
 * commander, child-safety officer or ops manager by
 * claim — grant decisions, defect triage/verify/
 * waive, release approval, commander work,
 * child-safety clearance, postmortem approval, alert
 * rule writes and audit/stats all refuse tenant
 * users. No module here exposes an audit sink port,
 * so audits stay internal append-only (auditChain
 * false, honestly declared). Authority, verification,
 * evidence, notification and signal ports stay
 * unbound by default (verify always denies with
 * authority_unbound and evidenceVerified false,
 * verify-close honest VERIFICATION_UNBOUND in the
 * module with the publish gate fail-closed, delivery
 * declarative with live false, notifications
 * not_sent with the child-safety severity floor
 * held, health unknown with null values).
 *
 * Steps 766-790 (wiring-steps-0766-0790.js): cost
 * control, language RTL, currency, country payments
 * and legal pages mount 69 operations under platform
 * (catalog stays 49), router 2895 -> 2964; all five
 * teams finished with no collision in their own files
 * (module tests 170/170). Exact, parameter-pattern
 * and literal/parameter overlap collisions against
 * the live surface and internally were counted zero,
 * so no family needed a prefix. Membership and
 * child-safety age band/class re-read per request;
 * unknown age is never proven adult. Privileged
 * members operate cost control; owner/admin are
 * tenant_admin on language/currency/legal and
 * institution_admin on country payments; everyone
 * else is member (buyer on country payments) with no
 * cost role. Staff grant absent = denied: no tenant
 * user is an ops_manager, super_admin, translator,
 * reviewer, finance_manager or payments_manager by
 * claim — budget proposal/approval, translation
 * submit/review, locale status, quote list, country
 * method configuration, legal version work and
 * audit/stats all refuse tenant users. No module
 * here exposes an audit sink port, so audits stay
 * internal append-only (auditChain false, honestly
 * declared). Usage/notification/enforcement,
 * exchange-rate and provider/licence/KYC/age ports
 * stay unbound by default (spend unknown with null
 * amounts and nothing sent or applied, only bn/en
 * live with ar/ur/fa/he planned RTL, rates known
 * false with null rate quoteOnly, no country method
 * enabled and nothing paid, no legal page published
 * with legalAdvice and lawyerReviewProven false).
 *
 * Steps 791-815 (wiring-steps-0791-0815.js): support
 * desk, proof gate, pilot readiness, pricing test
 * and feedback collection mount 93 operations under
 * platform (catalog stays 49), router 2964 -> 3057;
 * all five teams finished with no collision in
 * their own files (module tests 126/126). Exact,
 * parameter-pattern and literal/parameter overlap
 * collisions against the live surface were counted
 * zero, so no family needed a prefix; internally
 * one literal/parameter overlap (feedback
 * items/mine against items/:id) is resolved by
 * literal-first mounting. Membership and
 * child-safety age band/class re-read per request;
 * unknown age is never proven adult, so pricing
 * distribution refuses unknown-age members.
 * Owner/admin are tenant_admin on support/proof/
 * feedback and read-only observer on pilot
 * readiness; everyone else is member (pilot_member
 * on pilot readiness, buyer-member on pricing).
 * Staff grant is never bound or minted from a
 * self-claimed identity = denied: no tenant user
 * is a super_admin, support_lead/agent, verifier,
 * qa, ops_staff, pricing_ops, finance_observer,
 * triage_ops or module_owner by claim — ticket
 * assignment/status, article writing, gate
 * check/pass, cohort creation/checklist/open,
 * experiment creation/decision/results, feedback
 * triage/queue and audit/stats all refuse tenant
 * users (proof-gate four-eyes cannot be
 * self-satisfied). No module here exposes an audit
 * sink port, so audits stay internal append-only
 * (auditChain false, honestly declared). Staff-
 * grant, notification, attachment-storage,
 * evidence-verifier, pilot-evidence, pricing-grant
 * and payment ports stay unbound by default
 * (notification not_sent, attachments not_stored
 * with download 503, evidence unverified and gate
 * fail-closed, readiness not_ready with
 * realPilotProven false and pilot 0, checkout
 * pending and never paid, feedback k=5 suppression
 * with rating null).
 *
 * Steps 816-840 (wiring-steps-0816-0840.js): load
 * test, security audit, privacy, data deletion and
 * data export mount 96 operations under platform
 * (catalog stays 49), router 3057 -> 3153; all five
 * teams finished with no collision in their own
 * files (module tests 128/128). Exact, parameter-
 * pattern and literal/parameter overlap collisions
 * against the live surface were counted zero, so no
 * family needed a prefix; internally one literal/
 * parameter overlap (privacy requests/queue against
 * requests/:id) is resolved by literal-first
 * mounting. Membership and child-safety age band/
 * class re-read per request; unknown age is never
 * proven adult, so privacy optional consent stays
 * blocked for child/unknown-age accounts and
 * legalAdvice stays false. Owner/admin are
 * tenant_admin on all five surfaces, everyone else
 * member. Staff grant is never bound or minted
 * from a self-claimed identity = denied: no tenant
 * user is a super_admin, qa, verifier, auditor,
 * privacy_ops, module_owner or ops_observer by
 * claim — capacity approval, audit scan/check/
 * finding/close, purpose/notice writing and request
 * queue/fulfil, deletion approval/execution and
 * export audit/stats all refuse tenant users. No
 * module here exposes an audit sink port, so audits
 * stay internal append-only (auditChain false,
 * honestly declared). Runner, scanner, identity/
 * fulfilment/notification, deletion-executor and
 * collector/storage/delivery ports stay unbound by
 * default (runs not_executed with capacity unknown,
 * automated checks unknown with secureClaim false,
 * identity unknown with nothing fulfilled/sent,
 * deletion pending and not_deleted, export pending
 * with download honest 503).
 *
 * Steps 841-865 (wiring-steps-0841-0865.js): data
 * import, document merge, document reconciliation,
 * content type, field builder and taxonomy mount 98
 * operations under platform (catalog stays 49),
 * router 3153 -> 3251; six modules, not five — the
 * document topic was first built as template+data
 * merge from a misread instruction, then the actual
 * chunk scope (code/screen/document reconciliation)
 * was built as a correction; both merge, the former
 * is the extra and the latter is the chunk scope
 * (module tests 160/160). Exact, parameter-pattern
 * and literal/parameter overlap collisions against
 * the live surface and inside the new surface were
 * counted zero, so no family needed a prefix.
 * Content-type DIGITAL_ONLY barrier removed before
 * merge (Midul, 2026-12-21: he sells no physical
 * goods himself, platform sellers can; e-commerce
 * physical + digital) — physical_product/inventory/
 * warehouse/restaurant_order/travel_booking/
 * marketplace_listing types allowed, social-feed
 * posts stay out of current scope, child-safety
 * rules unchanged, a type definition enables no
 * checkout/fulfilment. Membership and child-safety
 * age band/class re-read per request; unknown age
 * is never proven adult. Owner/admin are
 * tenant_admin on all six surfaces, everyone else
 * member (viewer on taxonomy). Staff grant is never
 * bound or minted from a self-claimed identity =
 * denied: no tenant user is an ops_observer,
 * super_admin, doc_keeper or qa by claim — import/
 * merge audit and stats, reconciliation verify/
 * reconcile/block/revoke and audit/stats, field-
 * builder and taxonomy audit/stats all refuse
 * tenant users, content type refuses staff roles
 * outright. No module here exposes an audit sink
 * port, so audits stay internal append-only
 * (auditChain false, honestly declared). Source/
 * storage, data/render/storage, truth, publish/
 * entitlement, owner-registry/file-validation and
 * content/index ports stay unbound by default
 * (import pending with nothing written, merge
 * pending with download honest 503, claims unknown/
 * unverified with nothing reconciled, entries
 * publish_pending with restricted values withheld,
 * fields draft with publish honest 503, assignments
 * and index unknown never confirmed).
 *
 * Steps 866-890 (wiring-steps-0866-0890.js): page
 * builder, form builder, template library, blog
 * and news mount 94 operations under platform
 * (catalog stays 49), router 3251 -> 3345 (module
 * tests 147/147). Exact, parameter-pattern and
 * literal/parameter overlap collisions against the
 * live surface and inside the new surface were
 * counted zero, so no family needed a prefix.
 * Membership and child-safety age band/class
 * re-read per request; unknown age is never proven
 * adult. Owner/admin are tenant_admin on all five
 * surfaces, everyone else viewer on page builder
 * and member on form builder, template library,
 * blog and news. Staff grant is never bound or
 * minted from a self-claimed identity = denied: no
 * tenant user is a super_admin or ops_observer by
 * claim — form-builder audit/stats and template-
 * library review/suspend/reinstate/review-queue/
 * audit/stats all refuse tenant users, page/blog/
 * news refuse staff roles outright (audit/stats
 * tenant_admin only, audit rows own-tenant only).
 * No module here exposes an audit sink port, so
 * audits stay internal append-only (auditChain
 * false, honestly declared). Publish/storage/
 * entitlement, submission-store/notification/file-
 * validation, entitlement/storage/asset-verify/
 * apply, publish/moderation/entitlement and news
 * publish ports stay unbound by default (pages,
 * posts and articles publish_pending and never
 * public, submissions pending with notification
 * not_sent, installs pending_entitlement/
 * pending_storage, human-approved comments
 * moderation_pending and invisible, news
 * readerCount null not_measured).
 *
 * Steps 891-915 (wiring-steps-0891-0915.js):
 * magazine, landing page, company site, gallery
 * and CV site mount 106 operations under platform
 * (catalog stays 49), router 3345 -> 3451 (module
 * tests 149/149). Exact, parameter-pattern and
 * literal/parameter overlap collisions against the
 * live surface and inside the new surface were
 * counted zero, so no family needed a prefix.
 * Membership and child-safety age band/class
 * re-read per request; unknown age is never proven
 * adult. Owner/admin are tenant_admin on magazine,
 * landing page, company site and gallery, everyone
 * else member on magazine/gallery and viewer on
 * landing/company; on CV site every member is
 * cv_owner of their own CV only. Staff grant is
 * never bound or minted from a self-claimed
 * identity = denied: no tenant user is staff,
 * super_admin, qa, verifier or CV moderator by
 * claim — magazine/landing/company/gallery refuse
 * staff roles outright (audit/stats tenant_admin
 * only, audit rows own-tenant only), CV audit/
 * stats/reinstate refuse everyone here. No module
 * here exposes an audit sink port, so audits stay
 * internal append-only (auditChain false, honestly
 * declared). Publish/entitlement, publish/lead/
 * entitlement, publish/domain/storage/contact,
 * storage/scan/variant and publish/export ports
 * stay unbound by default (issues/pages/sites/CVs
 * publish_pending and never public, leads not_sent
 * with conversionRate null, gallery items
 * pending_storage/pending_scan with mediaRef null,
 * CV export_pending, claims
 * self_declared_unverified, ageVerified false).
 *
 * Steps 916-940 (wiring-steps-0916-0940.js): job
 * board, directory, classified, review compare
 * and wiki docs mount 120 operations under
 * platform (catalog stays 49), router 3451 ->
 * 3571 (module tests 140/140, directory +1 for
 * the correction). Midul's correction applied at
 * merge: the directory's digital-only scope is
 * removed — physical businesses/shops list too
 * (website optional, consent/verification rules
 * unchanged); classified was already physical+
 * digital, job board onsite/hybrid/remote and
 * review items kind-free, wording corrected.
 * Exact/pattern/literal-parameter collisions
 * against the live surface counted zero; inside
 * exact/pattern zero, literal/parameter exactly
 * two (job-board mine paths), literal-first
 * mounting; no DELETE in this cycle. Membership
 * and child-safety age band/class re-read per
 * request; unknown age is never proven adult.
 * Owner/admin are employer (job board),
 * category_admin/listing_owner (directory) and
 * tenant_admin (classified, review compare, wiki
 * docs); everyone else applicant, listing_owner
 * and member respectively. Staff grant is never
 * bound or minted from a self-claimed identity =
 * denied: moderator/super_admin/qa/verifier are
 * never minted for tenant users, so job-board
 * and directory review queues and directory
 * audit/stats refuse tenant users; audit rows
 * and stats are own-tenant only in all five
 * (job-board moderator leak fixed at merge). No
 * module here exposes an audit sink port, so
 * audits stay internal append-only (auditChain
 * false, honestly declared). Verification/
 * publish/application/cv, directory verification,
 * moderation/payment, purchase/moderation/
 * entitlement and wiki publish ports stay unbound
 * by default (employers pending, postings and
 * wiki pages publish_pending and never public,
 * application notification not_sent, listings
 * unverified, ads pending_moderation with featured
 * pending_payment and paid false, review proof
 * unverified and approved reviews
 * moderation_pending).
 *
 * Steps 941-965 (wiring-steps-0941-0965.js):
 * helpdesk, crm-light, auction, nonprofit
 * donation and saas product page mount 115
 * operations under platform (catalog stays 49),
 * router 3571 -> 3686 (module tests 139/139).
 * Auction is physical + digital (no digital-only
 * bar); saas price is billing-verified only.
 * Exact/pattern/literal-parameter collisions
 * against the live surface and inside counted
 * zero; no DELETE in this cycle. Membership and
 * child-safety age band/class re-read per
 * request; unknown age is never proven adult.
 * Owner/admin are queue_admin (helpdesk, staff/
 * teacher agent, everyone else member), team_lead
 * (crm-light, staff/teacher sales_member,
 * everyone else observer), tenant_admin (auction,
 * nonprofit donation; everyone else member) and
 * tenant_admin (saas page, everyone else viewer).
 * Staff grant is never bound or minted from a
 * self-claimed identity = denied:
 * super_admin/staff/qa/verifier are never minted
 * for tenant users, so crm-light audit/stats
 * refuse tenant users; audit rows and stats are
 * own-tenant only in all five (checked at merge,
 * no leak found). No module here exposes an audit
 * sink port, so audits stay internal append-only
 * (auditChain false, honestly declared).
 * Notification/file/membership, crm notification,
 * moderation/escrow/payment, verification/payment
 * and billing/publish ports stay unbound by
 * default (not_sent, not_verified, pending_
 * moderation, pending_escrow with held false,
 * pending_verification, pending_payment with paid
 * false, price pending, publish_pending).
 *
 * Steps 966-990 (wiring-steps-0966-0990.js): seo,
 * template verification, scope gate, crowdfunding
 * legal gate and site permission mount 86
 * operations under platform (catalog stays 49),
 * router 3686 -> 3772 (module tests 129/129,
 * including one merge-added tenant-filter test).
 * Scope follows Midul's corrected scope: physical
 * commerce allowed (23 kinds incl. physical/mixed
 * stores, hotel, travel, restaurant, real estate);
 * only dating, gambling/betting, prohibited
 * goods/services and child-harmful content are
 * excluded; no digital-only bar in any module.
 * Exact/pattern/literal-parameter collisions
 * against the live surface and inside counted
 * zero; one DELETE (site member removal).
 * Membership and child-safety age band/class
 * re-read per request; unknown age is never proven
 * adult. Owner/admin are tenant_admin (seo,
 * crowdfunding gate; manager editor, everyone else
 * member), tenant_admin (template verification;
 * viewer readonly_member, everyone else member)
 * and tenant_admin (scope gate, site permission;
 * everyone else member; site roles only from site
 * membership). Staff grant is never bound or
 * minted from a self-claimed identity = denied:
 * super_admin/staff/qa/verifier/ops_observer/
 * moderator/policy_reviewer are never minted for
 * tenant users, so template/scope admin surfaces
 * refuse tenant users; audit rows and stats are
 * own-tenant only in all five (template audit/
 * stats tenant-filtered at merge, leak fixed).
 * No module here exposes an audit sink port, so
 * audits stay internal append-only (auditChain
 * false, honestly declared). Submission, scan,
 * classifier, legal/payment and ownership/
 * delivery/revocation ports stay unbound by
 * default (not_submitted, unverified with approval
 * 503, unknown kinds fail-closed while the physical
 * store is allowed, legal pending with no
 * money-taking route, OWNERSHIP_UNKNOWN).
 *
 * Steps 991-1000 (wiring-steps-0991-1000.js): site
 * analytics and site export mount 32 operations
 * under platform (catalog stays 49), router
 * 3772 -> 3804 (module tests 60/60). This closes
 * the 1000 steps at code level only. Physical
 * commerce sites export; only dating, gambling/
 * betting, prohibited goods/services and child-
 * harmful content are excluded; no digital-only
 * bar in either module. Exact/pattern/literal-
 * parameter collisions against the live surface
 * and inside counted zero. Membership and child-
 * safety age band/class re-read per request;
 * unknown age is never proven adult. Owner/admin
 * are tenant_admin (analytics, everyone else
 * member; site roles only from site membership)
 * and tenant_admin (export; everyone else
 * readonly_member, list/read only). Staff grant is never bound
 * or minted from a self-claimed identity = denied.
 * Audit rows and stats are own-tenant (analytics
 * own tenant+site) only in both (checked at
 * merge, no leak found). No module here exposes an
 * audit sink port, so audits stay internal
 * append-only (auditChain false, honestly
 * declared). Ownership/collection and site/
 * collector/storage ports stay unbound by default
 * (OWNERSHIP_UNKNOWN, numbers null/unavailable,
 * SITE_DIRECTORY_UNBOUND 503, export pending with
 * no fake download link).
 */
import { createApp } from "./app.js";
import { sessionTokenFromHeaders } from "./session.js";
import { createHash } from "node:crypto";
import { HttpError, setActiveErrorCatalog } from "./errors.js";
import { RateLimiter, normalizeRateLimitConfig } from "./rate-limit.js";
import {
  IdentityService, InMemoryIdentityRepository, identityRoutes,
} from "../modules/identity/index.ts";
import {
  TenantService, InMemoryTenantRepository, tenantRoutes,
} from "../modules/tenant/index.ts";
import {
  RbacService, RbacStore, createRbacRoutes, ROLE_BY_CODE,
} from "../modules/rbac/index.js";
import { registerContentModules } from "./content-wiring.js";
import { registerMoneyModules } from "./money-wiring.js";
import { registerCommsModules } from "./comms-wiring.js";
import { registerPlatformModules } from "./platform-wiring.js";
import { registerEducationModules } from "./education-wiring.js";
import { registerMarketplaceModules } from "./marketplace-wiring.js";
import { registerAiEarningModules } from "./ai-earning-wiring.js";
import { CORE_SCHEMA_OVERRIDES } from "./openapi-overrides.js";
import { registerInfraModules } from "./infra-wiring.js";
import { registerGrowthModules, identityUserProfileProvider } from "./growth-wiring.js";
import { createServerMail } from "./mail-wiring.js";
import { createMailHonestStateWiring } from "./wiring-steps-0076-0080.js";
import { createDefaultTermsRegistry, consentKindFor } from "./terms-registry.js";
import {
  buildPasswordRecovery, buildPermissionMatrix, buildTenantCreation,
  matrixCachePermissionChecker,
} from "./steps-0021-0040-wiring.js";
import { buildPasskey, createPasskeyRoutes } from "./passkey-wiring.js";
import { createReservedNamesWiring } from "./wiring-steps-0046-0050.js";
import {
  createProfileWiring, dropReplacedProfileRoutes,
} from "./wiring-steps-0051-0055.js";
import { createAvatarWiring } from "./wiring-steps-0056-0060.js";
import {
  createWalletLedgerWiring, WALLET_LEDGER_ROUTE_PERMISSIONS,
} from "./wiring-steps-0091-0095.js";
import {
  createBalanceWiring, BALANCE_ROUTE_PERMISSIONS,
} from "./wiring-steps-0096-0100.js";
import {
  createBillingPlanWiring, BILLING_PLAN_ROUTE_PERMISSIONS,
} from "./wiring-steps-0101-0105.js";
import {
  createInvoiceWiring, INVOICE_ROUTE_PERMISSIONS,
} from "./wiring-steps-0106-0110.js";
import {
  createPaymentAdapterWiring, PAYMENT_ADAPTER_ROUTE_PERMISSIONS,
} from "./wiring-steps-0111-0115.js";
import {
  createWebhookWiring, WEBHOOK_ROUTE_PERMISSIONS,
} from "./wiring-steps-0116-0120.js";
import {
  createRefundWiring, REFUND_ROUTE_PERMISSIONS,
} from "./wiring-steps-0121-0125.js";
import {
  createPayoutWiring, PAYOUT_ROUTE_PERMISSIONS,
} from "./wiring-steps-0126-0130.js";
import {
  createTaxWiring, TAX_ROUTE_PERMISSIONS,
} from "./wiring-steps-0131-0135.js";
import {
  createSearchCoreWiring, SEARCH_CORE_ROUTE_PERMISSIONS,
} from "./wiring-steps-0136-0140.js";
import {
  createRateLimitWiring, RATE_LIMIT_ROUTE_PERMISSIONS,
} from "./wiring-steps-0141-0145.js";
import {
  createObservabilityWiring, OBSERVABILITY_ROUTE_PERMISSIONS,
} from "./wiring-steps-0146-0150.js";
import {
  createBackupWiring, BACKUP_ROUTE_PERMISSIONS,
} from "./wiring-steps-0151-0155.js";
import {
  createRestoreDrillWiring, RESTORE_DRILL_ROUTE_PERMISSIONS,
} from "./wiring-steps-0156-0160.js";
import {
  createErrorCatalogWiring, ERROR_CATALOG_ROUTE_PERMISSIONS,
} from "./wiring-steps-0161-0165.js";
import {
  createAccessibilityWiring, ACCESSIBILITY_ROUTE_PERMISSIONS,
} from "./wiring-steps-0166-0170.js";
import {
  createApiContractWiring, API_CONTRACT_ROUTE_PERMISSIONS,
} from "./wiring-steps-0171-0175.js";
import {
  createDataModelWiring, DATA_MODEL_ROUTE_PERMISSIONS,
} from "./wiring-steps-0176-0180.js";
import {
  createMigrationWiring, MIGRATION_ROUTE_PERMISSIONS,
} from "./wiring-steps-0181-0185.js";
import {
  createRollbackWiring, ROLLBACK_ROUTE_PERMISSIONS,
} from "./wiring-steps-0186-0190.js";
import {
  createKillSwitchWiring, KILL_SWITCH_ROUTE_PERMISSIONS,
} from "./wiring-steps-0191-0195.js";
import {
  createSecretsWiring, SECRETS_ROUTE_PERMISSIONS,
} from "./wiring-steps-0196-0200.js";
import {
  createVerificationWiring, VERIFICATION_ROUTE_PERMISSIONS,
  dropReplacedVerificationRoutes,
} from "./wiring-steps-0201-0205.js";
import {
  createOnboardingWiring, ONBOARDING_ROUTE_PERMISSIONS,
} from "./wiring-steps-0206-0210.js";
import {
  createClassWiring, CLASS_ROUTE_PERMISSIONS,
} from "./wiring-steps-0211-0215.js";
import {
  createSectionWiring, SECTION_ROUTE_PERMISSIONS,
  createSubjectWiring, SUBJECT_ROUTE_PERMISSIONS,
  createRoutineWiring, ROUTINE_ROUTE_PERMISSIONS,
  createTeacherInvitationWiring, TEACHER_INVITATION_ROUTE_PERMISSIONS,
  createWebsiteDraftWiring, WEBSITE_DRAFT_ROUTE_PERMISSIONS,
} from "./wiring-steps-0216-0240.js";
import {
  createAcademicAttendanceWiring,
  ACADEMIC_ATTENDANCE_ROUTE_PERMISSIONS,
  createNoticeWiring, NOTICE_ROUTE_PERMISSIONS,
  createInstitutionExamWiring, INSTITUTION_EXAM_ROUTE_PERMISSIONS,
  ADMISSION_0246_ROUTE_PERMISSIONS, FEES_0251_ROUTE_PERMISSIONS,
} from "./wiring-steps-0241-0265.js";
import {
  createInstitutionResultWiring,
  INSTITUTION_RESULT_ROUTE_PERMISSIONS,
  createQuestionBankWiring, QUESTION_BANK_ROUTE_PERMISSIONS,
  createCertificateWiring, CERTIFICATE_ROUTE_PERMISSIONS,
  createChildSafetyWiring, CHILD_SAFETY_ROUTE_PERMISSIONS,
  createCourseCatalogWiring, COURSE_CATALOG_ROUTE_PERMISSIONS,
} from "./wiring-steps-0266-0290.js";
import {
  createLessonWiring, LESSON_ROUTE_PERMISSIONS,
  createBookCatalogWiring, BOOK_CATALOG_ROUTE_PERMISSIONS,
  createProgressWiring, PROGRESS_ROUTE_PERMISSIONS,
  createAssessmentWiring, ASSESSMENT_ROUTE_PERMISSIONS,
  createLanguageLearningWiring, LANGUAGE_LEARNING_ROUTE_PERMISSIONS,
} from "./wiring-steps-0291-0315.js";
import {
  createPracticeWiring, PRACTICE_ROUTE_PERMISSIONS,
  createMistakeNotebookWiring, MISTAKE_NOTEBOOK_ROUTE_PERMISSIONS,
  createStreakWiring, STREAK_ROUTE_PERMISSIONS,
  createAiTeacherWiring, AI_TEACHER_ROUTE_PERMISSIONS,
  createGuardianLinkWiring, GUARDIAN_LINK_ROUTE_PERMISSIONS,
} from "./wiring-steps-0316-0340.js";
import {
  createTeacherDashboardWiring,
  TEACHER_DASHBOARD_ROUTE_PERMISSIONS,
  createStudentDashboardWiring,
  STUDENT_DASHBOARD_ROUTE_PERMISSIONS,
  createInstitutionDashboardWiring,
  INSTITUTION_DASHBOARD_ROUTE_PERMISSIONS,
  createMobileLearningWiring, MOBILE_LEARNING_ROUTE_PERMISSIONS,
  createEmptyStateWiring, EMPTY_STATE_ROUTE_PERMISSIONS,
} from "./wiring-steps-0341-0365.js";
import {
  createBilingualWiring, BILINGUAL_ROUTE_PERMISSIONS,
  createOfflineDraftWiring, OFFLINE_DRAFT_ROUTE_PERMISSIONS,
  createProgressReportWiring, PROGRESS_REPORT_ROUTE_PERMISSIONS,
  createDigitalShopWiring, DIGITAL_SHOP_ROUTE_PERMISSIONS,
  createProductCatalogWiring, PRODUCT_CATALOG_ROUTE_PERMISSIONS,
} from "./wiring-steps-0366-0390.js";
import {
  createCheckoutWiring, CHECKOUT_ROUTE_PERMISSIONS,
  createOrderWiring, ORDER_ROUTE_PERMISSIONS,
  createRefundFlowWiring, REFUND_FLOW_ROUTE_PERMISSIONS,
  createCreatorProfileWiring, CREATOR_PROFILE_ROUTE_PERMISSIONS,
  createPublishingWiring, PUBLISHING_ROUTE_PERMISSIONS,
} from "./wiring-steps-0391-0415.js";
import {
  createEarningLedgerWiring, EARNING_LEDGER_ROUTE_PERMISSIONS,
  createCreatorPayoutWiring, CREATOR_PAYOUT_ROUTE_PERMISSIONS,
  createReviewWiring, REVIEW_ROUTE_PERMISSIONS,
  createFreelanceWorkWiring, FREELANCE_WORK_ROUTE_PERMISSIONS,
  createProposalWiring, PROPOSAL_ROUTE_PERMISSIONS,
} from "./wiring-steps-0416-0440.js";
import {
  createEscrowStatusWiring, ESCROW_STATUS_ROUTE_PERMISSIONS,
  createDisputeWiring, DISPUTE_ROUTE_PERMISSIONS,
  createReputationLinkWiring, REPUTATION_LINK_ROUTE_PERMISSIONS,
  createPortfolioItemWiring, PORTFOLIO_ITEM_ROUTE_PERMISSIONS,
  createPersonalProjectWiring, PERSONAL_PROJECT_ROUTE_PERMISSIONS,
} from "./wiring-steps-0441-0465.js";
import {
  createAffiliateWiring, AFFILIATE_ROUTE_PERMISSIONS,
  createCouponWiring, COUPON_ROUTE_PERMISSIONS,
  createBundleWiring, BUNDLE_ROUTE_PERMISSIONS,
  createCommunityGroupWiring,
  COMMUNITY_GROUP_ROUTE_PERMISSIONS,
  createForumWiring, FORUM_ROUTE_PERMISSIONS,
} from "./wiring-steps-0466-0490.js";
import {
  createChatCoreWiring, CHAT_CORE_ROUTE_PERMISSIONS,
  createModerationWiring, MODERATION_ROUTE_PERMISSIONS,
  createReportSystemWiring, REPORT_SYSTEM_ROUTE_PERMISSIONS,
  createSearchQualityWiring, SEARCH_QUALITY_ROUTE_PERMISSIONS,
  createFraudPreventionWiring,
  FRAUD_PREVENTION_ROUTE_PERMISSIONS,
} from "./wiring-steps-0491-0515.js";
import {
  createAdsStructureWiring,
  ADS_STRUCTURE_ROUTE_PERMISSIONS,
  createAnalyticsCoreWiring,
  ANALYTICS_CORE_ROUTE_PERMISSIONS,
  createMultiVendorWiring,
  MULTI_VENDOR_ROUTE_PERMISSIONS,
  createMembershipWiring, MEMBERSHIP_ROUTE_PERMISSIONS,
  createOnlineBookingWiring,
  ONLINE_BOOKING_ROUTE_PERMISSIONS,
} from "./wiring-steps-0516-0540.js";
import {
  createPodcastWiring, PODCAST_ROUTE_PERMISSIONS,
  createOnlineEventWiring, ONLINE_EVENT_ROUTE_PERMISSIONS,
  createThemeStructureWiring,
  THEME_STRUCTURE_ROUTE_PERMISSIONS,
  createPluginSandboxWiring,
  PLUGIN_SANDBOX_ROUTE_PERMISSIONS,
  createSdkWiring, SDK_ROUTE_PERMISSIONS,
} from "./wiring-steps-0541-0565.js";
import {
  createCliWiring, CLI_ROUTE_PERMISSIONS,
  createSubmissionWiring, SUBMISSION_ROUTE_PERMISSIONS,
  createReviewQueueWiring, REVIEW_QUEUE_ROUTE_PERMISSIONS,
  createDirectoryWiring, DIRECTORY_ROUTE_PERMISSIONS,
  createVersioningWiring, VERSIONING_ROUTE_PERMISSIONS,
} from "./wiring-steps-0566-0590.js";
import {
  createDeveloperRollbackWiring,
  DEVELOPER_ROLLBACK_ROUTE_PERMISSIONS,
  createRevenueShareWiring, REVENUE_SHARE_ROUTE_PERMISSIONS,
  createMiniAppStructureWiring,
  MINI_APP_STRUCTURE_ROUTE_PERMISSIONS,
  createMiniAppPermissionWiring,
  MINI_APP_PERMISSION_ROUTE_PERMISSIONS,
  createMiniAppMarketWiring,
  MINI_APP_MARKET_ROUTE_PERMISSIONS,
} from "./wiring-steps-0591-0615.js";
import {
  createApiKeyWiring, API_KEY_ROUTE_PERMISSIONS,
  createWebhookDeliveryWiring,
  WEBHOOK_DELIVERY_ROUTE_PERMISSIONS,
  createAiGatewayWiring, AI_GATEWAY_ROUTE_PERMISSIONS,
  createModelRoutingWiring,
  MODEL_ROUTING_ROUTE_PERMISSIONS,
  createCostCeilingWiring,
  COST_CEILING_ROUTE_PERMISSIONS,
} from "./wiring-steps-0616-0640.js";
import {
  createPromptSafetyWiring,
  PROMPT_SAFETY_ROUTE_PERMISSIONS,
  createAiAssistantWiring,
  AI_ASSISTANT_ROUTE_PERMISSIONS,
  createAutomationMarketWiring,
  AUTOMATION_MARKET_ROUTE_PERMISSIONS,
  createSsoProviderWiring, SSO_PROVIDER_ROUTE_PERMISSIONS,
  createHostingStructureWiring,
  HOSTING_STRUCTURE_ROUTE_PERMISSIONS,
} from "./wiring-steps-0641-0665.js";
import {
  createDeveloperAnalyticsWiring,
  DEVELOPER_ANALYTICS_ROUTE_PERMISSIONS,
  createThemeTemplateWiring,
  THEME_TEMPLATE_ROUTE_PERMISSIONS,
  createPluginTemplatesWiring,
  PLUGIN_TEMPLATES_ROUTE_PERMISSIONS,
  createSecurityScanWiring,
  SECURITY_SCAN_ROUTE_PERMISSIONS,
  createLicenseVerificationWiring,
  LICENSE_VERIFICATION_ROUTE_PERMISSIONS,
} from "./wiring-steps-0666-0690.js";
import {
  createUpdateSystemWiring,
  UPDATE_SYSTEM_ROUTE_PERMISSIONS,
  createSupportForumWiring,
  SUPPORT_FORUM_ROUTE_PERMISSIONS,
  createDesignSystemWiring,
  DESIGN_SYSTEM_ROUTE_PERMISSIONS,
  createColorControlWiring,
  COLOR_CONTROL_ROUTE_PERMISSIONS,
  createMobileRulesWiring,
  MOBILE_RULES_ROUTE_PERMISSIONS,
} from "./wiring-steps-0691-0715.js";
import {
  createAccessibilityChecksWiring,
  ACCESSIBILITY_CHECKS_ROUTE_PERMISSIONS,
  createMockupWiring, MOCKUP_ROUTE_PERMISSIONS,
  createQaStrategyWiring, QA_STRATEGY_ROUTE_PERMISSIONS,
  createAutomatedTestingWiring,
  AUTOMATED_TESTING_ROUTE_PERMISSIONS,
  createRegressionWiring, REGRESSION_ROUTE_PERMISSIONS,
} from "./wiring-steps-0716-0740.js";
import {
  createRoleVerificationWiring,
  ROLE_VERIFICATION_ROUTE_PERMISSIONS,
  createDefectListWiring, DEFECT_LIST_ROUTE_PERMISSIONS,
  createReleaseProcessWiring,
  RELEASE_PROCESS_ROUTE_PERMISSIONS,
  createIncidentHandlingWiring,
  INCIDENT_HANDLING_ROUTE_PERMISSIONS,
  createAlertingWiring, ALERTING_ROUTE_PERMISSIONS,
} from "./wiring-steps-0741-0765.js";
import {
  createCostControlWiring,
  COST_CONTROL_ROUTE_PERMISSIONS,
  createLanguageRtlWiring,
  LANGUAGE_RTL_ROUTE_PERMISSIONS,
  createCurrencyWiring, CURRENCY_ROUTE_PERMISSIONS,
  createCountryPaymentsWiring,
  COUNTRY_PAYMENTS_ROUTE_PERMISSIONS,
  createLegalPagesWiring, LEGAL_PAGES_ROUTE_PERMISSIONS,
} from "./wiring-steps-0766-0790.js";
import {
  createSupportDeskWiring,
  SUPPORT_DESK_ROUTE_PERMISSIONS,
  createProofGateWiring, PROOF_GATE_ROUTE_PERMISSIONS,
  createPilotReadinessWiring,
  PILOT_READINESS_ROUTE_PERMISSIONS,
  createPricingTestWiring,
  PRICING_TEST_ROUTE_PERMISSIONS,
  createFeedbackCollectionWiring,
  FEEDBACK_COLLECTION_ROUTE_PERMISSIONS,
} from "./wiring-steps-0791-0815.js";
import {
  createLoadTestWiring, LOAD_TEST_ROUTE_PERMISSIONS,
  createSecurityAuditWiring,
  SECURITY_AUDIT_ROUTE_PERMISSIONS,
  createPrivacyWiring, PRIVACY_ROUTE_PERMISSIONS,
  createDataDeletionWiring,
  DATA_DELETION_ROUTE_PERMISSIONS,
  createDataExportWiring, DATA_EXPORT_ROUTE_PERMISSIONS,
} from "./wiring-steps-0816-0840.js";
import {
  createDataImportWiring, DATA_IMPORT_ROUTE_PERMISSIONS,
  createDocumentMergeWiring,
  DOCUMENT_MERGE_ROUTE_PERMISSIONS,
  createDocumentReconciliationWiring,
  DOCUMENT_RECONCILIATION_ROUTE_PERMISSIONS,
  createContentTypeWiring, CONTENT_TYPE_ROUTE_PERMISSIONS,
  createFieldBuilderWiring,
  FIELD_BUILDER_ROUTE_PERMISSIONS,
  createTaxonomyWiring, TAXONOMY_ROUTE_PERMISSIONS,
} from "./wiring-steps-0841-0865.js";
import {
  createPageBuilderWiring,
  PAGE_BUILDER_ROUTE_PERMISSIONS,
  createFormBuilderWiring,
  FORM_BUILDER_ROUTE_PERMISSIONS,
  createTemplateLibraryWiring,
  TEMPLATE_LIBRARY_ROUTE_PERMISSIONS,
  createBlogWiring, BLOG_ROUTE_PERMISSIONS,
  createNewsWiring, NEWS_ROUTE_PERMISSIONS,
} from "./wiring-steps-0866-0890.js";
import {
  createMagazineWiring, MAGAZINE_ROUTE_PERMISSIONS,
  createLandingPageWiring,
  LANDING_PAGE_ROUTE_PERMISSIONS,
  createCompanySiteWiring,
  COMPANY_SITE_ROUTE_PERMISSIONS,
  createGalleryWiring, GALLERY_ROUTE_PERMISSIONS,
  createCvSiteWiring, CV_SITE_ROUTE_PERMISSIONS,
} from "./wiring-steps-0891-0915.js";
import {
  createJobBoardWiring, JOB_BOARD_ROUTE_PERMISSIONS,
  createDirectoryWiring as createPlatformDirectoryWiring,
  DIRECTORY_ROUTE_PERMISSIONS as
    PLATFORM_DIRECTORY_ROUTE_PERMISSIONS,
  createClassifiedWiring, CLASSIFIED_ROUTE_PERMISSIONS,
  createReviewCompareWiring,
  REVIEW_COMPARE_ROUTE_PERMISSIONS,
  createWikiDocsWiring, WIKI_DOCS_ROUTE_PERMISSIONS,
} from "./wiring-steps-0916-0940.js";
import {
  createHelpdeskWiring, HELPDESK_ROUTE_PERMISSIONS,
  createCrmLightWiring, CRM_LIGHT_ROUTE_PERMISSIONS,
  createAuctionWiring, AUCTION_ROUTE_PERMISSIONS,
  createNonprofitDonationWiring,
  NONPROFIT_DONATION_ROUTE_PERMISSIONS,
  createSaasProductPageWiring,
  SAAS_PRODUCT_PAGE_ROUTE_PERMISSIONS,
} from "./wiring-steps-0941-0965.js";
import {
  createSeoWiring, SEO_ROUTE_PERMISSIONS,
  createTemplateVerificationWiring,
  TEMPLATE_VERIFICATION_ROUTE_PERMISSIONS,
  createScopeGateWiring, SCOPE_GATE_ROUTE_PERMISSIONS,
  createCrowdfundingGateWiring,
  CROWDFUNDING_GATE_ROUTE_PERMISSIONS,
  createSitePermissionWiring,
  SITE_PERMISSION_ROUTE_PERMISSIONS,
} from "./wiring-steps-0966-0990.js";
import {
  createSiteAnalyticsWiring,
  SITE_ANALYTICS_ROUTE_PERMISSIONS,
  createSiteExportWiring,
  SITE_EXPORT_ROUTE_PERMISSIONS,
} from "./wiring-steps-0991-1000.js";

export { PASSKEY_RATE_LIMITS } from "./passkey-wiring.js";

export { createServerMail } from "./mail-wiring.js";

export {
  LEARNING_ROUTE_PERMISSIONS, TENANT_ROLE_TO_LEARNING_ROLES,
} from "./content-wiring.js";
export {
  WALLET_ROUTE_PERMISSIONS, BILLING_ROUTE_PERMISSIONS, PAYMENTS_ROUTE_PERMISSIONS,
} from "./money-wiring.js";
export {
  WALLET_LEDGER_ROUTE_PERMISSIONS, BALANCE_ROUTE_PERMISSIONS,
  BILLING_PLAN_ROUTE_PERMISSIONS, INVOICE_ROUTE_PERMISSIONS,
  PAYMENT_ADAPTER_ROUTE_PERMISSIONS,
  WEBHOOK_ROUTE_PERMISSIONS, REFUND_ROUTE_PERMISSIONS,
  PAYOUT_ROUTE_PERMISSIONS, TAX_ROUTE_PERMISSIONS,
  SEARCH_CORE_ROUTE_PERMISSIONS,
  RATE_LIMIT_ROUTE_PERMISSIONS, OBSERVABILITY_ROUTE_PERMISSIONS,
  BACKUP_ROUTE_PERMISSIONS, RESTORE_DRILL_ROUTE_PERMISSIONS,
  ERROR_CATALOG_ROUTE_PERMISSIONS, ACCESSIBILITY_ROUTE_PERMISSIONS,
  API_CONTRACT_ROUTE_PERMISSIONS, DATA_MODEL_ROUTE_PERMISSIONS,
  MIGRATION_ROUTE_PERMISSIONS, ROLLBACK_ROUTE_PERMISSIONS,
  KILL_SWITCH_ROUTE_PERMISSIONS, SECRETS_ROUTE_PERMISSIONS,
  VERIFICATION_ROUTE_PERMISSIONS, ONBOARDING_ROUTE_PERMISSIONS,
  CLASS_ROUTE_PERMISSIONS,
  SECTION_ROUTE_PERMISSIONS, SUBJECT_ROUTE_PERMISSIONS,
  ROUTINE_ROUTE_PERMISSIONS, TEACHER_INVITATION_ROUTE_PERMISSIONS,
  WEBSITE_DRAFT_ROUTE_PERMISSIONS,
  ACADEMIC_ATTENDANCE_ROUTE_PERMISSIONS, NOTICE_ROUTE_PERMISSIONS,
  INSTITUTION_EXAM_ROUTE_PERMISSIONS,
  ADMISSION_0246_ROUTE_PERMISSIONS, FEES_0251_ROUTE_PERMISSIONS,
  INSTITUTION_RESULT_ROUTE_PERMISSIONS,
  QUESTION_BANK_ROUTE_PERMISSIONS, CERTIFICATE_ROUTE_PERMISSIONS,
  CHILD_SAFETY_ROUTE_PERMISSIONS, COURSE_CATALOG_ROUTE_PERMISSIONS,
  LESSON_ROUTE_PERMISSIONS, BOOK_CATALOG_ROUTE_PERMISSIONS,
  PROGRESS_ROUTE_PERMISSIONS, ASSESSMENT_ROUTE_PERMISSIONS,
  LANGUAGE_LEARNING_ROUTE_PERMISSIONS,
  PRACTICE_ROUTE_PERMISSIONS, MISTAKE_NOTEBOOK_ROUTE_PERMISSIONS,
  STREAK_ROUTE_PERMISSIONS, AI_TEACHER_ROUTE_PERMISSIONS,
  GUARDIAN_LINK_ROUTE_PERMISSIONS,
  TEACHER_DASHBOARD_ROUTE_PERMISSIONS,
  STUDENT_DASHBOARD_ROUTE_PERMISSIONS,
  INSTITUTION_DASHBOARD_ROUTE_PERMISSIONS,
  MOBILE_LEARNING_ROUTE_PERMISSIONS,
  EMPTY_STATE_ROUTE_PERMISSIONS,
  BILINGUAL_ROUTE_PERMISSIONS, OFFLINE_DRAFT_ROUTE_PERMISSIONS,
  PROGRESS_REPORT_ROUTE_PERMISSIONS,
  DIGITAL_SHOP_ROUTE_PERMISSIONS,
  PRODUCT_CATALOG_ROUTE_PERMISSIONS,
  CHECKOUT_ROUTE_PERMISSIONS, ORDER_ROUTE_PERMISSIONS,
  REFUND_FLOW_ROUTE_PERMISSIONS,
  CREATOR_PROFILE_ROUTE_PERMISSIONS,
  PUBLISHING_ROUTE_PERMISSIONS,
  EARNING_LEDGER_ROUTE_PERMISSIONS,
  CREATOR_PAYOUT_ROUTE_PERMISSIONS,
  REVIEW_ROUTE_PERMISSIONS,
  FREELANCE_WORK_ROUTE_PERMISSIONS,
  PROPOSAL_ROUTE_PERMISSIONS,
};
export {
  COMMUNITY_ROUTE_PERMISSIONS, CHAT_ROUTE_PERMISSIONS,
  SUPPORT_ROUTE_PERMISSIONS, NOTIFICATION_ROUTE_PERMISSIONS,
} from "./comms-wiring.js";
export { EDUCATION_ROUTE_PERMISSIONS } from "./education-wiring.js";
export { MARKETPLACE_ROUTE_PERMISSIONS } from "./marketplace-wiring.js";
export {
  AI_ROUTE_PERMISSIONS, EARNING_ROUTE_PERMISSIONS, EARNING_NOT_MOUNTED_ROUTES,
} from "./ai-earning-wiring.js";
export { INFRA_ROUTE_PERMISSIONS } from "./infra-wiring.js";

const TENANT_ROLE_TO_RBAC = Object.freeze({
  owner: "tenant_owner",
  admin: "tenant_admin",
  manager: "tenant_manager",
  member: "tenant_member",
  viewer: "tenant_viewer",
});

/**
 * Dotted gates layered over the tenant module's own authenticated
 * routes. The dotted gate is necessary, not sufficient: the tenant
 * service re-checks its own role permissions and is stricter in
 * places (member list is manager+ there although RBAC viewer/member
 * hold tenant.member.read; inviting needs owner/admin although
 * manager holds tenant.member.invite). Both must pass.
 * Routes not listed stay "authenticated" because a dotted code
 * would be wrong for them: creating/listing tenants and switching
 * context are how a context is earned; member removal must
 * keep self-leave working. Activate/suspension keep the tenant
 * module's own platform gates (platform.tenant.review / .suspend,
 * SEC-11): no tenant role satisfies them, and the handler below
 * derives ctx.platformPermissions from RBAC so the service's own
 * re-check sees the same grants as the dotted gate.
 */
export const TENANT_ROUTE_PERMISSIONS = Object.freeze({
  "GET /api/v1/tenants/:id": "tenant.profile.read",
  "PATCH /api/v1/tenants/:id/settings": "tenant.settings.update",
  "GET /api/v1/tenants/:id/members": "tenant.member.read",
  "POST /api/v1/tenants/:id/members": "tenant.member.invite",
  "POST /api/v1/tenants/:id/members/invite": "tenant.member.invite",
  "PATCH /api/v1/tenants/:id/members/:accountId/role": "tenant.rbac.assign",
  "POST /api/v1/tenants/:id/submit-review": "tenant.settings.update",
  "POST /api/v1/tenants/:id/exports": "tenant.data.export",
  "GET /api/v1/tenants/:id/quotas": "tenant.profile.read",
});

const RBAC_ERROR_BN = {
  PERMISSION_DENIED: "এই কাজের অনুমতি আপনার নেই",
  UNAUTHENTICATED: "প্রথমে লগইন করতে হবে",
  NOT_FOUND: "খুঁজে পাওয়া যায়নি",
  ROLE_NOT_FOUND: "এই ভূমিকা পাওয়া যায়নি",
  ASSIGNMENT_CONFLICT: "এই ভূমিকা বরাদ্দ ইতিমধ্যে আছে",
  CUSTOM_ROLE_EXISTS: "এই নামে কাস্টম ভূমিকা ইতিমধ্যে আছে",
  MODULE_DISABLED: "এই সেবা সাময়িকভাবে বন্ধ আছে",
  // Steps 31-35 permission matrix.
  UNKNOWN_PERMISSION: "এই অনুমতি পাওয়া যায়নি",
  SCOPE_MISMATCH: "এই অনুমতি এই পরিধিতে প্রযোজ্য নয়",
  PERMISSION_NOT_DELEGATABLE: "এই অনুমতি কাস্টম ভূমিকায় দেওয়া যায় না",
  SYSTEM_ROLE_IMMUTABLE: "সিস্টেম ভূমিকা বদলানো যায় না",
  MATRIX_VERSION_CONFLICT: "অনুমতি ম্যাট্রিক্স বদলে গেছে; আবার পড়ে চেষ্টা করুন",
  MATRIX_EMPTY_ROLE: "ভূমিকার শেষ অনুমতি তোলা যায় না",
  DELEGATION_EXCEEDS_ACTOR: "নিজের নেই এমন অনুমতি দেওয়া যায় না",
  DELEGATION_LIMIT: "এই বরাদ্দ আপনার ক্ষমতার বাইরে",
  TENANT_REQUIRED: "প্রতিষ্ঠান নির্দিষ্ট করতে হবে",
  INVALID_SCOPE: "পরিধি সঠিক নয়",
  INVALID_ACTION: "কাজটি সঠিক নয়",
  INVALID_ID: "পরিচয় সঠিক নয়",
  INVALID_REASON: "কারণ সঠিক নয়",
  AUDIT_HOOK_FAILED: "অডিট লেখা যায়নি; বদল প্রয়োগ হয়নি",
  // Steps 26-30 role lifecycle (oracle + optimistic concurrency).
  TARGET_NOT_TENANT_MEMBER: "ভূমিকা দিতে হলে আগে তাকে প্রতিষ্ঠানের সদস্য করতে হবে",
  ACCOUNT_NOT_FOUND: "এই আইডির কোনো অ্যাকাউন্ট নেই",
  VERSION_REQUIRED: "ভূমিকার বর্তমান সংস্করণ (expectedVersion) দিতে হবে",
  VERSION_CONFLICT: "ভূমিকাটি বদলে গেছে; আবার পড়ে চেষ্টা করুন",
  MEMBERSHIP_CHECK_FAILED: "সদস্যতা যাচাই করা যায়নি; কিছু বরাদ্দ হয়নি",
  ACCOUNT_CHECK_FAILED: "অ্যাকাউন্ট যাচাই করা যায়নি; কিছু বরাদ্দ হয়নি",
};

const LOGIN_AUDIT_OUTCOMES = Object.freeze({
  success: "success",
  invalid_credentials: "failure",
  locked: "denied",
  closed: "denied",
});

/**
 * Map identity's onLoginEvent hook onto the audit module's append()
 * (login design 2.5). The audit log is strictly per-tenant — every
 * append needs a tenantId chain and an actorId — while a login has
 * no tenant context yet and an unknown-email attempt has no account.
 * So this binding exists only when the caller injects BOTH an audit
 * service and the chain tenantId designated for platform login
 * events (auditDeps); the default wiring injects neither and login
 * audit storage stays honestly unbound (app.loginAudit says so)
 * rather than inventing a chain. Unknown-account attempts record
 * actorId "unknown" / actorType "system"; the event itself carries
 * no password, token or email, and none is added here. Append
 * failures throw: identity routes them to onLoginEventError and the
 * login answer is unchanged — they are never swallowed here. The
 * append result is RETURNED (login design 7.2): an async audit
 * store's rejection then reaches identity's awaited hook call and
 * onLoginEventError instead of dying as an unhandled rejection.
 */
export function createLoginAuditHook({ service, tenantId } = {}) {
  if (!service || typeof service.append !== "function") {
    throw new TypeError("createLoginAuditHook requires an audit service with append()");
  }
  if (typeof tenantId !== "string" || tenantId === "") {
    throw new TypeError("createLoginAuditHook requires the audit chain tenantId");
  }
  return (event) => {
    const outcome = LOGIN_AUDIT_OUTCOMES[event?.outcome];
    if (!outcome) {
      throw new Error(`unknown login event outcome: ${event?.outcome}`);
    }
    const accountId = typeof event.accountId === "string" && event.accountId !== ""
      ? event.accountId : null;
    return service.append({
      tenantId,
      actorId: accountId ?? "unknown",
      actorType: accountId ? "user" : "system",
      action: "identity.login",
      resourceType: "account",
      resourceId: accountId,
      outcome,
      metadata: {
        loginOutcome: event.outcome,
        deviceLabel: typeof event.deviceLabel === "string" ? event.deviceLabel : "unknown",
      },
    });
  };
}

export async function createWiredApp({
  modulesDir = undefined,
  loadModuleCode = false, // SEC-20: never import unwired module code by default
  corsOrigins = [],
  session = undefined,
  rateLimit = undefined,
  bodyLimitBytes = undefined,
  logger = null,
  identityDeps = {},
  tenantDeps = {},
  rbacDeps = {},
  learningDeps = {},
  coursesDeps = {},
  booksDeps = {},
  walletDeps = {},
  billingDeps = {},
  paymentsDeps = {},
  communityDeps = {},
  chatDeps = {},
  supportDeps = {},
  notificationsDeps = {},
  siteBuilderDeps = {},
  miniappsDeps = {},
  developerDeps = {},
  searchDeps = {},
  reputationDeps = {},
  institutionDeps = {},
  examDeps = {},
  attendanceDeps = {},
  feesDeps = {},
  admissionDeps = {},
  shopDeps = {},
  freelanceDeps = {},
  creatorDeps = {},
  portfolioDeps = {},
  jobsDeps = {},
  bookingDeps = {},
  aiDeps = {},
  earningDeps = {},
  filesDeps = {},
  domainsDeps = {},
  languageDeps = {},
  ssoDeps = {},
  adsDeps = {},
  automationDeps = {},
  analyticsDeps = {},
  auditDeps = {},
  // Steps 96-115 host seams: balanceDeps { snapshots, onAlert,
  // enabled, maxEntries } (ledger truth stays money.wallet),
  // billingPlanDeps { service, usagePort } (paymentAvailable is
  // forced false here — no merchant adapter is wired),
  // paymentAdapterDeps { service, providers, ledgerPort,
  // invoicePort, returnUrlOrigins } (host-only merchant
  // registration; default registers none).
  balanceDeps = {},
  billingPlanDeps = {},
  paymentAdapterDeps = {},
  invoiceDeps = {},
  // Steps 116-140 host seams: webhookDeps { service, providers,
  // attemptPort, invoicePort, ledgerPort }, refundDeps { service,
  // providers, invoicePort, ledgerPort, entitlementPort },
  // payoutDeps { service, provider, ledger, destinations },
  // taxDeps { service, tenantProfile }, searchCoreDeps { service,
  // sourcePort }. Defaults register no provider and bind only the
  // real same-store ports named in the header; absent providers/ports
  // answer honest blocked states, never fake success.
  webhookDeps = {},
  refundDeps = {},
  payoutDeps = {},
  taxDeps = {},
  searchCoreDeps = {},
  // Steps 141-165 host seams: rateLimitDeps { service, store, rules,
  // auditPort, enabled } (store defaults to the server limiter's
  // shared store; enabled defaults to rateLimit.enabled),
  // observabilityDeps { service, notifyPort, auditPort },
  // backupDeps { service, sourcePort, storagePort, keyPort,
  // auditPort, alertPort, scheduleIntervalMs } (ports unbound by
  // default -> honest 503), restoreDrillDeps { service, backupPort,
  // restorePort, auditPort } (backupPort defaults to the real backup
  // service; restorePort unbound -> honest 503),
  // errorCatalogDeps { service, extraEntries, legacyEntries }.
  rateLimitDeps = {},
  observabilityDeps = {},
  backupDeps = {},
  restoreDrillDeps = {},
  errorCatalogDeps = {},
  // Steps 166-190 host seams: accessibilityDeps { service, now },
  // apiContractDeps { service, now }, dataModelDeps { service,
  // extraDefinitions }, migrationDeps { service, applied,
  // runnerPort, backupPort, auditPort, alertPort } (backup/audit/
  // alert default to the real backup service + observability;
  // runnerPort host-only, see wiring-steps-0181-0185),
  // rollbackDeps { service, backupPort, drillPort, executorPort,
  // approvalPort, auditPort, store } (backup defaults to the real
  // backup service; the rest unbound -> honest 503 gates).
  accessibilityDeps = {},
  apiContractDeps = {},
  dataModelDeps = {},
  migrationDeps = {},
  rollbackDeps = {},
  // Steps 191-215 host seams: killSwitchDeps { service, flags,
  // auditPort } (no flag seeded, audit unbound -> change 503),
  // secretsDeps { service, definitions, vaultPort, consumerPort,
  // auditPort } (none declared/bound by default),
  // verificationDeps { service, accountPort, auditPort, kycPort,
  // filePort } (account/audit default to identity + tenant audit
  // chain; kyc/file unbound -> honest 503),
  // onboardingDeps { service, structurePort, subdomainPort,
  // verificationPort } (subdomain defaults to tenant slug +
  // reserved names; EIIN verification unbound),
  // classDeps { service, auditSink } (auditSink defaults to the
  // tenant audit chain).
  killSwitchDeps = {},
  secretsDeps = {},
  verificationDeps = {},
  onboardingDeps = {},
  classDeps = {},
  // Steps 216-240 host seams: sectionDeps { service, auditSink,
  // classLookup }, subjectDeps { service, auditSink, classDirectory,
  // enrollmentDirectory, guardianDirectory }, routineDeps { service,
  // auditSink, assignmentChecker }, teacherInvitationDeps { service,
  // auditSink, notifier, institutionDirectory, subjectDirectory,
  // accountDirectory }, websiteDraftDeps { service, auditSink,
  // themes }. Audit + class/subject ports default to the real
  // tenant audit chain and classes/subjects stores; notifier,
  // institutionDirectory and accountDirectory stay unbound by
  // default (honest blocked states, never fake sent/verified).
  sectionDeps = {},
  subjectDeps = {},
  routineDeps = {},
  teacherInvitationDeps = {},
  websiteDraftDeps = {},
  // Steps 241-265 host seams: academicAttendanceDeps { service,
  // auditSink, rosterChecker, calendarChecker }, noticeDeps
  // { service, auditSink, audienceChecker, attachmentChecker },
  // institutionExamDeps { service, auditSink }. Audit + roster +
  // audience default to the real tenant audit chain and class/
  // section stores; calendar/attachment stay unbound by default.
  academicAttendanceDeps = {},
  noticeDeps = {},
  institutionExamDeps = {},
  // Steps 266-290 host seams: institutionResultDeps { service,
  // auditSink }, questionBankDeps { service, auditSink },
  // certificateDeps { service, auditSink }, childSafetyDeps
  // { service, auditSink }, courseCatalogDeps { service, auditSink,
  // entitlements }. Audit defaults to the tenant audit chain;
  // entitlements stay unbound by default (paid = pending_payment).
  institutionResultDeps = {},
  questionBankDeps = {},
  certificateDeps = {},
  childSafetyDeps = {},
  courseCatalogDeps = {},
  // Steps 291-315 host seams: lessonDeps { service, auditSink,
  // entitlements, exercises, media, externalAllowlist },
  // bookCatalogDeps { service, auditSink, entitlements,
  // fileDelivery }, progressDeps { service, auditSink, structure,
  // enrollments, guardianLinks, teacherScope,
  // completionVerifier }, assessmentDeps { service, auditSink,
  // courseAccess }, languageLearningDeps { service, auditSink,
  // contentSource, evidenceVerifier, speechJudge, childSafety,
  // srsPort }. Audit defaults to the tenant audit chain; lesson
  // enrollment access, progress structure/enrollments/guardian/
  // teacher scope, assessment course access and language
  // child-safety check default to the real course-catalog /
  // child-safety / class stores. Book entitlements + file
  // delivery, lesson exercises/media, progress completion
  // verifier and language content/evidence/speech/SRS stay
  // unbound by default (honest blocked states).
  lessonDeps = {},
  bookCatalogDeps = {},
  progressDeps = {},
  assessmentDeps = {},
  languageLearningDeps = {},
  // Steps 316-340 host seams: practiceDeps { service, auditSink,
  // questionSource, writtenGrader, guardianLinks, roster },
  // mistakeNotebookDeps { service, auditSink, attempts,
  // guardianLinks, teacherScope }, streakDeps { service,
  // auditSink, activityVerifier, guardianLinks, teacherScope,
  // learnerProfiles }, aiTeacherDeps { service, auditSink,
  // provider, lessonSource, examState }, guardianLinkDeps
  // { service, auditSink, evidencePort }. Audit defaults to the
  // tenant audit chain; guardian/teacher scope, mistake attempts
  // and streak activity verification default to the real
  // verified-link / class / practice / assessment stores.
  // Question source, written grader, learner profiles, AI
  // provider/lesson/exam ports and guardian evidence stay
  // unbound by default (honest blocked states).
  practiceDeps = {},
  mistakeNotebookDeps = {},
  streakDeps = {},
  aiTeacherDeps = {},
  guardianLinkDeps = {},
  // Steps 341-365 host seams: teacherDashboardDeps { service,
  // auditSink, assignments, roster, marking, weakTopics, results,
  // upcoming, widgets }, studentDashboardDeps { service,
  // auditSink, enrollments, progress, streak, mistakes,
  // languagePath, guardianLinks }, institutionDashboardDeps
  // { service, auditSink, sources }, mobileLearningDeps
  // { service, auditSink, lessonCatalog, progressRecorder,
  // deviceRegistry, pushPort, guardianLinks }, emptyStateDeps
  // { service, extraTemplates, legacyTemplates, factsFor }.
  // Audit + dashboard sources default to the real tenant audit
  // chain and class/subject/course/streak/mistake/language/
  // result/admission stores; teacher upcoming/widgets, mobile
  // recorder/device-registry/push and empty-state list facts
  // stay unbound by default (honest blocked states).
  teacherDashboardDeps = {},
  studentDashboardDeps = {},
  institutionDashboardDeps = {},
  mobileLearningDeps = {},
  emptyStateDeps = {},
  // Steps 366-390 host seams: bilingualDeps { service,
  // extraEntries, legacyEntries, preferenceStore },
  // offlineDraftDeps { service, store, encryptionKey,
  // applyHook }, progressReportDeps { service, auditSink,
  // progressSource, assessmentSource, mistakeSource,
  // guardianLinks, teacherScope, classRoster,
  // institutionScope, fileExporter }, digitalShopDeps
  // { service, can, paymentPort, entitlementPort, limits },
  // productCatalogDeps { service, auditSink, entitlements,
  // fileDelivery }. Progress sources + audit defaults bind to
  // the real course/assessment/mistake/class stores and the
  // tenant audit chain; preference durability, draft
  // encryption, shop payment/entitlement, report file export
  // and product entitlement/file delivery stay unbound by
  // default (honest blocked states).
  bilingualDeps = {},
  offlineDraftDeps = {},
  progressReportDeps = {},
  digitalShopDeps = {},
  productCatalogDeps = {},
  // Steps 391-415 host seams: checkoutDeps { service, catalog,
  // payment, entitlements, auditSink }, orderDeps { service,
  // auditSink, paymentVerifier, entitlementPort,
  // refundProcessor, receiptExporter }, refundFlowDeps
  // { service, can, orderPort, providerPort, ledgerPort,
  // entitlementPort }, creatorProfileDeps { service,
  // auditSink, works, reviews, sales, verification },
  // publishingDeps { service, auditSink, entitlements,
  // fileDelivery }. Checkout catalog + audits + profile
  // works/sales defaults bind to the real product-catalog/
  // publishing/order stores and the tenant audit chain;
  // payment, entitlement, refund, export, review,
  // verification and file-delivery ports stay unbound by
  // default (honest blocked states).
  checkoutDeps = {},
  orderDeps = {},
  refundFlowDeps = {},
  creatorProfileDeps = {},
  publishingDeps = {},
  // Steps 416-440 host seams: earningLedgerDeps { service,
  // auditSink }, creatorPayoutDeps { service, auditSink,
  // identity, ledger, provider, notifier }, reviewDeps
  // { service, auditSink, purchasePort, entitlements,
  // reputationPort }, freelanceWorkDeps { service, auditSink,
  // paymentVerification, escrow, completion, proposalStats,
  // proposerConsent }, proposalDeps { service, jobPort,
  // escrowPort, reputationPort, portfolioPort }. Audit +
  // proposal jobPort + freelance proposal stats + creator-
  // profile review summary defaults bind to the real tenant
  // audit chain and freelance-work/proposal/review stores;
  // KYC, payout ledger/provider, purchase verification,
  // reputation, payment verification, escrow, completion,
  // consent and portfolio ports stay unbound by default
  // (honest blocked states, never paid/held/verified).
  earningLedgerDeps = {},
  creatorPayoutDeps = {},
  reviewDeps = {},
  freelanceWorkDeps = {},
  proposalDeps = {},
  // Steps 441-465 host seams: escrowStatusDeps { service,
  // contractPort, providerPort }, disputeDeps { service,
  // contractPort, escrowPort, scanPort }, reputationLinkDeps
  // { service, auditSink, sourcePort, slugPort },
  // portfolioItemDeps { service, filePort, verifiedWorkPort,
  // resolveCreatorSlug }, personalProjectDeps { service,
  // userDirectory, fileScanner }. Reputation-link audit +
  // slug, portfolio recorded creator slug and personal-
  // project tenant-membership directory defaults bind to the
  // real tenant audit chain, creator-profile store and
  // tenant membership; escrow contract/provider, dispute
  // contract/escrow/scan, reputation source, portfolio
  // file/verified-work and project scanner ports stay
  // unbound by default (honest blocked states, never
  // held/paid/verified).
  escrowStatusDeps = {},
  disputeDeps = {},
  reputationLinkDeps = {},
  portfolioItemDeps = {},
  personalProjectDeps = {},
  // Steps 466-490 host seams: affiliateDeps { service,
  // catalog, saleVerifier, refundVerifier, identityRisk },
  // couponDeps { service, catalogPort, orderPort,
  // ledgerPort, auditSink }, bundleDeps { service,
  // catalogPort, consentPort, paymentPort,
  // entitlementPort, refundPort, notifyPort, canCheck },
  // communityGroupDeps { service }, forumDeps { service,
  // membershipChecker, reputationLedger, searchIndex,
  // authorActivityChecker }. Coupon audit defaults bind to
  // the real tenant audit chain and bundle canCheck to
  // existing catalog gates re-read per request; sale,
  // catalog, entitlement and verified-adult ports stay
  // unbound by default (honest blocked states, never
  // commission, redemption, entitlement or adult claims).
  affiliateDeps = {},
  couponDeps = {},
  bundleDeps = {},
  communityGroupDeps = {},
  forumDeps = {},
  // Steps 491-515 host seams: chatCoreDeps { service,
  // contextChecker, deliveryPort, notificationPort,
  // fileChecker }, moderationDeps { service, contentPort,
  // effectPort, reputationPort, notifyPort },
  // reportSystemDeps { service, targetResolver,
  // actionExecutor, notifier, evidenceStore },
  // searchQualityDeps { service, sourcePort },
  // fraudPreventionDeps { service, auditPort }. Fraud
  // audit defaults bind to the real tenant audit chain;
  // context, delivery, content-effect, resolver and
  // search-source ports stay unbound by default (honest
  // blocked states, never delivered/hidden/enforced).
  chatCoreDeps = {},
  moderationDeps = {},
  reportSystemDeps = {},
  searchQualityDeps = {},
  fraudPreventionDeps = {},
  // Steps 516-540 host seams: adsStructureDeps { service,
  // auditPort, paymentPort }, analyticsCoreDeps { service,
  // audit }, multiVendorDeps { service, orderPort,
  // refundPort, payoutPort, auditSink }, membershipDeps
  // { service, paymentPort, refundPort }, onlineBookingDeps
  // { service, paymentPort, refundPort }. Ads/analytics/
  // multi-vendor audits default bind to the real tenant
  // audit chain; payment/order/refund/payout/producer
  // ports stay unbound by default (honest blocked states,
  // never fake funding, payout, entitlement or booking).
  adsStructureDeps = {},
  analyticsCoreDeps = {},
  multiVendorDeps = {},
  membershipDeps = {},
  onlineBookingDeps = {},
  // Steps 541-565 host seams: podcastDeps { service,
  // filePort, streamPort, entitlementPort },
  // onlineEventDeps { service, paymentPort, refundPort },
  // themeStructureDeps { service, entitlementVerifier },
  // pluginSandboxDeps { service, handlers, hostApi },
  // sdkDeps { service, siteInfoProvider, contentReader,
  // capabilityHandlers }. No audit sink port exists in
  // these modules (internal append-only audit); file/
  // stream/payment/entitlement/handler/site/content
  // ports stay unbound by default (honest blocked
  // states, never fake upload, playback, confirmation,
  // entitlement or invocation).
  podcastDeps = {},
  onlineEventDeps = {},
  themeStructureDeps = {},
  pluginSandboxDeps = {},
  sdkDeps = {},
  // Steps 566-590 host seams: cliDeps { service,
  // submissionPort, previewProvider }, submissionDeps
  // { service, packagePort }, reviewQueueDeps { service,
  // reviewerGrantVerifier, notificationPort },
  // directoryDeps { service, entitlementChecker,
  // installVerifier }, versioningDeps { service,
  // signingPort, registryPort }. No audit sink port
  // exists in these modules (internal append-only
  // audit); submit/preview/package/grant/notification/
  // entitlement/install/signing/registry ports stay
  // unbound by default (honest blocked states, never
  // fake upload, submission, notice, ownership or
  // signature). The reviewer grant port in particular
  // is never bound here: no self-registered account is
  // a reviewer, moderator, platform or super admin.
  cliDeps = {},
  submissionDeps = {},
  reviewQueueDeps = {},
  directoryDeps = {},
  versioningDeps = {},
  // Steps 591-615 host seams: developerRollbackDeps { service,
  // deploymentPort }, revenueShareDeps { service,
  // verifiedSalePort, verifiedRefundPort, payoutPort },
  // miniAppStructureDeps { service, runtimePort },
  // miniAppPermissionDeps { service, handlers, hostApi },
  // miniAppMarketDeps { service, entitlementChecker,
  // installPort, installVerifier }. No audit sink port
  // exists in these modules (internal append-only
  // audit); deployment/sale/refund/payout/runtime/
  // handler/entitlement/install ports stay unbound by
  // default (honest blocked states, never fake
  // rollback, earnings, paid, launch, call, ownership
  // or install). Staff grants in particular are never
  // bound here: no self-registered account is a
  // reviewer, finance manager, security operator,
  // market manager or super admin.
  developerRollbackDeps = {},
  revenueShareDeps = {},
  miniAppStructureDeps = {},
  miniAppPermissionDeps = {},
  miniAppMarketDeps = {},
  // Steps 616-640 host seams: apiKeyDeps { service,
  // liveActivationChecker }, webhookDeliveryDeps {
  // service, transport, dnsResolver, secretSealer },
  // aiGatewayDeps { service, provider, models,
  // defaultModel }, modelRoutingDeps { service,
  // providerHealth }, costCeilingDeps { service,
  // providerUsagePort }. No audit sink port exists in
  // these modules (internal append-only audit);
  // live-approval/transport/DNS/sealer/provider/model-
  // catalog/health/usage-echo ports stay unbound by
  // default (honest blocked states, never fake live
  // key, delivery, AI answer, healthy state or spend).
  // Staff grants in particular are never bound here:
  // no self-registered account is a security operator,
  // safety reviewer, cost manager, system actor or
  // super admin.
  apiKeyDeps = {},
  webhookDeliveryDeps = {},
  aiGatewayDeps = {},
  modelRoutingDeps = {},
  costCeilingDeps = {},
  // Steps 641-665 host seams: promptSafetyDeps { service,
  // classifier }, aiAssistantDeps { service, provider,
  // toolExecutor }, automationMarketDeps { service,
  // entitlementChecker, installPort, runtimePort,
  // installVerifier }, ssoProviderDeps { service, issuer,
  // tokenSigner, profileResolver }, hostingStructureDeps
  // { service, domainVerificationPort, sslPort }. No audit
  // sink port exists in these modules (internal
  // append-only audit); classifier/provider/executor/
  // entitlement/install/runtime/verifier/signer/profile/
  // domain/SSL ports stay unbound by default (honest
  // blocked states, never fake classification, AI
  // answer, execution, ownership, install, run, signed
  // id_token, profile, verified domain, issued SSL or
  // live site). Staff grants in particular are never
  // bound here: no self-registered account is a safety
  // reviewer, market manager, security operator, hosting
  // reviewer or super admin.
  promptSafetyDeps = {},
  aiAssistantDeps = {},
  automationMarketDeps = {},
  ssoProviderDeps = {},
  hostingStructureDeps = {},
  // Steps 666-690 host seams: developerAnalyticsDeps
  // { service, sourcePorts }, themeTemplateDeps {
  // service, entitlementVerifier }, pluginTemplatesDeps
  // { service, handlers, hostApi }, securityScanDeps {
  // service, scanner }, licenseVerificationDeps {
  // service, verificationPort }. No audit sink port
  // exists in these modules (internal append-only
  // audit); source/entitlement/handler/scanner/
  // verification ports stay unbound by default (honest
  // blocked states, never fake numbers, ownership,
  // live site, run, AV/CVE verdict or verified
  // license). Staff grants in particular are never
  // bound here: no self-registered account is an
  // analytics reviewer, system actor, reviewer,
  // security reviewer/operator or super admin.
  developerAnalyticsDeps = {},
  themeTemplateDeps = {},
  pluginTemplatesDeps = {},
  securityScanDeps = {},
  licenseVerificationDeps = {},
  // Steps 691-715 host seams: updateSystemDeps {
  // service, registryPort }, supportForumDeps {
  // service, moderatorGrantChecker, searchIndex },
  // designSystemDeps { service }, colorControlDeps {
  // service }, mobileRulesDeps { service, syncPort }.
  // No audit sink port exists in these modules
  // (internal append-only audit); registry/moderator/
  // search/materialization/sync ports stay unbound by
  // default (honest blocked states, never fake update
  // answers, moderation, published design, live brand
  // colour or synced draft). Staff grants in
  // particular are never bound here: no self-registered
  // account is a reviewer, moderator or super admin.
  updateSystemDeps = {},
  supportForumDeps = {},
  designSystemDeps = {},
  colorControlDeps = {},
  mobileRulesDeps = {},
  // Steps 716-740 host seams: accessibilityChecksDeps
  // { service }, mockupDeps { service, imagePort },
  // qaStrategyDeps { service, executionPort },
  // automatedTestingDeps { service, runner },
  // regressionDeps { service, runner }. No audit sink
  // port exists in these modules (internal append-only
  // audit); device/image/execution/runner ports stay
  // unbound by default (honest staticOnly checks,
  // screenshot null, not_executed cases, pending/
  // not_run runs, every gate fail-closed). Staff
  // grants in particular are never bound here: no
  // tenant user is a reviewer, security reviewer, qa,
  // qa_reviewer or super admin.
  accessibilityChecksDeps = {},
  mockupDeps = {},
  qaStrategyDeps = {},
  automatedTestingDeps = {},
  regressionDeps = {},
  // Steps 741-765 host seams: roleVerificationDeps
  // { service, authorityVerifier }, defectListDeps
  // { service, verificationPort }, releaseProcessDeps
  // { service, evidencePort }, incidentHandlingDeps
  // { service, notificationPort }, alertingDeps
  // { service, signalPort, notificationPort }. No
  // audit sink port exists in these modules (internal
  // append-only audit); authority/verification/
  // evidence/notification/signal ports stay unbound
  // by default (verify always denied, evidence never
  // verified, delivery live false, notifications
  // not_sent, health unknown). Staff grants in
  // particular are never bound here: no tenant user
  // is a super_admin, qa, architect, reviewer,
  // security reviewer, incident commander,
  // child-safety officer or ops manager.
  roleVerificationDeps = {},
  defectListDeps = {},
  releaseProcessDeps = {},
  incidentHandlingDeps = {},
  alertingDeps = {},
  // Steps 766-790 host seams: costControlDeps
  // { service, usagePort, notificationPort,
  // enforcementPort }, languageRtlDeps { service },
  // currencyDeps { service, exchangeRatePort },
  // countryPaymentsDeps { service, providerPort,
  // licencePort, kycPort, agePort }, legalPagesDeps
  // { service }. No audit sink port exists in these
  // modules (internal append-only audit);
  // usage/notification/enforcement, exchange-rate and
  // provider/licence/KYC/age ports stay unbound by
  // default (spend unknown, nothing sent/applied,
  // rates known false quoteOnly, no method enabled,
  // nothing paid, no legal page published). Staff
  // grants in particular are never bound here: no
  // tenant user is an ops_manager, super_admin,
  // translator, reviewer, finance_manager or
  // payments_manager.
  costControlDeps = {},
  languageRtlDeps = {},
  currencyDeps = {},
  countryPaymentsDeps = {},
  legalPagesDeps = {},
  // Steps 791-815 host seams: supportDeskDeps
  // { service, staffGrantChecker, notificationPort,
  // attachmentStorage }, proofGateDeps { service,
  // evidenceVerifierPort }, pilotReadinessDeps
  // { service, evidencePort }, pricingTestDeps
  // { service, staffGrantPort, paymentPort,
  // quoteSecret }, feedbackCollectionDeps { service,
  // notificationPort }. No audit sink port exists in
  // these modules (internal append-only audit);
  // staff-grant/notification/storage/evidence/
  // payment ports stay unbound by default
  // (not_sent, not_stored/503, unverified and gate
  // fail-closed, not_ready with realPilotProven
  // false, checkout pending never paid, k=5
  // suppression rating null). Staff grants in
  // particular are never bound or minted from a
  // self-claimed identity here: no tenant user is a
  // super_admin, support_lead/agent, verifier, qa,
  // ops_staff, pricing_ops, finance_observer,
  // triage_ops or module_owner.
  supportDeskDeps = {},
  proofGateDeps = {},
  pilotReadinessDeps = {},
  pricingTestDeps = {},
  feedbackCollectionDeps = {},
  // Steps 816-840 host seams: loadTestDeps
  // { service, runnerPort }, securityAuditDeps
  // { service, scannerPort }, privacyDeps { service,
  // identityPort, fulfilmentPort, notificationPort },
  // dataDeletionDeps { service,
  // deletionExecutorPort }, dataExportDeps { service,
  // collectorPort, storagePort, deliveryPort }. No
  // audit sink port exists in these modules
  // (internal append-only audit); runner/scanner/
  // identity/fulfilment/notification/executor/
  // collector/storage/delivery ports stay unbound by
  // default (not_executed capacity unknown, checks
  // unknown secureClaim false, identity unknown,
  // deletion not_deleted, export pending/503). Staff
  // grants in particular are never bound or minted
  // from a self-claimed identity here: no tenant
  // user is a super_admin, qa, verifier, auditor,
  // privacy_ops, module_owner or ops_observer.
  loadTestDeps = {},
  securityAuditDeps = {},
  privacyDeps = {},
  dataDeletionDeps = {},
  dataExportDeps = {},
  // Steps 841-865 host seams: dataImportDeps
  // { service, sourcePort, storagePort },
  // documentMergeDeps { service, dataPort,
  // renderPort, storagePort, clock },
  // documentReconciliationDeps { service, truthPort },
  // contentTypeDeps { service, publishPort,
  // entitlementPort }, fieldBuilderDeps { service,
  // ownerRegistryPort, fileValidationPort },
  // taxonomyDeps { service, contentPort, indexPort }.
  // Six modules: document-merge is the extra built
  // from a misread instruction, document-
  // reconciliation is the chunk scope; both merge.
  // No audit sink port exists in these modules
  // (internal append-only audit); source/storage,
  // data/render/storage, truth, publish/entitlement,
  // owner/file and content/index ports stay unbound
  // by default (import/merge pending, claims unknown/
  // unverified, entries publish_pending, fields draft,
  // assignments/index unknown). Staff grants in
  // particular are never bound or minted from a
  // self-claimed identity here: no tenant user is an
  // ops_observer, super_admin, doc_keeper or qa.
  dataImportDeps = {},
  documentMergeDeps = {},
  documentReconciliationDeps = {},
  contentTypeDeps = {},
  fieldBuilderDeps = {},
  taxonomyDeps = {},
  // Steps 866-890 host seams: pageBuilderDeps
  // { service, publishPort, storagePort,
  // entitlementPort }, formBuilderDeps { service,
  // submissionStorePort, notificationPort,
  // fileValidationPort }, templateLibraryDeps
  // { service, entitlementPort, storagePort,
  // assetVerifyPort, applyPort }, blogDeps
  // { service, publishPort, moderationPort,
  // entitlementPort }, newsDeps { service,
  // publishPort }. No audit sink port exists in
  // these modules (internal append-only audit);
  // publish/storage/entitlement, store/notification/
  // file, entitlement/storage/asset-verify/apply and
  // moderation ports stay unbound by default (pages/
  // posts/articles publish_pending, submissions
  // pending + not_sent, installs pending_entitlement/
  // pending_storage, comments moderation_pending).
  // Staff grants in particular are never bound or
  // minted from a self-claimed identity here: no
  // tenant user is a super_admin or ops_observer.
  pageBuilderDeps = {},
  formBuilderDeps = {},
  templateLibraryDeps = {},
  blogDeps = {},
  newsDeps = {},
  // Steps 891-915 host seams: magazineDeps
  // { service, publishPort, entitlementPort },
  // landingPageDeps { service, publishPort, leadPort,
  // entitlementPort }, companySiteDeps { service,
  // publishPort, domainPort, storagePort,
  // contactPort }, galleryDeps { service,
  // storagePort, scanPort, variantPort }, cvSiteDeps
  // { service, publishPort, exportPort }. No audit
  // sink port exists in these modules (internal
  // append-only audit); publish/entitlement,
  // publish/lead, publish/domain/storage/contact,
  // storage/scan/variant and publish/export ports
  // stay unbound by default (publish_pending,
  // not_sent, pending_storage/pending_scan,
  // export_pending). Staff grants in particular are
  // never bound or minted from a self-claimed
  // identity here: no tenant user is staff,
  // super_admin, qa, verifier or CV moderator.
  magazineDeps = {},
  landingPageDeps = {},
  companySiteDeps = {},
  galleryDeps = {},
  cvSiteDeps = {},
  // Steps 916-940 host seams: jobBoardDeps
  // { service, verificationPort, publishPort,
  // applicationPort, cvPort }, platformDirectoryDeps
  // { service, verificationPort }, classifiedDeps
  // { service, moderationPort, paymentPort },
  // reviewCompareDeps { service,
  // purchaseVerificationPort, moderationPort,
  // entitlementPort }, wikiDocsDeps { service,
  // publishPort }. No audit sink port exists in
  // these modules (internal append-only audit);
  // verification/publish/application/cv, directory
  // verification, moderation/payment, purchase/
  // moderation/entitlement and wiki publish ports
  // stay unbound by default (pending,
  // publish_pending, not_sent, unverified,
  // pending_moderation, pending_payment,
  // moderation_pending). Staff grants in
  // particular are never bound or minted from a
  // self-claimed identity here: no tenant user is
  // moderator, super_admin, qa or verifier.
  jobBoardDeps = {},
  platformDirectoryDeps = {},
  classifiedDeps = {},
  reviewCompareDeps = {},
  wikiDocsDeps = {},
  // Steps 941-965 host seams: helpdeskDeps
  // { service, notificationPort, fileVerifier,
  // filePort, membershipChecker }, crmLightDeps
  // { service, notificationPort }, auctionDeps
  // { service, moderationPort, escrowPort,
  // paymentPort }, nonprofitDonationDeps { service,
  // verificationPort, paymentPort },
  // saasProductPageDeps { service, billingPort,
  // publishPort }. No audit sink port exists in
  // these modules (internal append-only audit);
  // notification/file/membership, crm notification,
  // moderation/escrow/payment, verification/payment
  // and billing/publish ports stay unbound by
  // default (not_sent, not_verified, pending_
  // moderation, pending_escrow, pending_
  // verification, pending_payment, price pending,
  // publish_pending). Staff grants in particular
  // are never bound or minted from a self-claimed
  // identity here: no tenant user is super_admin,
  // staff, qa or verifier.
  helpdeskDeps = {},
  crmLightDeps = {},
  auctionDeps = {},
  nonprofitDonationDeps = {},
  saasProductPageDeps = {},
  // Steps 966-990 host seams: seoDeps { service,
  // submissionPort }, templateVerificationDeps
  // { service, scanPort }, scopeGateDeps { service,
  // classifierPort }, crowdfundingGateDeps { service,
  // legalVerificationPort, paymentPort },
  // sitePermissionDeps { service, siteOwnershipPort,
  // invitationDeliveryPort, sessionRevocationPort }.
  // No audit sink port exists in these modules
  // (internal append-only audit); submission, scan,
  // classifier, legal/payment and ownership/delivery/
  // revocation ports stay unbound by default
  // (not_submitted, unverified, unknown fail-closed,
  // legal pending, OWNERSHIP_UNKNOWN). Physical
  // commerce is allowed; only dating, gambling/
  // betting, prohibited goods/services and
  // child-harmful content are excluded. Staff grants
  // are never bound or minted from a self-claimed
  // identity here: no tenant user is super_admin,
  // staff, qa, verifier, ops_observer, moderator or
  // policy_reviewer.
  seoDeps = {},
  templateVerificationDeps = {},
  scopeGateDeps = {},
  crowdfundingGateDeps = {},
  sitePermissionDeps = {},
  // Steps 991-1000 host seams: siteAnalyticsDeps
  // { service, siteOwnershipPort, collectionPort },
  // siteExportDeps { service, sitePort,
  // collectorPort, storagePort }. No audit sink port
  // exists in these modules (internal append-only
  // audit); ownership/collection and site/collector/
  // storage ports stay unbound by default (numbers
  // null/unavailable, export pending/503, no fake
  // visitor or download link). Physical commerce
  // sites export; only dating, gambling/betting,
  // prohibited goods/services and child-harmful
  // content are excluded. Staff grants are never
  // bound or minted from a self-claimed identity
  // here: no tenant user is staff, super_admin, qa,
  // verifier, support, ops_observer or
  // security_reviewer.
  siteAnalyticsDeps = {},
  siteExportDeps = {},
  persistent = false,
  // Wave 17: { env } | { pool } | { adapter } — see postgres-wiring.js.
  // null (default) keeps the in-memory path exactly as before;
  // server.js passes { env: process.env } so DATABASE_URL enables it.
  database = null,
  // Wave 19: { env, fetchImpl?, connectImpl?, appBaseUrl?,
  // workerIntervalMs? } — see mail-wiring.js. null (default) keeps
  // the no-mailer behaviour; server.js passes { env: process.env }.
  mail = null,
  // Steps 16-20: { env } — WEBAUTHN_RP_ID/WEBAUTHN_RP_NAME/
  // WEBAUTHN_ORIGINS; server.js passes process.env. Absent config
  // mounts the routes answering honest 503 not_configured.
  passkey = null,
  now = null,
} = {}) {
  if (persistent && !(identityDeps.repo && tenantDeps.repo && rbacDeps.store &&
      identityDeps.passwordRecovery?.store && tenantDeps.creation?.store &&
      learningDeps.service && coursesDeps.service && booksDeps.service &&
      (walletDeps.store || walletDeps.service) &&
      (billingDeps.store || billingDeps.service) && paymentsDeps.service &&
      communityDeps.service && chatDeps.service && supportDeps.service &&
      notificationsDeps.service &&
      (siteBuilderDeps.service || siteBuilderDeps.store) &&
      (miniappsDeps.registry || miniappsDeps.service) && miniappsDeps.installs &&
      (developerDeps.registry || developerDeps.service) &&
      searchDeps.service && reputationDeps.service &&
      institutionDeps.service && examDeps.service && attendanceDeps.service &&
      feesDeps.service && admissionDeps.service &&
      shopDeps.service && freelanceDeps.service && creatorDeps.service &&
      portfolioDeps.service && jobsDeps.service && bookingDeps.service &&
      (aiDeps.service || aiDeps.ledger) &&
      (earningDeps.service || earningDeps.store) &&
      filesDeps.service && auditDeps.service && domainsDeps.service &&
      languageDeps.service && ssoDeps.service && adsDeps.service &&
      automationDeps.service && analyticsDeps.service &&
      balanceDeps.snapshots && billingPlanDeps.service &&
      paymentAdapterDeps.service && invoiceDeps.service)) {
    throw new TypeError(
      "persistent: true requires injected identityDeps.repo, tenantDeps.repo, rbacDeps.store, " +
      "identityDeps.passwordRecovery.store, tenantDeps.creation.store, " +
      "learningDeps.service, coursesDeps.service, booksDeps.service, " +
      "walletDeps.store/service, billingDeps.store/service, paymentsDeps.service, " +
      "communityDeps.service, chatDeps.service, supportDeps.service, " +
      "notificationsDeps.service, siteBuilderDeps.service/store, " +
      "miniappsDeps.registry/service+installs, developerDeps.registry/service, " +
      "searchDeps.service, reputationDeps.service, institutionDeps.service, " +
      "examDeps.service, attendanceDeps.service, feesDeps.service, " +
      "admissionDeps.service, shopDeps.service, freelanceDeps.service, " +
      "creatorDeps.service, portfolioDeps.service, jobsDeps.service, " +
      "bookingDeps.service, aiDeps.service/ledger, earningDeps.service/store, " +
      "filesDeps.service, auditDeps.service (+tenantId login chain), " +
      "domainsDeps.service, languageDeps.service, ssoDeps.service, " +
      "adsDeps.service, automationDeps.service, analyticsDeps.service, " +
      "balanceDeps.snapshots, billingPlanDeps.service, paymentAdapterDeps.service and invoiceDeps.service — " +
      "the in-memory defaults must never be declared durable",
    );
  }
  // Wave 17 database mode (postgres-wiring.js): build the adapter,
  // prove SELECT 1, hydrate snapshots, and merge the resulting deps
  // UNDER the caller's (caller-injected services/repos win per
  // module). Dynamic import so the in-memory path never loads the
  // PG adapters or packages/db. Boot failures propagate — no
  // silent fallback to in-memory after DATABASE_URL was set.
  const callerAuditService = auditDeps.service;
  // Steps 21-40 adapters must not split databases: the PostgreSQL
  // recovery/creation stores are used only when the identity/tenant
  // repository itself came from postgres wiring, never alongside a
  // caller-injected repository that may live elsewhere.
  const callerIdentityRepo = identityDeps.repo;
  const callerTenantRepo = tenantDeps.repo;
  let pg = null;
  if (database !== null && database !== undefined) {
    if (typeof database !== "object") {
      throw new TypeError("database must be { env } | { pool } | { adapter }");
    }
    const { createPostgresWiring } = await import("./postgres-wiring.js");
    pg = await createPostgresWiring({
      ...database,
      logger: database.logger ?? logger,
      now,
      rootDomain: tenantDeps.config?.rootDomain ?? null,
      deps: {
        identityDeps, tenantDeps, rbacDeps, coursesDeps, booksDeps,
        paymentsDeps, communityDeps, siteBuilderDeps, miniappsDeps,
        developerDeps, searchDeps, reputationDeps, attendanceDeps,
        feesDeps, admissionDeps, shopDeps, freelanceDeps, creatorDeps,
        portfolioDeps, jobsDeps, bookingDeps, aiDeps, earningDeps,
        domainsDeps, ssoDeps, adsDeps, automationDeps, analyticsDeps,
        walletDeps, billingDeps, learningDeps, chatDeps, supportDeps,
        notificationsDeps, institutionDeps, examDeps, filesDeps,
        auditDeps, languageDeps,
      },
    });
    if (pg) {
      const merge = (caller, key) => ({ ...(pg.deps[key] ?? {}), ...caller });
      identityDeps = merge(identityDeps, "identityDeps");
      tenantDeps = merge(tenantDeps, "tenantDeps");
      rbacDeps = merge(rbacDeps, "rbacDeps");
      coursesDeps = merge(coursesDeps, "coursesDeps");
      booksDeps = merge(booksDeps, "booksDeps");
      paymentsDeps = merge(paymentsDeps, "paymentsDeps");
      communityDeps = merge(communityDeps, "communityDeps");
      siteBuilderDeps = merge(siteBuilderDeps, "siteBuilderDeps");
      miniappsDeps = merge(miniappsDeps, "miniappsDeps");
      developerDeps = merge(developerDeps, "developerDeps");
      searchDeps = merge(searchDeps, "searchDeps");
      reputationDeps = merge(reputationDeps, "reputationDeps");
      attendanceDeps = merge(attendanceDeps, "attendanceDeps");
      feesDeps = merge(feesDeps, "feesDeps");
      admissionDeps = merge(admissionDeps, "admissionDeps");
      shopDeps = merge(shopDeps, "shopDeps");
      freelanceDeps = merge(freelanceDeps, "freelanceDeps");
      creatorDeps = merge(creatorDeps, "creatorDeps");
      portfolioDeps = merge(portfolioDeps, "portfolioDeps");
      jobsDeps = merge(jobsDeps, "jobsDeps");
      bookingDeps = merge(bookingDeps, "bookingDeps");
      aiDeps = merge(aiDeps, "aiDeps");
      earningDeps = merge(earningDeps, "earningDeps");
      domainsDeps = merge(domainsDeps, "domainsDeps");
      ssoDeps = merge(ssoDeps, "ssoDeps");
      adsDeps = merge(adsDeps, "adsDeps");
      automationDeps = merge(automationDeps, "automationDeps");
      analyticsDeps = merge(analyticsDeps, "analyticsDeps");
      walletDeps = merge(walletDeps, "walletDeps");
      billingDeps = merge(billingDeps, "billingDeps");
      learningDeps = merge(learningDeps, "learningDeps");
      chatDeps = merge(chatDeps, "chatDeps");
      supportDeps = merge(supportDeps, "supportDeps");
      notificationsDeps = merge(notificationsDeps, "notificationsDeps");
      institutionDeps = merge(institutionDeps, "institutionDeps");
      examDeps = merge(examDeps, "examDeps");
      filesDeps = merge(filesDeps, "filesDeps");
      auditDeps = merge(auditDeps, "auditDeps");
      languageDeps = merge(languageDeps, "languageDeps");
    }
  }
  // Wave 22: database mode auto-wires the shared PostgreSQL
  // rate-limit store (all buckets: global/strict/account/declared)
  // unless the caller injected their own store or disabled rate
  // limiting. A missing platform migration aborts boot here —
  // per-process counters in database mode would silently multiply
  // every limit by instance count. Caller store always wins.
  let effectiveRateLimit = rateLimit;
  if (pg && rateLimit !== false && rateLimit?.enabled !== false &&
      !rateLimit?.store) {
    try {
      const store = await pg.rateLimitStore();
      effectiveRateLimit = { ...(rateLimit ?? {}), store };
    } catch (err) {
      await pg.close().catch(() => {});
      throw err;
    }
  }
  // Login audit binding (login design 2.5): only when the caller
  // injects an audit service AND its designated chain tenantId.
  // Half a configuration fails loud instead of silently recording
  // nothing; no configuration leaves the hook unbound and says so
  // in app.loginAudit. A caller-supplied identityDeps.onLoginEvent
  // always wins over this binding (and then auditDeps records
  // nothing — loginAudit reports that too).
  // A Postgres-hydrated audit service alone is not a login-chain
  // configuration: binding still needs the caller's chain tenantId
  // (which may now pair with the hydrated service). A caller service
  // without tenantId remains the half-configuration error below.
  const auditConfigured =
    callerAuditService !== undefined || auditDeps.tenantId !== undefined;
  if (auditConfigured &&
      (typeof auditDeps.service?.append !== "function" ||
       typeof auditDeps.tenantId !== "string" || auditDeps.tenantId === "")) {
    throw new TypeError(
      "auditDeps requires both service (with append()) and tenantId (the audit chain " +
      "designated for platform login events); half a configuration would record nothing",
    );
  }
  if (auditDeps.onError !== undefined && typeof auditDeps.onError !== "function") {
    throw new TypeError("auditDeps.onError must be a function");
  }
  const callerLoginHook = typeof identityDeps.onLoginEvent === "function";
  const loginAuditBound = auditConfigured && !callerLoginHook;
  const loginAudit = Object.freeze(loginAuditBound
    ? {
        bound: true,
        tenantId: auditDeps.tenantId,
        errorPath: auditDeps.onError ? "auditDeps.onError" : logger ? "logger" : "none",
      }
    : {
        bound: false,
        reason: callerLoginHook
          ? "identityDeps.onLoginEvent supplied by caller; audit binding not applied"
          : "no audit service + chain tenantId injected (auditDeps); " +
            "the audit log is per-tenant and a login has no tenant context",
      });
  // Wave 19 mail bundle (throws MAIL_CONFIG_INVALID on a named but
  // incomplete provider — boot fails loud, never silently dead mail).
  const serverMail = createServerMail(mail);
  if (serverMail?.identityMailer && identityDeps.mailer === undefined) {
    identityDeps = { ...identityDeps, mailer: serverMail.identityMailer };
  }
  if (serverMail?.configured && identityDeps.onMailJobError === undefined) {
    identityDeps = {
      ...identityDeps,
      // Queue/mail failures surface in logs (kind + scrubbed error
      // only — never the token, never in a request answer).
      onMailJobError: (error, job) =>
        logger?.error?.(`identity mail job failed (${job.kind})`, error),
    };
  }
  // Wave 23: terms registry wired into identity — current/accepted
  // versions and acceptance records come from the registry (v1
  // placeholder, honestly marked), not a hardcoded string.
  // Caller/postgres-injected registry wins. SEC-36: the same
  // instance feeds the readiness terms gate below, resolved live
  // per call so an operator making a real version effective flips
  // it without a restart.
  const termsRegistry = identityDeps.termsRegistry ??
    createDefaultTermsRegistry();
  // The tenant-context binding lives on the session record (session
  // design 2.7), written/read through the identity repository port
  // (setSessionTenant / listSessions). identity.authenticate() does
  // not return the session's tenantId and IdentityService exposes no
  // setSessionTenant wrapper, so the wiring — which constructs the
  // service — keeps the repository reference it injected. If
  // identity later returns tenantId from authenticate() and exposes
  // the wrapper, this reach-in and the per-request listSessions read
  // below both go away.
  const {
    repo: injectedIdentityRepo,
    passwordRecovery: passwordRecoveryOptions = {},
    passkey: passkeyOptions = {},
    profile: profileOptions = {},
    avatar: avatarOptions = {},
    ...identityRest
  } = identityDeps;
  const identityRepo = injectedIdentityRepo ?? new InMemoryIdentityRepository();
  const identity = new IdentityService({
    repo: identityRepo,
    termsRegistry,
    ...(now ? { now } : {}),
    ...(loginAuditBound
      ? {
          onLoginEvent: createLoginAuditHook({
            service: auditDeps.service, tenantId: auditDeps.tenantId,
          }),
          onLoginEventError: auditDeps.onError ??
            ((error, event) => logger?.error?.("login audit append failed", error, event)),
        }
      : {}),
    ...identityRest,
  });
  // Wave 27: invite -> in-app notification. SEC-37: blind
  // identifier invites (ghost/unverified/member/at-cap) never reach
  // this hook, so a notification exists only for a deliverable
  // invite and its absence tells the inviter nothing. The notifications
  // service is built later by registerCommsModules, so the hook
  // closes over a holder filled before createWiredApp returns (no
  // request is served before then). A caller-injected
  // tenantDeps.onInviteCreated wins over this wiring, like
  // resolveInviteTarget below.
  const inviteNotifier = { notifications: null };
  const INVITE_ROLE_LABELS = {
    bn: { owner: "মালিক", admin: "অ্যাডমিন", manager: "ম্যানেজার",
      member: "সদস্য", viewer: "দর্শক" },
    en: { owner: "owner", admin: "admin", manager: "manager",
      member: "member", viewer: "viewer" },
  };
  const notifyTenantInvite = async ({ invite, tenant: invitedTenant,
    previousLiveInvite }) => {
    const notifications = inviteNotifier.notifications;
    if (!notifications) return;
    // Duplicate invite (same live pending invite, same role):
    // superseding it must not notify twice. A role change, or a
    // re-invite after decline/revoke/expiry, notifies again.
    if (previousLiveInvite && previousLiveInvite.role === invite.role) return;
    try {
      // in_app ONLY: no email/SMS/push is queued and none is
      // claimed, even when a mail provider is configured. Stored
      // under the inviting tenant (RLS/hydrate context); the
      // invitee reads it through the own-invite inbox exception
      // (notifications service listOwnInbox) before joining.
      // senderId stays null (system enqueue). The dedupe key is
      // per-invite: duplicate-invite suppression is the
      // previousLiveInvite guard above, and a re-invite after
      // decline/revoke/expiry (new invite id) must notify again
      // even inside the dedupe window.
      await notifications.enqueue({
        tenantId: invitedTenant.id,
        userId: invite.accountId,
        templateId: "tenant_invite",
        vars: {
          tenantName: invitedTenant.displayName,
          tenantSlug: invitedTenant.slug,
          role: INVITE_ROLE_LABELS[invitedTenant.locale]?.[invite.role]
            ?? invite.role,
        },
        channels: ["in_app"],
        locale: invitedTenant.locale,
        dedupeKey: `tenant-invite:${invite.id}`,
      });
      // One real processing step so in-app delivery (or an honest
      // queued/suppressed state under quiet hours / opt-out) is
      // settled before the invite request answers.
      await notifications.processQueue({ limit: 100 });
    } catch (err) {
      // The invite record already exists and is discoverable via
      // GET /tenants/my-invites; a notification failure must not
      // fail the invite request or pretend the invite did not
      // happen. Log loudly — never claim a notification was sent.
      logger?.error?.(
        `tenant invite notification failed (tenant ${invitedTenant.id}, ` +
        `invite ${invite.id})`, err);
    }
  };
  const {
    repo: injectedTenantRepo,
    creation: tenantCreationOptions = {},
    ...tenantRest
  } = tenantDeps;
  const tenantRepo = injectedTenantRepo ?? new InMemoryTenantRepository();
  const tenant = new TenantService({
    repo: tenantRepo,
    // Wave 26: invite-by-email/handle resolution. Host-only; the
    // tenant endpoint answers one uniform shape either way, so this
    // never becomes an existence oracle (SEC-37: the owner's invite
    // list likewise shows one anonymized entry per attempt). Works
    // in PG mode too: only
    // the repo is injected there, the service is built here where
    // the (possibly PG-backed) identity service exists.
    resolveInviteTarget: ({ kind, value }) =>
      identity.resolveAccountIdForInvite(kind, value),
    onInviteCreated: notifyTenantInvite,
    ...(now ? { now } : {}),
    ...tenantRest,
  });
  // Postgres mode injects a write-through-wrapped service
  // (rbacDeps.service); in-memory mode builds one over the store.
  const {
    service: injectedRbac,
    permissionMatrix: permissionMatrixOptions = {},
    ...rbacOptions
  } = rbacDeps;
  const rbac = injectedRbac ?? new RbacService({
    store: new RbacStore(),
    ...(now ? { now: () => now().getTime() } : {}),
    ...rbacOptions,
  });
  // A Postgres-hydrated SsoService arrives as a ready service, so
  // growth-wiring's identity-claims provider would never be attached
  // and userinfo would silently lose claims. Attach it here unless
  // the caller supplied their own provider.
  if (pg && ssoDeps.service && !ssoDeps.userProfileProvider &&
      !ssoDeps.service.userProfileProvider) {
    ssoDeps.service.userProfileProvider = identityUserProfileProvider(identity);
  }

  // ---- steps 21-25 / 31-35 / 36-40 construction ----
  // PostgreSQL adapters only when the repository itself came from
  // postgres wiring (see callerIdentityRepo/callerTenantRepo above);
  // a caller-injected repository keeps the repository-mode adapters
  // even when a database is configured for other modules.
  const recoveryDb = pg && !callerIdentityRepo ? pg.serviceAdapter : null;
  const creationDb = pg && !callerTenantRepo ? pg.serviceAdapter : null;
  const passwordRecovery = buildPasswordRecovery({
    identity,
    identityRepo,
    db: recoveryDb,
    // configured mirrors identity's real mailer: the server mail
    // bundle's, or a caller-injected identityDeps.mailer.
    mailerConfigured: Boolean(identityRest.mailer),
    sendPasswordChangedNotice:
      serverMail?.sendPasswordChangedNotice ??
      (typeof identityRest.mailer?.sendPasswordChangedNotice === "function"
        ? (email) => identityRest.mailer.sendPasswordChangedNotice(email)
        : null),
    options: passwordRecoveryOptions,
    now,
    logger,
  });
  const permissionMatrix = buildPermissionMatrix({
    rbac, options: permissionMatrixOptions, now,
  });
  // Steps 16-20 passkey construction (passkey-wiring.js). The
  // PostgreSQL repository is used only when the identity repository
  // itself came from postgres wiring (recoveryDb rule above);
  // partial WEBAUTHN_* config throws here and aborts boot.
  const passkeyWiring = buildPasskey({
    identity,
    identityRepo,
    db: recoveryDb,
    options: passkeyOptions,
    envBundle: passkey,
    audit: auditConfigured
      ? { service: auditDeps.service, tenantId: auditDeps.tenantId }
      : null,
    persistent,
    now,
    logger,
  });
  const tenantCreation = buildTenantCreation({
    tenant,
    tenantRepo,
    identity,
    db: creationDb,
    tenantConfig: tenantRest.config ?? {},
    planLimits: tenantRest.planLimits,
    options: tenantCreationOptions,
    now,
  });
  // Steps 46-50: one joint reserved-names service gates tenant
  // creation (slug + institution name), handle registration and
  // the subdomain layer; fail-closed on any check failure.
  const reservedNames = createReservedNamesWiring({
    db: creationDb,
    resolvePlatformPermissions: (accountId) =>
      rbac.effectivePermissions(accountId, { scope: "platform" }),
    logger,
  });
  if (creationDb) await reservedNames.hydrate();
  let domainsDynamicRef = null;
  const reservedGate = async (context, name) => {
    // Names added through the old domains reserved route block
    // every entry point too — one list, not two.
    if (domainsDynamicRef?.has?.(String(name).trim().toLowerCase())) {
      throw new HttpError(422, "NAME_RESERVED",
        "This name is reserved or too similar to a reserved name.",
        "এই নাম সংরক্ষিত, অথবা সংরক্ষিত নামের খুব কাছাকাছি।",
        { field: context });
    }
    try {
      await reservedNames.assertAllowed(context, name);
    } catch (err) {
      throw new HttpError(err.status ?? 503, err.code ?? "RESERVED_LIST_UNAVAILABLE",
        err.message, err.messageBn ?? "নাম যাচাই সাময়িকভাবে বন্ধ আছে।",
        err.details ?? undefined);
    }
  };
  // Steps 56-60 avatar + 51-55 profile. No storage/processor/
  // scanner provider is configured by default: avatar publish
  // answers honest blocked_* 503, never a fake publish. Caller
  // injects providers via identityDeps.avatar.
  let profileServiceRef = null;
  const avatarWiring = createAvatarWiring({ ...avatarOptions, logger,
    canViewAvatar: async (accountId) => {
      if (!profileServiceRef) return false;
      const view = await profileServiceRef.getOwnProfile(accountId);
      return view?.visibility?.avatar === "public";
    } });
  let sessionConfigRef = null;
  const profileWiring = createProfileWiring({
    ...(recoveryDb ? { db: recoveryDb } : { identityRepo }),
    identity, tenant, rbac,
    avatarPort: avatarWiring.avatarPort,
    resolveViewer: async (ctx) => {
      if (!sessionConfigRef) return null;
      const token = sessionTokenFromHeaders(ctx.headers, sessionConfigRef);
      if (!token) return null;
      try {
        const verified = await identity.authenticate(token);
        const sessions = await identityRepo.listSessions(verified.accountId);
        const mine = sessions.find((s) => s.id === verified.sessionId);
        return { accountId: verified.accountId, tenantId: mine?.tenantId ?? null };
      } catch { return null; }
    },
    ...profileOptions,
  });

  // Tenant context on the session record (session design 2.7). No
  // process-local map and no silent eviction: the binding is the
  // session row's tenantId, written with setSessionTenant (own live
  // session only) and read back per request. authenticate() does
  // not return tenantId (see identityRepo above), so the read is
  // listSessions(accountId) + find by session id — the account's own
  // sessions only, so a binding can never be read across accounts.
  const nowIso = () => (now ? now() : new Date()).toISOString();

  // Bind after tenant create / context switch. A failed write is an
  // error, never a success claim (2.7): the tenant operation itself
  // committed, but the answer must not pretend the context stuck —
  // the client re-reads /auth/me and sees the truth.
  const bindContext = async (sessionId, accountId, tenantId) => {
    if (!sessionId || !accountId || !tenantId) {
      throw new Error("tenant context bind requires session, account and tenant");
    }
    const bound = await identityRepo.setSessionTenant(
      accountId, sessionId, tenantId, nowIso());
    if (!bound) {
      throw new Error("tenant context bind failed: session is not live");
    }
  };

  // Clear one session's binding. Failure is logged and reported to
  // the caller as false; the request still proceeds contextless
  // (tenant paths fail closed, ordinary paths are not blocked).
  const clearContext = async (accountId, sessionId, why) => {
    try {
      const cleared = await identityRepo.setSessionTenant(
        accountId, sessionId, null, nowIso());
      if (!cleared) {
        logger?.error?.(
          `tenant context clear did not apply (${why}, session ${sessionId})`);
        return false;
      }
      return true;
    } catch (err) {
      logger?.error?.(
        `tenant context clear failed (${why}, session ${sessionId})`, err);
      return false;
    }
  };

  const authVerifier = async (_headers, { sessionToken }) => {
    if (!sessionToken) return null; // cookie session only; no bearer path
    let verified;
    try {
      verified = await identity.authenticate(sessionToken);
    } catch {
      return null; // revoked/expired/closed: plain 401, no detail leak
    }
    let tenantId = null;
    // Prefer a tenantId on the authenticate() answer if identity
    // ever returns one; today it does not, so read the record.
    let boundTenantId = typeof verified.tenantId === "string" && verified.tenantId !== ""
      ? verified.tenantId : null;
    if (boundTenantId === null && verified.tenantId === undefined) {
      try {
        const sessions = await identityRepo.listSessions(verified.accountId);
        const mine = sessions.find((s) => s.id === verified.sessionId);
        boundTenantId = typeof mine?.tenantId === "string" && mine.tenantId !== ""
          ? mine.tenantId : null;
      } catch (err) {
        // Binding unreadable: proceed contextless (tenant gates deny)
        // rather than failing every authenticated request, and log —
        // never silently invent or keep a context.
        logger?.error?.(
          `tenant context read failed (session ${verified.sessionId})`, err);
        boundTenantId = null;
      }
    }
    if (boundTenantId !== null) {
      try {
        // Revalidate membership + status every request: removal or
        // suspension unbinds, no stale context survives (2.7).
        tenantId = (await tenant.switchContext(verified.accountId, boundTenantId)).tenantId;
      } catch {
        // Membership/status no longer validates: clear the binding
        // from the record and proceed contextless. A failed clear
        // is logged inside clearContext; the request is contextless
        // either way.
        await clearContext(verified.accountId, verified.sessionId,
          "membership revalidation failed");
        tenantId = null;
      }
    }
    return {
      accountId: verified.accountId, sessionId: verified.sessionId, tenantId,
      sessionExpiresAt: verified.expiresAt ?? null,
      // SEC-03: session-bound step-up stamp from identity, never body.
      stepUpVerifiedAt: verified.stepUpVerifiedAt ?? null,
    };
  };

  // ---- steps 141-165 construction (before createApp: the category
  // rate-limit layer and the observability feed plug into app.js) ----
  const platformCan = (ctx, code) => Boolean(ctx?.accountId) &&
    rbac.can(ctx.accountId, code, { tenantId: null }) === true;
  const nowMs = () => (now ? now().getTime() : Date.now());
  const rateLimitConfig141 = normalizeRateLimitConfig(effectiveRateLimit);

  // 161-165: error catalog; bound as the active envelope catalog so
  // host-registered codes enrich answers too.
  const errors161 = createErrorCatalogWiring({
    ...errorCatalogDeps,
    isPlatformAdmin: (ctx) =>
      platformCan(ctx, "platform.system.configure"),
  });
  setActiveErrorCatalog(errors161.service);

  // 146-150: observability. notify/audit ports host-only (no alert
  // destination, no designated platform audit chain yet).
  const observability146 = createObservabilityWiring({
    ...observabilityDeps,
    ...(observabilityDeps.now ? {} : { now: nowMs }),
    resolveRole: (ctx) =>
      platformCan(ctx, "platform.system.configure") ? "platform_admin"
      : platformCan(ctx, "platform.audit.read") &&
          platformCan(ctx, "platform.reserved_names.manage")
        ? "operations" : "member",
    beforeHealth: async () => {
      await observability146.service.runHealthChecks();
      if (requestMetrics.total > 0) {
        await observability146.service.recordMetric({
          name: "request_count", value: requestMetrics.total });
        await observability146.service.recordMetric({
          name: "error_count", value: requestMetrics.errors });
        await observability146.service.recordMetric({
          name: "latency_ms",
          value: Math.round(requestMetrics.latencyTotalMs /
            Math.max(1, requestMetrics.total)) });
      }
    },
  });
  const recordObservabilityError = (input) => {
    try { observability146.service.recordError(input); }
    catch { /* a bad label must never break the caller */ }
  };
  // Request/error/latency aggregates fed by the app.js pipeline hook.
  const requestMetrics = { total: 0, errors: 0, latencyTotalMs: 0 };
  const onRequestComplete = ({ method, path, route, status,
    errorCode, tenantId, durationMs }) => {
    if (method === "OPTIONS" || path === "/health" ||
        path?.startsWith("/health/")) return;
    requestMetrics.total += 1;
    requestMetrics.latencyTotalMs += durationMs ?? 0;
    if (status >= 500) {
      requestMetrics.errors += 1;
      const moduleName = String(route ?? path ?? "")
        .split("/").filter(Boolean)[2] ?? "api";
      recordObservabilityError({
        module: /^[a-z][a-z0-9_-]{1,63}$/.test(moduleName)
          ? moduleName : "api",
        code: /^[A-Z][A-Z0-9_]{1,63}$/.test(errorCode ?? "")
          ? errorCode : "INTERNAL",
        severity: "error",
        tenantId: tenantId ?? null,
        location: route ?? path ?? null,
        context: { statusCode: status, method, route: route ?? path },
      });
    }
  };

  // 151-155: backup, ports honestly unbound unless the host binds
  // them. The failure alert lands in the observability dashboard by
  // default; an external alert destination is still unbound.
  const backup151 = createBackupWiring({
    ...backupDeps,
    ...(backupDeps.now ? {} : { now: nowMs }),
    ...(backupDeps.alertPort ? {} : {
      alertPort: {
        raise: (alert) => recordObservabilityError({
          module: "backup",
          code: /^[A-Z][A-Z0-9_]{1,63}$/.test(alert?.code ?? "")
            ? alert.code : "INTERNAL",
          severity: "critical",
          location: "backup/run",
        }),
      },
    }),
    isPlatformAdmin: (ctx) =>
      platformCan(ctx, "platform.system.configure"),
  });

  // 156-160: restore drills. backupPort defaults to the real backup
  // service: real verification state/checksum/file count, but no
  // table counts or migration version exist in the backup manifest
  // yet, so a verified backup honestly stops at
  // BACKUP_MANIFEST_INCOMPLETE. restorePort unbound by default.
  const restore156 = createRestoreDrillWiring({
    ...restoreDrillDeps,
    ...(restoreDrillDeps.now ? {} : { now: nowMs }),
    ...(restoreDrillDeps.backupPort ? {} : {
      backupPort: {
        getArtifact: async (id) => {
          let runs;
          try {
            runs = backup151.service.listRuns(
              { accountId: "system", role: "platform_admin" },
              { limit: 100 }).runs;
          } catch { return null; }
          const run = runs.find((r) => r.id === id);
          if (!run) return null;
          return {
            id: run.id,
            verificationStatus: run.status === "verified"
              ? "passed" : "failed",
            encrypted: true,
            checksum: run.artifact?.sha256 ?? "",
            fileCount: run.artifact?.fileCount ?? null,
            migrationVersion: null,
            tableCounts: null,
            includesSecretKeys: false,
          };
        },
      },
    }),
    ...(restoreDrillDeps.auditPort ? {} : {
      auditPort: {
        record: async (event) => {
          if (event?.type === "restore_drill.finished" &&
              event.status !== "passed") {
            recordObservabilityError({
              module: "restore-drill",
              code: event.status === "teardown_failed"
                ? "TEARDOWN_FAILED" : "DRILL_NOT_PASSED",
              severity: event.status === "teardown_failed"
                ? "critical" : "error",
              location: "restore-drills",
            });
          }
        },
      },
    }),
    resolveRole: (ctx) =>
      platformCan(ctx, "platform.system.configure") ? "platform_admin"
      : platformCan(ctx, "platform.audit.export") ? "security_auditor"
      : platformCan(ctx, "platform.audit.read") &&
          platformCan(ctx, "platform.reserved_names.manage")
        ? "qa_engineer" : "member",
  });

  // 141-145: category rate limit over the same shared store as the
  // server limiter when one exists (database mode or host-injected).
  const rateLimit141 = createRateLimitWiring({
    ...rateLimitDeps,
    ...(rateLimitDeps.now ? {} : {
      now: rateLimitConfig141.now ?? nowMs }),
    ...(rateLimitDeps.store || rateLimitDeps.service ? {} : {
      ...(rateLimitConfig141.store
        ? { store: rateLimitConfig141.store } : {}) }),
    enabled: rateLimitConfig141.enabled &&
      rateLimitDeps.enabled !== false,
    isPlatformAdmin: (ctx) =>
      platformCan(ctx, "platform.system.configure"),
  });

  // Real probes, run fresh on each observability health read. A
  // missing provider is degraded, never healthy; no measurement is
  // invented (database/mail/backup state is read live).
  observability146.service.registerProbe("api",
    async () => ({ status: "healthy", latencyMs: 0 }));
  observability146.service.registerProbe("database", async () => {
    if (!pg) return { status: "degraded" }; // in-memory persistence
    const check = await pg.databaseCheck();
    return { status: check.ok ? "healthy" : "down",
      ...(Number.isFinite(check.latencyMs)
        ? { latencyMs: check.latencyMs } : {}) };
  });
  observability146.service.registerProbe("mail", async () => {
    if (!serverMail) return { status: "degraded" }; // no provider
    const readiness = serverMail.readiness();
    return { status: readiness.ok ? "healthy"
      : readiness.state === "send_failed" ? "down" : "degraded" };
  });
  observability146.service.registerProbe("backup", async () => {
    const configured = backup151.portsConfigured;
    if (!configured.source || !configured.storage || !configured.key)
      return { status: "degraded" }; // ports unbound: no backup yet
    try {
      const summary = backup151.service.listRuns(
        { accountId: "system", role: "platform_admin" }).summary;
      return { status: summary.verified > 0 &&
        summary.awaitingVerification === 0 ? "healthy" : "degraded" };
    } catch { return { status: "degraded" }; }
  });
  observability146.service.registerProbe("rate-limit",
    async () => ({ status: rateLimit141.enabled ? "healthy" : "degraded" }));

  // ---- steps 166-190 construction ----
  // Staff role mapping shared by api-contract / migrations /
  // rollback (no new RBAC code): platform_admin holds
  // platform.system.configure; qa staff is platform_ops
  // (audit.read + reserved_names.manage, the restore-drill
  // mapping); security_auditor is platform_auditor (audit.export).
  // Module role names differ (qa vs qa_engineer), so each wiring
  // gets its own resolver over this one classification.
  const staffClass166 = (ctx) =>
    platformCan(ctx, "platform.system.configure") ? "admin"
    : platformCan(ctx, "platform.audit.export") ? "auditor"
    : platformCan(ctx, "platform.audit.read") &&
        platformCan(ctx, "platform.reserved_names.manage") ? "ops"
    : "member";

  // 166-170: accessibility report. Tenant-admin scope is the
  // session-bound tenant + owner/admin membership record; without
  // a tenant context a tenant admin reads nothing here.
  const accessibility166 = createAccessibilityWiring({
    ...accessibilityDeps,
    resolveActor: async (ctx) => {
      if (staffClass166(ctx) === "admin")
        return { accountId: ctx.accountId, tenantId: null,
          role: "platform_admin" };
      if (ctx.tenantId) {
        const role = await tenant.membershipRole(
          ctx.tenantId, ctx.accountId).catch(() => null);
        if (role === "owner" || role === "admin")
          return { accountId: ctx.accountId, tenantId: ctx.tenantId,
            role: "tenant_admin" };
      }
      return { accountId: ctx.accountId, tenantId: null,
        role: "member" };
    },
  });

  // 171-175: API contract. Writer admin-only live; qa = ops staff.
  const apiContract171 = createApiContractWiring({
    ...apiContractDeps,
    resolveRole: (ctx) => staffClass166(ctx) === "admin"
      ? "platform_admin"
      : staffClass166(ctx) === "ops" ? "qa" : "member",
  });

  // 186-190 first: the unified status route (181-185) embeds the
  // rollback section, so the rollback service must exist first.
  // backupPort defaults to the real backup service (manifest has
  // no migration version yet -> BACKUP_VERSION_MISMATCH, honest).
  const rollback186 = createRollbackWiring({
    ...rollbackDeps,
    ...(rollbackDeps.now ? {} : { now: nowMs }),
    ...(rollbackDeps.backupPort ? {} : {
      backupPort: {
        getArtifact: async (id) => {
          let runs;
          try {
            runs = backup151.service.listRuns(
              { accountId: "system", role: "platform_admin" },
              { limit: 100 }).runs;
          } catch { return null; }
          const run = runs.find((r) => r.id === id);
          if (!run) return null;
          return {
            id: run.id,
            verificationStatus: run.status === "verified"
              ? "passed" : "failed",
            encrypted: true,
            checksum: run.artifact?.sha256 ?? "",
            migrationVersion: null,
          };
        },
      },
    }),
    resolveRole: (ctx) => staffClass166(ctx) === "admin"
      ? "platform_admin"
      : staffClass166(ctx) === "ops" ? "qa_engineer"
      : staffClass166(ctx) === "auditor" ? "security_auditor"
      : "member",
  });

  // 181-185: migrations gate + unified status. backupPort defaults
  // to the real backup service's latest verified run; audit/alert
  // land in observability (external destination still unbound);
  // runnerPort stays host-injected (see wiring-steps-0181-0185).
  const migrations181 = createMigrationWiring({
    ...migrationDeps,
    ...(migrationDeps.now ? {} : { now: nowMs }),
    rollbackService: rollback186.service,
    ...(migrationDeps.backupPort ? {} : {
      backupPort: {
        latestVerified: async () => {
          let runs;
          try {
            runs = backup151.service.listRuns(
              { accountId: "system", role: "platform_admin" },
              { limit: 100 }).runs;
          } catch { return null; }
          const run = runs.find((r) => r.status === "verified");
          return run
            ? { id: run.id, status: "verified",
                verifiedAt: run.verifiedAt ?? null }
            : null;
        },
      },
    }),
    ...(migrationDeps.auditPort ? {} : {
      auditPort: {
        record: (entry) => {
          if (entry?.code) recordObservabilityError({
            module: "migrations",
            code: /^[A-Z][A-Z0-9_]{1,63}$/.test(entry.code)
              ? entry.code : "INTERNAL",
            severity: "error",
            location: "admin/migrations",
          });
        },
      },
    }),
    ...(migrationDeps.alertPort ? {} : {
      alertPort: {
        raise: (alert) => recordObservabilityError({
          module: "migrations",
          code: /^[A-Z][A-Z0-9_]{1,63}$/.test(alert?.code ?? "")
            ? alert.code : "INTERNAL",
          severity: "critical",
          location: "admin/migrations",
        }),
      },
    }),
    resolveRole: (ctx) => staffClass166(ctx) === "admin"
      ? "platform_admin"
      : staffClass166(ctx) === "ops" ? "qa_engineer"
      : staffClass166(ctx) === "auditor" ? "security_auditor"
      : "member",
  });

  // 176-180: data model, migration status bound live to 181-185.
  const dataModel176 = createDataModelWiring({
    ...dataModelDeps,
    isPlatformAdmin: (ctx) => staffClass166(ctx) === "admin",
    migrationStatus: (actor) => migrations181.service.status(actor),
  });

  let hostGuardRef = null;
  // Steps 96-100: balance mismatch alerts append to the tenant audit
  // chain; the audit service registers with infra below, so the sink
  // late-binds through this ref (null until then — a mismatch still
  // answers 409 with no amount, alert or not). Steps 201-205 and
  // 211-215 bind their audit ports to the same late ref; a call
  // before infra registration throws and the module answers honest
  // AUDIT_UNAVAILABLE with no mutation.
  let auditRef = null;
  const tenantAuditAppend = (entry) => {
    if (!auditRef) throw new Error("audit service not registered yet");
    return auditRef.append(entry);
  };

  // ---- steps 191-215 construction ----
  // Staff classification reuses staffClass166 (admin/ops/auditor/
  // member); architect/identity_reviewer have no staff grant and
  // stay unbound, as in steps 166-190.
  const killSwitch191 = createKillSwitchWiring({
    ...killSwitchDeps,
    resolveActor: (ctx) => ({
      accountId: ctx.accountId,
      tenantId: ctx.tenantId ?? null,
      role: staffClass166(ctx) === "admin" ? "platform_admin"
        : staffClass166(ctx) === "ops" ? "qa_engineer"
        : staffClass166(ctx) === "auditor" ? "security_auditor"
        : "member",
    }),
  });
  const secrets196 = createSecretsWiring({
    ...secretsDeps,
    resolveActor: (ctx) => ({
      accountId: ctx.accountId, tenantId: null,
      role: staffClass166(ctx) === "admin" ? "platform_admin"
        : staffClass166(ctx) === "auditor" ? "security_auditor"
        : "member",
    }),
  });
  // 201-205: accountPort = real identity (exists + not closed);
  // auditPort = real per-tenant audit chain, pre-mutation.
  const verification201 = createVerificationWiring({
    ...verificationDeps,
    ...(verificationDeps.accountPort ? {} : {
      accountPort: {
        getAccountStatus: async (accountId) =>
          await identity.hasAccount(accountId) ? "active" : "closed",
      },
    }),
    ...(verificationDeps.auditPort ? {} : {
      auditPort: {
        record: (event) => tenantAuditAppend({
          tenantId: event.tenantId,
          actorId: event.actorId,
          actorType: "user",
          action: event.type,
          resourceType: "verification_case",
          resourceId: event.caseId,
          outcome: "success",
          metadata: {
            ...(event.subjectType
              ? { subjectType: event.subjectType } : {}),
            ...(event.reasonCode
              ? { reasonCode: event.reasonCode } : {}),
          },
        }),
      },
    }),
    resolveActor: async (ctx) => {
      const roles = [];
      if (staffClass166(ctx) === "admin") roles.push("platform_admin");
      if (ctx.tenantId) {
        const role = await tenant.membershipRole(
          ctx.tenantId, ctx.accountId).catch(() => null);
        if (role === "owner" || role === "admin")
          roles.push("tenant_admin");
      }
      return { accountId: ctx.accountId,
        tenantId: ctx.tenantId ?? null, roles };
    },
  });
  // 206-210: subdomain availability = real tenant slug registry +
  // reserved names; EIIN verification stays unbound by default.
  const onboarding206 = createOnboardingWiring({
    ...onboardingDeps,
    ...(onboardingDeps.now ? {}
      : { now: () => new Date(nowMs()).toISOString() }),
    ...(onboardingDeps.subdomainPort ? {} : {
      subdomainPort: {
        checkAvailable: async (subdomain) => {
          const verdict = await reservedNames.checker(
            { name: subdomain, context: "subdomain" })
            .catch(() => ({ reserved: true }));
          if (verdict.reserved) return false;
          try {
            const slug = await tenant.checkSlugAvailable(subdomain);
            return slug.available === true;
          } catch {
            return false; // reserved/invalid slug: not available
          }
        },
      },
    }),
    resolveActor: (ctx) => ({
      accountId: ctx.accountId,
      isOps: staffClass166(ctx) === "admin" ||
        staffClass166(ctx) === "ops",
      role: staffClass166(ctx) === "admin" ? "platform_admin"
        : staffClass166(ctx) === "ops" ? "ops" : "member",
    }),
  });
  // 211-215: membership-derived class role; auditSink = tenant
  // audit chain (synchronous append, rollback on failure inside
  // the module).
  const CLASS_ROLE_BY_MEMBERSHIP = {
    owner: "owner", admin: "admin", manager: "staff",
    member: "student", viewer: "guardian",
  };
  const classes211 = createClassWiring({
    ...classDeps,
    ...(classDeps.now ? {} : { now: () => new Date(nowMs()) }),
    ...(classDeps.auditSink ? {} : {
      auditSink: (entry) => tenantAuditAppend({
        tenantId: entry.tenantId,
        actorId: entry.actorId,
        actorType: "user",
        action: entry.action,
        resourceType: "academic_class",
        resourceId: entry.classId ?? undefined,
        outcome: "success",
        metadata: { ...(entry.detail ?? {}) },
      }),
    }),
    resolveActor: async (ctx) => {
      const membership = ctx.tenantId
        ? await tenant.membershipRole(ctx.tenantId, ctx.accountId)
            .catch(() => null)
        : null;
      if (ctx.tenantId && !membership)
        throw new HttpError(403, "PERMISSION_DENIED",
          "classes require membership of the bound tenant",
          "এই প্রতিষ্ঠানের সদস্য না হলে ক্লাস ব্যবহার করা যাবে না",
          { reason: "not_tenant_member" });
      return { accountId: ctx.accountId,
        tenantId: ctx.tenantId ?? null,
        role: CLASS_ROLE_BY_MEMBERSHIP[membership] ?? "student" };
    },
  });
  // ---- steps 216-240 construction ----
  // Membership-derived actor shared by the five topics. Invitee and
  // ops hints come from wiring-steps-0216-0240 special handlers:
  // invitee role is forced (no manager power from another tenant),
  // ops is staff-class only. Guardian childIds / routine class and
  // section ids derive from real class/section membership records.
  const academicActor = async (ctx, hint = {}) => {
    if (hint.ops) {
      const staff = staffClass166(ctx);
      return { accountId: ctx.accountId, tenantId: ctx.tenantId ?? null,
        role: "ops", isOps: staff === "admin" || staff === "ops" };
    }
    if (hint.invitee) {
      const account = typeof teacherInvitationDeps.accountDirectory ===
          "function"
        ? await teacherInvitationDeps.accountDirectory(ctx.accountId)
            .catch(() => null)
        : null;
      return { accountId: ctx.accountId,
        tenantId: hint.tenantId ?? ctx.tenantId ?? null,
        role: "invitee",
        email: account?.email ?? null,
        emailVerified: account?.emailVerified === true,
        identityVerified: account?.identityVerified === true };
    }
    const membership = ctx.tenantId
      ? await tenant.membershipRole(ctx.tenantId, ctx.accountId)
          .catch(() => null)
      : null;
    if (ctx.tenantId && !membership)
      throw new HttpError(403, "PERMISSION_DENIED",
        "this section requires membership of the bound tenant",
        "এই প্রতিষ্ঠানের সদস্য না হলে এই অংশ ব্যবহার করা যাবে না",
        { reason: "not_tenant_member" });
    const role = CLASS_ROLE_BY_MEMBERSHIP[membership] ?? "student";
    const actor = { accountId: ctx.accountId,
      tenantId: ctx.tenantId ?? null, role };
    if (ctx.tenantId && (role === "student" || role === "guardian")) {
      const classMembers = [...classes211.service.memberships.values()]
        .filter((m) => m.tenantId === ctx.tenantId &&
          m.status === "active");
      const myClasses = classMembers
        .filter((m) => m.accountId === ctx.accountId)
        .map((m) => m.classId);
      actor.classIds = [...new Set(myClasses)];
      actor.childIds = role === "guardian"
        ? [...new Set(classMembers
            .filter((m) => myClasses.includes(m.classId) &&
              m.role === "student")
            .map((m) => m.accountId))]
        : [];
      actor.sectionIds = [];
      // Section memberships join once sections216 exists (late ref).
      if (sections216Ref) {
        const sectionMembers =
          [...sections216Ref.service.memberships.values()]
            .filter((m) => m.tenantId === ctx.tenantId &&
              m.status === "active");
        actor.sectionIds = [...new Set(sectionMembers
          .filter((m) => m.accountId === ctx.accountId ||
            actor.childIds.includes(m.accountId))
          .map((m) => m.sectionId))];
        if (role === "guardian")
          actor.childIds = [...new Set([...actor.childIds,
            ...sectionMembers
              .filter((m) => actor.sectionIds.includes(m.sectionId))
              .map((m) => m.accountId)])];
      }
    }
    return actor;
  };
  let sections216Ref = null;
  // actionPrefix namespaces a module whose internal audit
  // actions are undotted (publishing "created") into the
  // chain's dot-namespaced form ("publication.created");
  // already-dotted actions pass through unchanged.
  const auditSinkFor = (resourceType, idField,
    actionPrefix = null) => (entry) =>
    tenantAuditAppend({
      tenantId: entry.tenantId, actorId: entry.actorId,
      actorType: "user",
      action: actionPrefix && !entry.action.includes(".")
        ? `${actionPrefix}.${entry.action}` : entry.action,
      resourceType,
      resourceId: entry[idField] ?? undefined, outcome: "success",
      metadata: { ...(entry.detail ?? {}) },
    });
  const classRecord = (classId) =>
    classes211.service.classes.get(classId) ?? null;
  const sections216 = createSectionWiring({
    ...sectionDeps,
    ...(sectionDeps.now ? {} : { now: () => new Date(nowMs()) }),
    ...(sectionDeps.auditSink ? {}
      : { auditSink: auditSinkFor("academic_section", "sectionId") }),
    ...(sectionDeps.classLookup ? {} : {
      classLookup: (tenantId, classId) => {
        const cls = classRecord(classId);
        return cls && cls.tenantId === tenantId ? cls : null;
      },
    }),
    resolveActor: academicActor,
  });
  sections216Ref = sections216;
  const subjects221 = createSubjectWiring({
    ...subjectDeps,
    ...(subjectDeps.now ? {} : { now: () => new Date(nowMs()) }),
    ...(subjectDeps.auditSink ? {}
      : { auditSink: auditSinkFor("academic_subject", "subjectId") }),
    ...(subjectDeps.classDirectory ? {}
      : { classDirectory: (classId) => classRecord(classId) }),
    ...(subjectDeps.enrollmentDirectory ? {} : {
      enrollmentDirectory: (accountId, classId) =>
        [...classes211.service.memberships.values()].some((m) =>
          m.classId === classId && m.accountId === accountId &&
          m.role === "student" && m.status === "active"),
    }),
    ...(subjectDeps.guardianDirectory ? {} : {
      // Guardian truth = guardian + student membership of one class
      // (the classes 211-215 linkage), never a payload claim.
      guardianDirectory: (guardianId, studentId) => {
        const rows = [...classes211.service.memberships.values()]
          .filter((m) => m.status === "active");
        const guardianClasses = new Set(rows
          .filter((m) => m.accountId === guardianId &&
            m.role === "guardian").map((m) => m.classId));
        return rows.some((m) => m.accountId === studentId &&
          m.role === "student" && guardianClasses.has(m.classId));
      },
    }),
    resolveActor: academicActor,
  });
  const routine236 = createRoutineWiring({
    ...routineDeps,
    ...(routineDeps.now ? {} : { now: () => new Date(nowMs()) }),
    ...(routineDeps.auditSink ? {}
      : { auditSink: auditSinkFor("academic_routine", "routineId") }),
    ...(routineDeps.assignmentChecker ? {} : {
      assignmentChecker: ({ tenantId, classId, subjectId, teacherId }) =>
        [...subjects221.service.teacherAssignments.values()].some((a) => {
          if (a.tenantId !== tenantId || a.teacherId !== teacherId ||
              a.status !== "active") return false;
          const link = subjects221.service.classSubjects
            .get(a.classSubjectId);
          return link && link.classId === classId &&
            link.subjectId === subjectId && link.status === "active";
        }),
    }),
    resolveActor: academicActor,
  });
  const teacherInvitations226 = createTeacherInvitationWiring({
    ...teacherInvitationDeps,
    ...(teacherInvitationDeps.now
      ? {} : { now: () => new Date(nowMs()) }),
    ...(teacherInvitationDeps.auditSink ? {} : {
      auditSink: auditSinkFor("teacher_invitation", "invitationId"),
    }),
    ...(teacherInvitationDeps.subjectDirectory ? {} : {
      subjectDirectory: (tenantId, institutionId, subjectId) => {
        const s = subjects221.service.subjects.get(subjectId);
        return Boolean(s && s.tenantId === tenantId &&
          s.institutionId === institutionId && s.status === "active");
      },
    }),
    // notifier / institutionDirectory / accountDirectory: host-only,
    // unbound by default (see header; portsBound states it).
    resolveActor: academicActor,
  });
  const websiteDraft231 = createWebsiteDraftWiring({
    ...websiteDraftDeps,
    ...(websiteDraftDeps.now ? {} : { now: () => new Date(nowMs()) }),
    ...(websiteDraftDeps.auditSink ? {}
      : { auditSink: auditSinkFor("website_draft", "draftId") }),
    resolveActor: academicActor,
  });
  // ---- steps 241-265 construction ----
  // Enriched actor: membership role as above, plus real class/
  // section scope and child links; a manager with teacher proof
  // (class teacher membership, section teacher row, subject
  // teacher assignment) acts as teacher for these topics only.
  const classMembersOf = (tenantId) =>
    [...classes211.service.memberships.values()]
      .filter((m) => m.tenantId === tenantId && m.status === "active");
  const childAccountIdsFor = (tenantId, accountId) => {
    const rows = classMembersOf(tenantId);
    const guardianClasses = new Set(rows
      .filter((m) => m.accountId === accountId && m.role === "guardian")
      .map((m) => m.classId));
    return [...new Set(rows
      .filter((m) => m.role === "student" &&
        guardianClasses.has(m.classId))
      .map((m) => m.accountId))];
  };
  const steps241Actor = async (ctx) => {
    const actor = await academicActor(ctx);
    if (!ctx.tenantId) return actor;
    const rows = classMembersOf(ctx.tenantId);
    const myRows = rows.filter((m) => m.accountId === ctx.accountId);
    const sectionMembers =
      [...sections216.service.memberships.values()]
        .filter((m) => m.tenantId === ctx.tenantId &&
          m.status === "active");
    const sectionTeachers =
      [...sections216.service.teachers.values()]
        .filter((x) => x.tenantId === ctx.tenantId &&
          x.status === "active");
    const assignments =
      [...subjects221.service.teacherAssignments.values()]
        .filter((a) => a.tenantId === ctx.tenantId &&
          a.status === "active" && a.teacherId === ctx.accountId);
    const childIds = actor.role === "guardian"
      ? childAccountIdsFor(ctx.tenantId, ctx.accountId) : [];
    const classIds = new Set([
      ...myRows.map((m) => m.classId),
      ...rows.filter((m) => childIds.includes(m.accountId))
        .map((m) => m.classId),
      ...assignments.map((a) =>
        subjects221.service.classSubjects.get(a.classSubjectId)?.classId)
        .filter(Boolean),
    ]);
    const sectionIds = new Set([
      ...sectionMembers
        .filter((m) => m.accountId === ctx.accountId ||
          childIds.includes(m.accountId))
        .map((m) => m.sectionId),
      ...sectionTeachers
        .filter((x) => x.accountId === ctx.accountId)
        .map((x) => x.sectionId),
    ]);
    const teacherProof = myRows.some((m) => m.role === "teacher") ||
      sectionTeachers.some((x) => x.accountId === ctx.accountId) ||
      assignments.length > 0;
    return { ...actor,
      role: actor.role === "staff" && teacherProof
        ? "teacher" : actor.role,
      userId: ctx.accountId, studentId: ctx.accountId,
      childIds, childStudentIds: childIds,
      childAccountIds: childIds,
      classIds: [...classIds], sectionIds: [...sectionIds] };
  };
  const academicAttendance241 = createAcademicAttendanceWiring({
    ...academicAttendanceDeps,
    ...(academicAttendanceDeps.now
      ? {} : { now: () => new Date(nowMs()) }),
    ...(academicAttendanceDeps.auditSink ? {} : {
      auditSink: auditSinkFor("academic_attendance", "sessionId") }),
    ...(academicAttendanceDeps.rosterChecker ? {} : {
      rosterChecker: ({ tenantId, kind, classId, sectionId }) => {
        if (kind !== "student") return null; // no teacher directory
        if (sectionId) {
          const sec = sections216.service.sections.get(sectionId);
          if (!sec || sec.tenantId !== tenantId) return [];
          return [...sections216.service.memberships.values()]
            .filter((m) => m.sectionId === sectionId &&
              m.status === "active")
            .map((m) => m.accountId);
        }
        const cls = classRecord(classId);
        if (!cls || cls.tenantId !== tenantId) return [];
        return classMembersOf(tenantId)
          .filter((m) => m.classId === classId && m.role === "student")
          .map((m) => m.accountId);
      },
    }),
    // calendarChecker: host-only, unbound by default.
    resolveActor: steps241Actor,
  });
  const notice256 = createNoticeWiring({
    ...noticeDeps,
    ...(noticeDeps.now ? {} : { now: () => new Date(nowMs()) }),
    ...(noticeDeps.auditSink ? {}
      : { auditSink: auditSinkFor("notice", "noticeId") }),
    ...(noticeDeps.audienceChecker ? {} : {
      audienceChecker: ({ tenantId, audience }) => {
        if (audience.kind === "class") {
          const cls = classRecord(audience.classId);
          return Boolean(cls && cls.tenantId === tenantId);
        }
        if (audience.kind === "section") {
          const sec = sections216.service.sections
            .get(audience.sectionId);
          return Boolean(sec && sec.tenantId === tenantId &&
            (!audience.classId || sec.classId === audience.classId));
        }
        return true; // all / role audiences need no store lookup
      },
    }),
    // attachmentChecker: host-only, unbound by default.
    resolveActor: steps241Actor,
  });
  const institutionExam261 = createInstitutionExamWiring({
    ...institutionExamDeps,
    ...(institutionExamDeps.now
      ? {} : { now: () => new Date(nowMs()) }),
    ...(institutionExamDeps.auditSink ? {} : {
      auditSink: auditSinkFor("institution_exam", "examId") }),
    resolveActor: steps241Actor,
  });
  // ---- steps 266-290 construction ----
  const institutionResult266 = createInstitutionResultWiring({
    ...institutionResultDeps,
    ...(institutionResultDeps.now
      ? {} : { now: () => new Date(nowMs()) }),
    ...(institutionResultDeps.auditSink ? {} : {
      auditSink: auditSinkFor("institution_result", "sheetId") }),
    resolveActor: steps241Actor,
  });
  const questionBank271 = createQuestionBankWiring({
    ...questionBankDeps,
    ...(questionBankDeps.now
      ? {} : { now: () => new Date(nowMs()) }),
    ...(questionBankDeps.auditSink ? {} : {
      auditSink: auditSinkFor("question_bank", "questionId") }),
    resolveActor: steps241Actor,
  });
  const certificate276 = createCertificateWiring({
    ...certificateDeps,
    ...(certificateDeps.now
      ? {} : { now: () => new Date(nowMs()) }),
    ...(certificateDeps.auditSink ? {} : {
      auditSink: auditSinkFor("certificate", "certificateId") }),
    resolveActor: steps241Actor,
  });
  // Child-safety actor: teacherOfChildIds from real class teacher
  // membership (students of classes this account teaches); guardian
  // access inside the module comes only from its verified links.
  const childSafetyActor = async (ctx) => {
    const actor = await steps241Actor(ctx);
    if (!ctx.tenantId) return actor;
    const rows = classMembersOf(ctx.tenantId);
    const taughtClasses = new Set(rows
      .filter((m) => m.accountId === ctx.accountId &&
        m.role === "teacher")
      .map((m) => m.classId));
    return { ...actor,
      teacherOfChildIds: [...new Set(rows
        .filter((m) => m.role === "student" &&
          taughtClasses.has(m.classId))
        .map((m) => m.accountId))] };
  };
  const childSafety281 = createChildSafetyWiring({
    ...childSafetyDeps,
    ...(childSafetyDeps.now
      ? {} : { now: () => new Date(nowMs()) }),
    ...(childSafetyDeps.auditSink ? {} : {
      auditSink: auditSinkFor("child_safety", "subjectId") }),
    resolveActor: childSafetyActor,
  });
  // Course actor: map membership role to the course table; age
  // claims from the child-safety store in this tenant (profile
  // birth year + verified guardian link). No profile = unknown
  // age (null), never an invented claim.
  const courseCatalogActor = async (ctx) => {
    const actor = await steps241Actor(ctx);
    const role = actor.role === "admin" ? "institution_admin"
      : actor.role === "owner" || actor.role === "teacher"
        ? actor.role : "learner";
    let ageYears = null, guardianConsent = false;
    if (ctx.tenantId) {
      const child = childSafety281.service.state.children.find(
        (c) => c.tenantId === ctx.tenantId &&
          c.childUserId === ctx.accountId);
      if (child && Number.isSafeInteger(child.birthYear))
        ageYears = new Date(nowMs()).getUTCFullYear() -
          child.birthYear;
      guardianConsent = childSafety281.service.state.guardianLinks
        .some((l) => l.tenantId === ctx.tenantId &&
          l.childUserId === ctx.accountId && l.status === "verified");
    }
    return { ...actor, role,
      isChild: ageYears !== null && ageYears < 18,
      guardianConsent, ageYears };
  };
  const courseCatalog286 = createCourseCatalogWiring({
    ...courseCatalogDeps,
    ...(courseCatalogDeps.now
      ? {} : { now: () => new Date(nowMs()) }),
    ...(courseCatalogDeps.auditSink ? {} : {
      auditSink: auditSinkFor("course_catalog", "courseId") }),
    ageClaimsBound: true,
    // entitlements: host-only, unbound by default.
    resolveActor: courseCatalogActor,
  });
  // ---- steps 291-315 construction ----
  // Verified guardian links only (child-safety store): the
  // class-derived child ids steps241Actor carries are NOT used
  // as guardian proof in this cycle.
  const verifiedChildIdsFor = (tenantId, accountId) =>
    [...new Set(childSafety281.service.state.guardianLinks
      .filter((l) => l.tenantId === tenantId &&
        l.guardianUserId === accountId && l.status === "verified")
      .map((l) => l.childUserId))];
  const ageClaimsFor = (ctx) => {
    let ageYears = null, guardianConsent = false;
    if (ctx.tenantId) {
      const child = childSafety281.service.state.children.find(
        (c) => c.tenantId === ctx.tenantId &&
          c.childUserId === ctx.accountId);
      if (child && Number.isSafeInteger(child.birthYear))
        ageYears = new Date(nowMs()).getUTCFullYear() -
          child.birthYear;
      guardianConsent = childSafety281.service.state.guardianLinks
        .some((l) => l.tenantId === ctx.tenantId &&
          l.childUserId === ctx.accountId && l.status === "verified");
    }
    return { isChild: ageYears !== null && ageYears < 18,
      guardianConsent, ageYears };
  };
  const steps291Actor = (mapRole) => async (ctx) => {
    const actor = await steps241Actor(ctx);
    const childIds = actor.role === "guardian" && ctx.tenantId
      ? verifiedChildIdsFor(ctx.tenantId, ctx.accountId) : [];
    return { ...actor, role: mapRole(actor.role),
      ...ageClaimsFor(ctx),
      childIds, childStudentIds: childIds,
      linkedLearnerIds: childIds };
  };
  const adminOr = (actorRole, rest) =>
    actorRole === "admin" ? "institution_admin" : rest;
  // Real course-catalog enrollment truth: active only. A
  // pending_payment enrollment (paid course, no entitlement
  // port) opens no lesson, progress or assessment attempt.
  const catalogEnrollment = (tenantId, courseId, learnerId) =>
    courseCatalog286.service.state.enrollments.find(
      (e) => e.tenantId === tenantId && e.courseId === courseId &&
        e.learnerId === learnerId) ?? null;
  const lesson291 = createLessonWiring({
    ...lessonDeps,
    ...(lessonDeps.now ? {} : { now: () => nowMs() }),
    ...(lessonDeps.auditSink ? {} : {
      auditSink: auditSinkFor("lesson_experience", "experienceId") }),
    ...(lessonDeps.entitlements ? {} : {
      entitlements: {
        hasLessonAccess: (tenantId, userId, courseId) =>
          catalogEnrollment(tenantId, courseId, userId)
            ?.status === "active",
      } }),
    // exercises/media: host-only, unbound by default.
    ageClaimsBound: true,
    resolveActor: steps291Actor((r) => adminOr(r,
      r === "owner" || r === "teacher" ? r : "learner")),
  });
  const bookCatalog296 = createBookCatalogWiring({
    ...bookCatalogDeps,
    ...(bookCatalogDeps.now ? {} : { now: () => nowMs() }),
    ...(bookCatalogDeps.auditSink ? {} : {
      auditSink: auditSinkFor("book_catalog", "bookId") }),
    // entitlements/fileDelivery: host-only, unbound by default
    // (paid stays pending_payment, file delivery blocked 503).
    ageClaimsBound: true,
    resolveActor: steps291Actor((r) => adminOr(r,
      r === "owner" ? r
        : r === "teacher" ? "author"
          : r === "staff" ? "publisher" : "reader")),
  });
  const progress301 = createProgressWiring({
    ...progressDeps,
    ...(progressDeps.now ? {} : { now: () => nowMs() }),
    ...(progressDeps.auditSink ? {} : {
      auditSink: auditSinkFor("learning_progress", "courseId") }),
    ...(progressDeps.structure ? {} : {
      structure: {
        getCourse: (tenantId, courseId) => {
          const course = courseCatalog286.service.state.courses
            .find((c) => c.tenantId === tenantId &&
              c.id === courseId);
          if (!course) return null;
          const modules = courseCatalog286.service.state.modules
            .filter((m) => m.tenantId === tenantId &&
              m.courseId === courseId)
            .sort((x, y) => x.position - y.position);
          return { id: course.id, titleBn: course.titleBn,
            titleEn: course.titleEn,
            editionNo: course.editionNo ?? null,
            chapters: modules.map((m) => ({
              id: m.id, titleBn: m.titleBn, titleEn: m.titleEn,
              lessons: courseCatalog286.service.state.lessons
                .filter((l) => l.tenantId === tenantId &&
                  l.courseId === courseId && l.moduleId === m.id)
                .sort((x, y) => x.position - y.position)
                .map((l) => ({ id: l.id, titleBn: l.titleBn,
                  titleEn: l.titleEn, kind: l.kind ?? "text",
                  status: "active" })),
            })) };
        },
      } }),
    ...(progressDeps.enrollments ? {} : {
      enrollments: {
        getEnrollment: (tenantId, courseId, learnerId) =>
          catalogEnrollment(tenantId, courseId, learnerId),
        listForLearner: (tenantId, learnerId) =>
          courseCatalog286.service.state.enrollments.filter(
            (e) => e.tenantId === tenantId &&
              e.learnerId === learnerId),
        listForCourse: (tenantId, courseId) =>
          courseCatalog286.service.state.enrollments.filter(
            (e) => e.tenantId === tenantId &&
              e.courseId === courseId),
      } }),
    ...(progressDeps.guardianLinks ? {} : {
      guardianLinks: {
        isVerifiedGuardian: (tenantId, guardianId, learnerId) =>
          verifiedChildIdsFor(tenantId, guardianId)
            .includes(learnerId),
      } }),
    ...(progressDeps.teacherScope ? {} : {
      teacherScope: {
        canViewLearner: (tenantId, teacherId, learnerId) => {
          const rows = classMembersOf(tenantId);
          const taught = new Set(rows
            .filter((m) => m.accountId === teacherId &&
              m.role === "teacher").map((m) => m.classId));
          return rows.some((m) => m.accountId === learnerId &&
            m.role === "student" && taught.has(m.classId));
        },
        listLearners: (tenantId, teacherId) => {
          const rows = classMembersOf(tenantId);
          const taught = new Set(rows
            .filter((m) => m.accountId === teacherId &&
              m.role === "teacher").map((m) => m.classId));
          return [...new Set(rows
            .filter((m) => m.role === "student" &&
              taught.has(m.classId)).map((m) => m.accountId))];
        },
      } }),
    // completionVerifier: host-only, unbound by default.
    resolveActor: steps291Actor((r) => adminOr(r,
      r === "student" || r === "staff" ? "learner" : r)),
  });
  const assessment306 = createAssessmentWiring({
    ...assessmentDeps,
    ...(assessmentDeps.now ? {} : { now: () => nowMs() }),
    ...(assessmentDeps.auditSink ? {} : {
      auditSink: auditSinkFor("course_assessment", "assessmentId") }),
    ...(assessmentDeps.courseAccess ? {} : {
      courseAccess: (tenantId, courseId, learnerId) =>
        catalogEnrollment(tenantId, courseId, learnerId)
          ?.status === "active" }),
    resolveActor: steps291Actor((r) => adminOr(r,
      r === "owner" || r === "teacher" || r === "guardian"
        ? r : "learner")),
  });
  const languageLearning311 = createLanguageLearningWiring({
    ...languageLearningDeps,
    ...(languageLearningDeps.now
      ? {} : { now: () => nowMs() }),
    ...(languageLearningDeps.auditSink ? {} : {
      auditSink: auditSinkFor("language_learning", "pathId") }),
    ...(languageLearningDeps.childSafety ? {} : {
      childSafety: {
        check: ({ tenantId, learnerId, childSuitability,
          minAge }) => {
          const child = childSafety281.service.state.children
            .find((c) => c.tenantId === tenantId &&
              c.childUserId === learnerId);
          if (!child) return { allowed: false };
          const age = Number.isSafeInteger(child.birthYear)
            ? new Date(nowMs()).getUTCFullYear() - child.birthYear
            : null;
          if (childSuitability === "adults_only" &&
              (age === null || age < 18))
            return { allowed: false };
          if (age !== null && age < (minAge ?? 0))
            return { allowed: false };
          if (childSuitability === "guardian_required" &&
              !childSafety281.service.state.guardianLinks.some(
                (l) => l.tenantId === tenantId &&
                  l.childUserId === learnerId &&
                  l.status === "verified"))
            return { allowed: false };
          return { allowed: true };
        },
      } }),
    // contentSource/evidenceVerifier/speechJudge/srsPort:
    // host-only, unbound by default (blocked/unavailable).
    ageClaimsBound: true,
    resolveActor: steps291Actor((r) => adminOr(r,
      r === "owner" || r === "teacher" || r === "guardian"
        ? r : "learner")),
  });
  // ---- steps 316-340 construction ----
  // Guardian link first: its active links join child-safety
  // verified links as the only guardian proof this cycle uses
  // (class-derived child ids are NOT used).
  const guardianLink336 = createGuardianLinkWiring({
    ...guardianLinkDeps,
    ...(guardianLinkDeps.now ? {} : { now: () => nowMs() }),
    ...(guardianLinkDeps.auditSink ? {} : {
      auditSink: auditSinkFor("guardian_link", "subjectId") }),
    // evidencePort: host-only, unbound by default (503).
    resolveActor: steps291Actor((r) => r),
  });
  const verifiedChildIds316 = (tenantId, accountId) =>
    [...new Set([
      ...verifiedChildIdsFor(tenantId, accountId),
      ...guardianLink336.service.state.links
        .filter((l) => l.tenantId === tenantId &&
          l.guardianUserId === accountId && l.status === "active")
        .map((l) => l.studentUserId),
    ])];
  const steps316Actor = (mapRole) => async (ctx) => {
    const actor = await steps241Actor(ctx);
    const childIds = actor.role === "guardian" && ctx.tenantId
      ? verifiedChildIds316(ctx.tenantId, ctx.accountId) : [];
    const age = ageClaimsFor(ctx);
    return { ...actor, role: mapRole(actor.role), ...age,
      ageBand: age.ageYears === null ? undefined
        : age.ageYears < 13 ? "under13"
        : age.ageYears < 18 ? "13-17" : "adult",
      language: ctx.query?.locale === "en" ? "en" : "bn",
      childIds, childStudentIds: childIds,
      linkedLearnerIds: childIds, linkedChildIds: childIds };
  };
  const guardianLinks316 = {
    isVerifiedGuardian: (tenantId, guardianId, learnerId) =>
      verifiedChildIds316(tenantId, guardianId).includes(learnerId),
    isGuardianOf: ({ tenantId, guardianId, learnerId }) =>
      verifiedChildIds316(tenantId, guardianId).includes(learnerId),
  };
  const classLearnersOfTeacher = (tenantId, teacherId) => {
    const rows = classMembersOf(tenantId);
    const taught = new Set(rows
      .filter((m) => m.accountId === teacherId &&
        m.role === "teacher").map((m) => m.classId));
    return [...new Set(rows
      .filter((m) => m.role === "student" &&
        taught.has(m.classId)).map((m) => m.accountId))];
  };
  const teacherScope316 = {
    // Course-scoped summaries intersect class scope with active
    // course enrollment; no courseId means the whole class scope.
    listLearners: (tenantId, teacherId, courseId) => {
      const learners = classLearnersOfTeacher(tenantId, teacherId);
      if (!courseId) return learners;
      return learners.filter((learnerId) =>
        catalogEnrollment(tenantId, courseId, learnerId)
          ?.status === "active");
    },
    canViewLearner: (tenantId, teacherId, learnerId) =>
      classLearnersOfTeacher(tenantId, teacherId)
        .includes(learnerId),
  };
  const practice316 = createPracticeWiring({
    ...practiceDeps,
    ...(practiceDeps.now ? {} : { now: () => nowMs() }),
    ...(practiceDeps.auditSink ? {} : {
      auditSink: auditSinkFor("learning_practice", "sessionId") }),
    ...(practiceDeps.guardianLinks ? {} : {
      guardianLinks: guardianLinks316 }),
    ...(practiceDeps.roster ? {} : {
      roster: { canViewLearner: ({ tenantId, teacherId, learnerId }) =>
        teacherScope316.canViewLearner(tenantId, teacherId,
          learnerId) } }),
    // questionSource/writtenGrader: host-only, unbound by
    // default (503 / pending_review, never invented).
    ageClaimsBound: true,
    resolveActor: steps316Actor((r) => adminOr(r, r)),
  });
  // Mistake attempts: real recorded answers only — practice
  // answers (feedback already revealed to the learner) and
  // assessment answers whose reveal policy already lets the
  // learner see the key. Held/hidden assessment keys never
  // enter the notebook.
  const recordedAttempts316 = (tenantId, learnerId) => {
    const rows = [];
    const practice = practice316.service.state;
    for (const ans of practice.answers) {
      if (ans.tenantId !== tenantId || ans.learnerId !== learnerId ||
          !["correct", "wrong"].includes(ans.outcome)) continue;
      const session = practice.sessions.find(
        (s) => s.id === ans.sessionId);
      const item = practice.items.find((i) =>
        i.tenantId === tenantId && i.setId === session?.setId &&
        i.itemId === ans.itemId);
      if (!item) continue;
      const label = (options, id) =>
        options.find((o) => o.id === id)?.labelEn ?? id;
      let givenAnswer = null, correctAnswer = null;
      if (item.type === "mcq") {
        givenAnswer = label(item.options, ans.normalized?.optionId);
        correctAnswer = label(item.options, item.correctOptionId);
      } else if (item.type === "fill_blank") {
        givenAnswer = ans.normalized?.text ?? null;
        correctAnswer = item.acceptedAnswers[0] ?? null;
      } else if (item.type === "matching") {
        const pairText = (pairs) => item.pairs.map((pr) =>
          `${pr.leftEn ?? pr.leftId}=${pairs?.[pr.leftId] ?? ""}`)
          .join(", ");
        givenAnswer = pairText(ans.normalized?.pairs);
        correctAnswer = item.pairs.map((pr) =>
          `${pr.leftEn ?? pr.leftId}=${pr.rightEn ?? pr.rightId}`)
          .join(", ");
      } else if (item.type === "written") {
        givenAnswer = ans.normalized?.text ?? null;
        correctAnswer = item.modelAnswer;
      }
      rows.push({
        attemptId: ans.id, learnerId,
        courseId: session?.courseId ?? null,
        topicId: ans.topicId, topicTitleBn: ans.topicBn,
        topicTitleEn: ans.topicEn,
        questionId: ans.itemId,
        questionTextBn: item.promptBn, questionTextEn: item.promptEn,
        isCorrect: ans.outcome === "correct",
        givenAnswer, correctAnswer,
        explanationBn: item.explanationBn,
        explanationEn: item.explanationEn,
        recordedAt: ans.answeredAt,
      });
    }
    const assessment = assessment306.service.state;
    for (const attempt of assessment.attempts) {
      if (attempt.tenantId !== tenantId ||
          attempt.learnerId !== learnerId ||
          attempt.status === "in_progress") continue;
      const asm = assessment.assessments.find(
        (x) => x.id === attempt.assessmentId);
      if (!asm) continue;
      const released = asm.resultRelease === "immediate" ||
        asm.resultsReleased;
      const reveal = asm.showAnswers === "after_submit" ||
        (asm.showAnswers === "after_release" && released);
      if (!reveal) continue;
      for (const ans of assessment.answers) {
        if (ans.tenantId !== tenantId ||
            ans.attemptId !== attempt.id) continue;
        const q = assessment.questions.find(
          (x) => x.id === ans.questionId && !x.voided);
        if (!q || q.type === "written" ||
            !(ans.selectedOptionIds?.length > 0)) continue;
        const sel = ans.selectedOptionIds;
        const text = (ids) => ids.map((id) =>
          q.options.find((o) => o.id === id)?.textEn ?? id)
          .join(", ");
        rows.push({
          attemptId: `${attempt.id}.${q.id}`, learnerId,
          courseId: asm.courseId, questionId: q.id,
          questionTextBn: q.promptBn, questionTextEn: q.promptEn,
          isCorrect: sel.length === q.correctOptionIds.length &&
            sel.every((s) => q.correctOptionIds.includes(s)),
          givenAnswer: text(sel),
          correctAnswer: text(q.correctOptionIds),
          explanationBn: q.explanationBn,
          explanationEn: q.explanationEn,
          recordedAt: attempt.submittedAt,
        });
      }
    }
    return rows;
  };
  const mistakeNotebook321 = createMistakeNotebookWiring({
    ...mistakeNotebookDeps,
    ...(mistakeNotebookDeps.now ? {} : { now: () => nowMs() }),
    ...(mistakeNotebookDeps.auditSink ? {} : {
      auditSink: auditSinkFor("mistake_notebook", "learnerId") }),
    ...(mistakeNotebookDeps.attempts ? {} : {
      attempts: { listRecordedAttempts: recordedAttempts316 } }),
    ...(mistakeNotebookDeps.guardianLinks ? {} : {
      guardianLinks: guardianLinks316 }),
    ...(mistakeNotebookDeps.teacherScope ? {} : {
      teacherScope: teacherScope316 }),
    resolveActor: steps316Actor((r) => adminOr(r, r)),
  });
  // Streak activity verification: sourceRef is the recorded row
  // id in the owning store; anything else is not verified.
  const verifyActivity316 = ({ tenantId, learnerId, type,
    sourceRef }) => {
    const practice = practice316.service.state;
    if (type === "practice_completed")
      return practice.sessions.some((s) =>
        s.tenantId === tenantId && s.learnerId === learnerId &&
        s.id === sourceRef && s.status === "completed");
    if (type === "exercise_submitted")
      return practice.answers.some((x) =>
        x.tenantId === tenantId && x.learnerId === learnerId &&
        x.id === sourceRef && x.outcome !== "skipped");
    if (type === "assessment_submitted")
      return assessment306.service.state.attempts.some((x) =>
        x.tenantId === tenantId && x.learnerId === learnerId &&
        x.id === sourceRef && x.status !== "in_progress");
    if (type === "review_completed")
      return mistakeNotebook321.service.state.reviews.some((x) =>
        x.tenantId === tenantId && x.learnerId === learnerId &&
        x.id === sourceRef);
    if (type === "lesson_completed")
      return lesson291.service.state.progress.some((x) =>
        x.tenantId === tenantId && x.learnerId === learnerId &&
        x.id === sourceRef);
    return false;
  };
  const streak326 = createStreakWiring({
    ...streakDeps,
    ...(streakDeps.now ? {} : { now: () => nowMs() }),
    ...(streakDeps.auditSink ? {} : {
      auditSink: auditSinkFor("learning_streak", "learnerId") }),
    ...(streakDeps.activityVerifier ? {} : {
      activityVerifier: { verify: verifyActivity316 } }),
    ...(streakDeps.guardianLinks ? {} : {
      guardianLinks: guardianLinks316 }),
    ...(streakDeps.teacherScope ? {} : {
      teacherScope: teacherScope316 }),
    // learnerProfiles: host-only, unbound by default (declared
    // Asia/Dhaka default, echoed in every answer).
    resolveActor: steps316Actor((r) => adminOr(r, r)),
  });
  const aiTeacher331 = createAiTeacherWiring({
    ...aiTeacherDeps,
    ...(aiTeacherDeps.auditSink ? {} : {
      auditSink: auditSinkFor("ai_teacher", "conversationId") }),
    // provider/lessonSource/examState: host-only, unbound by
    // default (honest 503, never canned answers as AI).
    ageClaimsBound: true,
    resolveActor: steps316Actor((r) =>
      r === "owner" || r === "admin" ? "admin"
        : r === "teacher" ? "teacher"
        : r === "guardian" ? "parent" : "learner"),
  });
  // ---- steps 341-365 construction ----
  // Dashboard ports read the real stores above; nothing is
  // counted from a caller claim. Admission registers with the
  // education modules below, so its source late-binds through
  // this ref (set before the app is returned; a read before
  // then would throw and the section answers unavailable).
  let admission341Ref = null;
  const activeClasses341 = (tenantId) =>
    [...classes211.service.classes.values()]
      .filter((c) => c.tenantId === tenantId && c.status === "active");
  const classStudentIds341 = (tenantId, classId) =>
    [...new Set(classMembersOf(tenantId)
      .filter((m) => m.classId === classId && m.role === "student")
      .map((m) => m.accountId))];
  const classTeacherIds341 = (tenantId, classId) =>
    [...new Set([
      ...classMembersOf(tenantId)
        .filter((m) => m.classId === classId && m.role === "teacher")
        .map((m) => m.accountId),
      ...[...subjects221.service.teacherAssignments.values()]
        .filter((a) => a.tenantId === tenantId &&
          a.classId === classId && a.status === "active")
        .map((a) => a.teacherId),
    ])];
  const catalogLessons341 = (tenantId, courseId) => {
    const modules = courseCatalog286.service.state.modules
      .filter((m) => m.tenantId === tenantId &&
        m.courseId === courseId)
      .sort((x, y) => x.position - y.position);
    const order = new Map(modules.map((m, i) => [m.id, i]));
    return courseCatalog286.service.state.lessons
      .filter((l) => l.tenantId === tenantId &&
        l.courseId === courseId)
      .sort((x, y) =>
        (order.get(x.moduleId) ?? 0) - (order.get(y.moduleId) ?? 0) ||
        x.position - y.position);
  };
  const activeEnrollments341 = (tenantId, learnerId) =>
    courseCatalog286.service.state.enrollments.filter((e) =>
      e.tenantId === tenantId && e.learnerId === learnerId &&
      e.status === "active");
  const enrollmentRows341 = (tenantId, learnerId) =>
    activeEnrollments341(tenantId, learnerId).flatMap((e) => {
      const course = courseCatalog286.service.state.courses
        .find((c) => c.tenantId === tenantId && c.id === e.courseId);
      if (!course) return [];
      const lessons = catalogLessons341(tenantId, course.id);
      const done = new Set(e.completedLessonIds);
      const completed = lessons.filter((l) => done.has(l.id)).length;
      const next = lessons.find((l) => !done.has(l.id)) ?? null;
      return [{
        courseId: course.id, learnerId,
        title: { bn: course.titleBn, en: course.titleEn },
        status: "active",
        totalLessons: lessons.length, completedLessons: completed,
        nextLesson: next ? {
          lessonId: next.id,
          title: { bn: next.titleBn, en: next.titleEn },
          position: lessons.indexOf(next) + 1, completed: false,
        } : null,
      }];
    });
  const publishedSheets341 = (tenantId, institutionId, classId) =>
    institutionResult266.service.state.sheets.filter((s) =>
      s.tenantId === tenantId && s.status === "published" &&
      (institutionId === undefined ||
        s.institutionId === institutionId) &&
      (classId === undefined || s.classId === classId));
  const sheetAggregate341 = (sheets) => {
    let assessed = 0, passed = 0, pctSum = 0;
    for (const sheet of sheets) {
      const rev = sheet.revisions[sheet.revisions.length - 1];
      for (const entry of rev?.entries ?? []) {
        if (entry.status !== "passed" && entry.status !== "failed")
          continue;
        assessed += 1;
        if (entry.status === "passed") passed += 1;
        if (typeof entry.percentage === "number")
          pctSum += entry.percentage;
      }
    }
    return { assessedCount: assessed, passedCount: passed,
      averageScore: assessed === 0 ? null
        : Math.round((pctSum / assessed) * 100) / 100 };
  };
  const steps341Actor = (mapRole) => async (ctx) => {
    const actor = await steps316Actor(mapRole)(ctx);
    return { ...actor, id: ctx.accountId,
      accountId: ctx.accountId, isOps: false };
  };
  const teacherDashboard341 = createTeacherDashboardWiring({
    ...teacherDashboardDeps,
    ...(teacherDashboardDeps.now ? {} : { now: () => nowMs() }),
    ...(teacherDashboardDeps.auditSink ? {} : {
      auditSink: auditSinkFor("teacher_dashboard", "classId") }),
    ...(teacherDashboardDeps.assignments ? {} : {
      assignments: {
        listForTeacher: (tenantId, teacherId) => {
          const rows = [];
          const subjectClasses = new Set();
          for (const a of subjects221.service.teacherAssignments
              .values()) {
            if (a.tenantId !== tenantId ||
                a.teacherId !== teacherId || a.status !== "active")
              continue;
            const cls = classRecord(a.classId);
            const subject = subjects221.service.subjects
              .get(a.subjectId);
            if (!cls || cls.tenantId !== tenantId ||
                cls.status !== "active" || !subject ||
                subject.status !== "active") continue;
            subjectClasses.add(cls.id);
            rows.push({ classId: cls.id, subjectId: subject.id,
              classTitleBn: cls.nameBn, classTitleEn: cls.nameEn,
              subjectTitleBn: subject.nameBn,
              subjectTitleEn: subject.nameEn, status: "active" });
          }
          for (const m of classMembersOf(tenantId)) {
            if (m.accountId !== teacherId || m.role !== "teacher" ||
                subjectClasses.has(m.classId)) continue;
            const cls = classRecord(m.classId);
            if (!cls || cls.status !== "active") continue;
            rows.push({ classId: cls.id, subjectId: null,
              classTitleBn: cls.nameBn, classTitleEn: cls.nameEn,
              status: "active" });
          }
          return rows;
        },
        listForTenant: (tenantId) =>
          activeClasses341(tenantId).map((cls) => ({
            classId: cls.id, subjectId: null,
            classTitleBn: cls.nameBn, classTitleEn: cls.nameEn,
            status: "active" })),
      } }),
    ...(teacherDashboardDeps.roster ? {} : {
      roster: { countForClass: (tenantId, classId) => ({
        learnerCount: classStudentIds341(tenantId, classId).length,
      }) } }),
    ...(teacherDashboardDeps.marking ? {} : {
      marking: {
        // Attempts carry no class link: a pending row is
        // attributed only when its learner sits in exactly one
        // of the scoped classes. Ambiguous rows get no guessed
        // class and are not counted here.
        listPending: (tenantId, { classIds }) => {
          const scoped = new Set(classIds);
          const classOfLearner = (learnerId) => {
            const mine = [...new Set(classMembersOf(tenantId)
              .filter((m) => m.accountId === learnerId &&
                m.role === "student" && scoped.has(m.classId))
              .map((m) => m.classId))];
            return mine.length === 1 ? mine[0] : null;
          };
          const rows = [];
          const assessment = assessment306.service.state;
          for (const attempt of assessment.attempts) {
            if (attempt.tenantId !== tenantId ||
                attempt.status === "in_progress") continue;
            const asm = assessment.assessments.find(
              (x) => x.id === attempt.assessmentId);
            if (!asm) continue;
            const pendingWritten = assessment.questions.some((q) =>
              q.assessmentId === asm.id && q.type === "written" &&
              !q.voided &&
              assessment.answers.some((x) =>
                x.tenantId === tenantId &&
                x.attemptId === attempt.id &&
                x.questionId === q.id && x.text) &&
              !assessment.marks.some((x) =>
                x.tenantId === tenantId &&
                x.attemptId === attempt.id &&
                x.questionId === q.id));
            if (!pendingWritten) continue;
            const classId = classOfLearner(attempt.learnerId);
            if (!classId) continue;
            rows.push({ id: attempt.id, classId, subjectId: null,
              kind: asm.kind, submittedAt: attempt.submittedAt });
          }
          for (const ans of practice316.service.state.answers) {
            if (ans.tenantId !== tenantId ||
                ans.outcome !== "pending_review") continue;
            const classId = classOfLearner(ans.learnerId);
            if (!classId) continue;
            rows.push({ id: ans.id, classId, subjectId: null,
              kind: "other", submittedAt: ans.answeredAt ?? null });
          }
          return rows;
        },
      } }),
    ...(teacherDashboardDeps.weakTopics ? {} : {
      weakTopics: {
        listForClass: (tenantId, classId) => {
          const learners = new Set(
            classStudentIds341(tenantId, classId));
          const byTopic = new Map();
          for (const e of mistakeNotebook321.service.state.entries) {
            if (e.tenantId !== tenantId || !e.topicId ||
                e.status === "learned" ||
                !learners.has(e.learnerId)) continue;
            const row = byTopic.get(e.topicId) ?? {
              topicId: e.topicId, titleBn: e.topicTitleBn,
              titleEn: e.topicTitleEn, learners: new Set(),
              mistakeCount: 0 };
            row.learners.add(e.learnerId);
            row.mistakeCount += e.occurrenceCount ?? 1;
            byTopic.set(e.topicId, row);
          }
          return [...byTopic.values()].map((r) => ({
            topicId: r.topicId, titleBn: r.titleBn,
            titleEn: r.titleEn,
            affectedLearners: r.learners.size,
            mistakeCount: r.mistakeCount }));
        },
      } }),
    ...(teacherDashboardDeps.results ? {} : {
      results: {
        summaryForClass: (tenantId, classId) => {
          const agg = sheetAggregate341(
            publishedSheets341(tenantId, undefined, classId));
          return { assessedLearners: agg.assessedCount,
            averagePercent: agg.averageScore ?? 0 };
        },
      } }),
    // upcoming/widgets: host-only, unbound by default (weekly
    // routine pattern is not dated upcoming; no widget store).
    resolveActor: steps341Actor((r) => adminOr(r, r)),
  });
  const studentDashboard346 = createStudentDashboardWiring({
    ...studentDashboardDeps,
    ...(studentDashboardDeps.now ? {} : { now: () => nowMs() }),
    ...(studentDashboardDeps.auditSink ? {} : {
      auditSink: auditSinkFor("student_dashboard", "learnerId") }),
    ...(studentDashboardDeps.enrollments ? {} : {
      enrollments: { listForLearner: enrollmentRows341 } }),
    ...(studentDashboardDeps.progress ? {} : {
      progress: {
        getSummary: (tenantId, learnerId) => {
          const rows = enrollmentRows341(tenantId, learnerId);
          return {
            completedLessons: rows.reduce(
              (n, r) => n + r.completedLessons, 0),
            totalLessons: rows.reduce(
              (n, r) => n + r.totalLessons, 0) };
        },
      } }),
    ...(studentDashboardDeps.streak ? {} : {
      streak: {
        getSummary: async (tenantId, learnerId) => {
          const view = await streak326.service.getMyStreak(
            { tenantId, userId: learnerId, role: "student" });
          return { currentStreak: view.currentStreak,
            bestStreak: view.bestStreak };
        },
      } }),
    ...(studentDashboardDeps.mistakes ? {} : {
      mistakes: {
        getSummary: (tenantId, learnerId) => {
          const entries = mistakeNotebook321.service.state.entries
            .filter((e) => e.tenantId === tenantId &&
              e.learnerId === learnerId && e.status !== "learned");
          return { openCount: entries.length,
            dueReviewCount: entries.filter((e) =>
              e.nextReviewAt &&
              Date.parse(e.nextReviewAt) <= nowMs()).length };
        },
      } }),
    ...(studentDashboardDeps.languagePath ? {} : {
      languagePath: {
        getSummary: (tenantId, learnerId) => {
          const state = languageLearning311.service.state;
          const enrollment = state.enrollments
            .filter((e) => e.tenantId === tenantId &&
              e.learnerId === learnerId && e.status === "active")
            .sort((x, y) => String(y.enrolledAt)
              .localeCompare(String(x.enrolledAt)))[0];
          if (!enrollment) return null;
          const path = state.paths.find((p) =>
            p.tenantId === tenantId && p.id === enrollment.pathId);
          if (!path) return null;
          const units = state.units.filter((u) =>
            u.tenantId === tenantId && u.pathId === path.id);
          const doneLessons = new Set(state.progress
            .filter((r) => r.tenantId === tenantId &&
              r.learnerId === learnerId && r.pathId === path.id)
            .map((r) => r.lessonId));
          const completedUnits = units.filter((u) => {
            const lessons = state.lessons.filter((l) =>
              l.tenantId === tenantId && l.unitId === u.id);
            return lessons.length > 0 &&
              lessons.every((l) => doneLessons.has(l.id));
          }).length;
          return { languageCode: path.targetLanguage,
            level: path.cefrLevel, completedUnits,
            totalUnits: units.length };
        },
      } }),
    ...(studentDashboardDeps.guardianLinks ? {} : {
      guardianLinks: guardianLinks316 }),
    resolveActor: steps341Actor((r) => r),
  });
  const institutionDashboard351 = createInstitutionDashboardWiring({
    ...institutionDashboardDeps,
    ...(institutionDashboardDeps.now
      ? {} : { now: () => new Date(nowMs()) }),
    ...(institutionDashboardDeps.auditSink ? {} : {
      auditSink: auditSinkFor("institution_dashboard",
        "institutionId") }),
    ...(institutionDashboardDeps.sources ? {} : {
      sources: {
        enrollment: ({ tenantId, institutionId }) => ({
          studentCount: new Set(activeClasses341(tenantId)
            .filter((c) => c.institutionId === institutionId)
            .flatMap((c) => classStudentIds341(tenantId, c.id)))
            .size,
          byBranch: null }),
        teachers: ({ tenantId, institutionId }) => {
          const ids = new Set(activeClasses341(tenantId)
            .filter((c) => c.institutionId === institutionId)
            .flatMap((c) => classTeacherIds341(tenantId, c.id)));
          return { teacherCount: ids.size,
            activeTeacherCount: ids.size };
        },
        classes: ({ tenantId, institutionId }) => ({
          classes: activeClasses341(tenantId)
            .filter((c) => c.institutionId === institutionId)
            .map((c) => ({ classId: c.id, label: c.nameEn,
              branchId: null,
              studentCount:
                classStudentIds341(tenantId, c.id).length,
              teacherCount:
                classTeacherIds341(tenantId, c.id).length,
              courseCount: null })) }),
        courses: ({ tenantId }) => {
          const courses = courseCatalog286.service.state.courses
            .filter((c) => c.tenantId === tenantId &&
              c.status !== "archived");
          return { courseCount: courses.length,
            activeCourseCount: courses.filter(
              (c) => c.status === "published").length };
        },
        results: ({ tenantId, institutionId }) => {
          const sheets = publishedSheets341(tenantId, institutionId);
          const byClass = [...new Set(sheets.map((s) => s.classId))]
            .map((classId) => ({ classId,
              ...sheetAggregate341(
                sheets.filter((s) => s.classId === classId)) }));
          return { ...sheetAggregate341(sheets), byClass };
        },
        admissions: ({ institutionId }) => {
          if (!admission341Ref)
            throw new Error("admission service not registered yet");
          const cycleIds = new Set(
            [...admission341Ref.cycles.values()]
              .filter((c) => c.institutionId === institutionId)
              .map((c) => c.id));
          const apps = [...admission341Ref.applications.values()]
            .filter((a) => cycleIds.has(a.cycleId));
          const count = (statuses) =>
            apps.filter((a) => statuses.includes(a.status)).length;
          return {
            pendingCount: count(["submitted", "under_review",
              "documents_required", "waitlisted"]),
            approvedCount: count(["offered", "accepted", "enrolled"]),
            rejectedCount: count(["rejected"]) };
        },
      } }),
    resolveActor: async (ctx) => {
      const actor = await steps341Actor((r) =>
        r === "owner" ? "institution_owner"
          : r === "admin" ? "institution_admin" : r)(ctx);
      return { ...actor, institutionId: ctx.tenantId ?? null };
    },
  });
  const mobileLessonRows341 = (tenantId, userId, role) => {
    const rows = [];
    const lessonState = (courseId, lesson, done) => {
      if (done.has(lesson.id)) return "completed";
      const evidence = lesson291.service.state.progress.some((r) =>
        r.tenantId === tenantId && r.learnerId === userId &&
        r.courseId === courseId && r.lessonId === lesson.id);
      return evidence ? "in_progress" : "not_started";
    };
    if (role === "teacher") {
      for (const course of courseCatalog286.service.state.courses
          .filter((c) => c.tenantId === tenantId &&
            c.ownerId === userId && c.status !== "archived"))
        for (const lesson of catalogLessons341(tenantId, course.id))
          rows.push({ lessonId: lesson.id, courseId: course.id,
            titleBn: lesson.titleBn, titleEn: lesson.titleEn,
            state: "not_started", positionSeconds: 0 });
      return rows;
    }
    for (const e of activeEnrollments341(tenantId, userId)) {
      const done = new Set(e.completedLessonIds);
      for (const lesson of catalogLessons341(tenantId, e.courseId))
        rows.push({ lessonId: lesson.id, courseId: e.courseId,
          titleBn: lesson.titleBn, titleEn: lesson.titleEn,
          state: lessonState(e.courseId, lesson, done),
          // No recorded position-seconds store exists; 0 is the
          // start, never an invented resume point.
          positionSeconds: 0 });
    }
    return rows;
  };
  const mobileLearning356 = createMobileLearningWiring({
    ...mobileLearningDeps,
    ...(mobileLearningDeps.now ? {} : { now: () => nowMs() }),
    ...(mobileLearningDeps.auditSink ? {} : {
      auditSink: auditSinkFor("mobile_learning", "learnerId") }),
    ...(mobileLearningDeps.lessonCatalog ? {} : {
      lessonCatalog: {
        getMobileHome: ({ tenantId, userId, role }) => ({
          lessons: mobileLessonRows341(tenantId, userId, role) }),
        getLesson: ({ tenantId, userId, role, lessonId }) => {
          const row = mobileLessonRows341(tenantId, userId, role)
            .find((l) => l.lessonId === lessonId);
          if (!row) return null;
          // No media-variant/duration store is bound (lesson
          // media port stays unbound): empty variants and null
          // duration, never an invented URL or length.
          return { ...row, durationSeconds: null,
            mediaVariants: [] };
        },
      } }),
    // progressRecorder/deviceRegistry/pushPort: host-only,
    // unbound by default (completion is evidence-derived;
    // no device registry or push provider exists).
    ...(mobileLearningDeps.guardianLinks ? {} : {
      guardianLinks: guardianLinks316 }),
    resolveActor: steps341Actor((r) => r),
  });
  const emptyStates361 = createEmptyStateWiring({
    ...emptyStateDeps,
    resolveActor: async (ctx) => ({
      accountId: ctx.accountId, id: ctx.accountId,
      userId: ctx.accountId, tenantId: ctx.tenantId ?? null,
      role: staffClass166(ctx) === "admin"
        ? "platform_admin" : "member",
      classIds: [], isOps: false }),
  });
  // ---- steps 366-390 construction ----
  // Bilingual: any signed-in role; platform_admin (gap count)
  // only from the platform.system.configure grant. Preference
  // store stays in-memory by default (preferenceDurable:false).
  const bilingual366 = createBilingualWiring({
    ...bilingualDeps,
    resolveActor: async (ctx) => ({
      accountId: ctx.accountId, id: ctx.accountId,
      userId: ctx.accountId, tenantId: ctx.tenantId ?? null,
      role: staffClass166(ctx) === "admin"
        ? "platform_admin" : "member",
      classIds: [], isOps: false }),
  });
  const offlineDraft371 = createOfflineDraftWiring({
    ...offlineDraftDeps,
    // encryptionKey: host-only, unbound by default
    // (encryptionAtRest:false, never claimed).
    resolveActor: steps341Actor((r) =>
      r === "owner" || r === "admin" ? "institution_admin"
        : r === "staff" ? "creator" : r),
  });
  // Progress-report scope truth: class memberships plus
  // subject teacher assignments (the steps 341-365 roster
  // rule); guardian links verified-only via guardianLinks316.
  const teacherClassIds376 = (tenantId, teacherId) =>
    [...new Set([
      ...classMembersOf(tenantId)
        .filter((m) => m.accountId === teacherId &&
          m.role === "teacher")
        .map((m) => m.classId),
      ...[...subjects221.service.teacherAssignments.values()]
        .filter((a) => a.tenantId === tenantId &&
          a.teacherId === teacherId && a.status === "active")
        .map((a) => a.classId),
    ])];
  const progressReport376 = createProgressReportWiring({
    ...progressReportDeps,
    ...(progressReportDeps.now ? {} : { now: () => nowMs() }),
    ...(progressReportDeps.auditSink ? {} : {
      auditSink: auditSinkFor("progress_report", "reportId") }),
    ...(progressReportDeps.progressSource ? {} : {
      progressSource: {
        // Active enrollments only; a pending_payment
        // enrollment contributes no row.
        listForLearner: (tenantId, learnerId) =>
          enrollmentRows341(tenantId, learnerId).map((r) => ({
            tenantId, learnerId, courseId: r.courseId,
            titleBn: r.title.bn, titleEn: r.title.en,
            lessonsTotal: r.totalLessons,
            lessonsCompleted: r.completedLessons })),
      } }),
    ...(progressReportDeps.assessmentSource ? {} : {
      assessmentSource: {
        // Latest submitted attempt per assessment; released
        // complete scores only, anything else pending.
        listForLearner: (tenantId, learnerId) => {
          const svc = assessment306.service;
          const rows = [];
          for (const asm of svc.state.assessments) {
            if (asm.tenantId !== tenantId) continue;
            const mine = svc.state.attempts.filter((t) =>
              t.tenantId === tenantId &&
              t.assessmentId === asm.id &&
              t.learnerId === learnerId &&
              t.status !== "in_progress")
              .sort((x, y) => y.attemptNo - x.attemptNo);
            if (!mine.length) continue;
            const released = asm.resultRelease === "immediate" ||
              asm.resultsReleased;
            const score = svc.scoreAttempt(asm, mine[0]);
            if (released && score.complete && score.maxTotal > 0)
              rows.push({ tenantId, learnerId,
                assessmentId: asm.id, titleBn: asm.titleBn,
                titleEn: asm.titleEn, score: score.total,
                maxScore: score.maxTotal, status: "released" });
            else
              rows.push({ tenantId, learnerId,
                assessmentId: asm.id, titleBn: asm.titleBn,
                titleEn: asm.titleEn, status: "pending" });
          }
          return rows;
        },
      } }),
    ...(progressReportDeps.mistakeSource ? {} : {
      mistakeSource: {
        summaryForLearner: (tenantId, learnerId) => {
          const entries = mistakeNotebook321.service.state.entries
            .filter((e) => e.tenantId === tenantId &&
              e.learnerId === learnerId);
          const topics = new Map();
          for (const e of entries) {
            if (!e.topicId || e.status === "learned") continue;
            const cur = topics.get(e.topicId) ?? {
              topicId: e.topicId, titleBn: e.topicTitleBn,
              titleEn: e.topicTitleEn, openCount: 0 };
            cur.openCount += 1;
            topics.set(e.topicId, cur);
          }
          return { tenantId, learnerId,
            openCount: entries.filter(
              (e) => e.status !== "learned").length,
            learnedCount: entries.filter(
              (e) => e.status === "learned").length,
            byTopic: [...topics.values()] };
        },
      } }),
    ...(progressReportDeps.guardianLinks ? {} : {
      guardianLinks: guardianLinks316 }),
    ...(progressReportDeps.teacherScope ? {} : {
      teacherScope: {
        listClasses: (tenantId, teacherId) =>
          teacherClassIds376(tenantId, teacherId),
        listLearners: (tenantId, teacherId, classId) =>
          teacherClassIds376(tenantId, teacherId)
            .includes(classId)
            ? classStudentIds341(tenantId, classId) : [],
        isTeacherOfLearner: (tenantId, teacherId, learnerId) =>
          teacherClassIds376(tenantId, teacherId).some(
            (classId) =>
              classStudentIds341(tenantId, classId)
                .includes(learnerId)),
      } }),
    ...(progressReportDeps.classRoster ? {} : {
      classRoster: {
        listLearners: (tenantId, classId) => {
          const cls = classRecord(classId);
          return cls && cls.tenantId === tenantId &&
            cls.status === "active"
            ? classStudentIds341(tenantId, classId) : [];
        },
      } }),
    ...(progressReportDeps.institutionScope ? {} : {
      institutionScope: {
        listLearners: (tenantId) => [...new Set(
          classMembersOf(tenantId)
            .filter((m) => m.role === "student")
            .map((m) => m.accountId))],
      } }),
    // fileExporter: host-only, unbound by default (honest
    // 503 EXPORT_UNAVAILABLE, failed attempt recorded).
    resolveActor: steps341Actor((r) => adminOr(r, r)),
  });
  const digitalShop381 = createDigitalShopWiring({
    ...digitalShopDeps,
    // paymentPort/entitlementPort: host-only, unbound by
    // default (intents stay pending_payment, confirm 503).
    resolveActor: async (ctx) => {
      const actor = await steps341Actor((r) => r)(ctx);
      // Reviewer names map from real tenant grants, re-read
      // per request; no new RBAC catalog code.
      const grants = [];
      if (ctx.tenantId && rbac.can(ctx.accountId,
          "tenant.content.moderate", { tenantId: ctx.tenantId }))
        grants.push("shop.seller.verify", "shop.listing.review",
          "shop.store.suspend");
      if (ctx.tenantId && rbac.can(ctx.accountId,
          "tenant.audit.read", { tenantId: ctx.tenantId }))
        grants.push("shop.audit.read");
      return { ...actor, shopGrants: grants };
    },
  });
  const productCatalog386 = createProductCatalogWiring({
    ...productCatalogDeps,
    ...(productCatalogDeps.now ? {} : { now: () => nowMs() }),
    ...(productCatalogDeps.auditSink ? {} : {
      auditSink: auditSinkFor("product_catalog", "productId") }),
    // entitlements/fileDelivery: host-only, unbound by
    // default (asset delivery honest 503, no invented URL).
    // product_reviewer is not bound: review is a non-owner
    // institution_admin/owner inside the tenant.
    resolveActor: steps341Actor((r) =>
      r === "admin" ? "institution_admin"
        : r === "owner" ? "owner"
        : r === "staff" || r === "teacher" ? "seller"
        : "buyer"),
  });
  // ---- steps 391-415 construction ----
  // Checkout catalog reads the real product-catalog store:
  // recorded price/currency/audience, seller is the recorded
  // owner; only a published row can enter a cart (module
  // re-checks). payment/entitlements: host-only, unbound by
  // default (sessions stay pending_payment, pay honest 503).
  const shopActor391 = steps341Actor((r) =>
    r === "admin" ? "institution_admin"
      : r === "owner" ? "owner"
      : r === "staff" || r === "teacher" ? "seller"
      : "buyer");
  const checkout391 = createCheckoutWiring({
    ...checkoutDeps,
    ...(checkoutDeps.now ? {} : { now: () => nowMs() }),
    ...(checkoutDeps.auditSink ? {} : {
      auditSink: auditSinkFor("checkout", "sessionId") }),
    ...(checkoutDeps.catalog ? {} : {
      catalog: {
        getProduct: ({ tenantId, productId }) => {
          const p = productCatalog386.service.state.products
            .find((x) => x.tenantId === tenantId &&
              x.id === productId);
          if (!p) return null;
          return { id: p.id, tenantId: p.tenantId,
            sellerId: p.ownerId, titleBn: p.titleBn,
            titleEn: p.titleEn, priceMinor: p.priceMinor,
            currency: p.currency, status: p.status,
            audience: p.audience ?? "all_ages",
            minAge: p.minAge ?? 0 };
        },
      } }),
    resolveActor: async (ctx) => ({
      ...(await shopActor391(ctx)), ...ageClaimsFor(ctx) }),
  });
  // Order creation is host-checkout-internal: no user role
  // maps to checkout/system, so POST /orders refuses users.
  // paymentVerifier/entitlement/refund/export ports:
  // host-only, unbound by default (pending / honest 503).
  const order396 = createOrderWiring({
    ...orderDeps,
    ...(orderDeps.now ? {} : { now: () => nowMs() }),
    ...(orderDeps.auditSink ? {} : {
      auditSink: auditSinkFor("order", "orderId") }),
    resolveActor: shopActor391,
  });
  // Refund orderPort/provider/ledger/entitlement: host-only,
  // unbound by default. The order store carries no refund
  // policy version or fee split, so none is invented here —
  // creation answers ORDER_NOT_REFUNDABLE until a
  // policy-bearing order source is bound. Grant names map
  // from real tenant grants, re-read per request.
  const refundFlow401 = createRefundFlowWiring({
    ...refundFlowDeps,
    resolveActor: async (ctx) => {
      const actor = await steps341Actor((r) => r)(ctx);
      const grants = [];
      if (ctx.tenantId && rbac.can(ctx.accountId,
          "tenant.content.moderate", { tenantId: ctx.tenantId }))
        grants.push("shop.refund.ops", "shop.refund.execute");
      if (ctx.tenantId && rbac.can(ctx.accountId,
          "tenant.audit.read", { tenantId: ctx.tenantId }))
        grants.push("shop.refund.audit.read");
      return { ...actor, refundGrants: grants };
    },
  });
  // Publishing before creator profile: profile works read
  // published publications. entitlements/fileDelivery:
  // host-only, unbound by default (delivery honest 503).
  // Review is a non-owner institution_admin/owner;
  // publication_reviewer is not bound to self-registered
  // accounts, and no user is platform ops here.
  const publishing411 = createPublishingWiring({
    ...publishingDeps,
    ...(publishingDeps.now ? {} : { now: () => nowMs() }),
    ...(publishingDeps.auditSink ? {} : {
      auditSink: auditSinkFor("publication", "publicationId",
        "publication") }),
    resolveActor: steps341Actor((r) =>
      r === "admin" ? "institution_admin"
        : r === "owner" ? "owner"
        : r === "staff" || r === "teacher" ? "creator" : r),
  });
  // Creator-profile works bind to the owner's published
  // publications (live snapshot; template -> other, the
  // profile module's kind table) and completed orders to
  // fulfilled orders where the owner is seller — counted
  // from recorded rows. reviews/verification: host-only,
  // unbound by default (reviewSummary null, badge honest
  // 503, never a fabricated rating or badge).
  // Steps 426-430 review service is constructed below; the
  // profile review-summary port late-binds through this ref
  // and counts published review rows for the seller.
  let review426Ref = null;
  const creatorProfile406 = createCreatorProfileWiring({
    ...creatorProfileDeps,
    ...(creatorProfileDeps.now ? {} : { now: () => nowMs() }),
    ...(creatorProfileDeps.auditSink ? {} : {
      auditSink: auditSinkFor("creator_profile", "entityId") }),
    ...(creatorProfileDeps.works ? {} : {
      works: {
        listPublishedWorks: ({ tenantId, ownerId }) =>
          publishing411.service.state.publications
            .filter((p) => p.tenantId === tenantId &&
              p.ownerId === ownerId &&
              p.status === "published" &&
              p.liveVersionNo !== null)
            .map((p) => {
              const snap = publishing411.service.state.versions
                .find((v) => v.tenantId === tenantId &&
                  v.publicationId === p.id &&
                  v.versionNo === p.liveVersionNo)?.snapshot;
              const src = snap ?? p;
              return { slug: p.slug,
                kind: src.kind === "template"
                  ? "other" : src.kind,
                audience: src.audience ?? "all_ages",
                titleBn: src.titleBn, titleEn: src.titleEn };
            }),
      } }),
    ...(creatorProfileDeps.reviews ? {} : {
      reviews: {
        reviewSummary: ({ tenantId, ownerId }) => {
          const rows = (review426Ref?.service.state.reviews ?? [])
            .filter((r) => r.tenantId === tenantId &&
              r.sellerId === ownerId && r.status === "published");
          return { count: rows.length,
            average: rows.length
              ? rows.reduce((sum, r) => sum + r.rating, 0) /
                rows.length
              : null };
        },
      } }),
    ...(creatorProfileDeps.sales ? {} : {
      sales: {
        completedOrderCount: ({ tenantId, ownerId }) =>
          order396.service.state.orders.filter((o) =>
            o.tenantId === tenantId &&
            o.sellerId === ownerId &&
            o.status === "fulfilled").length,
      } }),
    resolveActor: async (ctx) => ({
      ...(await steps341Actor((r) =>
        r === "admin" ? "institution_admin"
          : r === "owner" ? "owner"
          : r === "staff" || r === "teacher" ? "creator"
          : r)(ctx)),
      ...ageClaimsFor(ctx) }),
  });
  // ---- steps 416-440 construction ----
  // Earning ledger: own-ledger reads only for tenant users.
  // Internal posting (ledger_system) and ops adjustments /
  // reconcile need platform ops, which no tenant user is —
  // those routes refuse every signed-in user, so money is
  // never posted or adjusted by a user claim.
  const earningLedger416 = createEarningLedgerWiring({
    ...earningLedgerDeps,
    ...(earningLedgerDeps.now ? {} : { now: () => nowMs() }),
    ...(earningLedgerDeps.auditSink ? {} : {
      auditSink: auditSinkFor("earning_ledger", "id") }),
    resolveActor: steps341Actor((r) =>
      r === "admin" ? "institution_admin"
        : r === "owner" ? "owner" : "creator"),
  });
  // Creator payout identity/KYC, ledger hold and licensed
  // provider: host-only, unbound by default (method add and
  // payout request honest 503 KYC_UNAVAILABLE, balance
  // null-unknown, nothing is ever marked paid).
  // institution_admin/owner act as ops inside their tenant
  // per the module table; four-eyes stays in the module.
  const creatorPayout421 = createCreatorPayoutWiring({
    ...creatorPayoutDeps,
    ...(creatorPayoutDeps.now ? {} : { now: () => nowMs() }),
    ...(creatorPayoutDeps.auditSink ? {} : {
      auditSink: auditSinkFor("creator_payout", "entityId") }),
    resolveActor: async (ctx) => ({
      ...(await steps341Actor((r) =>
        r === "admin" ? "institution_admin"
          : r === "owner" ? "owner" : "creator")(ctx)),
      ...ageClaimsFor(ctx) }),
  });
  // Review purchase verification + reputation: host-only,
  // unbound by default (creation honest 503, aggregate
  // count 0 / average null, reputation outbox pending).
  // review_moderator is not bound to self-registered
  // accounts and purchase-refunded is system-only, so both
  // refuse tenant users.
  const review426 = createReviewWiring({
    ...reviewDeps,
    ...(reviewDeps.now ? {} : { now: () => nowMs() }),
    ...(reviewDeps.auditSink ? {} : {
      auditSink: auditSinkFor("review", "reviewId", "review") }),
    resolveActor: steps341Actor((r) =>
      r === "admin" ? "institution_admin"
        : r === "owner" ? "owner"
        : r === "staff" || r === "teacher" ? "creator" : r),
  });
  review426Ref = review426;
  // Proposal before freelance work: freelance proposal stats
  // count live proposals through the proposal service, and
  // the proposal jobPort reads the freelance-work store
  // (late ref). Escrow/reputation/portfolio: host-only,
  // unbound by default (acceptance honest 503, no contract,
  // reputation null, proof unverified_no_port).
  let freelanceWork431Ref = null;
  const proposal436 = createProposalWiring({
    ...proposalDeps,
    ...(proposalDeps.jobPort ? {} : {
      jobPort: {
        getJob: ({ tenantId, jobId }) => {
          const j = freelanceWork431Ref?.service.state.jobs
            .find((x) => x.tenantId === tenantId && x.id === jobId);
          if (!j) return null;
          const total = j.budgetType === "fixed"
            ? j.budgetMinor
            : (j.hourlyRateMinor !== null && j.maxHours !== null
              ? j.hourlyRateMinor * j.maxHours : null);
          return { id: j.id, tenantId: j.tenantId,
            ownerId: j.clientId, status: j.status,
            currency: j.currency, budgetMinor: total,
            expiresAt: j.proposalDeadline, singleHire: true };
        },
      } }),
    resolveActor: steps341Actor((r) => r),
  });
  // Freelance payment verification / escrow / completion /
  // proposer consent: host-only, unbound by default (publish
  // / start / complete honest 503, job stays draft, never
  // escrow-funded or hired). adultVerified only from a
  // recorded age of 18+ in the child-safety store; unknown
  // age is not adult verification. The owner moderates
  // others' jobs per the module table (self-moderation
  // refused in the module).
  const freelanceWork431 = createFreelanceWorkWiring({
    ...freelanceWorkDeps,
    ...(freelanceWorkDeps.now ? {} : { now: () => nowMs() }),
    ...(freelanceWorkDeps.auditSink ? {} : {
      auditSink: auditSinkFor("freelance_job", "jobId",
        "freelance") }),
    ...(freelanceWorkDeps.proposalStats ? {} : {
      proposalStats: {
        stats: async ({ tenantId, jobId }) => {
          const job = freelanceWork431Ref?.service.state.jobs
            .find((x) => x.tenantId === tenantId && x.id === jobId);
          if (!job) return { count: 0, proposerIds: [] };
          const rows = await proposal436.service.listForJob({
            tenantId, actorId: job.clientId, jobId });
          const live = rows.filter((r) =>
            r.state === "submitted" || r.state === "in_discussion");
          return { count: live.length,
            proposerIds: [...new Set(
              live.map((r) => r.proposerId))] };
        },
      } }),
    resolveActor: async (ctx) => {
      const actor = await steps341Actor((r) =>
        r === "admin" ? "institution_admin"
          : r === "owner" ? "owner" : "client")(ctx);
      const age = ageClaimsFor(ctx);
      return { ...actor, ...age,
        adultVerified: age.ageYears !== null && age.ageYears >= 18 };
    },
  });
  freelanceWork431Ref = freelanceWork431;
  // ---- steps 441-465 construction ----
  // No tenant user is escrow/dispute ops, a mediator/decider,
  // a reputation moderator/ingestor or a portfolio moderator:
  // actorRole is "member" and isModerator/isOps stay false
  // until a real staff/moderator grant exists, so ops,
  // decider-assignment, ingestion, moderation and formula
  // routes refuse tenant users. Membership itself is still
  // re-read per request by steps341Actor.
  const memberActor441 = steps341Actor(() => "member");
  // Escrow contract + provider: host-only, unbound by
  // default (creation honest 503 CONTRACT_UNAVAILABLE, list
  // counted-empty, nothing is ever held/released/refunded).
  const escrowStatus441 = createEscrowStatusWiring({
    ...escrowStatusDeps,
    ...(escrowStatusDeps.clock ? {}
      : { clock: () => nowMs() }),
    resolveActor: memberActor441,
  });
  // Dispute contract + escrow freeze/settle/unfreeze + scan:
  // host-only, unbound by default (opening honest 503, list
  // counted-empty, a decision could never read paid).
  const dispute446 = createDisputeWiring({
    ...disputeDeps,
    ...(disputeDeps.clock ? {} : { clock: () => nowMs() }),
    resolveActor: memberActor441,
  });
  // Reputation-link source verification: host-only, unbound
  // by default (ingestion refuses tenant users and would
  // answer honest 503, score null). Audit binds to the
  // tenant chain; slugPort reads published creator profiles
  // only (recorded owner is the subject, no profile is an
  // honest 404).
  const reputationLink451 = createReputationLinkWiring({
    ...reputationLinkDeps,
    ...(reputationLinkDeps.now ? {}
      : { now: () => nowMs() }),
    ...(reputationLinkDeps.auditSink ? {} : {
      auditSink: auditSinkFor("reputation_link", "eventId",
        "reputation_link") }),
    ...(reputationLinkDeps.slugPort ? {} : {
      slugPort: {
        resolveSlug: ({ tenantId, slug }) => {
          const p = creatorProfile406.service
            .profileBySlug(tenantId, slug);
          if (!p || p.status !== "published") return null;
          return { tenantId, subjectId: p.ownerId };
        },
      } }),
    resolveActor: memberActor441,
  });
  // Portfolio file + verified-work: host-only, unbound by
  // default (platform-completed claim and media honest 503,
  // badge null). Creation carries the actor's recorded
  // creator slug only, never a body-claimed slug.
  const portfolioItems456 = createPortfolioItemWiring({
    ...portfolioItemDeps,
    ...(portfolioItemDeps.clock ? {}
      : { clock: () => nowMs() }),
    ...(portfolioItemDeps.resolveCreatorSlug ? {} : {
      resolveCreatorSlug: (ctx, actor) =>
        creatorProfile406.service.state.profiles.find((p) =>
          p.tenantId === actor.tenantId &&
          p.ownerId === ctx.accountId)?.slug ?? null }),
    resolveActor: memberActor441,
  });
  // Personal-project file scanner: host-only, unbound by
  // default (attachment unverified_no_port, download not
  // allowed). Share recipients must be recorded members of
  // the same tenant.
  const personalProject461 = createPersonalProjectWiring({
    ...personalProjectDeps,
    ...(personalProjectDeps.userDirectory ? {} : {
      userDirectory: async ({ tenantId, userId }) => {
        const role = await tenant.membershipRole(tenantId, userId)
          .catch(() => null);
        return role ? { exists: true, tenantId } : null;
      } }),
    resolveActor: memberActor441,
  });
  // ---- steps 466-490 construction ----
  // Seller surfaces: owner/admin/staff/teacher act as
  // seller inside their tenant (seller-borne coupons,
  // seller summary); everyone else is promoter/buyer. No
  // tenant user is affiliate ops, a platform coupon
  // creator, a forum moderator or a community moderator.
  // Verified-adult sources stay unbound: adultVerified is
  // false and ageBand is "unknown" for every tenant user
  // (a recorded birth year is not adult verification), so
  // community-group answers ADULT_ONLY and forum writing
  // answers AGE_RESTRICTED until a real source is bound.
  const sellerActor466 = steps341Actor((r) =>
    r === "owner" || r === "admin" || r === "staff" ||
    r === "teacher" ? "seller" : "promoter");
  const buyerActor466 = steps341Actor((r) =>
    r === "owner" || r === "admin" || r === "staff" ||
    r === "teacher" ? "seller" : "buyer");
  const memberActor466 = async (ctx) => {
    const actor = await steps341Actor(() => "member")(ctx);
    return { ...actor, adultVerified: false,
      ageBand: "unknown", isModerator: false,
      isPlatformModerator: false };
  };
  // Affiliate catalog/sale/refund/identity-risk: host-only,
  // unbound by default (link creation honest 503
  // CATALOG_UNAVAILABLE, earnings counted-empty, no
  // commission is ever invented).
  const affiliate466 = createAffiliateWiring({
    ...affiliateDeps,
    ...(affiliateDeps.now ? {} : { now: () => nowMs() }),
    resolveActor: sellerActor466,
  });
  // Coupon catalog/order/ledger: host-only, unbound by
  // default (quote honest 503 CATALOG_UNAVAILABLE,
  // redemption honest 503 ORDER_UNAVAILABLE). Audit binds
  // to the tenant chain, fail-closed inside the module.
  const coupon471 = createCouponWiring({
    ...couponDeps,
    ...(couponDeps.now ? {} : { now: () => nowMs() }),
    ...(couponDeps.auditSink ? {} : {
      auditSink: auditSinkFor("coupon", "couponId",
        "coupon") }),
    resolveActor: buyerActor466,
  });
  // Bundle catalog/consent/payment/entitlement/refund/
  // notify: host-only, unbound by default (creation honest
  // 503 CATALOG_PORT_UNBOUND, lists counted-empty, nothing
  // is ever entitled or paid). Proposed bundle codes ride
  // existing catalog gates only, re-read per request.
  const bundle476 = createBundleWiring({
    ...bundleDeps,
    ...(bundleDeps.canCheck ? {} : {
      canCheck: (accountId, existingGate, tenantId) =>
        rbac.can(accountId, existingGate, { tenantId }) }),
    resolveActor: memberActor466,
  });
  const communityGroup481 = createCommunityGroupWiring({
    ...communityGroupDeps,
    ...(communityGroupDeps.now ? {}
      : { now: () => nowMs() }),
    resolveActor: memberActor466,
  });
  // Forum membership/reputation/search/author-activity:
  // host-only, unbound by default (private-group
  // categories fail closed, reputation/search
  // not_connected, public reads counted-empty).
  const forum486 = createForumWiring({
    ...forumDeps,
    resolveActor: memberActor466,
  });
  // ---- steps 491-515 construction ----
  // Membership + child-safety age band re-read per request;
  // unknown age stays "unknown" (never proven adult), so
  // child-safety gates stay closed. Moderator grant absent
  // = denied: every moderator/reviewer/ops/system/platform
  // flag is false for tenant users until a real staff grant
  // exists. Search tenant admin only from owner/admin
  // membership; fraud role stays "member" (never internal,
  // risk reviewer or platform admin).
  const memberActor491 = async (ctx) => {
    const actor = await steps341Actor(() => "member")(ctx);
    return { ...actor,
      ageBand: actor.ageBand === "adult" ? "adult"
        : actor.ageBand === "under13" ||
          actor.ageBand === "13-17" ? "minor" : "unknown",
      isModerator: false, isPlatformModerator: false,
      isReviewer: false, isPlatformAdmin: false,
      isOps: false, isSystem: false };
  };
  const searchActor506 = async (ctx) => {
    const actor = await steps341Actor((r) =>
      r === "owner" || r === "admin" ? "tenant_admin"
        : "member")(ctx);
    return { ...actor,
      ageBand: actor.ageBand === "adult" ? "adult"
        : actor.ageBand === "under13" ||
          actor.ageBand === "13-17" ? "minor" : "unknown",
      isModerator: false, isPlatformModerator: false,
      isReviewer: false, isPlatformAdmin: false,
      isOps: false, isSystem: false };
  };
  // Chat context/delivery/notification/file: host-only,
  // unbound by default (creation honest 503
  // CONTEXT_REQUIRED, no delivery is ever claimed).
  const chatCore491 = createChatCoreWiring({
    ...chatCoreDeps,
    resolveActor: memberActor491,
  });
  // Moderation content/effect/reputation/notify: host-only,
  // unbound by default (filing honest 503
  // CONTENT_PORT_NOT_CONNECTED, no case invented).
  const moderation496 = createModerationWiring({
    ...moderationDeps,
    resolveActor: memberActor491,
  });
  // Report resolver/executor/notifier/evidence: host-only,
  // unbound by default (filing honest 503
  // TARGET_UNVERIFIABLE, my-reports counted-empty).
  const reportSystem501 = createReportSystemWiring({
    ...reportSystemDeps,
    resolveActor: memberActor491,
  });
  // Search source: host-only, unbound by default (results
  // counted-empty, reindex honest 503 NOT_CONNECTED).
  const searchQuality506 = createSearchQualityWiring({
    ...searchQualityDeps,
    resolveActor: searchActor506,
  });
  // Fraud audit binds to the tenant chain, fail-closed
  // inside the module; internal/reviewer surfaces refuse
  // tenant users (role "member").
  const fraudPrevention511 = createFraudPreventionWiring({
    ...fraudPreventionDeps,
    ...(fraudPreventionDeps.now ? {}
      : { now: () => nowMs() }),
    ...(fraudPreventionDeps.auditPort ||
        fraudPreventionDeps.service ? {} : {
      auditPort: {
        record: (entry) => tenantAuditAppend({
          tenantId: entry.tenantId,
          actorId: entry.actorId ?? entry.actorHash,
          actorType: "user",
          action: entry.action,
          resourceType: "risk_assessment",
          resourceId: entry.assessmentId ?? undefined,
          outcome: "success",
          metadata: {
            ...(entry.decision ? { decision: entry.decision } : {}),
            ...(entry.outcome ? { outcome: entry.outcome } : {}),
            ...(entry.reasonCode
              ? { reasonCode: entry.reasonCode } : {}),
            ...(entry.ruleVersion !== undefined
              ? { ruleVersion: entry.ruleVersion } : {}),
            ...(entry.count !== undefined
              ? { count: entry.count } : {}),
          },
        }),
      } }),
    resolveActor: memberActor491,
  });
  // ---- steps 516-540 construction ----
  // Membership + child-safety age band re-read per
  // request; unknown age stays "unknown" (never proven
  // adult), so the ads audience is "unknown" and nothing
  // is served, and booking child-safety gates stay
  // closed. Staff grant absent = denied: reviewer,
  // platform, marketplace-admin, billing and internal
  // roles are never minted for tenant users.
  const adsActor516 = async (ctx) => {
    const actor = await steps341Actor((r) =>
      r === "owner" || r === "admin" || r === "staff" ||
      r === "teacher" ? "advertiser" : "viewer")(ctx);
    return { ...actor,
      audience: actor.ageBand === "adult" ? "adult"
        : "unknown",
      ageBand: actor.ageBand === "adult" ? "adult"
        : actor.ageBand === "under13" ||
          actor.ageBand === "13-17" ? "minor" : "unknown" };
  };
  const analyticsActor521 = async (ctx) => {
    const actor = await steps341Actor((r) =>
      r === "owner" || r === "admin" ? "institution_admin"
        : r === "teacher" ? "teacher" : "member")(ctx);
    return { ...actor,
      ageBand: actor.ageBand === "adult" ? "adult"
        : actor.ageBand === "under13" ||
          actor.ageBand === "13-17" ? "minor" : "unknown" };
  };
  const vendorActor526 = async (ctx) => {
    const actor = await steps341Actor((r) =>
      r === "owner" || r === "admin" || r === "staff" ||
      r === "teacher" ? "seller" : "buyer")(ctx);
    return { ...actor,
      ageBand: actor.ageBand === "adult" ? "adult"
        : actor.ageBand === "under13" ||
          actor.ageBand === "13-17" ? "minor" : "unknown" };
  };
  const membershipActor531 = async (ctx) => {
    const actor = await steps341Actor((r) =>
      r === "owner" || r === "admin" ? "institution_admin"
        : "member")(ctx);
    return { ...actor,
      ageBand: actor.ageBand === "adult" ? "adult"
        : actor.ageBand === "under13" ||
          actor.ageBand === "13-17" ? "minor" : "unknown" };
  };
  const bookingActor536 = async (ctx) => {
    const actor = await steps341Actor((r) =>
      r === "owner" || r === "admin" ? "institution_admin"
        : r === "teacher" ? "teacher" : "learner")(ctx);
    return { ...actor,
      ageBand: actor.ageBand === "adult" ? "adult"
        : actor.ageBand === "under13" ||
          actor.ageBand === "13-17" ? "minor" : "unknown",
      guardianConsent: actor.guardianConsent === true };
  };
  const auditChainFor = (resourceType) => (entry) =>
    tenantAuditAppend({
      tenantId: entry.tenantId,
      actorId: entry.actorId ?? entry.accountId ?? "system",
      actorType: "user",
      // Module actions without a namespace (analytics
      // overview_read, vendor application_submitted) gain
      // the resource namespace the audit chain requires.
      action: entry.action.includes(".") ? entry.action
        : `${resourceType}.${entry.action}`,
      resourceType,
      resourceId: entry.campaignId ?? entry.subjectId ??
        entry.eventName ?? undefined,
      outcome: "success",
      metadata: {
        ...(entry.role ? { role: entry.role } : {}),
        ...(entry.detail && typeof entry.detail === "object"
          ? Object.fromEntries(Object.entries(entry.detail)
              .filter(([, v]) =>
                ["string", "number", "boolean"]
                  .includes(typeof v)))
          : {}),
      },
    });
  // Ads payment/bot signal: host-only, unbound by
  // default (funding honest 503 PAYMENT_NOT_BOUND, no
  // bot verdict claimed). Audit binds to the tenant
  // chain, fail-closed inside the module.
  const adsStructure516 = createAdsStructureWiring({
    ...adsStructureDeps,
    ...(adsStructureDeps.now ? {} : { now: () => nowMs() }),
    ...(adsStructureDeps.auditPort ||
        adsStructureDeps.service ? {} : {
      auditPort: { record: auditChainFor("ad_campaign") } }),
    resolveActor: adsActor516,
  });
  // Analytics producers/scope source: host-only, unbound
  // by default (counted recorded events only, scoped
  // teacher reads fail closed). Audit binds to the
  // tenant chain, fail-closed inside the module.
  const analyticsCore521 = createAnalyticsCoreWiring({
    ...analyticsCoreDeps,
    ...(analyticsCoreDeps.audit ||
        analyticsCoreDeps.service ? {} : {
      audit: auditChainFor("analytics_read") }),
    resolveActor: analyticsActor521,
  });
  // Multi-vendor order/refund/payout: host-only, unbound
  // by default (payout honest PAYOUT_UNAVAILABLE, sale/
  // refund internal paths refuse tenant users). Audit
  // binds to the tenant chain, fail-closed.
  const multiVendor526 = createMultiVendorWiring({
    ...multiVendorDeps,
    ...(multiVendorDeps.auditSink ||
        multiVendorDeps.service ? {} : {
      auditSink: auditChainFor("multi_vendor") }),
    resolveActor: vendorActor526,
  });
  // Membership payment/refund: host-only, unbound by
  // default (join pending_payment, zero entitlement,
  // confirmation honest 503; no plan without a platform
  // grant, plan list counted-empty).
  const membership531 = createMembershipWiring({
    ...membershipDeps,
    ...(membershipDeps.now ? {} : { now: () => nowMs() }),
    resolveActor: membershipActor531,
  });
  // Booking payment/refund: host-only, unbound by
  // default (paid confirmation honest
  // PAYMENT_PORT_UNBOUND, refunds pending/owed).
  const onlineBooking536 = createOnlineBookingWiring({
    ...onlineBookingDeps,
    ...(onlineBookingDeps.now ? {} : { now: () => nowMs() }),
    resolveActor: bookingActor536,
  });
  // ---- steps 541-565 construction ----
  // Membership + child-safety age band re-read per
  // request; unknown age stays "unknown" (never proven
  // adult), so adults-only podcast audiences and event
  // registration stay closed. Staff grant absent =
  // denied: platform, content-manager, reviewer,
  // security, docs-maintainer and super-admin roles are
  // never minted for tenant users. Theme/plugin
  // privileged members develop on the submission surface
  // and own sites on the site surface (path-derived,
  // membership-gated); review still needs a grant nobody
  // here holds. Other members carry no developer-module
  // role and are refused there.
  const ageBand541 = (actor) =>
    actor.ageBand === "adult" ? "adult"
      : actor.ageBand === "under13" ||
        actor.ageBand === "13-17" ? "minor" : "unknown";
  const privileged541 = (r) =>
    r === "owner" || r === "admin" || r === "staff" ||
    r === "teacher";
  const podcastActor541 = async (ctx) => {
    const actor = await steps341Actor((r) =>
      r === "owner" || r === "admin" ? "institution_admin"
        : r === "staff" || r === "teacher" ? "creator"
          : "listener")(ctx);
    return { ...actor, ageBand: ageBand541(actor),
      guardianConsent: actor.guardianConsent === true };
  };
  const onlineEventActor546 = async (ctx) => {
    const actor = await steps341Actor((r) =>
      r === "owner" || r === "admin" ? "institution_admin"
        : r === "teacher" ? "teacher"
          : r === "staff" ? "organizer" : "learner")(ctx);
    return { ...actor, ageBand: ageBand541(actor),
      guardianConsent: actor.guardianConsent === true };
  };
  const themeActor551 = async (ctx) => {
    const actor = await steps341Actor((r) => r)(ctx);
    const role = !privileged541(actor.role) ? "member"
      : String(ctx.path ?? "").includes("/developer/themes")
        ? "theme_developer" : "site_owner";
    return { ...actor, role, ageBand: ageBand541(actor) };
  };
  const pluginActor556 = async (ctx) => {
    const actor = await steps341Actor((r) => r)(ctx);
    const role = !privileged541(actor.role) ? "member"
      : String(ctx.path ?? "").includes("/developer/plugins")
        ? "plugin_developer" : "site_owner";
    return { ...actor, role, ageBand: ageBand541(actor) };
  };
  const sdkActor561 = async (ctx) => {
    const actor = await steps341Actor((r) =>
      privileged541(r) ? "developer" : "member")(ctx);
    return { ...actor, ageBand: ageBand541(actor) };
  };
  // Podcast file/stream/entitlement: host-only, unbound
  // by default (media/stream/members access honest 503,
  // episodes stay draft, nothing served).
  const podcast541 = createPodcastWiring({
    ...podcastDeps,
    ...(podcastDeps.now ? {} : { now: () => nowMs() }),
    resolveActor: podcastActor541,
  });
  // Online-event payment/refund: host-only, unbound by
  // default (paid confirmation honest
  // PAYMENT_PORT_UNBOUND, refunds pending/owed).
  const onlineEvent546 = createOnlineEventWiring({
    ...onlineEventDeps,
    ...(onlineEventDeps.now ? {} : { now: () => nowMs() }),
    resolveActor: onlineEventActor546,
  });
  // Theme entitlement: host-only, unbound by default
  // (paid apply honest ENTITLEMENT_UNBOUND, nothing
  // applied; review/publish need grants not held here).
  const themeStructure551 = createThemeStructureWiring({
    ...themeStructureDeps,
    resolveActor: themeActor551,
  });
  // Plugin handlers/host API: host-only, unbound by
  // default (invoke honest HANDLER_UNBOUND, unbound
  // capability absent from the context).
  const pluginSandbox556 = createPluginSandboxWiring({
    ...pluginSandboxDeps,
    resolveActor: pluginActor556,
  });
  // SDK site/content/capability ports: host-only,
  // unbound by default (honest PORT_UNBOUND; key
  // identity itself is verified by the module).
  const sdk561 = createSdkWiring({
    ...sdkDeps,
    ...(sdkDeps.now ? {} : { now: () => nowMs() }),
    resolveActor: sdkActor561,
  });
  // ---- steps 566-590 construction ----
  // Membership + child-safety age band re-read per
  // request; unknown age stays "unknown" (never proven
  // adult). Staff grant absent = denied: reviewer,
  // security-operator, directory-manager and super-admin
  // roles are never minted for tenant users, and the
  // review-queue reviewer grant port stays unbound, so
  // directory sync, copy-hold release, queue decisions
  // and version approval all refuse tenant users.
  // Privileged members develop on the developer surface
  // and own sites on the versioning installation
  // surface (path-derived, membership-gated); directory
  // members consume the catalogue as site_owner with no
  // admin power. Other members carry no developer-
  // module role and are refused there.
  const developerActor566 = async (ctx) => {
    const actor = await steps341Actor((r) =>
      privileged541(r) ? "developer" : "member")(ctx);
    return { ...actor, ageBand: ageBand541(actor),
      guardianConsent: actor.guardianConsent === true };
  };
  const directoryActor581 = async (ctx) => {
    const actor = await steps341Actor((r) =>
      privileged541(r) ? "developer" : "site_owner")(ctx);
    return { ...actor, ageBand: ageBand541(actor),
      guardianConsent: actor.guardianConsent === true };
  };
  const versioningActor586 = async (ctx) => {
    const actor = await steps341Actor((r) => r)(ctx);
    const role = !privileged541(actor.role) ? "member"
      : String(ctx.path ?? "").includes(
          "/developer/versioning/installations")
        ? "site_owner" : "developer";
    return { ...actor, role, ageBand: ageBand541(actor),
      guardianConsent: actor.guardianConsent === true };
  };
  // CLI submission/preview ports: host-only, unbound by
  // default (submit/preview honest PORT_UNBOUND).
  const cli566 = createCliWiring({
    ...cliDeps,
    ...(cliDeps.now ? {} : { now: () => nowMs() }),
    resolveActor: developerActor566,
  });
  // Submission package port: host-only, unbound by
  // default (attach honest PACKAGE_PORT_UNBOUND,
  // nothing uploaded; copy-hold release staff-only).
  const submission571 = createSubmissionWiring({
    ...submissionDeps,
    ...(submissionDeps.now ? {} : { now: () => nowMs() }),
    resolveActor: developerActor566,
  });
  // Review-queue grant/notification ports: host-only,
  // unbound by default (reviewer work refused,
  // notifications recorded not_sent, never sent).
  const reviewQueue576 = createReviewQueueWiring({
    ...reviewQueueDeps,
    ...(reviewQueueDeps.now ? {} : {
      now: () => new Date(nowMs()).toISOString() }),
    resolveActor: developerActor566,
  });
  // Directory entitlement/install ports: host-only,
  // unbound by default (paid entitlement pending,
  // ratings unavailable; sync admin-only and denied).
  const directory581 = createDirectoryWiring({
    ...platformDirectoryDeps,
    ...(platformDirectoryDeps.now ? {} : { now: () => nowMs() }),
    resolveActor: directoryActor581,
  });
  // Versioning signing/registry ports: host-only,
  // unbound by default (published versions unsigned,
  // unknown-artifact update honest PORT_UNBOUND;
  // approval not-own and staff-only).
  const versioning586 = createVersioningWiring({
    ...versioningDeps,
    ...(versioningDeps.now ? {} : { now: () => nowMs() }),
    resolveActor: versioningActor586,
  });
  // ---- steps 591-615 construction ----
  // Membership + child-safety age band re-read per
  // request; unknown age stays "unknown" (never proven
  // adult), and the market receives the finer child/
  // teen/adult/unknown band so its age ratings are
  // enforced from the child-safety store. Staff grant
  // absent = denied: reviewer, finance-manager,
  // security-operator, market-manager and super-admin
  // roles are never minted for tenant users, so revenue
  // rule/sale/refund/payout processing, mini-app review
  // and market sync all refuse tenant users. Privileged
  // members develop on the rollback release surface and
  // own sites on its deployment surface (path-derived,
  // membership-gated, so the rollback safety path stays
  // reachable), develop on revenue share and the market,
  // and develop mini-apps on the structure/permissions
  // developer surfaces; every member consumes as
  // tenant_user/user/member on the public, consent and
  // catalogue surfaces with no staff power. Other
  // members carry no rollback/revenue role and are
  // refused there.
  const marketAgeBand611 = (actor) =>
    actor.ageBand === "adult" ? "adult"
      : actor.ageBand === "under13" ? "child"
      : actor.ageBand === "13-17" ? "teen" : "unknown";
  const rollbackActor591 = async (ctx) => {
    const actor = await steps341Actor((r) => r)(ctx);
    const role = !privileged541(actor.role) ? "member"
      : String(ctx.path ?? "").includes(
          "/developer/rollback/deployments")
        ? "site_owner" : "developer";
    return { ...actor, role, ageBand: ageBand541(actor),
      guardianConsent: actor.guardianConsent === true };
  };
  const revenueActor596 = async (ctx) => {
    const actor = await steps341Actor((r) =>
      privileged541(r) ? "developer" : "member")(ctx);
    return { ...actor, ageBand: ageBand541(actor),
      guardianConsent: actor.guardianConsent === true };
  };
  const miniAppStructureActor601 = async (ctx) => {
    const actor = await steps341Actor((r) => r)(ctx);
    const path = String(ctx.path ?? "");
    const role = path.includes("/developer/mini-apps") ||
        path.includes("/admin/mini-apps")
      ? (privileged541(actor.role)
          ? "mini_app_developer" : "member")
      : "tenant_user";
    return { ...actor, role, ageBand: ageBand541(actor),
      guardianConsent: actor.guardianConsent === true };
  };
  const miniAppPermissionActor606 = async (ctx) => {
    const actor = await steps341Actor((r) => r)(ctx);
    const path = String(ctx.path ?? "");
    const role = path.includes(
          "/developer/mini-app-permissions/") ||
        path.includes("/admin/mini-app-permissions")
      ? (privileged541(actor.role)
          ? "mini_app_developer" : "member")
      : "user";
    return { ...actor, role, ageBand: ageBand541(actor),
      guardianConsent: actor.guardianConsent === true };
  };
  const miniAppMarketActor611 = async (ctx) => {
    const actor = await steps341Actor((r) =>
      privileged541(r) ? "developer" : "member")(ctx);
    return { ...actor, ageBand: marketAgeBand611(actor),
      guardianConsent: actor.guardianConsent === true };
  };
  // Rollback deployment port: host-only, unbound by
  // default (safety path reachable, honest PORT_UNBOUND,
  // current version untouched).
  const rollback591 = createDeveloperRollbackWiring({
    ...developerRollbackDeps,
    ...(developerRollbackDeps.now ? {} : { now: () => nowMs() }),
    resolveActor: rollbackActor591,
  });
  // Revenue sale/refund/payout ports: host-only, unbound
  // by default (no entry, clawback or paid state without
  // a verified port; finance work refused).
  const revenueShare596 = createRevenueShareWiring({
    ...revenueShareDeps,
    ...(revenueShareDeps.now ? {} : { now: () => nowMs() }),
    resolveActor: revenueActor596,
  });
  // Mini-app runtime port: host-only, unbound by default
  // (launch honest RUNTIME_UNBOUND; review staff-only).
  const miniAppStructure601 = createMiniAppStructureWiring({
    ...miniAppStructureDeps,
    resolveActor: miniAppStructureActor601,
  });
  // Permissions handlers/host API: host-only, unbound by
  // default (granted call honest HANDLER_UNBOUND;
  // nothing installs unreviewed).
  const miniAppPermission606 = createMiniAppPermissionWiring({
    ...miniAppPermissionDeps,
    resolveActor: miniAppPermissionActor606,
  });
  // Market entitlement/install/verification ports:
  // host-only, unbound by default (paid entitlement
  // pending, install honest INSTALL_UNBOUND, ratings
  // unavailable; sync manager-only and denied).
  const miniAppMarket611 = createMiniAppMarketWiring({
    ...miniAppMarketDeps,
    ...(miniAppMarketDeps.now ? {} : { now: () => nowMs() }),
    resolveActor: miniAppMarketActor611,
  });
  // ---- steps 616-640 construction ----
  // Membership + child-safety age band/class re-read
  // per request; unknown age stays "unknown" (never
  // proven adult), so the AI gateway restricts the
  // subject and model routing admits child-safe models
  // only. Staff grant absent = denied: security-
  // operator, safety-reviewer, cost-manager, system
  // and super-admin roles are never minted for tenant
  // users, so audit/stats, webhook event emission,
  // routing model/rule writes and cost cap proposal/
  // approval all refuse tenant users. Privileged
  // members develop on the api-key, webhook, AI and
  // cost surfaces; on model routing the tenant owner/
  // admin narrow overrides as tenant_admin, staff/
  // teacher develop, and every other member reads and
  // routes as member under the age restriction. Other
  // members carry no api-key/webhook/AI/cost role and
  // are refused there.
  const routingAgeClass631 = (actor) =>
    actor.ageBand === "adult" ? "adult"
      : actor.ageBand === "under13" ? "child"
      : actor.ageBand === "13-17" ? "teen" : "unknown";
  const developerActor616 = async (ctx) => {
    const actor = await steps341Actor((r) =>
      privileged541(r) ? "developer" : "member")(ctx);
    return { ...actor, ageBand: ageBand541(actor),
      ageClass: routingAgeClass631(actor),
      guardianConsent: actor.guardianConsent === true };
  };
  const modelRoutingActor631 = async (ctx) => {
    const actor = await steps341Actor((r) =>
      r === "owner" || r === "admin" ? "tenant_admin"
        : privileged541(r) ? "developer" : "member")(ctx);
    return { ...actor, ageBand: ageBand541(actor),
      ageClass: routingAgeClass631(actor),
      guardianConsent: actor.guardianConsent === true };
  };
  // Live-key approval port: host-only, unbound by
  // default (test keys work, live key honest
  // PORT_UNBOUND, no live key minted).
  const apiKey616 = createApiKeyWiring({
    ...apiKeyDeps,
    ...(apiKeyDeps.now ? {} : { now: () => nowMs() }),
    resolveActor: developerActor616,
  });
  // Webhook transport/DNS/sealer ports: host-only,
  // unbound by default (test event pending, sent
  // false, never delivered; emission system-only).
  const webhookDelivery621 = createWebhookDeliveryWiring({
    ...webhookDeliveryDeps,
    ...(webhookDeliveryDeps.now ? {} : { now: () => nowMs() }),
    resolveActor: developerActor616,
  });
  // AI provider/model catalog: host-only, unbound by
  // default (honest PROVIDER_UNBOUND or unknown model,
  // no canned answer, no usage entry without echo).
  const aiGateway626 = createAiGatewayWiring({
    ...aiGatewayDeps,
    ...(aiGatewayDeps.now ? {} : { now: () => nowMs() }),
    resolveActor: developerActor616,
  });
  // Routing provider-health port: host-only, unbound
  // by default (health unknown, never fake healthy;
  // model/rule writes super-admin only and denied).
  const modelRouting631 = createModelRoutingWiring({
    ...modelRoutingDeps,
    resolveActor: modelRoutingActor631,
  });
  // Cost provider-usage echo port: host-only, unbound
  // by default (cap proposal/approval staff-only and
  // denied, reservation fail-closed, no fake spend).
  const costCeiling636 = createCostCeilingWiring({
    ...costCeilingDeps,
    resolveActor: developerActor616,
  });
  // ---- steps 641-665 construction ----
  // Membership + child-safety age band/class re-read per
  // request (developerActor616 maps privileged members
  // to developer and everyone else to member, with
  // adult/minor/unknown band and child/teen/adult/
  // unknown class); unknown age stays "unknown" (never
  // proven adult), so the prompt guard blocks contact
  // info, adult-only assistants stay closed, the
  // automation market shows everyone-rated templates
  // only, and SSO client registration and email/phone/
  // offline_access scopes stay closed. Staff grant
  // absent = denied: safety-reviewer, market-manager,
  // security-operator, hosting-reviewer and super-admin
  // roles are never minted for tenant users, so policy
  // writes, appeal decisions, automation sync/withdraw/
  // report work and audit/stats all refuse tenant users.
  // Members consume the assistant, automation market
  // and SSO consent surfaces as member and carry no
  // prompt-safety or hosting role.
  // Classifier port: host-only, unbound by default
  // (guard rules-only, declared on every check).
  const promptSafety641 = createPromptSafetyWiring({
    ...promptSafetyDeps,
    ...(promptSafetyDeps.now ? {} : { now: () => nowMs() }),
    resolveActor: developerActor616,
  });
  // AI provider/executor ports: host-only, unbound by
  // default (ask honest PROVIDER_UNBOUND, approved
  // actions pending execution, never executed).
  const aiAssistant646 = createAiAssistantWiring({
    ...aiAssistantDeps,
    ...(aiAssistantDeps.now ? {} : { now: () => nowMs() }),
    resolveActor: developerActor616,
  });
  // Automation entitlement/install/runtime/verifier
  // ports: host-only, unbound by default (paid
  // entitlement pending, install/run honest 503,
  // ratings unavailable; sync manager-only and denied).
  const automationMarket651 = createAutomationMarketWiring({
    ...automationMarketDeps,
    ...(automationMarketDeps.now ? {} : { now: () => nowMs() }),
    resolveActor: developerActor616,
  });
  // SSO signer/profile ports: host-only, unbound by
  // default (idToken honestly null, opaque tokens,
  // userinfo sub only; audit/stats staff-only, denied).
  const ssoProvider656 = createSsoProviderWiring({
    ...ssoProviderDeps,
    ...(ssoProviderDeps.now ? {} : { now: () => nowMs() }),
    resolveActor: developerActor616,
  });
  // Hosting domain/SSL ports: host-only, unbound by
  // default (domain pending_verification, SSL pending,
  // live false everywhere; audit/stats staff-only).
  const hostingStructure661 = createHostingStructureWiring({
    ...hostingStructureDeps,
    ...(hostingStructureDeps.now ? {} : { now: () => nowMs() }),
    resolveActor: developerActor616,
  });
  // ---- steps 666-690 construction ----
  // Membership + child-safety age band/class re-read per
  // request (developerActor616 maps privileged members
  // to developer and everyone else to member, with
  // adult/minor/unknown band and child/teen/adult/
  // unknown class); unknown age stays "unknown" (never
  // proven adult). Staff grant absent = denied:
  // analytics-reviewer, system, reviewer, security-
  // reviewer/operator and super-admin roles are never
  // minted for tenant users, so event recording,
  // review/yank, appeal decisions, conflict work and
  // audit/stats all refuse tenant users. On the
  // template surfaces the privileged role is
  // path-derived (theme/plugin developer on the
  // template family, site_owner on sites/installations,
  // membership-gated); members carry no role there.
  const themeTemplateActor671 = async (ctx) => {
    const actor = await steps341Actor((r) => r)(ctx);
    const role = !privileged541(actor.role) ? "member"
      : String(ctx.path ?? "").includes(
          "/developer/theme-templates/sites")
        ? "site_owner" : "theme_developer";
    return { ...actor, role, ageBand: ageBand541(actor),
      ageClass: routingAgeClass631(actor),
      guardianConsent: actor.guardianConsent === true };
  };
  const pluginTemplateActor676 = async (ctx) => {
    const actor = await steps341Actor((r) => r)(ctx);
    const path = String(ctx.path ?? "");
    const role = !privileged541(actor.role) ? "member"
      : path.includes("/developer/plugin-templates/installations")
          || path.endsWith("/developer/plugin-templates/screen")
        ? "site_owner" : "plugin_developer";
    return { ...actor, role, ageBand: ageBand541(actor),
      ageClass: routingAgeClass631(actor),
      guardianConsent: actor.guardianConsent === true };
  };
  // Analytics source ports: host-only, unbound by
  // default (sources unavailable with null numbers,
  // sync honest SOURCE_UNBOUND, k>=5 suppression).
  const developerAnalytics666 = createDeveloperAnalyticsWiring({
    ...developerAnalyticsDeps,
    ...(developerAnalyticsDeps.now ? {}
      : { now: () => nowMs() }),
    resolveActor: developerActor616,
  });
  // Theme entitlement port: host-only, unbound by
  // default (paid apply honest ENTITLEMENT_UNBOUND,
  // assignment empty, live false; review/yank need
  // grants not held here). This module's clock is an
  // ISO string, unlike the numeric clocks around it.
  const themeTemplate671 = createThemeTemplateWiring({
    ...themeTemplateDeps,
    ...(themeTemplateDeps.now ? {}
      : { now: () => new Date(nowMs()).toISOString() }),
    resolveActor: themeTemplateActor671,
  });
  // Plugin handlers/host API: host-only, unbound by
  // default (invoke honest HANDLER_UNBOUND, the
  // installation stays enabled, the call is ledgered).
  const pluginTemplates676 = createPluginTemplatesWiring({
    ...pluginTemplatesDeps,
    resolveActor: pluginTemplateActor676,
  });
  // Scanner port: host-only, unbound by default
  // (rules_only declared, no AV/CVE claim, critical
  // findings block the publish gate).
  const securityScan681 = createSecurityScanWiring({
    ...securityScanDeps,
    ...(securityScanDeps.now ? {} : { now: () => nowMs() }),
    resolveActor: developerActor616,
  });
  // License verification port: host-only, unbound by
  // default (declaration pending_verification, verify
  // honest VERIFICATION_PORT_UNBOUND, gate closed).
  const licenseVerification686 =
    createLicenseVerificationWiring({
      ...licenseVerificationDeps,
      ...(licenseVerificationDeps.now ? {}
        : { now: () => nowMs() }),
      resolveActor: developerActor616,
    });
  // ---- steps 691-715 construction ----
  // Membership + child-safety age band/class re-read per
  // request (developerActor616 maps privileged members
  // to developer and everyone else to member, with
  // adult/minor/unknown band and child/teen/adult/
  // unknown class); unknown age stays "unknown" (never
  // proven adult), so the adult-only support forum
  // refuses it. On the design/color surfaces the
  // tenant owner/admin narrow to tenant_admin (tenant
  // overrides, brand subset) and everyone else reads
  // as member. Staff grant absent = denied: reviewer,
  // moderator and super-admin roles are never minted
  // for tenant users, so release approval, forum
  // moderation/appeals, design version create/review/
  // publish/yank, palette/profile review and
  // audit/stats all refuse tenant users.
  const tenantAdminActor691 = async (ctx) => {
    const actor = await steps341Actor((r) =>
      r === "owner" || r === "admin" ? "tenant_admin"
        : "member")(ctx);
    return { ...actor, ageBand: ageBand541(actor),
      ageClass: routingAgeClass631(actor),
      guardianConsent: actor.guardianConsent === true };
  };
  // Registry port: host-only, unbound by default
  // (unknown artifact known:false, null answers,
  // delivery declarative with live:false).
  const updateSystem691 = createUpdateSystemWiring({
    ...updateSystemDeps,
    ...(updateSystemDeps.now ? {}
      : { now: () => nowMs() }),
    resolveActor: developerActor616,
  });
  // Moderator grant checker / search index: host-only,
  // unbound by default (moderator work honest 503 in
  // the module, index not_connected; unknown age is
  // refused before either is reached).
  const supportForum696 = createSupportForumWiring({
    ...supportForumDeps,
    resolveActor: developerActor616,
  });
  // No materialization port: resolved tokens report
  // live:false and nothing published answers honest
  // NO_PUBLISHED_VERSION; contrast gates block submit.
  const designSystem701 = createDesignSystemWiring({
    ...designSystemDeps,
    ...(designSystemDeps.now ? {}
      : { now: () => nowMs() }),
    resolveActor: tenantAdminActor691,
  });
  // No materialization port: brand assignment is a
  // record with live:false, pending_unbound; contrast
  // gates block create/apply. This module's clock is
  // an ISO string, unlike the numeric clocks around it.
  const colorControl706 = createColorControlWiring({
    ...colorControlDeps,
    ...(colorControlDeps.now ? {}
      : { now: () => new Date(nowMs()).toISOString() }),
    resolveActor: tenantAdminActor691,
  });
  // Sync port: host-only, unbound by default (draft
  // sync honest 503, draft kept, deviceVerified false).
  // This module's clock is an ISO string too.
  const mobileRules711 = createMobileRulesWiring({
    ...mobileRulesDeps,
    ...(mobileRulesDeps.now ? {}
      : { now: () => new Date(nowMs()).toISOString() }),
    resolveActor: developerActor616,
  });
  // ---- steps 716-740 construction ----
  // Membership + child-safety age band/class re-read per
  // request (developerActor616 maps privileged members
  // to developer and everyone else to member, with
  // adult/minor/unknown band and child/teen/adult/
  // unknown class; tenantAdminActor691 narrows
  // owner/admin to tenant_admin on accessibility);
  // unknown age stays "unknown" (never proven adult).
  // Staff grant absent = denied: reviewer, security-
  // reviewer, qa, qa-reviewer and super-admin roles are
  // never minted for tenant users, so waive, mockup
  // review, plan review/sign-off, defect verify/waive,
  // quarantine, baseline and audit/stats all refuse
  // tenant users.
  // Static-only checks: no device/screen-reader/keyboard
  // verification port exists (deviceVerified false).
  const accessibilityChecks716 =
    createAccessibilityChecksWiring({
      ...accessibilityChecksDeps,
      resolveActor: tenantAdminActor691,
    });
  // Image port: host-only, unbound by default
  // (screenshot null, attach honest 503, gate closed
  // unapproved). This module's clock is an ISO string.
  const mockup721 = createMockupWiring({
    ...mockupDeps,
    ...(mockupDeps.now ? {}
      : { now: () => new Date(nowMs()).toISOString() }),
    resolveActor: developerActor616,
  });
  // Execution port: host-only, unbound by default
  // (cases not_executed, result honest
  // EXECUTION_UNBOUND, exit gate unmet). ISO clock.
  const qaStrategy726 = createQaStrategyWiring({
    ...qaStrategyDeps,
    ...(qaStrategyDeps.now ? {}
      : { now: () => new Date(nowMs()).toISOString() }),
    resolveActor: developerActor616,
  });
  // Runner port: host-only, unbound by default (run
  // pending, verdict/counts/coverage null, merge gate
  // closed). This module's clock is numeric.
  const automatedTesting731 =
    createAutomatedTestingWiring({
      ...automatedTestingDeps,
      ...(automatedTestingDeps.now ? {}
        : { now: () => nowMs() }),
      resolveActor: developerActor616,
    });
  // Runner port: host-only, unbound by default (run
  // not_run, real zero counts, release gate closed
  // fail-closed). Numeric clock.
  const regression736 = createRegressionWiring({
    ...regressionDeps,
    ...(regressionDeps.now ? {}
      : { now: () => nowMs() }),
    resolveActor: developerActor616,
  });
  // ---- steps 741-765 construction ----
  // Membership + child-safety age band/class re-read
  // per request; unknown age stays "unknown" (never
  // proven adult). Everyone is member on role
  // verification; privileged members develop on the
  // defect/release surfaces (developerActor616),
  // support on incidents and operate alerts; a plain
  // member carries no role on those four surfaces.
  // Staff grant absent = denied: super-admin, qa,
  // architect, reviewer, security-reviewer, incident-
  // commander, child-safety-officer and ops-manager
  // roles are never minted for tenant users, so grant
  // decisions, defect triage/verify/waive, release
  // approval, commander work, child-safety clearance,
  // postmortem approval, alert rule writes and
  // audit/stats all refuse tenant users.
  const memberActor741 = async (ctx) => {
    const actor = await steps341Actor(() => "member")(ctx);
    return { ...actor, ageBand: ageBand541(actor),
      ageClass: routingAgeClass631(actor),
      guardianConsent: actor.guardianConsent === true };
  };
  const incidentActor756 = async (ctx) => {
    const actor = await steps341Actor((r) =>
      privileged541(r) ? "support" : "member")(ctx);
    return { ...actor, ageBand: ageBand541(actor),
      ageClass: routingAgeClass631(actor),
      guardianConsent: actor.guardianConsent === true };
  };
  const alertingActor761 = async (ctx) => {
    const actor = await steps341Actor((r) =>
      privileged541(r) ? "ops_operator" : "member")(ctx);
    return { ...actor, ageBand: ageBand541(actor),
      ageClass: routingAgeClass631(actor),
      guardianConsent: actor.guardianConsent === true };
  };
  // Authority port: host-only, unbound by default
  // (verify always denies authority_unbound, evidence
  // never verified). Numeric clock.
  const roleVerification741 = createRoleVerificationWiring({
    ...roleVerificationDeps,
    ...(roleVerificationDeps.now ? {}
      : { now: () => nowMs() }),
    resolveActor: memberActor741,
  });
  // Verification port: host-only, unbound by default
  // (verify-close honest VERIFICATION_UNBOUND in the
  // module, publish gate fail-closed). ISO clock.
  const defectList746 = createDefectListWiring({
    ...defectListDeps,
    ...(defectListDeps.now ? {}
      : { now: () => new Date(nowMs()).toISOString() }),
    resolveActor: developerActor616,
  });
  // Evidence port: host-only, unbound by default
  // (attested, never evidence-verified; delivery
  // declarative with live false). Numeric clock.
  const releaseProcess751 = createReleaseProcessWiring({
    ...releaseProcessDeps,
    ...(releaseProcessDeps.now ? {}
      : { now: () => nowMs() }),
    resolveActor: developerActor616,
  });
  // Notification port: host-only, unbound by default
  // (not_sent/port_unbound, child-safety floor held).
  // Numeric clock.
  const incidentHandling756 = createIncidentHandlingWiring({
    ...incidentHandlingDeps,
    ...(incidentHandlingDeps.now ? {}
      : { now: () => nowMs() }),
    resolveActor: incidentActor756,
  });
  // Signal/notification ports: host-only, unbound by
  // default (health unknown, null values, not_sent).
  const alerting761 = createAlertingWiring({
    ...alertingDeps,
    resolveActor: alertingActor761,
  });
  // ---- steps 766-790 construction ----
  // Membership + child-safety age band/class re-read
  // per request; unknown age stays "unknown" (never
  // proven adult). Privileged members operate cost
  // control; owner/admin are tenant_admin on
  // language/currency/legal and institution_admin on
  // country payments; everyone else is member (buyer
  // on country payments) with no cost role. Staff
  // grant absent = denied: ops-manager, super-admin,
  // translator, reviewer, finance-manager and
  // payments-manager roles are never minted for
  // tenant users, so budget proposal/approval,
  // translation submit/review, locale status, quote
  // list, country method configuration, legal
  // version work and audit/stats all refuse tenant
  // users.
  const costActor766 = async (ctx) => {
    const actor = await steps341Actor((r) =>
      privileged541(r) ? "ops_operator" : "member")(ctx);
    return { ...actor, ageBand: ageBand541(actor),
      ageClass: routingAgeClass631(actor),
      guardianConsent: actor.guardianConsent === true };
  };
  const tenantAdminActor766 = async (ctx) => {
    const actor = await steps341Actor((r) =>
      r === "owner" || r === "admin"
        ? "tenant_admin" : "member")(ctx);
    return { ...actor, ageBand: ageBand541(actor),
      ageClass: routingAgeClass631(actor),
      guardianConsent: actor.guardianConsent === true };
  };
  const countryPaymentsActor781 = async (ctx) => {
    const actor = await steps341Actor((r) =>
      r === "owner" || r === "admin"
        ? "institution_admin" : "buyer")(ctx);
    return { ...actor, ageBand: ageBand541(actor),
      ageClass: routingAgeClass631(actor),
      guardianConsent: actor.guardianConsent === true };
  };
  // Usage/notification/enforcement ports: host-only,
  // unbound by default (spend unknown with null
  // amounts, not_sent, not_applied).
  const costControl766 = createCostControlWiring({
    ...costControlDeps,
    resolveActor: costActor766,
  });
  // No translator/reviewer/super-admin grant: only
  // bn/en live, ar/ur/fa/he planned RTL.
  const languageRtl771 = createLanguageRtlWiring({
    ...languageRtlDeps,
    resolveActor: tenantAdminActor766,
  });
  // Exchange-rate port: host-only, unbound by default
  // (known false, rate null, quoteOnly).
  const currency776 = createCurrencyWiring({
    ...currencyDeps,
    resolveActor: tenantAdminActor766,
  });
  // Provider/licence/KYC/age ports: host-only,
  // unbound by default (no method enabled, nothing
  // paid, age honestly unknown).
  const countryPayments781 = createCountryPaymentsWiring({
    ...countryPaymentsDeps,
    resolveActor: countryPaymentsActor781,
  });
  // No reviewer/super-admin grant: no page published,
  // legalAdvice/lawyerReviewProven false. Numeric
  // clock.
  const legalPages786 = createLegalPagesWiring({
    ...legalPagesDeps,
    ...(legalPagesDeps.now ? {}
      : { now: () => nowMs() }),
    resolveActor: tenantAdminActor766,
  });
  // ---- steps 791-815 construction ----
  // Membership + child-safety age band/class re-read
  // per request; unknown age stays "unknown" (never
  // proven adult, so pricing distribution refuses
  // unknown-age members). Owner/admin are
  // tenant_admin on support desk, proof gate and
  // feedback (tenantAdminActor766) and read-only
  // observer on pilot readiness; everyone else is
  // member (pilot_member on pilot readiness, own
  // invitations/consent only; buyer-member on the
  // pricing test). Staff grant is never bound or
  // minted from a self-claimed identity = denied:
  // super-admin, support-lead/agent, verifier, qa,
  // ops-staff, pricing-ops, finance-observer,
  // triage-ops and module-owner roles are never
  // minted for tenant users, so ticket assignment/
  // status/escalation/internal notes, article
  // writing, gate check/pass/block/revoke, cohort
  // creation/invitation/checklist/open/close,
  // experiment creation/start/decision/results,
  // feedback triage/queue/link-duplicate and
  // audit/stats all refuse tenant users.
  const pilotActor801 = async (ctx) => {
    const actor = await steps341Actor((r) =>
      r === "owner" || r === "admin"
        ? "observer" : "pilot_member")(ctx);
    return { ...actor, ageBand: ageBand541(actor),
      ageClass: routingAgeClass631(actor),
      guardianConsent: actor.guardianConsent === true };
  };
  const pricingActor806 = async (ctx) => {
    const actor = await steps341Actor(() => "member")(ctx);
    return { ...actor, ageBand: ageBand541(actor),
      ageClass: routingAgeClass631(actor),
      guardianConsent: actor.guardianConsent === true };
  };
  // Staff-grant checker / notification / attachment
  // storage ports: host-only, unbound by default
  // (staff denied, not_sent, not_stored/503).
  const supportDesk791 = createSupportDeskWiring({
    ...supportDeskDeps,
    resolveActor: tenantAdminActor766,
  });
  // Evidence verifier port: host-only, unbound by
  // default (evidence unverified/port_unbound, gate
  // fail-closed, four-eyes cannot self-pass).
  const proofGate796 = createProofGateWiring({
    ...proofGateDeps,
    resolveActor: tenantAdminActor766,
  });
  // Evidence port: host-only, unbound by default
  // (checklist passed claims unknown, readiness
  // not_ready, realPilotProven false, pilot 0).
  // Numeric clock.
  const pilotReadiness801 = createPilotReadinessWiring({
    ...pilotReadinessDeps,
    ...(pilotReadinessDeps.now ? {}
      : { now: () => nowMs() }),
    resolveActor: pilotActor801,
  });
  // Staff-grant / payment ports: host-only, unbound
  // by default (experiment work denied, checkout
  // pending/port_unbound, never paid).
  const pricingTest806 = createPricingTestWiring({
    ...pricingTestDeps,
    resolveActor: pricingActor806,
  });
  // Notification port: host-only, unbound by
  // default (not_sent/port_unbound, k=5 suppression,
  // rating null). Numeric clock.
  const feedbackCollection811 =
    createFeedbackCollectionWiring({
      ...feedbackCollectionDeps,
      ...(feedbackCollectionDeps.now ? {}
        : { now: () => nowMs() }),
      resolveActor: tenantAdminActor766,
    });
  // ---- steps 816-840 construction ----
  // Membership + child-safety age band/class re-read
  // per request (tenantAdminActor766: owner/admin
  // tenant_admin, everyone else member); unknown age
  // stays "unknown" (never proven adult, so privacy
  // optional consent stays blocked for child/
  // unknown-age accounts). Staff grant is never
  // bound or minted from a self-claimed identity =
  // denied: super-admin, qa, verifier, auditor,
  // privacy-ops, module-owner and ops-observer roles
  // are never minted for tenant users, so capacity
  // approval, audit scan/check/finding/close,
  // purpose/notice writing and request queue/fulfil,
  // deletion approval/execution and export audit/
  // stats all refuse tenant users.
  // Runner port: host-only, unbound by default
  // (not_executed, capacity unknown).
  const loadTest816 = createLoadTestWiring({
    ...loadTestDeps,
    resolveActor: tenantAdminActor766,
  });
  // Scanner port: host-only, unbound by default
  // (checks unknown, secureClaim false).
  const securityAudit821 = createSecurityAuditWiring({
    ...securityAuditDeps,
    resolveActor: tenantAdminActor766,
  });
  // Identity/fulfilment/notification ports:
  // host-only, unbound by default (identity unknown,
  // nothing fulfilled/sent, legalAdvice false).
  // Numeric clock.
  const privacy826 = createPrivacyWiring({
    ...privacyDeps,
    ...(privacyDeps.now ? {} : { now: () => nowMs() }),
    resolveActor: tenantAdminActor766,
  });
  // Deletion executor port: host-only, unbound by
  // default (pending, not_deleted, no certificate).
  const dataDeletion831 = createDataDeletionWiring({
    ...dataDeletionDeps,
    resolveActor: tenantAdminActor766,
  });
  // Collector/storage/delivery ports: host-only,
  // unbound by default (pending, download 503).
  const dataExport836 = createDataExportWiring({
    ...dataExportDeps,
    resolveActor: tenantAdminActor766,
  });
  // ---- steps 841-865 construction ----
  // Six modules: document-merge (846-850, extra from
  // a misread instruction) and document-reconciliation
  // (846-850, the chunk scope) both merge. Membership
  // + child-safety age band/class re-read per request
  // (tenantAdminActor766: owner/admin tenant_admin,
  // everyone else member; taxonomy read role is
  // viewer); unknown age stays "unknown" (never
  // proven adult; content-type audience class is
  // bound in the definition and adult_only/entitled
  // reading stays behind the entitlement port).
  // Physical content types are allowed (2026-12-21
  // correction); a type definition enables no
  // checkout/fulfilment. Staff grant is never bound
  // or minted from a self-claimed identity = denied:
  // ops-observer, super-admin, doc-keeper and qa
  // roles are never minted for tenant users, so
  // import/merge audit and stats, reconciliation
  // verify/reconcile/block/revoke and audit/stats,
  // field-builder and taxonomy audit/stats all
  // refuse tenant users; content type refuses staff
  // roles outright.
  const taxonomyActor861 = async (ctx) => {
    const actor = await steps341Actor((r) =>
      r === "owner" || r === "admin"
        ? "tenant_admin" : "viewer")(ctx);
    return { ...actor, ageBand: ageBand541(actor),
      ageClass: routingAgeClass631(actor),
      guardianConsent: actor.guardianConsent === true };
  };
  // Source/storage ports: host-only, unbound by
  // default (pending, nothing written, commit 503).
  const dataImport841 = createDataImportWiring({
    ...dataImportDeps,
    resolveActor: tenantAdminActor766,
  });
  // Data/render/storage ports: host-only, unbound by
  // default (pending, download honest 503). Numeric
  // clock.
  const documentMerge846 = createDocumentMergeWiring({
    ...documentMergeDeps,
    ...(documentMergeDeps.clock ? {}
      : { clock: () => nowMs() }),
    resolveActor: tenantAdminActor766,
  });
  // Truth port: host-only, unbound by default
  // (claims unknown/unverified, nothing reconciles).
  const documentReconciliation846 =
    createDocumentReconciliationWiring({
      ...documentReconciliationDeps,
      resolveActor: tenantAdminActor766,
    });
  // Publish/entitlement ports: host-only, unbound by
  // default (publish_pending, restricted values
  // withheld). Physical types allowed; child-safety
  // rules unchanged.
  const contentType851 = createContentTypeWiring({
    ...contentTypeDeps,
    resolveActor: tenantAdminActor766,
  });
  // Owner-registry/file-validation ports: host-only,
  // unbound by default (fields draft, publish 503,
  // file values refused).
  const fieldBuilder856 = createFieldBuilderWiring({
    ...fieldBuilderDeps,
    resolveActor: tenantAdminActor766,
  });
  // Content/index ports: host-only, unbound by
  // default (assignments/index unknown, never
  // confirmed).
  const taxonomy861 = createTaxonomyWiring({
    ...taxonomyDeps,
    resolveActor: taxonomyActor861,
  });
  // ---- steps 866-890 construction ----
  // Membership + child-safety age band/class re-read
  // per request (tenantAdminActor766: owner/admin
  // tenant_admin, everyone else member; page builder
  // read role is viewer); unknown age stays
  // "unknown" (never proven adult; audience class is
  // bound in the definition and adult_only/entitled
  // reading stays behind the entitlement ports).
  // Staff grant is never bound or minted from a
  // self-claimed identity = denied: super-admin and
  // ops-observer roles are never minted for tenant
  // users, so form-builder audit/stats and template-
  // library review/suspend/reinstate/review-queue/
  // audit/stats all refuse tenant users; page/blog/
  // news refuse staff roles outright.
  const pageBuilderActor866 = async (ctx) => {
    const actor = await steps341Actor((r) =>
      r === "owner" || r === "admin"
        ? "tenant_admin" : "viewer")(ctx);
    return { ...actor, ageBand: ageBand541(actor),
      ageClass: routingAgeClass631(actor),
      guardianConsent: actor.guardianConsent === true };
  };
  // Publish/storage/entitlement ports: host-only,
  // unbound by default (publish_pending, withheld).
  const pageBuilder866 = createPageBuilderWiring({
    ...pageBuilderDeps,
    resolveActor: pageBuilderActor866,
  });
  // Submission-store/notification/file-validation
  // ports: host-only, unbound by default (pending,
  // not_sent, file submissions refused).
  const formBuilder871 = createFormBuilderWiring({
    ...formBuilderDeps,
    resolveActor: tenantAdminActor766,
  });
  // Entitlement/storage/asset-verify/apply ports:
  // host-only, unbound by default
  // (pending_entitlement/pending_storage,
  // pending_unbound site apply).
  const templateLibrary876 =
    createTemplateLibraryWiring({
      ...templateLibraryDeps,
      resolveActor: tenantAdminActor766,
    });
  // Publish/moderation/entitlement ports: host-only,
  // unbound by default (publish_pending,
  // moderation_pending invisible, withheld).
  const blog881 = createBlogWiring({
    ...blogDeps,
    resolveActor: tenantAdminActor766,
  });
  // Publish port: host-only, unbound by default
  // (publish_pending, readerCount null).
  const news886 = createNewsWiring({
    ...newsDeps,
    resolveActor: tenantAdminActor766,
  });
  // ---- steps 891-915 construction ----
  // Membership + child-safety age band/class re-read
  // per request (tenantAdminActor766: owner/admin
  // tenant_admin, everyone else member; landing and
  // company read role is viewer; CV every member is
  // cv_owner of their own CV only); unknown age
  // stays "unknown" (never proven adult; audience
  // class is bound in the definition, entitled
  // reading stays behind the entitlement ports, a
  // CV adult declaration is never age verification).
  // Staff grant is never bound or minted from a
  // self-claimed identity = denied: staff,
  // super-admin, qa, verifier and CV moderator
  // roles are never minted for tenant users, so
  // magazine/landing/company/gallery refuse staff
  // roles outright and CV audit/stats/reinstate
  // refuse everyone here.
  const viewerActor891 = async (ctx) => {
    const actor = await steps341Actor((r) =>
      r === "owner" || r === "admin"
        ? "tenant_admin" : "viewer")(ctx);
    return { ...actor, ageBand: ageBand541(actor),
      ageClass: routingAgeClass631(actor),
      guardianConsent: actor.guardianConsent === true };
  };
  const cvOwnerActor911 = async (ctx) => {
    const actor = await steps341Actor(() => "cv_owner")(ctx);
    return { ...actor, ageBand: ageBand541(actor),
      ageClass: routingAgeClass631(actor),
      guardianConsent: actor.guardianConsent === true };
  };
  // Publish/entitlement ports: host-only, unbound
  // by default (publish_pending, withheld).
  const magazine891 = createMagazineWiring({
    ...magazineDeps,
    resolveActor: tenantAdminActor766,
  });
  // Publish/lead/entitlement ports: host-only,
  // unbound by default (publish_pending, not_sent,
  // conversionRate null).
  const landingPage896 = createLandingPageWiring({
    ...landingPageDeps,
    resolveActor: viewerActor891,
  });
  // Publish/domain/storage/contact ports: host-only,
  // unbound by default (publish_pending, pending).
  const companySite901 = createCompanySiteWiring({
    ...companySiteDeps,
    resolveActor: viewerActor891,
  });
  // Storage/scan/variant ports: host-only, unbound
  // by default (pending_storage/pending_scan).
  const gallery906 = createGalleryWiring({
    ...galleryDeps,
    resolveActor: tenantAdminActor766,
  });
  // Publish/export ports: host-only, unbound by
  // default (publish_pending, export_pending,
  // self_declared_unverified).
  const cvSite911 = createCvSiteWiring({
    ...cvSiteDeps,
    resolveActor: cvOwnerActor911,
  });
  // ---- steps 916-940 construction ----
  // Membership + child-safety age band/class re-read
  // per request; unknown age stays "unknown" (never
  // proven adult; job applications still need the
  // adult declaration, child-directed classified/
  // review content stays behind the modules'
  // child-safety rules and the review entitlement
  // port). Staff grant is never bound or minted
  // from a self-claimed identity = denied:
  // moderator, super-admin, qa and verifier roles
  // are never minted for tenant users, so job-board
  // verification/posting/report review, directory
  // listing/claim/correction review and directory
  // audit/stats refuse tenant users here.
  const employerActor916 = async (ctx) => {
    const actor = await steps341Actor((r) =>
      r === "owner" || r === "admin"
        ? "employer" : "applicant")(ctx);
    return { ...actor, ageBand: ageBand541(actor),
      ageClass: routingAgeClass631(actor),
      guardianConsent: actor.guardianConsent === true };
  };
  const directoryActor921 = async (ctx) => {
    const actor = await steps341Actor((r) => r)(ctx);
    const privileged = actor.role === "owner"
      || actor.role === "admin";
    const role = privileged
      && String(ctx.path ?? "").includes(
        "/platform/directory/categories")
      ? "category_admin" : "listing_owner";
    return { ...actor, role, ageBand: ageBand541(actor),
      ageClass: routingAgeClass631(actor),
      guardianConsent: actor.guardianConsent === true };
  };
  // Verification/publish/application/cv ports:
  // host-only, unbound by default (pending,
  // publish_pending, not_sent, cv withheld).
  const jobBoard916 = createJobBoardWiring({
    ...jobBoardDeps,
    resolveActor: employerActor916,
  });
  // Verification port: host-only, unbound by
  // default (unverified, link unknown). Physical
  // businesses list alongside digital services.
  const directory921 = createPlatformDirectoryWiring({
    ...platformDirectoryDeps,
    resolveActor: directoryActor921,
  });
  // Moderation/payment ports: host-only, unbound
  // by default (pending_moderation,
  // pending_payment, paid false).
  const classified926 = createClassifiedWiring({
    ...classifiedDeps,
    resolveActor: tenantAdminActor766,
  });
  // Purchase/moderation/entitlement ports:
  // host-only, unbound by default (unverified,
  // moderation_pending, adult-only withheld).
  const reviewCompare931 = createReviewCompareWiring({
    ...reviewCompareDeps,
    resolveActor: tenantAdminActor766,
  });
  // Publish port: host-only, unbound by default
  // (publish_pending, never public).
  const wikiDocs936 = createWikiDocsWiring({
    ...wikiDocsDeps,
    resolveActor: tenantAdminActor766,
  });
  // ---- steps 941-965 construction ----
  // Membership + child-safety age band/class re-read
  // per request; unknown age stays "unknown" (never
  // proven adult; auction/nonprofit adult
  // declarations and child-directed rules still
  // apply). Staff grant is never bound or minted
  // from a self-claimed identity = denied:
  // super-admin, staff, qa and verifier roles are
  // never minted for tenant users, so crm-light
  // audit/stats refuse tenant users here.
  const helpdeskActor941 = async (ctx) => {
    const actor = await steps341Actor((r) =>
      r === "owner" || r === "admin" ? "queue_admin"
        : r === "staff" || r === "teacher" ? "agent"
        : "member")(ctx);
    return { ...actor, ageBand: ageBand541(actor),
      ageClass: routingAgeClass631(actor),
      guardianConsent: actor.guardianConsent === true };
  };
  const crmActor946 = async (ctx) => {
    const actor = await steps341Actor((r) =>
      r === "owner" || r === "admin" ? "team_lead"
        : r === "staff" || r === "teacher"
          ? "sales_member" : "observer")(ctx);
    return { ...actor, ageBand: ageBand541(actor),
      ageClass: routingAgeClass631(actor),
      guardianConsent: actor.guardianConsent === true };
  };
  const saasActor961 = async (ctx) => {
    const actor = await steps341Actor((r) =>
      r === "owner" || r === "admin"
        ? "tenant_admin" : "viewer")(ctx);
    return { ...actor, ageBand: ageBand541(actor),
      ageClass: routingAgeClass631(actor),
      guardianConsent: actor.guardianConsent === true };
  };
  // Notification/file/membership ports: host-only,
  // unbound by default (not_sent, not_verified,
  // assigneeMembershipProven false).
  const helpdesk941 = createHelpdeskWiring({
    ...helpdeskDeps,
    resolveActor: helpdeskActor941,
  });
  // Notification port: host-only, unbound by
  // default (messages/reminders not_sent).
  const crmLight946 = createCrmLightWiring({
    ...crmLightDeps,
    resolveActor: crmActor946,
  });
  // Moderation/escrow/payment ports: host-only,
  // unbound by default (pending_moderation,
  // pending_escrow held false, paid false).
  // Physical and digital items both auction.
  const auction951 = createAuctionWiring({
    ...auctionDeps,
    resolveActor: tenantAdminActor766,
  });
  // Verification/payment ports: host-only, unbound
  // by default (pending_verification,
  // pending_payment paid false, fundsDelivered
  // false).
  const nonprofitDonation956 =
    createNonprofitDonationWiring({
      ...nonprofitDonationDeps,
      resolveActor: tenantAdminActor766,
    });
  // Billing/publish ports: host-only, unbound by
  // default (price pending label null,
  // publish_pending, never public).
  const saasProductPage961 =
    createSaasProductPageWiring({
      ...saasProductPageDeps,
      resolveActor: saasActor961,
    });
  // ---- steps 966-990 construction ----
  // Membership + child-safety age band/class re-read
  // per request; unknown age stays "unknown" (never
  // proven adult). Staff grant is never bound or
  // minted from a self-claimed identity = denied:
  // super-admin, staff, qa, verifier, ops-observer,
  // moderator and policy-reviewer roles are never
  // minted for tenant users, so template/scope admin
  // surfaces refuse tenant users here.
  const editorActor966 = async (ctx) => {
    // Membership manager arrives as staff (teacher
    // with class proof), member as student, viewer
    // as guardian (CLASS_ROLE_BY_MEMBERSHIP).
    const actor = await steps341Actor((r) =>
      r === "owner" || r === "admin" ? "tenant_admin"
        : r === "staff" || r === "teacher"
          ? "editor" : "member")(ctx);
    return { ...actor, ageBand: ageBand541(actor),
      ageClass: routingAgeClass631(actor),
      guardianConsent: actor.guardianConsent === true };
  };
  const templateActor971 = async (ctx) => {
    const actor = await steps341Actor((r) =>
      r === "owner" || r === "admin" ? "tenant_admin"
        : r === "guardian" ? "readonly_member"
        : "member")(ctx);
    return { ...actor, ageBand: ageBand541(actor),
      ageClass: routingAgeClass631(actor),
      guardianConsent: actor.guardianConsent === true };
  };
  // Submission port: host-only, unbound by default
  // (not_submitted, no indexing claim).
  const seo966 = createSeoWiring({
    ...seoDeps,
    resolveActor: editorActor966,
  });
  // Scan port: host-only, unbound by default
  // (unverified, approval refused 503).
  const templateVerification971 =
    createTemplateVerificationWiring({
      ...templateVerificationDeps,
      resolveActor: templateActor971,
    });
  // Classifier port: host-only, unbound by default
  // (unknown kinds fail-closed; listed kinds,
  // physical commerce included, allowed).
  const scopeGate976 = createScopeGateWiring({
    ...scopeGateDeps,
    resolveActor: tenantAdminActor766,
  });
  // Legal/payment ports: host-only, unbound by
  // default (pending, no money-taking route).
  const crowdfundingGate981 =
    createCrowdfundingGateWiring({
      ...crowdfundingGateDeps,
      resolveActor: editorActor966,
    });
  // Ownership/delivery/revocation ports: host-only,
  // unbound by default (OWNERSHIP_UNKNOWN
  // fail-closed, delivery/revocation unknown).
  const sitePermission986 =
    createSitePermissionWiring({
      ...sitePermissionDeps,
      resolveActor: tenantAdminActor766,
    });
  // ---- steps 991-1000 construction ----
  // Membership + child-safety age band/class re-read
  // per request; unknown age stays "unknown" (never
  // proven adult, consent refused inside the
  // module). Staff grant is never bound or minted
  // from a self-claimed identity = denied.
  // Ownership/collection ports: host-only, unbound
  // by default (OWNERSHIP_UNKNOWN fail-closed;
  // numbers null/unavailable, no fake visitor).
  const siteAnalytics991 = createSiteAnalyticsWiring({
    ...siteAnalyticsDeps,
    resolveActor: tenantAdminActor766,
  });
  const siteExportActor996 = async (ctx) => {
    const actor = await steps341Actor((r) =>
      r === "owner" || r === "admin" ? "tenant_admin"
        : "readonly_member")(ctx);
    return { ...actor, ageBand: ageBand541(actor),
      ageClass: routingAgeClass631(actor),
      guardianConsent: actor.guardianConsent === true };
  };
  // Site/collector/storage ports: host-only, unbound
  // by default (SITE_DIRECTORY_UNBOUND 503; with a
  // site bound the export stays pending, no fake
  // download link). Physical-store sites export;
  // dating/gambling excluded inside the module.
  const siteExport996 = createSiteExportWiring({
    ...siteExportDeps,
    resolveActor: siteExportActor996,
  });
  const app = await createApp({
    hostGuard: (ctx) => hostGuardRef ? hostGuardRef(ctx) : undefined,
    modulesDir,
    loadModuleCode,
    authVerifier,
    // Steps 31-35: dotted gates read through the effective-
    // permission cache (fingerprint + matrix version re-checked per
    // serve); denials still carry rbac.explain's exact reason.
    permissionChecker: matrixCachePermissionChecker({
      rbac, cache: permissionMatrix.cache, logger,
    }),
    builtinAuthRoutes: "session",
    openApiOverrides: CORE_SCHEMA_OVERRIDES,
    readinessChecks: {
      // Live SELECT 1 per readiness call (never cached boot state).
      ...(pg ? { database: () => pg.databaseCheck() } : {}),
      // Wave 23: platform migration + runtime roles state, live
      // re-assessed; ok:false until applied + roles on + probed.
      ...(pg ? { databaseRoles: () => pg.rolesCheck() } : {}),
      ...(serverMail ? { mail: () => serverMail.readiness() } : {}),
      // SEC-36: placeholder terms are not production-ready. While
      // the effective version has no published, hash-verified text
      // this fails with the reason (ops detail; public sees ok
      // only) — readiness cannot go green on placeholder-consent.
      terms: () => {
        if (typeof termsRegistry.readiness === "function") {
          return termsRegistry.readiness();
        }
        const current = termsRegistry.currentVersion?.() ?? null;
        const placeholder = current ? current.placeholder : true;
        return {
          ok: Boolean(current) && !placeholder &&
            current.contentVerified === true,
          state: !current ? "none_effective"
            : placeholder ? "placeholder" : "effective",
          version: current?.version ?? null,
          placeholder,
          consentKind: consentKindFor(placeholder),
          contentRef: current?.contentRef ?? null,
          contentHash: current?.contentHash ?? null,
          reason: placeholder
            ? "effective terms is a placeholder: no approved legal text " +
              "is published, acceptance records are placeholder-consent"
            : null,
        };
      },
      persistence: persistent
        ? { mode: "injected", ok: true }
        : pg
          ? {
              // Honest partial: every module writes through, but
              // no live-DB proof has been declared by the operator.
              mode: "postgres-partial",
              durable: pg.durable,
              snapshotHydrated: pg.snapshotHydrated,
              writeThrough: pg.writeThrough,
              callerInjected: pg.callerInjected,
              inMemory: pg.inMemory,
              reason: "all snapshot/tenant modules write through, " +
                "but readiness stays partial until the operator " +
                "declares persistent:true after live-DB proof",
              ok: false,
            }
          : { mode: "in-memory", ok: false },
    },
    // Configured RP origins are exact ceremony origins; the app
    // layer's Origin/CSRF check must admit them to the passkey
    // handlers, which re-check Origin exactly (design 7.3).
    corsOrigins: passkeyWiring.configured
      ? [...new Set([...corsOrigins, ...passkeyWiring.config.origins])]
      : corsOrigins,
    session,
    rateLimit: effectiveRateLimit,
    categoryRateLimit: rateLimit141,
    onRequestComplete,
    ...(bodyLimitBytes !== undefined ? { bodyLimitBytes } : {}),
    logger,
  });

  sessionConfigRef = app.sessionConfig;
  profileServiceRef = profileWiring.service;
  const syncMembership = async (tenantId, accountId, tenantRole, actorId, reason) =>
    rbac.syncTenantMembership({
      tenantId,
      userId: accountId,
      roleCode: tenantRole === null ? null : TENANT_ROLE_TO_RBAC[tenantRole],
      actorId,
      reason,
      // The tenant module already enforced its LAST_OWNER rule before
      // this mirror runs; force only skips RBAC's duplicate guard.
      force: true,
    });

  // ---- declared per-route rate limits (identity policy) ----
  const declaredLimitConfig = rateLimitConfig141;
  const declaredLimiter = new RateLimiter({
    now: declaredLimitConfig.now ?? (now ? () => now().getTime() : Date.now),
    maxKeys: declaredLimitConfig.maxKeys,
    // Wave 21: identity declared buckets share the same store as the
    // server buckets when one is injected; failure fails closed.
    store: declaredLimitConfig.store,
  });
  const enforceDeclaredRateLimit = async (route, ctx) => {
    if (!declaredLimitConfig.enabled || !route.rateLimit?.buckets) return;
    // Steps 141-145: the category login rule replaces the declared
    // login/MFA IP buckets (same limit, plus per-subject counting in
    // the identity wrapper below) — counting both would double-count
    // the IP dimension. Every other declared bucket stays.
    if (rateLimit141.suppressDeclared(route.method, route.path)) return;
    for (const bucket of route.rateLimit.buckets) {
      let value = null;
      if (bucket.key === "ip") value = ctx.ip ?? "unknown";
      else if (bucket.key === "email" && typeof ctx.body?.email === "string") {
        value = ctx.body.email.trim().toLowerCase();
      } else if (bucket.key === "account") value = ctx.accountId ?? null;
      else if (bucket.key === "token" && typeof ctx.body?.token === "string" && ctx.body.token) {
        value = createHash("sha256").update(ctx.body.token).digest("hex");
      }
      if (!value) continue;
      let result;
      try {
        result = await declaredLimiter.checkAsync(
          `${route.method} ${route.path}:${bucket.key}:${value}`,
          { max: bucket.limit, windowMs: bucket.windowMs },
        );
      } catch {
        throw new HttpError(503, "RATE_LIMIT_UNAVAILABLE",
          "rate limiting is temporarily unavailable; try again later",
          "হার-সীমা যাচাই সাময়িকভাবে অনুপলব্ধ; কিছুক্ষণ পরে আবার চেষ্টা করুন");
      }
      if (!result.allowed) {
        const retryAfterSeconds = Math.max(1, Math.ceil(result.retryAfterMs / 1000));
        const err = new HttpError(429, "RATE_LIMITED",
          "too many requests; try again later",
          "অনেক বেশি অনুরোধ হয়েছে; কিছুক্ষণ পরে আবার চেষ্টা করুন",
          { retryAfterSeconds });
        err.headers = { "retry-after": String(retryAfterSeconds) };
        throw err;
      }
    }
  };

  // ---- identity routes ----
  // No binding cleanup table any more (session design 2.7): logout,
  // session revoke, revoke-all, closure and recovery all revoke the
  // session record itself, and the tenant binding lives on that
  // record — a revoked session never authenticates, so its context
  // can never be read again.
  // Session-fixation defence (login design 2.6): a session cookie
  // presented WITH a login request is revoked once that login
  // succeeds, whoever it belonged to — a planted session must not
  // stay alive next to the fresh one. A presented token that is
  // already dead (revoked/expired) or belongs to a closed account
  // (authenticate always refuses it) has nothing alive to revoke.
  // Any other failure — including the revoke itself — propagates:
  // the login is then NOT reported as success and no new cookie is
  // issued, rather than claiming a fixation-safe login that was not.
  const revokePresentedSession = async (presentedToken) => {
    let verified;
    try {
      verified = await identity.authenticate(presentedToken);
    } catch (err) {
      if (err?.code === "SESSION_REVOKED" || err?.code === "ACCOUNT_CLOSED") return;
      throw err;
    }
    // The revoked record's tenant binding dies with it (2.7).
    await identity.revokeSession(verified.accountId, verified.sessionId, "fixation");
  };
  app.registry.registerModule({
    name: "identity",
    // Steps 201-205: the core's stub verification submit route is
    // retired; verification201 owns POST /identity/verifications.
    routes: [...dropReplacedVerificationRoutes(
      dropReplacedProfileRoutes(identityRoutes(identity))).map((route) => {
      const key = `${route.method} ${route.path}`;
      const isLogin = key === "POST /api/v1/auth/login";
      return {
        ...route,
        handler: async (ctx) => {
          await enforceDeclaredRateLimit(route, ctx);
          // Steps 141-145 login subject phase: subject + IP counted
          // exactly once here, now that the body is parsed (app.js
          // deferred this route). Generic 429 names no bucket.
          let loginLimitHeaders = null;
          if (isLogin) {
            loginLimitHeaders = await rateLimit141.checkLogin({
              ip: ctx.ip,
              subjectKey: ctx.body?.email ?? ctx.body?.identifier ?? null,
            });
          }
          // Read the presented cookie here, in the server layer:
          // public-route ctx.sessionToken is deliberately null so
          // handlers never act on an unverified cookie.
          const presented = isLogin
            ? sessionTokenFromHeaders(ctx.headers, app.sessionConfig)
            : null;
          // Steps 21-25: recovery runs through the hardening layer,
          // not the identity core's sequential consume. Same routes,
          // same declared IP/token buckets above, plus the layer's
          // email/IP/token guard. ctx.ip is the server-resolved
          // client IP (XFF only under trustProxy) — the layer's
          // bucket key, never a body/header value.
          if (key === "POST /api/v1/auth/recovery") {
            const result = await passwordRecovery.service.requestRecovery(
              ctx.body?.email, ctx.ip);
            return {
              status: 202,
              body: { accepted: true, delivery: result.delivery },
            };
          }
          if (key === "POST /api/v1/auth/recovery/consume") {
            const result = await passwordRecovery.service.consumeRecovery(
              ctx.body?.token, ctx.body?.newPassword, ctx.ip);
            // Recovery killed every session and trusted-device
            // record server-side; both cookies clear with the answer
            // (same pairing the identity route declared).
            return {
              status: 200,
              body: result,
              clearSessionCookie: true,
              clearTrustedDeviceCookie: true,
            };
          }
          if (key === "GET /api/v1/identity/handles/:handle") {
            const verdict = await reservedNames.checker(
              { name: ctx.params.handle, context: "handle" })
              .catch(() => ({ reserved: true }));
            // Names added through the old domains reserved route
            // block registration too — the availability answer must
            // not claim they are free (one list, honest oracle).
            if (verdict.reserved ||
                domainsDynamicRef?.has?.(
                  String(ctx.params.handle).trim().toLowerCase())) {
              return { status: 200, body: {
                handle: String(ctx.params.handle).toLowerCase(),
                available: false } };
            }
          }
          if ((key === "POST /api/v1/auth/register" ||
               key === "POST /api/v1/identity/accounts") &&
              typeof ctx.body?.handle === "string" && ctx.body.handle) {
            await reservedGate("handle", ctx.body.handle);
          }
          // Platform grants come from RBAC, never from the request
          // (identity kill-switch routes re-check them, Wave 23).
          const result = await route.handler({
            ...ctx,
            platformPermissions: ctx.accountId
              ? rbac.effectivePermissions(ctx.accountId, { scope: "platform" })
              : [],
          });
          if (presented && result?.setSessionToken &&
              presented !== result.setSessionToken) {
            await revokePresentedSession(presented);
          }
          if (loginLimitHeaders &&
              Object.keys(loginLimitHeaders).length && result &&
              typeof result === "object") {
            result.headers = { ...loginLimitHeaders,
              ...(result.headers ?? {}) };
          }
          return result;
        },
      };
    }),
    // Steps 16-20: passkey routes on the identity module (same
    // declared-bucket limiter and login-fixation pair as above).
    ...profileWiring.routes,
    ...avatarWiring.routes.map((route) => route.method === "POST"
      ? { ...route, bodyLimitBytes: avatarWiring.bodyLimitBytes } : route),
    ...createPasskeyRoutes({
      passkey: passkeyWiring,
      identity,
      enforceDeclaredRateLimit,
      presentedSessionToken: (ctx) =>
        sessionTokenFromHeaders(ctx.headers, app.sessionConfig),
      revokePresentedSession,
    })],
  });

  // ---- tenant routes (+ dotted gates, RBAC mirror, context binding) ----
  // Steps 36-40: POST /api/v1/tenants runs through the creation
  // layer (atomic commit, idempotency key required — header wins
  // over body, missing key is a validation error, never a silent
  // mint). The answer keeps the tenant view shape existing clients
  // read (id/slug/kind/status/settings/memberCount/maxMembers/
  // createdAt) and adds the creation result fields (tenantId,
  // ownerRole, seed, replayed, auditHookDelivered). Creation-status
  // and slug-check mount before GET /tenants/:id (first-match
  // router), as the creation routes contract requires.
  const creationCreateRoute = tenantCreation.routes.find(
    (r) => r.method === "POST" && r.path === "/api/v1/tenants");
  const tenantRouteTable = tenantRoutes(tenant).map((route) => {
      const key = `${route.method} ${route.path}`;
      return {
        ...route,
        permission: TENANT_ROUTE_PERMISSIONS[key] ?? route.permission,
        handler: async (ctx) => {
          if (key === "POST /api/v1/tenants/:id/members") {
            // Only probe account existence for an actor the tenant
            // service would let manage members; everyone else gets
            // the service's own denial, no existence oracle.
            const actorRole = await tenant.membershipRole(ctx.params.id, ctx.accountId);
            if (actorRole === "owner" || actorRole === "admin") {
              const target = typeof ctx.body.accountId === "string" ? ctx.body.accountId : "";
              if (!(await identity.hasAccount(target))) {
                throw new HttpError(404, "ACCOUNT_NOT_FOUND",
                  "no account with that id", "এই আইডির কোনো অ্যাকাউন্ট নেই");
              }
            }
          }
          // Platform grants come from RBAC, never from the request:
          // overwrite whatever ctx carried so the tenant service's
          // SEC-11 re-check (activate/suspend) cannot be spoofed.
          let result;
          if (key === "POST /api/v1/tenants") {
            if (typeof ctx.body?.slug === "string" && ctx.body.slug) {
              await reservedGate("subdomain", ctx.body.slug);
            }
            if (typeof ctx.body?.displayName === "string" && ctx.body.displayName) {
              await reservedGate("institution", ctx.body.displayName);
            }
            const created = await creationCreateRoute.handler(ctx);
            let view = null;
            try {
              view = await tenant.getTenant(
                created.body.tenantId, ctx.accountId);
            } catch {
              // Replay by a former owner who left: the creation
              // result (seed snapshot) is the honest answer; the
              // live tenant view is member-only.
              view = null;
            }
            result = {
              status: created.status,
              body: {
                ...(view ?? { id: created.body.tenantId }),
                tenantId: created.body.tenantId,
                slug: created.body.slug,
                kind: created.body.kind,
                status: created.body.status,
                settings: created.body.settings,
                ownerRole: created.body.ownerRole,
                seed: created.body.seed,
                replayed: created.body.replayed,
                auditHookDelivered: created.body.auditHookDelivered,
                createdAt: created.body.createdAt,
              },
            };
          } else {
            if (key === "PATCH /api/v1/tenants/:id/settings" &&
                typeof ctx.body?.displayName === "string" && ctx.body.displayName) {
              await reservedGate("institution", ctx.body.displayName);
            }
            result = await route.handler({
              ...ctx,
              platformPermissions: ctx.accountId
                ? rbac.effectivePermissions(ctx.accountId, { scope: "platform" })
                : [],
            });
          }
          // Mirror/bind only after the tenant module committed. If the
          // RBAC audit hook throws here the error surfaces honestly;
          // the host re-syncs via services.rbac.syncTenantMembership.
          if (key === "POST /api/v1/tenants") {
            if (!result.body.replayed) {
              await syncMembership(result.body.id, ctx.accountId, "owner", ctx.accountId,
                "tenant created: creator is owner");
              await bindContext(ctx.sessionId, ctx.accountId, result.body.id);
            } else if (await tenant.membershipRole(
              result.body.id, ctx.accountId)) {
              // Replay grants nothing new: no RBAC mirror (a former
              // owner replaying must not regain tenant_owner), only
              // the context bind a current member could earn anyway
              // through POST /tenants/context.
              await bindContext(ctx.sessionId, ctx.accountId, result.body.id);
            }
          } else if (key === "POST /api/v1/tenants/context") {
            await bindContext(ctx.sessionId, ctx.accountId, result.body.tenantId);
          } else if (key === "POST /api/v1/tenants/invites/:inviteId/accept") {
            // Invite creation (POST .../members, 202 pending) mirrors
            // NOTHING: no membership, no RBAC grant until the invited
            // account accepts for itself (SEC-11).
            await syncMembership(result.body.tenantId, result.body.accountId, result.body.role,
              ctx.accountId, "tenant invite accepted");
          } else if (key === "PATCH /api/v1/tenants/:id/members/:accountId/role") {
            await syncMembership(ctx.params.id, result.body.accountId, result.body.role,
              ctx.accountId, "tenant member role changed");
          } else if (key === "DELETE /api/v1/tenants/:id/members/:accountId") {
            await syncMembership(ctx.params.id, ctx.params.accountId, null,
              ctx.accountId, "tenant member removed");
            // Clear the removed member's session bindings to this
            // tenant from their records now, so rejoining later does
            // not silently revive an old context. The removal itself
            // already committed, so a clear failure is logged (and
            // the verifier clears on the next request anyway, since
            // membership no longer validates) rather than failing
            // the removal answer.
            try {
              const sessions = await identityRepo.listSessions(ctx.params.accountId);
              for (const s of sessions) {
                if (s.tenantId === ctx.params.id && !s.revokedAt) {
                  await clearContext(ctx.params.accountId, s.id,
                    "tenant member removed");
                }
              }
            } catch (err) {
              logger?.error?.(
                "tenant context clear after member removal failed", err);
            }
          }
          // Suspension needs no eager clear and none is possible
          // without enumerating every account's sessions: each bound
          // session's next request revalidates status in the
          // verifier, clears its binding and proceeds contextless
          // (2.7). Reactivation before that next request revives the
          // context only for a still-member — membership is
          // revalidated either way, so no authority is regained
          // beyond what the member already holds.
          return result;
        },
      };
  });
  const tenantIdRouteIndex = tenantRouteTable.findIndex(
    (r) => r.method === "GET" && r.path === "/api/v1/tenants/:id");
  tenantRouteTable.splice(
    tenantIdRouteIndex < 0 ? tenantRouteTable.length : tenantIdRouteIndex,
    0,
    ...tenantCreation.routes
      .filter((r) => r.method === "GET")
      .map((route) => ({
        method: route.method,
        path: route.path,
        permission: route.permission,
        handler: async (ctx) => {
          // Slug-check oracle must agree with the creation gate:
          // a reserved/dynamic slug is never reported available.
          if (route.path === "/api/v1/tenants/slug-check/:slug") {
            const slug = String(ctx.params.slug ?? "");
            const verdict = await reservedNames.checker(
              { name: slug, context: "subdomain" })
              .catch(() => ({ reserved: true }));
            if (verdict.reserved ||
                domainsDynamicRef?.has?.(slug.trim().toLowerCase())) {
              return { status: 200, body: {
                slug: slug.trim().toLowerCase(), available: false } };
            }
          }
          return route.handler(ctx);
        },
      })));
  app.registry.registerModule({ name: "tenant", routes: [...tenantRouteTable, ...reservedNames.routes] });

  // ---- rbac routes (explicit table over the module handler) ----
  // Steps 26-30 host oracles: assignment runs through RoleLifecycle
  // and fails closed without them (security report §5). Tenant
  // membership is the tenant service's own lookup (null for
  // non-members and unknown/closed tenants alike, so it leaks
  // neither); platform grants need a real, non-closed identity
  // account. The lifecycle checks actor authority BEFORE either
  // oracle, so unauthorized callers cannot probe membership or
  // account existence through this route.
  const rbacHandle = createRbacRoutes(rbac, {
    isTenantMember: async (tenantId, userId) =>
      (await tenant.membershipRole(tenantId, userId)) !== null,
    accountExists: (userId) => identity.hasAccount(userId),
  });
  const translateRbacResult = (result) => {
    if (result.status >= 400) {
      // Translate the module's {error: code, message} into the
      // server envelope instead of nesting it under data.
      const code = typeof result.body?.error === "string" ? result.body.error : "INTERNAL";
      throw new HttpError(
        result.status,
        code,
        String(result.body?.message ?? code),
        RBAC_ERROR_BN[code] ?? "অনুরোধটি সম্পন্ন করা যায়নি",
        result.body?.details ?? undefined,
      );
    }
    return result;
  };
  const rbacRoute = (method, path, permission, rbacPath, adapt = null) => ({
    method,
    path,
    permission,
    handler: async (ctx) => {
      const body = { ...(ctx.body ?? {}) };
      const query = { ...(ctx.query ?? {}) };
      if (adapt) await adapt(ctx, body, query);
      return translateRbacResult(await rbacHandle({
        method: ctx.method,
        path: rbacPath(ctx),
        actorId: ctx.accountId ?? null,
        body,
        query,
      }));
    },
  });
  // Steps 31-35: permission-matrix routes. Permission stays
  // "authenticated" at the registry because the required code
  // depends on the requested scope (platform.rbac.read vs
  // tenant.rbac.read in that tenant; cell edits need
  // tenant.rbac.custom.update plus the delegation rules) — the
  // matrix service enforces exactly that, deny-by-default, and a
  // body/query actorId is ignored. tenantId defaults to the bound
  // tenant for tenant scope only. Export and cell edits carry
  // declared IP+account buckets (host rate-limit duty): export is a
  // sensitive audited read, cell edits are authority changes.
  const matrixRoute = (method, path, subPath, rateLimit = null) => ({
    method,
    path,
    permission: "authenticated",
    handler: async (ctx) => {
      if (rateLimit) {
        await enforceDeclaredRateLimit(
          { method, path, rateLimit }, ctx);
      }
      const query = { ...(ctx.query ?? {}) };
      const body = { ...(ctx.body ?? {}) };
      const scope = query.scope ?? "tenant";
      if (query.tenantId === undefined && ctx.tenantId && scope !== "platform") {
        query.tenantId = ctx.tenantId;
      }
      if (method === "POST" && body.tenantId === undefined && ctx.tenantId) {
        body.tenantId = ctx.tenantId;
      }
      return translateRbacResult(await permissionMatrix.handle({
        method: ctx.method,
        path: subPath,
        actorId: ctx.accountId ?? null,
        body,
        query,
      }));
    },
  });
  const HOUR_MS = 60 * 60 * 1000;
  const defaultTenantQuery = (ctx, _body, query) => {
    if (query.tenantId === undefined && ctx.tenantId && query.scope !== "platform") {
      query.tenantId = ctx.tenantId;
    }
  };
  const viaMembership = (roleCode) => new HttpError(409, "TENANT_ROLE_VIA_MEMBERSHIP",
    `tenant system role ${roleCode} is managed through tenant membership, not RBAC assignment`,
    "প্রতিষ্ঠানের সিস্টেম ভূমিকা সদস্যপদ দিয়েই বদলাতে হবে",
    { roleCode, use: "POST /api/v1/tenants/:id/members" });

  app.registry.registerModule({
    name: "rbac",
    routes: [
      // Steps 31-35: without a tenantId this is the PLATFORM grid
      // and needs platform.rbac.read — it previously answered any
      // signed-in caller. With a tenantId the module handler
      // already requires tenant.rbac.read in that tenant. No
      // bound-tenant defaulting: the caller names the scope.
      rbacRoute("GET", "/api/v1/rbac/matrix", "authenticated",
        () => "/rbac/matrix",
        (ctx, _body, query) => {
          if (!query.tenantId &&
              !rbac.can(ctx.accountId, "platform.rbac.read",
                { tenantId: null })) {
            throw new HttpError(403, "PERMISSION_DENIED",
              "permission denied: platform.rbac.read",
              RBAC_ERROR_BN.PERMISSION_DENIED,
              { permission: "platform.rbac.read", reason: "not_granted" });
          }
        }),
      matrixRoute("GET", "/api/v1/rbac/permission-matrix",
        "/rbac/permission-matrix"),
      matrixRoute("GET", "/api/v1/rbac/permission-matrix/export",
        "/rbac/permission-matrix/export",
        { buckets: [
          { key: "ip", limit: 30, windowMs: HOUR_MS },
          { key: "account", limit: 30, windowMs: HOUR_MS },
        ] }),
      matrixRoute("GET", "/api/v1/rbac/permission-matrix/cell",
        "/rbac/permission-matrix/cell"),
      matrixRoute("POST", "/api/v1/rbac/permission-matrix/cells",
        "/rbac/permission-matrix/cells",
        { buckets: [
          { key: "ip", limit: 120, windowMs: HOUR_MS },
          { key: "account", limit: 120, windowMs: HOUR_MS },
        ] }),
      rbacRoute("GET", "/api/v1/rbac/me/effective", "authenticated",
        () => "/rbac/me/effective", defaultTenantQuery),
      // Steps 26-30 self views: the module answers only for the
      // session account (another user's roles/landing would be an
      // authority oracle). Landing deliberately gets NO bound-tenant
      // defaulting — without an explicit tenantId it is the global
      // post-login decision (platform screen / single tenant /
      // picker / onboarding); a bound context must not silently
      // narrow it to that tenant.
      rbacRoute("GET", "/api/v1/rbac/me/roles", "authenticated",
        () => "/rbac/me/roles"),
      rbacRoute("GET", "/api/v1/rbac/me/landing", "authenticated",
        () => "/rbac/me/landing"),
      rbacRoute("POST", "/api/v1/rbac/check", "authenticated", () => "/rbac/check",
        (ctx, body) => { if (body.tenantId === undefined && ctx.tenantId) body.tenantId = ctx.tenantId; }),
      rbacRoute("GET", "/api/v1/rbac/assignments", "authenticated",
        () => "/rbac/assignments", defaultTenantQuery),
      rbacRoute("POST", "/api/v1/rbac/assignments", "authenticated", () => "/rbac/assignments",
        async (ctx, body) => {
          const role = ROLE_BY_CODE.get(body.roleCode);
          if (role?.scope === "tenant") throw viaMembership(body.roleCode);
          if (body.tenantId === undefined && ctx.tenantId &&
              typeof body.roleCode === "string" && !body.roleCode.startsWith("platform_")) {
            body.tenantId = ctx.tenantId;
          }
          // Custom-role grants only to members of that tenant, and
          // only probed once the actor actually holds assign power
          // (otherwise the module handler's denial answers first).
          if (body.tenantId && typeof body.userId === "string" &&
              rbac.can(ctx.accountId, "tenant.rbac.assign", { tenantId: body.tenantId })) {
            if ((await tenant.membershipRole(body.tenantId, body.userId)) === null) {
              throw new HttpError(422, "TARGET_NOT_TENANT_MEMBER",
                "role assignments require the target to be a member of the tenant",
                "ভূমিকা দিতে হলে আগে তাকে প্রতিষ্ঠানের সদস্য করতে হবে",
                { tenantId: body.tenantId });
            }
          }
        }),
      rbacRoute("DELETE", "/api/v1/rbac/assignments/:id", "authenticated",
        (ctx) => `/rbac/assignments/${ctx.params.id}`,
        (ctx) => {
          const assignment = rbac.listAssignments({}).find((a) => a.id === ctx.params.id);
          if (assignment?.scope === "tenant" &&
              ROLE_BY_CODE.get(assignment.roleCode)?.scope === "tenant") {
            throw viaMembership(assignment.roleCode);
          }
        }),
      rbacRoute("GET", "/api/v1/rbac/custom-roles", "tenant.rbac.read",
        () => "/rbac/custom-roles", defaultTenantQuery),
      rbacRoute("POST", "/api/v1/rbac/custom-roles", "tenant.rbac.custom.create",
        () => "/rbac/custom-roles",
        (ctx, body) => { if (body.tenantId === undefined && ctx.tenantId) body.tenantId = ctx.tenantId; }),
      rbacRoute("PATCH", "/api/v1/rbac/custom-roles/:code", "tenant.rbac.custom.update",
        (ctx) => `/rbac/custom-roles/${ctx.params.code}`, defaultTenantQuery),
      rbacRoute("DELETE", "/api/v1/rbac/custom-roles/:code", "tenant.rbac.custom.delete",
        (ctx) => `/rbac/custom-roles/${ctx.params.code}`, defaultTenantQuery),
    ],
  });

  // ---- learning + courses + books (Wave 11 Dev5) ----
  const content = registerContentModules(app, {
    tenant, rbac, now, learningDeps, coursesDeps, booksDeps,
  });
  const money = registerMoneyModules(app, {
    rbac, now, walletDeps, billingDeps, paymentsDeps,
    // Steps 106-110: the unified invoice surface below owns the two
    // invoice read routes (legacy + new merged, one system live).
    mountInvoiceReads: false,
  });

  // ---- steps 91-115: wallet ledger, balance, billing plans,
  // invoices, payment adapter (coordinator merge) ----
  // Shared truth for every resolver below: session identity only,
  // membership re-read per request, platform power only from RBAC
  // platform grants. No merchant, tax engine, accounting-ledger or
  // usage provider is configured here: those paths answer honest
  // 503s (PROVIDER_NOT_CONFIGURED / PAYMENT_UNAVAILABLE /
  // DEPENDENCY_UNAVAILABLE / USAGE_UNVERIFIED), never fake success.
  const membershipRole = (tenantId, accountId) =>
    tenant.membershipRole(tenantId, accountId);
  // platformCan is defined with the steps 141-165 construction above
  // (before createApp); every resolver below shares it.

  // 91-95: ledger history (tenant.wallet.read) + ops reversal
  // (platform.wallet.operate) over the SAME wallet service.
  const walletLedger = createWalletLedgerWiring({
    service: money.wallet, rbac,
  });
  app.registry.registerModule({ name: "wallet", routes: walletLedger.routes });

  // 96-100: balance over the same wallet service via the adapter
  // (ops derivation grants balance:ops + wallet:ops together). No
  // snapshot store is bound (PostgreSQL store unproven): reads use
  // the ledger recompute, snapshot refresh answers honest 503.
  const balance = createBalanceWiring({
    walletService: money.wallet, rbac, membershipRole,
    snapshots: balanceDeps.snapshots ?? null,
    ...(balanceDeps.enabled !== undefined
      ? { enabled: balanceDeps.enabled } : {}),
    ...(balanceDeps.maxEntries !== undefined
      ? { maxEntries: balanceDeps.maxEntries } : {}),
    onAlert: balanceDeps.onAlert ?? (async (alert) => {
      if (!auditRef) return;
      await auditRef.append({
        tenantId: alert.tenantId,
        actorId: "system",
        actorType: "system",
        action: `balance.${alert.kind}`,
        resourceType: "wallet",
        resourceId: alert.walletId,
        outcome: "failure",
        occurredAt: alert.at,
        idempotencyKey: `balance:${alert.kind}:${alert.walletId}:${alert.at}`,
        metadata: { fields: [...(alert.fields ?? [])].slice(0, 20) },
      });
    }),
  });
  app.registry.registerModule({ name: "balance", routes: balance.routes });

  // 101-105: billing plans. Plan management needs the new
  // platform.billing.plan.manage code (super-admin only in the
  // catalog); tenant type is the tenant record's kind; no usage
  // port and no payment adapter, so limit-reducing changes and
  // plan changes fail closed honestly (503), entitlement never
  // moves on a browser's say-so.
  if (billingPlanDeps.paymentAvailable === true) {
    throw new TypeError(
      "billingPlanDeps.paymentAvailable cannot be true: no real " +
      "payment adapter is wired (steps 101-105 honest 503)");
  }
  const billingPlans = createBillingPlanWiring({
    ...(billingPlanDeps.service ? { service: billingPlanDeps.service } : {}),
    isPlatformAdmin: (ctx) => platformCan(ctx, "platform.billing.plan.manage"),
    membershipRole,
    tenantType: async (tenantId) => {
      const record = await tenantRepo.findTenantById(tenantId);
      return record && record.status !== "closed" ? record.kind : null;
    },
    paymentAvailable: false,
    usagePort: billingPlanDeps.usagePort ?? null,
  });
  app.registry.registerModule({ name: "billing", routes: billingPlans.routes });

  // 106-110: invoices — coordinator collision decision. The legacy
  // billing invoice reads and the new invoice module must not run
  // as two live systems, and replacing the reads would hide paid
  // legacy invoices. So ONE unified surface: list/detail merge
  // legacy (own-account scoped, member-readable as before) with
  // new-module invoices (tenant-owner scoped per its design);
  // pay/pdf are the new module's. Price-book/tax/accounting-ledger/
  // gateway ports are unbound (no real providers), so draft/issue/
  // pay fail closed 503 with no state change; host helpers stay
  // server-side in services.invoices106.
  const invoices106 = createInvoiceWiring({
    ...(invoiceDeps.service ? { service: invoiceDeps.service } : {}),
    membershipRole,
    isPlatformAdmin: (ctx) => platformCan(ctx, "platform.billing.read"),
  });
  const legacyBillingActor = (ctx) => ({
    accountId: ctx.accountId,
    tenantId: ctx.tenantId,
    permissions: [
      "billing:read",
      ...(platformCan(ctx, "platform.billing.refund") ? ["billing:ops"] : []),
    ],
    requestId: ctx.requestId,
  });
  const invoiceRouteByKey = new Map(invoices106.routes.map((r) =>
    [`${r.method} ${r.path}`, r]));
  const unifiedInvoiceRoutes = [
    {
      method: "GET", path: "/api/v1/billing/invoices",
      permission: INVOICE_ROUTE_PERMISSIONS["GET /api/v1/billing/invoices"],
      handler: async (ctx) => {
        if (!ctx.tenantId) {
          throw new HttpError(403, "TENANT_CONTEXT_REQUIRED",
            "switch to a tenant context first (POST /api/v1/tenants/context)",
            "আগে প্রতিষ্ঠানের প্রসঙ্গ বেছে নিতে হবে");
        }
        const limitRaw = Number.parseInt(ctx.query?.limit ?? "50", 10);
        const limit = Number.isSafeInteger(limitRaw)
          ? Math.min(Math.max(limitRaw, 1), 100) : 50;
        const legacy = await money.billing.listInvoices(
          legacyBillingActor(ctx),
          { limit, cursor: ctx.query?.cursor });
        let fresh = { items: [], nextCursor: null };
        if ((await membershipRole(ctx.tenantId, ctx.accountId)) === "owner") {
          const res = await invoiceRouteByKey
            .get("GET /api/v1/billing/invoices").handler(ctx);
          fresh = res.body;
        }
        const items = [...legacy.items, ...fresh.items]
          .sort((a, b) => String(b.createdAt ?? b.issuedAt ?? "")
            .localeCompare(String(a.createdAt ?? a.issuedAt ?? "")))
          .slice(0, limit);
        const truncated = legacy.items.length + fresh.items.length > limit ||
          Boolean(legacy.nextCursor || fresh.nextCursor);
        return { status: 200, body: {
          items,
          // Cursor paging is exact only when the new-module side is
          // empty (the common case until its ports are bound); a
          // merged page says truncated instead of inventing a cursor.
          nextCursor: fresh.items.length === 0 ? legacy.nextCursor : null,
          ...(truncated && fresh.items.length > 0 ? { truncated: true } : {}),
        } };
      },
    },
    {
      method: "GET", path: "/api/v1/billing/invoices/:id",
      permission: INVOICE_ROUTE_PERMISSIONS["GET /api/v1/billing/invoices/:id"],
      handler: async (ctx) => {
        if (!ctx.tenantId) {
          throw new HttpError(403, "TENANT_CONTEXT_REQUIRED",
            "switch to a tenant context first (POST /api/v1/tenants/context)",
            "আগে প্রতিষ্ঠানের প্রসঙ্গ বেছে নিতে হবে");
        }
        try {
          const invoice = await money.billing.getInvoice(
            legacyBillingActor(ctx), ctx.params.id);
          return { status: 200, body: invoice };
        } catch (err) {
          if (err?.code !== "INVOICE_NOT_FOUND") throw err;
        }
        // Not a legacy invoice: the new module answers (owner /
        // platform oversight). A plain member has no new-module
        // read power, so its 403 becomes the same 404 a missing
        // legacy invoice always answered — no existence oracle and
        // no legacy contract change.
        try {
          return await invoiceRouteByKey
            .get("GET /api/v1/billing/invoices/:id").handler(ctx);
        } catch (err) {
          if (err?.status === 403) {
            throw new HttpError(404, "INVOICE_NOT_FOUND",
              "Invoice not found.", "চালান পাওয়া যায়নি।");
          }
          throw err;
        }
      },
    },
    invoiceRouteByKey.get("POST /api/v1/billing/invoices/:id/pay"),
    invoiceRouteByKey.get("GET /api/v1/billing/invoices/:id/pdf"),
  ];
  app.registry.registerModule({ name: "billing", routes: unifiedInvoiceRoutes });

  // 111-115: payment adapter. Amount truth is the legacy billing
  // invoice (payer = its accountId, total from the server record);
  // markPaid/ledger settlement ports are unbound, so even a
  // verified provider payment would stay settlement_pending, and
  // with no licensed merchant registered checkout answers honest
  // 503 PROVIDER_NOT_CONFIGURED creating no attempt. Registration
  // stays host-only (services.paymentAdapter.registerProvider).
  const paymentAdapter = createPaymentAdapterWiring({
    ...(paymentAdapterDeps.service
      ? { service: paymentAdapterDeps.service } : {}),
    ...(paymentAdapterDeps.ledgerPort
      ? { ledgerPort: paymentAdapterDeps.ledgerPort } : {}),
    ...(paymentAdapterDeps.providers !== undefined
      ? { providers: paymentAdapterDeps.providers } : {}),
    returnUrlOrigins: paymentAdapterDeps.returnUrlOrigins ??
      corsOrigins.filter((o) =>
        typeof o === "string" && o.startsWith("https://")),
    invoicePort: paymentAdapterDeps.invoicePort ?? {
      getPayableInvoice: async ({ tenantId, invoiceId }) => {
        try {
          const inv = await money.billing.getInvoice(
            { accountId: "system", tenantId,
              permissions: ["billing:ops"] }, invoiceId);
          return {
            id: inv.id, tenantId: inv.tenantId, payerId: inv.accountId,
            amountMinor: inv.totalMinor, currency: inv.currency,
            status: inv.status,
          };
        } catch {
          return null;
        }
      },
    },
    roleFor: async (ctx) => {
      const role = await membershipRole(ctx.tenantId, ctx.accountId);
      if (role === "owner") return "tenant_owner";
      if (["admin", "manager", "member"].includes(role)) return "buyer";
      if (role) return role;
      return platformCan(ctx, "platform.payment.read")
        ? "platform_admin" : undefined;
    },
  });
  app.registry.registerModule(
    { name: "payments", routes: paymentAdapter.routes });

  // ---- steps 116-140: webhooks, refunds, payouts, tax, search core ----
  // 116-120: attemptPort over the SAME adapter attempt store, so an
  // attempt created at checkout is the attempt a webhook settles.
  // Transition mutates that record + appends to its event log (the
  // adapter's own shape); verified_paid also stamps verifiedAt.
  // Ledger/invoice settlement ports stay unbound unless the host
  // injects them (no accounting ledger / mark-paid exists yet).
  const adapterAttempts = paymentAdapter.service.attempts;
  const webhooks116 = createWebhookWiring({
    ...(webhookDeps.service ? { service: webhookDeps.service } : {}),
    ...(webhookDeps.providers !== undefined
      ? { providers: webhookDeps.providers } : {}),
    ...(webhookDeps.invoicePort
      ? { invoicePort: webhookDeps.invoicePort } : {}),
    ...(webhookDeps.ledgerPort
      ? { ledgerPort: webhookDeps.ledgerPort } : {}),
    attemptPort: webhookDeps.attemptPort ?? {
      findAttempt: async ({ providerId, providerSessionId, invoiceId,
        attemptId }) => {
        const all = [...adapterAttempts.values()]
          .filter((a) => a.providerId === providerId);
        return all.find((a) => attemptId && a.id === attemptId) ??
          all.find((a) => providerSessionId &&
            a.providerSessionId === providerSessionId) ??
          all.find((a) => invoiceId && a.invoiceId === invoiceId) ??
          null;
      },
      transitionAttempt: async ({ tenantId, attemptId, toStatus,
        eventId }) => {
        const a = adapterAttempts.get(attemptId);
        if (!a || a.tenantId !== tenantId)
          throw new Error("attempt not found for transition");
        if (a.status === toStatus) return; // idempotent replay
        a.status = toStatus;
        if (toStatus === "verified_paid") {
          a.verifiedAt = new Date().toISOString();
          a.mismatchCategory = null;
          a.lastErrorCategory = null;
          a.redirectUrl = null;
        }
        paymentAdapter.service.events.push({
          seq: paymentAdapter.service.events.length + 1,
          attemptId: a.id, tenantId: a.tenantId,
          type: `webhook_${toStatus}`,
          at: new Date().toISOString(), eventId: eventId ?? null,
        });
      },
    },
    isPlatformAdmin: (ctx) =>
      platformCan(ctx, "platform.payment.read") ||
      platformCan(ctx, "platform.payment.operate"),
  });
  app.registry.registerModule({ name: "payments", routes: webhooks116.routes });

  // 121-125: invoicePort over the legacy billing invoices (paid
  // amount/currency/payer from the server record; provider fields are
  // honestly null — legacy invoices carry no gateway session). No
  // merchant adapter, ledger or entitlement port by default.
  const refunds121 = createRefundWiring({
    ...(refundDeps.service ? { service: refundDeps.service } : {}),
    ...(refundDeps.providers !== undefined
      ? { providers: refundDeps.providers } : {}),
    ...(refundDeps.ledgerPort
      ? { ledgerPort: refundDeps.ledgerPort } : {}),
    ...(refundDeps.entitlementPort
      ? { entitlementPort: refundDeps.entitlementPort } : {}),
    invoicePort: refundDeps.invoicePort ?? {
      getPaidInvoice: async ({ tenantId, invoiceId }) => {
        try {
          const inv = await money.billing.getInvoice(
            { accountId: "system", tenantId,
              permissions: ["billing:ops"] }, invoiceId);
          return {
            id: inv.id, tenantId: inv.tenantId, payerId: inv.accountId,
            status: inv.status, amountPaidMinor: inv.amountPaidMinor,
            currency: inv.currency,
            providerId: null, providerSessionId: null,
          };
        } catch {
          return null;
        }
      },
    },
    membershipRole,
    isPlatformAdmin: (ctx) => platformCan(ctx, "platform.billing.refund"),
  });
  app.registry.registerModule({ name: "billing", routes: refunds121.routes });

  // 126-130: single hold path = this module's reservation (see
  // wiring-steps-0126-0130.js). Ledger/destination ports unbound by
  // default; no licensed provider registered.
  const payouts126 = createPayoutWiring({
    ...(payoutDeps.service ? { service: payoutDeps.service } : {}),
    ...(payoutDeps.provider !== undefined
      ? { provider: payoutDeps.provider } : {}),
    ...(payoutDeps.ledger && payoutDeps.destinations
      ? { ledger: payoutDeps.ledger,
          destinations: payoutDeps.destinations } : {}),
    ...(payoutDeps.onAudit ? { onAudit: payoutDeps.onAudit } : {}),
    membershipRole,
    isPlatformOperator: (ctx) =>
      platformCan(ctx, "platform.wallet.operate"),
  });
  app.registry.registerModule({ name: "payments", routes: payouts126.routes });

  // 131-135: no seeded tax rule, tenant-profile port unbound unless
  // injected (tenant records carry no country/region yet).
  const tax131 = createTaxWiring({
    ...(taxDeps.service ? { service: taxDeps.service } : {}),
    ...(taxDeps.tenantProfile
      ? { tenantProfile: taxDeps.tenantProfile } : {}),
    membershipRole,
    isPlatformAdmin: (ctx) =>
      platformCan(ctx, "platform.billing.plan.manage"),
  });
  app.registry.registerModule({ name: "billing", routes: tax131.routes });

  // 136-140: search core beside legacy search; sourcePort unbound
  // unless injected (reindex honest 503).
  const searchCore136 = createSearchCoreWiring({
    ...(searchCoreDeps.service
      ? { service: searchCoreDeps.service } : {}),
    ...(searchCoreDeps.sourcePort
      ? { sourcePort: searchCoreDeps.sourcePort } : {}),
    membershipRole,
    isPlatformAdmin: (ctx) =>
      platformCan(ctx, "platform.system.configure"),
  });
  app.registry.registerModule(
    { name: "search", routes: searchCore136.routes });

  // ---- steps 141-165: rate limit, observability, backup, restore
  // drill, error catalog (construction + honest ports above) ----
  app.registry.registerModule(
    { name: "platform", routes: rateLimit141.routes });
  app.registry.registerModule(
    { name: "observability", routes: observability146.routes });
  app.registry.registerModule(
    { name: "backup", routes: backup151.routes });
  app.registry.registerModule(
    { name: "platform", routes: restore156.routes });
  app.registry.registerModule(
    { name: "platform", routes: errors161.routes });
  // ---- steps 166-190: accessibility, api contract, data model,
  // migrations + rollback (construction + honest ports above) ----
  app.registry.registerModule(
    { name: "design", routes: accessibility166.routes });
  app.registry.registerModule(
    { name: "platform", routes: apiContract171.routes });
  app.registry.registerModule(
    { name: "platform", routes: dataModel176.routes });
  app.registry.registerModule(
    { name: "platform", routes: migrations181.routes });
  app.registry.registerModule(
    { name: "platform", routes: rollback186.routes });
  // ---- steps 191-215: kill switch, secrets, identity
  // verification, institution onboarding, classes (construction +
  // honest ports above) ----
  app.registry.registerModule(
    { name: "platform", routes: killSwitch191.routes });
  app.registry.registerModule(
    { name: "platform", routes: secrets196.routes });
  app.registry.registerModule(
    { name: "identity", routes: verification201.routes });
  app.registry.registerModule(
    { name: "institution", routes: onboarding206.routes });
  app.registry.registerModule(
    { name: "academic", routes: classes211.routes });
  // ---- steps 216-240: sections, subjects, teacher invitations,
  // website draft, routine (construction + honest ports above) ----
  app.registry.registerModule(
    { name: "academic", routes: sections216.routes });
  app.registry.registerModule(
    { name: "academic", routes: subjects221.routes });
  app.registry.registerModule(
    { name: "institution", routes: teacherInvitations226.routes });
  app.registry.registerModule(
    { name: "site-builder", routes: websiteDraft231.routes });
  app.registry.registerModule(
    { name: "academic", routes: routine236.routes });
  // ---- steps 241-265: academic attendance, notice, institution
  // exam (admission/fees additions ride education-wiring below) ----
  app.registry.registerModule(
    { name: "academic", routes: academicAttendance241.routes });
  app.registry.registerModule(
    { name: "communication", routes: notice256.routes });
  app.registry.registerModule(
    { name: "exam", routes: institutionExam261.routes });
  // ---- steps 266-290: institution result, question bank,
  // certificate, child safety, course catalog ----
  app.registry.registerModule(
    { name: "exam", routes: institutionResult266.routes });
  app.registry.registerModule(
    { name: "exam", routes: questionBank271.routes });
  app.registry.registerModule(
    { name: "certificate", routes: certificate276.routes });
  app.registry.registerModule(
    { name: "safety", routes: childSafety281.routes });
  app.registry.registerModule(
    { name: "learning", routes: courseCatalog286.routes });
  // ---- steps 291-315: lesson, book catalog, progress,
  // assessment, language learning ----
  app.registry.registerModule(
    { name: "learning", routes: lesson291.routes });
  app.registry.registerModule(
    { name: "books", routes: bookCatalog296.routes });
  app.registry.registerModule(
    { name: "learning", routes: progress301.routes });
  app.registry.registerModule(
    { name: "learning", routes: assessment306.routes });
  app.registry.registerModule(
    { name: "language", routes: languageLearning311.routes });
  // ---- steps 316-340: practice, mistake notebook, streak,
  // AI teacher, guardian link ----
  app.registry.registerModule(
    { name: "learning", routes: practice316.routes });
  app.registry.registerModule(
    { name: "learning", routes: mistakeNotebook321.routes });
  app.registry.registerModule(
    { name: "learning", routes: streak326.routes });
  app.registry.registerModule(
    { name: "ai", routes: aiTeacher331.routes });
  app.registry.registerModule(
    { name: "safety", routes: guardianLink336.routes });
  // ---- steps 341-365: teacher/student/institution dashboards,
  // mobile learning, empty states ----
  app.registry.registerModule(
    { name: "learning", routes: teacherDashboard341.routes });
  app.registry.registerModule(
    { name: "learning", routes: studentDashboard346.routes });
  app.registry.registerModule(
    { name: "institution", routes: institutionDashboard351.routes });
  app.registry.registerModule(
    { name: "learning", routes: mobileLearning356.routes });
  app.registry.registerModule(
    { name: "platform", routes: emptyStates361.routes });
  // ---- steps 366-390: bilingual, offline draft, progress
  // report, digital shop, product catalog ----
  app.registry.registerModule(
    { name: "platform", routes: bilingual366.routes });
  app.registry.registerModule(
    { name: "platform", routes: offlineDraft371.routes });
  app.registry.registerModule(
    { name: "learning", routes: progressReport376.routes });
  app.registry.registerModule(
    { name: "shop", routes: digitalShop381.routes });
  app.registry.registerModule(
    { name: "shop", routes: productCatalog386.routes });
  // ---- steps 391-415: checkout, order, refund flow,
  // creator profile, publishing ----
  app.registry.registerModule(
    { name: "shop", routes: checkout391.routes });
  app.registry.registerModule(
    { name: "shop", routes: order396.routes });
  app.registry.registerModule(
    { name: "shop", routes: refundFlow401.routes });
  app.registry.registerModule(
    { name: "creator", routes: creatorProfile406.routes });
  app.registry.registerModule(
    { name: "creator", routes: publishing411.routes });
  // ---- steps 416-440: earning ledger, creator payout,
  // review (freelance work + proposal register after the
  // marketplace modules below, so GET /api/v1/jobs/:id never
  // shadows the jobs board/employers/my-* literals) ----
  app.registry.registerModule(
    { name: "earning", routes: earningLedger416.routes });
  app.registry.registerModule(
    { name: "creator", routes: creatorPayout421.routes });
  app.registry.registerModule(
    { name: "creator", routes: review426.routes });
  const comms = registerCommsModules(app, {
    tenant, rbac, now, communityDeps, chatDeps, supportDeps, notificationsDeps,
  });
  // Wave 27: from here on, tenant invites notify in-app (see
  // notifyTenantInvite above). In PG mode this is the hydrated
  // write-through service, so the notification persists too.
  inviteNotifier.notifications = comms.notifications;
  // Wave 19: notifications email channel from the same provider,
  // unless the caller already supplied one (deps or injected
  // service). Deliveries that landed in no_provider before a
  // provider existed are requeued — they were honestly not sent,
  // now they really can be.
  let mailRequeuedNoProvider = 0;
  if (serverMail?.configured && !comms.notifications.providers?.email) {
    comms.notifications.setProvider("email", serverMail.providers.email);
    mailRequeuedNoProvider = await
      comms.notifications.requeueNoProvider({ channel: "email" });
  }
  // Steps 76-80: mail honest-state routes over the SAME notifications
  // service (provider already attached above, so status/requeue tell
  // the truth). Reads re-derive platform vs tenant-admin scope in the
  // handler; requeue/recover stay platform-only. No provider = the
  // routes say not_configured / 503, never "sent".
  const mailHonest = createMailHonestStateWiring({
    notifications: comms.notifications, rbac, tenant, serverMail,
  });
  // Mail routes live in the notifications module (mail-routes.js);
  // registering a phantom "mail" module would break the module
  // catalog counts (discovered/catalog vs wired).
  app.registry.registerModule({ name: "notifications", routes: mailHonest.routes });
  const platform = registerPlatformModules(app, {
    identity, rbac, now, siteBuilderDeps, miniappsDeps, developerDeps,
    searchDeps, reputationDeps,
  });
  const education = registerEducationModules(app, {
    tenant, rbac, now,
    institutionDeps, examDeps, attendanceDeps, feesDeps, admissionDeps,
    childAccountIdsFor,
  });
  admission341Ref = education.admission;
  const marketplace = registerMarketplaceModules(app, {
    rbac, now,
    shopDeps, freelanceDeps, creatorDeps, portfolioDeps, jobsDeps, bookingDeps,
  });
  // ---- steps 431-440: freelance work, proposal (after
  // marketplace/jobs literals; see above) ----
  app.registry.registerModule(
    { name: "freelance", routes: freelanceWork431.routes });
  app.registry.registerModule(
    { name: "freelance", routes: proposal436.routes });
  // ---- steps 441-465: escrow status, dispute, reputation
  // link, portfolio items, personal project ----
  app.registry.registerModule(
    { name: "freelance", routes: escrowStatus441.routes });
  app.registry.registerModule(
    { name: "freelance", routes: dispute446.routes });
  app.registry.registerModule(
    { name: "reputation", routes: reputationLink451.routes });
  app.registry.registerModule(
    { name: "portfolio", routes: portfolioItems456.routes });
  app.registry.registerModule(
    { name: "portfolio", routes: personalProject461.routes });
  // ---- steps 466-490: affiliate, coupon, bundle,
  // community group, forum ----
  app.registry.registerModule(
    { name: "earning", routes: affiliate466.routes });
  app.registry.registerModule(
    { name: "shop", routes: coupon471.routes });
  app.registry.registerModule(
    { name: "shop", routes: bundle476.routes });
  app.registry.registerModule(
    { name: "community", routes: communityGroup481.routes });
  app.registry.registerModule(
    { name: "community", routes: forum486.routes });
  // ---- steps 491-515: chat core, moderation, report
  // system, search quality, fraud prevention ----
  app.registry.registerModule(
    { name: "chat", routes: chatCore491.routes });
  app.registry.registerModule(
    { name: "community", routes: moderation496.routes });
  app.registry.registerModule(
    { name: "community", routes: reportSystem501.routes });
  app.registry.registerModule(
    { name: "search", routes: searchQuality506.routes });
  app.registry.registerModule(
    { name: "platform", routes: fraudPrevention511.routes });
  // ---- steps 516-540: ads structure, analytics core,
  // multi-vendor, membership, online booking ----
  app.registry.registerModule(
    { name: "ads", routes: adsStructure516.routes });
  app.registry.registerModule(
    { name: "analytics", routes: analyticsCore521.routes });
  app.registry.registerModule(
    { name: "shop", routes: multiVendor526.routes });
  app.registry.registerModule(
    { name: "billing", routes: membership531.routes });
  app.registry.registerModule(
    { name: "booking", routes: onlineBooking536.routes });
  // ---- steps 541-565: podcast, online event, theme
  // structure, plugin sandbox, SDK ----
  app.registry.registerModule(
    { name: "creator", routes: podcast541.routes });
  app.registry.registerModule(
    { name: "booking", routes: onlineEvent546.routes });
  app.registry.registerModule(
    { name: "developer", routes: themeStructure551.routes });
  app.registry.registerModule(
    { name: "developer", routes: pluginSandbox556.routes });
  app.registry.registerModule(
    { name: "developer", routes: sdk561.routes });
  // ---- steps 566-590: CLI, submission, review queue,
  // directory, versioning ----
  app.registry.registerModule(
    { name: "developer", routes: cli566.routes });
  app.registry.registerModule(
    { name: "developer", routes: submission571.routes });
  app.registry.registerModule(
    { name: "developer", routes: reviewQueue576.routes });
  app.registry.registerModule(
    { name: "developer", routes: directory581.routes });
  app.registry.registerModule(
    { name: "developer", routes: versioning586.routes });
  // ---- steps 591-615: rollback, revenue share,
  // mini-app structure, mini-app permissions,
  // mini-app market ----
  app.registry.registerModule(
    { name: "developer", routes: rollback591.routes });
  app.registry.registerModule(
    { name: "developer", routes: revenueShare596.routes });
  app.registry.registerModule(
    { name: "developer", routes: miniAppStructure601.routes });
  app.registry.registerModule(
    { name: "developer", routes: miniAppPermission606.routes });
  app.registry.registerModule(
    { name: "developer", routes: miniAppMarket611.routes });
  // ---- steps 616-640: api key, webhook delivery, AI
  // gateway, model routing, cost ceiling ----
  app.registry.registerModule(
    { name: "developer", routes: apiKey616.routes });
  app.registry.registerModule(
    { name: "developer", routes: webhookDelivery621.routes });
  app.registry.registerModule(
    { name: "developer", routes: aiGateway626.routes });
  app.registry.registerModule(
    { name: "developer", routes: modelRouting631.routes });
  app.registry.registerModule(
    { name: "developer", routes: costCeiling636.routes });
  // ---- steps 641-665: prompt safety, AI assistant,
  // automation market, SSO provider, hosting structure
  // (real catalog names developer/identity) ----
  app.registry.registerModule(
    { name: "developer", routes: promptSafety641.routes });
  app.registry.registerModule(
    { name: "developer", routes: aiAssistant646.routes });
  app.registry.registerModule(
    { name: "developer", routes: automationMarket651.routes });
  app.registry.registerModule(
    { name: "identity", routes: ssoProvider656.routes });
  app.registry.registerModule(
    { name: "developer", routes: hostingStructure661.routes });
  // ---- steps 666-690: developer analytics, theme
  // templates, plugin templates, security scan, license
  // verification (real catalog name developer) ----
  app.registry.registerModule(
    { name: "developer",
      routes: developerAnalytics666.routes });
  app.registry.registerModule(
    { name: "developer", routes: themeTemplate671.routes });
  app.registry.registerModule(
    { name: "developer", routes: pluginTemplates676.routes });
  app.registry.registerModule(
    { name: "developer", routes: securityScan681.routes });
  app.registry.registerModule(
    { name: "developer",
      routes: licenseVerification686.routes });
  // ---- steps 691-715: update system, support forum,
  // design system, color control, mobile rules (real
  // catalog name developer) ----
  app.registry.registerModule(
    { name: "developer", routes: updateSystem691.routes });
  app.registry.registerModule(
    { name: "developer", routes: supportForum696.routes });
  app.registry.registerModule(
    { name: "developer", routes: designSystem701.routes });
  app.registry.registerModule(
    { name: "developer", routes: colorControl706.routes });
  app.registry.registerModule(
    { name: "developer", routes: mobileRules711.routes });
  // ---- steps 716-740: accessibility checks, mockup,
  // QA strategy, automated testing, regression (real
  // catalog name developer) ----
  app.registry.registerModule(
    { name: "developer",
      routes: accessibilityChecks716.routes });
  app.registry.registerModule(
    { name: "developer", routes: mockup721.routes });
  app.registry.registerModule(
    { name: "developer", routes: qaStrategy726.routes });
  app.registry.registerModule(
    { name: "developer",
      routes: automatedTesting731.routes });
  app.registry.registerModule(
    { name: "developer", routes: regression736.routes });
  // ---- steps 741-765: role verification, defect
  // list, release process (developer), incident
  // handling, alerting (platform) ----
  app.registry.registerModule(
    { name: "developer",
      routes: roleVerification741.routes });
  app.registry.registerModule(
    { name: "developer", routes: defectList746.routes });
  app.registry.registerModule(
    { name: "developer",
      routes: releaseProcess751.routes });
  app.registry.registerModule(
    { name: "platform",
      routes: incidentHandling756.routes });
  app.registry.registerModule(
    { name: "platform", routes: alerting761.routes });
  // ---- steps 766-790: cost control, language RTL,
  // currency, country payments, legal pages (real
  // catalog name platform) ----
  app.registry.registerModule(
    { name: "platform", routes: costControl766.routes });
  app.registry.registerModule(
    { name: "platform", routes: languageRtl771.routes });
  app.registry.registerModule(
    { name: "platform", routes: currency776.routes });
  app.registry.registerModule(
    { name: "platform",
      routes: countryPayments781.routes });
  app.registry.registerModule(
    { name: "platform", routes: legalPages786.routes });
  // ---- steps 791-815: support desk, proof gate,
  // pilot readiness, pricing test, feedback
  // collection (real catalog name platform) ----
  app.registry.registerModule(
    { name: "platform", routes: supportDesk791.routes });
  app.registry.registerModule(
    { name: "platform", routes: proofGate796.routes });
  app.registry.registerModule(
    { name: "platform",
      routes: pilotReadiness801.routes });
  app.registry.registerModule(
    { name: "platform", routes: pricingTest806.routes });
  app.registry.registerModule(
    { name: "platform",
      routes: feedbackCollection811.routes });
  // ---- steps 816-840: load test, security audit,
  // privacy, data deletion, data export (real
  // catalog name platform) ----
  app.registry.registerModule(
    { name: "platform", routes: loadTest816.routes });
  app.registry.registerModule(
    { name: "platform",
      routes: securityAudit821.routes });
  app.registry.registerModule(
    { name: "platform", routes: privacy826.routes });
  app.registry.registerModule(
    { name: "platform",
      routes: dataDeletion831.routes });
  app.registry.registerModule(
    { name: "platform", routes: dataExport836.routes });
  // ---- steps 841-865: data import, document merge
  // (extra), document reconciliation (chunk scope),
  // content type, field builder, taxonomy (real
  // catalog name platform) ----
  app.registry.registerModule(
    { name: "platform", routes: dataImport841.routes });
  app.registry.registerModule(
    { name: "platform",
      routes: documentMerge846.routes });
  app.registry.registerModule(
    { name: "platform",
      routes: documentReconciliation846.routes });
  app.registry.registerModule(
    { name: "platform", routes: contentType851.routes });
  app.registry.registerModule(
    { name: "platform",
      routes: fieldBuilder856.routes });
  app.registry.registerModule(
    { name: "platform", routes: taxonomy861.routes });
  // ---- steps 866-890: page builder, form builder,
  // template library, blog, news (real catalog name
  // platform) ----
  app.registry.registerModule(
    { name: "platform", routes: pageBuilder866.routes });
  app.registry.registerModule(
    { name: "platform", routes: formBuilder871.routes });
  app.registry.registerModule(
    { name: "platform",
      routes: templateLibrary876.routes });
  app.registry.registerModule(
    { name: "platform", routes: blog881.routes });
  app.registry.registerModule(
    { name: "platform", routes: news886.routes });
  // ---- steps 891-915: magazine, landing page,
  // company site, gallery, CV site (real catalog
  // name platform) ----
  app.registry.registerModule(
    { name: "platform", routes: magazine891.routes });
  app.registry.registerModule(
    { name: "platform",
      routes: landingPage896.routes });
  app.registry.registerModule(
    { name: "platform",
      routes: companySite901.routes });
  app.registry.registerModule(
    { name: "platform", routes: gallery906.routes });
  app.registry.registerModule(
    { name: "platform", routes: cvSite911.routes });
  // ---- steps 916-940: job board, directory,
  // classified, review compare, wiki docs (real
  // catalog name platform) ----
  app.registry.registerModule(
    { name: "platform", routes: jobBoard916.routes });
  app.registry.registerModule(
    { name: "platform", routes: directory921.routes });
  app.registry.registerModule(
    { name: "platform", routes: classified926.routes });
  app.registry.registerModule(
    { name: "platform",
      routes: reviewCompare931.routes });
  app.registry.registerModule(
    { name: "platform", routes: wikiDocs936.routes });
  // ---- steps 941-965: helpdesk, crm-light,
  // auction, nonprofit donation, saas product page
  // (real catalog name platform) ----
  app.registry.registerModule(
    { name: "platform", routes: helpdesk941.routes });
  app.registry.registerModule(
    { name: "platform", routes: crmLight946.routes });
  app.registry.registerModule(
    { name: "platform", routes: auction951.routes });
  app.registry.registerModule(
    { name: "platform",
      routes: nonprofitDonation956.routes });
  app.registry.registerModule(
    { name: "platform",
      routes: saasProductPage961.routes });
  // ---- steps 966-990: seo, template verification,
  // scope gate, crowdfunding gate, site permission
  // (real catalog name platform) ----
  app.registry.registerModule(
    { name: "platform", routes: seo966.routes });
  app.registry.registerModule(
    { name: "platform",
      routes: templateVerification971.routes });
  app.registry.registerModule(
    { name: "platform", routes: scopeGate976.routes });
  app.registry.registerModule(
    { name: "platform",
      routes: crowdfundingGate981.routes });
  app.registry.registerModule(
    { name: "platform",
      routes: sitePermission986.routes });
  // ---- steps 991-1000: site analytics, site
  // export (real catalog name platform) ----
  app.registry.registerModule(
    { name: "platform",
      routes: siteAnalytics991.routes });
  app.registry.registerModule(
    { name: "platform", routes: siteExport996.routes });
  const aiEarning = registerAiEarningModules(app, {
    identity, rbac, now, aiDeps, earningDeps,
  });
  const infra = registerInfraModules(app, {
    tenant, rbac, now,
    rootDomain: tenantDeps.config?.rootDomain ?? null,
    filesDeps, auditDeps, domainsDeps, languageDeps,
    reservedChecker: (input) => reservedNames.checker(input),
    // Old domains reserved route forwards into the joint list so
    // similarity variants block everywhere, not only exact match.
    onReservedNameAdded: async ({ name, by, reason }) => {
      await reservedNames.service.addDynamic({
        name, by, reason, category: "authority", contexts: [],
      });
    },
  });
  hostGuardRef = infra.resolveHost;
  auditRef = infra.audit ?? null;
  domainsDynamicRef = infra.domains?.store?.dynamicReserved ?? null;
  // Boot sync: names already in the domains dynamic list (injected
  // or snapshot-hydrated service) join the joint list with their
  // recorded actor/reason. A name the joint service refuses keeps
  // its exact-match gate via domainsDynamicRef and is logged —
  // never silently dropped, never a boot failure for one name.
  if (domainsDynamicRef) {
    for (const entry of domainsDynamicRef.values()) {
      try {
        await reservedNames.service.addDynamic({
          name: entry.name,
          by: entry.addedBy || "system",
          reason: entry.reason || "domains reserved list boot sync",
          category: "authority", contexts: [],
        });
      } catch (err) {
        logger?.error?.(
          `reserved-names boot sync refused domains name ${entry.name}`,
          err);
      }
    }
  }
  const growth = registerGrowthModules(app, {
    identity, rbac, now, ssoDeps, adsDeps, automationDeps, analyticsDeps,
  });

  // Wave 19 queue worker: drains identity resend/recovery jobs and
  // the notifications queue (no-op without a configured provider or
  // with workerIntervalMs: 0; tests drive app.mail.drainOnce()).
  serverMail?.startWorker({
    identity, notifications: comms.notifications, logger,
  });

  // Steps 151-155 scheduler seam: only when the host opts in with an
  // interval; default is no scheduler and runScheduled stays a
  // host-called service method. Failures already alert via the
  // backup service; the interval never claims a backup happened.
  let backupTimer = null;
  if (backup151.schedulerBound) {
    backupTimer = setInterval(() => {
      backup151.service.runScheduled(
        { accountId: "system", role: "system" })
        .catch((err) => logger?.error?.("scheduled backup failed", err));
    }, backupDeps.scheduleIntervalMs);
    backupTimer.unref?.();
  }

  const closeHttp = app.close.bind(app);
  return Object.assign(app, {
    services: {
      identity, tenant, rbac,
      passwordRecovery: passwordRecovery.service,
      recoveryStore: passwordRecovery.store,
      recoveryAudit: passwordRecovery.audit,
      permissionMatrix: permissionMatrix.service,
      permissionCache: permissionMatrix.cache,
      tenantCreation: tenantCreation.service,
      tenantCreationStore: tenantCreation.store,
      reservedNames: reservedNames.service,
      profile: profileWiring.service,
      avatars: avatarWiring.service,
      // Null when WEBAUTHN_* config is absent (routes answer 503
      // not_configured); never a fabricated service.
      passkey: passkeyWiring.service,
      passkeyRepo: passkeyWiring.repo,
      ...content, ...money, ...comms, ...platform,
      walletLedger: walletLedger.service,
      balance: balance.service,
      billingPlans: billingPlans.service,
      billingPlanWiring: billingPlans,
      invoices106,
      paymentAdapter: paymentAdapter.service,
      paymentAdapterWiring: paymentAdapter,
      webhooks116: webhooks116.service,
      webhookWiring: webhooks116,
      refunds121: refunds121.service,
      refundWiring: refunds121,
      payouts126: payouts126.service,
      payoutWiring: payouts126,
      tax131: tax131.service,
      taxWiring: tax131,
      searchCore: searchCore136.service,
      searchCoreWiring: searchCore136,
      rateLimit141: rateLimit141.service,
      rateLimitWiring: rateLimit141,
      observability146: observability146.service,
      observabilityWiring: observability146,
      backup151: backup151.service,
      backupWiring: backup151,
      restoreDrill156: restore156.service,
      restoreDrillWiring: restore156,
      errorCatalog161: errors161.service,
      errorWiring: errors161,
      accessibility166: accessibility166.service,
      accessibilityWiring: accessibility166,
      apiContract171: apiContract171.service,
      apiContractWiring: apiContract171,
      dataModel176: dataModel176.service,
      dataModelWiring: dataModel176,
      migrations181: migrations181.service,
      migrationWiring: migrations181,
      rollback186: rollback186.service,
      rollbackWiring: rollback186,
      killSwitch191: killSwitch191.service,
      killSwitchWiring: killSwitch191,
      secrets196: secrets196.service,
      secretsWiring: secrets196,
      verification201: verification201.service,
      identityVerificationWiring: verification201, // not verificationWiring: infra file-verification owns that name
      onboarding206: onboarding206.service,
      onboardingWiring: onboarding206,
      classes211: classes211.service,
      classWiring: classes211,
      sections216: sections216.service,
      sectionWiring: sections216,
      subjects221: subjects221.service,
      subjectWiring: subjects221,
      teacherInvitations226: teacherInvitations226.service,
      teacherInvitationWiring: teacherInvitations226,
      websiteDraft231: websiteDraft231.service,
      websiteDraftWiring: websiteDraft231,
      routine236: routine236.service,
      routineWiring: routine236,
      academicAttendance241: academicAttendance241.service,
      academicAttendanceWiring: academicAttendance241,
      notice256: notice256.service,
      noticeWiring: notice256,
      institutionExam261: institutionExam261.service,
      institutionExamWiring: institutionExam261,
      institutionResult266: institutionResult266.service,
      institutionResultWiring: institutionResult266,
      questionBank271: questionBank271.service,
      questionBankWiring: questionBank271,
      certificate276: certificate276.service,
      certificateWiring: certificate276,
      childSafety281: childSafety281.service,
      childSafetyWiring: childSafety281,
      courseCatalog286: courseCatalog286.service,
      courseCatalogWiring: courseCatalog286,
      lesson291: lesson291.service,
      lessonWiring: lesson291,
      bookCatalog296: bookCatalog296.service,
      bookCatalogWiring: bookCatalog296,
      progress301: progress301.service,
      progressWiring: progress301,
      assessment306: assessment306.service,
      assessmentWiring: assessment306,
      languageLearning311: languageLearning311.service,
      languageLearningWiring: languageLearning311,
      practice316: practice316.service,
      practiceWiring: practice316,
      mistakeNotebook321: mistakeNotebook321.service,
      mistakeNotebookWiring: mistakeNotebook321,
      streak326: streak326.service,
      streakWiring: streak326,
      aiTeacher331: aiTeacher331.service,
      aiTeacherWiring: aiTeacher331,
      guardianLink336: guardianLink336.service,
      guardianLinkWiring: guardianLink336,
      teacherDashboard341: teacherDashboard341.service,
      teacherDashboardWiring: teacherDashboard341,
      studentDashboard346: studentDashboard346.service,
      studentDashboardWiring: studentDashboard346,
      institutionDashboard351: institutionDashboard351.service,
      institutionDashboardWiring: institutionDashboard351,
      mobileLearning356: mobileLearning356.service,
      mobileLearningWiring: mobileLearning356,
      emptyStates361: emptyStates361.service,
      emptyStateWiring: emptyStates361,
      bilingual366: bilingual366.service,
      bilingualWiring: bilingual366,
      offlineDraft371: offlineDraft371.service,
      offlineDraftWiring: offlineDraft371,
      progressReport376: progressReport376.service,
      progressReportWiring: progressReport376,
      digitalShop381: digitalShop381.service,
      digitalShopWiring: digitalShop381,
      productCatalog386: productCatalog386.service,
      productCatalogWiring: productCatalog386,
      checkout391: checkout391.service,
      checkoutWiring: checkout391,
      order396: order396.service,
      orderWiring: order396,
      refundFlow401: refundFlow401.service,
      refundFlowWiring: refundFlow401,
      creatorProfile406: creatorProfile406.service,
      creatorProfileWiring: creatorProfile406,
      publishing411: publishing411.service,
      publishingWiring: publishing411,
      earningLedger416: earningLedger416.service,
      earningLedgerWiring: earningLedger416,
      creatorPayout421: creatorPayout421.service,
      creatorPayoutWiring: creatorPayout421,
      review426: review426.service,
      reviewWiring: review426,
      freelanceWork431: freelanceWork431.service,
      freelanceWorkWiring: freelanceWork431,
      proposal436: proposal436.service,
      proposalWiring: proposal436,
      escrowStatus441: escrowStatus441.service,
      escrowStatusWiring: escrowStatus441,
      dispute446: dispute446.service,
      disputeWiring: dispute446,
      reputationLink451: reputationLink451.service,
      reputationLinkWiring: reputationLink451,
      portfolioItems456: portfolioItems456.service,
      portfolioItemWiring: portfolioItems456,
      personalProject461: personalProject461.service,
      personalProjectWiring: personalProject461,
      affiliate466: affiliate466.service,
      affiliateWiring: affiliate466,
      coupon471: coupon471.service,
      couponWiring: coupon471,
      bundle476: bundle476.service,
      bundleWiring: bundle476,
      communityGroup481: communityGroup481.service,
      communityGroupWiring: communityGroup481,
      forum486: forum486.service,
      forumWiring: forum486,
      chatCore491: chatCore491.service,
      chatCoreWiring: chatCore491,
      moderation496: moderation496.service,
      moderationWiring: moderation496,
      reportSystem501: reportSystem501.service,
      reportSystemWiring: reportSystem501,
      searchQuality506: searchQuality506.service,
      searchQualityWiring: searchQuality506,
      fraudPrevention511: fraudPrevention511.service,
      fraudPreventionWiring: fraudPrevention511,
      adsStructure516: adsStructure516.service,
      adsStructureWiring: adsStructure516,
      analyticsCore521: analyticsCore521.service,
      analyticsCoreWiring: analyticsCore521,
      multiVendor526: multiVendor526.service,
      multiVendorWiring: multiVendor526,
      membership531: membership531.service,
      membershipWiring: membership531,
      onlineBooking536: onlineBooking536.service,
      onlineBookingWiring: onlineBooking536,
      podcast541: podcast541.service,
      podcastWiring: podcast541,
      onlineEvent546: onlineEvent546.service,
      onlineEventWiring: onlineEvent546,
      themeStructure551: themeStructure551.service,
      themeStructureWiring: themeStructure551,
      pluginSandbox556: pluginSandbox556.service,
      pluginSandboxWiring: pluginSandbox556,
      sdk561: sdk561.service,
      sdkWiring: sdk561,
      cli566: cli566.service,
      cliWiring: cli566,
      submission571: submission571.service,
      submissionWiring: submission571,
      reviewQueue576: reviewQueue576.service,
      reviewQueueWiring: reviewQueue576,
      directory581: directory581.service,
      directoryWiring: directory581,
      versioning586: versioning586.service,
      versioningWiring: versioning586,
      rollback591: rollback591.service,
      developerRollbackWiring: rollback591,
      revenueShare596: revenueShare596.service,
      revenueShareWiring: revenueShare596,
      miniAppStructure601: miniAppStructure601.service,
      miniAppStructureWiring: miniAppStructure601,
      miniAppPermission606: miniAppPermission606.service,
      miniAppPermissionWiring: miniAppPermission606,
      miniAppMarket611: miniAppMarket611.service,
      miniAppMarketWiring: miniAppMarket611,
      apiKey616: apiKey616.service,
      apiKeyWiring: apiKey616,
      webhookDelivery621: webhookDelivery621.service,
      webhookDeliveryWiring: webhookDelivery621,
      aiGateway626: aiGateway626.service,
      aiGatewayWiring: aiGateway626,
      modelRouting631: modelRouting631.service,
      modelRoutingWiring: modelRouting631,
      costCeiling636: costCeiling636.service,
      costCeilingWiring: costCeiling636,
      promptSafety641: promptSafety641.service,
      promptSafetyWiring: promptSafety641,
      aiAssistant646: aiAssistant646.service,
      aiAssistantWiring: aiAssistant646,
      automationMarket651: automationMarket651.service,
      automationMarketWiring: automationMarket651,
      ssoProvider656: ssoProvider656.service,
      ssoProviderWiring: ssoProvider656,
      hostingStructure661: hostingStructure661.service,
      hostingStructureWiring: hostingStructure661,
      developerAnalytics666: developerAnalytics666.service,
      developerAnalyticsWiring: developerAnalytics666,
      themeTemplate671: themeTemplate671.service,
      themeTemplateWiring: themeTemplate671,
      pluginTemplates676: pluginTemplates676.service,
      pluginTemplatesWiring: pluginTemplates676,
      securityScan681: securityScan681.service,
      securityScanWiring: securityScan681,
      licenseVerification686: licenseVerification686.service,
      licenseVerificationWiring: licenseVerification686,
      updateSystem691: updateSystem691.service,
      updateSystemWiring: updateSystem691,
      supportForum696: supportForum696.service,
      supportForumWiring: supportForum696,
      designSystem701: designSystem701.service,
      designSystemWiring: designSystem701,
      colorControl706: colorControl706.service,
      colorControlWiring: colorControl706,
      mobileRules711: mobileRules711.service,
      mobileRulesWiring: mobileRules711,
      accessibilityChecks716:
        accessibilityChecks716.service,
      accessibilityChecksWiring: accessibilityChecks716,
      mockup721: mockup721.service,
      mockupWiring: mockup721,
      qaStrategy726: qaStrategy726.service,
      qaStrategyWiring: qaStrategy726,
      automatedTesting731: automatedTesting731.service,
      automatedTestingWiring: automatedTesting731,
      regression736: regression736.service,
      regressionWiring: regression736,
      roleVerification741: roleVerification741.service,
      roleVerificationWiring: roleVerification741,
      defectList746: defectList746.service,
      defectListWiring: defectList746,
      releaseProcess751: releaseProcess751.service,
      releaseProcessWiring: releaseProcess751,
      incidentHandling756: incidentHandling756.service,
      incidentHandlingWiring: incidentHandling756,
      alerting761: alerting761.service,
      alertingWiring: alerting761,
      costControl766: costControl766.service,
      costControlWiring: costControl766,
      languageRtl771: languageRtl771.service,
      languageRtlWiring: languageRtl771,
      currency776: currency776.service,
      currencyWiring: currency776,
      countryPayments781: countryPayments781.service,
      countryPaymentsWiring: countryPayments781,
      legalPages786: legalPages786.service,
      legalPagesWiring: legalPages786,
      supportDesk791: supportDesk791.service,
      supportDeskWiring: supportDesk791,
      proofGate796: proofGate796.service,
      proofGateWiring: proofGate796,
      pilotReadiness801: pilotReadiness801.service,
      pilotReadinessWiring: pilotReadiness801,
      pricingTest806: pricingTest806.service,
      pricingTestWiring: pricingTest806,
      feedbackCollection811:
        feedbackCollection811.service,
      feedbackCollectionWiring: feedbackCollection811,
      loadTest816: loadTest816.service,
      loadTestWiring: loadTest816,
      securityAudit821: securityAudit821.service,
      securityAuditWiring: securityAudit821,
      privacy826: privacy826.service,
      privacyWiring: privacy826,
      dataDeletion831: dataDeletion831.service,
      dataDeletionWiring: dataDeletion831,
      dataExport836: dataExport836.service,
      dataExportWiring: dataExport836,
      dataImport841: dataImport841.service,
      dataImportWiring: dataImport841,
      documentMerge846: documentMerge846.service,
      documentMergeWiring: documentMerge846,
      documentReconciliation846:
        documentReconciliation846.service,
      documentReconciliationWiring:
        documentReconciliation846,
      contentType851: contentType851.service,
      contentTypeWiring: contentType851,
      fieldBuilder856: fieldBuilder856.service,
      fieldBuilderWiring: fieldBuilder856,
      taxonomy861: taxonomy861.service,
      taxonomyWiring: taxonomy861,
      pageBuilder866: pageBuilder866.service,
      pageBuilderWiring: pageBuilder866,
      formBuilder871: formBuilder871.service,
      formBuilderWiring: formBuilder871,
      templateLibrary876: templateLibrary876.service,
      templateLibraryWiring: templateLibrary876,
      blog881: blog881.service,
      blogWiring: blog881,
      news886: news886.service,
      newsWiring: news886,
      magazine891: magazine891.service,
      magazineWiring: magazine891,
      landingPage896: landingPage896.service,
      landingPageWiring: landingPage896,
      companySite901: companySite901.service,
      companySiteWiring: companySite901,
      gallery906: gallery906.service,
      galleryWiring: gallery906,
      cvSite911: cvSite911.service,
      cvSiteWiring: cvSite911,
      jobBoard916: jobBoard916.service,
      jobBoardWiring: jobBoard916,
      platformDirectory921: directory921.service,
      platformDirectoryWiring: directory921,
      classified926: classified926.service,
      classifiedWiring: classified926,
      reviewCompare931: reviewCompare931.service,
      reviewCompareWiring: reviewCompare931,
      wikiDocs936: wikiDocs936.service,
      wikiDocsWiring: wikiDocs936,
      helpdesk941: helpdesk941.service,
      helpdeskWiring: helpdesk941,
      crmLight946: crmLight946.service,
      crmLightWiring: crmLight946,
      auction951: auction951.service,
      auctionWiring: auction951,
      nonprofitDonation956: nonprofitDonation956.service,
      nonprofitDonationWiring: nonprofitDonation956,
      saasProductPage961: saasProductPage961.service,
      saasProductPageWiring: saasProductPage961,
      seo966: seo966.service,
      seoWiring: seo966,
      templateVerification971:
        templateVerification971.service,
      templateVerificationWiring: templateVerification971,
      scopeGate976: scopeGate976.service,
      scopeGateWiring: scopeGate976,
      crowdfundingGate981: crowdfundingGate981.service,
      crowdfundingGateWiring: crowdfundingGate981,
      sitePermission986: sitePermission986.service,
      sitePermissionWiring: sitePermission986,
      siteAnalytics991: siteAnalytics991.service,
      siteAnalyticsWiring: siteAnalytics991,
      siteExport996: siteExport996.service,
      siteExportWiring: siteExport996,
      ...education, ...marketplace, ...aiEarning, ...infra, ...growth,
    },
    persistence: persistent ? "injected" : pg ? "postgres-partial" : "in-memory",
    // Wave 17 database state (null in in-memory mode): redacted
    // describe + exact durable/snapshot/in-memory module lists.
    database: pg ? {
      describe: pg.describe,
      durable: pg.durable,
      snapshotHydrated: pg.snapshotHydrated,
      writeThrough: pg.writeThrough,
      callerInjected: pg.callerInjected,
      inMemory: pg.inMemory,
      // Wave 22: true when buckets count in the shared store
      // (auto-wired PostgreSQL or caller-injected), false only
      // when rate limiting is disabled in database mode.
      rateLimitShared: app.limiter.shared,
      // Wave 23 boot state: counted platform apply (null when not
      // opted in) + runtime-role flags; no URLs/secrets.
      platformMigration: pg.platformMigration,
      boot: pg.boot,
      withAppTenant: pg.withAppTenant,
    } : null,
    loginAudit,
    // Steps 16-20 passkey state: configured or honestly not, which
    // repository mode holds credentials, whether audit storage is
    // bound. rpId is public (it travels in every options answer).
    passkey: Object.freeze({
      configured: passkeyWiring.configured,
      rpId: passkeyWiring.config?.rpId ?? null,
      repoMode: passkeyWiring.repoMode,
      auditBound: passkeyWiring.auditBound,
    }),
    // Wave 19 mail state (null when no mail option was given):
    // redacted describe/readiness, verify probe, manual drain.
    mail: serverMail ? {
      configured: serverMail.configured,
      provider: serverMail.provider,
      requeuedNoProvider: mailRequeuedNoProvider,
      describe: () => serverMail.describe(),
      readiness: () => serverMail.readiness(),
      verify: () => serverMail.verify(),
      drainOnce: () => serverMail.drainOnce(),
      workerRunning: () => serverMail.workerRunning(),
    } : null,
    // Closing the app closes the pool too — a leaked pool would
    // keep the process (and DB connections) alive after SIGTERM.
    close: async () => {
      if (backupTimer) clearInterval(backupTimer);
      serverMail?.stopWorker();
      await closeHttp();
      if (pg) await pg.close();
    },
  });
}

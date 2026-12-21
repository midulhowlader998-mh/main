/**
 * Real request/response body schemas for the core routes (Wave 22 Dev5).
 *
 * Every field, type, bound and required flag below was read out of the
 * handler + service + validation code that actually runs — nothing is
 * guessed from the route name:
 *   auth     modules/identity/routes.ts (body picks + status + body
 *            shape), service.ts (register/login/MFA/step-up returns),
 *            validation.ts (email/handle/password/terms bounds),
 *            types.ts DEFAULT_IDENTITY_CONFIG (age 18-60, terms "v1").
 *   tenant   modules/tenant/routes.ts, service.ts createTenant /
 *            switchContext, types.ts TENANT_KINDS / TenantView /
 *            TenantContext, slug.ts normalizeSlug (3-40, reserved).
 *   wallet   modules/wallet/routes.ts payout-destination handlers,
 *            service.ts add/list/verify/reject/disablePayoutDestination,
 *            types.ts PayoutDestination, money.ts assertId (<=128).
 *
 * Wave 23 Dev3 batch (33 more operations, same rule — read, not
 * guessed):
 *   wallet   routes.ts body picks (str/num coercion to ""/NaN),
 *            service.ts openWallet/getBalance/createTopup/
 *            confirmTopup/requestPayout/executePayout/rejectPayout/
 *            getPoints/earnPoints/spendPoints, types.ts
 *            WalletAccount/WalletBalance/Topup/Payout, errors.ts
 *            status map, money.ts + packages/money predicates.
 *   billing  routes.ts, service.ts createCheckout/
 *            createPaymentIntent/createSubscription/
 *            cancelSubscription/listInvoices/getInvoice, types.ts
 *            CheckoutSession/PaymentIntent/Subscription/Invoice,
 *            errors.ts, money.ts.
 *   payments routes.js (payer/actor forced from session, error
 *            status map), service.js createPayment/requestRefund/
 *            listRefunds/handleWebhook + validateMetadata,
 *            provider.js normalizeWebhookEvent/signature scheme,
 *            money.js (ids <=200).
 *   institution routes.js ONBOARD_FIELDS allowlist + publicResult
 *            stripping, service.js #plan/previewOnboarding/onboard,
 *            validation.js bounds, templates.js INSTITUTION_TYPES.
 *   exam     routes.js ownAttempt, service.js startAttempt/
 *            submitAttempt, validation.js validateAnswers,
 *            results.js computeResult, marking.js breakdown shapes.
 *   fees     routes.js allowlists + role derivation, service.js
 *            createInvoice/generateInvoices/listInvoices/getInvoice/
 *            issueInvoice/recordCollection/getCollection/
 *            verifyCollection/verifyGatewayCollection + #view,
 *            money.js, kill-switch.js.
 *   wiring   server/money-wiring.js + education-wiring.js (dotted
 *            gates, tenant context, step-up stamp, no response
 *            field stripping beyond the institution route's own).
 *
 * Wave 24 Dev2 batch (41 more operations, same rule):
 *   community routes.ts body picks/String() coercions, groups.ts /
 *            posts.ts / qa.ts bounds + returns, types.ts shapes
 *            (epoch-ms integer timestamps, not date-time),
 *            errors.ts status map, store.ts rate limits,
 *            service.ts kill-switch gates.
 *   chat     comms-wiring.js route picks + error status mapping,
 *            service.js views/bounds/defaults (body 4000, group
 *            name 120, 500 members, 6 default reactions),
 *            directory.js requireId (<=200), kill-switch/rate-limit.
 *   support  routes.js picks, service.js ticketView/stats + state
 *            machine, validation.js bounds, states.js vocabularies,
 *            sla.js leg states, errors.js status defaults.
 *   notifications comms-wiring.js picks/clamps/in_app-only enqueue,
 *            service.js enqueue/inbox/delivery shapes, preferences.js
 *            merge validation, templates.js locales/categories,
 *            store.js stats.
 *   wiring   server/comms-wiring.js (tenant-member gate, actor/role
 *            derivation, body allowlists, spoof-key stripping).
 *
 * Wave 25 Dev2 batch (45 more operations, same rule):
 *   learning routes.ts picks + service.ts course/lesson/enrollment/
 *            progress, validation.ts bounds, errors.ts status map,
 *            state-machines.ts transitions; content-wiring.js tenant
 *            gates + membership-derived roles.
 *   courses  routes.js allowlists + error status map, service.js
 *            course/lesson/enrolment shapes + Boolean() coercions,
 *            validation.js bounds, kill-switch.js flags.
 *   books    routes.js query coercions (Number()/trunc/clamp, exact
 *            "true"), service.js publicBook/toc/access + paid gate,
 *            access.js entitlement decision.
 *   shop     routes.js allowlists + public/own redaction + order
 *            views, service.js shop/product/checkout/order shapes,
 *            validation.js (currency uppercased, physical fields
 *            rejected), escrow.js status vocabularies.
 *
 * Wave 26 Dev2 batch (62 more operations, same rule):
 *   freelance routes.js picks + physical-field forwarding, service.js
 *            gig/proposal/contract/milestone shapes, catalog.js
 *            categories/digital-only, validation.js bounds.
 *   creator  routes.js picks + secret forwarding, service.js profile/
 *            tier/content/payout shapes + locked-body view, catalog.js
 *            kinds/categories/misleading-claim guard.
 *   portfolio routes.js picks + provenance forwarding, service.js
 *            snapshot/CV-export shapes, catalog.js slug/provenance.
 *   jobs     routes.js picks + forbidden-field forwarding, service.js
 *            employer/job/application views + pipeline, catalog.js
 *            remote-only categories.
 *   booking  routes.js picks, service.js offering/slot/booking views
 *            + hold/refund state machines, validation.js bounds.
 *   wiring   server/marketplace-wiring.js (no escrow verifier, no
 *            entitlement lookup, no institution resolver, no booking
 *            paymentVerifier/refundProcessor injected by default).
 *
 * Wave 27 Dev2 batch (72 more operations, same rule):
 *   site-builder/miniapps/developer/search/reputation core routes
 *            via server/platform-wiring.js picks + error status
 *            map and each module's store/registry/installs/
 *            service/validation/manifest/catalog code.
 *   tenant   my-invites + invite-by-identifier (Wave 26 routes),
 *            routes.ts + service.ts uniform-202 rule.
 *   identity terms versions admin (Wave 26 routes), routes.ts +
 *            service.ts + server/terms-registry.js SEC-36 rules.
 *   wiring   platform-wiring.js honest defaults: no DNS checker,
 *            no reputation credential secret, developer API keys
 *            are not an auth path, search reputation derived.
 *
 * Wave 28 Dev2 batch (93 more operations, same rule — every
 * sso/ads/automation/analytics route incl. kill-switches):
 *   sso      routes.js authorize/token param aliases, service.js
 *            client/consent/token/introspect/userinfo shapes,
 *            validation.js redirect/PKCE bounds, scopes.js catalog,
 *            errors.js oauth wire mapping, kill-switch.js flags.
 *   ads      service.js advertiser/campaign/ad/event/report views
 *            + state machines, validation.js money/url bounds,
 *            targeting.js narrow axes + forbidden keys,
 *            reporting.js recorded-events-only summary, fraud.js
 *            dedupe/invalid reasons.
 *   automation service.js workflow/run/template shapes, validation.js
 *            DAG/cron/step rules, definitions.js catalogue +
 *            forbidden actions, schema.js field types, engine.js run/
 *            step statuses, quota.js limits, webhook.js signature.
 *   analytics service.js ingest/aggregate/privacy returns,
 *            validation.js event/property/context bounds, privacy.js
 *            PII rejection, aggregate.js summary/funnel/retention/
 *            breakdown, export.js truncation honesty, store.js
 *            stored-event shape.
 *   wiring   server/growth-wiring.js picks + forced session facts
 *            (ads viewer, automation/analytics tenant) + error
 *            status map and honest defaults (no ads funding, no
 *            automation handlers/secret resolver/payment verifier,
 *            no scheduler).
 *
 * Wave 29 Dev2 batch (116 more operations, same rule — every
 * files/audit/domains/language/ai/earning route incl.
 * kill-switches):
 *   files    infra-wiring.js picks + storageKey stripping +
 *            host-port 503s, service.js views/lifecycle,
 *            validation.js allowlist/caps, quota.js,
 *            signed-links.js TTL/download caps.
 *   audit    infra-wiring.js filter picks, service.js query/
 *            export/retention/legal-hold, validation.js,
 *            store.js anchor/head, verify.js, export.js formats.
 *            No append route exists (evidence is in-process).
 *   domains  service.js slug/domain views + honest pending
 *            states, slug.js/domain.js shape rules, reserved.js.
 *   language service.js enrollment/content/cards/drills/
 *            progress, validation.js, srs.js grades, frames.js.
 *   ai       ai-earning-wiring.js bounds + error map,
 *            provider.js completion shape, quota.js usage,
 *            tutor.js modes/quiz validation.
 *   earning  ai-earning-wiring.js allowlists + redaction,
 *            routes.ts statuses, listings/coupons/orders/
 *            ledger/affiliate/reviews bounds and shapes.
 *   wiring   infra-wiring.js honest defaults (no byte transfer/
 *            scanner/delivery/DNS/SSL ports) and ai-earning-
 *            wiring.js (no AI provider/models, budget 0, earning
 *            payment-confirmed route never mounted).
 *
 * Wave 30 Dev2 batch (50 more operations, same rule — every
 * tenant/wallet/billing/payments/rbac route incl. tenant
 * kill-switch; rbac gets its first override file):
 *   tenant   routes.ts + service.ts list/get/settings/members/
 *            invites/accept/decline/revoke/role/remove/submit/
 *            activate/suspension/export/quotas, kill-switch.ts
 *            { flag, enabled, reason } body (VALIDATION_ERROR,
 *            no REASON_REQUIRED code), errors.ts status map.
 *            The membership kill-switch check sits inside the
 *            not-found/self/non-self branches of accept/decline/
 *            revoke/changeRole/removeMember — documented as
 *            implemented, not as intended.
 *   wallet   routes.ts + service.ts statement/limits/transfer/
 *            escrow create/release/refund/dispute/resolve/
 *            freeze/unfreeze; freeze/unfreeze and reads are not
 *            kill-switch gated.
 *   billing  routes.ts + service.ts prices list/create, webhook
 *            (raw payload, x-webhook-signature, refund.succeeded
 *            takes the success-settle path as implemented),
 *            refunds (gateway failure is a 201 failed record),
 *            splits record/read (missing split is 409, not 404).
 *   payments routes.js visiblePayment/list filters, service.js
 *            providers/summary/list/get/reconcile.
 *   rbac     routes.js + service.js explain/effective/matrix/
 *            assignments/custom-roles, catalog.js shapes,
 *            validation.js bounds; bootstrap/kill-switch host-only.
 *   wiring   wiring.js tenant invite probe + RBAC mirror and
 *            rbac adapters (tenantId defaulting, tenant system
 *            roles via membership, member-only custom grants),
 *            money-wiring.js honest defaults (no wallet provider,
 *            no billing gateway, no payments provider).
 *
 * Honesty rules, same as openapi.js: where the server coerces instead
 * of rejecting (locale, rememberMe, deviceLabel) or answers a
 * malformed credential with the generic AUTH_INVALID (login), the
 * schema says so in the description instead of claiming a validation
 * error that never happens. Unknown body fields are ignored by these
 * handlers (they pick named fields), so request schemas do not claim
 * additionalProperties: false; response `data` shapes are exact and do.
 *
 * A key naming a route that no longer exists fails generation loudly
 * (buildOpenApiDocument stale-override check), so renaming a core
 * route cannot leave stale schema behind silently.
 *
 * Wave 28 Dev2: this file outgrew the auto-push per-file limit
 * (450 KiB), so the overrides now live one module per file under
 * openapi-overrides/ (plus helpers.js for the shared builders)
 * and this aggregator merges them. The merge throws on a
 * duplicate operation key across modules, so two modules can
 * never silently shadow each other; the generated document is
 * byte-identical to the pre-split one (verified by hash +
 * openapi:check drift gate). New batches add one module file
 * here, never grow a single file past the push limit.
 */

import { IDENTITY_OVERRIDES } from "./openapi-overrides/identity.js";
import { TENANT_OVERRIDES } from "./openapi-overrides/tenant.js";
import { RBAC_OVERRIDES } from "./openapi-overrides/rbac.js";
import { WALLET_OVERRIDES } from "./openapi-overrides/wallet.js";
import { BILLING_OVERRIDES } from "./openapi-overrides/billing.js";
import { PAYMENTS_OVERRIDES } from "./openapi-overrides/payments.js";
import { INSTITUTION_OVERRIDES } from "./openapi-overrides/institution.js";
import { EXAMS_OVERRIDES } from "./openapi-overrides/exams.js";
import { FEES_OVERRIDES } from "./openapi-overrides/fees.js";
import { COMMUNITY_OVERRIDES } from "./openapi-overrides/community.js";
import { CHAT_OVERRIDES } from "./openapi-overrides/chat.js";
import { SUPPORT_OVERRIDES } from "./openapi-overrides/support.js";
import { NOTIFICATIONS_OVERRIDES } from "./openapi-overrides/notifications.js";
import { LEARNING_OVERRIDES } from "./openapi-overrides/learning.js";
import { COURSES_OVERRIDES } from "./openapi-overrides/courses.js";
import { BOOKS_OVERRIDES } from "./openapi-overrides/books.js";
import { SHOP_OVERRIDES } from "./openapi-overrides/shop.js";
import { FREELANCE_OVERRIDES } from "./openapi-overrides/freelance.js";
import { CREATOR_OVERRIDES } from "./openapi-overrides/creator.js";
import { PORTFOLIO_OVERRIDES } from "./openapi-overrides/portfolio.js";
import { JOBS_OVERRIDES } from "./openapi-overrides/jobs.js";
import { BOOKING_OVERRIDES } from "./openapi-overrides/booking.js";
import { SITE_BUILDER_OVERRIDES } from "./openapi-overrides/site-builder.js";
import { MINIAPPS_OVERRIDES } from "./openapi-overrides/miniapps.js";
import { DEVELOPER_OVERRIDES } from "./openapi-overrides/developer.js";
import { SEARCH_OVERRIDES } from "./openapi-overrides/search.js";
import { REPUTATION_OVERRIDES } from "./openapi-overrides/reputation.js";
import { SSO_OVERRIDES } from "./openapi-overrides/sso.js";
import { ADS_OVERRIDES } from "./openapi-overrides/ads.js";
import { AUTOMATION_OVERRIDES } from "./openapi-overrides/automation.js";
import { ANALYTICS_OVERRIDES } from "./openapi-overrides/analytics.js";
import { FILES_OVERRIDES } from "./openapi-overrides/files.js";
import { AUDIT_OVERRIDES } from "./openapi-overrides/audit.js";
import { DOMAINS_OVERRIDES } from "./openapi-overrides/domains.js";
import { LANGUAGE_OVERRIDES } from "./openapi-overrides/language.js";
import { AI_OVERRIDES } from "./openapi-overrides/ai.js";
import { EARNING_OVERRIDES } from "./openapi-overrides/earning.js";
import { MAIL_OVERRIDES } from "./openapi-overrides/mail.js";
import { BALANCE_OVERRIDES } from "./openapi-overrides/balance.js";
import { PLATFORM_OVERRIDES } from "./openapi-overrides/platform.js";
import { ACADEMIC_OVERRIDES } from "./openapi-overrides/academic.js";

/** Every override module, in merge order (test/audit surface). */
export const OVERRIDE_MODULES = Object.freeze([
  Object.freeze({ module: "identity", overrides: IDENTITY_OVERRIDES }),
  Object.freeze({ module: "tenant", overrides: TENANT_OVERRIDES }),
  Object.freeze({ module: "rbac", overrides: RBAC_OVERRIDES }),
  Object.freeze({ module: "wallet", overrides: WALLET_OVERRIDES }),
  Object.freeze({ module: "billing", overrides: BILLING_OVERRIDES }),
  Object.freeze({ module: "payments", overrides: PAYMENTS_OVERRIDES }),
  Object.freeze({ module: "institution", overrides: INSTITUTION_OVERRIDES }),
  Object.freeze({ module: "exams", overrides: EXAMS_OVERRIDES }),
  Object.freeze({ module: "fees", overrides: FEES_OVERRIDES }),
  Object.freeze({ module: "community", overrides: COMMUNITY_OVERRIDES }),
  Object.freeze({ module: "chat", overrides: CHAT_OVERRIDES }),
  Object.freeze({ module: "support", overrides: SUPPORT_OVERRIDES }),
  Object.freeze({ module: "notifications", overrides: NOTIFICATIONS_OVERRIDES }),
  Object.freeze({ module: "learning", overrides: LEARNING_OVERRIDES }),
  Object.freeze({ module: "courses", overrides: COURSES_OVERRIDES }),
  Object.freeze({ module: "books", overrides: BOOKS_OVERRIDES }),
  Object.freeze({ module: "shop", overrides: SHOP_OVERRIDES }),
  Object.freeze({ module: "freelance", overrides: FREELANCE_OVERRIDES }),
  Object.freeze({ module: "creator", overrides: CREATOR_OVERRIDES }),
  Object.freeze({ module: "portfolio", overrides: PORTFOLIO_OVERRIDES }),
  Object.freeze({ module: "jobs", overrides: JOBS_OVERRIDES }),
  Object.freeze({ module: "booking", overrides: BOOKING_OVERRIDES }),
  Object.freeze({ module: "site-builder", overrides: SITE_BUILDER_OVERRIDES }),
  Object.freeze({ module: "miniapps", overrides: MINIAPPS_OVERRIDES }),
  Object.freeze({ module: "developer", overrides: DEVELOPER_OVERRIDES }),
  Object.freeze({ module: "search", overrides: SEARCH_OVERRIDES }),
  Object.freeze({ module: "reputation", overrides: REPUTATION_OVERRIDES }),
  Object.freeze({ module: "sso", overrides: SSO_OVERRIDES }),
  Object.freeze({ module: "ads", overrides: ADS_OVERRIDES }),
  Object.freeze({ module: "automation", overrides: AUTOMATION_OVERRIDES }),
  Object.freeze({ module: "analytics", overrides: ANALYTICS_OVERRIDES }),
  Object.freeze({ module: "files", overrides: FILES_OVERRIDES }),
  Object.freeze({ module: "audit", overrides: AUDIT_OVERRIDES }),
  Object.freeze({ module: "domains", overrides: DOMAINS_OVERRIDES }),
  Object.freeze({ module: "language", overrides: LANGUAGE_OVERRIDES }),
  Object.freeze({ module: "ai", overrides: AI_OVERRIDES }),
  Object.freeze({ module: "earning", overrides: EARNING_OVERRIDES }),
  Object.freeze({ module: "notifications", overrides: MAIL_OVERRIDES }),
  Object.freeze({ module: "balance", overrides: BALANCE_OVERRIDES }),
  // Steps 141-165: platform/observability/backup operations; the
  // module label is the override file, routes carry their own tags.
  Object.freeze({ module: "platform", overrides: PLATFORM_OVERRIDES }),
  // Steps 211-215: academic class operations.
  Object.freeze({ module: "academic", overrides: ACADEMIC_OVERRIDES }),
]);

/**
 * Merge per-module override maps into one. A duplicate operation
 * key is a hard error naming both modules — spread-merging would
 * let the later module silently shadow the earlier schema.
 */
export function mergeOverrideModules(modules) {
  const merged = {};
  const owner = new Map();
  for (const { module: moduleName, overrides } of modules) {
    for (const [key, override] of Object.entries(overrides)) {
      if (owner.has(key)) {
        throw new Error(
          `duplicate OpenAPI override for "${key}" in modules ` +
          `"${owner.get(key)}" and "${moduleName}" (SPEC_DRIFT)`,
        );
      }
      owner.set(key, moduleName);
      merged[key] = override;
    }
  }
  return Object.freeze(merged);
}

export const CORE_SCHEMA_OVERRIDES = mergeOverrideModules(OVERRIDE_MODULES);

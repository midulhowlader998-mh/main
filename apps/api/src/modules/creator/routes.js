/**
 * HTTP route table for the creator module (Wave 12 Dev3).
 *
 * Actor identity comes only from the verified session
 * (ctx.accountId); body fields naming a user (ownerId, actorId,
 * followerId, isOps, isSystem, entitlementRef, membershipRef, paid,
 * …) are never read — handlers allowlist what they forward.
 * Physical fields and raw payout secrets are forwarded on purpose
 * so the service rejects them (DIGITAL_ONLY / RAW_SECRET_REJECTED)
 * instead of the route silently dropping them.
 *
 * Permissions: public creator/content reads use the service's own
 * public views (drafts hidden, paid/members bodies locked, payout
 * internals deleted). Owner/personal flows are "authenticated".
 * Ops powers are dotted platform gates, re-derived per request via
 * the injected can(accountId, code) (defaults to deny):
 *  - platform.content.moderate: suspend/reinstate, content review,
 *    takedown/appeal, publish-due sweep (platform_ops holds it);
 *  - platform.wallet.operate: payout eligibility (KYC), payout
 *    method verify/reject, payout approve/reject, stuck list;
 *  - platform.payment.operate: record earnings, release due
 *    earnings, payout processing/confirm-paid/fail;
 *  - platform.billing.refund: reverse an earning;
 *  - platform.audit.read: another creator's audit log.
 * Money gates are super-admin-only in today's catalog, so a tenant
 * owner or platform_ops moderator can never credit themselves,
 * verify their own payout method, or confirm their own payout —
 * and the service additionally refuses self-actions by the owner.
 *
 * Paid/members content unlocks only through the host-injected
 * entitlementFor(accountId, contentId) -> { entitlementRef } |
 * { membershipRef } | null on GET /contents/:id/access. A
 * client-supplied reference is never forwarded. NOT exposed:
 * kill-switch toggles, follower identities, other creators'
 * earnings/payouts.
 */
import { CreatorError } from "./errors.js";

const STATUS_BY_CODE = {
  VALIDATION: 400, DIGITAL_ONLY: 400, INVALID_CATEGORY: 400,
  INVALID_KIND: 400, MISLEADING_CLAIM: 400, RAW_SECRET_REJECTED: 400,
  REASON_REQUIRED: 400, UNKNOWN_FLAG: 400,
  ACTOR_REQUIRED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  HANDLE_TAKEN: 409, PROFILE_EXISTS: 409, CONFLICT: 409,
  INVALID_STATE: 409, EARNING_RESERVED: 409,
  AMOUNT_MISMATCH: 422, BELOW_MINIMUM: 422, INSUFFICIENT_AVAILABLE: 422,
  METHOD_NOT_VERIFIED: 422, PAYOUT_NOT_ELIGIBLE: 422,
  MODULE_DISABLED: 503,
};

const BN_BY_STATUS = {
  400: "তথ্য ঠিকভাবে দেওয়া হয়নি",
  401: "প্রথমে লগইন করতে হবে",
  403: "এই কাজের অনুমতি আপনার নেই",
  404: "খুঁজে পাওয়া যায়নি",
  409: "একই তথ্য আগেই আছে বা অবস্থা বদলে গেছে",
  422: "বর্তমান অবস্থায় এই কাজ করা যাবে না",
  503: "এই সেবা সাময়িকভাবে বন্ধ আছে",
};

export function creatorHttpError(err) {
  if (err instanceof CreatorError) {
    const status = STATUS_BY_CODE[err.code] ?? 400;
    const out = new Error(err.message);
    out.status = status;
    out.code = err.code;
    out.messageBn = BN_BY_STATUS[status] ?? BN_BY_STATUS[400];
    if (err.details !== undefined) out.details = err.details;
    return out;
  }
  return err;
}

const pick = (obj, keys) => {
  const out = {};
  for (const k of keys) if (obj && obj[k] !== undefined) out[k] = obj[k];
  return out;
};
const intOrUndefined = (v) => {
  if (v === undefined) return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : undefined;
};

// Forwarded so the service rejects them loudly (see header).
const PHYSICAL_FIELDS = [
  "shippingAddress", "deliveryAddress", "postalAddress", "address",
  "location", "onSite", "inPerson", "physicalDelivery", "shipping",
  "meetInPerson", "siteVisit", "travelRequired", "inventory",
  "stockCount", "deliveryMode",
];
const SECRET_FIELDS = [
  "accountNumber", "cardNumber", "iban", "routingNumber", "pin",
  "password", "otp", "secret", "privateKey",
];
const PROFILE_FIELDS = [
  "handle", "displayName", "bio", "categories", "languages",
  ...PHYSICAL_FIELDS,
];
const PROFILE_PATCH_FIELDS = [
  "displayName", "bio", "categories", "languages", "handle",
  ...PHYSICAL_FIELDS,
];
const TIER_FIELDS = [
  "name", "description", "interval", "benefits", "priceMinor",
  "currency", ...PHYSICAL_FIELDS,
];
const TIER_PATCH_FIELDS = ["name", "description", "priceMinor", "currency"];
const CONTENT_FIELDS = [
  "title", "summary", "bodyRef", "bodyText", "kind", "category",
  "languages", "tags", "access", "priceMinor", "currency", "tierId",
  "publishAt", ...PHYSICAL_FIELDS,
];
const CONTENT_PATCH_FIELDS = [
  "title", "summary", "bodyRef", "bodyText", "kind", "category",
  "languages", "tags", "access", "priceMinor", "currency", "tierId",
  "publishAt", ...PHYSICAL_FIELDS,
];

const MODERATE = "platform.content.moderate";
const WALLET_OPS = "platform.wallet.operate";
const PAYMENT_OPS = "platform.payment.operate";
const REFUND = "platform.billing.refund";
const AUDIT_READ = "platform.audit.read";

export function createCreatorRoutes(svc, { can = () => false, entitlementFor = null } = {}) {
  const wrap = (status, fn) => async (ctx) => {
    try {
      return { status, body: await fn(ctx) };
    } catch (err) {
      throw creatorHttpError(err);
    }
  };
  const actor = (ctx) => ctx.accountId;
  const ops = (ctx, code) => Boolean(ctx.accountId) && can(ctx.accountId, code) === true;
  // Payout-method responses never carry the destination token back to
  // the creator (the service list view already redacts it; create too).
  const methodView = (method, ctx) => {
    if (ops(ctx, WALLET_OPS)) return method;
    const { destinationRef, verificationRef, ...pub } = method;
    return pub;
  };

  return [
    // ---- public discovery (service public views) ----
    { method: "GET", path: "/api/v1/creator/creators", permission: "public",
      handler: wrap(200, (ctx) => svc.listCreators({
        category: ctx.query?.category ?? null,
        language: ctx.query?.language ?? null,
        query: ctx.query?.q ?? null,
        limit: intOrUndefined(ctx.query?.limit),
        offset: intOrUndefined(ctx.query?.offset),
      })) },
    { method: "GET", path: "/api/v1/creator/creators/:id", permission: "public",
      handler: wrap(200, (ctx) => svc.getProfile(ctx.params.id)) },
    { method: "GET", path: "/api/v1/creator/creators/:id/tiers", permission: "public",
      handler: wrap(200, (ctx) => ({ tiers: svc.listTiers(ctx.params.id) })) },
    { method: "GET", path: "/api/v1/creator/contents", permission: "public",
      handler: wrap(200, (ctx) => svc.listContents({
        profileId: ctx.query?.profileId ?? null,
        category: ctx.query?.category ?? null,
        kind: ctx.query?.kind ?? null,
        access: ctx.query?.access ?? null,
        language: ctx.query?.language ?? null,
        query: ctx.query?.q ?? null,
        limit: intOrUndefined(ctx.query?.limit),
        offset: intOrUndefined(ctx.query?.offset),
      })) },
    { method: "GET", path: "/api/v1/creator/contents/:id", permission: "public",
      handler: wrap(200, (ctx) => svc.getContent(ctx.params.id)) },
    { method: "GET", path: "/api/v1/creator/contents/:id/access", permission: "authenticated",
      handler: wrap(200, async (ctx) => {
        // Entitlement is host-verified state, never a client claim:
        // only the injected lookup may produce a reference.
        let entitlementRef = null;
        let membershipRef = null;
        if (typeof entitlementFor === "function") {
          const grant = await entitlementFor(actor(ctx), ctx.params.id);
          if (grant && typeof grant === "object") {
            if (typeof grant.entitlementRef === "string") entitlementRef = grant.entitlementRef;
            if (typeof grant.membershipRef === "string") membershipRef = grant.membershipRef;
          }
        }
        return svc.getContent(ctx.params.id, {
          viewerId: actor(ctx), isOps: ops(ctx, MODERATE),
          entitlementRef, membershipRef,
        });
      }) },

    // ---- profile (owner) ----
    { method: "POST", path: "/api/v1/creator/profiles", permission: "authenticated",
      handler: wrap(201, (ctx) => svc.createProfile({
        ...pick(ctx.body, PROFILE_FIELDS), ownerId: actor(ctx),
      })) },
    { method: "GET", path: "/api/v1/creator/profiles/:id", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.getProfile(ctx.params.id, {
        viewerId: actor(ctx), isOps: ops(ctx, MODERATE),
      })) },
    { method: "PATCH", path: "/api/v1/creator/profiles/:id", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.updateProfile({
        ...pick(ctx.body, PROFILE_PATCH_FIELDS),
        profileId: ctx.params.id, actorId: actor(ctx),
      })) },
    { method: "POST", path: "/api/v1/creator/profiles/:id/activate", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.activateProfile({
        profileId: ctx.params.id, actorId: actor(ctx),
      })) },
    { method: "POST", path: "/api/v1/creator/profiles/:id/close", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.closeProfile({
        profileId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx, MODERATE),
        ...pick(ctx.body, ["reason"]),
      })) },

    // ---- tiers + content (owner) ----
    { method: "POST", path: "/api/v1/creator/profiles/:id/tiers", permission: "authenticated",
      handler: wrap(201, (ctx) => svc.createTier({
        ...pick(ctx.body, TIER_FIELDS),
        profileId: ctx.params.id, actorId: actor(ctx),
      })) },
    { method: "GET", path: "/api/v1/creator/profiles/:id/tiers", permission: "authenticated",
      handler: wrap(200, (ctx) => ({
        tiers: svc.listTiers(ctx.params.id, {
          viewerId: actor(ctx), isOps: ops(ctx, MODERATE),
        }),
      })) },
    { method: "PATCH", path: "/api/v1/creator/tiers/:id", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.updateTier({
        ...pick(ctx.body, TIER_PATCH_FIELDS),
        tierId: ctx.params.id, actorId: actor(ctx),
      })) },
    { method: "POST", path: "/api/v1/creator/tiers/:id/activate", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.activateTier({ tierId: ctx.params.id, actorId: actor(ctx) })) },
    { method: "POST", path: "/api/v1/creator/tiers/:id/pause", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.pauseTier({ tierId: ctx.params.id, actorId: actor(ctx) })) },
    { method: "POST", path: "/api/v1/creator/tiers/:id/archive", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.archiveTier({ tierId: ctx.params.id, actorId: actor(ctx) })) },
    { method: "POST", path: "/api/v1/creator/profiles/:id/contents", permission: "authenticated",
      handler: wrap(201, (ctx) => svc.createContent({
        ...pick(ctx.body, CONTENT_FIELDS),
        profileId: ctx.params.id, actorId: actor(ctx),
      })) },
    { method: "GET", path: "/api/v1/creator/profiles/:id/my-contents", permission: "authenticated",
      handler: wrap(200, (ctx) => ({
        contents: svc.listMyContents({
          profileId: ctx.params.id, actorId: actor(ctx),
          status: ctx.query?.status ?? null,
        }),
      })) },
    { method: "PATCH", path: "/api/v1/creator/contents/:id", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.updateContent({
        ...pick(ctx.body, CONTENT_PATCH_FIELDS),
        contentId: ctx.params.id, actorId: actor(ctx),
      })) },
    { method: "POST", path: "/api/v1/creator/contents/:id/publish", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.publishContent({
        contentId: ctx.params.id, actorId: actor(ctx),
      })) },
    { method: "POST", path: "/api/v1/creator/contents/:id/withdraw-review",
      permission: "authenticated",
      handler: wrap(200, (ctx) => svc.withdrawFromReview({
        contentId: ctx.params.id, actorId: actor(ctx),
      })) },
    { method: "POST", path: "/api/v1/creator/contents/:id/unpublish", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.unpublishContent({
        contentId: ctx.params.id, actorId: actor(ctx),
      })) },
    { method: "POST", path: "/api/v1/creator/contents/:id/archive", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.archiveContent({
        contentId: ctx.params.id, actorId: actor(ctx),
      })) },
    { method: "POST", path: "/api/v1/creator/contents/:id/appeal", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.appealTakedown({
        contentId: ctx.params.id, actorId: actor(ctx), ...pick(ctx.body, ["note"]),
      })) },

    // ---- follows ----
    { method: "POST", path: "/api/v1/creator/profiles/:id/follow", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.follow({
        profileId: ctx.params.id, followerId: actor(ctx),
      })) },
    { method: "DELETE", path: "/api/v1/creator/profiles/:id/follow", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.unfollow({
        profileId: ctx.params.id, followerId: actor(ctx),
      })) },
    { method: "GET", path: "/api/v1/creator/profiles/:id/follow-status",
      permission: "authenticated",
      handler: wrap(200, (ctx) => ({
        profileId: ctx.params.id,
        following: svc.isFollowing({ profileId: ctx.params.id, followerId: actor(ctx) }),
        followerCount: svc.followerCount(ctx.params.id),
      })) },
    { method: "GET", path: "/api/v1/creator/my-following", permission: "authenticated",
      handler: wrap(200, (ctx) => ({
        creators: svc.listFollowing({ followerId: actor(ctx) }),
      })) },

    // ---- earnings / payout methods / payouts (owner reads + request) ----
    { method: "GET", path: "/api/v1/creator/profiles/:id/earnings", permission: "authenticated",
      handler: wrap(200, (ctx) => ({
        earnings: svc.listEarnings({
          profileId: ctx.params.id, actorId: actor(ctx),
          isOps: ops(ctx, PAYMENT_OPS), status: ctx.query?.status ?? null,
        }),
      })) },
    { method: "GET", path: "/api/v1/creator/profiles/:id/balance", permission: "authenticated",
      handler: wrap(200, (ctx) => {
        // balanceFor has no actor check in the service: gate here on
        // the privileged profile view (ownerId present only for
        // owner/ops) or a money-ops grant.
        const profile = svc.getProfile(ctx.params.id, {
          viewerId: actor(ctx), isOps: ops(ctx, PAYMENT_OPS),
        });
        if (profile.ownerId !== actor(ctx) && !ops(ctx, PAYMENT_OPS)) {
          const err = new CreatorError("FORBIDDEN", "balance is visible to the creator and ops only");
          err.status = 403;
          throw err;
        }
        return svc.balanceFor(ctx.params.id);
      }) },
    { method: "POST", path: "/api/v1/creator/profiles/:id/payout-methods",
      permission: "authenticated",
      handler: wrap(201, (ctx) => methodView(svc.addPayoutMethod({
        ...pick(ctx.body, ["kind", "destinationRef", "label", "last4", ...SECRET_FIELDS]),
        profileId: ctx.params.id, actorId: actor(ctx),
      }), ctx)) },
    { method: "GET", path: "/api/v1/creator/profiles/:id/payout-methods",
      permission: "authenticated",
      handler: wrap(200, (ctx) => ({
        methods: svc.listPayoutMethods({
          profileId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx, WALLET_OPS),
        }),
      })) },
    { method: "POST", path: "/api/v1/creator/payout-methods/:id/disable",
      permission: "authenticated",
      handler: wrap(200, (ctx) => methodView(svc.disablePayoutMethod({
        methodId: ctx.params.id, actorId: actor(ctx),
      }), ctx)) },
    { method: "POST", path: "/api/v1/creator/profiles/:id/payouts", permission: "authenticated",
      handler: wrap(201, (ctx) => svc.requestPayout({
        ...pick(ctx.body, ["methodId", "amountMinor", "currency", ...SECRET_FIELDS]),
        profileId: ctx.params.id,
        actorId: actor(ctx),
        idempotencyKey: typeof ctx.body?.idempotencyKey === "string"
          ? ctx.body.idempotencyKey
          : ctx.headers?.["idempotency-key"],
      })) },
    { method: "GET", path: "/api/v1/creator/profiles/:id/payouts", permission: "authenticated",
      handler: wrap(200, (ctx) => ({
        payouts: svc.listPayouts({
          profileId: ctx.params.id, actorId: actor(ctx),
          isOps: ops(ctx, WALLET_OPS), status: ctx.query?.status ?? null,
        }),
      })) },
    { method: "GET", path: "/api/v1/creator/payouts/:id", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.getPayout({
        payoutId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx, WALLET_OPS),
      })) },
    { method: "POST", path: "/api/v1/creator/payouts/:id/cancel", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.cancelPayout({
        payoutId: ctx.params.id, actorId: actor(ctx),
      })) },
    { method: "GET", path: "/api/v1/creator/profiles/:id/summary", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.summaryForCreator({
        profileId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx, PAYMENT_OPS),
      })) },
    { method: "GET", path: "/api/v1/creator/profiles/:id/audit", permission: "authenticated",
      handler: wrap(200, (ctx) => svc.listAudit({
        actorId: actor(ctx), isOps: ops(ctx, AUDIT_READ),
        profileId: ctx.params.id,
        limit: intOrUndefined(ctx.query?.limit),
        offset: intOrUndefined(ctx.query?.offset),
      })) },

    // ---- ops: moderation ----
    { method: "POST", path: "/api/v1/creator/profiles/:id/suspend", permission: MODERATE,
      handler: wrap(200, (ctx) => svc.suspendProfile({
        profileId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx, MODERATE),
        ...pick(ctx.body, ["reason"]),
      })) },
    { method: "POST", path: "/api/v1/creator/profiles/:id/reinstate", permission: MODERATE,
      handler: wrap(200, (ctx) => svc.reinstateProfile({
        profileId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx, MODERATE),
      })) },
    { method: "POST", path: "/api/v1/creator/contents/:id/review", permission: MODERATE,
      handler: wrap(200, (ctx) => svc.reviewContent({
        contentId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx, MODERATE),
        ...pick(ctx.body, ["decision", "reason"]),
      })) },
    { method: "POST", path: "/api/v1/creator/contents/:id/takedown", permission: MODERATE,
      handler: wrap(200, (ctx) => svc.takedownContent({
        contentId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx, MODERATE),
        ...pick(ctx.body, ["reason"]),
      })) },
    { method: "POST", path: "/api/v1/creator/contents/:id/resolve-appeal", permission: MODERATE,
      handler: wrap(200, (ctx) => svc.resolveTakedownAppeal({
        contentId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx, MODERATE),
        ...pick(ctx.body, ["decision"]),
      })) },
    { method: "POST", path: "/api/v1/creator/admin/publish-due", permission: MODERATE,
      handler: wrap(200, (ctx) => svc.publishDueContents({
        actorId: actor(ctx), isOps: ops(ctx, MODERATE),
      })) },

    // ---- ops: payout eligibility / methods / payout decisions ----
    { method: "POST", path: "/api/v1/creator/profiles/:id/payout-eligibility",
      permission: WALLET_OPS,
      handler: wrap(200, (ctx) => svc.setPayoutEligibility({
        profileId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx, WALLET_OPS),
        ...pick(ctx.body, ["status", "verificationRef", "reason"]),
      })) },
    { method: "POST", path: "/api/v1/creator/payout-methods/:id/verify", permission: WALLET_OPS,
      handler: wrap(200, (ctx) => svc.verifyPayoutMethod({
        methodId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx, WALLET_OPS),
        ...pick(ctx.body, ["verificationRef"]),
      })) },
    { method: "POST", path: "/api/v1/creator/payout-methods/:id/reject", permission: WALLET_OPS,
      handler: wrap(200, (ctx) => svc.rejectPayoutMethod({
        methodId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx, WALLET_OPS),
        ...pick(ctx.body, ["reason"]),
      })) },
    { method: "POST", path: "/api/v1/creator/payouts/:id/approve", permission: WALLET_OPS,
      handler: wrap(200, (ctx) => svc.approvePayout({
        payoutId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx, WALLET_OPS),
      })) },
    { method: "POST", path: "/api/v1/creator/payouts/:id/reject", permission: WALLET_OPS,
      handler: wrap(200, (ctx) => svc.rejectPayout({
        payoutId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx, WALLET_OPS),
        ...pick(ctx.body, ["reason"]),
      })) },
    { method: "GET", path: "/api/v1/creator/admin/payouts/stuck", permission: WALLET_OPS,
      handler: wrap(200, (ctx) => ({
        payouts: svc.listStuckPayouts({ actorId: actor(ctx), isOps: ops(ctx, WALLET_OPS) }),
      })) },

    // ---- ops: earnings + payout execution (parent-verified money) ----
    { method: "POST", path: "/api/v1/creator/admin/earnings", permission: PAYMENT_OPS,
      handler: wrap(201, (ctx) => svc.recordEarning({
        ...pick(ctx.body, ["profileId", "sourceKind", "sourceRef", "grossMinor",
          "currency", "contentId", "tierId", "occurredAt"]),
        actorId: actor(ctx), isOps: ops(ctx, PAYMENT_OPS),
      })) },
    { method: "POST", path: "/api/v1/creator/admin/earnings/release-due",
      permission: PAYMENT_OPS,
      handler: wrap(200, (ctx) => svc.releaseDueEarnings({
        actorId: actor(ctx), isOps: ops(ctx, PAYMENT_OPS),
      })) },
    { method: "POST", path: "/api/v1/creator/admin/earnings/:id/reverse", permission: REFUND,
      handler: wrap(200, (ctx) => svc.reverseEarning({
        earningId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx, REFUND),
        ...pick(ctx.body, ["amountMinor", "reason", "reversalRef"]),
      })) },
    { method: "POST", path: "/api/v1/creator/payouts/:id/start-processing",
      permission: PAYMENT_OPS,
      handler: wrap(200, (ctx) => svc.startPayoutProcessing({
        payoutId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx, PAYMENT_OPS),
        ...pick(ctx.body, ["providerRef"]),
      })) },
    { method: "POST", path: "/api/v1/creator/payouts/:id/confirm-paid", permission: PAYMENT_OPS,
      handler: wrap(200, (ctx) => svc.confirmPayoutPaid({
        payoutId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx, PAYMENT_OPS),
        ...pick(ctx.body, ["confirmationRef", "amountMinor", "currency"]),
      })) },
    { method: "POST", path: "/api/v1/creator/payouts/:id/fail", permission: PAYMENT_OPS,
      handler: wrap(200, (ctx) => svc.failPayout({
        payoutId: ctx.params.id, actorId: actor(ctx), isOps: ops(ctx, PAYMENT_OPS),
        ...pick(ctx.body, ["reason", "providerFailureRef"]),
      })) },
    { method: "GET", path: "/api/v1/creator/admin/audit", permission: AUDIT_READ,
      handler: wrap(200, (ctx) => svc.listAudit({
        actorId: actor(ctx), isOps: ops(ctx, AUDIT_READ),
        profileId: ctx.query?.profileId ?? null,
        limit: intOrUndefined(ctx.query?.limit),
        offset: intOrUndefined(ctx.query?.offset),
      })) },
  ];
}

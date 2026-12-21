/**
 * Wave 18 Dev3 — write-through configs for the money/content batch
 * of snapshot-hydrated modules: payments, fees, shop, freelance,
 * earning (money) and books, courses, creator (content).
 *
 * Each `attach<Module>WriteThrough(service, pgStore)` returns the
 * service wrapped by snapshot-write-through.js: mutating methods
 * are async and resolve only after the diff is persisted through
 * the module's existing postgres-store write methods; a persistence
 * failure rolls memory back and throws PersistenceWriteError.
 * Reads stay synchronous.
 *
 * Derived indexes (slug/checkout/payment-ref/idempotency maps that
 * hydrate rebuilds from entity rows) are captured for rollback but
 * never written directly. Audit/ledger arrays are append-only.
 * Lazy time-derived transitions on reads (shop order expiry,
 * courses enrolment expiry) are not persisted by the read itself;
 * they re-derive from stored timestamps after a restart and are
 * flushed by the next mutation's diff.
 */
import {
  attachWriteThrough, killSwitchCollection, mustUpdate,
} from "./snapshot-write-through.js";

const derivedMap = (name, extra = {}) => ({ name, kind: "map", derived: true, ...extra });
const auditArray = (name, append) => ({
  name, kind: "array", added: (record) => append(record),
});

/** Parse a SEC-17 scope-JSON idempotency key. */
function scopeParts(scopeKey) {
  const [tenantId, principal, operation, key] = JSON.parse(scopeKey);
  return { tenantId, principal, operation, key };
}
function idemClaimFor(map, field, id) {
  for (const [scope, claim] of map) {
    if (claim[field] === id) return { ...scopeParts(scope), fingerprint: claim.fingerprint };
  }
  throw new Error(`no idempotency claim found for ${field}=${id}; refusing to invent one`);
}

// ---------------------------------------------------------------- payments
export function attachPaymentsWriteThrough(service, pg) {
  return attachWriteThrough(service, {
    module: "payments",
    mutating: [
      "registerProvider", "setProviderEnabled", "createPayment",
      "reconcilePayment", "requestRefund", "handleWebhook",
    ],
    collections: [
      {
        // Adapters/secrets are never cloned or persisted: capture
        // only the public view; rollback removes a just-registered
        // provider or restores its enabled flag.
        name: "providers", kind: "map",
        clone: (record, id, svc) => svc.getProvider(id),
        restore: (svc, before) => {
          for (const id of [...svc.providers.keys()]) {
            if (!before.has(id)) svc.providers.delete(id);
          }
          for (const [id, view] of before) {
            const p = svc.providers.get(id);
            if (p) p.enabled = view.enabled;
          }
        },
        added: (view) => pg.upsertProvider(view),
        changed: (view) => pg.upsertProvider(view),
      },
      {
        name: "payments", kind: "map",
        added: (payment, ctx) => {
          const claim = idemClaimFor(ctx.service.paymentIdem, "paymentId", payment.id);
          return pg.insertPayment(payment, {
            idempotencyKey: claim.key, fingerprint: claim.fingerprint,
          });
        },
        changed: (payment) => mustUpdate(pg.updatePayment(payment), `payments ${payment.id}`),
      },
      {
        name: "settlements", kind: "map",
        // Wave 29: the settlement record carries no tenant; derive
        // it from its payment (never invent one) so the store can
        // run a tenant settlement through withTenant and a
        // platform settlement on the plain connection.
        added: (settlement, ctx) => {
          const payment = ctx.service.payments.get(settlement.paymentId);
          if (!payment) {
            throw new Error(
              `settlement ${settlement.id}: payment ` +
              `${settlement.paymentId} not in service state; ` +
              "refusing to invent its tenant");
          }
          return pg.insertSettlement(settlement,
            { tenantId: payment.tenantId ?? null });
        },
        // changed/deleted: settlements are immutable; engine errors.
      },
      {
        name: "refunds", kind: "map",
        added: (refund, ctx) => {
          const claim = idemClaimFor(ctx.service.refundIdem, "refundId", refund.id);
          return pg.insertRefund(refund, {
            idempotencyKey: claim.key, fingerprint: claim.fingerprint,
          });
        },
        changed: (refund) => mustUpdate(pg.updateRefund(refund), `payments refund ${refund.id}`),
      },
      {
        name: "webhookEvents", kind: "map",
        added: (event) => pg.insertWebhookEvent(event),
      },
      derivedMap("paymentIdem"),
      derivedMap("refundIdem"),
      auditArray("audit", (e) => pg.appendAudit(e)),
      killSwitchCollection((record) => pg.setKillSwitchFlag(record)),
    ],
  });
}

// ---------------------------------------------------------------- fees
export function attachFeesWriteThrough(service, pg) {
  return attachWriteThrough(service, {
    module: "fees",
    mutating: [
      "createFeePlan", "deactivateFeePlan", "createInvoice",
      "issueInvoice", "generateInvoices", "voidInvoice", "applyWaiver",
      "assessLateFee", "recordCollection", "verifyGatewayCollection",
      "verifyCollection", "rejectCollection", "reverseCollection",
      // Steps 251-255 discounts: routed only with this list +
      // the discounts collection below (restart cannot lose one).
      "requestDiscount", "approveDiscount", "rejectDiscount",
      "cancelDiscount", "reverseDiscount",
      "setKillSwitch",
    ],
    collections: [
      { name: "plans", kind: "map",
        added: (r) => pg.upsertPlan(r), changed: (r) => pg.upsertPlan(r) },
      { name: "invoices", kind: "map",
        added: (r) => pg.upsertInvoice(r), changed: (r) => pg.upsertInvoice(r) },
      { name: "collections", kind: "map",
        added: (r) => pg.upsertCollection(r), changed: (r) => pg.upsertCollection(r) },
      { name: "discounts", kind: "map",
        added: (r) => pg.upsertDiscount(r), changed: (r) => pg.upsertDiscount(r) },
      {
        // Idempotency claims persist after the entity rows, so a
        // crash never leaves a claim pointing at a missing entity.
        name: "idempotency", kind: "map",
        persistDiff: async (diff) => {
          for (const { key, record } of diff.added) {
            await pg.claimIdempotency({
              ...scopeParts(key), fingerprint: record.fingerprint,
              kind: record.kind, id: record.id,
            });
          }
          if (diff.changed.length || diff.deleted.length) {
            throw new Error("fees idempotency claims are immutable");
          }
        },
      },
      derivedMap("invoiceSeq"),
      derivedMap("receiptSeq"),
      auditArray("audit", (e) => pg.insertAudit(e)),
      killSwitchCollection((record) => pg.setKillSwitchFlag(record)),
    ],
  });
}

// ---------------------------------------------------------------- shop
export function attachShopWriteThrough(service, pg) {
  const insertUpdate = (insert, update, what) => ({
    added: (r) => insert(r),
    changed: (r) => mustUpdate(update(r), `${what} ${r.id}`),
  });
  return attachWriteThrough(service, {
    module: "shop",
    mutating: [
      "createShop", "suspendShop", "reinstateShop", "closeShop",
      "createProduct", "updateProduct", "publishProduct", "pauseProduct",
      "archiveProduct", "suspendProduct", "reinstateProduct",
      "createCheckout", "expireCheckouts", "cancelCheckout",
      "confirmPayment", "buyerConfirmDelivery", "releaseEscrow",
      "openDispute", "resolveDispute", "requestRefund", "decideRefund",
      "processRefund", "failRefund",
    ],
    collections: [
      { name: "shops", kind: "map",
        ...insertUpdate((r) => pg.insertShop(r), (r) => pg.updateShop(r), "shop") },
      { name: "products", kind: "map",
        ...insertUpdate((r) => pg.insertProduct(r), (r) => pg.updateProduct(r), "shop product") },
      {
        name: "orders", kind: "map",
        added: (order, ctx) => {
          // checkoutKeys key is `${buyerId}:${idempotencyKey}`.
          for (const [key, claim] of ctx.service.checkoutKeys) {
            if (claim.orderId === order.id) {
              return pg.insertOrder(order, {
                idempotencyKey: key.slice(order.buyerId.length + 1),
              });
            }
          }
          throw new Error(`no checkout idempotency key for order ${order.id}`);
        },
        changed: (order) => mustUpdate(pg.updateOrder(order), `shop order ${order.id}`),
      },
      { name: "entitlements", kind: "map",
        ...insertUpdate((r) => pg.insertEntitlement(r), (r) => pg.updateEntitlement(r), "shop entitlement") },
      { name: "refunds", kind: "map",
        ...insertUpdate((r) => pg.insertRefund(r), (r) => pg.updateRefund(r), "shop refund") },
      auditArray("ledger", (e) => pg.appendLedger(e)),
      auditArray("audit", (e) => pg.appendAudit(e)),
      derivedMap("checkoutKeys"),
      derivedMap("paymentRefs"),
      derivedMap("refundRefs"),
      killSwitchCollection((record) => pg.setKillSwitchFlag(record)),
    ],
  });
}

// ---------------------------------------------------------------- freelance
export function attachFreelanceWriteThrough(service, pg) {
  const insertUpdate = (insert, update, what) => ({
    added: (r) => insert(r),
    changed: (r) => mustUpdate(update(r), `${what} ${r.id}`),
  });
  return attachWriteThrough(service, {
    module: "freelance",
    mutating: [
      "createGig", "updateGig", "publishGig", "pauseGig", "closeGig",
      "archiveGig", "submitProposal", "updateProposal", "withdrawProposal",
      "rejectProposal", "acceptProposal", "requestCancelContract",
      "declineCancelContract", "acceptCancelContract", "fundMilestone",
      "startMilestone", "submitMilestone", "requestRevision",
      "approveMilestone", "claimAutoApproval", "openDispute",
      "addDisputeEvidence", "startDisputeReview", "withdrawDispute",
      "resolveDispute", "expireDue",
    ],
    collections: [
      { name: "gigs", kind: "map",
        ...insertUpdate((r) => pg.insertGig(r), (r) => pg.updateGig(r), "gig") },
      { name: "proposals", kind: "map",
        ...insertUpdate((r) => pg.insertProposal(r), (r) => pg.updateProposal(r), "proposal") },
      { name: "contracts", kind: "map",
        ...insertUpdate((r) => pg.insertContract(r), (r) => pg.updateContract(r), "contract") },
      { name: "milestones", kind: "map",
        ...insertUpdate((r) => pg.insertMilestone(r), (r) => pg.updateMilestone(r), "milestone") },
      {
        name: "disputes", kind: "map",
        added: (r) => pg.insertDispute(r), // embeds evidence atomically
        changed: async (dispute, before) => {
          await mustUpdate(pg.updateDispute(dispute), `dispute ${dispute.id}`);
          const known = new Set((before.evidence ?? []).map((e) => e.id));
          for (const item of dispute.evidence ?? []) {
            if (!known.has(item.id)) await pg.insertEvidence(dispute.id, item);
          }
        },
      },
      auditArray("ledger", (e) => pg.appendLedger(e)),
      auditArray("audit", (e) => pg.appendAudit(e)),
      killSwitchCollection((record) => pg.setKillSwitchFlag(record)),
    ],
  });
}

// ---------------------------------------------------------------- earning
export function attachEarningWriteThrough(service, pg) {
  const store = (name) => ({
    get: (s) => s.deps.store[name],
    set: (s, v) => { s.deps.store[name] = v; },
  });
  const upsert = (name, fn) => ({
    name, kind: "map", ...store(name),
    added: (r) => fn(r), changed: (r) => fn(r),
  });
  return attachWriteThrough(service, {
    module: "earning",
    mutating: [
      "createListing", "updateListing", "submitForReview", "reviewListing",
      "suspendListing", "reinstateListing", "archiveListing",
      "createCoupon", "setCouponActive", "createOrder", "confirmPayment",
      "cancelOrder", "confirmReceipt", "refundOrder", "expireStaleOrders",
      "requestPayout", "approvePayout", "rejectPayout", "markPayoutPaid",
      "registerAffiliate", "createReview", "updateReview", "replyToReview",
      "setReviewVisibility",
    ],
    collections: [
      upsert("listings", (r) => pg.upsertListing(r)),
      upsert("coupons", (r) => pg.upsertCoupon(r)),
      {
        name: "orders", kind: "map", ...store("orders"),
        added: (r) => pg.insertOrder(r), // exactly-once on (buyer, key)
        changed: (r) => pg.upsertOrder(r),
      },
      upsert("entitlements", (r) => pg.upsertEntitlement(r)),
      {
        name: "ledger", kind: "array", ...store("ledger"),
        added: (r) => pg.insertLedgerEntry(r),
        changed: async (entry, before) => {
          // The ledger's only permitted mutation is shortening the
          // hold on receipt confirmation.
          const { availableAt, ...rest } = entry;
          const { availableAt: beforeAt, ...beforeRest } = before;
          if (JSON.stringify(rest) !== JSON.stringify(beforeRest) ||
              !(availableAt < beforeAt)) {
            throw new Error(`earning ledger entry ${entry.id} mutated beyond hold-shortening`);
          }
          await pg.shortenLedgerHold(entry.id, availableAt);
        },
      },
      upsert("payouts", (r) => pg.upsertPayout(r)),
      upsert("affiliatesByUser", (r) => pg.upsertAffiliate(r)),
      derivedMap("affiliatesByCode", store("affiliatesByCode")),
      upsert("reviews", (r) => pg.upsertReview(r)),
      {
        name: "refunds", kind: "map", ...store("refunds"),
        added: (r) => pg.insertRefund(r),
        // changed: refunds are immutable once recorded.
      },
      derivedMap("orderIdempotency", store("orderIdempotency")),
      derivedMap("refundIdempotency", store("refundIdempotency")),
      killSwitchCollection((record) => pg.setKillSwitchFlag(record)),
    ],
  });
}

// ---------------------------------------------------------------- creator
export function attachCreatorWriteThrough(service, pg) {
  const upsert = (name, fn) => ({
    name, kind: "map", added: (r) => fn(r), changed: (r) => fn(r),
  });
  return attachWriteThrough(service, {
    module: "creator",
    mutating: [
      "setKillSwitch", "createProfile", "updateProfile", "activateProfile",
      "suspendProfile", "reinstateProfile", "closeProfile",
      "setPayoutEligibility", "createTier", "activateTier", "pauseTier",
      "archiveTier", "updateTier", "createContent", "updateContent",
      "publishContent", "reviewContent", "withdrawFromReview",
      "unpublishContent", "archiveContent", "takedownContent",
      "appealTakedown", "resolveTakedownAppeal", "publishDueContents",
      "follow", "unfollow", "recordEarning", "releaseDueEarnings",
      "reverseEarning", "addPayoutMethod", "verifyPayoutMethod",
      "rejectPayoutMethod", "disablePayoutMethod", "requestPayout",
      "approvePayout", "rejectPayout", "cancelPayout",
      "startPayoutProcessing", "confirmPayoutPaid", "failPayout",
    ],
    collections: [
      upsert("profiles", (r) => pg.upsertProfile(r)),
      upsert("tiers", (r) => pg.upsertTier(r)),
      upsert("contents", (r) => pg.upsertContent(r)),
      {
        name: "follows", kind: "map",
        added: (r) => pg.insertFollow(r),
        deleted: (r) => pg.deleteFollow(r.followerId, r.profileId),
      },
      {
        name: "earnings", kind: "map",
        added: (r) => pg.insertEarning(r), // exactly-once on sourceRef
        changed: (r) => pg.upsertEarning(r),
      },
      upsert("methods", (r) => pg.upsertMethod(r)),
      upsert("payouts", (r) => pg.upsertPayout(r)), // allocations atomic
      {
        // Debits shrink/disappear when a payout settles: sync each
        // affected (profile, currency) set wholesale.
        name: "debits", kind: "array",
        persistDiff: async (diff, ctx) => {
          const affected = new Map();
          for (const { record } of [...diff.added, ...diff.changed, ...diff.deleted]) {
            affected.set(`${record.profileId}\0${record.currency}`,
              [record.profileId, record.currency]);
          }
          for (const [profileId, currency] of affected.values()) {
            await pg.syncDebits(profileId, currency,
              ctx.service.debits.filter(
                (d) => d.profileId === profileId && d.currency === currency));
          }
        },
      },
      auditArray("audit", (e) => pg.insertAudit(e)),
      killSwitchCollection((record) =>
        pg.setKillSwitchFlag(record.flag, record.value, {
          by: record.by, reason: record.reason, at: record.at,
        })),
    ],
  });
}

// ---------------------------------------------------------------- books
export function attachBooksWriteThrough(service, pg) {
  // BooksService keeps private Maps behind snapshot()/restoreSnapshot();
  // collections read from the snapshot and rollback restores it whole.
  const snap = (field, key) => ({
    get: (s) => s.snapshot()[field],
    ...(key ? { key } : {}),
  });
  const collections = [
    {
      name: "books", kind: "array", ...snap("books"),
      added: (r) => pg.upsertBook(r), changed: (r) => pg.upsertBook(r),
    },
    {
      name: "entitlements", kind: "array", ...snap("entitlements"),
      added: (r) => pg.grantEntitlement(r),
      changed: (r, before) => {
        if (before.revokedAt || !r.revokedAt) {
          throw new Error(`book entitlement ${r.id} changed beyond revocation`);
        }
        return pg.revokeEntitlement(r.id,
          { reason: r.revokeReason ?? null, at: r.revokedAt });
      },
    },
    {
      name: "progress", kind: "array",
      ...snap("progress", (r) => `${r.userId}\0${r.bookId}`),
      added: (r) => pg.upsertProgress(r), changed: (r) => pg.upsertProgress(r),
      deleted: (r) => pg.deleteUserData(r.userId),
    },
    {
      name: "bookmarks", kind: "array", ...snap("bookmarks"),
      added: (r) => pg.insertBookmark(r),
      deleted: (r) => pg.deleteBookmark(r.userId, r.id),
    },
    {
      name: "saves", kind: "array",
      ...snap("saves", (r) => `${r.userId}\0${r.bookId}`),
      added: (r) => pg.saveToLibrary(r.userId, r.bookId, r.savedAt),
      deleted: (r) => pg.removeFromLibrary(r.userId, r.bookId),
    },
    {
      name: "killSwitchState", kind: "value",
      get: (s) => {
        const { killed, killedTenants } = s.snapshot();
        return { killed, killedTenants };
      },
      changed: async (after, before) => {
        if (after.killed !== before.killed) {
          await pg.setKillSwitch(after.killed, { tenantId: null });
        }
        const beforeSet = new Set(before.killedTenants);
        const afterSet = new Set(after.killedTenants);
        for (const t of afterSet) {
          if (!beforeSet.has(t)) await pg.setKillSwitch(true, { tenantId: t });
        }
        for (const t of beforeSet) {
          if (!afterSet.has(t)) await pg.setKillSwitch(false, { tenantId: t });
        }
      },
    },
  ];
  return attachWriteThrough(service, {
    module: "books",
    mutating: [
      "setKillSwitch", "createBook", "addChapter", "updateChapter",
      "removeChapter", "updateBook", "archiveBook", "grantEntitlement",
      "revokeEntitlement", "updateProgress", "addBookmark",
      "removeBookmark", "saveToLibrary", "removeFromLibrary",
      "deleteUserData",
    ],
    collections,
    captureState: (svc) => svc.snapshot(),
    restoreState: (svc, snapshot) => svc.restoreSnapshot(snapshot),
  });
}


// ---------------------------------------------------------------- courses
export function attachCoursesWriteThrough(service, pg) {
  const upsert = (name, fn) => ({
    name, kind: "map", added: (r) => fn(r), changed: (r) => fn(r),
  });
  return attachWriteThrough(service, {
    module: "courses",
    mutating: [
      "createCourse", "updateCourse", "publishCourse", "archiveCourse",
      "addLesson", "publishLesson", "unpublishLesson", "enrol",
      "confirmPayment", "handlePaymentRefunded", "suspendEnrolment",
      "reinstateEnrolment", "cancelEnrolment", "completeLesson",
      "issueCertificate", "revokeCertificate",
    ],
    collections: [
      upsert("courses", (r) => pg.upsertCourse(r)),
      derivedMap("slugIndex"),
      upsert("lessons", (r) => pg.upsertLesson(r)),
      upsert("enrolments", (r) => pg.upsertEnrolment(r)),
      {
        name: "progress", kind: "map",
        added: (r) => pg.insertProgress(r),
        // changed: progress rows are insert-once in the adapter.
      },
      upsert("certificates", (r) => pg.upsertCertificate(r)),
      derivedMap("certByEnrolment"),
      derivedMap("paymentUse"),
      auditArray("audit", (e) => pg.appendAudit(e)),
      killSwitchCollection((record) => pg.setKillSwitchFlag(record)),
    ],
  });
}

export const MONEY_CONTENT_WRITE_THROUGH_MODULES = Object.freeze([
  "books", "courses", "creator", "earning", "fees", "freelance",
  "payments", "shop",
]);

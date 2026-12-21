import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { fail } from "./errors.js";

/**
 * Steps 466-470 affiliate. Commission exists only from a host-verified
 * sale event: amount, rate and policy version come from that event,
 * never from the client. Clicks never earn and store no personal data
 * (only an opaque visitor key, hashed). Self-referral and
 * seller-referral never pay; a same-cluster risk signal holds the
 * conversion for review instead of finalizing it. Ledger lines keep
 * pending, finalized and reversed amounts separate, with the seller /
 * platform funding split on every line. In-memory reference store;
 * the migration is the durable model, not applied to a live database.
 */
export const CONVERSION_STATES = Object.freeze(
  ["pending", "held_review", "finalized", "partially_reversed", "reversed", "rejected"]);
const FORBIDDEN = ["promoterId", "sellerId", "buyerId", "commissionMinor", "commission", "earnings",
  "paidMinor", "amountMinor", "amount", "commissionBps", "bps", "rate", "status", "verified",
  "clicks", "conversions", "policyVersion", "payoutMinor", "payout", "balance", "reversedMinor",
  "finalized", "held", "flagged", "orderId", "currency", "couponApplied", "sellerShareMinor",
  "platformShareMinor", "refundedMinor", "holdUntil", "paidAt"];
const AUDIT_TEXT = {
  link_created: ["সুপারিশ-লিংক তৈরি হয়েছে।", "Referral link created."],
  link_disabled: ["সুপারিশ-লিংক বন্ধ করা হয়েছে।", "Referral link disabled."],
  link_flagged: ["অস্বাভাবিক ক্লিকের জন্য লিংক চিহ্নিত হয়েছে।", "Link flagged for unusual click activity."],
  conversion_recorded: ["যাচাইকৃত বিক্রি থেকে অপেক্ষমাণ কমিশন লেখা হয়েছে।", "Pending commission recorded from a verified sale."],
  conversion_held: ["পর্যালোচনার জন্য রূপান্তর আটকে রাখা হয়েছে।", "Conversion held for review."],
  conversion_released: ["পর্যালোচনার পর রূপান্তর ছাড়া হয়েছে।", "Conversion released after review."],
  conversion_rejected: ["পর্যালোচনায় রূপান্তর বাতিল হয়েছে।", "Conversion rejected in review."],
  commission_finalized: ["কমিশন চূড়ান্ত হয়েছে।", "Commission finalized."],
  commission_reversed: ["ফেরতের কারণে কমিশন ফিরিয়ে নেওয়া হয়েছে।", "Commission reversed because of a refund."],
  earnings_exported: ["প্রচারক নিজের আয়ের হিসাব রপ্তানি করেছেন।", "Promoter exported their earnings record."],
};
const isStr = (v, max) => typeof v === "string" && v.trim().length > 0 && v.length <= max;
const clean = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);
const hash = (s) => createHash("sha256").update(s).digest("hex");
const isInt = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;

export function createAffiliateService(options = {}) {
  const links = new Map(); const clicks = []; const conversions = new Map();
  const ledger = []; const audit = []; const idem = new Map(); const counters = new Map();
  let seq = 0; let enabled = options.enabled !== false;
  const limits = { linksPerPromoter: 200, clicksPerLink: 5000, clicksPerVisitor: 50,
    createsPerActor: 300, ...(options.limits ?? {}) };
  const attributionWindowMs = options.attributionWindowMs ?? 30 * 24 * 60 * 60 * 1000;
  const defaultHoldMs = options.holdMs ?? 14 * 24 * 60 * 60 * 1000;
  const now = options.now ?? (() => Date.now());
  const idFactory = options.idFactory ?? (() => randomUUID());
  const codeFactory = options.codeFactory ?? (() => randomUUID().replaceAll("-", "").slice(0, 20));
  const tokenFactory = options.tokenFactory ?? (() => `${randomUUID()}.${randomUUID()}`);
  const key = (t, id) => `${t}\0${id}`;

  function auth(input) {
    if (!isStr(input?.tenantId, 128) || !isStr(input?.actorId, 128)) fail("VALIDATION", "tenant/actor required");
    return { tenantId: input.tenantId, actorId: input.actorId, role: input.role ?? "promoter" };
  }
  function rejectForbidden(input) {
    for (const f of FORBIDDEN) if (f in (input ?? {})) fail("FORBIDDEN_FIELD", f);
  }
  function requireEnabled() { if (!enabled) fail("MODULE_DISABLED", "disabled", 503); }
  function bump(kind, tenantId, actorId, cap) {
    const k = `${kind}\0${tenantId}\0${actorId}`; const n = (counters.get(k) ?? 0) + 1;
    if (n > cap) fail("RATE_LIMITED", kind, 429); counters.set(k, n);
  }
  function log(tenantId, refId, action, actorId) {
    const [bn, en] = AUDIT_TEXT[action];
    audit.push({ seq: ++seq, tenantId, refId, action, actorId, messageBn: bn, messageEn: en });
  }
  function findLinkByCode(tenantId, code) {
    if (!isStr(code, 64)) fail("NOT_FOUND", "link", 404);
    const link = [...links.values()].find((l) => l.tenantId === tenantId && l.code === code);
    if (!link) fail("NOT_FOUND", "link", 404);
    return link;
  }
  function ownLink(input) {
    const { tenantId, actorId } = auth(input);
    const link = links.get(key(tenantId, input.linkId));
    // Other promoter / other tenant: existence is not revealed.
    if (!link || link.promoterId !== actorId) fail("NOT_FOUND", "link", 404);
    return { link, tenantId, actorId };
  }
  function linkView(link) {
    const mine = clicks.filter((c) => c.tenantId === link.tenantId && c.linkId === link.id && c.counted);
    const convs = [...conversions.values()].filter((c) => c.tenantId === link.tenantId && c.linkId === link.id);
    return { id: link.id, code: link.code, productId: link.productId, active: link.active,
      disclosureBn: link.disclosureBn, disclosureEn: link.disclosureEn,
      clicks: mine.length, conversions: convs.length, flagged: link.flagged };
  }
  function stateOf(c) {
    if (c.rejected) return "rejected";
    if (c.reversedMinor >= c.commissionMinor && c.commissionMinor > 0) return "reversed";
    if (c.held) return "held_review";
    if (c.finalized) return c.reversedMinor > 0 ? "partially_reversed" : "finalized";
    return c.reversedMinor > 0 ? "partially_reversed" : "pending";
  }
  function conversionView(c) {
    // Promoter/ops view: no buyer identity, ever.
    return { id: c.id, linkId: c.linkId, productId: c.productId, state: stateOf(c),
      currency: c.currency, paidMinor: c.paidMinor, couponApplied: c.couponApplied,
      commissionBps: c.commissionBps, policyVersion: c.policyVersion,
      commissionMinor: c.commissionMinor, reversedMinor: c.reversedMinor,
      netMinor: c.commissionMinor - c.reversedMinor,
      sellerShareMinor: c.sellerShareMinor, platformShareMinor: c.platformShareMinor,
      finalized: c.finalized, held: c.held };
  }
  function addLedger(c, kind, amountMinor) {
    // Funding split follows the same proportion as the conversion.
    const seller = c.commissionMinor === 0 ? 0
      : Math.round((c.sellerShareMinor / c.commissionMinor) * Math.abs(amountMinor));
    ledger.push({ seq: ++seq, tenantId: c.tenantId, conversionId: c.id, promoterId: c.promoterId,
      kind, amountMinor, currency: c.currency,
      sellerShareMinor: amountMinor < 0 ? -seller : seller,
      platformShareMinor: amountMinor - (amountMinor < 0 ? -seller : seller) });
  }

  async function createLink(input = {}) {
    const { tenantId, actorId } = auth(input); rejectForbidden(input); requireEnabled();
    if (!isStr(input.productId, 128)) fail("VALIDATION", "productId");
    const disclosureBn = clean(input.disclosureBn); const disclosureEn = clean(input.disclosureEn);
    if (!disclosureBn || !disclosureEn || disclosureBn.length > 500 || disclosureEn.length > 500)
      fail("DISCLOSURE_REQUIRED", "disclosure", 422);
    if (input.idempotencyKey !== undefined && !isStr(input.idempotencyKey, 128)) fail("VALIDATION", "idempotencyKey");
    const ik = input.idempotencyKey ? key(tenantId, `${actorId}\0${input.idempotencyKey}`) : null;
    if (ik && idem.has(ik)) return linkView(links.get(key(tenantId, idem.get(ik))));
    // No fake links: the product must be verified as published and
    // affiliate-enabled by the host catalog port.
    if (!options.catalog) fail("CATALOG_UNAVAILABLE", "no catalog", 503);
    const product = await options.catalog({ tenantId, productId: input.productId });
    const ok = product?.exists === true && product.published === true && product.affiliateEnabled === true
      && isStr(product.sellerId, 128) && (product.tenantId === undefined || product.tenantId === tenantId);
    if (!ok) fail("PRODUCT_NOT_ELIGIBLE", "product", 422);
    if (product.sellerId === actorId) fail("SELF_REFERRAL", "seller own product", 422);
    bump("create", tenantId, actorId, limits.createsPerActor);
    const mine = [...links.values()].filter((l) => l.tenantId === tenantId && l.promoterId === actorId);
    if (mine.length >= limits.linksPerPromoter) fail("RATE_LIMITED", "link cap", 429);
    let code = codeFactory();
    if ([...links.values()].some((l) => l.tenantId === tenantId && l.code === code)) code = codeFactory();
    const link = { tenantId, id: idFactory(), code, promoterId: actorId, productId: input.productId,
      sellerId: product.sellerId, disclosureBn, disclosureEn, active: true, flagged: false };
    links.set(key(tenantId, link.id), link); if (ik) idem.set(ik, link.id);
    log(tenantId, link.id, "link_created", actorId);
    return linkView(link);
  }

  function listLinks(input = {}) {
    const { tenantId, actorId } = auth(input);
    return [...links.values()].filter((l) => l.tenantId === tenantId && l.promoterId === actorId).map(linkView);
  }
  function getLink(input = {}) { return linkView(ownLink(input).link); }

  function disableLink(input = {}) {
    const { link, tenantId, actorId } = ownLink(input);
    if (input.confirm !== true) fail("CONFIRM_REQUIRED", "confirm", 422);
    link.active = false; log(tenantId, link.id, "link_disabled", actorId);
    return linkView(link); // old conversions remain; new clicks/conversions stop
  }

  function disclosure(input = {}) {
    if (!isStr(input.tenantId, 128)) fail("VALIDATION", "tenant");
    const link = findLinkByCode(input.tenantId, input.code);
    return { code: link.code, productId: link.productId, active: link.active,
      disclosureBn: link.disclosureBn, disclosureEn: link.disclosureEn };
  }

  function recordClick(input = {}) {
    rejectForbidden(input); requireEnabled();
    if (!isStr(input.tenantId, 128)) fail("VALIDATION", "tenant");
    const link = findLinkByCode(input.tenantId, input.code);
    if (!link.active) fail("LINK_INACTIVE", "inactive", 409);
    if (input.visitorKey !== undefined && !isStr(input.visitorKey, 256)) fail("VALIDATION", "visitorKey");
    const visitorHash = input.visitorKey ? hash(`${input.tenantId}\0${input.visitorKey}`) : null;
    const linkClicks = clicks.filter((c) => c.tenantId === input.tenantId && c.linkId === link.id);
    if (linkClicks.length >= limits.clicksPerLink) {
      if (!link.flagged) { link.flagged = true; log(input.tenantId, link.id, "link_flagged", "system"); }
      fail("RATE_LIMITED", "click flood", 429);
    }
    if (visitorHash) {
      const mine = clicks.filter((c) => c.tenantId === input.tenantId && c.visitorHash === visitorHash);
      if (mine.length >= limits.clicksPerVisitor) fail("RATE_LIMITED", "visitor clicks", 429);
    }
    const counted = !visitorHash || !linkClicks.some((c) => c.visitorHash === visitorHash && c.counted);
    const token = tokenFactory();
    const click = { tenantId: input.tenantId, id: idFactory(), linkId: link.id, visitorHash,
      tokenHash: hash(token), counted, createdAt: now() };
    clicks.push(click);
    // Buyer always sees that this is a referral link; clicks earn nothing.
    return { code: link.code, productId: link.productId, clickToken: token, counted,
      disclosureBn: link.disclosureBn, disclosureEn: link.disclosureEn };
  }

  async function recordConversion(input = {}) {
    const { tenantId, actorId } = auth(input); rejectForbidden(input); requireEnabled();
    if (!isStr(input.saleEventId, 128) || !isStr(input.clickToken, 512)) fail("VALIDATION", "sale/click");
    const link = findLinkByCode(tenantId, input.code);
    if (!link.active) fail("LINK_INACTIVE", "inactive", 409);
    const digest = Buffer.from(hash(input.clickToken));
    const click = clicks.find((c) => c.tenantId === tenantId && c.linkId === link.id
      && timingSafeEqual(Buffer.from(c.tokenHash), digest));
    if (!click || now() - click.createdAt > attributionWindowMs) fail("CLICK_INVALID", "click", 422);
    // Last valid click wins: an older link cannot claim the sale after
    // the same visitor clicked a newer one.
    if (click.visitorHash && clicks.some((c) => c.tenantId === tenantId
      && c.visitorHash === click.visitorHash && c.createdAt > click.createdAt))
      fail("CLICK_INVALID", "superseded", 422);
    const existing = [...conversions.values()].find((c) => c.tenantId === tenantId && c.saleEventId === input.saleEventId);
    if (existing) return conversionView(existing); // idempotent on the verified event
    if (!options.saleVerifier) fail("SALE_UNVERIFIED", "no verifier", 503);
    const sale = await options.saleVerifier({ tenantId, saleEventId: input.saleEventId });
    const valid = sale?.verified === true && ["paid", "completed"].includes(sale.status)
      && (sale.tenantId === undefined || sale.tenantId === tenantId)
      && isStr(sale.orderId, 128) && isStr(sale.buyerId, 128) && isStr(sale.sellerId, 128)
      && sale.productId === link.productId && sale.sellerId === link.sellerId
      && isInt(sale.paidMinor, 1, Number.MAX_SAFE_INTEGER) && /^[A-Z]{3}$/.test(sale.currency ?? "")
      && isInt(sale.commissionBps, 1, 10000) && isStr(sale.policyVersion, 64)
      && isInt(sale.sellerShareBps, 0, 10000) && Number.isFinite(sale.paidAt);
    if (!valid) fail("SALE_UNVERIFIED", "sale", 422);
    if (sale.buyerId !== actorId) fail("FORBIDDEN", "buyer session mismatch", 403);
    if (sale.buyerId === link.promoterId || sale.buyerId === sale.sellerId)
      fail("SELF_REFERRAL", "self", 422);
    // Commission on the amount actually paid (after any coupon), at the
    // rate and policy version bound to this sale.
    const commissionMinor = Math.floor((sale.paidMinor * sale.commissionBps) / 10000);
    if (commissionMinor <= 0) fail("PRODUCT_NOT_ELIGIBLE", "commission rounds to zero", 422);
    const sellerShareMinor = Math.floor((commissionMinor * sale.sellerShareBps) / 10000);
    let held = false;
    if (options.identityRisk) {
      const risk = await options.identityRisk({ tenantId, buyerId: sale.buyerId, promoterId: link.promoterId });
      held = risk?.sameCluster === true;
    }
    const c = { tenantId, id: idFactory(), linkId: link.id, promoterId: link.promoterId,
      buyerId: sale.buyerId, sellerId: sale.sellerId, productId: sale.productId,
      orderId: sale.orderId, saleEventId: input.saleEventId, paidMinor: sale.paidMinor,
      currency: sale.currency, couponApplied: sale.couponApplied === true,
      commissionBps: sale.commissionBps, policyVersion: sale.policyVersion,
      commissionMinor, sellerShareMinor, platformShareMinor: commissionMinor - sellerShareMinor,
      refundedMinor: 0, reversedMinor: 0, finalized: false, held, rejected: false,
      holdUntil: sale.paidAt + (Number.isFinite(sale.refundHoldMs) ? sale.refundHoldMs : defaultHoldMs) };
    conversions.set(key(tenantId, c.id), c);
    addLedger(c, "pending", commissionMinor);
    // Actor recorded as system: the promoter's audit must never carry
    // the buyer's identity.
    log(tenantId, c.id, held ? "conversion_held" : "conversion_recorded", "system");
    return conversionView(c);
  }

  function findConversion(tenantId, conversionId) {
    const c = conversions.get(key(tenantId, conversionId));
    if (!c) fail("NOT_FOUND", "conversion", 404);
    return c;
  }

  function finalizeConversion(input = {}) {
    const { tenantId, actorId, role } = auth(input); requireEnabled();
    const c = findConversion(tenantId, input.conversionId);
    if (c.promoterId !== actorId && role !== "ops" && role !== "system") fail("NOT_FOUND", "conversion", 404);
    if (c.rejected || c.held || c.finalized) fail("INVALID_STATE", stateOf(c), 409);
    if (c.reversedMinor >= c.commissionMinor) fail("INVALID_STATE", "fully reversed", 409);
    if (now() < c.holdUntil) fail("INVALID_STATE", "refund conditions not yet passed", 409);
    c.finalized = true;
    addLedger(c, "finalized", c.commissionMinor - c.reversedMinor);
    log(tenantId, c.id, "commission_finalized", actorId);
    return conversionView(c);
  }

  async function recordRefund(input = {}) {
    // Refund accounting continues even under the kill switch.
    const { tenantId, actorId, role } = auth(input); rejectForbidden(input);
    if (role !== "ops" && role !== "system" && role !== "seller") fail("FORBIDDEN", "refund actor", 403);
    if (!isStr(input.refundEventId, 128)) fail("VALIDATION", "refundEventId");
    const c = findConversion(tenantId, input.conversionId);
    if (role === "seller" && c.sellerId !== actorId) fail("NOT_FOUND", "conversion", 404);
    if (c.refundEvents?.includes(input.refundEventId)) return conversionView(c); // idempotent
    if (!options.refundVerifier) fail("REFUND_UNVERIFIED", "no verifier", 503);
    const refund = await options.refundVerifier({ tenantId, refundEventId: input.refundEventId });
    const valid = refund?.verified === true && refund.orderId === c.orderId
      && refund.currency === c.currency && isInt(refund.refundedMinor, 1, Number.MAX_SAFE_INTEGER)
      && c.refundedMinor + refund.refundedMinor <= c.paidMinor;
    if (!valid) fail("REFUND_UNVERIFIED", "refund", 422);
    c.refundedMinor += refund.refundedMinor;
    c.refundEvents = [...(c.refundEvents ?? []), input.refundEventId];
    // Proportional reversal; a full refund reverses exactly everything.
    const target = Math.floor((c.commissionMinor * c.refundedMinor) / c.paidMinor);
    const delta = target - c.reversedMinor;
    if (delta > 0) { c.reversedMinor = target; addLedger(c, "reversed", -delta); }
    log(tenantId, c.id, "commission_reversed", actorId);
    return conversionView(c);
  }

  function earnings(input = {}) {
    const { tenantId, actorId } = auth(input);
    const mine = [...conversions.values()].filter((c) => c.tenantId === tenantId && c.promoterId === actorId);
    const byCurrency = {};
    for (const c of mine) {
      const b = (byCurrency[c.currency] ??= { pendingMinor: 0, heldMinor: 0, finalizedMinor: 0, reversedMinor: 0 });
      const net = c.commissionMinor - c.reversedMinor;
      if (c.held && !c.rejected) b.heldMinor += net;
      else if (c.finalized) b.finalizedMinor += net;
      else if (!c.rejected) b.pendingMinor += net;
      b.reversedMinor += c.reversedMinor;
    }
    return { links: listLinks(input), conversions: mine.map(conversionView), byCurrency,
      payoutEligibleByCurrency: Object.fromEntries(
        Object.entries(byCurrency).map(([cur, b]) => [cur, b.finalizedMinor])) };
  }

  function sellerSummary(input = {}) {
    const { tenantId, actorId, role } = auth(input);
    if (role !== "seller") fail("FORBIDDEN", "seller only", 403);
    const mine = [...conversions.values()].filter((c) => c.tenantId === tenantId && c.sellerId === actorId);
    const byCurrency = {};
    for (const c of mine) {
      const b = (byCurrency[c.currency] ??= { conversions: 0, commissionMinor: 0, reversedMinor: 0 });
      b.conversions += 1; b.commissionMinor += c.commissionMinor; b.reversedMinor += c.reversedMinor;
    }
    return { byCurrency }; // aggregate only; no promoter or buyer identity
  }

  function opsReviewQueue(input = {}) {
    const { tenantId, role } = auth(input);
    if (role !== "ops") fail("FORBIDDEN", "ops only", 403);
    return { held: [...conversions.values()].filter((c) => c.tenantId === tenantId && c.held && !c.rejected)
        .map(conversionView),
      flaggedLinks: [...links.values()].filter((l) => l.tenantId === tenantId && l.flagged).map(linkView) };
  }

  function reviewConversion(input = {}) {
    const { tenantId, actorId, role } = auth(input); requireEnabled();
    if (role !== "ops") fail("FORBIDDEN", "ops only", 403);
    if (input.confirm !== true) fail("CONFIRM_REQUIRED", "confirm", 422);
    const c = findConversion(tenantId, input.conversionId);
    if (!c.held || c.rejected) fail("INVALID_STATE", stateOf(c), 409);
    if (input.decision === "release") {
      c.held = false; log(tenantId, c.id, "conversion_released", actorId);
    } else if (input.decision === "reject") {
      // Ops can only remove a held commission, never create or raise one.
      const remaining = c.commissionMinor - c.reversedMinor;
      c.held = false; c.rejected = true; c.reversedMinor = c.commissionMinor;
      if (remaining > 0) addLedger(c, "reversed", -remaining);
      log(tenantId, c.id, "conversion_rejected", actorId);
    } else fail("VALIDATION", "decision");
    return conversionView(c);
  }

  function exportEarnings(input = {}) {
    const { tenantId, actorId } = auth(input);
    const data = earnings(input);
    log(tenantId, actorId, "earnings_exported", actorId);
    return { format: "affiliate-earnings-export-v1", ...data,
      ledger: ledger.filter((l) => l.tenantId === tenantId && l.promoterId === actorId)
        .map(({ seq: s, conversionId, kind, amountMinor, currency, sellerShareMinor, platformShareMinor }) =>
          ({ seq: s, conversionId, kind, amountMinor, currency, sellerShareMinor, platformShareMinor })) };
  }

  function listAudit(input = {}) {
    const { tenantId, actorId, role } = auth(input);
    const myRefs = new Set([...links.values()].filter((l) => l.tenantId === tenantId && l.promoterId === actorId).map((l) => l.id)
      .concat([...conversions.values()].filter((c) => c.tenantId === tenantId && c.promoterId === actorId).map((c) => c.id)));
    return audit.filter((a) => a.tenantId === tenantId
      && (role === "ops" || myRefs.has(a.refId) || a.refId === actorId))
      .map(({ seq: s, refId, action, actorId: a, messageBn, messageEn }) =>
        ({ seq: s, refId, action, actorId: a, messageBn, messageEn }));
  }

  return { createLink, listLinks, getLink, disableLink, disclosure, recordClick,
    recordConversion, finalizeConversion, recordRefund, earnings, sellerSummary,
    opsReviewQueue, reviewConversion, exportEarnings, listAudit,
    setEnabled(v) { enabled = v !== false; }, isEnabled: () => enabled };
}

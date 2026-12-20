// Pure paid-gate decision. No I/O, no payment processing: an entitlement
// record is the ONLY proof of purchase this module trusts, and entitlements
// can be created solely by a system/admin actor (see service.js) after the
// caller has verified payment with a real gateway. A client-supplied
// "paid": true flag is never read anywhere in this module.

export const ENTITLEMENT_SOURCES = Object.freeze(
  ["purchase", "subscription", "admin_grant", "promo"]);

// entitlement: the caller's best entitlement row for (user, book), or null.
// chapterIndex: 0-based position in reading order, or null for book-level.
export function decideAccess({ book, viewer = null, entitlement = null,
  chapterIndex = null, now = Date.now() }) {
  const uid = viewer?.userId ?? null;
  const isOwner = uid !== null && uid === book.ownerId;
  if (book.status !== "published") {
    // Draft/archived: owner only. Callers turn this into NOT_FOUND for
    // everyone else so existence never leaks.
    return { visible: isOwner, canReadFull: isOwner, canReadChapter: isOwner,
      reason: isOwner ? "owner" : "not_published" };
  }
  if (book.visibility === "tenant" && !isOwner &&
      (viewer?.tenantId == null || viewer.tenantId !== book.tenantId)) {
    return { visible: false, canReadFull: false, canReadChapter: false,
      reason: "tenant_mismatch" };
  }
  const free = book.priceMinor === 0;
  const entitled = entitlement !== null && !entitlement.revokedAt &&
    (entitlement.expiresAt === null || Date.parse(entitlement.expiresAt) > now);
  const canReadFull = isOwner || free || entitled;
  const inPreview = chapterIndex !== null && chapterIndex < book.previewChapters;
  return {
    visible: true,
    canReadFull,
    canReadChapter: canReadFull || inPreview,
    inPreview,
    reason: isOwner ? "owner" : free ? "free" : entitled ? "entitlement"
      : inPreview ? "preview" : "locked",
    entitlementExpiresAt: entitled ? entitlement.expiresAt : null,
  };
}

export function isValidIsbn13(raw) {
  if (typeof raw !== "string") return false;
  const digits = raw.replace(/[-\s]/g, "");
  if (!/^97[89]\d{10}$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(digits[i]) * (i % 2 ? 3 : 1);
  return (10 - (sum % 10)) % 10 === Number(digits[12]);
}

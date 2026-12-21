// Membership screen models (step 533): plan comparison, my membership,
// entitlements, seats. The screen says exactly what the API says —
// pending never renders as active, empty is honest, cancel is a clear
// visible path, payment failure is stated plainly. bn+en labels,
// mobile-first rows, touch targets >= 44px, one language toggle host-side.
const STATUS_LABELS = {
  draft: { bn: "খসড়া", en: "Draft" },
  published: { bn: "প্রকাশিত", en: "Published" },
  inactive: { bn: "নিষ্ক্রিয়", en: "Inactive" },
  pending_payment: { bn: "পেমেন্ট বাকি — সদস্যপদ এখনো সক্রিয় নয়",
    en: "Payment pending — membership not active yet" },
  active: { bn: "চলমান", en: "Active" },
  grace: { bn: "নবায়ন বাকি — করুণা-সময়ে অধিকার চলমান",
    en: "Renewal due — entitlement continues in grace period" },
  cancelled_but_running: { bn: "বাতিল হয়েছে — চক্রের শেষ পর্যন্ত অধিকার থাকবে",
    en: "Cancelled — entitlement runs to cycle end" },
  suspended: { bn: "স্থগিত — অধিকার বন্ধ", en: "Suspended — entitlement off" },
  ended: { bn: "শেষ হয়েছে", en: "Ended" },
  refunded: { bn: "ফেরত সম্পন্ন — অধিকার প্রত্যাহার হয়েছে",
    en: "Refunded — entitlement revoked" },
  none: { bn: "কোনো সদস্যপদ নেই", en: "No membership" },
  unknown: { bn: "অবস্থা অজানা", en: "State unknown" },
};
const pick = (obj, locale) => obj[locale === "en" ? "en" : "bn"];
const statusLabel = (s, locale) => pick(STATUS_LABELS[s] ?? STATUS_LABELS.unknown, locale);
const priceText = (price, locale) => price
  ? `${(price.amountMinor / 100).toLocaleString(locale === "en" ? "en-US" : "bn-BD",
      { minimumFractionDigits: 2 })} ${price.currency} / ${
      price.interval === "year" ? (locale === "en" ? "year" : "বছর")
        : (locale === "en" ? "month" : "মাস")}`
  : (locale === "en" ? "No price" : "দাম নেই");

export function membershipPlanListScreen(plans, locale = "bn") {
  const list = Array.isArray(plans) ? plans : [];
  return { state: list.length ? "ready" : "empty", layout: "rows",
    emptyMessage: list.length ? null
      : { bn: "এখন কোনো সদস্যপদ পরিকল্পনা প্রকাশিত নেই",
          en: "No membership plans are published yet" },
    items: list.map((p) => ({ id: p.id,
      name: locale === "en" ? p.nameEn : p.nameBn,
      names: { bn: p.nameBn, en: p.nameEn },
      status: p.status, statusLabel: statusLabel(p.status, locale),
      prices: p.prices.map((pr) => ({ ...pr, text: priceText(pr, locale) })),
      entitlementKeys: [...p.entitlementKeys],
      seatLimit: p.seatLimit, graceDays: p.graceDays,
      joinLabel: { bn: "যোগ দিন", en: "Join" },
      minTouchTargetPx: 44 })) };
}

export function myMembershipScreen(membership, locale = "bn") {
  if (!membership) return { state: "empty", status: "none",
    statusLabel: statusLabel("none", locale),
    emptyMessage: { bn: "আপনার কোনো সদস্যপদ নেই", en: "You have no membership" },
    canJoin: true, canCancel: false, minTouchTargetPx: 44 };
  const m = membership;
  return { state: "ready", membershipId: m.id, status: m.status,
    statusLabel: statusLabel(m.status, locale),
    entitled: m.entitled === true,
    planName: locale === "en" ? m.plan.nameEn : m.plan.nameBn,
    priceText: priceText(m.plan.price, locale),
    cycleEndAt: m.cycleEndAt, graceEndsAt: m.graceEndsAt,
    entitlementKeys: m.entitled ? [...m.plan.entitlementKeys] : [],
    // Cancel is never hidden or made hard; resume only while running.
    canCancel: ["active", "grace", "pending_payment"].includes(m.status),
    cancelLabel: { bn: "সদস্যপদ বাতিল করুন", en: "Cancel membership" },
    canResume: m.status === "cancelled_but_running",
    resumeLabel: { bn: "বাতিল ফিরিয়ে নিন", en: "Undo cancellation" },
    canRenew: ["active", "grace", "ended"].includes(m.status),
    pendingChange: m.pendingChange ? { kind: m.pendingChange.kind,
      amountDueMinor: m.pendingChange.amountDueMinor,
      isActive: false,
      label: m.pendingChange.kind === "upgrade"
        ? { bn: "উন্নীতকরণ পেমেন্ট যাচাইয়ের অপেক্ষায়",
            en: "Upgrade awaiting verified payment" }
        : { bn: "পরিকল্পনা বদল পরের চক্র থেকে",
            en: "Plan change from next cycle" } } : null,
    refund: m.refund ? { status: m.refund.status,
      isRefunded: m.refund.status === "refunded",
      label: m.refund.status === "pending"
        ? { bn: "ফেরত অপেক্ষমাণ — সম্পন্ন নয়", en: "Refund pending — not completed" }
        : { bn: "ফেরতের অবস্থা", en: "Refund state" } } : null,
    seats: { used: m.seatsUsed, limit: m.seatLimit },
    minTouchTargetPx: 44 };
}

export function entitlementsScreen(entitlement, locale = "bn") {
  const e = entitlement ?? { entitled: false, status: "none", entitlementKeys: [] };
  return { state: e.entitled ? "active" : "empty",
    entitled: e.entitled === true, status: e.status,
    statusLabel: statusLabel(e.status, locale), via: e.via ?? null,
    sourcePlanName: e.sourcePlan
      ? (locale === "en" ? e.sourcePlan.nameEn : e.sourcePlan.nameBn) : null,
    entitlementKeys: e.entitled ? [...e.entitlementKeys] : [],
    emptyMessage: e.entitled ? null
      : { bn: "এখন কোনো অধিকার চালু নেই", en: "No entitlement is active now" },
    minTouchTargetPx: 44 };
}

export function seatListScreen(membership, locale = "bn") {
  const seats = membership?.seats ?? [];
  return { state: seats.length ? "ready" : "empty",
    emptyMessage: seats.length ? null
      : { bn: "কোনো আসন বণ্টন হয়নি", en: "No seats assigned yet" },
    used: membership?.seatsUsed ?? 0, limit: membership?.seatLimit ?? 0,
    canAssign: (membership?.seatsUsed ?? 0) < (membership?.seatLimit ?? 0),
    items: seats.map((s) => ({ accountId: s.accountId, status: s.status,
      statusLabel: s.status === "active"
        ? (locale === "en" ? "Active" : "চলমান")
        : (locale === "en" ? "Revoked" : "প্রত্যাহার হয়েছে") })),
    minTouchTargetPx: 44 };
}

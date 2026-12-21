// Screen model (step 123): refund request screen, admin approval
// screen, refund status list. The screen says exactly what the server
// says: success renders ONLY for completed (provider-confirmed and
// settled); awaiting-provider / pending-second-approval / quarantined
// are honest non-success states. bn+en labels both carried, text label
// (never colour-only), touch target >= 44px for actions.
const SCREENS = {
  request: { bn: "ফেরত চান", en: "Request a refund", tone: "neutral" },
  pending_approval: { bn: "অনুমোদনের অপেক্ষায়", en: "Awaiting approval", tone: "warning" },
  pending_second_approval: { bn: "দ্বিতীয় অনুমোদনের অপেক্ষায়", en: "Awaiting a second approval", tone: "warning" },
  not_configured: { bn: "অনুমোদিত — ফেরত সরবরাহকারী এখনো চালু হয়নি", en: "Approved — refund provider is not configured yet", tone: "danger" },
  provider_pending: { bn: "সরবরাহকারীর কাছে ফেরত পাঠানো হয়েছে", en: "Refund sent to the provider", tone: "warning" },
  pending_verification: { bn: "সরবরাহকারীর নিশ্চিতকরণের অপেক্ষায়", en: "Awaiting provider confirmation", tone: "warning" },
  settlement_pending: { bn: "ফেরত মীমাংসা বাকি আছে", en: "Refund settlement is pending", tone: "warning" },
  completed: { bn: "ফেরত সম্পন্ন ও যাচাইকৃত", en: "Refund completed and verified", tone: "success" },
  rejected: { bn: "ফেরত আবেদন প্রত্যাখ্যাত", en: "Refund request rejected", tone: "danger" },
  provider_rejected: { bn: "সরবরাহকারী ফেরত প্রত্যাখ্যান করেছে", en: "Provider rejected the refund", tone: "danger" },
  blocked: { bn: "ফেরত আটকে আছে, পর্যালোচনা চলছে", en: "Refund held for review", tone: "danger" },
  provider_error: { bn: "সরবরাহকারীর উত্তর পাওয়া যায়নি", en: "Provider did not answer", tone: "danger" },
  empty: { bn: "কোনো ফেরত আবেদন নেই", en: "No refund requests", tone: "neutral" },
};

export function formatAmount(amountMinor, currency, locale = "bn") {
  try {
    const fmt = new Intl.NumberFormat(locale === "en" ? "en" : "bn-BD",
      { style: "currency", currency });
    const digits = fmt.resolvedOptions().maximumFractionDigits ?? 2;
    return fmt.format(amountMinor / 10 ** digits);
  } catch { return `${currency} ${amountMinor}`; }
}

const STATE_BY_STATUS = {
  pending_approval: "pending_approval",
  pending_second_approval: "pending_second_approval",
  approved_awaiting_provider: "not_configured",
  dispatching: "provider_pending",
  provider_pending: "provider_pending",
  awaiting_verification: "pending_verification",
  pending_verification: "pending_verification",
  settlement_pending: "settlement_pending",
  completed: "completed",
  rejected: "rejected",
  provider_rejected: "provider_rejected",
  quarantined: "blocked",
  provider_error: "provider_error",
};

export function screenForRefund(refund, locale = "bn", actor = null) {
  const status = refund?.status ?? null;
  const state = refund ? (STATE_BY_STATUS[status] ?? "blocked") : "request";
  const s = SCREENS[state];
  const isAdmin = actor?.role === "platform_admin";
  const alreadyApproved = !!refund && !!actor &&
    (refund.approvals ?? []).some((a) => a.accountId === actor.accountId);
  return { state, status, tone: s.tone,
    label: locale === "en" ? s.en : s.bn,
    labels: { bn: s.bn, en: s.en },
    amount: refund ? formatAmount(refund.amountMinor, refund.currency, locale) : null,
    needsSecondApproval: status === "pending_second_approval",
    canApprove: isAdmin && !alreadyApproved &&
      ["pending_approval", "pending_second_approval"].includes(status),
    canReject: isAdmin &&
      ["pending_approval", "pending_second_approval"].includes(status),
    canRetryDispatch: isAdmin &&
      ["approved_awaiting_provider", "provider_error"].includes(status),
    minTouchTargetPx: 44 };
}

export function screenForRefundList(refunds, locale = "bn", actor = null) {
  const items = (refunds ?? []).map((r) => screenForRefund(r, locale, actor));
  if (!items.length) {
    const s = SCREENS.empty;
    return { state: "empty", label: locale === "en" ? s.en : s.bn,
      labels: { bn: s.bn, en: s.en }, items, minTouchTargetPx: 44 };
  }
  return { state: "list", label: null, labels: null, items, minTouchTargetPx: 44 };
}

export function screenForError(code, locale = "bn") {
  const state = code === "PROVIDER_NOT_CONFIGURED" || code === "PROVIDER_DISABLED"
    ? "not_configured" : "blocked";
  const s = SCREENS[state];
  return { state, status: null, tone: s.tone, label: locale === "en" ? s.en : s.bn,
    labels: { bn: s.bn, en: s.en }, amount: null,
    needsSecondApproval: false, canApprove: false, canReject: false,
    canRetryDispatch: false, minTouchTargetPx: 44 };
}

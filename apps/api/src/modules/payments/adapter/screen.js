// Screen model (step 113): pay screen, provider-redirect interstitial,
// success/failure result. The screen says exactly what the server says:
// success renders ONLY for verified_paid; pending/quarantined/provider-
// missing are honest non-success states. bn+en labels both carried, text
// label (never colour-only), touch target >= 44px for actions.
const SCREENS = {
  pay: { bn: "পরিশোধ করুন", en: "Pay now", tone: "neutral" },
  redirecting: { bn: "সরবরাহকারীর পাতায় নেওয়া হচ্ছে", en: "Redirecting to the payment provider", tone: "warning" },
  success: { bn: "পরিশোধ সফল ও যাচাইকৃত", en: "Payment successful and verified", tone: "success" },
  failure: { bn: "পরিশোধ ব্যর্থ হয়েছে", en: "Payment failed", tone: "danger" },
  cancelled: { bn: "পরিশোধ বাতিল হয়েছে", en: "Payment cancelled", tone: "danger" },
  expired: { bn: "পরিশোধের সময় শেষ", en: "Payment session expired", tone: "danger" },
  pending: { bn: "যাচাই চলছে, অপেক্ষা করুন", en: "Verification in progress", tone: "warning" },
  blocked: { bn: "পরিশোধ আটকে আছে, পর্যালোচনা চলছে", en: "Payment held for review", tone: "danger" },
  not_configured: { bn: "পরিশোধ সরবরাহকারী এখনো চালু হয়নি", en: "Payment provider is not configured yet", tone: "danger" },
};

export function formatAmount(amountMinor, currency, locale = "bn") {
  try {
    const fmt = new Intl.NumberFormat(locale === "en" ? "en" : "bn-BD",
      { style: "currency", currency });
    const digits = fmt.resolvedOptions().maximumFractionDigits ?? 2;
    return fmt.format(amountMinor / 10 ** digits);
  } catch { return `${currency} ${amountMinor}`; }
}

export function screenForAttempt(attempt, locale = "bn") {
  const status = attempt?.status ?? null;
  let state;
  if (!attempt) state = "pay";
  else if (status === "verified_paid") state = "success";
  else if (status === "failed") state = "failure";
  else if (status === "cancelled") state = "cancelled";
  else if (status === "expired" || attempt.attemptExpired) state = "expired";
  else if (status === "quarantined") state = "blocked";
  else if (["awaiting_provider", "awaiting_verification"].includes(status) && attempt.redirectUrl)
    state = "redirecting";
  else state = "pending";
  const s = SCREENS[state];
  return { state, status, tone: s.tone,
    label: locale === "en" ? s.en : s.bn,
    labels: { bn: s.bn, en: s.en },
    amount: attempt ? formatAmount(attempt.amountMinor, attempt.currency, locale) : null,
    redirectUrl: state === "redirecting" ? attempt.redirectUrl : null,
    canRetryCheckout: ["failure", "cancelled", "expired"].includes(state),
    canVerify: ["pending", "blocked", "expired"].includes(state) && status !== "expired",
    minTouchTargetPx: 44 };
}

export function screenForError(code, locale = "bn") {
  const state = code === "PROVIDER_NOT_CONFIGURED" || code === "PROVIDER_DISABLED"
    ? "not_configured" : "pending";
  const s = SCREENS[state];
  return { state, status: null, tone: s.tone, label: locale === "en" ? s.en : s.bn,
    labels: { bn: s.bn, en: s.en }, amount: null, redirectUrl: null,
    canRetryCheckout: false, canVerify: false, minTouchTargetPx: 44 };
}

/**
 * Payout presentation (step 128: screen/API parity).
 *
 * Amounts are integer minor units. Formatting is exact string/BigInt
 * work — floats never touch money. Success tone renders ONLY for
 * `paid`; blocked/pending states say so in bn+en, never colour-only.
 */
import type {
  PayoutBatchStatus,
  PayoutBlockedReason,
  PayoutPresentation,
  PayoutStatus,
} from "./types.ts";

export const PAYOUT_LABELS = {
  title: { bn: "আয় ও পেআউট", en: "Earnings & payout" },
  requestForm: { bn: "পেআউট আবেদন", en: "Request payout" },
  adminQueue: { bn: "পেআউট অনুমোদন ও ব্যাচ", en: "Payout approvals & batches" },
  ledgerBalance: { bn: "খতিয়ান ব্যালেন্স", en: "Ledger balance" },
  reserved: { bn: "আটকানো অঙ্ক", en: "Held for payouts" },
  available: { bn: "তোলা যাবে", en: "Available to withdraw" },
  empty: {
    bn: "এখনো কোনো পেআউট আবেদন হয়নি।",
    en: "No payout requests yet.",
  },
  emptyEarnings: {
    bn: "এখনো কোনো আয় জমা হয়নি; ব্যালেন্স শূন্য।",
    en: "No earnings yet; the balance is zero.",
  },
} as const;

export const PAYOUT_STATUS_LABELS: Record<PayoutStatus, { bn: string; en: string }> = {
  pending_approval: { bn: "অনুমোদনের অপেক্ষায়", en: "Waiting for approval" },
  pending_second_approval: { bn: "দ্বিতীয় অনুমোদনের অপেক্ষায়", en: "Waiting for second approval" },
  approved: { bn: "অনুমোদিত, পাঠানোর অপেক্ষায়", en: "Approved, waiting to be sent" },
  dispatching: { bn: "পাঠানো হচ্ছে", en: "Sending" },
  pending_provider_confirmation: { bn: "সরবরাহকারীর নিশ্চিতকরণের অপেক্ষায়", en: "Waiting for provider confirmation" },
  pending_verification: { bn: "যাচাই চলছে, অপেক্ষা করুন", en: "Verification in progress" },
  provider_error: { bn: "সরবরাহকারীর ফলাফল অজানা, মিলিয়ে দেখা হচ্ছে", en: "Provider outcome unknown, reconciling" },
  settlement_pending: { bn: "খতিয়ানে এন্ট্রি বাকি আছে", en: "Ledger settlement pending" },
  quarantined: { bn: "পর্যালোচনার জন্য আটকানো হয়েছে", en: "Held for review" },
  paid: { bn: "পেআউট পাঠানো হয়েছে ও যাচাইকৃত", en: "Payout sent and verified" },
  failed: { bn: "পেআউট ব্যর্থ হয়েছে, অঙ্ক ফেরত এসেছে", en: "Payout failed, amount released back" },
  rejected: { bn: "আবেদন প্রত্যাখ্যাত হয়েছে", en: "Request rejected" },
  cancelled: { bn: "আবেদন বাতিল হয়েছে", en: "Request cancelled" },
};

export const PAYOUT_BLOCKED_LABELS: Record<
  Exclude<PayoutBlockedReason, null>,
  { bn: string; en: string }
> = {
  no_licensed_provider: {
    bn: "লাইসেন্সপ্রাপ্ত সরবরাহকারী যুক্ত না হওয়ায় আটকে আছে",
    en: "Blocked: no licensed provider connected yet",
  },
  provider_disabled: { bn: "সরবরাহকারী বন্ধ থাকায় আটকে আছে", en: "Blocked: provider disabled" },
  insufficient_after_refund: {
    bn: "ফেরতের কারণে আয় কমে যাওয়ায় আটকে আছে",
    en: "Blocked: earnings fell after a refund",
  },
  destination_changed: {
    bn: "প্রাপক বদলেছে; ফের যাচাই ও দ্বিতীয় অনুমোদন লাগবে",
    en: "Recipient changed; re-verification and second approval required",
  },
  destination_not_verified: {
    bn: "প্রাপকের তথ্য যাচাই করা নেই",
    en: "Recipient details are not verified",
  },
};

export const PAYOUT_BATCH_LABELS: Record<PayoutBatchStatus, { bn: string; en: string }> = {
  created: { bn: "ব্যাচ তৈরি, পাঠানোর অপেক্ষায়", en: "Batch created, waiting to send" },
  blocked_no_provider: {
    bn: "লাইসেন্সপ্রাপ্ত সরবরাহকারী না থাকায় ব্যাচ আটকে আছে",
    en: "Batch blocked: no licensed provider",
  },
  partially_paid: { bn: "আংশিক পাঠানো হয়েছে", en: "Partially paid" },
  paid: { bn: "ব্যাচের সব পেআউট পাঠানো হয়েছে", en: "All payouts in batch paid" },
  partially_failed: { bn: "কিছু পেআউট ব্যর্থ হয়েছে", en: "Some payouts failed" },
  failed: { bn: "ব্যাচের পেআউট ব্যর্থ হয়েছে", en: "Batch payouts failed" },
  in_progress: { bn: "ব্যাচ চলছে", en: "Batch in progress" },
};

function fractionDigits(currency: string): number {
  try {
    return (
      new Intl.NumberFormat("en-US", { style: "currency", currency }).resolvedOptions()
        .maximumFractionDigits ?? 2
    );
  } catch {
    return 2;
  }
}

const BN_DIGITS = ["০", "১", "২", "৩", "৪", "৫", "৬", "৭", "৮", "৯"] as const;

function toBnDigits(text: string): string {
  return text.replace(/[0-9]/g, (d) => BN_DIGITS[Number(d)] as string);
}

function groupThrees(intPart: string): string {
  return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** Exact minor-unit formatting; amount must be a validated safe integer >= 0. */
export function formatPayoutMinor(amountMinor: number, currency: string, locale: "bn" | "en"): string {
  const digits = fractionDigits(currency);
  const raw = BigInt(amountMinor).toString().padStart(digits + 1, "0");
  const intPart = digits === 0 ? raw : raw.slice(0, -digits);
  const fracPart = digits === 0 ? "" : `.${raw.slice(-digits)}`;
  const grouped = `${groupThrees(intPart)}${fracPart}`;
  return locale === "bn" ? `${toBnDigits(grouped)} ${currency}` : `${grouped} ${currency}`;
}

export function buildPayoutPresentation(input: {
  status: PayoutStatus;
  blockedReason: PayoutBlockedReason;
  amountMinor: number;
  currency: string;
}): PayoutPresentation {
  const tone: PayoutPresentation["tone"] =
    input.status === "paid"
      ? "success"
      : input.status === "failed" || input.status === "rejected" || input.status === "cancelled"
        ? "failure"
        : input.blockedReason !== null || input.status === "quarantined"
          ? "blocked"
          : "pending";
  return {
    statusLabel: { ...PAYOUT_STATUS_LABELS[input.status] },
    blockedLabel: input.blockedReason ? { ...PAYOUT_BLOCKED_LABELS[input.blockedReason] } : null,
    amountFormatted: {
      bn: formatPayoutMinor(input.amountMinor, input.currency, "bn"),
      en: formatPayoutMinor(input.amountMinor, input.currency, "en"),
    },
    tone,
  };
}

/**
 * Screen model for the earnings/payout, request-form and admin
 * approval/batch screens. The screen says exactly what the server
 * says: success only for `paid`, blocked provider is an honest
 * non-success state, actions reflect status + role, touch >= 44px.
 */
export function payoutScreen(
  view: { status: PayoutStatus; blockedReason: PayoutBlockedReason } | null,
  role: "creator" | "admin",
  locale: "bn" | "en" = "bn",
): Record<string, unknown> {
  const state = !view
    ? "request_form"
    : view.status === "paid"
      ? "success"
      : view.blockedReason === "no_licensed_provider" || view.blockedReason === "provider_disabled"
        ? "blocked_no_provider"
        : view.status === "quarantined" || view.blockedReason !== null
          ? "blocked"
          : view.status === "failed" || view.status === "rejected" || view.status === "cancelled"
            ? "failure"
            : "pending";
  const labels = view
    ? PAYOUT_STATUS_LABELS[view.status]
    : { bn: PAYOUT_LABELS.requestForm.bn, en: PAYOUT_LABELS.requestForm.en };
  return {
    state,
    status: view?.status ?? null,
    label: locale === "en" ? labels.en : labels.bn,
    labels: { bn: labels.bn, en: labels.en },
    blockedLabel: view?.blockedReason
      ? { ...PAYOUT_BLOCKED_LABELS[view.blockedReason] }
      : null,
    screenTitle: { ...PAYOUT_LABELS.title },
    canCancel:
      role === "creator" &&
      view !== null &&
      (view.status === "pending_approval" ||
        view.status === "pending_second_approval" ||
        view.status === "approved"),
    canApprove:
      role === "admin" &&
      view !== null &&
      (view.status === "pending_approval" || view.status === "pending_second_approval"),
    canDispatch: role === "admin" && view?.status === "approved",
    minTouchTargetPx: 44,
  };
}

/**
 * Balance presentation (step 98: screen/API parity).
 *
 * Amounts are integer minor units. Formatting is exact string/BigInt
 * work — floats never touch money, so even Number.MAX_SAFE_INTEGER
 * minor units render digit-for-digit. The fraction-digit count comes
 * from the currency itself (BDT/USD 2, JPY 0, KWD 3), never assumed.
 */
import type { BalancePresentation, WalletStatusView } from "./types.ts";

export const BALANCE_LABELS = {
  total: { bn: "মোট ব্যালেন্স", en: "Total balance" },
  held: { bn: "আটকানো অর্থ", en: "Held amount" },
  usable: { bn: "ব্যবহারযোগ্য ব্যালেন্স", en: "Available balance" },
  points: { bn: "পয়েন্ট (অর্থ নয়)", en: "Points (not money)" },
  empty: {
    bn: "এখনো কোনো লেনদেন হয়নি; ব্যালেন্স শূন্য।",
    en: "No transactions yet; the balance is zero.",
  },
} as const;

export const STATUS_LABELS: Record<WalletStatusView, { bn: string; en: string }> = {
  pending_provider: {
    bn: "প্রোভাইডার যুক্ত হওয়ার অপেক্ষায়",
    en: "Waiting for provider connection",
  },
  active: { bn: "সক্রিয়", en: "Active" },
  frozen: { bn: "স্থগিত", en: "Frozen" },
  closed: { bn: "বন্ধ", en: "Closed" },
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

/** Group an integer string in threes (en) — exact, no float. */
function groupThrees(intPart: string): string {
  return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/**
 * Format minor units for display. `amountMinor` must already be a
 * validated non-negative safe integer (the service guarantees this;
 * anything else is a programming error, not user input).
 */
export function formatMinor(amountMinor: number, currency: string, locale: "bn" | "en"): string {
  const digits = fractionDigits(currency);
  const raw = BigInt(amountMinor).toString().padStart(digits + 1, "0");
  const intPart = digits === 0 ? raw : raw.slice(0, -digits);
  const fracPart = digits === 0 ? "" : `.${raw.slice(-digits)}`;
  const grouped = `${groupThrees(intPart)}${fracPart}`;
  return locale === "bn" ? `${toBnDigits(grouped)} ${currency}` : `${grouped} ${currency}`;
}

export function formatPoints(points: number, locale: "bn" | "en"): string {
  const grouped = groupThrees(BigInt(points).toString());
  return locale === "bn" ? toBnDigits(grouped) : grouped;
}

export function buildPresentation(input: {
  currency: string;
  status: WalletStatusView;
  totalMinor: number;
  heldMinor: number;
  usableMinor: number;
  points: number;
  isEmpty: boolean;
}): BalancePresentation {
  const money = (label: { bn: string; en: string }, amountMinor: number) => ({
    label: { ...label },
    formatted: {
      bn: formatMinor(amountMinor, input.currency, "bn"),
      en: formatMinor(amountMinor, input.currency, "en"),
    },
  });
  return {
    total: money(BALANCE_LABELS.total, input.totalMinor),
    held: money(BALANCE_LABELS.held, input.heldMinor),
    usable: money(BALANCE_LABELS.usable, input.usableMinor),
    points: {
      label: { ...BALANCE_LABELS.points },
      formatted: { bn: formatPoints(input.points, "bn"), en: formatPoints(input.points, "en") },
    },
    statusLabel: { ...STATUS_LABELS[input.status] },
    emptyLabel: input.isEmpty ? { ...BALANCE_LABELS.empty } : null,
  };
}

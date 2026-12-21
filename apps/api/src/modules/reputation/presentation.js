import { fail } from "./errors.js";

/**
 * Mobile-readable presentation of an explanation (step 63: screen
 * and API tell the same truth). Pure view model — the web/mobile
 * surface renders these rows verbatim; nothing is recomputed here,
 * so the screen cannot disagree with the API. Both locales carry
 * the same facts; only the words change.
 */
export function presentExplanation(explanation, { locale = "bn" } = {}) {
  if (!["bn", "en"].includes(locale))
    fail("INVALID_EVENT", "locale must be bn or en");
  const t = (bn, en) => (locale === "bn" ? bn : en);
  const signed = (n) => `${n > 0 ? "+" : ""}${n}`;
  return {
    locale,
    title: t("আমার সুনাম খাতা", "My reputation ledger"),
    scoreLine: explanation.isEmpty
      ? explanation.emptyNote[locale]
      : t(`মান ${explanation.score}/১০০০ · ${explanation.tierLabel.bn}`,
          `Score ${explanation.score}/1000 · ${explanation.tierLabel.en}`),
    sanctionLine: explanation.sanctionCapApplied
      ? t("নিষেধাজ্ঞা চলমান থাকায় মান ২৯৯-এ সীমাবদ্ধ।",
          "An active sanction caps the score at 299.")
      : null,
    emptyMessage: explanation.isEmpty
      ? t("এখনো কোনো ঘটনা নেই।", "No events yet.")
      : null,
    rows: explanation.rows.map((r) => ({
      eventId: r.eventId,
      date: r.createdAt.slice(0, 10),
      label: r.label[locale],
      status: r.statusLabel[locale],
      contributionText: r.status === "counted" ? signed(r.contribution) : "0",
      appealText: r.appeal.disputable ? r.appeal.guidance[locale] : null,
      systemReason: r.systemReason ?? null,
      reasonMissingText: r.reasonMissing
        ? t("এই সিদ্ধান্তের কারণ নথিভুক্ত হয়নি; আপত্তি করে জানতে চাইতে পারেন।",
            "No reason was recorded for this action; you may dispute it to ask why.")
        : null,
    })),
    appealGuidance: t(
      "ভুল ঘটনায় আপত্তি করলে সিদ্ধান্ত না হওয়া পর্যন্ত তা গণনায় থাকে না। এক ঘটনায় আপত্তি একবারই; সিদ্ধান্তের বিরুদ্ধে ৩০ দিনের মধ্যে একবার আপিল করা যায়।",
      "A disputed event does not count until decided. One dispute per event; one appeal within 30 days of the decision."),
  };
}

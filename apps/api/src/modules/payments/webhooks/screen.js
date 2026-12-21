// Admin screen model (step 118): webhook event list, event detail and
// the reprocess button. The screen says exactly what the server says:
// applied is the only success tone; held/quarantined/rejected are honest
// stuck states with a reprocess action, never dressed as success. An
// empty list is an honest empty state — no fake rows. bn+en labels both
// carried, text label (never colour-only), touch target >= 44px. Raw
// bodies and secrets never reach the screen model.
const STATUS = {
  applied: { bn: "প্রয়োগ হয়েছে", en: "Applied", tone: "success" },
  ignored: { bn: "উপেক্ষা করা হয়েছে", en: "Ignored", tone: "neutral" },
  held: { bn: "আটকে আছে", en: "Held", tone: "warning" },
  quarantined: { bn: "পর্যালোচনায় আটকানো", en: "Quarantined for review", tone: "danger" },
  settlement_pending: { bn: "মীমাংসা বাকি", en: "Settlement pending", tone: "warning" },
  rejected: { bn: "প্রত্যাখ্যান করা হয়েছে", en: "Rejected", tone: "danger" },
};
const LABELS = {
  title: { bn: "ওয়েবহুক ঘটনা", en: "Webhook events" },
  empty: { bn: "কোনো ওয়েবহুক ঘটনা আসেনি", en: "No webhook events received yet" },
  emptyHint: { bn: "সরবরাহকারীর ঘটনা এলে এখানে দেখা যাবে",
               en: "Provider events will appear here when they arrive" },
  detail: { bn: "ঘটনার বিস্তারিত", en: "Event detail" },
  reprocess: { bn: "আবার প্রক্রিয়া করুন", en: "Reprocess" },
  reprocessUnavailable: { bn: "আবার প্রক্রিয়া করা যাবে না",
                          en: "Reprocessing is not available for this event" },
};
const pick = (entry, locale) => (locale === "en" ? entry.en : entry.bn);

export function formatAmount(amountMinor, currency, locale = "bn") {
  if (amountMinor === null || amountMinor === undefined || !currency) return null;
  try {
    const fmt = new Intl.NumberFormat(locale === "en" ? "en" : "bn-BD",
      { style: "currency", currency });
    const digits = fmt.resolvedOptions().maximumFractionDigits ?? 2;
    return fmt.format(amountMinor / 10 ** digits);
  } catch { return `${currency} ${amountMinor}`; }
}

function rowFor(event, locale) {
  const s = STATUS[event.status] ?? STATUS.held;
  return { id: event.id, eventId: event.eventId, type: event.type,
    status: event.status, reason: event.reason, tone: s.tone,
    label: pick(s, locale), labels: { bn: s.bn, en: s.en },
    amount: formatAmount(event.amountMinor, event.currency, locale),
    invoiceId: event.invoiceId, deliveryCount: event.deliveryCount,
    canReprocess: event.canReprocess === true,
    receivedAt: event.receivedAt, minTouchTargetPx: 44 };
}

export function screenForEventList(events, locale = "bn") {
  const rows = (events ?? []).map((e) => rowFor(e, locale));
  return { state: rows.length ? "list" : "empty",
    title: pick(LABELS.title, locale),
    labels: { bn: LABELS.title.bn, en: LABELS.title.en },
    emptyLabel: rows.length ? null : pick(LABELS.empty, locale),
    emptyHint: rows.length ? null : pick(LABELS.emptyHint, locale),
    rows, minTouchTargetPx: 44 };
}

export function screenForEventDetail(event, locale = "bn") {
  if (!event) return { state: "empty", title: pick(LABELS.detail, locale),
    emptyLabel: pick(LABELS.empty, locale), row: null,
    reprocessButton: { visible: false, enabled: false,
      label: pick(LABELS.reprocess, locale), minTouchTargetPx: 44 } };
  const row = rowFor(event, locale);
  return { state: "detail", title: pick(LABELS.detail, locale),
    labels: { bn: LABELS.detail.bn, en: LABELS.detail.en },
    row,
    rawBodySha256: event.rawBodySha256, rawBodyBytes: event.rawBodyBytes,
    signatureValid: event.signatureValid === true,
    reprocessButton: { visible: true, enabled: row.canReprocess,
      label: pick(row.canReprocess ? LABELS.reprocess : LABELS.reprocessUnavailable, locale),
      labels: { bn: LABELS.reprocess.bn, en: LABELS.reprocess.en },
      minTouchTargetPx: 44 } };
}

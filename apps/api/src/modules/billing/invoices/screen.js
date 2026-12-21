// Invoice screen model (step 108): list / detail / status badge / PDF
// button. The screen renders exactly what the API says and never computes
// amounts itself; loading, empty and error are distinct honest states.
import { statusMessage } from "./service.js";
import { fmtMinor } from "./pdf.js";

const BADGE = {
  draft:  { state: "draft",  tone: "neutral" },
  issued: { state: "issued", tone: "warning" },
  paid:   { state: "paid",   tone: "success" },
  void:   { state: "void",   tone: "danger" },
};
export function invoiceBadge(invoice, locale = "bn") {
  const status = invoice?.status ?? "unknown";
  const badge = BADGE[status] ?? { state: "unknown", tone: "danger" };
  return { ...badge, status,
    label: statusMessage(status, locale),
    labels: { bn: statusMessage(status, "bn"), en: statusMessage(status, "en") } };
}

const TEXT = {
  title:     { bn: "চালান", en: "Invoices" },
  empty:     { bn: "এখনো কোনো চালান নেই", en: "No invoices yet" },
  loading:   { bn: "চালান আসছে…", en: "Loading invoices…" },
  error:     { bn: "চালান আনা যায়নি; আবার চেষ্টা করুন", en: "Could not load invoices; retry" },
  pay:       { bn: "পরিশোধ করুন", en: "Pay now" },
  pdf:       { bn: "PDF ডাউনলোড", en: "Download PDF" },
  subtotal:  { bn: "উপমোট", en: "Subtotal" },
  tax:       { bn: "কর", en: "Tax" },
  total:     { bn: "মোট", en: "Total" },
};
const t = (k, locale) => TEXT[k][locale === "en" ? "en" : "bn"];

export function invoiceListScreen(state, locale = "bn") {
  // state: {kind:"loading"} | {kind:"error"} | {kind:"ready", items:[...]}
  if (state?.kind === "loading")
    return { kind: "loading", title: t("title", locale), message: t("loading", locale), rows: [] };
  if (state?.kind === "error")
    return { kind: "error", title: t("title", locale), message: t("error", locale),
             canRetry: true, rows: [] };
  const items = state?.items ?? [];
  if (items.length === 0)
    return { kind: "empty", title: t("title", locale), message: t("empty", locale), rows: [] };
  return { kind: "ready", title: t("title", locale),
    rows: items.map((inv) => ({ id: inv.id, number: inv.number,
      badge: invoiceBadge(inv, locale),
      totalLabel: fmtMinor(inv.totalMinor, inv.currency),
      issuedAt: inv.issuedAt, minTouchTargetPx: 44 })) };
}

export function invoiceDetailScreen(invoice, locale = "bn") {
  if (!invoice) return { kind: "error", message: t("error", locale), canRetry: true };
  return { kind: "ready", id: invoice.id, number: invoice.number,
    badge: invoiceBadge(invoice, locale),
    lines: invoice.lines.map((l) => ({ description: l.description, quantity: l.quantity,
      unitLabel: fmtMinor(l.unitAmountMinor, invoice.currency),
      subtotalLabel: fmtMinor(l.subtotalMinor, invoice.currency),
      taxLabel: fmtMinor(l.taxMinor, invoice.currency),
      totalLabel: fmtMinor(l.totalMinor, invoice.currency) })),
    totals: [
      { label: t("subtotal", locale), value: fmtMinor(invoice.subtotalMinor, invoice.currency) },
      { label: t("tax", locale), value: fmtMinor(invoice.taxMinor, invoice.currency) },
      { label: t("total", locale), value: fmtMinor(invoice.totalMinor, invoice.currency) },
    ],
    payButton: invoice.canPay
      ? { visible: true, label: t("pay", locale), minTouchTargetPx: 44 } : { visible: false },
    pdfButton: invoice.canDownloadPdf
      ? { visible: true, label: t("pdf", locale), minTouchTargetPx: 44 } : { visible: false } };
}

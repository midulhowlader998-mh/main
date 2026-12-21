// Error screen model (steps 163-164): what every screen shows on
// failure — honest headline in the user's language, field messages
// beside their fields, a summary count, a retry action only where
// retrying can help, and the request ID for support. Long messages
// are wrapped and display-capped so a mobile layout never breaks;
// the full text stays available. Text labels, never colour-only;
// touch target >= 44px; announced to assistive tech (role=alert).
const LABELS = {
  retry: { bn: "আবার চেষ্টা করুন", en: "Try again" },
  fixFields: { bn: "চিহ্নিত ঘরগুলো ঠিক করুন", en: "Fix the marked fields" },
  requestId: { bn: "অনুরোধ-পরিচয়", en: "Request ID" },
  empty: { bn: "এখানে এখনো কিছু নেই", en: "Nothing here yet" },
  emptyGuidance: { bn: "নতুন কিছু যোগ হলে এখানে দেখা যাবে।",
    en: "New items will appear here when added." },
  offline: { bn: "সংযোগ নেই", en: "No connection" },
};
export const MAX_DISPLAY_CHARS = 160;
const pick = (entry, locale) => (locale === "en" ? entry.en : entry.bn);

export function displayText(text, max = MAX_DISPLAY_CHARS) {
  const value = String(text ?? "");
  if (value.length <= max) return { text: value, truncated: false };
  return { text: `${value.slice(0, max - 1).trimEnd()}…`, truncated: true };
}

// envelopeBody: the body from service.envelope(). The screen renders
// exactly what the server sent; it never invents a result or success.
export function screenForError(envelopeBody, locale = "bn") {
  const error = envelopeBody?.error ?? {};
  const lang = locale === "en" ? "en" : "bn";
  const other = lang === "en" ? "bn" : "en";
  const message = displayText(error.message?.[lang] || error.message?.[other] || "");
  const guidance = displayText(error.guidance?.[lang] || error.guidance?.[other] || "");
  const fields = (error.fields ?? []).map((f) => ({
    field: f.field,
    code: f.code,
    label: displayText(f.message?.[lang] ?? "").text,
    labels: { bn: f.message?.bn ?? "", en: f.message?.en ?? "" },
    placement: "beside_field",
    ariaInvalid: true,
  }));
  const summary = fields.length
    ? { count: fields.length,
        label: lang === "en"
          ? `${fields.length} field(s) need fixing`
          : `${fields.length}টি ঘর ঠিক করতে হবে`,
        labels: { bn: `${fields.length}টি ঘর ঠিক করতে হবে`,
                  en: `${fields.length} field(s) need fixing` } }
    : null;
  return {
    state: error.code === "NETWORK_UNREACHABLE" ? "offline" : "error",
    tone: "danger",
    role: "alert",
    code: error.code ?? "UNKNOWN_ERROR",
    title: error.title?.[lang] || error.title?.[other] || "",
    titles: { bn: error.title?.bn ?? "", en: error.title?.en ?? "" },
    label: message.text,
    labels: { bn: error.message?.bn ?? "", en: error.message?.en ?? "" },
    truncated: message.truncated,
    fullTextAvailable: message.truncated,
    wrap: "anywhere",
    guidance: guidance.text,
    guidances: { bn: error.guidance?.bn ?? "", en: error.guidance?.en ?? "" },
    fields,
    summary,
    // Retry only where the server said retrying can help.
    retry: error.retryable
      ? { label: pick(LABELS.retry, lang),
          labels: { bn: LABELS.retry.bn, en: LABELS.retry.en },
          ...(error.retryAfterSeconds
            ? { retryAfterSeconds: error.retryAfterSeconds } : {}) }
      : null,
    fixFieldsLabel: fields.length ? pick(LABELS.fixFields, lang) : null,
    requestId: envelopeBody?.requestId ?? null,
    requestIdLabel: pick(LABELS.requestId, lang),
    localeFallback: error.localeFallback === true,
    minTouchTargetPx: 44,
  };
}

// Honest empty state: says nothing is here, never fake content.
export function screenForEmpty(locale = "bn") {
  const lang = locale === "en" ? "en" : "bn";
  return {
    state: "empty", tone: "neutral", role: "status",
    label: pick(LABELS.empty, lang),
    labels: { bn: LABELS.empty.bn, en: LABELS.empty.en },
    guidance: pick(LABELS.emptyGuidance, lang),
    guidances: { bn: LABELS.emptyGuidance.bn, en: LABELS.emptyGuidance.en },
    fields: [], summary: null, retry: null, minTouchTargetPx: 44,
  };
}

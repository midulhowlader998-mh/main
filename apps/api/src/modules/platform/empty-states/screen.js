// EmptyState screen model (steps 363-364): what every list screen
// renders from the server payload -- exactly what the server sent,
// never invented rows. Each state is recognisable by text label, not
// colour alone; error is announced assertively (role=alert), empty
// politely (role=status), loading sets aria-busy with no fake rows.
// Next action is a real destination or a retry/clear-filter control;
// there is no fake-success button. Mobile: text wraps and is
// display-capped, touch target >= 44px.
const STATE_LABELS = {
  empty: { bn: "খালি", en: "Empty" },
  filtered_empty: { bn: "ছাঁকনিতে ফল নেই", en: "No filter results" },
  blocked: { bn: "ব্যবহার করা যাচ্ছে না", en: "Unavailable" },
  error: { bn: "ত্রুটি", en: "Error" },
  no_permission: { bn: "অনুমতি নেই", en: "No access" },
  loading: { bn: "আনা হচ্ছে", en: "Loading" },
  ready: { bn: "তথ্য আছে", en: "Has data" },
};
const ICONS = {
  empty: "inbox", filtered_empty: "filter", blocked: "pause",
  error: "alert", no_permission: "lock", loading: "spinner", ready: "list",
};
export const MAX_DISPLAY_CHARS = 160;
export function displayText(text, max = MAX_DISPLAY_CHARS) {
  const value = String(text ?? "");
  if (value.length <= max) return { text: value, truncated: false };
  return { text: `${value.slice(0, max - 1).trimEnd()}…`, truncated: true };
}

export function screenForEmptyState(payload, locale = "bn") {
  const lang = locale === "en" ? "en" : "bn";
  const other = lang === "en" ? "bn" : "en";
  const state = STATE_LABELS[payload?.state] ? payload.state : "error";
  if (state === "ready")
    return { state, renderEmptyState: false, items: null, demoData: false,
      stateLabel: STATE_LABELS.ready[lang],
      stateLabels: { ...STATE_LABELS.ready } };
  const title = displayText(payload.title?.[lang] || payload.title?.[other] || "");
  const message = displayText(payload.message?.[lang] || payload.message?.[other] || "");
  const action = payload.nextAction ?? { type: "none", href: null, label: {} };
  const actionLabel = action.label?.[lang] || action.label?.[other] || "";
  const hasAction = action.type !== "none" && Boolean(actionLabel) &&
    (action.type === "retry" || typeof action.href === "string");
  return {
    state,
    renderEmptyState: true,
    isEmpty: state === "empty" || state === "filtered_empty",
    items: [],            // the screen renders zero rows, honestly
    demoData: false,
    stateLabel: STATE_LABELS[state][lang],
    stateLabels: { ...STATE_LABELS[state] },
    heading: title.text,
    headings: { bn: payload.title?.bn ?? "", en: payload.title?.en ?? "" },
    headingLevel: 2,
    label: message.text,
    labels: { bn: payload.message?.bn ?? "", en: payload.message?.en ?? "" },
    truncated: title.truncated || message.truncated,
    fullTextAvailable: title.truncated || message.truncated,
    icon: ICONS[state],
    iconDecorative: true,           // aria-hidden; label carries meaning
    colourOnly: false,
    role: state === "error" ? "alert" : "status",
    ariaLive: state === "error" ? "assertive" : "polite",
    ariaBusy: state === "loading",
    ...(payload.localeFallback ? { localeFallback: true } : {}),
    ...(payload.requestId ? { requestId: payload.requestId } : {}),
    nextAction: hasAction ? {
      type: action.type,
      href: action.type === "retry" ? null : action.href,
      label: actionLabel,
      labels: { bn: action.label?.bn ?? "", en: action.label?.en ?? "" },
      minTouchTargetPx: 44,
    } : null,
    layout: { wraps: true, maxWidthCh: 42, mobileSafe: true },
  };
}

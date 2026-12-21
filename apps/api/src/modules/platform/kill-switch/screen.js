// Screen models (step 193): admin switch list and the honest
// disabled-feature message. Pure models — they render exactly what
// the server returned and never invent an "on". bn+en labels both
// carried, text label (never colour-only), touch target >= 44px.
// The admin's internal reason is admin-screen only; the user screen
// never carries it.
const LABELS = {
  title: { bn: "বন্ধ সুইচের তালিকা", en: "Kill switch list" },
  empty: { bn: "এখনো কোনো সুইচ নিবন্ধিত হয়নি",
    en: "No switch has been registered yet" },
  error: { bn: "সুইচের তথ্য আনা যায়নি",
    en: "Switch information could not be loaded" },
  on: { bn: "চালু", en: "On" },
  off: { bn: "বন্ধ", en: "Off" },
  globalOffWarning: {
    bn: "সতর্কতা: বন্ধ করলে সব ভাড়াটের জন্য এই সুবিধা বন্ধ হবে",
    en: "Warning: switching off disables this feature for every tenant" },
  tenantException: { bn: "ভাড়াটে ব্যতিক্রমে বন্ধ",
    en: "Off by tenant exception" },
  heldJobs: { bn: "অপেক্ষমাণ পেছনের কাজ", en: "Held background jobs" },
  disabledTitle: { bn: "সুবিধাটি সাময়িকভাবে বন্ধ",
    en: "Feature temporarily switched off" },
};

const pick = (entry, locale) => (locale === "en" ? entry.en : entry.bn);
const both = (entry) => ({ bn: entry.bn, en: entry.en });

export function screenForFlags(result, locale = "bn") {
  const flags = result?.flags ?? [];
  const headline = flags.length ? LABELS.title : LABELS.empty;
  return {
    state: flags.length ? "list" : "empty",
    label: pick(headline, locale),
    labels: both(headline),
    flagTotal: result?.flagTotal ?? flags.length,
    changeTotal: result?.changeTotal ?? 0,
    flags: flags.map((f) => {
      const state = f.enabled ? LABELS.on : LABELS.off;
      return {
        key: f.key,
        category: f.category,
        label: pick(f.label, locale),
        labels: both(f.label),
        enabled: f.enabled,
        stateLabel: pick(state, locale),
        stateLabels: both(state),
        tone: f.enabled ? "success" : "danger",
        version: f.version,
        tenantExceptionsAllowed: f.tenantExceptionsAllowed,
        tenantOverrideCount: (f.tenantOverrides ?? []).length,
        heldJobs: f.heldJobs ?? 0,
        heldJobsLabel: pick(LABELS.heldJobs, locale),
        disabledSince: f.disabledSince ?? null,
        lastReason: f.lastReason ?? null,
        lastChangedBy: f.lastChangedBy ?? null,
        // Shown before any toggle action is offered (wrong-switch
        // guard, with expectedVersion on the API side).
        warning: pick(LABELS.globalOffWarning, locale),
        warnings: both(LABELS.globalOffWarning),
      };
    }),
    minTouchTargetPx: 44,
  };
}

export function screenForEffective(result, locale = "bn") {
  const flags = result?.flags ?? [];
  return {
    state: flags.length ? "list" : "empty",
    label: pick(flags.length ? LABELS.title : LABELS.empty, locale),
    labels: both(flags.length ? LABELS.title : LABELS.empty),
    flags: flags.map((f) => ({
      key: f.key,
      label: pick(f.label, locale),
      labels: both(f.label),
      enabled: f.enabled,
      stateLabel: pick(f.enabled ? LABELS.on : LABELS.off, locale),
      version: f.version,
      message: f.message ? pick(f.message, locale) : null,
      messages: f.message ?? null,
    })),
    minTouchTargetPx: 44,
  };
}

// The user-facing disabled screen: honest, named, no internal reason,
// no fake success action.
export function screenForDisabled(decision, locale = "bn") {
  const message = decision?.message ?? {
    bn: "এই সুবিধাটি সাময়িকভাবে বন্ধ আছে — পরে আবার চেষ্টা করুন",
    en: "this feature is temporarily switched off; try again later",
  };
  return {
    state: "disabled",
    tone: "danger",
    label: pick(LABELS.disabledTitle, locale),
    labels: both(LABELS.disabledTitle),
    key: decision?.key ?? null,
    message: pick(message, locale),
    messages: both(message),
    disabledSince: decision?.disabledSince ?? null,
    minTouchTargetPx: 44,
  };
}

export function screenForError(code, locale = "bn") {
  return {
    state: "error",
    tone: "danger",
    label: pick(LABELS.error, locale),
    labels: both(LABELS.error),
    errorCode: code,
    minTouchTargetPx: 44,
  };
}

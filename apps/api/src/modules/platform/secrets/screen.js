// Screen models (step 198): admin secret-status screen (values are
// never shown) and rotation-result screen. Pure models rendering
// exactly what the server returned; bn+en labels, text state labels
// (never colour-only), touch target >= 44px, loading/empty/error
// kept distinct by the caller via screenForError / empty rows.
const LABELS = {
  statusTitle: { bn: "গোপন তথ্যের অবস্থা", en: "Secret status" },
  resultTitle: { bn: "ঘূর্ণনের ফলাফল", en: "Rotation result" },
  error: { bn: "গোপন তথ্যের অবস্থা আনা যায়নি",
    en: "Secret status could not be loaded" },
  empty: { bn: "কোনো গোপন চাবি ঘোষিত নেই",
    en: "No secrets are declared" },
  neverShown: {
    bn: "সতর্কতা: গোপন মান কখনো এই পর্দায় দেখানো হয় না",
    en: "Warning: secret values are never shown on this screen" },
  rotateAction: { bn: "ঘূর্ণন শুরু করুন", en: "Start rotation" },
  state: {
    configured: { bn: "চালু আছে", en: "Configured" },
    registered: { bn: "নিবন্ধিত, যাচাই বাকি", en: "Registered, unverified" },
    not_registered: { bn: "নিবন্ধিত হয়নি — সুবিধা আটকানো",
      en: "Not registered — feature blocked" },
    missing: { bn: "ভান্ডারে মান নেই — সুবিধা আটকানো",
      en: "No value in the vault — feature blocked" },
    vault_not_configured: { bn: "ভান্ডার চালু হয়নি",
      en: "Vault not configured" },
    vault_unavailable: { bn: "ভান্ডারে পৌঁছানো যাচ্ছে না",
      en: "Vault unavailable" },
    rotation_incomplete: { bn: "ঘূর্ণন অসম্পূর্ণ — কিছু মডিউলে পুরোনো সংস্করণ",
      en: "Rotation incomplete — some modules still on the old version" },
    degraded: { bn: "জরুরি ঘূর্ণন: পুরোনো বাতিল, কিছু মডিউল এখনো পিছিয়ে",
      en: "Emergency rotation: old revoked, some modules still behind" },
    verify_failed: { bn: "নতুন সংস্করণের যাচাই ব্যর্থ — পুরোনোটাই চলছে",
      en: "New version failed verification — old version still active" },
    rotation_unverified: { bn: "ঘূর্ণন যাচাই হয়নি — সফল ধরা হয়নি",
      en: "Rotation not verified — not counted as success" },
    completed: { bn: "ঘূর্ণন সম্পন্ন ও যাচাই পাস",
      en: "Rotation completed and verified" },
  },
  environment: {
    production: { bn: "উৎপাদন", en: "Production" },
    staging: { bn: "পরীক্ষামূলক", en: "Staging" },
    development: { bn: "উন্নয়ন", en: "Development" },
    test: { bn: "টেস্ট", en: "Test" },
  },
};

const pick = (entry, locale) => (locale === "en" ? entry.en : entry.bn);
const both = (entry) => ({ bn: entry.bn, en: entry.en });
const stateLabel = (state, locale) =>
  pick(LABELS.state[state] ?? LABELS.state.registered, locale);

export function screenForStatus(result, locale = "bn") {
  const rows = (result?.secrets ?? []).map((s) => ({
    name: s.name,
    service: s.service,
    environment: s.environment,
    environmentLabel: pick(
      LABELS.environment[s.environment] ?? LABELS.environment.test, locale),
    state: s.state,
    stateLabel: stateLabel(s.state, locale),
    currentVersion: s.currentVersion,
    lastRotatedAt: s.lastRotatedAt,
    alert: s.alert === true,
    // No value field exists here by construction.
  }));
  return {
    kind: "secret_status",
    title: pick(LABELS.statusTitle, locale),
    warning: pick(LABELS.neverShown, locale),
    empty: rows.length === 0,
    emptyLabel: rows.length === 0 ? pick(LABELS.empty, locale) : null,
    rows,
    counts: result?.counts ?? { declared: 0, configured: 0, blocked: 0 },
    actions: [{ id: "rotate", label: pick(LABELS.rotateAction, locale),
      labels: both(LABELS.rotateAction), minTouchTargetPx: 44 }],
    locale: locale === "en" ? "en" : "bn",
  };
}

export function screenForRotation(result, locale = "bn") {
  return {
    kind: "secret_rotation_result",
    title: pick(LABELS.resultTitle, locale),
    warning: pick(LABELS.neverShown, locale),
    name: result.name,
    environment: result.environment,
    environmentLabel: pick(
      LABELS.environment[result.environment] ?? LABELS.environment.test,
      locale),
    state: result.state,
    stateLabel: stateLabel(result.state, locale),
    emergency: result.emergency === true,
    newVersion: result.newVersion,
    oldVersion: result.oldVersion,
    oldRevoked: result.oldRevoked === true,
    acknowledgedConsumers: [...(result.acknowledgedConsumers ?? [])],
    pendingConsumers: [...(result.pendingConsumers ?? [])],
    alert: result.alert === true,
    rotatedAt: result.rotatedAt ?? null,
    locale: locale === "en" ? "en" : "bn",
  };
}

export function screenForError(code, locale = "bn") {
  return {
    kind: "secret_error",
    title: pick(LABELS.statusTitle, locale),
    warning: pick(LABELS.neverShown, locale),
    message: pick(LABELS.error, locale),
    code,
    locale: locale === "en" ? "en" : "bn",
  };
}

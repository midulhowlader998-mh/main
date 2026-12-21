// API-contract screens (steps 173-174): developer documentation and
// contract-test results, bn+en, mobile-first. State is words, never
// colour-only; breaking changes and blocked publishes say so in text.
// Empty and offline are honest states, never a fake success.
const L = {
  title: { bn: "API চুক্তি", en: "API contract" },
  version: { bn: "সংস্করণ", en: "Version" },
  reason: { bn: "বদলের কারণ", en: "Reason for change" },
  endpoints: { bn: "পথের তালিকা", en: "Endpoints" },
  permission: { bn: "অনুমতি", en: "Permission" },
  published: { bn: "প্রকাশিত", en: "Published" },
  draft: { bn: "খসড়া — প্রকাশিত নয়", en: "Draft — not published" },
  breaking: { bn: "ভাঙন-ধরনের বদল", en: "Breaking change" },
  results: { bn: "চুক্তি-পরীক্ষার ফলাফল", en: "Contract test results" },
  passed: { bn: "পাস", en: "Passed" },
  failed: { bn: "ব্যর্থ", en: "Failed" },
  publishBlocked: { bn: "পরীক্ষা পাস না হওয়ায় প্রকাশ আটকে আছে",
    en: "Publishing is blocked until contract tests pass" },
  empty: { bn: "এখানে এখনো কিছু নেই", en: "Nothing here yet" },
  emptyGuidance: { bn: "চুক্তি নিবন্ধিত হলে এখানে দেখা যাবে।",
    en: "Registered contracts will appear here." },
  offline: { bn: "সংযোগ নেই — ফলাফল নিশ্চিত নয়",
    en: "No connection — result not confirmed" },
};
const pick = (entry, locale) => (locale === "en" ? entry.en : entry.bn);
const base = (locale) => ({
  locale: locale === "en" ? "en" : "bn",
  labels: Object.fromEntries(Object.entries(L)
    .map(([k, v]) => [k, pick(v, locale)])),
  labelsBnEn: L,
  minTouchTargetPx: 44,
  textWrap: "anywhere",
  stateShownByTextNotColourOnly: true,
});

export function docsScreen(contract, { locale = "bn", published = false,
    diff = null } = {}) {
  if (!contract) return { ...base(locale), state: "empty",
    headline: pick(L.empty, locale), guidance: pick(L.emptyGuidance, locale),
    endpoints: [] };
  return {
    ...base(locale), state: "ready",
    headline: `${pick(L.title, locale)} ${contract.version}`,
    version: contract.version,
    reason: contract.reason,
    statusLabel: pick(published ? L.published : L.draft, locale),
    breakingLabel: diff?.breaking?.length
      ? `${pick(L.breaking, locale)}: ${diff.breaking.length}` : null,
    endpoints: contract.endpoints.map((ep) => ({
      method: ep.method, path: ep.path, permission: ep.permission,
      summary: pick(ep.summary, locale),
      summaryBnEn: ep.summary,
      requestFields: (ep.requestFields ?? []).map((f) =>
        ({ name: f.name, type: f.type, required: f.required })),
      responseFields: (ep.responseFields ?? []).map((f) =>
        ({ name: f.name, type: f.type, required: f.required })),
      errorCodes: [...ep.errorCodes],
      paginated: Boolean(ep.paginated),
    })),
  };
}

export function testResultsScreen(results, { locale = "bn",
    offline = false } = {}) {
  if (offline) return { ...base(locale), state: "offline",
    headline: pick(L.offline, locale), rows: [] };
  if (!results?.length) return { ...base(locale), state: "empty",
    headline: pick(L.empty, locale),
    guidance: pick(L.emptyGuidance, locale), rows: [] };
  const rows = results.map((r) => ({
    version: r.version, suite: r.suite,
    passed: r.passed, failed: r.failed,
    statusLabel: r.failed > 0
      ? `${pick(L.failed, locale)}: ${r.failed} — ` +
        pick(L.publishBlocked, locale)
      : `${pick(L.passed, locale)}: ${r.passed}`,
    publishable: r.failed === 0,
    runAt: r.runAt,
  }));
  return { ...base(locale), state: "ready",
    headline: pick(L.results, locale), rows,
    summary: {
      runs: rows.length,
      passing: rows.filter((r) => r.publishable).length,
      failing: rows.filter((r) => !r.publishable).length,
    } };
}

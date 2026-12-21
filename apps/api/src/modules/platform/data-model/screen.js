// Data-model screens (steps 178-179): admin data-model document and
// migration-status screen models. Honest states only: an empty
// registry says so, unknown migration state says unknown (owned by
// the migrations topic, not invented here), findings are listed with
// counts. bn+en labels, text never colour-only, touch target >= 44px,
// mobile-first rows capped so a long registry cannot break layout.
const LABELS = {
  title: { bn: "তথ্য মডেল", en: "Data model" },
  migrationTitle: { bn: "মাইগ্রেশন অবস্থা", en: "Migration status" },
  empty: { bn: "এখনো কোনো টেবিল নিবন্ধিত নেই",
    en: "No tables registered yet" },
  valid: { bn: "সব সংজ্ঞা নিয়ম মানছে", en: "All definitions pass the rules" },
  invalid: { bn: "কিছু সংজ্ঞায় সমস্যা আছে",
    en: "Some definitions have problems" },
  unknown: { bn: "অবস্থা এখনো জানা নেই — মাইগ্রেশন অংশ বাঁধা হয়নি",
    en: "Status not known yet — migrations are not wired" },
  tables: { bn: "টেবিল", en: "Tables" },
  tenantScoped: { bn: "ভাড়াটে-বাঁধা টেবিল", en: "Tenant-scoped tables" },
  appendOnly: { bn: "শুধু-যোগ টেবিল (খতিয়ান/অডিট)",
    en: "Append-only tables (ledger/audit)" },
};
const pick = (entry, locale) => (locale === "en" ? entry.en : entry.bn);
export const MAX_SCREEN_ROWS = 50;

export function screenForDataModel(summary, locale = "bn") {
  const lang = locale === "en" ? "en" : "bn";
  const tables = summary?.tables ?? [];
  if (!tables.length)
    return { state: "empty", title: pick(LABELS.title, lang),
      titles: { ...LABELS.title }, label: pick(LABELS.empty, lang),
      labels: { ...LABELS.empty }, rows: [], touchTargetPx: 44 };
  const rows = tables.slice(0, MAX_SCREEN_ROWS).map((t) => ({
    table: t.table, entity: t.entity, module: t.module, scope: t.scope,
    deleteRule: t.deleteRule,
    label: `${t.table} · ${t.scope} · ${t.deleteRule}`,
  }));
  return {
    state: summary.valid ? "ready" : "problems",
    title: pick(LABELS.title, lang), titles: { ...LABELS.title },
    label: pick(summary.valid ? LABELS.valid : LABELS.invalid, lang),
    labels: { ...(summary.valid ? LABELS.valid : LABELS.invalid) },
    problemCount: (summary.problems ?? []).length,
    counts: [
      { key: "tables", value: summary.counts?.tables ?? tables.length,
        label: pick(LABELS.tables, lang), labels: { ...LABELS.tables } },
      { key: "tenantScoped", value: summary.counts?.tenantScoped ?? 0,
        label: pick(LABELS.tenantScoped, lang),
        labels: { ...LABELS.tenantScoped } },
      { key: "appendOnly", value: summary.counts?.appendOnly ?? 0,
        label: pick(LABELS.appendOnly, lang),
        labels: { ...LABELS.appendOnly } },
    ],
    rows, truncated: tables.length > MAX_SCREEN_ROWS,
    totalRows: tables.length, touchTargetPx: 44,
    wrapAnywhere: true,
  };
}

export function screenForMigrationStatus(status, locale = "bn") {
  const lang = locale === "en" ? "en" : "bn";
  const known = status && status.state && status.state !== "unknown";
  return {
    state: known ? status.state : "unknown",
    title: pick(LABELS.migrationTitle, lang),
    titles: { ...LABELS.migrationTitle },
    label: known ? String(status.state) : pick(LABELS.unknown, lang),
    labels: known
      ? { bn: String(status.state), en: String(status.state) }
      : { ...LABELS.unknown },
    // Never claim applied/pending without a wired source.
    claimedApplied: known ? status.applied ?? null : null,
    touchTargetPx: 44,
  };
}

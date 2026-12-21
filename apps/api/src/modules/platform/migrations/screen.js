// Migration screen models (step 183): admin migration-status screen
// and release-result screen. The screen renders exactly what the
// server reported -- counts, halted scopes, backup state, next step
// -- in bn/en, text-labelled (never colour-only), >=44px targets,
// role=status/alert. Failed/blocked/halted never render as success.
const LABELS = {
  title: { bn: "মাইগ্রেশন অবস্থা", en: "Migration status" },
  resultTitle: { bn: "প্রকাশের ফলাফল", en: "Release result" },
  loading: { bn: "অবস্থা আনা হচ্ছে…", en: "Loading status…" },
  empty: { bn: "এখনো কোনো মাইগ্রেশন প্রয়োগ হয়নি",
    en: "No migration has been applied yet" },
  upToDate: { bn: "সব মাইগ্রেশন প্রয়োগ হয়েছে",
    en: "All migrations are applied" },
  applied: { bn: "মাইগ্রেশন প্রয়োগ হয়েছে", en: "Migration applied" },
  blocked: { bn: "মাইগ্রেশন আটকানো হয়েছে — কিছুই বদলায়নি",
    en: "Migration blocked — nothing was changed" },
  failed: { bn: "মাইগ্রেশন মাঝপথে থেমেছে — সফল নয়",
    en: "Migration stopped part-way — not a success" },
  halted: { bn: "একটি অংশ থামানো আছে", en: "A scope is halted" },
  error: { bn: "অবস্থা আনা যায়নি", en: "Status could not be loaded" },
  offline: { bn: "সংযোগ নেই", en: "No connection" },
  backupVerified: { bn: "ব্যাকআপ যাচাই করা আছে", en: "Backup verified" },
  backupNotVerified: { bn: "যাচাই করা ব্যাকআপ নেই",
    en: "No verified backup" },
  backupUnknown: { bn: "ব্যাকআপের অবস্থা জানা নেই",
    en: "Backup state unknown" },
  appliedCount: { bn: "প্রয়োগ হয়েছে", en: "Applied" },
  plannedCount: { bn: "পরিকল্পিত", en: "Planned" },
  haltedCount: { bn: "থামানো অংশ", en: "Halted scopes" },
};
const pick = (entry, lang) => entry[lang];
const both = (entry) => ({ bn: entry.bn, en: entry.en });

function base(lang, state, labelEntry, tone) {
  return {
    state, tone,
    role: tone === "danger" ? "alert" : "status",
    title: pick(LABELS.title, lang), titles: both(LABELS.title),
    label: pick(labelEntry, lang), labels: both(labelEntry),
    wrap: "anywhere", minTouchTargetPx: 44,
  };
}

export function screenForMigrationLoading(locale = "bn") {
  const lang = locale === "en" ? "en" : "bn";
  return { ...base(lang, "loading", LABELS.loading, "neutral"),
    counts: null, rows: [], nextStep: null };
}
export function screenForMigrationError(code, locale = "bn") {
  const lang = locale === "en" ? "en" : "bn";
  const offline = code === "NETWORK_UNREACHABLE";
  return { ...base(lang, offline ? "offline" : "error",
      offline ? LABELS.offline : LABELS.error, "danger"),
    code: code ?? "INTERNAL", counts: null, rows: [], nextStep: null };
}

// status: the object from service.status()
export function screenForMigrationStatus(status, locale = "bn") {
  const lang = locale === "en" ? "en" : "bn";
  const state = status?.state ?? "empty";
  const labelEntry = state === "halted" ? LABELS.halted
    : state === "failed" ? LABELS.failed
    : state === "blocked" ? LABELS.blocked
    : state === "empty" ? LABELS.empty : LABELS.upToDate;
  const tone = ["halted", "failed", "blocked"].includes(state)
    ? "danger" : state === "empty" ? "neutral" : "success";
  const backupEntry = status?.backup?.state === "verified"
    ? LABELS.backupVerified
    : status?.backup?.state === "not_verified"
      ? LABELS.backupNotVerified : LABELS.backupUnknown;
  return {
    ...base(lang, state, labelEntry, tone),
    backup: { state: status?.backup?.state ?? "unknown",
      label: pick(backupEntry, lang), labels: both(backupEntry),
      verifiedAt: status?.backup?.verifiedAt ?? null },
    counts: status?.counts ?? null,
    countLabels: {
      applied: both(LABELS.appliedCount),
      haltedScopes: both(LABELS.haltedCount),
    },
    rows: (status?.recentRuns ?? []).map((r) => ({
      runId: r.id, scope: r.scope, environment: r.environment,
      status: r.status, planned: r.counts.planned,
      applied: r.counts.applied, errorCode: r.errorCode,
      finishedAt: r.finishedAt,
      label: `${r.scope} · ${r.status} · ${r.counts.applied}/${r.counts.planned}`,
    })),
    halted: status?.halted ?? [],
    nextStep: status?.nextStep
      ? { label: status.nextStep[lang], labels: status.nextStep } : null,
  };
}

// run: the object from service.apply() (or a blocked/failed summary
// shaped the same way). Success styling only for applied/up-to-date.
export function screenForReleaseResult(run, locale = "bn") {
  const lang = locale === "en" ? "en" : "bn";
  const status = run?.status ?? "failed";
  const ok = status === "applied" || status === "up-to-date";
  const labelEntry = status === "applied" ? LABELS.applied
    : status === "up-to-date" ? LABELS.upToDate
    : status === "blocked" ? LABELS.blocked : LABELS.failed;
  return {
    ...base(lang, status, labelEntry, ok ? "success" : "danger"),
    title: pick(LABELS.resultTitle, lang), titles: both(LABELS.resultTitle),
    runId: run?.id ?? null, scope: run?.scope ?? null,
    environment: run?.environment ?? null,
    counts: run?.counts ?? null,
    countLabels: { planned: both(LABELS.plannedCount),
      applied: both(LABELS.appliedCount) },
    appliedNow: run?.appliedNow ?? [],
    failed: run?.failed ?? null,
    errorCode: run?.errorCode ?? null,
    partialDdlPossible: run?.partialDdlPossible === true,
    nextStep: run?.nextStep
      ? { label: run.nextStep[lang], labels: run.nextStep } : null,
  };
}

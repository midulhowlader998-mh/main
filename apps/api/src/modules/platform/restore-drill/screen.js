// Screen models (step 158): drill list screen and drill steps/result
// screen. Pure models — they render exactly what the server returned
// and never invent a pass. bn+en labels both carried, text label
// (never colour-only), touch target >= 44px.
const LABELS = {
  listTitle: { bn: "পুনরুদ্ধার মহড়া", en: "Restore drills" },
  empty: { bn: "এখনো কোনো মহড়া চালানো হয়নি",
    en: "No restore drill has been run yet" },
  detailTitle: { bn: "মহড়ার ধাপ ও ফলাফল", en: "Drill steps and result" },
  error: { bn: "মহড়ার তথ্য আনা যায়নি",
    en: "Drill information could not be loaded" },
  teardownDeleted: { bn: "মহড়ার পরিবেশ ও তথ্য মুছে ফেলা হয়েছে",
    en: "The drill environment and its data were deleted" },
  teardownFailed: { bn: "সতর্কতা: মহড়ার পরিবেশ মুছে ফেলা যায়নি",
    en: "Warning: the drill environment could not be deleted" },
  status: {
    running: { bn: "চলছে", en: "Running" },
    passed: { bn: "পাস — পুনরুদ্ধার প্রমাণিত",
      en: "Passed — restore proven" },
    failed: { bn: "ব্যর্থ — পুনরুদ্ধার প্রমাণিত হয়নি",
      en: "Failed — restore not proven" },
    incomplete: { bn: "অসম্পূর্ণ — সব যাচাই চলেনি",
      en: "Incomplete — not every check ran" },
    teardown_failed: { bn: "পরিবেশ মোছা ব্যর্থ",
      en: "Environment deletion failed" },
  },
  check: {
    environment_isolation: { bn: "আলাদা পরিবেশ", en: "Isolated environment" },
    secret_isolation: { bn: "গোপন চাবি আলাদা", en: "Secret isolation" },
    artifact_opened: { bn: "ব্যাকআপ খোলা গেছে", en: "Backup opened" },
    migration_version: { bn: "মাইগ্রেশন সংস্করণ", en: "Migration version" },
    table_counts: { bn: "টেবিলের গণনা মিলেছে", en: "Table counts match" },
    file_store: { bn: "ফাইল-ভান্ডার ফিরেছে", en: "File store restored" },
    smoke_flow: { bn: "লগইন ও মূল পর্দা চলেছে",
      en: "Login and core screens work" },
    teardown: { bn: "পরিবেশ মুছে ফেলা", en: "Environment deleted" },
  },
  checkStatus: {
    pass: { bn: "পাস", en: "Pass" },
    fail: { bn: "ব্যর্থ", en: "Fail" },
    blocked: { bn: "চলেনি", en: "Not run" },
  },
};

const pick = (entry, locale) => (locale === "en" ? entry.en : entry.bn);
const both = (entry) => ({ bn: entry.bn, en: entry.en });

function statusModel(status, locale) {
  const entry = LABELS.status[status] ?? LABELS.status.incomplete;
  return { status, statusLabel: pick(entry, locale),
    statusLabels: both(entry),
    tone: status === "passed" ? "success"
      : status === "running" ? "neutral"
      : status === "incomplete" ? "warning" : "danger" };
}

export function screenForDrillList(result, locale = "bn") {
  const drills = result?.drills ?? [];
  const headline = drills.length ? LABELS.listTitle : LABELS.empty;
  return {
    state: drills.length ? "list" : "empty",
    label: pick(headline, locale),
    labels: both(headline),
    total: result?.total ?? drills.length,
    drills: drills.map((d) => ({
      id: d.id,
      environmentId: d.environmentId,
      backupArtifactId: d.backupArtifactId,
      startedAt: d.startedAt,
      alert: Boolean(d.alert),
      ...statusModel(d.status, locale),
    })),
    minTouchTargetPx: 44,
  };
}

export function screenForDrill(drill, locale = "bn") {
  const teardownEntry = drill?.teardown?.status === "deleted"
    ? LABELS.teardownDeleted : LABELS.teardownFailed;
  return {
    state: drill?.status ?? "incomplete",
    label: pick(LABELS.detailTitle, locale),
    labels: both(LABELS.detailTitle),
    drillId: drill?.id ?? null,
    environmentId: drill?.environmentId ?? null,
    backupArtifactId: drill?.backupArtifactId ?? null,
    alert: Boolean(drill?.alert),
    ...statusModel(drill?.status, locale),
    checks: (drill?.checks ?? []).map((c) => {
      const name = LABELS.check[c.key] ?? { bn: c.key, en: c.key };
      const outcome = LABELS.checkStatus[c.status]
        ?? LABELS.checkStatus.blocked;
      return {
        key: c.key,
        label: pick(name, locale),
        labels: both(name),
        status: c.status,
        statusLabel: pick(outcome, locale),
        statusLabels: both(outcome),
        tone: c.status === "pass" ? "success"
          : c.status === "fail" ? "danger" : "warning",
        errorCode: c.errorCode ?? null,
        mismatches: c.mismatches ?? [],
      };
    }),
    teardownNotice: {
      label: pick(teardownEntry, locale),
      labels: both(teardownEntry),
      deleted: drill?.teardown?.status === "deleted",
    },
    minTouchTargetPx: 44,
  };
}

export function screenForError(code, locale = "bn") {
  return {
    state: "error",
    tone: "danger",
    label: pick(LABELS.error, locale),
    labels: both(LABELS.error),
    code,
    drills: [],
    checks: [],
    total: 0,
    minTouchTargetPx: 44,
  };
}

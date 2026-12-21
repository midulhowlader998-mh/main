// Screen models (step 188): admin migration status screen and
// rollback result screen. Pure models — they render exactly what the
// server returned and never invent a pass. bn+en labels both carried,
// text label (never colour-only), touch target >= 44px. Declared data
// loss is always shown before any execute action is offered.
const LABELS = {
  statusTitle: { bn: "মাইগ্রেশন ও ফেরতের অবস্থা",
    en: "Migration and rollback status" },
  empty: { bn: "এখনো কোনো ফেরতের পরিকল্পনা হয়নি",
    en: "No rollback plan has been made yet" },
  resultTitle: { bn: "ফেরতের ফলাফল", en: "Rollback result" },
  error: { bn: "মাইগ্রেশনের তথ্য আনা যায়নি",
    en: "Migration information could not be loaded" },
  dataLossWarning: {
    bn: "সতর্কতা: ফেরত গেলে নিচের তথ্য হারাবে",
    en: "Warning: rolling back will lose the data listed below" },
  noDataLoss: { bn: "ঘোষিত তথ্য-ক্ষতি নেই",
    en: "No declared data loss" },
  decision: {
    down_migration: { bn: "উল্টো মাইগ্রেশনে ফেরত",
      en: "Roll back with down migrations" },
    restore_from_backup: {
      bn: "উল্টানো যাবে না — ব্যাকআপ থেকে পুনরুদ্ধার",
      en: "Not reversible — restore from backup" },
  },
  planStatus: {
    planned: { bn: "পরিকল্পনা তৈরি, মহড়া বাকি",
      en: "Planned, drill pending" },
    drill_passed: { bn: "মহড়া পাস — অনুমোদন সাপেক্ষে চালানো যাবে",
      en: "Drill passed — may run with approval" },
    drill_failed: { bn: "মহড়া ব্যর্থ — আসল ফেরত আটকানো",
      en: "Drill failed — real rollback blocked" },
    executed: { bn: "ফেরত সম্পন্ন ও যাচাই পাস",
      en: "Rollback completed and verified" },
    partial_failed: {
      bn: "আংশিক ফেরত ব্যর্থ — আকার অর্ধেক অবস্থায়, সতর্কতা",
      en: "Partial rollback failed — schema is half-way, alert" },
    verification_failed: {
      bn: "ফেরতের পর যাচাই ব্যর্থ — সফল ধরা হয়নি",
      en: "Post-rollback verification failed — not counted as success" },
  },
  runStatus: {
    running: { bn: "চলছে", en: "Running" },
    succeeded: { bn: "সফল — গণনা ও মূল প্রবাহ যাচাই পাস",
      en: "Succeeded — counts and core flow verified" },
    partial_failed: { bn: "আংশিক ব্যর্থ — মাঝপথে থেমেছে",
      en: "Partially failed — stopped mid-way" },
    verification_failed: { bn: "যাচাই ব্যর্থ — সফল নয়",
      en: "Verification failed — not a success" },
  },
  classification: {
    reversible: { bn: "উল্টানো যাবে", en: "Reversible" },
    reversible_with_data_loss: { bn: "উল্টানো যাবে, তথ্য হারাবে",
      en: "Reversible, with data loss" },
    irreversible: { bn: "উল্টানো যাবে না", en: "Irreversible" },
  },
};

const pick = (entry, locale) => (locale === "en" ? entry.en : entry.bn);
const both = (entry) => ({ bn: entry.bn, en: entry.en });

function labelled(map, key, locale) {
  const entry = map[key] ?? { bn: key, en: key };
  return { label: pick(entry, locale), labels: both(entry) };
}

function lossModel(dataLoss, locale) {
  const has = (dataLoss ?? []).length > 0;
  const entry = has ? LABELS.dataLossWarning : LABELS.noDataLoss;
  return {
    hasDataLoss: has,
    warning: pick(entry, locale),
    warnings: both(entry),
    losses: (dataLoss ?? []).map((l) => ({
      version: l.version ?? null,
      target: l.target,
      certainty: l.certainty,
      rowsAtRisk: l.rowsAtRisk,
    })),
  };
}

export function screenForStatus(result, locale = "bn") {
  const plans = result?.plans ?? [];
  const headline = plans.length ? LABELS.statusTitle : LABELS.empty;
  return {
    state: plans.length ? "list" : "empty",
    label: pick(headline, locale),
    labels: both(headline),
    alert: Boolean(result?.alert),
    planTotal: result?.planTotal ?? plans.length,
    runTotal: result?.runTotal ?? (result?.runs ?? []).length,
    plans: plans.map((p) => ({
      id: p.id,
      fromVersion: p.fromVersion,
      targetVersion: p.targetVersion,
      status: p.status,
      ...labelled(LABELS.planStatus, p.status, locale),
      decision: p.decision,
      decisionLabel: pick(
        LABELS.decision[p.decision] ?? LABELS.decision.down_migration,
        locale),
      drillStatus: p.drill?.status ?? "not_run",
      ...lossModel(p.dataLoss, locale),
    })),
    minTouchTargetPx: 44,
  };
}

export function screenForPlan(plan, locale = "bn") {
  return {
    state: plan?.status ?? "planned",
    label: pick(LABELS.statusTitle, locale),
    labels: both(LABELS.statusTitle),
    planId: plan?.id ?? null,
    fromVersion: plan?.fromVersion ?? null,
    targetVersion: plan?.targetVersion ?? null,
    status: plan?.status ?? null,
    ...labelled(LABELS.planStatus, plan?.status ?? "planned", locale),
    decision: plan?.decision ?? null,
    decisionLabel: plan?.decision
      ? pick(LABELS.decision[plan.decision], locale) : null,
    steps: (plan?.steps ?? []).map((s) => ({
      version: s.version,
      classification: s.classification,
      classificationLabel: pick(
        LABELS.classification[s.classification]
          ?? LABELS.classification.irreversible, locale),
    })),
    drill: plan?.drill ? {
      status: plan.drill.status,
      environmentId: plan.drill.environmentId,
      checks: plan.drill.checks,
      mismatches: plan.drill.mismatches,
    } : null,
    ...lossModel(plan?.dataLoss, locale),
    minTouchTargetPx: 44,
  };
}

export function screenForRun(run, locale = "bn") {
  const entry = LABELS.runStatus[run?.status]
    ?? LABELS.runStatus.verification_failed;
  return {
    state: run?.status ?? "verification_failed",
    label: pick(LABELS.resultTitle, locale),
    labels: both(LABELS.resultTitle),
    runId: run?.id ?? null,
    planId: run?.planId ?? null,
    status: run?.status ?? null,
    statusLabel: pick(entry, locale),
    statusLabels: both(entry),
    tone: run?.status === "succeeded" ? "success"
      : run?.status === "running" ? "neutral" : "danger",
    alert: Boolean(run?.alert),
    completedSteps: run?.completedSteps ?? [],
    remainingSteps: run?.remainingSteps ?? [],
    guidance: run?.guidance ?? null,
    verification: run?.verification ?? null,
    ...lossModel(run?.dataLoss, locale),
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

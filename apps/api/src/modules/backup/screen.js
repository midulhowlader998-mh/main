// Screen model (step 153): backup status screen, backup list and
// verification result. The screen renders exactly what the server
// returned; stored-but-unverified is a warning, never success, and a
// missing verified backup is said out loud. bn+en labels both carried,
// text label (never colour-only), touch target >= 44px.
const L = {
  title: { bn: "ব্যাকআপ অবস্থা", en: "Backup status" },
  list: { bn: "ব্যাকআপ তালিকা", en: "Backup list" },
  run: { bn: "এখন ব্যাকআপ নিন", en: "Run backup now" },
  verify: { bn: "অখণ্ডতা যাচাই করুন", en: "Verify integrity" },
  empty: { bn: "এখনো কোনো ব্যাকআপ নেওয়া হয়নি",
    en: "No backup has been taken yet" },
  noVerified: { bn: "যাচাই করা কোনো ব্যাকআপ নেই — পুনরুদ্ধার প্রমাণিত নয়",
    en: "No verified backup — restore is not proven" },
  verifiedOk: { bn: "যাচাই করা ব্যাকআপ আছে", en: "A verified backup exists" },
  awaiting: { bn: "ব্যাকআপ রাখা হয়েছে, কিন্তু যাচাই বাকি — সফল নয়",
    en: "Backup stored but not verified — not successful yet" },
  failed: { bn: "শেষ ব্যাকআপ ব্যর্থ হয়েছে", en: "The last backup failed" },
  notConfigured: { bn: "ব্যাকআপ এখনো চালু হয়নি (উৎস/জায়গা/চাবি বাকি)",
    en: "Backup is not configured yet (source/storage/key pending)" },
  verifyPassed: { bn: "যাচাই পাস করেছে", en: "Verification passed" },
  verifyFailed: { bn: "যাচাই ব্যর্থ — এই ব্যাকআপের ওপর ভরসা করা যাবে না",
    en: "Verification failed — do not rely on this backup" },
  error: { bn: "ব্যাকআপের তথ্য আনা যায়নি",
    en: "Backup information could not be loaded" },
  status: {
    running: { bn: "চলছে", en: "Running" },
    awaiting_verification: { bn: "যাচাই বাকি", en: "Awaiting verification" },
    verified: { bn: "যাচাই করা", en: "Verified" },
    verification_failed: { bn: "যাচাই ব্যর্থ", en: "Verification failed" },
    failed: { bn: "ব্যর্থ", en: "Failed" },
    pruned: { bn: "মুছে ফেলা হয়েছে", en: "Pruned" },
  },
};

const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const both = (e, locale) => ({ label: pick(e, locale),
  labels: { bn: e.bn, en: e.en } });

export function screenForBackupList(result, locale = "bn") {
  const runs = result?.runs ?? [];
  const s = result?.summary ?? {};
  const configured = s.configured?.source && s.configured?.storage
    && s.configured?.key;
  const latest = runs[0] ?? null;
  let state, headline, tone;
  if (!configured && (s.verified ?? 0) === 0) {
    state = "not_configured"; headline = L.notConfigured; tone = "warning";
  } else if (runs.length === 0) {
    state = "empty"; headline = L.empty; tone = "warning";
  } else if (latest.status === "failed"
    || latest.status === "verification_failed") {
    state = "failed"; headline = L.failed; tone = "danger";
  } else if ((s.verified ?? 0) === 0) {
    state = "no_verified_backup";
    headline = latest.status === "awaiting_verification"
      ? L.awaiting : L.noVerified;
    tone = "warning";
  } else {
    state = "verified"; headline = L.verifiedOk; tone = "neutral";
  }
  return {
    state, tone, ...both(headline, locale),
    title: both(L.title, locale),
    listTitle: both(L.list, locale),
    actions: [
      { id: "run", ...both(L.run, locale), minTouchTargetPx: 44 },
      { id: "verify", ...both(L.verify, locale), minTouchTargetPx: 44 },
    ],
    summary: { total: s.total ?? 0, verified: s.verified ?? 0,
      awaitingVerification: s.awaitingVerification ?? 0,
      failed: s.failed ?? 0, lastVerifiedAt: s.lastVerifiedAt ?? null,
      openAlerts: s.openAlerts ?? 0 },
    rows: runs.map((r) => ({ id: r.id, status: r.status,
      statusLabel: both(L.status[r.status] ?? L.status.failed, locale),
      startedAt: r.startedAt, verifiedAt: r.verifiedAt,
      errorCode: r.errorCode,
      fileCount: r.artifact?.fileCount ?? null,
      sizeBytes: r.artifact?.sizeBytes ?? null })),
    minTouchTargetPx: 44,
  };
}

export function screenForVerification(result, locale = "bn") {
  const ok = result?.verified === true;
  const headline = ok ? L.verifyPassed : L.verifyFailed;
  return { state: ok ? "verified" : "verification_failed",
    tone: ok ? "neutral" : "danger", ...both(headline, locale),
    runId: result?.id ?? null, code: result?.code ?? null,
    statusLabel: both(L.status[result?.status] ?? L.status.failed, locale),
    minTouchTargetPx: 44 };
}

export function screenForError(code, locale = "bn") {
  return { state: "error", tone: "danger", ...both(L.error, locale),
    code, rows: [], minTouchTargetPx: 44 };
}

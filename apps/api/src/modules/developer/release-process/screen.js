// ধাপ ৭৫৩ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই। ঘোষণামূলক
// প্রকাশ জীবন্ত বলে দেখায় না, যাচাই না-হওয়া প্রমাণ-সূত্র
// যাচাই বলে দেখায় না, চার-চোখের অবস্থা স্পষ্ট থাকে।
// একটিমাত্র ভাষা-বদল, মোবাইল-প্রথম, সৎ খালি অবস্থা।
import { errorMessages } from "./errors.js";
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;")
  .replaceAll("'", "&#39;");
const L = {
  headline: { bn: "প্রকাশ প্রক্রিয়া", en: "Release process" },
  empty: { bn: "এখনো কোনো প্রকাশ-প্রার্থী নেই।",
    en: "No release candidates yet." },
  note: {
    bn: "প্রকাশ ঘোষণামূলক: কোনো সার্ভারে কোড বসানো বা সবার কাছে পৌঁছানোর দাবি এখানে নেই।",
    en: "Rollout is declarative: nothing here claims code was deployed or reached everyone." },
  evidenceUnverified: {
    bn: "প্রমাণ-সূত্র সত্যায়িত মাত্র, যাচাই-সেবা যুক্ত নয় বলে সূত্র যাচাই হয়নি।",
    en: "Evidence references are attested only; no verification service is connected, so they are unverified." },
  checklist: { bn: "যাচাই-তালিকা", en: "Release checklist" },
  fourEyes: { bn: "চার-চোখ অনুমোদন", en: "Four-eyes approval" },
  fourEyesDone: { bn: "দুজন আলাদা অনুমোদনকারী অনুমোদন করেছেন।",
    en: "Two distinct approvers have approved." },
  fourEyesPending: {
    bn: "দুজন আলাদা অনুমোদনকারীর অনুমোদন বাকি আছে।",
    en: "Approval from two distinct approvers is still pending." },
  rollback: { bn: "আগের সংস্করণে ফেরা", en: "Roll back to" },
  stage: { bn: "প্রকাশের ধাপ", en: "Rollout stage" },
  frozen: {
    bn: "নতুন লেখা বন্ধ আছে; বিরতি, থামানো, রোলব্যাক ও বাতিল তবু চলবে।",
    en: "New writes are disabled; pause, halt, rollback and cancel still work." },
  states: {
    draft: { bn: "খসড়া", en: "Draft" },
    in_review: { bn: "পর্যালোচনায়", en: "In review" },
    approved: { bn: "অনুমোদিত", en: "Approved" },
    rolling_out: { bn: "ধাপে প্রকাশ চলছে (ঘোষণামূলক)",
      en: "Rolling out in stages (declarative)" },
    paused: { bn: "প্রকাশে বিরতি", en: "Rollout paused" },
    completed: { bn: "ঘোষিত ধাপ সম্পূর্ণ",
      en: "Declared stages complete" },
    halted: { bn: "প্রকাশ থামানো", en: "Rollout halted" },
    rolled_back: { bn: "ফিরিয়ে নেওয়া হয়েছে",
      en: "Rolled back" },
    rejected: { bn: "প্রত্যাখ্যাত", en: "Rejected" },
    cancelled: { bn: "বাতিল", en: "Cancelled" },
  },
  gates: {
    automated_tests: { bn: "স্বয়ংক্রিয় পরীক্ষা",
      en: "Automated tests" },
    regression: { bn: "রিগ্রেশন", en: "Regression" },
    security_scan: { bn: "নিরাপত্তা-স্ক্যান",
      en: "Security scan" },
    license: { bn: "লাইসেন্স", en: "Licence" },
    critical_defects_zero: { bn: "গুরুতর ত্রুটি শূন্য",
      en: "Zero critical defects" },
    migration_tested: { bn: "স্থানান্তর পরীক্ষিত",
      en: "Migration tested" },
    rollback_ready: { bn: "ফেরার পথ প্রস্তুত",
      en: "Rollback ready" },
  },
  gateStates: {
    pending: { bn: "বাকি", en: "Pending" },
    passed: { bn: "পাস", en: "Passed" },
    failed: { bn: "ব্যর্থ", en: "Failed" },
  },
};
const pick = (e, loc) => (loc === "en" ? e.en : e.bn);
export function releaseProcessScreen(
  { candidates = [], role = "developer", writesFrozen = false,
    evidencePortBound = false } = {}, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    locale: loc, role, layout: "mobile-first",
    minTouchTargetPx: 44,
    languageToggle: { options: ["bn", "en"], selected: loc,
      count: 1 },
    headline: pick(L.headline, loc),
    headlines: { bn: L.headline.bn, en: L.headline.en },
    note: pick(L.note, loc),
    frozenLabel: writesFrozen ? pick(L.frozen, loc) : null,
    evidenceLabel: evidencePortBound ? null
      : pick(L.evidenceUnverified, loc),
    candidates: { total: candidates.length,
      emptyLabel: candidates.length ? null : pick(L.empty, loc),
      cards: candidates.map((r) => ({
        releaseId: r.releaseId, version: r.version,
        state: r.state,
        stateLabel: pick(L.states[r.state] ?? L.states.draft, loc),
        title: escapeHtml(loc === "en" ? r.titleEn : r.titleBn),
        titleBn: r.titleBn, titleEn: r.titleEn,
        notes: escapeHtml(loc === "en" ? r.notesEn : r.notesBn),
        notesBn: r.notesBn, notesEn: r.notesEn,
        checklistLabel: `${pick(L.checklist, loc)}: `
          + `${r.checklist.passed}/${r.checklist.total}`,
        checklist: { complete: r.checklist.complete,
          passed: r.checklist.passed, total: r.checklist.total,
          gates: r.checklist.gates.map((g) => ({
            gate: g.gate,
            gateLabel: pick(L.gates[g.gate], loc),
            status: g.status,
            statusLabel: pick(L.gateStates[g.status], loc),
            evidenceRef: g.evidenceRef,
            evidenceVerified: g.evidenceVerified,
          })) },
        fourEyesLabel: `${pick(L.fourEyes, loc)}: ${pick(
          r.fourEyes.complete ? L.fourEyesDone
            : L.fourEyesPending, loc)}`,
        fourEyesComplete: r.fourEyes.complete,
        stageLabel: r.currentPercent
          ? `${pick(L.stage, loc)}: ${r.currentPercent}%` : null,
        currentPercent: r.currentPercent, stages: [...r.stages],
        rollback: { toVersion: r.rollbackVersion,
          path: r.rollback.path,
          label: `${pick(L.rollback, loc)} ${r.rollbackVersion}` },
        live: false,
      })) },
    canCreate: role === "developer" && !writesFrozen,
    canApprove: ["reviewer", "security_reviewer", "super_admin"]
      .includes(role) && !writesFrozen,
    canRollback: true, // সার্ভারই চূড়ান্ত অনুমতি যাচাই করে
  };
}
export function releaseProcessErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const messages = errorMessages(code);
  return { locale: loc, layout: "mobile-first",
    minTouchTargetPx: 44,
    languageToggle: { options: ["bn", "en"], selected: loc,
      count: 1 },
    state: "error", code, message: pick(messages, loc), messages };
}

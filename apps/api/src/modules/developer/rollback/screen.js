// ধাপ ৫৯৩ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই। লক্ষ্য না থাকলে
// সৎ খালি, পোর্ট অসংযুক্ত থাকলে রোলব্যাক সম্ভব বলে দেখানো হয় না।
// একটিমাত্র ভাষা-বদল, মোবাইল-প্রথম, সৎ খালি অবস্থা।
import { errorMessages } from "./errors.js";
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const L = {
  headline: { bn: "রোলব্যাক", en: "Rollback" },
  noDeployment: { bn: "এখনো কোনো স্থাপন নেই।", en: "No deployments yet." },
  noHistory: { bn: "এখনো কোনো রোলব্যাকের ইতিহাস নেই।",
    en: "No rollback history yet." },
  noTarget: { bn: "ফিরে যাওয়ার মতো আগের প্রকাশিত সংস্করণ নেই।",
    en: "There is no earlier published version to roll back to." },
  portUnbound: { bn: "স্থাপন সেবা যুক্ত নয়, তাই রোলব্যাক করা যাবে না।",
    en: "The deployment service is not connected, so rollback is unavailable." },
  frozenNote: { bn: "নতুন লেখা বন্ধ থাকলেও রোলব্যাক চলবে।",
    en: "Rollback still works while new writes are disabled." },
  reasonRequired: { bn: "রোলব্যাকের কারণ বাধ্যতামূলক।",
    en: "A reason is mandatory for rollback." },
  skippedYanked: { bn: "প্রত্যাহার করা সংস্করণ এড়িয়ে যাওয়া হবে।",
    en: "Yanked versions will be skipped." },
  currentYanked: { bn: "চলমান সংস্করণ প্রত্যাহার করা হয়েছে।",
    en: "The current version has been yanked." },
  preserved: { bn: "বিষয়বস্তুর ছাপ মিলেছে।",
    en: "The content fingerprint matches." },
  states: {
    completed: { bn: "সম্পন্ন", en: "Completed" },
    failed: { bn: "ব্যর্থ", en: "Failed" },
  },
};
const pick = (e, loc) => (loc === "en" ? e.en : e.bn);
export function rollbackScreen(
  { deployment = null, preview = null, history = [],
    role = "site_owner" } = {}, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const portBound = preview ? preview.portBound : false;
  return {
    locale: loc, role, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    headline: pick(L.headline, loc),
    headlines: { bn: L.headline.bn, en: L.headline.en },
    deployment: deployment ? { siteId: deployment.siteId,
      artifactId: deployment.artifactId, kind: deployment.kind,
      currentVersion: deployment.currentVersion,
      currentFingerprint: deployment.currentFingerprint,
      previousVersion: deployment.previousVersion } : null,
    emptyLabel: deployment ? null : pick(L.noDeployment, loc),
    preview: preview ? {
      currentVersion: preview.currentVersion,
      currentState: preview.currentState,
      currentYankedLabel: preview.currentState === "yanked"
        ? pick(L.currentYanked, loc) : null,
      targetVersion: preview.targetVersion,
      targetFingerprint: preview.targetFingerprint,
      skippedYanked: [...preview.skippedYanked],
      skippedYankedLabel: preview.skippedYanked.length
        ? pick(L.skippedYanked, loc) : null,
      eligible: preview.eligible, executable: preview.executable,
      noTargetLabel: preview.eligible ? null : pick(L.noTarget, loc),
      portUnboundLabel: portBound ? null : pick(L.portUnbound, loc),
      frozenLabel: preview.writesFrozen ? pick(L.frozenNote, loc) : null,
      reasonRequiredLabel: pick(L.reasonRequired, loc),
      previewToken: preview.previewToken,
    } : null,
    history: { total: history.length,
      emptyLabel: history.length ? null : pick(L.noHistory, loc),
      cards: history.map((e) => ({ executionId: e.executionId,
        state: e.state,
        stateLabel: pick(L.states[e.state] ?? L.states.failed, loc),
        fromVersion: e.fromVersion, toVersion: e.toVersion,
        reason: escapeHtml(e.reason),
        preservedLabel: e.preserved ? pick(L.preserved, loc) : null,
        errorCode: e.errorCode })) },
    // বোতাম শুধু তখনই, যখন সার্ভার সত্যিই বদল করতে পারবে।
    canRollback: Boolean(preview?.executable)
      && (role === "site_owner" || role === "super_admin"),
  };
}
export function rollbackErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const messages = errorMessages(code);
  return { locale: loc, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    state: "error", code, message: pick(messages, loc), messages };
}

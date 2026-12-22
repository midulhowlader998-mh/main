// ধাপ ৬৯৩ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই। ঘোষণামূলক
// প্রকাশ জীবন্ত বলে দেখায় না, অজানা আপডেট-খবর অজানাই
// থাকে, বাধ্যতামূলক পতাকা স্পষ্ট দেখায়। একটিমাত্র
// ভাষা-বদল, মোবাইল-প্রথম, সৎ খালি অবস্থা।
import { errorMessages } from "./errors.js";
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;")
  .replaceAll("'", "&#39;");
const L = {
  headline: { bn: "আপডেট ব্যবস্থা", en: "Update system" },
  empty: { bn: "এখনো কোনো আপডেট রিলিজ নেই।",
    en: "No update releases yet." },
  note: {
    bn: "প্রকাশ ঘোষণামূলক: কোনো যন্ত্রে প্যাকেজ পৌঁছানো বা বসানোর দাবি এখানে নেই।",
    en: "Rollout is declarative: nothing here claims a package reached or was installed on any device." },
  mandatory: { bn: "বাধ্যতামূলক নিরাপত্তা আপডেট",
    en: "Mandatory security update" },
  breaking: { bn: "ভাঙন-পরিবর্তন", en: "Breaking change" },
  rollback: { bn: "আগের সংস্করণে ফেরা", en: "Roll back to" },
  stage: { bn: "প্রকাশের ধাপ", en: "Rollout stage" },
  frozen: {
    bn: "নতুন লেখা বন্ধ আছে; বিরতি, থামানো, রোলব্যাক ও যাচাই তবু চলবে।",
    en: "New writes are disabled; pause, halt, rollback and checks still work." },
  registryUnbound: {
    bn: "নিবন্ধন সেবা যুক্ত নয়, তাই অজানা পণ্যের আপডেটের খবর জানা যায়নি; আপডেট নেই বলে ধরা হয়নি।",
    en: "The registry service is not connected, so updates for unknown artifacts are unknown; not treated as up to date." },
  unknown: { bn: "আপডেটের খবর জানা যায়নি।",
    en: "Update availability is unknown." },
  available: { bn: "নতুন সংস্করণ আছে।",
    en: "A newer version is available." },
  notYet: { bn: "নতুন সংস্করণ আছে, তবে আপনার দলের ধাপ এখনো আসেনি।",
    en: "A newer version exists, but your cohort stage has not arrived yet." },
  upToDate: { bn: "সর্বশেষ জানা সংস্করণেই আছেন।",
    en: "You are on the latest known version." },
  halted: { bn: "এই আপডেটের প্রকাশ থামানো হয়েছে।",
    en: "Rollout of this update has been halted." },
  states: {
    draft: { bn: "খসড়া", en: "Draft" },
    approved: { bn: "অনুমোদিত", en: "Approved" },
    rolling_out: { bn: "ধাপে প্রকাশ চলছে (ঘোষণামূলক)",
      en: "Rolling out in stages (declarative)" },
    paused: { bn: "প্রকাশে বিরতি", en: "Rollout paused" },
    completed: { bn: "ঘোষিত ধাপ সম্পূর্ণ",
      en: "Declared stages complete" },
    halted: { bn: "প্রকাশ থামানো", en: "Rollout halted" },
    rolled_back: { bn: "ফিরিয়ে নেওয়া হয়েছে",
      en: "Rolled back" },
  },
  kinds: {
    mini_app: { bn: "মিনি-অ্যাপ", en: "Mini-app" },
    theme: { bn: "থিম", en: "Theme" },
    plugin: { bn: "প্লাগইন", en: "Plugin" },
    core: { bn: "মূল ব্যবস্থা", en: "Core system" },
  },
};
const pick = (e, loc) => (loc === "en" ? e.en : e.bn);
export function updateSystemScreen(
  { releases = [], availability = null, role = "developer",
    writesFrozen = false, registryBound = false } = {},
  locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  let availabilityCard = null;
  if (availability) {
    let label;
    if (!availability.known) label = pick(L.unknown, loc);
    else if (availability.reason === "rollout_halted")
      label = pick(L.halted, loc);
    else if (availability.updateAvailable
      && availability.eligible === false)
      label = pick(L.notYet, loc);
    else if (availability.updateAvailable)
      label = pick(L.available, loc);
    else label = pick(L.upToDate, loc);
    availabilityCard = { known: availability.known,
      updateAvailable: availability.updateAvailable,
      eligible: availability.eligible,
      mandatorySecurity: availability.mandatorySecurity,
      mandatoryLabel: availability.mandatorySecurity
        ? pick(L.mandatory, loc) : null,
      latestVersion: availability.latestVersion,
      currentPercent: availability.currentPercent,
      reason: availability.reason, label,
      changelog: availability.changelogBn
        ? escapeHtml(loc === "en" ? availability.changelogEn
          : availability.changelogBn) : null,
      rollback: availability.rollback
        ? { toVersion: availability.rollback.toVersion,
            label: `${pick(L.rollback, loc)} ${availability.rollback.toVersion}` }
        : null,
      live: false };
  }
  return {
    locale: loc, role, layout: "mobile-first",
    minTouchTargetPx: 44,
    languageToggle: { options: ["bn", "en"], selected: loc,
      count: 1 },
    headline: pick(L.headline, loc),
    headlines: { bn: L.headline.bn, en: L.headline.en },
    note: pick(L.note, loc),
    frozenLabel: writesFrozen ? pick(L.frozen, loc) : null,
    registryLabel: registryBound ? null
      : pick(L.registryUnbound, loc),
    availability: availabilityCard,
    releases: { total: releases.length,
      emptyLabel: releases.length ? null : pick(L.empty, loc),
      cards: releases.map((r) => ({
        releaseId: r.releaseId, kind: r.kind,
        kindLabel: pick(L.kinds[r.kind] ?? L.kinds.core, loc),
        artifactId: r.artifactId, version: r.version,
        state: r.state,
        stateLabel: pick(L.states[r.state] ?? L.states.draft, loc),
        channel: r.channel,
        mandatoryLabel: r.mandatorySecurity
          ? pick(L.mandatory, loc) : null,
        breakingLabel: r.breaking ? pick(L.breaking, loc) : null,
        stageLabel: r.currentPercent
          ? `${pick(L.stage, loc)}: ${r.currentPercent}%` : null,
        currentPercent: r.currentPercent, stages: [...r.stages],
        changelog: escapeHtml(
          loc === "en" ? r.changelogEn : r.changelogBn),
        changelogBn: r.changelogBn, changelogEn: r.changelogEn,
        rollback: { toVersion: r.rollbackVersion,
          path: r.rollback.path,
          label: `${pick(L.rollback, loc)} ${r.rollbackVersion}` },
        live: false,
      })) },
    canCreate: role === "developer" && !writesFrozen,
    canApprove: (role === "reviewer" || role === "super_admin")
      && !writesFrozen,
    canCheck: true,
    canRollback: role !== "site_owner",
  };
}
export function updateSystemErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const messages = errorMessages(code);
  return { locale: loc, layout: "mobile-first",
    minTouchTargetPx: 44,
    languageToggle: { options: ["bn", "en"], selected: loc,
      count: 1 },
    state: "error", code, message: pick(messages, loc), messages };
}

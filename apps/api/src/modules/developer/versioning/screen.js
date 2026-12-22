// ধাপ ৫৮৮ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই। সইহীন সংস্করণ
// সইহীনই দেখায়, হালনাগাদের খবর জানা না থাকলে দাবি করা হয় না।
// একটিমাত্র ভাষা-বদল, মোবাইল-প্রথম, সৎ খালি অবস্থা।
import { errorMessages } from "./errors.js";
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const L = {
  headline: { bn: "সংস্করণ", en: "Versions" },
  noVersions: { bn: "এখনো কোনো সংস্করণ নেই।", en: "No versions yet." },
  breaking: { bn: "ভাঙন-পরিবর্তন", en: "Breaking change" },
  unsigned: { bn: "সইহীন (সইয়ের সেবা যুক্ত নয়)", en: "Unsigned (signing service not connected)" },
  signed: { bn: "সই করা", en: "Signed" },
  yanked: { bn: "প্রত্যাহার করা", en: "Yanked" },
  updateUnknown: { bn: "হালনাগাদের খবর জানা যায়নি।",
    en: "Update availability is unknown." },
  updateAvailable: { bn: "নতুন সংস্করণ আছে।", en: "A newer version is available." },
  upToDate: { bn: "সর্বশেষ প্রকাশিত সংস্করণেই আছেন।",
    en: "You are on the latest published version." },
  states: {
    draft: { bn: "খসড়া", en: "Draft" },
    approved: { bn: "অনুমোদিত", en: "Approved" },
    published: { bn: "প্রকাশিত", en: "Published" },
    yanked: { bn: "প্রত্যাহার করা", en: "Yanked" },
  },
};
const pick = (e, loc) => (loc === "en" ? e.en : e.bn);
export function versioningScreen(
  { artifact = null, versions = [], update = null, role = "developer" } = {},
  locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    locale: loc, role, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    headline: pick(L.headline, loc),
    headlines: { bn: L.headline.bn, en: L.headline.en },
    artifact: artifact ? { artifactId: artifact.artifactId,
      kind: artifact.kind, name: escapeHtml(artifact.name),
      latestPublished: artifact.latestPublished } : null,
    versions: { total: versions.length,
      emptyLabel: versions.length ? null : pick(L.noVersions, loc),
      cards: versions.map((r) => ({ version: r.version, state: r.state,
        stateLabel: pick(L.states[r.state] ?? L.states.draft, loc),
        breakingLabel: r.breaking ? pick(L.breaking, loc) : null,
        signatureLabel: r.state === "published" || r.state === "yanked"
          ? pick(r.signatureState === "signed" ? L.signed : L.unsigned, loc)
          : null,
        yankReason: r.yankReason ? escapeHtml(r.yankReason) : null,
        changelog: escapeHtml(loc === "en" ? r.changelogEn : r.changelogBn),
        changelogBn: r.changelogBn, changelogEn: r.changelogEn,
        addedCapabilities: [...(r.addedCapabilities ?? [])] })) },
    // update null মানে জানা যায়নি — "হালনাগাদ নেই" বলে চালানো নয়।
    update: update === null
      ? { known: false, label: pick(L.updateUnknown, loc) }
      : { known: true, updateAvailable: Boolean(update.updateAvailable),
          latestPublished: update.latestPublished ?? null,
          label: pick(update.updateAvailable
            ? L.updateAvailable : L.upToDate, loc) },
    canDraft: role === "developer",
    canApprove: role === "reviewer" || role === "super_admin",
    canYank: role === "reviewer" || role === "super_admin"
      || role === "developer",
  };
}
export function versioningErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const messages = errorMessages(code);
  return { locale: loc, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    state: "error", code, message: pick(messages, loc), messages };
}

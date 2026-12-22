// ধাপ ৫৬৩ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই। কাঁচা চাবি/হ্যাশ
// পর্দায় নেই, শুধু উপসর্গ। একটিমাত্র ভাষা-বদল, মোবাইল-প্রথম, সৎ খালি।
import { errorMessages } from "./errors.js";
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const L = {
  headline: { bn: "ডেভেলপার SDK", en: "Developer SDK" },
  keys: { bn: "API চাবি", en: "API keys" },
  noKeys: { bn: "এখনো কোনো API চাবি নেই।", en: "No API keys yet." },
  releases: { bn: "সংস্করণের পরিবর্তন-তালিকা", en: "Release changelog" },
  noReleases: { bn: "এখনো কোনো প্রকাশিত সংস্করণ নেই।", en: "No published releases yet." },
  revoked: { bn: "বাতিল", en: "Revoked" },
  active: { bn: "সক্রিয়", en: "Active" },
  breaking: { bn: "ভাঙন-পরিবর্তন", en: "Breaking change" },
  rawOnce: { bn: "কাঁচা চাবি শুধু তৈরির উত্তরে একবার দেখানো হয়।",
    en: "The raw key is shown only once, at creation." },
};
const pick = (e, loc) => (loc === "en" ? e.en : e.bn);
export function sdkScreen({ keys = [], releases = [], role = "developer" } = {}, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    locale: loc, role, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    headline: pick(L.headline, loc), headlines: { bn: L.headline.bn, en: L.headline.en },
    rawKeyNotice: pick(L.rawOnce, loc),
    keys: { label: pick(L.keys, loc), total: keys.length,
      emptyLabel: keys.length ? null : pick(L.noKeys, loc),
      cards: keys.map((k) => ({ keyId: k.keyId, name: escapeHtml(k.name),
        prefix: k.prefix, scopes: [...(k.scopes ?? [])],
        stateLabel: pick(k.revoked ? L.revoked : L.active, loc),
        canRevoke: !k.revoked && (role === "developer" || role === "super_admin") })) },
    releases: { label: pick(L.releases, loc), total: releases.length,
      emptyLabel: releases.length ? null : pick(L.noReleases, loc),
      cards: releases.map((r) => ({ version: r.version, state: r.state,
        breakingLabel: r.breaking ? pick(L.breaking, loc) : null,
        changelog: escapeHtml(loc === "en" ? r.changelogEn : r.changelogBn),
        changelogBn: r.changelogBn, changelogEn: r.changelogEn })) },
    canDraftRelease: role === "docs_maintainer" || role === "super_admin",
    canApproveRelease: role === "reviewer" || role === "super_admin",
  };
}
export function sdkErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const messages = errorMessages(code);
  return { locale: loc, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    state: "error", code, message: pick(messages, loc), messages };
}

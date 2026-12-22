// ধাপ ৫৬৮ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই। কাঁচা চাবি/হ্যাশ
// পর্দায় নেই, শুধু উপসর্গ। একটিমাত্র ভাষা-বদল, মোবাইল-প্রথম, সৎ খালি।
import { errorMessages } from "./errors.js";
import { COMMANDS } from "./commands.js";
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const L = {
  headline: { bn: "ডেভেলপার CLI", en: "Developer CLI" },
  commands: { bn: "আদেশ", en: "Commands" },
  keys: { bn: "CLI চাবি", en: "CLI keys" },
  noKeys: { bn: "এখনো কোনো CLI চাবি নেই।", en: "No CLI keys yet." },
  projects: { bn: "প্রকল্প", en: "Projects" },
  noProjects: { bn: "এখনো কোনো প্রকল্প নেই।", en: "No projects yet." },
  packages: { bn: "প্যাকেজ", en: "Packages" },
  noPackages: { bn: "এখনো কোনো প্যাকেজ বাঁধা হয়নি।", en: "No packages built yet." },
  profiles: { bn: "কনফিগ প্রোফাইল", en: "Config profiles" },
  noProfiles: { bn: "এখনো কোনো প্রোফাইল নেই।", en: "No profiles yet." },
  revoked: { bn: "বাতিল", en: "Revoked" },
  active: { bn: "সক্রিয়", en: "Active" },
  destructive: { bn: "ধ্বংসাত্মক: নিশ্চিতকরণ লাগবে", en: "Destructive: confirmation required" },
  rawOnce: { bn: "কাঁচা চাবি শুধু তৈরির উত্তরে একবার দেখানো হয়; প্রোফাইলে গোপন তথ্য থাকে না।",
    en: "The raw key is shown only once, at creation; profiles hold no secrets." },
  portUnbound: { bn: "জমা ও পূর্বরূপের সেবা এখনো যুক্ত নয়।",
    en: "Submission and preview services are not connected yet." },
};
const pick = (e, loc) => (loc === "en" ? e.en : e.bn);
export function cliScreen({ keys = [], projects = [], packages = [], profiles = [],
  role = "developer", submissionPortBound = false, previewPortBound = false } = {},
  locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const section = (label, rows, empty, card) => ({ label: pick(label, loc),
    total: rows.length, emptyLabel: rows.length ? null : pick(empty, loc),
    cards: rows.map(card) });
  return {
    locale: loc, role, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    headline: pick(L.headline, loc), headlines: { bn: L.headline.bn, en: L.headline.en },
    rawKeyNotice: pick(L.rawOnce, loc),
    portNotice: submissionPortBound && previewPortBound ? null : pick(L.portUnbound, loc),
    commands: { label: pick(L.commands, loc), total: COMMANDS.length,
      cards: COMMANDS.map((c) => ({ name: c.name, scope: c.scope,
        destructive: c.destructive,
        destructiveLabel: c.destructive ? pick(L.destructive, loc) : null,
        summary: pick(c.summary, loc), usage: c.usage })) },
    keys: section(L.keys, keys, L.noKeys, (k) => ({ keyId: k.keyId,
      name: escapeHtml(k.name), prefix: k.prefix, scopes: [...(k.scopes ?? [])],
      stateLabel: pick(k.revoked ? L.revoked : L.active, loc),
      canRevoke: !k.revoked && (role === "developer" || role === "super_admin") })),
    projects: section(L.projects, projects, L.noProjects, (p) => ({
      projectId: p.projectId, name: escapeHtml(p.name), type: p.type })),
    packages: section(L.packages, packages, L.noPackages, (p) => ({
      packageId: p.packageId, name: escapeHtml(p.name), version: p.version,
      fileCount: p.fileCount, totalBytes: p.totalBytes })),
    profiles: section(L.profiles, profiles, L.noProfiles, (p) => ({
      name: escapeHtml(p.name), baseUrl: p.baseUrl, locale: p.locale,
      format: p.format, apiKeyEnv: p.apiKeyEnv })),
    canCreateKey: role === "developer",
    canSubmit: role === "developer" && submissionPortBound,
    canAudit: role === "reviewer" || role === "super_admin",
  };
}
export function cliErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const messages = errorMessages(code);
  return { locale: loc, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    state: "error", code, message: pick(messages, loc), messages };
}

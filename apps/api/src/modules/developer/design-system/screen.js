// ধাপ ৭০৩ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড, সৎ খালি অবস্থা। খসড়া ও
// গেট-ব্যর্থতা কর্মীদের পর্দায় স্পষ্ট; ভাড়াটে শুধু অনুমোদিত
// ব্র্যান্ড টোকেন বদলাতে পারে, বাকি নিয়ন্ত্রণ আসেই না।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "ডিজাইন ব্যবস্থা", en: "Design system" },
  empty: { bn: "এখনো কোনো প্রকাশিত ডিজাইন সংস্করণ নেই।", en: "No published design version yet." },
  light: { bn: "হালকা", en: "Light" },
  dark: { bn: "গাঢ়", en: "Dark" },
  paper: { bn: "কাগজ", en: "Paper" },
  published: { bn: "প্রকাশিত", en: "Published" },
  draft: { bn: "খসড়া", en: "Draft" },
  in_review: { bn: "পর্যালোচনায়", en: "In review" },
  approved: { bn: "অনুমোদিত", en: "Approved" },
  rejected: { bn: "প্রত্যাখ্যাত", en: "Rejected" },
  yanked: { bn: "প্রত্যাহার করা", en: "Withdrawn" },
  gateOk: { bn: "বৈপরীত্য-গেট পাস", en: "Contrast gate passed" },
  gateFail: { bn: "বৈপরীত্য-গেট ব্যর্থ; প্রকাশ হবে না", en: "Contrast gate failed; cannot publish" },
  suspended: { bn: "আপনার ব্র্যান্ড রং নতুন ভিত্তিতে বৈপরীত্য ভাঙায় স্থগিত; মূল রং চলছে।", en: "Your brand colours are suspended on the new base for contrast; default colours apply." },
  frozen: { bn: "নতুন লেখা বন্ধ আছে; প্রত্যাহার ও মূল রূপে ফেরা চলবে।", en: "New writes are disabled; withdrawal and reset still work." },
  noLogo: { bn: "লোগো নেই; নামের আদ্যক্ষর দেখানো হচ্ছে।", en: "No logo; name initials are shown." },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });

export function designSystemScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const resolved = data?.resolved ?? null;
  const role = data?.role ?? "member";
  const staff = role === "super_admin" || role === "reviewer";
  return {
    state: resolved ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    emptyLabel: resolved ? null : pick(LABELS.empty, loc),
    role, mode: data?.mode ?? "light",
    modeOptions: ["light", "dark", "paper"].map((m) => ({
      mode: m, label: pick(LABELS[m], loc),
      selected: (data?.mode ?? "light") === m })),
    version: resolved?.version ?? null,
    currentPublished: data?.currentPublished ?? null,
    displayName: escapeHtml(loc === "en"
      ? (resolved?.displayNameEn ?? resolved?.displayNameBn ?? "")
      : (resolved?.displayNameBn ?? resolved?.displayNameEn ?? "")),
    initials: resolved?.initials ?? null,
    initialsLabel: resolved && !resolved.initials
      ? null : resolved ? pick(LABELS.noLogo, loc) : null,
    overridesSuspended: resolved?.overridesSuspended ?? false,
    suspendedLabel: resolved?.overridesSuspended
      ? pick(LABELS.suspended, loc) : null,
    writesFrozen: data?.writesFrozen ?? false,
    frozenLabel: data?.writesFrozen ? pick(LABELS.frozen, loc) : null,
    tokenCards: resolved
      ? Object.entries(resolved.modeTokens).map(([name, value]) => ({
        name, value, editable: role === "tenant_admin"
          && (data?.overridableTokens ?? []).includes(name) }))
      : [],
    componentCards: resolved
      ? resolved.components.map((c) => ({
        id: c.id, type: c.type,
        name: escapeHtml(loc === "en" ? c.nameEn : c.nameBn),
        nameBn: c.nameBn, nameEn: c.nameEn,
        states: [...c.states], interactive: c.interactive,
        minTouchTargetPx: c.minTouchTargetPx }))
      : [],
    versionCards: staff
      ? (data?.versions ?? []).map((v) => ({
        version: v.version, status: v.status,
        statusLabel: pick(LABELS[v.status] ?? LABELS.draft, loc),
        name: escapeHtml(loc === "en" ? v.nameEn : v.nameBn),
        gateOk: v.gate.ok,
        gateLabel: pick(v.gate.ok ? LABELS.gateOk : LABELS.gateFail, loc),
        gateFailures: v.gate.failures.length,
        canPatch: role === "super_admin" && v.status === "draft"
          && !data?.writesFrozen,
        canSubmit: role === "super_admin" && v.status === "draft"
          && v.gate.ok && !data?.writesFrozen,
        canReview: v.status === "in_review" && !data?.writesFrozen
          && v.createdBy !== data?.actorId
          && v.submittedBy !== data?.actorId,
        canPublish: role === "super_admin" && v.status === "approved"
          && v.gate.ok && !data?.writesFrozen,
        canYank: v.status === "published" }))
      : [],
    canEditOverrides: role === "tenant_admin" && Boolean(resolved)
      && !data?.writesFrozen,
    canResetOverrides: role === "tenant_admin",
    overridableTokens: role === "tenant_admin"
      ? [...(data?.overridableTokens ?? [])] : [],
    layout: "mobile_first_cards", minTouchTargetPx: 44,
    live: false,
  };
}

export function designSystemErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, tokenCards: [],
    componentCards: [], versionCards: [],
    languageToggle: toggle(loc),
    layout: "mobile_first_cards", minTouchTargetPx: 44, live: false,
  };
}

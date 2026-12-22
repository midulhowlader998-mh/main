// ধাপ ৬৭৮ পর্দা-মডেল: সার্ভার যা ফেরত দিয়েছে ঠিক তাই দেখায়।
// বসানোর আগে ক্ষমতার বিবরণ ও কখনো-নয় তালিকা দেখা যায়, যাতে
// মালিক চোখ খুলে সম্মতি দেন; হ্যান্ডলার অসংযুক্ত থাকলে তা সৎভাবে
// চিহ্নিত; একটিমাত্র বাংলা|EN বদল, মোবাইল-প্রথম কার্ড, বানানো
// সংখ্যা নয়।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;")
  .replaceAll("'", "&#39;");
export const CAPABILITY_LABELS = Object.freeze({
  "site.read": { bn: "সাইটের তথ্য পড়তে পারবে",
    en: "Can read site information" },
  "content.read": { bn: "বিষয়বস্তু পড়তে পারবে",
    en: "Can read content" },
  "media.read": { bn: "মিডিয়া পড়তে পারবে", en: "Can read media" },
  "ui.block.render": { bn: "পৃষ্ঠায় একটি ব্লক দেখাতে পারবে",
    en: "Can render a block on the page" },
  "analytics.read.aggregate": { bn: "সমষ্টিগত পরিসংখ্যান পড়তে পারবে",
    en: "Can read aggregate analytics" },
  "storage.kv": { bn: "নিজের আলাদা জায়গায় তথ্য রাখতে পারবে",
    en: "Can store data in its own isolated space" },
  "content.write.draft": { bn: "খসড়া বিষয়বস্তু লিখতে পারবে",
    en: "Can write draft content" },
  "notify.send": { bn: "বিজ্ঞপ্তি পাঠাতে পারবে",
    en: "Can send notifications" },
});
const LABELS = {
  headline: { bn: "প্লাগইন ছাঁচ", en: "Plugin templates" },
  empty: { bn: "এখন কোনো ছাঁচ পাওয়া যাচ্ছে না।",
    en: "No templates are available yet." },
  declarativeNote: {
    bn: "ছাঁচ শুধু ঘোষণামূলক: ঘোষিত ও সম্মত ক্ষমতার ভিতরেই চলবে; সরাসরি ডেটাবেস, নেটওয়ার্ক বা সার্ভার কোডে প্রবেশ কখনোই নয়।",
    en: "Templates are declarative only: they run within declared and consented capabilities; never direct database, network or server-code access." },
  neverNote: {
    bn: "কখনো দেওয়া হয় না: ডেটাবেস, কাঁচা নেটওয়ার্ক, ফাইল, প্রসেস, গোপন তথ্য, অর্থ ও অন্য ভাড়াটের তথ্য।",
    en: "Never granted: database, raw network, files, processes, secrets, payments and other tenants' data." },
  handlerUnbound: {
    bn: "হ্যান্ডলার হোস্টে যুক্ত নয় — আহ্বান এখন চলবে না",
    en: "Handler not bound on the host — invocation cannot run yet" },
  copyHold: { bn: "মৌলিকত্ব যাচাই চলছে",
    en: "Originality check in progress" },
  frozen: { bn: "নতুন লেখা বন্ধ আছে; বন্ধ করা ও প্রত্যাহার চলবে।",
    en: "New writes are disabled; disabling and yanking still work." },
  states: {
    draft: { bn: "খসড়া", en: "Draft" },
    submitted: { bn: "পর্যালোচনার অপেক্ষায়", en: "Pending review" },
    approved: { bn: "অনুমোদিত", en: "Approved" },
    rejected: { bn: "প্রত্যাখ্যাত", en: "Rejected" },
    published: { bn: "প্রকাশিত", en: "Published" },
    yanked: { bn: "প্রত্যাহার করা", en: "Yanked" },
    enabled: { bn: "চালু", en: "Enabled" },
    disabled: { bn: "বন্ধ", en: "Disabled" },
    circuit_open: { bn: "বারবার ব্যর্থ হয়ে নিজে থেকে বন্ধ",
      en: "Auto-disabled after repeated failures" },
  },
  starter: { bn: "মৌলিক স্টার্টার", en: "Original starter" },
  declared: { bn: "ঘোষিত ক্ষমতা", en: "Declared capabilities" },
  granted: { bn: "সম্মত ক্ষমতা", en: "Consented capabilities" },
  install: { bn: "সম্মতি দিয়ে বসান", en: "Consent and install" },
  disable: { bn: "বন্ধ করুন", en: "Disable" },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const capLabel = (c, loc) => ({
  capability: c,
  label: pick(CAPABILITY_LABELS[c] ?? { bn: c, en: c }, loc),
  labelBn: CAPABILITY_LABELS[c]?.bn ?? c,
  labelEn: CAPABILITY_LABELS[c]?.en ?? c,
});

export function pluginTemplatesScreen(
  { templates = [], installations = [], writesFrozen = false } = {},
  locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const cards = templates.map((t) => {
    const current = t.versions.find(
      (v) => v.version === t.currentPublished) ?? t.versions.at(-1);
    return {
      slug: escapeHtml(t.slug), origin: t.origin,
      originLabel: t.origin === "builtin"
        ? pick(LABELS.starter, loc) : null,
      title: escapeHtml(loc === "en"
        ? (current?.titleEn ?? current?.titleBn ?? t.slug)
        : (current?.titleBn ?? current?.titleEn ?? t.slug)),
      version: current?.version ?? null,
      state: current?.state ?? null,
      stateLabel: current
        ? pick(LABELS.states[current.state] ?? LABELS.states.draft,
          loc) : null,
      copyHoldLabel: current?.copyHold
        ? pick(LABELS.copyHold, loc) : null,
      declaredLabel: pick(LABELS.declared, loc),
      capabilities: (current?.declaredCapabilities ?? [])
        .map((c) => capLabel(c, loc)),
      hooks: (current?.hooks ?? []).map((h) => ({
        hook: h.hook, handlerBound: h.handlerBound,
        handlerLabel: h.handlerBound
          ? null : pick(LABELS.handlerUnbound, loc),
      })),
      canInstall: current?.state === "published" && !writesFrozen,
      installLabel: current?.state === "published" && !writesFrozen
        ? pick(LABELS.install, loc) : null,
    };
  });
  const installationCards = installations.map((i) => ({
    id: i.id, templateSlug: escapeHtml(i.templateSlug),
    version: i.version, state: i.state,
    stateLabel: pick(
      LABELS.states[i.state] ?? LABELS.states.disabled, loc),
    grantedLabel: pick(LABELS.granted, loc),
    capabilities: i.grantedCapabilities.map((c) => capLabel(c, loc)),
    invocationCount: i.invocationCount,
    failureCount: i.failureCount,
    canDisable: i.state !== "disabled",
    disableLabel: i.state !== "disabled"
      ? pick(LABELS.disable, loc) : null,
  }));
  return {
    state: cards.length || installationCards.length
      ? "results" : "empty",
    locale: loc,
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    declarativeNote: pick(LABELS.declarativeNote, loc),
    declarativeNotes: { bn: LABELS.declarativeNote.bn,
      en: LABELS.declarativeNote.en },
    neverNote: pick(LABELS.neverNote, loc),
    neverNotes: { bn: LABELS.neverNote.bn, en: LABELS.neverNote.en },
    frozenLabel: writesFrozen ? pick(LABELS.frozen, loc) : null,
    emptyLabel: cards.length ? null : pick(LABELS.empty, loc),
    total: cards.length, cards,
    installationsTotal: installationCards.length,
    installationCards,
    layout: "mobile_first_cards", minTouchTargetPx: 44,
  };
}
export function pluginTemplatesErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return { state: "error", locale: loc, code, total: 0, cards: [],
    installationCards: [],
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    layout: "mobile_first_cards", minTouchTargetPx: 44 };
}

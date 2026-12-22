// ধাপ ৮৭৮ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড। নমুনা বিষয়বস্তু নমুনা
// বলেই চিহ্নিত; বসানোর গণনা সার্ভারের আসল গণনা; পোর্ট অসংযুক্ত
// থাকলে সৎ pending অবস্থা স্পষ্ট; সময়ের প্রতিশ্রুতি পর্দায় নেই।
const LABELS = {
  headline: { bn: "ছাঁচ ভান্ডার", en: "Template library" },
  draft: { bn: "খসড়া", en: "Draft" },
  in_review: { bn: "পর্যালোচনায়", en: "In review" },
  published: { bn: "ভান্ডারে প্রকাশিত", en: "Published in library" },
  rejected: { bn: "প্রত্যাখ্যাত", en: "Rejected" },
  suspended: { bn: "স্থগিত", en: "Suspended" },
  pending_entitlement: { bn: "অপেক্ষমাণ — অধিকার যাচাই বাকি", en: "Pending — entitlement check outstanding" },
  pending_storage: { bn: "অপেক্ষমাণ — সম্পদ যাচাই বাকি", en: "Pending — asset check outstanding" },
  pending_apply: { bn: "অপেক্ষমাণ — সাইটে বসানো যাচাই বাকি", en: "Pending — site application unverified" },
  installed: { bn: "বসানো হয়েছে — নিজের অনুলিপি", en: "Installed — your own copy" },
  entitlement_denied: { bn: "অধিকার পাওয়া যায়নি", en: "Entitlement not granted" },
  revoked: { bn: "প্রত্যাহার করা", en: "Revoked" },
  free: { bn: "বিনামূল্যে", en: "Free" },
  paid: { bn: "অধিকার লাগবে", en: "Entitlement required" },
  own_original: { bn: "নির্মাতার নিজস্ব কাজ", en: "Creator's original work" },
  licensed: { bn: "অনুমতিপত্রসহ", en: "Licensed" },
  public_domain: { bn: "উন্মুক্ত অধিকার", en: "Public domain" },
  empty: { bn: "ভান্ডারে এখনো কোনো প্রকাশিত ছাঁচ নেই।", en: "No published templates in the library yet." },
  emptyInstallations: { bn: "এখনো কোনো ছাঁচ বসানো হয়নি।", en: "No template has been installed yet." },
  library: { bn: "ছাঁচের তালিকা", en: "Templates" },
  installations: { bn: "বসানো অনুলিপি", en: "Installed copies" },
  reviewQueue: { bn: "পর্যালোচনার সারি", en: "Review queue" },
  sample: { bn: "নমুনা বিষয়বস্তু — নিজের লেখা বসান", en: "Sample content — replace with your own" },
  ownContent: { bn: "নিজের বিষয়বস্তু", en: "Your content" },
  install: { bn: "বসান", en: "Install" },
  preview: { bn: "পূর্বদর্শন", en: "Preview" },
  revoke: { bn: "প্রত্যাহার করুন", en: "Revoke" },
  upgrade: { bn: "নতুন সংস্করণে হালনাগাদ করুন", en: "Upgrade to the new version" },
  updateAvailable: { bn: "নতুন সংস্করণ প্রকাশিত; অনুলিপি নিজে থেকে বদলায়নি", en: "A new version is published; your copy has not changed by itself" },
  suspendedNote: { bn: "মূল ছাঁচ স্থগিত; আপনার অনুলিপি আপনারই আছে", en: "The original template is suspended; your copy remains yours" },
  applyPending: { bn: "অনুলিপি তৈরি; সাইটে বসানোর ব্যবস্থা সংযুক্ত নয়", en: "Copy created; site application is not connected" },
  portUnbound: { bn: "অধিকার, সম্পদ বা যাচাইয়ের কোনো ব্যবস্থা সংযুক্ত নয়; অসম্পন্ন কাজ অপেক্ষমাণ বলেই দেখানো হয়।", en: "An entitlement, storage or verification system is not connected; incomplete work is shown as pending." },
  frozen: { bn: "ছাঁচ জমা, প্রকাশ ও বসানো বন্ধ; প্রত্যাহার চলবে।", en: "Template submission, publishing and installation are disabled; revoking still works." },
  safeNote: { bn: "পর্যালোচনা ছাড়া ছাঁচ ভান্ডারে ওঠে না; ছাঁচে স্ক্রিপ্ট বা বাইরের লিংক থাকে না।", en: "No template enters the library without review; templates contain no scripts or external links." },
  installCount: { bn: "বসানো হয়েছে", en: "installations" },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });

export function templateLibraryScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const selected = data?.selected ?? null;
  const portsBound = data?.entitlementBound && data?.storageBound
    && data?.assetVerifyBound && data?.applyBound;
  const templates = data?.templates ?? [];
  const installations = data?.installations ?? [];
  return {
    state: templates.length || installations.length
      ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    role: data?.role ?? "member",
    emptyLabel: templates.length ? null : pick(LABELS.empty, loc),
    libraryLabel: pick(LABELS.library, loc),
    templateCards: templates.map((t) => ({
      templateId: t.templateId, name: t.name,
      category: t.category, siteTypes: [...t.siteTypes],
      priceTier: t.priceTier,
      priceLabel: pick(LABELS[t.priceTier] ?? LABELS.free, loc),
      licenceType: t.licenceType,
      licenceLabel: pick(LABELS[t.licenceType]
        ?? LABELS.own_original, loc),
      status: t.status,
      statusLabel: pick(LABELS[t.status] ?? LABELS.draft, loc),
      currentPublishedVersion: t.currentPublishedVersion,
      ownTemplate: t.ownTemplate,
      installCount: t.installCount,
      installCountLabel: `${t.installCount} `
        + pick(LABELS.installCount, loc),
      canPreview: t.status === "published" || t.ownTemplate
        || data?.isStaff === true,
      previewLabel: pick(LABELS.preview, loc),
      canInstall: t.status === "published"
        && data?.role === "tenant_admin"
        && !data?.writesFrozen,
      installLabel: pick(LABELS.install, loc),
    })),
    installationsLabel: pick(LABELS.installations, loc),
    emptyInstallationsLabel: installations.length
      ? null : pick(LABELS.emptyInstallations, loc),
    installationCards: installations.map((i) => ({
      installationId: i.installationId, templateId: i.templateId,
      templateName: i.templateName, version: i.version,
      siteId: i.siteId, status: i.status,
      statusLabel: pick(LABELS[i.status] ?? LABELS.installed, loc),
      pendingReason: i.pendingReason,
      sampleRemaining: i.sampleRemaining,
      sampleLabel: i.sampleRemaining > 0
        ? pick(LABELS.sample, loc) : null,
      blocks: (i.blocks ?? []).map((b) => ({
        slotKey: b.slotKey, type: b.type, heading: b.heading,
        body: b.body, isSample: b.isSample,
        contentLabel: pick(b.isSample
          ? LABELS.sample : LABELS.ownContent, loc),
      })),
      siteApplyState: i.siteApplyState,
      applyLabel: i.siteApplyState === "pending_unbound"
        ? pick(LABELS.applyPending, loc) : null,
      updateAvailable: i.updateAvailable,
      updateLabel: i.updateAvailable
        ? pick(LABELS.updateAvailable, loc) : null,
      canUpgrade: i.updateAvailable
        && data?.role === "tenant_admin" && !data?.writesFrozen,
      upgradeLabel: pick(LABELS.upgrade, loc),
      templateSuspended: i.templateSuspended,
      suspendedLabel: i.templateSuspended
        ? pick(LABELS.suspendedNote, loc) : null,
      canRevoke: i.status !== "revoked"
        && (data?.role === "tenant_admin"
          || data?.role === "super_admin"),
      revokeLabel: pick(LABELS.revoke, loc),
      selected: selected?.installationId === i.installationId,
    })),
    selectedInstallationId: selected?.installationId ?? null,
    reviewQueueLabel: data?.isStaff
      ? pick(LABELS.reviewQueue, loc) : null,
    reviewQueue: data?.isStaff
      ? (data?.reviewQueue ?? []).map((q) => ({
        templateId: q.templateId, name: q.name,
        version: q.version, blockCount: q.blockCount,
        assetCount: q.assetCount })) : [],
    safeNote: pick(LABELS.safeNote, loc),
    portsBound: !!portsBound,
    portLabel: portsBound ? null : pick(LABELS.portUnbound, loc),
    writesFrozen: data?.writesFrozen ?? false,
    frozenLabel: data?.writesFrozen ? pick(LABELS.frozen, loc) : null,
    auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44,
    live: false,
  };
}

export function templateLibraryErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code,
    templateCards: [], installationCards: [], reviewQueue: [],
    languageToggle: toggle(loc), auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44, live: false,
  };
}

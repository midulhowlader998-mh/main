// ধাপ ৯৬৩ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড (মূল্য ছক কার্ডে ভাঙে,
// টেবিলে নয়)। publish_pending-কে প্রকাশিত বলে দেখানো হয় না;
// বিলিং-যাচাই ছাড়া মূল্যের বদলে pending লেখা; শর্ত/ফি/বাতিল একই
// আকারে, ছোট অক্ষরে লুকানো নয়। গ্রাহক/প্রশংসা/ছাড়ের কার্ডই নেই।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "SaaS পণ্য পৃষ্ঠা", en: "SaaS product page" },
  draft: { bn: "খসড়া", en: "Draft" },
  publish_pending: { bn: "প্রকাশ বাকি — এখনো প্রকাশিত নয়", en: "Publish pending — not published yet" },
  published: { bn: "প্রকাশিত", en: "Published" },
  withdrawn: { bn: "প্রত্যাহার করা", en: "Withdrawn" },
  in_review: { bn: "পর্যালোচনায়", en: "In review" },
  changes_requested: { bn: "পরিবর্তন চাওয়া হয়েছে", en: "Changes requested" },
  empty: { bn: "এখনো কোনো SaaS পণ্য পৃষ্ঠা নেই।", en: "No SaaS product pages yet." },
  available: { bn: "এখন পাওয়া যাচ্ছে", en: "Available now" },
  coming_soon: { bn: "শীঘ্রই আসছে — এখনো পাওয়া যাচ্ছে না", en: "Coming soon — not available yet" },
  pricePending: { bn: "মূল্য বিলিং থেকে যাচাই বাকি (pending) — যাচাই ছাড়া মূল্য দেখানো হয় না।", en: "Price pending billing verification — no price is shown without verification." },
  priceMismatch: { bn: "সীমা বিলিংয়ের সঙ্গে মেলে না — মিল না হওয়া পর্যন্ত মূল্য দেখানো হয় না।", en: "Limits do not match billing — no price is shown until they match." },
  limits: { bn: "সীমা", en: "Limits" },
  features: { bn: "বৈশিষ্ট্য", en: "Features" },
  plans: { bn: "মূল্য-পরিকল্পনা", en: "Pricing plans" },
  faqs: { bn: "সাধারণ প্রশ্ন", en: "Frequently asked questions" },
  gettingStarted: { bn: "শুরু করার ধাপ", en: "Getting started" },
  terms: { bn: "শর্ত", en: "Terms" },
  additionalFees: { bn: "অতিরিক্ত ফি", en: "Additional fees" },
  cancellation: { bn: "বাতিলের পথ", en: "Cancellation" },
  revisions: { bn: "পরিবর্তনের ইতিহাস", en: "Change history" },
  source: { bn: "উৎস", en: "Source" },
  billingPortUnbound: { bn: "বিলিং-ব্যবস্থা সংযুক্ত নয়; মূল্য pending থাকবে, বানানো মূল্য দেখানো যাবে না।", en: "Billing is not connected; prices stay pending and no invented price may be shown." },
  publishPortUnbound: { bn: "প্রকাশ-ব্যবস্থা সংযুক্ত নয়; প্রকাশ বাকি (pending) থাকবে, প্রকাশিত বলা যাবে না।", en: "Publishing is not connected; pages stay publish-pending and must not be called published." },
  frozen: { bn: "নতুন পৃষ্ঠা, বদল ও প্রকাশ বন্ধ; প্রত্যাহার চলবে।", en: "New pages, edits and publishing are disabled; withdrawing still works." },
  unpublishedChanges: { bn: "খসড়ায় অপ্রকাশিত বদল আছে; দর্শক আগের প্রকাশিত রূপই দেখছেন।", en: "The draft has unpublished changes; viewers still see the earlier published version." },
  honestNote: { bn: "গ্রাহক ০, আয় ০, পাইলট ০ — গ্রাহক-সংখ্যা, প্রশংসা বা ছাড়ের কোনো দাবি এই পৃষ্ঠায় নেই।", en: "Customers 0, revenue 0, pilot 0 — this page makes no customer-count, testimonial or discount claim." },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });

export function saasProductPageScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const page = data?.page ?? null;
  const text = (bn, en) => escapeHtml(loc === "en" ? en : bn);
  return {
    state: page ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    role: data?.role ?? "viewer",
    emptyLabel: page ? null : pick(LABELS.empty, loc),
    pageCards: (data?.pages ?? []).map((p) => ({
      slug: p.slug,
      productName: escapeHtml(p.productName),
      headline: text(p.headlineBn, p.headlineEn),
      status: p.status,
      statusLabel: pick(LABELS[p.status] ?? LABELS.draft, loc),
      reviewStatus: p.reviewStatus,
      currentVersion: p.currentVersion,
      publishedVersion: p.publishedVersion,
      pendingVersion: p.pendingVersion,
      hasUnpublishedChanges: p.hasUnpublishedChanges,
      selected: page?.slug === p.slug,
    })),
    productName: page ? escapeHtml(page.productName) : null,
    slug: page?.slug ?? null,
    status: page?.status ?? null,
    statusLabel: page
      ? pick(LABELS[page.status] ?? LABELS.draft, loc) : null,
    reviewStatus: page?.reviewStatus ?? null,
    reviewLabel: page && page.reviewStatus !== "none"
      ? pick(LABELS[page.reviewStatus], loc) : null,
    pageHeadline: page ? text(page.headlineBn, page.headlineEn) : null,
    summary: page ? text(page.summaryBn, page.summaryEn) : null,
    featuresLabel: pick(LABELS.features, loc),
    featureCards: (page?.features ?? []).map((f) => ({
      featureId: f.featureId,
      name: text(f.nameBn, f.nameEn),
      description: text(f.descriptionBn, f.descriptionEn),
      availability: f.availability,
      availabilityLabel: pick(LABELS[f.availability], loc),
      sourceKind: f.sourceKind, sourceRef: f.sourceRef,
      sourceLabel: pick(LABELS.source, loc),
    })),
    plansLabel: pick(LABELS.plans, loc),
    // মোবাইলে মূল্য-পরিকল্পনা কার্ডে; ছক ভাঙার সুযোগ নেই।
    planCards: (page?.plans ?? []).map((p) => ({
      planId: p.planId, billingPlanRef: p.billingPlanRef,
      name: text(p.nameBn, p.nameEn),
      limits: text(p.limitsBn, p.limitsEn),
      limitsLabel: pick(LABELS.limits, loc),
      sortOrder: p.sortOrder,
      priceStatus: p.priceStatus,
      priceLabel: p.priceStatus === "verified"
        ? (loc === "en" ? p.priceLabelEn : p.priceLabelBn)
        : pick(p.priceStatus === "mismatch"
          ? LABELS.priceMismatch : LABELS.pricePending, loc),
      billingRef: p.billingRef,
    })),
    faqsLabel: pick(LABELS.faqs, loc),
    faqCards: (page?.faqs ?? []).map((q) => ({
      faqId: q.faqId,
      question: text(q.questionBn, q.questionEn),
      answer: text(q.answerBn, q.answerEn),
      sourceKind: q.sourceKind, sourceRef: q.sourceRef,
      sourceLabel: pick(LABELS.source, loc),
    })),
    gettingStartedLabel: pick(LABELS.gettingStarted, loc),
    gettingStarted: page
      ? text(page.gettingStartedBn, page.gettingStartedEn) : null,
    // শর্ত/ফি/বাতিল মূল লেখার একই আকারে — ছোট অক্ষরে লুকানো নয়।
    termsProminence: page?.termsProminence ?? "same_as_body",
    termsLabel: pick(LABELS.terms, loc),
    terms: page ? text(page.termsBn, page.termsEn) : null,
    additionalFeesLabel: pick(LABELS.additionalFees, loc),
    additionalFees: page
      ? text(page.additionalFeesBn, page.additionalFeesEn) : null,
    cancellationLabel: pick(LABELS.cancellation, loc),
    cancellation: page
      ? text(page.cancellationBn, page.cancellationEn) : null,
    revisionsLabel: pick(LABELS.revisions, loc),
    revisionCards: (data?.revisions ?? []).map((r) => ({
      seq: r.seq, version: r.version, kind: r.kind,
      authorId: r.authorId,
      changeNote: text(r.changeNoteBn, r.changeNoteEn),
    })),
    currentVersion: page?.currentVersion ?? null,
    publishedVersion: page?.publishedVersion ?? null,
    pendingVersion: page?.pendingVersion ?? null,
    unpublishedChangesLabel: page?.hasUnpublishedChanges
      ? pick(LABELS.unpublishedChanges, loc) : null,
    honestNote: pick(LABELS.honestNote, loc),
    customers: 0, revenue: 0, pilot: 0,
    billingPortBound: data?.billingPortBound ?? false,
    billingPortLabel: data?.billingPortBound
      ? null : pick(LABELS.billingPortUnbound, loc),
    publishPortBound: data?.publishPortBound ?? false,
    publishPortLabel: data?.publishPortBound
      ? null : pick(LABELS.publishPortUnbound, loc),
    writesFrozen: data?.writesFrozen ?? false,
    frozenLabel: data?.writesFrozen ? pick(LABELS.frozen, loc) : null,
    auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44,
    live: false,
  };
}

export function saasProductPageErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, pageCards: [],
    featureCards: [], planCards: [], faqCards: [], revisionCards: [],
    languageToggle: toggle(loc), auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44, live: false,
  };
}

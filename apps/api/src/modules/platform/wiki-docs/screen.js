// ধাপ ৯৩৮ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড। publish_pending-কে
// প্রকাশিত বলে দেখানো হয় না; অবদানকারী শুধু আসল ইতিহাস থেকে,
// ভাঙা সংযোগ সৎভাবে চিহ্নিত।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "উইকি ডকস", en: "Wiki Docs" },
  active: { bn: "সক্রিয়", en: "Active" },
  publish_pending: { bn: "প্রকাশ বাকি — এখনো জনসমক্ষে প্রকাশিত নয়", en: "Publish pending — not publicly published yet" },
  published: { bn: "জনসমক্ষে প্রকাশিত", en: "Publicly published" },
  withdrawn: { bn: "প্রত্যাহার করা", en: "Withdrawn" },
  pending: { bn: "প্রস্তাব পর্যালোচনার অপেক্ষায় — পৃষ্ঠা বদলায়নি", en: "Proposal awaiting review — page unchanged" },
  approved: { bn: "প্রস্তাব অনুমোদিত, নতুন সংস্করণ হয়েছে", en: "Proposal approved, new revision created" },
  rejected: { bn: "প্রস্তাব প্রত্যাখ্যাত", en: "Proposal rejected" },
  private: { bn: "গোপন স্পেস", en: "Private space" },
  members: { bn: "সদস্যদের স্পেস", en: "Members space" },
  public: { bn: "জনসমক্ষে প্রকাশের স্পেস", en: "Public space" },
  editors: { bn: "সম্পাদক সরাসরি লিখতে পারে, সদস্য প্রস্তাব দেয়", en: "Editors write directly, members propose" },
  empty: { bn: "এখনো কোনো স্পেস বা পৃষ্ঠা নেই।", en: "No spaces or pages yet." },
  broken: { bn: "ভাঙা সংযোগ", en: "Broken link" },
  publishPortUnbound: { bn: "প্রকাশ-ব্যবস্থা সংযুক্ত নয়; প্রকাশ বাকি (pending) থাকবে, প্রকাশিত বলা যাবে না।", en: "Publishing is not connected; pages stay publish-pending and must not be called published." },
  frozen: { bn: "নতুন পৃষ্ঠা, সম্পাদনা, প্রস্তাব ও প্রকাশ বন্ধ; প্রত্যাহার, ফেরানো, প্রত্যাখ্যান ও কড়া করা চলবে।", en: "New pages, edits, proposals and publishing are disabled; withdrawing, reverting, rejecting and tightening still work." },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });

export function wikiDocsScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const page = data?.page ?? null;
  return {
    state: page ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    role: data?.role ?? "member",
    emptyLabel: page ? null : pick(LABELS.empty, loc),
    spaceCards: (data?.spaces ?? []).map((s) => ({
      slug: s.slug, seq: s.seq,
      title: escapeHtml(loc === "en" ? s.titleEn : s.titleBn),
      titleBn: s.titleBn, titleEn: s.titleEn,
      visibility: s.visibility,
      visibilityLabel: pick(LABELS[s.visibility] ?? LABELS.members, loc),
      editPolicy: s.editPolicy,
      editPolicyLabel: s.editPolicy === "members"
        ? (loc === "en" ? "Members can edit directly"
          : "সদস্য সরাসরি সম্পাদনা করতে পারে")
        : pick(LABELS.editors, loc),
      pageCount: s.pageCount,
      selected: data?.space?.slug === s.slug,
    })),
    // শ্রেণিবদ্ধ তালিকা সার্ভারের ক্রমেই; জনপ্রিয়তার সাজানো নয়।
    pageCards: (data?.pages ?? []).map((p) => ({
      slug: p.slug, seq: p.seq, parentSlug: p.parentSlug,
      depth: p.depth,
      title: escapeHtml(loc === "en" ? p.titleEn : p.titleBn),
      titleBn: p.titleBn, titleEn: p.titleEn,
      status: p.status,
      statusLabel: pick(LABELS[p.status] ?? LABELS.active, loc),
      currentRevisionNo: p.currentRevisionNo,
      contributorCount: p.contributorCount,
      selected: page?.slug === p.slug,
    })),
    title: page ? escapeHtml(loc === "en"
      ? page.titleEn : page.titleBn) : null,
    slug: page?.slug ?? null,
    redirectedFrom: page?.redirectedFrom ?? null,
    status: page?.status ?? null,
    statusLabel: page
      ? pick(LABELS[page.status] ?? LABELS.active, loc) : null,
    body: page
      ? escapeHtml(loc === "en" ? page.bodyEn : page.bodyBn) : null,
    currentRevisionNo: page?.currentRevisionNo ?? null,
    contributors: page?.contributors ?? [],
    contributorCount: page?.contributorCount ?? 0,
    linkCards: (page?.links ?? []).map((l) => ({
      toSlug: l.toSlug, resolvedSlug: l.resolvedSlug,
      broken: l.broken,
      brokenLabel: l.broken ? pick(LABELS.broken, loc) : null,
    })),
    revisionCards: (data?.revisions ?? []).map((r) => ({
      revisionNo: r.revisionNo, authorId: r.authorId,
      approvedBy: r.approvedBy, source: r.source,
      sourceRevisionNo: r.sourceRevisionNo,
      changeNote: escapeHtml(r.changeNote),
    })),
    proposalCards: (data?.proposals ?? []).map((p) => ({
      proposalId: p.proposalId, status: p.status,
      statusLabel: pick(LABELS[p.status] ?? LABELS.pending, loc),
      proposerId: p.proposerId,
      baseRevisionNo: p.baseRevisionNo,
      resultRevisionNo: p.resultRevisionNo,
      changeNote: escapeHtml(p.changeNote),
    })),
    brokenLinkCards: (data?.brokenLinks ?? []).map((b) => ({
      fromSlug: b.fromSlug, toSlug: b.toSlug, reason: b.reason,
      brokenLabel: pick(LABELS.broken, loc),
    })),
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

export function wikiDocsErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, spaceCards: [],
    pageCards: [], revisionCards: [], proposalCards: [],
    languageToggle: toggle(loc), auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44, live: false,
  };
}

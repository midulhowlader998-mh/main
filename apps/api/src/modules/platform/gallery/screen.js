// ধাপ ৯০৮ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড। pending/quarantined
// ছবিকে ready বলে দেখানো হয় না, ভুয়া ছবি/লিংক বসে না —
// mediaStatus-এর সৎ লেবেলই দেখা যায়। দর্শক-সংখ্যা/প্রতিক্রিয়া
// পর্দায় নেই, ক্রম মালিকের সাজানো sortOrder অনুযায়ী।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "গ্যালারি", en: "Gallery" },
  draft: { bn: "খসড়া — দর্শক দেখে না", en: "Draft — viewers cannot see it" },
  restricted: { bn: "সীমিত — শুধু অনুমতিপ্রাপ্ত দর্শক", en: "Restricted — granted viewers only" },
  public: { bn: "প্রকাশ্য", en: "Public" },
  withdrawn: { bn: "প্রত্যাহার করা", en: "Withdrawn" },
  pending_storage: { bn: "সংরক্ষণ বাকি — ছবি এখনো দেখা যাবে না", en: "Storage pending — photo not viewable yet" },
  pending_scan: { bn: "যাচাই বাকি — ছবি এখনো দেখা যাবে না", en: "Scan pending — photo not viewable yet" },
  quarantined: { bn: "যাচাইয়ে আটকানো — ছবি দেখা যাবে না", en: "Quarantined by scan — photo not viewable" },
  ready: { bn: "প্রস্তুত", en: "Ready" },
  empty: { bn: "এখনো কোনো অ্যালবাম নেই।", en: "No albums yet." },
  emptyAlbum: { bn: "এই অ্যালবামে এখনো প্রস্তুত ছবি নেই।", en: "No ready photos in this album yet." },
  general: { bn: "সাধারণ দর্শক", en: "General audience" },
  teen: { bn: "কিশোর সুরক্ষা শ্রেণি", en: "Teen safety class" },
  child_directed: { bn: "শিশু সুরক্ষা শ্রেণি — কখনো প্রকাশ্য নয়", en: "Child safety class — never public" },
  reviewPending: { bn: "মডারেটর পর্যালোচনার অপেক্ষায় — দৃশ্যমানতা এখনো বদলায়নি", en: "Awaiting moderator review — visibility unchanged yet" },
  storagePortUnbound: { bn: "ছবি সংরক্ষণ ব্যবস্থা সংযুক্ত নয়; ছবি pending থাকবে, দেখা যাবে না।", en: "Photo storage is not connected; photos stay pending and not viewable." },
  scanPortUnbound: { bn: "ছবি যাচাই (ভাইরাস/মেটাডেটা) সংযুক্ত নয়; ছবি pending থাকবে, দেখা যাবে না।", en: "Photo scanning (virus/metadata) is not connected; photos stay pending and not viewable." },
  variantPortUnbound: { bn: "ছোট সংস্করণ তৈরি সংযুক্ত নয়; মূল ছবি দেখা যাবে, সংস্করণ pending।", en: "Thumbnail generation is not connected; the original shows, variants stay pending." },
  variantPending: { bn: "ছোট সংস্করণ বাকি — মূল ছবি দেখানো হচ্ছে", en: "Variants pending — showing the original" },
  frozen: { bn: "নতুন অ্যালবাম, ছবি ও প্রকাশ বন্ধ; প্রত্যাহার, অনুমতি বাতিল ও কড়া করা চলবে।", en: "New albums, photos and publishing are disabled; withdrawing, revoking and tightening still work." },
  credit: { bn: "কৃতিত্ব", en: "Credit" },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });

export function galleryScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const album = data?.album ?? null;
  const items = album?.items ?? [];
  return {
    state: album ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    role: data?.role ?? "member",
    emptyLabel: album ? null : pick(LABELS.empty, loc),
    // মালিকের সাজানো ক্রম সার্ভার থেকেই আসে; ফিড/র‍্যাংকিং নয়।
    albumCards: (data?.albums ?? []).map((a) => ({
      slug: a.slug, seq: a.seq,
      title: escapeHtml(loc === "en" ? a.titleEn : a.titleBn),
      titleBn: a.titleBn, titleEn: a.titleEn,
      visibility: a.visibility,
      visibilityLabel: pick(LABELS[a.visibility] ?? LABELS.draft, loc),
      audienceClass: a.audienceClass,
      audienceLabel: pick(LABELS[a.audienceClass] ?? LABELS.general, loc),
      readyItemCount: a.readyItemCount,
      selected: album?.slug === a.slug,
    })),
    title: album ? escapeHtml(loc === "en"
      ? album.titleEn : album.titleBn) : null,
    slug: album?.slug ?? null,
    visibility: album?.visibility ?? null,
    visibilityLabel: album
      ? pick(LABELS[album.visibility] ?? LABELS.draft, loc) : null,
    audienceClass: album?.audienceClass ?? null,
    audienceLabel: album
      ? pick(LABELS[album.audienceClass] ?? LABELS.general, loc) : null,
    reviewState: album?.reviewState ?? null,
    reviewLabel: album?.reviewState === "pending"
      ? pick(LABELS.reviewPending, loc) : null,
    emptyAlbumLabel: album && items.length === 0
      ? pick(LABELS.emptyAlbum, loc) : null,
    itemCards: items.map((i) => ({
      itemId: i.itemId, sortOrder: i.sortOrder,
      status: i.status,
      statusLabel: pick(LABELS[i.status] ?? LABELS.pending_storage, loc),
      caption: escapeHtml(loc === "en" ? i.captionEn : i.captionBn),
      altText: escapeHtml(loc === "en" ? i.altTextEn : i.altTextBn),
      creditLabel: pick(LABELS.credit, loc),
      creditText: escapeHtml(i.creditText),
      licenseNote: escapeHtml(i.licenseNote),
      // ভুয়া ছবি নয়: ready হলেই mediaRef, নইলে null ও সৎ লেবেল।
      mediaRef: i.mediaRef,
      mediaStatus: i.mediaStatus,
      variantStatus: i.variantStatus,
      variantLabel: i.status === "ready" && i.variantStatus !== "ready"
        ? pick(LABELS.variantPending, loc) : null,
      variants: i.variants,
    })),
    storagePortBound: data?.storagePortBound ?? false,
    storagePortLabel: data?.storagePortBound
      ? null : pick(LABELS.storagePortUnbound, loc),
    scanPortBound: data?.scanPortBound ?? false,
    scanPortLabel: data?.scanPortBound
      ? null : pick(LABELS.scanPortUnbound, loc),
    variantPortBound: data?.variantPortBound ?? false,
    variantPortLabel: data?.variantPortBound
      ? null : pick(LABELS.variantPortUnbound, loc),
    writesFrozen: data?.writesFrozen ?? false,
    frozenLabel: data?.writesFrozen ? pick(LABELS.frozen, loc) : null,
    auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44,
    live: false,
  };
}

export function galleryErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, albumCards: [],
    itemCards: [],
    languageToggle: toggle(loc), auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44, live: false,
  };
}

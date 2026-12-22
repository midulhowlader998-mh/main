// ধাপ ৯৫৩ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড। pending নিলামকে খোলা,
// pending_escrow দরকে সক্রিয়, pending পরিশোধকে paid বলে দেখানো
// হয় না। শারীরিক ও ডিজিটাল দুই ধরনের নিলামই একই তালিকায়।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "নিলাম", en: "Auctions" },
  draft: { bn: "খসড়া — দরদাতা দেখে না", en: "Draft — bidders cannot see it" },
  pending_moderation: { bn: "পর্যালোচনার অপেক্ষায় — এখনো খোলা নয়", en: "Awaiting review — not open yet" },
  open: { bn: "খোলা — দর দেওয়া যাচ্ছে", en: "Open — bidding is live" },
  closed: { bn: "বন্ধ — বিজয়ী নির্ধারিত, পরিশোধ বাকি থাকতে পারে", en: "Closed — winner decided, payment may be pending" },
  settled: { bn: "পরিশোধ নিশ্চিত — হস্তান্তর বাকি", en: "Payment confirmed — handover pending" },
  rejected: { bn: "পর্যালোচনায় প্রত্যাখ্যাত", en: "Rejected in review" },
  suspended: { bn: "স্থগিত — দর বন্ধ", en: "Suspended — bidding stopped" },
  withdrawn: { bn: "প্রত্যাহার করা", en: "Withdrawn" },
  cancelled: { bn: "বাতিল — জামানত ছাড়ার প্রক্রিয়া চলছে", en: "Cancelled — deposit release in progress" },
  physical: { bn: "শারীরিক পণ্য", en: "Physical item" },
  digital: { bn: "ডিজিটাল পণ্য", en: "Digital item" },
  new: { bn: "নতুন", en: "New" },
  used: { bn: "ব্যবহৃত", en: "Used" },
  refurbished: { bn: "সংস্কার করা", en: "Refurbished" },
  startPrice: { bn: "শুরুর দর", en: "Start price" },
  currentHighest: { bn: "সর্বোচ্চ দর", en: "Highest bid" },
  noBids: { bn: "এখনো সক্রিয় দর নেই", en: "No active bids yet" },
  reserveMet: { bn: "Reserve দর মিলেছে", en: "Reserve met" },
  reserveNotMet: { bn: "Reserve দর এখনো মেলেনি", en: "Reserve not met yet" },
  pendingEscrow: { bn: "জামানত আটক হয়নি — দর pending, সর্বোচ্চ দরে গোনা হয়নি", en: "Deposit not held — bid pending, not counted as highest" },
  held: { bn: "জামানত আটক আছে", en: "Deposit held" },
  releasePending: { bn: "জামানত ছাড় বাকি — ফেরত হয়নি", en: "Deposit release pending — not refunded yet" },
  released: { bn: "জামানত ছাড়া হয়েছে", en: "Deposit released" },
  paymentPending: { bn: "বিজয়ীর পরিশোধ বাকি — paid নয়", en: "Winner payment pending — not paid" },
  paid: { bn: "পরিশোধ নিশ্চিত", en: "Payment confirmed" },
  empty: { bn: "এখনো কোনো নিলাম নেই।", en: "No auctions yet." },
  child_directed: { bn: "শিশু সুরক্ষা শ্রেণি — দর শুধু অভিভাবকের", en: "Child safety class — guardian bids only" },
  moderationPortUnbound: { bn: "খোলা-পর্যালোচনা ব্যবস্থা সংযুক্ত নয়; নিলাম pending থাকবে, খুলবে না।", en: "Opening review is not connected; auctions stay pending and will not open." },
  escrowPortUnbound: { bn: "জামানত ব্যবস্থা সংযুক্ত নয়; দর pending থাকবে, held বলে দেখানো হবে না।", en: "Escrow is not connected; bids stay pending and are never shown as held." },
  paymentPortUnbound: { bn: "পেমেন্ট ব্যবস্থা সংযুক্ত নয়; বিজয়ীর পরিশোধ pending থাকবে, paid বলে দেখানো হবে না।", en: "Payment is not connected; winner payment stays pending and is never shown as paid." },
  frozen: { bn: "নতুন নিলাম, খোলা, দর ও পরিশোধ বন্ধ; প্রত্যাহার, বন্ধ করা, স্থগিত ও বিরোধ-পর্যালোচনা চলবে।", en: "New auctions, opening, bids and payment are disabled; withdrawing, closing, suspending and dispute review still work." },
  bidHint: { bn: "দর বাধ্যতামূলক; নিজের নিলামে নিজে দর নয়, দরদাতার পরিচয় ছদ্ম-চিহ্নে ঢাকা।", en: "Bids are binding; no bidding on your own auction, bidder identity is masked." },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });
const money = (currency, minor) =>
  `${currency} ${(minor / 100).toFixed(2)}`;

export function auctionScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const auction = data?.auction ?? null;
  const card = (a) => ({
    slug: a.slug, seq: a.seq,
    title: escapeHtml(loc === "en" ? a.titleEn : a.titleBn),
    titleBn: a.titleBn, titleEn: a.titleEn,
    status: a.status,
    statusLabel: pick(LABELS[a.status] ?? LABELS.draft, loc),
    itemKind: a.itemKind,
    kindLabel: pick(LABELS[a.itemKind] ?? LABELS.physical, loc),
    categorySlug: a.categorySlug,
    categoryName: loc === "en" ? a.categoryNameEn : a.categoryNameBn,
    audienceClass: a.audienceClass,
    audienceLabel: a.audienceClass === "child_directed"
      ? pick(LABELS.child_directed, loc) : null,
    startPriceMinor: a.startPriceMinor,
    startPriceLabel: `${pick(LABELS.startPrice, loc)}: `
      + money(a.currency, a.startPriceMinor),
    currentHighestMinor: a.currentHighestMinor,
    currentHighestLabel: a.currentHighestMinor === null
      ? pick(LABELS.noBids, loc)
      : `${pick(LABELS.currentHighest, loc)}: `
        + money(a.currency, a.currentHighestMinor),
    nextMinimumBidMinor: a.nextMinimumBidMinor,
    activeBidCount: a.activeBidCount,
    reserveMet: a.reserveMet,
    reserveLabel: a.hasReserve
      ? pick(a.reserveMet ? LABELS.reserveMet
        : LABELS.reserveNotMet, loc) : null,
    leadingBidderAlias: a.leadingBidderAlias,
    condition: a.condition,
    conditionLabel: a.condition
      ? pick(LABELS[a.condition] ?? LABELS.used, loc) : null,
    deliveryKind: a.deliveryKind, windowLabel: a.windowLabel,
    area: loc === "en" ? a.areaEn : a.areaBn,
    settlementStatus: a.settlementStatus,
    paid: a.paid === true,
    paymentLabel: a.paid ? pick(LABELS.paid, loc)
      : (String(a.settlementStatus ?? "").startsWith("pending")
        ? pick(LABELS.paymentPending, loc) : null),
    publicVisible: a.publicVisible === true,
    selected: auction?.slug === a.slug,
  });
  const bidCard = (b) => ({
    bidId: b.bidId, auctionSlug: b.auctionSlug, seq: b.seq,
    amountMinor: b.amountMinor,
    amountLabel: money(b.currency, b.amountMinor),
    depositMinor: b.depositMinor,
    depositStatus: b.depositStatus, held: b.held === true,
    depositLabel: b.status === "pending_escrow"
      ? pick(LABELS.pendingEscrow, loc)
      : pick(LABELS[b.depositStatus === "held" ? "held"
        : b.depositStatus === "released" ? "released"
        : "releasePending"], loc),
    status: b.status, bidderAlias: b.bidderAlias,
    isMine: b.isMine === true, isLeading: b.isLeading === true,
  });
  return {
    state: auction ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    role: data?.role ?? "member",
    emptyLabel: auction ? null : pick(LABELS.empty, loc),
    categories: (data?.categories ?? []).map((c) => ({
      slug: c.slug, kinds: c.kinds,
      name: loc === "en" ? c.nameEn : c.nameBn,
      nameBn: c.nameBn, nameEn: c.nameEn,
    })),
    auctionCards: (data?.auctions ?? []).map(card),
    title: auction
      ? escapeHtml(loc === "en" ? auction.titleEn : auction.titleBn)
      : null,
    slug: auction?.slug ?? null,
    status: auction?.status ?? null,
    statusLabel: auction
      ? pick(LABELS[auction.status] ?? LABELS.draft, loc) : null,
    description: auction ? escapeHtml(loc === "en"
      ? auction.descriptionEn : auction.descriptionBn) : null,
    bidCards: (data?.bids ?? []).map(bidCard),
    myBidCards: (data?.myBids ?? []).map(bidCard),
    bidHint: pick(LABELS.bidHint, loc),
    moderationPortBound: data?.moderationPortBound ?? false,
    moderationPortLabel: data?.moderationPortBound
      ? null : pick(LABELS.moderationPortUnbound, loc),
    escrowPortBound: data?.escrowPortBound ?? false,
    escrowPortLabel: data?.escrowPortBound
      ? null : pick(LABELS.escrowPortUnbound, loc),
    paymentPortBound: data?.paymentPortBound ?? false,
    paymentPortLabel: data?.paymentPortBound
      ? null : pick(LABELS.paymentPortUnbound, loc),
    writesFrozen: data?.writesFrozen ?? false,
    frozenLabel: data?.writesFrozen ? pick(LABELS.frozen, loc) : null,
    auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44,
    live: false,
  };
}
export function auctionErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, auctionCards: [],
    languageToggle: toggle(loc), auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44, live: false,
  };
}

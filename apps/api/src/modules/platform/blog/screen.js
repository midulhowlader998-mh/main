// ধাপ ৮৮৩ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড। publish_pending ও
// moderation_pending-কে প্রকাশিত/দৃশ্যমান বলে দেখানো হয় না;
// পাঠক-সংখ্যা/লাইক পর্দায় নেই, তালিকা কালানুক্রমিক।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "ব্লগ", en: "Blog" },
  draft: { bn: "খসড়া — পাঠক দেখে না", en: "Draft — readers cannot see it" },
  in_review: { bn: "পর্যালোচনায়", en: "In review" },
  changes_requested: { bn: "পরিবর্তন চাওয়া হয়েছে", en: "Changes requested" },
  publish_pending: { bn: "প্রকাশ বাকি — এখনো প্রকাশিত নয়", en: "Publish pending — not published yet" },
  published: { bn: "প্রকাশিত", en: "Published" },
  withdrawn: { bn: "প্রত্যাহার করা", en: "Withdrawn" },
  pending_moderation: { bn: "মডারেশনের অপেক্ষায় — দৃশ্যমান নয়", en: "Awaiting moderation — not visible" },
  moderation_pending: { bn: "মডারেশন যাচাই বাকি — দৃশ্যমান নয়", en: "Moderation check pending — not visible" },
  approved: { bn: "অনুমোদিত মন্তব্য", en: "Approved comment" },
  rejected: { bn: "প্রত্যাখ্যাত মন্তব্য", en: "Rejected comment" },
  spam: { bn: "স্প্যাম হিসেবে চিহ্নিত", en: "Marked as spam" },
  empty: { bn: "এখনো কোনো লেখা নেই।", en: "No posts yet." },
  general: { bn: "সাধারণ দর্শক", en: "General audience" },
  teen: { bn: "কিশোর সুরক্ষা শ্রেণি", en: "Teen safety class" },
  child_directed: { bn: "শিশু-নির্দেশিত সুরক্ষা শ্রেণি — মন্তব্য নেই", en: "Child-directed safety class — no comments" },
  adult_only: { bn: "শুধু প্রাপ্তবয়স্ক", en: "Adults only" },
  publishPortUnbound: { bn: "প্রকাশ-ব্যবস্থা সংযুক্ত নয়; প্রকাশ বাকি (pending) থাকবে, প্রকাশিত বলা যাবে না।", en: "Publishing is not connected; posts stay publish-pending and must not be called published." },
  moderationPortUnbound: { bn: "মন্তব্য-মডারেশন যাচাই সংযুক্ত নয়; অনুমোদিত মন্তব্যও যাচাই বাকি (pending) থাকবে, দৃশ্যমান নয়।", en: "Comment moderation checking is not connected; approved comments stay moderation-pending and not visible." },
  entitlementPortUnbound: { bn: "অধিকার-যাচাই সংযুক্ত নয়; সীমাবদ্ধ লেখা আটকে (pending) থাকবে।", en: "Entitlement checking is not connected; restricted posts stay withheld (pending)." },
  subscriptionPending: { bn: "সাবস্ক্রিপশন নথিভুক্ত; বিজ্ঞপ্তি পাঠানো এখনো যুক্ত নয় (pending)।", en: "Subscription recorded; notification delivery is not connected yet (pending)." },
  frozen: { bn: "নতুন লেখা, প্রকাশ ও মন্তব্য বন্ধ; প্রত্যাহার, প্রত্যাখ্যান ও কড়া করা চলবে।", en: "New posts, publishing and comments are disabled; withdrawing, rejecting and tightening still work." },
  withheld: { bn: "মূল লেখা আটকানো — অধিকার যাচাই বাকি", en: "Body withheld — entitlement check pending" },
  commentsDisabled: { bn: "এই লেখায় মন্তব্য বন্ধ।", en: "Comments are disabled on this post." },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });

export function blogScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const post = data?.post ?? null;
  return {
    state: post ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    role: data?.role ?? "member",
    emptyLabel: post ? null : pick(LABELS.empty, loc),
    // কালানুক্রমিক ক্রম সার্ভার থেকেই আসে; জনপ্রিয়তার সাজানো নয়।
    postCards: (data?.posts ?? []).map((p) => ({
      slug: p.slug, seq: p.seq,
      title: escapeHtml(loc === "en" ? p.titleEn : p.titleBn),
      titleBn: p.titleBn, titleEn: p.titleEn,
      excerpt: escapeHtml(loc === "en"
        ? (p.excerptEn ?? "") : (p.excerptBn ?? "")),
      status: p.status,
      statusLabel: pick(LABELS[p.status] ?? LABELS.draft, loc),
      audienceClass: p.audienceClass,
      audienceLabel: pick(LABELS[p.audienceClass] ?? LABELS.general, loc),
      accessClass: p.accessClass,
      authorDisplayName: loc === "en"
        ? p.authorDisplayNameEn : p.authorDisplayNameBn,
      approvedCommentCount: p.approvedCommentCount,
      selected: post?.slug === p.slug,
    })),
    title: post ? escapeHtml(loc === "en"
      ? post.titleEn : post.titleBn) : null,
    slug: post?.slug ?? null,
    status: post?.status ?? null,
    statusLabel: post
      ? pick(LABELS[post.status] ?? LABELS.draft, loc) : null,
    audienceClass: post?.audienceClass ?? null,
    audienceLabel: post
      ? pick(LABELS[post.audienceClass] ?? LABELS.general, loc) : null,
    accessClass: post?.accessClass ?? null,
    body: post && !post.bodyWithheld
      ? escapeHtml(loc === "en" ? post.bodyEn : post.bodyBn) : null,
    bodyWithheld: post?.bodyWithheld ?? false,
    withheldLabel: post?.bodyWithheld
      ? pick(LABELS.withheld, loc) : null,
    commentsEnabled: post?.commentsEnabled ?? false,
    commentsDisabledLabel: post && !post.commentsEnabled
      ? pick(LABELS.commentsDisabled, loc) : null,
    commentCards: (data?.comments ?? []).map((c) => ({
      commentId: c.commentId, status: c.status,
      statusLabel: pick(LABELS[c.status] ?? LABELS.pending_moderation,
        loc),
      body: c.body === null ? null : escapeHtml(c.body),
      visible: c.visible,
    })),
    subscriptionStatus: data?.subscription?.status ?? "none",
    subscriptionLabel: data?.subscription?.status === "active"
      ? pick(LABELS.subscriptionPending, loc) : null,
    publishPortBound: data?.publishPortBound ?? false,
    publishPortLabel: data?.publishPortBound
      ? null : pick(LABELS.publishPortUnbound, loc),
    moderationPortBound: data?.moderationPortBound ?? false,
    moderationPortLabel: data?.moderationPortBound
      ? null : pick(LABELS.moderationPortUnbound, loc),
    entitlementPortBound: data?.entitlementPortBound ?? false,
    entitlementPortLabel: data?.entitlementPortBound
      ? null : pick(LABELS.entitlementPortUnbound, loc),
    writesFrozen: data?.writesFrozen ?? false,
    frozenLabel: data?.writesFrozen ? pick(LABELS.frozen, loc) : null,
    auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44,
    live: false,
  };
}

export function blogErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, postCards: [],
    commentCards: [],
    languageToggle: toggle(loc), auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44, live: false,
  };
}

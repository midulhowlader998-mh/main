import { ERROR_TEXT } from "./errors.js";

/**
 * Screen models (step 458): editor list / public cards / detail, mobile
 * single-column cards, bn/en. Pure functions over service views — they
 * add no data, so nothing hidden from the screen can leak through them.
 * No contact field, raw file ref or earnings figure exists to show.
 */
const TEXT = {
  bn: {
    editorTitle: "আমার পোর্টফোলিও", publicTitle: "পোর্টফোলিও", detailTitle: "কাজের নমুনা",
    empty: "এখনো কোনো নমুনা নেই।", emptyPublic: "প্রকাশিত কোনো নমুনা নেই।",
    verifiedBadge: "প্ল্যাটফর্মে সম্পন্ন কাজ — যাচাই করা",
    selfDeclared: "স্ব-ঘোষিত নমুনা — প্ল্যাটফর্মে যাচাই হয়নি",
    role: "আমার ভূমিকা", skills: "দক্ষতা", client: "ক্লায়েন্ট",
    rights: "অধিকার ঘোষণা",
    rightsBases: {
      own_work: "নিজের কাজ", licensed: "লাইসেন্সপ্রাপ্ত",
      client_work_with_permission: "ক্লায়েন্টের অনুমতিসহ", collaborative: "যৌথ কাজ",
    },
    states: {
      draft: "খসড়া", published: "প্রকাশিত", hidden: "লুকানো",
      moderation_hidden: "মডারেশনে লুকানো", archived: "সংরক্ষিত",
    },
    noMedia: "কোনো মাধ্যম নেই", rightsFlag: "অধিকার পর্যালোচনা চলছে",
    privacyNotice: "যোগাযোগের তথ্য পোর্টফোলিওতে দেখানো হয় না।",
    declarationLabel: "আমি ঘোষণা করছি এই কাজ প্রকাশের অধিকার আমার আছে।",
  },
  en: {
    editorTitle: "My portfolio", publicTitle: "Portfolio", detailTitle: "Work sample",
    empty: "No samples yet.", emptyPublic: "No published samples.",
    verifiedBadge: "Completed on the platform — verified",
    selfDeclared: "Self-declared sample — not verified on the platform",
    role: "My role", skills: "Skills", client: "Client",
    rights: "Rights declaration",
    rightsBases: {
      own_work: "Own work", licensed: "Licensed",
      client_work_with_permission: "Client work with permission", collaborative: "Collaborative work",
    },
    states: {
      draft: "Draft", published: "Published", hidden: "Hidden",
      moderation_hidden: "Hidden by moderation", archived: "Archived",
    },
    noMedia: "No media", rightsFlag: "Rights review in progress",
    privacyNotice: "Contact details are not shown in a portfolio.",
    declarationLabel: "I declare I have the right to publish this work.",
  },
};
const t = (locale) => TEXT[locale === "en" ? "en" : "bn"];
const pick = (locale, bn, en) => (locale === "en" ? (en ?? bn) : (bn ?? en)) ?? null;

function card(item, locale, x, { editor = false } = {}) {
  return {
    itemId: item.itemId, layout: "card",
    title: pick(locale, item.titleBn, item.titleEn),
    description: pick(locale, item.descriptionBn, item.descriptionEn),
    badgeLabel: item.badge === "verified_platform_work" ? x.verifiedBadge : x.selfDeclared,
    verified: item.badge === "verified_platform_work",
    rows: [
      { label: x.role, value: pick(locale, item.roleBn, item.roleEn) },
      { label: x.skills, value: item.skills.join(", ") },
      ...(item.clientDisplayName ? [{ label: x.client, value: item.clientDisplayName }] : []),
      { label: x.rights, value: x.rightsBases[item.rightsBasis] ?? item.rightsBasis },
      ...(editor && item.status ? [{ label: "status", value: x.states[item.status] ?? item.status }] : []),
      ...(editor && item.rightsFlag ? [{ label: "rights", value: x.rightsFlag }] : []),
    ].filter((r) => r.value),
    media: item.media.length
      ? item.media.map((m) => ({
        mediaId: m.mediaId, kind: m.kind, accessPath: m.accessPath,
        alt: pick(locale, m.altBn, m.altEn),
      }))
      : [{ placeholder: x.noMedia }],
  };
}

export function portfolioEditorScreen(list, locale = "bn") {
  const x = t(locale);
  const cards = (list?.items ?? []).map((i) => card(i, locale, x, { editor: true }));
  return {
    screen: "portfolio_editor", locale, title: x.editorTitle,
    layout: "mobile_single_column", privacyNotice: x.privacyNotice,
    declarationLabel: x.declarationLabel,
    emptyState: cards.length ? null : x.empty, cards,
  };
}

export function portfolioPublicScreen(list, locale = "bn") {
  const x = t(locale);
  const cards = (list?.items ?? []).map((i) => card(i, locale, x));
  return {
    screen: "portfolio_public", locale, title: x.publicTitle,
    layout: "mobile_single_column", privacyNotice: x.privacyNotice,
    emptyState: cards.length ? null : x.emptyPublic, cards,
  };
}

export function portfolioDetailScreen(item, locale = "bn") {
  const x = t(locale);
  return {
    screen: "portfolio_detail", locale, title: x.detailTitle,
    layout: "mobile_single_column", privacyNotice: x.privacyNotice,
    card: item ? card(item, locale, x, { editor: Boolean(item.status) }) : null,
    emptyState: item ? null : x.emptyPublic,
  };
}

export function portfolioErrorScreen(code, locale = "bn") {
  const text = ERROR_TEXT[code] ?? ERROR_TEXT.VALIDATION;
  return { screen: "portfolio_error", locale, code, message: locale === "en" ? text.en : text.bn };
}

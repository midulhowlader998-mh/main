// ধাপ ৯৭৮ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড। শারীরিক বাণিজ্য অনুমোদিত
// স্পষ্ট লেখা; unknown-কে অনুমোদিত বলে দেখানো হয় না; যাচাই-পোর্ট
// অসংযুক্ত থাকলে সেই সৎ অবস্থা পর্দায় থাকে।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "সীমা-দরজা", en: "Scope gate" },
  physical: { bn: "শারীরিক পণ্য বিক্রি অনুমোদিত", en: "Selling physical goods is allowed" },
  prohibitedNote: { bn: "বাদ শুধু: ডেটিং, জুয়া/বাজি, নিষিদ্ধ পণ্য/সেবা, শিশু-ক্ষতিকর বিষয়", en: "Excluded only: dating, gambling/betting, prohibited goods/services, child-harmful content" },
  allowed: { bn: "অনুমোদিত — তৈরি করা যাবে", en: "Allowed — creation may proceed" },
  blocked: { bn: "আটকানো — সীমার বাইরে", en: "Blocked — out of scope" },
  unknown: { bn: "অজানা — যাচাই হয়নি, তৈরি আটকানো", en: "Unknown — unverified, creation blocked" },
  empty: { bn: "এখনো কোনো সীমা-যাচাই হয়নি।", en: "No scope checks yet." },
  portUnbound: { bn: "ধরন-যাচাই সংযুক্ত নয়; অজানা বা সন্দেহজনক ধরন unknown থাকবে ও তৈরি আটকাবে।", en: "Kind verification is not connected; unknown or suspicious kinds stay unknown and creation is blocked." },
  frozen: { bn: "নতুন অনুমোদন ও শিথিল বন্ধ; আটকানো, কড়া করা ও প্রত্যাহার চলবে।", en: "New approvals and loosening are disabled; blocking, tightening and revoking still work." },
  allowedKinds: { bn: "অনুমোদিত ধরন", en: "Allowed kinds" },
  prohibitedKinds: { bn: "নিষিদ্ধ ধরন", en: "Prohibited kinds" },
  openViolations: { bn: "খোলা লঙ্ঘন", en: "Open violations" },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });

export function scopeGateScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const catalog = data?.catalog ?? null;
  const checks = data?.checks ?? [];
  const name = (k) => escapeHtml(loc === "en" ? k.nameEn : k.nameBn);
  return {
    state: checks.length > 0 ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    role: data?.role ?? "member",
    physicalCommerceAllowed: catalog?.physicalCommerceAllowed ?? true,
    physicalLabel: pick(LABELS.physical, loc),
    prohibitedNote: pick(LABELS.prohibitedNote, loc),
    emptyLabel: checks.length > 0 ? null : pick(LABELS.empty, loc),
    allowedKindCards: (catalog?.allowedKinds ?? []).map((k) => ({
      kindKey: k.kindKey, name: name(k),
      nameBn: k.nameBn, nameEn: k.nameEn,
      restrictedHere: k.restrictedHere === true,
    })),
    prohibitedKindCards: (catalog?.prohibitedKinds ?? []).map((k) => ({
      kindKey: k.kindKey, name: name(k),
      nameBn: k.nameBn, nameEn: k.nameEn,
    })),
    allowedCount: catalog?.allowedCount ?? 0,
    prohibitedCount: catalog?.prohibitedCount ?? 0,
    allowedKindsLabel: pick(LABELS.allowedKinds, loc),
    prohibitedKindsLabel: pick(LABELS.prohibitedKinds, loc),
    checkCards: checks.map((c) => ({
      checkId: c.checkId, kindKey: c.kindKey,
      mappedKindKey: c.mappedKindKey, decision: c.decision,
      decisionLabel: pick(LABELS[c.decision] ?? LABELS.unknown, loc),
      creationAllowed: c.creationAllowed === true,
      title: escapeHtml(loc === "en" ? c.titleEn : c.titleBn),
      reasons: [...(c.reasons ?? [])],
    })),
    openViolationCount: (data?.violations ?? [])
      .filter((v) => v.status === "open").length,
    openViolationsLabel: pick(LABELS.openViolations, loc),
    decisionCount: (data?.decisions ?? []).length,
    classifierPortBound: data?.classifierPortBound ?? false,
    portLabel: data?.classifierPortBound
      ? null : pick(LABELS.portUnbound, loc),
    writesFrozen: data?.writesFrozen ?? false,
    frozenLabel: data?.writesFrozen ? pick(LABELS.frozen, loc) : null,
    auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44,
    live: false,
  };
}

export function scopeGateErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, checkCards: [],
    allowedKindCards: [], prohibitedKindCards: [],
    languageToggle: toggle(loc), auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44, live: false,
  };
}

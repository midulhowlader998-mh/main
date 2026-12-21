// Screen models (step 143): admin rule screen + the user's honest
// limited message. Pure models; bn+en labels both carried, text label
// (never colour-only), touch target >= 44px, mobile-first layout hint.
// The user screen never reveals which dimension/rule tripped.
const CATEGORY = {
  login: { bn: "প্রবেশ", en: "Sign-in" },
  search: { bn: "অনুসন্ধান", en: "Search" },
  upload: { bn: "আপলোড", en: "Upload" },
  payment: { bn: "পেমেন্ট", en: "Payment" },
  general: { bn: "সাধারণ", en: "General" },
};
const LABELS = {
  title: { bn: "হার-সীমার নিয়ম", en: "Rate-limit rules" },
  limit: { bn: "সীমা", en: "Limit" },
  window: { bn: "সময়-জানালা (সেকেন্ড)", en: "Window (seconds)" },
  ipLimit: { bn: "ঠিকানা-প্রতি সীমা", en: "Per-address limit" },
  tenantLimit: { bn: "প্রতিষ্ঠান-প্রতি সীমা", en: "Per-tenant limit" },
  enabled: { bn: "চালু", en: "Enabled" },
  sensitive: { bn: "সংবেদনশীল (বন্ধ করা যায় না)",
    en: "Sensitive (cannot be disabled)" },
  abuse: { bn: "অপব্যবহারের রেকর্ড", en: "Abuse records" },
  limited: { bn: "অনেকবার চেষ্টা হয়েছে, কিছুক্ষণ পরে আবার করুন",
    en: "Too many attempts; please wait and try again" },
  retry: { bn: "আবার চেষ্টা করা যাবে (সেকেন্ড পরে)",
    en: "You can retry after (seconds)" },
  notPermanent: { bn: "এটা স্থায়ী বাধা নয়", en: "This is not a permanent block" },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const both = (e, locale) => ({ label: pick(e, locale), labels: { bn: e.bn, en: e.en } });

export function screenForAdminRules({ rules = [], abuseEvents = [] } = {}, locale = "bn") {
  return {
    state: "admin_rules", layout: "mobile_first_single_column",
    ...both(LABELS.title, locale),
    fields: {
      limit: both(LABELS.limit, locale), window: both(LABELS.window, locale),
      ipLimit: both(LABELS.ipLimit, locale),
      tenantLimit: both(LABELS.tenantLimit, locale),
      enabled: both(LABELS.enabled, locale),
    },
    rules: rules.map((r) => ({
      id: r.id, category: r.category,
      categoryLabel: both(CATEGORY[r.category] ?? CATEGORY.general, locale),
      limit: r.limit, windowSeconds: Math.round(r.windowMs / 1000),
      ipLimit: r.ipLimit, tenantLimit: r.tenantLimit, enabled: r.enabled,
      sensitive: r.sensitive,
      sensitiveLabel: r.sensitive ? both(LABELS.sensitive, locale) : null,
      version: r.version,
    })),
    abuse: { ...both(LABELS.abuse, locale), count: abuseEvents.length },
    minTouchTargetPx: 44,
  };
}

export function screenForLimited({ retryAfterSeconds = 0 } = {}, locale = "bn") {
  return {
    state: "rate_limited", tone: "warning", layout: "mobile_first_single_column",
    ...both(LABELS.limited, locale),
    retryAfterSeconds,
    retryLabel: both(LABELS.retry, locale),
    notPermanentLabel: both(LABELS.notPermanent, locale),
    minTouchTargetPx: 44,
  };
}

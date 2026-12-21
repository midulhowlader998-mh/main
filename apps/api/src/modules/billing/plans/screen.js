// Billing-plan screen models (step 103): plan list, comparison, admin
// edit, subscription card. Screen says exactly what the API says — a
// pending_payment change never renders as active, an empty list is an
// honest empty state, and every label carries bn+en. Mobile-first:
// comparison is rows (not a wide table), touch targets >= 44px.
const LIMIT_LABELS = {
  seats: { bn: "আসন", en: "Seats" },
  storageBytes: { bn: "সংরক্ষণ (বাইট)", en: "Storage (bytes)" },
  apiCallsPerMonth: { bn: "মাসে API ডাক", en: "API calls / month" },
};
const STATUS_LABELS = {
  draft: { bn: "খসড়া", en: "Draft" },
  published: { bn: "প্রকাশিত", en: "Published" },
  inactive: { bn: "নিষ্ক্রিয়", en: "Inactive" },
  active: { bn: "চলমান", en: "Active" },
  pending_payment: { bn: "পেমেন্ট বাকি — প্ল্যান এখনো বদলায়নি",
    en: "Payment pending — plan not changed yet" },
  none: { bn: "কোনো প্ল্যান নেই", en: "No plan yet" },
  unknown: { bn: "অবস্থা অজানা", en: "State unknown" },
};
const label = (table, key, locale) =>
  (table[key] ?? STATUS_LABELS.unknown)[locale === "en" ? "en" : "bn"];
const limitText = (value, locale) => value === null
  ? (locale === "en" ? "Unlimited" : "সীমাহীন")
  : value.toLocaleString(locale === "en" ? "en-US" : "bn-BD");
const priceText = (price, locale) => price
  ? `${(price.amountMinor / 100).toLocaleString(locale === "en" ? "en-US" : "bn-BD",
      { minimumFractionDigits: 2 })} ${price.currency} / ${
      price.interval === "year" ? (locale === "en" ? "year" : "বছর")
        : (locale === "en" ? "month" : "মাস")}`
  : (locale === "en" ? "No price" : "দাম নেই");

export function planListScreen(plans, locale = "bn") {
  const list = Array.isArray(plans) ? plans : [];
  return {
    state: list.length ? "ready" : "empty",
    emptyMessage: list.length ? null : {
      bn: "এখন কোনো প্ল্যান প্রকাশিত নেই", en: "No plans are published yet" },
    items: list.map((p) => ({
      id: p.id,
      name: locale === "en" ? p.nameEn : p.nameBn,
      names: { bn: p.nameBn, en: p.nameEn },
      status: p.status, statusLabel: label(STATUS_LABELS, p.status, locale),
      prices: p.prices.map((pr) => ({ ...pr, text: priceText(pr, locale) })),
      limits: Object.keys(LIMIT_LABELS).map((key) => ({
        key, label: label(LIMIT_LABELS, key, locale),
        value: p.limits[key], text: limitText(p.limits[key], locale) })),
      minTouchTargetPx: 44,
    })),
  };
}

export function planCompareScreen(plans, locale = "bn") {
  const list = Array.isArray(plans) ? plans : [];
  return {
    layout: "rows", // mobile: one row per limit, plans as columns of text
    plans: list.map((p) => ({ id: p.id, name: locale === "en" ? p.nameEn : p.nameBn })),
    rows: Object.keys(LIMIT_LABELS).map((key) => ({
      key, label: label(LIMIT_LABELS, key, locale),
      values: list.map((p) => ({ planId: p.id, value: p.limits[key],
        text: limitText(p.limits[key], locale) })),
    })),
    priceRows: list.map((p) => ({ planId: p.id,
      prices: p.prices.map((pr) => ({ ...pr, text: priceText(pr, locale) })) })),
  };
}

export function adminPlanEditScreen(plan, locale = "bn") {
  if (!plan) return { state: "missing",
    message: { bn: "প্ল্যান পাওয়া যায়নি", en: "Plan not found" } };
  return {
    state: "ready", planId: plan.id,
    // expectedVersion must round-trip so a stale edit conflicts, not clobbers.
    expectedVersion: plan.version, revision: plan.revision,
    status: plan.status, statusLabel: label(STATUS_LABELS, plan.status, locale),
    fields: {
      nameBn: plan.nameBn, nameEn: plan.nameEn,
      tenantTypes: [...plan.tenantTypes],
      prices: plan.prices.map((p) => ({ ...p })),
      limits: { ...plan.limits },
      entitlements: plan.entitlements.map((e) => ({ key: e.key, roles: [...e.roles] })),
    },
    canPublish: plan.status !== "published",
    canDeactivate: plan.status !== "inactive",
    canDelete: false, // plans are deactivated, never deleted
    minTouchTargetPx: 44,
  };
}

export function subscriptionCardScreen({ subscription = null, pendingChange = null } = {},
                                       locale = "bn") {
  const status = subscription?.status ?? "none";
  return {
    state: subscription ? "active" : "none",
    status, statusLabel: label(STATUS_LABELS, status, locale),
    planName: subscription
      ? (locale === "en" ? subscription.nameEn : subscription.nameBn) : null,
    priceText: subscription ? priceText(subscription.price, locale) : null,
    limits: subscription ? Object.keys(LIMIT_LABELS).map((key) => ({
      key, label: label(LIMIT_LABELS, key, locale),
      value: subscription.limits[key],
      text: limitText(subscription.limits[key], locale) })) : [],
    // Pending is shown as pending — never merged into the active plan.
    pending: pendingChange ? {
      status: pendingChange.status,
      statusLabel: label(STATUS_LABELS, pendingChange.status, locale),
      planName: locale === "en" ? pendingChange.nameEn : pendingChange.nameBn,
      priceText: priceText(pendingChange.price, locale),
      isActive: false,
    } : null,
    minTouchTargetPx: 44,
  };
}

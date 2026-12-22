// ধাপ ৬৩৩ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই। অজানা দাম/অবস্থা
// সৎভাবে "জানা নেই"; বানানো মান নয়। একটিমাত্র ভাষা-বদল, মোবাইল-প্রথম।
import { errorMessages, skipReasonMessages } from "./errors.js";
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const L = {
  headline: { bn: "মডেল রাউটিং", en: "Model routing" },
  models: { bn: "নিবন্ধিত মডেল", en: "Registered models" },
  noModels: { bn: "এখনো কোনো মডেল নিবন্ধিত নেই।", en: "No models registered yet." },
  rules: { bn: "রাউটিং নিয়ম", en: "Routing rules" },
  noRules: { bn: "এখনো কোনো নিয়ম নেই; নিয়ম ছাড়া ডাক যাবে না।",
    en: "No rules yet; nothing is dispatched without a rule." },
  overrides: { bn: "ভাড়াটে-বদল", en: "Tenant overrides" },
  noOverrides: { bn: "কোনো ভাড়াটে-বদল নেই।", en: "No tenant overrides." },
  decision: { bn: "সর্বশেষ সিদ্ধান্ত", en: "Latest decision" },
  noDecision: { bn: "এখনো কোনো সিদ্ধান্ত হয়নি।", en: "No decision yet." },
  unknown: { bn: "জানা নেই", en: "Unknown" },
  childSafe: { bn: "শিশু-নিরাপদ", en: "Child-safe" },
  disabled: { bn: "বন্ধ", en: "Disabled" },
  enabled: { bn: "সক্রিয়", en: "Enabled" },
  fallback: { bn: "বিকল্প-শৃঙ্খল", en: "Fallback chain" },
  healthUnknown: { bn: "সরবরাহকারীর অবস্থা জানা নেই",
    en: "Provider health is unknown" },
};
const pick = (e, loc) => (loc === "en" ? e.en : e.bn);
export function modelRoutingScreen(
  { models = [], rules = [], overrides = [], decision = null, role = "member" } = {},
  locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const unknown = pick(L.unknown, loc);
  return {
    locale: loc, role, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    headline: pick(L.headline, loc),
    headlines: { bn: L.headline.bn, en: L.headline.en },
    models: { label: pick(L.models, loc), total: models.length,
      emptyLabel: models.length ? null : pick(L.noModels, loc),
      cards: models.map((m) => ({ id: m.id, providerId: m.providerId,
        name: escapeHtml(loc === "en" ? m.nameEn : m.nameBn),
        capabilities: [...(m.capabilities ?? [])],
        languages: [...(m.languages ?? [])],
        contextLabel: m.contextTokens == null ? unknown : String(m.contextTokens),
        costTierLabel: m.costTier ?? unknown,
        priceLabel: m.pricePerMillionTokensMinor == null ? unknown
          : `${m.pricePerMillionTokensMinor} ${m.currency}`,
        childSafeLabel: m.childSafe ? pick(L.childSafe, loc) : null,
        stateLabel: pick(m.enabled ? L.enabled : L.disabled, loc),
        healthLabel: pick(L.healthUnknown, loc) })) },
    rules: { label: pick(L.rules, loc), total: rules.length,
      emptyLabel: rules.length ? null : pick(L.noRules, loc),
      cards: rules.map((r) => ({ id: r.id, taskType: r.taskType,
        language: r.language, priority: r.priority,
        maxCostTierLabel: r.maxCostTier ?? unknown,
        modelChain: [...(r.modelChain ?? [])],
        stateLabel: pick(r.enabled ? L.enabled : L.disabled, loc) })) },
    overrides: { label: pick(L.overrides, loc), total: overrides.length,
      emptyLabel: overrides.length ? null : pick(L.noOverrides, loc),
      cards: overrides.map((o) => ({ id: o.id, taskType: o.taskType,
        language: o.language, maxCostTierLabel: o.maxCostTier ?? unknown,
        allowedModelIds: o.allowedModelIds === null ? null
          : [...(o.allowedModelIds ?? [])],
        deniedModelIds: [...(o.deniedModelIds ?? [])],
        stateLabel: pick(o.enabled ? L.enabled : L.disabled, loc) })) },
    decision: decision === null
      ? { label: pick(L.decision, loc), emptyLabel: pick(L.noDecision, loc),
          card: null }
      : { label: pick(L.decision, loc), emptyLabel: null,
          card: { decisionId: decision.decisionId ?? null,
            modelId: decision.modelId, ruleId: decision.ruleId,
            fallbackLabel: pick(L.fallback, loc),
            fallbackChain: [...(decision.fallbackChain ?? [])],
            healthUnknownLabel: decision.healthUnknown
              ? pick(L.healthUnknown, loc) : null,
            skipped: (decision.skipped ?? []).map((s) => ({
              modelId: s.modelId, reason: s.reason,
              reasonLabel: pick(skipReasonMessages(s.reason), loc) })) } },
    canRegisterModel: role === "super_admin",
    canManageRules: role === "super_admin",
    canManageOverrides: role === "tenant_admin" || role === "super_admin",
  };
}
export function modelRoutingErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const messages = errorMessages(code);
  return { locale: loc, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    state: "error", code, message: pick(messages, loc), messages };
}

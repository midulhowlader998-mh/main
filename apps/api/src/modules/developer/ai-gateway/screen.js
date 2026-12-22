// ধাপ ৬২৮ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই। কাঁচা চাবি/হ্যাশ
// পর্দায় নেই, শুধু উপসর্গ। সরবরাহকারী অসংযুক্ত হলে সৎ অবস্থা,
// বানানো উত্তর বা বানানো ব্যবহার-সংখ্যা নয়। একটিমাত্র ভাষা-বদল,
// মোবাইল-প্রথম, সৎ খালি অবস্থা।
import { errorMessages } from "./errors.js";
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const L = {
  headline: { bn: "AI গেটওয়ে", en: "AI gateway" },
  providerBound: { bn: "AI সরবরাহকারী যুক্ত আছে।", en: "An AI provider is connected." },
  providerUnbound: { bn: "AI সরবরাহকারী এখনো যুক্ত নয়; উত্তর তৈরি হবে না।",
    en: "No AI provider is connected yet; no answers will be produced." },
  keys: { bn: "API চাবি", en: "API keys" },
  noKeys: { bn: "এখনো কোনো API চাবি নেই।", en: "No API keys yet." },
  usage: { bn: "টোকেন ব্যবহার (সরবরাহকারীর হিসাব থেকে)", en: "Token usage (from provider echo)" },
  noUsage: { bn: "এখনো কোনো টোকেন-ব্যবহার লেখা হয়নি।", en: "No token usage recorded yet." },
  inputTokens: { bn: "ইনপুট টোকেন", en: "Input tokens" },
  outputTokens: { bn: "আউটপুট টোকেন", en: "Output tokens" },
  totalTokens: { bn: "মোট টোকেন", en: "Total tokens" },
  revoked: { bn: "বাতিল", en: "Revoked" },
  active: { bn: "সক্রিয়", en: "Active" },
  rawOnce: { bn: "কাঁচা চাবি শুধু তৈরির উত্তরে একবার দেখানো হয়।",
    en: "The raw key is shown only once, at creation." },
  loggingNote: { bn: "প্রম্পট/উত্তর ডিফল্টে সংরক্ষিত হয় না; অপ্রাপ্তবয়স্কের ক্ষেত্রে কখনো নয়।",
    en: "Prompts and responses are not stored by default; never for minors." },
};
const pick = (e, loc) => (loc === "en" ? e.en : e.bn);
export function aiGatewayScreen({ keys = [], usage = null, providerBound = false,
  role = "developer" } = {}, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const totals = usage?.totals ?? { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
  const ledgerRows = usage?.total ?? 0;
  return {
    locale: loc, role, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    headline: pick(L.headline, loc), headlines: { bn: L.headline.bn, en: L.headline.en },
    provider: { bound: Boolean(providerBound),
      stateLabel: pick(providerBound ? L.providerBound : L.providerUnbound, loc) },
    rawKeyNotice: pick(L.rawOnce, loc),
    loggingNotice: pick(L.loggingNote, loc),
    keys: { label: pick(L.keys, loc), total: keys.length,
      emptyLabel: keys.length ? null : pick(L.noKeys, loc),
      cards: keys.map((k) => ({ keyId: k.keyId, name: escapeHtml(k.name),
        prefix: k.prefix, scopes: [...(k.scopes ?? [])],
        stateLabel: pick(k.revoked ? L.revoked : L.active, loc),
        canRevoke: !k.revoked && (role === "developer" || role === "super_admin") })) },
    usage: { label: pick(L.usage, loc), ledgerRows,
      emptyLabel: ledgerRows ? null : pick(L.noUsage, loc),
      inputTokens: { label: pick(L.inputTokens, loc), value: totals.inputTokens },
      outputTokens: { label: pick(L.outputTokens, loc), value: totals.outputTokens },
      totalTokens: { label: pick(L.totalTokens, loc), value: totals.totalTokens } },
  };
}
export function aiGatewayErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const messages = errorMessages(code);
  return { locale: loc, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    state: "error", code, message: pick(messages, loc), messages };
}

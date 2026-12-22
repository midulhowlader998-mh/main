// ধাপ ৬১৬–৬২০ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই। কাঁচা চাবি/হ্যাশ
// পর্দায় নেই, শুধু উপসর্গ। একটিমাত্র ভাষা-বদল, মোবাইল-প্রথম, সৎ খালি।
import { errorMessages } from "./errors.js";
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const L = {
  headline: { bn: "API চাবি", en: "API keys" },
  noKeys: { bn: "এখনো কোনো API চাবি নেই।", en: "No API keys yet." },
  rawOnce: { bn: "কাঁচা চাবি শুধু তৈরি বা ঘূর্ণনের উত্তরে একবার দেখানো হয়; পরে আর দেখা যাবে না।",
    en: "The raw key is shown only once, at creation or rotation; it cannot be seen again." },
  liveUnbound: { bn: "লাইভ চাবি চালুর সেবা এখনো যুক্ত নয় — এখন শুধু টেস্ট চাবি তৈরি হবে।",
    en: "Live key activation is not connected yet — only test keys can be created now." },
  liveBound: { bn: "লাইভ চাবি অনুমোদন সাপেক্ষে তৈরি হয়।",
    en: "Live keys are created subject to activation approval." },
  test: { bn: "টেস্ট", en: "Test" },
  live: { bn: "লাইভ", en: "Live" },
  anyIp: { bn: "সব IP", en: "Any IP" },
  state: {
    active: { bn: "সক্রিয়", en: "Active" },
    rotating: { bn: "ঘূর্ণন চলছে (পুরোনোটি অনুগ্রহ-সময়ে)", en: "Rotating (old key in grace period)" },
    rotated: { bn: "ঘূর্ণিত (অচল)", en: "Rotated (inactive)" },
    expired: { bn: "মেয়াদ শেষ", en: "Expired" },
    revoked: { bn: "বাতিল", en: "Revoked" },
  },
};
const pick = (e, loc) => (loc === "en" ? e.en : e.bn);
export function apiKeyScreen({ keys = [], role = "developer",
  liveActivationBound = false } = {}, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    locale: loc, role, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    headline: pick(L.headline, loc), headlines: { bn: L.headline.bn, en: L.headline.en },
    rawKeyNotice: pick(L.rawOnce, loc),
    liveNotice: pick(liveActivationBound ? L.liveBound : L.liveUnbound, loc),
    liveActivationBound: Boolean(liveActivationBound),
    keys: { total: keys.length,
      emptyLabel: keys.length ? null : pick(L.noKeys, loc),
      cards: keys.map((k) => ({ keyId: k.keyId, name: escapeHtml(k.name),
        prefix: k.prefix, environment: k.environment,
        environmentLabel: pick(k.environment === "live" ? L.live : L.test, loc),
        scopes: [...(k.scopes ?? [])], state: k.state,
        stateLabel: pick(L.state[k.state] ?? L.state.active, loc),
        ipAllowlist: [...(k.ipAllowlist ?? [])],
        ipLabel: k.ipAllowlist?.length ? k.ipAllowlist.join(", ") : pick(L.anyIp, loc),
        expiresAt: k.expiresAt ?? null, lastUsedAt: k.lastUsedAt ?? null,
        canRevoke: ["active", "rotating"].includes(k.state)
          && (role === "developer" || role === "security_operator" || role === "super_admin"),
        canRotate: k.state === "active" && role === "developer" })) },
    canCreate: role === "developer",
  };
}
export function apiKeyErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const messages = errorMessages(code);
  return { locale: loc, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    state: "error", code, message: pick(messages, loc), messages };
}

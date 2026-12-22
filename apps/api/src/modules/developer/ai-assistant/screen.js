// ধাপ ৬৪৮ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই। সরবরাহকারী
// অসংযুক্ত হলে সৎ অবস্থা, বানানো উত্তর বা বানানো সংখ্যা নয়।
// একটিমাত্র ভাষা-বদল, মোবাইল-প্রথম, সৎ খালি অবস্থা।
import { errorMessages } from "./errors.js";
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const L = {
  headline: { bn: "AI সহকারী", en: "AI assistant" },
  providerBound: { bn: "AI সরবরাহকারী যুক্ত আছে।", en: "An AI provider is connected." },
  providerUnbound: { bn: "AI সরবরাহকারী এখনো যুক্ত নয়; উত্তর তৈরি হবে না।",
    en: "No AI provider is connected yet; no answers will be produced." },
  assistants: { bn: "আমার সহকারী", en: "My assistants" },
  noAssistants: { bn: "এখনো কোনো সহকারী নেই।", en: "No assistants yet." },
  sessions: { bn: "কথোপকথন", en: "Conversations" },
  noSessions: { bn: "এখনো কোনো কথোপকথন নেই।", en: "No conversations yet." },
  pending: { bn: "অনুমোদনের অপেক্ষায় কাজ", en: "Actions awaiting your approval" },
  noPending: { bn: "অনুমোদনের অপেক্ষায় কোনো কাজ নেই।",
    en: "No actions are awaiting approval." },
  approvalNote: { bn: "পরিণতিমূলক কাজ আপনার অনুমোদন ছাড়া কখনো চলবে না।",
    en: "Consequential actions never run without your approval." },
  memoryNote: { bn: "স্মৃতি শুধু আপনার সম্মতিতে (opt-in) ও ছাঁটা আকারে থাকে; অপ্রাপ্তবয়স্কের ক্ষেত্রে কখনো নয়।",
    en: "Memory is kept only with your opt-in, redacted; never for minors." },
  usage: { bn: "টোকেন ব্যবহার (সরবরাহকারীর হিসাব থেকে)", en: "Token usage (from provider echo)" },
  noUsage: { bn: "এখনো কোনো টোকেন-ব্যবহার লেখা হয়নি।", en: "No token usage recorded yet." },
  status: {
    draft: { bn: "খসড়া", en: "Draft" },
    active: { bn: "সক্রিয়", en: "Active" },
    disabled: { bn: "বন্ধ", en: "Disabled" },
    closed: { bn: "বন্ধ", en: "Closed" },
  },
};
const pick = (e, loc) => (loc === "en" ? e.en : e.bn);
export function aiAssistantScreen({ assistants = [], sessions = [],
  pendingApprovals = 0, usage = null, providerBound = false,
  role = "member" } = {}, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const totals = usage?.totals ?? { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
  const ledgerRows = usage?.total ?? 0;
  return {
    locale: loc, role, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    headline: pick(L.headline, loc),
    headlines: { bn: L.headline.bn, en: L.headline.en },
    provider: { bound: Boolean(providerBound),
      stateLabel: pick(providerBound ? L.providerBound : L.providerUnbound, loc) },
    approvalNotice: pick(L.approvalNote, loc),
    memoryNotice: pick(L.memoryNote, loc),
    assistants: { label: pick(L.assistants, loc), total: assistants.length,
      emptyLabel: assistants.length ? null : pick(L.noAssistants, loc),
      cards: assistants.map((r) => ({ assistantId: r.assistantId,
        name: escapeHtml(r.name), adultOnly: Boolean(r.adultOnly),
        tools: (r.tools ?? []).map((t) => t.name),
        stateLabel: pick(L.status[r.status] ?? L.status.draft, loc) })) },
    sessions: { label: pick(L.sessions, loc), total: sessions.length,
      emptyLabel: sessions.length ? null : pick(L.noSessions, loc),
      cards: sessions.map((s) => ({ sessionId: s.sessionId,
        assistantId: s.assistantId, messageCount: s.messageCount,
        memoryOptIn: Boolean(s.memoryOptIn),
        stateLabel: pick(L.status[s.status] ?? L.status.active, loc) })) },
    pendingApprovals: { label: pick(L.pending, loc), total: pendingApprovals,
      emptyLabel: pendingApprovals ? null : pick(L.noPending, loc) },
    usage: { label: pick(L.usage, loc), ledgerRows,
      emptyLabel: ledgerRows ? null : pick(L.noUsage, loc),
      totalTokens: { label: pick({ bn: "মোট টোকেন", en: "Total tokens" }, loc),
        value: totals.totalTokens } },
  };
}
export function aiAssistantErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const messages = errorMessages(code);
  return { locale: loc, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    state: "error", code, message: pick(messages, loc), messages };
}

/** BN+EN screen strings for the AI-teacher surface. Parity is tested. */
export const SCREEN_STRINGS = {
  bn: {
    title: "AI শিক্ষক", askPlaceholder: "পাঠ নিয়ে প্রশ্ন লেখো…", ask: "জিজ্ঞেস করো",
    hintButton: "ইঙ্গিত দাও", explainButton: "বুঝিয়ে বলো", sources: "উৎস",
    reportButton: "অভিযোগ করো", reportDone: "অভিযোগ শিক্ষকের কাছে পাঠানো হয়েছে।",
    unknown: "জানি না", providerDown: "AI শিক্ষক এখন চালু নেই। পরে আবার চেষ্টা করো বা শিক্ষককে জিজ্ঞেস করো।",
    quotaDone: "আজকের AI শিক্ষক সীমা শেষ। কাল আবার চেষ্টা করো।",
    examHintOnly: "পরীক্ষা চলাকালে সরাসরি উত্তর নয়, শুধু ইঙ্গিত দেওয়া হয়।",
    emptyConversations: "এখনো কোনো কথোপকথন নেই।",
  },
  en: {
    title: "AI Teacher", askPlaceholder: "Ask about your lesson…", ask: "Ask",
    hintButton: "Give a hint", explainButton: "Explain", sources: "Sources",
    reportButton: "Report", reportDone: "Report sent to your teacher.",
    unknown: "I don't know", providerDown: "The AI teacher is not available right now. Try later or ask your teacher.",
    quotaDone: "Today's AI teacher limit is reached. Try again tomorrow.",
    examHintOnly: "During an exam only hints are given, never direct answers.",
    emptyConversations: "No conversations yet.",
  },
};
export function screenModel(language = "bn") {
  const strings = SCREEN_STRINGS[language] ?? SCREEN_STRINGS.bn;
  return { language: SCREEN_STRINGS[language] ? language : "bn", strings, mobileSafe: true };
}

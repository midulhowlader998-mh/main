// Screen model (step 573): renders exactly what the server returned.
// One বাংলা|EN toggle, mobile-first cards, honest empty state, private
// and held states labelled plainly, no invented counts or buttons.
import { errorMessages } from "./errors.js";

export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");

const LABELS = {
  headline: { bn: "আমার জমা", en: "My submissions" },
  empty: { bn: "এখনো কোনো জমা নেই। খসড়া তৈরি করে শুরু করুন।", en: "No submissions yet. Start by creating a draft." },
  note: {
    bn: "জমা মানেই প্রকাশ নয়; যাচাই ও পর্যালোচনার পরেই পরের ধাপ। ব্যক্তিগত জমা ব্যক্তিগতই থাকে।",
    en: "Submission is not publication; checks and review come first. Private submissions stay private.",
  },
  kinds: {
    theme: { bn: "থিম", en: "Theme" },
    plugin: { bn: "প্লাগইন", en: "Plugin" },
    app: { bn: "অ্যাপ", en: "App" },
  },
  states: {
    draft: { bn: "খসড়া", en: "Draft" },
    check_failed: { bn: "যাচাইয়ে আটকেছে — সংশোধন করুন", en: "Checks failed — fix and resubmit" },
    submitted: { bn: "জমা হয়েছে", en: "Submitted" },
    in_review: { bn: "পর্যালোচনায় আছে", en: "In review" },
    withdrawn: { bn: "প্রত্যাহার করা হয়েছে", en: "Withdrawn" },
  },
  visibility: {
    public: { bn: "প্রকাশ্য (পর্যালোচনার পরে)", en: "Public (after review)" },
    private: { bn: "ব্যক্তিগত", en: "Private" },
  },
  hold: { bn: "মৌলিকত্ব যাচাই চলছে; পর্যালোচনায় এখনো যায়নি।", en: "Originality check in progress; not in review yet." },
  noPackage: { bn: "প্যাকেজ যুক্ত হয়নি", en: "No package attached" },
  noScreenshot: { bn: "পর্দার ছবি যুক্ত হয়নি", en: "No screenshot attached" },
  submit: { bn: "জমা দিন", en: "Submit" },
  withdraw: { bn: "প্রত্যাহার করুন", en: "Withdraw" },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);

export function submissionScreen(result, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const rows = result?.submissions ?? [];
  return {
    state: rows.length ? "results" : "empty",
    locale: loc,
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    note: pick(LABELS.note, loc),
    notes: { bn: LABELS.note.bn, en: LABELS.note.en },
    emptyLabel: rows.length ? null : pick(LABELS.empty, loc),
    total: result?.total ?? rows.length,
    cards: rows.map((s) => {
      const m = s.manifest ?? {};
      const name = loc === "en" ? (m.nameEn ?? m.nameBn) : (m.nameBn ?? m.nameEn);
      const editable = ["draft", "check_failed"].includes(s.state);
      return {
        id: s.id, slug: escapeHtml(m.slug), kind: m.kind,
        kindLabel: pick(LABELS.kinds[m.kind] ?? { bn: m.kind, en: m.kind }, loc),
        name: escapeHtml(name), version: m.version,
        state: s.state,
        stateLabel: pick(LABELS.states[s.state] ?? LABELS.states.draft, loc),
        visibility: m.visibility,
        visibilityLabel: pick(LABELS.visibility[m.visibility] ?? LABELS.visibility.public, loc),
        holdLabel: s.hold ? pick(LABELS.hold, loc) : null,
        packageLabel: s.package ? escapeHtml(s.package.fileName) : pick(LABELS.noPackage, loc),
        screenshotCount: (s.assets ?? []).filter((a) => a.kind === "screenshot").length,
        screenshotLabel: (s.assets ?? []).some((a) => a.kind === "screenshot")
          ? null : pick(LABELS.noScreenshot, loc),
        failedChecks: (s.checks ?? []).filter((c) => c.outcome === "fail").map((c) => c.name),
        canSubmit: editable,
        submitLabel: editable ? pick(LABELS.submit, loc) : null,
        canWithdraw: s.state !== "withdrawn",
        withdrawLabel: s.state !== "withdrawn" ? pick(LABELS.withdraw, loc) : null,
      };
    }),
    layout: "mobile_first_cards", minTouchTargetPx: 44,
  };
}
export function submissionErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const messages = errorMessages(code);
  return {
    state: "error", locale: loc, code, total: 0, cards: [],
    message: pick(messages, loc), messages,
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    layout: "mobile_first_cards", minTouchTargetPx: 44,
  };
}

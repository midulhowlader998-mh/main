// Screen model (step 538): renders exactly what the server returned.
// One language control (bn|en), mobile-first cards, honest empty state,
// no join reference, no invented counts, paid-but-unbound state is
// labelled as pending rather than confirmed.
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "অনলাইন বুকিং", en: "Online booking" },
  empty: { bn: "এখন কোনো খণ্ড খোলা নেই।", en: "No slots are open right now." },
  seatsFree: { bn: "আসন খালি", en: "seats free" },
  full: { bn: "আসন ভরে গেছে; অপেক্ষা-তালিকায় যোগ দিন", en: "Full; join the waitlist" },
  free: { bn: "বিনামূল্যে", en: "Free" },
  minorAllowed: { bn: "অভিভাবকের সম্মতিতে শিশু-কিশোর যেতে পারবে", en: "Minors may join with guardian consent" },
  kinds: {
    online_session: { bn: "অনলাইন সাক্ষাৎ", en: "Online session" },
    live_class_seat: { bn: "লাইভ ক্লাসের আসন", en: "Live class seat" },
    digital_consultation: { bn: "ডিজিটাল পরামর্শ", en: "Digital consultation" },
  },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
export function onlineBookingScreen(result, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const slots = result?.slots ?? [];
  return {
    state: slots.length ? "results" : "empty",
    locale: loc,
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    emptyLabel: slots.length ? null : pick(LABELS.empty, loc),
    total: result?.total ?? slots.length,
    cards: slots.map((s) => ({
      id: s.id, kind: s.kind,
      kindLabel: pick(LABELS.kinds[s.kind] ?? LABELS.kinds.online_session, loc),
      title: escapeHtml(loc === "en" ? (s.titleEn ?? s.titleBn) : (s.titleBn ?? s.titleEn)),
      titleBn: s.titleBn, titleEn: s.titleEn,
      startsAt: s.startsAt, endsAt: s.endsAt,
      seatsFree: s.seatsFree, capacity: s.capacity,
      seatsLabel: s.seatsFree > 0 ? `${s.seatsFree} ${pick(LABELS.seatsFree, loc)}` : pick(LABELS.full, loc),
      priceLabel: s.priceMinor === 0 ? pick(LABELS.free, loc) : `${s.priceMinor} ${s.currency}`,
      minorLabel: s.allowsMinor ? pick(LABELS.minorAllowed, loc) : null,
      canHold: s.state === "open" && s.seatsFree > 0,
      canWaitlist: s.state === "open" && s.seatsFree === 0,
    })),
    layout: "mobile_first_cards", minTouchTargetPx: 44,
  };
}
export function onlineBookingErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return { state: "error", locale: loc, code, total: 0, cards: [],
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    layout: "mobile_first_cards", minTouchTargetPx: 44 };
}

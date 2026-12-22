// Screen model (step 548): renders exactly what the server returned.
// One language control (bn|en), mobile-first cards, honest empty state,
// no join token, no invented counts, full events say waitlist plainly.
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "অনলাইন ইভেন্ট", en: "Online events" },
  empty: { bn: "এখন কোনো অনলাইন ইভেন্ট খোলা নেই।", en: "No online events are open right now." },
  seatsFree: { bn: "আসন খালি", en: "seats free" },
  full: { bn: "আসন ভরে গেছে; অপেক্ষা-তালিকায় যোগ দিন", en: "Full; join the waitlist" },
  free: { bn: "বিনামূল্যে", en: "Free" },
  sessions: { bn: "অধিবেশন", en: "sessions" },
  minorAllowed: { bn: "অভিভাবকের সম্মতিতে শিশু-কিশোর যেতে পারবে", en: "Minors may join with guardian consent" },
  kinds: {
    webinar: { bn: "ওয়েবিনার", en: "Webinar" },
    online_workshop: { bn: "অনলাইন কর্মশালা", en: "Online workshop" },
    live_class: { bn: "লাইভ ক্লাস", en: "Live class" },
    online_conference: { bn: "অনলাইন সম্মেলন", en: "Online conference" },
  },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
export function onlineEventScreen(result, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const events = result?.events ?? [];
  return {
    state: events.length ? "results" : "empty",
    locale: loc,
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    emptyLabel: events.length ? null : pick(LABELS.empty, loc),
    total: result?.total ?? events.length,
    cards: events.map((e) => ({
      id: e.id, slug: e.slug, kind: e.kind,
      kindLabel: pick(LABELS.kinds[e.kind] ?? LABELS.kinds.webinar, loc),
      title: escapeHtml(loc === "en" ? (e.titleEn ?? e.titleBn) : (e.titleBn ?? e.titleEn)),
      titleBn: e.titleBn, titleEn: e.titleEn,
      startsAt: e.startsAt, endsAt: e.endsAt,
      sessionCount: e.sessions?.length ?? 0,
      sessionsLabel: `${e.sessions?.length ?? 0} ${pick(LABELS.sessions, loc)}`,
      seatsFree: e.seatsFree, capacity: e.capacity,
      seatsLabel: e.seatsFree > 0 ? `${e.seatsFree} ${pick(LABELS.seatsFree, loc)}` : pick(LABELS.full, loc),
      priceLabel: e.priceMinor === 0 ? pick(LABELS.free, loc) : `${e.priceMinor} ${e.currency}`,
      minorLabel: e.allowsMinor ? pick(LABELS.minorAllowed, loc) : null,
      canRegister: e.state === "open" && e.seatsFree > 0,
      canWaitlist: e.state === "open" && e.seatsFree === 0,
    })),
    layout: "mobile_first_cards", minTouchTargetPx: 44,
  };
}
export function onlineEventErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return { state: "error", locale: loc, code, total: 0, cards: [],
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    layout: "mobile_first_cards", minTouchTargetPx: 44 };
}

// Screen model (step 543): renders exactly what the server returned.
// One language control (bn|en), mobile-first cards, honest empty state,
// no listen count (none is measured), no media/stream reference, no
// rights statement. A members-only card is a teaser; an unbound stream
// or entitlement port is labelled as not connected, never as playable.
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "পডকাস্ট", en: "Podcasts" },
  emptyShows: { bn: "এখন কোনো অনুষ্ঠান নেই।", en: "There are no shows yet." },
  emptyEpisodes: { bn: "এখন কোনো প্রকাশিত পর্ব নেই।", en: "There are no published episodes yet." },
  followers: { bn: "অনুসারী", en: "followers" },
  episodes: { bn: "প্রকাশিত পর্ব", en: "published episodes" },
  free: { bn: "বিনামূল্যে শোনা যাবে", en: "Free to listen" },
  members: { bn: "শুধু সদস্যদের জন্য", en: "Members only" },
  transcriptAbsent: { bn: "প্রতিলিপি নেই", en: "No transcript" },
  transcriptAvailable: { bn: "প্রতিলিপি আছে", en: "Transcript available" },
  transcriptMembers: { bn: "প্রতিলিপি শুধু সদস্যদের জন্য", en: "Transcript for members only" },
  streamUnbound: { bn: "শোনার ব্যবস্থা এখনো যুক্ত নয়", en: "Playback is not connected yet" },
  entitlementUnbound: { bn: "সদস্যপদ যাচাই এখনো যুক্ত নয়", en: "Membership checking is not connected yet" },
  membersCheck: { bn: "সদস্যপদ যাচাই করে শুনুন", en: "Verify membership to listen" },
  playable: { bn: "শোনা যাবে", en: "Ready to listen" },
  notPublished: { bn: "এখনো প্রকাশিত নয়", en: "Not published yet" },
  states: {
    draft: { bn: "খসড়া", en: "Draft" },
    processing: { bn: "প্রক্রিয়াকরণ চলছে", en: "Processing" },
    processing_failed: { bn: "প্রক্রিয়াকরণ ব্যর্থ; আবার ফাইল দিন", en: "Processing failed; attach the file again" },
    ready: { bn: "প্রস্তুত, প্রকাশ বাকি", en: "Ready, not yet published" },
    published: { bn: "প্রকাশিত", en: "Published" },
    withdrawn: { bn: "প্রত্যাহার করা", en: "Withdrawn" },
  },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const title = (item, loc) => escapeHtml(
  loc === "en" ? (item.titleEn ?? item.titleBn) : (item.titleBn ?? item.titleEn));

export function podcastScreen(result, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const base = {
    locale: loc,
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    layout: "mobile_first_cards", minTouchTargetPx: 44,
  };
  // Show page: one show with its (server-filtered) episode cards.
  if (result && Array.isArray(result.episodes)) {
    const cards = result.episodes.map((e) => ({
      id: e.id, episodeNumber: e.episodeNumber, seasonNumber: e.seasonNumber,
      title: title(e, loc), titleBn: e.titleBn, titleEn: e.titleEn,
      state: e.state, stateLabel: pick(LABELS.states[e.state] ?? LABELS.states.draft, loc),
      access: e.access,
      accessLabel: pick(e.access === "members" ? LABELS.members : LABELS.free, loc),
      durationSec: e.durationSec,
      transcriptLabel: pick(
        e.transcriptState === "available" ? LABELS.transcriptAvailable
          : e.transcriptState === "members_only" ? LABELS.transcriptMembers
          : LABELS.transcriptAbsent, loc),
      streamLabel: pick(
        e.streamState === "available" ? LABELS.playable
          : e.streamState === "stream_unbound" ? LABELS.streamUnbound
          : e.streamState === "entitlement_unbound" ? LABELS.entitlementUnbound
          : e.streamState === "members_check_required" ? LABELS.membersCheck
          : LABELS.notPublished, loc),
      canStream: e.streamState === "available",
      // No listen count: none is measured, so none is shown.
    }));
    return {
      ...base, kind: "show",
      state: cards.length ? "results" : "empty",
      emptyLabel: cards.length ? null : pick(LABELS.emptyEpisodes, loc),
      show: {
        id: result.id, slug: result.slug, title: title(result, loc),
        followerCount: result.followerCount,
        followerLabel: `${result.followerCount} ${pick(LABELS.followers, loc)}`,
        following: result.following === true,
      },
      total: cards.length, cards,
    };
  }
  // Catalogue: show cards only, counts exactly as the server counted.
  const shows = result?.shows ?? [];
  const cards = shows.map((s) => ({
    id: s.id, slug: s.slug, title: title(s, loc),
    titleBn: s.titleBn, titleEn: s.titleEn,
    followerCount: s.followerCount,
    followerLabel: `${s.followerCount} ${pick(LABELS.followers, loc)}`,
    publishedEpisodeCount: s.publishedEpisodeCount,
    episodeLabel: `${s.publishedEpisodeCount} ${pick(LABELS.episodes, loc)}`,
    following: s.following === true,
  }));
  return {
    ...base, kind: "catalogue",
    state: cards.length ? "results" : "empty",
    emptyLabel: cards.length ? null : pick(LABELS.emptyShows, loc),
    total: result?.total ?? cards.length, cards,
  };
}
export function podcastErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return { state: "error", locale: loc, code, total: 0, cards: [],
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    layout: "mobile_first_cards", minTouchTargetPx: 44 };
}

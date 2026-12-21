// Screen models (step 518): the ad card always carries the text
// label বিজ্ঞাপন / Advertisement (never colour-only, never hidden in
// a corner), the advertiser's name, and viewer controls (hide this
// advertiser, report). An empty slot is an honest empty model with
// no fake ad. Campaign/report/queue screens show only recorded
// numbers; uncollected funding says so in both languages. Pure
// models, bn+en labels both carried, mobile-first, touch >= 44px,
// reserved slot so an ad never covers the page's primary action.
const LABELS = {
  ad: { bn: "বিজ্ঞাপন", en: "Advertisement" },
  sponsoredBy: { bn: "বিজ্ঞাপনদাতা", en: "Advertiser" },
  hideAdvertiser: { bn: "এই বিজ্ঞাপনদাতার বিজ্ঞাপন লুকান",
    en: "Hide ads from this advertiser" },
  reportAd: { bn: "বিজ্ঞাপন সম্পর্কে অভিযোগ করুন", en: "Report this ad" },
  emptySlot: { bn: "এখানে এখন কোনো বিজ্ঞাপন নেই",
    en: "No advertisement here right now" },
  campaignsTitle: { bn: "আমার বিজ্ঞাপন প্রচার", en: "My ad campaigns" },
  campaignsEmpty: { bn: "এখনো কোনো প্রচার তৈরি হয়নি",
    en: "No campaigns created yet" },
  queueTitle: { bn: "বিজ্ঞাপন অনুমোদনের তালিকা",
    en: "Ad approval queue" },
  queueEmpty: { bn: "অনুমোদনের জন্য কিছু নেই",
    en: "Nothing waiting for approval" },
  approve: { bn: "অনুমোদন করুন", en: "Approve" },
  reject: { bn: "প্রত্যাখ্যান করুন", en: "Reject" },
  reportTitle: { bn: "প্রচারের প্রতিবেদন", en: "Campaign report" },
  impressions: { bn: "প্রদর্শন", en: "Impressions" },
  clicks: { bn: "ক্লিক", en: "Clicks" },
  spent: { bn: "খরচ (ক্ষুদ্র এককে)", en: "Spent (minor units)" },
  notCollected: { bn: "অর্থ এখনো সংগ্রহ হয়নি",
    en: "No money collected yet" },
  status: { bn: "অবস্থা", en: "Status" },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const both = (e, locale) =>
  ({ label: pick(e, locale), labels: { bn: e.bn, en: e.en } });

export function screenForAdSlot(result, locale = "bn") {
  if (!result?.served || !result.ad) {
    return {
      state: "empty", layout: "mobile_first_single_column",
      reservedSlot: true, coversPrimaryAction: false,
      emptyLabel: both(LABELS.emptySlot, locale),
      adLabel: both(LABELS.ad, locale),
      minTouchTargetPx: 44,
    };
  }
  const ad = result.ad;
  return {
    state: "ad", layout: "mobile_first_single_column",
    reservedSlot: true, coversPrimaryAction: false,
    isAd: true,
    // The label is part of the card model itself, so a renderer
    // cannot drop it without dropping the ad.
    adLabel: both(LABELS.ad, locale),
    advertiser: { name: ad.advertiserName,
      fieldLabel: both(LABELS.sponsoredBy, locale) },
    headline: ad.headline, body: ad.body,
    image: ad.imageUrl
      ? { url: ad.imageUrl, alt: ad.imageAlt,
          fallbackText: ad.headline }
      : null,
    actions: {
      hideAdvertiser: both(LABELS.hideAdvertiser, locale),
      reportAd: both(LABELS.reportAd, locale),
    },
    minTouchTargetPx: 44,
  };
}

export function screenForCampaigns(campaigns = [], locale = "bn") {
  return {
    state: campaigns.length ? "list" : "empty",
    layout: "mobile_first_single_column",
    ...both(LABELS.campaignsTitle, locale),
    emptyLabel: campaigns.length ? null : both(LABELS.campaignsEmpty, locale),
    fields: { status: both(LABELS.status, locale) },
    items: campaigns.map((c) => ({
      campaignId: c.campaignId, status: c.status, category: c.category,
      headline: c.creative.headline,
      fundingStatus: c.fundingStatus,
      fundingLabel: c.fundingStatus === "not_collected"
        ? both(LABELS.notCollected, locale) : null,
    })),
    count: campaigns.length, minTouchTargetPx: 44,
  };
}

export function screenForQueue(campaigns = [], locale = "bn") {
  return {
    state: campaigns.length ? "queue" : "empty",
    layout: "mobile_first_single_column",
    ...both(LABELS.queueTitle, locale),
    emptyLabel: campaigns.length ? null : both(LABELS.queueEmpty, locale),
    actions: { approve: both(LABELS.approve, locale),
      reject: both(LABELS.reject, locale) },
    items: campaigns.map((c) => ({
      campaignId: c.campaignId, category: c.category,
      headline: c.creative.headline, body: c.creative.body,
      advertiserName: c.creative.advertiserName,
      destinationUrl: c.creative.destinationUrl,
      placements: [...c.placements],
    })),
    count: campaigns.length, minTouchTargetPx: 44,
  };
}

export function screenForReport(report, locale = "bn") {
  return {
    state: "report", layout: "mobile_first_single_column",
    ...both(LABELS.reportTitle, locale),
    source: report.source,
    rows: [
      { field: "impressions", ...both(LABELS.impressions, locale),
        value: report.impressions.valid },
      { field: "clicks", ...both(LABELS.clicks, locale),
        value: report.clicks.valid },
      { field: "spentMinor", ...both(LABELS.spent, locale),
        value: report.spentMinor },
    ],
    ctr: report.ctr,
    fundingLabel: report.fundingStatus === "not_collected"
      ? both(LABELS.notCollected, locale) : null,
    minTouchTargetPx: 44,
  };
}

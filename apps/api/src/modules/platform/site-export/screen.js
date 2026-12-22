// ধাপ ৯৯৮ পর্দা-মডেল: রপ্তানি চাওয়া, অবস্থা, ইতিহাস ও নামানো —
// সার্ভার যা দিয়েছে ঠিক তাই। একটিমাত্র বাংলা|EN নিয়ন্ত্রণ,
// মোবাইল-প্রথম কার্ড। পোর্ট অসংযুক্ত থাকলে সৎ pending অবস্থা
// স্পষ্ট; ভুয়া নামানোর বোতাম বা সময়ের প্রতিশ্রুতি নেই।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "আমার সাইট রপ্তানি", en: "Export my site" },
  pending: { bn: "অপেক্ষমাণ — প্যাকেজ এখনো তৈরি নয়", en: "Pending — package not ready yet" },
  processing: { bn: "তৈরি হচ্ছে", en: "Being prepared" },
  ready: { bn: "প্রস্তুত — নামানো যাবে", en: "Ready — can be downloaded" },
  failed: { bn: "ব্যর্থ — আবার চেষ্টা করা যাবে", en: "Failed — can be retried" },
  expired: { bn: "মেয়াদ শেষ — নতুন রপ্তানি করুন", en: "Expired — request a new export" },
  revoked: { bn: "প্রত্যাহার করা", en: "Revoked" },
  deletion_pending: { bn: "প্রত্যাহার করা — ফাইল মোছা বাকি", en: "Revoked — file deletion pending" },
  empty: { bn: "এখনো কোনো রপ্তানি নেই; ধরন বেছে অনুরোধ করুন।", en: "No exports yet; choose a format and request one." },
  request: { bn: "রপ্তানি চান", en: "Request export" },
  status: { bn: "রপ্তানির অবস্থা", en: "Export status" },
  history: { bn: "রপ্তানি ইতিহাস", en: "Export history" },
  download: { bn: "নামান", en: "Download" },
  revoke: { bn: "প্রত্যাহার করুন", en: "Revoke" },
  excluded: { bn: "বাদ পড়া আইটেম (কারণসহ)", en: "Excluded items (with reasons)" },
  checksum: { bn: "চেকসাম দিয়ে অখণ্ডতা যাচাই করুন", en: "Verify integrity with the checksum" },
  portUnbound: { bn: "রপ্তানির ব্যবস্থা পুরোপুরি সংযুক্ত নয়; প্যাকেজ প্রস্তুত হলে এখানেই দেখা যাবে।", en: "Export preparation is not fully connected; the package will appear here when ready." },
  frozen: { bn: "নতুন রপ্তানি ও নামানো বন্ধ; প্রত্যাহার চলবে।", en: "New exports and downloads are disabled; revoking still works." },
  sensitiveNote: { bn: "পাসওয়ার্ড, গোপন চাবি, টোকেন ও অন্যের ব্যক্তিগত তথ্য রপ্তানিতে থাকে না।", en: "Passwords, secret keys, tokens and other people's personal data are never included." },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });

export function siteExportScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const portsBound = data?.siteBound && data?.collectorBound
    && data?.storageBound;
  const cards = (data?.exports ?? []).map((j) => ({
    exportId: j.exportId, siteId: j.siteId, siteKind: j.siteKind,
    format: j.format, status: j.status,
    statusLabel: pick(LABELS[j.status] ?? LABELS.pending, loc),
    itemCount: j.itemCount, excludedCount: j.excludedCount,
    exclusions: j.exclusions, checksum: j.checksum,
    sizeBytes: j.sizeBytes, pendingReason: j.pendingReason,
    failureReason: j.failureReason,
    downloadAvailable: j.downloadAvailable,
    downloadLabel: j.downloadAvailable ? pick(LABELS.download, loc) : null,
    canRevoke: !["revoked", "deletion_pending"].includes(j.status),
    revokeLabel: pick(LABELS.revoke, loc),
  }));
  return {
    state: cards.length ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    role: data?.role ?? "site_owner",
    siteId: data?.siteId ?? null, siteKind: data?.siteKind ?? null,
    sections: [
      { key: "request", label: pick(LABELS.request, loc) },
      { key: "status", label: pick(LABELS.status, loc) },
      { key: "history", label: pick(LABELS.history, loc) },
      { key: "download", label: pick(LABELS.download, loc) },
    ],
    emptyLabel: cards.length ? null : pick(LABELS.empty, loc),
    formatOptions: [...(data?.formats ?? [])],
    excludedLabel: pick(LABELS.excluded, loc),
    checksumLabel: pick(LABELS.checksum, loc),
    sensitiveNote: pick(LABELS.sensitiveNote, loc),
    exportCards: cards,
    portsBound: !!portsBound,
    portLabel: portsBound ? null : pick(LABELS.portUnbound, loc),
    writesFrozen: data?.writesFrozen ?? false,
    frozenLabel: data?.writesFrozen ? pick(LABELS.frozen, loc) : null,
    auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44,
    live: false,
  };
}
export function siteExportErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, exportCards: [],
    formatOptions: [], languageToggle: toggle(loc), auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44, live: false,
  };
}

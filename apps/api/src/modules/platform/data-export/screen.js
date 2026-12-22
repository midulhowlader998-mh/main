// ধাপ ৮৩৮ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড। পোর্ট অসংযুক্ত থাকলে
// সৎ pending অবস্থা স্পষ্ট; ভুয়া নামানোর বোতাম বা সময়ের
// প্রতিশ্রুতি পর্দায় নেই।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "আমার তথ্য রপ্তানি", en: "Export my data" },
  pending: { bn: "অপেক্ষমাণ — ফাইল এখনো তৈরি নয়", en: "Pending — file not ready yet" },
  processing: { bn: "তৈরি হচ্ছে", en: "Being prepared" },
  ready: { bn: "প্রস্তুত — নামানো যাবে", en: "Ready — can be downloaded" },
  link_issued: { bn: "নামানোর লিংক দেওয়া হয়েছে", en: "Download link issued" },
  failed: { bn: "ব্যর্থ — আবার চেষ্টা করা যাবে", en: "Failed — can be retried" },
  expired: { bn: "মেয়াদ শেষ — নতুন রপ্তানি করুন", en: "Expired — request a new export" },
  revoked: { bn: "প্রত্যাহার করা", en: "Revoked" },
  deletion_pending: { bn: "প্রত্যাহার করা — ফাইল মোছা বাকি", en: "Revoked — file deletion pending" },
  empty: { bn: "এখনো কোনো রপ্তানি নেই; পরিধি বেছে অনুরোধ করুন।", en: "No exports yet; choose a scope and request one." },
  scope: { bn: "রপ্তানির পরিধি", en: "Export scope" },
  personal: { bn: "শুধু আমার তথ্য", en: "Only my data" },
  tenant: { bn: "আমার প্রতিষ্ঠানের তথ্য", en: "My organisation's data" },
  download: { bn: "নামান", en: "Download" },
  revoke: { bn: "প্রত্যাহার করুন", en: "Revoke" },
  portUnbound: { bn: "রপ্তানির ব্যবস্থা পুরোপুরি সংযুক্ত নয়; ফাইল প্রস্তুত হলে এখানেই দেখা যাবে।", en: "Export delivery is not fully connected; the file will appear here when ready." },
  frozen: { bn: "নতুন রপ্তানি ও নামানো বন্ধ; প্রত্যাহার চলবে।", en: "New exports and downloads are disabled; revoking still works." },
  sensitiveNote: { bn: "পাসওয়ার্ড, টোকেন ও অন্যের তথ্য রপ্তানিতে থাকে না; সংবেদনশীল তথ্য ঢাকা থাকে।", en: "Passwords, tokens and other people's data are never included; sensitive details are masked." },
};
const SCOPE_LABELS = {
  profile: { bn: "প্রোফাইল", en: "Profile" },
  content: { bn: "বিষয়বস্তু", en: "Content" },
  files_metadata: { bn: "ফাইলের বিবরণ", en: "File details" },
  orders: { bn: "অর্ডার", en: "Orders" },
  activity: { bn: "কার্যকলাপ", en: "Activity" },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });

export function dataExportScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const selected = data?.selected ?? null;
  const portsBound = data?.collectorBound && data?.storageBound
    && data?.deliveryBound;
  return {
    state: (data?.exports ?? []).length ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    role: data?.role ?? "member",
    emptyLabel: (data?.exports ?? []).length
      ? null : pick(LABELS.empty, loc),
    scopeLabel: pick(LABELS.scope, loc),
    scopeOptions: (data?.scopes ?? []).map((s) => ({
      scope: s, label: pick(SCOPE_LABELS[s] ?? SCOPE_LABELS.profile, loc),
    })),
    subjectOptions: [
      { subjectType: "personal", label: pick(LABELS.personal, loc) },
      ...(data?.role === "tenant_admin"
        ? [{ subjectType: "tenant", label: pick(LABELS.tenant, loc) }]
        : []),
    ],
    formatOptions: [...(data?.formats ?? [])],
    sensitiveNote: pick(LABELS.sensitiveNote, loc),
    exportCards: (data?.exports ?? []).map((j) => ({
      exportId: j.exportId, subjectType: j.subjectType,
      subjectLabel: pick(LABELS[j.subjectType] ?? LABELS.personal, loc),
      scopes: [...j.scopes],
      scopeLabels: j.scopes.map(
        (s) => pick(SCOPE_LABELS[s] ?? SCOPE_LABELS.profile, loc)),
      format: j.format, status: j.status,
      statusLabel: pick(LABELS[j.status] ?? LABELS.pending, loc),
      recordCount: j.recordCount, sizeBytes: j.sizeBytes,
      pendingReason: j.pendingReason,
      failureReason: j.failureReason,
      downloadAvailable: j.downloadAvailable,
      downloadLabel: j.downloadAvailable
        ? pick(LABELS.download, loc) : null,
      canRevoke: !["revoked", "processing"].includes(j.status)
        && (j.requestedBy === data?.actorId
          || data?.role === "super_admin"
          || (data?.role === "tenant_admin"
            && j.subjectType === "tenant")),
      revokeLabel: pick(LABELS.revoke, loc),
      selected: selected?.exportId === j.exportId,
    })),
    selectedExportId: selected?.exportId ?? null,
    portsBound: !!portsBound,
    portLabel: portsBound ? null : pick(LABELS.portUnbound, loc),
    writesFrozen: data?.writesFrozen ?? false,
    frozenLabel: data?.writesFrozen ? pick(LABELS.frozen, loc) : null,
    auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44,
    live: false,
  };
}

export function dataExportErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, exportCards: [],
    scopeOptions: [], languageToggle: toggle(loc), auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44, live: false,
  };
}

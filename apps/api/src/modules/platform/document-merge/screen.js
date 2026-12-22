// ধাপ ৮৪৮ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড। পোর্ট অসংযুক্ত থাকলে
// সৎ pending অবস্থা স্পষ্ট; ভুয়া নামানোর বোতাম বা সময়ের
// প্রতিশ্রুতি পর্দায় নেই।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "নথি মিলন", en: "Document merge" },
  pending: { bn: "অপেক্ষমাণ — নথি এখনো তৈরি নয়", en: "Pending — document not ready yet" },
  processing: { bn: "তৈরি হচ্ছে", en: "Being prepared" },
  ready: { bn: "প্রস্তুত — নামানো যাবে", en: "Ready — can be downloaded" },
  failed: { bn: "ব্যর্থ — আবার চেষ্টা করা যাবে", en: "Failed — can be retried" },
  expired: { bn: "মেয়াদ শেষ — নতুন নথি করুন", en: "Expired — create a new document" },
  revoked: { bn: "প্রত্যাহার করা", en: "Revoked" },
  deletion_pending: { bn: "প্রত্যাহার করা — নথি মোছা বাকি", en: "Revoked — document deletion pending" },
  active: { bn: "চলমান ছাঁচ", en: "Active template" },
  archived: { bn: "সংরক্ষিত ছাঁচ", en: "Archived template" },
  empty: { bn: "এখনো কোনো নথি নেই; ছাঁচ বেছে নথি তৈরি করুন।", en: "No documents yet; choose a template and create one." },
  templates: { bn: "ছাঁচ", en: "Templates" },
  personal: { bn: "শুধু আমার তথ্য", en: "Only my data" },
  tenant: { bn: "আমার প্রতিষ্ঠানের তথ্য", en: "My organisation's data" },
  download: { bn: "নামান", en: "Download" },
  revoke: { bn: "প্রত্যাহার করুন", en: "Revoke" },
  archive: { bn: "ছাঁচ সংরক্ষণ করুন", en: "Archive template" },
  portUnbound: { bn: "নথি তৈরির ব্যবস্থা পুরোপুরি সংযুক্ত নয়; নথি প্রস্তুত হলে এখানেই দেখা যাবে।", en: "Document preparation is not fully connected; the document will appear here when ready." },
  frozen: { bn: "নতুন ছাঁচ, নথি ও নামানো বন্ধ; প্রত্যাহার চলবে।", en: "New templates, documents and downloads are disabled; revoking still works." },
  safeNote: { bn: "ছাঁচে স্ক্রিপ্ট বা বাইরের লিংক থাকে না; অন্যের তথ্য নথিতে মেশে না।", en: "Templates contain no scripts or external links; other people's data is never merged in." },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });

export function documentMergeScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const selected = data?.selected ?? null;
  const portsBound = data?.dataBound && data?.renderBound
    && data?.storageBound;
  return {
    state: (data?.jobs ?? []).length ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    role: data?.role ?? "member",
    emptyLabel: (data?.jobs ?? []).length
      ? null : pick(LABELS.empty, loc),
    templatesLabel: pick(LABELS.templates, loc),
    templateCards: (data?.templates ?? []).map((t) => ({
      templateId: t.templateId, name: t.name,
      subjectType: t.subjectType,
      subjectLabel: pick(LABELS[t.subjectType] ?? LABELS.personal, loc),
      status: t.status,
      statusLabel: pick(LABELS[t.status] ?? LABELS.active, loc),
      fields: [...t.fields],
      canUse: t.status === "active"
        && ["member", "tenant_admin"].includes(data?.role),
      canArchive: t.status === "active"
        && (t.createdBy === data?.actorId
          || (data?.role === "tenant_admin"
            && t.subjectType === "tenant")),
      archiveLabel: pick(LABELS.archive, loc),
    })),
    subjectOptions: [
      { subjectType: "personal", label: pick(LABELS.personal, loc) },
      ...(data?.role === "tenant_admin"
        ? [{ subjectType: "tenant", label: pick(LABELS.tenant, loc) }]
        : []),
    ],
    formatOptions: [...(data?.formats ?? [])],
    safeNote: pick(LABELS.safeNote, loc),
    jobCards: (data?.jobs ?? []).map((j) => ({
      jobId: j.jobId, templateId: j.templateId,
      templateName: j.templateName, subjectType: j.subjectType,
      subjectLabel: pick(LABELS[j.subjectType] ?? LABELS.personal, loc),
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
      selected: selected?.jobId === j.jobId,
    })),
    selectedJobId: selected?.jobId ?? null,
    portsBound: !!portsBound,
    portLabel: portsBound ? null : pick(LABELS.portUnbound, loc),
    writesFrozen: data?.writesFrozen ?? false,
    frozenLabel: data?.writesFrozen ? pick(LABELS.frozen, loc) : null,
    auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44,
    live: false,
  };
}

export function documentMergeErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, templateCards: [], jobCards: [],
    languageToggle: toggle(loc), auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44, live: false,
  };
}

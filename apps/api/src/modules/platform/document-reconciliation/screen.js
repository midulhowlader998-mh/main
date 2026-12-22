// ধাপ ৮৪৮ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড: নথির তালিকা, অমিলের
// প্রতিবেদন, দাবি ধরে যাচাই ও সংশোধনের ইতিহাস। অযাচাইকৃত দাবি
// সৎভাবে অযাচাইকৃতই দেখায়; নমুনা মিললেও পুরো নথি সঠিক নয়।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "নথি মিলন", en: "Document reconciliation" },
  open: { bn: "খোলা — মিলন বাকি", en: "Open — reconciliation outstanding" },
  blocked: { bn: "আটকানো — অমিল বা ত্রুটি আছে", en: "Blocked — mismatches or defects present" },
  reconciled: { bn: "মিলেছে — প্রতিটি দাবি যাচাই হয়েছে", en: "Reconciled — every claim verified" },
  withdrawn: { bn: "প্রত্যাহার করা — ইতিহাস রয়ে গেছে", en: "Withdrawn — history retained" },
  empty: { bn: "এখনো কোনো নথি তালিকাভুক্ত নেই; দাবি ছাড়া মিলন বলা যাবে না।", en: "No documents registered yet; nothing may be called reconciled without claims." },
  unverified: { bn: "অযাচাইকৃত — মিলেছে বলে গণ্য নয়", en: "Unverified — does not count as matched" },
  unknown: { bn: "অজানা — যাচাই-পোর্ট থেকে সত্য মেলেনি", en: "Unknown — the truth port gave no answer" },
  matched: { bn: "মিলেছে — সত্য-উৎসে যাচাইকৃত", en: "Matched — verified against the truth source" },
  mismatch: { bn: "অমিল — সংশোধন ও পুনঃযাচাই বাকি", en: "Mismatch — correction and re-verification outstanding" },
  unverifiedList: { bn: "অযাচাইকৃত দাবির তালিকা", en: "Unverified claims" },
  mismatchList: { bn: "অমিলের প্রতিবেদন", en: "Mismatch report" },
  history: { bn: "সংশোধনের ইতিহাস", en: "Correction history" },
  portUnbound: { bn: "কোড/API/পর্দা যাচাই-পোর্ট সংযুক্ত নয়; সব দাবি অজানা/অযাচাইকৃত, মিলন বন্ধ।", en: "The code/API/screen truth port is not connected; all claims are unknown/unverified and reconciliation is closed." },
  frozen: { bn: "নতুন নথি, দাবি ও যাচাই বন্ধ; আটকানো ও প্রত্যাহার চলবে।", en: "New documents, claims and verification are disabled; blocking and withdrawing still work." },
  sample: { bn: "নমুনা মিললেই পুরো নথি সঠিক নয় — প্রতিটি দাবি লাগবে।", en: "A matching sample does not certify the whole document — every claim is required." },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });

export function documentReconciliationScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const doc = data?.doc ?? null;
  return {
    state: doc ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    role: data?.role ?? "member",
    emptyLabel: doc ? null : pick(LABELS.empty, loc),
    docCards: (data?.docs ?? []).map((d) => ({
      docKey: d.docKey,
      title: escapeHtml(loc === "en" ? d.titleEn : d.titleBn),
      titleBn: d.titleBn, titleEn: d.titleEn,
      status: d.status,
      statusLabel: pick(LABELS[d.status] ?? LABELS.open, loc),
      docVersion: d.docVersion, counts: d.counts,
      reconciled: d.reconciled,
      selected: doc?.docKey === d.docKey,
    })),
    title: doc ? escapeHtml(loc === "en"
      ? doc.titleEn : doc.titleBn) : null,
    status: doc?.status ?? null,
    statusLabel: doc
      ? pick(LABELS[doc.status] ?? LABELS.open, loc) : null,
    counts: doc?.counts ?? null,
    reconciled: doc?.reconciled ?? false,
    sampleLabel: pick(LABELS.sample, loc),
    claimCards: (doc?.claims ?? []).map((c) => ({
      claimId: c.claimId, kind: c.kind, status: c.status,
      statusLabel: pick(LABELS[c.status] ?? LABELS.unverified, loc),
      statement: escapeHtml(loc === "en"
        ? c.statementEn : c.statementBn),
      expectedRef: c.expectedRef,
      countsAsMatched: c.status === "matched",
    })),
    unverifiedLabel: pick(LABELS.unverifiedList, loc),
    unverifiedCards: (doc?.unverifiedClaims ?? []).map((u) => ({
      claimId: u.claimId, kind: u.kind, status: u.status,
      reason: u.reason ?? null,
    })),
    mismatchLabel: pick(LABELS.mismatchList, loc),
    mismatchCards: (doc?.mismatches ?? []).map((m) => ({
      mismatchId: m.mismatchId, claimId: m.claimId,
      category: m.category, finding: m.finding, status: m.status,
      expectedRef: m.expectedRef, actualRef: m.actualRef,
      truthSource: m.truthSource,
    })),
    historyLabel: pick(LABELS.history, loc),
    historyCards: (doc?.history ?? []).map((h) => ({
      seq: h.seq, action: h.action, actorId: h.actorId,
    })),
    canReconcile: doc?.canReconcile ?? false,
    truthPortBound: data?.truthPortBound ?? false,
    portLabel: data?.truthPortBound
      ? null : pick(LABELS.portUnbound, loc),
    writesFrozen: data?.writesFrozen ?? false,
    frozenLabel: data?.writesFrozen ? pick(LABELS.frozen, loc) : null,
    auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44,
    live: false,
  };
}

export function documentReconciliationErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, docCards: [],
    claimCards: [], unverifiedCards: [], mismatchCards: [],
    historyCards: [], languageToggle: toggle(loc),
    auditChain: false, layout: "mobile_first_cards",
    minTouchTargetPx: 44, live: false,
  };
}

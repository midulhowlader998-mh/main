// ধাপ ৭৯৮ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড, সৎ অপ্রমাণিত তালিকা।
// শর্তসাপেক্ষ পাসকে পূর্ণ পাস বলে দেখানো হয় না; পোর্ট অসংযুক্ত
// থাকলে সেই সৎ অবস্থা পর্দায় স্পষ্ট থাকে।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "প্রমাণের দরজা", en: "Proof gate" },
  open: { bn: "খোলা — প্রমাণ বাকি", en: "Open — proof outstanding" },
  blocked: { bn: "আটকানো — প্রমাণ অসম্পূর্ণ", en: "Blocked — proof incomplete" },
  passed: { bn: "পাস — স্বতন্ত্র যাচাইয়ে প্রমাণিত", en: "Passed — independently verified" },
  conditionally_passed: { bn: "শর্তসাপেক্ষ — পূর্ণ প্রমাণ তবু বাকি, প্রকাশ নয়", en: "Conditional — full proof still required, not a release" },
  withdrawn: { bn: "প্রত্যাহার করা", en: "Withdrawn" },
  empty: { bn: "এখনো কোনো দাবি/দরজা নেই; প্রমাণ ছাড়া সম্পন্ন বলা যাবে না।", en: "No claims/gates yet; nothing may be called done without proof." },
  unproven: { bn: "অপ্রমাণিত অংশ", en: "Unproven items" },
  verified: { bn: "যাচাইকৃত প্রমাণ", en: "Verified evidence" },
  unverified: { bn: "অযাচাইকৃত — প্রমাণ হিসেবে গণ্য নয়", en: "Unverified — does not count as proof" },
  lost: { bn: "হারানো প্রমাণ — দরজা আবার খুলেছে", en: "Lost evidence — gate reopened" },
  revoked: { bn: "প্রত্যাহার করা প্রমাণ", en: "Revoked evidence" },
  portUnbound: { bn: "প্রমাণ-যাচাই সংযুক্ত নয়; সব প্রমাণ অযাচাইকৃত, দরজা বন্ধ।", en: "Evidence verification is not connected; all evidence is unverified and the gate stays closed." },
  frozen: { bn: "নতুন দাবি, প্রমাণ ও পাস বন্ধ; আটকানো ও প্রত্যাহার চলবে।", en: "New claims, evidence and passes are disabled; blocking and revoking still work." },
  releaseYes: { bn: "প্রকাশের প্রমাণ আছে", en: "Release proof present" },
  releaseNo: { bn: "প্রকাশ আটকানো — প্রমাণ অসম্পূর্ণ", en: "Release blocked — proof incomplete" },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });

export function proofGateScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const gate = data?.gate ?? null;
  return {
    state: gate ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    role: data?.role ?? "member",
    emptyLabel: gate ? null : pick(LABELS.empty, loc),
    gateCards: (data?.gates ?? []).map((g) => ({
      gateKey: g.gateKey,
      title: escapeHtml(loc === "en" ? g.titleEn : g.titleBn),
      titleBn: g.titleBn, titleEn: g.titleEn,
      status: g.status,
      statusLabel: pick(LABELS[g.status] ?? LABELS.open, loc),
      subjectVersion: g.subjectVersion,
      unprovenCount: g.unproven.length,
      releaseAllowed: g.releaseAllowed,
      releaseLabel: pick(g.releaseAllowed
        ? LABELS.releaseYes : LABELS.releaseNo, loc),
      selected: gate?.gateKey === g.gateKey,
    })),
    title: gate ? escapeHtml(loc === "en"
      ? gate.titleEn : gate.titleBn) : null,
    status: gate?.status ?? null,
    statusLabel: gate
      ? pick(LABELS[gate.status] ?? LABELS.open, loc) : null,
    work: gate ? escapeHtml(loc === "en"
      ? gate.workEn : gate.workBn) : null,
    outcome: gate ? escapeHtml(loc === "en"
      ? gate.outcomeEn : gate.outcomeBn) : null,
    observedWhere: gate ? escapeHtml(loc === "en"
      ? gate.observedWhereEn : gate.observedWhereBn) : null,
    subjectVersion: gate?.subjectVersion ?? null,
    requiredEvidenceTypes: gate?.requiredEvidenceTypes ?? [],
    evidenceCards: (gate?.evidence ?? []).map((e) => ({
      evidenceId: e.evidenceId, type: e.type, status: e.status,
      statusLabel: pick(LABELS[e.status] ?? LABELS.unverified, loc),
      summary: escapeHtml(loc === "en" ? e.summaryEn : e.summaryBn),
      countsAsProof: e.status === "verified",
    })),
    unprovenLabel: pick(LABELS.unproven, loc),
    unprovenCards: (gate?.unproven ?? []).map((u) => ({
      kind: u.kind, type: u.type ?? null,
      evidenceId: u.evidenceId ?? null, reason: u.reason ?? null,
    })),
    releaseAllowed: gate?.releaseAllowed ?? false,
    releaseLabel: gate ? pick(gate.releaseAllowed
      ? LABELS.releaseYes : LABELS.releaseNo, loc) : null,
    fullProofStillRequired: gate?.fullProofStillRequired ?? true,
    canPass: gate?.canPass ?? false,
    evidencePortBound: data?.evidencePortBound ?? false,
    portLabel: data?.evidencePortBound
      ? null : pick(LABELS.portUnbound, loc),
    writesFrozen: data?.writesFrozen ?? false,
    frozenLabel: data?.writesFrozen ? pick(LABELS.frozen, loc) : null,
    auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44,
    live: false,
  };
}

export function proofGateErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, gateCards: [],
    evidenceCards: [], unprovenCards: [],
    languageToggle: toggle(loc), auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44, live: false,
  };
}

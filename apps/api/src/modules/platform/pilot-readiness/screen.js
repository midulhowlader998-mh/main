// ধাপ ৮০৩ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড, সৎ not_ready অবস্থা।
// ready মানেই পাইলট চলছে নয় — সেই লেখা সবসময় থাকে। সদস্যের
// পরিচয় শুধু কর্মীর পর্দায়; খোলার বোতাম gate পাস ছাড়া সক্রিয় নয়।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "পাইলট প্রস্তুতি", en: "Pilot readiness" },
  empty: { bn: "এখনো কোনো পাইলট দল নেই; প্রস্তুতি শুরুই হয়নি।", en: "No pilot cohort yet; preparation has not started." },
  notReady: { bn: "প্রস্তুত নয় — সব বাধ্যতামূলক শর্ত প্রমাণসহ পূর্ণ হয়নি।", en: "Not ready — not every mandatory condition is proven." },
  ready: { bn: "প্রস্তুতি-গেট পাস; তবু পাইলট চলছে বা সফল — এমন প্রমাণ নয়।", en: "Readiness gate passed; still not proof a pilot is running or succeeding." },
  draft: { bn: "খসড়া — খোলা হয়নি", en: "Draft — not open" },
  open: { bn: "খোলা", en: "Open" },
  closed: { bn: "বন্ধ", en: "Closed" },
  pending: { bn: "বাকি", en: "Pending" },
  passed: { bn: "প্রমাণসহ পূর্ণ", en: "Proven" },
  failed: { bn: "অপূর্ণ", en: "Failed" },
  unknown: { bn: "অজানা — প্রমাণ যাচাই হয়নি", en: "Unknown — evidence not verified" },
  frozen: { bn: "নতুন লেখা বন্ধ আছে; প্রত্যাহার, অস্বীকার ও দল বন্ধ চলবে।", en: "New writes are disabled; withdrawal, declining and closing still work." },
  withdraw: { bn: "সম্মতি প্রত্যাহার", en: "Withdraw consent" },
  openCohort: { bn: "দল খুলুন", en: "Open cohort" },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });

export function pilotReadinessScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const cohort = data?.cohort ?? null;
  const readiness = data?.readiness ?? null;
  const mine = cohort?.myMembership ?? null;
  return {
    state: cohort ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    role: data?.role ?? "pilot_member",
    emptyLabel: cohort ? null : pick(LABELS.empty, loc),
    cohortCards: (data?.cohorts ?? []).map((c) => ({
      id: c.id, status: c.status,
      statusLabel: pick(LABELS[c.status] ?? LABELS.draft, loc),
      name: escapeHtml(loc === "en" ? c.nameEn : c.nameBn),
      nameBn: c.nameBn, nameEn: c.nameEn,
      services: c.services, counts: c.counts,
      selected: c.id === cohort?.id,
    })),
    cohortId: cohort?.id ?? null,
    cohortStatus: cohort?.status ?? null,
    readinessStatus: readiness?.status ?? null,
    readinessLabel: !readiness ? null
      : pick(readiness.ready ? LABELS.ready : LABELS.notReady, loc),
    readinessCounts: readiness ? {
      passed: readiness.passed, failed: readiness.failed,
      pending: readiness.pending, unknown: readiness.unknown,
      total: readiness.total } : null,
    checklistCards: (readiness?.items ?? []).map((i) => ({
      key: i.key, state: i.state,
      name: escapeHtml(loc === "en" ? i.nameEn : i.nameBn),
      nameBn: i.nameBn, nameEn: i.nameEn,
      stateLabel: pick(LABELS[i.state] ?? LABELS.pending, loc),
      evidenceRef: i.evidenceRef,
      canSet: Boolean(data?.staff) && !data?.writesFrozen
        && cohort?.status !== "closed",
    })),
    memberCards: data?.staff ? (data?.members ?? []).map((m) => ({
      memberActorId: m.memberActorId, status: m.status,
      consentCurrent: m.consentCurrent })) : [],
    myStatus: mine?.status ?? null,
    canWithdraw: mine?.status === "consented",
    withdrawLabel: pick(LABELS.withdraw, loc),
    // অর্ধেক প্রস্তুতিতে খোলার বোতাম সক্রিয়ই হয় না।
    canOpen: Boolean(data?.staff) && cohort?.status === "draft"
      && readiness?.ready === true && !data?.writesFrozen,
    openLabel: pick(LABELS.openCohort, loc),
    writesFrozen: data?.writesFrozen ?? false,
    frozenLabel: data?.writesFrozen ? pick(LABELS.frozen, loc) : null,
    realPilotProven: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44,
    live: false,
  };
}

export function pilotReadinessErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, cohortCards: [],
    checklistCards: [], memberCards: [],
    languageToggle: toggle(loc), realPilotProven: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44, live: false,
  };
}

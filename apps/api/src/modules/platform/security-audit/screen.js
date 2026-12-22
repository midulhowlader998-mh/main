// ধাপ ৮২৩ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড। অপরীক্ষিত/অজানা খাত ও
// পোর্ট-অসংযুক্ত অবস্থা স্পষ্ট; বন্ধ মানেও "নিরাপদ" লেখা হয় না।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "নিরাপত্তা নিরীক্ষা", en: "Security audit" },
  not_audited: { bn: "নিরীক্ষা হয়নি — নিরাপদ বলা যাবে না", en: "Not audited — must not be called secure" },
  in_progress: { bn: "নিরীক্ষা চলছে — অপরীক্ষিত অংশ বাকি", en: "Audit in progress — untested areas remain" },
  blocked: { bn: "আটকানো — খোলা ত্রুটি বা অজানা খাত আছে", en: "Blocked — open findings or unknown checks remain" },
  closed: { bn: "বন্ধ — নির্ধারিত পরিধিতে খোলা ত্রুটি নেই, তবু নিরাপত্তার সনদ নয়", en: "Closed — no open findings within scope, still not a security certificate" },
  withdrawn: { bn: "প্রত্যাহার করা", en: "Withdrawn" },
  empty: { bn: "এখনো কোনো নিরীক্ষা নেই; নিরীক্ষা ছাড়া নিরাপদ বলা যাবে না।", en: "No audits yet; nothing may be called secure without an audit." },
  pass: { bn: "পাস", en: "Pass" },
  fail: { bn: "ফেল", en: "Fail" },
  unknown: { bn: "অজানা — পরীক্ষা হয়নি বলে গণ্য", en: "Unknown — counts as not tested" },
  not_checked: { bn: "পরীক্ষা হয়নি", en: "Not checked" },
  open: { bn: "খোলা ত্রুটি", en: "Open finding" },
  reopened: { bn: "আবার খোলা ত্রুটি", en: "Reopened finding" },
  remediation_claimed: { bn: "সংশোধনের দাবি — পুনঃপরীক্ষা বাকি", en: "Remediation claimed — retest pending" },
  verified_closed: { bn: "স্বতন্ত্র পুনঃপরীক্ষায় বন্ধ", en: "Closed by independent retest" },
  exception_approved: { bn: "ব্যতিক্রম অনুমোদিত — ত্রুটি বন্ধ নয়", en: "Exception approved — finding is not closed" },
  untested: { bn: "অপরীক্ষিত/অজানা খাত", en: "Untested or unknown checks" },
  portUnbound: { bn: "স্ক্যানার সংযুক্ত নয়; স্বয়ংক্রিয় খাত অজানা, নিরীক্ষা বন্ধ হবে না। বাইরের নিরীক্ষাও হয়নি।", en: "Scanner is not connected; automated checks are unknown and the audit cannot close. No external audit has taken place either." },
  frozen: { bn: "নতুন নিরীক্ষা, পরীক্ষা ও বন্ধ করা বন্ধ; আটকানো ও প্রত্যাহার চলবে।", en: "New audits, checks and closing are disabled; blocking and revoking still work." },
  gateYes: { bn: "গেট খোলা — পরিধিতে খোলা ত্রুটি নেই", en: "Gate open — no open findings within scope" },
  gateNo: { bn: "গেট বন্ধ — নিরীক্ষা অসম্পূর্ণ বা খোলা ত্রুটি আছে", en: "Gate closed — audit incomplete or open findings remain" },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });

export function securityAuditScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const run = data?.run ?? null;
  return {
    state: run ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    role: data?.role ?? "member",
    emptyLabel: run ? null : pick(LABELS.empty, loc),
    runCards: (data?.runs ?? []).map((r) => ({
      runKey: r.runKey,
      title: escapeHtml(loc === "en" ? r.titleEn : r.titleBn),
      titleBn: r.titleBn, titleEn: r.titleEn,
      status: r.status, verdict: r.verdict,
      statusLabel: pick(LABELS[r.status] ?? LABELS.not_audited, loc),
      subjectVersion: r.subjectVersion,
      openFindingCount: r.evaluation.openFindingCount,
      untestedCount: r.untested.length,
      gateAllowed: r.gateAllowed,
      gateLabel: pick(r.gateAllowed ? LABELS.gateYes : LABELS.gateNo, loc),
      secureClaim: false,
      selected: run?.runKey === r.runKey,
    })),
    title: run ? escapeHtml(loc === "en"
      ? run.titleEn : run.titleBn) : null,
    status: run?.status ?? null, verdict: run?.verdict ?? null,
    statusLabel: run
      ? pick(LABELS[run.status] ?? LABELS.not_audited, loc) : null,
    scope: run ? escapeHtml(loc === "en"
      ? run.scopeEn : run.scopeBn) : null,
    excluded: run ? escapeHtml(loc === "en"
      ? run.excludedEn : run.excludedBn) : null,
    subjectVersion: run?.subjectVersion ?? null,
    checklistVersion: run?.checklistVersion ?? null,
    scopeItems: run?.scopeItems ?? [],
    checkCards: (run?.checks ?? []).map((c) => ({
      category: c.category, state: c.state, method: c.method,
      stateLabel: pick(LABELS[c.state] ?? LABELS.not_checked, loc),
      reason: c.reason,
    })),
    findingCards: (run?.findings ?? []).map((f) => ({
      findingId: f.findingId, category: f.category,
      severity: f.severity, state: f.state,
      stateLabel: pick(LABELS[f.state] ?? LABELS.open, loc),
      title: escapeHtml(loc === "en" ? f.titleEn : f.titleBn),
      countsAsClosed: f.state === "verified_closed",
    })),
    untestedLabel: pick(LABELS.untested, loc),
    untestedCards: (run?.untested ?? []).map((category) => ({ category })),
    gateAllowed: run?.gateAllowed ?? false,
    gateLabel: run ? pick(run.gateAllowed
      ? LABELS.gateYes : LABELS.gateNo, loc) : null,
    canClose: run?.canClose ?? false,
    secureClaim: false, externalAudit: false, certification: null,
    scannerPortBound: data?.scannerPortBound ?? false,
    portLabel: data?.scannerPortBound
      ? null : pick(LABELS.portUnbound, loc),
    writesFrozen: data?.writesFrozen ?? false,
    frozenLabel: data?.writesFrozen ? pick(LABELS.frozen, loc) : null,
    auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44,
    live: false,
  };
}

export function securityAuditErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, runCards: [],
    checkCards: [], findingCards: [], untestedCards: [],
    secureClaim: false, externalAudit: false,
    languageToggle: toggle(loc), auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44, live: false,
  };
}

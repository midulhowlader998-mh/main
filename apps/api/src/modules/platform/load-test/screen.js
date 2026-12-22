// ধাপ ৮১৮ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড, সৎ অপ্রমাণিত তালিকা।
// চালানো হয়নি এমন পরীক্ষাকে ফলাফল বলে দেখানো হয় না; ধারণক্ষমতা
// অজানা থাকলে সেই লেবেলই থাকে, বানানো সংখ্যা নয়।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "বোঝা পরীক্ষা", en: "Load test" },
  planned: { bn: "পরিকল্পিত — এখনো প্রমাণ নয়", en: "Planned — not proof yet" },
  blocked: { bn: "আটকানো — ধারণক্ষমতা প্রমাণিত নয়", en: "Blocked — capacity not proven" },
  capacity_proven: { bn: "ধারণক্ষমতা প্রমাণিত — শুধু মাপা পরিসরে", en: "Capacity proven — measured scope only" },
  conditionally_accepted: { bn: "শর্তসাপেক্ষ গ্রহণ — ধারণক্ষমতা তবু অজানা", en: "Conditionally accepted — capacity still unknown" },
  withdrawn: { bn: "প্রত্যাহার করা", en: "Withdrawn" },
  empty: { bn: "এখনো কোনো পরিকল্পনা নেই; আসল পরীক্ষা চালানো হয়নি, ধারণক্ষমতা অজানা।", en: "No plans yet; no real load test has been run and capacity is unknown." },
  unproven: { bn: "অপ্রমাণিত অংশ", en: "Unproven items" },
  not_executed: { bn: "চালানো হয়নি — ফলাফল অজানা", en: "Not executed — result unknown" },
  executed: { bn: "চালানো হয়েছে — মাপা ফল", en: "Executed — measured result" },
  failed: { bn: "ব্যর্থ", en: "Failed" },
  aborted: { bn: "থামানো হয়েছে", en: "Aborted" },
  unknown: { bn: "অজানা — ফলাফল নিশ্চিত নয়", en: "Unknown — result not established" },
  runnerUnbound: { bn: "চালক সংযুক্ত নয়; কোনো পরীক্ষা চালানো হয়নি, ধারণক্ষমতা অজানা।", en: "No runner is connected; no test has been executed and capacity is unknown." },
  frozen: { bn: "নতুন পরিকল্পনা, চালানো ও অনুমোদন বন্ধ; আটকানো ও প্রত্যাহার চলবে।", en: "New plans, runs and approvals are disabled; blocking and revoking still work." },
  capacityYes: { bn: "ধারণক্ষমতার দাবি করা যায় — মাপা পরিসরে", en: "Capacity may be claimed — measured scope" },
  capacityNo: { bn: "ধারণক্ষমতা অজানা — দাবি করা যাবে না", en: "Capacity unknown — no claim allowed" },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });

export function loadTestScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const plan = data?.plan ?? null;
  return {
    state: plan ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    role: data?.role ?? "member",
    emptyLabel: plan ? null : pick(LABELS.empty, loc),
    planCards: (data?.plans ?? []).map((p) => ({
      planKey: p.planKey,
      title: escapeHtml(loc === "en" ? p.titleEn : p.titleBn),
      titleBn: p.titleBn, titleEn: p.titleEn,
      status: p.status,
      statusLabel: pick(LABELS[p.status] ?? LABELS.planned, loc),
      environment: p.environment, subjectVersion: p.subjectVersion,
      unprovenCount: p.unproven.length,
      capacity: p.capacity, capacityProven: p.capacityProven,
      capacityLabel: pick(p.capacityProven
        ? LABELS.capacityYes : LABELS.capacityNo, loc),
      selected: plan?.planKey === p.planKey,
    })),
    title: plan ? escapeHtml(loc === "en"
      ? plan.titleEn : plan.titleBn) : null,
    status: plan?.status ?? null,
    statusLabel: plan
      ? pick(LABELS[plan.status] ?? LABELS.planned, loc) : null,
    objective: plan ? escapeHtml(loc === "en"
      ? plan.objectiveEn : plan.objectiveBn) : null,
    scenario: plan ? escapeHtml(loc === "en"
      ? plan.scenarioEn : plan.scenarioBn) : null,
    successCriteria: plan ? escapeHtml(loc === "en"
      ? plan.successCriteriaEn : plan.successCriteriaBn) : null,
    environment: plan?.environment ?? null,
    targetService: plan?.targetService ?? null,
    subjectVersion: plan?.subjectVersion ?? null,
    planned: plan ? {
      concurrency: plan.plannedConcurrency, rps: plan.plannedRps,
      durationSeconds: plan.plannedDurationSeconds,
      thresholds: plan.thresholds,
    } : null,
    runCards: (plan?.runs ?? []).map((r) => ({
      runId: r.runId, status: r.status,
      statusLabel: pick(LABELS[r.status] ?? LABELS.unknown, loc),
      reason: r.reason, verdict: r.verdict ?? null,
      // মাপ শুধু আসল চালানো পরীক্ষায়; নইলে null, বানানো সংখ্যা নয়।
      metrics: r.status === "executed" ? r.metrics : null,
    })),
    unprovenLabel: pick(LABELS.unproven, loc),
    unprovenCards: (plan?.unproven ?? []).map((u) => ({
      kind: u.kind, reason: u.reason ?? null,
      misses: u.misses ?? null,
    })),
    capacity: plan?.capacity ?? "unknown",
    capacityProven: plan?.capacityProven ?? false,
    capacityClaim: plan?.capacityClaim ?? null,
    capacityLabel: plan ? pick(plan.capacityProven
      ? LABELS.capacityYes : LABELS.capacityNo, loc) : null,
    capacityStillUnknown: plan?.capacityStillUnknown ?? true,
    canApprove: plan?.canApprove ?? false,
    runnerBound: data?.runnerBound ?? false,
    runnerLabel: data?.runnerBound
      ? null : pick(LABELS.runnerUnbound, loc),
    writesFrozen: data?.writesFrozen ?? false,
    frozenLabel: data?.writesFrozen ? pick(LABELS.frozen, loc) : null,
    auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44,
    live: false,
  };
}

export function loadTestErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, planCards: [],
    runCards: [], unprovenCards: [],
    languageToggle: toggle(loc), auditChain: false,
    layout: "mobile_first_cards", minTouchTargetPx: 44, live: false,
  };
}

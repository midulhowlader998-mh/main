// ধাপ ৭২৬–৭৩০ QA নীতি: ঘোষণামূলক কভারেজ ম্যাট্রিক্স, প্রবেশ ও
// প্রস্থান গেট এবং ত্রুটির গুরুত্ব-নীতি। এখানে কোনো পরীক্ষা
// চালানো হয় না; ঘোষিত কভারেজ আর চালানো কভারেজ আলাদা থাকে।
import { gateReasonMessages, severityMessages } from "./errors.js";

export const ROLES = Object.freeze(
  ["developer", "qa", "reviewer", "security_reviewer", "super_admin"]);
export const PLAN_STATES = Object.freeze(
  ["draft", "submitted", "approved", "rejected", "signed_off", "archived"]);
export const RISK_LEVELS = Object.freeze(["critical", "high", "medium", "low"]);
export const CASE_KINDS = Object.freeze(["happy", "failure", "edge", "role"]);
export const CASE_LEVELS = Object.freeze(
  ["unit", "integration", "api", "e2e", "manual"]);
export const CASE_LOCALES = Object.freeze(["bn", "en"]);
export const CASE_VIEWPORTS = Object.freeze(["mobile", "desktop"]);
export const CASE_STATUSES = Object.freeze(
  ["not_executed", "passed", "failed", "blocked"]);
export const RESULT_KINDS = Object.freeze(["passed", "failed", "blocked"]);
export const SEVERITIES = Object.freeze(
  ["critical", "high", "medium", "low", "info"]);
export const DEFECT_STATES = Object.freeze(
  ["open", "fixed", "verified", "reopened", "waived"]);
export const ENVIRONMENTS = Object.freeze(["local", "ci", "staging"]);
export const ENTRY_CRITERIA = Object.freeze([
  "flow_inventory", "role_matrix", "synthetic_data",
  "environment_declared", "rollback_declared", "evidence_rules",
]);
// ঝুঁকি অনুযায়ী বাধ্যতামূলক স্তর: অর্থ/অনুমতি/তথ্য-ক্ষতির
// প্রবাহে (critical/high) শেষ-থেকে-শেষ পর্যন্ত স্তর লাগবে।
export const REQUIRED_LEVELS = Object.freeze({
  critical: Object.freeze(["unit", "api", "e2e"]),
  high: Object.freeze(["unit", "api", "e2e"]),
  medium: Object.freeze(["unit", "api"]),
  low: Object.freeze(["unit"]),
});
export const LIMITS = Object.freeze({
  maxPlansPerTenant: 200, maxCasesPerPlan: 500,
  maxDefectsPerPlan: 500, maxFlowsPerPlan: 50,
  maxAuditRows: 5000, maxIdempotencyEntries: 5000,
});

export const MATRIX_CELLS = Object.freeze(CASE_KINDS.flatMap((kind) =>
  CASE_LOCALES.flatMap((locale) =>
    CASE_VIEWPORTS.map((viewport) => `${kind}:${locale}:${viewport}`))));

export function computeCoverage(plan, cases) {
  const covered = new Set();
  const levels = new Set();
  const flowsCovered = new Set();
  const byStatus = { not_executed: 0, passed: 0, failed: 0, blocked: 0 };
  let mandatory = 0; let mandatoryPassed = 0;
  for (const c of cases) {
    for (const locale of c.locales)
      for (const viewport of c.viewports)
        covered.add(`${c.kind}:${locale}:${viewport}`);
    levels.add(c.level);
    flowsCovered.add(c.flow);
    if (c.status in byStatus) byStatus[c.status] += 1;
    if (c.mandatory) {
      mandatory += 1;
      if (c.status === "passed") mandatoryPassed += 1;
    }
  }
  const missingCells = MATRIX_CELLS.filter((cell) => !covered.has(cell));
  const requiredLevels = REQUIRED_LEVELS[plan.riskLevel] ?? REQUIRED_LEVELS.low;
  // low ঝুঁকিতে manual দিয়েও স্তর পূরণ হয়।
  const missingLevels = requiredLevels.filter((l) =>
    !levels.has(l) && !(plan.riskLevel === "low" && levels.has("manual")));
  const missingFlows = plan.flows.filter((f) => !flowsCovered.has(f));
  const executed = cases.length - byStatus.not_executed;
  return {
    declared: {
      cellsCovered: covered.size, cellsTotal: MATRIX_CELLS.length,
      percent: Math.round((covered.size / MATRIX_CELLS.length) * 100),
      missingCells, levelsPresent: [...levels].sort(),
      requiredLevels: [...requiredLevels], missingLevels,
      flowsCovered: plan.flows.length - missingFlows.length,
      flowsTotal: plan.flows.length, missingFlows,
    },
    executed: {
      total: cases.length, executed,
      notExecuted: byStatus.not_executed,
      passed: byStatus.passed, failed: byStatus.failed,
      blocked: byStatus.blocked,
      mandatory, mandatoryPassed,
      percent: cases.length
        ? Math.round((executed / cases.length) * 100) : 0,
      state: executed === 0 ? "not_executed"
        : executed === cases.length ? "all_executed" : "partially_executed",
    },
    complete: missingCells.length === 0 && missingLevels.length === 0
      && missingFlows.length === 0 && cases.length > 0,
  };
}

const reason = (code) => ({ code, messages: gateReasonMessages(code) });

export function evaluateEntryGate(plan, cases) {
  const missingCriteria = ENTRY_CRITERIA.filter(
    (k) => plan.entryCriteria?.[k] !== true);
  const reasons = [];
  if (missingCriteria.length) reasons.push(reason("entry_criteria_missing"));
  if (!cases.length) reasons.push(reason("no_cases"));
  return { met: reasons.length === 0, missingCriteria, reasons,
    messages: reasons.length ? reasons[0].messages
      : gateReasonMessages("gate_met") };
}

export function evaluateExitGate(plan, cases, defects) {
  const coverage = computeCoverage(plan, cases);
  const entry = evaluateEntryGate(plan, cases);
  const blockingDefects = defects.filter((d) =>
    ["critical", "high"].includes(d.severity)
    && ["open", "reopened", "fixed"].includes(d.state));
  const reasons = [];
  if (!["approved", "signed_off"].includes(plan.state))
    reasons.push(reason("plan_not_approved"));
  if (!entry.met) reasons.push(...entry.reasons);
  if (!coverage.complete) reasons.push(reason("coverage_incomplete"));
  if (coverage.executed.mandatory === 0
    || coverage.executed.mandatoryPassed < coverage.executed.mandatory)
    reasons.push(reason("mandatory_not_passed"));
  if (blockingDefects.length) reasons.push(reason("blocking_defects_open"));
  return { met: reasons.length === 0, reasons,
    blockingDefectIds: blockingDefects.map((d) => d.defectId),
    coverage, entry,
    messages: reasons.length ? reasons[0].messages
      : gateReasonMessages("gate_met") };
}

export function defectPolicy() {
  return SEVERITIES.map((severity) => ({
    severity, messages: severityMessages(severity),
    blocksExit: ["critical", "high"].includes(severity),
    waivable: !["critical", "high"].includes(severity),
    requiresIndependentVerification: ["critical", "high"].includes(severity),
  }));
}

export function qaPolicy() {
  return {
    roles: [...ROLES], planStates: [...PLAN_STATES],
    riskLevels: [...RISK_LEVELS], caseKinds: [...CASE_KINDS],
    caseLevels: [...CASE_LEVELS], locales: [...CASE_LOCALES],
    viewports: [...CASE_VIEWPORTS], caseStatuses: [...CASE_STATUSES],
    severities: [...SEVERITIES], defectStates: [...DEFECT_STATES],
    environments: [...ENVIRONMENTS], entryCriteria: [...ENTRY_CRITERIA],
    requiredLevels: Object.fromEntries(Object.entries(REQUIRED_LEVELS)
      .map(([k, v]) => [k, [...v]])),
    matrixCellsTotal: MATRIX_CELLS.length,
    dataPolicy: "synthetic_only", realUserDataAllowed: false,
    productionEnvironmentAllowed: false,
    passWithoutEvidenceAllowed: false,
    defectPolicy: defectPolicy(),
  };
}

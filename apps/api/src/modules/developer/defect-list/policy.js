// ধাপ ৭৪৬–৭৫০ ত্রুটি নীতি: গুরুত্বের সংজ্ঞা ও মেঝে/ছাদ,
// জীবনচক্র, প্রকাশ গেট এবং আসল রেকর্ড থেকে গণনা। এখানে
// কোনো ত্রুটি ঠিক বা যাচাই করা হয় না; গণনা বাইরে থেকে
// পাঠানো সংখ্যা দিয়ে হয় না।
import { gateReasonMessages, severityMessages } from "./errors.js";

export const ROLES = Object.freeze(["developer", "qa", "architect",
  "reviewer", "security_reviewer", "super_admin"]);
export const SEVERITIES = Object.freeze(
  ["critical", "high", "medium", "low", "info"]);
export const SEVERITY_RANK = Object.freeze(
  { critical: 5, high: 4, medium: 3, low: 2, info: 1 });
export const STATES = Object.freeze(["new", "triaged", "fixing",
  "retest", "closed", "reopened", "duplicate", "waived"]);
export const OPEN_STATES = Object.freeze(
  ["new", "triaged", "fixing", "retest", "reopened"]);
export const CATEGORIES = Object.freeze(["data_loss", "money",
  "permission", "security", "functional", "performance",
  "accessibility", "visual", "other"]);
// গুরুত্বের সংজ্ঞা: তথ্য-ক্ষতি ও অর্থ-ভুল সর্বোচ্চ (critical),
// অনুমতি/নিরাপত্তা অন্তত high, দৃশ্য-ত্রুটি সর্বনিম্ন (সর্বোচ্চ low)।
export const SEVERITY_FLOOR = Object.freeze({
  data_loss: "critical", money: "critical",
  permission: "high", security: "high",
});
export const SEVERITY_CAP = Object.freeze({ visual: "low" });
export const ATTACHMENT_KINDS = Object.freeze(["image", "log", "text"]);
export const ATTACHMENT_TYPES = Object.freeze({
  image: Object.freeze(["image/png", "image/jpeg", "image/webp"]),
  log: Object.freeze(["text/plain", "application/json"]),
  text: Object.freeze(["text/plain", "text/markdown"]),
});
export const LIMITS = Object.freeze({
  maxDefectsPerTenant: 5000, maxCommentsPerDefect: 200,
  maxAttachmentsPerDefect: 20, maxAttachmentBytes: 5 * 1024 * 1024,
  maxAuditRows: 5000, maxIdempotencyEntries: 5000,
});

export const higherSeverity = (a, b) =>
  (SEVERITY_RANK[a] ?? 0) >= (SEVERITY_RANK[b] ?? 0) ? a : b;
// মতভেদের সিদ্ধান্ত বাকি থাকলে গেটে বেশি গুরুত্বটাই ধরা হয়
// (fail-closed): প্রস্তাব দিয়ে বা প্রস্তাব ঝুলিয়ে গেট খোলা যায় না।
export const effectiveSeverity = (d) => d.dispute
  ? higherSeverity(d.severity, d.dispute.proposedSeverity)
  : d.severity;
export const isBlocking = (d) =>
  ["critical", "high"].includes(effectiveSeverity(d))
  && OPEN_STATES.includes(d.state);

export function severityPolicy() {
  return SEVERITIES.map((severity) => ({
    severity, messages: severityMessages(severity),
    blocksPublish: ["critical", "high"].includes(severity),
    waivable: !["critical", "high"].includes(severity),
    requiresSeparateVerifier: true,
  }));
}

// গণনা শুধু আসল রেকর্ড থেকে। কোন রেকর্ড গণনায় আসবে তা
// সেবা-স্তর ঠিক করে (দৃশ্যমানতা); এখানে সংখ্যা বানানো হয় না।
export function computeCounts(defects) {
  const by = (key, values) => Object.fromEntries(values.map((v) =>
    [v, defects.filter((d) => d[key] === v).length]));
  const bySeverity = by("severity", SEVERITIES);
  const byState = by("state", STATES);
  const byCategory = by("category", CATEGORIES);
  const open = defects.filter((d) => OPEN_STATES.includes(d.state));
  const blocking = defects.filter(isBlocking);
  return {
    total: defects.length, bySeverity, byState, byCategory,
    open: open.length,
    openCritical: open.filter((d) => effectiveSeverity(d) === "critical").length,
    openHigh: open.filter((d) => effectiveSeverity(d) === "high").length,
    blocking: blocking.length,
    blockingIds: blocking.map((d) => d.defectId),
    inRetest: byState.retest, closed: byState.closed,
    reopened: byState.reopened,
    reopenEvents: defects.reduce((n, d) => n + (d.reopenCount ?? 0), 0),
    duplicate: byState.duplicate, waived: byState.waived,
    disputesPending: defects.filter((d) => d.dispute).length,
  };
}

// প্রকাশ গেট: পরিধিতে (মডিউল/প্রকাশ) খোলা বা যাচাই-হয়নি
// critical/high থাকলে বন্ধ। পরিধিতে কোনো রেকর্ডই না থাকলে
// প্রমাণের অভাবে বন্ধ (fail-closed) — ভুল নাম লিখে গেট
// খোলা যায় না। ids দৃশ্যমানতা অনুযায়ী ছাঁটা হয় সেবা-স্তরে;
// গণনা কখনো ছাঁটা হয় না।
export function evaluatePublishGate(defects) {
  const counts = computeCounts(defects);
  const reasons = [];
  if (!defects.length) reasons.push("scope_unregistered");
  if (counts.blocking) reasons.push("blocking_defects_open");
  return {
    met: reasons.length === 0,
    reasons: reasons.map((code) => ({ code, messages: gateReasonMessages(code) })),
    blocking: counts.blocking, blockingIds: counts.blockingIds,
    counts,
    messages: reasons.length ? gateReasonMessages(reasons[0])
      : gateReasonMessages("gate_met"),
  };
}

export function defectPolicy() {
  return {
    roles: [...ROLES], severities: [...SEVERITIES],
    states: [...STATES], openStates: [...OPEN_STATES],
    categories: [...CATEGORIES],
    severityFloor: { ...SEVERITY_FLOOR },
    severityCap: { ...SEVERITY_CAP },
    attachmentKinds: [...ATTACHMENT_KINDS],
    maxAttachmentBytes: LIMITS.maxAttachmentBytes,
    lifecycle: ["new", "triaged", "fixing", "retest", "closed"],
    reopenFrom: ["retest", "closed", "waived", "duplicate"],
    closeRequires: ["separate_verifier", "retest_evidence",
      "regression_evidence"],
    publishGateBlocksOn: ["critical", "high"],
    countsFromRecordsOnly: true,
    attachmentContentStored: false,
    attachmentScanned: false,
    severityPolicy: severityPolicy(),
  };
}

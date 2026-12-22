// ধাপ ৬৮৩ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই। কাঁচা বিষয়বস্তু,
// গোপন মান বা নিয়মের হুবহু আকার পর্দায় নেই। স্ক্যানার অসংযুক্ত
// হলে নিয়মভিত্তিক-মাত্র অবস্থা সৎভাবে দেখায়, AV/ML দাবি নয়।
// একটিমাত্র ভাষা-বদল, মোবাইল-প্রথম, সৎ খালি অবস্থা।
import { errorMessages, severityMessages } from "./errors.js";
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const L = {
  headline: { bn: "নিরাপত্তা স্ক্যান", en: "Security scan" },
  rulesOnly: { bn: "স্ক্যানার যুক্ত নয়; নিয়মভিত্তিক পরীক্ষা চলছে (অ্যান্টিভাইরাস/ML নয়)। নির্ভরতার দুর্বলতা (CVE) যাচাই হয় না।",
    en: "No scanner is connected; rule-based checks only (not antivirus/ML). Dependency vulnerabilities (CVE) are not checked." },
  scannerBound: { bn: "স্ক্যানার যুক্ত আছে; নিয়মের ফলাফল সে মুছতে বা রায় নামাতে পারে না।",
    en: "A scanner is connected; it cannot remove rule findings or downgrade the verdict." },
  scans: { bn: "স্ক্যানের ফল", en: "Scan results" },
  noScans: { bn: "এখনো কোনো স্ক্যান হয়নি। স্ক্যান ছাড়া প্রকাশ নয়।", en: "No scans yet. No publish without a scan." },
  passed: { bn: "পাস করেছে", en: "Passed" },
  blocked: { bn: "প্রকাশ বন্ধ (critical)", en: "Publish blocked (critical)" },
  review_required: { bn: "পর্যালোচনা দরকার (high)", en: "Review required (high)" },
  findings: { bn: "পাওয়া সমস্যা", en: "Findings" },
  noFindings: { bn: "কোনো সমস্যা পাওয়া যায়নি।", en: "No findings." },
  appeals: { bn: "ভুল-ধরা আপিল", en: "False-positive appeals" },
  noAppeals: { bn: "এখনো কোনো আপিল নেই।", en: "No appeals yet." },
  pending: { bn: "অপেক্ষমাণ", en: "Pending" },
  upheld: { bn: "সিদ্ধান্ত ঠিক ছিল", en: "Decision upheld" },
  overturned: { bn: "ভুল ধরা ছিল", en: "False positive" },
  canAppeal: { bn: "আপিল করা যাবে", en: "Appeal available" },
  canRescan: { bn: "ঠিক করে পুনঃস্ক্যান করা যাবে", en: "Fix and rescan available" },
  canPublish: { bn: "প্রকাশ করা যাবে", en: "Can publish" },
  cannotPublish: { bn: "প্রকাশ করা যাবে না", en: "Cannot publish" },
  noRawContent: { bn: "ফাইলের কাঁচা বিষয়বস্তু সংরক্ষিত হয় না; শুধু হ্যাশ, আকার ও ফলাফল থাকে।",
    en: "Raw file content is never stored; only hashes, sizes and findings are kept." },
};
const pick = (e, loc) => (loc === "en" ? e.en : e.bn);
export function securityScanScreen({ scans = [], appeals = [],
  scannerBound = false, role = "developer" } = {}, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const byVerdict = { passed: 0, blocked: 0, review_required: 0 };
  for (const s of scans) if (s.verdict in byVerdict) byVerdict[s.verdict] += 1;
  const appealedScanIds = new Set(
    appeals.filter((ap) => ap.status === "pending").map((ap) => ap.scanId));
  return {
    locale: loc, role, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    headline: pick(L.headline, loc),
    headlines: { bn: L.headline.bn, en: L.headline.en },
    scanner: { bound: Boolean(scannerBound),
      mode: scannerBound ? "rules_plus_scanner" : "rules_only",
      dependencyVulnerabilityCheck: false,
      stateLabel: pick(scannerBound ? L.scannerBound : L.rulesOnly, loc) },
    storageNotice: pick(L.noRawContent, loc),
    verdicts: {
      passed: { label: pick(L.passed, loc), value: byVerdict.passed },
      blocked: { label: pick(L.blocked, loc), value: byVerdict.blocked },
      reviewRequired: { label: pick(L.review_required, loc),
        value: byVerdict.review_required },
    },
    scans: { label: pick(L.scans, loc), total: scans.length,
      emptyLabel: scans.length ? null : pick(L.noScans, loc),
      cards: scans.map((s) => {
        const canAppeal = role === "developer" && s.verdict !== "passed"
          && !appealedScanIds.has(s.scanId);
        return { scanId: s.scanId, submissionId: s.submissionId,
          kind: s.kind, version: s.version, attempt: s.attempt,
          verdict: s.verdict,
          verdictLabel: pick(L[s.verdict] ?? L.review_required, loc),
          findingCounts: { ...s.findingCounts },
          findingsLabel: pick(L.findings, loc),
          findings: (s.findings ?? []).map((f) => ({
            ruleId: f.ruleId, severity: f.severity,
            severityLabel: pick(severityMessages(f.severity), loc),
            path: f.path == null ? null : escapeHtml(f.path),
            count: f.count,
            message: pick(f.messages, loc), messages: f.messages,
            fix: pick(f.fix, loc), fixMessages: f.fix })),
          noFindingsLabel: (s.findings ?? []).length
            ? null : pick(L.noFindings, loc),
          canPublish: Boolean(s.publishGate?.canPublish),
          publishLabel: pick(s.publishGate?.canPublish
            ? L.canPublish : L.cannotPublish, loc),
          publishReason: s.publishGate
            ? pick(s.publishGate.messages, loc) : null,
          canAppeal, canAppealLabel: canAppeal ? pick(L.canAppeal, loc) : null,
          canRescan: role === "developer",
          canRescanLabel: role === "developer" ? pick(L.canRescan, loc) : null };
      }) },
    appeals: { label: pick(L.appeals, loc), total: appeals.length,
      emptyLabel: appeals.length ? null : pick(L.noAppeals, loc),
      cards: appeals.map((ap) => ({ appealId: ap.appealId,
        scanId: ap.scanId, status: ap.status,
        statusLabel: pick(L[ap.status] ?? L.pending, loc),
        note: escapeHtml(ap.note) })) },
  };
}
export function securityScanErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const messages = errorMessages(code);
  return { locale: loc, layout: "mobile-first",
    languageToggle: { options: ["bn", "en"], selected: loc, count: 1 },
    state: "error", code, message: pick(messages, loc), messages };
}

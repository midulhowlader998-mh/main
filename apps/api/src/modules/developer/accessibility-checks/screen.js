// ধাপ ৭১৮ পর্দা-মডেল: সার্ভার যা দিয়েছে ঠিক তাই দেখায়। একটিমাত্র
// বাংলা|EN নিয়ন্ত্রণ, মোবাইল-প্রথম কার্ড, সৎ খালি অবস্থা। স্থির-মাত্র
// সতর্কতা সবসময় থাকে — আসল যন্ত্রে যাচাই হয়েছে বলে দেখানো হয় না।
// ত্রুটি শুধু রঙে নয়: গুরুত্বের লেখা ও সংখ্যাও থাকে।
export const escapeHtml = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const LABELS = {
  headline: { bn: "অ্যাক্সেসিবিলিটি যাচাই", en: "Accessibility checks" },
  empty: { bn: "এখনো কোনো অডিট প্রতিবেদন নেই।", en: "No audit report yet." },
  staticOnly: { bn: "এটি স্থির ঘোষণা-ভিত্তিক যাচাই মাত্র; আসল যন্ত্রে স্ক্রিন রিডার বা কীবোর্ডে যাচাই হয়নি।", en: "This is a static declaration-based check only; it has not been verified with a screen reader or keyboard on a real device." },
  critical: { bn: "গুরুতর", en: "Critical" },
  major: { bn: "বড়", en: "Major" },
  minor: { bn: "ছোট", en: "Minor" },
  publishable: { bn: "প্রকাশ-গেট পাস (critical নেই)", en: "Publish gate passed (no critical findings)" },
  blocked: { bn: "প্রকাশ আটকানো: critical সমস্যা আছে", en: "Publishing blocked: critical findings exist" },
  open: { bn: "খোলা", en: "Open" },
  in_progress: { bn: "চলছে", en: "In progress" },
  resolved: { bn: "সমাধান চিহ্নিত", en: "Marked resolved" },
  waived: { bn: "ছাড় দেওয়া", en: "Waived" },
  frozen: { bn: "নতুন অডিট ও ছাড় বন্ধ আছে; গেট পড়া, কাজ সমাধান ও নিজের পছন্দ চলবে।", en: "New audits and waivers are disabled; reading the gate, resolving tasks and your preferences still work." },
  reAudit: { bn: "কাজ সমাধান চিহ্নিত করলেই গেট খোলে না; ঠিক করে আবার অডিট চালান।", en: "Marking a task resolved does not open the gate; fix and re-run the audit." },
};
const pick = (e, locale) => (locale === "en" ? e.en : e.bn);
const toggle = (loc) => ({ options: ["bn", "en"], selected: loc, count: 1 });

export function accessibilityScreen(data, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  const role = data?.role ?? "member";
  const reports = data?.reports ?? [];
  const tasks = data?.tasks ?? [];
  return {
    state: reports.length ? "results" : "empty",
    locale: loc, languageToggle: toggle(loc),
    headline: pick(LABELS.headline, loc),
    headlines: { bn: LABELS.headline.bn, en: LABELS.headline.en },
    emptyLabel: reports.length ? null : pick(LABELS.empty, loc),
    staticOnlyLabel: pick(LABELS.staticOnly, loc),
    reAuditLabel: pick(LABELS.reAudit, loc),
    role, staticOnly: true, deviceVerified: false,
    screenReaderVerified: false, keyboardVerified: false,
    writesFrozen: data?.writesFrozen ?? false,
    frozenLabel: data?.writesFrozen ? pick(LABELS.frozen, loc) : null,
    reportCards: reports.map((r) => ({
      reportId: r.reportId, subjectType: r.subjectType,
      subjectId: escapeHtml(r.subjectId),
      subjectVersion: r.subjectVersion,
      checks: r.checks, passed: r.passed, failed: r.failed,
      bySeverity: { ...r.bySeverity },
      severityLabels: Object.fromEntries(
        ["critical", "major", "minor"].map((s) => [s, pick(LABELS[s], loc)])),
      publishable: r.publishable,
      gateLabel: pick(r.publishable ? LABELS.publishable : LABELS.blocked, loc),
      findingCards: r.findings.map((f) => ({
        ruleId: f.ruleId, wcag: f.wcag, elementId: f.elementId,
        severity: f.severity,
        severityLabel: pick(LABELS[f.severity], loc),
        message: escapeHtml(loc === "en" ? f.messages.en : f.messages.bn),
      })),
    })),
    taskCards: tasks.map((t) => ({
      taskId: t.taskId, reportId: t.reportId, ruleId: t.ruleId,
      wcag: t.wcag, elementId: t.elementId, severity: t.severity,
      severityLabel: pick(LABELS[t.severity], loc),
      status: t.status, statusLabel: pick(LABELS[t.status], loc),
      message: escapeHtml(loc === "en" ? t.messages.en : t.messages.bn),
      canAssign: role === "tenant_admin" && !data?.writesFrozen
        && ["open", "in_progress"].includes(t.status),
      canStart: role === "tenant_admin" && !data?.writesFrozen
        && t.status === "open",
      canResolve: role === "tenant_admin"
        && ["open", "in_progress"].includes(t.status),
      canReopen: role === "tenant_admin"
        && ["resolved", "waived"].includes(t.status),
      canWaive: (role === "reviewer" || role === "super_admin")
        && !data?.writesFrozen && t.severity !== "critical"
        && ["open", "in_progress"].includes(t.status),
    })),
    preferences: data?.preferences ?? null,
    canCreateAudit: role === "tenant_admin" && !data?.writesFrozen,
    layout: "mobile_first_cards", minTouchTargetPx: 44,
    live: false,
  };
}

export function accessibilityErrorScreen(code, locale = "bn") {
  const loc = locale === "en" ? "en" : "bn";
  return {
    state: "error", locale: loc, code, reportCards: [], taskCards: [],
    staticOnlyLabel: pick(LABELS.staticOnly, loc),
    staticOnly: true, deviceVerified: false,
    languageToggle: toggle(loc),
    layout: "mobile_first_cards", minTouchTargetPx: 44, live: false,
  };
}

import { createHash, randomUUID } from "node:crypto";
import { fail } from "./errors.js";

/**
 * Steps 496-500 unified moderation across publication, review, group,
 * forum, chat and profile: reports merged into cases, a priority queue,
 * neutral claimed decisions with policy clause + reason, a sanction
 * ladder, and appeals decided by a different person. Child-safety
 * reports hide content provisionally before review; moderation has no
 * delete outcome at all, so nothing is silently erased. A report alone
 * is never proof and never moves money. Content author/state and the
 * applied effect come from host ports; without a content port no case
 * is invented, and without effect/reputation/notify ports the status
 * is honestly "not_connected". In-memory reference store; the migration
 * is the durable model and is not applied to a live database. Ordering
 * uses a sequence number, so no clock claim is made in this module.
 */
export const CONTENT_TYPES = Object.freeze(["publication", "review", "group", "forum", "chat", "profile"]);
export const REPORT_REASONS = Object.freeze(["spam", "fraud", "harassment", "child_safety", "personal_info", "misinformation", "other"]);
export const DECISION_OUTCOMES = Object.freeze(["dismiss", "warn", "hide", "restrict", "suspend"]);
export const RESTRICT_SCOPES = Object.freeze(["content_creation", "messaging", "all_community"]);
export const POLICY_CLAUSES = Object.freeze({
  "spam.unsolicited": ["spam"],
  "fraud.deception": ["fraud"],
  "harassment.targeted": ["harassment"],
  "child_safety.protection": ["child_safety"],
  "privacy.personal_info": ["personal_info"],
  "misinformation.harmful": ["misinformation"],
  "conduct.general": ["other"],
});
const SEVERITY = { child_safety: 100, fraud: 70, harassment: 60, personal_info: 50, spam: 30, misinformation: 30, other: 10 };
const FORBIDDEN = ["authorId", "reporterId", "ownerId", "status", "priority", "priorityScore", "assignedTo",
  "claimedBy", "decidedBy", "policyVersion", "hidden", "deleted", "removed", "reportCount", "reputation",
  "points", "views", "likes", "score", "verified", "snapshotHash", "contentState", "brigadeSignal", "weight"];
const MONEY_FIELDS = ["amount", "price", "payout", "escrow", "refund", "payment", "wallet", "holdFunds", "freezePayout"];
const AUDIT_TEXT = {
  report_filed: ["অভিযোগ জমা হয়েছে; অভিযোগই প্রমাণ নয়।", "Report filed; a report alone is not proof."],
  automated_flag: ["স্বয়ংক্রিয় ব্যবস্থা চিহ্ন দিয়েছে; সিদ্ধান্ত মানুষের।", "Automated system flagged this; a human decides."],
  provisional_hide: ["শিশু-নিরাপত্তায় বিষয়বস্তু সতর্কতামূলকভাবে লুকানো হয়েছে; পর্যালোচনা বাকি।", "Content provisionally hidden for child safety; review is pending."],
  case_claimed: ["মামলা একজন মডারেটর পর্যালোচনার জন্য নিয়েছেন।", "A moderator claimed the case for review."],
  case_released: ["মামলা ছেড়ে দেওয়া হয়েছে; অন্য মডারেটর নিতে পারবেন।", "The case was released; another moderator may claim it."],
  case_reassigned: ["পরিচালনা মামলা অন্য মডারেটরকে দিয়েছেন।", "Operations reassigned the case to another moderator."],
  decision_made: ["নীতির ধারা ও কারণসহ সিদ্ধান্ত হয়েছে।", "A decision was made with a policy clause and reason."],
  appeal_filed: ["আপিল জমা হয়েছে; ভিন্ন মডারেটর দেখবেন।", "Appeal filed; a different moderator will review it."],
  appeal_decided: ["আপিলের সিদ্ধান্ত হয়েছে।", "The appeal was decided."],
  reporter_revealed: ["পরিচালনা কারণ লিখে অভিযোগকারীর পরিচয় দেখেছেন।", "Operations viewed the reporter identity with a written reason."],
};
const isStr = (v, max) => typeof v === "string" && v.trim().length > 0 && v.length <= max;
const clean = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);
const hash = (s) => createHash("sha256").update(s).digest("hex");

export function createModerationService(options = {}) {
  const cases = new Map(); const reports = new Map(); const appeals = new Map();
  const actions = []; const audit = []; const idem = new Map(); const counters = new Map();
  let seq = 0; let enabled = options.enabled !== false;
  const policyVersion = isStr(options.policyVersion, 64) ? options.policyVersion : "policy-reference-1";
  const limits = { reportsPerActor: 200, appealsPerActor: 100, ...(options.limits ?? {}) };
  const idFactory = options.idFactory ?? (() => randomUUID());
  const key = (t, id) => `${t}\0${id}`;

  function ctx(input = {}) {
    if (!isStr(input.tenantId, 128)) fail("VALIDATION", "tenant required");
    return { tenantId: input.tenantId, actorId: isStr(input.actorId, 128) ? input.actorId : null,
      isModerator: input.isModerator === true, isPlatformModerator: input.isPlatformModerator === true,
      isOps: input.isOps === true, isSystem: input.isSystem === true,
      ageBand: ["adult", "minor", "unknown"].includes(input.ageBand) ? input.ageBand : "unknown",
      relatedAuthorIds: Array.isArray(input.relatedAuthorIds) ? input.relatedAuthorIds.filter((x) => isStr(x, 128)) : [],
      recusedCaseIds: Array.isArray(input.recusedCaseIds) ? input.recusedCaseIds.filter((x) => isStr(x, 128)) : [] };
  }
  function requireActor(c) { if (!c.actorId) fail("AUTH_REQUIRED", "guest", 401); }
  function requireModerator(c) {
    requireActor(c);
    if (c.ageBand !== "adult") fail("AGE_RESTRICTED", "adult moderator only", 403);
    if (!c.isModerator && !c.isPlatformModerator && !c.isOps) fail("FORBIDDEN", "moderator only", 403);
  }
  function requireOps(c) {
    requireActor(c);
    if (c.ageBand !== "adult") fail("AGE_RESTRICTED", "adult only", 403);
    if (!c.isOps) fail("FORBIDDEN", "operations only", 403);
  }
  function rejectForbidden(input) {
    for (const f of MONEY_FIELDS) if (f in (input ?? {})) fail("MONEY_NOT_ALLOWED", f, 422);
    for (const f of FORBIDDEN) if (f in (input ?? {})) fail("FORBIDDEN_FIELD", f, 422);
    if (["delete", "remove", "erase", "destroy"].includes(input?.outcome)) fail("NO_SILENT_DELETION", input.outcome, 422);
  }
  function bump(kind, c, cap) {
    const k = `${kind}\0${c.tenantId}\0${c.actorId}`; const n = (counters.get(k) ?? 0) + 1;
    if (n > cap) fail("RATE_LIMITED", kind, 429); counters.set(k, n);
  }
  function screenText(text) {
    const t = text ?? "";
    if (/[\w.+-]+@[\w-]+\.[\w.]+/.test(t) || /(?:\+?880|0)1[3-9]\d{8}/.test(t.replace(/[\s-]/g, ""))
      || /\b\d[\d\s-]{9,}\d\b/.test(t)) fail("PERSONAL_INFO", "contact data", 422);
  }
  function textOf(input, field, max, required = true) {
    const v = clean(input?.[field]);
    if (!v) { if (required) fail("VALIDATION", field); return null; }
    if (v.length > max) fail("VALIDATION", field);
    screenText(v); return v;
  }
  function reasonOf(input) {
    const r = clean(input?.reason);
    if (!r || r.length > 1000) fail("REASON_REQUIRED", "reason", 422);
    screenText(r); return r;
  }
  function log(tenantId, action, actorId, caseId, reason = null, pseudonym = false) {
    const [bn, en] = AUDIT_TEXT[action];
    audit.push({ seq: ++seq, tenantId, action, actorId, caseId, reason, pseudonym, messageBn: bn, messageEn: en });
  }
  const reporterRef = (tenantId, reporterId) => `reporter-${hash(`${tenantId}\0${reporterId}`).slice(0, 12)}`;

  async function lookupContent(c, contentType, contentId) {
    if (!options.contentPort?.lookup) fail("CONTENT_PORT_NOT_CONNECTED", "content port", 503);
    const r = await options.contentPort.lookup({ tenantId: c.tenantId, contentType, contentId });
    if (!r || r.exists === false || !isStr(r.authorId, 128)) fail("NOT_FOUND", "content", 404);
    if (r.tenantId !== undefined && r.tenantId !== c.tenantId) fail("NOT_FOUND", "content", 404);
    const state = ["visible", "already_hidden", "gone"].includes(r.state) ? r.state : "visible";
    return { authorId: r.authorId, state,
      snapshotHash: isStr(r.snapshotHash, 256) ? r.snapshotHash : null,
      contextLabel: isStr(r.contextLabel, 200) ? r.contextLabel : null };
  }
  async function applyEffect(event) {
    if (!options.effectPort?.apply) return "not_connected";
    let r;
    try { r = await options.effectPort.apply(event); }
    catch { fail("EFFECT_FAILED", event.kind, 502); }
    if (r === false) fail("EFFECT_FAILED", event.kind, 502);
    return "applied";
  }
  async function sidePort(port, event) {
    if (!port) return "not_connected";
    try { await port(event); return "sent_to_port"; } catch { return "failed"; }
  }

  function caseReports(kase) { return kase.reportIds.map((id) => reports.get(key(kase.tenantId, id))).filter(Boolean); }
  function decidedCases(tenantId) {
    return [...cases.values()].filter((x) => x.tenantId === tenantId && x.decision);
  }
  function priorUpheld(tenantId, authorId, excludeCaseId = null) {
    return decidedCases(tenantId).filter((x) => x.authorId === authorId && x.id !== excludeCaseId
      && x.decision.outcome !== "dismiss" && !x.decision.overturned);
  }
  function reporterHistory(tenantId, reporterId) {
    let upheld = 0; let dismissed = 0;
    for (const r of reports.values()) {
      if (r.tenantId !== tenantId || r.reporterId !== reporterId) continue;
      const kase = cases.get(key(tenantId, r.caseId));
      if (!kase?.decision) continue;
      if (kase.decision.outcome !== "dismiss" && !kase.decision.overturned) upheld += 1; else dismissed += 1;
    }
    return { upheld, dismissed };
  }
  const reporterWeight = (tenantId, reporterId) => {
    const h = reporterHistory(tenantId, reporterId);
    return (h.upheld + 1) / (h.upheld + h.dismissed + 1);
  };
  function priorityOf(kase) {
    const rs = caseReports(kase);
    const severity = Math.max(0, ...rs.map((r) => SEVERITY[r.reason] ?? 0));
    const distinct = new Map();
    for (const r of rs) if (r.reporterId) distinct.set(r.reporterId, reporterWeight(kase.tenantId, r.reporterId));
    const reporterScore = Math.min(30, [...distinct.values()].reduce((a, b) => a + b, 0) * 5);
    const historyScore = Math.min(30, priorUpheld(kase.tenantId, kase.authorId, kase.id).length * 10);
    return Math.round(severity + reporterScore + historyScore + (kase.provisionalHidden ? 20 : 0));
  }
  function brigadeSignal(kase) {
    const ids = [...new Set(caseReports(kase).map((r) => r.reporterId).filter(Boolean))];
    if (ids.length < 5) return false;
    const noHistory = ids.filter((id) => reporterHistory(kase.tenantId, id).upheld === 0).length;
    return noHistory / ids.length >= 0.8;
  }
  function findCase(tenantId, caseId) {
    const kase = cases.get(key(tenantId, caseId));
    if (!kase) fail("NOT_FOUND", "case", 404);
    return kase;
  }
  function assertNeutral(c, kase, extra = []) {
    const reporterIds = caseReports(kase).map((r) => r.reporterId).filter(Boolean);
    if (c.actorId === kase.authorId || reporterIds.includes(c.actorId)
      || c.actorId === kase.emergencyHiddenBy || extra.includes(c.actorId)
      || c.relatedAuthorIds.includes(kase.authorId) || c.recusedCaseIds.includes(kase.id))
      fail("CONFLICT_OF_INTEREST", "not neutral for this case", 403);
  }
  function openCaseFor(c, contentType, contentId) {
    return [...cases.values()].find((x) => x.tenantId === c.tenantId && x.contentType === contentType
      && x.contentId === contentId && x.status === "open") ?? null;
  }
  async function provisionalHide(c, kase, byActorId, reason = null) {
    if (kase.provisionalHidden || kase.contentState === "gone") return kase.provisionalEffectStatus;
    kase.provisionalHidden = true; kase.provisionalOurs = true; kase.emergencyHiddenBy = byActorId;
    try {
      kase.provisionalEffectStatus = await applyEffect({ kind: "provisional_hide", tenantId: kase.tenantId,
        caseId: kase.id, contentType: kase.contentType, contentId: kase.contentId, authorId: kase.authorId });
    } catch { kase.provisionalEffectStatus = "failed"; }
    log(kase.tenantId, "provisional_hide", byActorId, kase.id, reason);
    return kase.provisionalEffectStatus;
  }
  async function intake(c, input, source) {
    rejectForbidden(input);
    if (!CONTENT_TYPES.includes(input.contentType)) fail("VALIDATION", "contentType");
    if (!isStr(input.contentId, 128)) fail("VALIDATION", "contentId");
    if (!REPORT_REASONS.includes(input.reason)) fail("VALIDATION", "reason");
    const detail = textOf(input, "detail", 2000, false);
    const content = await lookupContent(c, input.contentType, input.contentId);
    if (source === "report" && content.authorId === c.actorId) fail("SELF_ACTION", "own content", 422);
    let kase = openCaseFor(c, input.contentType, input.contentId);
    if (kase && source === "report") {
      const existing = caseReports(kase).find((r) => r.reporterId === c.actorId);
      if (existing) return { kase, report: existing, duplicate: true };
    }
    if (source === "report") bump("report", c, limits.reportsPerActor);
    if (!kase) {
      kase = { id: idFactory(), tenantId: c.tenantId, contentType: input.contentType, contentId: input.contentId,
        authorId: content.authorId, contentState: content.state, snapshotHash: content.snapshotHash,
        contextLabel: content.contextLabel, status: "open", reportIds: [], claimedBy: null,
        provisionalHidden: content.state === "already_hidden", provisionalOurs: false, provisionalEffectStatus: null,
        emergencyHiddenBy: null, decision: null, version: 1, seq: ++seq };
      cases.set(key(c.tenantId, kase.id), kase);
    } else if (content.snapshotHash && !kase.snapshotHash) kase.snapshotHash = content.snapshotHash;
    const report = { id: idFactory(), tenantId: c.tenantId, caseId: kase.id,
      reporterId: source === "report" ? c.actorId : null, source,
      reason: input.reason, detail, seq: ++seq };
    reports.set(key(c.tenantId, report.id), report);
    kase.reportIds.push(report.id); kase.version += 1;
    log(c.tenantId, source === "report" ? "report_filed" : "automated_flag", c.actorId, kase.id, null, source === "report");
    if (input.reason === "child_safety") await provisionalHide(c, kase, source === "report" ? "system" : c.actorId);
    return { kase, report, duplicate: false };
  }
  function reporterView(kase, report, duplicate = false) {
    return { reportId: report.id, caseId: kase.id, contentType: kase.contentType, contentId: kase.contentId,
      reason: report.reason, status: kase.status, duplicate,
      provisionalHidden: kase.provisionalHidden, provisionalEffectStatus: kase.provisionalEffectStatus,
      outcome: kase.decision && kase.status !== "open" ? kase.decision.outcome : null };
  }

  async function fileReport(input = {}) {
    const c = ctx(input); requireActor(c);
    const idemKey = clean(input.idempotencyKey);
    if (idemKey) {
      const hit = idem.get(key(c.tenantId, `${c.actorId}\0${idemKey}`));
      if (hit) { const kase = findCase(c.tenantId, hit.caseId);
        return reporterView(kase, reports.get(key(c.tenantId, hit.reportId)), true); }
    }
    const { kase, report, duplicate } = await intake(c, input, "report");
    if (idemKey) idem.set(key(c.tenantId, `${c.actorId}\0${idemKey}`), { caseId: kase.id, reportId: report.id });
    return reporterView(kase, report, duplicate);
  }
  async function submitAutomatedFlag(input = {}) {
    const c = ctx(input); requireActor(c);
    if (!c.isSystem) fail("FORBIDDEN", "system flag only", 403);
    if (!enabled && input.reason !== "child_safety") fail("MODULE_DISABLED", "flags paused", 503);
    const { kase, report } = await intake(c, input, "automated");
    return { caseId: kase.id, flagId: report.id, status: kase.status, priorityScore: priorityOf(kase),
      provisionalHidden: kase.provisionalHidden, provisionalEffectStatus: kase.provisionalEffectStatus,
      decision: null };
  }

  function queueView(kase, c) {
    const rs = caseReports(kase);
    const reasons = {};
    for (const r of rs) reasons[r.reason] = (reasons[r.reason] ?? 0) + 1;
    const score = priorityOf(kase);
    const history = priorUpheld(kase.tenantId, kase.authorId, kase.id);
    return { caseId: kase.id, contentType: kase.contentType, contentId: kase.contentId,
      contextLabel: kase.contextLabel, contentState: kase.contentState, status: kase.status,
      priorityScore: score, priorityBand: score >= 100 ? "urgent" : score >= 60 ? "high" : "normal",
      reasons, reportCount: rs.length,
      distinctReporters: new Set(rs.map((r) => r.reporterId).filter(Boolean)).size,
      automatedFlags: rs.filter((r) => r.source === "automated").length,
      brigadeSignal: brigadeSignal(kase), provisionalHidden: kase.provisionalHidden,
      claimedBy: kase.claimedBy, claimedByMe: kase.claimedBy === c.actorId,
      authorHistory: { priorUpheld: history.length, priorOutcomes: history.map((x) => x.decision.outcome) },
      snapshotPresent: Boolean(kase.snapshotHash), seq: kase.seq };
  }
  function listQueue(input = {}) {
    const c = ctx(input); requireModerator(c);
    const open = [...cases.values()].filter((x) => x.tenantId === c.tenantId && x.status === "open")
      .map((x) => queueView(x, c)).sort((a, b) => b.priorityScore - a.priorityScore || a.seq - b.seq);
    const appealList = [...appeals.values()].filter((a) => a.tenantId === c.tenantId && a.status === "open")
      .map((a) => { const kase = findCase(c.tenantId, a.caseId);
        return { appealId: a.id, caseId: a.caseId, contentType: kase.contentType, contentId: kase.contentId,
          outcomeAppealed: kase.decision.outcome, claimedBy: a.claimedBy, claimedByMe: a.claimedBy === c.actorId, seq: a.seq }; })
      .sort((a, b) => a.seq - b.seq);
    return { cases: open, appeals: appealList, total: open.length,
      emptyState: open.length || appealList.length ? null : "no_open_cases" };
  }

  async function claimCase(input = {}) {
    const c = ctx(input); requireModerator(c); rejectForbidden(input);
    const kase = findCase(c.tenantId, input.caseId);
    if (kase.status !== "open") fail("INVALID_STATE", kase.status, 409);
    assertNeutral(c, kase);
    if (kase.claimedBy && kase.claimedBy !== c.actorId) fail("INVALID_STATE", "claimed by another moderator", 409);
    if (!kase.claimedBy) { kase.claimedBy = c.actorId; kase.version += 1; log(c.tenantId, "case_claimed", c.actorId, kase.id); }
    return queueView(kase, c);
  }
  async function releaseCase(input = {}) {
    const c = ctx(input); requireModerator(c); rejectForbidden(input);
    const kase = findCase(c.tenantId, input.caseId);
    if (kase.status !== "open" || !kase.claimedBy) fail("INVALID_STATE", "not claimed", 409);
    if (kase.claimedBy !== c.actorId && !c.isOps) fail("FORBIDDEN", "claimer or operations only", 403);
    const reason = c.isOps && kase.claimedBy !== c.actorId ? reasonOf(input) : clean(input.reason);
    kase.claimedBy = null; kase.version += 1;
    log(c.tenantId, "case_released", c.actorId, kase.id, reason);
    return queueView(kase, c);
  }
  async function reassignCase(input = {}) {
    const c = ctx(input); requireOps(c); rejectForbidden(input);
    const kase = findCase(c.tenantId, input.caseId);
    if (kase.status !== "open") fail("INVALID_STATE", kase.status, 409);
    if (!isStr(input.toModeratorId, 128)) fail("VALIDATION", "toModeratorId");
    const reason = reasonOf(input);
    const reporterIds = caseReports(kase).map((r) => r.reporterId).filter(Boolean);
    if (input.toModeratorId === kase.authorId || reporterIds.includes(input.toModeratorId)
      || input.toModeratorId === kase.emergencyHiddenBy)
      fail("CONFLICT_OF_INTEREST", "assignee is not neutral", 403);
    kase.claimedBy = input.toModeratorId; kase.version += 1;
    log(c.tenantId, "case_reassigned", c.actorId, kase.id, reason);
    return queueView(kase, c);
  }
  async function emergencyHide(input = {}) {
    const c = ctx(input); requireModerator(c); rejectForbidden(input);
    const kase = findCase(c.tenantId, input.caseId);
    if (kase.status !== "open") fail("INVALID_STATE", kase.status, 409);
    if (c.actorId === kase.authorId) fail("CONFLICT_OF_INTEREST", "own content", 403);
    const reason = reasonOf(input);
    if (!caseReports(kase).some((r) => ["child_safety", "harassment", "fraud"].includes(r.reason)))
      fail("INVALID_STATE", "emergency hide needs a severe report", 409);
    await provisionalHide(c, kase, c.actorId, reason);
    return queueView(kase, c);
  }

  function moderatorView(kase, c) {
    return { ...queueView(kase, c), authorId: kase.authorId,
      reports: caseReports(kase).map((r) => ({ reportId: r.id, source: r.source, reason: r.reason,
        detail: r.detail, reporterRef: r.reporterId ? reporterRef(kase.tenantId, r.reporterId) : null,
        reporterWeight: r.reporterId ? Number(reporterWeight(kase.tenantId, r.reporterId).toFixed(2)) : null, seq: r.seq })),
      decision: kase.decision ? { ...kase.decision } : null,
      evidence: c.isPlatformModerator || c.isOps
        ? { snapshotHash: kase.snapshotHash, contentState: kase.contentState }
        : { snapshotHash: null, contentState: kase.contentState } };
  }
  function accusedView(kase) {
    const appeal = [...appeals.values()].find((a) => a.tenantId === kase.tenantId && a.caseId === kase.id);
    return { caseId: kase.id, contentType: kase.contentType, contentId: kase.contentId, status: kase.status,
      provisionalHidden: kase.provisionalHidden,
      decision: kase.decision ? { outcome: kase.decision.outcome, clause: kase.decision.clause,
        policyVersion: kase.decision.policyVersion, reason: kase.decision.reason,
        sanctionScope: kase.decision.sanctionScope, overturned: kase.decision.overturned } : null,
      appealAvailable: Boolean(kase.decision && kase.decision.outcome !== "dismiss" && !appeal),
      appealStatus: appeal ? appeal.status : null,
      appealOutcome: appeal?.outcome ?? null };
  }
  function getCase(input = {}) {
    const c = ctx(input); requireActor(c);
    const kase = findCase(c.tenantId, input.caseId);
    if (c.actorId === kase.authorId) return accusedView(kase);
    const mine = caseReports(kase).find((r) => r.reporterId === c.actorId);
    if (mine && !c.isModerator && !c.isPlatformModerator && !c.isOps) return reporterView(kase, mine);
    if (c.isModerator || c.isPlatformModerator || c.isOps) { requireModerator(c); return moderatorView(kase, c); }
    if (mine) return reporterView(kase, mine);
    fail("NOT_FOUND", "case", 404);
  }
  function listMyCases(input = {}) {
    const c = ctx(input); requireActor(c);
    const mine = [...cases.values()].filter((x) => x.tenantId === c.tenantId
      && (x.authorId === c.actorId || caseReports(x).some((r) => r.reporterId === c.actorId)))
      .sort((a, b) => a.seq - b.seq)
      .map((x) => x.authorId === c.actorId ? accusedView(x)
        : reporterView(x, caseReports(x).find((r) => r.reporterId === c.actorId)));
    return { cases: mine, total: mine.length, emptyState: mine.length ? null : "no_cases" };
  }

  async function decideCase(input = {}) {
    const c = ctx(input); requireModerator(c); rejectForbidden(input);
    const kase = findCase(c.tenantId, input.caseId);
    if (kase.status !== "open") fail("INVALID_STATE", kase.status, 409);
    assertNeutral(c, kase);
    if (kase.claimedBy !== c.actorId) fail("INVALID_STATE", "claim the case before deciding", 409);
    if (!DECISION_OUTCOMES.includes(input.outcome)) fail("VALIDATION", "outcome");
    const clauseReasons = POLICY_CLAUSES[input.clause];
    if (!clauseReasons) fail("POLICY_CLAUSE", "unknown clause", 422);
    const caseReasons = new Set(caseReports(kase).map((r) => r.reason));
    if (!clauseReasons.some((r) => caseReasons.has(r))) fail("POLICY_CLAUSE", "clause does not match case", 422);
    const reason = reasonOf(input);
    let sanctionScope = null;
    if (input.outcome === "restrict") {
      if (!RESTRICT_SCOPES.includes(input.sanctionScope)) fail("VALIDATION", "sanctionScope");
      sanctionScope = input.sanctionScope;
    }
    const severe = [...caseReasons].some((r) => ["child_safety", "fraud", "harassment"].includes(r));
    const prior = priorUpheld(c.tenantId, kase.authorId, kase.id).length;
    if (input.outcome === "suspend" && !severe && prior < 2) fail("DISPROPORTIONATE", "suspend", 422);
    if (input.outcome === "restrict" && !severe && !caseReasons.has("personal_info") && prior < 1)
      fail("DISPROPORTIONATE", "restrict", 422);
    if (input.outcome === "hide" && kase.contentState === "gone")
      fail("INVALID_STATE", "content already gone; decide from history", 409);
    const effectKind = input.outcome === "dismiss"
      ? (kase.provisionalHidden && kase.provisionalOurs ? "restore" : null)
      : { warn: "warn", hide: "hide", restrict: "restrict", suspend: "suspend" }[input.outcome];
    let effectStatus = "not_needed";
    if (effectKind) effectStatus = await applyEffect({ kind: effectKind, tenantId: c.tenantId, caseId: kase.id,
      contentType: kase.contentType, contentId: kase.contentId, authorId: kase.authorId, sanctionScope });
    const decision = { outcome: input.outcome, clause: input.clause, policyVersion, reason,
      sanctionScope, decidedBy: c.actorId, seq: ++seq, effectStatus,
      reputationStatus: "not_needed", notifyStatus: "not_needed", overturned: false };
    kase.decision = decision; kase.status = "decided"; kase.claimedBy = null; kase.version += 1;
    if (input.outcome === "dismiss" && kase.provisionalOurs) kase.provisionalHidden = false;
    actions.push({ id: idFactory(), tenantId: c.tenantId, caseId: kase.id, kind: input.outcome,
      clause: input.clause, policyVersion, reason, actorId: c.actorId, seq: decision.seq });
    log(c.tenantId, "decision_made", c.actorId, kase.id, reason);
    if (input.outcome !== "dismiss")
      decision.reputationStatus = await sidePort(options.reputationPort,
        { kind: "sanction_recorded", tenantId: c.tenantId, caseId: kase.id, authorId: kase.authorId, outcome: input.outcome });
    decision.notifyStatus = await sidePort(options.notifyPort,
      { kind: "decision_notice", tenantId: c.tenantId, caseId: kase.id, authorId: kase.authorId,
        outcome: input.outcome, clause: input.clause, reason });
    return moderatorView(kase, c);
  }

  async function appealCase(input = {}) {
    const c = ctx(input); requireActor(c); rejectForbidden(input);
    const kase = findCase(c.tenantId, input.caseId);
    if (c.actorId !== kase.authorId) fail("FORBIDDEN", "sanctioned person only", 403);
    const existing = [...appeals.values()].find((a) => a.tenantId === c.tenantId && a.caseId === kase.id);
    if (existing) return { appealId: existing.id, caseId: kase.id, status: existing.status, duplicate: true };
    if (kase.status !== "decided" || !kase.decision || kase.decision.outcome === "dismiss")
      fail("INVALID_STATE", "no appealable decision", 409);
    const grounds = textOf(input, "grounds", 2000);
    bump("appeal", c, limits.appealsPerActor);
    const appeal = { id: idFactory(), tenantId: c.tenantId, caseId: kase.id, appellantId: c.actorId,
      grounds, status: "open", claimedBy: null, outcome: null, decidedBy: null, reason: null, clause: null, seq: ++seq };
    appeals.set(key(c.tenantId, appeal.id), appeal);
    kase.status = "appeal_open"; kase.version += 1;
    log(c.tenantId, "appeal_filed", c.actorId, kase.id);
    return { appealId: appeal.id, caseId: kase.id, status: appeal.status, duplicate: false };
  }
  function findAppeal(tenantId, appealId) {
    const appeal = appeals.get(key(tenantId, appealId));
    if (!appeal) fail("NOT_FOUND", "appeal", 404);
    return appeal;
  }
  async function claimAppeal(input = {}) {
    const c = ctx(input); requireModerator(c); rejectForbidden(input);
    const appeal = findAppeal(c.tenantId, input.appealId);
    const kase = findCase(c.tenantId, appeal.caseId);
    if (appeal.status !== "open") fail("INVALID_STATE", appeal.status, 409);
    assertNeutral(c, kase, [kase.decision.decidedBy, appeal.appellantId]);
    if (appeal.claimedBy && appeal.claimedBy !== c.actorId) fail("INVALID_STATE", "claimed by another moderator", 409);
    if (!appeal.claimedBy) { appeal.claimedBy = c.actorId; log(c.tenantId, "case_claimed", c.actorId, kase.id); }
    return { appealId: appeal.id, caseId: kase.id, status: appeal.status, claimedByMe: true,
      outcomeAppealed: kase.decision.outcome, grounds: appeal.grounds };
  }
  async function decideAppeal(input = {}) {
    const c = ctx(input); requireModerator(c); rejectForbidden(input);
    const appeal = findAppeal(c.tenantId, input.appealId);
    const kase = findCase(c.tenantId, appeal.caseId);
    if (appeal.status !== "open") fail("INVALID_STATE", appeal.status, 409);
    assertNeutral(c, kase, [kase.decision.decidedBy, appeal.appellantId]);
    if (appeal.claimedBy !== c.actorId) fail("INVALID_STATE", "claim the appeal before deciding", 409);
    if (!["uphold", "overturn"].includes(input.outcome)) fail("VALIDATION", "outcome");
    if (!POLICY_CLAUSES[input.clause]) fail("POLICY_CLAUSE", "unknown clause", 422);
    const reason = reasonOf(input);
    let effectStatus = "not_needed"; let reputationStatus = "not_needed";
    if (input.outcome === "overturn") {
      const reverse = { warn: "retract_warning", hide: "restore", restrict: "unrestrict", suspend: "unsuspend" }[kase.decision.outcome];
      if (reverse && !(reverse === "restore" && kase.contentState === "gone"))
        effectStatus = await applyEffect({ kind: reverse, tenantId: c.tenantId, caseId: kase.id,
          contentType: kase.contentType, contentId: kase.contentId, authorId: kase.authorId });
      kase.decision.overturned = true;
      if (kase.decision.outcome === "hide") kase.provisionalHidden = false;
      reputationStatus = await sidePort(options.reputationPort,
        { kind: "sanction_corrected", tenantId: c.tenantId, caseId: kase.id, authorId: kase.authorId,
          outcome: kase.decision.outcome });
    }
    appeal.status = "decided"; appeal.outcome = input.outcome; appeal.decidedBy = c.actorId;
    appeal.reason = reason; appeal.clause = input.clause; appeal.claimedBy = null;
    kase.status = "closed"; kase.version += 1;
    actions.push({ id: idFactory(), tenantId: c.tenantId, caseId: kase.id, kind: `appeal_${input.outcome}`,
      clause: input.clause, policyVersion, reason, actorId: c.actorId, seq: ++seq });
    log(c.tenantId, "appeal_decided", c.actorId, kase.id, reason);
    const notifyStatus = await sidePort(options.notifyPort,
      { kind: "appeal_notice", tenantId: c.tenantId, caseId: kase.id, authorId: kase.authorId, outcome: input.outcome, reason });
    return { appealId: appeal.id, caseId: kase.id, status: appeal.status, outcome: appeal.outcome,
      effectStatus, reputationStatus, notifyStatus, decisionOverturned: kase.decision.overturned };
  }

  async function revealReporter(input = {}) {
    const c = ctx(input); requireOps(c); rejectForbidden(input);
    const report = reports.get(key(c.tenantId, input.reportId));
    if (!report || !report.reporterId) fail("NOT_FOUND", "report", 404);
    const reason = reasonOf(input);
    log(c.tenantId, "reporter_revealed", c.actorId, report.caseId, reason);
    return { reportId: report.id, caseId: report.caseId, reporterId: report.reporterId };
  }
  function listAudit(input = {}) {
    const c = ctx(input); requireModerator(c);
    return audit.filter((a) => a.tenantId === c.tenantId).map((a) => ({
      seq: a.seq, action: a.action, caseId: a.caseId,
      actorId: a.pseudonym ? reporterRef(a.tenantId, a.actorId) : a.actorId,
      reason: a.reason, messageBn: a.messageBn, messageEn: a.messageEn }));
  }
  function listActions(input = {}) {
    const c = ctx(input); requireModerator(c);
    return actions.filter((a) => a.tenantId === c.tenantId).map((a) => ({ ...a }));
  }

  return { fileReport, submitAutomatedFlag, listQueue, claimCase, releaseCase, reassignCase,
    emergencyHide, getCase, listMyCases, decideCase, appealCase, claimAppeal, decideAppeal,
    revealReporter, listAudit, listActions,
    setEnabled(v) { enabled = v !== false; }, isEnabled: () => enabled };
}

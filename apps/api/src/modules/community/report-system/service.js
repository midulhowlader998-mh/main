import { createHash, randomUUID } from "node:crypto";
import { fail } from "./errors.js";

/**
 * Steps 501-505 report system: a report is a review signal, never proof
 * and never an automatic punishment. Reports about one target in one
 * category gather into a review cluster, but every reporter stays
 * separate and private: the target owner never learns who reported, what
 * they wrote, their evidence, or how many reported. Child-safety reports
 * go first in the queue and are always accepted, even when ordinary
 * filing is disabled or a reporter is restricted for bad-faith reports.
 * Honest status everywhere: without a host target resolver a report is
 * not filed at all; without an action executor a decision is recorded
 * as enforcement_not_connected, never as applied; without a notifier
 * the outcome waits in "my reports", never claimed sent; evidence is
 * metadata until an evidence store is connected. Ordering uses a
 * sequence number, so no clock claim is made. In-memory reference store;
 * the migration is the durable model, not applied to a live database.
 */
export const TARGET_TYPES = Object.freeze(["course", "book", "comment", "message", "seller_product", "theme", "plugin"]);
export const REPORT_CATEGORIES = Object.freeze(["child_safety", "personal_info", "harassment", "fraud", "copyright", "misinformation", "spam", "other"]);
export const REPORT_STATES = Object.freeze(["submitted", "under_review", "action_taken", "dismissed", "appealed"]);
export const DECISION_ACTIONS = Object.freeze(["dismiss_no_violation", "dismiss_insufficient_evidence",
  "hide_content", "remove_content", "warn_owner", "restrict_owner", "escalate_child_safety"]);
const PRIORITY = { child_safety: "critical", personal_info: "high", harassment: "high", fraud: "high",
  copyright: "normal", misinformation: "normal", spam: "low", other: "normal" };
const PRIORITY_RANK = { critical: 0, high: 1, normal: 2, low: 3 };
const EVIDENCE_MIME = new Set(["image/png", "image/jpeg", "image/webp", "application/pdf", "text/plain"]);
const FORBIDDEN = ["reporterId", "ownerId", "targetOwnerId", "status", "state", "priority", "clusterId",
  "reportCount", "reporterCount", "distinctReporters", "decision", "decidedBy", "assigneeId", "verified",
  "badFaith", "badFaithCount", "reliability", "enforcementStatus", "notificationStatus", "appealStatus",
  "hidden", "removed", "score", "points"];
const AUDIT_TEXT = {
  report_filed: ["অভিযোগ জমা হয়েছে; অভিযোগই প্রমাণ নয়।", "Report filed; a report alone is not proof."],
  report_duplicate: ["একই অভিযোগ আগেই জমা ছিল; নতুন সারি তৈরি হয়নি।", "The same report was already filed; no new row was created."],
  cluster_claimed: ["পর্যালোচক অভিযোগ-গুচ্ছ নিয়েছেন।", "A reviewer claimed the report cluster."],
  decision_action: ["পর্যালোচনা শেষে ব্যবস্থা নেওয়া হয়েছে।", "Review finished and action was taken."],
  decision_dismissed: ["পর্যালোচনা করে অভিযোগ খারিজ হয়েছে।", "The report was reviewed and dismissed."],
  bad_faith_marked: ["অভিযোগ ভিত্তিহীন বলে চিহ্নিত হয়েছে।", "A report was marked bad-faith."],
  enforcement_failed: ["ব্যবস্থা কার্যকর করা যায়নি; সিদ্ধান্ত লেখা হয়নি।", "The action could not be applied; no decision was recorded."],
  appeal_filed: ["আপিল জমা হয়েছে।", "Appeal filed."],
  appeal_upheld: ["আপিলে আগের সিদ্ধান্ত বহাল আছে।", "The original decision stands after appeal."],
  appeal_overturned: ["আপিলে আগের সিদ্ধান্ত বদলে গেছে।", "The original decision was overturned on appeal."],
  evidence_accessed: ["প্রমাণ ফাইলে প্রবেশ দেওয়া হয়েছে।", "Evidence file access was granted."],
};
const STATUS_TEXT = {
  submitted: ["জমা হয়েছে, পর্যালোচনার অপেক্ষায়। অভিযোগ মানেই বস্তুটি দোষী নয়।", "Filed and awaiting review. A report does not mean the item is guilty."],
  under_review: ["পর্যালোচনা চলছে।", "Under review."],
  action_taken: ["পর্যালোচনা শেষে ব্যবস্থা নেওয়া হয়েছে।", "Review finished and action was taken."],
  dismissed: ["পর্যালোচনা করে ব্যবস্থা নেওয়ার মতো কিছু পাওয়া যায়নি।", "Reviewed; nothing requiring action was found."],
  appealed: ["আপিল পর্যালোচনা চলছে।", "Appeal under review."],
};
const isStr = (v, max) => typeof v === "string" && v.trim().length > 0 && v.length <= max;
const clean = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);
const hash = (s) => createHash("sha256").update(s).digest("hex");

export function createReportSystemService(options = {}) {
  const reports = new Map(); const clusters = new Map(); const appeals = new Map();
  const audit = []; const idem = new Map(); const counters = new Map();
  let seq = 0; let enabled = options.enabled !== false;
  const limits = { reportsPerReporter: 100, childSafetyPerReporter: 100, evidencePerReport: 5,
    evidenceMaxBytes: 10 * 1024 * 1024, badFaithRestrictionAt: 3, ...(options.limits ?? {}) };
  const idFactory = options.idFactory ?? (() => randomUUID());
  const key = (t, id) => `${t}\0${id}`;

  function ctx(input = {}) {
    if (!isStr(input.tenantId, 128)) fail("VALIDATION", "tenant required");
    return { tenantId: input.tenantId, actorId: isStr(input.actorId, 128) ? input.actorId : null,
      isReviewer: input.isReviewer === true, isPlatformAdmin: input.isPlatformAdmin === true,
      ageBand: ["adult", "minor", "unknown"].includes(input.ageBand) ? input.ageBand : "unknown" };
  }
  function requireActor(c) { if (!c.actorId) fail("AUTH_REQUIRED", "guest", 401); }
  function requireReviewer(c) {
    requireActor(c);
    if (c.ageBand !== "adult") fail("AGE_RESTRICTED", "adult reviewer only", 403);
    if (!c.isReviewer && !c.isPlatformAdmin) fail("FORBIDDEN", "reviewer only", 403);
  }
  function rejectForbidden(input) {
    for (const f of FORBIDDEN) if (f in (input ?? {})) fail("FORBIDDEN_FIELD", f, 422);
  }
  function bump(kind, c, cap) {
    const k = `${kind}\0${c.tenantId}\0${c.actorId}`; const n = (counters.get(k) ?? 0) + 1;
    if (n > cap) fail("RATE_LIMITED", kind, 429); counters.set(k, n);
  }
  function log(tenantId, action, actorId, ref = {}) {
    const [bn, en] = AUDIT_TEXT[action];
    audit.push({ seq: ++seq, tenantId, action, actorId, reportId: ref.reportId ?? null,
      clusterId: ref.clusterId ?? null, messageBn: bn, messageEn: en });
  }
  function screenText(text) {
    const t = text ?? "";
    if (/[\w.+-]+@[\w-]+\.[\w.]+/.test(t) || /(?:\+?880|0)1[3-9]\d{8}/.test(t.replace(/[\s-]/g, ""))
      || /\b\d[\d\s-]{9,}\d\b/.test(t)) fail("PERSONAL_INFO", "contact data", 422);
    if (/(javascript:|data:text\/html)/i.test(t)) fail("VALIDATION", "unsafe link", 422);
  }
  function reasonOf(input, field = "reason") {
    const r = clean(input?.[field]);
    if (!r || r.length > 1000) fail("REASON_REQUIRED", field, 422);
    screenText(r); return r;
  }
  function getReport(c, reportId) {
    const r = isStr(reportId, 128) ? reports.get(key(c.tenantId, reportId)) : null;
    if (!r) fail("NOT_FOUND", "report", 404);
    return r;
  }
  const clusterOf = (r) => clusters.get(key(r.tenantId, r.clusterId));
  const clusterReports = (cl) => cl.reportIds.map((id) => reports.get(key(cl.tenantId, id))).filter(Boolean);
  function reporterHistory(tenantId, reporterId) {
    const mine = [...reports.values()].filter((r) => r.tenantId === tenantId && r.reporterId === reporterId);
    return { total: mine.length, badFaith: mine.filter((r) => r.badFaith).length,
      actionTaken: mine.filter((r) => r.status === "action_taken").length,
      dismissed: mine.filter((r) => r.status === "dismissed" && !r.badFaith).length };
  }
  async function resolveTarget(c, targetType, targetId) {
    if (typeof options.targetResolver !== "function") fail("TARGET_UNVERIFIABLE", "no resolver", 503);
    let t;
    try { t = await options.targetResolver({ tenantId: c.tenantId, targetType, targetId }); }
    catch { fail("TARGET_UNVERIFIABLE", "resolver failed", 503); }
    if (!t) fail("TARGET_NOT_FOUND", "target", 404);
    if (!isStr(t.ownerId, 128)) fail("TARGET_UNVERIFIABLE", "owner unknown", 503);
    return { ownerId: t.ownerId, titleBn: clean(t.titleBn), titleEn: clean(t.titleEn),
      state: ["active", "hidden", "deleted"].includes(t.state) ? t.state : "active" };
  }
  function validateEvidence(input) {
    const list = input.evidence ?? [];
    if (!Array.isArray(list) || list.length > limits.evidencePerReport) fail("EVIDENCE_INVALID", "count", 422);
    return list.map((e) => {
      if (!e || typeof e !== "object" || "url" in e || "publicUrl" in e) fail("EVIDENCE_INVALID", "no public url", 422);
      if (!isStr(e.name, 200) || !EVIDENCE_MIME.has(e.mime)
        || !Number.isInteger(e.sizeBytes) || e.sizeBytes <= 0 || e.sizeBytes > limits.evidenceMaxBytes
        || (e.sha256 !== undefined && !/^[a-f0-9]{64}$/i.test(e.sha256 ?? "")))
        fail("EVIDENCE_INVALID", "metadata", 422);
      return { id: idFactory(), name: e.name.trim(), mime: e.mime, sizeBytes: e.sizeBytes,
        sha256: e.sha256 ? e.sha256.toLowerCase() : null,
        storageStatus: typeof options.evidenceStore === "function" ? "connected" : "metadata_only_not_connected" };
    });
  }
  async function notify(c, recipientId, kind, report, messageBn, messageEn) {
    if (typeof options.notifier !== "function") return "not_connected";
    try {
      const ok = await options.notifier({ tenantId: c.tenantId, recipientId, kind, reportId: report.id, messageBn, messageEn });
      return ok === true ? "sent" : "failed";
    } catch { return "failed"; }
  }
  function reporterView(r, extra = {}) {
    const [bn, en] = STATUS_TEXT[r.status];
    return { id: r.id, targetType: r.targetType, targetId: r.targetId,
      targetTitleBn: r.snapshot.titleBn, targetTitleEn: r.snapshot.titleEn,
      category: r.category, description: r.description, status: r.status,
      statusMessageBn: bn, statusMessageEn: en,
      evidence: r.evidence.map((e) => ({ ...e })),
      decisionAction: r.decision?.action ?? null,
      outcomeMessageBn: r.decision?.reporterMessageBn ?? null,
      outcomeMessageEn: r.decision?.reporterMessageEn ?? null,
      enforcementStatus: r.decision?.enforcementStatus ?? null,
      notificationStatus: r.notificationStatus,
      appealStatus: r.appealId ? appeals.get(key(r.tenantId, r.appealId))?.status ?? null : null,
      canAppeal: r.status === "dismissed" && !r.appealId,
      version: r.version, seq: r.seq, ...extra };
  }
  function reviewerClusterView(cl) {
    const rows = clusterReports(cl);
    const first = rows[0];
    return { clusterId: cl.id, targetType: cl.targetType, targetId: cl.targetId,
      targetTitleBn: first?.snapshot.titleBn ?? null, targetTitleEn: first?.snapshot.titleEn ?? null,
      targetOwnerId: first?.targetOwnerId ?? null, category: cl.category,
      priority: PRIORITY[cl.category], status: cl.status, assigneeId: cl.assigneeId,
      distinctReporterCount: new Set(rows.map((r) => r.reporterId)).size,
      reportCount: rows.length, version: cl.version, seq: cl.seq,
      autoActionTaken: false,
      reports: rows.map((r) => ({ id: r.id, reporterId: r.reporterId, description: r.description,
        status: r.status, badFaith: r.badFaith,
        reporterHistory: reporterHistory(r.tenantId, r.reporterId),
        evidence: r.evidence.map((e) => ({ ...e })), version: r.version, seq: r.seq })) };
  }
  function ownerNoticeView(r) {
    // Privacy boundary: no reporter, no description, no evidence, no count.
    return { caseId: r.id, targetType: r.targetType, targetId: r.targetId,
      targetTitleBn: r.snapshot.titleBn, targetTitleEn: r.snapshot.titleEn,
      category: r.category, status: r.status, decisionAction: r.decision?.action ?? null,
      ownerMessageBn: r.decision?.ownerMessageBn ?? null,
      ownerMessageEn: r.decision?.ownerMessageEn ?? null,
      enforcementStatus: r.decision?.enforcementStatus ?? null,
      appealStatus: r.appealId ? appeals.get(key(r.tenantId, r.appealId))?.status ?? null : null,
      canAppeal: r.status === "action_taken" && !r.appealId, version: r.version };
  }

  async function fileReport(input = {}) {
    rejectForbidden(input);
    const c = ctx(input); requireActor(c); // minors may report; safety has no age gate
    if (!TARGET_TYPES.includes(input.targetType) || !isStr(input.targetId, 128))
      fail("VALIDATION", "target", 422);
    if (!REPORT_CATEGORIES.includes(input.category)) fail("VALIDATION", "category", 422);
    const description = clean(input.description);
    if (!description || description.length < 5 || description.length > 2000)
      fail("DESCRIPTION_REQUIRED", "description", 422);
    screenText(description);
    const evidence = validateEvidence(input);
    const childSafety = input.category === "child_safety";
    if (!enabled && !childSafety) fail("MODULE_DISABLED", "disabled", 503);
    const history = reporterHistory(c.tenantId, c.actorId);
    if (!childSafety && history.badFaith >= limits.badFaithRestrictionAt)
      fail("REPORTER_RESTRICTED", "bad faith", 403);
    const idemKey = clean(input.idempotencyKey);
    const payloadHash = hash(JSON.stringify([input.targetType, input.targetId, input.category, description]));
    if (idemKey) {
      const seen = idem.get(`${c.tenantId}\0${c.actorId}\0${idemKey}`);
      if (seen) {
        if (seen.payloadHash !== payloadHash) fail("IDEMPOTENCY_CONFLICT", "key reuse", 409);
        return reporterView(getReport(c, seen.reportId), { duplicate: true });
      }
    }
    const target = await resolveTarget(c, input.targetType, input.targetId);
    if (target.ownerId === c.actorId) fail("SELF_REPORT", "own target", 422);
    if (target.state === "deleted") fail("TARGET_GONE", "deleted", 410);
    // Same reporter, same target, same category, still open: one row only.
    const existing = [...reports.values()].find((r) => r.tenantId === c.tenantId
      && r.reporterId === c.actorId && r.targetType === input.targetType
      && r.targetId === input.targetId && r.category === input.category
      && ["submitted", "under_review", "appealed"].includes(r.status));
    if (existing) {
      log(c.tenantId, "report_duplicate", c.actorId, { reportId: existing.id, clusterId: existing.clusterId });
      if (idemKey) idem.set(`${c.tenantId}\0${c.actorId}\0${idemKey}`, { payloadHash, reportId: existing.id });
      return reporterView(existing, { duplicate: true });
    }
    bump(childSafety ? "childSafety" : "report", c,
      childSafety ? limits.childSafetyPerReporter : limits.reportsPerReporter);
    let cluster = [...clusters.values()].find((cl) => cl.tenantId === c.tenantId
      && cl.targetType === input.targetType && cl.targetId === input.targetId
      && cl.category === input.category && ["open", "under_review"].includes(cl.status));
    if (!cluster) {
      cluster = { id: idFactory(), tenantId: c.tenantId, targetType: input.targetType,
        targetId: input.targetId, category: input.category, status: "open",
        assigneeId: null, reportIds: [], version: 1, seq: ++seq };
      clusters.set(key(c.tenantId, cluster.id), cluster);
    }
    const report = { id: idFactory(), tenantId: c.tenantId, clusterId: cluster.id,
      reporterId: c.actorId, targetType: input.targetType, targetId: input.targetId,
      targetOwnerId: target.ownerId,
      snapshot: { titleBn: target.titleBn, titleEn: target.titleEn, stateAtFiling: target.state },
      category: input.category, description, evidence, status: "submitted",
      badFaith: false, decision: null, appealId: null, notificationStatus: "not_sent_yet",
      version: 1, seq: ++seq };
    reports.set(key(c.tenantId, report.id), report);
    cluster.reportIds.push(report.id);
    if (idemKey) idem.set(`${c.tenantId}\0${c.actorId}\0${idemKey}`, { payloadHash, reportId: report.id });
    log(c.tenantId, "report_filed", c.actorId, { reportId: report.id, clusterId: cluster.id });
    return reporterView(report, { duplicate: false, priority: PRIORITY[report.category] });
  }

  async function myReports(input = {}) {
    const c = ctx(input); requireActor(c);
    const mine = [...reports.values()]
      .filter((r) => r.tenantId === c.tenantId && r.reporterId === c.actorId)
      .sort((a, b) => b.seq - a.seq);
    const history = reporterHistory(c.tenantId, c.actorId);
    return { total: mine.length, emptyState: mine.length ? null : "no_reports",
      reporterWarning: history.badFaith > 0
        ? { badFaithCount: history.badFaith,
            messageBn: "কিছু অভিযোগ ভিত্তিহীন বলে চিহ্নিত হয়েছে; সত্যিকারের সমস্যায় অভিযোগ করুন, শিশু-নিরাপত্তার অভিযোগ সবসময় খোলা।",
            messageEn: "Some reports were marked bad-faith; report genuine problems, and child-safety reporting is always open." }
        : null,
      reports: mine.map((r) => reporterView(r)) };
  }

  async function reviewQueue(input = {}) {
    const c = ctx(input); requireReviewer(c);
    const open = [...clusters.values()]
      .filter((cl) => cl.tenantId === c.tenantId && ["open", "under_review", "appealed"].includes(cl.status))
      // A reviewer who reported or owns the target never sees the cluster,
      // so other reporters' identities stay private from them too.
      .filter((cl) => !clusterReports(cl).some((r) => r.reporterId === c.actorId || r.targetOwnerId === c.actorId))
      .sort((a, b) => PRIORITY_RANK[PRIORITY[a.category]] - PRIORITY_RANK[PRIORITY[b.category]] || a.seq - b.seq);
    const views = [];
    for (const cl of open) {
      const view = reviewerClusterView(cl);
      // Snapshot survives target deletion; current state is reported honestly.
      if (typeof options.targetResolver === "function") {
        try {
          const t = await options.targetResolver({ tenantId: c.tenantId, targetType: cl.targetType, targetId: cl.targetId });
          view.targetCurrentState = t ? (t.state ?? "active") : "deleted";
        } catch { view.targetCurrentState = "unknown"; }
      } else view.targetCurrentState = "unknown";
      views.push(view);
    }
    return { total: views.length, emptyState: views.length ? null : "queue_empty", clusters: views };
  }

  function checkReviewerConflict(c, cl) {
    const rows = clusterReports(cl);
    if (rows.some((r) => r.reporterId === c.actorId || r.targetOwnerId === c.actorId))
      fail("CONFLICT_OF_INTEREST", "own report or target", 403);
  }
  async function claimCluster(input = {}) {
    rejectForbidden(input);
    const c = ctx(input); requireReviewer(c);
    const report = getReport(c, input.reportId);
    const cl = clusterOf(report);
    if (!["open", "under_review"].includes(cl.status)) fail("INVALID_STATE", cl.status, 409);
    if (input.expectedVersion !== undefined && input.expectedVersion !== cl.version)
      fail("VERSION_CONFLICT", "cluster", 409);
    checkReviewerConflict(c, cl);
    if (cl.assigneeId && cl.assigneeId !== c.actorId && !c.isPlatformAdmin)
      fail("FORBIDDEN", "claimed by another reviewer", 403);
    cl.assigneeId = c.actorId; cl.status = "under_review"; cl.version += 1;
    for (const r of clusterReports(cl)) if (r.status === "submitted") { r.status = "under_review"; r.version += 1; }
    log(c.tenantId, "cluster_claimed", c.actorId, { reportId: report.id, clusterId: cl.id });
    return reviewerClusterView(cl);
  }

  async function decideReport(input = {}) {
    rejectForbidden(input);
    const c = ctx(input); requireReviewer(c);
    const report = getReport(c, input.reportId);
    const cl = clusterOf(report);
    if (cl.status !== "under_review") fail("INVALID_STATE", cl.status, 409);
    if (input.expectedVersion !== undefined && input.expectedVersion !== cl.version)
      fail("VERSION_CONFLICT", "cluster", 409);
    checkReviewerConflict(c, cl);
    if (cl.assigneeId !== c.actorId && !c.isPlatformAdmin)
      fail("FORBIDDEN", "claim first", 403);
    if (!DECISION_ACTIONS.includes(input.action)) fail("VALIDATION", "action", 422);
    const reason = reasonOf(input);
    const dismissing = input.action.startsWith("dismiss_");
    if (cl.category === "child_safety" && input.action !== "escalate_child_safety" && !dismissing)
      fail("VALIDATION", "child safety must escalate or be dismissed with reason", 422);
    const badFaithIds = input.badFaithReportIds ?? [];
    if (!Array.isArray(badFaithIds) || (badFaithIds.length && !dismissing))
      fail("VALIDATION", "bad faith only on dismissal", 422);
    const rows = clusterReports(cl).filter((r) => r.status === "under_review");
    for (const id of badFaithIds)
      if (!rows.some((r) => r.id === id)) fail("VALIDATION", "bad faith id outside cluster", 422);
    // Enforcement first: a failed executor leaves no fake decision behind.
    let enforcementStatus = dismissing ? "not_required" : "enforcement_not_connected";
    if (!dismissing && typeof options.actionExecutor === "function") {
      let result;
      try {
        result = await options.actionExecutor({ tenantId: c.tenantId, targetType: cl.targetType,
          targetId: cl.targetId, action: input.action, reportIds: rows.map((r) => r.id), reason });
      } catch { result = null; }
      if (!result || result.applied !== true) {
        log(c.tenantId, "enforcement_failed", c.actorId, { reportId: report.id, clusterId: cl.id });
        fail("ENFORCEMENT_FAILED", input.action, 502);
      }
      enforcementStatus = "applied";
    }
    const reporterMessageBn = clean(input.reporterMessageBn)
      ?? (dismissing ? "পর্যালোচনা করে ব্যবস্থা নেওয়ার মতো কিছু পাওয়া যায়নি।" : "পর্যালোচনা শেষে ব্যবস্থা নেওয়া হয়েছে।");
    const reporterMessageEn = clean(input.reporterMessageEn)
      ?? (dismissing ? "Reviewed; nothing requiring action was found." : "Review finished and action was taken.");
    const ownerMessageBn = clean(input.ownerMessageBn)
      ?? (dismissing ? null : "আপনার বস্তুর বিষয়ে পর্যালোচনার পর ব্যবস্থা নেওয়া হয়েছে; আপিল করা যাবে।");
    const ownerMessageEn = clean(input.ownerMessageEn)
      ?? (dismissing ? null : "Action was taken on your item after review; you may appeal.");
    for (const m of [reporterMessageBn, reporterMessageEn, ownerMessageBn, ownerMessageEn])
      if (m) screenText(m);
    const decision = { action: input.action, reason, decidedBy: c.actorId, enforcementStatus,
      reporterMessageBn, reporterMessageEn, ownerMessageBn, ownerMessageEn };
    for (const r of rows) {
      r.status = dismissing ? "dismissed" : "action_taken";
      r.decision = { ...decision }; r.version += 1;
      if (badFaithIds.includes(r.id)) {
        r.badFaith = true;
        log(c.tenantId, "bad_faith_marked", c.actorId, { reportId: r.id, clusterId: cl.id });
      }
    }
    cl.status = "decided"; cl.version += 1;
    log(c.tenantId, dismissing ? "decision_dismissed" : "decision_action", c.actorId,
      { reportId: report.id, clusterId: cl.id });
    for (const r of rows)
      r.notificationStatus = await notify(c, r.reporterId, "report_decision", r, reporterMessageBn, reporterMessageEn);
    if (!dismissing && rows[0])
      await notify(c, rows[0].targetOwnerId, "report_action_owner", rows[0], ownerMessageBn, ownerMessageEn);
    return { clusterId: cl.id, affectedReports: rows.length, action: input.action,
      enforcementStatus, status: dismissing ? "dismissed" : "action_taken",
      notificationStatus: rows[0]?.notificationStatus ?? "not_connected", version: cl.version };
  }

  async function ownerNotices(input = {}) {
    const c = ctx(input); requireActor(c);
    const mine = [...reports.values()]
      .filter((r) => r.tenantId === c.tenantId && r.targetOwnerId === c.actorId
        && ["action_taken", "appealed"].includes(r.status))
      .sort((a, b) => b.seq - a.seq);
    // One notice per decided cluster, not one per reporter (count stays private).
    const seen = new Set(); const notices = [];
    for (const r of mine) {
      if (seen.has(r.clusterId)) continue;
      seen.add(r.clusterId); notices.push(ownerNoticeView(r));
    }
    return { total: notices.length, emptyState: notices.length ? null : "no_notices", notices };
  }

  async function appealReport(input = {}) {
    rejectForbidden(input);
    const c = ctx(input); requireActor(c);
    const report = getReport(c, input.reportId);
    const isReporter = report.reporterId === c.actorId;
    const isOwner = report.targetOwnerId === c.actorId;
    if (!isReporter && !isOwner) fail("NOT_FOUND", "report", 404); // existence stays private
    if (report.appealId) fail("INVALID_STATE", "already appealed", 409);
    if (isReporter && report.status !== "dismissed") fail("INVALID_STATE", report.status, 409);
    if (isOwner && !isReporter && report.status !== "action_taken") fail("INVALID_STATE", report.status, 409);
    const grounds = clean(input.grounds);
    if (!grounds || grounds.length < 5 || grounds.length > 2000) fail("VALIDATION", "grounds", 422);
    screenText(grounds);
    const appeal = { id: idFactory(), tenantId: c.tenantId, reportId: report.id,
      appellantId: c.actorId, appellantRole: isReporter ? "reporter" : "owner",
      grounds, status: "open", previousStatus: report.status,
      originalDeciderId: report.decision?.decidedBy ?? null, outcome: null, decidedBy: null, seq: ++seq };
    appeals.set(key(c.tenantId, appeal.id), appeal);
    report.appealId = appeal.id; report.status = "appealed"; report.version += 1;
    const cl = clusterOf(report); cl.status = "appealed"; cl.version += 1;
    log(c.tenantId, "appeal_filed", c.actorId, { reportId: report.id, clusterId: cl.id });
    return { appealId: appeal.id, reportId: report.id, status: "appealed",
      messageBn: "আপিল জমা হয়েছে; ভিন্ন পর্যালোচক সিদ্ধান্ত নেবেন।",
      messageEn: "Appeal filed; a different reviewer will decide." };
  }

  async function decideAppeal(input = {}) {
    rejectForbidden(input);
    const c = ctx(input); requireReviewer(c);
    const appeal = isStr(input.appealId, 128) ? appeals.get(key(c.tenantId, input.appealId)) : null;
    if (!appeal) fail("NOT_FOUND", "appeal", 404);
    if (appeal.status !== "open") fail("INVALID_STATE", appeal.status, 409);
    if (!["uphold", "overturn"].includes(input.outcome)) fail("VALIDATION", "outcome", 422);
    reasonOf(input);
    const report = getReport(c, appeal.reportId);
    const cl = clusterOf(report);
    if (c.actorId === appeal.originalDeciderId || c.actorId === appeal.appellantId
      || report.reporterId === c.actorId || report.targetOwnerId === c.actorId)
      fail("CONFLICT_OF_INTEREST", "appeal decider", 403);
    if (input.outcome === "overturn" && appeal.previousStatus === "action_taken"
      && report.decision?.enforcementStatus === "applied") {
      let result = null;
      if (typeof options.actionExecutor === "function") {
        try {
          result = await options.actionExecutor({ tenantId: c.tenantId, targetType: cl.targetType,
            targetId: cl.targetId, action: "restore_content", reportIds: [report.id], reason: input.reason });
        } catch { result = null; }
      }
      if (!result || result.applied !== true) {
        log(c.tenantId, "enforcement_failed", c.actorId, { reportId: report.id, clusterId: cl.id });
        fail("ENFORCEMENT_FAILED", "restore", 502);
      }
      report.decision = { ...report.decision, enforcementStatus: "reversed" };
    }
    appeal.status = "decided"; appeal.outcome = input.outcome; appeal.decidedBy = c.actorId;
    if (input.outcome === "uphold") {
      report.status = appeal.previousStatus;
      cl.status = "decided";
      log(c.tenantId, "appeal_upheld", c.actorId, { reportId: report.id, clusterId: cl.id });
    } else if (appeal.previousStatus === "dismissed") {
      // Dismissal overturned: back to review for a fresh decision, no
      // automatic punishment.
      report.status = "under_review"; report.decision = null; report.badFaith = false;
      cl.status = "under_review"; cl.assigneeId = null;
      log(c.tenantId, "appeal_overturned", c.actorId, { reportId: report.id, clusterId: cl.id });
    } else {
      // Owner appeal overturned: every sibling report that carried the
      // same action falls with it, so no row still claims the action.
      for (const r of clusterReports(cl))
        if (r.status === "action_taken") { r.status = "dismissed"; r.version += 1; }
      report.status = "dismissed";
      cl.status = "decided";
      log(c.tenantId, "appeal_overturned", c.actorId, { reportId: report.id, clusterId: cl.id });
    }
    report.version += 1; cl.version += 1;
    report.notificationStatus = await notify(c, appeal.appellantId, "appeal_decision", report,
      input.outcome === "uphold" ? "আপিলে আগের সিদ্ধান্ত বহাল আছে।" : "আপিলে আগের সিদ্ধান্ত বদলে গেছে।",
      input.outcome === "uphold" ? "The original decision stands after appeal." : "The original decision was overturned on appeal.");
    return { appealId: appeal.id, reportId: report.id, outcome: input.outcome,
      reportStatus: report.status, notificationStatus: report.notificationStatus };
  }

  async function evidenceAccess(input = {}) {
    const c = ctx(input); requireActor(c);
    const report = getReport(c, input.reportId);
    const isOwnReporter = report.reporterId === c.actorId;
    const isReviewer = (c.isReviewer || c.isPlatformAdmin) && c.ageBand === "adult"
      && report.targetOwnerId !== c.actorId
      && !clusterReports(clusterOf(report)).some((r) => r.reporterId === c.actorId);
    if (!isOwnReporter && !isReviewer) fail("NOT_FOUND", "report", 404);
    const ev = report.evidence.find((e) => e.id === input.evidenceId);
    if (!ev) fail("NOT_FOUND", "evidence", 404);
    if (typeof options.evidenceStore !== "function") fail("EVIDENCE_NOT_CONNECTED", "store", 503);
    let grant;
    try {
      grant = await options.evidenceStore({ tenantId: c.tenantId, reportId: report.id, evidenceId: ev.id, actorId: c.actorId });
    } catch { grant = null; }
    if (!grant || !isStr(grant.url, 2048) || !grant.url.startsWith("https://"))
      fail("EVIDENCE_NOT_CONNECTED", "no grant", 503);
    log(c.tenantId, "evidence_accessed", c.actorId, { reportId: report.id, clusterId: report.clusterId });
    return { evidenceId: ev.id, name: ev.name, mime: ev.mime, url: grant.url, accessStatus: "granted" };
  }

  async function listAudit(input = {}) {
    const c = ctx(input); requireReviewer(c);
    const rows = audit.filter((a) => a.tenantId === c.tenantId);
    return { total: rows.length, entries: rows.map((a) => ({ ...a })) };
  }
  async function setEnabled(input = {}) {
    const c = ctx(input); requireReviewer(c);
    if (!c.isPlatformAdmin) fail("FORBIDDEN", "platform admin", 403);
    enabled = input.enabled === true;
    return { enabled };
  }

  return { fileReport, myReports, reviewQueue, claimCluster, decideReport, ownerNotices,
    appealReport, decideAppeal, evidenceAccess, listAudit, setEnabled };
}

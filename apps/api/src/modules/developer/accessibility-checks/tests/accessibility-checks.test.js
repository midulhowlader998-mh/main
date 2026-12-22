// ধাপ ৭১৬–৭২০ QA: মূল প্রবাহের পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { AccessibilityChecksService, ACCESSIBILITY_ROLES, TASK_STATES,
  FONT_SCALES } from "../service.js";
import { RULES, SEVERITIES, SUBJECT_TYPES, ELEMENT_TYPES,
  INTERACTIVE_TYPES, contrastRatio, runAudit } from "../rules.js";
import { accessibilityScreen } from "../screen.js";
import { createAccessibilityRoutes, ACCESSIBILITY_ROUTES }
  from "../routes.js";

const admin = { tenantId: "platform", actorId: "admin-1", role: "super_admin" };
const reviewer = { tenantId: "platform", actorId: "rev-1", role: "reviewer" };
const tenantAdmin = { tenantId: "school-1", actorId: "ta-1", role: "tenant_admin" };
const member = { tenantId: "school-1", actorId: "m-1", role: "member" };
const otherAdmin = { tenantId: "school-2", actorId: "ta-2", role: "tenant_admin" };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const subject = { subjectType: "theme", subjectId: "school-theme",
  subjectVersion: "1.0.0" };
const good = () => ([
  { id: "title", type: "heading", headingLevel: 1,
    labelBn: "ড্যাশবোর্ড", labelEn: "Dashboard",
    foregroundColor: "#14231b", backgroundColor: "#ffffff",
    textSize: "large" },
  { id: "save", type: "button", labelBn: "সংরক্ষণ করুন",
    labelEn: "Save changes", foregroundColor: "#ffffff",
    backgroundColor: "#14532d", focusColor: "#14532d",
    surfaceColor: "#ffffff",
    focusable: true, focusVisible: true, focusOrder: 1,
    touchWidthPx: 120, touchHeightPx: 48 },
  { id: "name", type: "input", labelBn: "নাম", labelEn: "Name",
    foregroundColor: "#14231b", backgroundColor: "#ffffff",
    focusColor: "#14532d", focusable: true, focusVisible: true,
    focusOrder: 2, touchWidthPx: 200, touchHeightPx: 48,
    errorTextBn: "নাম লিখতে হবে", errorTextEn: "Name is required",
    errorNotColorOnly: true },
  { id: "hero", type: "image", altBn: "বিদ্যালয়ের ছবি",
    altEn: "Photo of the school" },
  { id: "confirm", type: "dialog", labelBn: "নিশ্চিত করুন",
    labelEn: "Confirm", foregroundColor: "#14231b",
    backgroundColor: "#ffffff", focusTrap: true, focusReturn: true },
  { id: "results", type: "table", labelBn: "ফলাফল", labelEn: "Results",
    foregroundColor: "#14231b", backgroundColor: "#ffffff",
    headerRow: true },
  { id: "note", type: "text", labelBn: "টীকা", labelEn: "Note",
    foregroundColor: "#3f5548", backgroundColor: "#ffffff" },
]);

test("গণনা বাঁধা: নিয়ম ১৩, গুরুত্ব ৩, বিষয় ৫, উপাদান ১৫, ইন্টারঅ্যাক্টিভ ৯, ভূমিকা ৪, কাজ-অবস্থা ৪, হরফ-মাপ ৪, পথ ১৬", () => {
  assert.equal(RULES.length, 13);
  assert.equal(new Set(RULES.map((r) => r.id)).size, 13);
  assert.ok(RULES.every((r) => r.wcag && r.bn && r.en));
  assert.equal(SEVERITIES.length, 3);
  assert.equal(SUBJECT_TYPES.length, 5);
  assert.equal(ELEMENT_TYPES.length, 15);
  assert.equal(INTERACTIVE_TYPES.length, 9);
  assert.equal(ACCESSIBILITY_ROLES.length, 4);
  assert.equal(TASK_STATES.length, 4);
  assert.equal(FONT_SCALES.length, 4);
  assert.equal(ACCESSIBILITY_ROUTES.length, 16);
  assert.equal(new Set(ACCESSIBILITY_ROUTES).size, 16);
});

test("ভালো ঘোষণা সব যাচাই পাস করে; কালো-সাদা অনুপাত ২১", () => {
  const r = runAudit(good());
  assert.equal(r.failed, 0, JSON.stringify(r.findings));
  assert.equal(r.checks, 22);
  assert.equal(r.passed, 22);
  assert.equal(r.publishable, true);
  assert.equal(contrastRatio("#000000", "#ffffff"), 21);
  assert.equal(contrastRatio("#ffffff", "#ffffff"), 1);
});

test("পুরো প্রবাহ: অডিট থেকে প্রতিবেদন, গেট পাস, সদস্য পড়তে পারে", () => {
  const svc = new AccessibilityChecksService();
  const gate0 = svc.publishGate(member, subject);
  assert.equal(gate0.publishable, false);
  assert.equal(gate0.code, "NO_REPORT");
  code(() => svc.assertPublishable(member, subject), "NO_REPORT");
  const report = svc.createAudit(tenantAdmin,
    { ...subject, elements: good() });
  assert.equal(report.publishable, true);
  assert.equal(report.elementCount, 7);
  assert.equal(svc.getReport(member, report.reportId).checks, 22);
  assert.equal(svc.listReports(member).total, 1);
  const gate = svc.assertPublishable(member, subject);
  assert.equal(gate.code, "GATE_PASSED");
  assert.equal(gate.critical, 0);
  assert.equal(svc.listTasks(tenantAdmin).total, 0);
});

test("প্রতিবেদনে স্থির-মাত্র ঘোষণা বাধ্যতামূলক; যন্ত্র-যাচাইয়ের দাবি নেই", () => {
  const svc = new AccessibilityChecksService();
  const report = svc.createAudit(tenantAdmin,
    { ...subject, elements: good() });
  for (const v of [report, svc.publishGate(member, subject),
    svc.listReports(member)])
    assert.equal(v.deviceVerified, false);
  assert.equal(report.staticOnly, true);
  assert.equal(report.screenReaderVerified, false);
  assert.equal(report.keyboardVerified, false);
  assert.equal(report.live, false);
});

test("বৈপরীত্য ব্যর্থ হলে critical, গেট আটকায়, সংশোধন কাজ জন্মায়", () => {
  const svc = new AccessibilityChecksService();
  const elements = good();
  elements[6] = { ...elements[6], foregroundColor: "#eeeeee" };
  const report = svc.createAudit(tenantAdmin, { ...subject, elements });
  assert.equal(report.bySeverity.critical, 1);
  assert.equal(report.publishable, false);
  const finding = report.findings.find((f) => f.ruleId === "contrast_text");
  assert.equal(finding.wcag, "1.4.3");
  assert.ok(finding.detail.ratio < 4.5);
  assert.equal(finding.detail.required, 4.5);
  const gate = svc.publishGate(member, subject);
  assert.equal(gate.code, "GATE_FAILED");
  code(() => svc.assertPublishable(member, subject), "GATE_FAILED");
  const tasks = svc.listTasks(tenantAdmin).tasks;
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].status, "open");
  assert.equal(tasks[0].severity, "critical");
});

test("কাজ সমাধান চিহ্নিত করলেও গেট খোলে না; নতুন অডিটেই খোলে", () => {
  const svc = new AccessibilityChecksService();
  const bad = good();
  bad[1] = { ...bad[1], labelEn: undefined };
  const report = svc.createAudit(tenantAdmin,
    { ...subject, elements: bad });
  assert.equal(report.bySeverity.critical, 1);
  const task = svc.listTasks(tenantAdmin).tasks[0];
  svc.assignTask(tenantAdmin, task.taskId, { assigneeId: "dev-1" });
  svc.startTask(tenantAdmin, task.taskId, {});
  const resolved = svc.resolveTask(tenantAdmin, task.taskId,
    { note: "ইংরেজি লেবেল যোগ করা হয়েছে" });
  assert.equal(resolved.status, "resolved");
  assert.equal(svc.publishGate(member, subject).publishable, false);
  svc.createAudit(tenantAdmin, { ...subject, elements: good() });
  assert.equal(svc.publishGate(member, subject).publishable, true);
});

test("লেবেল, ফোকাস, স্পর্শ, বিকল্প লেখা ও ডায়ালগের critical ধরা পড়ে", () => {
  const r = runAudit([
    { id: "b1", type: "button", foregroundColor: "#ffffff",
      backgroundColor: "#14532d", focusColor: "#14532d",
    surfaceColor: "#ffffff",
      focusable: false, focusVisible: false,
      touchWidthPx: 20, touchHeightPx: 20 },
    { id: "img", type: "image" },
    { id: "dlg", type: "dialog", foregroundColor: "#14231b",
      backgroundColor: "#ffffff", focusTrap: false, focusReturn: true },
  ]);
  const byRule = Object.fromEntries(
    r.findings.map((f) => [f.ruleId, f.severity]));
  assert.equal(byRule.label_present, "critical");
  assert.equal(byRule.keyboard_focus_visible, "critical");
  assert.equal(byRule.touch_target, "critical");
  assert.equal(byRule.alt_text, "critical");
  assert.equal(byRule.dialog_focus, "critical");
  assert.equal(r.publishable, false);
});

test("স্পর্শ ৩২px major, ৪৪px পাস; অর্থহীন লেবেল major", () => {
  const base = { id: "b1", type: "button", labelBn: "এখানে ক্লিক করুন",
    labelEn: "Click here", foregroundColor: "#ffffff",
    backgroundColor: "#14532d", focusColor: "#14532d",
    surfaceColor: "#ffffff",
    focusable: true, focusVisible: true, focusOrder: 1,
    touchWidthPx: 80, touchHeightPx: 32 };
  const r = runAudit([base]);
  assert.equal(r.bySeverity.critical, 0);
  assert.equal(r.bySeverity.major, 2);
  assert.equal(r.publishable, true);
  const ok = runAudit([{ ...base, labelBn: "সংরক্ষণ করুন",
    labelEn: "Save", touchHeightPx: 44 }]);
  assert.equal(ok.failed, 0);
});

test("রং অঘোষিত থাকলে অনুমানে পাস নয়, major ফলাফল", () => {
  const r = runAudit([{ id: "t1", type: "text",
    labelBn: "লেখা", labelEn: "Text" }]);
  assert.equal(r.failed, 1);
  assert.equal(r.findings[0].ruleId, "contrast_text");
  assert.equal(r.findings[0].severity, "major");
  assert.equal(r.findings[0].detail.declared, false);
  assert.equal(r.findings[0].detail.ratio, null);
});

test("শিরোনাম-ক্রম, ফোকাস-ক্রম, টেবিল ও গতি major; ঝলকানি critical", () => {
  const r = runAudit([
    { id: "h1", type: "heading", headingLevel: 2,
      foregroundColor: "#14231b", backgroundColor: "#ffffff" },
    { id: "h2", type: "heading", headingLevel: 4,
      foregroundColor: "#14231b", backgroundColor: "#ffffff" },
    { id: "b1", type: "button", labelBn: "এক", labelEn: "One",
      foregroundColor: "#ffffff", backgroundColor: "#14532d", focusColor: "#14532d",
      surfaceColor: "#ffffff", focusable: true, focusVisible: true,
      focusOrder: 2, touchWidthPx: 80, touchHeightPx: 48 },
    { id: "b2", type: "button", labelBn: "দুই", labelEn: "Two",
      foregroundColor: "#ffffff", backgroundColor: "#14532d", focusColor: "#14532d",
      surfaceColor: "#ffffff", focusable: true, focusVisible: true,
      focusOrder: 2, touchWidthPx: 80, touchHeightPx: 48,
      animationMs: 800, reducedMotionRespected: false,
      flashesPerSecond: 5 },
    { id: "tb", type: "table", foregroundColor: "#14231b",
      backgroundColor: "#ffffff", headerRow: false },
  ]);
  const rules = r.findings.map((f) => f.ruleId);
  assert.equal(rules.filter((x) => x === "heading_order").length, 2);
  assert.ok(rules.includes("focus_order"));
  assert.ok(rules.includes("table_headers"));
  const motion = r.findings.find((f) => f.ruleId === "motion");
  assert.equal(motion.severity, "critical");
});

test("ত্রুটি শুধু রঙে হলে critical, লেখা না থাকলে major", () => {
  const field = { id: "f1", type: "input", labelBn: "নাম",
    labelEn: "Name", foregroundColor: "#14231b",
    backgroundColor: "#ffffff", focusColor: "#14532d",
    focusable: true, focusVisible: true, focusOrder: 1,
    touchWidthPx: 200, touchHeightPx: 48 };
  const colorOnly = runAudit([{ ...field, errorTextBn: "ভুল",
    errorTextEn: "Wrong", errorNotColorOnly: false }]);
  assert.equal(colorOnly.findings[0].severity, "critical");
  const noText = runAudit([{ ...field, errorNotColorOnly: true }]);
  assert.equal(noText.findings[0].severity, "major");
});

test("ছাড়: কর্মী major-এ পারে, critical-এ নয়, কারণ বাধ্যতামূলক", () => {
  const svc = new AccessibilityChecksService();
  const elements = good();
  elements[1] = { ...elements[1], touchHeightPx: 32, backgroundColor: "#eeeeee",
    foregroundColor: "#eeeeee" };
  svc.createAudit(tenantAdmin, { ...subject, elements });
  const tasks = svc.listTasks(tenantAdmin).tasks;
  const major = tasks.find((t) => t.severity === "major");
  const critical = tasks.find((t) => t.severity === "critical");
  code(() => svc.waiveTask(reviewer, critical.taskId,
    { reason: "পরে ঠিক হবে" }), "WAIVE_CRITICAL");
  code(() => svc.waiveTask(reviewer, major.taskId, {}),
    "REASON_REQUIRED");
  code(() => svc.waiveTask(tenantAdmin, major.taskId,
    { reason: "আমরাই ঠিক করব" }), "FORBIDDEN");
  const waived = svc.waiveTask(reviewer, major.taskId,
    { reason: "ঘন তালিকায় সাময়িক ছাড়" });
  assert.equal(waived.status, "waived");
  assert.equal(waived.waivedBy, "rev-1");
  const reopened = svc.reopenTask(tenantAdmin, major.taskId, {});
  assert.equal(reopened.status, "open");
  assert.equal(reopened.waivedBy, null);
});

test("দ্বৈত জমায় একই প্রতিবেদন, একই চাবিতে ভিন্ন তথ্যে সংঘর্ষ", () => {
  const svc = new AccessibilityChecksService();
  const body = { ...subject, elements: good(), idempotencyKey: "k-1" };
  const first = svc.createAudit(tenantAdmin, body);
  const again = svc.createAudit(tenantAdmin, body);
  assert.equal(again.reportId, first.reportId);
  assert.equal(svc.listReports(tenantAdmin).total, 1);
  code(() => svc.createAudit(tenantAdmin,
    { ...body, subjectVersion: "1.0.1" }), "IDEMPOTENCY_CONFLICT");
});

test("কাজের revision সংঘর্ষ ও ভুল অবস্থায় কাজ আটকায়", () => {
  const svc = new AccessibilityChecksService();
  const elements = good();
  elements[1] = { ...elements[1], touchHeightPx: 32 };
  svc.createAudit(tenantAdmin, { ...subject, elements });
  const task = svc.listTasks(tenantAdmin).tasks[0];
  code(() => svc.startTask(tenantAdmin, task.taskId,
    { expectedRevision: 99 }), "REVISION_CONFLICT");
  svc.startTask(tenantAdmin, task.taskId, { expectedRevision: 1 });
  code(() => svc.startTask(tenantAdmin, task.taskId, {}),
    "INVALID_STATE");
  code(() => svc.resolveTask(tenantAdmin, task.taskId, {}),
    "REASON_REQUIRED");
});

test("নিজের পছন্দ: পূর্বনির্ধারিত, বদল, ভুল মাপ প্রত্যাখ্যান", () => {
  const svc = new AccessibilityChecksService();
  const before = svc.getPreferences(member);
  assert.equal(before.isDefault, true);
  assert.equal(before.preferences.fontScale, 1);
  assert.equal(before.preferences.announcements, true);
  const after = svc.setPreferences(member,
    { reducedMotion: true, fontScale: 1.5, highContrast: true });
  assert.equal(after.preferences.reducedMotion, true);
  assert.equal(after.preferences.fontScale, 1.5);
  assert.equal(svc.getPreferences(member).isDefault, false);
  code(() => svc.setPreferences(member, { fontScale: 3 }), "VALIDATION");
  code(() => svc.setPreferences(member, { reducedMotion: "yes" }),
    "VALIDATION");
});

test("পর্দা: বাংলা ও ইংরেজি, একটিমাত্র টগল, স্থির-মাত্র সতর্কতা", () => {
  const svc = new AccessibilityChecksService();
  const elements = good();
  elements[6] = { ...elements[6], foregroundColor: "#eeeeee" };
  svc.createAudit(tenantAdmin, { ...subject, elements });
  const data = svc.screenData(tenantAdmin);
  const bn = accessibilityScreen(data, "bn");
  const en = accessibilityScreen(data, "en");
  assert.equal(bn.languageToggle.count, 1);
  assert.equal(en.languageToggle.selected, "en");
  assert.equal(bn.layout, "mobile_first_cards");
  assert.equal(bn.minTouchTargetPx, 44);
  assert.ok(bn.staticOnlyLabel.includes("স্থির"));
  assert.ok(en.staticOnlyLabel.includes("static"));
  assert.equal(bn.deviceVerified, false);
  assert.equal(bn.reportCards[0].publishable, false);
  assert.ok(bn.reportCards[0].gateLabel.includes("আটকানো"));
  assert.equal(bn.taskCards[0].canResolve, true);
  assert.equal(bn.taskCards[0].canWaive, false);
  const empty = accessibilityScreen(
    new AccessibilityChecksService().screenData(member), "bn");
  assert.equal(empty.state, "empty");
  assert.ok(empty.emptyLabel);
});

test("পথ-কারখানা: অডিট, গেট, পছন্দ ও পর্দা আসল উত্তরে মেলে", async () => {
  const svc = new AccessibilityChecksService();
  const handle = createAccessibilityRoutes(svc);
  const created = await handle({ method: "POST",
    path: "/api/developer/accessibility-checks/audits",
    actor: tenantAdmin, body: { ...subject, elements: good() } });
  assert.equal(created.status, 201);
  assert.equal(created.body.deviceVerified, false);
  const gate = await handle({ method: "GET",
    path: "/api/developer/accessibility-checks/publish-gate",
    actor: member, query: subject });
  assert.equal(gate.body.publishable, true);
  const prefs = await handle({ method: "PUT",
    path: "/api/developer/accessibility-checks/preferences",
    actor: member, body: { fontScale: 2 } });
  assert.equal(prefs.body.preferences.fontScale, 2);
  const screen = await handle({ method: "GET",
    path: "/api/developer/accessibility-checks/screen",
    actor: member, query: { locale: "en" } });
  assert.equal(screen.body.screen.locale, "en");
  const missing = await handle({ method: "GET",
    path: "/api/developer/accessibility-checks/nope", actor: member });
  assert.equal(missing.status, 405);
  assert.equal(missing.body.screen.deviceVerified, false);
});

test("মাইগ্রেশনে RLS, down ও স্থির-মাত্র CHECK আছে", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_accessibility_checks.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_accessibility_checks.down.sql",
    import.meta.url), "utf8");
  for (const t of ["accessibility_reports", "accessibility_tasks",
    "accessibility_preferences", "accessibility_audit"]) {
    assert.ok(sql.includes(`CREATE TABLE ${t}`), t);
    assert.ok(sql.includes(
      `ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`), t);
    assert.ok(down.includes(`DROP TABLE IF EXISTS ${t}`), t);
  }
  assert.ok(sql.includes("CHECK (static_only)"));
  assert.ok(sql.includes("CHECK (NOT device_verified)"));
  assert.ok(sql.includes("NOT publishable OR critical = 0"));
  assert.ok(sql.includes("status <> 'waived' OR severity <> 'critical'"));
});

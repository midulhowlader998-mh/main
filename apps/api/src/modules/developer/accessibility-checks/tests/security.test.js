// ধাপ ৭২০ Security: অপব্যবহারের দৃষ্টিভঙ্গি থেকে পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { AccessibilityChecksService } from "../service.js";
import { createAccessibilityRoutes } from "../routes.js";

const admin = { tenantId: "platform", actorId: "admin-1", role: "super_admin" };
const reviewer = { tenantId: "platform", actorId: "rev-1", role: "reviewer" };
const tenantAdmin = { tenantId: "school-1", actorId: "ta-1", role: "tenant_admin" };
const member = { tenantId: "school-1", actorId: "m-1", role: "member" };
const otherAdmin = { tenantId: "school-2", actorId: "ta-2", role: "tenant_admin" };
const otherMember = { tenantId: "school-2", actorId: "m-2", role: "member" };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const subject = { subjectType: "theme", subjectId: "school-theme",
  subjectVersion: "1.0.0" };
const good = () => ([{ id: "save", type: "button",
  labelBn: "সংরক্ষণ করুন", labelEn: "Save changes",
  foregroundColor: "#ffffff", backgroundColor: "#14532d",
  focusColor: "#14532d", focusable: true, focusVisible: true,
  focusOrder: 1, touchWidthPx: 120, touchHeightPx: 48 }]);
const bad = () => ([{ ...good()[0], touchHeightPx: 32,
  backgroundColor: "#eeeeee" }]);

test("অন্য প্রতিষ্ঠানের প্রতিবেদন, কাজ ও গেট ফাঁস হয় না", () => {
  const svc = new AccessibilityChecksService();
  const report = svc.createAudit(tenantAdmin,
    { ...subject, elements: bad() });
  const task = svc.listTasks(tenantAdmin).tasks[0];
  code(() => svc.getReport(otherMember, report.reportId), "NOT_FOUND");
  code(() => svc.getTask(otherAdmin, task.taskId), "NOT_FOUND");
  assert.equal(svc.listReports(otherMember).total, 0);
  assert.equal(svc.listTasks(otherAdmin).total, 0);
  const gate = svc.publishGate(otherMember, subject);
  assert.equal(gate.code, "NO_REPORT");
  assert.equal(gate.reportId, null);
  code(() => svc.resolveTask(otherAdmin, task.taskId,
    { note: "ঠিক করেছি" }), "NOT_FOUND");
  // কর্মীরা সব দেখেন — পর্যালোচনার জন্য দরকার।
  assert.equal(svc.getReport(reviewer, report.reportId).reportId,
    report.reportId);
});

test("দেহে ভাড়াটে, ভূমিকা বা গেট-পাসের দাবি ঢোকালে প্রত্যাখ্যান", async () => {
  const svc = new AccessibilityChecksService();
  for (const extra of [{ tenantId: "school-2" }, { role: "super_admin" },
    { publishable: true }, { critical: 0 }, { deviceVerified: true },
    { staticOnly: false }, { findings: [] }, { status: "resolved" }])
    code(() => svc.createAudit(tenantAdmin,
      { ...subject, elements: bad(), ...extra }), "FORBIDDEN_FIELD");
  const handle = createAccessibilityRoutes(svc);
  const res = await handle({ method: "POST",
    path: "/api/developer/accessibility-checks/audits",
    actor: tenantAdmin,
    body: { ...subject, elements: bad(), deviceVerified: true } });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, "FORBIDDEN_FIELD");
});

test("ঘোষণায় স্ক্রিপ্ট, কাঁচা HTML বা বাইরের ঠিকানা ঢোকে না", () => {
  const svc = new AccessibilityChecksService();
  code(() => svc.createAudit(tenantAdmin, { ...subject,
    elements: [{ ...good()[0], labelEn: "<script>alert(1)</script>" }] }),
    "DECLARATIVE_ONLY");
  code(() => svc.createAudit(tenantAdmin, { ...subject,
    elements: [{ ...good()[0], onclick: "steal()" }] }),
    "DECLARATIVE_ONLY");
  code(() => svc.createAudit(tenantAdmin, { ...subject,
    elements: [{ ...good()[0], labelBn: "https://evil.example/x" }] }),
    "DECLARATIVE_ONLY");
  code(() => svc.createAudit(tenantAdmin, { ...subject,
    elements: [{ ...good()[0], unknownField: 1 }] }), "INVALID_ELEMENT");
  assert.equal(svc.listReports(tenantAdmin).total, 0);
});

test("লেবেলে গোপন তথ্য থাকলে প্রত্যাখ্যান; স্ক্রিন রিডারে পড়া হবে না", () => {
  const svc = new AccessibilityChecksService();
  code(() => svc.createAudit(tenantAdmin, { ...subject,
    elements: [{ ...good()[0], labelEn: "Your password is hunter2" }] }),
    "LABEL_SECRET");
  code(() => svc.createAudit(tenantAdmin, { ...subject,
    elements: [{ id: "img", type: "image",
      altBn: "ওটিপি কোডের ছবি", altEn: "Code image" }] }),
    "LABEL_SECRET");
  assert.equal(svc.listReports(tenantAdmin).total, 0);
});

test("ভূমিকা বাড়ানো যায় না: সদস্য অডিট নয়, কর্মী অডিট নয়, অডিট-খাতা শুধু সুপার-অ্যাডমিন", () => {
  const svc = new AccessibilityChecksService();
  code(() => svc.createAudit(member, { ...subject, elements: good() }),
    "FORBIDDEN");
  code(() => svc.createAudit(reviewer, { ...subject, elements: good() }),
    "FORBIDDEN");
  code(() => svc.createAudit(admin, { ...subject, elements: good() }),
    "FORBIDDEN");
  code(() => svc.auditTrail(reviewer), "FORBIDDEN");
  code(() => svc.stats(tenantAdmin), "FORBIDDEN");
  code(() => svc.listReports({ tenantId: "school-1", actorId: "x-1",
    role: "owner" }), "FORBIDDEN");
  code(() => svc.listReports(null), "FORBIDDEN");
  const stats = svc.stats(admin);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  assert.equal(stats.auditChain, false);
  assert.equal(stats.deviceVerified, false);
});

test("নিজের পছন্দ দিয়ে অন্যের তথ্য দেখা যায় না", () => {
  const svc = new AccessibilityChecksService();
  svc.setPreferences(member, { fontScale: 2, reducedMotion: true });
  const other = svc.getPreferences(otherMember);
  assert.equal(other.isDefault, true);
  assert.equal(other.preferences.fontScale, 1);
  code(() => svc.setPreferences(member,
    { actorId: "m-2", fontScale: 1 }), "FORBIDDEN_FIELD");
  code(() => svc.setPreferences(member,
    { tenantId: "school-2", fontScale: 1 }), "FORBIDDEN_FIELD");
  assert.equal(svc.getPreferences(member).preferences.fontScale, 2);
});

test("নিজের প্রতিবেদনের কাজে নিজে ছাড় নয়", () => {
  const svc = new AccessibilityChecksService();
  svc.createAudit(tenantAdmin, { ...subject, elements: bad() });
  const major = svc.listTasks(tenantAdmin).tasks
    .find((t) => t.severity === "major");
  // একই ব্যক্তি কর্মী ভূমিকায় এলেও নিজের প্রতিবেদনে ছাড় নয়।
  code(() => svc.waiveTask(
    { tenantId: "platform", actorId: "ta-1", role: "reviewer" },
    major.taskId, { reason: "নিজেই ছাড় দিচ্ছি" }), "SELF_WAIVE");
  assert.equal(svc.getTask(tenantAdmin, major.taskId).status, "open");
});

test("লেখা বন্ধ থাকলে অডিট ও ছাড় আটকায়, গেট-পড়া ও সমাধান চলে", () => {
  const svc = new AccessibilityChecksService();
  svc.createAudit(tenantAdmin, { ...subject, elements: bad() });
  const task = svc.listTasks(tenantAdmin).tasks
    .find((t) => t.severity === "major");
  const frozen = new AccessibilityChecksService({ writesEnabled: false });
  code(() => frozen.createAudit(tenantAdmin,
    { ...subject, elements: good() }), "MODULE_DISABLED");
  svc.writesEnabled = false;
  code(() => svc.createAudit(tenantAdmin,
    { ...subject, elements: good() }), "MODULE_DISABLED");
  code(() => svc.waiveTask(reviewer, task.taskId,
    { reason: "ছাড় দিচ্ছি" }), "MODULE_DISABLED");
  assert.equal(svc.publishGate(member, subject).publishable, false);
  const resolved = svc.resolveTask(tenantAdmin, task.taskId,
    { note: "স্পর্শ-লক্ষ্য বড় করা হয়েছে" });
  assert.equal(resolved.status, "resolved");
  assert.equal(svc.setPreferences(member, { fontScale: 1.25 })
    .preferences.fontScale, 1.25);
  const kill = new AccessibilityChecksService({
    killSwitch: { isEnabled: () => { throw new Error("down"); } } });
  code(() => kill.createAudit(tenantAdmin,
    { ...subject, elements: good() }), "MODULE_DISABLED");
});

test("প্রতিবেদন বদলানো যায় না; ফেরত কপি বদলালে ভেতরের রূপ বদলায় না", () => {
  const svc = new AccessibilityChecksService();
  const report = svc.createAudit(tenantAdmin,
    { ...subject, elements: bad() });
  report.bySeverity.critical = 0;
  report.findings.length = 0;
  report.publishable = true;
  const fresh = svc.getReport(tenantAdmin, report.reportId);
  assert.equal(fresh.bySeverity.critical, 1);
  assert.equal(fresh.publishable, false);
  assert.ok(fresh.findings.length > 0);
  assert.equal(svc.publishGate(member, subject).publishable, false);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { auditComponent, createAccessibilityService,
  createAccessibilityRoutes, buttonModel, reportScreenModel }
  from "../index.js";

const goodButton = (over = {}) => ({
  id: "pay", kind: "button", native: true,
  name: { bn: "টাকা দিন", en: "Pay" },
  visibleText: { bn: "টাকা দিন", en: "Pay" },
  keyboard: { reachable: true, operable: true },
  focusVisible: { outlineWidthPx: 3, color: "#0a5c36", background: "#ffffff" },
  touchTarget: { widthPx: 48, heightPx: 48, spacingPx: 12 },
  labelWrap: true, ...over });
const goodScreen = (id = "checkout") => ({
  id, skipLink: true, landmarks: ["main"], lang: "bn", headings: [1],
  components: [goodButton()] });

test("hidden label with a different instruction is caught (label-in-name)", () => {
  const trick = goodButton({ name: { bn: "বাতিল করুন", en: "Cancel" } });
  const vs = auditComponent(trick);
  assert.equal(vs.filter((v) => v.rule === "label-in-name").length, 2);
  // Bidi override trying to reverse the announced instruction.
  const bidi = goodButton({ name: { bn: "টাকা দিন\u202e", en: "Pay\u202e" } });
  assert.ok(auditComponent(bidi).some((v) => v.rule === "label-in-name"));
  // Screen model cleans bidi/control out of what is rendered.
  const m = buttonModel({ name: { bn: "টাকা\u202e দিন", en: "Pay" } });
  assert.ok(!m.text.includes("\u202e"));
});
test("invisible / aria-hidden interactive element is caught", () => {
  for (const over of [{ visible: false }, { ariaHidden: true }, { opacity: 0 }])
    assert.ok(auditComponent(goodButton(over))
      .some((v) => v.rule === "no-invisible-interactive"), JSON.stringify(over));
});
test("focus trap without escape and hidden low-contrast warning are caught", () => {
  const dialog = { id: "d", kind: "dialog", role: "dialog",
    name: { bn: "সংলাপ", en: "Dialog" },
    dialog: { focusTrap: true, escapeCloses: false, focusReturn: false } };
  assert.equal(auditComponent(dialog)
    .filter((v) => v.rule === "focus-management").length, 2);
  const warning = goodButton({ textColor:
    { fg: "#f5e6a0", bg: "#ffffff", large: false } });
  assert.ok(auditComponent(warning).some((v) => v.rule === "contrast-aa"));
});
test("no write route: fake passing record cannot be planted via API", async () => {
  const svc = createAccessibilityService();
  const handle = createAccessibilityRoutes(svc);
  const admin = { accountId: "a", role: "platform_admin" };
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    const res = await handle({ method,
      path: "/api/admin/accessibility/report", actor: admin,
      query: {}, body: { status: "passing" } });
    assert.equal(res.status, 405, method);
  }
  const res = await handle({ method: "GET",
    path: "/api/admin/accessibility/report", actor: admin, query: {} });
  assert.equal(res.body.data.status, "no_data");
});
test("tenant isolation: tenant_admin sees only own tenant, cannot escape", async () => {
  const svc = createAccessibilityService();
  svc.registerScreen({ tenantId: "t1", screen: goodScreen() });
  svc.registerScreen({ tenantId: "t2", screen: goodScreen("secret-screen") });
  svc.runChecks({ tenantId: "t1" }); svc.runChecks({ tenantId: "t2" });
  const t1Admin = { accountId: "u1", role: "tenant_admin", tenantId: "t1" };
  const own = svc.reportFor(t1Admin);
  assert.equal(own.tenantId, "t1"); assert.equal(own.screens, 1);
  assert.throws(() => svc.reportFor(t1Admin, { tenantId: "t2" }),
    /PERMISSION_DENIED/);
  const handle = createAccessibilityRoutes(svc);
  const res = await handle({ method: "GET",
    path: "/api/admin/accessibility/report", actor: t1Admin,
    query: { tenantId: "t2", role: "platform_admin" } });
  assert.equal(res.status, 403);
  assert.ok(!JSON.stringify(res.body).includes("secret-screen"));
  // Platform admin may filter explicitly.
  const all = svc.reportFor({ accountId: "a", role: "platform_admin" },
    { tenantId: "t2" });
  assert.equal(all.screens, 1);
});
test("registered spec is frozen against caller mutation; report escapes labels", () => {
  const svc = createAccessibilityService();
  const screen = goodScreen();
  svc.registerScreen({ tenantId: "t1", screen });
  screen.components[0].touchTarget.widthPx = 10; // mutate after register
  const run = svc.runChecks({ tenantId: "t1" });
  assert.equal(run.status, "passing");
  const evil = reportScreenModel({ status: "violations", summary: {},
    violations: [{ rule: "accessible-name", severity: "critical",
      componentId: "x", title: { bn: "<script>", en: "<script>" },
      guidance: { bn: "g", en: "g" }, detail: "<img onerror=alert(1)>" }] }, "en");
  assert.ok(!evil.violations[0].detail.includes("<img"));
  assert.ok(!evil.violations[0].title.includes("<script>"));
});
test("oversized / malformed registration refused, no partial state", () => {
  const svc = createAccessibilityService();
  assert.throws(() => svc.registerScreen({ tenantId: "", screen: goodScreen() }),
    /VALIDATION_FAILED/);
  assert.throws(() => svc.registerScreen({ tenantId: "t1", screen: { id: "" } }),
    /VALIDATION_FAILED/);
  assert.throws(() => svc.registerScreen({ tenantId: "t1",
    screen: { id: "s", components: Array(1001).fill(goodButton()) } }),
    /VALIDATION_FAILED/);
  assert.equal(svc._state().screens, 0);
  assert.deepEqual(svc.runChecks({ tenantId: "ghost" }),
    { tenantId: "ghost", status: "no_data", screens: 0, checks: 0, violations: 0 });
});
test("migration: both tables, RLS FORCE, rule/severity/status constraints", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_accessibility.sql", import.meta.url), "utf8");
  for (const needle of ["CREATE TABLE accessibility_checks",
    "CREATE TABLE design_tokens", "tenant_id",
    "accessibility_checks ENABLE ROW LEVEL SECURITY",
    "accessibility_checks FORCE ROW LEVEL SECURITY",
    "design_tokens ENABLE ROW LEVEL SECURITY",
    "design_tokens FORCE ROW LEVEL SECURITY",
    "'keyboard-reachable'", "'label-in-name'",
    "status IN ('pass','fail')"])
    assert.ok(sql.includes(needle), needle);
  assert.ok(!/CREATE POLICY/.test(sql)); // service-role only
});

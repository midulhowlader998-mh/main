import { test } from "node:test";
import assert from "node:assert/strict";
import { A11Y_RULES, contrastRatio, auditComponent, auditScreen,
  auditTokens, createAccessibilityService, createAccessibilityRoutes,
  screenShellModel, buttonModel, statusModel, imageModel, fieldModel,
  dialogModel, navModel, reportScreenModel }
  from "../index.js";

const goodButton = (over = {}) => ({
  id: "save", kind: "button", native: true,
  name: { bn: "সংরক্ষণ করুন", en: "Save" },
  visibleText: { bn: "সংরক্ষণ করুন", en: "Save" },
  keyboard: { reachable: true, operable: true, tabindex: 0 },
  focusVisible: { outlineWidthPx: 3, color: "#0a5c36", background: "#ffffff" },
  touchTarget: { widthPx: 48, heightPx: 48, spacingPx: 12 },
  labelWrap: true, ...over });
const lightTokens = { touchTargetMin: 44, color: {
  bg: "#ffffff", surface: "#f4f7f5", text: "#14201a",
  textMuted: "#43534b", accent: "#0a5c36", onAccent: "#ffffff",
  danger: "#b3261e", success: "#0a5c36", warning: "#8a5a00",
  focus: "#0a5c36" } };
const goodScreen = (over = {}) => ({
  id: "home", skipLink: true, landmarks: ["banner", "navigation", "main"],
  lang: "bn", headings: [1, 2, 2, 3],
  components: [goodButton(),
    { id: "hero", kind: "image",
      name: { bn: "প্রধান ছবি", en: "Hero image" },
      image: { decorative: false,
        alt: { bn: "শিক্ষার্থীরা ক্লাসে", en: "Students in class" } } },
    { id: "confirm", kind: "dialog", role: "dialog",
      name: { bn: "নিশ্চিত করুন", en: "Confirm" },
      dialog: { focusTrap: true, escapeCloses: true, focusReturn: true },
      motion: { animationMs: 200, respectsReducedMotion: true } },
    { id: "email", kind: "input", native: true,
      name: { bn: "ইমেইল", en: "Email" },
      keyboard: { reachable: true, operable: true },
      focusVisible: { outlineWidthPx: 3, color: "#0a5c36", background: "#ffffff" },
      touchTarget: { widthPx: 200, heightPx: 48, spacingPx: 12 },
      field: { error: true, liveRegion: true, describedBy: true } },
    { id: "state", kind: "status", role: "status",
      name: { bn: "অবস্থা: সফল", en: "Status: success" },
      status: { colorOnly: false, text: "সফল", icon: "✓" } }],
  tokens: { light: lightTokens }, ...over });
const rulesOf = (vs) => vs.map((v) => v.rule);

// --- Step 167: core flow ---
test("rules catalog: 14 rules, each bn+en title and guidance", () => {
  assert.equal(A11Y_RULES.length, 14);
  for (const r of A11Y_RULES) {
    assert.ok(r.title.bn && r.title.en && r.guidance.bn && r.guidance.en, r.code);
    assert.ok(["critical", "major", "minor"].includes(r.severity));
  }
});
test("contrast math: black/white 21:1, invalid colour is null not a pass", () => {
  assert.ok(Math.abs(contrastRatio("#000000", "#ffffff") - 21) < 0.01);
  assert.equal(contrastRatio("green", "#ffffff"), null);
});
test("good component and good screen pass every rule", () => {
  assert.deepEqual(auditComponent(goodButton()), []);
  const audit = auditScreen(goodScreen());
  assert.deepEqual(audit.violations, []);
  assert.equal(audit.componentCount, 5);
});
test("core flow: register -> run checks -> admin report passing with counts", async () => {
  const svc = createAccessibilityService();
  svc.registerScreen({ tenantId: "t1", screen: goodScreen(), actorId: "dev1" });
  const run = svc.runChecks({ tenantId: "t1", actorId: "qa1" });
  assert.equal(run.status, "passing"); assert.equal(run.violations, 0);
  assert.ok(run.checks > 14);
  const handle = createAccessibilityRoutes(svc);
  const res = await handle({ method: "GET",
    path: "/api/admin/accessibility/report",
    actor: { accountId: "a1", role: "platform_admin" }, query: {} });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.status, "passing");
  assert.equal(res.body.data.summary.failed, 0);
  assert.equal(res.body.data.summary.passed, res.body.data.summary.checks);
  assert.equal(res.body.screen.state, "passing");
});
test("defect fixed at component level applies to every screen using it", () => {
  const svc = createAccessibilityService();
  const bad = goodScreen({ components: [goodButton({ touchTarget:
    { widthPx: 30, heightPx: 30, spacingPx: 12 } })] });
  svc.registerScreen({ tenantId: "t1", screen: bad });
  svc.registerScreen({ tenantId: "t1", screen: { ...bad, id: "other" } });
  let run = svc.runChecks({ tenantId: "t1" });
  assert.equal(run.status, "violations"); assert.equal(run.violations, 2);
  const fixed = goodScreen({ components: [goodButton()] });
  svc.registerScreen({ tenantId: "t1", screen: fixed });
  svc.registerScreen({ tenantId: "t1", screen: { ...fixed, id: "other" } });
  run = svc.runChecks({ tenantId: "t1" });
  assert.equal(run.status, "passing");
  const report = svc.reportFor({ accountId: "a", role: "platform_admin" });
  assert.equal(report.summary.failed, 0); // latest run wins
});

// --- Step 168: screen + API ---
test("screen models: shell/button/status/image/field/dialog/nav in bn+en", () => {
  const shell = screenShellModel({ title: { bn: "হোম", en: "Home" } });
  assert.equal(shell.lang, "bn"); assert.ok(shell.skipLink.href === "#main");
  assert.ok(shell.landmarks.includes("main"));
  assert.match(shell.css, /prefers-reduced-motion/);
  assert.match(shell.css, /:focus-visible/);
  const btn = buttonModel({ name: { bn: "সংরক্ষণ", en: "Save" }, locale: "en" });
  assert.equal(btn.text, "Save"); assert.equal(btn.ariaLabel, btn.text);
  assert.ok(btn.minHeightPx >= 44 && btn.keyboardOperable);
  const st = statusModel({ state: "error", text: { bn: "ভুল", en: "Error" } });
  assert.equal(st.role, "alert"); assert.ok(st.icon && st.text);
  assert.equal(imageModel({ decorative: true }).alt, "");
  assert.equal(imageModel({ alt: { bn: "ছবি", en: "Pic" } }).alt, "ছবি");
  const f = fieldModel({ id: "email", name: { bn: "ইমেইল", en: "Email" },
    error: { bn: "ভুল ইমেইল", en: "Bad email" } });
  assert.equal(f.ariaInvalid, true);
  assert.equal(f.ariaDescribedBy, "email-error");
  assert.equal(f.error.role, "alert");
  const d = dialogModel({ title: { bn: "নিশ্চিত", en: "Confirm" }, openerId: "del" });
  assert.ok(d.focusTrap && d.escapeCloses && d.focusReturnTo === "del");
  const nav = navModel({ items: [{ name: { bn: "হোম", en: "Home" },
    href: "/", current: true }, { name: { bn: "খারাপ", en: "Bad" },
    href: "javascript:alert(1)" }] });
  assert.equal(nav.items[0].ariaCurrent, "page");
  assert.equal(nav.items[1].href, "#"); // non-local href neutralised
});
test("report API: roles, honest empty state, 404/405", async () => {
  const svc = createAccessibilityService();
  const handle = createAccessibilityRoutes(svc);
  const admin = { accountId: "a", role: "platform_admin" };
  let res = await handle({ method: "GET",
    path: "/api/admin/accessibility/report", actor: admin, query: {} });
  assert.equal(res.body.data.status, "no_data"); // never fake passing
  assert.equal(res.body.screen.state, "empty");
  res = await handle({ method: "GET", path: "/api/admin/accessibility/report",
    actor: { accountId: "m", role: "member" }, query: { role: "platform_admin" } });
  assert.equal(res.status, 403);
  res = await handle({ method: "GET", path: "/api/admin/accessibility/report",
    actor: null, query: {} });
  assert.equal(res.status, 401);
  res = await handle({ method: "POST", path: "/api/admin/accessibility/report",
    actor: admin, query: {} });
  assert.equal(res.status, 405);
  res = await handle({ method: "GET", path: "/api/admin/accessibility/nope",
    actor: admin, query: {} });
  assert.equal(res.status, 404);
  assert.equal(reportScreenModel(null, "en").state, "empty");
});

// --- Step 169: edge cases ---
test("edge: dialog focus trap without Escape / without focus return fails", () => {
  const base = { id: "d", kind: "dialog", role: "dialog",
    name: { bn: "সংলাপ", en: "Dialog" } };
  assert.ok(rulesOf(auditComponent({ ...base, dialog:
    { focusTrap: true, escapeCloses: false, focusReturn: true } }))
    .includes("focus-management"));
  assert.ok(rulesOf(auditComponent({ ...base, dialog:
    { focusTrap: true, escapeCloses: true, focusReturn: false } }))
    .includes("focus-management"));
  assert.ok(rulesOf(auditComponent({ ...base, dialog:
    { focusTrap: false, escapeCloses: true, focusReturn: true } }))
    .includes("focus-management"));
});
test("edge: long Bangla label without wrap fails; with wrap passes", () => {
  const long = "আপনার সব তথ্য এখনই সংরক্ষণ করে পরের ধাপে এগিয়ে যান অনুগ্রহ করে";
  assert.ok(long.length > 40);
  const bad = goodButton({ name: { bn: long, en: "Save and continue" },
    visibleText: { bn: long, en: "Save and continue" }, labelWrap: false });
  assert.ok(rulesOf(auditComponent(bad)).includes("label-wrap"));
  assert.deepEqual(auditComponent({ ...bad, labelWrap: true }), []);
});
test("edge: error not announced, crowded/small targets, motion ignored", () => {
  const field = { id: "f", kind: "input", native: true,
    name: { bn: "নাম", en: "Name" },
    keyboard: { reachable: true, operable: true },
    focusVisible: { outlineWidthPx: 3 },
    touchTarget: { widthPx: 200, heightPx: 48 },
    field: { error: true, liveRegion: false, describedBy: false } };
  assert.ok(rulesOf(auditComponent(field)).includes("error-announced"));
  assert.ok(rulesOf(auditComponent(goodButton({ touchTarget:
    { widthPx: 48, heightPx: 48, spacingPx: 2 } }))).includes("touch-target"));
  assert.ok(rulesOf(auditComponent(goodButton({ touchTarget:
    { widthPx: 48, heightPx: 32, spacingPx: 12 } }))).includes("touch-target"));
  assert.ok(rulesOf(auditComponent(goodButton({ motion:
    { animationMs: 600, respectsReducedMotion: false } })))
    .includes("reduced-motion"));
});
test("edge: keyboard, name/role, alt, colour-only, structure failures", () => {
  assert.ok(rulesOf(auditComponent(goodButton({ keyboard:
    { reachable: false, operable: false } }))).includes("keyboard-reachable"));
  assert.ok(rulesOf(auditComponent(goodButton({ keyboard:
    { reachable: true, operable: true, tabindex: 5 } })))
    .includes("keyboard-reachable"));
  assert.ok(rulesOf(auditComponent(goodButton({ name: { bn: "সংরক্ষণ" } })))
    .includes("accessible-name")); // en missing
  assert.ok(rulesOf(auditComponent({ id: "x", kind: "button",
    name: { bn: "ক", en: "A" }, keyboard: { reachable: true, operable: true },
    focusVisible: { outlineWidthPx: 3 },
    touchTarget: { widthPx: 48, heightPx: 48 } }))
    .includes("accessible-name")); // div-button without role/native
  assert.ok(rulesOf(auditComponent({ id: "i", kind: "image",
    name: { bn: "ছবি", en: "Pic" }, image: { alt: { bn: "ছবি" } } }))
    .includes("alt-text"));
  assert.ok(rulesOf(auditComponent({ id: "s", kind: "status", role: "status",
    name: { bn: "অবস্থা", en: "Status" }, status: { colorOnly: true } }))
    .includes("not-color-only"));
  const broken = auditScreen({ id: "s", lang: "fr", headings: [1, 3],
    landmarks: ["banner"], components: [goodButton(), goodButton()] });
  assert.ok(rulesOf(broken.violations).includes("screen-structure"));
  assert.ok(broken.violations.some((v) => /duplicate/.test(v.detail)));
});
test("edge: token audit catches low contrast incl. warning, small target", () => {
  assert.deepEqual(auditTokens(lightTokens, "light"), []);
  const bad = structuredClone(lightTokens);
  bad.color.warning = "#f5e6a0"; bad.touchTargetMin = 32;
  const vs = auditTokens(bad, "light");
  assert.ok(vs.some((v) => v.rule === "contrast-aa" && /warning/.test(v.detail)));
  assert.ok(vs.some((v) => v.rule === "touch-target"));
  assert.ok(auditTokens(null).length === 1);
  assert.ok(rulesOf(auditComponent(goodButton({ focusVisible:
    { outlineWidthPx: 1, color: "#eeeeee", background: "#ffffff" } })))
    .filter((r) => r === "focus-visible").length === 2);
});
test("self-audit fixes: decorative silence, colour-only flag, stale rows", () => {
  assert.deepEqual(auditComponent({ id: "deco", kind: "image",
    image: { decorative: true, alt: { bn: "", en: "" } } }), []);
  assert.ok(rulesOf(auditComponent({ id: "s", kind: "status", role: "status",
    name: { bn: "অবস্থা", en: "Status" },
    status: { colorOnly: true, text: "সফল", icon: "✓" } }))
    .includes("not-color-only"));
  const svc = createAccessibilityService();
  const bad = goodScreen({ components: [goodButton({ touchTarget:
    { widthPx: 10, heightPx: 10 } })] });
  svc.registerScreen({ tenantId: "t1", screen: bad });
  assert.equal(svc.runChecks({ tenantId: "t1" }).status, "violations");
  svc.registerScreen({ tenantId: "t1",
    screen: goodScreen({ components: [] }) }); // component removed
  svc.runChecks({ tenantId: "t1" });
  const report = svc.reportFor({ accountId: "a", role: "platform_admin" });
  assert.equal(report.summary.failed, 0); // no stale failure rows
  assert.throws(() => svc.registerScreen({ tenantId: "t1",
    screen: { id: "bad id!", components: [] } }), /VALIDATION_FAILED/);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { THEMES, resolveTheme, contrastRatio, meetsAA, readableForeground,
  themesCss, auditTheme, runDesignQa, checkComponentSpec,
  directionFor, formatNumber, translate } from "../src/index.js";

test("contrast math: black/white 21:1, AA thresholds", () => {
  assert.ok(Math.abs(contrastRatio("#000000", "#ffffff") - 21) < 0.01);
  assert.ok(meetsAA(4.5) && !meetsAA(4.49) && meetsAA(3, { large: true }));
  assert.equal(readableForeground("#0a5c36"), "#ffffff");
  assert.throws(() => contrastRatio("green", "#fff"), /invalid hex/);
});
test("all three shipped themes pass the a11y audit", () => {
  for (const [name, theme] of Object.entries(THEMES))
    assert.deepEqual(auditTheme(theme, name), [], `${name} should pass`);
});
test("audit catches a broken theme", () => {
  const broken = resolveTheme("light", { "color.text": "#eeeeee", "touchTargetMin": 20 });
  const rules = auditTheme(broken).map((v) => v.rule);
  assert.ok(rules.includes("contrast-aa") && rules.includes("touch-target"));
});
test("super-admin overrides: valid applies, unknown/malformed rejected, base untouched", () => {
  const t = resolveTheme("dark", { "color.accent": "#ff8800", "radius.md": 12 });
  assert.equal(t.color.accent, "#ff8800"); assert.equal(t.radius.md, 12);
  assert.notEqual(THEMES.dark.color.accent, "#ff8800");
  assert.throws(() => resolveTheme("dark", { "color.nope": "#fff000" }), /unknown token/);
  assert.throws(() => resolveTheme("dark", { "color.accent": "orange" }), /#rrggbb/);
  assert.throws(() => resolveTheme("neon"), /unknown theme/);
});
test("CSS generation emits per-theme variables with px units", () => {
  const css = themesCss(THEMES);
  for (const name of ["light", "dark", "paper"]) assert.ok(css.includes(`[data-theme="${name}"]`));
  assert.ok(css.includes("--main-color-accent: #0a5c36;"));
  assert.ok(css.includes("--main-spacing-md: 16px;"));
  assert.ok(css.includes("--main-line-height-body: 1.6;"));
});
test("design QA gate: shipped themes + complete component pass; gaps reported", () => {
  const good = { name: "Button", states: ["default", "hover", "focus", "disabled", "loading", "error", "empty"], touchTarget: 48 };
  const report = runDesignQa({ themes: THEMES, components: [good] });
  assert.equal(report.ok, true); assert.equal(report.counts.violations, 0);
  const bad = checkComponentSpec({ name: "IconBtn", states: ["default"], iconOnly: true, touchTarget: 30 });
  assert.ok(bad.length >= 4);
  const drifted = runDesignQa({ themes: { light: THEMES.light, dark: { ...THEMES.dark, extra: 1 } } });
  assert.ok(drifted.violations.some((v) => v.rule === "token-parity"));
});
test("i18n: RTL, Bangla numerals, translation fallback + interpolation", () => {
  assert.equal(directionFor("ar-EG"), "rtl"); assert.equal(directionFor("bn-BD"), "ltr");
  assert.equal(formatNumber(1234, "bn-BD"), "১,২৩৪");
  const dict = { bn: { hi: "হ্যালো {name}" }, en: { hi: "Hello {name}", bye: "Bye" } };
  assert.equal(translate(dict, "bn", "hi", { name: "Midul" }), "হ্যালো Midul");
  assert.equal(translate(dict, "bn", "bye"), "Bye");
  assert.equal(translate(dict, "fr", "missing.key"), "missing.key");
});

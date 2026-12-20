import { contrastRatio, meetsAA } from "./color.js";
const PAIRS = [
  ["color.text", "color.bg", false], ["color.text", "color.surface", false],
  ["color.textMuted", "color.bg", false], ["color.onAccent", "color.accent", false],
  ["color.danger", "color.bg", false], ["color.focus", "color.bg", true],
];
const get = (obj, path) => path.split(".").reduce((o, k) => o?.[k], obj);
/** Audit one theme for WCAG AA contrast + touch target + body size. */
export function auditTheme(theme, name = "theme") {
  const violations = [];
  for (const [fg, bg, large] of PAIRS) {
    const ratio = contrastRatio(get(theme, fg), get(theme, bg));
    if (!meetsAA(ratio, { large }))
      violations.push({ theme: name, rule: "contrast-aa", detail: `${fg} on ${bg} is ${ratio.toFixed(2)}:1 (needs ${large ? 3 : 4.5}:1)` });
  }
  if (theme.touchTargetMin < 44) violations.push({ theme: name, rule: "touch-target", detail: `touchTargetMin ${theme.touchTargetMin} < 44` });
  if (theme.fontSize.body < 16) violations.push({ theme: name, rule: "body-font-size", detail: `body ${theme.fontSize.body} < 16` });
  return violations;
}

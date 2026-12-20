import { flattenTokens } from "./tokens.js";
import { auditTheme } from "./a11y.js";
export const REQUIRED_STATES = Object.freeze(["default", "hover", "focus", "disabled", "loading", "error", "empty"]);
export function checkTokenParity(themes) {
  const violations = [];
  const entries = Object.entries(themes).map(([name, t]) => [name, new Set(Object.keys(flattenTokens(t)))]);
  const [firstName, firstKeys] = entries[0];
  for (const [name, keys] of entries.slice(1)) {
    for (const k of firstKeys) if (!keys.has(k)) violations.push({ rule: "token-parity", detail: `${name} missing ${k} (present in ${firstName})` });
    for (const k of keys) if (!firstKeys.has(k)) violations.push({ rule: "token-parity", detail: `${name} has extra ${k}` });
  }
  return violations;
}
export function checkComponentSpec(spec) {
  const violations = [];
  const name = spec?.name ?? "(unnamed)";
  for (const state of REQUIRED_STATES)
    if (!spec?.states?.includes(state)) violations.push({ rule: "component-states", detail: `${name} missing state: ${state}` });
  if (spec?.iconOnly && !spec?.ariaLabel) violations.push({ rule: "aria-label", detail: `${name} is icon-only without ariaLabel` });
  if (spec?.touchTarget !== undefined && spec.touchTarget < 44)
    violations.push({ rule: "touch-target", detail: `${name} touchTarget ${spec.touchTarget} < 44` });
  return violations;
}
export function checkBreakpoints(theme) {
  const values = Object.values(theme.breakpoints);
  const ok = values.every((v, i) => i === 0 || v > values[i - 1]);
  return ok ? [] : [{ rule: "breakpoints", detail: "breakpoints must strictly increase" }];
}
/** One design-QA gate: parity + a11y per theme + component specs + breakpoints. */
export function runDesignQa({ themes, components = [] }) {
  const violations = [
    ...checkTokenParity(themes),
    ...Object.entries(themes).flatMap(([name, t]) => [...auditTheme(t, name), ...checkBreakpoints(t)]),
    ...components.flatMap(checkComponentSpec),
  ];
  return { ok: violations.length === 0, violations,
    counts: { themes: Object.keys(themes).length, components: components.length, violations: violations.length } };
}

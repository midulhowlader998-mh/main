// Accessibility audit engine (steps 167-169): component, screen and
// design-token checks. Server-side only -- a screen's own claim that
// it is accessible is never trusted; specs are re-checked here and
// every rule outcome (pass and fail) becomes a check record.
import { RULE_BY_CODE, INTERACTIVE_KINDS, VALID_ROLES, LIMITS,
  contrastRatio, hasUnsafeNameChars, cleanName, labelInName }
  from "./rules.js";

const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
const bi = (v) => isObj(v) && cleanName(v.bn).length > 0
  && cleanName(v.en).length > 0;

function violation(rule, componentId, detail) {
  const r = RULE_BY_CODE.get(rule);
  return { rule, severity: r.severity, componentId: componentId ?? null,
    detail, title: r.title, guidance: r.guidance };
}

/** Audit one component spec. Returns violations[] (empty = passes). */
export function auditComponent(spec) {
  const out = [];
  if (!isObj(spec) || typeof spec.id !== "string" || !spec.id) {
    return [violation("accessible-name", null, "component spec missing id")];
  }
  const id = spec.id;
  const interactive = INTERACTIVE_KINDS.includes(spec.kind);

  // Name + role (bn AND en; one language missing is a failure).
  // A decorative image is the one exception: it must be silent.
  const decorative = spec.kind === "image" && spec.image?.decorative === true;
  if (!decorative && !bi(spec.name))
    out.push(violation("accessible-name", id,
      "name must be present in both bn and en"));
  for (const loc of ["bn", "en"]) {
    if (hasUnsafeNameChars(spec.name?.[loc]))
      out.push(violation("label-in-name", id,
        `name.${loc} contains bidi/control characters`));
    if (typeof spec.name?.[loc] === "string"
        && spec.name[loc].length > LIMITS.nameMaxChars)
      out.push(violation("accessible-name", id,
        `name.${loc} exceeds ${LIMITS.nameMaxChars} characters`));
  }
  if (spec.role !== undefined && !VALID_ROLES.includes(spec.role))
    out.push(violation("accessible-name", id, `unknown role: ${spec.role}`));
  if (interactive && !spec.native && !spec.role)
    out.push(violation("accessible-name", id,
      "interactive component needs a native element or an explicit role"));

  // Label-in-name: hidden label must not carry a different instruction.
  if (isObj(spec.visibleText)) {
    for (const loc of ["bn", "en"]) {
      const visible = spec.visibleText[loc];
      if (typeof visible === "string" && visible.trim()
          && !labelInName(visible, spec.name?.[loc]))
        out.push(violation("label-in-name", id,
          `visible ${loc} label is not inside the accessible name`));
    }
  }

  // Keyboard: reachable + operable, no positive tabindex, no click-only.
  if (interactive) {
    const kb = isObj(spec.keyboard) ? spec.keyboard : {};
    if (kb.reachable !== true || kb.operable !== true)
      out.push(violation("keyboard-reachable", id,
        "interactive component must be keyboard reachable and operable"));
    if (typeof kb.tabindex === "number" && kb.tabindex > 0)
      out.push(violation("keyboard-reachable", id,
        "positive tabindex breaks natural focus order"));
    if (spec.clickOnly === true)
      out.push(violation("keyboard-reachable", id, "click-only control"));

    // Visible focus: outline width + contrast against background.
    const fv = isObj(spec.focusVisible) ? spec.focusVisible : {};
    if (!(fv.outlineWidthPx >= LIMITS.focusOutlineMinPx))
      out.push(violation("focus-visible", id,
        `focus outline must be at least ${LIMITS.focusOutlineMinPx}px`));
    if (fv.color && fv.background) {
      const ratio = contrastRatio(fv.color, fv.background);
      if (ratio === null || ratio < LIMITS.contrastLarge)
        out.push(violation("focus-visible", id,
          `focus indicator contrast ${ratio?.toFixed(2) ?? "invalid"}:1 < 3:1`));
    }

    // Touch target + spacing (small screens: targets must not crowd).
    const tt = isObj(spec.touchTarget) ? spec.touchTarget : {};
    if (!(tt.widthPx >= LIMITS.touchTargetMinPx)
        || !(tt.heightPx >= LIMITS.touchTargetMinPx))
      out.push(violation("touch-target", id,
        `touch target must be at least ${LIMITS.touchTargetMinPx}x${LIMITS.touchTargetMinPx}px`));
    if (typeof tt.spacingPx === "number"
        && tt.spacingPx < LIMITS.targetSpacingMinPx)
      out.push(violation("touch-target", id,
        `target spacing ${tt.spacingPx}px < ${LIMITS.targetSpacingMinPx}px`));
  }

  // Invisible interactive: hidden from sight but still focusable/clickable.
  if (interactive && (spec.visible === false || spec.ariaHidden === true
      || spec.opacity === 0))
    out.push(violation("no-invisible-interactive", id,
      "invisible or aria-hidden element must not be interactive"));

  // Status: never colour alone.
  if (isObj(spec.status) && (spec.status.colorOnly === true
      || (!cleanName(spec.status.text) && !spec.status.icon)))
    out.push(violation("not-color-only", id,
      "status conveyed by colour alone (needs text or icon)"));

  // Image alt text, both languages, or explicitly decorative.
  if (spec.kind === "image") {
    const img = isObj(spec.image) ? spec.image : {};
    if (img.decorative === true) {
      if (cleanName(img.alt?.bn) || cleanName(img.alt?.en))
        out.push(violation("alt-text", id,
          "decorative image must have empty alt text"));
    } else if (!bi(img.alt)) {
      out.push(violation("alt-text", id,
        "image needs alt text in both bn and en, or decorative=true"));
    }
  }

  // Dialog focus: trap inside, Escape exits, focus returns on close.
  if (spec.kind === "dialog") {
    const d = isObj(spec.dialog) ? spec.dialog : {};
    if (d.focusTrap !== true)
      out.push(violation("focus-management", id,
        "dialog must keep focus inside while open"));
    if (d.escapeCloses !== true)
      out.push(violation("focus-management", id,
        "dialog must close with Escape (focus must never trap the user)"));
    if (d.focusReturn !== true)
      out.push(violation("focus-management", id,
        "focus must return to the opener when the dialog closes"));
  }

  // Form error must reach the screen reader.
  if (isObj(spec.field) && spec.field.error
      && spec.field.liveRegion !== true && spec.field.describedBy !== true)
    out.push(violation("error-announced", id,
      "field error is not announced (live region or describedBy required)"));

  // Motion must respect the reduced-motion preference.
  if (isObj(spec.motion) && spec.motion.animationMs > 0
      && spec.motion.respectsReducedMotion !== true)
    out.push(violation("reduced-motion", id,
      "animation ignores prefers-reduced-motion"));

  // Long Bangla label must wrap, not break the button or get cut.
  const bnLabel = spec.visibleText?.bn ?? spec.name?.bn ?? "";
  if (typeof bnLabel === "string"
      && bnLabel.length > LIMITS.longLabelChars
      && spec.labelWrap !== true)
    out.push(violation("label-wrap", id,
      "long Bangla label must wrap (labelWrap) instead of breaking layout"));

  // Declared text/background pair contrast (warnings included).
  if (isObj(spec.textColor) && spec.textColor.fg && spec.textColor.bg) {
    const ratio = contrastRatio(spec.textColor.fg, spec.textColor.bg);
    const need = spec.textColor.large
      ? LIMITS.contrastLarge : LIMITS.contrastNormal;
    if (ratio === null || ratio < need)
      out.push(violation("contrast-aa", id,
        `text contrast ${ratio?.toFixed(2) ?? "invalid"}:1 < ${need}:1`));
  }
  return out;
}

/** Audit design tokens (shape mirrors packages/design themes). */
const TOKEN_PAIRS = [
  ["color.text", "color.bg", false], ["color.text", "color.surface", false],
  ["color.textMuted", "color.bg", false],
  ["color.onAccent", "color.accent", false],
  ["color.danger", "color.bg", false],
  ["color.warning", "color.bg", false],
  ["color.success", "color.bg", false],
  ["color.focus", "color.bg", true],
];
const getPath = (obj, path) =>
  path.split(".").reduce((o, k) => (isObj(o) ? o[k] : undefined), obj);

export function auditTokens(theme, themeName = "theme") {
  const out = [];
  if (!isObj(theme))
    return [violation("contrast-aa", null, `theme ${themeName} missing`)];
  for (const [fg, bg, large] of TOKEN_PAIRS) {
    const fgV = getPath(theme, fg), bgV = getPath(theme, bg);
    if (fgV === undefined || bgV === undefined) {
      out.push(violation("contrast-aa", null,
        `${themeName}: token ${fgV === undefined ? fg : bg} missing`));
      continue;
    }
    const ratio = contrastRatio(fgV, bgV);
    const need = large ? LIMITS.contrastLarge : LIMITS.contrastNormal;
    if (ratio === null || ratio < need)
      out.push(violation("contrast-aa", null,
        `${themeName}: ${fg} on ${bg} is ${ratio?.toFixed(2) ?? "invalid"}:1 (needs ${need}:1)`));
  }
  if (!(theme.touchTargetMin >= LIMITS.touchTargetMinPx))
    out.push(violation("touch-target", null,
      `${themeName}: touchTargetMin must be at least ${LIMITS.touchTargetMinPx}`));
  return out;
}

/** Audit a whole screen: structure + every component + tokens. */
export function auditScreen(screen) {
  const violations = [];
  if (!isObj(screen) || typeof screen.id !== "string" || !screen.id)
    return { screenId: null, violations:
      [violation("screen-structure", null, "screen spec missing id")],
      componentCount: 0 };
  if (screen.skipLink !== true)
    violations.push(violation("screen-structure", null,
      "screen needs a skip link to main content"));
  if (!Array.isArray(screen.landmarks) || !screen.landmarks.includes("main"))
    violations.push(violation("screen-structure", null,
      "screen needs a main landmark"));
  if (screen.lang !== "bn" && screen.lang !== "en")
    violations.push(violation("screen-structure", null,
      "screen language must be declared (bn or en)"));
  const headings = Array.isArray(screen.headings) ? screen.headings : [];
  if (headings.length && headings[0] !== 1)
    violations.push(violation("screen-structure", null,
      "first heading must be h1"));
  for (let i = 1; i < headings.length; i++)
    if (headings[i] > headings[i - 1] + 1)
      violations.push(violation("screen-structure", null,
        `heading order skips from h${headings[i - 1]} to h${headings[i]}`));

  const components = Array.isArray(screen.components) ? screen.components : [];
  const seen = new Set();
  for (const c of components) {
    if (c?.id && seen.has(c.id))
      violations.push(violation("accessible-name", c.id,
        "duplicate component id on screen"));
    if (c?.id) seen.add(c.id);
    violations.push(...auditComponent(c));
  }
  if (isObj(screen.tokens))
    for (const [name, theme] of Object.entries(screen.tokens))
      violations.push(...auditTokens(theme, name));
  return { screenId: screen.id, violations,
    componentCount: components.length };
}

/** Expand an audit into per-rule check records (pass AND fail rows). */
export function checkRecords(screen, audit, { tenantId, checkedBy, at }) {
  const failed = new Map();
  for (const v of audit.violations) {
    const key = `${v.componentId ?? ""}|${v.rule}`;
    if (!failed.has(key)) failed.set(key, []);
    failed.get(key).push(v);
  }
  const rows = [];
  const subjects = [null, ...new Set(Array.isArray(screen.components)
    ? screen.components.map((c) => c?.id).filter(Boolean) : [])];
  for (const componentId of subjects)
    for (const rule of RULE_BY_CODE.values()) {
      const fails = failed.get(`${componentId ?? ""}|${rule.code}`) ?? [];
      // Only record rules that apply: screen-level rules for the
      // screen row, component rules for component rows; a fail row
      // is always recorded wherever it occurred.
      const screenRule = rule.code === "screen-structure"
        || rule.code === "contrast-aa" || rule.code === "touch-target";
      if (componentId === null && !screenRule && fails.length === 0) continue;
      if (componentId !== null && rule.code === "screen-structure"
          && fails.length === 0) continue;
      rows.push({ tenantId, screenId: screen.id, componentId,
        ruleCode: rule.code, severity: rule.severity,
        status: fails.length ? "fail" : "pass",
        detail: fails.map((f) => f.detail).join("; ").slice(0, 500),
        checkedBy, checkedAt: at });
    }
  return rows;
}

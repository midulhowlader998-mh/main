/** Design tokens: Light / Dark / Paper, bottle-green identity.
 * Super-admin overrides go through resolveTheme(), which rejects unknown
 * token names and malformed values instead of silently breaking the UI. */
const base = {
  spacing: { xs: 4, sm: 8, md: 16, lg: 24, xl: 32, xxl: 48 },
  radius: { sm: 6, md: 10, lg: 16, pill: 999 },
  fontSize: { caption: 12, body: 16, lead: 18, h3: 20, h2: 26, h1: 34 },
  lineHeight: { body: 1.6, heading: 1.25 },
  breakpoints: { sm: 640, md: 768, lg: 1024, xl: 1280 },
  touchTargetMin: 44,
};
const theme = (color) => structuredClone({ ...base, color });
export const THEMES = Object.freeze({
  light: theme({ bg: "#ffffff", surface: "#f4f7f5", surfaceMuted: "#e7ede9", text: "#14201a",
    textMuted: "#43534b", accent: "#0a5c36", onAccent: "#ffffff", border: "#c9d4cd",
    danger: "#b3261e", success: "#0a5c36", warning: "#8a5a00", focus: "#0a5c36" }),
  dark: theme({ bg: "#0e1512", surface: "#16211b", surfaceMuted: "#1e2c24", text: "#eef5f0",
    textMuted: "#b3c4ba", accent: "#4cc38a", onAccent: "#06281a", border: "#33463b",
    danger: "#ff9d94", success: "#4cc38a", warning: "#f2c14e", focus: "#4cc38a" }),
  paper: theme({ bg: "#f7f1e3", surface: "#fffaf0", surfaceMuted: "#efe4cd", text: "#2b2118",
    textMuted: "#5d4f3d", accent: "#0a5c36", onAccent: "#ffffff", border: "#d8c9a8",
    danger: "#a31f18", success: "#0a5c36", warning: "#7a4d00", focus: "#0a5c36" }),
});
export function flattenTokens(obj, prefix = "", out = {}) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object") flattenTokens(v, key, out);
    else out[key] = v;
  }
  return out;
}
export function resolveTheme(name, overrides = {}) {
  if (!THEMES[name]) throw new Error(`unknown theme: ${name} (use ${Object.keys(THEMES).join("/")})`);
  const resolved = structuredClone(THEMES[name]);
  const flat = flattenTokens(resolved);
  for (const [path, value] of Object.entries(overrides)) {
    if (!(path in flat)) throw new Error(`unknown token override: ${path}`);
    const original = flat[path];
    if (typeof original === "string" && original.startsWith("#") && !/^#[0-9a-f]{6}$/i.test(value))
      throw new Error(`token ${path} must be a #rrggbb color`);
    if (typeof original === "number" && !(typeof value === "number" && value > 0))
      throw new Error(`token ${path} must be a positive number`);
    const parts = path.split(".");
    let node = resolved;
    for (const p of parts.slice(0, -1)) node = node[p];
    node[parts.at(-1)] = value;
  }
  return resolved;
}

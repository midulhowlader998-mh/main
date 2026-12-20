export function hexToRgb(hex) {
  const m = typeof hex === "string" && hex.match(/^#([0-9a-f]{6})$/i);
  if (!m) throw new Error(`invalid hex color: ${hex}`);
  const n = parseInt(m[1], 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}
const channel = (c) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
export function relativeLuminance(hex) {
  const { r, g, b } = hexToRgb(hex);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}
export function contrastRatio(a, b) {
  const [hi, lo] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
/** WCAG 2.1 AA: 4.5:1 normal text, 3:1 large text / non-text UI. */
export function meetsAA(ratio, { large = false } = {}) { return ratio >= (large ? 3 : 4.5); }
export function readableForeground(bg, candidates = ["#ffffff", "#101613"]) {
  return [...candidates].sort((a, b) => contrastRatio(bg, b) - contrastRatio(bg, a))[0];
}

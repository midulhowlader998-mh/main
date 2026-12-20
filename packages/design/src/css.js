import { flattenTokens } from "./tokens.js";
const varName = (path) => "--main-" + path.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase()).replaceAll(".", "-");
export function tokensToCssVars(theme) {
  return Object.entries(flattenTokens(theme))
    .map(([path, value]) => {
      const cssValue = typeof value === "number" && !path.startsWith("lineHeight") ? `${value}px` : String(value);
      return `  ${varName(path)}: ${cssValue};`;
    }).join("\n");
}
export function themesCss(themes) {
  return Object.entries(themes)
    .map(([name, theme]) => `:root[data-theme="${name}"] {\n${tokensToCssVars(theme)}\n}`)
    .join("\n\n") + "\n";
}

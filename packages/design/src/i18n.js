const RTL = new Set(["ar", "ur", "fa", "he", "ps", "sd"]);
export function directionFor(locale) {
  return RTL.has(String(locale).split("-")[0].toLowerCase()) ? "rtl" : "ltr";
}
export function formatNumber(value, locale = "en") {
  return new Intl.NumberFormat(locale).format(value);
}
/** dict: {locale: {key: "text {name}"}}; falls back locale -> en -> key itself. */
export function translate(dict, locale, key, vars = {}) {
  const template = dict?.[locale]?.[key] ?? dict?.en?.[key] ?? key;
  return template.replace(/\{(\w+)\}/g, (_, name) => (name in vars ? String(vars[name]) : `{${name}}`));
}

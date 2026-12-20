/** Browser bootstrap: hash routing + persisted locale/theme. All rendering
 * lives in app.js (pure, tested); this file only wires DOM events. */
import { renderApp, normalizeTheme } from "./app.js";
import { normalizeLocale } from "./i18n.js";

const root = document.getElementById("app");
const store = {
  get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch { /* private mode */ } },
};
let locale = normalizeLocale(store.get("main.locale"));
let theme = normalizeTheme(store.get("main.theme"));

function paint() {
  document.documentElement.lang = locale === "bn" ? "bn" : "en";
  document.documentElement.dataset.theme = theme;
  root.innerHTML = renderApp({ hash: location.hash, locale, theme });
}

root.addEventListener("click", (event) => {
  const el = event.target.closest("[data-action]");
  if (!el) return;
  if (el.dataset.action === "lang") {
    locale = normalizeLocale(el.dataset.locale);
    store.set("main.locale", locale);
    paint();
  } else if (el.dataset.action === "scroll") {
    document.getElementById(el.dataset.target)?.scrollIntoView({ behavior: "smooth" });
  }
});
root.addEventListener("change", (event) => {
  if (event.target.dataset?.action === "theme") {
    theme = normalizeTheme(event.target.value);
    store.set("main.theme", theme);
    paint();
  }
});
addEventListener("hashchange", paint);
paint();

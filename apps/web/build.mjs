/** Zero-dependency build: validate the shell, then copy it to dist/.
 * Fails on i18n key drift or fake-claim patterns so a dishonest landing
 * cannot ship by accident. */
import { cp, mkdir, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DICT } from "./src/i18n.js";
import { renderApp } from "./src/app.js";
import { MODULE_SLUGS } from "./src/modules.js";

const root = dirname(fileURLToPath(import.meta.url));
const bn = Object.keys(DICT.bn).sort();
const en = Object.keys(DICT.en).sort();
if (JSON.stringify(bn) !== JSON.stringify(en)) {
  throw new Error(`i18n key mismatch: bn-only=${bn.filter((k) => !DICT.en[k])} en-only=${en.filter((k) => !DICT.bn[k])}`);
}
const FAKE = [/(\d[\d,]*\+?\s*(users|customers|students|ব্যবহারকারী|শিক্ষার্থী))/i,
  /(testimonial|success stor|আয়ের প্রমাণ)/i, /(\$\s?\d|৳\s?\d|BDT\s?\d)/];
for (const locale of ["bn", "en"]) {
  for (const hash of ["#/", "#/dashboard", "#/login", "#/register", "#/recovery", "#/reset",
      "#/learning", "#/wallet", "#/security", "#/settings/security", "#/shop", "#/community",
      "#/tenants", "#/institution", "#/exam", "#/fees",
      "#/creator", "#/freelance", "#/jobs", "#/booking", "#/portfolio", "#/chat",
      "#/site-builder", "#/developer", "#/search", "#/reputation",
      "#/support", "#/notifications",
      "#/attendance", "#/admission", "#/books", "#/courses", "#/language",
      "#/ai", "#/ads", "#/automation", "#/analytics", "#/domains",
      "#/files", "#/audit", "#/miniapps", "#/sso", "#/billing",
      "#/payments", "#/earning", "#/rbac", "#/terms", "#/ops", "#/ops/kill-switch", "#/ops/kill-switch-post-only", "#/ops/terms", "#/ops/tenants",
      "#/modules", ...MODULE_SLUGS.map((slug) => `#/modules/${slug}`)]) {
    const html = renderApp({ hash, locale });
    for (const pattern of FAKE) {
      if (pattern.test(html)) throw new Error(`fake-claim pattern ${pattern} in ${locale} ${hash}`);
    }
    if ((html.match(/data-action="lang"/g) ?? []).length !== 1)
      throw new Error(`expected exactly one language toggle in ${locale} ${hash}`);
  }
}
await readFile(join(root, "index.html"), "utf8");
await rm(join(root, "dist"), { recursive: true, force: true });
await mkdir(join(root, "dist"), { recursive: true });
await cp(join(root, "index.html"), join(root, "dist/index.html"));
await cp(join(root, "src"), join(root, "dist/src"), { recursive: true });
console.log(`build ok: dist/ (i18n keys=${bn.length} bn/en, landing+auth+dashboard+terms+all 39 pages+${MODULE_SLUGS.length} module pages rendered, no fake claims)`);

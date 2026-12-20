import { MiniAppError } from "./errors.js";
const RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?$/;
export function parseSemver(v) {
  const m = typeof v === "string" && v.match(RE);
  if (!m) throw new MiniAppError("INVALID_SEMVER", `Invalid semver: ${v}`);
  return { major: +m[1], minor: +m[2], patch: +m[3], prerelease: m[4] ? m[4].split(".") : [] };
}
export function compareSemver(a, b) {
  const x = parseSemver(a), y = parseSemver(b);
  for (const k of ["major", "minor", "patch"]) if (x[k] !== y[k]) return x[k] < y[k] ? -1 : 1;
  if (!x.prerelease.length && !y.prerelease.length) return 0;
  if (!x.prerelease.length) return 1;
  if (!y.prerelease.length) return -1;
  for (let i = 0; i < Math.max(x.prerelease.length, y.prerelease.length); i++) {
    const p = x.prerelease[i], q = y.prerelease[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p), qn = /^\d+$/.test(q);
    if (pn && qn) return +p < +q ? -1 : 1;
    if (pn) return -1;
    if (qn) return 1;
    return p < q ? -1 : 1;
  }
  return 0;
}
/** True when platformVersion meets a manifest's minPlatformVersion (absent = any). */
export function platformSatisfies(platformVersion, minPlatformVersion) {
  if (minPlatformVersion === undefined || minPlatformVersion === null) return true;
  return compareSemver(platformVersion, minPlatformVersion) >= 0;
}

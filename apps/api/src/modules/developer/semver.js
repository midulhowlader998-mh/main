import { DeveloperError } from "./errors.js";
const RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?$/;
export function parseSemver(v) {
  const m = typeof v === "string" && v.match(RE);
  if (!m) throw new DeveloperError("INVALID_SEMVER", `Invalid semver: ${v}`);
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
export function satisfies(version, range) {
  parseSemver(version);
  if (!range || range === "*") return true;
  return range.trim().split(/\s+/).every((part) => {
    const m = part.match(/^(\^|~|>=|<=|>|<|=)?(.+)$/);
    const op = m[1] || "=", target = m[2], cmp = compareSemver(version, target);
    if (op === "=") return cmp === 0;
    if (op === ">") return cmp > 0;
    if (op === ">=") return cmp >= 0;
    if (op === "<") return cmp < 0;
    if (op === "<=") return cmp <= 0;
    const t = parseSemver(target), v = parseSemver(version);
    if (op === "~") return cmp >= 0 && v.major === t.major && v.minor === t.minor;
    // caret: left-most non-zero component is fixed
    if (cmp < 0) return false;
    if (t.major > 0) return v.major === t.major;
    if (t.minor > 0) return v.major === 0 && v.minor === t.minor;
    return v.major === 0 && v.minor === 0 && v.patch === t.patch;
  });
}

import { parseSemver } from "./semver.js";

/**
 * Permission scopes a mini-app may request. There is deliberately NO scope
 * for filesystem, raw network, environment, or secrets: those capabilities
 * do not exist inside the sandbox at all (see sandbox.js), so they cannot
 * be requested, granted, or consented to.
 * sensitive scopes need a privacy policy URL and explicit user consent.
 */
export const SCOPES = Object.freeze({
  "user.profile.read": { sensitive: false, description: "Read the user's display name and avatar" },
  "user.email.read": { sensitive: true, description: "Read the user's email address" },
  "user.phone.read": { sensitive: true, description: "Read the user's phone number" },
  "storage.read": { sensitive: false, description: "Read this app's own per-user storage" },
  "storage.write": { sensitive: false, description: "Write this app's own per-user storage" },
  "notifications.send": { sensitive: false, description: "Send notifications through the platform" },
  "payments.request": { sensitive: true, description: "Request a payment the user confirms in platform UI" },
  "location.coarse": { sensitive: true, description: "Approximate (city-level) location" },
  "contacts.read": { sensitive: true, description: "Read contacts the user picks in platform UI" },
  "analytics.read": { sensitive: false, description: "Read this app's own aggregate analytics" },
});
export const SCOPE_NAMES = Object.freeze(Object.keys(SCOPES));
export const CATEGORIES = Object.freeze([
  "education", "productivity", "finance", "commerce", "health", "entertainment", "utility", "social",
]);
export const RESERVED_SLUGS = Object.freeze(new Set([
  "admin", "api", "app", "apps", "developer", "login", "miniapps", "ops",
  "official", "platform", "settings", "student", "support", "system", "www", "main",
]));
const SLUG = /^[a-z][a-z0-9-]{2,39}$/;
// Hosts that must never be an entry point: loopback / link-local / private IP
// literals and internal-looking names. (DNS rebinding is a deploy-time check;
// this rejects the literal forms a manifest can carry.)
const PRIVATE_HOST = /^(localhost|.*\.local|.*\.internal|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|0\.0\.0\.0|\[?::1\]?)$/i;

function httpsUrl(value) {
  if (typeof value !== "string") return null;
  let u;
  try { u = new URL(value); } catch { return null; }
  if (u.protocol !== "https:" || u.username || u.password) return null;
  if (PRIVATE_HOST.test(u.hostname)) return null;
  return u;
}
function scopeList(value, field, errors) {
  const list = value ?? [];
  if (!Array.isArray(list) || new Set(list).size !== list.length) {
    errors.push(`${field} must be a unique array`); return [];
  }
  for (const s of list) if (!SCOPE_NAMES.includes(s)) errors.push(`unknown scope in ${field}: ${s}`);
  return list;
}

/** Validate a mini-app manifest. Returns {ok, errors}; never throws on bad input. */
export function validateManifest(m) {
  const errors = [];
  if (!m || typeof m !== "object" || Array.isArray(m)) return { ok: false, errors: ["manifest must be an object"] };
  if (typeof m.slug !== "string" || !SLUG.test(m.slug) || m.slug.includes("--") || m.slug.endsWith("-"))
    errors.push("slug must be 3-40 chars, lowercase letters/digits/hyphens, starting with a letter");
  else if (RESERVED_SLUGS.has(m.slug)) errors.push(`slug is reserved: ${m.slug}`);
  if (typeof m.name !== "string" || m.name.trim().length < 3 || m.name.length > 80) errors.push("name must be 3-80 chars");
  if (typeof m.description !== "string" || m.description.trim().length < 10 || m.description.length > 500)
    errors.push("description must be 10-500 chars");
  try { parseSemver(m.version); } catch { errors.push("version must be valid semver"); }
  if (m.minPlatformVersion !== undefined) {
    try { parseSemver(m.minPlatformVersion); } catch { errors.push("minPlatformVersion must be valid semver"); }
  }
  if (!httpsUrl(m.entryUrl)) errors.push("entryUrl must be a public https URL without credentials");
  if (m.iconUrl !== undefined && !httpsUrl(m.iconUrl)) errors.push("iconUrl must be a public https URL without credentials");
  if (!CATEGORIES.includes(m.category)) errors.push(`category must be one of: ${CATEGORIES.join(", ")}`);
  const required = scopeList(m.scopes, "scopes", errors);
  const optional = scopeList(m.optionalScopes, "optionalScopes", errors);
  for (const s of optional) if (required.includes(s)) errors.push(`scope in both scopes and optionalScopes: ${s}`);
  if (required.includes("storage.write") && !required.includes("storage.read"))
    errors.push("storage.write requires storage.read");
  const sensitive = [...required, ...optional].filter((s) => SCOPES[s]?.sensitive);
  if (sensitive.length && !httpsUrl(m.privacyPolicyUrl))
    errors.push(`sensitive scopes (${sensitive.join(", ")}) require a public https privacyPolicyUrl`);
  if (m.supportEmail !== undefined &&
      (typeof m.supportEmail !== "string" || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(m.supportEmail)))
    errors.push("supportEmail must be a valid email");
  // Anything asking for capabilities that do not exist is rejected loudly,
  // not silently ignored.
  for (const banned of ["filesystem", "fs", "network", "networkHosts", "env", "secrets", "shell", "nativeCode"])
    if (banned in m) errors.push(`manifest field not allowed in sandbox: ${banned}`);
  return { ok: errors.length === 0, errors };
}

/** Scopes added by `next` relative to `previous` (consent-expansion check). */
export function addedScopes(previous, next) {
  const before = new Set([...(previous.scopes ?? []), ...(previous.optionalScopes ?? [])]);
  return [...(next.scopes ?? []), ...(next.optionalScopes ?? [])].filter((s) => !before.has(s));
}

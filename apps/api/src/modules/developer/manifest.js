import { parseSemver } from "./semver.js";
export const PERMISSIONS = Object.freeze([
  "content.read", "content.write", "users.read.basic", "payments.charge",
  "mail.send", "storage.read", "storage.write", "network.fetch", "analytics.read",
]);
export const RESERVED_SLUGS = Object.freeze(new Set([
  "admin", "api", "app", "developer", "login", "ops", "plugin", "plugins",
  "student", "support", "theme", "themes", "www", "main", "official",
]));
const SLUG = /^[a-z][a-z0-9-]{2,39}$/;
const HOST = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;
/** Validate a theme/plugin manifest. Returns {ok, errors}; never throws on bad input. */
export function validateManifest(m) {
  const errors = [];
  if (!m || typeof m !== "object" || Array.isArray(m)) return { ok: false, errors: ["manifest must be an object"] };
  if (!["theme", "plugin"].includes(m.kind)) errors.push("kind must be theme or plugin");
  if (typeof m.slug !== "string" || !SLUG.test(m.slug) || m.slug.includes("--") || m.slug.endsWith("-"))
    errors.push("slug must be 3-40 chars, lowercase letters/digits/hyphens, starting with a letter");
  else if (RESERVED_SLUGS.has(m.slug)) errors.push(`slug is reserved: ${m.slug}`);
  if (typeof m.name !== "string" || m.name.trim().length < 3 || m.name.length > 80) errors.push("name must be 3-80 chars");
  try { parseSemver(m.version); } catch { errors.push("version must be valid semver"); }
  if (typeof m.entry !== "string" || m.entry.startsWith("/") || m.entry.includes("..") || m.entry.includes("\\") || !/\.(js|css|json)$/.test(m.entry))
    errors.push("entry must be a relative .js/.css/.json path without traversal");
  const perms = m.permissions ?? [];
  if (!Array.isArray(perms) || new Set(perms).size !== perms.length) errors.push("permissions must be a unique array");
  else for (const p of perms) if (!PERMISSIONS.includes(p)) errors.push(`unknown permission: ${p}`);
  if (Array.isArray(perms) && perms.includes("network.fetch")) {
    if (!Array.isArray(m.networkHosts) || m.networkHosts.length === 0) errors.push("network.fetch requires networkHosts allowlist");
    else for (const h of m.networkHosts) if (typeof h !== "string" || !HOST.test(h)) errors.push(`invalid network host (no wildcards): ${h}`);
  }
  if (m.price !== undefined && m.price !== null) {
    const p = m.price;
    if (!Number.isInteger(p.amountMinor) || p.amountMinor < 0) errors.push("price.amountMinor must be a non-negative integer (minor units)");
    if (typeof p.currency !== "string" || !/^[A-Z]{3}$/.test(p.currency)) errors.push("price.currency must be ISO 4217 alpha-3");
  }
  if (m.minPlatformVersion !== undefined) { try { parseSemver(m.minPlatformVersion); } catch { errors.push("minPlatformVersion must be valid semver"); } }
  return { ok: errors.length === 0, errors };
}

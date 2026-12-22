// Submission manifest contract (step 571): themes, plugins and apps are
// submitted as DECLARATIVE manifests only. Code/script/eval fields and
// dangerous string content are rejected at any depth; secrets are
// rejected by field name and by recognisable secret shape. Original
// work attestation plus a source declaration are mandatory — other
// people's work must never be submitted under a new name.
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

export const KINDS = Object.freeze(["theme", "plugin", "app"]);
export const CATEGORIES = Object.freeze([
  "education", "commerce", "creator", "community", "productivity",
  "design", "utility", "general",
]);
export const SITE_TYPES = Object.freeze([
  "institution", "course", "ebook", "shop", "creator", "community",
  "portfolio", "event", "general",
]);
export const CAPABILITIES = Object.freeze([
  "site.read", "content.read", "media.read", "ui.block.render",
  "analytics.read.aggregate", "storage.kv", "content.write.draft",
  "notify.send",
]);
export const PLATFORMS = Object.freeze(["web", "android", "ios", "desktop"]);
export const SURFACES = Object.freeze(["page", "block", "widget", "settings", "dashboard"]);
export const CURRENCIES = Object.freeze(["BDT", "USD"]);

const SLUG = /^[a-z][a-z0-9-]{2,63}$/;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const NAME = /^[a-z][a-z0-9_.]{1,63}$/;
const TAG = /^[a-z0-9][a-z0-9-]{1,31}$/;
const SHA256 = /^[0-9a-f]{64}$/;

const MANIFEST_KEYS = new Set([
  "kind", "slug", "version", "nameBn", "nameEn", "descriptionBn",
  "descriptionEn", "category", "visibility", "pricing",
  "originalWorkAttestation", "sourceDeclaration", "siteTypes",
  "capabilities", "platforms", "entryPoints", "tags",
]);
const CODE_KEYS = new Set([
  "code", "script", "scripts", "eval", "exec", "command", "source",
  "handlercode", "servercode", "server_code", "html", "rawhtml",
  "raw_html", "css", "rawcss", "raw_css", "function", "wasm",
  "binary", "executable", "permissions", "roles", "approved",
  "reviewstate", "entitlement",
]);
const SECRET_KEYS = new Set([
  "apikey", "api_key", "password", "passwd", "secret", "token",
  "accesstoken", "access_token", "privatekey", "private_key",
  "clientsecret", "client_secret", "credential", "credentials",
]);
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const DANGEROUS_TEXT = /(<\s*script|javascript:|data:text\/html|vbscript:|\bon\w+\s*=|expression\s*\()/i;
const SECRET_TEXT = /(-----BEGIN [A-Z ]*PRIVATE KEY-----|ghp_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})/;

export const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isText = (v, min, max) => typeof v === "string" && v.trim().length >= min && v.length <= max;

export const parseVersion = (v) => {
  const m = typeof v === "string" && v.match(SEMVER);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
};
export const compareVersion = (a, b) => {
  const x = parseVersion(a), y = parseVersion(b);
  if (!x || !y) fail("VALIDATION", "version must be x.y.z");
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
};

/** Deep scan: code fields, secret fields/shapes, dangerous content. */
export function assertDeclarative(value, depth = 0) {
  if (depth > 8) fail("VALIDATION", "payload nested too deep");
  if (typeof value === "function") fail("CODE_NOT_ALLOWED", "functions cannot be submitted", 422);
  if (typeof value === "string") {
    if (SECRET_TEXT.test(value)) fail("SECRET_NOT_ALLOWED", "secret-shaped value in submission", 422);
    if (DANGEROUS_TEXT.test(value)) fail("CODE_NOT_ALLOWED", "dangerous content in declarative manifest", 422);
    return;
  }
  if (Array.isArray(value)) { for (const v of value) assertDeclarative(v, depth + 1); return; }
  if (isObj(value)) {
    for (const [k, v] of Object.entries(value)) {
      const lower = k.toLowerCase();
      if (DANGEROUS_KEYS.has(k)) fail("FORBIDDEN_FIELD", `dangerous key: ${k}`);
      if (SECRET_KEYS.has(lower)) fail("SECRET_NOT_ALLOWED", `secret field: ${k}`, 422);
      if (CODE_KEYS.has(lower)) fail("CODE_NOT_ALLOWED", `code field not allowed: ${k}`, 422);
      assertDeclarative(v, depth + 1);
    }
  }
}

function stringList(value, allowed, field, { min = 0, max = 16 } = {}) {
  if (value === undefined && min === 0) return [];
  if (!Array.isArray(value) || value.length < min || value.length > max)
    fail("VALIDATION", `${field} must be ${min}..${max} entries`);
  const out = [];
  for (const v of value) {
    if (typeof v !== "string" || (allowed && !allowed.includes(v)))
      fail("VALIDATION", `${field} has an unsupported value: ${v}`);
    if (!out.includes(v)) out.push(v);
  }
  return out;
}

/** Validate + normalise a manifest. Throws SubmissionError. */
export function validateManifest(m) {
  if (!isObj(m)) fail("VALIDATION", "manifest must be an object");
  assertDeclarative(m);
  for (const k of Object.keys(m))
    if (!MANIFEST_KEYS.has(k)) fail("FORBIDDEN_FIELD", `unknown manifest field: ${k}`);
  if (!KINDS.includes(m.kind)) fail("VALIDATION", "kind must be theme, plugin or app");
  if (typeof m.slug !== "string" || !SLUG.test(m.slug) || m.slug.includes("--") || m.slug.endsWith("-"))
    fail("VALIDATION", "slug must be lowercase letters, digits, hyphens");
  if (!parseVersion(m.version)) fail("VALIDATION", "version must be x.y.z");
  if (!isText(m.nameBn, 2, 80) && !isText(m.nameEn, 2, 80))
    fail("VALIDATION", "nameBn or nameEn (2-80 chars) is required");
  for (const f of ["nameBn", "nameEn"])
    if (m[f] !== undefined && !isText(m[f], 2, 80)) fail("VALIDATION", `${f} must be 2-80 chars`);
  for (const f of ["descriptionBn", "descriptionEn"])
    if (m[f] !== undefined && !isText(m[f], 10, 2000)) fail("VALIDATION", `${f} must be 10-2000 chars`);
  if (!CATEGORIES.includes(m.category)) fail("VALIDATION", "unsupported category");
  const visibility = m.visibility ?? "public";
  if (!["public", "private"].includes(visibility)) fail("VALIDATION", "visibility must be public or private");
  if (m.originalWorkAttestation !== true || !isText(m.sourceDeclaration, 10, 500))
    fail("ATTESTATION_REQUIRED", "originalWorkAttestation true and a source declaration are required", 422);

  const pricing = m.pricing ?? { model: "free" };
  if (!isObj(pricing) || !["free", "paid"].includes(pricing.model))
    fail("VALIDATION", "pricing.model must be free or paid");
  let cleanPricing;
  if (pricing.model === "free") {
    if ((pricing.amountMinor ?? 0) !== 0)
      fail("VALIDATION", "free pricing must not declare an amount");
    cleanPricing = { model: "free", amountMinor: 0, currency: null };
  } else {
    if (!Number.isInteger(pricing.amountMinor) || pricing.amountMinor <= 0 || pricing.amountMinor > 100_000_000)
      fail("VALIDATION", "paid pricing needs a positive integer amountMinor");
    if (!CURRENCIES.includes(pricing.currency)) fail("VALIDATION", "unsupported currency");
    cleanPricing = { model: "paid", amountMinor: pricing.amountMinor, currency: pricing.currency };
  }

  // Kind-specific declarative shape; other kinds' fields stay empty so a
  // theme cannot smuggle plugin capabilities (and vice versa).
  const siteTypes = m.kind === "theme"
    ? stringList(m.siteTypes, SITE_TYPES, "siteTypes", { min: 1 })
    : stringList(m.siteTypes, SITE_TYPES, "siteTypes");
  if (m.kind !== "theme" && siteTypes.length) fail("VALIDATION", "siteTypes only applies to themes");
  const capabilities = m.kind === "theme"
    ? stringList(m.capabilities, CAPABILITIES, "capabilities")
    : stringList(m.capabilities, CAPABILITIES, "capabilities", { min: 1 });
  if (m.kind === "theme" && capabilities.length) fail("VALIDATION", "themes declare no capabilities");
  const platforms = m.kind === "app"
    ? stringList(m.platforms, PLATFORMS, "platforms", { min: 1 })
    : stringList(m.platforms, PLATFORMS, "platforms");
  if (m.kind !== "app" && platforms.length) fail("VALIDATION", "platforms only applies to apps");

  if (!Array.isArray(m.entryPoints) || m.entryPoints.length < 1 || m.entryPoints.length > 32)
    fail("VALIDATION", "entryPoints must be 1..32 entries");
  const entryPoints = m.entryPoints.map((e) => {
    if (!isObj(e) || !NAME.test(e.name ?? "") || !SURFACES.includes(e.surface))
      fail("VALIDATION", "each entry point needs a declarative name and surface");
    for (const k of Object.keys(e))
      if (!["name", "surface"].includes(k)) fail("FORBIDDEN_FIELD", `unknown entry point field: ${k}`);
    return { name: e.name, surface: e.surface };
  });
  if (new Set(entryPoints.map((e) => e.name)).size !== entryPoints.length)
    fail("VALIDATION", "duplicate entry point names");

  const tags = m.tags === undefined ? [] : stringList(m.tags, null, "tags", { max: 8 });
  for (const t of tags) if (!TAG.test(t)) fail("VALIDATION", `invalid tag: ${t}`);

  return {
    kind: m.kind, slug: m.slug, version: m.version,
    nameBn: m.nameBn ?? null, nameEn: m.nameEn ?? null,
    descriptionBn: m.descriptionBn ?? null, descriptionEn: m.descriptionEn ?? null,
    category: m.category, visibility, pricing: cleanPricing,
    originalWorkAttestation: true, sourceDeclaration: m.sourceDeclaration,
    siteTypes, capabilities, platforms, entryPoints, tags,
  };
}

// Declarative package files only. Executable/web-code extensions are
// rejected by name so the boundary is learnable, not guessable.
const ALLOWED_EXT = new Set(["json", "png", "jpg", "jpeg", "webp", "md", "txt", "woff2"]);
export function validatePackageDescriptor(p, limits) {
  if (!isObj(p)) fail("PACKAGE_INVALID", "package descriptor must be an object", 422);
  assertDeclarative(p);
  for (const k of Object.keys(p))
    if (!["fileName", "sizeBytes", "sha256", "files"].includes(k))
      fail("FORBIDDEN_FIELD", `unknown package field: ${k}`);
  if (typeof p.fileName !== "string" || !/^[a-z0-9][a-z0-9._-]{1,120}\.zip$/i.test(p.fileName)
      || p.fileName.includes(".."))
    fail("PACKAGE_INVALID", "package fileName must be a plain .zip name", 422);
  if (!Number.isInteger(p.sizeBytes) || p.sizeBytes <= 0)
    fail("PACKAGE_INVALID", "package sizeBytes must be a positive integer", 422);
  if (p.sizeBytes > limits.maxPackageBytes)
    fail("PAYLOAD_TOO_LARGE", "package exceeds the size limit", 413);
  if (!SHA256.test(p.sha256 ?? "")) fail("PACKAGE_INVALID", "package sha256 must be 64 hex chars", 422);
  if (!Array.isArray(p.files) || p.files.length < 1 || p.files.length > limits.maxPackageFiles)
    fail("PACKAGE_INVALID", `package files must be 1..${limits.maxPackageFiles} entries`, 422);
  let total = 0;
  const files = p.files.map((f) => {
    if (!isObj(f) || typeof f.path !== "string" || f.path.length > 200
        || f.path.startsWith("/") || f.path.includes("..") || f.path.includes("\\")
        || !Number.isInteger(f.sizeBytes) || f.sizeBytes < 0 || !SHA256.test(f.sha256 ?? ""))
      fail("PACKAGE_INVALID", "each package file needs a safe path, size and sha256", 422);
    const ext = f.path.split(".").pop()?.toLowerCase();
    if (!ALLOWED_EXT.has(ext))
      fail("PACKAGE_INVALID", `declarative packages cannot contain .${ext} files`, 422);
    total += f.sizeBytes;
    return { path: f.path, sizeBytes: f.sizeBytes, sha256: f.sha256 };
  });
  if (new Set(files.map((f) => f.path)).size !== files.length)
    fail("PACKAGE_INVALID", "duplicate package file paths", 422);
  if (total > limits.maxPackageBytes)
    fail("PAYLOAD_TOO_LARGE", "package contents exceed the size limit", 413);
  return { fileName: p.fileName, sizeBytes: p.sizeBytes, sha256: p.sha256, files };
}

const canonical = (v) => Array.isArray(v)
  ? `[${v.map(canonical).join(",")}]`
  : isObj(v)
    ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`
    : JSON.stringify(v);
export const hashOf = (v) => createHash("sha256").update(canonical(v)).digest("hex");

/**
 * Structural fingerprint for copy suspicion: kind, category, declared
 * shape and package file hashes — deliberately excluding slug, names,
 * description, price and version, so renaming someone else's work
 * does not change the fingerprint. A match is suspicion for human
 * review, never proof of copying.
 */
export function submissionFingerprint(manifest, pkg) {
  return hashOf({
    kind: manifest.kind, category: manifest.category,
    siteTypes: [...manifest.siteTypes].sort(),
    capabilities: [...manifest.capabilities].sort(),
    platforms: [...manifest.platforms].sort(),
    entryPoints: manifest.entryPoints.map((e) => `${e.name}:${e.surface}`).sort(),
    fileHashes: pkg ? pkg.files.map((f) => f.sha256).sort() : [],
  });
}

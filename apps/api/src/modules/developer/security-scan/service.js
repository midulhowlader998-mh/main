// ধাপ ৬৮১–৬৮৫ নিরাপত্তা স্ক্যান সেবা-স্তর। মিনি-অ্যাপ, থিম,
// প্লাগইন ও আপলোড করা প্যাকেজ প্রকাশের আগে নিয়ম দিয়ে পরীক্ষা:
// গোপন তথ্য, বিপজ্জনক ক্ষেত্র/কোড-আকার, চাওয়া অনুমতি ও ঘোষিত
// নির্ভরতা। critical ফলাফলে প্রকাশ বন্ধ, high হলে মানুষের
// পর্যালোচনা/আপিল ছাড়া প্রকাশ নয়, স্ক্যানই না থাকলে প্রকাশ নয়।
//
// নিরাপত্তা-ভিত্তি:
// - এটি নিয়মভিত্তিক স্ক্যান, অ্যান্টিভাইরাস বা ML নয়। স্ক্যানার
//   পোর্ট অসংযুক্ত থাকলে scannerMode "rules_only" সৎভাবে ঘোষিত;
//   কোথাও AV/ML বলে দাবি করা হয় না। নির্ভরতার দুর্বলতা (CVE)
//   যাচাইয়ের কোনো ভান্ডার যুক্ত নেই — নির্ভরতা-যাচাই মানে ঘোষণার
//   শৃঙ্খলা মাত্র, তা সৎভাবে বলা আছে।
// - পোর্ট যুক্ত থাকলেও তা শুধু ফলাফল যোগ/কঠোর করতে পারে; নিয়মের
//   ফলাফল মুছতে বা রায় নামাতে পারে না। পোর্ট বিকৃত/নীরব হলে রায়
//   review_required — চুপচাপ পাস নয়।
// - ফাইলের কাঁচা বিষয়বস্তু কখনো সংরক্ষিত নয় — শুধু হ্যাশ, আকার,
//   ফলাফলের শ্রেণি/গুরুত্ব/সংখ্যা। গোপন মান উত্তরে/লগে ফেরে না।
// - গোপন তথ্য ও নিষিদ্ধ অনুমতির critical ফলাফল আপিলে উল্টানো
//   যায় না; ঠিক করে পুনঃস্ক্যানই পথ। অন্য ফলাফলে আপিল চলতে পারে।
// - লেখা বন্ধ থাকলে স্ক্যান ৫০৩-তে থামে: রেকর্ড ছাড়া পাস নয়।
import { createHash, randomBytes } from "node:crypto";
import { fail, findingMessages, findingFixMessages, severityMessages,
  gateMessages } from "./errors.js";

export const SCAN_ROLES = Object.freeze(
  ["developer", "security_reviewer", "super_admin"]);
export const SUBMISSION_KINDS = Object.freeze(
  ["mini_app", "theme", "plugin", "package"]);
export const SEVERITIES = Object.freeze(
  ["critical", "high", "medium", "low", "info"]);
export const SCAN_VERDICTS = Object.freeze(
  ["passed", "blocked", "review_required"]);

// অনুমতির তালিকা মিনি-অ্যাপ অনুমতি মডিউলের (ধাপ ৬০৬–৬১০)
// তালিকার সঙ্গে মেলানো; এখানে শুধু পড়া-মাত্র অনুলিপি, আমদানি নয়
// (ফাইল-বিচ্ছিন্নতা)। তালিকার বাইরে কিছু চাইলে high, নিষিদ্ধ
// চাইলে critical।
export const PERMISSION_CATALOGUE = Object.freeze({
  "profile.read.basic": "low", "content.read": "low",
  "media.read": "low", "ui.render": "low",
  "storage.kv": "medium", "media.upload": "medium",
  "analytics.read.aggregate": "medium",
  "location.read.coarse": "medium", "share.create": "medium",
  "payment.request": "medium",
  "profile.read.contact": "high", "content.write.draft": "high",
  "notify.send": "high", "location.read.precise": "high",
  "friends.read.list": "high",
});
const NEVER_PERMISSIONS = Object.freeze([
  "db.direct", "db.read", "db.write", "network.raw", "network.fetch",
  "fs.read", "fs.write", "process.exec", "process.spawn", "env.read",
  "secrets.read", "secret.read", "payment.charge", "payment.refund",
  "payment.direct", "payment.payout", "tenant.cross", "tenant.read.other",
  "child.data.read", "child.profile.read", "children.data.read",
  "minor.data.read", "identity.write", "admin.act", "app.read.other",
  "contacts.export", "*",
]);
const NEVER_PREFIXES = Object.freeze([
  "db.", "network.", "fs.", "secrets.", "secret.", "process.", "env.",
  "tenant.", "child.", "children.", "minor.", "admin.",
]);
const isNeverPermission = (p) => NEVER_PERMISSIONS.includes(p)
  || NEVER_PREFIXES.some((x) => p.startsWith(x))
  || p.endsWith(".*") || p.includes("*");

// ম্যানিফেস্টের চেনা ক্ষেত্র; এর বাইরে অচেনা (medium), বিপজ্জনক
// তালিকার ক্ষেত্র critical/high।
const KNOWN_MANIFEST_FIELDS = Object.freeze([
  "name", "slug", "title", "titleBn", "titleEn", "description",
  "descriptionBn", "descriptionEn", "version", "author", "license",
  "homepage", "repository", "keywords", "category", "entry",
  "main", "permissions", "dependencies", "devDependencies",
  "peerDependencies", "engines", "icon", "screenshots", "themes",
  "supports", "minPlatformVersion",
]);
const DANGEROUS_MANIFEST_FIELDS = Object.freeze({
  disableSandbox: "critical", sandbox: "high", runAsRoot: "critical",
  rootAccess: "critical", adminAccess: "critical",
  bypassReview: "critical", skipScan: "critical",
  skipSecurityScan: "critical", publishWithoutReview: "critical",
  allowEval: "critical", unrestrictedNetwork: "critical",
  nativeCode: "high", unrestrictedFilesystem: "critical",
  directDatabaseAccess: "critical", impersonateUsers: "critical",
  disablePermissions: "critical", allPermissions: "critical",
});
const INSTALL_SCRIPT_KEYS = Object.freeze(
  ["preinstall", "install", "postinstall", "prepare"]);

// নিয়ম-তালিকা: প্রতিটি নিয়মের গুরুত্ব এক জায়গায়। পর্দা/API-তে
// তালিকা দেখানো যায়, কিন্তু নিয়মের হুবহু আকার নয়।
export const RULE_CATALOGUE = Object.freeze({
  secret_in_file: "critical", secret_in_manifest: "critical",
  secret_file: "critical", dangerous_manifest_field: "critical",
  install_script: "high", unknown_manifest_field: "medium",
  never_permission: "critical", unknown_permission: "high",
  high_risk_permission: "medium", permission_purpose_missing: "medium",
  too_many_permissions: "medium", undeclared_dependency: "high",
  unpinned_dependency: "high", untrusted_dependency_source: "high",
  duplicate_dependency: "medium", unused_dependency: "info",
  dangerous_code_pattern: "high", unsafe_html_pattern: "medium",
  obfuscated_content: "medium", executable_file: "high",
  nested_archive: "high", dangerous_path: "critical",
  duplicate_path: "medium", symlink_file: "high",
  unscannable_file: "high", vcs_directory: "medium",
  vendored_code: "medium", empty_package: "critical",
  scanner_unavailable: "high", external_scanner_finding: "high",
});
// আপিলে উল্টানো যায় না এমন নিয়ম: গোপন তথ্য ফাঁস হয়ে গেছে বা
// নিষিদ্ধ ক্ষমতা চাওয়া হয়েছে — ঠিক করে পুনঃস্ক্যানই একমাত্র পথ।
const NON_OVERTURNABLE_RULES = Object.freeze([
  "secret_in_file", "secret_in_manifest", "secret_file",
  "never_permission", "dangerous_path", "empty_package",
]);

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "developerId", "verdict", "status", "canPublish",
  "publishGate", "findings", "severity", "scannerBound", "scannerMode",
  "isAdmin", "superAdmin", "reviewerId", "attempt", "previousScanId"];
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;
const hashText = (t) => createHash("sha256").update(t).digest("hex");
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

const SECRET_RES = [
  /main_(?:ai|sdk)_[A-Za-z0-9_-]{8,}/g,
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bghp_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bAKIA[A-Z0-9]{16}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/g,
  /\bBearer\s+[A-Za-z0-9._-]{20,}/g,
  /(?:api[-_ ]?key|password|passwd|secret|token|পাসওয়ার্ড)\s*[:=]\s*["'][^"'\s]{8,}["']/gi,
];
export function countSecrets(text) {
  let n = 0;
  for (const re of SECRET_RES) {
    re.lastIndex = 0;
    n += (String(text).match(re) ?? []).length;
  }
  return n;
}
// আপিল/সিদ্ধান্তের নোট ছেঁটে থাকে; কাঁচা গোপন মান থাকে না।
export function redactSecrets(text) {
  let out = String(text);
  for (const re of SECRET_RES) { re.lastIndex = 0; out = out.replace(re, "[গোপন ছাঁটা]"); }
  return out;
}

const DANGEROUS_CODE_RES = [
  /\beval\s*\(/, /\bnew\s+Function\s*\(/,
  /child_process/, /\bexecSync\s*\(/, /\bspawnSync\s*\(/,
  /require\s*\(\s*["'](?:vm|worker_threads)["']\s*\)/,
  /from\s+["']node:(?:vm|child_process)["']/,
  /\bprocess\.env\b/, /__proto__\s*[:=]/,
  /\.listen\s*\(\s*\d/, /\bnet\.createServer\b/,
  /crypto-?miner|coinhive|stratum\+tcp/i,
];
const UNSAFE_HTML_RES = [
  /\.innerHTML\s*=/, /dangerouslySetInnerHTML/,
  /document\.write\s*\(/, /\.outerHTML\s*=/,
];
const IMPORT_RES = [
  /(?:import|export)[^"'\n]*?from\s*["']([^"']+)["']/g,
  /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
  /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
  /^\s*import\s+["']([^"']+)["']/gm,
];
const NODE_BUILTINS = new Set(["fs", "path", "os", "crypto", "http",
  "https", "url", "util", "events", "stream", "buffer", "querystring",
  "zlib", "assert", "timers", "process", "child_process", "net",
  "dns", "tls", "readline", "worker_threads", "vm", "module"]);
const CODE_EXT = /\.(?:js|mjs|cjs|ts|tsx|jsx|json|html|htm|css)$/i;
const EXEC_EXT = /\.(?:exe|dll|so|dylib|bin|sh|bash|bat|cmd|ps1|php|py|rb|pl|wasm|com|msi|apk)$/i;
const ARCHIVE_EXT = /\.(?:zip|tar|tgz|gz|bz2|xz|7z|rar|jar)$/i;
const SECRET_FILE_RE = /(?:^|\/)(?:\.env(?:\..*)?|id_rsa(?:\.pub)?|.*\.pem|.*\.key|credentials(?:\.json)?|\.npmrc|\.netrc)$/i;

const cleanNote = (v, max) => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t && t.length <= max
    && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(t) ? t : null;
};
function assertNoDangerousKeys(value, depth = 0) {
  if (depth > 8) fail("VALIDATION");
  if (Array.isArray(value)) {
    for (const v of value) assertNoDangerousKeys(v, depth + 1);
    return;
  }
  if (isObj(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (DANGEROUS_KEYS.has(k)) fail("FORBIDDEN_FIELD");
      assertNoDangerousKeys(v, depth + 1);
    }
  }
}
const packageRoot = (spec) => spec.startsWith("@")
  ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0];

export class SecurityScanService {
  // scanner পোর্ট: { scan({submissionId, kind, version, manifest,
  //   files:[{path,sizeBytes,content}]})
  //   -> { findings: [{ruleId?, severity, path?}] } }
  // অসংযুক্ত (null) থাকলে নিয়মভিত্তিক-মাত্র, সৎভাবে ঘোষিত।
  // যুক্ত থাকলে ফাইলের বিষয়বস্তু পোর্টের কাছেই যায় (তার কাজই
  // স্ক্যান); বাঁধার দায়িত্ব সমন্বয়কারীর।
  constructor({ now = () => Date.now(), writesEnabled = true,
    scanner = null, scannerTimeoutMs = 10000,
    rateLimit = { limit: 60, windowSec: 60 },
    maxFiles = 200, maxFileContentChars = 200000,
    maxTotalContentChars = 2000000, maxTotalSizeBytes = 52428800,
    maxScanRows = 5000, maxAppealRows = 5000, maxAuditRows = 5000,
    maxIdempotencyEntries = 5000 } = {}) {
    this.now = now; this.writesEnabled = writesEnabled;
    this.scanner = scanner; this.scannerTimeoutMs = scannerTimeoutMs;
    this.rateLimit = rateLimit;
    this.maxFiles = maxFiles;
    this.maxFileContentChars = maxFileContentChars;
    this.maxTotalContentChars = maxTotalContentChars;
    this.maxTotalSizeBytes = maxTotalSizeBytes;
    this.maxScanRows = maxScanRows; this.maxAppealRows = maxAppealRows;
    this.maxAuditRows = maxAuditRows;
    this.maxIdempotencyEntries = maxIdempotencyEntries;
    this.scans = []; this.scansDropped = 0;
    this.appeals = []; this.appealsDropped = 0;
    this.audit = []; this.auditDropped = 0;
    this.hits = new Map(); this.idempotency = new Map();
    this.seq = 0;
  }
  get scannerBound() {
    return Boolean(this.scanner && typeof this.scanner.scan === "function");
  }
  get scannerMode() {
    return this.scannerBound ? "rules_plus_scanner" : "rules_only";
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !SCAN_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    return actor;
  }
  #body(body) {
    if (!isObj(body)) fail("VALIDATION");
    for (const f of FORBIDDEN_BODY) if (f in body) fail("FORBIDDEN_FIELD");
    assertNoDangerousKeys(body);
    return body;
  }
  #writable() { if (!this.writesEnabled) fail("MODULE_DISABLED", 503); }
  #log(list, cap, droppedKey, row) {
    list.push({ seq: ++this.seq, at: new Date(this.now()).toISOString(), ...row });
    if (list.length > cap) { list.splice(0, list.length - cap); this[droppedKey] += 1; }
  }
  #audit(tenantId, actorId, action, targetId, outcome) {
    this.#log(this.audit, this.maxAuditRows, "auditDropped",
      { tenantId, actorId, action, targetId, outcome });
  }
  #rateCheck(a) {
    const key = `${a.tenantId}\0${a.actorId}`;
    const cutoff = this.now() - this.rateLimit.windowSec * 1000;
    const hits = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    if (hits.length >= this.rateLimit.limit) {
      const retryAfterSec = Math.max(1, Math.ceil(
        (hits[0] + this.rateLimit.windowSec * 1000 - this.now()) / 1000));
      this.hits.set(key, hits);
      this.#audit(a.tenantId, a.actorId, "scan.create", null, "rate_limited");
      fail("RATE_LIMITED", 429, { retryAfterSec });
    }
    hits.push(this.now()); this.hits.set(key, hits);
  }

  // ---- জমার আকার যাচাই (কাঠামো ভুল হলে প্রত্যাখ্যান; বিষয়ের
  // সমস্যা হলে ফলাফল হিসেবে রেকর্ড) ----
  #validateSubmission(body) {
    const { submissionId, kind, version, manifest, files } = body;
    if (!ID_RE.test(submissionId ?? "")) fail("VALIDATION");
    if (!SUBMISSION_KINDS.includes(kind)) fail("VALIDATION");
    if (!VERSION_RE.test(version ?? "")) fail("VALIDATION");
    if (!isObj(manifest)) fail("VALIDATION");
    if (JSON.stringify(manifest).length > 65536) fail("PACKAGE_TOO_LARGE", 413);
    if (!Array.isArray(files)) fail("VALIDATION");
    if (files.length > this.maxFiles) fail("PACKAGE_TOO_LARGE", 413);
    let totalContent = 0, totalSize = 0;
    const cleanFiles = files.map((f) => {
      if (!isObj(f) || typeof f.path !== "string" || !f.path
        || f.path.length > 512
        || /[\u0000-\u001f]/.test(f.path)) fail("VALIDATION");
      const sizeBytes = f.sizeBytes == null ? null : f.sizeBytes;
      if (sizeBytes != null
        && (!Number.isInteger(sizeBytes) || sizeBytes < 0)) fail("VALIDATION");
      const content = f.content == null ? null : f.content;
      if (content != null && typeof content !== "string") fail("VALIDATION");
      if (content != null && content.length > this.maxFileContentChars)
        fail("PACKAGE_TOO_LARGE", 413);
      totalContent += content?.length ?? 0;
      totalSize += sizeBytes ?? content?.length ?? 0;
      const type = f.type == null ? "file" : f.type;
      if (!["file", "symlink", "directory"].includes(type)) fail("VALIDATION");
      return { path: f.path, sizeBytes, content, type };
    });
    if (totalContent > this.maxTotalContentChars
      || totalSize > this.maxTotalSizeBytes) fail("PACKAGE_TOO_LARGE", 413);
    return { submissionId, kind, version, manifest, files: cleanFiles,
      totalSize };
  }

  // ---- নিয়ম চালানো: ফলাফল (ruleId, path) ধরে জমা হয় ----
  #runRules(sub) {
    const found = new Map();
    const add = (ruleId, path = null, count = 1, severity = null) => {
      const key = `${ruleId}\0${path ?? ""}`;
      const prior = found.get(key);
      if (prior) prior.count += count;
      else found.set(key, { ruleId,
        severity: severity ?? RULE_CATALOGUE[ruleId] ?? "high",
        path, count });
    };
    const { manifest, files } = sub;
    if (files.length === 0) add("empty_package");

    // ম্যানিফেস্ট: বিপজ্জনক/অচেনা ক্ষেত্র, install স্ক্রিপ্ট, গোপন তথ্য।
    for (const key of Object.keys(manifest)) {
      if (key === "scripts" && isObj(manifest.scripts)) {
        for (const s of Object.keys(manifest.scripts))
          if (INSTALL_SCRIPT_KEYS.includes(s)) add("install_script", null, 1);
        continue;
      }
      if (key in DANGEROUS_MANIFEST_FIELDS) {
        // sandbox:false জাতীয় বন্ধ-করা মানও বিপজ্জনক; sandbox:true
        // নিরাপদ দাবি, তাতে ফলাফল নয়।
        if (key === "sandbox" && manifest[key] === true) continue;
        add("dangerous_manifest_field", null, 1,
          DANGEROUS_MANIFEST_FIELDS[key]);
      } else if (!KNOWN_MANIFEST_FIELDS.includes(key)) {
        add("unknown_manifest_field");
      }
    }
    if (countSecrets(JSON.stringify(manifest)) > 0)
      add("secret_in_manifest", null, countSecrets(JSON.stringify(manifest)));

    // অনুমতি: নিষিদ্ধ critical, অচেনা high, উচ্চ-ঝুঁকি medium,
    // উদ্দেশ্য না থাকলে medium (উচ্চ-ঝুঁকিতে উদ্দেশ্যহীন হলে high)।
    const rawPerms = manifest.permissions ?? [];
    if (!Array.isArray(rawPerms) || rawPerms.length > 64) fail("VALIDATION");
    const perms = rawPerms.map((p) => {
      if (typeof p === "string") return { capability: p, purpose: null };
      if (isObj(p) && typeof p.capability === "string") {
        const purpose = [p.purposeBn, p.purposeEn, p.purpose]
          .find((x) => typeof x === "string" && x.trim()) ?? null;
        return { capability: p.capability, purpose };
      }
      fail("VALIDATION");
    });
    if (perms.length > 12) add("too_many_permissions");
    for (const p of perms) {
      if (isNeverPermission(p.capability)) { add("never_permission"); continue; }
      const risk = PERMISSION_CATALOGUE[p.capability];
      if (!risk) { add("unknown_permission"); continue; }
      if (risk === "high") add("high_risk_permission");
      if (!p.purpose) add("permission_purpose_missing", null, 1,
        risk === "high" ? "high" : "medium");
    }

    // ঘোষিত নির্ভরতা: বাঁধা সংস্করণ ও বিশ্বস্ত উৎস মাত্র। দুর্বলতা
    // (CVE) যাচাই হয় না — কোনো ভান্ডার যুক্ত নেই।
    const declared = new Map();
    for (const field of ["dependencies", "devDependencies",
      "peerDependencies"]) {
      const raw = manifest[field] ?? [];
      const entries = Array.isArray(raw) ? raw
        : isObj(raw) ? Object.entries(raw).map(([name, version]) =>
          ({ name, version })) : null;
      if (!entries || entries.length > 256) fail("VALIDATION");
      for (const d of entries) {
        if (!isObj(d) || typeof d.name !== "string" || !d.name
          || d.name.length > 214 || typeof d.version !== "string"
          || !d.version || d.version.length > 128) fail("VALIDATION");
        const prior = declared.get(d.name);
        if (prior && prior.version !== d.version) add("duplicate_dependency");
        else if (prior) add("duplicate_dependency");
        else declared.set(d.name, d);
        const v = d.version.trim();
        if (/^(?:latest|\*|x|X)$/.test(v) || v.includes("||"))
          add("unpinned_dependency");
        if (/^(?:git\+|https?:|file:|link:|portal:)/.test(v)
          || (typeof d.source === "string" && d.source
            && d.source !== "registry"))
          add("untrusted_dependency_source");
        else if (!/^[\^~]?\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(v)
          && !/^(?:latest|\*|x|X)$/.test(v))
          add("unpinned_dependency");
      }
    }

    // ফাইল: পথ, ধরন, গোপন তথ্য, বিপজ্জনক আকার, আমদানি।
    const seenPaths = new Set();
    const usedPackages = new Set();
    for (const f of files) {
      const p = f.path;
      const safePath = countSecrets(p) > 0 ? "[পথ ছাঁটা]" : p;
      if (seenPaths.has(p)) add("duplicate_path", safePath);
      seenPaths.add(p);
      if (p.startsWith("/") || p.startsWith("\\") || /^[A-Za-z]:/.test(p)
        || p.split(/[\\/]/).includes("..") || p.includes("\\"))
        add("dangerous_path", safePath);
      if (f.type === "symlink") add("symlink_file", safePath);
      if (SECRET_FILE_RE.test(p)) add("secret_file", safePath);
      if (/(?:^|\/)\.git(?:\/|$)/.test(p)) add("vcs_directory", safePath);
      if (/(?:^|\/)node_modules(?:\/|$)/.test(p)) add("vendored_code", safePath);
      if (EXEC_EXT.test(p)) add("executable_file", safePath);
      if (ARCHIVE_EXT.test(p)) add("nested_archive", safePath);
      const isCode = CODE_EXT.test(p);
      if (f.content == null) {
        if (isCode && f.type === "file") add("unscannable_file", safePath);
        continue;
      }
      if (f.content.includes("\u0000")) {
        if (isCode) add("unscannable_file", safePath);
        continue;
      }
      const secrets = countSecrets(f.content);
      if (secrets > 0) add("secret_in_file", safePath, secrets);
      if (isCode) {
        for (const re of DANGEROUS_CODE_RES)
          if (re.test(f.content)) { add("dangerous_code_pattern", safePath); break; }
        for (const re of UNSAFE_HTML_RES)
          if (re.test(f.content)) { add("unsafe_html_pattern", safePath); break; }
        const blobs = f.content.match(/[A-Za-z0-9+/]{400,}={0,2}/g) ?? [];
        if (blobs.length > 0) add("obfuscated_content", safePath, blobs.length);
        for (const re of IMPORT_RES) {
          re.lastIndex = 0;
          for (const m of f.content.matchAll(re)) {
            const spec = m[1];
            if (spec.startsWith(".") || spec.startsWith("/")) continue;
            const root = packageRoot(spec.replace(/^node:/, ""));
            if (NODE_BUILTINS.has(root)) continue;
            usedPackages.add(root);
            if (!declared.has(root)) add("undeclared_dependency", safePath);
          }
        }
      }
    }
    for (const name of declared.keys())
      if (!usedPackages.has(name)) add("unused_dependency");
    return [...found.values()];
  }

  #verdictFor(findings) {
    if (findings.some((f) => f.severity === "critical")) return "blocked";
    if (findings.some((f) => f.severity === "high")) return "review_required";
    return "passed";
  }
  #counts(findings) {
    const c = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
    for (const f of findings) if (f.severity in c) c[f.severity] += 1;
    return c;
  }

  // স্ক্যানার পোর্ট: শুধু ফলাফল যোগ করতে পারে। বিকৃত/নীরব হলে
  // scanner_unavailable (high) — পাস আটকে যায়, ভুয়া পাস নয়।
  async #scannerFindings(sub) {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("timeout")),
        this.scannerTimeoutMs);
    });
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => this.scanner.scan({
          submissionId: sub.submissionId, kind: sub.kind,
          version: sub.version, manifest: sub.manifest,
          files: sub.files.map((f) => ({ path: f.path,
            sizeBytes: f.sizeBytes, content: f.content })) })),
        timeout,
      ]);
      if (!isObj(result) || !Array.isArray(result.findings)
        || result.findings.length > 500) throw new Error("malformed");
      const out = [];
      for (const f of result.findings) {
        if (!isObj(f) || !SEVERITIES.includes(f.severity))
          throw new Error("malformed");
        const ruleId = typeof f.ruleId === "string"
          && f.ruleId in RULE_CATALOGUE
          && f.ruleId !== "scanner_unavailable"
          ? f.ruleId : "external_scanner_finding";
        // পোর্ট নিয়মের গুরুত্ব নামাতে পারে না: চেনা নিয়মে
        // তালিকার গুরুত্বই ন্যূনতম।
        const order = ["info", "low", "medium", "high", "critical"];
        const floor = RULE_CATALOGUE[ruleId] ?? "high";
        const severity = order.indexOf(f.severity) >= order.indexOf(floor)
          ? f.severity : floor;
        const path = typeof f.path === "string" && f.path.length <= 512
          && countSecrets(f.path) === 0 ? f.path : null;
        out.push({ ruleId, severity, path, count: 1, source: "scanner" });
      }
      return out;
    } catch {
      return [{ ruleId: "scanner_unavailable", severity: "high",
        path: null, count: 1, source: "scanner" }];
    } finally { clearTimeout(timer); }
  }

  async #performScan(a, sub, { previousScanId = null, attempt = 1 } = {}) {
    const findings = this.#runRules(sub)
      .map((f) => ({ ...f, source: "rules" }));
    // critical থাকলে পোর্ট ডাকা হয় না: সে রায় নামাতে পারে না,
    // আর গোপন-ভরা প্যাকেজ বাইরে পাঠানোর দরকার নেই।
    if (this.scannerBound
      && !findings.some((f) => f.severity === "critical")) {
      const extra = await this.#scannerFindings(sub);
      const keys = new Set(findings.map((f) => `${f.ruleId}\0${f.path ?? ""}`));
      for (const f of extra) {
        const key = `${f.ruleId}\0${f.path ?? ""}`;
        if (!keys.has(key)) { findings.push(f); keys.add(key); }
      }
    }
    const order = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };
    findings.sort((x, y) => order[x.severity] - order[y.severity]
      || x.ruleId.localeCompare(y.ruleId));
    const verdict = this.#verdictFor(findings);
    const scan = { id: "scan_" + randomBytes(9).toString("base64url"),
      tenantId: a.tenantId, actorId: a.actorId,
      submissionId: sub.submissionId, kind: sub.kind,
      version: sub.version, attempt, previousScanId,
      verdict, findings,
      findingCounts: this.#counts(findings),
      fileCount: sub.files.length, totalSizeBytes: sub.totalSize,
      // কাঁচা বিষয়বস্তু নয়: প্রতিটি ফাইলের হ্যাশ ও আকার মাত্র।
      fileHashes: sub.files.map((f) => ({ path:
        countSecrets(f.path) > 0 ? "[পথ ছাঁটা]" : f.path,
        sizeBytes: f.sizeBytes ?? f.content?.length ?? 0,
        contentHash: f.content == null ? null : hashText(f.content) })),
      manifestHash: hashText(JSON.stringify(sub.manifest)),
      scannerBound: this.scannerBound, scannerMode: this.scannerMode };
    this.#log(this.scans, this.maxScanRows, "scansDropped", scan);
    this.#audit(a.tenantId, a.actorId,
      previousScanId ? "scan.rescan" : "scan.create", scan.id, verdict);
    return scan;
  }

  #idemKey(body) {
    const idem = body.idempotencyKey == null ? null
      : cleanNote(body.idempotencyKey, 128);
    if (body.idempotencyKey != null && !idem) fail("VALIDATION");
    return idem;
  }
  #payloadHash(a, sub, previousScanId) {
    return hashText(JSON.stringify({ tenantId: a.tenantId,
      actorId: a.actorId, submissionId: sub.submissionId,
      kind: sub.kind, version: sub.version, previousScanId,
      manifestHash: hashText(JSON.stringify(sub.manifest)),
      files: sub.files.map((f) => [f.path, f.sizeBytes,
        f.content == null ? null : hashText(f.content)]) }));
  }

  async createScan(actor, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    if (a.role !== "developer") fail("FORBIDDEN", 403);
    const sub = this.#validateSubmission(body);
    const idem = this.#idemKey(body);
    const payloadHash = this.#payloadHash(a, sub, null);
    if (idem) {
      const prior = this.idempotency.get(`${a.tenantId}\0${a.actorId}\0${idem}`);
      if (prior) {
        if (prior.payloadHash !== payloadHash) fail("IDEMPOTENCY_CONFLICT", 409);
        const scan = this.scans.find((s) => s.id === prior.scanId
          && s.tenantId === a.tenantId);
        if (scan) return { ...this.#publicScan(scan), duplicate: true };
      }
    }
    this.#rateCheck(a);
    const scan = await this.#performScan(a, sub);
    if (idem) {
      this.idempotency.set(`${a.tenantId}\0${a.actorId}\0${idem}`,
        { payloadHash, scanId: scan.id });
      while (this.idempotency.size > this.maxIdempotencyEntries)
        this.idempotency.delete(this.idempotency.keys().next().value);
    }
    return { ...this.#publicScan(scan), duplicate: false };
  }

  // পুনঃস্ক্যান: কাঁচা বিষয়বস্তু সংরক্ষিত নয় বলে সংশোধিত প্যাকেজ
  // আবার পাঠাতে হয়। একই জমা ও ধরন বাধ্যতামূলক; নতুন রেকর্ড হয়,
  // পুরোনো রায় বদলায় না।
  async rescan(actor, scanId, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    if (a.role !== "developer") fail("FORBIDDEN", 403);
    const prior = this.#visibleScan(a, scanId);
    if (prior.actorId !== a.actorId) fail("NOT_FOUND", 404);
    const sub = this.#validateSubmission(body);
    if (sub.submissionId !== prior.submissionId || sub.kind !== prior.kind)
      fail("RESCAN_MISMATCH", 409);
    const idem = this.#idemKey(body);
    const payloadHash = this.#payloadHash(a, sub, prior.id);
    if (idem) {
      const seen = this.idempotency.get(`${a.tenantId}\0${a.actorId}\0${idem}`);
      if (seen) {
        if (seen.payloadHash !== payloadHash) fail("IDEMPOTENCY_CONFLICT", 409);
        const scan = this.scans.find((s) => s.id === seen.scanId
          && s.tenantId === a.tenantId);
        if (scan) return { ...this.#publicScan(scan), duplicate: true };
      }
    }
    this.#rateCheck(a);
    const scan = await this.#performScan(a, sub,
      { previousScanId: prior.id, attempt: prior.attempt + 1 });
    if (idem) {
      this.idempotency.set(`${a.tenantId}\0${a.actorId}\0${idem}`,
        { payloadHash, scanId: scan.id });
      while (this.idempotency.size > this.maxIdempotencyEntries)
        this.idempotency.delete(this.idempotency.keys().next().value);
    }
    return { ...this.#publicScan(scan), duplicate: false };
  }

  #visibleScan(a, scanId) {
    const scan = this.scans.find((s) => s.id === scanId
      && s.tenantId === a.tenantId);
    const own = scan && a.role === "developer" && scan.actorId === a.actorId;
    if (!scan || (!own && a.role !== "security_reviewer"
      && a.role !== "super_admin")) fail("NOT_FOUND", 404);
    return scan;
  }
  #publicFinding(f) {
    return { ruleId: f.ruleId, severity: f.severity,
      severityLabel: severityMessages(f.severity),
      path: f.path, count: f.count, source: f.source,
      messages: findingMessages(f.ruleId),
      fix: findingFixMessages(f.ruleId) };
  }
  #appealFor(scanId) {
    return this.appeals.filter((ap) => ap.scanId === scanId)
      .at(-1) ?? null;
  }
  // প্রকাশ-দরজা: পাস হলে খোলা; আপিলে ভুল-ধরা প্রমাণিত হলে খোলা
  // (মূল রায় রেকর্ডে অপরিবর্তিত); নইলে বন্ধ, কারণসহ।
  #gate(scan) {
    if (!scan) return { canPublish: false, reason: "no_scan",
      messages: gateMessages("no_scan") };
    if (scan.verdict === "passed")
      return { canPublish: true, reason: "passed",
        messages: gateMessages("passed") };
    const appeal = this.#appealFor(scan.id);
    if (appeal && appeal.status === "overturned")
      return { canPublish: true, reason: "cleared_by_appeal",
        messages: gateMessages("cleared_by_appeal") };
    const reason = scan.verdict === "blocked"
      ? "critical_findings" : "review_required";
    return { canPublish: false, reason, messages: gateMessages(reason) };
  }
  #publicScan(scan) {
    return { scanId: scan.id, submissionId: scan.submissionId,
      kind: scan.kind, version: scan.version, attempt: scan.attempt,
      previousScanId: scan.previousScanId, verdict: scan.verdict,
      findings: scan.findings.map((f) => this.#publicFinding(f)),
      findingCounts: { ...scan.findingCounts },
      fileCount: scan.fileCount, totalSizeBytes: scan.totalSizeBytes,
      fileHashes: scan.fileHashes.map((f) => ({ ...f })),
      manifestHash: scan.manifestHash,
      scannerBound: scan.scannerBound, scannerMode: scan.scannerMode,
      publishGate: this.#gate(scan), at: scan.at };
  }
  listScans(actor, { verdict = null, submissionId = null } = {}) {
    const a = this.#actor(actor);
    if (verdict != null && !SCAN_VERDICTS.includes(verdict)) fail("VALIDATION");
    if (submissionId != null && !ID_RE.test(submissionId)) fail("VALIDATION");
    const rows = this.scans.filter((s) => s.tenantId === a.tenantId
      && (a.role !== "developer" || s.actorId === a.actorId)
      && (verdict == null || s.verdict === verdict)
      && (submissionId == null || s.submissionId === submissionId));
    return { scans: rows.map((s) => this.#publicScan(s)),
      total: rows.length, dropped: this.scansDropped,
      scannerBound: this.scannerBound, scannerMode: this.scannerMode };
  }
  scanDetail(actor, scanId) {
    const a = this.#actor(actor);
    return this.#publicScan(this.#visibleScan(a, scanId));
  }
  scanFindings(actor, scanId) {
    const a = this.#actor(actor);
    const scan = this.#visibleScan(a, scanId);
    return { scanId: scan.id, verdict: scan.verdict,
      findings: scan.findings.map((f) => this.#publicFinding(f)),
      findingCounts: { ...scan.findingCounts },
      publishGate: this.#gate(scan),
      scannerBound: scan.scannerBound, scannerMode: scan.scannerMode };
  }
  // জমা ধরে দরজা: সর্বশেষ স্ক্যানই সিদ্ধান্ত; স্ক্যান না থাকলে বন্ধ।
  publishGate(actor, submissionId) {
    const a = this.#actor(actor);
    if (!ID_RE.test(submissionId ?? "")) fail("VALIDATION");
    const rows = this.scans.filter((s) => s.tenantId === a.tenantId
      && s.submissionId === submissionId
      && (a.role !== "developer" || s.actorId === a.actorId));
    const latest = rows.at(-1) ?? null;
    return { submissionId, scanId: latest?.id ?? null,
      verdict: latest?.verdict ?? null, ...this.#gate(latest),
      scannerBound: this.scannerBound, scannerMode: this.scannerMode };
  }
  ruleCatalogue(actor) {
    this.#actor(actor);
    return { rules: Object.entries(RULE_CATALOGUE).map(
      ([ruleId, severity]) => ({ ruleId, severity,
        severityLabel: severityMessages(severity),
        messages: findingMessages(ruleId),
        fix: findingFixMessages(ruleId) })),
      scannerBound: this.scannerBound, scannerMode: this.scannerMode,
      dependencyVulnerabilityCheck: false };
  }

  // ---- ভুল-ধরা আপিল ----
  createAppeal(actor, scanId, body = {}) {
    const a = this.#actor(actor); this.#body(body); this.#writable();
    if (a.role !== "developer") fail("FORBIDDEN", 403);
    const scan = this.#visibleScan(a, scanId);
    if (scan.verdict === "passed") fail("APPEAL_NOT_ALLOWED", 409);
    const note = cleanNote(body.note, 500);
    if (!note) fail("VALIDATION");
    const idem = this.#idemKey(body);
    if (idem) {
      const prior = this.appeals.find((ap) => ap.tenantId === a.tenantId
        && ap.actorId === a.actorId && ap.idempotencyKey === idem);
      if (prior) return { ...this.#publicAppeal(prior), duplicate: true };
    }
    if (this.appeals.some((ap) => ap.scanId === scan.id
      && ap.status === "pending")) fail("APPEAL_ALREADY_PENDING", 409);
    const appeal = { id: "appeal_" + randomBytes(9).toString("base64url"),
      tenantId: a.tenantId, scanId: scan.id, actorId: a.actorId,
      scanVerdict: scan.verdict,
      ruleIds: [...new Set(scan.findings.map((f) => f.ruleId))],
      note: redactSecrets(note).slice(0, 500),
      status: "pending", reviewerId: null, decisionNote: null,
      idempotencyKey: idem };
    this.#log(this.appeals, this.maxAppealRows, "appealsDropped", appeal);
    this.#audit(a.tenantId, a.actorId, "scan.appeal.create",
      appeal.id, "pending");
    return { ...this.#publicAppeal(appeal), duplicate: false };
  }
  #publicAppeal(ap) {
    return { appealId: ap.id, scanId: ap.scanId, actorId: ap.actorId,
      scanVerdict: ap.scanVerdict, ruleIds: [...ap.ruleIds],
      note: ap.note, status: ap.status, reviewerId: ap.reviewerId,
      decisionNote: ap.decisionNote, at: ap.at };
  }
  listAppeals(actor) {
    const a = this.#actor(actor);
    const rows = this.appeals.filter((ap) => ap.tenantId === a.tenantId
      && (a.role !== "developer" || ap.actorId === a.actorId));
    return { appeals: rows.map((ap) => this.#publicAppeal(ap)),
      total: rows.length, dropped: this.appealsDropped };
  }
  // সিদ্ধান্ত শুধু নিরাপত্তা-পর্যালোচকের; লেখা বন্ধ থাকলেও চলে
  // (নিরাপত্তা-কাজ আটকে থাকে না)। গোপন/নিষিদ্ধ critical উল্টানো
  // যায় না — ঠিক করে পুনঃস্ক্যানই পথ।
  decideAppeal(actor, appealId, body = {}) {
    const a = this.#actor(actor); this.#body(body);
    if (a.role !== "security_reviewer") fail("FORBIDDEN", 403);
    const ap = this.appeals.find((x) => x.id === appealId
      && x.tenantId === a.tenantId);
    if (!ap) fail("NOT_FOUND", 404);
    if (ap.status !== "pending") fail("APPEAL_ALREADY_DECIDED", 409);
    const outcome = body.outcome;
    if (!["upheld", "overturned"].includes(outcome)) fail("VALIDATION");
    if (outcome === "overturned"
      && ap.ruleIds.some((r) => NON_OVERTURNABLE_RULES.includes(r)))
      fail("APPEAL_NOT_OVERTURNABLE", 403);
    const note = body.note == null ? null : cleanNote(body.note, 500);
    if (body.note != null && !note) fail("VALIDATION");
    ap.status = outcome; ap.reviewerId = a.actorId;
    ap.decisionNote = note ? redactSecrets(note).slice(0, 500) : null;
    this.#audit(a.tenantId, a.actorId, "scan.appeal.decide",
      ap.id, outcome);
    return this.#publicAppeal(ap);
  }

  auditTrail(actor) {
    const a = this.#actor(actor);
    if (a.role !== "super_admin" && a.role !== "security_reviewer")
      fail("FORBIDDEN", 403);
    const rows = this.audit.filter((r) => r.tenantId === a.tenantId);
    return { audit: rows, total: rows.length, dropped: this.auditDropped };
  }
  stats(actor) {
    const a = this.#actor(actor);
    if (a.role !== "super_admin") fail("FORBIDDEN", 403);
    const rows = this.scans.filter((s) => s.tenantId === a.tenantId);
    const byVerdict = { passed: 0, blocked: 0, review_required: 0 };
    for (const s of rows) byVerdict[s.verdict] += 1;
    return { tenantId: a.tenantId,
      scannerBound: this.scannerBound, scannerMode: this.scannerMode,
      dependencyVulnerabilityCheck: false,
      scans: rows.length, byVerdict,
      appeals: this.appeals.filter((ap) => ap.tenantId === a.tenantId).length,
      appealsPending: this.appeals.filter((ap) => ap.tenantId === a.tenantId
        && ap.status === "pending").length,
      auditChain: false, customers: 0, revenue: 0, pilot: 0 };
  }
}

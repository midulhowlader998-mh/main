// ধাপ ৯৭১–৯৭৫ ছাঁচ যাচাই মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও অনুমতির
// নিয়মই চুক্তি। মূল নীতি: যাচাই পাস ও মানব অনুমোদন ছাড়া ছাঁচ
// বাজার-যোগ্য নয়; scan/যাচাই পোর্ট অসংযুক্ত, ব্যর্থ বা চুক্তি-
// ভাঙা হলে ফল সৎভাবে unverified — কখনো পাস নয়। অন্যের নকশা
// হুবহু নকল করা ছাঁচ যাচাইয়েই আটকায়, আর জমাদাতা নিজের ছাঁচের
// সিদ্ধান্ত নিজে দিতে পারেন না। ঘোষিত অনুমতির বাইরে ক্ষমতা বা
// বাইরের হোস্ট ধরা পড়লে ফল ব্যর্থ; প্রতিবেদনে প্রতিটি সমস্যার
// জায়গা ও বাংলা+ইংরেজি কারণ থাকে, যাতে সংশোধন সম্ভব হয়।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

// ভূমিকা ভাড়াটে-সদস্যপদ থেকে (member/tenant_admin/
// readonly_member); কর্মী ভূমিকা (ops_observer/super_admin) শুধু
// staffGrant === true বাঁধা থাকলেই কার্যকর, নইলে denied।
// ডেভেলপার জমা দেন ও যাচাই চালান, কর্মী সিদ্ধান্ত দেন — কর্মীরা
// জমা দেন না, যাতে নিজের কাজ নিজে যাচাই না হয়।
export const VERIFICATION_ROLES = Object.freeze([
  "member", "tenant_admin", "readonly_member",
  "ops_observer", "super_admin",
]);
export const STAFF_ROLES = Object.freeze(["ops_observer", "super_admin"]);
export const SUBMISSION_STATES = Object.freeze([
  "submitted", "unverified", "validation_failed", "awaiting_review",
  "approved", "rejected", "withdrawn", "revoked",
]);
export const RUN_RESULTS = Object.freeze(["passed", "failed", "unverified"]);
export const DESIGN_ORIGINS = Object.freeze([
  "own_original", "copied_exact", "clone_of_other",
]);
export const LICENCE_TYPES = Object.freeze([
  "own_original", "licensed", "public_domain",
]);
export const FILE_KINDS = Object.freeze([
  "manifest", "template", "style", "script", "image", "icon",
  "font", "data", "other",
]);
export const ALLOWED_PERMISSIONS = Object.freeze([
  "read_site_content", "write_site_content", "read_media",
  "write_media", "read_site_settings", "write_site_settings",
  "read_aggregate_analytics", "network_external",
]);
// ছাঁচের জন্য নিষিদ্ধ ক্ষমতা: ঘোষণা করলেও যাচাই পাস হয় না।
export const PROHIBITED_PERMISSIONS = Object.freeze([
  "execute_arbitrary_code", "read_secrets", "read_customer_data",
  "send_messages", "modify_billing", "impersonate_users",
]);
export const SCAN_CHECKS = Object.freeze([
  "structure", "permissions", "codeSafety", "externalConnections",
  "mobileLayout", "performance", "originality",
]);
const CHECK_FINDING = Object.freeze({
  structure: "structure_invalid",
  permissions: "permission_undeclared",
  codeSafety: "unsafe_code",
  externalConnections: "external_connection_undeclared",
  mobileLayout: "mobile_layout_broken",
  performance: "performance_budget_exceeded",
  originality: "copied_design_suspected",
});
// প্রতিটি পাওয়ার বাংলা ও ইংরেজি কারণ; scanner-এর নিজের লেখা
// বার্তা দেখানো হয় না, কোড থেকেই বার্তা বানানো হয়।
export const FINDING_TEXT = Object.freeze({
  manifest_missing: { bn: "প্যাকেজে ঘোষণা (manifest) ফাইল নেই।", en: "The package has no manifest file." },
  entry_missing: { bn: "ঘোষিত প্রবেশ ফাইল প্যাকেজে নেই।", en: "The declared entry file is not in the package." },
  hidden_file: { bn: "প্যাকেজে লুকানো ফাইল আছে; সব ফাইল ঘোষণায় থাকতে হবে।", en: "The package contains a hidden file; every file must be declared." },
  duplicate_file: { bn: "একই ফাইল-পথ একাধিকবার আছে।", en: "The same file path appears more than once." },
  file_too_large: { bn: "কোনো ফাইল অনুমোদিত আকারের চেয়ে বড়।", en: "A file exceeds the allowed size." },
  package_too_large: { bn: "পুরো প্যাকেজ অনুমোদিত আকারের চেয়ে বড়।", en: "The whole package exceeds the allowed size." },
  too_many_files: { bn: "প্যাকেজে ফাইলের সংখ্যা সীমার বেশি।", en: "The package contains too many files." },
  permission_undeclared: { bn: "ঘোষণায় নেই এমন ক্ষমতা ছাঁচ ব্যবহার করে।", en: "The template uses a capability that was not declared." },
  permission_prohibited: { bn: "ছাঁচের জন্য নিষিদ্ধ ক্ষমতা চাওয়া বা ব্যবহার করা হয়েছে।", en: "A capability prohibited for templates was requested or used." },
  permission_unused: { bn: "ঘোষিত অনুমতি ছাঁচ ব্যবহার করে না; ঘোষণা ছোট করুন।", en: "A declared permission is not used; narrow the declaration." },
  external_permission_missing: { bn: "বাইরের হোস্ট ঘোষণা থাকলেও বাইরের সংযোগের অনুমতি ঘোষণা হয়নি।", en: "External hosts are declared but the external-connection permission is not." },
  external_connection_undeclared: { bn: "ঘোষণায় নেই এমন বাইরের হোস্টে সংযোগ ধরা পড়েছে।", en: "A connection to an undeclared external host was detected." },
  mobile_not_responsive: { bn: "ছাঁচ মোবাইলে সাড়া দেওয়ার (responsive) ঘোষণা দেয়নি।", en: "The template does not declare responsive mobile behaviour." },
  touch_target_too_small: { bn: "স্পর্শ-লক্ষ্য মোবাইলের জন্য খুব ছোট।", en: "Touch targets are too small for mobile use." },
  mobile_breakpoint_missing: { bn: "মোবাইল প্রস্থের breakpoint ঘোষণা নেই।", en: "No mobile-width breakpoint is declared." },
  mobile_layout_broken: { bn: "মোবাইলে ছাঁচের সাজানো ভেঙে যায়।", en: "The template layout breaks on mobile." },
  copied_design: { bn: "অন্যের নকশা হুবহু নকল করা ছাঁচ পাস হতে পারে না।", en: "A template copied exactly from another design cannot pass." },
  copied_design_suspected: { bn: "মৌলিকত্ব যাচাইয়ে অন্যের নকশার সঙ্গে মিল ধরা পড়েছে।", en: "Originality checking found a match with another design." },
  originality_not_declared: { bn: "নিজস্ব কাজের ঘোষণা দেওয়া হয়নি।", en: "No original-work declaration was given." },
  unsafe_code: { bn: "ক্ষতিকর বা অনিরাপদ কোড ধরা পড়েছে।", en: "Harmful or unsafe code was detected." },
  structure_invalid: { bn: "প্যাকেজের কাঠামো নিয়ম মানে না।", en: "The package structure does not follow the rules." },
  performance_budget_exceeded: { bn: "ছাঁচ কর্মক্ষমতার সীমা ছাড়িয়ে যায়।", en: "The template exceeds the performance budget." },
  package_changed: { bn: "যাচাই চলাকালে প্যাকেজ বদলে গেছে; আবার যাচাই চালান।", en: "The package changed during verification; run verification again." },
});
const FINDING_CODES = Object.freeze(Object.keys(FINDING_TEXT));

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "developerId", "developer_id", "reviewerId", "role", "staffGrant",
  "isAdmin", "superAdmin", "status", "state", "result", "verified",
  "passed", "approved", "marketplaceEligible", "eligible",
  "scanBound", "scannerId", "findings", "detectedPermissions",
  "auditChain", "writesEnabled", "killSwitch", "onBehalfOf",
  "submissionId", "runNo", "manifestHash", "supersededBySubmissionId"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/;
const SLOT_RE = /^[a-z][a-z0-9_]{0,63}$/;
const HASH_RE = /^[a-f0-9]{64}$/;
const VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;
const HOST_RE = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;
const PATH_RE = /^[A-Za-z0-9._/-]{1,240}$/;
const UNSAFE_TEXT_RE = new RegExp([
  "<[^>]*>", "|\\bon[a-z]+\\s*=", "|\\b(href|src|action)\\s*=",
  "|javascript\\s*:", "|vbscript\\s*:", "|data\\s*:\\s*text/html",
  "|https?\\s*:", "|//[A-Za-z0-9]", "|\\bwww\\.[A-Za-z0-9]",
  "|@import\\b", "|url\\s*\\(", "|<!--", "|<!DOCTYPE", "|<\\?",
].join(""), "i");
const SECRET_VALUE_RE =
  /(password\s*[:=]|passwd\s*[:=]|api[_-]?key\s*[:=]|bearer\s+[A-Za-z0-9]|private[_-]?key|-----BEGIN|token\s*[:=])/i;
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max
  && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(v);
const isSafeText = (v, min, max) =>
  isText(v, min, max) && !UNSAFE_TEXT_RE.test(v)
  && !SECRET_VALUE_RE.test(v);
const digest = (v) => createHash("sha256")
  .update(typeof v === "string" ? v : JSON.stringify(v)).digest("hex");
const clone = (v) => structuredClone(v);
const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const finding = (code, path = null, severity = "blocking") => ({
  code, severity, path, messages: { ...FINDING_TEXT[code] },
});
const dedupeFindings = (list) => {
  const seen = new Set(); const out = [];
  for (const f of list) {
    const k = `${f.code}\0${f.path ?? ""}\0${f.severity}`;
    if (!seen.has(k)) { seen.add(k); out.push(f); }
  }
  return out;
};

export class TemplateVerificationService {
  // পোর্ট চুক্তি (হোস্ট বাঁধবে; অসংযুক্ত = সৎ unverified):
  // scanPort: async ({submissionId, tenantId, developerId,
  //   packageFileId, packageHash, manifestHash, files,
  //   declaredPermissions, designOrigin, originalDesign}) =>
  //   {packageHash, manifestHash, scannerId, scannerVersion,
  //    checks: {structure, permissions, codeSafety,
  //      externalConnections, mobileLayout, performance,
  //      originality}, detectedPermissions, externalHosts,
  //    findings: [{code, severity, path}]}
  // উত্তর চুক্তি না মানলে বা হ্যাশ না মিললে ফল unverified।
  constructor({ writesEnabled = true, killSwitch = null,
    scanPort = null, portTimeoutMs = 30000,
    maxSubmissionsPerTenant = 500, maxFiles = 500,
    maxPackageBytes = 25 * 1024 * 1024,
    maxFileBytes = 10 * 1024 * 1024, maxPermissions = 20,
    maxAssets = 50, maxRunsPerSubmission = 100,
    maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.scanPort = scanPort;
    this.portTimeoutMs = portTimeoutMs;
    this.maxSubmissionsPerTenant = maxSubmissionsPerTenant;
    this.maxFiles = maxFiles;
    this.maxPackageBytes = maxPackageBytes;
    this.maxFileBytes = maxFileBytes;
    this.maxPermissions = maxPermissions;
    this.maxAssets = maxAssets;
    this.maxRunsPerSubmission = maxRunsPerSubmission;
    this.maxAuditRows = maxAuditRows;
    this.submissions = new Map();
    this.byRequestKey = new Map();
    this.audit = []; this.auditDropped = 0; this.seq = 0;
    this.submissionSeq = 0;
  }
  scanBound() { return typeof this.scanPort === "function"; }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !VERIFICATION_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    return actor;
  }
  #isStaff(actor) {
    return STAFF_ROLES.includes(actor.role)
      && actor.staffGrant === true;
  }
  #staff(actor, ...roles) {
    this.#actor(actor);
    if (!this.#isStaff(actor) || !roles.includes(actor.role))
      fail("FORBIDDEN", 403);
  }
  #body(body, allowed) {
    if (!isObj(body)) fail("VALIDATION");
    for (const f of Object.keys(body))
      if (FORBIDDEN_BODY.includes(f) || !allowed.includes(f))
        fail("FORBIDDEN_FIELD");
    return body;
  }
  #frozen() {
    if (!this.writesEnabled) return true;
    if (this.killSwitch) {
      try {
        return this.killSwitch.isEnabled("template_verification")
          === false;
      } catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  #audit(actor, action, targetId, outcome = "ok") {
    // অডিটে ঘোষণা, যুক্তি, অনুমতিপত্রের নোট, ফাইল-তালিকা বা
    // হ্যাশ থাকে না।
    this.audit.push({ seq: ++this.seq, tenantId: actor.tenantId,
      actorId: actor.actorId, role: actor.role, action, targetId,
      outcome });
    if (this.audit.length > this.maxAuditRows) {
      const removed = this.audit.length - this.maxAuditRows;
      this.audit.splice(0, removed); this.auditDropped += removed;
    }
  }
  async #callPort(fn, arg) {
    let timer;
    try {
      return await Promise.race([
        Promise.resolve().then(() => fn(arg)),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("timeout")),
            this.portTimeoutMs);
        }),
      ]);
    } finally { clearTimeout(timer); }
  }

  // ---- দৃশ্যমানতা: নিজের জমা, নিজ ভাড়াটের অ্যাডমিন, grant-বাঁধা
  // কর্মী। অন্য সবার কাছে সব পথে NOT_FOUND। ----
  #visible(actor, rec) {
    if (!rec) return false;
    if (this.#isStaff(actor)) return true;
    if (rec.tenantId !== actor.tenantId) return false;
    if (actor.role === "tenant_admin") return true;
    return actor.role === "member"
      && rec.developerId === actor.actorId;
  }
  #submission(actor, submissionId) {
    const rec = typeof submissionId === "string"
      ? this.submissions.get(submissionId) : undefined;
    if (!this.#visible(actor, rec)) fail("NOT_FOUND", 404);
    return rec;
  }
  #manageable(actor, rec) {
    return rec.tenantId === actor.tenantId
      && (actor.role === "tenant_admin"
        || (actor.role === "member"
          && rec.developerId === actor.actorId));
  }
  #latestRun(rec) { return rec.runs[rec.runs.length - 1] ?? null; }
  #summary(actor, rec) {
    const run = this.#latestRun(rec);
    return {
      submissionId: rec.submissionId, name: rec.name,
      versionLabel: rec.versionLabel, status: rec.status,
      verificationState: run ? run.result : "not_run",
      // বাজার-যোগ্যতা কেবল অনুমোদনের পর; তালিকাভুক্তি এই
      // মডিউলের কাজ নয়।
      marketplaceEligible: rec.status === "approved",
      ownSubmission: rec.tenantId === actor.tenantId
        && rec.developerId === actor.actorId,
      runCount: rec.runs.length,
      blockingFindingCount: run
        ? run.findings.filter((f) => f.severity === "blocking").length
        : 0,
      supersedesSubmissionId: rec.supersedesSubmissionId,
      supersededBySubmissionId: rec.supersededBySubmissionId,
      scanBound: this.scanBound(),
      revision: rec.revision, auditChain: false,
    };
  }
  #report(actor, rec) {
    const run = this.#latestRun(rec);
    const totalSizeBytes = rec.manifest.files
      .reduce((n, f) => n + f.sizeBytes, 0);
    return {
      ...this.#summary(actor, rec),
      packageFileId: rec.packageFileId,
      packageHash: rec.packageHash, manifestHash: rec.manifestHash,
      designOrigin: rec.designOrigin,
      originalDesign: rec.originalDesign,
      declaredPermissions: clone(rec.declaredPermissions),
      detectedPermissions: run ? run.detectedPermissions : null,
      declaredExternalHosts: [...rec.manifest.externalHosts],
      detectedExternalHosts: run ? run.detectedExternalHosts : null,
      manifest: {
        entryFile: rec.manifest.entryFile,
        fileCount: rec.manifest.files.length, totalSizeBytes,
        capabilities: [...rec.manifest.capabilities],
        mobile: clone(rec.manifest.mobile),
        files: rec.manifest.files.map((f) => ({
          path: f.path, kind: f.kind, sizeBytes: f.sizeBytes })),
      },
      assets: rec.assets.map((a) => ({ assetKey: a.assetKey,
        kind: a.kind, licence: a.licence })),
      runs: clone(rec.runs),
      latestRun: run ? clone(run) : null,
      decisions: rec.decisions.map((d) => ({
        decision: d.decision, note: d.note })),
      canResubmit: ["validation_failed", "rejected", "unverified",
        "withdrawn"].includes(rec.status) && this.#manageable(actor, rec),
    };
  }

  // ---- জমা: প্যাকেজ ও ঘোষণা; কোড বা বাইরের লিংক দেহে নয় ----
  #validateManifest(manifest) {
    if (!isObj(manifest)) fail("VALIDATION");
    for (const f of Object.keys(manifest))
      if (!["entryFile", "files", "capabilities", "externalHosts",
        "mobile"].includes(f)) fail("FORBIDDEN_FIELD");
    const { entryFile, files, capabilities, externalHosts, mobile }
      = manifest;
    if (typeof entryFile !== "string" || !PATH_RE.test(entryFile)
      || entryFile.startsWith("/") || entryFile.includes(".."))
      fail("VALIDATION");
    if (!Array.isArray(files) || files.length === 0
      || files.length > 1000) fail("VALIDATION");
    const cleanFiles = files.map((f) => {
      if (!isObj(f)) fail("VALIDATION");
      for (const k of Object.keys(f))
        if (!["path", "kind", "sizeBytes", "contentHash"].includes(k))
          fail("FORBIDDEN_FIELD");
      const segments = typeof f.path === "string"
        ? f.path.split("/") : [];
      if (!PATH_RE.test(f.path ?? "") || f.path.startsWith("/")
        || segments.some((s) => s === "" || s === "." || s === ".."))
        fail("VALIDATION");
      if (!FILE_KINDS.includes(f.kind)) fail("VALIDATION");
      if (!Number.isInteger(f.sizeBytes) || f.sizeBytes < 0
        || f.sizeBytes > 50 * 1024 * 1024) fail("VALIDATION");
      if (!HASH_RE.test(f.contentHash ?? "")) fail("VALIDATION");
      return { path: f.path, kind: f.kind, sizeBytes: f.sizeBytes,
        contentHash: f.contentHash };
    });
    const permissionKeys = [...ALLOWED_PERMISSIONS,
      ...PROHIBITED_PERMISSIONS];
    if (!Array.isArray(capabilities)
      || capabilities.length > this.maxPermissions
      || capabilities.some((c) => !permissionKeys.includes(c))
      || new Set(capabilities).size !== capabilities.length)
      fail("VALIDATION");
    if (!Array.isArray(externalHosts) || externalHosts.length > 20
      || externalHosts.some((h) => typeof h !== "string"
        || !HOST_RE.test(h))
      || new Set(externalHosts).size !== externalHosts.length)
      fail("VALIDATION");
    if (!isObj(mobile)) fail("VALIDATION");
    for (const f of Object.keys(mobile))
      if (!["responsive", "minTouchTargetPx", "breakpoints"]
        .includes(f)) fail("FORBIDDEN_FIELD");
    if (typeof mobile.responsive !== "boolean"
      || !Number.isInteger(mobile.minTouchTargetPx)
      || mobile.minTouchTargetPx < 0 || mobile.minTouchTargetPx > 200
      || !Array.isArray(mobile.breakpoints)
      || mobile.breakpoints.length > 12
      || mobile.breakpoints.some((b) => !Number.isInteger(b)
        || b < 240 || b > 3840)
      || new Set(mobile.breakpoints).size
        !== mobile.breakpoints.length) fail("VALIDATION");
    return { entryFile, files: cleanFiles,
      capabilities: [...capabilities],
      externalHosts: [...externalHosts],
      mobile: { responsive: mobile.responsive,
        minTouchTargetPx: mobile.minTouchTargetPx,
        breakpoints: [...mobile.breakpoints] } };
  }
  #validateDeclaredPermissions(list) {
    if (!Array.isArray(list) || list.length > this.maxPermissions)
      fail("VALIDATION");
    const permissionKeys = [...ALLOWED_PERMISSIONS,
      ...PROHIBITED_PERMISSIONS];
    const seen = new Set();
    return list.map((p) => {
      if (!isObj(p)) fail("VALIDATION");
      for (const k of Object.keys(p))
        if (!["permissionKey", "justification"].includes(k))
          fail("FORBIDDEN_FIELD");
      if (!permissionKeys.includes(p.permissionKey)
        || seen.has(p.permissionKey)) fail("VALIDATION");
      seen.add(p.permissionKey);
      if (!isSafeText(p.justification, 3, 1000)) fail("VALIDATION");
      return { permissionKey: p.permissionKey,
        justification: p.justification.trim() };
    });
  }
  #validateAssets(assets) {
    if (assets === undefined) return [];
    if (!Array.isArray(assets) || assets.length > this.maxAssets)
      fail("VALIDATION");
    const seen = new Set();
    return assets.map((a) => {
      if (!isObj(a)) fail("VALIDATION");
      for (const k of Object.keys(a))
        if (!["assetKey", "kind", "licence", "licenceNote",
          "contentHash"].includes(k)) fail("FORBIDDEN_FIELD");
      if (!SLOT_RE.test(a.assetKey ?? "") || seen.has(a.assetKey))
        fail("VALIDATION");
      seen.add(a.assetKey);
      if (!["image", "icon", "font"].includes(a.kind))
        fail("VALIDATION");
      if (!LICENCE_TYPES.includes(a.licence))
        fail("LICENCE_REQUIRED");
      if (a.licence === "licensed"
        && !isSafeText(a.licenceNote, 3, 1000))
        fail("LICENCE_REQUIRED");
      if (a.licenceNote !== undefined
        && !isSafeText(a.licenceNote, 0, 1000)) fail("VALIDATION");
      if (!HASH_RE.test(a.contentHash ?? "")) fail("VALIDATION");
      return { assetKey: a.assetKey, kind: a.kind,
        licence: a.licence,
        licenceNote: (a.licenceNote ?? "").trim(),
        contentHash: a.contentHash };
    });
  }
  submit(actor, body = {}) {
    this.#actor(actor);
    this.#body(body, ["name", "versionLabel", "packageFileId",
      "packageHash", "manifest", "declaredPermissions",
      "designOrigin", "originalDesign", "assets",
      "supersedesSubmissionId", "clientRequestKey"]);
    this.#writable();
    // কর্মী ও শুধু-পড়া সদস্য জমা দেন না।
    if (STAFF_ROLES.includes(actor.role)
      || actor.role === "readonly_member") fail("FORBIDDEN", 403);
    if (!isSafeText(body.name, 1, 200)) fail("VALIDATION");
    if (!VERSION_RE.test(body.versionLabel ?? "")) fail("VALIDATION");
    if (!ID_RE.test(body.packageFileId ?? "")) fail("VALIDATION");
    if (!HASH_RE.test(body.packageHash ?? "")) fail("VALIDATION");
    if (!KEY_RE.test(body.clientRequestKey ?? "")) fail("VALIDATION");
    if (!DESIGN_ORIGINS.includes(body.designOrigin))
      fail("VALIDATION");
    if (typeof body.originalDesign !== "boolean") fail("VALIDATION");
    const manifest = this.#validateManifest(body.manifest);
    const declaredPermissions =
      this.#validateDeclaredPermissions(body.declaredPermissions);
    const assets = this.#validateAssets(body.assets);
    const manifestHash = digest({ manifest, declaredPermissions,
      designOrigin: body.designOrigin,
      originalDesign: body.originalDesign,
      assets: assets.map((a) => a.contentHash) });
    const payloadHash = digest({ name: body.name.trim(),
      versionLabel: body.versionLabel,
      packageFileId: body.packageFileId,
      packageHash: body.packageHash, manifestHash,
      supersedesSubmissionId: body.supersedesSubmissionId ?? null });
    const keyId = `${actor.tenantId}\0${actor.actorId}\0`
      + body.clientRequestKey;
    const priorId = this.byRequestKey.get(keyId);
    if (priorId) {
      const prior = this.submissions.get(priorId);
      if (prior.payloadHash !== payloadHash)
        fail("SUBMISSION_CONFLICT", 409);
      return { ...this.#report(actor, prior), alreadySubmitted: true };
    }
    const nameKey = body.name.trim().toLowerCase();
    // একই নাম-সংস্করণ বারবার জমা: হুবহু একই হলে বিদ্যমানটাই,
    // ভিন্ন প্যাকেজ হলে সংঘর্ষ — সংশোধনে নতুন সংস্করণ লাগবে।
    const sameVersion = [...this.submissions.values()].find(
      (s) => s.tenantId === actor.tenantId && s.nameKey === nameKey
        && s.versionLabel === body.versionLabel);
    if (sameVersion) {
      if (!this.#visible(actor, sameVersion))
        fail("NOT_FOUND", 404);
      if (sameVersion.packageHash === body.packageHash
        && sameVersion.manifestHash === manifestHash)
        return { ...this.#report(actor, sameVersion),
          alreadySubmitted: true };
      fail("VERSION_CONFLICT", 409);
    }
    let supersedes = null;
    if (body.supersedesSubmissionId !== undefined
      && body.supersedesSubmissionId !== null) {
      supersedes = this.#submission(actor,
        body.supersedesSubmissionId);
      if (!this.#manageable(actor, supersedes))
        fail("NOT_FOUND", 404);
      if (supersedes.validating
        || supersedes.nameKey !== nameKey
        || supersedes.versionLabel === body.versionLabel
        || !["validation_failed", "rejected", "unverified",
          "withdrawn"].includes(supersedes.status))
        fail("INVALID_STATE", 409);
    }
    const own = [...this.submissions.values()]
      .filter((s) => s.tenantId === actor.tenantId);
    if (own.length >= this.maxSubmissionsPerTenant)
      fail("LIMIT_REACHED", 409);
    const rec = {
      submissionId: `tvsub-${++this.submissionSeq}`,
      tenantId: actor.tenantId, developerId: actor.actorId,
      name: body.name.trim(), nameKey,
      versionLabel: body.versionLabel,
      packageFileId: body.packageFileId,
      packageHash: body.packageHash, manifestHash, manifest,
      declaredPermissions, designOrigin: body.designOrigin,
      originalDesign: body.originalDesign, assets,
      supersedesSubmissionId: supersedes?.submissionId ?? null,
      supersededBySubmissionId: null,
      status: "submitted", runs: [], decisions: [],
      clientRequestKey: body.clientRequestKey, payloadHash,
      validating: false, revision: 1,
    };
    this.submissions.set(rec.submissionId, rec);
    this.byRequestKey.set(keyId, rec.submissionId);
    if (supersedes) {
      supersedes.supersededBySubmissionId = rec.submissionId;
      supersedes.revision++;
    }
    this.#audit(actor, "template_verification.submitted",
      rec.submissionId);
    return { ...this.#report(actor, rec), alreadySubmitted: false };
  }
  listSubmissions(actor) {
    this.#actor(actor);
    const list = [...this.submissions.values()]
      .filter((s) => this.#visible(actor, s))
      .sort((a, b) => a.submissionId.localeCompare(b.submissionId,
        undefined, { numeric: true }))
      .map((s) => this.#summary(actor, s));
    return { submissions: list, total: list.length,
      scanBound: this.scanBound(), auditChain: false };
  }
  getReport(actor, submissionId) {
    this.#actor(actor);
    return this.#report(actor, this.#submission(actor, submissionId));
  }

  // ---- স্থানীয় যাচাই: পোর্ট ছাড়াই প্রমাণিত ত্রুটি ----
  #localFindings(rec) {
    const out = [];
    const files = rec.manifest.files;
    const paths = files.map((f) => f.path);
    if (!files.some((f) => f.kind === "manifest"))
      out.push(finding("manifest_missing"));
    if (!paths.includes(rec.manifest.entryFile))
      out.push(finding("entry_missing", rec.manifest.entryFile));
    const seen = new Set();
    for (const f of files) {
      if (seen.has(f.path)) out.push(finding("duplicate_file", f.path));
      seen.add(f.path);
      if (f.path.split("/").some((s) => s.startsWith(".")
        && s.length > 1)) out.push(finding("hidden_file", f.path));
      if (f.sizeBytes > this.maxFileBytes)
        out.push(finding("file_too_large", f.path));
    }
    if (files.length > this.maxFiles)
      out.push(finding("too_many_files"));
    if (files.reduce((n, f) => n + f.sizeBytes, 0)
      > this.maxPackageBytes) out.push(finding("package_too_large"));
    // অন্যের নকশা কপি: ঘোষণাতেই ধরা পড়লে যাচাই ব্যর্থ।
    if (rec.designOrigin !== "own_original")
      out.push(finding("copied_design"));
    if (rec.originalDesign !== true)
      out.push(finding("originality_not_declared"));
    const declared = new Set(rec.declaredPermissions
      .map((p) => p.permissionKey));
    for (const key of declared)
      if (PROHIBITED_PERMISSIONS.includes(key))
        out.push(finding("permission_prohibited"));
    for (const key of rec.manifest.capabilities) {
      if (PROHIBITED_PERMISSIONS.includes(key))
        out.push(finding("permission_prohibited"));
      else if (!declared.has(key))
        out.push(finding("permission_undeclared"));
    }
    if (rec.manifest.externalHosts.length > 0
      && !declared.has("network_external"))
      out.push(finding("external_permission_missing"));
    const mobile = rec.manifest.mobile;
    if (mobile.responsive !== true)
      out.push(finding("mobile_not_responsive"));
    if (mobile.minTouchTargetPx < 44)
      out.push(finding("touch_target_too_small"));
    if (!mobile.breakpoints.some((b) => b <= 480))
      out.push(finding("mobile_breakpoint_missing"));
    return dedupeFindings(out);
  }
  #scanFindings(rec, result) {
    // উত্তর চুক্তি যাচাই: অজানা কোড/পরীক্ষা বা ভাঙা আকার মানেই
    // unverified, পাস নয়। null ফেরত দিলে চুক্তি ভাঙা।
    if (!isObj(result)) return null;
    if (result.packageHash !== rec.packageHash
      || result.manifestHash !== rec.manifestHash) return "changed";
    if (!ID_RE.test(result.scannerId ?? "")
      || !isSafeText(result.scannerVersion, 1, 64)) return null;
    if (!isObj(result.checks)
      || Object.keys(result.checks).length !== SCAN_CHECKS.length
      || SCAN_CHECKS.some((c) => typeof result.checks[c] !== "boolean"))
      return null;
    const permissionKeys = [...ALLOWED_PERMISSIONS,
      ...PROHIBITED_PERMISSIONS];
    if (!Array.isArray(result.detectedPermissions)
      || result.detectedPermissions.length > this.maxPermissions
      || result.detectedPermissions
        .some((p) => !permissionKeys.includes(p))
      || new Set(result.detectedPermissions).size
        !== result.detectedPermissions.length) return null;
    if (!Array.isArray(result.externalHosts)
      || result.externalHosts.length > 20
      || result.externalHosts.some((h) => typeof h !== "string"
        || !HOST_RE.test(h))
      || new Set(result.externalHosts).size
        !== result.externalHosts.length) return null;
    if (!Array.isArray(result.findings) || result.findings.length > 200)
      return null;
    const paths = new Set(rec.manifest.files.map((f) => f.path));
    const out = [];
    for (const f of result.findings) {
      if (!isObj(f) || !FINDING_CODES.includes(f.code)
        || !["blocking", "warning"].includes(f.severity)
        || !(f.path === null || f.path === undefined
          || paths.has(f.path))) return null;
      out.push(finding(f.code, f.path ?? null, f.severity));
    }
    for (const check of SCAN_CHECKS)
      if (result.checks[check] !== true)
        out.push(finding(CHECK_FINDING[check]));
    const declared = new Set(rec.declaredPermissions
      .map((p) => p.permissionKey));
    for (const key of result.detectedPermissions) {
      if (PROHIBITED_PERMISSIONS.includes(key))
        out.push(finding("permission_prohibited"));
      else if (!declared.has(key))
        out.push(finding("permission_undeclared"));
    }
    for (const key of declared)
      if (!result.detectedPermissions.includes(key)
        && !PROHIBITED_PERMISSIONS.includes(key))
        out.push(finding("permission_unused", null, "warning"));
    const declaredHosts = new Set(rec.manifest.externalHosts);
    for (const host of result.externalHosts)
      if (!declaredHosts.has(host))
        out.push(finding("external_connection_undeclared"));
    return dedupeFindings(out);
  }
  #recordRun(actor, rec, run, status) {
    rec.runs.push(run);
    if (status) rec.status = status;
    rec.revision++;
    this.#audit(actor, "template_verification.validated",
      rec.submissionId,
      run.result === "passed" ? "ok"
        : run.result === "failed" ? "failed" : "pending");
    return this.#report(actor, rec);
  }
  async validateSubmission(actor, submissionId, body = {}) {
    this.#actor(actor);
    this.#body(body, ["expectedRevision"]);
    this.#writable();
    const rec = this.#submission(actor, submissionId);
    if (STAFF_ROLES.includes(actor.role)
      || actor.role === "readonly_member") fail("FORBIDDEN", 403);
    if (!this.#manageable(actor, rec)) fail("NOT_FOUND", 404);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    if (rec.validating
      || !["submitted", "unverified", "validation_failed",
        "awaiting_review"].includes(rec.status))
      fail("INVALID_STATE", 409);
    if (rec.runs.length >= this.maxRunsPerSubmission)
      fail("LIMIT_REACHED", 409);
    const runNo = rec.runs.length + 1;
    const base = { runNo, packageHash: rec.packageHash,
      manifestHash: rec.manifestHash, scannerId: null,
      scannerVersion: null, checks: null,
      detectedPermissions: null, detectedExternalHosts: null,
      pendingReason: null };
    const local = this.#localFindings(rec);
    if (local.some((f) => f.severity === "blocking"))
      return this.#recordRun(actor, rec,
        { ...base, result: "failed", findings: local },
        "validation_failed");
    if (!this.scanBound())
      // সৎ unverified: পোর্ট অসংযুক্ত হলে পাসের দাবি নয়।
      return this.#recordRun(actor, rec,
        { ...base, result: "unverified", findings: local,
          pendingReason: "scan_unbound" }, "unverified");
    const startRevision = rec.revision;
    rec.validating = true;
    let result;
    try {
      result = await this.#callPort(this.scanPort, {
        submissionId: rec.submissionId, tenantId: rec.tenantId,
        developerId: rec.developerId,
        packageFileId: rec.packageFileId,
        packageHash: rec.packageHash,
        manifestHash: rec.manifestHash,
        files: clone(rec.manifest.files),
        declaredPermissions: rec.declaredPermissions
          .map((p) => p.permissionKey),
        declaredExternalHosts: [...rec.manifest.externalHosts],
        designOrigin: rec.designOrigin,
        originalDesign: rec.originalDesign,
      });
    } catch { result = undefined; }
    rec.validating = false;
    const changed = rec.revision !== startRevision;
    const scanned = changed ? "changed"
      : this.#scanFindings(rec, result);
    if (scanned === "changed" || scanned === null) {
      const pendingReason = scanned === "changed"
        ? "package_changed" : "scan_contract_invalid";
      const findings = scanned === "changed"
        ? dedupeFindings([...local, finding("package_changed")])
        : local;
      // যাচাই চলাকালে withdraw হয়ে থাকলে সেই অবস্থাই থাকে।
      const status = ["submitted", "unverified",
        "validation_failed", "awaiting_review"].includes(rec.status)
        ? "unverified" : null;
      return this.#recordRun(actor, rec,
        { ...base, result: "unverified", findings, pendingReason },
        status);
    }
    const findings = dedupeFindings([...local, ...scanned]);
    const failed = findings.some((f) => f.severity === "blocking");
    return this.#recordRun(actor, rec, {
      ...base, result: failed ? "failed" : "passed", findings,
      scannerId: result.scannerId,
      scannerVersion: result.scannerVersion,
      checks: { ...result.checks },
      detectedPermissions: [...result.detectedPermissions],
      detectedExternalHosts: [...result.externalHosts],
    }, failed ? "validation_failed" : "awaiting_review");
  }

  // ---- মানব সিদ্ধান্ত: নিজের কাজ নিজে নয়, পাস ছাড়া অনুমোদন নয় ----
  decide(actor, submissionId, body = {}) {
    this.#staff(actor, "ops_observer", "super_admin");
    this.#body(body, ["decision", "note", "checks",
      "expectedRevision"]);
    const rec = this.#submission(actor, submissionId);
    if (rec.developerId === actor.actorId)
      fail("SELF_REVIEW_FORBIDDEN", 403);
    if (rec.validating) fail("INVALID_STATE", 409);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    if (!["approve", "reject"].includes(body.decision))
      fail("VALIDATION");
    if (["approved", "rejected", "withdrawn", "revoked"]
      .includes(rec.status)) fail("INVALID_STATE", 409);
    if (body.decision === "reject") {
      // প্রত্যাখ্যান নিরাপত্তার কাজ: কিল-সুইচেও চলবে।
      if (!isSafeText(body.note, 3, 1000)) fail("REASON_REQUIRED");
      rec.decisions.push({ decision: "reject",
        note: body.note.trim(), decidedBy: actor.actorId,
        checks: null });
      rec.status = "rejected"; rec.revision++;
      this.#audit(actor, "template_verification.rejected",
        rec.submissionId);
      return this.#report(actor, rec);
    }
    this.#writable();
    if (!this.scanBound()) fail("SCAN_UNBOUND", 503);
    const run = this.#latestRun(rec);
    if (rec.status !== "awaiting_review" || !run
      || run.result !== "passed"
      || run.packageHash !== rec.packageHash
      || run.manifestHash !== rec.manifestHash)
      fail("VALIDATION_NOT_PASSED", 409);
    const checks = body.checks;
    if (!isObj(checks)
      || Object.keys(checks).some((k) => !["originalityChecked",
        "licenceChecked", "securityChecked", "mobileChecked"]
        .includes(k))
      || checks.originalityChecked !== true
      || checks.licenceChecked !== true
      || checks.securityChecked !== true
      || checks.mobileChecked !== true)
      fail("REVIEW_CHECKS_REQUIRED");
    if (body.note !== undefined && !isSafeText(body.note, 0, 1000))
      fail("VALIDATION");
    rec.decisions.push({ decision: "approve",
      note: (body.note ?? "").trim(), decidedBy: actor.actorId,
      checks: { originalityChecked: true, licenceChecked: true,
        securityChecked: true, mobileChecked: true } });
    rec.status = "approved"; rec.revision++;
    this.#audit(actor, "template_verification.approved",
      rec.submissionId);
    return this.#report(actor, rec);
  }
  withdraw(actor, submissionId, body = {}) {
    this.#actor(actor);
    this.#body(body, ["reason", "expectedRevision"]);
    const rec = this.#submission(actor, submissionId);
    if (STAFF_ROLES.includes(actor.role)
      || actor.role === "readonly_member") fail("FORBIDDEN", 403);
    if (!this.#manageable(actor, rec)) fail("NOT_FOUND", 404);
    if (body.reason !== undefined
      && !isSafeText(body.reason, 0, 1000)) fail("VALIDATION");
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    if (rec.status === "withdrawn")
      return { ...this.#report(actor, rec), alreadyWithdrawn: true };
    if (!["submitted", "unverified", "validation_failed",
      "awaiting_review"].includes(rec.status))
      fail("INVALID_STATE", 409);
    // কিল-সুইচেও প্রত্যাহার চলবে; নথি ও প্রতিবেদন থাকে।
    rec.status = "withdrawn"; rec.revision++;
    this.#audit(actor, "template_verification.withdrawn",
      rec.submissionId);
    return { ...this.#report(actor, rec), alreadyWithdrawn: false };
  }
  revoke(actor, submissionId, body = {}) {
    this.#staff(actor, "super_admin");
    this.#body(body, ["reason", "expectedRevision"]);
    const rec = this.#submission(actor, submissionId);
    if (!isSafeText(body.reason, 3, 1000)) fail("REASON_REQUIRED");
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    if (rec.status === "revoked")
      return { ...this.#report(actor, rec), alreadyRevoked: true };
    if (rec.status !== "approved") fail("INVALID_STATE", 409);
    // কিল-সুইচেও অনুমোদন প্রত্যাহার চলবে; বাজার-যোগ্যতা ওঠে।
    rec.decisions.push({ decision: "revoke",
      note: body.reason.trim(), decidedBy: actor.actorId,
      checks: null });
    rec.status = "revoked"; rec.revision++;
    this.#audit(actor, "template_verification.revoked",
      rec.submissionId);
    return { ...this.#report(actor, rec), alreadyRevoked: false };
  }
  listReviewQueue(actor) {
    this.#staff(actor, "ops_observer", "super_admin");
    const queue = [...this.submissions.values()]
      .filter((s) => ["submitted", "unverified",
        "validation_failed", "awaiting_review"].includes(s.status))
      .sort((a, b) => a.submissionId.localeCompare(b.submissionId,
        undefined, { numeric: true }))
      .map((s) => this.#summary(actor, s));
    return { queue, total: queue.length,
      scanBound: this.scanBound(), auditChain: false };
  }
  screenData(actor, submissionId = null) {
    this.#actor(actor);
    const staff = this.#isStaff(actor);
    const submissions = staff ? []
      : this.listSubmissions(actor).submissions;
    const queue = staff ? this.listReviewQueue(actor).queue : [];
    const selected = submissionId
      ? this.getReport(actor, submissionId)
      : (submissions[0] || queue[0]
        ? this.getReport(actor,
          (submissions[0] ?? queue[0]).submissionId) : null);
    return { role: actor.role, actorId: actor.actorId, isStaff: staff,
      submissions, queue, selected,
      writesFrozen: this.#frozen(), scanBound: this.scanBound(),
      auditChain: false };
  }
  auditTrail(actor) {
    this.#staff(actor, "super_admin");
    // Merge audit (steps 966-990): staff audit rows are
    // filtered to the actor's own tenant, like every
    // other module — no cross-tenant audit leak.
    const entries = clone(this.audit)
      .filter((e) => e.tenantId === actor.tenantId);
    return { entries, total: entries.length,
      auditDropped: this.auditDropped, auditChain: false };
  }
  stats(actor) {
    this.#staff(actor, "ops_observer", "super_admin");
    // Own-tenant rows only (merge audit, steps 966-990):
    // another tenant's submissions never enter the counts.
    const own = [...this.submissions.values()]
      .filter((s) => s.tenantId === actor.tenantId);
    const byStatus = {};
    for (const s of SUBMISSION_STATES) byStatus[s] = 0;
    for (const s of own) byStatus[s.status]++;
    const byRunResult = {};
    for (const r of RUN_RESULTS) byRunResult[r] = 0;
    let runs = 0;
    for (const s of own)
      for (const r of s.runs) { byRunResult[r.result]++; runs++; }
    return {
      submissions: own.length, byStatus, runs,
      byRunResult,
      reviewQueue: own
        .filter((s) => ["submitted", "unverified",
          "validation_failed", "awaiting_review"]
          .includes(s.status)).length,
      marketplaceEligible: own
        .filter((s) => s.status === "approved").length,
      scanBound: this.scanBound(), writesFrozen: this.#frozen(),
      auditChain: false, customers: 0, revenue: 0, pilot: 0,
    };
  }
}

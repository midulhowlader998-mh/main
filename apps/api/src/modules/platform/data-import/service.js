// ধাপ ৮৪১–৮৪৫ আমদানি মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও অনুমতির
// নিয়মই চুক্তি। মূল নীতি: বাইরের ফাইল যাচাই ছাড়া মূল তথ্যে
// লেখা নয় — আগে মঞ্চায়ন (stage), ক্ষেত্র মেলানো, শুকনো-চালনায়
// সারি ধরে ভুল/দ্বৈত গণনা, তারপর নিশ্চিত লেখা। আংশিক সাফল্যে
// কোন সারি ঢুকল ও কোনটি ঢুকল না গণনায় জানানো হয়; ভুল সারি
// চুপচাপ বাদ দিয়ে পুরো সফল দাবি কখনো নয়। অন্য ভাড়াটের
// পরিসরে লেখার পথ নেই: ভাড়াটে অধিবেশন থেকে, দেহ বা ফাইলের
// সারি থেকে কখনো নয়। উৎস/সংরক্ষণ পোর্ট অসংযুক্ত হলে সৎ
// pending/503 — ভুয়া আমদানি সাফল্য নয়।
import { createHash } from "node:crypto";
import { fail } from "./errors.js";

// ভূমিকা ভাড়াটে-সদস্যপদ থেকে (member = আমদানি-অনুমতিপ্রাপ্ত
// সদস্য, tenant_admin, readonly_member); কর্মী ভূমিকা
// (ops_observer/super_admin) শুধু staffGrant === true বাঁধা
// থাকলেই কার্যকর, নইলে denied। কর্মীরা আমদানি তৈরি/লেখা
// করেন না — পর্যবেক্ষণ, অডিট ও (super_admin) প্রত্যাহার/
// ফিরিয়ে নেওয়াই তাঁদের কাজ। শুধু-পড়া সদস্য আমদানি করেন না।
export const IMPORT_ROLES = Object.freeze([
  "member", "tenant_admin", "readonly_member",
  "ops_observer", "super_admin",
]);
export const STAFF_ROLES = Object.freeze(["ops_observer", "super_admin"]);
export const IMPORT_STATES = Object.freeze([
  "pending", "staged", "dry_run_ready", "committing",
  "committed", "partially_committed", "failed", "revoked",
  "rollback_pending", "rolled_back",
]);
export const IMPORT_SCOPES = Object.freeze([
  "contacts", "content", "products", "members", "records",
]);
export const IMPORT_FORMATS = Object.freeze(["csv", "json"]);
export const SUBJECT_TYPES = Object.freeze(["personal", "tenant"]);
export const DUPLICATE_POLICIES = Object.freeze([
  "skip_duplicates", "reject_duplicates",
]);
// পরিধি অনুযায়ী অনুমোদিত লক্ষ্য-ক্ষেত্র ও বাধ্যতামূলক ক্ষেত্র।
// এর বাইরের ক্ষেত্রে মেলানো যায় না; ভূমিকা/মালিক/গোপন ক্ষেত্র
// কোনো পরিধিতেই নেই, তাই ফাইল দিয়ে অধিকার বাড়ানো যায় না।
export const SCOPE_FIELDS = Object.freeze({
  contacts: Object.freeze({ allowed: Object.freeze(
    ["externalId", "name", "email", "phone", "notes"]),
    required: Object.freeze(["externalId", "name"]) }),
  content: Object.freeze({ allowed: Object.freeze(
    ["externalId", "title", "body", "notes"]),
    required: Object.freeze(["externalId", "title"]) }),
  products: Object.freeze({ allowed: Object.freeze(
    ["externalId", "name", "sku", "price", "quantity", "notes"]),
    required: Object.freeze(["externalId", "name", "sku"]) }),
  members: Object.freeze({ allowed: Object.freeze(
    ["externalId", "name", "email", "phone", "notes"]),
    required: Object.freeze(["externalId", "name", "email"]) }),
  records: Object.freeze({ allowed: Object.freeze(
    ["externalId", "name", "notes"]),
    required: Object.freeze(["externalId", "name"]) }),
});

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "staffGrant", "isAdmin", "superAdmin", "status", "state",
  "subjectId", "ownerId", "requestedBy", "sourceRef", "storageRef",
  "content", "rows", "contentHash", "hash", "totalRows", "validRows",
  "errorRows", "duplicateRows", "writtenRows", "skippedRows",
  "auditChain", "writesEnabled", "killSwitch", "sourceBound",
  "storageBound", "onBehalfOf", "importId", "writtenRefs"];
// ফাইলের সারিতে এই নামের ক্ষেত্র থাকলে সারি বাতিল: অন্য
// ভাড়াটে/মালিক/ভূমিকা/গোপন তথ্য ফাইল দিয়ে ঢোকানো যাবে না।
const FORBIDDEN_ROW_PARTS = ["tenantid", "ownerid", "actorid", "role",
  "isadmin", "superadmin", "staffgrant", "password", "passwd",
  "token", "secret", "apikey", "privatekey", "otp", "session",
  "cookie", "authorization", "credential", "proto", "constructor",
  "prototype"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const normKey = (k) => String(k).toLowerCase().replace(/[^a-z0-9]/g, "");
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max
  && !/[\u0000-\u001f]/.test(v);
const digest = (v) => createHash("sha256")
  .update(typeof v === "string" ? v : JSON.stringify(v)).digest("hex");
// সূত্র-ইনজেকশন: =, +, -, @, |, % দিয়ে শুরু হওয়া কোষ (আগে
// ফাঁক/ট্যাব থাকলেও) সারি-ভুল; নীরবে বদলে লেখা হয় না।
const FORMULA_RE = /^[\s\t]*[=+\-@|%]/;
// ক্ষতিকর ফাইলের চিহ্ন: নির্বাহযোগ্য/সংকুচিত/নথি/স্ক্রিপ্ট।
const DANGEROUS_PREFIXES = ["MZ", "\u007fELF", "PK\u0003\u0004",
  "%PDF", "#!", "<?php", "<script", "\u0089PNG", "\u00ff\u00d8"];

export class DataImportService {
  // পোর্ট চুক্তি (হোস্ট বাঁধবে; অসংযুক্ত = সৎ pending/503):
  // sourcePort: async ({tenantId, importId, format, fileName}) =>
  //   {content: string|Uint8Array, sizeBytes?, contentHash?}
  //   — আপলোড করা ব্যক্তিগত ফাইল; যাচাই ছাড়া খোলা হয় না,
  //   বিষয়বস্তু অডিট/দৃশ্যে যায় না।
  // storagePort: {applyRows: async ({tenantId, importId,
  //   subjectType, targetScope, rows:[{rowNumber, fields}]}) =>
  //   {results:[{rowNumber, written, ref?, reason?}]},
  //   rollbackRows: async ({tenantId, importId, refs}) =>
  //   {rolledBack:true, count},
  //   deleteSource: async ({tenantId, importId}) => ({deleted:true})}
  //   — লেখা শুধু নিজ ভাড়াটের পরিসরে; ফলাফলের গণনা মিললেই
  //   সাফল্য, অমিলে ব্যর্থ/ফিরিয়ে-নেওয়া-বাকি।
  constructor({ writesEnabled = true, killSwitch = null,
    sourcePort = null, storagePort = null,
    portTimeoutMs = 30000, maxJobsPerTenant = 1000,
    maxActivePerRequester = 3, maxFileBytes = 2000000,
    maxRows = 5000, maxColumns = 50, maxCellLength = 2000,
    maxAttempts = 3, maxAuditRows = 5000,
    maxErrorReport = 500 } = {}) {
    this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.sourcePort = sourcePort;
    this.storagePort = storagePort;
    this.portTimeoutMs = portTimeoutMs;
    this.maxJobsPerTenant = maxJobsPerTenant;
    this.maxActivePerRequester = maxActivePerRequester;
    this.maxFileBytes = maxFileBytes;
    this.maxRows = maxRows;
    this.maxColumns = maxColumns;
    this.maxCellLength = maxCellLength;
    this.maxAttempts = maxAttempts;
    this.maxAuditRows = maxAuditRows;
    this.maxErrorReport = maxErrorReport;
    this.jobs = new Map(); // `${tenantId}\0${importId}` -> record
    this.byRequestKey = new Map();
    this.audit = []; this.auditDropped = 0; this.seq = 0;
    this.jobSeq = 0;
  }
  sourceBound() { return typeof this.sourcePort === "function"; }
  storageBound() {
    return !!this.storagePort
      && typeof this.storagePort.applyRows === "function"
      && typeof this.storagePort.rollbackRows === "function"
      && typeof this.storagePort.deleteSource === "function";
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !IMPORT_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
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
    if (!body || typeof body !== "object" || Array.isArray(body))
      fail("VALIDATION");
    for (const f of Object.keys(body))
      if (FORBIDDEN_BODY.includes(f) || !allowed.includes(f))
        fail("FORBIDDEN_FIELD");
    return body;
  }
  #frozen() {
    if (!this.writesEnabled) return true;
    if (this.killSwitch) {
      try { return this.killSwitch.isEnabled("data_import") === false; }
      catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  #audit(actor, action, targetId, outcome = "ok") {
    // অডিটে ফাইলের বিষয়বস্তু, সারির মান বা সূত্র থাকে না।
    this.audit.push({ seq: ++this.seq, tenantId: actor.tenantId,
      actorId: actor.actorId, role: actor.role, action, targetId,
      outcome });
    if (this.audit.length > this.maxAuditRows) {
      const removed = this.audit.length - this.maxAuditRows;
      this.audit.splice(0, removed); this.auditDropped += removed;
    }
  }
  // দৃশ্যমানতা: স্রষ্টা নিজের; tenant_admin নিজ ভাড়াটের
  // tenant-পরিধির; বাঁধা কর্মী নিজ ভাড়াটের মেটাডেটা। অন্য
  // ভাড়াটের বা অন্যের ব্যক্তিগত আমদানি NOT_FOUND।
  #visible(actor, rec) {
    if (!rec || rec.tenantId !== actor.tenantId) return false;
    if (rec.requestedBy === actor.actorId) return true;
    if (actor.role === "tenant_admin"
      && rec.subjectType === "tenant") return true;
    if (this.#isStaff(actor)) return true;
    return false;
  }
  #job(actor, importId) {
    const rec = typeof importId === "string"
      ? this.jobs.get(`${actor.tenantId}\0${importId}`) : undefined;
    if (!this.#visible(actor, rec)) fail("NOT_FOUND", 404);
    return rec;
  }
  // লেখার কাজ শুধু স্রষ্টার, বা tenant-পরিধিতে ভাড়াটে-অ্যাডমিনের।
  #canWrite(actor, rec) {
    return rec.requestedBy === actor.actorId
      || (actor.role === "tenant_admin"
        && rec.subjectType === "tenant");
  }
  #pendingReason(rec) {
    if (rec.status === "pending" && !this.sourceBound())
      return "source_unbound";
    if (rec.status === "dry_run_ready" && !this.storageBound())
      return "storage_unbound";
    if (rec.status === "rollback_pending" && !this.storageBound())
      return "storage_unbound";
    return null;
  }
  #view(actor, rec) {
    return {
      importId: rec.importId, subjectType: rec.subjectType,
      targetScope: rec.targetScope, format: rec.format,
      fileName: rec.fileName, duplicatePolicy: rec.duplicatePolicy,
      uniqueKeyField: rec.uniqueKeyField,
      mapping: rec.mapping ? { ...rec.mapping } : null,
      status: rec.status, requestedBy: rec.requestedBy,
      pendingReason: this.#pendingReason(rec),
      failureReason: rec.failureReason,
      // গণনা সবসময় একসঙ্গে: মোট = বৈধ + ভুল + দ্বৈত (শুকনো-
      // চালনার পর); লেখার পর লেখা + বাদ = মোট।
      totalRows: rec.totalRows, validRows: rec.validRows,
      errorRows: rec.errorRows, duplicateRows: rec.duplicateRows,
      writtenRows: rec.writtenRows, skippedRows: rec.skippedRows,
      sizeBytes: rec.sizeBytes, contentHash: rec.contentHash,
      deletionState: rec.deletionState, attempts: rec.attempts,
      canCommit: rec.status === "dry_run_ready"
        && this.#canWrite(actor, rec) && this.storageBound()
        && !this.#frozen(),
      sourceBound: this.sourceBound(),
      storageBound: this.storageBound(),
      revision: rec.revision, auditChain: false,
    };
  }
  #checkRevision(rec, body) {
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
  }
  // ক্ষেত্র-মিল যাচাই: উৎস কলাম -> অনুমোদিত লক্ষ্য-ক্ষেত্র,
  // বাধ্যতামূলক ও দ্বৈত-চাবি ক্ষেত্র মেলানো থাকতেই হবে।
  #validateMapping(targetScope, mapping, uniqueKeyField) {
    if (!mapping || typeof mapping !== "object"
      || Array.isArray(mapping)) fail("VALIDATION");
    const entries = Object.entries(mapping);
    if (entries.length === 0 || entries.length > this.maxColumns)
      fail("VALIDATION");
    const spec = SCOPE_FIELDS[targetScope];
    const targets = new Set();
    for (const [source, target] of entries) {
      if (!isText(source, 1, 128)
        || FORBIDDEN_ROW_PARTS.some((p) => normKey(source).includes(p))
        || !spec.allowed.includes(target)
        || targets.has(target)) fail("VALIDATION");
      targets.add(target);
    }
    for (const req of spec.required)
      if (!targets.has(req)) fail("VALIDATION");
    const unique = uniqueKeyField ?? "externalId";
    if (!targets.has(unique)) fail("VALIDATION");
    return { mapping: Object.fromEntries(entries), uniqueKeyField: unique };
  }

  // ---- তৈরি: পরিধি/আকার/নীতি বাছাই; ফাইল পরে মঞ্চায়নে ----
  createImport(actor, body = {}) {
    this.#actor(actor);
    this.#body(body, ["subjectType", "targetScope", "format",
      "fileName", "duplicatePolicy", "uniqueKeyField", "mapping",
      "clientRequestKey"]);
    this.#writable();
    // কর্মী ও শুধু-পড়া সদস্য আমদানি করেন না।
    if (STAFF_ROLES.includes(actor.role)
      || actor.role === "readonly_member") fail("FORBIDDEN", 403);
    if (!SUBJECT_TYPES.includes(body.subjectType)) fail("VALIDATION");
    if (body.subjectType === "tenant"
      && actor.role !== "tenant_admin") fail("FORBIDDEN", 403);
    if (!IMPORT_SCOPES.includes(body.targetScope)) fail("VALIDATION");
    // সদস্য-তালিকা আমদানি শুধু ভাড়াটে-পরিধিতে অ্যাডমিনের।
    if (body.targetScope === "members"
      && body.subjectType !== "tenant") fail("FORBIDDEN", 403);
    if (!IMPORT_FORMATS.includes(body.format)) fail("VALIDATION");
    // ফাইলের নাম: পথ নয়, আকারের সঙ্গে মেলা সম্প্রসারণই চলবে।
    if (!isText(body.fileName, 3, 255)
      || /[/\\]/.test(body.fileName)
      || !body.fileName.toLowerCase().endsWith(`.${body.format}`))
      fail("VALIDATION");
    if (!DUPLICATE_POLICIES.includes(body.duplicatePolicy))
      fail("VALIDATION");
    if (!KEY_RE.test(body.clientRequestKey ?? "")) fail("VALIDATION");
    let mapping = null, uniqueKeyField = body.uniqueKeyField ?? "externalId";
    if (body.mapping !== undefined) {
      ({ mapping, uniqueKeyField } = this.#validateMapping(
        body.targetScope, body.mapping, body.uniqueKeyField));
    } else if (body.uniqueKeyField !== undefined
      && !SCOPE_FIELDS[body.targetScope].allowed
        .includes(body.uniqueKeyField)) fail("VALIDATION");
    const payloadHash = digest({ subjectType: body.subjectType,
      targetScope: body.targetScope, format: body.format,
      fileName: body.fileName, duplicatePolicy: body.duplicatePolicy,
      uniqueKeyField, mapping });
    const keyId = `${actor.tenantId}\0${actor.actorId}\0`
      + body.clientRequestKey;
    const priorId = this.byRequestKey.get(keyId);
    if (priorId) {
      const prior = this.jobs.get(`${actor.tenantId}\0${priorId}`);
      if (prior.payloadHash !== payloadHash)
        fail("IMPORT_CONFLICT", 409);
      return { ...this.#view(actor, prior), alreadyRequested: true };
    }
    const own = [...this.jobs.values()]
      .filter((j) => j.tenantId === actor.tenantId);
    if (own.length >= this.maxJobsPerTenant) fail("LIMIT_REACHED", 409);
    const active = own.filter((j) => j.requestedBy === actor.actorId
      && ["pending", "staged", "dry_run_ready", "committing"]
        .includes(j.status)).length;
    if (active >= this.maxActivePerRequester)
      fail("LIMIT_REACHED", 409);
    const rec = {
      tenantId: actor.tenantId,
      importId: `imp-${++this.jobSeq}`,
      subjectType: body.subjectType,
      // বিষয় দেহ থেকে আসে না: ব্যক্তিগত = স্রষ্টা নিজে,
      // ভাড়াটে = স্রষ্টার নিজ ভাড়াটে।
      subjectId: body.subjectType === "personal"
        ? actor.actorId : actor.tenantId,
      targetScope: body.targetScope, format: body.format,
      fileName: body.fileName,
      duplicatePolicy: body.duplicatePolicy,
      uniqueKeyField, mapping,
      clientRequestKey: body.clientRequestKey, payloadHash,
      requestedBy: actor.actorId, status: "pending",
      failureReason: null, rawRows: null, columns: null,
      totalRows: null, validRows: null, errorRows: null,
      duplicateRows: null, writtenRows: null, skippedRows: null,
      rowErrors: [], validRowNumbers: [], writtenRefs: [],
      sizeBytes: null, contentHash: null,
      deletionState: "not_needed", attempts: 0, revision: 1,
    };
    this.jobs.set(`${actor.tenantId}\0${rec.importId}`, rec);
    this.byRequestKey.set(keyId, rec.importId);
    this.#audit(actor, "data_import.created", rec.importId);
    return { ...this.#view(actor, rec), alreadyRequested: false };
  }
  listImports(actor) {
    this.#actor(actor);
    const jobs = [...this.jobs.values()]
      .filter((j) => this.#visible(actor, j))
      .sort((a, b) => a.importId.localeCompare(b.importId,
        undefined, { numeric: true }))
      .map((j) => this.#view(actor, j));
    return { imports: jobs, total: jobs.length,
      pending: jobs.filter((j) => j.status === "pending").length,
      committed: jobs.filter(
        (j) => j.status === "committed").length,
      partiallyCommitted: jobs.filter(
        (j) => j.status === "partially_committed").length,
      auditChain: false };
  }
  getImport(actor, importId) {
    this.#actor(actor);
    return this.#view(actor, this.#job(actor, importId));
  }
  // ভুলের প্রতিবেদন: সারি নম্বর, কোড ও ক্ষেত্র — মান নয়, যাতে
  // অন্যের/সংবেদনশীল তথ্য প্রতিবেদন দিয়ে ফাঁস না হয়।
  listErrors(actor, importId) {
    this.#actor(actor);
    const rec = this.#job(actor, importId);
    if (!this.#canWrite(actor, rec)) fail("NOT_FOUND", 404);
    const errors = rec.rowErrors.slice(0, this.maxErrorReport);
    return { importId: rec.importId, status: rec.status,
      totalRows: rec.totalRows, validRows: rec.validRows,
      errorRows: rec.errorRows, duplicateRows: rec.duplicateRows,
      errors: structuredClone(errors),
      errorsShown: errors.length,
      errorsTruncated: rec.rowErrors.length > errors.length,
      auditChain: false };
  }

  // ---- ক্ষেত্র মেলানো: বদলালে শুকনো-চালনা আবার করতে হবে ----
  setMapping(actor, importId, body = {}) {
    this.#actor(actor);
    this.#body(body, ["mapping", "uniqueKeyField", "expectedRevision"]);
    const rec = this.#job(actor, importId);
    if (!this.#canWrite(actor, rec)) fail("FORBIDDEN", 403);
    this.#checkRevision(rec, body);
    if (!["pending", "staged", "dry_run_ready", "failed"]
      .includes(rec.status)) fail("INVALID_STATE", 409);
    this.#writable();
    const { mapping, uniqueKeyField } = this.#validateMapping(
      rec.targetScope, body.mapping, body.uniqueKeyField);
    rec.mapping = mapping; rec.uniqueKeyField = uniqueKeyField;
    if (rec.status === "dry_run_ready") {
      // মিল বদলেছে: পুরোনো শুকনো-চালনার গণনা আর সত্য নয়।
      rec.status = "staged"; rec.validRows = null;
      rec.errorRows = null; rec.duplicateRows = null;
      rec.rowErrors = []; rec.validRowNumbers = [];
    }
    rec.revision++;
    this.#audit(actor, "data_import.mapping_set", rec.importId);
    return this.#view(actor, rec);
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
  // CSV পাঠ: উদ্ধৃতি, দ্বৈত উদ্ধৃতি ও CRLF সামলায়; শিরোনাম
  // সারি বাধ্যতামূলক, দ্বৈত শিরোনাম বা কলাম-অমিল ভুল।
  #parseCsv(text) {
    const rows = []; let row = [], cell = "", quoted = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (quoted) {
        if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
        else if (ch === '"') quoted = false;
        else cell += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === ",") { row.push(cell); cell = ""; }
      else if (ch === "\n" || ch === "\r") {
        if (ch === "\r" && text[i + 1] === "\n") i++;
        row.push(cell); cell = ""; rows.push(row); row = [];
      } else cell += ch;
    }
    if (quoted) throw new Error("csv_unclosed_quote");
    if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
    const clean = rows.filter(
      (r) => !(r.length === 1 && r[0].trim() === ""));
    if (clean.length === 0) throw new Error("empty_file");
    const columns = clean[0].map((c) => c.trim());
    if (columns.some((c) => c === "")
      || new Set(columns).size !== columns.length
      || columns.length > this.maxColumns)
      throw new Error("bad_header");
    const data = clean.slice(1).map((cells, idx) => {
      if (cells.length !== columns.length)
        return { rowNumber: idx + 2, shapeError: "column_count" };
      const fields = {};
      columns.forEach((c, i) => { fields[c] = cells[i]; });
      return { rowNumber: idx + 2, fields };
    });
    return { columns, rows: data };
  }
  #parseJson(text) {
    let parsed;
    try { parsed = JSON.parse(text); }
    catch { throw new Error("invalid_json"); }
    if (!Array.isArray(parsed)) throw new Error("json_not_array");
    const columns = new Set();
    const rows = parsed.map((item, idx) => {
      if (!item || typeof item !== "object" || Array.isArray(item))
        return { rowNumber: idx + 1, shapeError: "row_not_object" };
      for (const k of Object.keys(item)) columns.add(k);
      return { rowNumber: idx + 1, fields: item };
    });
    if (columns.size > this.maxColumns) throw new Error("too_many_columns");
    return { columns: [...columns], rows };
  }

  // ---- মঞ্চায়ন: ফাইল এনে যাচাই ও পাঠ; মূল তথ্যে লেখা নয় ----
  async stageImport(actor, importId, body = {}) {
    this.#actor(actor);
    this.#body(body, ["expectedRevision"]);
    const rec = this.#job(actor, importId);
    if (!this.#canWrite(actor, rec)) fail("FORBIDDEN", 403);
    this.#checkRevision(rec, body);
    if (["staged", "dry_run_ready"].includes(rec.status))
      return { ...this.#view(actor, rec), alreadyStaged: true };
    if (!["pending", "failed"].includes(rec.status))
      fail("INVALID_STATE", 409);
    this.#writable();
    if (!this.sourceBound()) {
      // সৎ pending: উৎস বাঁধা না হলে ফাইল পড়ার ভান নয়।
      rec.status = "pending"; rec.revision++;
      this.#audit(actor, "data_import.pending_source_unbound",
        rec.importId, "pending");
      return { ...this.#view(actor, rec), alreadyStaged: false };
    }
    if (rec.attempts >= this.maxAttempts) fail("LIMIT_REACHED", 409);
    rec.attempts++; rec.revision++;
    const failStage = (reason) => {
      rec.status = "failed"; rec.failureReason = reason;
      rec.rawRows = null; rec.columns = null; rec.revision++;
      this.#audit(actor, "data_import.stage_failed",
        rec.importId, "failed");
      return { ...this.#view(actor, rec), alreadyStaged: false };
    };
    let fetched;
    try {
      fetched = await this.#callPort(this.sourcePort, {
        tenantId: rec.tenantId, importId: rec.importId,
        format: rec.format, fileName: rec.fileName });
    } catch { return failStage("source_fetch_failed"); }
    const raw = fetched?.content;
    let text, sizeBytes;
    if (typeof raw === "string") {
      text = raw; sizeBytes = Buffer.byteLength(raw, "utf8");
    } else if (raw instanceof Uint8Array) {
      sizeBytes = raw.byteLength;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(raw);
      } catch { return failStage("invalid_encoding"); }
    } else return failStage("source_shape");
    if (sizeBytes === 0) return failStage("empty_file");
    if (sizeBytes > this.maxFileBytes) return failStage("file_too_large");
    if (fetched.sizeBytes !== undefined
      && fetched.sizeBytes !== sizeBytes)
      return failStage("source_mismatch");
    const contentHash = digest(text);
    if (fetched.contentHash !== undefined
      && fetched.contentHash !== contentHash)
      return failStage("source_mismatch");
    // ক্ষতিকর ফাইল: শূন্য-বাইট, নির্বাহযোগ্য/স্ক্রিপ্ট চিহ্ন বা
    // ভাঙা এনকোডিং (বদলি-অক্ষর) থাকলে ফাইলই বাতিল।
    if (text.includes("\u0000")) return failStage("dangerous_file");
    const head = text.replace(/^\ufeff/, "");
    if (DANGEROUS_PREFIXES.some((p) => head.startsWith(p))
      || /^\s*<(script|html|!doctype)/i.test(head))
      return failStage("dangerous_file");
    if (text.includes("\ufffd")) return failStage("broken_encoding");
    let parsed;
    try {
      parsed = rec.format === "csv"
        ? this.#parseCsv(head) : this.#parseJson(head);
    } catch (e) { return failStage(e.message); }
    if (parsed.rows.length === 0) return failStage("empty_file");
    if (parsed.rows.length > this.maxRows)
      return failStage("too_many_rows");
    rec.rawRows = parsed.rows; rec.columns = parsed.columns;
    rec.totalRows = parsed.rows.length;
    rec.validRows = null; rec.errorRows = null;
    rec.duplicateRows = null; rec.rowErrors = [];
    rec.validRowNumbers = [];
    rec.sizeBytes = sizeBytes; rec.contentHash = contentHash;
    rec.failureReason = null; rec.status = "staged"; rec.revision++;
    this.#audit(actor, "data_import.staged", rec.importId);
    return { ...this.#view(actor, rec), alreadyStaged: false };
  }

  // ---- শুকনো-চালনা: সারি ধরে যাচাই, গণনা ও ভুলের তালিকা ----
  dryRun(actor, importId, body = {}) {
    this.#actor(actor);
    this.#body(body, ["expectedRevision"]);
    const rec = this.#job(actor, importId);
    if (!this.#canWrite(actor, rec)) fail("FORBIDDEN", 403);
    this.#checkRevision(rec, body);
    if (rec.status !== "staged") fail("INVALID_STATE", 409);
    this.#writable();
    if (!rec.mapping) fail("MAPPING_REQUIRED", 409);
    const spec = SCOPE_FIELDS[rec.targetScope];
    const errors = []; const valid = [];
    const seenKeys = new Map(); let duplicates = 0, errorRows = 0;
    for (const row of rec.rawRows) {
      const rowErrs = [];
      if (row.shapeError) {
        rowErrs.push({ rowNumber: row.rowNumber,
          code: row.shapeError, field: null });
      } else {
        const fields = row.fields;
        // নিষিদ্ধ উৎস-ক্ষেত্র (ভাড়াটে/ভূমিকা/গোপন) সারি বাতিল।
        for (const k of Object.keys(fields)) {
          if (FORBIDDEN_ROW_PARTS.some(
            (p) => normKey(k).includes(p))
            && String(fields[k] ?? "").trim() !== "")
            rowErrs.push({ rowNumber: row.rowNumber,
              code: "forbidden_field", field: k });
        }
        const mapped = {};
        for (const [source, target] of Object.entries(rec.mapping)) {
          let v = fields[source];
          if (v !== null && v !== undefined
            && typeof v === "object")
            rowErrs.push({ rowNumber: row.rowNumber,
              code: "invalid_value", field: target });
          v = v === null || v === undefined ? "" : String(v);
          if (v.length > this.maxCellLength)
            rowErrs.push({ rowNumber: row.rowNumber,
              code: "cell_too_long", field: target });
          if (/[\u0000-\u0008\u000b-\u001f]/.test(v))
            rowErrs.push({ rowNumber: row.rowNumber,
              code: "control_characters", field: target });
          if (FORMULA_RE.test(v))
            rowErrs.push({ rowNumber: row.rowNumber,
              code: "formula_injection", field: target });
          mapped[target] = v.trim();
        }
        for (const req of spec.required)
          if (!mapped[req])
            rowErrs.push({ rowNumber: row.rowNumber,
              code: "required_missing", field: req });
        if (mapped.email && !EMAIL_RE.test(mapped.email))
          rowErrs.push({ rowNumber: row.rowNumber,
            code: "invalid_email", field: "email" });
        for (const numField of ["price", "quantity"]) {
          if (mapped[numField] !== undefined
            && mapped[numField] !== ""
            && (!/^\d+(\.\d+)?$/.test(mapped[numField])
              || Number(mapped[numField]) < 0))
            rowErrs.push({ rowNumber: row.rowNumber,
              code: "invalid_number", field: numField });
        }
        if (rowErrs.length === 0) {
          const key = mapped[rec.uniqueKeyField];
          if (seenKeys.has(key)) {
            duplicates++;
            if (rec.duplicatePolicy === "reject_duplicates")
              rowErrs.push({ rowNumber: row.rowNumber,
                code: "duplicate", field: rec.uniqueKeyField });
            else errors.push({ rowNumber: row.rowNumber,
              code: "duplicate_skipped", field: rec.uniqueKeyField });
          } else {
            seenKeys.set(key, row.rowNumber);
            valid.push({ rowNumber: row.rowNumber, fields: mapped });
          }
        }
      }
      if (rowErrs.length) {
        // দ্বৈত সারি আলাদা গণনায়; মোট = বৈধ + ভুল + দ্বৈত।
        if (!rowErrs.every((e) => e.code === "duplicate")) errorRows++;
        errors.push(...rowErrs);
      }
    }
    // দুই নীতিতেই মোট = বৈধ + ভুল + দ্বৈত।
    rec.totalRows = rec.rawRows.length;
    rec.validRows = valid.length;
    rec.errorRows = errorRows;
    rec.duplicateRows = duplicates;
    rec.rowErrors = errors;
    rec.validRowNumbers = valid.map((v) => v.rowNumber);
    rec.validMappedRows = valid;
    rec.status = "dry_run_ready"; rec.revision++;
    this.#audit(actor, "data_import.dry_run", rec.importId,
      errorRows || duplicates ? "partial" : "ok");
    return { ...this.#view(actor, rec),
      errorsShown: Math.min(errors.length, this.maxErrorReport) };
  }

  // ---- লেখা: শুকনো-চালনার পরই; আংশিক হলে জেনে নিশ্চিত ----
  async commitImport(actor, importId, body = {}) {
    this.#actor(actor);
    this.#body(body, ["acknowledgePartial", "expectedRevision"]);
    const rec = this.#job(actor, importId);
    if (!this.#canWrite(actor, rec)) fail("FORBIDDEN", 403);
    this.#checkRevision(rec, body);
    if (["committed", "partially_committed"].includes(rec.status))
      return { ...this.#view(actor, rec), alreadyCommitted: true };
    if (rec.status === "committing")
      return { ...this.#view(actor, rec), alreadyCommitting: true };
    // শুকনো-চালনা ছাড়া মূল তথ্যে লেখা যাবে না।
    if (rec.status !== "dry_run_ready") fail("INVALID_STATE", 409);
    this.#writable();
    if (rec.validRows === 0) fail("NO_VALID_ROWS", 409);
    const partial = rec.errorRows > 0 || rec.duplicateRows > 0;
    if (partial && body.acknowledgePartial !== true)
      fail("PARTIAL_ACK_REQUIRED", 409);
    if (!this.storageBound()) {
      // সৎ 503: সংরক্ষণ অসংযুক্ত হলে কোনো সারি লেখা হয়নি।
      this.#audit(actor, "data_import.commit_storage_unbound",
        rec.importId, "pending");
      fail("STORAGE_UNBOUND", 503);
    }
    rec.status = "committing"; rec.revision++;
    let results;
    try {
      const applied = await this.#callPort(
        (arg) => this.storagePort.applyRows(arg), {
          tenantId: rec.tenantId, importId: rec.importId,
          subjectType: rec.subjectType, targetScope: rec.targetScope,
          rows: structuredClone(rec.validMappedRows) });
      results = applied?.results;
      if (!Array.isArray(results)
        || results.length !== rec.validMappedRows.length)
        throw new Error("storage_shape");
      const expected = new Set(rec.validRowNumbers);
      for (const r of results)
        if (!expected.has(r?.rowNumber)
          || typeof r.written !== "boolean")
          throw new Error("storage_shape");
    } catch {
      // মাঝপথে ব্যর্থতা: কিছু লেখা হয়ে থাকতে পারে, তাই
      // ফিরিয়ে নেওয়ার চেষ্টা; প্রমাণিত না হলে সৎ
      // rollback_pending — অর্ধেক লেখা সফল বলে দেখানো নয়।
      let rolled = false;
      try {
        const rb = await this.#callPort(
          (arg) => this.storagePort.rollbackRows(arg), {
            tenantId: rec.tenantId, importId: rec.importId,
            refs: [...rec.writtenRefs] });
        rolled = rb?.rolledBack === true;
      } catch { rolled = false; }
      rec.status = rolled ? "failed" : "rollback_pending";
      rec.failureReason = "commit_failed";
      rec.writtenRows = null; rec.skippedRows = null;
      rec.revision++;
      this.#audit(actor, "data_import.commit_failed", rec.importId,
        rolled ? "failed" : "rollback_pending");
      return { ...this.#view(actor, rec), alreadyCommitted: false };
    }
    const written = results.filter((r) => r.written);
    rec.writtenRefs = written
      .map((r) => r.ref).filter((r) => typeof r === "string");
    rec.writtenRows = written.length;
    rec.skippedRows = rec.totalRows - written.length;
    // লেখার পোর্টে বাদ পড়া সারিও প্রতিবেদনে থাকে।
    for (const r of results.filter((x) => !x.written))
      rec.rowErrors.push({ rowNumber: r.rowNumber,
        code: typeof r.reason === "string"
          && /^[a-z_]{1,64}$/.test(r.reason)
          ? r.reason : "write_skipped", field: null });
    rec.failureReason = null;
    // পুরো সফল শুধু সব সারি লেখা হলেই; নইলে আংশিক।
    rec.status = written.length === rec.totalRows
      ? "committed"
      : written.length > 0 ? "partially_committed" : "failed";
    if (rec.status === "failed") rec.failureReason = "no_rows_written";
    rec.revision++;
    this.#audit(actor, "data_import.committed", rec.importId,
      rec.status === "committed" ? "ok" : "partial");
    return { ...this.#view(actor, rec), alreadyCommitted: false };
  }

  // ---- ফিরিয়ে নেওয়া: লেখা সারি মুছে আগের অবস্থা; কিল-সুইচেও চলে ----
  async rollbackImport(actor, importId, body = {}) {
    this.#actor(actor);
    this.#body(body, ["reason", "expectedRevision"]);
    if (STAFF_ROLES.includes(actor.role) && !this.#isStaff(actor))
      fail("FORBIDDEN", 403);
    const rec = this.#job(actor, importId);
    const own = this.#canWrite(actor, rec);
    const staff = actor.role === "super_admin" && this.#isStaff(actor);
    if (!own && !staff) fail("FORBIDDEN", 403);
    if (!own && !isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    this.#checkRevision(rec, body);
    if (rec.status === "rolled_back")
      return { ...this.#view(actor, rec), alreadyRolledBack: true };
    if (!["committed", "partially_committed", "rollback_pending"]
      .includes(rec.status)) fail("INVALID_STATE", 409);
    // কিল-সুইচে নতুন লেখা বন্ধ, ফিরিয়ে নেওয়া বন্ধ নয়।
    if (!this.storageBound()) {
      rec.status = "rollback_pending"; rec.revision++;
      this.#audit(actor, "data_import.rollback_pending",
        rec.importId, "pending");
      return { ...this.#view(actor, rec), alreadyRolledBack: false };
    }
    let result;
    try {
      result = await this.#callPort(
        (arg) => this.storagePort.rollbackRows(arg), {
          tenantId: rec.tenantId, importId: rec.importId,
          refs: [...rec.writtenRefs] });
    } catch { result = null; }
    if (result?.rolledBack === true
      && (result.count === undefined
        || result.count === rec.writtenRefs.length)) {
      rec.status = "rolled_back"; rec.writtenRefs = [];
      rec.revision++;
      this.#audit(actor, "data_import.rolled_back", rec.importId);
    } else {
      // ফিরিয়ে নেওয়া প্রমাণিত না হলে সৎ pending অবস্থা।
      rec.status = "rollback_pending"; rec.revision++;
      this.#audit(actor, "data_import.rollback_pending",
        rec.importId, "pending");
    }
    return { ...this.#view(actor, rec), alreadyRolledBack: false };
  }

  // ---- প্রত্যাহার: লেখার আগের কাজ বাতিল ও উৎস ফাইল মোছা ----
  async revokeImport(actor, importId, body = {}) {
    this.#actor(actor);
    this.#body(body, ["reason", "expectedRevision"]);
    if (STAFF_ROLES.includes(actor.role) && !this.#isStaff(actor))
      fail("FORBIDDEN", 403);
    const rec = this.#job(actor, importId);
    const own = this.#canWrite(actor, rec);
    const staff = actor.role === "super_admin" && this.#isStaff(actor);
    if (!own && !staff) fail("FORBIDDEN", 403);
    if (!own && !isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    this.#checkRevision(rec, body);
    if (rec.status === "revoked")
      return { ...this.#view(actor, rec), alreadyRevoked: true };
    if (["committed", "partially_committed", "committing",
      "rollback_pending"].includes(rec.status))
      fail("INVALID_STATE", 409);
    // কিল-সুইচে নতুন আমদানি বন্ধ, প্রত্যাহার বন্ধ নয়।
    rec.deletionState = "pending";
    if (this.storageBound()) {
      try {
        const result = await this.#callPort(
          (arg) => this.storagePort.deleteSource(arg), {
            tenantId: rec.tenantId, importId: rec.importId });
        rec.deletionState = result?.deleted === true
          ? "confirmed" : "pending";
      } catch { rec.deletionState = "pending"; }
    }
    rec.rawRows = null; rec.validMappedRows = null;
    rec.status = "revoked"; rec.revision++;
    this.#audit(actor, "data_import.revoked", rec.importId,
      rec.deletionState === "pending" ? "deletion_pending" : "ok");
    return { ...this.#view(actor, rec), alreadyRevoked: false };
  }

  screenData(actor, importId = null) {
    this.#actor(actor);
    const list = this.listImports(actor);
    const selected = importId ? this.getImport(actor, importId)
      : (list.imports[0] ?? null);
    return { role: actor.role, actorId: actor.actorId,
      isStaff: this.#isStaff(actor), imports: list.imports,
      selected, scopes: [...IMPORT_SCOPES],
      formats: [...IMPORT_FORMATS],
      duplicatePolicies: [...DUPLICATE_POLICIES],
      writesFrozen: this.#frozen(),
      sourceBound: this.sourceBound(),
      storageBound: this.storageBound(), auditChain: false };
  }
  auditTrail(actor) {
    this.#staff(actor, "super_admin");
    const entries = this.audit
      .filter((e) => e.tenantId === actor.tenantId);
    return { entries: structuredClone(entries),
      total: entries.length, auditDropped: this.auditDropped,
      auditChain: false };
  }
  stats(actor) {
    this.#staff(actor, "ops_observer", "super_admin");
    const own = [...this.jobs.values()]
      .filter((j) => j.tenantId === actor.tenantId);
    const byStatus = {};
    for (const s of IMPORT_STATES) byStatus[s] = 0;
    for (const j of own) byStatus[j.status]++;
    const sum = (f) => own.reduce((n, j) => n + (j[f] ?? 0), 0);
    return { imports: own.length, byStatus,
      totalRows: sum("totalRows"), validRows: sum("validRows"),
      errorRows: sum("errorRows"),
      duplicateRows: sum("duplicateRows"),
      writtenRows: sum("writtenRows"),
      skippedRows: sum("skippedRows"),
      sourceBound: this.sourceBound(),
      storageBound: this.storageBound(),
      writesFrozen: this.#frozen(), auditChain: false,
      customers: 0, revenue: 0, pilot: 0 };
  }
}

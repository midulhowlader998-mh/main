// ধাপ ৮৩৬–৮৪০ রপ্তানি মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও অনুমতির
// নিয়মই চুক্তি। মূল নীতি: শুধু নিজের বা নিজ ভাড়াটের তথ্য;
// অন্যের তথ্য রপ্তানিতে ঢোকে না, সংবেদনশীল ক্ষেত্র বাদ/ঢাকা;
// সংগ্রাহক/সংরক্ষণ/বিতরণ পোর্ট অসংযুক্ত হলে সৎ pending/503 —
// ভুয়া ফাইল বা ভুয়া নামানোর লিংক কখনো নয়। রপ্তানি সফল মানে
// ফাইল তৈরি ও একক-ব্যবহারের লিংক বিতরণ দুটোই প্রমাণিত; শুধু
// কাজ তৈরি হলেই সফল নয়।
import { createHash, randomUUID } from "node:crypto";
import { fail } from "./errors.js";

// ভূমিকা ভাড়াটে-সদস্যপদ থেকে (member/tenant_admin/
// readonly_member); কর্মী ভূমিকা (ops_observer/super_admin) শুধু
// staffGrant === true বাঁধা থাকলেই কার্যকর, নইলে denied।
// কর্মীরা অন্যের তথ্য রপ্তানি বা নামাতে পারেন না — পর্যবেক্ষণ,
// অডিট ও (super_admin) প্রত্যাহারই তাঁদের কাজ।
export const EXPORT_ROLES = Object.freeze([
  "member", "tenant_admin", "readonly_member",
  "ops_observer", "super_admin",
]);
export const STAFF_ROLES = Object.freeze(["ops_observer", "super_admin"]);
export const EXPORT_STATES = Object.freeze([
  "pending", "processing", "ready", "link_issued",
  "failed", "expired", "revoked", "deletion_pending",
]);
export const EXPORT_SCOPES = Object.freeze([
  "profile", "content", "files_metadata", "orders", "activity",
]);
export const EXPORT_FORMATS = Object.freeze(["json", "csv"]);
export const SUBJECT_TYPES = Object.freeze(["personal", "tenant"]);

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "staffGrant", "isAdmin", "superAdmin", "status", "state",
  "subjectId", "ownerId", "requestedBy", "downloadUrl", "storageRef",
  "deliveryRef", "contentHash", "hash", "recordCount", "sizeBytes",
  "auditChain", "writesEnabled", "killSwitch", "collectorBound",
  "storageBound", "deliveryBound", "excludedOtherRecordCount",
  "sensitiveFieldCount", "onBehalfOf", "exportId"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/;
const SECRET_VALUE_RE =
  /(password\s*[:=]|passwd\s*[:=]|api[_-]?key\s*[:=]|bearer\s+[A-Za-z0-9]|private[_-]?key|-----BEGIN|token\s*[:=])/i;
// ক্ষেত্রের নাম স্বাভাবিক করে মেলানো হয় (passwordHash, api_key ইত্যাদি)।
const DROP_PARTS = ["password", "passwd", "token", "secret", "apikey",
  "privatekey", "otp", "session", "cookie", "authorization",
  "recoverycode", "cvv", "cardnumber", "bankaccount", "credential"];
const MASK_KEYS = new Set(["email", "phone", "mobile", "nid",
  "nationalid", "passport", "passportnumber", "address",
  "dateofbirth", "dob"]);
const normKey = (k) => String(k).toLowerCase().replace(/[^a-z0-9]/g, "");
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max
  && !/[\u0000-\u001f]/.test(v);
const digest = (v) => createHash("sha256")
  .update(typeof v === "string" ? v : JSON.stringify(v)).digest("hex");
const mask = (v) => {
  const s = String(v);
  return s.length === 0 ? "***" : `${s[0]}***`;
};

export class DataExportService {
  // পোর্ট চুক্তি (হোস্ট বাঁধবে; অসংযুক্ত = সৎ pending/503):
  // collectorPort: async ({tenantId, subjectType, subjectId,
  //   scopes}) => {records: [{scope, tenantId, ownerId, fields}]}
  //   — প্রতিটি রেকর্ডে ভাড়াটে/মালিকের চিহ্ন থাকতেই হবে; চিহ্নহীন
  //   বা অন্যের রেকর্ড সেবা নিজেই বাদ দেয় ও গোনে।
  // storagePort: {put: async ({tenantId, exportId, format, content,
  //   contentHash, recordCount}) => {storageRef, sizeBytes},
  //   delete: async ({tenantId, exportId, storageRef}) => ({deleted:true})}
  // deliveryPort: async ({tenantId, exportId, storageRef,
  //   requesterId, grantId}) => {downloadUrl (https), deliveryRef}
  // clock: হোস্টের যৌক্তিক টিক; মেয়াদের কোনো সময়-প্রতিশ্রুতি
  // পর্দা বা বার্তায় দেওয়া হয় না।
  constructor({ writesEnabled = true, killSwitch = null,
    collectorPort = null, storagePort = null, deliveryPort = null,
    clock = () => Date.now(), expiryWindowTicks = 86400000,
    portTimeoutMs = 30000, maxJobsPerTenant = 1000,
    maxActivePerRequester = 3, maxRecords = 10000,
    maxContentBytes = 5000000, maxAttempts = 3,
    maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.collectorPort = collectorPort;
    this.storagePort = storagePort;
    this.deliveryPort = deliveryPort;
    this.clock = clock;
    this.expiryWindowTicks = expiryWindowTicks;
    this.portTimeoutMs = portTimeoutMs;
    this.maxJobsPerTenant = maxJobsPerTenant;
    this.maxActivePerRequester = maxActivePerRequester;
    this.maxRecords = maxRecords;
    this.maxContentBytes = maxContentBytes;
    this.maxAttempts = maxAttempts;
    this.maxAuditRows = maxAuditRows;
    this.jobs = new Map(); // `${tenantId}\0${exportId}` -> record
    this.byRequestKey = new Map();
    this.audit = []; this.auditDropped = 0; this.seq = 0;
    this.jobSeq = 0;
  }
  collectorBound() { return typeof this.collectorPort === "function"; }
  storageBound() {
    return !!this.storagePort
      && typeof this.storagePort.put === "function"
      && typeof this.storagePort.delete === "function";
  }
  deliveryBound() { return typeof this.deliveryPort === "function"; }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !EXPORT_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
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
      try { return this.killSwitch.isEnabled("data_export") === false; }
      catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  #audit(actor, action, targetId, outcome = "ok") {
    // অডিটে বিষয়বস্তু, সংরক্ষণ-সূত্র বা নামানোর লিংক থাকে না।
    this.audit.push({ seq: ++this.seq, tenantId: actor.tenantId,
      actorId: actor.actorId, role: actor.role, action, targetId,
      outcome });
    if (this.audit.length > this.maxAuditRows) {
      const removed = this.audit.length - this.maxAuditRows;
      this.audit.splice(0, removed); this.auditDropped += removed;
    }
  }
  // দৃশ্যমানতা: অনুরোধকারী নিজের; tenant_admin নিজ ভাড়াটের
  // tenant-পরিধির; বাঁধা কর্মী নিজ ভাড়াটের মেটাডেটা। অন্য
  // ভাড়াটের বা অন্যের ব্যক্তিগত রপ্তানি NOT_FOUND।
  #visible(actor, rec) {
    if (!rec || rec.tenantId !== actor.tenantId) return false;
    if (rec.requestedBy === actor.actorId) return true;
    if (actor.role === "tenant_admin"
      && rec.subjectType === "tenant") return true;
    if (this.#isStaff(actor)) return true;
    return false;
  }
  #job(actor, exportId) {
    const rec = typeof exportId === "string"
      ? this.jobs.get(`${actor.tenantId}\0${exportId}`) : undefined;
    if (!this.#visible(actor, rec)) fail("NOT_FOUND", 404);
    this.#expireIfDue(rec);
    return rec;
  }
  #expireIfDue(rec) {
    if ((rec.status === "ready" || rec.status === "link_issued")
      && rec.expiryTick !== null && this.clock() > rec.expiryTick) {
      rec.status = "expired";
      rec.deletionState = rec.storageRef ? "pending" : "not_needed";
      rec.revision++;
    }
  }
  #pendingReason() {
    if (!this.collectorBound() && !this.storageBound())
      return "collector_and_storage_unbound";
    if (!this.collectorBound()) return "collector_unbound";
    if (!this.storageBound()) return "storage_unbound";
    return null;
  }
  #view(actor, rec) {
    return {
      exportId: rec.exportId, subjectType: rec.subjectType,
      scopes: [...rec.scopes], format: rec.format,
      status: rec.status, requestedBy: rec.requestedBy,
      pendingReason: rec.status === "pending"
        ? this.#pendingReason() : null,
      failureReason: rec.failureReason,
      recordCount: rec.recordCount,
      excludedOtherRecordCount: rec.excludedOtherRecordCount,
      sensitiveFieldCount: rec.sensitiveFieldCount,
      sizeBytes: rec.sizeBytes, contentHash: rec.contentHash,
      deletionState: rec.deletionState, attempts: rec.attempts,
      // নামানো শুধু অনুরোধকারীর, ফাইল প্রস্তুত ও বিতরণ বাঁধা হলে।
      downloadAvailable: rec.status === "ready"
        && rec.requestedBy === actor.actorId
        && this.deliveryBound() && !this.#frozen(),
      collectorBound: this.collectorBound(),
      storageBound: this.storageBound(),
      deliveryBound: this.deliveryBound(),
      revision: rec.revision, auditChain: false,
    };
  }

  // ---- অনুরোধ: পরিধি বাছাই ও অধিকার যাচাই; ফাইল পরে পেছনে ----
  requestExport(actor, body = {}) {
    this.#actor(actor);
    this.#body(body, ["subjectType", "scopes", "format",
      "clientRequestKey"]);
    this.#writable();
    // কর্মীরা রপ্তানি তৈরি করেন না; অন্যের তথ্য রপ্তানির পথ নেই।
    if (STAFF_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    if (!SUBJECT_TYPES.includes(body.subjectType)) fail("VALIDATION");
    if (body.subjectType === "tenant"
      && actor.role !== "tenant_admin") fail("FORBIDDEN", 403);
    if (!Array.isArray(body.scopes) || body.scopes.length === 0
      || body.scopes.length > EXPORT_SCOPES.length
      || new Set(body.scopes).size !== body.scopes.length
      || body.scopes.some((s) => !EXPORT_SCOPES.includes(s)))
      fail("VALIDATION");
    if (!EXPORT_FORMATS.includes(body.format)) fail("VALIDATION");
    if (!KEY_RE.test(body.clientRequestKey ?? "")) fail("VALIDATION");
    const scopes = [...body.scopes].sort();
    const payloadHash = digest({ subjectType: body.subjectType,
      scopes, format: body.format });
    const keyId = `${actor.tenantId}\0${actor.actorId}\0`
      + body.clientRequestKey;
    const priorId = this.byRequestKey.get(keyId);
    if (priorId) {
      const prior = this.jobs.get(`${actor.tenantId}\0${priorId}`);
      if (prior.payloadHash !== payloadHash)
        fail("EXPORT_CONFLICT", 409);
      this.#expireIfDue(prior);
      return { ...this.#view(actor, prior), alreadyRequested: true };
    }
    const own = [...this.jobs.values()]
      .filter((j) => j.tenantId === actor.tenantId);
    if (own.length >= this.maxJobsPerTenant) fail("LIMIT_REACHED", 409);
    const active = own.filter((j) => j.requestedBy === actor.actorId
      && ["pending", "processing", "ready", "link_issued"]
        .includes(j.status)).length;
    if (active >= this.maxActivePerRequester)
      fail("LIMIT_REACHED", 409);
    const rec = {
      tenantId: actor.tenantId,
      exportId: `exp-${++this.jobSeq}`,
      subjectType: body.subjectType,
      // বিষয় দেহ থেকে আসে না: ব্যক্তিগত = অনুরোধকারী নিজে,
      // ভাড়াটে = অনুরোধকারীর নিজ ভাড়াটে।
      subjectId: body.subjectType === "personal"
        ? actor.actorId : actor.tenantId,
      scopes, format: body.format,
      clientRequestKey: body.clientRequestKey, payloadHash,
      requestedBy: actor.actorId, status: "pending",
      failureReason: null, recordCount: null,
      excludedOtherRecordCount: 0, sensitiveFieldCount: 0,
      sizeBytes: null, contentHash: null, storageRef: null,
      grantHash: null, deliveryRef: null, expiryTick: null,
      deletionState: "not_needed", attempts: 0, revision: 1,
    };
    this.jobs.set(`${actor.tenantId}\0${rec.exportId}`, rec);
    this.byRequestKey.set(keyId, rec.exportId);
    this.#audit(actor, "data_export.requested", rec.exportId);
    return { ...this.#view(actor, rec), alreadyRequested: false };
  }
  listExports(actor) {
    this.#actor(actor);
    const jobs = [...this.jobs.values()]
      .filter((j) => this.#visible(actor, j))
      .sort((a, b) => a.exportId.localeCompare(b.exportId,
        undefined, { numeric: true }))
      .map((j) => { this.#expireIfDue(j); return this.#view(actor, j); });
    return { exports: jobs, total: jobs.length,
      ready: jobs.filter((j) => j.status === "ready").length,
      pending: jobs.filter((j) => j.status === "pending").length,
      auditChain: false };
  }
  getExport(actor, exportId) {
    this.#actor(actor);
    return this.#view(actor, this.#job(actor, exportId));
  }

  // ---- পেছনের কাজ: সংগ্রহ, ছাঁকনি, ফাইল, সংরক্ষণ ----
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
  #sanitize(value, counter, depth = 0) {
    if (depth > 6) { counter.count++; return null; }
    if (Array.isArray(value))
      return value.slice(0, 1000)
        .map((v) => this.#sanitize(v, counter, depth + 1));
    if (value && typeof value === "object") {
      const out = {};
      for (const [k, v] of Object.entries(value).slice(0, 200)) {
        const nk = normKey(k);
        if (DROP_PARTS.some((p) => nk.includes(p))) {
          counter.count++; continue;
        }
        if (MASK_KEYS.has(nk)) {
          counter.count++;
          out[k] = v === null || v === undefined ? null : mask(v);
          continue;
        }
        if (typeof v === "string" && SECRET_VALUE_RE.test(v)) {
          counter.count++; continue;
        }
        out[k] = this.#sanitize(v, counter, depth + 1);
      }
      return out;
    }
    if (typeof value === "string") return value.slice(0, 10000);
    if (typeof value === "number" || typeof value === "boolean"
      || value === null) return value;
    counter.count++;
    return null;
  }
  #buildContent(rec, records, manifest) {
    if (rec.format === "json")
      return JSON.stringify({ manifest, records }, null, 2);
    const cols = [...new Set(records
      .flatMap((r) => Object.keys(r.fields)))].sort();
    const cell = (v) => {
      let s = v === null || v === undefined ? ""
        : typeof v === "object" ? JSON.stringify(v) : String(v);
      // সূত্র-ইনজেকশন রোধ: =,+,-,@ দিয়ে শুরু হলে নিরপেক্ষ করা।
      if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
      return `"${s.replaceAll('"', '""')}"`;
    };
    const lines = [["scope", ...cols].map(cell).join(",")];
    for (const r of records)
      lines.push([r.scope, ...cols.map((c) => r.fields[c])]
        .map(cell).join(","));
    return lines.join("\n");
  }
  async processExport(actor, exportId, body = {}) {
    this.#actor(actor);
    this.#body(body, ["expectedRevision"]);
    const rec = this.#job(actor, exportId);
    const allowed = rec.requestedBy === actor.actorId
      || (actor.role === "super_admin" && this.#isStaff(actor));
    if (!allowed) fail("FORBIDDEN", 403);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    if (rec.status === "ready" || rec.status === "link_issued")
      return { ...this.#view(actor, rec), alreadyProcessed: true };
    if (rec.status === "processing")
      return { ...this.#view(actor, rec), alreadyProcessing: true };
    if (!["pending", "failed"].includes(rec.status))
      fail("INVALID_STATE", 409);
    this.#writable();
    if (!this.collectorBound() || !this.storageBound()) {
      // সৎ pending: পোর্ট বাঁধা না হলে ফাইল বানানোর ভান নয়।
      rec.status = "pending"; rec.revision++;
      this.#audit(actor, "data_export.pending_port_unbound",
        rec.exportId, "pending");
      return { ...this.#view(actor, rec), alreadyProcessed: false };
    }
    if (rec.attempts >= this.maxAttempts) fail("LIMIT_REACHED", 409);
    rec.status = "processing"; rec.attempts++; rec.revision++;
    try {
      const collected = await this.#callPort(this.collectorPort, {
        tenantId: rec.tenantId, subjectType: rec.subjectType,
        subjectId: rec.subjectId, scopes: [...rec.scopes] });
      const raw = collected?.records;
      if (!Array.isArray(raw)) throw new Error("collector_shape");
      if (raw.length > this.maxRecords) {
        rec.status = "failed"; rec.failureReason = "too_many_records";
        rec.revision++;
        this.#audit(actor, "data_export.failed", rec.exportId, "failed");
        return { ...this.#view(actor, rec), alreadyProcessed: false };
      }
      const counter = { count: 0 };
      let excludedOther = 0;
      const records = [];
      for (const r of raw) {
        // অন্যের/চিহ্নহীন/পরিধির বাইরের রেকর্ড কখনো ঢোকে না।
        const ownRecord = r && rec.scopes.includes(r.scope)
          && r.tenantId === rec.tenantId
          && (rec.subjectType === "tenant"
            || r.ownerId === rec.subjectId)
          && r.fields && typeof r.fields === "object"
          && !Array.isArray(r.fields);
        if (!ownRecord) { excludedOther++; continue; }
        records.push({ scope: r.scope,
          fields: this.#sanitize(r.fields, counter) });
      }
      const manifest = { subjectType: rec.subjectType,
        scopes: [...rec.scopes], format: rec.format,
        recordCount: records.length,
        excludedOtherRecordCount: excludedOther,
        sensitiveFieldCount: counter.count };
      const content = this.#buildContent(rec, records, manifest);
      const sizeBytes = Buffer.byteLength(content, "utf8");
      if (sizeBytes > this.maxContentBytes) {
        rec.status = "failed"; rec.failureReason = "file_too_large";
        rec.revision++;
        this.#audit(actor, "data_export.failed", rec.exportId, "failed");
        return { ...this.#view(actor, rec), alreadyProcessed: false };
      }
      const contentHash = digest(content);
      const stored = await this.#callPort(
        (arg) => this.storagePort.put(arg), {
          tenantId: rec.tenantId, exportId: rec.exportId,
          format: rec.format, content, contentHash,
          recordCount: records.length });
      if (!stored || !isText(stored.storageRef, 3, 512)
        || stored.sizeBytes !== sizeBytes) {
        // অর্ধেক/অমিল সংরক্ষণ সফল নয়; মোছার চেষ্টা করে ব্যর্থ।
        if (stored?.storageRef) {
          try {
            await this.#callPort((arg) => this.storagePort.delete(arg),
              { tenantId: rec.tenantId, exportId: rec.exportId,
                storageRef: stored.storageRef });
          } catch { /* ব্যর্থ অবস্থাই সৎ উত্তর */ }
        }
        throw new Error("storage_mismatch");
      }
      rec.storageRef = stored.storageRef;
      rec.recordCount = records.length;
      rec.excludedOtherRecordCount = excludedOther;
      rec.sensitiveFieldCount = counter.count;
      rec.sizeBytes = sizeBytes; rec.contentHash = contentHash;
      rec.failureReason = null; rec.status = "ready";
      rec.expiryTick = this.clock() + this.expiryWindowTicks;
      rec.deletionState = "none"; rec.revision++;
      this.#audit(actor, "data_export.ready", rec.exportId);
      return { ...this.#view(actor, rec), alreadyProcessed: false };
    } catch {
      // মাঝপথে ব্যর্থতা: অর্ধেক ফাইল প্রস্তুত বলে দেখানো হয় না।
      if (rec.status === "processing") {
        rec.status = "failed";
        rec.failureReason = "processing_failed";
        rec.storageRef = null; rec.revision++;
      }
      this.#audit(actor, "data_export.failed", rec.exportId, "failed");
      return { ...this.#view(actor, rec), alreadyProcessed: false };
    }
  }

  // ---- নামানো: অনুরোধকারীর সঙ্গে বাঁধা, একক-ব্যবহারের লিংক ----
  async downloadExport(actor, exportId) {
    this.#actor(actor);
    const rec = this.#job(actor, exportId);
    if (rec.requestedBy !== actor.actorId) fail("NOT_FOUND", 404);
    this.#writable();
    if (rec.status === "expired") fail("EXPORT_EXPIRED", 410);
    if (rec.status === "link_issued")
      fail("LINK_ALREADY_ISSUED", 409);
    if (rec.status !== "ready") fail("EXPORT_NOT_READY", 503);
    if (!this.deliveryBound()) fail("DELIVERY_UNBOUND", 503);
    const grantId = randomUUID();
    let issued;
    try {
      issued = await this.#callPort(this.deliveryPort, {
        tenantId: rec.tenantId, exportId: rec.exportId,
        storageRef: rec.storageRef, requesterId: rec.requestedBy,
        grantId });
    } catch {
      this.#audit(actor, "data_export.delivery_failed",
        rec.exportId, "failed");
      fail("DELIVERY_FAILED", 503);
    }
    if (!issued || typeof issued.downloadUrl !== "string"
      || !issued.downloadUrl.startsWith("https://")
      || !isText(issued.deliveryRef, 3, 512)) {
      this.#audit(actor, "data_export.delivery_failed",
        rec.exportId, "failed");
      fail("DELIVERY_FAILED", 503);
    }
    rec.grantHash = digest(grantId);
    rec.deliveryRef = issued.deliveryRef;
    rec.status = "link_issued"; rec.revision++;
    this.#audit(actor, "data_export.link_issued", rec.exportId);
    return { exportId: rec.exportId, status: rec.status,
      downloadUrl: issued.downloadUrl, format: rec.format,
      recordCount: rec.recordCount, sizeBytes: rec.sizeBytes,
      contentHash: rec.contentHash, singleUse: true,
      auditChain: false };
  }

  // ---- প্রত্যাহার: কিল-সুইচেও চলবে; নামানো সঙ্গে সঙ্গে বন্ধ ----
  async #deleteStored(rec) {
    if (!rec.storageRef) return "not_needed";
    if (!this.storageBound()) return "pending";
    try {
      const result = await this.#callPort(
        (arg) => this.storagePort.delete(arg), {
          tenantId: rec.tenantId, exportId: rec.exportId,
          storageRef: rec.storageRef });
      if (result?.deleted === true) {
        rec.storageRef = null;
        return "confirmed";
      }
      return "pending";
    } catch { return "pending"; }
  }
  async revokeExport(actor, exportId, body = {}) {
    this.#actor(actor);
    this.#body(body, ["reason", "expectedRevision"]);
    // কর্মী ভূমিকায় grant বাঁধা না থাকলে স্পষ্ট denied।
    if (STAFF_ROLES.includes(actor.role) && !this.#isStaff(actor))
      fail("FORBIDDEN", 403);
    const rec = this.#job(actor, exportId);
    const ownRevoke = rec.requestedBy === actor.actorId;
    const adminRevoke = actor.role === "tenant_admin"
      && rec.subjectType === "tenant";
    const staffRevoke = actor.role === "super_admin"
      && this.#isStaff(actor);
    if (!ownRevoke && !adminRevoke && !staffRevoke)
      fail("FORBIDDEN", 403);
    if (!ownRevoke && !isText(body.reason, 3, 500))
      fail("REASON_REQUIRED");
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    if (rec.status === "revoked")
      return { ...this.#view(actor, rec), alreadyRevoked: true };
    if (rec.status === "processing") fail("INVALID_STATE", 409);
    // কিল-সুইচে নতুন রপ্তানি বন্ধ, প্রত্যাহার বন্ধ নয়।
    rec.deletionState = await this.#deleteStored(rec);
    rec.status = rec.deletionState === "pending"
      ? "deletion_pending" : "revoked";
    rec.grantHash = null; rec.revision++;
    this.#audit(actor, "data_export.revoked", rec.exportId,
      rec.deletionState === "pending" ? "deletion_pending" : "ok");
    return { ...this.#view(actor, rec), alreadyRevoked: false };
  }
  // হোস্ট কর্মীর কাজ: মেয়াদোত্তীর্ণ ফাইল মোছা; পথে প্রকাশিত নয়।
  async expireDue() {
    let expired = 0, deletionPending = 0;
    for (const rec of this.jobs.values()) {
      const before = rec.status;
      this.#expireIfDue(rec);
      if (rec.status === "expired"
        && rec.deletionState === "pending") {
        rec.deletionState = await this.#deleteStored(rec);
        if (rec.deletionState === "pending") deletionPending++;
        rec.revision++;
      }
      if (before !== "expired" && rec.status === "expired") expired++;
    }
    return { expired, deletionPending, auditChain: false };
  }

  screenData(actor, exportId = null) {
    this.#actor(actor);
    const list = this.listExports(actor);
    const selected = exportId ? this.getExport(actor, exportId)
      : (list.exports[0] ?? null);
    return { role: actor.role, actorId: actor.actorId,
      isStaff: this.#isStaff(actor), exports: list.exports,
      selected, scopes: [...EXPORT_SCOPES],
      formats: [...EXPORT_FORMATS], writesFrozen: this.#frozen(),
      collectorBound: this.collectorBound(),
      storageBound: this.storageBound(),
      deliveryBound: this.deliveryBound(), auditChain: false };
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
    for (const j of own) this.#expireIfDue(j);
    const byStatus = {};
    for (const s of EXPORT_STATES) byStatus[s] = 0;
    for (const j of own) byStatus[j.status]++;
    return { exports: own.length, byStatus,
      recordsExported: own.reduce(
        (n, j) => n + (j.recordCount ?? 0), 0),
      excludedOtherRecords: own.reduce(
        (n, j) => n + j.excludedOtherRecordCount, 0),
      sensitiveFieldsHandled: own.reduce(
        (n, j) => n + j.sensitiveFieldCount, 0),
      collectorBound: this.collectorBound(),
      storageBound: this.storageBound(),
      deliveryBound: this.deliveryBound(),
      writesFrozen: this.#frozen(), auditChain: false,
      customers: 0, revenue: 0, pilot: 0 };
  }
}

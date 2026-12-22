// ধাপ ৯৯৬–১০০০ সাইট রপ্তানি মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স
// সেবা: উৎপাদনে Map-এর জায়গায় টেবিল বসবে, অবস্থা-যন্ত্র ও
// অনুমতির নিয়মই চুক্তি। মূল নীতি: মালিক শুধু নিজ ভাড়াটের নিজ
// সাইট রপ্তানি করতে পারেন (শারীরিক দোকান, হোটেল, ভ্রমণ,
// রেস্তোরাঁ, রিয়েল-এস্টেটসহ); অন্যের সাইট/রেকর্ড সব পথে
// NOT_FOUND। গোপন চাবি, পাসওয়ার্ড হ্যাশ, টোকেন ও অন্য
// ব্যবহারকারীর ব্যক্তিগত তথ্য প্যাকেজে কখনো নয়। সাইট-যাচাই,
// সংগ্রাহক বা সংরক্ষণ পোর্ট অসংযুক্ত হলে সৎ pending/503 — ভুয়া
// প্যাকেজ, ভুয়া নামানোর লিংক বা ভুয়া "ready" কখনো নয়।
// নামানোর টোকেন শুধু হ্যাশ আকারে থাকে, একবারের ও প্রত্যাহারযোগ্য।
import { createHash, randomBytes, randomUUID, timingSafeEqual }
  from "node:crypto";
import { fail } from "./errors.js";

// ভূমিকা শুধু tenant সদস্যপদ থেকে; কর্মী ভূমিকা staffGrant
// বাঁধা না থাকলে denied। কর্মীরা রপ্তানি/নামানো পারেন না —
// নিজ ভাড়াটের অডিট/হিসাব পর্যবেক্ষণ ও (super_admin) প্রত্যাহার।
export const SITE_EXPORT_ROLES = Object.freeze([
  "site_owner", "tenant_admin", "site_admin", "readonly_member",
  "guest", "ops_observer", "super_admin", "security_reviewer",
]);
export const STAFF_ROLES = Object.freeze(
  ["ops_observer", "super_admin", "security_reviewer"]);
export const WRITE_ROLES = Object.freeze(
  ["site_owner", "tenant_admin", "site_admin"]);
export const READ_ROLES = Object.freeze([...WRITE_ROLES, "readonly_member"]);
export const EXPORT_STATES = Object.freeze([
  "pending", "processing", "ready", "failed", "expired",
  "revoked", "deletion_pending",
]);
export const EXPORT_FORMATS = Object.freeze(["json", "csv_manifest"]);
// শারীরিক বাণিজ্যের সাইট অনুমোদিত; বাদ শুধু ডেটিং, জুয়া/বাজি,
// নিষিদ্ধ পণ্য/সেবা ও শিশু-ক্ষতিকর বিষয়।
export const SITE_KINDS = Object.freeze([
  "physical_store", "hotel", "travel", "restaurant", "real_estate",
  "blog", "course", "ebook", "company", "portfolio", "community",
  "job_board", "classified", "news", "nonprofit", "general",
]);
export const EXCLUDED_SITE_KINDS = Object.freeze([
  "dating", "gambling", "betting", "prohibited_goods",
  "prohibited_services", "child_harmful",
]);
export const ITEM_KINDS = Object.freeze([
  "page", "post", "product", "media_file", "structure", "settings",
  "menu", "form", "category", "listing",
]);
const EXCLUDED_ITEM_KINDS = new Set([
  "secret", "credential", "personal_data", "payment_credential",
  "session", "audit_internal",
]);
const HARMFUL_EXT = new Set(["exe", "php", "sh", "bat", "com", "msi",
  "dll", "scr", "ps1", "vbs", "jar"]);
const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "staffGrant", "isAdmin", "superAdmin", "status", "state",
  "siteId", "site_id", "ownerId", "requestedBy", "downloadUrl",
  "downloadToken", "tokenHash", "storageRef", "fileId",
  "itemCount", "excludedCount", "auditChain", "writesEnabled",
  "killSwitch", "siteKind", "onBehalfOf", "exportId"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/;
const SECRET_VALUE_RE =
  /(password\s*[:=]|passwd\s*[:=]|api[_-]?key\s*[:=]|bearer\s+[A-Za-z0-9]|private[_-]?key|-----BEGIN|token\s*[:=])/i;
const DROP_PARTS = ["password", "passwd", "token", "secret", "apikey",
  "privatekey", "otp", "session", "cookie", "authorization",
  "recoverycode", "cvv", "cardnumber", "bankaccount", "credential",
  "hash",
  // অন্যের ব্যক্তিগত তথ্য ঢাকা নয়, পুরোপুরি বাদ।
  "email", "phone", "mobile", "nid", "passport", "address",
  "dateofbirth", "dob", "ipaddress", "customername", "guestname",
  "visitor", "userid", "ownerid", "customerid", "tenantid",
  // সংরক্ষণ-সূত্র, স্বাক্ষরিত লিংক ও platform অভ্যন্তরীণ ক্ষেত্র।
  "storageref", "signedurl", "downloadurl", "internalref",
  "platforminternal"];
const normKey = (k) => String(k).toLowerCase().replace(/[^a-z0-9]/g, "");
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max
  && !/[\u0000-\u001f]/.test(v);
const digest = (v) => createHash("sha256")
  .update(typeof v === "string" ? v : JSON.stringify(v)).digest("hex");

export class SiteExportService {
  // পোর্ট চুক্তি (হোস্ট বাঁধবে; অসংযুক্ত = সৎ pending/503):
  // sitePort: async ({tenantId, siteId}) =>
  //   {tenantId, siteId, siteKind, title} | null — মালিকানা যাচাই;
  //   অন্য ভাড়াটের সাইট ফিরলেও সেবা NOT_FOUND দেয়।
  // collectorPort: async ({tenantId, siteId, format}) =>
  //   {items: [{kind, ref, tenantId, siteId, fields, fileName?,
  //   missing?}]} — চিহ্নহীন/অন্যের আইটেম সেবা বাদ দেয় ও গোনে।
  // storagePort: {put, get, delete} — put => {storageRef, sizeBytes},
  //   get => {content}, delete => {deleted:true}।
  // clock: হোস্টের যৌক্তিক টিক; মেয়াদের সময়-প্রতিশ্রুতি নেই।
  constructor({ writesEnabled = true, killSwitch = null,
    sitePort = null, collectorPort = null, storagePort = null,
    clock = () => Date.now(), expiryWindowTicks = 86400000,
    portTimeoutMs = 30000, maxExportsPerTenant = 1000,
    maxActivePerSite = 3, maxItems = 10000,
    maxContentBytes = 5000000, maxAttempts = 3,
    maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.sitePort = sitePort;
    this.collectorPort = collectorPort;
    this.storagePort = storagePort;
    this.clock = clock;
    this.expiryWindowTicks = expiryWindowTicks;
    this.portTimeoutMs = portTimeoutMs;
    this.maxExportsPerTenant = maxExportsPerTenant;
    this.maxActivePerSite = maxActivePerSite;
    this.maxItems = maxItems;
    this.maxContentBytes = maxContentBytes;
    this.maxAttempts = maxAttempts;
    this.maxAuditRows = maxAuditRows;
    this.exports = new Map(); // `${tenantId}\0${exportId}` -> record
    this.byRequestKey = new Map();
    this.audit = []; this.auditDropped = 0; this.seq = 0;
  }
  siteBound() { return typeof this.sitePort === "function"; }
  collectorBound() { return typeof this.collectorPort === "function"; }
  storageBound() {
    return !!this.storagePort
      && typeof this.storagePort.put === "function"
      && typeof this.storagePort.get === "function"
      && typeof this.storagePort.delete === "function";
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !SITE_EXPORT_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    return actor;
  }
  #isStaff(actor) {
    return STAFF_ROLES.includes(actor.role) && actor.staffGrant === true;
  }
  #staff(actor, ...roles) {
    this.#actor(actor);
    if (!this.#isStaff(actor) || !roles.includes(actor.role))
      fail("FORBIDDEN", 403);
  }
  #frozen() {
    if (this.writesEnabled === false) return true;
    if (!this.killSwitch) return false;
    try {
      // প্রচলিত ধাঁচ: killSwitch.isEnabled("site_export");
      // সরল ফাংশন আকারও চলবে। ভুলে বন্ধ ধরাই নিরাপদ।
      if (typeof this.killSwitch === "function")
        return this.killSwitch() === true;
      return this.killSwitch.isEnabled("site_export") === false;
    } catch { return true; }
  }
  #checkBody(body, allowed) {
    if (!body || typeof body !== "object" || Array.isArray(body))
      fail("VALIDATION");
    for (const k of Object.keys(body)) {
      if (FORBIDDEN_BODY.includes(k)) fail("FORBIDDEN_FIELD");
      if (!allowed.includes(k)) fail("VALIDATION");
    }
  }
  #audit(actor, action, targetId, outcome = "ok") {
    this.audit.push({ seq: ++this.seq, tenantId: actor.tenantId,
      actorId: actor.actorId, role: actor.role, action,
      targetId: targetId ?? null, outcome });
    if (this.audit.length > this.maxAuditRows) {
      const removed = this.audit.length - this.maxAuditRows;
      this.audit.splice(0, removed);
      this.auditDropped += removed;
    }
  }
  async #port(fn, arg) {
    let timer;
    try {
      return await Promise.race([fn(arg),
        new Promise((_, rej) => {
          timer = setTimeout(() => rej(new Error("timeout")),
            this.portTimeoutMs);
        })]);
    } finally { clearTimeout(timer); }
  }
  // নিজ সাইট যাচাই: পোর্ট অসংযুক্ত 503, অন্য ভাড়াটে/অজানা
  // সাইট NOT_FOUND (অস্তিত্ব ফাঁস নয়), বাদ-ধরনের সাইট আলাদা ত্রুটি।
  async #site(actor, siteId) {
    this.#actor(actor);
    if (!ID_RE.test(siteId ?? "")) fail("NOT_FOUND", 404);
    if (!this.siteBound()) fail("SITE_DIRECTORY_UNBOUND", 503);
    let site;
    try {
      site = await this.#port(this.sitePort,
        { tenantId: actor.tenantId, siteId });
    } catch { fail("SITE_DIRECTORY_UNBOUND", 503); }
    if (!site || site.tenantId !== actor.tenantId
      || site.siteId !== siteId) {
      this.#audit(actor, "site_export.site_denied", null, "not_found");
      fail("NOT_FOUND", 404);
    }
    if (EXCLUDED_SITE_KINDS.includes(site.siteKind))
      fail("SITE_KIND_EXCLUDED", 403);
    if (!SITE_KINDS.includes(site.siteKind)) fail("VALIDATION");
    return site;
  }
  #requireRole(actor, roles) {
    if (this.#isStaff(actor) || !roles.includes(actor.role))
      fail("FORBIDDEN", 403);
  }
  #find(actor, siteId, exportId) {
    const rec = this.exports.get(`${actor.tenantId}\0${exportId}`);
    if (!rec || rec.siteId !== siteId) fail("NOT_FOUND", 404);
    this.#expire(rec);
    return rec;
  }
  #expire(rec) {
    if (["ready"].includes(rec.status) && rec.expiryTick !== null
      && this.clock() > rec.expiryTick) {
      rec.status = "expired"; rec.tokenHash = null;
      rec.deletionState = rec.storageRef ? "pending" : "not_needed";
      rec.revision += 1;
    }
  }
  #view(rec) {
    return { exportId: rec.exportId, siteId: rec.siteId,
      siteKind: rec.siteKind, format: rec.format, status: rec.status,
      requestedBy: rec.requestedBy, itemCount: rec.itemCount,
      excludedCount: rec.exclusions.length,
      exclusions: rec.exclusions.map((e) => ({ ...e })),
      sensitiveFieldCount: rec.sensitiveFieldCount,
      checksum: rec.checksum, sizeBytes: rec.sizeBytes,
      pendingReason: rec.pendingReason,
      failureReason: rec.failureReason, attempts: rec.attempts,
      downloadAvailable: rec.status === "ready" && !rec.tokenIssued,
      tokenIssued: rec.tokenIssued,
      deletionState: rec.deletionState, revision: rec.revision,
      auditChain: false };
  }
  async requestExport(actor, siteId, body = {}) {
    this.#actor(actor); this.#requireRole(actor, WRITE_ROLES);
    const site = await this.#site(actor, siteId);
    if (this.#frozen()) fail("MODULE_DISABLED", 503);
    this.#checkBody(body, ["format", "clientRequestKey"]);
    const format = body.format ?? "json";
    if (!EXPORT_FORMATS.includes(format)
      || !KEY_RE.test(body.clientRequestKey ?? "")) fail("VALIDATION");
    const key = `${actor.tenantId}\0${actor.actorId}\0${body.clientRequestKey}`;
    const payloadHash = digest({ siteId, format });
    const priorId = this.byRequestKey.get(key);
    if (priorId) {
      const prior = this.exports.get(`${actor.tenantId}\0${priorId}`);
      if (prior.payloadHash !== payloadHash) fail("EXPORT_CONFLICT", 409);
      return { ...this.#view(prior), deduplicated: true };
    }
    const mine = [...this.exports.values()]
      .filter((r) => r.tenantId === actor.tenantId);
    if (mine.length >= this.maxExportsPerTenant) fail("LIMIT_REACHED", 429);
    const active = mine.filter((r) => r.siteId === siteId
      && ["pending", "processing", "ready"].includes(r.status));
    if (active.length >= this.maxActivePerSite) fail("LIMIT_REACHED", 429);
    const rec = { exportId: randomUUID(), tenantId: actor.tenantId,
      siteId, siteKind: site.siteKind, format, status: "pending",
      requestedBy: actor.actorId, clientRequestKey: body.clientRequestKey,
      payloadHash, itemCount: null, exclusions: [],
      sensitiveFieldCount: 0, checksum: null, sizeBytes: null,
      storageRef: null, pendingReason: this.collectorBound()
        && this.storageBound() ? null : "port_unbound",
      failureReason: null, attempts: 0, expiryTick: null,
      tokenHash: null, tokenIssued: false, tokenConsumed: false,
      deletionState: "not_needed", revision: 1 };
    this.exports.set(`${actor.tenantId}\0${rec.exportId}`, rec);
    this.byRequestKey.set(key, rec.exportId);
    this.#audit(actor, "site_export.requested", rec.exportId);
    return { ...this.#view(rec), deduplicated: false };
  }
  async listExports(actor, siteId) {
    this.#actor(actor); this.#requireRole(actor, READ_ROLES);
    await this.#site(actor, siteId);
    const rows = [...this.exports.values()]
      .filter((r) => r.tenantId === actor.tenantId && r.siteId === siteId)
      .map((r) => { this.#expire(r); return this.#view(r); });
    return { exports: rows, count: rows.length, auditChain: false };
  }
  async getExport(actor, siteId, exportId) {
    this.#actor(actor); this.#requireRole(actor, READ_ROLES);
    await this.#site(actor, siteId);
    return this.#view(this.#find(actor, siteId, exportId));
  }
  #sanitize(value, counter, depth = 0) {
    if (depth > 6) { counter.n += 1; return null; }
    if (Array.isArray(value))
      return value.slice(0, 1000)
        .map((v) => this.#sanitize(v, counter, depth + 1));
    if (value && typeof value === "object") {
      const out = {};
      for (const [k, v] of Object.entries(value).slice(0, 200)) {
        const nk = normKey(k);
        if (DROP_PARTS.some((p) => nk.includes(p))) {
          counter.n += 1; continue;
        }
        out[k] = this.#sanitize(v, counter, depth + 1);
      }
      return out;
    }
    if (typeof value === "string") {
      if (SECRET_VALUE_RE.test(value)) { counter.n += 1; return "***"; }
      return value.slice(0, 10000);
    }
    if (typeof value === "number" || typeof value === "boolean"
      || value === null) return value;
    counter.n += 1; return null;
  }
  async processExport(actor, siteId, exportId, body = {}) {
    this.#actor(actor); this.#requireRole(actor, WRITE_ROLES);
    await this.#site(actor, siteId);
    this.#checkBody(body, ["expectedRevision"]);
    const rec = this.#find(actor, siteId, exportId);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    if (!["pending", "failed"].includes(rec.status))
      fail("INVALID_STATE", 409);
    if (this.#frozen()) fail("MODULE_DISABLED", 503);
    if (!this.collectorBound() || !this.storageBound()) {
      rec.pendingReason = "port_unbound";
      this.#audit(actor, "site_export.process_blocked", rec.exportId,
        "port_unbound");
      return { ...this.#view(rec), blocked: "port_unbound" };
    }
    if (rec.attempts >= this.maxAttempts) fail("LIMIT_REACHED", 429);
    rec.attempts += 1; rec.status = "processing";
    rec.failureReason = null; rec.pendingReason = null;
    try {
      const got = await this.#port(this.collectorPort,
        { tenantId: actor.tenantId, siteId, format: rec.format });
      const items = Array.isArray(got?.items) ? got.items : null;
      if (!items) throw new Error("collector_shape");
      if (items.length > this.maxItems) {
        rec.status = "failed"; rec.failureReason = "too_large";
        rec.exclusions = []; rec.revision += 1;
        this.#audit(actor, "site_export.failed", rec.exportId, "too_large");
        return { ...this.#view(rec), blocked: null };
      }
      const counter = { n: 0 };
      const included = []; const exclusions = [];
      const seenRefs = new Set();
      for (const item of items) {
        const kind = item?.kind;
        const exclude = (reason) => exclusions.push(
          { itemKind: typeof kind === "string" ? kind : "unknown", reason });
        if (!item || item.tenantId !== actor.tenantId
          || item.siteId !== siteId) { exclude("other_owner"); continue; }
        if (EXCLUDED_ITEM_KINDS.has(kind)) { exclude("excluded_kind"); continue; }
        if (!ITEM_KINDS.includes(kind) || !isText(item.ref, 1, 256)
          || (item.fields !== undefined
            && (!item.fields || typeof item.fields !== "object"
              || Array.isArray(item.fields)))) {
          exclude("invalid_item"); continue;
        }
        if (seenRefs.has(`${kind}\0${item.ref}`)) {
          exclude("duplicate_ref"); continue;
        }
        seenRefs.add(`${kind}\0${item.ref}`);
        if (item.missing === true) { exclude("missing_file"); continue; }
        const ext = String(item.fileName ?? item.fields?.fileName ?? "")
          .split(".").pop()
          .toLowerCase();
        if ((item.fileName ?? item.fields?.fileName)
          && HARMFUL_EXT.has(ext)) {
          exclude("harmful_file"); continue;
        }
        included.push({ kind, ref: item.ref,
          fields: this.#sanitize(item.fields ?? {}, counter) });
      }
      included.sort((a, b) => `${a.kind}\0${a.ref}`
        .localeCompare(`${b.kind}\0${b.ref}`));
      const content = rec.format === "csv_manifest"
        ? ["kind,ref", ...included.map((i) =>
          `${i.kind},${JSON.stringify(i.ref)}`)].join("\n")
        : JSON.stringify({ siteId, siteKind: rec.siteKind,
          format: rec.format, itemCount: included.length,
          excludedCount: exclusions.length, items: included });
      const bytes = Buffer.byteLength(content, "utf8");
      if (bytes > this.maxContentBytes) {
        rec.status = "failed"; rec.failureReason = "too_large";
        rec.revision += 1;
        this.#audit(actor, "site_export.failed", rec.exportId, "too_large");
        return { ...this.#view(rec), blocked: null };
      }
      const checksum = digest(content);
      const put = await this.#port(
        (arg) => this.storagePort.put(arg),
        { tenantId: actor.tenantId, exportId: rec.exportId,
          format: rec.format, content, checksum,
          itemCount: included.length });
      if (!put || !isText(put.storageRef, 1, 512)
        || put.sizeBytes !== bytes) {
        // অর্ধেক/অমিল সংরক্ষণ সফল নয়; মোছার চেষ্টা করে ব্যর্থ।
        if (put?.storageRef) {
          try {
            await this.#port((arg) => this.storagePort.delete(arg),
              { tenantId: actor.tenantId, exportId: rec.exportId,
                storageRef: put.storageRef });
          } catch { /* ব্যর্থ অবস্থাই সৎ উত্তর */ }
        }
        throw new Error("storage_shape");
      }
      rec.storageRef = put.storageRef; rec.sizeBytes = bytes;
      rec.checksum = checksum; rec.itemCount = included.length;
      rec.exclusions = exclusions;
      rec.sensitiveFieldCount = counter.n;
      rec.expiryTick = this.clock() + this.expiryWindowTicks;
      rec.status = "ready"; rec.revision += 1;
      this.#audit(actor, "site_export.ready", rec.exportId);
      return { ...this.#view(rec), blocked: null };
    } catch (e) {
      if (e?.code) throw e;
      rec.status = "failed"; rec.failureReason = "preparation_failed";
      rec.storageRef = null; rec.checksum = null; rec.revision += 1;
      this.#audit(actor, "site_export.failed", rec.exportId, "failed");
      return { ...this.#view(rec), blocked: null };
    }
  }
  async downloadExport(actor, siteId, exportId) {
    this.#actor(actor); this.#requireRole(actor, WRITE_ROLES);
    await this.#site(actor, siteId);
    const rec = this.#find(actor, siteId, exportId);
    // নামানোর টোকেন শুধু অনুরোধকারীর; অন্য মালিক-ভূমিকার
    // কাছেও অস্তিত্বহীন।
    if (rec.requestedBy !== actor.actorId) fail("NOT_FOUND", 404);
    if (this.#frozen()) fail("MODULE_DISABLED", 503);
    if (rec.status === "expired") fail("EXPORT_EXPIRED", 410);
    if (rec.status !== "ready") fail("EXPORT_NOT_READY", 409);
    if (!this.storageBound()) fail("PORT_UNBOUND", 503);
    if (rec.tokenIssued) fail("TOKEN_ALREADY_ISSUED", 409);
    const token = randomBytes(32).toString("hex");
    rec.tokenHash = digest(token); rec.tokenIssued = true;
    rec.revision += 1;
    this.#audit(actor, "site_export.token_issued", rec.exportId);
    // টোকেন একবারই দেখানো হয়; সংরক্ষণে শুধু হ্যাশ।
    return { exportId: rec.exportId, downloadToken: token,
      checksum: rec.checksum, sizeBytes: rec.sizeBytes,
      format: rec.format, auditChain: false };
  }
  async redeemDownload(actor, siteId, exportId, body = {}) {
    this.#actor(actor); this.#requireRole(actor, WRITE_ROLES);
    await this.#site(actor, siteId);
    this.#checkBody(body, ["token"]);
    const rec = this.#find(actor, siteId, exportId);
    if (rec.requestedBy !== actor.actorId) fail("NOT_FOUND", 404);
    if (this.#frozen()) fail("MODULE_DISABLED", 503);
    if (rec.status === "expired") fail("EXPORT_EXPIRED", 410);
    if (rec.status !== "ready" || !rec.tokenHash || rec.tokenConsumed
      || !isText(body.token, 16, 256)) fail("TOKEN_INVALID", 403);
    const given = Buffer.from(digest(body.token), "hex");
    const stored = Buffer.from(rec.tokenHash, "hex");
    if (given.length !== stored.length
      || !timingSafeEqual(given, stored)) {
      this.#audit(actor, "site_export.token_denied", rec.exportId, "denied");
      fail("TOKEN_INVALID", 403);
    }
    if (!this.storageBound()) fail("PORT_UNBOUND", 503);
    let got;
    try {
      got = await this.#port((arg) => this.storagePort.get(arg),
        { tenantId: actor.tenantId, exportId: rec.exportId,
          storageRef: rec.storageRef });
    } catch { fail("PORT_UNBOUND", 503); }
    if (!got || typeof got.content !== "string") fail("PORT_UNBOUND", 503);
    if (digest(got.content) !== rec.checksum) {
      this.#audit(actor, "site_export.checksum_mismatch", rec.exportId,
        "mismatch");
      fail("CHECKSUM_MISMATCH", 409);
    }
    rec.tokenConsumed = true; rec.tokenHash = null; rec.revision += 1;
    this.#audit(actor, "site_export.downloaded", rec.exportId);
    return { exportId: rec.exportId, format: rec.format,
      content: got.content, checksum: rec.checksum,
      sizeBytes: rec.sizeBytes, auditChain: false };
  }
  async verifyChecksum(actor, siteId, exportId, body = {}) {
    this.#actor(actor); this.#requireRole(actor, READ_ROLES);
    await this.#site(actor, siteId);
    this.#checkBody(body, ["checksum"]);
    const rec = this.#find(actor, siteId, exportId);
    if (!rec.checksum) fail("EXPORT_NOT_READY", 409);
    const matches = isText(body.checksum, 64, 64)
      && body.checksum.toLowerCase() === rec.checksum;
    return { exportId: rec.exportId, matches,
      checksum: rec.checksum, auditChain: false };
  }
  async revokeExport(actor, siteId, exportId, body = {}) {
    await this.#site(actor, siteId);
    const staffRevoke = this.#isStaff(actor) && actor.role === "super_admin";
    if (!staffRevoke) this.#requireRole(actor, WRITE_ROLES);
    this.#checkBody(body, ["reason", "expectedRevision"]);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    const rec = this.#find(actor, siteId, exportId);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
    if (["revoked", "deletion_pending", "processing"]
      .includes(rec.status)) fail("INVALID_STATE", 409);
    rec.tokenHash = null;
    if (rec.storageRef && this.storageBound()) {
      try {
        const del = await this.#port(
          (arg) => this.storagePort.delete(arg),
          { tenantId: actor.tenantId, exportId: rec.exportId,
            storageRef: rec.storageRef });
        if (del?.deleted !== true) throw new Error("delete_shape");
        rec.deletionState = "confirmed"; rec.status = "revoked";
        rec.storageRef = null;
      } catch {
        rec.deletionState = "pending"; rec.status = "deletion_pending";
      }
    } else if (rec.storageRef) {
      rec.deletionState = "pending"; rec.status = "deletion_pending";
    } else {
      rec.deletionState = "not_needed"; rec.status = "revoked";
    }
    rec.revision += 1;
    this.#audit(actor, "site_export.revoked", rec.exportId, rec.status);
    return this.#view(rec);
  }
  // হোস্ট কর্মীর কাজ: মেয়াদোত্তীর্ণ প্যাকেজের ফাইল মোছা;
  // পথে প্রকাশিত নয়। মোছা প্রমাণিত না হলে pending-ই থাকে।
  async expireDue() {
    let expired = 0, deletionPending = 0;
    for (const rec of this.exports.values()) {
      const before = rec.status;
      this.#expire(rec);
      if (before !== "expired" && rec.status === "expired") expired++;
      if (rec.status === "expired" && rec.deletionState === "pending") {
        if (this.storageBound() && rec.storageRef) {
          try {
            const del = await this.#port(
              (arg) => this.storagePort.delete(arg),
              { tenantId: rec.tenantId, exportId: rec.exportId,
                storageRef: rec.storageRef });
            if (del?.deleted === true) {
              rec.deletionState = "confirmed"; rec.storageRef = null;
            }
          } catch { /* pending-ই সৎ অবস্থা */ }
        }
        if (rec.deletionState === "pending") deletionPending++;
        rec.revision += 1;
      }
    }
    return { expired, deletionPending, auditChain: false };
  }
  // অডিট/হিসাব সবসময় নিজ ভাড়াটের সারিতে ছাঁকা — কর্মী হলেও
  // অন্য ভাড়াটের সারি কখনো নয়।
  auditTrail(actor) {
    this.#actor(actor);
    // মালিক-ভূমিকা নিজ ভাড়াটের অডিট দেখেন; কর্মী শুধু
    // staffGrant বাঁধা থাকলে। নিজে-দাবি করা কর্মী denied।
    if (!WRITE_ROLES.includes(actor.role) && !this.#isStaff(actor))
      fail("FORBIDDEN", 403);
    const rows = this.audit
      .filter((r) => r.tenantId === actor.tenantId)
      .map((r) => ({ ...r }));
    return { rows, count: rows.length,
      auditDropped: this.auditDropped, auditChain: false };
  }
  stats(actor) {
    this.#actor(actor);
    if (!this.#isStaff(actor) && !WRITE_ROLES.includes(actor.role))
      fail("FORBIDDEN", 403);
    const mine = [...this.exports.values()]
      .filter((r) => r.tenantId === actor.tenantId);
    const byStatus = {};
    for (const r of mine) {
      this.#expire(r);
      byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
    }
    return { tenantId: actor.tenantId, total: mine.length, byStatus,
      auditRows: this.audit
        .filter((r) => r.tenantId === actor.tenantId).length,
      auditChain: false, customers: 0, revenue: 0, pilot: 0 };
  }
  async screenData(actor, siteId = null) {
    this.#actor(actor);
    let exports = []; let siteKind = null;
    if (siteId) {
      this.#requireRole(actor, READ_ROLES);
      const site = await this.#site(actor, siteId);
      siteKind = site.siteKind;
      exports = (await this.listExports(actor, siteId)).exports;
    }
    return { role: actor.role, actorId: actor.actorId, siteId,
      siteKind, exports, formats: [...EXPORT_FORMATS],
      siteBound: this.siteBound(),
      collectorBound: this.collectorBound(),
      storageBound: this.storageBound(),
      writesFrozen: this.#frozen(), auditChain: false };
  }
}

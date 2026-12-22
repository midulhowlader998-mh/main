// ধাপ ৮৬২–৮৬৫ ট্যাক্সোনমি মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, গাছের নিয়ম ও অনুমতিই চুক্তি।
// মূল নীতি: অন্য ভাড়াটের শ্রেণি ধার করা যায় না (সব পথে NOT_FOUND),
// পদের গাছে বৃত্ত নয় ও গভীরতা সর্বোচ্চ ৫, ব্যবহৃত পদ মোছা নয় —
// প্রত্যাহার বা মিলিয়ে দেওয়া। বিষয়বস্তু ও খোঁজ-সূচি বাইরের পোর্টের;
// পোর্ট অসংযুক্ত/ব্যর্থ/অমিল হলে অবস্থা সৎ `unknown`, ভুয়া
// confirmed/indexed কখনো নয়। খালি শ্রেণি খালিই; বানানো সংখ্যা নেই।
import { fail } from "./errors.js";

// ভূমিকা ভাড়াটে-সদস্যপদ থেকে; কর্মী ভূমিকা (super_admin) শুধু
// staffGrant === true বাঁধা থাকলেই কার্যকর, নইলে denied। দেহ থেকে
// ভূমিকা/grant কখনো আসে না।
export const TAXONOMY_ROLES = Object.freeze([
  "tenant_admin", "editor", "author", "viewer", "super_admin",
]);
export const STAFF_ROLES = Object.freeze(["super_admin"]);
export const TAXONOMY_KINDS = Object.freeze(["hierarchical", "flat"]);
export const TAXONOMY_STATES = Object.freeze(["active", "withdrawn"]);
export const TERM_STATES = Object.freeze(["active", "withdrawn"]);
export const ASSIGNMENT_STATES = Object.freeze(["confirmed", "unknown"]);
export const MAX_DEPTH = 5;

const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "staffGrant", "isAdmin", "superAdmin", "status", "state",
  "depth", "path", "entryCount", "confirmedEntryCount",
  "unknownEntryCount", "termCount", "entryState", "visibility",
  "confirmed", "indexed", "indexState", "indexRef", "mergedInto",
  "createdBy", "assignedBy", "onBehalfOf", "auditChain",
  "writesEnabled", "killSwitch", "contentPortBound", "indexPortBound"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const KEY_RE = /^[a-z0-9][a-z0-9-]{1,63}$/;
const REF_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{1,255}$/;
const MARKUP_RE = /<[^>]*>|javascript:|on\w+\s*=|https?:\/\/|www\./i;
const isText = (v, min, max) =>
  typeof v === "string" && v.trim().length >= min && v.length <= max
  && !/[\u0000-\u001f]/.test(v);
const norm = (v) => v.trim().toLocaleLowerCase("en");

export class TaxonomyService {
  // contentPort: async ({tenantId, entryRef}) =>
  //   {exists:true, tenantId, entryRef, visibility:'published'|'draft'}
  // indexPort: async ({tenantId, taxonomyKey, revision}) =>
  //   {indexed:true, taxonomyKey, revision, indexRef}
  // অসংযুক্ত (null) হলে বাঁধা/সূচির অবস্থা সৎ unknown থাকে।
  constructor({ writesEnabled = true, killSwitch = null,
    contentPort = null, indexPort = null, portTimeoutMs = 5000,
    maxTaxonomiesPerTenant = 100, maxTermsPerTaxonomy = 5000,
    maxAssignmentsPerTerm = 10000, maxAliasesPerTerm = 50,
    maxAuditRows = 5000 } = {}) {
    this.writesEnabled = writesEnabled;
    this.killSwitch = killSwitch;
    this.contentPort = contentPort;
    this.indexPort = indexPort;
    this.portTimeoutMs = portTimeoutMs;
    this.maxTaxonomiesPerTenant = maxTaxonomiesPerTenant;
    this.maxTermsPerTaxonomy = maxTermsPerTaxonomy;
    this.maxAssignmentsPerTerm = maxAssignmentsPerTerm;
    this.maxAliasesPerTerm = maxAliasesPerTerm;
    this.maxAuditRows = maxAuditRows;
    this.taxonomies = new Map(); // `${tenantId}\0${key}` -> record
    this.audit = []; this.auditDropped = 0; this.seq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !TAXONOMY_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    return actor;
  }
  #isStaff(actor) {
    return STAFF_ROLES.includes(actor.role)
      && actor.staffGrant === true;
  }
  #role(actor, ...roles) {
    this.#actor(actor);
    const ok = roles.some((r) => STAFF_ROLES.includes(r)
      ? actor.role === r && this.#isStaff(actor)
      : actor.role === r);
    if (!ok) fail("FORBIDDEN", 403);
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
      try { return this.killSwitch.isEnabled("taxonomy") === false; }
      catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  contentPortBound() { return typeof this.contentPort === "function"; }
  indexPortBound() { return typeof this.indexPort === "function"; }
  #audit(actor, action, targetId, outcome = "ok") {
    this.audit.push({ seq: ++this.seq, tenantId: actor.tenantId,
      actorId: actor.actorId, role: actor.role, action, targetId,
      outcome });
    if (this.audit.length > this.maxAuditRows) {
      const removed = this.audit.length - this.maxAuditRows;
      this.audit.splice(0, removed); this.auditDropped += removed;
    }
  }
  #plain(value, min, max) {
    if (!isText(value, min, max)) fail("VALIDATION");
    if (MARKUP_RE.test(value)) fail("PLAIN_TEXT_ONLY", 422);
    return value.trim();
  }
  #names(body) {
    return { nameBn: this.#plain(body.nameBn, 2, 120),
      nameEn: this.#plain(body.nameEn, 2, 120) };
  }
  #sortOrder(value) {
    if (value === undefined) return 0;
    if (!Number.isInteger(value) || value < 0 || value > 100000)
      fail("VALIDATION");
    return value;
  }
  #expectedRevision(body, rec) {
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== rec.revision)
      fail("REVISION_CONFLICT", 409);
  }
  #reason(body) {
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED", 422);
    return this.#plain(body.reason, 3, 500);
  }
  #mine(actor) {
    return [...this.taxonomies.values()]
      .filter((t) => t.tenantId === actor.tenantId);
  }
  #tax(actor, key) {
    // অন্য ভাড়াটের রেকর্ড এই ভাড়াটের কাছে নেই বলেই উত্তর।
    const rec = typeof key === "string"
      ? this.taxonomies.get(`${actor.tenantId}\0${key}`) : undefined;
    if (!rec) fail("NOT_FOUND", 404);
    // দর্শক প্রত্যাহার করা শ্রেণি দেখে না — আছে বলেও জানে না।
    if (actor.role === "viewer" && rec.status !== "active")
      fail("NOT_FOUND", 404);
    return rec;
  }
  #termRec(tax, slug, followMerged = false) {
    if (typeof slug !== "string") fail("NOT_FOUND", 404);
    const canonical = tax.terms.has(slug) ? slug : tax.aliases.get(slug);
    let rec = canonical ? tax.terms.get(canonical) : undefined;
    if (!rec) fail("NOT_FOUND", 404);
    // মিলিয়ে দেওয়া পদের পুরনো স্লাগ/উপনাম পড়া ও বাঁধায় লক্ষ্যে
    // যায়; লেখার কাজে (বদল/প্রত্যাহার/মোছা) সরাসরি পদই থাকে,
    // যাতে পুরনো স্লাগ দিয়ে লক্ষ্য বদলে না যায়।
    if (followMerged) {
      const seen = new Set([rec.slug]);
      while (rec.mergedInto) {
        rec = tax.terms.get(rec.mergedInto);
        if (!rec || seen.has(rec.slug)) fail("NOT_FOUND", 404);
        seen.add(rec.slug);
      }
    }
    return rec;
  }
  #term(actor, tax, slug) {
    const rec = this.#termRec(tax, slug, true);
    if (actor.role === "viewer" && rec.status !== "active")
      fail("NOT_FOUND", 404);
    return rec;
  }
  #children(tax, slug) {
    return [...tax.terms.values()].filter((t) => t.parentSlug === slug);
  }
  #depth(tax, term) {
    let depth = 1, cur = term;
    const seen = new Set([term.slug]);
    while (cur.parentSlug) {
      cur = tax.terms.get(cur.parentSlug);
      if (!cur || seen.has(cur.slug)) fail("CYCLE", 422);
      seen.add(cur.slug); depth += 1;
    }
    return depth;
  }
  #descendants(tax, slug) {
    const out = new Set(); const stack = [slug];
    while (stack.length) {
      for (const child of this.#children(tax, stack.pop())) {
        if (!out.has(child.slug)) {
          out.add(child.slug); stack.push(child.slug);
        }
      }
    }
    return out;
  }
  #subtreeHeight(tax, slug) {
    const kids = this.#children(tax, slug);
    if (!kids.length) return 1;
    return 1 + Math.max(...kids.map((k) => this.#subtreeHeight(tax, k.slug)));
  }
  #checkParent(actor, tax, termSlug, parentSlug) {
    // termSlug null হলে নতুন পদ; নইলে সরানো/মেলানোর যাচাই।
    if (parentSlug === null || parentSlug === undefined) return null;
    if (tax.kind === "flat") fail("FLAT_TAXONOMY", 422);
    if (!KEY_RE.test(parentSlug ?? "")) fail("VALIDATION");
    if (termSlug && parentSlug === termSlug) fail("CYCLE", 422);
    const parent = this.#termRec(tax, parentSlug);
    if (parent.status !== "active") fail("INVALID_STATE", 409);
    if (termSlug && this.#descendants(tax, termSlug).has(parent.slug))
      fail("CYCLE", 422);
    const height = termSlug ? this.#subtreeHeight(tax, termSlug) : 1;
    if (this.#depth(tax, parent) + height > MAX_DEPTH)
      fail("DEPTH_LIMIT", 422);
    return parent.slug;
  }
  #checkDuplicateName(tax, parentSlug, names, exceptSlug = null) {
    for (const t of tax.terms.values()) {
      if (t.slug === exceptSlug || t.status !== "active"
        || t.parentSlug !== parentSlug) continue;
      if (norm(t.nameBn) === norm(names.nameBn)
        || norm(t.nameEn) === norm(names.nameEn))
        fail("DUPLICATE_TERM", 409);
    }
  }
  #counts(actor, term) {
    const all = [...term.assignments.values()];
    if (actor.role === "viewer") {
      const visible = all.filter((a) => a.state === "confirmed"
        && a.visibility === "published").length;
      // অজানা/খসড়া বাঁধার অস্তিত্ব দর্শকের কাছে প্রকাশ নয়।
      return { entryCount: visible, confirmedEntryCount: visible,
        unknownEntryCount: null };
    }
    const confirmed = all.filter((a) => a.state === "confirmed").length;
    return { entryCount: all.length, confirmedEntryCount: confirmed,
      unknownEntryCount: all.length - confirmed };
  }
  #termView(actor, tax, term) {
    return {
      taxonomyKey: tax.key, slug: term.slug,
      nameBn: term.nameBn, nameEn: term.nameEn,
      parentSlug: term.parentSlug, sortOrder: term.sortOrder,
      status: term.status, mergedInto: term.mergedInto,
      depth: this.#depth(tax, term),
      childCount: this.#children(tax, term.slug)
        .filter((c) => actor.role !== "viewer"
          || c.status === "active").length,
      aliases: [...tax.aliases.entries()]
        .filter(([, s]) => s === term.slug).map(([a]) => a).sort(),
      ...this.#counts(actor, term),
      revision: term.revision,
    };
  }
  #taxView(actor, tax) {
    const terms = [...tax.terms.values()]
      .filter((t) => actor.role !== "viewer" || t.status === "active");
    return {
      key: tax.key, kind: tax.kind,
      nameBn: tax.nameBn, nameEn: tax.nameEn, status: tax.status,
      termCount: terms.length,
      maxDepth: terms.length
        ? Math.max(...terms.map((t) => this.#depth(tax, t))) : 0,
      indexState: tax.indexState, indexReason: tax.indexReason,
      contentPortBound: this.contentPortBound(),
      indexPortBound: this.indexPortBound(),
      revision: tax.revision,
    };
  }
  #tree(actor, tax) {
    const visible = [...tax.terms.values()]
      .filter((t) => actor.role !== "viewer" || t.status === "active");
    const byParent = new Map();
    for (const t of visible) {
      const key = t.parentSlug ?? "";
      if (!byParent.has(key)) byParent.set(key, []);
      byParent.get(key).push(t);
    }
    for (const list of byParent.values())
      list.sort((a, b) => a.sortOrder - b.sortOrder
        || a.slug.localeCompare(b.slug));
    const out = []; const seen = new Set();
    const walk = (parentSlug) => {
      for (const t of byParent.get(parentSlug ?? "") ?? []) {
        if (seen.has(t.slug)) continue;
        seen.add(t.slug);
        out.push(this.#termView(actor, tax, t));
        walk(t.slug);
      }
    };
    walk(null);
    // পিতা প্রত্যাহার/অদৃশ্য হলে পদ হারায় না — শেষে সৎভাবে আসে।
    for (const t of visible)
      if (!seen.has(t.slug)) out.push(this.#termView(actor, tax, t));
    return out;
  }

  createTaxonomy(actor, body = {}) {
    this.#role(actor, "tenant_admin");
    this.#body(body, ["key", "kind", "nameBn", "nameEn"]);
    if (!KEY_RE.test(body.key ?? "")) fail("VALIDATION");
    if (!TAXONOMY_KINDS.includes(body.kind)) fail("VALIDATION");
    const names = this.#names(body);
    const existing = this.taxonomies.get(`${actor.tenantId}\0${body.key}`);
    if (existing) {
      if (existing.kind === body.kind
        && existing.nameBn === names.nameBn
        && existing.nameEn === names.nameEn)
        return this.#taxView(actor, existing);
      fail("TAXONOMY_EXISTS", 409);
    }
    this.#writable();
    if (this.#mine(actor).length >= this.maxTaxonomiesPerTenant)
      fail("LIMIT_REACHED", 409);
    const rec = { tenantId: actor.tenantId, key: body.key,
      kind: body.kind, ...names, status: "active",
      createdBy: actor.actorId, revision: 1,
      indexState: "unknown", indexReason: "not_checked",
      indexRef: null, terms: new Map(), aliases: new Map() };
    this.taxonomies.set(`${actor.tenantId}\0${body.key}`, rec);
    this.#audit(actor, "taxonomy.create", body.key);
    return this.#taxView(actor, rec);
  }
  listTaxonomies(actor) {
    this.#role(actor, "tenant_admin", "editor", "author", "viewer");
    return { taxonomies: this.#mine(actor)
      .filter((t) => actor.role !== "viewer" || t.status === "active")
      .sort((a, b) => a.key.localeCompare(b.key))
      .map((t) => this.#taxView(actor, t)),
      contentPortBound: this.contentPortBound(),
      indexPortBound: this.indexPortBound(),
      writesFrozen: this.isFrozen(), auditChain: false };
  }
  getTaxonomy(actor, key) {
    this.#role(actor, "tenant_admin", "editor", "author", "viewer");
    const tax = this.#tax(actor, key);
    return { ...this.#taxView(actor, tax), terms: this.#tree(actor, tax) };
  }
  withdrawTaxonomy(actor, key, body = {}) {
    this.#role(actor, "tenant_admin", "super_admin");
    this.#body(body, ["reason", "expectedRevision"]);
    const tax = this.#tax(actor, key);
    this.#expectedRevision(body, tax);
    if (tax.status === "withdrawn") return this.#taxView(actor, tax);
    this.#reason(body);
    tax.status = "withdrawn"; tax.revision += 1;
    this.#audit(actor, "taxonomy.withdraw", tax.key);
    return this.#taxView(actor, tax);
  }
  async reindexTaxonomy(actor, key, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, []);
    const tax = this.#tax(actor, key);
    if (tax.status !== "active") fail("INVALID_STATE", 409);
    this.#writable();
    let reason = null, indexRef = null;
    if (!this.indexPortBound()) reason = "port_unbound";
    else {
      try {
        const echo = await this.#callPort(this.indexPort,
          { tenantId: actor.tenantId, taxonomyKey: tax.key,
            revision: tax.revision });
        if (echo?.indexed === true && echo.taxonomyKey === tax.key
          && echo.revision === tax.revision
          && REF_RE.test(echo.indexRef ?? ""))
          indexRef = echo.indexRef;
        else reason = "port_mismatch";
      } catch { reason = "port_failed"; }
    }
    tax.indexState = indexRef ? "indexed" : "unknown";
    tax.indexReason = reason; tax.indexRef = indexRef;
    this.#audit(actor, "taxonomy.reindex", tax.key,
      indexRef ? "ok" : `unknown:${reason}`);
    return this.#taxView(actor, tax);
  }
  async #callPort(port, arg) {
    let timer;
    try {
      return await Promise.race([port(arg),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("timeout")),
            this.portTimeoutMs);
        })]);
    } finally { clearTimeout(timer); }
  }

  createTerm(actor, key, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["slug", "nameBn", "nameEn", "parentSlug",
      "sortOrder"]);
    const tax = this.#tax(actor, key);
    if (!KEY_RE.test(body.slug ?? "")) fail("VALIDATION");
    const names = this.#names(body);
    const sortOrder = this.#sortOrder(body.sortOrder);
    const parentSlug = body.parentSlug ?? null;
    const existing = tax.terms.get(body.slug);
    if (existing) {
      if (existing.nameBn === names.nameBn
        && existing.nameEn === names.nameEn
        && existing.parentSlug === parentSlug
        && existing.sortOrder === sortOrder)
        return this.#termView(actor, tax, existing);
      fail("TERM_EXISTS", 409);
    }
    if (tax.aliases.has(body.slug)) fail("ALIAS_EXISTS", 409);
    if (tax.status !== "active") fail("INVALID_STATE", 409);
    this.#writable();
    if (tax.terms.size >= this.maxTermsPerTaxonomy)
      fail("LIMIT_REACHED", 409);
    const parent = this.#checkParent(actor, tax, null, parentSlug);
    this.#checkDuplicateName(tax, parent, names);
    const rec = { slug: body.slug, ...names, parentSlug: parent,
      sortOrder, status: "active", mergedInto: null, revision: 1,
      assignments: new Map() };
    tax.terms.set(body.slug, rec); tax.revision += 1;
    this.#audit(actor, "term.create", `${tax.key}/${body.slug}`);
    return this.#termView(actor, tax, rec);
  }
  listTerms(actor, key) {
    this.#role(actor, "tenant_admin", "editor", "author", "viewer");
    const tax = this.#tax(actor, key);
    return { taxonomyKey: tax.key, kind: tax.kind,
      terms: this.#tree(actor, tax),
      contentPortBound: this.contentPortBound(),
      writesFrozen: this.isFrozen(), auditChain: false };
  }
  getTerm(actor, key, slug) {
    this.#role(actor, "tenant_admin", "editor", "author", "viewer");
    const tax = this.#tax(actor, key);
    return this.#termView(actor, tax, this.#term(actor, tax, slug));
  }
  updateTerm(actor, key, slug, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["nameBn", "nameEn", "sortOrder",
      "expectedRevision"]);
    const tax = this.#tax(actor, key);
    const term = this.#termRec(tax, slug);
    if (tax.status !== "active" || term.status !== "active")
      fail("INVALID_STATE", 409);
    this.#writable();
    this.#expectedRevision(body, term);
    const names = { nameBn: body.nameBn === undefined
        ? term.nameBn : this.#plain(body.nameBn, 2, 120),
      nameEn: body.nameEn === undefined
        ? term.nameEn : this.#plain(body.nameEn, 2, 120) };
    const sortOrder = body.sortOrder === undefined
      ? term.sortOrder : this.#sortOrder(body.sortOrder);
    this.#checkDuplicateName(tax, term.parentSlug, names, term.slug);
    Object.assign(term, names, { sortOrder });
    term.revision += 1; tax.revision += 1;
    this.#audit(actor, "term.update", `${tax.key}/${term.slug}`);
    return this.#termView(actor, tax, term);
  }
  moveTerm(actor, key, slug, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["parentSlug", "sortOrder", "expectedRevision"]);
    const tax = this.#tax(actor, key);
    const term = this.#termRec(tax, slug);
    if (tax.status !== "active" || term.status !== "active")
      fail("INVALID_STATE", 409);
    this.#writable();
    this.#expectedRevision(body, term);
    if (!("parentSlug" in body)) fail("VALIDATION");
    const parent = this.#checkParent(actor, tax, term.slug,
      body.parentSlug ?? null);
    this.#checkDuplicateName(tax, parent, term, term.slug);
    term.parentSlug = parent;
    if (body.sortOrder !== undefined)
      term.sortOrder = this.#sortOrder(body.sortOrder);
    term.revision += 1; tax.revision += 1;
    this.#audit(actor, "term.move", `${tax.key}/${term.slug}`);
    return this.#termView(actor, tax, term);
  }
  addAlias(actor, key, slug, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, ["alias"]);
    const tax = this.#tax(actor, key);
    const term = this.#termRec(tax, slug);
    if (!KEY_RE.test(body.alias ?? "")) fail("VALIDATION");
    if (tax.aliases.get(body.alias) === term.slug)
      return this.#termView(actor, tax, term);
    if (tax.terms.has(body.alias) || tax.aliases.has(body.alias))
      fail("ALIAS_EXISTS", 409);
    if (tax.status !== "active" || term.status !== "active")
      fail("INVALID_STATE", 409);
    this.#writable();
    const mine = [...tax.aliases.values()]
      .filter((s) => s === term.slug).length;
    if (mine >= this.maxAliasesPerTerm) fail("LIMIT_REACHED", 409);
    tax.aliases.set(body.alias, term.slug);
    term.revision += 1; tax.revision += 1;
    this.#audit(actor, "term.alias", `${tax.key}/${term.slug}`);
    return this.#termView(actor, tax, term);
  }
  withdrawTerm(actor, key, slug, body = {}) {
    this.#role(actor, "tenant_admin", "super_admin");
    this.#body(body, ["reason", "expectedRevision"]);
    const tax = this.#tax(actor, key);
    const term = this.#termRec(tax, slug);
    this.#expectedRevision(body, term);
    if (term.status === "withdrawn")
      return this.#termView(actor, tax, term);
    this.#reason(body);
    term.status = "withdrawn"; term.revision += 1; tax.revision += 1;
    this.#audit(actor, "term.withdraw", `${tax.key}/${term.slug}`);
    return this.#termView(actor, tax, term);
  }
  deleteTerm(actor, key, slug, body = {}) {
    this.#role(actor, "tenant_admin");
    this.#body(body, ["expectedRevision"]);
    const tax = this.#tax(actor, key);
    const term = this.#termRec(tax, slug);
    this.#expectedRevision(body, term);
    // ব্যবহৃত পদ মোছা নয়: বাঁধা/সন্তান/উপনাম থাকলে প্রত্যাহার
    // বা মিলিয়ে দেওয়াই পথ, অর্ধেক তথ্য রেখে সফল দেখানো নয়।
    if (term.assignments.size > 0
      || this.#children(tax, term.slug).length > 0
      || [...tax.aliases.values()].includes(term.slug))
      fail("TERM_IN_USE", 409);
    this.#writable();
    tax.terms.delete(term.slug); tax.revision += 1;
    this.#audit(actor, "term.delete", `${tax.key}/${term.slug}`);
    return { taxonomyKey: tax.key, slug: term.slug, deleted: true };
  }
  mergeTerm(actor, key, slug, body = {}) {
    this.#role(actor, "tenant_admin");
    this.#body(body, ["targetSlug", "expectedRevision"]);
    const tax = this.#tax(actor, key);
    const source = this.#termRec(tax, slug);
    if (!KEY_RE.test(body.targetSlug ?? "")) fail("VALIDATION");
    const target = this.#termRec(tax, body.targetSlug, true);
    if (source.mergedInto === target.slug)
      return this.#termView(actor, tax, target);
    if (tax.status !== "active" || source.status !== "active"
      || target.status !== "active" || source.slug === target.slug)
      fail("INVALID_STATE", 409);
    this.#writable();
    this.#expectedRevision(body, source);
    if (this.#descendants(tax, source.slug).has(target.slug)
      || this.#descendants(tax, target.slug).has(source.slug))
      fail("CYCLE", 422);
    const children = this.#children(tax, source.slug);
    // সব যাচাই আগে, বদল পরে — অর্ধেক মিলিয়ে ব্যর্থ হওয়া নয়।
    for (const child of children) {
      if (this.#depth(tax, target) + this.#subtreeHeight(tax, child.slug)
        > MAX_DEPTH) fail("DEPTH_LIMIT", 422);
      this.#checkDuplicateName(tax, target.slug, child, child.slug);
    }
    for (const [entryRef, a] of source.assignments) {
      const existing = target.assignments.get(entryRef);
      if (!existing || (existing.state === "unknown"
        && a.state === "confirmed"))
        target.assignments.set(entryRef, { ...a });
    }
    source.assignments.clear();
    for (const child of children) {
      child.parentSlug = target.slug; child.revision += 1;
    }
    for (const [alias, s] of tax.aliases)
      if (s === source.slug) tax.aliases.set(alias, target.slug);
    tax.aliases.set(source.slug, target.slug);
    source.status = "withdrawn"; source.mergedInto = target.slug;
    source.revision += 1; target.revision += 1; tax.revision += 1;
    this.#audit(actor, "term.merge", `${tax.key}/${source.slug}`);
    return this.#termView(actor, tax, target);
  }

  async #checkEntry(actor, entryRef) {
    if (!this.contentPortBound())
      return { state: "unknown", visibility: "unknown",
        reason: "port_unbound" };
    let echo;
    try {
      echo = await this.#callPort(this.contentPort,
        { tenantId: actor.tenantId, entryRef });
    } catch {
      return { state: "unknown", visibility: "unknown",
        reason: "port_failed" };
    }
    // পোর্ট স্পষ্ট বললে বিষয়বস্তু নেই/অন্য ভাড়াটের: NOT_FOUND,
    // অন্য ভাড়াটের অস্তিত্বও ফাঁস নয়।
    if (echo?.exists === false
      || (echo?.tenantId && echo.tenantId !== actor.tenantId))
      fail("NOT_FOUND", 404);
    if (echo?.exists !== true || echo.entryRef !== entryRef
      || !["published", "draft"].includes(echo.visibility))
      return { state: "unknown", visibility: "unknown",
        reason: "port_mismatch" };
    return { state: "confirmed", visibility: echo.visibility,
      reason: null };
  }
  async assignEntry(actor, key, slug, body = {}) {
    this.#role(actor, "tenant_admin", "editor", "author");
    this.#body(body, ["entryRef"]);
    const tax = this.#tax(actor, key);
    const term = this.#termRec(tax, slug, true);
    if (!REF_RE.test(body.entryRef ?? "")) fail("VALIDATION");
    const existing = term.assignments.get(body.entryRef);
    if (existing) return this.#assignmentView(actor, tax, term, existing);
    if (tax.status !== "active" || term.status !== "active")
      fail("INVALID_STATE", 409);
    this.#writable();
    if (term.assignments.size >= this.maxAssignmentsPerTerm)
      fail("LIMIT_REACHED", 409);
    const checked = await this.#checkEntry(actor, body.entryRef);
    const rec = { entryRef: body.entryRef, ...checked,
      assignedBy: actor.actorId };
    term.assignments.set(body.entryRef, rec);
    term.revision += 1; tax.revision += 1;
    this.#audit(actor, "term.assign", `${tax.key}/${term.slug}`,
      checked.state === "confirmed" ? "ok" : `unknown:${checked.reason}`);
    return this.#assignmentView(actor, tax, term, rec);
  }
  #assignmentView(actor, tax, term, a) {
    return { taxonomyKey: tax.key, termSlug: term.slug,
      entryRef: a.entryRef, state: a.state,
      visibility: a.visibility, reason: a.reason,
      ...this.#counts(actor, term) };
  }
  unassignEntry(actor, key, slug, body = {}) {
    this.#role(actor, "tenant_admin", "editor", "author");
    this.#body(body, ["entryRef"]);
    const tax = this.#tax(actor, key);
    const term = this.#termRec(tax, slug, true);
    if (!REF_RE.test(body.entryRef ?? "")) fail("VALIDATION");
    if (!term.assignments.delete(body.entryRef)) fail("NOT_FOUND", 404);
    term.revision += 1; tax.revision += 1;
    this.#audit(actor, "term.unassign", `${tax.key}/${term.slug}`);
    return { taxonomyKey: tax.key, termSlug: term.slug,
      entryRef: body.entryRef, removed: true,
      ...this.#counts(actor, term) };
  }
  listEntries(actor, key, slug) {
    this.#role(actor, "tenant_admin", "editor", "author", "viewer");
    const tax = this.#tax(actor, key);
    const term = this.#term(actor, tax, slug);
    const all = [...term.assignments.values()];
    // খসড়া ও অজানা বাঁধা দর্শকের কাছে নয় — প্রকাশিত নিশ্চিতই শুধু।
    const visible = actor.role === "viewer"
      ? all.filter((a) => a.state === "confirmed"
        && a.visibility === "published")
      : all;
    return { taxonomyKey: tax.key, termSlug: term.slug,
      entries: visible.map((a) => ({ entryRef: a.entryRef,
        state: a.state, visibility: a.visibility, reason: a.reason })),
      ...this.#counts(actor, term),
      contentPortBound: this.contentPortBound(), auditChain: false };
  }
  async recheckEntries(actor, key, slug, body = {}) {
    this.#role(actor, "tenant_admin", "editor");
    this.#body(body, []);
    const tax = this.#tax(actor, key);
    const term = this.#termRec(tax, slug, true);
    this.#writable();
    for (const a of term.assignments.values()) {
      try {
        const checked = await this.#checkEntry(actor, a.entryRef);
        Object.assign(a, checked);
      } catch (e) {
        if (e.code !== "NOT_FOUND") throw e;
        // বিষয়বস্তু হারিয়ে গেলে চুপচাপ মোছা নয়: সৎ unknown।
        Object.assign(a, { state: "unknown", visibility: "unknown",
          reason: "entry_gone" });
      }
    }
    term.revision += 1; tax.revision += 1;
    this.#audit(actor, "term.recheck", `${tax.key}/${term.slug}`);
    return this.listEntries(actor, key, term.slug);
  }

  screenData(actor, key = null) {
    this.#role(actor, "tenant_admin", "editor", "author", "viewer");
    const list = this.listTaxonomies(actor);
    const selected = key
      ? this.getTaxonomy(actor, key)
      : (list.taxonomies[0]
        ? this.getTaxonomy(actor, list.taxonomies[0].key) : null);
    return { role: actor.role, taxonomies: list.taxonomies,
      selected, contentPortBound: this.contentPortBound(),
      indexPortBound: this.indexPortBound(),
      writesFrozen: this.isFrozen() };
  }
  auditTrail(actor) {
    this.#role(actor, "super_admin");
    return { audit: structuredClone(this.audit
        .filter((a) => a.tenantId === actor.tenantId)),
      auditDropped: this.auditDropped, auditChain: false };
  }
  stats(actor) {
    this.#role(actor, "super_admin");
    const mine = this.#mine(actor);
    const terms = mine.flatMap((t) => [...t.terms.values()]);
    const assignments = terms.flatMap((t) => [...t.assignments.values()]);
    return {
      taxonomies: mine.length,
      activeTaxonomies: mine.filter((t) => t.status === "active").length,
      terms: terms.length,
      activeTerms: terms.filter((t) => t.status === "active").length,
      assignments: assignments.length,
      confirmedAssignments: assignments
        .filter((a) => a.state === "confirmed").length,
      unknownAssignments: assignments
        .filter((a) => a.state === "unknown").length,
      indexedTaxonomies: mine
        .filter((t) => t.indexState === "indexed").length,
      unknownIndexTaxonomies: mine
        .filter((t) => t.indexState === "unknown").length,
      contentPortBound: this.contentPortBound(),
      indexPortBound: this.indexPortBound(),
      writesFrozen: this.isFrozen(),
      customers: 0, revenue: 0, pilot: 0, auditChain: false,
    };
  }
}

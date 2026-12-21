// Institution onboarding wizard (steps 206-210): stepwise draft ->
// completed -> ops-approved publication. An incomplete or merely
// completed institution is NEVER public; EIIN is a claim until a
// verification port proves it; subdomain claims are unique and
// reserved/look-alike names are blocked. Structure creation reuses
// the existing InstitutionService through a port (real counts, all
// 10 types), so this module owns the wizard, not the templates.
import { createHash } from "node:crypto";
import { InstitutionService } from "../service.js";
import { fail } from "./errors.js";
import {
  INSTITUTION_TYPE_PROFILES, ONBOARDING_STEPS, ONBOARDING_TYPES,
  RESERVED_SUBDOMAINS, WEBSITE_PAGES,
} from "./catalog.js";

const clone = (v) => structuredClone(v);
const sha = (v) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
const CREATE_LIMIT = 5, CLAIM_LIMIT = 20, WINDOW_MS = 3600_000;

function reqActor(actor) {
  if (!actor || typeof actor.accountId !== "string"
      || !actor.accountId.trim() || actor.accountId.length > 128)
    fail("ACTOR_REQUIRED");
  return actor;
}
const isOps = (a) => a?.isOps === true
  || ["ops", "platform_admin"].includes(a?.role);

function cleanString(v, field, { min = 1, max = 200 } = {}) {
  if (typeof v !== "string" || v.trim().length < min
      || v.trim().length > max || /[<>\u0000-\u001f\u007f]/.test(v))
    fail("VALIDATION", { field });
  return v.trim();
}
function optString(v, field, max = 200) {
  if (v === undefined || v === null || v === "") return null;
  return cleanString(v, field, { max });
}

// Leet/look-alike fold: "0fficia1", "off-icial" and "official"
// must all hit the reserved list.
function foldSubdomain(s) {
  const leet = { 0: "o", 1: "l", 3: "e", 4: "a", 5: "s", 7: "t", 8: "b" };
  return s.replace(/-/g, "").replace(/[0134578]/g, (c) => leet[c]);
}
export function validateSubdomain(raw) {
  if (typeof raw !== "string") fail("VALIDATION", { field: "subdomain" });
  const s = raw.trim().toLowerCase();
  if (s.length < 3 || s.length > 40
      || !/^[a-z0-9][a-z0-9-]*[a-z0-9]$/.test(s) || s.includes("--"))
    fail("VALIDATION", { field: "subdomain" });
  const tokens = s.split("-");
  const folded = foldSubdomain(s);
  if (RESERVED_SUBDOMAINS.includes(s)
      || tokens.some((t) => RESERVED_SUBDOMAINS.includes(t))
      || RESERVED_SUBDOMAINS.some((r) => foldSubdomain(r) === folded))
    fail("SUBDOMAIN_RESERVED");
  return s;
}

/** Default structure port: the existing InstitutionService, one
 *  instance per onboarding draft. Commit is fingerprint-idempotent;
 *  reset drops the draft structure (never published yet). */
export function createDefaultStructurePort() {
  const byDraft = new Map();
  const inputOf = (input) => ({
    type: input.type, name: input.name, nameBn: input.nameBn ?? undefined,
    eiin: input.eiin ?? undefined, locale: input.locale,
    academicYear: input.academicYear,
    selectedClassCodes: input.selectedClassCodes,
    selectedUnitCodes: input.selectedUnitCodes,
    customClasses: input.customClasses,
    sectionNames: input.sectionNames,
    sectionsPerClass: input.sectionsPerClass,
    subjectsMode: input.subjectsMode, terms: input.terms,
  });
  return {
    preview(input) {
      return new InstitutionService().previewOnboarding(inputOf(input));
    },
    commit({ onboardingId, fingerprint, ownerAccountId, input }) {
      const held = byDraft.get(onboardingId);
      if (held?.fingerprint === fingerprint) return clone(held.result);
      const svc = new InstitutionService();
      const result = svc.onboard({
        tenantId: `onboarding:${onboardingId}`,
        actor: { accountId: ownerAccountId,
          tenantId: `onboarding:${onboardingId}`, role: "owner" },
        idempotencyKey: `structure-${fingerprint.slice(0, 32)}`,
        ...inputOf(input),
      });
      const summary = {
        counts: result.counts,
        classCodes: result.classes.map((c) => c.code),
        termCodes: result.terms.map((t) => t.code),
      };
      byDraft.set(onboardingId, { fingerprint, result: summary });
      return clone(summary);
    },
    resetStructure({ onboardingId }) { byDraft.delete(onboardingId); },
  };
}

export class InstitutionOnboardingService {
  constructor({ now = () => new Date().toISOString(), idGen,
    structurePort, subdomainPort = null, verificationPort = null } = {}) {
    this.now = now;
    let seq = 0;
    this.idGen = idGen ?? ((p) => `${p}_${++seq}`);
    this.structurePort = structurePort ?? createDefaultStructurePort();
    this.subdomainPort = subdomainPort;
    this.verificationPort = verificationPort;
    this.drafts = new Map();       // id -> draft
    this.claims = new Map();       // subdomain -> {onboardingId, status}
    this.audit = [];               // hash-chained, append-only
    this.attempts = new Map();     // accountId -> [timestamps]
  }

  // ---- internals -----------------------------------------------------
  #rate(accountId, kind, limit) {
    const key = `${kind}:${accountId}`;
    const t = Date.parse(this.now());
    const recent = (this.attempts.get(key) ?? [])
      .filter((x) => t - x < WINDOW_MS);
    if (recent.length >= limit) fail("RATE_LIMITED");
    recent.push(t);
    this.attempts.set(key, recent);
  }
  #log(draft, actorId, action, detail = {}) {
    const prevHash = this.audit.at(-1)?.hash ?? "genesis";
    const entry = { seq: this.audit.length + 1, onboardingId: draft.id,
      actorId, action, detail, at: this.now(), prevHash };
    entry.hash = sha(entry);
    this.audit.push(entry);
  }
  verifyAuditChain() {
    let prev = "genesis";
    for (const e of this.audit) {
      const { hash, ...rest } = e;
      if (e.prevHash !== prev || sha(rest) !== hash) return false;
      prev = hash;
    }
    return true;
  }
  #draft(id) {
    const d = typeof id === "string" ? this.drafts.get(id) : undefined;
    if (!d) fail("NOT_FOUND");
    return d;
  }
  #relation(d, actor) {
    if (actor.accountId === d.ownerAccountId) return "owner";
    if (actor.accountId === d.admin?.accountId
        && d.admin.status === "accepted") return "admin";
    if (actor.accountId === d.admin?.accountId
        || actor.accountId === d.pendingAdminAccountId
        || actor.accountId === d.pendingTransfer?.toAccountId)
      return "pending";
    if (isOps(actor)) return "ops";
    return null;
  }
  #read(id, actor) {
    reqActor(actor);
    const d = this.#draft(id);
    if (!this.#relation(d, actor)) fail("NOT_FOUND");
    return d;
  }
  #write(id, actor) {
    const d = this.#read(id, actor);
    const rel = this.#relation(d, actor);
    if (rel === "pending") fail("FORBIDDEN",
      { reason: "accept the designation before editing" });
    if (rel === "ops") fail("FORBIDDEN",
      { reason: "ops cannot edit an institution draft" });
    return d;
  }
  #checkVersion(d, expectedVersion) {
    if (expectedVersion !== undefined && expectedVersion !== null
        && expectedVersion !== d.version)
      fail("VERSION_CONFLICT", { currentVersion: d.version });
  }
  #touch(d) { d.version += 1; d.updatedAt = this.now(); }
  #progress(d) {
    const done = ONBOARDING_STEPS.filter(
      (s) => d.steps[s].status === "done");
    return { completedSteps: done,
      nextStep: ONBOARDING_STEPS.find(
        (s) => d.steps[s].status !== "done") ?? null,
      percent: Math.round((done.length / ONBOARDING_STEPS.length) * 100) };
  }
  #view(d) {
    const { idempotencyKey, fingerprint, structureFingerprint, ...rest } = d;
    return { ...clone(rest), progress: this.#progress(d),
      isPublic: d.publicationStatus === "published" };
  }

  // ---- create / read ---------------------------------------------------
  create(actor, { idempotencyKey, profile } = {}) {
    reqActor(actor);
    if (isOps(actor)) fail("FORBIDDEN",
      { reason: "ops cannot create an institution for someone else" });
    const key = cleanString(idempotencyKey, "idempotencyKey",
      { min: 8, max: 128 });
    const fp = sha({ owner: actor.accountId, profile: profile ?? null });
    for (const d of this.drafts.values()) {
      if (d.ownerAccountId === actor.accountId
          && d.idempotencyKey === key) {
        if (d.fingerprint !== fp) fail("IDEMPOTENCY_CONFLICT");
        return { ...this.#view(d), duplicate: true };
      }
    }
    this.#rate(actor.accountId, "create", CREATE_LIMIT);
    const at = this.now();
    const d = {
      id: this.idGen("onb"), ownerAccountId: actor.accountId,
      status: "in_progress", publicationStatus: "unpublished",
      profile: null, subdomain: null, structure: null,
      admin: { accountId: actor.accountId, status: "accepted" },
      pendingAdminAccountId: null, pendingTransfer: null,
      pendingSubdomainChange: null, website: null,
      childSafetyAcknowledged: false,
      steps: Object.fromEntries(ONBOARDING_STEPS.map(
        (s) => [s, { status: "pending", completedAt: null }])),
      warnings: [], version: 1, createdAt: at, updatedAt: at,
      completedAt: null, publishedAt: null, approvedBy: null,
      idempotencyKey: key, fingerprint: fp, structureFingerprint: null,
    };
    this.drafts.set(d.id, d);
    this.#log(d, actor.accountId, "onboarding.created");
    if (profile !== undefined && profile !== null) {
      try { this.#applyProfile(d, actor, profile); }
      catch (e) { this.drafts.delete(d.id); throw e; }
    }
    return { ...this.#view(d), duplicate: false };
  }
  get(actor, id) { return this.#view(this.#read(id, actor)); }
  listMine(actor) {
    reqActor(actor);
    return [...this.drafts.values()]
      .filter((d) => this.#relation(d, actor)
        && this.#relation(d, actor) !== "ops")
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((d) => this.#view(d));
  }
  auditLog(actor, id) {
    const d = this.#read(id, actor);
    const rel = this.#relation(d, actor);
    if (!["owner", "ops"].includes(rel)) fail("FORBIDDEN");
    return clone(this.audit.filter((e) => e.onboardingId === id));
  }

  // ---- steps -----------------------------------------------------------
  async completeStep(actor, id, step, data = {}, expectedVersion) {
    const d = this.#write(id, actor);
    if (!ONBOARDING_STEPS.includes(step))
      fail("VALIDATION", { field: "step" });
    if (d.status === "completed") fail("ALREADY_COMPLETED");
    this.#checkVersion(d, expectedVersion);
    const idx = ONBOARDING_STEPS.indexOf(step);
    const missing = ONBOARDING_STEPS.slice(0, idx)
      .filter((s) => d.steps[s].status !== "done");
    if (missing.length) fail("STEP_OUT_OF_ORDER", { missing });
    if (!data || typeof data !== "object" || Array.isArray(data))
      fail("VALIDATION", { field: "data" });
    // Body identity/state fields are ignored on purpose: owner,
    // status, verified and isPublic are server-derived only.
    if (step === "profile") this.#applyProfile(d, actor, data);
    else if (step === "subdomain") await this.#applySubdomain(d, actor, data);
    else if (step === "structure") await this.#applyStructure(d, actor, data);
    else if (step === "admin") this.#applyAdmin(d, actor, data);
    else if (step === "website") this.#applyWebsite(d, actor, data);
    return this.#view(d);
  }
  #markDone(d, step) {
    d.steps[step] = { status: "done", completedAt: this.now() };
  }

  #applyProfile(d, actor, data) {
    const type = data.type;
    if (!ONBOARDING_TYPES.includes(type)) fail("INVALID_TYPE",
      { validTypes: ONBOARDING_TYPES });
    const name = cleanString(data.name, "name", { min: 2, max: 160 });
    const nameBn = optString(data.nameBn, "nameBn", 160);
    const addr = data.address ?? {};
    const address = {
      country: cleanString(addr.country, "address.country",
        { min: 2, max: 60 }),
      district: cleanString(addr.district, "address.district",
        { min: 2, max: 80 }),
      upazila: optString(addr.upazila, "address.upazila", 80),
      addressLine: optString(addr.addressLine, "address.addressLine", 200),
    };
    let eiin = optString(data.eiin, "eiin", 16);
    if (eiin !== null && !/^\d{4,10}$/.test(eiin))
      fail("VALIDATION", { field: "eiin" });
    const locale = data.locale ?? "bn";
    if (!["bn", "en"].includes(locale))
      fail("VALIDATION", { field: "locale" });

    const typeChanged = d.profile && d.profile.type !== type;
    if (typeChanged && d.steps.structure.status === "done") {
      if (typeof this.structurePort.resetStructure !== "function")
        fail("STRUCTURE_RESET_UNAVAILABLE");
      try {
        this.structurePort.resetStructure({ onboardingId: d.id });
      } catch { fail("STRUCTURE_FAILED"); }
      d.structure = null; d.structureFingerprint = null;
      d.steps.structure = { status: "pending", completedAt: null };
      d.website = null;
      d.steps.website = { status: "pending", completedAt: null };
      this.#log(d, actor.accountId, "structure.invalidated",
        { reason: "type_changed" });
    }
    // EIIN claim check: published/verified elsewhere blocks; a mere
    // draft claim only flags ops review (no owner identity leaked).
    const warnings = [];
    if (eiin) {
      for (const other of this.drafts.values()) {
        if (other.id === d.id || other.profile?.eiin !== eiin) continue;
        if (other.publicationStatus === "published"
            || other.profile.eiinStatus === "verified")
          fail("EIIN_ALREADY_CLAIMED");
        warnings.push("duplicate_eiin_draft");
      }
    }
    const sameName = [...this.drafts.values()].some((o) => o.id !== d.id
      && o.profile?.type === type
      && o.profile.name.trim().toLowerCase() === name.toLowerCase()
      && o.profile.address.district.toLowerCase()
        === address.district.toLowerCase());
    if (sameName) warnings.push("same_name_type_district");

    const eiinChanged = d.profile?.eiin !== eiin;
    d.profile = { type, name, nameBn, address, eiin,
      eiinStatus: eiinChanged ? "unverified"
        : (d.profile?.eiinStatus ?? "unverified"),
      eiinEvidenceRef: eiinChanged ? null
        : (d.profile?.eiinEvidenceRef ?? null),
      locale,
      typeLabels: { bn: INSTITUTION_TYPE_PROFILES[type].bn,
        en: INSTITUTION_TYPE_PROFILES[type].en },
      minors: INSTITUTION_TYPE_PROFILES[type].minors };
    d.warnings = [...new Set(warnings)];
    this.#markDone(d, "profile");
    this.#touch(d);
    this.#log(d, actor.accountId, "step.profile",
      { type, eiinClaimed: Boolean(eiin), warnings: d.warnings });
  }

  async #checkSubdomainFree(d, actor, subdomain) {
    this.#rate(actor.accountId, "claim", CLAIM_LIMIT);
    const held = this.claims.get(subdomain);
    if (held && held.onboardingId !== d.id) fail("SUBDOMAIN_TAKEN");
    if (this.subdomainPort) {
      let available;
      try {
        available = await this.subdomainPort
          .checkAvailable(subdomain);
      } catch { fail("SUBDOMAIN_UNAVAILABLE"); }
      if (available !== true && !(held?.onboardingId === d.id))
        fail("SUBDOMAIN_TAKEN");
    }
  }
  async #applySubdomain(d, actor, data) {
    const subdomain = validateSubdomain(data.subdomain);
    if (d.subdomain === subdomain
        && d.steps.subdomain.status === "done")
      return; // idempotent resubmit
    await this.#checkSubdomainFree(d, actor, subdomain);
    // Pre-completion change releases the old claim (never public).
    if (d.subdomain) this.claims.delete(d.subdomain);
    this.claims.set(subdomain,
      { onboardingId: d.id, status: "claimed" });
    d.subdomain = subdomain;
    this.#markDone(d, "subdomain");
    this.#touch(d);
    this.#log(d, actor.accountId, "step.subdomain", { subdomain });
  }

  async #applyStructure(d, actor, data) {
    const input = {
      type: d.profile.type, name: d.profile.name,
      nameBn: d.profile.nameBn, eiin: d.profile.eiin,
      locale: d.profile.locale,
      academicYear: data.academicYear,
      selectedClassCodes: data.selectedClassCodes,
      selectedUnitCodes: data.selectedUnitCodes,
      customClasses: data.customClasses,
      sectionNames: data.sectionNames,
      sectionsPerClass: data.sectionsPerClass,
      subjectsMode: data.subjectsMode, terms: data.terms,
    };
    const fp = sha(input);
    if (d.structureFingerprint === fp
        && d.steps.structure.status === "done")
      return; // double submit: same structure, not built twice
    let preview, committed;
    try {
      preview = await this.structurePort.preview(clone(input));
      committed = await this.structurePort.commit({
        onboardingId: d.id, fingerprint: fp,
        ownerAccountId: d.ownerAccountId, input: clone(input) });
    } catch (e) {
      // Known validation from the structure module is the caller's
      // fixable input; anything else is a failed build with no
      // partial structure recorded and the step left pending.
      if (["VALIDATION", "INVALID_TYPE", "DUPLICATE"].includes(e?.code))
        fail("VALIDATION", { reason: String(e.message).slice(0, 300) });
      fail("STRUCTURE_FAILED");
    }
    const counts = committed?.counts;
    if (!counts || !Number.isInteger(counts.classes)
        || counts.classes < 1
        || (preview?.counts
          && preview.counts.classes !== counts.classes))
      fail("STRUCTURE_FAILED");
    d.structure = { academicYear: input.academicYear ?? null,
      selection: INSTITUTION_TYPE_PROFILES[d.profile.type].selection,
      counts: clone(counts),
      classCodes: committed.classCodes ?? [],
      termCodes: committed.termCodes ?? [] };
    d.structureFingerprint = fp;
    this.#markDone(d, "structure");
    this.#touch(d);
    this.#log(d, actor.accountId, "step.structure",
      { counts: clone(counts) });
  }

  #applyAdmin(d, actor, data) {
    const adminAccountId = cleanString(
      data.adminAccountId ?? d.ownerAccountId, "adminAccountId",
      { max: 128 });
    if (adminAccountId === d.ownerAccountId) {
      d.admin = { accountId: adminAccountId, status: "accepted" };
      d.pendingAdminAccountId = null;
      this.#markDone(d, "admin");
    } else if (d.admin.accountId === adminAccountId
        && d.admin.status === "accepted") {
      this.#markDone(d, "admin");
    } else {
      // Designation alone grants nothing: that account must accept.
      // Any previously accepted admin keeps rights until then.
      d.pendingAdminAccountId = adminAccountId;
      d.steps.admin = { status: "pending_acceptance",
        completedAt: null };
    }
    this.#touch(d);
    this.#log(d, actor.accountId, "step.admin",
      { designatedSelf: adminAccountId === d.ownerAccountId,
        pendingAcceptance: Boolean(d.pendingAdminAccountId) });
  }
  acceptAdmin(actor, id) {
    reqActor(actor);
    const d = this.#draft(id);
    if (d.pendingAdminAccountId !== actor.accountId) fail("NOT_FOUND");
    if (d.status === "completed") fail("ALREADY_COMPLETED");
    d.admin = { accountId: actor.accountId, status: "accepted" };
    d.pendingAdminAccountId = null;
    this.#markDone(d, "admin");
    this.#touch(d);
    this.#log(d, actor.accountId, "admin.accepted");
    return this.#view(d);
  }

  #applyWebsite(d, actor, data) {
    const themeId = optString(data.themeId, "themeId", 64);
    if (themeId !== null && !/^[a-z0-9][a-z0-9-]*$/.test(themeId))
      fail("VALIDATION", { field: "themeId" });
    if (data.childSafetyAcknowledged !== undefined
        && typeof data.childSafetyAcknowledged !== "boolean")
      fail("VALIDATION", { field: "childSafetyAcknowledged" });
    d.childSafetyAcknowledged =
      data.childSafetyAcknowledged === true;
    d.website = { themeId, status: "draft",
      pages: WEBSITE_PAGES.map((p) => ({ slug: p.slug,
        titleBn: p.bn, titleEn: p.en, status: "draft",
        hasContent: false })) };
    this.#markDone(d, "website");
    this.#touch(d);
    this.#log(d, actor.accountId, "step.website",
      { pages: d.website.pages.length, themeId });
  }

  // ---- completion / publication ---------------------------------------
  complete(actor, id, expectedVersion) {
    const d = this.#write(id, actor);
    this.#checkVersion(d, expectedVersion);
    if (d.status === "completed")
      return { ...this.#view(d), duplicate: true };
    const missing = ONBOARDING_STEPS.filter(
      (s) => d.steps[s].status !== "done");
    if (missing.length) fail("INCOMPLETE", { missing,
      nextStep: missing[0] });
    if (this.claims.get(d.subdomain)?.onboardingId !== d.id)
      fail("SUBDOMAIN_TAKEN");
    d.status = "completed";
    d.completedAt = this.now();
    this.#touch(d);
    this.#log(d, actor.accountId, "onboarding.completed",
      { type: d.profile.type, subdomain: d.subdomain,
        counts: clone(d.structure.counts),
        pages: d.website.pages.length });
    return { ...this.#view(d), duplicate: false };
  }
  approvePublication(actor, id, { reason } = {}) {
    reqActor(actor);
    const d = this.#draft(id);
    if (!isOps(actor)) fail("FORBIDDEN");
    if (actor.accountId === d.ownerAccountId
        || actor.accountId === d.admin.accountId)
      fail("SELF_APPROVAL_FORBIDDEN");
    cleanString(reason, "reason", { min: 3, max: 300 });
    if (d.publicationStatus === "published") return this.#view(d);
    if (d.status !== "completed") fail("NOT_COMPLETED",
      { missing: ONBOARDING_STEPS.filter(
        (s) => d.steps[s].status !== "done") });
    if (d.profile.minors && !d.childSafetyAcknowledged)
      fail("CHILD_SAFETY_REQUIRED");
    if (d.profile.eiin) {
      const clash = [...this.drafts.values()].some((o) => o.id !== d.id
        && o.profile?.eiin === d.profile.eiin
        && (o.publicationStatus === "published"
          || o.profile.eiinStatus === "verified"));
      if (clash) fail("EIIN_ALREADY_CLAIMED");
    }
    d.publicationStatus = "published";
    d.publishedAt = this.now();
    d.approvedBy = actor.accountId;
    if (d.website) d.website.status = "published";
    this.#touch(d);
    this.#log(d, actor.accountId, "publication.approved",
      { eiinStatus: d.profile.eiinStatus });
    return this.#view(d);
  }
  /** Public read: published only. Incomplete/completed-unpublished
   *  is 404 — existence itself is not leaked. Unverified EIIN is
   *  never shown; verification state is explicit text. */
  publicView(rawSubdomain) {
    const subdomain = typeof rawSubdomain === "string"
      ? rawSubdomain.trim().toLowerCase() : "";
    const claim = this.claims.get(subdomain);
    const d = claim ? this.drafts.get(claim.onboardingId) : null;
    if (!d || d.publicationStatus !== "published"
        || d.subdomain !== subdomain)
      fail("NOT_FOUND");
    return {
      subdomain: d.subdomain, type: d.profile.type,
      typeLabels: clone(d.profile.typeLabels),
      name: d.profile.name, nameBn: d.profile.nameBn,
      district: d.profile.address.district,
      country: d.profile.address.country,
      verificationStatus: d.profile.eiinStatus === "verified"
        ? "verified" : "unverified",
      eiin: d.profile.eiinStatus === "verified"
        ? d.profile.eiin : null,
      structureCounts: clone(d.structure.counts),
      pages: d.website.pages.map((p) => ({ slug: p.slug,
        titleBn: p.titleBn, titleEn: p.titleEn })),
      publishedAt: d.publishedAt,
    };
  }
  async verifyEiin(actor, id) {
    const d = this.#read(id, actor);
    const rel = this.#relation(d, actor);
    if (!["owner", "ops"].includes(rel)) fail("FORBIDDEN");
    if (!d.profile?.eiin) fail("VALIDATION", { field: "eiin" });
    if (d.profile.eiinStatus === "verified") return this.#view(d);
    if (!this.verificationPort) fail("VERIFICATION_UNAVAILABLE");
    let result;
    try {
      result = await this.verificationPort.verifyEiin({
        eiin: d.profile.eiin, type: d.profile.type,
        name: d.profile.name });
    } catch { fail("VERIFICATION_UNAVAILABLE"); }
    if (result?.verified === true) {
      const clash = [...this.drafts.values()].some((o) => o.id !== d.id
        && o.profile?.eiin === d.profile.eiin
        && o.profile.eiinStatus === "verified");
      if (clash) fail("EIIN_ALREADY_CLAIMED");
      d.profile.eiinStatus = "verified";
      d.profile.eiinEvidenceRef = typeof result.evidenceRef === "string"
        ? result.evidenceRef.slice(0, 128) : null;
      this.#log(d, actor.accountId, "eiin.verified");
    } else {
      this.#log(d, actor.accountId, "eiin.not_verified");
    }
    this.#touch(d);
    return this.#view(d);
  }

  // ---- admin transfer / subdomain change -------------------------------
  requestTransfer(actor, id, { toAccountId, reason } = {}) {
    const d = this.#write(id, actor);
    if (actor.accountId !== d.ownerAccountId) fail("FORBIDDEN",
      { reason: "only the owner can transfer ownership" });
    const to = cleanString(toAccountId, "toAccountId", { max: 128 });
    if (to === d.ownerAccountId) fail("VALIDATION",
      { field: "toAccountId" });
    cleanString(reason, "reason", { min: 3, max: 300 });
    d.pendingTransfer = { toAccountId: to, requestedAt: this.now() };
    this.#touch(d);
    this.#log(d, actor.accountId, "transfer.requested");
    return this.#view(d);
  }
  acceptTransfer(actor, id) {
    reqActor(actor);
    const d = this.#draft(id);
    if (d.pendingTransfer?.toAccountId !== actor.accountId)
      fail("NOT_FOUND");
    const from = d.ownerAccountId;
    d.ownerAccountId = actor.accountId;
    d.admin = { accountId: actor.accountId, status: "accepted" };
    d.pendingAdminAccountId = null;
    d.pendingTransfer = null;
    if (d.steps.admin.status !== "done"
        && d.steps.profile.status === "done"
        && d.steps.subdomain.status === "done"
        && d.steps.structure.status === "done")
      this.#markDone(d, "admin");
    this.#touch(d);
    this.#log(d, actor.accountId, "transfer.accepted", { from });
    return this.#view(d);
  }
  async requestSubdomainChange(actor, id,
      { newSubdomain, reason } = {}) {
    const d = this.#write(id, actor);
    if (d.status !== "completed") fail("VALIDATION",
      { reason: "before completion, edit the subdomain step directly" });
    cleanString(reason, "reason", { min: 3, max: 300 });
    const subdomain = validateSubdomain(newSubdomain);
    if (subdomain === d.subdomain) fail("VALIDATION",
      { field: "newSubdomain" });
    await this.#checkSubdomainFree(d, actor, subdomain);
    d.pendingSubdomainChange = { newSubdomain: subdomain,
      requestedAt: this.now() };
    this.#touch(d);
    this.#log(d, actor.accountId, "subdomain.change_requested",
      { newSubdomain: subdomain });
    return this.#view(d);
  }
  approveSubdomainChange(actor, id, { reason } = {}) {
    reqActor(actor);
    const d = this.#draft(id);
    if (!isOps(actor)) fail("FORBIDDEN");
    if (actor.accountId === d.ownerAccountId
        || actor.accountId === d.admin.accountId)
      fail("SELF_APPROVAL_FORBIDDEN");
    cleanString(reason, "reason", { min: 3, max: 300 });
    const pending = d.pendingSubdomainChange;
    if (!pending) fail("VALIDATION",
      { reason: "no pending subdomain change" });
    const held = this.claims.get(pending.newSubdomain);
    if (held && held.onboardingId !== d.id) fail("SUBDOMAIN_TAKEN");
    // Old name stays held forever: releasing it would let another
    // institution inherit the old address and its trust.
    this.claims.set(d.subdomain,
      { onboardingId: d.id, status: "held" });
    this.claims.set(pending.newSubdomain,
      { onboardingId: d.id, status: "claimed" });
    const from = d.subdomain;
    d.subdomain = pending.newSubdomain;
    d.pendingSubdomainChange = null;
    this.#touch(d);
    this.#log(d, actor.accountId, "subdomain.change_approved",
      { from, to: d.subdomain });
    return this.#view(d);
  }
}

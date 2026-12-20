import { createHash } from "node:crypto";
import { fail } from "./errors.js";
import { KillSwitch } from "./kill-switch.js";
import { TEMPLATES } from "./templates.js";
import {
  reqString, optString, reqCode, reqType, reqActor, reqYear, codeList, nameList, isoDate,
} from "./validation.js";

const MAX_CLASSES = 500, MAX_SECTIONS = 2000, MAX_LINKS = 10000, MAX_TERMS = 12;
const clone = (v) => structuredClone(v);
const fingerprint = (obj) => createHash("sha256").update(JSON.stringify(obj)).digest("hex");

function deriveTermDates(year, startMonth, count) {
  // Split the 12-month academic year starting at startMonth into `count`
  // contiguous terms. Dates are defaults the admin can override.
  const start = Date.UTC(year, startMonth - 1, 1);
  const bounds = Array.from({ length: count + 1 }, (_, i) => {
    const months = Math.floor((i * 12) / count);
    return Date.UTC(year, startMonth - 1 + months, 1);
  });
  bounds[0] = start;
  bounds[count] = Date.UTC(year, startMonth - 1 + 12, 1);
  return Array.from({ length: count }, (_, i) => ({
    startsOn: new Date(bounds[i]).toISOString().slice(0, 10),
    endsOn: new Date(bounds[i + 1] - 86400000).toISOString().slice(0, 10),
  }));
}

export class InstitutionService {
  constructor({ now = () => new Date().toISOString(), idGen, killSwitch } = {}) {
    this.now = now;
    let seq = 0;
    this.idGen = idGen ?? ((p) => `${p}_${++seq}`);
    this.killSwitch = killSwitch ?? new KillSwitch({ now });
    this.institutions = new Map(); // tenantId -> institution (one per tenant)
    this.classes = new Map();
    this.sections = new Map();
    this.subjects = new Map();     // tenant catalog, deduped by code
    this.classSubjects = new Map();
    this.terms = new Map();
    this.audit = [];
  }

  // ---- tenant isolation -------------------------------------------------
  // Cross-tenant access is NOT_FOUND, never FORBIDDEN: a non-member cannot
  // even learn another tenant's institution exists. Ops may read (support)
  // but can never mutate a tenant's structure.
  #access(tenantId, actor, { write = false } = {}) {
    reqString(tenantId, "tenantId", { max: 128 });
    reqActor(actor);
    if (actor.isOps) {
      if (write) fail("FORBIDDEN", "ops cannot mutate tenant institution structure");
      return;
    }
    if (actor.tenantId !== tenantId) fail("NOT_FOUND", "institution not found");
    if (write && !["owner", "admin"].includes(actor.role))
      fail("FORBIDDEN", "only tenant owner/admin can change institution structure");
  }
  #institution(tenantId, actor, opts) {
    this.#access(tenantId, actor, opts);
    const inst = this.institutions.get(tenantId);
    if (!inst) fail("NOT_FOUND", "institution not found");
    return inst;
  }
  #log(tenantId, actorId, action, detail = {}) {
    this.audit.push({ id: this.idGen("audit"), tenantId, actorId, action, detail, at: this.now() });
  }
  #tenantRows(map, tenantId) { return [...map.values()].filter((r) => r.tenantId === tenantId); }

  // ---- onboarding plan (pure; shared by preview + onboard) --------------
  #plan(input) {
    const type = reqType(input.type);
    const tpl = TEMPLATES[type];
    const name = reqString(input.name, "name", { min: 2, max: 160 });
    const nameBn = optString(input.nameBn, "nameBn", 160);
    let eiin = optString(input.eiin, "eiin", 16);
    if (eiin !== null && !/^\d{4,10}$/.test(eiin)) fail("VALIDATION", "eiin must be 4-10 digits when provided");
    const locale = input.locale ?? "bn";
    if (!["bn", "en"].includes(locale)) fail("VALIDATION", "locale must be bn or en");
    const academicYear = reqYear(input.academicYear ?? new Date(this.now()).getUTCFullYear());

    // Resolve class definitions for the type.
    let classDefs;
    if (type === "custom") {
      if (!Array.isArray(input.customClasses) || input.customClasses.length === 0)
        fail("VALIDATION", "custom type requires explicit customClasses (no structure is invented)");
      classDefs = input.customClasses.map((c, i) => {
        if (!c || typeof c !== "object") fail("VALIDATION", `customClasses[${i}] must be an object`);
        return {
          code: reqCode(c.code, `customClasses[${i}].code`),
          nameEn: reqString(c.nameEn, `customClasses[${i}].nameEn`, { max: 120 }),
          nameBn: optString(c.nameBn, `customClasses[${i}].nameBn`, 120) ?? reqString(c.nameEn, "nameEn", { max: 120 }),
          ordinal: Number.isInteger(c.ordinal) ? c.ordinal : i + 1,
          stage: optString(c.stage, "stage", 40) ?? "custom",
          sections: c.sections ? nameList(c.sections, `customClasses[${i}].sections`) : undefined,
          subjects: (c.subjects ?? []).map((s, j) => ({
            code: reqCode(s?.code, `customClasses[${i}].subjects[${j}].code`),
            nameEn: reqString(s?.nameEn, "subject.nameEn", { max: 120 }),
            nameBn: optString(s?.nameBn, "subject.nameBn", 120) ?? reqString(s?.nameEn, "subject.nameEn", { max: 120 }),
            kind: s?.kind ?? "compulsory",
          })),
        };
      });
      for (const c of classDefs) for (const s of c.subjects)
        if (!["compulsory", "optional"].includes(s.kind)) fail("VALIDATION", "subject kind must be compulsory or optional");
    } else if (tpl.unitCatalog) {
      const selected = codeList(input.selectedUnitCodes, "selectedUnitCodes", { max: 100 })
        ?? tpl.unitCatalog.map((u) => u.code);
      const byCode = new Map(tpl.unitCatalog.map((u) => [u.code, u]));
      const unknown = selected.filter((c) => !byCode.has(c));
      if (unknown.length)
        fail("VALIDATION", `unknown ${tpl.unitLabel} codes: ${unknown.join(", ")} (valid: ${[...byCode.keys()].join(", ")})`);
      classDefs = tpl.classes(selected.map((c) => byCode.get(c)));
    } else {
      classDefs = tpl.classes();
    }

    const selectedClasses = codeList(input.selectedClassCodes, "selectedClassCodes", { max: MAX_CLASSES });
    if (selectedClasses) {
      const known = new Set(classDefs.map((c) => c.code));
      const unknown = selectedClasses.filter((c) => !known.has(c));
      if (unknown.length) fail("VALIDATION", `unknown class codes for ${type}: ${unknown.join(", ")}`);
      classDefs = classDefs.filter((c) => selectedClasses.includes(c.code));
    }
    if (classDefs.length === 0) fail("VALIDATION", "onboarding must create at least one class");
    if (classDefs.length > MAX_CLASSES) fail("VALIDATION", `too many classes (max ${MAX_CLASSES})`);
    if (new Set(classDefs.map((c) => c.code)).size !== classDefs.length)
      fail("VALIDATION", "duplicate class codes");

    // Sections: explicit names for every class, or a count (A, B, C…), or
    // the class/template defaults (streams/groups where the type has them).
    if (input.sectionNames && input.sectionsPerClass !== undefined)
      fail("VALIDATION", "pass sectionNames or sectionsPerClass, not both");
    const sectionNames = input.sectionNames ? nameList(input.sectionNames, "sectionNames") : null;
    let letterSections = null;
    if (input.sectionsPerClass !== undefined) {
      if (!Number.isInteger(input.sectionsPerClass) || input.sectionsPerClass < 1 || input.sectionsPerClass > 10)
        fail("VALIDATION", "sectionsPerClass must be an integer 1-10");
      letterSections = Array.from({ length: input.sectionsPerClass }, (_, i) => String.fromCharCode(65 + i));
    }

    const subjectsMode = input.subjectsMode ?? "default";
    if (!["default", "none"].includes(subjectsMode)) fail("VALIDATION", "subjectsMode must be default or none");

    const classes = classDefs.map((def) => {
      const sections = sectionNames ?? letterSections ?? def.sections ?? tpl.defaultSections;
      const subjects = subjectsMode === "none" ? [] : (def.subjects ?? tpl.subjects ?? []);
      const groupSubjects = subjectsMode === "none" ? {} : (def.groupSubjects ?? {});
      return { ...def, sections: [...sections], subjects: clone(subjects), groupSubjects: clone(groupSubjects) };
    });
    const sectionTotal = classes.reduce((n, c) => n + c.sections.length, 0);
    if (sectionTotal > MAX_SECTIONS) fail("VALIDATION", `too many sections (max ${MAX_SECTIONS})`);
    const linkTotal = classes.reduce((n, c) => n + c.subjects.length +
      c.sections.reduce((m, s) => m + (c.groupSubjects[s]?.length ?? 0), 0), 0);
    if (linkTotal > MAX_LINKS) fail("VALIDATION", `too many class-subject links (max ${MAX_LINKS})`);

    // Terms.
    const termInput = input.terms ?? {};
    if (typeof termInput !== "object" || Array.isArray(termInput)) fail("VALIDATION", "terms must be an object");
    const termCount = termInput.count ?? tpl.terms.count;
    if (!Number.isInteger(termCount) || termCount < 1 || termCount > MAX_TERMS)
      fail("VALIDATION", `terms.count must be an integer 1-${MAX_TERMS}`);
    const termNames = termInput.names ? nameList(termInput.names, "terms.names", { max: MAX_TERMS }) : null;
    if (termNames && termNames.length !== termCount) fail("VALIDATION", "terms.names length must equal terms.count");
    let termDates;
    if (termInput.dates) {
      if (!Array.isArray(termInput.dates) || termInput.dates.length !== termCount)
        fail("VALIDATION", "terms.dates length must equal terms.count");
      termDates = termInput.dates.map((d, i) => ({
        startsOn: isoDate(d?.startsOn, `terms.dates[${i}].startsOn`),
        endsOn: isoDate(d?.endsOn, `terms.dates[${i}].endsOn`),
      }));
      for (let i = 0; i < termDates.length; i++) {
        if (termDates[i].startsOn > termDates[i].endsOn) fail("VALIDATION", "term startsOn must be <= endsOn");
        if (i > 0 && termDates[i].startsOn <= termDates[i - 1].endsOn)
          fail("VALIDATION", "terms must be ordered and non-overlapping");
      }
    } else {
      termDates = deriveTermDates(academicYear, tpl.terms.startMonth, termCount);
    }
    const terms = termDates.map((d, i) => ({
      code: `term-${i + 1}`,
      nameEn: termNames?.[i] ?? `${tpl.terms.label} ${i + 1}`,
      nameBn: termNames?.[i] ?? `${tpl.terms.labelBn} ${i + 1}`,
      ordinal: i + 1, academicYear, ...d,
    }));

    return { type, name, nameBn, eiin, locale, academicYear, classes, terms, subjectsMode };
  }

  /** Dry-run: exact counts/codes onboarding would create. Commits nothing. */
  previewOnboarding(input = {}) {
    const plan = this.#plan(input);
    const subjectCodes = new Set();
    let sections = 0, links = 0;
    for (const c of plan.classes) {
      sections += c.sections.length;
      for (const s of c.subjects) { subjectCodes.add(s.code); links++; }
      for (const sec of c.sections) for (const s of c.groupSubjects[sec] ?? []) { subjectCodes.add(s.code); links++; }
    }
    return {
      type: plan.type, academicYear: plan.academicYear,
      counts: { classes: plan.classes.length, sections, subjects: subjectCodes.size, classSubjects: links, terms: plan.terms.length },
      classes: plan.classes.map((c) => ({ code: c.code, nameEn: c.nameEn, nameBn: c.nameBn, stage: c.stage, sections: c.sections })),
      terms: plan.terms,
    };
  }

  /**
   * Onboard one tenant institution: auto-creates classes, sections,
   * subjects (+ class/section subject links) and terms atomically —
   * either the whole structure lands or nothing does. Idempotent by
   * idempotencyKey: same key + same payload returns the existing result;
   * same key + different payload conflicts; a second onboarding under a
   * new key is ALREADY_ONBOARDED (structure is then edited via add*).
   */
  onboard({ tenantId, actor, idempotencyKey, ...input } = {}) {
    this.killSwitch.assertEnabled("onboarding");
    this.#access(tenantId, actor, { write: true });
    reqString(idempotencyKey, "idempotencyKey", { min: 8, max: 128 });
    const plan = this.#plan(input); // fully validated before any write
    const fp = fingerprint({ tenantId, ...input, academicYear: plan.academicYear });

    const existing = this.institutions.get(tenantId);
    if (existing) {
      if (existing.idempotencyKey === idempotencyKey && existing.fingerprint === fp)
        return { ...this.#result(tenantId), duplicate: true };
      if (existing.idempotencyKey === idempotencyKey)
        fail("IDEMPOTENCY_CONFLICT", "idempotencyKey already used with a different onboarding payload");
      fail("ALREADY_ONBOARDED", "tenant already has an institution; edit structure with addClass/addSection/addSubjectToClass/addTerm");
    }

    // Build every record first, then commit — no partial structure.
    const at = this.now();
    const institution = {
      id: this.idGen("inst"), tenantId, type: plan.type, name: plan.name, nameBn: plan.nameBn,
      eiin: plan.eiin, locale: plan.locale, academicYear: plan.academicYear,
      status: "active", idempotencyKey, fingerprint: fp,
      createdBy: actor.accountId, createdAt: at, updatedAt: at,
    };
    const classRows = [], sectionRows = [], subjectRows = new Map(), linkRows = [], termRows = [];
    const subjectRow = (s) => {
      if (!subjectRows.has(s.code))
        subjectRows.set(s.code, { id: this.idGen("subj"), tenantId, code: s.code, nameEn: s.nameEn, nameBn: s.nameBn, status: "active", createdAt: at });
      return subjectRows.get(s.code);
    };
    for (const def of plan.classes) {
      const cls = {
        id: this.idGen("cls"), tenantId, institutionId: institution.id, code: def.code,
        nameEn: def.nameEn, nameBn: def.nameBn, ordinal: def.ordinal, stage: def.stage,
        unitCode: def.unitCode ?? null, status: "active", createdAt: at, updatedAt: at,
      };
      classRows.push(cls);
      const sectionByName = new Map();
      def.sections.forEach((secName, i) => {
        const sec = { id: this.idGen("sec"), tenantId, classId: cls.id, classCode: cls.code,
          name: secName, ordinal: i + 1, status: "active", createdAt: at, updatedAt: at };
        sectionRows.push(sec); sectionByName.set(secName, sec);
      });
      for (const s of def.subjects) {
        const subj = subjectRow(s);
        linkRows.push({ id: this.idGen("csubj"), tenantId, classId: cls.id, sectionId: null,
          subjectId: subj.id, subjectCode: subj.code, kind: s.kind ?? "compulsory", createdAt: at });
      }
      for (const [secName, subs] of Object.entries(def.groupSubjects)) {
        const sec = sectionByName.get(secName);
        if (!sec) continue; // admin overrode sections; group subjects for absent groups are skipped, not invented
        for (const s of subs) {
          const subj = subjectRow(s);
          linkRows.push({ id: this.idGen("csubj"), tenantId, classId: cls.id, sectionId: sec.id,
            subjectId: subj.id, subjectCode: subj.code, kind: s.kind ?? "compulsory", createdAt: at });
        }
      }
    }
    for (const t of plan.terms)
      termRows.push({ id: this.idGen("term"), tenantId, institutionId: institution.id, ...t, status: "active", createdAt: at, updatedAt: at });

    this.institutions.set(tenantId, institution);
    for (const r of classRows) this.classes.set(r.id, r);
    for (const r of sectionRows) this.sections.set(r.id, r);
    for (const r of subjectRows.values()) this.subjects.set(r.id, r);
    for (const r of linkRows) this.classSubjects.set(r.id, r);
    for (const r of termRows) this.terms.set(r.id, r);
    this.#log(tenantId, actor.accountId, "onboarded",
      { type: plan.type, classes: classRows.length, sections: sectionRows.length, subjects: subjectRows.size, terms: termRows.length });
    return { ...this.#result(tenantId), duplicate: false };
  }

  #result(tenantId) {
    const institution = this.institutions.get(tenantId);
    const classes = this.listClasses({ tenantId, actor: { accountId: "system", tenantId, role: "owner" } });
    const terms = this.#tenantRows(this.terms, tenantId).sort((a, b) => a.ordinal - b.ordinal);
    return {
      institution: clone(institution),
      counts: this.#counts(tenantId),
      classes, terms: clone(terms),
    };
  }
  #counts(tenantId) {
    const active = (map) => this.#tenantRows(map, tenantId).filter((r) => r.status === "active").length;
    return {
      classes: active(this.classes), sections: active(this.sections),
      subjects: active(this.subjects), classSubjects: this.#tenantRows(this.classSubjects, tenantId).length,
      terms: active(this.terms),
    };
  }

  // ---- reads (tenant-scoped; cross-tenant ids are NOT_FOUND) ------------
  getInstitution({ tenantId, actor } = {}) { return clone(this.#institution(tenantId, actor)); }
  summary({ tenantId, actor } = {}) {
    const inst = this.#institution(tenantId, actor);
    return { institution: clone(inst), counts: this.#counts(tenantId) };
  }
  listClasses({ tenantId, actor, includeArchived = false } = {}) {
    this.#institution(tenantId, actor);
    const sections = this.#tenantRows(this.sections, tenantId);
    const links = this.#tenantRows(this.classSubjects, tenantId);
    return this.#tenantRows(this.classes, tenantId)
      .filter((c) => includeArchived || c.status === "active")
      .sort((a, b) => a.ordinal - b.ordinal || a.code.localeCompare(b.code))
      .map((c) => ({
        ...clone(c),
        sections: sections.filter((s) => s.classId === c.id && (includeArchived || s.status === "active"))
          .sort((a, b) => a.ordinal - b.ordinal).map(clone),
        subjects: links.filter((l) => l.classId === c.id && l.sectionId === null).map(clone),
        sectionSubjects: links.filter((l) => l.classId === c.id && l.sectionId !== null).map(clone),
      }));
  }
  getClass({ tenantId, actor, classId } = {}) {
    this.#institution(tenantId, actor);
    const cls = this.classes.get(classId);
    if (!cls || cls.tenantId !== tenantId) fail("NOT_FOUND", "class not found");
    return this.listClasses({ tenantId, actor, includeArchived: true }).find((c) => c.id === classId);
  }
  listSubjects({ tenantId, actor } = {}) {
    this.#institution(tenantId, actor);
    return this.#tenantRows(this.subjects, tenantId)
      .sort((a, b) => a.code.localeCompare(b.code)).map(clone);
  }
  listTerms({ tenantId, actor, academicYear } = {}) {
    this.#institution(tenantId, actor);
    return this.#tenantRows(this.terms, tenantId)
      .filter((t) => academicYear === undefined || t.academicYear === academicYear)
      .sort((a, b) => a.academicYear - b.academicYear || a.ordinal - b.ordinal).map(clone);
  }
  auditLog({ tenantId, actor } = {}) {
    this.#institution(tenantId, actor);
    if (!actor.isOps && actor.role !== "owner" && actor.role !== "admin")
      fail("FORBIDDEN", "audit log requires owner/admin");
    return clone(this.audit.filter((a) => a.tenantId === tenantId));
  }

  // ---- structure mutations after onboarding -----------------------------
  addClass({ tenantId, actor, code, nameEn, nameBn, ordinal, stage, sections, subjects = [] } = {}) {
    this.killSwitch.assertEnabled("structureMutation");
    const inst = this.#institution(tenantId, actor, { write: true });
    const clsCode = reqCode(code, "code");
    if (this.#tenantRows(this.classes, tenantId).some((c) => c.code === clsCode))
      fail("DUPLICATE", `class code already exists in this tenant: ${clsCode}`);
    const at = this.now();
    const cls = { id: this.idGen("cls"), tenantId, institutionId: inst.id, code: clsCode,
      nameEn: reqString(nameEn, "nameEn", { max: 120 }),
      nameBn: optString(nameBn, "nameBn", 120) ?? reqString(nameEn, "nameEn", { max: 120 }),
      ordinal: Number.isInteger(ordinal) ? ordinal : this.#tenantRows(this.classes, tenantId).length + 1,
      stage: optString(stage, "stage", 40) ?? "custom", unitCode: null,
      status: "active", createdAt: at, updatedAt: at };
    const sectionNames = sections ? nameList(sections, "sections") : ["A"];
    const sectionRows = sectionNames.map((n, i) => ({ id: this.idGen("sec"), tenantId,
      classId: cls.id, classCode: cls.code, name: n, ordinal: i + 1, status: "active", createdAt: at, updatedAt: at }));
    this.classes.set(cls.id, cls);
    for (const s of sectionRows) this.sections.set(s.id, s);
    for (const s of subjects) this.addSubjectToClass({ tenantId, actor, classId: cls.id, ...s });
    this.#log(tenantId, actor.accountId, "class_added", { code: clsCode });
    return this.getClass({ tenantId, actor, classId: cls.id });
  }
  addSection({ tenantId, actor, classId, name } = {}) {
    this.killSwitch.assertEnabled("structureMutation");
    this.#institution(tenantId, actor, { write: true });
    const cls = this.classes.get(classId);
    if (!cls || cls.tenantId !== tenantId) fail("NOT_FOUND", "class not found");
    if (cls.status !== "active") fail("INVALID_STATE", "cannot add a section to an archived class");
    const secName = reqString(name, "name", { max: 60 });
    const siblings = this.#tenantRows(this.sections, tenantId).filter((s) => s.classId === classId);
    if (siblings.some((s) => s.name.toLowerCase() === secName.toLowerCase()))
      fail("DUPLICATE", `section already exists in this class: ${secName}`);
    const at = this.now();
    const sec = { id: this.idGen("sec"), tenantId, classId, classCode: cls.code, name: secName,
      ordinal: siblings.length + 1, status: "active", createdAt: at, updatedAt: at };
    this.sections.set(sec.id, sec);
    this.#log(tenantId, actor.accountId, "section_added", { classCode: cls.code, name: secName });
    return clone(sec);
  }
  addSubjectToClass({ tenantId, actor, classId, sectionId = null, code, nameEn, nameBn, kind = "compulsory" } = {}) {
    this.killSwitch.assertEnabled("structureMutation");
    this.#institution(tenantId, actor, { write: true });
    const cls = this.classes.get(classId);
    if (!cls || cls.tenantId !== tenantId) fail("NOT_FOUND", "class not found");
    if (cls.status !== "active") fail("INVALID_STATE", "cannot add subjects to an archived class");
    if (sectionId !== null) {
      const sec = this.sections.get(sectionId);
      if (!sec || sec.tenantId !== tenantId || sec.classId !== classId) fail("NOT_FOUND", "section not found");
    }
    if (!["compulsory", "optional"].includes(kind)) fail("VALIDATION", "kind must be compulsory or optional");
    const subjCode = reqCode(code, "code");
    let subj = this.#tenantRows(this.subjects, tenantId).find((s) => s.code === subjCode);
    const at = this.now();
    if (!subj) {
      subj = { id: this.idGen("subj"), tenantId, code: subjCode,
        nameEn: reqString(nameEn, "nameEn", { max: 120 }),
        nameBn: optString(nameBn, "nameBn", 120) ?? reqString(nameEn, "nameEn", { max: 120 }),
        status: "active", createdAt: at };
      this.subjects.set(subj.id, subj);
    }
    if (this.#tenantRows(this.classSubjects, tenantId)
      .some((l) => l.classId === classId && l.sectionId === sectionId && l.subjectId === subj.id))
      fail("DUPLICATE", `subject ${subjCode} already linked here`);
    const link = { id: this.idGen("csubj"), tenantId, classId, sectionId,
      subjectId: subj.id, subjectCode: subj.code, kind, createdAt: at };
    this.classSubjects.set(link.id, link);
    this.#log(tenantId, actor.accountId, "subject_linked", { classCode: cls.code, subjectCode: subjCode });
    return clone(link);
  }
  addTerm({ tenantId, actor, code, nameEn, nameBn, academicYear, startsOn, endsOn } = {}) {
    this.killSwitch.assertEnabled("structureMutation");
    const inst = this.#institution(tenantId, actor, { write: true });
    const year = reqYear(academicYear ?? inst.academicYear);
    const start = isoDate(startsOn, "startsOn"), end = isoDate(endsOn, "endsOn");
    if (start > end) fail("VALIDATION", "startsOn must be <= endsOn");
    const siblings = this.#tenantRows(this.terms, tenantId)
      .filter((t) => t.academicYear === year && t.status === "active");
    if (siblings.some((t) => start <= t.endsOn && end >= t.startsOn))
      fail("VALIDATION", "term overlaps an existing term in this academic year");
    const termCode = code ? reqCode(code, "code") : `term-${siblings.length + 1}`;
    if (this.#tenantRows(this.terms, tenantId).some((t) => t.academicYear === year && t.code === termCode))
      fail("DUPLICATE", `term code already exists for ${year}: ${termCode}`);
    const at = this.now();
    const term = { id: this.idGen("term"), tenantId, institutionId: inst.id, code: termCode,
      nameEn: reqString(nameEn, "nameEn", { max: 120 }),
      nameBn: optString(nameBn, "nameBn", 120) ?? reqString(nameEn, "nameEn", { max: 120 }),
      ordinal: siblings.length + 1, academicYear: year, startsOn: start, endsOn: end,
      status: "active", createdAt: at, updatedAt: at };
    this.terms.set(term.id, term);
    this.#log(tenantId, actor.accountId, "term_added", { code: termCode, academicYear: year });
    return clone(term);
  }
  /** Archive (never hard-delete) a class and its sections. */
  archiveClass({ tenantId, actor, classId } = {}) {
    this.killSwitch.assertEnabled("structureMutation");
    this.#institution(tenantId, actor, { write: true });
    const cls = this.classes.get(classId);
    if (!cls || cls.tenantId !== tenantId) fail("NOT_FOUND", "class not found");
    if (cls.status === "archived") return this.getClass({ tenantId, actor, classId });
    const at = this.now();
    cls.status = "archived"; cls.updatedAt = at;
    for (const s of this.#tenantRows(this.sections, tenantId))
      if (s.classId === classId && s.status === "active") { s.status = "archived"; s.updatedAt = at; }
    this.#log(tenantId, actor.accountId, "class_archived", { code: cls.code });
    return this.getClass({ tenantId, actor, classId });
  }
}

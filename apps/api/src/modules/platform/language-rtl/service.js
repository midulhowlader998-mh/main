// ধাপ ৭৭২–৭৭৫ ভাষা RTL মূল প্রবাহ। স্মৃতিভিত্তিক রেফারেন্স সেবা:
// উৎপাদনে Map-এর জায়গায় টেবিল বসবে, নিয়মই চুক্তি।
// - শুধু bn/en live; ar/ur/fa/he planned RTL — চালু দাবি নয়,
//   কর্মীদের preview-তে দিক পরীক্ষা হয়, সদস্য পায় না।
// - যন্ত্র-অনুবাদ সবসময় machine_unreviewed ও সৎ বিজ্ঞপ্তিসহ;
//   মানুষের পর্যালোচনা (অন্য ব্যক্তি) ছাড়া reviewed হয় না।
// - অনুবাদ না থাকলে fallback ভাষার আসল লেখা + বিজ্ঞপ্তি;
//   ভাঙা চাবি বা ফাঁকা লেখা কখনো নয়, সব জায়গায় না থাকলে
//   text null ও status missing সৎভাবে।
// - ভাড়াটে পছন্দ: tenant_admin মূল/অনুমোদিত/fallback ভাষা ঠিক
//   করেন; সদস্যের নিজের পছন্দ তার ভিতরেই। ক্রম: স্পষ্ট > নিজের
//   সংরক্ষিত > ভাড়াটে মূল > bn।
import { fail } from "./errors.js";
import {
  SEED_LOCALES, CORE_STRINGS, CORE_KEYS, DIRECTION_RULES,
  isPlainTranslation, placeholdersOf, formatNumber, isolateBidi,
} from "./registry.js";

export const LANGUAGE_ROLES = Object.freeze([
  "super_admin", "reviewer", "translator", "tenant_admin", "member",
]);
const STAFF = ["super_admin", "reviewer", "translator"];
const FORBIDDEN_BODY = ["tenantId", "tenant_id", "actorId", "actor_id",
  "role", "isAdmin", "superAdmin", "reviewed", "reviewerId",
  "direction", "coverage", "live", "auditChain", "writesEnabled",
  "killSwitch", "fallbackText", "resolvedLocale"];
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const KEY_RE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;
const isText = (v, min, max) => typeof v === "string"
  && v.trim().length >= min && v.length <= max
  && !/[<>\u0000-\u001f]/.test(v);
const NOTICE = {
  machine: { bn: CORE_STRINGS["language.machine_unreviewed"].bn,
    en: CORE_STRINGS["language.machine_unreviewed"].en },
  fallback: { bn: CORE_STRINGS["language.fallback_notice"].bn,
    en: CORE_STRINGS["language.fallback_notice"].en },
  notLive: { bn: CORE_STRINGS["language.not_live"].bn,
    en: CORE_STRINGS["language.not_live"].en },
};

export class LanguageRtlService {
  constructor({ writesEnabled = true, killSwitch = null,
    maxAuditRows = 5000, maxTranslations = 5000 } = {}) {
    this.writesEnabled = writesEnabled; this.killSwitch = killSwitch;
    this.maxAuditRows = maxAuditRows;
    this.maxTranslations = maxTranslations;
    this.locales = new Map(SEED_LOCALES.map((l) =>
      [l.code, { ...l, revision: 1 }]));
    this.translations = new Map(); // locale|key -> record
    for (const [key, texts] of Object.entries(CORE_STRINGS))
      for (const code of ["bn", "en"])
        this.translations.set(`${code}|${key}`, {
          locale: code, key, text: texts[code], source: "human",
          provenance: "core_seed", status: "reviewed",
          submittedBy: null, reviewerId: null, reviewReason: null,
          revision: 1 });
    this.tenantPrefs = new Map(); // tenantId -> pref
    this.userPrefs = new Map();   // tenantId|actorId -> locale
    this.audit = []; this.auditDropped = 0; this.seq = 0;
  }
  #actor(actor) {
    if (!actor || !ID_RE.test(actor.tenantId ?? "")
      || !ID_RE.test(actor.actorId ?? "")
      || !LANGUAGE_ROLES.includes(actor.role)) fail("FORBIDDEN", 403);
    return { tenantId: actor.tenantId, actorId: actor.actorId,
      role: actor.role };
  }
  #role(actor, ...roles) {
    const a = this.#actor(actor);
    if (!roles.includes(a.role)) fail("FORBIDDEN", 403);
    return a;
  }
  #body(body, allowed) {
    if (!body || typeof body !== "object" || Array.isArray(body))
      fail("VALIDATION");
    for (const f of Object.keys(body))
      if (!allowed.includes(f)
        || (FORBIDDEN_BODY.includes(f) && !allowed.includes(f)))
        fail("FORBIDDEN_FIELD");
    return body;
  }
  #frozen() {
    if (!this.writesEnabled) return true;
    if (this.killSwitch) {
      try { return this.killSwitch.isEnabled("language_rtl") === false; }
      catch { return true; }
    }
    return false;
  }
  #writable() { if (this.#frozen()) fail("MODULE_DISABLED", 503); }
  isFrozen() { return this.#frozen(); }
  #audit(a, action, targetId, outcome = "ok") {
    this.audit.push({ seq: ++this.seq, tenantId: a.tenantId,
      actorId: a.actorId, role: a.role, action, targetId, outcome });
    if (this.audit.length > this.maxAuditRows) {
      const removed = this.audit.length - this.maxAuditRows;
      this.audit.splice(0, removed); this.auditDropped += removed;
    }
  }
  #locale(code) {
    const loc = typeof code === "string" ? this.locales.get(code) : null;
    if (!loc) fail("NOT_FOUND", 404);
    return loc;
  }
  coverage(code) {
    this.#locale(code);
    const counts = { reviewed: 0, machineUnreviewed: 0,
      draftUnreviewed: 0, rejected: 0, withdrawn: 0, missing: 0 };
    for (const key of CORE_KEYS) {
      const t = this.translations.get(`${code}|${key}`);
      if (!t) counts.missing++;
      else if (t.status === "reviewed") counts.reviewed++;
      else if (t.status === "machine_unreviewed") counts.machineUnreviewed++;
      else if (t.status === "draft_unreviewed") counts.draftUnreviewed++;
      else counts[t.status]++;
    }
    return { locale: code, coreTotal: CORE_KEYS.length, ...counts,
      reviewedPercent: Math.floor(
        (counts.reviewed / CORE_KEYS.length) * 100) };
  }
  #localeView(loc) {
    return { code: loc.code, tag: loc.tag, nameBn: loc.nameBn,
      nameEn: loc.nameEn, nativeName: loc.nativeName,
      direction: loc.direction, script: loc.script, status: loc.status,
      live: loc.status === "live", fallbackLocale: loc.fallbackLocale,
      numberingSystem: loc.numberingSystem, revision: loc.revision,
      coverage: this.coverage(loc.code) };
  }
  listLocales(actor) {
    this.#actor(actor);
    const locales = [...this.locales.values()]
      .map((l) => this.#localeView(l));
    return { locales, total: locales.length,
      live: locales.filter((l) => l.live).map((l) => l.code),
      rtl: locales.filter((l) => l.direction === "rtl")
        .map((l) => l.code),
      directionRules: structuredClone(DIRECTION_RULES) };
  }
  getLocale(actor, code) {
    this.#actor(actor);
    return this.#localeView(this.#locale(code));
  }

  // ---- অনুবাদ জমা ও পর্যালোচনা ----
  submitTranslation(actor, body = {}) {
    const a = this.#role(actor, "translator", "super_admin");
    this.#body(body, ["locale", "key", "text", "source",
      "expectedRevision"]);
    this.#writable();
    const loc = this.#locale(body.locale);
    if (typeof body.key !== "string" || !KEY_RE.test(body.key)
      || body.key.length > 120) fail("VALIDATION");
    if (!["human", "machine"].includes(body.source)) fail("VALIDATION");
    if (!isPlainTranslation(body.text)) fail("PLAIN_TEXT_ONLY", 422);
    const sourceText = CORE_STRINGS[body.key]?.bn;
    if (sourceText && JSON.stringify(placeholdersOf(sourceText))
      !== JSON.stringify(placeholdersOf(body.text)))
      fail("PLACEHOLDER_MISMATCH", 422);
    const id = `${loc.code}|${body.key}`;
    const prior = this.translations.get(id) ?? null;
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== (prior?.revision ?? 0))
      fail("REVISION_CONFLICT", 409);
    if (prior?.status === "reviewed") fail("TRANSLATION_LOCKED", 409);
    const status = body.source === "machine"
      ? "machine_unreviewed" : "draft_unreviewed";
    // একই লেখা আবার জমা: দ্বৈত নথি নয়, আগেরটাই ফেরত।
    if (prior && prior.text === body.text.trim()
      && prior.status === status && prior.submittedBy === a.actorId)
      return { ...this.#translationView(prior), duplicate: true };
    if (!prior && this.translations.size >= this.maxTranslations)
      fail("VALIDATION");
    const rec = { locale: loc.code, key: body.key,
      text: body.text.trim(), source: body.source,
      provenance: body.source, status, submittedBy: a.actorId,
      reviewerId: null, reviewReason: null,
      revision: (prior?.revision ?? 0) + 1 };
    this.translations.set(id, rec);
    this.#audit(a, "language.translation_submitted", id);
    return { ...this.#translationView(rec), duplicate: false };
  }
  #translationView(t) {
    return { locale: t.locale, key: t.key, text: t.text,
      source: t.source, provenance: t.provenance, status: t.status,
      machineUnreviewed: t.status === "machine_unreviewed",
      submittedBy: t.submittedBy, reviewerId: t.reviewerId,
      reviewReason: t.reviewReason, revision: t.revision };
  }
  getTranslation(actor, locale, key) {
    const a = this.#actor(actor);
    this.#locale(locale);
    const t = this.translations.get(`${locale}|${key}`);
    // অপর্যালোচিত লেখা কর্মীদের বাইরে সরাসরি নয়; সদস্য
    // resolveText দিয়ে বিজ্ঞপ্তিসহ পায় (live ভাষায়)।
    if (!t || (!STAFF.includes(a.role) && t.status !== "reviewed"))
      fail("NOT_FOUND", 404);
    return this.#translationView(t);
  }
  reviewTranslation(actor, body = {}) {
    const a = this.#role(actor, "reviewer", "super_admin");
    this.#body(body, ["locale", "key", "decision", "reason"]);
    this.#writable();
    this.#locale(body.locale);
    const t = this.translations.get(`${body.locale}|${body.key}`);
    if (!t) fail("NOT_FOUND", 404);
    if (t.submittedBy === a.actorId) fail("SELF_REVIEW", 403);
    if (!["machine_unreviewed", "draft_unreviewed"].includes(t.status))
      fail("INVALID_STATE", 409);
    if (!["approved", "rejected"].includes(body.decision))
      fail("VALIDATION");
    if (body.decision === "rejected" && !isText(body.reason, 3, 500))
      fail("REASON_REQUIRED");
    if (body.decision === "approved") {
      t.status = "reviewed"; t.reviewerId = a.actorId;
      t.reviewReason = body.reason?.trim() ?? null;
    } else {
      t.status = "rejected"; t.reviewerId = a.actorId;
      t.reviewReason = body.reason.trim();
    }
    t.revision++;
    this.#audit(a, `language.translation_${body.decision}`,
      `${t.locale}|${t.key}`);
    return this.#translationView(t);
  }
  withdrawTranslation(actor, body = {}) {
    const a = this.#role(actor, "reviewer", "super_admin");
    this.#body(body, ["locale", "key", "reason"]);
    // প্রত্যাহার নিরাপত্তার পথ: লেখা বন্ধ থাকলেও চলে।
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    this.#locale(body.locale);
    const t = this.translations.get(`${body.locale}|${body.key}`);
    if (!t || t.provenance === "core_seed") fail("NOT_FOUND", 404);
    if (t.status === "withdrawn")
      return { ...this.#translationView(t), duplicate: true };
    t.status = "withdrawn"; t.reviewReason = body.reason.trim();
    t.revision++;
    this.#audit(a, "language.translation_withdrawn",
      `${t.locale}|${t.key}`);
    return { ...this.#translationView(t), duplicate: false };
  }

  // ---- locale অবস্থা: planned -> preview -> live -> suspended ----
  setLocaleStatus(actor, code, body = {}) {
    const a = this.#role(actor, "super_admin");
    this.#body(body, ["status", "reason", "expectedRevision"]);
    const loc = this.#locale(code);
    if (!isText(body.reason, 3, 500)) fail("REASON_REQUIRED");
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== loc.revision)
      fail("REVISION_CONFLICT", 409);
    if (body.status === loc.status)
      return { ...this.#localeView(loc), duplicate: true };
    const allowed = { planned: ["preview"], preview: ["planned", "live"],
      live: ["suspended"], suspended: ["preview", "live"] };
    if (!allowed[loc.status].includes(body.status))
      fail("INVALID_STATE", 409);
    // বন্ধ করা নিরাপত্তার পথ; বাকি বদল লেখা-বন্ধে নয়।
    if (body.status !== "suspended") this.#writable();
    if (["bn", "en"].includes(loc.code) && body.status === "suspended")
      fail("LOCALE_LOCKED", 409);
    if (body.status === "live") {
      const cov = this.coverage(loc.code);
      if (cov.reviewed !== cov.coreTotal)
        fail("LOCALE_NOT_READY", 422, { coverage: cov });
    }
    loc.status = body.status; loc.revision++;
    this.#audit(a, `language.locale_${body.status}`, loc.code);
    return { ...this.#localeView(loc), duplicate: false };
  }

  // ---- লেখা মীমাংসা: fallback সৎ, ভাঙা চাবি নয় ----
  resolveText(actor, { locale, key, preview = false } = {}) {
    const a = this.#actor(actor);
    const loc = this.#locale(locale);
    if (typeof key !== "string" || !KEY_RE.test(key)) fail("VALIDATION");
    const staffPreview = preview === true && STAFF.includes(a.role);
    if (loc.status !== "live" && !staffPreview)
      fail("LOCALE_NOT_LIVE", 409,
        { locale: loc.code, status: loc.status });
    const chain = [...new Set(
      [loc.code, loc.fallbackLocale, "bn", "en"])];
    for (const code of chain) {
      const t = this.translations.get(`${code}|${key}`);
      if (!t || ["rejected", "withdrawn"].includes(t.status)) continue;
      const isFallback = code !== loc.code;
      const machine = t.status === "machine_unreviewed";
      return { key, requestedLocale: loc.code, resolvedLocale: code,
        direction: this.locales.get(code).direction,
        requestedDirection: loc.direction,
        text: t.text, status: t.status, source: t.source,
        machineUnreviewed: machine, fallback: isFallback,
        preview: staffPreview && loc.status !== "live",
        live: loc.status === "live",
        notice: machine ? { ...NOTICE.machine }
          : isFallback ? { ...NOTICE.fallback } : null };
    }
    return { key, requestedLocale: loc.code, resolvedLocale: null,
      direction: loc.direction, requestedDirection: loc.direction,
      text: null, status: "missing", source: null,
      machineUnreviewed: false, fallback: false,
      preview: staffPreview && loc.status !== "live",
      live: loc.status === "live", notice: { ...NOTICE.fallback } };
  }
  // কর্মীদের RTL দিক-পরীক্ষা: মূল লেখাগুলো fallback/machine
  // অবস্থাসহ, ভাষা live বলে দাবি ছাড়া।
  previewDirection(actor, code) {
    const a = this.#role(actor, ...STAFF);
    const loc = this.#locale(code);
    return { locale: loc.code, direction: loc.direction,
      status: loc.status, live: loc.status === "live",
      notice: loc.status === "live" ? null : { ...NOTICE.notLive },
      coverage: this.coverage(loc.code),
      directionRules: structuredClone(DIRECTION_RULES),
      sampleNumber: formatNumber(loc.code, 1234567),
      isolatedSample: isolateBidi("Midul 123"),
      strings: CORE_KEYS.map((key) =>
        this.resolveText(a, { locale: loc.code, key, preview: true })) };
  }

  // ---- ভাড়াটে ও সদস্যের পছন্দ ----
  #tenantPref(tenantId) {
    return this.tenantPrefs.get(tenantId) ?? {
      tenantId, defaultLocale: "bn", allowedLocales: ["bn", "en"],
      fallbackLocale: "bn", revision: 0, isDefault: true };
  }
  getTenantPreference(actor) {
    const a = this.#actor(actor);
    return structuredClone(this.#tenantPref(a.tenantId));
  }
  setTenantPreference(actor, body = {}) {
    const a = this.#role(actor, "tenant_admin");
    this.#body(body, ["defaultLocale", "allowedLocales",
      "fallbackLocale", "expectedRevision", "reason"]);
    this.#writable();
    const prior = this.#tenantPref(a.tenantId);
    if (body.expectedRevision !== undefined
      && body.expectedRevision !== prior.revision)
      fail("REVISION_CONFLICT", 409);
    if (!Array.isArray(body.allowedLocales)
      || body.allowedLocales.length < 1
      || new Set(body.allowedLocales).size !== body.allowedLocales.length)
      fail("VALIDATION");
    for (const code of body.allowedLocales) {
      const loc = this.#locale(code);
      if (loc.status !== "live") fail("LOCALE_NOT_LIVE", 409,
        { locale: code, status: loc.status });
    }
    if (!body.allowedLocales.includes(body.defaultLocale)
      || !body.allowedLocales.includes(body.fallbackLocale))
      fail("VALIDATION");
    const next = { tenantId: a.tenantId,
      defaultLocale: body.defaultLocale,
      allowedLocales: [...body.allowedLocales],
      fallbackLocale: body.fallbackLocale,
      revision: prior.revision + 1, isDefault: false };
    this.tenantPrefs.set(a.tenantId, next);
    this.#audit(a, "language.tenant_preference_set", a.tenantId);
    return structuredClone(next);
  }
  resetTenantPreference(actor, body = {}) {
    const a = this.#role(actor, "tenant_admin");
    this.#body(body, []);
    const had = this.tenantPrefs.delete(a.tenantId);
    this.#audit(a, "language.tenant_preference_reset", a.tenantId);
    return { ...this.getTenantPreference(a), hadPreference: had };
  }
  setUserPreference(actor, body = {}) {
    const a = this.#actor(actor);
    this.#body(body, ["locale"]);
    this.#writable();
    const loc = this.#locale(body.locale);
    if (loc.status !== "live") fail("LOCALE_NOT_LIVE", 409,
      { locale: loc.code, status: loc.status });
    const pref = this.#tenantPref(a.tenantId);
    if (!pref.allowedLocales.includes(loc.code))
      fail("LOCALE_NOT_ALLOWED", 403, { locale: loc.code });
    this.userPrefs.set(`${a.tenantId}|${a.actorId}`, loc.code);
    this.#audit(a, "language.user_preference_set", loc.code);
    return this.resolvePreference(a);
  }
  resetUserPreference(actor, body = {}) {
    const a = this.#actor(actor);
    this.#body(body, []);
    const had = this.userPrefs.delete(`${a.tenantId}|${a.actorId}`);
    this.#audit(a, "language.user_preference_reset", a.actorId);
    return { ...this.resolvePreference(a), hadPreference: had };
  }
  resolvePreference(actor, { explicitLocale = null } = {}) {
    const a = this.#actor(actor);
    const pref = this.#tenantPref(a.tenantId);
    const usable = (code) => code
      && this.locales.get(code)?.status === "live"
      && pref.allowedLocales.includes(code);
    let code; let source; let preferenceSuspended = false;
    if (explicitLocale !== null && explicitLocale !== undefined) {
      const loc = this.#locale(explicitLocale);
      if (loc.status !== "live") fail("LOCALE_NOT_LIVE", 409,
        { locale: loc.code, status: loc.status });
      if (!pref.allowedLocales.includes(loc.code))
        fail("LOCALE_NOT_ALLOWED", 403, { locale: loc.code });
      code = loc.code; source = "explicit";
    } else {
      const saved = this.userPrefs.get(`${a.tenantId}|${a.actorId}`);
      if (saved && usable(saved)) { code = saved; source = "user"; }
      else {
        if (saved) preferenceSuspended = true;
        code = usable(pref.defaultLocale) ? pref.defaultLocale : "bn";
        source = code === pref.defaultLocale ? "tenant" : "base";
      }
    }
    const loc = this.locales.get(code);
    return { locale: code, tag: loc.tag, direction: loc.direction,
      source, preferenceSuspended,
      tenantDefaultLocale: pref.defaultLocale,
      allowedLocales: [...pref.allowedLocales],
      fallbackLocale: pref.fallbackLocale,
      sampleNumber: formatNumber(code, 1234567) };
  }

  screenData(actor, previewLocale = null) {
    const a = this.#actor(actor);
    const staff = STAFF.includes(a.role);
    return { role: a.role, actorId: a.actorId,
      locales: this.listLocales(a).locales,
      preference: this.resolvePreference(a),
      tenantPreference: this.getTenantPreference(a),
      preview: previewLocale && staff
        ? this.previewDirection(a, previewLocale) : null,
      directionRules: structuredClone(DIRECTION_RULES),
      writesFrozen: this.#frozen(), auditChain: false };
  }
  auditTrail(actor) {
    this.#role(actor, "super_admin");
    return { entries: structuredClone(this.audit),
      total: this.audit.length, auditDropped: this.auditDropped,
      auditChain: false };
  }
  stats(actor) {
    this.#role(actor, "super_admin");
    const byStatus = {};
    for (const l of this.locales.values())
      byStatus[l.status] = (byStatus[l.status] ?? 0) + 1;
    return { locales: this.locales.size, byStatus,
      live: [...this.locales.values()]
        .filter((l) => l.status === "live").map((l) => l.code),
      rtlPlanned: [...this.locales.values()]
        .filter((l) => l.direction === "rtl" && l.status !== "live")
        .map((l) => l.code),
      translations: this.translations.size,
      machineUnreviewed: [...this.translations.values()]
        .filter((t) => t.status === "machine_unreviewed").length,
      tenantPreferences: this.tenantPrefs.size,
      userPreferences: this.userPrefs.size,
      writesFrozen: this.#frozen(), auditChain: false,
      customers: 0, revenue: 0, pilot: 0 };
  }
}

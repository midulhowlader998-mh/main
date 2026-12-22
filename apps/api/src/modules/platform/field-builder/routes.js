// ধাপ ৮৫৮ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা/staffGrant হোস্ট অধিবেশন থেকে; দেহ থেকে
// কখনো নয়। খণ্ডের API (POST /fields, PATCH /fields/:id,
// POST /fields/validate, GET /fields?owner=...) এই নাম-স্থানের
// নিচে বসে, যাতে অন্য বিষয়ের পথের সঙ্গে সংঘর্ষ না হয়।
import { errorMessages } from "./errors.js";
import { fieldBuilderScreen, fieldBuilderErrorScreen }
  from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const FIELD_BUILDER_ROUTES = Object.freeze([
  "POST /api/platform/field-builder/fields",
  "GET /api/platform/field-builder/fields",
  "GET /api/platform/field-builder/fields/:ownerKey/:fieldKey",
  "PATCH /api/platform/field-builder/fields/:ownerKey/:fieldKey",
  "POST /api/platform/field-builder/fields/:ownerKey/:fieldKey/publish",
  "POST /api/platform/field-builder/fields/:ownerKey/:fieldKey/archive",
  "POST /api/platform/field-builder/fields/:ownerKey/:fieldKey/validate",
  "POST /api/platform/field-builder/owners/:ownerKey/reorder",
  "POST /api/platform/field-builder/owners/:ownerKey/validate-submission",
  "GET /api/platform/field-builder/screen",
  "GET /api/admin/platform/field-builder/audit",
  "GET /api/admin/platform/field-builder/stats",
]);
export function createFieldBuilderRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "member",
      staffGrant: actor.staffGrant === true };
    try {
      const base = "/api/platform/field-builder";
      if (method === "POST" && clean === `${base}/fields`)
        return { status: 201, body: service.createField(a, body) };
      if (method === "GET" && clean === `${base}/fields`)
        return { status: 200,
          body: service.listFields(a, query.owner ?? null) };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen: fieldBuilderScreen(
          service.screenData(a, query.owner ?? null,
            query.field ?? null), locale) } };
      if (method === "GET"
        && clean === "/api/admin/platform/field-builder/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET"
        && clean === "/api/admin/platform/field-builder/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${base}/fields/([^/]+)/([^/]+)/(publish|archive|validate)$`));
      if (method === "POST" && m) {
        const fn = { publish: "publishField",
          archive: "archiveField",
          validate: "validateValue" }[m[3]];
        return { status: 200, body: await service[fn](
          a, dec(m[1]), dec(m[2]), body) };
      }
      m = clean.match(new RegExp(
        `^${base}/owners/([^/]+)/(reorder|validate-submission)$`));
      if (method === "POST" && m) {
        const fn = m[2] === "reorder"
          ? "reorderFields" : "validateSubmission";
        return { status: 200,
          body: await service[fn](a, dec(m[1]), body) };
      }
      m = clean.match(new RegExp(
        `^${base}/fields/([^/]+)/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200,
          body: service.getField(a, dec(m[1]), dec(m[2])) };
      if (method === "PATCH" && m)
        return { status: 200, body: service.updateField(
          a, dec(m[1]), dec(m[2]), body) };
      const known = clean.startsWith(base)
        || clean.startsWith("/api/admin/platform/field-builder");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: fieldBuilderErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: fieldBuilderErrorScreen(code, locale) } };
    }
  };
}

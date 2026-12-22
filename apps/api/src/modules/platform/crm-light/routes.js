// ধাপ ৯৪৮ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ
// (unwired)। ভাড়াটে/অভিনেতা/ভূমিকা/staffGrant হোস্ট অধিবেশন
// থেকে; দেহ থেকে কখনো নয়। খণ্ডের API (POST /api/crm/contacts,
// GET /api/crm/contacts, POST /api/crm/deals,
// PATCH /api/crm/deals/{dealId},
// POST /api/crm/contacts/{contactId}/notes) এই নাম-স্থানের নিচে
// বসে, যাতে অন্য বিষয়ের পথের সঙ্গে সংঘর্ষ না হয়।
import { errorMessages } from "./errors.js";
import { crmLightScreen, crmLightErrorScreen } from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const CRM_LIGHT_ROUTES = Object.freeze([
  "POST /api/platform/crm-light/contacts",
  "GET /api/platform/crm-light/contacts",
  "GET /api/platform/crm-light/contacts/:id",
  "PATCH /api/platform/crm-light/contacts/:id",
  "POST /api/platform/crm-light/contacts/:id/withdraw-consent",
  "POST /api/platform/crm-light/contacts/:id/withdraw",
  "POST /api/platform/crm-light/contacts/:id/delete",
  "POST /api/platform/crm-light/contacts/import",
  "POST /api/platform/crm-light/contacts/export",
  "GET /api/platform/crm-light/exports",
  "POST /api/platform/crm-light/contacts/:id/message",
  "POST /api/platform/crm-light/contacts/:id/notes",
  "GET /api/platform/crm-light/contacts/:id/notes",
  "POST /api/platform/crm-light/notes/:id/delete",
  "POST /api/platform/crm-light/deals",
  "GET /api/platform/crm-light/deals",
  "GET /api/platform/crm-light/deals/:id",
  "PATCH /api/platform/crm-light/deals/:id",
  "POST /api/platform/crm-light/tasks",
  "GET /api/platform/crm-light/tasks",
  "PATCH /api/platform/crm-light/tasks/:id",
  "POST /api/platform/crm-light/tasks/:id/remind",
  "POST /api/platform/crm-light/tasks/orphans",
  "GET /api/platform/crm-light/messages",
  "GET /api/platform/crm-light/screen",
  "GET /api/admin/platform/crm-light/audit",
  "GET /api/admin/platform/crm-light/stats",
]);
export function createCrmLightRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "observer",
      staffGrant: actor.staffGrant === true };
    try {
      const base = "/api/platform/crm-light";
      const q = { ...query };
      delete q.locale;
      if (q.limit !== undefined) q.limit = Number(q.limit);
      if (method === "POST" && clean === `${base}/contacts/import`)
        return { status: 200, body: service.importContacts(a, body) };
      if (method === "POST" && clean === `${base}/contacts/export`)
        return { status: 200, body: service.exportContacts(a, body) };
      if (method === "POST" && clean === `${base}/contacts`)
        return { status: 201, body: service.createContact(a, body) };
      if (method === "GET" && clean === `${base}/contacts`)
        return { status: 200, body: service.listContacts(a, q) };
      if (method === "GET" && clean === `${base}/exports`)
        return { status: 200, body: service.listExports(a) };
      if (method === "POST" && clean === `${base}/deals`)
        return { status: 201, body: service.createDeal(a, body) };
      if (method === "GET" && clean === `${base}/deals`)
        return { status: 200, body: service.listDeals(a, q) };
      if (method === "POST" && clean === `${base}/tasks/orphans`)
        return { status: 200, body: service.orphanTasks(a, body) };
      if (method === "POST" && clean === `${base}/tasks`)
        return { status: 201, body: service.createTask(a, body) };
      if (method === "GET" && clean === `${base}/tasks`)
        return { status: 200, body: service.listTasks(a, q) };
      if (method === "GET" && clean === `${base}/messages`)
        return { status: 200, body: service.listMessages(a, q) };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen: crmLightScreen(
          service.screenData(a), locale) } };
      if (method === "GET"
        && clean === "/api/admin/platform/crm-light/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET"
        && clean === "/api/admin/platform/crm-light/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${base}/contacts/([^/]+)/(withdraw-consent|withdraw`
        + "|delete|message|notes)$"));
      if (m && (method === "POST" || method === "GET")) {
        const id = dec(m[1]);
        if (m[2] === "notes" && method === "GET")
          return { status: 200, body: service.listNotes(a, id) };
        if (method !== "POST") throw Object.assign(
          new Error("VALIDATION"), { code: "VALIDATION", status: 405 });
        const fn = { "withdraw-consent": "withdrawConsent",
          withdraw: "withdrawContact", delete: "deleteContact",
          message: "sendMessage", notes: "createNote" }[m[2]];
        const result = await service[fn](a, id, body);
        return { status: m[2] === "notes" ? 201 : 200, body: result };
      }
      m = clean.match(new RegExp(`^${base}/notes/([^/]+)/delete$`));
      if (method === "POST" && m)
        return { status: 200,
          body: service.deleteNote(a, dec(m[1]), body) };
      m = clean.match(new RegExp(`^${base}/tasks/([^/]+)/remind$`));
      if (method === "POST" && m)
        return { status: 200,
          body: await service.remindTask(a, dec(m[1]), body) };
      m = clean.match(new RegExp(`^${base}/contacts/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200,
          body: service.getContact(a, dec(m[1])) };
      if (method === "PATCH" && m)
        return { status: 200,
          body: service.updateContact(a, dec(m[1]), body) };
      m = clean.match(new RegExp(`^${base}/deals/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getDeal(a, dec(m[1])) };
      if (method === "PATCH" && m)
        return { status: 200,
          body: service.updateDeal(a, dec(m[1]), body) };
      m = clean.match(new RegExp(`^${base}/tasks/([^/]+)$`));
      if (method === "PATCH" && m)
        return { status: 200,
          body: service.updateTask(a, dec(m[1]), body) };
      const known = clean.startsWith(base)
        || clean.startsWith("/api/admin/platform/crm-light");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: crmLightErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: crmLightErrorScreen(code, locale) } };
    }
  };
}

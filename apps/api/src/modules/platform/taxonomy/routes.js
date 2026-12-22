// ধাপ ৮৬৩ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ
// (unwired)। ভাড়াটে/অভিনেতা/ভূমিকা/staffGrant হোস্ট অধিবেশন
// থেকে; দেহ থেকে কখনো নয়। খণ্ডের API (POST /taxonomies,
// POST /taxonomies/:id/terms, PATCH /terms/:id,
// GET /terms/:id/entries) এই নাম-স্থানের নিচে বসে, যাতে অন্য
// বিষয়ের পথের সঙ্গে সংঘর্ষ না হয়।
import { errorMessages } from "./errors.js";
import { taxonomyScreen, taxonomyErrorScreen } from "./screen.js";
const dec = (v) => { try { return decodeURIComponent(v); } catch { return v; } };
export const TAXONOMY_ROUTES = Object.freeze([
  "POST /api/platform/taxonomy/taxonomies",
  "GET /api/platform/taxonomy/taxonomies",
  "GET /api/platform/taxonomy/taxonomies/:key",
  "POST /api/platform/taxonomy/taxonomies/:key/withdraw",
  "POST /api/platform/taxonomy/taxonomies/:key/reindex",
  "POST /api/platform/taxonomy/taxonomies/:key/terms",
  "GET /api/platform/taxonomy/taxonomies/:key/terms",
  "GET /api/platform/taxonomy/taxonomies/:key/terms/:slug",
  "PATCH /api/platform/taxonomy/taxonomies/:key/terms/:slug",
  "POST /api/platform/taxonomy/taxonomies/:key/terms/:slug/move",
  "POST /api/platform/taxonomy/taxonomies/:key/terms/:slug/assign",
  "POST /api/platform/taxonomy/taxonomies/:key/terms/:slug/unassign",
  "GET /api/platform/taxonomy/taxonomies/:key/terms/:slug/entries",
  "POST /api/platform/taxonomy/taxonomies/:key/terms/:slug/recheck-entries",
  "POST /api/platform/taxonomy/taxonomies/:key/terms/:slug/aliases",
  "POST /api/platform/taxonomy/taxonomies/:key/terms/:slug/merge",
  "POST /api/platform/taxonomy/taxonomies/:key/terms/:slug/withdraw",
  "POST /api/platform/taxonomy/taxonomies/:key/terms/:slug/delete",
  "GET /api/platform/taxonomy/screen",
  "GET /api/admin/platform/taxonomy/audit",
  "GET /api/admin/platform/taxonomy/stats",
]);
export function createTaxonomyRoutes(service) {
  return async function handle(
    { method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "viewer",
      staffGrant: actor.staffGrant === true };
    try {
      const base = "/api/platform/taxonomy";
      if (method === "POST" && clean === `${base}/taxonomies`)
        return { status: 201, body: service.createTaxonomy(a, body) };
      if (method === "GET" && clean === `${base}/taxonomies`)
        return { status: 200, body: service.listTaxonomies(a) };
      if (method === "GET" && clean === `${base}/screen`)
        return { status: 200, body: { screen: taxonomyScreen(
          service.screenData(a, query.key ?? null), locale) } };
      if (method === "GET"
        && clean === "/api/admin/platform/taxonomy/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET"
        && clean === "/api/admin/platform/taxonomy/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(new RegExp(
        `^${base}/taxonomies/([^/]+)/terms/([^/]+)/`
        + "(move|assign|unassign|recheck-entries|aliases|merge"
        + "|withdraw|delete)$"));
      if (method === "POST" && m) {
        const fn = { move: "moveTerm", assign: "assignEntry",
          unassign: "unassignEntry",
          "recheck-entries": "recheckEntries", aliases: "addAlias",
          merge: "mergeTerm", withdraw: "withdrawTerm",
          delete: "deleteTerm" }[m[3]];
        const result = await service[fn](a, dec(m[1]), dec(m[2]), body);
        return { status: m[3] === "assign" || m[3] === "aliases"
          ? 201 : 200, body: result };
      }
      m = clean.match(new RegExp(
        `^${base}/taxonomies/([^/]+)/terms/([^/]+)/entries$`));
      if (method === "GET" && m)
        return { status: 200,
          body: service.listEntries(a, dec(m[1]), dec(m[2])) };
      m = clean.match(new RegExp(
        `^${base}/taxonomies/([^/]+)/terms/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200,
          body: service.getTerm(a, dec(m[1]), dec(m[2])) };
      if (method === "PATCH" && m)
        return { status: 200,
          body: service.updateTerm(a, dec(m[1]), dec(m[2]), body) };
      m = clean.match(new RegExp(
        `^${base}/taxonomies/([^/]+)/terms$`));
      if (method === "POST" && m)
        return { status: 201,
          body: service.createTerm(a, dec(m[1]), body) };
      if (method === "GET" && m)
        return { status: 200, body: service.listTerms(a, dec(m[1])) };
      m = clean.match(new RegExp(
        `^${base}/taxonomies/([^/]+)/(withdraw|reindex)$`));
      if (method === "POST" && m) {
        const fn = m[2] === "withdraw"
          ? "withdrawTaxonomy" : "reindexTaxonomy";
        return { status: 200,
          body: await service[fn](a, dec(m[1]), body) };
      }
      m = clean.match(new RegExp(`^${base}/taxonomies/([^/]+)$`));
      if (method === "GET" && m)
        return { status: 200, body: service.getTaxonomy(a, dec(m[1])) };
      const known = clean.startsWith(base)
        || clean.startsWith("/api/admin/platform/taxonomy");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: taxonomyErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: taxonomyErrorScreen(code, locale) } };
    }
  };
}

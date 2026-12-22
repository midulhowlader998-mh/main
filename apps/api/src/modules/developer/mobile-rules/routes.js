// ধাপ ৭১৩ প্রান্তবিন্দু কারখানা — ভাগ করা সার্ভারে এখানে যুক্ত নয়;
// সমন্বয়কারী বসাবেন। ভাড়াটে/অভিনেতা/ভূমিকা শুধু হোস্ট অধিবেশন থেকে;
// মূল অংশে (body) কপি এলে সেবা প্রত্যাখ্যান করে।
import { errorMessages } from "./errors.js";
import { mobileRulesScreen, complianceScreen, mobileRulesErrorScreen } from "./screen.js";

export const MOBILE_RULES_ROUTES = Object.freeze([
  "GET /api/developer/mobile-rules/default",
  "GET /api/developer/mobile-rules/profiles",
  "POST /api/developer/mobile-rules/profiles",
  "GET /api/developer/mobile-rules/screen",
  "GET /api/developer/mobile-rules/profiles/:slug",
  "POST /api/developer/mobile-rules/profiles/:slug/update",
  "POST /api/developer/mobile-rules/profiles/:slug/submit",
  "POST /api/developer/mobile-rules/profiles/:slug/review",
  "POST /api/developer/mobile-rules/profiles/:slug/publish",
  "POST /api/developer/mobile-rules/profiles/:slug/archive",
  "POST /api/developer/mobile-rules/profiles/:slug/check",
  "POST /api/developer/mobile-rules/check",
  "POST /api/developer/mobile-rules/drafts",
  "GET /api/developer/mobile-rules/drafts",
  "POST /api/developer/mobile-rules/drafts/purge",
  "POST /api/developer/mobile-rules/drafts/:id/sync",
  "POST /api/developer/mobile-rules/drafts/:id/discard",
  "GET /api/developer/mobile-rules/preferences",
  "POST /api/developer/mobile-rules/preferences",
  "GET /api/developer/mobile-rules/audit",
  "GET /api/developer/mobile-rules/stats",
]);

export function createMobileRulesRoutes(service) {
  const actorOf = (c) => ({
    tenantId: c.tenantId ?? null, actorId: c.actorId ?? null,
    role: c.role ?? "member",
  });
  return async function handle({ method, path, actor = {}, body = {}, query = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = actorOf(actor);
    const dec = (s) => { try { return decodeURIComponent(s); } catch { return null; } };
    try {
      if (method === "GET" && clean === "/api/developer/mobile-rules/default")
        return { status: 200, body: service.defaultRules(a) };
      if (method === "GET" && clean === "/api/developer/mobile-rules/profiles")
        return { status: 200, body: service.listProfiles(a) };
      if (method === "POST" && clean === "/api/developer/mobile-rules/profiles")
        return { status: 201, body: service.createProfile(a, body) };
      if (method === "GET" && clean === "/api/developer/mobile-rules/screen") {
        const result = service.listProfiles(a);
        return { status: 200, body: { screen: mobileRulesScreen(result, locale), total: result.total } };
      }
      if (method === "POST" && clean === "/api/developer/mobile-rules/check") {
        const result = service.checkAgainstDefault(a, body);
        return { status: 200, body: { ...result, screen: complianceScreen(result, locale) } };
      }
      if (method === "POST" && clean === "/api/developer/mobile-rules/drafts")
        return { status: 201, body: service.saveDraft(a, body) };
      if (method === "GET" && clean === "/api/developer/mobile-rules/drafts")
        return { status: 200, body: service.listDrafts(a) };
      if (method === "POST" && clean === "/api/developer/mobile-rules/drafts/purge")
        return { status: 200, body: service.purgeDrafts(a) };
      if (method === "GET" && clean === "/api/developer/mobile-rules/preferences")
        return { status: 200, body: service.getPreference(a) };
      if (method === "POST" && clean === "/api/developer/mobile-rules/preferences")
        return { status: 200, body: service.setPreference(a, body) };
      if (method === "GET" && clean === "/api/developer/mobile-rules/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === "/api/developer/mobile-rules/stats")
        return { status: 200, body: service.stats(a) };

      const draftAction = clean.match(/^\/api\/developer\/mobile-rules\/drafts\/([^/]+)\/(sync|discard)$/);
      if (method === "POST" && draftAction) {
        const id = dec(draftAction[1]);
        if (id === null) return notFound(locale);
        return { status: 200, body: draftAction[2] === "sync"
          ? await service.syncDraft(a, id) : service.discardDraft(a, id) };
      }
      const profileAction = clean.match(
        /^\/api\/developer\/mobile-rules\/profiles\/([^/]+)\/(update|submit|review|publish|archive|check)$/);
      if (method === "POST" && profileAction) {
        const slug = dec(profileAction[1]);
        if (slug === null) return notFound(locale);
        switch (profileAction[2]) {
          case "update": return { status: 200, body: service.updateProfile(a, slug, body) };
          case "submit": return { status: 200, body: service.submitProfile(a, slug) };
          case "review": return { status: 200, body: service.reviewProfile(a, slug, body) };
          case "publish": return { status: 200, body: service.publishProfile(a, slug) };
          case "archive": return { status: 200, body: service.archiveProfile(a, slug, body) };
          case "check": {
            const result = service.checkAgainstProfile(a, slug, body);
            return { status: 200, body: { ...result, screen: complianceScreen(result, locale) } };
          }
        }
      }
      const profileGet = clean.match(/^\/api\/developer\/mobile-rules\/profiles\/([^/]+)$/);
      if (method === "GET" && profileGet) {
        const slug = dec(profileGet[1]);
        if (slug === null) return notFound(locale);
        return { status: 200, body: service.getProfile(a, slug) };
      }

      const known = clean.startsWith("/api/developer/mobile-rules");
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: mobileRulesErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code) },
          screen: mobileRulesErrorScreen(code, locale) } };
    }
  };
  function notFound(locale) {
    return { status: 404,
      body: { error: { code: "NOT_FOUND", messages: errorMessages("NOT_FOUND") },
        screen: mobileRulesErrorScreen("NOT_FOUND", locale) } };
  }
}

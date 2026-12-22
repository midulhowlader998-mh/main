// ধাপ ৬৫৬–৬৬০ পথ-কারখানা: যৌথ সার্ভারে যুক্ত করা সমন্বয়কারীর কাজ।
// ভাড়াটে/অভিনেতা/ভূমিকা/staffGrant/বয়স-অবস্থা/IP হোস্ট অধিবেশন
// থেকে; দেহ থেকে কখনো নয়। টোকেন শুধু Authorization শিরোনামে আসে;
// ক্লায়েন্ট-যাচাই client_secret_post বা Basic শিরোনামে।
import { errorMessages } from "./errors.js";
import { ssoConsentScreen, ssoErrorScreen, ssoScreen } from "./screen.js";
export const SSO_ROUTES = Object.freeze([
  "POST /api/identity/sso/clients",
  "GET /api/identity/sso/clients",
  "GET /api/identity/sso/clients/:id",
  "PATCH /api/identity/sso/clients/:id",
  "POST /api/identity/sso/clients/:id/disable",
  "POST /api/identity/sso/clients/:id/rotate-secret",
  "GET /oauth/authorize",
  "POST /oauth/authorize/approve",
  "POST /oauth/authorize/deny",
  "POST /oauth/token",
  "POST /oauth/revoke",
  "POST /oauth/introspect",
  "GET /oauth/userinfo",
  "GET /.well-known/openid-configuration",
  "GET /api/identity/sso/consents",
  "POST /api/identity/sso/consents/:id/revoke",
  "GET /api/identity/sso/screen",
  "GET /api/admin/identity/sso/audit",
  "GET /api/admin/identity/sso/stats",
]);
// OAuth-প্রচলিত snake_case ও camelCase দুটোই গ্রহণ, ভিতরে এক রূপ।
const normalize = (body = {}) => {
  const out = { ...body };
  const map = { client_id: "clientId", client_secret: "clientSecret",
    redirect_uri: "redirectUri", grant_type: "grantType",
    code_verifier: "codeVerifier", refresh_token: "refreshToken",
    response_type: "responseType", code_challenge: "codeChallenge",
    code_challenge_method: "codeChallengeMethod",
    request_id: "requestId", approved_scopes: "approvedScopes" };
  for (const [snake, camel] of Object.entries(map))
    if (out[camel] === undefined && out[snake] !== undefined)
      out[camel] = out[snake];
  return out;
};
export function createSsoProviderRoutes(service) {
  return async function handle({ method, path, actor = {}, headers = {},
    body = {}, query = {}, ip = null } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const a = { tenantId: actor.tenantId ?? null,
      actorId: actor.actorId ?? null, role: actor.role ?? "member",
      staffGrant: actor.staffGrant === true, ageBand: actor.ageBand ?? null };
    const authHeader = headers.authorization ?? headers.Authorization ?? "";
    const bearer = /^Bearer\s+(.+)$/i.exec(authHeader);
    const rawToken = bearer ? bearer[1].trim() : null;
    const basic = /^Basic\s+(.+)$/i.exec(authHeader);
    let basicClient = {};
    if (basic) {
      try {
        const decoded = Buffer.from(basic[1], "base64").toString("utf8");
        const at = decoded.indexOf(":");
        if (at > 0) basicClient = {
          clientId: decodeURIComponent(decoded.slice(0, at)),
          clientSecret: decodeURIComponent(decoded.slice(at + 1)) };
      } catch { basicClient = {}; }
    }
    const b = { ...basicClient, ...normalize(body ?? {}) };
    try {
      if (method === "POST" && clean === "/api/identity/sso/clients")
        return { status: 201, body: service.registerClient(a, b) };
      if (method === "GET" && clean === "/api/identity/sso/clients")
        return { status: 200, body: service.listClients(a) };
      if (method === "GET" && clean === "/oauth/authorize") {
        const prepared = service.prepareAuthorization(a, normalize({
          client_id: query.client_id ?? query.clientId,
          response_type: query.response_type ?? query.responseType ?? "code",
          redirect_uri: query.redirect_uri ?? query.redirectUri,
          scope: query.scope, scopes: query.scopes,
          state: query.state, nonce: query.nonce,
          code_challenge: query.code_challenge ?? query.codeChallenge,
          code_challenge_method: query.code_challenge_method
            ?? query.codeChallengeMethod }));
        return { status: 200, body: { ...prepared,
          screen: ssoConsentScreen(prepared, locale) } };
      }
      if (method === "POST" && clean === "/oauth/authorize/approve")
        return { status: 200, body: service.approveAuthorization(
          a, b.requestId, b) };
      if (method === "POST" && clean === "/oauth/authorize/deny")
        return { status: 200,
          body: service.denyAuthorization(a, b.requestId) };
      if (method === "POST" && clean === "/oauth/token")
        return { status: 200,
          body: await service.exchangeToken(b, { ip }) };
      if (method === "POST" && clean === "/oauth/revoke")
        return { status: 200, body: service.revokeToken(
          b, a.actorId ? a : null) };
      if (method === "POST" && clean === "/oauth/introspect")
        return { status: 200, body: service.introspect(b) };
      if (method === "GET" && clean === "/oauth/userinfo")
        return { status: 200, body: await service.userinfo(rawToken) };
      if (method === "GET" && clean === "/.well-known/openid-configuration")
        return { status: 200, body: service.discovery() };
      if (method === "GET" && clean === "/api/identity/sso/consents")
        return { status: 200, body: service.listConsents(a) };
      if (method === "GET" && clean === "/api/identity/sso/screen") {
        const clients = (a.role === "developer" || a.staffGrant)
          ? service.listClients(a) : { clients: [], signingBound: false };
        const consents = a.actorId ? service.listConsents(a).consents : [];
        return { status: 200, body: { screen: ssoScreen(
          { clients: clients.clients, consents, role: a.role,
            signingBound: clients.signingBound }, locale) } };
      }
      if (method === "GET" && clean === "/api/admin/identity/sso/audit")
        return { status: 200, body: service.auditTrail(a) };
      if (method === "GET" && clean === "/api/admin/identity/sso/stats")
        return { status: 200, body: service.stats(a) };
      let m = clean.match(/^\/api\/identity\/sso\/clients\/([^/]+)$/);
      if (m && method === "GET")
        return { status: 200,
          body: service.getClient(a, decodeURIComponent(m[1])) };
      if (m && method === "PATCH")
        return { status: 200, body: service.updateClient(
          a, decodeURIComponent(m[1]), b) };
      m = clean.match(
        /^\/api\/identity\/sso\/clients\/([^/]+)\/(disable|rotate-secret)$/);
      if (m && method === "POST" && m[2] === "disable")
        return { status: 200,
          body: service.disableClient(a, decodeURIComponent(m[1])) };
      if (m && method === "POST" && m[2] === "rotate-secret")
        return { status: 200,
          body: service.rotateClientSecret(a, decodeURIComponent(m[1])) };
      m = clean.match(/^\/api\/identity\/sso\/consents\/([^/]+)\/revoke$/);
      if (m && method === "POST")
        return { status: 200,
          body: service.revokeConsent(a, decodeURIComponent(m[1])) };
      const known = clean.startsWith("/api/identity/sso")
        || clean.startsWith("/api/admin/identity/sso")
        || clean.startsWith("/oauth/")
        || clean === "/.well-known/openid-configuration";
      const code = known ? "VALIDATION" : "NOT_FOUND";
      return { status: known ? 405 : 404,
        body: { error: { code, messages: errorMessages(code) },
          screen: ssoErrorScreen(code, locale) } };
    } catch (e) {
      const code = e.code ?? "INTERNAL";
      const details = e.details ? { details: e.details } : {};
      return { status: e.status ?? 500,
        body: { error: { code, messages: errorMessages(code), ...details },
          screen: ssoErrorScreen(code, locale) } };
    }
  };
}

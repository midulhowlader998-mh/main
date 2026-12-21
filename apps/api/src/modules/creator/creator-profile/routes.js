// Creator-profile API surface (step 408). Pure handler factory;
// shared wiring/OpenAPI are the Coordinator's — not claimed live
// until wired. Actor, tenant, role and child/age claims come from
// the host session argument, never body/query: any role/tenantId/
// status/ownerId in the payload is dropped by the field whitelists
// before the service sees it. Private contact/payout fields and fake
// follower/sales/rating/badge fields are forwarded on purpose so the
// service rejects them loudly instead of silently ignoring them.
import { errorBody, CreatorProfileError } from "./errors.js";
import {
  screenForCreatorProfile, screenForCreatorProfileEdit,
  screenForCreatorProfileUnavailable,
} from "./screen.js";

export const CREATOR_PROFILE_ROUTES = Object.freeze([
  "GET /api/creators/{slug}",
  "GET /api/creators/{slug}/screen",
  "GET /api/me/creator-profile",
  "PATCH /api/me/creator-profile",
  "GET /api/me/creator-profile/screen",
  "POST /api/me/creator-profile/publish",
  "POST /api/me/creator-profile/hide",
  "POST /api/me/creator-profile/unhide",
  "POST /api/me/creator-profile/verification",
  "GET /api/me/creator-profile/verification",
  "POST /api/ops/creator-profiles/{id}/verification/{verificationId}/decision",
  "POST /api/ops/creator-profiles/{id}/verification/{verificationId}/revoke",
  "POST /api/ops/creator-profiles/{id}/suspend",
  "POST /api/ops/creator-profiles/{id}/reinstate",
  "GET /api/ops/creator-profiles/{id}/receipt-identity",
  "GET /api/ops/creator-profiles/{id}/audit",
]);

const ID = "([A-Za-z0-9][A-Za-z0-9._-]{0,127})";
const SLUG = "([a-z0-9][a-z0-9-]{2,59})";
const PUBLIC_PATH = new RegExp(`^/api/creators/${SLUG}(/screen)?$`);
const OPS_PATH = new RegExp(
  `^/api/ops/creator-profiles/${ID}/(suspend|reinstate|receipt-identity|audit)$`);
const OPS_VERIFICATION_PATH = new RegExp(
  `^/api/ops/creator-profiles/${ID}/verification/${ID}/(decision|revoke)$`);

const pick = (body, fields) => Object.fromEntries(
  fields.filter((f) => body?.[f] !== undefined).map((f) => [f, body[f]]));

// Forwarded so the service can reject them, never store them.
const FORBIDDEN = [
  "email", "phone", "phoneNumber", "mobile", "payout", "payoutMethod",
  "bankAccount", "bkash", "nagad", "address", "homeAddress", "nid",
  "dateOfBirth", "dob",
  "followerCount", "followers", "followingCount", "salesCount",
  "buyerCount", "soldCount", "revenue", "income", "earnings", "rating",
  "ratingCount", "reviewCount", "verified", "isVerified", "badge",
  "badges", "verificationLevel", "bestSeller", "topCreator",
];
const PROFILE_FIELDS = ["slug", "displayNameBn", "displayNameEn",
  "headlineBn", "headlineEn", "bioBn", "bioEn", "avatarRef", "coverRef",
  "skills", "languages", "areaBn", "areaEn", "links", "expectedVersion",
  "idempotencyKey", ...FORBIDDEN];

export function createCreatorProfileRoutes(service) {
  return async function handle({ method, path, actor, query = {}, body = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const publicMatch = clean.match(PUBLIC_PATH);
    const opsMatch = clean.match(OPS_PATH);
    const opsVerificationMatch = clean.match(OPS_VERIFICATION_PATH);
    const known = clean.startsWith("/api/me/creator-profile") ||
      Boolean(publicMatch || opsMatch || opsVerificationMatch);
    try {
      if (method === "GET" && publicMatch && !publicMatch[2]) {
        const data = await service.getBySlug(actor, publicMatch[1]);
        if (data.redirect)
          return { status: 308, body: { data },
            headers: { location: `/api/creators/${data.slug}` } };
        return { status: 200, body: { data } };
      }
      if (method === "GET" && publicMatch && publicMatch[2]) {
        try {
          const data = await service.getBySlug(actor, publicMatch[1]);
          if (data.redirect)
            return { status: 308, body: { data },
              headers: { location: `/api/creators/${data.slug}/screen` } };
          return { status: 200,
            body: { html: screenForCreatorProfile(data, locale) } };
        } catch (e) {
          if (e instanceof CreatorProfileError &&
              e.code === "PROFILE_UNAVAILABLE")
            return { status: 404,
              body: { html: screenForCreatorProfileUnavailable(locale) } };
          throw e;
        }
      }
      if (method === "GET" && clean === "/api/me/creator-profile")
        return { status: 200, body: { data: service.getOwnProfile(actor) } };
      if (method === "PATCH" && clean === "/api/me/creator-profile") {
        const data = service.upsertOwnProfile(actor, pick(body, PROFILE_FIELDS));
        return { status: data.duplicate ? 200 : 200, body: { data } };
      }
      if (method === "GET" && clean === "/api/me/creator-profile/screen")
        return { status: 200, body: { html: screenForCreatorProfileEdit(
          service.getOwnProfile(actor), locale) } };
      if (method === "POST" && clean === "/api/me/creator-profile/publish")
        return { status: 200, body: { data: service.publishOwn(actor) } };
      if (method === "POST" && clean === "/api/me/creator-profile/hide")
        return { status: 200, body: { data: service.hideOwn(actor) } };
      if (method === "POST" && clean === "/api/me/creator-profile/unhide")
        return { status: 200, body: { data: service.unhideOwn(actor) } };
      if (method === "POST" && clean === "/api/me/creator-profile/verification") {
        const data = service.applyVerification(actor,
          pick(body, ["level", "evidenceRef", "idempotencyKey", ...FORBIDDEN]));
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "GET" && clean === "/api/me/creator-profile/verification")
        return { status: 200,
          body: { data: service.listOwnVerifications(actor) } };
      if (opsVerificationMatch && method === "POST") {
        const [, id, verificationId, action] = opsVerificationMatch;
        if (action === "decision")
          return { status: 200, body: { data: await service.decideVerification(
            actor, id, verificationId, pick(body, ["decision", "reason"])) } };
        return { status: 200, body: { data: service.revokeVerification(
          actor, id, verificationId, pick(body, ["reason"])) } };
      }
      if (opsMatch) {
        const [, id, action] = opsMatch;
        if (method === "POST" && action === "suspend")
          return { status: 200, body: { data: service.suspendProfile(
            actor, id, pick(body, ["reason"])) } };
        if (method === "POST" && action === "reinstate")
          return { status: 200,
            body: { data: service.reinstateProfile(actor, id) } };
        if (method === "GET" && action === "receipt-identity")
          return { status: 200,
            body: { data: service.receiptIdentity(actor, id) } };
        if (method === "GET" && action === "audit")
          return { status: 200, body: { data: service.listAudit(actor, id) } };
      }
      if (known) return { status: 405, body: errorBody("METHOD_NOT_ALLOWED") };
      return { status: 404, body: errorBody("NOT_FOUND") };
    } catch (e) {
      if (e instanceof CreatorProfileError)
        return { status: e.status, body: errorBody(e.code, e.extra) };
      throw e;
    }
  };
}

/**
 * Wave 13 Dev2: sso + ads + automation + analytics wired end to end
 * over real HTTP — OAuth code+PKCE with client-credential token
 * endpoint, ads owner/ops split with public serving and
 * session-viewer events, tenant-bound automation (manual trigger,
 * signed webhook, template marketplace) and tenant-bound analytics
 * (integration ingest, audit reads, export/privacy gates). Body
 * spoofing (ownerId/actorId/tenantId/viewerKey/paymentConfirmation)
 * must never grant anything.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createWiredApp } from "../wiring.js";
import { GROWTH_MODULES } from "../growth-wiring.js";
import { PERMISSION_BY_CODE } from "../../modules/rbac/catalog.js";
import { isValidPermission } from "../permissions.js";
import { signWebhook } from "../../modules/automation/index.js";

async function withWired(options, fn) {
  const app = await createWiredApp({ loadModuleCode: false, rateLimit: false, ...options });
  const { port } = await app.start(0);
  try {
    return await fn(app, `http://127.0.0.1:${port}`);
  } finally {
    await app.close();
  }
}

class Client {
  constructor(base) {
    this.base = base;
    this.cookies = new Map();
  }
  async req(method, path, { body, rawBody, csrf = true, headers = {} } = {}) {
    const h = { ...headers };
    if (this.cookies.size) {
      h.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    }
    if (csrf && !["GET", "HEAD"].includes(method)) {
      const token = [...this.cookies].find(([k]) => k.endsWith("csrf"))?.[1];
      if (token) h["x-csrf-token"] = token;
    }
    if (body !== undefined || rawBody !== undefined) {
      h["content-type"] = "application/json";
    }
    const res = await fetch(`${this.base}${path}`, {
      method, headers: h,
      body: rawBody ?? (body === undefined ? undefined : JSON.stringify(body)),
    });
    for (const setCookie of res.headers.getSetCookie()) {
      const [pair] = setCookie.split(";");
      const eq = pair.indexOf("=");
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (value === "" || /max-age=0/i.test(setCookie)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const json = await res.json().catch(() => null);
    return { status: res.status, json, data: json?.data, error: json?.error, headers: res.headers };
  }
  get(p, opts) { return this.req("GET", p, opts); }
  post(p, body = {}, opts) { return this.req("POST", p, { body, ...opts }); }
  patch(p, body = {}, opts) { return this.req("PATCH", p, { body, ...opts }); }
  delete(p, opts) { return this.req("DELETE", p, opts); }
}

const PASSWORD = "correct-horse-9";
async function makeUser(base, handle) {
  const client = new Client(base);
  const registered = await client.post("/api/v1/auth/register", {
    email: `${handle}@example.com`, handle, displayName: handle,
    password: PASSWORD, dateOfBirth: "2000-01-15",
    termsAccepted: true, termsVersion: "v1",
  });
  assert.equal(registered.status, 202, JSON.stringify(registered.json));
  const login = await client.post("/api/v1/auth/login", {
    email: `${handle}@example.com`, password: PASSWORD,
  });
  assert.equal(login.status, 200, JSON.stringify(login.json));
  return { client, accountId: login.data.accountId, handle };
}
async function makeTenant(client, slug) {
  const created = await client.post("/api/v1/tenants", {
    slug, kind: "school", displayName: slug,
    idempotencyKey: `tenant-create-${slug}`,
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  return created.data;
}
async function addMember(owner, tenant, user, role) {
  const invited = await owner.client.post(`/api/v1/tenants/${tenant.id}/members`,
    { accountId: user.accountId, role });
  assert.equal(invited.status, 202, JSON.stringify(invited.json));
  const accepted = await user.client.post(
    `/api/v1/tenants/invites/${invited.data.id}/accept`, {});
  assert.equal(accepted.status, 201, JSON.stringify(accepted.json));
  const ctx = await user.client.post("/api/v1/tenants/context", { tenantId: tenant.id });
  assert.equal(ctx.status, 200, JSON.stringify(ctx.json));
}
async function makeOps(app, base, handle) {
  const ops = await makeUser(base, handle);
  app.services.rbac.bootstrapPlatformSuperAdmin(ops.accountId,
    { by: "host", reason: "growth wiring test operator" });
  return ops;
}
async function makeModerator(app, base, ops, handle) {
  const moderator = await makeUser(base, handle);
  const assigned = await ops.client.post("/api/v1/rbac/assignments",
    { userId: moderator.accountId, roleCode: "platform_ops", reason: "moderator" });
  assert.equal(assigned.status, 201, JSON.stringify(assigned.json));
  return moderator;
}

test("route table: 121 growth routes, every gate catalog-backed", async () => {
  await withWired({}, async (app, base) => {
    const anon = new Client(base);
    // SEC-19: route map is ops-only; anonymous gets 401, ops gets the map.
    assert.equal((await anon.get("/api/v1")).status, 401);
    const ops = await makeOps(app, base, "route_person");
    const index = await ops.client.get("/api/v1");
    const mine = index.data.routes.filter((r) => GROWTH_MODULES.includes(r.module));
    assert.equal(mine.length, 121); // +19 ads-structure +9 analytics-core (steps 516-525)
    const byModule = {};
    for (const r of mine) byModule[r.module] = (byModule[r.module] ?? 0) + 1;
    assert.deepEqual(byModule,
      { sso: 18, ads: 56, automation: 22, analytics: 25 });
    for (const route of mine) {
      assert.ok(route.path.startsWith("/api/v1/"), route.path);
      assert.ok(isValidPermission(route.permission),
        `${route.method} ${route.path} -> ${route.permission}`);
      if (route.permission.includes(".") &&
          route.permission !== "public:signature-verified") {
        assert.ok(PERMISSION_BY_CODE.has(route.permission),
          `${route.permission} exists in the RBAC catalog`);
      }
    }
    const modules = await anon.get("/health/modules?limit=100");
    for (const name of GROWTH_MODULES) {
      assert.equal(modules.data.modules.find((m) => m.name === name)?.wired, true, `${name} wired`);
    }
  });
});

// ================================ sso ================================

const REDIRECT = "https://third.example.com/callback";
const VERIFIER = "growth-verifier-0123456789-abcdefghijklmnopqrstuvwxyz";
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");
const authorizeQuery = (clientId, over = {}) => {
  const q = new URLSearchParams({
    client_id: clientId, redirect_uri: REDIRECT, response_type: "code",
    scope: "openid profile email offline_access", state: "state-unguessable-1",
    code_challenge: CHALLENGE, code_challenge_method: "S256", ...over,
  });
  return `/api/v1/sso/authorize?${q}`;
};
const authorizeBody = (clientId, over = {}) => ({
  client_id: clientId, redirect_uri: REDIRECT, response_type: "code",
  scope: "openid profile email offline_access", state: "state-unguessable-1",
  code_challenge: CHALLENGE, code_challenge_method: "S256", ...over,
});
const basic = (id, secret) => ({
  authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`,
});

test("sso: register client, consent, code+PKCE, tokens, userinfo, refresh reuse", async () => {
  await withWired({}, async (app, base) => {
    const anon = new Client(base);
    assert.equal((await anon.get("/api/v1/sso/clients")).status, 401);
    assert.equal((await anon.get("/api/v1/sso/userinfo")).status, 401);

    const owner = await makeUser(base, "sso_owner");
    const user = await makeUser(base, "sso_user");
    const created = await owner.client.post("/api/v1/sso/clients", {
      name: "Third Site", redirectUris: [REDIRECT],
      allowedScopes: ["openid", "profile", "email", "offline_access"],
      ownerId: user.accountId, // spoof attempt: ignored
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    const { client, clientSecret } = created.data;
    assert.equal(client.ownerId, owner.accountId);
    assert.ok(clientSecret && created.data.secretShownOnce);
    assert.ok(!JSON.stringify(client).includes(clientSecret));

    // Another owner sees a plain 404; list is own-only.
    assert.equal((await user.client.get(
      `/api/v1/sso/clients/${client.clientId}`)).status, 404);
    assert.equal((await user.client.get("/api/v1/sso/clients")).data.clients.length, 0);
    assert.equal((await owner.client.get("/api/v1/sso/clients")).data.clients.length, 1);

    // Authorize needs a session; then consent descriptor first.
    assert.equal((await anon.get(authorizeQuery(client.clientId))).status, 401);
    const consent = await user.client.get(authorizeQuery(client.clientId));
    assert.equal(consent.status, 200, JSON.stringify(consent.json));
    assert.equal(consent.data.status, "consent_required");
    assert.deepEqual(consent.data.consent.scopes.map((s) => s.scope),
      ["openid", "profile", "email", "offline_access"]);
    // Bad redirect / missing state are errors, never redirects.
    const badRedirect = await user.client.get(authorizeQuery(client.clientId,
      { redirect_uri: "https://evil.example.com/callback" }));
    assert.equal(badRedirect.status, 400);
    assert.equal(badRedirect.error.code, "REDIRECT_URI_MISMATCH");
    const noState = await user.client.get(
      authorizeQuery(client.clientId, { state: "" }));
    assert.equal(noState.status, 400);
    assert.equal(noState.error.code, "STATE_REQUIRED");

    const approved = await user.client.post("/api/v1/sso/authorize/approve",
      authorizeBody(client.clientId));
    assert.equal(approved.status, 200, JSON.stringify(approved.json));
    assert.equal(approved.data.status, "approved");
    assert.ok(approved.data.redirectTo.startsWith(`${REDIRECT}?code=`));
    const code = approved.data.code;

    // Token endpoint: no session needed, client credentials are.
    const wrongSecret = await anon.post("/api/v1/sso/token", {
      grant_type: "authorization_code", code, redirect_uri: REDIRECT,
      code_verifier: VERIFIER,
    }, { headers: basic(client.clientId, "wrong-secret") });
    assert.equal(wrongSecret.status, 401);
    assert.equal(wrongSecret.error.details.oauthError, "invalid_client");
    assert.match(wrongSecret.headers.get("www-authenticate") ?? "", /Basic/);
    const passwordGrant = await anon.post("/api/v1/sso/token", {
      grant_type: "password", username: "sso_user", password: PASSWORD,
    }, { headers: basic(client.clientId, clientSecret) });
    assert.equal(passwordGrant.status, 400);
    assert.equal(passwordGrant.error.details.oauthError, "unsupported_grant_type");

    const tokens = await anon.post("/api/v1/sso/token", {
      grant_type: "authorization_code", code, redirect_uri: REDIRECT,
      code_verifier: VERIFIER,
    }, { headers: basic(client.clientId, clientSecret) });
    assert.equal(tokens.status, 200, JSON.stringify(tokens.json));
    assert.equal(tokens.data.token_type, "Bearer");
    assert.ok(tokens.data.access_token && tokens.data.refresh_token);

    const info = await anon.get("/api/v1/sso/userinfo", {
      headers: { authorization: `Bearer ${tokens.data.access_token}` },
    });
    assert.equal(info.status, 200, JSON.stringify(info.json));
    assert.equal(info.data.sub, user.accountId);
    assert.equal(info.data.name, "sso_user");
    assert.equal(info.data.email, "sso_user@example.com");
    assert.equal(info.data.email_verified, false);
    assert.ok(!("phone" in info.data) && !("dateOfBirth" in info.data));

    const introspect = await anon.post("/api/v1/sso/introspect",
      { token: tokens.data.access_token },
      { headers: basic(client.clientId, clientSecret) });
    assert.equal(introspect.data.active, true);
    assert.equal(introspect.data.sub, user.accountId);

    // Refresh rotates; reusing the old token kills the whole family.
    const refreshed = await anon.post("/api/v1/sso/token", {
      grant_type: "refresh_token", refresh_token: tokens.data.refresh_token,
    }, { headers: basic(client.clientId, clientSecret) });
    assert.equal(refreshed.status, 200, JSON.stringify(refreshed.json));
    const reuse = await anon.post("/api/v1/sso/token", {
      grant_type: "refresh_token", refresh_token: tokens.data.refresh_token,
    }, { headers: basic(client.clientId, clientSecret) });
    assert.equal(reuse.status, 400);
    assert.equal(reuse.error.code, "REFRESH_REUSE_DETECTED");
    assert.equal((await anon.get("/api/v1/sso/userinfo", {
      headers: { authorization: `Bearer ${refreshed.data.access_token}` },
    })).status, 401, "family revoked after refresh reuse");

    // Consent list + withdrawal, then deny path.
    const consents = await user.client.get("/api/v1/sso/consents");
    assert.equal(consents.data.consents.length, 1);
    assert.equal(consents.data.consents[0].clientName, "Third Site");
    const withdrawn = await user.client.delete(
      `/api/v1/sso/consents/${client.clientId}`);
    assert.equal(withdrawn.status, 200);
    assert.equal(withdrawn.data.consentExisted, true);
    const again = await user.client.get(authorizeQuery(client.clientId));
    assert.equal(again.data.status, "consent_required");
    const denied = await user.client.post("/api/v1/sso/authorize/deny",
      authorizeBody(client.clientId));
    assert.equal(denied.data.error, "access_denied");
    assert.ok(denied.data.redirectTo.includes("error=access_denied"));

    // Secret rotation kills the old secret at once.
    const rotated = await owner.client.post(
      `/api/v1/sso/clients/${client.clientId}/rotate-secret`, {});
    assert.equal(rotated.status, 200);
    assert.ok(rotated.data.clientSecret !== clientSecret);
    assert.equal((await anon.post("/api/v1/sso/introspect", { token: "x" },
      { headers: basic(client.clientId, clientSecret) })).status, 401);
    assert.equal((await anon.post("/api/v1/sso/introspect", { token: "x" },
      { headers: basic(client.clientId, rotated.data.clientSecret) })).data.active,
    false);

    // Kill-switch: super-admin only; revocation is never gated.
    assert.equal((await owner.client.post("/api/v1/sso/kill-switch",
      { flag: "module", enabled: false, reason: "nope" })).status, 403);
    const ops = await makeOps(app, base, "sso_person");
    assert.equal((await ops.client.post("/api/v1/sso/kill-switch",
      { flag: "module", enabled: false })).status, 400, "reason required");
    assert.equal((await ops.client.post("/api/v1/sso/kill-switch",
      { flag: "module", enabled: false, reason: "incident" })).status, 200);
    assert.equal((await user.client.get(authorizeQuery(client.clientId))).status, 503);
    const revoke = await anon.post("/api/v1/sso/revoke", { token: "unknown" },
      { headers: basic(client.clientId, rotated.data.clientSecret) });
    assert.equal(revoke.status, 200, "revoke works while module is off");
    assert.equal((await ops.client.post("/api/v1/sso/kill-switch",
      { flag: "module", enabled: true })).status, 200);
    assert.equal((await ops.client.get("/api/v1/sso/kill-switch")).data.flags.module,
      true);
  });
});

test("sso: prompt=login needs a fresh session (host-derived reauth)", async () => {
  let clock = new Date();
  await withWired({ now: () => clock }, async (_app, base) => {
    const owner = await makeUser(base, "sso2_owner");
    const user = await makeUser(base, "sso2_user");
    const created = await owner.client.post("/api/v1/sso/clients", {
      name: "Fresh Site", redirectUris: [REDIRECT],
      allowedScopes: ["openid"],
    });
    const clientId = created.data.client.clientId;
    // Fresh login: prompt=login is satisfied by the session age.
    const fresh = await user.client.post("/api/v1/sso/authorize/approve",
      authorizeBody(clientId, { scope: "openid", prompt: "login" }));
    assert.equal(fresh.data.status, "approved", JSON.stringify(fresh.json));
    // Ten minutes later the same session is stale for prompt=login,
    // and a client-supplied reauthenticated flag changes nothing.
    clock = new Date(clock.getTime() + 10 * 60_000);
    const stale = await user.client.get(
      authorizeQuery(clientId, { scope: "openid", prompt: "login" }));
    assert.equal(stale.data.status, "login_required");
    const staleApprove = await user.client.post("/api/v1/sso/authorize/approve",
      authorizeBody(clientId,
        { scope: "openid", prompt: "login", reauthenticated: true }));
    assert.equal(staleApprove.data.status, "login_required");
    assert.ok(!staleApprove.data.code);
  });
});

// ================================ ads ================================

test("ads: advertiser lifecycle, review, serving, session-viewer events, report", async () => {
  await withWired({}, async (app, base) => {
    const anon = new Client(base);
    const empty = await anon.get("/api/v1/ads/eligible?category=education");
    assert.deepEqual(empty.data, { servingEnabled: true, ads: [] });
    assert.equal((await anon.post("/api/v1/ads/advertisers",
      { name: "Nope" })).status, 401);

    const ops = await makeOps(app, base, "ads_person");
    const moderator = await makeModerator(app, base, ops, "ads_helper");
    const owner = await makeUser(base, "ads_owner");
    const viewer = await makeUser(base, "ads_viewer");
    const viewer2 = await makeUser(base, "ads_viewer2");

    const adv = await owner.client.post("/api/v1/ads/advertisers",
      { name: "Edu Ads", ownerId: viewer.accountId });
    assert.equal(adv.status, 201, JSON.stringify(adv.json));
    assert.equal(adv.data.ownerId, owner.accountId, "body ownerId ignored");
    assert.equal((await viewer.client.get(
      `/api/v1/ads/advertisers/${adv.data.id}`)).status, 404);
    assert.equal((await viewer.client.get("/api/v1/ads/advertisers"))
      .data.advertisers.length, 0);
    assert.equal((await owner.client.get("/api/v1/ads/advertisers"))
      .data.advertisers.length, 1);

    const floatBid = await owner.client.post(
      `/api/v1/ads/advertisers/${adv.data.id}/campaigns`, {
        name: "Float", pricingModel: "cpc", bidMinor: 10.5,
        totalBudgetMinor: 10000, currency: "BDT",
      });
    assert.equal(floatBid.status, 400);
    const sensitive = await owner.client.post(
      `/api/v1/ads/advertisers/${adv.data.id}/campaigns`, {
        name: "Sensitive", pricingModel: "cpc", bidMinor: 500,
        totalBudgetMinor: 10000, currency: "BDT",
        targeting: { gender: ["female"] },
      });
    assert.equal(sensitive.status, 403);
    assert.equal(sensitive.error.code, "SENSITIVE_TARGETING_FORBIDDEN");

    const campaign = await owner.client.post(
      `/api/v1/ads/advertisers/${adv.data.id}/campaigns`, {
        name: "Course Launch", pricingModel: "cpc", bidMinor: 500,
        totalBudgetMinor: 10000, currency: "BDT",
        targeting: { categories: ["education"], languages: ["bn"],
          ageBands: ["25-34"] },
      });
    assert.equal(campaign.status, 201, JSON.stringify(campaign.json));
    const campId = campaign.data.id;
    assert.equal((await viewer.client.get(`/api/v1/ads/campaigns/${campId}`)).status,
      404);

    const httpAd = await owner.client.post(`/api/v1/ads/campaigns/${campId}/ads`, {
      headline: "Learn Bangla", destinationUrl: "http://example.com/course",
    });
    assert.equal(httpAd.status, 400);
    const ad = await owner.client.post(`/api/v1/ads/campaigns/${campId}/ads`, {
      headline: "Learn Bangla", body: "Online course",
      destinationUrl: "https://example.com/course",
    });
    assert.equal(ad.status, 201, JSON.stringify(ad.json));

    const submitted = await owner.client.post(
      `/api/v1/ads/campaigns/${campId}/submit`, {});
    assert.equal(submitted.data.campaign.status, "pending_review");
    assert.deepEqual(submitted.data.submittedAdIds, [ad.data.id]);

    // Review queue is moderator-only; owner cannot self-review even
    // after being granted platform_ops.
    assert.equal((await owner.client.get("/api/v1/ads/review-queue")).status, 403);
    await ops.client.post("/api/v1/rbac/assignments",
      { userId: owner.accountId, roleCode: "platform_ops", reason: "test" });
    const selfReview = await owner.client.post(
      `/api/v1/ads/campaigns/${campId}/review`, { decision: "approve" });
    assert.equal(selfReview.status, 403);
    assert.equal(selfReview.error.code, "FORBIDDEN"); // module self-review rule
    const queue = await moderator.client.get("/api/v1/ads/review-queue");
    assert.equal(queue.data.queue.length, 2);
    assert.equal((await moderator.client.post(
      `/api/v1/ads/campaigns/${campId}/review`, { decision: "approve" }))
      .data.status, "approved");
    assert.equal((await moderator.client.post(
      `/api/v1/ads/ads/${ad.data.id}/review`, { decision: "approve" }))
      .data.status, "approved");
    assert.equal((await owner.client.post(
      `/api/v1/ads/campaigns/${campId}/activate`, {})).data.status, "active");

    // Public serving honours targeting; sensitive context is refused.
    const served = await anon.get(
      "/api/v1/ads/eligible?category=education&language=bn&ageBand=25-34");
    assert.equal(served.data.ads.length, 1);
    assert.equal(served.data.ads[0].adId, ad.data.id);
    assert.equal((await anon.get(
      "/api/v1/ads/eligible?category=education&language=bn&ageBand=18-24"))
      .data.ads.length, 0);
    assert.equal((await anon.get("/api/v1/ads/eligible?gender=female")).status, 403);

    // Events: viewer is the session; body viewer fields are ignored.
    const context = { category: "education", language: "bn", ageBand: "25-34" };
    const impression = await viewer.client.post("/api/v1/ads/events/impression", {
      eventId: "evt-impression-1", adId: ad.data.id, context,
      viewerKey: "someone-else", viewerUserId: owner.accountId, isBot: true,
    });
    assert.equal(impression.status, 201, JSON.stringify(impression.json));
    assert.equal(impression.data.status, "valid");
    assert.equal(impression.data.billable, false, "cpc impression is not billable");
    const redelivered = await viewer.client.post("/api/v1/ads/events/impression", {
      eventId: "evt-impression-1", adId: ad.data.id, context,
    });
    assert.equal(redelivered.status, 200);
    assert.equal(redelivered.data.duplicateDelivery, true);
    const dupWindow = await viewer.client.post("/api/v1/ads/events/impression", {
      eventId: "evt-impression-2", adId: ad.data.id, context,
    });
    assert.equal(dupWindow.data.status, "duplicate");
    const click = await viewer.client.post("/api/v1/ads/events/click", {
      eventId: "evt-click-1", adId: ad.data.id,
      impressionEventId: "evt-impression-1",
    });
    assert.equal(click.data.status, "valid");
    assert.equal(click.data.billable, true);
    assert.equal(click.data.costMinor, 500);
    const ownerImpression = await owner.client.post("/api/v1/ads/events/impression", {
      eventId: "evt-owner-1", adId: ad.data.id, context,
    });
    assert.equal(ownerImpression.data.status, "invalid");
    assert.equal(ownerImpression.data.invalidReason, "self_traffic");
    assert.equal((await anon.post("/api/v1/ads/events/click", {
      eventId: "evt-anon-1", adId: ad.data.id,
    })).status, 401, "anonymous events are not recorded");

    const report = await owner.client.get(`/api/v1/ads/campaigns/${campId}/report`);
    assert.equal(report.data.allTimeSpendMinor, 500);
    assert.equal(report.data.remainingMinor, 9500);
    assert.equal(report.data.summary.validImpressions, 1);
    assert.equal(report.data.summary.validClicks, 1);
    assert.equal((await viewer2.client.get(
      `/api/v1/ads/campaigns/${campId}/report`)).status, 404);
    assert.equal((await moderator.client.get(
      `/api/v1/ads/campaigns/${campId}/report`)).status, 200);
    assert.equal((await viewer.client.get("/api/v1/ads/audit")).status, 403);
    assert.ok((await moderator.client.get("/api/v1/ads/audit")).data.audit.length > 0);

    // Suspension stops serving; reinstate lands in paused, never active.
    assert.equal((await moderator.client.post(
      `/api/v1/ads/campaigns/${campId}/suspend`, { reason: "policy" }))
      .data.status, "suspended");
    assert.equal((await anon.get(
      "/api/v1/ads/eligible?category=education&language=bn&ageBand=25-34"))
      .data.ads.length, 0);
    assert.equal((await moderator.client.post(
      `/api/v1/ads/campaigns/${campId}/reinstate`, {})).data.status, "paused");

    // Kill-switch: serving off is an honest empty, ingestion off throws.
    await owner.client.post(`/api/v1/ads/campaigns/${campId}/activate`, {});
    await ops.client.post("/api/v1/ads/kill-switch",
      { flag: "serving", enabled: false, reason: "incident" });
    assert.deepEqual((await anon.get("/api/v1/ads/eligible")).data,
      { servingEnabled: false, ads: [] });
    await ops.client.post("/api/v1/ads/kill-switch",
      { flag: "eventIngestion", enabled: false, reason: "incident" });
    assert.equal((await viewer2.client.post("/api/v1/ads/events/impression", {
      eventId: "evt-killed-1", adId: ad.data.id, context,
    })).status, 503);
    await ops.client.post("/api/v1/ads/kill-switch",
      { flag: "serving", enabled: true });
    await ops.client.post("/api/v1/ads/kill-switch",
      { flag: "eventIngestion", enabled: true });
  });
});

// ============================= automation =============================

const simpleDef = (over = {}) => ({
  name: "Welcome flow",
  trigger: { type: "manual", config: {} },
  steps: [
    { id: "shape", action: "transform",
      config: { mapping: { greeting: "Hello {{trigger.name}}" } }, next: "note" },
    { id: "note", action: "log",
      config: { message: "done {{steps.shape.output.greeting}}" } },
  ],
  ...over,
});

test("automation: tenant gates, manual run, templates, quota, kill-switch", async () => {
  await withWired({}, async (app, base) => {
    const ops = await makeOps(app, base, "auto_person");
    const moderator = await makeModerator(app, base, ops, "auto_helper");
    const owner = await makeUser(base, "auto_owner");
    const manager = await makeUser(base, "auto_manager");
    const member = await makeUser(base, "auto_member");
    const tenant = await makeTenant(owner.client, "auto1-school");
    await addMember(owner, tenant, manager, "manager");
    await addMember(owner, tenant, member, "member");

    assert.equal((await member.client.get("/api/v1/automation/workflows")).status, 403);
    assert.equal((await manager.client.get("/api/v1/automation/workflows")).status,
      403, "integration.manage is owner/admin only");
    assert.equal((await member.client.get("/api/v1/automation/catalogue")).status, 200);

    const codeDef = await owner.client.post("/api/v1/automation/workflows", {
      definition: simpleDef({ steps: [{ id: "a", action: "code", config: {} }] }),
    });
    assert.equal(codeDef.status, 422);
    assert.equal(codeDef.error.code, "VALIDATION_FAILED");
    assert.ok(codeDef.error.details.errors.length > 0);

    const wf = await owner.client.post("/api/v1/automation/workflows", {
      definition: simpleDef(), tenantId: "other-tenant", actorId: member.accountId,
    });
    assert.equal(wf.status, 201, JSON.stringify(wf.json));
    assert.equal(wf.data.tenantId, tenant.id, "body tenantId ignored");
    assert.equal(wf.data.ownerId, owner.accountId);
    assert.equal(wf.data.status, "draft");

    // Cross-tenant: another tenant's owner gets 404.
    const outsider = await makeUser(base, "auto_outsider");
    await makeTenant(outsider.client, "auto2-school");
    assert.equal((await outsider.client.get(
      `/api/v1/automation/workflows/${wf.data.id}`)).status, 404);

    assert.equal((await owner.client.post(
      `/api/v1/automation/workflows/${wf.data.id}/status`,
      { status: "enabled" })).data.status, "enabled");
    const run = await owner.client.post(
      `/api/v1/automation/workflows/${wf.data.id}/runs`,
      { payload: { name: "Midul" }, idempotencyKey: "run-key-1" });
    assert.equal(run.status, 201, JSON.stringify(run.json));
    assert.equal(run.data.run.status, "queued");
    const deduped = await owner.client.post(
      `/api/v1/automation/workflows/${wf.data.id}/runs`,
      { payload: { name: "Midul" }, idempotencyKey: "run-key-1" });
    assert.equal(deduped.status, 200);
    assert.equal(deduped.data.run.id, run.data.run.id);
    assert.equal((await owner.client.post(
      `/api/v1/automation/workflows/${wf.data.id}/runs`,
      { payload: { name: "Other" }, idempotencyKey: "run-key-1" })).status, 409);
    const executed = await owner.client.post(
      `/api/v1/automation/runs/${run.data.run.id}/execute`, {});
    assert.equal(executed.data.status, "succeeded", JSON.stringify(executed.json));
    assert.equal(executed.data.steps[0].output.greeting, "Hello Midul");

    // Cancel a queued run; stats/quota are tenant-scoped reads.
    const run2 = await owner.client.post(
      `/api/v1/automation/workflows/${wf.data.id}/runs`, { payload: { name: "X" } });
    assert.equal((await owner.client.post(
      `/api/v1/automation/runs/${run2.data.run.id}/cancel`, {})).data.status,
    "cancelled");
    const stats = await owner.client.get("/api/v1/automation/stats");
    assert.equal(stats.data.workflows, 1);
    assert.equal(stats.data.runsByStatus.succeeded, 1);

    // Quota setting is platform configure, not tenant owner power.
    assert.equal((await owner.client.post(
      `/api/v1/automation/tenants/${tenant.id}/quota`,
      { maxRunsPerPeriod: 10 })).status, 403);
    assert.equal((await ops.client.post(
      `/api/v1/automation/tenants/${tenant.id}/quota`,
      { maxRunsPerPeriod: 10 })).data.limits.maxRunsPerPeriod, 10);
    assert.equal((await owner.client.get("/api/v1/automation/quota"))
      .data.limits.maxRunsPerPeriod, 10);

    // Definitions: platform configure only, code actions refused.
    assert.equal((await owner.client.post("/api/v1/automation/definitions", {
      kind: "action", id: "mine", costUnits: 1, fields: {},
    })).status, 403);
    assert.equal((await ops.client.post("/api/v1/automation/definitions", {
      kind: "action", id: "eval", costUnits: 1, fields: {},
    })).status, 400);
    assert.equal((await ops.client.post("/api/v1/automation/definitions", {
      kind: "action", id: "custom_notify", costUnits: 2, fields: {},
    })).status, 201);

    // Templates: publish strips secrets, review gates, install copies.
    const hookWf = await owner.client.post("/api/v1/automation/workflows", {
      definition: simpleDef({
        trigger: { type: "webhook", config: { secretRef: "my-real-ref" } },
      }),
    });
    const tpl = await owner.client.post("/api/v1/automation/templates", {
      workflowId: hookWf.data.id, slug: "welcome-flow",
      name: { bn: "স্বাগতম ফ্লো", en: "Welcome flow" },
      description: { bn: "বর্ণনা", en: "Description" },
      category: "communication",
    });
    assert.equal(tpl.status, 201, JSON.stringify(tpl.json));
    assert.equal(tpl.data.status, "pending_review");
    assert.ok(!JSON.stringify(tpl.data).includes("my-real-ref"));
    // Pending template: author tenant sees it, other tenant does not.
    assert.ok((await owner.client.get("/api/v1/automation/templates"))
      .data.templates.some((t) => t.id === tpl.data.id));
    assert.ok(!(await outsider.client.get("/api/v1/automation/templates"))
      .data.templates.some((t) => t.id === tpl.data.id));
    assert.equal((await owner.client.post(
      `/api/v1/automation/templates/${tpl.data.id}/review`,
      { decision: "approved" })).status, 403, "review is platform moderate");
    assert.equal((await moderator.client.post(
      `/api/v1/automation/templates/${tpl.data.id}/review`,
      { decision: "approved" })).data.status, "approved");
    const installed = await outsider.client.post(
      `/api/v1/automation/templates/${tpl.data.id}/install`,
      { secretMapping: { secret_1: "buyer-ref" } });
    assert.equal(installed.status, 201, JSON.stringify(installed.json));
    assert.equal(installed.data.workflow.status, "draft");
    assert.ok(JSON.stringify(installed.data.workflow).includes("buyer-ref"));

    // Paid template: body paymentConfirmation is never trusted.
    const paidTpl = await owner.client.post("/api/v1/automation/templates", {
      workflowId: wf.data.id, slug: "paid-flow",
      name: { bn: "পেইড ফ্লো", en: "Paid flow" },
      description: { bn: "বর্ণনা", en: "Description" },
      category: "productivity", priceMinor: 5000, currency: "BDT",
    });
    await moderator.client.post(
      `/api/v1/automation/templates/${paidTpl.data.id}/review`,
      { decision: "approved" });
    const unpaid = await outsider.client.post(
      `/api/v1/automation/templates/${paidTpl.data.id}/install`, {
        paymentConfirmation: { provider: "fake", reference: "r1",
          amountMinor: 5000, currency: "BDT" },
      });
    assert.equal(unpaid.status, 402);
    assert.equal(unpaid.error.code, "PAYMENT_REQUIRED");

    // Webhook workflow cannot be faked through the manual trigger,
    // and without a secret resolver the signed route is honest 503.
    await owner.client.post(`/api/v1/automation/workflows/${hookWf.data.id}/status`,
      { status: "enabled" });
    assert.equal((await owner.client.post(
      `/api/v1/automation/workflows/${hookWf.data.id}/runs`,
      { payload: {} })).status, 422);
    const anon = new Client(base);
    const hook = await anon.post(
      `/api/v1/automation/tenants/${tenant.id}/workflows/${hookWf.data.id}/webhook`,
      { name: "Hook" },
      { headers: { "x-automation-signature": "t=1,v1=deadbeef",
        "x-automation-event-id": "evt-1" } });
    assert.equal(hook.status, 503);
    assert.equal(hook.error.code, "NO_HANDLER");

    // Kill-switch executions: runs are held, not dropped or faked.
    await ops.client.post("/api/v1/automation/kill-switch",
      { flag: "executions", enabled: false, reason: "incident" });
    const held = await owner.client.post(
      `/api/v1/automation/workflows/${wf.data.id}/runs`,
      { payload: { name: "Held" } });
    assert.equal(held.data.run.status, "held_disabled");
    await ops.client.post("/api/v1/automation/kill-switch",
      { flag: "executions", enabled: true });
    assert.equal((await owner.client.post(
      `/api/v1/automation/runs/${held.data.run.id}/execute`, {})).data.status,
    "succeeded");
  });
});

test("automation: signed webhook + paid install with host verifier", async () => {
  const seen = [];
  await withWired({
    automationDeps: {
      secretResolver: async (ref) => (ref === "wh-secret-1" ? "test-only-inbound-secret-0123456789abcdef" : null),
      paymentVerifier: async ({ paymentRef, template }) => {
        seen.push(paymentRef);
        return paymentRef === "pay-123"
          ? { provider: "host", reference: paymentRef,
              amountMinor: template.priceMinor, currency: template.currency }
          : null;
      },
    },
  }, async (app, base) => {
    const ops = await makeOps(app, base, "auto2_person");
    const moderator = await makeModerator(app, base, ops, "auto2_helper");
    const owner = await makeUser(base, "auto2_owner");
    const tenant = await makeTenant(owner.client, "auto3-school");
    const wf = await owner.client.post("/api/v1/automation/workflows", {
      definition: simpleDef({
        trigger: { type: "webhook", config: { secretRef: "wh-secret-1" } },
      }),
    });
    await owner.client.post(`/api/v1/automation/workflows/${wf.data.id}/status`,
      { status: "enabled" });

    const anon = new Client(base);
    const payload = { name: "Hook" };
    const rawBody = JSON.stringify(payload);
    const { header } = signWebhook("test-only-inbound-secret-0123456789abcdef", rawBody,
      Math.floor(Date.now() / 1000));
    const url = `/api/v1/automation/tenants/${tenant.id}/workflows/${wf.data.id}/webhook`;
    const first = await anon.req("POST", url, {
      rawBody,
      headers: { "x-automation-signature": header,
        "x-automation-event-id": "evt-hook-1" },
    });
    assert.equal(first.status, 201, JSON.stringify(first.json));
    assert.equal(first.data.run.status, "queued");
    const replay = await anon.req("POST", url, {
      rawBody,
      headers: { "x-automation-signature": header,
        "x-automation-event-id": "evt-hook-1" },
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.data.deduplicated, true);
    assert.equal(replay.data.run.id, first.data.run.id);
    const badSig = await anon.req("POST", url, {
      rawBody,
      headers: { "x-automation-signature": "t=1,v1=deadbeef",
        "x-automation-event-id": "evt-hook-2" },
    });
    assert.equal(badSig.status, 401);
    assert.equal(badSig.error.code, "SIGNATURE_INVALID");
    assert.equal((await owner.client.post(
      `/api/v1/automation/runs/${first.data.run.id}/execute`, {})).data.status,
    "succeeded");

    // Paid install goes through the host verifier with paymentRef.
    const tpl = await owner.client.post("/api/v1/automation/templates", {
      workflowId: wf.data.id, slug: "paid-hook",
      name: { bn: "পেইড হুক", en: "Paid hook" },
      description: { bn: "বর্ণনা", en: "Description" },
      category: "utility", priceMinor: 700, currency: "BDT",
    });
    await moderator.client.post(`/api/v1/automation/templates/${tpl.data.id}/review`,
      { decision: "approved" });
    const buyer = await makeUser(base, "auto2_buyer");
    await makeTenant(buyer.client, "auto4-school");
    assert.equal((await buyer.client.post(
      `/api/v1/automation/templates/${tpl.data.id}/install`,
      { secretMapping: { secret_1: "buyer-ref" }, paymentRef: "wrong" }))
      .status, 402);
    const bought = await buyer.client.post(
      `/api/v1/automation/templates/${tpl.data.id}/install`,
      { secretMapping: { secret_1: "buyer-ref" }, paymentRef: "pay-123" });
    assert.equal(bought.status, 201, JSON.stringify(bought.json));
    assert.equal(bought.data.install.paymentReference, "pay-123");
    assert.deepEqual(seen, ["wrong", "pay-123"]);
  });
});

// ============================= analytics ==============================

test("analytics: integration ingest, audit reads, export/privacy gates, isolation", async () => {
  await withWired({}, async (app, base) => {
    const ops = await makeOps(app, base, "an_person");
    const owner = await makeUser(base, "an_owner");
    const admin = await makeUser(base, "an_lead");
    const manager = await makeUser(base, "an_manager");
    const member = await makeUser(base, "an_member");
    const tenant = await makeTenant(owner.client, "an1");
    await addMember(owner, tenant, admin, "admin");
    await addMember(owner, tenant, manager, "manager");
    await addMember(owner, tenant, member, "member");

    const event = {
      name: "course_completed", subjectId: "user-1",
      occurredAt: new Date().toISOString(),
      properties: { course_id: "c1", score: 92 },
      context: { platform: "web", locale: "bn-BD", country: "BD" },
      idempotencyKey: "evt-key-0001",
    };
    assert.equal((await member.client.post("/api/v1/analytics/events", event)).status,
      403);
    assert.equal((await manager.client.post("/api/v1/analytics/events", event)).status,
      403, "ingest is integration.manage (owner/admin)");
    const stored = await owner.client.post("/api/v1/analytics/events",
      { ...event, tenantId: "someone-else" });
    assert.equal(stored.status, 201, JSON.stringify(stored.json));
    assert.equal(stored.data.status, "stored");
    assert.equal(stored.data.event.tenantId, tenant.id, "body tenantId ignored");
    const duplicate = await owner.client.post("/api/v1/analytics/events", event);
    assert.equal(duplicate.status, 200);
    assert.equal(duplicate.data.status, "duplicate");
    const pii = await owner.client.post("/api/v1/analytics/events", {
      name: "signup", subjectId: "user-2",
      properties: { email: "a@example.com" },
    });
    assert.equal(pii.status, 422);
    assert.equal(pii.error.code, "PII_REJECTED");

    const batch = await admin.client.post("/api/v1/analytics/events/batch", {
      events: [
        { name: "course_started", subjectId: "user-1" },
        { name: "course_completed", subjectId: "user-2",
          properties: { course_id: "c1" } },
        { name: "bad", subjectId: "user-3", properties: { phone: "0123" } },
      ],
    });
    assert.equal(batch.status, 200, JSON.stringify(batch.json));
    assert.equal(batch.data.accepted, 2);
    assert.equal(batch.data.rejected, 1);

    // Aggregation reads: manager yes, member no.
    const summary = await manager.client.get("/api/v1/analytics/summary");
    assert.equal(summary.status, 200, JSON.stringify(summary.json));
    assert.equal(summary.data.tenantId, tenant.id);
    assert.equal(summary.data.totalEvents, 3);
    assert.equal((await member.client.get("/api/v1/analytics/summary")).status, 403);
    const funnel = await manager.client.post("/api/v1/analytics/funnel",
      { steps: ["course_started", "course_completed"] });
    assert.equal(funnel.status, 200, JSON.stringify(funnel.json));
    assert.equal((await manager.client.get(
      "/api/v1/analytics/breakdown?property=course_id")).status, 200);
    assert.equal((await manager.client.get("/api/v1/analytics/timeseries")).status,
      200);
    assert.equal((await manager.client.get("/api/v1/analytics/retention")).status, 200);
    assert.equal((await manager.client.get("/api/v1/analytics/count")).data.count, 3);

    // Export is owner/admin (data.export), not manager.
    assert.equal((await manager.client.get("/api/v1/analytics/export")).status, 403);
    const exported = await admin.client.get("/api/v1/analytics/export?format=csv");
    assert.equal(exported.status, 200);
    assert.equal(exported.data.totalMatching, 3);
    assert.match(exported.data.data, /course_completed/);

    // Tenant isolation: another tenant sees honest zeros.
    const outsider = await makeUser(base, "an_outsider");
    await makeTenant(outsider.client, "an2");
    const otherSummary = await outsider.client.get("/api/v1/analytics/summary");
    assert.equal(otherSummary.data.totalEvents, 0);

    // Privacy mutations are owner-only (data.delete); admin denied.
    assert.equal((await admin.client.post("/api/v1/analytics/privacy/opt-out",
      { identity: "user-1" })).status, 403);
    assert.equal((await owner.client.post("/api/v1/analytics/privacy/opt-out",
      { identity: "user-9" })).data.optedOut, true);
    const dropped = await owner.client.post("/api/v1/analytics/events",
      { name: "course_started", subjectId: "user-9" });
    assert.equal(dropped.status, 200);
    assert.equal(dropped.data.status, "dropped_opt_out");
    assert.equal((await manager.client.get(
      "/api/v1/analytics/privacy/opt-out?identity=user-9")).data.optedOut, true);
    const erased = await owner.client.post("/api/v1/analytics/privacy/erase",
      { identity: "user-1", alsoOptOut: true });
    assert.equal(erased.data.deleted, 2);
    assert.equal((await owner.client.get("/api/v1/analytics/count")).data.count, 1);
    assert.equal((await owner.client.post("/api/v1/analytics/purge", {}))
      .data.deleted, 0);

    // Kill-switch: ingestion off throws, privacy still works.
    await ops.client.post("/api/v1/analytics/kill-switch",
      { flag: "ingestion", enabled: false, reason: "incident" });
    assert.equal((await owner.client.post("/api/v1/analytics/events",
      { name: "course_started", subjectId: "user-5" })).status, 503);
    assert.equal((await owner.client.post("/api/v1/analytics/privacy/opt-out",
      { identity: "user-5" })).status, 200, "privacy is never gated");
    await ops.client.post("/api/v1/analytics/kill-switch",
      { flag: "ingestion", enabled: true });
    assert.equal((await owner.client.post("/api/v1/analytics/events",
      { name: "course_started", subjectId: "user-6" })).status, 201);
  });
});

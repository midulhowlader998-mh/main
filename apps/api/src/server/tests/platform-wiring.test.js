/**
 * Wave 12 Dev5: site-builder + miniapps + developer + search +
 * reputation wired end to end over real HTTP — session auth, tenant
 * context, dotted permission gates, ownership/membership checks,
 * public-vs-member visibility, and body-spoofing attempts (ownerId /
 * publisherId / reviewerId / actorId / tenantId / reputation /
 * isMember in the body must never grant anything).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import { PERMISSION_BY_CODE } from "../../modules/rbac/catalog.js";
import { isValidPermission } from "../permissions.js";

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
  async req(method, path, { body, csrf = true, headers = {} } = {}) {
    const h = { ...headers };
    if (this.cookies.size) {
      h.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    }
    if (csrf && !["GET", "HEAD"].includes(method)) {
      const token = [...this.cookies].find(([k]) => k.endsWith("csrf"))?.[1];
      if (token) h["x-csrf-token"] = token;
    }
    if (body !== undefined) h["content-type"] = "application/json";
    const res = await fetch(`${this.base}${path}`, {
      method, headers: h, body: body === undefined ? undefined : JSON.stringify(body),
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
  return { client, accountId: login.data.accountId };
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
    { by: "host", reason: "platform wiring test operator" });
  return ops;
}

test("route table: five modules wired, permissions valid and catalog-backed", async () => {
  await withWired({}, async (app, base) => {
    const anon = new Client(base);
    // SEC-19: route map is ops-only; anonymous gets 401, ops gets the map.
    assert.equal((await anon.get("/api/v1")).status, 401);
    const ops = await makeOps(app, base, "route_person");
    const index = await ops.client.get("/api/v1");
    const mine = index.data.routes.filter((r) =>
      ["site-builder", "miniapps", "developer", "search", "reputation"]
        .includes(r.module));
    assert.ok(mine.length >= 120, `platform routes: ${mine.length}`);
    for (const route of mine) {
      assert.ok(route.path.startsWith("/api/v1/"), route.path);
      assert.ok(isValidPermission(route.permission),
        `${route.method} ${route.path} -> ${route.permission}`);
      if (route.permission.includes(".")) {
        assert.ok(PERMISSION_BY_CODE.has(route.permission),
          `${route.permission} exists in the RBAC catalog`);
      }
    }
    const modules = await anon.get("/health/modules?limit=100");
    for (const name of ["site-builder", "miniapps", "developer", "search", "reputation"]) {
      assert.equal(modules.data.modules.find((m) => m.name === name)?.wired, true, `${name} wired`);
    }
    // Spoofable identity headers grant nothing.
    const spoof = await anon.post("/api/v1/site-builder/sites",
      { slug: "spoof-site", name: "Spoof", templateKind: "blog" },
      { headers: { "x-user-id": "admin", "x-tenant-id": "t1" } });
    assert.equal(spoof.status, 401);
  });
  await assert.rejects(
    () => createWiredApp({ loadModuleCode: false, persistent: true }),
    /siteBuilderDeps/);
});

test("site-builder: editorial flow, public visibility, domain, suspension, kill-switch", async () => {
  await withWired({
    siteBuilderDeps: { domainChecker: async () => true },
  }, async (app, base) => {
    const anon = new Client(base);
    const templates = await anon.get("/api/v1/site-builder/templates");
    assert.equal(templates.status, 200);
    assert.equal(templates.data.templates.length, 16);

    const owner = await makeUser(base, "site_owner");
    const author = await makeUser(base, "site_author");
    const outsider = await makeUser(base, "site_outsider");
    const ops = await makeOps(app, base, "site_person");

    const created = await owner.client.post("/api/v1/site-builder/sites", {
      slug: "midul-blog", name: "Midul Blog", templateKind: "blog",
      ownerId: outsider.accountId, // spoof attempt: ignored
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    assert.equal(created.data.ownerId, owner.accountId);
    assert.equal(created.data.myRole, "owner");
    const siteId = created.data.id;

    // Draft site: invisible publicly and to non-members.
    assert.equal((await anon.get(`/api/v1/site-builder/sites/${siteId}`)).status, 404);
    assert.equal((await outsider.client.get(
      `/api/v1/site-builder/my/sites/${siteId}`)).status, 404);
    assert.equal((await outsider.client.post(
      `/api/v1/site-builder/sites/${siteId}/publish`, {})).status, 404);

    // CSRF: cookie write without token is refused.
    assert.equal((await owner.client.post(
      `/api/v1/site-builder/sites/${siteId}/members`,
      { userId: author.accountId, role: "author" }, { csrf: false })).status, 403);

    const added = await owner.client.post(
      `/api/v1/site-builder/sites/${siteId}/members`,
      { userId: author.accountId, role: "author" });
    assert.equal(added.status, 200, JSON.stringify(added.json));
    const ghost = await owner.client.post(
      `/api/v1/site-builder/sites/${siteId}/members`,
      { userId: "no-such-account", role: "author" });
    assert.equal(ghost.status, 404);
    assert.equal(ghost.error.code, "ACCOUNT_NOT_FOUND");

    // Author writes; author cannot publish (editor+ in the module).
    const entry = await author.client.post(
      `/api/v1/site-builder/sites/${siteId}/entries`, {
        typeSlug: "post", title: "First Post",
        fields: { body: "Hello world" }, authorId: owner.accountId,
      });
    assert.equal(entry.status, 201, JSON.stringify(entry.json));
    assert.equal(entry.data.authorId, author.accountId);
    assert.equal((await author.client.post(
      `/api/v1/site-builder/entries/${entry.data.id}/transition`,
      { action: "publish" })).status, 403);
    const privateEntry = await owner.client.post(
      `/api/v1/site-builder/sites/${siteId}/entries`, {
        typeSlug: "post", title: "Secret Draft Notes",
        fields: { body: "private" }, visibility: "private",
      });
    assert.equal((await owner.client.post(
      `/api/v1/site-builder/entries/${privateEntry.data.id}/transition`,
      { action: "publish" })).status, 200);
    assert.equal((await owner.client.post(
      `/api/v1/site-builder/entries/${entry.data.id}/transition`,
      { action: "publish" })).status, 200);

    // Site publish needs the homepage published first.
    assert.equal((await owner.client.post(
      `/api/v1/site-builder/sites/${siteId}/publish`, {})).status, 422);
    assert.equal((await owner.client.post(
      `/api/v1/site-builder/sites/${siteId}/pages/home/transition`,
      { action: "publish" })).status, 200);
    assert.equal((await owner.client.post(
      `/api/v1/site-builder/sites/${siteId}/publish`, {})).status, 200);

    // Public reads: published public entry only, no member roster.
    const publicSite = await anon.get(`/api/v1/site-builder/sites/${siteId}`);
    assert.equal(publicSite.status, 200);
    assert.equal(publicSite.data.members, undefined);
    assert.equal(publicSite.data.ownerId, undefined);
    const publicEntries = await anon.get(
      `/api/v1/site-builder/sites/${siteId}/entries`);
    assert.deepEqual(publicEntries.data.items.map((e) => e.title), ["First Post"]);
    assert.equal((await anon.get(
      `/api/v1/site-builder/entries/${privateEntry.data.id}`)).status, 404);
    const render = await anon.get(
      `/api/v1/site-builder/sites/${siteId}/render/home?isMember=true`);
    assert.equal(render.status, 200, JSON.stringify(render.json));
    assert.ok(render.data.html.includes("First Post"));

    // Schema/menu CRUD spot checks + audit is admin-only.
    assert.equal((await owner.client.post(
      `/api/v1/site-builder/sites/${siteId}/taxonomies/category/terms`,
      { name: "Tech" })).status, 201);
    assert.equal((await author.client.get(
      `/api/v1/site-builder/sites/${siteId}/audit`)).status, 403);
    assert.equal((await owner.client.get(
      `/api/v1/site-builder/sites/${siteId}/audit`)).status, 200);

    // Domain: TXT token is owner-only; injected checker verifies.
    const domain = await owner.client.post(
      `/api/v1/site-builder/sites/${siteId}/domain`,
      { domain: "blog.example.com" });
    assert.equal(domain.status, 201, JSON.stringify(domain.json));
    assert.equal(domain.data.status, "pending_dns");
    assert.ok(domain.data.txtValue.startsWith("site-verify="));
    const authorView = await author.client.get(
      `/api/v1/site-builder/my/sites/${siteId}`);
    assert.equal(authorView.data.domain.txtValue, undefined);
    assert.equal((await author.client.post(
      `/api/v1/site-builder/sites/${siteId}/domain/verify`, {})).status, 403);
    const verified = await owner.client.post(
      `/api/v1/site-builder/sites/${siteId}/domain/verify`, {});
    assert.equal(verified.data.status, "verified");

    // Export/import lands as a draft owned by the importer.
    const blueprint = (await owner.client.get(
      `/api/v1/site-builder/sites/${siteId}/export`)).data;
    const imported = await outsider.client.post(
      "/api/v1/site-builder/sites/import",
      { slug: "imported-blog", blueprint });
    assert.equal(imported.status, 201, JSON.stringify(imported.json));
    assert.equal(imported.data.status, "draft");
    assert.equal(imported.data.ownerId, outsider.accountId);

    // Suspension is platform moderation, not owner power.
    assert.equal((await owner.client.post(
      `/api/v1/site-builder/sites/${siteId}/suspend`,
      { reason: "self" })).status, 403);
    assert.equal((await ops.client.post(
      `/api/v1/site-builder/sites/${siteId}/suspend`,
      { reason: "policy review", opsId: owner.accountId })).status, 200);
    assert.equal((await anon.get(`/api/v1/site-builder/sites/${siteId}`)).status, 404);
    assert.equal((await ops.client.post(
      `/api/v1/site-builder/sites/${siteId}/lift-suspension`, {})).status, 200);
    assert.equal((await anon.get(`/api/v1/site-builder/sites/${siteId}`)).status, 200);

    // Kill-switch: platform.kill_switch.toggle (super-admin) only.
    assert.equal((await owner.client.post("/api/v1/site-builder/kill-switch",
      { flag: "publishing", enabled: false, reason: "self" })).status, 403);
    assert.equal((await ops.client.post("/api/v1/site-builder/kill-switch",
      { flag: "publishing", enabled: false, reason: "incident" })).status, 200);
    const blocked = await owner.client.post(
      `/api/v1/site-builder/sites/${siteId}/entries`, {
        typeSlug: "post", title: "During Incident", fields: { body: "x" },
      });
    assert.equal(blocked.status, 201); // creation is not publishing
    const blockedPublish = await owner.client.post(
      `/api/v1/site-builder/entries/${blocked.data.id}/transition`,
      { action: "publish" });
    assert.equal(blockedPublish.status, 503);
    assert.equal(blockedPublish.error.code, "MODULE_DISABLED");
    assert.equal((await ops.client.post("/api/v1/site-builder/kill-switch",
      { flag: "publishing", enabled: true })).status, 200);
  });

  // No DNS checker configured: verify is an honest 503, never assumed.
  await withWired({}, async (_app, base) => {
    const owner = await makeUser(base, "dns_owner");
    const site = (await owner.client.post("/api/v1/site-builder/sites", {
      slug: "dns-blog", name: "DNS Blog", templateKind: "blog",
    })).data;
    await owner.client.post(`/api/v1/site-builder/sites/${site.id}/domain`,
      { domain: "dns.example.com" });
    const verify = await owner.client.post(
      `/api/v1/site-builder/sites/${site.id}/domain/verify`, {});
    assert.equal(verify.status, 503);
    assert.equal(verify.error.code, "DOMAIN_CHECKER_NOT_CONFIGURED");
  });
});

const miniManifest = (over = {}) => ({
  slug: "study-timer", name: "Study Timer",
  description: "Pomodoro timer for study sessions",
  version: "1.0.0", entryUrl: "https://apps.example.com/study-timer/",
  category: "education",
  scopes: ["user.profile.read", "storage.read", "storage.write"],
  optionalScopes: ["notifications.send"], ...over,
});

test("miniapps: review lifecycle, tenant installs, consent upgrade, kill-switch", async () => {
  await withWired({}, async (app, base) => {
    const anon = new Client(base);
    const publisher = await makeUser(base, "mini_pub");
    const installer = await makeUser(base, "mini_installer");
    const member = await makeUser(base, "mini_member");
    const ops = await makeOps(app, base, "mini_person");
    const tenant = await makeTenant(installer.client, "mini-school");
    await addMember(installer, tenant, member, "member");

    assert.deepEqual((await anon.get("/api/v1/miniapps/store")).data.apps, []);
    const created = await publisher.client.post("/api/v1/miniapps/apps", {
      ...miniManifest(), publisherId: installer.accountId, // spoof: ignored
    });
    assert.equal(created.status, 201, JSON.stringify(created.json));
    assert.equal(created.data.publisherId, publisher.accountId);
    // Banned sandbox capabilities are rejected, not dropped.
    assert.equal((await publisher.client.post("/api/v1/miniapps/apps",
      miniManifest({ slug: "evil-app", filesystem: true }))).status, 400);
    // Unpublished app is not in the store; non-publisher sees 404.
    assert.equal((await anon.get("/api/v1/miniapps/store/study-timer")).status, 404);
    assert.equal((await installer.client.get(
      "/api/v1/miniapps/my/apps/study-timer")).status, 404);

    assert.equal((await publisher.client.post(
      "/api/v1/miniapps/apps/study-timer/versions/1.0.0/publish", {})).status, 422,
      "cannot publish before approval");
    await publisher.client.post(
      "/api/v1/miniapps/apps/study-timer/versions/1.0.0/submit-review", {});
    // Review is platform moderation; the publisher cannot self-review.
    assert.equal((await publisher.client.post(
      "/api/v1/miniapps/apps/study-timer/versions/1.0.0/review",
      { decision: "approved", reviewerId: ops.accountId })).status, 403);
    assert.equal((await ops.client.post(
      "/api/v1/miniapps/apps/study-timer/versions/1.0.0/start-review",
      {})).status, 200);
    assert.equal((await ops.client.post(
      "/api/v1/miniapps/apps/study-timer/versions/1.0.0/review",
      { decision: "approved" })).status, 200);
    assert.equal((await publisher.client.post(
      "/api/v1/miniapps/apps/study-timer/versions/1.0.0/publish", {})).status, 200);
    const store = await anon.get("/api/v1/miniapps/store?category=education");
    assert.deepEqual(store.data.apps.map((a) => a.slug), ["study-timer"]);
    assert.equal(store.data.apps[0].publisherId, undefined);

    // Install needs a bound tenant context (publisher has none).
    const noTenant = await publisher.client.post(
      "/api/v1/miniapps/installs/study-timer", {});
    assert.equal(noTenant.status, 403);
    assert.equal(noTenant.error.code, "TENANT_CONTEXT_REQUIRED");
    const installed = await member.client.post(
      "/api/v1/miniapps/installs/study-timer",
      { grantedOptionalScopes: ["notifications.send"], tenantId: "spoofed" });
    assert.equal(installed.status, 201, JSON.stringify(installed.json));
    assert.equal(installed.data.tenantId, tenant.id);
    assert.equal(installed.data.userId, member.accountId);
    assert.ok(installed.data.grantedScopes.includes("notifications.send"));
    const launch = await member.client.post(
      "/api/v1/miniapps/installs/study-timer/launch", {});
    assert.equal(launch.status, 200, JSON.stringify(launch.json));
    assert.ok(launch.data.sandbox.contentSecurityPolicy.includes("connect-src 'none'"));
    assert.equal(launch.data.sandbox.iframeSandbox, "allow-scripts");
    assert.equal(launch.data.sandbox.filesystemAccess, false);

    // Tenant-wide install is integration-manager (owner/admin) only.
    assert.equal((await member.client.post(
      "/api/v1/miniapps/tenant-installs/study-timer", {})).status, 403);
    assert.equal((await installer.client.post(
      "/api/v1/miniapps/tenant-installs/study-timer", {})).status, 201);

    // v1.1 adds a sensitive required scope: upgrade needs fresh consent.
    await publisher.client.post("/api/v1/miniapps/apps/study-timer/versions",
      miniManifest({
        version: "1.1.0",
        scopes: ["user.profile.read", "storage.read", "storage.write",
          "user.email.read"],
        privacyPolicyUrl: "https://example.com/privacy",
      }));
    await publisher.client.post(
      "/api/v1/miniapps/apps/study-timer/versions/1.1.0/submit-review", {});
    await ops.client.post(
      "/api/v1/miniapps/apps/study-timer/versions/1.1.0/review",
      { decision: "approved" });
    await publisher.client.post(
      "/api/v1/miniapps/apps/study-timer/versions/1.1.0/publish", {});
    const update = await member.client.get(
      "/api/v1/miniapps/installs/study-timer/update");
    assert.equal(update.data.updateAvailable, true);
    assert.ok(update.data.addedScopes.includes("user.email.read"));
    const noConsent = await member.client.post(
      "/api/v1/miniapps/installs/study-timer/upgrade", {});
    assert.equal(noConsent.status, 422);
    assert.equal(noConsent.error.code, "CONSENT_REQUIRED");
    const upgraded = await member.client.post(
      "/api/v1/miniapps/installs/study-timer/upgrade",
      { consentToAddedScopes: ["user.email.read"] });
    assert.equal(upgraded.status, 200, JSON.stringify(upgraded.json));
    assert.equal(upgraded.data.version, "1.1.0");

    // Kill-switch blocks launch and store listing until revived.
    assert.equal((await publisher.client.post(
      "/api/v1/miniapps/apps/study-timer/kill", { reason: "self" })).status, 403);
    assert.equal((await ops.client.post(
      "/api/v1/miniapps/apps/study-timer/kill",
      { reason: "security incident" })).status, 200);
    assert.deepEqual((await anon.get("/api/v1/miniapps/store")).data.apps, []);
    const canLaunch = await member.client.get(
      "/api/v1/miniapps/installs/study-timer/can-launch");
    assert.equal(canLaunch.data.allowed, false);
    assert.equal((await member.client.post(
      "/api/v1/miniapps/installs/study-timer/launch", {})).status, 403);
    assert.equal((await ops.client.post(
      "/api/v1/miniapps/apps/study-timer/revive",
      { reason: "fixed" })).status, 200);
    assert.equal((await member.client.post(
      "/api/v1/miniapps/installs/study-timer/launch", {})).status, 200);
    assert.equal((await member.client.delete(
      "/api/v1/miniapps/installs/study-timer")).status, 200);
  });
});

test("developer: registration, listing lifecycle, hashed api keys", async () => {
  await withWired({}, async (app, base) => {
    const anon = new Client(base);
    const dev = await makeUser(base, "dev_one");
    const other = await makeUser(base, "dev_other");
    const ops = await makeOps(app, base, "dev_person");

    // Listing before registration is an honest 422.
    const manifest = {
      kind: "plugin", slug: "quiz-maker", name: "Quiz Maker",
      version: "1.0.0", entry: "dist/index.js",
      permissions: ["content.read"], description: "Make quizzes",
      price: { amountMinor: 50000, currency: "BDT" },
    };
    assert.equal((await dev.client.post("/api/v1/developer/listings",
      manifest)).status, 422);
    const registered = await dev.client.post("/api/v1/developer/register", {
      id: other.accountId, email: "spoof@example.com", name: "Dev One",
    });
    assert.equal(registered.status, 201, JSON.stringify(registered.json));
    assert.equal(registered.data.id, dev.accountId);
    assert.equal(registered.data.email, "dev_one@example.com");
    assert.equal((await dev.client.post("/api/v1/developer/register",
      {})).status, 409, "duplicate registration");

    assert.equal((await dev.client.post("/api/v1/developer/listings",
      manifest)).status, 201);
    assert.equal((await anon.get("/api/v1/developer/listings/quiz-maker")).status, 404,
      "unpublished listing is not public");
    assert.equal((await other.client.get(
      "/api/v1/developer/my/listings/quiz-maker")).status, 404);
    assert.equal((await dev.client.post(
      "/api/v1/developer/listings/quiz-maker/versions/1.0.0/publish",
      {})).status, 422);
    assert.equal((await dev.client.post(
      "/api/v1/developer/listings/quiz-maker/versions/1.0.0/review",
      { decision: "approved" })).status, 403, "no self-review over HTTP");
    assert.equal((await ops.client.post(
      "/api/v1/developer/listings/quiz-maker/versions/1.0.0/review",
      { decision: "approved" })).status, 200);
    assert.equal((await dev.client.post(
      "/api/v1/developer/listings/quiz-maker/versions/1.0.0/publish",
      {})).status, 200);
    const publicListing = await anon.get("/api/v1/developer/listings/quiz-maker");
    assert.equal(publicListing.status, 200);
    assert.equal(publicListing.data.canInstall, true);
    assert.equal(publicListing.data.entry, undefined, "entry path not public");
    assert.equal(publicListing.data.ownerId, undefined);

    // API keys: raw key once, hash never listed, wildcard never granted.
    assert.equal((await dev.client.post("/api/v1/developer/api-keys",
      { scopes: ["*"] })).status, 400);
    const key = await dev.client.post("/api/v1/developer/api-keys",
      { scopes: ["listings.read"] });
    assert.equal(key.status, 201, JSON.stringify(key.json));
    assert.ok(key.data.key.startsWith("main_dev_"));
    const listed = await dev.client.get("/api/v1/developer/api-keys");
    assert.equal(listed.data.apiKeys.length, 1);
    assert.ok(!JSON.stringify(listed.data).includes(key.data.key));
    assert.ok(!JSON.stringify(listed.data).includes("keyHash"));
    const verify = await dev.client.post("/api/v1/developer/api-keys/verify",
      { key: key.data.key, scope: "listings.read" });
    assert.equal(verify.data.ok, true);
    assert.equal((await dev.client.post("/api/v1/developer/api-keys/verify",
      { key: `${key.data.key}x` })).data.ok, false);
    // Another developer cannot revoke (or even see) the key.
    assert.equal((await other.client.delete(
      `/api/v1/developer/api-keys/${key.data.id}`)).status, 404);
    assert.equal((await dev.client.delete(
      `/api/v1/developer/api-keys/${key.data.id}`)).status, 200);
    assert.equal((await dev.client.post("/api/v1/developer/api-keys/verify",
      { key: key.data.key })).data.reason, "revoked");

    const split = await dev.client.post("/api/v1/developer/revenue-split",
      { amountMinor: 999, platformBps: 3333 });
    assert.equal(split.data.platformMinor + split.data.developerMinor, 999);

    // Yank by moderator removes it from the public catalog.
    assert.equal((await ops.client.post(
      "/api/v1/developer/listings/quiz-maker/versions/1.0.0/yank",
      { reason: "security" })).status, 200);
    assert.equal((await anon.get("/api/v1/developer/listings/quiz-maker")).status, 404);
  });
});

test("search: visibility before ranking, owner-only indexing, server reputation", async () => {
  await withWired({}, async (app, base) => {
    const anon = new Client(base);
    const owner = await makeUser(base, "search_owner");
    const member = await makeUser(base, "search_member");
    const outsider = await makeUser(base, "search_outsider");
    const ops = await makeOps(app, base, "search_person");
    const tenant = await makeTenant(owner.client, "search-school");
    await addMember(owner, tenant, member, "member");

    const pub = await owner.client.post("/api/v1/search/documents", {
      id: "doc-public", title: "Quantumgardening basics",
      body: "Grow quantumgardening herbs", type: "article",
      visibility: "public", tags: ["garden"],
      ownerId: outsider.accountId, reputation: 1, // spoofs: ignored
    });
    assert.equal(pub.status, 201, JSON.stringify(pub.json));
    await owner.client.post("/api/v1/search/documents", {
      id: "doc-private", title: "Secretquantum diary", type: "article",
      visibility: "private",
    });
    await owner.client.post("/api/v1/search/documents", {
      id: "doc-tenant", title: "Tenantquantum notes", type: "article",
      visibility: "tenant",
    });
    await owner.client.post("/api/v1/search/documents", {
      id: "doc-shared", title: "Sharedquantum plan", type: "article",
      visibility: "shared", sharedWith: [outsider.accountId],
    });

    // Public search sees public docs only — totals/facets/suggest too.
    const found = await anon.post("/api/v1/search", {
      query: "quantumgardening", facets: ["type", "tags"],
    });
    assert.equal(found.status, 200, JSON.stringify(found.json));
    assert.deepEqual(found.data.results.map((r) => r.id), ["doc-public"]);
    assert.equal(found.data.results[0].scoreBreakdown.reputation, 0.5,
      "reputation derived from owner's score (500/1000), not body value 1");
    assert.equal((await anon.post("/api/v1/search",
      { query: "secretquantum" })).data.total, 0);
    assert.deepEqual((await anon.get(
      "/api/v1/search/suggest?prefix=secretquantum")).data.suggestions, []);
    assert.equal((await anon.post("/api/v1/search",
      { query: "tenantquantum" })).data.total, 0);

    // Viewer-scoped: tenant member sees tenant doc, outsider sees shared.
    assert.equal((await member.client.post("/api/v1/search/me",
      { query: "tenantquantum" })).data.total, 1);
    assert.equal((await outsider.client.post("/api/v1/search/me",
      { query: "tenantquantum" })).data.total, 0);
    assert.equal((await outsider.client.post("/api/v1/search/me",
      { query: "sharedquantum" })).data.total, 1);
    assert.equal((await owner.client.post("/api/v1/search/me",
      { query: "secretquantum" })).data.total, 1, "owner sees own private doc");

    // Nobody can overwrite or delete another owner's document.
    assert.equal((await outsider.client.post("/api/v1/search/documents", {
      id: "doc-public", title: "Hijacked", type: "article",
      visibility: "public",
    })).status, 409);
    assert.equal((await outsider.client.delete(
      "/api/v1/search/documents/doc-public")).status, 404);
    assert.equal((await anon.post("/api/v1/search",
      { query: "quantumgardening" })).data.total, 1, "doc untouched");

    // Stats + kill-switch are platform powers.
    assert.equal((await owner.client.get("/api/v1/search/stats")).status, 403);
    const stats = await ops.client.get("/api/v1/search/stats");
    assert.equal(stats.status, 200);
    assert.equal(stats.data.documents, 4);
    assert.equal((await owner.client.post("/api/v1/search/kill-switch",
      { killed: true })).status, 403);
    assert.equal((await ops.client.post("/api/v1/search/kill-switch",
      { killed: true })).status, 200);
    assert.equal((await anon.post("/api/v1/search",
      { query: "quantumgardening" })).status, 503);
    // Privacy deletion still works while killed (owner removes private).
    assert.equal((await owner.client.delete(
      "/api/v1/search/documents/doc-private")).status, 200);
    assert.equal((await ops.client.post("/api/v1/search/kill-switch",
      { killed: false })).status, 200);
    assert.equal((await anon.post("/api/v1/search",
      { query: "quantumgardening" })).status, 200);
  });
});

test("reputation: peer/system events, privacy, dispute, credential honesty", async () => {
  await withWired({}, async (app, base) => {
    const anon = new Client(base);
    const subject = await makeUser(base, "rep_subject");
    const reviewer = await makeUser(base, "rep_reviewer");
    const ops = await makeOps(app, base, "rep_person");

    // Actor is the session even when the body claims otherwise.
    const review = await reviewer.client.post("/api/v1/reputation/events", {
      subjectId: subject.accountId, actorId: subject.accountId,
      type: "review", context: "commerce", rating: 5,
      referenceId: "order-1", idempotencyKey: "rep-review-0001",
      createdAt: "2020-01-01T00:00:00.000Z", // backdating: ignored
    });
    assert.equal(review.status, 201, JSON.stringify(review.json));
    assert.equal(review.data.entry.actorId, reviewer.accountId);
    assert.ok(Date.parse(review.data.entry.createdAt) > Date.parse("2025-01-01"));
    // Self-review and unknown subjects are rejected.
    assert.equal((await subject.client.post("/api/v1/reputation/events", {
      subjectId: subject.accountId, type: "review", rating: 5,
      referenceId: "order-2", idempotencyKey: "rep-self-00001",
    })).status, 403);
    assert.equal((await reviewer.client.post("/api/v1/reputation/events", {
      subjectId: "no-such-account", type: "review", rating: 5,
      referenceId: "order-3", idempotencyKey: "rep-ghost-0001",
    })).status, 404);
    // System events are moderator-only.
    assert.equal((await reviewer.client.post("/api/v1/reputation/events", {
      subjectId: subject.accountId, type: "sanction",
      idempotencyKey: "rep-sanction-1",
    })).status, 403);
    const sanction = await ops.client.post("/api/v1/reputation/events", {
      subjectId: subject.accountId, type: "sanction",
      idempotencyKey: "rep-sanction-2",
      reason: "repeated policy violation confirmed by review",
    });
    assert.equal(sanction.status, 201, JSON.stringify(sanction.json));
    const capped = await subject.client.get("/api/v1/reputation/me/score");
    assert.ok(capped.data.score <= 299, `sanction caps score: ${capped.data.score}`);

    // Default privacy is members-only; subject can open it up.
    assert.equal((await anon.get(
      `/api/v1/reputation/profiles/${subject.accountId}`)).status, 403);
    assert.equal((await reviewer.client.get(
      `/api/v1/reputation/member-profiles/${subject.accountId}`)).status, 200);
    assert.equal((await subject.client.patch("/api/v1/reputation/me/privacy",
      { visibility: "public", sharePortableCredential: true })).status, 200);
    const publicProfile = await anon.get(
      `/api/v1/reputation/profiles/${subject.accountId}`);
    assert.equal(publicProfile.status, 200);
    assert.equal(publicProfile.data.actorId, undefined, "aggregates only");

    // No credential secret configured: honest 503, nothing faked.
    const credential = await subject.client.post(
      "/api/v1/reputation/me/credential", {});
    assert.equal(credential.status, 503);
    assert.equal(credential.error.code, "CREDENTIAL_NOT_CONFIGURED");

    // Dispute: subject opens, only a moderator decides.
    const dispute = await subject.client.post(
      `/api/v1/reputation/events/${sanction.data.entry.id}/disputes`,
      { reason: "sanction was a mistake" });
    assert.equal(dispute.status, 201, JSON.stringify(dispute.json));
    assert.equal((await reviewer.client.get(
      `/api/v1/reputation/disputes/${dispute.data.id}`)).status, 404,
      "non-party cannot see the dispute");
    assert.equal((await subject.client.post(
      `/api/v1/reputation/disputes/${dispute.data.id}/transition`,
      { to: "upheld", reason: "self-decide" })).status, 403);
    assert.equal((await ops.client.post(
      `/api/v1/reputation/disputes/${dispute.data.id}/transition`,
      { to: "under_review" })).status, 200);
    // Ops recorded the sanction, so ops is a party: deciding it
    // themselves is self-adjudication and must fail.
    assert.equal((await ops.client.post(
      `/api/v1/reputation/disputes/${dispute.data.id}/transition`,
      { to: "upheld", reason: "my own sanction" })).status, 403);
    const moderator = await makeUser(base, "rep_helper");
    assert.equal((await ops.client.post("/api/v1/rbac/assignments",
      { userId: moderator.accountId, roleCode: "platform_ops",
        reason: "dispute moderator" })).status, 201);
    assert.equal((await moderator.client.post(
      `/api/v1/reputation/disputes/${dispute.data.id}/transition`,
      { to: "upheld", reason: "evidence shows mistake" })).status, 200);
    const restored = await subject.client.get("/api/v1/reputation/me/score");
    assert.ok(restored.data.score > 500,
      `upheld dispute restores score: ${restored.data.score}`);

    // Ledger verification is an auditor power.
    assert.equal((await subject.client.get(
      "/api/v1/reputation/ledger/verify")).status, 403);
    const verify = await ops.client.get("/api/v1/reputation/ledger/verify");
    assert.equal(verify.status, 200);
    assert.equal(verify.data.ok, true);
  });

  // With a secret injected: opt-in export + public verify + tamper fails.
  await withWired({
    reputationDeps: { credentialSecret: "test-secret-0123456789abcdef0123456789" },
  }, async (_app, base) => {
    const anon = new Client(base);
    const subject = await makeUser(base, "cred_subject");
    assert.equal((await subject.client.post(
      "/api/v1/reputation/me/credential", {})).status, 422,
      "export needs explicit opt-in first");
    await subject.client.patch("/api/v1/reputation/me/privacy",
      { sharePortableCredential: true });
    const exported = await subject.client.post(
      "/api/v1/reputation/me/credential", {});
    assert.equal(exported.status, 201, JSON.stringify(exported.json));
    const ok = await anon.post("/api/v1/reputation/credentials/verify", {
      token: exported.data.credential, expectedSubject: subject.accountId,
    });
    assert.equal(ok.data.ok, true);
    assert.equal(ok.data.payload.sub, subject.accountId);
    const tampered = await anon.post("/api/v1/reputation/credentials/verify", {
      token: `${exported.data.credential}x`,
    });
    assert.equal(tampered.data.ok, false);
  });
});

/**
 * Steps 51-55 profile wiring: route table shape and replacement
 * keys, session-only actor/tenant/admin derivation, fail-closed
 * sharesTenant and photo ports, RBAC re-check, declared rate
 * buckets actually enforced, and the repository-mode store adapter.
 * Handlers are called directly with server-shaped ctx; live HTTP,
 * real PostgreSQL and the web screen mount are the coordinator's
 * proof, not claimed here.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryProfileStore } from
  "../../modules/identity/profile/index.ts";
import {
  createProfileWiring, createRepositoryProfileStore,
  dropReplacedProfileRoutes, PROFILE_REPLACED_ROUTE_KEYS,
} from "../wiring-steps-0051-0055.js";

const NOW = new Date("2026-12-21T00:00:00.000Z");

function seededStore() {
  return new MemoryProfileStore({
    accounts: [
      { id: "acc_1", handle: "midul_h", status: "active", verificationLevel: "contact" },
      { id: "acc_2", handle: "other_h", status: "active", verificationLevel: "none" },
      { id: "acc_3", handle: "pending_h", status: "pending_verification", verificationLevel: "none" },
      { id: "acc_4", handle: "closed_h", status: "closed", verificationLevel: "document" },
    ],
    profiles: [
      {
        accountId: "acc_1", displayName: "মিদুল হাওলাদার", bio: "সদস্য-বায়ো",
        locale: "bn", bioVisibility: "members", localeVisibility: "private",
        avatarVisibility: "public", version: 1, updatedAt: NOW.toISOString(),
        legacyAvatarUrl: "https://cdn.example.com/legacy.png",
      },
      {
        accountId: "acc_2", displayName: "Other Person", bio: "hi",
        locale: "en", bioVisibility: "public", localeVisibility: "public",
        avatarVisibility: "public", version: 1, updatedAt: NOW.toISOString(),
        legacyAvatarUrl: null,
      },
      {
        accountId: "acc_3", displayName: "Pending Person", bio: "soon",
        locale: "bn", bioVisibility: "public", localeVisibility: "private",
        avatarVisibility: "public", version: 1, updatedAt: NOW.toISOString(),
        legacyAvatarUrl: null,
      },
      {
        accountId: "acc_4", displayName: "Closed Person", bio: "secret bio",
        locale: "bn", bioVisibility: "public", localeVisibility: "private",
        avatarVisibility: "public", version: 1, updatedAt: NOW.toISOString(),
        legacyAvatarUrl: null,
      },
    ],
  });
}

function wiring(deps = {}) {
  let seq = 0;
  const store = deps.store ?? seededStore();
  const built = createProfileWiring({
    store, now: () => NOW, newId: () => `id_${++seq}`, ...deps,
  });
  const route = (method, path) => {
    const found = built.routes.find(
      (r) => r.method === method && r.path === path);
    assert.ok(found, `route ${method} ${path} exists`);
    return found;
  };
  return { ...built, store, route };
}

const ctx = (over = {}) => ({
  params: {}, body: {}, query: {}, ip: "127.0.0.1",
  requestId: "req-1", ...over,
});

async function expectCode(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.equal(error?.code, code, `expected ${code}, got ${error?.code}`);
    return true;
  });
}

test("route table: five routes, permissions, buckets, preview order", () => {
  const { routes } = wiring();
  assert.deepEqual(routes.map((r) => `${r.method} ${r.path} ${r.permission}`), [
    "GET /api/v1/identity/profile authenticated",
    "PATCH /api/v1/identity/profile authenticated",
    "GET /api/v1/identity/profile/preview authenticated",
    "GET /api/v1/identity/profiles/:handle public",
    "GET /api/v1/identity/admin/profiles/:handle platform.user.read",
  ]);
  for (const route of routes) {
    assert.ok(route.rateLimit.buckets.length >= 1, route.path);
    assert.equal(route.rateLimit.onLimitStatus, 429);
    assert.equal(typeof route.handler, "function");
  }
  const previewAt = routes.findIndex((r) => r.path.endsWith("/preview"));
  const handleAt = routes.findIndex((r) => r.path.endsWith("/:handle") &&
    !r.path.includes("/admin/"));
  assert.ok(previewAt < handleAt, "preview mounts before profiles/:handle");
});

test("replacement keys drop exactly the three old identity routes", () => {
  assert.deepEqual([...PROFILE_REPLACED_ROUTE_KEYS], [
    "GET /api/v1/identity/profile",
    "PATCH /api/v1/identity/profile",
    "GET /api/v1/identity/profiles/:handle",
  ]);
  const old = [
    { method: "GET", path: "/api/v1/identity/profile" },
    { method: "PATCH", path: "/api/v1/identity/profile" },
    { method: "GET", path: "/api/v1/identity/profiles/:handle" },
    { method: "POST", path: "/api/v1/auth/login" },
    { method: "GET", path: "/api/v1/auth/session" },
  ];
  assert.deepEqual(
    dropReplacedProfileRoutes(old).map((r) => r.path),
    ["/api/v1/auth/login", "/api/v1/auth/session"]);
  assert.throws(() => dropReplacedProfileRoutes(null), TypeError);
});

test("construction fails closed without a store source or on bad ports", () => {
  assert.throws(() => createProfileWiring({}), TypeError);
  assert.throws(() => createProfileWiring({ store: {} }), TypeError);
  assert.throws(
    () => wiring({ sharesTenant: "yes" }), TypeError);
  assert.throws(() => wiring({ photoUrl: "https://x.example.com" }), TypeError);
  assert.throws(() => wiring({ avatarPort: {} }), TypeError);
  assert.throws(() => wiring({ tenant: {} }), TypeError);
  assert.throws(() => wiring({ rbac: {} }), TypeError);
  assert.throws(() => wiring({ resolveViewer: 1 }), TypeError);
  assert.throws(() => createRepositoryProfileStore({}), TypeError);
});

test("own profile: session actor only, patch, conflict, forbidden field", async () => {
  const { route } = wiring();
  const get = route("GET", "/api/v1/identity/profile");
  const patch = route("PATCH", "/api/v1/identity/profile");
  // Body/query naming another account is ignored, never honoured.
  const own = await get.handler(ctx({
    accountId: "acc_1", body: { accountId: "acc_2" },
    query: { accountId: "acc_2" },
  }));
  assert.equal(own.status, 200);
  assert.equal(own.body.handle, "midul_h");
  assert.equal(own.body.version, 1);
  assert.ok(!("email" in own.body) && !("accountId" in own.body));
  assert.ok(!("bio" in own.body.publicPreview),
    "members bio absent from public preview");

  const updated = await patch.handler(ctx({
    accountId: "acc_1",
    body: { displayName: "মিদুল হাওলাদার", bio: "নতুন বায়ো", expectedVersion: 1 },
  }));
  assert.equal(updated.body.version, 2);
  assert.deepEqual(updated.body.changedFields, ["bio"]);

  await expectCode(patch.handler(ctx({
    accountId: "acc_1", body: { bio: "stale", expectedVersion: 1 },
  })), "PROFILE_VERSION_CONFLICT");
  await expectCode(patch.handler(ctx({
    accountId: "acc_1",
    body: { avatarUrl: "https://cdn.example.com/x.png", expectedVersion: 2 },
  })), "PROFILE_FIELD_FORBIDDEN");
  await expectCode(patch.handler(ctx({
    accountId: "acc_1",
    body: { accountId: "acc_2", bio: "spoof", expectedVersion: 2 },
  })), "PROFILE_FIELD_FORBIDDEN");
  await expectCode(get.handler(ctx({})), "PERMISSION_DENIED");
});

test("preview: pending account honestly unpublished", async () => {
  const { route } = wiring();
  const preview = route("GET", "/api/v1/identity/profile/preview");
  const pending = await preview.handler(ctx({ accountId: "acc_3" }));
  assert.equal(pending.body.published, false);
  const active = await preview.handler(ctx({ accountId: "acc_1" }));
  assert.equal(active.body.published, true);
  await expectCode(
    preview.handler(ctx({ accountId: "acc_4" })), "ACCOUNT_CLOSED");
});

test("public view: pending/closed/unknown identical not-found", async () => {
  const { route } = wiring();
  const pub = route("GET", "/api/v1/identity/profiles/:handle");
  for (const handle of ["pending_h", "closed_h", "no_such_h", "BAD HANDLE!"]) {
    await expectCode(
      pub.handler(ctx({ params: { handle } })), "PROFILE_NOT_FOUND");
  }
  const view = await pub.handler(ctx({ params: { handle: "other_h" } }));
  assert.equal(view.body.bio, "hi");
  assert.equal(view.body.locale, "en");
  assert.ok(!("accountId" in view.body));
});

test("members visibility: port absent/throw/truthy-like all fail closed", async () => {
  const memberCtx = ctx({
    accountId: "acc_2", tenantId: "ten_1", params: { handle: "midul_h" },
  });
  const cases = [
    [{}, false],
    [{ sharesTenant: async () => true }, true],
    [{ sharesTenant: async () => "yes" }, false],
    [{ sharesTenant: async () => 1 }, false],
    [{ sharesTenant: async () => { throw new Error("down"); } }, false],
    [{ sharesTenant: async () => false }, false],
  ];
  for (const [deps, visible] of cases) {
    const { route } = wiring(deps);
    const view = await route("GET", "/api/v1/identity/profiles/:handle")
      .handler(memberCtx);
    assert.equal("bio" in view.body, visible, JSON.stringify(deps));
    assert.ok(!("locale" in view.body), "private locale never leaks");
  }
  // No tenant context: even a true port cannot open members fields.
  const { route } = wiring({ sharesTenant: async () => true });
  const noTenant = await route("GET", "/api/v1/identity/profiles/:handle")
    .handler(ctx({ accountId: "acc_2", params: { handle: "midul_h" } }));
  assert.ok(!("bio" in noTenant.body));
  // Body/query tenant spoof is ignored.
  const spoof = await route("GET", "/api/v1/identity/profiles/:handle")
    .handler(ctx({
      accountId: "acc_2", params: { handle: "midul_h" },
      body: { tenantId: "ten_1" }, query: { tenantId: "ten_1" },
    }));
  assert.ok(!("bio" in spoof.body));
});

test("members visibility: tenant membershipRole derivation", async () => {
  const memberCtx = ctx({
    accountId: "acc_2", tenantId: "ten_1", params: { handle: "midul_h" },
  });
  const both = wiring({
    tenant: { membershipRole: async () => "member" },
  });
  const view = await both.route("GET", "/api/v1/identity/profiles/:handle")
    .handler(memberCtx);
  assert.equal(view.body.bio, "সদস্য-বায়ো");

  const oneOut = wiring({
    tenant: {
      membershipRole: async (_tenantId, accountId) =>
        accountId === "acc_2" ? "member" : null,
    },
  });
  const hidden = await oneOut.route("GET", "/api/v1/identity/profiles/:handle")
    .handler(memberCtx);
  assert.ok(!("bio" in hidden.body));

  const broken = wiring({
    tenant: { membershipRole: async () => { throw new Error("down"); } },
  });
  const closed = await broken.route("GET", "/api/v1/identity/profiles/:handle")
    .handler(memberCtx);
  assert.ok(!("bio" in closed.body));
});

test("resolveViewer fills public-route session; mismatch/throw ignored", async () => {
  const deps = {
    sharesTenant: async () => true,
    resolveViewer: async () => ({ accountId: "acc_2", tenantId: "ten_1" }),
  };
  const { route } = wiring(deps);
  const pub = route("GET", "/api/v1/identity/profiles/:handle");
  const view = await pub.handler(ctx({ params: { handle: "midul_h" } }));
  assert.equal(view.body.bio, "সদস্য-বায়ো");

  const throwing = wiring({
    sharesTenant: async () => true,
    resolveViewer: async () => { throw new Error("no session"); },
  });
  const anon = await throwing.route("GET", "/api/v1/identity/profiles/:handle")
    .handler(ctx({ params: { handle: "midul_h" } }));
  assert.ok(!("bio" in anon.body));

  // Resolver naming a different account than the verified ctx: ignored.
  const mismatch = await pub.handler(ctx({
    accountId: "acc_9", params: { handle: "midul_h" },
  }));
  assert.ok(!("bio" in mismatch.body));
});

test("admin route: RBAC re-check, audit first, spoof and truthy denied", async () => {
  const adminCtx = (over = {}) => ctx({
    accountId: "acc_2", params: { handle: "midul_h" }, ...over,
  });
  const granted = wiring({
    rbac: { explain: () => ({ allowed: true, reason: "granted" }) },
  });
  const admin = granted.route(
    "GET", "/api/v1/identity/admin/profiles/:handle");
  const view = await admin.handler(adminCtx());
  assert.equal(view.body.handle, "midul_h");
  assert.equal(view.body.canEdit, false);
  const audits = await granted.store.listAuditRecords("acc_1");
  assert.equal(audits.length, 1);
  assert.equal(audits[0].event, "profile.admin_viewed");
  assert.equal(audits[0].actorAccountId, "acc_2");

  for (const deps of [
    { rbac: { explain: () => ({ allowed: "yes" }) } },
    { rbac: { explain: () => { throw new Error("down"); } } },
    { rbac: { can: () => 1 } },
    { hasPlatformPermission: async () => "true" },
    {},
  ]) {
    const { route } = wiring(deps);
    const handler = route("GET", "/api/v1/identity/admin/profiles/:handle")
      .handler;
    // Real and unknown handles deny identically: no existence leak.
    await expectCode(handler(adminCtx()), "PERMISSION_DENIED");
    await expectCode(
      handler(adminCtx({ params: { handle: "no_such_h" } })),
      "PERMISSION_DENIED");
    // Body/query admin claims are ignored.
    await expectCode(handler(adminCtx({
      body: { isPlatformAdmin: true }, query: { isPlatformAdmin: "true" },
    })), "PERMISSION_DENIED");
    if (deps.rbac || deps.hasPlatformPermission) {
      // An authoritative dep's denial is not overridden by ctx lists.
      await expectCode(handler(adminCtx({
        platformPermissions: ["platform.user.read"],
        permissions: ["platform.user.read"],
      })), "PERMISSION_DENIED");
    }
  }

  // No RBAC dep: host-injected exact permission list grants.
  const hostList = wiring();
  const viaList = await hostList.route(
    "GET", "/api/v1/identity/admin/profiles/:handle")
    .handler(adminCtx({ permissions: ["platform.user.read"] }));
  assert.equal(viaList.body.handle, "midul_h");
  // Wildcard/truthy list entries grant nothing.
  await expectCode(hostList.route(
    "GET", "/api/v1/identity/admin/profiles/:handle")
    .handler(adminCtx({ permissions: ["*"] })), "PERMISSION_DENIED");
});

test("photo port: url, null, throw, truthy-like, avatarService, legacy", async () => {
  const pub = (deps) => wiring(deps)
    .route("GET", "/api/v1/identity/profiles/:handle")
    .handler(ctx({ params: { handle: "midul_h" } }));

  const photo = await pub({
    photoUrl: async () => "https://cdn.example.com/p256.png",
  });
  assert.equal(photo.body.avatarUrl, "https://cdn.example.com/p256.png");
  assert.equal(photo.body.avatarState, "photo");

  const none = await pub({ photoUrl: async () => null });
  assert.equal(none.body.avatarUrl, null);
  assert.equal(none.body.avatarState, "initials",
    "explicit null means no photo, legacy column not resurrected");

  for (const bad of [
    async () => { throw new Error("storage down"); },
    async () => true,
    async () => 1,
    async () => "javascript:alert(1)",
    async () => ({ url: 42 }),
  ]) {
    const view = await pub({ photoUrl: bad });
    assert.equal(view.body.avatarUrl, null);
    assert.equal(view.body.avatarState, "unavailable");
    assert.ok(view.body.initials.length > 0);
  }

  const viaService = await pub({
    avatarService: {
      getAvatar: () => ({
        avatar: {
          variants: [
            { size: 96, url: "https://cdn.example.com/p96.png" },
            { size: 512, url: "https://cdn.example.com/p512.png" },
          ],
        },
      }),
    },
  });
  assert.equal(viaService.body.avatarUrl, "https://cdn.example.com/p512.png");

  const noUrl = await pub({
    avatarService: {
      getAvatar: () => ({ avatar: { variants: [{ size: 96, url: null }] } }),
    },
  });
  assert.equal(noUrl.body.avatarState, "unavailable");

  const legacy = await pub({});
  assert.equal(legacy.body.avatarUrl, "https://cdn.example.com/legacy.png");
  assert.equal(legacy.body.avatarState, "photo");
});

test("rate buckets enforced in-handler; limiter failure is 503", async () => {
  let calls = 0;
  const limited = wiring({
    rateLimiter: {
      checkAsync: async () => {
        calls += 1;
        return calls <= 2
          ? { allowed: true, remaining: 1, resetAt: 0, retryAfterMs: 0 }
          : { allowed: false, remaining: 0, resetAt: 0, retryAfterMs: 30_000 };
      },
    },
  });
  const get = limited.route("GET", "/api/v1/identity/profile");
  await get.handler(ctx({ accountId: "acc_1" })); // ip + account buckets
  await expectCode(
    get.handler(ctx({ accountId: "acc_1" })), "RATE_LIMITED");

  const broken = wiring({
    rateLimiter: { checkAsync: async () => { throw new Error("down"); } },
  });
  await expectCode(
    broken.route("GET", "/api/v1/identity/profile")
      .handler(ctx({ accountId: "acc_1" })), "RATE_LIMIT_UNAVAILABLE");

  const malformed = wiring({ rateLimiter: { check: () => ({}) } });
  await expectCode(
    malformed.route("GET", "/api/v1/identity/profile")
      .handler(ctx({ accountId: "acc_1" })), "RATE_LIMIT_UNAVAILABLE");

  let enforced = 0;
  const delegated = wiring({
    enforceRateLimit: async () => { enforced += 1; },
  });
  await delegated.route("GET", "/api/v1/identity/profile")
    .handler(ctx({ accountId: "acc_1" }));
  assert.equal(enforced, 1);

  // Default in-process limiter: PATCH bucket is 60/min per account;
  // the in-module attempt budget (30/hour) trips first, honestly.
  const own = wiring();
  const patch = own.route("PATCH", "/api/v1/identity/profile");
  for (let i = 0; i < 30; i += 1) {
    await patch.handler(ctx({
      accountId: "acc_1", body: { bio: "সদস্য-বায়ো", expectedVersion: 1 },
    }));
  }
  await expectCode(patch.handler(ctx({
    accountId: "acc_1", body: { bio: "সদস্য-বায়ো", expectedVersion: 1 },
  })), "PROFILE_RATE_LIMITED");
});

test("kill switch from identity blocks patch, reads still work", async () => {
  const { route } = wiring({
    identity: {
      killSwitch: {
        assertEnabled: () => {
          const error = new Error("disabled");
          error.code = "MODULE_DISABLED";
          throw error;
        },
      },
    },
  });
  const own = await route("GET", "/api/v1/identity/profile")
    .handler(ctx({ accountId: "acc_1" }));
  assert.equal(own.status, 200);
  await expectCode(route("PATCH", "/api/v1/identity/profile").handler(ctx({
    accountId: "acc_1", body: { bio: "x", expectedVersion: 1 },
  })), "MODULE_DISABLED");
});

function fakeIdentityRepo() {
  const accounts = new Map([
    ["acc_1", {
      id: "acc_1", handle: "midul_h", status: "active",
      verificationLevel: "contact", email: "a@example.com",
    }],
    ["acc_4", {
      id: "acc_4", handle: "closed_h", status: "closed",
      verificationLevel: "document", email: "b@example.com",
    }],
  ]);
  const profiles = new Map([
    ["acc_1", {
      accountId: "acc_1", displayName: "মিদুল হাওলাদার", bio: "বায়ো",
      locale: "bn", avatarUrl: "https://cdn.example.com/legacy.png",
      updatedAt: NOW.toISOString(),
    }],
  ]);
  return {
    accounts, profiles,
    findAccountById: async (id) => accounts.get(id),
    findAccountByHandle: async (handle) =>
      [...accounts.values()].find((a) => a.handle === handle),
    findProfile: async (id) => profiles.get(id),
    upsertProfile: async (profile) => { profiles.set(profile.accountId, profile); },
  };
}

test("repository adapter: defaults, overlay write, legacy avatar kept", async () => {
  const repo = fakeIdentityRepo();
  const { route, service } = wiring({ store: undefined, identityRepo: repo });
  assert.ok(service);
  const own = await route("GET", "/api/v1/identity/profile")
    .handler(ctx({ accountId: "acc_1" }));
  assert.equal(own.body.version, 1, "legacy row reads as version 1");
  assert.deepEqual(own.body.visibility,
    { bio: "public", locale: "private", avatar: "public" });
  assert.ok(!("locale" in own.body.publicPreview));

  const updated = await route("PATCH", "/api/v1/identity/profile")
    .handler(ctx({
      accountId: "acc_1",
      body: { bio: "নতুন", bioVisibility: "private", expectedVersion: 1 },
    }));
  assert.equal(updated.body.version, 2);
  assert.equal(repo.profiles.get("acc_1").bio, "নতুন");
  assert.equal(repo.profiles.get("acc_1").avatarUrl,
    "https://cdn.example.com/legacy.png", "legacy avatar column preserved");
  const pub = await route("GET", "/api/v1/identity/profiles/:handle")
    .handler(ctx({ params: { handle: "midul_h" } }));
  assert.ok(!("bio" in pub.body), "overlay visibility honoured");

  await expectCode(route("PATCH", "/api/v1/identity/profile").handler(ctx({
    accountId: "acc_4", body: { bio: "x", expectedVersion: 0 },
  })), "ACCOUNT_CLOSED");
  await expectCode(route("GET", "/api/v1/identity/profile")
    .handler(ctx({ accountId: "acc_missing" })), "PROFILE_NOT_FOUND");
});

test("repository adapter: malformed account state fails closed", async () => {
  const repo = fakeIdentityRepo();
  repo.accounts.get("acc_1").status = "suspended-ish";
  const { route } = wiring({ store: undefined, identityRepo: repo });
  await expectCode(route("GET", "/api/v1/identity/profile")
    .handler(ctx({ accountId: "acc_1" })), "PROFILE_FAILED");
});

test("db mode selects the PostgreSQL store", async () => {
  const queries = [];
  const db = {
    query: async (sql, params) => {
      queries.push([sql, params]);
      if (sql.includes("identity_profile_name_changes")) return { rows: [] };
      return {
        rows: [{
          account_id: "acc_1", handle: "midul_h", status: "active",
          verification_level: "contact", display_name: "মিদুল হাওলাদার",
          bio: "বায়ো", locale: "bn", bio_visibility: "public",
          locale_visibility: "private", avatar_visibility: "public",
          version: 3, updated_at: NOW.toISOString(), avatar_url: null,
        }],
      };
    },
    transaction: async (fn) => fn(db),
  };
  const { route } = wiring({ store: undefined, db });
  const view = await route("GET", "/api/v1/identity/profiles/:handle")
    .handler(ctx({ params: { handle: "midul_h" } }));
  assert.equal(view.body.displayName, "মিদুল হাওলাদার");
  assert.ok(queries[0][0].includes("identity_accounts"));
  assert.deepEqual(queries[0][1], ["midul_h"], "bound parameter, no interpolation");
});

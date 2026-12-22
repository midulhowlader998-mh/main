/**
 * Steps 691-715 coordinator merge regression:
 * update system, support forum, design system, color
 * control, mobile rules — 104 operations mounted once
 * under developer, membership and child-safety age
 * band/class re-read per request (unknown age is never
 * proven adult, and the adult-only support forum
 * refuses unknown age outright), staff grant absent =
 * denied (no tenant user is a reviewer, moderator or
 * super admin; release approval, forum moderation,
 * design version work, palette/profile review and
 * audit/stats all refuse tenant users), no audit sink
 * port exists in these modules (internal append-only
 * audit, auditChain false), and registry, moderator
 * grant/search index, design/color materialization
 * and mobile sync ports honestly unbound (unknown
 * artifact known:false with null answers and live:false
 * delivery, moderator checker not connected,
 * NO_PUBLISHED_VERSION until a version is published,
 * brand assignment pending_unbound with live:false and
 * contrast gates blocking, draft sync honest
 * SYNC_UNBOUND and deviceVerified false). Exact and
 * parameter-pattern collisions against the live
 * surface and internally were counted zero, so no
 * family needed a prefix. Every assertion runs over
 * real HTTP through createWiredApp, in-memory; live
 * PostgreSQL migration/RLS is NOT proven here.
 * Customers 0, revenue 0, pilot 0.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createWiredApp } from "../wiring.js";
import {
  UPDATE_SYSTEM_ROUTE_PERMISSIONS,
  SUPPORT_FORUM_ROUTE_PERMISSIONS,
  DESIGN_SYSTEM_ROUTE_PERMISSIONS,
  COLOR_CONTROL_ROUTE_PERMISSIONS,
  MOBILE_RULES_ROUTE_PERMISSIONS,
} from "../wiring-steps-0691-0715.js";
import { starterPalettes }
  from "../../modules/developer/color-control/index.js";
import { DEFAULT_RULES }
  from "../../modules/developer/mobile-rules/index.js";

const PW = "correct-horse-9";

class Client {
  constructor(base) { this.base = base; this.cookies = new Map(); }
  async req(method, path, { body, headers = {} } = {}) {
    const h = { ...headers };
    if (this.cookies.size)
      h.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    if (!["GET", "HEAD"].includes(method)) {
      const token = [...this.cookies].find(([k]) => k.endsWith("csrf"))?.[1];
      if (token) h["x-csrf-token"] = token;
    }
    if (body !== undefined) h["content-type"] = "application/json";
    const res = await fetch(`${this.base}${path}`, {
      method, headers: h, redirect: "manual",
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const sc of res.headers.getSetCookie()) {
      const [pair] = sc.split(";");
      const eq = pair.indexOf("=");
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (value === "" || /max-age=0/i.test(sc)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const json = await res.json().catch(() => null);
    return { status: res.status, json, data: json?.data,
      error: json?.error, headers: res.headers };
  }
  get(p, o) { return this.req("GET", p, o); }
  post(p, b = {}, o) { return this.req("POST", p, { body: b, ...o }); }
}

async function makeUser(base, handle) {
  const client = new Client(base);
  const reg = await client.post("/api/v1/auth/register", {
    email: `${handle}@example.com`, handle, displayName: handle,
    password: PW, dateOfBirth: "2000-01-15",
    termsAccepted: true, termsVersion: "v1",
  });
  assert.equal(reg.status, 202, JSON.stringify(reg.json));
  const login = await client.post("/api/v1/auth/login", {
    email: `${handle}@example.com`, password: PW,
    dateOfBirth: "2000-01-15", termsAccepted: true, termsVersion: "v1",
  });
  assert.equal(login.status, 200, JSON.stringify(login.json));
  return { client, id: login.data.accountId };
}

async function makeTenant(user, slug) {
  const created = await user.client.post("/api/v1/tenants", {
    slug, kind: "school", displayName: slug,
    idempotencyKey: `tenant-create-${slug}`,
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  return created.data;
}

async function addMember(owner, tenant, user, role) {
  const invited = await owner.client.post(
    `/api/v1/tenants/${tenant.id}/members`,
    { accountId: user.id, role });
  assert.equal(invited.status, 202, JSON.stringify(invited.json));
  const accepted = await user.client.post(
    `/api/v1/tenants/invites/${invited.data.id}/accept`, {});
  assert.equal(accepted.status, 201, JSON.stringify(accepted.json));
  const ctx = await user.client.post("/api/v1/tenants/context",
    { tenantId: tenant.id });
  assert.equal(ctx.status, 200, JSON.stringify(ctx.json));
}

const ALL = [
  ...Object.entries(UPDATE_SYSTEM_ROUTE_PERMISSIONS),
  ...Object.entries(SUPPORT_FORUM_ROUTE_PERMISSIONS),
  ...Object.entries(DESIGN_SYSTEM_ROUTE_PERMISSIONS),
  ...Object.entries(COLOR_CONTROL_ROUTE_PERMISSIONS),
  ...Object.entries(MOBILE_RULES_ROUTE_PERMISSIONS),
].map(([key, permission]) => {
  const [method, path] = key.split(" ");
  return [method, path, permission];
});

test("691-715 routes mounted once with exact gates; anonymous refused", async () => {
  assert.equal(
    Object.keys(UPDATE_SYSTEM_ROUTE_PERMISSIONS).length, 15);
  assert.equal(
    Object.keys(SUPPORT_FORUM_ROUTE_PERMISSIONS).length, 29);
  assert.equal(
    Object.keys(DESIGN_SYSTEM_ROUTE_PERMISSIONS).length, 18);
  assert.equal(
    Object.keys(COLOR_CONTROL_ROUTE_PERMISSIONS).length, 21);
  assert.equal(
    Object.keys(MOBILE_RULES_ROUTE_PERMISSIONS).length, 21);
  assert.equal(new Set(ALL.map(([m, p]) => `${m} ${p}`)).size, 104);
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const list = app.router.list();
    for (const [method, path, permission] of ALL) {
      const rows = list.filter(
        (r) => r.method === method && r.path === path);
      assert.equal(rows.length, 1, `${method} ${path}`);
      assert.equal(rows[0].permission, permission, `${method} ${path}`);
      assert.equal(permission, "tenant.resource.read",
        `${method} ${path}`);
    }
    const summary = app.registry.summary();
    assert.ok(summary.wired.includes("developer"), "developer");
    for (const phantom of ["update-system", "support-forum",
      "design-system", "color-control", "mobile-rules"])
      assert.ok(!summary.wired.includes(phantom), phantom);
    assert.deepEqual(summary.noEntry, []);
    assert.equal(summary.discovered, 49); // no new top-level module
    assert.equal(app.router.size, 3804); // +32 steps 991-1000, +86 steps 966-990, +115 steps 941-965, +120 steps 916-940, +106 steps 891-915, +94 steps 866-890, +98 steps 841-865, +96 steps 816-840, +93 steps 791-815, +69 steps 766-790, +86 steps 741-765, +93 steps 716-740, 2612 + 104
    // The forum's two DELETEs are its own soft-remove;
    // no other DELETE exists in this cycle.
    assert.deepEqual(ALL.filter(([m]) => m === "DELETE")
      .map(([, p]) => p).sort(), [
        "/api/v1/developer/support/answers/:id",
        "/api/v1/developer/support/questions/:id",
      ]);

    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const anon = new Client(base);
    for (const [method, path] of ALL) {
      const concrete = path.replace(/:[A-Za-z]+/g, "x");
      const res = await anon.req(method, concrete,
        { body: method === "GET" ? undefined : {} });
      assert.equal(res.status, 401, `${method} ${path}: ${res.status}`);
    }
    assert.deepEqual(app.services.updateSystemWiring.portsBound,
      { registryPort: false, reviewer: false,
        superAdmin: false, staffGrant: false,
        deliveryLive: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.supportForumWiring.portsBound,
      { moderatorGrantChecker: false, searchIndex: false,
        moderator: false, superAdmin: false,
        staffGrant: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.designSystemWiring.portsBound,
      { materializationPort: false, reviewer: false,
        superAdmin: false, staffGrant: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.colorControlWiring.portsBound,
      { materializationPort: false, reviewer: false,
        superAdmin: false, staffGrant: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.mobileRulesWiring.portsBound,
      { syncPort: false, reviewer: false,
        superAdmin: false, staffGrant: false,
        deviceVerified: false,
        internalAudit: true, auditChain: false });
  } finally { await app.close(); }
});

test("691-715 chain: honest blocked ports, staff denied, member refused", async () => {
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const owner = await makeUser(base, "zeta691owner");
    const tenant = await makeTenant(owner, "zeta691school");
    const student = await makeUser(base, "zeta691student");
    await addMember(owner, tenant, student, "member");

    // Update system: a draft release is declarative
    // with live:false and unknown applied count, self
    // approval refuses (reviewer grant absent), an
    // unknown artifact answers known:false with nulls
    // (registry unbound, never "no update"), claim
    // fields refuse, audit/stats refuse the developer,
    // and a member has no update role.
    let res = await owner.client.post(
      "/api/v1/developer/update-system/releases", {
        releaseId: "aurora-1-1-0", kind: "theme",
        artifactId: "aurora-theme", version: "1.1.0",
        rollbackVersion: "1.0.0",
        changelogBn: "নতুন রঙ ও দ্রুত লোড।",
        changelogEn: "New colours and faster loading.",
        breaking: false, mandatorySecurity: false,
        channel: "stable", contentHash: "a".repeat(64),
        stages: [5, 25, 100],
      });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.state, "draft");
    assert.equal(res.data.data.delivery.state, "declarative_only");
    assert.equal(res.data.data.delivery.live, false);
    assert.equal(res.data.data.delivery.appliedCount, null);
    assert.equal(res.data.portsBound.registryPort, false);
    assert.equal(res.data.portsBound.deliveryLive, false);
    res = await owner.client.post(
      "/api/v1/developer/update-system/releases/aurora-1-1-0/approve",
      { mandatoryConfirmed: true });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/developer/update-system/availability/check", {
        kind: "theme", artifactId: "unknown-theme",
        currentVersion: "1.0.0",
      });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.known, false);
    assert.equal(res.data.data.updateAvailable, null);
    assert.equal(res.data.data.mandatorySecurity, null);
    res = await owner.client.post(
      "/api/v1/developer/update-system/availability/check", {
        kind: "theme", artifactId: "unknown-theme",
        currentVersion: "1.0.0", role: "reviewer",
      });
    assert.equal(res.status, 400, JSON.stringify(res.json));
    assert.equal(res.error.code, "FORBIDDEN_FIELD");
    res = await owner.client.get(
      "/api/v1/admin/developer/update-system/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/developer/update-system/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.get(
      "/api/v1/developer/update-system/releases");
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Support forum: adult-only, and membership age is
    // unknown (never proven adult), so even the tenant
    // owner is refused AGE_RESTRICTED on read, write
    // (an ageBand claim in the body changes nothing)
    // and the moderator surfaces; the moderator grant
    // checker stays honestly unbound in portsBound. A
    // plain member has no forum role at all.
    res = await owner.client.get(
      "/api/v1/developer/support/categories");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    assert.equal(res.error.code, "AGE_RESTRICTED");
    res = await owner.client.post(
      "/api/v1/developer/support/questions", {
        category: "api", visibility: "tenant",
        titleBn: "প্রশ্ন", titleEn: "Question",
        bodyBn: "বিবরণ", bodyEn: "Details",
        ageBand: "adult",
      });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    assert.equal(res.error.code, "AGE_RESTRICTED");
    res = await owner.client.get(
      "/api/v1/admin/developer-support/reports");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    assert.equal(res.error.code, "AGE_RESTRICTED");
    res = await owner.client.get(
      "/api/v1/admin/developer-support/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/developer-support/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.get(
      "/api/v1/developer/support/categories");
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Design system: nothing published answers honest
    // NO_PUBLISHED_VERSION (never a fake resolved
    // theme), version create/review/publish and
    // audit/stats refuse the tenant admin (super-admin/
    // reviewer grants absent), tenant overrides read
    // empty, and a member reads the same honest empty
    // state but cannot write overrides.
    res = await owner.client.get(
      "/api/v1/developer/design-system/resolved");
    assert.equal(res.status, 409, JSON.stringify(res.json));
    assert.equal(res.error.code, "NO_PUBLISHED_VERSION");
    res = await owner.client.post(
      "/api/v1/developer/design-system/versions",
      { version: "1.0.0" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/developer/design-system/versions/1.0.0/review",
      { decision: "approved" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/developer/design-system/versions/1.0.0/publish", {});
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/developer/design-system/tenant-overrides");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.deepEqual(res.data.data.overrides, {});
    assert.equal(res.data.portsBound.materializationPort, false);
    res = await owner.client.get(
      "/api/v1/admin/developer/design-system/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/admin/developer/design-system/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.get(
      "/api/v1/developer/design-system/resolved");
    assert.equal(res.status, 409, JSON.stringify(res.json));
    assert.equal(res.error.code, "NO_PUBLISHED_VERSION");
    res = await student.client.post(
      "/api/v1/developer/design-system/tenant-overrides",
      { overrides: {} });
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Color control: contrast is computed for real
    // (black on white 21:1 passes, light on light
    // fails), a starter palette drafts and submits but
    // self review refuses and publish stays blocked
    // unapproved, brand reads empty with live:false,
    // audit/stats refuse the tenant admin, and a member
    // can check contrast but cannot create palettes.
    res = await owner.client.post(
      "/api/v1/developer/color-control/contrast-check", {
        pairs: [
          { foreground: "#000000", background: "#ffffff" },
          { foreground: "#eeeeee", background: "#ffffff" },
        ],
      });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.results[0].ratio, 21);
    assert.equal(res.data.data.results[0].pass, true);
    assert.equal(res.data.data.results[1].pass, false);
    res = await owner.client.post("/api/v1/developer/color-control", {
      slug: "amar-rong", nameBn: "আমার রং", nameEn: "My Colours",
      descriptionBn: "পরীক্ষার প্যালেট।",
      descriptionEn: "A test palette.",
      visibility: "public",
      modes: structuredClone(starterPalettes()[0].modes),
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/developer/color-control/amar-rong/submit", {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/developer/color-control/amar-rong/review",
      { decision: "approved" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/developer/color-control/amar-rong/publish",
      { acknowledgeColorblindWarnings: true });
    assert.notEqual(res.status, 200, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/developer/color-control/brand");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.slug, null);
    assert.equal(res.data.data.live, false);
    assert.equal(res.data.portsBound.materializationPort, false);
    res = await owner.client.get(
      "/api/v1/developer/color-control/admin/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/developer/color-control/admin/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.post(
      "/api/v1/developer/color-control/contrast-check", {
        pairs: [{ foreground: "#000000", background: "#ffffff" }],
      });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await student.client.post(
      "/api/v1/developer/color-control", {
        slug: "member-rong", nameBn: "রং", nameEn: "Colour",
        visibility: "public",
        modes: structuredClone(starterPalettes()[0].modes),
      });
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Mobile rules: defaults are declarative with
    // deviceVerified false, a profile drafts and
    // submits but self review refuses and publish stays
    // blocked unapproved, a good screen checks
    // compliant yet still deviceVerified false, an
    // offline draft saves value-free and sync answers
    // honest SYNC_UNBOUND with the draft kept,
    // audit/stats refuse the developer, and a member
    // reads defaults but cannot create profiles.
    res = await owner.client.get(
      "/api/v1/developer/mobile-rules/default");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.deviceVerified, false);
    assert.equal(res.data.data.rules.touch.minTargetPx, 44);
    assert.equal(res.data.portsBound.syncPort, false);
    assert.equal(res.data.portsBound.deviceVerified, false);
    res = await owner.client.post(
      "/api/v1/developer/mobile-rules/profiles", {
        slug: "shop-mobile", nameBn: "দোকানের মোবাইল নিয়ম",
        nameEn: "Shop mobile rules",
        rules: structuredClone(DEFAULT_RULES),
      });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/developer/mobile-rules/profiles/shop-mobile/submit", {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/developer/mobile-rules/profiles/shop-mobile/review",
      { decision: "approved" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/developer/mobile-rules/profiles/shop-mobile/publish", {});
    assert.notEqual(res.status, 200, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/developer/mobile-rules/check", {
        screenSlug: "checkout", viewportWidthPx: 360,
        horizontalScroll: false, primaryActionCount: 1,
        formFieldCount: 5, keyboardSafeSubmit: true,
        longTextWrap: true, itemCount: 10, hasPagination: false,
        elements: [
          { id: "pay_btn", kind: "button", primary: true,
            widthPx: 320, heightPx: 52, gapPx: 12,
            labelBn: "টাকা দিন", labelEn: "Pay" },
          { id: "back_link", kind: "link", widthPx: 80,
            heightPx: 44, gapPx: 8,
            labelBn: "পেছনে", labelEn: "Back" },
          { id: "title", kind: "text", fontPx: 16,
            labelBn: "শিরোনাম", labelEn: "Title" },
          { id: "hero", kind: "image", spaceReserved: true,
            labelBn: "ছবি", labelEn: "Image" },
        ],
        assets: { jsKb: 180, cssKb: 40, imageKb: 200,
          totalKb: 600, requests: 25, lcpMs: 2000, clsMilli: 50 },
      });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.compliant, true);
    assert.equal(res.data.data.deviceVerified, false);
    res = await owner.client.post(
      "/api/v1/developer/mobile-rules/drafts", {
        screenSlug: "checkout", fieldNames: ["name", "address"],
        payloadHash: createHash("sha256")
          .update("draft-body").digest("hex"),
        sizeBytes: 2048, encryptedAtRest: true,
      });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const draftId = res.data.data.id;
    res = await owner.client.post(
      `/api/v1/developer/mobile-rules/drafts/${draftId}/sync`, {});
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "SYNC_UNBOUND");
    res = await owner.client.get(
      "/api/v1/developer/mobile-rules/drafts");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 1);
    assert.equal(res.data.data.drafts[0].state, "saved");
    res = await owner.client.get(
      "/api/v1/developer/mobile-rules/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get(
      "/api/v1/developer/mobile-rules/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.get(
      "/api/v1/developer/mobile-rules/default");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await student.client.post(
      "/api/v1/developer/mobile-rules/profiles", {
        slug: "member-mobile", nameBn: "নিয়ম", nameEn: "Rules",
        rules: structuredClone(DEFAULT_RULES),
      });
    assert.equal(res.status, 403, JSON.stringify(res.json));
  } finally { await app.close(); }
});

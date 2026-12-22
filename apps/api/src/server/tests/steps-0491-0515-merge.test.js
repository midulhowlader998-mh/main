/**
 * Steps 491-515 coordinator merge regression: chat core,
 * moderation, report system, search quality, fraud
 * prevention — 77 operations mounted once under
 * chat/community/search/platform, membership and
 * child-safety age band re-read per request, moderator
 * grant absent = denied (no tenant user is a moderator,
 * reviewer, internal service or platform admin), fraud
 * audit bound to the tenant chain, and context/delivery/
 * content-effect/resolver/search-source ports honestly
 * unbound (honest 503 CONTEXT_REQUIRED /
 * CONTENT_PORT_NOT_CONNECTED / TARGET_UNVERIFIABLE /
 * NOT_CONNECTED, counted-empty lists — never fake
 * delivery, hiding, enforcement or search results).
 * Moderation filing mounts under
 * /api/v1/moderation/reports... because the report
 * system owns /api/v1/reports.... Real HTTP over
 * createWiredApp, in-memory; live PostgreSQL
 * migration/RLS is NOT proven here. Customers 0,
 * revenue 0, pilot 0.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import {
  CHAT_CORE_ROUTE_PERMISSIONS,
  MODERATION_ROUTE_PERMISSIONS,
  REPORT_SYSTEM_ROUTE_PERMISSIONS,
  SEARCH_QUALITY_ROUTE_PERMISSIONS,
  FRAUD_PREVENTION_ROUTE_PERMISSIONS,
} from "../wiring-steps-0491-0515.js";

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
  patch(p, b = {}, o) { return this.req("PATCH", p, { body: b, ...o }); }
  delete(p, o) { return this.req("DELETE", p, o); }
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
  ...Object.entries(CHAT_CORE_ROUTE_PERMISSIONS),
  ...Object.entries(MODERATION_ROUTE_PERMISSIONS),
  ...Object.entries(REPORT_SYSTEM_ROUTE_PERMISSIONS),
  ...Object.entries(SEARCH_QUALITY_ROUTE_PERMISSIONS),
  ...Object.entries(FRAUD_PREVENTION_ROUTE_PERMISSIONS),
].map(([key, permission]) => {
  const [method, path] = key.split(" ");
  return [method, path, permission];
});

test("491-515 routes mounted once with exact gates; anonymous refused", async () => {
  assert.equal(Object.keys(CHAT_CORE_ROUTE_PERMISSIONS).length, 22);
  assert.equal(Object.keys(MODERATION_ROUTE_PERMISSIONS).length, 21);
  assert.equal(
    Object.keys(REPORT_SYSTEM_ROUTE_PERMISSIONS).length, 14);
  assert.equal(
    Object.keys(SEARCH_QUALITY_ROUTE_PERMISSIONS).length, 10);
  assert.equal(
    Object.keys(FRAUD_PREVENTION_ROUTE_PERMISSIONS).length, 10);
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
    // Both report surfaces stay intact, exactly once each.
    for (const [method, path] of [
      ["POST", "/api/v1/reports"],
      ["POST", "/api/v1/moderation/reports"],
      ["GET", "/api/v1/community/reports"],
      ["GET", "/api/v1/chat/moderation/reports"],
    ]) {
      const rows = list.filter(
        (r) => r.method === method && r.path === path);
      // community/chat live rows may use other methods; the
      // two new filing rows must exist exactly once.
      if (path.includes("/reports") && method === "POST")
        assert.equal(rows.length, 1, `${method} ${path}`);
    }
    const summary = app.registry.summary();
    for (const name of ["chat", "community", "search", "platform"])
      assert.ok(summary.wired.includes(name), name);
    for (const phantom of ["chat-core", "moderation",
      "report-system", "search-quality", "fraud-prevention",
      "risk"])
      assert.ok(!summary.wired.includes(phantom), phantom);
    assert.deepEqual(summary.noEntry, []);
    assert.equal(summary.discovered, 49); // no new top-level module
    assert.equal(app.router.size, 3804); // +32 steps 991-1000, +86 steps 966-990, +115 steps 941-965, +120 steps 916-940, +106 steps 891-915, +94 steps 866-890, +98 steps 841-865, +96 steps 816-840, +93 steps 791-815, +69 steps 766-790, +86 steps 741-765, +93 steps 716-740, +104 steps 691-715, +76 steps 666-690, +93 steps 641-665, +69 steps 616-640, +81 steps 591-615, +90 steps 566-590, +97 steps 541-565, +89 steps 516-540, 1940 + 77
    const deletes = ALL.filter(([m]) => m === "DELETE")
      .map(([, p]) => p).sort();
    assert.deepEqual(deletes, [
      "/api/v1/admin/search-quality/synonyms/:id",
      "/api/v1/chat-core/blocks/:userId",
      "/api/v1/chat-core/messages/:messageId",
      "/api/v1/chat-core/moderation/mediator-grants",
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
    assert.deepEqual(app.services.chatCoreWiring.portsBound,
      { contextChecker: false, deliveryPort: false,
        notificationPort: false, fileChecker: false,
        moderatorGrant: false, internalAudit: true,
        auditChain: false });
    assert.deepEqual(app.services.moderationWiring.portsBound,
      { contentPort: false, effectPort: false,
        reputationPort: false, notifyPort: false,
        moderatorGrant: false, internalAudit: true,
        auditChain: false });
    assert.deepEqual(app.services.reportSystemWiring.portsBound,
      { targetResolver: false, actionExecutor: false,
        notifier: false, evidenceStore: false,
        reviewerGrant: false, internalAudit: true,
        auditChain: false });
    assert.deepEqual(app.services.searchQualityWiring.portsBound,
      { sourcePort: false, platformAdmin: false,
        internalEvents: true, auditChain: false });
    assert.deepEqual(app.services.fraudPreventionWiring.portsBound,
      { audit: true, internalSurface: false,
        reviewerGrant: false, platformAdmin: false,
        auditChain: true });
  } finally { await app.close(); }
});

test("491-515 chain: honest blocked context/content/resolver/source, moderator denied", async () => {
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const owner = await makeUser(base, "zeta491owner");
    const tenant = await makeTenant(owner, "zeta491school");
    const student = await makeUser(base, "zeta491student");
    await addMember(owner, tenant, student, "member");

    // Chat: counted-empty list/search, creation honest 503
    // without a context port (body moderator/age claims
    // never grant), moderation queue refuses even the owner.
    let res = await student.client.get("/api/v1/chat-core/conversations");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.deepEqual(res.data.data.conversations, []);
    assert.equal(res.data.data.total, 0);
    assert.equal(res.data.portsBound.contextChecker, false);
    assert.equal(res.data.portsBound.deliveryPort, false);
    res = await student.client.get(
      "/api/v1/chat-core/search?q=hello");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.deepEqual(res.data.data,
      { results: [], total: 0, emptyState: "no_results" });
    res = await student.client.post("/api/v1/chat-core/conversations", {
      contextType: "group", contextId: "group-491",
      isModerator: true, ageBand: "adult", tenantId: "spoofed",
    });
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "CONTEXT_REQUIRED");
    res = await owner.client.get(
      "/api/v1/chat-core/moderation/reports");
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Moderation: filing honest 503 without a content port;
    // queue/automated flags refuse tenant users (moderator
    // and system grants absent = denied).
    res = await student.client.post("/api/v1/moderation/reports", {
      contentType: "forum", contentId: "topic-491",
      reason: "spam", detailBn: "অভিযোগের বিবরণ এখানে।",
      detailEn: "Report detail here.",
    });
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "CONTENT_PORT_NOT_CONNECTED");
    res = await owner.client.get("/api/v1/moderation/queue");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/moderation/automated-flags", {
        contentType: "forum", contentId: "topic-491",
        reason: "spam",
      });
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Report system: filing honest 503 without a resolver
    // (child-safety category included — no fake filing),
    // my-reports counted-empty, reviewer queue denied.
    res = await student.client.post("/api/v1/reports", {
      targetType: "course", targetId: "course-491",
      category: "child_safety",
      description: "শিশু নিরাপত্তা নিয়ে অভিযোগের বিবরণ।",
    });
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "TARGET_UNVERIFIABLE");
    res = await student.client.get("/api/v1/reports/mine");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 0);
    assert.deepEqual(res.data.data.reports, []);
    res = await owner.client.get("/api/v1/admin/reports");
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Search quality: counted-empty results/suggestions;
    // reindex honest 503 for the tenant admin (owner),
    // refused for a member; stats denied for a member.
    res = await student.client.get(
      "/api/v1/search-quality/search?q=course");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.total, 0);
    assert.deepEqual(res.data.data.results, []);
    assert.equal(res.data.portsBound.sourcePort, false);
    res = await student.client.get(
      "/api/v1/search-quality/suggest?q=co");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.deepEqual(res.data.data.suggestions, []);
    res = await owner.client.post(
      "/api/v1/admin/search-quality/reindex", {});
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "NOT_CONNECTED");
    res = await student.client.post(
      "/api/v1/admin/search-quality/reindex", {});
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.get(
      "/api/v1/admin/search-quality/stats");
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Fraud: internal evaluation, reviewer queue/rules and
    // rule patching refuse tenant users; subject view is an
    // honest 404 (no record was ever created by claim).
    res = await owner.client.post("/api/v1/internal/risk/evaluate", {
      subjectRef: "subject-491", subjectType: "account",
      actionType: "registration", idempotencyKey: "risk-491",
      signals: [],
    });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    assert.equal(res.error.code, "FORBIDDEN");
    res = await owner.client.get("/api/v1/admin/risk/queue");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.get("/api/v1/admin/risk/rules");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await student.client.get("/api/v1/risk/assessments/risk-1");
    assert.equal(res.status, 404, JSON.stringify(res.json));
    assert.equal(res.error.code, "NOT_FOUND");
  } finally { await app.close(); }
});

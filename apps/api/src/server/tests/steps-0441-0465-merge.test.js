/**
 * Steps 441-465 coordinator merge regression: escrow
 * status, dispute, reputation link, portfolio items,
 * personal project — 96 operations mounted once under
 * freelance/reputation/portfolio, membership re-read per
 * request, no tenant user is ops/mediator/moderator/
 * ingestor, reputation-link audit bound to the tenant
 * chain and slugPort to published creator profiles,
 * portfolio creation carries the recorded creator slug
 * only, personal-project shares check real tenant
 * membership, and escrow contract/provider, dispute
 * contract/escrow/scan, reputation source verification,
 * portfolio file/verified-work and project file scanning
 * ports honestly unbound (honest 503, score null, badge
 * null, attachment unverified_no_port — never fake
 * success, held/paid money or an invented rating). The
 * reputation-link ingest mounts at
 * POST /api/v1/reputation/link/events because the live
 * reputation-core route owns POST /api/v1/reputation/events;
 * portfolio-reports mounts under portfolio-item-reports
 * (OpenAPI operationId collision with portfolio/reports).
 * Real HTTP over createWiredApp, in-memory; live PostgreSQL
 * migration/RLS is NOT proven here. Customers 0, revenue
 * 0, pilot 0.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import {
  ESCROW_STATUS_ROUTE_PERMISSIONS,
  DISPUTE_ROUTE_PERMISSIONS,
  REPUTATION_LINK_ROUTE_PERMISSIONS,
  PORTFOLIO_ITEM_ROUTE_PERMISSIONS,
  PERSONAL_PROJECT_ROUTE_PERMISSIONS,
} from "../wiring-steps-0441-0465.js";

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
  ...Object.entries(ESCROW_STATUS_ROUTE_PERMISSIONS),
  ...Object.entries(DISPUTE_ROUTE_PERMISSIONS),
  ...Object.entries(REPUTATION_LINK_ROUTE_PERMISSIONS),
  ...Object.entries(PORTFOLIO_ITEM_ROUTE_PERMISSIONS),
  ...Object.entries(PERSONAL_PROJECT_ROUTE_PERMISSIONS),
].map(([key, permission]) => {
  const [method, path] = key.split(" ");
  return [method, path, permission];
});

test("441-465 routes mounted once with exact gates; anonymous refused", async () => {
  assert.equal(
    Object.keys(ESCROW_STATUS_ROUTE_PERMISSIONS).length, 20);
  assert.equal(Object.keys(DISPUTE_ROUTE_PERMISSIONS).length, 20);
  assert.equal(
    Object.keys(REPUTATION_LINK_ROUTE_PERMISSIONS).length, 17);
  assert.equal(
    Object.keys(PORTFOLIO_ITEM_ROUTE_PERMISSIONS).length, 19);
  assert.equal(
    Object.keys(PERSONAL_PROJECT_ROUTE_PERMISSIONS).length, 20);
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
    // The live reputation-core ingest route stays intact,
    // exactly once, beside the link ingest.
    const core = list.filter((r) => r.method === "POST" &&
      r.path === "/api/v1/reputation/events");
    assert.equal(core.length, 1);
    assert.equal(core[0].permission, "authenticated");
    const summary = app.registry.summary();
    for (const name of ["freelance", "reputation", "portfolio"])
      assert.ok(summary.wired.includes(name), name);
    for (const phantom of ["escrow-status", "escrow", "dispute",
      "disputes", "reputation-link", "portfolio-items",
      "personal-project", "projects"])
      assert.ok(!summary.wired.includes(phantom), phantom);
    assert.deepEqual(summary.noEntry, []);
    assert.equal(summary.discovered, 49); // no new top-level module
    assert.equal(app.router.size, 3804); // +32 steps 991-1000, +86 steps 966-990, +115 steps 941-965, +120 steps 916-940, +106 steps 891-915, +94 steps 866-890, +98 steps 841-865, +96 steps 816-840, +93 steps 791-815, +69 steps 766-790, +86 steps 741-765, +93 steps 716-740, +104 steps 691-715, +76 steps 666-690, +93 steps 641-665, +69 steps 616-640, +81 steps 591-615, +90 steps 566-590, +97 steps 541-565, +89 steps 516-540, +77 steps 491-515, +87 steps 466-490, 1757 + 96
    const deletes = ALL.filter(([m]) => m === "DELETE")
      .map(([, p]) => p).sort();
    assert.deepEqual(deletes, [
      "/api/v1/me/projects/:id",
      "/api/v1/me/projects/:id/link",
      "/api/v1/me/projects/:id/share/:recipientId",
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
    assert.deepEqual(app.services.escrowStatusWiring.portsBound,
      { contractPort: false, providerPort: false,
        opsSurface: false, internalAudit: true,
        auditChain: false });
    assert.deepEqual(app.services.disputeWiring.portsBound,
      { contractPort: false, escrowPort: false, scanPort: false,
        opsSurface: false, mediatorGrant: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.reputationLinkWiring.portsBound,
      { audit: true, sourcePort: false, slugPort: true,
        moderatorGrant: false, ingestorGrant: false });
    assert.deepEqual(app.services.portfolioItemWiring.portsBound,
      { filePort: false, verifiedWorkPort: false,
        creatorSlug: true, moderatorGrant: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.personalProjectWiring.portsBound,
      { userDirectory: true, fileScanner: false,
        internalAudit: true, auditChain: false });
  } finally { await app.close(); }
});

test("441-465 chain: honest blocked money, real counted rows", async () => {
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const owner = await makeUser(base, "zeta441owner");
    const tenant = await makeTenant(owner, "zeta441school");
    const admin = await makeUser(base, "zeta441admin");
    await addMember(owner, tenant, admin, "admin");
    const staff = await makeUser(base, "zeta441staff");
    await addMember(owner, tenant, staff, "manager");
    const student = await makeUser(base, "zeta441student");
    await addMember(owner, tenant, student, "member");

    // Escrow: counted-empty list, fake held claim refused,
    // creation honest 503 without a contract port, ops
    // overview refuses even the owner, unknown id 404 —
    // nothing is ever held or released.
    let res = await staff.client.get("/api/v1/escrow");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.deepEqual(res.data.data, []);
    assert.equal(res.data.portsBound.providerPort, false);
    res = await staff.client.post("/api/v1/escrow",
      { contractId: "contract-441", held: true });
    assert.equal(res.status, 422, JSON.stringify(res.json));
    res = await staff.client.post("/api/v1/escrow",
      { contractId: "contract-441" });
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "CONTRACT_UNAVAILABLE");
    res = await owner.client.get("/api/v1/escrow/ops/overview");
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await staff.client.get("/api/v1/escrow/nope-441");
    assert.equal(res.status, 404, JSON.stringify(res.json));

    // Dispute: counted-empty list, opening honest 503
    // without a contract port, unknown id 404 (existence
    // hidden, decider assignment included).
    res = await staff.client.get("/api/v1/disputes");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.deepEqual(res.data.data, []);
    assert.equal(res.data.portsBound.escrowPort, false);
    assert.equal(res.data.portsBound.scanPort, false);
    res = await staff.client.post("/api/v1/disputes", {
      contractId: "contract-441", reasonCode: "non_delivery",
      statementBn: "কাজ সরবরাহ হয়নি।",
      idempotencyKey: "dispute-441-a",
    });
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "CONTRACT_PORT_UNAVAILABLE");
    res = await staff.client.get("/api/v1/disputes/nope-441");
    assert.equal(res.status, 404, JSON.stringify(res.json));
    res = await admin.client.post(
      "/api/v1/disputes/nope-441/assign-decider",
      { deciderId: admin.id, conflictFree: true });
    assert.equal(res.status, 404, JSON.stringify(res.json));

    // Creator profile first: the recorded slug drives both
    // the reputation public summary and portfolio creation.
    res = await staff.client.patch("/api/v1/me/creator-profile", {
      slug: "zeta441-creator",
      displayNameBn: "রফিক হাসান", displayNameEn: "Rafiq Hasan",
      headlineBn: "নকশাকার", headlineEn: "Designer",
      bioBn: "দশ বছর ধরে নকশা করি।",
      bioEn: "Designing for years.",
      skills: [{ bn: "লোগো", en: "Logo" }],
      languages: ["bn", "en"],
    });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await student.client.get(
      "/api/v1/creators/zeta441-creator/reputation");
    assert.equal(res.status, 404, JSON.stringify(res.json));
    res = await staff.client.post(
      "/api/v1/me/creator-profile/publish", {});
    assert.equal(res.status, 200, JSON.stringify(res.json));

    // Reputation link: published slug resolves through the
    // real profile store, counted events are 0 so score is
    // null / state new, unknown slug 404, fake score refused
    // loudly, ingestion and formula switch refuse tenant
    // users, own detail counted-empty.
    res = await student.client.get(
      "/api/v1/creators/zeta441-creator/reputation");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.slug, "zeta441-creator");
    assert.equal(res.data.data.state, "new");
    assert.equal(res.data.data.score, null);
    assert.equal(res.data.data.eventCount, 0);
    assert.equal(res.data.portsBound.slugPort, true);
    assert.equal(res.data.portsBound.sourcePort, false);
    res = await student.client.get(
      "/api/v1/creators/nope-441/reputation");
    assert.equal(res.status, 404, JSON.stringify(res.json));
    res = await staff.client.post("/api/v1/reputation/link/events", {
      sourceType: "work_completed", sourceRef: "work-441",
      idempotencyKey: "rep-441-a", score: 99,
    });
    assert.equal(res.status, 422, JSON.stringify(res.json));
    res = await staff.client.post("/api/v1/reputation/link/events", {
      sourceType: "work_completed", sourceRef: "work-441",
      idempotencyKey: "rep-441-a",
    });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await admin.client.req("PUT", "/api/v1/reputation/formula",
      { body: { formulaVersion: "v2",
        reason: "tenant admin is not reputation ops" } });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await staff.client.get("/api/v1/reputation/me");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.state, "new");
    assert.equal(res.data.data.score, null);
    assert.deepEqual(res.data.data.events, []);
    res = await admin.client.get("/api/v1/reputation/flagged");
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Portfolio: no recorded slug is an honest 409, a
    // body-claimed slug is overwritten by the recorded one,
    // verified-work and media ports honest 503, badge null,
    // publish lands in the public list under the real slug.
    const itemBody = {
      titleBn: "লোগো নকশা", titleEn: "Logo design",
      descriptionBn: "একটি ব্র্যান্ডের লোগো।",
      descriptionEn: "Logo for a brand.",
      roleBn: "প্রধান নকশাকার", roleEn: "Lead designer",
      category: "design", skills: ["Logo"],
      rightsDeclaration: { basis: "own_work",
        declarationAccepted: true },
    };
    res = await student.client.post("/api/v1/me/portfolio", itemBody);
    assert.equal(res.status, 409, JSON.stringify(res.json));
    assert.equal(res.error.code, "CREATOR_PROFILE_REQUIRED");
    res = await staff.client.post("/api/v1/me/portfolio", {
      ...itemBody, creatorSlug: "someone-else",
      source: "platform_completed", completedWorkRef: "work-441",
    });
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "VERIFIED_WORK_UNAVAILABLE");
    res = await staff.client.post("/api/v1/me/portfolio",
      { ...itemBody, creatorSlug: "someone-else" });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const item = res.data.data.item;
    assert.equal(item.creatorSlug, "zeta441-creator");
    assert.equal(item.status, "draft");
    assert.equal(item.badge, null);
    assert.equal(res.data.portsBound.verifiedWorkPort, false);
    res = await student.client.get(
      "/api/v1/creators/zeta441-creator/portfolio");
    assert.equal(res.data.data.list.empty, true);
    res = await staff.client.post(
      `/api/v1/portfolio-items/${item.itemId}/publish`, {});
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.item.status, "published");
    res = await student.client.get(
      "/api/v1/creators/zeta441-creator/portfolio");
    assert.equal(res.data.data.list.items.length, 1);
    assert.equal(res.data.data.list.items[0].badge, null);
    res = await staff.client.post(
      `/api/v1/portfolio-items/${item.itemId}/media`,
      { fileRef: "file-441", altBn: "লোগো" });
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "FILE_PORT_UNAVAILABLE");
    res = await admin.client.post(
      `/api/v1/portfolio-items/${item.itemId}/moderation/restore`,
      {});
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Personal project: private by default, progress counted
    // from real tasks, attachment unverified without a
    // scanner, share only to a recorded tenant member,
    // outsider 404, link access view-only.
    res = await staff.client.post("/api/v1/me/projects", {
      titleBn: "শেখার প্রজেক্ট", titleEn: "Learning project",
      goalBn: "লক্ষ্য",
    });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const project = res.data.data;
    assert.equal(project.visibility, "private");
    assert.deepEqual(project.progress,
      { completed: 0, total: 0, percent: 0 });
    assert.equal(res.data.portsBound.fileScanner, false);
    assert.equal(res.data.portsBound.userDirectory, true);
    res = await staff.client.post(
      `/api/v1/me/projects/${project.id}/tasks`,
      { titleBn: "প্রথম কাজ" });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.deepEqual(res.data.data.progress,
      { completed: 0, total: 1, percent: 0 });
    res = await staff.client.post(
      `/api/v1/me/projects/${project.id}/attachments`, {
        fileRef: "file-ref-441", fileName: "note.txt",
        mimeType: "text/plain", sizeBytes: 128,
      });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.scanStatus, "unverified_no_port");
    assert.equal(res.data.data.downloadAllowed, false);
    res = await admin.client.get(`/api/v1/me/projects/${project.id}`);
    assert.equal(res.status, 404, JSON.stringify(res.json));
    res = await staff.client.post(
      `/api/v1/me/projects/${project.id}/share`, {
        recipientId: "ghost-441", permission: "view",
        explicitShare: true,
      });
    assert.equal(res.status, 404, JSON.stringify(res.json));
    res = await staff.client.post(
      `/api/v1/me/projects/${project.id}/share`, {
        recipientId: student.id, permission: "view",
        explicitShare: true,
      });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.visibility, "shared");
    res = await student.client.get(
      `/api/v1/me/projects/${project.id}`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.role, "viewer");
    res = await staff.client.post(
      `/api/v1/me/projects/${project.id}/link`,
      { explicitShare: true });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const token = res.data.data.token;
    assert.ok(typeof token === "string" && token.length > 0);
    res = await student.client.post(
      "/api/v1/me/projects/shared-link/access", { token });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.role, "link_viewer");
    assert.equal(res.data.data.ownerId, null);
  } finally { await app.close(); }
});

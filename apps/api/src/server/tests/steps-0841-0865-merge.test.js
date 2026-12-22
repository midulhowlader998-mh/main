/**
 * Steps 841-865 coordinator merge regression: data
 * import, document merge, document reconciliation,
 * content type, field builder, taxonomy — 98
 * operations mounted once under platform, membership
 * and child-safety age band/class re-read per request
 * (unknown age is never proven adult), staff grant
 * never bound or minted from a self-claimed identity
 * = denied (no tenant user is an ops_observer,
 * super_admin, doc_keeper or qa; import/merge audit
 * and stats, reconciliation verify/reconcile/block/
 * revoke and audit/stats, field-builder and taxonomy
 * audit/stats all refuse tenant users, content type
 * refuses staff roles outright), no audit sink port
 * exists in these modules (internal append-only
 * audit, auditChain false), and source/storage,
 * data/render/storage, truth, publish/entitlement,
 * owner-registry/file-validation and content/index
 * ports honestly unbound (import pending with
 * nothing written, merge pending with download
 * honest 503, claims unknown/unverified with nothing
 * reconciled, entries publish_pending with restricted
 * values withheld, fields draft with publish honest
 * 503, assignments and index unknown never
 * confirmed). Six modules, not five: document-merge
 * is the extra built from a misread instruction,
 * document-reconciliation is the chunk scope; both
 * merge. Content-type DIGITAL_ONLY barrier removed
 * before merge (Midul, 2026-12-21: he sells no
 * physical goods himself, platform sellers can;
 * e-commerce physical + digital) — a physical_product
 * type is created over HTTP below, social-feed posts
 * stay out of current scope, child-safety rules
 * unchanged, and a type definition enables no
 * checkout/fulfilment. Exact, parameter-pattern and
 * literal/parameter overlap collisions against the
 * live surface and inside the new surface were
 * counted zero, so no family needed a prefix. Every
 * assertion runs over real HTTP through
 * createWiredApp, in-memory. Live PostgreSQL
 * migration/RLS is NOT proven here. Customers 0,
 * revenue 0, pilot 0.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createWiredApp } from "../wiring.js";
import {
  DATA_IMPORT_ROUTE_PERMISSIONS,
  DOCUMENT_MERGE_ROUTE_PERMISSIONS,
  DOCUMENT_RECONCILIATION_ROUTE_PERMISSIONS,
  CONTENT_TYPE_ROUTE_PERMISSIONS,
  FIELD_BUILDER_ROUTE_PERMISSIONS,
  TAXONOMY_ROUTE_PERMISSIONS,
} from "../wiring-steps-0841-0865.js";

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
  ...Object.entries(DATA_IMPORT_ROUTE_PERMISSIONS),
  ...Object.entries(DOCUMENT_MERGE_ROUTE_PERMISSIONS),
  ...Object.entries(DOCUMENT_RECONCILIATION_ROUTE_PERMISSIONS),
  ...Object.entries(CONTENT_TYPE_ROUTE_PERMISSIONS),
  ...Object.entries(FIELD_BUILDER_ROUTE_PERMISSIONS),
  ...Object.entries(TAXONOMY_ROUTE_PERMISSIONS),
].map(([key, permission]) => {
  const [method, path] = key.split(" ");
  return [method, path, permission];
});

test("841-865 routes mounted once with exact gates; anonymous refused", async () => {
  assert.equal(
    Object.keys(DATA_IMPORT_ROUTE_PERMISSIONS).length, 14);
  assert.equal(
    Object.keys(DOCUMENT_MERGE_ROUTE_PERMISSIONS).length, 14);
  assert.equal(Object.keys(
    DOCUMENT_RECONCILIATION_ROUTE_PERMISSIONS).length, 18);
  assert.equal(
    Object.keys(CONTENT_TYPE_ROUTE_PERMISSIONS).length, 19);
  assert.equal(
    Object.keys(FIELD_BUILDER_ROUTE_PERMISSIONS).length, 12);
  assert.equal(
    Object.keys(TAXONOMY_ROUTE_PERMISSIONS).length, 21);
  assert.equal(new Set(ALL.map(([m, p]) => `${m} ${p}`)).size, 98);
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
    assert.ok(summary.wired.includes("platform"), "platform");
    for (const phantom of ["data-import", "document-merge",
      "document-reconciliation", "content-type",
      "field-builder", "taxonomy"])
      assert.ok(!summary.wired.includes(phantom), phantom);
    assert.deepEqual(summary.noEntry, []);
    assert.equal(summary.discovered, 49); // no new top-level module
    assert.equal(app.router.size, 3804); // +32 steps 991-1000, +86 steps 966-990, +115 steps 941-965, +120 steps 916-940, +106 steps 891-915, 3251 + 94 steps 866-890 (3153 + 98 steps 841-865)
    assert.deepEqual(ALL.filter(([m]) => m === "DELETE"), [
      ["DELETE",
        "/api/v1/platform/data-import/jobs/:importId",
        "tenant.resource.read"],
      ["DELETE",
        "/api/v1/platform/document-merge/jobs/:jobId",
        "tenant.resource.read"],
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
    assert.deepEqual(app.services.dataImportWiring.portsBound,
      { sourcePort: false, storagePort: false,
        opsObserver: false, superAdmin: false,
        staffGrant: false, internalAudit: true,
        auditChain: false });
    assert.deepEqual(app.services.documentMergeWiring.portsBound,
      { dataPort: false, renderPort: false,
        storagePort: false, opsObserver: false,
        superAdmin: false, staffGrant: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(
      app.services.documentReconciliationWiring.portsBound,
      { truthPort: false, docKeeper: false, qa: false,
        superAdmin: false, staffGrant: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.contentTypeWiring.portsBound,
      { publishPort: false, entitlementPort: false,
        staffGrant: false, internalAudit: true,
        auditChain: false });
    assert.deepEqual(app.services.fieldBuilderWiring.portsBound,
      { ownerRegistryPort: false, fileValidationPort: false,
        superAdmin: false, staffGrant: false,
        internalAudit: true, auditChain: false });
    assert.deepEqual(app.services.taxonomyWiring.portsBound,
      { contentPort: false, indexPort: false,
        superAdmin: false, staffGrant: false,
        internalAudit: true, auditChain: false });
  } finally { await app.close(); }
});

test("841-865 chain: honest blocked ports, staff denied, physical type allowed", async () => {
  const app = await createWiredApp(
    { loadModuleCode: false, rateLimit: false });
  try {
    const { port } = await app.start(0);
    const base = `http://127.0.0.1:${port}`;
    const owner = await makeUser(base, "zeta841owner");
    const tenant = await makeTenant(owner, "zeta841school");
    const student = await makeUser(base, "zeta841student");
    await addMember(owner, tenant, student, "member");
    const admin2 = await makeUser(base, "zeta841admin");
    await addMember(owner, tenant, admin2, "admin");

    // Data import: a member creates a personal import
    // (pending, source unbound, nothing read or
    // written), stage stays pending, commit refuses,
    // the tenant admin cannot read the member job,
    // audit/stats refuse (no ops-observer grant), a
    // role claim refuses, DELETE revokes honestly.
    let res = await student.client.post(
      "/api/v1/platform/data-import/jobs", {
        subjectType: "personal", targetScope: "contacts",
        format: "csv", fileName: "contacts.csv",
        duplicatePolicy: "skip_duplicates",
        mapping: { id: "externalId", name: "name",
          email: "email" },
        clientRequestKey: "req-1" });
    assert.equal(res.status, 202, JSON.stringify(res.json));
    const importId = res.data.data.importId;
    assert.equal(res.data.data.status, "pending");
    assert.equal(res.data.data.pendingReason, "source_unbound");
    assert.equal(res.data.data.writtenRows, null);
    assert.equal(res.data.portsBound.sourcePort, false);
    assert.equal(res.data.portsBound.staffGrant, false);
    res = await student.client.post(
      `/api/v1/platform/data-import/jobs/${importId}/stage`, {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "pending");
    assert.equal(res.data.data.totalRows, null);
    res = await student.client.post(
      `/api/v1/platform/data-import/jobs/${importId}/commit`, {});
    assert.equal(res.status, 409, JSON.stringify(res.json));
    res = await owner.client.get(
      `/api/v1/platform/data-import/jobs/${importId}`);
    assert.equal(res.status, 404, JSON.stringify(res.json));
    for (const p of ["audit", "stats"]) {
      res = await owner.client.get(
        `/api/v1/admin/platform/data-import/${p}`);
      assert.equal(res.status, 403, `${p}: ${JSON.stringify(res.json)}`);
    }
    res = await student.client.post(
      "/api/v1/platform/data-import/jobs",
      { subjectType: "personal", targetScope: "contacts",
        format: "csv", fileName: "x.csv",
        duplicatePolicy: "skip_duplicates",
        mapping: { id: "externalId", name: "name" },
        clientRequestKey: "req-2", role: "ops_observer" });
    assert.equal(res.status, 400, JSON.stringify(res.json));
    assert.equal(res.error.code, "FORBIDDEN_FIELD");
    res = await student.client.delete(
      `/api/v1/platform/data-import/jobs/${importId}`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "revoked");

    // Document merge (the extra): a member creates a
    // template and a merge job (pending, data/render/
    // storage unbound), process stays pending,
    // download is honest 503, audit/stats refuse,
    // DELETE revokes with no document claimed.
    res = await student.client.post(
      "/api/v1/platform/document-merge/templates", {
        name: "সনদ", subjectType: "personal",
        body: "প্রিয় {{name}}, আপনার কোর্স {{course}} শেষ হয়েছে।" });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    const templateId = res.data.data.templateId;
    res = await student.client.post(
      "/api/v1/platform/document-merge/jobs", {
        templateId, subjectType: "personal", format: "txt",
        clientRequestKey: "req-1" });
    assert.equal(res.status, 202, JSON.stringify(res.json));
    const mergeJobId = res.data.data.jobId;
    assert.equal(res.data.data.status, "pending");
    assert.equal(res.data.data.pendingReason,
      "data_and_render_and_storage_unbound");
    assert.equal(res.data.data.downloadAvailable, false);
    assert.equal(res.data.portsBound.renderPort, false);
    res = await student.client.post(
      `/api/v1/platform/document-merge/jobs/${mergeJobId}/process`,
      {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "pending");
    assert.equal(res.data.data.recordCount, null);
    res = await student.client.get(
      `/api/v1/platform/document-merge/jobs/${mergeJobId}/download`);
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "DOCUMENT_NOT_READY");
    for (const p of ["audit", "stats"]) {
      res = await owner.client.get(
        `/api/v1/admin/platform/document-merge/${p}`);
      assert.equal(res.status, 403, `${p}: ${JSON.stringify(res.json)}`);
    }
    res = await student.client.delete(
      `/api/v1/platform/document-merge/jobs/${mergeJobId}`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "revoked");
    assert.equal(res.data.data.downloadAvailable, false);

    // Document reconciliation (the chunk scope): a
    // member cannot register a doc, the tenant admin
    // can and adds a claim (unverified); verify,
    // verify-all, reconcile, block, revoke and
    // audit/stats refuse (no doc-keeper/qa grant,
    // truth port unbound), the report stays
    // unreconciled with the claim unverified.
    const docBody = { docKey: "api-guide",
      titleBn: "এপিআই নির্দেশিকা", titleEn: "API guide",
      moduleRef: "platform/orders",
      sourceRef: "docs/api-guide.md", docVersion: "v3" };
    res = await student.client.post(
      "/api/v1/platform/document-reconciliation/docs", docBody);
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/document-reconciliation/docs", docBody);
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.reconciled, false);
    assert.equal(res.data.portsBound.truthPort, false);
    res = await owner.client.post(
      "/api/v1/platform/document-reconciliation/docs/api-guide/claims",
      { claimKey: "create-order", kind: "api_route",
        statementBn: "নথি বলছে পথটি আছে",
        statementEn: "Doc says the route exists",
        expectedRef: "POST:/api/orders",
        sourceLocation: "section-2" });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.claim.status, "unverified");
    const claimId = res.data.data.claim.claimId;
    for (const [path, body] of [
      [`claims/${claimId}/verify`, {}],
      ["verify-all", {}], ["reconcile", {}],
      ["block", { reason: "আটকানো" }], ["revoke", {}],
    ]) {
      res = await owner.client.post(
        `/api/v1/platform/document-reconciliation/docs/api-guide/${path}`,
        body);
      assert.equal(res.status, 403,
        `${path}: ${JSON.stringify(res.json)}`);
    }
    res = await student.client.get(
      "/api/v1/platform/document-reconciliation/docs/api-guide/report");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.reconciled, false);
    assert.equal(res.data.data.truthPortBound, false);
    assert.equal(res.data.data.counts.unverified, 1);
    assert.equal(res.data.data.counts.matched, 0);
    for (const p of ["audit", "stats"]) {
      res = await owner.client.get(
        `/api/v1/admin/platform/document-reconciliation/${p}`);
      assert.equal(res.status, 403, `${p}: ${JSON.stringify(res.json)}`);
    }

    // Content type: a member cannot define a type;
    // the tenant admin defines a physical_product
    // type (2026-12-21 correction — platform sellers
    // may sell physical goods; a type definition
    // enables no checkout), activates it, writes and
    // submits an entry; self-publish refuses, a
    // second admin's publish stays publish_pending
    // (publish port unbound, never public), the
    // member cannot read it, a social_post type
    // refuses as out of scope, and a child_directed
    // physical type still obeys child-safety.
    const physicalDef = {
      typeKey: "physical-product", titleBn: "শারীরিক পণ্য",
      titleEn: "Physical product",
      descriptionBn: "বিক্রেতার শারীরিক পণ্যের ধরন",
      descriptionEn: "Seller physical product type",
      purpose: "physical_product", audienceClass: "general",
      accessClass: "public",
      fields: [
        { key: "headline", labelBn: "শিরোনাম",
          labelEn: "Headline", type: "short_text",
          required: true },
        { key: "price_note", labelBn: "দামের নোট",
          labelEn: "Price note", type: "short_text",
          required: false }] };
    res = await student.client.post(
      "/api/v1/platform/content-type/types", physicalDef);
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/content-type/types", physicalDef);
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.purpose, "physical_product");
    assert.equal(res.data.data.status, "draft");
    assert.equal(res.data.portsBound.publishPort, false);
    res = await owner.client.post(
      "/api/v1/platform/content-type/types/physical-product/activate",
      {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "active");
    res = await owner.client.post(
      "/api/v1/platform/content-type/types/physical-product/entries",
      { entryKey: "item-one", values: { headline: "বই" } });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/content-type/types/physical-product/entries/item-one/submit",
      {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/content-type/types/physical-product/entries/item-one/publish",
      {});
    assert.equal(res.status, 403, JSON.stringify(res.json));
    assert.equal(res.error.code, "SELF_PUBLISH");
    res = await admin2.client.post(
      "/api/v1/platform/content-type/types/physical-product/entries/item-one/publish",
      {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "publish_pending");
    assert.equal(res.data.data.publicationStatus,
      "pending_port_unbound");
    assert.equal(res.data.data.publicVisible, false);
    assert.equal(res.data.data.publishedLive, false);
    res = await student.client.get(
      "/api/v1/platform/content-type/types/physical-product/entries/item-one");
    assert.equal(res.status, 404, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/content-type/types",
      { ...physicalDef, typeKey: "social-post",
        titleBn: "সামাজিক পোস্ট", titleEn: "Social post",
        purpose: "social_post" });
    assert.equal(res.status, 422, JSON.stringify(res.json));
    assert.equal(res.error.code, "PURPOSE_NOT_IN_SCOPE");
    res = await owner.client.post(
      "/api/v1/platform/content-type/types",
      { ...physicalDef, typeKey: "kids-product",
        titleBn: "শিশু পণ্য", titleEn: "Kids product",
        audienceClass: "child_directed" });
    assert.equal(res.status, 422, JSON.stringify(res.json));
    assert.equal(res.error.code, "CHILD_SAFETY");
    res = await student.client.get(
      "/api/v1/platform/content-type/audit");
    assert.equal(res.status, 403, JSON.stringify(res.json));

    // Field builder: a member cannot create a field;
    // the tenant admin creates one (draft), publish
    // is honest 503 (owner port unbound, stays
    // draft), the member cannot see the draft,
    // audit/stats refuse (no super-admin grant).
    const fieldDef = { ownerKey: "profile-form",
      fieldKey: "full_name", type: "text",
      labelBn: "পুরো নাম", labelEn: "Full name",
      required: true,
      validation: { minLength: 2, maxLength: 80 } };
    res = await student.client.post(
      "/api/v1/platform/field-builder/fields", fieldDef);
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/field-builder/fields", fieldDef);
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "draft");
    assert.equal(res.data.portsBound.ownerRegistryPort, false);
    res = await owner.client.post(
      "/api/v1/platform/field-builder/fields/profile-form/full_name/publish",
      {});
    assert.equal(res.status, 503, JSON.stringify(res.json));
    assert.equal(res.error.code, "OWNER_PORT_UNBOUND");
    res = await owner.client.get(
      "/api/v1/platform/field-builder/fields/profile-form/full_name");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.status, "draft");
    res = await student.client.get(
      "/api/v1/platform/field-builder/fields/profile-form/full_name");
    assert.equal(res.status, 404, JSON.stringify(res.json));
    for (const p of ["audit", "stats"]) {
      res = await owner.client.get(
        `/api/v1/admin/platform/field-builder/${p}`);
      assert.equal(res.status, 403, `${p}: ${JSON.stringify(res.json)}`);
    }

    // Taxonomy: a viewer (member) cannot create a
    // taxonomy; the tenant admin creates one and a
    // term, assignment stays unknown (content port
    // unbound, never confirmed), reindex stays
    // unknown, the viewer reads the active taxonomy
    // but not the unknown entry, audit/stats refuse.
    res = await student.client.post(
      "/api/v1/platform/taxonomy/taxonomies",
      { key: "subjects", kind: "hierarchical",
        nameBn: "বিষয়", nameEn: "Subjects" });
    assert.equal(res.status, 403, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/taxonomy/taxonomies",
      { key: "subjects", kind: "hierarchical",
        nameBn: "বিষয়", nameEn: "Subjects" });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.indexState, "unknown");
    assert.equal(res.data.portsBound.contentPort, false);
    res = await owner.client.post(
      "/api/v1/platform/taxonomy/taxonomies/subjects/terms",
      { slug: "science", nameBn: "বিজ্ঞান", nameEn: "Science" });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    res = await owner.client.post(
      "/api/v1/platform/taxonomy/taxonomies/subjects/terms/science/assign",
      { entryRef: "entry-pub" });
    assert.equal(res.status, 201, JSON.stringify(res.json));
    assert.equal(res.data.data.state, "unknown");
    assert.equal(res.data.data.reason, "port_unbound");
    assert.equal(res.data.data.confirmedEntryCount, 0);
    res = await owner.client.post(
      "/api/v1/platform/taxonomy/taxonomies/subjects/reindex", {});
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.indexState, "unknown");
    assert.equal(res.data.data.indexReason, "port_unbound");
    res = await student.client.get(
      "/api/v1/platform/taxonomy/taxonomies/subjects");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.data.data.termCount, 1);
    res = await student.client.get(
      "/api/v1/platform/taxonomy/taxonomies/subjects/terms/science/entries");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.deepEqual(res.data.data.entries, []);
    for (const p of ["audit", "stats"]) {
      res = await owner.client.get(
        `/api/v1/admin/platform/taxonomy/${p}`);
      assert.equal(res.status, 403, `${p}: ${JSON.stringify(res.json)}`);
    }
  } finally { await app.close(); }
});

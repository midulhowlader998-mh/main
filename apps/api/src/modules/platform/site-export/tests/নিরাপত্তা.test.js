import { test } from "node:test";
import assert from "node:assert/strict";
import { SiteExportService } from "../service.js";
import { createSiteExportRoutes } from "../routes.js";

const owner = { tenantId: "t1", actorId: "u1", role: "site_owner" };
const other = { tenantId: "t2", actorId: "u2", role: "site_owner" };
const staffNoGrant = { tenantId: "t1", actorId: "s1", role: "super_admin" };
const staff = { tenantId: "t1", actorId: "s1", role: "super_admin",
  staffGrant: true };
const reviewer = { tenantId: "t1", actorId: "s2",
  role: "security_reviewer", staffGrant: true };
const sites = {
  "shop-1": { tenantId: "t1", siteId: "shop-1", siteKind: "restaurant" },
  "shop-2": { tenantId: "t2", siteId: "shop-2", siteKind: "real_estate" },
};
function make(opts = {}) {
  const store = new Map();
  return new SiteExportService({
    sitePort: async ({ siteId }) => sites[siteId] ?? null,
    collectorPort: async ({ tenantId, siteId }) => ({ items: [
      { kind: "listing", ref: "l1", tenantId, siteId,
        fields: { title: "তালিকা", guestPhone: "01700000000" } }] }),
    storagePort: {
      put: async ({ exportId, content }) => { store.set(exportId, content);
        return { storageRef: `r-${exportId}`,
          sizeBytes: Buffer.byteLength(content, "utf8") }; },
      get: async ({ exportId }) => ({ content: store.get(exportId) }),
      delete: async () => ({ deleted: true }),
    },
    ...opts,
  });
}
const code = async (p) => { try { await p; return null; }
  catch (e) { return e.code; } };
async function readyBoth(svc) {
  const a = await svc.requestExport(owner, "shop-1",
    { clientRequestKey: "sec-a" });
  await svc.processExport(owner, "shop-1", a.exportId);
  const b = await svc.requestExport(other, "shop-2",
    { clientRequestKey: "sec-b" });
  await svc.processExport(other, "shop-2", b.exportId);
  return { a, b };
}
test("staffGrant ছাড়া কর্মী-ভূমিকা denied", async () => {
  const svc = make();
  assert.throws(() => svc.auditTrail(staffNoGrant),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => svc.stats(staffNoGrant),
    (e) => e.code === "FORBIDDEN");
  assert.equal(await code(svc.revokeExport(staffNoGrant, "shop-1", "x",
    { reason: "কারণ লেখা" })), "FORBIDDEN");
});
test("অডিট শুধু নিজ ভাড়াটের সারি — cross-tenant leak নেই", async () => {
  const svc = make();
  const { a, b } = await readyBoth(svc);
  const audit = svc.auditTrail(staff);
  assert.ok(audit.count > 0);
  assert.ok(audit.rows.every((r) => r.tenantId === "t1"));
  assert.ok(!audit.rows.some((r) => r.targetId === b.exportId));
  assert.ok(audit.rows.some((r) => r.targetId === a.exportId));
  assert.equal(audit.auditChain, false);
});
test("stats শুধু নিজ ভাড়াটের হিসাব", async () => {
  const svc = make();
  await readyBoth(svc);
  const s = svc.stats(reviewer);
  assert.equal(s.tenantId, "t1");
  assert.equal(s.total, 1);
  assert.equal(s.byStatus.ready, 1);
});
test("কর্মী রপ্তানি চাইতে বা নামাতে পারেন না", async () => {
  const svc = make();
  const { a } = await readyBoth(svc);
  assert.equal(await code(svc.requestExport(staff, "shop-1",
    { clientRequestKey: "sec-staff" })), "FORBIDDEN");
  assert.equal(await code(svc.downloadExport(staff, "shop-1", a.exportId)),
    "FORBIDDEN");
  assert.equal(await code(svc.getExport(reviewer, "shop-1", a.exportId)),
    "FORBIDDEN");
});
test("super_admin নিজ ভাড়াটে প্রত্যাহার পারেন, অন্যেরটা NOT_FOUND", async () => {
  const svc = make();
  const { a, b } = await readyBoth(svc);
  assert.equal(await code(svc.revokeExport(staff, "shop-2", b.exportId,
    { reason: "নিরাপত্তা কারণ" })), "NOT_FOUND");
  const rv = await svc.revokeExport(staff, "shop-1", a.exportId,
    { reason: "নিরাপত্তা কারণ" });
  assert.equal(rv.status, "revoked");
});
test("কিল-সুইচে নতুন রপ্তানি ও নামানো বন্ধ, প্রত্যাহার চলে", async () => {
  let frozen = false;
  const svc = make({ killSwitch: () => frozen });
  const a = await svc.requestExport(owner, "shop-1",
    { clientRequestKey: "sec-kill" });
  await svc.processExport(owner, "shop-1", a.exportId);
  frozen = true;
  assert.equal(await code(svc.requestExport(owner, "shop-1",
    { clientRequestKey: "sec-kill2" })), "MODULE_DISABLED");
  assert.equal(await code(svc.downloadExport(owner, "shop-1", a.exportId)),
    "MODULE_DISABLED");
  const rv = await svc.revokeExport(owner, "shop-1", a.exportId,
    { reason: "বন্ধ অবস্থায় প্রত্যাহার" });
  assert.equal(rv.status, "revoked");
});
test("দেহ থেকে ভূমিকা/staffGrant বসানো যায় না", async () => {
  const svc = make();
  const handle = createSiteExportRoutes(svc);
  const res = await handle({ method: "POST",
    path: "/api/platform/site-export/sites/shop-1/exports",
    actor: { tenantId: "t1", actorId: "u9", role: "guest" },
    body: { clientRequestKey: "sec-body", role: "site_owner",
      staffGrant: true } });
  assert.equal(res.status, 403);
  const audit = await handle({ method: "GET",
    path: "/api/admin/platform/site-export/audit",
    actor: staffNoGrant });
  assert.equal(audit.status, 403);
  assert.ok(audit.body.error.messages.bn.length > 3);
  assert.ok(audit.body.error.messages.en.length > 3);
});
test("অন্যের ব্যক্তিগত ফোন প্যাকেজে ঢাকা থাকে", async () => {
  const svc = make();
  const { a } = await readyBoth(svc);
  const dl = await svc.downloadExport(owner, "shop-1", a.exportId);
  const got = await svc.redeemDownload(owner, "shop-1", a.exportId,
    { token: dl.downloadToken });
  assert.ok(!got.content.includes("01700000000"));
});
test("সক্রিয় রপ্তানির সীমা কার্যকর", async () => {
  const svc = make({ maxActivePerSite: 1 });
  await svc.requestExport(owner, "shop-1", { clientRequestKey: "lim-1" });
  assert.equal(await code(svc.requestExport(owner, "shop-1",
    { clientRequestKey: "lim-2" })), "LIMIT_REACHED");
});

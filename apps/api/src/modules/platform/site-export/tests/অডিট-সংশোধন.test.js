// স্বাধীন QA/Security অডিটে ধরা ফাঁকের প্রত্যাবর্তন-পরীক্ষা।
import { test } from "node:test";
import assert from "node:assert/strict";
import { SiteExportService } from "../service.js";

const owner = { tenantId: "t1", actorId: "u1", role: "site_owner" };
const owner2 = { tenantId: "t1", actorId: "u9", role: "site_admin" };
const guest = { tenantId: "t1", actorId: "u4", role: "guest" };
const staffClaim = { tenantId: "t1", actorId: "s1", role: "super_admin" };
const sites = {
  "shop-1": { tenantId: "t1", siteId: "shop-1",
    siteKind: "physical_store", title: "দোকান" },
  "date-1": { tenantId: "t1", siteId: "date-1",
    siteKind: "dating", title: "বাদ" },
};
function make(opts = {}) {
  const store = new Map();
  const svc = new SiteExportService({
    sitePort: async ({ siteId }) => sites[siteId] ?? null,
    collectorPort: async () => ({ items: opts.items ?? [
      { kind: "product", ref: "p1", tenantId: "t1", siteId: "shop-1",
        fields: { title: "চাল", customerEmail: "a@b.c",
          contactPhone: "01x", visitorIpAddress: "1.2.3.4",
          storageRef: "internal-1", signedUrl: "https://x/y",
          ownerId: "u7" } },
      { kind: "product", ref: "p1", tenantId: "t1", siteId: "shop-1",
        fields: { title: "দ্বৈত" } },
      { kind: "media_file", ref: "m1", tenantId: "t1",
        siteId: "shop-1", fields: { fileName: "shell.php" } },
    ] }),
    storagePort: {
      put: async ({ exportId, content }) => {
        store.set(exportId, content);
        return { storageRef: `ref-${exportId}`,
          sizeBytes: Buffer.byteLength(content, "utf8") };
      },
      get: async ({ exportId }) => ({ content: store.get(exportId) }),
      delete: async ({ exportId }) => { store.delete(exportId);
        return { deleted: true }; },
    },
    ...opts.svc,
  });
  return { svc, store };
}
const code = async (p) => { try { await p; return null; }
  catch (e) { return e.code; } };
async function ready(svc) {
  const r = await svc.requestExport(owner, "shop-1",
    { format: "json", clientRequestKey: "key-1" });
  return svc.processExport(owner, "shop-1", r.exportId);
}

test("ব্যক্তিগত/অভ্যন্তরীণ ক্ষেত্র ঢাকা নয়, পুরো বাদ; দ্বৈত ও ক্ষতিকর বাদ গোনা", async () => {
  const { svc, store } = make();
  const done = await ready(svc);
  assert.equal(done.itemCount, 1);
  assert.deepEqual(done.exclusions.map((e) => e.reason).sort(),
    ["duplicate_ref", "harmful_file"]);
  const content = store.get(done.exportId);
  for (const leak of ["a@b.c", "01x", "1.2.3.4", "internal-1",
    "signedUrl", "customerEmail", "ownerId"])
    assert.ok(!content.includes(leak), leak);
});

test("অতিথি/কর্মী-দাবি সাইটের ধরনও জানতে পারে না", async () => {
  const { svc } = make();
  assert.equal(await code(svc.requestExport(guest, "date-1",
    { clientRequestKey: "k-1" })), "FORBIDDEN");
  assert.equal(await code(svc.requestExport(staffClaim, "shop-1",
    { clientRequestKey: "k-2" })), "FORBIDDEN");
  assert.throws(() => svc.auditTrail(staffClaim),
    (e) => e.code === "FORBIDDEN");
});

test("নামানোর টোকেন শুধু অনুরোধকারীর", async () => {
  const { svc } = make();
  const done = await ready(svc);
  assert.equal(await code(svc.downloadExport(owner2, "shop-1",
    done.exportId)), "NOT_FOUND");
  const dl = await svc.downloadExport(owner, "shop-1", done.exportId);
  assert.equal(await code(svc.redeemDownload(owner2, "shop-1",
    done.exportId, { token: dl.downloadToken })), "NOT_FOUND");
  const got = await svc.redeemDownload(owner, "shop-1", done.exportId,
    { token: dl.downloadToken });
  assert.ok(got.content.includes("চাল"));
});

test("মালিক নিজ ভাড়াটের অডিট দেখেন; stats-এ সৎ শূন্য", async () => {
  const { svc } = make();
  await ready(svc);
  const audit = svc.auditTrail(owner);
  assert.ok(audit.count >= 2);
  assert.ok(audit.rows.every((r) => r.tenantId === "t1"));
  const s = svc.stats(owner);
  assert.deepEqual([s.customers, s.revenue, s.pilot], [0, 0, 0]);
});

test("killSwitch প্রচলিত isEnabled ধাঁচে কাজ করে", async () => {
  const { svc } = make({ svc: {
    killSwitch: { isEnabled: (flag) => flag !== "site_export" } } });
  assert.equal(await code(svc.requestExport(owner, "shop-1",
    { clientRequestKey: "k-3" })), "MODULE_DISABLED");
});

test("মেয়াদ শেষে ফাইল মোছা expireDue দিয়ে প্রমাণিত হয়", async () => {
  let tick = 1000;
  const { svc, store } = make({ svc: {
    clock: () => tick, expiryWindowTicks: 10 } });
  const done = await ready(svc);
  tick = 2000;
  const out = await svc.expireDue();
  assert.equal(out.expired, 1);
  assert.equal(out.deletionPending, 0);
  assert.equal(store.has(done.exportId), false);
  const view = await svc.getExport(owner, "shop-1", done.exportId);
  assert.equal(view.status, "expired");
  assert.equal(view.deletionState, "confirmed");
});

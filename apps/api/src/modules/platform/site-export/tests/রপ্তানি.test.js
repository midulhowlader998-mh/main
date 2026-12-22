import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { SiteExportService } from "../service.js";
import { createSiteExportRoutes, SITE_EXPORT_ROUTES } from "../routes.js";
import { siteExportScreen } from "../screen.js";
import { ERROR_TEXT } from "../errors.js";

const owner = { tenantId: "t1", actorId: "u1", role: "site_owner" };
const other = { tenantId: "t2", actorId: "u2", role: "site_owner" };
const readonly = { tenantId: "t1", actorId: "u3", role: "readonly_member" };
const guest = { tenantId: "t1", actorId: "u4", role: "guest" };
const sites = {
  "shop-1": { tenantId: "t1", siteId: "shop-1", siteKind: "physical_store", title: "দোকান" },
  "hotel-1": { tenantId: "t1", siteId: "hotel-1", siteKind: "hotel", title: "হোটেল" },
  "shop-2": { tenantId: "t2", siteId: "shop-2", siteKind: "physical_store", title: "অন্য দোকান" },
  "date-1": { tenantId: "t1", siteId: "date-1", siteKind: "dating", title: "বাদ" },
  "empty-1": { tenantId: "t1", siteId: "empty-1", siteKind: "blog", title: "খালি" },
};
function make(opts = {}) {
  const store = new Map();
  const items = opts.items ?? [
    { kind: "product", ref: "p1", tenantId: "t1", siteId: "shop-1",
      fields: { title: "চাল", price: 60, passwordHash: "x", apiKey: "k",
        customerEmail: "a@b.c", note: "token=abc" } },
    { kind: "page", ref: "home", tenantId: "t1", siteId: "shop-1",
      fields: { title: "হোম" } },
    { kind: "product", ref: "other", tenantId: "t2", siteId: "shop-1", fields: {} },
    { kind: "secret", ref: "s1", tenantId: "t1", siteId: "shop-1", fields: {} },
    { kind: "personal_data", ref: "pd1", tenantId: "t1", siteId: "shop-1", fields: {} },
    { kind: "media_file", ref: "m1", tenantId: "t1", siteId: "shop-1",
      fileName: "shell.php", fields: {} },
    { kind: "media_file", ref: "m2", tenantId: "t1", siteId: "shop-1",
      missing: true, fields: {} },
    { kind: "media_file", ref: "m3", tenantId: "t1", siteId: "shop-1",
      fileName: "photo.jpg", fields: { alt: "ছবি" } },
  ];
  const svc = new SiteExportService({
    sitePort: async ({ siteId }) => sites[siteId] ?? null,
    collectorPort: async ({ siteId }) => ({
      items: siteId === "empty-1" ? [] : items }),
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
async function ready(svc, actor = owner, siteId = "shop-1", key = "key-1") {
  const r = await svc.requestExport(actor, siteId,
    { format: "json", clientRequestKey: key });
  return svc.processExport(actor, siteId, r.exportId);
}

test("শারীরিক দোকানের সাইট রপ্তানি হয়, পণ্য থাকে", async () => {
  const { svc } = make();
  const done = await ready(svc);
  assert.equal(done.status, "ready");
  assert.equal(done.siteKind, "physical_store");
  assert.equal(done.itemCount, 3);
  const dl = await svc.downloadExport(owner, "shop-1", done.exportId);
  const got = await svc.redeemDownload(owner, "shop-1", done.exportId,
    { token: dl.downloadToken });
  assert.match(got.content, /চাল/);
  assert.match(got.content, /photo\.jpg|m3/);
});
test("গোপন ও অন্যের তথ্য প্যাকেজে নেই, বাদ-কারণ লেখা", async () => {
  const { svc } = make();
  const done = await ready(svc);
  assert.equal(done.excludedCount, 5);
  assert.deepEqual(done.exclusions.map((e) => e.reason).sort(),
    ["excluded_kind", "excluded_kind", "harmful_file", "missing_file",
      "other_owner"]);
  const dl = await svc.downloadExport(owner, "shop-1", done.exportId);
  const got = await svc.redeemDownload(owner, "shop-1", done.exportId,
    { token: dl.downloadToken });
  for (const bad of ["passwordHash", "apiKey", "a@b.c", "token=abc",
    "other", "shell.php"]) assert.ok(!got.content.includes(bad), bad);
  assert.ok(done.sensitiveFieldCount >= 3);
});
test("অন্য ভাড়াটের সাইট সব পথে NOT_FOUND", async () => {
  const { svc } = make();
  const done = await ready(svc);
  assert.equal(await code(svc.requestExport(other, "shop-1",
    { clientRequestKey: "k-other" })), "NOT_FOUND");
  assert.equal(await code(svc.getExport(other, "shop-1", done.exportId)),
    "NOT_FOUND");
  assert.equal(await code(svc.listExports(other, "shop-1")), "NOT_FOUND");
  assert.equal(await code(svc.downloadExport(other, "shop-1",
    done.exportId)), "NOT_FOUND");
  assert.equal(await code(svc.revokeExport(other, "shop-1", done.exportId,
    { reason: "কারণ লেখা" })), "NOT_FOUND");
});
test("ডেটিং সাইট বাদ, হোটেল সাইট চলে", async () => {
  const { svc } = make();
  assert.equal(await code(svc.requestExport(owner, "date-1",
    { clientRequestKey: "k-date" })), "SITE_KIND_EXCLUDED");
  const h = await svc.requestExport(owner, "hotel-1",
    { clientRequestKey: "k-hotel" });
  assert.equal(h.siteKind, "hotel");
});
test("খালি সাইটের রপ্তানি সৎ শূন্য আইটেমে প্রস্তুত", async () => {
  const { svc } = make();
  const done = await ready(svc, owner, "empty-1", "k-empty");
  assert.equal(done.status, "ready");
  assert.equal(done.itemCount, 0);
});
test("দ্বৈত অনুরোধ একই রপ্তানি, ভিন্ন বিবরণে সংঘর্ষ", async () => {
  const { svc } = make();
  const a = await svc.requestExport(owner, "shop-1",
    { format: "json", clientRequestKey: "dup-1" });
  const b = await svc.requestExport(owner, "shop-1",
    { format: "json", clientRequestKey: "dup-1" });
  assert.equal(a.exportId, b.exportId);
  assert.equal(b.deduplicated, true);
  assert.equal(await code(svc.requestExport(owner, "shop-1",
    { format: "csv_manifest", clientRequestKey: "dup-1" })),
    "EXPORT_CONFLICT");
});
test("নিষিদ্ধ ক্ষেত্র ও ভুল ধরন আটকায়", async () => {
  const { svc } = make();
  assert.equal(await code(svc.requestExport(owner, "shop-1",
    { clientRequestKey: "k-f1", tenantId: "t2" })), "FORBIDDEN_FIELD");
  assert.equal(await code(svc.requestExport(owner, "shop-1",
    { clientRequestKey: "k-f2", format: "exe" })), "VALIDATION");
});
test("অতিথি পারে না, পাঠক দেখতে পারে কিন্তু চাইতে/নামাতে পারে না", async () => {
  const { svc } = make();
  const done = await ready(svc);
  assert.equal(await code(svc.requestExport(guest, "shop-1",
    { clientRequestKey: "k-guest" })), "FORBIDDEN");
  assert.equal((await svc.getExport(readonly, "shop-1",
    done.exportId)).status, "ready");
  assert.equal(await code(svc.requestExport(readonly, "shop-1",
    { clientRequestKey: "k-ro" })), "FORBIDDEN");
  assert.equal(await code(svc.downloadExport(readonly, "shop-1",
    done.exportId)), "FORBIDDEN");
});
test("পোর্ট অসংযুক্ত হলে সৎ pending, ভুয়া ready নয়", async () => {
  const { svc } = make({ svc: { collectorPort: null, storagePort: null } });
  const r = await svc.requestExport(owner, "shop-1",
    { clientRequestKey: "k-unbound" });
  assert.equal(r.status, "pending");
  assert.equal(r.pendingReason, "port_unbound");
  const p = await svc.processExport(owner, "shop-1", r.exportId);
  assert.equal(p.status, "pending");
  assert.equal(p.blocked, "port_unbound");
  assert.equal(await code(svc.downloadExport(owner, "shop-1", r.exportId)),
    "EXPORT_NOT_READY");
});
test("সাইট-যাচাই অসংযুক্ত হলে 503", async () => {
  const svc = new SiteExportService({});
  assert.equal(await code(svc.requestExport(owner, "shop-1",
    { clientRequestKey: "k-nosite" })), "SITE_DIRECTORY_UNBOUND");
});
test("টোকেন একবারের, ভুল টোকেন আটকায়, দ্বিতীয় ইস্যু নয়", async () => {
  const { svc } = make();
  const done = await ready(svc);
  const dl = await svc.downloadExport(owner, "shop-1", done.exportId);
  assert.equal(await code(svc.downloadExport(owner, "shop-1",
    done.exportId)), "TOKEN_ALREADY_ISSUED");
  assert.equal(await code(svc.redeemDownload(owner, "shop-1",
    done.exportId, { token: "f".repeat(64) })), "TOKEN_INVALID");
  await svc.redeemDownload(owner, "shop-1", done.exportId,
    { token: dl.downloadToken });
  assert.equal(await code(svc.redeemDownload(owner, "shop-1",
    done.exportId, { token: dl.downloadToken })), "TOKEN_INVALID");
});
test("চেকসাম যাচাই মেলে, বদলানো প্যাকেজ আটকায়", async () => {
  const { svc, store } = make();
  const done = await ready(svc);
  assert.equal((await svc.verifyChecksum(owner, "shop-1", done.exportId,
    { checksum: done.checksum })).matches, true);
  assert.equal((await svc.verifyChecksum(owner, "shop-1", done.exportId,
    { checksum: "0".repeat(64) })).matches, false);
  const dl = await svc.downloadExport(owner, "shop-1", done.exportId);
  store.set(done.exportId, "বদলানো");
  assert.equal(await code(svc.redeemDownload(owner, "shop-1",
    done.exportId, { token: dl.downloadToken })), "CHECKSUM_MISMATCH");
});
test("মেয়াদ শেষে নামানো বন্ধ", async () => {
  let tick = 1000;
  const { svc } = make({ svc: { clock: () => tick,
    expiryWindowTicks: 100 } });
  const done = await ready(svc);
  tick = 2000;
  assert.equal((await svc.getExport(owner, "shop-1",
    done.exportId)).status, "expired");
  assert.equal(await code(svc.downloadExport(owner, "shop-1",
    done.exportId)), "EXPORT_EXPIRED");
});
test("প্রত্যাহারে টোকেন বাতিল ও ফাইল মোছা নিশ্চিত", async () => {
  const { svc, store } = make();
  const done = await ready(svc);
  const dl = await svc.downloadExport(owner, "shop-1", done.exportId);
  const rv = await svc.revokeExport(owner, "shop-1", done.exportId,
    { reason: "আর দরকার নেই" });
  assert.equal(rv.status, "revoked");
  assert.equal(rv.deletionState, "confirmed");
  assert.equal(store.has(done.exportId), false);
  assert.equal(await code(svc.redeemDownload(owner, "shop-1",
    done.exportId, { token: dl.downloadToken })), "TOKEN_INVALID");
});
test("অতিরিক্ত বড় সাইট সৎ ব্যর্থ, আংশিক প্যাকেজ নয়", async () => {
  const { svc } = make({ svc: { maxItems: 2 } });
  const r = await svc.requestExport(owner, "shop-1",
    { clientRequestKey: "k-big" });
  const p = await svc.processExport(owner, "shop-1", r.exportId);
  assert.equal(p.status, "failed");
  assert.equal(p.failureReason, "too_large");
  assert.equal(p.checksum, null);
});
test("csv_manifest ধরন চলে", async () => {
  const { svc } = make();
  const r = await svc.requestExport(owner, "shop-1",
    { format: "csv_manifest", clientRequestKey: "k-csv" });
  const done = await svc.processExport(owner, "shop-1", r.exportId);
  const dl = await svc.downloadExport(owner, "shop-1", done.exportId);
  const got = await svc.redeemDownload(owner, "shop-1", done.exportId,
    { token: dl.downloadToken });
  assert.match(got.content, /^kind,ref/);
});
test("পথ-কারখানা ও পর্দা: একটি toggle, মোবাইল-প্রথম", async () => {
  const { svc } = make();
  const handle = createSiteExportRoutes(svc);
  const res = await handle({ method: "POST",
    path: "/api/platform/site-export/sites/shop-1/exports",
    actor: owner, body: { clientRequestKey: "k-route" } });
  assert.equal(res.status, 202);
  const scr = await handle({ method: "GET",
    path: "/api/platform/site-export/screen", actor: owner,
    query: { siteId: "shop-1" } });
  assert.equal(scr.body.screen.languageToggle.count, 1);
  assert.equal(scr.body.screen.layout, "mobile_first_cards");
  assert.equal(scr.body.screen.sections.length, 4);
  assert.equal(scr.body.screen.auditChain, false);
  assert.equal(SITE_EXPORT_ROUTES.length, 12);
  const en = siteExportScreen(await svc.screenData(owner, "shop-1"), "en");
  assert.equal(en.headline, "Export my site");
});
test("সব ত্রুটি বাংলা ও ইংরেজিতে", () => {
  for (const [k, v] of Object.entries(ERROR_TEXT)) {
    assert.ok(v.bn.length > 3, k);
    assert.ok(v.en.length > 3, k);
  }
});
test("মাইগ্রেশন: RLS সব টেবিলে, তারিখের কলাম নেই", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_site_export.sql", import.meta.url), "utf8");
  assert.equal((sql.match(/ENABLE ROW LEVEL SECURITY/g) ?? []).length, 5);
  assert.equal((sql.match(/FORCE ROW LEVEL SECURITY/g) ?? []).length, 5);
  assert.equal((sql.match(/CREATE POLICY/g) ?? []).length, 5);
  assert.ok(!/timestamptz|timestamp|created_at|updated_at/i.test(sql));
  assert.ok(sql.includes("'physical_store'"));
  const down = readFileSync(new URL(
    "../migrations/0001_site_export.down.sql", import.meta.url), "utf8");
  assert.equal((down.match(/DROP TABLE/g) ?? []).length, 5);
});

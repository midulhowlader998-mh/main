// ধাপ ৯০৬–৯১০ QA: মূল প্রবাহের পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { GalleryService, GALLERY_ROLES, AUDIENCE_CLASSES,
  VISIBILITIES, ITEM_STATES, RIGHTS_BASES, VARIANT_KINDS,
  IMAGE_MIME_TYPES } from "../service.js";
import { galleryScreen } from "../screen.js";
import { createGalleryRoutes, GALLERY_ROUTES } from "../routes.js";

const admin = { tenantId: "school-1", actorId: "ta-1", role: "tenant_admin" };
const editor = { tenantId: "school-1", actorId: "ed-1", role: "editor" };
const owner = { tenantId: "school-1", actorId: "ow-1", role: "member" };
const member = { tenantId: "school-1", actorId: "m-1", role: "member" };
const grantee = { tenantId: "school-1", actorId: "g-1", role: "member" };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const rejects = async (fn, expected) => assert.rejects(fn,
  (e) => e.code === expected);
const digestOf = (ch) => ch.repeat(64);
const album = (over = {}) => ({
  slug: "science-fair", titleBn: "বিজ্ঞান মেলার ছবি",
  titleEn: "Science fair photos", intendedVisibility: "public",
  ...over });
const photo = (over = {}) => ({
  fileName: "fair-1.jpg", mimeType: "image/jpeg",
  byteSize: 120000, width: 1600, height: 1200,
  contentDigest: digestOf("a"),
  captionBn: "বিজ্ঞান মেলায় শিক্ষার্থীদের প্রকল্প",
  captionEn: "Student projects at the science fair",
  altTextBn: "টেবিলে সাজানো বিজ্ঞান প্রকল্প",
  altTextEn: "Science projects arranged on a table",
  creditText: "ছবি: বিদ্যালয় গণমাধ্যম দল",
  licenseNote: "বিদ্যালয়ের নিজস্ব ছবি, কৃতিত্বসহ ব্যবহারযোগ্য",
  rightsBasis: "own_work", rightsAttested: true,
  depictsChild: false, ...over });
const storagePort = async ({ itemId, contentDigest }) => ({
  stored: true, itemId, contentDigest,
  storageRef: `store:${itemId}` });
const scanPort = async ({ itemId, contentDigest }) => ({
  clean: true, metadataStripped: true, itemId, contentDigest,
  scanRef: `scan:${itemId}` });
const variantPort = async ({ itemId }) => ({ itemId, variants: [
  { kind: "thumbnail", variantRef: `thumb:${itemId}`,
    width: 320, height: 240 },
  { kind: "medium", variantRef: `med:${itemId}`,
    width: 800, height: 600 }] });
const fullPorts = { storagePort, scanPort, variantPort };
async function publishedAlbum(svc, over = {}, photoOver = {}) {
  svc.createAlbum(owner, album(over));
  await svc.addItem(owner, "science-fair", photo(photoOver));
  return svc.publishAlbum(owner, "science-fair", {});
}

test("গণনা বাঁধা: ভূমিকা ৩, শ্রেণি ৩, দৃশ্যমানতা ৩, ছবির অবস্থা ৫, অধিকার ৩, সংস্করণ ২, ধরন ৪, পথ ২৩", () => {
  assert.equal(GALLERY_ROLES.length, 3);
  assert.equal(AUDIENCE_CLASSES.length, 3);
  assert.equal(VISIBILITIES.length, 3);
  assert.equal(ITEM_STATES.length, 5);
  assert.equal(RIGHTS_BASES.length, 3);
  assert.equal(VARIANT_KINDS.length, 2);
  assert.equal(IMAGE_MIME_TYPES.length, 4);
  assert.equal(GALLERY_ROUTES.length, 23);
  assert.equal(new Set(GALLERY_ROUTES).size, 23);
  assert.ok(GALLERY_ROUTES.every((r) =>
    r.includes("/api/platform/gallery/")));
});

test("পুরো প্রবাহ: অ্যালবাম, ছবি ready, প্রকাশ, দর্শকের দেখা কৃতিত্বসহ", async () => {
  const svc = new GalleryService(fullPorts);
  const created = svc.createAlbum(owner, album());
  assert.equal(created.visibility, "draft");
  // খসড়া দর্শকের কাছে অস্তিত্বহীন।
  code(() => svc.getAlbum(member, "science-fair"), "NOT_FOUND");
  const item = await svc.addItem(owner, "science-fair", photo());
  assert.equal(item.status, "ready");
  assert.equal(item.mediaRef, `store:${item.itemId}`);
  assert.equal(item.variants.length, 2);
  assert.equal(item.variantStatus, "ready");
  const published = svc.publishAlbum(owner, "science-fair", {});
  assert.equal(published.visibility, "public");
  assert.equal(published.publicVisible, true);
  const seen = svc.publicAlbum(member, "science-fair");
  assert.equal(seen.items.length, 1);
  assert.match(seen.items[0].creditText, /গণমাধ্যম/);
  assert.equal(seen.items[0].depictsChild, null);
  assert.equal(seen.items[0].contentDigest, null);
});

test("storage পোর্ট অসংযুক্ত: pending_storage, প্রকাশ নয়, ভুয়া ছবি নয়", async () => {
  const svc = new GalleryService({ scanPort, variantPort });
  svc.createAlbum(owner, album());
  const item = await svc.addItem(owner, "science-fair", photo());
  assert.equal(item.status, "pending_storage");
  assert.equal(item.processingStatus, "pending_port_unbound");
  assert.equal(item.mediaRef, null);
  code(() => svc.publishAlbum(owner, "science-fair", {}),
    "EMPTY_ALBUM");
  const stats = svc.stats(admin);
  assert.equal(stats.pendingItems, 1);
  assert.equal(stats.readyItems, 0);
});

test("scan পোর্ট অসংযুক্ত, অস্বীকার, অমিল, মেটাডেটা না মোছা — সব pending_scan", async () => {
  for (const port of [
    null,
    async () => ({ clean: true, metadataStripped: true }),
    async ({ itemId }) => ({ clean: true, metadataStripped: true,
      itemId, contentDigest: digestOf("b"), scanRef: "scan:x" }),
    async ({ itemId, contentDigest }) => ({ clean: true,
      metadataStripped: false, itemId, contentDigest,
      scanRef: "scan:x" }),
    async () => { throw new Error("down"); },
  ]) {
    const svc = new GalleryService({ storagePort,
      scanPort: port, variantPort });
    svc.createAlbum(owner, album());
    const item = await svc.addItem(owner, "science-fair", photo());
    assert.equal(item.status, "pending_scan");
    assert.equal(item.mediaRef, null);
    code(() => svc.publishAlbum(owner, "science-fair", {}),
      "EMPTY_ALBUM");
  }
});

test("scan অপরিষ্কার বললে quarantined, প্রকাশ আটকায়, প্রত্যাহার চলে", async () => {
  const svc = new GalleryService({ storagePort, variantPort,
    scanPort: async () => ({ clean: false }) });
  svc.createAlbum(owner, album());
  const item = await svc.addItem(owner, "science-fair", photo());
  assert.equal(item.status, "quarantined");
  assert.equal(item.mediaRef, null);
  code(() => svc.publishAlbum(owner, "science-fair", {}),
    "INVALID_STATE");
  const withdrawn = svc.withdrawItem(owner, "science-fair",
    item.itemId, { reason: "ক্ষতিকর ফাইল সন্দেহ" });
  assert.equal(withdrawn.status, "withdrawn");
});

test("variant পোর্ট অসংযুক্ত/ব্যর্থ: মূল ছবি ready, সংস্করণ pending ঘোষিত", async () => {
  for (const port of [null,
    async () => { throw new Error("down"); },
    async ({ itemId }) => ({ itemId, variants: [
      { kind: "thumbnail", variantRef: "t:1", width: 10,
        height: 10 }] })]) {
    const svc = new GalleryService({ storagePort, scanPort,
      variantPort: port });
    const published = await publishedAlbum(svc);
    assert.equal(published.visibility, "public");
    const seen = svc.publicAlbum(member, "science-fair");
    assert.equal(seen.items[0].status, "ready");
    assert.ok(seen.items[0].mediaRef);
    assert.match(seen.items[0].variantStatus, /^pending_/);
    assert.equal(seen.items[0].variants.length, 0);
  }
});

test("retry: পোর্ট পরে যুক্ত হলে pending ছবি ready হয়", async () => {
  const svc = new GalleryService({});
  svc.createAlbum(owner, album());
  const item = await svc.addItem(owner, "science-fair", photo());
  assert.equal(item.status, "pending_storage");
  svc.storagePort = storagePort; svc.scanPort = scanPort;
  svc.variantPort = variantPort;
  const retried = await svc.retryItem(owner, "science-fair",
    item.itemId, {});
  assert.equal(retried.status, "ready");
  assert.equal(retried.variantStatus, "ready");
});

test("সীমিত অ্যালবাম: grant ছাড়া NOT_FOUND, grant পেলে দেখা, বাতিলে আবার বন্ধ", async () => {
  const svc = new GalleryService(fullPorts);
  await publishedAlbum(svc, { intendedVisibility: "restricted" });
  code(() => svc.getAlbum(grantee, "science-fair"), "NOT_FOUND");
  code(() => svc.publicAlbum(grantee, "science-fair"), "NOT_FOUND");
  const grant = svc.grantAccess(owner, "science-fair",
    { granteeUserId: "g-1" });
  assert.equal(grant.status, "active");
  const again = svc.grantAccess(owner, "science-fair",
    { granteeUserId: "g-1" });
  assert.equal(again.alreadyGranted, true);
  assert.equal(svc.getAlbum(grantee, "science-fair").items.length, 1);
  svc.revokeAccess(owner, "science-fair", "g-1", {});
  code(() => svc.getAlbum(grantee, "science-fair"), "NOT_FOUND");
  const revokedAgain = svc.revokeAccess(owner, "science-fair",
    "g-1", {});
  assert.equal(revokedAgain.alreadyRevoked, true);
});

test("খালি অ্যালবাম প্রকাশ নয়; একই slug ভিন্ন অ্যালবাম নয়; দ্বৈত জমায় একই ফল", async () => {
  const svc = new GalleryService(fullPorts);
  svc.createAlbum(owner, album());
  code(() => svc.publishAlbum(owner, "science-fair", {}),
    "EMPTY_ALBUM");
  code(() => svc.createAlbum(owner,
    album({ titleBn: "অন্য শিরোনাম এখানে" })), "SLUG_EXISTS");
  const same = svc.createAlbum(owner, album());
  assert.equal(same.alreadyExists, true);
  code(() => svc.createAlbum(member, album()), "SLUG_EXISTS");
});

test("অধিকার: ঘোষণা/কৃতিত্ব/লাইসেন্স ছাড়া নয়; অন্যের একই ছবি সংঘর্ষ; নিজের দ্বৈত আপলোডে একই রেকর্ড", async () => {
  const svc = new GalleryService(fullPorts);
  svc.createAlbum(owner, album());
  await rejects(() => svc.addItem(owner, "science-fair",
    photo({ rightsAttested: false })), "RIGHTS_REQUIRED");
  await rejects(() => svc.addItem(owner, "science-fair",
    photo({ creditText: "" })), "RIGHTS_REQUIRED");
  await rejects(() => svc.addItem(owner, "science-fair",
    photo({ rightsBasis: "found_online" })), "RIGHTS_REQUIRED");
  const item = await svc.addItem(owner, "science-fair", photo());
  const dup = await svc.addItem(owner, "science-fair", photo());
  assert.equal(dup.alreadyExists, true);
  assert.equal(dup.itemId, item.itemId);
  svc.createAlbum(member, album({ slug: "my-album" }));
  await rejects(() => svc.addItem(member, "my-album", photo()),
    "RIGHTS_CONFLICT");
});

test("ক্রম: টেনে সাজালে প্রকাশ্য পৃষ্ঠায় সেই ক্রমই; ভুল তালিকা প্রত্যাখ্যান", async () => {
  const svc = new GalleryService(fullPorts);
  svc.createAlbum(owner, album());
  const first = await svc.addItem(owner, "science-fair", photo());
  const second = await svc.addItem(owner, "science-fair",
    photo({ fileName: "fair-2.jpg", contentDigest: digestOf("b") }));
  svc.publishAlbum(owner, "science-fair", {});
  code(() => svc.reorderItems(owner, "science-fair",
    { orderedItemIds: [first.itemId] }), "VALIDATION");
  svc.reorderItems(owner, "science-fair",
    { orderedItemIds: [second.itemId, first.itemId] });
  const seen = svc.publicAlbum(member, "science-fair");
  assert.deepEqual(seen.items.map((i) => i.itemId),
    [second.itemId, first.itemId]);
});

test("বিবরণ বদলালে প্রকাশিত অ্যালবাম আবার খসড়া; প্রত্যাহারে পুরোনো লিংক NOT_FOUND", async () => {
  const svc = new GalleryService(fullPorts);
  const published = await publishedAlbum(svc);
  const itemId = published.items[0].itemId;
  svc.updateItem(owner, "science-fair", itemId,
    { captionBn: "সংশোধিত বিবরণ এখানে" });
  code(() => svc.publicAlbum(member, "science-fair"), "NOT_FOUND");
  svc.publishAlbum(owner, "science-fair", {});
  assert.equal(svc.publicAlbum(member, "science-fair")
    .items.length, 1);
  svc.withdrawItem(owner, "science-fair", itemId,
    { reason: "ভুল ছবি উঠেছিল" });
  code(() => svc.getItem(member, "science-fair", itemId),
    "NOT_FOUND");
  // শেষ ready ছবি প্রত্যাহারে অ্যালবাম নিজে খসড়ায় ফেরে।
  assert.equal(svc.getAlbum(owner, "science-fair").visibility,
    "draft");
});

test("শিশু শ্রেণি: প্রকাশ্য নয়, নোট আবশ্যিক, পর্যালোচনা ছাড়া সীমিতও নয়, নিজেরটা নিজে নয়", async () => {
  const svc = new GalleryService(fullPorts);
  code(() => svc.createAlbum(owner, album({
    audienceClass: "child_directed" })), "CHILD_SAFETY");
  code(() => svc.createAlbum(owner, album({
    audienceClass: "child_directed",
    intendedVisibility: "restricted" })), "CHILD_SAFETY");
  const note = { safeguardingNoteBn: "অভিভাবকের লিখিত সম্মতি আছে",
    safeguardingNoteEn: "Written guardian consent on file" };
  svc.createAlbum(owner, album({ audienceClass: "child_directed",
    intendedVisibility: "restricted", ...note }));
  await svc.addItem(owner, "science-fair",
    photo({ depictsChild: true, guardianConsent: true }));
  const requested = svc.publishAlbum(owner, "science-fair", {});
  assert.equal(requested.visibility, "draft");
  assert.equal(requested.reviewState, "pending");
  assert.equal(requested.pendingVisibility, "restricted");
  code(() => svc.getAlbum(grantee, "science-fair"), "NOT_FOUND");
  const approved = svc.approveAlbum(editor, "science-fair", {});
  assert.equal(approved.visibility, "restricted");
  svc.grantAccess(owner, "science-fair", { granteeUserId: "g-1" });
  assert.equal(svc.getAlbum(grantee, "science-fair").items.length, 1);
  code(() => svc.publicAlbum(grantee, "science-fair"), "NOT_FOUND");
});

test("শিশুর ছবি: সাধারণ শ্রেণিতে নয়, সম্মতি ছাড়া নয়, থাকলে প্রকাশ্য নয়", async () => {
  const svc = new GalleryService(fullPorts);
  svc.createAlbum(owner, album());
  await rejects(() => svc.addItem(owner, "science-fair",
    photo({ depictsChild: true, guardianConsent: true })),
    "CHILD_SAFETY");
  const note = { safeguardingNoteBn: "অভিভাবকের লিখিত সম্মতি আছে",
    safeguardingNoteEn: "Written guardian consent on file" };
  svc.createAlbum(owner, album({ slug: "teen-club",
    audienceClass: "teen", intendedVisibility: "public", ...note }));
  await rejects(() => svc.addItem(owner, "teen-club",
    photo({ depictsChild: true })), "CHILD_SAFETY");
  await svc.addItem(owner, "teen-club",
    photo({ depictsChild: true, guardianConsent: true }));
  code(() => svc.publishAlbum(owner, "teen-club",
    { visibility: "public" }), "CHILD_SAFETY");
  const requested = svc.publishAlbum(owner, "teen-club",
    { visibility: "restricted" });
  assert.equal(requested.reviewState, "pending");
  svc.approveAlbum(admin, "teen-club", {});
  assert.equal(svc.getAlbum(owner, "teen-club").visibility,
    "restricted");
});

test("কিশোর অ্যালবামে নতুন ছবি মানেই আবার খসড়া ও পর্যালোচনা", async () => {
  const svc = new GalleryService(fullPorts);
  const note = { safeguardingNoteBn: "অভিভাবকের লিখিত সম্মতি আছে",
    safeguardingNoteEn: "Written guardian consent on file" };
  svc.createAlbum(owner, album({ audienceClass: "teen",
    intendedVisibility: "restricted", ...note }));
  await svc.addItem(owner, "science-fair", photo());
  svc.publishAlbum(owner, "science-fair", {});
  svc.approveAlbum(editor, "science-fair", {});
  assert.equal(svc.getAlbum(owner, "science-fair").visibility,
    "restricted");
  await svc.addItem(owner, "science-fair",
    photo({ fileName: "fair-2.jpg", contentDigest: digestOf("b") }));
  assert.equal(svc.getAlbum(owner, "science-fair").visibility,
    "draft");
});

test("কড়া করা শুধু নিচে; শিথিলের পথ নেই; বন্ধ অবস্থায় প্রত্যাহার/বাতিল/কড়া চলে", async () => {
  const svc = new GalleryService({ ...fullPorts,
    killSwitch: { isEnabled: () => false } });
  // বন্ধ অবস্থায় তৈরি আটকায়।
  code(() => svc.createAlbum(owner, album()), "MODULE_DISABLED");
  const open = new GalleryService(fullPorts);
  await publishedAlbum(open, { intendedVisibility: "restricted" });
  open.grantAccess(owner, "science-fair", { granteeUserId: "g-1" });
  const itemId = open.getAlbum(owner, "science-fair").items[0].itemId;
  open.writesEnabled = false;
  code(() => open.createAlbum(owner, album({ slug: "new-album" })),
    "MODULE_DISABLED");
  code(() => open.grantAccess(owner, "science-fair",
    { granteeUserId: "m-1" }), "MODULE_DISABLED");
  // প্রত্যাহার, grant বাতিল ও কড়া করা তবু চলে।
  open.revokeAccess(owner, "science-fair", "g-1", {});
  const tightened = open.tightenAlbum(editor, "science-fair",
    { visibility: "draft" });
  assert.equal(tightened.visibility, "draft");
  code(() => open.tightenAlbum(owner, "science-fair",
    { visibility: "public" }), "LOOSENING_FORBIDDEN");
  const withdrawn = open.withdrawItem(owner, "science-fair", itemId,
    { reason: "জরুরি প্রত্যাহার" });
  assert.equal(withdrawn.status, "withdrawn");
  const albumWithdrawn = open.withdrawAlbum(admin, "science-fair",
    { reason: "জরুরি বন্ধ" });
  assert.equal(albumWithdrawn.status, "withdrawn");
});

test("কিল-সুইচ ভাঙলে fail-closed", () => {
  const svc = new GalleryService({
    killSwitch: { isEnabled: () => { throw new Error("x"); } } });
  assert.equal(svc.isFrozen(), true);
  code(() => svc.createAlbum(owner, album()), "MODULE_DISABLED");
});

test("পর্দা: একটিমাত্র ভাষা-বদল, pending-এর সৎ লেবেল, ভুয়া ছবি নয়, দুই ভাষা", async () => {
  const svc = new GalleryService({});
  svc.createAlbum(owner, album());
  await svc.addItem(owner, "science-fair", photo());
  const data = await svc.screenData(owner, "science-fair");
  const bn = galleryScreen(data, "bn");
  assert.equal(bn.languageToggle.count, 1);
  assert.equal(bn.layout, "mobile_first_cards");
  assert.equal(bn.itemCards[0].mediaRef, null);
  assert.match(bn.itemCards[0].statusLabel, /বাকি/);
  assert.ok(bn.storagePortLabel);
  assert.ok(bn.scanPortLabel);
  const en = galleryScreen(data, "en");
  assert.match(en.itemCards[0].statusLabel, /pending/);
  assert.ok(en.storagePortLabel);
  const empty = galleryScreen(await new GalleryService({})
    .screenData(owner), "bn");
  assert.equal(empty.state, "empty");
  assert.ok(empty.emptyLabel);
});

test("পথ-কারখানা HTTP আকারে পুরো প্রবাহ; ভুল পদ্ধতিতে ৪০৫, অজানায় ৪০৪", async () => {
  const svc = new GalleryService(fullPorts);
  const handle = createGalleryRoutes(svc);
  const created = await handle({ method: "POST",
    path: "/api/platform/gallery/albums", actor: owner,
    body: album() });
  assert.equal(created.status, 201);
  const added = await handle({ method: "POST",
    path: "/api/platform/gallery/albums/science-fair/items",
    actor: owner, body: photo() });
  assert.equal(added.status, 201);
  assert.equal(added.body.status, "ready");
  const published = await handle({ method: "POST",
    path: "/api/platform/gallery/albums/science-fair/publish",
    actor: owner, body: {} });
  assert.equal(published.body.visibility, "public");
  const seen = await handle({ method: "GET",
    path: "/api/platform/gallery/public/science-fair",
    actor: member });
  assert.equal(seen.status, 200);
  assert.equal(seen.body.items.length, 1);
  const removed = await handle({ method: "DELETE",
    path: `/api/platform/gallery/albums/science-fair/items/${added.body.itemId}`,
    actor: owner, body: { reason: "ভুল ছবি" } });
  assert.equal(removed.body.status, "withdrawn");
  const wrong = await handle({ method: "PUT",
    path: "/api/platform/gallery/albums", actor: owner, body: {} });
  assert.equal(wrong.status, 405);
  const unknown = await handle({ method: "GET",
    path: "/api/other", actor: owner });
  assert.equal(unknown.status, 404);
  assert.equal(unknown.body.error.messages.bn.length > 0, true);
  assert.equal(unknown.body.error.messages.en.length > 0, true);
});

test("মাইগ্রেশন পাঠে যাচাই: ৫ টেবিলে RLS ও down, তারিখ/সময় ও জনপ্রিয়তার কলাম নেই", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_gallery.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_gallery.down.sql", import.meta.url), "utf8");
  for (const table of ["platform_gallery_albums",
    "platform_gallery_items", "platform_gallery_item_variants",
    "platform_gallery_access_grants", "platform_gallery_audit"]) {
    assert.match(sql, new RegExp(`CREATE TABLE ${table}`));
    assert.match(sql, new RegExp(
      `ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`));
    assert.match(down, new RegExp(`DROP TABLE IF EXISTS ${table}`));
  }
  assert.doesNotMatch(sql,
    /timestamp|timestamptz|created_at|updated_at|published_at/);
  assert.doesNotMatch(sql, /view_count|like_count|reaction|follower/);
  assert.match(sql, /metadata_stripped = true/);
  assert.match(sql, /guardian_consent = true/);
});

test("পরিসংখ্যানে গ্রাহক ০, আয় ০, পাইলট ০; অডিটে বিবরণের মান নেই", async () => {
  const svc = new GalleryService(fullPorts);
  await publishedAlbum(svc);
  const stats = svc.stats(admin);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  assert.equal(stats.readyItems, 1);
  const audit = svc.auditTrail(admin);
  assert.ok(audit.total > 0);
  assert.doesNotMatch(JSON.stringify(audit), /বিজ্ঞান মেলায়/);
  code(() => svc.stats(editor), "FORBIDDEN");
  code(() => svc.auditTrail(member), "FORBIDDEN");
});

test("প্রত্যাহারের পর নতুন ছবির ক্রম দ্বৈত নয়; কড়া করলে pending শিথিল-অনুরোধ বাতিল", async () => {
  const svc = new GalleryService(fullPorts);
  svc.createAlbum(owner, album());
  const first = await svc.addItem(owner, "science-fair", photo());
  await svc.addItem(owner, "science-fair",
    photo({ fileName: "fair-2.jpg", contentDigest: digestOf("b") }));
  svc.withdrawItem(owner, "science-fair", first.itemId,
    { reason: "ভুল ছবি" });
  const third = await svc.addItem(owner, "science-fair",
    photo({ fileName: "fair-3.jpg", contentDigest: digestOf("c") }));
  const orders = svc.getAlbum(owner, "science-fair").items
    .filter((i) => i.status !== "withdrawn")
    .map((i) => i.sortOrder);
  assert.equal(new Set(orders).size, orders.length);
  assert.equal(third.sortOrder, 3);

  const note = { safeguardingNoteBn: "অভিভাবকের লিখিত সম্মতি আছে",
    safeguardingNoteEn: "Written guardian consent on file" };
  const teen = new GalleryService(fullPorts);
  teen.createAlbum(owner, album({ audienceClass: "teen",
    intendedVisibility: "restricted", ...note }));
  await teen.addItem(owner, "science-fair", photo());
  teen.publishAlbum(owner, "science-fair", {});
  teen.approveAlbum(editor, "science-fair", {});
  teen.publishAlbum(owner, "science-fair",
    { visibility: "public" });
  assert.equal(teen.getAlbum(owner, "science-fair").reviewState,
    "pending");
  teen.tightenAlbum(owner, "science-fair",
    { visibility: "restricted" });
  code(() => teen.approveAlbum(editor, "science-fair", {}),
    "INVALID_STATE");
  assert.equal(teen.getAlbum(owner, "science-fair").visibility,
    "restricted");
});

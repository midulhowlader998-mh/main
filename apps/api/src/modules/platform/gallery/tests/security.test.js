// ধাপ ৯১০ Security: অনুমতি, ভাড়াটে বিচ্ছিন্নতা, গোপন তথ্য ও
// অপব্যবহার-রোধের পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { GalleryService } from "../service.js";
import { createGalleryRoutes } from "../routes.js";
import { errorMessages } from "../errors.js";

const admin = { tenantId: "school-1", actorId: "ta-1", role: "tenant_admin" };
const editor = { tenantId: "school-1", actorId: "ed-1", role: "editor" };
const owner = { tenantId: "school-1", actorId: "ow-1", role: "member" };
const member = { tenantId: "school-1", actorId: "m-1", role: "member" };
const otherAdmin = { tenantId: "school-2", actorId: "ta-9", role: "tenant_admin" };
const otherMember = { tenantId: "school-2", actorId: "m-9", role: "member" };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const rejects = async (fn, expected) => assert.rejects(fn,
  (e) => e.code === expected);
const digestOf = (ch) => ch.repeat(64);
const album = (over = {}) => ({
  slug: "science-fair", titleBn: "বিজ্ঞান মেলার ছবি",
  titleEn: "Science fair photos", intendedVisibility: "restricted",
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
async function restrictedAlbum(svc) {
  svc.createAlbum(owner, album());
  const item = await svc.addItem(owner, "science-fair", photo());
  svc.publishAlbum(owner, "science-fair", {});
  return item;
}

test("দেহে পরিচয়, অবস্থা, সূত্র, জনপ্রিয়তা, অবস্থান বা নকলের দাবি ঢোকালে প্রত্যাখ্যান", async () => {
  const svc = new GalleryService(fullPorts);
  for (const forged of [
    { tenantId: "school-2" }, { role: "tenant_admin" },
    { staffGrant: true }, { status: "ready" },
    { ownerId: "m-1" }, { storageRef: "store:fake" },
    { scanRef: "scan:fake" }, { mediaUrl: "https://x.example/a.jpg" },
    { signedUrl: "https://x.example/a.jpg" },
    { views: 10000 }, { likes: 500 }, { reactions: 42 },
    { followers: 42 }, { ranking: 1 },
    { importedFrom: "other-gallery" },
    { sourceUrl: "https://x.example" },
    { exif: { gps: "1,2" } }, { latitude: 23.7 },
    { location: "ঢাকা" }, { takenAt: "2026-01-01" },
    { auditChain: true },
  ]) {
    code(() => svc.createAlbum(owner, album(forged)),
      "FORBIDDEN_FIELD");
  }
  svc.createAlbum(owner, album());
  await rejects(() => svc.addItem(owner, "science-fair",
    photo({ storageRef: "store:fake" })), "FORBIDDEN_FIELD");
  await rejects(() => svc.addItem(owner, "science-fair",
    photo({ sortOrder: 1 })), "FORBIDDEN_FIELD");
});

test("কর্মী ভূমিকা staffGrant থাকলেও সব পথে denied", async () => {
  const svc = new GalleryService(fullPorts);
  await restrictedAlbum(svc);
  for (const role of ["staff", "super_admin", "qa", "verifier",
    "support", "platform_admin", "guest"]) {
    const staff = { tenantId: "school-1", actorId: "st-1", role,
      staffGrant: true };
    code(() => svc.listAlbums(staff), "FORBIDDEN");
    code(() => svc.getAlbum(staff, "science-fair"), "FORBIDDEN");
    code(() => svc.publicAlbum(staff, "science-fair"), "FORBIDDEN");
    code(() => svc.createAlbum(staff, album({ slug: "staff-album" })),
      "FORBIDDEN");
    code(() => svc.stats(staff), "FORBIDDEN");
    code(() => svc.auditTrail(staff), "FORBIDDEN");
  }
  // সদস্যের গায়ে grant থাকলেও ক্ষমতা বাড়ে না।
  const granted = { ...member, staffGrant: true };
  code(() => svc.getAlbum(granted, "science-fair"), "NOT_FOUND");
  code(() => svc.stats(granted), "FORBIDDEN");
});

test("অন্য ভাড়াটের অ্যালবাম/ছবি সব পথে NOT_FOUND, তালিকায় আসে না", async () => {
  const svc = new GalleryService(fullPorts);
  const item = await restrictedAlbum(svc);
  svc.grantAccess(owner, "science-fair", { granteeUserId: "m-9" });
  code(() => svc.getAlbum(otherAdmin, "science-fair"), "NOT_FOUND");
  code(() => svc.getAlbum(otherMember, "science-fair"), "NOT_FOUND");
  code(() => svc.getItem(otherMember, "science-fair", item.itemId),
    "NOT_FOUND");
  code(() => svc.updateAlbum(otherAdmin, "science-fair",
    { titleBn: "দখল করা শিরোনাম" }), "NOT_FOUND");
  code(() => svc.withdrawAlbum(otherAdmin, "science-fair",
    { reason: "দখল চেষ্টা" }), "NOT_FOUND");
  code(() => svc.withdrawItem(otherAdmin, "science-fair",
    item.itemId, { reason: "দখল চেষ্টা" }), "NOT_FOUND");
  code(() => svc.listGrants(otherAdmin, "science-fair"), "NOT_FOUND");
  assert.equal(svc.listAlbums(otherMember).total, 0);
  assert.equal(svc.auditTrail(otherAdmin).total, 0);
  // অন্য ভাড়াটে একই slug-এ নিজের অ্যালবাম বানাতে পারে,
  // তাতে প্রথমটির কিছু বদলায় না।
  svc.createAlbum(otherMember, album());
  assert.equal(svc.getAlbum(owner, "science-fair").visibility,
    "restricted");
});

test("সীমিত অ্যালবামের ছবি সরাসরি লিংকে ফাঁস নয়: grant-হীন সদস্যের কাছে সূত্রই নেই", async () => {
  const svc = new GalleryService(fullPorts);
  const item = await restrictedAlbum(svc);
  code(() => svc.getAlbum(member, "science-fair"), "NOT_FOUND");
  code(() => svc.getItem(member, "science-fair", item.itemId),
    "NOT_FOUND");
  const listed = svc.listAlbums(member);
  assert.equal(listed.total, 0);
  assert.doesNotMatch(JSON.stringify(listed), /store:/);
  // মডারেটর দেখতে পারে, কিন্তু বিবরণ বদলাতে বা ছবি যোগ করতে নয়।
  assert.equal(svc.getAlbum(editor, "science-fair").items.length, 1);
  code(() => svc.updateAlbum(editor, "science-fair",
    { titleBn: "সম্পাদকের শিরোনাম" }), "NOT_FOUND");
  await rejects(() => svc.addItem(editor, "science-fair",
    photo({ contentDigest: digestOf("b") })), "NOT_FOUND");
  // অন্য সদস্য প্রকাশ/grant/reorder করতে পারে না।
  code(() => svc.publishAlbum(member, "science-fair", {}),
    "NOT_FOUND");
  code(() => svc.grantAccess(member, "science-fair",
    { granteeUserId: "m-1" }), "NOT_FOUND");
  code(() => svc.reorderItems(member, "science-fair",
    { orderedItemIds: [item.itemId] }), "NOT_FOUND");
});

test("ভুয়া ready নয়: পোর্টের অমিল/সূত্রহীন দাবিতে ছবি pending, দর্শকের কাছে নেই", async () => {
  for (const ports of [
    { storagePort: async () => ({ stored: true }),
      scanPort, variantPort },
    { storagePort: async ({ itemId }) => ({ stored: true, itemId,
        contentDigest: digestOf("b"), storageRef: "store:x" }),
      scanPort, variantPort },
    { storagePort, variantPort,
      scanPort: async ({ itemId, contentDigest }) => ({
        clean: true, metadataStripped: true, itemId,
        contentDigest }) },
  ]) {
    const svc = new GalleryService(ports);
    svc.createAlbum(owner, album({ intendedVisibility: "public" }));
    const item = await svc.addItem(owner, "science-fair", photo());
    assert.notEqual(item.status, "ready");
    assert.equal(item.mediaRef, null);
    code(() => svc.publishAlbum(owner, "science-fair", {}),
      "EMPTY_ALBUM");
    code(() => svc.getItem(member, "science-fair", item.itemId),
      "NOT_FOUND");
  }
});

test("শিশু সুরক্ষা এড়ানো যায় না: শ্রেণি বদল, প্রকাশ্য করা, সম্মতি বাদ — সব আটকায়", async () => {
  const svc = new GalleryService(fullPorts);
  const note = { safeguardingNoteBn: "অভিভাবকের লিখিত সম্মতি আছে",
    safeguardingNoteEn: "Written guardian consent on file" };
  svc.createAlbum(owner, album({ audienceClass: "child_directed",
    ...note }));
  code(() => svc.updateAlbum(owner, "science-fair",
    { audienceClass: "general" }), "CHILD_SAFETY");
  code(() => svc.updateAlbum(owner, "science-fair",
    { intendedVisibility: "public" }), "CHILD_SAFETY");
  await svc.addItem(owner, "science-fair",
    photo({ depictsChild: true, guardianConsent: true }));
  code(() => svc.publishAlbum(owner, "science-fair",
    { visibility: "public" }), "CHILD_SAFETY");
  // মালিক নিজে editor হলেও নিজের অ্যালবাম অনুমোদন নয়।
  const editorOwner = { tenantId: "school-1", actorId: "ow-1",
    role: "editor" };
  svc.publishAlbum(owner, "science-fair", {});
  code(() => svc.approveAlbum(editorOwner, "science-fair", {}),
    "SELF_REVIEW");
  code(() => svc.requestChanges(editorOwner, "science-fair",
    { reason: "নিজের পর্যালোচনা" }), "SELF_REVIEW");
  svc.approveAlbum(editor, "science-fair", {});
  // অনুমোদনের পরেও প্রকাশ্য করা যায় না, কড়া করা যায়।
  code(() => svc.publishAlbum(owner, "science-fair",
    { visibility: "public" }), "CHILD_SAFETY");
  assert.equal(svc.tightenAlbum(owner, "science-fair",
    { visibility: "draft" }).visibility, "draft");
});

test("ভুল ধরন, অতিরিক্ত বড়, ক্ষতিকর বিবরণ, যোগাযোগ ও গোপন তথ্য প্রত্যাখ্যান", async () => {
  const svc = new GalleryService(fullPorts);
  svc.createAlbum(owner, album());
  await rejects(() => svc.addItem(owner, "science-fair",
    photo({ mimeType: "image/svg+xml" })), "FILE_TYPE_NOT_ALLOWED");
  await rejects(() => svc.addItem(owner, "science-fair",
    photo({ mimeType: "application/pdf" })), "FILE_TYPE_NOT_ALLOWED");
  await rejects(() => svc.addItem(owner, "science-fair",
    photo({ byteSize: 25000001 })), "FILE_TOO_LARGE");
  await rejects(() => svc.addItem(owner, "science-fair",
    photo({ captionBn: "দেখুন https://evil.example/x" })),
    "PLAIN_TEXT_ONLY");
  await rejects(() => svc.addItem(owner, "science-fair",
    photo({ captionEn: "<script>alert(1)</script>" })),
    "PLAIN_TEXT_ONLY");
  await rejects(() => svc.addItem(owner, "science-fair",
    photo({ creditText: "যোগাযোগ: a@example.com" })),
    "CONTACT_NOT_ALLOWED");
  await rejects(() => svc.addItem(owner, "science-fair",
    photo({ licenseNote: "api_key: abcdef" })), "SECRET_IN_CONTENT");
  await rejects(() => svc.addItem(owner, "science-fair",
    photo({ fileName: "../secret.jpg" })), "VALIDATION");
  await rejects(() => svc.addItem(owner, "science-fair",
    photo({ contentDigest: "not-a-digest" })), "VALIDATION");
  // ব্যর্থ চেষ্টায় কোনো রেকর্ড তৈরি হয়নি।
  assert.equal(svc.getAlbum(owner, "science-fair").items.length, 0);
});

test("সীমা ও দ্বৈত জমা: অ্যালবাম/ছবির সীমা কার্যকর, ফেরত কপি বদলালে মূল অক্ষত", async () => {
  const svc = new GalleryService({ ...fullPorts,
    maxAlbumsPerTenant: 1, maxItemsPerAlbum: 1 });
  svc.createAlbum(owner, album());
  code(() => svc.createAlbum(owner, album({ slug: "second-album" })),
    "LIMIT_REACHED");
  const item = await svc.addItem(owner, "science-fair", photo());
  await rejects(() => svc.addItem(owner, "science-fair",
    photo({ fileName: "fair-2.jpg", contentDigest: digestOf("b") })),
    "LIMIT_REACHED");
  const view = svc.getAlbum(owner, "science-fair");
  view.items[0].captionBn = "বদলে দেওয়া";
  view.items[0].variants.length = 0;
  const again = svc.getAlbum(owner, "science-fair");
  assert.notEqual(again.items[0].captionBn, "বদলে দেওয়া");
  assert.equal(again.items[0].variants.length, 2);
  assert.equal(item.status, "ready");
});

test("পথ দিয়ে ভূমিকা/ভাড়াটে ঢোকানো যায় না; ত্রুটি দুই ভাষায়", async () => {
  const svc = new GalleryService(fullPorts);
  await restrictedAlbum(svc);
  const handle = createGalleryRoutes(svc);
  const forged = await handle({ method: "GET",
    path: "/api/platform/gallery/albums/science-fair",
    actor: member,
    body: { role: "tenant_admin", tenantId: "school-1" } });
  assert.equal(forged.status, 404);
  assert.equal(forged.body.error.code, "NOT_FOUND");
  assert.ok(forged.body.error.messages.bn);
  assert.ok(forged.body.error.messages.en);
  assert.equal(forged.body.screen.languageToggle.count, 1);
  for (const codeName of ["VALIDATION", "FORBIDDEN", "NOT_FOUND",
    "CHILD_SAFETY", "RIGHTS_CONFLICT", "MODULE_DISABLED"]) {
    const messages = errorMessages(codeName);
    assert.ok(messages.bn.length > 0);
    assert.ok(messages.en.length > 0);
  }
});

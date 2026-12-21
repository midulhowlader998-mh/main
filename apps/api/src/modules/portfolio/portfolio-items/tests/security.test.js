import { test } from "node:test";
import assert from "node:assert/strict";
import { createPortfolioItemService } from "../service.js";

const filePort = {
  inspectFile: async ({ fileRef }) => ({
    fileRef, kind: "image", mime: "image/png", sizeBytes: 1024,
    scanStatus: "clean", metadataStripped: true,
    contentHash: fileRef.startsWith("shared") ? "same-hash" : `hash-${fileRef}`,
  }),
  issueAccess: async ({ fileRef }) => ({ url: `https://files.example/${fileRef}` }),
};
const svc = (extra = {}) => createPortfolioItemService({ filePort, ...extra });
const base = (extra = {}) => ({
  tenantId: "t1", actorId: "creator1", creatorSlug: "rahim-design",
  titleBn: "লোগো নকশা", descriptionBn: "ব্র্যান্ডের লোগো।",
  category: "design", skills: ["logo"],
  rightsDeclaration: { basis: "own_work", declarationAccepted: true },
  ...extra,
});
const code = async (p) => { try { await p; return null; } catch (e) { return e.code; } };

test("tenant বিচ্ছিন্নতা: অন্য tenant-এ নমুনা, তালিকা, মাধ্যম, audit নেই", async () => {
  const s = svc();
  const { item } = await s.createItem(base());
  const { media } = await s.addMedia({
    tenantId: "t1", actorId: "creator1", itemId: item.itemId, fileRef: "f1", altBn: "লোগো",
  });
  s.publishItem({ tenantId: "t1", actorId: "creator1", itemId: item.itemId });
  assert.throws(
    () => s.getItem({ tenantId: "t2", actorId: null, itemId: item.itemId }),
    (e) => e.code === "NOT_FOUND",
  );
  assert.equal(s.listPublic({ tenantId: "t2", creatorSlug: "rahim-design" }).empty, true);
  assert.equal(await code(s.getMediaAccess({
    tenantId: "t2", actorId: null, itemId: item.itemId, mediaId: media.mediaId,
  })), "NOT_FOUND");
  assert.equal(s.listAudit({ tenantId: "t2", actorId: "creator1", isModerator: true }).entries.length, 0);
  assert.throws(
    () => s.reportItem({ tenantId: "t2", actorId: "buyer1", itemId: item.itemId, reason: "other" }),
    (e) => e.code === "NOT_FOUND",
  );
});

test("অন্যের নমুনা সম্পাদনা, প্রকাশ বা লুকানো যায় না; অস্তিত্বও ফাঁস নয়", async () => {
  const s = svc();
  const { item } = await s.createItem(base());
  for (const fn of [
    () => s.updateItem({ tenantId: "t1", actorId: "other", itemId: item.itemId, titleBn: "চুরি" }),
    () => s.publishItem({ tenantId: "t1", actorId: "other", itemId: item.itemId }),
    () => s.archiveItem({ tenantId: "t1", actorId: "other", itemId: item.itemId }),
    () => s.getItem({ tenantId: "t1", actorId: "other", itemId: item.itemId }),
  ]) {
    assert.throws(fn, (e) => e.code === "NOT_FOUND");
  }
});

test("যোগাযোগের তথ্য শিরোনাম, বিবরণ ও অভিযোগে ঢুকতে পারে না", async () => {
  const s = svc();
  assert.equal(await code(s.createItem(base({ descriptionBn: "মেসেজ করুন ০১৭১২৩৪৫৬৭৮" }))),
    "CONTACT_LEAK");
  assert.equal(await code(s.createItem(base({ titleBn: "কাজ দেখুন example.com" }))),
    "CONTACT_LEAK");
  const { item } = await s.createItem(base());
  assert.throws(
    () => s.reportItem({
      tenantId: "t1", actorId: "buyer1", itemId: item.itemId,
      reason: "other", details: "mail me at a@b.com",
    }),
    (e) => e.code === "CONTACT_LEAK",
  );
});

test("প্রকাশ্য উত্তরে গোপন ক্ষেত্র থাকে না", async () => {
  const s = svc();
  const { item } = await s.createItem(base({
    rightsDeclaration: {
      basis: "client_work_with_permission", declarationAccepted: true,
      permissionNote: "গোপন অনুমতির বিবরণ",
    },
  }));
  await s.addMedia({
    tenantId: "t1", actorId: "creator1", itemId: item.itemId,
    fileRef: "secret-ref", altBn: "লোগো",
  });
  s.publishItem({ tenantId: "t1", actorId: "creator1", itemId: item.itemId });
  const pub = JSON.stringify(s.listPublic({ tenantId: "t1", creatorSlug: "rahim-design" }));
  for (const leak of ["গোপন অনুমতির বিবরণ", "secret-ref", "creator1", "contentHash", "tenantId"]) {
    assert.equal(pub.includes(leak), false, leak);
  }
});

test("একই মাধ্যম অন্য মালিকের হলে অধিকার পতাকা; প্রকাশ বন্ধ, পরিচয় গোপন", async () => {
  const s = svc();
  const a = await s.createItem(base());
  await s.addMedia({
    tenantId: "t1", actorId: "creator1", itemId: a.item.itemId, fileRef: "shared-a", altBn: "লোগো",
  });
  const b = await s.createItem(base({
    actorId: "creator2", creatorSlug: "karim-design",
    titleBn: "আমার লোগো", descriptionBn: "নিজের বলে দাবি।",
  }));
  const added = await s.addMedia({
    tenantId: "t1", actorId: "creator2", itemId: b.item.itemId, fileRef: "shared-b", altBn: "লোগো",
  });
  assert.equal(added.item.rightsFlag, "duplicate_media_other_owner");
  assert.equal(JSON.stringify(added.item).includes("creator1"), false);
  assert.throws(
    () => s.publishItem({ tenantId: "t1", actorId: "creator2", itemId: b.item.itemId }),
    (e) => e.code === "RIGHTS_REVIEW_REQUIRED",
  );
  assert.throws(
    () => s.clearRightsFlag({
      tenantId: "t1", actorId: "creator2", isModerator: true,
      itemId: b.item.itemId, reason: "নিজেই ছাড়",
    }),
    (e) => e.code === "FORBIDDEN",
  );
  const cleared = s.clearRightsFlag({
    tenantId: "t1", actorId: "mod1", isModerator: true,
    itemId: b.item.itemId, reason: "প্রমাণ যাচাই হয়েছে",
  });
  assert.equal(cleared.item.rightsFlag, null);
});

test("ব্যক্তিগত নমুনা প্রকাশিত হলেও প্রকাশ্য তালিকা ও মাধ্যমে নেই", async () => {
  const s = svc();
  const { item } = await s.createItem(base({ visibility: "private" }));
  const { media } = await s.addMedia({
    tenantId: "t1", actorId: "creator1", itemId: item.itemId, fileRef: "f1", altBn: "লোগো",
  });
  s.publishItem({ tenantId: "t1", actorId: "creator1", itemId: item.itemId });
  assert.equal(s.listPublic({ tenantId: "t1", creatorSlug: "rahim-design" }).empty, true);
  assert.equal(await code(s.getMediaAccess({
    tenantId: "t1", actorId: "buyer1", itemId: item.itemId, mediaId: media.mediaId,
  })), "NOT_FOUND");
});

test("audit বাংলা ও ইংরেজিতে, লেখার বিষয়বস্তু ছাড়া; অন্যের audit দেখা যায় না", async () => {
  const s = svc();
  const { item } = await s.createItem(base());
  s.publishItem({ tenantId: "t1", actorId: "creator1", itemId: item.itemId });
  const mine = s.listAudit({ tenantId: "t1", actorId: "creator1" }).entries;
  assert.equal(mine.length, 2);
  assert.ok(mine[0].messages.bn && mine[0].messages.en);
  assert.equal(JSON.stringify(mine).includes("লোগো নকশা"), false);
  assert.equal(s.listAudit({ tenantId: "t1", actorId: "other" }).entries.length, 0);
});

test("idempotency ও সংস্করণ সংঘাত; বন্ধ থাকলেও লুকানো নিরাপত্তা-প্রস্থান খোলা", async () => {
  const s = svc();
  const first = await s.createItem(base({ idempotencyKey: "k1" }));
  const replay = await s.createItem(base({ idempotencyKey: "k1" }));
  assert.equal(replay.item.itemId, first.item.itemId);
  assert.equal(replay.idempotentReplay, true);
  s.publishItem({ tenantId: "t1", actorId: "creator1", itemId: first.item.itemId });
  assert.throws(
    () => s.hideItem({
      tenantId: "t1", actorId: "creator1", itemId: first.item.itemId, expectedVersion: 1,
    }),
    (e) => e.code === "VERSION_CONFLICT",
  );
  s.setFlag({ actorId: "mod1", isModerator: true, flag: "publishing", enabled: false });
  s.setFlag({ actorId: "mod1", isModerator: true, flag: "items", enabled: false });
  const hidden = s.hideItem({ tenantId: "t1", actorId: "creator1", itemId: first.item.itemId });
  assert.equal(hidden.item.status, "hidden");
  assert.equal(await code(s.createItem(base({ titleBn: "নতুন" }))), "MODULE_DISABLED");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { createPortfolioItemService } from "../service.js";
import { createPortfolioItemRoutes } from "../routes.js";
import { portfolioPublicScreen, portfolioEditorScreen } from "../screen.js";

const filePort = {
  inspectFile: async ({ fileRef }) => ({
    fileRef, kind: "image", mime: "image/png", sizeBytes: 1024,
    scanStatus: "clean", metadataStripped: true, contentHash: `hash-${fileRef}`,
  }),
  issueAccess: async ({ fileRef }) => ({ url: `https://files.example/${fileRef}` }),
};
const verifiedWorkPort = {
  verifyCompletedWork: async ({ tenantId, ownerId, workRef }) => ({
    verified: true, tenantId, ownerId, workRef,
    clientConfidential: false, clientConsent: true,
  }),
};
const svc = (extra = {}) => createPortfolioItemService({ filePort, verifiedWorkPort, ...extra });
const base = (extra = {}) => ({
  tenantId: "t1", actorId: "creator1", creatorSlug: "rahim-design",
  titleBn: "লোগো নকশা", titleEn: "Logo design",
  descriptionBn: "একটি ব্র্যান্ডের লোগো ও রঙের ব্যবস্থা।",
  descriptionEn: "Logo and colour system for a brand.",
  roleBn: "প্রধান নকশাকার", roleEn: "Lead designer",
  category: "design", skills: ["Logo", "branding"],
  rightsDeclaration: { basis: "own_work", declarationAccepted: true },
  ...extra,
});
const code = async (p) => { try { await p; return null; } catch (e) { return e.code; } };

test("মূল প্রবাহ: নমুনা যোগ, প্রকাশ, প্রকাশ্য তালিকায় ক্রমসহ দেখা", async () => {
  const s = svc();
  const { item } = await s.createItem(base());
  assert.equal(item.status, "draft");
  assert.equal(item.badge, null);
  assert.equal(s.listPublic({ tenantId: "t1", creatorSlug: "rahim-design" }).empty, true);
  s.publishItem({ tenantId: "t1", actorId: "creator1", itemId: item.itemId });
  const pub = s.listPublic({ tenantId: "t1", creatorSlug: "rahim-design" });
  assert.equal(pub.items.length, 1);
  assert.equal(pub.items[0].titleBn, "লোগো নকশা");
  assert.equal(pub.items[0].rightsBasis, "own_work");
  assert.equal("rights" in pub.items[0], false);
});

test("অধিকার ঘোষণা ছাড়া বা সম্মতি ছাড়া নমুনা হয় না", async () => {
  const s = svc();
  assert.equal(await code(s.createItem(base({ rightsDeclaration: undefined }))),
    "RIGHTS_DECLARATION_REQUIRED");
  assert.equal(await code(s.createItem(base({
    rightsDeclaration: { basis: "own_work", declarationAccepted: false },
  }))), "RIGHTS_DECLARATION_REQUIRED");
  assert.equal(await code(s.createItem(base({
    rightsDeclaration: { basis: "licensed", declarationAccepted: true },
  }))), "RIGHTS_DECLARATION_REQUIRED");
  const ok = await s.createItem(base({
    rightsDeclaration: {
      basis: "licensed", declarationAccepted: true,
      permissionNote: "লাইসেন্স নথি নিজের কাছে আছে।",
    },
  }));
  assert.equal(ok.item.rights.basis, "licensed");
});

test("যাচাই-চিহ্ন শুধু port থেকে; port না থাকলে 503, ভুয়া চিহ্ন নয়", async () => {
  const noPort = createPortfolioItemService({ filePort });
  await assert.rejects(
    noPort.createItem(base({ source: "platform_completed", completedWorkRef: "w1" })),
    (e) => e.code === "VERIFIED_WORK_UNAVAILABLE" && e.status === 503,
  );
  assert.equal(noPort.listMine({ tenantId: "t1", actorId: "creator1" }).empty, true);
  const s = svc();
  const { item } = await s.createItem(base({ source: "platform_completed", completedWorkRef: "w1" }));
  assert.equal(item.badge, "verified_platform_work");
  const lying = svc({
    verifiedWorkPort: {
      verifyCompletedWork: async () => ({
        verified: true, tenantId: "t1", ownerId: "someone-else", workRef: "w1",
      }),
    },
  });
  assert.equal(await code(lying.createItem(base({
    source: "platform_completed", completedWorkRef: "w1",
  }))), "VERIFIED_WORK_MISMATCH");
});

test("নিজে badge, rating বা আয়ের ক্ষেত্র পাঠালে বাতিল", async () => {
  const s = svc();
  for (const extra of [{ badge: "verified_platform_work" }, { rating: 5 }, { earnings: 1000 }]) {
    assert.equal(await code(s.createItem(base(extra))), "FORBIDDEN_FIELD");
  }
});

test("ক্লায়েন্টের নাম সম্মতি ছাড়া রাখা যায় না; সম্মতিতে প্রকাশ্য হয়", async () => {
  const s = svc();
  assert.equal(await code(s.createItem(base({ clientDisplayName: "একটি কোম্পানি" }))),
    "CLIENT_CONSENT_REQUIRED");
  const { item } = await s.createItem(base({
    clientDisplayName: "একটি কোম্পানি", clientNameConsent: true,
  }));
  s.publishItem({ tenantId: "t1", actorId: "creator1", itemId: item.itemId });
  assert.equal(
    s.listPublic({ tenantId: "t1", creatorSlug: "rahim-design" }).items[0].clientDisplayName,
    "একটি কোম্পানি",
  );
});

test("গোপন ক্লায়েন্ট কাজে port-সম্মতি ছাড়া প্রকাশ হয় না", async () => {
  const s = svc({
    verifiedWorkPort: {
      verifyCompletedWork: async ({ tenantId, ownerId, workRef }) => ({
        verified: true, tenantId, ownerId, workRef,
        clientConfidential: true, clientConsent: false,
      }),
    },
  });
  const { item } = await s.createItem(base({ source: "platform_completed", completedWorkRef: "w9" }));
  assert.throws(
    () => s.publishItem({ tenantId: "t1", actorId: "creator1", itemId: item.itemId }),
    (e) => e.code === "CLIENT_CONSENT_REQUIRED",
  );
});

test("মাধ্যম শুধু file port দিয়ে; unbound হলে 503, খারাপ ফাইল বাতিল", async () => {
  const noPort = createPortfolioItemService({ verifiedWorkPort });
  const { item } = await noPort.createItem(base());
  await assert.rejects(
    noPort.addMedia({
      tenantId: "t1", actorId: "creator1", itemId: item.itemId,
      fileRef: "f1", altBn: "লোগোর ছবি",
    }),
    (e) => e.code === "FILE_PORT_UNAVAILABLE" && e.status === 503,
  );
  const bad = svc({
    filePort: {
      inspectFile: async ({ fileRef }) => ({
        fileRef, kind: "image", mime: "image/png", sizeBytes: 10,
        scanStatus: "infected", metadataStripped: false, contentHash: "h",
      }),
    },
  });
  const b = await bad.createItem(base());
  assert.equal(await code(bad.addMedia({
    tenantId: "t1", actorId: "creator1", itemId: b.item.itemId, fileRef: "f1", altEn: "logo",
  })), "FILE_REJECTED");
  const s = svc();
  const ok = await s.createItem(base());
  const added = await s.addMedia({
    tenantId: "t1", actorId: "creator1", itemId: ok.item.itemId, fileRef: "f1", altBn: "লোগো",
  });
  assert.equal(added.media.kind, "image");
  assert.equal(JSON.stringify(added.item).includes("fileRef"), false);
});

test("লুকানো ও খসড়া নমুনার মাধ্যম সরাসরি পথেও মেলে না", async () => {
  const s = svc();
  const { item } = await s.createItem(base());
  const { media } = await s.addMedia({
    tenantId: "t1", actorId: "creator1", itemId: item.itemId, fileRef: "f1", altBn: "লোগো",
  });
  const guest = { tenantId: "t1", actorId: null, itemId: item.itemId, mediaId: media.mediaId };
  assert.equal(await code(s.getMediaAccess(guest)), "NOT_FOUND");
  s.publishItem({ tenantId: "t1", actorId: "creator1", itemId: item.itemId });
  assert.match((await s.getMediaAccess(guest)).url, /^https:\/\//);
  s.hideItem({ tenantId: "t1", actorId: "creator1", itemId: item.itemId });
  assert.equal(await code(s.getMediaAccess(guest)), "NOT_FOUND");
  const owner = await s.getMediaAccess({ ...guest, actorId: "creator1" });
  assert.match(owner.url, /^https:\/\//);
});

test("মাধ্যম মুছলে প্রকাশ্য পর্দায় ভাঙা ছবি নয়, সৎ placeholder", async () => {
  const s = svc();
  const { item } = await s.createItem(base());
  const { media } = await s.addMedia({
    tenantId: "t1", actorId: "creator1", itemId: item.itemId, fileRef: "f1", altBn: "লোগো",
  });
  s.publishItem({ tenantId: "t1", actorId: "creator1", itemId: item.itemId });
  s.removeMedia({ tenantId: "t1", actorId: "creator1", itemId: item.itemId, mediaId: media.mediaId });
  const screen = portfolioPublicScreen(
    s.listPublic({ tenantId: "t1", creatorSlug: "rahim-design" }), "bn",
  );
  assert.equal(screen.cards[0].media[0].placeholder, "কোনো মাধ্যম নেই");
});

test("একই নমুনা আবার যোগ করলে দ্বৈত হিসেবে বাতিল; সীমা পেরোলে বার্তা", async () => {
  const s = svc({ limits: { maxItemsPerOwner: 1 } });
  await s.createItem(base());
  assert.equal(await code(s.createItem(base())), "DUPLICATE_ITEM");
  assert.equal(await code(s.createItem(base({ titleBn: "অন্য কাজ", titleEn: "Other" }))),
    "ITEM_LIMIT");
});

test("ক্রম বদল শুধু নিজের সক্রিয় নমুনার হুবহু বিন্যাসে", async () => {
  const s = svc();
  const a = await s.createItem(base());
  const b = await s.createItem(base({ titleBn: "ওয়েব নকশা", titleEn: "Web design" }));
  s.publishItem({ tenantId: "t1", actorId: "creator1", itemId: a.item.itemId });
  s.publishItem({ tenantId: "t1", actorId: "creator1", itemId: b.item.itemId });
  s.reorderItems({ tenantId: "t1", actorId: "creator1", itemIds: [b.item.itemId, a.item.itemId] });
  const pub = s.listPublic({ tenantId: "t1", creatorSlug: "rahim-design" });
  assert.deepEqual(pub.items.map((i) => i.itemId), [b.item.itemId, a.item.itemId]);
  assert.throws(
    () => s.reorderItems({ tenantId: "t1", actorId: "creator1", itemIds: [a.item.itemId] }),
    (e) => e.code === "VALIDATION",
  );
});

test("অভিযোগে প্রমাণ সংরক্ষিত, সম্পাদনা বন্ধ, মডারেশন লুকায় ও ফেরায়", async () => {
  const s = svc();
  const { item } = await s.createItem(base());
  s.publishItem({ tenantId: "t1", actorId: "creator1", itemId: item.itemId });
  const { report } = s.reportItem({
    tenantId: "t1", actorId: "buyer1", itemId: item.itemId, reason: "not_own_work",
  });
  assert.ok(report.evidence.contentHash);
  assert.throws(
    () => s.updateItem({
      tenantId: "t1", actorId: "creator1", itemId: item.itemId, titleBn: "বদলানো",
    }),
    (e) => e.code === "REPORT_OPEN",
  );
  assert.throws(
    () => s.resolveReport({
      tenantId: "t1", actorId: "creator1", isModerator: true,
      reportId: report.id, action: "dismiss",
    }),
    (e) => e.code === "FORBIDDEN",
  );
  const resolved = s.resolveReport({
    tenantId: "t1", actorId: "mod1", isModerator: true, reportId: report.id, action: "hide",
  });
  assert.equal(resolved.item.status, "moderation_hidden");
  assert.equal(s.listPublic({ tenantId: "t1", creatorSlug: "rahim-design" }).empty, true);
  assert.throws(
    () => s.publishItem({ tenantId: "t1", actorId: "creator1", itemId: item.itemId }),
    (e) => e.code === "INVALID_STATE",
  );
  const restored = s.moderationRestore({
    tenantId: "t1", actorId: "mod1", isModerator: true, itemId: item.itemId,
  });
  assert.equal(restored.item.status, "hidden");
});

test("বাংলা ও ইংরেজি পর্দা: চিহ্নের লেবেল, খালি অবস্থা, মোবাইল কার্ড", async () => {
  const s = svc();
  const emptyBn = portfolioEditorScreen(s.listMine({ tenantId: "t1", actorId: "creator1" }), "bn");
  assert.equal(emptyBn.emptyState, "এখনো কোনো নমুনা নেই।");
  assert.equal(emptyBn.layout, "mobile_single_column");
  const { item } = await s.createItem(base({ source: "platform_completed", completedWorkRef: "w1" }));
  s.publishItem({ tenantId: "t1", actorId: "creator1", itemId: item.itemId });
  const list = s.listPublic({ tenantId: "t1", creatorSlug: "rahim-design" });
  assert.match(portfolioPublicScreen(list, "bn").cards[0].badgeLabel, /যাচাই করা/);
  assert.match(portfolioPublicScreen(list, "en").cards[0].badgeLabel, /verified/);
  assert.equal(portfolioPublicScreen(list, "en").cards[0].title, "Logo design");
});

test("route: session পরিচয়ই সত্য, body-র ছদ্ম পরিচয় উপেক্ষিত", async () => {
  const s = svc();
  const handle = createPortfolioItemRoutes(s);
  const created = await handle({
    method: "POST", path: "/api/me/portfolio",
    context: { tenantId: "t1", actorId: "creator1", locale: "bn" },
    body: { ...base(), tenantId: "t2", actorId: "attacker" },
  });
  assert.equal(created.status, 201);
  const itemId = created.body.data.item.itemId;
  const pub = await handle({
    method: "GET", path: "/api/creators/rahim-design/portfolio",
    context: { tenantId: "t1", actorId: null, locale: "en" },
  });
  assert.equal(pub.body.data.list.empty, true);
  const spoof = await handle({
    method: "POST", path: `/api/portfolio-items/${itemId}/publish`,
    context: { tenantId: "t1", actorId: "attacker", locale: "bn" },
    body: { actorId: "creator1" },
  });
  assert.equal(spoof.status, 404);
  assert.equal(spoof.body.error.code, "NOT_FOUND");
});

// ধাপ ৯০১–৯০৫ QA: মূল প্রবাহের পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CompanySiteService, COMPANY_ROLES, SITE_STATES,
  VISIBILITIES, CLAIM_KINDS, CHANNEL_TYPES, RESERVED_SLUGS }
  from "../service.js";
import { companySiteScreen } from "../screen.js";
import { createCompanySiteRoutes, COMPANY_SITE_ROUTES }
  from "../routes.js";

const admin = { tenantId: "org-1", actorId: "ta-1", role: "tenant_admin" };
const editor = { tenantId: "org-1", actorId: "ed-1", role: "editor" };
const viewer = { tenantId: "org-1", actorId: "v-1", role: "viewer" };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
const rejects = async (fn, expected) => assert.rejects(fn,
  (e) => e.code === expected);
const def = (over = {}) => ({
  slug: "acme-digital", displayNameBn: "অ্যাকমি ডিজিটাল",
  displayNameEn: "Acme Digital",
  taglineBn: "ডিজিটাল সেবা সহজভাবে",
  taglineEn: "Digital services, simply",
  aboutBn: "আমরা ডিজিটাল সেবা দিই।",
  aboutEn: "We provide digital services.",
  foundedYear: 2020, logoFileId: "media:logo-1",
  logoSizeBytes: 2048, ...over });
const serviceDef = (over = {}) => ({
  serviceId: "web-care", titleBn: "ওয়েব যত্ন",
  titleEn: "Web care", summaryBn: "সাইটের নিয়মিত যত্ন",
  summaryEn: "Regular site care",
  bodyBn: "আমরা সাইট হালনাগাদ রাখি।",
  bodyEn: "We keep sites updated.", sortOrder: 1,
  visibility: "public", ...over });
const memberDef = (over = {}) => ({
  memberId: "member-1", personNameBn: "রফিক হাসান",
  personNameEn: "Rafik Hasan", roleTitleBn: "প্রধান",
  roleTitleEn: "Lead", bioBn: "দীর্ঘ অভিজ্ঞতা।",
  bioEn: "Long experience.", consentFlag: true,
  visibility: "public", ...over });
const ports = {
  storagePort: async ({ tenantId, fileId }) => ({
    verified: true, tenantId, fileId,
    sizeBytes: fileId === "media:logo-1" ? 2048 : 1024 }),
  domainPort: async ({ slug, revision, contentHash }) => ({
    domainBound: true, slug, revision, contentHash,
    domainRef: `dom:${slug}` }),
  publishPort: async ({ slug, revision, contentHash }) => ({
    published: true, slug, revision, contentHash,
    publicationRef: `pub:${slug}:${revision}` }),
};
function draft(svc, over = {}) {
  svc.createSite(admin, def(over));
  svc.saveService(editor, over.slug ?? "acme-digital", serviceDef());
}
async function published(svc, over = {}) {
  draft(svc, over);
  svc.submitSite(editor, over.slug ?? "acme-digital", {});
  return svc.publishSite(admin, over.slug ?? "acme-digital", {});
}

test("গণনা বাঁধা: ভূমিকা ৩, অবস্থা ৫, দৃশ্যমানতা ২, দাবি ৪, মাধ্যম ৪, পথ ২১", () => {
  assert.equal(COMPANY_ROLES.length, 3);
  assert.equal(SITE_STATES.length, 5);
  assert.equal(VISIBILITIES.length, 2);
  assert.equal(CLAIM_KINDS.length, 4);
  assert.equal(CHANNEL_TYPES.length, 4);
  assert.equal(COMPANY_SITE_ROUTES.length, 21);
  assert.ok(RESERVED_SLUGS.includes("admin"));
});

test("পুরো প্রবাহ: তৈরি, সেবা, দল, মোবাইল-পূর্বদর্শন, জমা, প্রকাশ, প্রকাশ্য পড়া", async () => {
  const svc = new CompanySiteService(ports);
  const created = svc.createSite(admin, def());
  assert.equal(created.status, "draft");
  assert.equal(created.contentRevision, 1);
  code(() => svc.getPublicSite("acme-digital"), "NOT_FOUND");
  svc.saveService(editor, "acme-digital", serviceDef());
  svc.saveTeamMember(editor, "acme-digital", memberDef());
  const preview = svc.preview(editor, "acme-digital",
    { viewport: "mobile" });
  assert.equal(preview.viewport, "mobile");
  assert.equal(preview.publicPreview.services.length, 1);
  assert.equal(preview.publicPreview.team.length, 1);
  code(() => svc.preview(viewer, "acme-digital", {}), "FORBIDDEN");
  svc.submitSite(editor, "acme-digital", {});
  const pub = await svc.publishSite(admin, "acme-digital", {});
  assert.equal(pub.status, "published");
  assert.ok(pub.publicationRef);
  assert.ok(pub.domainRef);
  assert.equal(pub.hasUnpublishedChanges, false);
  const read = svc.getPublicSite("acme-digital");
  assert.equal(read.services.length, 1);
  assert.equal(read.team[0].personNameBn, "রফিক হাসান");
  assert.equal(read.tenantId, undefined);
  const again = await svc.publishSite(admin, "acme-digital", {});
  assert.equal(again.alreadyPublished, true);
});

test("খসড়া ও প্রকাশিত আলাদা: খসড়া বদলালে দর্শক পুরোনো রূপই দেখে", async () => {
  const svc = new CompanySiteService(ports);
  await published(svc);
  svc.saveService(editor, "acme-digital",
    serviceDef({ titleBn: "নতুন সেবা", titleEn: "New service" }));
  const site = svc.getSite(admin, "acme-digital");
  assert.equal(site.hasUnpublishedChanges, true);
  assert.equal(site.status, "published");
  assert.equal(svc.getPublicSite("acme-digital")
    .services[0].titleBn, "ওয়েব যত্ন");
  svc.submitSite(editor, "acme-digital", {});
  await svc.publishSite(admin, "acme-digital", {});
  assert.equal(svc.getPublicSite("acme-digital")
    .services[0].titleBn, "নতুন সেবা");
});

test("পোর্ট অসংযুক্ত: publish_pending, জনসমক্ষে অস্তিত্বহীন, domain দাবি নেই", async () => {
  const svc = new CompanySiteService();
  draft(svc);
  svc.submitSite(editor, "acme-digital", {});
  const pub = await svc.publishSite(admin, "acme-digital", {});
  assert.equal(pub.status, "publish_pending");
  assert.equal(pub.publicationStatus, "pending_storage_unbound");
  assert.equal(pub.publicationRef, null);
  assert.equal(pub.domainRef, null);
  code(() => svc.getPublicSite("acme-digital"), "NOT_FOUND");
  const stats = svc.stats(admin);
  assert.equal(stats.publishPending, 1);
  assert.equal(stats.published, 0);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
});

test("domain ও publish পোর্টের অস্বীকার/অমিলে pending, পুরোনো রূপ অক্ষত", async () => {
  for (const over of [
    { domainPort: null },
    { domainPort: async () => ({ domainBound: false }) },
    { domainPort: async () => ({ domainBound: true,
      slug: "other-site", domainRef: "dom:other" }) },
    { publishPort: null },
    { publishPort: async () => ({ published: false }) },
    { publishPort: async () => { throw new Error("down"); } },
    { publishPort: async () => ({ published: true }) },
  ]) {
    const svc = new CompanySiteService({ ...ports, ...over });
    draft(svc);
    svc.submitSite(editor, "acme-digital", {});
    const pub = await svc.publishSite(admin, "acme-digital", {});
    assert.equal(pub.status, "publish_pending");
    assert.equal(pub.publicationRef, null);
    assert.equal(pub.domainRef, null);
    code(() => svc.getPublicSite("acme-digital"), "NOT_FOUND");
  }
});

test("লোগো যাচাই ব্যর্থ বা অন্য ভাড়াটের ফাইলে প্রকাশ আটকে pending", async () => {
  for (const storagePort of [
    async () => ({ verified: false }),
    async ({ fileId }) => ({ verified: true, fileId,
      tenantId: "org-2", sizeBytes: 2048 }),
    async ({ fileId }) => ({ verified: true, fileId,
      tenantId: "org-1", sizeBytes: 999 }),
  ]) {
    const svc = new CompanySiteService({ ...ports, storagePort });
    draft(svc);
    svc.submitSite(editor, "acme-digital", {});
    const pub = await svc.publishSite(admin, "acme-digital", {});
    assert.equal(pub.status, "publish_pending");
    assert.match(pub.publicationStatus, /^pending_storage_/);
  }
  const noLogo = new CompanySiteService(ports);
  noLogo.createSite(admin, def({ logoFileId: undefined,
    logoSizeBytes: undefined }));
  noLogo.saveService(editor, "acme-digital", serviceDef());
  code(() => noLogo.submitSite(editor, "acme-digital", {}),
    "LOGO_REQUIRED");
});

test("খালি সেবা-তালিকা ও লুকানো সেবায় জমা আটকায়", () => {
  const svc = new CompanySiteService(ports);
  svc.createSite(admin, def());
  code(() => svc.submitSite(editor, "acme-digital", {}),
    "EMPTY_SERVICES");
  svc.saveService(editor, "acme-digital",
    serviceDef({ visibility: "hidden" }));
  code(() => svc.submitSite(editor, "acme-digital", {}),
    "EMPTY_SERVICES");
});

test("slug দ্বন্দ্ব: অন্য ভাড়াটে নিলেও স্পষ্ট বার্তা, হুবহু দ্বৈতে একই ফল", () => {
  const svc = new CompanySiteService(ports);
  svc.createSite(admin, def());
  const again = svc.createSite(admin, def());
  assert.equal(again.alreadyExists, true);
  code(() => svc.createSite(admin,
    def({ displayNameBn: "অন্য নাম" })), "SLUG_EXISTS");
  const other = { tenantId: "org-2", actorId: "ta-9",
    role: "tenant_admin" };
  code(() => svc.createSite(other, def()), "SLUG_EXISTS");
  code(() => svc.createSite(admin, def({ slug: "admin" })),
    "SLUG_RESERVED");
});

test("সম্মতি ছাড়া সদস্য প্রকাশ্য নয়, লুকানো সদস্য প্রকাশ্য রূপে আসে না", async () => {
  const svc = new CompanySiteService(ports);
  draft(svc);
  code(() => svc.saveTeamMember(editor, "acme-digital",
    memberDef({ consentFlag: false })), "CONSENT_REQUIRED");
  svc.saveTeamMember(editor, "acme-digital",
    memberDef({ consentFlag: false, visibility: "hidden" }));
  svc.saveTeamMember(editor, "acme-digital",
    memberDef({ memberId: "member-2" }));
  svc.submitSite(editor, "acme-digital", {});
  await svc.publishSite(admin, "acme-digital", {});
  const read = svc.getPublicSite("acme-digital");
  assert.equal(read.team.length, 1);
  assert.equal(read.team[0].memberId, "member-2");
});

test("প্রমাণ ছাড়া দাবি প্রকাশ্য নয়; প্রমাণসহ দাবি প্রকাশ্য রূপে যায়", async () => {
  const svc = new CompanySiteService(ports);
  draft(svc);
  for (const kind of CLAIM_KINDS)
    code(() => svc.saveClaim(editor, "acme-digital", {
      claimId: `claim-${kind}`, kind, textBn: "বড় দাবি",
      textEn: "Big claim", visibility: "public" }),
    "CLAIM_EVIDENCE_REQUIRED");
  svc.saveClaim(editor, "acme-digital", {
    claimId: "claim-hidden", kind: "customer_count",
    textBn: "অনেক গ্রাহক", textEn: "Many customers",
    visibility: "hidden" });
  svc.saveClaim(editor, "acme-digital", {
    claimId: "claim-cert", kind: "certificate",
    textBn: "সনদ পেয়েছি", textEn: "Certified",
    evidenceRef: "evidence:cert-1", visibility: "public" });
  svc.submitSite(editor, "acme-digital", {});
  await svc.publishSite(admin, "acme-digital", {});
  const read = svc.getPublicSite("acme-digital");
  assert.equal(read.claims.length, 1);
  assert.equal(read.claims[0].claimId, "claim-cert");
});

test("যোগাযোগ-তথ্য শুধু আড়াল করা; ব্যক্তিগত ফোন-ইমেইল আটকায়", async () => {
  const svc = new CompanySiteService(ports);
  draft(svc);
  code(() => svc.saveChannel(editor, "acme-digital", {
    channelId: "phone-1", channelType: "phone",
    labelBn: "ফোন", labelEn: "Phone",
    valueMasked: "+8801712345678", isPublic: true }),
  "PRIVATE_CONTACT");
  code(() => svc.saveChannel(editor, "acme-digital", {
    channelId: "mail-1", channelType: "email",
    labelBn: "ইমেইল", labelEn: "Email",
    valueMasked: "owner@example.com", isPublic: true }),
  "PRIVATE_CONTACT");
  svc.saveChannel(editor, "acme-digital", {
    channelId: "phone-1", channelType: "phone",
    labelBn: "ফোন", labelEn: "Phone",
    valueMasked: "+88017***5678", isPublic: true });
  svc.saveChannel(editor, "acme-digital", {
    channelId: "addr-1", channelType: "address",
    labelBn: "ঠিকানা", labelEn: "Address",
    valueMasked: "ঢাকা ***", isPublic: false });
  svc.submitSite(editor, "acme-digital", {});
  await svc.publishSite(admin, "acme-digital", {});
  const read = svc.getPublicSite("acme-digital");
  assert.equal(read.channels.length, 1);
  assert.equal(read.channels[0].valueMasked, "+88017***5678");
});

test("যোগাযোগ ফরম: ইনবক্সে জমা, বিজ্ঞপ্তি pending, দ্বৈতে একই বার্তা", async () => {
  const svc = new CompanySiteService(ports);
  await published(svc);
  const msg = { senderName: "সুমন", senderEmail: "sumon@example.com",
    subject: "সেবা জানতে চাই", message: "বিস্তারিত জানাবেন।",
    idempotencyKey: "key-1" };
  const sent = await svc.submitContact("acme-digital", msg);
  assert.equal(sent.messageStatus, "stored_in_inbox");
  assert.equal(sent.notificationStatus, "pending_port_unbound");
  const again = await svc.submitContact("acme-digital", msg);
  assert.equal(again.alreadyStored, true);
  assert.equal(again.messageId, sent.messageId);
  const inbox = svc.listMessages(editor, "acme-digital");
  assert.equal(inbox.total, 1);
  const read = svc.markMessageRead(editor, "acme-digital",
    sent.messageId);
  assert.equal(read.readStatus, "read");
  code(() => svc.listMessages(viewer, "acme-digital"), "FORBIDDEN");
});

test("যোগাযোগ বিজ্ঞপ্তি পোর্ট নিশ্চিত করলেই notified", async () => {
  const svc = new CompanySiteService({ ...ports,
    contactPort: async ({ messageId }) => ({
      notified: true, messageId,
      notificationRef: `note:${messageId}` }) });
  await published(svc);
  const sent = await svc.submitContact("acme-digital", {
    senderName: "সুমন", senderEmail: "sumon@example.com",
    subject: "প্রশ্ন", message: "জানতে চাই।",
    idempotencyKey: "key-9" });
  assert.equal(sent.notificationStatus, "notified");
});

test("স্প্যাম: honeypot, হুবহু পুনরাবৃত্তি ও লিংক আটকায়, খসড়ায় ফরম নয়", async () => {
  const svc = new CompanySiteService(ports);
  draft(svc);
  await rejects(() => svc.submitContact("acme-digital", {
    senderName: "সুমন", senderEmail: "sumon@example.com",
    subject: "প্রশ্ন", message: "জানতে চাই।",
    idempotencyKey: "key-0" }), "NOT_FOUND");
  svc.submitSite(editor, "acme-digital", {});
  await svc.publishSite(admin, "acme-digital", {});
  const base = { senderName: "স্প্যামার",
    senderEmail: "spam@example.com", subject: "অফার",
    message: "একই বার্তা বারবার।" };
  await rejects(() => svc.submitContact("acme-digital",
    { ...base, idempotencyKey: "s-0", honeypot: "bot" }),
  "SPAM_REJECTED");
  for (let i = 1; i <= 3; i++)
    await svc.submitContact("acme-digital",
      { ...base, idempotencyKey: `s-${i}` });
  await rejects(() => svc.submitContact("acme-digital",
    { ...base, idempotencyKey: "s-4" }), "SPAM_REJECTED");
  await rejects(() => svc.submitContact("acme-digital", {
    ...base, senderEmail: "other@example.com",
    message: "দেখুন https://example.com", idempotencyKey: "s-5" }),
  "PLAIN_TEXT_ONLY");
  assert.equal(svc.listMessages(admin, "acme-digital").total, 3);
});

test("একসঙ্গে সম্পাদনায় সংস্করণ-দ্বন্দ্ব, তথ্য অপরিবর্তিত", () => {
  const svc = new CompanySiteService(ports);
  draft(svc);
  const rev = svc.getSite(admin, "acme-digital").revision;
  svc.updateSite(editor, "acme-digital",
    { taglineBn: "নতুন ট্যাগলাইন", expectedRevision: rev });
  code(() => svc.updateSite(editor, "acme-digital",
    { taglineBn: "আরেকটি ট্যাগলাইন", expectedRevision: rev }),
  "REVISION_CONFLICT");
  assert.equal(svc.getSite(admin, "acme-digital")
    .profile.taglineBn, "নতুন ট্যাগলাইন");
});

test("আগের সংস্করণে ফেরা নতুন সংস্করণ হিসেবে, প্রকাশ্য রূপ অক্ষত", async () => {
  const svc = new CompanySiteService(ports);
  await published(svc);
  const before = svc.getSite(admin, "acme-digital");
  svc.saveService(editor, "acme-digital",
    serviceDef({ titleBn: "বদলানো সেবা", titleEn: "Changed" }));
  const rolled = svc.rollback(editor, "acme-digital",
    { revision: before.contentRevision });
  assert.equal(rolled.rolledBackFrom, before.contentRevision);
  assert.equal(rolled.services[0].titleBn, "ওয়েব যত্ন");
  assert.ok(rolled.contentRevision > before.contentRevision);
  assert.equal(svc.getPublicSite("acme-digital")
    .services[0].titleBn, "ওয়েব যত্ন");
  code(() => svc.rollback(editor, "acme-digital", { revision: 999 }),
    "NOT_FOUND");
});

test("পর্যালোচনা ছাড়া প্রকাশ নয়; পরিবর্তন-চাওয়া ও আবার জমা চলে", async () => {
  const svc = new CompanySiteService(ports);
  draft(svc);
  await rejects(() => svc.publishSite(admin, "acme-digital", {}),
    "INVALID_STATE");
  await rejects(() => svc.publishSite(editor, "acme-digital", {}),
    "FORBIDDEN");
  svc.submitSite(editor, "acme-digital", {});
  const changed = svc.requestChanges(admin, "acme-digital",
    { reason: "পরিচিতি আরও স্পষ্ট করুন" });
  assert.equal(changed.reviewStatus, "changes_requested");
  assert.equal(changed.status, "draft");
  svc.submitSite(editor, "acme-digital", {});
  const pub = await svc.publishSite(admin, "acme-digital", {});
  assert.equal(pub.status, "published");
});

test("প্রত্যাহারে জনসমক্ষে অদৃশ্য, ব্যবস্থাপকের কাছে ইতিহাস অক্ষত", async () => {
  const svc = new CompanySiteService(ports);
  await published(svc);
  const withdrawn = svc.withdrawSite(admin, "acme-digital",
    { reason: "সাময়িক বন্ধ" });
  assert.equal(withdrawn.status, "withdrawn");
  code(() => svc.getPublicSite("acme-digital"), "NOT_FOUND");
  assert.ok(svc.getSite(admin, "acme-digital").revisions.length >= 2);
  assert.equal(svc.deleteSite, undefined);
});

test("লেখা বন্ধ ও কিল-সুইচ: সম্পাদনা/প্রকাশ আটকায়, প্রত্যাহার চলে", async () => {
  const svc = new CompanySiteService(ports);
  await published(svc);
  svc.writesEnabled = false;
  code(() => svc.saveService(editor, "acme-digital",
    serviceDef({ serviceId: "new-one" })), "MODULE_DISABLED");
  await rejects(() => svc.submitContact("acme-digital", {
    senderName: "সুমন", senderEmail: "sumon@example.com",
    subject: "প্রশ্ন", message: "জানতে চাই।",
    idempotencyKey: "k-off" }), "MODULE_DISABLED");
  const withdrawn = svc.withdrawSite(admin, "acme-digital",
    { reason: "বন্ধ অবস্থায় প্রত্যাহার" });
  assert.equal(withdrawn.status, "withdrawn");

  const killed = new CompanySiteService({ ...ports,
    killSwitch: { isEnabled: () => false } });
  code(() => killed.createSite(admin, def()), "MODULE_DISABLED");
  const broken = new CompanySiteService({ ...ports,
    killSwitch: { isEnabled: () => { throw new Error("x"); } } });
  code(() => broken.createSite(admin, def()), "MODULE_DISABLED");
});

test("পর্দা: একটিমাত্র ভাষা-বদল, মোবাইল-প্রথম, pending ও সম্মতির সৎ লেবেল", () => {
  const svc = new CompanySiteService();
  draft(svc);
  svc.saveTeamMember(editor, "acme-digital",
    memberDef({ consentFlag: false, visibility: "hidden" }));
  for (const locale of ["bn", "en"]) {
    const screen = companySiteScreen(svc.screenData(admin), locale);
    assert.equal(screen.languageToggle.count, 1);
    assert.equal(screen.layout, "mobile_first_cards");
    assert.equal(screen.minTouchTargetPx, 44);
    assert.ok(screen.publishPortLabel.length > 0);
    assert.ok(screen.domainPortLabel.length > 0);
    assert.ok(screen.storagePortLabel.length > 0);
    assert.ok(screen.contactPortLabel.length > 0);
    assert.ok(screen.teamCards[0].consentLabel.length > 0);
    assert.equal(screen.live, false);
    assert.equal(screen.auditChain, false);
  }
  const empty = companySiteScreen(
    new CompanySiteService().screenData(admin), "bn");
  assert.equal(empty.state, "empty");
  assert.ok(empty.emptyLabel.length > 0);
});

test("পথ-কারখানা HTTP আকারে পুরো প্রবাহ ও প্রকাশ্য পথ", async () => {
  const svc = new CompanySiteService(ports);
  const handle = createCompanySiteRoutes(svc);
  const base = "/api/platform/company-site";
  const created = await handle({ method: "POST",
    path: `${base}/sites`, actor: admin, body: def() });
  assert.equal(created.status, 201);
  const svcRes = await handle({ method: "POST",
    path: `${base}/sites/acme-digital/services`,
    actor: editor, body: serviceDef() });
  assert.equal(svcRes.status, 200);
  await handle({ method: "POST",
    path: `${base}/sites/acme-digital/submit`,
    actor: editor, body: {} });
  const pub = await handle({ method: "POST",
    path: `${base}/sites/acme-digital/publish`,
    actor: admin, body: {} });
  assert.equal(pub.body.status, "published");
  const read = await handle({ method: "GET",
    path: `${base}/public/company/acme-digital` });
  assert.equal(read.status, 200);
  assert.equal(read.body.services.length, 1);
  const contact = await handle({ method: "POST",
    path: `${base}/public/company/acme-digital/contact`,
    body: { senderName: "সুমন", senderEmail: "sumon@example.com",
      subject: "প্রশ্ন", message: "জানতে চাই।",
      idempotencyKey: "route-1" } });
  assert.equal(contact.status, 201);
  assert.equal(contact.body.messageStatus, "stored_in_inbox");
  const wrong = await handle({ method: "DELETE",
    path: `${base}/sites`, actor: admin });
  assert.equal(wrong.status, 405);
  const unknown = await handle({ method: "GET",
    path: "/api/other", actor: admin });
  assert.equal(unknown.status, 404);
  assert.ok(unknown.body.error.messages.bn.length > 0);
  assert.ok(unknown.body.error.messages.en.length > 0);
});

test("মাইগ্রেশন পাঠে যাচাই: ৮ টেবিলে RLS ও down, তারিখ/সময় কলাম নেই", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_company_site.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_company_site.down.sql", import.meta.url),
  "utf8");
  const tables = ["company_sites", "company_services",
    "company_team_members", "company_contact_channels",
    "company_claims", "company_page_revisions",
    "company_contact_messages", "company_audit"];
  for (const t of tables) {
    assert.match(sql, new RegExp(`CREATE TABLE ${t} \\(`));
    assert.match(sql, new RegExp(
      `ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`));
    assert.match(down, new RegExp(`DROP TABLE IF EXISTS ${t};`));
  }
  assert.doesNotMatch(sql,
    /\b(timestamp|timestamptz|date|time|created_at|updated_at)\b/i);
  assert.match(sql, /visibility <> 'public' OR consent_flag = true/);
  assert.match(sql,
    /visibility <> 'public' OR evidence_ref IS NOT NULL/);
  assert.match(sql, /publication_ref IS NOT NULL AND domain_ref/);
  assert.match(sql, /NOT applied to any live database/);
});

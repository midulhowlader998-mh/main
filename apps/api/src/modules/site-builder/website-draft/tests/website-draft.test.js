// Website draft QA (steps 231-234): core flow, screens/API, edges.
import { test } from "node:test";
import assert from "node:assert/strict";
import { WebsiteDraftService } from "../service.js";
import { createWebsiteDraftRoutes } from "../routes.js";
import { screenForDrafts, screenForPreview, screenForReview } from "../screen.js";
import { INSTITUTION_TYPES } from "../catalog.js";

const T = "tenant-1";
const admin = { accountId: "admin-1", tenantId: T, role: "admin" };
const editor = { accountId: "editor-1", tenantId: T, role: "editor" };
const ops = { accountId: "ops-1", tenantId: "ops", role: "ops", isOps: true };
const FACTS = { nameBn: "উদাহরণ বিদ্যালয়", nameEn: "Example School",
  email: "office@example.edu.bd", phone: "+8801700000000",
  classes: ["ষষ্ঠ", "সপ্তম"], subjects: ["বাংলা", "গণিত"] };
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };

function readyDraft(svc = new WebsiteDraftService(), type = "school") {
  const d = svc.createDraft({ tenantId: T, actor: admin,
    institutionId: "inst-1", institutionType: type,
    facts: { ...FACTS, source: "institution-profile" } });
  svc.updatePage({ tenantId: T, actor: editor, draftId: d.id, slug: "home",
    bodyBn: "আমাদের বিদ্যালয়ে স্বাগতম।", bodyEn: "Welcome to our school." });
  return svc.getDraft({ tenantId: T, actor: admin, draftId: d.id });
}

test("232: every institution type gets a draft with 8 honest empty pages", () => {
  for (const type of Object.keys(INSTITUTION_TYPES)) {
    const svc = new WebsiteDraftService();
    const d = svc.createDraft({ tenantId: T, actor: admin,
      institutionId: "inst-1", institutionType: type });
    assert.equal(d.institutionType, type);
    assert.equal(d.status, "draft");
    assert.equal(d.counts.pages, 8);
    assert.equal(d.counts.emptyPages, 8); // nothing invented
    assert.equal(d.facts.nameBn, "");
    assert.equal(d.theme.id, "classic-green");
  }
  assert.equal(Object.keys(INSTITUTION_TYPES).length, 10);
});

test("232: facts sync, page edit, theme switch keep each other intact", () => {
  const svc = new WebsiteDraftService();
  const d = readyDraft(svc);
  assert.equal(d.facts.classes.length, 2);
  assert.ok(d.facts.syncedAt);
  const themed = svc.setTheme({ tenantId: T, actor: admin, draftId: d.id,
    themeId: "modern-blue" });
  assert.equal(themed.theme.id, "modern-blue");
  assert.match(themed.pages[0].bodyBn, /স্বাগতম/); // text survives theme
  const refacts = svc.syncFacts({ tenantId: T, actor: admin, draftId: d.id,
    source: "class-module", facts: { classes: ["ষষ্ঠ", "সপ্তম", "অষ্টম"] } });
  assert.equal(refacts.facts.classes.length, 3);
  assert.match(refacts.pages[0].bodyBn, /স্বাগতম/); // facts don't wipe text
  assert.equal(refacts.facts.nameBn, FACTS.nameBn);
  const preview = svc.getPreview({ tenantId: T, actor: editor, draftId: d.id });
  assert.equal(preview.preview, true);
  assert.equal(preview.counts.pages, 8);
});

test("232: publish flow — request, ops approve, public snapshot, unpublish", () => {
  const svc = new WebsiteDraftService();
  const d = readyDraft(svc);
  assert.equal(code(() => svc.getPublicSite(
    { tenantId: T, institutionId: "inst-1" })), "NOT_FOUND"); // draft not public
  const req = svc.requestPublish({ tenantId: T, actor: admin, draftId: d.id });
  assert.equal(req.status, "pending");
  assert.equal(req.checklist.ready, true);
  assert.ok(req.checklist.warnings.some((w) => w.startsWith("EMPTY_PAGES:7")));
  // Editing locked during review; duplicate request returns same row.
  assert.equal(code(() => svc.updatePage({ tenantId: T, actor: editor,
    draftId: d.id, slug: "about", bodyBn: "x" })), "PUBLISH_PENDING");
  const dup = svc.requestPublish({ tenantId: T, actor: admin, draftId: d.id });
  assert.equal(dup.id, req.id);
  assert.equal(dup.duplicate, true);
  const snap = svc.approvePublish({ actor: ops, requestId: req.id });
  assert.ok(snap.publishedAt);
  const pub = svc.getPublicSite({ tenantId: T, institutionId: "inst-1" });
  assert.equal(pub.facts.nameBn, FACTS.nameBn);
  assert.match(pub.pages[0].bodyEn, /Welcome/);
  // Editing the draft afterwards does not change the public snapshot.
  svc.updatePage({ tenantId: T, actor: editor, draftId: d.id, slug: "home",
    bodyBn: "নতুন লেখা", bodyEn: "New text" });
  assert.match(svc.getPublicSite({ tenantId: T, institutionId: "inst-1" })
    .pages[0].bodyEn, /Welcome/);
  const un = svc.unpublish({ tenantId: T, actor: admin, draftId: d.id });
  assert.equal(un.status, "draft");
  assert.equal(code(() => svc.getPublicSite(
    { tenantId: T, institutionId: "inst-1" })), "NOT_FOUND");
  assert.equal(svc.getDraft({ tenantId: T, actor: admin, draftId: d.id })
    .counts.publishRequests, 1); // history kept
});

test("232: ops reject returns draft to editing with reason", () => {
  const svc = new WebsiteDraftService();
  const d = readyDraft(svc);
  const req = svc.requestPublish({ tenantId: T, actor: admin, draftId: d.id });
  assert.equal(code(() => svc.rejectPublish(
    { actor: ops, requestId: req.id, reason: "" })), "VALIDATION");
  const rejected = svc.rejectPublish({ actor: ops, requestId: req.id,
    reason: "যোগাযোগের তথ্য যাচাই করুন" });
  assert.equal(rejected.status, "rejected");
  const edited = svc.updatePage({ tenantId: T, actor: editor, draftId: d.id,
    slug: "about", bodyBn: "আমাদের কথা" });
  assert.equal(edited.status, "draft");
});

test("233: API + screens bn/en, honest empty, escaped, 44px", async () => {
  const svc = new WebsiteDraftService();
  const handle = createWebsiteDraftRoutes(svc);
  const created = await handle({ method: "POST", path: "/api/site/website-draft",
    actor: admin, tenantId: T, body: { institutionId: "inst-1",
      institutionType: "madrasa", status: "published", role: "ops",
      tenantId: "evil", facts: { ...FACTS, nameBn: 'মাদ্রাসা & "উদাহরণ"',
        source: "institution-profile" } } });
  assert.equal(created.status, 201);
  assert.equal(created.body.data.status, "draft"); // payload status dropped
  assert.equal(created.body.data.tenantId, T);
  const id = created.body.data.id;
  const list = await handle({ method: "GET", path: "/api/site/website-draft",
    actor: admin, tenantId: T });
  assert.match(list.body.screen, /ওয়েবসাইট খসড়া/);
  assert.match(list.body.screen, /min-height:44px/);
  assert.match(list.body.screen, /&amp;/); // escaped
  assert.doesNotMatch(list.body.screen, /& "উদাহরণ"/);
  const preview = await handle({ method: "GET",
    path: `/api/site/website-draft/${id}/preview`, actor: editor, tenantId: T,
    query: { locale: "en" } });
  assert.match(preview.body.screen, /This page has no text yet/);
  assert.match(preview.body.screen, /max-width:480px/); // mobile preview
  const checklist = await handle({ method: "GET",
    path: `/api/site/website-draft/${id}/checklist`, actor: admin, tenantId: T });
  assert.match(checklist.body.screen, /প্রকাশ আটকে আছে/);
  assert.ok(checklist.body.data.blockers.includes("HOME_EMPTY"));
  const pub = await handle({ method: "GET",
    path: `/api/site/public/${T}/inst-1` });
  assert.equal(pub.status, 404); // draft never public
  const del = await handle({ method: "DELETE",
    path: `/api/site/website-draft/${id}`, actor: admin, tenantId: T });
  assert.equal(del.status, 405); // no hard delete
  const unknown = await handle({ method: "GET", path: "/api/site/nope",
    actor: admin, tenantId: T });
  assert.equal(unknown.status, 404);
  assert.match(screenForDrafts([], "bn"), /এখনো কোনো খসড়া নেই/);
  assert.match(screenForReview({ ready: true, blockers: [], warnings: [] }, "en"),
    /Ready to publish/);
});

test("234: empty institution checklist blocks publish honestly", () => {
  const svc = new WebsiteDraftService();
  const d = svc.createDraft({ tenantId: T, actor: admin,
    institutionId: "inst-1", institutionType: "coaching" });
  const check = svc.getChecklist({ tenantId: T, actor: admin, draftId: d.id });
  assert.deepEqual(check.blockers.sort(),
    ["CONTACT_MISSING", "HOME_EMPTY", "NAME_MISSING"]);
  assert.ok(check.warnings.includes("FACTS_NOT_SYNCED"));
  assert.ok(check.warnings.includes("NO_LOGO"));
  assert.equal(code(() => svc.requestPublish(
    { tenantId: T, actor: admin, draftId: d.id })), "PUBLISH_BLOCKED");
});

test("234: placeholder text blocks publish; missing translation warns", () => {
  const svc = new WebsiteDraftService();
  const d = readyDraft(svc);
  svc.updatePage({ tenantId: T, actor: editor, draftId: d.id, slug: "about",
    bodyBn: "Lorem ipsum dolor" });
  assert.ok(svc.getChecklist({ tenantId: T, actor: admin, draftId: d.id })
    .blockers.includes("PLACEHOLDER_TEXT"));
  svc.updatePage({ tenantId: T, actor: editor, draftId: d.id, slug: "about",
    bodyBn: "আমাদের সম্পর্কে লেখা" });
  const check = svc.getChecklist({ tenantId: T, actor: admin, draftId: d.id });
  assert.equal(check.ready, true);
  assert.ok(check.warnings.some((w) => w.startsWith("MISSING_TRANSLATION:")));
});

test("234: duplicate draft/page, page limit, idempotent create", () => {
  const svc = new WebsiteDraftService();
  const a = svc.createDraft({ tenantId: T, actor: admin, institutionId: "i1",
    institutionType: "school", idempotencyKey: "k1" });
  const b = svc.createDraft({ tenantId: T, actor: admin, institutionId: "i1",
    institutionType: "school", idempotencyKey: "k1" });
  assert.equal(b.id, a.id);
  assert.equal(b.duplicate, true);
  assert.equal(code(() => svc.createDraft({ tenantId: T, actor: admin,
    institutionId: "i2", institutionType: "school", idempotencyKey: "k1" })),
    "IDEMPOTENCY_CONFLICT");
  assert.equal(code(() => svc.createDraft({ tenantId: T, actor: admin,
    institutionId: "i1", institutionType: "school" })), "DUPLICATE_DRAFT");
  assert.equal(code(() => svc.addPage({ tenantId: T, actor: editor,
    draftId: a.id, slug: "home", titleBn: "x" })), "DUPLICATE_PAGE");
  for (let i = 0; i < 22; i++)
    svc.addPage({ tenantId: T, actor: editor, draftId: a.id,
      slug: `page-${i}`, titleBn: `পৃষ্ঠা ${i}` });
  assert.equal(svc.getDraft({ tenantId: T, actor: admin, draftId: a.id })
    .counts.pages, 30);
  assert.equal(code(() => svc.addPage({ tenantId: T, actor: editor,
    draftId: a.id, slug: "one-more", titleBn: "x" })), "PAGE_LIMIT");
});

test("234: two editors — stale version conflicts, nothing silently lost", () => {
  const svc = new WebsiteDraftService();
  const d = readyDraft(svc);
  const v = d.version;
  svc.updatePage({ tenantId: T, actor: editor, draftId: d.id, slug: "about",
    bodyBn: "প্রথম সম্পাদনা", expectedVersion: v });
  assert.equal(code(() => svc.updatePage({ tenantId: T, actor: admin,
    draftId: d.id, slug: "about", bodyBn: "দ্বিতীয় সম্পাদনা",
    expectedVersion: v })), "VERSION_CONFLICT");
  assert.match(svc.getDraft({ tenantId: T, actor: admin, draftId: d.id })
    .pages.find((p) => p.slug === "about").bodyBn, /প্রথম/);
});

test("234: retired theme — content intact, fallback preview, cannot reselect", () => {
  const svc = new WebsiteDraftService();
  const d = readyDraft(svc);
  svc.retireTheme({ actor: ops, themeId: "classic-green" });
  const view = svc.getDraft({ tenantId: T, actor: admin, draftId: d.id });
  assert.equal(view.themeFallback, true);
  assert.notEqual(view.theme.id, "classic-green");
  assert.match(view.pages[0].bodyBn, /স্বাগতম/);
  assert.ok(svc.getChecklist({ tenantId: T, actor: admin, draftId: d.id })
    .blockers.includes("THEME_UNAVAILABLE"));
  assert.equal(code(() => svc.setTheme({ tenantId: T, actor: admin,
    draftId: d.id, themeId: "classic-green" })), "THEME_UNAVAILABLE");
  assert.equal(code(() => svc.setTheme({ tenantId: T, actor: admin,
    draftId: d.id, themeId: "no-such" })), "THEME_UNAVAILABLE");
  const fixed = svc.setTheme({ tenantId: T, actor: admin, draftId: d.id,
    themeId: "warm-paper" });
  assert.equal(fixed.themeFallback, false);
  assert.match(screenForPreview(svc.getPreview(
    { tenantId: T, actor: admin, draftId: d.id }), "bn"), /স্বাগতম/);
});

test("234: media rules — size, mime, alt, logo, remove", () => {
  const svc = new WebsiteDraftService();
  const d = readyDraft(svc);
  const base = { tenantId: T, actor: admin, draftId: d.id,
    ownerTenantId: T, url: "https://cdn.example.edu.bd/logo.png",
    altBn: "লোগো", mime: "image/png", sizeBytes: 1024 };
  assert.equal(code(() => svc.addMedia({ ...base, mediaId: "m1",
    sizeBytes: 6 * 1024 * 1024 })), "MEDIA_TOO_LARGE");
  assert.equal(code(() => svc.addMedia({ ...base, mediaId: "m1",
    mime: "image/svg+xml" })), "VALIDATION");
  assert.equal(code(() => svc.addMedia({ ...base, mediaId: "m1",
    altBn: "", altEn: "" })), "VALIDATION");
  assert.equal(code(() => svc.addMedia({ ...base, mediaId: "m1",
    url: "http://cdn.example.edu.bd/logo.png" })), "VALIDATION");
  const withLogo = svc.addMedia({ ...base, mediaId: "logo-1", isLogo: true });
  assert.equal(withLogo.logoMediaId, "logo-1");
  assert.equal(withLogo.counts.media, 1);
  const removed = svc.removeMedia({ tenantId: T, actor: admin,
    draftId: d.id, mediaId: "logo-1" });
  assert.equal(removed.logoMediaId, null);
  assert.equal(removed.counts.media, 0);
});

test("234: revisions restore as new version, history kept", () => {
  const svc = new WebsiteDraftService();
  const d = readyDraft(svc);
  const before = svc.listRevisions({ tenantId: T, actor: admin, draftId: d.id });
  svc.updatePage({ tenantId: T, actor: editor, draftId: d.id, slug: "home",
    bodyBn: "বদলে যাওয়া লেখা", bodyEn: "Changed" });
  const restored = svc.restoreRevision({ tenantId: T, actor: admin,
    draftId: d.id, revisionId: before.at(-1).id });
  assert.match(restored.pages[0].bodyBn, /স্বাগতম/);
  assert.ok(restored.version > d.version + 1);
  assert.ok(svc.listRevisions({ tenantId: T, actor: admin, draftId: d.id })
    .length > before.length);
});

test("234: audit sink failure rolls the whole change back", () => {
  const svc = new WebsiteDraftService({
    auditSink: () => { throw new Error("down"); } });
  assert.equal(code(() => svc.createDraft({ tenantId: T, actor: admin,
    institutionId: "i1", institutionType: "school" })), "AUDIT_UNAVAILABLE");
  assert.equal(svc.listDrafts({ tenantId: T, actor: admin }).length, 0);
});

test("234: invalid inputs rejected without partial writes", () => {
  const svc = new WebsiteDraftService();
  assert.equal(code(() => svc.createDraft({ tenantId: T, actor: admin,
    institutionId: "i1", institutionType: "hospital" })), "VALIDATION");
  const d = readyDraft(svc);
  const v = svc.getDraft({ tenantId: T, actor: admin, draftId: d.id }).version;
  assert.equal(code(() => svc.syncFacts({ tenantId: T, actor: admin,
    draftId: d.id, source: "x", facts: { email: "not-an-email" } })),
    "VALIDATION");
  assert.equal(code(() => svc.syncFacts({ tenantId: T, actor: admin,
    draftId: d.id, facts: { nameBn: "নাম" } })), "VALIDATION"); // no source
  assert.equal(code(() => svc.addPage({ tenantId: T, actor: editor,
    draftId: d.id, slug: "Bad Slug", titleBn: "x" })), "VALIDATION");
  assert.equal(svc.getDraft({ tenantId: T, actor: admin, draftId: d.id })
    .version, v);
});

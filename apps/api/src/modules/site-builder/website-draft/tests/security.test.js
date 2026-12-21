// Website draft Security (step 235): attacks run directly at
// service/API level, bypassing any screen.
import { test } from "node:test";
import assert from "node:assert/strict";
import { WebsiteDraftService } from "../service.js";
import { createWebsiteDraftRoutes } from "../routes.js";

const T = "tenant-1";
const admin = { accountId: "admin-1", tenantId: T, role: "admin" };
const editor = { accountId: "editor-1", tenantId: T, role: "editor" };
const teacher = { accountId: "teacher-1", tenantId: T, role: "teacher" };
const student = { accountId: "student-1", tenantId: T, role: "student" };
const guardian = { accountId: "guardian-1", tenantId: T, role: "guardian" };
const ops = { accountId: "ops-1", tenantId: "ops", role: "ops", isOps: true };
const otherAdmin = { accountId: "admin-2", tenantId: "tenant-2", role: "admin" };
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };

function readyDraft(svc) {
  const d = svc.createDraft({ tenantId: T, actor: admin,
    institutionId: "inst-1", institutionType: "school",
    facts: { nameBn: "বিদ্যালয়", email: "a@example.edu.bd",
      source: "institution-profile" } });
  svc.updatePage({ tenantId: T, actor: editor, draftId: d.id, slug: "home",
    bodyBn: "স্বাগতম", bodyEn: "Welcome" });
  return svc.getDraft({ tenantId: T, actor: admin, draftId: d.id });
}

test("235: cross-tenant draft is invisible and untouchable", () => {
  const svc = new WebsiteDraftService();
  const d = readyDraft(svc);
  assert.equal(code(() => svc.getDraft(
    { tenantId: "tenant-2", actor: otherAdmin, draftId: d.id })), "NOT_FOUND");
  assert.equal(code(() => svc.getDraft(
    { tenantId: T, actor: otherAdmin, draftId: d.id })), "NOT_FOUND");
  assert.equal(code(() => svc.updatePage({ tenantId: "tenant-2",
    actor: otherAdmin, draftId: d.id, slug: "home", bodyBn: "hack" })),
    "NOT_FOUND");
  assert.equal(code(() => svc.requestPublish(
    { tenantId: "tenant-2", actor: otherAdmin, draftId: d.id })), "NOT_FOUND");
  assert.equal(svc.listDrafts({ tenantId: "tenant-2", actor: otherAdmin }).length, 0);
  assert.match(svc.getDraft({ tenantId: T, actor: admin, draftId: d.id })
    .pages[0].bodyBn, /স্বাগতম/);
});

test("235: role table — student/guardian see nothing, teacher read-only", () => {
  const svc = new WebsiteDraftService();
  const d = readyDraft(svc);
  for (const actor of [student, guardian]) {
    assert.equal(code(() => svc.getDraft(
      { tenantId: T, actor, draftId: d.id })), "NOT_FOUND");
    assert.equal(svc.listDrafts({ tenantId: T, actor }).length, 0);
    assert.equal(code(() => svc.getPreview(
      { tenantId: T, actor, draftId: d.id })), "NOT_FOUND");
  }
  assert.ok(svc.getPreview({ tenantId: T, actor: teacher, draftId: d.id }));
  assert.equal(code(() => svc.updatePage({ tenantId: T, actor: teacher,
    draftId: d.id, slug: "home", bodyBn: "x" })), "FORBIDDEN");
  assert.equal(code(() => svc.createDraft({ tenantId: T, actor: editor,
    institutionId: "i2", institutionType: "school" })), "FORBIDDEN");
  assert.equal(code(() => svc.setTheme({ tenantId: T, actor: editor,
    draftId: d.id, themeId: "modern-blue" })), "FORBIDDEN");
  assert.equal(code(() => svc.requestPublish(
    { tenantId: T, actor: editor, draftId: d.id })), "FORBIDDEN");
  assert.equal(code(() => svc.getDraft(
    { tenantId: T, actor: null, draftId: d.id })), "UNAUTHENTICATED");
});

test("235: publish review cannot be bypassed or self-approved", () => {
  const svc = new WebsiteDraftService();
  const d = readyDraft(svc);
  const req = svc.requestPublish({ tenantId: T, actor: admin, draftId: d.id });
  assert.equal(code(() => svc.approvePublish(
    { actor: admin, requestId: req.id })), "FORBIDDEN");
  assert.equal(code(() => svc.approvePublish(
    { actor: editor, requestId: req.id })), "FORBIDDEN");
  assert.equal(code(() => svc.getPublicSite(
    { tenantId: T, institutionId: "inst-1" })), "NOT_FOUND");
  // Ops reviews but never edits.
  assert.equal(code(() => svc.updatePage({ tenantId: T,
    actor: { ...ops, tenantId: T }, draftId: d.id, slug: "home",
    bodyBn: "ops edit" })), "FORBIDDEN");
  assert.ok(svc.getDraft({ tenantId: T, actor: { ...ops, tenantId: T },
    draftId: d.id }));
  svc.approvePublish({ actor: ops, requestId: req.id });
  assert.ok(svc.getPublicSite({ tenantId: T, institutionId: "inst-1" }));
  assert.equal(code(() => svc.approvePublish(
    { actor: ops, requestId: req.id })), "NOT_FOUND"); // no double approve
});

test("235: script/raw HTML/javascript: in page text rejected", () => {
  const svc = new WebsiteDraftService();
  const d = readyDraft(svc);
  for (const body of ["<script>alert(1)</script>", "<img src=x onerror=alert(1)>",
    "click javascript:alert(1)", "<b>bold</b>", "x onmouseover=alert(1)"]) {
    assert.equal(code(() => svc.updatePage({ tenantId: T, actor: editor,
      draftId: d.id, slug: "about", bodyBn: body })), "UNSAFE_CONTENT", body);
  }
  assert.equal(svc.getDraft({ tenantId: T, actor: admin, draftId: d.id })
    .pages.find((p) => p.slug === "about").bodyBn, "");
});

test("235: other tenant's media and consent-less minor photos rejected", () => {
  const svc = new WebsiteDraftService();
  const d = readyDraft(svc);
  const base = { tenantId: T, actor: admin, draftId: d.id,
    url: "https://cdn.example.edu.bd/class.jpg", altBn: "শ্রেণিকক্ষ",
    mime: "image/jpeg", sizeBytes: 2048 };
  assert.equal(code(() => svc.addMedia({ ...base, mediaId: "m1",
    ownerTenantId: "tenant-2" })), "NOT_FOUND");
  assert.equal(code(() => svc.addMedia({ ...base, mediaId: "m1",
    ownerTenantId: T, containsMinors: true })), "CONSENT_REQUIRED");
  const ok = svc.addMedia({ ...base, mediaId: "m1", ownerTenantId: T,
    containsMinors: true, consentRef: "consent-2026-001", pageSlug: "home" });
  assert.equal(ok.counts.media, 1);
  assert.equal(code(() => svc.addMedia({ ...base, mediaId: "m2",
    ownerTenantId: T, pageSlug: "no-such-page" })), "NOT_FOUND");
});

test("235: preview token — hashed, expiring, revocable, version-bound", () => {
  let now = new Date("2026-12-21T00:00:00Z");
  const svc = new WebsiteDraftService({ now: () => now });
  const d = readyDraft(svc);
  const issued = svc.issuePreviewToken({ tenantId: T, actor: editor,
    draftId: d.id, ttlMinutes: 15 });
  assert.ok(issued.token.length >= 40);
  // Raw token appears nowhere in stored state or audit.
  assert.ok(!JSON.stringify([...svc.tokens.keys()]).includes(issued.token));
  assert.ok(!JSON.stringify(svc.audit).includes(issued.token));
  const preview = svc.redeemPreviewToken({ token: issued.token });
  assert.match(preview.pages[0].bodyBn, /স্বাগতম/);
  assert.equal(code(() => svc.redeemPreviewToken(
    { token: "wrong-token-wrong-token-wrong" })), "NOT_FOUND");
  // Editing the draft kills the old link.
  svc.updatePage({ tenantId: T, actor: editor, draftId: d.id, slug: "about",
    bodyBn: "নতুন" });
  assert.equal(code(() => svc.redeemPreviewToken(
    { token: issued.token })), "NOT_FOUND");
  const second = svc.issuePreviewToken({ tenantId: T, actor: admin,
    draftId: d.id, ttlMinutes: 5 });
  svc.revokePreviewToken({ tenantId: T, actor: admin, draftId: d.id,
    tokenId: second.tokenId });
  assert.equal(code(() => svc.redeemPreviewToken(
    { token: second.token })), "NOT_FOUND");
  const third = svc.issuePreviewToken({ tenantId: T, actor: admin,
    draftId: d.id, ttlMinutes: 5 });
  now = new Date(now.getTime() + 6 * 60_000);
  assert.equal(code(() => svc.redeemPreviewToken(
    { token: third.token })), "NOT_FOUND"); // expired
  assert.equal(code(() => svc.issuePreviewToken({ tenantId: T, actor: admin,
    draftId: d.id, ttlMinutes: 999 })), "VALIDATION");
  assert.equal(code(() => svc.issuePreviewToken({ tenantId: T, actor: teacher,
    draftId: d.id })), "FORBIDDEN");
});

test("235: mass-assignment via API body cannot publish or change tenant", async () => {
  const svc = new WebsiteDraftService();
  const handle = createWebsiteDraftRoutes(svc);
  const created = await handle({ method: "POST", path: "/api/site/website-draft",
    actor: student, tenantId: T, body: { institutionId: "i1",
      institutionType: "school", role: "admin", isOps: true } });
  assert.equal(created.status, 403);
  const d = readyDraft(svc);
  const req = await handle({ method: "POST",
    path: `/api/site/website-draft/${d.id}/publish-request`,
    actor: admin, tenantId: T, body: { status: "approved", reviewedBy: "me" } });
  assert.equal(req.status, 201);
  assert.equal(req.body.data.status, "pending"); // not self-approved
  const approve = await handle({ method: "POST",
    path: `/api/site/website-draft/publish-request/${req.body.data.id}/approve`,
    actor: admin, tenantId: T, body: { isOps: true } });
  assert.equal(approve.status, 403);
});

test("235: audit records who did what, without tokens or secrets", () => {
  const svc = new WebsiteDraftService();
  const d = readyDraft(svc);
  const issued = svc.issuePreviewToken({ tenantId: T, actor: admin, draftId: d.id });
  const req = svc.requestPublish({ tenantId: T, actor: admin, draftId: d.id });
  svc.approvePublish({ actor: ops, requestId: req.id });
  const audit = svc.auditForDraft({ tenantId: T, actor: admin, draftId: d.id });
  assert.deepEqual(audit.map((a) => a.action),
    ["draft.create", "draft.page.update", "draft.preview-token.issue",
     "draft.publish.request", "draft.publish.approve"]);
  assert.ok(!JSON.stringify(audit).includes(issued.token));
  assert.equal(code(() => svc.auditForDraft(
    { tenantId: T, actor: editor, draftId: d.id })), "FORBIDDEN");
});

test("235: rate limits on mutations and token guessing", () => {
  const svc = new WebsiteDraftService();
  const d = readyDraft(svc);
  for (let i = 0; i < 30; i++)
    assert.equal(code(() => svc.redeemPreviewToken(
      { token: `guess-${i}-guess-guess-guess`, callerKey: "attacker" })),
      "NOT_FOUND");
  assert.equal(code(() => svc.redeemPreviewToken(
    { token: "guess-more-guess-guess-guess", callerKey: "attacker" })),
    "RATE_LIMITED");
  const svc2 = new WebsiteDraftService();
  const d2 = readyDraft(svc2);
  let limited = null;
  for (let i = 0; i < 130 && !limited; i++)
    limited = code(() => svc2.updatePage({ tenantId: T, actor: editor,
      draftId: d2.id, slug: "about", bodyBn: `লেখা ${i}` }));
  assert.equal(limited, "RATE_LIMITED");
});

test("235: public snapshot leaks no draft internals", () => {
  const svc = new WebsiteDraftService();
  const d = readyDraft(svc);
  svc.issuePreviewToken({ tenantId: T, actor: admin, draftId: d.id });
  const req = svc.requestPublish({ tenantId: T, actor: admin, draftId: d.id });
  svc.approvePublish({ actor: ops, requestId: req.id });
  const pub = svc.getPublicSite({ tenantId: T, institutionId: "inst-1" });
  const text = JSON.stringify(pub);
  for (const leak of ["tenantId", "createdBy", "requestedBy", "tokenHash", "preview-token",
    "audit", "version", d.id])
    assert.ok(!text.includes(leak), leak);
});

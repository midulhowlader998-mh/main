import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PortfolioService, renderPublicSiteHtml, renderCvText, validateSlug, slugify,
} from "../index.js";

let seq = 0;
function makeService(opts = {}) {
  let clock = Date.parse("2026-01-01T10:00:00.000Z");
  const svc = new PortfolioService({
    now: () => new Date(clock).toISOString(),
    idGen: (p) => `${p}_${++seq}`,
    ...opts,
  });
  return { svc, advanceDays: (d) => { clock += d * 86_400_000; } };
}
const profileInput = (over = {}) => ({
  ownerId: "user1", slug: "ayesha-dev", displayName: "Ayesha Rahman",
  headline: "Frontend developer",
  bio: "I build accessible web apps for education platforms in Bangladesh.",
  locationText: "Dhaka, Bangladesh",
  contactEmail: "ayesha@example.com", contactPhone: "+8801700000000",
  links: [{ kind: "github", url: "https://github.com/ayesha" }],
  ...over,
});
function livePortfolio(svc, over = {}) {
  const p = svc.createPortfolio(profileInput(over));
  const proj = svc.createProject({
    portfolioId: p.id, actorId: "user1", title: "Course Player",
    summary: "Accessible video course player", description: "Built with React and captions.",
    skills: ["React", "css"], liveUrl: "https://example.com/player",
    startDate: "2025-01-01", current: true, featured: true,
  });
  svc.publishProject({ projectId: proj.id, actorId: "user1" });
  const cv = svc.createCvEntry({
    portfolioId: p.id, actorId: "user1", type: "experience", title: "Frontend Developer",
    organization: "EdTech BD", startDate: "2024-06-01", current: true,
  });
  svc.publishCvEntry({ cvEntryId: cv.id, actorId: "user1" });
  svc.addSkill({ portfolioId: p.id, actorId: "user1", name: "react", level: "advanced", yearsExperience: 3 });
  return { p: svc.getPortfolio({ portfolioId: p.id, actorId: "user1" }), proj, cv };
}

// ---- profile & slug ----
test("one active portfolio per owner; slug unique, reserved and never reused", () => {
  const { svc } = makeService();
  const p = svc.createPortfolio(profileInput());
  assert.equal(p.status, "draft");
  assert.equal(p.showEmail, false); // contact private by default
  assert.throws(() => svc.createPortfolio(profileInput({ slug: "other-slug" })),
    (e) => e.code === "CONFLICT");
  assert.throws(() => svc.createPortfolio(profileInput({ ownerId: "user2" })),
    (e) => e.code === "SLUG_TAKEN");
  for (const bad of ["admin", "ab", "-abc", "abc-", "a--b", "A B", ""]) {
    assert.throws(() => validateSlug(bad), undefined, bad);
  }
  svc.archivePortfolio({ portfolioId: p.id, actorId: "user1" });
  assert.throws(() => svc.createPortfolio(profileInput({ ownerId: "user2" })),
    (e) => e.code === "SLUG_TAKEN"); // archived slug still reserved
  const p2 = svc.createPortfolio(profileInput({ slug: "ayesha-new" }));
  assert.equal(p2.slug, "ayesha-new");
});
test("profile validation: email, links https-only, sections, show-contact needs value", () => {
  const { svc } = makeService();
  assert.throws(() => svc.createPortfolio(profileInput({ contactEmail: "nope" })), /valid email/);
  assert.throws(() => svc.createPortfolio(profileInput({ links: [{ kind: "website", url: "http://x.com" }] })), /https/);
  assert.throws(() => svc.createPortfolio(profileInput({ links: [{ kind: "website", url: "https://u:p@x.com" }] })), /credentials/);
  assert.throws(() => svc.createPortfolio(profileInput({ contactEmail: null, showEmail: true })), /showEmail requires/);
  assert.throws(() => svc.createPortfolio(profileInput({ theme: "neon" })), /theme must be/);
  assert.throws(() => svc.createPortfolio(profileInput({
    sections: [{ key: "about", visible: false }, { key: "projects", visible: false },
      { key: "cv", visible: false }, { key: "skills", visible: false }, { key: "contact", visible: false }],
  })), /at least one/);
});
test("owner-only edits, optimistic version, slug immutable after first publish", () => {
  const { svc } = makeService();
  const { p } = livePortfolio(svc);
  assert.throws(() => svc.updatePortfolio({ portfolioId: p.id, actorId: "user2", patch: { headline: "x" } }),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => svc.getPortfolio({ portfolioId: p.id, actorId: "user2" }), (e) => e.code === "FORBIDDEN");
  const updated = svc.updatePortfolio({ portfolioId: p.id, actorId: "user1", expectedVersion: p.version, patch: { slug: "ayesha-renamed" } });
  assert.equal(updated.slug, "ayesha-renamed");
  assert.throws(() => svc.updatePortfolio({ portfolioId: p.id, actorId: "user1", expectedVersion: p.version, patch: { headline: "y" } }),
    (e) => e.code === "VERSION_CONFLICT");
  svc.publishSite({ portfolioId: p.id, actorId: "user1" });
  assert.throws(() => svc.updatePortfolio({ portfolioId: p.id, actorId: "user1", patch: { slug: "another-name" } }),
    /immutable after first publish/);
});
test("idempotent create replays, different payload conflicts", () => {
  const { svc } = makeService();
  const a = svc.createPortfolio(profileInput({ idempotencyKey: "k1" }));
  const b = svc.createPortfolio(profileInput({ idempotencyKey: "k1" }));
  assert.equal(a.id, b.id);
  assert.throws(() => svc.createPortfolio(profileInput({ idempotencyKey: "k1", displayName: "Other Name" })),
    (e) => e.code === "IDEMPOTENCY_CONFLICT");
});
test("completeness counts present fields only", () => {
  const { svc } = makeService();
  const p = svc.createPortfolio({ ownerId: "u", slug: "bare-min", displayName: "Bare Min" });
  const c = svc.completeness({ portfolioId: p.id, actorId: "u" });
  assert.equal(c.checks.displayName, true);
  assert.equal(c.checks.headline, false);
  assert.equal(c.source, "counted_fields_only");
  assert.ok(c.percent < 50);
});

// ---- projects ----
test("project lifecycle, publish requirements, slug derivation and dedupe", () => {
  const { svc } = makeService();
  const p = svc.createPortfolio(profileInput());
  const draft = svc.createProject({ portfolioId: p.id, actorId: "user1", title: "My App!" });
  assert.equal(draft.slug, "my-app");
  assert.equal(slugify("My App!"), "my-app");
  assert.throws(() => svc.publishProject({ projectId: draft.id, actorId: "user1" }), /needs a summary/);
  svc.updateProject({ projectId: draft.id, actorId: "user1", patch: { summary: "s" } });
  assert.throws(() => svc.publishProject({ projectId: draft.id, actorId: "user1" }), /at least one skill/);
  svc.updateProject({ projectId: draft.id, actorId: "user1", patch: { skills: ["node"] } });
  assert.equal(svc.publishProject({ projectId: draft.id, actorId: "user1" }).status, "published");
  assert.throws(() => svc.publishProject({ projectId: draft.id, actorId: "user1" }),
    (e) => e.code === "INVALID_STATE");
  const dupe = svc.createProject({ portfolioId: p.id, actorId: "user1", title: "My App" });
  assert.equal(dupe.slug, "my-app-2");
  assert.throws(() => svc.createProject({ portfolioId: p.id, actorId: "user1", title: "Xyz", slug: "my-app" }),
    (e) => e.code === "SLUG_TAKEN");
  assert.throws(() => svc.createProject({ portfolioId: p.id, actorId: "user2", title: "Hijack" }),
    (e) => e.code === "FORBIDDEN");
});
test("project validation: dates, media alt/xor, https urls", () => {
  const { svc } = makeService();
  const p = svc.createPortfolio(profileInput());
  const base = { portfolioId: p.id, actorId: "user1", title: "Thing One" };
  assert.throws(() => svc.createProject({ ...base, startDate: "2025-02-30" }), /real calendar/);
  assert.throws(() => svc.createProject({ ...base, startDate: "2025-05-01", endDate: "2025-04-01" }), /before startDate/);
  assert.throws(() => svc.createProject({ ...base, current: true, endDate: "2025-04-01" }), /current/);
  assert.throws(() => svc.createProject({ ...base, liveUrl: "javascript:alert(1)" }), /https|valid URL/);
  assert.throws(() => svc.createProject({ ...base, media: [{ url: "https://x.com/a.png" }] }), /media.alt/);
  assert.throws(() => svc.createProject({ ...base, media: [{ url: "https://x.com/a.png", fileRef: "f1", alt: "shot" }] }), /exactly one/);
  const ok = svc.createProject({ ...base, media: [{ fileRef: "files/a.png", alt: "App screenshot" }] });
  assert.equal(ok.media[0].fileRef, "files/a.png");
});
test("reorder requires the exact live set", () => {
  const { svc } = makeService();
  const { p, proj } = livePortfolio(svc);
  const second = svc.createProject({ portfolioId: p.id, actorId: "user1", title: "Second One" });
  assert.throws(() => svc.reorderProjects({ portfolioId: p.id, actorId: "user1", orderedIds: [proj.id] }),
    /exactly once/);
  const ordered = svc.reorderProjects({ portfolioId: p.id, actorId: "user1", orderedIds: [second.id, proj.id] });
  assert.equal(ordered.find((i) => i.id === second.id).sortOrder, 0);
});

// ---- CV & skills ----
test("CV entries: types, certification expiry, language level, lifecycle", () => {
  const { svc } = makeService();
  const p = svc.createPortfolio(profileInput());
  const base = { portfolioId: p.id, actorId: "user1", title: "BSc CSE", organization: "Some University" };
  assert.throws(() => svc.createCvEntry({ ...base, type: "job" }), /type must be/);
  assert.throws(() => svc.createCvEntry({ ...base, type: "education", expiresDate: "2030-01-01" }), /only valid for certifications/);
  assert.throws(() => svc.createCvEntry({ ...base, type: "language", title: "Bangla" }), /needs a level/);
  const cert = svc.createCvEntry({ ...base, type: "certification", title: "AWS SA",
    startDate: "2025-01-01", expiresDate: "2028-01-01", credentialUrl: "https://example.com/cred" });
  assert.equal(svc.publishCvEntry({ cvEntryId: cert.id, actorId: "user1" }).status, "published");
  assert.equal(svc.archiveCvEntry({ cvEntryId: cert.id, actorId: "user1" }).status, "archived");
  assert.throws(() => svc.updateCvEntry({ cvEntryId: cert.id, actorId: "user1", patch: { title: "New" } }),
    /archived/);
});
test("skills: unique, level/years bounds, remove", () => {
  const { svc } = makeService();
  const p = svc.createPortfolio(profileInput());
  const s = svc.addSkill({ portfolioId: p.id, actorId: "user1", name: "TypeScript", level: "expert", yearsExperience: 5 });
  assert.equal(s.name, "typescript");
  assert.throws(() => svc.addSkill({ portfolioId: p.id, actorId: "user1", name: "typescript" }),
    (e) => e.code === "CONFLICT");
  assert.throws(() => svc.addSkill({ portfolioId: p.id, actorId: "user1", name: "go", level: "guru" }), /level must be/);
  assert.throws(() => svc.addSkill({ portfolioId: p.id, actorId: "user1", name: "go", yearsExperience: 99 }), /0-60/);
  assert.equal(svc.removeSkill({ skillId: s.id, actorId: "user1" }).removed, true);
  assert.equal(svc.listSkills({ portfolioId: p.id, actorId: "user1" }).length, 0);
});

// ---- provenance ----
test("owner can never self-verify; verifier needs role + evidence; edit resets", () => {
  const { svc } = makeService();
  const { p, proj, cv } = livePortfolio(svc);
  assert.throws(() => svc.createProject({ portfolioId: p.id, actorId: "user1", title: "Fake One", provenance: "platform_verified" }),
    (e) => e.code === "PROVENANCE_FORBIDDEN");
  assert.throws(() => svc.verifyItem({ kind: "project", itemId: proj.id, actorId: "user1", isOps: true,
    provenance: "platform_verified", evidenceRef: "ev-1" }), (e) => e.code === "PROVENANCE_FORBIDDEN");
  assert.throws(() => svc.verifyItem({ kind: "project", itemId: proj.id, actorId: "ops1",
    provenance: "platform_verified", evidenceRef: "ev-1" }), /requires an ops/);
  assert.throws(() => svc.verifyItem({ kind: "cv", itemId: cv.id, actorId: "inst-user",
    provenance: "institution_confirmed", evidenceRef: "ev-2" }), /institution actor/);
  assert.throws(() => svc.verifyItem({ kind: "project", itemId: proj.id, actorId: "ops1", isOps: true,
    provenance: "platform_verified" }), /evidenceRef is required/);
  const verified = svc.verifyItem({ kind: "project", itemId: proj.id, actorId: "ops1", isOps: true,
    provenance: "platform_verified", evidenceRef: "review-42" });
  assert.equal(verified.provenance, "platform_verified");
  // Non-substantive edit keeps verification; substantive edit resets it.
  const reordered = svc.updateProject({ projectId: proj.id, actorId: "user1", patch: { sortOrder: 9 } });
  assert.equal(reordered.provenance, "platform_verified");
  const edited = svc.updateProject({ projectId: proj.id, actorId: "user1", patch: { title: "Course Player Pro" } });
  assert.equal(edited.provenance, "self_reported");
  assert.equal(edited.verifiedBy, null);
  const inst = svc.verifyItem({ kind: "cv", itemId: cv.id, actorId: "registrar", institutionId: "inst-9",
    provenance: "institution_confirmed", evidenceRef: "letter-7" });
  assert.equal(inst.verifiedBy, "inst-9");
  assert.throws(() => svc.revokeVerification({ kind: "cv", itemId: cv.id, actorId: "user1", reason: "mine" }),
    /cannot revoke/);
  const revoked = svc.revokeVerification({ kind: "cv", itemId: cv.id, actorId: "ops1", isOps: true, reason: "evidence withdrawn" });
  assert.equal(revoked.provenance, "self_reported");
});

// ---- site publish snapshot ----
test("publish requires headline, real bio and one published public item", () => {
  const { svc } = makeService();
  const bare = svc.createPortfolio({ ownerId: "u1", slug: "bare-one", displayName: "Bare One" });
  assert.throws(() => svc.publishSite({ portfolioId: bare.id, actorId: "u1" }), /headline/);
  svc.updatePortfolio({ portfolioId: bare.id, actorId: "u1",
    patch: { headline: "Dev", bio: "A sufficiently long biography for publishing here." } });
  assert.throws(() => svc.publishSite({ portfolioId: bare.id, actorId: "u1" }), /at least one published/);
  const priv = svc.createProject({ portfolioId: bare.id, actorId: "u1", title: "Secret Work",
    summary: "hidden", skills: ["node"], visibility: "private" });
  svc.publishProject({ projectId: priv.id, actorId: "u1" });
  assert.throws(() => svc.publishSite({ portfolioId: bare.id, actorId: "u1" }), /at least one published/);
});
test("snapshot is frozen: later edits/drafts/private/contact never leak until republish", () => {
  const { svc } = makeService();
  const { p, proj } = livePortfolio(svc);
  const secret = svc.createProject({ portfolioId: p.id, actorId: "user1", title: "Secret Project",
    summary: "hidden", skills: ["node"], visibility: "private" });
  svc.publishProject({ projectId: secret.id, actorId: "user1" });
  svc.createProject({ portfolioId: p.id, actorId: "user1", title: "Draft Project" });
  const pub = svc.publishSite({ portfolioId: p.id, actorId: "user1" });
  assert.equal(pub.publishVersion, 1);
  assert.match(pub.contentHash, /^[0-9a-f]{64}$/);
  let site = svc.getPublicSite("ayesha-dev");
  assert.deepEqual(site.projects.map((x) => x.title), ["Course Player"]);
  assert.equal(site.contact.email, undefined); // not opted in
  assert.equal(site.contact.phone, undefined);
  // Edits after publish do not change the live snapshot.
  svc.updateProject({ projectId: proj.id, actorId: "user1", patch: { title: "Renamed Player" } });
  svc.updatePortfolio({ portfolioId: p.id, actorId: "user1", patch: { headline: "Staff engineer" } });
  site = svc.getPublicSite("ayesha-dev");
  assert.equal(site.projects[0].title, "Course Player");
  assert.equal(site.headline, "Frontend developer");
  assert.equal(svc.previewSite({ portfolioId: p.id, actorId: "user1" }).hasUnpublishedChanges, true);
  // Opting contact in also waits for republish.
  svc.setContactVisibility({ portfolioId: p.id, actorId: "user1", showEmail: true });
  assert.equal(svc.getPublicSite("ayesha-dev").contact.email, undefined);
  const pub2 = svc.publishSite({ portfolioId: p.id, actorId: "user1" });
  assert.equal(pub2.publishVersion, 2);
  assert.notEqual(pub2.contentHash, pub.contentHash);
  site = svc.getPublicSite("ayesha-dev");
  assert.equal(site.projects[0].title, "Renamed Player");
  assert.equal(site.contact.email, "ayesha@example.com");
  assert.equal(site.contact.phone, undefined);
  // Republishing identical content is a no-op, not a fake new version.
  const pub3 = svc.publishSite({ portfolioId: p.id, actorId: "user1" });
  assert.equal(pub3.unchanged, true);
  assert.equal(pub3.publishVersion, 2);
});
test("unpublish and archive take the site offline; public reads do not leak existence", () => {
  const { svc } = makeService();
  const { p } = livePortfolio(svc);
  assert.throws(() => svc.getPublicSite("ayesha-dev"), (e) => e.code === "NOT_FOUND"); // draft
  svc.publishSite({ portfolioId: p.id, actorId: "user1" });
  assert.equal(svc.getPublicSite("AYESHA-DEV").slug, "ayesha-dev");
  svc.unpublishSite({ portfolioId: p.id, actorId: "user1" });
  assert.throws(() => svc.getPublicSite("ayesha-dev"), (e) => e.code === "NOT_FOUND");
  assert.throws(() => svc.exportPublicCv("ayesha-dev"), (e) => e.code === "NOT_FOUND");
  svc.publishSite({ portfolioId: p.id, actorId: "user1" });
  svc.archivePortfolio({ portfolioId: p.id, actorId: "user1" });
  assert.throws(() => svc.getPublicSite("ayesha-dev"), (e) => e.code === "NOT_FOUND");
});
test("hidden sections exclude their content from the snapshot", () => {
  const { svc } = makeService();
  const { p } = livePortfolio(svc, {
    sections: [{ key: "about", visible: true }, { key: "projects", visible: true },
      { key: "cv", visible: false }, { key: "skills", visible: false }, { key: "contact", visible: true }],
  });
  svc.publishSite({ portfolioId: p.id, actorId: "user1" });
  const site = svc.getPublicSite("ayesha-dev");
  assert.equal(site.cv.length, 0);
  assert.equal(site.skills.length, 0);
  assert.equal(site.projects.length, 1);
});
test("public listing reads snapshots only and filters by skill/text", () => {
  const { svc } = makeService();
  const { p } = livePortfolio(svc);
  svc.createPortfolio(profileInput({ ownerId: "user2", slug: "draft-person", displayName: "Draft Person" }));
  assert.equal(svc.listPublicPortfolios({}).total, 0);
  svc.publishSite({ portfolioId: p.id, actorId: "user1" });
  assert.equal(svc.listPublicPortfolios({}).total, 1);
  assert.equal(svc.listPublicPortfolios({ skill: "react" }).total, 1);
  assert.equal(svc.listPublicPortfolios({ skill: "python" }).total, 0);
  assert.equal(svc.listPublicPortfolios({ text: "frontend" }).total, 1);
  const row = svc.listPublicPortfolios({}).items[0];
  assert.equal(row.contact, undefined);
});

// ---- CV export & render ----
test("owner CV export includes private published items, drafts only on request; public CV is snapshot-only", () => {
  const { svc } = makeService();
  const { p } = livePortfolio(svc);
  const priv = svc.createCvEntry({ portfolioId: p.id, actorId: "user1", type: "education",
    title: "BSc CSE", organization: "Uni", visibility: "private" });
  svc.publishCvEntry({ cvEntryId: priv.id, actorId: "user1" });
  svc.createCvEntry({ portfolioId: p.id, actorId: "user1", type: "award", title: "Draft Award" });
  svc.publishSite({ portfolioId: p.id, actorId: "user1" });
  const ownerCv = svc.exportCv({ portfolioId: p.id, actorId: "user1" });
  assert.equal(ownerCv.education.length, 1);
  assert.equal(ownerCv.awards.length, 0);
  assert.equal(ownerCv.basics.email, "ayesha@example.com"); // owner's own export
  assert.equal(svc.exportCv({ portfolioId: p.id, actorId: "user1", includeDrafts: true }).awards.length, 1);
  const publicCv = svc.exportPublicCv("ayesha-dev");
  assert.equal(publicCv.education.length, 0); // private never public
  assert.equal(publicCv.basics.email, null); // contact not opted in
  assert.equal(publicCv.work[0].provenance, "self_reported");
  assert.match(publicCv.meta.source, /published_snapshot_v1/);
  assert.throws(() => svc.exportCv({ portfolioId: p.id, actorId: "user2" }), (e) => e.code === "FORBIDDEN");
});
test("HTML render escapes owner text and drops unsafe links; CV text labels provenance", () => {
  const { svc } = makeService();
  const { p } = livePortfolio(svc, { displayName: "<script>alert(1)</script>" });
  svc.publishSite({ portfolioId: p.id, actorId: "user1" });
  const html = renderPublicSiteHtml(svc.getPublicSite("ayesha-dev"));
  assert.ok(!html.includes("<script>alert"));
  assert.ok(html.includes("&lt;script&gt;"));
  assert.ok(html.includes("Self-reported"));
  const hostile = renderPublicSiteHtml({
    slug: "x", displayName: "X", sections: ["projects"], theme: "minimal", publishVersion: 1,
    links: [{ kind: "website", url: "javascript:alert(1)" }],
    projects: [{ title: "T", skills: [], provenance: "self_reported", liveUrl: "javascript:alert(2)" }],
    cv: [], skills: [], contact: {},
  });
  assert.ok(!hostile.includes("javascript:"));
  const text = renderCvText(svc.exportPublicCv("ayesha-dev"));
  assert.match(text, /EXPERIENCE/);
  assert.match(text, /\[Self-reported\]/);
  assert.ok(!text.includes("ayesha@example.com"));
});

// ---- reports & moderation ----
test("reports: no self-report, one open per reporter, ops resolve, owner cannot", () => {
  const { svc } = makeService();
  const { p } = livePortfolio(svc);
  svc.publishSite({ portfolioId: p.id, actorId: "user1" });
  assert.throws(() => svc.reportPortfolio({ slug: "ayesha-dev", reporterId: "user1",
    reason: "false_claim", detail: "reporting myself here" }), /your own/);
  const r = svc.reportPortfolio({ slug: "ayesha-dev", reporterId: "user2",
    reason: "false_claim", detail: "Degree claim looks fabricated." });
  assert.throws(() => svc.reportPortfolio({ slug: "ayesha-dev", reporterId: "user2",
    reason: "spam", detail: "second report attempt here" }), (e) => e.code === "CONFLICT");
  assert.throws(() => svc.listReports({ actorId: "user2" }), (e) => e.code === "FORBIDDEN");
  assert.throws(() => svc.resolveReport({ reportId: r.id, actorId: "user1", isOps: true,
    outcome: "dismiss", note: "mine" }), /never resolve/);
  const resolved = svc.resolveReport({ reportId: r.id, actorId: "ops1", isOps: true,
    outcome: "suspend", note: "Verified false degree claim." });
  assert.equal(resolved.status, "actioned");
  assert.equal(svc.getPortfolio({ portfolioId: p.id, actorId: "user1" }).status, "suspended");
  assert.throws(() => svc.getPublicSite("ayesha-dev"), (e) => e.code === "NOT_FOUND");
  assert.throws(() => svc.updatePortfolio({ portfolioId: p.id, actorId: "user1", patch: { headline: "x" } }),
    /suspended/);
  const restored = svc.restorePortfolio({ portfolioId: p.id, actorId: "ops1", isOps: true });
  assert.equal(restored.status, "unpublished"); // never silently back live
  assert.throws(() => svc.getPublicSite("ayesha-dev"), (e) => e.code === "NOT_FOUND");
  svc.publishSite({ portfolioId: p.id, actorId: "user1" });
  assert.equal(svc.getPublicSite("ayesha-dev").slug, "ayesha-dev");
});
test("withdraw report is a reporter-only safety exit", () => {
  const { svc } = makeService();
  const { p } = livePortfolio(svc);
  const r = svc.reportPortfolio({ portfolioId: p.id, reporterId: "user2",
    reason: "spam", detail: "Looks like spam to me." });
  assert.throws(() => svc.withdrawReport({ reportId: r.id, reporterId: "user3" }), (e) => e.code === "FORBIDDEN");
  assert.equal(svc.withdrawReport({ reportId: r.id, reporterId: "user2" }).status, "withdrawn");
});

// ---- kill-switch ----
test("kill-switch blocks new work but never traps: unpublish/hide/archive/withdraw stay open", () => {
  const { svc } = makeService();
  const { p, proj } = livePortfolio(svc);
  svc.setContactVisibility({ portfolioId: p.id, actorId: "user1", showEmail: true });
  svc.publishSite({ portfolioId: p.id, actorId: "user1" });
  const r = svc.reportPortfolio({ portfolioId: p.id, reporterId: "user2",
    reason: "spam", detail: "Looks like spam to me." });
  for (const flag of ["profileCreation", "projects", "cv", "publishing", "verification", "reports"]) {
    svc.killSwitch.set(flag, false, { by: "ops1", reason: "incident" });
  }
  assert.throws(() => svc.createPortfolio(profileInput({ ownerId: "u9", slug: "new-person" })),
    (e) => e.code === "MODULE_DISABLED");
  assert.throws(() => svc.createProject({ portfolioId: p.id, actorId: "user1", title: "New One" }),
    (e) => e.code === "MODULE_DISABLED");
  assert.throws(() => svc.addSkill({ portfolioId: p.id, actorId: "user1", name: "vue" }),
    (e) => e.code === "MODULE_DISABLED");
  assert.throws(() => svc.publishSite({ portfolioId: p.id, actorId: "user1" }),
    (e) => e.code === "MODULE_DISABLED");
  assert.throws(() => svc.verifyItem({ kind: "project", itemId: proj.id, actorId: "ops1", isOps: true,
    provenance: "platform_verified", evidenceRef: "ev" }), (e) => e.code === "MODULE_DISABLED");
  assert.throws(() => svc.setContactVisibility({ portfolioId: p.id, actorId: "user1", showPhone: true }),
    (e) => e.code === "MODULE_DISABLED");
  // Safety exits + reads still work.
  assert.equal(svc.getPublicSite("ayesha-dev").slug, "ayesha-dev");
  svc.setContactVisibility({ portfolioId: p.id, actorId: "user1", showEmail: false });
  svc.unpublishProject({ projectId: proj.id, actorId: "user1" });
  svc.withdrawReport({ reportId: r.id, reporterId: "user2" });
  svc.unpublishSite({ portfolioId: p.id, actorId: "user1" });
  assert.throws(() => svc.getPublicSite("ayesha-dev"), (e) => e.code === "NOT_FOUND");
  // Module flag blocks everything mutating; disabling needs actor + reason.
  assert.throws(() => svc.killSwitch.set("module", false, { by: "ops1" }), (e) => e.code === "REASON_REQUIRED");
  assert.throws(() => svc.killSwitch.set("bogus", false, { by: "ops1", reason: "x" }), (e) => e.code === "UNKNOWN_FLAG");
  svc.killSwitch.set("module", false, { by: "ops1", reason: "full stop" });
  assert.throws(() => svc.archivePortfolio({ portfolioId: p.id, actorId: "user1" }),
    (e) => e.code === "MODULE_DISABLED");
  assert.equal(svc.summaryForOwner("user1").slug, "ayesha-dev"); // reads stay up
});
test("audit log records the flow and is owner/ops only", () => {
  const { svc } = makeService();
  const { p } = livePortfolio(svc);
  svc.publishSite({ portfolioId: p.id, actorId: "user1" });
  const audit = svc.listAudit({ portfolioId: p.id, actorId: "user1" });
  const actions = audit.map((a) => a.action);
  for (const expected of ["portfolio.created", "project.created", "project.published", "cv.created", "site.published"]) {
    assert.ok(actions.includes(expected), expected);
  }
  assert.throws(() => svc.listAudit({ portfolioId: p.id, actorId: "user2" }), (e) => e.code === "FORBIDDEN");
  const summary = svc.summaryForOwner("user1");
  assert.equal(summary.projects.published, 1);
  assert.equal(summary.source, "recorded_rows_only");
});

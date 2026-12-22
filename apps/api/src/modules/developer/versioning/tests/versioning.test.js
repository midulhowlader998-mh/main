import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { VersioningService, parseVersion, compareVersion, satisfiesRange,
  versioningScreen, createVersioningRoutes, VERSIONING_ROUTES,
  ARTIFACT_KINDS, VERSIONING_ROLES, errorMessages } from "../index.js";

const dev = { tenantId: "t1", actorId: "dev1", role: "developer" };
const dev2 = { tenantId: "t1", actorId: "dev2", role: "developer" };
const reviewer = { tenantId: "t1", actorId: "rev1", role: "reviewer" };
const admin = { tenantId: "t1", actorId: "root1", role: "super_admin" };
const site = { tenantId: "t1", actorId: "site1", role: "site_owner" };
const mk = (opts = {}) => new VersioningService(opts);
const changelog = { changelogBn: "নতুন সুবিধা", changelogEn: "New feature" };
function withArtifact(s, kind = "plugin") {
  s.createArtifact(dev, { artifactId: "my-plugin", kind, name: "আমার প্লাগইন" });
  return s;
}
async function publish(s, version, over = {}, approveBody = {}) {
  s.draftVersion(dev, "my-plugin", { version, ...changelog, ...over });
  s.approveVersion(reviewer, "my-plugin", version,
    { capabilityReviewConfirmed: true, ...approveBody });
  return s.publishVersion(dev, "my-plugin", version);
}

test("গণনা: পণ্যের ধরন ৪, ভূমিকা ৪, পথ ১৭", () => {
  assert.equal(ARTIFACT_KINDS.length, 4);
  assert.equal(VERSIONING_ROLES.length, 4);
  assert.equal(VERSIONING_ROUTES.length, 17);
  assert.equal(new Set(VERSIONING_ROUTES).size, 17);
});

test("semver: সঠিক আকার, প্রি-রিলিজ ক্রম, ভুল আকার প্রত্যাখ্যান", () => {
  assert.deepEqual(parseVersion("1.2.3"),
    { major: 1, minor: 2, patch: 3, prerelease: [] });
  assert.ok(compareVersion("1.0.0-alpha", "1.0.0") < 0);
  assert.ok(compareVersion("1.0.0-alpha.1", "1.0.0-alpha.beta") < 0);
  assert.ok(compareVersion("2.0.0", "1.9.9") > 0);
  for (const bad of ["1.2", "v1.2.3", "01.2.3", "1.2.3.4", "", 123, null])
    assert.throws(() => parseVersion(bad), (e) => e.code === "INVALID_VERSION");
});

test("সামঞ্জস্য-পরিসর: ^, ~, তুলনা, অথবা, তারকা; ভুল পরিসর প্রত্যাখ্যান", () => {
  assert.ok(satisfiesRange("1.9.0", "^1.2.0"));
  assert.ok(!satisfiesRange("2.0.0", "^1.2.0"));
  assert.ok(satisfiesRange("0.2.9", "^0.2.3"));
  assert.ok(!satisfiesRange("0.3.0", "^0.2.3"));
  assert.ok(satisfiesRange("1.2.9", "~1.2.0"));
  assert.ok(!satisfiesRange("1.3.0", "~1.2.0"));
  assert.ok(satisfiesRange("3.0.0", ">=2.0.0 <4.0.0"));
  assert.ok(satisfiesRange("5.0.0", "^1.0.0 || >=5.0.0"));
  assert.ok(satisfiesRange("9.9.9", "*"));
  for (const bad of ["", "=>1.0.0", "^x", "1.2", ">= ", 42])
    assert.throws(() => satisfiesRange("1.0.0", bad),
      (e) => e.code === "INVALID_RANGE");
});

test("মূল প্রবাহ: খসড়া → অনুমোদন → প্রকাশ, সইহীন সৎভাবে", async () => {
  const s = withArtifact(mk());
  const draft = s.draftVersion(dev, "my-plugin",
    { version: "1.0.0", ...changelog, capabilities: ["content.read"] });
  assert.equal(draft.state, "draft");
  assert.deepEqual(draft.addedCapabilities, ["content.read"]);
  const approved = s.approveVersion(reviewer, "my-plugin", "1.0.0",
    { capabilityReviewConfirmed: true });
  assert.equal(approved.state, "approved");
  const published = await s.publishVersion(dev, "my-plugin", "1.0.0");
  assert.equal(published.state, "published");
  assert.equal(published.signatureState, "unsigned");
  assert.equal(published.signature, null);
  assert.equal(s.getArtifact(dev, "my-plugin").latestPublished, "1.0.0");
  const audit = s.auditTrail(admin);
  assert.equal(audit.auditChain, false);
  assert.deepEqual(audit.audit.map((r) => r.action),
    ["artifact.create", "version.draft", "version.approve", "version.publish"]);
});

test("পরিবর্তন-তালিকা দুই ভাষাতেই বাধ্যতামূলক", () => {
  const s = withArtifact(mk());
  for (const body of [{ version: "1.0.0" },
    { version: "1.0.0", changelogBn: "শুধু বাংলা" },
    { version: "1.0.0", changelogEn: "only English" },
    { version: "1.0.0", changelogBn: "  ", changelogEn: "x" }])
    assert.throws(() => s.draftVersion(dev, "my-plugin", body),
      (e) => e.code === "CHANGELOG_REQUIRED");
  assert.equal(s.listVersions(dev, "my-plugin").total, 0);
});

test("ভাঙন-পরিবর্তনে বড় বৃদ্ধি, বড় বৃদ্ধিতে ভাঙন ঘোষণা — দুই দিকেই", async () => {
  const s = withArtifact(mk());
  await publish(s, "1.2.0");
  assert.throws(() => s.draftVersion(dev, "my-plugin",
    { version: "1.3.0", ...changelog, breaking: true }),
    (e) => e.code === "BREAKING_REQUIRES_MAJOR");
  assert.throws(() => s.draftVersion(dev, "my-plugin",
    { version: "2.0.0", ...changelog }),
    (e) => e.code === "MAJOR_REQUIRES_BREAKING");
  const ok = s.draftVersion(dev, "my-plugin",
    { version: "2.0.0", ...changelog, breaking: true });
  assert.equal(ok.breaking, true);
});

test("একই সংখ্যা আবার নয় — প্রত্যাহারের পরও নয়; পুরোনো সংখ্যা প্রকাশ নয়", async () => {
  const s = withArtifact(mk());
  await publish(s, "1.0.0");
  await publish(s, "1.1.0");
  s.yankVersion(reviewer, "my-plugin", "1.1.0", "নিরাপত্তা ত্রুটি");
  assert.throws(() => s.draftVersion(dev, "my-plugin",
    { version: "1.1.0", ...changelog }), (e) => e.code === "VERSION_EXISTS");
  assert.throws(() => s.draftVersion(dev, "my-plugin",
    { version: "0.9.0", ...changelog }),
    (e) => e.code === "VERSION_NOT_NEWER");
});

test("নতুন ক্ষমতা যোগ হলে পর্যালোচকের আলাদা নিশ্চয়তা ছাড়া অনুমোদন নয়", async () => {
  const s = withArtifact(mk());
  await publish(s, "1.0.0", { capabilities: ["content.read"] });
  s.draftVersion(dev, "my-plugin", { version: "1.1.0", ...changelog,
    capabilities: ["content.read", "mail.send"] });
  assert.throws(() => s.approveVersion(reviewer, "my-plugin", "1.1.0", {}),
    (e) => e.code === "CAPABILITY_REVIEW_REQUIRED"
      && e.details.addedCapabilities.includes("mail.send"));
  const ok = s.approveVersion(reviewer, "my-plugin", "1.1.0",
    { capabilityReviewConfirmed: true });
  assert.equal(ok.state, "approved");
});

test("অনুমোদনের পর খসড়া বদলালে আবার পর্যালোচনা", async () => {
  const s = withArtifact(mk());
  await publish(s, "1.0.0", { capabilities: ["content.read"] });
  s.draftVersion(dev, "my-plugin", { version: "1.1.0", ...changelog,
    capabilities: ["content.read"] });
  s.approveVersion(reviewer, "my-plugin", "1.1.0", {});
  const edited = s.updateDraft(dev, "my-plugin", "1.1.0",
    { capabilities: ["content.read", "mail.send"] });
  assert.equal(edited.state, "draft");
  assert.equal(edited.approvedBy, null);
  assert.equal(edited.reReviewRequired, true);
  assert.deepEqual(edited.addedCapabilities, ["mail.send"]);
  await assert.rejects(() => s.publishVersion(dev, "my-plugin", "1.1.0"),
    (e) => e.code === "INVALID_STATE");
});

test("প্রত্যাহারে কারণ বাধ্যতামূলক, কারণ সবাই দেখেন", async () => {
  const s = withArtifact(mk());
  await publish(s, "1.0.0");
  assert.throws(() => s.yankVersion(reviewer, "my-plugin", "1.0.0", " "),
    (e) => e.code === "YANK_REASON_REQUIRED");
  const yanked = s.yankVersion(reviewer, "my-plugin", "1.0.0", "তথ্য ফাঁস");
  assert.equal(yanked.state, "yanked");
  assert.equal(s.getVersion(site, "my-plugin", "1.0.0").yankReason, "তথ্য ফাঁস");
  assert.equal(s.getArtifact(dev, "my-plugin").latestPublished, null);
});

test("সইয়ের পোর্ট থাকলে সইসহ প্রকাশ; পোর্ট ব্যর্থ হলে প্রকাশ নয়", async () => {
  const s = withArtifact(mk({
    signingPort: async ({ artifactId, version }) =>
      ({ signature: `sig-${artifactId}-${version}`, keyId: "key-1" }) }));
  const published = await publish(s, "1.0.0");
  assert.equal(published.signatureState, "signed");
  assert.equal(published.signingKeyId, "key-1");
  const bad = withArtifact(mk({ signingPort: async () => ({}) }));
  bad.draftVersion(dev, "my-plugin", { version: "1.0.0", ...changelog });
  bad.approveVersion(reviewer, "my-plugin", "1.0.0", {});
  await assert.rejects(() => bad.publishVersion(dev, "my-plugin", "1.0.0"),
    (e) => e.code === "SIGNING_FAILED");
  assert.equal(bad.getVersion(dev, "my-plugin", "1.0.0").state, "approved");
});

test("হালনাগাদ-যাচাই: নতুন আছে, ভাঙনসহ, প্রত্যাহার করা বর্তমান", async () => {
  const s = withArtifact(mk());
  await publish(s, "1.0.0");
  await publish(s, "2.0.0", { breaking: true });
  const up = await s.checkUpdate(site, "my-plugin", "1.0.0");
  assert.equal(up.updateAvailable, true);
  assert.equal(up.breaking, true);
  assert.equal(up.latestPublished, "2.0.0");
  const current = await s.checkUpdate(site, "my-plugin", "2.0.0");
  assert.equal(current.updateAvailable, false);
  s.yankVersion(reviewer, "my-plugin", "2.0.0", "ত্রুটি");
  const yanked = await s.checkUpdate(site, "my-plugin", "2.0.0");
  assert.equal(yanked.currentYanked, true);
  assert.equal(yanked.latestPublished, "1.0.0");
});

test("অজানা পণ্যের হালনাগাদ: পোর্ট অসংযুক্ত হলে অজানা, ভুয়া 'নেই' নয়", async () => {
  const s = mk();
  await assert.rejects(() => s.checkUpdate(site, "unknown-thing", "1.0.0"),
    (e) => e.code === "PORT_UNBOUND" && e.status === 503);
  const bound = mk({ registryPort: async () => ({ latestPublished: "3.0.0" }) });
  const up = await bound.checkUpdate(site, "unknown-thing", "1.0.0");
  assert.equal(up.updateAvailable, true);
  assert.equal(up.breaking, true);
  assert.equal(up.source, "registry");
  const malformed = mk({ registryPort: async () => ({}) });
  await assert.rejects(
    () => malformed.checkUpdate(site, "unknown-thing", "1.0.0"),
    (e) => e.code === "PORT_UNBOUND");
});

test("সামঞ্জস্য-যাচাই: মিল, অমিল, তথ্য না থাকলে অজানা", async () => {
  const s = withArtifact(mk());
  await publish(s, "1.0.0", { compatibility: { platform: "^2.0.0" } });
  assert.equal(s.checkCompatibility(site, "my-plugin", "1.0.0",
    { platform: "2.5.0" }).compatible, true);
  assert.equal(s.checkCompatibility(site, "my-plugin", "1.0.0",
    { platform: "3.0.0" }).compatible, false);
  assert.equal(s.checkCompatibility(site, "my-plugin", "1.0.0",
    {}).compatible, null);
});

test("স্থাপন ও রোলব্যাক: আগের প্রকাশিতে ফেরা, প্রত্যাহার এড়িয়ে", async () => {
  const s = withArtifact(mk());
  await publish(s, "1.0.0");
  await publish(s, "1.1.0");
  await publish(s, "1.2.0");
  s.yankVersion(reviewer, "my-plugin", "1.1.0", "ত্রুটি");
  s.recordInstallation(site, { siteId: "site-a",
    artifactId: "my-plugin", version: "1.2.0" });
  const back = s.rollbackInstallation(site, "site-a", "my-plugin");
  assert.equal(back.fromVersion, "1.2.0");
  assert.equal(back.version, "1.0.0"); // 1.1.0 প্রত্যাহার করা, এড়ানো হয়েছে
  assert.throws(() => s.rollbackInstallation(site, "site-a", "my-plugin"),
    (e) => e.code === "NO_ROLLBACK_TARGET");
  assert.equal(s.listInstallations(site, "site-a").total, 1);
});

test("দ্বৈত জমা: একই idempotency চাবিতে একই খসড়া ফেরে", () => {
  const s = withArtifact(mk());
  const first = s.draftVersion(dev, "my-plugin",
    { version: "1.0.0", ...changelog, idempotencyKey: "abc" });
  const again = s.draftVersion(dev, "my-plugin",
    { version: "1.0.0", ...changelog, idempotencyKey: "abc" });
  assert.equal(first.duplicate, false);
  assert.equal(again.duplicate, true);
  assert.equal(s.listVersions(dev, "my-plugin").total, 1);
});

test("পর্দা: সৎ খালি, একটিমাত্র ভাষা-বদল, সইহীন ও অজানা হালনাগাদ সৎ", async () => {
  const empty = versioningScreen({}, "bn");
  assert.equal(empty.versions.emptyLabel, "এখনো কোনো সংস্করণ নেই।");
  assert.equal(empty.languageToggle.count, 1);
  assert.equal(empty.update.known, false);
  const s = withArtifact(mk());
  const published = await publish(s, "1.0.0");
  const screen = versioningScreen(
    { versions: [published], role: "site_owner" }, "en");
  assert.equal(screen.versions.cards[0].signatureLabel,
    "Unsigned (signing service not connected)");
  assert.equal(screen.versions.cards[0].changelog, "New feature");
});

test("পথ-কারখানা: মূল প্রবাহ HTTP আকারে, ভুল পথে সৎ ত্রুটি", async () => {
  const s = mk();
  const handle = createVersioningRoutes(s);
  let r = await handle({ method: "POST",
    path: "/api/developer/versioning/artifacts", actor: dev,
    body: { artifactId: "my-theme", kind: "theme", name: "থিম" } });
  assert.equal(r.status, 201);
  r = await handle({ method: "POST",
    path: "/api/developer/versioning/artifacts/my-theme/versions",
    actor: dev, body: { version: "1.0.0", ...changelog } });
  assert.equal(r.status, 201);
  r = await handle({ method: "POST",
    path: "/api/developer/versioning/artifacts/my-theme/versions/1.0.0/approve",
    actor: reviewer, body: {} });
  assert.equal(r.status, 200);
  r = await handle({ method: "POST",
    path: "/api/developer/versioning/artifacts/my-theme/versions/1.0.0/publish",
    actor: dev });
  assert.equal(r.status, 200);
  assert.equal(r.body.signatureState, "unsigned");
  r = await handle({ method: "GET",
    path: "/api/developer/versioning/artifacts/my-theme/update-check",
    actor: site, query: { current: "0.9.0" } });
  assert.equal(r.body.updateAvailable, true);
  r = await handle({ method: "DELETE",
    path: "/api/developer/versioning/artifacts", actor: dev });
  assert.equal(r.status, 405);
  assert.ok(r.body.error.messages.bn);
  r = await handle({ method: "GET", path: "/elsewhere", actor: dev });
  assert.equal(r.status, 404);
});

test("মাইগ্রেশন পাঠে: RLS বাধ্যতামূলক, সইহীনের সততা, down আছে", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_versioning.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_versioning.down.sql", import.meta.url), "utf8");
  for (const t of ["versioning_artifacts", "versioning_versions",
    "versioning_installations", "versioning_audit"]) {
    assert.ok(sql.includes(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`), t);
    assert.ok(down.includes(`DROP TABLE IF EXISTS ${t}`), t);
  }
  assert.ok(sql.includes("signature_state = 'unsigned' AND signature IS NULL"));
  assert.ok(sql.includes("approved_by <> drafted_by"));
  assert.ok(sql.includes("NOT applied to any live database"));
});

test("পরিসংখ্যানে গ্রাহক ০, আয় ০, পাইলট ০; ত্রুটি দুই ভাষায়", async () => {
  const s = withArtifact(mk());
  await publish(s, "1.0.0");
  const stats = s.stats(admin);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  assert.equal(stats.unsignedPublished, 1);
  assert.equal(stats.signingBound, false);
  for (const code of ["VERSION_EXISTS", "PORT_UNBOUND", "SELF_REVIEW"]) {
    assert.ok(errorMessages(code).bn.length > 0);
    assert.ok(errorMessages(code).en.length > 0);
  }
  assert.equal(dev2.role, "developer"); // ভূমিকা-তালিকার বাইরে কেউ নয়
});

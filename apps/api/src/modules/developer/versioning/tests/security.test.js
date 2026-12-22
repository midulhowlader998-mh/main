import { test } from "node:test";
import assert from "node:assert/strict";
import { VersioningService, createVersioningRoutes } from "../index.js";

const dev = { tenantId: "t1", actorId: "dev1", role: "developer" };
const dev2 = { tenantId: "t1", actorId: "dev2", role: "developer" };
const reviewer = { tenantId: "t1", actorId: "rev1", role: "reviewer" };
const admin = { tenantId: "t1", actorId: "root1", role: "super_admin" };
const site = { tenantId: "t1", actorId: "site1", role: "site_owner" };
const otherTenant = { tenantId: "t2", actorId: "dev1", role: "developer" };
const changelog = { changelogBn: "পরিবর্তন", changelogEn: "Change" };
function seeded(opts = {}) {
  const s = new VersioningService(opts);
  s.createArtifact(dev, { artifactId: "my-plugin", kind: "plugin", name: "প্লাগইন" });
  return s;
}
async function published(s, version = "1.0.0", over = {}) {
  s.draftVersion(dev, "my-plugin", { version, ...changelog, ...over });
  s.approveVersion(reviewer, "my-plugin", version,
    { capabilityReviewConfirmed: true });
  return s.publishVersion(dev, "my-plugin", version);
}

test("নিজের খসড়া নিজে অনুমোদন নয় — ভূমিকা বদলেও নয়", () => {
  const s = seeded();
  s.draftVersion(dev, "my-plugin", { version: "1.0.0", ...changelog });
  const selfReviewer = { tenantId: "t1", actorId: "dev1", role: "reviewer" };
  assert.throws(() => s.approveVersion(selfReviewer, "my-plugin", "1.0.0", {}),
    (e) => e.code === "SELF_REVIEW");
  assert.throws(() => s.approveVersion(dev, "my-plugin", "1.0.0", {}),
    (e) => e.code === "FORBIDDEN");
  assert.equal(s.getVersion(dev, "my-plugin", "1.0.0").state, "draft");
});

test("অনুমোদন ছাড়া প্রকাশ নয়; খসড়া থেকে সরাসরি প্রত্যাহার নয়", async () => {
  const s = seeded();
  s.draftVersion(dev, "my-plugin", { version: "1.0.0", ...changelog });
  await assert.rejects(() => s.publishVersion(dev, "my-plugin", "1.0.0"),
    (e) => e.code === "INVALID_STATE");
  assert.throws(() => s.yankVersion(reviewer, "my-plugin", "1.0.0", "কারণ"),
    (e) => e.code === "INVALID_STATE");
});

test("অন্য ভাড়াটে: পণ্য, সংস্করণ, তালিকা, অডিট — কিছুই ফাঁস নয়", async () => {
  const s = seeded();
  await published(s);
  assert.throws(() => s.getArtifact(otherTenant, "my-plugin"),
    (e) => e.code === "NOT_FOUND");
  assert.throws(() => s.getVersion(otherTenant, "my-plugin", "1.0.0"),
    (e) => e.code === "NOT_FOUND");
  assert.equal(s.listArtifacts(otherTenant).total, 0);
  const otherAdmin = { tenantId: "t2", actorId: "root9", role: "super_admin" };
  assert.equal(s.auditTrail(otherAdmin).total, 0);
  assert.equal(s.stats(otherAdmin).artifacts, 0);
});

test("খসড়া অন্য ডেভেলপার ও সাইট-মালিক দেখেন না; প্রকাশিত দেখেন", async () => {
  const s = seeded();
  s.draftVersion(dev, "my-plugin", { version: "1.0.0", ...changelog });
  assert.throws(() => s.getArtifact(dev2, "my-plugin"),
    (e) => e.code === "NOT_FOUND");
  assert.throws(() => s.getVersion(site, "my-plugin", "1.0.0"),
    (e) => e.code === "NOT_FOUND");
  s.approveVersion(reviewer, "my-plugin", "1.0.0", {});
  await s.publishVersion(dev, "my-plugin", "1.0.0");
  s.draftVersion(dev, "my-plugin", { version: "1.1.0", ...changelog });
  assert.equal(s.listVersions(site, "my-plugin").total, 1);
  assert.equal(s.listVersions(dev, "my-plugin").total, 2);
});

test("দেহে ভাড়াটে/ভূমিকা/অবস্থা/সই ঢোকানো প্রত্যাখ্যান", () => {
  const s = seeded();
  for (const field of ["tenantId", "role", "state", "signature",
    "signatureState", "approvedBy", "ownerId"])
    assert.throws(() => s.draftVersion(dev, "my-plugin",
      { version: "1.0.0", ...changelog, [field]: "x" }),
      (e) => e.code === "FORBIDDEN_FIELD", field);
  assert.equal(s.listVersions(dev, "my-plugin").total, 0);
});

test("ভূমিকার সীমা: সাইট-মালিক খসড়া নয়, ডেভেলপার অনুমোদন নয়, অন্যের পণ্যে খসড়া নয়", async () => {
  const s = seeded();
  assert.throws(() => s.createArtifact(site,
    { artifactId: "x-plugin", kind: "plugin", name: "x" }),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.draftVersion(dev2, "my-plugin",
    { version: "1.0.0", ...changelog }), (e) => e.code === "NOT_FOUND");
  await published(s);
  assert.throws(() => s.yankVersion(dev2, "my-plugin", "1.0.0", "কারণ"),
    (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.auditTrail(dev), (e) => e.code === "FORBIDDEN");
  assert.throws(() => s.stats(reviewer), (e) => e.code === "FORBIDDEN");
});

test("অজানা ভূমিকা ও ভাঙা অভিনেতা প্রত্যাখ্যান", () => {
  const s = seeded();
  for (const actor of [null, {}, { tenantId: "t1", actorId: "x", role: "root" },
    { tenantId: "../t", actorId: "x", role: "developer" }])
    assert.throws(() => s.listArtifacts(actor), (e) => e.code === "FORBIDDEN");
});

test("ক্ষমতার নামে ওয়াইল্ডকার্ড/অদ্ভুত অক্ষর নয়; হ্যাশের আকার যাচাই", () => {
  const s = seeded();
  for (const caps of [["*"], ["Mail.Send"], ["a b"], [".."], "content.read"])
    assert.throws(() => s.draftVersion(dev, "my-plugin",
      { version: "1.0.0", ...changelog, capabilities: caps }),
      (e) => e.code === "INVALID_CAPABILITY");
  assert.throws(() => s.draftVersion(dev, "my-plugin",
    { version: "1.0.0", ...changelog, contentHash: "xyz" }),
    (e) => e.code === "VALIDATION");
});

test("প্রকাশিত সংস্করণ বদলানো যায় না", async () => {
  const s = seeded();
  await published(s);
  assert.throws(() => s.updateDraft(dev, "my-plugin", "1.0.0",
    { changelogBn: "বদল", changelogEn: "changed" }),
    (e) => e.code === "INVALID_STATE");
  assert.equal(s.getVersion(dev, "my-plugin", "1.0.0").changelogEn, "Change");
});

test("নতুন লেখা বন্ধ থাকলেও প্রত্যাহার ও রোলব্যাক চলে", async () => {
  const s = seeded();
  await published(s, "1.0.0");
  await published(s, "1.1.0");
  s.recordInstallation(site, { siteId: "site-a",
    artifactId: "my-plugin", version: "1.1.0" });
  s.writesEnabled = false;
  assert.throws(() => s.draftVersion(dev, "my-plugin",
    { version: "1.2.0", ...changelog }), (e) => e.code === "MODULE_DISABLED");
  const back = s.rollbackInstallation(site, "site-a", "my-plugin");
  assert.equal(back.version, "1.0.0");
  const yanked = s.yankVersion(reviewer, "my-plugin", "1.1.0", "ত্রুটি");
  assert.equal(yanked.state, "yanked");
});

test("অন্যের স্থাপন রোলব্যাক নয়; অপ্রকাশিত সংস্করণ স্থাপন নয়", async () => {
  const s = seeded();
  await published(s, "1.0.0");
  await published(s, "1.1.0");
  s.recordInstallation(site, { siteId: "site-a",
    artifactId: "my-plugin", version: "1.1.0" });
  const otherSite = { tenantId: "t1", actorId: "site2", role: "site_owner" };
  assert.throws(() => s.rollbackInstallation(otherSite, "site-a", "my-plugin"),
    (e) => e.code === "NOT_FOUND");
  s.draftVersion(dev, "my-plugin", { version: "1.2.0", ...changelog });
  // খসড়া সাইট-মালিকের কাছে অস্তিত্ব-ফাঁস ছাড়া "পাওয়া যায়নি"।
  assert.throws(() => s.recordInstallation(site, { siteId: "site-a",
    artifactId: "my-plugin", version: "1.2.0" }),
    (e) => e.code === "NOT_FOUND");
});

test("পথে দেহের ভূমিকা-দাবি কাজ করে না; অধিবেশনের ভূমিকাই চূড়ান্ত", async () => {
  const s = seeded();
  s.draftVersion(dev, "my-plugin", { version: "1.0.0", ...changelog });
  const handle = createVersioningRoutes(s);
  const r = await handle({ method: "POST",
    path: "/api/developer/versioning/artifacts/my-plugin/versions/1.0.0/approve",
    actor: dev, body: { role: "super_admin" } });
  assert.equal(r.status, 400);
  assert.equal(r.body.error.code, "FORBIDDEN_FIELD");
  assert.equal(s.getVersion(dev, "my-plugin", "1.0.0").state, "draft");
  assert.ok(admin.role === "super_admin");
});

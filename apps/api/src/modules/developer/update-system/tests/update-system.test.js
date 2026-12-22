import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { UpdateSystemService, updateSystemScreen,
  createUpdateSystemRoutes, UPDATE_SYSTEM_ROUTES, UPDATE_KINDS,
  UPDATE_CHANNELS, UPDATE_ROLES, RELEASE_STATES,
  SECURITY_REASON_CODES, HALT_REASON_CODES,
  errorMessages } from "../index.js";

const dev = { tenantId: "t1", actorId: "dev1", role: "developer" };
const dev2 = { tenantId: "t1", actorId: "dev2", role: "developer" };
const other = { tenantId: "t2", actorId: "dev9", role: "developer" };
const reviewer = { tenantId: "t1", actorId: "rev1",
  role: "reviewer" };
const site = { tenantId: "t1", actorId: "site1",
  role: "site_owner" };
const admin = { tenantId: "t1", actorId: "root1",
  role: "super_admin" };
const fp = (c) => c.repeat(64);
const body = (over = {}) => ({
  releaseId: "aurora-1-1-0", kind: "theme",
  artifactId: "aurora-theme", version: "1.1.0",
  rollbackVersion: "1.0.0",
  changelogBn: "নতুন রঙ ও দ্রুত লোড।",
  changelogEn: "New colours and faster loading.",
  breaking: false, mandatorySecurity: false, channel: "stable",
  contentHash: fp("a"), stages: [5, 25, 100], ...over });
const check = (over = {}) => ({ kind: "theme",
  artifactId: "aurora-theme", currentVersion: "1.0.0", ...over });
const throwsCode = (fn, code) =>
  assert.throws(fn, (e) => e.code === code);
function rolling(s, over = {}) {
  const r = s.createRelease(dev, body(over));
  s.approveRelease(reviewer, r.releaseId,
    { mandatoryConfirmed: true });
  return s.startRollout(dev, r.releaseId);
}

test("গণনা: ধরন ৪, চ্যানেল ২, ভূমিকা ৪, অবস্থা ৭, কারণ ৪+৪, পথ ১৫", () => {
  assert.equal(UPDATE_KINDS.length, 4);
  assert.equal(UPDATE_CHANNELS.length, 2);
  assert.equal(UPDATE_ROLES.length, 4);
  assert.equal(RELEASE_STATES.length, 7);
  assert.equal(SECURITY_REASON_CODES.length, 4);
  assert.equal(HALT_REASON_CODES.length, 4);
  assert.equal(UPDATE_SYSTEM_ROUTES.length, 15);
  assert.equal(new Set(UPDATE_SYSTEM_ROUTES).size, 15);
});

test("রিলিজ খসড়ায় তৈরি হয়, ঘোষণামূলক ও ফেরার লিংকসহ", () => {
  const s = new UpdateSystemService();
  const r = s.createRelease(dev, body());
  assert.equal(r.state, "draft");
  assert.equal(r.currentPercent, 0);
  assert.equal(r.delivery.state, "declarative_only");
  assert.equal(r.delivery.live, false);
  assert.equal(r.delivery.appliedCount, null);
  assert.equal(r.rollback.toVersion, "1.0.0");
  assert.match(r.rollback.path, /rollback$/);
  assert.equal(s.listReleases(dev).total, 1);
});

test("ফেরার সংস্করণ ছাড়া বা বড় ফেরার সংস্করণে রিলিজ হয় না", () => {
  const s = new UpdateSystemService();
  throwsCode(() => s.createRelease(dev,
    body({ rollbackVersion: undefined })),
    "ROLLBACK_VERSION_REQUIRED");
  throwsCode(() => s.createRelease(dev,
    body({ rollbackVersion: "1.1.0" })),
    "ROLLBACK_VERSION_REQUIRED");
  throwsCode(() => s.createRelease(dev,
    body({ rollbackVersion: "2.0.0" })),
    "ROLLBACK_VERSION_REQUIRED");
  assert.equal(s.listReleases(dev).total, 0);
});

test("পরিবর্তন-তালিকা দুই ভাষাতেই বাধ্যতামূলক", () => {
  const s = new UpdateSystemService();
  throwsCode(() => s.createRelease(dev, body({ changelogBn: "" })),
    "CHANGELOG_REQUIRED");
  throwsCode(() => s.createRelease(dev, body({ changelogEn: " " })),
    "CHANGELOG_REQUIRED");
  assert.equal(s.listReleases(dev).total, 0);
});

test("ধাপের নিয়ম: ২–৫টি, বাড়তে থাকা, শেষটি ১০০", () => {
  const s = new UpdateSystemService();
  for (const stages of [[100], [50, 50, 100], [25, 5, 100],
    [5, 25, 90], [0, 100], [5, 25, 50, 75, 90, 100],
    [5.5, 100], "5,100"])
    throwsCode(() => s.createRelease(dev, body({ stages })),
      "INVALID_STAGES");
  assert.equal(s.createRelease(dev, body({ stages: [1, 100] }))
    .stages.length, 2);
});

test("ভাঙন ও বড় বৃদ্ধি দুই দিকেই সৎ", () => {
  const s = new UpdateSystemService();
  throwsCode(() => s.createRelease(dev, body({
    version: "2.0.0", breaking: false })),
    "MAJOR_REQUIRES_BREAKING");
  throwsCode(() => s.createRelease(dev, body({ breaking: true })),
    "BREAKING_REQUIRES_MAJOR");
  const r = s.createRelease(dev,
    body({ version: "2.0.0", breaking: true }));
  assert.equal(r.breaking, true);
});

test("বাধ্যতামূলক নিরাপত্তা: কারণ, স্থিতিশীল চ্যানেল ও নিশ্চয়তা", () => {
  const s = new UpdateSystemService();
  throwsCode(() => s.createRelease(dev,
    body({ mandatorySecurity: true })),
    "MANDATORY_REASON_REQUIRED");
  throwsCode(() => s.createRelease(dev, body({
    mandatorySecurity: true,
    securityReasonCode: "active_exploit", channel: "beta" })),
    "MANDATORY_REQUIRES_STABLE");
  const r = s.createRelease(dev, body({
    mandatorySecurity: true,
    securityReasonCode: "active_exploit" }));
  throwsCode(() => s.approveRelease(reviewer, r.releaseId, {}),
    "MANDATORY_CONFIRM_REQUIRED");
  assert.equal(s.getRelease(dev, r.releaseId).state, "draft");
  assert.equal(s.approveRelease(reviewer, r.releaseId,
    { mandatoryConfirmed: true }).state, "approved");
});

test("নিজের রিলিজ নিজে অনুমোদন নয়, অনুমোদনের পর বদলে আবার পর্যালোচনা", () => {
  const s = new UpdateSystemService();
  const r = s.createRelease(dev, body());
  throwsCode(() => s.approveRelease(
    { tenantId: "t1", actorId: "dev1", role: "reviewer" },
    r.releaseId, {}), "SELF_REVIEW");
  // খসড়া অন্য ডেভেলপারের কাছে অদৃশ্য: অনুমোদনের চেষ্টাও
  // অস্তিত্ব-ফাঁস ছাড়া "পাওয়া যায়নি"।
  throwsCode(() => s.approveRelease(dev2, r.releaseId, {}),
    "NOT_FOUND");
  s.approveRelease(reviewer, r.releaseId, {});
  const u = s.updateRelease(dev, r.releaseId,
    { changelogBn: "বদলানো বিবরণ।" });
  assert.equal(u.state, "draft");
  assert.equal(u.reReviewRequired, true);
  assert.equal(u.approvedBy, null);
});

test("ধাপে প্রকাশ: শুরু, পরের ধাপ, সম্পূর্ণ — জীবন্ত দাবি ছাড়া", () => {
  const s = new UpdateSystemService();
  const r = rolling(s);
  assert.equal(r.state, "rolling_out");
  assert.equal(r.currentPercent, 5);
  assert.equal(s.advanceRollout(dev, r.releaseId).currentPercent,
    25);
  const done = s.advanceRollout(dev, r.releaseId);
  assert.equal(done.state, "completed");
  assert.equal(done.currentPercent, 100);
  assert.equal(done.delivery.live, false);
  assert.equal(done.delivery.appliedCount, null);
  throwsCode(() => s.advanceRollout(dev, r.releaseId),
    "INVALID_STATE");
});

test("বিরতি, আবার শুরু, থামানো ও রোলব্যাক", async () => {
  const s = new UpdateSystemService();
  const r = rolling(s);
  assert.equal(s.pauseRollout(reviewer, r.releaseId).state,
    "paused");
  let a = await s.checkAvailability(site, check({ bucket: 0 }));
  assert.equal(a.updateAvailable, false);
  assert.equal(a.reason, "rollout_paused");
  s.resumeRollout(dev, r.releaseId);
  throwsCode(() => s.haltRollout(reviewer, r.releaseId, {}),
    "HALT_REASON_REQUIRED");
  assert.equal(s.haltRollout(reviewer, r.releaseId,
    { reasonCode: "defect_found" }).state, "halted");
  a = await s.checkAvailability(site, check({ bucket: 0 }));
  assert.equal(a.updateAvailable, false);
  assert.equal(a.reason, "rollout_halted");
  assert.equal(a.rollback.toVersion, "1.0.0");
  const back = s.rollbackRelease(reviewer, r.releaseId);
  assert.equal(back.state, "rolled_back");
  assert.equal(back.rolledBack, true);
  assert.equal(s.rollbackRelease(reviewer, r.releaseId).duplicate,
    true);
});

test("যাচাই: বালতি অনুযায়ী যোগ্যতা, বালতি ছাড়া অজানা", async () => {
  const s = new UpdateSystemService();
  rolling(s);
  let a = await s.checkAvailability(site, check({ bucket: 4 }));
  assert.equal(a.known, true);
  assert.equal(a.updateAvailable, true);
  assert.equal(a.eligible, true);
  assert.equal(a.latestVersion, "1.1.0");
  assert.equal(a.changelogBn, "নতুন রঙ ও দ্রুত লোড।");
  a = await s.checkAvailability(site, check({ bucket: 5 }));
  assert.equal(a.updateAvailable, true);
  assert.equal(a.eligible, false);
  assert.equal(a.reason, "not_yet_staged");
  a = await s.checkAvailability(site, check());
  assert.equal(a.updateAvailable, true);
  assert.equal(a.eligible, null);
  assert.equal(a.reason, "cohort_unknown");
  await assert.rejects(
    s.checkAvailability(site, check({ bucket: 100 })),
    (e) => e.code === "VALIDATION");
});

test("যাচাই: হালনাগাদ, এগিয়ে থাকা ও সম্পূর্ণ প্রকাশ", async () => {
  const s = new UpdateSystemService();
  const r = rolling(s);
  s.advanceRollout(dev, r.releaseId);
  s.advanceRollout(dev, r.releaseId);
  let a = await s.checkAvailability(site,
    check({ currentVersion: "1.1.0", bucket: 99 }));
  assert.equal(a.updateAvailable, false);
  assert.equal(a.reason, "up_to_date");
  assert.equal(a.mandatorySecurity, false);
  a = await s.checkAvailability(site,
    check({ currentVersion: "9.0.0" }));
  assert.equal(a.reason, "current_ahead");
  a = await s.checkAvailability(site, check({ bucket: 99 }));
  assert.equal(a.eligible, true);
  assert.equal(a.reason, "rollout_completed");
});

test("বাধ্যতামূলক পতাকা যাচাইয়ে: যোগ্য হলে কাজ বাধ্যতামূলক", async () => {
  const s = new UpdateSystemService();
  rolling(s, { mandatorySecurity: true,
    securityReasonCode: "critical_vulnerability" });
  let a = await s.checkAvailability(site, check({ bucket: 0 }));
  assert.equal(a.mandatorySecurity, true);
  assert.equal(a.actionRequired, true);
  a = await s.checkAvailability(site, check({ bucket: 50 }));
  assert.equal(a.mandatorySecurity, true);
  assert.equal(a.actionRequired, false);
  assert.equal(a.mandatoryPending, true);
});

test("নিবন্ধন পোর্ট অসংযুক্ত: উত্তর অজানা, আপডেট নেই দাবি নয়", async () => {
  const s = new UpdateSystemService();
  const a = await s.checkAvailability(site,
    check({ artifactId: "unknown-theme" }));
  assert.equal(a.known, false);
  assert.equal(a.updateAvailable, null);
  assert.equal(a.eligible, null);
  assert.equal(a.mandatorySecurity, null);
  assert.equal(a.latestVersion, null);
  assert.equal(a.reason, "registry_unbound");
});

test("নিবন্ধন পোর্টের উত্তর যাচাই হয়, অবোধ্য হলে অজানা", async () => {
  const good = { lookup: async () => ({
    latestVersion: "3.0.0", rollbackVersion: "2.0.0",
    mandatorySecurity: true,
    securityReasonCode: "auth_bypass",
    changelogBn: "নিরাপত্তা ঠিক করা হয়েছে।",
    changelogEn: "Security fix." }) };
  let s = new UpdateSystemService({ registryPort: good });
  let a = await s.checkAvailability(site,
    check({ artifactId: "far-theme", currentVersion: "2.0.0" }));
  assert.equal(a.known, true);
  assert.equal(a.source, "registry");
  assert.equal(a.updateAvailable, true);
  assert.equal(a.eligible, null);
  assert.equal(a.actionRequired, false);
  assert.equal(a.mandatoryPending, true);
  assert.equal(a.rollback.toVersion, "2.0.0");
  for (const port of [
    { lookup: async () => ({ latestVersion: "3.0.0" }) },
    { lookup: async () => { throw new Error("down"); } },
    { lookup: async () => null },
    { lookup: async () => ({ latestVersion: "3.0.0",
      rollbackVersion: "3.0.0", mandatorySecurity: false,
      changelogBn: "ক", changelogEn: "x" }) },
  ]) {
    s = new UpdateSystemService({ registryPort: port });
    a = await s.checkAvailability(site,
      check({ artifactId: "far-theme" }));
    assert.equal(a.known, false);
    assert.equal(a.updateAvailable, null);
  }
});

test("একই সংস্করণ সংখ্যা আবার নয়, দ্বৈত জমায় একই ফল", () => {
  const s = new UpdateSystemService();
  const r = s.createRelease(dev, body({ idempotencyKey: "k1" }));
  const dup = s.createRelease(dev, body({ idempotencyKey: "k1" }));
  assert.equal(dup.duplicate, true);
  assert.equal(dup.releaseId, r.releaseId);
  throwsCode(() => s.createRelease(dev, body({
    idempotencyKey: "k1", changelogBn: "অন্য বিবরণ।" })),
    "IDEMPOTENCY_CONFLICT");
  throwsCode(() => s.createRelease(dev,
    body({ releaseId: "aurora-again" })), "VERSION_EXISTS");
  throwsCode(() => s.createRelease(dev,
    body({ version: "1.2.0" })), "RELEASE_EXISTS");
  assert.equal(s.listReleases(dev).total, 1);
});

test("বেটা রিলিজ স্থিতিশীল যাচাইয়ে আসে না", async () => {
  const s = new UpdateSystemService();
  rolling(s, { channel: "beta" });
  let a = await s.checkAvailability(site, check({ bucket: 0 }));
  assert.equal(a.known, false);
  assert.equal(a.updateAvailable, null);
  a = await s.checkAvailability(site,
    check({ bucket: 0, channel: "beta" }));
  assert.equal(a.updateAvailable, true);
});

test("লেখা বন্ধ ও কিল-সুইচ: নিরাপত্তার পথ চলে", async () => {
  for (const opts of [{ writesEnabled: false },
    { killSwitch: { isEnabled: () => false } }]) {
    const s = new UpdateSystemService();
    const r = rolling(s);
    Object.assign(s, opts.writesEnabled === false
      ? { writesEnabled: false } : { killSwitch: opts.killSwitch });
    throwsCode(() => s.advanceRollout(dev, r.releaseId),
      "MODULE_DISABLED");
    throwsCode(() => s.createRelease(dev, body({
      releaseId: "x-2", version: "1.2.0" })), "MODULE_DISABLED");
    assert.equal(s.pauseRollout(reviewer, r.releaseId).state,
      "paused");
    throwsCode(() => s.resumeRollout(dev, r.releaseId),
      "MODULE_DISABLED");
    assert.equal(s.rollbackRelease(reviewer, r.releaseId).state,
      "rolled_back");
    const a = await s.checkAvailability(site, check());
    assert.equal(a.known, true);
  }
});

test("পর্দা: সৎ খালি, একটিমাত্র ভাষা-বদল, দুই ভাষা, অজানা", async () => {
  const s = new UpdateSystemService();
  let screen = updateSystemScreen({ releases: [], role: "developer",
    registryBound: false }, "bn");
  assert.equal(screen.languageToggle.count, 1);
  assert.equal(screen.layout, "mobile-first");
  assert.ok(screen.releases.emptyLabel.includes("নেই"));
  assert.ok(screen.registryLabel.includes("জানা যায়নি"));
  rolling(s, { mandatorySecurity: true,
    securityReasonCode: "data_loss_risk" });
  const availability = await s.checkAvailability(site,
    check({ artifactId: "unknown-theme" }));
  screen = updateSystemScreen({
    releases: s.listReleases(dev).releases, availability,
    role: "site_owner", registryBound: false }, "en");
  assert.equal(screen.availability.known, false);
  assert.equal(screen.availability.updateAvailable, null);
  assert.ok(screen.availability.label.includes("unknown"));
  assert.ok(screen.releases.cards[0].mandatoryLabel
    .includes("Mandatory"));
  assert.equal(screen.releases.cards[0].live, false);
  assert.ok(screen.releases.cards[0].rollback.label
    .includes("1.0.0"));
  assert.equal(screen.releases.cards[0].changelog,
    "New colours and faster loading.");
});

test("পথ-কারখানা HTTP আকারে পুরো প্রবাহ", async () => {
  const s = new UpdateSystemService();
  const h = createUpdateSystemRoutes(s);
  const base = "/api/developer/update-system";
  let r = await h({ method: "POST", path: `${base}/releases`,
    actor: dev, body: body() });
  assert.equal(r.status, 201);
  r = await h({ method: "POST",
    path: `${base}/releases/aurora-1-1-0/approve`,
    actor: reviewer, body: {} });
  assert.equal(r.status, 200);
  r = await h({ method: "POST",
    path: `${base}/releases/aurora-1-1-0/rollout/start`,
    actor: dev });
  assert.equal(r.body.currentPercent, 5);
  r = await h({ method: "POST",
    path: `${base}/availability/check`, actor: site,
    body: check({ bucket: 0 }) });
  assert.equal(r.body.updateAvailable, true);
  r = await h({ method: "GET", path: `${base}/screen`,
    actor: site, query: { locale: "en", kind: "theme",
      artifactId: "aurora-theme", current: "1.0.0",
      bucket: "0" } });
  assert.equal(r.body.screen.availability.updateAvailable, true);
  r = await h({ method: "DELETE", path: `${base}/releases`,
    actor: dev });
  assert.equal(r.status, 405);
  r = await h({ method: "GET", path: "/api/unknown", actor: dev });
  assert.equal(r.status, 404);
  r = await h({ method: "GET",
    path: `${base}/releases/%E0%A4%A`, actor: dev });
  assert.equal(r.status, 404);
});

test("মাইগ্রেশন পাঠে যাচাই: ৩ টেবিলে সারি-নিরাপত্তা ও down", () => {
  const dir = new URL("../migrations/", import.meta.url);
  const up = readFileSync(new URL("0001_update_system.sql", dir),
    "utf8");
  const down = readFileSync(
    new URL("0001_update_system.down.sql", dir), "utf8");
  for (const t of ["update_system_releases",
    "update_system_rollout_events", "update_system_audit"]) {
    assert.ok(up.includes(`CREATE TABLE ${t}`), t);
    assert.ok(up.includes(
      `ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`), t);
    assert.ok(down.includes(`DROP TABLE IF EXISTS ${t}`), t);
  }
  assert.ok(up.includes("NOT applied to any live database"));
  assert.ok(up.includes("delivery_state = 'declarative_only'"));
  assert.ok(up.includes("UNIQUE (tenant_id, kind, artifact_id, version)"));
  assert.ok(up.includes("current_setting('app.tenant_id', true)"));
});

test("পরিসংখ্যান ও ত্রুটি-বার্তা: গ্রাহক ০, আয় ০, পাইলট ০", () => {
  const s = new UpdateSystemService();
  rolling(s);
  const st = s.stats(admin);
  assert.equal(st.customers, 0);
  assert.equal(st.revenue, 0);
  assert.equal(st.pilot, 0);
  assert.equal(st.registryBound, false);
  assert.equal(st.deliveryLive, false);
  assert.equal(st.auditChain, false);
  for (const code of ["VALIDATION", "ROLLBACK_VERSION_REQUIRED",
    "MANDATORY_CONFIRM_REQUIRED", "MODULE_DISABLED"]) {
    const m = errorMessages(code);
    assert.ok(m.bn.length > 0 && m.en.length > 0, code);
  }
});

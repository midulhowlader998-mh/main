// ধাপ ৭০১–৭০৫ QA: মূল প্রবাহের পরীক্ষা, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DesignSystemService, DESIGN_ROLES, VERSION_STATES }
  from "../service.js";
import { MODES, COLOR_TOKENS, SHARED_TOKENS, TENANT_OVERRIDABLE,
  COMPONENT_TYPES, contrastRatio, evaluateGate, defaultDesign,
  resolveModeTokens } from "../tokens.js";
import { designSystemScreen } from "../screen.js";
import { createDesignSystemRoutes, DESIGN_SYSTEM_ROUTES }
  from "../routes.js";

const admin = { tenantId: "platform", actorId: "admin-1", role: "super_admin" };
const admin2 = { tenantId: "platform", actorId: "admin-2", role: "super_admin" };
const reviewer = { tenantId: "platform", actorId: "rev-1", role: "reviewer" };
const tenantAdmin = { tenantId: "school-1", actorId: "ta-1", role: "tenant_admin" };
const member = { tenantId: "school-1", actorId: "m-1", role: "member" };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
function publish(svc, version = "1.0.0") {
  svc.createVersion(admin, { version, nameBn: "মূল রূপ", nameEn: "Base" });
  svc.submitVersion(admin, version, {});
  svc.reviewVersion(reviewer, version, { decision: "approved" });
  return svc.publishVersion(admin, version, {});
}

test("গণনা বাঁধা: রূপ ৩, রং-টোকেন ১৪, যৌথ ১৩, ওভাররাইড ৩, উপাদান ৯, ভূমিকা ৪, অবস্থা ৬, পথ ১৮", () => {
  assert.equal(MODES.length, 3);
  assert.deepEqual([...MODES], ["light", "dark", "paper"]);
  assert.equal(COLOR_TOKENS.length, 14);
  assert.equal(SHARED_TOKENS.length, 13);
  assert.equal(TENANT_OVERRIDABLE.length, 3);
  assert.equal(COMPONENT_TYPES.length, 9);
  assert.equal(DESIGN_ROLES.length, 4);
  assert.equal(VERSION_STATES.length, 6);
  assert.equal(DESIGN_SYSTEM_ROUTES.length, 18);
  assert.equal(new Set(DESIGN_SYSTEM_ROUTES).size, 18);
});

test("পূর্বনির্ধারিত নকশা তিন রূপেই বৈপরীত্য-গেট পাস করে; কালো-সাদা অনুপাত ২১", () => {
  const gate = evaluateGate(defaultDesign());
  assert.equal(gate.ok, true, JSON.stringify(gate.failures));
  assert.equal(gate.checks, 100);
  assert.equal(contrastRatio("#000000", "#ffffff"), 21);
  assert.equal(contrastRatio("#ffffff", "#ffffff"), 1);
});

test("পুরো প্রবাহ: খসড়া থেকে পর্যালোচনা হয়ে প্রকাশ, সদস্য মীমাংসিত টোকেন পায়", () => {
  const svc = new DesignSystemService();
  code(() => svc.resolved(member), "NO_PUBLISHED_VERSION");
  const pub = publish(svc);
  assert.equal(pub.status, "published");
  assert.equal(pub.isCurrentPublished, true);
  for (const mode of MODES) {
    const r = svc.resolved(member, mode);
    assert.equal(r.version, "1.0.0");
    assert.equal(r.mode, mode);
    assert.equal(Object.keys(r.modeTokens).length, 14);
    assert.equal(r.cssVariables["--color-surface"],
      r.modeTokens["color.surface"]);
    assert.equal(r.components.length, 9);
    assert.equal(r.live, false);
  }
  assert.equal(svc.tokens(member).version, "1.0.0");
  assert.equal(svc.components(member).total, 9);
  const again = svc.publishVersion(admin, "1.0.0", {});
  assert.equal(again.alreadyPublished, true);
});

test("বৈপরীত্য ব্যর্থ খসড়া জমা ও প্রকাশ দুটোই আটকায়, খসড়ায় গেট-ফল দেখা যায়", () => {
  const svc = new DesignSystemService();
  svc.createVersion(admin, { version: "1.0.0", nameBn: "খসড়া", nameEn: "Draft" });
  const patched = svc.patchVersion(admin, "1.0.0", {
    modeTokens: { light: { "color.text": "#eeeeee" } } });
  assert.equal(patched.gate.ok, false);
  assert.ok(patched.gate.failures.some((f) => f.code === "CONTRAST"
    && f.mode === "light"));
  code(() => svc.submitVersion(admin, "1.0.0", {}), "CONTRAST_FAILED");
  assert.equal(svc.getVersion(admin, "1.0.0").status, "draft");
  svc.patchVersion(admin, "1.0.0", {
    modeTokens: { light: { "color.text": "#14231b" } } });
  svc.submitVersion(admin, "1.0.0", {});
  assert.equal(svc.getVersion(admin, "1.0.0").status, "in_review");
});

test("স্পর্শ-লক্ষ্য, লেখার আকার ও লাইন-উচ্চতা গেটে আটকায়", () => {
  const svc = new DesignSystemService();
  svc.createVersion(admin, { version: "1.0.0", nameBn: "খসড়া", nameEn: "Draft" });
  svc.patchVersion(admin, "1.0.0", { sharedTokens: {
    "size.touch-target": "32px", "font.size-body": "12px",
    "font.line-height-body": "1.2" } });
  assert.throws(() => svc.submitVersion(admin, "1.0.0", {}),
    (e) => e.code === "GATE_FAILED"
      && e.details.failures.length === 3);
});

test("নিজের সংস্করণ নিজে পর্যালোচনা নয়; প্রত্যাখ্যানে কারণ বাধ্যতামূলক; আবার খসড়া হয়", () => {
  const svc = new DesignSystemService();
  svc.createVersion(admin, { version: "1.0.0", nameBn: "খসড়া", nameEn: "Draft" });
  svc.submitVersion(admin, "1.0.0", {});
  code(() => svc.reviewVersion(admin, "1.0.0", { decision: "approved" }),
    "SELF_REVIEW");
  code(() => svc.reviewVersion(reviewer, "1.0.0", { decision: "rejected" }),
    "REASON_REQUIRED");
  const rejected = svc.reviewVersion(reviewer, "1.0.0",
    { decision: "rejected", reason: "ব্র্যান্ড রং আরেকটু গাঢ় করুন" });
  assert.equal(rejected.status, "rejected");
  code(() => svc.publishVersion(admin, "1.0.0", {}), "INVALID_STATE");
  assert.equal(svc.reopenVersion(admin, "1.0.0", {}).status, "draft");
  svc.submitVersion(admin2, "1.0.0", {});
  svc.reviewVersion(reviewer, "1.0.0", { decision: "approved" });
  assert.equal(svc.publishVersion(admin2, "1.0.0", {}).status, "published");
});

test("সংস্করণ অপরিবর্তনীয় ও ক্রমবর্ধমান; দ্বৈত জমায় একই ফল, ভিন্ন তথ্যে সংঘর্ষ", () => {
  const svc = new DesignSystemService();
  const body = { version: "1.0.0", nameBn: "মূল", nameEn: "Base",
    idempotencyKey: "k-1" };
  svc.createVersion(admin, body);
  assert.equal(svc.createVersion(admin, body).version, "1.0.0");
  code(() => svc.createVersion(admin, { ...body, nameEn: "Other" }),
    "IDEMPOTENCY_CONFLICT");
  code(() => svc.createVersion(admin,
    { version: "1.0.0", nameBn: "মূল", nameEn: "Base" }), "VERSION_EXISTS");
  code(() => svc.createVersion(admin,
    { version: "0.9.0", nameBn: "পুরনো", nameEn: "Old" }),
    "VERSION_NOT_NEWER");
  code(() => svc.createVersion(admin,
    { version: "1.0", nameBn: "ভুল", nameEn: "Bad" }), "VALIDATION");
});

test("একই সঙ্গে বদলে সংস্করণ-সংঘর্ষ সৎভাবে জানায়; ব্যর্থ বদলে আংশিক পরিবর্তন থাকে না", () => {
  const svc = new DesignSystemService();
  const v = svc.createVersion(admin,
    { version: "1.0.0", nameBn: "খসড়া", nameEn: "Draft" });
  svc.patchVersion(admin, "1.0.0", { expectedRevision: v.revision,
    modeTokens: { light: { "color.brand": "#0f5132" } } });
  code(() => svc.patchVersion(admin2, "1.0.0",
    { expectedRevision: v.revision,
      modeTokens: { light: { "color.brand": "#000000" } } }),
    "REVISION_CONFLICT");
  code(() => svc.patchVersion(admin, "1.0.0", {
    modeTokens: { light: { "color.brand": "not-a-colour" } } }),
    "INVALID_TOKEN");
  assert.equal(svc.getVersion(admin, "1.0.0")
    .design.modeTokens.light["color.brand"], "#0f5132");
});

test("উপাদান ঘোষণা: আবশ্যিক উপাদান, অবস্থা ও টোকেন-উল্লেখ ছাড়া হয় না", () => {
  const svc = new DesignSystemService();
  svc.createVersion(admin, { version: "1.0.0", nameBn: "খসড়া", nameEn: "Draft" });
  const good = svc.getVersion(admin, "1.0.0").design.components;
  code(() => svc.patchVersion(admin, "1.0.0",
    { components: good.slice(1) }), "INVALID_COMPONENT");
  const noFocus = structuredClone(good);
  noFocus[0].states = ["default", "hover"];
  code(() => svc.patchVersion(admin, "1.0.0", { components: noFocus }),
    "INVALID_COMPONENT");
  const badRef = structuredClone(good);
  badRef[0].tokenRefs = ["color.unknown"];
  code(() => svc.patchVersion(admin, "1.0.0", { components: badRef }),
    "INVALID_COMPONENT");
  const smallTouch = structuredClone(good);
  smallTouch[0].minTouchTargetPx = 30;
  code(() => svc.patchVersion(admin, "1.0.0", { components: smallTouch }),
    "INVALID_COMPONENT");
  assert.equal(svc.patchVersion(admin, "1.0.0", { components: good })
    .design.components.length, 9);
});

test("ভাড়াটে ওভাররাইড: শুধু ব্র্যান্ড-উপসেট, হালকা রঙে সংরক্ষণ আটকায়, আদ্যক্ষর আসে", () => {
  const svc = new DesignSystemService();
  publish(svc);
  code(() => svc.setTenantOverrides(tenantAdmin, { overrides: {
    light: { "color.text": "#000000" } } }), "OVERRIDE_NOT_ALLOWED");
  code(() => svc.setTenantOverrides(tenantAdmin, { overrides: {
    light: { "space.md": "99px" } } }), "OVERRIDE_NOT_ALLOWED");
  code(() => svc.setTenantOverrides(tenantAdmin, { overrides: {
    light: { "color.brand": "#f5f5f5" } } }), "CONTRAST_FAILED");
  assert.deepEqual(svc.getTenantOverrides(tenantAdmin).overrides, {});
  const saved = svc.setTenantOverrides(tenantAdmin, {
    overrides: { light: { "color.brand": "#7c2d12",
      "color.focus": "#7c2d12" } },
    displayNameBn: "আলো বিদ্যালয়", displayNameEn: "Alo School",
    basedOnVersion: "1.0.0" });
  assert.equal(saved.initials, "AS");
  const r = svc.resolved(member, "light");
  assert.equal(r.modeTokens["color.brand"], "#7c2d12");
  assert.equal(r.initials, "AS");
  assert.equal(svc.resolved(member, "dark").modeTokens["color.brand"],
    "#7fd6a4");
  const again = svc.setTenantOverrides(tenantAdmin, {
    overrides: { light: { "color.brand": "#7c2d12",
      "color.focus": "#7c2d12" } },
    displayNameBn: "আলো বিদ্যালয়", displayNameEn: "Alo School" });
  assert.equal(again.revision, saved.revision);
});

test("নতুন ভিত্তিতে পুরনো ওভাররাইড বৈপরীত্য ভাঙলে স্থগিত থাকে, মূল রং চলে", () => {
  const svc = new DesignSystemService();
  publish(svc, "1.0.0");
  svc.setTenantOverrides(tenantAdmin, { overrides: {
    light: { "color.brand": "#7c2d12", "color.focus": "#7c2d12" } } });
  svc.createVersion(admin, { version: "2.0.0", nameBn: "নতুন", nameEn: "New" });
  // নতুন ভিত্তিতে পৃষ্ঠ গাঢ়: বাদামি ব্র্যান্ড আর বৈপরীত্য পাস করে না,
  // কিন্তু ভিত্তি নিজে গেট পাস করে।
  svc.patchVersion(admin, "2.0.0", { modeTokens: { light: {
    "color.surface": "#1c1917", "color.surface-muted": "#292524",
    "color.text": "#fafaf9", "color.text-muted": "#d6d3d1",
    "color.border": "#a8a29e", "color.brand": "#fdba74",
    "color.on-brand": "#431407", "color.focus": "#fdba74" } } });
  svc.submitVersion(admin, "2.0.0", {});
  svc.reviewVersion(reviewer, "2.0.0", { decision: "approved" });
  svc.publishVersion(admin, "2.0.0", {});
  const r = svc.resolved(member, "light");
  assert.equal(r.overridesSuspended, true);
  assert.equal(r.modeTokens["color.brand"], "#fdba74");
  assert.ok(r.overrideFailures.length > 0);
  code(() => svc.setTenantOverrides(tenantAdmin, {
    overrides: {}, basedOnVersion: "1.0.0" }), "STALE_BASE");
});

test("প্রত্যাহারে আগের প্রকাশিত রূপে ফেরা; শেষটিও গেলে সৎ খালি অবস্থা", () => {
  const svc = new DesignSystemService();
  publish(svc, "1.0.0");
  svc.createVersion(admin, { version: "2.0.0", nameBn: "নতুন", nameEn: "New" });
  svc.submitVersion(admin, "2.0.0", {});
  svc.reviewVersion(reviewer, "2.0.0", { decision: "approved" });
  svc.publishVersion(admin, "2.0.0", {});
  code(() => svc.yankVersion(admin, "2.0.0", {}), "REASON_REQUIRED");
  const yanked = svc.yankVersion(reviewer, "2.0.0",
    { reason: "ভুল রং প্রকাশিত হয়েছিল" });
  assert.equal(yanked.currentPublished, "1.0.0");
  assert.equal(svc.resolved(member).version, "1.0.0");
  svc.yankVersion(admin, "1.0.0", { reason: "সব প্রত্যাহার" });
  code(() => svc.resolved(member), "NO_PUBLISHED_VERSION");
  const screen = designSystemScreen(svc.screenData(member), "bn");
  assert.equal(screen.state, "empty");
  assert.ok(screen.emptyLabel.includes("প্রকাশিত"));
});

test("অনুপস্থিত টোকেনে নিরাপদ পূর্বনির্ধারিত মান ফেরে", () => {
  const resolved = resolveModeTokens("paper",
    { "color.text": "junk" }, {});
  assert.equal(resolved["color.text"], "#2b2113");
  assert.equal(Object.keys(resolved).length, 14);
});

test("পর্দা: একটিমাত্র ভাষা-বদল, মোবাইল-প্রথম, তিন রূপ, ভূমিকা অনুযায়ী নিয়ন্ত্রণ", () => {
  const svc = new DesignSystemService();
  publish(svc);
  const bn = designSystemScreen(svc.screenData(tenantAdmin, "paper"), "bn");
  assert.equal(bn.languageToggle.count, 1);
  assert.equal(bn.layout, "mobile_first_cards");
  assert.equal(bn.minTouchTargetPx, 44);
  assert.deepEqual(bn.modeOptions.map((m) => m.label),
    ["হালকা", "গাঢ়", "কাগজ"]);
  assert.equal(bn.modeOptions[2].selected, true);
  assert.equal(bn.canEditOverrides, true);
  assert.equal(bn.tokenCards.filter((t) => t.editable).length, 3);
  assert.equal(bn.versionCards.length, 0);
  const en = designSystemScreen(svc.screenData(admin), "en");
  assert.equal(en.headline, "Design system");
  assert.equal(en.versionCards[0].statusLabel, "Published");
  assert.equal(en.versionCards[0].gateOk, true);
  assert.equal(en.canEditOverrides, false);
});

test("লেখা বন্ধ থাকলে তৈরি/প্রকাশ/ওভাররাইড আটকায়, প্রত্যাহার ও মূল রূপে ফেরা চলে", () => {
  const svc = new DesignSystemService();
  publish(svc);
  svc.setTenantOverrides(tenantAdmin, { overrides: {
    light: { "color.brand": "#7c2d12", "color.focus": "#7c2d12" } } });
  svc.writesEnabled = false;
  code(() => svc.createVersion(admin,
    { version: "2.0.0", nameBn: "নতুন", nameEn: "New" }),
    "MODULE_DISABLED");
  code(() => svc.setTenantOverrides(tenantAdmin, { overrides: {} }),
    "MODULE_DISABLED");
  assert.equal(svc.resetTenantOverrides(tenantAdmin, {}).hadOverrides, true);
  assert.equal(svc.yankVersion(admin, "1.0.0",
    { reason: "জরুরি প্রত্যাহার" }).status, "yanked");
  const killed = new DesignSystemService({
    killSwitch: { isEnabled: () => false } });
  code(() => killed.createVersion(admin,
    { version: "1.0.0", nameBn: "মূল", nameEn: "Base" }),
    "MODULE_DISABLED");
});

test("পথ-কারখানা HTTP আকারে পুরো প্রবাহ; ভুল পদ্ধতিতে ৪০৫, অজানা পথে ৪০৪", async () => {
  const svc = new DesignSystemService();
  const handle = createDesignSystemRoutes(svc);
  let res = await handle({ method: "POST",
    path: "/api/developer/design-system/versions", actor: admin,
    body: { version: "1.0.0", nameBn: "মূল", nameEn: "Base" } });
  assert.equal(res.status, 201);
  for (const [path, actor, body] of [
    ["/api/developer/design-system/versions/1.0.0/submit", admin, {}],
    ["/api/developer/design-system/versions/1.0.0/review", reviewer,
      { decision: "approved" }],
    ["/api/developer/design-system/versions/1.0.0/publish", admin, {}],
  ]) {
    res = await handle({ method: "POST", path, actor, body });
    assert.equal(res.status, 200, path);
  }
  res = await handle({ method: "GET",
    path: "/api/developer/design-system/tokens", actor: member,
    query: { mode: "dark" } });
  assert.equal(res.status, 200);
  assert.equal(res.body.mode, "dark");
  res = await handle({ method: "GET",
    path: "/api/developer/design-system/screen", actor: member,
    query: { locale: "en" } });
  assert.equal(res.body.screen.headline, "Design system");
  res = await handle({ method: "DELETE",
    path: "/api/developer/design-system/versions", actor: admin });
  assert.equal(res.status, 405);
  res = await handle({ method: "GET", path: "/api/nope", actor: admin });
  assert.equal(res.status, 404);
  assert.ok(res.body.error.messages.bn.length > 0);
  assert.ok(res.body.error.messages.en.length > 0);
});

test("মাইগ্রেশন পাঠে যাচাই: ৪ টেবিলে বাধ্যতামূলক সারি-নিরাপত্তা, গেট-বাধা ও down", () => {
  const sql = readFileSync(new URL(
    "../migrations/0001_design_system.sql", import.meta.url), "utf8");
  const down = readFileSync(new URL(
    "../migrations/0001_design_system.down.sql", import.meta.url), "utf8");
  for (const t of ["design_system_versions", "design_system_current",
    "design_system_tenant_overrides", "design_system_audit"]) {
    assert.ok(sql.includes(`CREATE TABLE ${t}`), t);
    assert.ok(sql.includes(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`), t);
    assert.ok(sql.includes(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`), t);
    assert.ok(down.includes(`DROP TABLE IF EXISTS ${t}`), t);
  }
  assert.ok(sql.includes("status <> 'published' OR gate_ok"));
  assert.ok(sql.includes("reviewer_id <> created_by"));
  assert.ok(sql.includes("app.tenant_id"));
  assert.ok(sql.includes("NOT applied to any live database"));
  assert.ok(!/logo_url|raw_css|script_code/i.test(sql));
});

test("পরিসংখ্যানে গ্রাহক ০, আয় ০, পাইলট ০; অডিট শৃঙ্খল ঘোষিত নয়", () => {
  const svc = new DesignSystemService();
  publish(svc);
  const stats = svc.stats(admin);
  assert.equal(stats.customers, 0);
  assert.equal(stats.revenue, 0);
  assert.equal(stats.pilot, 0);
  assert.equal(stats.auditChain, false);
  assert.equal(stats.byStatus.published, 1);
  assert.ok(svc.auditTrail(admin).total >= 4);
});

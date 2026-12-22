import test from "node:test";
import assert from "node:assert/strict";
import {
  ColorControlService, starterPalettes, createColorControlRoutes,
} from "../index.js";

const admin1 = { tenantId: "t-one", actorId: "adm-1", role: "tenant_admin" };
const admin2 = { tenantId: "t-two", actorId: "adm-2", role: "tenant_admin" };
const member = { tenantId: "t-two", actorId: "mem-1", role: "member" };
const reviewer = { tenantId: "t-ops", actorId: "rev-1", role: "reviewer" };
const superAdmin = { tenantId: "t-ops", actorId: "sup-1", role: "super_admin" };
let seq = 0;
const svc = (opts = {}) => new ColorControlService({
  now: () => "t", idGen: () => `id-${++seq}`, ...opts,
});
const palette = (over = {}) => ({
  slug: "amar-rong", nameEn: "My Colours", visibility: "public",
  modes: structuredClone(starterPalettes()[0].modes), ...over,
});
function published(s, over = {}, actor = admin1) {
  const p = palette(over);
  s.createPalette(actor, p);
  s.submitPalette(actor, p.slug);
  s.reviewPalette(reviewer, p.slug, { decision: "approved" });
  s.publishPalette(actor, p.slug, { acknowledgeColorblindWarnings: true });
  return p;
}
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };

test("ভাড়াটে, অভিনেতা, ভূমিকা বা অবস্থা দেহে পাঠালে প্রত্যাখ্যান, কিছু লেখা হয় না", () => {
  const s = svc();
  for (const field of ["tenantId", "actorId", "role", "ownerId", "status",
    "approved", "contrastPassed"]) {
    assert.equal(code(() => s.createPalette(admin1, palette({ [field]: "x" }))),
      "FORBIDDEN_FIELD", field);
  }
  assert.equal(s.listPalettes(admin1).total, 0);
  published(s);
  assert.equal(code(() => s.applyBrand(admin2,
    { slug: "amar-rong", tenantId: "t-one", acknowledgeColorblindWarnings: true })),
    "FORBIDDEN_FIELD");
  assert.equal(s.getBrand(admin2).slug, null);
});

test("অধিবেশন ছাড়া বা ভুল ভূমিকায় লেখার কাজ আটকায়, পড়া ও যাচাই সদস্যের জন্য খোলা", () => {
  const s = svc();
  published(s);
  assert.equal(code(() => s.listPalettes({})), "FORBIDDEN");
  assert.equal(code(() => s.listPalettes(
    { tenantId: "t", actorId: "a", role: "site_owner" })), "FORBIDDEN");
  assert.equal(code(() => s.createPalette(member, palette({ slug: "member-made" }))), "FORBIDDEN");
  assert.equal(code(() => s.reviewPalette(admin1, "amar-rong", { decision: "approved" })), "FORBIDDEN");
  assert.equal(code(() => s.yankPalette(admin1, "amar-rong", { reason: "mine" })), "FORBIDDEN");
  assert.equal(code(() => s.applyBrand(member,
    { slug: "amar-rong", acknowledgeColorblindWarnings: true })), "FORBIDDEN");
  assert.equal(code(() => s.auditTrail(reviewer)), "FORBIDDEN");
  // সদস্য প্রকাশিত প্যালেট পড়তে ও বৈপরীত্য যাচাই করতে পারে।
  assert.equal(s.getPalette(member, "amar-rong").status, "published");
  assert.equal(s.contrastCheck(member,
    { pairs: [{ foreground: "#000000", background: "#ffffff" }] }).passed, 1);
});

test("অন্য প্রতিষ্ঠানের খসড়া, ব্যক্তিগত প্যালেট ও ব্র্যান্ড-বরাদ্দ ফাঁস হয় না", () => {
  const s = svc();
  s.createPalette(admin1, palette());
  assert.equal(code(() => s.getPalette(admin2, "amar-rong")), "NOT_FOUND");
  assert.equal(code(() => s.updatePalette(admin2, "amar-rong",
    { ...palette(), expectedRevision: 1 })), "NOT_FOUND");
  assert.equal(code(() => s.submitPalette(admin2, "amar-rong")), "NOT_FOUND");
  assert.equal(s.listPalettes(admin2).total, 0);
  const s2 = svc();
  published(s2);
  s2.applyBrand(admin1, { slug: "amar-rong", acknowledgeColorblindWarnings: true });
  assert.equal(s2.getBrand(admin2).slug, null, "another tenant's brand is not visible");
  assert.equal(s2.rollbackBrand.length >= 0, true);
  assert.equal(code(() => s2.rollbackBrand(admin2)), "NO_PREVIOUS_BRAND");
  // নিজের অডিটে অন্য প্রতিষ্ঠানের লেখা নেই।
  assert.ok(s2.myAudit(admin2).entries.every((e) => e.tenantId === "t-two"));
});

test("CSS ইনজেকশন, বাইরের ঠিকানা ও স্ক্রিপ্ট রঙের মান দিয়ে ঢোকে না", () => {
  const s = svc();
  const attacks = [
    "#fff}body{display:none", "url(javascript:alert(1))", "</style><script>alert(1)</script>",
    "#ffffff;--x:1", "hsl(0,100%,50%)", "currentColor", "#gggggg",
  ];
  for (const value of attacks) {
    const modes = structuredClone(starterPalettes()[0].modes);
    modes.dark.primary = value;
    assert.equal(code(() => s.createPalette(admin1, palette({ modes }))),
      "INVALID_COLOR", value);
  }
  published(s);
  assert.equal(code(() => s.applyBrand(admin2, {
    slug: "amar-rong", overrides: { light: { primary: "#fff;background:red" } },
    acknowledgeColorblindWarnings: true,
  })), "INVALID_COLOR");
  assert.equal(s.getBrand(admin2).slug, null);
});

test("মুখের কথায় বৈপরীত্য-পাস বা সতর্কতা-স্বীকার দাবি চলে না", () => {
  const s = svc();
  const modes = structuredClone(starterPalettes()[0].modes);
  modes.light.ink = "#f5f5f5";
  // contrastPassed দেহে পাঠানোই নিষিদ্ধ; ছাড়া পাঠালেও আসল গণনা আটকায়।
  assert.equal(code(() => s.createPalette(admin1,
    palette({ modes, contrastPassed: true }))), "FORBIDDEN_FIELD");
  assert.equal(code(() => s.createPalette(admin1, palette({ modes }))), "CONTRAST_FAILED");
  s.createPalette(admin1, palette());
  s.submitPalette(admin1, "amar-rong");
  s.reviewPalette(reviewer, "amar-rong", { decision: "approved" });
  assert.equal(code(() => s.publishPalette(admin1, "amar-rong",
    { acknowledgeColorblindWarnings: "yes" })), "COLORBLIND_ACK_REQUIRED");
  assert.equal(code(() => s.publishPalette(admin1, "amar-rong",
    { warningsAcknowledgedBy: "adm-1", acknowledgeColorblindWarnings: true })),
    "FORBIDDEN_FIELD");
  assert.equal(s.getPalette(admin1, "amar-rong").status, "approved");
});

test("সংরক্ষিত নাম প্যালেটের নাম হয় না, পথের সঙ্গে সংঘর্ষের পথ বন্ধ", () => {
  const s = svc();
  for (const slug of ["screen", "tokens", "contrast-check", "brand", "admin", "preview"])
    assert.equal(code(() => s.createPalette(admin1, palette({ slug }))),
      "INVALID_PALETTE", slug);
  assert.equal(s.listPalettes(admin1).total, 0);
});

test("প্রতিষ্ঠানপ্রতি প্যালেটের ছাদ ছাড়ালে প্রত্যাখ্যান", () => {
  const s = svc({ maxPalettesPerTenant: 1 });
  s.createPalette(admin1, palette());
  assert.equal(code(() => s.createPalette(admin1, palette({ slug: "ditiyo-rong" }))),
    "LIMIT_REACHED");
  // অন্য প্রতিষ্ঠানের ছাদ আলাদা।
  s.createPalette(admin2, palette({ slug: "ditiyo-rong" }));
  assert.equal(s.listPalettes(admin2).total, 1);
});

test("লেখা বন্ধে তৈরি, প্রকাশ ও প্রয়োগ আটকায়; প্রত্যাহার ও মূল রঙে ফেরা চলে", () => {
  const s = svc();
  published(s);
  s.applyBrand(admin2, { slug: "amar-rong", acknowledgeColorblindWarnings: true });
  s.writesEnabled = false;
  assert.equal(code(() => s.createPalette(admin1, palette({ slug: "notun-rong" }))),
    "MODULE_DISABLED");
  assert.equal(code(() => s.applyBrand(admin2,
    { slug: "amar-rong", acknowledgeColorblindWarnings: true })), "MODULE_DISABLED");
  const yanked = s.yankPalette(reviewer, "amar-rong", { reason: "জরুরি প্রত্যাহার" });
  assert.equal(yanked.affectedAssignments, 1);
  assert.equal(s.revertBrandToDefault(admin2).hadBrand, true);
  // পড়া তবু চলে।
  assert.equal(s.contrastCheck(member,
    { pairs: [{ foreground: "#000", background: "#fff" }] }).passed, 1);
});

test("ফেরত দেওয়া অনুলিপি বদলালে ভিতরের প্যালেট ও বরাদ্দ বদলায় না", () => {
  const s = svc();
  published(s);
  const view = s.getPalette(member, "amar-rong");
  view.modes.light.primary = "#000000";
  view.warnings.length = 0;
  assert.equal(s.getPalette(member, "amar-rong").modes.light.primary, "#0b5d3b");
  assert.ok(s.getPalette(member, "amar-rong").warnings.length > 0);
  const applied = s.applyBrand(admin2,
    { slug: "amar-rong", acknowledgeColorblindWarnings: true });
  applied.modes.light.primary = "#000000";
  assert.equal(s.getBrand(admin2).modes.light.primary, "#0b5d3b");
});

test("পথ-কারখানায় ভূমিকা অধিবেশন থেকে, দেহের দাবিতে নয়", async () => {
  const s = svc();
  const handle = createColorControlRoutes(s);
  const forged = await handle({
    method: "POST", path: "/api/developer/color-control", actor: member,
    body: { ...palette(), role: "tenant_admin" },
  });
  assert.equal(forged.status, 403);
  const stats = await handle({
    method: "GET", path: "/api/developer/color-control/admin/stats", actor: member,
  });
  assert.equal(stats.status, 403);
  const ok = await handle({
    method: "GET", path: "/api/developer/color-control/admin/stats", actor: superAdmin,
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.customers, 0);
});

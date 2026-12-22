// ধাপ ৭০৫ Security: আক্রমণকারীর চোখে যাচাই, নাম বাংলায়।
import test from "node:test";
import assert from "node:assert/strict";
import { DesignSystemService } from "../service.js";
import { createDesignSystemRoutes } from "../routes.js";
import { designSystemScreen } from "../screen.js";

const admin = { tenantId: "platform", actorId: "admin-1", role: "super_admin" };
const reviewer = { tenantId: "platform", actorId: "rev-1", role: "reviewer" };
const tenantAdmin = { tenantId: "school-1", actorId: "ta-1", role: "tenant_admin" };
const otherTenantAdmin = { tenantId: "school-2", actorId: "ta-2", role: "tenant_admin" };
const member = { tenantId: "school-1", actorId: "m-1", role: "member" };
const code = (fn, expected) => assert.throws(fn,
  (e) => e.code === expected);
function publish(svc, version = "1.0.0") {
  svc.createVersion(admin, { version, nameBn: "মূল রূপ", nameEn: "Base" });
  svc.submitVersion(admin, version, {});
  svc.reviewVersion(reviewer, version, { decision: "approved" });
  svc.publishVersion(admin, version, {});
}

test("ঘোষণামূলক সীমা: স্ক্রিপ্ট, কাঁচা CSS, বাইরের URL ও লোগো-ঠিকানা ঢোকে না", () => {
  const svc = new DesignSystemService();
  svc.createVersion(admin, { version: "1.0.0", nameBn: "খসড়া", nameEn: "Draft" });
  for (const patch of [
    { modeTokens: { light: { "color.brand": "url(https://evil.example/x)" } } },
    { sharedTokens: { "font.family-body": "https://evil.example/font" } },
    { components: [{ id: "button", type: "button", nameBn: "বোতাম",
      nameEn: "Button", states: ["default", "focus", "disabled"],
      tokenRefs: ["color.brand"], interactive: true,
      labelRequired: true, minTouchTargetPx: 44,
      onclick: "steal()" }] },
  ]) code(() => svc.patchVersion(admin, "1.0.0", patch),
    "DECLARATIVE_ONLY");
  publish(new DesignSystemService());
  const svc2 = new DesignSystemService(); publish(svc2);
  code(() => svc2.setTenantOverrides(tenantAdmin,
    { overrides: {}, logoUrl: "https://evil.example/logo.png" }),
    "FORBIDDEN_FIELD");
  code(() => svc2.setTenantOverrides(tenantAdmin, { overrides: {
    light: { "color.brand": "javascript:alert(1)" } } }),
    "DECLARATIVE_ONLY");
});

test("ভূমিকা বাড়ানো যায় না: দেহে ভূমিকা/অবস্থা/গেট-দাবি ঢোকালে প্রত্যাখ্যান", () => {
  const svc = new DesignSystemService();
  for (const field of ["role", "tenantId", "actorId", "status",
    "published", "gateOk", "contrastOk", "superAdmin", "killSwitch"])
    code(() => svc.createVersion(admin, { version: "1.0.0",
      nameBn: "মূল", nameEn: "Base", [field]: true }), "FORBIDDEN_FIELD");
  code(() => svc.createVersion(tenantAdmin,
    { version: "1.0.0", nameBn: "মূল", nameEn: "Base" }), "FORBIDDEN");
  code(() => svc.createVersion(member,
    { version: "1.0.0", nameBn: "মূল", nameEn: "Base" }), "FORBIDDEN");
  code(() => svc.createVersion(reviewer,
    { version: "1.0.0", nameBn: "মূল", nameEn: "Base" }), "FORBIDDEN");
  code(() => svc.createVersion({ tenantId: "x", actorId: "y", role: "root" },
    { version: "1.0.0", nameBn: "মূল", nameEn: "Base" }), "FORBIDDEN");
});

test("খসড়া ও পর্যালোচনাধীন সংস্করণ ভাড়াটে/সদস্যের কাছে ফাঁস হয় না", () => {
  const svc = new DesignSystemService();
  publish(svc, "1.0.0");
  svc.createVersion(admin, { version: "2.0.0", nameBn: "গোপন খসড়া", nameEn: "Secret" });
  code(() => svc.getVersion(member, "2.0.0"), "NOT_FOUND");
  code(() => svc.getVersion(tenantAdmin, "2.0.0"), "NOT_FOUND");
  assert.deepEqual(svc.listVersions(member).versions
    .map((v) => v.version), ["1.0.0"]);
  svc.submitVersion(admin, "2.0.0", {});
  code(() => svc.getVersion(member, "2.0.0"), "NOT_FOUND");
  const screen = designSystemScreen(svc.screenData(member), "bn");
  assert.equal(screen.versionCards.length, 0);
  assert.ok(!JSON.stringify(screen).includes("গোপন"));
});

test("অন্য ভাড়াটের ওভাররাইড পড়া বা বদলানো যায় না", () => {
  const svc = new DesignSystemService();
  publish(svc);
  svc.setTenantOverrides(tenantAdmin, { overrides: {
    light: { "color.brand": "#7c2d12", "color.focus": "#7c2d12" } },
    displayNameEn: "Alo School" });
  assert.deepEqual(svc.getTenantOverrides(otherTenantAdmin).overrides, {});
  const other = { tenantId: "school-2", actorId: "m-2", role: "member" };
  assert.equal(svc.resolved(other).modeTokens["color.brand"], "#14532d");
  assert.equal(svc.resolved(other).initials, null);
  svc.resetTenantOverrides(otherTenantAdmin, {});
  assert.equal(svc.resolved(member).modeTokens["color.brand"], "#7c2d12");
  code(() => svc.setTenantOverrides(member, { overrides: {} }), "FORBIDDEN");
  code(() => svc.setTenantOverrides(admin, { overrides: {} }), "FORBIDDEN");
});

test("প্রকাশ-গেট এড়ানো যায় না: অনুমোদন ছাড়া প্রকাশ নয়, গেট ভাঙলে অনুমোদনও নয়", () => {
  const svc = new DesignSystemService();
  svc.createVersion(admin, { version: "1.0.0", nameBn: "খসড়া", nameEn: "Draft" });
  code(() => svc.publishVersion(admin, "1.0.0", {}), "INVALID_STATE");
  svc.submitVersion(admin, "1.0.0", {});
  code(() => svc.publishVersion(admin, "1.0.0", {}), "INVALID_STATE");
  code(() => svc.publishVersion(reviewer, "1.0.0", {}), "FORBIDDEN");
  code(() => svc.patchVersion(admin, "1.0.0",
    { modeTokens: { light: { "color.text": "#eeeeee" } } }),
    "INVALID_STATE");
  svc.reviewVersion(reviewer, "1.0.0", { decision: "approved" });
  code(() => svc.patchVersion(admin, "1.0.0",
    { modeTokens: { light: { "color.text": "#eeeeee" } } }),
    "INVALID_STATE");
  assert.equal(svc.publishVersion(admin, "1.0.0", {}).gate.ok, true);
});

test("পর্যালোচক টোকেন বদলাতে বা খসড়া তৈরি করতে পারেন না; সুপার-অ্যাডমিন ওভাররাইড নয়", () => {
  const svc = new DesignSystemService();
  svc.createVersion(admin, { version: "1.0.0", nameBn: "খসড়া", nameEn: "Draft" });
  code(() => svc.patchVersion(reviewer, "1.0.0", { nameEn: "Hacked" }),
    "FORBIDDEN");
  code(() => svc.submitVersion(reviewer, "1.0.0", {}), "FORBIDDEN");
  code(() => svc.auditTrail(reviewer), "FORBIDDEN");
  code(() => svc.stats(tenantAdmin), "FORBIDDEN");
});

test("অজানা টোকেন, রূপ ও ক্ষেত্র প্রত্যাখ্যান; কেটে ছোট করে নেওয়া হয় না", () => {
  const svc = new DesignSystemService();
  svc.createVersion(admin, { version: "1.0.0", nameBn: "খসড়া", nameEn: "Draft" });
  code(() => svc.patchVersion(admin, "1.0.0",
    { modeTokens: { sepia: { "color.brand": "#000000" } } }),
    "INVALID_TOKEN");
  code(() => svc.patchVersion(admin, "1.0.0",
    { modeTokens: { light: { "color.unknown": "#000000" } } }),
    "INVALID_TOKEN");
  code(() => svc.patchVersion(admin, "1.0.0",
    { sharedTokens: { "space.md": "16px; background:red" } }),
    "INVALID_TOKEN");
  code(() => svc.patchVersion(admin, "1.0.0", { surprise: true }),
    "FORBIDDEN_FIELD");
  code(() => svc.resolved(member, "sepia"), "VALIDATION");
});

test("পথ-স্তরে ভূমিকা-দাবি ও ভাঙা পরিচয় প্রত্যাখ্যান; ত্রুটিতে ভিতরের তথ্য নয়", async () => {
  const svc = new DesignSystemService();
  publish(svc);
  const handle = createDesignSystemRoutes(svc);
  let res = await handle({ method: "POST",
    path: "/api/developer/design-system/versions", actor: member,
    body: { version: "2.0.0", nameBn: "মূল", nameEn: "Base",
      role: "super_admin" } });
  assert.equal(res.status, 403);
  res = await handle({ method: "GET",
    path: "/api/developer/design-system/versions/%E0%A4%A",
    actor: member });
  assert.equal(res.status, 404);
  assert.ok(!JSON.stringify(res.body).includes("admin-1"));
  res = await handle({ method: "GET",
    path: "/api/admin/developer/design-system/audit", actor: tenantAdmin });
  assert.equal(res.status, 403);
});

test("অডিটে টোকেন-মান বা কারণের লেখা থাকে না", () => {
  const svc = new DesignSystemService();
  publish(svc);
  svc.yankVersion(admin, "1.0.0", { reason: "গোপন কারণের লেখা" });
  const audit = JSON.stringify(svc.auditTrail(admin));
  assert.ok(!audit.includes("গোপন কারণের লেখা"));
  assert.ok(!audit.includes("#14532d"));
});

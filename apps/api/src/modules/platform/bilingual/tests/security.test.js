// Step 370: security -- changing another's language setting,
// planting harmful catalog text, tenant isolation, no leaks.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createBilingualRoutes, createBilingualService,
} from "../index.js";

const memberA = { accountId: "u1", role: "member", tenantId: "tenant-a" };
const memberB = { accountId: "u2", role: "member", tenantId: "tenant-b" };

test("PUT naming another account changes only the caller's own setting", async () => {
  const svc = createBilingualService();
  const handle = createBilingualRoutes(svc);
  svc.setPreference(memberB, "bn");
  const res = await handle({ method: "PUT", path: "/api/users/me/locale",
    actor: memberA,
    body: { locale: "en", accountId: "u2", tenantId: "tenant-b",
      role: "platform_admin" } });
  assert.equal(res.status, 200);
  assert.equal(svc.getPreference(memberA).locale, "en");  // caller changed
  assert.equal(svc.getPreference(memberB).locale, "bn");  // victim untouched
  assert.equal(svc.getPreference(memberB).version, 1);
});

test("same account id in two tenants: preferences are isolated", () => {
  const svc = createBilingualService();
  const inA = { accountId: "u1", role: "member", tenantId: "tenant-a" };
  const inB = { accountId: "u1", role: "member", tenantId: "tenant-b" };
  svc.setPreference(inA, "en");
  assert.equal(svc.getPreference(inB).locale, null);
  svc.setPreference(inB, "bn");
  assert.equal(svc.getPreference(inA).locale, "en");
});

test("tenant override visible only to its own tenant, existence not revealed", () => {
  const override = {
    key: "nav.home", tenantId: "tenant-a",
    values: {
      bn: { text: "প্রতিষ্ঠানের প্রধান পাতা", origin: "human", reviewed: true },
      en: { text: "Institution home", origin: "human", reviewed: true },
    },
  };
  const svc = createBilingualService({ extraEntries: [override] });
  const own = svc.resolveMessage({ actor: memberA, key: "nav.home", locale: "en" });
  assert.equal(own.text, "Institution home");
  const other = svc.resolveMessage({ actor: memberB, key: "nav.home", locale: "en" });
  const plain = createBilingualService()
    .resolveMessage({ actor: memberB, key: "nav.home", locale: "en" });
  assert.deepEqual(other, plain);
  assert.doesNotMatch(JSON.stringify(other), /tenant-a|Institution/);
  // Other tenant's catalog has no extra key and no tenant ids.
  const catalogB = svc.catalogFor({ actor: memberB, locale: "en" });
  assert.doesNotMatch(JSON.stringify(catalogB), /tenant-a|tenant-b/);
});

test("no catalog write route: harmful text cannot be planted via API", async () => {
  const svc = createBilingualService();
  const handle = createBilingualRoutes(svc);
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    const res = await handle({ method, path: "/api/i18n/catalog/bn",
      actor: memberA,
      body: { key: "nav.home", text: "<script>alert(1)</script>" } });
    assert.equal(res.status, 405, method);
  }
  const after = svc.resolveMessage({ actor: memberA, key: "nav.home", locale: "bn" });
  assert.equal(after.text, "প্রধান পাতা");
});

test("host registration rejects markup, bidi spoofing and wrong-script values", () => {
  const svc = createBilingualService();
  const attempt = (values) => () => svc.register({ key: "x.evil", values });
  assert.throws(attempt({
    bn: { text: "বাংলা <img src=x>", origin: "human", reviewed: true },
    en: { text: "Text", origin: "human", reviewed: true },
  }), /VALIDATION_FAILED/);
  assert.throws(attempt({
    bn: { text: "বাংলা", origin: "human", reviewed: true },
    en: { text: "English \u202Eevil", origin: "human", reviewed: true },
  }), /VALIDATION_FAILED/);
  assert.throws(attempt({
    bn: { text: "বাংলা", origin: "human", reviewed: true },
    en: { text: "বাংলা লেখা ইংরেজি বলে", origin: "human", reviewed: true },
  }), /VALIDATION_FAILED/);
});

test("invalid legacy rows are dropped, never served", () => {
  const svc = createBilingualService({ legacyEntries: [{
    key: "legacy.evil",
    values: { bn: { text: "বাংলা <script>x</script>", origin: "human", reviewed: true } },
  }] });
  const r = svc.resolveMessage({ actor: memberA, key: "legacy.evil", locale: "bn" });
  assert.equal(r.missing, true);
  assert.doesNotMatch(r.text, /script/);
});

test("unauthenticated access rejected on every surface", async () => {
  const svc = createBilingualService();
  const handle = createBilingualRoutes(svc);
  assert.equal((await handle(
    { method: "GET", path: "/api/i18n/catalog/bn" })).status, 401);
  assert.equal((await handle({ method: "PUT", path: "/api/users/me/locale",
    body: { locale: "en" } })).status, 401);
  assert.throws(() => svc.getPreference(null), /UNAUTHENTICATED/);
  assert.throws(() => svc.setPreference({}, "en"), /UNAUTHENTICATED/);
  assert.throws(() => svc.catalogFor({ actor: null, locale: "bn" }),
    /UNAUTHENTICATED/);
});

test("gap counts and internals never leak to non-admin roles", () => {
  const svc = createBilingualService({ legacyEntries: [{
    key: "legacy.only_en",
    values: { en: { text: "Only English", origin: "human", reviewed: true } },
  }] });
  const catalog = svc.catalogFor({ actor: memberA, locale: "bn" });
  assert.equal(catalog.gaps, undefined);
  const json = JSON.stringify(catalog);
  assert.doesNotMatch(json, /tenant-a|accountId|reviewedBy|secret/i);
});

test("duplicate registration in same scope rejected, tenant scope separate", () => {
  const svc = createBilingualService();
  const entry = {
    key: "x.dup",
    values: {
      bn: { text: "বাংলা লেখা", origin: "human", reviewed: true },
      en: { text: "Bangla text", origin: "human", reviewed: true },
    },
  };
  svc.register(entry);
  assert.throws(() => svc.register(entry), /DUPLICATE/);
  svc.register({ ...entry, tenantId: "tenant-a" }); // different scope, ok
});

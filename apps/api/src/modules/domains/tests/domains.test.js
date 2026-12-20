import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DomainsService, KillSwitch, RESERVED_SLUGS, checkReserved,
  normalizeSlug, parseHostLabel, normalizeDomain,
} from "../index.js";

const ROOT = "main.example";
function make(opts = {}) {
  let clock = new Date("2026-12-20T00:00:00Z");
  const svc = new DomainsService({
    rootDomain: ROOT, now: () => clock, verifyCooldownMs: 0, ...opts,
  });
  return { svc, advance: (ms) => { clock = new Date(clock.getTime() + ms); } };
}
const DAY = 86_400_000;
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };
const acode = async (p) => { try { await p; } catch (e) { return e.code; } return null; };

// ---- slug rules + reserved names ----

test("reserved list is large and covers system panels", () => {
  assert.ok(RESERVED_SLUGS.length >= 100, `only ${RESERVED_SLUGS.length}`);
  for (const n of ["student", "teacher", "ops", "developer", "wallet", "admin",
    "api", "auth", "mail", "www", "billing", "official", "main"]) {
    assert.ok(RESERVED_SLUGS.includes(n), n);
  }
});

test("slug shape: 3-40, lowercase/digits/single hyphens only", () => {
  assert.equal(normalizeSlug("  My-School9 "), "my-school9");
  for (const bad of ["ab", "a".repeat(41), "-abc", "abc-", "a--b", "my school",
    "my_school", "my.school", "স্কুল", "school!", "", 42, null]) {
    assert.equal(code(() => normalizeSlug(bad)), "VALIDATION_ERROR", JSON.stringify(bad));
  }
});

test("reserved: exact, confusable, lookalike, token, infra, numeric, punycode", () => {
  for (const s of ["admin", "adm1n", "admln", "0fficial", "official-school",
    "school-admin", "support-desk", "ns1", "mail3", "12345", "xn--dmin-2ya",
    "student", "students", "wallet", "wallett", "rnain"]) {
    assert.equal(checkReserved(s).reserved, true, s);
    // xn--… also fails the shape rule (consecutive hyphens) before reserved
    assert.ok(["NAME_RESERVED", "VALIDATION_ERROR"].includes(code(() => normalizeSlug(s))), s);
  }
  for (const s of ["green-school", "dhaka-academy", "learn-bangla", "shop99"]) {
    assert.equal(checkReserved(s).reserved, false, s);
  }
});

test("claim: unique, case-insensitive, one per tenant, idempotent for owner", () => {
  const { svc } = make();
  const a = svc.claimSlug({ tenantId: "t1", slug: "Green-School" });
  assert.equal(a.slug, "green-school");
  assert.equal(a.fqdn, `green-school.${ROOT}`);
  assert.equal(svc.claimSlug({ tenantId: "t1", slug: "green-school" }).duplicate, true);
  assert.equal(code(() => svc.claimSlug({ tenantId: "t2", slug: "GREEN-SCHOOL" })), "SLUG_TAKEN");
  assert.equal(code(() => svc.claimSlug({ tenantId: "t1", slug: "other-name" })), "TENANT_HAS_SLUG");
  assert.equal(code(() => svc.claimSlug({ tenantId: "t2", slug: "admin" })), "NAME_RESERVED");
  // availability never leaks the owner
  const check = svc.checkSlug("green-school", { tenantId: "t2" });
  assert.equal(check.status, "taken");
  assert.equal("tenantId" in check, false);
  assert.equal(svc.checkSlug("green-school", { tenantId: "t1" }).status, "yours");
  assert.equal(svc.checkSlug("free-name").status, "available");
  assert.equal(svc.checkSlug("bad slug").status, "invalid");
  assert.equal(svc.checkSlug("admin").status, "reserved");
});

test("release: 365-day reuse ban for others, owner may reclaim, resolve=gone", () => {
  const { svc, advance } = make();
  svc.claimSlug({ tenantId: "t1", slug: "green-school" });
  assert.equal(code(() => svc.releaseSlug({ tenantId: "t2", slug: "green-school" })), "SLUG_NOT_YOURS");
  const rel = svc.releaseSlug({ tenantId: "t1", slug: "green-school" });
  assert.equal(rel.status, "released");
  assert.ok(rel.reuseBanUntil > "2027-12-19");
  assert.equal(svc.checkSlug("green-school", { tenantId: "t2" }).status, "reuse_banned");
  assert.equal(code(() => svc.claimSlug({ tenantId: "t2", slug: "green-school" })), "SLUG_REUSE_BANNED");
  const gone = svc.resolveHost(`green-school.${ROOT}`);
  assert.deepEqual([gone.kind, gone.servable, gone.reason], ["gone", false, "slug_released"]);
  // original owner reclaiming inside the ban is continuity, not takeover
  assert.equal(svc.claimSlug({ tenantId: "t1", slug: "green-school" }).status, "active");
  svc.releaseSlug({ tenantId: "t1", slug: "green-school" });
  advance(366 * DAY);
  assert.equal(svc.checkSlug("green-school", { tenantId: "t2" }).status, "available");
  assert.equal(svc.claimSlug({ tenantId: "t2", slug: "green-school" }).tenantId, "t2");
});

test("rename tombstones the old slug; failed rename keeps the old slug", () => {
  const { svc } = make();
  svc.claimSlug({ tenantId: "t1", slug: "old-name" });
  svc.claimSlug({ tenantId: "t2", slug: "taken-name" });
  assert.equal(code(() => svc.renameSlug({ tenantId: "t1", newSlug: "taken-name" })), "SLUG_TAKEN");
  assert.equal(svc.getTenantSlug("t1").slug, "old-name");
  const r = svc.renameSlug({ tenantId: "t1", newSlug: "new-name" });
  assert.equal(r.previousSlug, "old-name");
  assert.equal(svc.resolveHost(`old-name.${ROOT}`).kind, "gone");
  assert.equal(code(() => svc.claimSlug({ tenantId: "t3", slug: "old-name" })), "SLUG_REUSE_BANNED");
});

test("ops ban is permanent; lift still runs the reuse ban; dynamic reserved", () => {
  const { svc, advance } = make();
  svc.claimSlug({ tenantId: "t1", slug: "scam-school" });
  assert.equal(code(() => svc.banSlug({ slug: "scam-school", by: "ops1" })), "REASON_REQUIRED");
  const banned = svc.banSlug({ slug: "scam-school", by: "ops1", reason: "impersonation" });
  assert.equal(banned.previousTenantId, "t1");
  assert.equal(svc.getTenantSlug("t1"), null);
  advance(800 * DAY);
  assert.equal(code(() => svc.claimSlug({ tenantId: "t2", slug: "scam-school" })), "NAME_RESERVED");
  svc.liftSlugBan({ slug: "scam-school", by: "ops1", reason: "appeal upheld" });
  assert.equal(code(() => svc.claimSlug({ tenantId: "t2", slug: "scam-school" })), "SLUG_REUSE_BANNED");

  svc.claimSlug({ tenantId: "t3", slug: "riverdale" });
  const added = svc.addReservedName({ name: "riverdale", by: "ops1", reason: "new system panel" });
  assert.deepEqual(added.conflicts, ["riverdale"]); // reported, not auto-revoked
  assert.equal(svc.getTenantSlug("t3").slug, "riverdale");
  assert.equal(code(() => svc.claimSlug({ tenantId: "t4", slug: "riverdale" })), "NAME_RESERVED");
  svc.releaseSlug({ tenantId: "t3", slug: "riverdale" });
  advance(366 * DAY);
  assert.equal(svc.checkSlug("riverdale").status, "reserved");
  assert.ok(svc.listReserved().count >= 100);
});

test("suggestions are all actually available", () => {
  const { svc } = make();
  svc.claimSlug({ tenantId: "t1", slug: "green" });
  const s = svc.suggestSlugs("Green!", { limit: 3 });
  assert.equal(s.length, 3);
  for (const slug of s) assert.equal(svc.checkSlug(slug).status, "available", slug);
  assert.deepEqual(svc.suggestSlugs("!!"), []);
});

// ---- host resolution ----

test("resolveHost: root, system, tenant, unknown, nested, foreign, malformed", () => {
  const { svc } = make();
  svc.claimSlug({ tenantId: "t1", slug: "green-school" });
  assert.equal(svc.resolveHost(ROOT).kind, "platform_root");
  assert.equal(svc.resolveHost(`student.${ROOT}`).kind, "system");
  const t = svc.resolveHost(`Green-School.${ROOT}:443`);
  assert.deepEqual([t.kind, t.servable, t.tenantId], ["tenant", true, "t1"]);
  assert.equal(svc.resolveHost(`nobody.${ROOT}`).kind, "not_found");
  assert.equal(svc.resolveHost(`a.b.${ROOT}`).kind, "invalid_host");
  assert.equal(svc.resolveHost(`evil-${ROOT}`).kind, "not_found");
  assert.equal(svc.resolveHost("green-school@evil.example").kind, "invalid_host");
  assert.equal(svc.resolveHost("").kind, "invalid_host");
  assert.equal(parseHostLabel(`x.${ROOT}`, ROOT), null); // too short
  assert.equal(parseHostLabel(`green-school.${ROOT}.`, ROOT), "green-school");
});

// ---- custom domain shape ----

test("custom domain shape rules", () => {
  assert.equal(normalizeDomain("School.EDU.bd.", { rootDomain: ROOT }), "school.edu.bd");
  assert.equal(normalizeDomain("xn--80ak6aa92e.com"), "xn--80ak6aa92e.com");
  for (const bad of ["https://school.com", "school.com:8080", "school.com/path",
    "*.school.com", "school", "127.0.0.1", "localhost", "school.local",
    "school.test", "my_school.com", "-school.com", "school-.com", "school.123",
    "স্কুল.com", `sub.${ROOT}`, ROOT, "a..com", ""]) {
    assert.equal(code(() => normalizeDomain(bad, { rootDomain: ROOT })),
      "VALIDATION_ERROR", bad);
  }
});

// ---- DNS TXT verification: honest pending ----

test("no DNS resolver: stays pending_dns, never verified, SSL not started", async () => {
  const { svc } = make(); // dnsResolver: null
  const added = svc.addCustomDomain({ tenantId: "t1", domain: "school.edu.bd" });
  assert.equal(added.status, "pending_dns");
  assert.equal(added.sslStatus, "not_started");
  assert.equal(added.servable, false);
  assert.equal(added.txtRecord.name, "_main-verify.school.edu.bd");
  assert.match(added.txtRecord.value, /^main-verify=.+/);
  assert.equal(added.txtRecordValue, null); // shown once, hash-only storage
  const v = await svc.verifyCustomDomain({ tenantId: "t1", domain: "school.edu.bd" });
  assert.equal(v.outcome, "dns_resolver_not_configured");
  assert.equal(v.domain.status, "pending_dns");
  assert.equal(v.domain.verifiedAt, null);
  assert.equal(await acode(svc.requestSsl({ tenantId: "t1", domain: "school.edu.bd" })),
    "SSL_NOT_ELIGIBLE");
  const r = svc.resolveHost("school.edu.bd");
  assert.deepEqual([r.kind, r.servable, r.reason], ["custom_domain", false, "pending_dns"]);
  assert.equal("tenantId" in r, false);
});

test("TXT match verifies; mismatch/NXDOMAIN stay pending; chunked TXT works", async () => {
  let records = [];
  const { svc } = make({ dnsResolver: async () => records });
  const added = svc.addCustomDomain({ tenantId: "t1", domain: "school.edu.bd" });
  let v = await svc.verifyCustomDomain({ tenantId: "t1", domain: "school.edu.bd" });
  assert.deepEqual([v.outcome, v.domain.status], ["txt_not_found", "pending_dns"]);
  records = ["main-verify=wrong-token", "v=spf1 -all"];
  v = await svc.verifyCustomDomain({ tenantId: "t1", domain: "school.edu.bd" });
  assert.deepEqual([v.outcome, v.domain.status], ["txt_mismatch", "pending_dns"]);
  // node resolveTxt returns arrays of chunks
  const value = added.txtRecord.value;
  records = [[value.slice(0, 10), value.slice(10)]];
  v = await svc.verifyCustomDomain({ tenantId: "t1", domain: "school.edu.bd" });
  assert.equal(v.outcome, "txt_matched");
  assert.equal(v.domain.status, "verified");
  assert.ok(v.domain.verifiedAt);
  assert.equal(v.domain.sslStatus, "pending");
  assert.equal(v.domain.sslReason, "ssl_provider_not_configured");
  assert.equal(v.domain.servable, false);
  assert.equal(v.domain.notServableReason, "ssl_pending");
});

test("resolver errors: NXDOMAIN=pending, transient failure never degrades", async () => {
  let mode = "nx";
  const { svc } = make({
    dnsResolver: async () => {
      if (mode === "nx") throw Object.assign(new Error("no"), { code: "ENOTFOUND" });
      if (mode === "boom") throw Object.assign(new Error("secret internals"), { code: "ETIMEOUT" });
      return svc._records;
    },
  });
  const added = svc.addCustomDomain({ tenantId: "t1", domain: "school.edu.bd" });
  svc._records = [added.txtRecord.value];
  let v = await svc.verifyCustomDomain({ tenantId: "t1", domain: "school.edu.bd" });
  assert.deepEqual([v.outcome, v.domain.status], ["txt_not_found", "pending_dns"]);
  mode = "boom";
  v = await svc.verifyCustomDomain({ tenantId: "t1", domain: "school.edu.bd" });
  assert.deepEqual([v.outcome, v.detail, v.domain.status],
    ["dns_lookup_failed", "ETIMEOUT", "pending_dns"]);
  mode = "ok";
  v = await svc.verifyCustomDomain({ tenantId: "t1", domain: "school.edu.bd" });
  assert.equal(v.domain.status, "verified");
  mode = "boom"; // re-check during an outage must not unverifiy the domain
  v = await svc.verifyCustomDomain({ tenantId: "t1", domain: "school.edu.bd" });
  assert.deepEqual([v.outcome, v.domain.status], ["dns_lookup_failed", "verified"]);
});

test("TXT removed after verification => verification_lost, not servable", async () => {
  let records = [];
  const { svc } = make({ dnsResolver: async () => records });
  const added = svc.addCustomDomain({ tenantId: "t1", domain: "school.edu.bd" });
  records = [added.txtRecord.value];
  await svc.verifyCustomDomain({ tenantId: "t1", domain: "school.edu.bd" });
  records = []; // dangling domain: DNS control gone
  const v = await svc.verifyCustomDomain({ tenantId: "t1", domain: "school.edu.bd" });
  assert.deepEqual([v.outcome, v.domain.status], ["txt_not_found", "verification_lost"]);
  assert.equal(svc.resolveHost("school.edu.bd").servable, false);
  records = [added.txtRecord.value]; // restored within token window
  const v2 = await svc.verifyCustomDomain({ tenantId: "t1", domain: "school.edu.bd" });
  assert.equal(v2.domain.status, "verified");
});

test("token expiry frees the pending claim; reissue invalidates old token", async () => {
  let records = [];
  const { svc, advance } = make({ dnsResolver: async () => records });
  const a = svc.addCustomDomain({ tenantId: "t1", domain: "school.edu.bd" });
  assert.equal(code(() => svc.addCustomDomain({ tenantId: "t2", domain: "school.edu.bd" })),
    "DOMAIN_TAKEN");
  advance(8 * DAY);
  records = [a.txtRecord.value]; // even the correct TXT is too late now
  const v = await svc.verifyCustomDomain({ tenantId: "t1", domain: "school.edu.bd" });
  assert.deepEqual([v.outcome, v.domain.status], ["token_expired", "verification_expired"]);
  // expired pending claim no longer squats the domain
  const b = svc.addCustomDomain({ tenantId: "t2", domain: "school.edu.bd" });
  assert.equal(b.status, "pending_dns");
  assert.notEqual(b.txtRecord.value, a.txtRecord.value);
  records = [a.txtRecord.value]; // old owner's token proves nothing for t2
  const v2 = await svc.verifyCustomDomain({ tenantId: "t2", domain: "school.edu.bd" });
  assert.equal(v2.domain.status, "pending_dns");

  const c = svc.addCustomDomain({ tenantId: "t3", domain: "college.edu.bd" });
  const re = svc.reissueVerification({ tenantId: "t3", domain: "college.edu.bd" });
  records = [c.txtRecord.value];
  const v3 = await svc.verifyCustomDomain({ tenantId: "t3", domain: "college.edu.bd" });
  assert.equal(v3.outcome, "txt_mismatch");
  records = [re.txtRecord.value];
  const v4 = await svc.verifyCustomDomain({ tenantId: "t3", domain: "college.edu.bd" });
  assert.equal(v4.domain.status, "verified");
  assert.equal(code(() => svc.reissueVerification({ tenantId: "t3", domain: "college.edu.bd" })),
    "DOMAIN_ALREADY_VERIFIED");
});

test("verify cooldown and per-tenant limit and ownership", async () => {
  const { svc } = make({ dnsResolver: async () => [], verifyCooldownMs: 30_000,
    maxCustomDomainsPerTenant: 2 });
  svc.addCustomDomain({ tenantId: "t1", domain: "a-school.com" });
  await svc.verifyCustomDomain({ tenantId: "t1", domain: "a-school.com" });
  assert.equal(await acode(svc.verifyCustomDomain({ tenantId: "t1", domain: "a-school.com" })),
    "VERIFY_TOO_SOON");
  assert.equal(await acode(svc.verifyCustomDomain({ tenantId: "t2", domain: "a-school.com" })),
    "DOMAIN_NOT_YOURS");
  svc.addCustomDomain({ tenantId: "t1", domain: "b-school.com" });
  assert.equal(code(() => svc.addCustomDomain({ tenantId: "t1", domain: "c-school.com" })),
    "DOMAIN_LIMIT");
  assert.equal(code(() => svc.addCustomDomain({ tenantId: "t1", domain: "a-school.com" })),
    "DOMAIN_ALREADY_ADDED");
});

// ---- SSL honest state + routing + servable ----

async function verifiedSvc(sslProvider) {
  let records = [];
  const ctx = make({ dnsResolver: async () => records, sslProvider });
  const added = ctx.svc.addCustomDomain({ tenantId: "t1", domain: "school.edu.bd" });
  records = [added.txtRecord.value];
  await ctx.svc.verifyCustomDomain({ tenantId: "t1", domain: "school.edu.bd" });
  return ctx;
}

test("no SSL provider: pending forever, never active, never servable", async () => {
  const { svc } = await verifiedSvc(null);
  const v = await svc.requestSsl({ tenantId: "t1", domain: "school.edu.bd" });
  assert.deepEqual([v.sslStatus, v.sslReason, v.servable],
    ["pending", "ssl_provider_not_configured", false]);
  assert.equal(svc.resolveHost("school.edu.bd").reason, "ssl_pending");
});

test("SSL provider outcomes are validated, not believed blindly", async () => {
  let result;
  const { svc, advance } = await verifiedSvc(async () => result);
  result = { status: "pending" };
  assert.equal((await svc.requestSsl({ tenantId: "t1", domain: "school.edu.bd" })).sslReason,
    "provider_pending");
  result = { status: "active" }; // no expiry/issuer: not believed
  let v = await svc.requestSsl({ tenantId: "t1", domain: "school.edu.bd" });
  assert.deepEqual([v.sslStatus, v.sslReason], ["failed", "invalid_provider_response"]);
  result = { status: "active", expiresAt: "2020-01-01T00:00:00Z", issuer: "CA" };
  v = await svc.requestSsl({ tenantId: "t1", domain: "school.edu.bd" });
  assert.equal(v.sslStatus, "failed");
  result = { status: "failed", reason: "caa_forbidden" };
  v = await svc.requestSsl({ tenantId: "t1", domain: "school.edu.bd" });
  assert.deepEqual([v.sslStatus, v.sslReason], ["failed", "caa_forbidden"]);
  result = { status: "active", expiresAt: "2027-03-20T00:00:00Z", issuer: "Example CA" };
  v = await svc.requestSsl({ tenantId: "t1", domain: "school.edu.bd" });
  assert.equal(v.sslStatus, "active");
  // verified + SSL active is still not servable until routing is confirmed
  assert.deepEqual([v.servable, v.notServableReason], [false, "routing_not_confirmed"]);
  assert.equal(code(() => svc.markRoutingConfirmed({ domain: "school.edu.bd", by: "ops1" })),
    "EVIDENCE_REQUIRED");
  v = svc.markRoutingConfirmed({ domain: "school.edu.bd", by: "ops1",
    evidence: "CNAME school.edu.bd -> tenants.main.example observed" });
  assert.equal(v.servable, true);
  const r = svc.resolveHost("school.edu.bd");
  assert.deepEqual([r.kind, r.servable, r.tenantId], ["custom_domain", true, "t1"]);
  advance(91 * DAY); // past certificate expiry
  const r2 = svc.resolveHost("school.edu.bd");
  assert.deepEqual([r2.servable, r2.reason], [false, "ssl_expired"]);
  assert.equal(svc.getCustomDomain({ tenantId: "t1", domain: "school.edu.bd" }).sslStatus,
    "expired");
});

test("SSL provider throwing stays pending with honest reason", async () => {
  const { svc } = await verifiedSvc(async () => {
    throw Object.assign(new Error("down"), { code: "EUNAVAILABLE" });
  });
  const v = await svc.requestSsl({ tenantId: "t1", domain: "school.edu.bd" });
  assert.deepEqual([v.sslStatus, v.sslReason], ["pending", "ssl_provider_error"]);
});

// ---- takeover / removal reuse ban ----

test("removed verified domain: 30-day reuse ban for others, owner may re-add", async () => {
  const { svc, advance } = await verifiedSvc(null);
  const removed = svc.removeCustomDomain({ tenantId: "t1", domain: "school.edu.bd" });
  assert.equal(removed.status, "removed");
  assert.ok(removed.reuseBanUntil);
  assert.equal(svc.resolveHost("school.edu.bd").kind, "not_found");
  assert.equal(code(() => svc.addCustomDomain({ tenantId: "t2", domain: "school.edu.bd" })),
    "DOMAIN_REUSE_BANNED");
  advance(31 * DAY);
  assert.equal(svc.addCustomDomain({ tenantId: "t2", domain: "school.edu.bd" }).status,
    "pending_dns");
});

test("removed never-verified domain frees immediately", () => {
  const { svc } = make();
  svc.addCustomDomain({ tenantId: "t1", domain: "school.edu.bd" });
  svc.removeCustomDomain({ tenantId: "t1", domain: "school.edu.bd" });
  assert.equal(svc.addCustomDomain({ tenantId: "t2", domain: "school.edu.bd" }).status,
    "pending_dns");
});

// ---- kill-switch ----

test("kill-switch gates mutations + resolution, never release/remove/reads", async () => {
  const ks = new KillSwitch();
  const { svc } = make({ killSwitch: ks, dnsResolver: async () => [] });
  svc.claimSlug({ tenantId: "t1", slug: "green-school" });
  svc.addCustomDomain({ tenantId: "t1", domain: "school.edu.bd" });
  assert.equal(code(() => ks.set("slugClaim", false, { by: "ops1" })), "REASON_REQUIRED");
  ks.set("slugClaim", false, { by: "ops1", reason: "incident" });
  assert.equal(code(() => svc.claimSlug({ tenantId: "t2", slug: "other-school" })),
    "MODULE_DISABLED");
  assert.equal(svc.resolveHost(`green-school.${ROOT}`).servable, true); // resolution still on
  ks.set("dnsVerification", false, { by: "ops1", reason: "resolver outage" });
  assert.equal(await acode(svc.verifyCustomDomain({ tenantId: "t1", domain: "school.edu.bd" })),
    "MODULE_DISABLED");
  ks.set("module", false, { by: "ops1", reason: "incident" });
  assert.equal(svc.resolveHost(`green-school.${ROOT}`).kind, "disabled");
  assert.equal(code(() => svc.addCustomDomain({ tenantId: "t1", domain: "x-school.com" })),
    "MODULE_DISABLED");
  // release/remove/reads still work while everything is off
  assert.equal(svc.releaseSlug({ tenantId: "t1", slug: "green-school" }).status, "released");
  assert.equal(svc.removeCustomDomain({ tenantId: "t1", domain: "school.edu.bd" }).status,
    "removed");
  assert.equal(svc.checkSlug("free-name").status, "available");
  assert.ok(ks.snapshot().history.length >= 3);
  assert.equal(code(() => ks.set("nope", true, { by: "ops1" })), "UNKNOWN_FLAG");
});

test("audit log records mutations and never contains the TXT token", async () => {
  let records = [];
  const { svc } = make({ dnsResolver: async () => records });
  svc.claimSlug({ tenantId: "t1", slug: "green-school", actorId: "u1" });
  const added = svc.addCustomDomain({ tenantId: "t1", domain: "school.edu.bd", actorId: "u1" });
  records = [added.txtRecord.value];
  await svc.verifyCustomDomain({ tenantId: "t1", domain: "school.edu.bd", actorId: "u1" });
  const log = svc.auditLog();
  assert.ok(log.some((e) => e.action === "slug.claimed"));
  assert.ok(log.some((e) => e.action === "domain.verified"));
  assert.equal(JSON.stringify(log).includes(added.txtRecord.value.split("=")[1]), false);
});

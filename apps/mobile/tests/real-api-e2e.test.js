/** Wave 22 Dev3 real-API E2E: boot the actual wired API server
 * (in-memory stores, loopback) and drive the MOBILE client + flows
 * through register -> login -> tenant-less honest states -> create
 * draft -> switch (me-confirmed) -> notifications/learning ->
 * submit-review -> step-up -> MFA enroll/confirm/disable.
 * The cookie jar below stands in for the platform jar a native
 * shell must provide; it proves the client contract, NOT device
 * cookie persistence. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createWiredApp } from "../../api/src/server/wiring.js";
import { createMobileApiClient, validateRegister } from "../src/api-client.js";
import {
  TENANT_UNKNOWN, createTenantCache, createTenantDraft, loadLearning,
  loadNotifications, loadTenants, submitTenantReview, switchTenant,
} from "../src/tenant.js";
import {
  SECURITY_UNKNOWN, beginMfaEnroll, confirmMfaEnroll, disableMfa,
  issueBackupCodes, loadMfaStatus, submitStepUp,
} from "../src/security.js";
import { checkSession } from "../src/session.js";

/** Minimal platform-jar stand-in: stores Set-Cookie, sends Cookie. */
function cookieJarFetch() {
  const jar = new Map();
  return async (url, opts = {}) => {
    const headers = { ...(opts.headers ?? {}) };
    if (jar.size) {
      headers.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
    }
    const res = await fetch(url, { ...opts, headers });
    for (const setCookie of res.headers.getSetCookie()) {
      const [pair] = setCookie.split(";");
      const eq = pair.indexOf("=");
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (value === "" || /max-age=0/i.test(setCookie)) jar.delete(name);
      else jar.set(name, value);
    }
    return res;
  };
}

/** Independent RFC 6238 TOTP (the authenticator-app side). */
function totpCode(secretBase32, atMs = Date.now()) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0, value = 0;
  const bytes = [];
  for (const ch of secretBase32.replace(/=+$/, "").toUpperCase()) {
    value = (value << 5) | alphabet.indexOf(ch);
    bits += 5;
    if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 0xff); bits -= 8; }
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(atMs / 30_000)));
  const digest = createHmac("sha1", Buffer.from(bytes)).update(counter).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const code = ((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000)
    .toString().padStart(6, "0");
  return code;
}

const PASSWORD = "correct-horse-9";

test("real API: register->login->tenant create/switch->notifications/learning->review->step-up/MFA", async () => {
  const app = await createWiredApp({ loadModuleCode: false, rateLimit: false });
  const { port } = await app.start(0);
  try {
    const api = createMobileApiClient({
      base: `http://127.0.0.1:${port}`, dev: true, fetchImpl: cookieJarFetch(),
    });

    // Register (202 acceptance, no session) then login for real.
    const reg = validateRegister({
      email: "mobile_e2e@example.com", displayName: "Mobile E2E",
      handle: "mobile_e2e", password: PASSWORD,
      dateOfBirth: "2000-01-15", termsAccepted: true, locale: "bn",
    });
    assert.deepEqual(reg.errors, {});
    const registered = await api.register(reg.values);
    assert.equal(registered.accepted, true);
    assert.equal(registered.emailVerified, false); // honest, not verified
    const login = await api.login({ email: "mobile_e2e@example.com", password: PASSWORD });
    assert.ok(login.accountId);

    // Session: signed in, NO tenant context yet.
    const session = await checkSession(api);
    assert.equal(session.status, "signedIn");
    assert.equal(session.tenantId, null);

    // Tenant-less: loaders refuse locally (no 403 round trip needed),
    // and the raw endpoints honestly 403 if called anyway.
    const cache = createTenantCache();
    assert.equal((await loadNotifications(api, cache, null)).status, "no-tenant");
    assert.equal((await loadLearning(api, cache, null)).status, "no-tenant");
    await assert.rejects(api.notificationsInbox(),
      (err) => err.status === 403 && err.code === "TENANT_CONTEXT_REQUIRED");

    // Picker: empty list, no current tenant.
    let tenantState = await loadTenants(api, TENANT_UNKNOWN, session.tenantId);
    assert.equal(tenantState.status, "ready");
    assert.deepEqual(tenantState.tenants, []);
    assert.equal(tenantState.currentTenantId, null);

    // Create draft: server says draft, not active.
    const slug = `mobile-e2e-${Date.now().toString(36)}`;
    const created = await createTenantDraft(api, tenantState, {
      slug, kind: "school", displayName: "Mobile E2E School", locale: "bn",
    });
    assert.equal(created.error, null, JSON.stringify(created.error));
    assert.equal(created.tenant.status, "draft");
    tenantState = created.state;

    // Switch: confirmed via /auth/me naming the tenant.
    cache.set("stale", "notifications", { status: "ready", items: [{ id: "old" }] });
    const switched = await switchTenant(api, tenantState, cache, created.tenant.id);
    assert.equal(switched.confirmed, true, JSON.stringify(switched.state.error));
    assert.equal(switched.state.currentTenantId, created.tenant.id);
    assert.equal(cache.size, 0);
    tenantState = switched.state;
    const meAfter = await api.me();
    assert.equal(meAfter.tenantId, created.tenant.id);

    // With context: notifications + learning answer for real.
    const inbox = await loadNotifications(api, cache, created.tenant.id);
    assert.equal(inbox.status, "ready", JSON.stringify(inbox.error));
    assert.ok(Array.isArray(inbox.items));
    const learning = await loadLearning(api, cache, created.tenant.id);
    assert.equal(learning.status, "ready", JSON.stringify(learning.error));
    assert.ok(Array.isArray(learning.courses));
    assert.ok(Array.isArray(learning.enrollments));

    // Submit review: pending_review, still not active.
    const submitted = await submitTenantReview(api, tenantState, created.tenant.id);
    assert.equal(submitted.error, null, JSON.stringify(submitted.error));
    assert.equal(submitted.tenant.status, "pending_review");

    // Step-up by password: server stamp returned.
    let security = (await loadMfaStatus(api, SECURITY_UNKNOWN)).state;
    assert.deepEqual(
      { enabled: security.mfa.enabled, pending: security.mfa.pending },
      { enabled: false, pending: false });
    const stepped = await submitStepUp(api, security, { password: PASSWORD });
    assert.equal(stepped.error, null, JSON.stringify(stepped.error));
    assert.equal(stepped.state.stepUp.method, "password");
    security = stepped.state;

    // MFA enroll -> secret once -> confirm with a real TOTP code.
    const enrolled = await beginMfaEnroll(api, security, PASSWORD);
    assert.equal(enrolled.error, null, JSON.stringify(enrolled.error));
    assert.equal(enrolled.state.phase, "enroll-secret");
    const secret = enrolled.state.enrollSecret.secret;
    assert.ok(secret.length >= 16);
    const confirmed = await confirmMfaEnroll(
      api, enrolled.state, totpCode(secret));
    assert.equal(confirmed.error, null, JSON.stringify(confirmed.error));
    assert.equal(confirmed.state.enrollSecret, null);
    assert.equal(confirmed.state.mfa.enabled, true);
    security = confirmed.state;

    // Backup codes issued once (server returns the set).
    const codes = await issueBackupCodes(api, security, PASSWORD);
    assert.equal(codes.error, null, JSON.stringify(codes.error));
    assert.ok(codes.state.backupCodes.length >= 1);
    security = codes.state;

    // Disable needs password + second factor; status re-read honest.
    // (Next TOTP step: the confirm code cannot be replayed.)
    const disabled = await disableMfa(api, security, {
      password: PASSWORD, code: totpCode(secret, Date.now() + 30_000),
    });
    assert.equal(disabled.error, null, JSON.stringify(disabled.error));
    assert.equal(disabled.state.mfa.enabled, false);
  } finally {
    await app.close();
  }
});

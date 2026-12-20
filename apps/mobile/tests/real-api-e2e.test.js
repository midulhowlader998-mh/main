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
  LOGIN_UNKNOWN, SECURITY_UNKNOWN, beginMfaEnroll, confirmMfaEnroll,
  disableMfa, issueBackupCodes, loadMfaStatus, submitLogin,
  submitLoginChallenge, submitStepUp,
} from "../src/security.js";
import {
  PAYOUT_UNKNOWN, disablePayoutDestination, loadPayoutDestinations,
  registerPayoutDestination, requestPayout, submitPayoutStepUp,
} from "../src/payout.js";
import {
  TERMS_UNKNOWN, acceptCurrentTerms, hasAcceptedCurrentTerms, loadTerms,
  toggleTermsConsent,
} from "../src/terms.js";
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

    // Backup codes issued once (server returns the set). SEC-35:
    // with MFA active, reissue also needs a second factor.
    const codes = await issueBackupCodes(api, security, PASSWORD,
      { totpCode: totpCode(secret, Date.now() + 30_000) });
    assert.equal(codes.error, null, JSON.stringify(codes.error));
    assert.ok(codes.state.backupCodes.length >= 1);
    security = codes.state;

    // Disable needs password + second factor; status re-read honest.
    // (A fresh backup code: TOTP steps already used cannot replay.)
    const disabled = await disableMfa(api, security, {
      password: PASSWORD, code: codes.state.backupCodes[0],
    });
    assert.equal(disabled.error, null, JSON.stringify(disabled.error));
    assert.equal(disabled.state.mfa.enabled, false);
  } finally {
    await app.close();
  }
});

test("real API: register->login->tenant->destination pending->payout refusal->terms->MFA login challenge", async () => {
  // Short step-up max age (test wiring only; production default is
  // 5 minutes) so the login stamp goes stale deterministically and
  // the STEP_UP_REQUIRED prompt path is proven against the server.
  const app = await createWiredApp({ loadModuleCode: false, rateLimit: false,
    walletDeps: { stepUpMaxAgeMinutes: 0.05 } });
  const { port } = await app.start(0);
  try {
    const api = createMobileApiClient({
      base: `http://127.0.0.1:${port}`, dev: true, fetchImpl: cookieJarFetch(),
    });

    // Terms current version is public and honestly a placeholder.
    let terms = (await loadTerms(api, TERMS_UNKNOWN)).state;
    assert.equal(terms.current.version, "v1");
    assert.equal(terms.current.placeholder, true);
    assert.equal(terms.current.contentRef, null);
    assert.equal(terms.acceptanceStatus, "unknown");

    // Register with consent for the server-issued version, then login.
    terms = toggleTermsConsent(terms, true);
    const reg = validateRegister({
      email: "mobile_payout@example.com", displayName: "Mobile Payout",
      handle: "mobile_payout", password: PASSWORD,
      dateOfBirth: "2000-01-15", termsAccepted: true, locale: "bn",
    });
    assert.deepEqual(reg.errors, {});
    assert.equal(reg.values.termsVersion, terms.current.version);
    assert.equal((await api.register(reg.values)).accepted, true);
    const login = await submitLogin(api, LOGIN_UNKNOWN,
      { email: "mobile_payout@example.com", password: PASSWORD });
    assert.equal(login.error, null, JSON.stringify(login.error));
    assert.equal(login.state.phase, "signed-in"); // no MFA yet
    const session = await checkSession(api);
    assert.equal(session.status, "signedIn");
    assert.equal(session.tenantId, null);

    // Acceptance is the server's record now (registration consent).
    terms = (await loadTerms(api, terms, { signedIn: true })).state;
    assert.equal(terms.acceptanceStatus, "accepted-current",
      JSON.stringify(terms));
    assert.equal(hasAcceptedCurrentTerms(terms), true);
    // Accept action re-records and re-reads; still accepted-current.
    const accepted = await acceptCurrentTerms(api, terms);
    assert.equal(accepted.error, null, JSON.stringify(accepted.error));
    assert.equal(accepted.state.acceptanceStatus, "accepted-current");

    // Tenant-less payout list: zero-network no-tenant state.
    let payout = (await loadPayoutDestinations(api, PAYOUT_UNKNOWN, null)).state;
    assert.equal(payout.phase, "no-tenant");

    // Create + switch tenant (me-confirmed) for wallet context.
    let tenantState = await loadTenants(api, TENANT_UNKNOWN, session.tenantId);
    const created = await createTenantDraft(api, tenantState, {
      slug: `mobile-payout-${Date.now().toString(36)}`, kind: "shop",
      displayName: "Mobile Payout Shop", locale: "bn",
    });
    assert.equal(created.error, null, JSON.stringify(created.error));
    const switched = await switchTenant(
      api, created.state, createTenantCache(), created.tenant.id);
    assert.equal(switched.confirmed, true, JSON.stringify(switched.state.error));
    const tenantId = created.tenant.id;

    // Empty destination list from the server; ops controls withheld
    // (this account holds no platform.wallet.operate).
    payout = (await loadPayoutDestinations(api, PAYOUT_UNKNOWN, tenantId)).state;
    assert.equal(payout.phase, "ready");
    assert.deepEqual(payout.destinations, []);
    assert.ok(!(payout.platformPermissions ?? [])
      .includes("platform.wallet.operate"));

    // Let the login step-up stamp go stale, then register: the
    // server refuses and the model prompts for step-up.
    await new Promise((resolve) => setTimeout(resolve, 3200));
    const input = { destinationRef: "bank:****7777", label: "Main bank",
      last4: "7777" };
    const prompted = await registerPayoutDestination(api, payout, input);
    assert.equal(prompted.state.phase, "step-up-required",
      JSON.stringify(prompted.error));
    assert.equal(prompted.error.code, "STEP_UP_REQUIRED");
    assert.equal(prompted.destination, null);
    payout = prompted.state;

    // Answer the prompt with the password; held registration retries
    // once and lands pending_verification — never verified.
    const registered = await submitPayoutStepUp(api, payout,
      { password: PASSWORD });
    assert.equal(registered.error, null, JSON.stringify(registered.error));
    assert.equal(registered.destination.status, "pending_verification");
    payout = registered.state;
    assert.equal(payout.destinations.length, 1);
    assert.doesNotMatch(JSON.stringify(payout), new RegExp(PASSWORD));

    // List re-read agrees; own destination offers no ops review.
    payout = (await loadPayoutDestinations(api, payout, tenantId)).state;
    assert.equal(payout.destinations[0].status, "pending_verification");
    assert.equal(payout.destinations[0].ownerAccountId, session.accountId);

    // Wallet opens honestly pending_provider (no licensed provider).
    const wallet = await api.walletOpen("BDT");
    assert.equal(wallet.status, "pending_provider");

    // Payout to the pending destination: honest server refusal.
    const refused = await requestPayout(api, payout, {
      walletId: wallet.id, amountMinor: 1000,
      destinationRef: "bank:****7777",
      idempotencyKey: `mobile-payout-${Date.now().toString(36)}`,
    });
    assert.equal(refused.error?.code, "DESTINATION_NOT_VERIFIED",
      JSON.stringify(refused.error));
    assert.equal(refused.state.lastPayout, null);
    payout = refused.state;

    // Disable reflects the server answer; list re-read agrees.
    const disabled = await disablePayoutDestination(
      api, payout, payout.destinations[0].id);
    assert.equal(disabled.error, null, JSON.stringify(disabled.error));
    assert.equal(disabled.destination.status, "disabled");
    payout = (await loadPayoutDestinations(api, disabled.state, tenantId)).state;
    assert.equal(payout.destinations[0].status, "disabled");

    // SEC-35: enroll MFA, log out, password alone now answers a
    // challenge (no session), TOTP completes the real login.
    let security = (await loadMfaStatus(api, SECURITY_UNKNOWN)).state;
    const enrolled = await beginMfaEnroll(api, security, PASSWORD);
    assert.equal(enrolled.error, null, JSON.stringify(enrolled.error));
    const secret = enrolled.state.enrollSecret.secret;
    const confirmed = await confirmMfaEnroll(
      api, enrolled.state, totpCode(secret));
    assert.equal(confirmed.error, null, JSON.stringify(confirmed.error));
    assert.equal(confirmed.state.mfa.enabled, true);
    await api.logout();
    assert.equal((await checkSession(api)).status, "signedOut");

    const challenged = await submitLogin(api, LOGIN_UNKNOWN,
      { email: "mobile_payout@example.com", password: PASSWORD });
    assert.equal(challenged.error, null, JSON.stringify(challenged.error));
    assert.equal(challenged.state.phase, "challenge",
      JSON.stringify(challenged.result));
    assert.equal(challenged.state.session, null); // not signed in
    assert.ok(challenged.state.challenge.challengeToken);
    assert.doesNotMatch(JSON.stringify(challenged.state),
      new RegExp(PASSWORD));
    // No session cookie was issued for the challenge.
    assert.equal((await checkSession(api)).status, "signedOut");

    // Wrong code stays on the challenge step, still signed out.
    const wrong = await submitLoginChallenge(api, challenged.state,
      { totpCode: "000000" });
    assert.equal(wrong.state.phase, "challenge");
    assert.equal(wrong.error?.code, "AUTH_INVALID");

    const completed = await submitLoginChallenge(api, wrong.state,
      { totpCode: totpCode(secret, Date.now() + 30_000) });
    assert.equal(completed.error, null, JSON.stringify(completed.error));
    assert.equal(completed.state.phase, "signed-in");
    assert.equal(completed.state.session.accountId, session.accountId);
    assert.equal((await checkSession(api)).status, "signedIn");
  } finally {
    await app.close();
  }
});

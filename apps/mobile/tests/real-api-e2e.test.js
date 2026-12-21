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
import { InMemoryIdentityRepository }
  from "../../api/src/modules/identity/memory-repository.ts";
import { createMobileApiClient } from "../src/api-client.js";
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
  registerPayoutDestination, rejectPayoutDestination, requestPayout,
  submitPayoutStepUp, verifyPayoutDestination,
} from "../src/payout.js";
import {
  KILL_SWITCH_UNKNOWN, loadKillSwitch, toggleKillSwitch,
} from "../src/kill-switch.js";
import {
  TERMS_UNKNOWN, acceptCurrentTerms, hasAcceptedCurrentTerms, loadTerms,
  submitRegistration, toggleTermsConsent,
} from "../src/terms.js";
import {
  MEMBERS_UNKNOWN, acceptMyTenantInvite, changeTenantMemberRole,
  declineMyTenantInvite, inviteTenantMember,
  inviteTenantMemberByIdentifier, loadMyTenantInvites,
  loadTenantMembers,
  presentMyInvite, removeTenantMember, revokeTenantInvite,
} from "../src/tenant-members.js";
import { checkSession } from "../src/session.js";
import {
  notificationsScreen, opsSummaryScreen, opsTenantsScreen,
  postOnlyKillSwitchScreen, screenForRoute,
} from "../src/screens.js";
import {
  OPS_TENANTS_UNKNOWN, loadOpsTenants, opsTenantsCounts,
  performOpsTenantAction,
} from "../src/ops-tenants.js";
import {
  POST_ONLY_KILL_SWITCH_UNKNOWN, loadPostOnlyKillSwitch,
  postOnlyKillSwitchCounts, togglePostOnlyKillSwitch,
} from "../src/kill-switch-post-only.js";
import {
  OPS_SUMMARY_UNKNOWN, loadOpsSummary, opsSummaryCounts,
} from "../src/ops-summary.js";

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
    // Consent version comes from GET /identity/terms at submit.
    const reg = await submitRegistration(api, TERMS_UNKNOWN, {
      email: "mobile_e2e@example.com", displayName: "Mobile E2E",
      handle: "mobile_e2e", password: PASSWORD,
      dateOfBirth: "2000-01-15", termsAccepted: true, locale: "bn",
    });
    assert.equal(reg.error, null, JSON.stringify(reg.error));
    assert.deepEqual(reg.fieldErrors, {});
    assert.ok(reg.state.current.version);
    const registered = reg.result;
    assert.equal(registered.accepted, true);
    assert.equal(registered.emailVerified, false); // honest, not verified
    const login = await api.login({ email: "mobile_e2e@example.com", password: PASSWORD });
    assert.ok(login.accountId);

    // Session: signed in, NO tenant context yet.
    const session = await checkSession(api);
    assert.equal(session.status, "signedIn");
    assert.equal(session.tenantId, null);

    // Tenant-less: learning refuses locally (zero network);
    // notifications load the Wave 27 own inbox (invite items
    // only, server-filtered) — honestly empty here, no 403.
    const cache = createTenantCache();
    const ownInbox = await loadNotifications(api, cache, null);
    assert.equal(ownInbox.status, "ready");
    assert.deepEqual(ownInbox.items, []);
    assert.equal(ownInbox.unreadCount, 0);
    assert.equal((await loadLearning(api, cache, null)).status, "no-tenant");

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
    assert.equal(terms.current.consentKind, "placeholder-consent");
    assert.equal(terms.current.contentRef, null);
    assert.equal(terms.current.contentHash, null);
    assert.equal(terms.acceptanceStatus, "unknown");
    assert.equal(terms.requiresReconsent, null); // not reported yet

    // Register with consent for the server-issued version, then login.
    terms = toggleTermsConsent(terms, true);
    const reg = await submitRegistration(api, terms, {
      email: "mobile_payout@example.com", displayName: "Mobile Payout",
      handle: "mobile_payout", password: PASSWORD,
      dateOfBirth: "2000-01-15", termsAccepted: true, locale: "bn",
    });
    assert.equal(reg.error, null, JSON.stringify(reg.error));
    assert.deepEqual(reg.fieldErrors, {});
    assert.equal(reg.state.current.version, terms.current.version);
    assert.equal(reg.result.accepted, true);
    // Register answer's consent summary, verbatim: placeholder
    // consent is named as such, never dressed as terms consent.
    assert.equal(reg.result.terms.consentKind, "placeholder-consent");
    assert.equal(reg.result.terms.placeholder, true);
    assert.equal(reg.state.acceptedConsentKind, "placeholder-consent");
    assert.equal(reg.state.requiresReconsent, null);
    terms = reg.state;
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
    assert.equal(terms.acceptedConsentKind, "placeholder-consent");
    assert.equal(terms.acceptedPlaceholder, true);
    assert.equal(terms.hasAcceptedCurrent, true);
    assert.equal(terms.requiresReconsent, false);
    assert.equal(hasAcceptedCurrentTerms(terms), true);
    // Accept action re-records and re-reads; still accepted-current.
    const accepted = await acceptCurrentTerms(api, terms);
    assert.equal(accepted.error, null, JSON.stringify(accepted.error));
    assert.equal(accepted.result.consentKind, "placeholder-consent");
    assert.equal(accepted.state.acceptanceStatus, "accepted-current");
    assert.equal(accepted.state.requiresReconsent, false);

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

test("real API: ops verifies/rejects another's destination + identity kill-switch", async () => {
  const app = await createWiredApp({ loadModuleCode: false, rateLimit: false });
  const { port } = await app.start(0);
  const base = `http://127.0.0.1:${port}`;
  try {
    const opsApi = createMobileApiClient({
      base, dev: true, fetchImpl: cookieJarFetch() });
    const memberApi = createMobileApiClient({
      base, dev: true, fetchImpl: cookieJarFetch() });

    // Both accounts register through the mobile flow (terms version
    // fetched from the server at submit) and log in for real.
    for (const [api, handle] of [[opsApi, "mobile_person"], [memberApi, "mobile_visitor"]]) {
      const reg = await submitRegistration(api, TERMS_UNKNOWN, {
        email: `${handle}@example.com`, displayName: handle, handle,
        password: PASSWORD, dateOfBirth: "2000-01-15",
        termsAccepted: true, locale: "bn",
      });
      assert.equal(reg.error, null, JSON.stringify(reg.error));
      assert.equal(reg.result.accepted, true);
    }
    const opsLogin = await opsApi.login(
      { email: "mobile_person@example.com", password: PASSWORD });
    const memberLogin = await memberApi.login(
      { email: "mobile_visitor@example.com", password: PASSWORD });

    // Host-bootstrap fixture: platform super-admin is granted by
    // the host only, never over HTTP (rbac bootstrap is unrouted).
    app.services.rbac.bootstrapPlatformSuperAdmin(opsLogin.accountId,
      { by: "host", reason: "wave24 mobile ops e2e operator" });
    const opsPermissions = await opsApi.platformPermissions();
    assert.ok(opsPermissions.permissions.includes("platform.wallet.operate"));
    assert.ok(opsPermissions.permissions.includes("platform.audit.read"));
    assert.ok(opsPermissions.permissions.includes("platform.kill_switch.toggle"));
    const memberPermissions = await memberApi.platformPermissions();
    assert.ok(!memberPermissions.permissions.includes("platform.wallet.operate"));

    // Ops creates the tenant (mobile) and binds context; the member
    // is invited and accepts through the mobile member model
    // (Wave 25 — no raw-HTTP fixture), then binds context (mobile).
    let opsTenants = await loadTenants(opsApi, TENANT_UNKNOWN, null);
    const created = await createTenantDraft(opsApi, opsTenants, {
      slug: `mobile-shop-${Date.now().toString(36)}`, kind: "shop",
      displayName: "Mobile Ops Shop", locale: "bn",
    });
    assert.equal(created.error, null, JSON.stringify(created.error));
    const tenantId = created.tenant.id;
    const opsSwitched = await switchTenant(
      opsApi, created.state, createTenantCache(), tenantId);
    assert.equal(opsSwitched.confirmed, true,
      JSON.stringify(opsSwitched.state.error));

    const opsMembers = await loadTenantMembers(opsApi, MEMBERS_UNKNOWN,
      createTenantCache(), { tenantId, currentTenantId: tenantId,
        myRole: "owner", myAccountId: opsLogin.accountId });
    assert.equal(opsMembers.state.phase, "ready",
      JSON.stringify(opsMembers.error));
    assert.deepEqual(opsMembers.state.members.map((m) => m.accountId),
      [opsLogin.accountId]);
    const invited = await inviteTenantMember(opsApi, opsMembers.state,
      createTenantCache(),
      { accountId: memberLogin.accountId, role: "member" });
    assert.equal(invited.error, null, JSON.stringify(invited.error));
    assert.equal(invited.invite.status, "pending"); // not a member yet
    assert.equal(invited.state.members.length, 1);
    const presented = presentMyInvite(MEMBERS_UNKNOWN, invited.invite.id);
    const accepted = await acceptMyTenantInvite(memberApi, presented.state);
    assert.equal(accepted.error, null, JSON.stringify(accepted.error));
    assert.deepEqual(accepted.result, { accountId: memberLogin.accountId,
      role: "member", tenantId });
    const memberTenants = await loadTenants(memberApi, TENANT_UNKNOWN, null);
    assert.ok(memberTenants.tenants.some((t) => t.id === tenantId),
      JSON.stringify(memberTenants.tenants));
    const memberSwitched = await switchTenant(
      memberApi, memberTenants, createTenantCache(), tenantId);
    assert.equal(memberSwitched.confirmed, true,
      JSON.stringify(memberSwitched.state.error));

    // Member step-up + registers two destinations: both pending.
    await memberApi.stepUp({ password: PASSWORD });
    let memberPayout = (await loadPayoutDestinations(
      memberApi, PAYOUT_UNKNOWN, tenantId)).state;
    assert.equal(memberPayout.phase, "ready");
    const destA = await registerPayoutDestination(memberApi, memberPayout,
      { destinationRef: "bank:****1111", label: "A", last4: "1111" });
    assert.equal(destA.error, null, JSON.stringify(destA.error));
    assert.equal(destA.destination.status, "pending_verification");
    const destB = await registerPayoutDestination(memberApi, destA.state,
      { destinationRef: "bank:****2222", label: "B", last4: "2222" });
    assert.equal(destB.error, null, JSON.stringify(destB.error));
    assert.equal(destB.destination.status, "pending_verification");
    memberPayout = destB.state;

    // Member cannot verify their own: model refuses locally and
    // the raw server gate refuses too (no platform permission).
    const selfVerify = await verifyPayoutDestination(memberApi, memberPayout,
      destA.destination, memberLogin.accountId, "self");
    assert.equal(selfVerify.error.code, "err.cannotVerifyOwn");
    await assert.rejects(
      memberApi.verifyPayoutDestination(destA.destination.id, "self"),
      (err) => err.status === 403);

    // Ops list (mobile model) sees the member's pending destinations
    // with the platform permission attached.
    let opsPayout = (await loadPayoutDestinations(
      opsApi, PAYOUT_UNKNOWN, tenantId)).state;
    assert.equal(opsPayout.phase, "ready");
    assert.ok(opsPayout.platformPermissions.includes("platform.wallet.operate"));
    const pendingA = opsPayout.destinations
      .find((d) => d.id === destA.destination.id);
    const pendingB = opsPayout.destinations
      .find((d) => d.id === destB.destination.id);
    assert.equal(pendingA.ownerAccountId, memberLogin.accountId);
    assert.equal(pendingA.status, "pending_verification");

    // Ops verifies A and rejects B through the mobile model.
    const verified = await verifyPayoutDestination(opsApi, opsPayout,
      pendingA, opsLogin.accountId, "name-match-e2e");
    assert.equal(verified.error, null, JSON.stringify(verified.error));
    assert.equal(verified.destination.status, "verified");
    assert.equal(verified.destination.verificationRef, "name-match-e2e");
    opsPayout = verified.state;
    const rejected = await rejectPayoutDestination(opsApi, opsPayout,
      pendingB, opsLogin.accountId, "name mismatch e2e");
    assert.equal(rejected.error, null, JSON.stringify(rejected.error));
    assert.equal(rejected.destination.status, "rejected");
    assert.equal(rejected.destination.rejectionReason, "name mismatch e2e");

    // Member re-read agrees with the server record.
    memberPayout = (await loadPayoutDestinations(
      memberApi, memberPayout, tenantId)).state;
    const byId = Object.fromEntries(
      memberPayout.destinations.map((d) => [d.id, d.status]));
    assert.equal(byId[destA.destination.id], "verified");
    assert.equal(byId[destB.destination.id], "rejected");

    // Kill-switch: member is forbidden (model withholds, server 403s),
    // ops reads the identity snapshot through the model.
    const memberKill = await loadKillSwitch(
      memberApi, KILL_SWITCH_UNKNOWN, "identity");
    assert.equal(memberKill.state.phase, "forbidden");
    assert.equal(memberKill.state.snapshot, null);
    await assert.rejects(memberApi.killSwitchSnapshot("identity"),
      (err) => err.status === 403);

    let kill = (await loadKillSwitch(opsApi, KILL_SWITCH_UNKNOWN, "identity")).state;
    assert.equal(kill.phase, "ready", JSON.stringify(kill.error));
    assert.equal(kill.snapshot.flags.registration, true);

    // Disabling without a reason is refused locally (zero network
    // is unit-proven); with a reason the server records it and the
    // re-read snapshot proves registration is off.
    const noReason = await toggleKillSwitch(opsApi, kill,
      { flag: "registration", enabled: false });
    assert.equal(noReason.error.code, "err.killSwitchReason");
    const frozen = await toggleKillSwitch(opsApi, kill,
      { flag: "registration", enabled: false, reason: "wave24 e2e incident" });
    assert.equal(frozen.error, null, JSON.stringify(frozen.error));
    assert.equal(frozen.state.snapshot.flags.registration, false);
    assert.equal(frozen.record.by, opsLogin.accountId);
    kill = frozen.state;

    // Registration now honestly refuses 503 MODULE_DISABLED through
    // the mobile flow; login still works (never gated).
    const lateApi = createMobileApiClient({
      base, dev: true, fetchImpl: cookieJarFetch() });
    const lateReg = await submitRegistration(lateApi, TERMS_UNKNOWN, {
      email: "mobile_late@example.com", displayName: "Late",
      handle: "mobile_late", password: PASSWORD,
      dateOfBirth: "2000-01-15", termsAccepted: true, locale: "bn",
    });
    assert.equal(lateReg.result, null);
    assert.equal(lateReg.error?.status, 503, JSON.stringify(lateReg.error));
    assert.equal(lateReg.error?.code, "MODULE_DISABLED");
    const relogin = await memberApi.login(
      { email: "mobile_visitor@example.com", password: PASSWORD });
    assert.equal(relogin.accountId, memberLogin.accountId);

    // Revive (no reason needed) and prove the same registration
    // now succeeds — the freeze was real, not a client illusion.
    const revived = await toggleKillSwitch(opsApi, kill,
      { flag: "registration", enabled: true });
    assert.equal(revived.error, null, JSON.stringify(revived.error));
    assert.equal(revived.state.snapshot.flags.registration, true);
    assert.ok(revived.state.snapshot.history.length >= 2);
    const lateReg2 = await submitRegistration(lateApi, TERMS_UNKNOWN, {
      email: "mobile_late@example.com", displayName: "Late",
      handle: "mobile_late", password: PASSWORD,
      dateOfBirth: "2000-01-15", termsAccepted: true, locale: "bn",
    });
    assert.equal(lateReg2.error, null, JSON.stringify(lateReg2.error));
    assert.equal(lateReg2.result.accepted, true);
  } finally {
    await app.close();
  }
});

test("real API: tenant members invite/accept/decline/revoke/role/remove/leave", async () => {
  // Identity repo fixture: invite-by-email resolves only for a
  // verified account and by handle only for an active one
  // (identity resolveAccountIdForInvite), so the invitee's
  // verification is flipped directly — standing in for the
  // mailed-token flow, exactly as the server's Wave 26 test
  // does. The stranger below stays unverified on purpose.
  const identityRepo = new InMemoryIdentityRepository();
  const app = await createWiredApp({ loadModuleCode: false,
    rateLimit: false, identityDeps: { repo: identityRepo } });
  const { port } = await app.start(0);
  const base = `http://127.0.0.1:${port}`;
  try {
    const mk = () => createMobileApiClient({
      base, dev: true, fetchImpl: cookieJarFetch() });
    const ownerApi = mk(); const inviteeApi = mk();
    const strangerApi = mk();
    const declinerApi = mk(); const revokeeApi = mk();
    const logins = {};
    for (const [api, handle] of [
      [ownerApi, "member_owner"], [inviteeApi, "member_invitee"],
      [declinerApi, "member_decliner"], [revokeeApi, "member_revokee"],
    ]) {
      const reg = await submitRegistration(api, TERMS_UNKNOWN, {
        email: `${handle}@example.com`, displayName: handle, handle,
        password: PASSWORD, dateOfBirth: "2000-01-15",
        termsAccepted: true, locale: "bn",
      });
      assert.equal(reg.error, null, JSON.stringify(reg.error));
      logins[handle] = await api.login(
        { email: `${handle}@example.com`, password: PASSWORD });
    }
    const ownerId = logins.member_owner.accountId;
    const inviteeId = logins.member_invitee.accountId;

    // Owner creates + binds the tenant through the mobile model.
    const ownerTenants = await loadTenants(ownerApi, TENANT_UNKNOWN, null);
    const created = await createTenantDraft(ownerApi, ownerTenants, {
      slug: `mobile-members-${Date.now().toString(36)}`, kind: "school",
      displayName: "Mobile Members School", locale: "bn",
    });
    assert.equal(created.error, null, JSON.stringify(created.error));
    const tenantId = created.tenant.id;
    const ownerCache = createTenantCache();
    const ownerSwitched = await switchTenant(
      ownerApi, created.state, ownerCache, tenantId);
    assert.equal(ownerSwitched.confirmed, true,
      JSON.stringify(ownerSwitched.state.error));

    const loadOwner = (state, refresh = false) => loadTenantMembers(
      ownerApi, state, ownerCache,
      { tenantId, currentTenantId: tenantId, myRole: "owner",
        myAccountId: ownerId, refresh });
    let owner = (await loadOwner(MEMBERS_UNKNOWN)).state;
    assert.equal(owner.phase, "ready", JSON.stringify(owner.error));
    assert.deepEqual(owner.members.map((m) => [m.accountId, m.role]),
      [[ownerId, "owner"]]);
    assert.deepEqual(owner.invites, []);

    // Unknown account: server refusal verbatim, nothing changes.
    const unknown = await inviteTenantMember(ownerApi, owner, ownerCache,
      { accountId: "no-such-account", role: "member" });
    assert.equal(unknown.error?.status, 404, JSON.stringify(unknown.error));
    assert.equal(unknown.error?.code, "ACCOUNT_NOT_FOUND");
    assert.deepEqual(unknown.state.invites, []);
    owner = unknown.state;

    // Invite as viewer, then supersede as member: the stale invite
    // is dead, the live one is pending and earns no membership.
    const first = await inviteTenantMember(ownerApi, owner, ownerCache,
      { accountId: inviteeId, role: "viewer" });
    assert.equal(first.error, null, JSON.stringify(first.error));
    assert.equal(first.invite.status, "pending");
    assert.equal(first.state.members.length, 1);
    const second = await inviteTenantMember(ownerApi, first.state, ownerCache,
      { accountId: inviteeId, role: "member" });
    assert.equal(second.error, null, JSON.stringify(second.error));
    assert.notEqual(second.invite.id, first.invite.id);
    assert.deepEqual(second.state.invites.map((i) => i.id), [second.invite.id]);
    owner = second.state;

    const stale = await acceptMyTenantInvite(inviteeApi,
      presentMyInvite(MEMBERS_UNKNOWN, first.invite.id).state);
    assert.equal(stale.error?.code, "INVITE_INVALID",
      JSON.stringify(stale.error));
    assert.equal(stale.state.myInvite.status, "unknown");

    // My-invites list (Wave 26): only the live invite, addressed
    // to the invitee, tenant named by the server; the owner's own
    // list is empty (invites are not addressed to the inviter).
    const myList = await loadMyTenantInvites(inviteeApi, MEMBERS_UNKNOWN);
    assert.equal(myList.error, null, JSON.stringify(myList.error));
    assert.equal(myList.state.myInvites.length, 1);
    assert.equal(myList.state.myInvites[0].id, second.invite.id);
    assert.equal(myList.state.myInvites[0].tenantId, tenantId);
    assert.equal(myList.state.myInvites[0].tenantName,
      "Mobile Members School");
    assert.equal(myList.state.myInvites[0].tenantSlug, created.tenant.slug);
    assert.equal(myList.state.myInvites[0].tenantStatus, "draft");
    assert.equal(myList.state.myInvites[0].role, "member");
    assert.equal(myList.state.myInvites[0].status, "pending");
    const ownerList = await loadMyTenantInvites(ownerApi, MEMBERS_UNKNOWN);
    assert.deepEqual(ownerList.state.myInvites, []);

    // Wrong accepter sees INVITE_NOT_FOUND; the invitee accepts
    // from the list row, which then leaves the list.
    const wrong = await acceptMyTenantInvite(ownerApi,
      presentMyInvite(MEMBERS_UNKNOWN, second.invite.id).state);
    assert.equal(wrong.error?.code, "INVITE_NOT_FOUND");
    const accepted = await acceptMyTenantInvite(inviteeApi,
      myList.state, myList.state.myInvites[0].id);
    assert.equal(accepted.error, null, JSON.stringify(accepted.error));
    assert.deepEqual(accepted.result,
      { accountId: inviteeId, role: "member", tenantId });
    assert.deepEqual(accepted.state.myInvites, []);

    // Invitee binds context (me-confirmed), then the member list
    // honestly refuses a plain member: model forbidden + raw 403.
    let inviteeTenants = await loadTenants(inviteeApi, TENANT_UNKNOWN, null);
    assert.equal(inviteeTenants.tenants
      .find((t) => t.id === tenantId)?.role, "member");
    const inviteeCache = createTenantCache();
    const inviteeSwitched = await switchTenant(
      inviteeApi, inviteeTenants, inviteeCache, tenantId);
    assert.equal(inviteeSwitched.confirmed, true,
      JSON.stringify(inviteeSwitched.state.error));
    const loadInvitee = (state, myRole, refresh = false) =>
      loadTenantMembers(inviteeApi, state, inviteeCache,
        { tenantId, currentTenantId: tenantId, myRole,
          myAccountId: inviteeId, refresh });
    const forbidden = await loadInvitee(MEMBERS_UNKNOWN, "member");
    assert.equal(forbidden.state.phase, "forbidden");
    assert.equal(forbidden.error?.status, 403);
    assert.equal(forbidden.error?.code, "PERMISSION_DENIED");
    assert.equal(forbidden.state.members, null);
    await assert.rejects(inviteeApi.tenantMembers(tenantId),
      (err) => err.status === 403 && err.code === "PERMISSION_DENIED");

    // Decline path: decliner declines; owner re-read sees it gone.
    const toDecliner = await inviteTenantMember(ownerApi, owner, ownerCache,
      { accountId: logins.member_decliner.accountId, role: "member" });
    assert.equal(toDecliner.error, null, JSON.stringify(toDecliner.error));
    owner = toDecliner.state;
    const declinerList = await loadMyTenantInvites(
      declinerApi, MEMBERS_UNKNOWN);
    assert.deepEqual(declinerList.state.myInvites.map((i) => i.id),
      [toDecliner.invite.id]);
    const declined = await declineMyTenantInvite(declinerApi,
      declinerList.state, declinerList.state.myInvites[0].id);
    assert.equal(declined.error, null, JSON.stringify(declined.error));
    assert.equal(declined.state.myInvite.status, "declined");
    assert.deepEqual(declined.state.myInvites, []);
    assert.deepEqual((await loadMyTenantInvites(
      declinerApi, MEMBERS_UNKNOWN)).state.myInvites, []);
    owner = (await loadOwner(owner, true)).state;
    assert.ok(!owner.invites.some((i) => i.id === toDecliner.invite.id));
    assert.equal(owner.members.length, 2);

    // Revoke path: revoked invite cannot be accepted afterwards.
    const toRevokee = await inviteTenantMember(ownerApi, owner, ownerCache,
      { accountId: logins.member_revokee.accountId, role: "viewer" });
    assert.equal(toRevokee.error, null, JSON.stringify(toRevokee.error));
    const revoked = await revokeTenantInvite(
      ownerApi, toRevokee.state, ownerCache, toRevokee.invite.id);
    assert.equal(revoked.error, null, JSON.stringify(revoked.error));
    assert.deepEqual(revoked.state.invites, []);
    owner = revoked.state;
    assert.deepEqual((await loadMyTenantInvites(
      revokeeApi, MEMBERS_UNKNOWN)).state.myInvites, []);
    const deadAccept = await acceptMyTenantInvite(revokeeApi,
      presentMyInvite(MEMBERS_UNKNOWN, toRevokee.invite.id).state);
    assert.equal(deadAccept.error?.code, "INVITE_INVALID");

    // Role change member -> manager: invitee can now read the list
    // (read-only), but inviting is still refused by the server.
    const promoted = await changeTenantMemberRole(
      ownerApi, owner, ownerCache, inviteeId, "manager");
    assert.equal(promoted.error, null, JSON.stringify(promoted.error));
    assert.equal(promoted.state.members
      .find((m) => m.accountId === inviteeId).role, "manager");
    owner = promoted.state;
    const managerView = await loadInvitee(MEMBERS_UNKNOWN, "manager", true);
    assert.equal(managerView.state.phase, "ready",
      JSON.stringify(managerView.error));
    assert.equal(managerView.state.members.length, 2);
    assert.equal(managerView.state.invites, null); // manage-only, not fake
    const managerInvite = await inviteTenantMember(
      inviteeApi, managerView.state, inviteeCache,
      { accountId: logins.member_decliner.accountId, role: "viewer" });
    assert.equal(managerInvite.error?.status, 403,
      JSON.stringify(managerInvite.error));
    assert.equal(managerInvite.error?.code, "PERMISSION_DENIED");
    assert.deepEqual(managerInvite.state.members, managerView.state.members);

    // Demote back; duplicate invite refused; owner removes invitee
    // and the invitee's bound context is unbound server-side.
    const demoted = await changeTenantMemberRole(
      ownerApi, owner, ownerCache, inviteeId, "member");
    assert.equal(demoted.error, null, JSON.stringify(demoted.error));
    owner = demoted.state;
    const dupe = await inviteTenantMember(ownerApi, owner, ownerCache,
      { accountId: inviteeId, role: "member" });
    assert.equal(dupe.error?.code, "MEMBER_DUPLICATE",
      JSON.stringify(dupe.error));
    owner = dupe.state;
    const removed = await removeTenantMember(
      ownerApi, owner, ownerCache, inviteeId);
    assert.equal(removed.error, null, JSON.stringify(removed.error));
    assert.deepEqual(removed.state.members.map((m) => m.accountId), [ownerId]);
    owner = removed.state;
    assert.equal((await inviteeApi.me()).tenantId, null);
    inviteeTenants = await loadTenants(inviteeApi, TENANT_UNKNOWN, null);
    assert.ok(!inviteeTenants.tenants.some((t) => t.id === tenantId));

    // Re-invite, accept, switch, then self-leave through the model:
    // cache dropped, context unbound, membership gone.
    const reinvited = await inviteTenantMember(ownerApi, owner, ownerCache,
      { accountId: inviteeId, role: "member" });
    assert.equal(reinvited.error, null, JSON.stringify(reinvited.error));
    owner = reinvited.state;
    const reinviteList = await loadMyTenantInvites(
      inviteeApi, MEMBERS_UNKNOWN);
    assert.deepEqual(reinviteList.state.myInvites.map((i) => i.id),
      [reinvited.invite.id]);
    const reaccepted = await acceptMyTenantInvite(inviteeApi,
      reinviteList.state, reinviteList.state.myInvites[0].id);
    assert.equal(reaccepted.error, null, JSON.stringify(reaccepted.error));
    inviteeTenants = await loadTenants(inviteeApi, TENANT_UNKNOWN, null);
    const reswitched = await switchTenant(
      inviteeApi, inviteeTenants, inviteeCache, tenantId);
    assert.equal(reswitched.confirmed, true,
      JSON.stringify(reswitched.state.error));
    inviteeCache.set(tenantId, "notifications",
      { status: "ready", items: [{ id: "stale" }] });
    const left = await removeTenantMember(inviteeApi,
      { ...MEMBERS_UNKNOWN, phase: "forbidden", tenantId,
        myAccountId: inviteeId, myRole: "member" },
      inviteeCache, inviteeId);
    assert.equal(left.error, null, JSON.stringify(left.error));
    assert.equal(left.left, true);
    assert.equal(left.state.phase, "left");
    assert.equal(inviteeCache.size, 0);
    assert.equal((await inviteeApi.me()).tenantId, null);

    // Last owner cannot leave/remove themself: refusal verbatim.
    owner = (await loadOwner(owner, true)).state;
    assert.deepEqual(owner.members.map((m) => m.accountId), [ownerId]);
    const lastOwner = await removeTenantMember(
      ownerApi, owner, ownerCache, ownerId);
    assert.equal(lastOwner.error?.code, "LAST_OWNER",
      JSON.stringify(lastOwner.error));
    assert.equal(lastOwner.left, false);
    assert.deepEqual(lastOwner.state.members, owner.members);
  } finally {
    await app.close();
  }
});

test("real API: invite by email/handle uniform + notification->my-invites path", async () => {
  // Identity repo fixture: invite-by-email resolves only for a
  // verified account and by handle only for an active one
  // (identity resolveAccountIdForInvite), so the invitee's
  // verification is flipped directly — standing in for the
  // mailed-token flow, exactly as the server's Wave 26 test
  // does. The stranger below stays unverified on purpose.
  const identityRepo = new InMemoryIdentityRepository();
  const app = await createWiredApp({ loadModuleCode: false,
    rateLimit: false, identityDeps: { repo: identityRepo } });
  const { port } = await app.start(0);
  const base = `http://127.0.0.1:${port}`;
  try {
    const mk = () => createMobileApiClient({
      base, dev: true, fetchImpl: cookieJarFetch() });
    const ownerApi = mk(); const inviteeApi = mk();
    const strangerApi = mk();
    const logins = {};
    for (const [api, handle] of [
      [ownerApi, "ident_owner"], [inviteeApi, "ident_invitee"],
      [strangerApi, "ident_stranger"],
    ]) {
      const reg = await submitRegistration(api, TERMS_UNKNOWN, {
        email: `${handle}@example.com`, displayName: handle, handle,
        password: PASSWORD, dateOfBirth: "2000-01-15",
        termsAccepted: true, locale: "bn",
      });
      assert.equal(reg.error, null, JSON.stringify(reg.error));
      logins[handle] = await api.login(
        { email: `${handle}@example.com`, password: PASSWORD });
    }
    const ownerId = logins.ident_owner.accountId;
    const inviteeId = logins.ident_invitee.accountId;
    const inviteeAccount = await identityRepo
      .findAccountByEmail("ident_invitee@example.com");
    inviteeAccount.emailVerified = true;
    inviteeAccount.status = "active";
    await identityRepo.updateAccount(inviteeAccount);

    const ownerTenants = await loadTenants(ownerApi, TENANT_UNKNOWN, null);
    const created = await createTenantDraft(ownerApi, ownerTenants, {
      slug: `mobile-ident-${Date.now().toString(36)}`, kind: "school",
      displayName: "Mobile Ident School", locale: "bn",
    });
    assert.equal(created.error, null, JSON.stringify(created.error));
    const tenantId = created.tenant.id;
    const ownerCache = createTenantCache();
    assert.equal((await switchTenant(
      ownerApi, created.state, ownerCache, tenantId)).confirmed, true);
    const loadOwner = (state, refresh = false) => loadTenantMembers(
      ownerApi, state, ownerCache,
      { tenantId, currentTenantId: tenantId, myRole: "owner",
        myAccountId: ownerId, refresh });
    let owner = (await loadOwner(MEMBERS_UNKNOWN)).state;
    assert.deepEqual(owner.invites, []);

    // Uniform answer for every target kind: existing account by
    // email, same account by @handle (supersedes), an existing
    // member (the owner), and a nonexistent identifier. The
    // model outcome is byte-identical; no existence is claimed.
    const outcomes = [];
    for (const identifier of [
      "ident_invitee@example.com", "@ident_invitee",
      "ident_owner@example.com", "nobody-here@example.com",
      "@no_such_handle",
      // Unverified/inactive account: same uniform answer, and
      // (asserted below) no invite actually reaches it.
      "ident_stranger@example.com", "@ident_stranger",
    ]) {
      const sent = await inviteTenantMemberByIdentifier(
        ownerApi, owner, ownerCache, { identifier, role: "member" });
      assert.equal(sent.error, null,
        `${identifier}: ${JSON.stringify(sent.error)}`);
      outcomes.push([sent.result, sent.invite, sent.member,
        sent.state.notice]);
      assert.deepEqual(sent.state.invites, []); // no row invented
      assert.equal(sent.state.invitesStale, true);
      assert.equal(sent.state.members.length, 1); // nobody joined
      owner = sent.state;
    }
    assert.ok(outcomes.every((o) => JSON.stringify(o)
      === JSON.stringify(outcomes[0])));
    assert.deepEqual(outcomes[0][0], { inviteSent: true });

    // Server truth on re-read (SEC-37 shape): every identifier
    // attempt leaves exactly one anonymized row carrying only the
    // typed identifier — deliverable, already-member, unverified
    // and nonexistent targets are indistinguishable in the list,
    // and no row carries an accountId. 7 attempts, 7 distinct
    // labels, 7 rows with identical key sets.
    owner = (await loadOwner(owner, true)).state;
    assert.equal(owner.invitesStale, false);
    assert.equal(owner.invites.length, 7);
    assert.deepEqual(owner.invites.map((i) => i.identifier).sort(), [
      "@ident_invitee", "@ident_stranger", "@no_such_handle",
      "ident_invitee@example.com", "ident_owner@example.com",
      "ident_stranger@example.com", "nobody-here@example.com",
    ]);
    for (const row of owner.invites) {
      assert.equal(row.source, "identifier");
      assert.equal(row.accountId, null);
      assert.equal(row.anonymized, true);
      assert.equal(row.status, "pending");
      assert.deepEqual(Object.keys(row).sort(),
        Object.keys(owner.invites[0]).sort());
    }
    assert.equal(owner.members.length, 1);

    assert.deepEqual((await loadMyTenantInvites(
      strangerApi, MEMBERS_UNKNOWN)).state.myInvites, []);

    // Notification -> my-invites path as the invitee: no tenant
    // context, yet the own inbox carries the tenant_invite item
    // (in-app only) and tapping it routes to my-invites.
    assert.equal((await inviteeApi.me()).tenantId, null);
    const ownInbox = await loadNotifications(
      inviteeApi, createTenantCache(), null);
    assert.equal(ownInbox.status, "ready");
    assert.equal(ownInbox.items.length, 1);
    assert.equal(ownInbox.items[0].templateId, "tenant_invite");
    assert.match(ownInbox.items[0].subject, /Mobile Ident School/);
    assert.equal(ownInbox.unreadCount, 1);
    // The unverified stranger got no notification either.
    assert.deepEqual((await loadNotifications(
      strangerApi, createTenantCache(), null)).items, []);
    const inbox = notificationsScreen({ locale: "bn",
      session: { status: "signedIn", accountId: inviteeId },
      tenantId: null, result: ownInbox });
    assert.equal(inbox.state, "ready");
    assert.deepEqual(inbox.items[0].actionRoute,
      { name: "my-invites", params: {} });
    assert.deepEqual(inbox.myInvitesAction.route,
      { name: "my-invites", params: {} });
    const { screen, redirectedFrom } = screenForRoute(
      inbox.myInvitesAction.route,
      { locale: "bn",
        session: { status: "signedIn", accountId: inviteeId },
        membersState: MEMBERS_UNKNOWN });
    assert.equal(redirectedFrom, null);
    assert.equal(screen.focusSection, "my-invites");
    assert.equal(screen.myInvite.emptyLabel, null); // not yet loaded

    const myList = await loadMyTenantInvites(inviteeApi, MEMBERS_UNKNOWN);
    assert.equal(myList.error, null, JSON.stringify(myList.error));
    assert.equal(myList.state.myInvites.length, 1);
    // The deliverable row is the email-addressed one; the owner
    // list itself never said so (SEC-37) — only the invitee's own
    // list names the tenant.
    assert.equal(myList.state.myInvites[0].id, owner.invites.find(
      (i) => i.identifier === "ident_invitee@example.com").id);
    assert.equal(myList.state.myInvites[0].tenantName,
      "Mobile Ident School");
    const accepted = await acceptMyTenantInvite(inviteeApi,
      myList.state, myList.state.myInvites[0].id);
    assert.equal(accepted.error, null, JSON.stringify(accepted.error));
    assert.deepEqual(accepted.result,
      { accountId: inviteeId, role: "member", tenantId });
    assert.deepEqual(accepted.state.myInvites, []);
    // Marking the invite notification read works tenant-less too.
    const read = await inviteeApi.notificationsMarkRead(
      ownInbox.items[0].notificationId);
    assert.equal(read.unreadCount, 0);

    // Actor-side refusal is NOT uniform-hidden: a plain member
    // inviting by identifier gets the server's 403 verbatim.
    const inviteeTenants = await loadTenants(
      inviteeApi, TENANT_UNKNOWN, null);
    const inviteeCache = createTenantCache();
    assert.equal((await switchTenant(inviteeApi, inviteeTenants,
      inviteeCache, tenantId)).confirmed, true);
    const refused = await inviteTenantMemberByIdentifier(inviteeApi,
      { ...MEMBERS_UNKNOWN, phase: "forbidden", tenantId,
        myAccountId: inviteeId, myRole: "member" },
      inviteeCache,
      { identifier: "ident_owner@example.com", role: "viewer" });
    assert.equal(refused.error?.status, 403,
      JSON.stringify(refused.error));
    assert.equal(refused.error?.code, "PERMISSION_DENIED");
    assert.equal(refused.state.notice, null);
  } finally {
    await app.close();
  }
});

test("real API: ops summary behind platform gate (readiness + module state)", async () => {
  const app = await createWiredApp({ loadModuleCode: false, rateLimit: false });
  const { port } = await app.start(0);
  const base = `http://127.0.0.1:${port}`;
  try {
    const opsApi = createMobileApiClient({
      base, dev: true, fetchImpl: cookieJarFetch() });
    const memberApi = createMobileApiClient({
      base, dev: true, fetchImpl: cookieJarFetch() });
    for (const [api, handle] of [[opsApi, "sum_person"],
        [memberApi, "sum_visitor"]]) {
      const reg = await submitRegistration(api, TERMS_UNKNOWN, {
        email: `${handle}@example.com`, displayName: handle, handle,
        password: PASSWORD, dateOfBirth: "2000-01-15",
        termsAccepted: true, locale: "bn",
      });
      assert.equal(reg.error, null, JSON.stringify(reg.error));
    }
    const opsLogin = await opsApi.login(
      { email: "sum_person@example.com", password: PASSWORD });
    await memberApi.login(
      { email: "sum_visitor@example.com", password: PASSWORD });
    // Host-bootstrap fixture, as in the Wave 24 ops test: platform
    // super-admin is granted by the host only, never over HTTP.
    app.services.rbac.bootstrapPlatformSuperAdmin(opsLogin.accountId,
      { by: "host", reason: "wave28 mobile ops summary e2e" });

    // Member: model gate forbids and shows nothing; even a raw
    // client read gets only the public shape from the server
    // (SEC-19) — pass/fail flags and counts, no detail, no names.
    const memberSummary = await loadOpsSummary(
      memberApi, OPS_SUMMARY_UNKNOWN);
    assert.equal(memberSummary.state.phase, "forbidden");
    assert.equal(memberSummary.state.readiness, null);
    assert.equal(memberSummary.state.modules, null);
    const publicReady = await memberApi.opsReadiness();
    assert.equal(publicReady.detailLevel, "public");
    assert.ok(publicReady.checks.every(
      (c) => Object.keys(c.detail).length === 0));
    const publicModules = await memberApi.modules();
    assert.equal(publicModules.summary.detailLevel, "public");
    assert.equal(publicModules.summary.wiredNames, null);
    assert.equal(publicModules.total, 49);

    // Ops: full detail. This in-memory boot is honestly NOT ready
    // (persistence gate fails; placeholder terms too) — the model
    // must say so and name the failing gates, never green-wash.
    const loaded = await loadOpsSummary(opsApi, OPS_SUMMARY_UNKNOWN);
    assert.equal(loaded.state.phase, "ready",
      JSON.stringify(loaded.state.error));
    assert.equal(loaded.state.readiness.detailLevel, "ops");
    assert.equal(loaded.state.readiness.ready, false);
    const counts = opsSummaryCounts(loaded.state);
    assert.ok(counts.failedChecks.includes("persistence"),
      JSON.stringify(counts.failedChecks));
    assert.equal(counts.checksOk + counts.failedChecks.length,
      counts.checksTotal);
    assert.equal(counts.modules.reportedTotal, 49);
    assert.equal(counts.modules.catalogTotal, 49);
    assert.equal(counts.modules.wired.length
      + counts.modules.notWired.length
      + counts.modules.loadFailed.length
      + counts.modules.notReported.length, 49);
    assert.deepEqual(counts.modules.unknownNames, []);
    assert.ok(counts.modules.wired.includes("identity"));
    assert.ok(counts.modules.wired.includes("tenant"));
    assert.equal(loaded.state.modules.summary.detailLevel, "ops");
    assert.ok(loaded.state.modules.summary.wiredNames.includes("identity"));
    assert.equal(loaded.state.modules.summary.discovered, 49);

    const screen = opsSummaryScreen({ locale: "bn",
      session: { status: "signedIn", accountId: opsLogin.accountId },
      opsSummaryState: loaded.state });
    assert.equal(screen.header.toggle.id, "language-toggle");
    assert.equal(screen.readiness.ready, false);
    assert.match(screen.readiness.readyLabel, /প্রস্তুত নয়/);
    assert.ok(screen.readiness.failedChecks.includes("persistence"));
  } finally {
    await app.close();
  }
});

test("real API: POST-only kill-switch (search/reputation/miniapps) behind platform gate", async () => {
  const app = await createWiredApp({ loadModuleCode: false, rateLimit: false });
  const { port } = await app.start(0);
  const base = `http://127.0.0.1:${port}`;
  try {
    const opsApi = createMobileApiClient({
      base, dev: true, fetchImpl: cookieJarFetch() });
    const memberApi = createMobileApiClient({
      base, dev: true, fetchImpl: cookieJarFetch() });
    for (const [api, handle] of [[opsApi, "postonly_person"],
        [memberApi, "postonly_visitor"]]) {
      const reg = await submitRegistration(api, TERMS_UNKNOWN, {
        email: `${handle}@example.com`, displayName: handle, handle,
        password: PASSWORD, dateOfBirth: "2000-01-15",
        termsAccepted: true, locale: "bn",
      });
      assert.equal(reg.error, null, JSON.stringify(reg.error));
    }
    const opsLogin = await opsApi.login(
      { email: "postonly_person@example.com", password: PASSWORD });
    await memberApi.login(
      { email: "postonly_visitor@example.com", password: PASSWORD });
    app.services.rbac.bootstrapPlatformSuperAdmin(opsLogin.accountId,
      { by: "host", reason: "wave29 mobile post-only kill-switch e2e" });

    // Member: model gate forbids; raw state reads 403 on the server.
    const memberLoad = await loadPostOnlyKillSwitch(
      memberApi, POST_ONLY_KILL_SWITCH_UNKNOWN);
    assert.equal(memberLoad.state.phase, "forbidden");
    assert.equal(memberLoad.state.systems.search, null);
    for (const id of ["search", "reputation", "miniapps"]) {
      await assert.rejects(memberApi.postOnlyKillSwitchState(id),
        (err) => err.status === 403, id);
    }

    // Ops load: search/reputation report direct state; miniapps
    // has no platform event in the audit log yet, so its state
    // is honestly unknown — never assumed enabled.
    let loaded = await loadPostOnlyKillSwitch(
      opsApi, POST_ONLY_KILL_SWITCH_UNKNOWN);
    assert.equal(loaded.state.phase, "ready",
      JSON.stringify(loaded.state.error));
    assert.equal(loaded.state.systems.search.enabled, true);
    assert.equal(loaded.state.systems.search.source, "stats");
    assert.deepEqual(loaded.state.systems.search.killedTenants, []);
    assert.equal(loaded.state.systems.reputation.enabled, true);
    assert.equal(loaded.state.systems.reputation.killReason, null);
    assert.equal(loaded.state.systems.miniapps.enabled, null);
    assert.equal(loaded.state.systems.miniapps.lastEvent, null);
    assert.deepEqual(postOnlyKillSwitchCounts(loaded.state), {
      catalogTotal: 3, loaded: 3, enabled: 2, disabled: 0,
      unknown: 1, failed: 0 });
    let state = loaded.state;

    // Search: POST-only toggle (no reason recorded server-side),
    // re-read stats prove it; then revive.
    let toggled = await togglePostOnlyKillSwitch(opsApi, state,
      { systemId: "search", enabled: false });
    assert.equal(toggled.error, null, JSON.stringify(toggled.error));
    assert.equal(toggled.state.systems.search.enabled, false);
    state = toggled.state;
    toggled = await togglePostOnlyKillSwitch(opsApi, state,
      { systemId: "search", enabled: true });
    assert.equal(toggled.error, null, JSON.stringify(toggled.error));
    assert.equal(toggled.state.systems.search.enabled, true);
    state = toggled.state;

    // Reputation: disabling without a reason refused locally;
    // with one, status re-read carries the server killReason.
    const noReason = await togglePostOnlyKillSwitch(opsApi, state,
      { systemId: "reputation", enabled: false });
    assert.equal(noReason.error.code, "err.killSwitchReason");
    toggled = await togglePostOnlyKillSwitch(opsApi, state,
      { systemId: "reputation", enabled: false,
        reason: "wave29 e2e incident" });
    assert.equal(toggled.error, null, JSON.stringify(toggled.error));
    assert.equal(toggled.state.systems.reputation.enabled, false);
    assert.equal(toggled.state.systems.reputation.killReason.reason,
      "wave29 e2e incident");
    assert.equal(toggled.state.systems.reputation.killReason.by,
      opsLogin.accountId);
    state = toggled.state;
    toggled = await togglePostOnlyKillSwitch(opsApi, state,
      { systemId: "reputation", enabled: true });
    assert.equal(toggled.error, null, JSON.stringify(toggled.error));
    assert.equal(toggled.state.systems.reputation.killReason, null);
    state = toggled.state;

    // Miniapps from unknown: explicit kill with reason; the
    // audit re-read's last platform event is the proof. Revive
    // likewise (reason always required server-side).
    toggled = await togglePostOnlyKillSwitch(opsApi, state,
      { systemId: "miniapps", enabled: false,
        reason: "wave29 e2e incident" });
    assert.equal(toggled.error, null, JSON.stringify(toggled.error));
    assert.equal(toggled.state.systems.miniapps.enabled, false);
    assert.equal(toggled.state.systems.miniapps.lastEvent.action,
      "platform.killed");
    assert.equal(toggled.state.systems.miniapps.lastEvent.actorId,
      opsLogin.accountId);
    state = toggled.state;
    toggled = await togglePostOnlyKillSwitch(opsApi, state,
      { systemId: "miniapps", enabled: true, reason: "wave29 e2e fixed" });
    assert.equal(toggled.error, null, JSON.stringify(toggled.error));
    assert.equal(toggled.state.systems.miniapps.enabled, true);
    assert.equal(toggled.state.systems.miniapps.lastEvent.action,
      "platform.revived");
    state = toggled.state;

    const screen = postOnlyKillSwitchScreen({ locale: "bn",
      session: { status: "signedIn", accountId: opsLogin.accountId },
      postOnlyKillSwitchState: state });
    assert.equal(screen.header.toggle.id, "language-toggle");
    assert.equal(screen.counts.enabled, 3);
    assert.equal(screen.counts.unknown, 0);
    assert.ok(screen.systems.every((s) => s.enabled === true));
  } finally {
    await app.close();
  }
});

test("real API: ops tenant actions (activate/suspend/reactivate) behind platform gate", async () => {
  const app = await createWiredApp({ loadModuleCode: false, rateLimit: false });
  const { port } = await app.start(0);
  const base = `http://127.0.0.1:${port}`;
  try {
    const opsApi = createMobileApiClient({
      base, dev: true, fetchImpl: cookieJarFetch() });
    const memberApi = createMobileApiClient({
      base, dev: true, fetchImpl: cookieJarFetch() });
    for (const [api, handle] of [[opsApi, "opsten_person"],
        [memberApi, "opsten_visitor"]]) {
      const reg = await submitRegistration(api, TERMS_UNKNOWN, {
        email: `${handle}@example.com`, displayName: handle, handle,
        password: PASSWORD, dateOfBirth: "2000-01-15",
        termsAccepted: true, locale: "bn",
      });
      assert.equal(reg.error, null, JSON.stringify(reg.error));
    }
    const opsLogin = await opsApi.login(
      { email: "opsten_person@example.com", password: PASSWORD });
    await memberApi.login(
      { email: "opsten_visitor@example.com", password: PASSWORD });
    app.services.rbac.bootstrapPlatformSuperAdmin(opsLogin.accountId,
      { by: "host", reason: "wave30 mobile ops tenants e2e" });

    // Member creates a tenant and submits it for review (mobile
    // client); it is pending_review, never shown active.
    const draft = await memberApi.createTenant({
      slug: `opsten-${Date.now().toString(36)}`, kind: "school",
      displayName: "Ops Tenant School", locale: "bn" });
    assert.equal(draft.status, "draft");
    const submitted = await memberApi.submitTenantReview(draft.id);
    assert.equal(submitted.status, "pending_review");

    // Member: model gate forbids; the raw platform writes are the
    // server's own 403 PERMISSION_DENIED (checked before the
    // tenant loads, so existence cannot be probed either).
    const memberLoad = await loadOpsTenants(memberApi, OPS_TENANTS_UNKNOWN);
    assert.equal(memberLoad.state.phase, "forbidden");
    assert.equal(memberLoad.state.tenants, null);
    await assert.rejects(memberApi.activateTenant(draft.id),
      (err) => err.status === 403 && err.code === "PERMISSION_DENIED");
    await assert.rejects(memberApi.setTenantSuspension(draft.id, true),
      (err) => err.status === 403 && err.code === "PERMISSION_DENIED");
    await assert.rejects(memberApi.activateTenant("no-such-tenant"),
      (err) => err.status === 403 && err.code === "PERMISSION_DENIED");

    // Ops load: the member's tenant is NOT in the ops own list —
    // there is no platform list endpoint and none is faked.
    let loaded = await loadOpsTenants(opsApi, OPS_TENANTS_UNKNOWN);
    assert.equal(loaded.state.phase, "ready",
      JSON.stringify(loaded.state.error));
    assert.ok(loaded.state.platformPermissions
      .includes("platform.tenant.review"));
    assert.ok(loaded.state.platformPermissions
      .includes("platform.tenant.suspend"));
    assert.ok(!loaded.state.tenants.some((t) => t.id === draft.id));
    let state = loaded.state;

    // Illegal/unknown moves by exact id: server refusals verbatim,
    // rows standing, nothing flipped locally.
    let refused = await performOpsTenantAction(opsApi, state,
      { tenantId: "no-such-tenant", action: "activate" });
    assert.equal(refused.error.code, "TENANT_NOT_FOUND");
    assert.ok(refused.error.messageEn && refused.error.messageBn);
    state = refused.state;

    // Activate the foreign tenant by exact id; re-read own list
    // still lacks it, so the notice says the result stands on the
    // server answer. Member re-read proves active server-side.
    let done = await performOpsTenantAction(opsApi, state,
      { tenantId: draft.id, action: "activate" });
    assert.equal(done.error, null, JSON.stringify(done.error));
    assert.equal(done.result.status, "active");
    assert.equal(done.state.notice, "opsTenants.doneForeignNotice");
    state = done.state;
    let memberTenants = await memberApi.myTenants();
    assert.equal(memberTenants.tenants.find((t) => t.id === draft.id)
      .status, "active");

    // Re-activating an active tenant is the server's refusal.
    refused = await performOpsTenantAction(opsApi, state,
      { tenantId: draft.id, action: "activate" });
    assert.equal(refused.error.code, "INVALID_TRANSITION");
    state = refused.state;

    // Suspend (explicit true), then reactivate (explicit false)
    // restores the suspended-from status: active.
    done = await performOpsTenantAction(opsApi, state,
      { tenantId: draft.id, action: "suspend" });
    assert.equal(done.error, null, JSON.stringify(done.error));
    assert.equal(done.result.status, "suspended");
    state = done.state;
    memberTenants = await memberApi.myTenants();
    assert.equal(memberTenants.tenants.find((t) => t.id === draft.id)
      .status, "suspended");
    // Suspending an already-suspended tenant is refused verbatim.
    refused = await performOpsTenantAction(opsApi, state,
      { tenantId: draft.id, action: "suspend" });
    assert.equal(refused.error.code, "INVALID_TRANSITION");
    state = refused.state;
    done = await performOpsTenantAction(opsApi, state,
      { tenantId: draft.id, action: "reactivate" });
    assert.equal(done.error, null, JSON.stringify(done.error));
    assert.equal(done.result.status, "active");
    state = done.state;

    // Own-tenant path: ops creates + submits its own tenant; the
    // row appears in the own list and the re-read confirms it.
    const ownDraft = await opsApi.createTenant({
      slug: `opsten-own-${Date.now().toString(36)}`, kind: "college",
      displayName: "Ops Own College", locale: "bn" });
    await opsApi.submitTenantReview(ownDraft.id);
    loaded = await loadOpsTenants(opsApi, state);
    state = loaded.state;
    assert.equal(opsTenantsCounts(state).byStatus.pending_review, 1);
    done = await performOpsTenantAction(opsApi, state,
      { tenantId: ownDraft.id, action: "activate" });
    assert.equal(done.error, null, JSON.stringify(done.error));
    assert.equal(done.state.notice, "opsTenants.doneNotice");
    assert.equal(done.state.tenants.find((t) => t.id === ownDraft.id)
      .status, "active");
    state = done.state;

    const screen = opsTenantsScreen({ locale: "bn",
      session: { status: "signedIn", accountId: opsLogin.accountId },
      opsTenantsState: state });
    assert.equal(screen.header.toggle.id, "language-toggle");
    assert.equal(screen.counts.ownTotal, 1);
    assert.deepEqual(screen.tenants[0].actions.map((a) => a.id),
      ["suspend"]);
    assert.equal(screen.lastResult.status, "active");
    assert.ok(screen.noPlatformListLabel.length > 0);
  } finally {
    await app.close();
  }
});

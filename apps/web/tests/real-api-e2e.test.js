/** Wave 23 Dev4: permanent real-API E2E for the web client — no fake
 * fetch. Boots the real wired API (apps/api createWiredApp, in-memory
 * stores, rate limiting off, injected clock) on an ephemeral port and
 * drives it through the web app's own api.js client with a cookie jar
 * standing in for the browser (session/CSRF/device cookies are
 * httpOnly in a real browser; here the jar plays that role and the
 * client still never reads the session token). Renders use the real
 * server answers, so UI state and API state are proven together.
 *
 * Proven here (Wave 22 left these unproven end to end):
 *  1. Stale step-up: login stamps step-up; after the server window
 *     (injected clock +6m) destination registration is refused with
 *     STEP_UP_REQUIRED, the wallet page shows the step-up prompt,
 *     step-up succeeds and retrying the held registration creates a
 *     pending_verification destination.
 *  2. Ops verify success: a platform operator (host-bootstrapped
 *     super-admin, the only way platform powers are granted) sees
 *     another account's pending destination with verify controls,
 *     verifies it, and the owner then reads it back verified. The
 *     owner cannot verify their own (403, no controls rendered).
 *  3. MFA login challenge (SEC-35, landed mid-wave; adapted to the
 *     server's real response, not a report): password alone answers
 *     {mfaRequired, challengeToken, challengeExpiresAt, methods} with
 *     no session; a wrong factor is AUTH_INVALID; TOTP and a backup
 *     code each complete the login on fresh challenges. The
 *     second-step form renders without the token in HTML.
 *  4. Terms: registration refuses missing consent and a version the
 *     server does not accept; GET terms/terms-me report the current
 *     placeholder version and the recorded acceptance; the accept
 *     action is recorded server-side and re-read. Wave 24: the web
 *     client carries no version literal — makeUser reads the version
 *     from GET /identity/terms exactly like the registration screen.
 *  5. Kill-switch admin (Wave 24/25): a member without platform
 *     permission is refused by the server and offered no control; a
 *     host-bootstrapped super-admin reads all fifteen snapshot
 *     modules, freezes identity registration with a reason (new
 *     registration then really refused), a reason-less disable is
 *     refused, infra `value`-field and growth `enabled`-field
 *     toggles flip and restore, and re-enabling restores registration.
 *  6. Tenant members (Wave 25): invite is pending-only, only the
 *     invited account accepts/declines, revoke kills an invite,
 *     role change + above-rank/self/last-owner refusals are the
 *     server's own codes, a manager reads members but cannot manage,
 *     and removal really removes. Wave 26: GET /tenants/my-invites
 *     lists exactly the caller's pending invites (tenant name/slug/
 *     status/role), rendered with accept/decline; accept, decline
 *     and revoke each remove the invite from that list. Wave 27:
 *     invite by email/handle — uniform { inviteSent: true } for a
 *     pending-verification account, a nonexistent address and (after
 *     host activation, mail not being configured here) the real
 *     account, whose my-invites then holds the invite to accept.
 *  7. Terms admin (Wave 26): member refused list + register;
 *     super-admin lists the placeholder v1, a hash mismatch is
 *     refused (TERMS_CONTENT_REJECTED, nothing registered),
 *     registering v2 with verified content then making it
 *     effective really changes GET /identity/terms.
 *  8. Ops dashboard (Wave 28): a member's readiness answer carries
 *     ok-flags only (no detail) and the page shows none of it; a
 *     super-admin reads the real failing checks (in-memory
 *     persistence, placeholder terms) and module summary, rendered
 *     with the server's own numbers. Invite list (SEC-37): the
 *     owner list renders in whatever shape the server returns —
 *     anonymous rows never print the invitee accountId — and the
 *     rendered revoke handle really revokes.
 *  9. Ops tenants (Wave 29): no platform-wide tenant list exists —
 *     a non-member operator's GET /tenants is empty while another
 *     account's tenant exists, and the page says so. Owner cannot
 *     activate/suspend (403 PERMISSION_DENIED); the operator
 *     activates by id after submit-review, suspends (owner context
 *     then refused TENANT_SUSPENDED), reactivates back to active,
 *     and illegal/unknown moves answer INVALID_TRANSITION /
 *     TENANT_NOT_FOUND verbatim.
 * 10. POST-only kill-switches (Wave 30): search/reputation/
 *     miniapps have no snapshot GET — a member is refused every
 *     audit-gated state read and toggle; a super-admin reads
 *     search stats + reputation status directly and miniapps as
 *     honestly unknown (no platform audit event yet), toggles
 *     each under the server's own reason rule (search none,
 *     reputation disable, miniapps always — reason-less attempts
 *     refused by the server itself), proves each change by
 *     re-reading the state surface, and restores all three. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { createWiredApp } from "../../api/src/server/wiring.js";
import { createApiClient } from "../src/api.js";
import { escapeHtml, renderApp } from "../src/app.js";
import { t } from "../src/i18n.js";
import { KILL_SWITCH_MODULES } from "../src/kill-switch-page.js";
import {
  inviteRevokeHandle, isAnonymousInvite,
} from "../src/tenant-members.js";

const PASSWORD = "correct-horse-9";

async function withRealApi(fn) {
  let clock = Date.now();
  const app = await createWiredApp({
    loadModuleCode: false, rateLimit: false, now: () => new Date(clock),
  });
  const { port } = await app.start(0);
  try {
    return await fn({
      app,
      base: `http://127.0.0.1:${port}`,
      clock: () => clock,
      advanceClock: (ms) => { clock += ms; },
    });
  } finally {
    await app.close();
  }
}

/** Web api.js client + browser-like cookie jar. */
function webClient(base) {
  const jar = new Map();
  const fetchImpl = async (url, opts = {}) => {
    const headers = { ...(opts.headers ?? {}) };
    if (jar.size) headers.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
    const res = await fetch(url, { ...opts, headers });
    for (const setCookie of res.headers.getSetCookie()) {
      const [pair] = setCookie.split(";");
      const eq = pair.indexOf("=");
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (!value || /max-age=0/i.test(setCookie)) jar.delete(name);
      else jar.set(name, value);
    }
    return res;
  };
  return createApiClient({
    base, fetchImpl,
    cookieReader: () => [...jar].map(([k, v]) => `${k}=${v}`).join("; "),
  });
}

const dob30YearsAgo = () =>
  `${new Date().getUTCFullYear() - 30}-01-15`;

async function makeUser(base, handle) {
  const api = webClient(base);
  // Wave 24: consent version read from the server, never a literal.
  const current = await api.termsCurrent();
  const registered = await api.register({
    email: `${handle}@example.com`, handle, displayName: handle,
    password: PASSWORD, dateOfBirth: dob30YearsAgo(), locale: "bn",
    termsAccepted: true, termsVersion: current.version,
  });
  assert.equal(registered.accepted, true, "enumeration-safe acceptance");
  const login = await api.login({
    email: `${handle}@example.com`, password: PASSWORD, rememberMe: false,
  });
  assert.ok(login.accountId, "login issued a session");
  return { api, accountId: login.accountId, email: `${handle}@example.com` };
}

async function authOf(user) {
  const [me, profile] = await Promise.all([user.api.me(), user.api.profile()]);
  return { status: "authenticated", me, profile, profileError: null, error: null };
}

const ready = (data, errors = {}, extra = {}) =>
  ({ status: "ready", data, errors, ...extra });

function totpCode(secret, atMs) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bytes = [];
  let bits = 0, value = 0;
  for (const ch of secret.replace(/=+$/, "")) {
    value = (value << 5) | alphabet.indexOf(ch);
    bits += 5;
    if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(Math.floor(atMs / 30_000)));
  const hash = createHmac("sha1", Buffer.from(bytes)).update(message).digest();
  const offset = hash[hash.length - 1] & 15;
  return String((hash.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

test("real API: stale step-up prompt -> retry, then ops verifies another's destination",
  { timeout: 55_000 }, async () => {
    await withRealApi(async ({ app, base, advanceClock }) => {
      const ops = await makeUser(base, "e2e_person");
      const member = await makeUser(base, "e2e_visitor");
      const tenant = await ops.api.tenantCreate({
        slug: "e2e-school", kind: "school", displayName: "E2E", locale: "bn",
      });
      // Setup only (no web UI for invites): member joins the tenant so
      // both sessions share the tenant scope destinations live in.
      const invite = await ops.api.request(
        "POST", `/api/v1/tenants/${tenant.id}/members`,
        { body: { accountId: member.accountId, role: "member" }, csrf: true });
      if (invite?.status === "pending") {
        await member.api.request(
          "POST", `/api/v1/tenants/invites/${invite.id}/accept`,
          { body: {}, csrf: true });
      }
      await member.api.tenantSwitch(tenant.id);
      // Platform powers are host-granted only; there is no HTTP path.
      app.services.rbac.bootstrapPlatformSuperAdmin(ops.accountId,
        { by: "host", reason: "web e2e operator" });
      const opsPermissions = await ops.api.rbacEffective("platform");
      assert.ok(opsPermissions.permissions.includes("platform.wallet.operate"),
        "ops gate answer from the real server");
      const memberPermissions = await member.api.rbacEffective("platform");
      assert.ok(!memberPermissions.permissions.includes("platform.wallet.operate"));

      // --- Stale step-up: login stamped it, +6m is past the window.
      advanceClock(6 * 60 * 1000);
      const held = { destinationRef: "bank:****7777", label: "Main", last4: "7777" };
      const refused = await member.api.walletRegisterPayoutDestination(held)
        .then(() => null, (err) => err);
      assert.equal(refused?.status, 403, "stale step-up refused");
      assert.equal(refused?.code, "STEP_UP_REQUIRED");
      assert.deepEqual(await member.api.walletPayoutDestinations(), [],
        "refused registration created nothing");

      // The wallet page in that state offers the step-up prompt.
      const memberAuth = await authOf(member);
      const promptHtml = renderApp({ hash: "#/wallet", locale: "bn", auth: memberAuth,
        pageState: { wallet: ready(
          { destinations: [], platformPermissions: memberPermissions }, {},
          { stepUpNeeded: true,
            actionError: { message: refused.messageBn, code: refused.code } }) } });
      assert.ok(promptHtml.includes(t("bn", "security.stepUpNeeded")),
        "step-up prompt banner rendered");
      assert.ok(promptHtml.includes('data-page-form="wallet-step-up"'),
        "step-up form rendered");
      assert.ok(promptHtml.includes("STEP_UP_REQUIRED"), "server code shown");

      // Step up, then retry the held registration exactly once.
      const stepped = await member.api.stepUp({ password: PASSWORD });
      assert.equal(stepped.method, "password");
      assert.ok(stepped.stepUpVerifiedAt, "server stamped the session");
      const destination = await member.api.walletRegisterPayoutDestination(held);
      assert.equal(destination.status, "pending_verification",
        "retry after step-up registers as pending, never verified");
      assert.equal(destination.ownerAccountId, member.accountId);

      // --- Ops verify success path, rendered from real answers.
      const opsList = await ops.api.walletPayoutDestinations();
      assert.equal(opsList.length, 1, "ops list sees the member's destination");
      assert.equal(opsList[0].id, destination.id);
      const opsAuth = await authOf(ops);
      const opsHtml = renderApp({ hash: "#/wallet", locale: "en", auth: opsAuth,
        pageState: { wallet: ready(
          { destinations: opsList, platformPermissions: opsPermissions }) } });
      assert.ok(opsHtml.includes(
        `data-page-form="wallet-destination-verify" data-destination-id="${destination.id}"`),
        "ops sees verify control for another account's pending destination");
      assert.ok(opsHtml.includes(t("en", "wallet.destPending")));

      const memberHtml = renderApp({ hash: "#/wallet", locale: "en", auth: memberAuth,
        pageState: { wallet: ready(
          { destinations: await member.api.walletPayoutDestinations(),
            platformPermissions: memberPermissions }) } });
      assert.ok(!memberHtml.includes("wallet-destination-verify"),
        "owner is offered no verify control for their own destination");
      const selfVerify = await member.api
        .walletVerifyPayoutDestination(destination.id, "self")
        .then(() => null, (err) => err);
      assert.equal(selfVerify?.status, 403, "server refuses self-verification");

      const verified = await ops.api
        .walletVerifyPayoutDestination(destination.id, "name-match-42");
      assert.equal(verified.status, "verified", "ops verify succeeds");
      assert.equal(verified.verificationRef, "name-match-42");
      assert.equal(verified.verifiedBy, ops.accountId);

      const memberAfter = await member.api.walletPayoutDestinations();
      assert.equal(memberAfter[0].status, "verified",
        "owner reads back the verified status from the server");
      const afterHtml = renderApp({ hash: "#/wallet", locale: "bn", auth: memberAuth,
        pageState: { wallet: ready(
          { destinations: memberAfter, platformPermissions: memberPermissions }) } });
      assert.ok(afterHtml.includes(t("bn", "wallet.destVerified")),
        "verified badge rendered from the real answer");
      assert.ok(!afterHtml.includes("wallet-destination-verify"));
    });
  });

test("real API: MFA login challenge -> wrong factor refused -> TOTP and backup code complete",
  { timeout: 55_000 }, async () => {
    await withRealApi(async ({ base, clock, advanceClock }) => {
      const user = await makeUser(base, "e2e_mfa");
      assert.deepEqual(await user.api.mfaStatus(),
        { enabled: false, pending: false, confirmedAt: null });
      const enrollment = await user.api.mfaEnroll(PASSWORD);
      assert.ok(enrollment.secret, "one-time secret from the server");
      await user.api.mfaConfirm(totpCode(enrollment.secret, clock()));
      const status = await user.api.mfaStatus();
      assert.equal(status.enabled, true, "MFA confirmed on the server");
      // SEC-35: with MFA active, password alone cannot mint backup
      // codes; password + one factor can.
      const noFactor = await user.api.issueBackupCodes(PASSWORD)
        .then(() => null, (err) => err);
      assert.equal(noFactor?.code, "MFA_REQUIRED",
        "backup-code minting demands a factor while MFA is on");
      advanceClock(31_000); // fresh TOTP step (confirm consumed the last)
      const backupCodes = await user.api.issueBackupCodes(PASSWORD,
        { totpCode: totpCode(enrollment.secret, clock()) });
      assert.ok(backupCodes.length >= 1, "backup codes issued once");
      advanceClock(31_000); // fresh step for the login completion below

      const auth = await authOf(user);
      const html = renderApp({ hash: "#/settings/security", locale: "en", auth,
        pageState: { security: ready({ mfaStatus: status }) } });
      assert.ok(html.includes(t("en", "security.mfaEnabled")));
      assert.ok(html.includes(t("en", "security.mfaScopeNote")),
        "page states login needs the second step");

      await user.api.logout();
      const challenge = await user.api.login({
        email: user.email, password: PASSWORD, rememberMe: false,
      });
      // SEC-35 real contract: 200 challenge, no session, no accountId.
      assert.equal(challenge.mfaRequired, true, "server challenges MFA login");
      assert.deepEqual(Object.keys(challenge).sort(),
        ["challengeExpiresAt", "challengeToken", "methods", "mfaRequired"]);
      assert.deepEqual(challenge.methods, ["totp", "backup_code"]);
      assert.ok(challenge.challengeToken && challenge.challengeExpiresAt);
      const noSession = await user.api.me().then(() => null, (err) => err);
      assert.equal(noSession?.status, 401, "challenge alone holds no session");

      // The second-step form renders from the challenge state; the
      // token itself never reaches the HTML.
      const formHtml = renderApp({ hash: "#/login", locale: "bn",
        auth: { status: "anonymous", me: null, profile: null },
        form: { values: { email: user.email }, fieldErrors: {}, error: null,
          submitting: false,
          mfaChallenge: { challengeToken: challenge.challengeToken,
            challengeExpiresAt: challenge.challengeExpiresAt,
            methods: challenge.methods } } });
      assert.ok(formHtml.includes('data-auth-form="login-mfa"'));
      assert.ok(formHtml.includes(t("bn", "auth.mfa.title")));
      assert.ok(!formHtml.includes(challenge.challengeToken),
        "challenge token never rendered");
      assert.ok(!formHtml.includes('name="password"'),
        "second step does not re-ask the password");

      const realCode = totpCode(enrollment.secret, clock());
      const wrongCode = realCode === "000000" ? "111111" : "000000";
      const refused = await user.api.loginMfa(
        { challengeToken: challenge.challengeToken, totpCode: wrongCode })
        .then(() => null, (err) => err);
      assert.equal(refused?.status, 401, "wrong factor refused");
      assert.equal(refused?.code, "AUTH_INVALID");
      assert.equal((await user.api.me().then(() => null, (e) => e))?.status, 401,
        "still no session after a wrong factor");

      const done = await user.api.loginMfa(
        { challengeToken: challenge.challengeToken, totpCode: realCode });
      assert.equal(done.mfaRequired, false);
      assert.equal(done.accountId, user.accountId);
      assert.equal((await user.api.me()).accountId, user.accountId,
        "session live only after the second factor");

      // Backup-code path on a fresh challenge.
      await user.api.logout();
      const challenge2 = await user.api.login({
        email: user.email, password: PASSWORD, rememberMe: false,
      });
      assert.equal(challenge2.mfaRequired, true);
      const done2 = await user.api.loginMfa(
        { challengeToken: challenge2.challengeToken, backupCode: backupCodes[0] });
      assert.equal(done2.accountId, user.accountId, "backup code completes login");
      assert.equal((await user.api.me()).accountId, user.accountId);
    });
  });

test("real API: terms consent enforced; status read and accept recorded",
  { timeout: 55_000 }, async () => {
    await withRealApi(async ({ base }) => {
      const api = webClient(base);
      const payload = {
        email: "e2e_terms@example.com", handle: "e2e_terms",
        displayName: "Terms", password: PASSWORD,
        dateOfBirth: dob30YearsAgo(), locale: "bn",
      };
      const currentFirst = await api.termsCurrent();
      const noConsent = await api.register({ ...payload, termsAccepted: false, termsVersion: currentFirst.version })
        .then(() => null, (err) => err);
      assert.ok(noConsent?.status >= 400, "missing consent refused");
      assert.equal(noConsent?.details?.field, "termsAccepted");
      const wrongVersion = await api.register(
        { ...payload, termsAccepted: true, termsVersion: "v999-never-issued" })
        .then(() => null, (err) => err);
      assert.ok(wrongVersion?.status >= 400,
        "a version the server does not accept is refused");
      assert.equal(wrongVersion?.details?.field, "termsVersion");

      const current = await api.termsCurrent();
      assert.equal(typeof current.version, "string");
      assert.ok(current.version.length > 0);
      assert.equal(current.placeholder, true,
        "server still reports the placeholder honestly");
      assert.equal(current.contentRef, null);
      assert.ok(current.acceptedVersions.includes(current.version),
        "current version is in the server's accepted list");

      // Registration screen bound to that real answer: version shown
      // beside consent, checkbox enabled.
      const registerHtml = renderApp({ hash: "#/register", locale: "bn",
        auth: { status: "anonymous", me: null, profile: null },
        registerTermsState: { status: "ready", version: current.version,
          placeholder: current.placeholder,
          acceptedVersions: current.acceptedVersions, error: null } });
      assert.ok(registerHtml.includes(`(${current.version})`),
        "consent box shows the server-reported version");
      assert.doesNotMatch(registerHtml, /name="termsAccepted"[^>]*disabled/);

      const user = await makeUser(base, "e2e_terms_ok");
      const me = await user.api.termsMe();
      assert.equal(me.currentVersion, current.version);
      assert.equal(me.acceptedVersion, current.version,
        "registration acceptance is on the server record");
      assert.equal(me.hasAcceptedCurrent, true);
      assert.equal(me.placeholder, true);
      const accepted = await user.api.termsAccept(me.currentVersion);
      assert.equal(accepted.accepted, true, "accept action recorded by server");
      assert.equal(accepted.hasAcceptedCurrent, true);
      assert.equal((await user.api.termsMe()).hasAcceptedCurrent, true,
        "status re-read from the server after accept");

      const auth = await authOf(user);
      const html = renderApp({ hash: "#/terms", locale: "bn", auth,
        termsState: { status: "ready", current, me } });
      assert.ok(html.includes(`<code>${current.version}</code>`));
      assert.ok(html.includes(t("bn", "terms.placeholderBadge")));
      assert.ok(html.includes(t("bn", "terms.acceptedCurrent")),
        "terms page shows server-recorded acceptance");
      assert.ok(!html.includes('data-page-form="terms-accept"'),
        "no accept form when current already accepted");
    });
  });

test("real API: kill-switch admin gate, freeze registration, reason required, restore",
  { timeout: 55_000 }, async () => {
    await withRealApi(async ({ app, base }) => {
      const ops = await makeUser(base, "e2e_ks_person");
      const member = await makeUser(base, "e2e_ks_visitor");
      app.services.rbac.bootstrapPlatformSuperAdmin(ops.accountId,
        { by: "host", reason: "web e2e kill-switch operator" });

      // Member: no platform permission, server refuses the snapshot,
      // and the page offers no control and claims no state.
      const memberPermissions = await member.api.rbacEffective("platform");
      assert.ok(!memberPermissions.permissions.includes("platform.audit.read"));
      assert.ok(!memberPermissions.permissions.includes("platform.kill_switch.toggle"));
      const memberRefused = await member.api
        .killSwitchSnapshot("/api/v1/identity/kill-switch")
        .then(() => null, (err) => err);
      assert.equal(memberRefused?.status, 403, "server refuses member snapshot");
      const memberHtml = renderApp({ hash: "#/ops/kill-switch", locale: "bn",
        auth: await authOf(member),
        killSwitchState: { status: "ready", permissions: memberPermissions,
          permissionsError: null, modules: {} } });
      assert.ok(memberHtml.includes(t("bn", "ks.noPermission")));
      assert.ok(!memberHtml.includes('data-page-form="kill-switch-toggle"'),
        "member is offered no toggle control");

      // Wave 26 terms admin: the server itself refuses the member
      // both the list and registration; the page claims nothing.
      const memberList = await member.api.termsVersions()
        .then(() => null, (err) => err);
      assert.equal(memberList?.status, 403, "member cannot list versions");
      const memberRegister = await member.api.termsRegisterVersion({
        version: "v-member", contentRef: "doc:x",
        contentHash: `sha256:${"0".repeat(64)}`,
      }).then(() => null, (err) => err);
      assert.equal(memberRegister?.status, 403, "member cannot register");
      const memberTermsHtml = renderApp({ hash: "#/ops/terms", locale: "bn",
        auth: await authOf(member),
        termsAdminState: { status: "ready", permissions: memberPermissions,
          permissionsError: null, versions: null, versionsError: null } });
      assert.ok(memberTermsHtml.includes(t("bn", "tadmin.noPermission")));
      assert.ok(!memberTermsHtml.includes("<form"),
        "member is offered no terms-admin form");

      // Ops: gate answer + all fifteen real snapshots.
      const opsPermissions = await ops.api.rbacEffective("platform");
      assert.ok(opsPermissions.permissions.includes("platform.audit.read"));
      assert.ok(opsPermissions.permissions.includes("platform.kill_switch.toggle"));
      const modules = {};
      for (const mod of KILL_SWITCH_MODULES) {
        const snapshot = await ops.api.killSwitchSnapshot(mod.path);
        assert.equal(typeof snapshot.flags, "object", `${mod.slug} flags`);
        assert.ok(Object.values(snapshot.flags).every((v) => typeof v === "boolean"),
          `${mod.slug} flags are booleans`);
        assert.ok(Array.isArray(snapshot.history), `${mod.slug} history`);
        modules[mod.slug] = { snapshot, error: null };
      }
      assert.deepEqual(Object.keys(modules.identity.snapshot.flags).sort(),
        ["module", "recovery", "registration"], "identity flags from server");
      const totalFlags = Object.values(modules)
        .reduce((n, m) => n + Object.keys(m.snapshot.flags).length, 0);
      const opsHtml = renderApp({ hash: "#/ops/kill-switch", locale: "en",
        auth: await authOf(ops),
        killSwitchState: { status: "ready", permissions: opsPermissions,
          permissionsError: null, modules } });
      assert.equal((opsHtml.match(/data-page-form="kill-switch-toggle"/g) ?? []).length,
        totalFlags, "one toggle form per server-reported flag, counted");
      assert.equal((opsHtml.match(/name="reason"[^>]*required/g) ?? []).length,
        totalFlags, "every toggle demands a reason");

      // Wave 26 terms admin for ops: real list, hash-mismatch
      // refusal, register with verified content, make effective.
      assert.ok(opsPermissions.permissions.includes("platform.terms.manage"));
      const before = await ops.api.termsVersions();
      assert.equal(before.versions.length, 1, "only the placeholder exists");
      assert.equal(before.versions[0].placeholder, true);
      assert.equal(before.current.version, before.versions[0].version);
      assert.equal(before.readiness.ok, false,
        "placeholder readiness is honestly not ok");
      const termsContent = "E2E approved terms text v2";
      const termsHash = `sha256:${createHash("sha256")
        .update(termsContent).digest("hex")}`;
      const mismatch = await ops.api.termsRegisterVersion({
        version: "v2", contentRef: "doc:e2e-terms",
        contentHash: `sha256:${"0".repeat(64)}`, content: termsContent,
      }).then(() => null, (err) => err);
      assert.equal(mismatch?.code, "TERMS_CONTENT_REJECTED",
        "hash mismatch refused by the server");
      assert.equal((await ops.api.termsVersions()).versions.length, 1,
        "mismatch registered nothing");
      const registered = await ops.api.termsRegisterVersion({
        version: "v2", contentRef: "doc:e2e-terms",
        contentHash: termsHash, content: termsContent,
      });
      assert.equal(registered.status, "draft");
      assert.equal(registered.contentVerified, true,
        "supplied content verified against the hash");
      assert.equal(registered.placeholder, false);
      const listed = await ops.api.termsVersions();
      assert.deepEqual(listed.versions.map((v) => v.version).sort(),
        ["v1", "v2"].sort(), "draft listed beside the placeholder");
      const opsTermsHtml = renderApp({ hash: "#/ops/terms", locale: "en",
        auth: await authOf(ops),
        termsAdminState: { status: "ready", permissions: opsPermissions,
          permissionsError: null, versions: listed, versionsError: null } });
      assert.ok(opsTermsHtml.includes(t("en", "tadmin.listTitle")));
      assert.ok(opsTermsHtml.includes(termsHash), "real hash rendered");
      assert.equal((opsTermsHtml.match(
        /data-page-form="terms-admin-effective"/g) ?? []).length, 1,
        "effective form only for the draft");
      assert.ok(opsTermsHtml.includes('data-page-form="terms-admin-register"'));
      const made = await ops.api.termsMakeEffective("v2", {});
      assert.equal(made.version.status, "effective");
      assert.equal(made.current.version, "v2");
      assert.deepEqual(made.acceptedVersions, ["v2"],
        "placeholder gets no grace window");
      const currentTerms = await ops.api.termsCurrent();
      assert.equal(currentTerms.version, "v2",
        "public terms really changed");
      assert.equal(currentTerms.placeholder, false);
      assert.equal(currentTerms.contentHash, termsHash);
      const afterList = await ops.api.termsVersions();
      assert.equal(afterList.versions.find((v) => v.version === "v1").status,
        "retired", "previous version retired by the server");
      assert.equal(afterList.readiness.ok, true);

      // Reason-less disable: server refuses, flag unchanged.
      const noReason = await ops.api.killSwitchToggle(
        "/api/v1/identity/kill-switch",
        { flag: "registration", enabled: false, reason: "" })
        .then(() => null, (err) => err);
      assert.ok(noReason?.status >= 400, "reason-less disable refused");
      assert.equal((await ops.api.killSwitchSnapshot("/api/v1/identity/kill-switch"))
        .flags.registration, true, "refused toggle changed nothing");

      // Freeze registration with a reason: record + snapshot + a real
      // registration attempt refused while frozen.
      const frozen = await ops.api.killSwitchToggle(
        "/api/v1/identity/kill-switch",
        { flag: "registration", enabled: false, reason: "e2e freeze" });
      assert.equal(frozen.flag, "registration");
      assert.equal(frozen.value, false);
      assert.equal(frozen.by, ops.accountId, "actor is the session account");
      assert.equal(frozen.reason, "e2e freeze");
      const frozenSnap = await ops.api.killSwitchSnapshot("/api/v1/identity/kill-switch");
      assert.equal(frozenSnap.flags.registration, false);
      assert.equal(frozenSnap.history.at(-1).reason, "e2e freeze",
        "history appended server-side");
      const blockedApi = webClient(base);
      const blockedTerms = await blockedApi.termsCurrent();
      const blocked = await blockedApi.register({
        email: "e2e_ks_blocked@example.com", handle: "e2e_ks_blocked",
        displayName: "Blocked", password: PASSWORD,
        dateOfBirth: dob30YearsAgo(), locale: "bn",
        termsAccepted: true, termsVersion: blockedTerms.version,
      }).then(() => null, (err) => err);
      assert.equal(blocked?.status, 503, "frozen registration refused");
      assert.equal(blocked?.code, "MODULE_DISABLED");

      // A second module toggles the same way (community groupCreation).
      const communityOff = await ops.api.killSwitchToggle(
        "/api/v1/community/kill-switch",
        { flag: "groupCreation", enabled: false, reason: "e2e spam wave" });
      assert.equal(communityOff.value, false);
      assert.equal((await ops.api.killSwitchSnapshot("/api/v1/community/kill-switch"))
        .flags.groupCreation, false);
      await ops.api.killSwitchToggle("/api/v1/community/kill-switch",
        { flag: "groupCreation", enabled: true, reason: "e2e restore" });

      // Wave 25: infra modules read `value` (files), growth modules
      // read `enabled` (analytics) — both flip for real and restore.
      const filesMod = KILL_SWITCH_MODULES.find((m) => m.slug === "files");
      assert.equal(filesMod.field, "value");
      const filesOff = await ops.api.killSwitchToggle(filesMod.path,
        { flag: "uploads", enabled: false, reason: "e2e files freeze",
          field: filesMod.field });
      assert.equal(filesOff.value, false);
      assert.equal((await ops.api.killSwitchSnapshot(filesMod.path))
        .flags.uploads, false, "infra value-field toggle landed");
      const wrongField = await ops.api.killSwitchToggle(filesMod.path,
        { flag: "uploads", enabled: true, reason: "e2e wrong field" })
        .then(() => null, (err) => err);
      assert.ok(wrongField?.status >= 400,
        "enabled-field on an infra module is refused by the server");
      assert.equal((await ops.api.killSwitchSnapshot(filesMod.path))
        .flags.uploads, false, "refused toggle changed nothing");
      await ops.api.killSwitchToggle(filesMod.path,
        { flag: "uploads", enabled: true, reason: "e2e files restore",
          field: filesMod.field });
      assert.equal((await ops.api.killSwitchSnapshot(filesMod.path))
        .flags.uploads, true);
      const analyticsOff = await ops.api.killSwitchToggle(
        "/api/v1/analytics/kill-switch",
        { flag: "ingestion", enabled: false, reason: "e2e analytics freeze" });
      assert.equal(analyticsOff.value, false);
      assert.equal((await ops.api.killSwitchSnapshot(
        "/api/v1/analytics/kill-switch")).flags.ingestion, false);
      await ops.api.killSwitchToggle("/api/v1/analytics/kill-switch",
        { flag: "ingestion", enabled: true, reason: "e2e analytics restore" });
      assert.equal((await ops.api.killSwitchSnapshot(
        "/api/v1/analytics/kill-switch")).flags.ingestion, true);

      // Restore identity registration; the blocked user can now register.
      const restored = await ops.api.killSwitchToggle(
        "/api/v1/identity/kill-switch",
        { flag: "registration", enabled: true, reason: "e2e restore" });
      assert.equal(restored.value, true);
      assert.equal((await ops.api.killSwitchSnapshot("/api/v1/identity/kill-switch"))
        .flags.registration, true);
      const after = await makeUser(base, "e2e_ks_blocked");
      assert.ok(after.accountId, "registration works again after restore");
    });
  });

test("real API: tenant members invite/accept/decline/revoke/role/remove + refusals",
  { timeout: 55_000 }, async () => {
    await withRealApi(async ({ app, base }) => {
      const owner = await makeUser(base, "e2e_tm_owner");
      const joiner = await makeUser(base, "e2e_tm_joiner");
      const decliner = await makeUser(base, "e2e_tm_decliner");
      const revoked = await makeUser(base, "e2e_tm_revoked");
      const tenant = await owner.api.tenantCreate({
        slug: "e2e-members", kind: "school", displayName: "Members", locale: "bn",
      });
      const tid = tenant.id;
      assert.ok(tid, "tenant created");
      await owner.api.tenantSwitch(tid);

      // Invite is pending-only: no membership until accept.
      const invite = await owner.api.tenantInviteMember(tid,
        { accountId: joiner.accountId, role: "member" });
      assert.equal(invite.status, "pending");
      let members = await owner.api.tenantMembers(tid);
      assert.deepEqual(members.map((m) => m.accountId), [owner.accountId],
        "invited account is not a member yet");
      let invites = await owner.api.tenantInvites(tid);
      assert.deepEqual(invites.map((i) => i.id), [invite.id],
        "pending invite listed for the manager");

      // Wave 26 my-invites: exactly the caller's pending invites.
      const myInvites = await joiner.api.tenantMyInvites();
      assert.equal(myInvites.length, 1, "joiner sees their one invite");
      assert.equal(myInvites[0].id, invite.id);
      assert.equal(myInvites[0].tenantId, tid);
      assert.equal(myInvites[0].tenantSlug, "e2e-members");
      assert.equal(myInvites[0].tenantName, "Members");
      assert.equal(myInvites[0].role, "member");
      assert.equal(myInvites[0].status, "pending");
      assert.ok(myInvites[0].tenantStatus, "tenant status reported");
      assert.deepEqual(await decliner.api.tenantMyInvites(), [],
        "another account's invites are unreachable");
      const joinerHtml = renderApp({ hash: "#/tenants", locale: "bn",
        auth: await authOf(joiner),
        pageState: { tenants: ready({
          tenants: await joiner.api.tenants(), myInvites }) } });
      assert.ok(joinerHtml.includes(t("bn", "members.myInvitesTitle")));
      assert.equal((joinerHtml.match(
        /data-action="tenant-my-invite-accept"/g) ?? []).length, 1,
        "one accept control for the real invite");
      assert.ok(joinerHtml.includes(`data-id="${invite.id}"`));

      // Only the invited account may accept.
      const wrong = await decliner.api.tenantAcceptInvite(invite.id)
        .then(() => null, (err) => err);
      assert.equal(wrong?.code, "INVITE_NOT_FOUND",
        "another account cannot accept someone else's invite");
      const accepted = await joiner.api.tenantAcceptInvite(invite.id);
      assert.equal(accepted.role, "member");
      assert.equal(accepted.tenantId, tid);
      members = await owner.api.tenantMembers(tid);
      assert.equal(members.length, 2, "accept really created the membership");
      assert.equal((await owner.api.tenantInvites(tid)).length, 0,
        "accepted invite leaves the pending list");
      assert.deepEqual(await joiner.api.tenantMyInvites(), [],
        "accepted invite leaves my-invites");

      // Decline and revoke are real, and a revoked invite cannot accept.
      const declineInvite = await owner.api.tenantInviteMember(tid,
        { accountId: decliner.accountId, role: "viewer" });
      assert.deepEqual((await decliner.api.tenantMyInvites()).map((i) => i.id),
        [declineInvite.id], "decliner sees their invite before declining");
      assert.equal((await decliner.api.tenantDeclineInvite(declineInvite.id))
        .declined, true);
      assert.deepEqual(await decliner.api.tenantMyInvites(), [],
        "declined invite leaves my-invites");
      const revokeInvite = await owner.api.tenantInviteMember(tid,
        { accountId: revoked.accountId, role: "viewer" });
      assert.deepEqual((await revoked.api.tenantMyInvites()).map((i) => i.id),
        [revokeInvite.id], "revoked-to-be sees their invite first");
      assert.equal((await owner.api.tenantRevokeInvite(tid, revokeInvite.id))
        .revoked, true);
      assert.deepEqual(await revoked.api.tenantMyInvites(), [],
        "revoked invite leaves my-invites");
      const lateAccept = await revoked.api.tenantAcceptInvite(revokeInvite.id)
        .then(() => null, (err) => err);
      assert.equal(lateAccept?.code, "INVITE_INVALID",
        "revoked invite cannot be accepted");
      assert.equal((await owner.api.tenantMembers(tid)).length, 2,
        "decline/revoke created no membership");

      // Role change lands; self-change and above-rank invite refused.
      const promoted = await owner.api.tenantChangeMemberRole(
        tid, joiner.accountId, "manager");
      assert.equal(promoted.role, "manager");
      assert.equal((await owner.api.tenantMembers(tid))
        .find((m) => m.accountId === joiner.accountId).role, "manager");
      const selfRole = await owner.api.tenantChangeMemberRole(
        tid, owner.accountId, "admin").then(() => null, (err) => err);
      assert.equal(selfRole?.code, "ESCALATION_BLOCKED",
        "nobody changes their own role");
      await joiner.api.tenantSwitch(tid);
      const managerInvites = await joiner.api.tenantInvites(tid)
        .then(() => null, (err) => err);
      assert.equal(managerInvites?.code, "PERMISSION_DENIED",
        "manager cannot read pending invites");
      assert.equal((await joiner.api.tenantMembers(tid)).length, 2,
        "manager can read the member list");
      const managerInvite = await joiner.api.tenantInviteMember(tid,
        { accountId: decliner.accountId, role: "viewer" })
        .then(() => null, (err) => err);
      assert.equal(managerInvite?.code, "PERMISSION_DENIED",
        "manager cannot invite");

      // Last owner cannot leave; the refusal is the server's code.
      const lastOwner = await owner.api.tenantRemoveMember(tid, owner.accountId)
        .then(() => null, (err) => err);
      assert.equal(lastOwner?.code, "LAST_OWNER",
        "last owner removal refused verbatim");
      assert.equal((await owner.api.tenantMembers(tid)).length, 2,
        "refused removal changed nothing");

      // Rendered page from real answers: owner controls, counted.
      const ownerAuth = await authOf(owner);
      const html = renderApp({ hash: "#/tenants", locale: "bn", auth: ownerAuth,
        pageState: { tenants: ready({
          tenants: await owner.api.tenants(),
          members: await owner.api.tenantMembers(tid),
          invites: await owner.api.tenantInvites(tid),
        }) } });
      assert.ok(html.includes(t("bn", "members.title")));
      assert.equal((html.match(/data-page-form="tenant-member-role"/g) ?? []).length, 2,
        "one role form per real member");
      assert.ok(html.includes('data-page-form="tenant-member-invite"'));
      assert.ok(html.includes(
        'data-page-form="tenant-member-invite-identifier"'),
        "email/handle invite form rendered for the owner");
      assert.ok(html.includes('data-page-form="tenant-invite-respond"'));
      assert.equal((html.match(/data-action="lang"/g) ?? []).length, 1,
        "exactly one toggle");

      // Removal really removes.
      assert.equal((await owner.api.tenantRemoveMember(tid, joiner.accountId))
        .removed, true);
      members = await owner.api.tenantMembers(tid);
      assert.deepEqual(members.map((m) => m.accountId), [owner.accountId],
        "removed member is gone from the server list");

      // Wave 27 invite by email/handle: one uniform answer for
      // every target — pending-verification account (not invitable
      // server-side), nonexistent address, and the real account.
      const byId = await makeUser(base, "e2e_tm_byid");
      const uniform = { inviteSent: true };
      assert.deepEqual(await owner.api.tenantInviteByIdentifier(tid,
        { identifier: "@e2e_tm_byid", role: "viewer" }), uniform,
        "pending account: uniform 202, nothing claimed");
      assert.deepEqual(await byId.api.tenantMyInvites(), [],
        "pending-verification account received no invite");
      assert.deepEqual(await owner.api.tenantInviteByIdentifier(tid,
        { identifier: "ghost-no-such@example.com", role: "viewer" }),
        uniform, "nonexistent address: identical answer");
      // Host activation only (no mail configured in this harness,
      // same class as the host-bootstrapped super-admin above):
      // email verification is what makes an account invitable.
      const repo = app.services.identity.repo;
      const account = await repo.findAccountById(byId.accountId);
      account.emailVerified = true;
      account.status = "active";
      await repo.updateAccount(account);
      assert.deepEqual(await owner.api.tenantInviteByIdentifier(tid,
        { identifier: "E2E_TM_BYID@example.com", role: "viewer" }),
        uniform, "real account: still the identical answer");
      const byIdInvites = await byId.api.tenantMyInvites();
      assert.equal(byIdInvites.length, 1,
        "the invite really landed in their my-invites");
      assert.equal(byIdInvites[0].tenantId, tid);
      assert.equal(byIdInvites[0].role, "viewer");
      assert.equal((await byId.api.tenantAcceptInvite(byIdInvites[0].id)).role,
        "viewer", "identifier invite accepts like any invite");
      members = await owner.api.tenantMembers(tid);
      assert.deepEqual(members.map((m) => m.accountId).sort(),
        [byId.accountId, owner.accountId].sort(),
        "accept created the membership");
    });
  });

test("real API: ops dashboard gate/readiness/modules + invite list revoke handle",
  { timeout: 55_000 }, async () => {
    await withRealApi(async ({ app, base }) => {
      const ops = await makeUser(base, "e2e_dash_person");
      const member = await makeUser(base, "e2e_dash_visitor");
      app.services.rbac.bootstrapPlatformSuperAdmin(ops.accountId,
        { by: "host", reason: "web e2e ops dashboard operator" });

      // Member: the server's readiness answer is ok-flags only
      // (SEC-19) — no persistence mode, no terms detail — and the
      // page shows no check or number without audit.read, even
      // when handed the answers.
      const memberPermissions = await member.api.rbacEffective("platform");
      assert.ok(!memberPermissions.permissions.includes("platform.audit.read"));
      const memberReadiness = await member.api.readiness();
      assert.equal(typeof memberReadiness.ready, "boolean");
      assert.deepEqual(Object.keys(memberReadiness.checks.persistence), ["ok"],
        "member readiness detail is withheld server-side");
      const memberModules = await member.api.modules();
      assert.equal(typeof memberModules.summary.wired, "number",
        "member module summary is counts only");
      const memberHtml = renderApp({ hash: "#/ops", locale: "bn",
        auth: await authOf(member),
        opsState: { status: "ready", permissions: memberPermissions,
          permissionsError: null, readiness: memberReadiness,
          readinessError: null, modules: memberModules, modulesError: null } });
      assert.ok(memberHtml.includes(t("bn", "ops.noPermission")));
      assert.ok(!memberHtml.includes("<code>persistence</code>"),
        "member page claims no check detail");
      assert.ok(memberHtml.includes('href="#/ops/kill-switch"'));

      // Ops: real readiness — this harness is in-memory with
      // placeholder terms, so ready must be false with those two
      // checks failing and auth passing; 503 is the answer.
      const opsPermissions = await ops.api.rbacEffective("platform");
      assert.ok(opsPermissions.permissions.includes("platform.audit.read"));
      const readiness = await ops.api.readiness();
      assert.equal(readiness.ready, false,
        "in-memory + placeholder terms is honestly not ready");
      assert.equal(readiness.checks.auth.ok, true);
      assert.equal(readiness.checks.persistence.ok, false);
      assert.equal(readiness.checks.persistence.mode, "in-memory",
        "ops detail from the server");
      assert.equal(readiness.checks.terms.ok, false);
      assert.equal(readiness.checks.terms.placeholder, true);
      const modules = await ops.api.modules();
      assert.equal(modules.summary.discovered, modules.total,
        "summary discovered matches the paginated total");
      assert.equal(modules.records.size, modules.total,
        "every reported module collected");
      assert.ok(Array.isArray(modules.summary.wired)
        && modules.summary.wired.length > 0, "ops wired name list");
      assert.ok(modules.summary.wiredRoutes > 0, "wired routes reported");
      for (const locale of ["bn", "en"]) {
        const html = renderApp({ hash: "#/ops", locale,
          auth: await authOf(ops),
          opsState: { status: "ready", permissions: opsPermissions,
            permissionsError: null, readiness, readinessError: null,
            modules, modulesError: null } });
        assert.ok(html.includes(t(locale, "ops.notReady")), locale);
        assert.ok(html.includes("<code>persistence</code>"));
        assert.ok(html.includes("<code>terms</code>"));
        assert.ok(html.includes(`<dd>${modules.summary.discovered}</dd>`),
          "discovered number is the server's");
        assert.ok(html.includes(`<dd>${modules.summary.wiredRoutes}</dd>`),
          "wiredRoutes number is the server's");
        assert.equal((html.match(/class="card ops-module"/g) ?? []).length,
          modules.records.size, "one row per server module, counted");
        assert.equal((html.match(/class="card ops-check"/g) ?? []).length,
          Object.keys(readiness.checks).length,
          "one row per server check, counted");
        assert.ok(html.includes('href="#/ops/kill-switch"'));
        assert.equal((html.match(/data-action="lang"/g) ?? []).length, 1,
          "exactly one toggle");
      }

      // Invite list shape (SEC-37): identifier invite, then render
      // the owner's real list and revoke by the rendered handle.
      const owner = await makeUser(base, "e2e_dash_lead");
      const target = await makeUser(base, "e2e_dash_target");
      const repo = app.services.identity.repo;
      const account = await repo.findAccountById(target.accountId);
      account.emailVerified = true;
      account.status = "active";
      await repo.updateAccount(account);
      const tenant = await owner.api.tenantCreate({
        slug: "e2e-invite-list", kind: "school",
        displayName: "Ops Invites", locale: "bn",
      });
      await owner.api.tenantSwitch(tenant.id);
      assert.deepEqual(await owner.api.tenantInviteByIdentifier(tenant.id,
        { identifier: "e2e_dash_target@example.com", role: "viewer" }),
        { inviteSent: true });
      const invites = await owner.api.tenantInvites(tenant.id);
      const tenants = await owner.api.tenants();
      const members = await owner.api.tenantMembers(tenant.id);
      const html = renderApp({ hash: "#/tenants", locale: "bn",
        auth: await authOf(owner),
        pageState: { tenants: ready({
          tenants, members, invites, myInvites: [] }) } });
      assert.ok(html.includes("e2e_dash_target@example.com"),
        "the address the inviter typed is the row label");
      assert.ok(!html.includes(target.accountId),
        "invitee accountId never in the owner list (SEC-37)");
      if (invites.length === 0) {
        // Server omits identifier invites from the owner list:
        // nothing to revoke here, invitee still holds it.
        assert.equal((await target.api.tenantMyInvites()).length, 1,
          "omitted from owner list, present for the invitee");
      } else {
        assert.equal(invites.length, 1, "one pending invite listed");
        const [row] = invites;
        assert.equal(row.source, "identifier",
          "server marks identifier-addressed rows");
        assert.ok(!("accountId" in row),
          "server withholds the accountId (SEC-37)");
        assert.equal(isAnonymousInvite(row), true);
        assert.ok(html.includes(t("bn", "members.inviteAnonymous")));
        // A ghost identifier leaves an identical-shaped entry:
        // the list cannot prove the real account exists.
        await owner.api.tenantInviteByIdentifier(tenant.id,
          { identifier: "e2e-ghost-none@example.com", role: "viewer" });
        const withGhost = await owner.api.tenantInvites(tenant.id);
        assert.equal(withGhost.length, 2, "ghost entry stands beside real");
        assert.deepEqual(
          withGhost.map((r) => Object.keys(r).sort()),
          [Object.keys(row).sort(), Object.keys(row).sort()],
          "real and ghost rows have identical shape");
        const ghost = withGhost.find(
          (r) => r.identifier === "e2e-ghost-none@example.com");
        assert.ok(ghost, "ghost row labelled by the typed address");
        assert.equal((await owner.api.tenantRevokeInvite(tenant.id, ghost.id))
          .revoked, true, "ghost entry revocable by id too");
        const handle = inviteRevokeHandle(row);
        assert.ok(handle, "server gave a revoke handle");
        assert.ok(html.includes(`data-id="${handle}"`),
          "rendered revoke button carries the server handle");
        assert.equal((await owner.api.tenantRevokeInvite(tenant.id, handle))
          .revoked, true, "revoke by the rendered handle works");
        assert.deepEqual(await owner.api.tenantInvites(tenant.id), [],
          "revoked invite leaves the owner list");
        assert.deepEqual(await target.api.tenantMyInvites(), [],
          "revoked invite leaves my-invites");
      }
    });
  });

test("real API: ops tenant review/suspend/reactivate by id, no platform list",
  { timeout: 55_000 }, async () => {
    await withRealApi(async ({ app, base }) => {
      const ops = await makeUser(base, "e2e_ot_person");
      const owner = await makeUser(base, "e2e_ot_owner");
      const tenant = await owner.api.tenantCreate({
        slug: "e2e-review-school", kind: "school",
        displayName: "Ops Tenant <b>School</b>", locale: "bn",
      });
      assert.equal(tenant.status, "draft");
      app.services.rbac.bootstrapPlatformSuperAdmin(ops.accountId,
        { by: "host", reason: "web e2e ops tenants operator" });
      const opsPermissions = await ops.api.rbacEffective("platform");
      for (const code of ["platform.tenant.read", "platform.tenant.review",
          "platform.tenant.suspend"]) {
        assert.ok(opsPermissions.permissions.includes(code), code);
      }
      const ownerPermissions = await owner.api.rbacEffective("platform");
      assert.ok(!ownerPermissions.permissions.includes("platform.tenant.review"));
      assert.ok(!ownerPermissions.permissions.includes("platform.tenant.suspend"));

      // No platform-wide list: the operator belongs to no tenant, so
      // GET /tenants is empty even though owner's tenant exists.
      assert.deepEqual(await ops.api.tenants(), [],
        "own-membership list only; no platform tenant list endpoint");
      assert.equal((await owner.api.tenants()).length, 1);
      for (const locale of ["bn", "en"]) {
        const html = renderApp({ hash: "#/ops/tenants", locale,
          auth: await authOf(ops),
          opsTenantsState: { status: "ready", permissions: opsPermissions,
            permissionsError: null, tenants: [], tenantsError: null,
            busy: null, noticeKey: null, actionError: null,
            formErrors: {}, values: {}, lastResult: null } });
        assert.ok(html.includes(t(locale, "opsTenants.noPlatformList")), locale);
        assert.ok(html.includes(t(locale, "opsTenants.ownNone")), locale);
        assert.ok(html.includes('data-page-form="ops-tenant-manual"'),
          "by-id form is the operator's route to this tenant");
        assert.equal((html.match(/data-action="lang"/g) ?? []).length, 1,
          "exactly one toggle");
      }
      // Owner page: no platform power, no control, no rows claimed.
      const ownerHtml = renderApp({ hash: "#/ops/tenants", locale: "bn",
        auth: await authOf(owner),
        opsTenantsState: { status: "ready", permissions: ownerPermissions,
          permissionsError: null, tenants: await owner.api.tenants(),
          tenantsError: null, busy: null, noticeKey: null,
          actionError: null, formErrors: {}, values: {}, lastResult: null } });
      assert.ok(ownerHtml.includes(t("bn", "opsTenants.noPermission")));
      assert.ok(!ownerHtml.includes("e2e-review-school"),
        "no tenant row without platform permission");

      // Review flow: owner submits; owner cannot approve or suspend.
      const submitted = await owner.api.tenantSubmitReview(tenant.id);
      assert.equal(submitted.status, "pending_review");
      const ownerActivate = await owner.api.tenantActivate(tenant.id)
        .then(() => null, (err) => err);
      assert.equal(ownerActivate?.status, 403);
      assert.equal(ownerActivate?.code, "PERMISSION_DENIED");
      const ownerSuspend = await owner.api.tenantSuspension(tenant.id, true)
        .then(() => null, (err) => err);
      assert.equal(ownerSuspend?.status, 403);
      assert.equal(ownerSuspend?.code, "PERMISSION_DENIED");
      assert.equal((await owner.api.tenants())[0].status, "pending_review",
        "refusals changed nothing");

      // Operator approves by id; the answer is the TenantView.
      const activated = await ops.api.tenantActivate(tenant.id);
      assert.equal(activated.id, tenant.id);
      assert.equal(activated.status, "active");
      assert.equal((await owner.api.tenants())[0].status, "active",
        "owner re-reads the platform decision");
      // Illegal move + unknown id: server refusals verbatim.
      const again = await ops.api.tenantActivate(tenant.id)
        .then(() => null, (err) => err);
      assert.equal(again?.code, "INVALID_TRANSITION",
        "activating an active tenant is refused");
      const missing = await ops.api.tenantSuspension("ten-does-not-exist", true)
        .then(() => null, (err) => err);
      assert.equal(missing?.code, "TENANT_NOT_FOUND");

      // Suspend: data preserved, owner context refused; reactivate
      // restores active (the suspendedFrom status).
      const suspended = await ops.api.tenantSuspension(tenant.id, true);
      assert.equal(suspended.status, "suspended");
      const ownerRow = (await owner.api.tenants())[0];
      assert.equal(ownerRow.status, "suspended");
      assert.equal(ownerRow.settings.displayName, "Ops Tenant <b>School</b>",
        "suspension preserved the tenant");
      const ctx = await owner.api.tenantSwitch(tenant.id)
        .then(() => null, (err) => err);
      assert.equal(ctx?.code, "TENANT_SUSPENDED",
        "suspended tenant cannot be entered");
      const ownerLift = await owner.api.tenantSuspension(tenant.id, false)
        .then(() => null, (err) => err);
      assert.equal(ownerLift?.status, 403, "owner cannot lift own suspension");
      const reactivated = await ops.api.tenantSuspension(tenant.id, false);
      assert.equal(reactivated.status, "active",
        "reactivation restored the pre-suspension status");
      await owner.api.tenantSwitch(tenant.id);

      // Rendered result is the server's answer, escaped, both locales.
      for (const locale of ["bn", "en"]) {
        const html = renderApp({ hash: "#/ops/tenants", locale,
          auth: await authOf(ops),
          opsTenantsState: { status: "ready", permissions: opsPermissions,
            permissionsError: null, tenants: [], tenantsError: null,
            busy: null, noticeKey: "opsTenants.done.reactivate",
            actionError: { message: again.messageBn ?? again.message,
              code: again.code },
            formErrors: {}, values: { tenantId: tenant.id, action: "reactivate" },
            lastResult: reactivated } });
        assert.ok(html.includes(escapeHtml(t(locale, "opsTenants.done.reactivate"))), locale);
        assert.ok(html.includes("INVALID_TRANSITION"), "refusal code shown");
        assert.ok(html.includes("Ops Tenant &lt;b&gt;School&lt;/b&gt;"),
          "server display name escaped");
        assert.ok(!html.includes("Ops Tenant <b>School</b>"));
        assert.ok(html.includes(t(locale, "opsTenants.status.active")));
      }
    });
  });

test("real API: POST-only kill-switches gate, unknown miniapps, toggle + re-read, restore",
  { timeout: 55_000 }, async () => {
    await withRealApi(async ({ app, base }) => {
      const member = await makeUser(base, "e2e_po_visitor");
      const ops = await makeUser(base, "e2e_po_person");
      app.services.rbac.bootstrapPlatformSuperAdmin(ops.accountId,
        { by: "host", reason: "web e2e post-only operator" });

      // Member: no platform permission — every state read and
      // toggle is refused by the server, and the page offers no
      // state and no control.
      const memberPermissions = await member.api.rbacEffective("platform");
      assert.ok(!memberPermissions.permissions.includes("platform.audit.read"));
      assert.ok(!memberPermissions.permissions
        .includes("platform.kill_switch.toggle"));
      for (const systemId of ["search", "reputation", "miniapps"]) {
        const read = await member.api.postOnlyKillSwitchState(systemId)
          .then(() => null, (err) => err);
        assert.equal(read?.status, 403, `${systemId} state read refused`);
        const toggle = await member.api.togglePostOnlyKillSwitch(systemId,
          { enabled: false, reason: "e2e member attempt" })
          .then(() => null, (err) => err);
        assert.equal(toggle?.status, 403, `${systemId} toggle refused`);
      }
      const memberHtml = renderApp({
        hash: "#/ops/kill-switch-post-only", locale: "bn",
        auth: await authOf(member),
        killSwitchPostOnlyState: { status: "ready",
          permissions: memberPermissions, permissionsError: null,
          systems: {}, busy: null, noticeKey: null, actionError: null,
          formErrors: {}, reasons: {} } });
      assert.ok(memberHtml.includes(escapeHtml(t("bn", "po.noAudit"))));
      assert.ok(!memberHtml.includes(
        'data-page-form="kill-switch-post-only-toggle"'),
        "member offered no control");

      // Operator reads the real state surfaces: search + reputation
      // direct, miniapps honestly unknown (no platform event yet).
      const opsPermissions = await ops.api.rbacEffective("platform");
      assert.ok(opsPermissions.permissions.includes("platform.audit.read"));
      assert.ok(opsPermissions.permissions
        .includes("platform.kill_switch.toggle"));
      const readAll = async () => ({
        search: await ops.api.postOnlyKillSwitchState("search"),
        reputation: await ops.api.postOnlyKillSwitchState("reputation"),
        miniapps: await ops.api.postOnlyKillSwitchState("miniapps"),
      });
      const initial = await readAll();
      assert.equal(initial.search.enabled, true, "search starts enabled");
      assert.equal(initial.reputation.enabled, true);
      assert.equal(initial.reputation.killReason, null);
      assert.equal(initial.miniapps.enabled, null,
        "no platform audit event: unknown, never assumed enabled");
      assert.equal(initial.miniapps.lastEvent, null);

      const renderOps = async (states, locale = "en") => renderApp({
        hash: "#/ops/kill-switch-post-only", locale,
        auth: await authOf(ops),
        killSwitchPostOnlyState: { status: "ready",
          permissions: opsPermissions, permissionsError: null,
          systems: Object.fromEntries(Object.entries(states)
            .map(([id, state]) => [id, { state, error: null }])),
          busy: null, noticeKey: null, actionError: null,
          formErrors: {}, reasons: {} } });
      const initialHtml = await renderOps(initial);
      assert.ok(initialHtml.includes(escapeHtml(t("en", "po.auditUnknown"))),
        "unknown miniapps named in the render");
      assert.equal((initialHtml.match(
        /data-page-form="kill-switch-post-only-toggle"/g) ?? []).length, 4,
        "search flip + reputation flip + both explicit miniapps sets");
      assert.equal((initialHtml.match(/name="reason"[^>]*required/g) ?? [])
        .length, 3,
        "reputation disable + both miniapps sets demand a reason; search none");

      // Server reason rules, refused by the server itself (raw
      // request bypasses the client's local guard): reputation
      // disable and miniapps toggle without a reason change nothing.
      const repNoReason = await ops.api.request(
        "POST", "/api/v1/reputation/kill-switch",
        { body: { enabled: false }, csrf: true })
        .then(() => null, (err) => err);
      assert.ok(repNoReason?.status >= 400,
        "server refuses reason-less reputation disable");
      const miniNoReason = await ops.api.request(
        "POST", "/api/v1/miniapps/platform/kill-switch",
        { body: { killed: true }, csrf: true })
        .then(() => null, (err) => err);
      assert.ok(miniNoReason?.status >= 400,
        "server refuses reason-less miniapps toggle");
      const afterRefusals = await readAll();
      assert.equal(afterRefusals.reputation.enabled, true,
        "refused toggles changed nothing");
      assert.equal(afterRefusals.miniapps.enabled, null);

      // Search: no reason recorded or sent; re-read proves the flip.
      await ops.api.togglePostOnlyKillSwitch("search", { enabled: false });
      assert.equal((await ops.api.postOnlyKillSwitchState("search")).enabled,
        false, "search disabled, proven by stats re-read");
      await ops.api.togglePostOnlyKillSwitch("search", { enabled: true });
      assert.equal((await ops.api.postOnlyKillSwitchState("search")).enabled,
        true, "search restored");

      // Reputation: disable with a reason; status carries the record.
      await ops.api.togglePostOnlyKillSwitch("reputation",
        { enabled: false, reason: "e2e reputation freeze" });
      const repOff = await ops.api.postOnlyKillSwitchState("reputation");
      assert.equal(repOff.enabled, false);
      assert.equal(repOff.killReason.reason, "e2e reputation freeze");
      assert.equal(repOff.killReason.by, ops.accountId,
        "actor is the session account");
      await ops.api.togglePostOnlyKillSwitch("reputation", { enabled: true });
      const repOn = await ops.api.postOnlyKillSwitchState("reputation");
      assert.equal(repOn.enabled, true, "reputation restored");
      assert.equal(repOn.killReason, null);

      // Miniapps: explicit set from unknown, then flip; the audit
      // log's last platform event is the re-read proof each time.
      await ops.api.togglePostOnlyKillSwitch("miniapps",
        { enabled: false, reason: "e2e miniapps freeze" });
      const miniOff = await ops.api.postOnlyKillSwitchState("miniapps");
      assert.equal(miniOff.enabled, false,
        "audit-derived state after platform.killed");
      assert.equal(miniOff.lastEvent.action, "platform.killed");
      assert.equal(miniOff.lastEvent.reason, "e2e miniapps freeze");
      assert.equal(miniOff.lastEvent.actorId, ops.accountId);
      await ops.api.togglePostOnlyKillSwitch("miniapps",
        { enabled: true, reason: "e2e miniapps restore" });
      const miniOn = await ops.api.postOnlyKillSwitchState("miniapps");
      assert.equal(miniOn.enabled, true,
        "audit-derived state after platform.revived");
      assert.equal(miniOn.lastEvent.action, "platform.revived");

      // Final render from real answers: all on, one flip form each,
      // exactly one language toggle, both locales.
      const final = await readAll();
      for (const locale of ["bn", "en"]) {
        const html = await renderOps(final, locale);
        assert.equal((html.match(
          /data-page-form="kill-switch-post-only-toggle"/g) ?? []).length, 3,
          `${locale}: one flip form per known system`);
        assert.equal((html.match(/data-action="lang"/g) ?? []).length, 1,
          `${locale}: exactly one toggle`);
        assert.ok(html.includes(
          `${t(locale, "po.loaded")}: 3/3`), `${locale}: counted line`);
        assert.ok(html.includes("platform.revived"),
          `${locale}: last event from the real audit log`);
      }
    });
  });

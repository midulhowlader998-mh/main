/**
 * Wave 23 (Dev1): SEC-35 MFA as a true second factor, identity
 * kill switch, terms-registry wiring. Service + route level; the
 * real-HTTP proof lives in server/tests/identity-wave23.test.js.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { IdentityError } from "./errors.ts";
import { InMemoryIdentityRepository } from "./memory-repository.ts";
import { identityRoutes, type RouteContext } from "./routes.ts";
import { totpCode } from "./secrets.ts";
import { IdentityService } from "./service.ts";
// The real registry the server injects — wiring shape proven here.
// @ts-expect-error plain JS module, no types
import { createDefaultTermsRegistry, hashTermsContent } from "../../server/terms-registry.js";

const NOW = new Date("2026-12-20T00:00:00.000Z");
const valid = {
  email: "midul@example.com",
  handle: "midul_h",
  displayName: "Midul",
  password: "correct horse battery staple",
  dateOfBirth: "2000-01-15",
  termsAccepted: true,
  termsVersion: "v1",
};

function makeService(
  overrides: Partial<ConstructorParameters<typeof IdentityService>[0]> = {},
) {
  let seq = 0;
  let clock = new Date(NOW);
  const repo = new InMemoryIdentityRepository();
  const service = new IdentityService({
    repo,
    now: () => new Date(clock),
    newId: () => `id-${++seq}`,
    mfaEncryptionKey: "test-only-mfa-encryption-key-0123456789",
    ...overrides,
  });
  return {
    repo, service,
    advance: (ms: number) => { clock = new Date(clock.getTime() + ms); },
    nowMs: () => clock.getTime(),
  };
}

async function expectCode(promise: Promise<unknown>, code: string) {
  await assert.rejects(promise, (e: unknown) =>
    e instanceof IdentityError && e.code === code);
}

/** Register, log in, enroll+confirm MFA. Returns ids + secret. */
async function mfaAccount(ctx: ReturnType<typeof makeService>) {
  await ctx.service.register(valid);
  const account = await ctx.repo.findAccountByEmail(valid.email);
  const login = await ctx.service.login(valid.email, valid.password);
  if (login.mfaRequired) throw new Error("challenge before MFA enrolled");
  const enrollment = await ctx.service.beginMfaEnrollment(
    account!.id, valid.password);
  await ctx.service.confirmMfaEnrollment(
    account!.id, totpCode(enrollment.secret, ctx.nowMs())!, login.sessionId);
  ctx.advance(31_000); // next TOTP step: confirm code cannot replay
  return { accountId: account!.id, secret: enrollment.secret, login };
}

test("SEC-35: password-only login on MFA account gets a challenge, no session", async () => {
  const ctx = makeService();
  const { accountId, secret } = await mfaAccount(ctx);
  const sessionsBefore = (await ctx.repo.listSessions(accountId)).length;

  const challenge = await ctx.service.login(valid.email, valid.password);
  assert.equal(challenge.mfaRequired, true);
  if (!challenge.mfaRequired) return;
  assert.deepEqual([...challenge.methods], ["totp", "backup_code"]);
  assert.ok(!("sessionToken" in challenge) && !("accountId" in challenge));
  assert.equal(
    (await ctx.repo.listSessions(accountId)).length, sessionsBefore,
    "challenge must not mint a session");

  // Wrong factor: generic refusal, challenge survives for a retry.
  await expectCode(
    ctx.service.completeMfaLogin(challenge.challengeToken, { totpCode: "000000" }),
    "AUTH_INVALID");
  // Correct factor completes; only now a session exists.
  const done = await ctx.service.completeMfaLogin(
    challenge.challengeToken,
    { totpCode: totpCode(secret, ctx.nowMs())! });
  assert.equal(done.mfaRequired, false);
  assert.equal(done.accountId, accountId);
  const auth = await ctx.service.authenticate(done.sessionToken);
  assert.equal(auth.accountId, accountId);
  // Challenge is spent exactly once.
  ctx.advance(31_000);
  await expectCode(
    ctx.service.completeMfaLogin(
      challenge.challengeToken, { totpCode: totpCode(secret, ctx.nowMs())! }),
    "AUTH_INVALID");
});

test("SEC-35: wrong password stays bare AUTH_INVALID, MFA or not (no oracle)", async () => {
  const ctx = makeService();
  await mfaAccount(ctx);
  await expectCode(
    ctx.service.login(valid.email, "wrong password!"), "AUTH_INVALID");
  await expectCode(
    ctx.service.login("nobody@example.com", valid.password), "AUTH_INVALID");
});

test("SEC-35: backup code completes login once; wrong factors kill the challenge", async () => {
  const ctx = makeService({ config: { mfaChallengeMaxAttempts: 3 } });
  const { accountId, secret } = await mfaAccount(ctx);
  const codes = await ctx.service.issueBackupCodes(
    accountId, valid.password, { totpCode: totpCode(secret, ctx.nowMs())! });

  const challenge = await ctx.service.login(valid.email, valid.password);
  if (!challenge.mfaRequired) throw new Error("expected challenge");
  const done = await ctx.service.completeMfaLogin(
    challenge.challengeToken, { backupCode: codes[0] });
  assert.equal(done.accountId, accountId);

  // Same backup code cannot complete a second login.
  const second = await ctx.service.login(valid.email, valid.password);
  if (!second.mfaRequired) throw new Error("expected challenge");
  await expectCode(
    ctx.service.completeMfaLogin(second.challengeToken, { backupCode: codes[0] }),
    "AUTH_INVALID");
  // Two more wrong factors exhaust the challenge (cap 3)...
  await expectCode(
    ctx.service.completeMfaLogin(second.challengeToken, { backupCode: "AAAA-BBBB-CCCC-DDDD" }),
    "AUTH_INVALID");
  await expectCode(
    ctx.service.completeMfaLogin(second.challengeToken, { totpCode: "000000" }),
    "AUTH_INVALID");
  // ...so even a correct code is refused on the dead challenge.
  ctx.advance(31_000);
  await expectCode(
    ctx.service.completeMfaLogin(
      second.challengeToken, { totpCode: totpCode(secret, ctx.nowMs())! }),
    "AUTH_INVALID");
  // A fresh password step issues a fresh challenge that works.
  const third = await ctx.service.login(valid.email, valid.password);
  if (!third.mfaRequired) throw new Error("expected challenge");
  const done3 = await ctx.service.completeMfaLogin(
    third.challengeToken, { backupCode: codes[1] });
  assert.equal(done3.accountId, accountId);
});

test("SEC-35: inline factor with password completes in one call", async () => {
  const ctx = makeService();
  const { secret } = await mfaAccount(ctx);
  await expectCode(
    ctx.service.login(valid.email, valid.password, "phone",
      { totpCode: "000000" }),
    "AUTH_INVALID");
  const done = await ctx.service.login(valid.email, valid.password, "phone",
    { totpCode: totpCode(secret, ctx.nowMs())! });
  assert.equal(done.mfaRequired, false);
});

test("SEC-35: step-up and backup reissue need the factor when MFA is active", async () => {
  const ctx = makeService();
  const { accountId, secret, login } = await mfaAccount(ctx);

  // Password-only step-up refused; factor step-up stamps.
  await expectCode(
    ctx.service.stepUp(accountId, login.sessionId, { password: valid.password }),
    "MFA_REQUIRED");
  const stepped = await ctx.service.stepUp(
    accountId, login.sessionId, { totpCode: totpCode(secret, ctx.nowMs())! });
  assert.equal(stepped.method, "totp");
  ctx.advance(31_000);

  // Password-only backup reissue refused; password+factor works and
  // replaces every old code.
  await expectCode(
    ctx.service.issueBackupCodes(accountId, valid.password), "MFA_REQUIRED");
  await expectCode(
    ctx.service.issueBackupCodes(accountId, valid.password, { totpCode: "000000" }),
    "AUTH_INVALID");
  const codes = await ctx.service.issueBackupCodes(
    accountId, valid.password, { totpCode: totpCode(secret, ctx.nowMs())! });
  assert.equal(codes.length, 10);
  const byCode = await ctx.service.stepUp(
    accountId, login.sessionId, { backupCode: codes[0] });
  assert.equal(byCode.method, "backup_code");
});

test("SEC-35: expired challenge and disabled-MFA challenge never issue a session", async () => {
  const ctx = makeService({ config: { mfaChallengeTtlMs: 60_000 } });
  const { accountId, secret } = await mfaAccount(ctx);
  const challenge = await ctx.service.login(valid.email, valid.password);
  if (!challenge.mfaRequired) throw new Error("expected challenge");
  ctx.advance(61_000);
  await expectCode(
    ctx.service.completeMfaLogin(
      challenge.challengeToken, { totpCode: totpCode(secret, ctx.nowMs())! }),
    "AUTH_INVALID");

  const live = await ctx.service.login(valid.email, valid.password);
  if (!live.mfaRequired) throw new Error("expected challenge");
  ctx.advance(31_000);
  await ctx.service.disableMfa(
    accountId, valid.password, totpCode(secret, ctx.nowMs())!);
  await expectCode(
    ctx.service.completeMfaLogin(
      live.challengeToken, { totpCode: totpCode(secret, ctx.nowMs())! }),
    "AUTH_INVALID");
  // MFA off: password alone logs in again.
  const plain = await ctx.service.login(valid.email, valid.password);
  assert.equal(plain.mfaRequired, false);
});

test("kill switch: registration/recovery/module freeze, login never gated", async () => {
  const ctx = makeService();
  await ctx.service.register(valid);
  const account = await ctx.repo.findAccountByEmail(valid.email);

  // Reason is mandatory to disable; actor too.
  assert.throws(
    () => ctx.service.killSwitch.set("registration", false, { by: "ops" }),
    (e: unknown) => e instanceof IdentityError && e.code === "VALIDATION_ERROR");
  ctx.service.killSwitch.set("registration", false,
    { by: "ops", reason: "incident" });
  await expectCode(
    ctx.service.register({ ...valid, email: "two@example.com", handle: "two_h" }),
    "MODULE_DISABLED");
  // Existing user still logs in while registration is frozen.
  const login = await ctx.service.login(valid.email, valid.password);
  assert.equal(login.mfaRequired, false);
  ctx.service.killSwitch.set("registration", true, { by: "ops" });

  ctx.service.killSwitch.set("recovery", false, { by: "ops", reason: "mail abuse" });
  await expectCode(ctx.service.requestRecovery(valid.email), "MODULE_DISABLED");
  await expectCode(ctx.service.resendVerification(valid.email), "MODULE_DISABLED");
  ctx.service.killSwitch.set("recovery", true, { by: "ops" });

  ctx.service.killSwitch.set("module", false, { by: "ops", reason: "freeze" });
  await expectCode(
    ctx.service.updateProfile(account!.id, { displayName: "New" }),
    "MODULE_DISABLED");
  await expectCode(ctx.service.register(
    { ...valid, email: "three@example.com", handle: "three_h" }),
    "MODULE_DISABLED");
  // Reads, login, logout, step-up stay available under module freeze.
  assert.equal((await ctx.service.getPrivateProfile(account!.id)).handle, "midul_h");
  const frozen = await ctx.service.login(valid.email, valid.password);
  if (frozen.mfaRequired) throw new Error("unexpected challenge");
  const stepped = await ctx.service.stepUp(
    account!.id, frozen.sessionId, { password: valid.password });
  assert.equal(stepped.method, "password");
  await ctx.service.revokeSession(account!.id, frozen.sessionId);
  ctx.service.killSwitch.set("module", true, { by: "ops" });
  const revived = await ctx.service.updateProfile(
    account!.id, { displayName: "New Name" });
  assert.equal(revived.displayName, "New Name");
});

test("terms registry: acceptance recorded, placeholder explicit, v2 flow", async () => {
  const registry = createDefaultTermsRegistry();
  const ctx = makeService({ termsRegistry: registry });
  assert.deepEqual(ctx.service.getCurrentTerms(), {
    version: "v1", placeholder: true,
    consentKind: "placeholder-consent", contentRef: null,
    contentHash: null, acceptedVersions: ["v1"],
  });

  const registered = await ctx.service.register(valid);
  // SEC-36: register answer names the consent placeholder-consent.
  assert.deepEqual(registered.terms, {
    version: "v1", placeholder: true,
    consentKind: "placeholder-consent", contentHash: null,
  });
  const account = await ctx.repo.findAccountByEmail(valid.email);
  const acceptances = registry.acceptancesFor(account!.id);
  assert.equal(acceptances.length, 1);
  assert.equal(acceptances[0].version, "v1");
  assert.equal(acceptances[0].placeholder, true);
  assert.equal(acceptances[0].consentKind, "placeholder-consent");
  assert.equal(acceptances[0].contentHash, null);
  assert.equal(acceptances[0].source, "registration");

  // Duplicate registration records nothing for the existing account.
  await ctx.service.register(valid);
  assert.equal(registry.acceptancesFor(account!.id).length, 1);

  // Unknown version refused before anything is stored.
  await expectCode(ctx.service.register({
    ...valid, email: "x@example.com", handle: "x_h", termsVersion: "v99",
  }), "VALIDATION_ERROR");

  // v2 becomes effective (still placeholder until legal text lands):
  // status shows the account behind, accept appends a real record.
  registry.registerVersion({ version: "v2", contentRef: null });
  registry.makeEffective("v2");
  const status = await ctx.service.getTermsStatus(account!.id);
  assert.equal(status.currentVersion, "v2");
  assert.equal(status.acceptedVersion, "v1");
  assert.equal(status.acceptedConsentKind, "placeholder-consent");
  assert.equal(status.hasAcceptedCurrent, false);
  assert.equal(status.requiresReconsent, true);
  const accepted = await ctx.service.acceptTerms(account!.id, "v2");
  assert.equal(accepted.placeholder, true);
  assert.equal(accepted.consentKind, "placeholder-consent");
  assert.equal(accepted.hasAcceptedCurrent, true);
  assert.equal(registry.acceptancesFor(account!.id).length, 2);
  assert.equal(
    (await ctx.repo.findAccountById(account!.id))!.termsVersion, "v2");

  // SEC-36: real text lands as a new hash-pinned version. The old
  // placeholder acceptance does NOT count toward it — status says
  // re-consent is required until the account accepts v3 itself.
  const content = "operator-approved terms text (test fixture)";
  registry.registerVersion({
    version: "v3", contentRef: "docs/legal/terms-v3",
    contentHash: hashTermsContent(content), content,
  });
  registry.makeEffective("v3");
  const realStatus = await ctx.service.getTermsStatus(account!.id);
  assert.equal(realStatus.currentVersion, "v3");
  assert.equal(realStatus.placeholder, false);
  assert.equal(realStatus.consentKind, "terms-consent");
  assert.equal(realStatus.acceptedVersion, "v2");
  assert.equal(realStatus.acceptedConsentKind, "placeholder-consent");
  assert.equal(realStatus.hasAcceptedCurrent, false,
    "placeholder acceptance never counts toward real terms");
  assert.equal(realStatus.requiresReconsent, true);
  // Placeholder v2 consent is no longer accepted at all.
  await expectCode(ctx.service.acceptTerms(account!.id, "v2"),
    "VALIDATION_ERROR");
  const realAccepted = await ctx.service.acceptTerms(account!.id, "v3");
  assert.equal(realAccepted.placeholder, false);
  assert.equal(realAccepted.consentKind, "terms-consent");
  assert.equal(realAccepted.contentHash, hashTermsContent(content));
  assert.equal(realAccepted.hasAcceptedCurrent, true);
  assert.equal(
    (await ctx.service.getTermsStatus(account!.id)).requiresReconsent,
    false);
});

function ctxFor(overrides: Partial<RouteContext> = {}): RouteContext {
  return {
    params: {}, body: {}, accountId: undefined, sessionId: null,
    requestId: "test", ...overrides,
  };
}

test("routes: challenge body carries no cookie; kill-switch gates re-checked", async () => {
  const ctx = makeService();
  const { secret } = await mfaAccount(ctx);
  const routes = identityRoutes(ctx.service);
  const find = (method: string, path: string) =>
    routes.find((r) => r.method === method && r.path === path)!;

  const loginRes = await find("POST", "/api/v1/auth/login").handler(ctxFor({
    body: { email: valid.email, password: valid.password },
  }));
  assert.equal(loginRes.status, 200);
  const body = loginRes.body as Record<string, unknown>;
  assert.equal(body.mfaRequired, true);
  assert.equal(typeof body.challengeToken, "string");
  assert.ok(!("accountId" in body));
  assert.equal(loginRes.setSessionToken, undefined);

  const doneRes = await find("POST", "/api/v1/auth/login/mfa").handler(ctxFor({
    body: {
      challengeToken: body.challengeToken,
      totpCode: totpCode(secret, ctx.nowMs())!,
    },
  }));
  assert.equal(doneRes.status, 200);
  assert.equal((doneRes.body as Record<string, unknown>).mfaRequired, false);
  assert.ok(doneRes.setSessionToken);

  // Kill-switch route: no platform grant -> 403, grant -> toggle.
  await assert.rejects(
    find("POST", "/api/v1/identity/kill-switch").handler(ctxFor({
      accountId: "ops-1", body: { flag: "registration", enabled: false, reason: "x" },
    })),
    (e: unknown) => e instanceof IdentityError && e.code === "PERMISSION_DENIED");
  const toggled = await find("POST", "/api/v1/identity/kill-switch").handler(ctxFor({
    accountId: "ops-1",
    platformPermissions: ["platform.kill_switch.toggle"],
    body: { flag: "registration", enabled: false, reason: "incident" },
  }));
  assert.equal(toggled.status, 200);
  assert.equal(ctx.service.killSwitch.isEnabled("registration"), false);
  const snapshot = await find("GET", "/api/v1/identity/kill-switch").handler(ctxFor({
    accountId: "ops-1", platformPermissions: ["platform.audit.read"],
  }));
  assert.equal(
    (snapshot.body as { flags: Record<string, boolean> }).flags.registration,
    false);

  const terms = await find("GET", "/api/v1/identity/terms").handler(ctxFor());
  assert.deepEqual(terms.body, {
    version: "v1", placeholder: true,
    consentKind: "placeholder-consent", contentRef: null,
    contentHash: null, acceptedVersions: ["v1"],
  });
});

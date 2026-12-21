import assert from "node:assert/strict";
import { test } from "node:test";
import { IdentityError } from "./errors.ts";
import {
  InMemoryIdentityMailQueue,
  InMemoryIdentityRepository,
} from "./memory-repository.ts";
import { identityRoutes } from "./routes.ts";
import { hashToken, PRODUCTION_SCRYPT_PARAMS, SCRYPT_PARAMS } from "./secrets.ts";
import { IdentityService } from "./service.ts";
import { DEFAULT_IDENTITY_CONFIG } from "./types.ts";

const NOW = new Date("2026-12-20T00:00:00.000Z");

function makeService(overrides: Partial<ConstructorParameters<typeof IdentityService>[0]> = {}) {
  let seq = 0;
  const repo = new InMemoryIdentityRepository();
  const service = new IdentityService({
    repo,
    now: () => new Date(NOW),
    newId: () => `id-${++seq}`,
    ...overrides,
  });
  return { repo, service };
}

/**
 * Login that must issue a session (SEC-35): accounts in these tests
 * have no MFA unless a test enrolls it, so a challenge answer here
 * is a failure, not a shape to thread through every assertion.
 */
async function loginOk(
  service: IdentityService,
  ...args: Parameters<IdentityService["login"]>
) {
  const result = await service.login(...args);
  if (result.mfaRequired) {
    throw new Error("expected a session, got an MFA challenge");
  }
  return result;
}

const valid = {
  email: "Midul@Example.com",
  handle: "midul_h",
  displayName: "Midul",
  password: "correct horse battery",
  dateOfBirth: "2000-01-15",
  termsAccepted: true,
  termsVersion: "v1",
};

/** Test mailer, clearly a fake: captures what would have been sent. */
function capturingMailer() {
  const sent = {
    verification: [] as { email: string; token: string }[],
    recovery: [] as { email: string; token: string }[],
    existing: [] as string[],
  };
  const mailer = {
    sendVerificationEmail: async (email: string, token: string) => {
      sent.verification.push({ email, token });
    },
    sendRecoveryEmail: async (email: string, token: string) => {
      sent.recovery.push({ email, token });
    },
    sendExistingAccountEmail: async (email: string) => {
      sent.existing.push(email);
    },
  };
  return { sent, mailer };
}

/** Registration no longer returns accountId; tests read it from the repo. */
async function registeredId(
  repo: InMemoryIdentityRepository,
  email: string = valid.email,
): Promise<string> {
  const account = await repo.findAccountByEmail(email.trim().toLowerCase());
  assert.ok(account, `no account stored for ${email}`);
  return account.id;
}

async function expectCode(promise: Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(promise, (err: unknown) => {
    assert.ok(err instanceof IdentityError, `expected IdentityError, got ${String(err)}`);
    assert.equal(err.code, code);
    assert.ok(err.messageBn.length > 0);
    return true;
  });
}

test("register creates one pending account, honest unverified state without a mailer", async () => {
  const { repo, service } = makeService();
  const result = await service.register(valid);
  // Acceptance shape only: no accountId, no handle (design 2.5).
  assert.deepEqual(result, {
    accepted: true,
    emailVerified: false,
    verificationDelivery: "not_configured",
    terms: {
      version: "v1", placeholder: true,
      consentKind: "placeholder-consent", contentHash: null,
    },
  });
  const account = await repo.findAccountByEmail("midul@example.com");
  assert.ok(account);
  assert.equal(account.status, "pending_verification");
  assert.equal(account.emailVerified, false);
  assert.equal(account.verificationLevel, "none");
  assert.equal(account.termsVersion, "v1");
  // Raised scrypt work factor for new hashes (design 2.2). The production
  // parameters are asserted unconditionally; the stored hash carries the
  // effective parameters, which are cheaper only under the explicit
  // test-only fast-hash opt-in (tools/test-setup.mjs). CI's
  // hashing-full-cost job runs this file without that opt-in, so the
  // scrypt$32768$8$3$ prefix is still proven end to end there.
  assert.deepEqual(PRODUCTION_SCRYPT_PARAMS, { n: 32768, r: 8, p: 3 });
  assert.ok(
    account.passwordHash.startsWith(
      `scrypt$${SCRYPT_PARAMS.n}$${SCRYPT_PARAMS.r}$${SCRYPT_PARAMS.p}$`,
    ),
    account.passwordHash,
  );
});

test("register reports queued only when a real mailer accepts, failed when it throws", async () => {
  const ok = makeService({
    mailer: {
      sendVerificationEmail: async () => {},
      sendRecoveryEmail: async () => {},
      sendExistingAccountEmail: async () => {},
    },
  });
  assert.equal((await ok.service.register(valid)).verificationDelivery, "queued");

  const bad = makeService({
    mailer: {
      sendVerificationEmail: async () => {
        throw new Error("provider down");
      },
      sendRecoveryEmail: async () => {},
      sendExistingAccountEmail: async () => {},
    },
  });
  assert.equal((await bad.service.register(valid)).verificationDelivery, "failed");
});

test("duplicate email gets the identical acceptance; an unverified phone claim blocks nobody", async () => {
  const { sent, mailer } = capturingMailer();
  const { repo, service } = makeService({ mailer });
  const fresh = await service.register({ ...valid, phone: "+8801712345678" });
  assert.deepEqual(fresh, {
    accepted: true,
    emailVerified: false,
    verificationDelivery: "queued",
    terms: {
      version: "v1", placeholder: true,
      consentKind: "placeholder-consent", contentHash: null,
    },
  });
  const before = await repo.findAccountByEmail("midul@example.com");
  assert.ok(before);

  // Same primary email, different handle/password: deep-equal answer,
  // no second account, original untouched, duplicate password useless.
  const dupEmail = await service.register({
    ...valid,
    handle: "other_h",
    password: "another strong password",
  });
  assert.deepEqual(dupEmail, fresh);
  assert.equal(await repo.findAccountByHandle("other_h"), undefined);
  const after = await repo.findAccountByEmail("midul@example.com");
  assert.equal(after!.passwordHash, before.passwordHash);
  await expectCode(
    loginOk(service, valid.email, "another strong password"),
    "AUTH_INVALID",
  );
  // The notice went to the owner's mailbox, and no verification token
  // was mailed for the duplicate.
  assert.deepEqual(sent.existing, ["midul@example.com"]);
  assert.equal(sent.verification.length, 1);

  // Same phone under a new email: the first account's phone is only an
  // unverified claim, so this registration succeeds (design 7.2) with
  // the same acceptance shape, and no "already exists" mail is sent.
  const samePhone = await service.register({
    ...valid,
    email: "other@example.com",
    handle: "other_h",
    phone: "+880 1712-345678",
  });
  assert.deepEqual(samePhone, fresh);
  assert.ok(await repo.findAccountByEmail("other@example.com"));
  assert.deepEqual(sent.existing, ["midul@example.com"]);
  assert.equal(sent.verification.length, 2);
  // Both accounts hold an unverified claim on the phone; neither owns it.
  const claims = await repo.listContactsByValue("phone", "+8801712345678");
  assert.equal(claims.length, 2);
  assert.ok(claims.every((c) => !c.verified));
  assert.equal(await repo.findVerifiedContact("phone", "+8801712345678"), undefined);
});

test("age limits 18-60 are enforced at registration", async () => {
  const { service } = makeService();
  await expectCode(
    service.register({ ...valid, dateOfBirth: "2015-01-01" }),
    "AGE_NOT_ELIGIBLE",
  );
  await expectCode(
    service.register({ ...valid, dateOfBirth: "1950-01-01" }),
    "AGE_NOT_ELIGIBLE",
  );
  const ok = await service.register({ ...valid, dateOfBirth: "2008-12-20" });
  assert.equal(ok.accepted, true);
});

test("reserved and look-alike handles are rejected", async () => {
  const { service } = makeService();
  for (const handle of ["admin", "adm1n", "admln", "student", "0ps", "support"]) {
    await expectCode(service.checkHandleAvailable(handle), "HANDLE_RESERVED");
  }
  assert.deepEqual(await service.checkHandleAvailable("rahim_teacher"), {
    handle: "rahim_teacher",
    available: true,
  });
});

test("taken handle is reported", async () => {
  const { service } = makeService();
  await service.register(valid);
  assert.equal((await service.checkHandleAvailable("midul_h")).available, false);
  await expectCode(
    service.register({ ...valid, email: "x@example.com" }),
    "HANDLE_TAKEN",
  );
});

test("login issues a session; token is stored only as a hash", async () => {
  const { repo, service } = makeService();
  await service.register(valid);
  const accountId = await registeredId(repo);
  const login = await loginOk(service, "midul@example.com", valid.password, "phone");
  assert.equal(login.accountId, accountId);
  const stored = await repo.listSessions(accountId);
  assert.equal(stored.length, 1);
  assert.notEqual(stored[0]!.tokenHash, login.sessionToken);
  assert.equal(stored[0]!.tokenHash.length, 64);
  const auth = await service.authenticate(login.sessionToken);
  assert.equal(auth.accountId, accountId);
});

test("wrong password and unknown email give the same generic error", async () => {
  const { service } = makeService();
  await service.register(valid);
  await expectCode(loginOk(service, valid.email, "wrong password!"), "AUTH_INVALID");
  await expectCode(loginOk(service, "nobody@example.com", valid.password), "AUTH_INVALID");
});

test("repeated failures lock login temporarily, then it recovers", async () => {
  let clock = new Date(NOW);
  const { service } = makeService({
    now: () => new Date(clock),
    config: { maxFailedLogins: 3, lockoutMs: 60_000 },
  });
  await service.register(valid);
  for (let i = 0; i < 3; i++) {
    await expectCode(loginOk(service, valid.email, "wrong password!"), "AUTH_INVALID");
  }
  await expectCode(loginOk(service, valid.email, valid.password), "LOGIN_LOCKED");
  clock = new Date(clock.getTime() + 61_000);
  const login = await loginOk(service, valid.email, valid.password);
  assert.ok(login.sessionToken);
});

test("revoked session fails immediately; other accounts' sessions are invisible", async () => {
  const { repo, service } = makeService();
  await service.register(valid);
  await service.register({ ...valid, email: "b@example.com", handle: "user_b" });
  const aId = await registeredId(repo);
  const bId = await registeredId(repo, "b@example.com");
  const loginA = await loginOk(service, valid.email, valid.password);
  await expectCode(service.revokeSession(bId, loginA.sessionId), "SESSION_REVOKED");
  await service.revokeSession(aId, loginA.sessionId);
  await expectCode(service.authenticate(loginA.sessionToken), "SESSION_REVOKED");
  const sessions = await service.listSessions(aId);
  assert.equal(sessions[0]!.revoked, true);
});

test("expired session is rejected", async () => {
  let clock = new Date(NOW);
  const { service } = makeService({
    now: () => new Date(clock),
    // Login without rememberMe uses the short lifetime (design 2.3).
    config: { sessionTtlMs: 1000, shortSessionTtlMs: 1000 },
  });
  await service.register(valid);
  const login = await loginOk(service, valid.email, valid.password);
  clock = new Date(clock.getTime() + 2000);
  await expectCode(service.authenticate(login.sessionToken), "SESSION_REVOKED");
});

test("recovery is single-use, resets password and revokes all sessions", async () => {
  const sent: string[] = [];
  const { service } = makeService({
    mailer: {
      sendVerificationEmail: async () => {},
      sendRecoveryEmail: async (_email, token) => {
        sent.push(token);
      },
      sendExistingAccountEmail: async () => {},
    },
  });
  await service.register(valid);
  const login = await loginOk(service, valid.email, valid.password);
  const request = await service.requestRecovery(valid.email);
  // "accepted", never "queued": the send happens later, from the queue,
  // so neither shape nor timing can reveal whether the account exists.
  assert.equal(request.delivery, "accepted");
  assert.equal(sent.length, 0);
  assert.equal(await service.drainMailQueue(), 1);
  assert.equal(sent.length, 1);
  await service.consumeRecovery(sent[0], "a brand new password");
  await expectCode(service.authenticate(login.sessionToken), "SESSION_REVOKED");
  await expectCode(loginOk(service, valid.email, valid.password), "AUTH_INVALID");
  assert.ok((await loginOk(service, valid.email, "a brand new password")).sessionToken);
  await expectCode(service.consumeRecovery(sent[0], "another new password"), "RECOVERY_INVALID");
});

test("recovery request does not reveal whether the account exists", async () => {
  const { service } = makeService();
  const unknown = await service.requestRecovery("ghost@example.com");
  assert.equal(unknown.accepted, true);
  assert.equal(unknown.delivery, "not_configured");
});

test("backup codes need step-up, are single-use, and reissue invalidates the old set", async () => {
  const { repo, service } = makeService();
  await service.register(valid);
  const accountId = await registeredId(repo);
  await expectCode(service.issueBackupCodes(accountId, "wrong password!"), "AUTH_INVALID");
  const codes = await service.issueBackupCodes(accountId, valid.password);
  assert.equal(codes.length, 10);
  await service.consumeBackupCode(accountId, codes[0]!);
  await expectCode(service.consumeBackupCode(accountId, codes[0]!), "BACKUP_CODE_USED");
  const fresh = await service.issueBackupCodes(accountId, valid.password);
  await expectCode(service.consumeBackupCode(accountId, codes[1]!), "BACKUP_CODE_USED");
  await service.consumeBackupCode(accountId, fresh[0]!.toLowerCase());
});

test("public profile never contains private fields", async () => {
  const { sent, mailer } = capturingMailer();
  const { service } = makeService({ mailer });
  await service.register({ ...valid, phone: "+8801712345678" });
  await service.verifyEmail(sent.verification[0]!.token);
  const pub = await service.getPublicProfile("midul_h");
  const keys = Object.keys(pub);
  for (const forbidden of ["email", "phone", "dateOfBirth", "passwordHash"]) {
    assert.ok(!keys.includes(forbidden), `public profile leaked ${forbidden}`);
  }
  assert.equal(pub.avatarUrl, null);
});

test("profile patch rejects forbidden fields, accepts allowed ones", async () => {
  const { repo, service } = makeService();
  await service.register(valid);
  const accountId = await registeredId(repo);
  await expectCode(
    service.updateProfile(accountId, { verificationLevel: "enhanced" }),
    "PROFILE_FIELD_FORBIDDEN",
  );
  await expectCode(service.updateProfile(accountId, { email: "new@example.com" }), "PROFILE_FIELD_FORBIDDEN");
  const updated = await service.updateProfile(accountId, { displayName: "Midul H", locale: "en" });
  assert.equal(updated.displayName, "Midul H");
  assert.equal(updated.locale, "en");
});

test("addContact always answers the same claim shape; existence cannot be probed", async () => {
  const { repo, service } = makeService();
  await service.register({ ...valid, phone: "+8801712345678" });
  await service.register({ ...valid, email: "b@example.com", handle: "user_b" });
  const aId = await registeredId(repo);
  const bId = await registeredId(repo, "b@example.com");
  // Another account's unverified phone claim: no CONTACT_IN_USE any
  // more, just B's own unverified claim in the same four-field shape.
  const claim = await service.addContact(bId, "phone", "+8801712345678");
  assert.deepEqual(Object.keys(claim).sort(), ["id", "kind", "value", "verified"]);
  assert.equal(claim.kind, "phone");
  assert.equal(claim.value, "+8801712345678");
  assert.equal(claim.verified, false);
  // Re-adding returns the same claim; a brand-new value looks identical.
  const again = await service.addContact(bId, "phone", "+8801712345678");
  assert.equal(again.id, claim.id);
  const fresh = await service.addContact(bId, "phone", "+8801812345678");
  assert.deepEqual(Object.keys(fresh).sort(), ["id", "kind", "value", "verified"]);
  assert.equal(fresh.verified, false);
  // Own registration claim is returned as-is; wrong kind is a clean error.
  const own = await service.addContact(aId, "phone", "+8801712345678");
  assert.equal(own.verified, false);
  await expectCode(
    service.addContact(bId, "fax" as never, "+8801712345678"),
    "VALIDATION_ERROR",
  );
});

test("verification request stays pending; level is never self-raised", async () => {
  const { repo, service } = makeService();
  await service.register(valid);
  const accountId = await registeredId(repo);
  const request = await service.requestVerification(accountId, "document", "evidence-1");
  assert.equal(request.status, "pending");
  const profile = await service.getPrivateProfile(accountId);
  assert.equal(profile.verificationLevel, "none");
});

test("closure is blocked by outstanding items, otherwise closes and revokes sessions", async () => {
  const blocked = makeService({
    closureBlockers: { listBlockers: async () => ["unpaid_invoice"] },
  });
  await blocked.service.register(valid);
  const aId = await registeredId(blocked.repo);
  await expectCode(blocked.service.requestClosure(aId), "CLOSURE_BLOCKED");

  const { repo, service } = makeService();
  await service.register(valid);
  const bId = await registeredId(repo);
  const login = await loginOk(service, valid.email, valid.password);
  assert.deepEqual(await service.requestClosure(bId), { closed: true });
  await expectCode(service.authenticate(login.sessionToken), "SESSION_REVOKED");
  await expectCode(loginOk(service, valid.email, valid.password), "ACCOUNT_CLOSED");
});

test("export contains own data and no secrets", async () => {
  const { repo, service } = makeService();
  await service.register(valid);
  const accountId = await registeredId(repo);
  const data = await service.exportAccountData(accountId);
  const serialized = JSON.stringify(data);
  assert.ok(!serialized.includes("passwordHash"));
  assert.ok(!serialized.includes("tokenHash"));
  assert.ok(serialized.includes("midul@example.com"));
});

test("routes declare permissions and login sets a session cookie token", async () => {
  const { service } = makeService();
  const routes = identityRoutes(service);
  for (const route of routes) {
    assert.ok(route.path.startsWith("/api/v1/"), route.path);
    assert.ok(
      route.permission === "public" || route.permission === "authenticated" ||
      route.permission === "platform.audit.read" ||
      route.permission === "platform.kill_switch.toggle" ||
      route.permission === "platform.terms.manage");
  }
  const register = routes.find((r) => r.path === "/api/v1/identity/accounts")!;
  const created = await register.handler({
    params: {},
    body: { ...valid },
    accountId: undefined,
    requestId: "req-1",
  });
  assert.equal(created.status, 202);
  assert.deepEqual(created.body, {
    accepted: true,
    emailVerified: false,
    verificationDelivery: "not_configured",
    terms: {
      version: "v1", placeholder: true,
      consentKind: "placeholder-consent", contentHash: null,
    },
  });
  const login = routes.find((r) => r.path === "/api/v1/auth/login")!;
  const result = await login.handler({
    params: {},
    body: { email: valid.email, password: valid.password },
    accountId: undefined,
    requestId: "req-2",
  });
  assert.ok(result.setSessionToken);
  assert.ok(!JSON.stringify(result.body).includes(result.setSessionToken!));
});

test("logout route revokes the current session and clears the cookie", async () => {
  const { repo, service } = makeService();
  const routes = identityRoutes(service);
  await service.register(valid);
  const accountId = await registeredId(repo);
  const login = await loginOk(service, valid.email, valid.password);
  const logout = routes.find((r) => r.path === "/api/v1/auth/logout")!;
  assert.equal(logout.permission, "authenticated");
  const result = await logout.handler({
    params: {}, body: {}, accountId, sessionId: login.sessionId, requestId: "req-out",
  });
  assert.equal(result.status, 200);
  assert.equal(result.clearSessionCookie, true);
  await expectCode(service.authenticate(login.sessionToken), "SESSION_REVOKED");
  // Without a verified session id there is nothing to log out.
  await expectCode(
    logout.handler({ params: {}, body: {}, accountId, requestId: "req-out-2" }),
    "SESSION_REVOKED",
  );
  // Register alias shares the canonical handler rules.
  const alias = routes.find((r) => r.path === "/api/v1/auth/register")!;
  assert.equal(alias.permission, "public");
});

test("verification token is stored only as a SHA-256 hash, never plaintext", async () => {
  const { sent, mailer } = capturingMailer();
  const { repo, service } = makeService({ mailer });
  await service.register(valid);
  assert.equal(sent.verification.length, 1);
  const token = sent.verification[0]!.token;
  const record = await repo.findEmailVerificationByHash(hashToken(token));
  assert.ok(record);
  assert.equal(record.tokenHash, hashToken(token));
  assert.equal(record.tokenHash.length, 64);
  assert.notEqual(record.tokenHash, token);
  assert.equal(record.email, "midul@example.com");
  assert.equal(record.usedAt, undefined);
  assert.equal(record.supersededAt, undefined);
  // The mailer accepted it during registration, so it is delivered.
  assert.equal(record.state, "delivered");
  // The plaintext token is not findable as a stored hash, and does not
  // appear anywhere in the stored record.
  assert.equal(await repo.findEmailVerificationByHash(token), undefined);
  assert.ok(!JSON.stringify(record).includes(token));
});

test("verifyEmail activates the account, verifies the contact, raises level to contact", async () => {
  const { sent, mailer } = capturingMailer();
  const { repo, service } = makeService({ mailer });
  await service.register(valid);
  const accountId = await registeredId(repo);
  // Pending accounts can sign in, but the result says unverified plainly.
  const pendingLogin = await loginOk(service, valid.email, valid.password);
  assert.equal(pendingLogin.emailVerified, false);

  assert.deepEqual(await service.verifyEmail(sent.verification[0]!.token), {
    verified: true,
  });
  const account = await repo.findAccountById(accountId);
  assert.equal(account!.status, "active");
  assert.equal(account!.emailVerified, true);
  assert.equal(account!.verificationLevel, "contact");
  const contacts = await repo.listContacts(accountId);
  const emailContact = contacts.find((c) => c.kind === "email");
  assert.equal(emailContact!.verified, true);
  const record = await repo.findEmailVerificationByHash(
    hashToken(sent.verification[0]!.token),
  );
  assert.ok(record!.usedAt);
  const login = await loginOk(service, valid.email, valid.password);
  assert.equal(login.emailVerified, true);
});

test("verification token is single-use; reuse fails like every other bad token", async () => {
  const { sent, mailer } = capturingMailer();
  const { service } = makeService({ mailer });
  await service.register(valid);
  const token = sent.verification[0]!.token;
  await service.verifyEmail(token);
  await expectCode(service.verifyEmail(token), "VERIFICATION_INVALID");
});

test("unknown, expired and superseded tokens all fail with the identical error", async () => {
  let clock = new Date(NOW);
  const { sent, mailer } = capturingMailer();
  const { service } = makeService({
    mailer,
    now: () => new Date(clock),
    config: { verificationTtlMs: 60_000 },
  });
  await service.register(valid);
  const firstToken = sent.verification[0]!.token;

  const failures: unknown[] = [];
  const collect = async (promise: Promise<unknown>) => {
    try {
      await promise;
      assert.fail("expected VERIFICATION_INVALID");
    } catch (err) {
      failures.push(err);
    }
  };
  // Unknown token.
  await collect(service.verifyEmail("not-a-real-token-at-all"));
  await collect(service.verifyEmail(""));
  await collect(service.verifyEmail(undefined));
  // Superseded: resend queues a job; draining sends the new token and
  // only then does the first token die.
  await service.resendVerification(valid.email);
  await service.drainMailQueue();
  await collect(service.verifyEmail(firstToken));
  // Expired: the live token outlives its configured TTL.
  const liveToken = sent.verification[1]!.token;
  clock = new Date(clock.getTime() + 61_000);
  await collect(service.verifyEmail(liveToken));

  assert.equal(failures.length, 5);
  for (const err of failures) {
    assert.ok(err instanceof IdentityError);
    assert.equal(err.code, "VERIFICATION_INVALID");
    assert.equal(err.status, 400);
    assert.equal(err.message, (failures[0] as IdentityError).message);
    assert.equal(err.messageBn, (failures[0] as IdentityError).messageBn);
    assert.equal(err.details, undefined);
  }
});

test("resend supersedes the old token; the new token verifies", async () => {
  const { sent, mailer } = capturingMailer();
  const { repo, service } = makeService({ mailer });
  await service.register(valid);
  const oldToken = sent.verification[0]!.token;
  const resent = await service.resendVerification("  MIDUL@example.com ");
  assert.deepEqual(resent, {
    accepted: true,
    emailVerified: false,
    verificationDelivery: "accepted",
  });
  // Nothing was sent inside the request; the queue job sends it.
  assert.equal(sent.verification.length, 1);
  await service.drainMailQueue();
  assert.equal(sent.verification.length, 2);
  const oldRecord = await repo.findEmailVerificationByHash(hashToken(oldToken));
  assert.ok(oldRecord!.supersededAt);
  await expectCode(service.verifyEmail(oldToken), "VERIFICATION_INVALID");
  assert.deepEqual(await service.verifyEmail(sent.verification[1]!.token), {
    verified: true,
  });
});

test("resend for unknown or already-verified email returns the same acceptance", async () => {
  const { sent, mailer } = capturingMailer();
  const { service } = makeService({ mailer });
  const unknown = await service.resendVerification("ghost@example.com");
  assert.deepEqual(unknown, {
    accepted: true,
    emailVerified: false,
    verificationDelivery: "accepted",
  });
  await service.register(valid);
  await service.verifyEmail(sent.verification[0]!.token);
  const verified = await service.resendVerification(valid.email);
  assert.deepEqual(verified, unknown);
  // Both queued jobs run silently: no extra verification mail.
  await service.drainMailQueue();
  assert.equal(sent.verification.length, 1);

  const noMailer = makeService();
  assert.deepEqual(await noMailer.service.resendVerification("ghost@example.com"), {
    accepted: true,
    emailVerified: false,
    verificationDelivery: "not_configured",
  });
});

test("registration without terms consent or version is refused", async () => {
  const { repo, service } = makeService();
  await expectCode(
    service.register({ ...valid, termsAccepted: false }),
    "VALIDATION_ERROR",
  );
  await expectCode(
    service.register({ ...valid, termsAccepted: undefined }),
    "VALIDATION_ERROR",
  );
  await expectCode(
    service.register({ ...valid, termsVersion: undefined }),
    "VALIDATION_ERROR",
  );
  await expectCode(
    service.register({ ...valid, termsVersion: "   " }),
    "VALIDATION_ERROR",
  );
  assert.equal(await repo.findAccountByEmail("midul@example.com"), undefined);
});

test("mailer failure is reported honestly and the account stays pending", async () => {
  const failing = makeService({
    mailer: {
      sendVerificationEmail: async () => {
        throw new Error("provider down");
      },
      sendRecoveryEmail: async () => {},
      sendExistingAccountEmail: async () => {
        throw new Error("provider down");
      },
    },
  });
  const result = await failing.service.register(valid);
  assert.equal(result.verificationDelivery, "failed");
  const account = await failing.repo.findAccountByEmail("midul@example.com");
  assert.equal(account!.status, "pending_verification");
  assert.equal(account!.emailVerified, false);
  // A duplicate under the same failing provider reports the same state.
  const duplicate = await failing.service.register({ ...valid, handle: "other_h" });
  assert.deepEqual(duplicate, result);

  const absent = makeService();
  const noMailer = await absent.service.register(valid);
  assert.equal(noMailer.verificationDelivery, "not_configured");
  const pending = await absent.repo.findAccountByEmail("midul@example.com");
  assert.equal(pending!.status, "pending_verification");
});

test("weak, repeated and identity-containing passwords are rejected", async () => {
  const { service } = makeService();
  for (const password of [
    "short",
    "password123",
    "aaaaaaaaaaaa",
    "midul-forever-1", // contains the email local part
    "MIDUL_H-forever", // contains the handle
    "x".repeat(129),
  ]) {
    await expectCode(service.register({ ...valid, password }), "VALIDATION_ERROR");
  }
});

test("registration is atomic: a failed insert leaves no half account", async () => {
  const { repo, service } = makeService();
  const original = repo.insertRegistration.bind(repo);
  let failOnce = true;
  repo.insertRegistration = async (bundle) => {
    if (failOnce) {
      failOnce = false;
      throw new Error("storage unavailable");
    }
    return original(bundle);
  };
  await assert.rejects(service.register(valid), /storage unavailable/);
  assert.equal(await repo.findAccountByEmail("midul@example.com"), undefined);
  assert.equal(await repo.findAccountByHandle("midul_h"), undefined);
  assert.equal((await repo.listContactsByValue("email", "midul@example.com")).length, 0);
  // The same registration succeeds cleanly afterwards.
  assert.equal((await service.register(valid)).accepted, true);
  assert.ok(await repo.findAccountByEmail("midul@example.com"));
});

test("repository insertRegistration enforces uniqueness all-or-nothing", async () => {
  const { repo, service } = makeService();
  await service.register(valid);
  const account = await repo.findAccountByEmail("midul@example.com");
  assert.ok(account);
  // A bundle reusing the email must store nothing at all.
  await expectCode(
    repo.insertRegistration({
      account: { ...account, id: "id-other", handle: "other_h" },
      profile: {
        accountId: "id-other",
        displayName: "Other",
        bio: "",
        locale: "bn",
        avatarUrl: null,
        updatedAt: account.createdAt,
      },
      contacts: [],
      emailVerification: {
        id: "id-other-verification",
        accountId: "id-other",
        email: account.email,
        tokenHash: hashToken("other-token"),
        state: "delivered",
        createdAt: account.createdAt,
        expiresAt: account.createdAt,
        usedAt: undefined,
        supersededAt: undefined,
      },
    }),
    "IDENTITY_DUPLICATE",
  );
  assert.equal(await repo.findAccountById("id-other"), undefined);
  assert.equal(
    await repo.findEmailVerificationByHash(hashToken("other-token")),
    undefined,
  );
});

test("second recovery request kills the first token; reset kills all tokens", async () => {
  const { sent, mailer } = capturingMailer();
  const { repo, service } = makeService({ mailer });
  await service.register(valid);
  const accountId = await registeredId(repo);
  await service.requestRecovery(valid.email);
  await service.drainMailQueue();
  await service.requestRecovery(valid.email);
  await service.drainMailQueue();
  assert.equal(sent.recovery.length, 2);
  await expectCode(
    service.consumeRecovery(sent.recovery[0]!.token, "a brand new password"),
    "RECOVERY_INVALID",
  );
  // An extra live token planted directly must also die at reset.
  await repo.insertRecoveryTokenCandidate(
    {
      id: "id-planted",
      accountId,
      tokenHash: hashToken("planted-recovery-token"),
      state: "candidate",
      createdAt: NOW.toISOString(),
      expiresAt: new Date(NOW.getTime() + 3_600_000).toISOString(),
      usedAt: undefined,
      invalidatedAt: undefined,
    },
    NOW.toISOString(),
  );
  await service.consumeRecovery(sent.recovery[1]!.token, "a brand new password");
  await expectCode(
    service.consumeRecovery("planted-recovery-token", "another new password"),
    "RECOVERY_INVALID",
  );
  await expectCode(
    service.consumeRecovery(sent.recovery[1]!.token, "another new password"),
    "RECOVERY_INVALID",
  );
});

test("avatarUrl accepts only null or a clean https URL", async () => {
  const { repo, service } = makeService();
  await service.register(valid);
  const accountId = await registeredId(repo);
  for (const avatarUrl of [
    "javascript:alert(1)",
    "data:image/png;base64,AAAA",
    "http://example.com/a.png",
    "https://user:pass@example.com/a.png",
    "",
    42,
  ]) {
    await expectCode(service.updateProfile(accountId, { avatarUrl }), "VALIDATION_ERROR");
  }
  const withPhoto = await service.updateProfile(accountId, {
    avatarUrl: "https://example.com/a.png",
  });
  assert.equal(withPhoto.avatarUrl, "https://example.com/a.png");
  const cleared = await service.updateProfile(accountId, { avatarUrl: null });
  assert.equal(cleared.avatarUrl, null);
});

test("closed account verification token no longer works", async () => {
  const { sent, mailer } = capturingMailer();
  const { repo, service } = makeService({ mailer });
  await service.register(valid);
  const accountId = await registeredId(repo);
  await service.requestClosure(accountId);
  await expectCode(
    service.verifyEmail(sent.verification[0]!.token),
    "VERIFICATION_INVALID",
  );
  const account = await repo.findAccountById(accountId);
  assert.equal(account!.status, "closed");
  assert.equal(account!.emailVerified, false);
});

test("resend and recovery hide mailer failure: known and unknown answers are deep-equal", async () => {
  // Mailer that works for registration, then records the attempt (and
  // token) and throws, like a provider that went down. The answers must
  // not leak existence, and the failed sends must not kill live links.
  let down = false;
  const attempts = { verification: [] as string[], recovery: [] as string[] };
  const { repo, service } = makeService({
    mailer: {
      sendVerificationEmail: async (_email, token) => {
        attempts.verification.push(token);
        if (down) throw new Error("provider down");
      },
      sendRecoveryEmail: async (_email, token) => {
        attempts.recovery.push(token);
        if (down) throw new Error("provider down");
      },
      sendExistingAccountEmail: async () => {
        if (down) throw new Error("provider down");
      },
    },
  });
  assert.equal((await service.register(valid)).verificationDelivery, "queued");
  const accountId = await registeredId(repo);
  const registerToken = attempts.verification[0]!;

  down = true;
  const unknownResend = await service.resendVerification("ghost@example.com");
  const knownResend = await service.resendVerification(valid.email);
  assert.deepEqual(knownResend, unknownResend);
  assert.deepEqual(knownResend, {
    accepted: true,
    emailVerified: false,
    verificationDelivery: "accepted",
  });
  // The send is attempted only inside the queue job, for the known
  // email only; the unknown job runs silently.
  assert.equal(attempts.verification.length, 1);
  await service.drainMailQueue();
  assert.equal(attempts.verification.length, 2);
  // The failed candidate token is dead, the delivered register token
  // still works (design 7.4 / P2-3).
  await expectCode(service.verifyEmail(attempts.verification[1]!), "VERIFICATION_INVALID");
  assert.deepEqual(await service.verifyEmail(registerToken), { verified: true });

  const unknownRecovery = await service.requestRecovery("ghost@example.com");
  const knownRecovery = await service.requestRecovery(valid.email);
  assert.deepEqual(knownRecovery, unknownRecovery);
  assert.deepEqual(knownRecovery, { accepted: true, delivery: "accepted" });
  await service.drainMailQueue();
  assert.equal(attempts.recovery.length, 1);
  await expectCode(
    service.consumeRecovery(attempts.recovery[0]!, "a brand new password"),
    "RECOVERY_INVALID",
  );

  // Already-verified and closed accounts answer identically too, and
  // their jobs send nothing.
  assert.deepEqual(await service.resendVerification(valid.email), unknownResend);
  await service.requestClosure(accountId);
  assert.deepEqual(await service.resendVerification(valid.email), unknownResend);
  assert.deepEqual(await service.requestRecovery(valid.email), unknownRecovery);
  await service.drainMailQueue();
  assert.equal(attempts.verification.length, 2);
  assert.equal(attempts.recovery.length, 1);

  // Without a mailer both sides honestly report "not_configured", and
  // nothing is queued that could kill a live token later.
  const noMailer = makeService();
  await noMailer.service.register(valid);
  const knownNoMailerResend = await noMailer.service.resendVerification(valid.email);
  const unknownNoMailerResend =
    await noMailer.service.resendVerification("ghost@example.com");
  assert.deepEqual(knownNoMailerResend, unknownNoMailerResend);
  assert.equal(knownNoMailerResend.verificationDelivery, "not_configured");
  const knownNoMailerRecovery = await noMailer.service.requestRecovery(valid.email);
  const unknownNoMailerRecovery =
    await noMailer.service.requestRecovery("ghost@example.com");
  assert.deepEqual(knownNoMailerRecovery, unknownNoMailerRecovery);
  assert.deepEqual(knownNoMailerRecovery, {
    accepted: true,
    delivery: "not_configured",
  });
  assert.equal(await noMailer.service.drainMailQueue(), 0);
});

// ---------------------------------------------------------------------------
// Security return cycle (design section 7): P1-1 .. P1-4 and this cycle's P2.
// ---------------------------------------------------------------------------

test("P1-1: claiming a victim's email and phone cannot block their registration", async () => {
  const { sent, mailer } = capturingMailer();
  const { repo, service } = makeService({ mailer });
  const attackerAnswer = await service.register({
    ...valid,
    email: "attacker@example.com",
    handle: "attacker_h",
  });
  const attackerId = await registeredId(repo, "attacker@example.com");

  // The attacker claims the victim's email and phone as unverified
  // contacts. Every answer is the same four-field claim shape.
  const emailClaim = await service.addContact(attackerId, "email", "victim@example.com");
  const phoneClaim = await service.addContact(attackerId, "phone", "+8801912345678");
  for (const claim of [emailClaim, phoneClaim]) {
    assert.deepEqual(Object.keys(claim).sort(), ["id", "kind", "value", "verified"]);
    assert.equal(claim.verified, false);
  }
  // The claim carries an expiry internally, never in the answer.
  const storedClaim = (await repo.listContacts(attackerId)).find(
    (c) => c.id === emailClaim.id,
  );
  assert.ok(storedClaim!.claimExpiresAt);
  assert.equal(storedClaim!.claimInvalidatedAt, undefined);

  // Pending accounts have no public profile (P2-4) and the victim's
  // registration succeeds with the identical acceptance shape.
  const victimAnswer = await service.register({
    ...valid,
    email: "victim@example.com",
    handle: "victim_h",
    phone: "+8801912345678",
  });
  assert.deepEqual(victimAnswer, attackerAnswer);
  const victim = await repo.findAccountByEmail("victim@example.com");
  assert.ok(victim);
  assert.equal(victim.status, "pending_verification");
  await expectCode(service.getPublicProfile("victim_h"), "ACCOUNT_NOT_FOUND");
  await expectCode(service.getPublicProfile("no_such_handle"), "ACCOUNT_NOT_FOUND");

  // Adding the victim's primary email (still unverified) and, after the
  // victim verifies, their verified email both answer the same claim
  // shape — no existence oracle through addContact.
  const primaryClaim = await service.addContact(attackerId, "email", "victim@example.com");
  assert.equal(primaryClaim.id, emailClaim.id);
  const victimToken = sent.verification.find((v) => v.email === "victim@example.com")!.token;
  await service.verifyEmail(victimToken);
  const verifiedClaim = await service.addContact(attackerId, "email", "victim@example.com");
  assert.deepEqual(
    { ...verifiedClaim, id: emailClaim.id },
    { id: emailClaim.id, kind: "email", value: "victim@example.com", verified: false },
  );
  // Internally the attacker's claim is now invalidated and can never
  // become ownership; the row stays (no signal to the claimant), and
  // the victim's profile is public now that the account is active.
  const afterClaim = (await repo.listContacts(attackerId)).find(
    (c) => c.id === emailClaim.id,
  );
  assert.ok(afterClaim!.claimInvalidatedAt);
  assert.equal((await service.getPublicProfile("victim_h")).handle, "victim_h");
  const verifiedOwner = await repo.findVerifiedContact("email", "victim@example.com");
  assert.equal(verifiedOwner!.accountId, victim.id);
});

test("P1-1: a verified email or phone contact blocks registration with the same acceptance", async () => {
  const { sent, mailer } = capturingMailer();
  const { repo, service } = makeService({ mailer });
  const fresh = await service.register({ ...valid, phone: "+8801712345678" });
  const ownerId = await registeredId(repo);
  // Simulate ownership proof for the phone and for a second email
  // (the phone/second-email verification flows arrive in later steps;
  // here the verified rows are planted through the repository).
  const phoneContact = (await repo.listContacts(ownerId)).find((c) => c.kind === "phone")!;
  phoneContact.verified = true;
  phoneContact.claimExpiresAt = undefined;
  await repo.updateContact(phoneContact);
  await repo.insertContact({
    id: "id-verified-email",
    accountId: ownerId,
    kind: "email",
    value: "second@example.com",
    verified: true,
    createdAt: NOW.toISOString(),
    claimExpiresAt: undefined,
    claimInvalidatedAt: undefined,
  });

  // Verified phone: same acceptance, no account, notice to the owner.
  const byPhone = await service.register({
    ...valid,
    email: "newcomer@example.com",
    handle: "newcomer_h",
    phone: "+8801712345678",
  });
  assert.deepEqual(byPhone, fresh);
  assert.equal(await repo.findAccountByEmail("newcomer@example.com"), undefined);
  // Verified second email as primary: same acceptance, no account.
  const byEmail = await service.register({
    ...valid,
    email: "second@example.com",
    handle: "newcomer_h",
  });
  assert.deepEqual(byEmail, fresh);
  assert.equal(await repo.findAccountByEmail("second@example.com"), undefined);
  assert.deepEqual(sent.existing, ["midul@example.com", "midul@example.com"]);
  assert.equal(sent.verification.length, 1);
});

test("P1-2: the same verification token raced many times succeeds exactly once", async () => {
  const { sent, mailer } = capturingMailer();
  const { repo, service } = makeService({ mailer });
  await service.register(valid);
  const token = sent.verification[0]!.token;
  const results = await Promise.allSettled(
    Array.from({ length: 8 }, () => service.verifyEmail(token)),
  );
  const wins = results.filter((r) => r.status === "fulfilled");
  const losses = results.filter((r) => r.status === "rejected");
  assert.equal(wins.length, 1);
  assert.equal(losses.length, 7);
  for (const loss of losses) {
    assert.ok(loss.status === "rejected" && loss.reason instanceof IdentityError);
    assert.equal((loss.reason as IdentityError).code, "VERIFICATION_INVALID");
    assert.equal((loss.reason as IdentityError).details, undefined);
  }
  const account = await repo.findAccountByEmail("midul@example.com");
  assert.equal(account!.status, "active");
  assert.equal(account!.emailVerified, true);
});

test("P1-2: the same recovery token raced with different passwords succeeds exactly once", async () => {
  const { sent, mailer } = capturingMailer();
  const { service } = makeService({ mailer });
  await service.register(valid);
  await service.requestRecovery(valid.email);
  await service.drainMailQueue();
  const token = sent.recovery[0]!.token;
  const passwords = [
    "winner password alpha",
    "winner password bravo",
    "winner password charlie",
    "winner password delta",
  ];
  const results = await Promise.allSettled(
    passwords.map((password) => service.consumeRecovery(token, password)),
  );
  const winIndexes = results
    .map((r, i) => (r.status === "fulfilled" ? i : -1))
    .filter((i) => i >= 0);
  assert.equal(winIndexes.length, 1);
  for (const result of results) {
    if (result.status === "rejected") {
      assert.ok(result.reason instanceof IdentityError);
      assert.equal((result.reason as IdentityError).code, "RECOVERY_INVALID");
    }
  }
  // The stored password is the winner's, and only the winner's.
  const login = await loginOk(service, valid.email, passwords[winIndexes[0]!]!);
  assert.ok(login.sessionToken);
});

test("P1-2: the same backup code raced many times succeeds exactly once", async () => {
  const { repo, service } = makeService();
  await service.register(valid);
  const accountId = await registeredId(repo);
  const codes = await service.issueBackupCodes(accountId, valid.password);
  const results = await Promise.allSettled(
    Array.from({ length: 6 }, () => service.consumeBackupCode(accountId, codes[0]!)),
  );
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.filter((r) => r.status === "rejected").length, 5);
  for (const result of results) {
    if (result.status === "rejected") {
      assert.ok(result.reason instanceof IdentityError);
      assert.equal((result.reason as IdentityError).code, "BACKUP_CODE_USED");
    }
  }
});

test("P1-3: resend and recovery answers never wait for a slow mailer, known or unknown", async () => {
  let slow = false;
  let release: (() => void) | undefined;
  const sentTo: string[] = [];
  const gate = () =>
    slow
      ? new Promise<void>((resolve) => {
          release = resolve;
        })
      : Promise.resolve();
  const { service } = makeService({
    mailer: {
      sendVerificationEmail: async (email) => {
        sentTo.push(`verify:${email}`);
        await gate();
      },
      sendRecoveryEmail: async (email) => {
        sentTo.push(`recovery:${email}`);
        await gate();
      },
      sendExistingAccountEmail: async () => {},
    },
  });
  await service.register(valid);
  sentTo.length = 0;
  slow = true;

  // If either answer waited for the mailer, this race would time out:
  // the mailer only releases when the test lets it.
  const within = async <T>(promise: Promise<T>): Promise<T> => {
    const timeout = new Promise<never>((_resolve, reject) =>
      setTimeout(() => reject(new Error("answer waited for the mailer")), 2000),
    );
    return Promise.race([promise, timeout]);
  };
  const knownResend = await within(service.resendVerification(valid.email));
  const unknownResend = await within(service.resendVerification("ghost@example.com"));
  assert.deepEqual(knownResend, unknownResend);
  const knownRecovery = await within(service.requestRecovery(valid.email));
  const unknownRecovery = await within(service.requestRecovery("ghost@example.com"));
  assert.deepEqual(knownRecovery, unknownRecovery);
  // Nothing was sent inside any of the four requests.
  assert.deepEqual(sentTo, []);

  // Draining runs the jobs: mail goes only to the known email, once
  // per kind, after the slow mailer is released.
  slow = false;
  release?.();
  assert.equal(await service.drainMailQueue(), 4);
  assert.deepEqual(sentTo.sort(), [
    "recovery:midul@example.com",
    "verify:midul@example.com",
  ]);
});

test("P1-3: pending jobs merge, hold no token, and queue failure stays invisible", async () => {
  const queue = new InMemoryIdentityMailQueue();
  const { sent, mailer } = capturingMailer();
  const { service } = makeService({ mailer, mailQueue: queue });
  await service.register(valid);
  for (let i = 0; i < 5; i++) await service.resendVerification(valid.email);
  assert.equal(queue.pendingCount, 1);
  // The queue holds intent only: kind + email, no token anywhere.
  assert.deepEqual(queue.pendingJobs(), [
    { kind: "resend_verification", email: "midul@example.com" },
  ]);
  assert.equal(await service.drainMailQueue(), 1);
  // Register mail + exactly one resend mail, however often it was asked.
  assert.equal(sent.verification.length, 2);

  // A failing queue: known and unknown still answer identically, and
  // the failure surfaces only through the internal observation path.
  const errors: unknown[] = [];
  const failing = makeService({
    mailer,
    mailQueue: {
      enqueue: async () => {
        throw new Error("queue down");
      },
      drain: async () => 0,
    },
    onMailJobError: (error) => errors.push(error),
  });
  await failing.service.register(valid);
  const known = await failing.service.resendVerification(valid.email);
  const unknown = await failing.service.resendVerification("ghost@example.com");
  assert.deepEqual(known, unknown);
  assert.equal(known.verificationDelivery, "accepted");
  assert.equal(errors.length, 2);
});

test("P1-3/P2-3: no mailer or a failing mailer never kills the delivered link", async () => {
  let down = false;
  const attempts = { verification: [] as string[], recovery: [] as string[] };
  const { repo, service } = makeService({
    mailer: {
      sendVerificationEmail: async (_email, token) => {
        attempts.verification.push(token);
        if (down) throw new Error("provider down");
      },
      sendRecoveryEmail: async (_email, token) => {
        attempts.recovery.push(token);
        if (down) throw new Error("provider down");
      },
      sendExistingAccountEmail: async () => {},
    },
  });
  await service.register(valid);
  const registerToken = attempts.verification[0]!;
  await service.requestRecovery(valid.email);
  await service.drainMailQueue();
  const deliveredRecovery = attempts.recovery[0]!;

  // Provider down: resend + recovery jobs fail, candidates die, the
  // delivered links keep working.
  down = true;
  await service.resendVerification(valid.email);
  await service.requestRecovery(valid.email);
  await service.drainMailQueue();
  assert.equal(attempts.verification.length, 2);
  assert.equal(attempts.recovery.length, 2);
  await expectCode(service.verifyEmail(attempts.verification[1]!), "VERIFICATION_INVALID");
  await expectCode(
    service.consumeRecovery(attempts.recovery[1]!, "a brand new password"),
    "RECOVERY_INVALID",
  );

  // No provider at all (a second service over the same repository):
  // honest not_configured, nothing queued, links still alive.
  const noMailer = new IdentityService({ repo });
  assert.equal(
    (await noMailer.resendVerification(valid.email)).verificationDelivery,
    "not_configured",
  );
  assert.equal((await noMailer.requestRecovery(valid.email)).delivery, "not_configured");
  assert.equal(await noMailer.drainMailQueue(), 0);

  assert.deepEqual(await service.verifyEmail(registerToken), { verified: true });
  await service.consumeRecovery(deliveredRecovery, "a brand new password");
  assert.ok((await loginOk(service, valid.email, "a brand new password")).sessionToken);
});

test("P1-3: a candidate token clicked before promotion works and is never revived", async () => {
  let blockResend = false;
  let release: (() => void) | undefined;
  const sent: string[] = [];
  const { service } = makeService({
    mailer: {
      sendVerificationEmail: async (_email, token) => {
        sent.push(token);
        if (blockResend) {
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        }
      },
      sendRecoveryEmail: async () => {},
      sendExistingAccountEmail: async () => {},
    },
  });
  await service.register(valid);
  blockResend = true;
  await service.resendVerification(valid.email);
  const draining = service.drainMailQueue();
  // Wait until the job has created the candidate and is inside the mailer.
  for (let i = 0; i < 100 && sent.length < 2; i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(sent.length, 2);
  // The owner clicks the new link before promotion lands: it works.
  assert.deepEqual(await service.verifyEmail(sent[1]!), { verified: true });
  release?.();
  await draining;
  // Promotion did not revive the spent token.
  await expectCode(service.verifyEmail(sent[1]!), "VERIFICATION_INVALID");
});

test("P1-3: registration mail failure cancels the candidate; resend recovers", async () => {
  let down = true;
  const attempts: string[] = [];
  const { repo, service } = makeService({
    mailer: {
      sendVerificationEmail: async (_email, token) => {
        attempts.push(token);
        if (down) throw new Error("provider down");
      },
      sendRecoveryEmail: async () => {},
      sendExistingAccountEmail: async () => {},
    },
  });
  const result = await service.register(valid);
  assert.equal(result.verificationDelivery, "failed");
  // The undelivered candidate token does not verify anyone.
  await expectCode(service.verifyEmail(attempts[0]!), "VERIFICATION_INVALID");
  const account = await repo.findAccountByEmail("midul@example.com");
  assert.equal(account!.status, "pending_verification");
  // Provider back: resend through the queue delivers a working token.
  down = false;
  await service.resendVerification(valid.email);
  await service.drainMailQueue();
  assert.deepEqual(await service.verifyEmail(attempts[1]!), { verified: true });
});

test("P1-4: login reveals closed/locked only after the correct password, never lockedUntil", async () => {
  const { sent, mailer } = capturingMailer();
  const { repo, service } = makeService({
    mailer,
    config: { maxFailedLogins: 1, lockoutMs: 60_000 },
  });
  await service.register(valid);
  await service.register({ ...valid, email: "closed@example.com", handle: "closed_h" });
  const closedId = await registeredId(repo, "closed@example.com");
  await service.requestClosure(closedId);

  const failures: IdentityError[] = [];
  const collect = async (promise: Promise<unknown>) => {
    try {
      await promise;
      assert.fail("expected AUTH_INVALID");
    } catch (err) {
      assert.ok(err instanceof IdentityError);
      failures.push(err);
    }
  };
  // Unknown email, wrong password on a closed account: same error.
  await collect(loginOk(service, "ghost@example.com", valid.password));
  await collect(loginOk(service, "closed@example.com", "wrong password!"));
  // One wrong password locks the active account (limit 1) with the
  // same generic error; wrong password while locked is identical too.
  await collect(loginOk(service, valid.email, "wrong password!"));
  await collect(loginOk(service, valid.email, "wrong password!"));
  assert.equal(failures.length, 4);
  for (const err of failures) {
    assert.equal(err.code, "AUTH_INVALID");
    assert.equal(err.status, failures[0]!.status);
    assert.equal(err.message, failures[0]!.message);
    assert.equal(err.messageBn, failures[0]!.messageBn);
    assert.equal(err.details, undefined);
  }
  // Correct password: status is revealed, but no lock expiry anywhere.
  await expectCode(loginOk(service, "closed@example.com", valid.password), "ACCOUNT_CLOSED");
  try {
    await loginOk(service, valid.email, valid.password);
    assert.fail("expected LOGIN_LOCKED");
  } catch (err) {
    assert.ok(err instanceof IdentityError);
    assert.equal(err.code, "LOGIN_LOCKED");
    assert.equal(err.details, undefined);
    assert.ok(!JSON.stringify(err.toBody("req")).includes("lockedUntil"));
  }
  // Recovery clears the lock immediately.
  await service.requestRecovery(valid.email);
  await service.drainMailQueue();
  await service.consumeRecovery(sent.recovery[0]!.token, "a brand new password");
  assert.ok((await loginOk(service, valid.email, "a brand new password")).sessionToken);
});

test("P1-4: lock does not extend inside the lock, escalates with a cap, success clears it", async () => {
  let clock = new Date(NOW);
  const { service } = makeService({
    now: () => new Date(clock),
    config: {
      maxFailedLogins: 1,
      lockoutMs: 1000,
      maxLockoutMs: 1500,
      failedLoginWindowMs: 60_000,
    },
  });
  await service.register(valid);
  const advance = (ms: number) => {
    clock = new Date(clock.getTime() + ms);
  };
  // First lock: 1000ms. Attempts inside it must not extend it.
  await expectCode(loginOk(service, valid.email, "wrong password!"), "AUTH_INVALID");
  advance(600);
  await expectCode(loginOk(service, valid.email, "wrong password!"), "AUTH_INVALID");
  await expectCode(loginOk(service, valid.email, valid.password), "LOGIN_LOCKED");
  advance(401); // past the original expiry, inside any extended one
  // Second lock escalates to the 1500ms cap (not 2000ms).
  await expectCode(loginOk(service, valid.email, "wrong password!"), "AUTH_INVALID");
  advance(1499);
  await expectCode(loginOk(service, valid.email, valid.password), "LOGIN_LOCKED");
  advance(2);
  assert.ok((await loginOk(service, valid.email, valid.password)).sessionToken);
  // Success cleared the escalation: the next lock is 1000ms again.
  await expectCode(loginOk(service, valid.email, "wrong password!"), "AUTH_INVALID");
  advance(1001);
  assert.ok((await loginOk(service, valid.email, valid.password)).sessionToken);
});

test("P1-4: concurrent wrong passwords are counted exactly and lock once", async () => {
  const { repo, service } = makeService({
    config: { maxFailedLogins: 5, lockoutMs: 60_000 },
  });
  await service.register(valid);
  const results = await Promise.allSettled(
    Array.from({ length: 4 }, () => loginOk(service, valid.email, "wrong password!")),
  );
  assert.ok(results.every((r) => r.status === "rejected"));
  const account = await repo.findAccountByEmail("midul@example.com");
  assert.equal(account!.failedLoginAttempts, 4);
  assert.equal(account!.lockedUntil, undefined);
  // The fifth failure trips the lock exactly once.
  await expectCode(loginOk(service, valid.email, "wrong password!"), "AUTH_INVALID");
  const locked = await repo.findAccountByEmail("midul@example.com");
  assert.equal(locked!.lockoutLevel, 1);
  assert.ok(locked!.lockedUntil);
  await expectCode(loginOk(service, valid.email, valid.password), "LOGIN_LOCKED");
});

test("P2: termsVersion must be a server-accepted version", async () => {
  const { repo, service } = makeService({
    config: { currentTermsVersion: "v2", acceptedTermsVersions: ["v2", "v1"] },
  });
  await expectCode(
    service.register({ ...valid, termsVersion: "garbage-old-v0" }),
    "VALIDATION_ERROR",
  );
  assert.equal(await repo.findAccountByEmail("midul@example.com"), undefined);
  // A still-acceptable previous version registers and is stored as-is.
  const result = await service.register({ ...valid, termsVersion: "v1" });
  assert.equal(result.accepted, true);
  const account = await repo.findAccountByEmail("midul@example.com");
  assert.equal(account!.termsVersion, "v1");
});

test("repository: failure window expires, expired/superseded consume wins nothing", async () => {
  const repo = new InMemoryIdentityRepository();
  await repo.insertAccount({
    id: "acct-1",
    email: "window@example.com",
    phone: undefined,
    handle: "window_h",
    passwordHash: "unused",
    status: "active",
    emailVerified: true,
    verificationLevel: "contact",
    dateOfBirth: "2000-01-01",
    termsVersion: "v1",
    failedLoginAttempts: 0,
    lockedUntil: undefined,
    lockoutLevel: 0,
    lastFailedLoginAt: undefined,
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
    closedAt: undefined,
  });
  const policy = {
    maxFailedLogins: 3,
    lockoutMs: 1000,
    maxLockoutMs: 5000,
    failedLoginWindowMs: 10_000,
  };
  const at = (ms: number) => new Date(NOW.getTime() + ms).toISOString();
  await repo.recordFailedLogin("acct-1", at(0), policy);
  await repo.recordFailedLogin("acct-1", at(1000), policy);
  assert.equal((await repo.findAccountById("acct-1"))!.failedLoginAttempts, 2);
  // A failure after the window starts a fresh count instead of locking.
  const outcome = await repo.recordFailedLogin("acct-1", at(20_000), policy);
  assert.equal(outcome.locked, false);
  assert.equal((await repo.findAccountById("acct-1"))!.failedLoginAttempts, 1);

  // Candidate insert cancels the previous candidate, never the
  // delivered token; expired and superseded tokens consume to nothing.
  const verification = (id: string, state: "candidate" | "delivered", expiresMs: number) => ({
    id,
    accountId: "acct-1",
    email: "window@example.com",
    tokenHash: hashToken(id),
    state,
    createdAt: NOW.toISOString(),
    expiresAt: at(expiresMs),
    usedAt: undefined,
    supersededAt: undefined,
  });
  await repo.insertEmailVerificationCandidate(verification("tok-delivered", "candidate", 60_000), at(0));
  await repo.promoteEmailVerification("tok-delivered", at(0));
  await repo.insertEmailVerificationCandidate(verification("tok-cand-1", "candidate", 60_000), at(0));
  await repo.insertEmailVerificationCandidate(verification("tok-cand-2", "candidate", 60_000), at(0));
  assert.equal(await repo.consumeEmailVerification(hashToken("tok-cand-1"), at(1000)), undefined);
  // Delivered token survived both candidate inserts and still consumes.
  assert.ok(await repo.consumeEmailVerification(hashToken("tok-delivered"), at(1000)));
  assert.equal(await repo.consumeEmailVerification(hashToken("tok-delivered"), at(1000)), undefined);
  // Expired candidate consumes to nothing.
  assert.equal(await repo.consumeEmailVerification(hashToken("tok-cand-2"), at(61_000)), undefined);
});

// ---------------------------------------------------------------------------
// Login topic (steps 0006-0010, design sections 2.1, 2.3, 2.4, 2.5):
// one-shape failure, remember-me lifetimes, audit hook, device label.
// ---------------------------------------------------------------------------

test("login: malformed email and empty password are the same AUTH_INVALID as a wrong password", async () => {
  const { repo, service } = makeService();
  await service.register(valid);
  const accountId = await registeredId(repo);

  const failures: IdentityError[] = [];
  const collect = async (promise: Promise<unknown>) => {
    try {
      await promise;
      assert.fail("expected AUTH_INVALID");
    } catch (err) {
      assert.ok(err instanceof IdentityError);
      failures.push(err);
    }
  };
  // Reference failure: right email, wrong password.
  await collect(loginOk(service, valid.email, "wrong password!"));
  // Malformed emails, including a malformed spelling of the real one,
  // a non-string and an empty one — all with the correct password.
  for (const email of [
    "not-an-email",
    "midul@example",
    "midul@@example.com",
    "midul example.com",
    "",
    "   ",
    undefined,
    null,
    42,
    {},
  ]) {
    await collect(loginOk(service, email, valid.password));
  }
  // Empty and non-string passwords on the real email.
  for (const password of ["", undefined, null, 42, {}]) {
    await collect(loginOk(service, valid.email, password));
  }
  assert.equal(failures.length, 16);
  for (const err of failures) {
    assert.equal(err.code, "AUTH_INVALID");
    assert.equal(err.status, failures[0]!.status);
    assert.equal(err.message, failures[0]!.message);
    assert.equal(err.messageBn, failures[0]!.messageBn);
    assert.equal(err.details, undefined);
  }
  // No session was issued by any of them.
  assert.equal((await repo.listSessions(accountId)).length, 0);
});

test("login: overlong password never matches, even with the correct password as prefix", async () => {
  const { repo, service } = makeService();
  await service.register(valid);
  const accountId = await registeredId(repo);
  // Correct password plus padding past the 128-char registration cap.
  const padded = valid.password + "x".repeat(200);
  assert.ok(padded.length > 128);
  await expectCode(loginOk(service, valid.email, padded), "AUTH_INVALID");
  // A huge input is refused the same way, not fed to the real hash.
  await expectCode(loginOk(service, valid.email, "y".repeat(100_000)), "AUTH_INVALID");
  // Exactly at the cap is an ordinary wrong password, same answer.
  await expectCode(loginOk(service, valid.email, "z".repeat(128)), "AUTH_INVALID");
  assert.equal((await repo.listSessions(accountId)).length, 0);
  // The real password still works afterwards.
  assert.ok((await loginOk(service, valid.email, valid.password)).sessionToken);
});

test("login: overlong and empty attempts count toward the lock like wrong passwords", async () => {
  const { service } = makeService({
    config: { maxFailedLogins: 2, lockoutMs: 60_000 },
  });
  await service.register(valid);
  await expectCode(
    loginOk(service, valid.email, valid.password + "x".repeat(200)),
    "AUTH_INVALID",
  );
  await expectCode(loginOk(service, valid.email, ""), "AUTH_INVALID");
  await expectCode(loginOk(service, valid.email, valid.password), "LOGIN_LOCKED");
});

test("login: rememberMe true gets the long lifetime, everything else the short one", async () => {
  const { repo, service } = makeService();
  await service.register(valid);
  const accountId = await registeredId(repo);
  const shortMs = 12 * 60 * 60 * 1000;
  const longMs = 30 * 24 * 60 * 60 * 1000;

  const remembered = await loginOk(service, valid.email, valid.password, "phone", {
    rememberMe: true,
  });
  assert.equal(remembered.expiresAt, new Date(NOW.getTime() + longMs).toISOString());
  assert.equal(remembered.sessionCookieMaxAgeSeconds, longMs / 1000);

  for (const rememberMe of [false, undefined, "true", 1, null, {}]) {
    const login = await loginOk(service, valid.email, valid.password, "phone", {
      rememberMe,
    });
    assert.equal(
      login.expiresAt,
      new Date(NOW.getTime() + shortMs).toISOString(),
      `rememberMe=${String(rememberMe)} must use the short lifetime`,
    );
    assert.equal(login.sessionCookieMaxAgeSeconds, shortMs / 1000);
  }
  // Absent options entirely: short lifetime too.
  const absent = await loginOk(service, valid.email, valid.password);
  assert.equal(absent.expiresAt, new Date(NOW.getTime() + shortMs).toISOString());
  assert.equal(absent.sessionCookieMaxAgeSeconds, shortMs / 1000);

  // Stored sessions state the same lifetimes the answers stated.
  const stored = await repo.listSessions(accountId);
  assert.equal(stored.length, 8);
  assert.equal(
    stored.filter((s) => s.expiresAt === remembered.expiresAt).length,
    1,
  );
  assert.equal(
    stored.filter((s) => s.expiresAt === absent.expiresAt).length,
    7,
  );
});

test("login: configured lifetimes drive both expiresAt and cookie Max-Age", async () => {
  const { service } = makeService({
    config: { sessionTtlMs: 100_000, shortSessionTtlMs: 10_000 },
  });
  await service.register(valid);
  const long = await loginOk(service, valid.email, valid.password, "web", {
    rememberMe: true,
  });
  assert.equal(long.expiresAt, new Date(NOW.getTime() + 100_000).toISOString());
  assert.equal(long.sessionCookieMaxAgeSeconds, 100);
  const short = await loginOk(service, valid.email, valid.password, "web");
  assert.equal(short.expiresAt, new Date(NOW.getTime() + 10_000).toISOString());
  assert.equal(short.sessionCookieMaxAgeSeconds, 10);
});

test("login: pending-verification account signs in with emailVerified false, plainly", async () => {
  const { repo, service } = makeService();
  await service.register(valid);
  const account = await repo.findAccountByEmail("midul@example.com");
  assert.equal(account!.status, "pending_verification");
  const login = await loginOk(service, valid.email, valid.password);
  assert.equal(login.emailVerified, false);
  assert.ok(login.sessionToken);
});

test("login: audit hook fires once per attempt, all four outcomes, no secrets", async () => {
  const events: unknown[] = [];
  const { repo, service } = makeService({
    config: { maxFailedLogins: 1, lockoutMs: 60_000 },
    onLoginEvent: (event) => {
      events.push(event);
    },
  });
  await service.register(valid);
  await service.register({ ...valid, email: "closed@example.com", handle: "closed_h" });
  const accountId = await registeredId(repo);
  const closedId = await registeredId(repo, "closed@example.com");
  await service.requestClosure(closedId);

  const login = await loginOk(service, valid.email, valid.password, "phone");
  await expectCode(loginOk(service, "ghost@example.com", valid.password, "phone"), "AUTH_INVALID");
  await expectCode(loginOk(service, "not-an-email", valid.password, "phone"), "AUTH_INVALID");
  await expectCode(loginOk(service, valid.email, "wrong password!", "phone"), "AUTH_INVALID");
  // Limit 1: the wrong password above locked the account.
  await expectCode(loginOk(service, valid.email, valid.password, "phone"), "LOGIN_LOCKED");
  await expectCode(
    loginOk(service, "closed@example.com", valid.password, "phone"),
    "ACCOUNT_CLOSED",
  );

  assert.deepEqual(events, [
    { outcome: "success", accountId, deviceLabel: "phone" },
    { outcome: "invalid_credentials", deviceLabel: "phone" },
    { outcome: "invalid_credentials", deviceLabel: "phone" },
    { outcome: "invalid_credentials", accountId, deviceLabel: "phone" },
    { outcome: "locked", accountId, deviceLabel: "phone" },
    { outcome: "closed", accountId: closedId, deviceLabel: "phone" },
  ]);
  const serialized = JSON.stringify(events);
  assert.ok(!serialized.includes(valid.password));
  assert.ok(!serialized.includes(login.sessionToken));
  assert.ok(!serialized.includes("midul@example.com"));
  assert.ok(!serialized.includes("closed@example.com"));
});

test("login: a throwing audit hook never changes the answer; failure is observed", async () => {
  const observed: { error: unknown; event: unknown }[] = [];
  let calls = 0;
  const { service } = makeService({
    onLoginEvent: () => {
      calls++;
      if (calls === 1) throw new Error("audit down");
      return Promise.reject(new Error("audit down async"));
    },
    onLoginEventError: (error, event) => {
      observed.push({ error, event });
    },
  });
  await service.register(valid);
  // Success stays success, failure stays the same AUTH_INVALID.
  const login = await loginOk(service, valid.email, valid.password);
  assert.ok(login.sessionToken);
  await expectCode(loginOk(service, valid.email, "wrong password!"), "AUTH_INVALID");
  assert.equal(calls, 2);
  assert.equal(observed.length, 2);
  assert.ok(observed[0]!.error instanceof Error);
  assert.deepEqual(
    observed.map((o) => (o.event as { outcome: string }).outcome),
    ["success", "invalid_credentials"],
  );

  // Even a throwing observation path cannot rewrite the answer.
  const broken = makeService({
    onLoginEvent: () => {
      throw new Error("audit down");
    },
    onLoginEventError: () => {
      throw new Error("observer down");
    },
  });
  await broken.service.register(valid);
  assert.ok((await loginOk(broken.service, valid.email, valid.password)).sessionToken);
  await expectCode(
    loginOk(broken.service, valid.email, "wrong password!"),
    "AUTH_INVALID",
  );
});

test("login: deviceLabel is sanitized before storage and audit", async () => {
  const events: { deviceLabel: string }[] = [];
  const { repo, service } = makeService({
    onLoginEvent: (event) => {
      events.push(event);
    },
  });
  await service.register(valid);
  const accountId = await registeredId(repo);

  for (const raw of [42, null, undefined, {}, [], true]) {
    await loginOk(service, valid.email, valid.password, raw);
  }
  await loginOk(service, valid.email, valid.password, "ph\u0000one\u001f\nX\u007f");
  await loginOk(service, valid.email, valid.password, "  spaced  ");
  await loginOk(service, valid.email, valid.password, "\u0001\u0002");
  await loginOk(service, valid.email, valid.password, "a".repeat(200));

  const labels = (await repo.listSessions(accountId))
    .map((s) => s.deviceLabel)
    .sort();
  assert.deepEqual(labels, [
    "a".repeat(120),
    "phoneX",
    "spaced",
    "unknown",
    "unknown",
    "unknown",
    "unknown",
    "unknown",
    "unknown",
    "unknown",
  ]);
  // The audit hook saw the same sanitized labels, in attempt order.
  assert.deepEqual(
    events.map((e) => e.deviceLabel),
    [
      "unknown",
      "unknown",
      "unknown",
      "unknown",
      "unknown",
      "unknown",
      "phoneX",
      "spaced",
      "unknown",
      "a".repeat(120),
    ],
  );
});

test("login: many concurrent failures lock exactly once and never extend the lock", async () => {
  const { repo, service } = makeService({
    config: { maxFailedLogins: 5, lockoutMs: 60_000 },
  });
  await service.register(valid);
  const results = await Promise.allSettled(
    Array.from({ length: 12 }, () =>
      loginOk(service, valid.email, "wrong password!"),
    ),
  );
  assert.ok(results.every((r) => r.status === "rejected"));
  for (const result of results) {
    assert.ok(result.status === "rejected" && result.reason instanceof IdentityError);
    assert.equal((result.reason as IdentityError).code, "AUTH_INVALID");
    assert.equal((result.reason as IdentityError).details, undefined);
  }
  const account = await repo.findAccountByEmail("midul@example.com");
  // One lock only: level 1, expiry exactly one lockout from the fixed
  // clock — attempts inside the lock neither counted nor extended it.
  assert.equal(account!.lockoutLevel, 1);
  assert.equal(
    account!.lockedUntil,
    new Date(NOW.getTime() + 60_000).toISOString(),
  );
  await expectCode(loginOk(service, valid.email, valid.password), "LOGIN_LOCKED");
});

// ---------------------------------------------------------------------------
// Trusted device (steps 0006-0010, login design section 7.1-7.2):
// lock bypass for the owner's own device only, rotation, cap pruning,
// revocation on recovery/closure, bidi stripping, smaller lock cap.
// Section 8.2-8.3 adds the atomic claim (a presented token is trusted
// exactly once, even concurrently) and the wider invisible-character
// label stripping.
// ---------------------------------------------------------------------------

test("trusted device: correct password enters during a lock, counts clear, wrong still counts", async () => {
  const { repo, service } = makeService({
    config: { maxFailedLogins: 2, lockoutMs: 60_000 },
  });
  await service.register(valid);
  const accountId = await registeredId(repo);

  const first = await loginOk(service, valid.email, valid.password, "phone");
  assert.ok(first.trustedDeviceToken.length >= 40);
  assert.equal(
    first.trustedDeviceMaxAgeSeconds,
    DEFAULT_IDENTITY_CONFIG.trustedDeviceTtlMs / 1000,
  );
  // Stored hash-only, like every other token.
  const stored = await repo.listTrustedDevices(accountId);
  assert.equal(stored.length, 1);
  assert.equal(stored[0]!.tokenHash, hashToken(first.trustedDeviceToken));
  assert.ok(!JSON.stringify(stored).includes(first.trustedDeviceToken));
  assert.equal(
    stored[0]!.expiresAt,
    new Date(NOW.getTime() + DEFAULT_IDENTITY_CONFIG.trustedDeviceTtlMs).toISOString(),
  );

  // Someone else trips the lock with two wrong passwords.
  await expectCode(loginOk(service, valid.email, "wrong password!"), "AUTH_INVALID");
  await expectCode(loginOk(service, valid.email, "wrong password!"), "AUTH_INVALID");
  const locked = await repo.findAccountById(accountId);
  assert.ok(locked!.lockedUntil);

  // No token, garbage token and non-string token: still locked, same shape.
  await expectCode(loginOk(service, valid.email, valid.password), "LOGIN_LOCKED");
  await expectCode(
    loginOk(service, valid.email, valid.password, "phone", {
      trustedDeviceToken: "garbage-token-that-matches-nothing",
    }),
    "LOGIN_LOCKED",
  );
  await expectCode(
    loginOk(service, valid.email, valid.password, "phone", { trustedDeviceToken: 42 }),
    "LOGIN_LOCKED",
  );
  await expectCode(
    loginOk(service, valid.email, valid.password, "phone", {
      trustedDeviceToken: "x".repeat(5000),
    }),
    "LOGIN_LOCKED",
  );

  // Wrong password from the trusted device: same AUTH_INVALID as
  // anywhere, and the running lock is neither counted nor extended.
  await expectCode(
    loginOk(service, valid.email, "wrong password!", "phone", {
      trustedDeviceToken: first.trustedDeviceToken,
    }),
    "AUTH_INVALID",
  );
  assert.equal((await repo.findAccountById(accountId))!.lockedUntil, locked!.lockedUntil);

  // Correct password from the trusted device enters despite the lock,
  // clears the failure count and the lock, and rotates the token.
  const bypass = await loginOk(service, valid.email, valid.password, "phone", {
    trustedDeviceToken: first.trustedDeviceToken,
  });
  assert.ok(bypass.sessionToken);
  assert.notEqual(bypass.trustedDeviceToken, first.trustedDeviceToken);
  const cleared = await repo.findAccountById(accountId);
  assert.equal(cleared!.failedLoginAttempts, 0);
  assert.equal(cleared!.lockoutLevel, 0);
  assert.equal(cleared!.lockedUntil, undefined);

  // A wrong password with a trusted token still counts toward the lock.
  await expectCode(
    loginOk(service, valid.email, "wrong password!", "phone", {
      trustedDeviceToken: bypass.trustedDeviceToken,
    }),
    "AUTH_INVALID",
  );
  assert.equal((await repo.findAccountById(accountId))!.failedLoginAttempts, 1);
});

test("trusted device: another account's token earns nothing, is not revoked; closed never enters", async () => {
  const { repo, service } = makeService({
    config: { maxFailedLogins: 1, lockoutMs: 60_000 },
  });
  await service.register(valid);
  await service.register({ ...valid, email: "other@example.com", handle: "other_h" });
  await service.register({ ...valid, email: "closed@example.com", handle: "closed_h" });
  const other = await loginOk(service, "other@example.com", valid.password, "phone");
  const closed = await loginOk(service, "closed@example.com", valid.password, "phone");
  await service.requestClosure(await registeredId(repo, "closed@example.com"));

  // Lock the first account; the other account's token must not bypass it.
  await expectCode(loginOk(service, valid.email, "wrong password!"), "AUTH_INVALID");
  await expectCode(
    loginOk(service, valid.email, valid.password, "phone", {
      trustedDeviceToken: other.trustedDeviceToken,
    }),
    "LOGIN_LOCKED",
  );
  // Presenting it did not revoke it: its owner still rotates normally.
  const otherAgain = await loginOk(service, "other@example.com", valid.password, "phone", {
    trustedDeviceToken: other.trustedDeviceToken,
  });
  assert.ok(otherAgain.sessionToken);

  // Closed account: correct password plus its own token still refuses.
  await expectCode(
    loginOk(service, "closed@example.com", valid.password, "phone", {
      trustedDeviceToken: closed.trustedDeviceToken,
    }),
    "ACCOUNT_CLOSED",
  );
});

test("trusted device: rotation kills the presented token, the new one bypasses", async () => {
  const { repo, service } = makeService({
    config: { maxFailedLogins: 1, lockoutMs: 60_000 },
  });
  await service.register(valid);
  const accountId = await registeredId(repo);
  const first = await loginOk(service, valid.email, valid.password, "phone");
  const second = await loginOk(service, valid.email, valid.password, "phone", {
    trustedDeviceToken: first.trustedDeviceToken,
  });
  const records = await repo.listTrustedDevices(accountId);
  const firstRecord = records.find((d) => d.tokenHash === hashToken(first.trustedDeviceToken));
  assert.ok(firstRecord!.revokedAt, "presented record revoked on rotation");

  await expectCode(loginOk(service, valid.email, "wrong password!"), "AUTH_INVALID");
  // The rotated-away token is dead: no bypass.
  await expectCode(
    loginOk(service, valid.email, valid.password, "phone", {
      trustedDeviceToken: first.trustedDeviceToken,
    }),
    "LOGIN_LOCKED",
  );
  const third = await loginOk(service, valid.email, valid.password, "phone", {
    trustedDeviceToken: second.trustedDeviceToken,
  });
  assert.ok(third.sessionToken);
});

test("trusted device: live cap prunes the oldest first, even under concurrent logins", async () => {
  const { repo, service } = makeService({
    config: { maxFailedLogins: 1, lockoutMs: 60_000, maxTrustedDevicesPerAccount: 3 },
  });
  await service.register(valid);
  const accountId = await registeredId(repo);
  const tokens: string[] = [];
  for (let i = 0; i < 5; i++) {
    tokens.push((await loginOk(service, valid.email, valid.password, "phone")).trustedDeviceToken);
  }
  const records = await repo.listTrustedDevices(accountId);
  assert.equal(records.length, 5);
  const liveHashes = records.filter((d) => d.revokedAt === undefined).map((d) => d.tokenHash);
  assert.deepEqual(
    liveHashes.sort(),
    tokens.slice(2).map((t) => hashToken(t)).sort(),
    "exactly the three newest stay live",
  );

  // The pruned oldest token earns no bypass; the newest does.
  await expectCode(loginOk(service, valid.email, "wrong password!"), "AUTH_INVALID");
  await expectCode(
    loginOk(service, valid.email, valid.password, "phone", { trustedDeviceToken: tokens[0] }),
    "LOGIN_LOCKED",
  );
  assert.ok(
    (
      await loginOk(service, valid.email, valid.password, "phone", {
        trustedDeviceToken: tokens[4],
      })
    ).sessionToken,
  );

  // Concurrent issuance cannot exceed the cap either.
  const race = makeService({ config: { maxTrustedDevicesPerAccount: 3 } });
  await race.service.register(valid);
  const raceId = await registeredId(race.repo);
  await Promise.all(
    Array.from({ length: 8 }, () => loginOk(race.service, valid.email, valid.password, "phone")),
  );
  const raceRecords = await race.repo.listTrustedDevices(raceId);
  assert.equal(raceRecords.filter((d) => d.revokedAt === undefined).length, 3);
});

test("trusted device: non-finite or fractional cap normalises fail-closed (design 8.1)", async () => {
  // Same normalisation as the PostgreSQL adapter: finite caps floor
  // with a minimum of 1; NaN and infinities keep exactly one live
  // record instead of pruning nothing.
  const cases: Array<[number, number]> = [
    [Number.NaN, 1],
    [Number.POSITIVE_INFINITY, 1],
    [Number.NEGATIVE_INFINITY, 1],
    [0, 1],
    [-3, 1],
    [0.5, 1],
    [2.9, 2],
  ];
  for (const [cap, expectedLive] of cases) {
    const repo = new InMemoryIdentityRepository();
    for (let i = 0; i < 4; i++) {
      const createdAt = new Date(NOW.getTime() + i * 1000).toISOString();
      await repo.insertTrustedDevice(
        {
          id: `td-cap-${i}`,
          accountId: "acct-cap",
          tokenHash: hashToken(`cap-token-${i}`),
          deviceLabel: "phone",
          createdAt,
          expiresAt: new Date(NOW.getTime() + 60_000).toISOString(),
          revokedAt: undefined,
        },
        createdAt,
        cap,
      );
    }
    const records = await repo.listTrustedDevices("acct-cap");
    const live = records.filter((d) => d.revokedAt === undefined);
    assert.equal(live.length, expectedLive, `cap ${cap} keeps ${expectedLive} live`);
    assert.ok(
      live.some((d) => d.id === "td-cap-3"),
      `cap ${cap} never prunes the newest record`,
    );
  }
});

test("trusted device: recovery and closure revoke every trusted device", async () => {
  let clock = new Date(NOW);
  const { sent, mailer } = capturingMailer();
  const { repo, service } = makeService({
    mailer,
    now: () => new Date(clock),
    config: { maxFailedLogins: 1, lockoutMs: 60_000 },
  });
  await service.register(valid);
  const accountId = await registeredId(repo);
  const first = await loginOk(service, valid.email, valid.password, "phone");
  const second = await loginOk(service, valid.email, valid.password, "laptop");
  assert.equal(
    (await repo.listTrustedDevices(accountId)).filter((d) => d.revokedAt === undefined)
      .length,
    2,
  );

  await service.requestRecovery(valid.email);
  await service.drainMailQueue();
  await service.consumeRecovery(sent.recovery[0]!.token, "a brand new password");
  assert.ok(
    (await repo.listTrustedDevices(accountId)).every((d) => d.revokedAt !== undefined),
    "recovery revoked all trusted devices",
  );

  // Neither old token bypasses a fresh lock under the new password.
  await expectCode(loginOk(service, valid.email, "wrong password!"), "AUTH_INVALID");
  for (const token of [first.trustedDeviceToken, second.trustedDeviceToken]) {
    await expectCode(
      loginOk(service, valid.email, "a brand new password", "phone", {
        trustedDeviceToken: token,
      }),
      "LOGIN_LOCKED",
    );
  }
  clock = new Date(clock.getTime() + 60_001);
  assert.ok((await loginOk(service, valid.email, "a brand new password")).sessionToken);

  // Closure revokes all too.
  await service.register({ ...valid, email: "gone@example.com", handle: "gone_h" });
  const goneId = await registeredId(repo, "gone@example.com");
  await loginOk(service, "gone@example.com", valid.password, "phone");
  await service.requestClosure(goneId);
  assert.ok(
    (await repo.listTrustedDevices(goneId)).every((d) => d.revokedAt !== undefined),
    "closure revoked all trusted devices",
  );
});

test("trusted device: an expired token earns no bypass", async () => {
  let clock = new Date(NOW);
  const { service } = makeService({
    now: () => new Date(clock),
    config: { maxFailedLogins: 1, lockoutMs: 60_000, trustedDeviceTtlMs: 10_000 },
  });
  await service.register(valid);
  const first = await loginOk(service, valid.email, valid.password, "phone");
  assert.equal(first.trustedDeviceMaxAgeSeconds, 10);

  // Exactly at expiry the record is already dead.
  clock = new Date(clock.getTime() + 10_000);
  await expectCode(loginOk(service, valid.email, "wrong password!"), "AUTH_INVALID");
  await expectCode(
    loginOk(service, valid.email, valid.password, "phone", {
      trustedDeviceToken: first.trustedDeviceToken,
    }),
    "LOGIN_LOCKED",
  );
  clock = new Date(clock.getTime() + 60_001);
  assert.ok((await loginOk(service, valid.email, valid.password)).sessionToken);
});

test("login: deviceLabel strips bidi controls before storage", async () => {
  const { repo, service } = makeService();
  await service.register(valid);
  const accountId = await registeredId(repo);
  await loginOk(service, 
    valid.email,
    valid.password,
    "ph\u202eone\u2066X\u200f\ufeff\u202aY\u2069\u200e\u2067Z\u202c\u202b\u202d\u2068",
  );
  await loginOk(service, valid.email, valid.password, "\u202e\u2066\u200f\ufeff");
  const labels = (await repo.listSessions(accountId)).map((s) => s.deviceLabel).sort();
  assert.deepEqual(labels, ["phoneXYZ", "unknown"]);
  const deviceLabels = (await repo.listTrustedDevices(accountId))
    .map((d) => d.deviceLabel)
    .sort();
  assert.deepEqual(deviceLabels, ["phoneXYZ", "unknown"]);
});

test("login: default lock cap is two hours and escalation stops there", async () => {
  assert.equal(DEFAULT_IDENTITY_CONFIG.maxLockoutMs, 2 * 60 * 60 * 1000);
  assert.equal(DEFAULT_IDENTITY_CONFIG.trustedDeviceTtlMs, 30 * 24 * 60 * 60 * 1000);
  assert.equal(DEFAULT_IDENTITY_CONFIG.maxTrustedDevicesPerAccount, 10);

  let clock = new Date(NOW);
  const { service } = makeService({
    now: () => new Date(clock),
    config: { maxFailedLogins: 1 },
  });
  await service.register(valid);
  const minute = 60_000;
  const advance = (ms: number) => {
    clock = new Date(clock.getTime() + ms);
  };
  // 15 -> 30 -> 60 -> 120 minutes, then the cap holds at 120, not 240.
  for (const lockMinutes of [15, 30, 60, 120]) {
    await expectCode(loginOk(service, valid.email, "wrong password!"), "AUTH_INVALID");
    advance(lockMinutes * minute - minute);
    await expectCode(loginOk(service, valid.email, valid.password), "LOGIN_LOCKED");
    advance(minute + 1000);
  }
  await expectCode(loginOk(service, valid.email, "wrong password!"), "AUTH_INVALID");
  advance(120 * minute + 1000);
  assert.ok(
    (await loginOk(service, valid.email, valid.password)).sessionToken,
    "fifth lock also ended after the two-hour cap",
  );
});

test("trusted device claim: concurrent claims yield exactly one true (design 8.2)", async () => {
  const repo = new InMemoryIdentityRepository();
  const nowIso = NOW.toISOString();
  await repo.insertTrustedDevice(
    {
      id: "td-claim",
      accountId: "acct-claim",
      tokenHash: hashToken("claim-token"),
      deviceLabel: "phone",
      createdAt: nowIso,
      expiresAt: new Date(NOW.getTime() + 60_000).toISOString(),
      revokedAt: undefined,
    },
    nowIso,
    10,
  );

  // Two claims racing for the same record: exactly one wins.
  const results = await Promise.all([
    repo.revokeTrustedDevice("td-claim", nowIso),
    repo.revokeTrustedDevice("td-claim", new Date(NOW.getTime() + 1000).toISOString()),
  ]);
  assert.deepEqual([...results].sort(), [false, true]);

  // A later claim and an unknown id both return false, and the
  // original revocation stamp is never rewritten.
  const claimed = (await repo.listTrustedDevices("acct-claim"))[0]!;
  assert.ok(claimed.revokedAt);
  assert.equal(
    await repo.revokeTrustedDevice(
      "td-claim",
      new Date(NOW.getTime() + 2000).toISOString(),
    ),
    false,
  );
  assert.equal(await repo.revokeTrustedDevice("td-missing", nowIso), false);
  assert.equal(
    (await repo.listTrustedDevices("acct-claim"))[0]!.revokedAt,
    claimed.revokedAt,
  );
});

test("trusted device claim: same token concurrently during a lock is trusted once (design 8.2)", async () => {
  const { repo, service } = makeService({
    config: { maxFailedLogins: 1, lockoutMs: 60_000 },
  });
  await service.register(valid);
  const accountId = await registeredId(repo);
  const first = await loginOk(service, valid.email, valid.password, "phone");
  await expectCode(loginOk(service, valid.email, "wrong password!"), "AUTH_INVALID");

  // The same token presented by two concurrent correct-password
  // attempts while the lock runs. The loser's exact outcome depends
  // on when it read the lock state — LOGIN_LOCKED, or an ordinary
  // success after the winner cleared the lock — so only the
  // invariants are bound here, never that specific outcome.
  const results = await Promise.allSettled([
    loginOk(service, valid.email, valid.password, "phone", {
      trustedDeviceToken: first.trustedDeviceToken,
    }),
    loginOk(service, valid.email, valid.password, "phone", {
      trustedDeviceToken: first.trustedDeviceToken,
    }),
  ]);
  const fulfilled = results.filter(
    (r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof loginOk>>> =>
      r.status === "fulfilled",
  );
  const rejected = results.filter((r) => r.status === "rejected");
  assert.ok(fulfilled.length >= 1, "at least the claim winner enters");
  for (const result of rejected) {
    assert.ok(result.status === "rejected" && result.reason instanceof IdentityError);
    assert.equal((result.reason as IdentityError).code, "LOGIN_LOCKED");
  }

  // The presented record died exactly once; each success issued
  // exactly one fresh live record and nothing else is live.
  const records = await repo.listTrustedDevices(accountId);
  const presented = records.find(
    (d) => d.tokenHash === hashToken(first.trustedDeviceToken),
  )!;
  assert.ok(presented.revokedAt, "presented record revoked");
  assert.equal(records.length, 1 + fulfilled.length);
  assert.equal(
    records.filter((d) => d.revokedAt === undefined).length,
    fulfilled.length,
  );

  // Trip the lock again: the old token never bypasses again (and
  // presenting it does not rewrite its revocation stamp), while the
  // winner's fresh token does.
  await expectCode(loginOk(service, valid.email, "wrong password!"), "AUTH_INVALID");
  await expectCode(
    loginOk(service, valid.email, valid.password, "phone", {
      trustedDeviceToken: first.trustedDeviceToken,
    }),
    "LOGIN_LOCKED",
  );
  assert.equal(
    (await repo.listTrustedDevices(accountId)).find((d) => d.id === presented.id)!
      .revokedAt,
    presented.revokedAt,
  );
  const winner = fulfilled[0]!.value;
  assert.notEqual(winner.trustedDeviceToken, first.trustedDeviceToken);
  assert.ok(
    (
      await loginOk(service, valid.email, valid.password, "phone", {
        trustedDeviceToken: winner.trustedDeviceToken,
      })
    ).sessionToken,
  );
});

test("trusted device claim: lock-free concurrent presentation succeeds twice, cap intact (design 8.2)", async () => {
  const { repo, service } = makeService({
    config: { maxTrustedDevicesPerAccount: 2 },
  });
  await service.register(valid);
  const accountId = await registeredId(repo);
  const first = await loginOk(service, valid.email, valid.password, "phone");

  // No lock: the password is proven in both attempts, so both enter
  // (two tabs of one browser must not break), but the presented
  // record is still claimed exactly once and the live cap holds.
  const [a, b] = await Promise.all([
    loginOk(service, valid.email, valid.password, "phone", {
      trustedDeviceToken: first.trustedDeviceToken,
    }),
    loginOk(service, valid.email, valid.password, "phone", {
      trustedDeviceToken: first.trustedDeviceToken,
    }),
  ]);
  assert.ok(a.sessionToken && b.sessionToken);
  assert.notEqual(a.trustedDeviceToken, b.trustedDeviceToken);
  assert.notEqual(a.trustedDeviceToken, first.trustedDeviceToken);
  assert.notEqual(b.trustedDeviceToken, first.trustedDeviceToken);

  const records = await repo.listTrustedDevices(accountId);
  assert.equal(records.length, 3);
  const presented = records.find(
    (d) => d.tokenHash === hashToken(first.trustedDeviceToken),
  )!;
  assert.ok(presented.revokedAt, "presented record claimed exactly once");
  assert.equal(
    records.filter((d) => d.revokedAt === undefined).length,
    2,
    "live records exactly at the cap",
  );
});

test("trusted device claim: wrong password and another account's token burn nothing (design 8.2)", async () => {
  const { repo, service } = makeService({
    config: { maxFailedLogins: 1, lockoutMs: 60_000 },
  });
  await service.register(valid);
  await service.register({ ...valid, email: "other@example.com", handle: "other_h" });
  const accountId = await registeredId(repo);
  const otherId = await registeredId(repo, "other@example.com");
  const first = await loginOk(service, valid.email, valid.password, "phone");
  const other = await loginOk(service, "other@example.com", valid.password, "phone");

  // Wrong password with the owner's token: no claim happens, the
  // record stays live and still works with the correct password.
  await expectCode(
    loginOk(service, valid.email, "wrong password!", "phone", {
      trustedDeviceToken: first.trustedDeviceToken,
    }),
    "AUTH_INVALID",
  );
  assert.equal(
    (await repo.listTrustedDevices(accountId))[0]!.revokedAt,
    undefined,
    "wrong password did not claim the trusted device",
  );
  const second = await loginOk(service, valid.email, valid.password, "phone", {
    trustedDeviceToken: first.trustedDeviceToken,
  });
  assert.ok(second.sessionToken);

  // Another account's token presented during this account's lock:
  // no bypass, and that record is never claimed or touched — its
  // owner can still use it.
  await expectCode(loginOk(service, valid.email, "wrong password!"), "AUTH_INVALID");
  await expectCode(
    loginOk(service, valid.email, valid.password, "phone", {
      trustedDeviceToken: other.trustedDeviceToken,
    }),
    "LOGIN_LOCKED",
  );
  assert.equal(
    (await repo.listTrustedDevices(otherId))[0]!.revokedAt,
    undefined,
    "another account's record untouched",
  );
  assert.ok(
    (
      await loginOk(service, "other@example.com", valid.password, "phone", {
        trustedDeviceToken: other.trustedDeviceToken,
      })
    ).sessionToken,
  );
});

test("login: deviceLabel strips invisible format and tag characters, keeps Bangla joiners (design 8.3)", async () => {
  const events: { deviceLabel: string }[] = [];
  const { repo, service } = makeService({
    onLoginEvent: (event) => {
      events.push(event);
    },
  });
  await service.register(valid);
  const accountId = await registeredId(repo);

  // Every newly stripped character/range in one label: U+200B,
  // U+2060, U+206A-U+206F, U+FFF9-U+FFFB, tag U+E0000/U+E0020/U+E007F.
  await loginOk(service, 
    valid.email,
    valid.password,
    "ph\u200bone\u2060X\u206a\u206b\u206c\u206d\u206e\u206fY\ufff9\ufffa\ufffbZ\u{e0000}\u{e0020}\u{e007f}W",
  );
  // A label of nothing but invisible characters is "unknown".
  await loginOk(service, 
    valid.email,
    valid.password,
    "\u200b\u2060\u206a\ufff9\u{e0020}",
  );
  // Bangla with ZWJ (U+200D) and ZWNJ (U+200C) survives untouched.
  const bangla = "আমার ফোন ক্\u200dষ র্\u200cয";
  assert.ok(bangla.includes("\u200c") && bangla.includes("\u200d"));
  await loginOk(service, valid.email, valid.password, bangla);
  // Just outside the stripped ranges stays: U+FFFC and U+E0080.
  const boundary = "a\ufffcb\u{e0080}c";
  await loginOk(service, valid.email, valid.password, boundary);

  const expected = ["phoneXYZW", "unknown", bangla, boundary];
  // Stripped in all three places the label lands: session, trusted
  // record and audit event.
  assert.deepEqual(
    (await repo.listSessions(accountId)).map((s) => s.deviceLabel),
    expected,
  );
  assert.deepEqual(
    (await repo.listTrustedDevices(accountId)).map((d) => d.deviceLabel),
    expected,
  );
  assert.deepEqual(
    events.map((e) => e.deviceLabel),
    expected,
  );
});

test("SEC-30 backup codes: 16 unbiased chars, grouped, all distinct", async () => {
  const { repo, service } = makeService();
  await service.register(valid);
  const accountId = await registeredId(repo);
  const codes = await service.issueBackupCodes(accountId, valid.password);
  for (const code of codes) {
    assert.match(code, /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}(-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}){3}$/);
  }
  assert.equal(new Set(codes).size, codes.length);
  // Stored form is hashes only, never the plaintext code.
  const stored = await repo.listBackupCodes(accountId);
  assert.ok(stored.every((c) => /^[0-9a-f]{64}$/.test(c.codeHash)));
  assert.ok(!JSON.stringify(stored).includes(codes[0]!.replaceAll("-", "")));
});

test("SEC-30 MFA: enroll, confirm, step-up, replay refused, disable needs factor", async () => {
  let clock = new Date(NOW);
  const { repo, service } = makeService({
    now: () => new Date(clock),
    mfaEncryptionKey: "test-only-mfa-encryption-key-0123456789",
  });
  await service.register(valid);
  const accountId = await registeredId(repo);
  const login = await loginOk(service, valid.email, valid.password);
  assert.deepEqual(await service.getMfaStatus(accountId),
    { enabled: false, pending: false, confirmedAt: null });

  await expectCode(service.beginMfaEnrollment(accountId, "wrong password!"), "AUTH_INVALID");
  const enrollment = await service.beginMfaEnrollment(accountId, valid.password);
  assert.match(enrollment.otpauthUri, /^otpauth:\/\/totp\/MAIN%3Amidul_h\?secret=/);
  // Secret rests encrypted: the stored row never contains it.
  const stored = await repo.findMfaCredential(accountId);
  assert.ok(stored && !stored.secretCiphertext.includes(enrollment.secret));

  const { totpCode } = await import("./secrets.ts");
  const code = totpCode(enrollment.secret, clock.getTime())!;
  await expectCode(service.confirmMfaEnrollment(accountId, "000000", login.sessionId),
    "AUTH_INVALID");
  assert.deepEqual(await service.confirmMfaEnrollment(accountId, code, login.sessionId),
    { enabled: true });
  assert.equal((await service.getMfaStatus(accountId)).enabled, true);
  // The confirming code cannot be replayed as a step-up in the same step.
  await expectCode(
    service.stepUp(accountId, login.sessionId, { totpCode: code }), "AUTH_INVALID");
  // Next step's code steps up and stamps the session.
  clock = new Date(clock.getTime() + 31_000);
  const fresh = totpCode(enrollment.secret, clock.getTime())!;
  const stepped = await service.stepUp(accountId, login.sessionId, { totpCode: fresh });
  assert.equal(stepped.method, "totp");
  assert.equal(stepped.stepUpVerifiedAt, clock.toISOString());
  const auth = await service.authenticate(login.sessionToken);
  assert.equal(auth.stepUpVerifiedAt, clock.toISOString());

  // Password alone cannot disable MFA; password + fresh code can.
  await expectCode(service.disableMfa(accountId, valid.password), "MFA_REQUIRED");
  clock = new Date(clock.getTime() + 31_000);
  const disableCode = totpCode(enrollment.secret, clock.getTime())!;
  assert.deepEqual(
    await service.disableMfa(accountId, valid.password, disableCode),
    { enabled: false });
  assert.equal(await repo.findMfaCredential(accountId), undefined);
});

test("SEC-30 MFA lockout: repeated wrong codes lock, correct code refused while locked", async () => {
  let clock = new Date(NOW);
  const { repo, service } = makeService({
    now: () => new Date(clock),
    config: { mfaMaxFailedAttempts: 3, mfaLockoutMs: 60_000 },
  });
  await service.register(valid);
  const accountId = await registeredId(repo);
  const login = await loginOk(service, valid.email, valid.password);
  const enrollment = await service.beginMfaEnrollment(accountId, valid.password);
  const { totpCode } = await import("./secrets.ts");
  await service.confirmMfaEnrollment(
    accountId, totpCode(enrollment.secret, clock.getTime())!, login.sessionId);
  clock = new Date(clock.getTime() + 31_000);
  for (let i = 0; i < 3; i++) {
    await expectCode(
      service.stepUp(accountId, login.sessionId, { totpCode: "000000" }), "AUTH_INVALID");
  }
  await expectCode(
    service.stepUp(accountId, login.sessionId,
      { totpCode: totpCode(enrollment.secret, clock.getTime())! }),
    "LOGIN_LOCKED");
  clock = new Date(clock.getTime() + 61_000);
  const ok = await service.stepUp(accountId, login.sessionId,
    { totpCode: totpCode(enrollment.secret, clock.getTime())! });
  assert.equal(ok.method, "totp");
});

test("SEC-30 session idle timeout revokes; activity keeps the session alive", async () => {
  let clock = new Date(NOW);
  const { service } = makeService({
    now: () => new Date(clock),
    config: { sessionIdleTimeoutMs: 10 * 60_000 },
  });
  await service.register(valid);
  const login = await loginOk(service, valid.email, valid.password);
  // Active use inside the window: still valid, activity restamped.
  clock = new Date(clock.getTime() + 9 * 60_000);
  await service.authenticate(login.sessionToken);
  clock = new Date(clock.getTime() + 9 * 60_000);
  await service.authenticate(login.sessionToken);
  // Idle past the window (absolute expiry is far away): revoked.
  clock = new Date(clock.getTime() + 11 * 60_000);
  await expectCode(service.authenticate(login.sessionToken), "SESSION_REVOKED");
  await expectCode(service.authenticate(login.sessionToken), "SESSION_REVOKED");
});

test("SEC-03 step-up: password and backup-code proofs stamp the session", async () => {
  const { repo, service } = makeService();
  await service.register(valid);
  const accountId = await registeredId(repo);
  const login = await loginOk(service, valid.email, valid.password);
  await expectCode(
    service.stepUp(accountId, login.sessionId, { password: "wrong password!" }),
    "AUTH_INVALID");
  await expectCode(
    service.stepUp(accountId, login.sessionId,
      { password: valid.password, backupCode: "AAAA-BBBB-CCCC-DDDD" }),
    "VALIDATION_ERROR");
  const byPassword = await service.stepUp(
    accountId, login.sessionId, { password: valid.password });
  assert.equal(byPassword.method, "password");
  const codes = await service.issueBackupCodes(accountId, valid.password);
  const byCode = await service.stepUp(
    accountId, login.sessionId, { backupCode: codes[0] });
  assert.equal(byCode.method, "backup_code");
  // Backup code spent: cannot step up twice with it.
  await expectCode(
    service.stepUp(accountId, login.sessionId, { backupCode: codes[0] }),
    "BACKUP_CODE_USED");
});

test("session audit hook: refresh and single revokes carry outcome/reason, no secrets, no event for repeats or failures", async () => {
  const events: unknown[] = [];
  const { repo, service } = makeService({
    onSessionEvent: (event) => {
      events.push(event);
    },
  });
  await service.register(valid);
  await service.register({ ...valid, email: "other@example.com", handle: "other_h" });
  const accountId = await registeredId(repo);
  const otherId = await registeredId(repo, "other@example.com");
  const phone = await loginOk(service, valid.email, valid.password, "ph\u0000one");
  const tablet = await loginOk(service, valid.email, valid.password, "tablet");
  const old = await loginOk(service, valid.email, valid.password, "old browser");
  const other = await loginOk(service, "other@example.com", valid.password, "other phone");
  assert.equal(events.length, 0, "login itself is not a session event");

  // Refresh rotates the token of the same session; expiry stands.
  const refreshed = await service.refreshSession(accountId, phone.sessionId, phone.sessionToken);
  assert.equal(refreshed.sessionId, phone.sessionId);
  assert.equal(refreshed.expiresAt, phone.expiresAt);
  assert.notEqual(refreshed.sessionToken, phone.sessionToken);
  await expectCode(service.authenticate(phone.sessionToken), "SESSION_REVOKED");
  assert.equal((await service.authenticate(refreshed.sessionToken)).sessionId, phone.sessionId);

  // Failed refreshes emit nothing: spent token, wrong account,
  // wrong session id, malformed token.
  await expectCode(
    service.refreshSession(accountId, phone.sessionId, phone.sessionToken),
    "SESSION_REVOKED");
  await expectCode(
    service.refreshSession(otherId, phone.sessionId, refreshed.sessionToken),
    "SESSION_REVOKED");
  await expectCode(
    service.refreshSession(accountId, tablet.sessionId, refreshed.sessionToken),
    "SESSION_REVOKED");
  await expectCode(
    service.refreshSession(accountId, phone.sessionId, ""),
    "SESSION_REVOKED");
  assert.equal(events.length, 1);

  // Parallel refresh of one token: exactly one winner, one event.
  const race = await Promise.allSettled([
    service.refreshSession(accountId, tablet.sessionId, tablet.sessionToken),
    service.refreshSession(accountId, tablet.sessionId, tablet.sessionToken),
  ]);
  assert.equal(race.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(race.filter((r) => r.status === "rejected").length, 1);
  assert.equal(events.length, 2);

  // Device-list revoke (default reason), then the idempotent
  // repeat and two failures: only the killing call emits.
  await service.revokeSession(accountId, tablet.sessionId);
  await service.revokeSession(accountId, tablet.sessionId);
  await expectCode(service.revokeSession(accountId, "no-such-session"), "SESSION_REVOKED");
  await expectCode(service.revokeSession(accountId, other.sessionId), "SESSION_REVOKED");
  assert.equal(events.length, 3);
  // The other account's session was not touched.
  assert.equal((await service.authenticate(other.sessionToken)).accountId, otherId);

  await service.revokeSession(accountId, old.sessionId, "fixation");
  await service.revokeSession(accountId, phone.sessionId, "logout");

  assert.deepEqual(events, [
    {
      outcome: "session_refreshed", accountId,
      sessionId: phone.sessionId, deviceLabel: "phone",
    },
    {
      outcome: "session_refreshed", accountId,
      sessionId: tablet.sessionId, deviceLabel: "tablet",
    },
    {
      outcome: "session_revoked", reason: "device_list", accountId,
      sessionId: tablet.sessionId, deviceLabel: "tablet",
    },
    {
      outcome: "session_revoked", reason: "fixation", accountId,
      sessionId: old.sessionId, deviceLabel: "old browser",
    },
    {
      outcome: "session_revoked", reason: "logout", accountId,
      sessionId: phone.sessionId, deviceLabel: "phone",
    },
  ]);
  const serialized = JSON.stringify(events);
  for (const secret of [
    valid.password, phone.sessionToken, refreshed.sessionToken,
    tablet.sessionToken, hashToken(refreshed.sessionToken),
    "midul@example.com", "other@example.com",
  ]) {
    assert.ok(!serialized.includes(secret), "session event leaked a secret");
  }
});

test("session audit hook: cap prune, revoke-all, recovery and closure report reason and count", async () => {
  const events: unknown[] = [];
  const { sent, mailer } = capturingMailer();
  const { repo, service } = makeService({
    mailer,
    config: { maxSessionsPerAccount: 2 },
    onSessionEvent: (event) => {
      events.push(event);
    },
  });
  await service.register(valid);
  const accountId = await registeredId(repo);
  const first = await loginOk(service, valid.email, valid.password, "first");
  const second = await loginOk(service, valid.email, valid.password, "second");
  const third = await loginOk(service, valid.email, valid.password, "third");
  // The third login pruned the oldest live session, and only it.
  assert.deepEqual(events, [{
    outcome: "session_revoked", reason: "cap_pruned", accountId,
    sessionId: first.sessionId, deviceLabel: "first",
  }]);
  await expectCode(service.authenticate(first.sessionToken), "SESSION_REVOKED");

  // Revoke-all sparing the current session kills exactly one.
  assert.equal(await service.revokeAllSessions(accountId, third.sessionId), 1);
  await expectCode(service.authenticate(second.sessionToken), "SESSION_REVOKED");
  assert.equal((await service.authenticate(third.sessionToken)).sessionId, third.sessionId);
  // A sweep that kills nothing emits nothing.
  assert.equal(await service.revokeAllSessions(accountId, third.sessionId), 0);
  assert.equal(events.length, 2);

  // Recovery kills the remaining session, reason recovery.
  await service.requestRecovery(valid.email);
  await service.drainMailQueue();
  await service.consumeRecovery(sent.recovery[0]!.token, "a brand new password");
  await expectCode(service.authenticate(third.sessionToken), "SESSION_REVOKED");

  // Closure kills the fresh session, reason closure.
  const fresh = await loginOk(service, valid.email, "a brand new password", "fresh");
  await service.requestClosure(accountId);
  await expectCode(service.authenticate(fresh.sessionToken), "SESSION_REVOKED");

  assert.deepEqual(events.slice(1), [
    { outcome: "sessions_revoked_all", reason: "revoke_all", accountId, revokedCount: 1 },
    { outcome: "sessions_revoked_all", reason: "recovery", accountId, revokedCount: 1 },
    { outcome: "sessions_revoked_all", reason: "closure", accountId, revokedCount: 1 },
  ]);
  const serialized = JSON.stringify(events);
  for (const secret of [
    valid.password, "a brand new password",
    first.sessionToken, second.sessionToken, third.sessionToken, fresh.sessionToken,
    hashToken(third.sessionToken), "midul@example.com",
  ]) {
    assert.ok(!serialized.includes(secret), "session event leaked a secret");
  }
});

test("session audit hook: a failing hook never changes the answer; failure is observed", async () => {
  const observed: { error: unknown; event: unknown }[] = [];
  let calls = 0;
  const { repo, service } = makeService({
    onSessionEvent: () => {
      calls++;
      if (calls === 1) throw new Error("audit down");
      return Promise.reject(new Error("audit down async"));
    },
    onSessionEventError: (error, event) => {
      observed.push({ error, event });
    },
  });
  await service.register(valid);
  const accountId = await registeredId(repo);
  const login = await loginOk(service, valid.email, valid.password, "phone");
  const other = await loginOk(service, valid.email, valid.password, "tablet");

  // Sync failure on refresh: the rotation still stands.
  const refreshed = await service.refreshSession(accountId, login.sessionId, login.sessionToken);
  assert.ok(refreshed.sessionToken);
  assert.equal((await service.authenticate(refreshed.sessionToken)).sessionId, login.sessionId);
  // Async failure on revoke: the revoke still stands, and the
  // rejection reaches the observer instead of escaping unhandled.
  await service.revokeSession(accountId, other.sessionId);
  await expectCode(service.authenticate(other.sessionToken), "SESSION_REVOKED");
  assert.equal(calls, 2);
  assert.equal(observed.length, 2);
  assert.ok(observed[0]!.error instanceof Error);
  assert.ok(observed[1]!.error instanceof Error);
  assert.deepEqual(
    observed.map((o) => (o.event as { outcome: string }).outcome),
    ["session_refreshed", "session_revoked"],
  );

  // Even a throwing observation path cannot rewrite the answer.
  const broken = makeService({
    onSessionEvent: () => {
      throw new Error("audit down");
    },
    onSessionEventError: () => {
      throw new Error("observer down");
    },
  });
  await broken.service.register(valid);
  const brokenId = await registeredId(broken.repo);
  const brokenLogin = await loginOk(broken.service, valid.email, valid.password);
  const brokenRefreshed = await broken.service.refreshSession(
    brokenId, brokenLogin.sessionId, brokenLogin.sessionToken);
  assert.ok(brokenRefreshed.sessionToken);
  await broken.service.revokeSession(brokenId, brokenLogin.sessionId, "logout");
  await expectCode(
    broken.service.authenticate(brokenRefreshed.sessionToken), "SESSION_REVOKED");
});

test("session stamps: activity moves only lastActivityAt, step-up moves both, dead sessions refuse", async () => {
  let clock = new Date(NOW);
  const { repo, service } = makeService({ now: () => new Date(clock) });
  await service.register(valid);
  const accountId = await registeredId(repo);
  const login = await loginOk(service, valid.email, valid.password, "phone");
  const stored = async () =>
    (await repo.listSessions(accountId)).find((s) => s.id === login.sessionId)!;
  assert.equal((await stored()).lastActivityAt, NOW.toISOString());
  assert.equal((await stored()).stepUpVerifiedAt, NOW.toISOString());

  // Activity stamp (authenticate past the one-minute throttle):
  // lastActivityAt advances, stepUpVerifiedAt stands.
  clock = new Date(clock.getTime() + 61_000);
  await service.authenticate(login.sessionToken);
  assert.equal((await stored()).lastActivityAt, clock.toISOString());
  assert.equal((await stored()).stepUpVerifiedAt, NOW.toISOString());

  // Step-up stamp: both advance together.
  clock = new Date(clock.getTime() + 61_000);
  const stepped = await service.stepUp(
    accountId, login.sessionId, { password: valid.password });
  assert.equal(stepped.stepUpVerifiedAt, clock.toISOString());
  assert.equal((await stored()).stepUpVerifiedAt, clock.toISOString());
  assert.equal((await stored()).lastActivityAt, clock.toISOString());

  // Stamps never move backwards under a skewed clock.
  const peak = clock.toISOString();
  clock = new Date(clock.getTime() - 30_000);
  await service.stepUp(accountId, login.sessionId, { password: valid.password });
  assert.equal((await stored()).stepUpVerifiedAt, peak);
  assert.equal((await stored()).lastActivityAt, peak);
  clock = new Date(clock.getTime() + 30_000);

  // Missing and another account's session ids refuse like a dead one.
  await expectCode(
    service.stepUp(accountId, "no-such-session", { password: valid.password }),
    "SESSION_REVOKED");
  await service.register({ ...valid, email: "other@example.com", handle: "other_h" });
  const otherId = await registeredId(repo, "other@example.com");
  const other = await loginOk(service, "other@example.com", valid.password);
  await expectCode(
    service.stepUp(accountId, other.sessionId, { password: valid.password }),
    "SESSION_REVOKED");
  assert.equal(
    (await repo.listSessions(otherId))[0]!.stepUpVerifiedAt, clock.toISOString());

  // A revoked session cannot be stamped back to life.
  await service.revokeSession(accountId, login.sessionId, "logout");
  await expectCode(
    service.stepUp(accountId, login.sessionId, { password: valid.password }),
    "SESSION_REVOKED");
  await expectCode(service.authenticate(login.sessionToken), "SESSION_REVOKED");
  assert.equal((await stored()).stepUpVerifiedAt, peak);
});

test("session stamps: a session that dies before the activity stamp fails authenticate", async () => {
  let clock = new Date(NOW);
  const repo = new InMemoryIdentityRepository();
  const { service } = makeService({ repo, now: () => new Date(clock) });
  await service.register(valid);
  const accountId = await registeredId(repo);
  const login = await loginOk(service, valid.email, valid.password, "phone");

  // Simulate the race the atomic stamp exists for: the session is
  // revoked after authenticate's lookup, before its stamp lands.
  const stamp = repo.stampSessionActivity.bind(repo);
  repo.stampSessionActivity = async (acct, sessionId, nowIso) => {
    await repo.revokeSessionById(acct, sessionId, nowIso);
    return stamp(acct, sessionId, nowIso);
  };
  clock = new Date(clock.getTime() + 61_000);
  await expectCode(service.authenticate(login.sessionToken), "SESSION_REVOKED");
  const stored = (await repo.listSessions(accountId))
    .find((s) => s.id === login.sessionId)!;
  assert.ok(stored.revokedAt !== undefined);
  assert.equal(stored.lastActivityAt, NOW.toISOString(), "dead session was not stamped");
});

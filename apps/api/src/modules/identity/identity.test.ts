import assert from "node:assert/strict";
import { test } from "node:test";
import { IdentityError } from "./errors.ts";
import { InMemoryIdentityRepository } from "./memory-repository.ts";
import { identityRoutes } from "./routes.ts";
import { IdentityService } from "./service.ts";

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

const valid = {
  email: "Midul@Example.com",
  handle: "midul_h",
  displayName: "Midul",
  password: "correct horse battery",
  dateOfBirth: "2000-01-15",
};

async function expectCode(promise: Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(promise, (err: unknown) => {
    assert.ok(err instanceof IdentityError, `expected IdentityError, got ${String(err)}`);
    assert.equal(err.code, code);
    assert.ok(err.messageBn.length > 0);
    return true;
  });
}

test("register creates one account, honest unverified state without a mailer", async () => {
  const { service } = makeService();
  const result = await service.register(valid);
  assert.equal(result.handle, "midul_h");
  assert.equal(result.emailVerified, false);
  assert.equal(result.verificationDelivery, "not_configured");
});

test("register reports queued only when a real mailer accepts, failed when it throws", async () => {
  const ok = makeService({
    mailer: {
      sendVerificationEmail: async () => {},
      sendRecoveryEmail: async () => {},
    },
  });
  assert.equal((await ok.service.register(valid)).verificationDelivery, "queued");

  const bad = makeService({
    mailer: {
      sendVerificationEmail: async () => {
        throw new Error("provider down");
      },
      sendRecoveryEmail: async () => {},
    },
  });
  assert.equal((await bad.service.register(valid)).verificationDelivery, "failed");
});

test("duplicate email or phone cannot open a second account", async () => {
  const { service } = makeService();
  await service.register({ ...valid, phone: "+8801712345678" });
  await expectCode(
    service.register({ ...valid, handle: "other_h" }),
    "IDENTITY_DUPLICATE",
  );
  await expectCode(
    service.register({
      ...valid,
      email: "other@example.com",
      handle: "other_h",
      phone: "+880 1712-345678",
    }),
    "IDENTITY_DUPLICATE",
  );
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
  assert.ok(ok.accountId);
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
  const { accountId } = await service.register(valid);
  const login = await service.login("midul@example.com", valid.password, "phone");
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
  await expectCode(service.login(valid.email, "wrong password!"), "AUTH_INVALID");
  await expectCode(service.login("nobody@example.com", valid.password), "AUTH_INVALID");
});

test("repeated failures lock login temporarily, then it recovers", async () => {
  let clock = new Date(NOW);
  const { service } = makeService({
    now: () => new Date(clock),
    config: { maxFailedLogins: 3, lockoutMs: 60_000 },
  });
  await service.register(valid);
  for (let i = 0; i < 3; i++) {
    await expectCode(service.login(valid.email, "wrong password!"), "AUTH_INVALID");
  }
  await expectCode(service.login(valid.email, valid.password), "LOGIN_LOCKED");
  clock = new Date(clock.getTime() + 61_000);
  const login = await service.login(valid.email, valid.password);
  assert.ok(login.sessionToken);
});

test("revoked session fails immediately; other accounts' sessions are invisible", async () => {
  const { service } = makeService();
  const a = await service.register(valid);
  const b = await service.register({
    ...valid,
    email: "b@example.com",
    handle: "user_b",
  });
  const loginA = await service.login(valid.email, valid.password);
  await expectCode(service.revokeSession(b.accountId, loginA.sessionId), "SESSION_REVOKED");
  await service.revokeSession(a.accountId, loginA.sessionId);
  await expectCode(service.authenticate(loginA.sessionToken), "SESSION_REVOKED");
  const sessions = await service.listSessions(a.accountId);
  assert.equal(sessions[0]!.revoked, true);
});

test("expired session is rejected", async () => {
  let clock = new Date(NOW);
  const { service } = makeService({
    now: () => new Date(clock),
    config: { sessionTtlMs: 1000 },
  });
  await service.register(valid);
  const login = await service.login(valid.email, valid.password);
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
    },
  });
  await service.register(valid);
  const login = await service.login(valid.email, valid.password);
  const request = await service.requestRecovery(valid.email);
  assert.equal(request.delivery, "queued");
  assert.equal(sent.length, 1);
  await service.consumeRecovery(sent[0], "a brand new password");
  await expectCode(service.authenticate(login.sessionToken), "SESSION_REVOKED");
  await expectCode(service.login(valid.email, valid.password), "AUTH_INVALID");
  assert.ok((await service.login(valid.email, "a brand new password")).sessionToken);
  await expectCode(service.consumeRecovery(sent[0], "another new password"), "RECOVERY_INVALID");
});

test("recovery request does not reveal whether the account exists", async () => {
  const { service } = makeService();
  const unknown = await service.requestRecovery("ghost@example.com");
  assert.equal(unknown.accepted, true);
  assert.equal(unknown.delivery, "not_configured");
});

test("backup codes need step-up, are single-use, and reissue invalidates the old set", async () => {
  const { service } = makeService();
  const { accountId } = await service.register(valid);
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
  const { service } = makeService();
  await service.register({ ...valid, phone: "+8801712345678" });
  const pub = await service.getPublicProfile("midul_h");
  const keys = Object.keys(pub);
  for (const forbidden of ["email", "phone", "dateOfBirth", "passwordHash"]) {
    assert.ok(!keys.includes(forbidden), `public profile leaked ${forbidden}`);
  }
  assert.equal(pub.avatarUrl, null);
});

test("profile patch rejects forbidden fields, accepts allowed ones", async () => {
  const { service } = makeService();
  const { accountId } = await service.register(valid);
  await expectCode(
    service.updateProfile(accountId, { verificationLevel: "enhanced" }),
    "PROFILE_FIELD_FORBIDDEN",
  );
  await expectCode(service.updateProfile(accountId, { email: "new@example.com" }), "PROFILE_FIELD_FORBIDDEN");
  const updated = await service.updateProfile(accountId, { displayName: "Midul H", locale: "en" });
  assert.equal(updated.displayName, "Midul H");
  assert.equal(updated.locale, "en");
});

test("contact already linked elsewhere is rejected; own contact is idempotent", async () => {
  const { service } = makeService();
  const a = await service.register({ ...valid, phone: "+8801712345678" });
  const b = await service.register({ ...valid, email: "b@example.com", handle: "user_b" });
  await expectCode(service.addContact(b.accountId, "phone", "+8801712345678"), "CONTACT_IN_USE");
  const own = await service.addContact(a.accountId, "phone", "+8801712345678");
  assert.equal(own.accountId, a.accountId);
  const added = await service.addContact(b.accountId, "phone", "+8801812345678");
  assert.equal(added.verified, false);
});

test("verification request stays pending; level is never self-raised", async () => {
  const { service } = makeService();
  const { accountId } = await service.register(valid);
  const request = await service.requestVerification(accountId, "document", "evidence-1");
  assert.equal(request.status, "pending");
  const profile = await service.getPrivateProfile(accountId);
  assert.equal(profile.verificationLevel, "none");
});

test("closure is blocked by outstanding items, otherwise closes and revokes sessions", async () => {
  const blocked = makeService({
    closureBlockers: { listBlockers: async () => ["unpaid_invoice"] },
  });
  const a = await blocked.service.register(valid);
  await expectCode(blocked.service.requestClosure(a.accountId), "CLOSURE_BLOCKED");

  const { service } = makeService();
  const b = await service.register(valid);
  const login = await service.login(valid.email, valid.password);
  assert.deepEqual(await service.requestClosure(b.accountId), { closed: true });
  await expectCode(service.authenticate(login.sessionToken), "SESSION_REVOKED");
  await expectCode(service.login(valid.email, valid.password), "ACCOUNT_CLOSED");
});

test("export contains own data and no secrets", async () => {
  const { service } = makeService();
  const { accountId } = await service.register(valid);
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
    assert.ok(route.permission === "public" || route.permission === "authenticated");
  }
  const register = routes.find((r) => r.path === "/api/v1/identity/accounts")!;
  const created = await register.handler({
    params: {},
    body: { ...valid },
    accountId: undefined,
    requestId: "req-1",
  });
  assert.equal(created.status, 201);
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

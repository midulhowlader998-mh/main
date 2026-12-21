import assert from "node:assert/strict";
import { test } from "node:test";
import { IdentityError } from "../errors.ts";
import { InMemoryPasskeyRepository } from "./memory-repository.ts";
import { PasskeyService } from "./service.ts";
import { TestAuthenticator, encodeCbor } from "./test-authenticator.ts";
import { parsePasskeyConfig, validatePasskeyConfig } from "./types.ts";
import type { PasskeyAccountInfo, PasskeyEvent } from "./types.ts";

const ORIGIN = "https://example.com";
const RP_ID = "example.com";

function harness(options: { maxCredentials?: number } = {}) {
  const accounts = new Map<string, PasskeyAccountInfo>([
    ["acct-1", { status: "active", emailVerified: true, handle: "midul" }],
    ["acct-2", { status: "active", emailVerified: false, handle: "other" }],
    ["acct-closed", { status: "closed", emailVerified: true, handle: "gone" }],
  ]);
  const events: PasskeyEvent[] = [];
  let nowMs = Date.parse("2030-01-01T00:00:00.000Z");
  const repo = new InMemoryPasskeyRepository();
  const service = new PasskeyService({
    repo,
    config: validatePasskeyConfig({
      rpId: RP_ID, rpName: "Example", origins: [ORIGIN],
      ...(options.maxCredentials
        ? { maxCredentialsPerAccount: options.maxCredentials } : {}),
    }),
    accountLookup: async (id) => accounts.get(id) ?? null,
    onPasskeyEvent: (event) => { events.push(event); },
    now: () => new Date(nowMs),
  });
  return {
    service, repo, events, accounts,
    nowIso: () => new Date(nowMs).toISOString(),
    advance: (ms: number) => { nowMs += ms; },
  };
}

async function register(
  h: ReturnType<typeof harness>,
  accountId: string,
  authenticator: TestAuthenticator,
  overrides: Parameters<TestAuthenticator["createResponse"]>[2] = {},
  label: unknown = "আমার ফোন",
) {
  const options = await h.service.beginRegistration(accountId, h.nowIso());
  const response = authenticator.createResponse(
    { challenge: options.challenge, rpId: options.rp.id, userId: options.user.id },
    ORIGIN, overrides);
  return h.service.finishRegistration(accountId, h.nowIso(), response, label);
}

async function authenticate(
  h: ReturnType<typeof harness>,
  authenticator: TestAuthenticator,
  overrides: Parameters<TestAuthenticator["getResponse"]>[2] = {},
) {
  const options = await h.service.beginAuthentication();
  const response = authenticator.getResponse(
    { challenge: options.challenge, rpId: options.rpId }, ORIGIN, overrides);
  return h.service.finishAuthentication(response);
}

async function expectCode(promise: Promise<unknown>, code: string) {
  await assert.rejects(promise, (err: unknown) => {
    assert.ok(err instanceof IdentityError, String(err));
    assert.equal((err as IdentityError).code, code);
    return true;
  });
}

test("config: valid passes, broken fails at construction, env partial throws", () => {
  assert.equal(parsePasskeyConfig({}), null);
  assert.throws(() => parsePasskeyConfig({ WEBAUTHN_RP_ID: "example.com" }), TypeError);
  const parsed = parsePasskeyConfig({
    WEBAUTHN_RP_ID: "example.com", WEBAUTHN_RP_NAME: "Example",
    WEBAUTHN_ORIGINS: "https://example.com, https://app.example.com",
  });
  assert.equal(parsed?.origins.length, 2);
  assert.throws(() => validatePasskeyConfig({
    rpId: "https://example.com", rpName: "X", origins: [ORIGIN],
  }), TypeError);
  assert.throws(() => validatePasskeyConfig({
    rpId: RP_ID, rpName: "X", origins: ["https://evil.test"],
  }), TypeError);
  assert.throws(() => validatePasskeyConfig({
    rpId: RP_ID, rpName: "X", origins: ["http://example.com"],
  }), TypeError);
  assert.throws(() => validatePasskeyConfig({
    rpId: RP_ID, rpName: "X", origins: ["https://example.com/path"],
  }), TypeError);
  assert.throws(() => validatePasskeyConfig({
    rpId: RP_ID, rpName: "X", origins: [],
  }), TypeError);
  // localhost development is the one http exception, rpId must match.
  assert.ok(validatePasskeyConfig({
    rpId: "localhost", rpName: "Dev", origins: ["http://localhost:3000"],
  }));
});

test("main flow ES256: register -> authenticate -> list -> revoke -> revoked fails", async () => {
  const h = harness();
  const auth = new TestAuthenticator({ alg: -7 });
  const view = await register(h, "acct-1", auth);
  assert.equal(view.label, "আমার ফোন");
  assert.equal(view.backedUp, true);
  assert.equal(view.cloneSuspected, false);
  // The view carries no key material or credential id.
  assert.deepEqual(Object.keys(view).sort(),
    ["backedUp", "cloneSuspected", "createdAt", "id", "label", "lastUsedAt", "transports"]);

  const result = await authenticate(h, auth);
  assert.equal(result.accountId, "acct-1");
  assert.equal(result.emailVerified, true);
  assert.equal(result.passkeyId, view.id);

  const list = await h.service.listPasskeys("acct-1");
  assert.equal(list.length, 1);
  assert.notEqual(list[0]!.lastUsedAt, null);

  assert.deepEqual(
    await h.service.revokePasskey("acct-1", h.nowIso(), view.id), { revoked: true });
  assert.equal((await h.service.listPasskeys("acct-1")).length, 0);
  await expectCode(authenticate(h, auth), "PASSKEY_FAILED");
  // Idempotent second revoke, one audit event only.
  assert.deepEqual(
    await h.service.revokePasskey("acct-1", h.nowIso(), view.id), { revoked: true });
  assert.equal(h.events.filter((e) => e.outcome === "passkey_revoked").length, 1);
  assert.deepEqual(h.events.map((e) => e.outcome), [
    "passkey_registered", "passkey_authenticated",
    "passkey_revoked", "passkey_authentication_failed",
  ]);
});

test("main flow EdDSA and packed self-attestation", async () => {
  const h = harness();
  const ed = new TestAuthenticator({ alg: -8 });
  await register(h, "acct-1", ed);
  assert.equal((await authenticate(h, ed)).accountId, "acct-1");

  const packed = new TestAuthenticator({ alg: -7 });
  await register(h, "acct-2", packed, { fmt: "packed" });
  assert.equal((await authenticate(h, packed)).accountId, "acct-2");
});

test("options shapes: excludeCredentials, usernameless allow-list, UV required", async () => {
  const h = harness();
  const auth = new TestAuthenticator();
  await register(h, "acct-1", auth);
  const reg = await h.service.beginRegistration("acct-1", h.nowIso());
  assert.equal(reg.excludeCredentials.length, 1);
  assert.equal(reg.excludeCredentials[0]!.id, auth.credentialId.toString("base64url"));
  assert.equal(reg.authenticatorSelection.userVerification, "required");
  assert.equal(reg.authenticatorSelection.residentKey, "required");
  assert.deepEqual(reg.pubKeyCredParams.map((p) => p.alg), [-7, -8]);
  assert.equal(reg.user.name, "midul"); // handle, never the email
  const login = await h.service.beginAuthentication();
  assert.deepEqual(login.allowCredentials, []);
  assert.equal(login.userVerification, "required");
  assert.equal(login.rpId, RP_ID);
});

test("same user handle is reused across registrations of one account", async () => {
  const h = harness();
  const first = await h.service.beginRegistration("acct-1", h.nowIso());
  const auth1 = new TestAuthenticator();
  await h.service.finishRegistration("acct-1", h.nowIso(),
    auth1.createResponse(
      { challenge: first.challenge, rpId: RP_ID, userId: first.user.id }, ORIGIN),
    "one");
  const second = await h.service.beginRegistration("acct-1", h.nowIso());
  assert.equal(second.user.id, first.user.id);
  const other = await h.service.beginRegistration("acct-2", h.nowIso());
  assert.notEqual(other.user.id, first.user.id);
});

test("duplicate credential: own, another account's, and after revoke all generic", async () => {
  const h = harness();
  const auth = new TestAuthenticator();
  const view = await register(h, "acct-1", auth);
  await expectCode(register(h, "acct-1", auth), "PASSKEY_FAILED");
  await expectCode(register(h, "acct-2", auth), "PASSKEY_FAILED");
  await h.service.revokePasskey("acct-1", h.nowIso(), view.id);
  await expectCode(register(h, "acct-1", auth), "PASSKEY_FAILED");
  assert.equal((await h.service.listPasskeys("acct-2")).length, 0);
});

test("challenge: replay, expiry, wrong purpose and wrong account all fail", async () => {
  const h = harness();
  const auth = new TestAuthenticator();
  const options = await h.service.beginRegistration("acct-1", h.nowIso());
  const response = auth.createResponse(
    { challenge: options.challenge, rpId: RP_ID, userId: options.user.id }, ORIGIN);
  await h.service.finishRegistration("acct-1", h.nowIso(), response, "x");
  // Replay of the exact same response: challenge already spent.
  await expectCode(
    h.service.finishRegistration("acct-1", h.nowIso(), response, "x"),
    "PASSKEY_FAILED");

  // Expired challenge.
  const auth2 = new TestAuthenticator();
  const options2 = await h.service.beginRegistration("acct-1", h.nowIso());
  const response2 = auth2.createResponse(
    { challenge: options2.challenge, rpId: RP_ID, userId: options2.user.id }, ORIGIN);
  h.advance(6 * 60_000);
  await expectCode(
    h.service.finishRegistration("acct-1", h.nowIso(), response2, "x"),
    "PASSKEY_FAILED");
  assert.equal((await h.service.listPasskeys("acct-1")).length, 1);

  // Registration challenge presented by another account burns + fails.
  const auth3 = new TestAuthenticator();
  const options3 = await h.service.beginRegistration("acct-1", h.nowIso());
  const response3 = auth3.createResponse(
    { challenge: options3.challenge, rpId: RP_ID, userId: options3.user.id }, ORIGIN);
  await expectCode(
    h.service.finishRegistration("acct-2", h.nowIso(), response3, "x"),
    "PASSKEY_FAILED");
  await expectCode(
    h.service.finishRegistration("acct-1", h.nowIso(), response3, "x"),
    "PASSKEY_FAILED");

  // Authentication challenge cannot register; registration cannot log in.
  const loginOptions = await h.service.beginAuthentication();
  const auth4 = new TestAuthenticator();
  const response4 = auth4.createResponse(
    { challenge: loginOptions.challenge, rpId: RP_ID, userId: "AAAA" }, ORIGIN);
  await expectCode(
    h.service.finishRegistration("acct-1", h.nowIso(), response4, "x"),
    "PASSKEY_FAILED");
  const regOptions = await h.service.beginRegistration("acct-1", h.nowIso());
  const getResponse = auth.getResponse(
    { challenge: regOptions.challenge, rpId: RP_ID }, ORIGIN);
  await expectCode(h.service.finishAuthentication(getResponse), "PASSKEY_FAILED");
});

test("parallel finish with one challenge: exactly one wins", async () => {
  const h = harness();
  const auth = new TestAuthenticator();
  await register(h, "acct-1", auth);
  const options = await h.service.beginAuthentication();
  const response = auth.getResponse(
    { challenge: options.challenge, rpId: RP_ID }, ORIGIN);
  const results = await Promise.allSettled([
    h.service.finishAuthentication(response),
    h.service.finishAuthentication(response),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.filter((r) => r.status === "rejected").length, 1);
});

test("origin, RP, crossOrigin, type, UP and UV are all enforced", async () => {
  const h = harness();
  const cases: Parameters<TestAuthenticator["createResponse"]>[2][] = [
    { origin: "https://evil.test" },
    { origin: "https://app.example.com" }, // subdomain not in allowlist
    { rpId: "evil.test" },
    { crossOrigin: true },
    { clientDataType: "webauthn.get" },
    { flags: 0x04 | 0x40 }, // no UP
    { flags: 0x01 | 0x40 }, // no UV
    { flags: 0x01 | 0x04 }, // no AT on create
  ];
  for (const overrides of cases) {
    const auth = new TestAuthenticator();
    await expectCode(register(h, "acct-1", auth, overrides), "PASSKEY_FAILED");
  }
  assert.equal((await h.service.listPasskeys("acct-1")).length, 0);

  const auth = new TestAuthenticator();
  await register(h, "acct-1", auth);
  await expectCode(authenticate(h, auth, { origin: "https://evil.test" }),
    "PASSKEY_FAILED");
  await expectCode(authenticate(h, auth, { flags: 0x01 }), "PASSKEY_FAILED"); // no UV
  await expectCode(authenticate(h, auth, { flags: 0x01 | 0x04 | 0x40 }),
    "PASSKEY_FAILED"); // AT on get
  // Still works afterwards: failures burned only their own challenges.
  assert.equal((await authenticate(h, auth)).accountId, "acct-1");
});

test("unsupported attestation formats and x5c are rejected honestly", async () => {
  const h = harness();
  for (const fmt of ["tpm", "android-key", "apple", "fido-u2f"]) {
    const auth = new TestAuthenticator();
    await expectCode(register(h, "acct-1", auth, { fmt }), "PASSKEY_FAILED");
  }
  const auth = new TestAuthenticator();
  await expectCode(register(h, "acct-1", auth, {
    fmt: "packed",
    attStmt: new Map<string, never>([
      ["alg", -7 as never], ["sig", Buffer.from([1]) as never],
      ["x5c", [Buffer.from([2])] as never],
    ]),
  }), "PASSKEY_FAILED");
  // "none" with a non-empty attStmt is not none.
  const auth2 = new TestAuthenticator();
  await expectCode(register(h, "acct-1", auth2, {
    fmt: "none",
    attStmt: new Map([["sig", Buffer.from([1])]]),
  }), "PASSKEY_FAILED");
});

test("counter: regression and stuck counter fail as clone, zero-counter passes", async () => {
  const h = harness();
  const auth = new TestAuthenticator({ signCount: 5 });
  const view = await register(h, "acct-1", auth);
  assert.equal((await authenticate(h, auth, { signCount: 6 })).accountId, "acct-1");
  // Same counter again (cloned authenticator replaying its state).
  await expectCode(authenticate(h, auth, { signCount: 6 }), "PASSKEY_FAILED");
  // Backwards.
  await expectCode(authenticate(h, auth, { signCount: 3 }), "PASSKEY_FAILED");
  const list = await h.service.listPasskeys("acct-1");
  assert.equal(list[0]!.cloneSuspected, true);
  assert.equal(list[0]!.id, view.id);
  assert.ok(h.events.some((e) => e.outcome === "passkey_clone_suspected"));
  // A genuinely advancing counter still works after the suspicion stamp.
  assert.equal((await authenticate(h, auth, { signCount: 7 })).accountId, "acct-1");

  const synced = new TestAuthenticator({ zeroCounter: true });
  await register(h, "acct-2", synced);
  assert.equal((await authenticate(h, synced)).accountId, "acct-2");
  assert.equal((await authenticate(h, synced)).accountId, "acct-2");
});

test("step-up freshness gates register and revoke, not list or login", async () => {
  const h = harness();
  const stale = new Date(Date.parse(h.nowIso()) - 11 * 60_000).toISOString();
  await expectCode(h.service.beginRegistration("acct-1", stale), "MFA_REQUIRED");
  await expectCode(h.service.beginRegistration("acct-1", null), "MFA_REQUIRED");
  await expectCode(h.service.beginRegistration("acct-1", "garbage"), "MFA_REQUIRED");
  const auth = new TestAuthenticator();
  const view = await register(h, "acct-1", auth);
  await expectCode(h.service.revokePasskey("acct-1", stale, view.id), "MFA_REQUIRED");
  assert.equal((await h.service.listPasskeys("acct-1")).length, 1);
  assert.equal((await authenticate(h, auth)).accountId, "acct-1");
});

test("cap: registration beyond the live limit fails honestly, revoke frees a slot", async () => {
  const h = harness({ maxCredentials: 2 });
  const a = new TestAuthenticator();
  const b = new TestAuthenticator();
  const viewA = await register(h, "acct-1", a);
  await register(h, "acct-1", b);
  await expectCode(register(h, "acct-1", new TestAuthenticator()), "VALIDATION_ERROR");
  await h.service.revokePasskey("acct-1", h.nowIso(), viewA.id);
  await register(h, "acct-1", new TestAuthenticator());
  assert.equal((await h.service.listPasskeys("acct-1")).length, 2);
});

test("other account's passkey is invisible and unrevocable; unknown id same failure", async () => {
  const h = harness();
  const auth = new TestAuthenticator();
  const view = await register(h, "acct-1", auth);
  assert.equal((await h.service.listPasskeys("acct-2")).length, 0);
  await expectCode(h.service.revokePasskey("acct-2", h.nowIso(), view.id),
    "PASSKEY_FAILED");
  await expectCode(h.service.revokePasskey("acct-1", h.nowIso(), "no-such-id"),
    "PASSKEY_FAILED");
  assert.equal((await authenticate(h, auth)).accountId, "acct-1");
});

test("closed and unknown accounts cannot register or authenticate", async () => {
  const h = harness();
  await expectCode(h.service.beginRegistration("acct-closed", h.nowIso()),
    "ACCOUNT_CLOSED");
  await expectCode(h.service.beginRegistration("ghost", h.nowIso()),
    "ACCOUNT_NOT_FOUND");
  const auth = new TestAuthenticator();
  await register(h, "acct-1", auth);
  h.accounts.set("acct-1", { status: "closed", emailVerified: true, handle: "midul" });
  await expectCode(authenticate(h, auth), "PASSKEY_FAILED");
});

test("unknown credential, wrong user handle and tampered signature fail generically", async () => {
  const h = harness();
  const stranger = new TestAuthenticator();
  await expectCode(authenticate(h, stranger), "PASSKEY_FAILED");

  const auth = new TestAuthenticator();
  await register(h, "acct-1", auth);
  await expectCode(
    authenticate(h, auth, { userHandle: Buffer.alloc(32, 9).toString("base64url") }),
    "PASSKEY_FAILED");
  // No user handle at all is acceptable; credential id decides.
  assert.equal((await authenticate(h, auth, { userHandle: null })).accountId, "acct-1");

  const options = await h.service.beginAuthentication();
  const response = auth.getResponse(
    { challenge: options.challenge, rpId: RP_ID }, ORIGIN) as any;
  const sig = Buffer.from(response.response.signature, "base64url");
  sig[sig.length - 1] ^= 0xff;
  response.response.signature = sig.toString("base64url");
  await expectCode(h.service.finishAuthentication(response), "PASSKEY_FAILED");
});

test("malformed responses fail generically and store nothing", async () => {
  const h = harness();
  const bad: unknown[] = [
    null, "x", {}, { type: "public-key" },
    { type: "public-key", id: "!!!", response: {} },
    { type: "public-key", id: Buffer.alloc(32).toString("base64url"),
      response: { clientDataJSON: "e30", attestationObject: "e30" } },
    // Padding is not canonical base64url here.
    { type: "public-key", id: `${Buffer.alloc(32).toString("base64url")}=`,
      response: { clientDataJSON: "e30", attestationObject: "e30" } },
  ];
  for (const response of bad) {
    await expectCode(
      h.service.finishRegistration("acct-1", h.nowIso(), response, "x"),
      "PASSKEY_FAILED");
    await expectCode(h.service.finishAuthentication(response), "PASSKEY_FAILED");
  }
  assert.equal((await h.service.listPasskeys("acct-1")).length, 0);
});

test("extra response fields (incl. private-key-shaped) are never stored", async () => {
  const h = harness();
  const auth = new TestAuthenticator();
  const options = await h.service.beginRegistration("acct-1", h.nowIso());
  const response = auth.createResponse(
    { challenge: options.challenge, rpId: RP_ID, userId: options.user.id },
    ORIGIN) as any;
  response.response.privateKey = "should-never-be-stored";
  response.response.biometric = "should-never-be-stored";
  const view = await h.service.finishRegistration(
    "acct-1", h.nowIso(), response, "phone");
  const stored = await h.repo.listCredentialsByAccount("acct-1");
  assert.equal(stored.length, 1);
  assert.ok(!JSON.stringify(stored).includes("should-never-be-stored"));
  assert.ok(!JSON.stringify(view).includes("should-never-be-stored"));
  assert.ok(!JSON.stringify(h.events).includes("should-never-be-stored"));
});

test("audit hook failure never changes the answer", async () => {
  const h = harness();
  const failing = new PasskeyService({
    repo: h.repo,
    config: validatePasskeyConfig({ rpId: RP_ID, rpName: "Example", origins: [ORIGIN] }),
    accountLookup: async () => ({ status: "active", emailVerified: true, handle: "midul" }),
    onPasskeyEvent: () => { throw new Error("audit down"); },
    onPasskeyEventError: () => { throw new Error("observer down too"); },
    now: () => new Date(h.nowIso()),
  });
  const auth = new TestAuthenticator();
  const options = await failing.beginRegistration("acct-1", h.nowIso());
  const view = await failing.finishRegistration("acct-1", h.nowIso(),
    auth.createResponse(
      { challenge: options.challenge, rpId: RP_ID, userId: options.user.id }, ORIGIN),
    "phone");
  assert.ok(view.id);
});

test("kill-switch gate blocks registration only", async () => {
  const h = harness();
  let enabled = true;
  const gated = new PasskeyService({
    repo: h.repo,
    config: validatePasskeyConfig({ rpId: RP_ID, rpName: "Example", origins: [ORIGIN] }),
    accountLookup: async (id) => h.accounts.get(id) ?? null,
    assertMutationsEnabled: () => {
      if (!enabled) throw new IdentityError("MODULE_DISABLED");
    },
    now: () => new Date(h.nowIso()),
  });
  const auth = new TestAuthenticator();
  const options = await gated.beginRegistration("acct-1", h.nowIso());
  const view = await gated.finishRegistration("acct-1", h.nowIso(),
    auth.createResponse(
      { challenge: options.challenge, rpId: RP_ID, userId: options.user.id }, ORIGIN),
    "phone");
  enabled = false;
  await expectCode(gated.beginRegistration("acct-1", h.nowIso()), "MODULE_DISABLED");
  // Login and revoke stay available while frozen (design 2.3).
  const login = await gated.beginAuthentication();
  const result = await gated.finishAuthentication(
    auth.getResponse({ challenge: login.challenge, rpId: RP_ID }, ORIGIN));
  assert.equal(result.accountId, "acct-1");
  assert.deepEqual(await gated.revokePasskey("acct-1", h.nowIso(), view.id),
    { revoked: true });
});

test("label sanitisation mirrors deviceLabel (control chars out, 120 cap)", async () => {
  const h = harness();
  const auth = new TestAuthenticator();
  const view = await register(h, "acct-1", auth, {}, "  ফোন\u202e<script>  ");
  assert.equal(view.label, "ফোন<script>");
  const auth2 = new TestAuthenticator();
  const view2 = await register(h, "acct-1", auth2, {}, "x".repeat(200));
  assert.equal(view2.label.length, 120);
  const auth3 = new TestAuthenticator();
  const view3 = await register(h, "acct-1", auth3, {}, 42);
  assert.equal(view3.label, "unknown");
});

test("attestation object with trailing bytes or extra keys is rejected", async () => {
  const h = harness();
  const auth = new TestAuthenticator();
  const options = await h.service.beginRegistration("acct-1", h.nowIso());
  const response = auth.createResponse(
    { challenge: options.challenge, rpId: RP_ID, userId: options.user.id },
    ORIGIN) as any;
  const object = Buffer.from(response.response.attestationObject, "base64url");
  response.response.attestationObject =
    Buffer.concat([object, Buffer.from([0x00])]).toString("base64url");
  await expectCode(
    h.service.finishRegistration("acct-1", h.nowIso(), response, "x"),
    "PASSKEY_FAILED");

  const auth2 = new TestAuthenticator();
  const options2 = await h.service.beginRegistration("acct-1", h.nowIso());
  const response2 = auth2.createResponse(
    { challenge: options2.challenge, rpId: RP_ID, userId: options2.user.id },
    ORIGIN) as any;
  const decoded = Buffer.from(response2.response.attestationObject, "base64url");
  void decoded;
  const withExtra = encodeCbor(new Map<string, never>([
    ["fmt", "none" as never],
    ["attStmt", new Map() as never],
    ["authData", Buffer.alloc(37) as never],
    ["extra", 1 as never],
  ]));
  response2.response.attestationObject = withExtra.toString("base64url");
  await expectCode(
    h.service.finishRegistration("acct-1", h.nowIso(), response2, "x"),
    "PASSKEY_FAILED");
});

// ---- QA/Security return-cycle regressions -----------------------------------

test("regression: credential id length mismatch is PASSKEY_FAILED, not a crash", async () => {
  const h = harness();
  const auth = new TestAuthenticator();
  const options = await h.service.beginRegistration("acct-1", h.nowIso());
  const response = auth.createResponse(
    { challenge: options.challenge, rpId: RP_ID, userId: options.user.id },
    ORIGIN) as any;
  response.id = Buffer.alloc(16, 1).toString("base64url");
  response.rawId = response.id;
  await expectCode(
    h.service.finishRegistration("acct-1", h.nowIso(), response, "x"),
    "PASSKEY_FAILED");
  assert.equal((await h.service.listPasskeys("acct-1")).length, 0);
});

test("regression: cap holds under parallel registration finishes", async () => {
  const h = harness({ maxCredentials: 1 });
  const a = new TestAuthenticator();
  const b = new TestAuthenticator();
  const o1 = await h.service.beginRegistration("acct-1", h.nowIso());
  const o2 = await h.service.beginRegistration("acct-1", h.nowIso());
  const results = await Promise.allSettled([
    h.service.finishRegistration("acct-1", h.nowIso(),
      a.createResponse(
        { challenge: o1.challenge, rpId: RP_ID, userId: o1.user.id }, ORIGIN), "a"),
    h.service.finishRegistration("acct-1", h.nowIso(),
      b.createResponse(
        { challenge: o2.challenge, rpId: RP_ID, userId: o2.user.id }, ORIGIN), "b"),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal((await h.service.listPasskeys("acct-1")).length, 1);
});

test("regression: wrong-origin presentation burns the challenge in both ceremonies", async () => {
  const h = harness();
  const auth = new TestAuthenticator();
  await register(h, "acct-1", auth);
  const login = await h.service.beginAuthentication();
  await expectCode(h.service.finishAuthentication(auth.getResponse(
    { challenge: login.challenge, rpId: RP_ID }, ORIGIN,
    { origin: "https://evil.test" })), "PASSKEY_FAILED");
  await expectCode(h.service.finishAuthentication(auth.getResponse(
    { challenge: login.challenge, rpId: RP_ID }, ORIGIN)), "PASSKEY_FAILED");

  const auth2 = new TestAuthenticator();
  const reg = await h.service.beginRegistration("acct-1", h.nowIso());
  await expectCode(h.service.finishRegistration("acct-1", h.nowIso(),
    auth2.createResponse(
      { challenge: reg.challenge, rpId: RP_ID, userId: reg.user.id }, ORIGIN,
      { origin: "https://evil.test" }), "x"), "PASSKEY_FAILED");
  await expectCode(h.service.finishRegistration("acct-1", h.nowIso(),
    auth2.createResponse(
      { challenge: reg.challenge, rpId: RP_ID, userId: reg.user.id }, ORIGIN),
    "x"), "PASSKEY_FAILED");
  assert.ok(h.events.some((e) => e.outcome === "passkey_registration_failed"));
});

test("regression: overlapping first registrations share one user handle", async () => {
  const h = harness();
  const o1 = await h.service.beginRegistration("acct-1", h.nowIso());
  const o2 = await h.service.beginRegistration("acct-1", h.nowIso());
  assert.equal(o2.user.id, o1.user.id);
});

test("regression: label truncation never splits a surrogate pair", async () => {
  const h = harness();
  const view = await register(
    h, "acct-1", new TestAuthenticator(), {}, "x" + "😀".repeat(100));
  assert.ok(view.label.length <= 120);
  const loneSurrogate =
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  assert.ok(!loneSurrogate.test(view.label));
});

test("regression: backup-state without backup-eligibility is rejected", async () => {
  const h = harness();
  const auth = new TestAuthenticator();
  await expectCode(
    register(h, "acct-1", auth, { flags: 0x01 | 0x04 | 0x10 | 0x40 }),
    "PASSKEY_FAILED");
});

test("regression: closed account list/revoke blocked in core, revoke failure audited", async () => {
  const h = harness();
  const auth = new TestAuthenticator();
  const view = await register(h, "acct-1", auth);
  await expectCode(h.service.revokePasskey("acct-1", h.nowIso(), "no-such"),
    "PASSKEY_FAILED");
  assert.ok(h.events.some((e) => e.outcome === "passkey_revoke_failed"));
  h.accounts.set("acct-1", { status: "closed", emailVerified: true, handle: "midul" });
  await expectCode(h.service.listPasskeys("acct-1"), "ACCOUNT_CLOSED");
  await expectCode(h.service.revokePasskey("acct-1", h.nowIso(), view.id),
    "ACCOUNT_CLOSED");
});

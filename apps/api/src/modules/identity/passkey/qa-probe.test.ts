import assert from "node:assert/strict";
import { test } from "node:test";
import { IdentityError } from "../errors.ts";
import { decodeCborExact } from "./cbor.ts";
import { InMemoryPasskeyRepository } from "./memory-repository.ts";
import { PasskeyService } from "./service.ts";
import { TestAuthenticator, encodeCbor } from "./test-authenticator.ts";
import type { CborFixture } from "./test-authenticator.ts";
import { parsePasskeyConfig, validatePasskeyConfig } from "./types.ts";
import type { PasskeyAccountInfo, PasskeyEvent } from "./types.ts";

/**
 * QA Engineer probe for steps 0016-0020 (design section 4).
 * Independent of the developer suites: every design claim is driven
 * through the real service with real ES256/Ed25519 signatures from
 * the test authenticator. Tests named "[regression]" encode the design
 * contract where QA found the code breaking it; they fail until the
 * Architect/Developer cycle fixes the code, and must not be weakened
 * to make the suite green.
 */

const ORIGIN = "https://example.com";
const RP_ID = "example.com";

function harness(options: {
  maxCredentials?: number;
  assertMutationsEnabled?: () => void;
  onPasskeyEvent?: (event: PasskeyEvent) => void | Promise<void>;
  onPasskeyEventError?: (error: unknown, event: PasskeyEvent) => void;
} = {}) {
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
    assertMutationsEnabled: options.assertMutationsEnabled,
    onPasskeyEvent: options.onPasskeyEvent ??
      ((event) => { events.push(event); }),
    onPasskeyEventError: options.onPasskeyEventError,
    now: () => new Date(nowMs),
  });
  return {
    service, repo, events, accounts,
    nowIso: () => new Date(nowMs).toISOString(),
    advance: (ms: number) => { nowMs += ms; },
  };
}

type Harness = ReturnType<typeof harness>;
type CreateOverrides = Parameters<TestAuthenticator["createResponse"]>[2];
type GetOverrides = Parameters<TestAuthenticator["getResponse"]>[2];

async function register(
  h: Harness, accountId: string, authenticator: TestAuthenticator,
  overrides: CreateOverrides = {}, label: unknown = "আমার ফোন",
) {
  const options = await h.service.beginRegistration(accountId, h.nowIso());
  const response = authenticator.createResponse(
    { challenge: options.challenge, rpId: options.rp.id, userId: options.user.id },
    ORIGIN, overrides);
  return h.service.finishRegistration(accountId, h.nowIso(), response, label);
}

async function authenticate(
  h: Harness, authenticator: TestAuthenticator, overrides: GetOverrides = {},
) {
  const options = await h.service.beginAuthentication();
  const response = authenticator.getResponse(
    { challenge: options.challenge, rpId: options.rpId }, ORIGIN, overrides);
  return h.service.finishAuthentication(response);
}

async function rejection(promise: Promise<unknown>): Promise<IdentityError> {
  try {
    await promise;
  } catch (err) {
    assert.ok(err instanceof IdentityError, `expected IdentityError, got ${String(err)}`);
    return err;
  }
  assert.fail("expected rejection, got success");
}

async function expectCode(promise: Promise<unknown>, code: string) {
  assert.equal((await rejection(promise)).code, code);
}

/** Rebuild an attestation object with a replaced COSE key (alg attacks). */
function withCoseKey(
  response: Record<string, unknown>, cose: Buffer,
): Record<string, unknown> {
  const inner = response.response as Record<string, unknown>;
  const att = decodeCborExact(
    Buffer.from(inner.attestationObject as string, "base64url"), 65536,
  ) as Map<string, CborFixture>;
  const authData = Buffer.from(att.get("authData") as Uint8Array);
  const credentialIdLength = authData.readUInt16BE(53);
  const head = authData.subarray(0, 55 + credentialIdLength);
  const rebuilt = encodeCbor(new Map<string, CborFixture>([
    ["fmt", "none"],
    ["attStmt", new Map()],
    ["authData", Buffer.concat([head, cose])],
  ]));
  return {
    ...response,
    response: { ...inner, attestationObject: rebuilt.toString("base64url") },
  };
}

test("qa main flow ES256: register -> authenticate -> list -> revoke -> revoked fails", async () => {
  const h = harness();
  const auth = new TestAuthenticator({ alg: -7 });
  const view = await register(h, "acct-1", auth);
  assert.equal(view.label, "আমার ফোন");
  assert.equal(view.lastUsedAt, null);
  assert.deepEqual(Object.keys(view).sort(),
    ["backedUp", "cloneSuspected", "createdAt", "id", "label", "lastUsedAt", "transports"]);

  const result = await authenticate(h, auth);
  assert.equal(result.accountId, "acct-1");
  assert.equal(result.passkeyId, view.id);
  assert.equal(result.emailVerified, true);

  const list = await h.service.listPasskeys("acct-1");
  assert.equal(list.length, 1);
  assert.notEqual(list[0]!.lastUsedAt, null);

  assert.deepEqual(await h.service.revokePasskey("acct-1", h.nowIso(), view.id),
    { revoked: true });
  assert.equal((await h.service.listPasskeys("acct-1")).length, 0);
  await expectCode(authenticate(h, auth), "PASSKEY_FAILED");
  // Idempotent second revoke; exactly one revoke audit event.
  assert.deepEqual(await h.service.revokePasskey("acct-1", h.nowIso(), view.id),
    { revoked: true });
  assert.equal(h.events.filter((e) => e.outcome === "passkey_revoked").length, 1);
  assert.deepEqual(h.events.map((e) => e.outcome), [
    "passkey_registered", "passkey_authenticated",
    "passkey_revoked", "passkey_authentication_failed",
  ]);
});

test("qa main flow EdDSA: register -> authenticate -> revoke -> revoked fails", async () => {
  const h = harness();
  const auth = new TestAuthenticator({ alg: -8 });
  const view = await register(h, "acct-2", auth);
  const result = await authenticate(h, auth);
  assert.equal(result.accountId, "acct-2");
  assert.equal(result.emailVerified, false);
  await h.service.revokePasskey("acct-2", h.nowIso(), view.id);
  await expectCode(authenticate(h, auth), "PASSKEY_FAILED");
});

test("qa packed self-attestation: ES256 and EdDSA pass, forged packed sig fails", async () => {
  const h = harness();
  const es = new TestAuthenticator({ alg: -7 });
  await register(h, "acct-1", es, { fmt: "packed" });
  assert.equal((await authenticate(h, es)).accountId, "acct-1");
  const ed = new TestAuthenticator({ alg: -8 });
  await register(h, "acct-2", ed, { fmt: "packed" });
  assert.equal((await authenticate(h, ed)).accountId, "acct-2");
  const forged = new TestAuthenticator({ alg: -7 });
  await expectCode(register(h, "acct-1", forged, {
    fmt: "packed",
    attStmt: new Map<string, CborFixture>([
      ["alg", -7], ["sig", Buffer.alloc(64, 7)],
    ]),
  }), "PASSKEY_FAILED");
  assert.equal((await h.service.listPasskeys("acct-1")).length, 1);
});

test("qa options shapes: challenge 32 bytes, UV/resident required, usernameless login", async () => {
  const h = harness();
  const auth = new TestAuthenticator();
  await register(h, "acct-1", auth);
  const reg = await h.service.beginRegistration("acct-1", h.nowIso());
  assert.equal(Buffer.from(reg.challenge, "base64url").length, 32);
  assert.equal(reg.rp.id, RP_ID);
  assert.equal(reg.user.name, "midul");
  assert.ok(!JSON.stringify(reg).includes("@"), "no email reaches options");
  assert.deepEqual(reg.pubKeyCredParams.map((p) => p.alg), [-7, -8]);
  assert.equal(reg.authenticatorSelection.residentKey, "required");
  assert.equal(reg.authenticatorSelection.requireResidentKey, true);
  assert.equal(reg.authenticatorSelection.userVerification, "required");
  assert.equal(reg.attestation, "none");
  assert.equal(reg.excludeCredentials.length, 1);
  assert.equal(reg.excludeCredentials[0]!.id,
    auth.credentialId.toString("base64url"));

  const login1 = await h.service.beginAuthentication();
  const login2 = await h.service.beginAuthentication();
  assert.deepEqual(login1.allowCredentials, []);
  assert.equal(login1.userVerification, "required");
  assert.equal(login1.rpId, RP_ID);
  assert.notEqual(login1.challenge, login2.challenge);
  // Login options reveal nothing about any account.
  assert.ok(!JSON.stringify(login1).includes("acct"));
});

test("qa same passkey added twice by owner fails generically, one row stays", async () => {
  const h = harness();
  const auth = new TestAuthenticator();
  await register(h, "acct-1", auth);
  await expectCode(register(h, "acct-1", auth), "PASSKEY_FAILED");
  assert.equal((await h.service.listPasskeys("acct-1")).length, 1);
  assert.equal((await authenticate(h, auth)).accountId, "acct-1");
});

test("qa another account's credential cannot be claimed and ownership never leaks", async () => {
  const h = harness();
  const auth = new TestAuthenticator();
  const view = await register(h, "acct-1", auth);
  const ownAgain = await rejection(register(h, "acct-1", auth));
  const otherClaim = await rejection(register(h, "acct-2", auth));
  // Indistinguishable: same code and same internal reason class.
  assert.equal(ownAgain.code, "PASSKEY_FAILED");
  assert.equal(otherClaim.code, ownAgain.code);
  assert.equal(otherClaim.details?.reason, ownAgain.details?.reason);
  assert.equal((await h.service.listPasskeys("acct-2")).length, 0);
  // Ownership unmoved (userHandle omitted: the failed claim ceremony
  // overwrote the test authenticator's stored handle, a fixture
  // artefact; the credential id still resolves to the owner).
  assert.equal(
    (await authenticate(h, auth, { userHandle: null })).accountId, "acct-1");
  // Even after the owner revokes, the credential id stays claimed.
  await h.service.revokePasskey("acct-1", h.nowIso(), view.id);
  await expectCode(register(h, "acct-2", auth), "PASSKEY_FAILED");
  await expectCode(register(h, "acct-1", auth), "PASSKEY_FAILED");
});

test("qa device change: second credential works, first revoked, second still signs in", async () => {
  const h = harness();
  const phone = new TestAuthenticator({ alg: -7 });
  const laptop = new TestAuthenticator({ alg: -8 });
  const phoneView = await register(h, "acct-1", phone, {}, "ফোন");
  h.advance(1000);
  const laptopView = await register(h, "acct-1", laptop, {}, "ল্যাপটপ");
  const list = await h.service.listPasskeys("acct-1");
  assert.deepEqual(list.map((v) => v.label), ["ল্যাপটপ", "ফোন"]); // newest first
  const reg = await h.service.beginRegistration("acct-1", h.nowIso());
  assert.equal(reg.excludeCredentials.length, 2);
  assert.equal((await authenticate(h, phone)).passkeyId, phoneView.id);
  assert.equal((await authenticate(h, laptop)).passkeyId, laptopView.id);
  await h.service.revokePasskey("acct-1", h.nowIso(), phoneView.id);
  await expectCode(authenticate(h, phone), "PASSKEY_FAILED");
  assert.equal((await authenticate(h, laptop)).accountId, "acct-1");
});

test("qa abandoned half-registration: no row, expired response dead, fresh start works", async () => {
  const h = harness();
  const auth = new TestAuthenticator();
  const options = await h.service.beginRegistration("acct-1", h.nowIso());
  const response = auth.createResponse(
    { challenge: options.challenge, rpId: RP_ID, userId: options.user.id }, ORIGIN);
  // User walks away: nothing stored.
  assert.equal((await h.service.listPasskeys("acct-1")).length, 0);
  h.advance(5 * 60_000 + 1); // challenge lifetime over
  await expectCode(
    h.service.finishRegistration("acct-1", h.nowIso(), response, "x"),
    "PASSKEY_FAILED");
  assert.equal((await h.service.listPasskeys("acct-1")).length, 0);
  await register(h, "acct-1", auth);
  assert.equal((await h.service.listPasskeys("acct-1")).length, 1);
  assert.equal((await authenticate(h, auth)).accountId, "acct-1");
});

test("qa challenge reuse: exact replay of registration and authentication fails", async () => {
  const h = harness();
  const auth = new TestAuthenticator();
  const regOptions = await h.service.beginRegistration("acct-1", h.nowIso());
  const regResponse = auth.createResponse(
    { challenge: regOptions.challenge, rpId: RP_ID, userId: regOptions.user.id },
    ORIGIN);
  await h.service.finishRegistration("acct-1", h.nowIso(), regResponse, "x");
  await expectCode(
    h.service.finishRegistration("acct-1", h.nowIso(), regResponse, "x"),
    "PASSKEY_FAILED");

  const loginOptions = await h.service.beginAuthentication();
  const loginResponse = auth.getResponse(
    { challenge: loginOptions.challenge, rpId: RP_ID }, ORIGIN);
  assert.equal(
    (await h.service.finishAuthentication(loginResponse)).accountId, "acct-1");
  await expectCode(h.service.finishAuthentication(loginResponse), "PASSKEY_FAILED");
});

test("qa challenge expiry: inside lifetime passes, at/after expiry fails", async () => {
  const h = harness();
  const auth = new TestAuthenticator();
  await register(h, "acct-1", auth);
  const early = await h.service.beginAuthentication();
  const earlyResponse = auth.getResponse(
    { challenge: early.challenge, rpId: RP_ID }, ORIGIN);
  h.advance(5 * 60_000 - 1000);
  assert.equal(
    (await h.service.finishAuthentication(earlyResponse)).accountId, "acct-1");
  const late = await h.service.beginAuthentication();
  const lateResponse = auth.getResponse(
    { challenge: late.challenge, rpId: RP_ID }, ORIGIN);
  h.advance(5 * 60_000); // exactly at expiry of the second challenge
  await expectCode(h.service.finishAuthentication(lateResponse), "PASSKEY_FAILED");
  // A fresh challenge still works; expiry kills only its own challenge.
  assert.equal((await authenticate(h, auth)).accountId, "acct-1");
});

test("qa challenge purpose/account binding: cross use fails and burns the challenge", async () => {
  const h = harness();
  const auth = new TestAuthenticator();
  await register(h, "acct-1", auth);
  // Registration challenge of acct-1 presented by acct-2: fails, and the
  // challenge is spent so acct-1 cannot use it afterwards either.
  const auth2 = new TestAuthenticator();
  const options = await h.service.beginRegistration("acct-1", h.nowIso());
  const response = auth2.createResponse(
    { challenge: options.challenge, rpId: RP_ID, userId: options.user.id }, ORIGIN);
  await expectCode(
    h.service.finishRegistration("acct-2", h.nowIso(), response, "x"),
    "PASSKEY_FAILED");
  await expectCode(
    h.service.finishRegistration("acct-1", h.nowIso(), response, "x"),
    "PASSKEY_FAILED");
  // Authentication challenge cannot register; registration cannot sign in.
  const loginOptions = await h.service.beginAuthentication();
  const auth3 = new TestAuthenticator();
  await expectCode(h.service.finishRegistration("acct-1", h.nowIso(),
    auth3.createResponse(
      { challenge: loginOptions.challenge, rpId: RP_ID, userId: "AAAA" }, ORIGIN),
    "x"), "PASSKEY_FAILED");
  const regOptions = await h.service.beginRegistration("acct-1", h.nowIso());
  await expectCode(h.service.finishAuthentication(
    auth.getResponse({ challenge: regOptions.challenge, rpId: RP_ID }, ORIGIN)),
  "PASSKEY_FAILED");
  assert.equal((await h.service.listPasskeys("acct-1")).length, 1);
});

test("qa wrong origin, RP, crossOrigin and type are rejected in both ceremonies", async () => {
  const h = harness();
  const regCases: CreateOverrides[] = [
    { origin: "https://evil.test" },
    { origin: "https://app.example.com" }, // subdomain not allowlisted
    { rpId: "evil.test" },
    { crossOrigin: true },
    { clientDataType: "webauthn.get" },
  ];
  for (const overrides of regCases) {
    await expectCode(
      register(h, "acct-1", new TestAuthenticator(), overrides), "PASSKEY_FAILED");
  }
  assert.equal((await h.service.listPasskeys("acct-1")).length, 0);

  const auth = new TestAuthenticator();
  await register(h, "acct-1", auth);
  const getCases: GetOverrides[] = [
    { origin: "https://evil.test" },
    { rpId: "evil.test" },
    { crossOrigin: true },
    { clientDataType: "webauthn.create" },
  ];
  for (const overrides of getCases) {
    await expectCode(authenticate(h, auth, overrides), "PASSKEY_FAILED");
  }
  assert.equal((await authenticate(h, auth)).accountId, "acct-1");
});

test("qa UP and UV flags are mandatory; AT only on create", async () => {
  const h = harness();
  const regCases: CreateOverrides[] = [
    { flags: 0x04 | 0x40 }, // no UP
    { flags: 0x01 | 0x40 }, // no UV
    { flags: 0x01 | 0x04 }, // no AT on create
  ];
  for (const overrides of regCases) {
    await expectCode(
      register(h, "acct-1", new TestAuthenticator(), overrides), "PASSKEY_FAILED");
  }
  const auth = new TestAuthenticator();
  await register(h, "acct-1", auth);
  await expectCode(authenticate(h, auth, { flags: 0x04 }), "PASSKEY_FAILED");
  await expectCode(authenticate(h, auth, { flags: 0x01 }), "PASSKEY_FAILED");
  await expectCode(
    authenticate(h, auth, { flags: 0x01 | 0x04 | 0x40 }), "PASSKEY_FAILED");
  assert.equal((await authenticate(h, auth)).accountId, "acct-1");
});

test("qa sign counter: advance passes, stuck/regressed fails as clone, stored count unmoved", async () => {
  const h = harness();
  const auth = new TestAuthenticator({ signCount: 5 });
  await register(h, "acct-1", auth);
  assert.equal((await authenticate(h, auth, { signCount: 6 })).accountId, "acct-1");
  await expectCode(authenticate(h, auth, { signCount: 6 }), "PASSKEY_FAILED");
  await expectCode(authenticate(h, auth, { signCount: 2 }), "PASSKEY_FAILED");
  const rows = await h.repo.listCredentialsByAccount("acct-1");
  assert.equal(rows[0]!.signCount, 6, "regression must not move the stored counter");
  assert.notEqual(rows[0]!.cloneSuspectedAt, undefined);
  assert.equal((await h.service.listPasskeys("acct-1"))[0]!.cloneSuspected, true);
  assert.ok(h.events.some((e) => e.outcome === "passkey_clone_suspected"));
  // Clone suspicion alone does not revoke: a genuinely advancing
  // counter still signs in, owner decides on revocation.
  assert.equal((await authenticate(h, auth, { signCount: 7 })).accountId, "acct-1");
});

test("qa zero-counter synced passkey signs in repeatedly with no clone stamp", async () => {
  const h = harness();
  const synced = new TestAuthenticator({ zeroCounter: true });
  await register(h, "acct-1", synced);
  for (let i = 0; i < 3; i++) {
    assert.equal((await authenticate(h, synced)).accountId, "acct-1");
  }
  assert.equal((await h.service.listPasskeys("acct-1"))[0]!.cloneSuspected, false);
});

test("qa cap: sequential registration beyond the limit fails honestly, revoke frees a slot", async () => {
  const h = harness({ maxCredentials: 2 });
  const a = new TestAuthenticator();
  const viewA = await register(h, "acct-1", a, {}, "প্রথম");
  await register(h, "acct-1", new TestAuthenticator(), {}, "দ্বিতীয়");
  const err = await rejection(register(h, "acct-1", new TestAuthenticator()));
  assert.equal(err.code, "VALIDATION_ERROR");
  assert.equal(err.details?.reason, "limit_reached");
  // Nothing was silently evicted to make room.
  assert.deepEqual(
    (await h.service.listPasskeys("acct-1")).map((v) => v.label).sort(),
    ["দ্বিতীয়", "প্রথম"]);
  await h.service.revokePasskey("acct-1", h.nowIso(), viewA.id);
  await register(h, "acct-1", new TestAuthenticator(), {}, "তৃতীয়");
  assert.equal((await h.service.listPasskeys("acct-1")).length, 2);
});

test("qa step-up freshness gates register and revoke, boundary inclusive, not list/login", async () => {
  const h = harness();
  const stale = new Date(Date.parse(h.nowIso()) - 10 * 60_000 - 1).toISOString();
  const boundary = new Date(Date.parse(h.nowIso()) - 10 * 60_000).toISOString();
  await expectCode(h.service.beginRegistration("acct-1", stale), "MFA_REQUIRED");
  await expectCode(h.service.beginRegistration("acct-1", null), "MFA_REQUIRED");
  await expectCode(h.service.beginRegistration("acct-1", undefined), "MFA_REQUIRED");
  await expectCode(h.service.beginRegistration("acct-1", "garbage"), "MFA_REQUIRED");
  // Exactly at the window edge still counts as fresh.
  const options = await h.service.beginRegistration("acct-1", boundary);
  const auth = new TestAuthenticator();
  const response = auth.createResponse(
    { challenge: options.challenge, rpId: RP_ID, userId: options.user.id }, ORIGIN);
  await expectCode(
    h.service.finishRegistration("acct-1", stale, response, "x"), "MFA_REQUIRED");
  const view = await h.service.finishRegistration(
    "acct-1", h.nowIso(), response, "x");
  await expectCode(h.service.revokePasskey("acct-1", stale, view.id), "MFA_REQUIRED");
  assert.equal((await h.service.listPasskeys("acct-1")).length, 1);
  assert.equal((await authenticate(h, auth)).accountId, "acct-1");
});

test("qa other account's list/revoke are invisible; unknown id is the same failure", async () => {
  const h = harness();
  const auth = new TestAuthenticator();
  const view = await register(h, "acct-1", auth);
  assert.equal((await h.service.listPasskeys("acct-2")).length, 0);
  const otherRevoke = await rejection(
    h.service.revokePasskey("acct-2", h.nowIso(), view.id));
  const unknownRevoke = await rejection(
    h.service.revokePasskey("acct-1", h.nowIso(), "no-such-id"));
  assert.equal(otherRevoke.code, "PASSKEY_FAILED");
  assert.equal(unknownRevoke.code, otherRevoke.code);
  assert.equal(unknownRevoke.details?.reason, otherRevoke.details?.reason);
  assert.equal((await authenticate(h, auth)).accountId, "acct-1");
});

test("qa unsupported attestation formats and x5c are rejected honestly", async () => {
  const h = harness();
  for (const fmt of ["tpm", "android-key", "apple", "fido-u2f"]) {
    await expectCode(
      register(h, "acct-1", new TestAuthenticator(), { fmt }), "PASSKEY_FAILED");
  }
  await expectCode(register(h, "acct-1", new TestAuthenticator(), {
    fmt: "packed",
    attStmt: new Map<string, CborFixture>([
      ["alg", -7], ["sig", Buffer.from([1])], ["x5c", [Buffer.from([2])]],
    ]),
  }), "PASSKEY_FAILED");
  await expectCode(register(h, "acct-1", new TestAuthenticator(), {
    fmt: "none",
    attStmt: new Map<string, CborFixture>([["sig", Buffer.from([1])]]),
  }), "PASSKEY_FAILED");
  assert.equal((await h.service.listPasskeys("acct-1")).length, 0);
});

test("qa unsupported COSE alg and broken P-256 points are rejected", async () => {
  const h = harness();
  const cases: Buffer[] = [
    // RS256 (kty RSA, alg -257): honestly unsupported.
    encodeCbor(new Map<number, CborFixture>([
      [1, 3], [3, -257], [-1, 0],
      [-2, Buffer.alloc(32, 1)], [-3, Buffer.from([1, 0, 1])],
    ])),
    // ES384 (crv P-384, alg -35): unsupported.
    encodeCbor(new Map<number, CborFixture>([
      [1, 2], [3, -35], [-1, 2],
      [-2, Buffer.alloc(48, 1)], [-3, Buffer.alloc(48, 1)],
    ])),
    // P-256 point off the curve.
    encodeCbor(new Map<number, CborFixture>([
      [1, 2], [3, -7], [-1, 1],
      [-2, Buffer.alloc(32, 1)], [-3, Buffer.alloc(32, 1)],
    ])),
    // Coordinate of the wrong length.
    encodeCbor(new Map<number, CborFixture>([
      [1, 2], [3, -7], [-1, 1],
      [-2, Buffer.alloc(31, 1)], [-3, Buffer.alloc(32, 1)],
    ])),
  ];
  for (const cose of cases) {
    const auth = new TestAuthenticator();
    const options = await h.service.beginRegistration("acct-1", h.nowIso());
    const response = auth.createResponse(
      { challenge: options.challenge, rpId: RP_ID, userId: options.user.id },
      ORIGIN);
    await expectCode(h.service.finishRegistration(
      "acct-1", h.nowIso(), withCoseKey(response, cose), "x"), "PASSKEY_FAILED");
  }
  assert.equal((await h.service.listPasskeys("acct-1")).length, 0);
});

test("qa unknown credential, wrong user handle and tampered assertion fail with one code", async () => {
  const h = harness();
  await expectCode(authenticate(h, new TestAuthenticator()), "PASSKEY_FAILED");
  const auth = new TestAuthenticator();
  await register(h, "acct-1", auth);
  await expectCode(authenticate(h, auth, {
    userHandle: Buffer.alloc(32, 9).toString("base64url"),
  }), "PASSKEY_FAILED");
  // No user handle returned: credential id alone decides (design 2.4).
  assert.equal(
    (await authenticate(h, auth, { userHandle: null })).accountId, "acct-1");
  // Tampered signature.
  const options = await h.service.beginAuthentication();
  const response = auth.getResponse(
    { challenge: options.challenge, rpId: RP_ID }, ORIGIN) as any;
  const sig = Buffer.from(response.response.signature, "base64url");
  sig[0] ^= 0xff;
  response.response.signature = sig.toString("base64url");
  await expectCode(h.service.finishAuthentication(response), "PASSKEY_FAILED");
  // Tampered authenticatorData (counter byte) without re-signing.
  const options2 = await h.service.beginAuthentication();
  const response2 = auth.getResponse(
    { challenge: options2.challenge, rpId: RP_ID }, ORIGIN) as any;
  const authData = Buffer.from(response2.response.authenticatorData, "base64url");
  authData[36] ^= 0xff;
  response2.response.authenticatorData = authData.toString("base64url");
  await expectCode(h.service.finishAuthentication(response2), "PASSKEY_FAILED");
});

test("qa closed and unknown accounts cannot register, list or authenticate", async () => {
  const h = harness();
  await expectCode(
    h.service.beginRegistration("acct-closed", h.nowIso()), "ACCOUNT_CLOSED");
  await expectCode(
    h.service.beginRegistration("ghost", h.nowIso()), "ACCOUNT_NOT_FOUND");
  await expectCode(h.service.listPasskeys("ghost"), "ACCOUNT_NOT_FOUND");
  const auth = new TestAuthenticator();
  await register(h, "acct-1", auth);
  h.accounts.set("acct-1",
    { status: "closed", emailVerified: true, handle: "midul" });
  await expectCode(authenticate(h, auth), "PASSKEY_FAILED");
});

test("qa no private key or biometric data reaches storage, view or audit", async () => {
  const h = harness();
  const auth = new TestAuthenticator();
  const options = await h.service.beginRegistration("acct-1", h.nowIso());
  const response = auth.createResponse(
    { challenge: options.challenge, rpId: RP_ID, userId: options.user.id },
    ORIGIN) as any;
  response.response.privateKey = "QA-PRIVATE-MARKER";
  response.response.biometric = "QA-BIOMETRIC-MARKER";
  response.privateKey = "QA-PRIVATE-MARKER";
  const view = await h.service.finishRegistration(
    "acct-1", h.nowIso(), response, "phone");
  const stored = await h.repo.listCredentialsByAccount("acct-1");
  for (const surface of [stored, view, h.events]) {
    const text = JSON.stringify(surface);
    assert.ok(!text.includes("QA-PRIVATE-MARKER"));
    assert.ok(!text.includes("QA-BIOMETRIC-MARKER"));
  }
  // View and audit payloads carry no key material or credential id.
  assert.ok(!("publicKeyCose" in view) && !("credentialId" in view) &&
    !("userHandle" in view) && !("aaguid" in view));
  for (const event of h.events) {
    assert.ok(Object.keys(event).every((k) =>
      ["outcome", "accountId", "passkeyId", "label", "reason"].includes(k)));
  }
  // Challenges are stored as hashes only: the raw value is nowhere in
  // the repository, a 64-hex hash is.
  const login = await h.service.beginAuthentication();
  const dump = JSON.stringify(h.repo,
    (_k, v) => (v instanceof Map ? [...v.values()] : v));
  assert.ok(!dump.includes(login.challenge));
  assert.ok(/[0-9a-f]{64}/.test(dump));
});

test("qa kill-switch blocks registration only; login and revoke stay open", async () => {
  let enabled = true;
  const h = harness({
    assertMutationsEnabled: () => {
      if (!enabled) throw new IdentityError("MODULE_DISABLED");
    },
  });
  const auth = new TestAuthenticator();
  const view = await register(h, "acct-1", auth);
  enabled = false;
  await expectCode(
    h.service.beginRegistration("acct-1", h.nowIso()), "MODULE_DISABLED");
  assert.equal((await authenticate(h, auth)).accountId, "acct-1");
  assert.deepEqual(await h.service.revokePasskey("acct-1", h.nowIso(), view.id),
    { revoked: true });
});

test("qa label sanitisation and transport filtering", async () => {
  const h = harness();
  const auth = new TestAuthenticator();
  const options = await h.service.beginRegistration("acct-1", h.nowIso());
  const response = auth.createResponse(
    { challenge: options.challenge, rpId: RP_ID, userId: options.user.id },
    ORIGIN) as any;
  response.response.transports = ["usb", "evil-transport", "usb", "nfc", 42];
  const view = await h.service.finishRegistration(
    "acct-1", h.nowIso(), response, "  ফোন\u202e<script>  ");
  assert.equal(view.label, "ফোন<script>");
  assert.deepEqual(view.transports, ["usb", "nfc"]);
  const view2 = await register(h, "acct-1", new TestAuthenticator(), {}, "x".repeat(200));
  assert.equal(view2.label.length, 120);
  const view3 = await register(h, "acct-1", new TestAuthenticator(), {}, 42);
  assert.equal(view3.label, "unknown");
});

test("qa parallel spend of one authentication challenge: exactly one wins", async () => {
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

test("qa parallel claim of one credential by two accounts: exactly one wins", async () => {
  const h = harness();
  const auth = new TestAuthenticator();
  const o1 = await h.service.beginRegistration("acct-1", h.nowIso());
  const o2 = await h.service.beginRegistration("acct-2", h.nowIso());
  const r1 = auth.createResponse(
    { challenge: o1.challenge, rpId: RP_ID, userId: o1.user.id }, ORIGIN);
  const r2 = auth.createResponse(
    { challenge: o2.challenge, rpId: RP_ID, userId: o2.user.id }, ORIGIN);
  const results = await Promise.allSettled([
    h.service.finishRegistration("acct-1", h.nowIso(), r1, "a"),
    h.service.finishRegistration("acct-2", h.nowIso(), r2, "b"),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const loser = results.find((r) => r.status === "rejected") as
    PromiseRejectedResult;
  assert.equal((loser.reason as IdentityError).code, "PASSKEY_FAILED");
  const total = (await h.service.listPasskeys("acct-1")).length +
    (await h.service.listPasskeys("acct-2")).length;
  assert.equal(total, 1);
});

test("qa parallel assertions with the same counter: exactly one wins", async () => {
  const h = harness();
  const auth = new TestAuthenticator();
  await register(h, "acct-1", auth);
  const o1 = await h.service.beginAuthentication();
  const o2 = await h.service.beginAuthentication();
  const r1 = auth.getResponse(
    { challenge: o1.challenge, rpId: RP_ID }, ORIGIN, { signCount: 1 });
  const r2 = auth.getResponse(
    { challenge: o2.challenge, rpId: RP_ID }, ORIGIN, { signCount: 1 });
  const results = await Promise.allSettled([
    h.service.finishAuthentication(r1),
    h.service.finishAuthentication(r2),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.filter((r) => r.status === "rejected").length, 1);
});

test("qa config: absent is honestly off, partial/broken fails at construction", () => {
  assert.equal(parsePasskeyConfig({}), null);
  assert.throws(() => parsePasskeyConfig({ WEBAUTHN_RP_ID: RP_ID }), TypeError);
  assert.throws(() => parsePasskeyConfig({
    WEBAUTHN_RP_ID: RP_ID, WEBAUTHN_RP_NAME: "X",
  }), TypeError);
  const parsed = parsePasskeyConfig({
    WEBAUTHN_RP_ID: RP_ID, WEBAUTHN_RP_NAME: "Example",
    WEBAUTHN_ORIGINS: "https://example.com,https://app.example.com",
  });
  assert.equal(parsed?.origins.length, 2);
  const bad: Parameters<typeof validatePasskeyConfig>[0][] = [
    { rpId: "https://example.com", rpName: "X", origins: [ORIGIN] },
    { rpId: "EXAMPLE.com", rpName: "X", origins: [ORIGIN] },
    { rpId: RP_ID, rpName: "X", origins: ["https://evil.test"] },
    { rpId: RP_ID, rpName: "X", origins: ["http://example.com"] },
    { rpId: RP_ID, rpName: "X", origins: ["https://example.com/path"] },
    { rpId: RP_ID, rpName: "X", origins: ["https://user@example.com"] },
    { rpId: RP_ID, rpName: "X", origins: [] },
    { rpId: RP_ID, rpName: "", origins: [ORIGIN] },
    { rpId: RP_ID, rpName: "X", origins: [ORIGIN], challengeTtlMs: 30_000 },
    { rpId: RP_ID, rpName: "X", origins: [ORIGIN], challengeTtlMs: 16 * 60_000 },
    { rpId: RP_ID, rpName: "X", origins: [ORIGIN], maxCredentialsPerAccount: 0 },
    { rpId: RP_ID, rpName: "X", origins: [ORIGIN], maxCredentialsPerAccount: 101 },
    { rpId: RP_ID, rpName: "X", origins: [ORIGIN], stepUpMaxAgeMs: 61 * 60_000 },
  ];
  for (const input of bad) {
    assert.throws(() => validatePasskeyConfig(input), TypeError, JSON.stringify(input));
  }
  // The one http exception: localhost development with matching rpId.
  assert.ok(validatePasskeyConfig({
    rpId: "localhost", rpName: "Dev", origins: ["http://localhost:3000"],
  }));
  assert.throws(() => validatePasskeyConfig({
    rpId: RP_ID, rpName: "X", origins: ["http://localhost:3000"],
  }), TypeError);
});

test("qa audit hook failure (sync, async, observer) never changes the answer", async () => {
  const seen: unknown[] = [];
  const h = harness({
    onPasskeyEvent: async () => { throw new Error("audit down"); },
    onPasskeyEventError: (err) => {
      seen.push(err);
      throw new Error("observer down too");
    },
  });
  const auth = new TestAuthenticator();
  const view = await register(h, "acct-1", auth);
  assert.ok(view.id);
  assert.equal((await authenticate(h, auth)).accountId, "acct-1");
  assert.equal(seen.length, 2);
});

// ---- regression probes: defects from the first QA round, now fixed --------

test("[regression] credential id length mismatch must be PASSKEY_FAILED, not a crash", async () => {
  const h = harness();
  const auth = new TestAuthenticator();
  const options = await h.service.beginRegistration("acct-1", h.nowIso());
  const response = auth.createResponse(
    { challenge: options.challenge, rpId: RP_ID, userId: options.user.id },
    ORIGIN) as any;
  // Response id shorter than the attested credential id (both >= 16 bytes).
  response.id = Buffer.alloc(16, 1).toString("base64url");
  response.rawId = response.id;
  await expectCode(
    h.service.finishRegistration("acct-1", h.nowIso(), response, "x"),
    "PASSKEY_FAILED");
  assert.equal((await h.service.listPasskeys("acct-1")).length, 0);
});

test("[regression] cap must hold under parallel registration finishes", async () => {
  const h = harness({ maxCredentials: 1 });
  const a = new TestAuthenticator();
  const b = new TestAuthenticator();
  const o1 = await h.service.beginRegistration("acct-1", h.nowIso());
  const o2 = await h.service.beginRegistration("acct-1", h.nowIso());
  const r1 = a.createResponse(
    { challenge: o1.challenge, rpId: RP_ID, userId: o1.user.id }, ORIGIN);
  const r2 = b.createResponse(
    { challenge: o2.challenge, rpId: RP_ID, userId: o2.user.id }, ORIGIN);
  const results = await Promise.allSettled([
    h.service.finishRegistration("acct-1", h.nowIso(), r1, "a"),
    h.service.finishRegistration("acct-1", h.nowIso(), r2, "b"),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1,
    "cap of 1 must admit exactly one of two parallel finishes");
  assert.equal((await h.service.listPasskeys("acct-1")).length, 1);
});

test("[regression] a presented challenge burns even when origin validation fails", async () => {
  const h = harness();
  const auth = new TestAuthenticator();
  await register(h, "acct-1", auth);
  // Authentication: wrong-origin presentation, then the same challenge
  // with a corrected response must already be spent (design 2.2).
  const login = await h.service.beginAuthentication();
  await expectCode(h.service.finishAuthentication(auth.getResponse(
    { challenge: login.challenge, rpId: RP_ID }, ORIGIN,
    { origin: "https://evil.test" })), "PASSKEY_FAILED");
  await expectCode(h.service.finishAuthentication(auth.getResponse(
    { challenge: login.challenge, rpId: RP_ID }, ORIGIN)), "PASSKEY_FAILED");
  // Registration: same rule.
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
});

test("[regression] one account keeps one user handle across overlapping registrations", async () => {
  const h = harness();
  // Two registration options issued before either finishes (two tabs,
  // or an abandoned first attempt whose challenge is still alive).
  const o1 = await h.service.beginRegistration("acct-1", h.nowIso());
  const o2 = await h.service.beginRegistration("acct-1", h.nowIso());
  assert.equal(o2.user.id, o1.user.id,
    "design 2.3: the account's user handle is created once and reused");
  const a = new TestAuthenticator();
  const b = new TestAuthenticator();
  await h.service.finishRegistration("acct-1", h.nowIso(),
    a.createResponse(
      { challenge: o1.challenge, rpId: RP_ID, userId: o1.user.id }, ORIGIN), "a");
  await h.service.finishRegistration("acct-1", h.nowIso(),
    b.createResponse(
      { challenge: o2.challenge, rpId: RP_ID, userId: o2.user.id }, ORIGIN), "b");
  const rows = await h.repo.listCredentialsByAccount("acct-1");
  assert.equal(new Set(rows.map((r) => r.userHandle)).size, 1);
});

test("[regression] label truncation must not split a surrogate pair", async () => {
  const h = harness();
  const view = await register(
    h, "acct-1", new TestAuthenticator(), {}, "x" + "😀".repeat(100));
  const loneSurrogate =
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  assert.ok(!loneSurrogate.test(view.label),
    "stored label must be well-formed Unicode (PostgreSQL TEXT rejects lone surrogates)");
  assert.ok(view.label.length <= 120);
});

// ---- second QA round: behaviours added by the fix cycle -------------------

test("qa backup flags: BS without BE rejected in both ceremonies, BE alone is honest", async () => {
  const h = harness();
  // BS (0x10) without BE (0x08) is inconsistent (design 2.6).
  await expectCode(register(h, "acct-1", new TestAuthenticator(),
    { flags: 0x01 | 0x04 | 0x10 | 0x40 }), "PASSKEY_FAILED");
  const auth = new TestAuthenticator();
  const view = await register(h, "acct-1", auth,
    { flags: 0x01 | 0x04 | 0x08 | 0x40 }); // BE only, not backed up
  assert.equal(view.backedUp, false);
  await expectCode(authenticate(h, auth, { flags: 0x01 | 0x04 | 0x10 }),
    "PASSKEY_FAILED");
  const result = await authenticate(h, auth, { flags: 0x01 | 0x04 | 0x08 });
  assert.equal(result.backedUp, false);
  const synced = await authenticate(h, auth); // default BE|BS
  assert.equal(synced.backedUp, true);
});

test("qa closed account list/revoke blocked in core; pending-verification may register", async () => {
  const h = harness();
  const auth = new TestAuthenticator();
  const view = await register(h, "acct-1", auth);
  h.accounts.set("acct-1",
    { status: "closed", emailVerified: true, handle: "midul" });
  await expectCode(h.service.listPasskeys("acct-1"), "ACCOUNT_CLOSED");
  await expectCode(
    h.service.revokePasskey("acct-1", h.nowIso(), view.id), "ACCOUNT_CLOSED");
  await expectCode(authenticate(h, auth), "PASSKEY_FAILED");
  // pending_verification: same standing as password login (design 2.3),
  // emailVerified reported honestly as false.
  h.accounts.set("acct-2",
    { status: "pending_verification", emailVerified: false, handle: "other" });
  const pending = new TestAuthenticator();
  await register(h, "acct-2", pending);
  const result = await authenticate(h, pending);
  assert.equal(result.accountId, "acct-2");
  assert.equal(result.emailVerified, false);
});

test("qa registration and revoke failures emit audit events without secrets", async () => {
  const h = harness();
  const auth = new TestAuthenticator();
  const view = await register(h, "acct-1", auth);
  await expectCode(register(h, "acct-1", auth), "PASSKEY_FAILED");
  await expectCode(
    register(h, "acct-1", new TestAuthenticator(), { fmt: "tpm" }),
    "PASSKEY_FAILED");
  await expectCode(
    h.service.revokePasskey("acct-1", h.nowIso(), "no-such-id"), "PASSKEY_FAILED");
  await expectCode(
    h.service.revokePasskey("acct-2", h.nowIso(), view.id), "PASSKEY_FAILED");
  const regFailed = h.events.filter(
    (e) => e.outcome === "passkey_registration_failed");
  assert.equal(regFailed.length, 2);
  assert.ok(regFailed.every((e) => e.accountId === "acct-1" && e.reason));
  const revokeFailed = h.events.filter(
    (e) => e.outcome === "passkey_revoke_failed");
  assert.deepEqual(revokeFailed.map((e) => e.accountId), ["acct-1", "acct-2"]);
  const dump = JSON.stringify(h.events);
  assert.ok(!dump.includes(auth.credentialId.toString("base64url")));
  assert.ok(!/[0-9a-f]{64}/.test(dump), "no challenge hash in audit payloads");
  // The credential itself is untouched by the failed revokes.
  assert.equal((await authenticate(h, auth)).accountId, "acct-1");
});

test("qa burn rule matrix: type/crossOrigin burn, owner pre-checks do not", async () => {
  const h = harness();
  const auth = new TestAuthenticator();
  await register(h, "acct-1", auth);
  // crossOrigin and type mismatch presentations burn the challenge too.
  for (const overrides of [{ crossOrigin: true },
    { clientDataType: "webauthn.create" }] as GetOverrides[]) {
    const login = await h.service.beginAuthentication();
    await expectCode(h.service.finishAuthentication(auth.getResponse(
      { challenge: login.challenge, rpId: RP_ID }, ORIGIN, overrides)),
    "PASSKEY_FAILED");
    await expectCode(h.service.finishAuthentication(auth.getResponse(
      { challenge: login.challenge, rpId: RP_ID }, ORIGIN)), "PASSKEY_FAILED");
  }
  // Owner pre-check (stale step-up) does not burn: step up, resubmit
  // the very same response, succeed (design 2.2).
  const auth2 = new TestAuthenticator();
  const reg = await h.service.beginRegistration("acct-1", h.nowIso());
  const response = auth2.createResponse(
    { challenge: reg.challenge, rpId: RP_ID, userId: reg.user.id }, ORIGIN);
  const stale = new Date(Date.parse(h.nowIso()) - 11 * 60_000).toISOString();
  await expectCode(
    h.service.finishRegistration("acct-1", stale, response, "x"), "MFA_REQUIRED");
  const view = await h.service.finishRegistration(
    "acct-1", h.nowIso(), response, "x");
  assert.ok(view.id);
});

test("qa cap pre-check does not burn the challenge; freed slot lets it finish", async () => {
  const h = harness({ maxCredentials: 1 });
  const a = new TestAuthenticator();
  const b = new TestAuthenticator();
  const oA = await h.service.beginRegistration("acct-1", h.nowIso());
  const oB = await h.service.beginRegistration("acct-1", h.nowIso());
  const viewA = await h.service.finishRegistration("acct-1", h.nowIso(),
    a.createResponse(
      { challenge: oA.challenge, rpId: RP_ID, userId: oA.user.id }, ORIGIN), "a");
  const responseB = b.createResponse(
    { challenge: oB.challenge, rpId: RP_ID, userId: oB.user.id }, ORIGIN);
  const err = await rejection(
    h.service.finishRegistration("acct-1", h.nowIso(), responseB, "b"));
  assert.equal(err.code, "VALIDATION_ERROR");
  assert.equal(err.details?.reason, "limit_reached");
  await h.service.revokePasskey("acct-1", h.nowIso(), viewA.id);
  const viewB = await h.service.finishRegistration(
    "acct-1", h.nowIso(), responseB, "b");
  assert.equal(viewB.label, "b");
  assert.equal((await authenticate(h, b)).accountId, "acct-1");
});

test("qa reserved user handle survives an abandoned, expired first attempt", async () => {
  const h = harness();
  const first = await h.service.beginRegistration("acct-1", h.nowIso());
  h.advance(6 * 60_000); // first challenge expires, nothing registered
  assert.equal((await h.service.listPasskeys("acct-1")).length, 0);
  const second = await h.service.beginRegistration("acct-1", h.nowIso());
  assert.equal(second.user.id, first.user.id,
    "reservation at first options pins the handle for the account");
  const other = await h.service.beginRegistration("acct-2", h.nowIso());
  assert.notEqual(other.user.id, first.user.id);
  const auth = new TestAuthenticator();
  await h.service.finishRegistration("acct-1", h.nowIso(),
    auth.createResponse(
      { challenge: second.challenge, rpId: RP_ID, userId: second.user.id },
      ORIGIN), "x");
  assert.equal((await authenticate(h, auth)).accountId, "acct-1");
});

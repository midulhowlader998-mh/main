import assert from "node:assert/strict";
import { test } from "node:test";
import { IdentityError } from "../errors.ts";
import { hashPassword, hashToken, newOpaqueToken } from "../secrets.ts";
import { RecoveryGuard, guardKey } from "./guard.ts";
import { PasswordRecoveryService, isCanonicalRecoveryToken } from "./service.ts";
import {
  validatePasswordRecoveryConfig,
  DEFAULT_PASSWORD_RECOVERY_CONFIG,
  type CompleteRecoveryResetInput,
  type PasswordRecoveryStore,
  type RecoveryAccountView,
  type RecoveryAuditEvent,
  type RecoveryMailProvider,
  type RecoveryTokenView,
} from "./types.ts";

const NOW = new Date("2030-01-01T00:00:00.000Z");

class FakeStore implements PasswordRecoveryStore {
  tokens = new Map<string, RecoveryTokenView>();
  accounts = new Map<string, RecoveryAccountView>();
  completions: CompleteRecoveryResetInput[] = [];
  failCompletion = false;
  sessions = 2;

  async findRecoveryTokenByHash(h: string) {
    const t = this.tokens.get(h);
    return t ? { ...t } : undefined;
  }
  async findAccountForRecovery(id: string) {
    const a = this.accounts.get(id);
    return a ? { ...a, recentPasswordHashes: [...a.recentPasswordHashes] } : undefined;
  }
  async completeRecoveryReset(input: CompleteRecoveryResetInput) {
    // Atomic compare-and-set with no await before the spend:
    // exactly one racer completes, a throw applies nothing.
    if (this.failCompletion) throw new Error("store down");
    const t = this.tokens.get(input.tokenHash);
    if (!t || t.usedAt || t.invalidatedAt || t.accountId !== input.accountId ||
        !(new Date(t.expiresAt).getTime() > new Date(input.nowIso).getTime())) {
      return { completed: false, revokedSessionCount: 0 };
    }
    t.usedAt = input.nowIso;
    for (const other of this.tokens.values()) {
      if (other.accountId === input.accountId && !other.usedAt && !other.invalidatedAt) {
        other.invalidatedAt = input.nowIso;
      }
    }
    const account = this.accounts.get(input.accountId)!;
    account.recentPasswordHashes = [
      input.newPasswordHash, ...account.recentPasswordHashes,
    ].slice(0, input.passwordHistoryDepth);
    this.completions.push(input);
    const revoked = this.sessions;
    this.sessions = 0;
    return { completed: true, revokedSessionCount: revoked };
  }
}

function fakeProvider(configured = true) {
  const sent = { recovery: [] as string[], notice: [] as string[] };
  const provider: RecoveryMailProvider & { failNotice: boolean; failRecovery: boolean } = {
    configured,
    failNotice: false,
    failRecovery: false,
    async enqueueRecoveryMail(email) {
      if (provider.failRecovery) throw new Error("provider down");
      sent.recovery.push(email);
    },
    async enqueuePasswordChangedNotice(email) {
      if (provider.failNotice) throw new Error("provider down");
      sent.notice.push(email);
    },
  };
  return { provider, sent };
}

async function setup(opts: {
  provider?: RecoveryMailProvider;
  config?: Partial<typeof DEFAULT_PASSWORD_RECOVERY_CONFIG>;
  isEnabled?: () => boolean;
  onAuditEvent?: (e: RecoveryAuditEvent) => void | Promise<void>;
} = {}) {
  const store = new FakeStore();
  const audit: RecoveryAuditEvent[] = [];
  const auditErrors: unknown[] = [];
  let clock = NOW.getTime();
  const currentHash = await hashPassword("the current password");
  const olderHash = await hashPassword("an older password");
  store.accounts.set("acc_1", {
    accountId: "acc_1", email: "owner@example.com", handle: "owner",
    status: "active", recentPasswordHashes: [currentHash, olderHash],
  });
  const token = newOpaqueToken();
  store.tokens.set(hashToken(token), {
    accountId: "acc_1", tokenHash: hashToken(token), state: "delivered",
    expiresAt: new Date(NOW.getTime() + 3600_000).toISOString(),
    usedAt: undefined, invalidatedAt: undefined,
  });
  const service = new PasswordRecoveryService({
    store,
    mailProvider: opts.provider,
    config: opts.config,
    isEnabled: opts.isEnabled,
    now: () => new Date(clock),
    onAuditEvent: opts.onAuditEvent ?? ((e) => { audit.push(e); }),
    onAuditEventError: (err) => { auditErrors.push(err); },
  });
  return {
    store, service, token, audit, auditErrors,
    advance: (ms: number) => { clock += ms; },
  };
}

async function expectCode(p: Promise<unknown>, code: string) {
  await assert.rejects(p, (err: unknown) =>
    err instanceof IdentityError && err.code === code);
}

test("request: known, unknown and malformed emails answer identically", async () => {
  const { provider, sent } = fakeProvider();
  const { service } = await setup({ provider });
  const known = await service.requestRecovery("owner@example.com", "1.2.3.4");
  const unknown = await service.requestRecovery("ghost@example.com", "1.2.3.5");
  const malformed = await service.requestRecovery("not an email", "1.2.3.6");
  const nonString = await service.requestRecovery(42, "1.2.3.7");
  assert.deepEqual(known, { accepted: true, delivery: "accepted" });
  assert.deepEqual(unknown, known);
  assert.deepEqual(malformed, known);
  assert.deepEqual(nonString, known);
  // Only well-formed addresses reach the provider; existence is the
  // provider/store layer's business, never disclosed here.
  assert.deepEqual(sent.recovery, ["owner@example.com", "ghost@example.com"]);
});

test("request: no provider is honest not_configured, nothing queued", async () => {
  const { service, audit } = await setup();
  assert.deepEqual(await service.requestRecovery("owner@example.com"),
    { accepted: true, delivery: "not_configured" });
  assert.deepEqual(await service.requestRecovery("ghost@example.com"),
    { accepted: true, delivery: "not_configured" });
  assert.equal(audit.filter((e) => e.outcome === "mail_not_configured").length, 2);
  const off = fakeProvider(false);
  const s2 = await setup({ provider: off.provider });
  assert.equal((await s2.service.requestRecovery("owner@example.com")).delivery,
    "not_configured");
  assert.equal(off.sent.recovery.length, 0);
});

test("request guard: flood is suppressed silently, answer unchanged", async () => {
  const { provider, sent } = fakeProvider();
  const { service, advance, audit } = await setup({ provider });
  // Same mailbox from many IPs: gap + per-email cap suppress extras.
  for (let i = 0; i < 10; i++) {
    const r = await service.requestRecovery("owner@example.com", `10.0.0.${i}`);
    assert.deepEqual(r, { accepted: true, delivery: "accepted" });
  }
  assert.equal(sent.recovery.length, 1);
  advance(61_000);
  await service.requestRecovery("owner@example.com", "10.0.0.99");
  assert.equal(sent.recovery.length, 2);
  advance(61_000);
  await service.requestRecovery("owner@example.com", "10.0.0.98");
  advance(61_000);
  await service.requestRecovery("owner@example.com", "10.0.0.97");
  assert.equal(sent.recovery.length, 3); // per-email window cap reached
  assert.ok(audit.some((e) => e.outcome === "request_suppressed"));
});

test("request guard: one IP cannot flood many mailboxes", async () => {
  const { provider, sent } = fakeProvider();
  const { service } = await setup({ provider });
  for (let i = 0; i < 12; i++) {
    await service.requestRecovery(`user${i}@example.com`, "9.9.9.9");
  }
  assert.equal(sent.recovery.length, 5); // per-IP cap
});

test("provider enqueue failure is withheld but audited", async () => {
  const { provider } = fakeProvider();
  provider.failRecovery = true;
  const { service, audit } = await setup({ provider });
  assert.deepEqual(await service.requestRecovery("owner@example.com", "1.1.1.1"),
    { accepted: true, delivery: "accepted" });
  assert.ok(audit.some((e) => e.outcome === "mail_enqueue_failed"));
});

test("consume: valid token resets once, notice queued, audit clean", async () => {
  const { provider, sent } = fakeProvider();
  const { service, token, store, audit } = await setup({ provider });
  const r = await service.consumeRecovery(token, "a brand new password", "1.2.3.4");
  assert.equal(r.accountId, "acc_1");
  assert.equal(r.revokedSessionCount, 2);
  assert.equal(r.notice, "accepted");
  assert.deepEqual(sent.notice, ["owner@example.com"]);
  assert.equal(store.completions.length, 1);
  await expectCode(service.consumeRecovery(token, "another new password"),
    "RECOVERY_INVALID");
  const completed = audit.find((e) => e.outcome === "completed");
  assert.equal(completed?.revokedSessionCount, 2);
  const serialized = JSON.stringify(audit);
  assert.ok(!serialized.includes(token));
  assert.ok(!serialized.includes("owner@example.com"));
  assert.ok(!serialized.includes("1.2.3.4"));
  assert.ok(!serialized.includes("brand new"));
});

test("consume: reused current or older password refused, token unspent", async () => {
  const { service, token, store, audit } = await setup();
  await assert.rejects(
    service.consumeRecovery(token, "the current password"),
    (err: unknown) => err instanceof IdentityError &&
      err.code === "VALIDATION_ERROR" &&
      err.details?.reason === "password_reused");
  await assert.rejects(
    service.consumeRecovery(token, "an older password"),
    (err: unknown) => err instanceof IdentityError &&
      err.details?.reason === "password_reused");
  assert.equal(store.completions.length, 0);
  assert.equal(audit.filter((e) => e.outcome === "password_reused").length, 2);
  // Same link still works with a genuinely new password.
  const r = await service.consumeRecovery(token, "a genuinely new password");
  assert.equal(r.accountId, "acc_1");
  assert.equal(r.notice, "not_configured"); // no provider: honest
});

test("consume: weak password refused, token unspent", async () => {
  const { service, token, store } = await setup();
  await expectCode(service.consumeRecovery(token, "short"), "VALIDATION_ERROR");
  await expectCode(service.consumeRecovery(token, "owner@example.com"),
    "VALIDATION_ERROR");
  assert.equal(store.completions.length, 0);
  assert.equal((await service.consumeRecovery(token, "a strong new password")).accountId,
    "acc_1");
});

test("consume: unknown, expired, used, invalidated, closed all one error", async () => {
  const { service, token, store } = await setup();
  await expectCode(service.consumeRecovery(newOpaqueToken(), "a brand new password"),
    "RECOVERY_INVALID");
  const expired = newOpaqueToken();
  store.tokens.set(hashToken(expired), {
    accountId: "acc_1", tokenHash: hashToken(expired), state: "delivered",
    expiresAt: new Date(NOW.getTime() - 1).toISOString(),
    usedAt: undefined, invalidatedAt: undefined,
  });
  await expectCode(service.consumeRecovery(expired, "a brand new password"),
    "RECOVERY_INVALID");
  const invalidated = newOpaqueToken();
  store.tokens.set(hashToken(invalidated), {
    accountId: "acc_1", tokenHash: hashToken(invalidated), state: "delivered",
    expiresAt: new Date(NOW.getTime() + 3600_000).toISOString(),
    usedAt: undefined, invalidatedAt: NOW.toISOString(),
  });
  await expectCode(service.consumeRecovery(invalidated, "a brand new password"),
    "RECOVERY_INVALID");
  store.accounts.get("acc_1")!.status = "closed";
  await expectCode(service.consumeRecovery(token, "a brand new password"),
    "RECOVERY_INVALID");
  assert.equal(store.completions.length, 0);
});

test("consume: token belongs to its account only, no account field to swap", async () => {
  const { service, token, store } = await setup();
  store.accounts.set("acc_2", {
    accountId: "acc_2", email: "other@example.com", handle: "other",
    status: "active", recentPasswordHashes: [await hashPassword("other password ok")],
  });
  const r = await service.consumeRecovery(token, "a brand new password");
  assert.equal(r.accountId, "acc_1");
  assert.equal(store.completions[0]?.accountId, "acc_1");
});

test("consume: malformed token shapes refused before any store lookup", async () => {
  const { service, store } = await setup();
  let lookups = 0;
  const orig = store.findRecoveryTokenByHash.bind(store);
  store.findRecoveryTokenByHash = async (h) => { lookups++; return orig(h); };
  for (const bad of ["", "short", "x".repeat(44), "x".repeat(100_000),
    `${"A".repeat(42)}=`, `${"A".repeat(42)}+`, 42, null, undefined, {}]) {
    await expectCode(service.consumeRecovery(bad, "a brand new password"),
      "RECOVERY_INVALID");
  }
  assert.equal(lookups, 0);
  // Non-canonical last character: same bytes, different spelling.
  const t = newOpaqueToken();
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const last = alphabet.indexOf(t[42]!);
  const respelled = t.slice(0, 42) + alphabet[(last & ~3) | ((last + 1) & 3)]!;
  if (respelled !== t) {
    assert.equal(isCanonicalRecoveryToken(t), true);
    assert.equal(isCanonicalRecoveryToken(respelled), false);
    await expectCode(service.consumeRecovery(respelled, "a brand new password"),
      "RECOVERY_INVALID");
  }
});

test("consume race: same token, many passwords, exactly one completes", async () => {
  const { service, token, store } = await setup();
  const results = await Promise.allSettled(
    Array.from({ length: 8 }, (_, i) =>
      service.consumeRecovery(token, `racing password number ${i}`)));
  const won = results.filter((r) => r.status === "fulfilled");
  const lost = results.filter((r) => r.status === "rejected");
  assert.equal(won.length, 1);
  assert.equal(lost.length, 7);
  for (const r of lost) {
    assert.ok(r.status === "rejected" && r.reason instanceof IdentityError &&
      r.reason.code === "RECOVERY_INVALID");
  }
  assert.equal(store.completions.length, 1);
});

test("completion failure applies nothing and surfaces, never fake success", async () => {
  const { service, token, store, audit } = await setup();
  store.failCompletion = true;
  await assert.rejects(service.consumeRecovery(token, "a brand new password"),
    /store down/);
  assert.equal(store.tokens.get(hashToken(token))?.usedAt, undefined);
  assert.ok(!audit.some((e) => e.outcome === "completed"));
  store.failCompletion = false;
  assert.equal((await service.consumeRecovery(token, "a brand new password")).accountId,
    "acc_1");
});

test("notice failure does not undo the reset and is reported honestly", async () => {
  const { provider } = fakeProvider();
  provider.failNotice = true;
  const { service, token, audit } = await setup({ provider });
  const r = await service.consumeRecovery(token, "a brand new password");
  assert.equal(r.notice, "failed");
  assert.ok(audit.some((e) => e.outcome === "completed"));
  assert.ok(audit.some((e) => e.outcome === "notification_failed"));
});

test("consume guard bounds repeated attempts on one token and one IP", async () => {
  const { service, token, store } = await setup({
    config: { maxConsumeAttemptsPerToken: 3, maxConsumeAttemptsPerIp: 100 },
  });
  // Weak-password attempts count too: they still cost policy work
  // and must not be an unbounded oracle against a live token.
  for (let i = 0; i < 3; i++) {
    await expectCode(service.consumeRecovery(token, "short"), "VALIDATION_ERROR");
  }
  await expectCode(service.consumeRecovery(token, "a brand new password"),
    "RECOVERY_INVALID");
  assert.equal(store.completions.length, 0);
});

test("kill switch refuses both paths honestly", async () => {
  const { provider, sent } = fakeProvider();
  const { service, token } = await setup({ provider, isEnabled: () => false });
  await expectCode(service.requestRecovery("owner@example.com"), "MODULE_DISABLED");
  await expectCode(service.consumeRecovery(token, "a brand new password"),
    "MODULE_DISABLED");
  assert.equal(sent.recovery.length, 0);
});

test("audit hook failure never changes the answer, surfaces separately", async () => {
  const { provider } = fakeProvider();
  const { service, token, auditErrors } = await setup({
    provider,
    onAuditEvent: () => { throw new Error("audit down"); },
  });
  assert.deepEqual(await service.requestRecovery("owner@example.com", "1.1.1.1"),
    { accepted: true, delivery: "accepted" });
  assert.equal((await service.consumeRecovery(token, "a brand new password")).accountId,
    "acc_1");
  assert.ok(auditErrors.length >= 2);
});

test("config validation refuses NaN, infinity, zero and absurd limits", () => {
  for (const bad of [
    { maxRequestsPerEmail: Number.NaN },
    { maxRequestsPerIp: Number.POSITIVE_INFINITY },
    { requestWindowMs: 0 },
    { minRequestGapMs: -1 },
    { passwordHistoryDepth: 6 },
    { passwordHistoryDepth: 0 },
    { maxGuardEntries: 10 },
    { minRequestGapMs: DEFAULT_PASSWORD_RECOVERY_CONFIG.requestWindowMs + 1 },
  ]) {
    assert.throws(() => validatePasswordRecoveryConfig({
      ...DEFAULT_PASSWORD_RECOVERY_CONFIG, ...bad,
    }), TypeError);
  }
  assert.doesNotThrow(() =>
    validatePasswordRecoveryConfig({ ...DEFAULT_PASSWORD_RECOVERY_CONFIG }));
});

test("guard memory is hard-bounded under a distinct-key flood", () => {
  const guard = new RecoveryGuard(100);
  for (let i = 0; i < 5000; i++) {
    guard.tryAcquire(guardKey("recovery-email", `u${i}@example.com`),
      NOW.getTime(), 3, 3600_000, 60_000);
  }
  assert.ok(guard.size <= 100);
});

test("guard refusal does not record or extend suppression", () => {
  const guard = new RecoveryGuard(100);
  const key = guardKey("recovery-email", "owner@example.com");
  const t0 = NOW.getTime();
  assert.equal(guard.tryAcquire(key, t0, 1, 3600_000, 60_000), true);
  assert.equal(guard.tryAcquire(key, t0 + 1000, 1, 3600_000, 60_000), false);
  // Window passes from the allowed hit, not from refused attempts.
  assert.equal(guard.tryAcquire(key, t0 + 3600_001, 1, 3600_000, 60_000), true);
});

test("QA-1: full attacker IP bucket cannot burn the owner's email quota", async () => {
  const { provider, sent } = fakeProvider();
  const { service, advance } = await setup({ provider });
  for (let i = 0; i < 5; i++) {
    await service.requestRecovery(`other${i}@example.com`, "6.6.6.6");
  }
  for (let i = 0; i < 3; i++) {
    advance(61_000);
    await service.requestRecovery("owner@example.com", "6.6.6.6");
  }
  assert.equal(sent.recovery.filter((e) => e === "owner@example.com").length, 0);
  // Owner from a clean IP still gets mail: quota was never spent.
  await service.requestRecovery("owner@example.com", "7.7.7.7");
  assert.equal(sent.recovery.filter((e) => e === "owner@example.com").length, 1);
});

test("QA-1: malformed emails and gap-suppressed repeats spend no IP quota", async () => {
  const { provider, sent } = fakeProvider();
  const { service } = await setup({ provider });
  for (let i = 0; i < 5; i++) await service.requestRecovery("junk", "8.8.8.8");
  await service.requestRecovery("owner@example.com", "8.8.8.8");
  assert.deepEqual(sent.recovery, ["owner@example.com"]);
  for (let i = 0; i < 4; i++) {
    await service.requestRecovery("owner@example.com", "8.8.8.8");
  }
  await service.requestRecovery("someone@example.com", "8.8.8.8");
  assert.ok(sent.recovery.includes("someone@example.com"));
});

test("QA-1: IP-suppressed consume attempts spend no token quota", async () => {
  const { service, token, store } = await setup({
    config: { maxConsumeAttemptsPerToken: 3, maxConsumeAttemptsPerIp: 1 },
  });
  await expectCode(service.consumeRecovery(newOpaqueToken(), "a brand new password", "5.5.5.5"),
    "RECOVERY_INVALID");
  for (let i = 0; i < 3; i++) {
    await expectCode(service.consumeRecovery(token, "a brand new password", "5.5.5.5"),
      "RECOVERY_INVALID");
  }
  assert.equal(store.completions.length, 0);
  const r = await service.consumeRecovery(token, "a brand new password", "4.4.4.4");
  assert.equal(r.accountId, "acc_1");
});

test("QA-3/4/5/6: HMAC hashes, contained observability, quota refund, fail-closed history", async () => {
  const { provider, sent } = fakeProvider();
  provider.failRecovery = true;
  const { service, audit, advance } = await setup({
    provider,
  });
  await service.requestRecovery("owner@example.com", "1.2.3.4");
  const failed = audit.find((e) => e.outcome === "mail_enqueue_failed");
  assert.ok(failed?.emailHash && failed.emailHash !== guardKey("recovery-email", "owner@example.com"));
  assert.ok(failed?.ipHash && failed.ipHash !== guardKey("recovery-ip", "1.2.3.4"));
  // Quota refunded: provider heals, owner is not gap-suppressed.
  provider.failRecovery = false;
  await service.requestRecovery("owner@example.com", "1.2.3.4");
  assert.deepEqual(sent.recovery, ["owner@example.com"]);
  void advance;
});

test("QA-4: throwing audit error handler and provider getter stay contained", async () => {
  const store = new FakeStore();
  store.accounts.set("acc_1", {
    accountId: "acc_1", email: "owner@example.com", handle: "owner",
    status: "active",
    recentPasswordHashes: [await hashPassword("the current password")],
  });
  const token = newOpaqueToken();
  store.tokens.set(hashToken(token), {
    accountId: "acc_1", tokenHash: hashToken(token), state: "delivered",
    expiresAt: new Date(NOW.getTime() + 3600_000).toISOString(),
    usedAt: undefined, invalidatedAt: undefined,
  });
  const brokenProvider: RecoveryMailProvider = {
    get configured(): boolean { throw new Error("getter down"); },
    async enqueueRecoveryMail() {},
    async enqueuePasswordChangedNotice() {},
  };
  const service = new PasswordRecoveryService({
    store, mailProvider: brokenProvider, now: () => NOW,
    onAuditEvent: () => { throw new Error("audit down"); },
    onAuditEventError: () => { throw new Error("handler down"); },
  });
  assert.deepEqual(await service.requestRecovery("owner@example.com"),
    { accepted: true, delivery: "not_configured" });
  const r = await service.consumeRecovery(token, "a brand new password");
  assert.equal(r.accountId, "acc_1");
  assert.equal(r.notice, "not_configured");
});

test("QA-6: malformed stored password hash fails closed, token unspent", async () => {
  const { service, token, store } = await setup();
  store.accounts.get("acc_1")!.recentPasswordHashes = ["not-a-hash"];
  await assert.rejects(service.consumeRecovery(token, "the current password"),
    /no password hash/);
  assert.equal(store.completions.length, 0);
  assert.equal(store.tokens.get(hashToken(token))?.usedAt, undefined);
});

test("Security P2-3: audit flood from malformed attempts is bounded", async () => {
  const { service, audit } = await setup();
  for (let i = 0; i < 200; i++) {
    await expectCode(service.consumeRecovery("junk", "a brand new password", "3.3.3.3"),
      "RECOVERY_INVALID");
  }
  assert.equal(audit.filter((e) => e.outcome === "consume_failed").length, 60);
});

test("Security P3-2: absent IP shares one tight bucket; IP spellings unify", async () => {
  const { provider, sent } = fakeProvider();
  const { service } = await setup({ provider });
  for (let i = 0; i < 12; i++) {
    await service.requestRecovery(`nobody${i}@example.com`);
  }
  assert.equal(sent.recovery.length, 5);
  const s2 = await setup({ provider });
  sent.recovery.length = 0;
  for (let i = 0; i < 5; i++) {
    await s2.service.requestRecovery(`spell${i}@example.com`, "::ffff:1.2.3.4");
  }
  await s2.service.requestRecovery("spellx@example.com", "1.2.3.4");
  assert.equal(sent.recovery.length, 5);
});

test("Security P3-6: unknown config keys refused; broken guard limits refuse", () => {
  assert.throws(() => validatePasswordRecoveryConfig({
    ...DEFAULT_PASSWORD_RECOVERY_CONFIG,
    bogus: 1,
  } as typeof DEFAULT_PASSWORD_RECOVERY_CONFIG), TypeError);
  const guard = new RecoveryGuard(10);
  assert.equal(guard.tryAcquire("k", NOW.getTime(), Number.NaN, 1000), false);
  assert.equal(guard.tryAcquire("k", NOW.getTime(), 1, Number.POSITIVE_INFINITY), false);
});

test("Security recheck P2: enqueue-failure refund cannot loop unlimited", async () => {
  const { provider, sent } = fakeProvider();
  let attempts = 0;
  provider.enqueueRecoveryMail = async () => { attempts++; throw new Error("down"); };
  const { service, advance } = await setup({ provider });
  for (let i = 0; i < 100; i++) {
    await service.requestRecovery("owner@example.com", "2.2.2.2");
  }
  assert.ok(attempts <= 5, `attempts=${attempts}`);
  // Many IPs cannot retry past the per-mailbox failure brake either.
  for (let i = 0; i < 20; i++) {
    await service.requestRecovery("owner@example.com", `2.2.3.${i}`);
  }
  assert.ok(attempts <= 5, `attempts=${attempts}`);
  // After the window, a healed provider reaches the owner again.
  advance(3600_001);
  provider.enqueueRecoveryMail = async (email: string) => { sent.recovery.push(email); };
  await service.requestRecovery("owner@example.com", "2.2.2.2");
  assert.deepEqual(sent.recovery, ["owner@example.com"]);
});

test("strict stored-hash shape: distorted parameters fail closed", async () => {
  const { service, token, store } = await setup();
  for (const bad of [
    `scrypt$999999999$8$1$${"A".repeat(22)}==$${"A".repeat(86)}==`,
    `scrypt$512$8$1$${"A".repeat(22)}==$${"A".repeat(86)}==`,
    `scrypt$32768$8$1$${"A".repeat(22)}==$${"A".repeat(40)}==`,
  ]) {
    store.accounts.get("acc_1")!.recentPasswordHashes = [bad];
    await assert.rejects(service.consumeRecovery(token, "the current password"),
      /no password hash/);
  }
  assert.equal(store.completions.length, 0);
});

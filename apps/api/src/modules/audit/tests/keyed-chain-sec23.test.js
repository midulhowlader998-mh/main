import { test } from "node:test";
import assert from "node:assert/strict";
import { AuditService, verifyChain, redact } from "../index.js";

const KEY = "test-only-chain-key-0123456789abcdef0123";
const ev = (over = {}) => ({
  tenantId: "tenant-a", actorId: "user-1", action: "user.role_changed",
  resourceType: "user", resourceId: "user-2", ...over,
});

// SEC-23: compound keys + value shapes redacted.
test("SEC-23: compound-key redaction (passwordHash/webhookSecret/userEmail)", () => {
  const { value } = redact({
    passwordHash: "h", webhookSecret: "s", userEmail: "a@b.com",
    contactPhone: "01712345678", tokenCount: 5, note: "nid 1234567890",
  });
  assert.equal(value.passwordHash, "[REDACTED]");
  assert.equal(value.webhookSecret, "[REDACTED]");
  assert.equal(value.userEmail, "[REDACTED]");
  assert.equal(value.contactPhone, "[REDACTED]");
  assert.equal(value.tokenCount, 5);
  assert.ok(!value.note.includes("1234567890"));
});

// SEC-23: keyed chain cannot be forged by recomputation without key.
test("SEC-23: keyed (v2) chain verifies only with the chain key", () => {
  const s = new AuditService({ chainKey: KEY });
  const a = s.append(ev()).entry;
  s.append(ev({ metadata: { i: 2 } }));
  assert.equal(a.version, 2);
  const ok = s.verify("tenant-a");
  assert.equal(ok.valid, true);
  assert.equal(ok.keyed, true);

  const entries = s.store.list("tenant-a");
  // No key: explicit failure, not a silent pass.
  const noKey = verifyChain(entries, { tenantId: "tenant-a" });
  assert.equal(noKey.valid, false);
  assert.ok(noKey.errors.some((e) => e.code === "CHAIN_KEY_REQUIRED"));
  // Wrong key: hash mismatch.
  const wrong = verifyChain(entries, {
    tenantId: "tenant-a", chainKey: "test-only-wrong-key-0123456789abcdef01234",
  });
  assert.equal(wrong.valid, false);
  // Tampered entry with the right key still detected.
  const tampered = entries.map((e) => ({ ...e }));
  tampered[0] = { ...tampered[0], actorId: "attacker" };
  assert.equal(verifyChain(tampered, { tenantId: "tenant-a", chainKey: KEY }).valid, false);
});

test("SEC-23/34: weak chain key refused at construction", () => {
  assert.throws(() => new AuditService({ chainKey: "short" }), /chainKey is weak/);
  assert.throws(() => new AuditService({ chainKey: "x".repeat(40) }), /chainKey is weak/);
});

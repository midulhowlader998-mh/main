import { test } from "node:test";
import assert from "node:assert/strict";
import { CommunityService } from "../service.ts";

// SEC-25/31: hashed invite codes, limited defaults, caps, rate bucket.
test("SEC-25: invite code shown once, only hash stored, defaults limited", () => {
  const svc = new CommunityService();
  const g = svc.createGroup("owner-1", {
    name: "Study", visibility: "private", joinPolicy: "invite_only",
  });
  const invite = svc.createInvite("owner-1", g.id, {});
  assert.ok(invite.code.length >= 40); // 256-bit base64url
  assert.equal(invite.maxUses, 25);
  assert.ok(invite.expiresAt - invite.createdAt <= 7 * 24 * 60 * 60 * 1000);
  const stored = [...svc.deps.store.invites.values()][0] as unknown as Record<string, unknown>;
  assert.equal(stored.code, undefined);
  assert.match(String(stored.codeHash), /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(stored).includes(invite.code));
  // The shown-once code still joins.
  const m = svc.joinGroup("user-2", g.id, invite.code);
  assert.equal(m.status, "active");
});

test("SEC-25: unlimited/eternal invites rejected", () => {
  const svc = new CommunityService();
  const g = svc.createGroup("owner-1", { name: "Study" });
  assert.throws(
    () => svc.createInvite("owner-1", g.id, { maxUses: null as never }),
    (e: unknown) => (e as { code: string }).code === "VALIDATION");
  assert.throws(
    () => svc.createInvite("owner-1", g.id, { maxUses: 100000 }),
    (e: unknown) => (e as { code: string }).code === "VALIDATION");
  assert.throws(
    () => svc.createInvite("owner-1", g.id, { ttlMs: 365 * 24 * 60 * 60 * 1000 }),
    (e: unknown) => (e as { code: string }).code === "VALIDATION");
});

test("SEC-25: invite guessing hits the per-account rate bucket", () => {
  const svc = new CommunityService();
  const g = svc.createGroup("owner-1", {
    name: "Study", visibility: "private", joinPolicy: "invite_only",
  });
  let limited = false;
  for (let i = 0; i < 30; i++) {
    try {
      svc.joinGroup("guesser", g.id, `wrong-code-${i}`);
    } catch (e) {
      if ((e as { code: string }).code === "RATE_LIMITED") { limited = true; break; }
    }
  }
  assert.equal(limited, true);
});

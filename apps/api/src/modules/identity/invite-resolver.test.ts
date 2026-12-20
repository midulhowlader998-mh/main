import assert from "node:assert/strict";
import { test } from "node:test";
import { InMemoryIdentityRepository } from "./memory-repository.ts";
import { IdentityService } from "./service.ts";

/**
 * Wave 26: host-only invite target resolution. The answer never
 * reaches a client (tenant endpoint replies uniformly); these tests
 * pin who is invitable: verified email / active handle only.
 */
function makeService() {
  let seq = 0;
  const repo = new InMemoryIdentityRepository();
  const service = new IdentityService({
    repo,
    now: () => new Date("2026-12-20T00:00:00.000Z"),
    newId: () => `id-${++seq}`,
  });
  return { repo, service };
}

const base = {
  displayName: "Rahim",
  password: "correct horse battery staple 9",
  dateOfBirth: "2000-01-15",
  termsAccepted: true,
  termsVersion: "v1",
};

test("resolveAccountIdForInvite: verified/active only, malformed = missing", async () => {
  const { repo, service } = makeService();
  await service.register({ ...base, email: "rahim@example.com", handle: "rahim_h" });
  const account = await repo.findAccountByEmail("rahim@example.com");
  assert.ok(account);

  // Pending + unverified: neither identifier resolves (an unverified
  // squatter must not receive invites meant for the address owner).
  assert.equal(await service.resolveAccountIdForInvite("email", "rahim@example.com"), undefined);
  assert.equal(await service.resolveAccountIdForInvite("handle", "rahim_h"), undefined);

  account.emailVerified = true;
  account.status = "active";
  await repo.updateAccount(account);
  assert.equal(await service.resolveAccountIdForInvite("email", " Rahim@Example.COM "), account.id);
  assert.equal(await service.resolveAccountIdForInvite("handle", "RAHIM_H"), account.id);

  // Missing, malformed and reserved identifiers: same undefined.
  assert.equal(await service.resolveAccountIdForInvite("email", "ghost@example.com"), undefined);
  assert.equal(await service.resolveAccountIdForInvite("email", "not-an-email"), undefined);
  assert.equal(await service.resolveAccountIdForInvite("handle", "no_such_handle"), undefined);
  assert.equal(await service.resolveAccountIdForInvite("handle", "admin"), undefined);

  // Closed account stops resolving.
  account.status = "closed";
  await repo.updateAccount(account);
  assert.equal(await service.resolveAccountIdForInvite("email", "rahim@example.com"), undefined);
  assert.equal(await service.resolveAccountIdForInvite("handle", "rahim_h"), undefined);
});

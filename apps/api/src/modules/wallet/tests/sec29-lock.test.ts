import assert from "node:assert/strict";
import { test } from "node:test";
import { WALLET_PERMISSIONS, WalletService } from "../service.ts";
import type { ActorContext } from "../types.ts";

// SEC-29: provider calls run outside the service lock.
const actor = (id: string, perms: string[]): ActorContext =>
  ({ accountId: id, tenantId: "tenant-1", permissions: perms, requestId: "r" });
const user = (id: string): ActorContext => ({
  ...actor(id, [WALLET_PERMISSIONS.read, WALLET_PERMISSIONS.write]),
  stepUpVerifiedAt: new Date().toISOString(),
  verifiedPayoutDestinationRefs: ["bank:****1234"],
});
const ops = actor("ops", [WALLET_PERMISSIONS.ops]);
const callback = actor("cb", [WALLET_PERMISSIONS.providerCallback]);

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

test("SEC-29: slow provider openAccount does not block other wallets", async () => {
  const gate = deferred<{ providerRef: string; kycTier: 2 }>();
  let seq = 0;
  const svc = new WalletService({
    provider: {
      providerId: "test-double",
      openAccount: (input: { ownerAccountId: string }) => {
        seq++;
        return input.ownerAccountId === "slow"
          ? gate.promise
          : Promise.resolve({ providerRef: `p-${seq}`, kycTier: 2 as const });
      },
      confirmTopup: async (i: { amountMinor: number; currency: string }) =>
        ({ confirmed: true, amountMinor: i.amountMinor, currency: i.currency }),
      payout: async () => ({ providerPayoutRef: "po-1" }),
    },
  } as never);
  const slow = svc.openWallet(user("slow"), { currency: "BDT" });
  // Another user's wallet opens while the first provider call hangs.
  const fast = await svc.openWallet(user("fast"), { currency: "BDT" });
  assert.equal(fast.status, "active");
  // Concurrent open for the slow user returns the same claimed wallet.
  const again = await svc.openWallet(user("slow"), { currency: "BDT" });
  assert.equal(again.status, "pending_provider");
  gate.resolve({ providerRef: "p-slow", kycTier: 2 });
  const settled = await slow;
  assert.equal(settled.status, "active");
  assert.equal(settled.id, again.id);
});

test("SEC-29: payout execution in flight blocks reject; others proceed", async () => {
  const gate = deferred<{ providerPayoutRef: string }>();
  const svc = new WalletService({
    provider: {
      providerId: "test-double",
      openAccount: async () => ({ providerRef: "p-1", kycTier: 2 as const }),
      confirmTopup: async (i: { amountMinor: number; currency: string }) =>
        ({ confirmed: true, amountMinor: i.amountMinor, currency: i.currency }),
      payout: () => gate.promise,
    },
  } as never);
  const wallet = await svc.openWallet(user("u1"), { currency: "BDT" });
  const topup = await svc.createTopup(user("u1"), {
    walletId: wallet.id, amountMinor: 10000, idempotencyKey: "t-create",
  });
  await svc.confirmTopup(callback, {
    topupId: topup.id, confirmationRef: "c1", idempotencyKey: "t-confirm",
  });
  const payout = await svc.requestPayout(user("u1"), {
    walletId: wallet.id, amountMinor: 4000,
    destinationRef: "bank:****1234", idempotencyKey: "po-request",
  });
  const executing = svc.executePayout(ops, payout.id, "po-exec-key");
  // Reject cannot release the hold mid-execution.
  await assert.rejects(
    svc.rejectPayout(ops, payout.id, "po-reject-key"),
    (e: unknown) => (e as { code: string }).code === "PAYOUT_REJECTED");
  // Unrelated operation proceeds during the provider call.
  const other = await svc.openWallet(user("u2"), { currency: "BDT" });
  assert.equal(other.status, "active");
  gate.resolve({ providerPayoutRef: "po-ref" });
  assert.equal((await executing).status, "settled");
  const bal = await svc.getBalance(user("u1"), wallet.id);
  assert.equal(bal.availableMinor, 6000);
  assert.equal(bal.heldMinor, 0);
});

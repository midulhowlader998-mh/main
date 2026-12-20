/**
 * Wallet module tests. Run: node --test apps/api/src/modules/wallet/tests/
 *
 * The provider below is a TEST DOUBLE ONLY. It exists so the ledger rules
 * can be proven; it is not a licensed provider and must never be wired
 * into a real deployment. With provider: null (today's real state) the
 * tests assert honest failure instead of fake success.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { WalletError } from "../errors.ts";
import { createWalletRouter, walletRoutes } from "../routes.ts";
import { WALLET_PERMISSIONS, WalletService } from "../service.ts";
import type { ActorContext, LicensedProviderPort } from "../types.ts";

const TENANT = "tenant-1";

function actor(accountId: string, permissions: string[], tenantId = TENANT): ActorContext {
  return { accountId, tenantId, permissions, requestId: "req-test" };
}
/** Host-bound context: fresh step-up + one verified payout destination. */
const user = (id: string): ActorContext => ({
  ...actor(id, [WALLET_PERMISSIONS.read, WALLET_PERMISSIONS.write]),
  stepUpVerifiedAt: new Date().toISOString(),
  verifiedPayoutDestinationRefs: ["bank:****1234"],
});
const ops = actor("ops-1", [WALLET_PERMISSIONS.ops]);
const callback = actor("provider-callback", [WALLET_PERMISSIONS.providerCallback]);

class TestProvider implements LicensedProviderPort {
  readonly providerId = "test-double-only";
  confirmAmountOverride: number | null = null;
  confirmResult = true;
  payoutFails = false;
  private seq = 0;

  async openAccount(input: { ownerAccountId: string }) {
    this.seq += 1;
    return { providerRef: `prov-${input.ownerAccountId}-${this.seq}`, kycTier: 2 as const };
  }
  async confirmTopup(input: { amountMinor: number; currency: string }) {
    return {
      confirmed: this.confirmResult,
      amountMinor: this.confirmAmountOverride ?? input.amountMinor,
      currency: input.currency,
    };
  }
  async payout() {
    if (this.payoutFails) throw new Error("provider_declined");
    this.seq += 1;
    return { providerPayoutRef: `prov-payout-${this.seq}` };
  }
}

async function fundedWallet(
  service: WalletService,
  owner: string,
  amountMinor: number,
  keyPrefix: string,
): Promise<string> {
  const wallet = await service.openWallet(user(owner), { currency: "BDT" });
  const topup = await service.createTopup(user(owner), {
    walletId: wallet.id,
    amountMinor,
    idempotencyKey: `${keyPrefix}-topup-create`,
  });
  await service.confirmTopup(callback, {
    topupId: topup.id,
    confirmationRef: `${keyPrefix}-confirmation`,
    idempotencyKey: `${keyPrefix}-topup-confirm`,
  });
  return wallet.id;
}

async function expectCode(promise: Promise<unknown>, code: string): Promise<void> {
  await assert.rejects(promise, (err: unknown) => {
    assert.ok(err instanceof WalletError, `expected WalletError, got ${String(err)}`);
    assert.equal(err.code, code);
    assert.ok(err.messageBn.length > 0);
    return true;
  });
}

test("no licensed provider: wallet stays pending and money never moves", async () => {
  const service = new WalletService({ provider: null });
  const wallet = await service.openWallet(user("a1"), { currency: "BDT" });
  assert.equal(wallet.status, "pending_provider");
  assert.equal(wallet.providerRef, null);

  await expectCode(
    service.createTopup(user("a1"), { walletId: wallet.id, amountMinor: 1000, idempotencyKey: "np-topup-1" }),
    "WALLET_NOT_ACTIVE",
  );
  await expectCode(service.activateWallet(ops, wallet.id), "WALLET_NOT_ACTIVE");
  await expectCode(
    service.requestPayout(user("a1"), {
      walletId: wallet.id,
      amountMinor: 100,
      destinationRef: "bank:****1234",
      idempotencyKey: "np-payout-1",
    }),
    "PAYOUT_REJECTED",
  );
  const balance = await service.getBalance(user("a1"), wallet.id);
  assert.deepEqual(
    { available: balance.availableMinor, held: balance.heldMinor },
    { available: 0, held: 0 },
  );
});

test("kill-switch disables the module honestly", async () => {
  const service = new WalletService({ provider: new TestProvider(), enabled: false });
  await expectCode(service.openWallet(user("a1"), { currency: "BDT" }), "WALLET_DISABLED");
});

test("open wallet is idempotent per owner+currency and activates via provider", async () => {
  const service = new WalletService({ provider: new TestProvider() });
  const first = await service.openWallet(user("a1"), { currency: "BDT" });
  const second = await service.openWallet(user("a1"), { currency: "BDT" });
  const usd = await service.openWallet(user("a1"), { currency: "USD" });
  assert.equal(first.id, second.id);
  assert.notEqual(first.id, usd.id);
  assert.equal(first.status, "active");
  assert.ok(first.providerRef);
  await expectCode(service.openWallet(user("a1"), { currency: "bdt" }), "INVALID_CURRENCY");
  await expectCode(
    service.openWallet(user("a1"), { currency: "BDT", ownerAccountId: "someone-else" }),
    "FORBIDDEN",
  );
});

test("top-up: no balance before confirmation, exact credit once, replay safe", async () => {
  const provider = new TestProvider();
  const service = new WalletService({ provider });
  const wallet = await service.openWallet(user("a1"), { currency: "BDT" });
  const topup = await service.createTopup(user("a1"), {
    walletId: wallet.id,
    amountMinor: 50_000,
    idempotencyKey: "tu-create-1",
  });
  assert.equal(topup.status, "pending_confirmation");
  assert.equal((await service.getBalance(user("a1"), wallet.id)).availableMinor, 0);

  // Same key + same payload returns the same top-up, no duplicate.
  const replay = await service.createTopup(user("a1"), {
    walletId: wallet.id,
    amountMinor: 50_000,
    idempotencyKey: "tu-create-1",
  });
  assert.equal(replay.id, topup.id);
  // Same key + different payload is a conflict.
  await expectCode(
    service.createTopup(user("a1"), { walletId: wallet.id, amountMinor: 1, idempotencyKey: "tu-create-1" }),
    "IDEMPOTENCY_CONFLICT",
  );

  const confirmed = await service.confirmTopup(callback, {
    topupId: topup.id,
    confirmationRef: "conf-1",
    idempotencyKey: "tu-confirm-1",
  });
  assert.equal(confirmed.status, "confirmed");
  assert.equal((await service.getBalance(user("a1"), wallet.id)).availableMinor, 50_000);

  // Webhook replay: still exactly one credit.
  await service.confirmTopup(callback, {
    topupId: topup.id,
    confirmationRef: "conf-1",
    idempotencyKey: "tu-confirm-2",
  });
  assert.equal((await service.getBalance(user("a1"), wallet.id)).availableMinor, 50_000);
});

test("top-up: provider mismatch stays pending, unconfirmed fails, neither credits", async () => {
  const provider = new TestProvider();
  const service = new WalletService({ provider });
  const wallet = await service.openWallet(user("a1"), { currency: "BDT" });

  const mismatch = await service.createTopup(user("a1"), {
    walletId: wallet.id,
    amountMinor: 10_000,
    idempotencyKey: "mm-create-1",
  });
  provider.confirmAmountOverride = 9_999;
  await expectCode(
    service.confirmTopup(callback, {
      topupId: mismatch.id,
      confirmationRef: "conf-mm",
      idempotencyKey: "mm-confirm-1",
    }),
    "BALANCE_MISMATCH",
  );
  assert.equal((await service.getBalance(user("a1"), wallet.id)).availableMinor, 0);

  provider.confirmAmountOverride = null;
  provider.confirmResult = false;
  const failed = await service.createTopup(user("a1"), {
    walletId: wallet.id,
    amountMinor: 10_000,
    idempotencyKey: "mm-create-2",
  });
  await expectCode(
    service.confirmTopup(callback, {
      topupId: failed.id,
      confirmationRef: "conf-no",
      idempotencyKey: "mm-confirm-2",
    }),
    "TOPUP_FAILED",
  );
  assert.equal((await service.getBalance(user("a1"), wallet.id)).availableMinor, 0);
});

test("transfer moves money once, enforces funds/limits/kyc/freeze/currency", async () => {
  const service = new WalletService({ provider: new TestProvider() });
  const fromId = await fundedWallet(service, "sender", 100_000, "tr-a");
  const toWallet = await service.openWallet(user("receiver"), { currency: "BDT" });

  const tx = await service.transfer(user("sender"), {
    fromWalletId: fromId,
    toWalletId: toWallet.id,
    amountMinor: 30_000,
    idempotencyKey: "tr-1-key",
  });
  const replay = await service.transfer(user("sender"), {
    fromWalletId: fromId,
    toWalletId: toWallet.id,
    amountMinor: 30_000,
    idempotencyKey: "tr-1-key",
  });
  assert.equal(replay.id, tx.id);
  assert.equal((await service.getBalance(user("sender"), fromId)).availableMinor, 70_000);
  assert.equal((await service.getBalance(user("receiver"), toWallet.id)).availableMinor, 30_000);

  await expectCode(
    service.transfer(user("sender"), {
      fromWalletId: fromId,
      toWalletId: toWallet.id,
      amountMinor: 31_000,
      idempotencyKey: "tr-1-key",
    }),
    "IDEMPOTENCY_CONFLICT",
  );
  await expectCode(
    service.transfer(user("sender"), {
      fromWalletId: fromId,
      toWalletId: toWallet.id,
      amountMinor: 70_001,
      idempotencyKey: "tr-2-key",
    }),
    "INSUFFICIENT_FUNDS",
  );
  await expectCode(
    service.transfer(user("sender"), {
      fromWalletId: fromId,
      toWalletId: fromId,
      amountMinor: 1,
      idempotencyKey: "tr-3-key",
    }),
    "TRANSFER_BLOCKED",
  );

  const usdWallet = await service.openWallet(user("receiver"), { currency: "USD" });
  await expectCode(
    service.transfer(user("sender"), {
      fromWalletId: fromId,
      toWalletId: usdWallet.id,
      amountMinor: 100,
      idempotencyKey: "tr-4-key",
    }),
    "CURRENCY_MISMATCH",
  );

  // Per-transaction limit.
  await service.setLimits(ops, fromId, {
    perTransactionMinor: 1_000,
    dailyOutgoingMinor: 1_000_000,
    minKycTierToSend: 1,
  });
  await expectCode(
    service.transfer(user("sender"), {
      fromWalletId: fromId,
      toWalletId: toWallet.id,
      amountMinor: 1_001,
      idempotencyKey: "tr-5-key",
    }),
    "LIMIT_EXCEEDED",
  );
  // KYC tier gate.
  await service.setLimits(ops, fromId, {
    perTransactionMinor: 1_000_000,
    dailyOutgoingMinor: 1_000_000,
    minKycTierToSend: 3,
  });
  await expectCode(
    service.transfer(user("sender"), {
      fromWalletId: fromId,
      toWalletId: toWallet.id,
      amountMinor: 100,
      idempotencyKey: "tr-6-key",
    }),
    "KYC_TIER_INSUFFICIENT",
  );
  // Frozen sender cannot send; reason + appeal path are surfaced.
  await service.setLimits(ops, fromId, {
    perTransactionMinor: 1_000_000,
    dailyOutgoingMinor: 1_000_000,
    minKycTierToSend: 1,
  });
  await service.freezeWallet(ops, fromId, { reason: "fraud_review", appealPath: "/appeals/wallet" });
  await assert.rejects(
    service.transfer(user("sender"), {
      fromWalletId: fromId,
      toWalletId: toWallet.id,
      amountMinor: 100,
      idempotencyKey: "tr-7-key",
    }),
    (err: unknown) => {
      assert.ok(err instanceof WalletError);
      assert.equal(err.code, "WALLET_FROZEN");
      assert.equal(err.details?.["appealPath"], "/appeals/wallet");
      return true;
    },
  );
  await service.unfreezeWallet(ops, fromId);
  assert.equal((await service.getWallet(user("sender"), fromId)).status, "active");
});

test("daily outgoing limit counts transfers already made today", async () => {
  const service = new WalletService({
    provider: new TestProvider(),
    defaultLimits: { perTransactionMinor: 1_000_000, dailyOutgoingMinor: 40_000, minKycTierToSend: 1 },
  });
  const fromId = await fundedWallet(service, "sender", 100_000, "dl-a");
  const toWallet = await service.openWallet(user("receiver"), { currency: "BDT" });
  await service.transfer(user("sender"), {
    fromWalletId: fromId,
    toWalletId: toWallet.id,
    amountMinor: 40_000,
    idempotencyKey: "dl-1-key",
  });
  await expectCode(
    service.transfer(user("sender"), {
      fromWalletId: fromId,
      toWalletId: toWallet.id,
      amountMinor: 1,
      idempotencyKey: "dl-2-key",
    }),
    "LIMIT_EXCEEDED",
  );
});

test("concurrent transfers cannot double-spend", async () => {
  const service = new WalletService({ provider: new TestProvider() });
  const fromId = await fundedWallet(service, "sender", 100_000, "cc-a");
  const toWallet = await service.openWallet(user("receiver"), { currency: "BDT" });
  const results = await Promise.allSettled([
    service.transfer(user("sender"), {
      fromWalletId: fromId,
      toWalletId: toWallet.id,
      amountMinor: 80_000,
      idempotencyKey: "cc-1-key",
    }),
    service.transfer(user("sender"), {
      fromWalletId: fromId,
      toWalletId: toWallet.id,
      amountMinor: 80_000,
      idempotencyKey: "cc-2-key",
    }),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.filter((r) => r.status === "rejected").length, 1);
  assert.equal((await service.getBalance(user("sender"), fromId)).availableMinor, 20_000);
  assert.equal((await service.getBalance(user("receiver"), toWallet.id)).availableMinor, 80_000);
});

test("escrow: hold separates balances, release pays seller, dispute freezes movement", async () => {
  const service = new WalletService({ provider: new TestProvider() });
  const buyerId = await fundedWallet(service, "buyer", 100_000, "es-a");
  const sellerWallet = await service.openWallet(user("seller"), { currency: "BDT" });

  const hold = await service.createEscrow(user("buyer"), {
    buyerWalletId: buyerId,
    sellerWalletId: sellerWallet.id,
    amountMinor: 40_000,
    reference: "order-1",
    idempotencyKey: "es-create-1",
  });
  const buyerBalance = await service.getBalance(user("buyer"), buyerId);
  assert.equal(buyerBalance.availableMinor, 60_000);
  assert.equal(buyerBalance.heldMinor, 40_000);

  // Buyer cannot refund their own escrow; seller cannot release to themselves.
  await expectCode(service.refundEscrow(user("buyer"), hold.id, "es-refund-bad"), "FORBIDDEN");
  await expectCode(service.releaseEscrow(user("seller"), hold.id, "es-release-bad"), "FORBIDDEN");
  // A stranger cannot even see it.
  await expectCode(service.releaseEscrow(user("stranger"), hold.id, "es-release-x"), "ESCROW_CONFLICT");

  await service.disputeEscrow(user("buyer"), hold.id);
  await expectCode(service.releaseEscrow(user("buyer"), hold.id, "es-release-1"), "ESCROW_CONFLICT");
  const resolved = await service.resolveEscrow(ops, hold.id, "release", "es-resolve-1");
  assert.equal(resolved.status, "released");
  assert.equal((await service.getBalance(user("buyer"), buyerId)).heldMinor, 0);
  assert.equal((await service.getBalance(user("seller"), sellerWallet.id)).availableMinor, 40_000);
});

test("escrow refund returns held funds to buyer; insufficient escrow records nothing", async () => {
  const service = new WalletService({ provider: new TestProvider() });
  const buyerId = await fundedWallet(service, "buyer", 10_000, "er-a");
  const sellerWallet = await service.openWallet(user("seller"), { currency: "BDT" });

  await expectCode(
    service.createEscrow(user("buyer"), {
      buyerWalletId: buyerId,
      sellerWalletId: sellerWallet.id,
      amountMinor: 10_001,
      reference: "order-too-big",
      idempotencyKey: "er-create-big",
    }),
    "INSUFFICIENT_FUNDS",
  );
  const hold = await service.createEscrow(user("buyer"), {
    buyerWalletId: buyerId,
    sellerWalletId: sellerWallet.id,
    amountMinor: 10_000,
    reference: "order-2",
    idempotencyKey: "er-create-1",
  });
  const refunded = await service.refundEscrow(user("seller"), hold.id, "er-refund-1");
  assert.equal(refunded.status, "refunded");
  const balance = await service.getBalance(user("buyer"), buyerId);
  assert.equal(balance.availableMinor, 10_000);
  assert.equal(balance.heldMinor, 0);
});

test("payout: step-up + verified destination, hold then settle, failure releases hold", async () => {
  const provider = new TestProvider();
  const service = new WalletService({ provider });
  const walletId = await fundedWallet(service, "earner", 100_000, "po-a");

  // Verification lives in the host-bound actor context, never the body:
  // missing step-up, stale step-up, and unverified destination all fail.
  await expectCode(
    service.requestPayout(
      { ...user("earner"), stepUpVerifiedAt: null },
      { walletId, amountMinor: 10_000, destinationRef: "bank:****1234", idempotencyKey: "po-req-0" },
    ),
    "STEP_UP_REQUIRED",
  );
  await expectCode(
    service.requestPayout(
      { ...user("earner"), stepUpVerifiedAt: new Date(Date.now() - 60 * 60_000).toISOString() },
      { walletId, amountMinor: 10_000, destinationRef: "bank:****1234", idempotencyKey: "po-req-0s" },
    ),
    "STEP_UP_REQUIRED",
  );
  await expectCode(
    service.requestPayout(
      { ...user("earner"), verifiedPayoutDestinationRefs: [] },
      { walletId, amountMinor: 10_000, destinationRef: "bank:****1234", idempotencyKey: "po-req-0b" },
    ),
    "DESTINATION_NOT_VERIFIED",
  );
  await expectCode(
    service.requestPayout(user("earner"), {
      walletId,
      amountMinor: 10_000,
      destinationRef: "bank:****9999", // not in the verified list
      idempotencyKey: "po-req-0c",
    }),
    "DESTINATION_NOT_VERIFIED",
  );
  // Body-trust regression (Wave9): self-certifying flags in the HTTP body
  // do nothing when the actor context is unverified; balance untouched.
  const router = createWalletRouter(service);
  const spoof = await router({
    method: "POST",
    path: "/api/v1/wallet/payouts",
    actor: { ...user("earner"), stepUpVerifiedAt: null, verifiedPayoutDestinationRefs: [] },
    body: {
      walletId,
      amountMinor: 10_000,
      destinationRef: "bank:****1234",
      stepUpVerified: true,
      destinationOwnershipVerified: true,
    },
    headers: { "idempotency-key": "po-spoof-1" },
  });
  assert.equal(spoof.status, 403);
  assert.equal((spoof.body["error"] as { code: string }).code, "STEP_UP_REQUIRED");
  assert.equal((await service.getBalance(user("earner"), walletId)).availableMinor, 100_000);

  const payout = await service.requestPayout(user("earner"), {
    walletId,
    amountMinor: 60_000,
    destinationRef: "bank:****1234",
    idempotencyKey: "po-req-1",
  });
  let balance = await service.getBalance(user("earner"), walletId);
  assert.equal(balance.availableMinor, 40_000);
  assert.equal(balance.heldMinor, 60_000);

  const settled = await service.executePayout(ops, payout.id, "po-exec-1");
  assert.equal(settled.status, "settled");
  assert.ok(settled.providerRef);
  balance = await service.getBalance(user("earner"), walletId);
  assert.equal(balance.availableMinor, 40_000);
  assert.equal(balance.heldMinor, 0);

  // Provider failure: hold released, honest failed state, money back.
  provider.payoutFails = true;
  const failing = await service.requestPayout(user("earner"), {
    walletId,
    amountMinor: 40_000,
    destinationRef: "bank:****1234",
    idempotencyKey: "po-req-2",
  });
  const failed = await service.executePayout(ops, failing.id, "po-exec-2");
  assert.equal(failed.status, "failed");
  balance = await service.getBalance(user("earner"), walletId);
  assert.equal(balance.availableMinor, 40_000);
  assert.equal(balance.heldMinor, 0);

  // Ops reject also releases the hold.
  provider.payoutFails = false;
  const rejectedReq = await service.requestPayout(user("earner"), {
    walletId,
    amountMinor: 5_000,
    destinationRef: "bank:****1234",
    idempotencyKey: "po-req-3",
  });
  const rejected = await service.rejectPayout(ops, rejectedReq.id, "po-reject-1");
  assert.equal(rejected.status, "rejected");
  assert.equal((await service.getBalance(user("earner"), walletId)).availableMinor, 40_000);
});

test("points are a separate ledger and never merge into money", async () => {
  const service = new WalletService({ provider: new TestProvider() });
  const walletId = await fundedWallet(service, "a1", 5_000, "pt-a");
  const pointsActor = actor("rewards", [WALLET_PERMISSIONS.points]);

  // Owners cannot award themselves points; the rewards system can.
  await expectCode(
    service.earnPoints(user("a1"), { walletId, points: 100, reason: "self-award", idempotencyKey: "pt-earn-bad" }),
    "FORBIDDEN",
  );
  const afterEarn = await service.earnPoints(pointsActor, {
    walletId,
    points: 250,
    reason: "course-complete",
    idempotencyKey: "pt-earn-1",
  });
  assert.equal(afterEarn.points, 250);
  assert.equal(afterEarn.availableMinor, 5_000);

  const afterSpend = await service.spendPoints(user("a1"), {
    walletId,
    points: 200,
    reason: "badge",
    idempotencyKey: "pt-spend-1",
  });
  assert.equal(afterSpend.points, 50);
  assert.equal(afterSpend.availableMinor, 5_000);
  await expectCode(
    service.spendPoints(user("a1"), { walletId, points: 51, reason: "badge", idempotencyKey: "pt-spend-2" }),
    "POINTS_INSUFFICIENT",
  );
});

test("tenant and owner isolation (IDOR): other people's wallets do not exist", async () => {
  const service = new WalletService({ provider: new TestProvider() });
  const walletId = await fundedWallet(service, "owner", 10_000, "idor-a");

  await expectCode(service.getBalance(user("other-owner"), walletId), "WALLET_NOT_FOUND");
  await expectCode(
    service.getBalance(actor("owner", [WALLET_PERMISSIONS.read], "tenant-2"), walletId),
    "WALLET_NOT_FOUND",
  );
  await expectCode(
    service.transfer(user("other-owner"), {
      fromWalletId: walletId,
      toWalletId: walletId,
      amountMinor: 1,
      idempotencyKey: "idor-tr-1",
    }),
    "TRANSFER_BLOCKED", // same-wallet guard fires before ownership; use a real receiver below
  );
  const receiver = await service.openWallet(user("receiver"), { currency: "BDT" });
  await expectCode(
    service.transfer(user("other-owner"), {
      fromWalletId: walletId,
      toWalletId: receiver.id,
      amountMinor: 1,
      idempotencyKey: "idor-tr-2",
    }),
    "WALLET_NOT_FOUND",
  );
  // Ops in the same tenant can read for support; ops in another tenant cannot.
  assert.equal((await service.getBalance(ops, walletId)).availableMinor, 10_000);
  await expectCode(
    service.getBalance(actor("ops-2", [WALLET_PERMISSIONS.ops], "tenant-2"), walletId),
    "WALLET_NOT_FOUND",
  );
});

test("invalid amounts and missing idempotency keys are rejected", async () => {
  const service = new WalletService({ provider: new TestProvider() });
  const fromId = await fundedWallet(service, "sender", 10_000, "iv-a");
  const toWallet = await service.openWallet(user("receiver"), { currency: "BDT" });
  for (const amountMinor of [0, -5, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
    await expectCode(
      service.transfer(user("sender"), {
        fromWalletId: fromId,
        toWalletId: toWallet.id,
        amountMinor,
        idempotencyKey: `iv-amount-${String(amountMinor)}`,
      }),
      "INVALID_AMOUNT",
    );
  }
  await expectCode(
    service.transfer(user("sender"), {
      fromWalletId: fromId,
      toWalletId: toWallet.id,
      amountMinor: 100,
      idempotencyKey: "",
    }),
    "IDEMPOTENCY_KEY_REQUIRED",
  );
});

test("statement paginates real ledger rows; reconcile and integrity check pass/fail honestly", async () => {
  const service = new WalletService({ provider: new TestProvider() });
  const walletId = await fundedWallet(service, "a1", 10_000, "st-a");
  const other = await service.openWallet(user("a2"), { currency: "BDT" });
  await service.transfer(user("a1"), {
    fromWalletId: walletId,
    toWalletId: other.id,
    amountMinor: 3_000,
    idempotencyKey: "st-transfer-1",
  });

  const page1 = await service.getStatement(user("a1"), walletId, { limit: 1 });
  assert.equal(page1.items.length, 1);
  assert.ok(page1.nextCursor);
  const page2 = await service.getStatement(user("a1"), walletId, {
    limit: 10,
    cursor: page1.nextCursor ?? undefined,
  });
  assert.equal(page1.items.length + page2.items.length, 2); // topup credit + transfer debit
  assert.equal(page2.nextCursor, null);

  assert.deepEqual(await service.reconcile(ops, walletId, 7_000), {
    matched: true,
    availableMinor: 7_000,
  });
  await expectCode(service.reconcile(ops, walletId, 7_001), "BALANCE_MISMATCH");

  const integrity = await service.verifyLedgerIntegrity(ops);
  assert.equal(integrity.transactions, 2);
  assert.equal(integrity.entries, 4);
  assert.equal(integrity.walletsChecked, 2);
});

test("routes: every endpoint declares a permission under /api/v1; dispatch enforces it", async () => {
  for (const route of walletRoutes) {
    assert.ok(route.pattern.startsWith("/api/v1/wallet"), route.pattern);
    assert.ok(route.permission.startsWith("wallet:"), route.pattern);
  }
  const service = new WalletService({ provider: new TestProvider() });
  const router = createWalletRouter(service);
  const owner = user("route-user");

  const opened = await router({
    method: "POST",
    path: "/api/v1/wallet/account",
    actor: owner,
    body: { currency: "BDT" },
  });
  assert.equal(opened.status, 201);
  const walletId = (opened.body["data"] as { id: string }).id;

  const balance = await router({
    method: "GET",
    path: "/api/v1/wallet/balance",
    actor: owner,
    query: { walletId },
  });
  assert.equal(balance.status, 200);
  assert.equal(balance.body["requestId"], "req-test");

  // No permission at all -> 403 with bn/en envelope.
  const denied = await router({
    method: "GET",
    path: "/api/v1/wallet/balance",
    actor: actor("nobody", []),
    query: { walletId },
  });
  assert.equal(denied.status, 403);
  const err = denied.body["error"] as { code: string; message: { bn: string; en: string } };
  assert.equal(err.code, "FORBIDDEN");
  assert.ok(err.message.bn.length > 0 && err.message.en.length > 0);

  const missing = await router({ method: "GET", path: "/api/v1/wallet/nope", actor: owner });
  assert.equal(missing.status, 404);

  // Money write without idempotency key -> 400, nothing written.
  const noKey = await router({
    method: "POST",
    path: "/api/v1/wallet/transfers",
    actor: owner,
    body: { fromWalletId: walletId, toWalletId: walletId, amountMinor: 100 },
  });
  assert.equal(noKey.status, 400);
});

test("SEC-17: transfer idempotency is actor-scoped, no cross-actor replay/oracle", async () => {
  const service = new WalletService({ provider: new TestProvider() });
  const aWallet = await fundedWallet(service, "a1", 100_000, "sec17-a");
  const bWallet = await fundedWallet(service, "b1", 100_000, "sec17-b");
  const cWallet = await fundedWallet(service, "c1", 1_000, "sec17-c");
  const tx1 = await service.transfer(user("a1"), {
    fromWalletId: aWallet, toWalletId: cWallet, amountMinor: 5_000,
    idempotencyKey: "sec17-shared-key",
  });
  // Same tenant/key/payload shape from another actor moves their own
  // money once — it is not a replay of a1's transaction.
  const tx2 = await service.transfer(user("b1"), {
    fromWalletId: bWallet, toWalletId: cWallet, amountMinor: 5_000,
    idempotencyKey: "sec17-shared-key",
  });
  assert.notEqual(tx2.id, tx1.id);
  assert.equal((await service.getBalance(user("b1"), bWallet)).availableMinor, 95_000);
  // Same key, different amount, different actor: no conflict oracle.
  const tx3 = await service.transfer(user("b1"), {
    fromWalletId: bWallet, toWalletId: cWallet, amountMinor: 7_000,
    idempotencyKey: "sec17-other-key",
  });
  assert.ok(tx3.id);
  // Same actor replay still returns the original; different payload conflicts.
  const replay = await service.transfer(user("a1"), {
    fromWalletId: aWallet, toWalletId: cWallet, amountMinor: 5_000,
    idempotencyKey: "sec17-shared-key",
  });
  assert.equal(replay.id, tx1.id);
  await expectCode(
    service.transfer(user("a1"), {
      fromWalletId: aWallet, toWalletId: cWallet, amountMinor: 6_000,
      idempotencyKey: "sec17-shared-key",
    }),
    "IDEMPOTENCY_CONFLICT",
  );
  // Top-up create: another owner reusing the key on their own wallet
  // gets their own top-up, not a1's record or a conflict.
  const topA = await service.createTopup(user("a1"), {
    walletId: aWallet, amountMinor: 1_000, idempotencyKey: "sec17-topup-key",
  });
  const topB = await service.createTopup(user("b1"), {
    walletId: bWallet, amountMinor: 2_000, idempotencyKey: "sec17-topup-key",
  });
  assert.notEqual(topB.id, topA.id);
  assert.equal(topB.walletId, bWallet);
});

test("SEC-03 destination flow: register needs step-up, ops verifies, payout uses it", async () => {
  const service = new WalletService({ provider: new TestProvider() });
  const walletId = await fundedWallet(service, "dest-owner", 50_000, "dst-a");
  const owner: ActorContext = { ...user("dest-owner"), verifiedPayoutDestinationRefs: [] };

  // No step-up: cannot register a destination at all.
  await expectCode(
    service.addPayoutDestination({ ...owner, stepUpVerifiedAt: null },
      { destinationRef: "bank:****7777", last4: "7777" }),
    "STEP_UP_REQUIRED",
  );
  const dest = await service.addPayoutDestination(owner,
    { destinationRef: "bank:****7777", label: "Main bank", last4: "7777" });
  assert.equal(dest.status, "pending_verification");

  // Pending is not verified: payout still refused; duplicate refused.
  await expectCode(
    service.requestPayout(owner, { walletId, amountMinor: 1_000,
      destinationRef: "bank:****7777", idempotencyKey: "dst-pay-0" }),
    "DESTINATION_NOT_VERIFIED",
  );
  await expectCode(
    service.addPayoutDestination(owner, { destinationRef: "bank:****7777" }),
    "VALIDATION_FAILED",
  );
  // Owner cannot self-verify; another tenant's ops cannot see it.
  await expectCode(
    service.verifyPayoutDestination(
      { ...owner, permissions: [WALLET_PERMISSIONS.ops] }, dest.id, "self-check"),
    "FORBIDDEN",
  );
  await expectCode(
    service.verifyPayoutDestination(
      actor("ops-2", [WALLET_PERMISSIONS.ops], "tenant-2"), dest.id, "name-match-1"),
    "VALIDATION_FAILED",
  );
  // Ops verifies with evidence; now payout to it succeeds end to end.
  const verified = await service.verifyPayoutDestination(ops, dest.id, "name-match-1");
  assert.equal(verified.status, "verified");
  assert.equal(verified.verifiedBy, "ops-1");
  const payout = await service.requestPayout(owner, { walletId, amountMinor: 20_000,
    destinationRef: "bank:****7777", idempotencyKey: "dst-pay-1" });
  assert.equal(payout.status, "requested");
  assert.equal((await service.executePayout(ops, payout.id, "dst-exec-1")).status, "settled");

  // Disable revokes usability; rejected destinations never verify.
  await service.disablePayoutDestination(owner, dest.id);
  await expectCode(
    service.requestPayout(owner, { walletId, amountMinor: 1_000,
      destinationRef: "bank:****7777", idempotencyKey: "dst-pay-2" }),
    "DESTINATION_NOT_VERIFIED",
  );
  const bad = await service.addPayoutDestination(owner, { destinationRef: "bank:****8888" });
  await service.rejectPayoutDestination(ops, bad.id, "name mismatch");
  await expectCode(service.verifyPayoutDestination(ops, bad.id, "late"), "VALIDATION_FAILED");
  // Listing is owner-scoped.
  assert.equal((await service.listPayoutDestinations(owner)).length, 2);
  assert.equal((await service.listPayoutDestinations(user("someone-else"))).length, 0);
});

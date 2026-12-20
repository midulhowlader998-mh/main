import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { DomainError } from "../errors.ts";
import { EarningService } from "../service.ts";

const DAY = 24 * 60 * 60 * 1000;

function harness() {
  let seq = 0;
  const svc = new EarningService({
    now: () => 1_700_000_000_000,
    newId: () => `id-${++seq}`,
    config: {
      platformFeeBps: 1000, holdMs: 7 * DAY,
      minPayoutMinor: 1000, orderTtlMs: 30 * 60 * 1000,
    },
  });
  return svc;
}

function published(svc: EarningService) {
  const listing = svc.createListing("seller-1", {
    title: "Spoken English Course", description: "A complete spoken English course.",
    category: "course", priceMinor: 100_000, currency: "BDT",
    affiliateBps: 1000,
  } as never);
  svc.submitForReview("seller-1", listing.id);
  svc.reviewListing("admin-1", listing.id, "approve");
  return listing;
}

function expectDisabled(fn: () => unknown) {
  assert.throws(fn, (err: unknown) =>
    err instanceof DomainError && err.code === "MODULE_DISABLED" &&
    err.httpStatus === 503);
}

describe("earning kill switch (Wave 22)", () => {
  it("orders off: new orders blocked, refund/cancel of existing orders still work", () => {
    const svc = harness();
    const listing = published(svc);
    const order = svc.createOrder("buyer-1",
      { listingId: listing.id, idempotencyKey: "k-1" } as never);
    svc.confirmPayment(order.id, {
      providerRef: "pay-1", amountMinor: order.totalMinor,
      currency: order.currency,
    });
    svc.killSwitch.set("orders", false, { by: "ops-1", reason: "gateway incident" });
    expectDisabled(() => svc.createOrder("buyer-2",
      { listingId: listing.id, idempotencyKey: "k-2" } as never));
    // Money-unwinding rides module only: held funds are never stranded.
    const refunded = svc.refundOrder("seller-1", order.id,
      { amountMinor: order.totalMinor, reason: "incident refund",
        idempotencyKey: "refund-1" } as never);
    assert.ok(refunded.id);
    // Reads stay available.
    assert.equal(svc.listPublishedListings().total, 1);
    assert.ok(svc.balanceOf("seller-1", "BDT"));
  });

  it("listings/payouts/reviews flags gate only their surface", () => {
    const svc = harness();
    const listing = published(svc);
    svc.killSwitch.set("listings", false, { by: "ops-1", reason: "freeze" });
    expectDisabled(() => svc.createListing("seller-1", {
      title: "x", description: "y", category: "course",
      priceMinor: 1000, currency: "BDT",
    } as never));
    const order = svc.createOrder("buyer-1",
      { listingId: listing.id, idempotencyKey: "k-9" } as never);
    assert.ok(order.id, "orders still flow while listings are frozen");
    svc.killSwitch.set("payouts", false, { by: "ops-1", reason: "bank outage" });
    expectDisabled(() => svc.requestPayout("seller-1",
      { amountMinor: 5000, currency: "BDT", destinationRef: "bkash-***123" } as never));
    svc.killSwitch.set("reviews", false, { by: "ops-1", reason: "brigading" });
    expectDisabled(() => svc.createReview("buyer-1",
      { orderId: order.id, rating: 5, text: "great" } as never));
    assert.equal(svc.listReviews(listing.id).total, 0, "review reads stay up");
  });

  it("module off blocks payouts approval too; actor/reason enforced", () => {
    const svc = harness();
    assert.throws(
      () => svc.killSwitch.set("module", false, { by: "ops-1" }),
      (err: unknown) => err instanceof DomainError && err.code === "VALIDATION");
    svc.killSwitch.set("module", false, { by: "ops-1", reason: "incident" });
    expectDisabled(() => svc.approvePayout("admin-1", "payout-1"));
    expectDisabled(() => svc.createOrder("buyer-1",
      { listingId: "x", idempotencyKey: "k" } as never));
    assert.equal(svc.killSwitch.history[0].reason, "incident");
    svc.killSwitch.set("module", true, { by: "ops-1" });
    assert.ok(published(svc).id, "revive restores the surface");
  });

  it("migration 0002: additive history, platform classification, down drops only it", () => {
    const up = readFileSync(
      new URL("../migrations/0002_kill_switch_history.sql", import.meta.url), "utf8");
    const down = readFileSync(
      new URL("../migrations/0002_kill_switch_history.down.sql", import.meta.url), "utf8");
    assert.match(up, /CREATE TABLE earning_kill_switch_history/);
    assert.match(up, /'module','listings','orders','payouts','reviews'/);
    assert.doesNotMatch(up, /ALTER TABLE \w+ (ENABLE|FORCE) ROW LEVEL SECURITY/,
      "platform module: history gains RLS only module-wide (rls-coverage gate)");
    assert.doesNotMatch(up, /CREATE POLICY/);
    assert.match(down, /DROP TABLE IF EXISTS earning_kill_switch_history/);
  });
});

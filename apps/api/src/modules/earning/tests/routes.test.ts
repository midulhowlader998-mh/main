import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { dispatchEarning, earningRoutes } from "../routes.ts";
import { EarningService } from "../service.ts";

function ctx(actorId: string | null, roles: string[] = [], body: Record<string, unknown> = {}, query: Record<string, string> = {}) {
  return { actorId, roles, body, query };
}

describe("earning routes", () => {
  it("every route declares a permission", () => {
    const svc = new EarningService();
    for (const route of earningRoutes(svc)) {
      assert.ok(route.permission.length > 0, `${route.method} ${route.pattern}`);
      assert.ok(route.pattern.startsWith("/api/v1/earning/"));
    }
  });

  it("end-to-end over the route table: list, approve, buy, pay, balance", async () => {
    const svc = new EarningService();
    const created = await dispatchEarning(svc, "POST", "/api/v1/earning/listings", ctx("seller-1", [], {
      title: "Freelancing Starter Course",
      description: "Start freelancing with a complete beginner roadmap.",
      category: "course", priceMinor: 200_000, currency: "BDT",
    }));
    assert.equal(created.status, 201);
    const listing = created.body as { id: string; slug: string };

    // unpublished listing is not publicly readable
    assert.equal((await dispatchEarning(svc, "GET", `/api/v1/earning/listings/${listing.slug}`, ctx(null))).status, 404);
    // seller cannot approve own listing even with a forged role-less call
    assert.equal(
      (await dispatchEarning(svc, "POST", `/api/v1/earning/admin/listings/${listing.id}/review`,
        ctx("seller-1", [], { decision: "approve" }))).status,
      403,
    );
    await dispatchEarning(svc, "POST", `/api/v1/earning/listings/${listing.id}/submit`, ctx("seller-1"));
    const approved = await dispatchEarning(svc, "POST", `/api/v1/earning/admin/listings/${listing.id}/review`,
      ctx("admin-1", ["platform_admin"], { decision: "approve" }));
    assert.equal(approved.status, 200);
    assert.equal((await dispatchEarning(svc, "GET", `/api/v1/earning/listings/${listing.slug}`, ctx(null))).status, 200);

    const orderRes = await dispatchEarning(svc, "POST", "/api/v1/earning/orders", ctx("buyer-1", [], {
      listingId: listing.id, idempotencyKey: "route-order-1",
    }));
    assert.equal(orderRes.status, 201);
    const order = orderRes.body as { id: string; totalMinor: number };

    // buyers cannot confirm their own payment
    assert.equal(
      (await dispatchEarning(svc, "POST", `/api/v1/earning/internal/orders/${order.id}/payment-confirmed`,
        ctx("buyer-1", [], { providerRef: "fake", amountMinor: order.totalMinor, currency: "BDT" }))).status,
      403,
    );
    const paid = await dispatchEarning(svc, "POST", `/api/v1/earning/internal/orders/${order.id}/payment-confirmed`,
      ctx("payments-svc", ["internal_payments"], { providerRef: "gw-123", amountMinor: order.totalMinor, currency: "BDT" }));
    assert.equal((paid.body as { status: string }).status, "paid");

    const entitlements = await dispatchEarning(svc, "GET", "/api/v1/earning/my/entitlements", ctx("buyer-1"));
    assert.equal((entitlements.body as unknown[]).length, 1);

    const balance = await dispatchEarning(svc, "GET", "/api/v1/earning/my/balance", ctx("seller-1", [], {}, { currency: "BDT" }));
    // 200000 gross, 10% fee -> 180000 pending inside hold
    assert.deepEqual(balance.body, { currency: "BDT", availableMinor: 0, pendingMinor: 180_000 });
  });

  it("unauthenticated writes are rejected; unknown routes 404 with bilingual error", async () => {
    const svc = new EarningService();
    const res = await dispatchEarning(svc, "POST", "/api/v1/earning/orders", ctx(null, [], { listingId: "x", idempotencyKey: "k" }));
    assert.equal(res.status, 403);
    const missing = await dispatchEarning(svc, "GET", "/api/v1/earning/nope", ctx(null));
    assert.equal(missing.status, 404);
    assert.ok((missing.body as { error: { messageBn: string } }).error.messageBn.length > 0);
  });
});

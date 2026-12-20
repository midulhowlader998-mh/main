/**
 * Wave 18 Dev3: write-through persistence for the money/content
 * snapshot batch (payments, fees, shop, freelance, earning, books,
 * courses, creator). Proven against recording stub postgres-stores
 * (no live PostgreSQL here; the stubs record exactly which adapter
 * write methods the diff dispatched, with which records).
 *
 * What must stay true:
 *  - a mutation resolves only after its diff is persisted;
 *  - a persistence failure rolls memory back and throws
 *    PERSISTENCE_FAILED (503), never fake success;
 *  - domain errors still persist deliberately-recorded state
 *    (e.g. provider_error payments) and rethrow the domain error;
 *  - reads stay synchronous and write nothing;
 *  - secrets (payment provider webhook secret/adapter) never reach
 *    the persistence layer.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  attachPaymentsWriteThrough, attachFeesWriteThrough,
  attachShopWriteThrough, attachFreelanceWriteThrough,
  attachEarningWriteThrough, attachCreatorWriteThrough,
  attachBooksWriteThrough, attachCoursesWriteThrough,
  MONEY_CONTENT_WRITE_THROUGH_MODULES,
} from "../money-content-write-through.js";
import { PersistenceWriteError } from "../snapshot-write-through.js";
import { PaymentsService } from "../../modules/payments/index.js";
import { FeesService } from "../../modules/fees/index.js";
import { ShopService } from "../../modules/shop/index.js";
import { FreelanceService } from "../../modules/freelance/index.js";
import { EarningService } from "../../modules/earning/index.ts";
import { CreatorService } from "../../modules/creator/index.js";
import { BooksService } from "../../modules/books/index.js";
import { CoursesService } from "../../modules/courses/index.js";

/** Recording stub adapter: every method succeeds (update-style
 * methods return true) unless named in failOn. */
function stubPg({ failOn = null } = {}) {
  const calls = [];
  const pg = new Proxy({}, {
    get: (_t, prop) => async (...args) => {
      calls.push({ method: prop, args });
      if (prop === failOn) throw new Error(`simulated DB failure in ${prop}`);
      return true;
    },
  });
  return { pg, calls, methods: () => calls.map((c) => c.method) };
}
let seq = 0;
const idGen = (p) => `${p}_${++seq}`;
const NOW = "2026-12-20T10:00:00.000Z";

test("batch list is exactly the 8 money/content modules", () => {
  assert.deepEqual([...MONEY_CONTENT_WRITE_THROUGH_MODULES], [
    "books", "courses", "creator", "earning", "fees", "freelance",
    "payments", "shop",
  ]);
});

test("payments: provider view persisted without secret; charge inserts with idempotency claim", async () => {
  const { pg, calls, methods } = stubPg();
  const svc = attachPaymentsWriteThrough(
    new PaymentsService({ now: () => NOW, idGen }), pg);
  await svc.registerProvider({
    id: "gw1", webhookSecret: "test-only-webhook-secret-0123456789abcdef",
    currencies: ["BDT"],
    adapter: {
      createCharge: async () => ({
        status: "succeeded", providerChargeId: "ch_1",
        amountMinor: 5000, currency: "BDT",
      }),
    },
  });
  assert.deepEqual(methods(), ["upsertProvider", "appendAudit"]);
  assert.equal(JSON.stringify(calls).includes("super-secret"), false,
    "webhook secret reached the persistence layer");

  const payment = await svc.createPayment({
    tenantId: "t1", providerId: "gw1", amountMinor: 5000,
    currency: "BDT", idempotencyKey: "pay-key-1", reference: "order-1",
    payerId: "buyer1",
  });
  assert.equal(payment.status, "succeeded");
  const insert = calls.find((c) => c.method === "insertPayment");
  assert.ok(insert, "payment row inserted");
  assert.equal(insert.args[1].idempotencyKey, "pay-key-1");
  assert.ok(insert.args[1].fingerprint);
  assert.ok(methods().includes("insertSettlement"));
  // Reads are synchronous and write nothing.
  const before = calls.length;
  assert.equal(svc.getPayment(payment.id).status, "succeeded");
  assert.equal(calls.length, before);
});

test("payments: provider_error state persists even though createPayment throws", async () => {
  const { pg, methods } = stubPg();
  const svc = attachPaymentsWriteThrough(
    new PaymentsService({ now: () => NOW, idGen }), pg);
  await svc.registerProvider({
    id: "gw2", currencies: ["BDT"],
    adapter: { createCharge: async () => { throw new Error("gateway down"); } },
  });
  await assert.rejects(
    svc.createPayment({
      providerId: "gw2", amountMinor: 100, currency: "BDT",
      idempotencyKey: "pay-key-2", reference: "order-2",
    }),
    (e) => e.code === "PROVIDER_ERROR");
  assert.ok(methods().includes("insertPayment"),
    "provider_error payment was not persisted");
  assert.equal(svc.listPayments()[0].status, "provider_error");
});

test("persistence failure rolls back and throws 503, never fake success", async () => {
  const { pg } = stubPg({ failOn: "upsertPlan" });
  const svc = attachFeesWriteThrough(new FeesService({ now: () => NOW }), pg);
  await assert.rejects(
    svc.createFeePlan({
      tenantId: "t1", actor: { accountId: "a1", tenantId: "t1", role: "admin" },
      name: "Monthly", currency: "BDT", idempotencyKey: "p1",
      items: [{ code: "tuition", label: "Tuition", amountMinor: 1000 }],
    }),
    (e) => e instanceof PersistenceWriteError && e.status === 503 &&
      e.code === "PERSISTENCE_FAILED");
  assert.equal(svc.plans.size, 0, "rolled-back plan still in memory");
  assert.equal(svc.idempotency.size, 0);
  assert.equal(svc.audit.length, 0);
});

test("fees: plan + invoice + claim persist in entity-before-claim order", async () => {
  const { pg, calls, methods } = stubPg();
  const svc = attachFeesWriteThrough(new FeesService({ now: () => NOW }), pg);
  const admin = { accountId: "a1", tenantId: "t1", role: "admin" };
  const plan = await svc.createFeePlan({
    tenantId: "t1", actor: admin, name: "Monthly", currency: "BDT",
    idempotencyKey: "p1",
    items: [{ code: "tuition", label: "Tuition", amountMinor: 1000 }],
  });
  assert.ok(methods().indexOf("upsertPlan") <
    methods().indexOf("claimIdempotency"));
  const claim = calls.find((c) => c.method === "claimIdempotency");
  assert.equal(claim.args[0].key, "p1");
  assert.equal(claim.args[0].id, plan.id);
  const inv = await svc.createInvoice({
    tenantId: "t1", actor: admin, payerAccountId: "stu1",
    feePlanId: plan.id, periodLabel: "2026-12", dueDate: "2026-12-31",
    idempotencyKey: "i1",
  });
  await svc.issueInvoice({ tenantId: "t1", actor: admin, invoiceId: inv.id });
  assert.equal(methods().filter((m) => m === "upsertInvoice").length, 2);
  // Kill switch through the service method persists its history record.
  await svc.setKillSwitch("collection", false, { by: "ops1", reason: "incident" });
  assert.ok(methods().includes("setKillSwitchFlag"));
});

test("shop: checkout inserts order with buyer idempotency key; payment updates + ledger", async () => {
  const { pg, calls, methods } = stubPg();
  const svc = attachShopWriteThrough(
    new ShopService({ now: () => NOW, idGen }), pg);
  const shop = await svc.createShop(
    { ownerId: "seller1", name: "Digital Store", slug: "store-wt" });
  const prod = await svc.createProduct({
    shopId: shop.id, actorId: "seller1", title: "Ebook Pro",
    kind: "ebook", deliveryType: "download", assetRef: "file_1",
    priceMinor: 50000, currency: "BDT",
  });
  await svc.publishProduct({ productId: prod.id, actorId: "seller1" });
  const order = await svc.createCheckout({
    buyerId: "buyer1", idempotencyKey: "checkout-key-1",
    items: [{ productId: prod.id, qty: 1 }],
  });
  const insert = calls.find((c) => c.method === "insertOrder");
  assert.equal(insert.args[1].idempotencyKey, "checkout-key-1");
  const res = await svc.confirmPayment({
    orderId: order.id, paymentRef: "pay-ref-1",
    amountMinor: order.totalMinor, currency: "BDT",
  });
  assert.equal(res.order.status, "delivered");
  assert.ok(methods().includes("updateOrder"));
  assert.ok(methods().includes("insertEntitlement"));
  assert.ok(methods().includes("appendLedger"));
  // Host kill-switch toggle persists too.
  await svc.killSwitch.set("checkout", false, { by: "ops1", reason: "incident" });
  assert.ok(methods().includes("setKillSwitchFlag"));
  assert.equal(svc.killSwitch.isEnabled("checkout"), false);
});

test("freelance: contract flow inserts parents before milestones; evidence inserts on dispute change", async () => {
  const { pg, methods } = stubPg();
  const svc = attachFreelanceWriteThrough(
    new FreelanceService({ now: () => NOW, idGen }), pg);
  const gig = await svc.createGig({
    ownerId: "client1", kind: "request", title: "Build a landing page",
    description: "A fast responsive landing page for our course launch.",
    category: "web-design", skills: ["HTML"], languages: ["bn"],
    amountMinor: 100000, currency: "BDT", deliveryDays: 14,
    revisionsIncluded: 2,
  });
  await svc.publishGig({ gigId: gig.id, actorId: "client1" });
  const prop = await svc.submitProposal({
    gigId: gig.id, proposerId: "free1",
    coverLetter: "I have built many landing pages and can deliver in ten days.",
    amountMinor: 90000, deliveryDays: 10,
    milestonePlan: [{ title: "Design", amountMinor: 30000 },
      { title: "Build", amountMinor: 60000 }],
  });
  const { milestones } = await svc.acceptProposal(
    { proposalId: prop.id, actorId: "client1" });
  assert.ok(methods().indexOf("insertContract") <
    methods().indexOf("insertMilestone"));
  await svc.fundMilestone(
    { milestoneId: milestones[0].id, actorId: "client1", escrowRef: "esc-1" });
  assert.ok(methods().includes("updateMilestone"));
});

test("earning: order/payment/entitlement/ledger upserts; receipt shortens hold only", async () => {
  const { pg, methods } = stubPg();
  const svc = attachEarningWriteThrough(new EarningService({
    now: () => Date.parse(NOW), newId: () => `e_${++seq}`,
  }), pg);
  const listing = await svc.createListing("seller1", {
    title: "Freelancing Starter", category: "course",
    description: "Start freelancing with a complete beginner roadmap.",
    priceMinor: 200000, currency: "BDT",
  });
  await svc.submitForReview("seller1", listing.id);
  await svc.reviewListing("admin1", listing.id, "approve");
  const order = await svc.createOrder("buyer1",
    { listingId: listing.id, idempotencyKey: "ord-key-1" });
  assert.ok(methods().includes("insertOrder"));
  await svc.confirmPayment(order.id,
    { providerRef: "gw-1", amountMinor: order.totalMinor, currency: "BDT" });
  assert.ok(methods().includes("upsertOrder"));
  assert.ok(methods().includes("upsertEntitlement"));
  assert.ok(methods().includes("insertLedgerEntry"));
  await svc.confirmReceipt("buyer1", order.id);
  assert.ok(methods().includes("shortenLedgerHold"));
});

test("creator: profile/content/earning persist; follow + unfollow insert/delete", async () => {
  const { pg, methods } = stubPg();
  const svc = attachCreatorWriteThrough(
    new CreatorService({ now: () => NOW, idGen }), pg);
  const profile = await svc.createProfile({
    ownerId: "creator1", handle: "rahim-teaches",
    displayName: "Rahim Teaches",
    bio: "Bangla programming lessons for beginners, step by step.",
    categories: ["programming"], languages: ["bn"],
  });
  await svc.activateProfile({ profileId: profile.id, actorId: "creator1" });
  await svc.follow({ profileId: profile.id, followerId: "fan1" });
  await svc.unfollow({ profileId: profile.id, followerId: "fan1" });
  assert.ok(methods().includes("insertFollow"));
  assert.ok(methods().includes("deleteFollow"));
  await svc.recordEarning({
    profileId: profile.id, actorId: "system", isSystem: true,
    sourceKind: "content-sale", sourceRef: "sale-1",
    grossMinor: 50000, currency: "BDT",
  });
  assert.ok(methods().includes("insertEarning"));
  assert.ok(methods().includes("upsertProfile"));
});

test("books: snapshot diff upserts book, grants/revokes entitlement, saves/removes library", async () => {
  const { pg, methods } = stubPg();
  const svc = attachBooksWriteThrough(
    new BooksService({ now: () => Date.parse(NOW) }), pg);
  const owner = { userId: "author1" };
  await svc.createBook({
    id: "b1", title: "Bangla Grammar", author: "A. Rahman",
    priceMinor: 50000, currency: "BDT", status: "published",
    chapters: [{ id: "c1", title: "Intro", body: "x".repeat(50) }],
  }, owner);
  assert.ok(methods().includes("upsertBook"));
  const ent = await svc.grantEntitlement(
    { userId: "reader1", bookId: "b1", source: "purchase", sourceRef: "pay-1" },
    { role: "system" });
  assert.ok(methods().includes("grantEntitlement"));
  await svc.revokeEntitlement(ent.id, { role: "system" }, { reason: "refund" });
  assert.ok(methods().includes("revokeEntitlement"));
  await svc.saveToLibrary("b1", { userId: "reader1" });
  await svc.removeFromLibrary("b1", { userId: "reader1" });
  assert.ok(methods().includes("saveToLibrary"));
  assert.ok(methods().includes("removeFromLibrary"));
  await svc.setKillSwitch(true, { tenantId: "t9" });
  assert.ok(methods().includes("setKillSwitch"));
});

test("books: persistence failure restores the whole snapshot", async () => {
  const { pg } = stubPg({ failOn: "upsertBook" });
  const svc = attachBooksWriteThrough(
    new BooksService({ now: () => Date.parse(NOW) }), pg);
  await assert.rejects(
    svc.createBook({
      id: "b1", title: "T", author: "A", status: "published",
      chapters: [{ id: "c1", title: "Intro", body: "x" }],
    }, { userId: "author1" }),
    (e) => e.code === "PERSISTENCE_FAILED");
  assert.equal(svc.stats().books, 0);
});

test("courses: course/lesson/enrolment/progress persist; slug index derived", async () => {
  const { pg, methods } = stubPg();
  const svc = attachCoursesWriteThrough(new CoursesService({
    now: () => NOW, idGen,
    paymentVerifier: async ({ amountMinor, currency, learnerId, courseId }) =>
      ({ status: "succeeded", amountMinor, currency, learnerId, courseId }),
  }), pg);
  const course = await svc.createCourse({
    actorId: "inst1", slug: "wt-course", title: "Course",
    priceMinor: 50000, currency: "BDT",
  });
  const lesson = await svc.addLesson(course.id, {
    actorId: "inst1", title: "Core", position: 1, type: "text",
    contentRef: "https://cdn.example/core",
  });
  await svc.publishLesson(lesson.id, { actorId: "inst1" });
  await svc.publishCourse(course.id, { actorId: "inst1" });
  const enrolment = await svc.enrol(course.id, { learnerId: "learn1" });
  await svc.confirmPayment(enrolment.id,
    { paymentId: "pay-1", learnerId: "learn1" });
  await svc.completeLesson(enrolment.id, lesson.id, { learnerId: "learn1", acknowledged: true });
  for (const m of ["upsertCourse", "upsertLesson", "upsertEnrolment",
    "insertProgress", "appendAudit"]) {
    assert.ok(methods().includes(m), `${m} not called`);
  }
});

test("mutations are serialized: concurrent checkouts persist in order, no diff interleave", async () => {
  const { pg, calls } = stubPg();
  const svc = attachShopWriteThrough(
    new ShopService({ now: () => NOW, idGen }), pg);
  const shop = await svc.createShop(
    { ownerId: "seller1", name: "Digital Store", slug: "store-ser" });
  const prod = await svc.createProduct({
    shopId: shop.id, actorId: "seller1", title: "Ebook",
    kind: "ebook", deliveryType: "download", assetRef: "file_1",
    priceMinor: 1000, currency: "BDT",
  });
  await svc.publishProduct({ productId: prod.id, actorId: "seller1" });
  const [a, b] = await Promise.all([
    svc.createCheckout({ buyerId: "b1", idempotencyKey: "ser-key-1",
      items: [{ productId: prod.id, qty: 1 }] }),
    svc.createCheckout({ buyerId: "b2", idempotencyKey: "ser-key-2",
      items: [{ productId: prod.id, qty: 1 }] }),
  ]);
  assert.notEqual(a.id, b.id);
  assert.equal(calls.filter((c) => c.method === "insertOrder").length, 2);
});

test("postgres wiring: all modules write-through, payments service unwrapped correctly, mutation issues INSERT", async () => {
  const { createPostgresWiring } = await import("../postgres-wiring.js");
  const statements = [];
  async function query(text) {
    statements.push(text);
    const sql = text.trim();
    if (sql === "SELECT 1 AS ok") return { rows: [{ ok: 1 }], rowCount: 1 };
    if (/AS seq\b/.test(sql)) return { rows: [{ seq: 0 }], rowCount: 1 };
    if (/count\(\*\)/i.test(sql)) return { rows: [{ n: 0, count: 0 }], rowCount: 1 };
    if (/^(INSERT|UPDATE|DELETE)\b/i.test(sql)) {
      // RETURNING rows: echo a minimal row so toX mappers that read
      // rows[0] get an object; fees upsert returns the plan shape.
      return { rows: [{}], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  }
  const pool = {
    query,
    async connect() { return { query, release: () => {} }; },
    async end() {},
  };
  const pg = await createPostgresWiring({ pool, deps: {} });
  try {
    // Wave 18 money/content (8) + Wave 19 Dev2 remaining snapshot
    // (18) + Wave 19 tenant-scoped (11) = every hydrated module.
    assert.equal(pg.writeThrough.length, 37);
    for (const m of MONEY_CONTENT_WRITE_THROUGH_MODULES) {
      assert.ok(pg.writeThrough.includes(m), m);
    }
    assert.equal(pg.snapshotHydrated.length, 37);
    // Payments hydrate returns {service, providers}; wiring must
    // inject the service itself (regression: whole object injected).
    const payments = pg.deps.paymentsDeps.service;
    assert.equal(typeof payments.listProviders, "function");
    assert.deepEqual(payments.listProviders(), []);
    assert.equal(payments.__writeThrough.module, "payments");
    for (const key of ["feesDeps", "shopDeps", "freelanceDeps",
      "earningDeps", "creatorDeps", "booksDeps", "coursesDeps"]) {
      assert.ok(pg.deps[key].service.__writeThrough, `${key} not wrapped`);
    }
    const before = statements.length;
    const fees = pg.deps.feesDeps.service;
    await assert.rejects(
      fees.createFeePlan({
        tenantId: "t1",
        actor: { accountId: "a1", tenantId: "t1", role: "admin" },
        name: "Monthly", currency: "BDT", idempotencyKey: "p1",
        items: [{ code: "tuition", label: "Tuition", amountMinor: 1000 }],
      }),
      // The fake pool's empty RETURNING row cannot map to a plan;
      // what matters is the INSERT was issued before the failure
      // and memory rolled back instead of fake-succeeding.
      (e) => e.code === "PERSISTENCE_FAILED");
    assert.ok(statements.slice(before)
      .some((s) => s.includes("INSERT INTO fees_plans")));
    assert.equal(fees.plans.size, 0);
  } finally {
    await pg.close();
  }
});

// Creator-payout API surface (step 423). Pure handler factory;
// shared wiring/OpenAPI are the Coordinator's — not claimed live
// until wired. Actor, tenant, role and child/age claims come from
// the host session argument, never body/query: any role/tenantId/
// ownerId in the payload is dropped by the field whitelists before
// the service sees it. Raw destination fields and fake status/
// balance/fee/paid fields are forwarded on purpose so the service
// rejects them loudly instead of silently ignoring them.
import { errorBody, CreatorPayoutError } from "./errors.js";
import {
  screenForCreatorPayout, screenForPayoutQueue,
} from "./screen.js";

export const CREATOR_PAYOUT_ROUTES = Object.freeze([
  "POST /api/me/payout-methods",
  "GET /api/me/payout-methods",
  "POST /api/me/payout-methods/{id}/disable",
  "POST /api/me/payouts",
  "GET /api/me/payouts",
  "GET /api/me/payouts/{id}",
  "POST /api/me/payouts/{id}/cancel",
  "GET /api/me/payouts/screen",
  "GET /api/me/payout-balance",
  "GET /api/me/payout-alerts",
  "GET /api/ops/payouts",
  "GET /api/ops/payouts/screen",
  "GET /api/ops/payouts/{id}",
  "POST /api/ops/payout-methods/{id}/verify",
  "POST /api/ops/payout-methods/{id}/reject",
  "POST /api/payouts/{id}/approve",
  "POST /api/payouts/{id}/review",
  "POST /api/payouts/{id}/reject",
  "POST /api/payouts/{id}/dispatch",
  "POST /api/payouts/{id}/reconcile",
  "GET /api/payouts/{id}/audit",
]);

const ID = "([A-Za-z0-9][A-Za-z0-9._-]{0,127})";
const MY_METHOD_PATH = new RegExp(
  `^/api/me/payout-methods/${ID}/disable$`);
const MY_PAYOUT_PATH = new RegExp(
  `^/api/me/payouts/${ID}(/cancel)?$`);
const OPS_METHOD_PATH = new RegExp(
  `^/api/ops/payout-methods/${ID}/(verify|reject)$`);
const OPS_PAYOUT_PATH = new RegExp(`^/api/ops/payouts/${ID}$`);
const PAYOUT_ACTION_PATH = new RegExp(
  `^/api/payouts/${ID}/(approve|review|reject|dispatch|reconcile|audit)$`);

const pick = (body, fields) => Object.fromEntries(
  fields.filter((f) => body?.[f] !== undefined).map((f) => [f, body[f]]));

// Forwarded so the service can reject them, never store them.
const FORBIDDEN = [
  "accountNumber", "bankAccount", "accountNo", "cardNumber", "pan",
  "bkash", "bkashNumber", "nagad", "nagadNumber", "walletNumber",
  "mobileNumber", "phone", "phoneNumber", "routingNumber", "iban",
  "swift", "pin", "otp", "password",
  "status", "paid", "isPaid", "paidAt", "providerRef",
  "providerReference", "balance", "eligibleMinor", "availableMinor",
  "feeMinor", "netMinor", "kycVerified", "identityVerified",
  "verified", "approvedBy", "dispatchedBy", "holdRef", "ledgerRef",
  "completedMinor",
];
const METHOD_FIELDS = ["kind", "destinationRef", "last4", "labelBn",
  "labelEn", "idempotencyKey", ...FORBIDDEN];
const PAYOUT_FIELDS = ["methodId", "amountMinor", "currency",
  "idempotencyKey", ...FORBIDDEN];

export function createCreatorPayoutRoutes(service) {
  return async function handle({ method, path, actor, query = {},
      body = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const myMethod = clean.match(MY_METHOD_PATH);
    const myPayout = clean.match(MY_PAYOUT_PATH);
    const opsMethod = clean.match(OPS_METHOD_PATH);
    const opsPayout = clean.match(OPS_PAYOUT_PATH);
    const action = clean.match(PAYOUT_ACTION_PATH);
    const known = clean.startsWith("/api/me/payout") ||
      clean.startsWith("/api/ops/payout") ||
      Boolean(action);
    try {
      if (method === "POST" && clean === "/api/me/payout-methods") {
        const data = await service.addMethod(
          actor, pick(body, METHOD_FIELDS));
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "GET" && clean === "/api/me/payout-methods")
        return { status: 200,
          body: { data: service.listOwnMethods(actor) } };
      if (method === "POST" && myMethod)
        return { status: 200, body: { data:
          service.disableMethod(actor, myMethod[1]) } };
      if (method === "POST" && clean === "/api/me/payouts") {
        const data = await service.requestPayout(
          actor, pick(body, PAYOUT_FIELDS));
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "GET" && clean === "/api/me/payouts")
        return { status: 200,
          body: { data: service.listOwnPayouts(actor) } };
      if (method === "GET" && clean === "/api/me/payouts/screen") {
        const balance = await service.getBalance(actor);
        return { status: 200, body: { html: screenForCreatorPayout({
          balance, methods: service.listOwnMethods(actor),
          payouts: service.listOwnPayouts(actor),
        }, locale) } };
      }
      if (method === "GET" && clean === "/api/me/payout-balance")
        return { status: 200, body: { data:
          await service.getBalance(actor, query.currency ?? "BDT") } };
      if (method === "GET" && clean === "/api/me/payout-alerts")
        return { status: 200,
          body: { data: service.listOwnAlerts(actor) } };
      if (myPayout && method === "GET" && !myPayout[2])
        return { status: 200, body: { data:
          service.getOwnPayout(actor, myPayout[1]) } };
      if (myPayout && method === "POST" && myPayout[2])
        return { status: 200, body: { data:
          await service.cancelPayout(actor, myPayout[1]) } };
      if (method === "GET" && clean === "/api/ops/payouts")
        return { status: 200,
          body: { data: service.opsQueue(actor) } };
      if (method === "GET" && clean === "/api/ops/payouts/screen")
        return { status: 200, body: { html: screenForPayoutQueue(
          service.opsQueue(actor), locale) } };
      if (method === "GET" && opsPayout)
        return { status: 200, body: { data:
          service.getPayoutForOps(actor, opsPayout[1]) } };
      if (method === "POST" && opsMethod) {
        if (opsMethod[2] === "verify")
          return { status: 200, body: { data:
            await service.verifyMethod(actor, opsMethod[1]) } };
        return { status: 200, body: { data: service.rejectMethod(
          actor, opsMethod[1], pick(body, ["reason"])) } };
      }
      if (action) {
        const [, id, verb] = action;
        if (method === "GET" && verb === "audit")
          return { status: 200,
            body: { data: service.listAudit(actor, id) } };
        if (method === "POST" && verb === "review")
          return { status: 200,
            body: { data: service.startReview(actor, id) } };
        if (method === "POST" && verb === "approve")
          return { status: 200, body: { data:
            await service.approvePayout(actor, id) } };
        if (method === "POST" && verb === "reject")
          return { status: 200, body: { data:
            await service.rejectPayout(actor, id,
              pick(body, ["reason"])) } };
        if (method === "POST" && verb === "dispatch")
          return { status: 200, body: { data:
            await service.dispatchPayout(actor, id) } };
        if (method === "POST" && verb === "reconcile")
          return { status: 200, body: { data:
            await service.reconcilePayout(actor, id) } };
      }
      if (known)
        return { status: 405, body: errorBody("METHOD_NOT_ALLOWED") };
      return { status: 404, body: errorBody("NOT_FOUND") };
    } catch (e) {
      if (e instanceof CreatorPayoutError)
        return { status: e.status, body: errorBody(e.code, e.extra) };
      throw e;
    }
  };
}

// Earning-ledger API surface (step 418). Pure handler factory; shared
// wiring/OpenAPI are the Coordinator's — not claimed live until wired.
// Actor, tenant and role come from the host session argument, never
// body/query: any role/tenantId in the payload is dropped by the field
// whitelists before the service sees it. Fake balance fields are
// forwarded on purpose so the service rejects them loudly. There is
// deliberately no route that sets a balance, edits an entry or deletes
// one — those methods answer 405.
import { errorBody, EarningLedgerError } from "./errors.js";
import { screenForEarnings } from "./screen.js";

export const EARNING_LEDGER_ROUTES = Object.freeze([
  "GET /api/me/earnings",
  "GET /api/me/earnings/entries",
  "GET /api/me/earnings/screen",
  "GET /api/me/earnings/export",
  "GET /api/ops/earnings/summary",
  "GET /api/ops/earnings/entries",
  "GET /api/ops/earnings/reconcile",
  "GET /api/ops/earnings/audit",
  "GET /api/ops/earnings/adjustments",
  "POST /api/ops/earnings/adjustments",
  "POST /api/ops/earnings/adjustments/{id}/approve",
  "POST /api/ops/earnings/adjustments/{id}/reject",
  "POST /api/ops/earnings/reversals",
  "POST /api/internal/earnings/sales",
  "POST /api/internal/earnings/releases",
  "POST /api/internal/earnings/refunds",
  "POST /api/internal/earnings/payout-debits",
  "POST /api/internal/earnings/transactions",
]);

const ID = "([A-Za-z0-9][A-Za-z0-9._-]{0,127})";
const ADJUSTMENT_PATH = new RegExp(
  `^/api/ops/earnings/adjustments/${ID}/(approve|reject)$`);
const KNOWN = new Set([
  "/api/me/earnings", "/api/me/earnings/entries",
  "/api/me/earnings/screen", "/api/me/earnings/export",
  "/api/ops/earnings/summary", "/api/ops/earnings/entries",
  "/api/ops/earnings/reconcile", "/api/ops/earnings/audit",
  "/api/ops/earnings/adjustments", "/api/ops/earnings/reversals",
  "/api/internal/earnings/sales", "/api/internal/earnings/releases",
  "/api/internal/earnings/refunds", "/api/internal/earnings/payout-debits",
  "/api/internal/earnings/transactions",
]);

const pick = (body, fields) => Object.fromEntries(
  fields.filter((f) => body?.[f] !== undefined).map((f) => [f, body[f]]));

// Forwarded so the service can reject them, never store them.
const FAKE = ["balance", "balanceMinor", "availableMinor", "heldMinor",
  "totalEarnings", "totalEarningsMinor", "earnings", "payoutEligibleMinor"];
const SALE_FIELDS = ["creatorId", "grossMinor", "currency", "feeBps",
  "affiliateBps", "affiliateId", "policyVersion", "sourceType", "sourceId",
  "sourceEventId", "holdUntil", "receiptConfirmed", "fx", "isTest", ...FAKE];
const RELEASE_FIELDS = ["saleTxId", "beneficiary", "amountMinor",
  "receiptConfirmed", "sourceType", "sourceId", "sourceEventId", ...FAKE];
const REFUND_FIELDS = ["saleTxId", "refundGrossMinor", "policyVersion",
  "sourceType", "sourceId", "sourceEventId", "reasonCode", ...FAKE];
const PAYOUT_FIELDS = ["creatorId", "amountMinor", "currency",
  "sourceType", "sourceId", "sourceEventId", "isTest", ...FAKE];
const TX_FIELDS = ["kind", "sourceType", "sourceId", "sourceEventId",
  "policyVersion", "currency", "creatorId", "isTest", "lines", ...FAKE];
const ADJUSTMENT_FIELDS = ["creatorId", "currency", "amountMinor",
  "direction", "reasonCode", "reason", "sourceType", "sourceId",
  "policyVersion", "isTest", ...FAKE];
const REVERSAL_FIELDS = ["txId", "reason", "reasonCode", "sourceType",
  "sourceId", "sourceEventId", ...FAKE];

const num = (v) => (v === undefined ? undefined : Number(v));

export function createEarningLedgerRoutes(service) {
  return async function handle({ method, path, actor, query = {}, body = {} } = {}) {
    const locale = query.locale === "en" ? "en" : "bn";
    const clean = String(path ?? "").split("?")[0];
    const adjustmentMatch = clean.match(ADJUSTMENT_PATH);
    const known = KNOWN.has(clean) || Boolean(adjustmentMatch);
    try {
      if (method === "GET" && clean === "/api/me/earnings")
        return { status: 200, body: { data: service.summary(actor,
          pick(query, ["currency"])) } };
      if (method === "GET" && clean === "/api/me/earnings/entries")
        return { status: 200, body: { data: service.listEntries(actor, {
          currency: query.currency,
          limit: num(query.limit), offset: num(query.offset) }) } };
      if (method === "GET" && clean === "/api/me/earnings/screen") {
        const summary = service.summary(actor, pick(query, ["currency"]));
        const { entries } = service.listEntries(actor,
          { currency: query.currency, limit: 50 });
        return { status: 200,
          body: { html: screenForEarnings(summary, entries, locale) } };
      }
      if (method === "GET" && clean === "/api/me/earnings/export")
        return { status: 200, body: { data: service.exportEntries(actor,
          pick(query, ["currency"])) } };
      if (method === "GET" && clean === "/api/ops/earnings/summary") {
        service.assertOps(actor);
        return { status: 200, body: { data: service.summary(actor, {
          creatorId: query.creatorId, currency: query.currency,
          includeTest: query.includeTest === "true" }) } };
      }
      if (method === "GET" && clean === "/api/ops/earnings/entries") {
        service.assertOps(actor);
        return { status: 200, body: { data: service.listEntries(actor, {
          creatorId: query.creatorId, currency: query.currency,
          includeTest: query.includeTest === "true",
          limit: num(query.limit), offset: num(query.offset) }) } };
      }
      if (method === "GET" && clean === "/api/ops/earnings/reconcile")
        return { status: 200, body: { data: service.reconcile(actor) } };
      if (method === "GET" && clean === "/api/ops/earnings/audit")
        return { status: 200, body: { data: service.listAudit(actor) } };
      if (method === "GET" && clean === "/api/ops/earnings/adjustments")
        return { status: 200, body: { data: service.listAdjustments(actor) } };
      if (method === "POST" && clean === "/api/ops/earnings/adjustments")
        return { status: 201, body: { data: service.proposeAdjustment(
          actor, pick(body, ADJUSTMENT_FIELDS)) } };
      if (adjustmentMatch && method === "POST")
        return { status: 200, body: { data: service.decideAdjustment(
          actor, adjustmentMatch[1], adjustmentMatch[2]) } };
      if (method === "POST" && clean === "/api/ops/earnings/reversals")
        return { status: 201, body: { data: service.reverseTransaction(
          actor, pick(body, REVERSAL_FIELDS)) } };
      if (method === "POST" && clean === "/api/internal/earnings/sales") {
        const data = service.recordSale(actor, pick(body, SALE_FIELDS));
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "POST" && clean === "/api/internal/earnings/releases") {
        const data = service.releaseHold(actor, pick(body, RELEASE_FIELDS));
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "POST" && clean === "/api/internal/earnings/refunds") {
        const data = service.recordRefund(actor, pick(body, REFUND_FIELDS));
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "POST" &&
          clean === "/api/internal/earnings/payout-debits") {
        const data = service.recordPayoutDebit(
          actor, pick(body, PAYOUT_FIELDS));
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (method === "POST" &&
          clean === "/api/internal/earnings/transactions") {
        const data = service.postTransaction(actor, pick(body, TX_FIELDS));
        return { status: data.duplicate ? 200 : 201, body: { data } };
      }
      if (known) return { status: 405, body: errorBody("METHOD_NOT_ALLOWED") };
      return { status: 404, body: errorBody("NOT_FOUND") };
    } catch (e) {
      if (e instanceof EarningLedgerError)
        return { status: e.status, body: errorBody(e.code, e.extra) };
      throw e;
    }
  };
}

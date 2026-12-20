/**
 * fees core-route OpenAPI schema overrides (9 operations).
 * Split out of the former single openapi-overrides.js in Wave 28
 * (auto-push per-file limit); provenance/honesty rules are in the
 * aggregator header, ../openapi-overrides.js. Merged there with
 * duplicate-key detection — a key naming a route that no longer
 * exists still fails generation loudly (SPEC_DRIFT).
 */
import {
  amountMinorField,
  currencyField,
  dateTime,
  err,
  int,
  jsonBody,
  nullableDateTime,
  nullableStr,
  obj,
  ok,
  queryParam,
  str,
} from "./helpers.js";


// ---- fees invoice / collection --------------------------------------------

const feeItem = obj(["code", "label", "amountMinor", "kind"], {
  code: str({ maxLength: 64 }),
  label: str({ maxLength: 200 }),
  amountMinor: amountMinorField(),
  kind: { type: "string", enum: ["fee", "late_fee"] },
});
const feeItemInput = {
  type: "object",
  required: ["code", "label", "amountMinor"],
  properties: {
    code: str({ minLength: 1, maxLength: 64, description: "Trimmed, <= 64 chars; unique within the invoice/plan." }),
    label: str({ minLength: 1, maxLength: 200, description: "Trimmed, <= 200 chars." }),
    amountMinor: amountMinorField(),
  },
  description: "A client-sent kind is ignored; created items are always kind \"fee\".",
};

const feesInvoice = obj(
  ["id", "tenantId", "payerAccountId", "feePlanId", "periodLabel", "currency",
   "items", "totalMinor", "waiverMinor", "status", "invoiceNumber",
   "dueDate", "issuedAt", "voidReason", "createdBy", "createdAt",
   "updatedAt", "settledMinor", "pendingMinor", "payableMinor",
   "outstandingMinor", "effectiveStatus", "isOverdue", "settlementBasis"],
  {
    id: str(), tenantId: str(), payerAccountId: str(),
    feePlanId: nullableStr(),
    periodLabel: str({ maxLength: 64 }),
    currency: currencyField,
    items: { type: "array", items: feeItem },
    totalMinor: int({ minimum: 0 }),
    waiverMinor: int({ minimum: 0 }),
    status: {
      type: "string",
      enum: ["draft", "issued", "partially_paid", "paid", "void", "waived"],
      description:
        "Derived from settled collections only: pending money never " +
        "pays an invoice, and a fully waived invoice is \"waived\", " +
        "never \"paid\". (\"overdue\" appears only in effectiveStatus.)",
    },
    invoiceNumber: nullableStr({
      pattern: "^FEE-[0-9]{6}$",
      description: "Assigned at issue; null while draft.",
    }),
    dueDate: str({ format: "date" }),
    issuedAt: nullableDateTime(),
    voidReason: nullableStr(),
    createdBy: str(),
    createdAt: dateTime(), updatedAt: dateTime(),
    settledMinor: int({ minimum: 0 }),
    pendingMinor: int({ minimum: 0, description: "Pending-verification + quarantined collections; not collected money." }),
    payableMinor: int({ minimum: 0 }),
    outstandingMinor: int({ minimum: 0 }),
    effectiveStatus: {
      type: "string",
      enum: ["draft", "issued", "partially_paid", "paid", "overdue", "void", "waived"],
    },
    isOverdue: { type: "boolean" },
    settlementBasis: {
      type: ["string", "null"],
      enum: ["payment", "payment_and_waiver", "waiver", null],
    },
    duplicate: {
      const: true,
      description: "Present only on an idempotent replay (the current invoice view).",
    },
  },
);

const feesCollection = obj(
  ["id", "tenantId", "invoiceId", "amountMinor", "currency", "method",
   "reference", "status", "recordedBy", "verifiedBy", "verifiedAt",
   "receiptNumber", "gatewayRef", "mismatch", "lastError", "rejectReason",
   "reversal", "createdAt", "updatedAt"],
  {
    id: str(), tenantId: str(), invoiceId: str(),
    amountMinor: amountMinorField(),
    currency: currencyField,
    method: {
      type: "string",
      enum: ["cash", "bank_transfer", "mobile_banking_manual", "gateway"],
    },
    reference: str({ maxLength: 128 }),
    status: {
      type: "string",
      enum: ["pending_verification", "settled", "rejected", "failed",
        "quarantined", "reversed"],
      description:
        "Manual collections settle only when a different staff member " +
        "verifies them (four-eyes); gateway collections only on an " +
        "exact amount+currency proof echo.",
    },
    recordedBy: str(),
    verifiedBy: nullableStr(),
    verifiedAt: nullableDateTime(),
    receiptNumber: nullableStr({
      pattern: "^RCPT-[0-9]{6}$",
      description: "Assigned on settlement; null until settled.",
    }),
    gatewayRef: nullableStr(),
    mismatch: {
      anyOf: [
        obj(["expectedAmountMinor", "expectedCurrency", "gotAmountMinor", "gotCurrency"], {
          expectedAmountMinor: int({ minimum: 0 }),
          expectedCurrency: str(),
          gotAmountMinor: { type: ["integer", "null"] },
          gotCurrency: nullableStr(),
        }),
        { type: "null" },
      ],
    },
    lastError: nullableStr(),
    rejectReason: nullableStr(),
    reversal: {
      anyOf: [
        obj(["reason", "proofRef", "by", "at"], {
          reason: str(), proofRef: str(), by: str(), at: dateTime(),
        }),
        { type: "null" },
      ],
    },
    createdAt: dateTime(), updatedAt: dateTime(),
  },
);

const feesCollectionWithInvoice = {
  ...feesCollection,
  required: [...feesCollection.required, "invoice"],
  properties: {
    ...feesCollection.properties,
    invoice: feesInvoice,
    duplicate: {
      const: true,
      description: "Present only on an idempotent replay of the original collection.",
    },
  },
};

const feesIdemKeyField = str({
  maxLength: 128,
  description:
    "Idempotency key: non-blank after trimming, <= 128 chars (no " +
    "minimum length in this module). Send it in the Idempotency-Key " +
    "header or this body field (header wins); one of the two is " +
    "required. Same key + same payload replays with duplicate: true; " +
    "same key + different payload is 409 IDEMPOTENCY_CONFLICT.",
});
const feesIdemHeaderParam = {
  name: "Idempotency-Key", in: "header", required: false,
  description:
    "Alternative to the body's idempotencyKey (header wins). One of " +
    "the two is required; non-blank, <= 128 chars.",
  schema: { type: "string", maxLength: 128 },
};

export const FEES_OVERRIDES = Object.freeze({
  // ---- fees invoice / collection (Wave 23) --------------------------------
  "POST /api/v1/fees/invoices": {
    summary: "Create a draft fee invoice (from a plan, or explicit items)",
    parameters: [feesIdemHeaderParam],
    requestBody: jsonBody({
      type: "object",
      required: ["payerAccountId", "periodLabel", "dueDate"],
      properties: {
        payerAccountId: str({
          minLength: 1, maxLength: 128,
          description: "The payer the invoice is for (a target, never the caller). Trimmed, <= 128 chars.",
        }),
        feePlanId: nullableStr({
          description:
            "When a non-empty string, items and currency come from " +
            "this active fee plan and body items/currency are ignored. " +
            "Absent, null or \"\" means explicit items + currency are required.",
        }),
        items: {
          type: "array", minItems: 1, maxItems: 50, items: feeItemInput,
          description: "Fee heads, required without a feePlanId; codes unique within the invoice.",
        },
        currency: currencyField,
        periodLabel: str({ minLength: 1, maxLength: 64, description: "Trimmed, <= 64 chars, e.g. a month/term label." }),
        dueDate: str({
          format: "date", pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}$",
          description: "A real YYYY-MM-DD date.",
        }),
        idempotencyKey: feesIdemKeyField,
      },
    }, "Status-like body fields (status, paid, settledMinor, …) are " +
       "not forwarded by the handler and have no effect: status is " +
       "always server-derived."),
    responses: {
      "201": ok(
        "Draft invoice (no invoice number until issued). An " +
        "idempotent replay returns the current view with duplicate: true.",
        feesInvoice),
      "400": err("400 INVALID_INPUT (payer/period/dueDate/items/idempotency key), INVALID_AMOUNT, INVALID_CURRENCY or AMOUNT_OVERFLOW (item total beyond the safe-integer range)."),
      "403": err("403 FORBIDDEN — staff role required (owner/admin/accountant)."),
      "404": err("404 NOT_FOUND — fee plan not found in this tenant."),
      "409": err("409 IDEMPOTENCY_CONFLICT — key already used with a different invoice payload."),
      "422": err("422 PLAN_INACTIVE — the fee plan is deactivated."),
      "503": err("503 MODULE_DISABLED — fees invoicing kill-switch is off."),
    },
  },

  "POST /api/v1/fees/invoices/generate": {
    summary: "Bulk-generate issued invoices for a plan + period (skips existing)",
    requestBody: jsonBody({
      type: "object",
      required: ["feePlanId", "periodLabel", "dueDate", "payerAccountIds"],
      properties: {
        feePlanId: str({ description: "Active fee plan in this tenant." }),
        periodLabel: str({ minLength: 1, maxLength: 64, description: "Trimmed, <= 64 chars." }),
        dueDate: str({
          format: "date", pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}$",
          description: "A real YYYY-MM-DD date.",
        }),
        payerAccountIds: {
          type: "array", minItems: 1, maxItems: 1000,
          items: str({ minLength: 1, maxLength: 128, description: "Trimmed, <= 128 chars." }),
          description: "1-1000 payers; duplicates are deduplicated after trimming.",
        },
      },
    }, "No idempotency key is read: re-running skips payers who " +
       "already have a live invoice for this plan+period."),
    responses: {
      "201": ok(
        "Created invoices are issued immediately (invoice numbers " +
        "assigned); skipped payers already had one.",
        obj(["created", "skipped"], {
          created: { type: "array", items: feesInvoice },
          skipped: {
            type: "array",
            items: obj(["payerAccountId", "invoiceId", "reason"], {
              payerAccountId: str(),
              invoiceId: str(),
              reason: { const: "already_exists" },
            }),
          },
        })),
      "400": err("400 INVALID_INPUT — period/dueDate/payer list bounds."),
      "403": err("403 FORBIDDEN — staff role required (owner/admin/accountant)."),
      "404": err("404 NOT_FOUND — fee plan not found in this tenant."),
      "422": err("422 PLAN_INACTIVE — the fee plan is deactivated."),
      "503": err("503 MODULE_DISABLED — fees invoicing kill-switch is off."),
    },
  },

  "GET /api/v1/fees/invoices": {
    summary: "List fee invoices (staff see the tenant's; a payer only their own)",
    parameters: [
      queryParam("payerAccountId", { type: "string" },
        "Optional payer filter (exact match)."),
      queryParam("effectiveStatus", {
        type: "string",
        enum: ["draft", "issued", "partially_paid", "paid", "overdue", "void", "waived"],
      }, "Optional effective-status filter; any other value is 400 INVALID_INPUT."),
    ],
    responses: {
      "200": ok("Invoices in creation order, unpaginated.", obj(["invoices"], {
        invoices: { type: "array", items: feesInvoice },
      })),
      "400": err("400 INVALID_INPUT — unknown effectiveStatus."),
    },
  },

  "GET /api/v1/fees/invoices/:id": {
    summary: "Get one fee invoice (staff, or the payer themselves)",
    responses: {
      "200": ok("The invoice view with derived amounts/status.", feesInvoice),
      "404": err("404 NOT_FOUND — unknown, other-tenant, or another payer's invoice (indistinguishable)."),
    },
  },

  "POST /api/v1/fees/invoices/:id/issue": {
    summary: "Issue a draft invoice (assigns its FEE- number)",
    requestBody: jsonBody({ type: "object", properties: {} },
      "No body fields are read."),
    responses: {
      "200": ok("Issued invoice with invoiceNumber and issuedAt set.", feesInvoice),
      "403": err("403 FORBIDDEN — staff role required (owner/admin/accountant)."),
      "404": err("404 NOT_FOUND — unknown or other-tenant invoice."),
      "422": err("422 INVALID_STATE — only a draft invoice can be issued."),
      "503": err("503 MODULE_DISABLED — fees invoicing kill-switch is off."),
    },
  },

  "POST /api/v1/fees/invoices/:id/collections": {
    summary: "Record a collection against an invoice (settles only on proof)",
    parameters: [feesIdemHeaderParam],
    requestBody: jsonBody({
      type: "object",
      required: ["method", "amountMinor", "reference"],
      properties: {
        method: {
          type: "string",
          enum: ["cash", "bank_transfer", "mobile_banking_manual", "gateway"],
          description:
            "Manual methods record as pending_verification until a " +
            "different staff member verifies them; \"gateway\" settles " +
            "only through the configured payment verifier's exact " +
            "amount+currency echo.",
        },
        amountMinor: amountMinorField(
          "Positive safe integer in minor units; must not exceed " +
          "outstanding minus pending collections (no overpayment/credit)."),
        reference: str({
          minLength: 1, maxLength: 128,
          description: "Receipt/transaction reference. Trimmed, <= 128 chars.",
        }),
        idempotencyKey: feesIdemKeyField,
      },
    }, "Currency comes from the invoice. Status-like body fields are " +
       "not forwarded and have no effect. Retrying an unsettled " +
       "gateway collection with the same key re-checks proof on the " +
       "same record instead of creating a second one."),
    responses: {
      "201": ok(
        "Collection with the invoice view. A manual collection is " +
        "pending_verification and the invoice is not paid by it; a " +
        "gateway collection is settled/quarantined/failed/pending " +
        "exactly as the proof stands.",
        feesCollectionWithInvoice),
      "400": err("400 INVALID_INPUT (method/reference/idempotency key) or INVALID_AMOUNT."),
      "403": err("403 FORBIDDEN — staff role required (owner/admin/accountant)."),
      "404": err("404 NOT_FOUND — unknown or other-tenant invoice."),
      "409": err("409 OVERPAYMENT (exceeds outstanding minus pending) or IDEMPOTENCY_CONFLICT."),
      "422": err("422 INVALID_STATE — collections need an issued/partially_paid invoice."),
      "502": err("502 PROVIDER_ERROR — gateway verification threw; the collection stays pending_verification."),
      "503": err("503 PROVIDER_NOT_CONFIGURED (gateway method with no verifier configured; nothing was collected) or MODULE_DISABLED."),
    },
  },

  "GET /api/v1/fees/collections/:id": {
    summary: "Get one collection (staff, or the invoice's payer)",
    responses: {
      "200": ok("The collection record.", feesCollection),
      "404": err("404 NOT_FOUND — unknown, other-tenant, or another payer's collection (indistinguishable)."),
    },
  },

  "POST /api/v1/fees/collections/:id/verify": {
    summary: "Verify a manual collection (four-eyes: not the recorder)",
    requestBody: jsonBody({ type: "object", properties: {} },
      "No body fields are read."),
    responses: {
      "200": ok(
        "Settled collection with receipt number, plus the invoice " +
        "view (paid only when settled collections cover the payable amount).",
        feesCollectionWithInvoice),
      "403": err("403 FORBIDDEN (staff role required) or FOUR_EYES_REQUIRED (the recorder cannot verify their own collection)."),
      "404": err("404 NOT_FOUND — unknown or other-tenant collection."),
      "422": err("422 INVALID_STATE — gateway collections settle only on gateway proof, or the collection is not pending_verification."),
      "503": err("503 MODULE_DISABLED — fees module kill-switch is off."),
    },
  },

  "POST /api/v1/fees/collections/:id/verify-gateway": {
    summary: "Re-check gateway proof for a pending/quarantined gateway collection",
    requestBody: jsonBody({ type: "object", properties: {} },
      "No body fields are read; proof comes from the configured payment verifier."),
    responses: {
      "200": ok(
        "Collection after the proof check: settled on an exact " +
        "amount+currency echo, quarantined on a mismatch, failed on " +
        "a gateway failure report, otherwise still pending. Plus the invoice view.",
        feesCollectionWithInvoice),
      "403": err("403 FORBIDDEN — staff role required (owner/admin/accountant)."),
      "404": err("404 NOT_FOUND — unknown or other-tenant collection."),
      "422": err("422 INVALID_STATE — only gateway collections, and only while pending_verification/quarantined."),
      "502": err("502 PROVIDER_ERROR — gateway verification threw; the collection stays pending_verification."),
      "503": err("503 PROVIDER_NOT_CONFIGURED (no payment verifier configured) or MODULE_DISABLED."),
    },
  },

});

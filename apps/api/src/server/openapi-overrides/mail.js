/**
 * mail honest-state OpenAPI schema overrides (5 operations, steps
 * 76-80). Every shape read from modules/notifications/mail-routes.js
 * + mail-status.js and wiring-steps-0076-0080.js: platform operators
 * see platform scope; tenant admins (tenant.content.moderate) see
 * only their bound tenant; members are 403. Provider state is never
 * claimed beyond evidence: not_configured / configured_unverified /
 * proven (real provider-acceptance or SMTP-verify proof only).
 * Secrets, bodies, vars and full recipients never leave.
 */
import {
  bool, err, int, jsonBody, nullableStr, obj, ok, queryParam, str,
} from "./helpers.js";

const mailStatuses = ["queued", "sending", "sent", "delivered",
  "bounced", "suppressed", "no_provider", "failed", "cancelled"];

const mailSummary = obj(
  ["total", "byStatus", "backlog", "inconsistent", "oldestQueuedAt",
   "oldestQueuedAgeSeconds"],
  {
    total: int({ minimum: 0 }),
    byStatus: {
      type: "object",
      description:
        "Zero-filled counts for every mail status, so a missing " +
        "status is visibly 0, never hidden. sent = provider " +
        "accepted; delivered only on a matching provider receipt; " +
        "no_provider mail was NOT sent.",
      additionalProperties: int({ minimum: 0 }),
    },
    backlog: int({ minimum: 0 }),
    inconsistent: int({
      minimum: 0,
      description: "Rows whose evidence contradicts their status (shown as unknown).",
    }),
    oldestQueuedAt: nullableStr(),
    oldestQueuedAgeSeconds: { type: ["integer", "null"], minimum: 0 },
  },
);

const mailProvider = obj(
  ["state", "provider", "killSwitch", "proof", "warnings"],
  {
    state: {
      type: "string",
      enum: ["not_configured", "configured_unverified", "proven"],
      description:
        "Configured alone is never proven; proven needs real " +
        "provider-acceptance or SMTP-verify evidence.",
    },
    provider: { type: ["string", "null"] },
    killSwitch: bool(),
    proof: {
      type: ["object", "null"],
      properties: { at: str(), evidence: str() },
      required: ["at", "evidence"],
      additionalProperties: false,
    },
    warnings: { type: "array", items: str() },
  },
);

const mailOutboxItem = obj(
  ["deliveryId", "notificationId", "tenantId", "templateId",
   "category", "recipient", "status", "displayState", "inconsistent",
   "evidenceProblems", "label", "reason", "reasonLabel",
   "errorClass", "attempts", "nextAttemptAt", "provider",
   "providerMessageIdMasked", "sentAt", "deliveredAt", "createdAt",
   "updatedAt"],
  {
    deliveryId: str(), notificationId: str(), tenantId: str(),
    templateId: nullableStr(), category: nullableStr(),
    recipient: nullableStr({
      description: "Masked recipient; the full address never leaves.",
    }),
    status: { type: "string", enum: mailStatuses },
    displayState: {
      type: "string", enum: [...mailStatuses, "unknown"],
      description: "unknown when the row's evidence contradicts its status.",
    },
    inconsistent: bool(),
    evidenceProblems: { type: "array", items: str() },
    label: str(),
    reason: nullableStr(), reasonLabel: nullableStr(),
    errorClass: str({
      description: "Coarse error class only; raw provider errors never leave.",
    }),
    attempts: int({ minimum: 0 }),
    nextAttemptAt: nullableStr(),
    provider: nullableStr(),
    providerMessageIdMasked: nullableStr(),
    sentAt: nullableStr(), deliveredAt: nullableStr(),
    createdAt: nullableStr(), updatedAt: nullableStr(),
  },
);

const localeParam = queryParam("locale",
  { type: "string", enum: ["bn", "en"] },
  "Label locale; default bn. Anything else is 400 INVALID_LOCALE.");

export const MAIL_OVERRIDES = Object.freeze({
  "GET /api/v1/mail/status": {
    summary: "Mail provider + outbox honest state (platform ops or tenant admin)",
    parameters: [localeParam],
    responses: {
      "200": ok("Scope-derived status: platform for ops, the bound tenant for tenant admins.", obj(
        ["scope", "locale", "provider", "summary"], {
          scope: { type: "string", enum: ["platform", "tenant"] },
          locale: { type: "string", enum: ["bn", "en"] },
          provider: mailProvider,
          summary: mailSummary,
        })),
      "400": err("400 INVALID_LOCALE."),
      "403": err("403 FORBIDDEN — neither platform mail ops nor a tenant admin of the bound tenant."),
    },
  },

  "GET /api/v1/mail/outbox": {
    summary: "Masked mail outbox rows in scope (platform ops or tenant admin)",
    parameters: [
      localeParam,
      queryParam("status", { type: "string", enum: mailStatuses },
        "Optional delivery-status filter; unknown values are 400 INVALID_REQUEST."),
      queryParam("templateId", { type: "string" },
        "Optional template filter."),
      queryParam("tenantId", { type: "string" },
        "Platform scope only: filter to one tenant. Ignored in tenant scope — body/query can never widen scope."),
      queryParam("limit", { type: "string" },
        "Integer 1-100, default 50; otherwise 400 INVALID_REQUEST."),
      queryParam("offset", { type: "string" },
        "Integer >= 0, default 0; otherwise 400 INVALID_REQUEST."),
    ],
    responses: {
      "200": ok("Newest first masked rows; subject/body/vars/secrets are never included.", obj(
        ["scope", "locale", "provider", "summary", "total", "limit",
         "offset", "items", "emptyMessage"], {
          scope: { type: "string", enum: ["platform", "tenant"] },
          locale: { type: "string", enum: ["bn", "en"] },
          provider: mailProvider,
          summary: mailSummary,
          total: int({ minimum: 0 }),
          limit: int({ minimum: 1, maximum: 100 }),
          offset: int({ minimum: 0 }),
          items: { type: "array", items: mailOutboxItem },
          emptyMessage: nullableStr({
            description: "Honest empty-state wording when total is 0, else null.",
          }),
        })),
      "400": err("400 INVALID_REQUEST (limit/offset/status) or INVALID_LOCALE."),
      "403": err("403 FORBIDDEN — neither platform mail ops nor a tenant admin."),
    },
  },

  "GET /api/v1/mail/outbox/:deliveryId": {
    summary: "One masked mail outbox row in scope",
    parameters: [localeParam],
    responses: {
      "200": ok("The masked row.", obj(["locale", "mail"], {
        locale: { type: "string", enum: ["bn", "en"] },
        mail: mailOutboxItem,
      })),
      "400": err("400 INVALID_LOCALE."),
      "403": err("403 FORBIDDEN — neither platform mail ops nor a tenant admin."),
      "404": err("404 NOT_FOUND — unknown id, or another tenant's delivery (indistinguishable)."),
    },
  },

  "POST /api/v1/mail/requeue-no-provider": {
    summary: "Requeue no_provider mail after a provider is configured (platform ops)",
    requestBody: jsonBody({ type: "object", properties: {} },
      "No body fields are read. Without a configured provider this is an honest 503 NO_PROVIDER and nothing changes; requeueing is not sending."),
    responses: {
      "200": ok("How many deliveries were requeued for real sending.", obj(
        ["requeued", "sent", "note"], {
          requeued: int({ minimum: 0 }),
          sent: { const: 0 },
          note: str(),
        })),
      "403": err("403 FORBIDDEN — platform mail ops only."),
      "503": err("503 NO_PROVIDER — no mail provider configured; mail was NOT sent and stays no_provider."),
    },
  },

  "POST /api/v1/mail/recover-stuck": {
    summary: "Recover deliveries stuck in sending (platform ops)",
    requestBody: jsonBody({
      type: "object",
      properties: {
        olderThanMs: int({
          minimum: 0,
          description: "Stuck threshold in ms; default 900000 (15 minutes).",
        }),
      },
    }, "Stuck sending rows return to queued for a real retry; sent stays 0 — recovery never fabricates a send."),
    responses: {
      "200": ok("Recovered count; nothing was sent by this call.", obj(
        ["recovered", "sent", "note"], {
          recovered: int({ minimum: 0 }),
          sent: { const: 0 },
          note: str(),
        })),
      "403": err("403 FORBIDDEN — platform mail ops only."),
    },
  },
});

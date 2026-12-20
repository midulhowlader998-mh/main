import { NotificationError } from "./errors.js";

/**
 * Provider adapters. A transport is injected by the parent app:
 *   email: ({ to, subject, bodyText, bodyHtml, idempotencyKey })
 *   sms:   ({ to, body, idempotencyKey })
 *   push:  ({ token, title, body, data, idempotencyKey })
 * and MUST resolve to { providerMessageId } — the provider's own id.
 *
 * Honesty rules enforced here:
 *  - No transport configured -> NO_PROVIDER error. Nothing is "sent".
 *  - Transport resolves without a providerMessageId -> PROVIDER_BAD_RESPONSE.
 *    We never invent an id and never report success on a bare resolve.
 *  - Adapter success means the provider ACCEPTED the message ("sent").
 *    "delivered" is only ever set from a provider delivery receipt
 *    (see NotificationService.recordReceipt), never assumed here.
 */
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const E164 = /^\+[1-9]\d{7,14}$/;

export function validateDestination(channel, destination) {
  const value = typeof destination === "string" ? destination.trim() : "";
  const bad = () => new NotificationError("INVALID_DESTINATION",
    `invalid ${channel} destination`, { retryable: false });
  if (channel === "email" && !EMAIL.test(value)) throw bad();
  if (channel === "sms" && !E164.test(value)) throw bad();
  if (channel === "push" && value.length < 10) throw bad();
  if (channel === "in_app" && !value) throw bad();
  return value;
}

function makeAdapter(channel, name, transport, buildPayload) {
  return Object.freeze({
    channel,
    name: name ?? `${channel}-provider`,
    configured: typeof transport === "function",
    async send(message) {
      if (typeof transport !== "function")
        throw new NotificationError("NO_PROVIDER",
          `no ${channel} provider is configured; message was NOT sent`,
          { retryable: false });
      const payload = buildPayload(message);
      const result = await transport(payload);
      const providerMessageId = result?.providerMessageId;
      if (typeof providerMessageId !== "string" || !providerMessageId.trim())
        throw new NotificationError("PROVIDER_BAD_RESPONSE",
          `${channel} provider accepted without a providerMessageId; treating as not sent`,
          { retryable: true });
      return { providerMessageId, provider: name ?? `${channel}-provider` };
    },
  });
}

export function createEmailProvider({ name = "email", transport = null } = {}) {
  return makeAdapter("email", name, transport, (m) => ({
    to: validateDestination("email", m.destination),
    subject: m.rendered.subject,
    bodyText: m.rendered.body,
    bodyHtml: m.rendered.bodyHtml,
    idempotencyKey: m.deliveryId,
  }));
}

export function createSmsProvider({ name = "sms", transport = null } = {}) {
  return makeAdapter("sms", name, transport, (m) => ({
    to: validateDestination("sms", m.destination),
    body: m.rendered.sms,
    idempotencyKey: m.deliveryId,
  }));
}

export function createPushProvider({ name = "push", transport = null } = {}) {
  return makeAdapter("push", name, transport, (m) => ({
    token: validateDestination("push", m.destination),
    title: m.rendered.pushTitle,
    body: m.rendered.pushBody,
    data: { notificationId: m.notificationId, templateId: m.rendered.templateId },
    idempotencyKey: m.deliveryId,
  }));
}

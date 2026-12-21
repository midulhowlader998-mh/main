// Billing-plan errors (steps 101-105): coded, bilingual, no internals.
export class BillingPlanError extends Error {
  constructor(code, message, { statusCode = 422, details = null } = {}) {
    super(message.en);
    this.code = code;
    this.messageBn = message.bn;
    this.messageEn = message.en;
    this.statusCode = statusCode;
    this.details = details;
  }
}
export const fail = (code, bn, en, opts) => {
  throw new BillingPlanError(code, { bn, en }, opts);
};

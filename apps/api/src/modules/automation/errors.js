export class AutomationError extends Error {
  constructor(code, message, extra = {}) {
    super(message); this.name = "AutomationError"; this.code = code;
    Object.assign(this, extra); // e.g. { errors, statusCode }
  }
}
export const fail = (code, message, extra) => { throw new AutomationError(code, message, extra); };

export class NotificationError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = "NotificationError";
    this.code = code;
    Object.assign(this, extra); // e.g. { statusCode, retryable }
  }
}

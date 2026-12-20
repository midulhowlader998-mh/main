export class ChatError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = "ChatError";
    this.code = code;
    Object.assign(this, extra); // e.g. { statusCode, retryAfterMs }
  }
}

export function fail(code, message, extra) {
  throw new ChatError(code, message, extra);
}

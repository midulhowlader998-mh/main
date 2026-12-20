export class LanguageError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = "LanguageError";
    this.code = code;
    Object.assign(this, extra); // e.g. { statusCode, field }
  }
}

export function fail(code, message, extra) {
  throw new LanguageError(code, message, extra);
}

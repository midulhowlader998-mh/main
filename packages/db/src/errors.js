/** Typed DB errors. `code` is stable for callers/tests; message is human text. */
export class DbError extends Error {
  constructor(code, message, { cause, report } = {}) {
    super(message);
    this.name = "DbError";
    this.code = code;
    if (cause !== undefined) this.cause = cause;
    if (report !== undefined) this.report = report;
  }
}

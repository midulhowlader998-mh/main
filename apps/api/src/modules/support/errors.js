/** Stable error codes; routes map them to HTTP without inventing mappings. */
export class SupportError extends Error {
  constructor(code, message, { status = 400, details = null } = {}) {
    super(message);
    this.name = "SupportError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
  toWire() {
    const out = { error: this.code, message: this.message };
    if (this.details) out.details = this.details;
    return out;
  }
}

export const fail = (code, message, opts) => { throw new SupportError(code, message, opts); };
export const denied = (message = "permission denied", details = null) =>
  fail("PERMISSION_DENIED", message, { status: 403, details });
export const notFound = (what) => fail("NOT_FOUND", `${what} not found`, { status: 404 });
export const conflict = (code, message, details = null) =>
  fail(code, message, { status: 409, details });
export const disabled = (flag) =>
  fail("MODULE_DISABLED", `support disabled (${flag})`, { status: 503 });

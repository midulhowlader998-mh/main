/** Stable error codes; routes map them to HTTP without inventing mappings. */
export class RbacError extends Error {
  constructor(code, message, { status = 400, details = null } = {}) {
    super(message);
    this.name = "RbacError";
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

export const fail = (code, message, opts) => { throw new RbacError(code, message, opts); };
export const denied = (message = "permission denied", details = null) =>
  fail("PERMISSION_DENIED", message, { status: 403, details });
export const notFound = (what) => fail("NOT_FOUND", `${what} not found`, { status: 404 });
export const conflict = (code, message) => fail(code, message, { status: 409 });
export const disabled = (flag) =>
  fail("MODULE_DISABLED", `rbac disabled (${flag})`, { status: 503 });

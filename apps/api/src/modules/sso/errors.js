/**
 * Errors carry both a stable internal `code` and the OAuth 2.0 wire error
 * (RFC 6749 §5.2 / RFC 7009 / RFC 7662) so routes never invent mappings.
 */
export class SsoError extends Error {
  constructor(code, message, { oauthError = "invalid_request", status = 400 } = {}) {
    super(message);
    this.name = "SsoError";
    this.code = code;
    this.oauthError = oauthError;
    this.status = status;
  }
  toWire() {
    return { error: this.oauthError, error_description: this.message, code: this.code };
  }
}

export const fail = (code, message, opts) => { throw new SsoError(code, message, opts); };

export const invalidRequest = (code, message) => fail(code, message);
export const invalidClient = (message = "client authentication failed") =>
  fail("INVALID_CLIENT", message, { oauthError: "invalid_client", status: 401 });
export const invalidGrant = (code, message) =>
  fail(code, message, { oauthError: "invalid_grant", status: 400 });
export const invalidScope = (message) =>
  fail("INVALID_SCOPE", message, { oauthError: "invalid_scope", status: 400 });
export const unauthorizedClient = (message) =>
  fail("UNAUTHORIZED_CLIENT", message, { oauthError: "unauthorized_client", status: 403 });
export const disabled = (flag) =>
  fail("MODULE_DISABLED", `sso disabled (${flag})`,
    { oauthError: "temporarily_unavailable", status: 503 });

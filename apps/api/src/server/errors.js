/**
 * HTTP-layer errors and the response envelope (architecture 04:
 * every response carries a request id; errors carry a machine code
 * plus a human message in Bangla and English).
 */
export class HttpError extends Error {
  constructor(status, code, messageEn, messageBn, details = undefined) {
    super(messageEn);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
    this.messageBn = messageBn;
    this.details = details;
  }
}

export const httpError = {
  badRequest: (en = "invalid request", bn = "অনুরোধটি সঠিক নয়", details) =>
    new HttpError(400, "BAD_REQUEST", en, bn, details),
  invalidJson: () =>
    new HttpError(400, "INVALID_JSON", "request body is not valid JSON", "অনুরোধের বডি বৈধ JSON নয়"),
  payloadTooLarge: (limit) =>
    new HttpError(413, "PAYLOAD_TOO_LARGE", `request body exceeds ${limit} bytes`, "অনুরোধের বডি অনুমোদিত সীমার চেয়ে বড়", { limitBytes: limit }),
  unsupportedMediaType: () =>
    new HttpError(415, "UNSUPPORTED_MEDIA_TYPE", "expected application/json", "application/json আশা করা হয়েছিল"),
  notFound: (path) =>
    new HttpError(404, "NOT_FOUND", `no route for ${path}`, "এই ঠিকানায় কোনো রুট নেই"),
  methodNotAllowed: (method, allowed) =>
    new HttpError(405, "METHOD_NOT_ALLOWED", `${method} is not allowed here`, "এই পদ্ধতি এখানে অনুমোদিত নয়", { allowed }),
  unauthenticated: () =>
    new HttpError(401, "UNAUTHENTICATED", "authentication required", "প্রথমে লগইন করতে হবে"),
  authNotConfigured: () =>
    new HttpError(
      501,
      "AUTH_NOT_CONFIGURED",
      "authentication is not configured on this server yet; no session can be issued or verified",
      "এই সার্ভারে এখনো লগইন ব্যবস্থা চালু হয়নি; কোনো সেশন দেওয়া বা যাচাই করা যাচ্ছে না",
    ),
  internal: () =>
    new HttpError(500, "INTERNAL", "internal server error", "সার্ভারে অভ্যন্তরীণ ত্রুটি ঘটেছে"),
};

/** Success envelope: { data, requestId } */
export function okBody(data, requestId) {
  return { data, requestId };
}

/** Error envelope: { error: { code, message: { en, bn }, details? }, requestId } */
export function errorBody(err, requestId) {
  const body = {
    error: {
      code: err.code ?? "INTERNAL",
      message: { en: err.message ?? "internal server error", bn: err.messageBn ?? "সার্ভারে অভ্যন্তরীণ ত্রুটি ঘটেছে" },
    },
    requestId,
  };
  if (err.details !== undefined) body.error.details = err.details;
  return body;
}

/**
 * Normalize anything a module handler throws into an HttpError.
 * Module errors that already carry a numeric status + string code keep
 * them (their message is shown, stack never is). Anything else is a
 * plain 500 — internals are not leaked to clients.
 */
export function toHttpError(err) {
  if (err instanceof HttpError) return err;
  if (
    err && typeof err === "object" &&
    Number.isInteger(err.status) && err.status >= 400 && err.status <= 599 &&
    typeof err.code === "string" && err.code.length > 0
  ) {
    return new HttpError(err.status, err.code, String(err.message ?? err.code), err.messageBn ?? String(err.message ?? err.code), err.details);
  }
  return httpError.internal();
}

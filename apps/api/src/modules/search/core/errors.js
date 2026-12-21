// Search-core errors (steps 136-140): stable code + HTTP status + bn/en
// message. Messages never carry document content or another tenant's data.
export const ERROR_HTTP = Object.freeze({
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  VALIDATION_FAILED: 400,
  TYPE_NOT_ALLOWED: 400,
  QUERY_TOO_LONG: 400,
  QUERY_TOO_MANY_TERMS: 400,
  INVALID_PAGE: 400,
  NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
  RATE_LIMITED: 429,
  SEARCH_DISABLED: 503,
  REINDEX_SOURCE_NOT_CONFIGURED: 503,
  REINDEX_SOURCE_INVALID: 502,
  INTERNAL: 500,
});

const MESSAGES = {
  UNAUTHENTICATED: ["প্রবেশ করুন", "sign in required"],
  FORBIDDEN: ["এই কাজের অনুমতি নেই", "not allowed for this role"],
  VALIDATION_FAILED: ["তথ্য ঠিক নয়", "invalid input"],
  TYPE_NOT_ALLOWED: ["এই ধরনের বিষয় খোঁজা যায় না", "this content type is not searchable"],
  QUERY_TOO_LONG: ["খোঁজার শব্দ খুব লম্বা", "search query is too long"],
  QUERY_TOO_MANY_TERMS: ["খোঁজার শব্দ অনেক বেশি", "too many search terms"],
  INVALID_PAGE: ["পৃষ্ঠা নম্বর ঠিক নয়", "invalid page"],
  NOT_FOUND: ["পাওয়া যায়নি", "not found"],
  METHOD_NOT_ALLOWED: ["পদ্ধতি অনুমোদিত নয়", "method not allowed"],
  RATE_LIMITED: ["অনেকবার খোঁজা হয়েছে, পরে আবার করুন", "too many searches; try again later"],
  SEARCH_DISABLED: ["অনুসন্ধান এখন বন্ধ আছে", "search is currently disabled"],
  REINDEX_SOURCE_NOT_CONFIGURED: ["সূচি নতুন করে বানানোর উৎস এখনো চালু হয়নি",
    "reindex source is not configured yet"],
  REINDEX_SOURCE_INVALID: ["উৎসের তথ্য ঠিক নয়, পুরোনো সূচি অক্ষত আছে",
    "source data is invalid; the existing index is untouched"],
  INTERNAL: ["ভেতরের ত্রুটি", "internal error"],
};

export class SearchCoreError extends Error {
  constructor(code, details) {
    super(MESSAGES[code]?.[1] ?? code);
    this.name = "SearchCoreError";
    this.code = code;
    this.statusCode = ERROR_HTTP[code] ?? 500;
    if (details) this.details = details;
  }
}

export function fail(code, details) {
  throw new SearchCoreError(code, details);
}

export function errorMessages(code) {
  const [bn, en] = MESSAGES[code] ?? MESSAGES.INTERNAL;
  return { bn, en };
}

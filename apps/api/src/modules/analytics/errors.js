export class AnalyticsError extends Error {
  constructor(code, message) { super(message); this.name = "AnalyticsError"; this.code = code; }
}
export const fail = (code, message) => { throw new AnalyticsError(code, message); };
